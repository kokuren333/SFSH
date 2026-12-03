import type { StageContext,StageResult } from '../job/context.ts';
import { readActiveClaims,writeJson } from '../nkg/io.ts';
import { PAPER_MENU } from './menu.ts';
import { paperProfile } from './profile.ts';
export async function selectPaperModules(ctx:StageContext):Promise<StageResult>{
 const profile=paperProfile(ctx.workDir)!;
 const choices=PAPER_MENU.filter(m=>profile.paper_modules.includes(m.module)).map(m=>({module:m.module,enabled:true,weight:1,reason:'論文専用の追加モジュール。資料不足はgapとして記録'}));
 const out={generated_at:ctx.now().toISOString(),genres:{proposed:[],accepted:[{slug:'paper',label:'論文',reason:'同定済み論文',claim_refs:[]}],dropped:[]},expansion:{enabled:choices.map(c=>c.module),weights:{},hints:{},origin:{}},haiku:{proposed:{additions:[],removals:[]},applied:[],rejected:[]},claim_counts:{},sufficiency_min_claims:0,insufficient:[],module_selection:choices,gaps:[]};
 return {outputs:[writeJson(ctx.workDir,'nkg/module_selection.json',out),writeJson(ctx.workDir,'nkg/page_menu.json',{pages:PAPER_MENU.filter(m=>choices.some(c=>c.module===m.module)).map(({module,slug,label})=>({module,slug,label})),decisions:choices,additional_pages:[]})],metrics:{modules_enabled:choices.length,claims:readActiveClaims(ctx.workDir).length},warnings:[]};
}
