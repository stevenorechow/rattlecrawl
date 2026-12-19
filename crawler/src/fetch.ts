// HTTP fetching with redirects checked hop by hop, a size cap, a timeout and
// charset decoding. Private and loopback addresses are refused unless
// RATTLECRAWL_ALLOW_PRIVATE=1, so a hosted instance cannot be used to reach
// its own network. Behind a proxy, a name the host cannot resolve itself is
// left for the proxy to resolve (see checkTarget).

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { EnvHttpProxyAgent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { retryAfterMs } from "./block.js";

// Outbound proxy: RATTLECRAWL_PROXY (for example a residential proxy you
// pay for), else the standard HTTPS_PROXY / HTTP_PROXY / NO_PROXY variables.
//
// RATTLECRAWL_PROXY_MODE says when RATTLECRAWL_PROXY is used:
//   fallback (default) requests go out directly, and a page is asked for again
//            through the proxy only after the direct request was blocked or
//            failed. Paid proxies bill by traffic, and some refuse hosts
//            outright; in our runs this mode fetched more pages for about a
//            fiftieth of the traffic.
//   always   every request goes through it, so no site sees this machine's
//            own address.
export type Via = "direct" | "proxy";
export function proxyMode(): "none" | "always" | "fallback" {
  if (!process.env.RATTLECRAWL_PROXY) return "none";
  return process.env.RATTLECRAWL_PROXY_MODE === "always" ? "always" : "fallback";
}

let ownDispatcher: Dispatcher | undefined;
let envDispatcher: Dispatcher | null | undefined;
function proxyDispatcher(via?: Via): Dispatcher | null {
  const mode = proxyMode();
  if (mode === "always" || (mode === "fallback" && via === "proxy")) return (ownDispatcher ??= new ProxyAgent(process.env.RATTLECRAWL_PROXY!));
  if (envDispatcher === undefined) {
    const env = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
    envDispatcher = env ? new EnvHttpProxyAgent() : null;
  }
  return envDispatcher;
}

/** The innermost cause of a failed fetch, with the proxy's host, user, password and any address removed. */
function failureDetail(err: Error): string {
  let c: unknown = err;
  let msg = "";
  for (let i = 0; i < 6 && c instanceof Error; i++) {
    if (c.message) msg = c.message;
    c = c.cause;
  }
  if (!msg || msg === err.message) return "";
  const own = process.env.RATTLECRAWL_PROXY;
  if (own) {
    try {
      const u = new URL(own);
      for (const part of [u.host, u.hostname, u.username, decodeURIComponent(u.username), u.password, decodeURIComponent(u.password)]) {
        if (part.length > 2) msg = msg.split(part).join("[proxy]");
      }
    } catch {
      return "";
    }
    msg = msg.replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "[address]");
  }
  return ` (${msg})`;
}

export function proxyInUse(): "own" | "environment" | "none" {
  return process.env.RATTLECRAWL_PROXY ? "own" : proxyDispatcher("direct") ? "environment" : "none";
}

const MAX_RETRY_WAIT_MS = Number(process.env.RATTLECRAWL_MAX_RETRY_WAIT_MS ?? 10_000);
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

export const USER_AGENT =
  process.env.RATTLECRAWL_USER_AGENT ??
  "Mozilla/5.0 (compatible; rattlecrawl/0.1; +https://github.com/stevenorechow/rattlecrawl)";

export interface FetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  method?: string;
  /** Retries after HTTP 429 or 503 (honouring Retry-After) and after a dropped connection. Default 2. */
  retries?: number;
  /** With RATTLECRAWL_PROXY_MODE=fallback: "proxy" sends this request through the proxy. Default direct. */
  via?: Via;
}

export interface FetchResult {
  url: string; // final URL after redirects
  status: number;
  headers: Record<string, string>;
  contentType: string;
  bytes: Uint8Array;
  text: string; // decoded body
  charset: string;
  truncated: boolean;
  attempts: number;
}

export class FetchError extends Error {
  constructor(message: string, readonly code: string, readonly status = 0) {
    super(message);
  }
}

function privateV4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return privateV4(ip);
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) {
    const tail = v.slice(7);
    if (isIP(tail) === 4) return privateV4(tail);
  }
  return (
    v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") ||
    v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") ||
    v.startsWith("feb") || v.startsWith("ff")
  );
}

export function allowPrivate(): boolean {
  return process.env.RATTLECRAWL_ALLOW_PRIVATE === "1";
}

export async function checkTarget(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new FetchError(`unsupported scheme ${url.protocol}`, "BAD_URL");
  }
  if (allowPrivate()) return;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new FetchError(`refusing private host ${host}`, "PRIVATE_ADDRESS");
  }
  let addresses: { address: string }[];
  try {
    addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  } catch (e) {
    // Behind a proxy, the proxy resolves names and some hosts (sandboxes,
    // locked-down networks) have no resolver of their own. Then the name is
    // left to the proxy, and which addresses it may reach is the proxy's
    // policy. Without a proxy, a name that does not resolve is an error.
    const code = (e as NodeJS.ErrnoException).code;
    if (proxyInUse() !== "none" && (code === "ENOTFOUND" || code === "EAI_AGAIN")) return;
    throw e;
  }
  for (const a of addresses) {
    if (isPrivateAddress(a.address)) {
      throw new FetchError(`refusing private address ${a.address} for ${host}`, "PRIVATE_ADDRESS");
    }
  }
}

export function normalizeUrl(input: string): URL {
  let s = input.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) s = "https://" + s;
  try {
    return new URL(s);
  } catch {
    throw new FetchError(`invalid URL: ${input}`, "BAD_URL");
  }
}

function charsetFrom(contentType: string): string | null {
  const m = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType);
  return m ? m[1].toLowerCase() : null;
}

function sniffMetaCharset(bytes: Uint8Array): string | null {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const m =
    /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head) ??
    /<meta[^>]+content\s*=\s*["'][^"']*charset=([\w.:-]+)/i.exec(head);
  return m ? m[1].toLowerCase() : null;
}

// Windows-1252 is decoded here rather than by TextDecoder: some Node releases
// (23.6 among them) decode it as Latin-1, which turns the euro sign and curly
// quotes into control characters. The web treats the Latin-1 labels as
// Windows-1252 too.
const WINDOWS_1252_LABELS = /^(windows-1252|cp1252|x-cp1252|iso-8859-1|iso8859-1|iso_8859-1|latin1|l1|ascii|us-ascii)$/i;
const C1 = "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";
function decodeWindows1252(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) {
    const chunk = bytes.subarray(at, at + 8192);
    let part = String.fromCharCode(...chunk);
    if (chunk.some((b) => b >= 0x80 && b <= 0x9f)) part = part.replace(/[\u0080-\u009f]/g, (c) => C1[c.charCodeAt(0) - 0x80]);
    parts.push(part);
  }
  return parts.join("");
}

export function decodeBody(bytes: Uint8Array, contentType: string): { text: string; charset: string } {
  let charset = charsetFrom(contentType) ?? sniffMetaCharset(bytes) ?? "utf-8";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) charset = "utf-8";
  try {
    if (WINDOWS_1252_LABELS.test(charset)) return { text: decodeWindows1252(bytes), charset };
    return { text: new TextDecoder(charset).decode(bytes), charset };
  } catch {
    return { text: new TextDecoder("utf-8").decode(bytes), charset: "utf-8" };
  }
}

async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  if (body) {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.length > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - total));
        total = maxBytes;
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return { bytes: out, truncated };
}

export async function fetchUrl(input: string, opts: FetchOptions = {}): Promise<FetchResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxBytes = opts.maxBytes ?? 10 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 10;
  const signal = AbortSignal.timeout(timeoutMs);
  const retries = opts.method && opts.method !== "GET" ? 0 : (opts.retries ?? 2);
  let url = normalizeUrl(input);
  let attempt = 1;
  for (let hop = 0; ; hop++) {
    await checkTarget(url);
    let res: Response;
    try {
      const d = proxyDispatcher(opts.via);
      const doFetch = (d ? (u: URL, i: object) => undiciFetch(u, { ...i, dispatcher: d }) : fetch) as (u: URL, i: RequestInit) => Promise<Response>;
      res = await doFetch(url, {
        method: opts.method ?? "GET",
        redirect: "manual",
        signal,
        headers: {
          "user-agent": USER_AGENT,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "accept-language": "en-US,en;q=0.8",
          ...opts.headers,
        },
      });
    } catch (e) {
      const err = e as Error;
      if (err.name === "TimeoutError" || err.name === "AbortError") {
        throw new FetchError(`timed out after ${timeoutMs} ms: ${url}`, "TIMEOUT");
      }
      if (attempt <= retries) {
        await sleep(500 * attempt, signal).catch(() => {});
        attempt++;
        hop--;
        continue;
      }
      throw new FetchError(`fetch failed for ${url}: ${err.message}${failureDetail(err)}`, "NETWORK");
    }
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      if (hop >= maxRedirects) throw new FetchError(`too many redirects: ${input}`, "REDIRECTS");
      url = new URL(location, url);
      continue;
    }
    if ((res.status === 429 || res.status === 503) && attempt <= retries) {
      const wait = retryAfterMs(res.headers.get("retry-after") ?? undefined) ?? 1000 * 2 ** (attempt - 1);
      if (wait <= MAX_RETRY_WAIT_MS) {
        await res.body?.cancel();
        await sleep(wait, signal).catch(() => {
          throw new FetchError(`timed out after ${timeoutMs} ms: ${url}`, "TIMEOUT");
        });
        attempt++;
        hop--;
        continue;
      }
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k] = v));
    const contentType = headers["content-type"] ?? "";
    const { bytes, truncated } = await readCapped(res.body, maxBytes);
    const { text, charset } = decodeBody(bytes, contentType);
    return { url: url.href, status: res.status, headers, contentType, bytes, text, charset, truncated, attempts: attempt };
  }
}
