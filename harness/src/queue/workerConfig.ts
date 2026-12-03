/**
 * Worker settings (AMENDMENT 13): harness/config/worker.json
 *
 *   { "max_concurrent_jobs": 3 }        // fixed number, or:
 *   { "max_concurrent_jobs": "auto" }   // fit the host (2026-12-03, Ren: 上限はCPUやメモリに合わせる)
 *
 * max_concurrent_jobs = job slots the worker runs at the same time (1..MAX_CONCURRENT_JOBS). Default 3 (REQUIREMENTS
 * 4.4 "並行実行"): a job mostly waits on model CLI child processes and fetches (CPU idle meanwhile); a model CLI process
 * measured ~80 MB on average (max ~0.7 GB) and one job keeps 3–6 calls in flight, so 3 jobs ≈ 9–18 calls ≈ 1–2 GB on
 * this 15.8 GB / 8-thread PC, leaving room for the browser and other work, and keeps the CLI rate limits in reach. `sfsh worker
 * --concurrency n` overrides the file for one run. A missing file means the default; an invalid file is an error
 * (the worker does not start with a value it cannot read).
 *
 * AUTO formula (resolveAutoConcurrency):
 *   jobs = clamp(floor(cores / 2), 4, MAX_CONCURRENT_JOBS)
 *   memory guard: jobs must also fit floor(50% of total RAM / 1 GB per job slot); at least 1 job always.
 * On the ai-server (32 cores / 123 GB) this resolves to 16 (memory term ~61, non-binding).
 * The memory budget uses total RAM (not instantaneous free RAM) so the resolved value does not jitter.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { paths } from "../paths.ts";

export const DEFAULT_CONCURRENT_JOBS = 3;
export const MAX_CONCURRENT_JOBS = 16;

const GB = 1024 ** 3;
/** Estimated RAM budget per job slot for the auto memory guard. */
export const AUTO_JOB_MEM_BYTES = 1 * GB;
/** Share of total RAM the auto guards may budget. */
export const AUTO_MEM_BUDGET_RATIO = 0.5;

export interface HostResources {
  cores: number;
  totalMemBytes: number;
}

export function hostResources(): HostResources {
  return { cores: Math.max(1, os.cpus().length), totalMemBytes: os.totalmem() };
}

/** Resolve "auto" job concurrency from host resources (injectable for tests). */
export function resolveAutoConcurrency(host: HostResources = hostResources()): number {
  const cpuTerm = Math.min(MAX_CONCURRENT_JOBS, Math.max(4, Math.floor(host.cores / 2)));
  const memTerm = Math.floor((host.totalMemBytes * AUTO_MEM_BUDGET_RATIO) / AUTO_JOB_MEM_BYTES);
  return Math.max(1, Math.min(cpuTerm, Math.max(1, memTerm)));
}

export interface WorkerConfig {
  max_concurrent_jobs: number;
}

export function workerConfigPath(): string {
  return path.join(paths.root, "harness", "config", "worker.json");
}

export function parseConcurrency(v: unknown, where: string, host: HostResources = hostResources()): number {
  if (v === "auto") return resolveAutoConcurrency(host);
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_CONCURRENT_JOBS) throw new Error(`${where}: max_concurrent_jobs must be an integer 1..${MAX_CONCURRENT_JOBS} or "auto" (got ${JSON.stringify(v)})`);
  return v;
}

export function loadWorkerConfig(file: string = workerConfigPath()): WorkerConfig {
  if (!fs.existsSync(file)) return { max_concurrent_jobs: DEFAULT_CONCURRENT_JOBS };
  const raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")) as Record<string, unknown>;
  return { max_concurrent_jobs: raw.max_concurrent_jobs === undefined ? DEFAULT_CONCURRENT_JOBS : parseConcurrency(raw.max_concurrent_jobs, file) };
}
