// Source: state/runtime.mjs classifyGap/localDayStamp + vi-day01/temporal-projection.
// A completed owner turn is a time witness only. No persona-specific relationship dates or inferred emotion.
import {createHash} from 'node:crypto';
import {projectGapForCopy} from '../../vi-day01/temporal-projection.mjs';
const SHA=/^[a-f0-9]{64}$/;
const key=s=>createHash('sha256').update(s).digest('hex').slice(0,24);
const gap=h=>h<5/60?'same_moment':h<6?'short_gap':h<18?'same_day':h<72?'overnight':'multi_day';
export function subjectTimeZone(value){
 if(value===undefined||value===null)return null;
 if(typeof value!=='string'||!value||value.length>128)throw Error('VI_SUBJECT_TIME_ZONE');
 try{new Intl.DateTimeFormat('en-CA',{timeZone:value});return value;}catch{throw Error('VI_SUBJECT_TIME_ZONE');}
}
const day=(ms,timeZone)=>new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms));
const result=(status,more={})=>({status,...more});
export function deriveSubjectTemporal({now, timeZone, sessionId, turn, principalDigest, previousReceipt}={}){
 if(!Number.isSafeInteger(now)||now<=0||now>8640000000000000||typeof sessionId!=='string'||!sessionId||!Number.isSafeInteger(turn)||turn<1||!SHA.test(principalDigest??''))return result('unavailable');
 let tz;try{tz=subjectTimeZone(timeZone);}catch{return result('unavailable');}
 if(tz===null)return result('disabled');
 let today;try{today=day(now,tz);}catch{return result('unavailable');}
 if(previousReceipt===null||previousReceipt===undefined)return result('unknown-baseline',{day:today});
 let r;try{if(typeof previousReceipt!=='string'||Buffer.byteLength(previousReceipt,'utf8')>4096)return result('unavailable');r=JSON.parse(previousReceipt);}catch{return result('unavailable');}
 if(r?.schema!=='vi-core-turn-receipt/1'||r.source!=='rc2-session-event:turn/end:completed'||r.sessionKey!==key(sessionId)||r.principalDigest!==principalDigest||!SHA.test(r.projectionSha256??'')||!Number.isSafeInteger(r.turn)||r.turn<1||r.turn>=turn||!Number.isSafeInteger(r.eventSeq)||r.eventSeq<0||!Number.isSafeInteger(r.eventTime)||r.eventTime<=0||r.eventTime>now)return result('unavailable');
 const priorDay=day(r.eventTime,tz),hours=(now-r.eventTime)/3600000;
 const projection=projectGapForCopy({gap:gap(hours),dayRolled:priorDay!==today,dayFrom:priorDay});
 return result('known',{day:today,priorDay,previousTurn:r.turn,eventSeq:r.eventSeq,gap:projection.gapForCopy,elapsedHours:hours});
}
export function renderSubjectTemporal(view){
 if(view?.status==='unknown-baseline')return 'vi:subject-time\nCurrent local calendar day: '+view.day+'. Previous interaction time is not established.';
 if(view?.status!=='known')return '';
 const elapsed=view.elapsedHours<1?Math.floor(view.elapsedHours*60)+' min':Math.floor(view.elapsedHours)+' h';
 return 'vi:subject-time\nLocal calendar day: '+view.day+'; last confirmed completed interaction: '+view.priorDay+' ('+elapsed+' ago). Continuity: '+view.gap+'. Use this as time context only; do not assume prior circumstances or emotions still hold.';
}
