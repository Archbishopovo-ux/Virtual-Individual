import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
const valid=r=>typeof r?.sessionId==='string'&&r.sessionId.length>0&&Number.isSafeInteger(r.sequence)&&r.sequence>0&&typeof r.hostEpoch==='string'&&r.hostEpoch.length>0;
const file=(dir,r)=>path.join(dir,createHash('sha256').update(JSON.stringify([r.sessionId,r.sequence])).digest('hex')+'.json');
export function createReleaseBook(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir))throw Error('RELEASE_DIRECTORY_REQUIRED');
 fs.mkdirSync(dir,{recursive:true});
 return {
  publish(r){
   if(!valid(r))return false;
   const origin=r.turn===undefined?{}:{turn:r.turn,inputId:r.inputId,assistantId:r.assistantId};
   if(r.turn!==undefined&&(!Number.isSafeInteger(r.turn)||r.turn<1||
      ![r.inputId,r.assistantId].every(x=>typeof x==='string'&&x.length>0)))return false;
   const receipt={...origin,schema:'vi-initiative-release/1',sessionId:r.sessionId,sequence:r.sequence,hostEpoch:r.hostEpoch};
   // Publish a complete file atomically. An open final name could expose a partial receipt.
   const tmp=path.join(dir,'.release-'+randomUUID()+'.tmp');
   let fd;
   try{
    fd=fs.openSync(tmp,'wx',0o600);
    try{fs.writeFileSync(fd,JSON.stringify(receipt));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    fs.linkSync(tmp,file(dir,r));
    return true;
   }
   catch(e){if(e.code!=='EEXIST')return false;const old=this.read(r);return old?.hostEpoch===r.hostEpoch&&
      old.turn===r.turn&&old.inputId===r.inputId&&old.assistantId===r.assistantId;}
   finally{if(fd!==undefined)try{fs.unlinkSync(tmp);}catch{}}
  },
  read(r){if(typeof r?.sessionId!=='string'||!Number.isSafeInteger(r?.sequence))return null;
   try{const x=JSON.parse(fs.readFileSync(file(dir,r),'utf8'));return x.schema==='vi-initiative-release/1'&&valid(x)&&x.sessionId===r.sessionId&&x.sequence===r.sequence?x:null;}catch{return null;}
  }
 };
}