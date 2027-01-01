// A production owner capability is confined to the current exact, operator-approved
// owner Session. Historical seeds may be read by its enrollment resolver; they
// never grant another live agent the owner's tools or prompt.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const sessionBindingPath=p=>path.join(path.dirname(p),'identity-sessions.json');
const SESSION_BINDING_SCHEMA='vi-identity-sessions/v1';
const sidRE=/^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const own=(obj,key)=>Object.hasOwn(obj,key);
const absKey=p=>typeof p==='string'&&path.isAbsolute(p)?(process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p)):null;
const digest=b=>createHash('sha256').update(b).digest('hex');
function safeFile(file){
  const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||absKey(fs.realpathSync(file))!==absKey(file)||s.size>4096)throw Error('PRODUCTION_OWNER_PATH');
  return fs.readFileSync(file);
}
export function createFreshSessionAuthority({ctx,principalPath,ownerSession,rootPreset,trustedCwd}={}){
  if(!absKey(principalPath)||!absKey(trustedCwd)||!sidRE.test(ownerSession??'')||typeof rootPreset!=='string'||!rootPreset||
     ![ctx?.agents?.get,ctx?.sessions?.get,ctx?.sessionProjections?.stateOf].every(fn=>typeof fn==='function'))throw Error('PRODUCTION_OWNER_POLICY');
  const bindingsPath=sessionBindingPath(principalPath);let epoch=0,fingerprint=null;
  function principal(){
    let scope='unavailable',key='unavailable';
    try{
      const p0=safeFile(principalPath),p=JSON.parse(p0.toString('utf8')),b0=safeFile(bindingsPath),b=JSON.parse(b0.toString('utf8'));
      const dir=path.dirname(principalPath),i=JSON.parse(safeFile(path.join(dir,'individual.json'))),m=JSON.parse(safeFile(path.join(dir,'creation.complete')));
      if(i.schema!=='vi-individual/1'||i.id!==path.basename(dir)||i.sessionId!==ownerSession||m.schema!=='vi-individual-created/1'||m.id!==i.id||m.sessionId!==ownerSession)throw Error('FRESH_OWNER_ORIGIN');
      const valid=b?.schema===SESSION_BINDING_SCHEMA&&b.sessions&&typeof b.sessions==='object'&&!Array.isArray(b.sessions)&&
        Object.keys(b).length===2&&Object.keys(b.sessions).length>=1&&Object.keys(b.sessions).every(k=>['owner','guest'].includes(k)&&sidRE.test(b.sessions[k]))&&
        new Set(Object.values(b.sessions)).size===Object.keys(b.sessions).length;
      if(!valid||!own(b.sessions,'owner')||b.sessions.owner!==ownerSession||p.schema!=='vi-principal/v2'||p.version!==2||Object.keys(p).length!==4||!safeFile(principalPath).equals(p0)||!safeFile(bindingsPath).equals(b0))throw Error('PRODUCTION_OWNER_BINDING');
      key=digest(p0)+':'+digest(b0);scope=p.role==='owner'&&p.identityId==='owner'?'owner':p.role==='guest'&&p.identityId==='guest'?'guest':'unavailable';
    }catch{/* no fallback or guessed grant */}
    if(key!==fingerprint){fingerprint=key;epoch++;}
    return {scope,epoch};
  }
  function authority(agent){
    const p=principal();if(p.scope!=='owner')return p;
    try{
      const s=agent?.session,h=s?.header;
      if(s?.id!==ownerSession||h?.id!==ownerSession||ctx.agents.get(ownerSession)!==agent||ctx.sessions.get(ownerSession)!==s||
         absKey(h.cwd)!==absKey(trustedCwd)||h.parentSession!==undefined||h.origin!==undefined||h.isSeeded!==false||(h.delegationDepth??0)!==0||
         ctx.sessionProjections.stateOf(s,'agentPreset')!==rootPreset)return {scope:'unavailable',epoch:p.epoch};
      const after=principal();return after.scope==='owner'&&after.epoch===p.epoch?after:{scope:'unavailable',epoch:after.epoch};
    }catch{return {scope:'unavailable',epoch:p.epoch};}
  }
  // Principal-only status is for owner lease admission, not a tool or prompt grant.
  return Object.freeze({authority,principal,ownerSession});
}
