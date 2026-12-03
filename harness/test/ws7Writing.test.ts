/** WS-7: writing checks WA-1..WA-4 (record only) and the ride-along hints — never a gate, never a new call or round. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PublicWork, TextBlock } from "../../site/src/public-types.ts";
import { autoCheck } from "../src/check/stage.ts";
import type { CheckReport } from "../src/check/types.ts";
import {
  endingKind,
  hedgeOf,
  numbersIn,
  runWritingChecks,
  waBlocksOfPublic,
  writingHints,
  writingHintsSection,
  writingRecordOfPublic,
  ws5NearDupCount,
  WA_HINT_LEAD,
  type WaBlock,
  type WaResult,
} from "../src/check/writing.ts";
import { checkPublicWork } from "../src/gen/check.ts";
import { writeBookPages } from "../src/gen/book.ts";
import { projectPublic } from "../src/gen/project.ts";
import { writeSynopsis } from "../src/gen/synopsis.ts";
import { genContext, makeGenWork } from "../src/gen/testFixtures.ts";
import type { ModelRequest } from "../src/model/types.ts";
import { fakePort, type FakeCall } from "../src/nkg/testFixtures.ts";
import { basePublic } from "./fixtures/m3/planted.ts";

const read = (dir: string, rel: string) => JSON.parse(readFileSync(path.join(dir, rel), "utf8"));
const blk = (group: WaBlock["group"], chapter: string, block: string, paragraphs: string[], heading: string | null = null): WaBlock => ({ group, chapter, block, path: `$.${block}`, heading, paragraphs });
const of = (rs: WaResult[], id: string, group = "book") => rs.find((r) => r.id === id && r.group === group)!;

// Fixed texts (fictional; written for these tests)
const DUP_A = "潮だまりの村では、湾が見渡せる地形のために互いの漁を見張ることができました。";
const DUP_B = "潮だまりの村では、湾が見渡せる地形のために互いの漁を見張ることができたのです。";
const OTHER = "港の組合は帳簿を毎月公開し、配分の基準を全員が確かめられるようにしました。";
const HEDGE_C = "この仕組みが村の離村を抑えたとされています。";
const HEDGE_S = "対照の選び方には偏りがあると論じられています。";
const PLAIN_OWN = "村の人びとは新しい道路をすぐに使い始めた。";
const MATERIAL = "持ち分漁は世帯の頭数に応じて漁の権利を配る仕組みで、村の外へ出る世帯を減らした。";
const PLAIN_COPY = "持ち分漁は世帯の頭数に応じて漁の権利を配る仕組みで、村の外へ出る世帯を減らした。";
const NUMS3 = "約1万年前に始まった農業は、3つの段階を経て、70億人を養うまでになりました。";

test("WS-7 WA-1: near-duplicates across pages are counted both ways (and as count.py pairs); same page / different text are not", () => {
  const rs = runWritingChecks([blk("book", "book/summary", "b1", [DUP_A, OTHER]), blk("book", "book/p2", "b2", [DUP_B]), blk("book", "book/p2", "b3", [DUP_B])]);
  const wa1 = of(rs, "WA-1");
  assert.equal(wa1.count, 3, "b1's DUP_A ≒ p2, and both DUP_B sentences of p2 ≒ summary");
  assert.equal(wa1.counts.ws5_pairs, 2, "count.py: later page's sentences against the earlier page");
  assert.equal(wa1.passed, false);
  assert.equal(wa1.blocking, "record");
  // negative controls: the duplicate inside one page, different sentences, short sentences
  const neg = runWritingChecks([blk("book", "book/a", "x1", [DUP_A, DUP_B]), blk("book", "book/b", "x2", [OTHER, "村の古い話をします。"]), blk("book", "book/c", "x3", ["村の古い話をします。"])]);
  assert.equal(of(neg, "WA-1").count, 0);
  assert.equal(ws5NearDupCount([[DUP_A], [DUP_B], [OTHER]]), 1);
  assert.equal(ws5NearDupCount([["村の古い話をします。"], ["村の古い話をします。"]]), 1, "count.py compares sentences of ≥ 5 grams (WA-1 needs 8)");
  // synopsis: chapters are the unit; groups never mix
  const syn = runWritingChecks([blk("synopsis", "syn_c01", "syn_c01_s01", [DUP_A]), blk("synopsis", "syn_c02", "syn_c02_s01", [DUP_B]), blk("interpretation", "overview", "ov1", [DUP_A])]);
  assert.equal(of(syn, "WA-1", "synopsis").count, 2);
  assert.equal(of(syn, "WA-1", "interpretation").count, 0);
});

test("WS-7 WA-2: quantity numbers per sentence (2 / 3 / 4+); years, 第N章, identifiers and kanji words are not quantities; no limit", () => {
  assert.deepEqual(numbersIn(NUMS3).map((n) => [n.text, n.kind]), [["1万", "quantity"], ["3", "quantity"], ["70億", "quantity"]]);
  assert.deepEqual(numbersIn("2016年の版では第3章と12章、B00 と 3D を扱います。").map((n) => n.kind), ["date", "label", "label", "label", "label"]);
  assert.deepEqual(numbersIn("千尋は一方で十分に働き、八百万の神々に同一の礼をしました。"), [], "kanji words are not numbers");
  assert.deepEqual(numbersIn("三つの革命と二十万年の歴史、10年間の調査、16世紀、3月11日。").map((n) => [n.text, n.kind]), [["三", "quantity"], ["二十万", "quantity"], ["10", "quantity"], ["16", "date"], ["3", "date"], ["11", "date"]]);
  assert.deepEqual(numbersIn("全体は四部構成で、2018年9月に一部が出ました（bk8_01）。").map((n) => [n.text, n.kind]), [["四", "quantity"], ["2018", "date"], ["9", "date"], ["8", "label"], ["01", "label"]]);
  const rs = runWritingChecks([blk("book", "book/a", "n1", [NUMS3, "2016年に第3章が書かれました。", "5人と8人が10回会いました。そして4か国、7都市、9年、2倍の差が出ました。"])]);
  const wa2 = of(rs, "WA-2");
  assert.equal(wa2.counts["3"], 2);
  assert.equal(wa2.counts["4+"], 1);
  assert.equal(wa2.count, 3, "the date / label sentence is listed but not counted");
  assert.ok(wa2.items.some((i) => i.kind === "with_date_or_label"));
  assert.equal(of(runWritingChecks([blk("book", "book/a", "n0", ["数の無い文です。", "2016年に出ました。"])]), "WA-2").count, 0);
});

test("WS-7 WA-3: sentence-final passive attribution, certainty and source types apart; mid-sentence and active forms are not counted", () => {
  assert.deepEqual(hedgeOf(HEDGE_C), { kind: "certainty", phrase: "とされ" });
  assert.deepEqual(hedgeOf(HEDGE_S), { kind: "source", phrase: "と論じられ" });
  assert.deepEqual(hedgeOf("この差は大きいと考えられます（第2章）。"), { kind: "certainty", phrase: "と考えられ" });
  assert.equal(hedgeOf("とされる考え方を、順に説明します。"), null);
  assert.equal(hedgeOf("この仕組みは離村を抑えました。"), null);
  const wa3 = of(runWritingChecks([blk("book", "book/a", "h1", [HEDGE_C, HEDGE_S, "古くからそうだと言われています。"])]), "WA-3");
  assert.deepEqual(wa3.counts, { certainty: 1, source: 2 });
  assert.equal(of(runWritingChecks([blk("book", "book/a", "h0", ["この仕組みは離村を抑えました。"])]), "WA-3").count, 0);
});

test("WS-7 WA-4: plain endings split into own and copy (material ≥ 50%); noun endings, questions, fragments and headings apart", () => {
  assert.equal(endingKind(PLAIN_OWN), "plain");
  assert.equal(endingKind("認知革命。"), "noun");
  assert.equal(endingKind("なぜ農業は広がったのか。"), "question");
  assert.equal(endingKind("見出しのような行"), "fragment");
  assert.equal(endingKind("そう考えました（第1章）。"), "desu_masu");
  const wa4 = of(runWritingChecks([blk("book", "book/a", "w1", [PLAIN_OWN, PLAIN_COPY, "認知革命。", "なぜ農業は広がったのか。", "見出しのような行", "丁寧に書きました。"], "主張の見出し")], [MATERIAL]), "WA-4");
  assert.equal(wa4.count, 2);
  assert.equal(wa4.counts.own, 1);
  assert.equal(wa4.counts.copy, 1);
  assert.equal(wa4.counts.noun, 1);
  assert.equal(wa4.counts.question, 1);
  assert.equal(wa4.counts.fragment, 1);
  assert.equal(wa4.counts.heading, 1);
  assert.equal(wa4.items.find((i) => i.kind === "copy")!.sentence.text, PLAIN_COPY);
  assert.equal(of(runWritingChecks([blk("book", "book/a", "w0", ["すべて丁寧に書きました。", "問いはありません。"])]), "WA-4").count, 0);
});

test("WS-7 hints: WA-3 and WA-4 own only, only for the target blocks; nothing → the prompt section is empty", () => {
  const blocks = [blk("book", "book/a", "d1", [HEDGE_C, PLAIN_OWN, PLAIN_COPY, NUMS3, DUP_A]), blk("book", "book/b", "d2", [HEDGE_S, DUP_B])];
  const hints = writingHints(blocks, [MATERIAL], ["d1"]);
  assert.deepEqual(hints.map((h) => [h.check, h.block, h.sentences]), [["WA-3", "d1", [HEDGE_C]], ["WA-4", "d1", [PLAIN_OWN]]]);
  const sec = writingHintsSection(hints);
  assert.ok(sec.includes(WA_HINT_LEAD) && sec.includes(HEDGE_C) && sec.includes(PLAIN_OWN));
  assert.ok(!sec.includes(HEDGE_S) && !sec.includes(PLAIN_COPY) && !sec.includes(DUP_B), "other blocks, copies and WA-1 are never hints");
  assert.deepEqual(writingHints(blocks, [MATERIAL], []), []);
  assert.deepEqual(writingHints(blocks, [MATERIAL], ["zz"]), []);
  assert.equal(writingHintsSection([]), "");
});

// ------------------------------------------------------------------ public file: every WA fails
const tb = (id: string, paragraphs: string[], heading: string | null = null): TextBlock => ({ id, heading, paragraphs, spoiler: "none", based_on: ["ch01"], epistemic: "canon" });
const FAIL_PARAS = [DUP_A, HEDGE_C, HEDGE_S, PLAIN_OWN, NUMS3];

function failingPublic(): PublicWork {
  const { pw } = basePublic();
  pw.pages.synopsis = {
    intro: [tb("syn_intro", ["人物甲が組織を離れるまでの物語です。"])],
    chapters: [
      { id: "syn_c01", heading: "第一章", blocks: [tb("syn_c01_s01", FAIL_PARAS, "始まり")] },
      { id: "syn_c02", heading: "第二章", blocks: [tb("syn_c02_s01", [DUP_B, "丁寧に書きました。"], "続き")] },
    ],
  };
  pw.pages.overview = [...pw.pages.overview, tb("ov_ws7", [DUP_A, HEDGE_C])];
  return pw;
}
function passingPublic(): PublicWork {
  const pw = failingPublic();
  pw.pages.synopsis!.chapters = [{ id: "syn_c01", heading: "第一章", blocks: [tb("syn_c01_s01", ["人物甲は組織にとどまりました。", "やがて人物甲は組織を離れました。"], "始まり")] }];
  pw.pages.overview = pw.pages.overview.filter((b) => b.id !== "ov_ws7");
  return pw;
}

test("WS-7 record: all four WA fail on the planted public file; the record has counts, paths and hashes but no generated text", () => {
  const pw = failingPublic();
  assert.deepEqual(checkPublicWork(pw), []);
  const rec = writingRecordOfPublic(pw);
  assert.equal(rec.blocking, "record");
  for (const id of ["WA-1", "WA-2", "WA-3", "WA-4"] as const) assert.ok(rec.groups.synopsis![id].count > 0, `${id} fails`);
  assert.ok(rec.groups.interpretation, "the work-page essays are recorded apart");
  const json = JSON.stringify(rec);
  for (const s of FAIL_PARAS) assert.ok(!json.includes(s), "no generated text in the record");
  const ok = writingRecordOfPublic(passingPublic());
  for (const id of ["WA-1", "WA-2", "WA-3", "WA-4"] as const) assert.equal(ok.groups.synopsis![id].count, 0, `${id} passes`);
  assert.ok(waBlocksOfPublic(pw).every((b) => b.group !== "book"), "no book on a fiction work");
});

async function runCheck(pw: PublicWork, writingChecks: boolean) {
  const root = mkdtempSync(path.join(os.tmpdir(), "sfsh-ws7-s4-"));
  const dir = makeGenWork(root);
  mkdirSync(path.join(dir, "gen"), { recursive: true });
  writeFileSync(path.join(dir, "gen", "public.json"), JSON.stringify(pw, null, 2) + "\n");
  const calls: FakeCall[] = [];
  const none = (_r: ModelRequest) => undefined;
  const ctx = genContext(dir, fakePort("luna", none, calls), fakePort("haiku", none, calls));
  const res = await autoCheck(ctx, { writingChecks });
  const out = { res, report: read(dir, "check/report.json") as CheckReport, pub: readFileSync(path.join(dir, "gen", "public.json"), "utf8"), calls: calls.length };
  rmSync(root, { recursive: true, force: true });
  return out;
}

test("WS-7 S4: with every WA failing, the public file, metrics, warnings, advisory and notice equal the run without WA", async () => {
  for (const pw of [failingPublic(), passingPublic()]) {
    const on = await runCheck(pw, true);
    const off = await runCheck(pw, false);
    assert.ok(on.report.writing_checks, "recorded");
    assert.equal(off.report.writing_checks, undefined);
    const { writing_checks: _w, ...rest } = on.report;
    assert.deepEqual(rest, off.report, "report without the record is identical (blocking false, advisory, counts, notice)");
    assert.equal(on.pub, off.pub);
    assert.deepEqual(on.res, off.res, "outputs, metrics and warnings");
    assert.equal(on.calls, off.calls, "no model call added");
    assert.equal(on.report.blocking, false);
  }
  const a = await runCheck(failingPublic(), true);
  const b = await runCheck(passingPublic(), true);
  assert.deepEqual(Object.keys(a.res.metrics).sort(), Object.keys(b.res.metrics).sort());
  assert.equal(a.res.metrics.residual, 0);
  assert.equal(b.res.metrics.residual, 0);
});

// ------------------------------------------------------------------ book: ride-along on an existing revise call
async function runBook(findingsRound1: boolean, writingHintsOn: boolean) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sfsh-ws7-book-"));
  mkdirSync(path.join(dir, "gen"));
  const { pw } = basePublic();
  pw.work.kind = "nonfiction";
  const keep = { module: "B00", slug: "summary", label: "要旨", blocks: [tb("keep", ["保持する本文です。"])] };
  pw.book = {
    nodes: [{ id: "bc01", module: "B03", type: "Concept", label: "持ち分漁", summary: MATERIAL, stance: "author_claim", section: null, grade: "A", epistemic: "canon", source_refs: [] }],
    edges: [],
    pages: [keep, { module: "B03", slug: "concepts", label: "概念", blocks: [] }],
  };
  writeFileSync(path.join(dir, "gen/projection.json"), JSON.stringify(pw));
  writeFileSync(path.join(dir, "gen/book_pages.json"), JSON.stringify(pw.book.pages));
  const calls: FakeCall[] = [];
  let reviews = 0;
  const draft = { blocks: [
    { id: "d1", heading: "仕組み", paragraphs: [HEDGE_C, PLAIN_OWN, PLAIN_COPY], based_on: ["bc01"], stance: "author_claim" },
    { id: "d2", heading: "批判", paragraphs: [HEDGE_S], based_on: ["bc01"], stance: "author_claim" },
  ] };
  const luna = fakePort("luna", () => (++reviews === 1 && findingsRound1 ? { findings: [{ target_id: "d1", type: "unsupported", severity: "medium", evidence: "根拠を確かめる" }] } : { findings: [] }), calls);
  const haiku = fakePort("haiku", () => draft, calls);
  const res = await writeBookPages(genContext(dir, luna, haiku), { slugs: ["concepts"], writingHints: writingHintsOn });
  const out = { res, calls: calls.map((c) => `${c.port}:${c.req.task}`), revise: calls.filter((c) => c.req.task.startsWith("s3.book.revise")).map((c) => c.req.prompt), pages: read(dir, "gen/book_pages.json"), review: read(dir, "gen/reviews/book.json"), report: read(dir, "gen/book_write_report.json") };
  rmSync(dir, { recursive: true, force: true });
  return out;
}

test("WS-7 book: hints ride only on a revise the review already caused, only for its target block; calls, rounds and outputs unchanged", async () => {
  const on = await runBook(true, true);
  const off = await runBook(true, false);
  assert.deepEqual(on.calls, ["haiku:s3.book.concepts", "luna:s3.book.review.concepts", "haiku:s3.book.revise.concepts", "luna:s3.book.review.concepts"]);
  assert.deepEqual(on.calls, off.calls, "no call and no round added");
  assert.ok(on.revise[0]!.includes(WA_HINT_LEAD) && on.revise[0]!.includes(HEDGE_C) && on.revise[0]!.includes(`「${PLAIN_OWN}」`));
  const hintPart = on.revise[0]!.slice(on.revise[0]!.indexOf("# 機械検査の助言"));
  assert.ok(!hintPart.includes(HEDGE_S), "d2 is not revised by this call → no hint for it");
  assert.ok(!hintPart.includes(`「${PLAIN_COPY}」`), "copies are never hints");
  assert.ok(!off.revise[0]!.includes("機械検査の助言"));
  assert.equal(on.revise[0]!.replace(hintPart, "").trimEnd(), off.revise[0]!.trimEnd(), "the rest of the prompt is identical");
  assert.deepEqual(on.pages, off.pages);
  assert.deepEqual(on.report, off.report);
  assert.deepEqual(on.res.metrics, off.res.metrics);
  assert.deepEqual(on.res.warnings, off.res.warnings);
  const { writing_hints: hints, ...review } = on.review;
  assert.deepEqual(review, off.review, "rounds, status_counts and advisory unchanged");
  assert.deepEqual(hints.map((h: { check: string; block: string }) => `${h.check}:${h.block}`), ["WA-3:d1", "WA-4:d1"]);
  // no findings → no revise call → no hint (WA never starts a round)
  const quiet = await runBook(false, true);
  assert.deepEqual(quiet.calls, ["haiku:s3.book.concepts", "luna:s3.book.review.concepts"]);
  assert.deepEqual(quiet.review.writing_hints, []);
});

// ------------------------------------------------------------------ synopsis: ride-along on an existing revise call
async function runSyn(writingHintsOn: boolean) {
  const root = mkdtempSync(path.join(os.tmpdir(), "sfsh-ws7-syn-"));
  const dir = makeGenWork(root);
  const calls: FakeCall[] = [];
  const sec = (o: Record<string, unknown>) => ({ heading: null, spoiler: "none", epistemic: "canon", ...o });
  const haiku = fakePort("haiku", (req: ModelRequest) => {
    if (req.task === "s3.synopsis.plan") return { intro: { paragraphs: ["人物甲が組織を離れるまでの物語です。"], based_on: ["ch01"] }, chapters: [{ heading: "発覚", phase_ids: ["ph1"], event_ids: ["ev01"], claim_ids: [], introduces: [], gist: "発覚", target_chars: 900 }] };
    if (req.task === "s3.synopsis.chapter") return { sections: [sec({ heading: "発覚", paragraphs: ["人物甲は帳簿を調べました。", "人物乙は黙っていました。", "二人は港で会いました。", HEDGE_C, PLAIN_OWN], based_on: ["ev01"] }), sec({ heading: "沈黙", paragraphs: [HEDGE_S], based_on: ["ev01"] })] };
    if (req.task === "s3.synopsis.revise") return { responses: [], updated: [], removed_ids: [] };
    return undefined;
  }, calls);
  let n = 0;
  const luna = fakePort("luna", (req: ModelRequest) => {
    if (req.task !== "s3.synopsis.review") return undefined;
    n++;
    return req.prompt.includes("syn_c01_s01") && !/今回は第2回/.test(req.prompt) ? { findings: [{ target_id: "syn_c01_s01", type: "style", severity: "low", evidence: "語の重なり" }] } : { findings: [] };
  }, calls);
  const ctx = genContext(dir, luna, haiku);
  await projectPublic(ctx);
  const res = await writeSynopsis(ctx, { writingHints: writingHintsOn });
  const out = { res, calls: calls.map((c) => `${c.port}:${c.req.task}`), revise: calls.filter((c) => c.req.task === "s3.synopsis.revise").map((c) => c.req.prompt), page: read(dir, "gen/pages/synopsis.json"), review: read(dir, "gen/reviews/synopsis.json"), reviews: n };
  rmSync(root, { recursive: true, force: true });
  return out;
}

test("WS-7 synopsis: hints ride only on the existing revise call for its target unit; calls, rounds, status and outputs unchanged", async () => {
  const on = await runSyn(true);
  const off = await runSyn(false);
  assert.deepEqual(on.calls, off.calls, "no call and no round added");
  assert.equal(on.revise.length, 1);
  assert.ok(on.revise[0]!.includes(WA_HINT_LEAD) && on.revise[0]!.includes(`「${HEDGE_C}」`) && on.revise[0]!.includes(`「${PLAIN_OWN}」`));
  assert.ok(!on.revise[0]!.includes(`「${HEDGE_S}」`), "syn_c01_s02 has no finding → no hint");
  assert.ok(!off.revise[0]!.includes("機械検査の助言"));
  const { writing_hints: hints, ...review } = on.review;
  assert.deepEqual(review, off.review, "rounds, counts, status, unresolved and advisory unchanged");
  assert.deepEqual(hints.map((h: { check: string; block: string }) => `${h.check}:${h.block}`), ["WA-3:syn_c01_s01", "WA-4:syn_c01_s01"]);
  assert.deepEqual({ ...on.page, generated_at: 0 }, { ...off.page, generated_at: 0 });
  assert.deepEqual(on.res.metrics, off.res.metrics);
  assert.deepEqual(on.res.warnings, off.res.warnings);
});
