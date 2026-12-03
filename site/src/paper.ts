import { html,type Raw } from './html.ts';
import { mathText } from './math.ts';
import { ttsHost,ttsSource } from './tts-host.ts';
import { sourceFooter } from './sources.ts';
import type { PublicWork,TextBlock } from './public-types.ts';
const stance=(s:string)=>s==='harness_interpretation'?'ハーネスの解釈':s==='fact'?'出典で確認した事実':'著者の報告';
function prose(b:TextBlock):Raw {return html`<section class="text-block prose"><h3${ttsSource(b.heading??'')}>${mathText(b.heading??'')}</h3><p class="element-meta" data-tts-say="${stance(b.stance??'')}">${stance(b.stance??'')}</p>${b.paragraphs.map(p=>html`<p${ttsSource(p)}>${mathText(p)}</p>`)}</section>`;}
/** Paper reading is complete on the work page. Lower routes are optional detail. */
export function paperWorkBody(w:PublicWork):Raw {
 const summary=w.book?.pages.find(p=>p.slug==='summary');
 return html`<div class="work-head"><ul class="chips"><li class="chip">論文</li>${w.work.first_release_year?html`<li class="chip">${w.work.first_release_year}年</li>`:null}</ul></div>${ttsHost(w)}<section class="essence"><h2>論文の核心</h2><p>問いから方法・結果・限界、先行研究とその後の展開までをたどります。</p></section>${sourceFooter('./')}${w.gaps.length?html`<details><summary>資料上の留保</summary><ul>${w.gaps.map(g=>html`<li>${g.aspect_label}: ${g.reason}</li>`)}</ul></details>`:null}<article class="book-reading"><h2>要旨と6つの問い</h2>${summary?.blocks.map(prose)??html`<p>要旨は公開資料では未確認です。</p>`}${(w.book?.pages??[]).filter(p=>p.slug!=='summary').map(p=>html`<section class="synopsis-chapter" id="reading-${p.slug}"><h2>${p.label}</h2>${p.blocks.length?p.blocks.map(prose):html`<p>公開資料では未確認です。</p>`}</section>`)}</article><section class="fact-checks"><h2>著者の報告と裏取り済みの区別</h2><p>単一論文の結果は原則として「著者の報告」です。同じ研究の抄録・本文での一致は独立した裏取りを意味しません。</p>${(w.book?.fact_checks??[]).map(f=>html`<section data-verification="${f.status}"><h3>${f.status==='verified'?'裏取り済み':f.status==='conflict'?'外部情報と矛盾':'著者の報告（独立検証未確認）'}</h3><p>${mathText(f.text)}</p></section>`)}</section><section><h2>書誌情報</h2><p>著者: ${w.work.creators.map(c=>c.name).join('、')}／掲載誌: ${w.paper?.journal??'未確認'}／年: ${w.work.first_release_year??'未確認'}／DOI: ${w.paper?.doi??'未確認'}${w.paper?.arxiv_id?`／arXiv: ${w.paper.arxiv_id}`:''}</p></section>${sourceFooter('./')}<p class="disclaimer">非公式・独自分析。原文・図表の転載はしていません。</p>`;
}
