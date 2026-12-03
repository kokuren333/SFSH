import type {PublicBook} from '../../../site/src/public-types.ts';
import {PAPER_QUESTIONS} from './menu.ts';
/** A missing overview answer can reuse already reviewed detail prose, without another model call or a gate. */
export function completePaperQuestions(pages:PublicBook['pages']):PublicBook['pages'] {
 const summary=pages.find(p=>p.slug==='summary');if(!summary)return pages;
 const modules=[['P06','P07'],['P08'],['P01','P04'],['P02','P03'],['P05'],['P08']];
 const used=new Set<string>();
 const blocks=PAPER_QUESTIONS.flatMap((question,i)=>{
  const existing=summary.blocks.filter(b=>b.heading?.includes(question));
  if(existing.length){existing.forEach(b=>used.add(b.id));return existing;}
  const detail=modules[i].flatMap(m=>pages.filter(p=>p.module===m).flatMap(p=>p.blocks)).find(b=>b.paragraphs.length);
  return detail?[{...structuredClone(detail),id:`book_summary_paper_q${i+1}`,heading:question}]:[];
 });
 return pages.map(p=>p===summary?{...p,blocks:[...blocks,...summary.blocks.filter(b=>!used.has(b.id)&&!PAPER_QUESTIONS.some(q=>b.heading?.includes(q)))]}:p);
}
