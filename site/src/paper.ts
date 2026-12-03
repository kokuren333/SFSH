import { html,type Raw } from './html.ts';
import { mathText } from './math.ts';
import { ttsHost,ttsSource } from './tts-host.ts';
import { sourceFooter } from './sources.ts';
import { stanceLabel } from './book.ts';
import type { PublicWork,PublicBookNode,PublicFactCheck,TextBlock,CitationPaper } from './public-types.ts';
const stance=(s:string)=>s==='harness_interpretation'?'ハーネスの解釈':s==='fact'?'出典で確認した事実':'著者の報告';
function prose(b:TextBlock,level:2|3=3):Raw {const h=b.heading?(level===2?html`<h2${ttsSource(b.heading)}>${mathText(b.heading)}</h2>`:html`<h3${ttsSource(b.heading)}>${mathText(b.heading)}</h3>`):null;return html`<section class="text-block prose">${h}<p class="element-meta" data-tts-say="${stance(b.stance??'')}">${stance(b.stance??'')}</p>${b.paragraphs.map(p=>html`<p${ttsSource(p)}>${mathText(p)}</p>`)}</section>`;}
const relationLabels:Record<string,string>={foundation:'方法・基盤の継承',reception:'受容',replication:'追試',criticism:'批判',development:'発展',unknown:'内容未確認'};
const biblio=(w:PublicWork)=>html`<p>著者: ${w.work.creators.map(c=>c.name).join('、')} · 掲載誌: ${w.paper?.journal??'未確認'} · 年: ${w.work.first_release_year??'未確認'} · DOI: ${w.paper?.doi??'未確認'}${w.paper?.arxiv_id?` · arXiv: ${w.paper.arxiv_id}`:''}</p>`;
/** Detail layer: the full citation graph lives on the research-position subpage, not on the top page. */
function graphFull(w:PublicWork):Raw|null {
 const g=w.paper?.citation_graph;if(!g)return null;
 const papers=(list:CitationPaper[])=>list.map(p=>html`<section><h4>${p.title}（${p.year??'年未確認'}）</h4><p>${p.authors.slice(0,6).join('、')+(p.authors.length>6?' ほか':'')}</p><p>要旨に基づく分類（解釈）: ${relationLabels[p.relation]??'内容未確認'}。${p.reason}</p><p>次に読む理由: ${p.recommendation}</p><p>被引用数: ${p.cited_by_count}。DOI: ${p.doi??'未確認'}</p></section>`);
 return html`<section class="citation-graph"><h2>引用グラフ（全件）</h2><p>${g.selection} 前後とも1ホップです。</p><p>被引用総数: ${g.cited_by_count??'未取得'}（${g.provider??'API未同定'}、取得時点）</p><h3>何の上に立つか（後方）</h3>${g.backward.length?papers(g.backward):html`<p>引用APIでは未確認です。通常調査で確認できた内容は6問の読み物に示します。</p>`}<h3>その後どうなったか（前方）</h3>${g.forward.length?papers(g.forward):html`<p>引用APIでは未確認です。</p>`}${g.gaps.length?html`<details><summary>引用情報の留保</summary><ul>${g.gaps.map(s=>html`<li>${s}</li>`)}</ul></details>`:null}</section>`;
}
/** Top-page digest of the citation graph: counts and lead entries only; the full listing is a subpage. */
function graphDigest(w:PublicWork):Raw|null {
 const g=w.paper?.citation_graph;if(!g)return null;
 const lead=(list:CitationPaper[])=>list.slice(0,3).map(p=>html`<li>${p.title}（${p.year??'年未確認'}）— ${relationLabels[p.relation]??'内容未確認'}</li>`);
 const detail=(w.book?.pages??[]).some(p=>p.slug==='research-position');
 return html`<section class="citation-graph"><h2>研究の位置づけ（要旨）</h2><p>${g.selection}</p><p>被引用総数: ${g.cited_by_count??'未取得'}（${g.provider??'API未同定'}、取得時点）。この論文が立つ先行研究 ${g.backward.length} 件と、その後の引用 ${g.forward.length} 件をたどりました。</p>${g.backward.length?html`<h3>何の上に立つか（主要な先行研究）</h3><ul>${lead(g.backward)}</ul>`:html`<p>後方の引用は引用APIでは未確認です。</p>`}${g.forward.length?html`<h3>その後どうなったか（主要な後続研究）</h3><ul>${lead(g.forward)}</ul>`:html`<p>前方の引用は引用APIでは未確認です。</p>`}${detail?html`<p><a href="research-position/">引用グラフの全件と位置づけの根拠は「研究の位置づけ」へ</a></p>`:null}</section>`;
}
function reportedValues(w:PublicWork):Raw|null {
 const values=w.paper?.reported_values;if(!values?.length)return null;
 return html`<section class="reported-values"><h2>主要結果の数値（著者の報告・独立検証未確認）</h2>${values.map(v=>html`<section data-verification="book_only"><h3>${v.label}</h3><p>${mathText(v.value)}</p></section>`)}</section>`;
}
const factStatusLabel=(status:string)=>status==='verified'?'裏取り済み':status==='conflict'?'外部情報と矛盾':'著者の報告（独立検証未確認）';
const factItem=(f:PublicFactCheck)=>html`<section data-verification="${f.status}"><h3>${factStatusLabel(f.status)}</h3><p>${mathText(f.text)}</p></section>`;
/** Top page carries the framing, the counts and any conflicts; the full item list is folded detail. */
function factCheckSummary(w:PublicWork):Raw|null {
 const checks=w.book?.fact_checks??[];if(!checks.length)return null;
 const conflicts=checks.filter(f=>f.status==='conflict');
 const rest=checks.filter(f=>f.status!=='conflict');
 const count=(s:string)=>checks.filter(f=>f.status===s).length;
 return html`<section class="fact-checks"><h2>著者の報告と裏取り済みの区別</h2><p>単一論文の結果は原則として「著者の報告」です。同じ研究の抄録・本文での一致は独立した裏取りを意味しません。</p><p>裏取り項目は全${checks.length}件（裏取り済み ${count('verified')} 件／著者の報告 ${count('book_only')} 件／外部情報と矛盾 ${count('conflict')} 件）です。</p>${conflicts.map(factItem)}${rest.length?html`<details><summary>裏取り項目の全件（矛盾以外 ${rest.length} 件）</summary>${rest.map(factItem)}</details>`:null}</section>`;
}
const PAGE_DESC:Record<string,string>={'research-design':'問いと方法の設計の詳細','participants':'対象とサンプル数の根拠','results':'結果の詳細と根拠','statistics':'検定とモデルの詳細','limitations':'限界と批判の詳細','conclusions':'結論と適用範囲の根拠','imrad':'背景から限界までの論点をたどる','research-position':'引用グラフ全件と位置づけの根拠'};
/** Nav cards to the detail subpages, mirroring the book profile's bookNav. */
export function paperNav(w:PublicWork,prefix='./'):Raw {
 return html`<section class="essence"><h2>論文の核心</h2><p>問いから方法・結果・限界、先行研究とその後の展開までをたどります。項目ごとの詳細は下位ページにあります。</p><ul class="nav-cards">${(w.book?.pages??[]).filter(p=>p.slug!=='summary').map(p=>html`<li><a class="nav-card" href="${prefix}${p.slug}/"><span class="nav-card__title">${p.label}</span><span class="nav-card__desc">${PAGE_DESC[p.slug]??'論点と根拠をたどる'}</span></a></li>`)}</ul></section>`;
}
/**
 * Top page (Ren 2026-12-03): the complete grasp lives here alone — six-question reading on IMRaD bones,
 * headline numbers, position digest, verification summary. Detail (full prose per module, evidence nodes,
 * full citation graph) lives on the subpages, as in the book and fiction profiles.
 */
export function paperWorkBody(w:PublicWork):Raw {
 const summary=w.book?.pages.find(p=>p.slug==='summary');
 return html`<div class="work-head"><ul class="chips"><li class="chip">論文</li>${w.work.first_release_year?html`<li class="chip">${w.work.first_release_year}年</li>`:null}</ul>${biblio(w)}</div>${ttsHost(w)}${paperNav(w)}${sourceFooter('./')}${w.gaps.length?html`<details><summary>資料上の留保</summary><ul>${w.gaps.map(g=>html`<li>${g.aspect_label}: ${g.reason==='conflicting_sources'?'出典に食い違いがあります':g.reason==='out_of_coverage'?'対象範囲外です':'公開資料では未確認です'}</li>`)}</ul></details>`:null}<article class="book-reading"><h2>要旨と6つの問い</h2><p>背景・目的から方法・結果・考察へ、論文の構成（IMRaD）に沿って6つの問いに答えます。このページだけで論文の全容が把握できます。</p>${summary?.blocks.map(b=>prose(b))??html`<p>要旨は公開資料では未確認です。</p>`}</article>${reportedValues(w)}${graphDigest(w)}${factCheckSummary(w)}${sourceFooter('./')}<p class="disclaimer">非公式・独自分析。原文・図表の転載はしていません。</p>`;
}
const node=(n:PublicBookNode)=>html`<section class="text-block prose" id="el-${n.id}"><h3>${n.label}</h3><p class="element-meta">${stanceLabel(n.stance)} · 信頼度 ${n.grade}${n.section?` · ${n.section}`:''}</p>${n.summary?html`<p>${n.summary}</p>`:null}</section>`;
/** Paper detail subpage: full module prose plus the evidence layer (nodes), mirroring bookPageBody. */
export function paperPageBody(w:PublicWork,slug:string):Raw {
 const page=w.book!.pages.find(p=>p.slug===slug)!;
 const own=w.book!.nodes.filter(n=>n.module===page.module);
 return html`<p><a href="../">${w.work.title}</a> · 論文 · ${page.label}</p>${biblio(w)}${page.blocks.length?page.blocks.map(b=>prose(b,2)):html`<p>公開資料では未確認です。</p>`}${page.module==='P03'?reportedValues(w):null}${page.module==='P08'?graphFull(w):null}<section><h2>根拠となる論点</h2>${own.length?own.map(node):html`<p>根拠となる論点は確認できていません。</p>`}</section>${sourceFooter('../')}<p><a href="../">論文の要旨へ</a></p>`;
}
