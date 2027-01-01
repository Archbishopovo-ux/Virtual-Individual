/** Physical authority re-created for an explicitly transferred portable individual.
 * This is a new origin, never a copy or a modification of the source genesis pin.
 */
import fs from 'node:fs';import path from 'node:path';import {createHash,randomBytes} from 'node:crypto';import {DatabaseSync} from 'node:sqlite';
import {readFreshOwner} from './fresh-memory-genesis.mjs';
import {benchArchive,readTerminalLedger,rebuildTerminalLedger} from './portable-workbench.mjs';
import {verifyPortableSource} from './portable-source.mjs';
import {openPortableDsh,verifyStageInventory} from './portable-dsh-store.mjs';
import {buildFreshMemoryLaunchConfig} from '../../../packages/vi-continuity/src/fresh-memory-contract.mjs';
const need=(x,e)=>{if(!x)throw Error(e)},hash=b=>createHash('sha256').update(b).digest('hex'),sha=f=>hash(fs.readFileSync(f)),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fileSet=['meta.json','ledger.jsonl','sirius-continuity-records-v1.sqlite'];
const physical=(f,dir=false)=>{const s=fs.lstatSync(f,{bigint:true});need(fs.realpathSync.native(f)===f&&!s.isSymbolicLink()&&s.ino>0n&&(dir?s.isDirectory():s.isFile()&&s.nlink===1n),'VI_IMPORTED_PHYSICAL');return [String(s.dev),String(s.ino)]};
const write=(f,b)=>{const fd=fs.openSync(f,'wx',0o600);try{fs.writeFileSync(fd,b);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
const lock=f=>{const fd=fs.openSync(f,'wx',0o600),v=randomBytes(32).toString('hex');fs.writeFileSync(fd,v);fs.fsyncSync(fd);const id=physical(f);return ()=>{fs.closeSync(fd);need(same(physical(f),id)&&fs.readFileSync(f,'utf8')===v,'VI_IMPORTED_LOCK_CHANGED');fs.unlinkSync(f)}};
const exists=f=>!!fs.lstatSync(f,{throwIfNoEntry:false});
const names=['individual.json','creation.complete','principal.json','identity-sessions.json','SOUL.md','VOICE.md','HOME.md'];
const originFile=root=>path.join(root,'memory','controller','genesis-receipt.json');
function readPhysicalImage(root){
 const side=path.join(root,'memory','sidecar'),rec=path.join(root,'memory','recovery'),j=path.join(rec,'reentry-ledger.jsonl');physical(path.join(root,'memory'),true);
 need(same(fs.readdirSync(side).sort(),[...fileSet].sort())&&same(fs.readdirSync(rec),['reentry-ledger.jsonl']),'VI_IMPORTED_MEMORY_FILE_SET');
 return {image:JSON.stringify([physical(side,true),...fileSet.map(n=>{const f=path.join(side,n);return[n,physical(f),sha(f)]})]),recoveryIdentity:JSON.stringify([physical(rec,true),physical(j)]),recoverySha256:sha(j)};
}
export function verifyImportedMemoryOrigin({root,subjectId,receiptSha256}){
 const file=originFile(root);physical(file);const bytes=fs.readFileSync(file);need(hash(bytes)===receiptSha256,'VI_IMPORTED_RECEIPT_PIN');
 const r=JSON.parse(bytes),o=readFreshOwner({root,subjectId});
 need(r.schema==='vi-portable-memory-origin/1'&&r.subjectId===subjectId&&r.ownerSession===o.ownerSession&&same(r.rootId,o.rootId)&&same(r.ownerPins,o.ownerPins)&&Number.isSafeInteger(r.sourceGeneration)&&r.sourceGeneration>0&&/^[a-f0-9]{64}$/.test(r.manifestSha256)&&/^[a-f0-9]{64}$/.test(r.transferId),'VI_IMPORTED_RECEIPT_BINDING');
 const marker=path.join(root,'migration-activated.json');physical(marker);const m=JSON.parse(fs.readFileSync(marker,'utf8'));
 need(m.schema==='vi-portable-activation/1'&&m.transferId===r.transferId&&m.manifestSha256===r.manifestSha256&&m.receiptSha256===receiptSha256&&m.subjectId===subjectId&&m.ownerSession===o.ownerSession&&same(m.rootId,o.rootId),'VI_IMPORTED_ACTIVATION_BINDING');
 return r;
}
/** Activate only a verified local staged transfer. Source remains retired once
 * authority is published. Partial failure stays quarantined; no auto-unfreeze.
 * V1 intentionally supports one physical host, no active task ledger or generic files.
 */
export async function admitPortableDestination({sourceRoot,destRoot,packageRoot,expectedManifestSha256,subjectId,ownerSession,transferId,confirm,sdkPackageJson,memoryWorker,model}){
 need(confirm==='activate-verified-individual'&&/^[a-f0-9]{64}$/.test(transferId??''),'VI_IMPORTED_CONFIRMATION');
 const verified=verifyPortableSource({packageRoot,expectedManifestSha256,subjectId,ownerSession});
 physical(sourceRoot,true);physical(destRoot,true);need(sourceRoot!==destRoot&&path.basename(destRoot)===subjectId,'VI_IMPORTED_DESTINATION');
 const releaseSource=lock(path.join(sourceRoot,'migration-transfer.lock')),sourceFence=path.join(sourceRoot,'launcher.lock');
 try{
  const retiredFile=path.join(sourceRoot,'migration-retired.json');physical(retiredFile);const retired=JSON.parse(fs.readFileSync(retiredFile,'utf8'));
  const src=readFreshOwner({root:sourceRoot,subjectId});
  need(retired.schema==='vi-source-retired/1'&&retired.transferId===transferId&&retired.subjectId===subjectId&&retired.ownerSession===ownerSession&&retired.manifestSha256===expectedManifestSha256&&same(retired.sourceRootId,src.rootId)&&retired.destinationRoot===destRoot&&same(retired.destinationRootId,physical(destRoot,true)),'VI_IMPORTED_RETIRED_BINDING');
  need(same(physical(sourceFence),retired.sourceLauncherLockId)&&sha(sourceFence)===retired.sourceLauncherLockSha256,'VI_IMPORTED_SOURCE_FENCE');const releaseDest=lock(path.join(destRoot,'migration-activation.lock'));
  try{
   need(!['creation.complete','principal.json','launch.json','memory/controller','launcher.lock','migration-activated.json'].some(f=>exists(path.join(destRoot,f))),'VI_IMPORTED_DESTINATION_ALREADY_ACTIVE');
   const stageFile=path.join(destRoot,'migration-stage-receipt.json');physical(stageFile);const stageBytes=fs.readFileSync(stageFile);need(hash(stageBytes)===retired.destinationStageSha256,'VI_IMPORTED_STAGE_PIN');
   const stage=JSON.parse(stageBytes);need(stage.state==='NOT_LAUNCHABLE'&&stage.sourceManifestSha256===expectedManifestSha256&&stage.ownerSession===ownerSession&&stage.subjectId===subjectId&&stage.sourceGeneration===retired.sourceGeneration,'VI_IMPORTED_STAGE_BINDING');
   const manifest=verified.manifest;verifyStageInventory(destRoot,stage.inventory);
   need(manifest.sourceGeneration===retired.sourceGeneration,'VI_IMPORTED_GENERATION');
   // Match every staged owner/memory/media byte to the independently pinned archive.
   for(const f of manifest.files.filter(f=>!f.path.startsWith('history/'))){
    const relative=f.path.startsWith('memory/')||f.path.startsWith('media/')||f.path===benchArchive?f.path:'historical-identity/'+f.path;
    const target=path.join(destRoot,...relative.split('/'));physical(target);need(sha(target)===f.sha256,'VI_IMPORTED_STAGE_CHANGED');
   }
   const benchBinding={owner:hash(verified.readVerifiedFile('principal.json')),session:ownerSession,generation:manifest.sourceGeneration};const ledger=manifest.files.some(f=>f.path===benchArchive)?JSON.parse(verified.readVerifiedFile(benchArchive)):null;need(same(readTerminalLedger(sourceRoot,benchBinding),ledger),'VI_IMPORTED_WORKBENCH_CHANGED');
   const dsh=await openPortableDsh({sdkPackageJson});const reset=await dsh.resetForAdmission({root:destRoot,packageRoot,expectedManifestSha256,subjectId,ownerSession,model});
   const nonSession=rows=>rows.filter(x=>x.path!=='host-home/sessions'&&!x.path.startsWith('host-home/sessions/'));need(same(nonSession(stage.inventory),nonSession(reset.inventory)),'VI_IMPORTED_NONSESSIONS_CHANGED');verifyStageInventory(destRoot,reset.inventory);const policy=reset.evidence;need(same(physical(sourceFence),retired.sourceLauncherLockId)&&sha(sourceFence)===retired.sourceLauncherLockSha256&&sha(retiredFile)===hash(JSON.stringify(retired)),'VI_IMPORTED_SOURCE_CHANGED');
   // Owner files are now installed while both launchers are excluded. New controller
   // is written only from the physically verified destination image, not old SQLite.
   need(same(readTerminalLedger(sourceRoot,benchBinding),ledger),'VI_IMPORTED_WORKBENCH_CHANGED');if(ledger)rebuildTerminalLedger(destRoot,ledger,benchBinding);
   for(const n of names)write(path.join(destRoot,n),verified.readVerifiedFile(n));
   const o=readFreshOwner({root:destRoot,subjectId}),controller=path.join(destRoot,'memory','controller');fs.mkdirSync(controller,{mode:0o700});
   const r={schema:'vi-portable-memory-origin/1',subjectId,ownerSession,rootId:o.rootId,ownerPins:o.ownerPins,sourceGeneration:retired.sourceGeneration,manifestSha256:expectedManifestSha256,transferId,destinationStageSha256:retired.destinationStageSha256};
   const raw=JSON.stringify(r),receiptSha256=hash(raw);write(originFile(destRoot),raw);
   const {binding}=buildFreshMemoryLaunchConfig({root:destRoot,subjectId,ownerSession,sdkPackageJson,memoryWorker,receiptSha256,qualifiedBy:'vi-portable-import'});
   const prior={binding,epoch:1,generation:r.sourceGeneration,clean:true,exited:true,origin:'VI-portable-import',receiptSha256,...readPhysicalImage(destRoot)};
   const db=new DatabaseSync(path.join(controller,'joint.sqlite'));try{db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE joint (id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, generation INTEGER NOT NULL, binding TEXT NOT NULL, epoch INTEGER NOT NULL, prior TEXT);');db.prepare('INSERT INTO joint VALUES(1,?,?,?,?,?)').run('READY',r.sourceGeneration,binding,1,JSON.stringify(prior));need(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','VI_IMPORTED_CONTROLLER_INTEGRITY')}finally{db.close()}
   const activation={schema:'vi-portable-activation/1',subjectId,ownerSession,rootId:o.rootId,sourceGeneration:r.sourceGeneration,manifestSha256:expectedManifestSha256,transferId,receiptSha256,policy};write(path.join(destRoot,'migration-activated.json'),JSON.stringify(activation));
   verifyImportedMemoryOrigin({root:destRoot,subjectId,receiptSha256});return activation;
  }finally{releaseDest()}
 }finally{releaseSource()}
}
