// Fresh VI owner-bound durable job ledger; no execution, no provider ID authority.
// Built-in SQLite; supervisor must ensure predecessor is stopped before opening a new epoch.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
const fail=c=>{throw new Error(c)};
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const idOk=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const terminal=new Set(['completed','cancelled','failed','interrupted_unknown']);
export function openTaskLedger({file,owner,session,epoch,priorEpoch=null}){
 if(![owner,session,epoch].every(idOk)||typeof file!=='string')fail('BAD_BINDING');
 const db=new DatabaseSync(file);let closed=false;
 db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON;');
 db.exec(`CREATE TABLE IF NOT EXISTS binding (id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT NOT NULL,session TEXT NOT NULL,epoch TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, request_key TEXT UNIQUE NOT NULL, initial_hash TEXT NOT NULL, revision INTEGER NOT NULL, body_hash TEXT NOT NULL, operation TEXT NOT NULL,state TEXT NOT NULL,job_id TEXT UNIQUE,result TEXT,result_hash TEXT, delivery TEXT NOT NULL DEFAULT 'pending');
 CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id),type TEXT NOT NULL,revision INTEGER NOT NULL,detail TEXT NOT NULL);`);
 const transaction=fn=>{if(closed)fail('CLOSED');db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}};
 const row=id=>db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
 const event=(id,type,rev,detail={})=>db.prepare('INSERT INTO events(task_id,type,revision,detail) VALUES (?,?,?,?)').run(id,type,rev,JSON.stringify(detail));
 const assertEpoch=()=>{const b=db.prepare('SELECT * FROM binding WHERE id=1').get();if(!b||b.owner!==owner||b.session!==session||b.epoch!==epoch)fail('STALE_EPOCH')};
 try{transaction(()=>{const b=db.prepare('SELECT * FROM binding WHERE id=1').get();if(!b){if(priorEpoch!==null)fail('PRIOR_EPOCH_UNKNOWN');db.prepare('INSERT INTO binding VALUES(1,?,?,?)').run(owner,session,epoch);return}if(b.owner!==owner||b.session!==session)fail('FOREIGN_BINDING');if(b.epoch===epoch)fail('EPOCH_ALREADY_CLAIMED');if(priorEpoch!==b.epoch)fail('PRIOR_EPOCH_REQUIRED');db.prepare('UPDATE binding SET epoch=? WHERE id=1').run(epoch);for(const r of db.prepare("SELECT * FROM tasks WHERE state IN ('admitted','running')").all()){db.prepare("UPDATE tasks SET state='interrupted_unknown' WHERE id=?").run(r.id);event(r.id,'interrupted_unknown',r.revision,{priorEpoch})}for(const r of db.prepare("SELECT * FROM tasks WHERE delivery='claimed'").all()){db.prepare("UPDATE tasks SET delivery='uncertain' WHERE id=?").run(r.id);event(r.id,'delivery_uncertain',r.revision)}})}catch(e){db.close();throw e}
 const guard=caller=>{if(!caller||caller.owner!==owner||caller.session!==session)fail('FOREIGN_BINDING');assertEpoch()};
 const op=(caller,fn)=>transaction(()=>{guard(caller);return fn()});
 const task=id=>{if(!idOk(id))fail('BAD_ID');const t=row(id);if(!t)fail('NOT_FOUND');return t};
 const cleanBody=body=>{if(!body||Object.keys(body).sort().join(',')!=='instruction,operation'||body.operation!=='delegate'||typeof body.instruction!=='string'||!body.instruction.trim()||body.instruction.length>8000)fail('TOOL_DENIED');return {operation:body.operation,instruction:body.instruction}};
 return {
  admit(caller,key,body){return op(caller,()=>{if(!idOk(key))fail('BAD_REQUEST_KEY');body=cleanBody(body);const digest=sha(body);const old=db.prepare('SELECT * FROM tasks WHERE request_key=?').get(key);if(old){if(old.initial_hash!==digest)fail('REQUEST_CONFLICT');return {task:old,dispatch:false}}const id=randomUUID();db.prepare("INSERT INTO tasks(id,request_key,initial_hash,revision,body_hash,operation,state) VALUES(?,?,?,1,?,?,'admitted')").run(id,key,digest,digest,body.operation);event(id,'admitted',1,{instructionHash:sha(body.instruction)});return {task:row(id),dispatch:true}})},
  bindJob(caller,id,jobId){return op(caller,()=>{const t=task(id);if(!idOk(jobId)||t.state!=='admitted'||t.job_id!==null)fail('JOB_BIND_REJECTED');db.prepare("UPDATE tasks SET job_id=?,state='running' WHERE id=?").run(jobId,id);event(id,'running',t.revision,{jobId});return row(id)})},
  revise(caller,id,revision,body){return op(caller,()=>{const t=task(id);body=cleanBody(body);const h=sha(body);if(t.state!=='running')fail('NOT_RUNNING');if(revision===t.revision){if(h!==t.body_hash)fail('REVISION_CONFLICT');return {task:t,apply:false}}if(revision!==t.revision+1)fail('REVISION_CONFLICT');db.prepare('UPDATE tasks SET revision=?,body_hash=? WHERE id=?').run(revision,h,id);event(id,'revision',revision,{instructionHash:sha(body.instruction)});return {task:row(id),apply:true}})},
  settle(caller,id,jobId,revision,status,result){return op(caller,()=>{const t=task(id);if(!['completed','cancelled','failed'].includes(status)||t.job_id!==jobId||t.revision!==revision)fail('SETTLE_BINDING');if(status==='completed'&&(!result||typeof result!=='object'||typeof result.text!=='string'||!result.text.trim()||result.text.length>16000||result.revision!==revision||result.taskId!==id))fail('RESULT_INVALID');if(status!=='completed'&&result!==null)fail('RESULT_INVALID');const h=sha(result);if(terminal.has(t.state)){if(t.state===status&&t.result_hash===h)return {task:t,applied:false};fail('TERMINAL_CONFLICT')}if(t.state!=='running')fail('NOT_RUNNING');db.prepare('UPDATE tasks SET state=?,result=?,result_hash=? WHERE id=?').run(status,JSON.stringify(result),h,id);event(id,status,revision,{resultHash:h});return {task:row(id),applied:true}})},
  get(caller,id){return op(caller,()=>task(id))},
  byRequest(caller,key){return op(caller,()=>db.prepare('SELECT * FROM tasks WHERE request_key=?').get(key)??null)},
  list(caller){return op(caller,()=>db.prepare('SELECT * FROM tasks ORDER BY rowid').all())},
  claimDelivery(caller,id){return op(caller,()=>{const t=task(id);if(t.state!=='completed'||t.delivery!=='pending')return false;db.prepare("UPDATE tasks SET delivery='claimed' WHERE id=?").run(id);event(id,'delivery_claimed',t.revision);return true})},
  confirmDelivery(caller,id){return op(caller,()=>{const t=task(id);if(t.delivery!=='claimed')fail('DELIVERY_NOT_CLAIMED');db.prepare("UPDATE tasks SET delivery='delivered' WHERE id=?").run(id);event(id,'delivery_confirmed',t.revision);return row(id)})},
  events(caller){return op(caller,()=>db.prepare('SELECT * FROM events ORDER BY seq').all())},
  close(){if(!closed){closed=true;db.close()}}
 };
}
