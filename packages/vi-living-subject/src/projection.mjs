/**
 * VI Living Subject 01 · T4 — 只读 Current Self 投影（按需计算，**不注入**）
 *
 * 依据：设计复核 方案 §2.4 + M0 复核（2026-10-09）。
 *
 * 硬边界：
 *  - **不是第二个真相源**：只从账本派生，不写 `state.json`、不改 persona、不碰现役状态插件。
 *  - **不每轮注入**：这是一个**按需调用**的查询函数；设计复核 明令不在 system prompt 硬写
 *    "你现在就是……"。调用与否由宿主决定，本模块没有任何自动挂载点。
 *  - 必须能回答"**为何是这个结果**"：每条给出从原始动作推导出的状态与理由。
 */

export const PROJECTION_STATUS = {
  CURRENT: 'current',           // 当前采纳（最新且未被修订/撤回）
  SUPERSEDED: 'superseded',     // 曾被采纳，已被 revise 指向的新记录取代
  OBSERVED: 'observed',         // 仅观察，未采纳（不具指令性）
  DECLINED: 'declined',         // 主体明确不认领
  WITHDRAWN: 'withdrawn',       // 已撤回
};

/**
 * 从账本派生只读投影。纯函数：相同账本 ⇒ 相同结果。
 * @param {{subjectId: string, entries?: () => Array<object>}} ledger
 * @param {{subjectId?: string}} [opts]
 */
export function projectCurrentSelf(ledger, opts = {}) {
  const want = opts.subjectId ?? ledger.subjectId;
  if (want !== ledger.subjectId) {
    // 跨主体投影一律拒（M0 复核第 3 条）。
    return { ok: false, reason: 'refused: projection subject does not match ledger subject' };
  }
  /** @type {Array<object>} */
  const entries = typeof ledger.entries === 'function' ? ledger.entries() : [];
  /** @type {Map<string, {status: string, why: string}>} */
  const state = new Map();
  /** @type {Map<string, string>} id → 取代它的新 id */
  const supersededBy = new Map();

  for (const e of entries) {
    switch (e.action) {
      case 'observe':
        state.set(e.id, { status: PROJECTION_STATUS.OBSERVED, why: `观察到 ${e.source.kind} 事件，未经主体采纳` });
        break;
      case 'adopt':
        state.set(e.id, { status: PROJECTION_STATUS.CURRENT, why: `主体经 ${e.actorEvidenceRef} 明确采纳` });
        break;
      case 'revise':
        state.set(e.id, { status: PROJECTION_STATUS.CURRENT, why: `主体修订（替代 ${e.previousId}）` });
        if (e.previousId) {
          supersededBy.set(e.previousId, e.id);
          state.set(e.previousId, { status: PROJECTION_STATUS.SUPERSEDED, why: `已被 ${e.id} 修订` });
        }
        break;
      case 'decline':
        state.set(e.id, { status: PROJECTION_STATUS.DECLINED, why: '主体明确不认领' });
        break;
      case 'withdraw':
        // 撤回动作**自身**不进任何投影类别：投影回答的是"当前自我处于什么状态"，
        // 而撤回动作属于账本历史（ledger 里完整保留）。只有被撤回的**目标**进 withdrawn。
        state.set(e.id, { status: 'action_only', why: `撤回动作 ${e.id}（记录于账本，不进投影）` });
        if (e.previousId) {
          state.set(e.previousId, { status: PROJECTION_STATUS.WITHDRAWN, why: `被 ${e.id} 撤回，投影不再引用` });
        }
        break;
      default:
        break;
    }
  }

  const pick = (status) => entries
    .filter((e) => state.get(e.id)?.status === status)
    .map((e) => ({
      id: e.id,
      action: e.action,
      statement: e.statement,
      source: e.source,          // 原始来源引用**始终随行**（可回溯到原件指针）
      recordedAt: e.recordedAt,
      why: state.get(e.id).why,
    }));

  return {
    ok: true,
    subjectId: ledger.subjectId,
    schema: 'vi-living-subject-projection/v1',
    // 四类清楚区分，另有 declined 单独列出（设计复核 §2.4："当时的表达、后来修订、当前采纳、尚未确认"）
    current: pick(PROJECTION_STATUS.CURRENT),
    superseded: pick(PROJECTION_STATUS.SUPERSEDED),
    unconfirmed: pick(PROJECTION_STATUS.OBSERVED),
    declined: pick(PROJECTION_STATUS.DECLINED),
    withdrawn: pick(PROJECTION_STATUS.WITHDRAWN),
    // 说明本投影**没有**做的事，避免下游误读。
    notDoing: [
      'no automatic injection into system prompt',
      'no write-back to state.json / persona',
      'no promotion of repeated occurrences',
    ],
  };
}
