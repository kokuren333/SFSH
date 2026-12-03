import fs from 'node:fs';
import { readJson } from '../nkg/io.ts';
import type { Work } from '../works/types.ts';
import type { SourceCard } from '../research/types.ts';
export interface PaperIdentity { doi:string|null; arxiv_id:string|null; journal:string|null; source_ids:string[] }
export interface PaperProfile { citation_graph?:{api_calls:number;backward:number;forward:number;hops:number}; paper_modules:string[]; factcheck:boolean; source_hints:string[] }
export function paperProfile(dir:string):PaperProfile|null {
  const w=readJson<Work|null>(dir,'work.json',null);
  return w?.paper?.source_ids.length ? JSON.parse(fs.readFileSync(new URL('../../config/genre_profiles.json',import.meta.url),'utf8')).profiles.paper : null;
}
export const isPaper=(dir:string)=>!!paperProfile(dir);
export function doiFrom(s:string):string|null {
 try{s=decodeURIComponent(s);}catch{ /* malformed URL escapes remain literal */ }
 let doi=s.match(/\b10\.\d{4,9}\/[^\s<>"?#]+/i)?.[0].replace(/[.,;]+$/,'')??null;
 if(doi?.endsWith(')')&&(doi.match(/\(/g)?.length??0)<(doi.match(/\)/g)?.length??0))doi=doi.slice(0,-1);
 return doi;
}
export function paperInput(query:string,hint:string|null):boolean {return !!doiFrom(query)||/arxiv(?:\.org\/(?:abs|html|pdf)\/|\s*:)|^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(query)||/論文|paper|article/i.test(hint??'');}
/** Existing identification sources only. A DOI in a book bibliography is insufficient evidence of a paper. */
export function identifyPaper(query:string,hint:string|null,c:{kind?:string|null;medium:string},sources:{card:SourceCard;text:string}[]):PaperIdentity|null {
  const papers=sources.filter(s=>/\babstract\b|要旨|抄録/i.test(s.text)&&(/doi\.org\/|pubmed\.|pmc\.|arxiv\.org\/|journals\./i.test(s.card.url)||/\bdoi\s*:?\s*10\./i.test(s.text)));
  if(c.kind!=='nonfiction'||!sources.length||(c.medium!=='other'&&!papers.length)||(!paperInput(query,hint)&&!(c.medium==='other'&&papers.length))) return null;
  const basis=papers.length?papers:sources;
  return {doi:doiFrom(query)??doiFrom(basis[0].card.url)??(/arxiv|^\d{4}\.\d{4,5}/i.test(query)?null:doiFrom(basis[0].text.slice(0,4000))),arxiv_id:query.match(/(?:arxiv[^\d]*)?(\d{4}\.\d{4,5})(?:v\d+)?/i)?.[1]??null,journal:null,source_ids:basis.map(s=>s.card.source_id)};
}
export function paperHints(dir:string):string[] { return paperProfile(dir)?.source_hints??[]; }
