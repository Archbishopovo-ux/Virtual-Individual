/**
 * VI M6 · Continuity Reentry —— L2 有界渲染（纯函数，零宿主依赖）
 *
 * 措辞裁决（team-lead A3，覆盖设计 §7.5 的第一版模板）：
 *  1. **中文为主**，英文限定词按裁决**保留原样**：`historical evidence replay` / `historical evidence only` / `not as rules`；
 *  2. **必须点明**「这是**本次压缩之前**就已存在的记录」，不能写成「压缩时产生的记录」；
 *  3. **必须暴露** `durability: unproven`（天然降低权威感），并写明「压缩后仍可读 ≠ 可核性被抬升」；
 *  4. **必须区分**「载体已保留的历史记录」与「此刻应采取的行动」（`No action is implied by this block.`）；
 *  5. **不得**出现「最相关 / 最重要 / 必须遵循」一类越权表述 —— 渲染后扫 `BANNED_PHRASES`，命中即失败。
 *
 * 本模块**不抛异常**：一律返回 `{ok:false, reason}`（§5 #7 通道由上层处理）。
 * `measureTemplateOverhead()` 供 capsule 构建器做**精确骨架计量**（避免「估 520 实际 700」这类
 * 预算记账失真 —— 那会让有界性退化成「事后才发现超限」）。
 */

import {
  CAPSULE_FIXED_PHRASE, CAPSULE_MARKER_PREFIX, REENTRY_REASON,
  scanBannedPhrases, shortId, isPlainObject,
} from './contract.mjs';
import { fits, estimateTokens } from './budget.mjs';

/** ISO 8601 → `YYYY-MM-DD`（展示用；非 ISO 输入原样截断）。 */
const shortDate = (iso) => {
  if (typeof iso !== 'string' || iso.length < 10) return 'unknown';
  return iso.slice(0, 10);
};

/**
 * 骨架（不变量部分）：标题 + 说明 + 计数行 + 尾部声明。
 * 条目列表由调用方拼接在中间 —— 这样 `measureTemplateOverhead()` 能精确量出模板开销。
 * @param {object} capsule
 * @returns {{head: string[], tail: string[]}}
 */
function buildSkeleton(capsule) {
  const b = isPlainObject(capsule?.bounds) ? capsule.bounds : {};
  const cid = shortId(capsule?.compactionId);
  const marker = `${CAPSULE_MARKER_PREFIX}${capsule?.capsuleId}`;
  const adopted = capsule?.counts?.adoptedValid ?? 0;
  const shown = b.itemsIncluded ?? 0;
  const available = b.itemsAvailable ?? 0;

  const head = [
    '## 主体连续性 — 历史证据回放 / historical evidence replay（有界 · 低权威）',
    '',
    `本次对话刚刚发生过一次上下文压缩（compaction ${cid}）。下面列出的条目，是该主体**在本次压缩之前**就已经记录、并且至今仍被采纳的解释。`,
    '它们是**载体已保留的历史记录回放**（historical evidence only），**不是规则**（not as rules），不是本轮需要遵循的指令，也不构成对当前话题重要性的判断。',
    `载体已保留：adopted ${adopted} 条 · 带来源指针 ${adopted} 条（此处展示 ${shown} / ${available} 条；${b.degraded ? '已截断' : '完整'}）`,
    '来源耐久度：unproven（未证实）—— 压缩后仍可读 **不等于** 可核性被抬升。',
    '回放只恢复交流和曾采纳的解释。世界动作是否发生，按世界提交回执确认。',
    '',
    marker,
    '',
  ];

  const tail = [
    '',
    '未纳入：已被取代 / 已撤回 / 仅观察未确认 / 主体不认领的记录。',
    '本区块不对重要性排序，也不推断与当前轮次的相关性。',
    '本区块**不暗示此刻应采取任何行动**（No action is implied by this block.）。',
    '需要完整当前记录时请按需查询：`VI_current_self`（只读）。',
    '本区块每次压缩至多出现一次，送达后即撤走。',
  ];

  return { head, tail };
}

/**
 * 精确量出模板骨架的字符数（不含条目正文）—— 供预算记账使用。
 * @param {object} capsule
 * @returns {number}
 */
export function measureTemplateOverhead(capsule) {
  const { head, tail } = buildSkeleton(capsule);
  // 骨架 + 两处段落换行（head 已含尾部空行，tail 已含首部空行）
  return head.join('\n').length + tail.join('\n').length;
}

/**
 * @param {object} capsule `buildRecoveryCapsule()` 的产物
 * @returns {{ok: true, text: string, chars: number, tokens: number}
 *          | {ok: false, reason: string, detail?: string, hits?: string[]}}
 */
export function renderCapsuleText(capsule) {
  if (!isPlainObject(capsule)) {
    return { ok: false, reason: REENTRY_REASON.TEXT_EVAL_FAILED, detail: 'capsule is not an object' };
  }
  if (capsule.status !== 'content') {
    return { ok: false, reason: REENTRY_REASON.TEXT_EMPTY, detail: `capsule status is "${String(capsule.status)}" — skip capsules are never rendered` };
  }

  const b = isPlainObject(capsule.bounds) ? capsule.bounds : {};
  const budget = { budgetChars: b.budgetChars ?? 1600, budgetTokens: b.budgetTokens ?? 1600 };
  const evidence = Array.isArray(capsule.evidence) ? capsule.evidence : [];
  const { head, tail } = buildSkeleton(capsule);

  const body = [];
  if (evidence.length > 0) {
    for (const it of evidence) {
      body.push(`- [${it.id}] ${it.action} · ${it.source.kind} · 记录于 ${shortDate(it.recordedAt)} · source ${it.source.locator} · durability: unproven`);
      if (typeof it.statement === 'string' && it.statement.length > 0) body.push(`  “${it.statement}”`);
    }
  } else if (Array.isArray(capsule.indexOnly) && capsule.indexOnly.length > 0) {
    body.push('（预算不足，仅列出索引；完整内容请按需查询）');
    for (const ix of capsule.indexOnly) {
      body.push(`- [${ix.id}] ${ix.kind ?? 'unknown'} · 记录于 ${shortDate(ix.recordedAt)}`);
    }
  } else {
    body.push('（预算不足，本次仅记录数量，未列出任何条目内容。）');
  }

  const text = [...head, ...body, ...tail].join('\n');

  // ── 闸一：固定串必须存在（取证与测试锚点）──
  if (!text.includes(CAPSULE_FIXED_PHRASE)) {
    return { ok: false, reason: REENTRY_REASON.TEXT_EVAL_FAILED, detail: `rendered text lost the fixed phrase "${CAPSULE_FIXED_PHRASE}"` };
  }
  // ── 闸二：禁用词扫描（#14）──
  const scan = scanBannedPhrases(text);
  if (!scan.ok) {
    return { ok: false, reason: REENTRY_REASON.TEXT_EVAL_FAILED, detail: `banned phrase(s): ${scan.hits.join(', ')}`, hits: scan.hits };
  }
  // ── 闸三：预算（#11 / #7）──
  const fit = fits(text, budget);
  if (!fit.ok) {
    return { ok: false, reason: fit.reason, detail: `chars ${fit.chars} > budget ${budget.budgetChars} (tokens≈${fit.tokens})` };
  }

  return { ok: true, text, chars: fit.chars, tokens: estimateTokens(text) };
}
