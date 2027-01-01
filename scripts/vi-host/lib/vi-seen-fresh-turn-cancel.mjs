import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
import {createFreshSessionAuthority} from '../../../packages/vi-continuity/src/fresh-session-authority.mjs';
export const name='vi-seen-fresh-turn-cancel';
export const inject=['typert','agents','sessions','sessionProjections'];
const SHA=/^[a-f0-9]{64}$/u,SID=/^session-[0-9a-f-]{36}$/u;
const reject=code=>{throw Error(code);};
const digest=b=>createHash('sha256').update(b).digest('hex');
export function freshTurnCancel(ctx,config,request,authority){
 const {root,ownerSession}=config,{sessionId,expectedTurn,principalDigest,bindingsDigest,individualDigest}=request;
 if(ctx.invocation?.peer?.principal?.kind!=='owner'||sessionId!==ownerSession||!SID.test(sessionId)||!Number.isSafeInteger(expectedTurn)||expectedTurn<1||
 ![principalDigest,bindingsDigest,individualDigest].every(x=>SHA.test(x??'')))reject('TURN_CANCEL_SCOPE_DENIED');
 const agent=ctx.agents.get(sessionId),s=agent?.session;
 function authorize(){
  const p=authority.authority(agent);
  if(p.scope!=='owner'||ctx.agents.get(sessionId)!==agent||ctx.sessions.get(sessionId)!==s)reject('TURN_CANCEL_SCOPE_DENIED');
  for(const [file,sha] of [['principal.json',principalDigest],['identity-sessions.json',bindingsDigest],['individual.json',individualDigest]]){
   const f=path.join(root,file),st=fs.lstatSync(f);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16384||fs.realpathSync.native(f)!==f||digest(fs.readFileSync(f))!==sha)reject('TURN_CANCEL_SCOPE_DENIED');
  }
 }
 authorize();
 if(agent.status!=='running')reject('TURN_CANCEL_NOT_ACTIVE');
 const b=ctx.agents.turnBoundaryOf(s);
 if(!b||!Number.isSafeInteger(b.openTurnStartSeq)||b.openTurnStartSeq<1)reject('TURN_CANCEL_NOT_ACTIVE');
 if(b.lastTurn!==expectedTurn)reject('TURN_CANCEL_STALE');
 // No async boundary from owner and exact turn recheck to native cancellation.
 authorize();agent.cancel({kind:'user'},{keepInbox:true});return {accepted:true,sessionId,expectedTurn};
}
export async function apply(ctx,config){
 const root=fs.realpathSync.native(config.root);if(root!==config.root)reject('TURN_CANCEL_CONFIG_INVALID');
 const authority=createFreshSessionAuthority({ctx,principalPath:path.join(root,'principal.json'),ownerSession:config.ownerSession,rootPreset:'vi-active',trustedCwd:config.trustedCwd});
 const require=createRequire(path.join(config.runtimePackage,'package.json'));const load=s=>import(pathToFileURL(require.resolve(s)).href);
 const [{TypertRemoteService,RemoteError,createTypertRemoteInfo},{z}]=await Promise.all([load('@deepseek-ai/dsh-typert-protocol'),load('zod')]);
 const schema=z.strictObject({sessionId:z.string().regex(SID),expectedTurn:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),principalDigest:z.string().regex(SHA),bindingsDigest:z.string().regex(SHA),individualDigest:z.string().regex(SHA)});
 const codec={mode:'strict',typeSymbol:'viSeenFreshTurn:cancel:request',create:()=>schema};
 const methods={'viSeenFreshTurn/cancel':{service:'viSeenFreshTurn',invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec,strictCodec:codec}],result:{mode:'strict',typeSymbol:'viSeenFreshTurn:cancel:result',create:()=>z.json()}}};
 class CancelService extends TypertRemoteService {constructor(c){super(c,'viSeenFreshTurn')}cancel(request){try{return freshTurnCancel(this.ctx,{...config,root},request,authority)}catch(e){const reason=/^TURN_CANCEL_[A-Z_]+$/.test(e?.message??'')?e.message:'TURN_CANCEL_UNAVAILABLE';throw new RemoteError('gateway/bad-request',reason,{reason});}}}
 const remote=createTypertRemoteInfo({package:'vi-seen-fresh-turn-cancel',methods},z);const off=ctx.typert.register({package:remote.package,face:'host',schemas:[],invocations:remote.descriptors,model:{services:[],events:[],objects:[]}});new CancelService(ctx);return off;
}
