import {readFileSync} from 'node:fs';
import {createFishKernel} from '../vendor/fish-memory/recall-core.mjs';

const nonempty=v=>typeof v==='string'&&v.length>0;
const validRevision=v=>v==='empty'||(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v));
let assets;
function dictionaries(){
  // Reads only the two bundled, pinned jieba-derived tables; never a user home or memory path.
  return assets??=(Object.freeze({
    dictionaryText:readFileSync(new URL('../vendor/fish-memory/词典.txt',import.meta.url),'utf8'),
    frequencyText:readFileSync(new URL('../vendor/fish-memory/词频.txt',import.meta.url),'utf8'),
  }));
}

/** Same pinned dictionaries for read-only candidate selection; no new personal index. */
export const createFishRecallKernel=()=>createFishKernel(dictionaries());

/** A read-only projection consumer. No writer, model provider, timer or own memory database. */
export function createFishMemorySelector({subjectId,allowedSessions,maxItems=6,maxCharacters=1200,now=Date.now}={}){
  if(!nonempty(subjectId)||!Array.isArray(allowedSessions)||!allowedSessions.length||allowedSessions.some(x=>!nonempty(x))
    ||!Number.isSafeInteger(maxItems)||maxItems<1||maxItems>12
    ||!Number.isSafeInteger(maxCharacters)||maxCharacters<100||maxCharacters>4000||typeof now!=='function')throw Error('FISH_CONFIG');
  const allowed=new Set(allowedSessions),kernel=createFishRecallKernel();
  let closed=false;
  const unavailable=reason=>({status:'unavailable',reason,revision:null,records:[],scores:[]});
  return Object.freeze({
    select({view,query,sessionId}={}){
      if(closed)return unavailable('FISH_CLOSED');
      if(!allowed.has(sessionId))return unavailable('FISH_SESSION');
      if(view?.projection?.ok!==true||view.projection.subjectId!==subjectId||!validRevision(view.revision)
        ||!Array.isArray(view.projection.current))return unavailable('FISH_OWNER_UNAVAILABLE');
      if(typeof query!=='string'||query.length>8192)return unavailable('FISH_QUERY');
      const current=view.projection.current;
      if(current.length>1000)return unavailable('FISH_OWNER_LIMIT');
      const instant=now();if(!Number.isFinite(instant))return unavailable('FISH_CLOCK');
      // Discard only malformed rows; never guess a missing source/statement or search observations.
      const seen=new Set(),records=current.filter(m=>{
        if(!nonempty(m?.id)||seen.has(m.id)||!['adopt','revise'].includes(m.action)
          ||typeof m.statement!=='string'||!m.statement.trim()||m.statement.length>2000
          ||m.source?.subjectId!==subjectId||!nonempty(m.source.eventId)||!nonempty(m.source.locator))return false;
        seen.add(m.id);return true;
      });
      const original=new Map(records.map(m=>[m.id,m]));
      const memories=records.map(m=>({
        id:m.id,text:m.statement,category:'event',importance:0.5,emotion:null,tags:[],
        // recordedAt is ledger-adoption time, not a fabricated date for the underlying event.
        at:null,
      }));
      // Upstream DF cache uses text lengths, which can collide on revision. Clear every request;
      // dictionary tables stay loaded, personal tokens/query strings are released after each call.
      kernel.reset();
      let result;
      try {
        result=kernel.recall({policy:{...kernel.defaults,queryGate:0,maxItems,maxChars:maxCharacters},memories},query,instant);
      } catch {return unavailable('FISH_RECALL_FAILED');}
      finally {kernel.reset();}
      const chosen=[],limited=new Set();let characters=0;
      // Upstream permits the first oversized item; VI applies a strict cap while keeping source bytes intact.
      for(const row of result.selected){
        if(!Number.isFinite(row.s.C)||!Number.isFinite(row.s.P))continue;
        if(characters+row.m.text.length>maxCharacters){limited.add(row.m.id);continue;}
        chosen.push(structuredClone(original.get(row.m.id)));characters+=row.m.text.length;
      }
      return {status:'ready',revision:view.revision,records:chosen,characters,skipped:current.length-records.length,
        algorithm:'fish-memory-1.2.4/owner-readonly',
        scores:result.scored.map(r=>({id:r.m.id,evidence:r.s.C,rank:r.s.P,
          omission:limited.has(r.m.id)?'vi_strict_budget':r.omission??null})),
        // Useful for a management view; no query, memory prose or source gets put into logs.
        authority:'read-only-current-adoptions',temporalRanking:'disabled-no-verified-event-time'};
    },
    dispose(){closed=true;kernel.reset();},
  });
}
