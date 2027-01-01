import fs from 'node:fs'
import path from 'node:path'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {createAlphaSessionClient} from '../packages/vi-session-client/src/client.mjs'
import {resolveHostLaunch,hostEnvironment} from '../scripts/vi-host/lib/host-launch.mjs'
import {writeStockWebProfile} from '../scripts/vi-host/lib/isolated-profile.mjs'
import {providerPatch,reference,connect,checker,checkProfile} from '../scripts/vi-launch/lib/connection.mjs'
const cliPackage=fs.realpathSync(process.argv[2])
const yaml=createRequire(path.resolve(cliPackage,'../../../package.json'))('yaml')
const root=fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'vi-r24-')))
const model={provider:'deepseek-official',model:'deepseek-flash'}
const carrier=resolveHostLaunch({cliPackage,expectedVersion:'0.4.1-alpha.1'})
async function check(id,mode){
 const home=path.join(root,id),run=fs.mkdtempSync(path.join(root,'run-')),patch=path.join(run,'patch.yml')
 if(!fs.existsSync(home))writeStockWebProfile(home)
 fs.writeFileSync(patch,JSON.stringify([providerPatch(home),{insert:[checker(run,model,home)]}]))
 if(mode==='cancel')fs.copyFileSync(path.join(root,'A','.credentials.yaml'),path.join(home,'.credentials.yaml'))
 const env=hostEnvironment({PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,HOME:home,USERPROFILE:home,TMP:run,TEMP:run,TMPDIR:run,CASE:mode,TRACE:path.join(run,'trace')},{...carrier,home})
 const args=['--profile','web','--patch',patch]
 const effective=yaml.parse(execFileSync(carrier.exe,[carrier.entry,...args,'--dump-config'],{cwd:run,env}).toString(),{logLevel:'silent'})
 checkProfile(effective,home)
 const h=spawn(carrier.exe,['--import',new URL('connection-intercept.mjs',import.meta.url).href,...carrier.entryArgs,...args,'--host','127.0.0.1','--port','0','--no-open'],{cwd:run,env})
 let log=''
 for(const s of [h.stdout,h.stderr])s.on('data',x=>log+=x)
 try{
  let m
  for(let n=0;n<350&&h.exitCode===null;n++){m=log.match(/(http:\/\/127\.0\.0\.1:\d+)\/\?token=([\w-]+)/);if(m)break;await wait(80)}
  assert.ok(m,'host unavailable')
  const client=createAlphaSessionClient({origin:m[1],token:m[2]})
  await client.authenticate()
  let asks=0
  const ask=async()=>{asks++;return {consent:mode!=='cancel',key:['race','invalid'].includes(mode)?'dummy-invalid':'dummy-only-R24'}}
  let checked=0,writes=0
  const proxy={async rpc(method,...args){
   assert.notEqual(method,'credentials/unset')
   assert.notEqual(method,'models/catalog')
   const result=await client.rpc(method,...args)
   if(method==='credentials/set'){writes++;if(mode==='lost')throw Error('response lost')}
   if(method==='credentials/describe'&&writes)checked++
   return result
  }}
  const result=connect({client:proxy,model,run,home,hostPid:h.pid,ask})
  const ref=reference(home)
  if(mode==='race'){
   for(let i=0;i<100&&!fs.existsSync(env.TRACE);i++)await wait(30)
   assert.ok(fs.existsSync(env.TRACE))
   assert.equal(await client.rpc('credentials/set',{ref,value:'dummy-only-R24'}),undefined)
  }
  if(mode==='cancel')await assert.rejects(result,/UNAVAILABLE/)
  else if(mode==='revoked')await assert.rejects(result,/REVOKED/)
  else if(['invalid','race','lost'].includes(mode))await assert.rejects(result,/CLEANUP_UNCONFIRMED/)
  else assert.equal(await result,true)
  assert.equal(asks,['cold','revoked'].includes(mode)?0:1)
  assert.equal(writes,['cold','revoked','cancel'].includes(mode)?0:1)
  if(mode==='lost')assert.equal(checked,1)
  const info=(await client.rpc('credentials/describe',{refs:[ref]}))[ref]
  assert.equal(info.configured,mode!=='cancel')
  const trace=fs.existsSync(env.TRACE)?fs.readFileSync(env.TRACE,'utf8'):''
  assert.ok(!trace.includes('blocked')&&!log.includes('dummy-'))
  if(mode==="revoked")assert.equal(trace,"models\n")
  if(["cancel","lost"].includes(mode))assert.equal(trace,'')
  else assert.ok(trace.includes('models'))
  console.log('PASS',id,mode,'requests',trace.trim().split('\n').filter(Boolean).length,'inference 0')
 }finally{if(h.exitCode===null){const done=once(h,'exit');h.kill();await done}}
}
try{for(const [id,mode] of [['A','valid'],['A','cold'],['B','cancel'],['B','invalid'],['A','revoked'],['C','lost'],['D','race'],['D','cold']])await check(id,mode)}
finally{
 let count=0
 for(const rel of fs.readdirSync(root,{recursive:true})){
  const p=path.join(root,rel)
  if(!fs.lstatSync(p).isFile()||path.basename(p)==='.credentials.yaml')continue
  const b=fs.readFileSync(p);count++
  assert.ok(!b.includes('dummy-only-R24')&&!b.includes('dummy-invalid'), 'residual')
 }
 console.log('scanned non-store files',count)
 fs.rmSync(root,{force:true,recursive:true,maxRetries:4})}
