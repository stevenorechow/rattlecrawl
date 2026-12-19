// HTTP server: a Firecrawl-compatible REST API under /v1 (and /v2), plus the
// MCP endpoint at /mcp (Streamable HTTP, stateless) for Claude and ChatGPT.
// If RATTLECRAWL_API_KEY is set, every route except /health needs
// `Authorization: Bearer <key>`.

import { handleOAuth, keyForToken, wwwAuthenticate } from "./oauth.js";
import { generateLlmsTxt } from "./llmstxt.js";
import { authRequired, charge, CreditsExhausted, chargeCurrent, creditUsage, identify, meter, rateLimit, remainingCredits, type KeyRecord } from "./accounts.js";
import { checkProfileName, deleteProfile, listProfiles } from "./profiles.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { extractBrand } from "./brand.js";
import { crawl, type CrawlOptions } from "./crawl.js";
import { engineInfo } from "./engine.js";
import { FetchError, fetchUrl } from "./fetch.js";
import { cancelJob, createJob, finishJob, getJob, jobView, type Job } from "./jobs.js";
import { LlmError } from "./llm.js";
import { mapSite } from "./map.js";
import { buildMcpServer, VERSION } from "./mcp.js";
import { extractFromUrls, research } from "./research.js";
import { scrape, type ScrapeDocument, type ScrapeOptions } from "./scrape.js";
import { search, searchImages } from "./search.js";

const MAX_BODY = 5 * 1024 * 1024;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "request body too large");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "body is not valid JSON");
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s) });
  res.end(s);
}

function statusFor(e: unknown): number {
  if (e instanceof HttpError) return e.status;
  if (e instanceof FetchError) {
    return { BAD_URL: 400, BAD_REQUEST: 400, PRIVATE_ADDRESS: 403, TIMEOUT: 504, UNSUPPORTED_CONTENT: 415 }[e.code] ?? 502;
  }
  if (e instanceof CreditsExhausted) return 402;
  if (e instanceof LlmError) return e.code === "REFUSAL" ? 422 : 502;
  const status = (e as { status?: number }).status;
  if (status === 401 || status === 403) return 502; // the server's own LLM credentials are wrong
  return 500;
}

// The caller's key record; null when the server has no keys (open), and
// undefined when keys are configured but this one is missing or wrong.
function caller(presented: string): KeyRecord | null | undefined {
  if (!authRequired()) return null;
  return identify(presented) ?? keyForToken(presented) ?? undefined;
}

// Rate limit and credit checks. Returns false after sending the refusal.
function admit(res: ServerResponse, k: KeyRecord | null, consumes: boolean): boolean {
  if (!k) return true;
  const wait = rateLimit(k);
  if (wait > 0) {
    res.setHeader("retry-after", String(Math.ceil(wait / 1000)));
    send(res, 429, { success: false, error: `rate limit of ${k.ratePerMinute} requests a minute reached` });
    return false;
  }
  // Reading job status, cancelling and checking usage stay possible at zero
  // credits; work that consumes credits is also checked page by page.
  if (consumes && remainingCredits(k) === 0) {
    send(res, 402, { success: false, error: "monthly credits used up" });
    return false;
  }
  charge(k.name, 0, true);
  return true;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const v = body[field];
  if (typeof v !== "string" || !v) throw new HttpError(400, `"${field}" is required`);
  return v;
}

function scrapeOptionsFrom(body: Record<string, unknown>): ScrapeOptions {
  const { url: _u, urls: _us, ...rest } = body;
  return rest as ScrapeOptions;
}

// A background job whose whole result arrives at the end.
function startJob(kind: string, work: (job: Job<unknown>) => Promise<unknown>): Job<unknown> {
  const job = createJob<unknown>(kind);
  work(job)
    .then((result) => {
      job.result = result;
      finishJob(job, "completed");
    })
    .catch((e: Error) => finishJob(job, "failed", e.message));
  return job;
}

function startCrawl(url: string, opts: CrawlOptions): Job<ScrapeDocument> {
  const job = createJob<ScrapeDocument>("crawl");
  const limit = opts.limit ?? 100;
  crawl(url, {
    ...opts,
    limit,
    signal: job.controller.signal,
    onDocument: (d) => {
      job.data.push(d);
      job.completed++;
    },
    onDiscovered: (n) => (job.total = Math.min(n, limit)),
    onError: (u, error) => job.errors.push({ url: u, error }),
  })
    .then(() => finishJob(job as Job<unknown>, "completed"))
    .catch((e: Error) => finishJob(job as Job<unknown>, "failed", e.message));
  return job;
}

function startBatch(urls: string[], opts: ScrapeOptions, concurrency = 8): Job<ScrapeDocument> {
  const job = createJob<ScrapeDocument>("batch");
  job.total = urls.length;
  let next = 0;
  const worker = async () => {
    while (next < urls.length && !job.controller.signal.aborted) {
      const u = urls[next++];
      try {
        job.data.push(await scrape(u, opts));
      } catch (e) {
        if (e instanceof CreditsExhausted) {
          job.errors.push({ error: "monthly credits used up; the remaining URLs were not scraped" });
          next = urls.length;
          break;
        }
        job.errors.push({ url: u, error: (e as Error).message });
      }
      job.completed++;
    }
  };
  Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker)).then(() => finishJob(job as Job<unknown>, "completed"));
  return job;
}

async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    // Stateless server: no server-initiated streams or sessions to resume.
    res.writeHead(405, { allow: "POST" }).end();
    return;
  }
  const body = await readBody(req);
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = req.method ?? "GET";

  if (method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
      "access-control-allow-headers": "authorization, content-type, mcp-session-id, mcp-protocol-version",
    }).end();
    return;
  }
  res.setHeader("access-control-allow-origin", "*");
  if (path === "/health" || path === "/") {
    send(res, 200, { ok: true, name: "rattlecrawl", version: VERSION, engine: (await engineInfo()).active });
    return;
  }
  if ((path.startsWith("/.well-known/") || path.startsWith("/oauth/")) && (await handleOAuth(req, res, path))) return;
  // OAuth (above) is the standard way for Claude and ChatGPT connectors to
  // sign in. The MCP endpoint also accepts the key as a path segment,
  // /mcp/<key>, for clients that can do neither OAuth nor headers.
  const keyed = /^\/mcp\/([^/]+)$/.exec(path);
  const presented = keyed ? decodeURIComponent(keyed[1]) : (/^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "");
  const k = caller(presented);
  if (k === undefined || (keyed && !authRequired())) {
    if (path === "/mcp") res.setHeader("www-authenticate", wwwAuthenticate(req));
    send(res, 401, { success: false, error: "missing or wrong API key" });
    return;
  }
  if (!admit(res, k, method === "POST" && path.startsWith("/v"))) return;
  return k ? meter.run({ name: k.name }, () => routeApi(req, res, url, path, method, k)) : routeApi(req, res, url, path, method, k);
}

async function routeApi(req: IncomingMessage, res: ServerResponse, url: URL, path: string, method: string, k: KeyRecord | null): Promise<void> {
  if (path === "/mcp" || /^\/mcp\/[^/]+$/.test(path)) return handleMcp(req, res);

  const m = /^\/v[12](\/.*)$/.exec(path);
  if (!m) throw new HttpError(404, "not found");
  const p = m[1];
  const body = (method === "POST" ? await readBody(req) : {}) as Record<string, unknown>;
  const skip = Number(url.searchParams.get("skip") ?? 0) || 0;

  if (method === "POST" && p === "/scrape") {
    send(res, 200, { success: true, data: await scrape(requireString(body, "url"), scrapeOptionsFrom(body)) });
  } else if (method === "POST" && p === "/batch/scrape") {
    const urls = body.urls;
    if (!Array.isArray(urls) || !urls.length || urls.some((u) => typeof u !== "string")) throw new HttpError(400, '"urls" must be a non-empty array of strings');
    if (urls.length > 1000) throw new HttpError(400, "at most 1000 URLs per batch");
    const { maxConcurrency, ...opts } = scrapeOptionsFrom(body) as ScrapeOptions & { maxConcurrency?: number };
    const job = startBatch(urls as string[], opts, Math.max(1, Math.min(Number(maxConcurrency) || 8, 32)));
    send(res, 200, { success: true, id: job.id, url: `/v1/batch/scrape/${job.id}` });
  } else if (method === "POST" && p === "/crawl") {
    const job = startCrawl(requireString(body, "url"), body as CrawlOptions);
    send(res, 200, { success: true, id: job.id, url: `/v1/crawl/${job.id}` });
  } else if (method === "POST" && p === "/llmstxt") {
    const target = requireString(body, "url");
    const job = startJob("llmstxt", (j) =>
      generateLlmsTxt(target, {
        maxUrls: body.maxUrls as number | undefined,
        showFullText: !!body.showFullText,
        signal: j.controller.signal,
        onPage: (n, total) => ((j.completed = n), (j.total = total)),
      }),
    );
    send(res, 200, { success: true, id: job.id, url: `/v1/llmstxt/${job.id}` });
  } else if (method === "POST" && p === "/deep-research") {
    const question = typeof body.query === "string" ? body.query : requireString(body, "question");
    const job = startJob("research", () => research(question, { maxSources: (body.maxUrls ?? body.maxSources) as number | undefined }));
    send(res, 200, { success: true, id: job.id, url: `/v1/deep-research/${job.id}` });
  } else if ((method === "GET" || method === "DELETE") && /^\/(llmstxt|deep-research)\/[\w-]+$/.test(p)) {
    const id = p.split("/").pop()!;
    if (method === "DELETE") {
      const ok = cancelJob(id);
      send(res, ok ? 200 : 404, { success: ok, status: ok ? "cancelled" : "not found" });
      return;
    }
    const job = getJob(id);
    if (!job) throw new HttpError(404, "no such job");
    const r = job.result as Record<string, unknown> | undefined;
    const data = job.kind === "research" && r ? { finalAnalysis: r.answer, sources: r.sources, model: r.model } : (r ?? {});
    send(res, 200, { success: true, id: job.id, status: job.status, data, errors: job.errors, expiresAt: job.expiresAt });
  } else if ((method === "GET" || method === "DELETE") && /^\/(crawl|batch\/scrape)\/[\w-]+$/.test(p)) {
    const id = p.split("/").pop()!;
    if (method === "DELETE") {
      const ok = cancelJob(id);
      send(res, ok ? 200 : 404, { success: ok, status: ok ? "cancelled" : "not found" });
      return;
    }
    const job = getJob(id);
    if (!job) throw new HttpError(404, "no such job");
    send(res, 200, jobView(job, skip));
  } else if (method === "POST" && p === "/map") {
    chargeCurrent(1);
    send(res, 200, { success: true, links: await mapSite(requireString(body, "url"), body) });
  } else if (method === "POST" && p === "/search") {
    const query = requireString(body, "query");
    const opts = {
      limit: body.limit as number | undefined,
      lang: body.lang as string | undefined,
      country: body.country as string | undefined,
      scrapeOptions: body.scrapeOptions as ScrapeOptions | undefined,
    };
    // Firecrawl v2: sources selects result groups and data becomes { web, images }.
    const sources = Array.isArray(body.sources) ? (body.sources as unknown[]).map((x) => (typeof x === "string" ? x : (x as { type?: string })?.type)) : null;
    if (!sources) {
      send(res, 200, { success: true, data: await search(query, opts) });
    } else {
      const unknown = sources.filter((x) => x !== "web" && x !== "images");
      if (unknown.length) throw new HttpError(400, `unsupported sources: ${unknown.join(", ")} (rattlecrawl has web and images)`);
      const [web, images] = await Promise.all([
        sources.includes("web") ? search(query, opts) : undefined,
        sources.includes("images") ? searchImages(query, opts) : undefined,
      ]);
      send(res, 200, { success: true, data: { ...(web ? { web } : {}), ...(images ? { images } : {}) } });
    }
  } else if (method === "POST" && p === "/extract") {
    const urls = body.urls;
    if (!Array.isArray(urls) || !urls.length) throw new HttpError(400, '"urls" must be a non-empty array');
    const r = await extractFromUrls(urls as string[], { prompt: body.prompt as string, schema: body.schema as Record<string, unknown>, enableWebSearch: !!body.enableWebSearch });
    send(res, 200, { success: true, status: "completed", ...r });
  } else if (method === "POST" && p === "/research") {
    send(res, 200, { success: true, data: await research(requireString(body, "question"), { maxSources: body.maxSources as number | undefined }) });
  } else if (method === "POST" && p === "/brand") {
    const r = await fetchUrl(requireString(body, "url"));
    chargeCurrent(1);
    send(res, 200, { success: true, data: await extractBrand(r.text, r.url) });
  } else if (method === "GET" && (p === "/team/credit-usage" || p === "/team/usage")) {
    if (!k) throw new HttpError(404, "usage is counted only when the server has API keys");
    send(res, 200, { success: true, data: creditUsage(k) });
  } else if (method === "GET" && p === "/profiles") {
    send(res, 200, { success: true, data: listProfiles() });
  } else if (method === "DELETE" && /^\/profiles\/[\w.-]+$/.test(p)) {
    const ok = deleteProfile(checkProfileName(p.split("/").pop()));
    send(res, ok ? 200 : 404, { success: ok });
  } else if (method === "GET" && p === "/engine") {
    send(res, 200, { success: true, data: await engineInfo() });
  } else {
    throw new HttpError(404, "not found");
  }
}

export function startServer(port = Number(process.env.PORT ?? 3002), host = process.env.HOST ?? "127.0.0.1"): Promise<Server> {
  const server = createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      send(res, statusFor(e), { success: false, error: (e as Error).message, code: (e as { code?: string }).code });
    });
  });
  server.requestTimeout = 10 * 60 * 1000;
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
