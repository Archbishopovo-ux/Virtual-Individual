import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createFreshSessionAuthority} from '../../../vi-continuity/src/fresh-session-authority.mjs';
import {createObservationPump} from './initiative-observation-pump.mjs';
import {createAutonomousInitiativePort,createDurableInitiativeClaim} from './rc2-autonomous-initiative-port.mjs';
import {createReleaseBook} from './initiative-release-book.mjs';

// Explicit local owner policy. No timer, claim or provider request by default.
export function validateInitiativePolicy(p){
 if(p==null||p.enabled===false)return null;
 if(p.enabled!==true||typeof p.quiet!=='boolean'||typeof p.focus!=='boolean'||!Number.isSafeInteger(p.idleMs)||p.idleMs<1000||p.idleMs>86400000)throw Error('VI_INITIATIVE_POLICY');
 return Object.freeze({enabled:true,quiet:p.quiet,focus:p.focus,idleMs:p.idleMs});
}
export function observationFromEvents(events,at,policy){
 if(!policy||policy.quiet||policy.focus||!Array.isArray(events)||!Number.isSafeInteger(at)||at<=0)return null;
 const h=events.findLast(e=>e.type==='user/message'&&e.data?.source?.kind==='user');
 if(!h||!Number.isSafeInteger(h.seq)||h.seq<1||!Number.isSafeInteger(h.time)||h.time<=0||h.time>at||at-h.time<policy.idleMs)return null;
 const start=events.findLast(e=>e.type==='turn/start'&&e.seq<h.seq);
 const end=events.find(e=>e.type==='turn/end'&&e.seq>h.seq&&e.data?.turn===start?.data?.turn);
 if(!start||!end||end.data?.reason?.kind!=='completed')return null;
 // A single observation per completed human baseline, even across cold restarts.
 return {kind:'initiative-observation',baseline:'human-'+h.seq,humanSeq:h.seq,facts:{at,lastHumanAt:h.time,quiet:false,focus:false}};
}
function carrier(){
 const entry=process.env.VI_DSH_PACKAGE_JSON;
 if(!entry||!path.isAbsolute(entry))throw Error('VI_INITIATIVE_CARRIER');
 const req=createRequire(entry),cli=JSON.parse(fs.readFileSync(entry,'utf8')),llm=req('@deepseek-ai/dsh-llm/package.json');
 const sha=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
 if(cli.name!=='@deepseek-ai/dsh'||cli.version!=='0.4.1-alpha.1'||llm.version!==cli.version||
 sha(entry)!=='09acc8f5d50bf8a0a19dbb5789bd3451c377945d920d40d4b16a7502d5cbd305'||sha(req.resolve('@deepseek-ai/dsh-llm/package.json'))!=='582526ebf00276bbffa02c127dea11fbf57c6407179bf63ccf4de924afbc0626')throw Error('VI_INITIATIVE_CARRIER_PIN');
 return req('@deepseek-ai/dsh-llm/message').createUserMessage;
}
function safeDir(root,name){
 const dir=path.join(root,name);fs.mkdirSync(dir,{recursive:true});
 const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(dir)!==dir)throw Error('VI_INITIATIVE_DIRECTORY');
 return dir;
}
export function createFreshInitiative({ctx,root,principalPath,sessionId,trustedCwd,policy:raw,eligible,identityProbe,draining,log}){
 const policy=validateInitiativePolicy(raw);
 if(!policy)return null;
 if(typeof ctx.tools?.guard!=='function'||typeof ctx.get('sessionQuery')?.readEvent!=='function')throw Error('VI_INITIATIVE_GUARD_REQUIRED');
 const make=carrier(),query=ctx.get('sessionQuery'),authority=createFreshSessionAuthority({ctx,principalPath,ownerSession:sessionId,rootPreset:'vi-active',trustedCwd});
 const claim=createDurableInitiativeClaim(safeDir(root,'initiative-claims')),book=createReleaseBook(safeDir(root,'initiative-releases'));
 const epoch=randomUUID(),claims=new WeakMap();
 let active=null,latestHuman=null,disposed=false;
 const getAgent=()=>ctx.agents.get(sessionId);
 const binding=()=>{
  const a=getAgent(),who=identityProbe(),q=authority.authority(a);
  return !disposed&&!draining()&&who&&eligible(a)&&q.scope==='owner'?who.digest+':'+who.individualDigest+':'+q.epoch:null;
 };
 const scope=()=>{
  const key=binding();
  return active&&key&&key===active.binding&&latestHuman===active.humanSeq?{enabled:true,owner:true,toolsSuppressed:true,projectionGated:true,sessionId,binding:key,baseline:active.baseline,hostEpoch:epoch}:{enabled:false};
 };
 const onEvent=ctx.on('session/event',(s,e)=>{if(s.id===sessionId&&e.type==='user/message'&&e.data?.source?.kind==='user')latestHuman=e.seq;},{global:true});
 const claimMessage=(agent,message,turn)=>{
  if(message?.source?.kind!=='vi-initiative')return false;
  // Even unexpected initiative sources lose all tools. Only the registered exact input may project.
  const valid=scope().enabled===true&&agent===getAgent()&&message.id===active.inputId&&message.source.hostEpoch===epoch;
  claims.set(agent,{id:message.id,turn,valid,facts:valid?active.facts:null});return true;
 };
 const guarded=agent=>{const c=claims.get(agent);return !!c&&c.turn===agent?.phase?.turn;};
 const releasePre=ctx.on('tools/pre-execute',(exec,next)=>guarded(exec.agent)?{kind:'deny',reason:'Initiative observation is dialogue-only'}:next(),{global:true,prepend:true});
 const releaseFinal=ctx.tools.guard(exec=>guarded(exec.agent)?{reason:'Initiative observation is dialogue-only',info:{name:'ViInitiativeGuard',code:'VI_INITIATIVE_TOOL_DENIED'}}:undefined);
 const settlement=async({sessionId:sid,inputId})=>{
  const c=claims.get(getAgent());if(sid!==sessionId||!c?.valid||c.id!==inputId)return null;
  const events=(await query.readSession(sid)).events;
  const start=events.find(e=>e.type==='turn/start'&&e.data?.turn===c.turn),end=events.find(e=>e.type==='turn/end'&&e.data?.turn===c.turn);
  if(!start||!end||end.data?.reason?.kind!=='completed')return null;
  const during=events.filter(e=>e.seq>start.seq&&e.seq<end.seq),
   input=during.find(e=>e.type==='user/message'&&e.data?.source?.kind==='vi-initiative'&&e.data.id===inputId),
   out=during.findLast(e=>e.type==='assistant/message');
  if(!input||!out||input.data.source.hostEpoch!==epoch||input.seq>=out.seq||out.data?.message?.source?.kind!=='model'||out.data?.interrupted||
     !out.data.message.id||!Array.isArray(out.data.message.content)||out.data.message.content.some(p=>!['text','reasoning'].includes(p?.type))||
     during.some(e=>e.type==='user/message'&&e!==input&&['vi-initiative','user','user-rpc'].includes(e.data?.source?.kind)))return null;
  for(const e of [input,end,out]){const t=(await query.readEvent({sessionId:sid,seq:e.seq})).target;if(t?.seq!==e.seq||t.type!==e.type)return null;}
  return {sessionId:sid,inputId,turn:c.turn,assistantId:out.data.message.id,sourceKind:'vi-initiative',turnKind:'completed',assistantRole:out.data.message.role,visible:true,toolCalls:during.filter(e=>e.type==='tool/call').length,text:out.data.message.content.filter(v=>v.type==='text').map(v=>v.text).join(''),sequence:out.seq};
 };
 const send=createAutonomousInitiativePort({readEligibility:scope,getAgent:id=>ctx.agents.get(id),claim,createUserMessage:args=>{
  const m=make(args);if(!active||!m.id)throw Error('VI_INITIATIVE_INPUT');active.inputId=m.id;return m;
 },flush:s=>ctx.sessions.flush(s),readSettlement:settlement,publish:e=>book.publish(e)});
 const pump=createObservationPump({sampleMs:1000,intervalMs:1000,readObservation:async()=>{
  const key=binding(),a=getAgent();if(!key||a.status!=='idle'||a.inbox?.hasPending!==false)return null;
  const events=(await query.readSession(sessionId)).events,o=observationFromEvents(events,Date.now(),policy);
  if(!o||binding()!==key||a.status!=='idle'||a.inbox?.hasPending!==false||(latestHuman!==null&&latestHuman!==o.humanSeq))return null;
  latestHuman=o.humanSeq;return {...o,binding:key};
 },observe:async o=>{
  active={...o,inputId:null};try{const status=await send(o);if(status!=='claimed')log({event:'VI_INITIATIVE_OUTCOME',status,humanSeq:o.humanSeq});return status;}
  finally{active=null;}
 },onError:e=>log({event:'VI_INITIATIVE_ERROR',code:e?.name??'Error'})});
 pump.start();
 return {claimMessage,forTurn(agent,turn){const c=claims.get(agent);if(c?.turn!==turn)return null;return {...c,valid:c.valid&&scope().enabled===true};},
 dispose(){disposed=true;active=null;pump.stop();onEvent();releasePre();releaseFinal();}};
}
