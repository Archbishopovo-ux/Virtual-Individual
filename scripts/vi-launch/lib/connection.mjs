import fs from 'node:fs'
import path from 'node:path'
import {randomBytes,createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'
export function reference(home){
 const p=fs.realpathSync.native(home)
 const st=fs.lstatSync(home,{bigint:true})
 need(p===home&&st.isDirectory()&&st.ino>0n)
 return 'VI_DEEPSEEK_'+createHash('sha256').update(JSON.stringify([p,String(st.dev),String(st.ino)])).digest('hex').slice(0,32).toUpperCase()
}
export function providerPatch(home){
 return {id:'llm-deepseek',config:{apiKeyEnv:reference(home),baseURL:'https://api.deepseek.com/anthropic'}}
}
const need=v=>{if(!v)throw Error('VI_CONNECTION_UNAVAILABLE')}
export function checkRoute({provider,model}){
 need(['deepseek-official','deepseek-account'].includes(provider)&&['deepseek-flash','deepseek-v4-pro'].includes(model))
}
export function checker(run,model,home){
 checkRoute(model)
 return {id:'vi-connection-check',name:pathToFileURL(path.join(import.meta.dirname,'connection-check.mjs')).href,config:{run,model:model.model,provider:model.provider,ref:reference(home)}}
}
export function checkProfile(effective,home,account=false){
 const all=[]
 function walk(o){if(!o||typeof o!=='object'||o.disabled===true)return
  if(o.name)all.push(o)
  for(const x of Object.values(o))walk(x)}
 walk(effective)
 for(const name of ['credentials-local','llm-deepseek-api-key','deepseek-auth']){
  const entries=all.filter(e=>e.name==='@deepseek-ai/dsh-'+name)
  need(entries.length===1)
  const config=entries[0].config??{}
  if(name==='llm-deepseek-api-key'){
   const expected=providerPatch(home).config
   need(Object.keys(config).length===2&&config.apiKeyEnv===expected.apiKeyEnv&&config.baseURL===expected.baseURL)
  }else need(!Object.keys(config).length)
 }
 if(account){for(const n of ['deepseek-account','llm-deepseek-account']){const entries=all.filter(e=>e.name==='@deepseek-ai/dsh-'+n);need(entries.length===1);const cfg=entries[0].config??{};if(n==='deepseek-account')need(Object.keys(cfg).length===1&&cfg.desktopPlatform==='win32');else need(!Object.keys(cfg).length)}}
 const p=path.join(home,'.credentials.yaml')
 const stat=fs.lstatSync(p,{throwIfNoEntry:false})
 if(stat)need(stat.isFile()&&stat.nlink===1&&fs.realpathSync.native(p)===p)
}
export async function promptKey(exe,run,model,status="new"){
 const dir=fs.mkdtempSync(path.join(run,'setup-'))
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SystemRoot|SystemDrive|windir|ProgramFiles|ProgramFiles\(x86\)|ProgramData)$/i.test(k)))
 Object.assign(env,{HOME:dir,USERPROFILE:dir,TMP:dir,TEMP:dir,APPDATA:dir,LOCALAPPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:dir})
 try{
  const child=spawn(exe,[],{cwd:dir,env,stdio:['pipe','pipe','ignore']})
  let raw=''
  child.stdin.on('error',()=>{})
  child.stdout.setEncoding('utf8').on('data',b=>{raw+=b;if(raw.length>2048)child.kill()})
  const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)})
  child.stdin.end(JSON.stringify({schema:'vi-connect/1',status,profileDir:dir,model:model.model})+'\n')
  need(await done===0&&raw.length<=2048)
  return raw.trim()?JSON.parse(raw):null
 }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:4})}
}
export async function connect({client,model,run,hostPid,ask,home}){
 const ref=reference(home)
 const rpc=async(method,args={})=>{
  const result=await client.rpc(method,args,{signal:AbortSignal.timeout(10000)})
  need(!(result instanceof Error)&&!result?.code)
  return result
 }
 const describe=async()=>(await rpc('credentials/describe',{refs:[ref]}))[ref]
 let attempted=false,revoked=false
 try{
  checkRoute(model)
  need(model.provider==='deepseek-official')
  const providers=await rpc('llm/listProviders')
  need(providers.filter(p=>p.id===model.provider).length===1)
  let info=await describe()
  need(info.writable===true)
  if(info.configured===false){
   const choice=await ask()
   need(model.provider==='deepseek-official')
   need(choice?.consent===true&&typeof choice.key==='string'&&/^[!-~]{1,512}$/.test(choice.key))
   need((await describe()).configured===false)
   attempted=true
   await rpc('credentials/set',{ref,value:choice.key})
   info=await describe()
  }
  need(info.configured===true&&info.source==='file')
  const nonce=randomBytes(32).toString('hex'),file=path.join(run,'models.request')
  fs.writeFileSync(file+'.tmp',JSON.stringify({pid:hostPid,nonce}),{flag:'wx',mode:0o600})
  fs.renameSync(file+'.tmp',file)
  for(let i=0;i<150;i++){
   await delay(80)
   let r
   try{r=JSON.parse(fs.readFileSync(path.join(run,'models.result')))}catch{continue}
   need(r.pid===hostPid&&r.nonce===nonce)
   revoked=r.ok==='revoked'
   need(r.ok===true)
   return true
  }
  need(false)
 }catch{
  if(attempted){
   // describe cannot attribute a write, including after a lost acknowledgement.
   try{await describe()}catch{}
   throw Error('VI_CONNECTION_CLEANUP_UNCONFIRMED')
  }
  throw Error(revoked?'VI_CONNECTION_REVOKED':'VI_CONNECTION_UNAVAILABLE')
 }
}

// Only an explicit user replacement invokes set. Never retry discovery here.
export async function manage({client,home,ask}){
 try{
  const ref=reference(home)
  const describe=async()=>(await client.rpc('credentials/describe',{refs:[ref]},{signal:AbortSignal.timeout(5000)}))[ref]
  const before=await describe()
  need(before.configured&&before.source==='file'&&before.writable)
  const choice=await ask()
  if(choice?.replace!==true||choice.consent!==true)return 'revoked'
  need(typeof choice.key==='string'&&/^[!-~]{1,512}$/.test(choice.key))
  need(JSON.stringify(before)===JSON.stringify(await describe()))
  try{
   const reply=await client.rpc('credentials/set',{ref,value:choice.key},{signal:AbortSignal.timeout(10000)})
   need(reply===undefined)
   const info=await describe()
   need(info.configured&&info.source==='file')
   return 'replacement-pending-validation'
  }catch{
   try{await describe()}catch{}
   return 'cleanup-unconfirmed'
  }
 }catch{return 'revoked'}
}
