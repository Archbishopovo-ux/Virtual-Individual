import {createHash} from 'node:crypto';
import {createSubjectActionGate,GATE_REASON} from '../../vi-living-subject/src/subject-action-gate.mjs';

const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const nonempty=v=>typeof v==='string'&&v.length>0;
const sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const revision=v=>v==='empty'||(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v));
const isDocumentSource=v=>plain(v)&&v.kind==='document';
const validDocumentSource=v=>isDocumentSource(v)&&nonempty(v.sourceId)&&nonempty(v.revision)&&v.revision.length<=128;
const normalizeSource=v=>isDocumentSource(v)
  ?{kind:'document',sourceId:v.sourceId,revision:v.revision}
  :{sessionId:v.sessionId,seq:v.seq};
const actions=new Set(['adopt','revise','withdraw','decline']);
// Basis is interpretation metadata, not part of candidate identity: the same
// statement keeps its id if only its evidence label is refined.
const bases=new Set(['user-fact','experience','interpretation','tendency']);
const gateReasons=new Map(Object.entries(GATE_REASON).map(([k,v])=>[v,'M5_'+k]));
const reasonOf=v=>typeof v?.detail==='string'&&/^MEMORY_[A-Z_]+$/.test(v.detail)?v.detail:gateReasons.get(v?.reason)??'MEMORY_COMMIT_REJECTED';
export const MEMORY_COMMIT_PARAMETERS={type:'object',additionalProperties:false,properties:{candidateId:{type:'string',pattern:'^memory-[a-f0-9]{64}$'}},required:['candidateId']};
export const MEMORY_COMMIT_OUTPUT={schema:{type:'object',properties:{status:{type:'string'},callId:{type:'string'},candidateId:{type:'string'}},required:['status','callId','candidateId'],additionalProperties:false},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]};

/** Private adapter over the existing M5 writer. A worker receives candidates, never this port. */
export function createContinuityMemoryPort({subjectId,allowedSessions,sidecar,writer,resolver,ports,resolveSourceRef,resolveDocumentSourceRef,documentAuthority,verifyActionSource,now}={}){
  if(!nonempty(subjectId)||!Array.isArray(allowedSessions)||!allowedSessions.length||allowedSessions.some(x=>!nonempty(x)))throw Error('MEMORY_BAD_CONFIG');
  if(typeof sidecar?.entries!=='function'||typeof sidecar?.currentSelf!=='function'||typeof writer?.appendSubjectAction!=='function'
    ||typeof resolver?.sessionOwner!=='function'||typeof ports?.getSession!=='function'||typeof resolveSourceRef!=='function'||typeof verifyActionSource!=='function')throw Error('MEMORY_BAD_PORTS');
  const allowed=new Set(allowedSessions),candidates=new Map(),pending=new Map(),receipts=new Map(),basisByEntry=new Map();
  let disposed=false,bound=false,unbind=null;
  const typed=projection=>{
    if(!basisByEntry.size||!Array.isArray(projection?.current))return projection;
    return {...projection,current:projection.current.map(entry=>{
      const meta=basisByEntry.get(entry?.id);return meta?{...entry,...meta}:entry;})};
  };
  const read=()=>{
    if(disposed)return {revision:null,projection:{ok:false,reason:'MEMORY_DISPOSED'}};
    try{
      const projection=typed(sidecar.currentSelf()),entries=sidecar.entries();
      if(projection?.ok!==true||projection.subjectId!==subjectId||!Array.isArray(projection.current)||!Array.isArray(entries))return {revision:null,projection:{ok:false,reason:'MEMORY_UNAVAILABLE'}};
      const head=entries.length?entries.at(-1)?.hash:'empty';
      if(!revision(head))return {revision:null,projection:{ok:false,reason:'MEMORY_UNAVAILABLE'}};
      return {revision:head,projection};
    }catch{return {revision:null,projection:{ok:false,reason:'MEMORY_UNAVAILABLE'}};}
  };
  const check=c=>{
    const view=read();if(view.projection.ok!==true)return 'MEMORY_UNAVAILABLE';
    if(view.revision!==c.expectedRevision)return 'MEMORY_STALE_REVISION';
    if(c.action==='revise'&&!view.projection.current.some(e=>e.id===c.previousId))return 'MEMORY_PREVIOUS_NOT_CURRENT';
    return null;
  };
  const ownerOf=sid=>{
    try{const owner=resolver.sessionOwner(sid);return owner?.ok===true&&Number.isSafeInteger(owner.snapshotVersion)&&owner.snapshotVersion>0?owner:null;}catch{return null;}
  };
  const guardedWriter={appendSubjectAction(input){
    const op=pending.get(input?.occurrence?.callId);
    if(disposed||!op)return {ok:false,reason:'MEMORY_NO_TRUSTED_PENDING'};
    const c=candidates.get(op.candidateId),bad=check(c);
    if(bad)return {ok:false,reason:bad};
    if(typeof op.authorizeResult==='function'){
      try{if(op.authorizeResult({agent:op.agent,candidateId:op.candidateId,exec:op.exec})!==true)return {ok:false,reason:'MEMORY_COMMIT_AUTHORITY_CHANGED'};}
      catch{return {ok:false,reason:'MEMORY_COMMIT_AUTHORITY_CHANGED'};}
    }
    if(isDocumentSource(c.source)){
      // Recheck revocation/content at the official result, not only at execute.
      try{const authority=documentAuthority?.({...c.source,subjectId,statement:c.statement});
        if(authority?.ok!==true||authority.subjectId!==subjectId)return {ok:false,reason:'MEMORY_DOCUMENT_AUTHORITY_CHANGED'};}
      catch{return {ok:false,reason:'MEMORY_DOCUMENT_AUTHORITY_CHANGED'};}
    }
    if(!isDocumentSource(c.source)){
      const owner=ownerOf(c.source.sessionId);
      if(!owner||owner.subjectId!==subjectId||owner.snapshotVersion!==op.sourceVersion)return {ok:false,reason:'MEMORY_SOURCE_QUALIFICATION_CHANGED'};
    }
    for(const source of c.supportSources??[]){
      if(isDocumentSource(source)){
        try{const authority=documentAuthority?.({...source,subjectId,statement:c.statement});
          if(authority?.ok!==true||authority.subjectId!==subjectId)return {ok:false,reason:'MEMORY_SUPPORT_SOURCE_CHANGED'};}
        catch{return {ok:false,reason:'MEMORY_SUPPORT_SOURCE_CHANGED'};}
        continue;
      }
      const owner=ownerOf(source.sessionId);
      if(!owner||owner.subjectId!==subjectId)return {ok:false,reason:'MEMORY_SUPPORT_SOURCE_CHANGED'};
    }
    try{return writer.appendSubjectAction(input);}catch{return {ok:false,reason:'MEMORY_WRITE_FAILED'};}
  }};
  const gate=createSubjectActionGate({resolver,ports,verifyActionSource,writer:guardedWriter,allowedSubjects:[subjectId],allowedSessions:[...allowed],...(now?{now}:{})});
  const propose=(input,{reviewRequired=false,excludedCandidateIds}={})=>{
    if(disposed)return {ok:false,reason:'MEMORY_DISPOSED'};
    const doc=isDocumentSource(input?.source);
    const sourceKeys=doc?['kind','sourceId','revision']:['sessionId','seq'];
    const rawSupport=input?.supportSources;
    const supportOk=rawSupport===undefined||(Array.isArray(rawSupport)&&rawSupport.length>0&&rawSupport.length<=8
      &&rawSupport.every(source=>{
        if(!plain(source))return false;
        const document=isDocumentSource(source);
        const keys=document?['kind','sourceId','revision']:['sessionId','seq'];
        return Object.keys(source).every(k=>keys.includes(k))
          &&(document?validDocumentSource(source):(nonempty(source.sessionId)&&Number.isSafeInteger(source.seq)&&source.seq>=0));
      }));
    if(!plain(input)||Object.keys(input).some(k=>!['action','source','statement','previousId','expectedRevision','basis','supportCount','supportSources'].includes(k))
      ||!actions.has(input.action)||!plain(input.source)||Object.keys(input.source).some(k=>!sourceKeys.includes(k))
      ||(doc?!validDocumentSource(input.source):(!nonempty(input.source.sessionId)||!Number.isSafeInteger(input.source.seq)||input.source.seq<0))
      ||!supportOk
      ||!revision(input.expectedRevision)
      ||(input.statement!==undefined&&input.statement!==null&&(typeof input.statement!=='string'||input.statement.length>2000))
      ||(input.basis!==undefined&&!bases.has(input.basis))
      ||(input.supportCount!==undefined&&(!Number.isSafeInteger(input.supportCount)||input.supportCount<1||input.supportCount>4))
      ||(['revise','withdraw','decline'].includes(input.action)&&!nonempty(input.previousId)))return {ok:false,reason:'MEMORY_BAD_CANDIDATE'};
    if(input.basis==='experience'&&['adopt','revise'].includes(input.action))return {ok:false,reason:'MEMORY_EXPERIENCE_UNVERIFIED'};
    const basis=input.basis==='user-fact'?'interpretation':input.basis;
    const supportSources=rawSupport===undefined?null:[...new Map(rawSupport.map(source=>{const normalized=normalizeSource(source);return [JSON.stringify(normalized),normalized];})).values()];
    const normalized=normalizeSource(input.source);
    if(supportSources&&!supportSources.some(source=>JSON.stringify(source)===JSON.stringify(normalized)))supportSources.unshift(normalized);
    const c={action:input.action,source:normalized,statement:input.statement??null,previousId:input.previousId??null,expectedRevision:input.expectedRevision,...(supportSources?{supportSources}:{})};
    const id='memory-'+sha({subjectId,...c}),known=candidates.get(id);
    if(excludedCandidateIds instanceof Set&&excludedCandidateIds.has(id))return {ok:false,reason:'MEMORY_CANDIDATE_SETTLED'};
    // A completed duplicate refers to its earlier receipt; it never schedules another write.
    if(known?.status==='committed')return {ok:true,id,idempotent:true,status:'committed'};
    if(doc){
      // 文档来源不伪造 sessionId/seq；真实定位由注入的文档解析器提供，缺适配器即 fail-closed。
      if(typeof resolveDocumentSourceRef!=='function')return {ok:false,reason:'MEMORY_DOCUMENT_ADAPTER_REQUIRED'};
      if(typeof documentAuthority!=='function')return {ok:false,reason:'MEMORY_DOCUMENT_AUTHORITY_REQUIRED'};
      if(['adopt','revise'].includes(input.action)&&!nonempty(input.statement))return {ok:false,reason:'MEMORY_BAD_CANDIDATE'};
    }else{
      const owner=ownerOf(c.source.sessionId);
      if(!owner)return {ok:false,reason:'MEMORY_SOURCE_NOT_QUALIFIED'};
      if(owner.subjectId!==subjectId)return {ok:false,reason:'MEMORY_CROSS_SUBJECT_SOURCE'};
    }
    if(supportSources){
      for(const source of supportSources){
        if(isDocumentSource(source)){
          if(typeof documentAuthority!=='function')return {ok:false,reason:'MEMORY_DOCUMENT_AUTHORITY_REQUIRED'};
          let authority;try{authority=documentAuthority({...source,subjectId,statement:c.statement,action:c.action});}catch{return {ok:false,reason:'MEMORY_SUPPORT_SOURCE_CHANGED'};}
          if(authority?.ok!==true||authority.subjectId!==subjectId)return {ok:false,reason:'MEMORY_SUPPORT_SOURCE_CHANGED'};
          continue;
        }
        const owner=ownerOf(source.sessionId);
        if(!owner)return {ok:false,reason:'MEMORY_SOURCE_NOT_QUALIFIED'};
        if(owner.subjectId!==subjectId)return {ok:false,reason:'MEMORY_CROSS_SUBJECT_SOURCE'};
      }
    }
    if(doc){
      let authority;try{authority=documentAuthority({...c.source,subjectId,statement:c.statement,action:c.action});}catch{return {ok:false,reason:'MEMORY_DOCUMENT_AUTHORITY_CHANGED'};}
      if(authority?.ok!==true||authority.subjectId!==subjectId)return {ok:false,reason:'MEMORY_DOCUMENT_AUTHORITY_CHANGED'};
    }
    const bad=check(c);if(bad)return {ok:false,reason:bad};
    if(known){if(reviewRequired&&known.status==='proposed')known.status='held';return {ok:true,id,idempotent:true,status:known.status};}
    const status=reviewRequired?'held':'proposed';
    candidates.set(id,{...c,status,...(basis?{basis}:{}),...(input.supportCount?{supportCount:input.supportCount}:{})});
    return {ok:true,id,idempotent:false,status};
  };
  const hold=candidateId=>{
    if(disposed)return {ok:false,reason:'MEMORY_DISPOSED'};
    const c=candidates.get(candidateId);if(!c||!['held','proposed'].includes(c.status))return {ok:false,reason:'MEMORY_CANDIDATE_NOT_OPEN'};
    c.status='held';return {ok:true,id:candidateId,status:'held'};
  };
  const approve=candidateId=>{
    if(disposed)return {ok:false,reason:'MEMORY_DISPOSED'};
    const c=candidates.get(candidateId);if(!c||c.status!=='held')return {ok:false,reason:'MEMORY_CANDIDATE_NOT_HELD'};
    const bad=check(c);if(bad)return {ok:false,reason:bad};
    c.status='proposed';return {ok:true,id:candidateId,status:'proposed'};
  };
  const settle=candidateId=>{
    if(disposed)return {ok:false,reason:'MEMORY_DISPOSED'};
    const c=candidates.get(candidateId);
    if(!c)return {ok:false,reason:'MEMORY_UNKNOWN_CANDIDATE'};
    if(c.status==='settled')return {ok:true,id:candidateId,status:'settled',idempotent:true};
    // A candidate already committed or in flight is not silently reopened.
    if(!['proposed','held'].includes(c.status))return {ok:false,reason:'MEMORY_CANDIDATE_NOT_OPEN'};
    c.status='settled';return {ok:true,id:candidateId,status:'settled',idempotent:false};
  };
  const receipt=callId=>{
    const known=receipts.get(callId);if(known)return {...known};
    const op=pending.get(callId);if(op)return {known:true,status:'pending',callId,candidateId:op.candidateId};
    // Cold recovery consults the same M5 ledger; a missing candidate association stays unknown.
    if(!disposed&&nonempty(callId)&&read().projection.ok===true){
      try{
        const entry=sidecar.entries().find(e=>e.occurrence?.callId===callId);
        if(entry)return {known:true,status:'committed',callId,entryId:entry.id,candidateId:null,recovered:true};
      }catch{/* A fault is never reported as a successful receipt. */}
    }
    return {known:false,status:'unknown',callId};
  };
  const ensureOwner=async sid=>{
    let owner=ownerOf(sid);
    if(!owner&&typeof resolver.verify==='function'){
      try{await resolver.verify(sid,{expectSubjectId:subjectId});}catch{/* No arbitrary host error text escapes. */}
      owner=ownerOf(sid);
    }
    if(!owner)throw Error('MEMORY_SOURCE_NOT_QUALIFIED');
    if(owner.subjectId!==subjectId)throw Error('MEMORY_CROSS_SUBJECT_SOURCE');
    return owner;
  };
  const toolDefinition=({name='VI_memory_commit',authorize,authorizeResult}={})=>{
    if(!nonempty(name)||typeof authorize!=='function')throw Error('MEMORY_AUTHORIZE_REQUIRED');
    if(authorizeResult!==undefined&&typeof authorizeResult!=='function')throw Error('MEMORY_AUTHORIZE_REQUIRED');
    return {
      name,description:'Commit an already proposed VI memory candidate. Execution only creates pending; official native result and receipt determine persistence.',
      parameters:MEMORY_COMMIT_PARAMETERS,
      output:MEMORY_COMMIT_OUTPUT,
      async execute(args,exec){
        if(disposed)throw Error('MEMORY_DISPOSED');if(!bound)throw Error('MEMORY_NATIVE_BINDING_REQUIRED');
        if(!plain(args)||Object.keys(args).length!==1||!nonempty(args.candidateId))throw Error('MEMORY_BAD_TOOL_INPUT');
        const c=candidates.get(args.candidateId);if(!c)throw Error('MEMORY_UNKNOWN_CANDIDATE');
        if(c.status!=='proposed')throw Error('MEMORY_CANDIDATE_NOT_OPEN');
        const actingSessionId=exec?.agent?.session?.id;
        if(!allowed.has(actingSessionId))throw Error('MEMORY_ACTING_SESSION_NOT_ALLOWED');
        if(!nonempty(exec?.callId))throw Error('MEMORY_CALL_ID_REQUIRED');
        if(pending.has(exec.callId)||receipts.has(exec.callId))throw Error('MEMORY_DUPLICATE_CALL');
        let authorization;try{authorization=await authorize(exec);}catch{throw Error('MEMORY_UNAUTHORIZED');}
        if(authorization!==true&&authorization?.ok!==true)throw Error('MEMORY_UNAUTHORIZED');
        if(disposed)throw Error('MEMORY_DISPOSED');
        const doc=isDocumentSource(c.source);
        await ensureOwner(actingSessionId);
        let sourceVersion=null,source;
        if(doc){
          // 文档来源：不带 sessionId/seq，真实定位由注入适配器给出；缺适配器即拒。
          if(typeof resolveDocumentSourceRef!=='function')throw Error('MEMORY_DOCUMENT_ADAPTER_REQUIRED');
          try{source=await resolveDocumentSourceRef({sourceId:c.source.sourceId,revision:c.source.revision,subjectId,statement:c.statement,action:c.action});}catch{throw Error('MEMORY_SOURCE_UNAVAILABLE');}
          if(disposed)throw Error('MEMORY_DISPOSED');
          const ref=source?.sourceRef;
          if(source?.ok!==true||ref?.subjectId!==subjectId||ref?.kind!=='document'
            ||ref.eventId!==`document:${c.source.sourceId}:${c.source.revision}`
            ||ref.locator!==`dsn://document/${c.source.sourceId}/rev/${c.source.revision}`
            ||ref.sessionId!==undefined)throw Error('MEMORY_SOURCE_UNAVAILABLE');
        }else{
          await ensureOwner(c.source.sessionId);
          sourceVersion=ownerOf(c.source.sessionId)?.snapshotVersion;
          try{source=await resolveSourceRef({ports,resolver,sessionId:c.source.sessionId,seq:c.source.seq,subjectId});}catch{throw Error('MEMORY_SOURCE_UNAVAILABLE');}
          if(disposed)throw Error('MEMORY_DISPOSED');
          if(source?.ok!==true||source.sourceRef?.subjectId!==subjectId||source.sourceRef?.sessionId!==c.source.sessionId
            ||source.sourceRef.eventId!==c.source.sessionId+':'+c.source.seq||source.sourceRef.locator!==`dsn://session/${c.source.sessionId}/seq/${c.source.seq}`)throw Error('MEMORY_SOURCE_UNAVAILABLE');
        }
        const bad=check(c);if(bad)throw Error(bad);
        // Recheck the authorization after async source lookup, before admitting the native occurrence.
        try{authorization=await authorize(exec);}catch{throw Error('MEMORY_UNAUTHORIZED');}
        if(disposed)throw Error('MEMORY_DISPOSED');
        if(authorization!==true&&authorization?.ok!==true)throw Error('MEMORY_UNAUTHORIZED');
        if(!doc){
          const sourceOwner=ownerOf(c.source.sessionId);
          if(!sourceOwner||sourceOwner.subjectId!==subjectId||sourceOwner.snapshotVersion!==sourceVersion)throw Error('MEMORY_SOURCE_QUALIFICATION_CHANGED');
        }
        const latestBad=check(c);if(latestBad)throw Error(latestBad);
        if(c.status!=='proposed'||pending.has(exec.callId)||receipts.has(exec.callId))throw Error('MEMORY_CANDIDATE_NOT_OPEN');
        const op={candidateId:args.candidateId,agent:exec.agent,sourceVersion,exec,authorizeResult};pending.set(exec.callId,op);
        const verdict=gate.begin({exec,action:c.action,sourceRef:structuredClone(source.sourceRef),previousId:c.previousId,statement:c.statement,agent:exec.agent,sessionId:actingSessionId,subjectId});
        if(!verdict.ok){pending.delete(exec.callId);throw Error(reasonOf(verdict));}
        c.status='pending';return {status:'pending',callId:exec.callId,candidateId:args.candidateId};
      },
    };
  };
  const bind=ctx=>{
    if(disposed)return {ok:false,reason:'MEMORY_DISPOSED'};if(bound)return {ok:false,reason:'MEMORY_ALREADY_BOUND'};
    if(typeof ctx?.on!=='function')return {ok:false,reason:'MEMORY_BAD_CONTEXT'};
    const handler=(exec,result)=>{
      if(disposed)return;const callId=exec?.callId,op=pending.get(callId);if(!op)return;
      const verdict=gate.complete({exec,result}),c=candidates.get(op.candidateId);pending.delete(callId);
      if(c)c.status=verdict.ok?'committed':'rejected';
      // The evidence label stays readable for this process only; M5's schema does
      // not persist it, so a cold reopen cannot reconstruct it.
      if(c?.basis&&verdict.ok){const entryId=verdict.entryId??verdict.id;
        if(nonempty(entryId))basisByEntry.set(entryId,{basis:c.basis,...(c.supportCount?{supportCount:c.supportCount}:{})});}
      receipts.set(callId,Object.freeze({known:true,status:verdict.ok?'committed':'rejected',callId,candidateId:op.candidateId,
        ...(verdict.ok?{entryId:verdict.entryId??verdict.id}:{reason:reasonOf(verdict)})}));
    };
    try{unbind=ctx.on('tools/result',handler,{global:true});bound=true;return {ok:true};}catch{return {ok:false,reason:'MEMORY_BIND_FAILED'};}
  };
  const dispose=()=>{
    if(disposed)return {ok:true};disposed=true;
    try{if(typeof unbind==='function')unbind();}catch{/* Closed latch still prevents commits. */}
    for(const [callId,op]of pending)receipts.set(callId,Object.freeze({known:true,status:'rejected',callId,candidateId:op.candidateId,reason:'MEMORY_DISPOSED'}));
    pending.clear();gate.close();bound=false;return {ok:true};
  };
  const forgetCandidate=id=>{const c=candidates.get(id);if(c?.status!=='proposed')return {ok:false};candidates.delete(id);return {ok:true};};
  const candidateStatus=id=>candidates.get(id)?.status??'unknown';
  const candidateSourceKind=id=>candidates.get(id)?.source?.kind==='document'?'document':candidates.has(id)?'session':null;
  return Object.freeze({read,propose,hold,approve,settle,toolDefinition,bind,receipt,dispose,forgetCandidate,candidateStatus,candidateSourceKind});
}
