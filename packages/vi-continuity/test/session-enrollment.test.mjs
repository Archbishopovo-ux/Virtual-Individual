import test from 'node:test';import assert from 'node:assert/strict';
import {createSessionEnrollment,ENROLLMENT_TYPE} from '../src/session-enrollment.mjs';
import path from 'node:path';import {createHash} from 'node:crypto';
function setup(options={}){
 const sessions=new Map(),agents=new Map(),presets=new Map(),snapshots=new Map(),reads=[];let lists=0;
 const trustedCwd=process.platform==='win32'?'H:/test':path.resolve('/synthetic-owner/test');
 const policy={qualifiedBy:'owner-policy',policyId:'synthetic-1',subjectId:'P',rootPreset:'main',trustedCwd,seedSessions:['OLD']};
 const make=(id,extra={})=>{
  const header={id,cwd:trustedCwd,isSeeded:false,agentPreset:'main',...extra},events=[{seq:0,type:'agent-preset/selected',data:{agentPreset:header.agentPreset}}];
  const session={id,header,inheritedEventCount:0,snapshotEvents:()=>events},agent={session};
  sessions.set(id,session);agents.set(id,agent);presets.set(id,header.agentPreset);snapshots.set(id,{session:header,events,inheritedEventCount:0});return agent;
 };
 const old=make('OLD'),agent=make('NEW');
 const ports={getSession:s=>sessions.get(s),getAgent:s=>agents.get(s),presetOf:s=>presets.get(s.id),
  readSession:async s=>{reads.push(s);if(!snapshots.has(s))throw Error('MISSING');return snapshots.get(s);},readEvent:async()=>{},flush:async()=>{},
  listSessions:async filters=>{lists++;assert.deepEqual(filters,[{kind:'cwd',values:[trustedCwd]},{kind:'parent',values:[null]}]);return [...snapshots.values()].map(s=>({header:s.session}));}};
 const enroll=createSessionEnrollment({policy,ports,appendRecord:(s,type,data)=>{const e=s.snapshotEvents();e.push({seq:e.length,type,data,ignorable:true});},...options});
 return {enroll,agent,old,make,sessions,agents,presets,snapshots,reads,policy,ports,lists:()=>lists};
}
test('explicit owner policy enrolls exact live root once in its own host log; no subject memory write',async()=>{
 const f=setup();await f.enroll.enroll({agent:f.agent});await f.enroll.enroll({agent:f.agent});
 const records=f.agent.session.snapshotEvents().filter(e=>e.type===ENROLLMENT_TYPE);assert.equal(records.length,1);assert.equal(records[0].data.subjectId,'P');assert.equal(records[0].ignorable,true);
 const resolver=f.enroll.resolver(['NEW']);assert.equal((await resolver.verify('NEW')).ok,true);assert.equal(resolver.sessionOwner('NEW').subjectId,'P');
});

test('Windows cwd aliases retain the original policy hash and never admit siblings or descendants',{skip:process.platform!=='win32'},async()=>{
  const f=setup(),original=JSON.stringify(f.policy),expected=createHash('sha256').update(original).digest('hex');
  f.agent.session.header.cwd=path.resolve(f.policy.trustedCwd).toLowerCase();
  assert.equal(f.enroll.eligible(f.agent),true);await f.enroll.enroll({agent:f.agent});
  const grant=f.agent.session.snapshotEvents().find(e=>e.type===ENROLLMENT_TYPE);
  assert.equal(grant.data.policyHash,expected);assert.equal(JSON.stringify(f.policy),original);
  for(const cwd of ['H:/test-other','H:/test/child','H:/test/../elsewhere','../test']){
    const agent=f.make('FOREIGN-'+cwd,{cwd});assert.equal(f.enroll.eligible(agent),false);
  }
});
test('preset alone, child, seeded/fork, foreign cwd, wrong header and stale Agent never enroll',async()=>{
 for(const extra of [{parentSession:'OLD'},{origin:'subagent'},{delegationDepth:1},{isSeeded:true},{cwd:'H:/elsewhere'},{agentPreset:'other'},{id:'wrong-header'}]){
  const f=setup(),a=f.make('BAD',extra);await assert.rejects(f.enroll.enroll({agent:a}),/UNAUTHORIZED/);
 }
 const f=setup();await assert.rejects(f.enroll.enroll({agent:{...f.agent}}),/UNAUTHORIZED/);assert.equal(f.reads.length,0);
 assert.throws(()=>createSessionEnrollment({policy:{...f.policy,qualifiedBy:'preset-only'},ports:f.ports,appendRecord(){}}),/CONFIG/);
});
test('conflicting subject is refused and counterfeit policy records do not establish history qualification',async()=>{
 const f=setup();f.agent.session.snapshotEvents().push({seq:1,type:ENROLLMENT_TYPE,ignorable:true,data:{subjectId:'OTHER'}});
 await assert.rejects(f.enroll.enroll({agent:f.agent}),/CONFLICT/);
 const g=setup(),fake=g.make('FAKE');fake.session.snapshotEvents().push({seq:1,type:ENROLLMENT_TYPE,ignorable:true,data:{version:1,sessionId:'FAKE',subjectId:'P',policyHash:'forged'}});
 await g.enroll.enroll({agent:g.agent});assert.deepEqual(await g.enroll.histories({agent:g.agent}),['OLD']);
 const r=g.enroll.resolver(['FAKE']);assert.equal((await r.verify('FAKE')).ok,false);
});
test('discovery is bounded and filters metadata before reading content; cold enrolled sessions retain qualification',async()=>{
 const f=setup();f.make('CHILD',{parentSession:'OLD'});f.make('FOREIGN',{cwd:path.resolve(f.policy.trustedCwd,'../other')});
 const prior=f.make('PREVIOUS');await f.enroll.enroll({agent:prior});f.agents.delete('PREVIOUS');f.sessions.delete('PREVIOUS');await f.enroll.enroll({agent:f.agent});
 assert.deepEqual(await f.enroll.histories({agent:f.agent}),['OLD','PREVIOUS']);assert.ok(!f.reads.includes('CHILD'));assert.ok(!f.reads.includes('FOREIGN'));
 const r=f.enroll.resolver(['PREVIOUS']);assert.equal((await r.verify('PREVIOUS')).ok,true);assert.equal(r.sessionOwner('PREVIOUS').ok,true);
});
test('preset revocation invalidates source snapshots; disposal never resurrects qualification',async()=>{
 const f=setup();await f.enroll.enroll({agent:f.agent});const r=f.enroll.resolver(['NEW']);await r.verify('NEW');const version=r.sessionOwner('NEW').snapshotVersion;
 f.presets.set('NEW','other');assert.equal(r.sessionOwner('NEW').ok,false);assert.equal((await r.verify('NEW')).ok,false);
 f.presets.set('NEW','main');await r.verify('NEW');assert.ok(r.sessionOwner('NEW').snapshotVersion>version);
 f.enroll.dispose();assert.equal(r.sessionOwner('NEW').ok,false);await assert.rejects(f.enroll.enroll({agent:f.agent}),/UNAUTHORIZED/);
});


test('switched-from-standard enrolled history qualifies through actual selected preset and latest completed timestamp',async()=>{
 const f=setup(),a=f.make('A',{agentPreset:'standard'});
 f.presets.set('A','main');a.session.snapshotEvents().push({seq:1,type:'agent-preset/selected',data:{agentPreset:'main'}});
 await f.enroll.enroll({agent:a});
 a.session.snapshotEvents().push({seq:3,type:'turn/start',time:100,data:{turn:1}},{seq:4,type:'turn/end',time:200,data:{turn:1,reason:{kind:'completed'}}});
 await f.enroll.enroll({agent:f.agent});assert.deepEqual(await f.enroll.histories({agent:f.agent}),['A','OLD']);
 f.presets.set('A','other');assert.deepEqual(await f.enroll.histories({agent:f.agent}),['OLD']);
});
test('unregistered ordinary standard histories cannot inherit authorization by discovering their metadata',async()=>{
 const f=setup();f.make('UNREGISTERED',{agentPreset:'standard'});await f.enroll.enroll({agent:f.agent});
 assert.deepEqual(await f.enroll.histories({agent:f.agent}),['OLD']);
});
test('failed latest turn cannot outrank an actually completed recent exchange or consume history slots',async()=>{
 const f=setup(),a=f.make('A'),b=f.make('B');await f.enroll.enroll({agent:a});await f.enroll.enroll({agent:b});
 a.session.snapshotEvents().push({seq:2,type:'turn/start',time:10,data:{turn:1}},{seq:3,type:'turn/end',time:20,data:{turn:1,reason:{kind:'completed'}}});
 b.session.snapshotEvents().push({seq:2,type:'turn/start',time:30,data:{turn:1}},{seq:3,type:'turn/end',time:99,data:{turn:1,reason:{kind:'error'}}});
 await f.enroll.enroll({agent:f.agent});assert.equal((await f.enroll.histories({agent:f.agent}))[0],'A');
});


test('legacy journal-only receipts cannot qualify history or substitute for a native owner claim',async()=>{
 const f=setup({appendRecord(){ /* simulated write to private journal, not native history */ }});
 const genuine=setup();
 await genuine.enroll.enroll({agent:genuine.agent});
 const receipt=genuine.agent.session.snapshotEvents().find(e=>e.type===ENROLLMENT_TYPE);
 const e=createSessionEnrollment({policy:f.policy,ports:f.ports,appendRecord(){},readRecords:(_sid,events)=>[...events,receipt]});
 await assert.rejects(e.enroll({agent:f.agent}),/ENROLLMENT_NATIVE_RECORD_REQUIRED/);
 assert.equal((await e.resolver(['NEW']).verify('NEW')).ok,false);
});

test('an explicit seed cannot override a foreign native subject claim',async()=>{
 const f=setup();
 f.old.session.snapshotEvents().push({seq:1,type:ENROLLMENT_TYPE,ignorable:true,data:{subjectId:'OTHER'}});
 await f.enroll.enroll({agent:f.agent});
 assert.deepEqual(await f.enroll.histories({agent:f.agent}),[]);
 assert.equal((await f.enroll.resolver(['OLD']).verify('OLD')).ok,false);
});


test('native claim publication without a confirmed Host flush does not attach',async()=>{
 const f=setup();f.ports.flush=async()=>false;
 await assert.rejects(f.enroll.enroll({agent:f.agent}),/ENROLLMENT_FLUSH_FAILED/);
});


test('a mismatched runtime SessionStore identity fails closed and never falls back to journal ownership',async()=>{
 const f=setup({appendRecord(){throw TypeError('Receiver must be an instance of class Session');}});
 await assert.rejects(f.enroll.enroll({agent:f.agent}),/ENROLLMENT_NATIVE_PORT_FAILED/);
 assert.equal(f.agent.session.snapshotEvents().filter(e=>e.type===ENROLLMENT_TYPE).length,0);
});

test('explicit old-session seeds get the bounded read budget before unrelated newest metadata without overriding ownership',async()=>{
 const f=setup();const seeds=['OLD',...Array.from({length:7},(_,i)=>'SEED-'+i)];
 for(const id of seeds.slice(1))f.make(id);
 for(let i=0;i<12;i++)f.make('UNREGISTERED-'+i);
 f.snapshots.get('SEED-6').events.push({seq:1,type:ENROLLMENT_TYPE,ignorable:true,data:{subjectId:'OTHER'}});
 const ports={...f.ports,listSessions:async()=>[...f.snapshots.values()].reverse().map(s=>({header:s.session}))};
 const e=createSessionEnrollment({policy:{...f.policy,seedSessions:seeds},ports,maxCandidates:8,maxHistorySessions:2,appendRecord:(s,type,data)=>{const rows=s.snapshotEvents();rows.push({seq:rows.length,type,data,ignorable:true});}});
 await e.enroll({agent:f.agent});const history=await e.histories({agent:f.agent});
 assert.equal(f.reads.length,8);assert.deepEqual(f.reads,seeds);assert.ok(!history.includes('SEED-6'));assert.equal((await e.resolver(['SEED-6']).verify('SEED-6')).ok,false);
});
