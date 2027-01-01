import test from 'node:test';import assert from 'node:assert/strict';
import {workerRequest,validateWorkerReply} from '../src/worker-protocol.mjs';
const sid='session-12345678-1234-1234-1234-123456789012';
const window={schema:'vi-continuity-source-window/1',point:{sessionId:sid},records:Array.from({length:20},(_,i)=>({id:sid+':'+i,sessionId:sid,seq:i,role:'user',text:'I prefer green.',textSha256:'a'.repeat(64)})),sha256:'full'};
const memory={revision:'r1',projection:{current:[{id:'P#'+'b'.repeat(64),statement:'A previous interpretation.'}]}};
const request=()=>workerRequest({window,memory,currentQuery:'that color',turn:23,compact:true});
const value=overrides=>JSON.stringify({version:1,recall:['r19'],proposals:[],...overrides});
const context=r=>({window:r.window,memory:r.memory,wire:r.wire});
test('short wire maps exact source and revision IDs locally without repeating metadata or bodies in reply',()=>{
 const r=request(),data=JSON.parse(r.prompt.split('\n\nINPUT_DATA_JSON\n')[1]);
 assert.deepEqual(Object.keys(data.sourceRecords[0]),['id','role','text']);assert.equal(data.sourceRecords[0].id,'r0');
 assert.equal(data.memory.current[0].id,'m0');assert.ok(value().length<80);
 const v=validateWorkerReply(value({proposals:[{action:'revise',sourceId:'r19',quote:'green',statement:'A corrected preference.',previousId:'m0'}]}),context(r));
 assert.equal(v.recall[0].id,sid+':19');assert.equal(v.proposals[0].source.seq,19);assert.equal(v.proposals[0].previousId,memory.projection.current[0].id);
 assert.equal(v.proposals[0].expectedRevision,'r1');assert.equal(r.window,window);
});
test('unknown aliases, original IDs, invented quotes, extra authority and long proposals fail closed',()=>{
 const r=request();for(const attack of [value({recall:['r999']}),value({recall:[sid+':19']}),value({authority:true}),
  value({proposals:[{action:'adopt',sourceId:'r0',quote:'invented',statement:'x'}]}),
  value({proposals:[{action:'revise',sourceId:'r0',quote:'green',statement:'x',previousId:'m9'}]}),
  value({proposals:[{action:'adopt',sourceId:'r0',quote:'green',statement:'x'.repeat(61)}]}),
  value({proposals:[{action:'adopt',sourceId:'r0',quote:'green',statement:'x'},{action:'adopt',sourceId:'r1',quote:'green',statement:'x'}]}),
  'x'.repeat(1201)])assert.throws(()=>validateWorkerReply(attack,context(r)));
});
test('alias mapping uses this request snapshot, cannot authorize unsubmitted IDs or bypass native success',()=>{
 const short={...window,records:[window.records[19]]};const r=workerRequest({window:short,memory,currentQuery:'q',turn:23,compact:true});
 assert.equal(validateWorkerReply(value({recall:['r0']}),context(r)).recall[0].seq,19);
 assert.throws(()=>validateWorkerReply(value(),context(r)),/OUTSIDE_WINDOW/);
 assert.equal(validateWorkerReply(value({recall:[]}),context(r)).proposals.length,0);
});
test('archive default transport and proposal limits retain their previous contract',()=>{
 const r=workerRequest({window,memory,currentQuery:'',turn:23});assert.equal(r.wire,undefined);
 assert.equal(validateWorkerReply(value({recall:[sid+':19']}),context(r)).recall[0].seq,19);
});
