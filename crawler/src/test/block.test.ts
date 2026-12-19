// Bot checks and rate limits, against a local server that imitates them.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

process.env.RATTLECRAWL_ALLOW_PRIVATE = "1";
process.env.RATTLECRAWL_MAX_RETRY_WAIT_MS = "3000";

const { detectBlock, retryAfterMs } = await import("../block.js");
const { fetchUrl } = await import("../fetch.js");
const { scrape } = await import("../scrape.js");
const { closeBrowser, renderAvailable } = await import("../render.js");

const article = "<html><head><title>Real page</title></head><body><main><h1>Real content</h1><p>" + "Text. ".repeat(80) + "</p></main></body></html>";

test("detectBlock recognises common bot checks and leaves ordinary pages alone", () => {
  const cf = '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';
  assert.equal(detectBlock(403, {}, cf)?.vendor, "cloudflare");
  assert.equal(detectBlock(200, { "cf-mitigated": "challenge" }, "<html></html>")?.vendor, "cloudflare");
  assert.equal(detectBlock(403, {}, '<script src="https://geo.captcha-delivery.com/captcha/"></script>')?.vendor, "datadome");
  assert.equal(detectBlock(403, { server: "cloudflare" }, '<p>Ray ID: 1</p><script src="https://ct.captcha-delivery.com/c.js"></script>')?.vendor, "datadome");
  assert.equal(detectBlock(403, {}, '<div id="px-captcha"></div>')?.vendor, "perimeterx");
  assert.equal(detectBlock(200, {}, "<p>Request unsuccessful. Incapsula incident ID: 123</p>")?.vendor, "imperva");
  assert.equal(detectBlock(403, { server: "AkamaiGHost" }, "<h1>Access Denied</h1>")?.vendor, "akamai");
  assert.equal(detectBlock(429, {}, "<p>We detected unusual traffic. Please verify you are human.</p>")?.vendor, "generic");
  assert.equal(detectBlock(200, {}, "<p>Our blog post about CAPTCHA design and unusual traffic.</p>"), null);
  // Vendor scripts and headers on ordinary pages are not blocks.
  const jsd = '<html><head><title>News</title></head><body><p>Story</p><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></body></html>';
  assert.equal(detectBlock(200, { server: "cloudflare" }, jsd), null);
  assert.equal(detectBlock(200, { "x-datadome": "protected" }, "<p>Shop</p>"), null);
  assert.equal(detectBlock(200, {}, '<script src="/_Incapsula_Resource?SWJIYLWA=x"></script><p>Bank</p>'), null);
  assert.equal(detectBlock(403, { server: "cloudflare" }, jsd)?.vendor, "cloudflare");
  assert.equal(detectBlock(404, {}, "<h1>Not found</h1>"), null);
});

test("retryAfterMs reads seconds and HTTP dates", () => {
  assert.equal(retryAfterMs("3"), 3000);
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 4000), 6000);
  assert.equal(retryAfterMs("soon"), null);
  assert.equal(retryAfterMs(undefined), null);
});

let site: Server;
let base = "";
const hits = new Map<string, number>();

before(async () => {
  site = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const n = (hits.get(path) ?? 0) + 1;
    hits.set(path, n);
    const html = (status: number, body: string, headers: Record<string, string> = {}) =>
      void res.writeHead(status, { "content-type": "text/html", ...headers }).end(body);
    switch (path) {
      case "/challenge":
        // Like a JavaScript challenge: a script sets a cookie and reloads.
        if ((req.headers.cookie ?? "").includes("passed=1")) return html(200, article);
        return html(
          403,
          '<html><head><title>Just a moment...</title></head><body><p>Checking your browser.</p>' +
            '<script>setTimeout(() => { document.cookie = "passed=1; path=/"; location.reload(); }, 200)</script></body></html>',
          { server: "cloudflare" },
        );
      case "/captcha":
        return html(403, '<html><head><title>Verify</title></head><body><div id="px-captcha"></div><p>Press and hold.</p></body></html>');
      case "/ratelimit":
        return n === 1 ? html(429, "slow down", { "retry-after": "1" }) : html(200, article);
      case "/busy":
        return n <= 2 ? html(503, "busy") : html(200, article);
      case "/toolong":
        return html(429, "come back tomorrow", { "retry-after": "86400" });
      default:
        return html(404, "no");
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

test("429 with Retry-After and 503 are retried; long waits are not", async () => {
  const a = await fetchUrl(base + "/ratelimit");
  assert.equal(a.status, 200);
  assert.equal(a.attempts, 2);
  const b = await fetchUrl(base + "/busy");
  assert.equal(b.status, 200);
  assert.equal(b.attempts, 3);
  const c = await fetchUrl(base + "/toolong");
  assert.equal(c.status, 429);
  assert.equal(c.attempts, 1);
});

test("a JavaScript challenge is passed by retrying in the browser", async (t) => {
  if (!(await renderAvailable())) return t.skip("no browser");
  const d = await scrape(base + "/challenge");
  assert.equal(d.metadata.blocked, undefined);
  assert.equal(d.metadata.unblockedBy, "browser");
  assert.equal(d.metadata.statusCode, 200);
  assert.match(d.markdown!, /# Real content/);
});

test("a CAPTCHA wall is reported, not returned as content", async () => {
  const d = await scrape(base + "/captcha", { render: "never" });
  assert.equal(d.metadata.blocked?.vendor, "perimeterx");
  assert.match(d.metadata.error!, /^blocked: /);
  assert.match(d.warning!, /does not solve CAPTCHAs/);
});
