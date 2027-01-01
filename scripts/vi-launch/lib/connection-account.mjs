// Production account route: delegate OAuth, callback and grant storage to pinned DSH.
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const fail=()=>{throw Error('VI_ACCOUNT_CONNECTION_UNAVAILABLE')};
const need=v=>{if(!v)fail()};
const metadata=()=>({version:'0.1.0',locale:'zh-CN',timezoneOffsetSeconds:-new Date().getTimezoneOffset()*60});
function authorizeUrl(value){const u=new URL(value);need(u.protocol==='https:'&&u.origin==='https://platform.deepseek.com'&&u.pathname==='/dsh/authorize'&&!u.username&&!u.password&&!u.hash);return u.href}
export async function openOfficialBrowser(url){const target=authorizeUrl(url);const exe=process.env.SystemRoot+'\\System32\\rundll32.exe';await new Promise((resolve,reject)=>{const ch=spawn(exe,['url.dll,FileProtocolHandler',target],{windowsHide:true,stdio:'ignore'});ch.once('spawn',resolve);ch.once('error',reject);ch.unref()})}
export async function connectAccount({client,origin,model,ask,waitForUser,checkCatalog,autoResume=false,onStage=()=>{},cancelled=()=>false,openBrowser=openOfficialBrowser,pause=delay,now=Date.now}){
 const clientMeta=metadata(),rpc=async(method,args={})=>{const v=await client.rpc(method,args,{signal:AbortSignal.timeout(15000)});need(v!==undefined&&!(v instanceof Error)&&!v?.code);return v};
 const state=()=>rpc('account/getState'), cancel=async id=>{if(id)await rpc('account/cancelSignIn',{attemptId:id})};
 const ready=async()=>{const s=await state();if(s.status!=='credential-stored')return false;const p=await rpc('account/getProfile',{client:clientMeta});if(p?.status!=='ready')return false;return await checkCatalog()===true};
 let id=null;
 try{
  need(model.provider==='deepseek-account'&&['deepseek-flash','deepseek-v4-pro'].includes(model.model));const u=new URL(origin);need(u.protocol==='http:'&&u.hostname==='127.0.0.1'&&u.port&&u.pathname==='/'&&!u.search&&!u.hash);
  const providers=await rpc('llm/listProviders');need(providers.filter(x=>x.id===model.provider).length===1);
  if(cancelled())fail();if(await ready())return true;
  if((await state()).status==='credential-stored')fail(); // a failed profile cannot be represented as success or silently replaced
  const choice=await ask();need(choice?.consent===true&&choice?.method==='account'&&!cancelled());onStage('connecting');
  let s=await rpc('account/startSignIn',{client:clientMeta,callbackOrigin:u.origin,loginSource:autoResume?'web':'desktop'});id=s.attempt?.id;need(typeof id==='string'&&id.length<=128);
  const deadline=now()+180000;while(now()<deadline&&s.attempt?.id===id&&s.attempt.phase==='initializing'&&!cancelled()){await pause(250);s=await state()}
  need(!cancelled()&&s.attempt?.id===id&&s.attempt.phase==='waiting-browser'&&s.attempt.authorizeUrl);onStage('browser');await openBrowser(authorizeUrl(s.attempt.authorizeUrl));
  if(!autoResume){const confirmation=await waitForUser();if(confirmation?.consent!==true||confirmation.method!=='account-complete'){await cancel(id);id=null;fail()}}
  while(now()<deadline&&!cancelled()){s=await state();if(s.status==='credential-stored'&&s.attempt?.id===id&&s.attempt.phase==='succeeded'){onStage('verifying');need(await ready()&&!cancelled());id=null;return true}if(s.attempt?.id!==id||['failed','cancelled','expired'].includes(s.attempt?.phase))fail();await pause(350)}
  fail();
 }catch{if(id)try{await cancel(id)}catch{}throw Error('VI_ACCOUNT_CONNECTION_UNAVAILABLE')}
}
