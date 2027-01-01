// Single, explicit catalog check in the same Host. No RPC returning credentials.
// The adapter's cached model catalog can fall back after 401, so it isn't proof.
import fs from 'node:fs'
import path from 'node:path'
export const name='vi-connection-check'
export const inject=['deepseekAuth','credentials','llm']
const url='https://api.deepseek.com/models'
async function check(ctx,model,ref,provider='deepseek-official'){
 const account=provider==='deepseek-account';let a;
 if(account){a=await ctx.deepseekAuth.authorize({consumer:name,billing:'account',accepts:['account'],destination:{url},connections:{account:{baseURL:'https://api.deepseek.com/anthropic'}}});if(a?.kind!=='account'||a.endpoint!==url)return false}
 else{const info=await ctx.credentials.describe(ref);if(!info.configured||info.source!=='file')return false;a=await ctx.deepseekAuth.authorize({consumer:name,billing:'api-key',accepts:['api-key'],destination:{url},apiKeyHeaders:['authorization']});if(a?.kind!=='api-key'||a.endpoint!==url||a.reference!==ref)return false}
 const r=await fetch(url,{headers:a.headers,signal:a.revoked?AbortSignal.any([a.revoked,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000),redirect:'error'})
 if(r.status===401){if(account)await a.reject?.();return 'revoked'}
 if(!r.ok)return false
 const reader=r.body.getReader(),chunks=[]
 let size=0
 for(;;){
   const {done,value}=await reader.read()
   if(done)break
   if((size+=value.length)>262144){await reader.cancel();return false}
   chunks.push(value)
 }
 const rows=JSON.parse(Buffer.concat(chunks)).data
 if(!Array.isArray(rows)||!rows.some(x=>x?.id===model))return false
 const models=await ctx.llm.listModels(provider)
 return models.some(m=>m.id===model)
}
export function apply(ctx,{run,model,ref,provider='deepseek-official'}){
 const req=path.join(run,'models.request'),res=path.join(run,'models.result')
 if(fs.existsSync(req)||fs.existsSync(res))throw Error('VI_CONNECTION_STALE')
 const timer=setInterval(async()=>{
  if(!fs.existsSync(req))return
  clearInterval(timer)
  try{
   const st=fs.lstatSync(req)
   if(!st.isFile()||st.nlink!==1||st.size>256)return
   const {pid,nonce}=JSON.parse(fs.readFileSync(req))
   if(pid!==process.pid||!/^[a-f0-9]{64}$/.test(nonce))return
   let ok=false
   try{ok=await check(ctx,model,ref,provider)}catch{}
   fs.writeFileSync(res,JSON.stringify({pid,nonce,ok}),{flag:'wx',mode:0o600})
  }catch{}
 },80)
 timer.unref()
 ctx.effect(()=>()=>clearInterval(timer),name)
}
