// Only a supervisor-held, separately sealed recovery directory. No M5 writer.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createCognitionMemoryView} from './cognition-memory-view.mjs';
import {createWitness} from '../../vi-continuity-reentry/src/compaction-witness.mjs';
import {verifyCheckpointExistence} from '../../vi-continuity-reentry/src/host/compaction-observer.mjs';
import {LEDGER_FILE,createReentryLedger} from '../../vi-continuity-reentry/src/reentry-ledger.mjs';
import {LEDGER_SCHEMA,LEDGER_STATE as S,capsuleIdOf} from '../../vi-continuity-reentry/src/contract.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const need=ok=>{if(!ok)throw Error('RECOVERY_UNQUALIFIED')};
const positive=n=>Number.isSafeInteger(n)&&n>0;
export function checkHistory(raw,subjectId){
 if(raw==='')return 0;
 need(raw.endsWith('\n'));
 let seq=0;
 for(const line of raw.slice(0,-1).split('\n')){
  const r=JSON.parse(line);
  need(r.v===1&&r.schema===LEDGER_SCHEMA&&r.subjectId===subjectId&&r.seq===++seq&&
   Object.values(S).includes(r.state)&&((typeof r.compactionId==='string'&&r.compactionId.length>0)||
    (r.compactionId===null&&r.stage==='mount')));
 }
 return seq;
}
export function openJournal({dir,subjectId,sidecarDir,expected}){
 const file=path.join(dir,LEDGER_FILE);
 const inspect=()=>{
  const names=fs.readdirSync(dir);
  need(names.length===1&&names[0]===LEDGER_FILE);
  const st=fs.lstatSync(file);
  need(st.isFile()&&st.nlink===1&&fs.realpathSync(file)===file);
  const bytes=fs.readFileSync(file);
  return {sha:hash(bytes),count:checkHistory(new TextDecoder('utf8',{fatal:true}).decode(bytes),subjectId)};
 };
 const before=inspect();
 need(before.sha===expected);
 const original=createReentryLedger({dir,subjectId,sidecarDir});
 need(original.status().records===before.count);
 let failed=false,committed=before.sha;
 function persist(op){
  need(!failed);
  failed=true;
  need(inspect().sha===committed);
  const r=op();
  need(r.ok);
  const fd=fs.openSync(file,'r+');
  try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  const last=inspect();need(last.count===r.seq);committed=last.sha;
  failed=false;
  return r;
 }
 return Object.freeze({
  has:id=>{need(!failed);return original.has(id)},
  append:r=>{need(!original.has(r.compactionId));return persist(()=>original.append(r))},
  mark:(...args)=>persist(()=>original.mark(...args)),
  seal(){need(!failed);const last=inspect();need(last.sha===committed&&last.count===original.status().records);return last.sha}
 });
}
export function makeRecovery({ctx,agent,subjectId,rootPreset,resolver,sidecar,allowedSessions,
 authority,epoch,ledger,checkpointPredicate,documentAuthority,renewQualification}){
 const session=agent.session,sid=session.id;
 need(allowedSessions.includes(sid)&&positive(epoch)&&typeof checkpointPredicate==='function');
 const selector=createCognitionMemoryView({subjectId,allowedSessions,sourceAuthority:s=>resolver.sessionOwner(s),documentAuthority});
 const witness=createWitness();
 let pending=null,closed=false,fault=false,chain=Promise.resolve(),issued=null,start=null;
 function stamp(){
  try{
   if(closed||fault)return null;
   const a=authority(agent),o=resolver.sessionOwner(sid);
   return a.scope==='owner'&&a.epoch===epoch&&o.ok&&o.subjectId===subjectId&&positive(o.snapshotVersion)&&
    ctx.agents.get(sid)===agent&&ctx.sessions.get(sid)===session&&agent.session===session&&
    ctx.sessionProjections.stateOf(session,'agentPreset')===rootPreset?o.snapshotVersion:null;
  }catch{return null}
 }
 function revision(){
  const h=sidecar.entries().at(-1)?.hash;
  return typeof h==='string'&&/^[a-f0-9]{64}$/.test(h)?h:null;
 }
 function sources(){
  return JSON.stringify(allowedSessions.map(id=>{
   const o=resolver.sessionOwner(id);
   return o?.ok&&o.subjectId===subjectId&&positive(o.snapshotVersion)?o.snapshotVersion:null;
  }));
 }
 function ids(){
  const projection=sidecar.currentSelf();
  need(projection.ok&&projection.subjectId===subjectId);
  return selector.select({view:{projection,revision:revision()},sessionId:sid,query:''}).map(m=>m.id);
 }
 function clear(reason){
  const p=pending;pending=null;issued=null;
  if(p)need(ledger.mark(p.compactionId,S.DELIVERED_UNCONFIRMED,{reason}).ok);
 }
 function valid(){
  if(!pending)return false;
  if(stamp()!==pending.key||sources()!==pending.sources||revision()!==pending.rev||JSON.stringify(ids())!==JSON.stringify(pending.entryIds)){
   clear('STALE');return false;
  }
  return true;
 }
 function receipt(e,turn){
  const m=e.data?.message;
  if(!pending?.text||!positive(turn)||pending.assembled!==turn||e.data?.turn!==turn||!positive(e.seq)||e.seq<=pending.end||
     m?.source?.kind!=='system-prompt'||!Array.isArray(m.source.sections))return;
  const list=m.source.sections.filter(x=>x.name==='deployment:persona-prefix'&&x.state==='active');
  if(list.length!==1||!Number.isSafeInteger(list[0].contentIndex))return;
  const b=m.content?.[list[0].contentIndex];
  if(typeof b?.text!=='string'||b?.type!=='text'||!('\n'+b.text+'\n').includes('\n'+pending.text+'\n'))return;
  need(ledger.mark(pending.compactionId,S.DELIVERED,{deliveredSeq:e.seq}).ok);
  pending=null;
 }
 async function handle(e,key,turn){
  if(closed||fault)return;
  if(!key||stamp()!==key){start=null;clear('STALE');return}
  if(e.type==='turn/start'){if(issued!==turn)issued=null;if(pending&&((pending.text&&turn>pending.assembled)||turn>pending.turn+2))clear('EXPIRED');return}
  if(e.type==='system/message'){if(valid())receipt(e,turn);return}
  if(e.type==='session/end-seed'){start=null;clear('END_SEED');witness.open(e);return}
  const id=e.data?.compactionId;
  if(typeof id!=='string'||!id||!positive(turn)||!positive(e.seq))return;
  if(e.type==='compaction/start'){start={key,id,turn};clear('NEXT');witness.open(e);return}
  if(start?.key!==key||start.id!==id||start.turn!==turn)return;
  if(e.type==='compaction/summary'){witness.open(e);return}
  if(e.type!=='compaction/end')return;
  start=null;
  if(ledger.has(id))return;
  const pre=witness.confirm(e,{allowPending:true});
  if(!pre.pending&&!pre.ok)return;
  const rev=revision();let versions=sources(),qualifiedKey=key;
  if(!rev)return;
  const checkpoint=await verifyCheckpointExistence({sessionId:sid,compactionId:id,
   isCompactCheckpointSource:checkpointPredicate,readSession:s=>ctx.sessionQuery.readSession(s)});
  if(stamp()!==key||sources()!==versions||revision()!==rev||ledger.has(id)||!witness.confirm(e,{checkpoint}).ok)return;
  // Explicitly re-qualify the exact source set in this independent witness
  // resolver. Normal source-window refreshes never mutate this resolver.
  // Every renewal retains the same owner epoch/live agent and exact persisted enrollment.
  if(typeof renewQualification==='function'){
    await renewQualification();
    qualifiedKey=stamp();versions=sources();
    if(!qualifiedKey||revision()!==rev||ledger.has(id)||!witness.confirm(e,{checkpoint}).ok)return;
  }
  witness.reset(id);
  const entryIds=ids(),capsuleId=capsuleIdOf(subjectId,id);
  if(!entryIds.length||stamp()!==qualifiedKey||sources()!==versions||revision()!==rev)return;
  need(ledger.append({compactionId:id,sessionId:sid,endSeq:e.seq,state:S.INJECTED,capsuleId,
   capsuleHash:hash(JSON.stringify(entryIds)).slice(0,16)}).ok);
  pending={compactionId:id,capsuleId,entryIds,rev,key:qualifiedKey,turn,sources:versions,end:e.seq};
 }
 const stop=ctx.on('session/event',(s,e)=>{
  if(closed||fault||s!==session||!['turn/start','system/message','compaction/start','compaction/summary','compaction/end','session/end-seed'].includes(e.type))return;
  const key=stamp(),turn=agent.phase?.turn??agent.phase?.lastTurn;
  chain=chain.then(()=>handle(e,key,turn)).catch(()=>{fault=true;pending=null;issued=null});
 });
 return {port:Object.freeze({
  peek({agent:caller,turn}){
   if(caller!==agent||!positive(turn)||turn!==agent.phase?.turn||!valid()||pending.text||turn<pending.turn||turn>pending.turn+2)return null;
   issued=turn;
   return {compactionId:pending.compactionId,capsuleId:pending.capsuleId,entryIds:[...pending.entryIds]};
  },
  markAssembled({agent:caller,capsuleId,projectionText}){
   if(caller!==agent||!positive(issued)||agent.phase?.turn!==issued||!valid()||pending.text||
    capsuleId!==pending.capsuleId||typeof projectionText!=='string'||!projectionText.split('\n').includes('vi-reentry-capsule:'+capsuleId))return {ok:false};
   need(ledger.mark(pending.compactionId,S.ASSEMBLED).ok);
   pending.text=projectionText;pending.assembled=issued;issued=null;return {ok:true};
  }
 }),async whenIdle(){await chain;need(!fault&&!closed)},
 dispose(){if(!closed){closed=true;stop();try{clear('DISPOSE')}finally{selector.dispose()}}}};
}
