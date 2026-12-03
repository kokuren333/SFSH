import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { verifyCandidates, loadSource } from '../src/research/identify/decide.ts';
import type { SourceCard } from '../src/research/types.ts';
import { selectBookModules } from '../src/nkg/bookSelection.ts';
import { SPECIALIST_MENU } from '../src/nkg/bookMenu.ts';
import { fixtureContext, makeFixtureWork } from '../src/nkg/testWork.ts';
import { fakePort, fixtureNkg, fixtureMeta } from '../src/nkg/testFixtures.ts';
import { validateNkg } from '../src/nkg/validate.ts';
import { checkPublicWork } from '../src/gen/check.ts';
import { buildProjection } from '../src/gen/project.ts';
import { fixedReadings } from '../src/kana/generate.ts';
import { bookWorkBody, bookPageBody } from '../../site/src/book.ts';
import { bookPagePrompts, writeBookPages } from '../src/gen/book.ts';
import { loadGenreProfiles, expandProfiles } from '../src/nkg/modules.ts';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'sfsh-p2-'));
test('P2 identify: specialist field requires verified nonfiction evidence; fiction and unknown retain fallback',()=>{
  const sources=new Map([['s1',loadSource({source_id:'s1',tier:'T1'} as SourceCard,'試験書は医学の専門書で研修医向けです。')]]);
  const c={title:'試験書',title_original:null,title_reading:'しけんしょ',medium:'book' as const,creators:[],first_release_year:2020,evidence:[{source_id:'s1',quote:'試験書'}],aliases_seen:[],kind:'nonfiction' as const,kind_reason:'対象読者が研修医',kind_evidence:[{source_id:'s1',quote:'医学の専門書で研修医向け'}],specialist_field:'医学'};
  assert.equal(verifyCandidates([c],sources).kept[0].specialist_field,'医学');
  assert.equal(verifyCandidates([{...c,kind:'fiction'}],sources).kept[0].specialist_field,null);
  assert.equal(verifyCandidates([{...c,kind_evidence:[]}],sources).kept[0].specialist_field,null);
  assert.equal(verifyCandidates([{...c,specialist_field:null}],sources).kept[0].kind,'nonfiction');
});
test('P2 profile: additional modules only for identified specialist; general selection stays unchanged',async()=>{
  for(const specialist of [false,true]){
    const dir=tmp();makeFixtureWork(dir);const file=path.join(dir,'work.json');const w=JSON.parse(fs.readFileSync(file,'utf8'));
    Object.assign(w,{kind:'nonfiction',genres:specialist?['specialist']:[],...(specialist?{specialist:{field:'工学',source_ids:['s1']}}:{})});fs.writeFileSync(file,JSON.stringify(w));
    const luna=fakePort('luna',()=>({choices:[{module:'B06',enabled:true,reason:'文脈を保つ',claim_refs:['c0002']}],additional_pages:[]}));
    await selectBookModules(fixtureContext(dir,luna,fakePort('haiku',()=>{throw Error('no additional call')})));
    const menu=JSON.parse(fs.readFileSync(path.join(dir,'nkg/page_menu.json'),'utf8')).pages;
    assert.equal(menu.some((p:{slug:string})=>p.slug==='author-context'),true);
    for(const m of SPECIALIST_MENU)assert.equal(menu.some((p:{module:string})=>p.module===m.module),specialist);
  }
});
test('P2 NKG to projection: glossary readings feed P1 kana and chapter map preserves stance and source mapping',async()=>{
  const nkg=fixtureNkg();nkg.work.kind='nonfiction';nkg.work.medium='book';nkg.work.genres=['specialist'];
  nkg.work.module_selection=SPECIALIST_MENU.map(m=>({module:m.module,enabled:true,weight:1,reason:'専門書'}));
  nkg.nodes=SPECIALIST_MENU.map(m=>({id:`test_${m.module.toLowerCase()}`,type:m.type,module:m.module,label:m.type==='Term'?'感染症':m.label,summary:'感染の原因を区別して判断の根拠を整理します。',section:'第1章',stance:'author_claim' as const,based_on:[],meta:fixtureMeta(['s000000001']),...(m.type==='Term'?{reading:'かんせんしょう'}:m.type==='ChapterIssue'?{question:'原因を何で区別するか',answer:'検査と観察の役割を分けます。'}:{})}));nkg.edges=[];nkg.gaps=[];
  const validation=validateNkg(nkg);assert.equal(validation.ok,true,validation.errors.join('\n'));
  assert.deepEqual(fixedReadings(nkg),[{text:'感染症',kana:'かんせんしょう'}]);
  const {projection:pw}=buildProjection({nkg,validation,cards:[],work:null,tags:[],genreVocab:[{slug:'specialist',label:'専門書'}]});
  assert.deepEqual(checkPublicWork(pw),[]);
  assert.equal(pw.book!.nodes.find(n=>n.type==='Term')!.reading,'かんせんしょう');
  const top=bookWorkBody(pw).__raw;
  assert.ok(top.indexOf('tts-host')<top.indexOf('glossary/'));assert.ok(top.indexOf('chapter-map/')<top.indexOf('<article class="book-reading"'));
  assert.match(bookPageBody(pw,'glossary').__raw,/感染症（かんせんしょう）/);
  assert.match(bookPageBody(pw,'chapter-map').__raw,/問い: 原因を何で区別するか/);
  assert.match(bookPageBody(pw,'chapter-map').__raw,/答え: 検査と観察の役割を分けます。/);
  const p=pw.book!.pages.find(p=>p.slug==='chapter-map')!;
  const prompts=bookPagePrompts(pw,p,pw.book!.pages,pw.book!.nodes,[]);
  assert.ok(prompts.writeFragment);assert.ok(prompts.reviewFragment);assert.match(prompts.write,/本文引用・会話・場面の再現なし/);
  assert.match(prompts.write,/harness_interpretation/);
  const dir=tmp();makeFixtureWork(dir);fs.mkdirSync(path.join(dir,'gen'));
  fs.writeFileSync(path.join(dir,'gen/projection.json'),JSON.stringify(pw));
  const haiku=fakePort('haiku',req=>{
    const slug=req.task.split('.').at(-1)!;
    const module=pw.book!.pages.find(p=>p.slug===slug)?.module;
    const basis=pw.book!.nodes.find(n=>n.module===module)??pw.book!.nodes[0]!;
    return {blocks:[{id:'block1',heading:'論点を区別する',paragraphs:['確認できる使われ方を整理します。'],based_on:[basis.id],stance:basis.stance}]};
  });
  await writeBookPages(fixtureContext(dir,fakePort('luna',req=>{assert.equal(req.timeoutMs,600_000);return {findings:[]};}),haiku));
  const generated=JSON.parse(fs.readFileSync(path.join(dir,'gen/book_pages.json'),'utf8'));
  for(const slug of ['chapter-map','glossary'])assert.equal(generated.find((p:{slug:string})=>p.slug===slug).blocks.length,1);

});
test('P2 legacy parser 2096049 reads every new profile without enabling unknown IDs',{skip:!fs.existsSync('/home/kokuren/SFSH-wt/a20-base/harness/src/nkg/modules.ts')},()=>{
  const parser='/home/kokuren/SFSH-wt/a20-base/harness/src/nkg/modules.ts';
  const config=path.resolve('harness/config/genre_profiles.json');
  const result=execFileSync(process.execPath,['--input-type=module','-e',`import {loadGenreProfiles,expandProfiles} from ${JSON.stringify(parser)}; const p=loadGenreProfiles(${JSON.stringify(config)}); console.log(JSON.stringify(Object.fromEntries(Object.keys(p.profiles).map(g=>[g,expandProfiles([g],p)]))));`],{encoding:'utf8'});
  const old=JSON.parse(result);const profiles=loadGenreProfiles();
  assert.deepEqual(old.specialist.enabled,profiles.always_on.slice().sort());
  for(const g of Object.keys(profiles.profiles))assert.deepEqual(old[g],expandProfiles([g],profiles));
});

test('P2 stage chain: reviewed specialized drafts survive assembly; missing modules become gaps, readings remain nullable',async()=>{
  const {buildPhases,buildFactLayer,assembleNkg}=await import('../src/nkg/build.ts');
  const {fillGroup,mNode}=await import('../src/nkg/testFixtures.ts');
  const dir=tmp();makeFixtureWork(dir);const file=path.join(dir,'work.json');
  fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),kind:'nonfiction',genres:['specialist'],specialist:{field:'医学',source_ids:['s1']}}));
  const luna=fakePort('luna',req=>req.task==='s2.book.modules'?{choices:[],additional_pages:[]}:fillGroup(req.schema,{
    term:[mNode({id:'term01',label:'感染症',reading:'かんせんしょう',summary:'感染に関する用語です。',section:'第1章',stance:'author_claim',claim_refs:['c0002']})],
    chapterissue:[mNode({id:'chapter01',question:'原因を何で区別するか',answer:null,label:'感染の原因を区別する',summary:'原因を何で区別するかという問いに、検査と観察の役割を分けて答えます。',section:'第1章',stance:'author_claim',claim_refs:['c0002']})],
  }));
  const ctx=fixtureContext(dir,luna,fakePort('haiku',()=>({findings:[]})));
  await selectBookModules(ctx);await buildPhases(ctx);await buildFactLayer(ctx);await assembleNkg(ctx);
  const nkg=JSON.parse(fs.readFileSync(path.join(dir,'nkg/nkg.json'),'utf8'));
  assert.equal(validateNkg(nkg).ok,true);
  assert.deepEqual(fixedReadings(nkg),[{text:'感染症',kana:'かんせんしょう'}]);
  assert.equal(nkg.nodes.find((n:{type:string})=>n.type==='Term').meta.review,'agreed');
  assert.ok(nkg.gaps.some((g:{module:string})=>g.module==='B16'));
});

test('P2 regression: fiction and general book selection outputs are byte-identical to P1',{skip:!fs.existsSync('/home/kokuren/SFSH-wt/a20-p1/harness/src/nkg/modules.ts')},async()=>{
  const {selectModules}=await import('../src/nkg/modules.ts');
  const {cannedS2}=await import('../src/nkg/testWork.ts');
  const baseline='/home/kokuren/SFSH-wt/a20-p1/harness/src/nkg/modules.ts';
  const previous=await import(baseline);
  for(const kind of ['fiction','nonfiction']){
    const results:string[][]=[];
    const prompts:unknown[][]=[];
    for(const select of [previous.selectModules,selectModules]){
      const dir=tmp();makeFixtureWork(dir);const file=path.join(dir,'work.json');
      fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),kind,genres:[]}));
      const output=(req:import('../src/model/types.ts').ModelRequest)=>req.task==='s2.book.modules'?{choices:[{module:'B01',enabled:true,reason:'核',claim_refs:['c0002']}],additional_pages:[]}:cannedS2(req);
      const calls:import('../src/nkg/testFixtures.ts').FakeCall[]=[];
      await select(fixtureContext(dir,fakePort('luna',output,calls),fakePort('haiku',output,calls)));
      prompts.push(calls.map(({req})=>({task:req.task,prompt:req.prompt,schema:req.schema,tools:req.tools})));
      results.push(['module_selection.json','page_menu.json'].map(f=>{const p=path.join(dir,'nkg',f);return fs.existsSync(p)?fs.readFileSync(p,'utf8'):'';}));
    }
    assert.deepEqual(results[1],results[0],kind);
    assert.deepEqual(prompts[1],prompts[0],`${kind} prompts`);
  }
});
