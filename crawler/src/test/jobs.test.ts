// Jobs survive a restart: another process reads them from disk.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// No browser windows during tests; a test that wants the full browser sets this itself.
process.env.RATTLECRAWL_FULL_BROWSER ??= "0";

const dir = mkdtempSync(join(tmpdir(), "rattlecrawl-jobs-"));
process.env.RATTLECRAWL_JOBS_DIR = dir;
const { createJob, finishJob, getJob, cancelJob } = await import("../jobs.js");

// Reads a job in a fresh process, as a restarted server would.
function readElsewhere(id: string) {
  const src = `const { getJob, jobView } = await import(${JSON.stringify(new URL("../jobs.js", import.meta.url).href)});
const j = getJob(${JSON.stringify(id)}); console.log(JSON.stringify(j ? jobView(j) : null));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", src], { env: { ...process.env, RATTLECRAWL_JOBS_DIR: dir } });
  return JSON.parse(out.toString());
}

test("a finished job's results are readable after a restart", () => {
  const job = createJob<{ url: string }>("batch");
  job.total = 2;
  job.data.push({ url: "a" }, { url: "b" });
  job.completed = 2;
  finishJob(job, "completed");
  const v = readElsewhere(job.id);
  assert.equal(v.status, "completed");
  assert.deepEqual(v.data, [{ url: "a" }, { url: "b" }]);
  assert.ok(v.expiresAt);
});

test("a running job is reported as interrupted after a restart, with its partial results", async () => {
  const job = createJob<{ url: string }>("crawl");
  job.data.push({ url: "first" });
  job.completed = 1;
  await new Promise((r) => setTimeout(r, 2300)); // the periodic save
  const v = readElsewhere(job.id);
  assert.equal(v.status, "failed");
  assert.match(v.errors[0].error, /interrupted/);
  assert.deepEqual(v.data, [{ url: "first" }]);
  finishJob(job, "completed");
});

test("cancelled jobs persist, and unknown or malformed ids are not found", () => {
  const job = createJob("crawl");
  assert.equal(cancelJob(job.id), true);
  assert.equal(readElsewhere(job.id).status, "cancelled");
  assert.equal(getJob("00000000-0000-0000-0000-000000000000"), undefined);
  assert.equal(getJob("../../etc/passwd"), undefined);
});
