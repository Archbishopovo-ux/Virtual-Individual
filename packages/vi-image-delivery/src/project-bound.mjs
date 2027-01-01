// Authenticated session/events only. A dispatch has no turn of its own.
const one=xs=>xs.length===1?xs[0]:null
const id=x=>typeof x==='string'&&x.length>0
export function projectBound(page,{sessionId,turn,bindingTag}){
  if((page.sessionId!==undefined&&page.sessionId!==sessionId)||!id(sessionId)||!Number.isSafeInteger(turn)||turn<1||!id(bindingTag))return []
  const events=[]
  for(const r of page.records??[]){
    const e=r.event
    if(!e)continue
    if(!Number.isSafeInteger(e.seq)||e.seq<0||[r,e,e.data,e.data?.message,e.data?.source,e.data?.message?.source].some(v=>v?.sessionId!==undefined&&v.sessionId!==sessionId))return []
    events.push(e)
  }
  const at=type=>events.filter(e=>e.type===type&&e.data?.turn===turn)
  const start=one(at('turn/start')),end=one(at('turn/end'))
  if(!start||end?.data.reason?.kind!=='completed')return []
  const window=events.filter(e=>start.seq<e.seq&&e.seq<end.seq)
  const leaf=one(window.filter(e=>['tool/result','tool/ptc-dispatch'].includes(e.type)&&e.data?.meta?.viImageWorker))
  if(!leaf)return []
  const d=leaf.data,ptc=leaf.type==='tool/ptc-dispatch',root=ptc?d.rootCallId:d.message?.toolCallId
  if(!id(root)||ptc&&(d.name!=='VI_request_image'||d.parentCallId!==root||d.isError!==false||
    !id(d.subCallId)||d.subCallId===root||window.filter(e=>e.type==='tool/ptc-dispatch'&&e.data.subCallId===d.subCallId).length!==1))return []
  const call=one(window.filter(e=>e.type==='tool/call'&&e.data.callId===root))
  const result=one(window.filter(e=>e.type==='tool/result'&&e.data.message?.toolCallId===root))
  if(!call||!result||call.seq>=leaf.seq||(ptc?leaf.seq>=result.seq:leaf!==result)||
     call.data.name!==(ptc?'run_code':'VI_request_image')||call.data.turn!==turn||result.data.turn!==turn||
     !Number.isSafeInteger(call.data.step)||call.data.step!==result.data.step)return []
  const msg=result.data.message
  if(msg.role!=='tool'||msg.source?.kind!=='tool'||msg.source.callId!==root||msg.isError!==false)return []
  const w=d.meta.viImageWorker,m=d.meta.viImageDelivery,a=w.attachment
  if(w.bindingTag!==bindingTag||w.schema!=='vi-image-worker/1'||w.sessionId!==sessionId||w.turn!==turn||
     !id(w.childId)||w.childId===sessionId||!id(w.callId)||m?.ok!==true||m.schema!=='vi-send-image/1'||
     a?.mediaType!=='image/png'||m.attachmentId!==a.attachmentId||!/^sha256:[a-f0-9]{64}$/.test(a.attachmentId)||
     ![a.bytes,a.width,a.height].every(n=>Number.isSafeInteger(n)&&n>0)||a.bytes>52428800)return []
  return [{type:'image',attachment:a,callIds:[ptc?d.subCallId:root],seq:result.seq}]
}
