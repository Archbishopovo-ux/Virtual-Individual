import {createSessionEnrollment} from './session-enrollment.mjs';
import {createContinuityOwnerBridge} from './owner-bridge.mjs';
import {inject} from './host-plugin.mjs';
import {sha256} from './source-window.mjs';
import {MEMORY_COMMIT_PARAMETERS,MEMORY_COMMIT_OUTPUT} from './memory-port.mjs';
import {runtimeConfigSnapshot} from './runtime-config.mjs';

/** Host-event adapter inside the trusted existing owner; no second Agent loop or ledger. */
export function mountAutoContinuityOwner({ctx,policy,sidecar,writer,appendRecord,appendEnrollmentRecord=appendRecord,readRecords,decodeAssistant,
  workerPreset,workerAgentOptions,archiveEnabled=false,fishRecall=false,work,onMetadata=()=>{},configProvider,initializeControl,
  cognitionEnabled=false,cognitionMemory=false,cognitionAdoption=false,cognitionAuthority,cognitionRecovery=null,cognitionRecoveryFactory,continuityMount,memoryPortFactory,resolveSourceRef,resolveDocumentSourceRef,documentAuthority,documentCandidates,verifyActionSource,cognitionExposureCheck,
  cognitionAssociationEnabled=false,cognitionAssociationRecall,cognitionEpisodeIndex}={}){
  if(!ctx||typeof workerPreset!=='string'||!workerPreset)throw Error('AUTO_OWNER_CONFIG');
  if(initializeControl!==undefined&&typeof initializeControl!=='function')throw Error('AUTO_OWNER_CONFIG');
  if(typeof fishRecall!=='boolean')throw Error('AUTO_OWNER_FISH_CONFIG');
  if(cognitionEnabled&&typeof cognitionAuthority!=='function')throw Error('COGNITION_AUTHORITY_REQUIRED');
  const log=row=>{try{onMetadata(row);}catch{}};
  const assemblyBarrier=typeof ctx.systemPrompt?.context==='function'&&typeof ctx.systemPrompt?.refreshContext==='function';
  const cognitiveOwner=agent=>{if(!cognitionEnabled)return {epoch:0};try{const a=cognitionAuthority(agent);return a?.scope==='owner'&&Number.isSafeInteger(a.epoch)&&a.epoch>0?a:null;}catch{return null;}};
  const ports={getAgent:s=>ctx.agents.get(s),getSession:s=>ctx.sessions.get(s),presetOf:s=>ctx.sessionProjections.stateOf(s,'agentPreset'),
    readSession:s=>ctx.sessionQuery.readSession(s),readEvent:q=>ctx.sessionQuery.readEvent(q),
    listSessions:(f,s)=>ctx.sessionQuery.filterSessions(f,s),flush:s=>ctx.sessions.flush(s)};
  const enrollment=createSessionEnrollment({policy,ports,appendRecord:appendEnrollmentRecord}),claims=new Map(),entries=new Map(),failed=new WeakMap();let closed=false;
  const remove=agent=>{const e=entries.get(agent.session.id);if(e?.agent!==agent)return;
    entries.delete(agent.session.id);e.recovery?.dispose();e.bridge?.dispose();e.recoveryResolver?.dispose();e.resolver?.dispose();if(typeof e.fork?.dispose==='function')e.fork.dispose();};
  const ensure=async(event,claim)=>{
    const authorityAtStart=cognitiveOwner(event.agent);if(!authorityAtStart)throw Error('AUTO_OWNER_STALE');
    const agent=event.agent,sid=agent.session.id;let entry=entries.get(sid);
    let refreshedHistories;
    if(entry?.agent===agent&&entry.turn!==event.turn){
      await entry.ready;refreshedHistories=await enrollment.histories({agent,signal:event.signal});
      if(JSON.stringify(refreshedHistories)!==JSON.stringify(entry.historySessions)){remove(agent);entry=null;}
      else entry.turn=event.turn;
    }
    if(entry?.agent!==agent){if(entry)remove(entry.agent);entry={agent,turn:event.turn};entries.set(sid,entry);
      entry.ready=(async()=>{
        await enrollment.enroll({agent,signal:event.signal});
        const historySessions=refreshedHistories??await enrollment.histories({agent,signal:event.signal});
        entry.historySessions=historySessions;
        if(closed||entries.get(sid)!==entry||!enrollment.eligible(agent)||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('AUTO_OWNER_STALE');
        const allowedSessions=[sid,...historySessions],resolver=entry.resolver=enrollment.resolver(allowedSessions);
        // Separate qualification domain: source-window captures deliberately refresh
        // their read tickets every time. A durable compaction witness must never
        // consume those unrelated tickets, but still requires its own fresh grants.
        const recoveryResolver=cognitionEnabled&&typeof cognitionRecoveryFactory==='function'?entry.recoveryResolver=enrollment.resolver(allowedSessions):null;
        const renewRecovery=async()=>{
          if(!recoveryResolver||closed||entries.get(sid)!==entry||!enrollment.eligible(agent)||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('REENTRY_QUALIFICATION_REVOKED');
          for(const sourceSession of allowedSessions){
            const result=await recoveryResolver.verify(sourceSession,{expectSubjectId:policy.subjectId});
            if(!result?.ok||!recoveryResolver.sessionOwner(sourceSession)?.ok||closed||entries.get(sid)!==entry||!enrollment.eligible(agent)||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('REENTRY_QUALIFICATION_REVOKED');
          }
        };
        if(recoveryResolver)await renewRecovery();

        if(cognitionEnabled)for(const sourceSession of allowedSessions){try{await resolver.verify(sourceSession,{expectSubjectId:policy.subjectId});}catch{}}
        if(closed||entries.get(sid)!==entry||!enrollment.eligible(agent)||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('AUTO_OWNER_STALE');
        const bridge=entry.bridge=createContinuityOwnerBridge({subjectId:policy.subjectId,allowedSessions,sidecar,writer,resolver,ports,decodeAssistant,appendRecord,readRecords,mount:continuityMount,memoryPortFactory,resolveSourceRef,resolveDocumentSourceRef,documentAuthority,verifyActionSource});
        const mount=typeof agent.ctx.use==='function'?agent.ctx.use.bind(agent.ctx):agent.ctx.plugin.bind(agent.ctx);
        entry.fork=await mount({name:'vi-continuity-auto-attachment',inject,apply:scoped=>{
          if(closed||entries.get(sid)!==entry||!enrollment.eligible(agent)||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('AUTO_OWNER_STALE');
          if(cognitionEnabled&&typeof cognitionRecoveryFactory==='function')entry.recovery=cognitionRecoveryFactory({ctx:scoped,agent,subjectId:policy.subjectId,rootPreset:policy.rootPreset,resolver:recoveryResolver,renewQualification:renewRecovery,allowedSessions:[...allowedSessions],sidecar:Object.freeze({dir:sidecar.dir,currentSelf:()=>sidecar.currentSelf(),entries:()=>sidecar.entries()})});
          entry.handle=bridge.attach({ctx:scoped,config:{enabled:true,subjectId:policy.subjectId,allowedSessions,actingSessionId:sid,
            expectAgentPreset:policy.rootPreset,historySessions,workerPreset,workerAgentOptions,archiveEnabled,fishRecall,onMetadata,externalCommitTool:true,documentCandidates,externalContext:assemblyBarrier,
            ...(cognitionEnabled?{cognitionEnabled:true,cognitionMemory,cognitionAdoption,cognitionAuthority,cognitionRecovery:entry.recovery?.port??cognitionRecovery,cognitionExposureCheck,documentAuthority}:{}),
            ...(cognitionEnabled&&cognitionAssociationEnabled===true?{cognitionAssociationEnabled:true,cognitionAssociationRecall,cognitionEpisodeIndex}:{}),
            ...(typeof configProvider==='function'?{configProvider}: {})},
            work,initialClaim:{...claim,signal:event.signal}});
        }});
        await entry.handle.ready;
        if(closed||entries.get(sid)!==entry||!enrollment.eligible(agent)||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('AUTO_OWNER_STALE');
        log({event:'CONTINUITY_AUTO_ROOT_ATTACHED',sessionKey:sha256(sid).slice(0,24),historySessionKeys:historySessions.map(s=>sha256(s).slice(0,24))});
      })();
    }
    if(closed||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('AUTO_OWNER_STALE');
    await entry.ready;
    await entry.recovery?.whenIdle();
    if(closed||entries.get(sid)!==entry||!enrollment.eligible(agent)||cognitiveOwner(agent)?.epoch!==authorityAtStart.epoch)throw Error('AUTO_OWNER_STALE');
    if(typeof entry.handle?.prepare==='function')await entry.handle.prepare({agent,turn:event.turn,signal:event.signal});
  };
  const prepareCurrent=async event=>{
    const claim=claims.get(event.agent?.session?.id);
    if(!closed&&cognitiveOwner(event.agent)&&claim?.agent===event.agent&&claim.turn===event.turn&&enrollment.eligible(event.agent)&&failed.get(event.agent)!==event.turn){
      try{
        if(initializeControl){await initializeControl();event.signal?.throwIfAborted();}
        if(closed||!enrollment.eligible(event.agent))throw Error('AUTO_OWNER_STALE');
        await ensure(event,claim);
      }catch(e){
        failed.set(event.agent,event.turn);remove(event.agent);
        log({event:'CONTINUITY_AUTO_OWNER_UNAVAILABLE',sessionKey:sha256(event.agent.session.id).slice(0,24),reason:/^[A-Z_]+$/.test(e.message)?e.message:'AUTO_OWNER_UNAVAILABLE'});
      }
    }
  };
  // alpha.3 assembles the prompt BEFORE agent/request. Register a synchronous
  // required provider eagerly (also works under runtime-context suppression),
  // then await preparation in the official assembly waterfall and refresh it.
  // Async provider text is unsupported by the SDK and must never be returned.
  const eagerContext=assemblyBarrier?ctx.systemPrompt.context({name:'vi:continuity:auto-current',order:320,required:true,interpolate:false,text:input=>{
    const agent=input?.agent,claim=claims.get(agent?.session?.id),entry=entries.get(agent?.session?.id);
    if(closed||!agent||!cognitiveOwner(agent)||!enrollment.eligible(agent)||claim?.agent!==agent||claim.turn!==agent.phase?.turn
        ||entry?.agent!==agent||failed.get(agent)===agent.phase?.turn)return '';
    return typeof entry.handle?.context==='function'?entry.handle.context(input):'';
  }}):null;
  // This owner MUST live in the independently selected root preset scope, before its first assembly.
  const stops=[...(eagerContext?[eagerContext]:[]),...(assemblyBarrier?[ctx.on('system-prompt/assemble',async(_assembly,input,next)=>{
    const agent=input?.agent;
    if(agent)await prepareCurrent({agent,turn:agent.phase?.turn,signal:input.signal});
    const assembled=await next();
    return ctx.systemPrompt.refreshContext(assembled,input);
  },{global:true,prepend:true})]:[]),...(!cognitionEnabled||cognitionAdoption?[ctx.tools.register({name:'VI_memory_commit',description:'Adopt an existing sourced continuity candidate through the current subject native action gate.',
    parameters:MEMORY_COMMIT_PARAMETERS,output:MEMORY_COMMIT_OUTPUT,async execute(args,exec){
      const entry=entries.get(exec?.agent?.session?.id);
      if(closed||!cognitiveOwner(exec?.agent)||!enrollment.eligible(exec?.agent)||entry?.agent!==exec.agent||typeof entry.handle?.commit!=='function')throw Error('AUTO_OWNER_NO_QUALIFIED_ATTACHMENT');
      await entry.ready;return entry.handle.commit(args,exec);
    }})]:[]),ctx.on('agent/inbox/claimed',event=>{
    if(!closed&&event.message?.source?.kind==='user'&&event.agent.phase?.turn===event.turn&&enrollment.eligible(event.agent)){if(!cognitiveOwner(event.agent)){remove(event.agent);claims.delete(event.agent.session.id);return;}claims.set(event.agent.session.id,event);}
  },{global:true}),ctx.on('agent/request',async(event,next)=>{
    await prepareCurrent(event);
    return next();
  },{global:true}),ctx.on('agent/disposed',({agent})=>{remove(agent);if(claims.get(agent.session.id)?.agent===agent)claims.delete(agent.session.id);},{global:true})];
  const dispose=()=>{if(closed)return;closed=true;for(const stop of stops)stop();for(const entry of [...entries.values()])remove(entry.agent);claims.clear();enrollment.dispose();};
  ctx.effect(()=>dispose,'vi-continuity.auto-owner()');
  const status=()=>{
    const attachments=[...entries.values()].map(e=>e.handle?.status?.()??null);
    const known=attachments.every(s=>s!==null&&Number.isSafeInteger(s.pendingJobs)&&Number.isSafeInteger(s.pendingOperations));
    let control=null;try{if(configProvider)control=runtimeConfigSnapshot(configProvider,{workerPreset});}catch{}
    return {closed,attachments:entries.size,ownsLedger:false,workerPreset,
      maxTokens:control?.ready?control.maxTokens:workerAgentOptions?.maxTokens??null,
      reasoningEffort:control?.ready?control.reasoningEffort:workerAgentOptions?.reasoningEffort??null,
      archiveEnabled:control?.ready?control.archiveEnabled:archiveEnabled,paused:control?.ready?control.paused:configProvider?null:false,
      configurationRevision:control?.ready?control.revision:null,
      pendingJobs:known?attachments.reduce((n,s)=>n+s.pendingJobs,0):null,
      pendingOperations:known?attachments.reduce((n,s)=>n+s.pendingOperations,0):null,
      appliedRevisions:[...new Set(attachments.flatMap(s=>(s?.sessions??[]).map(r=>r.configurationRevision)).filter(Boolean))]};
  };
  const handleOf=agent=>!closed&&cognitiveOwner(agent)&&enrollment.eligible(agent)&&entries.get(agent?.session?.id)?.agent===agent?entries.get(agent.session.id)?.handle?.cognition:null;
  return Object.freeze({mounted:true,status,dispose,...(cognitionEnabled?{cognition:Object.freeze({readView:input=>handleOf(input.agent)?.readView(input)??null,noteAssembled:input=>handleOf(input.agent)?.noteAssembled(input)??false,clearExposure:input=>handleOf(input.agent)?.clearExposure(input)})}:{})});
}
