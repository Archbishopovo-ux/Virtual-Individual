/**
 * VI M6 · Continuity Reentry —— L1 编排状态机（唯一的状态持有者）
 *
 * 数据流（单向，没有从下游回到 sidecar 的边）：
 *   事件 → 见证 → 资格 → checkpoint 二次确认 → 去重 → 只读投影 → capsule → 注入 → 送达确认 → 撤走
 *
 * 关键次序（本层最重要的不变量）：
 *  **先判定、后查询。** `witness.confirm(end, {allowPending:true})` 先把**纯判据**（`end` 无 `error`
 *  键 / start+summary 配对 / 陈旧锁）跑完；只有这些通过，才做资格门（同步），最后才允许 async 的
 *  checkpoint 查询与 sidecar 读。任一前置失败 ⇒ **零宿主查询、零 sidecar 读**。
 *
 * fail-closed：任何一步不通过都**不注入**，并在账本里留下可解释的终态（`skipped` / `failed`）。
 * 所有异常在本层边界内 catch ⇒ 转成账本终态，**绝不抛回宿主的装配路径**。
 */

import crypto from 'node:crypto';
import {
  REENTRY_REASON, LEDGER_STATE, DEFAULT_BUDGET, DEFAULT_LIMITS,
  CAPSULE_MARKER_PREFIX, isPlainObject,
} from './contract.mjs';
import { createWitness } from './compaction-witness.mjs';
import { buildRecoveryCapsule } from './recovery-capsule.mjs';
import { renderCapsuleText } from './capsule-text.mjs';
import { systemMessageText, verifyCheckpointExistence } from './host/compaction-observer.mjs';

const isFn = (v) => typeof v === 'function';
const sha256Short = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex').slice(0, 16);

/**
 * @param {{
 *   config: object,
 *   ledger: object, injector: object, observer?: object,
 *   sidecar?: object|null,
 *   eligibility?: object|null,
 *   checkpointPredicate?: Function|null,
 *   readSession?: Function|null,
 *   now?: () => string,
 *   logger?: Function|null,
 * }} options
 */
export function createReentryController({
  config = {},
  ledger,
  injector,
  observer = null,
  sidecar = null,
  eligibility = null,
  checkpointPredicate = null,
  readSession = null,
  now = () => new Date().toISOString(),
  logger = null,
} = {}) {
  if (!isPlainObject(config)) throw new TypeError(`${REENTRY_REASON.BAD_CONFIG}: config must be a plain object`);
  if (!ledger || !isFn(ledger.append) || !isFn(ledger.has)) throw new TypeError(`${REENTRY_REASON.BAD_CONFIG}: ledger is required`);
  if (!injector || !isFn(injector.register)) throw new TypeError(`${REENTRY_REASON.BAD_CONFIG}: injector is required`);
  if (!eligibility || !isFn(eligibility.check)) throw new TypeError(`${REENTRY_REASON.BAD_CONFIG}: eligibility gate is required`);

  const budget = { ...DEFAULT_BUDGET, ...(isPlainObject(config.budget) ? config.budget : {}) };
  const limits = { ...DEFAULT_LIMITS, ...(isPlainObject(config.limits) ? config.limits : {}) };
  const witness = createWitness({ now });

  /** capsuleId → {compactionId, sessionId, endSeq, turnsSeen, chars} */
  const pending = new Map();
  let disposed = false;
  const stats = { events: 0, ends: 0, injected: 0, delivered: 0, skipped: 0, failed: 0, deduped: 0, unconfirmed: 0 };

  const log = (level, stage, detail) => {
    if (isFn(logger)) {
      try { logger(level, stage, detail); } catch { /* 日志异常不外溢 */ }
    }
  };

  const writeTerminal = (state, { compactionId, sessionId, endSeq, reason, capsuleId = null, capsuleHash = null, deliveredSeq = null }) => {
    const res = ledger.append({ compactionId, sessionId, endSeq, state, reason, capsuleId, capsuleHash, deliveredSeq });
    if (state === LEDGER_STATE.SKIPPED) stats.skipped += 1;
    if (state === LEDGER_STATE.FAILED) stats.failed += 1;
    if (!res.ok) log('warn', 'ledger', { reason: res.reason });
    witness.reset(compactionId);
    return { ok: false, stage: state, reason };
  };

  /** 撤走所有 pending（撤走判据之一：新 compaction/start、超轮、disable、dispose）。 */
  const withdrawAll = (reason) => {
    if (pending.size === 0) return { ok: true, withdrawn: 0 };
    let n = 0;
    let unrecorded = 0;
    for (const [capsuleId, p] of [...pending.entries()]) {
      const mk = ledger.mark(p.compactionId, LEDGER_STATE.DELIVERED_UNCONFIRMED, { capsuleId, sessionId: p.sessionId, reason: reason ?? REENTRY_REASON.DELIVERY_UNCONFIRMED });
      // 物理动作照常（撤走事实已发生）；但终态未落盘 ⇒ **绝不伪报** unconfirmed（记 failed 并留痕）。
      if (mk && mk.ok === true) {
        stats.unconfirmed += 1;
      } else {
        stats.failed += 1;
        unrecorded += 1;
        log('error', 'withdraw-mark-failed', { compactionId: p.compactionId, reason: mk?.reason ?? null });
      }
      pending.delete(capsuleId);
      n += 1;
    }
    injector.dispose();
    return { ok: true, withdrawn: n, unrecorded };
  };

  return {
    /**
     * 处理一条 session 事件（由 observer 串行转交）。
     * @param {object} session 官方 session 对象（权威源）
     * @param {{seq?: number, type?: string, data?: object}} event
     * @returns {Promise<object>}
     */
    async handleEvent(session, event) {
      if (disposed) return { ok: false, stage: 'disposed', reason: REENTRY_REASON.BAD_CONFIG };
      stats.events += 1;
      const type = typeof event?.type === 'string' ? event.type : '';

      // ── 轮次计数（送达确认等待窗口）──
      if (type === 'turn/start') {
        for (const [capsuleId, p] of [...pending.entries()]) {
          p.turnsSeen += 1;
          if (p.turnsSeen > limits.maxTurnsToConfirm) {
            const mk = ledger.mark(p.compactionId, LEDGER_STATE.DELIVERED_UNCONFIRMED, { capsuleId, sessionId: p.sessionId, reason: REENTRY_REASON.DELIVERY_UNCONFIRMED });
            // 同 withdrawAll 原则：物理撤走照常，但终态未落盘 ⇒ 不伪报 unconfirmed。
            if (mk && mk.ok === true) {
              stats.unconfirmed += 1;
            } else {
              stats.failed += 1;
              log('error', 'withdraw-mark-failed', { compactionId: p.compactionId, reason: mk?.reason ?? null });
            }
            pending.delete(capsuleId);
            injector.dispose();
            log('warn', 'withdraw', { reason: REENTRY_REASON.DELIVERY_UNCONFIRMED });
          }
        }
        return { ok: true, stage: 'turn' };
      }

      if (type === 'system/message') return this.confirmDelivery(session, event);

      if (type !== 'compaction/end') {
        if (type.startsWith('compaction/')) {
          // 新事务开始 ⇒ 上一枚胶囊若未确认送达，按「未确认」撤走
          if (type === 'compaction/start') withdrawAll(REENTRY_REASON.DELIVERY_UNCONFIRMED);
          witness.open(event);
        } else if (type === 'session/end-seed') {
          // 生命周期分界（上一进程 end-seed）：喂 witness 以建立**陈旧锁**（P2 ZE-M6-04）。
          // witness.open 已内置 end-seed 处理与 END_SEED_STALE 判据，此处仅「接通」转发。
          witness.open(event);
        }
        return { ok: true, stage: 'buffered' };
      }

      stats.ends += 1;
      const compactionId = typeof event?.data?.compactionId === 'string' ? event.data.compactionId : null;
      const endSeq = Number.isSafeInteger(event?.seq) ? event.seq : null;
      const sessionId = typeof session?.id === 'string' ? session.id : null;

      if (compactionId === null) {
        return { ok: false, stage: 'skipped', reason: REENTRY_REASON.ID_MISMATCH };
      }

      // ── ① 纯判据（零宿主查询、零 sidecar 读）──
      const pre = witness.confirm(event, { allowPending: true });
      if (!pre.ok && pre.pending !== true) {
        return writeTerminal(LEDGER_STATE.SKIPPED, { compactionId, sessionId, endSeq, reason: pre.reason });
      }

      // ── ② 资格门（同步；被拒时零查询） ──
      const elig = eligibility.check({ session });
      if (!elig.ok) {
        return writeTerminal(LEDGER_STATE.SKIPPED, { compactionId, sessionId, endSeq, reason: elig.reason });
      }

      // ── ③ checkpoint 二次确认（此后才允许 async 宿主查询） ──
      let checkpoint;
      try {
        checkpoint = await verifyCheckpointExistence({
          readSession,
          isCompactCheckpointSource: checkpointPredicate,
          sessionId: elig.sessionId,
          compactionId,
        });
      } catch (e) {
        checkpoint = { ok: false, reason: REENTRY_REASON.CHECKPOINT_QUERY_FAILED, detail: String(e?.message ?? e).slice(0, 160) };
      }

      // ── ③b 跨 await 重验：生命周期与资格代次（fail-closed，零读零注册）──
      // `verifyCheckpointExistence` 是 async：等待窗口内宿主可能撤销资格 / 换代次，或启用流程已
      // `dispose()`（L0 的 disable 走此路径）。await 返回后**必须**重验，否则在途任务会越过屏障去读
      // sidecar / 注册 section，把已关闭或已失效的编排「复活」。口径与入口一致：
      //   - disposed ⇒ 不写账本、不读、不注册（与入口 :104 同款 fail-closed）；
      //   - 资格失效 ⇒ 记 SKIPPED + 准确 reason；代次变化 ⇒ 记 SKIPPED + BINDING_CHANGED。
      if (disposed) {
        return { ok: false, stage: 'disposed', reason: REENTRY_REASON.BINDING_CHANGED };
      }
      const recheck = eligibility.check({ session });
      if (!recheck.ok) {
        return writeTerminal(LEDGER_STATE.SKIPPED, { compactionId, sessionId: elig.sessionId, endSeq, reason: recheck.reason });
      }
      if (recheck.snapshotVersion !== elig.snapshotVersion) {
        return writeTerminal(LEDGER_STATE.SKIPPED, { compactionId, sessionId: elig.sessionId, endSeq, reason: REENTRY_REASON.BINDING_CHANGED });
      }

      const final = witness.confirm(event, { checkpoint });
      if (!final.ok) {
        const state = final.reason === REENTRY_REASON.CHECKPOINT_QUERY_FAILED ? LEDGER_STATE.FAILED : LEDGER_STATE.SKIPPED;
        return writeTerminal(state, { compactionId, sessionId: elig.sessionId, endSeq, reason: final.reason });
      }
      const verdict = final.verdict;

      // ── ④ 去重（注入前查重；幂等） ──
      if (ledger.has(compactionId)) {
        stats.deduped += 1;
        witness.reset(compactionId);
        return { ok: true, stage: 'deduped', reason: REENTRY_REASON.ALREADY_CONSUMED, capsuleId: null };
      }

      // ── ⑤ 只读投影（唯一读 sidecar 的入口） ──
      if (!sidecar || !isFn(sidecar.currentSelf)) {
        return writeTerminal(LEDGER_STATE.SKIPPED, { compactionId, sessionId: elig.sessionId, endSeq, reason: REENTRY_REASON.NO_SIDECAR_HANDLE });
      }
      let projection;
      try {
        projection = sidecar.currentSelf();
      } catch (e) {
        return writeTerminal(LEDGER_STATE.FAILED, { compactionId, sessionId: elig.sessionId, endSeq, reason: REENTRY_REASON.SIDECAR_FAULT });
      }
      if (!isPlainObject(projection) || projection.ok !== true) {
        const reason = /closed/i.test(String(projection?.reason ?? '')) ? REENTRY_REASON.SIDECAR_CLOSED : REENTRY_REASON.SIDECAR_FAULT;
        return writeTerminal(LEDGER_STATE.FAILED, { compactionId, sessionId: elig.sessionId, endSeq, reason });
      }

      // ── ⑤b 主体一致性（P2 ZE-M6-03）：投影/句柄声明的主体必须与资格主体一致 ──
      // 合成句柄常不携带 subjectId（A1 交接桥已在 publish/take 期绑定主体，故「无声明」不拒）；
      // 一旦携带声明即**必须**一致：绝不把 foreign subject 的投影渲染成目标主体的历史。
      const claimedSubject = (typeof projection.subjectId === 'string' && projection.subjectId.length > 0)
        ? projection.subjectId
        : (typeof sidecar?.meta?.subjectId === 'string' && sidecar.meta.subjectId.length > 0 ? sidecar.meta.subjectId : null);
      if (claimedSubject !== null && claimedSubject !== elig.subjectId) {
        return writeTerminal(LEDGER_STATE.FAILED, { compactionId, sessionId: elig.sessionId, endSeq, reason: REENTRY_REASON.SUBJECT_MISMATCH });
      }

      // ── ⑥ capsule（纯函数） ──
      const capsule = buildRecoveryCapsule({
        projection,
        subjectId: elig.subjectId,
        sessionId: elig.sessionId,
        compactionId,
        endSeq: verdict.endSeq,
        budget,
        now,
      });
      if (capsule.status !== 'content') {
        return writeTerminal(LEDGER_STATE.SKIPPED, { compactionId, sessionId: elig.sessionId, endSeq, reason: capsule.skipReason ?? REENTRY_REASON.EMPTY_CURRENT });
      }

      // ── ⑦ 渲染（低权威措辞 + 禁用词闸 + 预算闸） ──
      const rendered = renderCapsuleText(capsule);
      if (!rendered.ok) {
        return writeTerminal(LEDGER_STATE.FAILED, { compactionId, sessionId: elig.sessionId, endSeq, reason: rendered.reason });
      }

      // ── ⑧ 持久去重占位（**先写盘、成功才允许注入**；P1 ZE-M6-02）──
      // 顺序反转为「先 append 后 register」：写盘失败 ⇒ 零注入、零 pending、如实记 failed。
      // 否则「先注册后 append（且未检查返回）」会让写盘失败时仍注入，且重启重放再注入一次。
      const capsuleHash = sha256Short(rendered.text);
      const placeholder = ledger.append({
        compactionId,
        sessionId: elig.sessionId,
        endSeq: verdict.endSeq,
        state: LEDGER_STATE.INJECTED,
        capsuleId: capsule.capsuleId,
        capsuleHash,
      });
      if (placeholder.ok !== true) {
        stats.failed += 1;
        log('error', 'ledger', { reason: placeholder.reason ?? REENTRY_REASON.LEDGER_WRITE_FAILED, stage: 'inject-placeholder', compactionId });
        witness.reset(compactionId);
        return { ok: false, stage: 'failed', reason: REENTRY_REASON.LEDGER_WRITE_FAILED };
      }

      // ── ⑨ 注入（一次性；text() 首次被调用即记 assembled） ──
      let assembledNoted = false;
      const textFn = () => {
        if (!assembledNoted) {
          assembledNoted = true;
          const m = ledger.mark(compactionId, LEDGER_STATE.ASSEMBLED, { capsuleId: capsule.capsuleId, sessionId: elig.sessionId });
          if (m.ok !== true) {
            // 文本已进组装路径、无法撤回；但状态留痕失败 **不得伪报成功**：记 failed + 撤走。
            stats.failed += 1;
            log('warn', 'ledger', { reason: m.reason ?? REENTRY_REASON.LEDGER_WRITE_FAILED, stage: 'assembled', compactionId });
            injector.dispose();
            pending.delete(capsule.capsuleId);
          }
        }
        return rendered.text;
      };
      const reg = injector.register(textFn);
      if (!reg.ok) {
        // 占位已写但未注入 ⇒ 封闭为 FAILED（不留 pending、不注册）。
        const m = ledger.mark(compactionId, LEDGER_STATE.FAILED, { reason: reg.reason, sessionId: elig.sessionId });
        if (m.ok !== true) log('warn', 'ledger', { reason: m.reason ?? REENTRY_REASON.LEDGER_WRITE_FAILED, stage: 'register', compactionId });
        stats.failed += 1;
        witness.reset(compactionId);
        return { ok: false, stage: 'failed', reason: reg.reason };
      }

      pending.set(capsule.capsuleId, { compactionId, sessionId: elig.sessionId, endSeq: verdict.endSeq, turnsSeen: 0, chars: rendered.chars });
      stats.injected += 1;
      log('info', 'inject', { capsuleId: capsule.capsuleId, chars: rendered.chars, order: injector?.status?.().order });
      return { ok: true, stage: 'injected', capsuleId: capsule.capsuleId, chars: rendered.chars, degraded: capsule.bounds.degraded };
    },

    /**
     * 送达确认（`system/message` 事件）。命中 pending 里的 capsuleId ⇒ `delivered` + 撤走。
     * @param {object} session
     * @param {{seq?: number, type?: string, data?: object}} event
     */
    confirmDelivery(session, event) {
      const text = systemMessageText(event);
      if (!text.includes(CAPSULE_MARKER_PREFIX) || pending.size === 0) return { ok: false, stage: 'no-match' };
      for (const [capsuleId, p] of [...pending.entries()]) {
        // ③ 会话绑定（P2 ZE-M6-03）：foreign session 不得确认目标会话的 capsule。
        if (session?.id !== p.sessionId) continue;
        if (!text.includes(capsuleId)) continue;
        const first = observer && isFn(observer.markDelivered) ? observer.markDelivered(capsuleId) : true;
        if (!first) return { ok: true, stage: 'already-delivered', capsuleId };
        const deliveredSeq = Number.isSafeInteger(event?.seq) ? event.seq : null;
        const mk = ledger.mark(p.compactionId, LEDGER_STATE.DELIVERED, { capsuleId, sessionId: p.sessionId, deliveredSeq });
        // 物理动作照常（送达事实已发生）：pending 移除 + section 撤走。
        pending.delete(capsuleId);
        injector.dispose();
        if (!mk || mk.ok !== true) {
          // 终态未落盘 ⇒ **绝不伪报 delivered**：不增 stats.delivered、不返回 stage:'delivered'。
          stats.failed += 1;
          log('error', 'delivered-mark-failed', { compactionId: p.compactionId, reason: mk?.reason ?? null });
          return { ok: false, stage: 'delivered-unrecorded', capsuleId, deliveredSeq };
        }
        stats.delivered += 1;
        log('info', 'ack', { capsuleId, deliveredSeq });
        return { ok: true, stage: 'delivered', capsuleId, deliveredSeq };
      }
      return { ok: false, stage: 'no-match' };
    },

    /** 显式撤走（超轮 / 新事务 / 禁用）。 */
    withdraw(reason = REENTRY_REASON.DELIVERY_UNCONFIRMED) {
      return withdrawAll(reason);
    },

    /** 收尾：撤走 + 解绑观察者（不触碰 sidecar 句柄本身）。 */
    dispose() {
      const w = withdrawAll(REENTRY_REASON.DELIVERY_UNCONFIRMED);
      if (observer && isFn(observer.stop)) observer.stop();
      disposed = true;
      return { ok: true, withdrawn: w.withdrawn };
    },

    /** 只读状态（审计用，不含宿主对象、不含正文）。 */
    status() {
      return {
        disposed,
        stats: { ...stats },
        pending: [...pending.entries()].map(([capsuleId, p]) => ({ capsuleId, compactionId: p.compactionId, turnsSeen: p.turnsSeen })),
        budget,
        limits,
        witness: witness.status(),
        injector: isFn(injector.status) ? injector.status() : null,
        ledger: isFn(ledger.status) ? ledger.status() : null,
        observer: observer && isFn(observer.status) ? observer.status() : null,
      };
    },
  };
}
