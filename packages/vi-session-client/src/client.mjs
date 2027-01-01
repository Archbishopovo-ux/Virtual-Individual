import {createHash,randomUUID} from 'node:crypto';
import {
  REMOTE_STREAM_MUX_PATH,RPC_CHANNEL,RemoteFailure,cookieHeaderFrom,endpointOf,makeClientRequest,makeOpen,
  parseServerFrame,parseServerResponse,
} from './wire.mjs';

/**
 * Thin standalone client for the DSH session protocol already implemented by the installed Host.
 * It never creates a session store, memory writer, persona copy or Agent loop; every call lands on
 * the official gateway endpoints (`session/list`, `session/events`, `session/follow`, `session/prompt`,
 * `session/cancel`, `session/attachment`, `session/create`).
 *
 * Provenance (installed DSH 44.7.0, app.asar):
 * - auth URL `http://127.0.0.1:<port>/?token=...` and 303+cookie probe: packages/vi-desktop/src/host.mjs
 * - unary POST `/api/<endpoint>` with client-request/server-response and rpcId: dsh-client-connection/lib/client.browser.js
 * - WS `/api/remote.mux` open/item/end/error frames: dsh-api-gateway/lib/types/stream-protocol.js
 * - follow snapshot/assistant-stream/entry frames and page throughSeq: dsh-api-session-controller/lib/types/client/transport.js
 */

const defaultFetch=(input,init)=>globalThis.fetch(input,init);
const isRecord=v=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const nonEmpty=v=>typeof v==='string'&&v.length>0;
const loopbackOnly=url=>{
  const host=url.hostname;
  if(host==='localhost'||host==='[::1]')return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(host);
};

/**
 * Argument descriptor actually enforced by the installed Host.
 * Measured, not assumed (`scripts/vi-host/probe-endpoint-descriptors.mjs`,
 * `probe-page-shape.mjs`): the wrapper field name is per-endpoint and inconsistent.
 *
 *   session/list      -> { _request: {} }                (bare {} => "missing _request")
 *   session/events      -> { request: { address, throughSeq } }  (throughSeq is REQUIRED;
 *                        address alone, or `_request`, fails boundary validation)
 *   session/prompt    -> { request: { ... } }
 *   session/cancel    -> { request: { sessionId } }
 *   session/create    -> { request: { cwd|workspaceId, ... } }
 *   session/attachment-> { request: { sessionId, attachment } } (legacy id-only callers retained)
 *   session/follow    -> stream args { request: { address, assistantStream } }
 *   session/control   -> stream args {}                  (an `_request` here is "unexpected")
 *
 * The earlier contract shipped `args:{}` for `session/list` and a bare `{address}` for
 * `session/events`; both are rejected by a real Host, which is exactly what a synthetic
 * gateway cannot show.
 */
export const ARG_DESCRIPTOR=Object.freeze({
  LIST:'_request',PAGE:'request',PROMPT:'request',CANCEL:'request',CREATE:'request',ATTACHMENT:'request',FOLLOW:'request',CONTROL:null,
});
const wrap=(field,body)=>field===null?body:{[field]:body};

/** Create one client bound to an already-running Host origin. `token` is the `?token=` value from the Host URL. */
export function createAlphaSessionClient({origin,token,cookie,fetchImpl,WebSocketImpl,signal}={}){
  if(!(fetchImpl??defaultFetch))throw Error('CLIENT_FETCH_MISSING');
  const base=new URL(origin);
  if(base.protocol!=='http:'&&base.protocol!=='https:')throw Error('CLIENT_ORIGIN_INVALID');
  if(!loopbackOnly(base))throw Error('CLIENT_LOOPBACK_REQUIRED');
  const send=fetchImpl??defaultFetch;
  let sessionCookie=cookie??'';

  const headers=extra=>({...(sessionCookie?{cookie:sessionCookie}:{}),...extra});
  const urlOf=endpoint=>`${base.origin}${RPC_CHANNEL}/${endpoint}`;

  /** Exchange the Host token for whatever cookie the official login sets. */
  async function authenticate(){
    if(!token)throw Error('CLIENT_TOKEN_MISSING');
    const url=new URL('/',base);url.searchParams.set('token',token);
    const response=await send(url.href,{method:'GET',redirect:'manual'});
    const captured=cookieHeaderFrom(response);
    if(captured)sessionCookie=captured;
    return {status:response.status,cookie:sessionCookie,redirected:response.status===303};
  }

  async function rpc(endpoint,args={},{signal:callSignal}={}){
    const rpcId=randomUUID(),message=makeClientRequest(rpcId,endpoint,{args});
    const response=await send(urlOf(endpoint),{method:'POST',headers:headers({'content-type':'application/json'}),body:JSON.stringify(message),
      ...(callSignal===undefined?{}:{signal:callSignal})});
    if(!response.ok)throw new RemoteFailure('transport/http',`HTTP ${response.status} for ${RPC_CHANNEL}/${endpoint}`,{status:response.status});
    const parsed=parseServerResponse(await response.json());
    if(parsed.rpcId!==rpcId)throw new RemoteFailure('transport/rpc-id-mismatch',`rpcId mismatch for ${endpoint}`,{sent:rpcId,got:parsed.rpcId});
    if(!parsed.ok)return parsed.error;
    return parsed.value;
  }

  /** Open one official Remote stream. Frames are decoded with the same validator the Host uses. */
  function openStream(endpoint,args={},options={}){
    const createSocket=options.createSocket;
    const WebSocketCtor=options.WebSocketImpl??WebSocketImpl??globalThis.WebSocket;
    // Two carriers, one code path: a `createSocket(url)` factory (used to carry the
    // session cookie — Node's built-in WebSocket cannot set that header and the Host
    // answers 401 before any frame) or a browser-style constructor.
    if(typeof createSocket!=='function'&&typeof WebSocketCtor!=='function')throw Error('CLIENT_WEBSOCKET_MISSING');
    const wsUrl=new URL(REMOTE_STREAM_MUX_PATH,base);wsUrl.protocol=wsUrl.protocol==='https:'?'wss:':'ws:';
    const streamId=randomUUID();
    const socket=typeof createSocket==='function'
      ? createSocket(wsUrl.href)
      : new WebSocketCtor(wsUrl.href,options.protocols??undefined);
    const queue=[],waiters=[];
    let closed=false,failure=null,ended=false;
    const wake=()=>{for(const waiter of waiters.splice(0))waiter();};
    socket.onopen=()=>socket.send(JSON.stringify(makeOpen(streamId,endpoint,{args})));
    socket.onmessage=event=>{
      let frame;
      try{frame=parseServerFrame(JSON.parse(String(event.data)));}catch(error){failure=error;closed=true;wake();return;}
      if(frame.streamId!==streamId)return;
      if(frame.type==='end'){ended=true;closed=true;}
      else if(frame.type==='error'){failure=frame.error;closed=true;}
      else queue.push(frame.value);
      wake();
    };
    socket.onerror=event=>{
      if(closed)return;
      // An unauthenticated upgrade is answered with plain HTTP (401/403/409) instead of
      // a 101, so the status code is the whole diagnosis. Reporting it as a generic
      // socket error would send the caller looking for a network fault.
      const status=event&&typeof event==='object'?event.status:undefined;
      failure=status===undefined
        ?new RemoteFailure('transport/socket','websocket error',{})
        :new RemoteFailure('transport/upgrade-refused',`socket upgrade refused with HTTP ${String(status)}`,{status});
      closed=true;wake();
    };
    socket.onclose=()=>{if(!ended&&!failure)failure=new RemoteFailure('transport/closed','stream closed before end',{});closed=true;wake();};
    const close=()=>{try{if(socket.readyState===1)socket.send(JSON.stringify({type:'cancel',streamId}));}catch{}try{socket.close();}catch{}};
    return {
      streamId,
      close,
      async next(){
        for(;;){
          if(queue.length)return {done:false,value:queue.shift()};
          if(failure)throw failure;
          if(closed)return {done:true,value:undefined};
          await new Promise(resolve=>waiters.push(resolve));
        }
      },
      [Symbol.asyncIterator](){return this;},
    };
  }

  const sessionAddress=sessionId=>({kind:'session',sessionId});

  return {
    origin:base.origin,
    authenticate,
    rpc,
    openStream,
    /**
     * Official contract `session/list`. A typed failure is thrown, not flattened into `[]`: an empty
     * array is a fact about the store, and a shell that reads an auth/transport refusal as "no
     * sessions" retries the wrong thing and never says what happened.
     */
    async listSessions({signal}={}){
      const value=await rpc('session/list',wrap(ARG_DESCRIPTOR.LIST,{}),{signal});
      if(value instanceof RemoteFailure)throw value;
      if(!isRecord(value)||!Array.isArray(value.items))throw new RemoteFailure('transport/malformed','session/list answered without an items array',{});
      return value.items;
    },
    /**
     * Official contract `session/events`. `throughSeq` is mandatory on the real Host even
     * though it reads like an optional repair cursor: omitting it fails boundary
     * validation before the session is even looked up. `0` asks for the page from the
     * beginning.
     */
    async readPage({sessionId,throughSeq=0,maxMessages,turnWindow},{signal}={}){
      if(!sessionId)throw Error('SESSION_ID_REQUIRED');
      if(!Number.isInteger(throughSeq)||throughSeq<0)throw Error('SESSION_THROUGH_SEQ_INVALID');
      const body={address:sessionAddress(sessionId),throughSeq,...(maxMessages===undefined?{}:{maxMessages}),...(turnWindow===undefined?{}:{turnWindow})};
      return rpc('session/events',wrap(ARG_DESCRIPTOR.PAGE,body),{signal});
    },
    /** Official contract `session/follow`; `assistantStream:true` gives the running-state baseline + revisions. */
    follow({sessionId,maxMessages,turnWindow,WebSocketImpl:Impl}={}){
      if(!sessionId)throw Error('SESSION_ID_REQUIRED');
      return openStream('session/follow',wrap(ARG_DESCRIPTOR.FOLLOW,{address:sessionAddress(sessionId),assistantStream:true,
        ...(maxMessages===undefined?{}:{maxMessages}),...(turnWindow===undefined?{}:{turnWindow})}),{WebSocketImpl:Impl});
    },
    /** Official contract `session/control`: Host-wide list/running-state stream. Takes no wrapper. */
    control({WebSocketImpl:Impl}={}){return openStream('session/control',wrap(ARG_DESCRIPTOR.CONTROL,{}),{WebSocketImpl:Impl});},
    /** Official contract `session/prompt`. `requestId` is the dedupe identity; keep it stable across retries. */
    prompt({sessionId,requestId,content,mode='queue',clientTimeZone=Intl.DateTimeFormat().resolvedOptions().timeZone},{signal}={}){
      if(!sessionId||!Array.isArray(content)||content.length===0)throw Error('PROMPT_INPUT_INVALID');
      return rpc('session/prompt',wrap(ARG_DESCRIPTOR.PROMPT,{requestId:requestId??randomUUID(),sessionId,mode,content,clientTimeZone}),{signal});
    },
    /** Official contract `session/cancel`. */
    cancel({sessionId},{signal}={}){
      if(!sessionId)throw Error('SESSION_ID_REQUIRED');
      return rpc('session/cancel',wrap(ARG_DESCRIPTOR.CANCEL,{sessionId}),{signal});
    },
    /** Official contract `session/attachment` (authenticated media bytes, base64 on the wire). */
    async attachment({sessionId,attachmentId,attachment},{signal}={}){
      if(!sessionId||(!attachmentId&&!isRecord(attachment)))throw Error('ATTACHMENT_INPUT_INVALID');
      if(attachment!==undefined&&(!isRecord(attachment)||typeof attachment.attachmentId!=='string'||!attachment.attachmentId))throw Error('ATTACHMENT_REFERENCE_INVALID');
      if(attachment&&attachmentId&&attachment.attachmentId!==attachmentId)throw Error('ATTACHMENT_REFERENCE_MISMATCH');
      const body=attachment?{sessionId,attachment}:{sessionId,attachmentId};
      const value=await rpc('session/attachment',wrap(ARG_DESCRIPTOR.ATTACHMENT,body),{signal});
      if(!isRecord(value)||typeof value.data!=='string')throw new RemoteFailure('attachment/invalid','attachment payload is not base64 data',{});
      return {attachment:value.attachment,bytes:Uint8Array.from(Buffer.from(value.data,'base64')),sha256:createHash('sha256').update(Buffer.from(value.data,'base64')).digest('hex')};
    },
    /** Official contract `session/create`; preset/agent attribution stays Host-owned. */
    create({workspaceId,cwd,sessionId,agentPreset}={},{signal}={}){
      const args=workspaceId!==undefined?{workspaceId}:{cwd};
      if(!args.cwd&&!args.workspaceId)throw Error('CREATE_TARGET_REQUIRED');
      if(sessionId!==undefined)args.sessionId=sessionId;
      if(agentPreset!==undefined)args.agentPreset=agentPreset;
      return rpc('session/create',wrap(ARG_DESCRIPTOR.CREATE,args),{signal});
    },
    /**
     * Open the Gateway's forwarded-event stream (`$events`, empty args).
     * First frame is `{type:'ready',clientId,host}`; waterfall requests follow, each identified
     * by `eventId`. Host requires a `principal:owner` peer admitted with `interactions=answer`.
     */
    openEvents(options={}){return openStream('$events',wrap(null,{}),options);},
    /** Settle one forwarded waterfall request with a structured answer batch. */
    answerQuestion({clientId,eventId,answers}={},{signal}={}){
      if(!nonEmpty(clientId)||!nonEmpty(eventId))throw Error('QUESTION_TARGET_REQUIRED');
      if(!Array.isArray(answers)||answers.length===0)throw Error('QUESTION_ANSWERS_REQUIRED');
      // `rpc` already wraps the body as `{args: body}` — the gateway wants exactly that one layer.
      return rpc('$events/result',{clientId,eventId,outcome:{kind:'result',value:{answers}}},{signal});
    },
    /** Decline one forwarded request so another answerer may take it. */
    delegateQuestion({clientId,eventId}={},{signal}={}){
      if(!nonEmpty(clientId)||!nonEmpty(eventId))throw Error('QUESTION_TARGET_REQUIRED');
      return rpc('$events/result',{clientId,eventId,outcome:{kind:'next'}},{signal});
    },
    /**
     * Reject one forwarded request with a wire-preserved UserQuestionError.
     * `ASK_CANCELLED` makes the blocked `ask_user_question` call return an error result, which
     * unblocks the turn; it does not fabricate an answer.
     */
    rejectQuestion({clientId,eventId,code='ASK_CANCELLED',message='the user cancelled ask_user_question'}={},{signal}={}){
      if(!nonEmpty(clientId)||!nonEmpty(eventId))throw Error('QUESTION_TARGET_REQUIRED');
      return rpc('$events/result',{clientId,eventId,outcome:{kind:'rejected',error:{name:'UserQuestionError',message,code}}},{signal});
    },
    get cookie(){return sessionCookie;},
  };
}

export {RemoteFailure,endpointOf};
