import {createFishMemorySelector} from '../../vi-fish-recall/src/index.mjs';

const nonempty=v=>typeof v==='string'&&v.length>0;

/** Read the existing M5 projection; these rows are neither new memories nor a writer.
 * Source authority comes from the owner resolver, before any row is exported.
 * Document sources are a separate kind: no fake sessionId/seq, and no row leaves
 * this view unless the injected document authority vouches for it. */
export function createCognitionMemoryView({subjectId,allowedSessions,sourceAuthority,documentAuthority}={}){
 if(!subjectId||!Array.isArray(allowedSessions)||typeof sourceAuthority!=='function')throw Error('COGNITION_MEMORY_VIEW_CONFIG');
 const allowed=new Set(allowedSessions),selector=createFishMemorySelector({subjectId,allowedSessions,maxItems:6,maxCharacters:4000});
 const qualifiedSource=e=>{
  if(e?.source?.kind==='document'){
   if(typeof documentAuthority!=='function')return null;
   const match=/^dsn:\/\/document\/([^/]+)\/rev\/([^/]+)$/u.exec(String(e.source.locator??''));
   if(match===null)return null;
   const [,sourceId,revision]=match;
   if(e.source.eventId!==`document:${sourceId}:${revision}`)return null;
   let authority;try{authority=documentAuthority({...e.source,sourceId,revision,statement:e.statement});}catch{return null;}
   return authority?.ok===true&&authority.subjectId===subjectId
    ?{kind:'document',sourceId,revision}:null;
  }
  if(!allowed.has(e?.source?.sessionId))return null;
  let owner;try{owner=sourceAuthority(e.source.sessionId);}catch{return null;}
  if(owner?.ok!==true||owner.subjectId!==subjectId||!Number.isSafeInteger(owner.snapshotVersion)||owner.snapshotVersion<1)return null;
  const prefix=e.source.sessionId+':',suffix=typeof e.source.eventId==='string'&&e.source.eventId.startsWith(prefix)?e.source.eventId.slice(prefix.length):'';
  const seq=/^(0|[1-9][0-9]*)$/.test(suffix)?Number(suffix):NaN;
  if(!Number.isSafeInteger(seq)||e.source.locator!==`dsn://session/${e.source.sessionId}/seq/${seq}`)return null;
  return {sessionId:e.source.sessionId,seq};
 };
 return {
  select({view,sessionId,query,recoveryIds=[],documentsOnly=false,relevantOnly=false}){
   if(view?.projection?.subjectId!==subjectId||view.projection.ok!==true||!Array.isArray(view.projection.current))throw Error('COGNITION_MEMORY_VIEW');
   const records=view.projection.current.filter(e=>{
    if(documentsOnly&&e?.source?.kind!=='document')return false;
    if(!['adopt','revise'].includes(e?.action)||typeof e.id!=='string'||!e.id||e.id.length>256||typeof e.statement!=='string'||!e.statement.trim()||e.statement.length>2000||e.source?.subjectId!==subjectId)return false;
    return qualifiedSource(e)!==null;
   });
   const qualified={...view,projection:{...view.projection,current:records}};
   const picked=selector.select({view:qualified,sessionId,query});
   const relevant=new Set((picked.scores??[]).filter(s=>Number.isFinite(s.evidence)&&s.evidence>0).map(s=>s.id));
   const selected=(picked.records??[]).filter(e=>!relevantOnly||relevant.has(e.id));
   const order=relevantOnly?selected.map(e=>e.id):[...recoveryIds,...selected.map(e=>e.id),...records.slice(-12).map(e=>e.id)];
   const byId=new Map(records.map(e=>[e.id,e])),seen=new Set(),memories=[];
   for(const id of order){const e=byId.get(id);if(!e||seen.has(id))continue;const source=qualifiedSource(e);if(source===null)continue;seen.add(id);memories.push({id:e.id,statement:e.statement,source});if(memories.length===12)break;}
   return memories;
  },
  dispose(){selector.dispose();},
 };
}
