/** Shared prompt fragments for S1 (WP-1.3). */

/** Mandatory instruction (REQUIREMENTS §1.3 / PLAN §0). Must appear in every claim-producing prompt. */
export const OWN_WORDS_RULE = "事実・関係・因果を自分の言葉で主張に分解せよ。出典の文を写すな";

/** Aspect vocabulary shown to the models (REQUIREMENTS §2.4). */
export const ASPECT_GUIDE = [
  "B01=中心命題 B02=論証 B03=概念 B04=事例・証拠 B05=章の論理 B06=著者と文脈 B07=反論・批判 B08=前提 B09=歴史時系列 B10=未解決・留保。著者の主張は必ず帰属を明記し、事実の実証と混同しない",
  "bibliographic = 書誌（作者・出版社/製作・初出年・巻数/話数・媒体）",
  "title = 正式名称・別名・原題",
  "genre = ジャンル・形式",
  "plot = 粗筋の出来事（作中で起きた1つの出来事: 誰が・何をして・どうなったか。各話・各章の筋）",
  "M01 = 人物と人物/勢力の関係、その変化",
  "M02 = 結末とその理由（なぜそうなったか）",
  "M03 = 出来事の因果（AがBを引き起こした）",
  "M04 = 実際の時系列と、物語上で明かされる順の違い",
  "M05 = 秘密・誰が何を知っているか",
  "M06 = 人物の動機・目的・恐れ・信念",
  "M07 = 人物の変化（初期状態→最終状態）",
  "M08 = 世界観・ルール・能力・制度",
  "M09 = 伏線と回収（手掛かりの機能）",
  "M10 = テーマ・問い・価値の対立",
  "M11 = 感情の流れ（フェーズごと）",
  "M12 = 文化的文脈（受容・受賞・影響・批評・論争）",
].join("\n");

export interface WorkBrief {
  paper?: {doi:string|null;arxiv_id:string|null;journal:string|null};
  title: string;
  kind?: string | null;
  creators: string[];
  medium: string;
  first_release: string | null;
  /** AMENDMENT 16: scope instruction built from the job range (null = the whole work). */
  scope?: string | null;
}

/** Structural minimum of a range item (avoids an import cycle with job/context.ts). */
export interface RangeLike {
  unit: string;
  from: number | null;
  to: number | null;
  label: string;
}

/**
 * AMENDMENT 16: the job range as an instruction for search / extraction prompts.
 * Returns null when the range covers the whole work (unit whole only, or an installment selector —
 * an installment picks the work itself at identification, so research then covers that work wholly).
 * Before A16 the range was parsed and stored but no stage prompt ever read it, so a ranged job
 * silently researched the whole work (HUNTER×HUNTER "ハンター試験編", job 20261124-0003).
 */
export function scopeText(range: readonly RangeLike[] | null | undefined): string | null {
  const items = (range ?? []).filter((i) => i.unit !== "whole" && i.unit !== "installment");
  if (items.length === 0) return null;
  const labels = items.map((i) => i.label).join("・");
  const lines = [
    `指定範囲「${labels}」のみが対象。それ以外の部分（範囲の前後の展開、他の部・章・節・編・巻・話・シーズン、続編・後日談、範囲外で判明する設定・人物の最終的な変化・作品全体の結末）は対象外であり、検索・抽出・記述のいずれにも含めない。`,
  ];
  if (items.some((i) => i.unit === "arc")) lines.push("編の範囲は、その編の発端から決着までとし、作品全体の結末と混同しない。範囲の終端はその編の決着である。");
  if (items.some((i) => ["part", "chapter", "section"].includes(i.unit) || i.unit === "volume" || i.unit === "episode" || i.unit === "season")) lines.push("範囲の境界（巻数・話数・シーズン）が曖昧な情報は、範囲内と確認できるものだけを対象にする。");
  return lines.join("\n");
}

const MEDIUM_JA: Record<string, string> = { book: "書籍", novel: "小説", manga: "漫画", anime: "アニメ", film: "映画", drama: "ドラマ", game: "ゲーム", other: "その他" };

/** "小説、作者 ピーター・ワッツ、初出 2006年" — the identity of the work in words (D-1). */
export function workIdentity(w: Pick<WorkBrief, "medium" | "creators" | "first_release">): string {
  const parts = [`媒体 ${MEDIUM_JA[w.medium] ?? w.medium}（${w.medium}）`, `作者/製作 ${w.creators.filter(Boolean).join("、") || "不明"}`];
  parts.push(`初出 ${w.first_release ? `${w.first_release}年` : "不明"}`);
  return parts.join("、");
}

/**
 * D-1 (ブラインドサイト, job 20261127-0003: a novel's claims mixed with a same-title documentary film's): which work the
 * claim stages are about, by medium / creators / first release, and what to do with text about another work. This is
 * an instruction to the model (claims are extracted / reviewed accordingly); it is not a publish condition (G-1).
 */
export function workIdentityText(w: Pick<WorkBrief, "title" | "medium" | "creators" | "first_release" | "paper">, role: "extract" | "review"): string {
  const lines = ["## 対象作品の同定（厳守）", `- 対象は『${w.title}』（${workIdentity(w)}）だけ。`];
  if(w.paper) lines.push(`- 論文識別子 DOI=${w.paper.doi??"未確認"} / arXiv=${w.paper.arxiv_id??"未確認"} / 掲載誌=${w.paper.journal??"未確認"}。同じ著者・年の別論文の結果を対象論文の結果に混ぜない。引用グラフの他論文の書誌・要旨は対象との引用関係としてのみ扱い、他論文の結果を対象の結果にしない。主要結果のn・効果量・信頼区間・p値を優先して抽出し、出典中の数値表記を丸め・換算せず保持する。`);
  if (role === "extract") {
    lines.push("- 同じ題名・似た題名の別作品（別の媒体の作品、別の作者の作品、映画化・ドラマ化・記録映画・同名の別作品など）についての記述は、出典に書かれていても claim にしない。");
    lines.push("- 出典が対象作品と別作品の両方を扱っているときは、対象作品についての記述だけを取り出す。どちらの作品の話か判別できない記述は claim にしない。");
  } else {
    lines.push("- 対象作品以外の作品（同名・類似名の別媒体・別作者の作品、映画化・記録映画など）についての claim が混じっていたら、unsupported として指摘し、evidence に「別作品（どの作品か）の記述」と書く。");
  }
  return lines.join("\n");
}

export function workLine(w: WorkBrief): string {
  const parts = [`題名: ${w.title}`, `作者/製作: ${w.creators.join("、") || "不明"}`, `媒体: ${w.medium}`];
  if (w.first_release) parts.push(`初出: ${w.first_release}`);
  if (w.kind) parts.push(`種別: ${w.kind}`);
  if(w.paper) parts.push(`論文 DOI=${w.paper.doi??"未確認"} / arXiv=${w.paper.arxiv_id??"未確認"}。要旨・正規OA全文は一次ソースとして使う。有料壁は回避しない。`);
  if (w.kind === "nonfiction") parts.push("BKG: 論証・概念・根拠・章の論理が対象。物語の筋・結末・登場人物へ変換しない。著者の主張/事実/解釈を分離");
  const line = parts.join(" / ");
  return w.scope ? `${line}\n対象範囲: ${w.scope}` : line;
}
