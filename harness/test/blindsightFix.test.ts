/**
 * Regression for the ブラインドサイト mix-up (job 20261127-0003, harness_contracts/BLINDSIGHT_STATE.md CP-4 6):
 *  D-1 the sources of the unpicked candidate (a same-title documentary film) became the novel's material, and the
 *      claim / review prompts named only the title → only the picked candidate's sources reach the work; the claim
 *      stages get medium / creators / first release.
 *  D-2 the research wall clock counted the 17.5-hour clarification wait, so every fetch after the answer was
 *      budget_exceeded → the wait is excluded (several clarifications add up).
 * Temp dirs, fake model ports, a local HTTP server for the real fetcher.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { newJobState, readState, runJob, writeState, type RunnerDeps } from "../src/job/runner.ts";
import type { ModelPort, ModelRequest, ModelResult, WebSearchEvent } from "../src/model/types.ts";
import { answerJob } from "../src/queue/ops.ts";
import { submitJob } from "../src/queue/request.ts";
import { findJob } from "../src/queue/store.ts";
import type { Actor } from "../src/queue/types.ts";
import { runWorker, type WorkerDeps } from "../src/queue/worker.ts";
import { extractClaims } from "../src/research/claims.ts";
import { reviewClaims } from "../src/research/claimReview.ts";
import { createFetcher } from "../src/research/fetch/index.ts";
import { finalizeStagedCandidate, identify } from "../src/research/identify/index.ts";
import { wallLeftMs as framesWallLeftMs } from "../src/research/frames.ts";
import { appendSources, writeClaims } from "../src/research/researchIo.ts";
import type { BudgetState, Candidate, FetchBatchResult, FetchContext, FetchDecision, Fetcher, SourceCard } from "../src/research/types.ts";
import { pauseWallClock, resumeWallClock, wallElapsedMs, wallLeftMs } from "../src/research/wallClock.ts";
import type { StageContext, StageResult } from "../src/job/context.ts";
import { sha256Hex } from "../src/util/hash.ts";
import { readWork, rebuildIndex, writeWork } from "../src/works/store.ts";
import type { Work } from "../src/works/types.ts";
import { makeEnv, noPort, okOverrides } from "./e2e/workerChild.ts";

// ------------------------------------------------------------------ fixture: a novel and a same-title film

const sidOf = (url: string) => "s" + sha256Hex(url).slice(0, 10);
const U_NOVEL = "https://books.example/blindsight";
const U_FILM = "https://film.example/blindsight";
const U_BOTH = "https://dict.example/blindsight"; // names both works (shared evidence)
const U_OTHER = "https://news.example/blindsight"; // backs neither candidate
const PAGES: Record<string, string> = {
  [U_NOVEL]: "ピーター・ワッツの長編SF小説『ブラインドサイト』（ぶらいんどさいと）は2006年刊行。",
  [U_FILM]: "記録映画『ブラインドサイト 小さな登山者たち』2006年公開。監督：ルーシー・ウォーカー。",
  [U_BOTH]: "ブラインドサイト: 1. ワッツのSF小説『ブラインドサイト』 2. 記録映画『ブラインドサイト 小さな登山者たち』",
  [U_OTHER]: "書店の売り場で話題の本を紹介する記事。",
};
const NOVEL_ID = "novel-buraindosaito-2006";
const OWNER: Actor = { id: "local", name: "owner", origin: "cli", is_owner: true };

class PageFetcher implements Fetcher {
  requested: string[] = [];
  async fetchAll(candidates: Candidate[], ctx: FetchContext): Promise<FetchBatchResult> {
    const cards: SourceCard[] = [];
    const decisions: FetchDecision[] = [];
    const at = "2026-11-27T13:00:00+09:00";
    for (const c of candidates) {
      this.requested.push(c.url);
      ctx.budget.fetchesUsed++;
      const text = PAGES[c.url]!;
      const sid = sidOf(c.url);
      const rel = `research/raw/${sid}.txt`;
      fs.mkdirSync(path.join(ctx.workDir, "research", "raw"), { recursive: true });
      fs.writeFileSync(path.join(ctx.workDir, rel), text, "utf8");
      fs.writeFileSync(path.join(ctx.workDir, "research", "raw", `${sid}.html`), `<p>${text}</p>`, "utf8");
      const host = new URL(c.url).hostname;
      cards.push({
        source_id: sid, url: c.url, final_url: c.url, title: host, publisher: host, domain: host, site_key: host, tier: "T1", tier_basis: "table", license: null,
        fetched_at: at, content_hash: "sha256:" + sha256Hex(text), raw_text_path: rel, text_chars: text.length, excerpts: [], origin: c.origin,
      });
      decisions.push({ url: c.url, decision: "fetched", status: 200, sourceId: sid, at, origin: c.origin });
    }
    return { cards, decisions, gaps: [] };
  }
}

const NOVEL_CAND = {
  title: "ブラインドサイト", title_original: "Blindsight", title_reading: "ぶらいんどさいと", medium: "novel", creators: ["ピーター・ワッツ"], first_release_year: 2006,
  kind: "fiction", kind_reason: "SF小説", kind_evidence: [{ source_id: sidOf(U_NOVEL), quote: "長編SF小説『ブラインドサイト』" }],
  evidence: [{ source_id: sidOf(U_NOVEL), quote: "小説『ブラインドサイト』" }, { source_id: sidOf(U_BOTH), quote: "ワッツのSF小説『ブラインドサイト』" }],
  creator_death_years: [], aliases_seen: [],
};
const FILM_CAND = {
  title: "ブラインドサイト 小さな登山者たち", title_original: "Blindsight", title_reading: "ぶらいんどさいと ちいさな とざんしゃたち", medium: "film", creators: ["ルーシー・ウォーカー"], first_release_year: 2006,
  kind: "fiction", kind_reason: "記録映画", kind_evidence: [{ source_id: sidOf(U_FILM), quote: "記録映画『ブラインドサイト 小さな登山者たち』" }],
  evidence: [{ source_id: sidOf(U_FILM), quote: "記録映画『ブラインドサイト 小さな登山者たち』" }, { source_id: sidOf(U_BOTH), quote: "記録映画『ブラインドサイト 小さな登山者たち』" }],
  creator_death_years: [], aliases_seen: [],
};

/** s0 luna: search returns the four pages; extraction returns the novel (and the film unless `single`). */
function identifyLuna(o: { single?: boolean; onExtract?: () => void } = {}): ModelPort & { calls: string[] } {
  const calls: string[] = [];
  const urls = [U_NOVEL, U_FILM, U_BOTH, U_OTHER];
  return {
    port: "luna",
    modelId: "fake-luna",
    calls,
    async call(req: ModelRequest): Promise<ModelResult> {
      calls.push(req.task);
      let output: unknown;
      let webSearch: WebSearchEvent[] = [];
      if (req.task === "s0.identify.search") {
        webSearch = [{ itemId: "ws1", action: "search", query: "ブラインドサイト", url: null, results: urls.map((u) => ({ url: u, title: u, domain: new URL(u).hostname, snippet: "" })) }];
        output = { selections: urls.map((u) => ({ url: u, why: "bibliographic", tier_suggested: null })) };
      } else if (req.task === "s0.identify.extract") {
        o.onExtract?.();
        output = { candidates: o.single ? [NOVEL_CAND] : [NOVEL_CAND, FILM_CAND] };
      } else throw new Error(`unexpected luna task ${req.task}`);
      return { output, modelId: "fake-luna", reportedModelId: null, toolEvents: { webSearch, otherToolItems: 0, otherToolTypes: [] }, durationMs: 1, tokens: {} };
    },
  };
}

function tmpRoot(t: TestContext, prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function budget(over: Partial<BudgetState> = {}): BudgetState {
  return { limits: { searches: 40, fetches: 60, wallMs: 30 * 60_000 }, searchesUsed: 0, fetchesUsed: 0, startedAt: "2026-11-27T13:00:00+09:00", ...over };
}

function identifyDeps(worksDir: string, luna: ModelPort) {
  return { luna, fetcher: new PageFetcher(), worksDir, budget: budget(), now: () => new Date("2026-11-27T13:01:00+09:00"), log: () => {} };
}

const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(f, "utf8")) as T;
const workSourceIds = (workDir: string) => readJson<SourceCard[]>(path.join(workDir, "research", "sources.json")).map((c) => c.source_id).sort();
const rawFiles = (workDir: string) => (fs.existsSync(path.join(workDir, "research", "raw")) ? fs.readdirSync(path.join(workDir, "research", "raw")) : []);

function assertOnlyNovelMaterial(workDir: string, jobId: string, extra: string[] = []) {
  assert.deepEqual(workSourceIds(workDir), [sidOf(U_NOVEL), sidOf(U_BOTH), ...extra].sort(), "only the picked candidate's sources (shared one kept)");
  for (const u of [U_FILM, U_OTHER]) assert.ok(!rawFiles(workDir).some((f) => f.startsWith(sidOf(u))), `no saved text of ${u}`);
  const trace = readJson<{ source_filter: { kept: string[]; shared_with_unpicked: string[]; dropped: { source_id: string; backs_unpicked: string[] }[] } }>(
    path.join(workDir, "research", `identify_${jobId}.json`),
  );
  assert.deepEqual(trace.source_filter.dropped.map((d) => d.source_id).sort(), [sidOf(U_FILM), sidOf(U_OTHER)].sort());
  assert.deepEqual(trace.source_filter.dropped.find((d) => d.source_id === sidOf(U_FILM))!.backs_unpicked, ["ブラインドサイト 小さな登山者たち (film, 2006)"]);
  assert.deepEqual(trace.source_filter.shared_with_unpicked, [sidOf(U_BOTH)]);
  // the search / fetch logs stay complete (traceability; the dropped URLs are not fetched again)
  const fetchLog = readJson<FetchDecision[]>(path.join(workDir, "research", "fetch_log.json"));
  assert.ok(fetchLog.some((d) => d.url === U_FILM));
}

// ------------------------------------------------------------------ D-1: identification

test("D-1: clarifying → pick the novel: the film-only and unrelated sources are not the work's material (new work)", async (t) => {
  const worksDir = tmpRoot(t, "sfsh-bs-new-");
  const r1 = await identify({ jobId: "job-bs1", workQuery: "ブラインドサイト", mediumHint: null }, identifyDeps(worksDir, identifyLuna()));
  assert.equal(r1.status, "clarifying");
  assert.equal(r1.reason, "multiple_candidates");
  const r2 = finalizeStagedCandidate({ jobId: "job-bs1", pick: 1 }, { worksDir, now: () => new Date("2026-11-28T06:30:00+09:00"), log: () => {} });
  assert.equal(r2.status, "resolved");
  assert.equal(r2.resolved!.work_id, NOVEL_ID);
  const workDir = path.join(worksDir, NOVEL_ID);
  assertOnlyNovelMaterial(workDir, "job-bs1");
  const w = readWork(workDir);
  assert.equal(w.medium, "novel");
  assert.deepEqual(w.creators, ["ピーター・ワッツ"]);
  assert.ok(!fs.existsSync(path.join(worksDir, "_staging-job-bs1")));
});

test("D-1: the same rule holds when the pick merges into an existing work (mergeStaging)", async (t) => {
  const worksDir = tmpRoot(t, "sfsh-bs-merge-");
  const workDir = path.join(worksDir, NOVEL_ID);
  const at = "2026-11-01T00:00:00+09:00";
  const existing: Work = {
    work_id: NOVEL_ID, title: "ブラインドサイト", title_original: null, title_reading: "ぶらいんどさいと", title_reading_basis: "source", title_status: "confirmed",
    title_source_ids: ["sprior00001"], aliases: [], medium: "novel", creators: ["ピーター・ワッツ"], genres: [], tags: [], first_release_year: 2006,
    publish_mode: "Public", history: [{ at, event: "created", job_id: null }], first_published_at: null, updated_at: null, created_at: at,
    kind: "fiction", kind_basis: { reason: "fixture", source_ids: ["sprior00001"] },
  };
  writeWork(workDir, existing);
  fs.mkdirSync(path.join(workDir, "research", "raw"), { recursive: true });
  fs.writeFileSync(path.join(workDir, "research", "raw", "sprior00001.txt"), "既存の出典本文。", "utf8");
  fs.writeFileSync(
    path.join(workDir, "research", "sources.json"),
    JSON.stringify([{ source_id: "sprior00001", url: "https://prior.example/", final_url: "https://prior.example/", title: "prior", publisher: "p", domain: "prior.example", site_key: "prior.example", tier: "T1", tier_basis: "table", license: null, fetched_at: at, content_hash: "sha256:x", raw_text_path: "research/raw/sprior00001.txt", text_chars: 8, excerpts: [], origin: { kind: "instruction", note: "fixture" } }]),
  );
  rebuildIndex(worksDir);
  // a notation that is not in the INDEX → identification research → two candidates → pick 1 merges into NOVEL_ID
  const r1 = await identify({ jobId: "job-bs2", workQuery: "Blindsight", mediumHint: null }, identifyDeps(worksDir, identifyLuna()));
  assert.equal(r1.status, "clarifying");
  const r2 = finalizeStagedCandidate({ jobId: "job-bs2", pick: 1 }, { worksDir, now: () => new Date("2026-11-28T06:30:00+09:00"), log: () => {} });
  assert.equal(r2.status, "resolved");
  assert.equal(r2.metrics.merged, "yes");
  assert.equal(r2.resolved!.work_id, NOVEL_ID);
  assertOnlyNovelMaterial(workDir, "job-bs2", ["sprior00001"]);
  assert.ok(fs.existsSync(path.join(workDir, "research", "raw", "sprior00001.txt")), "existing material untouched");
});

test("D-1: a single candidate resolved without clarifying keeps only its own sources too", async (t) => {
  const worksDir = tmpRoot(t, "sfsh-bs-single-");
  const r = await identify({ jobId: "job-bs3", workQuery: "ブラインドサイト", mediumHint: null }, identifyDeps(worksDir, identifyLuna({ single: true })));
  assert.equal(r.status, "resolved");
  const workDir = path.join(worksDir, r.resolved!.work_id);
  assert.deepEqual(workSourceIds(workDir), [sidOf(U_NOVEL), sidOf(U_BOTH)].sort());
  const trace = readJson<{ source_filter: { dropped: { source_id: string; backs_unpicked: string[] }[]; shared_with_unpicked: string[] } }>(path.join(workDir, "research", "identify_job-bs3.json"));
  assert.deepEqual(trace.source_filter.dropped.map((d) => d.source_id).sort(), [sidOf(U_FILM), sidOf(U_OTHER)].sort());
  assert.deepEqual(trace.source_filter.shared_with_unpicked, []);
});

// ------------------------------------------------------------------ D-1: claim and review prompts

const NOVEL_TEXT = "ピーター・ワッツの長編SF小説『ブラインドサイト』では、異星の存在を調べるため宇宙船テーセウス号が太陽系の外縁へ派遣される。乗員は特殊な能力を持つ人々で構成される。";

function promptPorts() {
  const prompts: Record<string, string[]> = {};
  const port = (name: "luna" | "haiku"): ModelPort => ({
    port: name,
    modelId: `fake-${name}`,
    async call(req: ModelRequest): Promise<ModelResult> {
      (prompts[req.task] ??= []).push(req.prompt);
      let output: unknown;
      if (req.task === "s1.claims" || req.task === "s1.claims.plot") {
        const sid = /<source id="(s[0-9a-z]+)"/.exec(req.prompt)![1];
        output = { claims: [{ source_id: sid, text: "テーセウス号は異星の存在を調べに太陽系の外縁へ送られる。", evidence_quote: "宇宙船テーセウス号が太陽系の外縁へ派遣される", aspects: ["plot"], epistemic: "canon", phase_hint: "early", spoiler: "none", entities: ["テーセウス号"], story_unit: null, characters: [] }] };
      } else if (req.task === "s1.claims.review") output = { findings: [] };
      else throw new Error(`unexpected task ${req.task}`);
      return { output, modelId: `fake-${name}`, reportedModelId: null, toolEvents: name === "luna" ? { webSearch: [], otherToolItems: 0, otherToolTypes: [] } : undefined, durationMs: 1, tokens: {} };
    },
  });
  return { prompts, luna: port("luna"), haiku: port("haiku") };
}

function seedNovelWork(worksDir: string): string {
  const workDir = path.join(worksDir, NOVEL_ID);
  const at = "2026-11-27T13:01:00+09:00";
  writeWork(workDir, {
    work_id: NOVEL_ID, title: "ブラインドサイト", title_original: null, title_reading: "ぶらいんどさいと", title_reading_basis: "source", title_status: "confirmed",
    title_source_ids: [sidOf(U_NOVEL)], aliases: [], medium: "novel", creators: ["ピーター・ワッツ"], genres: [], tags: [], first_release_year: 2006,
    publish_mode: "Public", history: [{ at, event: "created", job_id: null }], first_published_at: null, updated_at: null, created_at: at,
    kind: "fiction", kind_basis: { reason: "SF小説", source_ids: [sidOf(U_NOVEL)] },
  });
  const sid = sidOf(U_NOVEL);
  fs.mkdirSync(path.join(workDir, "research", "raw"), { recursive: true });
  fs.writeFileSync(path.join(workDir, "research", "raw", `${sid}.txt`), NOVEL_TEXT, "utf8");
  appendSources(workDir, [{
    source_id: sid, url: U_NOVEL, final_url: U_NOVEL, title: "books", publisher: "books", domain: "books.example", site_key: "books.example", tier: "T1", tier_basis: "table",
    license: null, fetched_at: at, content_hash: "sha256:" + sha256Hex(NOVEL_TEXT), raw_text_path: `research/raw/${sid}.txt`, text_chars: NOVEL_TEXT.length, excerpts: [], origin: { kind: "instruction", note: "fixture" },
  }]);
  return workDir;
}

function assertIdentityInPrompt(p: string, role: "extract" | "review") {
  assert.match(p, /## 対象作品の同定（厳守）/);
  assert.match(p, /『ブラインドサイト』（媒体 小説（novel）、作者\/製作 ピーター・ワッツ、初出 2006年）だけ/);
  if (role === "extract") assert.match(p, /記録映画・同名の別作品など）についての記述は、出典に書かれていても claim にしない/);
  else assert.match(p, /unsupported として指摘し、evidence に「別作品（どの作品か）の記述」と書く/);
}

test("D-1: job runner claims_r1 / review_r1 pass medium, creators and first release with the title", async (t) => {
  const root = tmpRoot(t, "sfsh-bs-prompt-");
  const worksDir = path.join(root, "works");
  const jobsDir = path.join(root, "jobs");
  seedNovelWork(worksDir);
  const { prompts, luna, haiku } = promptPorts();
  const st = newJobState({ jobId: "20261128-0901", workQuery: "ブラインドサイト", mediumHint: "novel", rangeRaw: "全体" }, new Date("2026-11-28T09:00:00+09:00"));
  st.work_id = NOVEL_ID;
  Object.assign(st.stages.identify, { status: "done" });
  writeState(jobsDir, st, new Date());
  const ok = async (): Promise<StageResult> => ({ outputs: [], metrics: {}, warnings: [] });
  const deps: RunnerDeps = { luna, haiku, fetcher: new PageFetcher(), worksDir, jobsDir, until: "review_r1", stageOverrides: { search_plot: ok, search_r1: ok, followup: ok } };
  const out = await runJob(st, deps);
  assert.equal(out.stages.review_r1.status, "done", out.error ?? "");
  assert.equal(prompts["s1.claims"]?.length, 1);
  assertIdentityInPrompt(prompts["s1.claims"]![0]!, "extract");
  assert.equal(prompts["s1.claims.review"]?.length, 1);
  assertIdentityInPrompt(prompts["s1.claims.review"]![0]!, "review");
});

test("D-1: without an explicit work brief (followup / rework callers), the claim stages read the identity from work.json", async (t) => {
  const worksDir = tmpRoot(t, "sfsh-bs-prompt2-");
  const workDir = seedNovelWork(worksDir);
  const { prompts, luna, haiku } = promptPorts();
  const ctx: StageContext = {
    jobId: "job-bs5", workDir, workId: NOVEL_ID, range: [], luna, haiku, fetcher: new PageFetcher(), budget: budget(),
    now: () => new Date("2026-11-28T09:00:00+09:00"), log: () => {},
  };
  writeClaims(workDir, []);
  await extractClaims(ctx, { rephrase: false });
  await reviewClaims(ctx, { maxRounds: 1 });
  assertIdentityInPrompt(prompts["s1.claims"]![0]!, "extract");
  assertIdentityInPrompt(prompts["s1.claims.review"]![0]!, "review");
});

// ------------------------------------------------------------------ D-2: wall clock

test("D-2 wallClock: old budgets read as never paused; waits add up; an open wait is not counted", () => {
  const b = budget({ startedAt: "2026-11-27T13:00:00+09:00" });
  const t = (iso: string) => new Date(iso);
  assert.equal(wallElapsedMs(b, t("2026-11-27T13:10:00+09:00")), 10 * 60_000, "pre-D-2 budget: now − startedAt");
  assert.equal(framesWallLeftMs, wallLeftMs, "frames re-exports the one implementation");
  pauseWallClock(b, t("2026-11-27T13:01:00+09:00"));
  pauseWallClock(b, t("2026-11-27T15:00:00+09:00")); // idempotent while open
  assert.equal(wallElapsedMs(b, t("2026-11-28T06:00:00+09:00")), 60_000, "open wait excluded");
  assert.equal(resumeWallClock(b, t("2026-11-27T19:01:00+09:00")), 6 * 3_600_000);
  assert.equal(b.pausedAt, undefined);
  pauseWallClock(b, t("2026-11-27T19:02:00+09:00"));
  resumeWallClock(b, t("2026-11-28T06:32:00+09:00"));
  assert.equal(b.pausedMs, 6 * 3_600_000 + 11.5 * 3_600_000, "two waits add up");
  assert.equal(wallLeftMs(b, t("2026-11-28T06:32:00+09:00")), 30 * 60_000 - 2 * 60_000);
  assert.equal(resumeWallClock(b, t("2026-11-28T07:00:00+09:00")), 0, "no open wait → nothing added");
});

async function localServer(t: TestContext): Promise<string> {
  const server = createServer((req, res) => {
    if (req.url === "/robots.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("User-agent: *\nAllow: /\n");
    } else {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<title>novel</title><main>ブラインドサイトの書誌と粗筋 ${req.url}</main>`);
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const a = server.address();
  assert.ok(a && typeof a !== "string");
  return `http://127.0.0.1:${a.port}`;
}

test("D-2: answers 17.5 hours after receipt (after a second clarification) leave the wall clock almost whole; the real fetcher does not answer budget_exceeded", async (t) => {
  const root = tmpRoot(t, "sfsh-bs-wall-");
  const env = makeEnv(root);
  const base = await localServer(t);
  const T0 = Date.parse("2026-11-27T13:00:00+09:00");
  let clock = T0;
  const IDENTIFY_MS = 60_000;
  const luna = identifyLuna({ onExtract: () => (clock += IDENTIFY_MS) }); // each identification takes 60 s
  const probe: { left?: number; decision?: string; oldDecision?: string; budget?: BudgetState } = {};
  const overrides = okOverrides();
  overrides.search_plot = async (ctx) => {
    probe.left = wallLeftMs(ctx.budget, ctx.now());
    probe.budget = JSON.parse(JSON.stringify(ctx.budget)) as BudgetState;
    const cand: Candidate = { url: `${base}/novel`, origin: { kind: "instruction", note: "probe" } };
    // the old rule (no pause excluded) on a copy of the same budget: must be budget_exceeded
    const oldBudget: BudgetState = { ...JSON.parse(JSON.stringify(ctx.budget)), pausedMs: 0 };
    delete oldBudget.pausedAt;
    const oldDir = fs.mkdtempSync(path.join(root, "old-"));
    const old = await createFetcher().fetchAll([cand], { workDir: oldDir, budget: oldBudget, existing: [], allowPrivateAddresses: true, now: ctx.now, jobId: ctx.jobId });
    probe.oldDecision = old.decisions[0]?.decision;
    const r = await createFetcher().fetchAll([cand], { workDir: ctx.workDir, budget: ctx.budget, existing: [], allowPrivateAddresses: true, now: ctx.now, jobId: ctx.jobId });
    probe.decision = r.decisions[0]?.decision;
    return { outputs: [], metrics: {}, warnings: [] };
  };
  const deps: WorkerDeps = {
    luna, haiku: noPort("haiku"), fetcher: new PageFetcher(), stageOverrides: overrides, now: () => new Date(clock),
    build: async () => ({ works: 1 }),
  };
  const sub = submitJob(env, { origin: "cli", work: "ブラインドサイト" }, new Date(T0));
  assert.ok(sub.ok, sub.errors.join("; "));
  const id = sub.job!.job_id;

  // 1st identification → clarifying (13:01)
  await runWorker(env, deps, { once: true });
  assert.equal(findJob(env, id)!.job.state, "clarifying");
  let st = readState(env.jobsDir, id);
  assert.equal(Date.parse(st.budget.pausedAt!), T0 + IDENTIFY_MS, "clock paused when the requester is asked");

  // 1st answer 6 hours later names the work again → identification again (60 s) → clarifying again
  clock = T0 + IDENTIFY_MS + 6 * 3_600_000;
  assert.equal(answerJob(env, id, { work: "ブラインドサイト" }, OWNER, new Date(clock)).ok, true);
  await runWorker(env, deps, { maxJobs: 0 });
  assert.equal(findJob(env, id)!.job.state, "clarifying");
  st = readState(env.jobsDir, id);
  assert.equal(st.budget.pausedMs, 6 * 3_600_000, "first wait excluded");
  assert.equal(Date.parse(st.budget.pausedAt!), clock, "second wait open");
  const secondAsked = clock;

  // 2nd answer: pick the novel, 17.5 hours after receipt
  clock = T0 + 17.5 * 3_600_000;
  assert.equal(answerJob(env, id, { pick: 1 }, OWNER, new Date(clock)).ok, true);
  await runWorker(env, deps, { once: true });
  const done = findJob(env, id)!.job;
  assert.equal(done.state, "built", done.error ?? "");
  assert.equal(done.resolved!.work_id, NOVEL_ID);
  assert.equal(probe.budget!.pausedMs, 6 * 3_600_000 + (clock - secondAsked), "both waits add up");
  assert.equal(probe.left, 30 * 60_000 - 2 * IDENTIFY_MS, "only the two identifications are counted");
  assert.equal(probe.decision, "fetched", "the fetch after the answer is not budget_exceeded");
  assert.equal(probe.oldDecision, "budget_exceeded", "the pre-D-2 rule (waits counted) would have refused it");
  // D-1 on the queue path as well: the novel's material has no film-only source
  assert.ok(!workSourceIds(path.join(env.worksDir, NOVEL_ID)).includes(sidOf(U_FILM)));
});
