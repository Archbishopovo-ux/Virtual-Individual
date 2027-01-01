// Opt-in generic VI owner task producer. DSH is the job scheduler and child owner.
// The worker preset/options are explicit local deployment choices, never model input.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {openTaskLedger} from './task-ledger.mjs';
import {createFreshSessionAuthority} from '../../../vi-continuity/src/fresh-session-authority.mjs';
export const name='vi-fresh-workbench';
export const inject=['tools','jobs','agents','sessions','sessionProjections','subagents'];
const sha=b=>createHash('sha256').update(b).digest('hex');
const str={type:'string'};
const key=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const shaFile=p=>{const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||fs.realpathSync.native(p)!==p||st.size>4096)throw Error('VI_BENCH_BINDING_FILE');return sha(fs.readFileSync(p))};
export function apply(ctx,cfg={}){
 if(cfg.enabled!==true)return;
 const {principalPath,ownerSession, trustedCwd, epoch, priorEpoch=null, workerPreset,workerAgentOptions}=cfg;
 if(workerPreset!=='vi-workbench-worker'||!key(epoch)||!path.isAbsolute(principalPath)||!path.isAbsolute(trustedCwd)||!workerAgentOptions||typeof workerAgentOptions!=='object')throw Error('VI_BENCH_CONFIG');
 const root=path.dirname(principalPath),file=path.join(root,'workbench-ledger.sqlite');
 if(fs.existsSync(file)){const st=fs.lstatSync(file);if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1||fs.realpathSync.native(file)!==file)throw Error('VI_BENCH_LEDGER_PATH')}
 const principal=shaFile(principalPath),binding=shaFile(path.join(root,'identity-sessions.json')),individual=shaFile(path.join(root,'individual.json'));
 const auth=createFreshSessionAuthority({ctx,principalPath,ownerSession,rootPreset:'vi-active',trustedCwd});
 const initial=auth.principal();if(initial.scope!=='owner')throw Error('VI_BENCH_OWNER_DENIED');
 let revoked=false,closing=false;
 const check=(agent,allowClosing=false)=>{
   const p=auth.principal();
   try{if(p.scope!=='owner'||p.epoch!==initial.epoch||shaFile(principalPath)!==principal||shaFile(path.join(root,'identity-sessions.json'))!==binding||shaFile(path.join(root,'individual.json'))!==individual)revoked=true;}catch{revoked=true}
   const state=auth.authority(agent);
   if(revoked||(!allowClosing&&closing)||state.scope!=='owner'||state.epoch!==initial.epoch)throw Error('VI_BENCH_OWNER_DENIED');
 };
 const caller=Object.freeze({owner:principal,session:ownerSession});
 const ledger=openTaskLedger({file,...caller,epoch,priorEpoch});
 const attach=ctx.jobs.attachController('vi-fresh-workbench');
 const output={schema:{type:'object',additionalProperties:false,properties:{taskId:str,state:str,revision:{type:'integer'},jobId:str,result:str,dispatch:{type:'boolean'}},required:['taskId','state','revision']},render:(_agent,v)=>[{type:'text',text:JSON.stringify(v)}]};
 const format=(t,dispatch)=>({taskId:t.id,state:t.state,revision:t.revision,...(t.job_id?{jobId:t.job_id}:{}),...(t.state==='completed'?{result:JSON.parse(t.result).text}:{}),...(dispatch!==undefined?{dispatch}:{})});
 const opts=structuredClone(workerAgentOptions);
 const running=new Map();
 const stop1=ctx.tools.register({name:'VI_background_task',description:'Submit a bounded task to the configured separate workbench. Return immediately; use the durable receipt to read it. Do not include private conversation or memory unless needed and authorized.',parameters:{type:'object',additionalProperties:false,properties:{requestKey:str,instruction:str},required:['requestKey','instruction']},output,
 async execute(args,exec){
  check(exec.agent);if(Object.keys(args).sort().join(',')!=='instruction,requestKey')throw Error('VI_BENCH_ARGS');
  const admitted=ledger.admit(caller,args.requestKey,{operation:'delegate',instruction:args.instruction});
  if(!admitted.dispatch)return format(admitted.task,false);
  const id=admitted.task.id,agent=exec.agent,controller=new AbortController();
  const jobId=ctx.jobs.start({owner:ownerSession,kind:'vi-bench',label:'VI delegated work',outputLimitBytes:65536,run(h){
   const done=Promise.resolve().then(async()=>{
    let handle,body=null,status='failed',detail='workbench failed';
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(120000)]);
    try{
     check(agent);signal.throwIfAborted();h.updateProgress('working');
     handle=await ctx.subagents.startActivation({provider:'spawn',delivery:'caller',parent:agent,agentPreset:workerPreset,agentOptions:opts,label:'vi-workbench',prompt:[{type:'text',text:'VI_WORKBENCH_TASK\n'+args.instruction}],maxDepth:1,signal});
     const result=await handle.result;signal.throwIfAborted();check(agent);
     const txt=Array.isArray(result?.output)&&result.output.every(b=>b?.type==='text'&&typeof b.text==='string')?result.output.map(b=>b.text).join(''):null;
     if(result?.stopReason!=='completed'||!txt?.trim()||txt.length>16000)throw Error('VI_BENCH_RESULT');
     body={taskId:id,revision:1,text:txt};status='completed';detail='completed';
    }catch(e){status=controller.signal.aborted?'cancelled':'failed';detail=e?.name??'Error';body=null}
    finally{if(handle)try{await handle.dispose()}catch{status='failed';body=null;detail='worker disposal failed'}}
    try{check(agent,true)}catch{status='failed';body=null;detail='owner binding revoked'}
    try{ledger.settle(caller,id,h.id,1,status,body)}catch{status='failed';body=null;detail='ledger settlement failed'}
    running.delete(id);
    return status==='completed'?{status:'completed',result:JSON.stringify(body)}:status==='cancelled'?{status:'killed',detail}:{status:'failed',detail};
   });
   running.set(id,{controller,done});
   return {done,cancel(){controller.abort()}};
  }});
  const t=ledger.bindJob(caller,id,jobId);return format(t,true);
 }});
 const stop2=ctx.tools.register({name:'VI_background_receipt',description:'Read the durable receipt of a previously accepted workbench task by request key, without consuming it.',parameters:{type:'object',additionalProperties:false,properties:{requestKey:str},required:['requestKey']},output,
 async execute(args,exec){check(exec.agent);if(Object.keys(args).join(',')!=='requestKey')throw Error('VI_BENCH_ARGS');const t=ledger.byRequest(caller,args.requestKey);if(!t)throw Error('VI_BENCH_TASK_NOT_FOUND');return format(t)}});
 ctx.effect(()=>async()=>{closing=true;stop1();stop2();for(const job of running.values())job.controller.abort();await Promise.allSettled([...running.values()].map(x=>x.done));attach();ledger.close()},'vi-fresh-workbench.dispose');
}
