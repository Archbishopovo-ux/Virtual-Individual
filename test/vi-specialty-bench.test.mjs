import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {makePlan,score} from '../scripts/research/vi-specialty-bench.mjs';
import {fixture,measureStamp,transitionOK,gateStatus} from '../scripts/research/vi-effective-frontend-gate.mjs';
const p=makePlan(),pin=p.planHash,answers=new Map(p.key.map(x=>[x.id,x.answer]));
const rows=fn=>p.runner.map(k=>({id:k.id,promptHash:k.promptHash,output:fn(k)}));
const oracle=rows(x=>answers.get(x.id)),grade=(r,o)=>score(p,r,o,pin);
test('opaque transport, private mapping, stable paired task content',()=>{
 assert.equal(p.requests.length,576);
 const second=makePlan(),ids=new Set(p.requests.map(x=>x.id));
 assert.equal(ids.size,576);assert.ok(second.requests.every(x=>!ids.has(x.id)));
 assert.deepEqual(p.runner.map(x=>x.promptHash),second.runner.map(x=>x.promptHash));
 for(const q of p.requests){
   assert.deepEqual(Object.keys(q),['id','setup','query']);assert.match(q.id,/^[0-9a-f]{32}$/);
 }
 for(const q of p.runner.filter(x=>x.arm==='uninterrupted')){
   const r=p.runner.find(x=>x.arm==='full-replay'&&['family','seed','phase','variant'].every(k=>q[k]===x[k]));
   assert.equal(q.promptHash,r.promptHash);
 }
 for(const x of p.runner.filter(x=>x.axis==='long'&&x.length===128))assert.equal(p.requests.find(q=>q.id===x.id).setup.length,260);
});
test('old metadata-only rule collapses to a constant; both constants score zero pairs',()=>{
 const fam=[...new Set(p.requests.map(q=>q.family))];
 const predicted=new Map(p.requests.map(q=>[q.id,(q.variant ^ +((fam.indexOf(q.family)+Number(q.seed===29))%2===0) ^ +(q.phase==='revise'))?'B':'A']));
 assert.equal(new Set(predicted.values()).size,1);
 for(const v of [grade(rows(x=>predicted.get(x.id))),grade(rows(()=>'A')),grade(rows(()=>'B'))]){
   for(const g of Object.values(v.groups)){assert.equal(g.accuracy.rate,.5);assert.equal(g.paired.bothCorrect,0)}
   assert.equal(v.control.forcedChoice,48);
 }
 const correct=grade(oracle);
 for(const g of Object.values(correct.groups)){assert.equal(g.accuracy.rate,1);assert.equal(g.paired.bothCorrect,g.paired.planned)}
 assert.equal(correct.control.abstained,48);assert.equal(correct.comparisons['retain/fact-summary'],undefined);
 assert.equal(correct.comparisons['revise/fact-summary'].delta,0);
 assert.equal(grade(oracle.filter((_,i)=>p.runner[i].arm!=='uninterrupted')).comparisons['retain/full-replay'].delta,null);
 const labels=new Map();
 for(const x of p.runner){if(labels.has(x.promptHash))assert.equal(labels.get(x.promptHash),answers.get(x.id));labels.set(x.promptHash,answers.get(x.id))}
});
test('independent commitment required, drift rejected',()=>{
 assert.throws(()=>score(p,oracle),/PLAN_TAMPERED/);
 for(const change of [q=>q.key.forEach(x=>x.answer='A'),q=>q.runner[0].variant++,q=>q.requests[0].query+='x']){
   const q=structuredClone(p);change(q);assert.throws(()=>score(q,oracle,{},pin),/PLAN_TAMPERED/);
 }
 assert.throws(()=>score(p,oracle,{},makePlan().planHash),/PLAN_TAMPERED/);
});
test('missing, invalid, duplicate, mismatched and unsubstantiated results',()=>{
 const r=structuredClone(oracle);r[0].output='A or B';r.pop();const v=grade(r);
 assert.equal(v.coverage.correct,575);assert.equal(Object.values(v.groups).reduce((a,g)=>a+g.invalid,0),1);
 assert.throws(()=>grade([...r,r[0]]),/BAD_RESULT/);
 assert.throws(()=>grade([{...r[0],promptHash:'wrong'}]),/BAD_RESULT/);
 assert.throws(()=>grade(r,{runMode:'observed-model'}),/INVALID_PROVENANCE/);
 const o={runMode:'observed-model',modelId:'synthetic-name',configHash:'a'.repeat(64)};
 assert.throws(()=>grade(r,o),/MISSING_OBSERVED_EVIDENCE/);
 assert.throws(()=>grade(r.map((x,i)=>({...x,route:p.runner[i].arm,inputTokens:1,receiptId:'same'})),o),/MISSING_OBSERVED_EVIDENCE/);
});
test('real browser, synthetic hover only',{skip:!process.env.VI_REVIEW_UI},async()=>{
 const {chromium}=createRequire(import.meta.url)('playwright');
 const read=k=>readFileSync(join(process.env.VI_REVIEW_UI,k),'utf8');
 const css=['assets/r2-source.css',...['r2_source_host','r2_source_q6','r2_drawer_search','r2_source_q17'].map(x=>'src/styles/'+x+'.css')].map(read).join('\n');
 const browser=await chromium.launch({chromiumSandbox:true,executablePath:process.env.CHROMIUM_EXECUTABLE});
 try{
   console.log('chromium',browser.version());
   for(const [width,height] of [[400,800],[320,640]]){
     const page=await browser.newPage({viewport:{width,height}});await page.route('**/*',r=>r.abort());
     await page.setContent('<!doctype html><meta charset=utf-8><style>'+css+'</style><div id="r2-source-host" data-source-ready="1">'+read('assets/r2-source-window.html')+'</div>');
     await page.evaluate(html=>{document.querySelector('#win').dataset.state='ready';document.querySelector('#talk').innerHTML=html},fixture);
     await page.mouse.move(1,1);await page.waitForTimeout(450);
     const before=await page.evaluate(measureStamp);
     await page.hover('#body1',{timeout:3000});await page.waitForTimeout(450);
     const visibility=await page.evaluate(measureStamp);
     console.log(JSON.stringify({width,before,visibility}));assert.ok(transitionOK(before,visibility));
     const row={before,visibility,proof:{status:'PASS_SCOPE',observations:Array(4)}};
     assert.equal(gateStatus([row,row],null,'unverified'),'NOT-RUN');
     await page.locator('#stamp').evaluate(el=>{
       const r=document.createRange();r.selectNodeContents(el);
       const b=r.getBoundingClientRect(),t=document.querySelector('#body1').getBoundingClientRect();
       el.style.cssText='transition:none!important;transform:translate('+(t.left-b.left+3)+'px,'+(t.top-b.top+3)+'px)!important';
     });
     const overlap=await page.evaluate(measureStamp);
     assert.ok(overlap.overlap.includes('#body1'));assert.equal(transitionOK(before,overlap),false);
     for(const style of ['visibility:hidden','transform:translateX(900px)','display:none','clip-path:inset(100%)','position:static']){
       await page.locator('#stamp').evaluate((el,s)=>el.style.cssText=s,style+'!important;transition:none!important');
       assert.equal(transitionOK(before,await page.evaluate(measureStamp)),false,style);
     }
     await page.locator('#stamp').evaluate(el=>el.style.cssText='opacity:1!important;transition:none!important');
     await page.mouse.move(1,1);assert.equal(transitionOK(await page.evaluate(measureStamp),visibility),false);
     console.log(width,'rejected: overlap hidden offscreen display-none clipped static always-on; hot NR');
     await page.close();
   }
 }finally{await browser.close()}
});
