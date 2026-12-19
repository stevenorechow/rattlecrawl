// API keys from a keys file, rate limits, monthly credits and usage counting,
// including work done by background jobs and over MCP.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

const dir = mkdtempSync(join(tmpdir(), "rattlecrawl-accounts-"));
process.env.RATTLECRAWL_ALLOW_PRIVATE = "1";
process.env.RATTLECRAWL_STATE_DIR = dir;
process.env.RATTLECRAWL_KEYS_FILE = join(dir, "keys.json");
delete process.env.RATTLECRAWL_API_KEY;

const { addKey, flushUsage } = await import("../accounts.js");
const { startServer } = await import("../server.js");

let site: Server;
let api: Server;
let base = "";
let apiBase = "";
const keys: Record<string, string> = {};

before(async () => {
  keys.capped = addKey("capped", undefined, 3);
  keys.slow = addKey("slow", 2);
  keys.free = addKey("free");
  keys.two = addKey("two", undefined, 2);
  keys.meter = addKey("meter", undefined, 10);
  keys.refund = addKey("refund", undefined, 5);
  site = createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(`<main><h1>Page ${req.url}</h1></main>`));
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  api = await startServer(0, "127.0.0.1");
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

after(() => {
  for (const s of [site, api]) {
    s.closeAllConnections();
    s.close();
  }
});

async function call(key: string | null, method: string, path: string, body?: unknown) {
  const r = await fetch(apiBase + path, {
    method,
    headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, retryAfter: r.headers.get("retry-after"), body: (await r.json()) as Record<string, any> };
}

test("each MCP tool result reports the credits it used and what is left", async () => {
  const r = await fetch(`${apiBase}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${keys.meter}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "rattlecrawl_scrape", arguments: { url: base + "/m", render: "never" } } }),
  });
  const body = await r.text();
  assert.match(body, /Credits: 1 used by this call, 9 left this month\./);
  assert.match(body, /"rattlecrawl\/credits":\{"used":1,"remaining":9\}/);
});

test("a scrape that fails is refunded, and the MCP call reports 0 credits", async () => {
  const r = await call(keys.refund, "POST", "/v1/scrape", { url: "http://127.0.0.1:1/", render: "never" });
  assert.ok(r.status >= 400);
  assert.equal((await call(keys.refund, "GET", "/v1/team/credit-usage")).body.data.used_credits, 0);
  const m = await fetch(`${apiBase}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${keys.refund}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "rattlecrawl_scrape", arguments: { url: "http://127.0.0.1:1/", render: "never" } } }),
  });
  assert.match(await m.text(), /Credits: 0 used by this call, 5 left this month\./);
});

test("the keys file holds hashes, not keys", () => {
  const file = readFileSync(process.env.RATTLECRAWL_KEYS_FILE!, "utf8");
  assert.ok(keys.capped.startsWith("rc-"));
  assert.ok(!file.includes(keys.capped));
  assert.match(file, /"sha256": "[0-9a-f]{64}"/);
});

test("missing and wrong keys are refused", async () => {
  assert.equal((await call(null, "POST", "/v1/scrape", { url: base + "/a" })).status, 401);
  assert.equal((await call("rc-wrong", "POST", "/v1/scrape", { url: base + "/a" })).status, 401);
  assert.equal((await fetch(apiBase + "/health")).status, 200);
});

test("monthly credits: each page costs one, then 402", async () => {
  let u = await call(keys.capped, "GET", "/v1/team/credit-usage");
  assert.equal(u.body.data.remaining_credits, 3);
  for (let i = 0; i < 3; i++) assert.equal((await call(keys.capped, "POST", "/v1/scrape", { url: `${base}/p${i}`, render: "never" })).status, 200);
  // Usage and job status stay readable at zero credits; new work is refused.
  u = await call(keys.capped, "GET", "/v1/team/credit-usage");
  assert.equal(u.status, 200);
  assert.equal(u.body.data.remaining_credits, 0);
  assert.equal((await call(keys.capped, "POST", "/v1/scrape", { url: base + "/p9", render: "never" })).status, 402);
});

test("rate limit per minute, with Retry-After", async () => {
  assert.equal((await call(keys.slow, "GET", "/v1/team/credit-usage")).status, 200);
  assert.equal((await call(keys.slow, "GET", "/v1/team/credit-usage")).status, 200);
  const third = await call(keys.slow, "GET", "/v1/team/credit-usage");
  assert.equal(third.status, 429);
  assert.ok(Number(third.retryAfter) > 0 && Number(third.retryAfter) <= 60);
});

test("pages scraped by a background batch job and over MCP are charged to the caller", async () => {
  const b = await call(keys.free, "POST", "/v1/batch/scrape", { urls: [base + "/x", base + "/y"], render: "never" });
  for (let i = 0; i < 50; i++) {
    const j = await call(keys.free, "GET", `/v1/batch/scrape/${b.body.id}`);
    if (j.body.status === "completed") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const mcp = await fetch(`${apiBase}/mcp/${encodeURIComponent(keys.free)}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fetch", arguments: { id: base + "/z" } } }),
  });
  assert.equal(mcp.status, 200);
  assert.match(await mcp.text(), /Page \/z/);
  const u = await call(keys.free, "GET", "/v1/team/credit-usage");
  assert.equal(u.body.data.used_credits, 3);
  assert.equal(u.body.data.remaining_credits, null);
  assert.equal((await fetch(`${apiBase}/mcp/rc-wrong`, { method: "POST" })).status, 401);
  flushUsage();
  const saved = JSON.parse(readFileSync(join(dir, "usage.json"), "utf8"));
  const month = new Date().toISOString().slice(0, 7);
  assert.equal(saved.free[month].credits, 3);
  assert.equal(saved.capped[month].credits, 3);
});

test("a batch stops when the credits run out, and its results stay readable", async () => {
  const b = await call(keys.two, "POST", "/v1/batch/scrape", { urls: [1, 2, 3, 4, 5].map((n) => `${base}/b${n}`), render: "never" });
  assert.equal(b.status, 200);
  let j: Awaited<ReturnType<typeof call>> = b;
  for (let i = 0; i < 50; i++) {
    j = await call(keys.two, "GET", `/v1/batch/scrape/${b.body.id}`);
    if (j.body.status === "completed") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(j.status, 200);
  assert.equal(j.body.status, "completed");
  assert.equal(j.body.data.length, 2);
  assert.match(j.body.errors[0].error, /credits used up/);
  const u = await call(keys.two, "GET", "/v1/team/credit-usage");
  assert.equal(u.body.data.used_credits, 2);
});
