import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';

const kinds=new Set(['plugin:vi-continuity/session-enrollment','plugin:vi-continuity/turn-archive','plugin:vi-continuity/candidate-settlement']);
const validId=s=>typeof s==='string'&&s.length>0&&s.length<=256;
const hash=s=>createHash('sha256').update(s).digest('hex');
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':
  v&&typeof v==='object'?'{'+Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const native=e=>Number.isSafeInteger(e?.seq)&&e.seq>=0&&!kinds.has(e.type);
const eventProof=e=>hash(canonical(e));

import {pathToFileURL} from 'node:url';
const tableSQL='CREATE TABLE continuity_record_v1 (id INTEGER PRIMARY KEY, subject TEXT NOT NULL, session TEXT NOT NULL, anchor INTEGER NOT NULL, proof TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, record_key TEXT NOT NULL UNIQUE) STRICT';
const indexSQL='CREATE INDEX continuity_record_v1_by_session ON continuity_record_v1(subject,session,anchor,id)';
function checkSchema(db){
 const rows=db.prepare('SELECT sql FROM sqlite_schema WHERE name NOT GLOB ? ORDER BY type DESC').all('sqlite_*');
 if(rows.length!==2||rows[0].sql!==tableSQL||rows[1].sql!==indexSQL)throw Error('CONTINUITY_JOURNAL_SCHEMA');
 const check=db.prepare('PRAGMA integrity_check').all();
 if(check.length!==1||check[0].integrity_check!=='ok')throw Error('CONTINUITY_JOURNAL_INTEGRITY');
}
/** Owner-private operational records, never a native Session mutation or prompt source. */
export function openContinuityRecordStore({sidecarDir,subjectId,mode='legacy'}={}){
  if(!['legacy','fresh','reopen'].includes(mode))throw Error('CONTINUITY_JOURNAL_MODE');
  if(!validId(subjectId)||typeof sidecarDir!=='string'||!path.isAbsolute(sidecarDir))throw Error('CONTINUITY_JOURNAL_CONFIG');
  const dir=fs.realpathSync(sidecarDir);
  if(!fs.statSync(dir).isDirectory())throw Error('CONTINUITY_JOURNAL_CONFIG');
  const file=path.join(dir,'sirius-continuity-records-v1.sqlite');
  try{const info=fs.lstatSync(file);if(mode==='fresh'||(mode==='reopen'&&info.size===0)||info.isSymbolicLink()||!info.isFile()||info.nlink!==1)throw Error('CONTINUITY_JOURNAL_PATH');if(process.platform!=='win32'&&(info.mode&0o077)!==0)throw Error('CONTINUITY_JOURNAL_PERMISSIONS');}
  catch(error){
    if(mode==='reopen'||error.code!=='ENOENT')throw error;
    // Start from a private empty regular file; the owner holds the sidecar writer lock.
    const fd=fs.openSync(file,'wx',0o600);fs.closeSync(fd);
  }
  // URI string, not a URL object. SQLite mode=rw forbids implicit creation.
  const db=new DatabaseSync(mode==='reopen'?pathToFileURL(file).href+'?mode=rw':file);
  let put,find,closed=false;
  try{
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
    if(mode==='reopen'){
      if(fs.realpathSync(db.location())!==file)throw Error('CONTINUITY_JOURNAL_LOCATION');
      checkSchema(db);
    }else if(mode==='fresh'){
      db.exec(tableSQL+'; '+indexSQL);
      checkSchema(db);
    }else db.exec('CREATE TABLE IF NOT EXISTS continuity_record_v1 (id INTEGER PRIMARY KEY, subject TEXT NOT NULL, session TEXT NOT NULL, anchor INTEGER NOT NULL, proof TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, record_key TEXT NOT NULL UNIQUE) STRICT; CREATE INDEX IF NOT EXISTS continuity_record_v1_by_session ON continuity_record_v1(subject,session,anchor,id)');
    put=db.prepare('INSERT OR IGNORE INTO continuity_record_v1(subject,session,anchor,proof,kind,payload,record_key) VALUES(?,?,?,?,?,?,?)');
    find=db.prepare('SELECT anchor,proof,kind,payload,record_key FROM continuity_record_v1 WHERE subject=? AND session=? ORDER BY anchor,id');
  }catch(err){db.close();throw err;}
  const check=()=>{if(closed)throw Error('CONTINUITY_JOURNAL_CLOSED');};
  const recordKey=(sid,anchor,proof,kind,payload)=>hash(canonical([subjectId,sid,anchor,proof,kind,payload]));
  const valid=(sid,kind,d)=>kinds.has(kind)&&d&&typeof d==='object'&&!Array.isArray(d)&&d.subjectId===subjectId&&d.sessionId===sid
    &&(kind.endsWith('session-enrollment')?d.version===1&&typeof d.policyHash==='string'&&/^[a-f0-9]{64}$/u.test(d.policyHash):
      d.schema===1&&Number.isSafeInteger(d.turn)&&d.turn>=0);
  return Object.freeze({
    append(session,kind,data,nativeEvents){
      check();
      const sid=session?.id;
      if(kind==='plugin:vi-continuity/session-enrollment')throw Error('CONTINUITY_JOURNAL_ENROLLMENT_NATIVE_REQUIRED');
      if(!validId(sid)||session?.header?.id!==sid||!valid(sid,kind,data)||!Array.isArray(nativeEvents))throw Error('CONTINUITY_JOURNAL_RECORD');
      const anchor=nativeEvents.findLast(native);
      if(!anchor||(kind.endsWith('turn-archive')&&(!Number.isSafeInteger(data.sourceMaxSequence)||data.sourceMaxSequence>anchor.seq)))throw Error('CONTINUITY_JOURNAL_ANCHOR');
      const payload=JSON.stringify(data);
      if(Buffer.byteLength(payload)>65536)throw Error('CONTINUITY_JOURNAL_RECORD');
      const proof=eventProof(anchor);
      put.run(subjectId,sid,anchor.seq,proof,kind,payload,recordKey(sid,anchor.seq,proof,kind,payload));
    },
    read(sid,nativeEvents){
      check();
      if(!validId(sid)||!Array.isArray(nativeEvents))throw Error('CONTINUITY_JOURNAL_READ');
      const bySeq=new Map(nativeEvents.filter(native).map(e=>[e.seq,e])),proofs=new Map(),managed=[];
      for(const row of find.iterate(subjectId,sid)){
        const {anchor,proof,kind,payload,record_key}=row;
        if(!bySeq.has(anchor)||record_key!==recordKey(sid,anchor,proof,kind,payload))continue;
        if(!proofs.has(anchor))proofs.set(anchor,eventProof(bySeq.get(anchor)));
        if(proofs.get(anchor)!==proof)continue;
        try{
          const data=JSON.parse(payload);if(!valid(sid,kind,data))continue;
          // Private ordering only, never handed to a native source resolver or authored as a Host seq.
          managed.push({seq:anchor+0.5,type:kind,ignorable:true,data});
        }catch{/* incompatible old/private row is ineligible */}
      }
      return managed.length?[...nativeEvents,...managed].sort((a,b)=>a.seq-b.seq):nativeEvents;
    },
    close(){if(!closed){closed=true;db.close();}},
  });
}
