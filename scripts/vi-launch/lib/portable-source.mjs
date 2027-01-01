/** Portable source snapshot. Deliberately not a destination admission API.
 * The caller must be the authorized local owner/operator. No network, provider,
 * original credential, controller, lease, or active runtime state is exported.
 * A manifest digest is the independently supplied expected import pin, not a signature.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readTerminalLedger,validateTerminalLedger,benchArchive} from './portable-workbench.mjs';
import {readFreshOwner} from './fresh-memory-genesis.mjs';
const need=(v,e)=>{if(!v)throw Error(e)};
const hash=b=>createHash('sha256').update(b).digest('hex');
const sha=p=>hash(fs.readFileSync(p));
const identity=(p,dir=false)=>{
 const s=fs.lstatSync(p,{bigint:true});need(fs.realpathSync.native(p)===p&&!s.isSymbolicLink()&&s.ino>0n&&(dir?s.isDirectory():s.isFile()&&s.nlink===1n),'VI_EXPORT_PHYSICAL');
 return [String(s.dev),String(s.ino)];
};
const safeRead=(p,max=64*1024*1024)=>{identity(p);const s=fs.statSync(p);need(s.size<=max,'VI_EXPORT_SIZE');const b=fs.readFileSync(p);need(b.length===s.size,'VI_EXPORT_CHANGED');return b};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const within=(a,b)=>{const r=path.relative(a,b);return r===''||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep))};
const sideNames=['meta.json','ledger.jsonl','sirius-continuity-records-v1.sqlite'];
const baseNames=['individual.json','creation.complete','principal.json','identity-sessions.json','SOUL.md','VOICE.md','HOME.md'];
const childIdPattern=/^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function childIds(events){
 const ids=[...new Set(events.filter(e=>e.type==='subagent/catalog').map(e=>e.data?.childId))].sort();
 need(ids.length<=64&&ids.every(id=>childIdPattern.test(id)),'VI_EXPORT_CHILD_GRAPH');
 return ids;
}
function childSessionOk(child,parentId,cwd,id){
 return child?.header?.id===id&&child.header.parentSession===parentId&&child.header.origin==='subagent'&&child.header.cwd===cwd&&child.header.isSeeded===false&&child.header.delegationDepth===1&&Array.isArray(child.events)&&childIds(child.events).length===0;
}
function attachmentIds(events){
 const ids=new Set(),queue=[events];let count=0;
 while(queue.length){const v=queue.pop();if(!v||typeof v!=='object')continue;
  need(++count<=1000000,'VI_EXPORT_SESSION_GRAPH_SIZE');
  for(const [k,x] of Object.entries(v)){
   if(k==='attachmentId'){need(/^sha256:[a-f0-9]{64}$/.test(x),'VI_EXPORT_ATTACHMENT_ID');ids.add(x.slice(7));need(ids.size<=256,'VI_EXPORT_ATTACHMENTS_LIMIT')}
   else if(x&&typeof x==='object')queue.push(x);
  }
 }
 return [...ids].sort();
}
function readImages(root,ids){
 if(!ids.length)return [];
 const base=path.join(root,'host-home','attachments','v1','objects');identity(base,true);
 return ids.map(digest=>{const d=path.join(base,digest.slice(0,2));identity(d,true);const bytes=safeRead(path.join(d,digest));need(hash(bytes)===digest,'VI_EXPORT_ATTACHMENT_HASH');return {relative:'history/attachments/'+digest,bytes,sha256:digest}});
}
const readSnapshot=(root,subjectId)=>{
 const owner=readFreshOwner({root,subjectId}),memory=path.join(root,'memory'),side=path.join(memory,'sidecar'),recovery=path.join(memory,'recovery'),control=path.join(memory,'controller');
 for(const d of [memory,side,recovery,control])identity(d,true);
 need(same(fs.readdirSync(side).sort(),[...sideNames].sort())&&same(fs.readdirSync(recovery),['reentry-ledger.jsonl'])&&same(fs.readdirSync(control).sort(),['genesis-receipt.json','joint.sqlite']),'VI_EXPORT_UNCLEAN_FILES');
 const receipt=JSON.parse(safeRead(path.join(control,'genesis-receipt.json'),1048576));
 need(['vi-fresh-memory-genesis/1','vi-portable-memory-origin/1'].includes(receipt.schema)&&owner.subjectId===receipt.subjectId&&owner.ownerSession===receipt.ownerSession&&same(owner.rootId,receipt.rootId)&&same(owner.ownerPins,receipt.ownerPins),'VI_EXPORT_GENESIS_BINDING');
  if(receipt.schema==='vi-portable-memory-origin/1'){
  const a=JSON.parse(safeRead(path.join(root,'migration-activated.json'),1048576));
  need(a.schema==='vi-portable-activation/1'&&a.receiptSha256===sha(path.join(control,'genesis-receipt.json'))&&a.transferId===receipt.transferId&&a.manifestSha256===receipt.manifestSha256&&a.subjectId===owner.subjectId&&a.ownerSession===owner.ownerSession&&same(a.rootId,owner.rootId),'VI_EXPORT_IMPORTED_ACTIVATION');
 }
 const dbfile=path.join(control,'joint.sqlite');identity(dbfile);
 const db=new DatabaseSync(dbfile,{readOnly:true});let row;
 try{need(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','VI_EXPORT_CONTROLLER_INTEGRITY');row=db.prepare('SELECT phase,generation,binding,epoch,prior FROM joint WHERE id=1').get()}finally{db.close()}
 need(row?.phase==='READY'&&Number.isSafeInteger(row.generation)&&row.generation>0&&typeof row.binding==='string'&&row.epoch===1,'VI_EXPORT_NOT_CLEAN');
 if(receipt.schema==='vi-portable-memory-origin/1')need(row.generation>=receipt.sourceGeneration,'VI_EXPORT_IMPORTED_GENERATION');
 const prior=JSON.parse(row.prior),j=path.join(recovery,'reentry-ledger.jsonl');
 need(prior.clean===true&&prior.exited===true&&prior.generation===row.generation&&prior.binding===row.binding&&prior.epoch===row.epoch,'VI_EXPORT_NOT_SEALED');
 const image=JSON.stringify([identity(side,true),...sideNames.map(n=>{const f=path.join(side,n);return [n,identity(f),sha(f)]})]);
 need(prior.image===image&&prior.recoveryIdentity===JSON.stringify([identity(recovery,true),identity(j)])&&prior.recoverySha256===sha(j),'VI_EXPORT_SEAL_MISMATCH');
 const memoryDb=new DatabaseSync(path.join(side,sideNames[2]),{readOnly:true});
 try{need(memoryDb.prepare('PRAGMA integrity_check').get().integrity_check==='ok','VI_EXPORT_MEMORY_INTEGRITY')}finally{memoryDb.close()}
 const paths=[...baseNames,...sideNames.map(n=>'memory/sidecar/'+n),'memory/recovery/reentry-ledger.jsonl'];
 // Hash-pinned media catalogue: export only explicitly listed image bytes.
 const media=path.join(root,'media');
 if(fs.existsSync(media)){
  identity(media,true);const cat=JSON.parse(safeRead(path.join(media,'catalog.json'),65536));
  need(cat.schema==='vi-media-catalog/1'&&Array.isArray(cat.items)&&cat.items.length>0&&cat.items.length<=256,'VI_EXPORT_MEDIA');
  const names=new Set();
  for(const item of cat.items){need(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}\.png$/.test(item.file)&&/^[a-f0-9]{64}$/.test(item.sha256)&&!names.has(item.file),'VI_EXPORT_MEDIA_ITEM');names.add(item.file);need(sha(path.join(media,item.file))===item.sha256,'VI_EXPORT_MEDIA_HASH');paths.push('media/'+item.file)}
  need(names.has(cat.offer),'VI_EXPORT_MEDIA_OFFER');paths.push('media/catalog.json');
 }
 const data=paths.map(relative=>{const file=path.join(root,...relative.split('/'));const bytes=safeRead(file);return {relative,bytes,sha256:hash(bytes)}});
 const ledger=readTerminalLedger(root,{owner:sha(path.join(root,'principal.json')),session:owner.ownerSession,generation:row.generation});if(ledger){const bytes=Buffer.from(JSON.stringify(ledger));data.push({relative:benchArchive,bytes,sha256:hash(bytes)})}
 return {owner,generation:row.generation,controllerSha256:sha(dbfile),data};
};
/** readOwnerSession must use the actual pinned DSH storage read API, never data from a model.
 * Snapshot session is historical data only. Import cannot infer authority from it.
 */
export async function exportPortableSource({root,destination,readOwnerSession,transfer=null}){
 need(typeof readOwnerSession==='function'&&path.isAbsolute(root)&&path.isAbsolute(destination)&&path.basename(root)!==path.basename(destination),'VI_EXPORT_INPUT');
 const owner=readFreshOwner({root,subjectId:path.basename(root)});
 const parent=path.dirname(destination);identity(parent,true);need(path.resolve(destination)===destination&&!fs.existsSync(destination)&&!within(root,destination)&&!within(destination,root),'VI_EXPORT_DESTINATION');
 const retired=path.join(root,'migration-retired.json');need(!fs.lstatSync(retired,{throwIfNoEntry:false}),'VI_EXPORT_SOURCE_RETIRED');
 const lock=path.join(root,'launcher.lock'),token=randomBytes(32).toString('hex');
 const bytes=JSON.stringify({schema:'vi-individual-migration-lock/1',session:owner.ownerSession,pid:process.pid,token});
 const fd=fs.openSync(lock,'wx',0o600);let id,stage=null,keepSourceFence=false;
 try{
  fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);id=identity(lock);
  need(!fs.lstatSync(retired,{throwIfNoEntry:false}),'VI_EXPORT_SOURCE_RETIRED');
  need(!fs.existsSync(path.join(root,'seen-instance.lock')),'VI_EXPORT_DESKTOP_ACTIVE');
  const before=readSnapshot(root,owner.subjectId);
  const session=await readOwnerSession({root,sessionId:owner.ownerSession});
  need(session?.header?.id===owner.ownerSession&&session.header.cwd===path.join(root,'workspace')&&session.header.isSeeded===false&&session.header.parentSession===undefined&&session.header.origin===undefined&&Array.isArray(session.events),'VI_EXPORT_SESSION_BINDING');
  const sessionBytes=Buffer.from(JSON.stringify({header:session.header,events:session.events}));
    const childrenIds=childIds(session.events),children=session.children??[];
  need(Array.isArray(children)&&children.length===childrenIds.length&&same(children.map(c=>c.header?.id).sort(),childrenIds),'VI_EXPORT_CHILD_SET');
  const childData=childrenIds.map(id=>{const child=children.find(c=>c.header?.id===id);need(childSessionOk(child,owner.ownerSession,session.header.cwd,id),'VI_EXPORT_CHILD_BINDING');const data=Buffer.from(JSON.stringify({header:child.header,events:child.events}));need(data.length<=64*1024*1024,'VI_EXPORT_CHILD_SIZE');return {relative:'history/children/'+id+'.json',bytes:data,sha256:hash(data)}});
  const ids=attachmentIds([session.events,...children.map(c=>c.events)]),images=readImages(root,ids);
  need(sessionBytes.length<=64*1024*1024,'VI_EXPORT_SESSION_SIZE');
  const after=readSnapshot(root,owner.subjectId);
  need(same(before.owner,after.owner)&&before.generation===after.generation&&before.controllerSha256===after.controllerSha256&&same(before.data.map(x=>x.sha256),after.data.map(x=>x.sha256)),'VI_EXPORT_SOURCE_CHANGED');
  stage=fs.realpathSync.native(fs.mkdtempSync(path.join(parent,'.vi-export-staging-')));
  const all=[...before.data,...images,...childData,{relative:'history/owner-session.json',bytes:sessionBytes,sha256:hash(sessionBytes)}];need(all.reduce((n,f)=>n+f.bytes.length,0)<=256*1024*1024,'VI_EXPORT_TOTAL_SIZE');
  for(const entry of all){
   const f=path.join(stage,...entry.relative.split('/'));fs.mkdirSync(path.dirname(f),{recursive:true,mode:0o700});const out=fs.openSync(f,'wx',0o600);try{fs.writeFileSync(out,entry.bytes);fs.fsyncSync(out)}finally{fs.closeSync(out)}
   need(sha(f)===entry.sha256,'VI_EXPORT_STAGE_HASH');
  }
  const manifest={schema:'vi-portable-source/1',state:'historical-only',subjectId:owner.subjectId,ownerSession:owner.ownerSession,sourceGeneration:before.generation,attachmentIds:ids,childSessionIds:childrenIds,files:all.map(x=>({path:x.relative,bytes:x.bytes.length,sha256:x.sha256})),unsupported:['authority-rebinding','nested-or-forked-subagent-histories','generic-or-child-attachments','active-task-ledger','read-receipts','activation']};
  const manifestBytes=JSON.stringify(manifest);
  const out=fs.openSync(path.join(stage,'manifest.json'),'wx',0o600);try{fs.writeFileSync(out,manifestBytes);fs.fsyncSync(out)}finally{fs.closeSync(out)}
  need(!fs.existsSync(destination),'VI_EXPORT_DESTINATION');fs.renameSync(stage,destination);stage=null;
  const manifestSha256=hash(manifestBytes);
  let transferReceipt=null;
  if(transfer!==null){
   need(transfer&&transfer.confirm==='freeze-source-for-transfer'&&transfer.manifestSha256===manifestSha256&&typeof transfer.destinationRoot==='string'&&path.basename(transfer.destinationRoot)===owner.subjectId&&path.resolve(transfer.destinationRoot)===transfer.destinationRoot&&!within(root,transfer.destinationRoot)&&!within(transfer.destinationRoot,root),'VI_TRANSFER_CONFIRMATION');
   const dest=transfer.destinationRoot,destId=identity(dest,true);
   const destLock=path.join(dest,'migration-activation.lock'),dfd=fs.openSync(destLock,'wx',0o600),dbytes=randomBytes(32).toString('hex');fs.writeFileSync(dfd,dbytes);fs.fsyncSync(dfd);const did=identity(destLock);
   try{
    need(same(identity(dest,true),destId),'VI_TRANSFER_DESTINATION_CHANGED');const stageReceiptPath=path.join(dest,'migration-stage-receipt.json'),stageReceiptBytes=safeRead(stageReceiptPath,1048576),stageReceipt=JSON.parse(stageReceiptBytes);
    need(hash(stageReceiptBytes)===transfer.destinationStageSha256&&stageReceipt.schema==='vi-portable-destination-stage/1'&&stageReceipt.state==='NOT_LAUNCHABLE'&&stageReceipt.subjectId===owner.subjectId&&stageReceipt.ownerSession===owner.ownerSession&&stageReceipt.sourceGeneration===before.generation&&stageReceipt.sourceManifestSha256===manifestSha256,'VI_TRANSFER_DESTINATION_RECEIPT');
    need(!['creation.complete','principal.json','launch.json','memory/controller','launcher.lock','migration-activated.json'].some(f=>fs.lstatSync(path.join(dest,f),{throwIfNoEntry:false})),'VI_TRANSFER_DESTINATION_ACTIVE');
    transferReceipt={schema:'vi-source-retired/1',transferId:randomBytes(32).toString('hex'),subjectId:owner.subjectId,ownerSession:owner.ownerSession,sourceGeneration:before.generation,sourceRootId:owner.rootId,sourceLauncherLockId:id,sourceLauncherLockSha256:hash(bytes),destinationRootId:identity(dest,true),destinationRoot:dest,destinationStageSha256:hash(stageReceiptBytes),manifestSha256};
    const marker=fs.openSync(retired,'wx',0o600);try{fs.writeFileSync(marker,JSON.stringify(transferReceipt));fs.fsyncSync(marker);keepSourceFence=true}finally{fs.closeSync(marker)}
   }finally{fs.closeSync(dfd);need(same(identity(destLock),did)&&fs.readFileSync(destLock,'utf8')===dbytes,'VI_TRANSFER_DESTINATION_LOCK_CHANGED');fs.unlinkSync(destLock)}
  }
  return {manifest,manifestSha256,transferReceipt};
 }finally{
  fs.closeSync(fd);
  // Partial output stays uncommitted (manifest absent) as negative evidence; no broad recursive deletion.
  if(id&&same(identity(lock),id)&&fs.readFileSync(lock,'utf8')===bytes){if(!keepSourceFence&&!fs.lstatSync(retired,{throwIfNoEntry:false}))fs.unlinkSync(lock);}
  else if(id)throw Error('VI_EXPORT_LOCK_CHANGED');
 }
}


/** Verify a non-launchable source package against an independent pin and intended
 * owner. The caller must explicitly supply the expected digest, subject and SID.
 * This does not grant a capability to launch a Host or initialize a supervisor.
 */
export function verifyPortableSource({packageRoot,expectedManifestSha256,subjectId,ownerSession}){
 identity(packageRoot,true);
 need(/^[a-f0-9]{64}$/.test(expectedManifestSha256??'')&&/^vi-[a-f0-9-]{36}$/.test(subjectId??'')&&/^session-[a-f0-9-]{36}$/.test(ownerSession??''),'VI_IMPORT_EXPECTED_PIN');
 const pin=safeRead(path.join(packageRoot,'manifest.json'),1048576);
 need(hash(pin)===expectedManifestSha256,'VI_IMPORT_MANIFEST_PIN');
 const m=JSON.parse(pin);
 need(m.schema==='vi-portable-source/1'&&m.state==='historical-only'&&m.subjectId===subjectId&&m.ownerSession===ownerSession&&Number.isSafeInteger(m.sourceGeneration)&&m.sourceGeneration>0&&Array.isArray(m.files)&&m.files.length>=12&&m.files.length<=590,'VI_IMPORT_MANIFEST_BINDING');
 const required=new Set([...baseNames,...sideNames.map(n=>'memory/sidecar/'+n),'memory/recovery/reentry-ledger.jsonl','history/owner-session.json']);
 const seen=new Set(),archive=new Map(),dirs=new Set(['']);let total=0;
 for(const f of m.files){
  need(f&&Object.keys(f).sort().join(',')==='bytes,path,sha256'&&typeof f.path==='string'&&(required.has(f.path)||f.path===benchArchive||f.path==='media/catalog.json'||/^media\/[A-Za-z0-9][A-Za-z0-9_-]{0,62}\.png$/.test(f.path)||/^history\/attachments\/[a-f0-9]{64}$/.test(f.path)||/^history\/children\/(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/.test(f.path))&&!seen.has(f.path.toLowerCase())&&Number.isSafeInteger(f.bytes)&&f.bytes>=0&&/^[a-f0-9]{64}$/.test(f.sha256),'VI_IMPORT_PATH_SET');
  seen.add(f.path.toLowerCase());total+=f.bytes;need(total<=256*1024*1024,'VI_IMPORT_TOTAL_SIZE');
  const parts=f.path.split('/');for(let i=1;i<parts.length;i++){const d=parts.slice(0,i).join('/');dirs.add(d);identity(path.join(packageRoot,...d.split('/')),true)}
  const file=path.join(packageRoot,...parts),data=safeRead(file);
  need(data.length===f.bytes&&hash(data)===f.sha256,'VI_IMPORT_FILE_HASH');archive.set(f.path,data);
 }
 need([...required].every(p=>archive.has(p)),'VI_IMPORT_REQUIRED_FILES');
 // Refuse unmanifested sibling files, alternate data/extra directories and unexpected locks.
 for(const d of dirs){
  const prefix=d?d+'/':'',expected=new Set([...archive.keys()].filter(f=>f.startsWith(prefix)).map(f=>f.slice(prefix.length).split('/')[0]));
  if(d==='')expected.add('manifest.json');
  const actual=fs.readdirSync(path.join(packageRoot,d));
  need(same([...expected].sort(),actual.sort()),'VI_IMPORT_UNMANIFESTED');
 }
 const i=JSON.parse(archive.get('individual.json')),p=JSON.parse(archive.get('principal.json')),b=JSON.parse(archive.get('identity-sessions.json')),created=JSON.parse(archive.get('creation.complete'));
 need(i.id===subjectId&&i.sessionId===ownerSession&&created.id===subjectId&&created.sessionId===ownerSession&&p.role==='owner'&&p.identityId==='owner'&&b.sessions?.owner===ownerSession&&Object.keys(b.sessions).length===1,'VI_IMPORT_OWNER_BINDING');
 if(archive.has(benchArchive))validateTerminalLedger(JSON.parse(archive.get(benchArchive)),{owner:hash(archive.get('principal.json')),session:ownerSession,generation:m.sourceGeneration});
 const session=JSON.parse(archive.get('history/owner-session.json'));need(session.header?.id===ownerSession&&session.header.isSeeded===false&&session.header.parentSession===undefined&&session.header.origin===undefined&&Array.isArray(session.events),'VI_IMPORT_SESSION_BINDING');
   const childrenIds=childIds(session.events),childrenPaths=[...archive.keys()].filter(x=>x.startsWith('history/children/'));
 need(same(m.childSessionIds,childrenIds)&&childrenPaths.length===childrenIds.length,'VI_IMPORT_CHILD_SET');
 const children=childrenIds.map(id=>{const f='history/children/'+id+'.json';need(archive.has(f),'VI_IMPORT_CHILD_REQUIRED');const child=JSON.parse(archive.get(f));need(childSessionOk(child,ownerSession,session.header.cwd,id),'VI_IMPORT_CHILD_BINDING');return child});
 const ids=attachmentIds([session.events,...children.map(c=>c.events)]),native=[...archive.keys()].filter(x=>x.startsWith('history/attachments/'));
 need(same(m.attachmentIds,ids)&&native.length===ids.length,'VI_IMPORT_ATTACHMENT_SET');
 for(const d of ids){const f='history/attachments/'+d;need(archive.has(f)&&hash(archive.get(f))===d,'VI_IMPORT_ATTACHMENT_HASH')}
 const media=[...archive.keys()].filter(x=>x.startsWith('media/'));
 if(media.length){
  need(archive.has('media/catalog.json'),'VI_IMPORT_MEDIA_CATALOG');
  const cat=JSON.parse(archive.get('media/catalog.json'));
  need(cat.schema==='vi-media-catalog/1'&&Array.isArray(cat.items)&&cat.items.length===media.length-1,'VI_IMPORT_MEDIA_CATALOG');
  const names=new Set();
  for(const x of cat.items){const f='media/'+x.file;need(/^media\/[A-Za-z0-9][A-Za-z0-9_-]{0,62}\.png$/.test(f)&&archive.has(f)&&!names.has(x.file)&&hash(archive.get(f))===x.sha256,'VI_IMPORT_MEDIA_HASH');names.add(x.file)}
  need(names.has(cat.offer),'VI_IMPORT_MEDIA_OFFER');
 }
  const manifest=Object.freeze({...m,files:Object.freeze(m.files.map(f=>Object.freeze({...f}))),attachmentIds:Object.freeze([...ids]),childSessionIds:Object.freeze([...childrenIds]),unsupported:Object.freeze([...m.unsupported])});
 const readVerifiedFile=relative=>{need(archive.has(relative),'VI_IMPORT_FILE_NOT_VERIFIED');return Buffer.from(archive.get(relative))};
 return Object.freeze({state:'verified-historical-only',subjectId,ownerSession,generation:m.sourceGeneration,manifestSha256:expectedManifestSha256,fileCount:archive.size,manifest,readVerifiedFile});
}





/** Explicit rollback of a prepared transfer only. Once destination authority
 * exists, the original remains retired; reversal requires a new migration.
 * Caller supplies the exact transferID and an empty audit receipt destination.
 */
export function cancelPreparedTransfer({root,transferId,auditReceipt,confirm}){
 need(confirm==='cancel-unactivated-transfer'&&/^[a-f0-9]{64}$/.test(transferId??'')&&path.isAbsolute(auditReceipt)&&!fs.lstatSync(auditReceipt,{throwIfNoEntry:false}),'VI_TRANSFER_CANCEL_CONFIRMATION');
 const owner=readFreshOwner({root,subjectId:path.basename(root)}),lock=path.join(root,'migration-transfer.lock'),marker=path.join(root,'migration-retired.json'),fence=path.join(root,'launcher.lock');
 const f=fs.openSync(lock,'wx',0o600),token=randomBytes(32).toString('hex');fs.writeFileSync(f,token);fs.fsyncSync(f);const lid=identity(lock);
 try{
  const mbytes=safeRead(marker,65536),mi=identity(marker),m=JSON.parse(mbytes);
  need(m.schema==='vi-source-retired/1'&&m.transferId===transferId&&m.subjectId===owner.subjectId&&m.ownerSession===owner.ownerSession&&same(m.sourceRootId,owner.rootId),'VI_TRANSFER_CANCEL_BINDING');
  need(same(identity(fence),m.sourceLauncherLockId)&&sha(fence)===m.sourceLauncherLockSha256,'VI_TRANSFER_CANCEL_SOURCE_FENCE');
  const dest=m.destinationRoot;need(same(identity(dest,true),m.destinationRootId),'VI_TRANSFER_CANCEL_DESTINATION');
  const dl=path.join(dest,'migration-activation.lock'),d=fs.openSync(dl,'wx',0o600),dt=randomBytes(32).toString('hex');fs.writeFileSync(d,dt);fs.fsyncSync(d);const di=identity(dl);
  try{
   need(!['creation.complete','principal.json','launch.json','memory/controller','launcher.lock','migration-activated.json'].some(name=>fs.lstatSync(path.join(dest,name),{throwIfNoEntry:false})),'VI_TRANSFER_CANCEL_DESTINATION_ACTIVE');
   need(sha(path.join(dest,'migration-stage-receipt.json'))===m.destinationStageSha256,'VI_TRANSFER_CANCEL_DESTINATION_CHANGED');
   need(same(identity(marker),mi)&&fs.readFileSync(marker).equals(mbytes),'VI_TRANSFER_CANCEL_MARKER_CHANGED');
   identity(path.dirname(auditReceipt),true);need(!within(root,auditReceipt)&&!within(dest,auditReceipt),'VI_TRANSFER_CANCEL_AUDIT');
      const audit={schema:'vi-transfer-cancel/1',state:'PREPARED',transferId,manifestSha256:m.manifestSha256,sourceRootId:m.sourceRootId,destinationRootId:m.destinationRootId,destinationNeverActivated:true};
   const a=fs.openSync(auditReceipt,'wx',0o600);try{fs.writeFileSync(a,JSON.stringify(audit));fs.fsyncSync(a)}finally{fs.closeSync(a)}
   fs.unlinkSync(marker);fs.unlinkSync(fence);
   need(!fs.lstatSync(marker,{throwIfNoEntry:false})&&!fs.lstatSync(fence,{throwIfNoEntry:false}),'VI_TRANSFER_CANCEL_NOT_COMMITTED');
   const committed=fs.openSync(auditReceipt+'.committed','wx',0o600);try{fs.writeFileSync(committed,JSON.stringify({...audit,state:'COMMITTED'}));fs.fsyncSync(committed)}finally{fs.closeSync(committed)}
   return {cancelled:true,transferId};
  }finally{fs.closeSync(d);need(same(identity(dl),di)&&fs.readFileSync(dl,'utf8')===dt,'VI_TRANSFER_CANCEL_DESTINATION_LOCK');fs.unlinkSync(dl)}
 }finally{fs.closeSync(f);need(same(identity(lock),lid)&&fs.readFileSync(lock,'utf8')===token,'VI_TRANSFER_CANCEL_SOURCE_LOCK');fs.unlinkSync(lock)}
}
