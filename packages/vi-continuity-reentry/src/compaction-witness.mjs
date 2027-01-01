/**
 * VI M6 · Continuity Reentry —— L2 压缩事务见证（**纯函数层，零宿主依赖**）
 *
 * 依据：`docs/M6-R0-HOST-SEAMS.md` §1 / §2（R0 实测）与 `docs/M6-R1-DESIGN.md` §5 #1/#2/#3/#6。
 *
 * 官方判据（R0 实测，逐条落成代码）：
 *  1. 成功的 `compaction/end.data` **没有** `error` 键（不是「值为 falsy」，是**键不存在**）；
 *  2. 成功事务里**恰好一个** `compaction/summary`；
 *  3. `compaction/end.compactionId` 与 `compaction/start.compactionId` 配对；
 *  4. checkpoint：`user/message` 的 `source` 为 compact-checkpoint 且 `source.compactionId` 一致
 *     —— 该判定依赖官方 `isCompactCheckpointSource()`（属 L3），故本层只留**输入槽**：
 *     由 L3 把纯数据结果喂进来，本层保持零依赖、可离线单测；
 *  5. `compaction/start` 旧于最新 `session/end-seed` ⇒ 陈旧锁（上一进程生命周期）⇒ `END_SEED_STALE`。
 *
 * 失败/重试天然不触发：官方实测失败事务「`end` 带 `error` + 无 summary + 零 checkpoint」，
 * 因此 #1 与 #2 是双保险。
 *
 * 本模块**只接收 plain data**，不 import 任何宿主对象、不读文件、不做 IO。
 */

import { REENTRY_REASON } from './contract.mjs';

const has = (obj, key) => obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);

/**
 * @param {{now?: () => string}} [options]
 */
export function createWitness({ now = () => new Date().toISOString() } = {}) {
  /** @type {Map<string, {compactionId: string, startSeq: number|null, turn: any, summaries: number[], shadowedRange: any, checkpoint: any, openedAt: string}>} */
  const tx = new Map();
  /** 最新的 `session/end-seed` seq（陈旧锁分界）。 */
  let latestEndSeedSeq = null;
  let seen = 0;

  const bucket = (compactionId) => {
    if (typeof compactionId !== 'string' || compactionId.length === 0) return null;
    let t = tx.get(compactionId);
    if (!t) {
      t = { compactionId, startSeq: null, turn: null, summaries: [], shadowedRange: null, checkpoint: null, openedAt: now() };
      tx.set(compactionId, t);
    }
    return t;
  };

  return {
    /**
     * 喂入一条 session 事件（plain data）。未知类型忽略。
     * @param {{seq?: number, type?: string, data?: object}} event
     * @returns {{accepted: boolean, kind: string|null}}
     */
    open(event) {
      if (event === null || typeof event !== 'object') return { accepted: false, kind: null };
      const type = typeof event.type === 'string' ? event.type : '';
      const data = event.data ?? null;
      const seq = Number.isSafeInteger(event.seq) ? event.seq : null;
      seen += 1;

      if (type === 'compaction/start') {
        // 一个 `compaction/start` 就是一次**新事务**：对同一 compactionId 也必须**重置**桶，
        // 否则重放/重试同一 id 时 summaries 会跨事务累加 ⇒ 触发 SUMMARY_DUPLICATE 假失败，
        // 并让去重（§5 #5）永远走不到。故此处**整体重建**桶，而非增量覆盖 startSeq。
        const id = data?.compactionId;
        if (typeof id !== 'string' || id.length === 0) return { accepted: false, kind: 'start' };
        tx.set(id, {
          compactionId: id,
          startSeq: seq,
          turn: data?.turn ?? null,
          summaries: [],
          shadowedRange: null,
          checkpoint: null,
          openedAt: now(),
        });
        return { accepted: true, kind: 'start' };
      }
      if (type === 'compaction/summary') {
        const t = bucket(data?.compactionId);
        if (t) {
          t.summaries.push(seq);
          if (data?.shadowedRange !== undefined) t.shadowedRange = data.shadowedRange;
        }
        return { accepted: Boolean(t), kind: 'summary' };
      }
      if (type === 'user/message') {
        // checkpoint 候选：只看形状（kind 是否 compact-checkpoint），**不**做官方谓词判定（那是 L3 的事）
        const src = data?.source ?? null;
        if (src && src.kind === 'compact-checkpoint') {
          const t = bucket(src.compactionId);
          if (t) t.checkpoint = { seq, source: src, type };
        }
        return { accepted: false, kind: 'user-message' };
      }
      if (type === 'session/end-seed') {
        if (seq !== null && (latestEndSeedSeq === null || seq > latestEndSeedSeq)) latestEndSeedSeq = seq;
        return { accepted: true, kind: 'end-seed' };
      }
      if (type === 'compaction/end') return { accepted: false, kind: 'end-pending-confirm' };
      return { accepted: false, kind: null };
    },

    /**
     * 对 `compaction/end` 做三重判据。
     * @param {{seq?: number, type?: string, data?: object}} endEvent
     * @param {{checkpoint?: {ok: boolean, reason?: string, compactionId?: string, seq?: number},
     *          allowPending?: boolean}} [input]
     *    `checkpoint` 由 L3 喂入（fail-closed：不提供即视为未通过 ⇒ `CHECKPOINT_NOT_FOUND`）。
     *    `allowPending:true` 时，未提供 checkpoint 会返回带 `pending:true` 的 `CHECKPOINT_NOT_FOUND` ——
     *    供编排层先跑**纯判据**（#1/#2/#6，零宿主查询），再去验 checkpoint，最后回填并再次 `confirm()`。
     * @returns {{ok: true, verdict: object} | {ok: false, reason: string, detail?: string, pending?: boolean}}
     */
    confirm(endEvent, { checkpoint, allowPending = false } = {}) {
      if (endEvent === null || typeof endEvent !== 'object' || endEvent.type !== 'compaction/end') {
        return { ok: false, reason: REENTRY_REASON.END_HAS_ERROR, detail: 'confirm() requires a compaction/end event' };
      }
      const data = endEvent.data ?? null;
      // ① 判据一：`error` **键存在**即失败（覆盖失败与重试）
      if (has(data, 'error')) {
        return { ok: false, reason: REENTRY_REASON.END_HAS_ERROR, detail: String(data?.error ?? '').slice(0, 200) };
      }
      const compactionId = typeof data?.compactionId === 'string' ? data.compactionId : null;
      if (!compactionId) {
        return { ok: false, reason: REENTRY_REASON.ID_MISMATCH, detail: 'compaction/end carries no compactionId' };
      }
      const t = tx.get(compactionId);
      // ② 判据二：start 必须存在且配对
      if (!t || t.startSeq === null) {
        return { ok: false, reason: REENTRY_REASON.START_MISSING, detail: compactionId };
      }
      // ③ 判据三：恰好一个 summary
      if (t.summaries.length === 0) {
        return { ok: false, reason: REENTRY_REASON.SUMMARY_MISSING, detail: compactionId };
      }
      if (t.summaries.length > 1) {
        return { ok: false, reason: REENTRY_REASON.SUMMARY_DUPLICATE, detail: `${compactionId}: ${t.summaries.length} summaries` };
      }
      // ④ 陈旧锁：start 早于最新 session/end-seed ⇒ 属上一进程生命周期
      if (latestEndSeedSeq !== null && t.startSeq < latestEndSeedSeq) {
        return { ok: false, reason: REENTRY_REASON.END_SEED_STALE, detail: `start@${t.startSeq} < end-seed@${latestEndSeedSeq}` };
      }
      // ⑤ checkpoint 二次确认（L3 喂入的纯数据结论）
      if (!checkpoint || typeof checkpoint !== 'object') {
        if (allowPending) {
          // 编排层的**两段式**调用：先跑纯判据，再去查 checkpoint（先判定后查询）
          return { ok: false, reason: REENTRY_REASON.CHECKPOINT_NOT_FOUND, detail: 'checkpoint pending (phase A)', pending: true };
        }
        return { ok: false, reason: REENTRY_REASON.CHECKPOINT_NOT_FOUND, detail: 'checkpoint confirmation not supplied (fail-closed)' };
      }
      if (checkpoint.ok !== true) {
        const reason = typeof checkpoint.reason === 'string' ? checkpoint.reason : REENTRY_REASON.CHECKPOINT_NOT_FOUND;
        return { ok: false, reason, detail: String(checkpoint.detail ?? '').slice(0, 200) };
      }
      if (checkpoint.compactionId !== undefined && checkpoint.compactionId !== compactionId) {
        return { ok: false, reason: REENTRY_REASON.CHECKPOINT_ID_MISMATCH, detail: `${checkpoint.compactionId} ≠ ${compactionId}` };
      }

      const verdict = {
        ok: true,
        compactionId,
        startSeq: t.startSeq,
        summarySeq: t.summaries[0],
        checkpointSeq: t.checkpoint?.seq ?? checkpoint.seq ?? null,
        endSeq: Number.isSafeInteger(endEvent.seq) ? endEvent.seq : null,
        shadowedRange: t.shadowedRange,
        shadowedTokenCount: data?.shadowedTokenCount ?? null,
        turn: t.turn,
        reason: null,
      };
      return { ok: true, verdict };
    },

    /** 丢弃某个事务缓冲（失败/跳过之后调用，避免陈旧缓冲污染后续同 id 事件）。 */
    reset(compactionId) {
      const existed = tx.delete(compactionId);
      return { ok: true, removed: existed };
    },

    /** 只读状态（审计用，不含宿主对象）。 */
    status() {
      return {
        seen,
        latestEndSeedSeq,
        open: [...tx.values()].map((t) => ({
          compactionId: t.compactionId,
          startSeq: t.startSeq,
          summaries: t.summaries.length,
          hasCheckpoint: Boolean(t.checkpoint),
        })),
      };
    },
  };
}
