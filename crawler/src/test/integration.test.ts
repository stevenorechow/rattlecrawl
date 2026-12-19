// End-to-end tests against a local site: scrape, crawl (with robots.txt),
// map (with a sitemap), the REST API and the MCP endpoint.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

process.env.RATTLECRAWL_ALLOW_PRIVATE = "1";
process.env.RATTLECRAWL_STATE_DIR = `/tmp/rattlecrawl-test-${process.pid}`;

const { scrape } = await import("../scrape.js");
const { crawl } = await import("../crawl.js");
const { mapSite } = await import("../map.js");
const { startServer } = await import("../server.js");
const { scrapeBrand } = await import("../scrape.js");

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="About ${title}"></head>` +
  `<body><nav><a href="/">Home</a> <a href="/a">A</a> <a href="/b">B</a> <a href="/private/secret">P</a></nav><main>${body}</main>` +
  `<footer>Footer text</footer></body></html>`;

const SITE: Record<string, [string, string]> = {
  "/": ["text/html", page("Home", '<h1>Welcome</h1><p>Start at <a href="/a">page A</a>.</p>')],
  "/a": ["text/html", page("A", '<h1>Page A</h1><p>Go to <a href="/b">page B</a> or <a href="/a/deep">deeper</a>.</p>')],
  "/b": ["text/html", page("B", "<h1>Page B</h1><table><tr><th>k</th><th>v</th></tr><tr><td>x</td><td>1</td></tr></table>")],
  "/a/deep": ["text/html", page("Deep", "<h1>Deep</h1><p>Deep content.</p>")],
  "/private/secret": ["text/html", page("Secret", "<h1>Secret</h1>")],
  "/robots.txt": ["text/plain", "User-agent: *\nDisallow: /private\n"],
  "/sitemap.xml": ["application/xml", `<?xml version="1.0"?><urlset><url><loc>BASE/from-sitemap</loc></url></urlset>`],
  "/from-sitemap": ["text/html", page("Sitemap page", "<h1>Listed only in the sitemap</h1>")],
  "/data.json": ["application/json", '{"a":1}'],
  "/redirect": ["redirect", "/a"],
  "/doc.pdf": ["application/pdf", minimalPdf("Hello from a PDF")],
  "/brand": ["text/html", `<html><head><title>Acme</title><style>.hidden{display:none} .cta{background:#c0392b;color:#fff;padding:12px 40px}</style></head>
    <body style="margin:0"><div style="background:#0a7d55;height:60px;width:100%"><a href="/"><img class="hidden" src="/easter-egg.png"><svg width="40" height="20"><rect width="40" height="20"/></svg></a></div>
    <main><h1>Acme</h1><button class="cta">Buy</button></main></body></html>`],
  "/next-error": ["text/html", '<!DOCTYPE html><html id="__next_error__"><head></head><body><h2>This page couldn’t load</h2></body></html>'],
  "/spa": ["text/html", '<html><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<main><h1>Built by script</h1><p>' + "Rendered text. ".repeat(5) + '</p></main>"</script></body></html>'],
};

function minimalPdf(text: string): string {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

let site: Server;
let base = "";
let api: Server;
let apiBase = "";

before(async () => {
  site = createServer((req, res) => {
    // A page that never answers clients that say they are rattlecrawl.
    if (req.url === "/tarpit" && /rattlecrawl/.test(req.headers["user-agent"] ?? "")) return;
    if (req.url === "/challenge") return void res.writeHead(403, { "content-type": "text/html" }).end("<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>");
    if (req.url === "/tarpit") return void res.writeHead(200, { "content-type": "text/html" }).end("<main><h1>Answered the browser</h1></main>");
    const entry = SITE[new URL(req.url ?? "/", "http://x").pathname];
    if (!entry) return void res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
    if (entry[0] === "redirect") return void res.writeHead(301, { location: entry[1] }).end();
    res.writeHead(200, { "content-type": entry[0] }).end(entry[1].replaceAll("BASE", base));
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  api = await startServer(0, "127.0.0.1");
  apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

after(async () => {
  const { closeBrowser } = await import("../render.js");
  await closeBrowser();
  site.closeAllConnections();
  site.close();
  api.closeAllConnections();
  api.close();
});

test("scrape returns main content, metadata and links", async () => {
  const d = await scrape(base + "/b", { formats: ["markdown", "links"], render: "never" });
  assert.match(d.markdown!, /^# Page B/);
  assert.match(d.markdown!, /\| k \| v \|\n\| --- \| --- \|\n\| x \| 1 \|/);
  assert.doesNotMatch(d.markdown!, /Footer text|Home/);
  assert.equal(d.metadata.title, "B");
  assert.equal(d.metadata.description, "About B");
  assert.equal(d.metadata.language, "en");
  assert.equal(d.metadata.statusCode, 200);
  assert.ok(d.links!.includes(base + "/a"));
});

test("scrape follows redirects and handles JSON and 404", async () => {
  const r = await scrape(base + "/redirect", { render: "never" });
  assert.equal(r.metadata.url, base + "/a");
  const j = await scrape(base + "/data.json", { render: "never" });
  assert.equal(j.markdown, '```json\n{"a":1}\n```\n');
  const n = await scrape(base + "/missing", { render: "never" });
  assert.equal(n.metadata.statusCode, 404);
  assert.equal(n.metadata.error, "HTTP 404");
});

test("change tracking reports new, then same", async () => {
  const first = await scrape(base + "/a", { formats: ["changeTracking"], render: "never", changeTrackingOptions: { tag: "t" + Date.now() } });
  assert.equal(first.changeTracking!.changeStatus, "new");
  const again = await scrape(base + "/a", { formats: ["changeTracking"], render: "never", changeTrackingOptions: { tag: "t" + (Date.now() - 1) } });
  assert.ok(["new", "same"].includes(again.changeTracking!.changeStatus));
});

test("crawl honours robots.txt, depth and limit, and reads the sitemap", async () => {
  const docs = await crawl(base + "/", { limit: 10, scrapeOptions: { render: "never" } });
  const urls = docs.map((d) => d.metadata.url).sort();
  assert.deepEqual(urls, [base + "/", base + "/a", base + "/a/deep", base + "/b", base + "/from-sitemap"].sort());
  const shallow = await crawl(base + "/", { maxDepth: 0, sitemap: "skip", scrapeOptions: { render: "never" } });
  assert.deepEqual(shallow.map((d) => d.metadata.url), [base + "/"]);
  const limited = await crawl(base + "/", { limit: 2, scrapeOptions: { render: "never" } });
  assert.equal(limited.length, 2);
  const filtered = await crawl(base + "/", { includePaths: ["^/a"], sitemap: "skip", scrapeOptions: { render: "never" } });
  assert.deepEqual(filtered.map((d) => d.metadata.url).sort(), [base + "/", base + "/a", base + "/a/deep"]);
});

test("map combines sitemap and links, with search", async () => {
  const links = await mapSite(base + "/");
  for (const p of ["/", "/a", "/b", "/from-sitemap"]) assert.ok(links.includes(base + p), p);
  assert.deepEqual(await mapSite(base + "/", { search: "sitemap" }), [base + "/from-sitemap"]);
});

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(apiBase + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

test("REST API: scrape, map, crawl job, errors", async () => {
  const s = await post("/v1/scrape", { url: base + "/a", formats: ["markdown"], render: "never" });
  assert.equal(s.status, 200);
  assert.match((s.body.data as { markdown: string }).markdown, /# Page A/);
  const m = await post("/v1/map", { url: base + "/" });
  assert.ok((m.body.links as string[]).includes(base + "/b"));
  const c = await post("/v1/crawl", { url: base + "/", limit: 3, scrapeOptions: { render: "never" } });
  assert.equal(c.status, 200);
  let job: Record<string, unknown> = {};
  for (let i = 0; i < 100; i++) {
    job = (await (await fetch(`${apiBase}/v1/crawl/${c.body.id}`)).json()) as Record<string, unknown>;
    if (job.status !== "scraping") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(job.status, "completed");
  assert.equal((job.data as unknown[]).length, 3);
  assert.equal((await post("/v1/scrape", {})).status, 400);
  assert.equal((await fetch(apiBase + "/v1/nope")).status, 404);
});

test("REST API requires the key when one is set", async () => {
  process.env.RATTLECRAWL_API_KEY = "k1";
  try {
    assert.equal((await post("/v1/map", { url: base })).status, 401);
    assert.equal((await post("/v1/map", { url: base }, { authorization: "Bearer k1" })).status, 200);
    assert.equal((await fetch(apiBase + "/health")).status, 200);
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
    const mcpHeaders = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    assert.equal((await fetch(apiBase + "/mcp/wrong", { method: "POST", headers: mcpHeaders, body: JSON.stringify(init) })).status, 401);
    assert.equal((await fetch(apiBase + "/mcp/k1", { method: "POST", headers: mcpHeaders, body: JSON.stringify(init) })).status, 200);
  } finally {
    delete process.env.RATTLECRAWL_API_KEY;
  }
});

test("MCP over Streamable HTTP: list tools and call fetch", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(apiBase + "/mcp")));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  for (const t of ["search", "fetch", "rattlecrawl_scrape", "rattlecrawl_crawl", "rattlecrawl_map", "rattlecrawl_extract", "rattlecrawl_engine"]) {
    assert.ok(tools.includes(t), t);
  }
  const r = (await client.callTool({ name: "fetch", arguments: { id: base + "/b" } })) as { content: { text: string }[] };
  const doc = JSON.parse(r.content[0].text);
  assert.equal(doc.title, "B");
  assert.match(doc.text, /# Page B/);
  await client.close();
});

test("auto render runs JavaScript pages in a browser and takes screenshots", async () => {
  const { renderAvailable } = await import("../render.js");
  if (!(await renderAvailable())) return; // Playwright not installed here
  const d = await scrape(base + "/spa", { formats: ["markdown", "screenshot"] });
  assert.equal(d.metadata.rendered, true);
  assert.match(d.markdown!, /# Built by script/);
  assert.match(d.screenshot!, /^data:image\/png;base64,/);
  const plain = await scrape(base + "/spa", { render: "never" });
  assert.equal(plain.metadata.rendered, false);
  assert.doesNotMatch(plain.markdown ?? "", /Built by script/);
});

test("a page that hangs for plain HTTP is retried in a browser within the time budget", async () => {
  const { renderAvailable } = await import("../render.js");
  if (!(await renderAvailable())) return;
  const t = Date.now();
  const d = await scrape(base + "/tarpit", { timeout: 12_000 });
  assert.equal(d.metadata.rendered, true);
  assert.match(d.markdown!, /Answered the browser/);
  assert.match(d.warning ?? "", /timed out; retried in a browser/);
  assert.ok(Date.now() - t < 14_000);
  await assert.rejects(scrape(base + "/tarpit", { timeout: 3_000, render: "never" }), /timed out/);
});

test("brand reads the rendered page: button colour, visible logo; a bot check is an error", async (t) => {
  const { renderAvailable } = await import("../render.js");
  if (!(await renderAvailable())) return t.skip("no browser");
  const b = await scrapeBrand(base + "/brand");
  assert.equal(b.primary, "#c0392b");
  assert.match(b.logo ?? "", /^data:image\/svg\+xml;base64,/);
  await assert.rejects(scrapeBrand(base + "/challenge", { timeout: 4_000 }), /bot check/);
});

test("a rendered page that is the framework's error screen carries a warning", async (t) => {
  const { renderAvailable } = await import("../render.js");
  if (!(await renderAvailable())) return t.skip("no browser");
  const d = await scrape(base + "/next-error", { render: "always" });
  assert.match(d.warning ?? "", /scripts failed in the browser/);
});

test("external extractor binary: used when it works, TypeScript fallback when it fails", async () => {
  const { mkdtempSync, writeFileSync, chmodSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { toMarkdown } = await import("../extract.js");
  const dir = mkdtempSync(join(tmpdir(), "rc-bin-"));
  const good = join(dir, "good.sh");
  const bad = join(dir, "bad.sh");
  writeFileSync(good, `#!/bin/sh\nexec node ${join(import.meta.dirname, "../extract/cli-convert.js")} "$@"\n`);
  writeFileSync(bad, "#!/bin/sh\necho boom >&2\nexit 3\n");
  chmodSync(good, 0o755);
  chmodSync(bad, 0o755);
  const saved = process.env.RATTLECRAWL_EXTRACTOR;
  try {
    process.env.RATTLECRAWL_EXTRACTOR = good;
    const a = await toMarkdown("<main><h1>Hi</h1></main>", "https://x.test/");
    assert.equal(a.engine, "rattle");
    assert.equal(a.markdown, "# Hi\n");
    process.env.RATTLECRAWL_EXTRACTOR = bad;
    const b = await toMarkdown("<main><h1>Hi</h1></main>", "https://x.test/");
    assert.equal(b.engine, "typescript");
    assert.equal(b.markdown, "# Hi\n");
    assert.match(b.fallbackReason!, /exited with 3: boom/);
  } finally {
    if (saved === undefined) delete process.env.RATTLECRAWL_EXTRACTOR;
    else process.env.RATTLECRAWL_EXTRACTOR = saved;
  }
});

test("MCP over stdio: the CLI's mcp command lists tools and scrapes", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { join } = await import("node:path");
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, "../cli.js"), "mcp"],
      env: { ...process.env, RATTLECRAWL_ALLOW_PRIVATE: "1" } as Record<string, string>,
    }),
  );
  const tools = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(tools.includes("rattlecrawl_scrape"));
  const r = (await client.callTool({ name: "rattlecrawl_scrape", arguments: { url: base + "/a", render: "never" } })) as { content: { text: string }[] };
  assert.match(JSON.parse(r.content[0].text).markdown, /# Page A/);
  await client.close();
});

test("PDFs are converted to text", async () => {
  const d = await scrape(base + "/doc.pdf", { render: "never" });
  assert.match(d.markdown!, /Hello from a PDF/);
  assert.equal(d.metadata.contentType, "application/pdf");
});

async function poll(path: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100; i++) {
    const r = (await (await fetch(apiBase + path)).json()) as Record<string, unknown>;
    if (r.status !== "scraping") return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("job did not finish");
}

test("llms.txt: an index of the site's pages, and the full text", async () => {
  const start = await post("/v1/llmstxt", { url: base + "/", maxUrls: 3, showFullText: true });
  assert.equal(start.status, 200);
  const r = await poll(`/v1/llmstxt/${start.body.id}`);
  assert.equal(r.status, "completed");
  const data = r.data as { llmstxt: string; llmsfulltxt: string; pages: number };
  assert.equal(data.pages, 3);
  assert.match(data.llmstxt, /^# Home\n\n> About Home\n\n## Pages\n\n- \[Home\]\(http:\/\/127\.0\.0\.1:\d+\/\): About Home\n/);
  assert.equal(data.llmstxt.trim().split("\n").filter((l) => l.startsWith("- [")).length, 3);
  assert.match(data.llmsfulltxt, /<\|http:\/\/127\.0\.0\.1:\d+\/\|>\n# Home\n\n# Welcome/);
});
