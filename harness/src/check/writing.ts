import { maskMath } from '../../../site/src/math-spans.ts';
/**
 * WS-7 writing checks WA-1..WA-4 (record only; never blocking). Pure functions, no model calls.
 *
 * Contract: contract-review-gate G-1 (style never stops publication), WS7_STATE CP-0 の 1・2 (definitions shared
 * with SFMH `harness/write/writing_checks.py`, version ws7/1). The result never decides publication, status,
 * confidence, deletion or review rounds: S4 writes it to check/report.json `writing_checks` (a record section
 * outside `advisory` / `advisory_counts` / the notice / the metrics), and the book / synopsis revise calls get the
 * ride-along hints (WA-3, WA-4 own) only when a revise call already happens, only for the blocks that call already
 * revises.
 *
 * Scope (読者に見える本文):
 *   book           — book pages of a nonfiction / mixed work (pw.book.pages[].blocks; chapter = page slug)
 *   synopsis       — the story synopsis (pages.synopsis; chapter = intro / syn_cNN)
 *   interpretation — recorded apart: work-page essays (overview, themes, context, interpretations: TextBlocks and
 *                    the items' `analysis`) and the book pages of a fiction work (extra analysis pages)
 * Headings are not sentences (counted as `heading` in WA-4 only).
 *
 * WA-1  near-duplicate sentences: a sentence (ending in 。！？, ≥ 8 character 5-grams, whitespace removed) whose
 *       5-gram set g has |g∩h|/|g| ≥ 0.5 with one sentence h of another chapter of the same group. Each sentence
 *       counted once (both directions). `counts.ws5_pairs` reproduces ws5_runs/before_after/scripts/count.py
 *       `n_near_dup` (paragraphs only, sentences ≥ 2 chars, |g| ≥ 5, per page pair i<j the later page's sentences).
 * WA-2  numbers per sentence (SFSH has no number references): Arabic numerals (NFKC; 1,000 / 0.5 / 7万 = one) and
 *       kanji numerals followed by a counter. Classified as `date` (years: 4 digits, or 3 digits after 紀元前・紀元・
 *       西暦, + 年 not 年間/年前/年後/年分,
 *       年代, 世紀, Arabic months ≤ 12 and their days), `label` (第N, Arabic N章・部・巻・話・節・編・版・号・番目, digits
 *       joined to Latin letters or "_") and
 *       `quantity`. Sentences with 2 / 3 / 4+ quantity numbers are counted; all numbers are listed. No upper limit
 *       (G2 の 8). Record only.
 * WA-3  sentence-final passive attribution: certainty type (とされ／と評価され／とみられ・と見られ／と考えられ) and
 *       source type (と報告され／と論じられ／と指摘され／と言われ・といわれ). SFSH fixes no certainty-level
 *       phrase among these (PROSE_SPEC's HEDGE_PATTERNS is a per-page cap on mechanical hedges, not a level word),
 *       so LEVEL_PHRASES is empty.
 * WA-4  endings that are not です・ます: `plain` sentences split into `copy` (5-gram overlap ≥ 0.5 with one
 *       material text — BKG node label / summary, fact-layer element text, canon claim text) and `own`. Noun endings,
 *       questions, sentences without 。！？ and headings are counted apart and are not mixed style.
 */
import { createHash } from "node:crypto";
import type { PublicWork, TextBlock } from "../../../site/src/public-types.ts";

export const WA_VERSION = "ws7/1";
export const WA_IDS = ["WA-1", "WA-2", "WA-3", "WA-4"] as const;
export type WaId = (typeof WA_IDS)[number];
export type WaGroup = "book" | "synopsis" | "interpretation";
export const WA_GROUPS: readonly WaGroup[] = ["book", "synopsis", "interpretation"];

export const NEAR_RATIO = 0.5;
export const MIN_GRAMS = 8;
export const GRAM_N = 5;

export const HEDGE_CERTAINTY = ["とされ", "と評価され", "とみられ", "と見られ", "と考えられ"] as const;
export const HEDGE_SOURCE = ["と報告され", "と論じられ", "と指摘され", "と言われ", "といわれ"] as const;
/** Certainty-level phrases fixed by the harness (not counted by WA-3). None in SFSH (see the header). */
export const LEVEL_PHRASES: readonly string[] = [];

/** The ride-along wording (WS-7 発注: 事実・固有名・数字・留保は変えず、文末の言い方だけを直す). */
export const WA_HINT_LEAD = "直せるなら直す。事実・固有名・数字・留保は変えず、文末の言い方だけを直す。";

// ------------------------------------------------------------------ input
export interface WaBlock {
  group: WaGroup;
  /** WA-1 compares sentences of different chapters (book: page slug; synopsis: intro / syn_cNN; essays: page). */
  chapter: string;
  /** Block id (hint target) */
  block: string;
  /** Path in the public file (records) */
  path: string;
  heading: string | null;
  paragraphs: string[];
}

export interface WaSentence {
  group: WaGroup;
  chapter: string;
  block: string;
  path: string;
  text: string;
}

const FULL = /[。！？]$/;
const SPLIT = /(?<=[。！？])|\n/;

/** Sentences: split after 。！？ and at line breaks, trimmed, empty pieces dropped (SFMH split_sentences). */
export function splitWaSentences(text: string): string[] {
  return maskMath(text ?? "").split(SPLIT).map((s) => (s ?? "").trim()).filter(Boolean);
}

export function sentencesOf(blocks: WaBlock[]): WaSentence[] {
  const out: WaSentence[] = [];
  for (const b of blocks) for (const p of b.paragraphs) for (const s of splitWaSentences(p)) out.push({ group: b.group, chapter: b.chapter, block: b.block, path: b.path, text: s });
  return out;
}

const cps = (s: string): string[] => Array.from(s);

/** Character n-grams (code points) with whitespace removed (count.py `ngrams` / SFMH `grams`). */
export function grams(text: string, n = GRAM_N): Set<string> {
  const c = cps((text ?? "").replace(/\s/g, ""));
  const g = new Set<string>();
  for (let i = 0; i + n <= c.length; i++) g.add(c.slice(i, i + n).join(""));
  return g;
}

export function overlap(g: Set<string>, h: Set<string>): number {
  if (!g.size) return 0;
  let n = 0;
  for (const x of g) if (h.has(x)) n++;
  return n / g.size;
}

// ------------------------------------------------------------------ public file → blocks / material
const pushTextBlocks = (out: WaBlock[], group: WaGroup, chapter: string, base: string, list: TextBlock[] | undefined) => {
  (list ?? []).forEach((b, i) => {
    if (b && Array.isArray(b.paragraphs)) out.push({ group, chapter, block: b.id, path: `${base}[${i}]`, heading: b.heading ?? null, paragraphs: b.paragraphs.filter((p) => typeof p === "string") });
  });
};

/** The reader-visible prose of a public file, by group. */
export function waBlocksOfPublic(pw: PublicWork): WaBlock[] {
  const out: WaBlock[] = [];
  const fictionBook = pw.work?.kind === "fiction";
  (pw.book?.pages ?? []).forEach((p, k) => pushTextBlocks(out, fictionBook ? "interpretation" : "book", `book/${p.slug}`, `$.book.pages[${k}].blocks`, p.blocks));
  const syn = pw.pages?.synopsis;
  if (syn) {
    pushTextBlocks(out, "synopsis", "intro", "$.pages.synopsis.intro", syn.intro);
    (syn.chapters ?? []).forEach((c, k) => pushTextBlocks(out, "synopsis", c.id, `$.pages.synopsis.chapters[${k}].blocks`, c.blocks));
  }
  const pg = pw.pages;
  if (pg) {
    pushTextBlocks(out, "interpretation", "overview", "$.pages.overview", pg.overview);
    pushTextBlocks(out, "interpretation", "themes", "$.pages.themes.intro", pg.themes?.intro);
    pushTextBlocks(out, "interpretation", "context", "$.pages.context.intro", pg.context?.intro);
    pushTextBlocks(out, "interpretation", "interpretations", "$.pages.interpretations.intro", pg.interpretations?.intro);
    const items: [string, string, { id: string; analysis: string | null }[] | undefined][] = [
      ["themes", "$.pages.themes.items", pg.themes?.items],
      ["context", "$.pages.context.items", pg.context?.items],
      ["context", "$.pages.context.iconic", pg.context?.iconic],
    ];
    for (const [chapter, base, list] of items) {
      (list ?? []).forEach((it, i) => {
        if (typeof it?.analysis === "string" && it.analysis.trim()) out.push({ group: "interpretation", chapter, block: it.id, path: `${base}[${i}].analysis`, heading: null, paragraphs: [it.analysis] });
      });
    }
  }
  return out;
}

/** Material texts for the WA-4 copy test: BKG nodes (book), fact-layer elements and canon claims (synopsis). */
export function waMaterialOfPublic(pw: PublicWork, claimTexts: readonly string[] = []): string[] {
  const t: (string | null | undefined)[] = [];
  for (const n of pw.book?.nodes ?? []) t.push(n.label, n.summary);
  const el = pw.elements;
  if (el) {
    for (const e of el.events ?? []) t.push(e.label, e.summary);
    for (const m of el.motives ?? []) t.push(m.label, m.summary);
    for (const a of el.arcs ?? []) t.push(a.label, a.summary, a.initial_state, a.final_state);
    for (const w of el.world_rules ?? []) t.push(w.label, w.summary, w.consequence);
    for (const s of el.setups ?? []) t.push(s.label, s.meaning);
    for (const b of el.emotion_beats ?? []) t.push(b.label, b.summary);
  }
  for (const c of pw.viz?.relations?.characters ?? []) t.push(c.summary);
  for (const tr of pw.viz?.reverse_plot?.trees ?? []) {
    t.push(tr.summary);
    for (const c of tr.children ?? []) t.push(c.summary);
  }
  t.push(...claimTexts);
  return [...new Set(t.filter((x): x is string => typeof x === "string" && !!x.trim()))];
}

// ------------------------------------------------------------------ WA-1
export interface Wa1Item {
  sentence: WaSentence;
  other: WaSentence;
  ratio: number;
}

export function nearDuplicates(sents: WaSentence[]): Wa1Item[] {
  const full = sents.filter((s) => FULL.test(s.text));
  const gs = full.map((s) => grams(s.text));
  const out: Wa1Item[] = [];
  full.forEach((s, i) => {
    const g = gs[i]!;
    if (g.size < MIN_GRAMS) return;
    for (let j = 0; j < full.length; j++) {
      const o = full[j]!;
      if (o.group !== s.group || o.chapter === s.chapter || !gs[j]!.size) continue;
      const r = overlap(g, gs[j]!);
      if (r >= NEAR_RATIO) {
        out.push({ sentence: s, other: o, ratio: Math.round(r * 1000) / 1000 });
        break;
      }
    }
  });
  return out;
}

/** ws5_runs/before_after/scripts/count.py `dup_sents` (pages in order; paragraphs only). */
export function ws5NearDupCount(pages: string[][]): number {
  const sentsOf = (paras: string[]) => paras.join("\n").split(/(?<=[。！？])|\n/).map((x) => (x ?? "").trim()).filter((x) => cps(x).length >= 2);
  const gp = pages.map((p) => sentsOf(p).map((s) => grams(s)));
  let n = 0;
  for (let i = 0; i < gp.length; i++)
    for (let j = i + 1; j < gp.length; j++)
      for (const g of gp[j]!) {
        if (g.size < 5) continue;
        let best = 0;
        for (const h of gp[i]!) if (h.size) best = Math.max(best, overlap(g, h));
        if (best >= 0.5) n++;
      }
  return n;
}

// ------------------------------------------------------------------ WA-2
export type NumberKind = "quantity" | "date" | "label";
export interface NumberHit {
  text: string;
  kind: NumberKind;
}
const KANJI_DIGITS = "〇零一二三四五六七八九十百千万億兆";
const COUNTERS = ["か国", "カ国", "ヶ国", "か月", "カ月", "ヶ月", "番目", "世紀", "年代", "年間", "年前", "年後", "段階", "種類", "世代", "つ", "人", "名", "年", "月", "日", "回", "倍", "割", "個", "件", "冊", "章", "部", "巻", "話", "節", "編", "版", "号", "歳", "才", "匹", "頭", "枚", "点", "期", "本", "度", "代", "億", "万", "千", "%", "％"];
const LABEL_AFTER = /^(章|部|巻|話|節|編|版|号|番目)/;
const NUM_RE = new RegExp(`(第)?(?:([0-9]+(?:[.,][0-9]+)*)([${KANJI_DIGITS.slice(-5)}]*)|([${KANJI_DIGITS}]+)(?=${COUNTERS.map((c) => c.replace(/[%]/g, "\\$&")).join("|")}))`, "g");
const KANJI_WORD_BEFORE = /[同唯統万単]$/;

/** Numbers of one sentence (NFKC). Kanji numerals count only before a counter (一方・一般・十分・千尋 are words). */
export function numbersIn(sentence: string): NumberHit[] {
  const s = maskMath(sentence ?? "").normalize("NFKC");
  const out: NumberHit[] = [];
  for (const m of s.matchAll(NUM_RE)) {
    const start = m.index ?? 0;
    const before = s.slice(0, start);
    const after = s.slice(start + m[0].length);
    const arabic = m[2];
    if (arabic && (/[A-Za-z_]$/.test(before) || /^[A-Za-z_]/.test(after))) {
      out.push({ text: m[0], kind: "label" }); // identifiers (B00, M06, bk8_01, 3D)
      continue;
    }
    if (!arabic && (KANJI_WORD_BEFORE.test(before) || KANJI_DIGITS.includes(after[0] ?? "") || (m[4] === "一" && /^部/.test(after)))) continue; // 八百万の (no backtracked part), 一部
    let kind: NumberKind = "quantity";
    const digits = arabic ?? "";
    // labels: 第N, and Arabic N章・N部… (kanji 四部構成・三章 are counts)
    if (m[1] || (arabic && LABEL_AFTER.test(after))) kind = "label";
    else if (/^(年代|世紀)/.test(after) || (/^月(?!間)/.test(after) && Number(digits || NaN) <= 12) || (/^日/.test(after) && /月$/.test(before))) kind = "date";
    else if (/^年(?!間|前|後|分)/.test(after) && ((digits && !m[3] && (/^[0-9]{4}$/.test(digits) || (/^[0-9]{3}$/.test(digits) && /(紀元前|紀元|西暦)$/.test(before)))) || (!arabic && /^[〇一二三四五六七八九]{4}$/.test(m[4] ?? "")))) kind = "date";
    out.push({ text: m[0], kind });
  }
  return out;
}

// ------------------------------------------------------------------ WA-3 / WA-4
const TAIL_PARENS = /(（[^（）]*）|\([^()]*\))+$/;
const coreEnd = (s: string) => s.replace(/[。！？]+$/, "").replace(TAIL_PARENS, "").trimEnd();
const HEDGE_RE = new RegExp(`(${[...HEDGE_CERTAINTY, ...HEDGE_SOURCE].join("|")})[ぁ-ゖ]*$`);
const DESU = /(です|ます|ません|でした|ました|でしょう|ください)[）)」』]*$/;
const HIRAGANA = /^[ぁ-ゖ]$/;

export function hedgeOf(sentence: string): { kind: "certainty" | "source"; phrase: string } | null {
  const core = coreEnd(sentence.trim());
  if (LEVEL_PHRASES.some((p) => new RegExp(`${p}[ぁ-ゖ]*$`).test(core))) return null;
  const m = HEDGE_RE.exec(core);
  if (!m) return null;
  const phrase = m[1]!;
  return { kind: (HEDGE_SOURCE as readonly string[]).includes(phrase) ? "source" : "certainty", phrase };
}

export type EndingKind = "desu_masu" | "plain" | "noun" | "question" | "fragment";
export function endingKind(sentence: string): EndingKind {
  const s = sentence.trim();
  if (!FULL.test(s)) return "fragment";
  const core = coreEnd(s);
  if (s.endsWith("？") || core.endsWith("か") || core.endsWith("?")) return "question";
  if (DESU.test(core)) return "desu_masu";
  const last = cps(core).pop() ?? "";
  if (!last || !HIRAGANA.test(last)) return "noun";
  return "plain";
}

// ------------------------------------------------------------------ run
export interface WaItem {
  check: WaId;
  sentence: WaSentence;
  kind?: string;
  phrase?: string;
  ratio?: number;
  other?: WaSentence;
  numbers?: NumberHit[];
}
export interface WaResult {
  id: WaId;
  group: WaGroup;
  /** Count used as pass / fail (passed = count === 0). Never blocking. */
  count: number;
  passed: boolean;
  blocking: "record";
  counts: Record<string, number>;
  items: WaItem[];
}

export function runWritingChecks(blocks: WaBlock[], material: readonly string[] = []): WaResult[] {
  const out: WaResult[] = [];
  const matGrams = material.map((t) => grams(t)).filter((g) => g.size);
  for (const group of WA_GROUPS) {
    const bs = blocks.filter((b) => b.group === group);
    if (!bs.length) continue;
    const sents = sentencesOf(bs);
    const res = (id: WaId, count: number, counts: Record<string, number>, items: WaItem[]): WaResult => ({ id, group, count, passed: count === 0, blocking: "record", counts, items });

    // WA-1
    const near = nearDuplicates(sents);
    const chapters = [...new Set(bs.map((b) => b.chapter))];
    const pages = chapters.map((c) => bs.filter((b) => b.chapter === c).flatMap((b) => b.paragraphs));
    out.push(res("WA-1", near.length, { sentences: near.length, ws5_pairs: ws5NearDupCount(pages) }, near.map((n) => ({ check: "WA-1", sentence: n.sentence, other: n.other, ratio: n.ratio }))));

    // WA-2
    const b2 = { "2": 0, "3": 0, "4+": 0, numbers_quantity: 0, numbers_date: 0, numbers_label: 0, all_2plus: 0 };
    const items2: WaItem[] = [];
    for (const s of sents) {
      const nums = numbersIn(s.text);
      if (!nums.length) continue;
      for (const n of nums) b2[`numbers_${n.kind}`]++;
      if (nums.length >= 2) b2.all_2plus++;
      const q = nums.filter((n) => n.kind === "quantity").length;
      if (q >= 2) b2[q >= 4 ? "4+" : (String(q) as "2" | "3")]++;
      if (q >= 2 || nums.length >= 2) items2.push({ check: "WA-2", sentence: s, kind: q >= 2 ? `quantity_${q >= 4 ? "4+" : q}` : "with_date_or_label", numbers: nums });
    }
    out.push(res("WA-2", b2["2"] + b2["3"] + b2["4+"], b2, items2));

    // WA-3
    const c3 = { certainty: 0, source: 0 };
    const items3: WaItem[] = [];
    for (const s of sents) {
      const h = hedgeOf(s.text);
      if (!h) continue;
      c3[h.kind]++;
      items3.push({ check: "WA-3", sentence: s, kind: h.kind, phrase: h.phrase });
    }
    out.push(res("WA-3", c3.certainty + c3.source, c3, items3));

    // WA-4
    const c4 = { own: 0, copy: 0, noun: 0, question: 0, fragment: 0, heading: bs.filter((b) => b.heading && b.heading.trim()).length, desu_masu: 0 };
    const items4: WaItem[] = [];
    for (const s of sents) {
      const k = endingKind(s.text);
      if (k === "desu_masu") {
        c4.desu_masu++;
        continue;
      }
      if (k !== "plain") {
        c4[k]++;
        items4.push({ check: "WA-4", sentence: s, kind: k });
        continue;
      }
      const g = grams(s.text);
      let best = 0;
      for (const h of matGrams) best = Math.max(best, overlap(g, h));
      const kind = g.size && best >= NEAR_RATIO ? "copy" : "own";
      c4[kind]++;
      items4.push({ check: "WA-4", sentence: s, kind, ratio: Math.round(best * 1000) / 1000 });
    }
    out.push(res("WA-4", c4.own + c4.copy, c4, items4));
  }
  return out;
}

// ------------------------------------------------------------------ record (check/report.json; no generated text)
const sha16 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);

export interface WritingRecordItem {
  path: string;
  block: string;
  kind?: string;
  phrase?: string;
  ratio?: number;
  other_path?: string;
  numbers?: number;
  sentence_sha256: string;
  chars: number;
}
export interface WritingRecord {
  version: string;
  /** Always "record": never part of advisory_counts / notice / metrics / publication. */
  blocking: "record";
  groups: Partial<Record<WaGroup, Record<WaId, { count: number; counts: Record<string, number>; items: WritingRecordItem[] }>>>;
  error?: string;
}

export function writingRecord(results: WaResult[]): WritingRecord {
  const groups: WritingRecord["groups"] = {};
  for (const r of results) {
    const g = (groups[r.group] ??= {} as Record<WaId, { count: number; counts: Record<string, number>; items: WritingRecordItem[] }>);
    g[r.id] = {
      count: r.count,
      counts: r.counts,
      items: r.items
        .filter((it) => r.id !== "WA-4" || it.kind === "own" || it.kind === "copy")
        .map((it) => ({
          path: it.sentence.path,
          block: it.sentence.block,
          ...(it.kind ? { kind: it.kind } : {}),
          ...(it.phrase ? { phrase: it.phrase } : {}),
          ...(it.ratio !== undefined ? { ratio: it.ratio } : {}),
          ...(it.other ? { other_path: it.other.path } : {}),
          ...(it.numbers ? { numbers: it.numbers.length } : {}),
          sentence_sha256: sha16(it.sentence.text),
          chars: cps(it.sentence.text).length,
        })),
    };
  }
  return { version: WA_VERSION, blocking: "record", groups };
}

/** WA record of a public file. Never throws (an error is recorded instead). */
export function writingRecordOfPublic(pw: PublicWork, claimTexts: readonly string[] = []): WritingRecord {
  try {
    return writingRecord(runWritingChecks(waBlocksOfPublic(pw), waMaterialOfPublic(pw, claimTexts)));
  } catch (e) {
    return { version: WA_VERSION, blocking: "record", groups: {}, error: (e as Error).message.slice(0, 200) };
  }
}

// ------------------------------------------------------------------ ride-along hints (WA-3, WA-4 own only)
export interface WritingHint {
  check: "WA-3" | "WA-4";
  block: string;
  sentences: string[];
}

/**
 * Hints for the blocks a revise call already revises (`targets`). WA-1, WA-2 and WA-4 copies are never hints.
 * Blocks outside `targets` get none (the revise range is not widened).
 */
export function writingHints(blocks: WaBlock[], material: readonly string[], targets: Iterable<string>): WritingHint[] {
  const want = new Set(targets);
  const mine = blocks.filter((b) => want.has(b.block));
  if (!mine.length) return [];
  const out = new Map<string, WritingHint>();
  for (const r of runWritingChecks(mine, material)) {
    if (r.id !== "WA-3" && r.id !== "WA-4") continue;
    for (const it of r.items) {
      if (r.id === "WA-4" && it.kind !== "own") continue;
      const key = `${r.id}|${it.sentence.block}`;
      const h = out.get(key) ?? { check: r.id, block: it.sentence.block, sentences: [] };
      if (!h.sentences.includes(it.sentence.text)) h.sentences.push(it.sentence.text);
      out.set(key, h);
    }
  }
  return [...out.values()];
}

/** Prompt section for the hints ("" when there are none, so the prompt is unchanged). */
export function writingHintsSection(hints: WritingHint[]): string {
  if (!hints.length) return "";
  const what = (c: string) => (c === "WA-3" ? "受け身の言い方で閉じた文" : "です・ます で終わっていない文");
  return [
    "",
    `# 機械検査の助言（${WA_HINT_LEAD}上の指摘で直す箇所に含まれる文だけが対象。答えは不要）`,
    ...hints.map((h) => `- ${h.block} ${what(h.check)}: ${h.sentences.map((s) => `「${s}」`).join("")}`),
    "",
  ].join("\n");
}
