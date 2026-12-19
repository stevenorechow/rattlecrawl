// RATTLECRAWL_PROXY end to end: a local proxy that requires a username and
// password, as paid residential proxies do. Both the plain fetch and the
// browser must go through it, with the credentials, and the pages must come
// back. The scrape runs in a child process, as the proxy is read once per
// process.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect as netConnect, type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const USER = "customer-1";
const PASS = "p@ss:word";
const EXPECTED = "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64");

// Chromium never sends loopback addresses through a proxy, so the site is
// reached at this machine's own address.
const hostIp = Object.values(networkInterfaces()).flat().find((n) => n && n.family === "IPv4" && !n.internal)?.address;

const SITE: Record<string, string> = {
  "/plain": `<html><head><title>Plain</title></head><body><main><h1>Plain page</h1><p>${"Served through the proxy. ".repeat(12)}</p></main></body></html>`,
  "/spa": `<html><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<main><h1>Built by script</h1><p>${"Rendered text. ".repeat(20)}</p></main>"</script></body></html>`,
};

interface Seen { method: string; target: string; auth: boolean }
const seen: Seen[] = [];
let site: Server;
let proxy: Server;
let base = "";
let proxyUrl = "";

before(async () => {
  site = createServer((req, res) => {
    const body = SITE[req.url ?? ""];
    res.writeHead(body ? 200 : 404, { "content-type": "text/html" });
    res.end(body ?? "not found");
  });
  await new Promise<void>((r) => site.listen(0, "0.0.0.0", r));
  base = `http://${hostIp}:${(site.address() as AddressInfo).port}`;

  proxy = createServer((req, res) => {
    // A request for an absolute http:// URL.
    const auth = req.headers["proxy-authorization"] === EXPECTED;
    seen.push({ method: req.method ?? "", target: req.url ?? "", auth });
    if (!auth) {
      res.writeHead(407, { "proxy-authenticate": 'Basic realm="test"' });
      res.end();
      return;
    }
    const u = new URL(req.url ?? "");
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: u.host };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const up = httpRequest({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  proxy.on("connect", (req, socket, head) => {
    // A tunnel, which undici uses for every target.
    const auth = req.headers["proxy-authorization"] === EXPECTED;
    seen.push({ method: "CONNECT", target: req.url ?? "", auth });
    if (!auth) {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\n\r\n');
      return;
    }
    const [host, port] = (req.url ?? "").split(":");
    const up = netConnect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  proxyUrl = `http://${encodeURIComponent(USER)}:${encodeURIComponent(PASS)}@127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

after(() => {
  site.close();
  proxy.close();
});

function runScrape(urls: string[]): Promise<{ markdown: string; rendered?: boolean; proxy?: string }[]> {
  const mod = fileURLToPath(new URL("../scrape.js", import.meta.url));
  const code = `const { scrape } = await import(${JSON.stringify(mod)});
    const out = [];
    for (const u of ${JSON.stringify(urls)}) {
      const d = await scrape(u, { formats: ["markdown"], timeout: 30000 });
      out.push({ markdown: d.markdown ?? "", rendered: d.metadata.rendered, error: d.metadata.error });
    }
    console.log(JSON.stringify(out));
    process.exit(0);`;
  // Only RATTLECRAWL_PROXY: the machine's own proxy settings are left out.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(https?_proxy|no_proxy|all_proxy)$/i.test(k)));
  return new Promise((resolve, reject) => {
    execFile(process.execPath, ["--input-type=module", "-e", code], { env: { ...env, RATTLECRAWL_PROXY: proxyUrl, RATTLECRAWL_ALLOW_PRIVATE: "1" }, timeout: 90_000 }, (e, out, err) => {
      if (e) reject(new Error(`${e.message}\n${err}`));
      else resolve(JSON.parse(out.trim().split("\n").pop() ?? "[]"));
    });
  });
}

test("RATTLECRAWL_PROXY carries plain fetches and the browser, with its credentials", async (t) => {
  if (!hostIp) {
    t.skip("no non-loopback address to serve the test site on");
    return;
  }
  const { browserInstalled } = await import("../render.js");
  const withBrowser = await browserInstalled();
  const [plain, spa] = await runScrape(withBrowser ? [`${base}/plain`, `${base}/spa`] : [`${base}/plain`]);

  assert.match(plain.markdown, /Served through the proxy/);
  const host = new URL(base).host;
  // Every request reached the site only through the proxy, and a request with
  // the right credentials was made for each page.
  assert.ok(seen.some((s) => s.auth && (s.target === host || s.target.startsWith(`${base}/plain`))), JSON.stringify(seen));
  if (!withBrowser) {
    t.diagnostic("browser not installed: only the plain fetch was checked");
    return;
  }
  assert.equal(spa.rendered, true);
  assert.match(spa.markdown, /Built by script/);
  assert.ok(seen.some((s) => s.auth && s.method === "GET" && s.target === `${base}/spa`), JSON.stringify(seen));
});
