import {sha256,sourceTurn} from './source-window.mjs';
/** Bounded composition of already authorized sources, not a new history store or global search. */
export function createHistoryReader({reader,historySessions=[],maxCharacters=24000,maxRecords=160}={}){
  if(typeof reader?.capture!=='function'||!Array.isArray(historySessions)||historySessions.length>4
    ||!Number.isSafeInteger(maxCharacters)||maxCharacters<1||!Number.isSafeInteger(maxRecords)||maxRecords<1)throw Error('HISTORY_CONFIG');
  return {assertCurrent(window){
    reader.assertCurrent?.(window);for(const point of window.point.historyPoints??[])reader.assertCurrent?.({point});
  },async capture(input){
    const current=await reader.capture(input);if(input.throughSeq!==undefined)return current;
    const windows=[current],omittedSessions=[];
    for(const id of historySessions){
      if(id===input.sessionId)continue;
      try{windows.push(await reader.capture({sessionId:id,signal:input.signal}));}
      catch(e){if(input.signal?.aborted)throw e;omittedSessions.push(id);}
    }
    const records=[],seen=new Set();let characters=0,omitted=current.omitted;
    for(const window of windows)for(const record of window.records.toReversed()){
      if(seen.has(record.id))continue;seen.add(record.id);
      if(records.length>=maxRecords||characters+record.text.length>maxCharacters){omitted++;continue;}
      records.push(record);characters+=record.text.length;
    }
    records.reverse();const point={...current.point,historyPoints:windows.slice(1).map(w=>w.point)};
    const turnOfRecord={};
    for(const window of windows)for(const record of window.records){const owner=sourceTurn(window,record);if(owner)turnOfRecord[record.id]=owner.turn;}
    const handoff=windows.map(w=>w.handoff).filter(Boolean).sort((a,b)=>b.completedAt-a.completedAt)[0]??null;
    return {...current,point,records,characters,omitted,omittedSessions,handoff,turnOfRecord,sha256:sha256(JSON.stringify({point,records,handoff}))};
  }};
}
