// Production guardian lease transport; actual OS parent supplies process identity.
import fs from 'node:fs';import http from 'node:http';import {randomBytes,createHmac} from 'node:crypto';
try{
 const {cap,op,args}=JSON.parse(fs.readFileSync(0,'utf8'));
 const body=JSON.stringify({op,args,pid:process.ppid,nonce:randomBytes(16).toString('hex')});
 const mac=createHmac('sha256',cap.key).update(body).digest('hex');
 const req=http.request({host:'127.0.0.1',port:cap.port,path:'/production-memory-lease',method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),'x-lease-mac':mac}},res=>{let data='';res.on('data',v=>{data+=v;if(data.length>131072)req.destroy(Error('PROD_MEMORY_RPC_RESPONSE_SIZE'))});res.on('end',()=>{process.stdout.write(data);if(res.statusCode!==200)process.exitCode=2})});
 req.setTimeout(5000,()=>req.destroy(Error('PROD_MEMORY_RPC_TIMEOUT')));req.on('error',()=>process.exitCode=3);req.end(body);
}catch{process.exitCode=4}