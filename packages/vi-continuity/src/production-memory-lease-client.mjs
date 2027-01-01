// Only the actual parent guardian can supply the one-use in-memory admission.
// An enabled profile, environment entry, fixture or standalone invocation cannot.
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
let used=false;
export function acceptProductionMemoryLease(){
 if(used||process.platform!=='win32'||process.stdin.isTTY)throw Error('PROD_MEMORY_ADMISSION_REQUIRED');
 used=true;let raw;try{raw=fs.readFileSync(0,'utf8')}catch{throw Error('PROD_MEMORY_ADMISSION_PIPE')}
 if(raw.length>512)throw Error('PROD_MEMORY_ADMISSION_SIZE');
 let cap;try{cap=JSON.parse(raw)}catch{throw Error('PROD_MEMORY_ADMISSION_REQUIRED')}
 if(cap?.schema!=='vi-production-memory-admission/1'||cap.guardianPid!==process.ppid||!Number.isInteger(cap.port)||cap.port<1||cap.port>65535||!/^[a-f0-9]{64}$/.test(cap.key)||Object.keys(cap).length!==4)throw Error('PROD_MEMORY_ADMISSION_INVALID');
 const helper=fileURLToPath(new URL('./production-memory-lease-helper.mjs',import.meta.url));
 const call=(op,args)=>{
  const child=spawnSync(process.execPath,[helper],{input:JSON.stringify({cap,op,args}),encoding:'utf8',timeout:7000,windowsHide:true,maxBuffer:131072});
  let response;try{response=JSON.parse(child.stdout)}catch{throw Error('PROD_MEMORY_RPC_INVALID_RESPONSE')}
  if(child.status!==0||response.ok!==true)throw Error(response.error??'PROD_MEMORY_RPC_DENIED');
  return response.result;
 };
 return Object.freeze({acquire(binding,epoch){const response=call('acquire',[binding,epoch]);return Object.freeze({...response,proposeClose:(generation,image,digest)=>call('proposeClose',[generation,image,digest]),abort:()=>call('abort',[])})}});
}
