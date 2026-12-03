/** Auth-free, bounded citation API fetcher. Each request is auditable independently of the web budget. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readJson,writeJson} from '../../nkg/io.ts';
import {readSources,writeSources} from '../researchIo.ts';
import type {SourceCard} from '../types.ts';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
export const API_LOG='research/citation_requests.json';
export interface ApiRequestRecord {job_id:string;request_id:string;url:string;at:string;status:number|null;source_id?:string;content_hash?:string;error?:string}
export const allowedCitationUrl=(input:string)=>{try{const u=new URL(input);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&((u.hostname==='api.openalex.org'&&/^\/works(?:\/|$)/.test(u.pathname))||(u.hostname==='api.semanticscholar.org'&&u.pathname.startsWith('/graph/v1/paper/')))&&![...u.searchParams.keys()].some(k=>/key|mail|token/i.test(k));}catch{return false;}};
export function citationCardTraceable(dir:string,c:SourceCard):boolean {
 if(c.origin.kind!=='citation_api'||!allowedCitationUrl(c.url))return false;
 const requestId=c.origin.requestId;
 const rec=readJson<ApiRequestRecord[]>(dir,API_LOG,[]).find(r=>r.request_id===requestId&&r.source_id===c.source_id&&r.url===c.url&&r.status===200);
 const raw=path.join(dir,c.raw_text_path);
 return !!rec&&fs.existsSync(raw)&&rec.content_hash===c.content_hash&&c.content_hash==='sha256:'+hash(fs.readFileSync(raw,'utf8'));
}
export class CitationApi {
 private dir:string;private jobId:string;readonly maxCalls:number;private now:()=>Date;private request:typeof fetch;
 constructor(dir:string,jobId:string,maxCalls:number,now:()=>Date,request:typeof fetch=fetch){this.dir=dir;this.jobId=jobId;this.maxCalls=maxCalls;this.now=now;this.request=request;}
 get used(){return readJson<ApiRequestRecord[]>(this.dir,API_LOG,[]).filter(r=>r.job_id===this.jobId).length;}
 async get(url:string):Promise<{data:any;source_id:string}>{
  if(!allowedCitationUrl(url))throw Error('citation API URL outside allowlist');
  if(this.used>=this.maxCalls)throw Error('citation API budget exhausted');
  const request_id=`${this.jobId}:citation:${this.used+1}`,rec:ApiRequestRecord={job_id:this.jobId,request_id,url,at:this.now().toISOString(),status:null};
  const records=readJson<ApiRequestRecord[]>(this.dir,API_LOG,[]);records.push(rec);writeJson(this.dir,API_LOG,records);
  const save=()=>{const rows=readJson<ApiRequestRecord[]>(this.dir,API_LOG,[]);writeJson(this.dir,API_LOG,rows.map(r=>r.request_id===request_id?rec:r));};
  try {
   const response=await this.request(url,{headers:{'User-Agent':'ResearchReader/1.0','Accept':'application/json'},signal:AbortSignal.timeout(15000),redirect:'error'});rec.status=response.status;
   if(!response.ok)throw Error(`citation API HTTP ${response.status}`);
   const reader=response.body?.getReader();if(!reader)throw Error('citation API empty response');
   const chunks:Uint8Array[]=[];let size=0;
   for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>4_000_000){await reader.cancel();throw Error('citation API response too large');}chunks.push(value);}
   const raw=Buffer.concat(chunks).toString('utf8'),data=JSON.parse(raw);
   const source_id='s'+hash(url).slice(0,10),raw_text_path=`research/raw/${source_id}.txt`,content_hash='sha256:'+hash(raw),u=new URL(url);
   fs.mkdirSync(path.join(this.dir,'research/raw'),{recursive:true});fs.writeFileSync(path.join(this.dir,raw_text_path),raw);
   const card:SourceCard={source_id,url,final_url:url,title:`${u.hostname} citation metadata`,publisher:u.hostname,domain:u.hostname,site_key:u.hostname.replace(/^api\./,''),tier:'T2',tier_basis:'table',license:null,fetched_at:rec.at,content_hash,raw_text_path,text_chars:raw.length,excerpts:[],origin:{kind:'citation_api',requestId:request_id}};
   writeSources(this.dir,[...readSources(this.dir).filter(c=>c.source_id!==source_id),card]);Object.assign(rec,{source_id,content_hash});save();return {data,source_id};
  }catch(e){rec.error=String(e).slice(0,200);save();throw e;}
 }
}
