// Fresh-individual lease: same production supervisor protocol, separate verified genesis origin.
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';import {ChildProcess} from 'node:child_process';
import {createHash,createHmac,timingSafeEqual,randomBytes} from 'node:crypto';import {once} from 'node:events';
import {verifyFreshGenesis} from './fresh-memory-genesis.mjs';
import {verifyImportedMemoryOrigin} from './portable-memory-origin.mjs';
const names=['meta.json','ledger.jsonl','sirius-continuity-records-v1.sqlite'];
const need=(v,e)=>{if(!v)throw Error(e)};
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const inside=(root,p)=>{const rel=path.relative(root,p);return rel!==''&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)};
function identity(root,p,dir=false){
 need(path.isAbsolute(p)&&inside(root,p),'PROD_MEMORY_SUP_PATH');let cur=root;
 for(const part of path.relative(root,p).split(path.sep)){cur=path.join(cur,part);const s=fs.lstatSync(cur,{bigint:true});need(!s.isSymbolicLink()&&fs.realpathSync(cur)===cur&&s.ino>0n&&(s.isDirectory()||(s.isFile()&&s.nlink===1n)),'PROD_MEMORY_SUP_PHYSICAL')}
 const s=fs.lstatSync(p,{bigint:true});need(dir?s.isDirectory():s.isFile()&&s.nlink===1n,'PROD_MEMORY_SUP_KIND');return [String(s.dev),String(s.ino)];
}
function verifyRoot(root){need(path.isAbsolute(root)&&path.resolve(root)===root&&fs.realpathSync(root)===root&&fs.lstatSync(root).isDirectory(),'PROD_MEMORY_SUP_ROOT')}
function readImage(root,dir){verifyRoot(root);const ds=identity(root,dir,true);need(JSON.stringify(fs.readdirSync(dir).sort())===JSON.stringify([...names].sort()),'PROD_MEMORY_SUP_IMAGE_FILES');return JSON.stringify([ds,...names.map(n=>{const p=path.join(dir,n);return[n,identity(root,p),sha(p)]})]);}
function readJournal(root,dir){verifyRoot(root);const ds=identity(root,dir,true),name='reentry-ledger.jsonl';need(JSON.stringify(fs.readdirSync(dir))===JSON.stringify([name]),'PROD_MEMORY_SUP_JOURNAL_FILES');const p=path.join(dir,name);return {recoveryIdentity:JSON.stringify([ds,identity(root,p)]),recoverySha256:sha(p)}}
function alive(pid){need(Number.isSafeInteger(pid)&&pid>0,'PROD_MEMORY_SUP_PID');try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw Error('PROD_MEMORY_SUP_PID_UNCERTAIN')}}
export function createFreshMemorySupervisor({root,dir,recoveryRoot,controller,binding,epoch,subjectId,receiptSha256}){
 verifyRoot(root);need([dir,recoveryRoot,controller].every(p=>path.isAbsolute(p)&&path.resolve(p)===p&&inside(root,p)),'PROD_MEMORY_SUP_SCOPE');
 for(const [a,b] of [[dir,recoveryRoot],[dir,controller],[controller,recoveryRoot]])need(a!==b&&!inside(a,b)&&!inside(b,a),'PROD_MEMORY_SUP_OVERLAP');
 need(typeof binding==='string'&&binding.length>0&&Number.isSafeInteger(epoch)&&epoch>0,'PROD_MEMORY_SUP_BINDING');
 identity(root,controller,true);identity(root,recoveryRoot,true);
 need(typeof subjectId==='string'&&subjectId.length>0&&/^[a-f0-9]{64}$/.test(receiptSha256??''),'PROD_MEMORY_SUP_MIGRATION_PIN');
 const receipt=path.join(controller,'genesis-receipt.json');identity(root,receipt);need(sha(receipt)===receiptSha256,'PROD_MEMORY_SUP_MIGRATION_PIN');
 const receiptSchema=JSON.parse(fs.readFileSync(receipt,'utf8')).schema;need(['vi-fresh-memory-genesis/1','vi-portable-memory-origin/1'].includes(receiptSchema),'PROD_MEMORY_SUP_ORIGIN_SCHEMA');const imported=receiptSchema==='vi-portable-memory-origin/1'?verifyImportedMemoryOrigin({root,subjectId,receiptSha256}):null;
 const lock=path.join(controller,'controller.lock'),dbfile=path.join(controller,'joint.sqlite');
 let fd,db,closed=false,child=null,exitInfo=null,registered=null,opened=null,prior=null,pending=null,generation=0,phase='READY';
 const lockToken=randomBytes(32).toString('hex');
 fd=fs.openSync(lock,'wx',0o600);
 fs.writeFileSync(fd,lockToken);fs.fsyncSync(fd);
 const lockIdentity=JSON.stringify(identity(root,lock));
 function assertLock(){need(!closed&&JSON.stringify(identity(root,lock))===lockIdentity&&fs.readFileSync(lock,'utf8')===lockToken,'PROD_MEMORY_SUP_LOCK_CHANGED');identity(root,receipt);need(sha(receipt)===receiptSha256,'PROD_MEMORY_SUP_MIGRATION_PIN')}
 function state(){return {phase,generation,registered,hasCleanPrior:prior!==null}}
 function commit(next,expected){
  assertLock();db.exec('BEGIN IMMEDIATE');
  try{
   const row=db.prepare('SELECT phase, generation, binding, epoch, prior FROM joint WHERE id=1').get();
   need(row&&row.phase===expected&&row.generation===generation&&row.binding===binding&&row.epoch===epoch,'PROD_MEMORY_SUP_DURABLE_STATE');
   const count=db.prepare('UPDATE joint SET phase=?,generation=?,prior=? WHERE id=1 AND phase=? AND generation=?').run(next.phase,next.generation,next.prior?JSON.stringify(next.prior):null,expected,generation);
   need(count.changes===1,'PROD_MEMORY_SUP_COMPARE');db.exec('COMMIT');
   phase=next.phase;generation=next.generation;prior=next.prior;
  }catch(e){try{db.exec('ROLLBACK')}catch{};throw e}
 }
 function lockedFailure(e){if(phase!=='FAILED'){try{commit({phase:'FAILED',generation,prior},phase)}catch{phase='FAILED'}}throw e}
 const guard=fn=>(...a)=>{try{assertLock();return fn(...a)}catch(e){return lockedFailure(e)}};
 try{
  if(fs.existsSync(dbfile))identity(root,dbfile);db=new DatabaseSync(dbfile);identity(root,dbfile);
  db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS joint (id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, generation INTEGER NOT NULL, binding TEXT NOT NULL, epoch INTEGER NOT NULL, prior TEXT);');
  const row=db.prepare('SELECT phase,generation,binding,epoch,prior FROM joint WHERE id=1').get();
  if(!row){
   need(imported===null,'PROD_MEMORY_SUP_IMPORTED_STATE_REQUIRED');
   const migration=verifyFreshGenesis({root,subjectId,receiptSha256});
   need(migration.sidecarDir===dir&&migration.recoveryDir===recoveryRoot&&migration.controllerDir===controller,'PROD_MEMORY_SUP_MIGRATION_PATHS');
   prior={binding,epoch,generation:0,clean:true,exited:true,origin:'VI-fresh-genesis',receiptSha256,image:readImage(root,dir),...readJournal(root,recoveryRoot)};
   db.prepare('INSERT INTO joint VALUES(1,?,?,?,?,?)').run('READY',0,binding,epoch,JSON.stringify(prior));
  }
  else{
   need(row.phase==='READY'&&row.binding===binding&&row.epoch===epoch&&Number.isSafeInteger(row.generation)&&row.generation>=0,'PROD_MEMORY_SUP_UNCLEAN_PERSISTED');
   generation=row.generation;prior=row.prior===null?null:JSON.parse(row.prior);
   const j=readJournal(root,recoveryRoot);need(prior?.generation===generation&&prior.binding===binding&&prior.epoch===epoch&&prior.clean===true&&prior.exited===true&&prior.recoveryIdentity===j.recoveryIdentity&&prior.recoverySha256===j.recoverySha256&&prior.image===readImage(root,dir),'PROD_MEMORY_SUP_PERSISTED_MISMATCH');
   if(imported)need(generation>=imported.sourceGeneration&&(generation!==imported.sourceGeneration||(prior.origin==='VI-portable-import'&&prior.receiptSha256===receiptSha256)),'PROD_MEMORY_SUP_IMPORTED_STATE');
   if(generation===0)need(prior.origin==='VI-fresh-genesis'&&prior.receiptSha256===receiptSha256&&verifyFreshGenesis({root,subjectId,receiptSha256}),'PROD_MEMORY_SUP_MIGRATION_CHANGED');
  }
 }catch(e){try{db?.close()}catch{};try{fs.closeSync(fd)}catch{};throw e}
 const register=guard(p=>{
  need(phase==='READY'&&registered===null&&p instanceof ChildProcess&&p.pid!==process.pid&&alive(p.pid),'PROD_MEMORY_SUP_REGISTER');
  registered=p.pid;child=p;p.once('exit',(code,signal)=>{exitInfo={pid:p.pid,code,signal}});p.once('error',()=>{exitInfo={pid:p.pid,error:true}});
  commit({phase:'REGISTERED',generation,prior},'READY');
 });
 const acquire=guard((pid,requestedBinding,requestedEpoch)=>{
  need(phase==='REGISTERED'&&registered===pid&&child?.pid===pid&&alive(pid)&&requestedBinding===binding&&requestedEpoch===epoch,'PROD_MEMORY_SUP_ACQUIRE');
  opened=readJournal(root,recoveryRoot);
  need(prior?.clean===true&&prior.exited===true&&prior.binding===binding&&prior.epoch===epoch&&prior.generation===generation&&prior.recoveryIdentity===opened.recoveryIdentity&&prior.recoverySha256===opened.recoverySha256&&prior.image===readImage(root,dir),'PROD_MEMORY_SUP_REOPEN');
  commit({phase:'LEASED',generation:generation+1,prior},'REGISTERED');
  return {plan:{binding,generation,mode:'reopen',previous:prior?{...prior}:null},recoveryRoot,recoveryGeneration:generation,...opened};
 });
 const proposeClose=guard((pid,g,image,digest)=>{
  need(phase==='LEASED'&&registered===pid&&alive(pid)&&g===generation&&typeof image==='string'&&typeof digest==='string','PROD_MEMORY_SUP_PROPOSE');
  const j=readJournal(root,recoveryRoot);
  need(j.recoveryIdentity===opened.recoveryIdentity&&j.recoverySha256===digest&&readImage(root,dir)===image,'PROD_MEMORY_SUP_PROPOSE_MISMATCH');
  pending={image,...j};commit({phase:'PROPOSED',generation,prior},'LEASED');return true;
 });
 const abort=guard(pid=>{need(pid===registered,'PROD_MEMORY_SUP_ABORT');commit({phase:'FAILED',generation,prior},phase);pending=null;return true});
 const sealObservedExit=guard(evidence=>{
  need(phase==='PROPOSED'&&registered===child?.pid&&exitInfo?.pid===registered&&exitInfo.code===0&&exitInfo.signal===null&&!alive(registered),'PROD_MEMORY_SUP_NO_CLEAN_EXIT');
  need(evidence?.hostPid===registered&&evidence.exitCode===0&&evidence.signal===null&&evidence.drained===true&&evidence.gracefulExit===true&&evidence.processExit===true&&evidence.portReleased===true&&typeof evidence.effectiveConfigSha256==='string'&&/^[0-9a-f]{64}$/.test(evidence.effectiveConfigSha256),'PROD_MEMORY_SUP_LIFECYCLE');
  const j=readJournal(root,recoveryRoot);
  need(j.recoveryIdentity===pending.recoveryIdentity&&j.recoverySha256===pending.recoverySha256&&readImage(root,dir)===pending.image,'PROD_MEMORY_SUP_SEAL_CHANGED');
  const sealed={binding,epoch,generation,clean:true,exited:true,...pending,observed:{hostPid:registered,startedAt:evidence.startedAt,hostPort:evidence.hostPort,effectiveConfigSha256:evidence.effectiveConfigSha256}};
  commit({phase:'READY',generation,prior:sealed},'PROPOSED');registered=null;child=null;pending=null;exitInfo=null;opened=null;return {...sealed};
 });
 const closeReady=()=>{assertLock();need(phase==='READY'&&registered===null,'PROD_MEMORY_SUP_UNCLEAN_CLOSE');db.close();fs.closeSync(fd);need(JSON.stringify(identity(root,lock))===lockIdentity&&fs.readFileSync(lock,'utf8')===lockToken,'PROD_MEMORY_SUP_LOCK_CHANGED');fs.unlinkSync(lock);closed=true};
 return Object.freeze({register,acquire,proposeClose,abort,sealObservedExit,closeReady,state});
}
export async function serveProductionMemoryLease(supervisor){
 const key=randomBytes(32).toString('hex'),seen=new Set(),sign=b=>createHmac('sha256',key).update(b).digest('hex');
 const server=http.createServer((req,res)=>{
  let body='',done=false;const reply=(status,value)=>{if(done)return;done=true;res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value))};
  if(req.method!=='POST'||req.url!=='/production-memory-lease'||req.socket.remoteAddress!=='127.0.0.1')return reply(403,{ok:false,error:'PROD_MEMORY_RPC_ROUTE'});
  req.setEncoding('utf8');req.on('data',v=>{body+=v;if(body.length>65536){reply(413,{ok:false,error:'PROD_MEMORY_RPC_SIZE'});req.destroy()}});
  req.on('end',()=>{if(done)return;try{
   const mac=String(req.headers['x-lease-mac']??'');need(/^[a-f0-9]{64}$/.test(mac)&&timingSafeEqual(Buffer.from(sign(body),'hex'),Buffer.from(mac,'hex')),'PROD_MEMORY_RPC_AUTH');
   const {op,args,pid,nonce}=JSON.parse(body);need(/^[a-f0-9]{32}$/.test(nonce)&&!seen.has(nonce)&&seen.size<1000,'PROD_MEMORY_RPC_REPLAY');seen.add(nonce);
   need(pid===supervisor.state().registered&&Array.isArray(args),'PROD_MEMORY_RPC_PROCESS');
   let result;if(op==='acquire'&&args.length===2)result=supervisor.acquire(pid,...args);else if(op==='proposeClose'&&args.length===3)result=supervisor.proposeClose(pid,...args);else if(op==='abort'&&args.length===0)result=supervisor.abort(pid);else throw Error('PROD_MEMORY_RPC_OPERATION');
   reply(200,{ok:true,result});
  }catch(e){reply(403,{ok:false,error:/^[A-Z0-9_]+$/.test(e?.message??'')?e.message:'PROD_MEMORY_RPC_DENIED'})}});
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return Object.freeze({capability:()=>({schema:'vi-production-memory-admission/1',port:server.address().port,key,guardianPid:process.pid}),close:()=>new Promise((ok,err)=>server.close(e=>e?err(e):ok()))});
}
