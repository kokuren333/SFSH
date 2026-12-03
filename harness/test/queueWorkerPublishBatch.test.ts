/**
 * Publish batching (2026-12-03): jobs already waiting in publish_pending when the publish lane starts
 * are carried by ONE publish (publishSite rebuilds the whole site from works/, so one build + push
 * covers them all) and share one release_id; each job still gets its own state move and notice.
 * A job that finishes building during a publish joins the next round — a single job is never delayed.
 * If the shared publish fails, every member falls back to its own per-job publish.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listNotices } from "../src/queue/notify.ts";
import { submitJob } from "../src/queue/request.ts";
import { findJob, type QueueEnv } from "../src/queue/store.ts";
import { runWorker, type WorkerDeps } from "../src/queue/worker.ts";
import { makeEnv, noFetcher, noPort, okOverrides, okStage, seedWork } from "./e2e/workerChild.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WORKS = [
  { work_id: "novel-batch-a-2001", title: "バッチ作品A", medium: "novel", title_reading: "ばっち さくひんA" },
  { work_id: "novel-batch-b-2001", title: "バッチ作品B", medium: "novel", title_reading: "ばっち さくひんB" },
  { work_id: "novel-batch-c-2001", title: "バッチ作品C", medium: "novel", title_reading: "ばっち さくひんC" },
];

function setup(t: { after: (f: () => void) => void }, publish: WorkerDeps["publish"]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sfsh-qpub-batch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = makeEnv(root);
  for (const w of WORKS) seedWork(env, w);
  const ids = WORKS.map((w) => {
    const r = submitJob(env, { origin: "cli", work: w.title, range: "全体" }, new Date());
    assert.ok(r.ok, r.errors.join("; "));
    return r.job!.job_id;
  });
  // Builds finish in the order A (fast), B, C — B and C land while A's publish is still running.
  const factMs = new Map([[ids[0]!, 10], [ids[1]!, 200], [ids[2]!, 260]]);
  const overrides = okOverrides();
  overrides.fact = async (ctx) => (await sleep(factMs.get(ctx.jobId) ?? 0), okStage());
  const deps: WorkerDeps = {
    luna: noPort("luna"), haiku: noPort("haiku"), fetcher: noFetcher,
    stageOverrides: overrides, build: async () => (await sleep(20), { works: 3 }), publish,
  };
  return { env, deps, ids };
}

test("two jobs waiting during a publish share the next one: one call, one release, per-job notices", async (t) => {
  const calls: string[] = [];
  let inPublish = 0;
  let peakPublish = 0;
  const { env, deps, ids } = setup(t, async ({ jobId }) => {
    inPublish++;
    peakPublish = Math.max(peakPublish, inPublish);
    calls.push(jobId);
    await sleep(600);
    inPublish--;
    return { ok: true, summary: "pushed batch test", release_id: `release-${calls.length}` };
  });
  const s = await runWorker(env, deps, { once: true, concurrency: 3, pollMs: 30 });
  assert.equal(peakPublish, 1, "publishes never overlap");
  assert.deepEqual(calls, [ids[0], ids[1]], "A publishes alone; B and C share one publish headed by B (build order)");
  for (const id of ids) assert.equal(findJob(env, id)!.job.state, "published", id);
  assert.deepEqual(s.processed.map((p) => p.state), ["published", "published", "published"]);
  const notice = (id: string) => listNotices(env, { job_id: id }).find((n) => n.kind === "completed")!.text;
  assert.match(notice(ids[0]!), /公開しました（リリース release-1）/);
  assert.match(notice(ids[1]!), /公開しました（リリース release-2）/);
  assert.match(notice(ids[2]!), /公開しました（リリース release-2）/, "C shares the batch release");
});

test("audio follow-up runs once per publish event (single, then batch) and is noted in the job log", async (t) => {
  const seen: { jobIds: string[]; workIds: string[] }[] = [];
  const { env, deps, ids } = setup(t, async () => {
    await sleep(600);
    return { ok: true, summary: "pushed batch test", release_id: "release-x" };
  });
  deps.afterPublish = async (ctx) => {
    seen.push(ctx);
    return { summary: "audio: generated fake; republished (release audio-1)" };
  };
  await runWorker(env, deps, { once: true, concurrency: 3, pollMs: 30 });
  assert.deepEqual(seen.map((s) => s.workIds), [[WORKS[0]!.work_id], [WORKS[1]!.work_id, WORKS[2]!.work_id]], "one follow-up for A's solo publish, one for the B+C batch");
  assert.deepEqual(seen.map((s) => s.jobIds), [[ids[0]], [ids[1], ids[2]]]);
  for (const id of ids) assert.equal(findJob(env, id)!.job.state, "published", id);
  const log = fs.readFileSync(path.join(env.jobsDir, `${ids[0]}.log`), "utf8");
  assert.match(log, /audio follow-up: audio: generated fake; republished \(release audio-1\)/);
});

test("a throwing audio follow-up never unpublishes a work", async (t) => {
  const { env, deps, ids } = setup(t, async () => {
    await sleep(600);
    return { ok: true, summary: "pushed batch test", release_id: "release-x" };
  });
  deps.afterPublish = async () => {
    throw new Error("audio boom");
  };
  await runWorker(env, deps, { once: true, concurrency: 3, pollMs: 30 });
  for (const id of ids) assert.equal(findJob(env, id)!.job.state, "published", id);
  const log = fs.readFileSync(path.join(env.jobsDir, `${ids[0]}.log`), "utf8");
  assert.match(log, /audio follow-up FAILED \(works stay published without audio\): audio boom/);
});

test("a failed shared publish falls back to per-job publishes", async (t) => {
  const calls: string[] = [];
  const { env, deps, ids } = setup(t, async ({ jobId }) => {
    calls.push(jobId);
    await sleep(calls.length === 1 ? 600 : 10);
    if (calls.length === 2) return { ok: false, summary: "batch boom", release_id: "release-2" };
    return { ok: true, summary: "pushed batch test", release_id: `release-${calls.length}` };
  });
  await runWorker(env, deps, { once: true, concurrency: 3, pollMs: 30 });
  assert.deepEqual(calls, [ids[0], ids[1], ids[1], ids[2]], "batch call for B+C fails, then B and C publish one by one");
  for (const id of ids) assert.equal(findJob(env, id)!.job.state, "published", id);
  const notice = (id: string) => listNotices(env, { job_id: id }).find((n) => n.kind === "completed")!.text;
  assert.match(notice(ids[1]!), /公開しました（リリース release-3）/);
  assert.match(notice(ids[2]!), /公開しました（リリース release-4）/);
});
