/**
 * Worker side of the synchronous core channel: plain HTTP only.
 * It imports no core business module, so nothing is assembled outside the core process.
 */
import {parentPort,workerData} from 'node:worker_threads';
import {STATUS_CONTENT,STATUS_OK,STATUS_TRANSPORT,exchangeFrom,publishExchange} from './core-client-protocol.mjs';

const exchange=exchangeFrom(workerData?.sab);

async function transport({seq,port,token,turn,inputText,sessionId,cognitiveView,delegateImage,principalDigest,timeoutMs}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const request={turn,inputText,...(delegateImage===true?{delegateImage:true}:{}),...(typeof sessionId==='string'?{sessionId}:{}),...(typeof principalDigest==='string'&&principalDigest?{principalDigest}:{}),...(cognitiveView?{cognitiveView}:{})};
    let requestBody=JSON.stringify(request);
    if(Buffer.byteLength(requestBody,'utf8')>65536&&cognitiveView){delete request.cognitiveView;requestBody=JSON.stringify(request);}
    const response=await fetch(`http://127.0.0.1:${port}/assemble`,{
      method:'POST',signal:controller.signal,
      headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
      body:requestBody,
    });
    const raw=await response.text();
    let body=null;
    try{body=JSON.parse(raw);}catch{/* non-JSON answers are a transport failure, not content */}
    if(response.status===200&&typeof body?.text==='string'){
      publishExchange(exchange,seq,STATUS_OK,{text:body.text,metadata:body.metadata??null});
      return;
    }
    if(response.status===422&&typeof body?.error?.code==='string'){
      publishExchange(exchange,seq,STATUS_CONTENT,{code:body.error.code});
      return;
    }
    // Keep the core's own code when it is a whitelisted one, so the degraded receipt names the
    // real cause (CORE_REQUEST_INPUT, CORE_BODY_TOO_LARGE, ...) instead of a bare HTTP status.
    const coreCode=typeof body?.error?.code==='string'&&/^CORE_[A-Z_]+$/.test(body.error.code)?body.error.code:null;
    publishExchange(exchange,seq,STATUS_TRANSPORT,
      {code:response.status===401?'CORE_UNAUTHORIZED':coreCode??`CORE_HTTP_${response.status}`});
  }catch(error){
    publishExchange(exchange,seq,STATUS_TRANSPORT,{code:error?.name==='AbortError'?'CORE_TIMEOUT':'CORE_UNREACHABLE'});
  }finally{clearTimeout(timer);}
}

parentPort.on('message',request=>{
  transport(request).catch(()=>{publishExchange(exchange,request?.seq,STATUS_TRANSPORT,{code:'CORE_WORKER_CRASH'});});
});
