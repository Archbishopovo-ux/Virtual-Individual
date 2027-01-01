import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openContinuityRecordStore} from '../src/continuity-record-store.mjs';
import {createSessionEnrollment,ENROLLMENT_TYPE} from '../src/session-enrollment.mjs';
import {ARCHIVE_TYPE,SETTLEMENT_TYPE} from '../src/turn-archive.mjs';

const makeDir=()=>fs.mkdtempSync(path.join(os.tmpdir(),'vi-owned-record-'));
const turn={seq:2,type:'turn/start',time:10,data:{turn:1}};
const user={seq:3,type:'user/message',time:11,data:{role:'user',id:'fixture-user'}};
const done={seq:4,type:'turn/end',time:12,data:{turn:1,reason:{kind:'completed'}}};
const legacy={seq:1,type:SETTLEMENT_TYPE,ignorable:true,data:{schema:1,subjectId:'v',sessionId:'s',turn:0,decisions:[]}};
const ownership=(dir,subjectId='v')=>openContinuityRecordStore({sidecarDir:dir,subjectId});
test('private journal cold reopen keeps archive order and old native records without mutating the Host log',()=>{
  const dir=makeDir();const session={id:'s',header:{id:'s'}};
  const original=[legacy,turn,user];const payload={schema:1,subjectId:'v',sessionId:'s',turn:1,sourceMaxSequence:3,reply:{proposals:[]}};
  let db=ownership(dir);
  try{
    db.append(session,ARCHIVE_TYPE,payload,original);
    db.append(session,ARCHIVE_TYPE,payload,original);
    assert.deepEqual(original,[legacy,turn,user]);
    db.close(); db=ownership(dir);
    const records=db.read('s',[...original,done]);
    assert.deepEqual(records.map(x=>x.seq),[1,2,3,3.5,4]);
    assert.deepEqual(records[3].data,payload);
    assert.equal(db.read('s',[legacy,turn,{...user,time:99},done]).some(x=>x.type===ARCHIVE_TYPE),false);
    assert.equal(db.read('other',[...original,done]).some(x=>x.type===ARCHIVE_TYPE),false);
    assert.throws(()=>db.append(session,'user/message',payload,original),/JOURNAL_RECORD/);
    assert.throws(()=>db.append(session,ARCHIVE_TYPE,{...payload,sourceMaxSequence:4},original),/JOURNAL_ANCHOR/);
    assert.throws(()=>db.append(session,ARCHIVE_TYPE,{...payload,subjectId:'foreign'},original),/JOURNAL_RECORD/);
    assert.throws(()=>db.append(session,ARCHIVE_TYPE,{...payload,sessionId:'foreign'},original),/JOURNAL_RECORD/);
    const other=ownership(dir,'another');
    try{assert.equal(other.read('s',[...original,done]).some(x=>x.type===ARCHIVE_TYPE),false);}finally{other.close();}
  }finally{db.close();}
});

test('first true root registers, a later root finds it after storage restart, and a child does not',async()=>{
  const dir=makeDir(),cwd=path.resolve('trusted-sirius'),rootPreset='sirius-active';
  const policy={qualifiedBy:'owner-policy',policyId:'v1',subjectId:'v',rootPreset,trustedCwd:cwd,seedSessions:[]};
  const live=new Map(),snapshot=new Map();
  function create(id,extra={}){
    const h={id,cwd,isSeeded:false,agentPreset:rootPreset,...extra};
    const records=[{seq:0,type:'agent-preset/selected',data:{agentPreset:rootPreset}},{...turn},{...user},{...done}];
    const session={id,header:h,inheritedEventCount:0,snapshotEvents:()=>records};
    const agent={session};live.set(id,agent);snapshot.set(id,{session:h,events:records,inheritedEventCount:0});return agent;
  }
  const ports={getAgent:id=>live.get(id),getSession:id=>live.get(id)?.session,presetOf:s=>s.header.agentPreset,
    readSession:async id=>snapshot.get(id),listSessions:async()=>[...snapshot.values()].map(s=>({header:s.session})),
    flush:async()=>{},readEvent:async()=>null};
  const nativeAppend=(session,type,data)=>{const records=session.snapshotEvents();records.push({seq:records.at(-1).seq+1,type,ignorable:true,data});};
  const engine=()=>createSessionEnrollment({policy,ports,appendRecord:nativeAppend});
  let db=ownership(dir),e=engine(db);
  try {
    const first=create('first');await e.enroll({agent:first});
    assert.equal(first.session.snapshotEvents().filter(x=>x.type===ENROLLMENT_TYPE).length,1);
    assert.throws(()=>db.append(first.session,ENROLLMENT_TYPE,first.session.snapshotEvents().at(-1).data,first.session.snapshotEvents()),/JOURNAL_ENROLLMENT_NATIVE_REQUIRED/);
    const otherDir=makeDir();const other=ownership(otherDir,'other');
    try {
      const foreign=createSessionEnrollment({policy:{...policy,subjectId:'other',policyId:'v2'},ports,appendRecord:nativeAppend});
      await assert.rejects(foreign.enroll({agent:first}),/ENROLLMENT_CONFLICT/);foreign.dispose();
      assert.equal(other.read('first',first.session.snapshotEvents()).filter(x=>x.type===ENROLLMENT_TYPE&&x.data.subjectId==='other').length,0);
    } finally{other.close();fs.rmSync(otherDir,{recursive:true,force:true});}
    e.dispose();live.delete('first');db.close();
    db=ownership(dir);e=engine(db);
    const next=create('second');await e.enroll({agent:next});
    assert.deepEqual(await e.histories({agent:next}),['first']);
    assert.equal((await e.resolver(['first','second']).verify('first')).ok,true);
    const child=create('child',{parentSession:'first',origin:'subagent'});
    await assert.rejects(e.enroll({agent:child}),/UNAUTHORIZED/);
    assert.equal(db.read('child',child.session.snapshotEvents()).filter(x=>x.type===ENROLLMENT_TYPE).length,0);
  } finally {e.dispose();db.close();}
});

test('new operational journal is owner-only on POSIX and refuses a symlink file', {skip:process.platform==='win32'},t=>{
  const dir=makeDir(),file=path.join(dir,'sirius-continuity-records-v1.sqlite');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const db=ownership(dir);db.close();
  assert.equal(fs.statSync(file).mode&0o077,0);
  fs.chmodSync(file,0o644);
  assert.throws(()=>ownership(dir),/CONTINUITY_JOURNAL_PERMISSIONS/);
  assert.equal(fs.statSync(file).mode&0o777,0o644);
  fs.chmodSync(file,0o600);
  fs.renameSync(file,path.join(dir,'fixture-original.sqlite'));
  fs.symlinkSync('fixture-original.sqlite',file);
  assert.throws(()=>ownership(dir),/CONTINUITY_JOURNAL_PATH/);
});
