import path from 'node:path';
import {sha256} from './source-window.mjs';
import {completedTurn} from './completed-handoff.mjs';
import {createHostSessionResolver} from '../../vi-living-subject/src/host-session-resolver.mjs';
export const ENROLLMENT_TYPE='plugin:vi-continuity/session-enrollment';
const nonempty=s=>typeof s==='string'&&s.length>0;

/** Authority comes from an explicit owner policy, never from a model, title, or preset alone. */
export function createSessionEnrollment({policy,ports,appendRecord,maxCandidates=8,maxHistorySessions=2}={}){
  if(policy?.qualifiedBy!=='owner-policy'||![policy.policyId,policy.subjectId,policy.rootPreset,policy.trustedCwd].every(nonempty)
    ||!path.isAbsolute(policy.trustedCwd)||!Array.isArray(policy.seedSessions)||!policy.seedSessions.every(nonempty)
    ||!['getAgent','getSession','presetOf','readSession','listSessions','flush','readEvent'].every(k=>typeof ports?.[k]==='function')
    ||typeof appendRecord!=='function'||!Number.isSafeInteger(maxCandidates)||maxCandidates<1||maxCandidates>16
    ||!Number.isSafeInteger(maxHistorySessions)||maxHistorySessions<0||maxHistorySessions>4)throw Error('ENROLLMENT_CONFIG');
  const p=structuredClone(policy),policyHash=sha256(JSON.stringify(p)),seed=new Set(p.seedSessions);let closed=false;
  // Normalize comparisons, never the signed policy bytes or historical grants.
  // Separators/case aliases are Windows path syntax, not a new ownership grant.
  const cwdKey=value=>{if(!nonempty(value)||!path.isAbsolute(value))return null;const resolved=path.resolve(value);return process.platform==='win32'?resolved.toLowerCase():resolved;};
  const root=h=>h&&nonempty(h.id)&&cwdKey(h.cwd)===cwdKey(p.trustedCwd)&&h.parentSession===undefined&&h.origin===undefined
    &&h.isSeeded===false&&(h.delegationDepth??0)===0;
  const liveEligible=agent=>!closed&&!!agent&&agent.session?.header?.id===agent.session?.id&&ports.getAgent(agent.session?.id)===agent&&ports.getSession(agent.session?.id)===agent.session
    &&root(agent.session.header)&&ports.presetOf(agent.session)===p.rootPreset;
  // Enrollment authority belongs to the native Session log shared by all subject owners.
  // A per-subject private journal can never establish ownership of a native Session.
  const conflicting=events=>events.some(e=>e.type===ENROLLMENT_TYPE&&e.ignorable===true&&e.data?.subjectId!==p.subjectId);
  const grant=(events,sid)=>events.some(e=>e.type===ENROLLMENT_TYPE&&e.ignorable===true&&e.data?.version===1
    &&e.data.subjectId===p.subjectId&&e.data.sessionId===sid&&e.data.policyHash===policyHash);
  const validateSnapshot=(sid,snapshot)=>{
    const h=snapshot?.session,events=snapshot?.events;
    if(h?.id!==sid||!root(h)||!Array.isArray(events)||(snapshot.inheritedEventCount??0)!==0)throw Error('ENROLLMENT_NOT_ROOT');
    const selected=events.findLast(e=>e.type==='agent-preset/selected')?.data?.agentPreset??h.agentPreset;
    if(conflicting(events))throw Error('ENROLLMENT_CONFLICT');
    if(selected!==p.rootPreset||(!seed.has(sid)&&!grant(events,sid)))throw Error('ENROLLMENT_NOT_GRANTED');
    const live=ports.getSession(sid);if(live&&ports.presetOf(live)!==p.rootPreset)throw Error('ENROLLMENT_PRESET_CHANGED');
    return snapshot;
  };
  return Object.freeze({
    eligible:liveEligible,
    async enroll({agent,signal}={}){
      signal?.throwIfAborted();if(!liveEligible(agent))throw Error('ENROLLMENT_UNAUTHORIZED');
      const sid=agent.session.id,events=agent.session.snapshotEvents();
      if(conflicting(events))throw Error('ENROLLMENT_CONFLICT');
      if(!grant(events,sid)){
        try{appendRecord(agent.session,ENROLLMENT_TYPE,{version:1,subjectId:p.subjectId,sessionId:sid,policyHash},events);}
        catch(cause){throw Error('ENROLLMENT_NATIVE_PORT_FAILED',{cause});}
      }
      const committed=agent.session.snapshotEvents();
      if(conflicting(committed))throw Error('ENROLLMENT_CONFLICT');
      if(!grant(committed,sid))throw Error('ENROLLMENT_NATIVE_RECORD_REQUIRED');
      if(await ports.flush(agent.session)===false)throw Error('ENROLLMENT_FLUSH_FAILED');signal?.throwIfAborted();if(!liveEligible(agent))throw Error('ENROLLMENT_REVOKED');
      return {sessionId:sid,subjectId:p.subjectId,policyHash};
    },
    async histories({agent,signal}={}){
      signal?.throwIfAborted();if(!liveEligible(agent))throw Error('ENROLLMENT_UNAUTHORIZED');
      const sid=agent.session.id,result=[];
      const rows=await ports.listSessions([{kind:'cwd',values:[agent.session.header.cwd]},{kind:'parent',values:[null]}],signal);
      signal?.throwIfAborted();if(!liveEligible(agent))throw Error('ENROLLMENT_REVOKED');
      // Explicit operator-approved seeds take priority over unregistered metadata. Each still passes validateSnapshot.
      const candidates=[...p.seedSessions,...rows.filter(r=>root(r.header)).map(r=>r.header.id)];
      const qualified=[];
      let examined=0;
      for(const id of new Set(candidates)){
        if(id===sid)continue;if(examined++>=maxCandidates)break;
        try{const snapshot=validateSnapshot(id,await ports.readSession(id,{signal}));qualified.push({id,completedAt:completedTurn(snapshot.events)?.completedAt??-1});}catch(e){if(signal?.aborted)throw e;}
        if(!liveEligible(agent))throw Error('ENROLLMENT_REVOKED');
      }
      qualified.sort((a,b)=>b.completedAt-a.completedAt);
      return qualified.slice(0,maxHistorySessions).map(x=>x.id);
    },
    resolver(sessionIds){
      if(closed||!Array.isArray(sessionIds)||!sessionIds.length)throw Error('ENROLLMENT_CLOSED');
      const allowed=new Set(sessionIds);
      const guarded={getSession(sid){
        if(closed||!allowed.has(sid))throw Error('ENROLLMENT_NOT_GRANTED');const live=ports.getSession(sid);
        if(live)validateSnapshot(sid,{session:live.header,events:live.snapshotEvents(),inheritedEventCount:live.inheritedEventCount});return live;
      },async readSession(sid){if(closed||!allowed.has(sid))throw Error('ENROLLMENT_NOT_GRANTED');return validateSnapshot(sid,await ports.readSession(sid));}};
      const resolver=createHostSessionResolver({binding:[{subjectId:p.subjectId,sessions:[...allowed],qualifiedBy:'explicit-config'}],ports:guarded});
      return {verify:resolver.verify,invalidate:resolver.invalidate,dispose:resolver.dispose,sessionOwner(sid){
        try{guarded.getSession(sid);}catch{return {ok:false,reason:'ENROLLMENT_REVOKED'};}return resolver.sessionOwner(sid);
      }};
    },
    dispose(){closed=true;},
  });
}
