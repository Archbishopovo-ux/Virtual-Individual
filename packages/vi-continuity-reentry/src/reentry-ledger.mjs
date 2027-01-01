/**
 * VI M6 · Continuity Reentry —— L2 去重 / 送达账本
 *
 * 依据：`docs/M6-R1-DESIGN.md` §3.2 / §5 #5/#15。
 *
 * 硬边界：
 *  - **绝不写 M5 `ledger.jsonl`**（红线）：恢复元数据单独存 `recoveryDir/reentry-ledger.jsonl`；
 *  - `recoveryDir` **不得**落在 `sidecarDir` 之内（否则 `RECOVERY_DIR_INSIDE_SIDECAR` ⇒ 拒绝创建）；
 *  - 单行 JSON、`appendFileSync` 原子追加（best-effort，与 M5 `lock-audit.jsonl` 同款）；**无哈希链**
 *    —— 本账本不是真相源，只是去重 / 审计索引；
 *  - **不写原始 sessionId**（一律 sha256 前 8 位）、不写 statement 正文、不写绝对路径。
 *
 * 幂等语义：所有终态（`skipped` / `failed` / `delivered` / `delivered_unconfirmed`）都使
 * `has(compactionId) === true` ⇒ 重启后不会重复注入。**默认不重试**（`retryOnFailed:false`）。
 *
 * 构造失败（路径不合法 / 落在 sidecar 内）⇒ **抛 TypeError**（由 L0 捕获转成 `{ok:false, reason}`）；
 * 运行期写入失败 ⇒ **不抛**，返回 `{ok:false}`（best-effort，不影响主流程 fail-closed）。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  LEDGER_SCHEMA, LEDGER_STATE, TERMINAL_STATES, REENTRY_REASON,
  redactSessionId, isPlainObject,
} from './contract.mjs';

export const LEDGER_FILE = 'reentry-ledger.jsonl';

const isNonEmptyString = (v) => typeof v === 'string' && v.length > 0;

/**
 * **输入契约**：本原语信任**已规范化**的配置输入（即 `expandConfigPaths()` 展开后的值）。
 * 直接调用者须自行先做路径占位展开——否则 `forbiddenPrefixes` 中的 `%USERPROFILE%` 占位会被
 * `path.resolve()` 当作**相对段**，导致守卫**静默失效**（不报错、但永不命中）。
 * 经 `assembleReentry()` 装配的调用路径已代为展开（L0 在消费前做 `expandConfigPaths`），无需重复。
 *
 * @param {{
 *   dir: string, subjectId: string, sidecarDir?: string|null,
 *   forbiddenPrefixes?: string[], retryOnFailed?: boolean, now?: () => string,
 * }} options
 * @returns {{has: (compactionId: string) => boolean,
 *            append: (record: object) => {ok: boolean, seq?: number, reason?: string},
 *            mark: (compactionId: string, state: string, patch?: object) => {ok: boolean, seq?: number, reason?: string},
 *            status: () => object, path: string}}
 */
export function createReentryLedger({ dir, subjectId, sidecarDir = null, forbiddenPrefixes = [], retryOnFailed = false, now = () => new Date().toISOString() } = {}) {
  if (!isNonEmptyString(dir) || !path.isAbsolute(dir)) {
    throw new TypeError(`${REENTRY_REASON.NEEDS_RECOVERY_DIR}: dir must be an absolute path`);
  }
  if (!isNonEmptyString(subjectId)) {
    throw new TypeError(`${REENTRY_REASON.BAD_CONFIG}: subjectId is required`);
  }
  const resolvedDir = path.resolve(dir);
  const lower = resolvedDir.toLowerCase();

  if (isNonEmptyString(sidecarDir)) {
    const sLower = path.resolve(sidecarDir).toLowerCase();
    if (lower === sLower || lower.startsWith(sLower + path.sep)) {
      throw new TypeError(`${REENTRY_REASON.RECOVERY_DIR_INSIDE_SIDECAR}: recoveryDir must never live inside the sidecar dir`);
    }
  }
  for (const p of Array.isArray(forbiddenPrefixes) ? forbiddenPrefixes : []) {
    if (isNonEmptyString(p) && lower.startsWith(path.resolve(p).toLowerCase())) {
      throw new TypeError(`${REENTRY_REASON.FORBIDDEN_DIR}: ${resolvedDir}`);
    }
  }

  fs.mkdirSync(resolvedDir, { recursive: true });
  const filePath = path.join(resolvedDir, LEDGER_FILE);

  /** compactionId → 最新一条记录（内存索引；创建时读回既有文件，跨重启可续） */
  const index = new Map();
  let count = 0;

  if (fs.existsSync(filePath)) {
    let raw = '';
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      raw = '';
    }
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (t.length === 0) continue;
      try {
        const rec = JSON.parse(t);
        if (!isPlainObject(rec)) continue;
        if (typeof rec.compactionId !== 'string') {
          // 装配级记录（compactionId:null, stage:'mount'）：不进去重索引，但计入 seq 单调性。
          if (rec.stage === 'mount') count += 1;
          continue;
        }
        count += 1;
        index.set(rec.compactionId, rec);
      } catch {
        // 坏行不回补、不修补（与 M5 fail-closed 同口径）：跳过但计数不增
      }
    }
  }

  const isTerminal = (state) => TERMINAL_STATES.includes(state);

  /**
   * 追加一条记录。**不抛异常**。
   * @param {{compactionId: string, sessionId?: string, endSeq?: number|null,
   *          state: string, capsuleId?: string|null, capsuleHash?: string|null,
   *          reason?: string|null, deliveredSeq?: number|null}} record
   */
  const append = (record) => {
    if (!isPlainObject(record) || !isNonEmptyString(record.compactionId)) {
      return { ok: false, reason: REENTRY_REASON.BAD_CONFIG, detail: 'append requires a non-empty compactionId' };
    }
    const seq = count + 1;
    const line = JSON.stringify({
      v: 1,
      schema: LEDGER_SCHEMA,
      seq,
      at: now(),
      compactionId: record.compactionId,
      sessionId: redactSessionId(record.sessionId),
      subjectId,
      endSeq: Number.isSafeInteger(record.endSeq) ? record.endSeq : null,
      state: typeof record.state === 'string' ? record.state : LEDGER_STATE.SKIPPED,
      capsuleId: record.capsuleId ?? null,
      capsuleHash: record.capsuleHash ?? null,
      reason: record.reason ?? null,
      deliveredSeq: Number.isSafeInteger(record.deliveredSeq) ? record.deliveredSeq : null,
    });
    try {
      fs.appendFileSync(filePath, line + '\n', 'utf8');
    } catch (e) {
      return { ok: false, reason: 'LEDGER_WRITE_FAILED', detail: String(e?.message ?? e).slice(0, 200) };
    }
    count = seq;
    const parsed = JSON.parse(line);
    index.set(parsed.compactionId, parsed);
    return { ok: true, seq };
  };

  return {
    /**
     * 该 compactionId 是否已消费（任意终态 ⇒ true）。
     * 非终态的 `injected` / `assembled` 也视为「已占用」，避免同 id 重复注入。
     */
    has(compactionId) {
      if (!isNonEmptyString(compactionId)) return false;
      const rec = index.get(compactionId);
      if (!rec) return false;
      // `failed` 是否为终态取决于 retryOnFailed（默认 false ⇒ 终态）。
      // ⚠️ 必须先判 failed 再判终态集合：`failed` 也在 TERMINAL_STATES 里，
      //    顺序反了会让 `retryOnFailed:true` 静默失效。
      if (rec.state === LEDGER_STATE.FAILED) return retryOnFailed !== true;
      if (isTerminal(rec.state)) return true;
      return true; // injected / assembled：进程内已占用
    },

    append,

    /**
     * **装配级**记录（§3.6.3）：`compactionId` 为 `null`、带 `stage:'mount'`。
     * 不进去重索引（`has()` 不受影响），只用于「拿不到句柄/句柄带写」这类
     * 装配期 fail-closed 的**留痕**（不许静默 skip）。**不抛异常**。
     * @param {{state?: string, reason?: string}} [record]
     * @returns {{ok: boolean, seq?: number, reason?: string}}
     */
    appendMount(record = {}) {
      const seq = count + 1;
      const line = JSON.stringify({
        v: 1,
        schema: LEDGER_SCHEMA,
        seq,
        at: now(),
        compactionId: null,
        sessionId: 'unknown',
        subjectId,
        endSeq: null,
        state: typeof record.state === 'string' ? record.state : LEDGER_STATE.FAILED,
        stage: 'mount',
        capsuleId: null,
        capsuleHash: null,
        reason: record.reason ?? null,
        deliveredSeq: null,
      });
      try {
        fs.appendFileSync(filePath, line + '\n', 'utf8');
      } catch (e) {
        return { ok: false, reason: 'LEDGER_WRITE_FAILED', detail: String(e?.message ?? e).slice(0, 200) };
      }
      count = seq;
      return { ok: true, seq };
    },

    /**
     * 推进状态（追加新行，append-only；不改旧行）。
     * @param {string} compactionId
     * @param {string} state
     * @param {object} [patch] 允许覆盖 capsuleId / capsuleHash / reason / deliveredSeq / endSeq / sessionId
     */
    mark(compactionId, state, patch = {}) {
      const prev = index.get(compactionId);
      if (!prev) return { ok: false, reason: REENTRY_REASON.BAD_CONFIG, detail: `unknown compactionId ${compactionId}` };
      return append({
        compactionId,
        sessionId: patch.sessionId ?? prev.sessionId,
        endSeq: patch.endSeq ?? prev.endSeq,
        state,
        capsuleId: patch.capsuleId ?? prev.capsuleId,
        capsuleHash: patch.capsuleHash ?? prev.capsuleHash,
        reason: patch.reason ?? null,
        deliveredSeq: patch.deliveredSeq ?? null,
      });
    },

    /** 只读状态（审计用；不含任何宿主对象或正文）。 */
    status() {
      const byState = {};
      for (const rec of index.values()) {
        byState[rec.state] = (byState[rec.state] ?? 0) + 1;
      }
      return {
        schema: LEDGER_SCHEMA,
        dir: resolvedDir,
        path: filePath,
        subjectId,
        records: count,
        distinctCompactions: index.size,
        byState,
        retryOnFailed,
      };
    },

    path: filePath,
  };
}
