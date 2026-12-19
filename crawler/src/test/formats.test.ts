// The Firecrawl formats and options added after the first release: emails,
// phone numbers, CSS-selector parsing, include/exclude tags, base64 image
// removal, v2 object formats, the maxAge cache, the original file, network
// capture, saved profiles, languages, and the scrape and pdf actions.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

process.env.RATTLECRAWL_ALLOW_PRIVATE = "1";
process.env.RATTLECRAWL_STATE_DIR = mkdtempSync(join(tmpdir(), "rattlecrawl-formats-"));

const { scrape } = await import("../scrape.js");
const { listProfiles } = await import("../profiles.js");
const { closeBrowser, renderAvailable } = await import("../render.js");
const { extractPhoneNumbers } = await import("../extras.js");

const shop = `<!doctype html><html><head><title>Shop</title></head><body>
<nav class="menu"><a href="/">Home</a></nav>
<main>
  <h1 class="title">Widgets</h1>
  <p>Write to <a href="mailto:Sales@Example.com">sales</a> or help@example.org. Call +1 (555) 010-0199 or 555.010.0123.</p>
  <p>Order 20240101 shipped in 2024-01-01.</p>
  <ul class="products">
    <li class="p"><a href="/w/1">Small widget</a> <span class="price">$5</span></li>
    <li class="p"><a href="/w/2">Large widget</a> <span class="price">$9</span></li>
  </ul>
  <div class="ad">Buy now!</div>
  <p><img alt="dot" src="data:image/png;base64,iVBORw0KGgo="></p>
</main></body></html>`;

let site: Server;
let base = "";
const hits = new Map<string, number>();
let lastLanguage = "";

before(async () => {
  site = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.set(u.pathname, (hits.get(u.pathname) ?? 0) + 1);
    const html = (body: string, headers: Record<string, string> = {}) => void res.writeHead(200, { "content-type": "text/html", ...headers }).end(body);
    switch (u.pathname) {
      case "/shop":
        return html(shop);
      case "/lang":
        lastLanguage = String(req.headers["accept-language"] ?? "");
        return html(`<main><h1>Language</h1><p>${lastLanguage}</p></main>`);
      case "/app":
        return html(
          '<main><h1>App</h1><p id="out">loading</p><script>fetch("/api/data.json").then(r => r.json()).then(d => document.getElementById("out").textContent = d.msg)</script></main>',
        );
      case "/api/data.json":
        return void res.writeHead(200, { "content-type": "application/json" }).end('{"msg":"from the API"}');
      case "/login":
        return html(
          '<main><h1>Sign in</h1><input id="user"><button id="go" onclick="document.cookie=\'session=\'+document.getElementById(\'user\').value+\'; path=/; max-age=3600\'; document.getElementById(\'done\').textContent=\'ok\'">Sign in</button><p id="done"></p></main>',
        );
      case "/account": {
        const m = /session=(\w+)/.exec(String(req.headers.cookie ?? ""));
        return html(`<main><h1>Account</h1><p>${m ? `Signed in as ${m[1]}` : "Please sign in"}</p></main>`);
      }
      case "/file.txt":
        return void res.writeHead(200, { "content-type": "text/plain" }).end("plain file");
      default:
        res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});

after(async () => {
  await closeBrowser();
  site.closeAllConnections();
  site.close();
});

test("emails and phone numbers", async () => {
  const d = await scrape(base + "/shop", { formats: ["emails", "phoneNumbers"], render: "never" });
  assert.deepEqual(d.emails!.sort(), ["help@example.org", "sales@example.com"]);
  assert.deepEqual(d.phoneNumbers, ["+1 (555) 010-0199", "555.010.0123"]);
  assert.deepEqual(extractPhoneNumbers('<a href="tel:+44%2020%207946%200958">call</a><p>Version 1.2.3, id 12345678</p>'), ["+44 20 7946 0958"]);
});

test("parse: items, lists, attributes and nested outputs", async () => {
  const d = await scrape(base + "/shop", {
    formats: ["parse"],
    render: "never",
    parseOptions: {
      rules: {
        title: "h1.title",
        firstLink: "li.p a@href",
        missing: ".nope",
        products: { selector: "li.p", type: "list", output: { name: "a", url: "a@href", price: ".price" } },
        prices: { selector: ".price", type: "list" },
      },
    },
  });
  assert.deepEqual(d.parse, {
    title: "Widgets",
    firstLink: base + "/w/1",
    missing: null,
    products: [
      { name: "Small widget", url: base + "/w/1", price: "$5" },
      { name: "Large widget", url: base + "/w/2", price: "$9" },
    ],
    prices: ["$5", "$9"],
  });
  await assert.rejects(scrape(base + "/shop", { formats: ["parse"], render: "never" }), /needs parseOptions\.rules/);
});

test("v2 object formats, include and exclude tags, base64 images", async () => {
  const d = await scrape(base + "/shop", {
    formats: ["markdown", { type: "parse", rules: { t: "h1" } }],
    render: "never",
    excludeTags: [".ad", ".products"],
  });
  assert.deepEqual(d.parse, { t: "Widgets" });
  assert.doesNotMatch(d.markdown!, /Buy now|Small widget/);
  assert.doesNotMatch(d.markdown!, /data:image/); // the converter never emits data: URLs
  const only = await scrape(base + "/shop", { render: "never", includeTags: [".products"] });
  assert.equal(only.markdown!.trim(), `- [Small widget](${base}/w/1) $5\n- [Large widget](${base}/w/2) $9`);
});

test("maxAge serves from the cache; default always fetches", async () => {
  const before = hits.get("/shop") ?? 0;
  const a = await scrape(base + "/shop", { render: "never", maxAge: 60_000 });
  const b = await scrape(base + "/shop", { render: "never", maxAge: 60_000 });
  assert.equal(a.metadata.cacheState, "miss");
  assert.equal(b.metadata.cacheState, "hit");
  assert.equal(b.markdown, a.markdown);
  assert.equal(hits.get("/shop"), before + 1);
  await scrape(base + "/shop", { render: "never" });
  assert.equal(hits.get("/shop"), before + 2);
});

test("file returns the original bytes; languages set Accept-Language", async () => {
  const f = await scrape(base + "/file.txt", { formats: ["file"], render: "never" });
  assert.equal(Buffer.from(f.file!.base64, "base64").toString(), "plain file");
  assert.equal(f.file!.contentType, "text/plain");
  await scrape(base + "/lang", { render: "never", location: { languages: ["de-DE", "en"] } });
  assert.equal(lastLanguage, "de-DE, en;q=0.9");
});

test("network capture, scrape and pdf actions", async (t) => {
  if (!(await renderAvailable())) return t.skip("no browser");
  const d = await scrape(base + "/app", {
    formats: ["markdown", "network"],
    networkOptions: { urls: [base + "/api/*"] },
    actions: [{ type: "wait", selector: "#out:not(:empty)" }, { type: "scrape" }, { type: "pdf" }],
  });
  assert.equal(d.network!.length, 1);
  assert.equal(d.network![0].url, base + "/api/data.json");
  assert.equal(JSON.parse(d.network![0].body!).msg, "from the API");
  assert.match(d.markdown!, /from the API/);
  assert.match(d.actions!.scrapes[0].html, /from the API/);
  assert.match(d.actions!.pdfs[0], /^data:application\/pdf;base64,JVBER/);
});

test("profiles: sign in once with actions, then scrape signed in", async (t) => {
  if (!(await renderAvailable())) return t.skip("no browser");
  await scrape(base + "/login", {
    profile: { name: "test-login", saveChanges: true },
    actions: [{ type: "write", selector: "#user", text: "alice" }, { type: "click", selector: "#go" }, { type: "wait", selector: "#done:not(:empty)" }],
  });
  const p = listProfiles().find((x) => x.name === "test-login")!;
  assert.equal(p.cookies, 1);
  assert.deepEqual(p.domains, ["127.0.0.1"]);
  const signedIn = await scrape(base + "/account", { profile: { name: "test-login" } });
  assert.match(signedIn.markdown!, /Signed in as alice/);
  const anonymous = await scrape(base + "/account", { render: "never" });
  assert.match(anonymous.markdown!, /Please sign in/);
  await assert.rejects(scrape(base + "/account", { profile: { name: "nobody" } }), /no saved profile/);
  await assert.rejects(scrape(base + "/account", { profile: { name: "../x" } }), /profile name/);
});
