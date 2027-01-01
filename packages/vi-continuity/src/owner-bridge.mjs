import {createContinuityMemoryPort} from './memory-port.mjs';
import {mountContinuity} from './host-plugin.mjs';
import {resolveHostSourceRef} from '../../vi-living-subject/src/host-source-ref.mjs';
import {verifyHostActionSource} from '../../vi-living-subject/src/host-action-verifier.mjs';

/** Called inside the existing M5 owner's trusted assembly. It borrows, never opens/closes its ledger. */
export function createContinuityOwnerBridge({subjectId,allowedSessions,sidecar,writer,resolver,ports,
  resolveSourceRef=resolveHostSourceRef,resolveDocumentSourceRef,documentAuthority,verifyActionSource=verifyHostActionSource,decodeAssistant,
  mount=mountContinuity,appendRecord,readRecords,memoryPortFactory=createContinuityMemoryPort}={}){
  if(typeof subjectId!=='string'||!subjectId||!Array.isArray(allowedSessions)||!allowedSessions.length
    ||allowedSessions.some(s=>typeof s!=='string'||!s)||!sidecar?.currentSelf||!writer?.appendSubjectAction
    ||!resolver?.sessionOwner||!ports?.getSession||typeof mount!=='function'||typeof memoryPortFactory!=='function')throw Error('OWNER_BRIDGE_CONFIG');
  const allowed=new Set(allowedSessions),attachments=new Map();let closed=false;
  const status=()=>Object.freeze({closed,subjectId,attachmentCount:attachments.size,ownsLedger:false});
  const attach=({ctx,config,work,initialClaim}={})=>{
    if(closed)throw Error('OWNER_BRIDGE_CLOSED');
    if(config?.enabled!==true)return {mounted:false,reason:'DISABLED'};
    if(config.subjectId!==subjectId||!Array.isArray(config.allowedSessions)||!config.allowedSessions.length
      ||config.allowedSessions.some(s=>!allowed.has(s)))throw Error('OWNER_BRIDGE_AUTHORITY');
    if(!ctx||typeof ctx.effect!=='function')throw Error('OWNER_BRIDGE_CONTEXT');
    if(attachments.has(ctx))throw Error('OWNER_BRIDGE_ALREADY_ATTACHED');
    // Fail before registering anything when the borrowed owner is closed/faulted.
    const projection=sidecar.currentSelf();
    if(projection?.ok!==true||projection.subjectId!==subjectId)throw Error('OWNER_BRIDGE_UNAVAILABLE');
    const memory=memoryPortFactory({subjectId,allowedSessions:config.allowedSessions,
      sidecar,writer,resolver,ports,resolveSourceRef,resolveDocumentSourceRef,documentAuthority,verifyActionSource});
    let handle,disposed=false;
    const dispose=()=>{
      if(disposed)return;disposed=true;attachments.delete(ctx);
      try{handle?.dispose();}finally{memory.dispose();}
    };
    try{
      handle=mount({ctx,config,memory,resolver,decodeAssistant,work,appendRecord,readRecords,initialClaim});
      if(handle?.mounted!==true)throw Error('OWNER_BRIDGE_MOUNT_FAILED');
      attachments.set(ctx,{dispose});ctx.effect(()=>dispose,'vi-continuity.owner-attachment()');
      // Only the preset's native dispatcher may receive the same fully guarded execute closure; no raw writer/result callback.
      return Object.freeze({mounted:true,read:memory.read,receipt:memory.receipt,dispose,ready:handle.ready??Promise.resolve(),
        ...(typeof handle.context==='function'?{context:handle.context}:{}),
        ...(typeof handle.prepare==='function'?{prepare:handle.prepare}:{}),
        status:()=>handle.controller?.status?.()??null,
        ...(handle.cognition?{cognition:handle.cognition}:{}),
        ...(config.externalCommitTool===true?{commit:handle.executeCandidate}:{})});
    }catch(e){dispose();throw e;}
  };
  return Object.freeze({attach,status,dispose(){if(closed)return;closed=true;for(const h of [...attachments.values()])h.dispose();}});
}
