import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deriveSubjectTemporal,renderSubjectTemporal,subjectTimeZone} from '../src/subject-temporal.mjs';
const H='a'.repeat(64),sid='synthetic-owner',time=Date.parse('2026-12-31T01:10:00Z'),p=Date.parse('2026-12-30T15:50:00Z');
const receipt={schema:'vi-core-turn-receipt/1',source:'rc2-session-event:turn/end:completed',sessionKey:createHash('sha256').update(sid).digest('hex').slice(0,24),turn:4,principalDigest:H,projectionSha256:H,eventSeq:99,eventTime:p};
const args={now:time,timeZone:'Asia/Shanghai',sessionId:sid,turn:5,principalDigest:H,previousReceipt:JSON.stringify(receipt)};
test('cross local midnight despite less than 18h elapsed',()=>{const v=deriveSubjectTemporal(args);assert.equal(v.status,'known');assert.equal(v.gap,'cross_day');assert.equal(v.priorDay,'2026-12-30');assert.equal(v.day,'2026-12-31');assert.match(renderSubjectTemporal(v),/cross_day/);});
test('different time zone uses calendar day not machine zone',()=>{const v=deriveSubjectTemporal({...args,timeZone:'America/Los_Angeles'});assert.equal(v.gap,'same_day');assert.equal(v.day,'2026-12-30');});
test('owner-only prior completed receipt: foreign/revoked/current/future/malformed refused',()=>{
 for(const x of [{sessionKey:'other'},{principalDigest:'b'.repeat(64)},{turn:5},{eventTime:time+1},{source:'assistant/message'},{eventTime:null},{eventSeq:-1},{projectionSha256:'invalid'}]) {const v=deriveSubjectTemporal({...args,previousReceipt:JSON.stringify({...receipt,...x})});assert.equal(v.status,'unavailable');assert.equal(renderSubjectTemporal(v),'');}
});
test('missing history never fabricates gap, bad or absent timezone refused',()=>{const m=deriveSubjectTemporal({...args,previousReceipt:null});assert.equal(m.status,'unknown-baseline');assert.match(renderSubjectTemporal(m),/not established/);assert.equal(deriveSubjectTemporal({...args,timeZone:null}).status,'disabled');assert.throws(()=>subjectTimeZone('Fake/Zone'),/VI_SUBJECT_TIME_ZONE/);assert.equal(deriveSubjectTemporal({...args,now:0}).status,'unavailable');});
