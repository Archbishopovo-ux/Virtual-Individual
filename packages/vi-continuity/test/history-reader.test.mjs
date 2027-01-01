import test from 'node:test';import assert from 'node:assert/strict';
import {createHistoryReader} from '../src/history-reader.mjs';
import {validateWorkerReply} from '../src/worker-protocol.mjs';
test('only declared histories compose with current session under one total budget, preserving source identities',async()=>{
 const calls=[],checks=[];const base={assertCurrent:w=>checks.push(w.point.sessionId),capture:async({sessionId:s,throughSeq})=>{
  calls.push(s);if(s==='revoked')throw Error('DENIED');return {schema:'vi-continuity-source-window/1',point:{sessionId:s,maxSequence:throughSeq??3},records:[{id:s+':1',sessionId:s,seq:1,text:s==='N'?'now':'old'}],omitted:0};}};
 const r=createHistoryReader({reader:base,historySessions:['O','revoked'],maxCharacters:6,maxRecords:2});
 const w=await r.capture({sessionId:'N'});assert.deepEqual(calls,['N','O','revoked']);assert.equal(w.records.length,2);assert.equal(w.characters,6);assert.deepEqual(w.omittedSessions,['revoked']);
 r.assertCurrent(w);assert.deepEqual(checks,['N','O']);assert.deepEqual(new Set(w.records.map(x=>x.sessionId)),new Set(['N','O']));
 calls.length=0;await r.capture({sessionId:'N',throughSeq:1});assert.deepEqual(calls,['N']);
});
test('history bounds and cancellation remain explicit',async()=>{
 assert.throws(()=>createHistoryReader({reader:{capture(){}},historySessions:['1','2','3','4','5']}),/CONFIG/);
 const c=new AbortController(),r=createHistoryReader({reader:{capture:async({sessionId:s})=>{if(s==='O'){c.abort();throw Error('cancelled');}return {point:{},records:[],omitted:0};}},historySessions:['O']});
 await assert.rejects(r.capture({sessionId:'N',signal:c.signal}),/cancelled/);
});

test('same-history-turn sources cannot borrow current-session seq numbers to become a tendency',async()=>{
 const records=s=>[1,2].map(seq=>({id:s+':'+seq,sessionId:s,seq,role:'user',text:'green',textSha256:'synthetic'}));
 const capture=async({sessionId})=>({schema:'vi-continuity-source-window/1',point:{sessionId,maxSequence:2},records:records(sessionId),omitted:0,
  turnOfSeq:sessionId==='N'?{1:10,2:11}:{1:1,2:1}});
 const r=createHistoryReader({reader:{capture},historySessions:['H']}),window=await r.capture({sessionId:'N'});
 const input={version:1,recall:[],proposals:[{action:'adopt',sourceId:'H:1',quote:'green',statement:'A stable preference',basis:'tendency',support:[{sourceId:'H:2',quote:'green'}]}]};
 assert.throws(()=>validateWorkerReply(JSON.stringify(input),{window,memory:{revision:'empty',projection:{current:[]}}}),/WORKER_TENDENCY_SUPPORT/);
 input.proposals[0].support=[{sourceId:'N:1',quote:'green'}];
 assert.equal(validateWorkerReply(JSON.stringify(input),{window,memory:{revision:'empty',projection:{current:[]}}}).proposals[0].basis,'tendency');
});
