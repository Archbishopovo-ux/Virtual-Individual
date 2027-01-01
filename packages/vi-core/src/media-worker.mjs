import {checkMediaStep} from './media-ptc.mjs';
import {openCatalog,reserve,authorizeReservedDelivery} from './bound-image.mjs';
import { randomUUID, createHash } from 'node:crypto';

export const MEDIA_REQUEST_TOOL = 'VI_request_image';
export const MEDIA_REQUEST_INSTRUCTION =
  '【图片展示】这轮有一张合适的候选图。自然需要发图，或对方请你发本轮图时，调用 VI_request_image。' +
  'Host 会交给媒体分身，正文不用重复贴图片链接。';

const validFile = file => typeof file === 'string' && file.length <= 240
  && /^[^\\/:*?"<>|\u0000-\u001f]+\.(?:png|jpe?g|webp|gif)$/iu.test(file)
  && file === file.trim() && !file.startsWith('.');

function nativeDelivery(events, file, local) {
  if(local){
    const call=events.find(e=>e.type==='tool/call'&&e.data?.name==='send_image')
    const result=events.find(e=>e.type==='tool/result'&&e.data?.message?.toolCallId===call?.data?.callId)
    const m=result?.data?.meta?.viImageDelivery
    if(call&&result?.data?.message?.isError===false&&m?.ok===true&&m.file===file&&m.schema==='vi-send-image/1'&&
        local.ref&&local.receipt&&m.receipt===local.receipt)
      return {callId:call.data.callId,image:{schema:m.schema,ok:true,file,attachmentId:local.ref.attachmentId}}
    return null
  }
  return null;
}

export function mountMediaWorker(ctx, { parentPtc, catalog, workerPreset, workerAgentOptions, authorize, isMain, timeoutMs = 20_000 } = {}) {
  const subagents = ctx.get?.('subagents') ?? ctx.subagents;
  const globalTools = ctx.get?.('tools') ?? ctx.tools;
  const attachments = ctx.get?.('attachments') ?? ctx.attachments;
  if (!catalog || workerPreset!=='vi-media-worker' || !workerAgentOptions || typeof workerAgentOptions!=='object' || typeof attachments?.saveImage!=='function' || typeof isMain!=='function' || typeof globalTools?.guard !== 'function' || typeof workerPreset !== 'string' || !workerPreset || typeof authorize !== 'function'
      || typeof subagents?.startActivation !== 'function' || typeof ctx.on !== 'function'
      || typeof ctx.tools?.register !== 'function' || !Number.isSafeInteger(timeoutMs)
      || timeoutMs < 1 || timeoutMs > 60_000) throw Error('MEDIA_WORKER_CONFIG');

  const local=openCatalog(catalog,attachments);
  const workerOptions=structuredClone(workerAgentOptions);
  const offers = new WeakMap(), runs = new Map(), presentation = new Map();
  let closed = false;
  // The model's final text (including a claimed URL or success) carries no delivery authority.
  // Capture the native tool result while this reserved child session is still attached.
  const off = ctx.on('agent/turn-stopping', ({ agent } = {}) => {
    const run = runs.get(agent?.session?.id);
    if (run) run.delivery = nativeDelivery(agent.session.snapshotEvents(), run.file, run);
  }, {global:true});
  let unregister, unguard;
  const uncheck=parentPtc?ctx.on("system-prompt/assemble",async(_,input,next)=>{
    if(isMain(input.agent)&&input.agent.session.id===catalog?.sessionId)checkMediaStep(ctx.tools,input.agent,input.toolStep);
    return next();
  },{global:true,prepend:true}):()=>{};
  try {
    unguard = globalTools.guard(exec => {
      const agent = exec.agent, run = runs.get(agent?.session?.id);
      if (!run) return exec.name==='send_image'&&(local||isMain(agent))?'media delivery belongs to the worker':undefined;
      if(!authorizeReservedDelivery(exec))return 'media worker may only send its authorized image once';
      return undefined;
    });
    unregister = ctx.tools.register({
      name: MEDIA_REQUEST_TOOL,
      description: 'Ask the media worker to deliver the server-selected image in the current turn. No filename is accepted.',
      parameters: {type:'object',additionalProperties:false,properties:{}},
      output: {
        schema:{type:'object',additionalProperties:false,properties:{
          status:{type:'string'},
          receiptId:{type:'string'},
        },required:['status']},
        render:(_args,value)=>[{type:'text',text:value.status}],
        // PTC's structured result reaches the parent model. Keep attachment authority and
        // the source URL on the Host side, so the model cannot echo a duplicate URL.
        presentationMeta(_args,value) {
          const item=presentation.get(value.receiptId);
          presentation.delete(value.receiptId);
          return item?.current()?item.meta:{};
        },
      },
      async execute(_args, exec) {
        const agent = exec?.agent, slot = offers.get(agent);
        if (!slot || closed || agent.phase?.turn !== slot.turn || authorize(agent) !== slot.authority)
          return {status:'no-authorized-image'};
        if(parentPtc){
          checkMediaStep(ctx.tools,agent,exec.toolStep);
          if(!exec.parent||!exec.rootCallId||exec.callId===exec.rootCallId)throw Error("MEDIA_PTC_PARENT");
        }
        if (slot.requested) return {status:'already-requested'};
        slot.requested = true;

        const childId = 'session-' + randomUUID();
        const controller = new AbortController();
        const signals = [controller.signal, AbortSignal.timeout(timeoutMs)];
        if (exec.signal) signals.push(exec.signal);
        const signal = AbortSignal.any(signals);
        const current = () => !signal.aborted && !closed && offers.get(agent)===slot
          && agent.phase?.turn===slot.turn && authorize(agent)===slot.authority && agent.session.id===slot.sessionId;
        const run = {file:slot.file, controller, current, sent:false, delivery:null};
        run.save=()=>local.save(agent,slot.authority,slot.file,current);
        const release=reserve(childId,run);
        runs.set(childId, run);
        let worker, abortListener;
        try {
          const request={parent:agent, agentPreset:workerPreset, agentOptions:workerOptions, maxDepth:1,
            prompt:[{type:'text',text:'调用 send_image 发出这一张图，不要查其它文件：' + JSON.stringify(slot.file)}]};
          worker = await subagents.startActivation({
            delivery:'caller', provider:'spawn', label:'vi-media-worker', childId, signal,
            ...request,
          });
          const cancelled = new Promise(resolve => {
            abortListener=()=>resolve({stopReason:'aborted'});
            signal.addEventListener('abort',abortListener,{once:true});
            if(signal.aborted) abortListener();
          });
          const result = await Promise.race([worker.result,cancelled]);
          if (result.stopReason !== 'completed' || worker.childId !== childId || !run.delivery) return {status:'not-delivered'};
          if (!current()) return {status:'stale'};
          const attachment=run.ref;
          if (!current()) return {status:'stale'};
          const receiptId=randomUUID();
          presentation.set(receiptId,{current,meta:{
            viImageDelivery:run.delivery.image,
            viImageWorker:{schema:'vi-image-worker/1',childId,callId:run.delivery.callId,
              sessionId:slot.sessionId,turn:slot.turn,attachment,
              ...(local?{bindingTag:createHash('sha256').update(JSON.stringify([slot.authority,slot.sessionId])).digest('hex')}:{})},
          }});
          setTimeout(()=>presentation.delete(receiptId),timeoutMs).unref();
          return {status:'delivered',receiptId};
        } catch {
          return {status:'not-delivered'};
        } finally {
          if(abortListener) signal.removeEventListener('abort',abortListener);
          try { await worker?.dispose(); } catch { /* This activation owns its teardown. */ }
          release?.();
          runs.delete(childId);
          if (closed && runs.size === 0) unguard();
        }
      },
    });
  } catch(error) {
    uncheck(); unguard?.(); off();
    throw error;
  }

  return {
    offer(agent, turn, file) {
      const sessionId=agent?.session?.id, authority=agent&&authorize(agent);
      if (!agent || closed) return false;
      if (typeof sessionId!=='string' || !authority || agent.phase?.turn!==turn || !validFile(file) || (local&&!local.permits(agent,authority,file))) {
        offers.delete(agent);
        return false;
      }
      const current=offers.get(agent);
      if (!current || current.turn!==turn) offers.set(agent,{turn,sessionId,file,authority,requested:false});
      else if (current.file!==file || current.authority!==authority || current.sessionId!==sessionId) return false;
      return true;
    },
    dispose() {
      if (closed) return;
      closed=true;
      uncheck(); off(); unregister(); presentation.clear();
      for (const run of runs.values()) run.controller.abort();
      if (runs.size === 0) unguard();
    },
  };
}

