import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {collectReportedValues,targetAbstract,exactReportedValue} from '../src/paper/numbers.ts';
import {CitationApi} from '../src/research/fetch/citationApi.ts';
import {makeFixtureWork,fixtureContext} from '../src/nkg/testWork.ts';import {fakePort} from '../src/nkg/testFixtures.ts';import {writeJson} from '../src/nkg/io.ts';
test('A21 numbers: inverted abstracts preserve raw numeric expressions; shortened/rounded prefixes are rejected',()=>{
 const a=targetAbstract({id:'W1',doi:'https://doi.org/10.1234/target',abstract_inverted_index:{'n=12':[0],'p=0.0100':[1]}},'10.1234/target','W1');assert.equal(a,'n=12 p=0.0100');
 assert.equal(targetAbstract({id:'W2',doi:'10.1234/other',abstract:'n=99'},'10.1234/target','W1'),null);
 assert.ok(exactReportedValue(a!,'0.0100'));assert.equal(exactReportedValue(a!,'0.01'),false);assert.equal(exactReportedValue('n=1200','12'),false);
});
test('A21 numbers: source substring validation and separate Luna review keep only exact author reports, without another API call',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'a21-numbers-'));makeFixtureWork(dir);writeJson(dir,'research/sources.json',[]);writeJson(dir,'work.json',{paper:{doi:'10.1234/target',source_ids:['s1']}});
 const api=new CitationApi(dir,'job-test',20,()=>new Date(),(async()=>new Response(JSON.stringify({id:'W1',doi:'https://doi.org/10.1234/target',abstract_inverted_index:{'n=12':[0],'p=0.0100':[1]}}),{status:200})) as typeof fetch);
 const {source_id}=await api.get('https://api.openalex.org/works/W1');
 const ctx=fixtureContext(dir,fakePort('luna',req=>{assert.equal(req.task,'s1.paper.numbers.review');return {unsupported:[]};}),fakePort('haiku',()=>({values:[{label:'標本数',value:'12',source_id},{label:'p値',value:'0.0100',source_id},{label:'丸め値',value:'0.01',source_id},{label:'架空の根拠',value:'12',source_id:'missing'}]})));
 const values=await collectReportedValues(ctx);const {fixtures}=await import('../../site/fixtures/data.ts');const {checkPublicWork}=await import('../src/gen/check.ts');const pub=structuredClone(fixtures[0]);pub.paper={doi:'10.1234/target',arxiv_id:null,journal:null,source_ids:[source_id],reported_values:values};assert.deepEqual(checkPublicWork(pub),[]);assert.deepEqual(values.map(v=>v.value),['12','0.0100']);assert.ok(values.every(v=>v.status==='book_only'));assert.equal(api.used,1);assert.deepEqual(await collectReportedValues(ctx),values);
});
test('A21 numerical display strips source prose around a lone number without recomputing the numeral',async()=>{
 const {numericExpression}=await import('../src/paper/numbers.ts');
 assert.equal(numericExpression('2104 patients were assigned to receive dexamethasone'),'2104');
 assert.equal(numericExpression('0.83; 95% confidence interval [CI], 0.75 to 0.93; P<0.001'),'0.83; 95% confidence interval [CI], 0.75 to 0.93; P<0.001');
 assert.equal(numericExpression('the sample changed from 10 to 20'),null);
});
