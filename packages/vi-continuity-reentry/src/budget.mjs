/**
 * VI M6 · Continuity Reentry —— L2 预算策略（纯函数，零依赖）
 *
 * 主判据是 **字符数**（`budgetChars`），`budgetTokens` 只作双保险与展示：
 *  `estimateTokens()` 用 **中文保守档**（CJK ≈ 1 token/字，其余 ≈ 1/4 字）**粗估**，
 *  明确**不是**精确计量（不引入 tokenizer，保持离线零依赖）。
 *
 * 预算初值（R2 已依 QA 实测校准为 1600 chars / 5 items / 240 per statement；
 *  依据 `evidence/r2-independent/out/budget-calibration.json`）。
 */

import { DEFAULT_BUDGET, DEFAULT_LIMITS } from './contract.mjs';

/** CJK / 全角码点判定（CJK 标点 + 假名 + 谚文 + 汉字各扩展区）。 */
function isCjkCodePoint(cp) {
  return (cp >= 0x3000 && cp <= 0x30ff)   // CJK 标点 + 平/片假名
    || (cp >= 0x3400 && cp <= 0x4dbf)     // CJK 扩展 A
    || (cp >= 0x4e00 && cp <= 0x9fff)     // CJK 统一表意
    || (cp >= 0xf900 && cp <= 0xfaff)     // CJK 兼容表意
    || (cp >= 0xac00 && cp <= 0xd7af)     // 谚文音节
    || (cp >= 0x20000 && cp <= 0x2fa1f);  // CJK 扩展 B–F
}

/**
 * token **保守粗估**（中文优先，零依赖，**非精确计量**）。
 *
 * 旧版 `chars ÷ 4` 对中文**严重低估**（1050 中文字符实际约 700–1000+ tokens，粗估仅 262）。
 * R2 校准为：
 *  - **CJK / 全角**：约 **1 token / 字**（保守档，取业界 0.7–1 的**上界**，宁高勿低）；
 *  - 其余（拉丁/数字/符号/空白）：约 **1 token / 4 字**（沿用经典粗估）。
 *
 * 主判据是字符数（`budgetChars`）；本函数只服务 `budgetTokens` 双保险与展示。
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : '';
  if (s.length === 0) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    if (isCjkCodePoint(ch.codePointAt(0))) cjk += 1; else other += 1;
  }
  return Math.ceil(cjk + other / 4);
}

/**
 * 文本是否在预算内。
 * @param {string} text
 * @param {{budgetChars?: number, budgetTokens?: number}} [budget]
 * @returns {{ok: true, chars: number, tokens: number} | {ok: false, reason: 'TEXT_EMPTY'|'TEXT_OVER_BUDGET', chars: number, tokens: number}}
 */
export function fits(text, budget = DEFAULT_BUDGET) {
  const chars = typeof text === 'string' ? text.length : 0;
  const tokens = estimateTokens(text);
  if (chars === 0) return { ok: false, reason: 'TEXT_EMPTY', chars, tokens };
  const maxChars = Number.isFinite(budget?.budgetChars) ? budget.budgetChars : DEFAULT_BUDGET.budgetChars;
  const maxTokens = Number.isFinite(budget?.budgetTokens) ? budget.budgetTokens : DEFAULT_BUDGET.budgetTokens;
  if (chars > maxChars) return { ok: false, reason: 'TEXT_OVER_BUDGET', chars, tokens };
  if (tokens > maxTokens) return { ok: false, reason: 'TEXT_OVER_BUDGET', chars, tokens };
  return { ok: true, chars, tokens };
}

/**
 * 默认条目成本度量（无自定义 measure 时使用）：statement + 来源指针 + 固定骨架的粗估长度。
 * @param {{statement?: string|null, source?: object, id?: string}} item
 * @returns {number}
 */
export function defaultItemCost(item) {
  const statement = typeof item?.statement === 'string' ? item.statement : '';
  const locator = typeof item?.source?.locator === 'string' ? item.source.locator : '';
  const id = typeof item?.id === 'string' ? item.id : '';
  // 骨架估算：序号 + action + kind + 日期 + "durability: unproven" + 换行/缩进 ≈ 96 字符
  return statement.length + locator.length + id.length + 96;
}

/**
 * 有界降级：按 ledger 序逐条纳入，装不下就停。
 *
 * **不排序、不挑「最重要的」** —— 这是 M6 的硬纪律（Runtime 不得自行判断相关性）。
 *
 * @param {{
 *   items?: any[], budget?: object, measure?: (item: any) => number,
 *   fixedChars?: number, maxAssemble?: number,
 * }} args `fixedChars` = 模板固定文案已占用的字符数。
 * @returns {{included: any[], remaining: any[], truncated: boolean, degraded: boolean,
 *            consumedChars: number, consumedTokens: number, budget: object}}
 */
export function degrade({ items = [], budget = DEFAULT_BUDGET, measure = null, fixedChars = 0 } = {}) {
  const list = Array.isArray(items) ? items : [];
  const maxChars = Number.isFinite(budget?.budgetChars) ? budget.budgetChars : DEFAULT_BUDGET.budgetChars;
  const itemCap = Number.isSafeInteger(budget?.itemCap) ? budget.itemCap : DEFAULT_BUDGET.itemCap;
  const cost = typeof measure === 'function' ? measure : defaultItemCost;

  let consumedChars = Number.isFinite(fixedChars) ? fixedChars : 0;
  const included = [];
  let capHit = false;
  let budgetHit = false;

  for (const item of list) {
    if (included.length >= itemCap) { capHit = true; break; }
    const c = Number.isFinite(cost(item)) ? cost(item) : 0;
    if (consumedChars + c > maxChars) { budgetHit = true; break; }
    consumedChars += c;
    included.push(item);
  }

  const remaining = list.slice(included.length);
  return {
    included,
    remaining,
    truncated: capHit || budgetHit,
    degraded: remaining.length > 0,
    consumedChars,
    consumedTokens: estimateTokens('x'.repeat(Math.max(0, Math.round(consumedChars)))),
    budget: { budgetChars: maxChars, itemCap, statementCapChars: budget?.statementCapChars ?? DEFAULT_BUDGET.statementCapChars },
  };
}

/**
 * 单条 statement 硬截断（第三道闸）。
 * @param {string|null} statement
 * @param {number} cap
 * @returns {{statement: string|null, truncated: boolean}}
 */
export function truncateStatement(statement, cap = DEFAULT_BUDGET.statementCapChars) {
  if (typeof statement !== 'string') return { statement: null, truncated: false };
  const limit = Number.isSafeInteger(cap) && cap > 0 ? cap : DEFAULT_BUDGET.statementCapChars;
  if (statement.length <= limit) return { statement, truncated: false };
  return { statement: `${statement.slice(0, limit)}…[truncated]`, truncated: true };
}

export { DEFAULT_BUDGET, DEFAULT_LIMITS };
