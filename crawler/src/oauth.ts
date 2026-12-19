// OAuth 2.1 for the MCP endpoint, so Claude and ChatGPT connectors can sign
// in without putting an API key in a URL. The server is its own
// authorization server: clients register themselves (RFC 7591), send the
// user to /oauth/authorize, where the user pastes their rattlecrawl API key,
// and exchange the code (PKCE S256 required) for an access token that stands
// for that key. Discovery follows the MCP authorization spec: RFC 9728
// protected-resource metadata and RFC 8414 server metadata.
//
// Tokens and clients are kept as SHA-256 hashes in
// RATTLECRAWL_STATE_DIR/oauth.json; codes live in memory for 60 seconds.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { identify, loadKeys, type KeyRecord } from "./accounts.js";

const TOKEN_TTL_S = 30 * 24 * 3600;
const CODE_TTL_MS = 60_000;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const b64url = (b: Buffer) => b.toString("base64url");

interface Client {
  client_id: string;
  client_name?: string;
  redirect_uris: string[];
  created: number;
}
interface Token {
  key: string; // key name
  keyHash: string; // the API key's hash, so revoking the key revokes the token
  expires: number; // epoch seconds
  client_id: string;
  refresh?: boolean;
}
interface Store {
  clients: Record<string, Client>;
  tokens: Record<string, Token>; // sha256(token) -> token
}

function storeFile(): string {
  return process.env.RATTLECRAWL_STATE_DIR ? join(process.env.RATTLECRAWL_STATE_DIR, "oauth.json") : join(homedir(), ".rattlecrawl", "oauth.json");
}

let store: Store | null = null;
function load(): Store {
  if (!store) {
    try {
      store = JSON.parse(readFileSync(storeFile(), "utf8")) as Store;
    } catch {
      store = { clients: {}, tokens: {} };
    }
  }
  return store;
}
function save(): void {
  const s = load();
  const now = Date.now() / 1000;
  for (const [h, t] of Object.entries(s.tokens)) if (t.expires < now) delete s.tokens[h];
  mkdirSync(dirname(storeFile()), { recursive: true });
  writeFileSync(storeFile() + ".tmp", JSON.stringify(s), { mode: 0o600 });
  renameSync(storeFile() + ".tmp", storeFile());
}

const codes = new Map<string, { client_id: string; redirect_uri: string; challenge: string; keyName: string; keyHash: string; expires: number; resource?: string }>();
const pendingForms = new Map<string, number>(); // form nonce -> expiry

export function publicBase(req: IncomingMessage): string {
  const fixed = process.env.RATTLECRAWL_PUBLIC_URL;
  if (fixed) return fixed.replace(/\/+$/, "");
  const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0].trim() || "http";
  const host = (req.headers["x-forwarded-host"] as string | undefined) ?? req.headers.host ?? "localhost";
  return `${proto}://${host}`;
}

export function wwwAuthenticate(req: IncomingMessage): string {
  return `Bearer resource_metadata="${publicBase(req)}/.well-known/oauth-protected-resource"`;
}

/** The key behind an OAuth access token, or null. */
export function keyForToken(token: string): KeyRecord | null {
  if (!token) return null;
  const t = load().tokens[sha256(token)];
  if (!t || t.refresh || t.expires < Date.now() / 1000) return null;
  // Still valid only while the key itself is.
  return identifyByHash(t.keyHash);
}

// identify() takes a key; tokens store the key's hash, so compare hashes here.
function identifyByHash(hash: string): KeyRecord | null {
  for (const k of loadKeys()) if (k.sha256 === hash && !k.disabled) return k;
  return null;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(JSON.stringify(body));
}

function oauthError(res: ServerResponse, status: number, error: string, description: string): void {
  send(res, status, { error, error_description: description });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let s = "";
  for await (const c of req) {
    s += c;
    if (s.length > 64 * 1024) throw new Error("body too large");
  }
  const type = req.headers["content-type"] ?? "";
  if (type.includes("application/json")) {
    const o = JSON.parse(s || "{}") as Record<string, unknown>;
    return new URLSearchParams(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  }
  return new URLSearchParams(s);
}

function validRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}

function authorizePage(params: URLSearchParams, client: Client, nonce: string, error?: string): string {
  const hidden = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "resource", "scope", "response_type"]
    .map((k) => `<input type="hidden" name="${k}" value="${esc(params.get(k) ?? "")}">`)
    .join("");
  const who = esc(client.client_name || "An application");
  const where = esc(new URL(params.get("redirect_uri")!).host);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect to rattlecrawl</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#1a1a1a}
input[type=password]{width:100%;padding:.6rem;font:inherit;border:1px solid #888;border-radius:6px;box-sizing:border-box}
button{margin-top:1rem;padding:.6rem 1.2rem;font:inherit;border:0;border-radius:6px;background:#1a1a1a;color:#fff;cursor:pointer}
.err{color:#b00020}small{color:#555}</style></head><body>
<h1>Connect to rattlecrawl</h1>
<p><strong>${who}</strong> (returning to <code>${where}</code>) wants to use this rattlecrawl server for you. Work it does is charged to your API key.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="nonce" value="${esc(nonce)}">
<label for="k">Your rattlecrawl API key</label><input id="k" type="password" name="api_key" autocomplete="off" required>
<button type="submit">Allow</button></form>
<p><small>The key is checked here and not shared with the application; it receives a token that works only while your key does.</small></p>
</body></html>`;
}

function issueTokens(client_id: string, keyName: string, keyHash: string) {
  const access = "rca-" + b64url(randomBytes(32));
  const refresh = "rcr-" + b64url(randomBytes(32));
  const now = Math.floor(Date.now() / 1000);
  const s = load();
  s.tokens[sha256(access)] = { key: keyName, keyHash, expires: now + TOKEN_TTL_S, client_id };
  s.tokens[sha256(refresh)] = { key: keyName, keyHash, expires: now + 4 * TOKEN_TTL_S, client_id, refresh: true };
  save();
  return { access_token: access, token_type: "Bearer", expires_in: TOKEN_TTL_S, refresh_token: refresh };
}

/** Handles OAuth and discovery paths. Returns false if the path is not one of them. */
export async function handleOAuth(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const method = req.method ?? "GET";
  const base = publicBase(req);

  if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
    send(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ["header"], resource_name: "rattlecrawl" });
    return true;
  }
  if (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration") {
    send(res, 200, {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["mcp"],
    });
    return true;
  }

  if (path === "/oauth/register" && method === "POST") {
    let meta: { redirect_uris?: unknown; client_name?: unknown };
    try {
      let s = "";
      for await (const c of req) {
        s += c;
        if (s.length > 64 * 1024) throw new Error("too large");
      }
      meta = JSON.parse(s || "{}");
    } catch {
      oauthError(res, 400, "invalid_client_metadata", "body must be JSON");
      return true;
    }
    const uris = Array.isArray(meta.redirect_uris) ? meta.redirect_uris.filter((u): u is string => typeof u === "string") : [];
    if (!uris.length || uris.length > 10 || !uris.every(validRedirect)) {
      oauthError(res, 400, "invalid_redirect_uri", "redirect_uris must be https URLs (or http on localhost), without fragments");
      return true;
    }
    const client: Client = {
      client_id: "rcc-" + b64url(randomBytes(16)),
      client_name: typeof meta.client_name === "string" ? meta.client_name.slice(0, 100) : undefined,
      redirect_uris: uris,
      created: Math.floor(Date.now() / 1000),
    };
    load().clients[client.client_id] = client;
    save();
    send(res, 201, { ...client, client_id_issued_at: client.created, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] });
    return true;
  }

  if (path === "/oauth/authorize" && (method === "GET" || method === "POST")) {
    const params = method === "GET" ? new URL(req.url ?? "/", "http://x").searchParams : await readForm(req);
    const client = load().clients[params.get("client_id") ?? ""];
    const redirect = params.get("redirect_uri") ?? "";
    if (!client || !client.redirect_uris.includes(redirect)) {
      // Never redirect to an unregistered URI.
      res.writeHead(400, { "content-type": "text/plain" }).end("unknown client_id or redirect_uri");
      return true;
    }
    const back = (q: Record<string, string>) => {
      const u = new URL(redirect);
      for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
      const state = params.get("state");
      if (state) u.searchParams.set("state", state);
      res.writeHead(302, { location: u.href, "cache-control": "no-store" }).end();
    };
    if (params.get("response_type") !== "code") return back({ error: "unsupported_response_type" }), true;
    if (params.get("code_challenge_method") !== "S256" || !/^[\w-]{43,128}$/.test(params.get("code_challenge") ?? "")) {
      return back({ error: "invalid_request", error_description: "PKCE with S256 is required" }), true;
    }
    const page = (error?: string) => {
      const nonce = b64url(randomBytes(16));
      pendingForms.set(nonce, Date.now() + 10 * 60_000);
      res
        .writeHead(error ? 401 : 200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
          "referrer-policy": "no-referrer",
        })
        .end(authorizePage(params, client, nonce, error));
    };
    if (method === "GET") return page(), true;
    const nonce = params.get("nonce") ?? "";
    const valid = pendingForms.get(nonce);
    pendingForms.delete(nonce);
    if (!valid || valid < Date.now()) return page("The form expired. Please try again."), true;
    const apiKey = params.get("api_key") ?? "";
    const k = identify(apiKey);
    if (!k) return page("That API key is not valid on this server."), true;
    const code = "rcode-" + b64url(randomBytes(24));
    codes.set(code, {
      client_id: client.client_id,
      redirect_uri: redirect,
      challenge: params.get("code_challenge")!,
      keyName: k.name,
      keyHash: k.sha256,
      expires: Date.now() + CODE_TTL_MS,
      resource: params.get("resource") ?? undefined,
    });
    back({ code });
    return true;
  }

  if (path === "/oauth/token" && method === "POST") {
    let p: URLSearchParams;
    try {
      p = await readForm(req);
    } catch {
      oauthError(res, 400, "invalid_request", "unreadable body");
      return true;
    }
    const grant = p.get("grant_type");
    if (grant === "authorization_code") {
      const code = p.get("code") ?? "";
      const c = codes.get(code);
      codes.delete(code); // single use
      if (!c || c.expires < Date.now() || c.client_id !== p.get("client_id") || c.redirect_uri !== p.get("redirect_uri")) {
        oauthError(res, 400, "invalid_grant", "unknown, expired or mismatched code");
        return true;
      }
      const verifier = p.get("code_verifier") ?? "";
      const expect = Buffer.from(c.challenge);
      const got = Buffer.from(b64url(createHash("sha256").update(verifier).digest()));
      if (!/^[\w.~-]{43,128}$/.test(verifier) || expect.length !== got.length || !timingSafeEqual(expect, got)) {
        oauthError(res, 400, "invalid_grant", "PKCE verification failed");
        return true;
      }
      send(res, 200, issueTokens(c.client_id, c.keyName, c.keyHash));
      return true;
    }
    if (grant === "refresh_token") {
      const s = load();
      const h = sha256(p.get("refresh_token") ?? "");
      const t = s.tokens[h];
      if (!t || !t.refresh || t.expires < Date.now() / 1000 || t.client_id !== p.get("client_id") || !identifyByHash(t.keyHash)) {
        oauthError(res, 400, "invalid_grant", "unknown or expired refresh token");
        return true;
      }
      delete s.tokens[h]; // rotate
      send(res, 200, issueTokens(t.client_id, t.key, t.keyHash));
      return true;
    }
    oauthError(res, 400, "unsupported_grant_type", "use authorization_code or refresh_token");
    return true;
  }
  return false;
}
