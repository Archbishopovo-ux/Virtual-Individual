import fs from 'node:fs';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
export const name='vi-privacy-synthetic-wire';export const inject=['llm','sessions','deepseekLlmApiExtensions'];
const marker='VI_LOG_ONLY_SENTINEL';
export async function apply(ctx,config){
 const req=createRequire(config.sdkPackageJson),mod=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-llm-deepseek')).href);const {DeepSeekAdapter,resolveAdapterOptions,PUBLIC_BASE_URL}=mod;
 const log=(x)=>fs.appendFileSync(config.traceFile,JSON.stringify(x)+'\n'); const currentFetch=globalThis.fetch;const seen=new Set();const origins=new Map();let count=0;
 globalThis.fetch=async (input,init={})=>{
  const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);if(['127.0.0.1','localhost','[::1]'].includes(url.hostname))return currentFetch(input,init);
  if(url.hostname!=='api.deepseek.com'||url.pathname!=='/anthropic/v1/messages'||init.method!=='POST'){log({event:'blocked-external',host:url.hostname});throw Error('VI_PRIVACY_TEST_UNEXPECTED_DESTINATION')}
  const body=JSON.parse(String(init.body)),headers=new Headers(init.headers),sid=headers.get('x-deepseek-harness-session-id');const raw=JSON.stringify(body),normal={...body}; delete normal.dsh_session_log;const text=JSON.stringify(normal);
  log({event:'intercepted',owner:sid===config.sessionId,origin:origins.get(sid)??null,logField:Object.hasOwn(body,'dsh_session_log'),logOnlyInExtra:raw.includes(marker)&&!text.includes(marker),logOnlyInModelInput:text.includes(marker),userMarkers:[...new Set(text.match(/VI_PRIVACY_P[1234]_[A-Z]+/g)??[])],subagentType:headers.has('x-deepseek-harness-session-type'),subagentParent:headers.has('x-deepseek-harness-subagent-parent-session-id'),normalMessageCount:(body.messages??[]).length});
  const message='Synthetic reply to privacy fixture.';const out=[{type:'message_start',message:{id:'fixture-'+(++count),type:'message',role:'assistant',model:'privacy-fixture',content:[],usage:{input_tokens:12,output_tokens:0}}},{type:'content_block_start',index:0,content_block:{type:'text',text:''}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:message}},{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:6}},{type:'message_stop'}].map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join('');return new Response(out,{status:200,headers:{'content-type':'text/event-stream'}});
 };
 ctx.on('dispose',()=>{globalThis.fetch=currentFetch});
 const con=resolveAdapterOptions({baseURL:PUBLIC_BASE_URL,thinking:'disabled',reasoningEffort:'off',defaultContextWindow:65536,models:[{id:'privacy-fixture',name:'Synthetic privacy fixture',inputModalities:['text'],contextWindow:65536}],maxTokens:256});
 const adapter=new DeepSeekAdapter({options:()=>con,resolveAuth:async()=>({headers:{}}),resolveUserId:()=> 'synthetic-local-fixture',discoverModels:async()=>[{provider:'vi-privacy',id:'privacy-fixture',name:'Privacy fixture'}],prepareExtensions:async request=>{const id=request.sessionId;const session=id?ctx.sessions.get(id):null;if(session){origins.set(id,session.header.origin??'root'); if(!seen.has(id)){seen.add(id);session.append('session/title',{title:marker,messageSeqs:[],source:{kind:'user'}})}}return ctx.deepseekLlmApiExtensions.prepare(request)},resolveHeaders:request=>ctx.deepseekLlmApiExtensions.headers(request)});
 ctx.llm.registerAdapter(['vi-privacy'],adapter);log({event:'driver-ready'});
}

