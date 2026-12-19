// Saved browser profiles (Firecrawl's `profile`, Webclaw's saved logins): a
// named set of cookies and local storage, kept as a Playwright storage state.
// Log in once with page actions and `profile: { name, saveChanges: true }`;
// later scrapes with the same name start signed in. Profiles hold session
// cookies, so they are stored with owner-only permissions under
// RATTLECRAWL_STATE_DIR/profiles (else ~/.rattlecrawl/profiles).

import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { meter } from "./accounts.js";
import { FetchError } from "./fetch.js";
import { join } from "node:path";

export interface ProfileOption {
  name: string;
  saveChanges?: boolean;
}

export interface StorageState {
  cookies: { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: string }[];
  origins: { origin: string; localStorage: { name: string; value: string }[] }[];
}

// Each API key has its own profiles; an open server (no keys) shares one set.
export function profilesDir(): string {
  const root = process.env.RATTLECRAWL_STATE_DIR ? join(process.env.RATTLECRAWL_STATE_DIR, "profiles") : join(homedir(), ".rattlecrawl", "profiles");
  return join(root, meter.getStore()?.name ?? "_open");
}

export function checkProfileName(name: unknown): string {
  if (typeof name !== "string" || !/^[\w.-]{1,64}$/.test(name) || name.startsWith(".")) {
    throw new FetchError("profile name must be 1-64 letters, digits, '.', '_' or '-'", "BAD_REQUEST");
  }
  return name;
}

const fileOf = (name: string) => join(profilesDir(), `${checkProfileName(name)}.json`);

export function loadProfile(name: string): StorageState | undefined {
  try {
    return JSON.parse(readFileSync(fileOf(name), "utf8")) as StorageState;
  } catch {
    return undefined;
  }
}

export function saveProfile(name: string, state: StorageState): void {
  mkdirSync(profilesDir(), { recursive: true, mode: 0o700 });
  const tmp = fileOf(name) + ".tmp";
  writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, fileOf(name));
}

export function listProfiles(): { name: string; updatedAt: string; cookies: number; domains: string[] }[] {
  let names: string[];
  try {
    names = readdirSync(profilesDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return names.flatMap((f) => {
    const name = f.slice(0, -5);
    const s = loadProfile(name);
    if (!s) return [];
    const domains = [...new Set(s.cookies.map((c) => c.domain.replace(/^\./, "")))].sort();
    return [{ name, updatedAt: statSync(fileOf(name)).mtime.toISOString(), cookies: s.cookies.length, domains }];
  });
}

export function deleteProfile(name: string): boolean {
  try {
    statSync(fileOf(name));
  } catch {
    return false;
  }
  rmSync(fileOf(name), { force: true });
  return true;
}
