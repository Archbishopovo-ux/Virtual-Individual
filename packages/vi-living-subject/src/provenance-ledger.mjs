/**
 * VI Living Subject 01 · T2 — 来源引用 + 解释/修订账本（追加式 sidecar）
 *
 * 依据：设计复核 方案 §2.2/§2.3 + M0 复核（2026-10-09）。
 *
 * 硬边界：
 *  - **引用不搬运**：`source.locator` 只是指针；原件仍在原处。指针可失效/未验证
 *    （HostPointer 的 `durability:'unproven'` 原样保留），因此引用必须允许 `UNVERIFIED:` 前缀。
 *  - **不自动晋升**：`adopt` / `revise` 必须有 `actor:'subject'` **且**带
 *    `actorEvidenceRef`（指向受信测试驱动的**模拟确认**）。普通用户输入 / 工具回执 /
 *    JEV 建议只允许写 `observe`，**永不**自动变成采纳或稳定人格。
 *  - ⚠️ **`SIMULATED-NOT-AUTHENTICATED`（M1 复核第 1 项）**：`actorEvidenceRef` 只是
 *    **清晰的模拟标识**，不是签名、不是 capability token、**不是主体授权**；任意调用方都能
 *    自行构造一个非空字符串。本模块**不声称**"任意 actor JSON 无法伪造主体采纳"。
 *    真实身份认证与采纳来源约束归 **M2 HOST-INTEGRATION BLOCKER**。
 *  - **session 绑定必须可验证**（M1 复核第 3 项）：带 `source.sessionId` 的写入需要注入
 *    `sessionOwner` 解析器，且该 session 必须归属本 ledger 的 subject；缺解析器即拒（fail-closed），
 *    不允许"只比 subjectId 字符串"就放行。
 *  - **追加式**：不覆盖、不删除。`revise` 产生新记录并引用旧记录；`withdraw` / `decline`
 *    只标记，不改写历史。
 *  - 本账本是 synthetic harness；真实主体采纳的 seam 未验证（SEAM-MAP U1/U3）。
 */

export const ACTIONS = ['observe', 'adopt', 'revise', 'decline', 'withdraw'];
export const SOURCE_KINDS = ['subject_event', 'user_input', 'tool_result', 'runtime_fact', 'document'];
export const LEDGER_SCHEMA = 'vi-living-subject-ledger/v1';
const MAX_STATEMENT = 2000;

export const LEDGER_REASON = {
  BAD_INPUT: '追加输入必须是一个普通对象（append input must be a plain object）',
  BAD_ACTION: `action must be one of [${ACTIONS.join(', ')}]`,
  BAD_SOURCE: 'source 必须是一个普通对象（source must be a plain object）',
  SOURCE_SUBJECT_MISMATCH: '拒绝：来源主体与本账本主体不一致，属跨主体写入（refused: source.subjectId does not match this ledger subject (cross-subject write)）',
  BAD_KIND: `source.kind must be one of [${SOURCE_KINDS.join(', ')}]`,
  BAD_EVENT_ID: 'source.eventId 必须是非空字符串（source.eventId must be a non-empty string）',
  BAD_LOCATOR: 'source.locator must be a non-empty string (use "UNVERIFIED:..." when the pointer is unproven)',
  NO_EVIDENCE_REF: 'adopt/revise 需要 actor 为 subject 且带 actorEvidenceRef，普通输入不会自动升格（adopt/revise requires actor:"subject" plus actorEvidenceRef (no auto-promotion of ordinary input)）',
  BAD_ACTOR: 'actor 必须是 subject 或 host_observation（actor must be "subject" or "host_observation"）',
  MISSING_PREVIOUS: 'revise/withdraw 需要 previousId（revise/withdraw requires previousId）',
  UNKNOWN_PREVIOUS: 'previousId 在本账本里不存在（previousId does not exist in this ledger）',
  CROSS_SUBJECT_PREVIOUS: '拒绝：previousId 属于另一个主体，属跨主体修订（refused: previousId belongs to another subject (cross-subject revision)）',
  STATEMENT_TOO_LONG: `statement must be a string of at most ${MAX_STATEMENT} chars`,
  WITHDRAW_OF_WITHDRAW: 'withdraw target is already withdrawn',
  NO_SESSION_RESOLVER: 'no sessionOwner resolver: cannot verify source.sessionId (fail-closed)',
  UNKNOWN_SESSION: 'source.sessionId is not a declared session',
  SESSION_SUBJECT_MISMATCH: 'refused: source.sessionId belongs to another subject',
  ADOPT_NEEDS_SESSION: 'adopt/revise requires a verifiable sessionId (session-less adoption refused)',
  LOCATOR_SESSION_MISMATCH: 'refused: source.locator points to a different session than source.sessionId',
  EVENTID_SESSION_MISMATCH: 'refused: source.eventId references a different session than source.sessionId',
};

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const nonempty = (v) => typeof v === 'string' && v.length > 0;

/**
 * @param {{subjectId: string, now?: () => string, sessionOwner?: (sessionId: string) => {ok: boolean, subjectId?: string, reason?: string}}} options
 *   `sessionOwner`：session→subject 的**可验证**解析器（通常传 `registry.subjectOfSession`）。
 *   写入带 `source.sessionId` 的记录时必须提供；缺失即拒，避免"只比 subjectId 字符串"就放行。
 */
export function createLedger({ subjectId, now = () => new Date().toISOString(), sessionOwner = null } = {}) {
  if (!nonempty(subjectId)) throw new TypeError('ledger requires an explicit subjectId');
  /** @type {Array<object>} */
  const entries = [];
  let counter = 0;

  const find = (id) => entries.find((e) => e.id === id);

  return {
    subjectId,

    /**
     * 追加一条解释动作。跨主体、无证据的采纳、缺 previousId 的修订一律拒（原因码）。
     * @returns {{ok: true, id: string} | {ok: false, reason: string, detail?: string}}
     */
    append(input) {
      if (!isPlainObject(input)) return { ok: false, reason: LEDGER_REASON.BAD_INPUT };
      const { action, source, previousId, statement, actor, actorEvidenceRef } = input;

      if (!ACTIONS.includes(action)) return { ok: false, reason: LEDGER_REASON.BAD_ACTION, detail: String(action) };

      // —— 来源引用（只存指针，不搬运原件）——
      if (!isPlainObject(source)) return { ok: false, reason: LEDGER_REASON.BAD_SOURCE };
      if (source.subjectId !== subjectId) return { ok: false, reason: LEDGER_REASON.SOURCE_SUBJECT_MISMATCH, detail: String(source.subjectId) };
      if (!SOURCE_KINDS.includes(source.kind)) return { ok: false, reason: LEDGER_REASON.BAD_KIND, detail: String(source.kind) };
      if (!nonempty(source.eventId)) return { ok: false, reason: LEDGER_REASON.BAD_EVENT_ID };
      if (!nonempty(source.locator)) return { ok: false, reason: LEDGER_REASON.BAD_LOCATOR };

      // —— 采纳类动作必须绑定可验证会话（QA 独立验证 N1 修正）——
      // 此前 sessionId 为 null 时会**跳过全部** session 校验，任何持有 ledger 的调用方
      // 都能写一条"无绑定采纳"并进入 current。采纳在语义上必然发生在某个会话里，
      // 因此 adopt/revise 一律要求可验证的 session。
      if ((action === 'adopt' || action === 'revise')
        && (source.sessionId === null || source.sessionId === undefined)) {
        return { ok: false, reason: LEDGER_REASON.ADOPT_NEEDS_SESSION, detail: action };
      }

      // —— session ↔ subject 绑定验证（M1 复核第 3 项；fail-closed）——
      // 带 sessionId 的记录必须能被解析器证明归属本 subject；否则任何"合法 subjectId + 外来 session"
      // 都能混进账本（direct append 绕过）。
      if (source.sessionId !== null && source.sessionId !== undefined) {
        if (typeof sessionOwner !== 'function') {
          return { ok: false, reason: LEDGER_REASON.NO_SESSION_RESOLVER, detail: String(source.sessionId) };
        }
        const owner = sessionOwner(source.sessionId);
        if (!owner || owner.ok !== true) {
          return { ok: false, reason: LEDGER_REASON.UNKNOWN_SESSION, detail: String(source.sessionId) };
        }
        if (owner.subjectId !== subjectId) {
          return { ok: false, reason: LEDGER_REASON.SESSION_SUBJECT_MISMATCH, detail: `${source.sessionId} → ${owner.subjectId}` };
        }

        // —— 指针本体也要与 session 一致（QA 独立验证 N2 修正）——
        // 只校验 sessionId 字符串三处相等还不够：locator / eventId 可以指向另一条会话的原件，
        // 形成"声明 A1、指针指向 B1"的记录。仅当指针前缀能**确证落在某个已声明会话**上时才拒。
        const loc = /^dsn:\/\/session\/([^/]+)\//.exec(source.locator);
        if (loc && loc[1] !== source.sessionId) {
          const otherLoc = sessionOwner(loc[1]);
          if (otherLoc && otherLoc.ok === true) {
            return { ok: false, reason: LEDGER_REASON.LOCATOR_SESSION_MISMATCH, detail: `${loc[1]} vs ${source.sessionId}` };
          }
        }
        const sep = source.eventId.lastIndexOf(':');
        if (sep > 0) {
          const prefix = source.eventId.slice(0, sep);
          if (prefix !== source.sessionId) {
            const otherEv = sessionOwner(prefix);
            if (otherEv && otherEv.ok === true) {
              return { ok: false, reason: LEDGER_REASON.EVENTID_SESSION_MISMATCH, detail: `${prefix} vs ${source.sessionId}` };
            }
          }
        }
      }

      // —— actor / 证据：这是"不自动晋升"的闸门 ——
      if (actor !== 'subject' && actor !== 'host_observation') return { ok: false, reason: LEDGER_REASON.BAD_ACTOR, detail: String(actor) };
      if (action === 'adopt' || action === 'revise') {
        // 只有受信测试驱动给出的模拟确认才算主体动作；普通输入不得自动认领。
        if (actor !== 'subject' || !nonempty(actorEvidenceRef)) {
          return { ok: false, reason: LEDGER_REASON.NO_EVIDENCE_REF, detail: action };
        }
      }

      // —— 修订链 ——
      let prev = null;
      if (action === 'revise' || action === 'withdraw') {
        if (!nonempty(previousId)) return { ok: false, reason: LEDGER_REASON.MISSING_PREVIOUS, detail: action };
        prev = find(previousId);
        if (!prev) return { ok: false, reason: LEDGER_REASON.UNKNOWN_PREVIOUS, detail: previousId };
        if (prev.source.subjectId !== subjectId) return { ok: false, reason: LEDGER_REASON.CROSS_SUBJECT_PREVIOUS, detail: previousId };
      }
      if (action === 'withdraw' && prev && prev.action === 'withdraw') {
        return { ok: false, reason: LEDGER_REASON.WITHDRAW_OF_WITHDRAW, detail: previousId };
      }

      // —— 有界文字 ——
      if (statement !== undefined && (typeof statement !== 'string' || statement.length > MAX_STATEMENT)) {
        return { ok: false, reason: LEDGER_REASON.STATEMENT_TOO_LONG };
      }

      counter += 1;
      const entry = {
        id: `${subjectId}#${String(counter).padStart(4, '0')}`,
        action,
        source: {
          subjectId: source.subjectId,
          sessionId: source.sessionId ?? null,
          kind: source.kind,
          eventId: source.eventId,
          locator: source.locator,
          digest: source.digest ?? null,
          // 指针的耐久性原样保留，绝不升级为"已验证"。
          durability: source.durability ?? 'unproven',
        },
        previousId: previousId ?? null,
        statement: statement ?? null,
        actor,
        actorEvidenceRef: actorEvidenceRef ?? null,
        recordedAt: now(),
      };
      entries.push(entry);
      return { ok: true, id: entry.id };
    },

    /** 只读快照（深拷贝，调用方无法改账本）。 */
    entries() {
      return entries.map((e) => JSON.parse(JSON.stringify(e)));
    },
    byId(id) {
      const e = find(id);
      return e ? JSON.parse(JSON.stringify(e)) : null;
    },
    get size() { return entries.length; },
    snapshot() {
      return { schema: LEDGER_SCHEMA, subjectId, entries: this.entries() };
    },
  };
}
