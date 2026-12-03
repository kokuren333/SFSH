import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import { identifyPaper,paperInput,paperProfile } from '../src/paper/profile.ts';
import { PAPER_MENU,PAPER_QUESTIONS } from '../src/paper/menu.ts';
import { selectModules } from '../src/nkg/modules.ts';
import { makeFixtureWork,fixtureContext } from '../src/nkg/testWork.ts';
import { fakePort,fixtureNkg,fixtureMeta } from '../src/nkg/testFixtures.ts';
import { validateNkg } from '../src/nkg/validate.ts';
import { buildProjection } from '../src/gen/project.ts';
import {checkPublicWork,forbiddenContent} from '../src/gen/check.ts';
import { bookPagePrompts } from '../src/gen/book.ts';
import { paperWorkBody } from '../../site/src/paper.ts';
import type {SourceCard} from '../src/research/types.ts';
const identity={doi:'10.1234/example',arxiv_id:null,journal:'Test Journal',source_ids:['s1']};
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'a21-paper-'));
test('A21 P1: DOI, URL and arXiv inputs; existing evidence identifies papers, book reference alone does not',()=>{
 for(const s of ['10.1234/example','https://doi.org/10.1234/example','arXiv:1706.03762','https://arxiv.org/abs/1706.03762'])assert.ok(paperInput(s,null));
 const sources=[{card:{source_id:'s1',url:'https://journal.example/paper'} as SourceCard,text:'Abstract DOI: 10.1234/example'}];
 assert.equal(identifyPaper('title',null,{kind:'nonfiction',medium:'book'},sources),null);
 assert.equal(identifyPaper('title',null,{kind:'nonfiction',medium:'other'},sources)?.doi,'10.1234/example');
 assert.equal(identifyPaper('10.1234/example',null,{kind:'fiction',medium:'other'},sources),null);
});
test('A21 P1: independent P modules do not require specialist, expanded budgets or model escalation',async()=>{
 const dir=temp();makeFixtureWork(dir);const f=path.join(dir,'work.json');fs.writeFileSync(f,JSON.stringify({...JSON.parse(fs.readFileSync(f,'utf8')),kind:'nonfiction',paper:identity}));
 const no=fakePort('luna',()=>{throw Error('no model needed')});const ctx=fixtureContext(dir,no,fakePort('haiku',()=>({})));
 const budget=structuredClone(ctx.budget);await selectModules(ctx);
 const ms=JSON.parse(fs.readFileSync(path.join(dir,'nkg/module_selection.json'),'utf8'));
 assert.deepEqual(ms.module_selection.map((m:{module:string})=>m.module),PAPER_MENU.map(m=>m.module));
 assert.ok(paperProfile(dir)?.factcheck);assert.deepEqual(ctx.budget,budget);
});
test('A21 P1: paper NKG projects independent modules and top reading retains exact numbers, six questions and source mapping',()=>{
 const nkg=fixtureNkg();nkg.work.kind='nonfiction';nkg.work.genres=[];nkg.nodes=PAPER_MENU.map(m=>({id:'a_'+m.module.toLowerCase(),type:m.type,module:m.module,label:m.label,summary:'n=12、p=0.0100、95% CI 1.20–2.30',stance:'author_claim' as const,section:'方法',based_on:[],meta:fixtureMeta(['s000000001'])}));nkg.edges=[];
 nkg.work.module_selection=PAPER_MENU.map(m=>({module:m.module,enabled:true,weight:1,reason:'論文'}));
 const validation=validateNkg(nkg);assert.equal(validation.ok,true,validation.errors.join('\n'));
 const {projection:pw}=buildProjection({nkg,validation,cards:[],work:{paper:identity},tags:[],genreVocab:[]});
 assert.deepEqual(checkPublicWork(pw),[]);assert.deepEqual(forbiddenContent(pw),[]);assert.equal(pw.book?.nodes.length,8);assert.equal(pw.paper?.doi,identity.doi);
 const summary={module:'B00',slug:'summary',label:'要旨'};const pr=bookPagePrompts(pw,summary,[summary,...pw.book!.pages],pw.book!.nodes,[]);
 for(const q of PAPER_QUESTIONS)assert.ok(pr.write.includes(q));assert.match(pr.write,/換算・丸め/);
 pw.book!.pages.push({...summary,blocks:PAPER_QUESTIONS.map((heading,i)=>({id:'b'+i,heading,paragraphs:['n=12、p=0.0100、95% CI 1.20–2.30'],stance:'author_claim',based_on:['a_p03'],spoiler:'none',epistemic:'canon'}))});
 const html=paperWorkBody(pw).__raw;for(const q of PAPER_QUESTIONS)assert.ok(html.includes(q));assert.ok(html.includes('p=0.0100'));assert.match(html,/著者の報告/);assert.match(html,/掲載誌: Test Journal/);
});
test('A21 P1: old and main parsers actually read extended profile and source tier JSON',async()=>{
 for(const revision of ['2096049','e178f8f']){
 const dir=temp();execFileSync('git',['archive',revision],{stdio:['ignore',fs.openSync(path.join(dir,'code.tar'),'w'),'pipe']});execFileSync('tar',['xf',path.join(dir,'code.tar'),'-C',dir]);fs.symlinkSync(path.resolve('node_modules'),path.join(dir,'node_modules'));
 const code=`import {loadGenreProfiles,expandProfiles} from ${JSON.stringify(path.join(dir,'harness/src/nkg/modules.ts'))};import {loadSourceTiers,resolveTier} from ${JSON.stringify(path.join(dir,'harness/src/research/fetch/tiers.ts'))};import fs from 'node:fs';const p=loadGenreProfiles(${JSON.stringify(path.resolve('harness/config/genre_profiles.json'))});for(const k of Object.keys(p.profiles))expandProfiles([k],p);const t=loadSourceTiers(JSON.parse(fs.readFileSync(${JSON.stringify(path.resolve('harness/config/source_tiers.json'))},'utf8')));if(resolveTier('https://pmc.ncbi.nlm.nih.gov/x',{},t).tier!=='T1')throw Error('tier');`;
 execFileSync(process.execPath,['--input-type=module','-e',code]);
 if(revision==='e178f8f'){
  const baseline=await import(path.join(dir,'harness/src/job/runner.ts'));
  const current=await import('../src/job/runner.ts');
  assert.deepEqual(current.STAGES,baseline.STAGES);
  const now=()=>new Date('2026-12-03T00:00:00Z');
  const input={jobId:'20990101-0001',workQuery:'test',mediumHint:null,rangeRaw:'全体'};
  assert.deepEqual(current.newJobState(input,now()),baseline.newJobState(input,now()));
  // Compare every persisted state and executed stage with main, without model/network calls.
  for(const kind of ['fiction','nonfiction']){
   const workDir=path.join(dir,'works','fixture');makeFixtureWork(workDir);
   const file=path.join(workDir,'work.json');const work=JSON.parse(fs.readFileSync(file,'utf8'));work.kind=kind;fs.writeFileSync(file,JSON.stringify(work));
   const runs=[];
   for(const runner of [baseline,current]){
    const st=runner.newJobState(input,now());st.work_id='fixture';st.stages.identify.status='done';
    const states:unknown[]=[],called:string[]=[];
    const no=fakePort('luna',()=>{throw Error('unexpected model call');});
    const overrides=Object.fromEntries([...current.STAGES,'factcheck'].filter(s=>s!=='identify').map(s=>[s,async()=>{called.push(s);return {outputs:[],metrics:{},warnings:[]};}]));
    await runner.runJob(st,{worksDir:path.join(dir,'works'),jobsDir:path.join(dir,'jobs'),luna:no,haiku:no,fetcher:{fetchAll:async()=>{throw Error('unexpected network');}},stageOverrides:overrides,now,onState:(state:unknown)=>states.push(JSON.parse(JSON.stringify(state, (key,value)=>key==='duration_ms'?null:value)))});
    runs.push({states,called});
   }
   assert.deepEqual(runs[1],runs[0],kind+' stage/state regression');
   assert.ok(!runs[1].called.includes('factcheck'));
  }
 }

 }
});
test('A21 paper stage chain: reviewed P drafts survive assembly with missing modules recorded as gaps',async()=>{
 const {buildPhases,buildFactLayer,assembleNkg}=await import('../src/nkg/build.ts');
 const {fillGroup,mNode}=await import('../src/nkg/testFixtures.ts');
 const dir=temp();makeFixtureWork(dir);const w=readWorkFixture(dir);writeWorkFixture(dir,{...w,kind:'nonfiction',genres:[],paper:identity});
 const luna=fakePort('luna',req=>fillGroup(req.schema,{researchdesign:[mNode({id:'design01',label:'比較実験',summary:'二群を比較して差を評価します。',section:'方法',stance:'author_claim',claim_refs:['c0002']})],paperresult:[mNode({id:'result01',label:'主要結果',summary:'n=12、p=0.0100。',section:'結果',stance:'author_claim',claim_refs:['c0002']})]}));
 const ctx=fixtureContext(dir,luna,fakePort('haiku',()=>({findings:[]})));
 await selectModules(ctx);await buildPhases(ctx);await buildFactLayer(ctx);await assembleNkg(ctx);
 const nkg=JSON.parse(fs.readFileSync(path.join(dir,'nkg/nkg.json'),'utf8'));
 assert.equal(validateNkg(nkg).ok,true);assert.equal(nkg.nodes.find((n:any)=>n.type==='PaperResult')?.meta.review,'agreed');assert.ok(nkg.gaps.some((g:any)=>g.module==='P02'));
});
function readWorkFixture(dir:string){return JSON.parse(fs.readFileSync(path.join(dir,'work.json'),'utf8'));}
function writeWorkFixture(dir:string,w:unknown){fs.writeFileSync(path.join(dir,'work.json'),JSON.stringify(w));}
test('A21 paper identity keeps DOI through claim extraction/review without changing ordinary book prompts',async()=>{
 const {workIdentityText,workLine}=await import('../src/research/prompts/common.ts');
 const base={title:'Title',medium:'other',creators:['A'],first_release:'2020'};
 assert.match(workIdentityText({...base,paper:identity},'extract'),/10\.1234\/example/);
 assert.match(workIdentityText({...base,paper:identity},'review'),/別論文/);
 assert.match(workLine({...base,paper:identity}),/正規OA全文/);
 assert.doesNotMatch(workIdentityText(base,'extract'),/論文識別子/);
});
test('A21 paper DOI handling preserves identifiers and does not classify monograph DOIs as papers',async()=>{
 const {doiFrom}=await import('../src/paper/profile.ts');
 assert.equal(doiFrom('https://doi.org/10.1234%2Fexample'),'10.1234/example');
 assert.equal(doiFrom('(DOI: 10.1234/example)'),'10.1234/example');
 const sources=[{card:{source_id:'s1',url:'https://publisher.example/book'} as SourceCard,text:'Book ISBN 123456 DOI: 10.1234/book'}];
 assert.equal(identifyPaper('10.1234/book',null,{kind:'nonfiction',medium:'book'},sources),null);
});
test('A21 six-question reading reuses reviewed method detail if the model omits an overview answer, without new calls',async()=>{
 const {completePaperQuestions}=await import('../src/paper/questions.ts');
 const block={id:'method1',heading:'方法',paragraphs:['対象群を比較します。'],based_on:['method_node'],spoiler:'none' as const,epistemic:'canon' as const,stance:'author_claim' as const};
 const pages=[{module:'B00',slug:'summary',label:'要旨',blocks:[]},{module:'P01',slug:'research-design',label:'研究デザイン',blocks:[block]}];
 const fixed=completePaperQuestions(pages);const answer=fixed[0].blocks.find(b=>b.heading===PAPER_QUESTIONS[2]);assert.deepEqual(answer?.paragraphs,block.paragraphs);assert.deepEqual(answer?.based_on,block.based_on);assert.equal(pages[0].blocks.length,0);assert.deepEqual(completePaperQuestions(fixed),fixed);
});
