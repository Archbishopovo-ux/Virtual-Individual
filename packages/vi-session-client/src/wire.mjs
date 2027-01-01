/** Wire shapes copied from the installed DSH 44.7.0 packages, not invented here.
 * Gateway: @deepseek-ai/dsh-api-gateway/lib/types/stream-protocol.js (REMOTE_STREAM_MUX_PATH, open/item/end/cancel, error).
 * Unary:  @deepseek-ai/dsh-client-connection/lib/client.browser.js (createWebConnectionRpc: POST /api/<endpoint>, client-request/server-response, rpcId correlation).
 */

export const REMOTE_STREAM_MUX_PATH='/api/remote.mux';
export const RPC_CHANNEL='/api';

/** Error carrying the official wire code/message/details triple. */
export class RemoteFailure extends Error{
  constructor(code,message,details={}){super(message||code);this.name='RemoteFailure';this.code=code;this.details=details;}
}

const isRecord=v=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const nonEmpty=v=>typeof v==='string'&&v.length>0;

/** endpoint is `${namespace}/${method}` (gateway client.lines 2077-2078). */
export function endpointOf(namespace,method){
  if(!nonEmpty(namespace)||!nonEmpty(method)||namespace.includes('/')||method.includes('/'))throw Error('ENDPOINT_INVALID');
  return `${namespace}/${method}`;
}

export function makeClientRequest(rpcId,method,payload){
  if(!nonEmpty(rpcId)||!nonEmpty(method)||!isRecord(payload))throw Error('RPC_REQUEST_INVALID');
  return {type:'client-request',rpcId,method,payload};
}

export function parseServerResponse(value){
  if(!isRecord(value)||value.type!=='server-response'||!nonEmpty(value.rpcId)||!isRecord(value.result))throw Error('RPC_RESPONSE_INVALID');
  const result=value.result;
  if(result.ok===true)return {ok:true,value:result.value,rpcId:value.rpcId};
  if(result.ok!==false||!isRecord(result.error)||!nonEmpty(result.error.code)||typeof result.error.message!=='string'||!isRecord(result.error.details))
    throw Error('RPC_RESPONSE_INVALID');
  return {ok:false,error:new RemoteFailure(result.error.code,result.error.message,result.error.details),rpcId:value.rpcId};
}

export const makeOpen=(streamId,endpoint,payload)=>{
  if(!nonEmpty(streamId)||!nonEmpty(endpoint)||!isRecord(payload))throw Error('STREAM_OPEN_INVALID');
  return {type:'open',streamId,endpoint,payload};
};
export const makeItem=(streamId,value)=>({type:'item',streamId,...(value===undefined?{}:{value})});
export const makeCancel=streamId=>({type:'cancel',streamId});
export const makeEnd=streamId=>({type:'end',streamId});

export function parseServerFrame(value){
  if(!isRecord(value)||!nonEmpty(value.streamId))throw Error('STREAM_FRAME_INVALID');
  if(value.type==='item')return {type:'item',streamId:value.streamId,value:value.value};
  if(value.type==='end')return {type:'end',streamId:value.streamId};
  if(value.type==='error'&&isRecord(value.error)&&nonEmpty(value.error.code)&&typeof value.error.message==='string')
    return {type:'error',streamId:value.streamId,error:new RemoteFailure(value.error.code,value.error.message,isRecord(value.error.details)?value.error.details:{})};
  throw Error('STREAM_FRAME_INVALID');
}

/** Capture whatever cookie the token exchange returned; names are host-owned, never assumed here. */
export function cookieHeaderFrom(response){
  const rows=typeof response.headers.getSetCookie==='function'?response.headers.getSetCookie():[];
  if(!rows.length){const single=response.headers.get('set-cookie');if(single)rows.push(single);}
  return rows.map(row=>row.split(';',1)[0].trim()).filter(Boolean).join('; ');
}
