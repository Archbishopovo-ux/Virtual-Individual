import fs from 'node:fs'
import net from 'node:net'
const original=net.Socket.prototype.connect
net.Socket.prototype.connect=function(...args){
 const opts=Array.isArray(args[0])?args[0][0]:args[0]
 if(!opts?.path&&!['127.0.0.1','localhost','::1'].includes(opts?.host))throw Error('NETWORK_DISABLED')
 return original.apply(this,args)
}
globalThis.fetch=async (url,o={})=>{
 const allowed=String(url)==='https://api.deepseek.com/models'&&(o.method??'GET')==='GET'
 fs.appendFileSync(process.env.TRACE,allowed?'models\n':'blocked\n')
 if(!allowed)throw Error('NETWORK_DISABLED')
 if(process.env.CASE==='revoked')return new Response(null,{status:401})
 if(process.env.CASE==='race')await new Promise(resolve=>setTimeout(resolve,700))
 const key=new Headers(o.headers)
 const ok=key.get('authorization')==='Bearer dummy-only-R24'||key.get('x-api-key')==='dummy-only-R24'
 return Response.json({object:'list',data:[{id:'deepseek-flash',api_capabilities:{anthropic_messages:{}},object:'model',owned_by:'deepseek'}]},{status:ok?200:401})
}
