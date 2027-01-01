import {sha256,visibleMessage} from './source-window.mjs';
import {workerRequest,validateWorkerReply} from './worker-protocol.mjs';
export const ARCHIVE_TYPE='plugin:vi-continuity/turn-archive';
export const SETTLEMENT_TYPE='plugin:vi-continuity/candidate-settlement';
const digest=records=>sha256(JSON.stringify(records));
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
// Candidate ids embed the memory revision, so a settlement that only matched ids
// would lapse as soon as anything is adopted. The content key survives that.
export const settlementKey=(source,statement)=>plain(source)&&Number.isSafeInteger(source.seq)
  &&typeof statement==='string'?sha256(JSON.stringify([source.sessionId??null,source.seq,statement])):null;
// Legacy source keys are readable for old receipts, never an authority to erase
// every other interpretation supported by the same source record.
export const sourceSettlementKey=source=>plain(source)&&Number.isSafeInteger(source.seq)
  ?sha256(JSON.stringify([source.sessionId??null,source.seq])):null;

// Optional strict provenance shapes. No keys, secrets or trust roots live here:
// authenticity comes solely from an injected external authority boundary.
const hex64=s=>typeof s==='string'&&/^[a-f0-9]{64}$/u.test(s);
const NS_RE=/^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/u,TOKEN_RE=/^[A-Za-z0-9._~+-]{1,512}$/u;
const PROOF_KEYS=Object.freeze(['subjectId','sessionId','namespace','qualificationVersion','policyHash','configurationRevision',
  'turn','startSequence','frontier','memoryRevision','captureCount','captureSha256','filteredCount','filteredSha256',
  'exportedCount','omittedSources','omittedMemory','sourceIds','targetIds','inputSha256','replySha256','attestation']);
const PROOF_INTS=['turn','startSequence','frontier','captureCount','filteredCount','exportedCount','omittedSources','omittedMemory'];
const PROOF_HASHES=['captureSha256','filteredSha256','inputSha256','replySha256'];
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':
  v&&typeof v==='object'?'{'+Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const deepFreeze=o=>{if(o&&typeof o==='object'&&!Object.isFrozen(o)){Object.freeze(o);for(const v of Object.values(o))deepFreeze(v);}return o;};
const idList=(a,max)=>Array.isArray(a)&&a.length<=max&&a.every(x=>typeof x==='string'&&x.length>0&&x.length<=512)&&new Set(a).size===a.length;

/** Rebuildable tentative cognition in the original host log; never a second memory ledger. */
export function createTurnArchive({subjectId,allowedSessions,reader,memory,work,appendRecord,readRecords=(_sid,events)=>events,flush,
  authorize,decodeAssistant,onMetadata=()=>{},filterMemory,provenanceAuthority,namespace='default',policyHash=null}={}){
  if(!subjectId||!Array.isArray(allowedSessions)||!allowedSessions.length||!reader?.capture||!memory?.read
    ||typeof work!=='function'||typeof appendRecord!=='function'||typeof flush!=='function'||typeof authorize!=='function')throw Error('ARCHIVE_CONFIG');
  if(provenanceAuthority!==undefined&&(!provenanceAuthority||!['anchor','attest','verify'].every(k=>typeof provenanceAuthority[k]==='function')
    ||typeof reader.assertCurrent!=='function'||typeof namespace!=='string'||!NS_RE.test(namespace)||(policyHash!==null&&!hex64(policyHash))))throw Error('ARCHIVE_CONFIG');
  const strict=provenanceAuthority!==undefined;
  const allowed=new Set(allowedSessions),running=new Map();let closed=false;
  const assertAgent=agent=>{if(closed||!allowed.has(agent?.session?.id)||authorize(agent)!==true)throw Error('ARCHIVE_UNAUTHORIZED');};
  const log=row=>{try{onMetadata(row);}catch{}};
  const nativeRecords=agent=>agent.session.snapshotEvents();
  const records=agent=>readRecords(agent.session.id,nativeRecords(agent));
  const currentMemory=()=>{const v=memory.read();if(!v?.revision||v.projection?.ok===false)throw Error('ARCHIVE_MEMORY_FAULT');return v;};
  const isRecord=(e,sid)=>e?.type===ARCHIVE_TYPE&&e.ignorable===true&&plain(e.data)
    &&e.data.schema===1&&e.data.subjectId===subjectId&&e.data.sessionId===sid&&integer(e.data.turn)
    &&integer(e.data.sourceMaxSequence)&&e.data.sourceMaxSequence<e.seq;
  const isSettlement=(e,sid)=>e?.type===SETTLEMENT_TYPE&&e.ignorable===true&&plain(e.data)
    &&e.data.schema===1&&e.data.subjectId===subjectId&&e.data.sessionId===sid&&integer(e.data.turn)
    &&Array.isArray(e.data.decisions);
  const settledOf=(events,sid)=>{
    const ids=new Map(),content=new Set(),sources=new Set();
    for(const e of events)if(isSettlement(e,sid))for(const d of e.data.decisions)
      if(plain(d)&&typeof d.candidateId==='string'&&['discard','revise'].includes(d.verdict)){
        ids.set(d.candidateId,d.verdict);
        if(typeof d.contentKey==='string')content.add(d.contentKey);
        if(d.verdict==='discard'&&typeof d.sourceKey==='string')sources.add(d.sourceKey);
      }
    return {ids,content,sources};
  };
  const exportMemory=(view,agent,window)=>{
    const query=window.records.filter(r=>r.role==='user').map(r=>r.text).join('\n');
    return typeof filterMemory==='function'?filterMemory({view,agent,query}):
      {...view,projection:{...view.projection,current:(view.projection?.current??[]).filter(m=>m.source?.kind!=='document')}};
  };
  // Pre-work snapshot anchor: capture F, filtered T, submitted W ordered member IDs and
  // memory export/target IDs are distinct; digests and IDs only, never prose or paths.
  const snapshotAnchor=({full,window,request,exported,view,turn,startSequence,sessionId,configurationRevision})=>{
    const current=exported.projection?.current??exported.projection?.projection?.current??[];
    return {subjectId,sessionId,namespace,qualificationVersion:full.point.qualificationVersion,policyHash,configurationRevision,
      turn,startSequence,frontier:full.point.maxSequence,memoryRevision:view.revision,
      captureCount:full.records.length,captureSha256:digest(full.records),filteredCount:window.records.length,filteredSha256:digest(window.records),
      exportedCount:current.length,omittedSources:request.budget.omittedSources,omittedMemory:request.budget.omittedMemory,
      sourceIds:request.window.records.map(r=>r.id),targetIds:request.memory.projection.current.map(m=>m.id),inputSha256:request.inputSha256};
  };
  // Strict restore gate: runs before validateWorkerReply/memory.propose, so any rejection
  // leaves zero internal held candidates and preserves settlement carry via catch.
  const verifyProvenance=async({d,full,window,view,agent,sid,runtimeConfig,signal})=>{
    const fail=c=>{throw Error(c);},p=d.proof;
    if(!plain(p))fail('ARCHIVE_PROOF_MISSING');
    if(JSON.stringify(p).length>14000)fail('ARCHIVE_PROOF_BUDGET');
    if(Object.keys(p).length!==PROOF_KEYS.length||!Object.keys(p).every(k=>PROOF_KEYS.includes(k)))fail('ARCHIVE_PROOF_SHAPE');
    if(typeof p.namespace!=='string'||!NS_RE.test(p.namespace)||(p.policyHash!==null&&!hex64(p.policyHash))
      ||(p.configurationRevision!==null&&!hex64(p.configurationRevision))||!integer(p.qualificationVersion)||p.qualificationVersion<1
      ||!PROOF_INTS.every(k=>integer(p[k]))||!PROOF_HASHES.every(k=>hex64(p[k]))
      ||typeof p.memoryRevision!=='string'||!p.memoryRevision.length||p.memoryRevision.length>256
      ||!idList(p.sourceIds,window.records.length)||!idList(p.targetIds,256)||typeof p.attestation!=='string'||!TOKEN_RE.test(p.attestation)
      ||!plain(d.reply))fail('ARCHIVE_PROOF_SHAPE');
    if(sha256(canonical(d.reply))!==p.replySha256)fail('ARCHIVE_PROOF_REPLY');
    if(p.subjectId!==subjectId||p.sessionId!==sid||p.namespace!==namespace||p.policyHash!==policyHash
      ||p.turn!==d.turn||p.startSequence!==d.startSequence||p.frontier!==d.sourceMaxSequence||p.memoryRevision!==view.revision
      ||p.configurationRevision!==(runtimeConfig?.revision??null))fail('ARCHIVE_PROVENANCE_BINDING');
    // Qualification changes are never silently rebound here; rebinding belongs elsewhere.
    if(p.qualificationVersion!==full.point.qualificationVersion)fail('ARCHIVE_PROVENANCE_QUALIFICATION');
    reader.assertCurrent?.(window);
    if(p.captureCount!==full.records.length||p.captureSha256!==digest(full.records)
      ||p.filteredCount!==window.records.length||p.filteredSha256!==d.recordsSha256)fail('ARCHIVE_PROVENANCE_SOURCE');
    // Recompute deterministic worker budgeting from verified T and live memory view;
    // never trust stored W/memory lists without matching the recomputed submission.
    const exportedNow=exportMemory(view,agent,window);
    const requestNow=workerRequest({window,currentQuery:'',memory:exportedNow,turn:d.turn});
    const expected=snapshotAnchor({full,window,request:requestNow,exported:exportedNow,view,turn:d.turn,startSequence:d.startSequence,
      sessionId:sid,configurationRevision:runtimeConfig?runtimeConfig.revision??null:p.configurationRevision});
    if(p.inputSha256!==expected.inputSha256)fail('ARCHIVE_PROVENANCE_INPUT');
    if(p.omittedSources!==expected.omittedSources||JSON.stringify(p.sourceIds)!==JSON.stringify(expected.sourceIds))fail('ARCHIVE_PROVENANCE_SOURCE');
    if(p.exportedCount!==expected.exportedCount||p.omittedMemory!==expected.omittedMemory
      ||JSON.stringify(p.targetIds)!==JSON.stringify(expected.targetIds))fail('ARCHIVE_PROVENANCE_MEMORY');
    let ok=false;
    try{ok=await provenanceAuthority.verify(p.attestation,deepFreeze(structuredClone(expected)),p.replySha256)===true;}catch{ok=false;}
    if(!ok)fail('ARCHIVE_PROOF_UNTRUSTED');
    // Authority verification awaits external work: check the current scope again
    // before any internal proposal, and reject same-revision exported input drift.
    assertAgent(agent);signal?.throwIfAborted();reader.assertCurrent(window);
    if((runtimeConfig?.revision??null)!==expected.configurationRevision)fail('ARCHIVE_PROVENANCE_BINDING');
    const afterView=currentMemory();
    if(afterView.revision!==view.revision)fail('ARCHIVE_STALE_REVISION');
    const afterRequest=workerRequest({window,currentQuery:'',memory:exportMemory(afterView,agent,window),turn:d.turn});
    if(afterRequest.inputSha256!==expected.inputSha256)fail('ARCHIVE_PROVENANCE_INPUT');
    // Validate against actual submitted W and submitted memory targets, never full T/view.
    return {window:requestNow.window,memory:{...requestNow.memory,revision:view.revision}};
  };
  return {
    async finalize({agent,turn,signal,allowWork=()=>{},runtimeConfig}={}){
      assertAgent(agent);signal?.throwIfAborted();
      if(agent.phase?.turn!==turn)return {status:'not-current-turn'};
      const key=agent.session.id;if(running.has(key))return running.get(key);
      const task=(async()=>{
        await flush(agent.session);assertAgent(agent);signal?.throwIfAborted();
        const events=records(agent),start=events.findLast(e=>e.type==='turn/start'&&e.data?.turn===turn);
        if(!start||!events.some(e=>e.seq>start.seq&&e.type==='user/message'&&e.data?.source?.kind==='user'))return {status:'no-user-turn'};
        if(events.some(e=>isRecord(e,key)&&e.data.turn===turn))return {status:'already-staged'};
        const view=currentMemory(),full=await reader.capture({sessionId:key,signal});
        const window={...full,records:full.records.filter(r=>r.seq>start.seq)};
        if(!window.records.length)return {status:'no-visible-source'};
        const exported=exportMemory(view,agent,window);
        if(!strict)allowWork();
        const request=workerRequest({window,currentQuery:'',memory:exported,turn});
        // Strict opt-in only: freeze and witness the snapshot anchor before allowWork/work.
        let anchorToken=null,snapshot=null,snapshotHash=null,configRevision=null,validationRequest=request;
        if(strict){
          reader.assertCurrent?.(window);
          configRevision=runtimeConfig?.revision??null;
          if(configRevision!==null&&!hex64(configRevision))throw Error('ARCHIVE_PROOF_SHAPE');
          snapshot=deepFreeze(snapshotAnchor({full,window,request,exported,view,turn,startSequence:start.seq,sessionId:key,configurationRevision:configRevision}));
          snapshotHash=sha256(canonical(snapshot));
          // Host-held validation snapshot never shares nested objects with work().
          validationRequest=deepFreeze(structuredClone(request));
          try{anchorToken=await provenanceAuthority.anchor(snapshot);}catch{throw Error('ARCHIVE_PROOF_ATTEST');}
          if(typeof anchorToken!=='string'||!TOKEN_RE.test(anchorToken))throw Error('ARCHIVE_PROOF_ATTEST');
          assertAgent(agent);signal?.throwIfAborted();reader.assertCurrent(window);
          if(agent.phase?.turn!==turn||currentMemory().revision!==view.revision||(runtimeConfig?.revision??null)!==configRevision)throw Error('ARCHIVE_STALE_RESULT');
          allowWork();
        }
        const workRequest=strict?structuredClone(request):request;
        const text=await work({...workRequest,agent,turn,signal,...(runtimeConfig?{runtimeConfig}:{})});signal?.throwIfAborted();assertAgent(agent);
        if(agent.phase?.turn!==turn||currentMemory().revision!==view.revision)throw Error('ARCHIVE_STALE_RESULT');
        validateWorkerReply(text,{window:validationRequest.window,memory:validationRequest.memory});
        const data={schema:1,subjectId,sessionId:key,turn,startSequence:start.seq,sourceMaxSequence:full.point.maxSequence,
          recordsSha256:digest(window.records),expectedRevision:view.revision,reply:JSON.parse(text)};
        if(strict){
          if(sha256(canonical(snapshot))!==snapshotHash||(runtimeConfig?.revision??null)!==configRevision
            ||currentMemory().revision!==view.revision)throw Error('ARCHIVE_ANCHOR_CHANGED');
          reader.assertCurrent?.(window);
          const replySha256=sha256(canonical(data.reply));let attestation;
          try{attestation=await provenanceAuthority.attest(anchorToken,replySha256);}catch{throw Error('ARCHIVE_PROOF_ATTEST');}
          if(typeof attestation!=='string'||!TOKEN_RE.test(attestation))throw Error('ARCHIVE_PROOF_ATTEST');
          assertAgent(agent);signal?.throwIfAborted();reader.assertCurrent(window);
          const afterView=currentMemory();
          if(agent.phase?.turn!==turn||afterView.revision!==view.revision||(runtimeConfig?.revision??null)!==configRevision)throw Error('ARCHIVE_STALE_RESULT');
          const afterRequest=workerRequest({window,currentQuery:'',memory:exportMemory(afterView,agent,window),turn});
          if(afterRequest.inputSha256!==snapshot.inputSha256)throw Error('ARCHIVE_ANCHOR_CHANGED');
          data.proof={...snapshot,replySha256,attestation};
          // Never truncate proof: reject whole record over legacy 14000/65536 budgets.
          const encoded=JSON.stringify(data);
          if(encoded.length>14000||Buffer.byteLength(encoded)>65536)throw Error('ARCHIVE_PROOF_BUDGET');
        }
        appendRecord(agent.session,ARCHIVE_TYPE,data,nativeRecords(agent));await flush(agent.session);
        log({event:'CONTINUITY_ARCHIVE_STAGED',sessionKey:sha256(key).slice(0,24),turn,
          sourceMaxSequence:full.point.maxSequence,recordsSha256:data.recordsSha256,workerInputSha256:request.inputSha256,
          ...(runtimeConfig?{configurationRevision:runtimeConfig.revision}: {})});
        return {status:'staged',turn};
      })();running.set(key,task);
      try{return await task;}finally{if(running.get(key)===task)running.delete(key);}
    },
    async restore({agent,signal,runtimeConfig}={}){
      assertAgent(agent);signal?.throwIfAborted();const events=records(agent),sid=agent.session.id;
      const settled=settledOf(events,sid),settledIds=[...settled.ids.keys()],settledContent=[...settled.content],
        settledSources=[...settled.sources];
      const carry={settledIds,settledContent,settledSources};
      // An unusable archive must not erase what was already discarded or revised:
      // the settlement scan above does not depend on re-validating the old reply.
      try{
        const view=currentMemory();
        const event=events.findLast(e=>isRecord(e,sid)&&e.data.expectedRevision===view.revision
          &&events.some(end=>end.seq>e.seq&&end.type==='turn/end'&&end.data?.turn===e.data.turn&&end.data.reason?.kind==='completed'));
        if(!event)return {status:'absent',candidates:[],...carry};
        const d=event.data;if(!integer(d.startSequence)||d.startSequence>=d.sourceMaxSequence||JSON.stringify(d).length>14000)throw Error('ARCHIVE_RECORD_SHAPE');
        const end=events.find(e=>e.seq>event.seq&&e.type==='turn/end'&&e.data?.turn===d.turn);
        if(end?.data.reason?.kind!=='completed'||!events.some(e=>e.seq===d.startSequence&&e.type==='turn/start'&&e.data?.turn===d.turn))throw Error('ARCHIVE_TURN_BOUNDARY');
        // A stopping hook can be followed by more model steps; such a partial archive is not a whole-turn receipt.
        if(events.some(e=>e.seq>d.sourceMaxSequence&&e.seq<end.seq&&visibleMessage(e,decodeAssistant)))return {status:'incomplete',candidates:[],...carry};
        const full=await reader.capture({sessionId:sid,throughSeq:d.sourceMaxSequence,signal});
        const window={...full,records:full.records.filter(r=>r.seq>d.startSequence)};
        assertAgent(agent);signal?.throwIfAborted();
        if(currentMemory().revision!==view.revision)throw Error('ARCHIVE_STALE_REVISION');
        if(digest(window.records)!==d.recordsSha256)throw Error('ARCHIVE_SOURCE_CHANGED');
        const proven=strict?await verifyProvenance({d,full,window,view,agent,sid,runtimeConfig,signal}):null;
        const reply=validateWorkerReply(JSON.stringify(d.reply),proven??{window,memory:view}),candidates=[];
        for(const p of reply.proposals){
          const input={action:p.action,source:p.source,statement:p.statement,expectedRevision:p.expectedRevision,
            ...(p.basis?{basis:p.basis}:{}),...(p.support?.length?{supportCount:p.support.length}:{}),
            ...(p.previousId!==undefined?{previousId:p.previousId}:{})};
          const key=settlementKey(input.source,input.statement);
          if(key&&settled.content.has(key))continue;
          const proposed=memory.propose(input,{reviewRequired:true,excludedCandidateIds:new Set(settled.ids.keys())});
          if(proposed.ok&&['proposed','held'].includes(proposed.status)&&!settled.ids.has(proposed.id)&&!(key&&settled.content.has(key))
            &&!candidates.some(c=>c.id===proposed.id))candidates.push({...input,id:proposed.id,quote:p.quote,basis:p.basis,
            ...(p.support?.length?{support:p.support}:{})});
        }
        log({event:'CONTINUITY_ARCHIVE_RESTORED',sessionKey:sha256(sid).slice(0,24),turn:d.turn,candidateIds:candidates.map(c=>c.id),
          settledCandidateIds:settledIds});
        return {status:'restored',candidates,...carry};
      }catch(e){
        if(signal?.aborted||e?.message==='ARCHIVE_UNAUTHORIZED')throw e;
        const reason=/^[A-Z][A-Z_]+$/.test(e?.message??'')?e.message:'ARCHIVE_REBUILD';
        log({event:'CONTINUITY_ARCHIVE_INVALID',sessionKey:sha256(sid).slice(0,24),reason});
        return {status:'invalid',reason,candidates:[],...carry};
      }
    },
    async settle({agent,turn,decisions,signal}={}){
      assertAgent(agent);signal?.throwIfAborted();if(!integer(turn))throw Error('ARCHIVE_SETTLEMENT');
      if(!Array.isArray(decisions)||!decisions.length)return {status:'none'};
      // A durable settlement must carry the source and statement it is about:
      // an id alone lapses as soon as the memory revision changes.
      const clean=decisions.filter(d=>plain(d)&&typeof d.candidateId==='string'&&['discard','revise'].includes(d.verdict)
        &&plain(d.source)&&Number.isSafeInteger(d.source.seq)&&typeof d.statement==='string'
        &&(d.replacedBy===undefined||typeof d.replacedBy==='string'))
        .map(d=>({candidateId:d.candidateId,verdict:d.verdict,...(d.replacedBy?{replacedBy:d.replacedBy}:{}),
          ...(settlementKey(d.source,d.statement)?{contentKey:settlementKey(d.source,d.statement)}:{}),
        }));
      if(!clean.length||clean.length>2)throw Error('ARCHIVE_SETTLEMENT');
      const sid=agent.session.id,settled=settledOf(records(agent),sid),fresh=clean.filter(d=>!settled.ids.has(d.candidateId));
      if(!fresh.length)return {status:'already-settled'};
      const data={schema:1,subjectId,sessionId:sid,turn,decisions:fresh};
      appendRecord(agent.session,SETTLEMENT_TYPE,data,nativeRecords(agent));await flush(agent.session);
      log({event:'CONTINUITY_CANDIDATE_SETTLED',sessionKey:sha256(sid).slice(0,24),turn,decisions:fresh});
      return {status:'settled',decisions:fresh};
    },
    dispose(){closed=true;running.clear();},
  };
}
