/**
 * WS-5: writing_skills fragments wired into the SFSH writing / review prompts.
 * The fragment text is never copied here: every check reads the fragment from its canonical file and looks for it
 * (or for its absence) in the composed prompts.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { writeBookPages, bookPagePrompts } from "../src/gen/book.ts";
import { projectPublic } from "../src/gen/project.ts";
import { writeSynopsis } from "../src/gen/synopsis.ts";
import { genContext, makeGenWork } from "../src/gen/testFixtures.ts";
import {
  FRAGMENT_NAMES,
  WRITING_SKILLS_ENV,
  clearWritingFragmentCache,
  composeWritingPrompt,
  loadWritingFragment,
  locateFragments,
  stripFragmentTags,
} from "../src/gen/writingFragments.ts";
import { buildCallLogLine } from "../src/model/callLog.ts";
import type { ModelRequest } from "../src/model/types.ts";
import { strictSchemaViolations } from "../src/model/validate.ts";
import { FINDINGS_SCHEMA, STYLE_FINDINGS_SCHEMA, advisoryFrom, copiedPhraseTargets, runReviewLoop, type RawFinding } from "../src/nkg/review.ts";
import { fakePort, type FakeCall } from "../src/nkg/testFixtures.ts";
import { REPO_ROOT, paths } from "../src/paths.ts";
import type { PublicWork } from "../../site/src/public-types.ts";
import { basePublic } from "./fixtures/m3/planted.ts";

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const frag = (n: (typeof FRAGMENT_NAMES)[number]) => loadWritingFragment(n);
const VALUES_HEAD = "## 固有の値";

// ------------------------------------------------------------------ A. loading
test("WS-5 fragments: canonical folder from harness/config/writing_skills.json (not .claude/skills)", () => {
  const cfg = JSON.parse(fs.readFileSync(paths.writingSkillsConfig, "utf8")) as { fragments_dir: string };
  const loc = locateFragments({ env: {} });
  assert.equal(loc.dir, path.resolve(REPO_ROOT, cfg.fragments_dir));
  assert.equal(loc.dir.includes(".claude"), false);
  assert.equal(path.basename(loc.dir), "fragments");
  assert.equal(path.basename(path.dirname(loc.dir)), "writing_skills");
});

test("WS-5 fragments: tags are stripped (like re.sub(r' ?<!--.*?-->', '', text)), hash and version recorded", () => {
  clearWritingFragmentCache();
  for (const n of FRAGMENT_NAMES) {
    const f = frag(n);
    const raw = fs.readFileSync(f.file, "utf8");
    assert.ok(raw.includes("<!--"), `${n}: the canonical file carries line tags`);
    assert.equal(f.text.includes("<!--"), false, `${n}: tags removed`);
    assert.equal(f.text.includes("-->"), false);
    assert.equal(f.text, raw.replace(/\r\n/g, "\n").replace(/ ?<!--.*?-->/g, "").trim());
    assert.ok(f.text.startsWith("## "), `${n}: heading first`);
    assert.equal(f.sha12, createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 12));
    const version = JSON.parse(fs.readFileSync(path.join(path.dirname(f.file), "..", "VERSION.json"), "utf8")).version;
    assert.equal(f.version, version);
  }
  assert.equal(stripFragmentTags("a <!-- 条: x -->\nb <!-- 条なし: y -->"), "a\nb");
});

test("WS-5 fragments: SFSH_WRITING_SKILLS_DIR (the writing_skills folder) overrides the config; cache can be cleared", () => {
  const ws = tmp("sfsh-ws5-env-");
  try {
    fs.mkdirSync(path.join(ws, "fragments"));
    fs.writeFileSync(path.join(ws, "fragments", "review.ja.md"), "## 試験の観点\n\n- 一行目を見る。 <!-- 条: core-plan -->\n");
    fs.writeFileSync(path.join(ws, "VERSION.json"), JSON.stringify({ version: "9.9.9" }));
    const env = { [WRITING_SKILLS_ENV]: ws };
    clearWritingFragmentCache();
    const f = loadWritingFragment("review.ja.md", { env });
    assert.equal(f.file, path.join(ws, "fragments", "review.ja.md"));
    assert.equal(f.text, "## 試験の観点\n\n- 一行目を見る。");
    assert.equal(f.version, "9.9.9");
    assert.equal(loadWritingFragment("review.ja.md", { env }), f, "cached in the process");
    fs.writeFileSync(path.join(ws, "fragments", "review.ja.md"), "## 変えた観点\n");
    assert.equal(loadWritingFragment("review.ja.md", { env }).text, "## 試験の観点\n\n- 一行目を見る。", "still cached");
    clearWritingFragmentCache();
    assert.equal(loadWritingFragment("review.ja.md", { env }).text, "## 変えた観点");
  } finally {
    clearWritingFragmentCache();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("WS-5 fragments: a missing fragment / config throws with the searched path (never silently omitted)", () => {
  const ws = tmp("sfsh-ws5-missing-");
  try {
    clearWritingFragmentCache();
    const expected = path.join(ws, "fragments", "write.story.ja.md");
    assert.throws(() => loadWritingFragment("write.story.ja.md", { env: { [WRITING_SKILLS_ENV]: ws } }), (e: Error) => e.message.includes(expected) && e.message.includes(WRITING_SKILLS_ENV));
    const cfg = path.join(ws, "nope.json");
    assert.throws(() => loadWritingFragment("write.story.ja.md", { env: {}, configFile: cfg }), (e: Error) => e.message.includes(cfg));
    fs.writeFileSync(cfg, JSON.stringify({ fragments_dir: "no/such/dir" }));
    assert.throws(() => loadWritingFragment("write.story.ja.md", { env: {}, configFile: cfg, root: ws }), (e: Error) => e.message.includes(path.join(ws, "no", "such", "dir", "write.story.ja.md")));
  } finally {
    clearWritingFragmentCache();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ composition order
const orderOf = (prompt: string, rulesMark: string, fragmentText: string | null, taskMark: string) => {
  const r = prompt.indexOf(rulesMark), f = fragmentText ? prompt.indexOf(fragmentText) : -1, v = prompt.indexOf(VALUES_HEAD), t = prompt.indexOf(taskMark);
  assert.ok(r >= 0 && v >= 0 && t >= 0, "rules, values and task present");
  if (fragmentText) {
    assert.ok(f >= 0, "fragment present");
    assert.ok(r < f && f < v && v < t, `order ① < ② < ③ < task (got ${r}, ${f}, ${v}, ${t})`);
  } else assert.ok(r < v && v < t);
};

test("WS-5 compose: ① rules → ② fragment → ③ values → task, whatever the inputs", () => {
  const f = frag("write.textbook.ja.md");
  const p = composeWritingPrompt("# 規則X", f, { sentenceEnding: "です・ます を基調とする", language: "日本語", kind: "物語以外", lengthTarget: "1000 字" }, "# 課題Y");
  orderOf(p, "# 規則X", f.text, "# 課題Y");
  assert.match(p, /- 文末: です・ます を基調とする/);
  assert.match(p, /- 出力言語: 日本語/);
  assert.match(p, /- 種別: 物語以外/);
  assert.match(p, /- 字数の目安: 1000 字（目安であり、停止条件ではない）/);
  // unset value slots are not passed (no invented values)
  for (const unset of ["読み手の水準", "核の数の上限", "強調の量の上限", "用語の説明", "格下げできない"]) assert.equal(p.slice(p.indexOf(VALUES_HEAD)).split("\n# 課題Y")[0]!.includes(unset), false, unset);
  const none = composeWritingPrompt("# 規則X", null, { sentenceEnding: "a", language: "日本語" }, "# 課題Y");
  orderOf(none, "# 規則X", null, "# 課題Y");
});

// ------------------------------------------------------------------ B. book
function bookWork(kind: "nonfiction" | "fiction" | "mixed"): PublicWork {
  const { pw } = basePublic();
  pw.work.kind = kind;
  pw.book = {
    nodes: [
      { id: "bc01", module: "B01", type: "Thesis", label: "中心の主張", summary: "試験用の主張の要約です。", stance: "author_claim", section: null, grade: "A", epistemic: "canon", source_refs: [] },
      { id: "bc02", module: "B03", type: "Concept", label: "概念", summary: "試験用の概念の要約です。", stance: "author_claim", section: null, grade: "A", epistemic: "canon", source_refs: [] },
    ],
    edges: [],
    pages: [{ module: "B01", slug: "arguments", label: "主張と論証", blocks: [] }, { module: "B03", slug: "concepts", label: "概念マップ", blocks: [] }],
  } as unknown as PublicWork["book"];
  return pw;
}
const menuOf = (pw: PublicWork) => [{ module: "B00", slug: "summary", label: "要旨（全編）" }, ...pw.book!.pages.map((p) => ({ module: p.module, slug: p.slug, label: p.label }))];

test("WS-5 book: no instruction to write 「著者は〜と論じる」 attribution (any mode); stance carries the division; critic kept", () => {
  for (const kind of ["nonfiction", "mixed", "fiction"] as const) {
    const pw = bookWork(kind);
    const pr = bookPagePrompts(pw, menuOf(pw)[1]!, menuOf(pw), pw.book!.nodes, []);
    for (const p of [pr.write, pr.revise([], []), pr.review([])]) {
      assert.doesNotMatch(p, /帰属を書く/, kind);
      assert.doesNotMatch(p, /著者の主張には/, kind);
    }
    assert.match(pr.write, /区分は stance（節のラベル）で示す/);
    assert.match(pr.write, /そのものを主語にして書き/);
    assert.match(pr.write, /批判の出どころ（誰の批判か）は明確に保つ/);
    assert.match(pr.write, /本の主張を根拠に客観的事実を断定しない/);
  }
});

test("WS-5 book: textbook fragment in nonfiction / mixed write + revise, review fragment in their review; none in the fiction mode", () => {
  const textbook = frag("write.textbook.ja.md").text, review = frag("review.ja.md").text, story = frag("write.story.ja.md").text;
  for (const kind of ["nonfiction", "mixed"] as const) {
    const pw = bookWork(kind);
    const menu = menuOf(pw);
    const pr = bookPagePrompts(pw, menu[2]!, menu, pw.book!.nodes, []);
    orderOf(pr.write, "# 事実の扱い・権利・領域の規則", textbook, "# 課題");
    orderOf(pr.revise([], []), "# 事実の扱い・権利・領域の規則", textbook, "# 課題");
    orderOf(pr.review([]), "# 査読の規則", review, "# 課題");
    assert.equal(pr.review([]).includes(textbook), false, "the write fragment is not shown to the reviewer");
    assert.match(pr.review([]), /- 種別: 物語以外/);
    for (const p of [pr.write, pr.review([])]) assert.equal(p.includes(story), false);
    assert.deepEqual(pr.writeStamp?.fragments, [`write.textbook.ja.md@${frag("write.textbook.ja.md").sha12}`]);
    // SFSH page layout (core-plan applied to separately written pages)
    assert.match(pr.write, /このページで詳しく書くのは、素材の「このページで詳しく書く要素」（対象モジュールB03「概念マップ」）の議論だけ/);
    const summary = bookPagePrompts(pw, menu[0]!, menu, pw.book!.nodes, []);
    assert.match(summary.write, /要旨（B00）。全体の見取り図として、各論点は、何が主張され、全体の議論のどこに位置するかが分かる要点にとどめる/);
    assert.match(pr.write, /書誌や著者の紹介を本文の流れに書かない/);
    assert.doesNotMatch(pr.write, /論点順と明記/);
    // REQUIREMENTS「章番号が不明なら論点順と表示する」is kept, as one sentence placed after the body flow
    assert.match(pr.write, /最後の節の最後の段落の末尾に「ここでの並びは本の章の順ではなく、論点の順です。」の趣旨の 1 文だけを置く/);
  }
  const pw = bookWork("fiction");
  const pr = bookPagePrompts(pw, menuOf(pw)[1]!, menuOf(pw), pw.book!.nodes, []);
  for (const p of [pr.write, pr.revise([], []), pr.review([])]) for (const f of [textbook, review, story]) assert.equal(p.includes(f), false, "fiction mode: no fragment");
  assert.equal(pr.writeStamp, undefined);
  assert.match(pr.write, /作品の出来事・人物・設定・論点そのものを主語にして書き/);
});

test("WS-5 book: module pages get the material in 2 parts (own = detailed here, related = 1-sentence reference); B00 keeps all", async () => {
  const dir = tmp("sfsh-ws5-split-");
  try {
    fs.mkdirSync(path.join(dir, "gen"));
    for (const kind of ["nonfiction", "fiction"] as const) {
      const pw = bookWork(kind);
      pw.book!.nodes.push({ id: "bc03", module: "B07", type: "Criticism", label: "つながらない批判", summary: "どこにもつながらない要素です。", stance: "author_claim", section: null, grade: "A", epistemic: "canon", source_refs: [] } as never);
      pw.book!.edges = [{ from: "bc02", to: "bc01", relation: "支える", grade: "A" }] as never;
      fs.writeFileSync(path.join(dir, "gen/projection.json"), JSON.stringify(pw));
      const calls: FakeCall[] = [];
      const luna = fakePort("luna", () => ({ findings: [] }), calls);
      const haiku = fakePort("haiku", () => ({ blocks: [{ id: "d1", heading: "見出し", paragraphs: ["本文。"], based_on: ["bc01"], stance: "author_claim" }] }), calls);
      await writeBookPages(genContext(dir, luna, haiku));
      const prompt = (task: string) => calls.find((c) => c.req.task === task)!.req.prompt;
      const concepts = prompt("s3.book.concepts");
      const ownAt = concepts.indexOf("# このページで詳しく書く要素（対象モジュールB03「概念マップ」"), refAt = concepts.indexOf("# つながりの参照（他のページが詳しく書く要素。このページでは 1 文で触れるだけにする。based_on には使ってよい）");
      assert.ok(ownAt >= 0 && refAt > ownAt, kind);
      const ownPart = concepts.slice(ownAt, refAt), refPart = concepts.slice(refAt, concepts.indexOf("# 論証・概念のリンク"));
      assert.ok(ownPart.includes('"id":"bc02"') && !ownPart.includes('"id":"bc01"'), "own = this module's nodes");
      assert.ok(refPart.includes("## 「主張と論証」（B01）が詳しく書く要素") && refPart.includes('"id":"bc01"') && !refPart.includes('"id":"bc02"'), "related (other module, linked by an edge)");
      assert.equal(concepts.includes('"id":"bc03"'), false, "unlinked nodes of other modules are not material");
      // a related node is still valid basis (materialIds unchanged): the concepts page block citing bc01 is kept
      const pages = JSON.parse(fs.readFileSync(path.join(dir, "gen/book_pages.json"), "utf8"));
      assert.deepEqual(pages.find((x: { slug: string }) => x.slug === "concepts").blocks[0].based_on, ["bc01"]);
      const summary = prompt("s3.book.summary");
      assert.equal(summary.includes("# つながりの参照"), false);
      assert.ok(summary.includes("# 要旨の素材（全ページの要素") && ['"bc01"', '"bc02"', '"bc03"'].every((x) => summary.includes(`"id":${x}`)), "B00: all nodes");
      if (kind === "nonfiction") {
        assert.match(concepts, /「つながりの参照」の要素は、他のページが詳しく書く。このページでは、このページの議論との関係を示す 1 文で触れるだけにし、その主張・対照・批判の中身を説明し直さない/);
        assert.match(summary, /論証の細部、概念の詳しい説明、批判・反論の中身は各ページに任せ/);
        assert.match(summary, /- 「主張と論証」（B01）: 中心の主張\n {2}- 「概念マップ」（B03）: 概念\n/);
      } else assert.equal(concepts.includes(frag("write.textbook.ja.md").text), false, "fiction: split material, still no fragment");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("WS-5 book: style findings go through revise but never drop a block; recorded as advisory, not disputed", async () => {
  const dir = tmp("sfsh-ws5-book-");
  try {
    fs.mkdirSync(path.join(dir, "gen"));
    const pw = bookWork("nonfiction");
    fs.writeFileSync(path.join(dir, "gen/projection.json"), JSON.stringify(pw));
    const calls: FakeCall[] = [];
    const block = { id: "draft1", heading: "主張は何を変えるのか", paragraphs: ["主張の本文です。"], based_on: ["bc02"], stance: "author_claim" };
    const luna = fakePort("luna", (r: ModelRequest) => (r.task === "s3.book.review.concepts" ? { findings: [{ target_id: "draft1", type: "style", severity: "low", evidence: "見出しを問いの形にする提案" }] } : { findings: [] }), calls);
    const haiku = fakePort("haiku", () => ({ blocks: [block] }), calls);
    await writeBookPages(genContext(dir, luna, haiku), { slugs: undefined });
    assert.equal(calls.filter((c) => c.req.task === "s3.book.revise.concepts").length, 2, "style findings go through the revise round trip");
    const pages = JSON.parse(fs.readFileSync(path.join(dir, "gen/book_pages.json"), "utf8"));
    assert.equal(pages.find((p: { slug: string }) => p.slug === "concepts").blocks.length, 1, "kept (style never deletes)");
    const rev = JSON.parse(fs.readFileSync(path.join(dir, "gen/reviews/book.json"), "utf8"));
    assert.deepEqual(rev.status_counts, { disputed: 0 });
    assert.equal(rev.advisory.length, 1);
    assert.equal(rev.advisory[0].type, "style");
    assert.equal(rev.advisory[0].page, "concepts");
    for (const c of calls.filter((c) => c.port === "luna")) assert.equal(c.req.schema, STYLE_FINDINGS_SCHEMA);
    const reviewCall = calls.find((c) => c.port === "luna")!;
    assert.deepEqual(reviewCall.req.writing?.fragments, [`review.ja.md@${frag("review.ja.md").sha12}`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ C. synopsis
function synopsisPorts(calls: FakeCall[], styleTarget = "syn_c01_s01") {
  const sec = (o: Record<string, unknown>) => ({ heading: "見出し", spoiler: "none", epistemic: "canon", ...o });
  const haiku = fakePort(
    "haiku",
    (req: ModelRequest) => {
      if (req.task === "s3.synopsis.plan")
        return {
          intro: { paragraphs: ["人物甲が組織の中で居場所を守ろうとし、やがて離れるまでの物語です。"], based_on: ["ch01"] },
          chapters: [
            { heading: "発覚", phase_ids: ["ph1"], event_ids: ["ev01"], claim_ids: [], introduces: ["人物甲"], gist: "発覚。転換点: ev01", target_chars: 900 },
            { heading: "決別", phase_ids: ["ph3"], event_ids: ["ev02", "ev03"], claim_ids: [], introduces: [], gist: "対立から離脱", target_chars: 900 },
          ],
        };
      if (req.task === "s3.synopsis.chapter") return { sections: [sec({ paragraphs: ["人物甲は組織にいます。"], based_on: ["ch01", "ev01"] })] };
      if (req.task === "s3.synopsis.revise") {
        const ids = [...req.prompt.matchAll(/- (r\d+f\d+) \[style\]/g)].map((m) => m[1]!);
        return { responses: ids.map((finding_id) => ({ finding_id, action: "declined", reason: "素材の範囲ではこれ以上縮められない" })), updated: [], removed_ids: [] };
      }
      if (req.task === "s3.synopsis.rewrite") return { units: [] };
      if (req.task === "s3.synopsis.style") return { units: [] };
      return undefined;
    },
    calls,
  );
  const luna = fakePort(
    "luna",
    (req: ModelRequest) => {
      if (req.task !== "s3.synopsis.review") return undefined;
      if (!req.prompt.includes(`## ${styleTarget}`)) return { findings: [] };
      return { findings: [{ target_id: styleTarget, type: "style", severity: "low", evidence: "前の章と同じ詳しさで語り直している" } satisfies RawFinding] };
    },
    calls,
  );
  return { haiku, luna };
}

test("WS-5 synopsis: plan / chapter / revise carry the story fragment, the review carries the review fragment (① < ② < ③ < task)", async () => {
  const root = tmp("sfsh-ws5-syn-");
  try {
    const dir = makeGenWork(root);
    const calls: FakeCall[] = [];
    const { haiku, luna } = synopsisPorts(calls);
    const ctx = genContext(dir, luna, haiku);
    await projectPublic(ctx);
    await writeSynopsis(ctx);
    const story = frag("write.story.ja.md"), review = frag("review.ja.md"), textbook = frag("write.textbook.ja.md");
    const byTask = (t: string) => calls.filter((c) => c.req.task === t);
    for (const t of ["s3.synopsis.plan", "s3.synopsis.chapter", "s3.synopsis.revise"]) {
      assert.ok(byTask(t).length, t);
      for (const c of byTask(t)) {
        orderOf(c.req.prompt, "# あらすじの事実・権利の規則", story.text, "# 課題");
        assert.equal(c.req.prompt.includes(review.text), false);
        assert.equal(c.req.prompt.includes(textbook.text), false);
        assert.deepEqual(c.req.writing?.fragments, [`write.story.ja.md@${story.sha12}`]);
        assert.match(c.req.prompt, /台詞・せりふを一切引用しない/, "rights line kept in ①");
      }
    }
    for (const c of byTask("s3.synopsis.review")) {
      orderOf(c.req.prompt, "# レビュー規則（あらすじ", review.text, "# 課題");
      assert.equal(c.req.prompt.includes(story.text), false);
      assert.match(c.req.prompt, /- 種別: 物語/);
      assert.deepEqual(c.req.writing?.fragments, [`review.ja.md@${review.sha12}`]);
      assert.equal(c.req.schema, STYLE_FINDINGS_SCHEMA);
    }
    const chapter = byTask("s3.synopsis.chapter")[0]!.req.prompt;
    assert.doesNotMatch(chapter, /すべて織り込む/);
    assert.doesNotMatch(chapter, /出来事ごとに、素材にある範囲で/);
    assert.match(chapter, /転換点/);
    assert.match(chapter, /因果のつながりが分かる程度に縮めて書く/);
    assert.match(chapter, /語り直さない/);
    assert.match(chapter, /- 字数の目安: この章は全角 約900字/);
    assert.match(byTask("s3.synopsis.plan")[0]!.req.prompt, /「転換点: 出来事の名前」の形で gist に明記する/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("WS-5 synopsis: an unresolved (declined) style finding is not disputed, not deleted, and goes to advisory", async () => {
  const root = tmp("sfsh-ws5-syn2-");
  try {
    const dir = makeGenWork(root);
    const calls: FakeCall[] = [];
    const { haiku, luna } = synopsisPorts(calls);
    const ctx = genContext(dir, luna, haiku);
    await projectPublic(ctx);
    const res = await writeSynopsis(ctx);
    assert.equal(calls.filter((c) => c.req.task === "s3.synopsis.revise").length, 2, "style goes through the revise round trip (2 rounds)");
    const page = JSON.parse(fs.readFileSync(path.join(dir, "gen/pages/synopsis.json"), "utf8"));
    const b = page.blocks.find((x: { id: string }) => x.id === "syn_c01_s01");
    assert.ok(b, "kept");
    assert.notEqual(b.review, "disputed");
    const rev = JSON.parse(fs.readFileSync(path.join(dir, "gen/reviews/synopsis.json"), "utf8"));
    assert.equal(rev.status_counts.disputed, 0);
    assert.deepEqual(rev.deleted, []);
    assert.deepEqual(rev.unresolved, []);
    assert.ok(rev.advisory.some((a: { target_id: string; type: string }) => a.target_id === "syn_c01_s01" && a.type === "style"));
    assert.equal(res.metrics.synopsis_disputed, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ D. review loop
test("WS-5 review loop: style never decides the status; other declined types still do", async () => {
  const run = (type: RawFinding["type"]) =>
    runReviewLoop<string[]>({
      initial: ["a", "b"],
      maxRounds: 2,
      ids: (s) => s,
      review: async () => [{ target_id: "a", type, severity: "low", evidence: "e" }],
      revise: async (s, fs_) => ({ state: s, responses: fs_.map((f) => ({ finding_id: f.finding_id, action: "declined" as const, reason: "r" })) }),
    });
  const style = await run("style");
  assert.equal(style.status.a, "agreed");
  assert.deepEqual(style.unresolved, []);
  assert.equal(style.advisoryOnly?.length, 1);
  assert.deepEqual(copiedPhraseTargets(style.unresolved), []);
  assert.equal(advisoryFrom(style.advisoryOnly)[0]?.type, "style");
  assert.equal(style.counts.findings, 2, "still counted as findings");
  const other = await run("overreach");
  assert.equal(other.status.a, "disputed");
  assert.deepEqual(other.advisoryOnly, []);
  const copied = await run("copied_phrase");
  assert.deepEqual(copiedPhraseTargets(copied.unresolved), ["a"]);
});

test("WS-5 schemas: style only in the book / synopsis schema (strict); the shared FINDINGS_SCHEMA is unchanged", () => {
  assert.deepEqual(strictSchemaViolations(STYLE_FINDINGS_SCHEMA), []);
  const en = (s: typeof FINDINGS_SCHEMA | typeof STYLE_FINDINGS_SCHEMA) => [...s.properties.findings.items.properties.type.enum] as string[];
  assert.equal(en(FINDINGS_SCHEMA).includes("style"), false);
  assert.deepEqual(en(STYLE_FINDINGS_SCHEMA), [...en(FINDINGS_SCHEMA), "style"]);
});

test("WS-5 call log: the writing stamp (version + name@sha12) is logged, never the prompt body", () => {
  const f = frag("review.ja.md");
  const line = buildCallLogLine({ at: new Date(), task: "t", port: "luna", requestedModelId: "m", prompt: f.text, schema: {}, durationMs: 1, writing: { version: f.version, fragments: [`${f.name}@${f.sha12}`] } });
  assert.deepEqual(line.writing, { version: f.version, fragments: [`review.ja.md@${f.sha12}`] });
  assert.equal(JSON.stringify(line).includes(f.text.slice(0, 30)), false);
  assert.equal(buildCallLogLine({ at: new Date(), task: "t", port: "luna", requestedModelId: "m", prompt: "p", schema: {}, durationMs: 1 }).writing, null);
});
