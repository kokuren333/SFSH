import { writeBookPages } from "../src/gen/book.ts";
﻿/** Authorized A17 correction only, offline source reuse; one bounded stage per invocation. */
import fs from 'node:fs';
import path from 'node:path';
import { getModelPort } from '../src/model/index.ts';
import { readWork, writeWork, rebuildIndex, writeJsonAtomic } from '../src/works/store.ts';
import { buildExtractPrompt, EXTRACT_SCHEMA, type ExtractOutput } from '../src/research/identify/prompts.ts';
import { verifyCandidates, loadSource } from '../src/research/identify/decide.ts';
import type { SourceCard } from '../src/research/types.ts';
import { selectModules } from '../src/nkg/modules.ts';
import { buildPhases, buildFactLayer, buildInterpLayer, assembleNkg } from '../src/nkg/build.ts';
import { projectPublic } from '../src/gen/project.ts';
import { offlineStage } from '../src/job/runner.ts';
import type { StageContext } from '../src/job/context.ts';
import type { ModelPort } from '../src/model/types.ts';
const root=process.cwd(), workId='novel-homo-deusu-2015', workDir=path.join(root,'works',workId);
const logDir=path.join(root,'logs','a17');fs.mkdirSync(logDir,{recursive:true});
const start=Date.now(), stage=process.argv[2];
const ledger=(s:string)=>fs.appendFileSync(path.join(root,'logs','LEDGER.md'),`\n- A17 ${new Date().toISOString()} | ${s}\n`,'utf8');
ledger(`BEGIN ${stage}; offline saved-source remedy; deadline <590s; work=${workId}`);
const bounded=(base:ModelPort):ModelPort=>({...base,port:base.port,modelId:base.modelId,call:(r)=>{
  const left=560_000-(Date.now()-start); if(left<10_000)throw new Error('A17 stage time budget exhausted; resume this stage');
  if(r.tools&&r.tools!=='none')throw new Error('A17 offline remedy: tools forbidden');
  return base.call({...r,tools:'none',timeoutMs:Math.min(r.timeoutMs??180_000,180_000,left)});
}});
const luna=bounded(getModelPort('luna')),haiku=bounded(getModelPort('haiku'));
const ctx:StageContext={jobId:'a17-homo-deus',workId,workDir,range:[{unit:'whole',from:null,to:null,label:'全体'}],luna,haiku,fetcher:{fetchAll:async()=>{throw new Error('offline remedy: fetch forbidden');}},budget:{limits:{searches:0,fetches:0,wallMs:0},searchesUsed:0,fetchesUsed:0,startedAt:new Date().toISOString()},now:()=>new Date(),log:console.log,reviewRounds:1};
try {
  let result:unknown;
  if(stage==='identify'){
    const backup=path.join(logDir,'backup');
    if(!fs.existsSync(backup)){fs.mkdirSync(backup);for(const f of ['work.json','research','nkg','gen','check'])if(fs.existsSync(path.join(workDir,f)))fs.cpSync(path.join(workDir,f),path.join(backup,f),{recursive:true});}
    const cards=JSON.parse(fs.readFileSync(path.join(workDir,'research/sources.json'),'utf8')) as SourceCard[];
    const chosen=cards.filter(s=>s.tier==='T1');
    const loaded=new Map(chosen.map(s=>[s.source_id,loadSource(s,fs.readFileSync(path.join(workDir,s.raw_text_path!),'utf8'))]));
    const output=(await luna.call({task:'s0.a17.reidentify',tools:'none',jobId:ctx.jobId,schema:EXTRACT_SCHEMA,prompt:buildExtractPrompt('ホモ・デウス','book',chosen.map(s=>({source_id:s.source_id,tier:s.tier,site_key:s.site_key,title:s.title,url:s.url,text:fs.readFileSync(path.join(workDir,s.raw_text_path!),'utf8').slice(0,6000)})))+'\n上下巻を合わせた本として同定する。kindは資料の根拠に従う。'})).output as ExtractOutput;
    const verified=verifyCandidates(output.candidates,loaded);
    const cand=verified.kept.find(c=>c.kind==='nonfiction');
    if(!cand?.kind_evidence?.length)throw new Error('saved sources did not establish nonfiction; do not guess');
    const w=readWork(workDir);w.kind='nonfiction';w.medium='book';w.kind_basis={reason:cand.kind_reason??'',source_ids:[...new Set(cand.kind_evidence.map(e=>e.source_id))]};
    w.history.push({at:new Date().toISOString(),event:'kind_corrected_a17',job_id:ctx.jobId,detail:JSON.stringify({kind:w.kind,medium:w.medium,...w.kind_basis})});
    writeJsonAtomic(path.join(workDir,'research/identify_a17.json'),{candidates:verified.kept,decision:{kind:w.kind,medium:w.medium,reason:w.kind_basis.reason},source_ids:w.kind_basis.source_ids});
    writeWork(workDir,w);rebuildIndex(path.dirname(workDir));result={kind:w.kind,medium:w.medium,basis:w.kind_basis};
  } else {
    const functions:Record<string,(c:StageContext)=>Promise<unknown>>={repair_arguments:c=>writeBookPages(c,{slugs:["arguments"]}),repair_pages:c=>writeBookPages(c,{slugs:["concepts","evidence","outline","author-context","assumptions","chronology"]}),modules:selectModules,phases:buildPhases,fact:c=>buildFactLayer(c,1),interp:c=>buildInterpLayer(c,1),assemble:assembleNkg,project:projectPublic,write:offlineStage('write'),compose:offlineStage('compose'),autocheck:offlineStage('autocheck'),conform:offlineStage('conform')};
    if(!functions[stage])throw new Error(`unknown stage ${stage}`);
    result=await functions[stage](ctx);
  }
  const record={stage,ok:true,duration_ms:Date.now()-start,models:{luna:luna.modelId,haiku:haiku.modelId},result};
  writeJsonAtomic(path.join(logDir,`${stage}.json`),record);ledger(`DONE ${stage}; ${record.duration_ms}ms; ${JSON.stringify(result)}`);console.log(JSON.stringify(record));
} catch(e){ledger(`FAILED ${stage}; ${Date.now()-start}ms; ${String(e)}; resume: node harness/probes/a17_remedy.ts ${stage}`);throw e;}


