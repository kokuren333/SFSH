import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
const root=path.resolve('site/dist'),wid='novel-homo-deusu-2015';
const server=http.createServer((req,res)=>{
  let rel=decodeURIComponent(new URL(req.url!,'http://localhost').pathname);if(rel.endsWith('/'))rel+='index.html';
  const file=path.resolve(root,'.'+rel);
  if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
  try{res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':file.endsWith('.json')?'application/json':'text/html; charset=utf-8');res.end(fs.readFileSync(file));}catch{res.writeHead(404).end();}
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const port=(server.address() as {port:number}).port,browser=await chromium.launch({headless:true});
try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),results=[];
  for(const slug of ['','arguments/','concepts/']){
    const response=await page.goto(`http://127.0.0.1:${port}/works/${wid}/${slug}`);assert.equal(response?.status(),200);
    const measured=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,bodyFont:parseFloat(getComputedStyle(document.body).fontSize),boxes:[...document.querySelectorAll('.book-box')].map(el=>({font:parseFloat(getComputedStyle(el).fontSize),width:el.getBoundingClientRect().width,visible:el.getBoundingClientRect().height>0}))}));
    assert.ok(measured.scroll<=measured.client+1,`${slug}: page overflows`);assert.ok(measured.bodyFont>=16);
    if(slug){assert.ok(measured.boxes.length>0);assert.ok(measured.boxes.every(b=>b.visible&&b.font>=13&&b.width<=390));}
    results.push({slug,...measured});
  }
  fs.writeFileSync('logs/a17/mobile.json',JSON.stringify({width:390,results},null,2));console.log(JSON.stringify({width:390,checked:results.length,ok:true}));
}finally{await browser.close();server.close();}
