// Targeted differential cases: the extractor binary against the TypeScript
// reference on inputs that random documents rarely reach. Link resolution over
// many base and reference URLs, numbered lists, boilerplate class names, and
// nesting past the converter's 512-element stack.
//
//   node dist/bench/targeted.js BINARY

import { runBinary } from "../extract.js";
import { htmlToMarkdown } from "../extract/convert.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

interface Case { name: string; html: string; base: string }

function linkCases(): Case[] {
  const bases = ["http://h", "http://h/", "http://h/a/b", "http://h/a/b/", "http://h/a//b?q#f", "http:a/b", "mailto:x", "https://h?q",
    "https://h#f", "x", "", "h://", "h:", "http://h/a/b/c/d/e"];
  const refs = ["", ".", "..", "./", "../", "/", "//", "a", "a/", "/a/b", "a//b", "../../../../x", "./a/./b/../c", "?q", "#f", "//o/p", "/..",
    "/.", "a/..", "a/.", "x:y", "..?q#f", "a b(c)<d>", "...", ".a", "a/../../b/"];
  const cases: Case[] = [];
  for (const base of bases) for (const ref of refs) cases.push({ name: `link ${JSON.stringify(ref)} on ${JSON.stringify(base)}`, html: `<p><a href="${ref}">l</a></p>`, base });
  return cases;
}

function listAndClassCases(): Case[] {
  const base = "http://h/a";
  const cases: Case[] = [];
  for (const n of [0, 1, 9, 10, 99, 100, 101, 120, 1000, 1234]) cases.push({ name: `ol of ${n}`, html: `<ol>${"<li>x</li>".repeat(n)}</ol>`, base });
  cases.push({ name: "nested ol", html: `<ol>${"<li>a<ol>".repeat(30)}${"</ol></li>".repeat(30)}</ol>`, base });
  const classes = ["nav", "site-nav", "a  nav", "\tnav\n", "foo bar", "foo\fbar nav", " ", "", "navigation", "NAV", "x footer", "footer x",
    "x\r\nsidebar", "menu-item", "a b c d e f g h", "cookie banner", "metadata ambox ambox-content", "AMBOX", "ambox-x", "mbox"];
  for (const c of classes) for (const tag of ["div", "section", "ul"]) {
    cases.push({ name: `class ${JSON.stringify(c)} on ${tag}`, html: `<main><p>keep</p><${tag} class="${c}"><p>maybe ${c}</p></${tag}><p>end</p></main>`, base });
  }
  cases.push({ name: "150-row table", html: `<table>${"<tr><td>1</td><td>2</td></tr>".repeat(150)}</table>`, base });
  return cases;
}

function deepCases(): Case[] {
  const base = "http://h/a";
  const cases: Case[] = [];
  for (const n of [500, 511, 512, 513, 600, 2000]) {
    const t = Math.min(n, 700);
    cases.push({ name: `${n} divs`, html: "<div>".repeat(n) + "x" + "</div>".repeat(n), base });
    cases.push({ name: `${n} b/i`, html: "<b><i>".repeat(n) + "y" + "</i></b>".repeat(n) + "z", base });
    cases.push({ name: `${n} unclosed lists`, html: "<ul><li>".repeat(n) + "w", base });
    cases.push({ name: `${t} nested tables`, html: "<table><tr><td>".repeat(t) + "v" + "</td></tr></table>".repeat(t), base });
    cases.push({ name: `${n} quote/pre`, html: "<blockquote><pre>".repeat(n) + "u\nv" + "</pre></blockquote>".repeat(n), base });
    cases.push({ name: `${n} stray end tags`, html: "<p>a" + "</p></div></li></b>".repeat(n) + "<h1>h</h1><h7>q</h7><h6>six</h6>", base });
  }
  cases.push({ name: "headed table of tables", html: "<table><th>h</th>" + "<table><tr><td>c</td></tr></table>".repeat(100) + "</table>", base });
  cases.push({ name: "code languages", html: "<pre class=\"  language-rust\tlang-x\">code</pre><pre class=\"language-\">z</pre><code class=lang-js>q</code>", base });
  return cases;
}

async function main() {
  const bin = process.argv[2];
  if (!bin) {
    console.error("usage: node dist/bench/targeted.js BINARY");
    process.exit(2);
  }
  const groups: [string, Case[]][] = [["links", linkCases()], ["lists and classes", listAndClassCases()], ["deep nesting", deepCases()]];
  let total = 0;
  let failed = 0;
  for (const [group, cases] of groups) {
    let bad = 0;
    for (const c of cases) for (const mainOnly of [false, true]) {
      // Link cases differ only in resolution, so one mode is enough for them.
      if (group === "links" && mainOnly) continue;
      const html = enc.encode(c.html);
      const want = dec.decode(htmlToMarkdown(html, enc.encode(c.base), mainOnly));
      let got: string;
      try {
        got = dec.decode(await runBinary(bin, html, c.base, mainOnly, 30_000));
      } catch (e) {
        got = `<error: ${(e as Error).message}>`;
      }
      total++;
      if (want !== got) {
        bad++;
        if (bad <= 3) console.log(`mismatch: ${c.name} (${mainOnly ? "main" : "all"})\n  want ${JSON.stringify(want.slice(0, 120))}\n  got  ${JSON.stringify(got.slice(0, 120))}`);
      }
    }
    console.log(`${group}: ${bad} mismatches`);
    failed += bad;
  }
  console.log(`${total} cases, ${failed} mismatches`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
