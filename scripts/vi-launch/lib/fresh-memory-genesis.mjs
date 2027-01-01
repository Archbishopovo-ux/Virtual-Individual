// Fresh origin is tied to a completed factory-created individual, not a migrated snapshot.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSubjectSidecar} from '../../../packages/vi-living-subject/src/subject-sidecar.mjs';
import {openContinuityRecordStore} from '../../../packages/vi-continuity/src/continuity-record-store.mjs';
const need=(x,reason)=>{if(!x)throw Error(reason)};
const hash=b=>createHash('sha256').update(b).digest('hex');
const sha=p=>hash(fs.readFileSync(p));
const names=['meta.json','ledger.jsonl','sirius-continuity-records-v1.sqlite'];
const ownerFiles=['individual.json','creation.complete','principal.json','identity-sessions.json'];
function physical(p,dir=false){
 const s=fs.lstatSync(p,{bigint:true});
 need(fs.realpathSync(p)===p&&!s.isSymbolicLink()&&s.ino>0n&&(dir?s.isDirectory():s.isFile()&&s.nlink===1n),'FRESH_MEMORY_PHYSICAL');
 return [String(s.dev),String(s.ino)];
}
const fixed=(root)=>({sidecarDir:path.join(root,'memory','sidecar'),recoveryDir:path.join(root,'memory','recovery'),controllerDir:path.join(root,'memory','controller')});
function readOwner(root,subjectId){
 physical(root,true);need(path.resolve(root)===root,'FRESH_MEMORY_ROOT');
 const files=Object.fromEntries(ownerFiles.map(n=>{const p=path.join(root,n);physical(p);const b=fs.readFileSync(p);need(b.length<=4096,'FRESH_MEMORY_OWNER_SIZE');return [n,{raw:JSON.parse(b),sha:hash(b)}]}));
 const i=files['individual.json'].raw,m=files['creation.complete'].raw,p=files['principal.json'].raw,b=files['identity-sessions.json'].raw;
 need(i.schema==='vi-individual/1'&&/^vi-[a-f0-9-]{36}$/.test(i.id)&&i.id===subjectId&&path.basename(root)===i.id&&/^session-[a-f0-9-]{36}$/.test(i.sessionId)&&m.schema==='vi-individual-created/1'&&m.id===i.id&&m.sessionId===i.sessionId&&
 p.schema==='vi-principal/v2'&&p.version===2&&p.identityId==='owner'&&p.role==='owner'&&b.schema==='vi-identity-sessions/v1'&&b.sessions?.owner===i.sessionId&&Object.keys(b.sessions).length===1,'FRESH_MEMORY_OWNER_BINDING');
 return {rootId:physical(root,true),subjectId,ownerSession:i.sessionId,ownerPins:Object.fromEntries(ownerFiles.map(n=>[n,files[n].sha]))};
}
export function readFreshOwner({root,subjectId}){return readOwner(root,subjectId)}
function snapshot(root,subjectId){
 const owner=readOwner(root,subjectId),d=fixed(root);
 physical(path.join(root,'memory'),true);
 const dir=physical(d.sidecarDir,true),rec=physical(d.recoveryDir,true);physical(d.controllerDir,true);
 need(JSON.stringify(fs.readdirSync(d.sidecarDir).sort())===JSON.stringify([...names].sort())&&JSON.stringify(fs.readdirSync(d.recoveryDir))===JSON.stringify(['reentry-ledger.jsonl']),'FRESH_MEMORY_FILE_SET');
 const image=JSON.stringify([dir,...names.map(n=>{const f=path.join(d.sidecarDir,n);return[n,physical(f),sha(f)]})]);
 const journal=path.join(d.recoveryDir,'reentry-ledger.jsonl'),jId=JSON.stringify([rec,physical(journal)]);
 need(fs.statSync(journal).size===0&&fs.statSync(path.join(d.sidecarDir,'ledger.jsonl')).size===0,'FRESH_MEMORY_NOT_EMPTY');
 const meta=JSON.parse(fs.readFileSync(path.join(d.sidecarDir,'meta.json'),'utf8'));
 need(meta.schema==='vi-living-subject-sidecar/v1'&&meta.subjectId===subjectId&&meta.lastWriteAt===null,'FRESH_MEMORY_META');
 const db=new DatabaseSync(path.join(d.sidecarDir,names[2]),{readOnly:true});
 try{need(db.prepare('SELECT COUNT(*) AS n FROM continuity_record_v1').get().n===0&&db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','FRESH_MEMORY_RECORD_NOT_EMPTY')}finally{db.close()}
 return {schema:'vi-fresh-memory-genesis/1',...owner,image,recoveryIdentity:jId,recoverySha256:sha(journal)};
}
export function initializeFreshGenesis({root,subjectId}){
 root=path.resolve(root);readOwner(root,subjectId);
 const d=fixed(root);fs.mkdirSync(path.join(root,'memory'),{mode:0o700}); // exclusive; never overwrite or resume a partial creation
 for(const x of Object.values(d))fs.mkdirSync(x,{mode:0o700});
 const opened=openSubjectSidecar({dir:d.sidecarDir,subjectId,create:true,lock:{mode:'refuse'}});
 need(opened?.ok,'FRESH_MEMORY_SIDECAR');
 try{const records=openContinuityRecordStore({sidecarDir:d.sidecarDir,subjectId,mode:'fresh'});records.close()}finally{need(opened.sidecar.close()?.ok===true,'FRESH_MEMORY_CLOSE')}
 const j=fs.openSync(path.join(d.recoveryDir,'reentry-ledger.jsonl'),'wx',0o600);fs.fsyncSync(j);fs.closeSync(j);
 const bytes=JSON.stringify(snapshot(root,subjectId));
 const fd=fs.openSync(path.join(d.controllerDir,'genesis-receipt.json'),'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 return {...d,receiptSha256:hash(bytes)};
}
export function verifyFreshGenesis({root,subjectId,receiptSha256}){
 const d=fixed(root),f=path.join(d.controllerDir,'genesis-receipt.json');physical(f);
 const raw=fs.readFileSync(f,'utf8');need(hash(raw)===receiptSha256&&raw===JSON.stringify(snapshot(root,subjectId)),'FRESH_MEMORY_GENESIS_MISMATCH');
 return d;
}
