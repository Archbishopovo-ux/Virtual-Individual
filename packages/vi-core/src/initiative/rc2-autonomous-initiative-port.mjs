import {createHash} from 'node:crypto';
import {mkdirSync,openSync,closeSync,fsyncSync} from 'node:fs';
import path from 'node:path';

const ready=s=>s?.enabled===true&&s.owner===true&&s.toolsSuppressed===true&&s.projectionGated===true
  &&[s.binding,s.sessionId,s.baseline,s.hostEpoch].every(x=>typeof x==='string'&&x.length>0);
const same=(a,b)=>ready(b)&&['binding','sessionId','baseline','hostEpoch'].every(k=>a[k]===b[k]);

export function createDurableInitiativeClaim(root){
  mkdirSync(root,{recursive:true});
  return ({sessionId,baseline})=>{
    // Persist only a digest, and keep the claim even when the result is unknown.
    const key=createHash('sha256').update(JSON.stringify([sessionId,baseline])).digest('hex');
    let fd;
    try{fd=openSync(path.join(root,key+'.claim'),'wx',0o600);}
    catch(e){if(e.code==='EEXIST')return false;throw e;}
    try{fsyncSync(fd);}finally{closeSync(fd);}
    return true;
  };
}

// RC2 boundary. readSettlement must resolve only events from the official durable
// Session log, and toolsSuppressed must be established by the Host for this input.
// This port does not itself configure either the Host or the window subscriber.
export function createAutonomousInitiativePort({readEligibility,getAgent,claim,createUserMessage,flush,readSettlement,publish}){
  return async opportunity=>{
    const a=readEligibility();
    if(!ready(a)||opportunity?.kind!=='initiative-observation'||a.baseline!==opportunity.baseline)return 'ineligible';
    const ticket={...a},agent=getAgent(ticket.sessionId);
    const idle=()=>agent?.session?.id===ticket.sessionId&&agent.status==='idle'
      &&agent.inbox?.hasPending===false&&getAgent(ticket.sessionId)===agent;
    if(!idle()||!same(ticket,readEligibility()))return 'busy';
    if(!claim(ticket))return 'claimed';
    if(!idle()||!same(ticket,readEligibility()))return 'stale';
    const facts = Object.fromEntries(['at','lastHumanAt','worldOnline','quiet','focus'].filter(k=>typeof opportunity.facts?.[k]==='boolean'||Number.isFinite(opportunity.facts?.[k])).map(k=>[k,opportunity.facts[k]]));
    const m=createUserMessage({source:{kind:'vi-initiative',hostEpoch:ticket.hostEpoch},content:[{type:'text',
      text:'\u73b0\u5728\u662f\u4f60\u81ea\u5df1\u7684\u601d\u8003\u65f6\u95f4\u3002\u8fd9\u662f\u4e00\u6b21\u5bf9\u60c5\u51b5\u7684\u89c2\u5bdf\uff0c\u4e0d\u662f\u5bf9\u65b0\u7528\u6237\u6d88\u606f\u7684\u56de\u590d\u3002\u65f6\u673a\u3001\u8981\u4e0d\u8981\u8bf4\u548c\u8bf4\u4ec0\u4e48\u90fd\u7531\u4f60\u81ea\u5df1\u5224\u65ad\uff0c\u7ed3\u5408\u5171\u540c\u5386\u53f2\u548c\u771f\u5b9e\u5904\u5883\u3002\u4e0d\u5f00\u53e3\u65f6\u53ea\u8f93\u51fa SILENT\u3002\u5df2\u77e5\u60c5\u51b5\uff1a'+JSON.stringify(facts)}]});
    agent.followup(m);
    await agent.whenIdle();
    if(!same(ticket,readEligibility())||!idle())return 'stale';
    if(await flush(agent.session)!==true)return 'unflushed';
    const r=await readSettlement({sessionId:ticket.sessionId,inputId:m.id});
    if(r?.inputId!==m.id||r.sessionId!==ticket.sessionId||r.sourceKind!=='vi-initiative'
      ||r.turnKind!=='completed'||r.assistantRole!=='assistant'||r.visible!==true||r.toolCalls!==0
      ||typeof r.text!=='string'||!r.text.trim()||r.text.trim().toUpperCase()==='SILENT'
      ||!Number.isSafeInteger(r.sequence)||r.sequence<=0)return 'no-reply';
    if(!same(ticket,readEligibility())||!idle())return 'stale';
    return await publish({sessionId:ticket.sessionId,hostEpoch:ticket.hostEpoch,sequence:r.sequence,turn:r.turn,inputId:r.inputId,assistantId:r.assistantId})===true?'published':'unpublished';
  };
}
