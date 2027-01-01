import {mountCognitiveContinuity} from './cognition-host.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const sum = (a,b) => count(a)===null || count(b)===null ? null : a+b;
const session = row => ({
  sessionKey: typeof row?.sessionKey==='string' && /^[a-f0-9]{24}$/.test(row.sessionKey) ? row.sessionKey : null,
  turn: count(row?.turn),
  ...(count(row?.jobsUsed)!==null ? {jobsUsed:row.jobsUsed} : {}),
  configurationRevision: typeof row?.configurationRevision==='string' && /^[a-f0-9]{64}$/.test(row.configurationRevision) ? row.configurationRevision : null,
  ...(typeof row?.paused==='boolean'?{paused:row.paused}:{})
});

/** Compose the existing legacy owner with a read-only cognitive overlay on its memory port. */
export function createHybridContinuityMount({legacyMount,cognitionMount=mountCognitiveContinuity}={}) {
 if(typeof legacyMount!=='function'||typeof cognitionMount!=='function')throw Error('HYBRID_MOUNT_CONFIG');
 return args=>{
  const config=args?.config??{};
  const legacy=legacyMount({...args,config:{...config,cognitionEnabled:false,externalCommitTool:true}});
  if(!legacy?.mounted)return legacy;
  let why;
  try{
   why=cognitionMount({...args,config:{...config,memoryBoundExternally:true,cognitionOverlayOnly:true,externalCommitTool:true}});
   if(!why?.mounted||typeof why.controller?.ownsCandidate!=='function')throw Error('HYBRID_OVERLAY_MOUNT');
  }catch(error){try{legacy.dispose?.()}catch{}throw error}
  let disposed=false;
  const status=()=>{
   const l=legacy.controller?.status?.()??{},w=why.controller?.status?.()??{};
   return {closed:disposed,pendingJobs:sum(l.pendingJobs,w.pendingJobs),pendingOperations:sum(l.pendingOperations,w.pendingOperations),sessions:[...(Array.isArray(l.sessions)?l.sessions:[]),...(Array.isArray(w.sessions)?w.sessions:[])].map(session)};
  };
  return {mounted:true,cognition:why.cognition,ready:legacy.ready,controller:{status},context:legacy.context,prepare:legacy.prepare,
   executeCandidate(args,exec){return why.controller.ownsCandidate({agent:exec?.agent,candidateId:args?.candidateId})?why.executeCandidate(args,exec):legacy.executeCandidate(args,exec)},
   dispose(){if(disposed)return;disposed=true;try{why.dispose?.()}finally{legacy.dispose?.()}}};
 };
}
