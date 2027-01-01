/**
 * VI M6 · Continuity Reentry —— L3 资格门（fail-closed，**先判定后查询**）
 *
 * 依据：`docs/M6-R1-DESIGN.md` §5 #4 / §2.2，与 M5 `createHostSessionResolver` 的受信链同源：
 *  - **归属唯一来源**是受信配置（resolver 的 binding）；preset 名 / 标题 / 模型名 / 时间邻近
 *    **一律不授身份**；
 *  - `session.id` 只认官方 `Session` 对象上的 `id`（**不看别名**）；
 *  - `agentPreset` 只认官方 `sessionProjections.stateOf(session, 'agentPreset')`
 *    （**绝不用 `session.header.agentPreset` 兜底** —— M5 取证：header 里没有 VI 需要的权威字段）；
 *  - `sessionOwner()` 是**同步**接口；本层在**任何 async 宿主查询之前**先做完判定，
 *    并把 `snapshotVersion` 一并返回，供跨 await 的调用方比对（沿用 M5 `SOURCE_REASON` 口径）。
 *
 * 本层被拒绝时：**零宿主查询、零 sidecar 读**（连 `currentSelf()` 都不会被调用）。
 */

import { REENTRY_REASON } from '../contract.mjs';

/**
 * @param {{
 *   resolver: {sessionOwner: (sid: string) => {ok: boolean, subjectId?: string, snapshotVersion?: number, reason?: string}},
 *   allowedSessions: string[],
 *   expectedPreset: string,
 *   subjectId: string,
 *   stateOf?: ((target: any, key: string) => any) | null,
 * }} options
 */
export function createEligibilityGate({ resolver, allowedSessions = [], expectedPreset = 'sirius-active', subjectId, stateOf = null } = {}) {
  const allows = new Set(Array.isArray(allowedSessions) ? allowedSessions : []);

  return {
    /**
     * @param {{session?: object, sessionId?: string}} args `session` 来自官方 session/event 回调（权威源）
     * @returns {{ok: true, sessionId: string, subjectId: string, snapshotVersion: number, preset: string}
     *          | {ok: false, reason: string, detail?: string}}
     */
    check({ session, sessionId } = {}) {
      // ① 会话身份：只认官方 session.id
      const sid = session !== null && typeof session === 'object' && typeof session.id === 'string' && session.id.length > 0
        ? session.id
        : null;
      if (sid === null) {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_ALLOWED, detail: 'session carries no official id (fail-closed)' };
      }
      if (sessionId !== undefined && sessionId !== sid) {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_ALLOWED, detail: `event session.id ${sid} ≠ expected ${String(sessionId)}` };
      }
      // ② 精确 allowlist（同步，零查询）
      if (!allows.has(sid)) {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_ALLOWED, detail: 'session is not in allowedSessions' };
      }
      // ③ preset 权威读法：stateOf 端口缺失 ⇒ 独立失败面（不降级、不兜底 header）
      if (typeof stateOf !== 'function') {
        return { ok: false, reason: REENTRY_REASON.PRESET_PORT_MISSING, detail: 'sessionProjections.stateOf is required (header fallback is forbidden)' };
      }
      let preset;
      try {
        preset = stateOf(session, 'agentPreset');
      } catch (e) {
        return { ok: false, reason: REENTRY_REASON.PRESET_MISMATCH, detail: `stateOf threw: ${String(e?.message ?? e).slice(0, 120)}` };
      }
      if (preset !== expectedPreset) {
        return { ok: false, reason: REENTRY_REASON.PRESET_MISMATCH, detail: `${String(preset)} ≠ ${expectedPreset}` };
      }
      // ④ 归属（同步接口；此处之后才允许 async 查询）
      if (!resolver || typeof resolver.sessionOwner !== 'function') {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_VERIFIED, detail: 'host session resolver is required' };
      }
      const owner = resolver.sessionOwner(sid);
      if (!owner || owner.ok !== true) {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_VERIFIED, detail: String(owner?.reason ?? 'not verified') };
      }
      if (owner.subjectId !== subjectId) {
        return { ok: false, reason: REENTRY_REASON.SUBJECT_MISMATCH, detail: `${String(owner.subjectId)} ≠ ${subjectId}` };
      }
      // ⑤ 契约守卫：resolver 必须给出正整数资格代次（否则跨 await 的新鲜度比对会静默失效）
      if (!Number.isSafeInteger(owner.snapshotVersion) || owner.snapshotVersion <= 0) {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_VERIFIED, detail: 'sessionOwner() must return a positive snapshotVersion' };
      }
      return { ok: true, sessionId: sid, subjectId, snapshotVersion: owner.snapshotVersion, preset };
    },

    /**
     * 只读资格代次（供跨 await 的调用方在 await 前后比对）。
     * @param {string} sessionId
     * @returns {{ok: boolean, snapshotVersion?: number, reason?: string}}
     */
    snapshotVersion(sessionId) {
      if (!resolver || typeof resolver.sessionOwner !== 'function') {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_VERIFIED };
      }
      const owner = resolver.sessionOwner(sessionId);
      if (!owner || owner.ok !== true) return { ok: false, reason: REENTRY_REASON.SESSION_NOT_VERIFIED };
      if (!Number.isSafeInteger(owner.snapshotVersion) || owner.snapshotVersion <= 0) {
        return { ok: false, reason: REENTRY_REASON.SESSION_NOT_VERIFIED };
      }
      return { ok: true, snapshotVersion: owner.snapshotVersion };
    },
  };
}
