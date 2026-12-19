// A command that runs the TypeScript extractor as the Rattle one runs: `node cli-convert.js BASE [all]`, with the
// HTML on standard input and the Markdown on standard output.
import { htmlToMarkdown } from "./convert.js";

const chunks: Buffer[] = [];
process.stdin.on("data", (c: Buffer) => chunks.push(c));
process.stdin.on("end", () => {
  const input = new Uint8Array(Buffer.concat(chunks));
  const base = new TextEncoder().encode(process.argv[2] ?? "");
  const mainOnly = process.argv[3] !== "all";
  process.stdout.write(htmlToMarkdown(input, base, mainOnly));
});
