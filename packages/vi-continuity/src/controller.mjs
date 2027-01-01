import {sha256} from './source-window.mjs';
import {workerRequest,validateWorkerReply} from './worker-protocol.mjs';
import {projectContinuity} from './project-continuity.mjs';
import {settlementKey} from './turn-archive.mjs';
import {runtimeConfigSnapshot} from './runtime-config.mjs';
import {createCognitionMemoryView} from './cognition-memory-view.mjs';
const codeOf=e=>/^[A-Z][A-Z_]+$/.test(e?.message??'')?e.message:'CONTINUITY_UNAVAILABLE';

/** Request barrier only. Host events wake work; there is no poller, timer or replacement Agent loop. */
export function createContinuityController({subjectId,allowedSessions,reader,memory,work,onMetadata=()=>{},
  maxWorkerJobsPerTurn=2,contextBudget=10000,archive,configProvider,memorySelector,recallExcerpts=false,documentCandidates,documentAuthority,documentScope}={}){
  if(!subjectId||!Array.isArray(allowedSessions)||!allowedSessions.length||!reader?.capture||!memory?.read
    ||!memory?.propose||typeof work!=='function')throw Error('CONTINUITY_CONFIG');
  if(!Number.isSafeInteger(maxWorkerJobsPerTurn)||maxWorkerJobsPerTurn<1||maxWorkerJobsPerTurn>2)throw Error('CONTINUITY_JOB_LIMIT');
  if(typeof recallExcerpts!=='boolean')throw Error('CONTINUITY_RECALL_MODE');
  const allowed=new Set(allowedSessions),sessions=new Map();let closed=false,finalizing=0;
  const documentStamp=agent=>{
    try{const stamp=documentScope?.(agent);return stamp?.scope==='owner'&&Number.isSafeInteger(stamp.epoch)&&stamp.epoch>0?stamp:null;}
    catch{return null;}
  };
  const documentView=typeof documentAuthority==='function'?createCognitionMemoryView({subjectId,allowedSessions,
    sourceAuthority:()=>({ok:false}),documentAuthority}):null;
  const visibleMemory=(view,agent,state)=>{
    if(!Array.isArray(view?.projection?.current))return view;
    const picked=documentView&&documentStamp(agent)&&state?.query
      ?documentView.select({view,sessionId:agent.session.id,query:state.query,documentsOnly:true,relevantOnly:true}):[];
    const ids=new Set(picked.map(m=>m.id));
    return {...view,projection:{...view.projection,current:view.projection.current.filter(m=>m.source?.kind!=='document'||ids.has(m.id))}};
  };
  const log=value=>{try{onMetadata(value);}catch{/* Diagnostics never change processing. */}};
  const sessionKey=sid=>sha256(sid).slice(0,24);
  const adoptConfig=state=>{
    if(!configProvider)return;
    if(state.runtimeConfig?.ready===true)return;
    try{state.runtimeConfig=runtimeConfigSnapshot(configProvider);}catch{state.runtimeConfig={ready:false,revision:null,paused:true,archiveEnabled:false};}
    if(state.runtimeConfig.ready)log({event:'CONTINUITY_CONFIG_ADOPTED',sessionKey:sessionKey(state.agent.session.id),turn:state.turn,configurationRevision:state.runtimeConfig.revision});
  };
  const entry=agent=>{
    const sid=agent?.session?.id;if(!allowed.has(sid))throw Error('CONTINUITY_SESSION');
    let state=sessions.get(sid);
    if(!state||state.agent!==agent){state={agent,turn:null,query:'',querySha:null,jobs:0,revision:0,prepared:null,promise:null,runtimeConfig:null,lastPrepared:null,lastArchive:null,settledIds:new Set(),settledContent:new Set(),settledSources:new Set()};sessions.set(sid,state);}
    return state;
  };
  return {
    claim({agent,turn,message}={}){
      if(closed||!allowed.has(agent?.session?.id)||agent.phase?.turn!==turn||message?.source?.kind!=='user')return;
      const text=(message.content??[]).filter(x=>x?.type==='text'&&typeof x.text==='string').map(x=>x.text).join('\n').slice(0,8192);
      if(!text)return;
      const state=entry(agent);
      if(state.turn!==turn){state.turn=turn;state.query='';state.jobs=0;state.prepared=null;state.promise=null;state.runtimeConfig=null;adoptConfig(state);}
      state.query=(state.query?state.query+'\n':'')+text;state.query=state.query.slice(-8192);
      state.querySha=sha256(state.query);state.revision++;state.documentExposure=null;
    },
    async prepare({agent,turn,signal}={}){
      if(closed)throw Error('CONTINUITY_CLOSED');
      const state=entry(agent);signal?.throwIfAborted();
      if(state.turn!==turn||!state.query)return {status:'no-current-user-input'};
      adoptConfig(state);
      if(state.runtimeConfig?.ready===false)return {status:'control-not-ready'};
      if(state.runtimeConfig?.paused===true)return {status:'paused'};
      if(state.prepared?.querySha===state.querySha)return state.prepared;
      if(state.promise?.querySha===state.querySha)return state.promise.value;
      const revision=state.revision,querySha=state.querySha,sid=agent.session.id;
      const task=(async()=>{
        try{
          let restored={candidates:[]};
          if(archive&&(!state.runtimeConfig||state.runtimeConfig.archiveEnabled===true))try{restored=await archive.restore({agent,signal});}catch(e){
            if(signal?.aborted)throw e;
            log({event:'CONTINUITY_ARCHIVE_REBUILD',sessionKey:sessionKey(sid),turn,reason:codeOf(e)});
          }
          for(const candidate of restored.candidates??[]){
            if(typeof memory.hold!=='function'||memory.hold(candidate.id)?.ok!==true)throw Error('CONTINUITY_REVIEW_HOLD_REQUIRED');
          }
          const view=visibleMemory(memory.read(),agent,state);if(view?.ok===false||view?.revision===null||view?.projection?.ok===false)throw Error('CONTINUITY_MEMORY_FAULT');
          const window=await reader.capture({sessionId:sid,signal});signal?.throwIfAborted();
          if(window.records.length===0&&(view.projection?.current??[]).length===0){
            const empty={status:'ready',querySha,sourcePoint:window.point,sourceWindowSha256:window.sha256,recall:[],candidates:[]};
            if(!closed&&sessions.get(sid)===state&&state.revision===revision)state.prepared=empty;
            return empty;
          }
          if(state.jobs>=maxWorkerJobsPerTurn)throw Error('CONTINUITY_WORKER_TURN_BUDGET');state.jobs++;
          const request=workerRequest({window,currentQuery:state.query,memory:view,turn,compact:true,recallExcerpts,
            reviewCandidates:restored.candidates??[]});
          const result=await work({...request,agent,turn,signal,...(state.runtimeConfig?{runtimeConfig:state.runtimeConfig}:{})});signal?.throwIfAborted();
          reader.assertCurrent?.(window);
          if(closed||sessions.get(sid)!==state||state.revision!==revision||agent.phase?.turn!==turn)throw Error('CONTINUITY_STALE_RESULT');
          const reply=validateWorkerReply(result,{window:request.window,memory:request.memory,wire:request.wire,
              isolateProposals:true,requireRecallExcerpts:recallExcerpts,candidates:request.reviewCandidates}),
            settledIds=new Set([...(state.settledIds??[]),...(restored.settledIds??[])]),
            settledContent=new Set([...(state.settledContent??[]),...(restored.settledContent??[])]),
            decisions=new Map(reply.reviews.map(r=>[r.candidateId,r])),
            candidates=[],candidateFailures=[...reply.proposalFailures,...reply.reviewFailures],heldCandidateIds=[],settlements=[],revisedBy=new Map();
          // Settled in this very call: a worker that discards a candidate cannot
          // immediately re-propose the same source and statement as a new action.
          const settledNow=new Set(),
            settledByContent=(source,statement)=>{const key=settlementKey(source,statement);
              return Boolean(key&&(settledContent.has(key)||settledNow.has(key)));};
          // Restored candidates exist at this revision only; an unreviewed candidate stays held and is never offered.
          for(const c of restored.candidates??[]){
            if(settledByContent(c.source,c.statement))continue;
            if(!request.reviewCandidates.some(x=>x.id===c.id)){heldCandidateIds.push(c.id);continue;}
            const decision=decisions.get(c.id);
            if(!decision){heldCandidateIds.push(c.id);continue;}
            if(decision.verdict==='keep'){
              if(typeof memory.approve==='function'&&memory.approve(c.id)?.ok===true)candidates.push(c);
              else candidateFailures.push('MEMORY_REVIEW_APPROVAL_FAILED');
            }
            else{settlements.push({candidateId:c.id,verdict:decision.verdict,statement:c.statement,source:c.source});
              const key=settlementKey(c.source,c.statement);if(key)settledNow.add(key);}
          }
          for(const r of reply.reviews){
            if(r.verdict!=='revise')continue;
            // A review may only restate the candidate from a submitted source; it cannot widen into revise/withdraw of a live entry.
            const input={action:'adopt',source:r.source,statement:r.statement,expectedRevision:view.revision,basis:'interpretation'};
            const proposal=memory.propose(input);
            if(!proposal.ok){candidateFailures.push(proposal.reason??'CONTINUITY_CANDIDATE_REJECTED');continue;}
            if(proposal.status!=='proposed')continue;
            if(settledIds.has(proposal.id)||settledByContent(input.source,input.statement))continue;
            revisedBy.set(r.candidateId,proposal.id);
            if(!candidates.some(c=>c.id===proposal.id))
              candidates.push({...input,id:proposal.id,basis:'interpretation',reviewOf:r.candidateId});
          }
          // Candidate data still has no write capability; only the parent's native tool can commit it.
          for(const p of reply.proposals){
            const input={action:p.action,source:p.source,statement:p.statement,expectedRevision:p.expectedRevision,
              ...(p.basis?{basis:p.basis}:{}),...(p.support?.length?{supportCount:p.support.length}:{}),
              ...(p.previousId!==undefined?{previousId:p.previousId}:{})};
            const proposal=memory.propose(input);
            if(!proposal.ok){candidateFailures.push(proposal.reason??'CONTINUITY_CANDIDATE_REJECTED');continue;}
            // Only an open proposal may be offered; committed, pending, rejected
            // and settled candidates must never be resurrected as advice.
            if(proposal.status!=='proposed')continue;
            if(settledIds.has(proposal.id)||settledByContent(input.source,input.statement))continue;
            if(!candidates.some(c=>c.id===proposal.id))
              candidates.push({...input,id:proposal.id,basis:p.basis,...(p.support?.length?{support:p.support}:{})});
          }
          // A trusted local registry may offer approved literal documents. They
          // still require the parent's native VI_memory_commit and official result.
          // The analysis worker cannot manufacture or read registry paths.
          const documentEpoch=documentStamp(agent)?.epoch;
          state.documentPreparedEpoch=null;
          if(documentEpoch&&typeof documentCandidates==='function'&&typeof documentAuthority==='function'){
            const documents=await documentCandidates({query:state.query,view,sessionId:sid});
            signal?.throwIfAborted();reader.assertCurrent?.(window);
            if(closed||sessions.get(sid)!==state||state.revision!==revision||agent.phase?.turn!==turn
                ||documentStamp(agent)?.epoch!==documentEpoch||memory.read().revision!==view.revision)throw Error('CONTINUITY_STALE_RESULT');
            for(const input of Array.isArray(documents)?documents.slice(0,2):[]){
              if(input?.action!=='adopt'||input?.source?.kind!=='document'||typeof input.statement!=='string'||!input.statement
                  ||input.expectedRevision!==view.revision||documentAuthority({...input.source,subjectId,statement:input.statement})?.ok!==true)continue;
              const proposal=memory.propose(input);
              if(proposal.ok&&proposal.status==='proposed'&&!candidates.some(c=>c.id===proposal.id))
                candidates.unshift({...input,id:proposal.id});
            }
            state.documentPreparedEpoch=documentEpoch;
          }
          state.settledIds=new Set([...settledIds,...settlements.map(s=>s.candidateId)]);
          state.settledContent=new Set([...settledContent,...settlements.map(s=>settlementKey(s.source,s.statement)).filter(Boolean)]);
          const settlementFailures=[];
          if(settlements.length&&typeof memory.settle!=='function')settlementFailures.push('MEMORY_SETTLE_MISSING');
          for(const s of settlements){
            if(typeof memory.settle!=='function')break;
            const closed=memory.settle(s.candidateId);
            if(closed?.ok!==true&&closed?.status!=='settled')settlementFailures.push('MEMORY_CANDIDATE_CLOSE_FAILED');
          }
          if(settlements.length){
            if(typeof archive?.settle==='function'){
              try{await archive.settle({agent,turn,...(signal?{signal}:{}),decisions:settlements.map(s=>({...s,...(revisedBy.has(s.candidateId)?{replacedBy:revisedBy.get(s.candidateId)}:{})}))});}
              catch(e){if(signal?.aborted)throw e;settlementFailures.push(codeOf(e));log({event:'CONTINUITY_SETTLEMENT_UNAVAILABLE',sessionKey:sessionKey(sid),turn,reason:codeOf(e)});}
            }else{settlementFailures.push('ARCHIVE_SETTLE_MISSING');log({event:'CONTINUITY_SETTLEMENT_UNAVAILABLE',sessionKey:sessionKey(sid),turn,reason:'ARCHIVE_SETTLE_MISSING'});}
          }
          const prepared={status:'ready',querySha,sourcePoint:window.point,sourceWindowSha256:request.window.sha256,
            recall:reply.recall,handoff:window.handoff??null,candidates,candidateFailures,heldCandidateIds,
            reviewFailures:reply.reviewFailures,settlementFailures,sourceWindow:request.window};state.prepared=prepared;
          state.lastPrepared={turn,recallCount:reply.recall.length,candidateCount:candidates.length,configurationRevision:state.runtimeConfig?.revision??null};
          log({event:'CONTINUITY_PREPARED',sessionKey:sessionKey(sid),turn,sourcePoint:window.point,
            workerInputSha256:request.inputSha256,sourceWindowSha256:request.window.sha256,budget:request.budget,
            handoffSource:window.handoff?{sessionKey:sessionKey(window.handoff.sessionId),turn:window.handoff.turn,endSequence:window.handoff.endSequence}:null,
            recalledIds:reply.recall.map(x=>x.id),recallProjection:recallExcerpts?'source-excerpts/v1':'legacy',recallFailureCodes:reply.recallFailures,candidateIds:candidates.map(x=>x.id),candidateFailureCodes:candidateFailures,
            reviewedCandidateIds:reply.reviews.map(x=>x.candidateId),heldCandidateIds,settledCandidateIds:settlements.map(x=>x.candidateId),
            reviewFailureCodes:reply.reviewFailures,settlementFailureCodes:settlementFailures,
            ...(state.runtimeConfig?state.lastPrepared:{})});
          return prepared;
        }catch(e){
          if(signal?.aborted)throw e;
          const failed={status:'unavailable',reason:codeOf(e),querySha};
          state.lastPrepared={turn,status:'unavailable',reason:failed.reason,configurationRevision:state.runtimeConfig?.revision??null};
          if(!closed&&sessions.get(sid)===state&&state.revision===revision)state.prepared=failed;
          log({event:'CONTINUITY_UNAVAILABLE',sessionKey:sessionKey(sid),turn,reason:failed.reason});return failed;
        }
      })();
      state.promise={querySha,value:task};
      try{return await task;}finally{if(state.promise?.value===task)state.promise=null;}
    },
    context({agent}={}){
      if(closed||!allowed.has(agent?.session?.id))return '';
      const state=sessions.get(agent.session.id),prepared=state?.agent===agent?state.prepared:null;
      if(state)state.documentExposure=null;
      if(state?.runtimeConfig?.paused||state?.runtimeConfig?.ready===false){try{return projectContinuity({memory:visibleMemory(memory.read(),agent,state),prepared:null,maxCharacters:contextBudget}).text;}catch{return '';}}
      if(prepared?.sourceWindow)try{reader.assertCurrent?.(prepared.sourceWindow);}catch{
        return projectContinuity({memory:visibleMemory(memory.read(),agent,state),prepared:{status:'unavailable',reason:'SOURCE_BINDING_CHANGED'},maxCharacters:contextBudget}).text;
      }
      try{
        const view=visibleMemory(memory.read(),agent,state);if(view?.revision===null||view?.projection?.ok===false)throw Error('CONTINUITY_MEMORY_FAULT');
        let memorySelection;
        if(memorySelector&&state?.agent===agent&&state.turn===agent.phase?.turn&&state.query){
          try{memorySelection=memorySelector.select({view,query:state.query,sessionId:agent.session.id});}
          catch{memorySelection={status:'unavailable'};}
        }
        const stamp=documentStamp(agent);
        const filtered=prepared?{...prepared,candidates:(prepared.candidates??[]).filter(c=>c.source?.kind!=='document'
          ||stamp?.epoch===state.documentPreparedEpoch&&documentAuthority?.({...c.source,subjectId,statement:c.statement})?.ok===true)}:prepared;
        const projected=projectContinuity({memory:view,prepared:filtered,memorySelection,maxCharacters:contextBudget});
        if(state&&stamp&&state.turn===agent.phase?.turn&&state.querySha){
          const ids=projected.metadata.candidateIds.filter(id=>filtered?.candidates?.some(c=>c.id===id&&c.source?.kind==='document'));
          state.documentExposure={epoch:stamp.epoch,turn:state.turn,querySha:state.querySha,revision:view.revision,ids:new Set(ids),expiresAt:Date.now()+120000};
        }
        return projected.text;
      }
      catch{return '【经历连续性】当前记忆视图不可用。身份与当前对话继续保留；涉及缺失历史时明确未知。';}
    },
    canCommitDocument({agent,candidateId,exec}={}){
      const state=sessions.get(agent?.session?.id),candidate=state?.prepared?.candidates?.find(c=>c.id===candidateId);
      if((memory.candidateSourceKind?.(candidateId)??candidate?.source?.kind)!=='document')return true;
      const exposure=state?.documentExposure,stamp=documentStamp(agent);
      if(closed||!candidate||!exposure||exec?.signal?.aborted||state.agent!==agent||!stamp||stamp.epoch!==exposure.epoch
          ||agent.phase?.turn!==exposure.turn||state.querySha!==exposure.querySha||Date.now()>=exposure.expiresAt
          ||!exposure.ids.has(candidateId)||memory.read().revision!==exposure.revision)return false;
      try{reader.assertCurrent?.(state.prepared.sourceWindow);return documentAuthority?.({...candidate.source,subjectId,statement:candidate.statement})?.ok===true;}
      catch{return false;}
    },
    filterDocumentMemory({view,agent,query}={}){return visibleMemory(view,agent,{query});},
    async finalize({agent,turn,signal}={}){
      if(closed||!archive)return {status:'disabled'};
      const state=entry(agent);if(state.turn!==turn||!state.query)return {status:'no-current-user-input'};
      adoptConfig(state);
      if(state.runtimeConfig?.ready===false)return {status:'control-not-ready'};
      if(state.runtimeConfig?.paused===true)return {status:'paused'};
      if(state.runtimeConfig&&state.runtimeConfig.archiveEnabled!==true)return {status:'disabled'};
      finalizing++;
      try{const result=await archive.finalize({agent,turn,signal,...(state.runtimeConfig?{runtimeConfig:state.runtimeConfig}:{}),allowWork:()=>{
        if(state.jobs>=maxWorkerJobsPerTurn)throw Error('CONTINUITY_WORKER_TURN_BUDGET');state.jobs++;
      }});state.lastArchive={status:result.status,turn,...(state.runtimeConfig?{configurationRevision:state.runtimeConfig.revision}:{})};return result;}catch(e){
        state.lastArchive={status:'unavailable',turn,reason:codeOf(e),configurationRevision:state.runtimeConfig?.revision??null};
        log({event:'CONTINUITY_ARCHIVE_UNAVAILABLE',sessionKey:sessionKey(agent.session.id),turn,reason:codeOf(e)});
        return {status:'unavailable',reason:codeOf(e)};
      }finally{finalizing--;}
    },
    status(){
      const worker=typeof work.status==='function'?work.status():null;
      return {closed,pendingJobs:Number.isSafeInteger(worker?.pendingJobs)&&worker.pendingJobs>=0?worker.pendingJobs:null,
        pendingOperations:finalizing+[...sessions.values()].filter(s=>s.promise!==null).length,
        sessions:[...sessions.values()].map(s=>({sessionKey:sessionKey(s.agent.session.id),turn:s.turn,jobsUsed:s.jobs,
          configurationRevision:s.runtimeConfig?.ready?s.runtimeConfig.revision:null,paused:s.runtimeConfig?.paused??null,
          lastPrepared:s.lastPrepared?{...s.lastPrepared}:null,lastArchive:s.lastArchive?{...s.lastArchive}:null}))};
    },
    invalidate(agent){const sid=agent?.session?.id,state=sessions.get(sid);if(state?.agent===agent)sessions.delete(sid);},
    dispose(){closed=true;archive?.dispose();memorySelector?.dispose();documentView?.dispose();sessions.clear();},
  };
}
