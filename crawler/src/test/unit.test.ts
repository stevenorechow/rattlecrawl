import assert from "node:assert/strict";
import { test } from "node:test";
import { lineDiff } from "../changes.js";
import { checkTarget, decodeBody, isPrivateAddress } from "../fetch.js";
import { closeSchema } from "../llm.js";
import { extractLinks, extractMeta } from "../meta.js";
import { isAllowed, parseRobots } from "../robots.js";
import { parseDuckDuckGo } from "../search.js";
import { canonical } from "../crawl.js";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

test("robots: longest match wins, Allow wins ties, wildcards and $", () => {
  const r = parseRobots(`User-agent: *\nDisallow: /private\nAllow: /private/ok\nDisallow: /*.pdf$\nSitemap: https://x.test/s.xml\n\nUser-agent: other\nDisallow: /`);
  assert.equal(isAllowed(r, "/"), true);
  assert.equal(isAllowed(r, "/private/x"), false);
  assert.equal(isAllowed(r, "/private/ok/1"), true);
  assert.equal(isAllowed(r, "/a/b.pdf"), false);
  assert.equal(isAllowed(r, "/a/b.pdf?x"), true);
  assert.deepEqual(r.sitemaps, ["https://x.test/s.xml"]);
});

test("robots: a group for our agent replaces the * group", () => {
  const r = parseRobots(`User-agent: *\nDisallow: /\n\nUser-agent: rattlecrawl\nDisallow: /tmp\n`);
  assert.equal(isAllowed(r, "/page"), true);
  assert.equal(isAllowed(r, "/tmp/x"), false);
});

test("private address detection", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.1", "172.20.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0", "100.64.0.1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700::1111", "172.32.0.1"]) assert.equal(isPrivateAddress(ip), false, ip);
});

test("checkTarget refuses private hosts unless allowed", async () => {
  const saved = process.env.RATTLECRAWL_ALLOW_PRIVATE;
  delete process.env.RATTLECRAWL_ALLOW_PRIVATE;
  try {
    await assert.rejects(checkTarget(new URL("http://127.0.0.1:8080/")), /private/);
    await assert.rejects(checkTarget(new URL("http://localhost/")), /private/);
    await assert.rejects(checkTarget(new URL("http://[::1]/")), /private/);
    await assert.rejects(checkTarget(new URL("file:///etc/passwd")), /scheme/);
  } finally {
    if (saved !== undefined) process.env.RATTLECRAWL_ALLOW_PRIVATE = saved;
  }
});

test("a name the host cannot resolve is left to the proxy, and only then", async () => {
  const { execFile } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const mod = fileURLToPath(new URL("../fetch.js", import.meta.url));
  const run = (env: Record<string, string>) =>
    new Promise<string>((resolve) => {
      const code = `import(${JSON.stringify(mod)}).then((f) => f.checkTarget(new URL("https://no-such-host.invalid/"))).then(() => console.log("allowed"), (e) => console.log("refused " + e.code))`;
      const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(https?_proxy|RATTLECRAWL_PROXY|RATTLECRAWL_ALLOW_PRIVATE)$/i.test(k)));
      execFile(process.execPath, ["-e", code], { env: { ...clean, ...env } }, (_e, out) => resolve(out.trim()));
    });
  assert.equal(await run({ HTTPS_PROXY: "http://127.0.0.1:9" }), "allowed");
  assert.match(await run({}), /^refused (ENOTFOUND|EAI_AGAIN)$/);
});

test("charset decoding from header and meta", () => {
  const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
  assert.equal(decodeBody(latin1, "text/html; charset=iso-8859-1").text, "café");
  const meta = new TextEncoder().encode('<meta charset="windows-1252">');
  const withMeta = new Uint8Array([...meta, 0x80]);
  assert.ok(decodeBody(withMeta, "text/html").text.endsWith("€"));
});

test("metadata and links", () => {
  const html = `<html lang="fr"><head><title>T &amp; U</title><base href="/docs/"><meta name="description" content="D">
    <meta property="og:image" content="img.png"><link rel="canonical" href="https://x.test/c"></head>
    <body><a href="a">A</a><a href="#top">skip</a><a href="javascript:void 0">js</a><a href="https://y.test/b#h">B</a><a href="a">dup</a>
    <script>var s = '<a href="/nope">';</script></body></html>`;
  const m = extractMeta(html, "https://x.test/page");
  assert.equal(m.title, "T & U");
  assert.equal(m.language, "fr");
  assert.equal(m.description, "D");
  assert.equal(m.base, "https://x.test/docs/");
  assert.equal(m.ogImage, "https://x.test/docs/img.png");
  assert.equal(m.canonical, "https://x.test/c");
  assert.deepEqual(extractLinks(html, m.base).map((l) => l.url), ["https://x.test/docs/a", "https://y.test/b"]);
});

test("line diff", () => {
  assert.equal(lineDiff("a\nb\nc", "a\nc\nd"), "- b\n+ d");
  assert.equal(lineDiff("same", "same"), "");
});

test("closeSchema closes objects and lets scalar fields be null", () => {
  const s = closeSchema({
    type: "object",
    properties: {
      a: { type: "object", properties: { b: { type: "string" } } },
      c: { type: "array", items: { type: "string" } },
      rating: { type: "number", description: "Stars" },
      kind: { type: "string", enum: ["x", "y"] },
    },
  });
  assert.deepEqual(s, {
    type: "object",
    additionalProperties: false,
    properties: {
      a: { type: "object", additionalProperties: false, properties: { b: { anyOf: [{ type: "string" }, { type: "null" }] } } },
      c: { type: "array", items: { type: "string" } },
      rating: { anyOf: [{ type: "number" }, { type: "null" }], description: "Stars" },
      kind: { type: "string", enum: ["x", "y"] },
    },
  });
});

test("DuckDuckGo result parsing unwraps redirect links", () => {
  const html = `<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpage&amp;rut=x">Example <b>Page</b></a>
    <a class="result__snippet" href="x">A <b>snippet</b> here</a></div>`;
  assert.deepEqual(parseDuckDuckGo(html, 5), [{ url: "https://example.com/page", title: "Example Page", description: "A snippet here" }]);
});

test("crawl URL canonicalisation", () => {
  assert.equal(canonical(new URL("https://x.test/a/?q=1#h"), false), "https://x.test/a?q=1");
  assert.equal(canonical(new URL("https://x.test/a/?q=1#h"), true), "https://x.test/a");
  assert.equal(canonical(new URL("https://x.test/"), true), "https://x.test/");
});
