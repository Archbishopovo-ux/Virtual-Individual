import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {openContinuityRecordStore} from '../src/continuity-record-store.mjs';
import test from 'node:test';import assert from 'node:assert/strict';
import {createTurnArchive,ARCHIVE_TYPE} from '../src/turn-archive.mjs';
import {createContinuityController} from '../src/controller.mjs';
function setup(){
 const events=[{seq:0,type:'turn/start',data:{turn:1}},
  {seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'green'}]}},
  {seq:2,type:'assistant/message',data:{content:[{type:'text',text:'I understand.'}]}}];
 const agent={session:{id:'S',snapshotEvents:()=>events},phase:{turn:1}};
 let revision='empty',calls=0,proposals=0,authorized=true,workOverride;
 const memory={read:()=>({revision,projection:{ok:true,current:[]}}),propose:input=>{proposals++;return {ok:true,status:'proposed',id:'candidate-from-archive'};}};
 const reader={capture:async({throughSeq})=>({schema:'vi-continuity-source-window/1',point:{subjectId:'P',sessionId:'S',maxSequence:throughSeq??events.at(-1).seq},
  sha256:'window-hash',records:events.filter(e=>e.seq<=(throughSeq??Infinity)&&['user/message','assistant/message'].includes(e.type)).map(e=>({
   id:'S:'+e.seq,sessionId:'S',subjectId:'P',seq:e.seq,role:e.type==='user/message'?'user':'assistant',text:e.data.content[0].text,textSha256:'test-hash',truncated:false}))})};
 const work=async input=>{calls++;if(workOverride)return workOverride(input);return JSON.stringify({version:1,recall:[],proposals:[{action:'adopt',sourceId:'S:1',quote:'green',statement:'A meaningful preference.'}]});};
 const construct=()=>createTurnArchive({subjectId:'P',allowedSessions:['S'],reader,memory,work,authorize:a=>authorized&&a===agent,
  flush:async()=>{},appendRecord:(session,type,data)=>{assert.equal(session,agent.session);events.push({seq:events.length,type,data,ignorable:true});}});
 const end=(kind='completed')=>events.push({seq:events.length,type:'turn/end',data:{turn:1,reason:{kind}}});
 return {agent,events,memory,reader,work,construct,end,calls:()=>calls,proposals:()=>proposals,
  setRevision:r=>revision=r,revoke:()=>authorized=false,setWork:fn=>workOverride=fn};
}
test('last turn stages in original log without touching subject memory; new archive instance restores after completed end',async()=>{
 const f=setup(),archive=f.construct();assert.equal((await archive.finalize({agent:f.agent,turn:1})).status,'staged');
 assert.equal(f.proposals(),0);assert.equal(f.events.at(-1).type,ARCHIVE_TYPE);assert.equal(f.events.at(-1).ignorable,true);
 assert.equal((await archive.restore({agent:f.agent})).status,'absent');f.end();archive.dispose();
 const restored=await f.construct().restore({agent:f.agent});assert.equal(restored.status,'restored');assert.equal(restored.candidates[0].id,'candidate-from-archive');
 assert.equal(f.proposals(),1);assert.equal(f.memory.read().revision,'empty');assert.equal(f.calls(),1);
});
test('repeat stopping does not repeat work; absent user and foreign Agent cannot stage',async()=>{
 const f=setup(),archive=f.construct();await archive.finalize({agent:f.agent,turn:1});
 assert.equal((await archive.finalize({agent:f.agent,turn:1})).status,'already-staged');assert.equal(f.calls(),1);
 await assert.rejects(archive.finalize({agent:{...f.agent},turn:1}),/UNAUTHORIZED/);
 const g=setup();g.events[1].data.source.kind='agent';assert.equal((await g.construct().finalize({agent:g.agent,turn:1})).status,'no-user-turn');assert.equal(g.calls(),0);
});
test('aborted turn, stale ledger and partial stopping continuation do not become completed archives',async()=>{
 for(const kind of ['aborted','error','max-tokens']){
  const f=setup(),a=f.construct();await a.finalize({agent:f.agent,turn:1});f.end(kind);assert.equal((await a.restore({agent:f.agent})).status,'absent');
 }
 const f=setup(),a=f.construct();await a.finalize({agent:f.agent,turn:1});f.end();f.setRevision('changed');assert.equal((await a.restore({agent:f.agent})).status,'absent');
 const g=setup(),b=g.construct();await b.finalize({agent:g.agent,turn:1});g.events.push({seq:g.events.length,type:'assistant/message',data:{content:[{type:'text',text:'more after hook'}]}});g.end();
 assert.equal((await b.restore({agent:g.agent})).status,'incomplete');assert.equal(g.proposals(),0);
});
test('changed source and forged quote invalidate reconstruction without throwing away settlements',async()=>{
 for(const attack of ['source','quote']){
  const f=setup(),a=f.construct();await a.finalize({agent:f.agent,turn:1});f.end();
  if(attack==='source')f.events[1].data.content[0].text='changed';else f.events[3].data.reply.proposals[0].quote='invented';
  const restored=await a.restore({agent:f.agent});
  assert.equal(restored.status,'invalid');assert.match(restored.reason,attack==='source'?/SOURCE_CHANGED/:/QUOTE_NOT_IN_SOURCE/);
  assert.deepEqual(restored.candidates,[]);assert.equal(f.proposals(),0);
 }
});
test('revoked/disposed/changed-revision results and shared work budget never append',async()=>{
 for(const change of ['revoke','dispose','revision']){
  const f=setup(),a=f.construct();f.setWork(()=>{if(change==='revoke')f.revoke();else if(change==='dispose')a.dispose();else f.setRevision('changed');return JSON.stringify({version:1,recall:[],proposals:[]});});
  await assert.rejects(a.finalize({agent:f.agent,turn:1}),/UNAUTHORIZED|STALE_RESULT/);assert.equal(f.events.length,3);
 }
 const f=setup();await assert.rejects(f.construct().finalize({agent:f.agent,turn:1,allowWork:()=>{throw Error('BUDGET');}}),/BUDGET/);assert.equal(f.calls(),0);
});
test('corrupt derived archive does not block fresh cognition and finalization shares per-turn budget',async()=>{
 const f=setup(),logs=[],archive={restore:async()=>{throw Error('ARCHIVE_SOURCE_CHANGED');},finalize:async({allowWork})=>{allowWork();return {status:'staged'};},dispose(){}};
 f.setWork(()=>JSON.stringify({version:1,recall:[],proposals:[]}));
 const c=createContinuityController({subjectId:'P',allowedSessions:['S'],reader:f.reader,memory:f.memory,work:f.work,archive,onMetadata:e=>logs.push(e),maxWorkerJobsPerTurn:1});
 c.claim({agent:f.agent,turn:1,message:{source:{kind:'user'},content:[{type:'text',text:'hello'}]}});
 assert.equal((await c.prepare({agent:f.agent,turn:1})).status,'ready');assert.equal(f.calls(),1);
 assert.equal((await c.finalize({agent:f.agent,turn:1})).reason,'CONTINUITY_WORKER_TURN_BUDGET');
 assert.ok(logs.some(e=>e.event==='CONTINUITY_ARCHIVE_REBUILD'));assert.equal(f.proposals(),0);
});

test('budgeted whole-turn sources stage and restore against the same original frontier without extra work',async()=>{
 const f=setup();f.events.splice(1,2,...Array.from({length:100},(_,i)=>({seq:i+1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'x'.repeat(500)}]}})));
 f.setWork(request=>{
  assert.ok(request.window.records.length<100);const source=request.window.records.at(-1);
  return JSON.stringify({version:1,recall:[],proposals:[{action:'adopt',sourceId:source.id,quote:'xxx',statement:'A sourced candidate.'}]});
 });
 const a=f.construct();assert.equal((await a.finalize({agent:f.agent,turn:1})).status,'staged');f.end();
 assert.equal((await a.restore({agent:f.agent})).status,'restored');assert.equal(f.calls(),1);assert.equal(f.proposals(),1);
});

test('RC2 private storage restores an archive after restart without writing a Host event',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vi-archive-local-'));
 const f=setup();f.agent.session.header={id:'S'};
 let store=openContinuityRecordStore({sidecarDir:dir,subjectId:'P'});
 const open=()=>createTurnArchive({subjectId:'P',allowedSessions:['S'],reader:f.reader,memory:f.memory,work:f.work,
  authorize:a=>a===f.agent,flush:async()=>{},appendRecord:store.append,readRecords:store.read});
 try{
  const first=open();
  assert.equal((await first.finalize({agent:f.agent,turn:1})).status,'staged');
  assert.equal(f.events.length,3);
  assert.equal((await first.restore({agent:f.agent})).status,'absent');
  f.end();first.dispose();store.close();
  store=openContinuityRecordStore({sidecarDir:dir,subjectId:'P'});
  const next=open(),result=await next.restore({agent:f.agent});
  assert.equal(result.status,'restored');assert.equal(result.candidates[0].id,'candidate-from-archive');
  const cand=result.candidates[0];
  assert.equal((await next.settle({agent:f.agent,turn:2,decisions:[{candidateId:cand.id,source:cand.source,statement:cand.statement,verdict:'discard'}]})).status,'settled');
  assert.equal(f.events.length,4);
  assert.deepEqual((await next.restore({agent:f.agent})).candidates,[]);
  f.events[1].data.content[0].text='changed';
  assert.equal((await next.restore({agent:f.agent})).status,'invalid');
 }finally{store.close();}
});
