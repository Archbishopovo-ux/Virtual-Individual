/**
 * Synchronous client for the standalone core process.
 *
 * `systemPrompt.section` must return text synchronously and the claimed input is usable in the
 * same tick, so this blocks the caller on `Atomics.wait` while a worker performs one plain HTTP
 * call. It reads no state file and probes nothing at construction; the first section call reads
 * the core host state, and a transport failure refreshes it once (the core may have restarted
 * with a new port/token).
 *
 * Error surface: 422 + code stays a content error (the bridge rethrows it); anything else is
 * degradation, never a silent wrong persona.
 */
import {readFileSync} from 'node:fs';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {createExchange,readExchange,SEQ,STATUS} from './core-client-protocol.mjs';

/** Same location core-service.mjs writes; duplicated on purpose: the bridge shares no core module. */
const CORE_STATE_FILE=fileURLToPath(new URL('../../../.local-run/vi-core/host-state.json',import.meta.url));
const CORE_STATE_SCHEMA='vi-core-host-state/1';
const DEFAULT_TIMEOUT_MS=400;
const HARD_CAP_MS=1200;
const MIN_TIMEOUT_MS=50;
/** Only a dead endpoint or a rotated token is worth a state re-read; a timeout is not retried. */
const REFRESH_REASONS=new Set(['CORE_UNREACHABLE','CORE_UNAUTHORIZED']);
const WORKER_URL=new URL('./core-client-worker.mjs',import.meta.url);

function readState(file){
  try{
    const value=JSON.parse(readFileSync(file,'utf8'));
    if(!value||value.schema!==CORE_STATE_SCHEMA)return null;
    if(!Number.isInteger(value.port)||value.port<1||value.port>65535)return null;
    if(typeof value.token!=='string'||!value.token)return null;
    return {port:value.port,token:value.token};
  }catch{return null;}
}

export function createCoreClient({stateFile=CORE_STATE_FILE,timeoutMs=DEFAULT_TIMEOUT_MS}={}){
  const file=typeof stateFile==='string'&&stateFile?stateFile:CORE_STATE_FILE;
  const timeout=Math.max(MIN_TIMEOUT_MS,Math.min(Number.isSafeInteger(timeoutMs)?timeoutMs:DEFAULT_TIMEOUT_MS,HARD_CAP_MS));
  const exchange=createExchange();
  let worker=null,closed=false,seq=0,state=null;

  const degraded=reason=>({ok:false,kind:'transport',reason});

  const ensureWorker=()=>{
    if(worker)return worker;
    let next;
    try{next=new Worker(WORKER_URL,{workerData:{sab:exchange.sab}});}
    catch{return null;}
    // A crashed worker is detected here on the next call and rebuilt; the call it interrupted
    // reports CORE_TIMEOUT because the main thread is blocked in Atomics.wait when it dies.
    next.on('error',()=>{if(worker===next)worker=null;});
    next.on('exit',()=>{if(worker===next)worker=null;});
    next.unref();
    worker=next;
    return next;
  };

  function call(body,budget){
    const active=ensureWorker();
    if(!active)return degraded('CORE_WORKER_CRASH');
    seq+=1;
    const current=seq;
    Atomics.store(exchange.control,SEQ,current);
    Atomics.store(exchange.control,STATUS,0);
    try{
      active.postMessage({seq:current,port:body.port,token:body.token,turn:body.turn,inputText:body.inputText,sessionId:body.sessionId,cognitiveView:body.cognitiveView,delegateImage:body.delegateImage,principalDigest:body.principalDigest,timeoutMs:budget});
    }catch{
      worker=null;
      return degraded('CORE_WORKER_CRASH');
    }
    // `Atomics.wait` may wake for a notify that is not ours, and a very fast answer can be
    // published before the first wait; re-check the seq under a deadline instead of trusting
    // one return value.
    const deadline=Date.now()+budget;
    while(true){
      const published=Atomics.load(exchange.control,SEQ);
      if(published===current+1)return readExchange(exchange,current)??degraded('CORE_RESPONSE_INVALID');
      if(published!==current)return degraded('CORE_RESPONSE_INVALID');
      const remaining=deadline-Date.now();
      if(remaining<=0)return degraded('CORE_TIMEOUT');
      Atomics.wait(exchange.control,SEQ,current,remaining);
    }
  }

  async function postAction(pathName,body,kind,fallback){
    if(closed)return degraded('CORE_CLIENT_CLOSED');
    if(!Number.isSafeInteger(body?.turn)||body.turn<1||typeof body?.sessionId!=='string'||!body.sessionId)return degraded('CORE_REQUEST_SESSION');
    if(body.principalDigest!==undefined&&body.principalDigest!==null&&typeof body.principalDigest!=='string')return degraded('CORE_REQUEST_PRINCIPAL');
    let current=state??(state=readState(file));
    if(!current)return degraded('CORE_STATE_UNAVAILABLE');
    let last=null;
    const timeoutMs=Math.min(400,timeout);
    const payload={turn:body.turn,sessionId:body.sessionId};
    if(typeof body.principalDigest==='string'&&body.principalDigest)payload.principalDigest=body.principalDigest;
    if(body.candidate!==undefined)payload.candidate=body.candidate;
    if(typeof body.projectionSha256==='string'&&body.projectionSha256)payload.projectionSha256=body.projectionSha256;
    for(let attempt=0;attempt<2;attempt++){
      try{
        const response=await fetch(`http://127.0.0.1:${current.port}${pathName}`,{
          method:'POST',
          headers:{'authorization':`Bearer ${current.token}`,'content-type':'application/json'},
          body:JSON.stringify(payload),
          signal:AbortSignal.timeout(timeoutMs),
        });
        let data=null;try{data=await response.json();}catch{}
        if(response.status===401){last=degraded('CORE_UNAUTHORIZED');state=readState(file);if(!state)return degraded('CORE_STATE_UNAVAILABLE');current=state;continue;}
        if(response.ok){const result={ok:true,kind,decision:data?.decision??null,status:response.status};if(kind==='complete')result.committed=data?.committed===true;if(kind==='attest')result.attested=data?.attested===true;return result;}
        return {ok:false,kind:'transport',reason:data?.error?.code??`CORE_HTTP_${response.status}`,status:response.status};
      }catch(error){
        const timedOut=error?.name==='TimeoutError'||error?.name==='AbortError';
        return {...degraded(timedOut?'CORE_TIMEOUT':'CORE_UNREACHABLE'),timeoutMs,status:null};
      }
    }
    return last??degraded(fallback);
  }

  async function cancel({turn,sessionId,principalDigest}={}){
    return postAction('/cancel',{turn,sessionId,principalDigest},'cancel','CORE_CANCEL_FAILED');
  }

  async function attest({turn,sessionId,candidate,principalDigest,projectionSha256}={}){
    if(closed)return degraded('CORE_CLIENT_CLOSED');
    if(typeof candidate!=='string'||!candidate.trim()||Buffer.byteLength(candidate,'utf8')>32768)return degraded('CORE_REQUEST_CANDIDATE');
    if(typeof projectionSha256!=='string'||!/^[0-9a-f]{64}$/.test(projectionSha256))return degraded('CORE_REQUEST_PROJECTION');
    return postAction('/attest',{turn,sessionId,candidate,principalDigest,projectionSha256},'attest','CORE_ATTEST_FAILED');
  }

  async function complete({turn,sessionId,candidate,principalDigest}={}){
    if(closed)return degraded('CORE_CLIENT_CLOSED');
    if(typeof candidate!=='string'||!candidate.trim()||Buffer.byteLength(candidate,'utf8')>32768)return degraded('CORE_REQUEST_CANDIDATE');
    return postAction('/complete',{turn,sessionId,candidate,principalDigest},'complete','CORE_COMPLETE_FAILED');
  }

  async function revoke({turn,sessionId,principalDigest}={}){
    return postAction('/revoke',{turn,sessionId,principalDigest},'revoke','CORE_REVOKE_FAILED');
  }

  return {
    stateFile:file,
    cancel,
    attest,
    complete,
    revoke,
    assemble({turn=1,inputText='',sessionId=null,cognitiveView=null,delegateImage=false,principalDigest=null}={}){
      if(closed)return degraded('CORE_CLIENT_CLOSED');
      if(typeof inputText!=='string')return degraded('CORE_REQUEST_INPUT');
      if(sessionId!==null&&typeof sessionId!=='string')return degraded('CORE_REQUEST_SESSION');
      if(principalDigest!==null&&typeof principalDigest!=='string')return degraded('CORE_REQUEST_PRINCIPAL');
      try{if(cognitiveView){const data=JSON.stringify(cognitiveView);cognitiveView=Buffer.byteLength(data,'utf8')<=16384?JSON.parse(data):null;}}catch{cognitiveView=null;}
      let current=state??(state=readState(file));
      if(!current)return degraded('CORE_STATE_UNAVAILABLE');
      const started=Date.now();
      let refreshed=false,last=null;
      while(true){
        const remaining=HARD_CAP_MS-(Date.now()-started);
        if(remaining<=0)return last??degraded('CORE_TIMEOUT');
        const result=call({port:current.port,token:current.token,turn,inputText,sessionId,cognitiveView,delegateImage,principalDigest},
          Math.max(MIN_TIMEOUT_MS,Math.min(timeout,remaining)));
        if(result.ok||result.kind==='content')return result;
        last=result;
        if(refreshed||!REFRESH_REASONS.has(result.reason))return result;
        refreshed=true;
        current=readState(file);
        state=current;
        if(!current)return degraded('CORE_STATE_UNAVAILABLE');
      }
    },
    close(){
      if(closed)return;
      closed=true;
      const active=worker;
      worker=null;
      if(active)active.terminate();
    },
  };
}
