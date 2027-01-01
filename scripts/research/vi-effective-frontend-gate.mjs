import {readFileSync,writeFileSync,mkdirSync,existsSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const hash=x=>createHash('sha256').update(x).digest('hex');
import {pathToFileURL} from 'node:url';
// Serialized by Playwright. Measure the actual text, including clipping by ancestors.
export function measureStamp(){
 const el=document.querySelector('#stamp');
 const range=document.createRange();range.selectNodeContents(el);
 const r=range.getBoundingClientRect(),style=getComputedStyle(el);
 let opacity=1,visible=true,inside=r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
 for(let n=el;n;n=n.parentElement){
   const s=getComputedStyle(n),b=n.getBoundingClientRect();
   opacity*=Number(s.opacity);
   if(s.display==='none'||s.visibility!=='visible'||s.contentVisibility==='hidden')visible=false;
   if(s.overflowX!=='visible'&&(r.left<b.left||r.right>b.right))inside=false;
   if(s.overflowY!=='visible'&&(r.top<b.top||r.bottom>b.bottom))inside=false;
 }
 const intersects=b=>Math.min(r.right,b.right)>Math.max(r.left,b.left)&&Math.min(r.bottom,b.bottom)>Math.max(r.top,b.top);
 const overlap=['#prevtext','#body1','#body2','#say'].filter(sel=>intersects(document.querySelector(sel).getBoundingClientRect()));
 // Pointer-transparent timestamps must still paint on top at sampled glyph positions.
 const prior=el.getAttribute('style');let top=false;
 try{
   el.style.setProperty('pointer-events','auto','important');
   top=[.2,.5,.8].every(t=>el.contains(document.elementFromPoint(r.left+r.width*t,r.top+r.height/2)));
 }finally{if(prior===null)el.removeAttribute('style');else el.setAttribute('style',prior)}
 return {opacity,visible,inside,overlap,top,position:style.position,w:r.width,h:r.height,hover:el.parentElement.matches(':hover')};
}
export function transitionOK(a,b){
 return !a.hover&&a.opacity<=.05&&b.hover&&b.opacity>=.7&&b.visible&&b.inside&&b.top&&
   b.position==='absolute'&&b.w>0&&b.h>0&&b.overlap.length===0;
}
export function gateStatus(rows,error,hot){
 if(error)return 'NOT-RUN';
 if(rows.some(r=>r.proof.status==='FAIL'||!transitionOK(r.before,r.visibility)))return 'FAIL';
 if(hot!==null)return 'NOT-RUN';
 return rows.length===2&&rows.every(r=>r.proof.status==='PASS_SCOPE'&&r.proof.observations.length===4)?'PASS_SCOPE':'NOT-RUN';
}
export const fixture='<div class="grp mine" data-ts-quiet="0"><div id="prevtext" class="b mine">测试回合：先聊一会。</div><div class="ts">10:00</div></div><div class="grp theirs" data-ts-quiet="1"><div id="body1" class="b theirs">好啊，我一直在。</div><div id="stamp" class="ts">10:01</div></div><div class="grp theirs" data-ts-quiet="1"><div id="body2" class="b theirs">下条消息的位置应保持。</div><div class="ts">10:02</div></div>';
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
const [rootArg,exeArg,expected,probeArg,outArg]=process.argv.slice(2);
if(!outArg||!(/^[a-f0-9]{64}$/).test(expected??''))throw Error('Usage: node vi-effective-frontend-gate.mjs ROOT EXE EXE_SHA256 CBD_PROBE OUTPUT_NEW_DIR');
const root=resolve(rootArg),exe=realpathSync(exeArg),out=resolve(outArg);
mkdirSync(out);
const cssFiles=['assets/r2-source.css','src/styles/r2_source_host.css','src/styles/r2_source_q6.css','src/styles/r2_drawer_search.css','src/styles/r2_source_q17.css'];
const others=['assets/r2-source-window.html','src/r2_source_begin.js','src/r2_source_visual.js','src/r2_drawer_search.js','src/r2_source_q6.js','src/r2_source_q17.js','src/r2_source_bridge.js','src/r2_hot_runtime.js'];
const assets=[...cssFiles,...others];
function capture(){
 const exeBytes=readFileSync(exe),exeSha=hash(exeBytes);if(exeSha!==expected)throw Error('EXE_SHA_MISMATCH');
 const values={},pins={};
 for(const rel of assets){
  const bytes=readFileSync(join(root,'packages','vi-standard-window',rel)),offset=exeBytes.indexOf(bytes);
  if(!bytes.length||offset<0)throw Error('NOT_EMBEDDED_OR_STALE: '+rel);
  const actual=exeBytes.subarray(offset,offset+bytes.length);values[rel]=actual.toString('utf8');
  pins[rel]={sha256:hash(actual),bytes:actual.length,offset};
 }
 const hotDir=join(dirname(exe),'seen-hot'),cssPath=join(hotDir,'standard-r2.css'),manifest=join(hotDir,'frontend.json');
 if(existsSync(hotDir)&&(!lstatSync(hotDir).isDirectory()||lstatSync(hotDir).isSymbolicLink()||realpathSync(hotDir)!==hotDir))throw Error('HOT_DIR_NOT_LOCAL');
 if(existsSync(manifest))throw Error('ACTIVE_FRONTEND_BUNDLE_REQUIRES_NATIVE_PROBE');
 let hotCss='',hotSha=null;
 if(existsSync(cssPath)){
   const m=lstatSync(cssPath);
   if(!m.isFile()||m.isSymbolicLink()||realpathSync(cssPath)!==cssPath||m.size>128*1024)throw Error('HOT_CSS_NOT_LOCAL');
   const b=readFileSync(cssPath);hotCss=b.toString('utf8');if(!Buffer.from(hotCss).equals(b)||/<\/style|url\s*\(|@import|\0|\\/i.test(hotCss))throw Error('HOT_CSS_REQUIRES_NATIVE_VALIDATION');
   hotSha=hash(b);
 }
 const embedded=cssFiles.map(x=>values[x]).join('\n');
 return {exeSha,pins,hotSha,effectiveCssSha:hash(embedded+'\n'+hotCss),embedded,hotCss,markup:values[others[0]]};
}
let initial,rows=[],error=null,browser;
try{
 initial=capture();
 const {auditTransition}=require(resolve(probeArg)),{chromium}=createRequire(resolve(probeArg))('playwright');
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
 for(const [w,h] of [[400,800],[320,640]]){
   const page=await browser.newPage({viewport:{width:w,height:h}});await page.route('**/*',r=>r.abort());
   await page.setContent('<!doctype html><meta charset="utf-8"><style>'+initial.embedded+'</style><style>'+initial.hotCss+'</style><div id="r2-source-host" data-source-ready="1">'+initial.markup+'</div>');
   await page.evaluate(html=>{document.getElementById('win').dataset.state='ready';document.getElementById('talk').innerHTML=html;},fixture);
   await page.mouse.move(1,1);
   await page.evaluate(()=>document.fonts.ready.then(()=>true));
   await page.waitForTimeout(450);
   const before=await page.evaluate(measureStamp);
   const dest=join(out,String(w)+'x'+h);mkdirSync(dest);
   const proof=await auditTransition(page,{name:'quiet timestamp hover',action:{type:'hover',selector:'#body1'},stable:['#prevtext','#body1','#body2','#say'],scrollContainers:['#talk'],thresholdPx:1,sampleMs:450},{outDir:dest});
   const visibility=await page.evaluate(measureStamp);
   rows.push({w,h,proof,before,visibility});
   await page.close();
 }
 const after=capture();if(JSON.stringify([initial.exeSha,initial.pins,initial.hotSha])!==JSON.stringify([after.exeSha,after.pins,after.hotSha]))throw Error('ASSETS_CHANGED_DURING_TEST');
}catch(e){error=String(e.message??e);}finally{if(browser)await browser.close();}
const status=gateStatus(rows,error,initial?.hotSha);
const nativeHotAcceptance=!initial||initial.hotSha?'NOT-RUN':'NOT-APPLICABLE';
if(status==='NOT-RUN'&&!error&&initial?.hotSha)error='HOT_CSS_NATIVE_ACCEPTANCE_UNVERIFIED';
const receipt={nativeHotAcceptance,schema:'vi-effective-frontend-gate/2',status,scope:'binary embedded source identity and browser fixture, not native WebView or actual running app',nativeRuntime:'NOT-RUN',exe:initial&&{sha256:initial.exeSha,assets:initial.pins},hotCssSha:initial?.hotSha,effectiveCssSha:initial?.effectiveCssSha,rows,error};
writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2));
console.log(JSON.stringify({status,error,exeSha:initial?.exeSha,hotCssSha:initial?.hotSha,rows:rows.map(r=>({w:r.w,status:r.proof.status,maxDelta:Math.max(...r.proof.observations.map(o=>o.maxDelta)),visibility:r.visibility}))}));
process.exitCode=status==='PASS_SCOPE'?0:status==='FAIL'?1:2;
}
