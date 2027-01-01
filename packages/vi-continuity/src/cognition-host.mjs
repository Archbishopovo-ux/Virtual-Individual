import {createSourceWindow} from './source-window.mjs';
import {createHostWorker} from './host-worker.mjs';
import {createCognitionController,COGNITION_SCHEMA} from './cognition-controller.mjs';
import {runtimeConfigSnapshot} from './runtime-config.mjs';

/** Explicit trusted-owner seam: provide the returned readView port to the Core bridge.
 * No global registry, no extra prompt section, native tool, writer or followup. */
export function mountCognitiveContinuity({ctx,config,memory,resolver,work,decodeAssistant,initialClaim}={}){
 if(typeof config.cognitionAuthority!=='function')throw Error('COGNITION_AUTHORITY_REQUIRED');
 const authorize=agent=>!!agent&&config.allowedSessions.includes(agent.session?.id)&&ctx.agents.get(agent.session.id)===agent&&ctx.sessionProjections.stateOf(agent.session,'agentPreset')===config.expectAgentPreset;
 const reader=createSourceWindow({subjectId:config.subjectId,allowedSessions:config.allowedSessions,resolver,getSession:s=>ctx.sessions.get(s),readSession:(s,o)=>ctx.sessionQuery.readSession(s,o),decodeAssistant});
 const worker=work??createHostWorker({subagents:ctx.subagents,workerPreset:config.workerPreset,agentOptions:config.workerAgentOptions,outputSchema:COGNITION_SCHEMA,onMetadata:config.onMetadata});
 const adoption=config.cognitionAdoption===true;
 const controller=createCognitionController({subjectId:config.subjectId,reader,memory,work:worker,authorize,authority:config.cognitionAuthority,onMetadata:config.onMetadata,memoryProjection:config.cognitionMemory===true,allowedSessions:config.allowedSessions,sourceAuthority:sid=>resolver.sessionOwner(sid),documentAuthority:config.documentAuthority,recovery:config.cognitionRecovery??null,adoptionEnabled:adoption,configProvider:typeof config.configProvider==='function'?()=>runtimeConfigSnapshot(config.configProvider,{workerPreset:config.workerPreset}):null,overlayOnly:config.cognitionOverlayOnly===true,exposureCheck:config.cognitionExposureCheck??null,associationEnabled:config.cognitionAssociationEnabled===true,associationRecall:config.cognitionAssociationRecall??null,episodeIndex:config.cognitionEpisodeIndex??null});
 const extra=[],executing=new WeakMap();let commit=null;
 if(adoption){
  if(typeof memory.bind!=='function'||typeof memory.toolDefinition!=='function'||(config.memoryBoundExternally!==true&&memory.bind(ctx)?.ok!==true)){controller.dispose();throw Error('COGNITION_MEMORY_BIND');}
  try{
   const tool=memory.toolDefinition({authorize:exec=>controller.canCommit({agent:exec.agent,candidateId:executing.get(exec),exec}),authorizeResult:input=>controller.canCommit(input)});
   commit=async(args,exec)=>{if(!controller.canCommit({agent:exec?.agent,candidateId:args?.candidateId,exec}))throw Error('COGNITION_CANDIDATE_NOT_VISIBLE');executing.set(exec,args.candidateId);try{return await tool.execute(args,exec);}finally{executing.delete(exec);}};
   if(config.externalCommitTool!==true)extra.push(ctx.tools.register({...tool,execute:commit}));
  }catch(error){controller.dispose();if(config.memoryBoundExternally!==true)memory.dispose();throw error;}
 }
 const stops=[...extra,ctx.on('agent/inbox/claimed',e=>controller.claim(e),{global:true}),ctx.on('session/event',(session,event)=>{let agent,a;try{agent=ctx.agents.get(session.id);if(!authorize(agent))return;a=config.cognitionAuthority(agent);}catch{return;}if(a?.scope!=='owner'||!Number.isSafeInteger(a.epoch)||a.epoch<=0)return;if(event?.type==='turn/end'&&event.data?.reason?.kind==='completed')void (async()=>{try{await ctx.sessions.flush(session);await controller.observe({agent,event,expectedEpoch:a.epoch});}catch{}})();},{global:true}),ctx.on('agent/disposed',({agent})=>controller.invalidate(agent),{global:true})];
 let disposed=false;const dispose=()=>{if(disposed)return;disposed=true;controller.dispose();for(const stop of stops)stop?.();if(adoption&&config.memoryBoundExternally!==true)memory.dispose();};
 ctx.effect(()=>dispose,'vi-continuity.cognition()');
 if(initialClaim)controller.claim(initialClaim);
 return {mounted:true,controller,cognition:Object.freeze({readView:input=>controller.readView(input),noteAssembled:input=>controller.noteAssembled(input),clearExposure:input=>controller.clearExposure(input)}),ready:Promise.resolve(),dispose,...(commit?{executeCandidate:commit}:{})};
}
