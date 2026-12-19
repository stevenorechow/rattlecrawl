// Smaller scrape formats and options: emails, phone numbers, CSS-selector
// extraction ("parse"), include/exclude tags and base64 image removal.

import { parse, type HTMLElement } from "node-html-parser";
import { decodeEntities } from "./meta.js";

const MAX_SELECTOR_LENGTH = 500;

function decodeUri(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function dom(html: string): HTMLElement {
  return parse(html, { comment: false, blockTextElements: { script: false, style: false, noscript: false, pre: true } });
}

function visibleText(root: HTMLElement): string {
  return root.text.replace(/\s+/g, " ");
}

export function extractEmails(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/href\s*=\s*["']mailto:([^"'?]+)/gi)) out.add(decodeUri(decodeEntities(m[1])).trim().toLowerCase());
  const text = visibleText(dom(html));
  for (const m of text.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g)) {
    const e = m[0].toLowerCase();
    if (!/\.(png|jpe?g|gif|svg|webp)$/.test(e)) out.add(e);
  }
  return [...out];
}

export function extractPhoneNumbers(html: string): string[] {
  const out = new Map<string, string>();
  const add = (raw: string) => {
    const digits = raw.replace(/[^\d]/g, "");
    if (digits.length < 7 || digits.length > 15) return;
    const key = digits.replace(/^1(?=\d{10}$)/, "");
    if (!out.has(key)) out.set(key, raw.trim());
  };
  for (const m of html.matchAll(/href\s*=\s*["']tel:([^"']+)/gi)) add(decodeUri(decodeEntities(m[1])));
  const text = visibleText(dom(html));
  // Formatted numbers only: an international prefix, or a grouped national form.
  const re = /(?<![\w+])(\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]\d{2,4}){1,4}|\(\d{3}\)\s?\d{3}[\s.-]\d{4}|\b\d{3}[.-]\d{3}[.-]\d{4})(?![\w])/g;
  for (const m of text.matchAll(re)) add(m[1]);
  return [...out.values()];
}

export type ParseRule = string | { selector: string; type?: "item" | "list"; output?: ParseRule | Record<string, ParseRule> };
export type ParseRules = Record<string, ParseRule>;

function resolve(value: string | undefined, attr: string, base: string): string | null {
  if (value === undefined) return null;
  if (/^(href|src|action|poster|data-src)$/i.test(attr)) {
    try {
      return new URL(value, base).href;
    } catch {
      return value;
    }
  }
  return value;
}

function checkSelector(sel: string): void {
  if (sel.length > MAX_SELECTOR_LENGTH) throw new Error(`selector longer than ${MAX_SELECTOR_LENGTH} characters`);
}

// "sel", "sel@attr", "@attr" (the element itself) or "" (its text).
function pick(el: HTMLElement, spec: string, base: string): string | null {
  const at = spec.lastIndexOf("@");
  const sel = (at >= 0 ? spec.slice(0, at) : spec).trim();
  const attr = at >= 0 ? spec.slice(at + 1).trim() : "";
  checkSelector(sel);
  const target = sel ? el.querySelector(sel) : el;
  if (!target) return null;
  if (attr) return resolve(target.getAttribute(attr), attr, base);
  return target.text.replace(/\s+/g, " ").trim();
}

function apply(el: HTMLElement, rule: ParseRule | Record<string, ParseRule>, base: string, depth: number): unknown {
  if (depth > 8) throw new Error("parse rules nested too deeply");
  if (typeof rule === "string") return pick(el, rule, base);
  if (!("selector" in rule) || typeof rule.selector !== "string") {
    const out: Record<string, unknown> = {};
    for (const [k, r] of Object.entries(rule as Record<string, ParseRule>)) out[k] = apply(el, r, base, depth + 1);
    return out;
  }
  const r = rule as Exclude<ParseRule, string>;
  checkSelector(r.selector);
  const each = (m: HTMLElement) => (r.output === undefined ? m.text.replace(/\s+/g, " ").trim() : apply(m, r.output, base, depth + 1));
  if (r.type === "list") return el.querySelectorAll(r.selector).slice(0, 10_000).map(each);
  const first = el.querySelector(r.selector);
  return first ? each(first) : null;
}

export function parseWithRules(html: string, rules: ParseRules, base: string): Record<string, unknown> {
  if (!rules || typeof rules !== "object") throw new Error("parseOptions.rules must be an object");
  return apply(dom(html), rules, base, 0) as Record<string, unknown>;
}

/** Keeps only elements matching includeTags (if any), after removing those matching excludeTags. */
export function filterTags(html: string, include?: string[], exclude?: string[]): string {
  if (!include?.length && !exclude?.length) return html;
  const root = dom(html);
  for (const sel of exclude ?? []) {
    checkSelector(sel);
    for (const el of root.querySelectorAll(sel)) el.remove();
  }
  if (!include?.length) return root.toString();
  const head = root.querySelector("head")?.toString() ?? "";
  const kept: string[] = [];
  for (const sel of include) {
    checkSelector(sel);
    for (const el of root.querySelectorAll(sel)) kept.push(el.toString());
  }
  return `<html>${head}<body>${kept.join("\n")}</body></html>`;
}

export function removeBase64Images(markdown: string): string {
  return markdown.replace(/(!\[[^\]]*\]\()data:image\/[^)]*\)/g, "$1<Base64-Image-Removed>)");
}
