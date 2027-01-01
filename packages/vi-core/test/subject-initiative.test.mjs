import {test} from 'node:test';import assert from 'node:assert/strict';
import {validateInitiativePolicy,observationFromEvents} from '../src/initiative/fresh-initiative.mjs';
const now=9000,p={enabled:true,idleMs:1000,quiet:false,focus:false};
const ev=[{seq:2,type:'turn/start',data:{turn:1}},{seq:3,type:'user/message',time:7000,data:{source:{kind:'user'}}},{seq:4,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}];
test('disabled or malformed policy',()=>{assert.equal(validateInitiativePolicy(null),null);assert.equal(validateInitiativePolicy({enabled:false}),null);assert.throws(()=>validateInitiativePolicy({enabled:true}));});
test('actual completed human baseline only',()=>{assert.equal(observationFromEvents(ev,now,p).baseline,'human-3');assert.equal(observationFromEvents(ev,now+50000,p).baseline,'human-3');assert.equal(observationFromEvents(ev.slice(0,2),now,p),null);assert.equal(observationFromEvents([{...ev[1],data:{source:{kind:'vi-initiative'}}}],now,p),null);});
test('quiet focus cooldown and future',()=>{for(const q of [{...p,focus:true},{...p,quiet:true},{...p,idleMs:5000},null])assert.equal(observationFromEvents(ev,now,q),null);assert.equal(observationFromEvents(ev,6000,p),null);});
