import {lstatSync,realpathSync,readFileSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
const deny=()=>{throw Error('VI_MEDIA_CONFIG')};
const sha=b=>createHash('sha256').update(b).digest('hex');
const phys=(p,dir)=>{const s=lstatSync(p);if(s.isSymbolicLink()||realpathSync.native(p)!==p||(dir?!s.isDirectory():!s.isFile()||s.nlink!==1||s.size>65536))deny();return p};
export function readFreshMediaConfig(root,config,{sessionId,principalDigest}){
 if(config===undefined||config===null)return null;
 if(!isAbsolute(root)||realpathSync.native(root)!==root||!config||Object.keys(config).sort().join(',')!=='manifestSha256,workerAgentOptions'||!/^[a-f0-9]{64}$/.test(config.manifestSha256)||!config.workerAgentOptions||typeof config.workerAgentOptions!=='object'||Array.isArray(config.workerAgentOptions))deny();
 if(typeof sessionId!=='string'||!sessionId||!/^[a-f0-9]{64}$/.test(principalDigest))deny();
 const dir=phys(join(root,'media'),true), manifest=phys(join(dir,'catalog.json'),false),bytes=readFileSync(manifest);
 if(sha(bytes)!==config.manifestSha256)deny();
 const v=JSON.parse(bytes);
 if(Object.keys(v).sort().join(',')!=='items,offer,schema'||v.schema!=='vi-media-catalog/1'||!Array.isArray(v.items)||v.items.length<1||v.items.length>256)deny();
 const names=new Set();
 for(const item of v.items){
  if(Object.keys(item).sort().join(',')!=='file,sha256'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}\.png$/.test(item.file)||!/^[a-f0-9]{64}$/.test(item.sha256)||names.has(item.file))deny();
  names.add(item.file);
 }
 if(!names.has(v.offer))deny();
 return {file:v.offer,catalog:{sessionId,principalDigest,roots:{media:dir},items:v.items.map(x=>({...x,root:'media'}))},workerAgentOptions:structuredClone(config.workerAgentOptions)};
}
