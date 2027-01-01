// One launcher lease per completed individual, before any Host/Core spawn.
// The native desktop lease holds the separate UI lock. It alone may reopen its window.
import fs from 'node:fs';import path from 'node:path';import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {readFreshOwner} from './fresh-memory-genesis.mjs';
const need=(v,e)=>{if(!v)throw Error(e)};
const readSafe=p=>{const st=fs.lstatSync(p,{bigint:true});need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.size<=4096n&&fs.realpathSync.native(p)===p,'VI_LAUNCH_LEASE_FILE');return JSON.parse(fs.readFileSync(p,'utf8'))};
const live=pid=>{if(!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}};
async function reopen(root,owner,lease){
 if(lease.schema!=='vi-individual-launch/1'||lease.session!==owner.ownerSession||!live(lease.pid))throw Error('VI_LAUNCH_STALE_OR_FOREIGN');
 let ui;try{ui=readSafe(path.join(root,'seen-instance.lock'))}catch(e){if(e.code==='ENOENT')return {role:'busy'};throw e}
 need(ui.schema==='vi-seen-instance/1'&&ui.session===owner.ownerSession&&live(ui.pid)&&Number.isInteger(ui.port)&&ui.port>0&&ui.port<65536&&/^[a-f0-9]{64}$/.test(ui.nonce),'VI_LAUNCH_DESKTOP_BINDING');
 // Verify the owner identity again and never remove a previous lease.
 need(JSON.stringify(readFreshOwner({root,subjectId:owner.subjectId}))===JSON.stringify(owner),'VI_LAUNCH_OWNER_CHANGED');
 const res=await new Promise((resolve,reject)=>{
  const sock=net.createConnection({host:'127.0.0.1',port:ui.port});let buf='';sock.setTimeout(1000);
  sock.once('connect',()=>sock.write('reopen '+ui.nonce+'\n'));
  sock.on('data',chunk=>{buf+=chunk;if(buf.length>32){sock.destroy();reject(Error('VI_LAUNCH_REOPEN_PROTOCOL'))}else if(buf.includes('\n')){sock.destroy();resolve(buf)}});
  sock.once('error',()=>reject(Error('VI_LAUNCH_DESKTOP_UNAVAILABLE')));sock.once('timeout',()=>{sock.destroy();reject(Error('VI_LAUNCH_REOPEN_TIMEOUT'))});sock.once('end',()=>reject(Error('VI_LAUNCH_REOPEN_ENDED')));
 });
 need(res==='ACK\n','VI_LAUNCH_REOPEN_DENIED');return {role:'reopened',desktopPid:ui.pid};
}
export async function acquireLaunch(root){
 need(path.isAbsolute(root)&&path.resolve(root)===root&&fs.realpathSync.native(root)===root,'VI_LAUNCH_ROOT');
 const retired=path.join(root,'migration-retired.json'),activating=path.join(root,'migration-activation.lock');need(!fs.lstatSync(retired,{throwIfNoEntry:false}),'VI_LAUNCH_INDIVIDUAL_RETIRED');need(!fs.lstatSync(activating,{throwIfNoEntry:false}),'VI_LAUNCH_MIGRATION_BUSY');
 const owner=readFreshOwner({root,subjectId:path.basename(root)}),file=path.join(root,'launcher.lock');let fd;
 const token=randomBytes(32).toString('hex');
 const bytes=JSON.stringify({schema:'vi-individual-launch/1',session:owner.ownerSession,pid:process.pid,token,startedAt:new Date().toISOString()});
 try{fd=fs.openSync(file,'wx',0o600)}catch(e){if(e.code==='EEXIST')return reopen(root,owner,readSafe(file));throw e}
 fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
 const identity=fs.fstatSync(fd,{bigint:true});let released=false;
 // A transfer may have won the exclusive launch lock immediately before us.
 if(fs.lstatSync(retired,{throwIfNoEntry:false})||fs.lstatSync(activating,{throwIfNoEntry:false})){const st=fs.lstatSync(file,{bigint:true});need(st.ino===identity.ino&&st.dev===identity.dev&&fs.readFileSync(file,'utf8')===bytes,'VI_LAUNCH_LEASE_CHANGED');fs.closeSync(fd);fs.unlinkSync(file);throw Error('VI_LAUNCH_INDIVIDUAL_RETIRED')}
 return {role:'primary',owner,current(){
  const st=fs.lstatSync(file,{bigint:true});
  return !released&&st.isFile()&&st.nlink===1n&&st.ino===identity.ino&&st.dev===identity.dev&&fs.readFileSync(file,'utf8')===bytes&&
   JSON.stringify(readFreshOwner({root,subjectId:owner.subjectId}))===JSON.stringify(owner);
 },releaseClean(){
  need(!released,'VI_LAUNCH_ALREADY_RELEASED');const st=fs.lstatSync(file,{bigint:true});
  need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.ino===identity.ino&&st.dev===identity.dev&&fs.readFileSync(file,'utf8')===bytes,'VI_LAUNCH_LEASE_CHANGED');
  fs.closeSync(fd);fs.unlinkSync(file);released=true;
 },abandon(){if(!released){fs.closeSync(fd);released=true}}};
}
