// Normal-owner memory successor. It is separate from base-memory-owner.mjs (whose
// synthetic hard deny is intentionally unchanged), and never invokes a stage owner.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {validateFreshMemoryConfig,PRODUCTION_OWNER_ID} from './fresh-memory-contract.mjs';
import {acceptProductionMemoryLease} from './production-memory-lease-client.mjs';
import {createFreshSessionAuthority} from './fresh-session-authority.mjs';
import {openSubjectSidecar} from '../../vi-living-subject/src/subject-sidecar.mjs';
import {resolveHostSourceRef} from '../../vi-living-subject/src/host-source-ref.mjs';
import {verifyHostActionSource} from '../../vi-living-subject/src/host-action-verifier.mjs';
import {mountAutoContinuityOwner} from './auto-owner.mjs';
import {createCognitionGrantCheck,publishCognitionPort} from './cognition-channel.mjs';
import {createHybridContinuityMount} from './cognition-hybrid.mjs';
import {mountContinuity} from './host-plugin.mjs';
import {createContinuityMemoryPort} from './memory-port.mjs';
import {openContinuityRecordStore} from './continuity-record-store.mjs';
import {installM6ExposureGuard} from './m6-tool-exposure-guard.mjs';
import {openJournal,makeRecovery} from './checkpoint-owner.mjs';
export const name=PRODUCTION_OWNER_ID;
export const inject=['tools','agents','subagents','sessions','sessionQuery','sessionProjections','systemPrompt','agentPresets'];
const need=(v,e)=>{if(!v)throw Error(e)};
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const files=['meta.json','ledger.jsonl','sirius-continuity-records-v1.sqlite'];
const inside=(a,b)=>{const r=path.relative(a,b);return r!==''&&!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep)};
const separate=(a,b)=>a!==b&&!inside(a,b)&&!inside(b,a);
function identity(p,dir=false){
 const s=fs.lstatSync(p,{bigint:true});need(!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.ino>0n&&(dir?s.isDirectory():s.isFile()&&s.nlink===1n),'PROD_MEMORY_PHYSICAL');return [String(s.dev),String(s.ino)];
}
function sideImage(dir,locked){const expected=(locked?[...files,'writer.lock']:[...files]).sort();need(JSON.stringify(fs.readdirSync(dir).sort())===JSON.stringify(expected),'PROD_MEMORY_FILE_SET');return JSON.stringify([identity(dir,true),...files.map(n=>{const p=path.join(dir,n);return[n,identity(p),sha(p)]})]);}
function journalImage(dir){const f=path.join(dir,'reentry-ledger.jsonl');need(JSON.stringify(fs.readdirSync(dir))===JSON.stringify(['reentry-ledger.jsonl']),'PROD_MEMORY_RECOVERY_FILES');return {id:JSON.stringify([identity(dir,true),identity(f)]),digest:sha(f)};}
function lockId(dir){const f=path.join(dir,'writer.lock');return JSON.stringify([identity(f),sha(f)]);}
async function loadSDK(file,ctx){
 identity(file);const sdkHash=sha(file);
 const cliPins={
  'ab8e5ab4339bd8c05fefd1363f553ca0478381115a7579c86f31302475c7c37a':'fdcd0d4f848f3e881926104cfafecf4a818fdff482eb9a8ac1bcbfaef5d5c5e8',
  'ed6a703535f211f737284429612369ffb23a05cf0632af59b96097efc208ecf8':'09acc8f5d50bf8a0a19dbb5789bd3451c377945d920d40d4b16a7502d5cbd305',
  '4e8c9f5c84fd1ac02e6a39dd25eeb96ca54ae856b51ac31169bdf4299802861a':'09acc8f5d50bf8a0a19dbb5789bd3451c377945d920d40d4b16a7502d5cbd305'
 };need(Object.hasOwn(cliPins,sdkHash),'PROD_MEMORY_SDK_BASE');
 const root=path.dirname(file),r=createRequire(file); need(sha(path.join(root,'node_modules','@deepseek-ai','dsh','package.json'))===cliPins[sdkHash],'PROD_MEMORY_CLI_PIN');
 const load=async(n,h)=>{const f=fs.realpathSync(r.resolve(n));need(inside(root,f)&&sha(f)===h,'PROD_MEMORY_SDK_PIN');return import(pathToFileURL(f).href)};
 const [llm,store,ckp,ptc]=await Promise.all([load('@deepseek-ai/dsh-llm','b23434626938745477f239bec0910eacf9fc935853a08340fd0f5ba4014a9614'),load('@deepseek-ai/dsh-session-store','2b8945fa340e3b22fe29b2c28d9786affc3d1a2cfef283b4affa6ca627f2e2c6'),load('@deepseek-ai/dsh-compaction/checkpoint','564f97994e4306188854b3a8432b5909aff1963a6d32df13a004c638b4a2f8c4'),load('@deepseek-ai/dsh-tool-registry-ptc','a073cbf454814672acca052e0a209eed3a28cc59dda118354cf27201c4536776')]);
 need([llm.assembleAssistantStream,store.appendPluginRecord,ckp.isCompactCheckpointSource].every(f=>typeof f==='function'),'PROD_MEMORY_SDK_CONTRACT');
 return {decode:e=>llm.assembleAssistantStream(e.data.stream).blocks(),appendEnrollmentRecord:store.appendPluginRecord,checkpointPredicate:ckp.isCompactCheckpointSource,ptcRoot(agent){const root=ctx.tools.selectBaseRoot(agent);return root instanceof ptc.PtcToolRegistry?root:null;}};
}
export async function apply(ctx,raw={}){
 if(raw.enabled!==true)return;  // no pipe, filesystem, SDK, tool or writer
 const {config:c,binding}=validateFreshMemoryConfig(raw);
 const grant=createFreshSessionAuthority({ctx,principalPath:c.principalPath,ownerSession:c.ownerSession,rootPreset:c.rootPreset,trustedCwd:c.trustedCwd});
 const initial=grant.principal();
 if(initial.scope==='guest')return; // no sidecar, SDK or tools on a guest cold start
 need(initial.scope==='owner','PROD_MEMORY_OWNER_REQUIRED');
 const supervisor=acceptProductionMemoryLease();
 const stillOwner=()=>{const a=grant.principal();return a.scope==='owner'&&a.epoch===initial.epoch?a:null};
 const sdk=await loadSDK(c.sdkPackageJson,ctx);need(stillOwner(),'PROD_MEMORY_OWNER_CHANGED');
 let lease,plan,opened,records,journal,legacy,control,handle,guard,unpublish,held,ready=false,closed=false,closeError;
 const ownerRoot=path.dirname(c.principalPath);need(c.memoryRoot===path.join(ownerRoot,'memory')&&c.subjectId===path.basename(ownerRoot)&&c.rootPreset==='vi-active','FRESH_MEMORY_OWNER_ROOT');
 const root=c.memoryRoot,dir=path.join(root,'sidecar'),recoveryDir=path.join(root,'recovery');
 const cleanup=()=>{
  if(closed){if(closeError)throw closeError;return}closed=true;
  const step=fn=>{try{fn()}catch{closeError=Error('PROD_MEMORY_CLOSE_FAILED')}};
  step(()=>guard?.dispose());step(()=>unpublish?.());step(()=>handle?.dispose());step(()=>control?.dispose());step(()=>legacy?.dispose());step(()=>records?.close());
  if(opened?.ok)step(()=>{
   need(held===lockId(dir),'PROD_MEMORY_LOCK_CHANGED');let final=null;
   if(ready&&!closeError)final=sideImage(dir,true);
   need(opened.sidecar.close()?.ok===true,'PROD_MEMORY_RELEASE_FAILED');
   need(!fs.lstatSync(path.join(dir,'writer.lock'),{throwIfNoEntry:false}),'PROD_MEMORY_LOCK_REMAINS');
   if(final!==null){need(sideImage(dir,false)===final,'PROD_MEMORY_CLOSE_CHANGED');const digest=journal.seal(),actual=journalImage(recoveryDir);need(actual.id===lease.recoveryIdentity&&actual.digest===digest,'PROD_MEMORY_RECOVERY_CHANGED');need(lease.proposeClose(plan.generation,final,digest)===true,'PROD_MEMORY_CLOSE_PROPOSAL');}
  });
  if(lease&&(!ready||closeError))step(()=>lease.abort());if(closeError)throw closeError;
 };
 try{
  identity(root,true);identity(dir,true);identity(recoveryDir,true);need(separate(dir,recoveryDir),'PROD_MEMORY_OVERLAP');
  lease=supervisor.acquire(binding,initial.epoch);plan=lease.plan;
  const p=plan?.previous,j=journalImage(recoveryDir);
  need(plan?.binding===binding&&plan.mode==='reopen'&&Number.isSafeInteger(plan.generation)&&plan.generation>0&&p?.binding===binding&&p.generation===plan.generation-1&&p.clean===true&&p.exited===true&&
    (p.generation!==0||(c.qualifiedBy==='vi-fresh-genesis'&&p.origin==='VI-fresh-genesis'&&p.receiptSha256===c.receiptSha256))&&(p.origin!=='VI-portable-import'||(c.qualifiedBy==='vi-portable-import'&&p.receiptSha256===c.receiptSha256))&&lease.recoveryRoot===recoveryDir&&lease.recoveryGeneration===plan.generation&&lease.recoveryIdentity===p.recoveryIdentity&&lease.recoverySha256===p.recoverySha256&&j.id===p.recoveryIdentity&&j.digest===p.recoverySha256&&sideImage(dir,false)===p.image,'PROD_MEMORY_LEASE_BINDING');
  need(stillOwner(),'PROD_MEMORY_OWNER_CHANGED');
  opened=openSubjectSidecar({dir,subjectId:c.subjectId,create:false,lock:{mode:'refuse'}});need(opened?.ok,'PROD_MEMORY_SIDECAR');held=lockId(dir);need(sideImage(dir,true)===p.image,'PROD_MEMORY_IMAGE_CHANGED');
  records=openContinuityRecordStore({sidecarDir:dir,subjectId:c.subjectId,mode:'reopen'});need(sideImage(dir,true)===p.image,'PROD_MEMORY_RECORD_CHANGED');
  journal=openJournal({dir:recoveryDir,sidecarDir:dir,subjectId:c.subjectId,expected:lease.recoverySha256});
  need(stillOwner()&&lockId(dir)===held,'PROD_MEMORY_OWNER_CHANGED');
  handle=mountAutoContinuityOwner({ctx,policy:{qualifiedBy:'owner-policy',policyId:c.policyId,subjectId:c.subjectId,rootPreset:c.rootPreset,trustedCwd:c.trustedCwd,seedSessions:[c.ownerSession,...c.historySeedSessions]},sidecar:opened.sidecar,writer:opened.writer,appendRecord:records.append,readRecords:records.read,appendEnrollmentRecord:sdk.appendEnrollmentRecord,decodeAssistant:sdk.decode,
   onMetadata:row=>process.stderr.write(JSON.stringify({event:row.event,reason:row.reason??row.code??null,stage:row.stage??null,count:row.count??null}) +String.fromCharCode(10)),workerPreset:c.workerPreset,workerAgentOptions:c.workerAgentOptions,archiveEnabled:c.archiveEnabled,fishRecall:c.fishRecall,
   cognitionEnabled:true,cognitionMemory:true,cognitionAdoption:true,cognitionAuthority:grant.authority,cognitionExposureCheck:createCognitionGrantCheck(ctx,{subjectId:c.subjectId}),
   continuityMount:createHybridContinuityMount({legacyMount:mountContinuity}),memoryPortFactory:createContinuityMemoryPort,resolveSourceRef:resolveHostSourceRef,verifyActionSource:verifyHostActionSource,
   cognitionRecoveryFactory:args=>makeRecovery({...args,authority:()=>grant.authority(args.agent),epoch:grant.authority(args.agent).epoch,ledger:journal,checkpointPredicate:sdk.checkpointPredicate,documentAuthority:undefined}),
  });
  need(handle?.mounted&&handle?.cognition,'PROD_MEMORY_MOUNT');
  guard=installM6ExposureGuard({ctx,authority:grant.authority,policy:{trustedCwd:c.trustedCwd,rootPreset:c.rootPreset,seedSessions:[c.ownerSession]},getAgent:s=>ctx.agents.get(s),getSession:s=>ctx.sessions.get(s),presetOf:s=>ctx.sessionProjections.stateOf(s,'agentPreset'),legacyNames:[],resolvePtcRoot:sdk.ptcRoot,audit:row=>process.stderr.write(JSON.stringify({event:'FRESH_MEMORY_EXPOSURE',...row})+'\n')});
  unpublish=publishCognitionPort(ctx,{subjectId:c.subjectId,port:handle.cognition});
  ctx.effect(()=>cleanup,'vi-fresh-memory-owner.cleanup');ready=true;
 }catch(e){const reason=/^[A-Z_]+$/.test(e?.message??'')?e.message:'PROD_MEMORY_OWNER_FAILED';try{process.stderr.write(JSON.stringify({event:'PRODUCTION_MEMORY_ACTIVATION_REFUSED',reason})+'\n')}catch{};try{cleanup()}catch{};throw e;}
 // Cordis async apply must resolve to void, not a status object.
}
