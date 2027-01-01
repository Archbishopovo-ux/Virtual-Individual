// Canonical contract shared by the normal production launcher, guardian and owner.
// This describes a scope, not an authorization: only the guardian's one-use lease
// admits a validated owner. Never infer a grant from preset/cwd or profile alone.
import path from 'node:path';
import {createHash} from 'node:crypto';
const sid=/^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const safe=x=>typeof x==='string'&&x.length>0&&x.length<=256&&!/[\u0000-\u001f\u007f]/u.test(x);
const abs=x=>typeof x==='string'&&path.isAbsolute(x)&&path.resolve(x)===x;
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const hash=x=>createHash('sha256').update(x).digest('hex');
const sorted=x=>Array.isArray(x)?x.map(sorted):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,sorted(x[k])])):x;
const need=v=>{if(!v)throw Error('PRODUCTION_MEMORY_CONTRACT')};
export const PRODUCTION_OWNER_ID='vi-fresh-memory-owner';
export const PRODUCTION_SCHEMA='vi-fresh-memory-owner/v1';
export function validateFreshMemoryConfig(c){
  need(exact(c,['enabled','schema','qualifiedBy','memoryRoot','receiptSha256','subjectId','policyId','principalPath','ownerSession','rootPreset','trustedCwd','sdkPackageJson','workerPreset','workerAgentOptions','historySeedSessions','archiveEnabled','fishRecall','legacy','controlPath']));
  need(c.enabled===true&&c.schema===PRODUCTION_SCHEMA&&['vi-fresh-genesis','vi-portable-import'].includes(c.qualifiedBy)&&/^[a-f0-9]{64}$/.test(c.receiptSha256??'')&&
    [c.memoryRoot,c.principalPath,c.trustedCwd,c.sdkPackageJson].every(abs)&&[c.subjectId,c.policyId,c.rootPreset,c.workerPreset].every(safe)&&c.workerPreset!==c.rootPreset&&sid.test(c.ownerSession));
  need(exact(c.workerAgentOptions,['provider','model','reasoningEffort','maxTokens'])&&safe(c.workerAgentOptions.provider)&&safe(c.workerAgentOptions.model)&&['off','low'].includes(c.workerAgentOptions.reasoningEffort)&&Number.isSafeInteger(c.workerAgentOptions.maxTokens)&&c.workerAgentOptions.maxTokens>=128&&c.workerAgentOptions.maxTokens<=8192);
  need(c.legacy===null&&c.controlPath===null&&Array.isArray(c.historySeedSessions)&&c.historySeedSessions.length===0&&c.historySeedSessions.every(x=>sid.test(x)&&x!==c.ownerSession)&&new Set(c.historySeedSessions).size===c.historySeedSessions.length&&typeof c.archiveEnabled==='boolean'&&typeof c.fishRecall==='boolean');
  if(c.legacy!==null){const x=c.legacy;need(exact(x,['catalogPath','catalogSha256','sourceRoot','graphRoot','narration','minimumEvidenceRatio'])&&[x.catalogPath,x.sourceRoot,x.graphRoot].every(abs)&&/^[a-f0-9]{64}$/.test(x.catalogSha256??'')&&x.graphRoot===path.join(c.memoryRoot,'legacy-graph')&&Number.isFinite(x.minimumEvidenceRatio)&&x.minimumEvidenceRatio>=0&&x.minimumEvidenceRatio<=1);}
  need(c.controlPath===null||c.controlPath===path.join(c.memoryRoot,'control','background.json'));
  const stable=structuredClone(c);return Object.freeze({config:stable,binding:hash(JSON.stringify(sorted(stable)))});
}


export function buildFreshMemoryLaunchConfig({root,subjectId,ownerSession,sdkPackageJson,memoryWorker,receiptSha256,qualifiedBy='vi-fresh-genesis'}){
 const config={enabled:true,schema:PRODUCTION_SCHEMA,qualifiedBy,memoryRoot:path.join(root,'memory'),receiptSha256,subjectId,policyId:'fresh-individual',principalPath:path.join(root,'principal.json'),ownerSession,rootPreset:'vi-active',trustedCwd:path.join(root,'workspace'),sdkPackageJson,workerPreset:'vi-memory-worker',workerAgentOptions:memoryWorker,historySeedSessions:[],archiveEnabled:true,fishRecall:false,legacy:null,controlPath:null};
 return validateFreshMemoryConfig(config);
}
