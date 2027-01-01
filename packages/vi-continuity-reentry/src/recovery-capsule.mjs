/**
 * VI M6 · Continuity Reentry —— L2 capsule 构建（**纯函数**：同输入 ⇒ 同输出）
 *
 * 依据：`docs/M6-R1-DESIGN.md` §3.1 / §3.3 / §5 #9/#10/#11。
 *
 * 硬纪律：
 *  - 只取 `projection.current`（当前仍有效的已采纳解释）；`superseded` / `unconfirmed` /
 *    `declined` / `withdrawn` **一律不取**；
 *  - 严格按 ledger 序（= 记录顺序），**不做任何相关性排序**；
 *  - `source.durability` 一律 `'unproven'`，**绝不因「压缩后仍可读」抬升**（R0 §4.2）；
 *  - `sourceVerifiable` 默认 `null`（**不做核验**：核验要 `readEvent`，成本高且会扩大「读私人历史」的面）；
 *  - `actionGuidance` **恒为 `null`**：类型上不承载「此刻应采取的行动」；
 *  - 四道有界闸：条数 / 总字符 / 单条截断 / 索引上限。
 *
 * 「有界」是**构建期验证过的**，不是事后才发现的：
 *  ① `degrade()` 用精确骨架开销做首次切分；② 再用 `renderCapsuleText()` **逐条收紧直到真的渲染成功**；
 *  ③ 连骨架都放不下 ⇒ `status:'skip'` + `TEXT_OVER_BUDGET`（fail-closed，不输出半截文本）。
 *
 * 本模块零宿主依赖、只读 `contract` / `budget` / `capsule-text`，可离线重复调用。
 */

import {
  CAPSULE_SCHEMA, CAPSULE_AUTHORITY, CAPSULE_NOT_DOING,
  DEFAULT_BUDGET, REENTRY_REASON, capsuleIdOf, isPlainObject,
} from './contract.mjs';
import { degrade, truncateStatement, defaultItemCost } from './budget.mjs';
import { renderCapsuleText, measureTemplateOverhead } from './capsule-text.mjs';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {{
 *   projection?: {ok?: boolean, current?: any[], notDoing?: string[], subjectId?: string, reason?: string},
 *   subjectId: string, sessionId: string, compactionId: string, endSeq?: number|null,
 *   budget?: object, now?: () => string,
 * }} args
 * @returns {object} RecoveryCapsule（status 为 'content' 或 'skip'）
 */
export function buildRecoveryCapsule({
  projection,
  subjectId,
  sessionId,
  compactionId,
  endSeq = null,
  budget = DEFAULT_BUDGET,
  now = () => new Date().toISOString(),
} = {}) {
  const capsuleId = capsuleIdOf(subjectId, compactionId);
  const bounds = {
    budgetChars: Number.isFinite(budget?.budgetChars) ? budget.budgetChars : DEFAULT_BUDGET.budgetChars,
    budgetTokens: Number.isFinite(budget?.budgetTokens) ? budget.budgetTokens : DEFAULT_BUDGET.budgetTokens,
    itemCap: Number.isSafeInteger(budget?.itemCap) ? budget.itemCap : DEFAULT_BUDGET.itemCap,
    statementCapChars: Number.isSafeInteger(budget?.statementCapChars) ? budget.statementCapChars : DEFAULT_BUDGET.statementCapChars,
    indexCap: Number.isSafeInteger(budget?.indexCap) ? budget.indexCap : DEFAULT_BUDGET.indexCap,
    consumedChars: 0,
    consumedTokens: 0,
    itemsIncluded: 0,
    itemsAvailable: 0,
    truncated: false,
    degraded: false,
  };

  const shell = (extra = {}) => ({
    schema: CAPSULE_SCHEMA,
    capsuleId,
    subjectId,
    sessionId,
    compactionId,
    compactionEndSeq: endSeq,
    authority: CAPSULE_AUTHORITY,
    status: 'content',
    skipReason: null,
    bounds: { ...bounds, ...(extra.bounds ?? {}) },
    counts: { adoptedValid: bounds?.itemsAvailable ?? 0, sourcesVerifiable: 0, sourcesUnverifiable: 0, ...(extra.counts ?? {}) },
    evidence: extra.evidence ?? [],
    indexOnly: extra.indexOnly ?? null,
    query: { entry: 'VI_current_self', onDemandOnly: true, note: 'read-only query for the full current record' },
    actionGuidance: null,   // ⛔ 恒为 null
    notDoing: [...CAPSULE_NOT_DOING, ...(Array.isArray(projection?.notDoing) ? projection.notDoing : [])],
  });

  const skip = (skipReason, extra = {}) => ({
    ...shell(extra),
    status: 'skip',
    skipReason,
    evidence: [],
    indexOnly: null,
    counts: { adoptedValid: bounds.itemsAvailable, sourcesVerifiable: 0, sourcesUnverifiable: 0 },
    bounds: { ...bounds },
  });

  // ── 内容源守卫（#10 / PROJECTION_REFUSED）──
  if (!isPlainObject(projection) || projection.ok !== true) {
    return skip(REENTRY_REASON.PROJECTION_REFUSED);
  }
  const all = Array.isArray(projection.current) ? projection.current : [];
  bounds.itemsAvailable = all.length;
  if (all.length === 0) return skip(REENTRY_REASON.EMPTY_CURRENT);   // #9 空账本静默

  // ── 逐条规范化（**不排序**，按 ledger 原序）──
  let anyStatementTruncated = false;
  const normalized = all.map((raw) => {
    const t = truncateStatement(typeof raw?.statement === 'string' ? raw.statement : null, bounds.statementCapChars);
    if (t.truncated) anyStatementTruncated = true;
    const src = isObject(raw?.source) ? raw.source : {};
    return {
      id: typeof raw?.id === 'string' ? raw.id : 'unknown',
      action: raw?.action === 'adopt' || raw?.action === 'revise' ? raw.action : 'adopt',
      statement: t.statement,
      source: {
        kind: typeof src.kind === 'string' ? src.kind : 'unknown',
        eventId: typeof src.eventId === 'string' ? src.eventId : 'unknown',
        locator: typeof src.locator === 'string' ? src.locator : 'unknown',
        // ⛔ 恒为 'unproven'：本层**不存在**抬升代码路径。
        durability: 'unproven',
      },
      sourceVerifiable: null,   // 默认不做核验（见模块头）
      recordedAt: typeof raw?.recordedAt === 'string' ? raw.recordedAt : now(),
      why: typeof raw?.why === 'string' ? raw.why : '',
    };
  });

  // ── 第 1/2 道闸：精确骨架计量 + 首次切分 ──
  const overhead = measureTemplateOverhead(shell({ bounds: { itemsIncluded: normalized.length, degraded: false } }));
  const d = degrade({
    items: normalized,
    budget: { ...bounds },
    measure: defaultItemCost,
    fixedChars: overhead,
  });
  const indexFull = d.remaining.length > 0
    ? d.remaining.slice(0, Math.max(0, bounds.indexCap)).map((it) => ({ id: it.id, kind: it.source.kind, recordedAt: it.recordedAt }))
    : null;

  // ── 构建期验证：逐条收紧，直到**真的**渲染成功（有界，最多 normalized.length + 1 次）──
  const candidate = (take, withIndex) => {
    const evidence = normalized.slice(0, take);
    const indexOnly = withIndex && take < normalized.length && indexFull ? indexFull : null;
    const truncated = take < normalized.length || anyStatementTruncated
      || (indexOnly !== null && d.remaining.length > indexOnly.length);
    return shell({
      bounds: { itemsIncluded: take, degraded: take < normalized.length, truncated, consumedChars: overhead, consumedTokens: Math.ceil(overhead / 4) },
      evidence,
      indexOnly,
    });
  };

  for (let take = d.included.length; take >= 0; take -= 1) {
    const cap = candidate(take, true);
    const r = renderCapsuleText(cap);
    if (r.ok) {
      cap.bounds.consumedChars = r.chars;
      cap.bounds.consumedTokens = r.tokens;
      cap.counts.sourcesVerifiable = cap.evidence.filter((e) => e.sourceVerifiable === true).length;
      cap.counts.sourcesUnverifiable = cap.evidence.filter((e) => e.sourceVerifiable === false).length;
      return cap;
    }
    if (r.reason !== REENTRY_REASON.TEXT_OVER_BUDGET) {
      // 非预算原因（如禁用词命中）⇒ 原样返回，交由注入层按 §5 #7/#14 记 failed 并撤走。
      cap.counts.sourcesVerifiable = cap.evidence.filter((e) => e.sourceVerifiable === true).length;
      cap.counts.sourcesUnverifiable = cap.evidence.filter((e) => e.sourceVerifiable === false).length;
      return cap;
    }
  }

  // ── 最后兜底：只留骨架（不带任何条目与索引）──
  const skeletonOnly = candidate(0, false);
  {
    const r = renderCapsuleText(skeletonOnly);
    if (r.ok) {
      skeletonOnly.bounds.consumedChars = r.chars;
      skeletonOnly.bounds.consumedTokens = r.tokens;
      skeletonOnly.bounds.truncated = true;
      skeletonOnly.bounds.degraded = true;
      return skeletonOnly;
    }
  }

  // 连骨架都放不下 ⇒ fail-closed（不输出半截文本）
  return skip(REENTRY_REASON.TEXT_OVER_BUDGET);
}
