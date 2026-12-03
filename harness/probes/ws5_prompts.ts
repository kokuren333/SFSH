/**
 * WS-5 probe: dump the book / synopsis prompts as plain text WITHOUT any model call (fake ports with canned outputs
 * capture every prompt that writeBookPages / writeSynopsis send). Fixture material only (fictional work).
 *
 *   node harness/probes/ws5_prompts.ts <outDir>
 *
 * Writes <outDir>/<NN>_<port>_<task>.txt for every call (book: nonfiction + fiction mode; synopsis: plan, chapters,
 * review, revise) and <outDir>/index.json. The same probe also runs against the pre-WS-5 sources (it only imports
 * writeBookPages / writeSynopsis / projectPublic and the fixtures, which exist before and after), e.g. in a scratch
 * copy of sfsh whose harness/src/gen/{book,synopsis,synopsisPrompts}.ts and nkg/review.ts are replaced by the files in
 * harness_contracts/ws5_runs/before/sfsh/.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeBookPages } from "../src/gen/book.ts";
import { projectPublic } from "../src/gen/project.ts";
import { writeSynopsis } from "../src/gen/synopsis.ts";
import { genContext, makeGenWork } from "../src/gen/testFixtures.ts";
import type { ModelRequest } from "../src/model/types.ts";
import { fakePort, type FakeCall } from "../src/nkg/testFixtures.ts";
import type { PublicWork } from "../../site/src/public-types.ts";
import { basePublic } from "../test/fixtures/m3/planted.ts";

const out = path.resolve(process.argv[2] ?? "logs/ws5_prompts");
fs.mkdirSync(out, { recursive: true });
const index: { file: string; port: string; task: string; chars: number; writing: unknown }[] = [];
let n = 0;
const dump = (label: string, calls: FakeCall[]) => {
  for (const c of calls) {
    const file = `${String(++n).padStart(2, "0")}_${label}_${c.port}_${c.req.task.replace(/[^\w.-]+/g, "_")}.txt`;
    fs.writeFileSync(path.join(out, file), c.req.prompt, "utf8");
    index.push({ file, port: c.port, task: c.req.task, chars: c.req.prompt.length, writing: (c.req as { writing?: unknown }).writing ?? null });
  }
};

// ---- book (nonfiction + fiction mode)
for (const kind of ["nonfiction", "fiction"] as const) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sfsh-ws5-probe-book-"));
  try {
    fs.mkdirSync(path.join(dir, "gen"));
    const { pw } = basePublic();
    pw.work.kind = kind;
    pw.book = {
      nodes: [
        { id: "bc01", module: "B01", type: "Thesis", label: "中心の主張", summary: "架空の本の中心の主張の要約です。", stance: "author_claim", section: null, grade: "A", epistemic: "canon", source_refs: [] },
        { id: "bc02", module: "B03", type: "Concept", label: "鍵になる概念", summary: "架空の本が使う概念の要約です。", stance: "author_claim", section: null, grade: "A", epistemic: "canon", source_refs: [] },
      ],
      edges: [{ from: "bc02", to: "bc01", relation: "支える", grade: "A" }],
      pages: [{ module: "B01", slug: "arguments", label: "主張と論証", blocks: [] }, { module: "B03", slug: "concepts", label: "概念マップ", blocks: [] }],
    } as unknown as PublicWork["book"];
    fs.writeFileSync(path.join(dir, "gen/projection.json"), JSON.stringify(pw));
    const calls: FakeCall[] = [];
    let reviewed = false;
    const luna = fakePort("luna", (r: ModelRequest) => {
      if (r.task !== "s3.book.review.concepts" || reviewed) return { findings: [] };
      reviewed = true;
      return { findings: [{ target_id: "draft1", type: "unsupported", severity: "low", evidence: "例の指摘" }] };
    }, calls);
    const haiku = fakePort("haiku", () => ({ blocks: [{ id: "draft1", heading: "見出し", paragraphs: ["本文。"], based_on: ["bc02"], stance: "author_claim" }] }), calls);
    await writeBookPages(genContext(dir, luna, haiku));
    dump(`book-${kind}`, calls);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- synopsis (fiction fixture)
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sfsh-ws5-probe-syn-"));
  try {
    const dir = makeGenWork(root);
    const calls: FakeCall[] = [];
    let reviewed = false;
    const haiku = fakePort("haiku", (req: ModelRequest) => {
      if (req.task === "s3.synopsis.plan")
        return {
          intro: { paragraphs: ["人物甲が組織の中で居場所を守ろうとし、やがて離れるまでの物語です。"], based_on: ["ch01"] },
          chapters: [
            { heading: "裏切りの発覚", phase_ids: ["ph1"], event_ids: ["ev01"], claim_ids: ["c0001"], introduces: ["人物甲", "人物乙"], gist: "発覚と動揺。転換点: 裏切りの発覚", target_chars: 900 },
            { heading: "決別", phase_ids: ["ph3"], event_ids: ["ev02", "ev03"], claim_ids: [], introduces: [], gist: "対立から和解、離脱", target_chars: 1000 },
          ],
        };
      if (req.task === "s3.synopsis.chapter") return { sections: [{ heading: "節", paragraphs: ["人物甲は組織にいます。"], based_on: ["ch01", "ev01"], spoiler: "none", epistemic: "canon" }] };
      if (req.task === "s3.synopsis.revise") return { responses: [], updated: [], removed_ids: [] };
      return { units: [] };
    }, calls);
    const luna = fakePort("luna", (req: ModelRequest) => {
      if (reviewed || !req.prompt.includes("## syn_c01_s01")) return { findings: [] };
      reviewed = true;
      return { findings: [{ target_id: "syn_c01_s01", type: "unsupported", severity: "low", evidence: "例の指摘" }] };
    }, calls);
    const ctx = genContext(dir, luna, haiku);
    await projectPublic(ctx);
    await writeSynopsis(ctx);
    dump("synopsis", calls);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
fs.writeFileSync(path.join(out, "index.json"), JSON.stringify(index, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ out, prompts: index.length }));
