// MCP server exposing rattlecrawl's tools. Claude (Desktop, Code, claude.ai
// connectors) and ChatGPT (connectors / developer mode) can use it over stdio
// or Streamable HTTP. `search` and `fetch` follow the shape ChatGPT's
// connectors expect; the rattlecrawl_* tools cover everything else.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { metered } from "./accounts.js";
import { extractBrand } from "./brand.js";
import { crawl } from "./crawl.js";
import { engineInfo } from "./engine.js";
import { fetchUrl } from "./fetch.js";
import { cancelJob, createJob, finishJob, getJob, jobView } from "./jobs.js";
import { mapSite } from "./map.js";
import { extractFromUrls, research } from "./research.js";
import { generateLlmsTxt } from "./llmstxt.js";
import { listProfiles } from "./profiles.js";
import { scrape, type Format, type ScrapeDocument, type ScrapeOptions } from "./scrape.js";
import { search, searchImages } from "./search.js";
import { summarize } from "./llm.js";

export const VERSION = "0.1.0";

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

const failure = (e: unknown) => ({ ...text(`Error: ${(e as Error).message}`), isError: true });

const readOnly = { readOnlyHint: true, openWorldHint: true, destructiveHint: false, idempotentHint: true };

const formatEnum = z.enum([
  "markdown", "html", "rawHtml", "links", "images", "screenshot", "screenshot@fullPage", "summary", "changeTracking", "branding",
  "emails", "phoneNumbers", "parse", "network", "file",
]);

const actionSchema = z.union([
  z.object({ type: z.literal("wait"), milliseconds: z.number().int().min(0).max(30000).optional(), selector: z.string().optional() }),
  z.object({ type: z.literal("click"), selector: z.string() }),
  z.object({ type: z.literal("write"), text: z.string(), selector: z.string().optional() }),
  z.object({ type: z.literal("press"), key: z.string() }),
  z.object({ type: z.literal("scroll"), direction: z.enum(["up", "down"]).optional(), amount: z.number().optional() }),
  z.object({ type: z.literal("screenshot"), fullPage: z.boolean().optional() }),
  z.object({ type: z.literal("executeJavascript"), script: z.string() }),
  z.object({ type: z.literal("scrape") }),
  z.object({ type: z.literal("pdf"), landscape: z.boolean().optional(), format: z.string().optional() }),
]);

function compact(doc: ScrapeDocument) {
  return { ...doc, metadata: { ...doc.metadata } };
}

// Every tool result ends with the credits the call charged and what is left
// this month, as text the model sees and in _meta for clients.
function reportCredits(server: McpServer): void {
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { registerTool: unknown }).registerTool = (name: string, config: unknown, handler: (...a: unknown[]) => Promise<ToolResult>) =>
    register(name, config, async (...args: unknown[]) => {
      const { result, credits } = await metered(() => handler(...args));
      if (!credits) return result;
      // ChatGPT's search and fetch tools have a fixed result shape; the cost goes in _meta only.
      if (name === "search" || name === "fetch") return { ...result, _meta: { ...result._meta, "rattlecrawl/credits": credits } };
      const note = `Credits: ${credits.used} used by this call${credits.remaining !== null ? `, ${credits.remaining} left this month` : ""}.`;
      return { ...result, content: [...(result.content ?? []), { type: "text" as const, text: note }], _meta: { ...result._meta, "rattlecrawl/credits": credits } };
    });
}

type ToolResult = { content?: { type: "text"; text: string }[]; _meta?: Record<string, unknown>; [k: string]: unknown };

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "rattlecrawl", version: VERSION });
  reportCredits(server);

  server.registerTool(
    "search",
    {
      title: "Search the web",
      description: "Search the web. Returns result ids (URLs) with titles; pass an id to `fetch` to read the page.",
      inputSchema: { query: z.string().describe("Search query") },
      annotations: readOnly,
    },
    async ({ query }) => {
      try {
        const results = await search(query, { limit: 8 });
        return text({ results: results.map((r) => ({ id: r.url, title: r.title, url: r.url, text: r.description })) });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "fetch",
    {
      title: "Fetch a page as Markdown",
      description: "Fetch a URL (or a search result id) and return its main content as clean Markdown.",
      inputSchema: { id: z.string().describe("URL or search result id") },
      annotations: readOnly,
    },
    async ({ id }) => {
      try {
        const d = await scrape(id, { formats: ["markdown"] });
        return text({ id, title: d.metadata.title ?? id, text: d.markdown ?? "", url: d.metadata.url, metadata: { engine: d.metadata.engine, statusCode: d.metadata.statusCode } });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_scrape",
    {
      title: "Scrape a page",
      description:
        "Scrape one URL. Returns Markdown by default; can also return cleaned HTML, raw HTML, links, images, a screenshot, a summary, " +
        "change tracking against the last scrape, or brand identity. JavaScript-heavy pages are rendered in a headless browser automatically.",
      inputSchema: {
        url: z.string().describe("Page URL"),
        formats: z.array(formatEnum).optional().describe("Output formats (default: markdown)"),
        onlyMainContent: z.boolean().optional().describe("Drop navigation, headers, footers and sidebars (default true)"),
        waitFor: z.number().int().min(0).max(30000).optional().describe("Extra milliseconds to wait after load (forces browser rendering)"),
        render: z.enum(["auto", "always", "never"]).optional().describe("Browser rendering policy (default auto)"),
        mobile: z.boolean().optional(),
        includeTags: z.array(z.string()).optional().describe("CSS selectors to keep; everything else is dropped"),
        excludeTags: z.array(z.string()).optional().describe("CSS selectors to drop"),
        parseRules: z.record(z.string(), z.any()).optional().describe('For the "parse" format: field -> "css selector", "selector@attr", or { selector, type: "item"|"list", output }'),
        networkUrls: z.array(z.string()).max(10).optional().describe('For the "network" format: URL globs of browser responses to capture'),
        maxAge: z.number().int().min(0).optional().describe("Accept a cached result up to this many milliseconds old"),
        languages: z.array(z.string()).optional().describe("Preferred languages, such as ['de-DE']"),
        profile: z.string().optional().describe("Name of a saved browser profile (signed-in cookies) to use; see rattlecrawl_profiles"),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        return text(
          compact(
            await scrape(a.url, {
              formats: a.formats as Format[] | undefined,
              onlyMainContent: a.onlyMainContent,
              waitFor: a.waitFor,
              render: a.waitFor ? "always" : a.render,
              mobile: a.mobile,
              includeTags: a.includeTags,
              excludeTags: a.excludeTags,
              parseOptions: a.parseRules ? { rules: a.parseRules } : undefined,
              networkOptions: a.networkUrls ? { urls: a.networkUrls } : undefined,
              maxAge: a.maxAge,
              location: a.languages ? { languages: a.languages } : undefined,
              profile: a.profile ? { name: a.profile } : undefined,
            }),
          ),
        );
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_interact",
    {
      title: "Act on a page, then scrape it",
      description:
        "Open a URL in a browser, run actions (click, type, press keys, scroll, wait, run JavaScript, take screenshots, capture HTML or a PDF), " +
        "then return the page. Actions can change things on the site, such as submitting a form. With saveProfile, the cookies and local " +
        "storage at the end are saved under that name (for example after signing in), for later scrapes with `profile`.",
      inputSchema: {
        url: z.string(),
        actions: z.array(actionSchema).min(1).max(50),
        formats: z.array(formatEnum).optional(),
        profile: z.string().optional().describe("Saved profile to start from, unchanged"),
        saveProfile: z.string().optional().describe("Start from this profile if it exists, and save the cookies and storage under it afterwards"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async (a) => {
      try {
        if (a.profile && a.saveProfile && a.profile !== a.saveProfile) throw new Error("give profile or saveProfile, not two different names");
        const name = a.saveProfile ?? a.profile;
        return text(
          compact(
            await scrape(a.url, {
              formats: a.formats as Format[] | undefined,
              actions: a.actions as ScrapeOptions["actions"],
              profile: name ? { name, saveChanges: !!a.saveProfile } : undefined,
            }),
          ),
        );
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_batch_scrape",
    {
      title: "Scrape several pages",
      description: "Scrape up to 50 URLs in parallel and return Markdown for each.",
      inputSchema: { urls: z.array(z.string()).min(1).max(50), onlyMainContent: z.boolean().optional() },
      annotations: readOnly,
    },
    async ({ urls, onlyMainContent }) => {
      const results = await Promise.all(
        urls.map((u) =>
          scrape(u, { onlyMainContent })
            .then((d) => ({ url: u, title: d.metadata.title, markdown: d.markdown }))
            .catch((e: Error) => ({ url: u, error: e.message })),
        ),
      );
      return text(results);
    },
  );

  server.registerTool(
    "rattlecrawl_map",
    {
      title: "Map a site's URLs",
      description: "List a website's URLs from its sitemaps and links, optionally filtered by a search term.",
      inputSchema: {
        url: z.string(),
        search: z.string().optional(),
        limit: z.number().int().min(1).max(30000).optional(),
        includeSubdomains: z.boolean().optional(),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        return text({ links: await mapSite(a.url, a) });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_crawl",
    {
      title: "Crawl a site",
      description:
        "Crawl a website from a start URL and return each page as Markdown. Limits above 25 pages start a background job; " +
        "poll it with rattlecrawl_crawl_status.",
      inputSchema: {
        url: z.string(),
        limit: z.number().int().min(1).max(1000).optional().describe("Maximum pages (default 10)"),
        maxDepth: z.number().int().min(0).max(20).optional(),
        includePaths: z.array(z.string()).optional().describe("Regexes a path must match"),
        excludePaths: z.array(z.string()).optional().describe("Regexes that exclude a path"),
        allowSubdomains: z.boolean().optional(),
      },
      annotations: readOnly,
    },
    async (a) => {
      const limit = a.limit ?? 10;
      const job = createJob<ScrapeDocument>("crawl");
      const run = crawl(a.url, {
        ...a,
        limit,
        signal: job.controller.signal,
        onDocument: (d) => {
          job.data.push(d);
          job.completed++;
        },
        onDiscovered: (n) => (job.total = Math.min(n, limit)),
        onError: (url, error) => job.errors.push({ url, error }),
      })
        .then(() => finishJob(job, "completed"))
        .catch((e: Error) => finishJob(job, "failed", e.message));
      if (limit > 25) return text({ id: job.id, status: "scraping", message: "Crawl started; poll rattlecrawl_crawl_status with this id." });
      await run;
      return text(jobView(job, 0, limit));
    },
  );

  server.registerTool(
    "rattlecrawl_crawl_status",
    {
      title: "Job status",
      description:
        "Status and results of a background job: a crawl, a research question or an llms.txt. Use `skip` to page through crawl results; " +
        "`cancel: true` stops the job.",
      inputSchema: { id: z.string(), skip: z.number().int().min(0).optional(), cancel: z.boolean().optional() },
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async ({ id, skip, cancel }) => {
      if (cancel) return text({ cancelled: cancelJob(id) });
      const job = getJob(id);
      return job ? text(jobView(job, skip ?? 0, 20)) : failure(new Error("no such job (jobs expire an hour after they finish)"));
    },
  );

  server.registerTool(
    "rattlecrawl_search",
    {
      title: "Search and scrape",
      description:
        "Web search; with scrape=true each result's page is also returned as Markdown. " +
        'type "images" searches for images instead and returns image file URLs with their pages.',
      inputSchema: {
        query: z.string(),
        limit: z.number().int().min(1).max(20).optional(),
        scrape: z.boolean().optional(),
        type: z.enum(["web", "images"]).optional(),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        if (a.type === "images") return text(await searchImages(a.query, { limit: a.limit }));
        return text(await search(a.query, { limit: a.limit, scrapeOptions: a.scrape ? { formats: ["markdown"] } : undefined }));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_extract",
    {
      title: "Extract structured data",
      description:
        "Extract structured JSON from one or more pages with Claude, following a JSON Schema and/or a prompt. " +
        "A URL ending in /* crawls that section. Needs an Anthropic API key on the server.",
      inputSchema: {
        urls: z.array(z.string()).min(1).max(20),
        prompt: z.string().optional(),
        schema: z.record(z.string(), z.unknown()).optional().describe("JSON Schema for the result"),
        enableWebSearch: z.boolean().optional(),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        return text(await extractFromUrls(a.urls, { prompt: a.prompt, schema: a.schema, enableWebSearch: a.enableWebSearch }));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_summarize",
    {
      title: "Summarize a page",
      description: "Summarize a page with Claude. Needs an Anthropic API key on the server.",
      inputSchema: { url: z.string(), length: z.enum(["short", "medium", "long"]).optional() },
      annotations: readOnly,
    },
    async ({ url, length }) => {
      try {
        const d = await scrape(url, { formats: ["markdown"] });
        return text(await summarize({ url: d.metadata.url, markdown: d.markdown ?? "" }, length));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_research",
    {
      title: "Research a question",
      description: "Search the web, read the top sources and answer the question with numbered citations. Needs an Anthropic API key on the server.",
      inputSchema: {
        question: z.string(),
        maxSources: z.number().int().min(1).max(15).optional(),
        background: z.boolean().optional().describe("Return a job id at once and poll rattlecrawl_crawl_status, instead of waiting"),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        if (a.background) {
          const job = createJob("research");
          research(a.question, { maxSources: a.maxSources })
            .then((r) => ((job.result = r), finishJob(job, "completed")))
            .catch((e: Error) => finishJob(job, "failed", e.message));
          return text({ id: job.id, status: "scraping", message: "Research started; poll rattlecrawl_crawl_status with this id." });
        }
        return text(await research(a.question, { maxSources: a.maxSources }));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_llmstxt",
    {
      title: "Generate llms.txt",
      description:
        "Write an llms.txt for a website (https://llmstxt.org): a title, a one-line summary and a link for each of up to maxUrls pages, " +
        "and with showFullText the full Markdown of every page (llms-full.txt).",
      inputSchema: {
        url: z.string(),
        maxUrls: z.number().int().min(1).max(100).optional().describe("Pages to include (default 10)"),
        showFullText: z.boolean().optional(),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        return text(await generateLlmsTxt(a.url, { maxUrls: a.maxUrls, showFullText: a.showFullText }));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_brand",
    {
      title: "Brand identity",
      description: "Extract a site's name, logo, favicon, theme colour, main colours, fonts and social links.",
      inputSchema: { url: z.string() },
      annotations: readOnly,
    },
    async ({ url }) => {
      try {
        const r = await fetchUrl(url);
        return text(await extractBrand(r.text, r.url));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_diff",
    {
      title: "Track changes",
      description: "Scrape a page and compare it with the previous scrape made under the same tag: new, same or changed, with a line diff.",
      inputSchema: { url: z.string(), tag: z.string().optional() },
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
    },
    async ({ url, tag }) => {
      try {
        const d = await scrape(url, { formats: ["changeTracking"], changeTrackingOptions: { tag } });
        return text(d.changeTracking);
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "rattlecrawl_profiles",
    {
      title: "List saved browser profiles",
      description:
        "List saved browser profiles (signed-in sessions): name, cookie count and the sites they cover. A profile is saved by a scrape " +
        'through the REST API with profile: { name, saveChanges: true } after logging in with actions, and used by rattlecrawl_scrape\'s "profile".',
      inputSchema: {},
      annotations: readOnly,
    },
    async () => text(listProfiles()),
  );

  server.registerTool(
    "rattlecrawl_engine",
    {
      title: "Extraction engine",
      description: "Which HTML-to-Markdown engine is active (the Rattle-built binary or the TypeScript fallback), and what its proof manifest, if any, records.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => text(await engineInfo()),
  );

  return server;
}
