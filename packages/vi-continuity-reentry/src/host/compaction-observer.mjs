/**
 * VI M6 · Continuity Reentry —— L3 压缩事务观察者 + 送达观测
 *
 * 依据：`docs/M6-R0-HOST-SEAMS.md` §1.1/§3.5 与 `docs/M6-R1-DESIGN.md` §4。
 *
 * 关键实测事实（决定本层写法）：
 *  - **[实测] preset 级插件在**自身作用域**内 `ctx.on('session/event', h)` 即可收到 `compaction/*`**，
 *    无需 `{global:true}`、无需 root。因此默认 `scope:'plugin'`；`{global:true}` 仅作可配置备选。
 *  - `session/event` 是 fire-and-forget 的 append feed ⇒ 回调**必须极快返回**，
 *    真正的处理放进**串行队列**，避免与宿主装配路径竞争。
 *  - 送达确认看的是**持久化 `system/message` 事件里是否含 capsuleId 标记**（官方证据链 B）。
 *
 * 本层不抛异常给宿主：任何回调异常都被吞进 `errors[]`（计数 + 摘要），保证 append feed 不被污染。
 */

import { REENTRY_REASON, CAPSULE_MARKER_PREFIX, redactSessionId } from '../contract.mjs';

const isFn = (v) => typeof v === 'function';

/**
 * 从 `system/message` 事件里抽取文本（兼容 `data.text` / `data.message.content[]` / `data.content`）。
 * 供送达确认（controller）与观察者共用，避免两处实现漂移。
 * @param {object} event
 * @returns {string}
 */
export function systemMessageText(event) {
  const d = event?.data ?? null;
  if (typeof d?.text === 'string') return d.text;
  const content = d?.message?.content;
  if (Array.isArray(content)) {
    return content.map((b) => (b && b.type === 'text' ? String(b.text ?? '') : '')).join('');
  }
  if (typeof d?.content === 'string') return d.content;
  return '';
}

/**
 * checkpoint 二次确认（读会话尾部 + 官方谓词 + compactionId 一致）。
 *
 * 这一步在**资格通过之后**执行（先判定后查询，沿用 M5 口径）。
 *
 * @param {{
 *   readSession: (sessionId: string) => Promise<any>,
 *   isCompactCheckpointSource: (source: any) => boolean,
 *   sessionId: string, compactionId: string,
 * }} args
 * @returns {Promise<{ok: true, compactionId: string, seq: number|null}
 *                 | {ok: false, reason: string, detail?: string}>}
 */
export async function verifyCheckpointExistence({ readSession, isCompactCheckpointSource, sessionId, compactionId }) {
  if (!isFn(readSession)) {
    return { ok: false, reason: REENTRY_REASON.CHECKPOINT_QUERY_FAILED, detail: 'readSession port missing' };
  }
  if (!isFn(isCompactCheckpointSource)) {
    return { ok: false, reason: REENTRY_REASON.CHECKPOINT_QUERY_FAILED, detail: 'official isCompactCheckpointSource() not available' };
  }
  let snap;
  try {
    snap = await readSession(sessionId);
  } catch (e) {
    return { ok: false, reason: REENTRY_REASON.CHECKPOINT_QUERY_FAILED, detail: String(e?.message ?? e).slice(0, 200) };
  }
  // 身份核对（fail-closed）：只认官方 session.id
  const sid = snap?.session?.id;
  if (typeof sid !== 'string' || sid.length === 0) {
    return { ok: false, reason: REENTRY_REASON.CHECKPOINT_QUERY_FAILED, detail: 'readSession returned no official session.id' };
  }
  if (sid !== sessionId) {
    return { ok: false, reason: REENTRY_REASON.CHECKPOINT_QUERY_FAILED, detail: `window session.id ${sid} ≠ ${sessionId}` };
  }

  const events = Array.isArray(snap?.events) ? snap.events : [];
  let sawMatchingIdBadMarker = null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e?.type !== 'user/message') continue;
    const src = e?.data?.source;
    if (!src || src.compactionId !== compactionId) continue;
    if (isCompactCheckpointSource(src) === true) {
      return { ok: true, compactionId, seq: Number.isSafeInteger(e.seq) ? e.seq : null };
    }
    if (sawMatchingIdBadMarker === null) sawMatchingIdBadMarker = Number.isSafeInteger(e.seq) ? e.seq : null;
  }
  if (sawMatchingIdBadMarker !== null) {
    return { ok: false, reason: REENTRY_REASON.CHECKPOINT_MARKER_FALSE, detail: `user/message@${sawMatchingIdBadMarker} matched compactionId but is not a compact-checkpoint` };
  }
  return { ok: false, reason: REENTRY_REASON.CHECKPOINT_NOT_FOUND, detail: `no compact-checkpoint user/message for ${compactionId}` };
}

/**
 * @param {{
 *   ctx?: object, ports?: object,
 *   scope?: 'plugin'|'global',
 *   onEvent?: (session: object, event: object) => Promise<any>|any,
 *     `compaction/*` / `turn/start` / 含 capsule 标记的 `system/message` 都经**同一串行队列**转给此回调
 *     （编排层用它做事务缓冲、轮次计数与送达确认）。
 *   onConfirmed?: (session: object, endEvent: object) => Promise<any>|any,
 *   onDelivered?: (session: object, event: object) => any,
 *   logger?: (level: string, stage: string, detail: object) => void,
 * }} options
 */
export function createCompactionObserver({
  ctx,
  ports = null,
  scope = 'plugin',
  onEvent = null,
  onConfirmed = null,
  onDelivered = null,
  logger = null,
} = {}) {
  const on = ports?.on ?? (isFn(ctx?.on) ? (n, h, o) => ctx.on(n, h, o) : null);
  const state = {
    started: false,
    startedAt: null,
    disposer: null,
    events: 0,
    compactionEvents: 0,
    systemMessages: 0,
    pending: 0,
    handled: 0,
    errors: [],
  };
  let chain = Promise.resolve();
  /** 已观测到送达的 capsuleId 集合（去重，避免同一条被确认多次）。 */
  const deliveredCapsuleIds = new Set();

  const log = (level, stage, detail) => {
    if (isFn(logger)) {
      try { logger(level, stage, detail); } catch { /* 日志异常不外溢 */ }
    }
  };

  const enqueue = (task) => {
    state.pending += 1;
    chain = chain
      .then(task)
      .catch((e) => {
        state.errors.push({ at: new Date().toISOString(), detail: String(e?.message ?? e).slice(0, 200) });
        if (state.errors.length > 50) state.errors.shift();
      })
      .finally(() => { state.pending -= 1; });
    return chain;
  };

  /** 交付给上层的事件处理器（也作为类图里的 `onSessionEvent` 暴露）。 */
  const handleEvent = (session, event) => {
    state.events += 1;
    const type = typeof event?.type === 'string' ? event.type : '';
    const forward = isFn(onEvent);

    if (type.startsWith('compaction/')) {
      state.compactionEvents += 1;
      // 事务缓冲必须严格按序 ⇒ 走同一串行队列
      if (forward) enqueue(() => onEvent(session, event));
      if (type === 'compaction/end' && isFn(onConfirmed)) enqueue(() => onConfirmed(session, event));
      return;
    }
    if (type === 'turn/start') {
      // 供编排层计「送达确认等待轮数」（不额外记账）
      if (forward) enqueue(() => onEvent(session, event));
      return;
    }
    if (type === 'session/end-seed') {
      // 生命周期分界（上一进程 end-seed）：与 turn/start 同款转发，
      // 供编排层喂 witness 建立陈旧锁（P2 ZE-M6-04）
      if (forward) enqueue(() => onEvent(session, event));
      return;
    }
    if (type === 'system/message') {
      state.systemMessages += 1;
      const text = systemMessageText(event);
      const isCandidate = text.includes(CAPSULE_MARKER_PREFIX);
      // 只有含 capsule 标记的事件才进入队列（避免无谓排队）；上层再做 capsuleId 精确匹配
      if (!isCandidate) return;
      if (forward) enqueue(() => onEvent(session, event));
      if (isFn(onDelivered)) {
        enqueue(() => {
          const res = onDelivered(session, event);
          state.handled += 1;
          return res;
        });
      }
    }
  };

  return {
    /** 订阅 `session/event`。默认插件自身作用域；`scope:'global'` 为备选（需 `{global:true}`）。 */
    start() {
      if (state.started) return { ok: true, alreadyStarted: true };
      if (!isFn(on)) return { ok: false, reason: REENTRY_REASON.HOST_PORTS_MISSING, detail: 'ctx.on is unavailable' };
      const handler = (session, event) => {
        try {
          handleEvent(session, event);
        } catch (e) {
          state.errors.push({ at: new Date().toISOString(), detail: String(e?.message ?? e).slice(0, 200) });
        }
      };
      try {
        const options = scope === 'global' ? { global: true } : undefined;
        const disposer = on('session/event', handler, options);
        state.disposer = isFn(disposer) ? disposer : null;
      } catch (e) {
        return { ok: false, reason: REENTRY_REASON.HOST_PORTS_MISSING, detail: `ctx.on failed: ${String(e?.message ?? e).slice(0, 160)}` };
      }
      state.started = true;
      state.startedAt = new Date().toISOString();
      log('info', 'observer', { scope, sid: redactSessionId(null) });
      return { ok: true, scope };
    },

    /** 公开的事件入口（测试与合成装配用）。 */
    onSessionEvent(session, event) {
      handleEvent(session, event);
    },

    /** 解绑。 */
    stop() {
      if (!state.started) return { ok: true, alreadyStopped: true };
      try {
        if (isFn(state.disposer)) state.disposer();
      } catch { /* 解绑异常不外溢 */ }
      state.disposer = null;
      state.started = false;
      return { ok: true };
    },

    /** 等待串行队列清空（测试 / harness 用；**不是**宿主接口）。 */
    whenIdle() {
      return chain;
    },

    /** 记录某个 capsuleId 已确认送达（去重；返回 true 表示**首次**）。 */
    markDelivered(capsuleId) {
      if (typeof capsuleId !== 'string' || capsuleId.length === 0) return false;
      if (deliveredCapsuleIds.has(capsuleId)) return false;
      deliveredCapsuleIds.add(capsuleId);
      return true;
    },

    /** 只读状态（审计用，不含宿主对象或正文）。 */
    status() {
      return {
        started: state.started,
        startedAt: state.startedAt,
        scope,
        events: state.events,
        compactionEvents: state.compactionEvents,
        systemMessages: state.systemMessages,
        pending: state.pending,
        handled: state.handled,
        deliveredCapsules: deliveredCapsuleIds.size,
        errors: state.errors.slice(-5),
      };
    },
  };
}
