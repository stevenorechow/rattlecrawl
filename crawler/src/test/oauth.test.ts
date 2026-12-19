// The OAuth flow a Claude or ChatGPT connector runs against the MCP
// endpoint: discovery, registration, consent with an API key, code exchange
// with PKCE, refresh, and MCP calls with the token.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

const dir = mkdtempSync(join(tmpdir(), "rattlecrawl-oauth-"));
process.env.RATTLECRAWL_STATE_DIR = dir;
process.env.RATTLECRAWL_KEYS_FILE = join(dir, "keys.json");
delete process.env.RATTLECRAWL_API_KEY;
delete process.env.RATTLECRAWL_PUBLIC_URL;

const { addKey } = await import("../accounts.js");
const { startServer } = await import("../server.js");

let api: Server;
let base = "";
let key = "";
const REDIRECT = "https://client.example/callback";

before(async () => {
  key = addKey("alice");
  api = await startServer(0, "127.0.0.1");
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

after(() => {
  api.closeAllConnections();
  api.close();
});

const json = async (r: Response) => ({ status: r.status, body: (await r.json()) as Record<string, any>, headers: r.headers });
const form = (o: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(o).toString(),
  redirect: "manual" as const,
});

const mcpList = (token: string) =>
  fetch(base + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

async function authorize(clientId: string, challenge: string, apiKey: string, state = "s1") {
  const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state });
  const page = await fetch(`${base}/oauth/authorize?${q}`);
  const html = await page.text();
  const nonce = /name="nonce" value="([^"]+)"/.exec(html)![1];
  return fetch(base + "/oauth/authorize", form({ ...Object.fromEntries(q), nonce, api_key: apiKey }));
}

test("unauthenticated MCP calls point the client at the OAuth metadata", async () => {
  const r = await mcpList("");
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("www-authenticate"), `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`);
  const pr = await json(await fetch(base + "/.well-known/oauth-protected-resource"));
  assert.deepEqual(pr.body.authorization_servers, [base]);
  const as = await json(await fetch(base + "/.well-known/oauth-authorization-server"));
  assert.equal(as.body.token_endpoint, `${base}/oauth/token`);
  assert.deepEqual(as.body.code_challenge_methods_supported, ["S256"]);
});

test("register, consent with an API key, exchange with PKCE, call MCP, refresh", async () => {
  const reg = await json(await fetch(base + "/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test <Client>", redirect_uris: [REDIRECT] }) }));
  assert.equal(reg.status, 201);
  const clientId = reg.body.client_id as string;

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  const page = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256" })}`);
  const html = await page.text();
  assert.match(html, /<strong>Test &#60;Client&#62;<\/strong>/); // escaped
  assert.equal(page.headers.get("x-frame-options"), "DENY");

  const wrong = await authorize(clientId, challenge, "rc-not-a-key");
  assert.equal(wrong.status, 401);

  const ok = await authorize(clientId, challenge, key);
  assert.equal(ok.status, 302);
  const loc = new URL(ok.headers.get("location")!);
  assert.equal(loc.origin + loc.pathname, REDIRECT);
  assert.equal(loc.searchParams.get("state"), "s1");
  const code = loc.searchParams.get("code")!;

  const badVerifier = await json(await fetch(base + "/oauth/token", form({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: "x".repeat(43) })));
  assert.equal(badVerifier.body.error, "invalid_grant");
  // The failed attempt used up the code.
  const reuse = await json(await fetch(base + "/oauth/token", form({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier })));
  assert.equal(reuse.body.error, "invalid_grant");

  const loc2 = new URL((await authorize(clientId, challenge, key)).headers.get("location")!);
  const tok = await json(await fetch(base + "/oauth/token", form({ grant_type: "authorization_code", code: loc2.searchParams.get("code")!, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier })));
  assert.equal(tok.status, 200);
  assert.equal(tok.body.token_type, "Bearer");

  const tools = await mcpList(tok.body.access_token);
  assert.equal(tools.status, 200);
  assert.match(await tools.text(), /rattlecrawl_scrape/);
  // The refresh token is not an access token.
  assert.equal((await mcpList(tok.body.refresh_token)).status, 401);

  const ref = await json(await fetch(base + "/oauth/token", form({ grant_type: "refresh_token", refresh_token: tok.body.refresh_token, client_id: clientId })));
  assert.equal(ref.status, 200);
  assert.equal((await mcpList(ref.body.access_token)).status, 200);
  const again = await json(await fetch(base + "/oauth/token", form({ grant_type: "refresh_token", refresh_token: tok.body.refresh_token, client_id: clientId })));
  assert.equal(again.body.error, "invalid_grant"); // rotated
});

test("unregistered redirect URIs and missing PKCE are refused", async () => {
  const reg = await json(await fetch(base + "/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) }));
  const id = reg.body.client_id;
  const evil = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: "https://evil.example/cb", code_challenge: "a".repeat(43), code_challenge_method: "S256" })}`, { redirect: "manual" });
  assert.equal(evil.status, 400);
  const noPkce = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: REDIRECT })}`, { redirect: "manual" });
  assert.equal(noPkce.status, 302);
  assert.equal(new URL(noPkce.headers.get("location")!).searchParams.get("error"), "invalid_request");
  const badReg = await fetch(base + "/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }) });
  assert.equal(badReg.status, 400);
});

test("the MCP SDK's own OAuth client completes the flow, then connects", async () => {
  const { auth } = await import("@modelcontextprotocol/sdk/client/auth.js");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  let info: any, tokens: any, verifier = "", sentTo: URL | null = null;
  const provider = {
    get redirectUrl() {
      return REDIRECT;
    },
    get clientMetadata() {
      return { client_name: "SDK client", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
    },
    clientInformation: () => info,
    saveClientInformation: (i: unknown) => void (info = i),
    tokens: () => tokens,
    saveTokens: (t: unknown) => void (tokens = t),
    redirectToAuthorization: (u: URL) => void (sentTo = u),
    saveCodeVerifier: (v: string) => void (verifier = v),
    codeVerifier: () => verifier,
  };
  const serverUrl = base + "/mcp";
  assert.equal(await auth(provider, { serverUrl }), "REDIRECT");
  // Play the user: open the consent page and allow with the API key.
  const page = await (await fetch(sentTo!)).text();
  const nonce = /name="nonce" value="([^"]+)"/.exec(page)![1];
  const allow = await fetch(base + "/oauth/authorize", form({ ...Object.fromEntries(sentTo!.searchParams), nonce, api_key: key }));
  const code = new URL(allow.headers.get("location")!).searchParams.get("code")!;
  assert.equal(await auth(provider, { serverUrl, authorizationCode: code }), "AUTHORIZED");
  const client = new Client({ name: "sdk", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(serverUrl), { authProvider: provider }));
  const { tools } = await client.listTools();
  assert.ok(tools.some((t) => t.name === "rattlecrawl_scrape"));
  await client.close();
});
