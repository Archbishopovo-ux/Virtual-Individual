import {appendFileSync} from 'node:fs';
import {createContinuityController} from './controller.mjs';
import {createSourceWindow,sha256} from './source-window.mjs';
import {createHostWorker} from './host-worker.mjs';
import {createTurnArchive} from './turn-archive.mjs';
import {createHistoryReader} from './history-reader.mjs';
import {runtimeConfigSnapshot} from './runtime-config.mjs';
import {createFishMemorySelector} from '../../vi-fish-recall/src/index.mjs';
import {mountCognitiveContinuity} from './cognition-host.mjs';

export const name='vi-continuity';
export const inject=['agents','subagents','sessions','sessionQuery','sessionProjections','systemPrompt','tools','agentPresets'];

/** Memory is supplied by its existing owner; this consumer never opens a second writer. */
// `agent/request` dispatches as a waterfall whose callbacks are snapshotted up front (cordis events.ts).
// When this attachment fiber is disposed later inside the same chain (histories rebuild in auto-owner),
// the snapshot still invokes our hook afterwards; the detached fiber can no longer resolve injected
// services (cordis reflect.ts throws "cannot get required service ... in inactive context").
// Such a detached hook must yield to the next listener instead of failing the whole turn.
const isDetachedAttachmentError = e => e instanceof Error
  && (e.message.includes(' in inactive context') || e.code === 'INACTIVE_EFFECT');

export function mountContinuity({ctx,config,memory,resolver,work,decodeAssistant,appendRecord,readRecords,initialClaim}={}){
  if(config?.enabled!==true)return {mounted:false,reason:'DISABLED'};
  if(typeof config.subjectId!=='string'||!config.subjectId||!Array.isArray(config.allowedSessions)||!config.allowedSessions.length
    ||typeof config.expectAgentPreset!=='string'||typeof config.workerPreset!=='string'||!memory||!resolver)throw Error('HOST_CONTINUITY_CONFIG');
  if(config.cognitionEnabled===true)return mountCognitiveContinuity({ctx,config,memory,resolver,work,decodeAssistant,initialClaim});
  if(config.fishRecall!==undefined&&typeof config.fishRecall!=='boolean')throw Error('HOST_FISH_RECALL_CONFIG');
  const allowed=new Set(config.allowedSessions);
  const metadata=value=>{
    const row={...value,at:new Date().toISOString()};
    try{if(typeof config.onMetadata==='function')config.onMetadata(row);else if(config.diagnosticsPath)appendFileSync(config.diagnosticsPath,JSON.stringify(row)+'\n');}catch{}
  };
  const authorizeAgent=agent=>!!agent&&allowed.has(agent.session?.id)&&ctx.agents.get(agent.session.id)===agent
    &&(config.actingSessionId===undefined||agent.session.id===config.actingSessionId)
    &&ctx.sessionProjections.stateOf(agent.session,'agentPreset')===config.expectAgentPreset;
  const reader=createSourceWindow({subjectId:config.subjectId,allowedSessions:config.allowedSessions,resolver,
    getSession:sid=>ctx.sessions.get(sid),readSession:(sid,options)=>ctx.sessionQuery.readSession(sid,options),decodeAssistant});
  const worker=work??createHostWorker({subagents:ctx.subagents,workerPreset:config.workerPreset,
    agentOptions:config.workerAgentOptions,onMetadata:metadata});
  let controller;
  const archive=(config.archiveEnabled===true||typeof config.configProvider==='function')?createTurnArchive({subjectId:config.subjectId,allowedSessions:config.allowedSessions,
    reader,memory,work:worker,appendRecord,readRecords,flush:session=>ctx.sessions.flush(session),authorize:authorizeAgent,decodeAssistant,onMetadata:metadata,
    filterMemory:input=>controller.filterDocumentMemory(input)}):null;
  controller=createContinuityController({subjectId:config.subjectId,allowedSessions:config.allowedSessions,
    reader:config.historySessions?.length?createHistoryReader({reader,historySessions:config.historySessions}):reader,
    memory,work:worker,onMetadata:metadata,contextBudget:config.contextBudget??10000,archive,recallExcerpts:true,
    documentCandidates:config.documentCandidates,documentAuthority:config.documentAuthority,documentScope:config.cognitionAuthority,
    configProvider:typeof config.configProvider==='function'?()=>runtimeConfigSnapshot(config.configProvider,{workerPreset:config.workerPreset}):undefined,
    memorySelector:config.fishRecall===true?createFishMemorySelector({subjectId:config.subjectId,allowedSessions:config.allowedSessions}):undefined});
  const disposers=[];
  const binding=memory.bind(ctx);if(!binding?.ok)throw Error('HOST_MEMORY_BINDING');
  // Mount in the intended parent/preset scope. Execution independently checks the exact live Agent.
  const executing=new WeakMap(),nativeAuthority=new WeakMap();
  // Original owner/preset constraints intersect with current trusted principal and the epoch at native execute.
  const stamp=agent=>{if(typeof config.cognitionAuthority!=='function')return config.cognitionEnabled===true?null:{scope:'legacy',epoch:0};try{const t=config.cognitionAuthority?.(agent);return t?.scope==='owner'&&Number.isSafeInteger(t.epoch)&&t.epoch>0?t:null}catch{return null}};
  const nativeTool=memory.toolDefinition({authorize:exec=>{const a=stamp(exec?.agent);if(!a||!authorizeAgent(exec?.agent)||!controller.canCommitDocument({agent:exec?.agent,candidateId:executing.get(exec),exec}))return false;nativeAuthority.set(exec,a.epoch);return true;},
    authorizeResult:input=>{const a=stamp(input?.agent),expected=nativeAuthority.get(input.exec);const ok=!!a&&expected!==undefined&&a.epoch===expected&&authorizeAgent(input.agent)&&controller.canCommitDocument(input);metadata({event:'M6_NATIVE_RESULT_AUTHORITY_RECHECK',allowed:ok,epoch:expected??null,currentEpoch:a?.epoch??null,scope:a?.scope??'not-owner'});return ok;}});
  const tool={...nativeTool,async execute(args,exec){
    executing.set(exec,args?.candidateId);
    try{return await nativeTool.execute(args,exec);}finally{executing.delete(exec);}
  }};
  if(config.externalCommitTool!==true)disposers.push(ctx.tools.register(tool));
  if(config.externalContext!==true)disposers.push(ctx.systemPrompt.context({name:'vi:continuity:current',order:320,required:true,interpolate:false,
    text:context=>authorizeAgent(context?.agent)?controller.context(context):''}));
  disposers.push(ctx.on('agent/inbox/claimed',event=>{if(authorizeAgent(event.agent))controller.claim(event);},{global:true}));
  disposers.push(ctx.on('agent/request',async(event,next)=>{
    try{
      if(authorizeAgent(event.agent)){
        await ctx.sessions.flush(event.agent.session);
        await controller.prepare({agent:event.agent,turn:event.turn,signal:event.signal});
        metadata({event:'CONTINUITY_REQUEST_BARRIER',sessionKey:sha256(event.agent.session.id).slice(0,24),turn:event.turn,step:event.step});
      }
    }catch(e){
      if(!isDetachedAttachmentError(e))throw e;
      metadata({event:'CONTINUITY_DETACHED_HOOK_SKIPPED',turn:event.turn,step:event.step});
    }
    return next();
  },{global:true}));
  disposers.push(ctx.on('agent/disposed',({agent})=>controller.invalidate(agent),{global:true}));
  if(archive)disposers.push(ctx.on('agent/turn-stopping',async event=>{
    if(authorizeAgent(event.agent))await controller.finalize(event);
  },{global:true}));
  let disposed=false;
  const dispose=()=>{if(disposed)return;disposed=true;controller.dispose();memory.dispose();for(const stop of disposers.toReversed())if(typeof stop==='function')stop();};
  ctx.effect(()=>dispose,'vi-continuity.dispose()');
  const ready=initialClaim&&authorizeAgent(initialClaim.agent)?(async()=>{
    await ctx.sessions.flush(initialClaim.agent.session);controller.claim(initialClaim);return controller.prepare(initialClaim);
  })():Promise.resolve();
  return {mounted:true,controller,dispose,ready,executeCandidate:tool.execute,
    context:input=>authorizeAgent(input?.agent)?controller.context(input):'',
    prepare:input=>authorizeAgent(input?.agent)?controller.prepare(input):Promise.resolve({status:'unavailable'})};
}

export function apply(ctx,config={}){
  if(config.enabled!==true)return;
  // A production owner can provide this scoped capability after constructing its existing M5 sidecar.
  // Until that owner bridge is mounted, the candidate refuses activation rather than opening a duplicate ledger.
  const capability=ctx.get('viContinuityMemory');
  if(!capability?.memory||!capability?.resolver)throw Error('HOST_EXISTING_MEMORY_OWNER_REQUIRED');
  return mountContinuity({ctx,config,memory:capability.memory,resolver:capability.resolver,decodeAssistant:capability.decodeAssistant,appendRecord:capability.appendRecord,readRecords:capability.readRecords});
}
