import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createFileSnapshotAdapter} from '../src/file-snapshot-adapter.mjs';
import {createSnapshotOrchestrator,DOMAIN_KINDS} from '../src/restore-orchestrator.mjs';

const hash = value=>createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vi-real-snapshot-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const data=path.join(root,'data'); fs.mkdirSync(data);
  const evidence=path.join(root,'evidence'), owned={}, events=[];
  for(const kind of DOMAIN_KINDS)fs.writeFileSync(path.join(data,kind+'.json'),JSON.stringify({value:'baseline'}));
  const adapters=DOMAIN_KINDS.map(kind=>createFileSnapshotAdapter({name:kind,kind,root:data,
    files:[kind+'.json'],snapshotRoot:evidence,runId:'test-run',
    quiesce:()=>({ok:true}),ownedChanges:()=>({runId:'test-run',files:owned}),
    verifyBinding:({code,identityBinding})=>code==='synthetic-code'&&identityBinding==='test-identity',
  }));
  const orchestrator=createSnapshotOrchestrator({runId:'test-run',subjectId:'TEST-SUBJECT',adapters,
    requireSafeRestore:true,onRestoreEvent:event=>events.push(event)});
  const write=(kind,value,own=true)=>{
    const bytes=JSON.stringify({value});fs.writeFileSync(path.join(data,kind+'.json'),bytes);
    if(own)owned[kind+'.json']=hash(bytes);
  };
  const value=kind=>JSON.parse(fs.readFileSync(path.join(data,kind+'.json'),'utf8')).value;
  return {root,data,evidence,owned,events,adapters,orchestrator,write,value};
}
const capture=f=>f.orchestrator.capture({code:'synthetic-code',identityBinding:'test-identity'});

test('ten real-byte domains capture, restore owned deltas, and preserve evidence',async t=>{
  const f=fixture(t),manifest=await capture(f);
  assert.equal(manifest.domains.length,10);
  for(const kind of DOMAIN_KINDS)f.write(kind,'test-only');
  const result=await f.orchestrator.restore(manifest,{runId:'test-run'});
  assert.equal(result.ok,true,JSON.stringify(result));
  for(const kind of DOMAIN_KINDS)assert.equal(f.value(kind),'baseline');
  assert.equal(f.events[0].phase,'prepared');
  const preimage=f.events[0].recovery.find(x=>x.name==='memory-ledger').changes[0].preimage;
  assert.equal(JSON.parse(fs.readFileSync(preimage,'utf8')).value,'test-only');
  assert.equal(f.events.at(-1).phase,'complete');
});

test('a late domain natural write conflicts before any earlier owned domain is restored',async t=>{
  const f=fixture(t),manifest=await capture(f);
  f.write('subject-state','test-only'); f.write('pending-queue','natural',false);
  const result=await f.orchestrator.restore(manifest,{runId:'test-run'});
  assert.equal(result.reason,'NATURAL_WRITE_CONFLICT');
  assert.equal(f.value('subject-state'),'test-only');assert.equal(f.value('pending-queue'),'natural');
  assert.equal(f.events.length,0);
});

test('partial commit failure compensates earlier domains from preimages',async t=>{
  const f=fixture(t),last=f.adapters.at(-1),original=last.prepareRestore;
  last.prepareRestore=async args=>{
    const plan=await original(args);
    return {...plan,commit:()=>({ok:false,reason:'SYNTHETIC_DISK_FAILURE'})};
  };
  const manifest=await capture(f);f.write('subject-state','test-only');
  const result=await f.orchestrator.restore(manifest,{runId:'test-run'});
  assert.equal(result.ok,false);assert.equal(result.rolledBack,true);
  assert.equal(f.value('subject-state'),'test-only');
  assert.equal(f.events.at(-1).phase,'failed');
});

test('tampered subject/manifest, incomplete domains and unproven writes never restore',async t=>{
  const f=fixture(t),manifest=await capture(f);
  assert.equal((await f.orchestrator.restore({...manifest,subjectId:'FOREIGN'},{runId:'test-run'})).reason,'MANIFEST_SUBJECT');
  assert.equal((await f.orchestrator.restore({...manifest,code:'other'},{runId:'test-run'})).reason,'MANIFEST_INTEGRITY');
  assert.equal((await f.orchestrator.restore({...manifest,domains:manifest.domains.slice(1)},{runId:'test-run'})).reason,'MANIFEST_DOMAIN_COVERAGE');
  f.write('world','unproven',false);
  assert.equal((await f.orchestrator.restore(manifest,{runId:'test-run'})).reason,'NATURAL_WRITE_CONFLICT');
  assert.equal(f.value('world'),'unproven');
});

test('snapshot byte corruption is rejected; broad natural-write merge is unsupported',async t=>{
  const f=fixture(t),manifest=await capture(f);
  assert.equal((await f.orchestrator.restore(manifest,{runId:'test-run',allowNaturalWrites:true})).reason,'NATURAL_MERGE_UNSUPPORTED');
  fs.appendFileSync(manifest.domains[0].snapshot.items[0].ref,'bad');
  assert.equal((await f.orchestrator.restore(manifest,{runId:'test-run'})).reason,'FILE_SNAPSHOT_HASH');
});

test('closed inventory rejects traversal and never follows a directory junction',t=>{
  const f=fixture(t), options={name:'test',kind:'world',root:f.data,snapshotRoot:f.evidence,runId:'r',
    quiesce:()=>({ok:true}),ownedChanges:()=>({runId:'r',files:{}}),verifyBinding:()=>true};
  assert.throws(()=>createFileSnapshotAdapter({...options,files:['../outside']}),/FILE_SNAPSHOT_PATH/);
  fs.symlinkSync(f.evidence,path.join(f.data,'escape'),process.platform==='win32'?'junction':'dir');
  fs.mkdirSync(f.evidence,{recursive:true});
  assert.throws(()=>createFileSnapshotAdapter({...options,files:['escape/state']}),/FILE_SNAPSHOT_LINK/);
});

test('cold adapter restores proven new files from an empty baseline and keeps their bytes for rollback',async t=>{
  const f=fixture(t),empty=path.join(f.root,'empty');fs.mkdirSync(empty);
  const common={name:'attachments',kind:'attachments',root:empty,snapshotRoot:f.evidence,runId:'new-files',
    quiesce:()=>({ok:true}),verifyBinding:()=>true,enumerate:()=>fs.readdirSync(empty),
    ownedChanges:()=>({runId:'new-files',files:{'new.txt':hash('test upload')}})};
  const before=createFileSnapshotAdapter(common),snapshot=before.snapshot();
  fs.writeFileSync(path.join(empty,'new.txt'),'test upload');
  const cold=createFileSnapshotAdapter({...common,baselineFiles:[]});
  const plan=await cold.prepareRestore({runId:'new-files',domain:{snapshot,before:{}},allowNaturalWrites:false});
  assert.equal(plan.ok,true);assert.equal(plan.commit().ok,true);
  assert.equal(fs.existsSync(path.join(empty,'new.txt')),false);assert.equal(plan.verify().ok,true);
  assert.equal(plan.rollback().ok,true);assert.equal(fs.readFileSync(path.join(empty,'new.txt'),'utf8'),'test upload');
});
