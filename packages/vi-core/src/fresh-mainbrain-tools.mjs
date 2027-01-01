// Fresh VI root tool boundary. Derived from the pinned S-FB per-agent mask.
// Do not add capabilities; only restrict the registered inherited tool set.
// PTC run_code is the official tool dispatcher, not a native work capability.
export const MAINBRAIN_TOOLS=Object.freeze(['VI_memory_commit','VI_background_task','VI_background_receipt','VI_request_image']);
const allowNames=new Set(MAINBRAIN_TOOLS);
const dispatcher=name=>name==='run_code'||allowNames.has(name);
export function installFreshMainbrain(ctx,{isRoot,eligible,claimedHuman,isInitiative,log=()=>{}}){
 const active=new Map();
 let closed=false;
 const release=agent=>{const old=active.get(agent);active.delete(agent);old?.dispose?.()};
 const view=agent=>{
  const api=typeof agent?.ctx?.get==='function'?agent.ctx.get('tools'):agent?.ctx?.tools;
  if(typeof api?.restrict!=='function')throw Error('VI_MAINBRAIN_REGISTRY_REQUIRED');
  const v=typeof api.view==='function'?api.view(agent):typeof api.names==='function'&&typeof api.visible==='function'?{restrictableNames:api.names(agent)?.restrictable,visible:api.visible(agent)}:null;
  if(!(v?.restrictableNames instanceof Set)||!(v?.visible instanceof Map))throw Error('VI_MAINBRAIN_VIEW_REQUIRED');
  return {api,v};
 };
 const check=agent=>{
  if(closed||!isRoot(agent)||!eligible(agent))throw Error('VI_MAINBRAIN_OWNER_CHANGED');
  const s=active.get(agent);
  if(!s||s.turn!==agent.phase?.turn||(!claimedHuman(agent)&&!isInitiative(agent)))throw Error('VI_MAINBRAIN_UNCLAIMED');
  const {v}=view(agent);
  if([...v.visible.keys()].some(n=>!dispatcher(n)))throw Error('VI_MAINBRAIN_TOOL_VISIBLE');
  return s;
 };
 const claim=agent=>{
  if(!isRoot(agent)||!eligible(agent))return;
  const {api,v}=view(agent);
  const allow=[...v.restrictableNames].filter(n=>allowNames.has(n)).sort();
  const prev=active.get(agent);
  // Install new mask before dropping the predecessor to prevent a transient wider view.
  const dispose=api.restrict({allow});
  if(typeof dispose!=='function')throw Error('VI_MAINBRAIN_DISPOSER');
  active.set(agent,{dispose,turn:agent.phase.turn});prev?.dispose();
  check(agent);
  log({event:'VI_MAINBRAIN_SCOPED',turn:agent.phase.turn,kept:allow,visible:[...view(agent).v.visible.keys()].sort()});
 };
 // Same-source authenticated human required at execution. The independent initiative
 // guard rejects every tool, including the outer PTC dispatcher, on initiative turns.
 const stop=ctx.tools.guard(exec=>{
  if(!isRoot(exec?.agent))return undefined;
  if(isInitiative(exec.agent))return undefined;
  try{check(exec.agent);if(claimedHuman(exec.agent)&&dispatcher(exec.name))return undefined}catch{}
  return {reason:'Mainbrain may use only its registered dialogue and delegated-work tools.',info:{name:'ViMainbrainGuard',code:'VI_MAINBRAIN_TOOL_DENIED'}};
 });
 const off=ctx.on('agent/disposed',({agent}={})=>release(agent));
 const assemble=ctx.on('system-prompt/assemble',async(_assembly,input,next)=>{
  if(isRoot(input?.agent))check(input.agent);
  const res=await next();if(isRoot(input?.agent))check(input.agent);return res;
 });
 return {claim,dispose(){if(closed)return;closed=true;stop();off();assemble();for(const agent of [...active.keys()])release(agent)}};
}
