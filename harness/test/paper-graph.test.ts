import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runCitationGraph,GRAPH_FILE,publicCitationGraph} from '../src/paper/graph.ts';
import {CitationApi,citationCardTraceable,allowedCitationUrl} from '../src/research/fetch/citationApi.ts';
import {readJson,writeJson} from '../src/nkg/io.ts';
import {makeFixtureWork,fixtureContext} from '../src/nkg/testWork.ts';
import {fakePort} from '../src/nkg/testFixtures.ts';
import {readSources} from '../src/research/researchIo.ts';
import {assertCardsTraceable} from '../src/research/search.ts';
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'a21-graph-'));
function setup(){const dir=temp();makeFixtureWork(dir);writeJson(dir,'research/sources.json',[]);writeJson(dir,'work.json',{work_id:'paper-test',title:'Target paper',kind:'nonfiction',creators:['Alice'],genres:[],paper:{doi:'10.1234/target',arxiv_id:null,journal:null,source_ids:['s1']}});return fixtureContext(dir,fakePort('luna',()=>({items:[]})),fakePort('haiku',()=>{throw Error('never escalates')}));}
const work=(i:number,cited=i)=>({id:`https://openalex.org/W${i}`,display_name:i===1?'Target paper':`Paper ${i}`,doi:i===1?'https://doi.org/10.1234/target':`https://doi.org/10.1234/p${i}`,publication_year:2020,cited_by_count:cited,authorships:[{author:{display_name:'Alice'}}],abstract_inverted_index:{Results:[0],differ:[1]}});
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
test('A21 P2: one-hop graph ranks backward top10, forward top15, integrates traceable API sources and uses a separate budget',async()=>{
 const ctx=setup(),calls:string[]=[],budget=structuredClone(ctx.budget);
 const mock=(async(input:any,init:any)=>{const u=new URL(String(input));calls.push(u.href);assert.equal(init.headers['User-Agent'],'ResearchReader/1.0');assert.doesNotMatch(u.href,/mailto|api_key/);if(u.pathname.includes('https:'))return json({...work(1,123),referenced_works:Array.from({length:30},(_,i)=>`https://openalex.org/W${i+2}`),primary_location:{source:{display_name:'Journal'}}});if(u.searchParams.get('filter')?.startsWith('cites:')){assert.equal(u.searchParams.get('sort'),'cited_by_count:desc');assert.equal(u.searchParams.get('per_page'),'15');return json({results:Array.from({length:15},(_,i)=>work(i+100,1000-i))});}if(u.searchParams.get('filter')?.startsWith('openalex_id:'))return json({results:Array.from({length:30},(_,i)=>work(i+2))});return json(work(Number(u.pathname.split('/').at(-1)!.slice(1))));}) as typeof fetch;
 await runCitationGraph(ctx,mock);const g=publicCitationGraph(ctx.workDir)!;
 const {fixtures}=await import('../../site/fixtures/data.ts');const {checkPublicWork}=await import('../src/gen/check.ts');const pub=structuredClone(fixtures[0]);pub.paper={doi:'10.1234/target',arxiv_id:null,journal:'Journal',source_ids:['s1'],citation_graph:g};assert.deepEqual(checkPublicWork(pub),[]);
 assert.equal(g.provider,'openalex');assert.equal(g.cited_by_count,123);assert.equal(g.backward.length,10);assert.equal(g.backward[0].id,'https://openalex.org/W31');assert.equal(g.forward.length,15);assert.equal(g.api_calls,13);assert.equal(g.hops,1);assert.deepEqual(ctx.budget,budget);
 assert.ok(!JSON.stringify(g).includes('abstract'));assert.ok(readSources(ctx.workDir).every(c=>citationCardTraceable(ctx.workDir,c)));assert.deepEqual(assertCardsTraceable(ctx.workDir,[]),[]);
 assert.equal(readJson<any>(ctx.workDir,'work.json',{}).paper.journal,'Journal');
 await runCitationGraph(ctx,async()=>{throw Error('same job must not refetch')});
 const card=readSources(ctx.workDir)[0];fs.appendFileSync(path.join(ctx.workDir,card.raw_text_path),'tampered');assert.equal(citationCardTraceable(ctx.workDir,card),false);assert.ok(assertCardsTraceable(ctx.workDir,[]).length);
});
test('A21 P2: dedicated API limit stops large graphs, records partial ranking gap, no GATE_BLOCKED',async()=>{
 const ctx=setup();const mock=(async(input:any)=>{const u=new URL(String(input));if(u.pathname.includes('https:'))return json({...work(1),referenced_works:Array.from({length:2000},(_,i)=>`https://openalex.org/W${i+2}`)});if(u.searchParams.get('filter')?.startsWith('cites:'))return json({results:[work(100)]});return json({results:[work(2)]});}) as typeof fetch;
 const r=await runCitationGraph(ctx,mock);assert.equal(r.metrics.api_calls,20);assert.ok(r.warnings.some(s=>s.includes('上限')));assert.doesNotMatch(JSON.stringify(r),/GATE_BLOCKED/);
});
test('A21 P2: 401/429 outages preserve fallback gaps and do not stop normal research',async()=>{
 const ctx=setup();const r=await runCitationGraph(ctx,(async()=>json({error:'unavailable'},429)) as typeof fetch);
 const g=publicCitationGraph(ctx.workDir)!;assert.equal(g.provider,null);assert.equal(g.api_calls,2);assert.ok(r.warnings.some(s=>s.includes('フォールバック')));assert.ok(readJson<any[]>(ctx.workDir,'research/gaps.json',[]).length>=3);assert.equal(ctx.budget.searchesUsed,0);
});
test('A21 P2: Semantic Scholar fallback selects exact DOI and sorts its bounded citation pool',async()=>{
 const ctx=setup();const paper=(id:string,n:number)=>({paperId:id,title:'Target paper',authors:[{name:'Alice'}],externalIds:{DOI:'10.1234/target'},citationCount:n,year:2020,abstract:'Public abstract'});
 const r=await runCitationGraph(ctx,(async(input:any)=>{const u=new URL(String(input));if(u.hostname==='api.openalex.org')return json({},404);if(u.pathname.endsWith('/citations'))return json({data:[{citingPaper:paper('c1',2)},{citingPaper:paper('c2',50)}]});return json({...paper('root',99),references:[paper('b1',1),paper('b2',9)]});}) as typeof fetch);
 const g=publicCitationGraph(ctx.workDir)!;assert.equal(g.provider,'semantic_scholar');assert.equal(g.forward[0].id,'c2');assert.equal(g.backward[0].id,'b2');assert.equal(g.cited_by_count,99);assert.equal(r.metrics.api_calls,3);
});
test('A21 P2: API URL allowlist rejects auth parameters, redirects/private targets; failures consume request allowance',async()=>{
 for(const u of ['http://api.openalex.org/works','https://127.0.0.1/works','https://api.openalex.org/works?mailto=a@b','https://api.openalex.org/works?api_key=x','https://user@api.openalex.org/works'])assert.equal(allowedCitationUrl(u),false);
 const dir=temp();const api=new CitationApi(dir,'test',1,()=>new Date(),(async()=>json({},503)) as typeof fetch);
 await assert.rejects(api.get('https://api.openalex.org/works/W1'),/503/);assert.equal(api.used,1);await assert.rejects(api.get('https://api.openalex.org/works/W1'),/budget exhausted/);
});
test('A21 P2: ambiguous title/author and mismatched DOI never silently adopt the first API result',async()=>{
 const ctx=setup();await runCitationGraph(ctx,(async()=>json({...work(99),paperId:'other',externalIds:{DOI:'10.1234/other'},references:[]})) as typeof fetch);assert.equal(publicCitationGraph(ctx.workDir)?.provider,null);
});
test('A21 P2: bibliographic titles are proper names; generated classification prose remains in existing rights checks',async()=>{
 const {inA1Scope,authorOf}=await import('../src/check/leaves.ts');
 assert.equal(inA1Scope(['paper','citation_graph','forward',0,'title']),false);
 assert.equal(inA1Scope(['paper','citation_graph','forward',0,'recommendation']),true);
 assert.equal(inA1Scope(['paper','citation_graph','forward',0,'reason']),true);
 assert.equal(authorOf({},['paper','citation_graph','forward',0,'reason'],new Map()).author,'luna');
});
test('A21 P2: classification is reviewed by Haiku; unsupported interpretations fall back to unknown without blocking',async()=>{
 const ctx=setup();ctx.luna=fakePort('luna',()=>({items:[{id:'https://openalex.org/W2',relation:'replication',reason:'同じ方法を追試した',recommendation:'追試として読む'}]}));
 ctx.haiku=fakePort('haiku',req=>{assert.equal(req.task,'s1.paper.citations.review');return {items:[{id:'https://openalex.org/W2',supported:false,reason:'要旨は追試と述べていない'}]};});
 await runCitationGraph(ctx,(async(input:any)=>{const u=new URL(String(input));if(u.pathname.includes('https:'))return json({...work(1),referenced_works:['https://openalex.org/W2']});if(u.searchParams.get('filter')?.startsWith('cites:'))return json({results:[]});if(u.searchParams.has('filter'))return json({results:[work(2)]});return json(work(2));}) as typeof fetch);
 assert.equal(publicCitationGraph(ctx.workDir)?.backward[0].relation,'unknown');assert.equal(readJson<any>(ctx.workDir,'research/citation_review.json',null).reviewed_by,'haiku');
});
