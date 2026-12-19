// Recognises pages that are a bot check or a block rather than the content
// asked for, so the scraper can retry in a real browser and, if that fails
// too, say so instead of returning the check page as if it were the content.
// Nothing here solves CAPTCHAs or disguises the client.

export interface BlockInfo {
  vendor: string; // cloudflare, akamai, datadome, perimeterx, imperva, aws-waf, generic
  reason: string;
}

const head = (html: string) => html.slice(0, 60_000);

export function detectBlock(status: number, headers: Record<string, string>, html: string): BlockInfo | null {
  const h = (k: string) => headers[k] ?? headers[k.toLowerCase()] ?? "";
  const body = head(html);
  const title = (/<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(body)?.[1] ?? "").trim();
  const server = h("server").toLowerCase();
  const refused = status === 403 || status === 429 || status === 503 || status === 401;

  // Markers that appear only on block pages are trusted at any status. Vendor
  // scripts and headers that also ride along on ordinary pages (Cloudflare's
  // challenge-platform script, Imperva's _Incapsula_Resource, the x-datadome
  // header) count only with a refusal status.
  if (h("cf-mitigated") === "challenge") return { vendor: "cloudflare", reason: "Cloudflare challenge (cf-mitigated header)" };
  if (/^just a moment\.\.\.$/i.test(title)) return { vendor: "cloudflare", reason: "Cloudflare challenge page" };
  if (/attention required!? \| cloudflare/i.test(title)) return { vendor: "cloudflare", reason: `Cloudflare block (HTTP ${status})` };
  if (/Incapsula incident ID/i.test(body)) return { vendor: "imperva", reason: "Imperva (Incapsula) block" };
  if (h("x-amzn-waf-action")) return { vendor: "aws-waf", reason: "AWS WAF challenge" };
  if (!refused) return null;
  // DataDome pages are often served through Cloudflare's CDN, so they are
  // recognised before the generic Cloudflare server-and-Ray-ID rule.
  if (h("x-datadome") || /captcha-delivery\.com/.test(body)) return { vendor: "datadome", reason: "DataDome check" };
  if (/\/cdn-cgi\/challenge-platform\/|\bcf-chl-|_cf_chl_opt/.test(body) || (server.includes("cloudflare") && /cf-error-details|ray id/i.test(body))) {
    return { vendor: "cloudflare", reason: `Cloudflare challenge or block (HTTP ${status})` };
  }
  if (/px-captcha|_pxCaptcha|perimeterx\.net|human-challenge/i.test(body)) return { vendor: "perimeterx", reason: "PerimeterX (HUMAN) check" };
  if (/_Incapsula_Resource/.test(body)) return { vendor: "imperva", reason: "Imperva (Incapsula) block" };
  if (/awswaf|aws-waf-token/i.test(body)) return { vendor: "aws-waf", reason: "AWS WAF challenge" };
  if ((server.includes("akamaighost") || /errors\.edgesuite\.net/.test(body)) && /access denied/i.test(body)) {
    return { vendor: "akamai", reason: "Akamai access denied" };
  }
  if (body.length < 20_000 && /captcha|are you a (human|robot)|unusual traffic|verify you are human|bot detection/i.test(body)) {
    return { vendor: "generic", reason: `bot check (HTTP ${status})` };
  }
  return null;
}

/** Seconds to wait from a Retry-After header (delta seconds or an HTTP date), or null. */
export function retryAfterMs(value: string | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}
