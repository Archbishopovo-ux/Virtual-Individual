// VI generic independent runtime; neutral user-created persona only. No original individual state, relation, media or policy.
import {appendFileSync,closeSync,fsyncSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,writeFileSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,join,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {effectivePreset} from './effective-preset.mjs';
import {createCoreClient} from './core-client.mjs';
import {createHostCognitionPort} from '../../vi-continuity/src/cognition-channel.mjs';
import {projectCognitiveView} from './cognitive-view.mjs';
import {projectLanguageContract} from './subject-language.mjs';
import {deriveSubjectTemporal,renderSubjectTemporal,subjectTimeZone} from './subject-temporal.mjs';
import {subjectBaseline,projectSubjectBaseline,SUBJECT_CONTEXT_CONTRACT} from './subject-context.mjs';
import {installFreshMainbrain} from './fresh-mainbrain-tools.mjs';
import {readFreshMediaConfig} from './fresh-media-config.mjs';
import {mountMediaWorker,MEDIA_REQUEST_INSTRUCTION} from './media-worker.mjs';
import {replyDepthProjection} from './reply-depth.mjs';
import {createFreshInitiative} from './initiative/fresh-initiative.mjs';
function cognitionSnapshotKey(view){
  try{
    if(!view)return null;
    const fields=[view.schema,view.subjectId,view.sessionId,view.scope,view.authorityEpoch,
      view.memoryRevision,view.turn,view.querySha256,view.cues,view.memories,view.recovery,view.adoptions];
    if(view.schema==='vi-cognition-view/4'){
      // Effective edge strength decays between reads. Core displays the
      // ordered link text, not its score, so compare content and graph revision.
      const links=view.associativeLinks?.map(({id,statement,source})=>({id,statement,source}));
      fields.push(view.episodes,links,view.episodeRevision,view.associationRevision);
    }
    const json=JSON.stringify(fields);
    return Buffer.byteLength(json,'utf8')<=16384?hash(json):null;
  }catch{return null;}
}
export const name='vi-generic-core-bridge';
export const inject=['systemPrompt','agents','sessions','sessionProjections','tools','sessionQuery','attachments','subagents'];
const hash=s=>createHash('sha256').update(s).digest('hex');
const SINGLE_PRINCIPAL='local-single-principal';

const TURN_PENDING_SCHEMA='vi-core-turn-pending/1';
const COMPLETION_RETRY_BASE_MS=150;
const COMPLETION_RETRY_MAX_MS=5000;

/** Bounded trusted turn registry (pure, exported for isolated negative tests).
 * Key is (sessionId, turn); principal digest is checked at cancel/complete time.
 * Assembly records the current projection digest; only Host `turn/end` with
 * `reason.kind === "completed"` may move the entry into a recoverable pending
 * completion. The pending entry keeps the same principal, projection and
 * receipt candidate until Core confirms a durable commit; transient submit
 * failures and replay re-send that same candidate. */
export function createCancelTurnRegistry({cap=64}={}){
  const registered=new Map(),pending=new Map(),settled=new Map();
  const key=(sid,turn)=>`${sid}\u0000${turn}`;
  const trim=map=>{while(map.size>cap)map.delete(map.keys().next().value);};
  const pendingInfo=entry=>({sessionId:entry.sessionId,turn:entry.turn,principalDigest:entry.principalDigest,
    projectionSha256:entry.projectionSha256,candidate:entry.candidate,
    eventSeq:entry.eventSeq??null,eventTime:entry.eventTime??null,createdAt:entry.createdAt??null});
  const principalMatches=(entry,currentDigest,identityRequired)=>
    !(identityRequired&&(currentDigest==='unavailable'||entry.principalDigest==='unavailable'
      ||entry.principalDigest==='conflict'||entry.principalDigest!==currentDigest));
  return {
    remember(sid,turn,principalDigest){
      if(typeof sid!=='string'||!Number.isSafeInteger(turn)||turn<1)return false;
      for(const [k,entry]of registered)if(entry.sid===sid&&entry.turn!==turn)registered.delete(k);
      registered.set(key(sid,turn),{sid,turn,principalDigest,projectionSha256:null,at:Date.now()});
      trim(registered);return true;
    },
    recordProjection(sid,turn,projectionSha256){
      if(typeof projectionSha256!=='string'||!/^[0-9a-f]{64}$/.test(projectionSha256))return false;
      const r=registered.get(key(sid,turn));
      if(!r)return false;
      r.projectionSha256=projectionSha256;r.projectedAt=Date.now();return true;
    },
    finish(sid,turn){const k=key(sid,turn),had=registered.delete(k);return had;},
    takeForCancel(sid,turn,currentDigest,{identityRequired=false}={}){
      const k=key(sid,turn),r=registered.get(k);
      if(!r)return {decision:(pending.has(k)||settled.has(k))?'replay':'skipped',remaining:registered.size};
      if(!principalMatches(r,currentDigest,identityRequired)){
        registered.delete(k);return {decision:'refused',reason:'PRINCIPAL_MISMATCH',remaining:registered.size};
      }
      registered.delete(k);settled.set(k,{sid,turn,kind:'cancel',at:Date.now()});trim(settled);
      return {decision:'dispatch',remaining:registered.size};
    },
    takeForComplete(sid,turn,currentDigest,{identityRequired=false,makeCandidate=null,eventSeq=null,eventTime=null}={}){
      const k=key(sid,turn);
      if(settled.has(k))return {decision:'replay',remaining:registered.size,pending:pending.size};
      const existingPending=pending.get(k);
      if(existingPending){
        if(!principalMatches(existingPending,currentDigest,identityRequired))
          return {decision:'refused',reason:'PRINCIPAL_MISMATCH',remaining:registered.size,pending:pending.size};
        return {decision:'dispatch',retry:true,...pendingInfo(existingPending),remaining:registered.size,pending:pending.size};
      }
      const r=registered.get(k);
      if(!r)return {decision:'skipped',remaining:registered.size,pending:pending.size};
      if(!principalMatches(r,currentDigest,identityRequired)){
        registered.delete(k);return {decision:'refused',reason:'PRINCIPAL_MISMATCH',remaining:registered.size,pending:pending.size};
      }
      if(typeof r.projectionSha256!=='string'||!/^[0-9a-f]{64}$/.test(r.projectionSha256)){
        registered.delete(k);return {decision:'refused',reason:'PROJECTION_NOT_RECORDED',remaining:registered.size,pending:pending.size};
      }
      const info={sessionId:sid,turn,principalDigest:r.principalDigest,projectionSha256:r.projectionSha256,
        eventSeq:Number.isSafeInteger(eventSeq)?eventSeq:null,eventTime:Number.isFinite(eventTime)?eventTime:null};
      let candidate=null;
      try{candidate=typeof makeCandidate==='function'?makeCandidate(info):null;}catch{candidate=null;}
      if(typeof candidate!=='string'||!candidate.trim()||Buffer.byteLength(candidate,'utf8')>32768){
        registered.delete(k);return {decision:'refused',reason:'CANDIDATE_INVALID',remaining:registered.size,pending:pending.size};
      }
      if(pending.size>=cap)return {decision:'refused',reason:'PENDING_CAPACITY',remaining:registered.size,pending:pending.size};
      registered.delete(k);
      const entry={...info,candidate,createdAt:Date.now()};
      pending.set(k,entry);
      return {decision:'dispatch',retry:false,...pendingInfo(entry),remaining:registered.size,pending:pending.size};
    },
    confirmComplete(sid,turn){
      const k=key(sid,turn);
      if(!pending.has(k))return false;
      pending.delete(k);settled.set(k,{sid,turn,kind:'committed',at:Date.now()});trim(settled);return true;
    },
    rejectComplete(sid,turn){
      const k=key(sid,turn);
      if(!pending.has(k))return false;
      pending.delete(k);settled.set(k,{sid,turn,kind:'rejected',at:Date.now()});trim(settled);return true;
    },
    restorePending(entry){
      if(!entry||typeof entry!=='object')return false;
      const sid=entry.sessionId,turn=entry.turn;
      if(typeof sid!=='string'||!sid||sid.length>1024||!Number.isSafeInteger(turn)||turn<1)return false;
      const k=key(sid,turn);
      if(registered.has(k)||pending.has(k)||settled.has(k)||pending.size>=cap)return false;
      pending.set(k,{sessionId:sid,turn,principalDigest:entry.principalDigest,projectionSha256:entry.projectionSha256,
        candidate:entry.candidate,eventSeq:Number.isSafeInteger(entry.eventSeq)?entry.eventSeq:null,
        eventTime:Number.isFinite(entry.eventTime)?entry.eventTime:null,
        createdAt:Number.isFinite(entry.createdAt)?entry.createdAt:Date.now()});
      return true;
    },
    listPending(){return [...pending.values()].map(pendingInfo);},
    pendingCount(){return pending.size;},
    cleanupSession(sid){for(const [k,entry]of registered)if(entry.sid===sid)registered.delete(k);},
    cleanupAll(){const remaining=registered.size;registered.clear();settled.clear();return remaining;},
    inFlightCount(){return registered.size;},
    size(){return registered.size+pending.size;},
  };
}

export function validPendingCompletion(entry){
  if(!entry||typeof entry!=='object')return false;
  const {sessionId,turn,principalDigest,projectionSha256,candidate}=entry;
  if(typeof sessionId!=='string'||!sessionId||sessionId.length>1024)return false;
  if(!Number.isSafeInteger(turn)||turn<1)return false;
  if(typeof principalDigest!=='string'||!principalDigest||principalDigest.length>256)return false;
  if(typeof projectionSha256!=='string'||!/^[0-9a-f]{64}$/.test(projectionSha256))return false;
  if(typeof candidate!=='string'||!candidate.trim()||Buffer.byteLength(candidate,'utf8')>32768)return false;
  try{
    const c=JSON.parse(candidate);
    if(c?.schema!=='vi-core-turn-receipt/1'||c?.source!=='rc2-session-event:turn/end:completed')return false;
    if(c.turn!==turn||c.principalDigest!==principalDigest||c.projectionSha256!==projectionSha256)return false;
    if(c.sessionKey!==hash(sessionId).slice(0,24))return false;
  }catch{return false;}
  return true;
}

/** Atomic local outbox for accepted-but-unconfirmed completions. The file is
 * private to this bridge (mode 0600), bounded by the same cap, and written
 * before /complete is sent. An entry is removed only after Core confirms the
 * durable commit. */
export function createTurnPendingStore(file,{cap=64}={}){
  if(typeof file!=='string'||!file)return null;
  const copy=entry=>({sessionId:entry.sessionId,turn:entry.turn,principalDigest:entry.principalDigest,
    projectionSha256:entry.projectionSha256,candidate:entry.candidate,
    eventSeq:Number.isSafeInteger(entry.eventSeq)?entry.eventSeq:null,
    eventTime:Number.isFinite(entry.eventTime)?entry.eventTime:null,
    createdAt:Number.isFinite(entry.createdAt)?entry.createdAt:null});
  return {
    file,
    load(){
      let raw;
      try{raw=readFileSync(file,'utf8');}
      catch(error){return error?.code==='ENOENT'?{entries:[],dropped:0,missing:true}:{entries:[],dropped:0,error:'CORE_TURN_PENDING_READ_FAILED'};}
      try{
        const parsed=JSON.parse(raw);
        if(parsed?.schema!==TURN_PENDING_SCHEMA||!Array.isArray(parsed.entries))
          return {entries:[],dropped:0,error:'CORE_TURN_PENDING_SCHEMA'};
        const entries=[];
        for(const entry of parsed.entries){
          if(entries.length<cap&&validPendingCompletion(entry))entries.push(copy(entry));
        }
        return {entries,dropped:Math.max(0,parsed.entries.length-entries.length)};
      }catch{return {entries:[],dropped:0,error:'CORE_TURN_PENDING_CORRUPT'};}
    },
    save(entries){
      const tmp=`${file}.tmp-${process.pid}`;
      const data=JSON.stringify({schema:TURN_PENDING_SCHEMA,updatedAt:new Date().toISOString(),
        entries:entries.slice(0,cap).filter(validPendingCompletion).map(copy)});
      const fd=openSync(tmp,'w',0o600);
      try{writeFileSync(fd,data,'utf8');fsyncSync(fd);}finally{closeSync(fd);}
      renameSync(tmp,file);
      try{const dfd=openSync(dirname(file),'r');try{fsyncSync(dfd);}finally{closeSync(dfd);}}catch{/* Windows directory fsync is best-effort. */}
    },
  };
}
export function completionDrainSucceeded({inFlight,pending,recoverable,terminalRejections}) {
  return inFlight===0&&terminalRejections.length===0&&recoverable===pending;
}

export function apply(ctx,config={}){
 const required=['coreStateFile','principalPath','contentRoot','diagnosticsPath','turnPendingFile','turnShutdownReportFile','turnDrainRequestFile'];
 if(required.some(k=>typeof config[k]!=='string'||!config[k])||config.preset!=='vi-active'||config.guestIsolation!==true)throw Error('VI_EXPLICIT_BOUND_CONFIG');
 const root=realpathSync.native(config.contentRoot), principalPath=realpathSync.native(config.principalPath);
 if(dirname(principalPath)!==root)throw Error('VI_ROOT_BINDING');
 const log=value=>{try{appendFileSync(config.diagnosticsPath,JSON.stringify(value)+'\n');return true}catch{return false}};
 const readIndividual=()=>{const p=join(root,'individual.json'),st=lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16384||realpathSync.native(p)!==p)throw Error('VI_INDIVIDUAL_SOURCE_DENIED');return readFileSync(p);};
 const readBound=()=>{try{
  const raw=readFileSync(principalPath),p=JSON.parse(raw),b=JSON.parse(readFileSync(join(root,'identity-sessions.json'),'utf8'));
  const sessionId=b?.sessions?.owner; const marker=JSON.parse(readFileSync(join(root,'creation.complete'),'utf8')), individualRaw=readIndividual(), individual=JSON.parse(individualRaw); if(marker.schema!=='vi-individual-created/1'||individual.schema!=='vi-individual/1'||marker.id!==individual.id||marker.sessionId!==sessionId||individual.sessionId!==sessionId)return null;
  if(p.schema!=='vi-principal/v2'||p.version!==2||p.identityId!=='owner'||p.role!=='owner'||b.schema!=='vi-identity-sessions/v1'||typeof sessionId!=='string'||!sessionId||b.sessions.guest===sessionId)return null;
  return {digest:hash(raw),individualDigest:hash(individualRaw),sessionId,language:projectLanguageContract(individual.responseLanguage),timeZone:subjectTimeZone(individual.timeZone),baseline:subjectBaseline(individual.baseline)};
 }catch{return null}};
 const pinned=readBound();if(!pinned)throw Error('VI_OWNER_BINDING_REQUIRED');
 const mediaConfig=readFreshMediaConfig(root,config.media,{sessionId:pinned.sessionId,principalDigest:pinned.digest});
 const identityProbe=()=>{const p=readBound();return p?.digest===pinned.digest&&p.individualDigest===pinned.individualDigest&&p.sessionId===pinned.sessionId?p:null};
 const probeDigest=()=>identityProbe()?.digest??'unavailable';
 const eligible=agent=>identityProbe()&&agent?.session?.id===pinned.sessionId&&ctx.agents.get(pinned.sessionId)===agent&&ctx.sessions.get(pinned.sessionId)===agent.session&&effectivePreset(ctx,agent)==='vi-active'&&agent.session.header?.parentSession===undefined&&agent.session.header?.origin!=='subagent';
 const persona=()=>['SOUL.md','VOICE.md','HOME.md'].map(f=>{const p=join(root,f),st=lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>32768||realpathSync.native(p)!==p)throw Error('VI_PERSONA_SOURCE_DENIED');return readFileSync(p,'utf8')}).join('\n');
 return ctx.effect(()=>{
  const disposers=[],claimed=new WeakMap();
    const cognition=config.cognitionEnabled===true?(config.cognitionSubjectId===basename(root)?createHostCognitionPort(ctx,{subjectId:config.cognitionSubjectId}):null):null;
    if(config.cognitionEnabled===true&&!cognition)throw Error('VI_COGNITION_SUBJECT');
    if(cognition)disposers.push(()=>cognition.dispose());
  const client=createCoreClient({stateFile:config.coreStateFile,timeoutMs:config.coreTimeoutMs});
  disposers.push(()=>client.close());
  const turnCompletionEnabled=true;
  const initiative=createFreshInitiative({ctx,root,principalPath,sessionId:pinned.sessionId,trustedCwd:config.initiativeTrustedCwd,policy:config.initiative,eligible,identityProbe,draining:()=>completionDraining||completionDisposed,log});
  if(initiative)disposers.push(()=>initiative.dispose());
  const rootAgent=agent=>!!agent&&effectivePreset(ctx,agent)==='vi-active'&&agent.session?.header?.parentSession===undefined&&agent.session?.header?.origin!=='subagent';
  const humanClaim=agent=>{const c=claimed.get(agent);return !!c&&c.turn===agent?.phase?.turn&&c.digest===probeDigest()&&eligible(agent)};
  const media=mediaConfig?mountMediaWorker(ctx,{parentPtc:true,catalog:mediaConfig.catalog,workerPreset:'vi-media-worker',workerAgentOptions:mediaConfig.workerAgentOptions,isMain:humanClaim,authorize:agent=>humanClaim(agent)&&!completionDraining&&!completionDisposed?probeDigest():null}):null;
  if(media)disposers.push(()=>media.dispose());
  const mainbrain=installFreshMainbrain(ctx,{isRoot:rootAgent,eligible,claimedHuman:humanClaim,isInitiative:agent=>!!initiative?.forTurn(agent,agent?.phase?.turn),log});
  disposers.push(()=>mainbrain.dispose());
  disposers.push(ctx.on('agent/inbox/claimed',({agent,message,turn}={})=>{
   if(!Number.isSafeInteger(turn)||turn<1||agent?.phase?.turn!==turn)return;
   if(initiative?.claimMessage(agent,message,turn)){claimed.delete(agent);mainbrain.claim(agent);return;}
   if(!eligible(agent)||message?.source?.kind!=='user')return;
   const txt=(message.content??[]).filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n').slice(0,8192);
   const prior=claimed.get(agent);claimed.set(agent,{turn,digest:probeDigest(),text:prior?.turn===turn?(prior.text+'\n'+txt).slice(-8192):txt});
   if(media)media.offer(agent,turn,mediaConfig.file);
   mainbrain.claim(agent);
  }));
      const cancelTurns=createCancelTurnRegistry({cap:64});
      const rememberTurn=(sid,turn,principalDigest)=>cancelTurns.remember(sid,turn,principalDigest);
      const recordProjection=(sid,turn,projectionSha256)=>cancelTurns.recordProjection(sid,turn,projectionSha256);
      const currentPrincipalDigest=()=>identityProbe===null?SINGLE_PRINCIPAL:probeDigest();
      const completionJournalFile=turnCompletionEnabled
        ?(typeof config.turnPendingFile==='string'&&config.turnPendingFile
            ?config.turnPendingFile
            :typeof config.coreStateFile==='string'&&config.coreStateFile?`${config.coreStateFile}.turn-pending.json`:null)
        :null;
      const completionStore=completionJournalFile===null?null:createTurnPendingStore(completionJournalFile,{cap:64});
      const drainCfgRaw=Number(config.turnDrainMs);
      const completionDrainMs=turnCompletionEnabled&&Number.isFinite(drainCfgRaw)&&drainCfgRaw>=0
        ?Math.min(4000,Math.floor(drainCfgRaw)):2500;
      const completionCoreStateFile=typeof config.coreStateFile==='string'&&config.coreStateFile?config.coreStateFile:null;
      const completionShutdownReportFile=turnCompletionEnabled
        ?(typeof config.turnShutdownReportFile==='string'&&config.turnShutdownReportFile
            ?config.turnShutdownReportFile
            :completionCoreStateFile?`${completionCoreStateFile}.turn-shutdown.json`
            :completionJournalFile?`${completionJournalFile}.shutdown.json`:null)
        :null;
      const completionDrainRequestFile=turnCompletionEnabled
        ?(typeof config.turnDrainRequestFile==='string'&&config.turnDrainRequestFile
            ?config.turnDrainRequestFile
            :completionShutdownReportFile
              ?(completionShutdownReportFile.endsWith('.json')
                ?completionShutdownReportFile.slice(0,-5)+'.request'
                :`${completionShutdownReportFile}.request`)
              :null)
        :null;
      let completionDisposed=false,completionDraining=false,completionDrainPromise=null;
      const completionDrainTerminalRejections=[];
      const completionTimers=new Map(),completionInflight=new Set(),completionAttempts=new Map();
      const attestedKeys=new Set(),legacyAttestUnsupported=new Set();
      const persistedPendingKeys=new Set(),waitingForPersistence=new Map();
      let completionPersistTimer=null,completionPersistAttempts=0;
      const pendingKey=(sid,turn)=>`${sid}\u0000${turn}`;
      const flushPendingJournal=({reason='SAVE',candidateSha256=null,dispatchWaiting=true}={})=>{
        if(!completionStore){
          const list=cancelTurns.listPending();
          for(const e of list)persistedPendingKeys.add(pendingKey(e.sessionId,e.turn));
          const queued=[...waitingForPersistence.values()];
          waitingForPersistence.clear();
          if(dispatchWaiting&&!completionDisposed)for(const {entry,retry} of queued)dispatchCompletion(entry,{retry});
          return true;
        }
        const list=cancelTurns.listPending();
        const attempt=completionPersistAttempts+1;
        try{
          completionStore.save(list);
          completionPersistAttempts=0;
          if(completionPersistTimer){clearTimeout(completionPersistTimer);completionPersistTimer=null;}
          const live=new Set();
          for(const e of list){const k=pendingKey(e.sessionId,e.turn);live.add(k);persistedPendingKeys.add(k);}
          for(const k of [...persistedPendingKeys])if(!live.has(k))persistedPendingKeys.delete(k);
          if(attempt>1)log({event:'CORE_TURN_PENDING_PERSIST_RECOVERED',at:new Date().toISOString(),
            reason,attempt,pending:list.length,candidateSha256});
          if(dispatchWaiting&&!completionDisposed){
            for(const [k,queued] of [...waitingForPersistence.entries()]){
              if(!live.has(k))continue;
              waitingForPersistence.delete(k);
              dispatchCompletion(queued.entry,{retry:queued.retry});
            }
          }
          return true;
        }catch(error){
          completionPersistAttempts=attempt;
          const delay=completionDelay(attempt);
          const wait=completionDraining?Math.min(delay,100):delay;
          const unsaved=list.filter(e=>!persistedPendingKeys.has(pendingKey(e.sessionId,e.turn))).length;
          log({event:'CORE_TURN_PENDING_PERSIST_FAILED',at:new Date().toISOString(),
            code:typeof error?.code==='string'?error.code:'CORE_TURN_PENDING_SAVE_FAILED',
            reason,attempt,pending:list.length,unsaved,candidateSha256,
            durable:false,nextRetryMs:wait});
          if(!completionDisposed&&!completionPersistTimer){
            const timer=setTimeout(()=>{completionPersistTimer=null;flushPendingJournal({reason:'RETRY'});},Math.max(0,wait));
            if(typeof timer?.unref==='function')timer.unref();
            completionPersistTimer=timer;
          }
          return false;
        }
      };
      const persistCompletionPending=(opts={})=>flushPendingJournal(opts);
      const scheduleCompletionRetry=(entry,delay)=>{
        if(completionDisposed||!entry)return;
        const k=pendingKey(entry.sessionId,entry.turn);
        if(completionTimers.has(k)||completionInflight.has(k))return;
        const wait=completionDraining?Math.min(Math.max(0,delay),100):Math.max(0,delay);
        const timer=setTimeout(()=>{completionTimers.delete(k);dispatchCompletion(entry,{retry:true});},wait);
        if(typeof timer?.unref==='function')timer.unref();
        completionTimers.set(k,timer);
      };
      const completionDelay=attempt=>Math.min(COMPLETION_RETRY_MAX_MS,
        COMPLETION_RETRY_BASE_MS*2**Math.min(6,Math.max(0,attempt-1)));
      const logCompletionFailure=(entry,result,{attempt=1,retry=false}={})=>{
        const sessionKey=hash(entry.sessionId).slice(0,24);
        const delay=completionDelay(attempt);
        log({event:'CORE_TURN_COMPLETE',at:new Date().toISOString(),turn:entry.turn,sessionKey,
          ok:false,committed:false,decision:result?.decision??null,reason:result?.reason??null,
          status:result?.status??null,timeoutMs:result?.timeoutMs??null,
          eventSeq:entry.eventSeq??null,retry,attempt,pending:cancelTurns.pendingCount(),
          remaining:cancelTurns.size(),nextRetryMs:delay});
        scheduleCompletionRetry(entry,delay);
        return delay;
      };
      const dispatchCompletion=(entry,{retry=false}={})=>{
        if(completionDisposed)return;
        const k=pendingKey(entry.sessionId,entry.turn);
        if(completionInflight.has(k))return;
        const attempt=(completionAttempts.get(k)??0)+1;
        completionAttempts.set(k,attempt);
        completionInflight.add(k);
        const sessionKey=hash(entry.sessionId).slice(0,24);
        const candidateSha256=hash(entry.candidate);
        log({event:'CORE_TURN_COMPLETE_ATTEMPT',at:new Date().toISOString(),turn:entry.turn,sessionKey,
          retry,attempt,candidateSha256,pending:cancelTurns.pendingCount()});
        const rejectTerminal=(decision,reasonLabel)=>{
          completionAttempts.delete(k);attestedKeys.delete(k);
          if(completionDraining)completionDrainTerminalRejections.push({sessionKey:hash(entry.sessionId).slice(0,24),
            turn:entry.turn,candidateSha256:hash(entry.candidate),decision:decision??null,reason:reasonLabel});
          const cleared=cancelTurns.rejectComplete(entry.sessionId,entry.turn);
          persistCompletionPending({reason:'REJECTED',candidateSha256});
          log({event:'CORE_TURN_COMPLETE_REJECTED',at:new Date().toISOString(),turn:entry.turn,sessionKey,
            ok:false,committed:false,decision,reason:reasonLabel,status:200,retry,attempt,pendingCleared:cleared,
            pending:cancelTurns.pendingCount(),remaining:cancelTurns.size()});
          log({event:'CORE_TURN_COMPLETE',at:new Date().toISOString(),turn:entry.turn,sessionKey,
            ok:false,committed:false,decision,reason:'CORE_COMPLETE_REJECTED',status:200,timeoutMs:null,
            eventSeq:entry.eventSeq??null,retry,attempt,terminal:true,pending:cancelTurns.pendingCount(),remaining:cancelTurns.size()});
        };
        const submitComplete=()=>{
          void client.complete({turn:entry.turn,sessionId:entry.sessionId,candidate:entry.candidate,principalDigest:entry.principalDigest}).then(result=>{
            completionInflight.delete(k);
            if(completionDisposed)return;
            if(result?.ok===true&&result?.committed===true){
              completionAttempts.delete(k);attestedKeys.delete(k);
              const cleared=cancelTurns.confirmComplete(entry.sessionId,entry.turn);
              persistCompletionPending({reason:'CONFIRMED',candidateSha256});
              log({event:'CORE_TURN_COMPLETE',at:new Date().toISOString(),turn:entry.turn,sessionKey,
                ok:true,committed:true,decision:result?.decision??null,reason:result?.reason??null,
                status:result?.status??null,timeoutMs:result?.timeoutMs??null,eventSeq:entry.eventSeq??null,
                candidateSha256,retry,attempt,pendingCleared:cleared,pending:cancelTurns.pendingCount(),remaining:cancelTurns.size()});
              return;
            }
            if(result?.ok===true&&result?.committed!==true){
              rejectTerminal(result?.decision??null,result?.reason??null);
              return;
            }
            if(completionDisposed)return;
            logCompletionFailure(entry,result,{attempt,retry});
          }).catch(()=>{
            completionInflight.delete(k);
            if(completionDisposed)return;
            const delay=completionDelay(attempt);
            log({event:'CORE_TURN_COMPLETE',at:new Date().toISOString(),turn:entry.turn,sessionKey,
              ok:false,committed:false,reason:'CORE_COMPLETE_CLIENT_ERROR',eventSeq:entry.eventSeq??null,
              retry,attempt,pending:cancelTurns.pendingCount(),remaining:cancelTurns.size(),nextRetryMs:delay});
            scheduleCompletionRetry(entry,delay);
          });
        };
        if(attestedKeys.has(k)||legacyAttestUnsupported.has(k)){submitComplete();return;}
        void client.attest({turn:entry.turn,sessionId:entry.sessionId,candidate:entry.candidate,
          principalDigest:entry.principalDigest,projectionSha256:entry.projectionSha256}).then(attest=>{
          if(completionDisposed)return;
          if(attest?.ok===true){
            if(attest.attested===true||attest.decision==='Attested'||attest.decision==='Existing:Committed'){
              attestedKeys.add(k);
              log({event:'CORE_TURN_ATTEST',at:new Date().toISOString(),turn:entry.turn,sessionKey,
                ok:true,decision:attest.decision??null,candidateSha256,attempt,
                pending:cancelTurns.pendingCount(),remaining:cancelTurns.size()});
              submitComplete();return;
            }
            completionInflight.delete(k);
            rejectTerminal(attest.decision??null,'CORE_ATTEST_REJECTED');
            return;
          }
          if(attest?.status===404||attest?.reason==='CORE_NOT_FOUND'||attest?.reason==='CORE_HTTP_404'){
            completionInflight.delete(k);
            legacyAttestUnsupported.add(k);
            log({event:'CORE_TURN_ATTEST_UNSUPPORTED',at:new Date().toISOString(),turn:entry.turn,sessionKey,
              reason:attest?.reason??null,status:attest?.status??null,candidateSha256,attempt,
              pending:cancelTurns.pendingCount(),remaining:cancelTurns.size()});
            dispatchCompletion(entry,{retry});
            return;
          }
          completionInflight.delete(k);
          if(completionDisposed)return;
          const delay=completionDelay(attempt);
          log({event:'CORE_TURN_ATTEST',at:new Date().toISOString(),turn:entry.turn,sessionKey,
            ok:false,reason:attest?.reason??'CORE_ATTEST_FAILED',status:attest?.status??null,
            timeoutMs:attest?.timeoutMs??null,candidateSha256,retry,attempt,
            pending:cancelTurns.pendingCount(),remaining:cancelTurns.size(),nextRetryMs:delay});
          scheduleCompletionRetry(entry,delay);
        }).catch(()=>{
          completionInflight.delete(k);
          if(completionDisposed)return;
          const delay=completionDelay(attempt);
          log({event:'CORE_TURN_ATTEST',at:new Date().toISOString(),turn:entry.turn,sessionKey,
            ok:false,reason:'CORE_ATTEST_CLIENT_ERROR',candidateSha256,retry,attempt,
            pending:cancelTurns.pendingCount(),remaining:cancelTurns.size(),nextRetryMs:delay});
          scheduleCompletionRetry(entry,delay);
        });
      };
      if(completionStore){
        const loaded=completionStore.load();
        if(loaded.error)log({event:'CORE_TURN_PENDING_CORRUPT',at:new Date().toISOString(),reason:loaded.error});
        if(loaded.dropped>0)log({event:'CORE_TURN_PENDING_DROPPED_INVALID',at:new Date().toISOString(),count:loaded.dropped});
        if(loaded.error||loaded.dropped>0)throw Error('VI_PENDING_JOURNAL_INVALID');
        for(const entry of loaded.entries){
          if(entry.sessionId!==pinned.sessionId||entry.principalDigest!==pinned.digest)throw Error('VI_PENDING_OWNER_MISMATCH');
          if(cancelTurns.restorePending(entry)){
            persistedPendingKeys.add(pendingKey(entry.sessionId,entry.turn));
            log({event:'CORE_TURN_PENDING_RESTORED',at:new Date().toISOString(),turn:entry.turn,
              sessionKey:hash(entry.sessionId).slice(0,24),candidateSha256:hash(entry.candidate),
              pending:cancelTurns.pendingCount()});
          }
        }
      }
      const cleanupAll=reason=>{const remaining=cancelTurns.cleanupAll();
        if(remaining>0)log({event:'CORE_CANCEL_CLEANUP',at:new Date().toISOString(),reason,remaining:0,pending:cancelTurns.pendingCount()});};
      const runCompletionDrain=trigger=>{
        if(!turnCompletionEnabled)return Promise.resolve(null);
        if(completionDrainPromise)return completionDrainPromise;
        completionDraining=true;
        completionDrainPromise=(async()=>{
          const startedAt=Date.now();
          for(const timer of completionTimers.values())clearTimeout(timer);
          completionTimers.clear();
          if(completionPersistTimer){clearTimeout(completionPersistTimer);completionPersistTimer=null;}
          const initialPending=cancelTurns.pendingCount();
          const initiallyInFlight=cancelTurns.inFlightCount();
          log({event:'CORE_TURN_DRAIN_START',at:new Date().toISOString(),trigger,pending:initialPending,inFlight:initiallyInFlight,
            persisted:persistedPendingKeys.size,attested:attestedKeys.size,boundedMs:completionDrainMs,
            acceptingNewTurns:false});
          let report=null;
          try{
            // 先重试未落盘项；只有本地 journal 持久化成功的条目才允许向 adapter 发起 attest/complete。
            // 持续不可写时绝不绕过本地证据直接提交，最终以 JOURNAL_NOT_DURABLE 明确失败。
            const list0=cancelTurns.listPending();
            if(list0.some(e=>!persistedPendingKeys.has(pendingKey(e.sessionId,e.turn))))
              flushPendingJournal({reason:'DRAIN_START'});
            for(const entry of list0){
              if(persistedPendingKeys.has(pendingKey(entry.sessionId,entry.turn)))
                dispatchCompletion(entry,{retry:true});
            }
            const deadline=startedAt+completionDrainMs;
            const drainSleep=ms=>new Promise(resolve=>setTimeout(resolve,Math.max(1,Math.min(25,ms))));
            while(Date.now()<deadline){
              const list=cancelTurns.listPending();
              if(list.length===0&&cancelTurns.inFlightCount()===0)break;
              // 有界窗口内优先把已持久化/已 attest 的待提交项真正提交；只有到界仍无法
              // 提交时，attested 项才按 ATTESTED_PENDING_RECOVERABLE 作为可恢复停机返回。
              if(list.some(e=>!persistedPendingKeys.has(pendingKey(e.sessionId,e.turn)))&&!completionPersistTimer)
                flushPendingJournal({reason:'DRAIN_RETRY'});
              for(const entry of list){
                const k=pendingKey(entry.sessionId,entry.turn);
                if(!persistedPendingKeys.has(k))continue;
                if(!completionInflight.has(k)&&!completionTimers.has(k))dispatchCompletion(entry,{retry:true});
              }
              await drainSleep(deadline-Date.now());
            }
          }catch(error){
            log({event:'CORE_TURN_DRAIN_ERROR',at:new Date().toISOString(),code:String(error?.message??error).slice(0,160)});
          }
          completionDisposed=true;
          for(const timer of completionTimers.values())clearTimeout(timer);
          completionTimers.clear();
          if(completionPersistTimer){clearTimeout(completionPersistTimer);completionPersistTimer=null;}
          const remaining=cancelTurns.listPending();
          const entries=remaining.map(entry=>{
            const k=pendingKey(entry.sessionId,entry.turn);
            const persisted=persistedPendingKeys.has(k);
            const attested=attestedKeys.has(k)||legacyAttestUnsupported.has(k);
            return {sessionKey:hash(entry.sessionId).slice(0,24),turn:entry.turn,
              candidateSha256:hash(entry.candidate),persisted,attested,recoverable:persisted&&attested};
          });
          const pendingLeft=entries.length;
          const inFlight=cancelTurns.inFlightCount();
          const unpersisted=entries.filter(e=>!e.persisted).length;
          const persisted=pendingLeft-unpersisted;
          const attested=entries.filter(e=>e.attested).length;
          const recoverable=entries.filter(e=>e.recoverable).length;
          const terminalRejections=[...completionDrainTerminalRejections];
          const durable=unpersisted===0;
          const ok=completionDrainSucceeded({inFlight,pending:pendingLeft,recoverable,terminalRejections});
          const drainReason=ok
            ?(pendingLeft===0?'COMMITTED_OR_CLEARED':'ATTESTED_PENDING_RECOVERABLE')
            :(inFlight>0?'REPLY_IN_FLIGHT':terminalRejections.length>0?'TURN_COMPLETION_REJECTED':unpersisted>0?'JOURNAL_NOT_DURABLE':'ATTESTATION_NOT_DURABLE');
          const elapsedMs=Date.now()-startedAt;
          if(pendingLeft>0){
            log({event:'CORE_TURN_PENDING_DISPOSE',at:new Date().toISOString(),trigger,
              reason:'BRIDGE_DISPOSE',drainReason,pending:pendingLeft,persisted,unpersisted,
              attested,recoverable,durable,incomplete:!ok,boundedMs:completionDrainMs,elapsedMs});
            if(!durable)log({event:'CORE_TURN_PENDING_UNFINISHED',at:new Date().toISOString(),
              reason:'JOURNAL_NOT_DURABLE',pending:pendingLeft,persisted,unpersisted,attested,recoverable,
              durable:false,incomplete:true});
            else if(!ok)log({event:'CORE_TURN_PENDING_UNFINISHED',at:new Date().toISOString(),
              reason:drainReason,pending:pendingLeft,persisted,unpersisted,attested,recoverable,
              durable:true,incomplete:true});
          }
          if(terminalRejections.length>0)log({event:'CORE_TURN_DRAIN_REJECTED',at:new Date().toISOString(),
            rejections:terminalRejections.length,entries:terminalRejections});
          report={schema:'vi-core-turn-shutdown/1',at:new Date().toISOString(),hostPid:process.pid,trigger,
            ok,reason:drainReason,boundedMs:completionDrainMs,elapsedMs,acceptingNewTurns:false,
            pending:pendingLeft,inFlight,initiallyInFlight,persisted,unpersisted,attested,recoverable,durable,incomplete:!ok,
            entries,terminalRejections};
          if(completionShutdownReportFile){
            try{
              mkdirSync(dirname(completionShutdownReportFile),{recursive:true,mode:0o700});
              const tmp=`${completionShutdownReportFile}.${process.pid}.tmp`;
              writeFileSync(tmp,JSON.stringify(report,null,2),{mode:0o600});
              renameSync(tmp,completionShutdownReportFile);
            }catch(error){
              log({event:'CORE_TURN_DRAIN_REPORT_FAILED',at:new Date().toISOString(),
                code:String(error?.message??error).slice(0,160)});
            }
          }
          log({event:'CORE_TURN_DRAIN_RESULT',at:new Date().toISOString(),trigger,ok,reason:drainReason,
            boundedMs:completionDrainMs,elapsedMs,pending:pendingLeft,persisted,unpersisted,attested,
            recoverable,durable,incomplete:!ok,rejections:terminalRejections.length});
          cleanupAll(trigger==='STOP_REQUEST'?'STOP_REQUEST':'BRIDGE_DISPOSE');
          return report;
        })();
        return completionDrainPromise;
      };
      disposers.push(async()=>{
        if(!turnCompletionEnabled)return;
        const report=await runCompletionDrain('BRIDGE_DISPOSE');
        return report;
      });
      if(turnCompletionEnabled&&completionDrainRequestFile){
        const requestPoll=setInterval(()=>{
          if(completionDraining||completionDisposed)return;
          try{
            const req=JSON.parse(readFileSync(completionDrainRequestFile,'utf8'));
            if(req?.schema!=='vi-core-turn-drain-request/1'||req?.hostPid!==process.pid)return;
            try{rmSync(completionDrainRequestFile,{force:true});}catch{/* request consumed best-effort */}
            log({event:'CORE_TURN_DRAIN_REQUESTED',at:new Date().toISOString(),hostPid:process.pid,trigger:'STOP_REQUEST'});
            void runCompletionDrain('STOP_REQUEST');
          }catch{/* no request or partial write; next tick retries */}
        },25);
        if(typeof requestPoll?.unref==='function')requestPoll.unref();
      }
      for(const entry of cancelTurns.listPending())scheduleCompletionRetry(entry,0);
      ctx.effect(()=>ctx.on('agent/disposed',({agent}={})=>{
        const sid=typeof agent?.session?.id==='string'?agent.session.id:null;
        if(sid)cancelTurns.cleanupSession(sid);
      },{global:true}));
      ctx.effect(()=>ctx.on('connection/reset',()=>cleanupAll('CONNECTION_RESET'),{global:true}));
      ctx.on('session/event',(session,event)=>{
        try{
          if(!turnCompletionEnabled)return;
          if(event?.type!=='turn/end')return;
          const sid=typeof session?.id==='string'?session.id:null;
          const turn=event.data?.turn;
          const reason=event.data?.reason;
          if(!sid||sid!==pinned.sessionId||!Number.isSafeInteger(turn)||turn<1)return;
          if(initiative?.forTurn(ctx.agents.get(sid),turn)){log({event:'VI_INITIATIVE_TURN_ENDED',turn,kind:reason?.kind??null});return;}
          const sessionKey=hash(sid).slice(0,24);
          const currentDigest=currentPrincipalDigest();
          const identityRequired=identityProbe!==null;
          if(reason?.kind==='completed'){
            const eventSeq=Number.isSafeInteger(event?.seq)?event.seq:null;
            const eventTime=Number.isFinite(event?.time)?event.time:null;
            const matched=cancelTurns.takeForComplete(sid,turn,currentDigest,{identityRequired,eventSeq,eventTime,
              makeCandidate:info=>JSON.stringify({schema:'vi-core-turn-receipt/1',source:'rc2-session-event:turn/end:completed',
                sessionKey,turn,principalDigest:info.principalDigest,projectionSha256:info.projectionSha256,
                eventSeq,eventTime})});
            if(matched.decision==='replay'){
              log({event:'CORE_TURN_COMPLETE_REPLAY_IGNORED',at:new Date().toISOString(),turn,sessionKey,remaining:matched.remaining});return;
            }
            if(matched.decision==='skipped'){
              if(completionDraining)log({event:'CORE_TURN_SHUTDOWN_REFUSED',at:new Date().toISOString(),stage:'turn/end',
                reason:'TURN_NOT_REGISTERED',turn,sessionKey,remaining:matched.remaining});
              log({event:'CORE_TURN_COMPLETE_SKIPPED',at:new Date().toISOString(),reason:'TURN_NOT_REGISTERED',turn,sessionKey,remaining:matched.remaining});return;
            }
            if(matched.decision==='refused'){
              log({event:'CORE_TURN_COMPLETE_REFUSED',at:new Date().toISOString(),reason:matched.reason,turn,sessionKey,remaining:matched.remaining});return;
            }
            const entry={sessionId:sid,turn,principalDigest:matched.principalDigest,projectionSha256:matched.projectionSha256,
              candidate:matched.candidate,eventSeq:matched.eventSeq??null,eventTime:matched.eventTime??null};
            const candidateSha256=hash(entry.candidate);
            if(matched.retry===true){
              log({event:'CORE_TURN_COMPLETE_REPLAY_REUSED',at:new Date().toISOString(),turn,sessionKey,
                candidateSha256,pending:cancelTurns.pendingCount(),remaining:matched.remaining});
            }else{
              log({event:'CORE_TURN_COMPLETE_PENDING',at:new Date().toISOString(),turn,sessionKey,
                candidateSha256,pending:cancelTurns.pendingCount(),remaining:matched.remaining});
            }
            if(!completionStore||persistedPendingKeys.has(pendingKey(entry.sessionId,entry.turn))){
              dispatchCompletion(entry,{retry:matched.retry===true});
            }else{
              waitingForPersistence.set(pendingKey(entry.sessionId,entry.turn),{entry,retry:matched.retry===true});
              flushPendingJournal({reason:matched.retry===true?'REPLAY':'COMPLETED',candidateSha256});
            }
            return;
          }
          if(reason?.kind!=='aborted'||reason?.reason?.kind!=='user'){
            // 错误/断连/非用户取消等非成功结尾：只回收映射并通知 Core 终止本轮
            // 未来提交（revoke），不落回执、不调用 /complete。
            const dropped=cancelTurns.finish(sid,turn);
            if(dropped){
              log({event:'CORE_TURN_UNSETTLED',at:new Date().toISOString(),turn,sessionKey,reasonKind:reason?.kind??null,committed:false});
              void client.revoke({turn,sessionId:sid,principalDigest:currentDigest}).then(result=>{
                log({event:'CORE_TURN_REVOKED',at:new Date().toISOString(),turn,sessionKey,ok:result?.ok===true,
                  decision:result?.decision??null,reason:result?.reason??null,status:result?.status??null,timeoutMs:result?.timeoutMs??null});
              }).catch(()=>log({event:'CORE_TURN_REVOKED',at:new Date().toISOString(),turn,sessionKey,ok:false,reason:'CORE_REVOKE_CLIENT_ERROR'}));
            }
            return;
          }
          const matched=cancelTurns.takeForCancel(sid,turn,currentDigest,{identityRequired});
          if(matched.decision==='replay'){
            log({event:'CORE_CANCEL_REPLAY_IGNORED',at:new Date().toISOString(),turn,sessionKey,remaining:matched.remaining});return;
          }
          if(matched.decision==='skipped'){
            log({event:'CORE_CANCEL_SKIPPED',at:new Date().toISOString(),reason:'TURN_NOT_REGISTERED',turn,sessionKey,remaining:matched.remaining});return;
          }
          if(matched.decision==='refused'){
            log({event:'CORE_CANCEL_REFUSED',at:new Date().toISOString(),reason:'PRINCIPAL_MISMATCH',turn,sessionKey,remaining:matched.remaining});return;
          }
          // 先删后发：事件重放/重复 turn/end 不会第二次打 /cancel；异步超时也不留占用记录。
          void client.cancel({turn,sessionId:sid,principalDigest:currentDigest}).then(result=>{
            log({event:'CORE_CANCEL',at:new Date().toISOString(),turn,sessionKey,ok:result?.ok===true,
              decision:result?.decision??null,reason:result?.reason??null,status:result?.status??null,
              timeoutMs:result?.timeoutMs??null,remaining:cancelTurns.size()});
          }).catch(()=>log({event:'CORE_CANCEL',at:new Date().toISOString(),turn,sessionKey,ok:false,reason:'CORE_CANCEL_CLIENT_ERROR',remaining:cancelTurns.size()}));
        }catch{}
      },{global:true});
  disposers.push(ctx.systemPrompt.section({name:'deployment:persona-prefix',order:0,interpolate:false,text(context){
   const agent=context?.agent;if(effectivePreset(ctx,agent)!=='vi-active')return '';
   if(completionDraining||!eligible(agent))throw Error('VI_OWNER_OR_DRAIN_DENIED');
   const turn=agent.phase?.turn,claim=claimed.get(agent);
   const observation=initiative?.forTurn(agent,turn);
   if(observation){
    if(!observation.valid||claim?.turn===turn)throw Error('VI_INITIATIVE_CLAIM_DENIED');
    // Read-only owner persona and explicit timestamp. No Core assembly, no memory exposure or human receipt.
    cognition?.clearExposure({agent});
    let projection=persona();if(pinned.language)projection+='\n\n'+pinned.language;
    projection+='\n\n'+replyDepthProjection();
    projection+='\n\n'+SUBJECT_CONTEXT_CONTRACT+'\n\nvi:initiative-observation\nThis is your optional dialogue-only observation. No tools, no memory adoption, no actions. You may say SILENT. Last human event timestamp: '+new Date(observation.facts.lastHumanAt).toISOString();
    log({event:'VI_INITIATIVE_PROJECTED',turn,projectionSha256:hash(projection)});return projection;
   }
   if(!Number.isSafeInteger(turn)||turn<1||claim?.turn!==turn||claim.digest!==probeDigest())throw Error('VI_CLAIM_REQUIRED');
   const d=probeDigest(),sid=agent.session.id;
   cognition?.clearExposure({agent});
   const request={agent,turn,inputText:claim.text};
   const view=cognition?.readView(request)??null;
   const result=client.assemble({turn,inputText:claim.text,sessionId:sid,principalDigest:d,cognitiveView:view});
   if(!result.ok)throw Error('VI_CORE_UNAVAILABLE');
   if(!eligible(agent)||probeDigest()!==d)throw Error('VI_OWNER_CHANGED');
   let projection=persona();
   if(pinned.language)projection+='\n\n'+pinned.language;
   projection+='\n\n'+replyDepthProjection();
   if(media&&media.offer(agent,turn,mediaConfig.file))projection+='\n\n'+MEDIA_REQUEST_INSTRUCTION;
   const temporal=deriveSubjectTemporal({now:Date.now(),timeZone:pinned.timeZone,sessionId:sid,turn,principalDigest:d,previousReceipt:result.metadata?.previousReceipt});
   const temporalText=renderSubjectTemporal(temporal);
   if(temporalText)projection+='\n\n'+temporalText;
   projection+='\n\n'+SUBJECT_CONTEXT_CONTRACT+'\n\nvi:current-interaction\nThe current source is a human owner message. Historical initiative observations and their dialogue-only restrictions apply only to their originating turns; do not treat them as new human input or current tool authority.';
   const baseline=projectSubjectBaseline(pinned.baseline,temporal.day);
   if(baseline)projection+='\n\n'+baseline;
   if(view&&cognitionSnapshotKey(view)!==null&&cognitionSnapshotKey(cognition.readView(request))===cognitionSnapshotKey(view)){
    const rendered=projectCognitiveView(view,{subjectId:config.cognitionSubjectId,sessionId:sid,turn,inputText:claim.text,guest:false});
    const joined=rendered.text?projection+'\n\n'+rendered.text:projection;
    if(cognition.noteAssembled({agent,view,metadata:rendered.metadata,projectionText:joined})){
     projection=joined;log({event:'COGNITION_PROJECTED',turn,count:rendered.metadata.memoryCount??0,recoveryIncluded:rendered.metadata.recoveryIncluded===true});
    }else cognition.clearExposure({agent});
   }
   rememberTurn(sid,turn,d);recordProjection(sid,turn,hash(projection));
   log({event:'PROGRAM_PROJECTED',turn,sessionKey:hash(sid).slice(0,24),projectionSha256:hash(projection)});
   return projection;
  }}));
  return async()=>{for(const release of disposers.reverse())try{await release()}catch{} };
 },'vi-generic-core-bridge');
}
