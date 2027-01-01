import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

function loopbackWriterStopped(port){
  if(!Number.isInteger(port)||port<1||port>65535)return Promise.resolve(false);
  return new Promise(resolve=>{
    const s=net.createConnection({host:'127.0.0.1',port});
    const finish=value=>{s.destroy();resolve(value);};
    s.setTimeout(600);s.once('connect',()=>finish(false));
    s.once('error',e=>finish(e.code==='ECONNREFUSED'));s.once('timeout',()=>finish(false));
  });
}
export async function startRustLifecycle({exe,discovery,hostStateFile=null,timeoutMs=12000,subjectId,principalId}) {
  if(typeof subjectId!=='string'||!subjectId||typeof principalId!=='string'||!principalId)throw Error('VI_EXPLICIT_IDENTITY_REQUIRED');
  const home=path.dirname(discovery);
  const snapshotFile=path.join(home,'rust-lifecycle.snapshot');
  const pendingFile=discovery+'.turn-pending.json';
  fs.mkdirSync(home,{recursive:true});
  const live=pid=>{ if(!Number.isSafeInteger(pid)||pid<1)return false; try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;} };
  const read=()=>{try{return JSON.parse(fs.readFileSync(discovery,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  const lease=path.join(home,'rust-lifecycle.lease');
  const acquisition=path.join(home,'rust-lifecycle.acquire');
  let guard;
  try{guard=fs.openSync(acquisition,'wx',0o600);}
  catch(error){
    if(error.code==='EEXIST')throw Error('CORE_ACQUIRE_ALREADY_RUNNING_OR_NEEDS_INSPECTION');
    throw error;
  }
  let leaseFd, recoveredDeadOwner=false;
  try {
    const previous=read();
    if(live(previous?.pid))throw Error('CORE_EXISTING_DISCOVERY_OWNER');
    if(fs.existsSync(lease)){
      const stat=fs.lstatSync(lease);
      if(!stat.isFile()||stat.isSymbolicLink())throw Error('CORE_STALE_LEASE_UNVERIFIED');
      const leaseText=fs.readFileSync(lease,'utf8');
      let old;try{old=JSON.parse(leaseText);}catch{throw Error('CORE_STALE_LEASE_UNVERIFIED');}
      const pids=[old?.launcherPid,old?.adapterPid];
      if(old?.schema!=='vi-rust-lifecycle-lease/1'||!pids.every(p=>Number.isSafeInteger(p)&&p>0)
        ||pids.some(live)||previous?.pid!==old.adapterPid||!await loopbackWriterStopped(previous.port)
        ||(hostStateFile!==null&&fs.existsSync(hostStateFile)))throw Error('CORE_STALE_LEASE_UNVERIFIED');
      const before=read();
      if(before?.pid!==previous.pid||before?.port!==previous.port||before?.token!==previous.token||pids.some(live)
        ||fs.readFileSync(lease,'utf8')!==leaseText)throw Error('CORE_STALE_LEASE_CHANGED');
      const descriptor=fs.lstatSync(discovery);
      if(!descriptor.isFile()||descriptor.isSymbolicLink())throw Error('CORE_DISCOVERY_UNVERIFIED');
      fs.unlinkSync(discovery);
      fs.unlinkSync(lease);
      recoveredDeadOwner=true;
    }
    leaseFd=fs.openSync(lease,'wx',0o600);
  }finally{
    fs.closeSync(guard);fs.unlinkSync(acquisition);
  }
  let p, closed=null, done, released=false;
  const release=()=>{
    if(released)return;
    fs.closeSync(leaseFd); released=true; fs.unlinkSync(lease);
  };
  const token=randomBytes(32).toString('hex');
  async function stop({startingFailed=false}={}){
    let unexpectedExit=closed!==null;
    if(p&&!closed){
      if (!live(p.pid)||!p.kill())unexpectedExit=true;
      if(!await Promise.race([done,delay(6000,null,{ref:false})]))throw Error('CORE_STOP_UNCONFIRMED');
    }
    const current=read();
    if(current?.pid===p?.pid&&current?.token===token)fs.unlinkSync(discovery);
    release();
    if(unexpectedExit&&!startingFailed)throw Error('CORE_ADAPTER_EXITED_BEFORE_STOP');
  }
  try{
    // Post-lock check covers competing starts; keep the lease for the whole child lifetime.
    if(live(read()?.pid))throw Error('CORE_EXISTING_DISCOVERY_OWNER');
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SYSTEMROOT|WINDIR|SYSTEMDRIVE|PATH|TEMP|TMP)$/i.test(k)));
    Object.assign(env,{VI_CORE_TOKEN:token,VI_CORE_SNAPSHOT_FILE:snapshotFile,
      VI_CORE_STATE_FILE:discovery,VI_CORE_SUBJECT:subjectId,VI_CORE_PRINCIPAL:principalId,
      VI_CORE_COMMIT_MODE:'host-turn-end'});
    const log=fs.openSync(path.join(home,'rust-lifecycle.log'),'a');
    try{p=spawn(exe,[],{cwd:home,env,detached:true,stdio:['ignore',log,log],windowsHide:true});}
    finally{fs.closeSync(log);}
    done=new Promise(resolve=>{
      p.once('exit',(code,signal)=>resolve(closed={code,signal}));
      p.once('error',error=>resolve(closed={error:error.code??'SPAWN'}));
    });
    fs.writeFileSync(leaseFd,JSON.stringify({schema:'vi-rust-lifecycle-lease/1',launcherPid:process.pid,adapterPid:p.pid??null,startedAt:new Date().toISOString()}));
    const expires=Date.now()+timeoutMs;
    while(!closed&&Date.now()<expires){
      try{
        const v=read();
        if(v?.pid===p.pid&&v.token===token&&Number.isInteger(v.port)&&v.port>0&&v.port<65536){
          const response=await fetch('http://127.0.0.1:'+v.port+'/health',{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(350)});
          const h=await response.json();
          if(response.ok&&h.ok===true&&h.pid===p.pid&&String(h.version).startsWith('vi-core-rust-adapter/')){
            return {pid:p.pid,port:v.port,snapshotFile,pendingFile,recoveredDeadOwner,stop,detach:()=>p.unref()};
          }
        }
      }catch{}
      await delay(75);
    }
    throw Error(closed?'CORE_ADAPTER_EARLY_EXIT':'CORE_READY_TIMEOUT');
  }catch(error){await stop({startingFailed:true});throw error;}
}

export function startMediaReplay({exe,root}){ const home=fs.mkdtempSync(path.join(root,'isolated-core-')); const discovery=path.join(home,'discovery'); return startRustLifecycle({exe,discovery,subjectId:'test-owner',principalId:'test-principal'}).then(core=>({...core,discovery})); }
