import test from 'node:test';
import assert from 'node:assert/strict';
import {createSourceWindow,visibleMessage} from '../src/source-window.mjs';
function setup(overrides={}){
 let version=1;const header={id:'S'},events=[{seq:0,type:'system/message',data:{content:[{type:'text',text:'PRIVATE_SOUL'}]}},
  {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'Prefer green'}]}},
  {seq:2,type:'assistant/message',data:{content:[{type:'reasoning',text:'PRIVATE_REASONING'},{type:'tool-call',input:'PRIVATE_KEY'},{type:'text',text:'I heard you'}]}}];
 const resolver={verify:async()=>({ok:true}),sessionOwner:()=>({ok:true,subjectId:'P',snapshotVersion:version})};
 const ports={subjectId:'P',allowedSessions:['S'],resolver,getSession:()=>undefined,readSession:async()=>({session:header,events}),...overrides};
 return {reader:createSourceWindow(ports),events,header,bump:()=>version++};
}
test('only real visible user/assistant text enters bounded history window',async()=>{
 const f=setup(),s=await f.reader.capture({sessionId:'S'});assert.equal(s.records.length,2);assert.equal(s.point.maxSequence,2);
 assert.doesNotMatch(JSON.stringify(s),/PRIVATE_SOUL|PRIVATE_REASONING|PRIVATE_KEY/);assert.equal(s.records[0].id,'S:1');
 assert.equal(visibleMessage({type:'user/message',data:{source:{kind:'agent-message'},content:[{type:'text',text:'not a user'}]}}),null);
});
test('authorization precedes host reads; rebind during query invalidates snapshot',async()=>{
 let reads=0;const f=setup({readSession:async()=>{reads++;return {session:{id:'S'},events:[]};}});
 await assert.rejects(f.reader.capture({sessionId:'FOREIGN'}),/NOT_ALLOWED/);assert.equal(reads,0);
 const g=setup({readSession:async()=>{g.bump();return {session:g.header,events:g.events};}});
 await assert.rejects(g.reader.capture({sessionId:'S'}),/BINDING_CHANGED/);
});
test('source point rejects future seq and excludes records beyond captured frontier',async()=>{
 const f=setup();await assert.rejects(f.reader.capture({sessionId:'S',throughSeq:3}),/FRONTIER/);
 const s=await f.reader.capture({sessionId:'S',throughSeq:1});assert.deepEqual(s.records.map(r=>r.seq),[1]);
});
test('budgets explicit, role order preserved, and changed source invalidates content hash',async()=>{
 const f=setup({maxItemCharacters:5,maxCharacters:10,maxRecords:2});const a=await f.reader.capture({sessionId:'S'});
 assert.equal(a.characters,10);assert.ok(a.records.every(r=>r.truncated));
 f.events[1].data.content[0].text='Prefer amber';const b=await f.reader.capture({sessionId:'S'});assert.notEqual(a.sha256,b.sha256);
});
test('wrong host session, disordered events and cancellation stop processing',async()=>{
 const f=setup({readSession:async()=>({session:{id:'WRONG'},events:[]})});await assert.rejects(f.reader.capture({sessionId:'S'}),/HOST_SHAPE/);
 const g=setup();g.events.reverse();await assert.rejects(g.reader.capture({sessionId:'S'}),/SEQUENCE/);
 const signal=AbortSignal.abort();await assert.rejects(g.reader.capture({sessionId:'S',signal}));
});
test('official assistant-stream decoder contributes visible text but never reasoning/tool blocks',async()=>{
 const f=setup({decodeAssistant:()=>[{type:'reasoning',text:'HIDDEN'},{type:'text',text:'Actual visible assistant words.'},{type:'tool-call',arguments:'KEY'}]});
 const s=await f.reader.capture({sessionId:'S'});assert.match(s.records[1].text,/Actual visible/);assert.doesNotMatch(JSON.stringify(s),/HIDDEN|KEY/);
});
