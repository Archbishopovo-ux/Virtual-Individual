/**
 * Shared memory layout between the synchronous client (main thread) and its worker.
 *
 * Header: [seq, status, code, len, meta]
 *   seq    the request this answer belongs to; the worker only publishes when it still owns it
 *   status STATUS_OK | STATUS_CONTENT | STATUS_TRANSPORT
 *   code   byte length of the error code (e.g. DATA_UNAVAILABLE) or the transport reason
 *   len    byte length of the projected text
 *   meta   byte length of the metadata JSON
 * Bodies follow the header: text, then code, then metadata.
 *
 * The worker never reads state files or probes the core; it only carries an HTTP answer.
 */
export const STATUS_OK=1;
export const STATUS_CONTENT=2;
export const STATUS_TRANSPORT=3;

const HEADER_INTS=5;
export const SEQ=0,STATUS=1,CODE=2,LEN=3,META=4;
const TEXT_BYTES=128*1024;
const CODE_BYTES=256;
const META_BYTES=8*1024;
const HEADER_BYTES=HEADER_INTS*4;
const TEXT_OFFSET=HEADER_BYTES;
const CODE_OFFSET=TEXT_OFFSET+TEXT_BYTES;
const META_OFFSET=CODE_OFFSET+CODE_BYTES;
const TOTAL_BYTES=META_OFFSET+META_BYTES;

const encode=value=>new TextEncoder().encode(value);
const decode=(bytes,length)=>new TextDecoder().decode(bytes.subarray(0,length));

export function exchangeFrom(sab){
  if(!(sab instanceof SharedArrayBuffer)||sab.byteLength<TOTAL_BYTES)throw Error('CORE_SAB_INVALID');
  return {sab,control:new Int32Array(sab,0,HEADER_INTS),
    text:new Uint8Array(sab,TEXT_OFFSET,TEXT_BYTES),
    code:new Uint8Array(sab,CODE_OFFSET,CODE_BYTES),
    meta:new Uint8Array(sab,META_OFFSET,META_BYTES)};
}

export function createExchange(){return exchangeFrom(new SharedArrayBuffer(TOTAL_BYTES));}

/** Publish one answer; a late answer whose seq no longer owns the buffer is dropped, never forced in. */
export function publishExchange(exchange,seq,status,{code='',text='',metadata=null}={}){
  const control=exchange.control;
  const codeBytes=encode(code),textBytes=encode(text);
  const metaBytes=metadata===null?null:encode(JSON.stringify(metadata));
  if(textBytes.length>TEXT_BYTES||codeBytes.length>CODE_BYTES||(metaBytes&&metaBytes.length>META_BYTES)){
    return publishExchange(exchange,seq,STATUS_TRANSPORT,{code:'CORE_PAYLOAD_OVERFLOW'});
  }
  // A newer request may already own the buffer; do not clobber it.
  if(Atomics.load(control,SEQ)!==seq)return false;
  // Claim the slot before writing the body: once seq -> seq+1 lands, this answer owns the
  // payload until it is published, so a stale writer can never race a newer reader.
  if(Atomics.compareExchange(control,SEQ,seq,seq+1)!==seq)return false;
  Atomics.store(control,META,metaBytes?metaBytes.length:0);
  Atomics.store(control,LEN,textBytes.length);
  Atomics.store(control,CODE,codeBytes.length);
  exchange.text.set(textBytes);
  exchange.code.set(codeBytes);
  if(metaBytes)exchange.meta.set(metaBytes);
  Atomics.store(control,STATUS,status);
  Atomics.notify(control,SEQ);
  return true;
}

export function readExchange(exchange,seq){
  const control=exchange.control;
  if(Atomics.load(control,SEQ)!==seq+1)return null;
  const status=control[STATUS],codeLength=control[CODE],textLength=control[LEN],metaLength=control[META];
  if(status===STATUS_CONTENT)return {ok:false,kind:'content',code:decode(exchange.code,codeLength)};
  if(status!==STATUS_OK)return {ok:false,kind:'transport',reason:decode(exchange.code,codeLength)||'CORE_UNAVAILABLE'};
  let metadata=null;
  if(metaLength>0){
    try{metadata=JSON.parse(decode(exchange.meta,metaLength));}
    catch{return {ok:false,kind:'transport',reason:'CORE_RESPONSE_INVALID'};}
  }
  return {ok:true,text:decode(exchange.text,textLength),metadata};
}
