import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawn} from 'node:child_process';
import {readAdoptionRuntime,validateAdoptionRuntime,adoptIndividual} from './adopt-individual.mjs';
const need=(v,e)=>{if(!v)throw Error(e)};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x20\x7f]/u.test(x);
function physical(p,dir=false){need(typeof p==='string'&&path.isAbsolute(p)&&fs.realpathSync.native(p)===p,'VI_ADOPT_UI_PATH');const s=fs.lstatSync(p);need(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile()&&s.nlink===1),'VI_ADOPT_UI_PATH');return s}
export function parseAdoptionUIArgs(args){
 const out={};for(let i=0;i<args.length;i+=2){const key=args[i],v=args[i+1];need(['--runtime','--parent','--routes'].includes(key)&&!Object.hasOwn(out,key.slice(2))&&typeof v==='string'&&!v.startsWith('--'),'VI_ADOPT_UI_ARGS');out[key.slice(2)]=v}
 need(Object.keys(out).length===3,'VI_ADOPT_UI_ARGS');return out
}
// Connection routes are supplied by the application provisioner, never by an existing individual's data.
export function readRoutes(file){
 const s=physical(file);need(s.size<=16384,'VI_ADOPT_UI_ROUTES');const r=JSON.parse(fs.readFileSync(file,'utf8'));
 need(exact(r,['schema','routes'])&&r.schema==='vi-adoption-routes/1'&&Array.isArray(r.routes)&&r.routes.length>0&&r.routes.length<=16,'VI_ADOPT_UI_ROUTES');
 need(r.routes.every(x=>exact(x,['provider','model'])&&id(x.provider)&&id(x.model)),'VI_ADOPT_UI_ROUTE');
 need(new Set(r.routes.map(x=>JSON.stringify([x.provider,x.model]))).size===r.routes.length,'VI_ADOPT_UI_ROUTE_DUPLICATE');return r.routes
}
export function acceptChoice(routes,choice){
 need(exact(choice,['schema','index','name'])&&choice.schema==='vi-adoption-choice/1'&&Number.isSafeInteger(choice.index)&&choice.index>=0&&choice.index<routes.length&&typeof choice.name==='string'&&Array.from(choice.name).length<=64&&!/[\x00-\x1f\x7f-\x9f]/u.test(choice.name),'VI_ADOPT_UI_CHOICE');
 return {...routes[choice.index],displayName:choice.name.trim()||'VI'}
}
export function decodeChoice(routes,raw,exit){
 need(exit.code===0&&exit.signal===null,'VI_ADOPT_UI_EXIT');if(raw.trim()==='')return null;
 need(Buffer.byteLength(raw,'utf8')<=2048,'VI_ADOPT_UI_OUTPUT');return acceptChoice(routes,JSON.parse(raw))
}
async function pick(runtime,routes){
 const profileDir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'vi-adoption-window-')));
 const child=spawn(runtime.desktopExe,[],{cwd:profileDir,windowsHide:false,stdio:['pipe','pipe','pipe']});
 let raw='',oversize=false;child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{if(!oversize){raw+=s;if(Buffer.byteLength(raw,'utf8')>2048){oversize=true;child.kill()}}});child.stderr.resume();child.stdin.on('error',()=>{});
 const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}))});
 child.stdin.end(JSON.stringify({schema:'vi-adoption-window/1',routes,profileDir})+'\n');
 const exit=await done;need(!oversize,'VI_ADOPT_UI_OUTPUT');return decodeChoice(routes,raw,exit)
}
export async function adoptFromWindow(o){
 physical(o.parent,true);const runtime=validateAdoptionRuntime(readAdoptionRuntime(o.runtime)),routes=readRoutes(o.routes);
 const choice=await pick(runtime,routes);if(choice===null)return null;
 return adoptIndividual({runtime,parent:o.parent,...choice})
}
