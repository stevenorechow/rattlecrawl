// API keys, per-key rate limits and monthly credits, for running one server
// for several users. Keys come from RATTLECRAWL_API_KEY (one key, named
// "default", unlimited) and from RATTLECRAWL_KEYS_FILE, a JSON list written
// by `rattlecrawl keys add`:
//
//   [{ "name": "acme", "sha256": "<hex of the key>", "ratePerMinute": 60, "monthlyCredits": 5000 }]
//
// The file holds only SHA-256 hashes of the keys. Usage is counted per key
// and calendar month (UTC) in RATTLECRAWL_STATE_DIR/usage.json. One credit is
// one page fetched; a Claude call (JSON, summary, extract, research) costs 5.
// With no keys configured at all, the server is open and nothing is counted.

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface KeyRecord {
  name: string;
  sha256: string;
  ratePerMinute?: number;
  monthlyCredits?: number;
  disabled?: boolean;
}

export const LLM_CREDITS = 5;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function keysFile(): string | undefined {
  return process.env.RATTLECRAWL_KEYS_FILE;
}

function usageFile(): string {
  return process.env.RATTLECRAWL_STATE_DIR ? join(process.env.RATTLECRAWL_STATE_DIR, "usage.json") : join(homedir(), ".rattlecrawl", "usage.json");
}

let cached: { at: number; sig: string; keys: KeyRecord[] } | null = null;

export function loadKeys(): KeyRecord[] {
  // Reread the file at most every 5 s, and at once if the settings change.
  const sig = `${process.env.RATTLECRAWL_API_KEY ?? ""}\0${keysFile() ?? ""}`;
  if (cached && cached.sig === sig && Date.now() - cached.at < 5000) return cached.keys;
  const keys: KeyRecord[] = [];
  const single = process.env.RATTLECRAWL_API_KEY;
  if (single) keys.push({ name: "default", sha256: sha256(single) });
  const file = keysFile();
  if (file) {
    try {
      const list = JSON.parse(readFileSync(file, "utf8")) as KeyRecord[];
      for (const k of list) if (k && typeof k.name === "string" && /^[0-9a-f]{64}$/.test(k.sha256)) keys.push(k);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`cannot read ${file}: ${(e as Error).message}`);
    }
  }
  cached = { at: Date.now(), sig, keys };
  return keys;
}

export function authRequired(): boolean {
  return loadKeys().length > 0;
}

/** The key record for a presented key, or null. Compares hashes in constant time. */
export function identify(presented: string): KeyRecord | null {
  if (!presented) return null;
  const h = Buffer.from(sha256(presented), "hex");
  let found: KeyRecord | null = null;
  for (const k of loadKeys()) {
    const kh = Buffer.from(k.sha256, "hex");
    if (kh.length === h.length && timingSafeEqual(kh, h) && !k.disabled) found = k;
  }
  return found;
}

/** Creates a key, adds its hash to the keys file, and returns the key (shown once). */
export function addKey(name: string, ratePerMinute?: number, monthlyCredits?: number): string {
  const file = keysFile();
  if (!file) throw new Error("set RATTLECRAWL_KEYS_FILE to the file that should hold the keys");
  if (!/^[\w.-]{1,64}$/.test(name)) throw new Error("key name must be 1-64 letters, digits, '.', '_' or '-'");
  let list: KeyRecord[] = [];
  try {
    list = JSON.parse(readFileSync(file, "utf8")) as KeyRecord[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (list.some((k) => k.name === name)) throw new Error(`a key named ${name} exists`);
  const key = "rc-" + randomBytes(24).toString("base64url");
  list.push({ name, sha256: sha256(key), ...(ratePerMinute ? { ratePerMinute } : {}), ...(monthlyCredits ? { monthlyCredits } : {}) });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(list, null, 2) + "\n", { mode: 0o600 });
  cached = null;
  return key;
}

// ---------------------------------------------------------------- rate limits

const windows = new Map<string, { start: number; count: number }>();

/** Milliseconds to wait if this request is over the key's per-minute limit, else 0 (and the request is counted). */
export function rateLimit(k: KeyRecord, now = Date.now()): number {
  if (!k.ratePerMinute) return 0;
  const w = windows.get(k.name);
  if (!w || now - w.start >= 60_000) {
    windows.set(k.name, { start: now, count: 1 });
    return 0;
  }
  if (w.count >= k.ratePerMinute) return w.start + 60_000 - now;
  w.count++;
  return 0;
}

// ---------------------------------------------------------------- credits

type Usage = Record<string, Record<string, { credits: number; requests: number }>>; // name -> "YYYY-MM" -> counts

let usage: Usage | null = null;
let dirty = false;

function month(d = new Date()): string {
  return d.toISOString().slice(0, 7);
}

function loadUsage(): Usage {
  if (!usage) {
    try {
      usage = JSON.parse(readFileSync(usageFile(), "utf8")) as Usage;
    } catch {
      usage = {};
    }
  }
  return usage;
}

function entry(name: string) {
  const u = loadUsage();
  const m = month();
  u[name] ??= {};
  u[name][m] ??= { credits: 0, requests: 0 };
  return u[name][m];
}

export function flushUsage(): void {
  if (!dirty || !usage) return;
  try {
    mkdirSync(dirname(usageFile()), { recursive: true });
    writeFileSync(usageFile() + ".tmp", JSON.stringify(usage));
    renameSync(usageFile() + ".tmp", usageFile());
    dirty = false;
  } catch {
    // Counting continues in memory; the next flush retries.
  }
}
setInterval(flushUsage, 5000).unref();
process.on("exit", flushUsage);

export function charge(name: string | undefined, credits: number, request = false): void {
  // A negative amount is a refund; only zero with no request is a no-op.
  if (!name || (credits === 0 && !request)) return;
  const e = entry(name);
  e.credits += credits;
  if (request) e.requests++;
  dirty = true;
  const st = meter.getStore();
  if (st?.used && st.name === name) st.used.credits += credits;
}

export function remainingCredits(k: KeyRecord): number | null {
  if (!k.monthlyCredits) return null;
  return Math.max(0, k.monthlyCredits - entry(k.name).credits);
}

export function creditUsage(k: KeyRecord) {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - 1);
  const e = entry(k.name);
  return {
    remaining_credits: remainingCredits(k),
    plan_credits: k.monthlyCredits ?? null,
    used_credits: e.credits,
    requests: e.requests,
    billing_period_start: start.toISOString(),
    billing_period_end: end.toISOString(),
  };
}

// The key a piece of work is charged to. Set around each API request; jobs a
// request starts inherit it.
// `used`, when present, counts the credits charged while one call runs (an MCP
// tool call), so the call can report its own cost.
export const meter = new AsyncLocalStorage<{ name: string; used?: { credits: number } }>();

/** Runs `fn` and reports the credits it charged and what the key has left, or null outside a metered request. */
export async function metered<T>(fn: () => Promise<T>): Promise<{ result: T; credits: { used: number; remaining: number | null } | null }> {
  const outer = meter.getStore();
  if (!outer) return { result: await fn(), credits: null };
  const used = { credits: 0 };
  const result = await meter.run({ name: outer.name, used }, fn);
  const k = loadKeys().find((x) => x.name === outer.name);
  return { result, credits: { used: used.credits, remaining: k ? remainingCredits(k) : null } };
}

export class CreditsExhausted extends Error {
  readonly code = "NO_CREDITS";
}

/**
 * Charges `cost` credits to the key doing the current work, or throws if it
 * has fewer left this month. Check and charge happen together, so concurrent
 * work cannot overspend. Returns a function that refunds the charge, for
 * work that then fails.
 */
export function reserveCredits(cost: number): () => void {
  const name = meter.getStore()?.name;
  if (!name) return () => {};
  const k = loadKeys().find((x) => x.name === name);
  const left = k ? remainingCredits(k) : null;
  if (left !== null && left < cost) throw new CreditsExhausted("monthly credits used up");
  charge(name, cost);
  let refunded = false;
  return () => {
    if (!refunded) charge(name, -cost);
    refunded = true;
  };
}

export function chargeCurrent(credits: number): void {
  charge(meter.getStore()?.name, credits);
}
