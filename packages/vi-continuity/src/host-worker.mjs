export const WORKER_OUTPUT_SCHEMA={type:'object',additionalProperties:false,properties:{
  version:{type:'integer',const:1},
  recall:{type:'array',items:{type:'string'}},
  recallExcerpts:{type:'array',items:{type:'object',additionalProperties:false,properties:{
    sourceId:{type:'string'},quote:{type:'string'},purpose:{type:'string',enum:['relationship','preference','event','intention','technical','quotation']}},
    required:['sourceId','quote','purpose']}},
  proposals:{type:'array',items:{type:'object',additionalProperties:false,properties:{
    action:{type:'string',enum:['adopt','revise','withdraw']},sourceId:{type:'string'},quote:{type:'string'},
    statement:{type:'string'},previousId:{type:'string'},
    basis:{type:'string',enum:['user-fact','experience','interpretation','tendency']},
    support:{type:'array',items:{type:'object',additionalProperties:false,properties:{
      sourceId:{type:'string'},quote:{type:'string'}},required:['sourceId','quote']}}},
    required:['action','sourceId','quote','statement']}},
  reviews:{type:'array',items:{type:'object',additionalProperties:false,properties:{
    candidateId:{type:'string'},verdict:{type:'string',enum:['keep','discard','revise']},
    sourceId:{type:'string'},quote:{type:'string'},statement:{type:'string'}},required:['candidateId','verdict']}}},
  required:['version','recall','proposals']};

/** Restrict native structured output to this submitted source window. Memory IDs
 * are revision targets, never recall-source IDs. Keep the provider-compatible
 * base schema unchanged; no unsupported array/string size keywords are added. */
function scopedSchema(schema,window,wire){
  if(schema!==WORKER_OUTPUT_SCHEMA||(!window&&!wire))return schema;
  const sources=wire?.sources instanceof Map?[...wire.sources.keys()]:(window?.records??[]).map(r=>r.id);
  const memories=wire?.memories instanceof Map?[...wire.memories.keys()]:[];
  const candidates=wire?.candidates instanceof Map?[...wire.candidates.keys()]:[];
  const result=structuredClone(schema),p=result.properties;
  const restrict=(field,ids)=>{if(field&&ids.length)field.enum=[...ids];};
  restrict(p.recall.items,sources);
  restrict(p.recallExcerpts.items.properties.sourceId,sources);
  restrict(p.proposals.items.properties.sourceId,sources);
  restrict(p.proposals.items.properties.support.items.properties.sourceId,sources);
  restrict(p.proposals.items.properties.previousId,memories);
  restrict(p.reviews.items.properties.candidateId,candidates);
  restrict(p.reviews.items.properties.sourceId,sources);
  p.proposals.items.properties.basis.enum=['user-fact','interpretation','tendency'];
  return result;
}

/** Validate the exact old native schema locally because DSH 0.4 returns text.
 * The downstream source/quote/epoch gates still independently validate it. */
function matchesSchema(v,s,depth=0){
  if(!s||depth>12||typeof s!=='object')return false;
  if(Object.hasOwn(s,'const')&&v!==s.const)return false;
  if(s.enum&&!s.enum.includes(v))return false;
  if(s.type==='object'){
    if(!v||typeof v!=='object'||Array.isArray(v))return false;
    if((s.required??[]).some(k=>!Object.hasOwn(v,k)))return false;
    return Object.keys(v).every(k=>Object.hasOwn(s.properties??{},k)?matchesSchema(v[k],s.properties[k],depth+1):s.additionalProperties!==false);
  }
  if(s.type==='array')return Array.isArray(v)&&v.every(x=>matchesSchema(x,s.items,depth+1));
  if(s.type==='integer')return Number.isSafeInteger(v);
  if(s.type==='string')return typeof v==='string';
  if(s.type==='number')return typeof v==='number'&&Number.isFinite(v);
  if(s.type==='boolean')return typeof v==='boolean';
  if(s.type==='null')return v===null;
  return false;
}
/** Actual official spawn + independent preset + caller completion; no shadow task scheduler. */
export function createHostWorker({subagents,workerPreset,agentOptions,onMetadata=()=>{},timeoutMs=45000,outputSchema=WORKER_OUTPUT_SCHEMA}={}){
  if(typeof subagents?.startActivation!=='function'||typeof workerPreset!=='string'||!workerPreset)throw Error('HOST_WORKER_CONFIG');
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw Error('HOST_WORKER_TIMEOUT_CONFIG');
  const fixedOptions=agentOptions?structuredClone(agentOptions):undefined;let pendingJobs=0;
  const work=async({prompt,agent,turn,signal,inputSha256,runtimeConfig,window,wire})=>{
    const adopted=runtimeConfig?runtimeConfigSnapshot(()=>runtimeConfig,{workerPreset}):null;
    if(adopted?.ready===false)throw Error('HOST_WORKER_CONTROL_NOT_READY');
    if(adopted?.paused===true)throw Error('HOST_WORKER_PAUSED');
    const options=adopted?{...fixedOptions,maxTokens:adopted.maxTokens,reasoningEffort:adopted.reasoningEffort}:fixedOptions;
    signal?.throwIfAborted();let handle,abortListener;
    const deadline=AbortSignal.timeout(timeoutMs),boundedSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    try{
      pendingJobs++;
      const prompt040='DSH 0.4 transport: return only a single JSON object as your final text. No tools, no Markdown fences, no surrounding prose. Schema: '+JSON.stringify(scopedSchema(outputSchema,window,wire))+'\n\n'+prompt.replaceAll('Submit the result by calling the native structured_output tool, never by finishing with plain text or a JSON text answer.','Submit the result as a single final JSON object, no other text.').replaceAll('Call native structured_output immediately with','Return exactly one final JSON object with').replaceAll('调用原生 structured_output','以最终纯 JSON 回复输出');
      const request={parent:agent,prompt:[{type:'text',text:prompt040}],agentPreset:workerPreset,
        ...(options?{agentOptions:options}:{}),maxDepth:1};
      // RC2 consumes the flat activation contract. Alpha consumed request.
      // One dispatch supports both readers; never retry a possibly accepted child.
      handle=await subagents.startActivation({delivery:'caller',provider:'spawn',label:'vi-continuity',
        ...request,signal:boundedSignal});
      const cancelled=new Promise((_,reject)=>{abortListener=()=>reject(Error(deadline.aborted?'HOST_WORKER_TIMEOUT':'HOST_WORKER_ABORTED'));boundedSignal.addEventListener('abort',abortListener,{once:true});if(boundedSignal.aborted)abortListener();});
      const result=await Promise.race([handle.result,cancelled]);boundedSignal.throwIfAborted();
      const output=result?.output;const txt=Array.isArray(output)&&output.length>0&&output.every(b=>b?.type==='text'&&typeof b.text==='string')?output.map(b=>b.text).join(''):null;
      if(result.stopReason!=='completed'||txt===null||txt.length>16000){
        const stopReason=['completed','error','max-tokens','aborted'].includes(result.stopReason)?result.stopReason:'unknown';
        try{onMetadata({event:'CONTINUITY_WORKER_FAILED',turn,inputSha256,childId:handle.childId,workerPreset,
          stopReason,hasText:txt!==null});}catch{}
        throw Error('HOST_WORKER_NO_FINAL_JSON_SUCCESS');
      }
      try{onMetadata({event:'CONTINUITY_WORKER_COMPLETED',turn,inputSha256,childId:handle.childId,workerPreset});}catch{}
      let decoded;try{decoded=JSON.parse(txt);}catch{throw Error('HOST_WORKER_FINAL_JSON_INVALID');}
      if(!matchesSchema(decoded,scopedSchema(outputSchema,window,wire)))throw Error('HOST_WORKER_FINAL_JSON_SHAPE');
      return JSON.stringify(decoded);
    }finally{try{if(abortListener)boundedSignal.removeEventListener('abort',abortListener);if(handle)await handle.dispose();}finally{pendingJobs--;}}
  };
  work.status=()=>({pendingJobs});return work;
}
import {runtimeConfigSnapshot} from './runtime-config.mjs';
