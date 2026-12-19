// The Claude-backed features (JSON extraction, summaries, research, multi-URL
// extract) and SearXNG search, against local mocks of the Messages API and a
// SearXNG instance. This checks the requests rattlecrawl sends and how it
// handles the responses and errors; it does not test the model's answers.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

process.env.RATTLECRAWL_ALLOW_PRIVATE = "1";

interface Seen {
  path: string;
  beta: string;
  key: string;
  body: {
    model: string;
    max_tokens: number;
    system: string;
    fallbacks?: unknown;
    stream?: boolean;
    output_config?: { effort?: string; format?: { type: string; schema: Record<string, unknown> } };
    messages: { role: string; content: string }[];
  };
}
const seen: Seen[] = [];
let site: Server;
let base = "";

const readJson = (req: IncomingMessage) =>
  new Promise<unknown>((resolve) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => resolve(s ? JSON.parse(s) : {}));
  });

function sse(text: string, stopReason = "end_turn"): string {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  return (
    ev("message_start", {
      message: { id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
    }) +
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
    // Split the text across two deltas, as a real stream would.
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(0, 5) } }) +
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(5) } }) +
    ev("content_block_stop", { index: 0 }) +
    ev("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 20 } }) +
    ev("message_stop", {})
  );
}

before(async () => {
  site = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (req.method === "POST" && u.pathname === "/v1/messages") {
      const body = (await readJson(req)) as Seen["body"];
      seen.push({ path: req.url ?? "", beta: String(req.headers["anthropic-beta"] ?? ""), key: String(req.headers["x-api-key"] ?? req.headers.authorization ?? ""), body });
      const prompt = body.messages[0].content;
      const schema = body.output_config?.format?.schema;
      if (prompt.includes("PLEASE-REFUSE")) return void res.writeHead(200, { "content-type": "text/event-stream" }).end(sse("", "refusal"));
      if (schema && JSON.stringify(schema).includes("unsupportedKeyword")) {
        return void res
          .writeHead(400, { "content-type": "application/json" })
          .end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "schema not supported" } }));
      }
      let text: string;
      if (schema || /Return (a single )?JSON/.test(prompt)) text = '```json\n{"name":"Widget","price":5}\n```';
      else if (prompt.includes("Summarize this page")) text = "A page about widgets.";
      else if (prompt.includes("Question:")) text = "Widgets cost $5 [1], and gadgets $9 [2].";
      else text = "?";
      return void res.writeHead(200, { "content-type": "text/event-stream" }).end(sse(text));
    }
    if (u.pathname === "/brave") {
      const ok = req.headers["x-subscription-token"] === "brave-test";
      return void res.writeHead(ok ? 200 : 401, { "content-type": "application/json" }).end(
        JSON.stringify({ web: { results: [{ url: `${base}/widgets`, title: "Widgets", description: "All about <strong>widgets</strong>" }] } }),
      );
    }
    if (u.pathname === "/brave-images") {
      const ok = req.headers["x-subscription-token"] === "brave-test";
      return void res.writeHead(ok ? 200 : 401, { "content-type": "application/json" }).end(
        JSON.stringify({ results: [
          { title: "A widget", url: `${base}/widgets`, properties: { url: "https://img.example/w.jpg", width: 800, height: 600 }, thumbnail: { src: "https://img.example/t.jpg" } },
          { title: "Bad", url: "javascript:alert(1)", properties: { url: "https://img.example/x.jpg" } },
        ] }),
      );
    }
    if (u.pathname === "/search" && u.searchParams.get("categories") === "images") {
      return void res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ results: [{ title: "Gadget photo", url: `${base}/gadgets`, img_src: "https://img.example/g.png", resolution: "640x480" }] }),
      );
    }
    if (u.pathname === "/search") {
      const q = u.searchParams.get("q");
      return void res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          query: q,
          results: [
            { url: `${base}/widgets`, title: "Widgets", content: "All about widgets" },
            { url: `${base}/gadgets`, title: "Gadgets", content: "All about gadgets" },
            { url: `${base}/missing`, title: "Gone", content: "404" },
          ],
        }),
      );
    }
    const page = (t: string) => `<html><head><title>${t}</title></head><body><main><h1>${t}</h1><p>${`${t} are useful. `.repeat(30)}</p></main></body></html>`;
    if (u.pathname === "/widgets") return void res.writeHead(200, { "content-type": "text/html" }).end(page("Widgets"));
    if (u.pathname === "/gadgets") return void res.writeHead(200, { "content-type": "text/html" }).end(page("Gadgets"));
    res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_BASE_URL = base;
  process.env.ANTHROPIC_API_KEY = "test-key";
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  process.env.SEARXNG_URL = base;
  delete process.env.BRAVE_API_KEY;
});

after(() => {
  site.closeAllConnections();
  site.close();
});

const last = () => seen[seen.length - 1];

test("scrape with a json format sends a closed schema and returns the parsed JSON", async () => {
  const { scrape } = await import("../scrape.js");
  const schema = { type: "object", properties: { name: { type: "string" }, price: { type: "number" } } };
  const d = await scrape(base + "/widgets", { formats: ["markdown", "json"], render: "never", jsonOptions: { schema, prompt: "Get the product" } });
  assert.deepEqual(d.json, { name: "Widget", price: 5 });
  const r = last();
  assert.match(r.key, /^(Bearer )?test-key$/); // this SDK version sends the key as a bearer token
  assert.match(r.beta, /server-side-fallback-2026-07-01/);
  assert.equal(r.body.fallbacks, "default");
  assert.equal(r.body.model, "claude-opus-5-5");
  assert.equal(r.body.stream, true);
  assert.equal(r.body.output_config?.effort, "medium");
  assert.equal(r.body.output_config?.format?.type, "json_schema");
  assert.equal(r.body.output_config?.format?.schema.additionalProperties, false);
  assert.match(r.body.system, /untrusted data/);
  assert.match(r.body.messages[0].content, new RegExp(`<page url="${base}/widgets">\\n# Widgets`));
  assert.match(r.body.messages[0].content, /Task: Get the product/);
});

test("a schema the API rejects falls back to describing it in the prompt", async () => {
  const { extractJson } = await import("../llm.js");
  const n = seen.length;
  const r = await extractJson({ pages: [{ url: "u", markdown: "m" }], schema: { type: "object", unsupportedKeyword: true } });
  assert.deepEqual(r.data, { name: "Widget", price: 5 });
  assert.equal(seen.length, n + 2);
  assert.equal(last().body.output_config?.format, undefined);
  assert.match(last().body.messages[0].content, /Schema:\n\{"type":"object","unsupportedKeyword":true\}/);
});

test("summary format, and a refusal becomes a clear error", async () => {
  const { scrape } = await import("../scrape.js");
  const d = await scrape(base + "/widgets", { formats: ["summary"], render: "never", summaryLength: "short" });
  assert.equal(d.summary, "A page about widgets.");
  assert.match(last().body.messages[0].content, /about 50 words/);
  const { summarize } = await import("../llm.js");
  await assert.rejects(summarize({ url: "u", markdown: "PLEASE-REFUSE" }), /declined/);
});

test("SearXNG search, with scraping of each result", async () => {
  const { search, searchProvider } = await import("../search.js");
  assert.equal(searchProvider(), "searxng");
  const plain = await search("widgets", { limit: 2 });
  assert.deepEqual(plain.map((r) => r.title), ["Widgets", "Gadgets"]);
  const full = await search("widgets", { limit: 3, scrapeOptions: { formats: ["markdown"], render: "never" } });
  assert.match(full[0].markdown!, /^# Widgets/);
  assert.equal(full[2].metadata?.statusCode, 404);
});

test("Brave search sends the key and strips markup from descriptions", async () => {
  const { search, searchProvider } = await import("../search.js");
  process.env.BRAVE_API_KEY = "brave-test";
  process.env.RATTLECRAWL_BRAVE_URL = base + "/brave";
  try {
    assert.equal(searchProvider(), "brave");
    assert.deepEqual(await search("widgets"), [{ url: base + "/widgets", title: "Widgets", description: "All about widgets" }]);
    process.env.BRAVE_API_KEY = "wrong";
    await assert.rejects(search("widgets"), /Brave search failed: HTTP 401/);
  } finally {
    delete process.env.BRAVE_API_KEY;
    delete process.env.RATTLECRAWL_BRAVE_URL;
  }
});

test("image search returns image files with their pages, from Brave and SearXNG", async () => {
  const { searchImages } = await import("../search.js");
  assert.deepEqual(await searchImages("gadgets"), [
    { title: "Gadget photo", imageUrl: "https://img.example/g.png", url: `${base}/gadgets`, imageWidth: 640, imageHeight: 480, thumbnailUrl: undefined, position: 1 },
  ]);
  process.env.BRAVE_API_KEY = "brave-test";
  process.env.RATTLECRAWL_BRAVE_IMAGES_URL = base + "/brave-images";
  try {
    const r = await searchImages("widgets");
    assert.equal(r.length, 1, "results without an http(s) page are dropped");
    assert.deepEqual(r[0], { title: "A widget", imageUrl: "https://img.example/w.jpg", url: `${base}/widgets`, imageWidth: 800, imageHeight: 600, thumbnailUrl: "https://img.example/t.jpg", position: 1 });
  } finally {
    delete process.env.BRAVE_API_KEY;
    delete process.env.RATTLECRAWL_BRAVE_IMAGES_URL;
  }
});

test("research searches, reads the pages and answers with numbered sources", async () => {
  const { research } = await import("../research.js");
  const r = await research("What do widgets cost?", { maxSources: 3 });
  assert.equal(r.answer, "Widgets cost $5 [1], and gadgets $9 [2].");
  assert.deepEqual(r.sources.map((s) => s.url), [base + "/widgets", base + "/gadgets"]);
  const prompt = last().body.messages[0].content;
  assert.match(prompt, /Question: What do widgets cost\?/);
  assert.ok(prompt.indexOf(`<page url="${base}/widgets">`) < prompt.indexOf(`<page url="${base}/gadgets">`));
  assert.doesNotMatch(prompt, /Not found/);
});

test("REST: /v1/extract, /v1/research, /v1/search, and a refusal is HTTP 422", async () => {
  const { startServer } = await import("../server.js");
  const api = await startServer(0, "127.0.0.1");
  const apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(apiBase + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  try {
    const e = await post("/v1/extract", { urls: [base + "/widgets"], prompt: "Get the product", schema: { type: "object", properties: { name: { type: "string" } } } });
    assert.equal(e.status, 200);
    assert.deepEqual(e.body.data, { name: "Widget", price: 5 });
    assert.deepEqual(e.body.sources, [base + "/widgets"]);
    const r = await post("/v1/research", { question: "What do widgets cost?" });
    assert.equal(r.status, 200);
    assert.match((r.body.data as { answer: string }).answer, /\[1\]/);
    const job = await post("/v1/deep-research", { query: "What do widgets cost?" });
    let dr: Record<string, any> = {};
    for (let i = 0; i < 100 && dr.status !== "completed"; i++) {
      await new Promise((res) => setTimeout(res, 50));
      dr = (await (await fetch(`${apiBase}/v1/deep-research/${job.body.id}`)).json()) as Record<string, any>;
    }
    assert.equal(dr.status, "completed");
    assert.match(dr.data.finalAnalysis, /\[1\]/);
    assert.equal(dr.data.sources.length, 2);
    const s = await post("/v1/search", { query: "widgets", limit: 1 });
    assert.equal((s.body.data as unknown[]).length, 1);
    const refused = await post("/v1/scrape", { url: base + "/widgets", formats: ["json"], render: "never", jsonOptions: { prompt: "PLEASE-REFUSE" } });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, "REFUSAL");
  } finally {
    api.closeAllConnections();
    api.close();
  }
});

test("MCP: rattlecrawl_extract and rattlecrawl_summarize over the in-process server", async () => {
  const { buildMcpServer } = await import("../mcp.js");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = buildMcpServer();
  await server.connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const ex = (await client.callTool({ name: "rattlecrawl_extract", arguments: { urls: [base + "/widgets"], prompt: "Get the product" } })) as { content: { text: string }[]; isError?: boolean };
  assert.ok(!ex.isError, ex.content[0].text);
  assert.match(ex.content[0].text, /"name": "Widget"/);
  const sm = (await client.callTool({ name: "rattlecrawl_summarize", arguments: { url: base + "/widgets" } })) as { content: { text: string }[]; isError?: boolean };
  assert.ok(!sm.isError, sm.content[0].text);
  assert.match(sm.content[0].text, /A page about widgets\./);
  await client.close();
});
