import {openLoginGate} from './first-use-window.mjs'
import {connectAccount} from './connection-account.mjs'
import {manage,providerPatch,checkRoute,checker,checkProfile,connect,promptKey} from './connection.mjs'
import {recoverWindow} from './retry-window.mjs'
// Shared standalone orchestration, used by normal desktop entry and the headless acceptance driver.
// Every path belongs to the explicitly created individual. No default model credentials.
import fs from 'node:fs';import path from 'node:path';import net from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';import {once} from 'node:events';import {randomBytes,createHash} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';import {fileURLToPath,pathToFileURL} from 'node:url';import {DatabaseSync} from 'node:sqlite';
import {acquireLaunch} from './individual-launch-lock.mjs';
import {initializeFreshGenesis} from './fresh-memory-genesis.mjs';
import {createFreshMemorySupervisor,serveProductionMemoryLease} from './fresh-memory-supervisor.mjs';
import {startRustLifecycle} from './rust-lifecycle.mjs';
import {resolveHostLaunch,hostEnvironment,redactHostLogs} from '../../vi-host/lib/host-launch.mjs';
import {writeStockWebProfile} from '../../vi-host/lib/isolated-profile.mjs';
import {sessionLogPrivacyOverlay,assertSessionLogPrivacy} from './session-log-privacy.mjs';
import {buildFreshMemoryLaunchConfig,validateFreshMemoryConfig} from '../../../packages/vi-continuity/src/fresh-memory-contract.mjs';
import {createAlphaSessionClient} from '../../../packages/vi-session-client/src/client.mjs';
const STAGE=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const sha=b=>createHash('sha256').update(b).digest('hex'),url=p=>pathToFileURL(p).href;
const requireIt=(v,e)=>{if(!v)throw Error(e)};
const id=x=>typeof x==='string'&&x.length>0&&x.length<129&&!/[\x00-\x1f]/.test(x);
const phys=(p,dir=false)=>{requireIt(path.isAbsolute(p)&&fs.realpathSync.native(p)===p,'VI_LAUNCH_PHYSICAL');const s=fs.lstatSync(p);requireIt(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile()&&s.nlink===1),'VI_LAUNCH_PHYSICAL');return p};
const mkdir=p=>{if(!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});return phys(p,true)};
const write=(p,v)=>{const f=fs.openSync(p,'wx',0o600);try{fs.writeFileSync(f,JSON.stringify(v));fs.fsyncSync(f)}finally{fs.closeSync(f)}};
const alive=pid=>{if(!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}};
function closedPort(port){return new Promise(resolve=>{const s=net.createConnection({host:'127.0.0.1',port});const done=v=>{s.destroy();resolve(v)};s.setTimeout(400);s.once('connect',()=>done(false));s.once('error',e=>done(e.code==='ECONNREFUSED'));s.once('timeout',()=>done(false))})}
async function until(fn,ms=15000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn();if(x)return x;await wait(80)}throw Error('VI_LAUNCH_DEADLINE')}
const selectOptions=o=>{requireIt(o&&id(o.provider)&&id(o.model),'VI_LAUNCH_MODEL_REQUIRED');return structuredClone(o)};
function previousBenchEpoch(root,generation){
 const file=path.join(root,'workbench-ledger.sqlite');if(!fs.existsSync(file))return null;phys(file);const db=new DatabaseSync(file,{readOnly:true});try{const row=db.prepare('SELECT epoch FROM binding WHERE id=1').get();requireIt(/^g[1-9]\d*$/.test(row?.epoch??'')&&Number(row.epoch.slice(1))<generation,'VI_LAUNCH_BENCH_EPOCH');return row.epoch}finally{db.close()}
}
// No visible window is created by openIndividual. The caller must use startDesktop
// or an expressly synthetic headless test; ownership lasts until close().
export async function openIndividual({root,cliPackage,node=process.execPath,coreExe,desktopExe,model,modelChoices=[],memoryWorker,workbenchWorker=null,media=null,providerPlugin=null,initiative=false}={}){
 requireIt(typeof root==='string'&&path.isAbsolute(root)&&fs.realpathSync.native(root)===root,'VI_LAUNCH_ROOT');
 model=selectOptions(model);requireIt(Array.isArray(modelChoices)&&modelChoices.length<=16,"VI_LAUNCH_MODEL_CHOICES");modelChoices=modelChoices.map(selectOptions);memoryWorker=selectOptions(memoryWorker);if(workbenchWorker!==null)workbenchWorker=selectOptions(workbenchWorker);
 phys(coreExe);phys(node);phys(cliPackage,true);if(desktopExe)phys(desktopExe);
 if(providerPlugin){phys(providerPlugin.path);requireIt(/^[a-f0-9]{64}$/.test(providerPlugin.sha256)&&sha(fs.readFileSync(providerPlugin.path))===providerPlugin.sha256,'VI_LAUNCH_PROVIDER_PIN')}
 const official=model.provider==='deepseek-official'||model.provider==='deepseek-account';const account=model.provider==='deepseek-account'
 if(official){
  checkRoute(model)
  requireIt(!providerPlugin&&!workbenchWorker&&!media&&!initiative&&[memoryWorker,...modelChoices].every(m=>m.provider===model.provider&&m.model===model.model),'VI_CONNECTION_ROUTE')
 }else requireIt(providerPlugin&&['vi-privacy','vi-replay'].includes(model.provider),'VI_CONNECTION_ROUTE')
 const lease=await acquireLaunch(root);if(lease.role!=='primary')return lease;
 const subject=lease.owner.subjectId,sid=lease.owner.ownerSession;
 let core,host,child,rpc,sup,run,closed=false,started=false;
 let port,localToken,hostExit,desktopExit;
 let bridge,exitFile,exitReceipt,exitNonce,effectiveConfigSha256,gen;
 async function close(outcome={}){
  requireIt(!closed&&host&&core&&sup,'VI_LAUNCH_NOT_RUNNING');closed=true;
  // Caller must not close the Host underneath an active product desktop.
  requireIt(!child||!alive(child.pid),'VI_LAUNCH_DESKTOP_STILL_RUNNING');
  write(bridge.turnDrainRequestFile,{schema:'vi-core-turn-drain-request/1',hostPid:host.pid});
  const report=await until(()=>{try{const r=JSON.parse(fs.readFileSync(bridge.turnShutdownReportFile,'utf8'));return r.hostPid===host.pid&&r.trigger==='STOP_REQUEST'?r:null}catch{return null}},15000);
  requireIt(report.ok===true&&report.pending===0&&report.inFlight===0&&report.acceptingNewTurns===false,'VI_LAUNCH_DRAIN');
  write(exitFile,{schema:'vi-individual-host-exit/1',hostPid:host.pid,nonce:exitNonce});
  const result=await Promise.race([hostExit,wait(20000,null,{ref:false})]);requireIt(result&&result.code===0&&result.signal===null,'VI_LAUNCH_HOST_EXIT');
  const accepted=JSON.parse(fs.readFileSync(exitReceipt,'utf8'));requireIt(accepted.accepted===true&&accepted.hostPid===host.pid,'VI_LAUNCH_EXIT_RECEIPT');
  requireIt(!alive(host.pid)&&await closedPort(port),'VI_LAUNCH_HOST_PORT');
  await core.stop();requireIt(!alive(core.pid)&&await closedPort(core.port),'VI_LAUNCH_CORE_PORT');
  const seal=sup.sealObservedExit({hostPid:host.pid,exitCode:0,signal:null,drained:true,gracefulExit:true,processExit:true,portReleased:true,effectiveConfigSha256,startedAt:gen,hostPort:port});
  sup.closeReady();await rpc.close();rpc=null;
  const receipt={...outcome,schema:'vi-individual-launch-receipt/1',subject,sessionId:sid,generation:seal.generation,hostPid:host.pid,corePid:core.pid,hostPortClosed:true,corePortClosed:true,desktopPid:child?.pid??null,desktopGone:child?!alive(child.pid):null,drained:true,seal:true};
  write(path.join(run,'launch-receipt.json'),receipt);lease.releaseClean();return receipt;
 }
 async function abortOwned(){
  // A failed lifecycle is never marked clean. Retain launcher and supervisor lock
  // if a child may have started; exact owned child handles only, no foreign kill.
  if(child?.exitCode===null)try{child.kill()}catch{}
  if(host?.exitCode===null)try{host.kill()}catch{}
  if(core)await core.stop({startingFailed:true}).catch(()=>{});
  if(rpc)await rpc.close().catch(()=>{});
  if(sup?.state().phase==='READY')try{sup.closeReady()}catch{}
  lease.abandon();
 }
 try{
  const workspace=mkdir(path.join(root,'workspace')),home=mkdir(path.join(root,'host-home')),coreDir=mkdir(path.join(root,'core-runtime')),runs=mkdir(path.join(root,'launch-runs'));
  run=fs.realpathSync.native(fs.mkdtempSync(path.join(runs,'run-')));
  const profile=path.join(home,'profiles','web');
  if(!fs.existsSync(profile))writeStockWebProfile(home);
  else phys(profile,true); // preserve existing local profile; effective config below is checked
  const genesis=fs.existsSync(path.join(root,'memory'))?{sidecarDir:path.join(root,'memory','sidecar'),recoveryDir:path.join(root,'memory','recovery'),controllerDir:path.join(root,'memory','controller'),receiptSha256:sha(fs.readFileSync(phys(path.join(root,'memory','controller','genesis-receipt.json'))))}:initializeFreshGenesis({root,subjectId:subject});
  const receiptSchema=JSON.parse(fs.readFileSync(phys(path.join(genesis.controllerDir,'genesis-receipt.json')),'utf8')).schema;
  requireIt(['vi-fresh-memory-genesis/1','vi-portable-memory-origin/1'].includes(receiptSchema),'VI_LAUNCH_MEMORY_ORIGIN');
  const {config:memory}=buildFreshMemoryLaunchConfig({root,subjectId:subject,ownerSession:sid,sdkPackageJson:path.resolve(cliPackage,'../../..','package.json'),memoryWorker,receiptSha256:genesis.receiptSha256,qualifiedBy:receiptSchema==='vi-portable-memory-origin/1'?'vi-portable-import':'vi-fresh-genesis'});
  sup=createFreshMemorySupervisor({root,dir:genesis.sidecarDir,recoveryRoot:genesis.recoveryDir,controller:genesis.controllerDir,binding:validateFreshMemoryConfig(memory).binding,epoch:1,subjectId:subject,receiptSha256:genesis.receiptSha256});
  const previous=sup.state().generation;gen='g'+(previous+1);rpc=await serveProductionMemoryLease(sup);
  const discovery=path.join(coreDir,'discovery');core=await startRustLifecycle({exe:coreExe,discovery,subjectId:subject,principalId:'owner'});
  bridge={coreStateFile:discovery,coreLifecycleOnly:true,coreTimeoutMs:1200,guestIsolation:true,preset:'vi-active',principalPath:memory.principalPath,contentRoot:root,diagnosticsPath:path.join(run,'bridge.jsonl'),cognitionEnabled:true,cognitionSubjectId:subject,turnPendingFile:path.join(coreDir,'turn-pending.json'),turnShutdownReportFile:path.join(run,'turn-shutdown.json'),turnDrainRequestFile:path.join(run,'turn-drain-request.json'),turnDrainMs:4000,initiativeTrustedCwd:workspace,initiative:initiative===true?{enabled:true,quiet:false,focus:false,idleMs:5000}:{enabled:false}};
  exitFile=path.join(run,'host-exit-request.json');exitReceipt=path.join(run,'host-exit-accepted.json');exitNonce=randomBytes(32).toString('hex');
  const inserts=[{id:'vi-individual-host-exit',name:url(path.join(STAGE,'scripts/vi-launch/lib/individual-host-exit.mjs')),config:{requestFile:exitFile,receiptFile:exitReceipt,nonce:exitNonce}},{id:'vi-memory-worker',name:'@deepseek-ai/dsh-agent-preset',config:{id:'vi-memory-worker',name:'VI memory worker',plugins:[{id:'worker-native',name:'@deepseek-ai/dsh-tool-registry-native',config:{allow:[]}}]}}];
  if(media!==null){requireIt(media&&typeof media==='object'&&/^[a-f0-9]{64}$/.test(media.manifestSha256),'VI_LAUNCH_MEDIA');bridge.media={manifestSha256:media.manifestSha256,workerAgentOptions:selectOptions(media.workerAgentOptions)};inserts.push({id:'vi-media-worker',name:'@deepseek-ai/dsh-agent-preset',config:{id:'vi-media-worker',name:'VI media worker',plugins:[{id:'media-native',name:'@deepseek-ai/dsh-tool-registry-native',config:{allow:['send_image']}},{id:'media-bound',name:url(path.join(STAGE,'packages/vi-core/src/bound-image.mjs'))}]}})}
  if(official)inserts.push(checker(run,model,home));
  if(providerPlugin)inserts.push({id:'vi-local-provider',name:url(providerPlugin.path),config:{...providerPlugin.config,sessionId:sid,traceFile:path.join(run,'provider-trace.jsonl')}});
  const ownerPlugins=[{id:'vi-fresh-memory-owner',name:url(path.join(STAGE,'packages/vi-continuity/src/fresh-memory-owner.mjs')),config:memory},{id:'persona',name:url(path.join(STAGE,'packages/vi-core/src/bridge-plugin-fresh-memory.mjs')),config:bridge},{id:'owner-ptc',name:'@deepseek-ai/dsh-tool-registry-ptc',config:{maxParallelSubCalls:1}},{id:'compaction',name:'cordis:group',group:true,isolate:{compaction:true},config:[{id:'compaction-basic',name:'@deepseek-ai/dsh-compaction-basic'}]}];
  if(workbenchWorker){const priorEpoch=previousBenchEpoch(root,previous+1);inserts.push({id:'vi-workbench-worker',name:'@deepseek-ai/dsh-agent-preset',config:{id:'vi-workbench-worker',name:'VI separate workbench',plugins:[{id:'bench-worker-native',name:'@deepseek-ai/dsh-tool-registry-native',config:{allow:[]}}]}});ownerPlugins.push({id:'bench-native',name:url(path.join(STAGE,'packages/vi-core/src/workbench/fresh-background-tool.mjs')),config:{enabled:true,principalPath:memory.principalPath,ownerSession:sid,trustedCwd:workspace,epoch:gen,priorEpoch,workerPreset:'vi-workbench-worker',workerAgentOptions:workbenchWorker}})}
  inserts.push({id:'vi-parent',name:'@deepseek-ai/dsh-agent-preset',config:{id:'vi-active',name:'VI individual',plugins:ownerPlugins}});
  const patch=path.join(run,'host-patch.yml');write(patch,[...(official?[providerPatch(home)]:[]),...(account?[{id:'deepseek-account',config:{desktopPlatform:'win32'}}]:[]),{id:'agent-default-model',config:model},{id:'agent-preset-registry',config:{default:'vi-active',selectedDefault:'vi-active'}},sessionLogPrivacyOverlay(),{insert:inserts}]);
  const carrier=resolveHostLaunch({cliPackage,expectedVersion:'0.4.1-alpha.1',node});
  const env=hostEnvironment({PATH:process.env.PATH,HOME:root,USERPROFILE:root,SystemRoot:process.env.SystemRoot,TMPDIR:run,TEMP:run,TMP:run},{...carrier,home});
  // Validate effective configuration from the actual pinned DSH carrier before spawning it.
  const dump=execFileSync(carrier.exe,[carrier.entry,'--profile','web','--patch',patch,'--dump-config'],{env,cwd:root,stdio:['ignore','pipe','pipe'],maxBuffer:32*1024*1024,timeout:90000}).toString('utf8');
  effectiveConfigSha256=sha(dump);
  const yaml=(await import(url(createRequire(memory.sdkPackageJson).resolve('yaml')))).default;const effective=yaml.parse(dump,{logLevel:'silent'}),owners=[];
  assertSessionLogPrivacy(effective);if(official)checkProfile(effective,home,account);
  function visit(v){if(!v||typeof v!=='object'||v.disabled===true)return;if(v.name==='@deepseek-ai/dsh-agent-preset'&&v.config?.id==='vi-active')owners.push(v.config);for(const x of Object.values(v))visit(x)}visit(effective);
  requireIt(owners.length===1&&owners[0].plugins?.find(p=>p.id==='persona')?.config?.contentRoot===root,'VI_LAUNCH_EFFECTIVE_OWNER');
  host=spawn(carrier.exe,[...carrier.entryArgs,'--profile','web','--patch',patch,'--host','127.0.0.1','--port','0','--no-open'],{cwd:root,env,windowsHide:true,stdio:['pipe','pipe','pipe']});started=true;
  hostExit=new Promise(resolve=>{host.once('exit',(code,signal)=>resolve({code,signal}));host.once('error',e=>resolve({error:e.code??'SPAWN'}))});sup.register(host);host.stdin.end(JSON.stringify(rpc.capability()));
  let out='';for(const stream of [host.stdout,host.stderr])stream.on('data',bytes=>{out=(out+String(bytes)).slice(-16384)});
  const m=await until(()=>out.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]{43})/),60000);
  port=Number(m[1]);localToken=m[2];const origin='http://127.0.0.1:'+port;const client=createAlphaSessionClient({origin,token:localToken});const auth=await client.authenticate();requireIt(auth.status===303&&auth.cookie,'VI_LAUNCH_AUTH');
  const ids=(await client.listSessions()).map(x=>typeof x==='string'?x:(x.id??x.sessionId));
  if(previous===0){requireIt(!ids.includes(sid),'VI_LAUNCH_FRESH_ALREADY_EXISTS');const created=await client.create({cwd:workspace,sessionId:sid,agentPreset:'vi-active'},{signal:AbortSignal.timeout(30000)});requireIt(!created?.code,created?.code==='agent-preset/invalid'&&String(created.message).includes('PROD_MEMORY_ADMISSION_REQUIRED')?'VI_MEMORY_ADMISSION_REQUIRED':'VI_LAUNCH_CREATE');}
  else requireIt(ids.includes(sid),'VI_LAUNCH_COLD_SESSION_MISSING');
  await until(async()=>{const all=await client.listSessions();return all.some(x=>(typeof x==='string'?x:(x.id??x.sessionId))===sid)});
  requireIt(sup.state().phase==='LEASED'&&sup.state().generation===previous+1,'VI_LAUNCH_LEASE_NOT_CURRENT');
  return {role:'primary',root,run,sessionId:sid,generation:previous+1,client,hostPid:host.pid,corePid:core.pid,
    async startDesktop(initialDraft="",recover=null,preconnectAccountConsent=false,loginGate=null){let gate=loginGate;try{
      const validDraft=x=>typeof x==="string"&&Buffer.byteLength(x,"utf8")<=8192&&!x.includes("\0");
      requireIt(validDraft(initialDraft)&&(initialDraft===""||previous===0),"VI_LAUNCH_INITIAL_DRAFT");requireIt(typeof preconnectAccountConsent==='boolean'&&(!preconnectAccountConsent||account&&previous===0&&initialDraft===""&&typeof recover==='function'),'VI_PRECONNECT_CONSENT');requireIt(!closed&&!child&&desktopExe,'VI_LAUNCH_DESKTOP_CONFIG');
      if(gate?.closed())return await close({connection:'cancelled',desktopStarted:false});
      if(official){
       try{if(account){await connectAccount({client,origin,model,ask:async()=>{if(preconnectAccountConsent)return {consent:true,method:'account'};const chosen=await openLoginGate({desktopExe},{schema:'vi-first-use-routes/1',preferredIndex:null,routes:[{provider:'deepseek-account',model:model.model,costNotice:'通过 DeepSeek 官方账号授权。'}]});if(chosen===null)return null;gate=chosen.gate;return {consent:true,method:'account'}},autoResume:true,onStage:stage=>gate?.update(stage),cancelled:()=>gate?.closed()===true,checkCatalog:async()=>{const nonce=randomBytes(32).toString('hex');write(path.join(run,'models.request.tmp'),{pid:host.pid,nonce});fs.renameSync(path.join(run,'models.request.tmp'),path.join(run,'models.request'));const res=await until(()=>{try{let r=JSON.parse(fs.readFileSync(path.join(run,'models.result'),'utf8'));return r.pid===host.pid&&r.nonce===nonce?r:null}catch{return null}},15000);return res.ok===true}})}else{if(gate){await gate.close();gate=null}await connect({client,model,run,home,hostPid:host.pid,ask:()=>promptKey(desktopExe,run,model)})}}
       catch(e){
        let connection=e.message==='VI_CONNECTION_CLEANUP_UNCONFIRMED'?'cleanup-unconfirmed':'blocked'
        if(e.message==='VI_CONNECTION_REVOKED')connection=await manage({client,home,ask:()=>promptKey(desktopExe,run,model,'revoked')})
        if(connection==='cleanup-unconfirmed')await promptKey(desktopExe,run,model,'uncertain').catch(()=>{})
        if(gate){await gate.finishFailure();gate=null}else if(recover)await recover(initialDraft,false)
        return await close({connection,desktopStarted:false})
       }
      }
      if(gate?.closed())return await close({connection:'cancelled',desktopStarted:false});gate?.update('closing');
      const firstRetry=previous===0&&initialDraft.trim()!==''&&typeof recover==='function';
      const page=async()=>{const p=await client.readPage({sessionId:sid,throughSeq:0,maxMessages:20},{signal:AbortSignal.timeout(5000)});requireIt(p&&typeof p==='object'&&Array.isArray(p.records)&&p.hasMore===false&&!p.code,'VI_FIRST_USE_HISTORY');return JSON.stringify(p)};
      let baseline=null;if(firstRetry){try{baseline=await page()}catch{await recover(initialDraft,false);return await close({firstUseRecovery:"history-unavailable"})}}
      let draft=initialDraft;
      const launch=()=>spawn(desktopExe,[],{cwd:root,windowsHide:false,stdio:['pipe','ignore','pipe']})
      child=launch()
      for(let attempt=1;;attempt++){
        let spawnError=null;desktopExit=new Promise(resolve=>{child.once('error',e=>{spawnError=e.code??'SPAWN'});child.once('close',(code,signal)=>resolve({code,signal,error:spawnError}))});
        let nativeReady=false,tail='';child.stderr.setEncoding('utf8');child.stderr.on('data',b=>{tail+=b;const lines=tail.split(/\r?\n/);tail=lines.pop().slice(-512);if(!nativeReady&&lines.includes('VI_DESKTOP_READY')){nativeReady=true;if(gate){const g=gate;gate=null;void g.close().then(()=>{if(process.platform==='win32'&&child?.pid)try{execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(New-Object -ComObject WScript.Shell).AppActivate(${child.pid}) | Out-Null`],{windowsHide:true,stdio:'ignore',timeout:4000})}catch{}}).catch(()=>{})}}});
        child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({root,origin,token:localToken,model,modelChoices,initialDraft:draft})+'\n');
        const result=await desktopExit;nativeReady=nativeReady||tail==='VI_DESKTOP_READY';
        write(path.join(run,attempt===1?'desktop-startup-receipt.json':`desktop-startup-receipt-attempt-${attempt}.json`),{ready:nativeReady,code:result.code,signal:result.signal,error:result.error,diagnostics:nativeReady?['VI_DESKTOP_READY']:['VI_DESKTOP_NOT_READY']});
        const gone=!alive(child.pid)&&!fs.existsSync(path.join(root,'seen-instance.lock'));
        if(gate){await gate.finishFailure();gate=null}
        if(nativeReady&&result.code===0&&result.signal===null&&gone){
          return await close(attempt===2?{firstUseRecovery:'retry-ready'}:{})
        }
        requireIt(firstRetry&&!nativeReady,'VI_LAUNCH_DESKTOP_EXIT')
        const current=()=>gone&&!alive(child.pid)&&!fs.lstatSync(path.join(root,'seen-instance.lock'),{throwIfNoEntry:false})&&
          host.exitCode===null&&host.signalCode===null&&alive(host.pid)&&lease.current()&&
          sup.state().phase==='LEASED'&&sup.state().generation===previous+1
        const action=await recoverWindow({draft,attempt,recover,baseline,page,current,spawnNext:next=>{draft=next;child=launch()}})
        if(action!=='retry'){
          return await close({firstUseRecovery:action,firstUseCancelled:action==='cancelled'})
        }
      }
    }catch(e){if(gate)await gate.close().catch(()=>{});await abortOwned();throw e}},
    async close(){try{return await close()}catch(e){await abortOwned();throw e}},abortOwned};
 }catch(e){await abortOwned();throw Error(/^VI_[A-Z_]{1,70}$/.test(e?.message)?e.message:'VI_LAUNCH_FAILED')}
}
