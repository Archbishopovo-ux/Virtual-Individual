/** Pinned DSH 0.4.1-alpha.1 logical migration storage adapter.
 * This module never spawns an agent nor admits a destination authority.
 */
import fs from 'node:fs';import path from 'node:path';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {verifyPortableSource} from './portable-source.mjs';
import {benchArchive} from './portable-workbench.mjs';
const need=(v,e)=>{if(!v)throw Error(e)},hash=b=>createHash('sha256').update(b).digest('hex');
const carrierPins=new Set(['4e8c9f5c84fd1ac02e6a39dd25eeb96ca54ae856b51ac31169bdf4299802861a','ed6a703535f211f737284429612369ffb23a05cf0632af59b96097efc208ecf8']);
const pins={
 '@deepseek-ai/cordis':'edf8ad2dd84b543b8482d07e6a9a57d72bc7970e32601dff33ddaa6401ba9ede',
 '@deepseek-ai/dsh-session-persistence-jsonl':'908596d718d89051d6a4d487a34fa47139f908e4077ee4938a3058a88c68ceb3',
 '@deepseek-ai/dsh-attachment-local':'4c5391173deb95d8af1137711374b4a2fa8db6d151cc7cc88d07deba39ec85b6',
 '@deepseek-ai/dsh-session':'4fd9e351238c1493a1adbdb7f714f8094a333c8e8e57464f271e3a75b7acd0f8',
 '@deepseek-ai/dsh-session-store':'2b8945fa340e3b22fe29b2c28d9786affc3d1a2cfef283b4affa6ca627f2e2c6'
};
const phys=(f,dir=false)=>{const st=fs.lstatSync(f);need(path.isAbsolute(f)&&fs.realpathSync.native(f)===f&&!st.isSymbolicLink()&&(dir?st.isDirectory():st.isFile()&&st.nlink===1),'VI_PORTABLE_DSH_PHYSICAL');return f};
const inside=(a,b)=>{const r=path.relative(a,b);return r!==''&&!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep)};
const SAFE_HISTORY=new Set(['permission/preset','sandbox/mode','approval/policy','model/selection','agent-preset/selected','agent/inbox/spliced','turn/start','turn/end','step/start','step/end','system/message','user/message','assistant/message','request/header','request/context','session/title','tool/call','tool/result','tool/ptc-dispatch-start','tool/ptc-dispatch','subagent/catalog','subagent/descriptor','plugin:vi-continuity/session-enrollment','compaction/start','compaction/summary','compaction/end','compaction/prune','session/end-seed','image/offload','llm/retry','llm/retry-started','job/registered','job/settled']);
function checkNoOldAuthority(header,events,ownerSession,ledger){
 const child=header.id!==ownerSession,inbox=new Map(),jobs=new Map(),settled=new Set(),tasks=new Map((ledger?.tasks??[]).filter(t=>t.job_id).map(t=>[t.job_id,t]));
 for(const e of events){
  need(SAFE_HISTORY.has(e.type),'VI_PORTABLE_DSH_UNCLASSIFIED_EVENT');
  if(e.type==='session/end-seed')need(e.data&&typeof e.data==='object'&&!Array.isArray(e.data)&&Object.keys(e.data).length===0,'VI_PORTABLE_DSH_END_SEED_SHAPE');
  if(e.type==='permission/preset')need(e.data?.preset==='workspace-write','VI_PORTABLE_DSH_OLD_PERMISSION');
  if(e.type==='sandbox/mode')need(e.data?.mode==='workspace-write','VI_PORTABLE_DSH_OLD_SANDBOX');
  if(e.type==='approval/policy')need(e.data?.policy==='ask'||(child&&e.data?.policy==='never'&&e.data?.source==='delegation'),'VI_PORTABLE_DSH_OLD_APPROVAL');
  if(e.type==='agent-preset/selected')need(child?['vi-memory-worker','vi-media-worker',...(ledger?['vi-workbench-worker']:[])].includes(e.data?.agentPreset):e.data?.agentPreset==='vi-active','VI_PORTABLE_DSH_OLD_PRESET');
  if(e.type==='job/registered'||e.type==='job/settled'){const d=e.data??{},t=tasks.get(d.jobId),fields=e.type==='job/registered'?'jobId,owner,kind,label,startedAt':'jobId,owner,kind,label,startedAt,finishedAt,status,cause,producerReported';need(Object.keys(d).sort().join(',')===fields.split(',').sort().join(',')&&!child&&ledger&&t&&d.owner===ownerSession&&d.kind==='vi-bench'&&d.label==='VI delegated work'&&Number.isSafeInteger(d.startedAt),'VI_PORTABLE_DSH_FOREIGN_JOB');if(e.type==='job/registered'){need(!jobs.has(d.jobId),'VI_PORTABLE_DSH_JOB_DUPLICATE');jobs.set(d.jobId,d)}else{const old=jobs.get(d.jobId);need(old&&!settled.has(d.jobId)&&old.startedAt===d.startedAt&&Number.isSafeInteger(d.finishedAt)&&d.finishedAt>=d.startedAt&&d.status===(t.state==='cancelled'?'killed':t.state)&&d.producerReported===true&&d.cause==='producer','VI_PORTABLE_DSH_JOB_NOT_TERMINAL');settled.add(d.jobId)}}
  if(e.type==='agent/inbox/spliced'){
   const {target,start,removedCount=0,inserted=[]}=e.data??{},n=inbox.get(target)??0;
   need(typeof target==='string'&&target.length<64&&Number.isSafeInteger(start)&&start>=0&&start<=n&&Number.isSafeInteger(removedCount)&&removedCount>=0&&start+removedCount<=n&&Array.isArray(inserted),'VI_PORTABLE_DSH_INBOX');
   inbox.set(target,n-removedCount+inserted.length);
  }
 }
 need([...inbox.values()].every(n=>n===0),'VI_PORTABLE_DSH_PENDING_INBOX');need(jobs.size===settled.size,'VI_PORTABLE_DSH_PENDING_JOB');
}
function allowedStagePath(rel,dir){
 const literalDirs=new Set(['historical-identity','workbench','memory','memory/sidecar','memory/recovery','media','workspace','host-home','host-home/sessions','host-home/attachments','host-home/attachments/v1','host-home/attachments/v1/objects','host-home/attachments/v1/tmp']);
 if(dir&&literalDirs.has(rel))return true;
 if(!dir&&rel===benchArchive)return true;
 if(!dir&&/^historical-identity\/(?:individual\.json|creation\.complete|principal\.json|identity-sessions\.json|SOUL\.md|VOICE\.md|HOME\.md)$/.test(rel))return true;
 if(!dir&&/^(?:memory\/sidecar\/(?:meta\.json|ledger\.jsonl|sirius-continuity-records-v1\.sqlite)|memory\/recovery\/reentry-ledger\.jsonl|media\/(?:catalog\.json|[A-Za-z0-9][A-Za-z0-9_-]{0,62}\.png))$/.test(rel))return true;
 if(dir&&/^host-home\/attachments\/v1\/objects\/[a-f0-9]{2}$/.test(rel))return true;
 if(!dir&&/^host-home\/attachments\/v1\/objects\/([a-f0-9]{2})\/\1[a-f0-9]{62}$/.test(rel))return true;
 const parts=rel.split('/');
 if(parts[0]==='host-home'&&parts[1]==='sessions'&&/^--[^/\\]{1,512}--$/.test(parts[2]??'')){
  if(parts.length===3)return dir;
  if(!/^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(parts[3]??''))return false;
  if(parts.length===4)return dir;
  return !dir&&parts.length===5&&parts[4]==='session.v4.jsonl.zstd';
 }
 return false;
}
export function captureStageInventory(root){
 phys(root,true);let total=0;const result=[],walk=(dir,prefix)=>{for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
  const rel=prefix?prefix+'/'+ent.name:ent.name,abs=path.join(dir,ent.name);
  if(!prefix&&['migration-stage-receipt.json','migration-activation.lock'].includes(ent.name))continue;
  need(!ent.isSymbolicLink()&&result.length<2000&&allowedStagePath(rel,ent.isDirectory()),'VI_STAGE_UNTRUSTED_FILE');
  if(ent.isDirectory()){phys(abs,true);result.push({path:rel,kind:'dir'});walk(abs,rel)}
  else{phys(abs);const size=fs.statSync(abs).size;total+=size;need(size<=256*1024*1024&&total<=384*1024*1024,'VI_STAGE_SIZE');result.push({path:rel,kind:'file',size,sha256:hash(fs.readFileSync(abs))})}
 }};walk(root,'');return result.sort((a,b)=>a.path.localeCompare(b.path,'en'));
}
export function verifyStageInventory(root,expected){
 need(Array.isArray(expected)&&expected.length>0,'VI_STAGE_INVENTORY_REQUIRED');
 need(JSON.stringify(captureStageInventory(root))===JSON.stringify(expected),'VI_STAGE_INVENTORY_CHANGED');return true;
}
export async function openPortableDsh({sdkPackageJson}){
 phys(sdkPackageJson);need(carrierPins.has(hash(fs.readFileSync(sdkPackageJson))),'VI_PORTABLE_DSH_CARRIER');
 const req=createRequire(sdkPackageJson),root=path.dirname(sdkPackageJson);
 const load=async n=>{const p=phys(fs.realpathSync.native(req.resolve(n)));need(inside(root,p)&&hash(fs.readFileSync(p))===pins[n],'VI_PORTABLE_DSH_SDK_PIN');return import(pathToFileURL(p).href)};
 const [{Context},{JsonlSessionPersistence},{commitPreparedImageFile,readImageFile},{interruptedTurnClosers},{validateSessionLog}]=await Promise.all(Object.keys(pins).map(load));
 const openStore=(root,compression='none')=>new JsonlSessionPersistence(new Context(),{root,compression});
 const read=async (backend,id)=>{const h=await backend.open(id,'read');try{const {events}=await h.read();const snapshot={header:structuredClone(h.header),events:structuredClone(events)};validateSessionLog(snapshot.header,snapshot.events);need(interruptedTurnClosers(snapshot.events).length===0,'VI_PORTABLE_DSH_INTERRUPTED');return snapshot}finally{await h.close()}};
 return Object.freeze({
  async readOwnerSession({root,sessionId,compression='zstd'}){
   need(['zstd','none'].includes(compression),'VI_PORTABLE_DSH_COMPRESSION');const backend=openStore(path.join(root,'host-home','sessions'),compression);
   const parent=await read(backend,sessionId),children=[];
   for(const x of await backend.list())if(x.header.parentSession===sessionId)children.push(await read(backend,x.header.id));
   return {...parent,children};
  },
  // Storage pre-admission only: preserve the exact historical prefix but append
  // explicit destination policy facts. No current-session action is replayed.
  async resetForAdmission({root,packageRoot,expectedManifestSha256,subjectId,ownerSession,model}){
   const verified=verifyPortableSource({packageRoot,expectedManifestSha256,subjectId,ownerSession});
   need(model&&typeof model.provider==='string'&&typeof model.model==='string'&&['off','low','medium','high'].includes(model.reasoningEffort),'VI_PORTABLE_DSH_NEW_MODEL');
   const manifest=verified.manifest;
   const readPackage=f=>JSON.parse(verified.readVerifiedFile(f));
   const ledger=manifest.files.some(f=>f.path===benchArchive)?readPackage(benchArchive):null;
   const expected=[readPackage('history/owner-session.json'),...manifest.childSessionIds.map(id=>readPackage('history/children/'+id+'.json'))];
   const store=openStore(path.join(root,'host-home','sessions'),'zstd');
   need((await store.list()).length===expected.length,'VI_PORTABLE_DSH_SESSION_SET');const checks=[];
   for(const history of expected){
    const {header,events}=await read(store,history.header.id);
    assert.deepEqual(header,{...history.header,cwd:path.join(root,'workspace')});assert.deepEqual(events,history.events);
    // V1 migration does not approve old durable grants, scheduled jobs, or unresolved side effects.
    checkNoOldAuthority(header,events,ownerSession,ledger);
    need(interruptedTurnClosers(events).length===0,'VI_PORTABLE_DSH_INTERRUPTED');
    checks.push({header,events});
   }
   const evidence=[],sealed=[];
   for(const {header,events} of checks){
    const n=events.length,now=Math.max(Date.now(),events.at(-1)?.time??0);
    const reset=[
     {type:'permission/preset',data:{preset:'workspace-write'}},
     {type:'sandbox/mode',data:{mode:'workspace-write'}},
     {type:'approval/policy',data:{policy:'ask'}},
     ...(header.id===ownerSession?[{type:'model/selection',data:{provider:model.provider,model:model.model,reasoningEffort:model.reasoningEffort}}]:[])
    ].map((x,i)=>({...x,seq:n+i,time:now+i}));
    validateSessionLog(header,[...events,...reset]);
    const writer=await store.open(header.id,'write');try{await writer.append(reset);await writer.flush()}finally{await writer.close()}
    const after=await read(store,header.id);assert.deepEqual(after.events.slice(0,n),events);assert.deepEqual(after.events.slice(n),reset);
    evidence.push({id:header.id,oldCount:n,newCount:after.events.length,oldHash:hash(JSON.stringify(events)),newHash:hash(JSON.stringify(after.events))});sealed.push({header,events:[...events,...reset]});
   }
   need((await store.list()).length===expected.length,'VI_PORTABLE_DSH_SESSION_SET');const inventory=captureStageInventory(root);for(const e of sealed){const actual=await read(store,e.header.id);assert.deepEqual(actual.header,e.header);assert.deepEqual(actual.events,e.events)}verifyStageInventory(root,inventory);return {evidence,inventory};
  },
  async stageVerified({packageRoot,expectedManifestSha256,subjectId,ownerSession,destinationParent}){
   const result=verifyPortableSource({packageRoot,expectedManifestSha256,subjectId,ownerSession});phys(destinationParent,true);
   need(!inside(packageRoot,destinationParent)&&destinationParent!==packageRoot,'VI_PORTABLE_DSH_DESTINATION');
   const manifest=result.manifest;
   // A detached staging parent prevents a half-written root from appearing as a valid individual.
   const stage=fs.realpathSync.native(fs.mkdtempSync(path.join(destinationParent,'vi-portable-stage-'))),dest=path.join(stage,subjectId);
   fs.mkdirSync(dest,{mode:0o700});fs.mkdirSync(path.join(dest,'workspace'),{mode:0o700});
   const get=relative=>result.readVerifiedFile(relative);
   const write=(relative,data)=>{const file=path.join(dest,...relative.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
   // Explicitly quarantine owner identity. No creation.complete or principal in the active root.
   for(const f of manifest.files){if(!f.path.startsWith('history/'))write(f.path.startsWith('memory/')||f.path.startsWith('media/')||f.path===benchArchive?f.path:'historical-identity/'+f.path,get(f.path))}
   const histories=[JSON.parse(get('history/owner-session.json')),...manifest.childSessionIds.map(id=>JSON.parse(get('history/children/'+id+'.json')))];
   const store=openStore(path.join(dest,'host-home','sessions'),'zstd'),refs=new Map();
   const findRefs=events=>{const stack=[events];while(stack.length){const v=stack.pop();if(!v||typeof v!=='object')continue;if(typeof v.attachmentId==='string'&&typeof v.mediaType==='string'&&Number.isSafeInteger(v.width)&&Number.isSafeInteger(v.height)&&Number.isSafeInteger(v.bytes)){const old=refs.get(v.attachmentId);if(old)need(['mediaType','width','height','bytes'].every(k=>old[k]===v[k]),'VI_PORTABLE_DSH_ATTACHMENT_CONFLICT');else refs.set(v.attachmentId,v)}for(const x of Object.values(v))if(x&&typeof x==='object')stack.push(x)}};
   const evidence=[];
   for(const h of histories){
    validateSessionLog(h.header,h.events);need(interruptedTurnClosers(h.events).length===0,'VI_PORTABLE_DSH_INTERRUPTED');
    findRefs(h.events);
    const header={...h.header,cwd:path.join(dest,'workspace')};validateSessionLog(header,h.events);
    const writer=await store.create(header);try{await writer.append(h.events);await writer.flush()}finally{await writer.close()}
    const restored=await read(store,header.id);assert.deepEqual(restored.header,header);assert.deepEqual(restored.events,h.events);
    evidence.push({id:header.id,eventCount:h.events.length,eventsSha256:hash(JSON.stringify(h.events))});
   }
   const attachmentRoot=path.join(dest,'host-home','attachments','v1');fs.mkdirSync(attachmentRoot,{recursive:true,mode:0o700});
   for(const digest of manifest.attachmentIds){
    const ref=refs.get('sha256:'+digest);need(ref,'VI_PORTABLE_DSH_ATTACHMENT_REF');const data=get('history/attachments/'+digest);need(hash(data)===digest&&data.length===ref.bytes,'VI_PORTABLE_DSH_ATTACHMENT_HASH');
    await commitPreparedImageFile(attachmentRoot,{data,ref});const restored=await readImageFile(attachmentRoot,ref);need(hash(restored.data)===digest,'VI_PORTABLE_DSH_ATTACHMENT_RESTORE');
   }
   need((await store.list()).length===histories.length,'VI_PORTABLE_DSH_SESSION_SET');
   verifyPortableSource({packageRoot,expectedManifestSha256,subjectId,ownerSession});
   const receipt={schema:'vi-portable-destination-stage/1',state:'NOT_LAUNCHABLE',subjectId,ownerSession,sourceGeneration:result.generation,sourceManifestSha256:expectedManifestSha256,sessions:evidence,attachmentCount:manifest.attachmentIds.length,permissionHistoryQuarantined:true,sourceCredentialsCopied:false,controllerCreated:false,inventory:captureStageInventory(dest)};
   const receiptBytes=Buffer.from(JSON.stringify(receipt));write('migration-stage-receipt.json',receiptBytes);
   return {stage,dest,receipt,receiptSha256:hash(receiptBytes)};
  }
 });
}
