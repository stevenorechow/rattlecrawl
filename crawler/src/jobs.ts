// In-memory job store for long operations (crawls, batch scrapes, research).
// Jobs expire an hour after they finish.

import { randomUUID } from "node:crypto";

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
const TTL_MS = 60 * 60 * 1000;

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
  return job;
}

export function getJob(id: string): Job<unknown> | undefined {
  return jobs.get(id);
}

export function finishJob(job: Job<unknown>, status: JobStatus, error?: string): void {
  if (job.status === "cancelled") return;
  job.status = status;
  if (error) job.errors.push({ error });
  job.expiresAt = new Date(Date.now() + TTL_MS).toISOString();
  setTimeout(() => jobs.delete(job.id), TTL_MS).unref();
}

export function cancelJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job) return false;
  job.controller.abort();
  job.status = "cancelled";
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
