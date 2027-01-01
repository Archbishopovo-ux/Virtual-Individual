/**
 * VI Living Subject 01 · M3 — 官方原件引用解析（observe-only）
 *
 * 依据：`ze/living-subject-m3-host-evidence-20261009` 的取证事实：
 *   `await ctx.sessionQuery.readEvent({ sessionId, seq, before: 0, after: 0 })`
 *     → `{ session, target, events, startSeq, endSeq }`
 *   取证要求：**必须核** `window.session.id` / `window.target.seq` / `type`，必要时 `callId`。
 *
 * 硬约束：
 *  - **先判定、后查询**：任何查询之前必须先通过会话归属判定（`resolver.sessionOwner`），
 *    不允许"先读再判"——那等于先碰了私人历史再问能不能碰。
 *  - **await 之后重核归属 + 资格代次**：`readEvent` 是 async，查询窗口内可能发生
 *    detach / rebind / invalidate → 以**同一 Subject** 重新 verify()。因此 await 后不仅要重查
 *    归属，还要比对 `sessionOwner().snapshotVersion`（资格代次）：版本变化即 `BINDING_CHANGED`
 *    （即便 subjectId 未变）。仅比 ok/subjectId 会放过"同 Subject 失效后重建"的竞态。
 *    `snapshotVersion` 为**契约必需**：resolver 未返回正整数代次即在查询前拒
 *    （`RESOLVER_VERSION_MISSING`，fail-closed）—— 否则比对会静默退化为放行。
 *    语义契约：resolver 须在**每次成功写入 / 重建快照后**返回**严格递增**的新号（同一快照重复读取同号）；
 *    恒号（违反契约）本模块**无法代检** —— 信任边界。
 *  - **隐私声明不许夸大**：`before/after` 为 0 只**缩小返回窗口**，实现仍可能在进程内加载整份日志。
 *    因此本模块**不得**被描述为"底层从未读取其他正文"；对外只输出**必要指针**。
 *  - **类型不推断、不升格**：官方 `event.type` 必须命中可信映射；未列出即拒（不给默认值）。
 *  - 只读：本模块不写、不 append、不改任何原件（取证已证 read handle 的 append 会被拒）。
 */

export const SOURCE_REASON = {
  PORT_MISSING: 'host readEvent port is required',
  BINDING_REQUIRED: 'a host session resolver is required (binding check must precede any query)',
  NOT_BOUND: 'session is not verified/bound — refusing to query the host',
  SUBJECT_MISMATCH: 'resolved session subject does not match the requested subject',
  BAD_REQUEST: 'request must carry non-empty sessionId and an integer seq',
  QUERY_FAILED: 'host readEvent failed',
  WINDOW_MISSING: 'host returned no window/target',
  SESSION_ID_MISSING: 'window.session carries no id — cannot confirm identity (fail-closed)',
  SESSION_MISMATCH: 'window.session.id does not match the requested sessionId',
  RESOLVER_VERSION_MISSING: 'sessionOwner() must return a snapshotVersion — without it freshness cannot be checked (fail-closed)',
  BINDING_CHANGED: 'binding became invalid during the host query (detach / rebind / invalidate raced the read)',
  SEQ_MISMATCH: 'window.target.seq does not match the requested seq',
  TYPE_MISMATCH: 'window.target.type does not match the expected type',
  CALLID_MISMATCH: 'window.target callId does not match the expected callId',
  UNMAPPED_TYPE: 'event type is not in the trusted mapping (no default)',
};

/**
 * 官方 `event.type` → `SourceRef.kind` 的**可信映射**（唯一允许的类型来源；未列出即拒）。
 * 用 Map：对象字面量会命中原型链键，使"未映射即拒"失效（M1 已踩过 N0）。
 */
const HOST_TYPE_TO_KIND = new Map([
  ['user/message', 'user_input'],
  ['assistant/message', 'subject_event'],
  ['tool/call', 'tool_result'],    // 工具调用（发起）
  ['tool/result', 'tool_result'],  // 工具结果
]);

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const nonempty = (v) => typeof v === 'string' && v.length > 0;
const isSeq = (v) => Number.isSafeInteger(v) && v >= 0;

/**
 * 解析一条官方原件，产出账本可用的 `SourceRef`（只存指针，不搬运正文）。
 *
 * @param {{
 *   ports: { readEvent: (req: {sessionId: string, seq: number, before: number, after: number}) => Promise<any> },
 *   resolver: { sessionOwner: (sid: string) => {ok: boolean, subjectId?: string, snapshotVersion: number, reason?: string} },
 *     ⚠️ `snapshotVersion` 是**必需契约**（正整数内部资格代次）：成功返回缺它即拒
 *        （`SOURCE_REASON.RESOLVER_VERSION_MISSING`），fail-closed —— 否则 E2 的 await 后新鲜度比对会静默失效。
 *     ⚠️ 语义契约：resolver 须在**每次成功写入 / 重建快照后**返回**严格递增**的新号
 *        （同一快照的多次读取返回**同一号**）。本模块的判据：查询前后**同号 ⇒ 未变**；
 *        **异号 ⇒ 快照已被替换 / 失效 ⇒ `BINDING_CHANGED`**。若 resolver 违反该契约
 *        （例如返回恒定正整数），**本模块无法代检** —— 属**信任边界**（见 docs §6.2 残余边界）。
 *   sessionId: string, seq: number,
 *   subjectId?: string,
 *   expectType?: string, expectCallId?: string,
 * }} args
 */
export async function resolveHostSourceRef({ ports, resolver, sessionId, seq, subjectId, expectType, expectCallId }) {
  if (!isPlainObject(ports) || typeof ports.readEvent !== 'function') return { ok: false, reason: SOURCE_REASON.PORT_MISSING };
  if (!resolver || typeof resolver.sessionOwner !== 'function') return { ok: false, reason: SOURCE_REASON.BINDING_REQUIRED };
  if (!nonempty(sessionId) || !isSeq(seq)) return { ok: false, reason: SOURCE_REASON.BAD_REQUEST };

  // ① **先判定**（同步，不触碰任何宿主查询）。
  const owner = resolver.sessionOwner(sessionId);
  if (!owner.ok) return { ok: false, reason: SOURCE_REASON.NOT_BOUND, detail: owner.reason };
  if (subjectId !== undefined && owner.subjectId !== subjectId) {
    return { ok: false, reason: SOURCE_REASON.SUBJECT_MISMATCH, detail: `${owner.subjectId} ≠ ${subjectId}` };
  }
  // 记下**判定时所依据快照的资格代次**，await 之后必须与新的快照比对（见 ⑤）。
  const ownerVersion = owner.snapshotVersion;
  // 🚪 契约守卫（fail-closed）：resolver **必须**提供正整数资格代次，否则 ⑤ 的版本比对会退化为
  //    `undefined !== undefined → false`（静默放行）。若未来换上一个「只返回 {ok, subjectId}」的
  //    resolver，E2 会无声失效 —— 与 fail-closed 原则冲突。故此处在**任何宿主查询之前**先拒。
  //    （守卫置于 `readEvent` 之前：被拒时保证宿主查询零调用。）
  //    ⚠️ 本守卫只强制"存在正整数版本"；E2 的比对**还信任** resolver 遵守
  //    「每次成功写入 / 重建快照后返回**严格递增**新号（同一快照重复读取返回同一号）」的契约。
  //    若外部 resolver 返回恒定号，查询窗口内版本不变 ⇒ 比对不触发 —— 此为本模块无法代检的**信任边界**。
  if (!Number.isSafeInteger(ownerVersion) || ownerVersion <= 0) {
    return { ok: false, reason: SOURCE_REASON.RESOLVER_VERSION_MISSING, detail: 'sessionOwner() must return snapshotVersion' };
  }

  // ② 后查询（async，只取极小窗口）。
  let window;
  try {
    window = await ports.readEvent({ sessionId, seq, before: 0, after: 0 });
  } catch (e) {
    return { ok: false, reason: SOURCE_REASON.QUERY_FAILED, detail: String(e?.message ?? e).slice(0, 200) };
  }
  if (!isPlainObject(window) || !isPlainObject(window.target)) return { ok: false, reason: SOURCE_REASON.WINDOW_MISSING };

  // ③ 三/四重核对（取证要求：session.id / target.seq / type，必要时 callId）。
  // ⚠️ session.id **必须存在且严格等于**请求 ID（fail-closed）。只判"有值且不等"会放过
  //    `{target:…, session:{}}` 这类缺 id 的返回 —— 那等于没有核对。
  // ⚠️ **只认官方 `window.session.id`**：不再回退 `sessionId` 别名 —— 别名兜底会放过
  //    `{session:{sessionId: 请求ID}}`（无官方 id），同样等于没有核对。
  const winSessionId = window.session?.id;
  if (!nonempty(winSessionId)) {
    return { ok: false, reason: SOURCE_REASON.SESSION_ID_MISSING, detail: `${sessionId} (host returned no session id)` };
  }
  if (winSessionId !== sessionId) {
    return { ok: false, reason: SOURCE_REASON.SESSION_MISMATCH, detail: `${winSessionId} ≠ ${sessionId}` };
  }
  if (window.target.seq !== seq) {
    return { ok: false, reason: SOURCE_REASON.SEQ_MISMATCH, detail: `${window.target.seq} ≠ ${seq}` };
  }
  const type = window.target.type;
  if (expectType !== undefined && type !== expectType) {
    return { ok: false, reason: SOURCE_REASON.TYPE_MISMATCH, detail: `${type} ≠ ${expectType}` };
  }
  if (expectCallId !== undefined) {
    const callId = window.target.data?.callId ?? window.target.data?.message?.toolCallId ?? null;
    if (callId !== expectCallId) {
      return { ok: false, reason: SOURCE_REASON.CALLID_MISMATCH, detail: `${callId} ≠ ${expectCallId}` };
    }
  }

  // ④ 类型映射（未列出即拒，绝不默认 subject_event）。
  const kind = HOST_TYPE_TO_KIND.get(type);
  if (kind === undefined) return { ok: false, reason: SOURCE_REASON.UNMAPPED_TYPE, detail: String(type) };

  // ⑤ **await 之后重查归属**：查询窗口内若发生 detach / rebind / invalidate，
  //    这条原件引用一律作废（否则会以"已失效的归属"对外返回 ok:true）。
  const ownerAfter = resolver.sessionOwner(sessionId);
  if (!ownerAfter.ok) {
    return { ok: false, reason: SOURCE_REASON.BINDING_CHANGED, detail: ownerAfter.reason };
  }
  if (ownerAfter.subjectId !== owner.subjectId) {
    return { ok: false, reason: SOURCE_REASON.BINDING_CHANGED, detail: `subject changed during query: ${owner.subjectId} → ${ownerAfter.subjectId}` };
  }
  // 资格代次比对（E2）：仅比 ok/subjectId 不足以发现"同一 Subject 失效后重建"的竞态 ——
  // invalidate() 后以**同一 Subject** 重新 verify() 会返回 ok:true 且 subjectId 不变，
  // 但判定时所用的旧快照已被替换。判据：**同号 ⇒ 未变**；**异号 ⇒ 快照已被替换 / 失效 ⇒ 拒**。
  // （依赖 resolver 的"每次成功写入严格递增"契约；违反者本模块无法代检 —— 信任边界，见 JSDoc / §6.2。）
  if (ownerAfter.snapshotVersion !== ownerVersion) {
    return { ok: false, reason: SOURCE_REASON.BINDING_CHANGED, detail: `snapshot replaced/invalidated during query: v${ownerVersion} → v${ownerAfter.snapshotVersion}` };
  }

  return {
    ok: true,
    sourceRef: {
      subjectId: owner.subjectId,
      sessionId,
      kind,
      eventId: `${sessionId}:${seq}`,
      // 只留指针：可定位即可，不含正文。
      locator: `dsn://session/${sessionId}/seq/${seq}`,
      digest: null,          // 需要时由调用方另行计算（本模块不解读为"已验证"）
      durability: 'unproven', // 取证边界：存在性已核，长期可达性未证
      hostType: type,        // 保留官方 type 原文，供审计比对
    },
  };
}

/** 供调用方/测试复用：查询前判定所需的最小前置条件（不触碰宿主）。 */
export function canQueryHostSource({ resolver, sessionId }) {
  if (!resolver || typeof resolver.sessionOwner !== 'function') return { ok: false, reason: SOURCE_REASON.BINDING_REQUIRED };
  return resolver.sessionOwner(sessionId);
}
