// Portable terminal receipts only. Rebuild a fresh SQLite database from validated
// logical rows; never copy a WAL, executable schema, job registry or provider grant.
import fs from 'node:fs';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {createHash} from 'node:crypto';
const need=(v,e='VI_PORTABLE_BENCH_INVALID')=>{if(!v)throw Error(e)},sha=x=>createHash('sha256').update(x).digest('hex'),hash=x=>sha(JSON.stringify(x));
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x),digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const schemas={binding:'CREATE TABLE binding (id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT NOT NULL,session TEXT NOT NULL,epoch TEXT NOT NULL)',tasks:"CREATE TABLE tasks (id TEXT PRIMARY KEY, request_key TEXT UNIQUE NOT NULL, initial_hash TEXT NOT NULL, revision INTEGER NOT NULL, body_hash TEXT NOT NULL, operation TEXT NOT NULL,state TEXT NOT NULL,job_id TEXT UNIQUE,result TEXT,result_hash TEXT, delivery TEXT NOT NULL DEFAULT 'pending')",events:'CREATE TABLE events (seq INTEGER PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),type TEXT NOT NULL,revision INTEGER NOT NULL,detail TEXT NOT NULL)'};
const schemaRows=Object.entries(schemas).map(([name,sql])=>({type:'table',name,sql})).concat([1,2,3].map(n=>({type:'index',name:'sqlite_autoindex_tasks_'+n,sql:null}))).sort((a,b)=>a.name.localeCompare(b.name,'en'));
const keys=(v,s)=>!!v&&Object.keys(v).sort().join(',')===s.split(',').sort().join(',');
const final=new Set(['completed','cancelled','failed','interrupted_unknown']);
export const benchFile='workbench-ledger.sqlite',benchArchive='workbench/terminal-ledger.json';
function physical(f){const s=fs.lstatSync(f);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&fs.realpathSync.native(f)===f&&s.size<=32*1024*1024,'VI_PORTABLE_BENCH_PHYSICAL');return s}
export function validateTerminalLedger(v,{owner,session,generation}){
 need(keys(v,'schema,binding,tasks,events')&&v.schema==='vi-portable-terminal-workbench/1'&&keys(v.binding,'id,owner,session,epoch')&&v.binding.id===1&&digest(owner)&&v.binding.owner===owner&&v.binding.session===session&&/^g[1-9]\d*$/.test(v.binding.epoch)&&Number(v.binding.epoch.slice(1))<=generation,'VI_PORTABLE_BENCH_BINDING');
 need(Array.isArray(v.tasks)&&v.tasks.length<=5000&&Array.isArray(v.events)&&v.events.length<=50000);const tasks=new Map(),requests=new Set(),jobs=new Set(),state=new Map();
 for(const t of v.tasks){need(keys(t,'id,request_key,initial_hash,revision,body_hash,operation,state,job_id,result,result_hash,delivery')&&id(t.id)&&id(t.request_key)&&digest(t.initial_hash)&&digest(t.body_hash)&&Number.isSafeInteger(t.revision)&&t.revision>0&&t.operation==='delegate'&&final.has(t.state)&&!tasks.has(t.id)&&!requests.has(t.request_key),'VI_PORTABLE_BENCH_NONTERMINAL_OR_INVALID');
  need(t.job_id===null?t.state==='interrupted_unknown':id(t.job_id)&&!jobs.has(t.job_id));if(t.job_id)jobs.add(t.job_id);requests.add(t.request_key);tasks.set(t.id,t);
  need(['pending','claimed','delivered','uncertain'].includes(t.delivery)&&(t.state==='completed'||t.delivery==='pending'));
  if(t.state==='interrupted_unknown')need(t.result===null&&t.result_hash===null);else{need(typeof t.result==='string'&&t.result.length<=100000&&digest(t.result_hash));const value=JSON.parse(t.result);need(hash(value)===t.result_hash);if(t.state==='completed')need(value&&value.taskId===t.id&&value.revision===t.revision&&typeof value.text==='string'&&value.text.trim()&&value.text.length<=16000);else need(value===null)}
 }
 let seq=0;for(const e of v.events){need(keys(e,'seq,task_id,type,revision,detail')&&Number.isSafeInteger(e.seq)&&e.seq===++seq&&tasks.has(e.task_id)&&Number.isSafeInteger(e.revision)&&typeof e.detail==='string'&&e.detail.length<=1024);const d=JSON.parse(e.detail),t=tasks.get(e.task_id);let s=state.get(t.id);
  if(e.type==='admitted'){need(!s&&e.revision===1&&keys(d,'instructionHash')&&digest(d.instructionHash));s={state:'admitted',revision:1,delivery:'pending'};state.set(t.id,s);continue}
  need(s);if(e.type==='revision'){need(s.state==='running'&&e.revision===s.revision+1&&keys(d,'instructionHash')&&digest(d.instructionHash));s.revision=e.revision;continue}need(e.revision===s.revision);
  if(e.type==='running'){need(s.state==='admitted'&&keys(d,'jobId')&&d.jobId===t.job_id);s.state='running'}
  else if(e.type==='interrupted_unknown'){need(['admitted','running'].includes(s.state)&&keys(d,'priorEpoch')&&/^g[1-9]\d*$/.test(d.priorEpoch));s.state=e.type}
  else if(['completed','cancelled','failed'].includes(e.type)){need(s.state==='running'&&keys(d,'resultHash')&&d.resultHash===t.result_hash);s.state=e.type}
  else if(e.type==='delivery_claimed'){need(s.state==='completed'&&s.delivery==='pending'&&same(d,{}));s.delivery='claimed'}
  else if(e.type==='delivery_confirmed'||e.type==='delivery_uncertain'){need(s.delivery==='claimed'&&same(d,{}));s.delivery=e.type==='delivery_confirmed'?'delivered':'uncertain'}else need(false);
 }
 for(const [tid,t] of tasks){const s=state.get(tid);need(s&&s.state===t.state&&s.revision===t.revision&&s.delivery===t.delivery);if(t.revision===1)need(t.initial_hash===t.body_hash)}
 return v;
}
export function readTerminalLedger(root,binding){
 const f=path.join(root,benchFile);if(!fs.lstatSync(f,{throwIfNoEntry:false})){need(!['-wal','-shm','-journal'].some(x=>fs.lstatSync(f+x,{throwIfNoEntry:false})));return null}
 physical(f);const before=sha(fs.readFileSync(f));for(const suffix of ['-wal','-journal'])if(fs.lstatSync(f+suffix,{throwIfNoEntry:false}))need(physical(f+suffix).size===0,'VI_PORTABLE_BENCH_UNCHECKPOINTED');if(fs.lstatSync(f+'-shm',{throwIfNoEntry:false}))physical(f+'-shm');
 const db=new DatabaseSync(f,{readOnly:true});let v;try{db.exec('PRAGMA trusted_schema=OFF; BEGIN;');need(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok'&&db.prepare('PRAGMA foreign_key_check').all().length===0,'VI_PORTABLE_BENCH_INTEGRITY');const actual=db.prepare('SELECT type,name,sql FROM sqlite_schema').all().sort((a,b)=>a.name.localeCompare(b.name,'en'));need(same(actual,schemaRows),'VI_PORTABLE_BENCH_SCHEMA');const b=db.prepare('SELECT * FROM binding').all();need(b.length===1);v={schema:'vi-portable-terminal-workbench/1',binding:b[0],tasks:db.prepare('SELECT * FROM tasks ORDER BY rowid LIMIT 5001').all(),events:db.prepare('SELECT * FROM events ORDER BY seq LIMIT 50001').all()};db.exec('COMMIT')}finally{db.close()}
 need(before===sha(fs.readFileSync(f))&&(!fs.existsSync(f+'-wal')||physical(f+'-wal').size===0),'VI_PORTABLE_BENCH_CHANGED');return validateTerminalLedger(v,binding)
}
export function rebuildTerminalLedger(root,v,binding){
 validateTerminalLedger(v,binding);const f=path.join(root,benchFile);need(![f,f+'-wal',f+'-shm',f+'-journal'].some(x=>fs.lstatSync(x,{throwIfNoEntry:false})),'VI_PORTABLE_BENCH_DEST_EXISTS');const fd=fs.openSync(f,'wx',0o600);fs.closeSync(fd);const db=new DatabaseSync(f);try{db.exec('PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;'+Object.values(schemas).join(';')+';');db.prepare('INSERT INTO binding VALUES(?,?,?,?)').run(v.binding.id,v.binding.owner,v.binding.session,v.binding.epoch);const task=db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?,?,?)'),event=db.prepare('INSERT INTO events VALUES(?,?,?,?,?)');for(const t of v.tasks)task.run(t.id,t.request_key,t.initial_hash,t.revision,t.body_hash,t.operation,t.state,t.job_id,t.result,t.result_hash,t.delivery);for(const e of v.events)event.run(e.seq,e.task_id,e.type,e.revision,e.detail);db.exec('COMMIT')}finally{db.close()}
 need(same(readTerminalLedger(root,binding),v),'VI_PORTABLE_BENCH_REBUILD');return f;
}

