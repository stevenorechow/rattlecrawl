// Chooses the HTML-to-Markdown engine. When RATTLECRAWL_EXTRACTOR names the
// Rattle-built binary, it runs as a subprocess (HTML on stdin, Markdown on
// stdout); otherwise, or if the binary fails, the TypeScript reference
// extractor runs in process. Every result says which engine produced it.

import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { htmlToMarkdown } from "./extract/convert.js";

export type Engine = "rattle" | "typescript";

export interface ExtractResult {
  markdown: string;
  engine: Engine;
  fallbackReason?: string;
  ms: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// The extractor binary: RATTLECRAWL_EXTRACTOR, else the one shipped in this
// package's opt/ folder. RATTLECRAWL_EXTRACTOR=none forces the TypeScript
// converter.
const BUNDLED = fileURLToPath(new URL("../opt/rattlecrawl_extract", import.meta.url));

export function rattleBinary(): string | null {
  const p = process.env.RATTLECRAWL_EXTRACTOR;
  if (p === "none") return null;
  if (p) return existsSync(p) ? p : null;
  return existsSync(BUNDLED) ? BUNDLED : null;
}

export function runBinary(bin: string, html: Uint8Array, base: string, mainOnly: boolean, timeoutMs = 10_000): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const args = mainOnly ? [base] : [base, "all"];
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`extractor timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(new Uint8Array(Buffer.concat(out)));
      else reject(new Error(`extractor exited with ${code ?? signal}: ${Buffer.concat(err).toString().slice(0, 200)}`));
    });
    child.stdin.on("error", () => {}); // a crashed child closes the pipe early
    child.stdin.end(Buffer.from(html));
  });
}

export async function toMarkdown(html: string | Uint8Array, base: string, mainOnly = true): Promise<ExtractResult> {
  const bytes = typeof html === "string" ? encoder.encode(html) : html;
  const start = performance.now();
  const bin = rattleBinary();
  let fallbackReason: string | undefined;
  if (bin && process.env.RATTLECRAWL_ENGINE !== "typescript") {
    try {
      const out = await runBinary(bin, bytes, base, mainOnly);
      return { markdown: decoder.decode(out), engine: "rattle", ms: performance.now() - start };
    } catch (e) {
      fallbackReason = (e as Error).message;
    }
  } else if (process.env.RATTLECRAWL_EXTRACTOR) {
    fallbackReason = `RATTLECRAWL_EXTRACTOR not found: ${process.env.RATTLECRAWL_EXTRACTOR}`;
  }
  const out = htmlToMarkdown(bytes, encoder.encode(base), mainOnly);
  return { markdown: decoder.decode(out), engine: "typescript", fallbackReason, ms: performance.now() - start };
}
