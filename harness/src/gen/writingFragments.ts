/**
 * WS-5: runtime writing fragments of writing_skills (`writing_skills/fragments/*.ja.md`) and the prompt composition
 * order of contract-writing 10 節 3 / G3 の 4:
 *
 *   ① harness contract rules (facts, rights, domain: S-3〜S-5, F-1〜F-8 as already worded in the prompts)
 *   ② one writing fragment (line tags `<!-- 条: … -->` stripped)
 *   ③ the values of this call (sentence ending, output language, kind for reviews, length target)
 *   → then the task and the material.
 *
 * The fragment text is never copied into code or tests: it is read from the canonical folder at run time.
 *  - canonical folder: `harness/config/writing_skills.json` → `fragments_dir` (relative to the sfsh root).
 *  - override: env `SFSH_WRITING_SKILLS_DIR` = the writing_skills folder (the one holding VERSION.json and
 *    fragments/); the fragments are read from `<that folder>/fragments`.
 *  - `.claude/skills/` (the synced copy of the skills) is never used: it has no fragments.
 *  - a missing config / folder / file throws with the searched path (never silently continues without a fragment).
 * Results are cached per process (clearWritingFragmentCache() for tests).
 * Unset value slots (reader level and purpose, number of leads, emphasis amount, term explanation, non-demotable
 * items) are not passed: contract-sfsh leaves them unset and no value is invented here (G-9).
 */
import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";
import { sha256Hex } from "../util/hash.ts";
import type { WritingStamp } from "../model/types.ts";

export const WRITING_SKILLS_ENV = "SFSH_WRITING_SKILLS_DIR";
export const FRAGMENT_NAMES = ["write.story.ja.md", "write.textbook.ja.md", "review.ja.md"] as const;
export type FragmentName = (typeof FRAGMENT_NAMES)[number];

export interface WritingFragment {
  name: FragmentName;
  /** Absolute path of the file read. */
  file: string;
  /** Fragment body with the line tags removed (what goes into the prompt). */
  text: string;
  /** sha256 of the file as stored (tags included), first 12 hex digits. */
  sha12: string;
  /** writing_skills VERSION.json `version` (null when VERSION.json is not found next to the fragments folder). */
  version: string | null;
}

/** Recorded on the call-log line (no prompt body): writing_skills version + `name@sha12` of each fragment used. */
export type { WritingStamp };

export interface FragmentLocation {
  dir: string;
  versionFile: string;
  /** Where the folder came from (for error messages). */
  source: string;
}

export interface LocateOptions {
  env?: NodeJS.ProcessEnv;
  configFile?: string;
  root?: string;
}

/** Folder of the runtime fragments (env override first, then harness/config/writing_skills.json). */
export function locateFragments(o: LocateOptions = {}): FragmentLocation {
  const env = o.env ?? process.env;
  const override = env[WRITING_SKILLS_ENV]?.trim();
  if (override) {
    const base = path.resolve(override);
    return { dir: path.join(base, "fragments"), versionFile: path.join(base, "VERSION.json"), source: `${WRITING_SKILLS_ENV}=${override}` };
  }
  const configFile = o.configFile ?? paths.writingSkillsConfig;
  if (!fs.existsSync(configFile)) throw new Error(`writing_skills: config not found: ${configFile} (set ${WRITING_SKILLS_ENV} to the writing_skills folder, or restore the config with "fragments_dir")`);
  let rel: unknown;
  try {
    rel = (JSON.parse(fs.readFileSync(configFile, "utf8")) as { fragments_dir?: unknown }).fragments_dir;
  } catch (e) {
    throw new Error(`writing_skills: config ${configFile} is not valid JSON (${(e as Error).message})`);
  }
  if (typeof rel !== "string" || !rel.trim()) throw new Error(`writing_skills: config ${configFile} has no "fragments_dir"`);
  const dir = path.resolve(o.root ?? paths.root, rel);
  return { dir, versionFile: path.join(dir, "..", "VERSION.json"), source: `${configFile} fragments_dir=${rel}` };
}

/** Removes the line tags (` <!-- 条: … -->`, ` <!-- 条なし: … -->`) like `re.sub(r' ?<!--.*?-->', '', text)`. */
export function stripFragmentTags(text: string): string {
  return text.replace(/ ?<!--.*?-->/g, "");
}

const cache = new Map<string, WritingFragment>();
export function clearWritingFragmentCache(): void {
  cache.clear();
}

export function loadWritingFragment(name: FragmentName, o: LocateOptions = {}): WritingFragment {
  if (!(FRAGMENT_NAMES as readonly string[]).includes(name)) throw new Error(`writing_skills: unknown fragment "${name}"`);
  const loc = locateFragments(o);
  const file = path.join(loc.dir, name);
  const hit = cache.get(file);
  if (hit) return hit;
  if (!fs.existsSync(file)) throw new Error(`writing_skills: fragment not found: ${file} (fragments folder from ${loc.source})`);
  const raw = fs.readFileSync(file, "utf8");
  const text = stripFragmentTags(raw.replace(/\r\n/g, "\n")).trim();
  if (!text) throw new Error(`writing_skills: fragment is empty: ${file}`);
  let version: string | null = null;
  try {
    const v = (JSON.parse(fs.readFileSync(loc.versionFile, "utf8")) as { version?: unknown }).version;
    version = typeof v === "string" ? v : null;
  } catch {
    version = null;
  }
  const f: WritingFragment = { name, file, text, sha12: sha256Hex(raw).slice(0, 12), version };
  cache.set(file, f);
  return f;
}

export function writingStamp(...fragments: (WritingFragment | null | undefined)[]): WritingStamp | undefined {
  const fs_ = fragments.filter((f): f is WritingFragment => !!f);
  if (!fs_.length) return undefined;
  return { version: fs_[0]!.version, fragments: fs_.map((f) => `${f.name}@${f.sha12}`) };
}

/** ③ The values passed to the fragment's value slot. Only values that SFSH has set (contract-writing 6 節, contract-sfsh). */
export interface WritingValues {
  /** 文末 (contract-writing 6 節: です・ます を基調). */
  sentenceEnding: string;
  /** 出力言語 (contract-writing 6 節: 日本語). */
  language: string;
  /** 種別 (reviews: 物語 / 物語以外). */
  kind?: string;
  /** 字数の目安 (current values; a target, not a stop condition). */
  lengthTarget?: string;
  /** Output-format values of the call (plain text, paragraph / heading length). */
  format?: string[];
}

export const SFSH_SENTENCE_ENDING = "です・ます を基調とする";
export const SFSH_OUTPUT_LANGUAGE = "日本語";

export function valuesBlock(v: WritingValues): string {
  const lines = ["## 固有の値（この呼び出しに渡す値）", `- 文末: ${v.sentenceEnding}`, `- 出力言語: ${v.language}`];
  if (v.kind) lines.push(`- 種別: ${v.kind}`);
  if (v.lengthTarget) lines.push(`- 字数の目安: ${v.lengthTarget}（目安であり、停止条件ではない）`);
  for (const f of v.format ?? []) lines.push(`- ${f}`);
  return lines.join("\n");
}

export const MATH_WRITING_RULES = String.raw`## 数式（AMENDMENT 20 §4・§7）
- 必要な数式だけを LaTeX 記法で書く。インラインは $...$、ディスプレイは $$...$$。数式は公開情報に基づく記述の中で必要な式に限り、原典の式を転載しない。
- インライン区切りの内側に先頭・末尾の空白や改行を入れない。通貨など数式でないドル記号は \$ と書く。数字だけの金額は数式にしない。
- 数式スパンの中のバックスラッシュ・記号・句読点は整形や言い換えで変更しない。JSON 出力ではバックスラッシュを正しくエスケープする。
- 本文の Markdown 禁止・プレーンテキスト指定に対して、上記の数式記法だけを例外とする。`;

/**
 * The one composition function: ① rules → ② fragment (null = no fragment for this call) → ③ values → task and
 * material. The order is fixed by the parameter order.
 */
export function composeWritingPrompt(rules: string, fragment: WritingFragment | null, values: WritingValues, task: string): string {
  return [rules.trim(), MATH_WRITING_RULES, fragment ? fragment.text : "", valuesBlock(values), task.trim()].filter(Boolean).join("\n\n") + "\n";
}
