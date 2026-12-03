import { test, expect } from '@playwright/test';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixtures } from '../../../site/fixtures/data.ts';
import { build } from '../../src/site/build.ts';
import { startPreviewServer } from '../../src/site/preview.ts';

test('P3: all verification states, independent source links and conflict reservation survive static 320px rendering',async({browser})=>{
 const root=await mkdtemp(join(tmpdir(),'sfsh-p3-browser-')),works=join(root,'works'),dist=join(root,'dist');
 await cp(resolve('site/fixtures/works'),works,{recursive:true});
 const w=structuredClone(fixtures[0]!);w.work.kind='nonfiction';w.work.medium='book';
 w.sources.push({...w.sources[0]!,source_id:'external',title:'外部の判断基準',url:'https://www.pmda.go.jp/',tier:'T1'});
 w.book={nodes:[],edges:[],pages:[{module:'B15',slug:'criteria',label:'判断基準',blocks:[{id:'criterion',heading:'基準の紹介',paragraphs:['数値基準の5を紹介します。'],based_on:[],stance:'fact',spoiler:'none',epistemic:'canon'}]}],fact_checks:[
  {claim_id:'c1',text:'確認した数値基準は5です。',status:'verified',book_source_ids:[w.sources[0]!.source_id],external_source_ids:['external']},
  {claim_id:'c2',text:'未確認の分類条件です。',status:'book_only',book_source_ids:[w.sources[0]!.source_id],external_source_ids:[]},
  {claim_id:'c3',text:'外部情報と食い違う分岐条件です。',status:'conflict',book_source_ids:[w.sources[0]!.source_id],external_source_ids:['external']},
 ]};
 await writeFile(join(works,w.work.work_id,'gen/public.json'),JSON.stringify(w));
 await build({worksDir:works,out:dist,a2ReportPath:join(root,'a2.json')});
 const server=await startPreviewServer({dir:dist,port:0}),context=await browser.newContext({javaScriptEnabled:false,viewport:{width:320,height:800}}),page=await context.newPage();
 try{
  for(const suffix of ['','criteria/']){
   await page.goto(`${server.url}/works/${w.work.work_id}/${suffix}`);
   await expect(page.locator('[data-verification]')).toHaveCount(3);
   await expect(page.locator('.verification-note')).toContainText('この節は本の記述・解釈の紹介です。');
   for(const label of ['裏取り済み','本の記述のみ','外部情報と矛盾'])await expect(page.getByRole('heading',{name:label,exact:true})).toBeVisible();
   await expect(page.getByText(/どちらが正しいかは断定しません/)).toBeVisible();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
   await page.locator('[data-verification="verified"] details').last().locator('summary').click();
   await expect(page.locator('[data-verification="verified"] a[href="https://www.pmda.go.jp/"]')).toBeVisible();
  }
  await page.screenshot({path:'/home/kokuren/SFSH/logs/a20/artifacts/p3-states-fixture.png',fullPage:true});
 }finally{await context.close();await server.close();}
});
