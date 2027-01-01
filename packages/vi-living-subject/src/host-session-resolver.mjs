/**
 * VI Living Subject 01 · M3 — 官方宿主会话 resolver（S1 薄适配，observe-only）
 *
 * 依据：`ze/living-subject-m3-host-evidence-20261009`（HOST-SEAMS-EXERCISED-BOUNDED / WORKBODY-ADAPTER-READY）
 * 与 `live-subject-m3-host-handoff-ze-20261009.md`。官方接口形状取自该轮取证脚本的真实调用（非推测）：
 *
 *   ctx.sessions.get(sessionId)                                   // 同步 → live 对象 | undefined
 *   await ctx.sessionQuery.readSession(sessionId)                 // async → { session, events }
 *   await ctx.sessionQuery.readEvent({sessionId, seq, before, after}) // async → { session, target, events, startSeq, endSeq }
 *   ctx.on('session/event', (session, event) => …, { global: true })  // 通知入口（event 为 frozen）
 *
 * 硬约束（泽的取证结论，逐条落到代码）：
 *  1. **同步 / 异步不匹配**：ledger 的 `sessionOwner()` 是同步接口，官方查询是 async。
 *     ⇒ 不可写成 `sid => ctx.sessionQuery.readSession(sid)`（那是 Promise）。
 *     ⇒ 本模块的做法：**唯一的 async 前置校验（`verify`）写入私有快照；同步 resolver 只读该快照**。
 *  2. **DSH header 没有 VI subjectId**（取证断言：`headerKeys.includes('subjectId') === false`）
 *     ⇒ 归属**只能**来自受信配置；preset / 标题 / 模型名 / 时间邻近**一律不授身份**。
 *  3. **detach / rebind / fault 必须让旧快照不可用**：同步读时重核 live 对象同一性。
 *  4. **映射缓存不是永久可达保证**：`invalidate()` / `dispose()` 之后一律拒。
 *  5. **observe-only**：本模块只回答"这个 session 属于哪个 subject"，不产生任何写入、
 *     不产生 adopt/revise、不注入、不触碰 sidecar。
 *  6. **跨 await 的读取方必须比对资格代次**：`sessionOwner()` 同步返回 `snapshotVersion`（内部资格代次，
 *     纯递增整数，不含任何宿主对象）。任何"先 `sessionOwner()` 判定、`await` 之后再用结果"的调用方
 *     （见 `resolveHostSourceRef`）都要在 await 前后比对该号：即便 subjectId 未变，只要快照被
 *     失效后重建（invalidate/dispose → 重新 verify），旧版本号也必然与新的不同，从而拒绝陈旧结果。
 */

export const HOST_REASON = {
  PORT_MISSING: '宿主端口缺失：必须提供 sessions.get 与 sessionQuery.readSession（host ports missing: sessions.get / sessionQuery.readSession are required）',
  BAD_BINDING: '可信绑定必须形如 { subjects: [{ subjectId, sessions: [...] }] }（trusted binding must be { subjects: [{ subjectId, sessions: [...] }] }）',
  NOT_VERIFIED: '会话尚未核验，同步解析器只读取已核验的快照（session is not verified yet — the sync resolver reads only a verified snapshot）',
  INVALIDATED: '快照已失效（解绑、重绑或故障），使用前需重新核验（snapshot invalidated (detach / rebind / fault) — re-verify before use）',
  SESSION_ABSENT: '宿主报告该会话不存在（host reports this session does not exist）',
  NOT_BOUND: '会话没有绑定到可信绑定里的任何主体（session is not bound to any subject in the trusted binding）',
  SUBJECT_MISMATCH: '会话绑定的是另一个主体（session is bound to a different subject）',
  QUERY_FAILED: '宿主查询失败（host query failed）',
  SESSION_DETACHED: '活会话身份自核验后发生变化，疑似解绑或重绑（live session identity changed since verification (detached / rebind suspected)）',
  SESSION_ID_MISSING: '宿主会话对象没有 id，无法确认身份，按关闭失败处理（host session object carries no id — cannot confirm identity (fail-closed)）',
  SUPERSEDED: '核验被取代：异步窗口里发生了失效或释放（verification superseded: an invalidate/dispose happened during the async window）',
  DISPOSED: '解析器已释放（resolver disposed）',
};

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const nonempty = (v) => typeof v === 'string' && v.length > 0;

/**
 * @param {{
 *   binding: {subjectId: string, sessions: string[], qualifiedBy: string}[],
 *   ports: { getSession: (sid: string) => unknown, readSession?: (sid: string) => Promise<any> },
 *   now?: () => string,
 * }} options
 */
export function createHostSessionResolver({ binding, ports, now = () => new Date().toISOString() } = {}) {
  if (!Array.isArray(binding)) throw new TypeError(HOST_REASON.BAD_BINDING);
  if (!isPlainObject(ports) || typeof ports.getSession !== 'function') {
    throw new TypeError(HOST_REASON.PORT_MISSING);
  }

  /** sessionId → subjectId（受信配置；**唯一**的归属来源） */
  const bound = new Map();
  for (const item of binding) {
    if (!isPlainObject(item) || !nonempty(item.subjectId) || !Array.isArray(item.sessions)) {
      throw new TypeError(HOST_REASON.BAD_BINDING);
    }
    // 独立资格校验：与 M1 的 SubjectRegistry 同一口径 —— 没有显式资格标记的声明不认。
    if (item.qualifiedBy !== 'explicit-config') throw new TypeError(HOST_REASON.BAD_BINDING);
    for (const sid of item.sessions) {
      if (!nonempty(sid)) throw new TypeError(HOST_REASON.BAD_BINDING);
      if (bound.has(sid) && bound.get(sid) !== item.subjectId) {
        throw new TypeError(HOST_REASON.SUBJECT_MISMATCH + ': ' + sid);
      }
      bound.set(sid, item.subjectId);
    }
  }

  /** 已验证快照：**唯一的**同步读取来源。 */
  const verified = new Map(); // sessionId → { subjectId, verifiedAt, liveness, snapshotVersion, anchor }
  let fault = null;   // 非 null ⇒ 一律拒（fault latch，只能靠重新 verify 解除）
  let disposed = false;
  // 代次（epoch）：invalidate / dispose 递增。**任何跨越 await 的路径都必须在 await 后比对**，
  // 否则一次挂起的 verify 会在作废之后把快照重新写回有效（异步窗口内的 TOCTOU）。
  let epoch = 0;
  // 快照资格代次（snapshotVersion）：每次**成功写入**快照分配一个新号（全局递增）。
  // 与 epoch 的分工：epoch 拦的是"写侧"（挂起的 verify 在作废后写回）；snapshotVersion 服务"读侧"
  // ——让**跨 await 的读取方**（如 `resolveHostSourceRef`）能比对"我判定时用的那份快照"是否还是当前那份。
  // 即便 subjectId 未变（同一 Subject 被失效后重建），旧版本号也必然与新号不同 ⇒ 陈旧结果可被拒。
  // 只存整数，**不携带任何宿主对象**。
  let snapshotVersionSeq = 0;

  /** 供审计：不返回任何宿主对象，只返回状态摘要。 */
  const snapshotOf = (sessionId) => {
    const v = verified.get(sessionId);
    return v ? { subjectId: v.subjectId, verifiedAt: v.verifiedAt, liveness: v.liveness, snapshotVersion: v.snapshotVersion, anchored: v.anchor !== undefined } : null;
  };

  return {
    /**
     * **唯一**写入快照的路径。async 前置校验：受信绑定 + 宿主存在性。
     * @returns {Promise<{ok: true, subjectId: string, liveness: 'live'|'cold'} | {ok: false, reason: string, detail?: string}>}
     */
    async verify(sessionId, { expectSubjectId } = {}) {
      if (disposed) return { ok: false, reason: HOST_REASON.DISPOSED };
      if (!nonempty(sessionId)) return { ok: false, reason: HOST_REASON.SESSION_ABSENT, detail: String(sessionId) };
      const startEpoch = epoch;   // async 窗口的代次基线

      const subjectId = bound.get(sessionId);
      if (subjectId === undefined) return { ok: false, reason: HOST_REASON.NOT_BOUND, detail: sessionId };
      if (expectSubjectId !== undefined && expectSubjectId !== subjectId) {
        return { ok: false, reason: HOST_REASON.SUBJECT_MISMATCH, detail: `${sessionId} → ${subjectId}` };
      }

      // ① 先看 live：官方 `ctx.sessions.get()` 是同步的，能拿到对象即"当前在场"。
      let anchor;
      let liveness = 'live';
      try {
        anchor = ports.getSession(sessionId);
      } catch (e) {
        return { ok: false, reason: HOST_REASON.QUERY_FAILED, detail: String(e?.message ?? e).slice(0, 200) };
      }

      if (anchor === undefined || anchor === null) {
        // ② live 不在：用官方 **async** 查询确认"冷存在"（取证已证：冷读不会把会话挂回 live）。
        liveness = 'cold';
        if (typeof ports.readSession !== 'function') {
          return { ok: false, reason: HOST_REASON.SESSION_ABSENT, detail: `${sessionId} (no readSession port for cold check)` };
        }
        try {
          const snap = await ports.readSession(sessionId);
          // ⚠️ 代次检查：等待期间若发生 invalidate/dispose，本次 verify 一律作废
          //    （否则会把已作废的快照重新写成有效态）。
          if (disposed || epoch !== startEpoch) return { ok: false, reason: HOST_REASON.SUPERSEDED, detail: sessionId };
          const session = snap?.session;
          if (!session) return { ok: false, reason: HOST_REASON.SESSION_ABSENT, detail: sessionId };
          // 身份核对（fail-closed）：官方返回的 session.id **必须存在且严格等于**请求 ID。
          // 只判"有值且不等"会放过 `{session:{}}` 这类缺 id 的返回 —— 那等于没有核对。
          // ⚠️ 只认官方 `session.id`：**不再回退 `sessionId` 别名**。别名兜底会让
          //    `{session:{sessionId: 请求ID}}`（无官方 id）也通过 —— 同样等于没有核对。
          const id = session.id;
          if (!nonempty(id)) return { ok: false, reason: HOST_REASON.SESSION_ID_MISSING, detail: sessionId };
          if (id !== sessionId) return { ok: false, reason: HOST_REASON.SESSION_ABSENT, detail: `${sessionId} ≠ ${id}` };
        } catch (e) {
          return { ok: false, reason: HOST_REASON.SESSION_ABSENT, detail: `${sessionId}: ${String(e?.message ?? e).slice(0, 160)}` };
        }
      }

      // 写入快照之前再确认一次（live 路径虽无 await，保持同一道闸的一致性）。
      if (disposed || epoch !== startEpoch) return { ok: false, reason: HOST_REASON.SUPERSEDED, detail: sessionId };

      verified.set(sessionId, {
        subjectId,
        verifiedAt: now(),
        liveness,
        // 每次成功写入分配一个新资格代次：供跨 await 的读取方比对（见模块头 §6）。
        snapshotVersion: ++snapshotVersionSeq,
        // 仅 live 时保留锚；冷会话不锚（它本就不该被当作在场）。
        anchor: liveness === 'live' ? anchor : undefined,
      });
      fault = null; // 一次成功校验解除故障锁存
      return { ok: true, subjectId, liveness };
    },

    /**
     * **同步** resolver（形状与 M1 的 `registry.subjectOfSession` 完全一致，可直接接进 ledger）。
     * 只读快照，不触碰宿主 —— 唯一例外是 live 锚同一性核对（同步 Map 查找）。
     *
     * 成功时**附带 `snapshotVersion`**（内部资格代次，纯递增整数）—— 供任何"判定后再 await"的
     * 调用方在 await 前后比对：版本号变化即表示快照在查询窗口内被替换/失效（即便 subjectId 相同），
     * 调用方应据此拒绝陈旧结果。既有字段（`ok` / `subjectId`）语义不变，此处为纯增量。
     * @returns {{ok: true, subjectId: string, snapshotVersion: number} | {ok: false, reason: string, detail?: string}}
     */
    sessionOwner(sessionId) {
      if (disposed) return { ok: false, reason: HOST_REASON.DISPOSED };
      if (fault !== null) return { ok: false, reason: HOST_REASON.INVALIDATED, detail: fault };
      const v = verified.get(sessionId);
      if (!v) return { ok: false, reason: HOST_REASON.NOT_VERIFIED, detail: String(sessionId) };
      // detach / rebind 检测：live 锚存在时，当前对象必须仍是同一个（泽：旧快照必须不可用）。
      if (v.anchor !== undefined) {
        let current;
        try {
          current = ports.getSession(sessionId);
        } catch {
          return { ok: false, reason: HOST_REASON.QUERY_FAILED, detail: String(sessionId) };
        }
        if (current !== v.anchor) {
          verified.delete(sessionId);
          return { ok: false, reason: HOST_REASON.SESSION_DETACHED, detail: String(sessionId) };
        }
      }
      return { ok: true, subjectId: v.subjectId, snapshotVersion: v.snapshotVersion };
    },

    /** 使快照失效（detach / rebind / 故障）。可选只失效一个 session，或全部。 */
    invalidate(reason, { sessionId } = {}) {
      const detail = typeof reason === 'string' && reason.length ? reason : 'unspecified';
      epoch += 1;   // 作废所有跨 await 的进行中 verify
      if (sessionId === undefined) {
        verified.clear();
        fault = detail;
      } else {
        verified.delete(sessionId);
      }
      return { ok: true, invalidated: sessionId ?? '*', detail };
    },

    /** 退出：之后一切查询一律拒（observe-only 适配不需要"重新打开"语义）。 */
    dispose() {
      disposed = true;
      epoch += 1;   // 同上：挂起的 verify 不得在退出后写回快照
      verified.clear();
      return { ok: true };
    },

    /** 只读状态（审计用；不含任何宿主对象）。 */
    status() {
      return {
        disposed,
        fault,
        verified: [...verified.keys()].map((sid) => ({ sessionId: sid, ...snapshotOf(sid) })),
      };
    },
  };
}
