/**
 * VI Living Subject 01 · M5-A — S2 受信动作门控（true-adoption gate）
 *
 * 职责：把"原生工具动作"变成"可提交的主体解释动作"的**唯一**受信通道。两段式：
 *   ① 工具 execute 阶段（`begin`）：只做校验并**暂存 pending**，绝不写入任何持久层。
 *   ② 官方 `tools/result` 阶段（`complete`）：确认**官方明确成功态**（isError === false）、
 *      动作身份未变、**主体资格快照未变**、会话在**精确 allowlist** 内，才提交落账。
 *
 * 修复记录（2026-10-10 设计复核 M5 复核 P1–P3）：
 *  - P1 能力分离：写能力在 sidecar 侧拆分为独立 `writer` 句柄；本门控接收 `writer`（而非公开的
 *    只读 sidecar）。对外只读句柄无任何 append 方法。`occurrence` 的形状校验**不是认证**——
 *    持有 writer 即成受信边界内的一方；普通装配消费者拿不到 writer。
 *  - P2 精确会话 allowlist：`allowedSessions` 为**必须**的显式精确会话集，begin 与 complete 同时校验。
 *  - P3 结果收窄：只接受官方 `tools/result` 的**显式成功**（`result.isError === false`）；
 *    `{}` / `{isError:null}` / 其它非显式成功一律拒。推荐以 `bindSubjectActionGateToToolsResult`
 *    作为唯一提交接线（官方回调绑定）。
 *
 * 收口记录（2026-10-10 二次复核 · P3-only）：`createSubjectActionScope` = 私有 facade ——
 *  对外**不暴露** `complete`、不返回任何裸 handler；唯一提交通道 = 作用域内部绑定的官方
 *  `tools/result` listener；官方 native execute 入口由作用域产出的工具定义托管（手工调用也只会
 *  产生 pending，绝不落账）；`dispose()` 解绑并清 pending。直接使用 `createSubjectActionGate`
 *  仍属**白盒**用法，仅供受信装配与定向测试。
 *
 * 硬边界（承 M5 任务书）：
 *  - 两个来源坐标分离：被解释的 `sourceRef`（原件引用）与**本次动作自身的 canonical occurrence**
 *    （sessionId + callId + resultOk）分别记录，互不冒充。
 *  - `actorEvidenceRef` **不是输入**——它由本门控从已核验的 occurrence 派生；
 *    裸字符串在此结构上不存在入口。
 *  - 失败/超时/重复/callId 错/伪造 exec/跨 Subject/未列会话/资格变更 ⇒ 一律拒且**零写入**。
 *  - 不判断语义：它不评价"该不该采纳"，只回答"这次动作是否可信、可提交"。
 */

export const GATE_REASON = {
  BAD_INPUT: '门控输入必须是一个普通对象（gate input must be a plain object）',
  CLOSED: '门控已关闭（gate is closed）',
  BAD_ACTION: '动作必须是 adopt / revise / decline / withdraw 之一（action must be one of [adopt, revise, decline, withdraw]）',
  BAD_SOURCE_REF: 'sourceRef 必须是已解析的来源引用，须来自读取侧解析器（sourceRef must be a resolved source reference (from the read-side resolver)）',
  SOURCE_SUBJECT_MISMATCH: '拒绝：来源主体与执行主体不一致（refused: sourceRef.subjectId does not match the acting subject）',
  NOT_ALLOWED_SUBJECT: '拒绝：主体不在授权名单内（refused: subject is not in the authorized allowlist）',
  NOT_ALLOWED_SESSION: '拒绝：会话不在授权的精确会话名单内（refused: session is not in the authorized exact-session allowlist）',
  EVIDENCE_REJECTED: '原生动作证据被否：对象身份、活会话、callId、绑定任一项不符（native action evidence rejected (object identity / live session / callId / binding)）',
  DUPLICATE_PENDING: '这个 callId 已有待处理动作，属重复提交（a pending action for this callId already exists (duplicate submission)）',
  NO_PENDING: '这个 callId 没有待处理动作：已缺失或已完成（no pending action for this callId (missing or already completed)）',
  IDENTITY_CHANGED: '执行方身份在开始与结果之间发生变化（exec agent identity changed between begin and result）',
  RESULT_FAILED: '工具结果不是成功，动作未提交（tool result was not a success — action not committed）',
  RESULT_NOT_OFFICIAL_SUCCESS: 'tool result did not carry the official explicit success flag (isError must be false) — action not committed',
  NOT_QUALIFIED: 'subject qualification no longer valid at commit time',
  QUALIFICATION_CHANGED: 'subject qualification snapshot changed between begin and result (invalidate/rebind raced)',
  APPEND_FAILED: 'sidecar refused the entry',
};

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const nonempty = (v) => typeof v === 'string' && v.length > 0;
const SUBJECT_ACTIONS = ['adopt', 'revise', 'decline', 'withdraw'];

/**
 * @param {{
 *   resolver: { sessionOwner: (sid: string) => {ok: boolean, subjectId?: string, snapshotVersion?: number, reason?: string} },
 *   ports: { getSession: (sid: string) => unknown },
 *   verifyActionSource: (args: object) => {ok: boolean, reason?: string, detail?: string},
 *   writer: { appendSubjectAction: (input: object) => {ok: boolean, reason?: string, id?: string} },
 *   allowedSubjects: string[],
 *   allowedSessions: string[],   // 精确会话 allowlist（必须）
 *   now?: () => string,
 * }} options
 */
export function createSubjectActionGate(options = {}) {
  const { resolver, ports, verifyActionSource, writer, allowedSubjects, allowedSessions } = options;
  const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString();
  if (!resolver || typeof resolver.sessionOwner !== 'function') throw new TypeError('gate requires a session resolver');
  if (!isPlainObject(ports) || typeof ports.getSession !== 'function') throw new TypeError('gate requires ports.getSession');
  if (typeof verifyActionSource !== 'function') throw new TypeError('gate requires verifyActionSource');
  if (!writer || typeof writer.appendSubjectAction !== 'function') throw new TypeError('gate requires the private writer capability (not a public sidecar handle)');
  if (!Array.isArray(allowedSubjects) || allowedSubjects.length === 0 || allowedSubjects.some((s) => !nonempty(s))) {
    throw new TypeError('gate requires a non-empty allowedSubjects allowlist');
  }
  // allowedSessions 可以是静态数组，也可以是“当前会话”提供者（M7.5：不再按 session id 白名单授权）。
  const sessionProvider = typeof allowedSessions === 'function' ? allowedSessions : () => allowedSessions;
  if (!(typeof allowedSessions === 'function')) {
    if (!Array.isArray(allowedSessions) || allowedSessions.length === 0 || allowedSessions.some((s) => !nonempty(s))) {
      throw new TypeError('gate requires a non-empty exact allowedSessions allowlist or a session provider');
    }
  }
  const allowedSessionList = () => {
    let list;
    try {
      list = sessionProvider();
    } catch {
      return [];
    }
    return Array.isArray(list) ? list : [];
  };

  const pending = new Map();   // callId → record
  const log = [];
  let closed = false;
  const note = (stage, key, ok, reason, extra = {}) => { log.push({ at: now(), stage, key: key ?? null, ok, reason: reason ?? null, ...extra }); };

  return {
    /** ① execute 阶段。返回 pendingKey（= callId）或拒绝；**不产生任何持久写入**。 */
    begin(input) {
      if (closed) return { ok: false, reason: GATE_REASON.CLOSED };
      if (!isPlainObject(input)) return { ok: false, reason: GATE_REASON.BAD_INPUT };
      const { exec, action, sourceRef, previousId = null, statement = null, sessionId, subjectId, agent } = input;
      if (!SUBJECT_ACTIONS.includes(action)) return { ok: false, reason: GATE_REASON.BAD_ACTION, detail: String(action) };
      if (!allowedSubjects.includes(subjectId)) return { ok: false, reason: GATE_REASON.NOT_ALLOWED_SUBJECT, detail: String(subjectId) };
      if (!nonempty(sessionId)) return { ok: false, reason: GATE_REASON.BAD_INPUT, detail: 'sessionId' };
      if (!allowedSessionList().includes(sessionId)) {
        note('begin', exec?.callId, false, GATE_REASON.NOT_ALLOWED_SESSION, { detail: sessionId, action });
        return { ok: false, reason: GATE_REASON.NOT_ALLOWED_SESSION, detail: String(sessionId) };
      }
      if (!isPlainObject(sourceRef) || !nonempty(sourceRef.eventId) || !nonempty(sourceRef.locator) || !nonempty(sourceRef.kind)) {
        return { ok: false, reason: GATE_REASON.BAD_SOURCE_REF };
      }
      if (sourceRef.subjectId !== subjectId) return { ok: false, reason: GATE_REASON.SOURCE_SUBJECT_MISMATCH, detail: String(sourceRef.subjectId) };

      // 身份与归属：唯一入口 —— 对象同一性 + live session + callId + 绑定（复用 M3 适配器）。
      const callId = exec?.callId;
      const evidence = verifyActionSource({
        exec,
        resolver,
        ports,
        expect: { agent, sessionId, callId, subjectId },
      });
      if (!evidence.ok) {
        note('begin', callId, false, GATE_REASON.EVIDENCE_REJECTED, { detail: evidence.reason ?? null, action });
        return { ok: false, reason: GATE_REASON.EVIDENCE_REJECTED, detail: evidence.reason ?? null };
      }
      if (!nonempty(callId)) return { ok: false, reason: GATE_REASON.BAD_INPUT, detail: 'exec.callId' };
      if (pending.has(callId)) {
        note('begin', callId, false, GATE_REASON.DUPLICATE_PENDING, { action });
        return { ok: false, reason: GATE_REASON.DUPLICATE_PENDING, detail: callId };
      }
      const owner = resolver.sessionOwner(sessionId);
      if (!owner.ok || owner.subjectId !== subjectId || !Number.isSafeInteger(owner.snapshotVersion)) {
        note('begin', callId, false, GATE_REASON.NOT_QUALIFIED, { detail: owner.reason ?? null, action });
        return { ok: false, reason: GATE_REASON.NOT_QUALIFIED, detail: owner.reason ?? null };
      }

      pending.set(callId, {
        action, sourceRef, previousId, statement, sessionId, subjectId,
        agentRef: exec.agent, callId,
        qualificationVersion: owner.snapshotVersion,
        startedAt: now(),
      });
      note('begin', callId, true, null, { action, subjectId, sessionId, qualificationVersion: owner.snapshotVersion });
      return { ok: true, pendingKey: callId };
    },

    /** ② 官方 tools/result 阶段。只有**显式成功**且一切未变才提交；否则拒绝并丢弃 pending。 */
    complete({ exec, result } = {}) {
      if (closed) return { ok: false, reason: GATE_REASON.CLOSED };
      const callId = exec?.callId;
      const p = nonempty(callId) ? pending.get(callId) : undefined;
      if (!p) {
        note('complete', callId, false, GATE_REASON.NO_PENDING);
        return { ok: false, reason: GATE_REASON.NO_PENDING, detail: String(callId) };
      }
      pending.delete(callId);
      if (!allowedSessionList().includes(p.sessionId)) {
        note('complete', callId, false, GATE_REASON.NOT_ALLOWED_SESSION, { action: p.action, detail: p.sessionId });
        return { ok: false, reason: GATE_REASON.NOT_ALLOWED_SESSION, detail: String(p.sessionId) };
      }
      if (exec.agent !== p.agentRef) {
        note('complete', callId, false, GATE_REASON.IDENTITY_CHANGED, { action: p.action });
        return { ok: false, reason: GATE_REASON.IDENTITY_CHANGED };
      }
      // P3：只接受官方 `tools/result` 的**显式成功**（isError === false）。`{}`/`{isError:null}` 一律拒。
      if (!isPlainObject(result) || result.isError !== false) {
        const reason = isPlainObject(result) && result.isError === true ? GATE_REASON.RESULT_FAILED : GATE_REASON.RESULT_NOT_OFFICIAL_SUCCESS;
        note('complete', callId, false, reason, { action: p.action });
        return { ok: false, reason };
      }
      const owner = resolver.sessionOwner(p.sessionId);
      if (!owner.ok || owner.subjectId !== p.subjectId) {
        note('complete', callId, false, GATE_REASON.NOT_QUALIFIED, { detail: owner.reason ?? null, action: p.action });
        return { ok: false, reason: GATE_REASON.NOT_QUALIFIED, detail: owner.reason ?? null };
      }
      if (owner.snapshotVersion !== p.qualificationVersion) {
        note('complete', callId, false, GATE_REASON.QUALIFICATION_CHANGED, { action: p.action, from: p.qualificationVersion, to: owner.snapshotVersion });
        return { ok: false, reason: GATE_REASON.QUALIFICATION_CHANGED, detail: `v${p.qualificationVersion} → v${owner.snapshotVersion}` };
      }

      const occurrence = {
        kind: 'native_tool_occurrence',
        sessionId: p.sessionId,
        callId: p.callId,
        resultOk: true,
        agentIdentity: 'registered-agent-object',
        qualificationVersion: owner.snapshotVersion,
        source: 'official_tools_result_callback',
      };
      const r = writer.appendSubjectAction({
        action: p.action,
        source: p.sourceRef,
        previousId: p.previousId,
        statement: p.statement,
        actor: 'subject',
        // 派生引用：由已核验 occurrence 生成；**不是输入参数**，裸字符串无入口。
        actorEvidenceRef: `verified-action://${p.sessionId}/${p.callId}`,
        occurrence,
      });
      if (!r.ok) {
        note('complete', callId, false, GATE_REASON.APPEND_FAILED, { detail: r.reason ?? null, action: p.action });
        return { ok: false, reason: GATE_REASON.APPEND_FAILED, detail: r.reason ?? null };
      }
      note('complete', callId, true, null, { action: p.action, entryId: r.id });
      return { ok: true, id: r.id, entryId: r.id };
    },

    /** 只读观测：待提交表与门控日志（证据用；不暴露给业务写入路径）。 */
    pendingCount() { return pending.size; },
    log() { return log.map((x) => ({ ...x })); },
    close() { closed = true; pending.clear(); return { ok: true }; },
  };
}

/**
 * P3 官方接线：把门控的提交口绑定到官方 `tools/result` 回调（推荐唯一提交入口）。
 * 仅当 `exec.agent === agent`（可选约束）时处理；逐次调用 `gate.complete`，
 * 并通过 `onCommit` 把裁决回传给调用方（observer 异常不会破坏该 seam）。
 * @param {{ctx: object, gate: object, agent?: object, onCommit?: (r: {exec: object, result: object, verdict: object}) => void}} args
 */
export function bindSubjectActionGateToToolsResult({ ctx, gate, agent, onCommit } = {}) {
  if (!ctx || typeof ctx.on !== 'function') throw new TypeError('bind requires the official ctx (ctx.on)');
  if (!gate || typeof gate.complete !== 'function') throw new TypeError('bind requires a gate');
  const handler = (exec, result) => {
    if (agent !== undefined && exec?.agent !== agent) return;
    const verdict = gate.complete({ exec, result });
    if (typeof onCommit === 'function') {
      try { onCommit({ exec, result, verdict }); } catch { /* observer must not break the seam */ }
    }
  };
  ctx.on('tools/result', handler, { global: true });
  return { ok: true, handler };
}

// ════════════════════════════════════════════════════════════════════
// P3 收口（2026-10-10 设计复核 二次复核）：受信提交作用域（私有 facade）
// ════════════════════════════════════════════════════════════════════

export const SCOPE_REASON = {
  DISPOSED: 'scope is disposed — no further execution or commits',
  ALREADY_BOUND: 'scope already bound to a tools/result callback',
  NEEDS_CTX: 'bind requires the official ctx (ctx.on)',
};

/**
 * 受信提交作用域：把「pending → 官方回调 → 提交」整条链封在作用域内部。
 *
 *  - 内部持有 gate；对外**不暴露** `complete`、不返回任何裸 handler；
 *  - 唯一提交通道 = `bindToolsResult()` 注册的官方 `tools/result` listener；
 *  - 官方 native execute 入口 = `toolDefinition()` 产出的工具定义（execute 只走 `handleExecute`；
 *    即使被手工调用也**只产生 pending，绝不落账**）；
 *  - `dispose()`：解绑 + 清 pending + 关闭（之后 handleExecute / commit 一律拒）。
 *
 * 边界：这是**受信调用方的能力分配**（持有本 scope 的装配方即可信）；不是文件系统级绝对安全声明。
 *
 * @param {{
 *   resolver: object, ports: { getSession: Function, readEvent?: Function },
 *   resolveSourceRef: Function, verifyActionSource: Function, writer: object,
 *   allowedSubjects: string[], allowedSessions: string[], now?: () => string,
 * }} options
 */
export function createSubjectActionScope(options = {}) {
  const { resolver, ports, resolveSourceRef, verifyActionSource, writer, allowedSubjects, allowedSessions } = options;
  const gate = createSubjectActionGate({ resolver, ports, verifyActionSource, writer, allowedSubjects, allowedSessions, now: options.now });
  let active = true;
  let bound = false;
  const scope = {
    /** 官方 native execute 的受信入口：解析来源坐标 → **仅建立 pending（零写入）**。 */
    async handleExecute(args, exec, { agent, sessionId, subjectId, afterBegin } = {}) {
      if (!active) return { ok: false, reason: SCOPE_REASON.DISPOSED };
      const p = typeof args === 'string' ? JSON.parse(args) : (args ?? {});
      let sourceRef = null;
      if (p.source) {
        try {
          if (typeof resolveSourceRef !== 'function') throw new Error('no resolveSourceRef');
          const resolved = await resolveSourceRef({ ports: { readEvent: ports?.readEvent }, resolver, sessionId, seq: p.source.seq, subjectId });
          if (resolved && resolved.ok === true) sourceRef = resolved.sourceRef;
        } catch { /* resolve 失败 ⇒ sourceRef 保持 null ⇒ begin 会拒 */ }
      }
      const b = gate.begin({ exec, action: p.action, sourceRef, previousId: p.previousId ?? null, statement: p.statement ?? null, sessionId, subjectId, agent });
      if (typeof afterBegin === 'function') await afterBegin({ params: p, began: b });
      return b;
    },
    /** 产出可直接注册进官方 tool runtime 的定义（**不注册**；挂载由启用流程显式执行）。 */
    toolDefinition({ name, description, agent, sessionId, subjectId, afterBegin } = {}) {
      return {
        name,
        description,
        parameters: {},
        execute: (args, exec) => scope.handleExecute(args, exec, {
          agent: agent ?? exec?.agent,
          sessionId: typeof sessionId === 'string' && sessionId ? sessionId : exec?.agent?.session?.id,
          subjectId,
          afterBegin,
        }),
      };
    },
    /** 唯一提交通道：绑定官方 `tools/result` 回调（**不返回 handler**）。 */
    bindToolsResult({ ctx, agent, onCommit } = {}) {
      if (!active) return { ok: false, reason: SCOPE_REASON.DISPOSED };
      if (bound) return { ok: false, reason: SCOPE_REASON.ALREADY_BOUND };
      if (!ctx || typeof ctx.on !== 'function') return { ok: false, reason: SCOPE_REASON.NEEDS_CTX };
      const handler = (exec, result) => {
        if (!active) return; // 解绑后失效（listener 无法从外部摘除时的机内闸）
        if (agent !== undefined && exec?.agent !== agent) return;
        const verdict = gate.complete({ exec, result });
        if (typeof onCommit === 'function') {
          try { onCommit({ exec, result, verdict }); } catch { /* observer must not break the seam */ }
        }
      };
      ctx.on('tools/result', handler, { global: true });
      bound = true;
      return { ok: true, bound: true };
    },
    /** 只读观测（证据用）。 */
    pendingCount() { return gate.pendingCount(); },
    log() { return gate.log(); },
    /** 退出/禁用：解绑 + 清 pending + 关闭（幂等）。 */
    dispose() {
      active = false;
      gate.close();
      return { ok: true, disposed: true };
    },
  };
  return scope;
}
