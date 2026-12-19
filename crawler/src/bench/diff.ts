// Differential test: the extractor binary (normally the Rattle build) against
// the TypeScript reference, byte for byte, on the fixtures and on generated
// hostile HTML. Calls the binary directly, so a crash counts as a failure
// rather than falling back to TypeScript.
//
//   node dist/bench/diff.js BINARY [--cases N] [--seed S]

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runBinary } from "../extract.js";
import { htmlToMarkdown } from "../extract/convert.js";

const enc = new TextEncoder();

// Small deterministic PRNG so failures can be replayed from the seed.
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

const TAGS = ["div", "p", "span", "a", "b", "strong", "i", "em", "code", "pre", "ul", "ol", "li", "table", "tr", "td", "th", "thead", "tbody",
  "h1", "h2", "h3", "blockquote", "br", "hr", "img", "section", "article", "main", "nav", "header", "footer", "aside", "script", "style",
  "svg", "math", "dl", "dt", "dd", "del", "s", "kbd", "figure", "figcaption", "details", "summary", "center", "font", "x-widget", "o:p"];
const ATTRS = ['href="/x?a=1&amp;b=(2)"', 'href="javascript:alert(1)"', 'href="#frag"', 'href="../up/../x y"', 'src="data:image/png;base64,xx"',
  'data-src="/lazy.png"', 'alt="a]b"', 'class="sidebar nav"', 'class="content main"', 'id="toc"', 'role="main"', "hidden",
  'aria-hidden="true"', 'style="display:none"', 'class="language-rust"', 'href="//cdn.example/x"', "href", "class=unquoted"];
const TEXT = ["hello", "a|b", "*star*", "_u_", "`tick`", "&amp;", "&lt;tag&gt;", "&#65;", "&#x1F600;", "&#xFFFFFFFF;", "&#0;", "&nosuch;", "&amp",
  "  spaced  ", "\n\n", "\t", "1.", "# not heading", "> q", "-", "[x](y)", "é", "\u00a0", "日本語", "😀"];

function randomHtml(r: () => number, size: number): Uint8Array {
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const parts: (string | Uint8Array)[] = [];
  for (let i = 0; i < size; i++) {
    const x = r();
    if (x < 0.35) {
      const attrs = r() < 0.5 ? " " + pick(ATTRS) : "";
      parts.push(`<${pick(TAGS)}${attrs}${r() < 0.05 ? "/" : ""}>`);
    } else if (x < 0.6) parts.push(`</${pick(TAGS)}>`);
    else if (x < 0.9) parts.push(pick(TEXT));
    else if (x < 0.93) parts.push("<!-- c " + (r() < 0.5 ? "-->" : ""));
    else if (x < 0.95) parts.push(r() < 0.5 ? "<!DOCTYPE html>" : "<![CDATA[x]]>");
    else if (x < 0.97) parts.push(new Uint8Array([0xff, 0xc3, 0x28, 0xe2, 0x82]));
    else parts.push(pick(["<", ">", "&", "<a", "</", "<p class='x", '"']));
  }
  return concat(parts);
}

function concat(parts: (string | Uint8Array)[]): Uint8Array {
  const bufs = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
  const out = new Uint8Array(bufs.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bufs) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

// Inputs aimed at the port's fixed limits and sentinels.
function hostileCases(): [string, Uint8Array][] {
  const rep = (s: string, n: number) => s.repeat(n);
  return [
    ["600 nested divs", enc.encode(rep("<div>", 600) + "deep" + rep("</div>", 600))],
    ["600 nested lists", enc.encode(rep("<ul><li>", 600) + "x")],
    ["70 nested tables", enc.encode(rep("<table><tr><td>", 70) + "cell" + rep("</td></tr></table>", 70))],
    ["70 nested headed tables", enc.encode(rep("<table><tr><th>h</th></tr><tr><td>", 70) + "c")],
    ["stray end tags", enc.encode(rep("</b></i></code></a></li></ul></table></pre></blockquote>", 200) + "<p>after</p>")],
    ["unclosed formatting", enc.encode(rep("<b><i><code><del>", 300) + "text")],
    ["long entities", enc.encode("&#99999999; &#x10FFFF; &#x110000; &#-1; &#; &#x; &" + rep("a", 1000) + ";")],
    ["invalid utf-8", new Uint8Array([0x3c, 0x70, 0x3e, 0xff, 0xfe, 0xc0, 0x80, 0xed, 0xa0, 0x80, 0xf4, 0x90, 0x80, 0x80, 0x3c, 0x2f, 0x70, 0x3e])],
    ["unterminated comment", enc.encode("<p>a<!-- never closed")],
    ["unterminated tag", enc.encode('<p>a<a href="x')],
    ["unterminated script", enc.encode("<p>a</p><script>var x = '</scr' + 'ipt>'")],
    ["nul bytes", new Uint8Array([0x3c, 0x70, 0x3e, 0, 0, 0x61, 0, 0x3c, 0x2f, 0x70, 0x3e])],
    ["many pre", enc.encode(rep("<pre class='language-x'><pre>", 100) + "code")],
    ["huge attribute", enc.encode('<a href="' + rep("x", 200_000) + '">l</a>')],
    ["long text", enc.encode("<p>" + rep("word ", 400_000) + "</p>")],
    ["empty", new Uint8Array(0)],
    ["only whitespace", enc.encode(" \n\t ")],
    ["base with dots", enc.encode('<a href="../../../../a/./b/../c?q#f">x</a><img src="//h/i.png" alt="i">')],
  ];
}

interface Failure {
  name: string;
  kind: "mismatch" | "error";
  detail: string;
}

async function check(bin: string, name: string, html: Uint8Array, base: string, mainOnly: boolean, failures: Failure[]) {
  const want = htmlToMarkdown(html, enc.encode(base), mainOnly);
  try {
    const got = await runBinary(bin, html, base, mainOnly, 30_000);
    if (!Buffer.from(want).equals(Buffer.from(got))) {
      let i = 0;
      while (i < want.length && i < got.length && want[i] === got[i]) i++;
      failures.push({ name, kind: "mismatch", detail: `first difference at byte ${i}: want ${JSON.stringify(Buffer.from(want.subarray(i, i + 40)).toString())} got ${JSON.stringify(Buffer.from(got.subarray(i, i + 40)).toString())}` });
    }
  } catch (e) {
    failures.push({ name, kind: "error", detail: (e as Error).message });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const bin = args[0];
  if (!bin || !existsSync(bin)) {
    console.error("usage: diff.js BINARY [--cases N] [--seed S]");
    process.exit(2);
  }
  const flag = (k: string, d: number) => {
    const i = args.indexOf(k);
    return i >= 0 ? Number(args[i + 1]) : d;
  };
  const cases = flag("--cases", 500);
  const seed = flag("--seed", 1);
  const failures: Failure[] = [];
  let total = 0;

  const fixtures = join(import.meta.dirname, "../../fixtures");
  for (const dir of existsSync(fixtures) ? readdirSync(fixtures) : []) {
    const page = join(fixtures, dir, "page.html");
    if (!existsSync(page)) continue;
    const html = new Uint8Array(readFileSync(page));
    for (const mainOnly of [true, false]) {
      total++;
      await check(bin, `fixture ${dir}${mainOnly ? "" : " (all)"}`, html, "https://example.com/a/b", mainOnly, failures);
    }
  }
  for (const [name, html] of hostileCases()) {
    for (const mainOnly of [true, false]) {
      total++;
      await check(bin, `hostile: ${name}${mainOnly ? "" : " (all)"}`, html, "https://example.com/a/b/c", mainOnly, failures);
    }
  }
  const r = rng(seed);
  for (let i = 0; i < cases; i++) {
    total++;
    await check(bin, `random #${i} (seed ${seed})`, randomHtml(r, 20 + Math.floor(r() * 400)), r() < 0.5 ? "https://e.test/x/y" : "", r() < 0.7, failures);
  }
  for (const f of failures.slice(0, 40)) console.log(`${f.kind.toUpperCase()} ${f.name}: ${f.detail}`);
  console.log(`${total} inputs, ${failures.filter((f) => f.kind === "mismatch").length} mismatches, ${failures.filter((f) => f.kind === "error").length} errors`);
  process.exit(failures.length ? 1 : 0);
}

main();
