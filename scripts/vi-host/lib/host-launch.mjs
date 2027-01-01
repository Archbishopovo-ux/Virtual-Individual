import fs from 'node:fs';
import path from 'node:path';

/** Explicit RC2 request-only opt-in. No hook for stock/default carriers. */
export function withRequestOnlyContext(carrier, enabled=false){
  if(!enabled)return carrier;
  if(carrier.requestOnlyContext===true)return carrier;
  if(carrier.kind!=='cli'||!['0.3.0-rc.2','0.4.0-rc.1','0.4.1-alpha.1'].includes(carrier.version))throw Error('VI_REQUEST_ONLY_CARRIER_REQUIRED');
  const hook=new URL(carrier.version!=='0.3.0-rc.2'?'./rc1-request-only.mjs':'./rc2-request-only.mjs',import.meta.url);
  if(!fs.existsSync(hook))throw Error('VI_RC2_REQUEST_ONLY_HOOK_MISSING');
  const entryArgs=[...carrier.entryArgs];
  const index=entryArgs.indexOf(carrier.entry);
  if(index<0)throw Error('VI_RC2_REQUEST_ONLY_ENTRY_REQUIRED');
  entryArgs.splice(index,0,'--import',hook.href);
  return {...carrier,entryArgs,requestOnlyContext:true};
}
/** Extend the existing direct-PID launcher with the official standalone CLI carrier. */
export function resolveHostLaunch({install,cliPackage,runtimeConfig,expectedVersion,node=process.execPath}={}) {
  let selectionFile,mediaWorkerPreset,patches=[],requestOnlyContext=false;
  if(cliPackage===undefined&&runtimeConfig!==undefined){
    if(typeof runtimeConfig!=='string'||runtimeConfig.trim()===''||!fs.existsSync(runtimeConfig))throw Error('HOST_RUNTIME_CONFIG_MISSING');
    let selection;try{selection=JSON.parse(fs.readFileSync(runtimeConfig,'utf8'));}catch{throw Error('HOST_RUNTIME_CONFIG_INVALID');}
    if(selection?.schema!=='vi-backend-runtime/1'||typeof selection.enabled!=='boolean')throw Error('HOST_RUNTIME_CONFIG_INVALID');
    if(!selection.enabled)throw Error('HOST_RUNTIME_DISABLED');
    if(typeof selection.cliPackage!=='string'||!path.isAbsolute(selection.cliPackage)||typeof selection.version!=='string')throw Error('HOST_RUNTIME_CONFIG_INVALID');
    if(expectedVersion!==undefined&&expectedVersion!==selection.version)throw Error('HOST_RUNTIME_VERSION_MISMATCH');
    cliPackage=selection.cliPackage;expectedVersion=selection.version;selectionFile=path.resolve(runtimeConfig);
    if(selection.requestOnlyContext!==undefined&&typeof selection.requestOnlyContext!=='boolean')throw Error('VI_RC2_REQUEST_ONLY_SELECTION_INVALID');
    requestOnlyContext=selection.requestOnlyContext===true;
    if(selection.patches!==undefined){
      if(!Array.isArray(selection.patches)||selection.patches.length>4||selection.patches.some(p=>typeof p!=='string'||!path.isAbsolute(p)||!fs.existsSync(p)||!fs.statSync(p).isFile()))throw Error('HOST_RUNTIME_PATCH_INVALID');
      patches=[...selection.patches];
    }
    if(selection.mediaWorkerPreset!==undefined){
      if(typeof selection.mediaWorkerPreset!=='string'||!/^[a-z][a-z0-9-]{0,63}$/u.test(selection.mediaWorkerPreset)||patches.length===0)
        throw Error('HOST_MEDIA_WORKER_PRESET_INVALID');
      mediaWorkerPreset=selection.mediaWorkerPreset;
    }
  }
  if(cliPackage!==undefined&&cliPackage!==null&&cliPackage!==''){
    if(typeof cliPackage!=='string')throw Error('HOST_CLI_PACKAGE_INVALID');
    const root=fs.realpathSync(path.resolve(cliPackage));
    const manifest=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
    if(manifest.name!=='@deepseek-ai/dsh'||typeof manifest.version!=='string')throw Error('HOST_CLI_PACKAGE_IDENTITY');
    if(expectedVersion!==undefined&&manifest.version!==expectedVersion)throw Error('HOST_RUNTIME_VERSION_MISMATCH');
    const relative=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.dsh;
    if(typeof relative!=='string'||path.isAbsolute(relative))throw Error('HOST_CLI_ENTRY_INVALID');
    const entry=fs.realpathSync(path.resolve(root,relative));
    const rel=path.relative(root,entry);
    if(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel)||!fs.statSync(entry).isFile())throw Error('HOST_CLI_ENTRY_OUTSIDE');
    return withRequestOnlyContext({kind:'cli',exe:node,entry,entryArgs:['--expose-internals',entry],
      cliPackage:root,version:manifest.version,patches,...(mediaWorkerPreset?{mediaWorkerPreset}:{}),...(selectionFile?{selectionFile}:{})},requestOnlyContext);
  }
  if(typeof install!=='string')throw Error('HOST_INSTALL_REQUIRED');
  const root=path.resolve(install),exe=path.join(root,'DeepSeek Harness.exe');
  if(!fs.existsSync(exe))throw Error('HOST_EXE_MISSING');
  const entry=path.join(root,'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js');
  return {kind:'electron-node',exe,entry,entryArgs:['--expose-internals',entry],install:root};
}

export function hostEnvironment(base,{kind,home,cliPackage,install,mediaWorkerPreset}){
  const env={...base,DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1'};
  delete env.VI_MEDIA_WORKER_PRESET;
  if(kind==='cli'&&mediaWorkerPreset)env.VI_MEDIA_WORKER_PRESET=mediaWorkerPreset;
  if(kind==='cli'&&cliPackage)env.VI_DSH_PACKAGE_JSON=path.join(cliPackage,'package.json');
  else if(kind==='electron-node'&&install)env.VI_DSH_PACKAGE_JSON=path.join(install,'resources','app.asar','dsh','package.json');
  else delete env.VI_DSH_PACKAGE_JSON;
  if(kind==='electron-node')env.ELECTRON_RUN_AS_NODE='1';
  else delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export const redactHostLogs=text=>String(text??'').replace(/([?&]token=)[^\s"'<>]+/gu,'$1<redacted>');

/** A restart re-reads its selection; explicitly selected packages retain the recorded version pin. */
export function restartRuntimeOptions(args,previous={}){
  const expectedVersion=args['runtime-version'];
  if(args['electron-fallback']===true||args.runtime==='electron')return {runtime:'electron'};
  if(args['cli-package']!==undefined)return {cliPackage:args['cli-package'],expectedVersion};
  if(args['runtime-config']!==undefined)return {runtimeConfig:args['runtime-config'],expectedVersion};
  if(previous.runtimeConfig)return {runtimeConfig:previous.runtimeConfig,expectedVersion};
  if(previous.runtime?.cliPackage)return {cliPackage:previous.runtime.cliPackage,expectedVersion:expectedVersion??previous.runtime.version};
  if(args.runtime===undefined&&previous.runtime?.kind==='electron-node')return {runtime:'electron'};
  return {expectedVersion};
}
