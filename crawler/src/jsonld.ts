// JSON-LD blocks of a page, flattened: top-level arrays and @graph lists become
// one list of nodes. Malformed blocks are skipped; sizes are capped.

export type Node = Record<string, unknown>;

const MAX_BLOCK = 2 * 1024 * 1024;
const MAX_NODES = 500;

export function jsonLdNodes(html: string): Node[] {
  const out: Node[] = [];
  const push = (v: unknown, depth: number) => {
    if (out.length >= MAX_NODES || depth > 3 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) push(x, depth + 1);
      return;
    }
    const n = v as Node;
    if (Array.isArray(n["@graph"])) push(n["@graph"], depth + 1);
    if (n["@type"]) out.push(n);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    if (m[1].length > MAX_BLOCK) continue;
    try {
      push(JSON.parse(m[1].trim().replace(/^<!--|-->$/g, "")), 0);
    } catch {
      // Not valid JSON; some sites ship broken blocks.
    }
  }
  return out;
}

export function types(n: Node): string[] {
  const t = n["@type"];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === "string");
}

export function isType(n: Node, ...want: string[]): boolean {
  return types(n).some((t) => want.includes(t));
}

/** A string field, or the `name`/`url`/`@id` of an object field. */
export function str(v: unknown, key: "name" | "url" = "name"): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return str(v[0], key);
  if (v && typeof v === "object") {
    const o = v as Node;
    return str(o[key]) ?? (key === "url" ? str(o["contentUrl"]) ?? str(o["@id"]) : undefined);
  }
  return undefined;
}

export function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return undefined;
}
