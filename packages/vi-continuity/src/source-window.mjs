import {createHash} from 'node:crypto';
import {completedHandoff} from './completed-handoff.mjs';
export const sha256=value=>createHash('sha256').update(value).digest('hex');
const stop=code=>{throw Error(code);};
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const sourceTypes=new Map([['user/message','user'],['assistant/message','assistant']]);
/** Turn identities are session-qualified; bare seq is valid only for that window's own session. */
export function sourceTurn(window,record){
  if(!record||typeof record.sessionId!=='string')return null;
  const qualified=window.turnOfRecord?.[record.id];
  if(integer(qualified))return {sessionId:record.sessionId,turn:qualified};
  const sessions=new Set((window.records??[]).map(r=>r.sessionId));
  const own=window.point?.sessionId??(sessions.size===1?[...sessions][0]:null);
  const value=record.sessionId===own?window.turnOfSeq?.[record.seq]:null;
  return integer(value)?{sessionId:record.sessionId,turn:value}:null;
}

/** Only plain visible message text. Old prompts, tools, reasoning and injected contexts stay out. */
export function visibleMessage(event,decodeAssistant){
  const role=sourceTypes.get(event?.type);
  if(!role)return null;
  if(role==='user'&&event.data?.source?.kind!=='user')return null;
  const blocks=role==='assistant'&&typeof decodeAssistant==='function'?decodeAssistant(event):event.data?.content;
  if(!Array.isArray(blocks))return null;
  const text=blocks.filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n');
  return text?{role,text}:null;
}

/** Captures an explicit session's immutable logical-event frontier, using the official query port. */
export function createSourceWindow({subjectId,allowedSessions,resolver,getSession,readSession,decodeAssistant,
  maxRecords=160,maxCharacters=24000,maxItemCharacters=2500}={}){
  if(typeof subjectId!=='string'||!subjectId||!Array.isArray(allowedSessions)||!allowedSessions.length
    ||!resolver||typeof resolver.verify!=='function'||typeof resolver.sessionOwner!=='function'
    ||typeof getSession!=='function'||typeof readSession!=='function')stop('SOURCE_CONFIG');
  for(const n of [maxRecords,maxCharacters,maxItemCharacters])if(!Number.isSafeInteger(n)||n<1)stop('SOURCE_BUDGET');
  const allowed=new Set(allowedSessions);
  return {assertCurrent(window){
    const point=window?.point,owner=resolver.sessionOwner(point?.sessionId);
    if(!allowed.has(point?.sessionId)||!owner?.ok||owner.subjectId!==subjectId||owner.snapshotVersion!==point.qualificationVersion)stop('SOURCE_BINDING_CHANGED');
  },async capture({sessionId,throughSeq,signal}={}){
    signal?.throwIfAborted();
    if(!allowed.has(sessionId))stop('SOURCE_SESSION_NOT_ALLOWED');
    const qualification=await resolver.verify(sessionId,{expectSubjectId:subjectId});
    if(!qualification?.ok)stop('SOURCE_UNQUALIFIED');
    const owner=resolver.sessionOwner(sessionId);
    if(!owner?.ok||owner.subjectId!==subjectId||!integer(owner.snapshotVersion)||owner.snapshotVersion===0)stop('SOURCE_OWNER');
    const live=getSession(sessionId);
    const snapshot=live&&typeof live.snapshotEvents==='function'
      ?{session:live.header,events:live.snapshotEvents()}:await readSession(sessionId,{signal});
    signal?.throwIfAborted();
    const after=resolver.sessionOwner(sessionId);
    if(!after?.ok||after.subjectId!==subjectId||after.snapshotVersion!==owner.snapshotVersion)stop('SOURCE_BINDING_CHANGED');
    if(snapshot?.session?.id!==sessionId||!Array.isArray(snapshot.events))stop('SOURCE_HOST_SHAPE');
    const events=snapshot.events;
    if(events.some((e,i)=>!integer(e.seq)||(i>0&&e.seq<=events[i-1].seq)))stop('SOURCE_SEQUENCE');
    const actualMax=events.at(-1)?.seq??-1;
    if(throughSeq!==undefined&&(!integer(throughSeq)||throughSeq>actualMax))stop('SOURCE_FRONTIER');
    const maxSequence=throughSeq??actualMax;
    const available=events.filter(e=>e.seq<=maxSequence).map(e=>({event:e,message:visibleMessage(e,decodeAssistant)})).filter(x=>x.message);
    const selected=[];let characters=0,omitted=0;
    for(const {event,message}of available.toReversed()){
      if(selected.length>=maxRecords){omitted++;continue;}
      const text=message.text.slice(0,maxItemCharacters);
      if(characters+text.length>maxCharacters){omitted++;continue;}
      selected.push({id:`${sessionId}:${event.seq}`,subjectId,sessionId,seq:event.seq,type:event.type,role:message.role,
        text,textSha256:sha256(message.text),truncated:text.length!==message.text.length});characters+=text.length;
    }
    selected.reverse();
    // Turn ownership rides beside the records, never inside them: the archive
    // digest must keep matching records written before this field existed.
    const turnOfSeq={};let currentTurn=null;
    for(const e of events){if(e.seq>maxSequence)break;
      if(e.type==='turn/start'&&Number.isSafeInteger(e.data?.turn))currentTurn=e.data.turn;
      if(currentTurn!==null)turnOfSeq[e.seq]=currentTurn;}
    const turnOfRecord=Object.fromEntries(selected.filter(r=>integer(turnOfSeq[r.seq])).map(r=>[r.id,turnOfSeq[r.seq]]));
    const point={subjectId,sessionId,maxSequence,qualificationVersion:owner.snapshotVersion};
    const handoff=completedHandoff(events,{sessionId,throughSeq:maxSequence,decodeAssistant});
    return {schema:'vi-continuity-source-window/1',point,records:selected,omitted,characters,handoff,turnOfSeq,turnOfRecord,
      sha256:sha256(JSON.stringify({point,records:selected,handoff}))};
  }};
}
