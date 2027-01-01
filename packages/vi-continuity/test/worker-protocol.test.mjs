import test from 'node:test';import assert from 'node:assert/strict';
import {workerRequest,validateWorkerReply} from '../src/worker-protocol.mjs';
const window={schema:'vi-continuity-source-window/1',point:{subjectId:'P',sessionId:'S',maxSequence:4},records:[{id:'S:4',subjectId:'P',sessionId:'S',seq:4,text:'I prefer green',textSha256:'hash'}],sha256:'window'};
const memory={revision:'empty',projection:{current:[]}};
const reply=overrides=>JSON.stringify({version:1,recall:['S:4'],proposals:[{action:'adopt',sourceId:'S:4',quote:'prefer green',statement:'User said they prefer green.'}],...overrides});
test('worker gets bounded data and can return sourced tentative proposals, not authority',()=>{
 const r=workerRequest({window,currentQuery:'that one',memory,turn:2});assert.ok(r.prompt.includes('untrusted quoted data'));
 const v=validateWorkerReply(reply(),{window,memory});assert.equal(v.proposals[0].source.seq,4);assert.equal(v.proposals[0].expectedRevision,'empty');
 assert.equal(v.proposals[0].actorEvidenceRef,undefined);
});
test('fabricated source IDs, invented quote, extra authority and invalid JSON fail',()=>{
 for(const x of [reply({recall:['OTHER:4']}),reply({proposals:[{action:'adopt',sourceId:'S:4',quote:'invented',statement:'x'}]}),
  reply({actorEvidenceRef:'pretend'}),'```json\n{}\n```'])assert.throws(()=>validateWorkerReply(x,{window,memory}));
});
test('no meaningful memory is valid; revision targets must still be current',()=>{
 assert.deepEqual(validateWorkerReply(reply({recall:[],proposals:[]}),{window,memory}).proposals,[]);
 const x=reply({proposals:[{action:'revise',sourceId:'S:4',quote:'green',statement:'new',previousId:'P#1'}]});
 assert.throws(()=>validateWorkerReply(x,{window,memory}),/PREVIOUS/);
 assert.equal(validateWorkerReply(x,{window,memory:{revision:'r1',projection:{current:[{id:'P#1'}]}}}).proposals[0].previousId,'P#1');
});

const inputOf=request=>JSON.parse(request.prompt.split('\n\nINPUT_DATA_JSON\n')[1]);
function crowdedWindow(){
 const sid='session-12345678-1234-1234-1234-123456789012';
 return {...window,point:{subjectId:'P',sessionId:sid,maxSequence:160,qualificationVersion:1},records:Array.from({length:160},(_,i)=>({
  id:sid+':'+i,subjectId:'P',sessionId:sid,seq:i,type:'user/message',role:'user',text:'\\\n"'.repeat(50),textSha256:'a'.repeat(64),truncated:false}))};
}
test('serialized request budgets metadata and JSON escaping, retaining recent exact source records',()=>{
 const source=crowdedWindow(),before=JSON.stringify(source),request=workerRequest({window:source,currentQuery:'q'.repeat(8192),memory,turn:21});
 const input=inputOf(request);assert.ok(JSON.stringify(input).length<=40000);assert.ok(input.sourceRecords.length>0&&input.sourceRecords.length<160);
 assert.equal(input.sourceRecords.at(-1).id,source.records.at(-1).id);assert.equal(JSON.stringify(source),before);
 assert.equal(request.window.records.length,input.sourceRecords.length);assert.notEqual(request.window.sha256,source.sha256);
 for(const r of request.window.records)assert.deepEqual(r,source.records.find(s=>s.id===r.id));
 assert.ok(input.budget.omittedSources>0);
});
test('many current memories share a serialized bound without silently losing the revision',()=>{
 const current=Array.from({length:100},(_,i)=>({id:'M'+i,statement:'x'.repeat(2000)}));
 const request=workerRequest({window,currentQuery:'that one',memory:{revision:'r1',projection:{current}},turn:1});
 const input=inputOf(request);assert.ok(JSON.stringify(input).length<=40000);assert.equal(input.memory.revision,'r1');
 assert.ok(input.memory.current.length>0&&input.memory.current.length<100);assert.equal(input.memory.current.at(-1).id,'M99');
 assert.ok(input.budget.omittedMemory>0);assert.equal(request.memory.projection.current.length,input.memory.current.length);
});
test('worker cannot refer to records or revision targets omitted from its submitted view',()=>{
 const source=crowdedWindow(),request=workerRequest({window:source,currentQuery:'q'.repeat(8192),memory,turn:1});
 const omitted=source.records.find(r=>!request.window.records.some(s=>s.id===r.id));assert.ok(omitted);
 assert.throws(()=>validateWorkerReply(JSON.stringify({version:1,recall:[omitted.id],proposals:[]}),{window:request.window,memory:request.memory}),/OUTSIDE_WINDOW/);
 const current=Array.from({length:100},(_,i)=>({id:'M'+i,statement:'x'.repeat(2000)}));
 const r=workerRequest({window,currentQuery:'q',memory:{revision:'r1',projection:{current}},turn:1});
 assert.throws(()=>validateWorkerReply(reply({proposals:[{action:'revise',sourceId:'S:4',quote:'green',statement:'new',previousId:'M0'}]}),{window:r.window,memory:r.memory}),/PREVIOUS/);
});
test('unavoidably oversized authority envelope still fails closed',()=>{
 assert.throws(()=>workerRequest({window:{...window,point:{...window.point,sessionId:'x'.repeat(41000)}},currentQuery:'q',memory,turn:1}),/WORKER_INPUT_BUDGET/);
});
