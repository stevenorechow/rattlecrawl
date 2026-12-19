// Word, Excel and PowerPoint documents: conversion, detection, and scraping
// them over HTTP. The documents in testdata/office were generated with
// python-docx, openpyxl and python-pptx.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateRawSync } from "node:zlib";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

process.env.RATTLECRAWL_ALLOW_PRIVATE = "1";

const { officeKind, officeToMarkdown, parseXml } = await import("../office.js");
const { scrape } = await import("../scrape.js");

const dir = new URL("../../testdata/office/", import.meta.url);
const load = (name: string) => new Uint8Array(readFileSync(new URL(name, dir)));
const docx = load("report.docx");
const xlsx = load("sales.xlsx");
const pptx = load("deck.pptx");

test("Word: headings, emphasis, lists, links and tables", () => {
  const { markdown, title } = officeToMarkdown(docx, "docx");
  assert.equal(title, "Quarterly report");
  assert.match(markdown, /^# Quarterly report\n\n# Summary\n\nRevenue grew \*\*12%\*\* and costs fell \*slightly\*\.\n\n## Highlights\n/);
  assert.match(markdown, /- New office opened\n- Hired 5 engineers\n1\. Plan the launch\n2\. Ship it/);
  assert.match(markdown, /See \[the full report\]\(https:\/\/example\.com\/report\)/);
  assert.match(markdown, /\| Region \| Sales \|\n\| --- \| --- \|\n\| North \| 120 \|\n\| South \\\| West \| 95 \|/);
  assert.match(markdown, /Fish & chips <cost> 5€\./);
});

test("Excel: one table per sheet, with types and sparse cells", () => {
  const { markdown } = officeToMarkdown(xlsx, "xlsx");
  assert.match(markdown, /^## Sales\n\n\| Product \| Units \| In stock \|  \|  \|\n/);
  assert.match(markdown, /\| Widget \| 10 \| TRUE \|  \|  \|/);
  assert.match(markdown, /\| Gadget \| 2\.5 \| FALSE \|  \|  \|/);
  assert.match(markdown, /\|  \|  \|  \|  \| far cell \|/);
  assert.match(markdown, /## Notes\n\n\| Inline note \|/);
  assert.match(markdown, /## Empty\n\n\(empty\)/);
});

test("PowerPoint: slide titles, bullets with levels, tables and notes", () => {
  const { markdown } = officeToMarkdown(pptx, "pptx");
  assert.equal(
    markdown,
    "## Slide 1: Launch plan\n\n- Build\n  - Test\n- Ship\n\n> Notes: Mention the date.\n\n## Slide 2: Numbers\n\n| Q | Rev |\n| --- | --- |\n| Q1 | 10 |\n",
  );
});

test("detection by content type and by archive contents", () => {
  assert.equal(officeKind(docx, "application/octet-stream"), "docx");
  assert.equal(officeKind(xlsx, ""), "xlsx");
  assert.equal(officeKind(pptx, "application/zip"), "pptx");
  assert.equal(officeKind(new Uint8Array([1, 2, 3]), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "docx");
  assert.equal(officeKind(new TextEncoder().encode("<html></html>"), "text/html"), null);
  assert.equal(officeKind(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]), ""), null);
});

// A one-entry ZIP whose entry is the given bytes, deflated.
function zipOf(name: string, content: Uint8Array, claimedSize = content.length): Uint8Array {
  const data = deflateRawSync(content);
  const n = new TextEncoder().encode(name);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(data.length, 18);
  lh.writeUInt32LE(claimedSize, 22);
  lh.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt32LE(claimedSize, 24);
  cd.writeUInt16LE(n.length, 28);
  cd.writeUInt32LE(0, 42);
  const cdOffset = lh.length + n.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(cd.length + n.length, 12);
  end.writeUInt32LE(cdOffset, 16);
  return new Uint8Array(Buffer.concat([lh, n, data, cd, n, end]));
}

test("hostile XML parses in linear time", () => {
  for (const s of ["<a ".repeat(200_000), '<a b="'.repeat(200_000), "<!--".repeat(200_000)]) {
    const t = performance.now();
    parseXml(s);
    assert.ok(performance.now() - t < 1000, "parse took too long");
  }
});

test("damaged and oversized archives are refused, not crashed on", () => {
  assert.throws(() => officeToMarkdown(docx.subarray(0, 1000), "docx"), /ZIP/);
  const bomb = zipOf("word/document.xml", new Uint8Array(80 * 1024 * 1024), 100);
  assert.throws(() => officeToMarkdown(bomb, "docx"), /decompress|too large/);
  const empty = zipOf("other.xml", new TextEncoder().encode("<x/>"));
  assert.throws(() => officeToMarkdown(empty, "docx"), /missing word\/document\.xml/);
  const ok = zipOf("word/document.xml", new TextEncoder().encode('<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Hi &amp; bye</w:t></w:r></w:p></w:body></w:document>'));
  assert.equal(officeToMarkdown(ok, "docx").markdown, "Hi & bye\n");
});

let site: Server;
let base = "";
const MIME = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

before(async () => {
  site = createServer((req, res) => {
    const p = req.url ?? "";
    if (p === "/report.docx") return void res.writeHead(200, { "content-type": MIME.docx }).end(docx);
    if (p === "/sales") return void res.writeHead(200, { "content-type": "application/octet-stream" }).end(xlsx);
    if (p === "/deck.pptx") return void res.writeHead(200, { "content-type": MIME.pptx }).end(pptx);
    if (p === "/broken.docx") return void res.writeHead(200, { "content-type": MIME.docx }).end(docx.subarray(0, 500));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});

after(() => {
  site.closeAllConnections();
  site.close();
});

test("scrape converts Office documents fetched over HTTP", async () => {
  const d = await scrape(base + "/report.docx", { render: "never" });
  assert.equal(d.metadata.title, "Quarterly report");
  assert.match(d.markdown!, /## Highlights/);
  const x = await scrape(base + "/sales", { render: "never" });
  assert.match(x.markdown!, /^## Sales/);
  const p = await scrape(base + "/deck.pptx", { render: "never" });
  assert.match(p.markdown!, /^## Slide 1: Launch plan/);
  await assert.rejects(scrape(base + "/broken.docx", { render: "never" }), /cannot read docx document/);
});
