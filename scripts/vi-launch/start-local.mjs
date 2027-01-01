import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readAdoptionRuntime,validateAdoptionRuntime} from './lib/adopt-individual.mjs';
import {validatePreviewLaunchConfig} from './lib/preview-launch-config.mjs';

// Developer source-preview bootstrap only. The existing launch-individual.mjs owns
// all lifecycle/credential/authorization decisions; this wrapper copies just two
// build outputs and writes a fresh runtime manifest in an isolated local root.
const need=(ok,code)=>{if(!ok)throw Error(code)};
const physical=(p,dir=false,allowBuildLinks=false)=>{
  const q=fs.realpathSync.native(path.resolve(p)),s=fs.lstatSync(q);
  need(dir?s.isDirectory():s.isFile()&&(allowBuildLinks||s.nlink===1),'VI_LOCAL_PHYSICAL');
  return q;
};
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===keys.slice().sort().join('|');
const writeNew=(p,value)=>{const fd=fs.openSync(p,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
const readSmall=p=>{const s=fs.lstatSync(p);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=65536&&physical(p)===p,'VI_LOCAL_MANIFEST');return JSON.parse(fs.readFileSync(p,'utf8'))};
const root=physical(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),true);
const launcher=path.join(root,'scripts','vi-launch','launch-individual.mjs');
const args={};let prepareOnly=false,newIndividual=false;
for(let i=2;i<process.argv.length;i++){
 const key=process.argv[i];
 if(key==='--prepare-only'){need(!prepareOnly,'VI_LOCAL_DUPLICATE_OPTION');prepareOnly=true;continue}
 if(key==='--new'){need(!newIndividual,'VI_LOCAL_DUPLICATE_OPTION');newIndividual=true;continue}
 if(key==='--help'){console.log('Usage: node scripts/vi-launch/start-local.mjs [--data-root PATH] [--build-dir PATH] [--sdk-package PATH] [--prepare-only] [--new | --individual ID]');process.exit(0)}
 need(['--data-root','--build-dir','--sdk-package','--individual'].includes(key)&&!Object.hasOwn(args,key),'VI_LOCAL_OPTION');const value=process.argv[++i];need(typeof value==='string'&&value&&!value.startsWith('--'),'VI_LOCAL_OPTION_VALUE');args[key]=value;
}
need(process.platform==='win32','VI_LOCAL_WINDOWS_ONLY');need(!(newIndividual&&args['--individual']),'VI_LOCAL_INDIVIDUAL_CONFLICT');
need(args['--data-root']||process.env.LOCALAPPDATA,'VI_LOCAL_DATA_ROOT');
const requested=path.resolve(args['--data-root']??path.join(process.env.LOCALAPPDATA,'VI-0.1.0-preview'));
const parent=physical(path.dirname(requested),true),data=path.join(parent,path.basename(requested));
need(!fs.existsSync(data)||physical(data,true)===data,'VI_LOCAL_DATA_ROOT_ALIAS');
const markerFile=path.join(data,'preview-owner.json'),runtimeFile=path.join(data,'runtime.json'),routesFile=path.join(data,'routes.json'),subjects=path.join(data,'subjects');
const route={schema:'vi-first-use-routes/1',preferredIndex:null,routes:[{provider:'deepseek-account',model:'deepseek-flash',costNotice:'通过 DeepSeek 官方账号登录；模型服务按账号实际使用计费。'},{provider:'deepseek-official',model:'deepseek-flash',costNotice:'使用自己的 API Key；模型服务按实际使用计费。'}]};
const marker={schema:'vi-local-preview-owner/2',sourceRoot:root,launcherSha256:sha(launcher),helperSha256:sha(fileURLToPath(import.meta.url)),version:'0.1.0-preview'};
if(!fs.existsSync(data)){
 const native=physical(args['--build-dir']??path.join(root,'build','debug'),true),cliPackage=physical(args['--sdk-package']??path.join(root,'sdk','node_modules','@deepseek-ai','dsh'),true),node=physical(process.execPath);
 const staged=fs.mkdtempSync(path.join(parent,'.vi-preview-stage-'));const bin=path.join(staged,'bin');fs.mkdirSync(bin);fs.mkdirSync(path.join(staged,'subjects'));
 for(const name of ['core-dsh-adapter.exe','vi-standard-window.exe'])fs.copyFileSync(physical(path.join(native,name),false,true),path.join(bin,name),fs.constants.COPYFILE_EXCL);
 const coreExe=path.join(data,'bin','core-dsh-adapter.exe'),desktopExe=path.join(data,'bin','vi-standard-window.exe');
 const rt={schema:'vi-adoption-runtime/1',node,cliPackage,coreExe,desktopExe,sha256:{node:sha(node),cliManifest:sha(physical(path.join(cliPackage,'package.json'))),coreExe:sha(path.join(bin,'core-dsh-adapter.exe')),desktopExe:sha(path.join(bin,'vi-standard-window.exe'))}};
 validateAdoptionRuntime({...rt,coreExe:path.join(bin,'core-dsh-adapter.exe'),desktopExe:path.join(bin,'vi-standard-window.exe')});
 const stagedRuntime=path.join(staged,'runtime.json');writeNew(stagedRuntime,rt);writeNew(path.join(staged,'routes.json'),route);writeNew(path.join(staged,'preview-owner.json'),{...marker,runtimeSha256:sha(stagedRuntime)});
 need(!fs.existsSync(data),'VI_LOCAL_DATA_ROOT_RACE');fs.renameSync(staged,data);
}else{
 need(fs.existsSync(markerFile),'VI_LOCAL_DATA_ROOT_NOT_THIS_PREVIEW');const saved=readSmall(markerFile);need(exact(saved,[...Object.keys(marker),'runtimeSha256'])&&Object.keys(marker).every(k=>saved[k]===marker[k]),'VI_LOCAL_DATA_ROOT_NOT_THIS_PREVIEW');
 need(physical(runtimeFile)===runtimeFile&&saved.runtimeSha256===sha(runtimeFile),'VI_LOCAL_RUNTIME_CHANGED');
 // Never replace a runtime, route, individual, or credential in an existing root.
 const savedRoutes=readSmall(routesFile);need(JSON.stringify(savedRoutes)===JSON.stringify(route),'VI_LOCAL_ROUTE_CHANGED');
}
const runtime=validateAdoptionRuntime(readAdoptionRuntime(runtimeFile));need(runtime.providerPlugin===undefined,'VI_LOCAL_PRODUCTION_ROUTE_ONLY');
need(runtime.coreExe===path.join(data,'bin','core-dsh-adapter.exe')&&runtime.desktopExe===path.join(data,'bin','vi-standard-window.exe')&&runtime.node===physical(process.execPath),'VI_LOCAL_RUNTIME_SCOPE');need(physical(subjects,true)===subjects,'VI_LOCAL_SUBJECT_ROOT');
const existing=fs.readdirSync(subjects,{withFileTypes:true});
need(existing.every(e=>e.isDirectory()&&!e.isSymbolicLink()&&/^vi-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(e.name)),'VI_LOCAL_UNRECOGNIZED_SUBJECT');
if(prepareOnly){console.log('VI_LOCAL_PREPARED',JSON.stringify({dataRoot:data,individuals:existing.length,networkRequests:0}));process.exit(0)}
let launchArgs;
if(newIndividual||existing.length===0&&!args['--individual']){
 launchArgs=['--first-use','--runtime',runtimeFile,'--parent',subjects,'--routes',routesFile];
}else{
 const chosen=args['--individual']??(existing.length===1?existing[0].name:null);need(chosen&&existing.some(x=>x.name===chosen),'VI_LOCAL_SELECT_INDIVIDUAL');
 const chosenDir=path.join(subjects,chosen);need(physical(chosenDir,true)===chosenDir,'VI_LOCAL_SUBJECT_ALIAS');
 const cfg=path.join(chosenDir,'launch.json');need(physical(cfg)===cfg,'VI_LOCAL_SUBJECT_CONFIG');
 const savedCfg=readSmall(cfg),selectedRoute=route.routes.find(r=>r.provider===savedCfg.model?.provider&&r.model===savedCfg.model?.model);need(selectedRoute,'VI_LOCAL_ROUTE_CHANGED');validatePreviewLaunchConfig(savedCfg,{root:chosenDir,runtime,route:selectedRoute});launchArgs=[cfg];
}
const result=spawnSync(runtime.node,[launcher,...launchArgs],{cwd:root,stdio:'inherit',windowsHide:true});
if(result.error)throw result.error;process.exitCode=result.status??1;
