/** P2: supplemental specialist pages use the existing book navigation and stance labels. */
import { test, expect } from '@playwright/test';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixtures } from '../../../site/fixtures/data.ts';
import { build } from '../../src/site/build.ts';
import { startPreviewServer } from '../../src/site/preview.ts';

test('P2: chapter map and glossary routes, kana, stance and 320px navigation',async({browser})=>{
  const root=await mkdtemp(join(tmpdir(),'sfsh-p2-browser-'));const works=join(root,'works'),dist=join(root,'dist');
  await cp(resolve('site/fixtures/works'),works,{recursive:true});
  const w=structuredClone(fixtures[0]!);w.work.kind='nonfiction';w.work.medium='book';
  w.book={nodes:[{id:'term01',module:'B12',type:'Term',label:'感染症',reading:'かんせんしょう',summary:'感染の原因を区別するための用語です。',section:'第1章',stance:'author_claim',grade:'A',epistemic:'canon',source_refs:[]},{id:'chapter01',question:'原因を何で区別するか',answer:null,module:'B17',type:'ChapterIssue',label:'原因を何で区別するか',summary:'検査と観察の役割を分けて答えます。',section:'第1章',stance:'harness_interpretation',grade:'A',epistemic:'sfsh_analysis',source_refs:[]}],edges:[],pages:[{module:'B12',slug:'glossary',label:'用語集',blocks:[]},{module:'B17',slug:'chapter-map',label:'章ごとの論点マップ',blocks:[]}]};
  await writeFile(join(works,w.work.work_id,'gen/public.json'),JSON.stringify(w));
  await build({worksDir:works,out:dist,a2ReportPath:join(root,'a2.json')});
  const server=await startPreviewServer({dir:dist,port:0});
  const context=await browser.newContext({javaScriptEnabled:false,viewport:{width:320,height:800}});const page=await context.newPage();
  try{
    await page.goto(`${server.url}/works/${w.work.work_id}/`);
    const order=await page.evaluate(()=>{const nav=document.querySelector('.essence')!,tts=document.querySelector('.tts-host')!,article=document.querySelector('.book-reading')!;return !!(tts.compareDocumentPosition(nav)&Node.DOCUMENT_POSITION_FOLLOWING)&&!!(nav.compareDocumentPosition(article)&Node.DOCUMENT_POSITION_FOLLOWING);});
    expect(order).toBeTruthy();
    await page.getByRole('link',{name:'用語集 論点と根拠をたどる'}).click();
    await expect(page.getByRole('heading',{name:'感染症（かんせんしょう）'})).toBeVisible();
    await expect(page.getByText('著者の主張 · 信頼度 A · 第1章')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    await page.goto(`${server.url}/works/${w.work.work_id}/chapter-map/`);
    await expect(page.getByRole('heading',{name:'原因を何で区別するか'})).toBeVisible();
    await expect(page.getByText('答え: 公開資料では未確認')).toBeVisible();
    await expect(page.getByText('ハーネスの解釈 · 信頼度 A · 第1章')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  }finally{await context.close();await server.close();}
});
