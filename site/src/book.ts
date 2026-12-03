import { mathText } from './math.ts';
import { html, type Raw } from './html.ts';
import { sourceCards, sourceFooter } from './sources.ts';
import { ttsHost, ttsSource } from './tts-host.ts';
import type { PublicWork, PublicBookNode, TextBlock } from './public-types.ts';


const verificationLabel=(status:string)=>({verified:'裏取り済み',book_only:'本の記述のみ',conflict:'外部情報と矛盾'}[status]??'本の記述のみ');
/** Deterministic labels and both source sets; no model-generated "verified" badge. */
export function factChecks(w:PublicWork):Raw|null {
  if(!w.book?.fact_checks)return null;
  const sources=(ids:string[])=>ids.map(id=>{const s=w.sources.find(s=>s.source_id===id);return s?html`<li><a href="${s.url}">${s.title}</a>（${s.tier}）</li>`:html`<li>出典未確認</li>`;});
  return html`<section class="fact-checks" aria-label="事実の裏取り状態"><h2>事実の裏取り状態</h2><p>本の記述の紹介と、独立した外部資料による確認を区別しています。未確認の数値・判断条件は、実証済みの基準として扱わないでください。</p>${w.book.fact_checks.map(f=>html`<section class="fact-check" data-verification="${f.status}"><h3>${verificationLabel(f.status)}</h3><p>${f.text}</p>${f.status==='conflict'?html`<p>外部資料との食い違いがあります。双方の適用範囲を含めて確認が必要で、どちらが正しいかは断定しません。</p>`:f.status==='book_only'?html`<p>独立した外部資料での裏取りは確認できていません。</p>`:null}<details><summary>本の記述を伝える出典</summary><ul>${sources(f.book_source_ids)}</ul></details>${f.external_source_ids.length?html`<details><summary>裏取り側の出典</summary><ul>${sources(f.external_source_ids)}</ul></details>`:null}</section>`)}</section>`;
}

export const kindLabel=(kind?:string|null):string=>({fiction:'フィクション',nonfiction:'ノンフィクション',mixed:'混合（物語と論考）'}[kind??'fiction']??'種別未確認');
export const stanceLabel=(stance:string):string=>({author_claim:'著者の主張',fact:'出典で確認した事実',harness_interpretation:'ハーネスの解釈'}[stance]??'認識区分未確認');
const node=(n:PublicBookNode)=>html`<section class="text-block prose" id="el-${n.id}"><h3>${n.label}${n.type==='Term'?`（${n.reading||'読み未確認'}）`:null}</h3><p class="element-meta">${stanceLabel(n.stance)} · 信頼度 ${n.grade}${n.section?` · ${n.section}`:''}</p>${n.type==='ChapterIssue'?html`<p>問い: ${n.question||'未確認'}</p><p>答え: ${n.answer||'公開資料では未確認'}</p>`:null}${n.summary?html`<p>${n.summary}</p>`:null}</section>`;
function prose(w:PublicWork,b:TextBlock,chapter=false):Raw {
  const nodes=w.book!.nodes.filter(n=>b.based_on.includes(n.id));
  const stance=b.stance??(b.epistemic==='sfsh_analysis'?'harness_interpretation':nodes[0]?.stance??'author_claim');
  return html`<section class="text-block prose" id="${chapter?'reading-':''}${b.id}">${b.heading?(chapter?html`<h4${ttsSource(b.heading)}>${mathText(b.heading)}</h4>`:html`<h2${ttsSource(b.heading)}>${mathText(b.heading)}</h2>`):null}${b.paragraphs.map(p=>html`<p${ttsSource(p)}>${mathText(p)}</p>`)}${w.book?.fact_checks?html`<p class="verification-note">この節は本の記述・解釈の紹介です。数値・判断条件の確認状況は「事実の裏取り状態」を参照してください。</p>`:null}<p class="element-meta" data-tts-say="${stanceLabel(stance)}">${stanceLabel(stance)} · 根拠の信頼度 ${nodes.map(n=>n.grade).sort().at(-1)??'未確認'}</p></section>`;
}
export function bookNav(w:PublicWork,prefix='./'):Raw {
  return html`<section class="essence"><h2>${w.work.kind==='mixed'?'論考として読む':w.work.kind==='nonfiction'?'この本の核心':'追加の視点'}</h2><ul class="nav-cards">${(w.book?.pages??[]).filter(p=>p.slug!=='summary').map(p=>html`<li><a class="nav-card" href="${prefix}${p.slug}/"><span class="nav-card__title">${p.label}</span><span class="nav-card__desc">論点と根拠をたどる</span></a></li>`)}</ul></section>`;
}
/** A18: reuse the selected, reviewed prose as a continuous chaptered reading. */
export function bookSummary(w:PublicWork):Raw {
  const summary=w.book?.pages.find(p=>p.slug==='summary');
  const chapters=(w.book?.pages??[]).filter(p=>p.slug!=='summary'&&p.blocks.length>0);
  return html`<article class="book-reading" aria-labelledby="book-reading-h"><h2 id="book-reading-h">要旨（全編）${w.work.kind==='mixed'?' — 論考として読む':''}</h2><p>「著者の主張」「出典で確認した事実」「ハーネスの解釈」を各節で区別しています。主張の紹介は、その主張が実証済みであることを意味しません。</p><section class="book-intro"><h3>全体の見取り図</h3>${summary?.blocks.map(b=>prose(w,b,true))??html`<p>資料の範囲では要旨を構成できませんでした。</p>`}</section>${chapters.length?html`<details class="synopsis-toc"><summary>目次（全${chapters.length}章）</summary><ol>${chapters.map((p,i)=>html`<li><a href="#reading-${p.slug}">第${i+1}章 ${p.label}</a></li>`)}</ol></details>`:null}${chapters.map((p,i)=>html`<section class="synopsis-chapter" id="reading-${p.slug}" aria-labelledby="reading-${p.slug}-h"><h3 id="reading-${p.slug}-h"><span class="synopsis-chapter__no">第${i+1}章</span>${p.label}</h3>${p.blocks.map(b=>prose(w,b,true))}</section>`)}</article>`;
}
export function bookWorkBody(w:PublicWork):Raw {
  return html`<div class="work-head"><ul class="chips"><li class="chip">書籍</li><li class="chip">${kindLabel(w.work.kind)}</li>${w.work.first_release_year?html`<li class="chip">${w.work.first_release_year}年</li>`:null}</ul><p>著者: ${w.work.creators.map(c=>c.name).join('、')} · 対象範囲: ${w.work.coverage_label}</p></div>${ttsHost(w)}${bookNav(w)}${sourceFooter("./")}${w.gaps.length?html`<details><summary>資料上の留保</summary><ul>${w.gaps.map(g=>html`<li>${g.aspect_label}: 資料不足または見解の対立</li>`)}</ul></details>`:null}${bookSummary(w)}${factChecks(w)}<p class="disclaimer">非公式・独自分析。原著本文の引用・再現はしていません。</p>`;
}
/** Connected boxes and arrows are a diagram at every width; no scaling or horizontal scroll. */
export function bookPageBody(w:PublicWork,slug:string):Raw {
  const page=w.book!.pages.find(p=>p.slug===slug)!;
  const own=w.book!.nodes.filter(n=>n.module===page.module);
  const edges=w.book!.edges.filter(e=>own.some(n=>n.id===e.from||n.id===e.to));
  const byId=new Map(w.book!.nodes.map(n=>[n.id,n]));
  const diagram=['B02','B03'].includes(page.module);
  return html`<p><a href="../">${w.work.title}</a> · ${kindLabel(w.work.kind)} · 論考として読む</p><p>対象範囲: ${w.work.coverage_label}</p>${diagram?html`<section class="book-diagram" aria-label="${page.label}"><h2>図: ${page.label}</h2><p>矢印は根拠・概念から次の論点への関係を示します。</p>${edges.map(e=>html`<div class="book-connection"><div class="book-box">${byId.get(e.from)?.label}</div><p class="book-arrow">↓ ${e.relation}（信頼度 ${e.grade}）</p><div class="book-box">${byId.get(e.to)?.label}</div></div>`)}${!edges.length?html`<p>関係の根拠が不足しているため、確認済みの論点のみを示します。</p>`:null}<details><summary>関係を一覧で読む</summary><ul>${edges.map(e=>html`<li>${byId.get(e.from)?.label} → ${e.relation} → ${byId.get(e.to)?.label}</li>`)}</ul></details></section>`:null}${page.blocks.map(b=>prose(w,b))}<section><h2>根拠となる論点</h2>${own.map(n=>node(n))}</section>${factChecks(w)}${sourceFooter("../")}<p><a href="../">本の要旨へ</a></p>`;
}
export function bookSources(w:PublicWork):Raw {
  return html`<p><a href="../">${w.work.title}</a> · ${kindLabel(w.work.kind)}</p>${sourceCards(w)}`;
}
