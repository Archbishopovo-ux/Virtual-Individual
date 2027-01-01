const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export const CONTROL_SCHEMA='vi-continuity-control/1';
export const CONTROL_KEYS=Object.freeze(['paused','maxTokens','reasoningEffort','archiveEnabled']);
export const isControlRevision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

/** Only background execution settings; no routing, source grants, native gates or job-limit override. */
export function validateControlConfig(value,{supportedReasoningEfforts=['off']}={}){
  if(!plain(value)||Object.keys(value).some(k=>!CONTROL_KEYS.includes(k))||typeof value.paused!=='boolean'
    ||typeof value.archiveEnabled!=='boolean'||!Number.isSafeInteger(value.maxTokens)||value.maxTokens<128||value.maxTokens>8192
    ||!supportedReasoningEfforts.includes(value.reasoningEffort)||!['off','low'].includes(value.reasoningEffort))throw Error('CONTINUITY_CONTROL_CONFIG');
  return Object.freeze({paused:value.paused,maxTokens:value.maxTokens,reasoningEffort:value.reasoningEffort,archiveEnabled:value.archiveEnabled});
}

export function runtimeConfigSnapshot(provider,{workerPreset,supportedReasoningEfforts=['off']}={}){
  const raw=provider();
  if(raw?.ready!==true)return Object.freeze({ready:false,revision:null,paused:true,archiveEnabled:false});
  if(!isControlRevision(raw.revision)||typeof raw.workerPreset!=='string'||!raw.workerPreset
    ||(workerPreset!==undefined&&raw.workerPreset!==workerPreset))throw Error('CONTINUITY_CONTROL_BINDING');
  const config=validateControlConfig(Object.fromEntries(CONTROL_KEYS.map(k=>[k,raw[k]])),{supportedReasoningEfforts});
  return Object.freeze({ready:true,revision:raw.revision,workerPreset:raw.workerPreset,...config});
}
