import {checkRoute} from './connection.mjs';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawn} from 'node:child_process';
import {readAdoptionRuntime,validateAdoptionRuntime,adoptIndividual} from './adopt-individual.mjs';
const need=(v,e)=>{if(!v)throw Error(e)};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x20\x7f]/u.test(x);
function physical(p,dir=false){need(typeof p==='string'&&path.isAbsolute(p)&&fs.realpathSync.native(p)===p,'VI_FIRST_USE_PATH');const s=fs.lstatSync(p);need(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile()&&s.nlink===1),'VI_FIRST_USE_PATH');return s}
export function validateFirstUseRoutes(r){
 need(exact(r,['schema','routes','preferredIndex'])&&r.schema==='vi-first-use-routes/1'&&Array.isArray(r.routes)&&r.routes.length<=16,'VI_FIRST_USE_ROUTES');
 need(r.routes.every(x=>exact(x,['provider','model','costNotice'])&&id(x.provider)&&id(x.model)&&typeof x.costNotice==='string'&&x.costNotice.trim().length>0&&Buffer.byteLength(x.costNotice,'utf8')<=512&&!/[\x00-\x1f\x7f-\x9f]/u.test(x.costNotice)),'VI_FIRST_USE_ROUTE');
 need(new Set(r.routes.map(x=>JSON.stringify([x.provider,x.model]))).size===r.routes.length,'VI_FIRST_USE_ROUTE_DUPLICATE');
 need(r.preferredIndex===null||Number.isSafeInteger(r.preferredIndex)&&r.preferredIndex>=0&&r.preferredIndex<r.routes.length,'VI_FIRST_USE_PREFERRED');return structuredClone(r)
}
export function readFirstUseRoutes(file){const s=physical(file);need(s.size<=32768,'VI_FIRST_USE_ROUTES');return validateFirstUseRoutes(JSON.parse(fs.readFileSync(file,'utf8')))}
export function acceptFirstUseChoice(r,choice,connectFirst=false){
 r=validateFirstUseRoutes(r);
 need(exact(choice,['schema','index','draft'])&&choice.schema==='vi-first-use-choice/1'&&Number.isSafeInteger(choice.index)&&choice.index>=0&&choice.index<r.routes.length&&(r.preferredIndex===null||choice.index===r.preferredIndex)&&typeof choice.draft==='string'&&(connectFirst?choice.draft==='':choice.draft.trim().length>0)&&Buffer.byteLength(choice.draft,'utf8')<=8192&&!choice.draft.includes('\0'),'VI_FIRST_USE_CHOICE');
 const {provider,model}=r.routes[choice.index];return {provider,model,draft:choice.draft}
}
export function decodeFirstUseChoice(r,raw,exit,connectFirst=false){need(exit.code===0&&exit.signal===null,'VI_FIRST_USE_EXIT');if(raw.trim()==='')return null;need(Buffer.byteLength(raw,'utf8')<=50000,'VI_FIRST_USE_OUTPUT');return acceptFirstUseChoice(r,JSON.parse(raw),connectFirst)}
export function recoveryRoutes(routes,choice,canRetry){
 const r=validateFirstUseRoutes(routes),match=r.routes.find(v=>v.provider===choice.provider&&v.model===choice.model);
 need(match,'VI_FIRST_USE_RECOVERY_ROUTE');return {schema:'vi-first-use-routes/1',routes:canRetry?[match]:[],preferredIndex:canRetry?0:null}
}
async function firstUsePick(runtime,routes,recovery=null,connectFirst=false){
 const profileDir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'vi-first-use-window-')));
 const child=spawn(runtime.desktopExe,[],{cwd:profileDir,windowsHide:false,stdio:['pipe','pipe','pipe']});
 let raw='',oversize=false;child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{if(!oversize){raw+=s;if(Buffer.byteLength(raw,'utf8')>50000){oversize=true;child.kill()}}});child.stderr.resume();child.stdin.on('error',()=>{});
 const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}))});
 child.stdin.end(JSON.stringify({schema:'vi-first-use-window/1',routes:routes.routes,preferredIndex:routes.preferredIndex,profileDir,connectFirst,...(recovery===null?{}:{initialDraft:recovery.draft,recovery:recovery.mode})})+'\n');
 const exit=await done;need(!oversize,'VI_FIRST_USE_OUTPUT');return decodeFirstUseChoice(routes,raw,exit,connectFirst)
}
// The login-first window retains ownership until standard desktop is ready. No credentials are sent through this UI status channel.
export async function openLoginGate(runtime,routes){
 const profileDir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'vi-login-gate-'))),stageFile=path.join(profileDir,'vi-login-stage.json');
 const child=spawn(runtime.desktopExe,[],{cwd:profileDir,windowsHide:false,stdio:['pipe','pipe','pipe']});
 let raw='',resolved=false,closed=false,oversize=false,received=false;child.stderr.resume();child.stdin.on('error',()=>{});
 const done=new Promise(resolve=>{child.once('close',(code,signal)=>{closed=true;resolve({code,signal})});child.once('error',()=>{closed=true;resolve({code:1,signal:null})})});
 const update=stage=>{if(closed)return;need(['connecting','browser','verifying','closing','failed','close'].includes(stage),'VI_LOGIN_STAGE');const tmp=stageFile+'.tmp';fs.writeFileSync(tmp,JSON.stringify({stage}),{flag:'wx',mode:0o600});fs.renameSync(tmp,stageFile)};
 const gate={closed:()=>closed||oversize,update,async close(){if(!closed){update('close');await Promise.race([done,new Promise(r=>setTimeout(r,3000))]);if(!closed)child.kill();await done}},async finishFailure(){if(closed)return;update('failed');await done}};
 const selection=new Promise((resolve,reject)=>{
  child.stdout.setEncoding('utf8').on('data',chunk=>{raw+=chunk;if(Buffer.byteLength(raw,'utf8')>50000||received&&raw.trim()){oversize=true;child.kill();if(!resolved){resolved=true;reject(Error('VI_LOGIN_GATE_OUTPUT'))}return}const i=raw.indexOf('\n');if(i<0||received)return;try{const line=raw.slice(0,i);raw=raw.slice(i+1);need(!raw.trim(),'VI_LOGIN_GATE_OUTPUT');const choice=decodeFirstUseChoice(routes,line,{code:0,signal:null},true);received=true;resolved=true;resolve({...choice,gate})}catch(e){oversize=true;child.kill();resolved=true;reject(e)}});
  done.then(exit=>{if(!resolved){resolved=true;if(exit.code===0&&exit.signal===null&&!raw.trim())resolve(null);else reject(Error('VI_LOGIN_GATE_EXIT'))}});
 });
 child.stdin.end(JSON.stringify({schema:'vi-first-use-window/1',routes:routes.routes,preferredIndex:routes.preferredIndex,profileDir,connectFirst:true,keepLoginGate:true})+'\n');
 return selection;
}
export async function adoptFromFirstUse(o){
 physical(o.parent,true);const runtime=validateAdoptionRuntime(readAdoptionRuntime(o.runtime)),routes=readFirstUseRoutes(o.routes);
 const connectFirst=routes.preferredIndex===null&&routes.routes.length>0&&routes.routes.some(r=>r.provider==='deepseek-account')&&routes.routes.every(r=>['deepseek-account','deepseek-official'].includes(r.provider));
 const choice=connectFirst?await openLoginGate(runtime,routes):await firstUsePick(runtime,routes,null,false);if(choice===null)return null;
 const {draft,gate,...route}=choice;
 const recover=async(text,canRetry)=>{if(gate){await gate.finishFailure();return null}if(connectFirst&&text===''){await firstUsePick(runtime,recoveryRoutes(routes,choice,false),{draft:'',mode:'connection-blocked'});return null}const answer=await firstUsePick(runtime,recoveryRoutes(routes,choice,canRetry),{draft:text,mode:canRetry?'retry':'blocked'});return canRetry&&answer!==null?answer.draft:null};
 let adopted;try{if(!runtime.providerPlugin)checkRoute(route);adopted=adoptIndividual({runtime,parent:o.parent,...route})}catch{await recover(draft,false);throw Error('VI_FIRST_USE_CREATION_FAILED')}
 return {...adopted,initialDraft:draft,recover,gate,preconnectAccountConsent:connectFirst&&route.provider==='deepseek-account'};
}
