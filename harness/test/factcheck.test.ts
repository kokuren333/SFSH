import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { claimKinds,defaultTargets,applyDecisions,runFactcheck,FACTCHECK_FILE,type FactCheck } from '../src/research/factcheck.ts';
import { checkFactChecks } from '../src/check/factcheck.ts';
import { fixtureClaims,makeFixtureWork,fixtureContext,WORK_SOURCES } from '../src/nkg/testWork.ts';
import { fakePort } from '../src/nkg/testFixtures.ts';
import { fixtures } from '../../site/fixtures/data.ts';
import { factChecks } from '../../site/src/book.ts';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'sfsh-p3-'));
function setup(){const dir=tmp();makeFixtureWork(dir);const file=path.join(dir,"work.json");const work=JSON.parse(fs.readFileSync(file,"utf8"));work.kind="nonfiction";work.paper={doi:"10.1234/test",arxiv_id:null,journal:null,source_ids:["s1"]};fs.writeFileSync(file,JSON.stringify(work));return dir;}
const noCall=fakePort('luna',()=>{throw Error('unexpected model call');});
test('P3 first pass limits candidates to numeric/criteria/branch/dosage, excludes bibliography',()=>{
 for(const text of ['閾値は5です','診断基準で分類します','条件によって分岐します','投与量と禁忌を確認します'])assert.ok(claimKinds({text,aspects:['B02']}).length);
 assert.deepEqual(claimKinds({text:'2020年出版 全20章',aspects:['bibliographic']}),[]);
 assert.deepEqual(claimKinds({text:'概念のつながりを解説します',aspects:['B03']}),[]);
});
test('P3 all candidates default to book_only; model omissions preserve state; final model excludes non-load-bearing',()=>{
 const cs=fixtureClaims().slice(2,5);cs.forEach(c=>c.text='診断基準 5');const targets=defaultTargets(cs);assert.equal(targets.length,3);assert.ok(targets.every(t=>t.status==='book_only'));
 const result=applyDecisions(targets,[{claim_id:targets[0]!.claim_id,load_bearing:false,status:'book_only',evidence:[]}],setup());assert.equal(result.targets.length,2);assert.equal(result.excluded.length,1);
});
test('P3 verified and conflicting facts need independent upper-tier fetched evidence; same source, weak, invalid offsets fall back',()=>{
 const dir=setup();fs.mkdirSync(path.join(dir,'research/raw'),{recursive:true});fs.writeFileSync(path.join(dir,'research/raw/ext.txt'),'適用条件が5の場合です。');
 fs.writeFileSync(path.join(dir,'research/sources.json'),JSON.stringify([...WORK_SOURCES,{...WORK_SOURCES[0],source_id:'ext',site_key:'authority.example',tier:'T1',raw_text_path:'research/raw/ext.txt'}]));
 for(const status of ['verified','conflict'] as const){const targets=defaultTargets([{...fixtureClaims()[2]!,text:'診断基準5',source_ids:['s1']}]);const result=applyDecisions(targets,[{claim_id:targets[0]!.claim_id,load_bearing:true,status,evidence:[{source_id:'ext',offset:0,length:5}]}],dir);assert.equal(result.targets[0]!.status,status);assert.deepEqual(result.targets[0]!.external_source_ids,['ext']);}
 for(const evidence of [[{source_id:'s1',offset:0,length:1}],[{source_id:'ext',offset:1000,length:1}],[{source_id:'s3',offset:0,length:1}]]){const targets=defaultTargets([{...fixtureClaims()[2]!,text:'診断基準5',source_ids:['s1']}]);assert.equal(applyDecisions(targets,[{claim_id:targets[0]!.claim_id,load_bearing:true,status:'verified',evidence}],dir).targets[0]!.status,'book_only');}
});
test('P3 three states render labels, both sources and conflict reservation without quotations',()=>{
 const w=structuredClone(fixtures[0]!);w.book={nodes:[],edges:[],pages:[],fact_checks:['verified','book_only','conflict'].map((status,i)=>({claim_id:`c${i}`,text:'基準値は5です',status:status as FactCheck['status'],book_source_ids:[w.sources[0]!.source_id],external_source_ids:status==='book_only'?[]:[w.sources[0]!.source_id]}))};
 const h=factChecks(w)!.__raw;for(const label of ['裏取り済み','本の記述のみ','外部情報と矛盾','断定しません','裏取り側の出典'])assert.ok(h.includes(label));assert.equal((h.match(/data-verification=/g)??[]).length,3);assert.ok(!h.includes('<blockquote'));
});
test('Paper integrity helper detects any missing status across report/NKG/public and unsupported verified numeric display',()=>{
 const dir=setup();const claim={...fixtureClaims()[2]!,text:'診断基準は5',source_ids:['s1']};fs.writeFileSync(path.join(dir,'research/claims.json'),JSON.stringify([claim]));const targets=defaultTargets([claim]);const w=structuredClone(fixtures[0]!);w.sources=[{...w.sources[0]!,source_id:'s1'}];w.book={nodes:[],edges:[],pages:[],fact_checks:targets};
 fs.mkdirSync(path.join(dir,'nkg'));fs.writeFileSync(path.join(dir,FACTCHECK_FILE),JSON.stringify({targets,excluded:[]}));fs.writeFileSync(path.join(dir,'nkg/nkg.json'),JSON.stringify({fact_checks:targets}));assert.deepEqual(checkFactChecks(dir,w),[]);
 w.book.fact_checks=[];assert.match(checkFactChecks(dir,w).join(),/状態欠落/);w.book.fact_checks=structuredClone(targets);w.book.fact_checks[0]!.status='verified';assert.match(checkFactChecks(dir,w).join(),/裏取り根拠なし|不一致/);
});
test('P3 factcheck persists book_only on model failure and still covers every candidate',async()=>{
 const dir=setup();const claim={...fixtureClaims()[2]!,text:'用量5mg',source_ids:['s1']};fs.writeFileSync(path.join(dir,'research/claims.json'),JSON.stringify([claim]));
 const ctx=fixtureContext(dir,noCall,fakePort('haiku',()=>{throw Error('unavailable');}));ctx.budget.searchesUsed=ctx.budget.limits.searches;
 const result=await runFactcheck(ctx,{searches:0,fetches:0});const saved=JSON.parse(fs.readFileSync(path.join(dir,FACTCHECK_FILE),'utf8'));
 assert.equal(saved.targets.length,1);assert.equal(saved.targets[0].status,'book_only');assert.equal(result.metrics.targets,1);assert.equal(result.metrics.book_only,1);assert.equal(result.warnings.length,1);
});
test('P3 NKG schema and public projection retain all three states and sources but never raw evidence',async()=>{
 const {fixtureNkg}=await import('../src/nkg/testFixtures.ts');const {validateNkg}=await import('../src/nkg/validate.ts');const {buildProjection}=await import('../src/gen/project.ts');const {checkPublicWork}=await import('../src/gen/check.ts');
 const nkg=fixtureNkg();nkg.work.kind='nonfiction';nkg.work.medium='book';const ids=nkg.sources.map(s=>s.source_id);
 nkg.fact_checks=['verified','book_only','conflict'].map((status,i)=>({claim_id:`c${i}`,text:'数値基準5',kinds:['numeric'],status:status as FactCheck['status'],book_source_ids:[ids[0]!],external_source_ids:status==='book_only'?[]:[ids[1]!],evidence:status==='book_only'?[]:[{source_id:ids[1]!,offset:0,length:3}]}));
 const validation=validateNkg(nkg);assert.equal(validation.ok,true,validation.errors.join('\n'));
 const {projection}=buildProjection({nkg,validation,cards:[],work:null,tags:[],genreVocab:[]});assert.deepEqual(checkPublicWork(projection),[]);
 assert.equal(projection.book!.fact_checks!.length,3);assert.equal(projection.book!.fact_checks![0]!.status,'verified');assert.ok(!JSON.stringify(projection.book!.fact_checks).includes('offset'));for(const id of ids.slice(0,2))assert.ok(projection.sources.some(s=>s.source_id===id));
});

test('P3 quotation checks cover verification prose with its Luna authorship; metadata is not generated prose',async()=>{
 const {inA1Scope,authorOf}=await import('../src/check/leaves.ts');const p=['book','fact_checks',0,'text'];assert.equal(inA1Scope(p),true);assert.equal(authorOf({},p,new Map()).author,'luna');for(const key of ['claim_id','status','book_source_ids','external_source_ids'])assert.equal(inA1Scope(['book','fact_checks',0,key]),false);
});

test('Paper integrity helper rejects duplicate badges and preserves the original book-side source set',()=>{
 const dir=setup();const claim={...fixtureClaims()[2]!,text:'診断基準5',source_ids:['s1']};fs.writeFileSync(path.join(dir,'research/claims.json'),JSON.stringify([claim]));const targets=defaultTargets([claim]);const w=structuredClone(fixtures[0]!);w.sources=[{...w.sources[0]!,source_id:'s1'}];w.book={nodes:[],edges:[],pages:[],fact_checks:structuredClone(targets)};
 fs.mkdirSync(path.join(dir,'nkg'));fs.writeFileSync(path.join(dir,FACTCHECK_FILE),JSON.stringify({targets,excluded:[]}));fs.writeFileSync(path.join(dir,'nkg/nkg.json'),JSON.stringify({fact_checks:targets}));
 w.book.fact_checks!.push({...targets[0]!,status:'verified'});assert.match(checkFactChecks(dir,w).join(),/重複/);w.book.fact_checks=structuredClone(targets);w.book.fact_checks[0]!.book_source_ids=[];assert.match(checkFactChecks(dir,w).join(),/不一致/);
});
