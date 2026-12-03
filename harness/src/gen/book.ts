/** A17 S3: prose for selected BKG pages. Same author/reviewer split and C-2 gate as narrative pages. */
/*
 * WS-5 (contract-writing 10 節 3, contract-sfsh S-4): every call is composed by composeWritingPrompt in the order
 *   ① harness rules (facts / rights / domain + the SFSH page layout) → ② writing fragment → ③ values → task + material.
 *   nonfiction / mixed: write and revise ② = write.textbook.ja.md, review ② = review.ja.md.
 *   fiction (the extra analysis pages): no fragment (WS5_STATE CP-0), but the attribution rule is withdrawn and the
 *   core-subject line is in ① for this mode too.
 * The former 「著者の主張には『著者は〜と論じる』と帰属を書く」 is withdrawn (本人指示 2026-11-27 23:31 の 3, S-4 の 1・2):
 * the stance label of a section carries the division (CW-2); the critic of a criticism is kept (S-4 の 5, CW-3).
 * `style` findings (writing suggestions) go through the revise round trip but are advisory only (G-1).
 */
import type { StageContext, StageResult } from '../job/context.ts';
import type { PublicBookNode, PublicWork } from '../../../site/src/public-types.ts';
import { readJson, writeJson } from '../nkg/io.ts';
import { pool } from '../util/pool.ts';
import { stageWidth } from '../util/parallel.ts';
import { STYLE_FINDINGS_SCHEMA, isAdvisoryOnly, type RawFinding } from '../nkg/review.ts';
import { writingHints, writingHintsSection, type WaBlock, type WritingHint } from '../check/writing.ts';
import { SFSH_OUTPUT_LANGUAGE, SFSH_SENTENCE_ENDING, composeWritingPrompt, loadWritingFragment, writingStamp, type WritingFragment, type WritingStamp, type WritingValues } from './writingFragments.ts';

const STR={type:'string'}, LIST={type:'array',items:STR};
export const BOOK_WRITE_SCHEMA={type:'object',additionalProperties:false,required:['blocks'],properties:{blocks:{type:'array',items:{type:'object',additionalProperties:false,required:['id','heading','paragraphs','based_on','stance'],properties:{id:STR,heading:STR,paragraphs:LIST,based_on:LIST,stance:{type:'string',enum:['author_claim','fact','harness_interpretation']}}}}}} as const;
interface DraftBlock {id:string;heading:string;paragraphs:string[];based_on:string[];stance:'author_claim'|'fact'|'harness_interpretation'}

/** Current target of one book page (REQUIREMENTS 3.2; a target, not a stop condition). */
export const BOOK_LENGTH_TARGET = '1 ページ 3〜5 節、全体で 1200〜2500 字';

export interface BookMenuPage {module:string;slug:string;label:string}
export interface BookPagePrompts {
  fiction:boolean;
  writeFragment:WritingFragment|null;
  reviewFragment:WritingFragment|null;
  writeStamp?:WritingStamp;
  reviewStamp?:WritingStamp;
  /** ① of the write / revise calls (also shown to the reviewer as the rules the author had). */
  rules:string;
  write:string;
  review:(blocks:unknown)=>string;
  /** `hints` = WS-7 ride-along (WA-3 / WA-4 own of the blocks this call already revises); none → the prompt is unchanged. */
  revise:(blocks:unknown,findings:RawFinding[],hints?:WritingHint[])=>string;
}

/**
 * All prompts of one book page, built without any model call (used by writeBookPages and by prompt comparisons).
 * `pages` = the page list of the work (B00 + the menu) so that each page knows what the others cover.
 */
export function bookPagePrompts(pw:PublicWork,p:BookMenuPage,pages:BookMenuPage[],nodes:PublicBookNode[],links:unknown[]):BookPagePrompts{
  const fiction=pw.work.kind==='fiction';
  const mode=fiction?'物語を理解するための追加分析ページ。作品の出来事とハーネスの解釈を区別し、人物についての分析は根拠のあるものだけを書く。':'非物語書籍。あらすじ/結末/登場人物として扱わない。';
  const subject=fiction?'作品の出来事・人物・設定・論点':'本の主張・論証・概念';
  const attribution=fiction?'「作者は〜を描いている」「著者は〜と論じる」':'「著者は〜と論じる」「本書は〜と述べる」';
  const others=pages.filter(x=>x.slug!==p.slug);
  // WS-5 (core-plan across separately written pages): split the material into this page's own elements and the
  // reference elements that other pages write in detail. based_on may still cite both (materialIds unchanged).
  const summary=p.module==='B00';
  const own=summary?nodes:nodes.filter(n=>n.module===p.module);
  const refs=summary?[]:nodes.filter(n=>n.module!==p.module);
  const pageOf=(m:string)=>pages.find(x=>x.module===m&&x.module!=='B00');
  const labelsOf=(m:string)=>pw.book!.nodes.filter(n=>n.module===m).map(n=>n.label);
  const detailMap=others.filter(x=>x.module!=='B00').map(x=>`「${x.label}」（${x.module}）: ${labelsOf(x.module).join('、')||'（要素なし）'}`);
  const layout=fiction?[]:[
    '',
    '## このページの組み立て（SFSH のページ構成）',
    `- この本の読み物は、ページごとに別々に書かれる。ページ一覧: ${pages.map(x=>`${x.label}（${x.module}）`).join('、')}。`,
    ...(summary
      ?['- このページは要旨（B00）。全体の見取り図として、各論点は、何が主張され、全体の議論のどこに位置するかが分かる要点にとどめる。論証の細部、概念の詳しい説明、批判・反論の中身は各ページに任せ、ここで説明し尽くさない。',
        ...(detailMap.length?['- 各ページが詳しく書く論点（ページの名前: そのページが詳しく書く要素）:',...detailMap.map(x=>`  - ${x}`)]:[])]
      :[`- このページで詳しく書くのは、素材の「このページで詳しく書く要素」（対象モジュール${p.module}「${p.label}」）の議論だけ。`,
        '- 素材の「つながりの参照」の要素は、他のページが詳しく書く。このページでは、このページの議論との関係を示す 1 文で触れるだけにし、その主張・対照・批判の中身を説明し直さない。冒頭で他のページの核（中心の主張など）を要約し直してから始めない。']),
    '- 節（blocks）の heading は、読み手の問いか主張の文にし、節はこのページの議論が進む順に並べる。',
    '- 書誌（著者名・出版の情報）や、区分・章の対応についての断り書きは本文の流れに書かない。区分は stance で示される。章の対応の断りは、上の規則の 1 文（最後の段落の末尾）だけにする。',
  ];
  const rules=[
    '# 事実の扱い・権利・領域の規則（必ず守る。下の書き方より先に従う）',
    `- ${mode}`,
    '- 素材は下に示す BKG の要素（ハーネス自身が書いた出典付き要約。原著や出典の原文ではない）と論証・概念のリンクだけ。範囲外/資料のない細部は書かない。',
    '- 自分の言葉で書く。本文引用・会話・場面の再現なし。',
    `- 節ごとに stance を author_claim（本の主張）/fact（出典で確かめた事実）/harness_interpretation（ハーネスの解釈）に分け、異なる区分を同じ節に混ぜない。区分は stance（節のラベル）で示す。節の中は${subject}そのものを主語にして書き、${attribution}の形にしない。`,
    '- 主張の存在と事実の正しさを混同しない。本の主張を根拠に客観的事実を断定しない。予測は予測として書く。',
    '- 批判・反論は素材にあるものだけを書き、批判の出どころ（誰の批判か）は明確に保つ。',
    '- harness_interpretation の節は、根拠からの独自分析であることが分かるように書く。',
    '- based_on は下の公開ノード ID 必須。',
    '- 章番号は section で確認できたものだけを使い、推定しない。このページの議論の章の対応が素材の section で確認できないときは、その断りを本文の途中や冒頭に書かず、最後の節の最後の段落の末尾に「ここでの並びは本の章の順ではなく、論点の順です。」の趣旨の 1 文だけを置く（要件書の「章番号が不明なら論点順と表示する」。断り書きは本文の後ろに回す）。',
    '- BKG・ノード・内部ID・素材の処理・ページの作り方について説明しない。方法論や制作説明で節を埋めない。',
    ...(pw.book?.fact_checks ? ['- 専門書の荷重のかかる事実の裏取り状態を厳守する。book_only の数値・基準を実証済み/裏取り済みと断定しない。conflict は双方の根拠の食い違いを残し、結論を断定しない。状態表示・出典リンクはプログラムが描画する。本文に独自の確認バッジを作らない。'] : []),
    ...layout,
  ].join('\n');
  const values=(kind?:string):WritingValues=>({sentenceEnding:`${SFSH_SENTENCE_ENDING}（です・ます調）`,language:SFSH_OUTPUT_LANGUAGE,...(kind?{kind}:{}),lengthTarget:BOOK_LENGTH_TARGET,format:['本文の形式: 連続した散文（paragraphs は段落ごと）']});
  const task=`# 課題
作品「${pw.work.title}」（kind=${pw.work.kind}、指定範囲「${pw.work.coverage_label}」）のページ「${p.label}」を書く。対象モジュール${p.module}の議論を中心にする。読者が本の議論を理解するための本文を書く。`;
  const refGroups=[...new Set(refs.map(n=>n.module))].map(m=>{
    const pg=pageOf(m);
    return `## ${pg?`「${pg.label}」（${m}）が詳しく書く要素`:`${m} の要素（専用のページはなく、要旨（B00）が要点を扱う）`}
${JSON.stringify(refs.filter(n=>n.module===m))}`;
  });
  const SRC='抜粋ではなくハーネス自身が書いた出典付き要約。原著や出典の原文ではない';
  const materialNodes=summary
    ?`# 要旨の素材（全ページの要素。${SRC}。各要素を詳しく書くのは${fiction?'各ページ':'上の対応のページ'}）
${JSON.stringify(own)}`
    :`# このページで詳しく書く要素（対象モジュール${p.module}「${p.label}」。${SRC}）
${JSON.stringify(own)}${refs.length?`

# つながりの参照（他のページが詳しく書く要素。このページでは 1 文で触れるだけにする。based_on には使ってよい）
${refGroups.join('\n\n')}`:''}`;
  const material=`# 作品の情報（参照用。書誌や著者の紹介を本文の流れに書かない）
著者=${pw.work.creators.map(c=>c.name).join('、')}

${materialNodes}

# 論証・概念のリンク
${JSON.stringify(links)}${pw.book?.fact_checks?`\n\n# 荷重のかかる事実の裏取り状態（引用なし）\n${JSON.stringify(pw.book.fact_checks)}`:""}`;
  const writeFragment=fiction?null:loadWritingFragment('write.textbook.ja.md');
  const reviewFragment=fiction?null:loadWritingFragment('review.ja.md');
  const reviewRules=[
    '# 査読の規則（事実・権利の観点。下の書き方の観点より先に従う）',
    '- 次の本文をBKG素材に照らして査読。指摘のみ。根拠のない断定/著者の主張と事実の混同/解釈の誤分類/範囲逸脱を指摘。BKGは自作の要約であり原文ではない。同じ用語・命題や自作要約の再利用だけでcopied_phraseにしない。原著や出典の写しだと根拠を示せる場合だけcopied_phrase。原著は渡されていないので未知の原文との一致を推測しない。制作方法・内部IDを読者向け本文に混ぜた節はmisclassifiedとして内容の説明へ直させる。target_idはブロックid。問題なければfindings空配列。',
    '- 書き方（文体・構成・見出し・主語など）についての指摘は type を style にする。style は書き直しの提案として記録されるだけで、未解決でも削除・公開には影響しない。上の事実・権利の問題を style にしない。',
    '- 批判・反論の出どころ（誰の批判か）を示す文は、主語についての指摘の対象にしない（出どころ自体が伝える事実のため）。',
  ].join('\n');
  return {
    fiction,writeFragment,reviewFragment,rules,
    writeStamp:writingStamp(writeFragment),
    reviewStamp:writingStamp(reviewFragment),
    write:composeWritingPrompt(rules,writeFragment,values(),`${task}\n\n${material}`),
    review:(blocks)=>composeWritingPrompt(reviewRules,reviewFragment,values(fiction?'物語の追加分析ページ（解釈・分析）':'物語以外（教科書仕立ての本の読み物）'),`# 課題
次の本文を査読する。執筆側には下の規則と素材を渡している。

## 執筆側に渡した事実の扱い・権利・領域の規則
${rules}

${task}

${material}

# 本文
${JSON.stringify(blocks)}`),
    revise:(blocks,findings,hints=[])=>composeWritingPrompt(rules,writeFragment,values(),`${task}
元の規則に従い査読の指摘を修正。自分の言葉で。指摘箇所以外の内容は保つ。修正後全文を返す。type が style の指摘は書き方の提案で、上の事実・権利の規則を崩さない範囲で直す。

${material}

# 本文
${JSON.stringify(blocks)}

# 指摘
${JSON.stringify(findings)}${writingHintsSection(hints)}`),
  };
}

/**
 * WS-7: `writingHints` (default on) adds the WA-3 / WA-4 ride-along hints to a revise call that the review already
 * caused, for the blocks targeted by its findings only (nonfiction / mixed). It never adds a call or a round.
 */
export async function writeBookPages(ctx:StageContext,opts:{slugs?:string[];writingHints?:boolean}={}):Promise<StageResult> {
  const pw=readJson<PublicWork>(ctx.workDir,'gen/projection.json',null as never);
  if (!pw.book) return {outputs:[],metrics:{},warnings:[]};
  const menu=readJson<{pages:BookMenuPage[]}>(ctx.workDir,'nkg/page_menu.json',{pages:pw.book.pages});
  const allPages:BookMenuPage[]=[{module:'B00',slug:'summary',label:'要旨（全編）'},...menu.pages.filter(p=>p.slug!=='summary').map(p=>({module:p.module,slug:p.slug,label:p.label}))];
  const pages=[{module:'B00',slug:'summary',label:'要旨（全編）'},...menu.pages].filter(p=>!opts.slugs||opts.slugs.includes(p.slug));
  const ids=new Set(pw.book.nodes.map(n=>n.id));
  const reviews:{page:string;round:number;author:string;reviewer:string;findings:RawFinding[]}[]=[];
  const advisory:{page:string;target_id:string;type:string;severity:string;evidence:string;round:number}[]=[];
  const hintLog:{page:string;round:number;check:string;block:string;sentences:number}[]=[];
  const written=await pool(pages,stageWidth('write'),async(p)=>{
    const own=p.module==='B00'?pw.book!.nodes:pw.book!.nodes.filter(n=>n.module===p.module);
    const related=new Set(pw.book!.edges.filter(e=>own.some(n=>n.id===e.from||n.id===e.to)).flatMap(e=>[e.from,e.to]));
    const nodes=pw.book!.nodes.filter(n=>own.includes(n)||related.has(n.id));
    const materialIds=new Set(nodes.map(n=>n.id));
    const links=pw.book!.edges.filter(e=>materialIds.has(e.from)&&materialIds.has(e.to));
    if(!nodes.length) return {...p,blocks:[]};
    const pr=bookPagePrompts(pw,p,allPages,nodes,links);
    let blocks=(await ctx.haiku.call({task:`s3.book.${p.slug}`,jobId:ctx.jobId,prompt:pr.write,schema:BOOK_WRITE_SCHEMA,timeoutMs:240_000,writing:pr.writeStamp})).output as {blocks:DraftBlock[]};
    let unresolved:RawFinding[]=[];
    let lastRound=0;
    for(let round=1;round<=2;round++){
      const result=await ctx.luna.call({task:`s3.book.review.${p.slug}`,tools:'none',jobId:ctx.jobId,timeoutMs:pw.work.genres.includes('specialist')?600_000:180_000,schema:STYLE_FINDINGS_SCHEMA,prompt:pr.review(blocks),writing:pr.reviewStamp});
      unresolved=(result.output as {findings:RawFinding[]}).findings??[];
      lastRound=round;
      reviews.push({page:p.slug,round,author:'haiku',reviewer:'luna',findings:unresolved});
      if(!unresolved.length)break;
      // WS-7 ride-along: only on this already-happening revise call, only for the blocks its findings target
      const hints=opts.writingHints===false||pr.fiction?[]:bookHints(p.slug,blocks.blocks,nodes,unresolved);
      for(const h of hints) hintLog.push({page:p.slug,round,check:h.check,block:h.block,sentences:h.sentences.length});
      blocks=(await ctx.haiku.call({task:`s3.book.revise.${p.slug}`,jobId:ctx.jobId,timeoutMs:240_000,schema:BOOK_WRITE_SCHEMA,prompt:pr.revise(blocks,unresolved,hints),writing:pr.writeStamp})).output as {blocks:DraftBlock[]};
    }
    // C-2: unresolved copied_phrase → the block is dropped. WS-5 (G-1): style findings never drop a block; recorded as advisory.
    const copied=new Set(unresolved.filter(f=>f.type==='copied_phrase').map(f=>f.target_id));
    for(const f of unresolved) if(isAdvisoryOnly(f.type)&&!copied.has(f.target_id)) advisory.push({page:p.slug,target_id:f.target_id,type:f.type,severity:f.severity,evidence:f.evidence,round:lastRound});
    const valid=blocks.blocks.filter(b=>!copied.has(b.id)).flatMap((b,i)=>{
      // Each section cites nodes of its own stance; analysis can reason over any eligible node.
      const basis=b.based_on.filter(id=>ids.has(id)&&materialIds.has(id)&&(b.stance==='harness_interpretation'||pw.book!.nodes.find(n=>n.id===id)?.stance===b.stance));
      if(!basis.length)return [];
      return [{id:`book_${p.slug.replaceAll('-','_')}_${i+1}`,heading:b.heading,paragraphs:b.paragraphs,based_on:basis,spoiler:'none' as const,epistemic:b.stance==='harness_interpretation'?'sfsh_analysis' as const:'canon' as const,stance:b.stance}];
    });
    return {...p,blocks:valid};
  });
  const all=opts.slugs?readJson<NonNullable<PublicWork["book"]>["pages"]>(ctx.workDir,"gen/book_pages.json",[]).map(p=>written.find(n=>n.slug===p.slug)??p):written;
  const priorFile=opts.slugs?readJson<{rounds?:{page:string;findings?:RawFinding[]}[];advisory?:{page:string}[]}>(ctx.workDir,"gen/reviews/book.json",{rounds:[]}):{rounds:[],advisory:[]};
  const prior=(priorFile.rounds??[]).filter(r=>!opts.slugs!.includes(r.page));
  const priorAdvisory=(priorFile.advisory??[]).filter(a=>!opts.slugs!.includes(a.page));
  const priorHints=((priorFile as {writing_hints?:{page:string}[]}).writing_hints??[]).filter(a=>!opts.slugs?.includes(a.page));
  const rounds=[...prior,...reviews];
  // Review summary (reviewSummary.ts) reads status_counts.disputed: the same per-target count as before, without style findings.
  const disputed=new Set(rounds.flatMap(r=>(r.findings??[]).filter(f=>!isAdvisoryOnly(f.type)).map(f=>String(f.target_id)))).size;
  return {outputs:[writeJson(ctx.workDir,'gen/book_pages.json',all),writeJson(ctx.workDir,'gen/reviews/book.json',{authored_by:'haiku',reviewed_by:'luna',rounds,status_counts:{disputed},advisory:[...priorAdvisory,...advisory],...(opts.writingHints===false?{}:{writing_hints:[...priorHints,...hintLog]})}),writeJson(ctx.workDir,'gen/book_write_report.json',{pages:all.map(p=>({slug:p.slug,blocks:p.blocks.length,chars:p.blocks.reduce((n,b)=>n+b.paragraphs.join('').length,0)})),empty_pages:all.filter(p=>!p.blocks.length).map(p=>p.slug)})],metrics:{book_pages:written.length},warnings:written.filter(p=>!p.blocks.length).map(p=>`BKG ${p.label}: 公開根拠不足で本文未掲載`)};
}

/** WS-7: WA-3 / WA-4 own hints for the draft blocks targeted by the findings (material = this page's BKG nodes). */
function bookHints(slug:string,blocks:DraftBlock[]|undefined,nodes:PublicBookNode[],findings:RawFinding[]):WritingHint[]{
  try{
    const wa:WaBlock[]=(blocks??[]).map((b,i)=>({group:'book',chapter:`book/${slug}`,block:b.id,path:`blocks[${i}]`,heading:b.heading??null,paragraphs:Array.isArray(b.paragraphs)?b.paragraphs:[]}));
    return writingHints(wa,nodes.flatMap(n=>[n.label,n.summary??'']),findings.map(f=>String(f.target_id)));
  }catch{
    return [];
  }
}
