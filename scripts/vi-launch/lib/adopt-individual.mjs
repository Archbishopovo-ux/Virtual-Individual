import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {createIndividual} from '../../../packages/vi-factory/create-individual.mjs';
import {resolveHostLaunch} from '../../vi-host/lib/host-launch.mjs';
const need=(v,e)=>{if(!v)throw Error(e)};const sha=v=>createHash('sha256').update(v).digest('hex');
const exact=(x,required,optional=[])=>x&&typeof x==='object'&&!Array.isArray(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k));
const id=x=>typeof x==='string'&&x.length>0&&x.length<=128&&!/[\x00-\x20\x7f]/u.test(x);
function physical(p,dir=false){need(typeof p==='string'&&path.isAbsolute(p)&&path.resolve(p)===p&&fs.realpathSync.native(p)===p,'VI_ADOPT_PHYSICAL');const s=fs.lstatSync(p);need(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile()&&s.nlink===1),'VI_ADOPT_PHYSICAL');return s}
function pinnedFile(p,h){const s=physical(p);need(s.size>0&&s.size<=256*1024*1024&&/^[a-f0-9]{64}$/u.test(h)&&sha(fs.readFileSync(p))===h,'VI_ADOPT_RUNTIME_PIN')}
export function readAdoptionRuntime(file){const s=physical(file);need(s.size<=65536,'VI_ADOPT_RUNTIME_SIZE');return JSON.parse(fs.readFileSync(file,'utf8'))}
export function validateAdoptionRuntime(runtime){
 need(exact(runtime,['schema','node','cliPackage','coreExe','desktopExe','sha256'],['providerPlugin'])&&runtime.schema==='vi-adoption-runtime/1','VI_ADOPT_RUNTIME_SCHEMA');
 need(exact(runtime.sha256,['node','cliManifest','coreExe','desktopExe']),'VI_ADOPT_RUNTIME_SCHEMA');const r=structuredClone(runtime);
 physical(r.cliPackage,true);pinnedFile(r.node,r.sha256.node);pinnedFile(r.coreExe,r.sha256.coreExe);pinnedFile(r.desktopExe,r.sha256.desktopExe);pinnedFile(path.join(r.cliPackage,'package.json'),r.sha256.cliManifest);
 need(new Set([r.node,r.coreExe,r.desktopExe]).size===3,'VI_ADOPT_RUNTIME_BINARY_COLLISION');
 resolveHostLaunch({cliPackage:r.cliPackage,node:r.node,expectedVersion:'0.4.1-alpha.1'});
 if(r.providerPlugin!==undefined){const v=r.providerPlugin;need(exact(v,['path','sha256','config'])&&v.config&&typeof v.config==='object'&&!Array.isArray(v.config)&&Buffer.byteLength(JSON.stringify(v.config),'utf8')<=32768,'VI_ADOPT_PROVIDER_PLUGIN');
  // Adoption never copies credential-shaped plugin settings into a new individual.
  function noSecrets(x){if(!x||typeof x!=='object')return;for(const [k,y] of Object.entries(x)){need(!/(?:api.?key|secret|password|token|authorization|credential|cookie|sessionId|traceFile)/iu.test(k),'VI_ADOPT_PLUGIN_PRIVATE_CONFIG');noSecrets(y)}}noSecrets(v.config);pinnedFile(v.path,v.sha256)}
 return r;
}
export function adoptIndividual({runtime,parent,provider,model,reasoningEffort,memoryProvider,memoryModel,memoryReasoning='off',displayName='VI',responseLanguage,timeZone}={}){
 // Explicit provider/model; no inherited credentials, default task, or proactive dispatch.
 need(id(provider)&&id(model),'VI_ADOPT_MODEL_REQUIRED');physical(parent,true);const r=validateAdoptionRuntime(runtime);
 need(reasoningEffort===undefined||id(reasoningEffort),'VI_ADOPT_REASONING');need(['off','low'].includes(memoryReasoning),'VI_ADOPT_MEMORY_REASONING');need((memoryProvider===undefined&&memoryModel===undefined)||(id(memoryProvider)&&id(memoryModel)),'VI_ADOPT_MEMORY_MODEL');
 // The foreground uses the chosen provider's default unless explicitly selected.
 // The existing memory contract needs a low/off worker; allow a separate explicit
 // compatible route, otherwise use the selected model without inventing another.
 const modelChoice={provider,model,...(reasoningEffort===undefined?{}:{reasoningEffort})};const memoryWorker={provider:memoryProvider??provider,model:memoryModel??model,reasoningEffort:memoryReasoning,maxTokens:2048};let configFile;
 const a=createIndividual({parent,displayName,responseLanguage,timeZone,persona:'一个新诞生的独立虚拟个体。可以自然交流，逐渐形成表达方式。不预设关系、既往经历或对方任务。',voice:'自然、明确、尊重对方；交流本身可以成立。',home:'独立本地个体；尚无共享经历或已知个人事实。',initializeRoot:({root})=>{
  const config={schema:'vi-individual-launch-config/1',root,node:r.node,cliPackage:r.cliPackage,coreExe:r.coreExe,desktopExe:r.desktopExe,model:modelChoice,modelChoices:[modelChoice],memoryWorker,workbenchWorker:null,initiative:false,...(r.providerPlugin===undefined?{}:{providerPlugin:r.providerPlugin})};
  configFile=path.join(root,'launch.json');const fd=fs.openSync(configFile,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(config,null,2)+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 }});return {root:a.root,identity:a.identity,configFile};
}
export function parseAdoptionArgs(args){
 const required=new Set(['runtime','parent','provider','model']),optional=new Set(['name','language','timezone','reasoning','memory-provider','memory-model','memory-reasoning']);const options={};let prepareOnly=false;
 for(let i=0;i<args.length;i++){const x=args[i];if(x==='--prepare-only'){need(!prepareOnly,'VI_ADOPT_ARG_DUPLICATE');prepareOnly=true;continue}const k=x.startsWith('--')?x.slice(2):'';need(required.has(k)||optional.has(k),'VI_ADOPT_ARG_UNKNOWN');need(!Object.hasOwn(options,k),'VI_ADOPT_ARG_DUPLICATE');const v=args[++i];need(typeof v==='string'&&v.length>0&&!v.startsWith('--'),'VI_ADOPT_ARG_VALUE');options[k]=v;}
 need([...required].every(k=>Object.hasOwn(options,k)),'VI_ADOPT_ARG_REQUIRED');return {prepareOnly,options};
}
