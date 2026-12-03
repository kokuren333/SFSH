import type { PublicWork } from '../../../site/src/public-types.ts';
import { readJson } from '../nkg/io.ts';
import { readClaims, readSources, readRawText } from '../research/researchIo.ts';
import { defaultTargets, FACTCHECK_FILE, type FactCheck, type FactCheckFile } from '../research/factcheck.ts';
import { paperProfile } from "../paper/profile.ts";
/** Paper-only integrity helper; disconnected from conform. Semantic review is advisory. */
export function checkFactChecks(workDir:string,pw:PublicWork):string[] {
  if(!paperProfile(workDir)?.factcheck)return [];
  const report=readJson<FactCheckFile|null>(workDir,FACTCHECK_FILE,null);
  const nkg=readJson<{fact_checks?:FactCheck[]}>(workDir,'nkg/nkg.json',{});
  const expected=defaultTargets(readClaims(workDir)).filter(t=>!report?.excluded.includes(t.claim_id));
  const problems:string[]=[];
  const cards=new Map(readSources(workDir).map(c=>[c.source_id,c]));
  const publicSources=new Set(pw.sources.map(s=>s.source_id));
  for(const t of expected){
    const copies=[report?.targets,nkg.fact_checks,pw.book?.fact_checks];
    if(copies.some(xs=>xs?.filter(f=>f.claim_id===t.claim_id).length!==1)){problems.push(`factcheck: 状態欠落または重複 ${t.claim_id}`);continue;}
    const saved=report?.targets.find(f=>f.claim_id===t.claim_id);
    const n=nkg.fact_checks?.find(f=>f.claim_id===t.claim_id);
    const f=pw.book?.fact_checks?.find(f=>f.claim_id===t.claim_id);
    if(!saved||!n||!f||![saved,n,f].every(f=>['verified','book_only','conflict'].includes(f.status))){problems.push(`factcheck: 状態欠落 ${t.claim_id}`);continue;}
    if(f.status!==n.status||n.status!==saved.status||JSON.stringify(f.book_source_ids)!==JSON.stringify(n.book_source_ids)||JSON.stringify(f.external_source_ids)!==JSON.stringify(n.external_source_ids)||JSON.stringify(f.book_source_ids)!==JSON.stringify(t.book_source_ids)||JSON.stringify(n.external_source_ids)!==JSON.stringify(saved.external_source_ids)||f.text!==t.text||n.text!==t.text||saved.text!==t.text){problems.push(`factcheck: 状態・表示対応不一致 ${t.claim_id}`);}
    if([...f.book_source_ids,...f.external_source_ids].some(id=>!publicSources.has(id)))problems.push(`factcheck: 表示出典欠落 ${t.claim_id}`);
    const bookSites=new Set(t.book_source_ids.map(id=>cards.get(id)?.site_key));
    const validEvidence=(n.evidence??[]).filter(e=>{const c=cards.get(e.source_id),raw=c?readRawText(workDir,c):null;return c && !bookSites.has(c.site_key) && ['T1','T2'].includes(c.tier) && raw!==null && Number.isInteger(e.offset) && Number.isInteger(e.length) && e.offset>=0 && e.length>0 && e.offset+e.length<=raw.length;});
    if(f.status!=='book_only' && (!f.external_source_ids.length||!validEvidence.length||f.external_source_ids.some(id=>!cards.has(id)||t.book_source_ids.includes(id)||!validEvidence.some(e=>e.source_id===id))))problems.push(`factcheck: 裏取り根拠なしの確認表示 ${t.claim_id}`);
  }
  // Unexpected public records could otherwise fabricate a verified badge without a target.
  for(const f of pw.book?.fact_checks??[])if(!expected.some(t=>t.claim_id===f.claim_id))problems.push(`factcheck: 対象外の確認表示 ${f.claim_id}`);
  return problems;
}
/** Wording needs semantic judgment: record as advisory, never a new model-based gate. */
export function factCheckAdvisories(pw:PublicWork):string[] {
  const pending=pw.book?.fact_checks?.filter(f=>f.status!=='verified')??[];
  if(!pending.length)return [];
  const unverifiedNumbers=new Set(pending.flatMap(f=>f.text.match(/[0-9０-９]+(?:[.．][0-9０-９]+)?/g)??[]));
  return (pw.book?.pages??[]).flatMap(p=>p.blocks.filter(b=>b.paragraphs.some(text=>/裏取り済み|検証済み|実証済み/.test(text)&&[...unverifiedNumbers].some(n=>text.includes(n)))).map(b=>`factcheck advisory: 未検証の数値を確認済みとする表現を根拠と照合する（${p.slug}/${b.id}）`));
}
