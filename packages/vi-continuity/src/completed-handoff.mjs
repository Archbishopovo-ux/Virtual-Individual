import {sha256,visibleMessage} from './source-window.mjs';
export function completedTurn(events,throughSeq=Infinity){
 const end=events.findLast(e=>e.seq<=throughSeq&&e.type==='turn/end'&&e.data?.reason?.kind==='completed');
 if(!end||!Number.isSafeInteger(end.data?.turn)||!Number.isFinite(end.time)||end.time<0)return null;
 const start=events.findLast(e=>e.seq<end.seq&&e.type==='turn/start'&&e.data?.turn===end.data.turn);
 return start?{turn:end.data.turn,startSequence:start.seq,endSequence:end.seq,completedAt:end.time}:null;
}
function tail(text,limit=600){
 // Preserve exact source text and offsets. A standalone image is presentation, not the exchange.
 const re=/[^\n]+(?:\n(?!\s*\n)[^\n]+)*/gu,parts=[...text.matchAll(re)]
  .filter(m=>!/^\s*!\[[^\n]*\]\([^\n]*\)\s*$/u.test(m[0]));
 const picked=[];let length=0;
 for(const m of parts.toReversed()){
  if(length+m[0].length+2>limit){
    if(!picked.length){
      const end=m.index+m[0].length,start=Math.max(m.index,end-limit),value=text.slice(start,end);
      return {text:value,start,end,sourceTextSha256:sha256(text),textSha256:sha256(value),startsMidParagraph:start>m.index};
    }
    break;
  }
  picked.unshift(m);length+=m[0].length+2;
 }
 if(!picked.length)return null;
 const start=picked[0].index,end=picked.at(-1).index+picked.at(-1)[0].length;
 // Do not bridge an excluded image embedded inside an exchange.
 const value=text.slice(start,end);if(value.length>limit||/^\s*!\[/mu.test(value))return null;
 return {text:value,start,end,sourceTextSha256:sha256(text),textSha256:sha256(value)};
}
export function completedHandoff(events,{sessionId,throughSeq=Infinity,decodeAssistant}={}){
 const stop=completedTurn(events,throughSeq);if(!stop)return null;
 const rows=events.filter(e=>e.seq>stop.startSequence&&e.seq<stop.endSequence)
  .map(e=>({event:e,message:visibleMessage(e,decodeAssistant)})).filter(x=>x.message);
 const user=rows.findLast(x=>x.message.role==='user'),assistant=rows.findLast(x=>x.message.role==='assistant');
 if(!user||!assistant)return null;
 const refs=[user,assistant].map(({event,message})=>{
  const excerpt=tail(message.text);return excerpt?{id:`${sessionId}:${event.seq}`,sessionId,seq:event.seq,role:message.role,...excerpt}:null;
 });
 if(refs.some(x=>!x))return null;
 return {schema:'vi-completed-exchange/1',sessionId,...stop,records:refs};
}
