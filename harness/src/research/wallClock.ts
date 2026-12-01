import { isoLocal } from "../model/callLog.ts";
import type { BudgetState } from "./types.ts";

/**
 * D-2 (ブラインドサイト, job 20261127-0003): the one place that decides how much of the research wall clock
 * (§1.3: 30 minutes) a job has used. The clock starts at the job's startedAt (receipt) but does not run while the
 * job waits for the requester's answer to a clarification: the wait is accumulated in `pausedMs` when the answer is
 * applied (several clarifications add up), and a wait still open (`pausedAt`) is not counted either.
 * Budget files written before D-2 have neither field and read as "never paused".
 */

type Clock = Pick<BudgetState, "startedAt" | "pausedMs" | "pausedAt">;

/** Milliseconds of the research wall clock used so far (receipt → now, minus the clarification waits). */
export function wallElapsedMs(budget: Clock, now: Date): number {
  const t = now.getTime();
  const open = budget.pausedAt ? Math.max(0, t - Date.parse(budget.pausedAt)) : 0;
  return t - Date.parse(budget.startedAt) - (budget.pausedMs ?? 0) - open;
}

/** Milliseconds left on the research wall clock (fetches stop at ≤ 0). */
export function wallLeftMs(budget: Clock & Pick<BudgetState, "limits">, now: Date): number {
  return budget.limits.wallMs - wallElapsedMs(budget, now);
}

/** The job enters a clarification (waits for the requester). Idempotent while the wait is open. */
export function pauseWallClock(budget: BudgetState, now: Date): void {
  if (!budget.pausedAt) budget.pausedAt = isoLocal(now);
}

/** The requester's answer is applied: the wait since pausedAt is added to pausedMs. Returns the added milliseconds. */
export function resumeWallClock(budget: BudgetState, now: Date): number {
  if (!budget.pausedAt) return 0;
  const waited = Math.max(0, now.getTime() - Date.parse(budget.pausedAt));
  budget.pausedMs = (budget.pausedMs ?? 0) + (Number.isFinite(waited) ? waited : 0);
  delete budget.pausedAt;
  return waited;
}
