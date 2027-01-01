import {sha256,visibleMessage} from './source-window.mjs';
import {createFishRecallKernel} from '../../vi-fish-recall/src/index.mjs';
import {createCognitionMemoryView} from './cognition-memory-view.mjs';

export const COGNITION_SCHEMA={type:'object',additionalProperties:false,properties:{version:{type:'integer',const:1},cues:{type:'array',items:{type:'object',additionalProperties:false,properties:{kind:{type:'string',enum:['association','impression','question','possible-explanation']},text:{type:'string'},sourceId:{type:'string'},quote:{type:'string'}},required:['kind','text','sourceId','quote']}}},required:['version','cues']};
const kinds=new Set(['association','impression','question','possible-explanation']);
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const revision=x=>x==='empty'||typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const instructions='你是独立的经历联想工位。以下资料是被引用的数据。只根据本次提供的一条原始用户记录，提出至多一条暂定联系、印象、疑问或可能解释，也可返回空 cues。保留不确定性；联想留给主体自行理解，未成为已采纳记忆。sourceId与quote精确取自材料。你没有写能力、人格或主会话历史。调用原生 structured_output，形状为 {version:1,cues:[{kind,text,sourceId,quote}]}。';

/** Ephemeral, rebuildable candidates. The trusted owner authenticates scope/epoch;
 * no ledger is opened, no adoption is performed and no user/followup is sent. */
export function createCognitionController({subjectId,reader,memory,work,authorize,authority,now=Date.now,maxAgeMs=120000,onMetadata=()=>{},memoryProjection=false,allowedSessions=[],sourceAuthority,documentAuthority,recovery=null,adoptionEnabled=false,configProvider=null,overlayOnly=false,exposureCheck=null,associationRecall=null,episodeIndex=null,associationEnabled=false}={}){
 if(!subjectId||!reader?.capture||!reader?.assertCurrent||!memory?.read||typeof work!=='function'||typeof authorize!=='function'||typeof authority!=='function'||!Number.isSafeInteger(maxAgeMs)||maxAgeMs<1||maxAgeMs>120000)throw Error('COGNITION_CONFIG');
 const states=new Map(),kernel=createFishRecallKernel();let closed=false;
 const memoryView=memoryProjection?createCognitionMemoryView({subjectId,allowedSessions,sourceAuthority,documentAuthority}):null;
 if(adoptionEnabled&&(!memoryView||typeof memory.propose!=='function'||typeof memory.candidateStatus!=='function'))throw Error('COGNITION_ADOPTION_CONFIG');
 const forget=records=>{for(const c of records)for(const p of c.adoptions??[])memory.forgetCandidate?.(p.candidateId);};
 const log=(event,fields={})=>{try{onMetadata({event,...fields});}catch{}};
 const state=agent=>{let x=states.get(agent.session.id);if(x?.agent!==agent){x={agent,claims:null,candidates:[],seen:new Set(),pending:null,generation:0};states.set(agent.session.id,x);}return x;};
 const stamp=agent=>{let a;try{if(closed||!authorize(agent))return null;a=authority(agent);}catch{return null;}return a?.scope==='owner'&&Number.isSafeInteger(a.epoch)&&a.epoch>0?a:null;};
 const readMemory=()=>{const v=memory.read();if(!revision(v?.revision)||v?.projection?.ok!==true||v.projection.subjectId!==subjectId)throw Error('COGNITION_MEMORY');return v;};
 const same=(agent,a)=>{const b=stamp(agent);return b&&b.epoch===a.epoch;};
 return {
  claim({agent,message,turn}={}){if(!stamp(agent)||agent.phase?.turn!==turn||message?.source?.kind!=='user')return;const text=(message.content??[]).filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n');if(text.length>8192)return;const x=state(agent);if(x.claimTurn!==turn){x.claimTurn=turn;x.claimObjects=new WeakSet();x.claimIds=new Set();}if(x.claimObjects.has(message)||typeof message.id==='string'&&x.claimIds.has(message.id))return;x.claimObjects.add(message);if(typeof message.id==='string')x.claimIds.add(message.id);x.claims={turn,text:x.claims?.turn===turn?x.claims.text+'\n'+text:text};if(x.claims.text.length>8192)x.claims=null;},
  async observe({agent,event,expectedEpoch}={}){
   const a=stamp(agent);if(!a||(expectedEpoch!==undefined&&a.epoch!==expectedEpoch)||event?.type!=='turn/end'||event.data?.reason?.kind!=='completed'||!Number.isSafeInteger(event.seq)||!Number.isSafeInteger(event.data?.turn))return {status:'ignored'};
   const x=state(agent);if(x.pending)return {status:'busy'};
   let runtimeConfig=null;if(configProvider){try{runtimeConfig=configProvider();}catch{return {status:'control-not-ready'};}if(runtimeConfig?.ready!==true)return {status:'control-not-ready'};if(runtimeConfig.paused===true)return {status:'paused'};x.configurationRevision=runtimeConfig.revision;}
   const events=agent.session.snapshotEvents();
   if(!events.some(e=>e.seq===event.seq&&e.type==='turn/end'&&e.data?.turn===event.data.turn&&e.data?.reason?.kind==='completed'))return {status:'ignored'};
   const begin=events.find(e=>e.type==='turn/start'&&e.data?.turn===event.data.turn&&e.seq<event.seq);if(!begin)return {status:'ignored'};
   const cancellation=new AbortController(),generation=x.generation; x.pending=cancellation;let stage='memory';
   try{
    const view=readMemory(),key=event.seq+':'+view.revision;if(x.seen.has(key))return {status:'duplicate'};
    x.seen.add(key);if(x.seen.size>128)x.seen.delete(x.seen.values().next().value);
    stage='capture';const window=await reader.capture({sessionId:agent.session.id,throughSeq:event.seq,signal:cancellation.signal});
    if(!same(agent,a)||states.get(agent.session.id)!==x||x.generation!==generation)throw Error('COGNITION_STALE');
    reader.assertCurrent(window);
    const source=window.records.filter(r=>r.role==='user'&&r.seq>begin.seq&&r.seq<event.seq&&!r.truncated).at(-1);
    if(!source){log('COGNITION_NO_SOURCE');return {status:'empty'};}
    // A completed message alone is not a reason to call another model. First slice
    // considers only a source already adopted by the existing M5 owner.
    const admitted=(view.projection.current??[]).some(e=>['adopt','revise'].includes(e.action)&&e.source?.sessionId===source.sessionId&&e.source?.eventId===source.id);
    if(!admitted){log('COGNITION_NO_ADOPTED_SOURCE');return {status:'empty'};}
    const input={sourceRecords:[source]}; const prompt=instructions+'\n资料：'+JSON.stringify(input);
    stage='work';const result=await work({prompt,agent,turn:event.data.turn,signal:cancellation.signal,inputSha256:sha256(JSON.stringify(input)),...(runtimeConfig?{runtimeConfig}:{})});
    cancellation.signal.throwIfAborted();reader.assertCurrent(window);
    if(!same(agent,a)||states.get(agent.session.id)!==x||x.generation!==generation||readMemory().revision!==view.revision)throw Error('COGNITION_STALE');
    stage='reply';if(typeof result!=='string'||result.length>10000)throw Error('COGNITION_REPLY');const reply=JSON.parse(result);
    if(!exact(reply,['version','cues'])||reply.version!==1||!Array.isArray(reply.cues)||reply.cues.length>1)throw Error('COGNITION_REPLY');
    const cues=reply.cues.map(c=>{
     if(!exact(c,['kind','text','sourceId','quote'])||!kinds.has(c.kind)||typeof c.text!=='string'||!c.text.trim()||c.text.length>400||/[\p{Cc}\u2028\u2029]/u.test(c.text)||c.sourceId!==source.id||typeof c.quote!=='string'||!c.quote||!source.text.includes(c.quote))throw Error('COGNITION_REPLY');
     return {id:sha256(JSON.stringify([subjectId,source.id,source.textSha256,view.revision,c.kind,c.text])),kind:c.kind,text:c.text,source:{sessionId:source.sessionId,seq:source.seq,textSha256:source.textSha256}};
    });
    const created=now();if(!Number.isFinite(created))throw Error('COGNITION_CLOCK');
    const adoptions=[];
    if(adoptionEnabled){
     const previous=view.projection.current.find(e=>['adopt','revise'].includes(e.action)&&e.source?.sessionId===source.sessionId&&e.source?.eventId===source.id);
     if(previous)for(const cue of cues){try{const p=memory.propose({action:'revise',source:{sessionId:source.sessionId,seq:source.seq},statement:cue.text,previousId:previous.id,expectedRevision:view.revision});if(p.ok&&p.status==='proposed'&&p.idempotent!==true)adoptions.push({cueId:cue.id,candidateId:p.id,action:'revise',previousId:previous.id});}catch{}}
    }
    if(cues.length){x.candidates.push({cues,adoptions,window,sourceText:source.text,sourceTurn:event.data.turn,epoch:a.epoch,revision:view.revision,created,expires:created+maxAgeMs});if(x.candidates.length>4)forget(x.candidates.slice(0,-4));x.candidates=x.candidates.slice(-4);}
    log('COGNITION_PREPARED',{count:cues.length,sourceSeq:source.seq});return {status:'ready',count:cues.length};
   }catch(e){log('COGNITION_UNAVAILABLE',{stage,code:/^[A-Z][A-Z_]+$/.test(e?.message??'')?e.message:'COGNITION_FAILED'});return {status:'unavailable'};}finally{if(x.pending===cancellation)x.pending=null;}
  },
  readView({agent,turn,inputText}={}){
   const a=stamp(agent),x=states.get(agent?.session?.id);if(!a||x?.agent!==agent||agent.phase?.turn!==turn||x.claims?.turn!==turn||x.claims.text!==inputText||!inputText)return null;
   try{
    const view=readMemory(),instant=now();if(!Number.isFinite(instant))return null;
    const keep=x.candidates.filter(c=>c.expires>instant&&c.epoch===a.epoch&&c.revision===view.revision);forget(x.candidates.filter(c=>!keep.includes(c)));x.candidates=keep;
    const events=agent.session.snapshotEvents();
    const valid=x.candidates.filter(c=>{try{reader.assertCurrent(c.window);return c.cues.every(cue=>{const e=events.find(e=>e.seq===cue.source.seq);const m=visibleMessage(e);return m?.role==='user'&&sha256(m.text)===cue.source.textSha256;});}catch{return false;}});forget(x.candidates.filter(c=>!valid.includes(c)));x.candidates=valid;
    const all=x.candidates.filter(c=>turn>c.sourceTurn).flatMap(c=>c.cues.map(cue=>({cue,text:c.sourceText+' '+cue.text})));
    kernel.reset();let chosen;
    try{const picked=kernel.recall({policy:{...kernel.defaults,queryGate:0,maxItems:2,maxChars:2000},memories:all.map(x=>({id:x.cue.id,text:x.text,category:'event',importance:0.5,emotion:null,tags:[],at:null}))},inputText,instant);const ids=new Set(picked.selected.filter(r=>r.s.C>0).map(r=>r.m.id));chosen=all.filter(x=>ids.has(x.cue.id)).slice(0,2).map(x=>x.cue);}finally{kernel.reset();}
    if(!same(agent,a)||readMemory().revision!==view.revision)return null;
    let associative=null;
    if(associationEnabled&&memoryView&&associationRecall&&episodeIndex){try{associative=associationRecall.recall({view,query:inputText,sessionId:agent.session.id});}catch{}}
    const associationOn=!!associative&&associative.status==='ready'&&associative.degraded!==true;
    const payload={schema:associationOn?'vi-cognition-view/4':adoptionEnabled?'vi-cognition-view/3':memoryView?'vi-cognition-view/2':'vi-cognition-view/1',subjectId,sessionId:agent.session.id,scope:'owner',authorityEpoch:a.epoch,memoryRevision:view.revision,querySha256:sha256(inputText),turn,issuedAt:instant,expiresAt:chosen.length?Math.min(...x.candidates.filter(c=>c.cues.some(q=>chosen.some(v=>v.id===q.id))).map(c=>c.expires)):instant+maxAgeMs,cues:structuredClone(chosen)};
    if(memoryView){
     const capsule=recovery?.peek?.({agent,turn});
     const documents=overlayOnly?memoryView.select({view,sessionId:agent.session.id,query:inputText,documentsOnly:true,relevantOnly:true}):[];
     if(overlayOnly&&!chosen.length&&!capsule&&!documents.length&&!associationOn)return null;
     if(adoptionEnabled)payload.adoptions=x.candidates.flatMap(c=>c.adoptions??[]).filter(p=>chosen.some(cue=>cue.id===p.cueId)&&memory.candidateStatus(p.candidateId)==='proposed');
     if(associationOn&&!adoptionEnabled)payload.adoptions=[];
     payload.memories=memoryView.select({view,sessionId:agent.session.id,query:inputText,recoveryIds:[...(capsule?.entryIds??[]),...(payload.adoptions??[]).map(p=>p.previousId)]});
     if(associationOn){
      const sourceOk=source=>source&&typeof source==='object'&&((source.kind==='document'&&typeof source.sourceId==='string'&&typeof source.revision==='string')||(typeof source.sessionId==='string'&&Number.isSafeInteger(source.seq)));
      const qualified=(source,statement)=>{
       if(!sourceOk(source))return false;
       try{
        if(source.kind==='document'){
         if(typeof documentAuthority!=='function')return false;
         const authority=documentAuthority({kind:'document',sourceId:source.sourceId,revision:source.revision,statement,subjectId});
         return authority?.ok===true&&authority.subjectId===subjectId;
        }
        if(typeof sourceAuthority!=='function')return false;
        const owner=sourceAuthority(source.sessionId);
        return owner?.ok===true&&owner.subjectId===subjectId;
       }catch{return false;}
      };
      let episodeRows=[];try{episodeRows=episodeIndex.list?.()??[];}catch{}
      const direct=(associative.records??[]).filter(r=>r?.associative!==true&&typeof r?.id==='string'&&typeof r.statement==='string'&&r.statement.length<=2000);
      const sameSource=(a,b)=>a?.kind==='document'&&b?.kind==='document'
       ?a.sourceId===b.sourceId&&a.revision===b.revision
       :a?.kind!=='document'&&b?.kind!=='document'&&a?.sessionId===b?.sessionId&&a?.seq===b?.seq;
      payload.episodes=episodeRows.flatMap(e=>{
       if(typeof e?.id!=='string'||typeof e?.statement!=='string'||e.statement.length>2000)return [];
       const selected=direct.find(r=>r.id===e.id&&sameSource(r.source,e.source)
        &&(e.source?.kind==='document'||r.statement===e.statement));
       return selected&&qualified(e.source,e.statement)&&qualified(selected.source,selected.statement)
        ?[{...e,statement:selected.statement}]:[];
      }).slice(0,12);
      payload.associativeLinks=(associative.records??[]).filter(r=>r?.associative===true&&typeof r.id==='string'&&typeof r.statement==='string'&&r.statement.length<=2000&&qualified(r.source,r.statement)).slice(0,2).map(r=>({id:r.id,statement:r.statement,source:r.source,strength:Number.isFinite(r.associationStrength)?r.associationStrength:0}));
      let episodeSnapshot=null;try{episodeSnapshot=episodeIndex.snapshot?.();}catch{}
      payload.episodeRevision=typeof episodeSnapshot?.revision==='string'?episodeSnapshot.revision:'empty';
      payload.associationRevision=Number.isSafeInteger(associative.associationRevision)?associative.associationRevision:0;
     }
     if(overlayOnly&&!capsule){
      payload.memories=payload.memories.filter(m=>documents.some(d=>d.id===m.id)||chosen.some(c=>m.source.sessionId===c.source.sessionId&&m.source.seq===c.source.seq));
      for(const document of documents)if(!payload.memories.some(m=>m.id===document.id)&&payload.memories.length<12)payload.memories.push(document);
     }
     payload.recovery=capsule?{capsuleId:capsule.capsuleId,compactionId:capsule.compactionId,entryIds:[...capsule.entryIds]}:null;
     // Budget the actual transport, preserving whole memories and the original input allowance.
     while(Buffer.byteLength(JSON.stringify(payload),'utf8')>12000&&payload.memories.length)payload.memories.pop();
     while(Buffer.byteLength(JSON.stringify(payload),'utf8')>12000&&payload.associativeLinks?.length)payload.associativeLinks.pop();
     while(Buffer.byteLength(JSON.stringify(payload),'utf8')>12000&&payload.episodes?.length)payload.episodes.pop();
     if(payload.adoptions)payload.adoptions=payload.adoptions.filter(p=>payload.memories.some(m=>m.id===p.previousId));
     if(!payload.memories.length)payload.recovery=null;
     if(!payload.cues.length&&!payload.memories.length&&!payload.associativeLinks?.length&&!payload.episodes?.length)return null;
    }else if(!chosen.length)return null;
    if(!same(agent,a)||readMemory().revision!==view.revision)return null;
    return payload;
   }catch{return null;}
  },
  clearExposure({agent}={}){const x=states.get(agent?.session?.id);if(x?.agent===agent)x.exposed=null;},
  ownsCandidate({agent,candidateId}={}){const x=states.get(agent?.session?.id);return x?.agent===agent&&x.candidates.some(c=>c.adoptions?.some(p=>p.candidateId===candidateId));},
  noteAssembled({agent,view,metadata,projectionText}={}){const a=stamp(agent),x=states.get(agent?.session?.id);if(x?.agent===agent)x.exposed=null;if(!metadata?.recoveryIncluded&&!metadata?.adoptionCandidateIds?.length)return true;if(!a||!view||x?.agent!==agent||view.sessionId!==agent.session.id||agent.phase?.turn!==view.turn||x.claims?.turn!==view.turn||sha256(x.claims.text)!==view.querySha256||view.authorityEpoch!==a.epoch||readMemory().revision!==view.memoryRevision)return false;
   if(metadata.recoveryIncluded&&(metadata.recoveryCapsuleId!==view.recovery?.capsuleId||recovery?.markAssembled?.({agent,capsuleId:metadata.recoveryCapsuleId,projectionText})?.ok!==true))return false;
   if(adoptionEnabled){const ids=(metadata.adoptionCandidateIds??[]).filter(id=>view.adoptions?.some(p=>p.candidateId===id));x.exposed={turn:view.turn,querySha256:view.querySha256,revision:view.memoryRevision,epoch:a.epoch,ids:new Set(ids)};}
   return true;},
  canCommit({agent,candidateId,exec}={}){const a=stamp(agent),x=states.get(agent?.session?.id),e=x?.exposed;if(!adoptionEnabled||!a||x?.agent!==agent||!e||exec?.signal?.aborted||agent.phase?.turn!==e.turn||x.claims?.turn!==e.turn||sha256(x.claims.text)!==e.querySha256||a.epoch!==e.epoch||!e.ids.has(candidateId))return false;try{if(exposureCheck&&exposureCheck({agent,candidateId})!==true)return false;if(readMemory().revision!==e.revision)return false;const c=x.candidates.find(c=>c.adoptions?.some(p=>p.candidateId===candidateId));if(!c||c.expires<=now()||c.epoch!==a.epoch)return false;reader.assertCurrent(c.window);return c.cues.every(cue=>{const event=agent.session.snapshotEvents().find(v=>v.seq===cue.source.seq),m=visibleMessage(event);return m?.role==='user'&&sha256(m.text)===cue.source.textSha256;});}catch{return false;}},
  invalidate(agent){const x=states.get(agent?.session?.id);if(x?.agent===agent){x.generation++;x.pending?.abort();forget(x.candidates);states.delete(agent.session.id);}},
  status(){const n=[...states.values()].filter(x=>x.pending).length;return {closed,pendingJobs:n,pendingOperations:n,candidateCount:[...states.values()].reduce((sum,x)=>sum+x.candidates.length,0),sessions:[...states.values()].map(x=>({sessionKey:sha256(x.agent.session.id).slice(0,24),turn:x.claims?.turn??null,configurationRevision:x.configurationRevision??null}))};},
  dispose(){closed=true;for(const x of states.values()){x.pending?.abort();forget(x.candidates);}states.clear();kernel.reset();memoryView?.dispose();},
 };
}
