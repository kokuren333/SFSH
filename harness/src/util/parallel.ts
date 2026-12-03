/**
 * AMENDMENT 14: in-stage parallel widths and the global model-call cap — harness/config/parallel.json
 *
 *   {
 *     "global_model_calls": 6,        // model CLI processes running at the same time, shared by every job and
 *                                     // every sfsh process on this PC (model/slots.ts). 1..64, or "auto"
 *     "stage_width_default": 6,       // in-stage width when a stage has no entry. 1..64, or "auto"
 *     "stages": { "claims": 6, ... }  // per-stage override. 1..64, or "auto"
 *   }
 *
 * "auto" (2026-12-03, Ren: 上限はCPUやメモリに合わせる / ジョブ16モデル64ぐらいでもいい):
 *   global = clamp(cores * 2, 12, MAX_GLOBAL_MODEL_CALLS), memory guard floor(50% of total RAM / 512 MB per call) as a cap.
 *   stage "auto" = the resolved global value (a stage never asks for more than the global cap allows anyway).
 * On the ai-server (32 cores / 123 GB) global and stages resolve to 64 (memory term ~123, non-binding:
 * 64 calls × 512 MB = 32 GB < ~61 GB budget). Numeric values keep their exact old meaning on every host.
 *
 * Stage keys (STAGE_KEYS):
 *   claims        S1 claim extraction batches (claims_r1, follow-up / gapfill extraction)
 *   claim_review  S1 claim review: batches inside one round (rounds stay sequential); the batch size shrinks so that
 *                 the claims of one round fill the width (≥ CLAIM_REVIEW_MIN_BATCH per batch)
 *   search        Luna web_search calls of search_plot / follow-up / gapfill (processing the results stays sequential:
 *                 budget accounting and fetch order are deterministic)
 *   nkg_author    S2 authoring groups of one wave (the wave order is a dependency and stays)
 *   nkg_review    S2 fact / interp review and revision: group calls inside one round (rounds stay sequential)
 *   write         S3 page parts + review / revision groups inside one round
 *   synopsis      S3 synopsis chapters + review / revision groups inside one round
 *
 * The in-stage widths only bound how many calls one stage asks for at once; the global cap decides how many CLI
 * processes really run (a call beyond the cap waits for a slot, its timeout starts when its process starts).
 * Defaults and the reasoning: REQUIREMENTS 4.4「段内の並行（v2.0・A14）」. A missing file means the defaults; an invalid
 * file is an error (no silent fallback to a value the operator did not write).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { paths } from "../paths.ts";

export const STAGE_KEYS = ["claims", "claim_review", "search", "nkg_author", "nkg_review", "write", "synopsis"] as const;
export type StageKey = (typeof STAGE_KEYS)[number];

export const DEFAULT_GLOBAL_MODEL_CALLS = 6;
export const DEFAULT_STAGE_WIDTH = 6;
export const MAX_GLOBAL_MODEL_CALLS = 64;
export const MAX_STAGE_WIDTH = 64;

/** Estimated RAM per concurrent model CLI process for the auto memory guard. */
export const AUTO_MODEL_CALL_MEM_BYTES = 512 * 1024 ** 2;
/** Share of total RAM the auto guards may budget. */
export const AUTO_MEM_BUDGET_RATIO = 0.5;

export interface HostResources {
  cores: number;
  totalMemBytes: number;
}

export function hostResources(): HostResources {
  return { cores: Math.max(1, os.cpus().length), totalMemBytes: os.totalmem() };
}

/** Resolve "auto" global model-call cap from host resources (injectable for tests). */
export function resolveAutoGlobalModelCalls(host: HostResources = hostResources()): number {
  const cpuTerm = Math.min(MAX_GLOBAL_MODEL_CALLS, Math.max(12, host.cores * 2));
  const memTerm = Math.floor((host.totalMemBytes * AUTO_MEM_BUDGET_RATIO) / AUTO_MODEL_CALL_MEM_BYTES);
  return Math.max(1, Math.min(cpuTerm, Math.max(1, memTerm)));
}

export interface ParallelConfig {
  global_model_calls: number;
  stage_width_default: number;
  stages: Partial<Record<StageKey, number>>;
}

export function parallelConfigPath(): string {
  return process.env.SFSH_PARALLEL_CONFIG || path.join(paths.root, "harness", "config", "parallel.json");
}

function int(v: unknown, lo: number, hi: number, where: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw new Error(`${where} must be an integer ${lo}..${hi} or "auto" (got ${JSON.stringify(v)})`);
  return v;
}

export function parseParallelConfig(raw: Record<string, unknown>, where = "parallel.json", host: HostResources = hostResources()): ParallelConfig {
  const autoGlobal = resolveAutoGlobalModelCalls(host);
  const global = raw.global_model_calls === undefined ? DEFAULT_GLOBAL_MODEL_CALLS : raw.global_model_calls === "auto" ? autoGlobal : int(raw.global_model_calls, 1, MAX_GLOBAL_MODEL_CALLS, `${where}: global_model_calls`);
  // A stage width never exceeds the global cap in effect; "auto" resolves to that cap.
  const autoStage = Math.min(global, MAX_STAGE_WIDTH);
  const stageVal = (v: unknown, w: string): number => (v === "auto" ? autoStage : int(v, 1, MAX_STAGE_WIDTH, w));
  const out: ParallelConfig = {
    global_model_calls: global,
    stage_width_default: raw.stage_width_default === undefined ? DEFAULT_STAGE_WIDTH : stageVal(raw.stage_width_default, `${where}: stage_width_default`),
    stages: {},
  };
  const st = raw.stages ?? {};
  if (typeof st !== "object" || Array.isArray(st) || st === null) throw new Error(`${where}: stages must be an object`);
  for (const [k, v] of Object.entries(st as Record<string, unknown>)) {
    if (!(STAGE_KEYS as readonly string[]).includes(k)) throw new Error(`${where}: unknown stage key "${k}" (known: ${STAGE_KEYS.join(", ")})`);
    out.stages[k as StageKey] = stageVal(v, `${where}: stages.${k}`);
  }
  return out;
}

let cached: { file: string; mtimeMs: number; cfg: ParallelConfig } | null = null;

/** Read harness/config/parallel.json (re-read when the file changes; cheap stat per call). */
export function loadParallelConfig(file: string = parallelConfigPath()): ParallelConfig {
  let st: fs.Stats | null = null;
  try {
    st = fs.statSync(file);
  } catch {
    return { global_model_calls: DEFAULT_GLOBAL_MODEL_CALLS, stage_width_default: DEFAULT_STAGE_WIDTH, stages: {} };
  }
  if (cached && cached.file === file && cached.mtimeMs === st.mtimeMs) return cached.cfg;
  const cfg = parseParallelConfig(JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, "")) as Record<string, unknown>, file);
  cached = { file, mtimeMs: st.mtimeMs, cfg };
  return cfg;
}

/** In-stage width for `key` (per-stage override → stage_width_default). */
export function stageWidth(key: StageKey, cfg: ParallelConfig = loadParallelConfig()): number {
  return cfg.stages[key] ?? cfg.stage_width_default;
}
