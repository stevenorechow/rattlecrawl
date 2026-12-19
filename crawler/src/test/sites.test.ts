// Page enrichment (JSON-LD products, YouTube player data, captions), brand
// detection, and Reddit threads through Reddit's JSON, against local pages.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

process.env.RATTLECRAWL_ALLOW_PRIVATE = "1";
process.env.RATTLECRAWL_STATE_DIR = mkdtempSync(join(tmpdir(), "rattlecrawl-sites-"));

const { enrichPage, captionsToText, pickCaptions } = await import("../enrich.js");
const { extractBrand } = await import("../brand.js");
const { redditJsonUrl, redditToMarkdown } = await import("../sites.js");
const { scrape } = await import("../scrape.js");

const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

test("product facts come from JSON-LD, with no invented rating", () => {
  const html = `<html><head>${ld({
    "@context": "https://schema.org", "@type": "Product", name: "Ear buds", sku: "7705192", model: "E4C-N-EFS", gtin13: "0042406136310",
    brand: { "@type": "Brand", name: "Shure" }, reviews: "Be the first to write a customer review",
  })}</head><body><img src="https://cdn.example/7705192_sd.jpg?w=500"><img src="https://cdn.example/other.jpg"></body></html>`;
  const r = enrichPage(html, "https://shop.example/p/7705192", "# Ear buds\n");
  assert.equal(r.product?.rating, null);
  assert.equal(r.product?.model, "E4C-N-EFS");
  assert.equal(r.product?.gtin, "0042406136310");
  assert.deepEqual(r.product?.images, ["https://cdn.example/7705192_sd.jpg?w=500"]);
  assert.match(r.markdown, /- SKU: 7705192/);
  assert.doesNotMatch(r.markdown, /Rating/);
});

test("a rating object with zero reviews is not a rating", () => {
  const html = ld({ "@type": "Product", name: "X", aggregateRating: { "@type": "AggregateRating", ratingValue: 0, reviewCount: 0 } });
  assert.equal(enrichPage(html, "https://a.example/", "").product?.rating, null);
  const rated = ld({ "@type": "SoftwareApplication", name: "Y", aggregateRating: { ratingValue: "4.7", reviewCount: 2164, bestRating: 5 } });
  const r = enrichPage(rated, "https://a.example/", "");
  assert.deepEqual(r.product?.rating, { value: 4.7, count: 2164, best: 5 });
  assert.match(r.markdown, /Rating: 4\.7 \/ 5 from 2164 reviews/);
});

test("gallery images resolve to files, from JSON-LD and from script data", () => {
  const html = `${ld({ "@graph": [{ "@type": "Product", name: "Rayquaza", productId: "72168", image: "https://img.example/a/72168_Prod.png",
    offers: { "@type": "Offer", price: 129.99, priceCurrency: "USD", availability: "https://schema.org/InStock" },
    pieceCount: { "@type": "PropertyValue", name: "pieceCount", value: 1083 } }] })}
    <script>window.__DATA__={"g":["https:\\/\\/img.example\\/b\\/72168_Alt_01.jpg","https://img.example/b/72168_Alt_01.jpg?w=200","https://img.example/c/9999.jpg"]}</script>`;
  const p = enrichPage(html, "https://shop.example/rayquaza-72168", "").product!;
  assert.deepEqual(p.images, ["https://img.example/a/72168_Prod.png", "https://img.example/b/72168_Alt_01.jpg"]);
  assert.equal(p.price, 129.99);
  assert.equal(p.availability, "InStock");
  assert.equal(p.details.pieceCount, "1083");
});

test("YouTube player data gives video details and caption tracks", () => {
  const player = {
    videoDetails: { videoId: "abc123", title: "A talk", author: "Someone", lengthSeconds: "213", viewCount: "1000", shortDescription: "About {braces} and \"quotes\"." },
    captions: { playerCaptionsTracklistRenderer: { captionTracks: [
      { baseUrl: "https://www.youtube.com/api/timedtext?v=abc123&lang=en&kind=asr", languageCode: "en", kind: "asr", name: { simpleText: "English (auto)" } },
      { baseUrl: "https://www.youtube.com/api/timedtext?v=abc123&lang=de", languageCode: "de", name: { simpleText: "German" } },
      { baseUrl: "https://evil.example/x", languageCode: "fr" },
    ] } },
  };
  const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};var other = {};</script>`;
  const r = enrichPage(html, "https://www.youtube.com/watch?v=abc123", "# A talk\n");
  assert.equal(r.video?.lengthSeconds, 213);
  assert.equal(r.video?.captions.length, 2, "caption URLs off youtube.com are dropped");
  assert.match(r.markdown, /- Length: 3:33/);
  assert.match(r.markdown, /About \{braces\} and "quotes"\./);
  assert.equal(pickCaptions(r.video!.captions)?.language, "en");
  assert.equal(pickCaptions(r.video!.captions, ["de-DE"])?.language, "de");
  const text = captionsToText(JSON.stringify({ events: [{ tStartMs: 1000, segs: [{ utf8: "Never gonna" }, { utf8: " give you up" }] }, { tStartMs: 65_000, segs: [{ utf8: "\n" }] }, { tStartMs: 66_000, segs: [{ utf8: "bye" }] }] }));
  assert.equal(text, "[0:01] Never gonna give you up\n[1:06] bye");
});

test("brand: structured name and logo; alt text that mentions a logo is not the logo", async () => {
  const html = `<html><head><title>Stripe | Financial Infrastructure</title>${ld({ "@graph": [{ "@type": "Organization", name: "Stripe", logo: "https://img.example/stripe.svg" }] })}</head>
    <body><img alt="A street forming Stripe's parallelogram logo" src="/photo.png"><svg fill="#533afd"></svg></body></html>`;
  const b = await extractBrand(html, "https://stripe.example/", false);
  assert.equal(b.name, "Stripe");
  assert.equal(b.logo, "https://img.example/stripe.svg");
  assert.ok(b.colors.some((c) => c.value === "#533afd"));
  const plain = `<html><head><title>Home – Acme</title><link rel="icon" href="/f.ico"></head><body>
    <svg aria-label="Acme logo" viewBox="0 0 1 1"><path d="M0 0"/></svg><img class="customer-logo" src="/c.png"></body></html>`;
  const b2 = await extractBrand(plain, "https://acme.example/", false);
  assert.equal(b2.name, "Acme");
  assert.match(b2.logo ?? "", /^data:image\/svg\+xml;base64,/);
});

test("the logo is taken from the link to the home page, before icons", async () => {
  const html = `<html><head><title>Docs</title><link rel="apple-touch-icon" href="/touch.png"></head><body>
    <a href="/en-US/docs/x"><img src="/not-logo.png"></a><a href="/en-US/" class="home"><svg viewBox="0 0 1 1"><path d="M0 0"/></svg></a></body></html>`;
  const b = await extractBrand(html, "https://docs.example/en-US/docs/y", false);
  assert.match(b.logo ?? "", /^data:image\/svg\+xml;base64,/);
  const img = await extractBrand(`<a href="https://shop.example/"><img src="/brand.png" alt=""></a>`, "https://shop.example/p/1", false);
  assert.equal(img.logo, "https://shop.example/brand.png");
  const pub = await extractBrand(`<script type="application/ld+json">{"@type":"WebPage","publisher":{"@type":"Organization","name":"Good Food","logo":{"@type":"ImageObject","url":"https://img.example/gf.png"}}}</script>`, "https://food.example/", false);
  assert.equal(pub.name, "Good Food");
  assert.equal(pub.logo, "https://img.example/gf.png");
});

test("brand from computed styles: buttons, then header, then theme-color, then link colour", async () => {
  const { primaryFromComputed } = await import("../brand.js");
  const s = (o: object) => ({ buttons: [], links: [], ...o });
  assert.equal(primaryFromComputed(s({ buttons: [{ background: "rgb(0, 93, 171)", area: 5000 }, { background: "rgb(23, 23, 23)", area: 9000 }, { background: "rgba(255, 0, 0, 0.1)", area: 9000 }], header: "rgb(255, 102, 0)" })), "#005dab");
  assert.equal(primaryFromComputed(s({ header: "rgb(255, 102, 0)" })), "#ff6600");
  assert.equal(primaryFromComputed(s({ header: "rgb(255, 255, 255)" })), undefined);
  const html = `<meta name="theme-color" content="#3776ab"><p>x</p>`;
  assert.equal((await extractBrand(html, "https://a.example/", false, s({ links: [{ color: "rgb(0, 114, 170)", count: 9 }] }))).primary, "#3776ab");
  assert.equal((await extractBrand("<p>x</p>", "https://a.example/", false, s({ links: [{ color: "rgb(0, 0, 238)", count: 50 }, { color: "rgb(0, 114, 170)", count: 9 }] }))).primary, "#0072aa");
});

test("a page's publisher loses to the site's own name and home-page logo", async () => {
  const html = `<html><head><title>Wikipedia, the free encyclopedia</title><script type="application/ld+json">{"@type":"Article","publisher":{"@type":"Organization","name":"Wikimedia Foundation, Inc.","logo":{"@type":"ImageObject","url":"https://wm.example/wmf.png"}}}</script></head>
    <body><a href="/wiki/Main_Page" class="mw-logo"><img src="/static/wordmark.svg" alt="Wikipedia"></a></body></html>`;
  const b = await extractBrand(html, "https://wiki.example/wiki/Main_Page", false);
  assert.equal(b.name, "Wikipedia, the free encyclopedia");
  assert.equal(b.logo, "https://wiki.example/static/wordmark.svg");
  // "logout" and other companies' logos are not the site's logo link.
  const other = await extractBrand(`<a href="/account/logout" class="logout"><img src="/exit.png"></a><a href="/customers" class="customer-logo"><img src="/acme.png"></a><a href="/x" class="logo-wall"><img src="/wall.png"></a>`, "https://s.example/p", false);
  assert.doesNotMatch(other.logo ?? "", /exit|acme|wall/);
});

test("the primary colour is the buttons' colour, not the most used one", async () => {
  const many = Array.from({ length: 20 }, () => `<span style="color:#e11d48">x</span>`).join("");
  const html = `<html><head><title>Acme</title><style>
    .hero-btn--primary { background-color: #635bff; color: #fff }
    :root { --text: #111 }</style></head><body>${many}</body></html>`;
  const b = await extractBrand(html, "https://acme.example/", false);
  assert.equal(b.colors[0].value, "#e11d48");
  assert.equal(b.primary, "#635bff");
  const vars = await extractBrand(`<style>:root{--color-brand-500:#0a7cff}</style><a style="color:#e11d48">a</a>`, "https://acme.example/", false);
  assert.equal(vars.primary, "#0a7cff");
  const none = await extractBrand(`<meta name="theme-color" content="#2b6cb0"><p>plain</p>`, "https://acme.example/", false);
  assert.equal(none.primary, "#2b6cb0");
  const resolved = await extractBrand(`<style>:root{--core-brand-600:#533afd;--button-primary-bg:var(--core-brand-600);--card-accent:linear-gradient(#d563fb 0,#fff 100%)}
    .button{background:var(--button-primary-bg)} .button:hover{background:#000080} .button--secondary{background:#e5edf5}</style>`, "https://acme.example/", false);
  assert.equal(resolved.primary, "#533afd");
    const guess = await extractBrand(`<div class="checkout-button" style="background: rgb(255, 224, 209)">Pay</div>`, "https://acme.example/", false);
  assert.equal(guess.primary, undefined);
});

const thread = [
  { kind: "Listing", data: { children: [{ kind: "t3", data: { title: "How to scrape comments?", author: "op_user", subreddit: "webscraping", score: 2, num_comments: 3, selftext: "Body of the post.", permalink: "/r/webscraping/comments/abc/x/" } }] } },
  { kind: "Listing", data: { children: [
    { kind: "t1", data: { author: "helper", score: 4, body: "Use scrapy.\n\nIt works.", replies: { kind: "Listing", data: { children: [
      { kind: "t1", data: { author: "op_user", is_submitter: true, score: 1, body: "Thanks!", replies: "" } },
    ] } } } },
    { kind: "t1", data: { author: "other", score: 1, body: "Or Crawlee.", replies: "" } },
    { kind: "more", data: { count: 5 } },
  ] } },
];

test("Reddit thread JSON becomes the post and a quoted comment tree", () => {
  assert.equal(redditJsonUrl("https://example.com/r/x/comments/abc"), null);
  assert.equal(redditJsonUrl("https://www.reddit.com/r/webscraping/"), null);
  assert.match(redditJsonUrl("https://old.reddit.com/r/webscraping/comments/1127eb1/how_to/?sort=top")!, /\/r\/webscraping\/comments\/1127eb1\.json\?raw_json=1/);
  const r = redditToMarkdown(thread);
  assert.equal(r.comments, 3);
  assert.match(r.markdown, /^# How to scrape comments\?\n\n\*\*u\/op_user\*\* · r\/webscraping · 2 pts · 3 comments/);
  assert.match(r.markdown, /\*\*u\/helper\*\* · 4 pts\nUse scrapy\.\n\nIt works\./);
  assert.match(r.markdown, /> \*\*u\/op_user\*\* \[OP\] · 1 pt\n> Thanks!/);
});

let server: Server;
let base = "";
let jsonHits = 0;

before(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith("/r/webscraping/comments/abc.json")) {
      jsonHits++;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(thread));
    } else if (req.url?.startsWith("/r/broken/comments/def.json")) {
      res.writeHead(429, { "content-type": "text/html" }).end("slow down");
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.RATTLECRAWL_REDDIT_URL = base;
});

after(() => {
  server.close();
});

test("scrape of a Reddit thread uses the JSON endpoint", async () => {
  const doc = await scrape("https://www.reddit.com/r/webscraping/comments/abc/how_to/", { render: "never" });
  assert.equal(jsonHits, 1);
  assert.equal(doc.metadata.source, "reddit-json");
  assert.equal(doc.metadata.title, "How to scrape comments?");
  assert.match(doc.markdown ?? "", /Or Crawlee\./);
});

test("the page's <h1> is restored when main-content extraction left it out", async () => {
  const { restoreTitle } = await import("../enrich.js");
  const html = `<title>How do I undo a commit? - Q&amp;A</title><h1 class="q"><a href="/q/1">How do I undo a commit?</a></h1><div id="body"><p>Body</p></div>`;
  assert.equal(restoreTitle(html, "Body\n"), "# How do I undo a commit?\n\nBody\n");
  assert.equal(restoreTitle(html, "# Other\n\nBody\n"), null);
  assert.equal(restoreTitle(html, "Body\n\n# An answer's heading\n"), "# How do I undo a commit?\n\nBody\n\n# An answer's heading\n");
  assert.equal(restoreTitle(html, "Intro: **How do I undo a commit?**\n"), null);
  assert.equal(restoreTitle("<p>no heading</p>", "x"), null);
  assert.equal(restoreTitle("<title>Acme</title><h1>Welcome</h1>", "Body"), null);
  assert.equal(restoreTitle(`<title>SEO title</title><meta property="og:title" content="It's here"><h1>It’s here</h1>`, "Body"), "# It’s here\n\nBody");
  assert.equal(restoreTitle(`<script>root.innerHTML = "<h1>Built by script</h1>"</script><!-- <h1>Old</h1> -->`, ""), null);
  const modal = `<h1 class="modal">Join the site</h1>${html}`;
  assert.equal(restoreTitle(modal, "Body\n"), "# How do I undo a commit?\n\nBody\n");
});

test("MediaWiki maintenance banners (ambox) are boilerplate; other classes with the letters are not", async () => {
  const { htmlToMarkdown } = await import("../extract/convert.js");
  const md = (h: string) => new TextDecoder().decode(htmlToMarkdown(new TextEncoder().encode(h), new TextEncoder().encode("https://w.example/"), true));
  const out = md(`<main><p>Lead paragraph of the article.</p><table class="box-Multiple_issues metadata ambox ambox-content"><tr><td>This article has multiple issues.</td></tr></table><div class="ambox-x">kept</div><p>Body.</p></main>`);
  assert.doesNotMatch(out, /multiple issues/);
  assert.match(out, /Lead paragraph/);
  assert.match(out, /kept/);
});

test("an aside inside the main content is kept unless it is mostly links or named as boilerplate; one outside goes", async () => {
  const { htmlToMarkdown } = await import("../extract/convert.js");
  const md = (h: string) => new TextDecoder().decode(htmlToMarkdown(new TextEncoder().encode(h), new TextEncoder().encode("https://r.example/"), true));
  const body = `<p>${"Mix the dough and let it rise until doubled. ".repeat(8)}</p>`;
  const out = md(`<aside><p>Site-wide sidebar text</p></aside><main><h1>Sandwich bread</h1>
    <aside class="recipe__ingredients"><h2>Ingredients</h2><ul><li>3 cups (360g) flour</li><li>1 1/4 teaspoons (8g) table salt</li></ul></aside>
    ${body}
    <aside><h2>You'll also love</h2><ul><li><a href="/a">Baked cod with lemon</a></li><li><a href="/b">Oven-baked salmon</a></li></ul></aside>
    <aside class="newsletter"><p>Sign up for our recipes newsletter</p></aside></main>`);
  assert.match(out, /1 1\/4 teaspoons \(8g\) table salt/);
  assert.match(out, /Mix the dough/);
  assert.doesNotMatch(out, /Baked cod/);
  assert.doesNotMatch(out, /newsletter/);
  assert.doesNotMatch(out, /Site-wide sidebar/);
});

test("Best Buy pages are asked for with the site's own skip-the-country-page parameter", async () => {
  const { siteRequestUrl } = await import("../sites.js");
  assert.equal(siteRequestUrl("https://www.bestbuy.com/site/x/1.p?skuId=1"), "https://www.bestbuy.com/site/x/1.p?skuId=1&intl=nosplash");
  assert.equal(siteRequestUrl("https://www.bestbuy.com/site/x/1.p?intl=nosplash"), "https://www.bestbuy.com/site/x/1.p?intl=nosplash");
  assert.equal(siteRequestUrl("https://www.bestbuy.ca/en-ca/product/1"), "https://www.bestbuy.ca/en-ca/product/1");
  assert.equal(siteRequestUrl("https://notbestbuy.com/a"), "https://notbestbuy.com/a");
  assert.equal(siteRequestUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
});
