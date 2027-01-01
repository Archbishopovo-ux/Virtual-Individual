import test from 'node:test'
import assert from 'node:assert/strict'
import {recoverWindow} from '../scripts/vi-launch/lib/retry-window.mjs'
import {reference,connect,checkRoute} from '../scripts/vi-launch/lib/connection.mjs'
const model={provider:'deepseek-official',model:'deepseek-flash'}
for(const mode of ['history','host','native-lock','binding','uncertain','cancel','second','retry']){
 test(mode,async()=>{
  let current=true,history='page',shown=[],spawns=[]
  const promise=recoverWindow({draft:'original',attempt:mode==='second'?2:1,baseline:'page',
    page:async()=>history,current:()=>current&&mode!=='uncertain',spawnNext:text=>spawns.push(text),
    recover:async(text,canRetry)=>{
      shown.push([text,canRetry])
      if(mode==='history')history='changed'
      if(['host','native-lock','binding'].includes(mode))current=false
      return mode==='cancel'?null:'edited'
    }})
  if(mode==='retry')assert.equal(await promise,'retry')
  else if(mode==='cancel')assert.equal(await promise,'cancelled')
  else if(mode==='second')assert.equal(await promise,'retry-failed')
  else await assert.rejects(promise,/UNCERTAIN/)
  assert.deepEqual(spawns,mode==='retry'?['edited']:[])
  if(!['cancel','retry'].includes(mode))assert.deepEqual(shown.at(-1),[['uncertain','second'].includes(mode)?'original':'edited',false])
 })
}
test('unsupported and empty routes',()=>{
 for(const x of [{},{...model,provider:'other'},{...model,model:'unknown'}])assert.throws(()=>checkRoute(x))
})
for(const mode of ['missing','inherited','readonly','no-consent','invalid','redaction']){
 test(mode,async()=>{
  let writes=0
  const client={rpc:async method=>{
    if(method==='llm/listProviders')return mode==='missing'?[]:[{id:model.provider}]
    if(method==='credentials/describe')return {[reference(import.meta.dirname)]:{configured:mode==='inherited',source:'env',writable:mode!=='readonly'}}
    writes++;throw Error('dummy-private')
  }}
  await assert.rejects(connect({model,home:import.meta.dirname,client,ask:async()=>({key:mode==='invalid'?'bad key':'dummy-private',consent:mode!=='no-consent'})}),e=>e.message===(mode==='redaction'?'VI_CONNECTION_CLEANUP_UNCONFIRMED':'VI_CONNECTION_UNAVAILABLE')&&!e.stack.includes('dummy-private'))
  assert.equal(writes,mode==='redaction'?1:0)
 })
}
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {captureStageInventory} from '../scripts/vi-launch/lib/portable-dsh-store.mjs'
import {promptKey} from '../scripts/vi-launch/lib/connection.mjs'
import {acquireLaunch} from '../scripts/vi-launch/lib/individual-launch-lock.mjs'
import {createIndividual} from '../packages/vi-factory/create-individual.mjs'
test('portable stage refuses DSH managed credentials',()=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'r24-portable-')))
 try{
  fs.mkdirSync(path.join(dir,'host-home'))
  fs.writeFileSync(path.join(dir,'host-home','.credentials.yaml'),'synthetic')
  assert.throws(()=>captureStageInventory(dir),/VI_STAGE_UNTRUSTED_FILE/)
 }finally{fs.rmSync(dir,{recursive:true})}
})
test('actual launcher owner pin changes while deciding',async()=>{
 const parent=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'r24-owner-')))
 try{
  const {root}=createIndividual({parent,displayName:'Demo',persona:'synthetic',voice:'neutral',home:'demo',responseLanguage:'zh-CN',timeZone:'Asia/Shanghai'})
  const lease=await acquireLaunch(root)
  try{
   assert.ok(lease.current())
   fs.appendFileSync(path.join(root,'principal.json'),' ')
   assert.equal(lease.current(),false)
  }finally{lease.abandon()}
 }finally{fs.rmSync(parent,{recursive:true})}
})
test('native setup pipe returns dummy choice, no key in argv or persisted profile',{skip:!process.env.VI_R24_STUB},async()=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'r24-ui-')))
 try{assert.deepEqual(await promptKey(process.env.VI_R24_STUB,dir,model),{consent:true,key:'dummy-only-R24'})
 assert.deepEqual(fs.readdirSync(dir),[])}finally{fs.rmSync(dir,{recursive:true})}
})
import {manage} from '../scripts/vi-launch/lib/connection.mjs'
for(const mode of ['cancel','not-explicit','replace','lost','changed']){
 test('revoked management '+mode,async()=>{
  const home=import.meta.dirname,ref=reference(home)
  let writes=0,reads=0
  const client={rpc:async(method,args)=>{
    assert.equal(args.ref??args.refs[0],ref)
    if(method==='credentials/describe')return {[ref]:{configured:true,source:'file',writable:true,masked:++reads>1&&mode==='changed'?'other':'old'}}
    assert.equal(method,'credentials/set');writes++
    if(mode==='lost')throw Error('lost')
  }}
  const action=await manage({client,home,ask:async()=>mode==='cancel'?null:{key:'dummy',consent:true,replace:mode!=='not-explicit'}})
  assert.equal(writes,['replace','lost'].includes(mode)?1:0)
  assert.equal(action,mode==='replace'?'replacement-pending-validation':mode==='lost'?'cleanup-unconfirmed':'revoked')
  if(mode==='lost')assert.equal(reads,3)
 })
}
