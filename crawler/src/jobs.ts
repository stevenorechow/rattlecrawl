// Job store for long operations (crawls, batch scrapes, research). Jobs live
// in memory and are also written to disk while they run and when they end,
// so their results survive a restart. A job that was still running when the
// process stopped is reported as failed ("interrupted"). Jobs expire an hour
// after they finish. The directory is RATTLECRAWL_JOBS_DIR, else
// RATTLECRAWL_STATE_DIR/jobs, else ~/.rattlecrawl/jobs.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type JobStatus = "scraping" | "completed" | "failed" | "cancelled";

export interface Job<T> {
  id: string;
  kind: string;
  status: JobStatus;
  total: number;
  completed: number;
  createdAt: string;
  expiresAt?: string;
  data: T[];
  errors: { url?: string; error: string }[];
  result?: unknown;
  controller: AbortController;
}

const jobs = new Map<string, Job<unknown>>();
const timers = new Map<string, NodeJS.Timeout>();
const TTL_MS = 60 * 60 * 1000;
const SAVE_EVERY_MS = 2000;

export function jobsDir(): string {
  return (
    process.env.RATTLECRAWL_JOBS_DIR ??
    (process.env.RATTLECRAWL_STATE_DIR ? join(process.env.RATTLECRAWL_STATE_DIR, "jobs") : join(homedir(), ".rattlecrawl", "jobs"))
  );
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fileOf = (id: string) => join(jobsDir(), `${id}.json`);

function save(job: Job<unknown>): void {
  try {
    mkdirSync(jobsDir(), { recursive: true });
    const { controller: _c, ...rest } = job;
    const tmp = fileOf(job.id) + ".tmp";
    writeFileSync(tmp, JSON.stringify(rest));
    renameSync(tmp, fileOf(job.id));
  } catch {
    // Persistence is best effort; the in-memory job still serves requests.
  }
}

function load(id: string): Job<unknown> | undefined {
  if (!ID.test(id)) return undefined;
  let job: Job<unknown>;
  try {
    job = { ...(JSON.parse(readFileSync(fileOf(id), "utf8")) as Omit<Job<unknown>, "controller">), controller: new AbortController() };
  } catch {
    return undefined;
  }
  if (job.expiresAt && Date.parse(job.expiresAt) < Date.now()) {
    rmSync(fileOf(id), { force: true });
    return undefined;
  }
  if (job.status === "scraping") {
    // Its process is gone, so it will never finish.
    job.status = "failed";
    job.errors.push({ error: "interrupted: the server restarted before the job finished" });
    job.expiresAt = new Date(Date.now() + TTL_MS).toISOString();
    save(job);
  }
  return job;
}

export function createJob<T>(kind: string): Job<T> {
  const job: Job<T> = {
    id: randomUUID(),
    kind,
    status: "scraping",
    total: 0,
    completed: 0,
    createdAt: new Date().toISOString(),
    data: [],
    errors: [],
    controller: new AbortController(),
  };
  jobs.set(job.id, job as Job<unknown>);
  save(job as Job<unknown>);
  timers.set(job.id, setInterval(() => save(job as Job<unknown>), SAVE_EVERY_MS).unref());
  return job;
}

export function getJob(id: string): Job<unknown> | undefined {
  return jobs.get(id) ?? load(id);
}

function settle(job: Job<unknown>): void {
  clearInterval(timers.get(job.id));
  timers.delete(job.id);
  job.expiresAt = new Date(Date.now() + TTL_MS).toISOString();
  save(job);
  setTimeout(() => {
    jobs.delete(job.id);
    rmSync(fileOf(job.id), { force: true });
  }, TTL_MS).unref();
}

export function finishJob(job: Job<unknown>, status: JobStatus, error?: string): void {
  if (job.status === "cancelled") return;
  job.status = status;
  if (error) job.errors.push({ error });
  settle(job);
}

export function cancelJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job) return false;
  job.controller.abort();
  job.status = "cancelled";
  settle(job);
  return true;
}

export function jobView(job: Job<unknown>, skip = 0, pageSize = 100) {
  const data = job.data.slice(skip, skip + pageSize);
  const next = skip + pageSize < job.data.length ? skip + pageSize : null;
  return {
    success: true,
    id: job.id,
    status: job.status,
    total: job.total,
    completed: job.completed,
    createdAt: job.createdAt,
    expiresAt: job.expiresAt,
    data,
    next,
    errors: job.errors,
    ...(job.result !== undefined ? { result: job.result } : {}),
  };
}
