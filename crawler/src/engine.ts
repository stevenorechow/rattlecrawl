// Reports which extraction engine is active and what is known about it. The
// claims come from a manifest written when the Rattle binary is built
// (RATTLECRAWL_PROOF_MANIFEST, or proof.json next to the binary), never from
// this code, so the API cannot claim more than the build established.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { htmlToMarkdown } from "./extract/convert.js";
import { rattleBinary, runBinary } from "./extract.js";

export interface EngineInfo {
  active: "rattle" | "typescript";
  binary?: string;
  proof?: unknown;
  selfTest?: { agrees: boolean; error?: string };
  note: string;
}

const SAMPLE =
  '<html><body><nav>skip</nav><main><h1>Title &amp; more</h1><p>Hello <a href="/x">link</a> and <b>bold</b>.</p>' +
  "<ul><li>one</li><li>two</li></ul><table><tr><th>a</th></tr><tr><td>b</td></tr></table></main></body></html>";

export async function engineInfo(): Promise<EngineInfo> {
  const bin = rattleBinary();
  if (!bin || process.env.RATTLECRAWL_ENGINE === "typescript") {
    return { active: "typescript", note: "Set RATTLECRAWL_EXTRACTOR to the Rattle-built binary to use the Rattle engine." };
  }
  let proof: unknown;
  const manifest = process.env.RATTLECRAWL_PROOF_MANIFEST ?? join(dirname(bin), "proof.json");
  try {
    proof = JSON.parse(await readFile(manifest, "utf8"));
  } catch {}
  const enc = new TextEncoder();
  let selfTest: EngineInfo["selfTest"];
  try {
    const want = htmlToMarkdown(enc.encode(SAMPLE), enc.encode("https://example.com/"), true);
    const got = await runBinary(bin, enc.encode(SAMPLE), "https://example.com/", true);
    selfTest = { agrees: Buffer.from(want).equals(Buffer.from(got)) };
  } catch (e) {
    selfTest = { agrees: false, error: (e as Error).message };
  }
  // A manifest vouches only for the binary whose hash it records.
  let note = "No proof manifest found next to the binary; treat it as unverified.";
  if (proof) {
    const recorded = (proof as { binary_sha256?: unknown }).binary_sha256;
    const actual = createHash("sha256").update(await readFile(bin)).digest("hex");
    if (recorded === actual) {
      note = "Claims are those recorded in the build's proof manifest, which matches this binary.";
    } else {
      note = "The proof manifest records another binary's hash; treat this binary as unverified.";
      proof = { mismatch: true, recorded, actual };
    }
  }
  // A binary that cannot be started here (the wrong platform, say) is not the
  // active engine: every page falls back to the TypeScript extractor.
  if (selfTest.error) {
    return { active: "typescript", binary: bin, selfTest, note: `The Rattle binary could not be run on this machine (${selfTest.error}), so the TypeScript extractor handles every page. The proof manifest is not shown because that binary is not in use.` };
  }
  return { active: "rattle", binary: bin, proof, selfTest, note };
}
