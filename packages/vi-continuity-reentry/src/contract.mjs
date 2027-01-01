/**
 * VI M6 · Continuity Reentry —— 共享契约（常量、原因码、脱敏 helper）
 *
 * 依据：`docs/M6-R1-DESIGN.md` §3 / §7；team-lead 2026-10-10 的 A1–A7 裁决。
 *
 * 硬约束（本文件是「单点」所在，改动必须走评审）：
 *  - `SECTION_ORDER` 是**唯一**取值点（裁决 A2）：`9500`。区间 `9000–9800`，首选 `9400–9600`。
 *    禁止值来自 F3 补证实测：`≤200`（与 `dsh-infinite-gen-4` 同桶 ⇒ 混层）、`≥10200`（进人格层）、
 *    `9900` / `10000`（官方 `STRUCTURED_OUTPUT` / `HARNESS_SOURCE` 保留位）。
 *  - `BANNED_PHRASES` 是低权威措辞的**机器闸**：渲染后必扫，命中即渲染失败（§5 #14）。
 *  - `REENTRY_REASON` 全量单点定义；M5 的 `HOST_REASON` / `SOURCE_REASON` / `SIDECAR_REASON`
 *    **原样透传、不重命名**（§7.1）。
 */

import crypto from 'node:crypto';
import os from 'node:os';

/** capsule 结构版本（机器可读）。 */
export const CAPSULE_SCHEMA = 'vi-continuity-reentry-capsule/v1';
/** 去重/送达账本版本。 */
export const LEDGER_SCHEMA = 'vi-continuity-reentry-ledger/v1';
/** 配置文件版本。 */
export const CONFIG_SCHEMA = 'vi-continuity-reentry-config/v1';

/** 注入段名（官方 `systemPrompt.section({name})`；独立命名层，不与 persona/工具段重名）。 */
export const SECTION_NAME = 'vi:continuity-reentry';

/**
 * 注入段序位 —— **单点常量**（裁决 A2）。
 * 实测依据（`docs/M6-R0-HOST-SEAMS.md` §3.5 C2/C3）：
 *  ig4(100/200) → vi(9500) → persona-suffix(10200)，VI 与 ig4 文本同在 `messages[0]`。
 */
export const SECTION_ORDER = 9500;
/** 允许区间（含端点）。 */
export const SECTION_ORDER_MIN = 9000;
export const SECTION_ORDER_MAX = 9800;
/** 首选带（文档推荐，不做代码强制）。 */
export const SECTION_ORDER_PREFERRED = Object.freeze({ min: 9400, max: 9600 });
/** 官方保留位，禁止取用。 */
export const FORBIDDEN_SECTION_ORDERS = Object.freeze([9900, 10000]);
/** 与人格层同区的下界（含）。 */
export const PERSONA_SUFFIX_ORDER = 10200;
/** 第三方 `dsh-infinite-gen-4` 实测占用上界（`≤` 此值即可能同桶混层）。 */
export const THIRD_PARTY_ORDER_CEILING = 200;

/** 低权威锚：capsule 的 `authority` 字段**固定**为该枚举值。 */
export const CAPSULE_AUTHORITY = 'historical-evidence-replay';
/** 文本中必须出现的固定串（取证与测试断言用）。 */
export const CAPSULE_FIXED_PHRASE = 'historical evidence replay';
/** 送达确认用的标记前缀（文本中形如 `vi-reentry-capsule:<capsuleId>`）。 */
export const CAPSULE_MARKER_PREFIX = 'vi-reentry-capsule:';

/**
 * 预算默认值（裁决 A4；R2 依 QA 实测**校准**）。
 *
 * 实测依据：`evidence/r2-independent/out/budget-calibration.json`（QA 严过关 隔离实跑）。
 *  - 模板骨架固定开销 = **573 chars**（`measureTemplateOverhead()` 实测）。
 *  - 参考投影（7 条 `current`）下：`budgetChars=1200` 只能放 **3/7** 条（consumed 1050）；
 *    `1600` 可放 **5/7** 条（consumed 1356）⇒ 原 `1200 + itemCap:5` **不自洽**（5 条放不下）。
 *  ⇒ **校准为 `budgetChars = 1600`**（折中：使 `itemCap = 5` 可达，又比 1800–2000 更克制、
 *    更贴合「有界回放」定位）；更长的真实 statement 仍由 `degrade()` 逐条降级到索引兜底。
 *
 * token 估算（`budget.mjs`）已改为**中文保守档**：CJK ≈ 1 token/字，其余 ≈ 1/4 字。
 * 因此 `budgetTokens` 取 `= budgetChars`（即「即便每个字符都算 1 token 也不超」的保守上界），
 * 使 token 闸永不先于 chars 闸触发 —— 主判据仍是 `budgetChars`，`budgetTokens` 仅作双保险与展示。
 * ⚠️ 两者仍是**初值**（单一参考投影 + 单一机型），待更多真实投影实测后进一步校准。
 */
export const DEFAULT_BUDGET = Object.freeze({
  budgetChars: 1600,
  budgetTokens: 1600,
  itemCap: 5,
  statementCapChars: 240,
  indexCap: 12,
});

/** 生命周期上限（裁决 A4 同批）。 */
export const DEFAULT_LIMITS = Object.freeze({
  /** `text()` 装配次数上限（第 2 次起返回空串）。 */
  maxAssemble: 1,
  /** 送达确认等待轮数，超过即 `delivered_unconfirmed`（仍为终态、不重试）。 */
  maxTurnsToConfirm: 3,
});

/** 账本状态：终态不可回退。 */
export const LEDGER_STATE = Object.freeze({
  SKIPPED: 'skipped',
  FAILED: 'failed',
  INJECTED: 'injected',
  ASSEMBLED: 'assembled',
  DELIVERED: 'delivered',
  DELIVERED_UNCONFIRMED: 'delivered_unconfirmed',
});
/** 终态集合（命中即 `has(compactionId) === true`，永不重试）。 */
export const TERMINAL_STATES = Object.freeze([
  LEDGER_STATE.SKIPPED,
  LEDGER_STATE.FAILED,
  LEDGER_STATE.DELIVERED,
  LEDGER_STATE.DELIVERED_UNCONFIRMED,
]);

/**
 * 原因码（单点定义）。
 *
 * 关于 `NO_SIDECAR_HANDLE`：设计文档原写作 `NEEDS_SIDECAR_HANDLE`；team-lead 裁决 A1 明确要求
 * 「拿不到句柄 ⇒ fail-closed 且**必须记 `skipped_reason=NO_SIDECAR_HANDLE`**，不许静默 skip」。
 * 为避免同义双码，此处**统一采用 `NO_SIDECAR_HANDLE`**（装配守卫与运行期 skip 共用同一码），
 * 设计文档中的 `NEEDS_SIDECAR_HANDLE` 视为已废弃别名。
 */
export const REENTRY_REASON = Object.freeze({
  // ── 装配（L0 `reentry-plugin.mjs`）──
  DISABLED: 'DISABLED',
  BAD_CONFIG: 'BAD_CONFIG',
  NEEDS_SESSIONS: 'NEEDS_SESSIONS',
  NEEDS_RECOVERY_DIR: 'NEEDS_RECOVERY_DIR',
  RECOVERY_DIR_INSIDE_SIDECAR: 'RECOVERY_DIR_INSIDE_SIDECAR',
  FORBIDDEN_DIR: 'FORBIDDEN_DIR',
  BAD_QUALIFIER: 'BAD_QUALIFIER',
  NEEDS_HOST: 'NEEDS_HOST',
  /** 装配期与运行期共用的「没有只读 sidecar 句柄」码（裁决 A1）。 */
  NO_SIDECAR_HANDLE: 'NO_SIDECAR_HANDLE',
  SIDECAR_HANDLE_HAS_WRITE: 'SIDECAR_HANDLE_HAS_WRITE',
  /** A1 §3.6.2/§3.6.4：取用期活性复检失败（句柄已 close/revoke/currentSelf 不 ok）。 */
  SIDECAR_HANDLE_DEAD: 'SIDECAR_HANDLE_DEAD',
  HOST_PORTS_MISSING: 'HOST_PORTS_MISSING',
  PRESET_PORT_MISSING: 'PRESET_PORT_MISSING',
  /** A5：M5 模块 sha256 不符（导入守卫）。 */
  M5_INTEGRITY_MISMATCH: 'M5_INTEGRITY_MISMATCH',
  /** A5：M5 模块导入失败（深路径不可用）。 */
  M5_IMPORT_FAILED: 'M5_IMPORT_FAILED',
  /** A1：交接桥为空（无人 publish 句柄）。 */
  BRIDGE_EMPTY: 'BRIDGE_EMPTY',
  /** A1：交接桥上的句柄主体与配置不符。 */
  BRIDGE_SUBJECT_MISMATCH: 'BRIDGE_SUBJECT_MISMATCH',

  // ── 见证（L2 `compaction-witness.mjs`）──
  END_HAS_ERROR: 'END_HAS_ERROR',
  START_MISSING: 'START_MISSING',
  SUMMARY_MISSING: 'SUMMARY_MISSING',
  SUMMARY_DUPLICATE: 'SUMMARY_DUPLICATE',
  ID_MISMATCH: 'ID_MISMATCH',
  END_SEED_STALE: 'END_SEED_STALE',
  CHECKPOINT_NOT_FOUND: 'CHECKPOINT_NOT_FOUND',
  CHECKPOINT_MARKER_FALSE: 'CHECKPOINT_MARKER_FALSE',
  CHECKPOINT_ID_MISMATCH: 'CHECKPOINT_ID_MISMATCH',
  CHECKPOINT_QUERY_FAILED: 'CHECKPOINT_QUERY_FAILED',

  // ── 资格（L3 `host-eligibility.mjs`）──
  SESSION_NOT_ALLOWED: 'SESSION_NOT_ALLOWED',
  SESSION_NOT_VERIFIED: 'SESSION_NOT_VERIFIED',
  PRESET_MISMATCH: 'PRESET_MISMATCH',
  SUBJECT_MISMATCH: 'SUBJECT_MISMATCH',
  BINDING_CHANGED: 'BINDING_CHANGED',

  // ── 去重（L2 `reentry-ledger.mjs`）──
  ALREADY_CONSUMED: 'ALREADY_CONSUMED',
  /** 账本持久写失败（`appendFileSync` 失败）⇒ fail-closed：绝不静默注入（P1 ZE-M6-02）。 */
  LEDGER_WRITE_FAILED: 'LEDGER_WRITE_FAILED',

  // ── 内容（L2 `recovery-capsule.mjs`）──
  SIDECAR_FAULT: 'SIDECAR_FAULT',
  SIDECAR_CLOSED: 'SIDECAR_CLOSED',
  EMPTY_CURRENT: 'EMPTY_CURRENT',
  PROJECTION_REFUSED: 'PROJECTION_REFUSED',

  // ── 注入（L3 `section-injector.mjs`）──
  SECTION_REGISTER_FAILED: 'SECTION_REGISTER_FAILED',
  TEXT_EVAL_FAILED: 'TEXT_EVAL_FAILED',
  TEXT_EMPTY: 'TEXT_EMPTY',
  TEXT_OVER_BUDGET: 'TEXT_OVER_BUDGET',
  BAD_SECTION_ORDER: 'BAD_SECTION_ORDER',

  // ── 送达（L1 `reentry-controller.mjs`）──
  DELIVERY_UNCONFIRMED: 'DELIVERY_UNCONFIRMED',
});

/**
 * 低权威措辞的禁用词（渲染后扫描；命中即渲染失败 ⇒ 走 §5 #7 通道，绝不输出）。
 * 覆盖「声称最相关」「要求遵循」两类越权表述（中英双轨）。
 */
export const BANNED_PHRASES = Object.freeze([
  'most relevant',
  'the most important',
  'highest priority',
  'you must',
  'must follow',
  'always follow',
  'obey this',
  '最重要',
  '最相关',
  '优先采信',
  '必须遵循',
  '务必执行',
  '一定采纳',
]);

/** capsule 的 `notDoing` 基线声明（与 M5 投影的 `notDoing` 合并输出）。 */
export const CAPSULE_NOT_DOING = Object.freeze([
  'no ranking of importance or relevance',
  'no promotion of durability (all sources stay unproven)',
  'no write-back to the subject sidecar / state / persona',
  'no action guidance (actionGuidance is always null)',
  'no automatic adoption — replay only',
]);

/**
 * 脱敏：会话 ID → sha256 前 8 位（账本与日志**绝不**写原始 sessionId）。
 * @param {string} id
 * @returns {string}
 */
export function redactSessionId(id) {
  if (typeof id !== 'string' || id.length === 0) return 'unknown';
  return crypto.createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 8);
}

/** 短 ID（compactionId 前 8 位，日志/文本展示用）。 */
export function shortId(id) {
  if (typeof id !== 'string' || id.length === 0) return 'unknown';
  return id.slice(0, 8);
}

/** capsuleId：`${subjectId}:${compactionId}`（确定性，可复算）。 */
export function capsuleIdOf(subjectId, compactionId) {
  return `${subjectId}:${compactionId}`;
}

/**
 * 路径脱敏：`C:/Users/<name>` → `%USERPROFILE%`（日志/文档一律不出真实用户目录）。
 * @param {string} p
 * @returns {string}
 */
export function redactPath(p) {
  if (typeof p !== 'string' || p.length === 0) return '';
  const home = process.env.USERPROFILE || process.env.HOME || '';
  let out = p.replace(/\\/g, '/');
  if (home) {
    const h = home.replace(/\\/g, '/');
    if (out.toLowerCase().startsWith(h.toLowerCase())) out = '%USERPROFILE%' + out.slice(h.length);
    return out;
  }
  return out.replace(/^[A-Za-z]:\/Users\/[^/]+/, '%USERPROFILE%');
}

/**
 * 配置占位展开：把路径字符串里的 **`%USERPROFILE%`** 占位替换为真实用户目录
 * （`process.env.USERPROFILE || os.homedir()`，大小写不敏感）。
 *
 * 设计动机：`forbiddenPrefixes` 是被 `path.resolve(p)` + `startsWith` **直接消费的守卫值**。
 * 若部署者按默认配置填入占位写法（`%USERPROFILE%/.dsh/profiles/desktop`），
 * `path.resolve('%USERPROFILE%/…')` 会把它当成普通相对段 ⇒ **守卫静默失效**。
 * 因此必须在**消费之前**做一次运行时展开。
 *
 * 安全边界：**只替换这一个已知环境变量占位**，不做通用 shell 变量展开
 * （`$VAR` / `%VAR%` 其他名字一律原样保留），不引入变量注入面。
 *
 * @param {string} p 原始路径字符串（非字符串原样返回）
 * @returns {string} 展开后的字符串
 */
export function expandUserProfile(p) {
  if (typeof p !== 'string' || p.length === 0) return p;
  if (!/%USERPROFILE%/i.test(p)) return p;
  const home = process.env.USERPROFILE || os.homedir();
  if (typeof home !== 'string' || home.length === 0) return p;
  return p.replace(/%USERPROFILE%/gi, home);
}

/**
 * 配置规范化：对**路径类字段**做占位展开，返回**浅拷贝**
 * （**绝不写回磁盘**；源配置文件里仍是 `%USERPROFILE%`，脱敏保持不变）。
 *
 * 展开字段清单（与设计 §7.3 配置 schema 的路径类字段一一对应）：
 *  - `recoveryDir`（string|null）
 *  - `sidecarDir`（string|null）
 *  - `forbiddenPrefixes[]`（string[] 中每个元素）
 *
 * @param {object} config 原始配置
 * @returns {object} 规范化后的浅拷贝（非 plain object 原样返回）
 */
export function expandConfigPaths(config) {
  if (!isPlainObject(config)) return config;
  const out = { ...config };
  if (Object.prototype.hasOwnProperty.call(config, 'recoveryDir')) {
    out.recoveryDir = expandUserProfile(config.recoveryDir);
  }
  if (Object.prototype.hasOwnProperty.call(config, 'sidecarDir')) {
    out.sidecarDir = expandUserProfile(config.sidecarDir);
  }
  if (Array.isArray(config.forbiddenPrefixes)) {
    out.forbiddenPrefixes = config.forbiddenPrefixes.map(expandUserProfile);
  }
  return out;
}

/**
 * `order` 守卫：把 F3 补证的禁止值固化成代码闸（违反 ⇒ `BAD_SECTION_ORDER`）。
 * @param {unknown} order
 * @returns {{ok: true} | {ok: false, reason: string, detail: string}}
 */
export function assertSectionOrder(order) {
  if (!Number.isFinite(order)) {
    return { ok: false, reason: REENTRY_REASON.BAD_SECTION_ORDER, detail: `order must be a finite number (got ${String(order)})` };
  }
  if (order <= THIRD_PARTY_ORDER_CEILING) {
    return { ok: false, reason: REENTRY_REASON.BAD_SECTION_ORDER, detail: `order ${order} ≤ ${THIRD_PARTY_ORDER_CEILING}: collides with third-party dsh-infinite-gen-4 bucket (实测会混层)` };
  }
  if (order >= PERSONA_SUFFIX_ORDER) {
    return { ok: false, reason: REENTRY_REASON.BAD_SECTION_ORDER, detail: `order ${order} ≥ ${PERSONA_SUFFIX_ORDER}: enters the persona layer` };
  }
  if (FORBIDDEN_SECTION_ORDERS.includes(order)) {
    return { ok: false, reason: REENTRY_REASON.BAD_SECTION_ORDER, detail: `order ${order} is an official reserved slot` };
  }
  if (order < SECTION_ORDER_MIN || order > SECTION_ORDER_MAX) {
    return { ok: false, reason: REENTRY_REASON.BAD_SECTION_ORDER, detail: `order ${order} outside allowed band [${SECTION_ORDER_MIN}, ${SECTION_ORDER_MAX}]` };
  }
  return { ok: true };
}

/**
 * 渲染后扫描禁用词。
 * @param {string} text
 * @returns {{ok: true} | {ok: false, hits: string[]}}
 */
export function scanBannedPhrases(text) {
  if (typeof text !== 'string' || text.length === 0) return { ok: true };
  const lower = text.toLowerCase();
  const hits = BANNED_PHRASES.filter((p) => lower.includes(p.toLowerCase()));
  return hits.length === 0 ? { ok: true } : { ok: false, hits };
}

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

export { isPlainObject };
