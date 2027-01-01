/**
 * VI Living Subject 01 · M3 — 原生动作来源核验（observe-only，纯判定，无副作用）
 *
 * 依据：`ze/living-subject-m3-host-evidence-20261009` 的取证事实与要求：
 *   `ctx.on('tools/result', (exec, result) => …, { global: true })` 回调里：
 *     - `exec.agent` **精确等于**注册的 Agent 对象（对象同一性）
 *     - `exec.agent.session` **精确等于**该会话的 live 对象
 *     - `exec.callId` 与该会话的 canonical `tool/call` / `tool/result` 对应
 *   取证脚本原文还断言：伪造的 `{callId, agent: {session}}` 字面量对象**必须不合格**。
 *
 * **本模块的定位**：它回答"这条执行是不是由受信 Agent 在该绑定会话上发起的"，
 * 是 S2（真实采纳来源）将来所需的**来源基底**。
 *
 * **它不做什么**（防误读）：
 *  - **不产生采纳**：不写 ledger、不生成 adopt/revise、不产生 `actorEvidenceRef`。
 *    "这是真的执行" ≠ "主体认领了某个解释"——后者仍需要人/主体的显式动作与权限。
 *  - **不读 JSON 身份**：任何形如 `{ actor: "subject" }` 的字段都不参与判定（只有对象同一性算数）。
 */

export const ACTION_REASON = {
  BAD_EXEC: 'exec must be the runtime callback object (object-like, not a primitive)',
  EXPECT_REQUIRED: 'expect.agent (the registered agent object) is required for identity comparison',
  AGENT_MISMATCH: 'exec.agent is not the registered agent object (identity check — JSON actor fields do not count)',
  SESSION_OBJECT_MISSING: 'exec.agent.session is missing',
  SESSION_MISMATCH: 'exec.agent.session is not the live session object for the expected sessionId',
  CALLID_REQUIRED: 'expect.callId is required — without the native callId this cannot claim canonical action verification',
  CALLID_MISMATCH: 'exec.callId does not match the expected native callId',
  NOT_BOUND: 'session binding check failed (resolver refused)',
  SUBJECT_MISMATCH: 'resolved subject does not match the expected subjectId',
  PORT_MISSING: 'a live-session port (getSession) is required for object-identity comparison',
};

/**
 * ⚠️ **不把"普通对象原型"当作身份要件**（设计复核 M3 复核第 3 项）：
 * Ze 的宿主取证证明的是**对象同一性**（`exec.agent === registeredAgent`），
 * 并未证明官方注册 Agent / callback 的 `exec` 一定是 POJO —— 若它是 class instance 或 proxy，
 * 用 `Object.getPrototypeOf(x) === Object.prototype` 会把**合法对象提前误拒**。
 * 因此这里只要求"可比对的对象"（非 null 的 object），身份判定完全交给 `===`。
 */
const isObjectLike = (v) => v !== null && typeof v === 'object';
const nonempty = (v) => typeof v === 'string' && v.length > 0;

/**
 * @param {{
 *   exec: unknown,
 *   resolver: { sessionOwner: (sid: string) => {ok: boolean, subjectId?: string, reason?: string} },
 *   ports: { getSession: (sid: string) => unknown },
 *   expect: { agent: object, sessionId: string, callId?: string, subjectId?: string },
 * }} args
 * @returns {{ok: true, sessionId: string, subjectId: string, callId: string|null} | {ok: false, reason: string, detail?: string}}
 */
export function verifyHostActionSource({ exec, resolver, ports, expect } = {}) {
  if (!isObjectLike(exec)) return { ok: false, reason: ACTION_REASON.BAD_EXEC };
  if (!isObjectLike(expect) || !isObjectLike(expect.agent) || !nonempty(expect.sessionId)) {
    return { ok: false, reason: ACTION_REASON.EXPECT_REQUIRED };
  }
  if (!isObjectLike(ports) || typeof ports.getSession !== 'function') return { ok: false, reason: ACTION_REASON.PORT_MISSING };
  if (!resolver || typeof resolver.sessionOwner !== 'function') return { ok: false, reason: ACTION_REASON.NOT_BOUND };

  // ① 绑定先行（与 source-ref 同一条纪律：先判定、后使用）。
  const owner = resolver.sessionOwner(expect.sessionId);
  if (!owner.ok) return { ok: false, reason: ACTION_REASON.NOT_BOUND, detail: owner.reason };
  if (expect.subjectId !== undefined && owner.subjectId !== expect.subjectId) {
    return { ok: false, reason: ACTION_REASON.SUBJECT_MISMATCH, detail: `${owner.subjectId} ≠ ${expect.subjectId}` };
  }

  // ② 对象同一性：exec.agent 必须**就是**注册的那个 Agent 对象。
  //    ⚠️ 这里是 identity，不是字段比较 —— 任何 JSON 里写 actor/role 的字样都不算数。
  if (exec.agent !== expect.agent) {
    return { ok: false, reason: ACTION_REASON.AGENT_MISMATCH };
  }

  // ③ 该 Agent 的 session 必须是**同一个 live 对象**（detach/rebind 会被这一步拦住）。
  const agentSession = exec.agent.session;
  if (agentSession === undefined || agentSession === null) return { ok: false, reason: ACTION_REASON.SESSION_OBJECT_MISSING };
  let live;
  try {
    live = ports.getSession(expect.sessionId);
  } catch (e) {
    return { ok: false, reason: ACTION_REASON.PORT_MISSING, detail: String(e?.message ?? e).slice(0, 160) };
  }
  if (live === undefined || agentSession !== live) {
    return { ok: false, reason: ACTION_REASON.SESSION_MISMATCH };
  }

  // ④ callId **必填**（设计复核 M3 复核第 3 项）：它是 native occurrence 的**精确坐标**，
  //    也是与"被解释的来源"并列的第二个坐标。缺失时不得自称 canonical action verified。
  if (!nonempty(expect.callId)) {
    return { ok: false, reason: ACTION_REASON.CALLID_REQUIRED };
  }
  if (exec.callId !== expect.callId) {
    return { ok: false, reason: ACTION_REASON.CALLID_MISMATCH, detail: `${String(exec.callId)} ≠ ${expect.callId}` };
  }

  return { ok: true, sessionId: expect.sessionId, subjectId: owner.subjectId, callId: exec.callId ?? null };
}
