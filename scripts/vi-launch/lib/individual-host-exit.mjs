// Local operator-controlled Host exit, exact per-run owner, request nonce and PID.
// The official appExit disposes the entire Host fiber tree.
import fs from 'node:fs';import path from 'node:path';import {timingSafeEqual} from 'node:crypto';
export const name='vi-individual-host-exit';
export function apply(ctx,cfg={}){
 const {requestFile,receiptFile,nonce}=cfg;
 if(!path.isAbsolute(requestFile)||!path.isAbsolute(receiptFile)||path.dirname(requestFile)!==path.dirname(receiptFile)||!(/^[a-f0-9]{64}$/.test(nonce??'')))throw Error('VI_HOST_EXIT_CONFIG');
 const exit=ctx.get('appExit');if(typeof exit!=='function')throw Error('VI_HOST_EXIT_UNAVAILABLE');
 if(fs.existsSync(requestFile)||fs.existsSync(receiptFile))throw Error('VI_HOST_EXIT_PREEXISTING');
 let done=false;
 const timer=setInterval(()=>{
  if(done)return;let req;try{const s=fs.lstatSync(requestFile);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>2048)return;req=JSON.parse(fs.readFileSync(requestFile,'utf8'))}catch{return}
  if(req?.schema!=='vi-individual-host-exit/1'||req.hostPid!==process.pid||!(/^[a-f0-9]{64}$/.test(req.nonce??''))||!timingSafeEqual(Buffer.from(req.nonce,'hex'),Buffer.from(nonce,'hex')))return;
  done=true;clearInterval(timer);const fd=fs.openSync(receiptFile,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({schema:'vi-individual-host-exit/1',hostPid:process.pid,accepted:true}));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  exit(0);
 },75);
 timer.unref?.();ctx.effect(()=>()=>clearInterval(timer),'vi-individual-host-exit');
}
