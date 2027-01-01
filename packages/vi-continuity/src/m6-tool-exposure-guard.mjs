// Test-only candidate. No file I/O, no writer or direct tool invocation.
import path from 'node:path';
const NAMES=Object.freeze(['VI_memory_commit','VI_subject_action','VI_current_self']);
const key=x=>typeof x==='string'&&path.isAbsolute(x)?(process.platform==='win32'?path.resolve(x).toLowerCase():path.resolve(x)):null;
const decisionKey=d=>JSON.stringify([d.scope,d.epoch,d.sid,d.deny]);
const declared=ts=>{if(!Array.isArray(ts?.declarations))throw Error('M6_CAPTURE_UNSUPPORTED');return ts.declarations.map(t=>t.name)};
// A grant is only observable after the existing memory guard completed capture.
// This neither creates a lease nor invokes any memory tool.
const captures=new WeakMap();
export function currentMemoryCapture(agent){
 try{return captures.get(agent)?.()??null}catch{return null}
}
export function installM6ExposureGuard(options){return installScopedGuard('VI_memory_commit',options)}
export function installMediaExposureGuard(options){return installScopedGuard('VI_request_image',{...options,legacyNames:[]})}
function installScopedGuard(required,{ctx,authority,policy,getAgent,getSession,presetOf,legacyNames=NAMES.slice(1),resolvePtcRoot=null,audit=()=>{}}={}){
 if(typeof ctx?.on!=='function'||typeof ctx?.tools?.getAll!=='function'||typeof authority!=='function'||![getAgent,getSession,presetOf].every(f=>typeof f==='function')||!key(policy?.trustedCwd)||!Array.isArray(policy?.seedSessions)||!policy.rootPreset)throw Error('M6_EXPOSURE_CONFIG');
 const names=[required,...legacyNames];const seed=new Set(policy.seedSessions);const states=new Map();let closed=false;
 function decide(agent){
  let a;try{a=authority(agent)}catch{}
  const sid=agent?.session?.id,h=agent?.session?.header;
  let live=false;try{live=!!sid&&h?.id===sid&&getAgent(sid)===agent&&getSession(sid)===agent.session&&key(h.cwd)===key(policy.trustedCwd)&&h.parentSession===undefined&&h.origin===undefined&&h.isSeeded===false&&(h.delegationDepth??0)===0&&presetOf(agent.session)===policy.rootPreset}catch{}
  const owner=!closed&&live&&a?.scope==='owner'&&Number.isSafeInteger(a?.epoch)&&a.epoch>0;
  return {scope:owner?'owner':a?.scope==='guest'?'guest':'unknown',epoch:Number.isSafeInteger(a?.epoch)?a.epoch:null,sid:sid??null,deny:owner?(seed.has(sid)?[]:[...legacyNames]):[...names]};
 }
 function registryView(agent,toolStep=null){
  const direct=ctx.tools.getAll(agent).map(t=>t.name);
  const ptc=resolvePtcRoot?.(agent)??null;
  if(!ptc){
   if(direct.includes('run_code'))throw Error('M6_PTC_ROOT_UNVERIFIED');
   return {ptc:null,names:toolStep?declared(toolStep):direct,direct:toolStep?declared(toolStep):direct};
  }
  if(typeof ptc.bindings!=='function'||typeof ptc.declaredBy!=='function'||typeof ctx.tools.getRegistration!=='function'||!direct.includes('run_code'))throw Error('M6_PTC_BINDINGS_UNSUPPORTED');
  if(toolStep&&!ptc.declaredBy(toolStep))throw Error('M6_PTC_STEP_UNVERIFIED');
  const bindings=ptc.bindings(agent,toolStep??undefined);
  if(!Array.isArray(bindings)||bindings.some(t=>typeof t?.name!=='string'))throw Error('M6_PTC_BINDINGS_UNSUPPORTED');
  const listed=bindings.map(t=>t.name);
  // Verify exact scoped PTC callable bindings, not merely the outer run_code declaration.
  for(const name of names){
   const scoped=ctx.tools.getRegistration(name,agent);
   const found=bindings.filter(t=>t.name===name);
   if(found.length>1||Boolean(scoped)!==Boolean(found.length)||(scoped&&found[0]!==scoped))throw Error('M6_PTC_BINDING_SCOPE_MISMATCH');
  }
  return {ptc,names:listed,direct:toolStep?declared(toolStep):direct};
 }
 function checkView(view,d){
  if(d.deny.some(n=>view.names.includes(n)||view.direct.includes(n)))throw Error('M6_OWN_SCOPE_TOOL_NOT_MASKED');
  if(d.scope==='owner'&&!view.names.includes(required))throw Error('M6_OWNER_TOOL_REGRESSION');
 }
 // Dispatcher invokes this function synchronously before ToolStep.capture; no async work.
 function synchronize(agent){
  if(!agent)return;
  const d=decide(agent);let state=states.get(agent);
  if(state?.key===decisionKey(d)&&!state.failed){try{const view=registryView(agent);checkView(view,d);if(view.ptc===state.ptc){state.assembled=null;return state;}}catch{}}
  const old=state;
  state={key:decisionKey(d),d,failed:false,release:null,checked:false,assembled:null};states.set(agent,state);
  try{
   // A stricter mask is installed before the old one is disposed. Never call global restrict.
   if(d.deny.length){if(typeof agent.ctx?.tools?.restrict!=='function')throw Error('M6_SCOPE_RESTRICT_UNSUPPORTED');state.release=agent.ctx.tools.restrict({deny:d.deny});if(typeof state.release!=='function')throw Error('M6_SCOPE_RESTRICT_NO_DISPOSER')}
   if(old?.release)old.release();
   const view=registryView(agent);checkView(view,d);state.ptc=view.ptc;
   state.checked=true;
  }catch(e){state.failed=true;state.failure=String(e);try{audit({stage:'m6-exposure-blocked',reason:state.failure,scope:d.scope,epoch:d.epoch})}catch{}}
  return state;
 }
 function validateCapture(agent,toolStep){
  const state=states.get(agent),now=decide(agent);
  if(!state||state.failed||!state.checked||state.key!==decisionKey(now))throw Error('M6_EXPOSURE_PRECAPTURE_OR_EPOCH_CHANGED');
  const view=registryView(agent,toolStep);
  if(view.ptc!==state.ptc)throw Error('M6_PTC_ROOT_CHANGED');
  if(now.deny.some(n=>view.names.includes(n)||view.direct.includes(n)))throw Error('M6_EXPOSURE_CAPTURED_DENIED_TOOL');
  if(now.scope==='owner'&&!view.names.includes(required))throw Error('M6_OWNER_CAPTURE_REGRESSION');
  state.assembled=state.key;
  if(required==='VI_memory_commit'&&now.scope==='owner'&&seed.has(now.sid)&&view.ptc){
   const turn=agent.phase?.turn,capture=Object.freeze({epoch:now.epoch,turn});
   captures.set(agent,()=>{
    if(closed||states.get(agent)!==state||state.failed||agent.phase?.turn!==turn||
       decisionKey(decide(agent))!==state.key)return null;
    return capture;
   });
  }
 }
 function validateRequest(agent){
  const state=states.get(agent),now=decide(agent);
  if(!state||state.failed||state.assembled!==state.key||state.key!==decisionKey(now))throw Error('M6_EXPOSURE_REQUEST_REVOKED');
  if(state.ptc){const view=registryView(agent);if(view.ptc!==state.ptc)throw Error("M6_PTC_ROOT_CHANGED");checkView(view,now);}
 }
 const stop=[ctx.on('agent/inbox/claimed',e=>{synchronize(e.agent)},{global:true,prepend:true}),
  // These cannot change captured declarations. They fail closed before provider request.
  ctx.on('system-prompt/assemble',async(_assembly,input,next)=>{if(!input?.agent||!input?.toolStep)return next();validateCapture(input.agent,input.toolStep);const result=await next();validateRequest(input.agent);return result},{global:true,prepend:true}),
  ctx.on('agent/request',async(event,next)=>{validateRequest(event?.agent);const result=await next();validateRequest(event?.agent);states.get(event.agent).assembled=null;return result},{global:true,prepend:true}),
  ctx.on('agent/disposed',e=>{const s=states.get(e.agent);states.delete(e.agent);try{s?.release?.()}catch{}},{global:true})];
 return {dispose(){if(closed)return;closed=true;for(const s of stop)s?.();for(const s of states.values())try{s.release?.()}catch{}states.clear()},synchronize,validateCapture,validateRequest};
}
