import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createContinuityMemoryPort} from '../src/memory-port.mjs';
import {openSubjectSidecar} from '../../vi-living-subject/src/subject-sidecar.mjs';
import {createHostSessionResolver} from '../../vi-living-subject/src/host-session-resolver.mjs';
import {resolveHostSourceRef} from '../../vi-living-subject/src/host-source-ref.mjs';
import {verifyHostActionSource} from '../../vi-living-subject/src/host-action-verifier.mjs';
import {createContinuityController} from '../src/controller.mjs';

async function fixture(t,extra={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vi-memory-port-'));
 let opened=openSubjectSidecar({dir,subjectId:'TEST-SUBJECT',create:true});assert.equal(opened.ok,true);
 const sessions=new Map(['TEST-MAIN','TEST-HISTORY','FOREIGN'].map(id=>[id,{id}])),agent={session:sessions.get('TEST-MAIN')};
 const ports={getSession:sid=>sessions.get(sid),readSession:async sid=>({session:sessions.get(sid),events:[]}),readEvent:async ({sessionId,seq})=>({session:{id:sessionId},target:{seq,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'SYNTHETIC_SOURCE_BODY_NOT_IN_RECEIPTS'}]}}})};
 const resolver=createHostSessionResolver({binding:[{subjectId:'TEST-SUBJECT',sessions:['TEST-MAIN','TEST-HISTORY'],qualifiedBy:'explicit-config'},
  {subjectId:'FOREIGN-SUBJECT',sessions:['FOREIGN'],qualifiedBy:'explicit-config'}],ports});
 for(const sid of sessions.keys())await resolver.verify(sid);
 const listeners=new Set(),ctx={on(name,fn){assert.equal(name,'tools/result');listeners.add(fn);return()=>listeners.delete(fn);}};
 const config={subjectId:'TEST-SUBJECT',allowedSessions:['TEST-MAIN'],sidecar:opened.sidecar,writer:opened.writer,resolver,ports,resolveSourceRef:resolveHostSourceRef,verifyActionSource:verifyHostActionSource,...extra};
 const memory=createContinuityMemoryPort(config);assert.equal(memory.bind(ctx).ok,true);
 const tool=memory.toolDefinition({authorize:exec=>exec.agent===agent&&ports.getSession('TEST-MAIN')===exec.agent.session});
 const emit=(exec,result)=>{for(const fn of [...listeners])fn(exec,result);};
 const exec=callId=>({agent,callId});
 const candidate=(patch={})=>memory.propose({action:'adopt',source:{sessionId:'TEST-MAIN',seq:1},statement:'Synthetic preference',expectedRevision:memory.read().revision,...patch});
 t.after(()=>{memory.dispose();opened.sidecar.close();resolver.dispose();if(!path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('Bad cleanup target');fs.rmSync(dir,{recursive:true,force:true});});
 return {memory,tool,emit,exec,candidate,opened,dir,ports,resolver,agent,sessions,listeners,config};
}
test('native success only commits after official result; receipts contain no statement/body and port has no raw capability',async t=>{
 const f=await fixture(t),c=f.candidate(),e=f.exec('CALL-1');assert.equal(c.ok,true);
 const value=await f.tool.execute({candidateId:c.id},e);assert.equal(value.status,'pending');assert.equal(f.opened.sidecar.size,0);assert.equal(f.memory.receipt(e.callId).status,'pending');
 f.emit(e,{isError:false});assert.equal(f.opened.sidecar.size,1);assert.equal(f.memory.receipt(e.callId).status,'committed');assert.equal(f.memory.read().projection.current.length,1);
 assert.equal(f.memory.writer,undefined);assert.equal(f.memory.complete,undefined);assert.equal(f.memory.handler,undefined);
 assert.doesNotMatch(JSON.stringify(f.memory.receipt(e.callId)),/Synthetic preference|SYNTHETIC_SOURCE_BODY/);
 assert.equal(f.memory.receipt('unknown').known,false);assert.equal(f.memory.receipt('unknown').status,'unknown');
});
test('an adopted basis stays readable in this process and never enters the receipt',async t=>{
 const f=await fixture(t),c=f.candidate({basis:'tendency',supportCount:2}),e=f.exec('BASIS');
 assert.equal(c.ok,true);await f.tool.execute({candidateId:c.id},e);f.emit(e,{isError:false});
 const row=f.memory.read().projection.current[0];
 assert.equal(row.basis,'tendency');assert.equal(row.supportCount,2);
 assert.doesNotMatch(JSON.stringify(f.memory.receipt(e.callId)),/tendency/);
});
test('basis and support count are validated at propose',async t=>{
 const f=await fixture(t);
 assert.equal(f.candidate({basis:'fact'}).reason,'MEMORY_BAD_CANDIDATE');
 assert.equal(f.candidate({supportCount:9}).reason,'MEMORY_BAD_CANDIDATE');
 assert.equal(f.opened.sidecar.size,0);
});
test('dialogue cannot be adopted as an occurred experience through the memory port',async t=>{
 const f=await fixture(t);
 const result=f.candidate({basis:'experience',statement:'The contact happened.'});
 assert.equal(result.reason,'MEMORY_EXPERIENCE_UNVERIFIED');
 assert.equal(f.opened.sidecar.size,0);
});
test('failed, unknown, or absent official success never writes',async t=>{
 for(const [i,result]of [{isError:true},{},{isError:null},undefined].entries()){
  const f=await fixture(t),c=f.candidate(),e=f.exec('FAIL-'+i);await f.tool.execute({candidateId:c.id},e);f.emit(e,result);
  assert.equal(f.opened.sidecar.size,0);assert.equal(f.memory.receipt(e.callId).status,'rejected');
 }
});
test('wrong Agent, unallowed actor, forged candidate action and foreign subject fail closed',async t=>{
 const f=await fixture(t),c=f.candidate();
 await assert.rejects(f.tool.execute({candidateId:c.id},{callId:'BAD',agent:{session:f.agent.session}}),/MEMORY_UNAUTHORIZED/);
 await assert.rejects(f.tool.execute({candidateId:c.id},{callId:'BAD-2',agent:{session:f.sessions.get('TEST-HISTORY')}}),/ACTING_SESSION_NOT_ALLOWED/);
 await assert.rejects(f.tool.execute({candidateId:c.id,action:'adopt'},f.exec('BAD-3')),/BAD_TOOL_INPUT/);
 assert.equal(f.candidate({source:{sessionId:'FOREIGN',seq:1}}).reason,'MEMORY_CROSS_SUBJECT_SOURCE');assert.equal(f.opened.sidecar.size,0);
});
test('stable candidate IDs dedupe repeats, including a completed known candidate',async t=>{
 const f=await fixture(t),payload={action:'adopt',source:{sessionId:'TEST-MAIN',seq:1},statement:'Stable candidate',expectedRevision:'empty'};
 const one=f.memory.propose(payload),two=f.memory.propose(structuredClone(payload));assert.equal(one.id,two.id);assert.equal(two.idempotent,true);
 const e=f.exec('DEDUPE');await f.tool.execute({candidateId:one.id},e);f.emit(e,{isError:false});f.emit(e,{isError:false});assert.equal(f.opened.sidecar.size,1);
 const after=f.memory.propose(payload);assert.equal(after.id,one.id);assert.equal(after.status,'committed');
});
test('stale revision is rejected at propose, execute, and actual writer append',async t=>{
 const f=await fixture(t),first=f.candidate(),late=f.candidate({source:{sessionId:'TEST-MAIN',seq:2},statement:'Late'}),e=f.exec('FIRST');
 await f.tool.execute({candidateId:first.id},e);f.emit(e,{isError:false});
 assert.equal(f.candidate({expectedRevision:'empty',source:{sessionId:'TEST-MAIN',seq:3}}).reason,'MEMORY_STALE_REVISION');
 await assert.rejects(f.tool.execute({candidateId:late.id},f.exec('LATE')),/MEMORY_STALE_REVISION/);
 const a=f.candidate({source:{sessionId:'TEST-MAIN',seq:4},statement:'One'}),b=f.candidate({source:{sessionId:'TEST-MAIN',seq:5},statement:'Two'});
 const ea=f.exec('A'),eb=f.exec('B');await f.tool.execute({candidateId:a.id},ea);await f.tool.execute({candidateId:b.id},eb);
 f.emit(ea,{isError:false});f.emit(eb,{isError:false});assert.equal(f.opened.sidecar.size,2);assert.equal(f.memory.receipt(eb.callId).reason,'MEMORY_STALE_REVISION');
});
test('revise targets current head only; a fresh ledger revision cannot authorize revising a superseded interpretation',async t=>{
 const f=await fixture(t),a=f.candidate(),ea=f.exec('ADOPT');await f.tool.execute({candidateId:a.id},ea);f.emit(ea,{isError:false});const old=f.memory.read().projection.current[0].id;
 const b=f.candidate({action:'revise',previousId:old,source:{sessionId:'TEST-MAIN',seq:2},statement:'Corrected'}),eb=f.exec('REVISE');await f.tool.execute({candidateId:b.id},eb);f.emit(eb,{isError:false});
 const late=f.candidate({action:'revise',previousId:old,source:{sessionId:'TEST-MAIN',seq:3},statement:'Stale fork'});assert.equal(late.reason,'MEMORY_PREVIOUS_NOT_CURRENT');
 assert.equal(f.memory.read().projection.current.length,1);
});
test('same-subject explicit historical source is distinct from the current acting occurrence',async t=>{
 const f=await fixture(t),c=f.candidate({source:{sessionId:'TEST-HISTORY',seq:7}}),e=f.exec('HISTORY');assert.equal(c.ok,true);
 await f.tool.execute({candidateId:c.id},e);f.emit(e,{isError:false});
 const entry=f.opened.sidecar.entries()[0];assert.equal(entry.source.sessionId,'TEST-HISTORY');assert.equal(entry.source.eventId,'TEST-HISTORY:7');assert.equal(entry.occurrence.sessionId,'TEST-MAIN');
});
test('source qualification revoked while pending prevents append even if main Agent remains valid',async t=>{
 const f=await fixture(t),c=f.candidate({source:{sessionId:'TEST-HISTORY',seq:7}}),e=f.exec('HISTORY-STALE');
 await f.tool.execute({candidateId:c.id},e);f.resolver.invalidate('source revoked',{sessionId:'TEST-HISTORY'});f.emit(e,{isError:false});
 assert.equal(f.opened.sidecar.size,0);assert.equal(f.memory.receipt(e.callId).reason,'MEMORY_SOURCE_QUALIFICATION_CHANGED');
});
test('dispose clears pending and unbinds, later native result cannot commit',async t=>{
 const f=await fixture(t),c=f.candidate(),e=f.exec('DISPOSE');await f.tool.execute({candidateId:c.id},e);f.memory.dispose();assert.equal(f.listeners.size,0);f.emit(e,{isError:false});
 assert.equal(f.opened.sidecar.size,0);assert.equal(f.memory.receipt(e.callId).reason,'MEMORY_DISPOSED');assert.equal(f.memory.read().revision,null);
});
test('a settled candidate cannot be committed afterwards',async t=>{
 const f=await fixture(t),c=f.candidate(),e=f.exec('SETTLE');
 assert.deepEqual(f.memory.settle(c.id),{ok:true,id:c.id,status:'settled',idempotent:false});
 assert.deepEqual(f.memory.settle(c.id),{ok:true,id:c.id,status:'settled',idempotent:true});
 assert.equal(f.memory.settle('memory-unknown').reason,'MEMORY_UNKNOWN_CANDIDATE');
 const reopened=f.memory.propose({action:'adopt',source:{sessionId:'TEST-MAIN',seq:1},statement:'Synthetic preference',expectedRevision:'empty'});
 assert.equal(reopened.status,'settled');
 await assert.rejects(f.tool.execute({candidateId:c.id},e),/MEMORY_CANDIDATE_NOT_OPEN/);
 assert.equal(f.opened.sidecar.size,0);
});

test('a held restored candidate is blocked at the real native commit gate until this turn approves it',async t=>{
 const f=await fixture(t),c=f.candidate();f.agent.phase={turn:1};
 const window={schema:'vi-continuity-source-window/1',point:{subjectId:'TEST-SUBJECT',sessionId:'TEST-MAIN',maxSequence:1},
  records:[{id:'TEST-MAIN:1',sessionId:'TEST-MAIN',seq:1,role:'user',text:'green',textSha256:'synthetic'}],sha256:'synthetic'};
 let keep=false;
 const controller=createContinuityController({subjectId:'TEST-SUBJECT',allowedSessions:['TEST-MAIN'],reader:{capture:async()=>window},memory:f.memory,
  archive:{restore:async()=>({candidates:[{id:c.id,action:'adopt',source:{sessionId:'TEST-MAIN',seq:1},statement:'Synthetic preference',expectedRevision:'empty'}]}),dispose(){}},
  work:async()=>JSON.stringify({version:1,recall:[],proposals:[],reviews:keep?[{candidateId:'c0',verdict:'keep'}]:[]})});
 const claim=()=>controller.claim({agent:f.agent,turn:f.agent.phase.turn,message:{source:{kind:'user'},content:[{type:'text',text:'Please correct that old interpretation.'}]}});
 claim();const held=await controller.prepare({agent:f.agent,turn:1});assert.deepEqual(held.candidates,[]);assert.deepEqual(held.heldCandidateIds,[c.id]);
 await assert.rejects(f.tool.execute({candidateId:c.id},f.exec('HELD-CALL')),/MEMORY_CANDIDATE_NOT_OPEN/);assert.equal(f.opened.sidecar.size,0);
 keep=true;f.agent.phase.turn=2;claim();const approved=await controller.prepare({agent:f.agent,turn:2});assert.equal(approved.candidates.length,1);
 const e=f.exec('REVIEWED-CALL');await f.tool.execute({candidateId:c.id},e);f.emit(e,{isError:false});assert.equal(f.opened.sidecar.size,1);
 controller.dispose();
});

test('review-required creation never exposes a transient open candidate',async t=>{
 const f=await fixture(t);
 const c=f.memory.propose({action:'adopt',source:{sessionId:'TEST-MAIN',seq:1},statement:'Historical interpretation',expectedRevision:'empty'},{reviewRequired:true});
 assert.equal(c.status,'held');await assert.rejects(f.tool.execute({candidateId:c.id},f.exec('BEFORE-REVIEW')),/MEMORY_CANDIDATE_NOT_OPEN/);
 assert.equal(f.memory.settle(c.id).status,'settled');assert.equal(f.memory.approve(c.id).ok,false);
});
test('settling an already committed candidate is refused, not reversed',async t=>{
 const f=await fixture(t),c=f.candidate(),e=f.exec('COMMIT');await f.tool.execute({candidateId:c.id},e);f.emit(e,{isError:false});
 assert.equal(f.memory.settle(c.id).reason,'MEMORY_CANDIDATE_NOT_OPEN');
 assert.equal(f.opened.sidecar.size,1);assert.equal(f.memory.read().projection.current.length,1);
});
test('cold reopen reads the same existing sidecar and never creates a second ledger',async t=>{
 const f=await fixture(t),c=f.candidate(),e=f.exec('COLD');await f.tool.execute({candidateId:c.id},e);f.emit(e,{isError:false});const before=f.memory.read();
 f.memory.dispose();f.opened.sidecar.close();const again=openSubjectSidecar({dir:f.dir,subjectId:'TEST-SUBJECT'});assert.equal(again.ok,true);
 const cold=createContinuityMemoryPort({...f.config,sidecar:again.sidecar,writer:again.writer});
 assert.equal(cold.read().revision,before.revision);assert.deepEqual(cold.read().projection.current,before.projection.current);
 assert.deepEqual(cold.receipt('COLD'),{known:true,status:'committed',callId:'COLD',entryId:before.projection.current[0].id,candidateId:null,recovered:true});
 cold.dispose();again.sidecar.close();assert.deepEqual(fs.readdirSync(f.dir).sort(),['ledger.jsonl','meta.json']);
});
