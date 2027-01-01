/**
 * VI Living Subject 01 · M5-B — 独立 Subject sidecar（追加式、持久、单写者受控）
 *
 * 依据：`M2-HOST-INTEGRATION-DESIGN.md` §2.1–§2.5 与 §2.4b（A 完整性检测 + B 并发排他；
 * B 在 M5 实现并以双写者负例求证，不再是 BLOCKED）。
 *
 * 硬边界：
 *  - **只存指针与解释链**：`source` 是引用（locator 指针），不搬运原件；不镜像任何记忆/状态。
 *  - **dir 必须显式给出**；`forbiddenPrefixes` 仅做前缀级拒写（应用层护栏，不构成安全边界声明）。
 *  - **fail-closed 且故障可识别**：任何加载/写入校验失败 ⇒ `{ok:false, fault:true, reason}`；
 *    **不返回空账本、不跳过坏行、不自动修补**（与"合法空账本"严格区分）。
 *  - **排他（B）**：exclusive-create 锁文件（`wx`）；默认 `LOCK_HELD` 拒绝；
 *    `break-if-dead` 仅在可验证属主进程已死时执行，且**留审计**（lock-audit.jsonl）。
 *  - **写能力分离（P1，2026-10-10 设计复核 复核）**：`openSubjectSidecar` 返回**只读 `sidecar` 句柄**与
 *    独立 **`writer` 写能力句柄**；普通消费者/只读装配只持有 `sidecar`（无任何 append 方法），
 *    写能力仅应由受信门控持有。`occurrence` 的形状校验**不是认证**——持有 writer 即处于受信边界内。
 *  - 撤回 = 追加记录，不删行；不承诺擦除原件/备份。
 *  - 崩溃后的部分行**只能在独立显式入口**（`repairSidecarTruncatedTail`，需 confirm）截断；
 *    `open` 本身遇到 partial 行一律 fault，不产出实例。
 *
 * 与 M1 的关系：沿用 M1 `provenance-ledger` 的动作语义（adopt/revise/decline/withdraw/observe、
 * previousId 链、有界 statement、跨主体拒绝），但**校验在加载与追加两条路径上自持**（不依赖
 * 会话解析器——会话归属由受信门控在写入前完成，本模块只做结构 + 链 + 主体一致性校验）。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ACTIONS, SOURCE_KINDS } from './provenance-ledger.mjs';
import { projectCurrentSelf } from './projection.mjs';

export const SIDECAR_SCHEMA = 'vi-living-subject-sidecar/v1';
export const SIDECAR_FILES = { meta: 'meta.json', ledger: 'ledger.jsonl', lock: 'writer.lock', audit: 'lock-audit.jsonl' };

export const SIDECAR_REASON = {
  BAD_OPTIONS: 'open options must be a plain object with an explicit absolute dir and subjectId',
  BAD_DIR: 'dir must be a non-empty absolute path string',
  FORBIDDEN_DIR: 'refused: dir matches a forbidden prefix (live/private path guard)',
  DIR_MISSING: 'dir does not exist and create:true was not given',
  INIT_FAILED: 'failed to initialize meta/ledger files',
  META_MISSING: 'meta.json missing while ledger files exist (corrupt or foreign directory)',
  META_UNREADABLE: 'meta.json is not readable JSON',
  SCHEMA_UNSUPPORTED: 'meta.schema is not supported by this code (no auto-migration)',
  SUBJECT_MISMATCH: 'meta.subjectId does not match the requested subject',
  LEDGER_MISSING: 'ledger.jsonl missing while meta.json exists',
  LEDGER_UNREADABLE: 'ledger.jsonl is not readable',
  PARTIAL_LINE: 'ledger ends with a partial line (crash evidence) — manual handling required',
  CORRUPT_LINE: 'ledger contains an unparseable/invalid line',
  CHAIN_BROKEN: 'ledger hash/sequence chain is broken',
  HASH_MISMATCH: 'entry hash does not match its content',
  ID_MISMATCH: 'entry id does not match subject/sequence scheme',
  DUPLICATE_ID: 'duplicate entry id',
  DUPLICATE_OCCURRENCE: 'duplicate action occurrence (callId) across entries',
  LOCK_HELD: 'writer lock is held by another process',
  LOCK_BREAK_REFUSED: 'stale lock break refused (owner process still alive or unverifiable)',
  LOCK_FAILED: 'failed to acquire/release writer lock',
  APPEND_BAD_INPUT: 'append input must be a plain object',
  APPEND_BAD_ACTION: `action must be one of [${ACTIONS.join(', ')}]`,
  APPEND_BAD_ACTOR: 'actor must be "subject" or "host_observation"',
  APPEND_BAD_SOURCE: 'source must be a plain object with subjectId/kind/eventId/locator',
  APPEND_SOURCE_SUBJECT_MISMATCH: 'refused: source.subjectId does not match this sidecar subject',
  APPEND_BAD_KIND: `source.kind must be one of [${SOURCE_KINDS.join(', ')}]`,
  APPEND_BAD_STATEMENT: 'statement must be null or a string of at most 2000 chars',
  APPEND_MISSING_PREVIOUS: 'revise/withdraw/decline requires previousId',
  APPEND_UNKNOWN_PREVIOUS: 'previousId does not exist in this ledger',
  APPEND_WITHDRAW_OF_WITHDRAW: 'withdraw target is already withdrawn',
  APPEND_OCCURRENCE_REQUIRED: 'a verifiable action occurrence object is required (bare strings are not evidence)',
  APPEND_DUPLICATE_OCCURRENCE: 'refused: this action occurrence (callId) was already recorded',
  APPEND_DUPLICATE_ADOPT_SOURCE: 'refused: this source is already adopted by the subject',
  WRITE_FAILED: 'failed to persist the appended entry',
  CLOSED: 'sidecar is closed',
  IS_FAULT: 'sidecar is in fault state — refusing to serve',
  REPAIR_NOT_PARTIAL: 'no partial tail to repair',
  REPAIR_REFUSED: 'repair refused (complete portion invalid, or confirm:true missing; manual handling required)',
};

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const nonempty = (v) => typeof v === 'string' && v.length > 0;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const MAX_STATEMENT = 2000;

/** 哈希覆盖的字段（固定顺序，保证可复算）。 */
const CORE_FIELDS = ['id', 'seq', 'action', 'source', 'previousId', 'statement', 'actor', 'actorEvidenceRef', 'occurrence', 'recordedAt', 'prevHash'];
const hashOf = (core) => sha256(JSON.stringify(CORE_FIELDS.map((f) => core[f] ?? null)));

const readLockInfo = (lockPath) => {
  try { return JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { return null; }
};
const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code !== 'ESRCH'; }
};

/**
 * 解析并校验账本文本。`partialTail=true` 表示尾部为部分行（崩溃证据）。
 * @returns {{ok:true, entries:object[], partialTail:boolean} | {ok:false, reason:string, detail?:string}}
 */
const validateLedgerText = (raw, subjectId) => {
  const entries = [];
  if (raw.length === 0) return { ok: true, entries, partialTail: false };
  const partialTail = !raw.endsWith('\n');
  const body = partialTail ? raw.slice(0, raw.lastIndexOf('\n') + 1) : raw;
  const lines = body.length === 0 ? [] : body.slice(0, -1).split('\n');
  const seenIds = new Set();
  const seenCallIds = new Set();
  let prevHash = null;
  for (let i = 0; i < lines.length; i += 1) {
    let e;
    try { e = JSON.parse(lines[i]); } catch {
      return { ok: false, reason: SIDECAR_REASON.CORRUPT_LINE, detail: `line ${i + 1}` };
    }
    if (!isPlainObject(e) || !nonempty(e.id) || !Number.isInteger(e.seq) || !nonempty(e.action)
      || !isPlainObject(e.source) || !isPlainObject(e.occurrence) || !nonempty(e.recordedAt)
      || !nonempty(e.hash) || !(e.prevHash === null || nonempty(e.prevHash))) {
      return { ok: false, reason: SIDECAR_REASON.CORRUPT_LINE, detail: `line ${i + 1} (missing fields)` };
    }
    const expectId = `${subjectId}#${String(i + 1).padStart(4, '0')}`;
    if (e.id !== expectId) return { ok: false, reason: SIDECAR_REASON.ID_MISMATCH, detail: `line ${i + 1}: ${e.id} ≠ ${expectId}` };
    if (seenIds.has(e.id)) return { ok: false, reason: SIDECAR_REASON.DUPLICATE_ID, detail: e.id };
    seenIds.add(e.id);
    if (e.seq !== i + 1) return { ok: false, reason: SIDECAR_REASON.CHAIN_BROKEN, detail: `line ${i + 1}: seq ${e.seq}` };
    if (e.prevHash !== prevHash) return { ok: false, reason: SIDECAR_REASON.CHAIN_BROKEN, detail: `line ${i + 1}: prevHash` };
    const recomputed = hashOf(e);
    if (recomputed !== e.hash) return { ok: false, reason: SIDECAR_REASON.HASH_MISMATCH, detail: `line ${i + 1}` };
    if (e.source.subjectId !== subjectId) return { ok: false, reason: SIDECAR_REASON.SUBJECT_MISMATCH, detail: `line ${i + 1}: source.subjectId` };
    if (nonempty(e.occurrence?.callId)) {
      if (seenCallIds.has(e.occurrence.callId)) return { ok: false, reason: SIDECAR_REASON.DUPLICATE_OCCURRENCE, detail: e.occurrence.callId };
      seenCallIds.add(e.occurrence.callId);
    }
    prevHash = e.hash;
    entries.push(e);
  }
  return { ok: true, entries, partialTail };
};

/**
 * 打开（或初始化）一个 Subject 私有 sidecar。
 * @param {{
 *   dir: string, subjectId: string, create?: boolean,
 *   lock?: {mode: 'refuse' | 'break-if-dead'},
 *   forbiddenPrefixes?: string[],
 *   now?: () => string,
 * }} options
 */
export function openSubjectSidecar(options = {}) {
  if (!isPlainObject(options)) return { ok: false, fault: true, reason: SIDECAR_REASON.BAD_OPTIONS };
  const { dir, subjectId, create = false, lock = { mode: 'refuse' }, forbiddenPrefixes = [] } = options;
  const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString();
  if (!nonempty(dir) || !path.isAbsolute(dir)) return { ok: false, fault: true, reason: SIDECAR_REASON.BAD_DIR };
  if (!nonempty(subjectId)) return { ok: false, fault: true, reason: SIDECAR_REASON.BAD_OPTIONS, detail: 'subjectId' };
  const resolvedDir = path.resolve(dir);
  const lower = resolvedDir.toLowerCase();
  for (const p of forbiddenPrefixes) {
    if (nonempty(p) && lower.startsWith(path.resolve(p).toLowerCase())) {
      return { ok: false, fault: true, reason: SIDECAR_REASON.FORBIDDEN_DIR, detail: resolvedDir };
    }
  }

  const metaPath = path.join(resolvedDir, SIDECAR_FILES.meta);
  const ledgerPath = path.join(resolvedDir, SIDECAR_FILES.ledger);
  const lockPath = path.join(resolvedDir, SIDECAR_FILES.lock);
  const auditPath = path.join(resolvedDir, SIDECAR_FILES.audit);

  const refuse = (reason, detail) => ({ ok: false, fault: true, reason, detail });
  const audit = (rec) => {
    try { fs.appendFileSync(auditPath, JSON.stringify({ at: now(), ...rec }) + '\n'); } catch { /* audit best-effort */ }
  };

  // —— 目录准备 ——
  if (!fs.existsSync(resolvedDir)) {
    if (!create) return refuse(SIDECAR_REASON.DIR_MISSING, resolvedDir);
    try { fs.mkdirSync(resolvedDir, { recursive: true }); } catch (e) { return refuse(SIDECAR_REASON.INIT_FAILED, String(e?.message ?? e)); }
  }

  // —— 排他（B）：先取锁，再读 ——
  let lockAcquired = false;
  const acquire = () => {
    try {
      const fd = fs.openSync(lockPath, 'wx');   // 原子：存在即失败
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: now(), subjectId }) + '\n');
      fs.closeSync(fd);
      lockAcquired = true;
      return true;
    } catch (e) {
      if (e?.code === 'EEXIST') return false;
      throw e;
    }
  };
  try {
    if (!acquire()) {
      const info = readLockInfo(lockPath);
      if (lock?.mode === 'break-if-dead') {
        if (info && Number.isInteger(info.pid) && !pidAlive(info.pid)) {
          audit({ action: 'break-stale-lock', lock: info, breakerPid: process.pid });
          try { fs.unlinkSync(lockPath); } catch { /* race: someone else broke it */ }
          if (!acquire()) return refuse(SIDECAR_REASON.LOCK_HELD, JSON.stringify(readLockInfo(lockPath)));
        } else {
          return refuse(SIDECAR_REASON.LOCK_BREAK_REFUSED, JSON.stringify(info));
        }
      } else {
        return refuse(SIDECAR_REASON.LOCK_HELD, JSON.stringify(info));
      }
    }
  } catch (e) {
    return refuse(SIDECAR_REASON.LOCK_FAILED, String(e?.message ?? e));
  }
  const releaseLock = () => {
    if (!lockAcquired) return;
    lockAcquired = false;
    try { fs.unlinkSync(lockPath); } catch { /* already gone */ }
  };
  const faultOut = (reason, detail) => { releaseLock(); return refuse(reason, detail); };

  // —— meta / ledger 初始化或加载 ——
  const metaExists = fs.existsSync(metaPath);
  const ledgerExists = fs.existsSync(ledgerPath);
  if (!metaExists && !ledgerExists) {
    if (!create) return faultOut(SIDECAR_REASON.META_MISSING, 'no meta and no ledger; create:true required to initialize');
    try {
      fs.writeFileSync(ledgerPath, '');
      const meta = { schema: SIDECAR_SCHEMA, subjectId, createdAt: now(), lastWriteAt: null };
      const tmp = metaPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n');
      fs.renameSync(tmp, metaPath);
    } catch (e) {
      return faultOut(SIDECAR_REASON.INIT_FAILED, String(e?.message ?? e));
    }
  } else if (!metaExists) {
    return faultOut(SIDECAR_REASON.META_MISSING, 'ledger exists without meta.json');
  } else if (!ledgerExists) {
    return faultOut(SIDECAR_REASON.LEDGER_MISSING, 'meta.json exists without ledger.jsonl');
  }

  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (e) {
    return faultOut(SIDECAR_REASON.META_UNREADABLE, String(e?.message ?? e));
  }
  if (!isPlainObject(meta) || meta.schema !== SIDECAR_SCHEMA) return faultOut(SIDECAR_REASON.SCHEMA_UNSUPPORTED, String(meta?.schema));
  if (meta.subjectId !== subjectId) return faultOut(SIDECAR_REASON.SUBJECT_MISMATCH, `${meta.subjectId} ≠ ${subjectId}`);

  let raw;
  try { raw = fs.readFileSync(ledgerPath, 'utf8'); } catch (e) {
    return faultOut(SIDECAR_REASON.LEDGER_UNREADABLE, String(e?.message ?? e));
  }
  const parsed = validateLedgerText(raw, subjectId);
  if (!parsed.ok) return faultOut(parsed.reason, parsed.detail);
  if (parsed.partialTail) return faultOut(SIDECAR_REASON.PARTIAL_LINE, 'ledger does not end with a newline (crash evidence) — use repairSidecarTruncatedTail explicitly');
  const entries = parsed.entries;

  // —— 运行时状态 ——
  let closed = false;
  let fault = null;
  const appendCore = (input) => {
    if (closed) return { ok: false, reason: SIDECAR_REASON.CLOSED };
    if (fault) return { ok: false, reason: SIDECAR_REASON.IS_FAULT, detail: fault };
    if (!isPlainObject(input)) return { ok: false, reason: SIDECAR_REASON.APPEND_BAD_INPUT };
    const { action, source, previousId = null, statement = null, actor, actorEvidenceRef = null, occurrence } = input;

    if (!ACTIONS.includes(action)) return { ok: false, reason: SIDECAR_REASON.APPEND_BAD_ACTION, detail: String(action) };
    if (actor !== 'subject' && actor !== 'host_observation') return { ok: false, reason: SIDECAR_REASON.APPEND_BAD_ACTOR, detail: String(actor) };
    if (!isPlainObject(source) || !nonempty(source.eventId) || !nonempty(source.locator) || !SOURCE_KINDS.includes(source.kind)) {
      return { ok: false, reason: SIDECAR_REASON.APPEND_BAD_SOURCE };
    }
    if (source.subjectId !== subjectId) return { ok: false, reason: SIDECAR_REASON.APPEND_SOURCE_SUBJECT_MISMATCH, detail: String(source.subjectId) };
    if (statement !== null && (typeof statement !== 'string' || statement.length > MAX_STATEMENT)) {
      return { ok: false, reason: SIDECAR_REASON.APPEND_BAD_STATEMENT };
    }
    // 可核验动作发生坐标：必须是对象（裸字符串不构成证据；M1 的字符串参数在此没有入口）。
    if (!isPlainObject(occurrence) || !nonempty(occurrence.kind)) {
      return { ok: false, reason: SIDECAR_REASON.APPEND_OCCURRENCE_REQUIRED };
    }
    const isSubjectAction = action === 'adopt' || action === 'revise' || action === 'decline' || action === 'withdraw';
    if (isSubjectAction) {
      if (actor !== 'subject') return { ok: false, reason: SIDECAR_REASON.APPEND_BAD_ACTOR, detail: 'subject actions require actor:"subject"' };
      if (occurrence.kind !== 'native_tool_occurrence' || !nonempty(occurrence.sessionId) || !nonempty(occurrence.callId) || occurrence.resultOk !== true) {
        return { ok: false, reason: SIDECAR_REASON.APPEND_OCCURRENCE_REQUIRED, detail: 'subject actions require a verified native tool occurrence (sessionId/callId/resultOk)' };
      }
    }
    let prev = null;
    if (action === 'revise' || action === 'withdraw' || action === 'decline') {
      if (!nonempty(previousId)) return { ok: false, reason: SIDECAR_REASON.APPEND_MISSING_PREVIOUS, detail: action };
      prev = entries.find((e) => e.id === previousId);
      if (!prev) return { ok: false, reason: SIDECAR_REASON.APPEND_UNKNOWN_PREVIOUS, detail: previousId };
    }
    if (action === 'withdraw' && prev && prev.action === 'withdraw') {
      return { ok: false, reason: SIDECAR_REASON.APPEND_WITHDRAW_OF_WITHDRAW, detail: previousId };
    }
    if (nonempty(occurrence.callId) && entries.some((e) => e.occurrence?.callId === occurrence.callId)) {
      return { ok: false, reason: SIDECAR_REASON.APPEND_DUPLICATE_OCCURRENCE, detail: occurrence.callId };
    }
    if (action === 'adopt' && entries.some((e) => e.action === 'adopt' && e.source.eventId === source.eventId)) {
      return { ok: false, reason: SIDECAR_REASON.APPEND_DUPLICATE_ADOPT_SOURCE, detail: source.eventId };
    }

    const seq = entries.length + 1;
    const core = {
      id: `${subjectId}#${String(seq).padStart(4, '0')}`,
      seq,
      action,
      source: {
        subjectId: source.subjectId,
        sessionId: source.sessionId ?? null,
        kind: source.kind,
        eventId: source.eventId,
        locator: source.locator,
        digest: source.digest ?? null,
        durability: source.durability ?? 'unproven',
      },
      previousId: previousId ?? null,
      statement: statement ?? null,
      actor,
      actorEvidenceRef: actorEvidenceRef ?? null,
      occurrence,
      recordedAt: now(),
      prevHash: entries.length === 0 ? null : entries[entries.length - 1].hash,
    };
    const entry = { ...core, hash: hashOf(core) };
    try {
      const fd = fs.openSync(ledgerPath, 'a');
      fs.writeSync(fd, JSON.stringify(entry) + '\n');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
    } catch (e) {
      fault = SIDECAR_REASON.WRITE_FAILED + ': ' + String(e?.message ?? e);
      return { ok: false, fault: true, reason: SIDECAR_REASON.WRITE_FAILED, detail: String(e?.message ?? e) };
    }
    entries.push(entry);
    try {
      const meta2 = { ...meta, lastWriteAt: entry.recordedAt };
      const tmp = metaPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(meta2, null, 2) + '\n');
      fs.renameSync(tmp, metaPath);
      meta = meta2;
    } catch { /* meta 时间戳 best-effort */ }
    return { ok: true, id: entry.id, seq: entry.seq, hash: entry.hash };
  };

  return {
    ok: true,
    /** 只读句柄：查询/投影/关闭——**没有任何追加能力**（P1 能力分离）。 */
    sidecar: {
      subjectId,
      dir: resolvedDir,
      meta: () => ({ ...meta }),
      entries: () => entries.map((e) => JSON.parse(JSON.stringify(e))),
      get size() { return entries.length; },
      /** 按需只读投影（不是注入；fault/closed 一律拒）。 */
      currentSelf() {
        if (closed) return { ok: false, reason: SIDECAR_REASON.CLOSED };
        if (fault) return { ok: false, reason: SIDECAR_REASON.IS_FAULT, detail: fault };
        return projectCurrentSelf({ subjectId, entries: () => entries.map((e) => JSON.parse(JSON.stringify(e))) }, { subjectId });
      },
      close() {
        if (closed) return { ok: true };
        closed = true;
        releaseLock();
        return { ok: true };
      },
      lockInfo() { return { path: lockPath, heldByUs: lockAcquired, pid: process.pid }; },
    },
    /** 写能力句柄（capability）：仅应由受信门控持有，**不要交给普通消费者**。
     *  注意：occurrence 形状校验不是认证；持有此句柄即处于受信边界内。 */
    writer: {
      appendSubjectAction(input) { return appendCore(input); },
      appendObservation(input) { return appendCore({ ...input, action: 'observe', actor: 'host_observation' }); },
    },
  };
}

/**
 * 独立显式修复入口：仅当**尾部为部分行**且其余完整行全部通过校验时，
 * 截断到最后一条完整行并写审计。任何完整行有问题 ⇒ 拒绝（人工处置）。绝不静默执行。
 * @param {{dir:string, subjectId:string, confirm?:boolean, now?:()=>string}} options
 */
export function repairSidecarTruncatedTail(options = {}) {
  const { dir, subjectId, confirm = false } = options;
  const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString();
  if (!nonempty(dir) || !path.isAbsolute(dir) || !nonempty(subjectId)) return { ok: false, reason: SIDECAR_REASON.BAD_DIR };
  const resolvedDir = path.resolve(dir);
  const metaPath = path.join(resolvedDir, SIDECAR_FILES.meta);
  const ledgerPath = path.join(resolvedDir, SIDECAR_FILES.ledger);
  const lockPath = path.join(resolvedDir, SIDECAR_FILES.lock);
  const auditPath = path.join(resolvedDir, SIDECAR_FILES.audit);

  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: now(), subjectId, repair: true }) + '\n');
    fs.closeSync(fd);
  } catch (e) {
    return { ok: false, reason: e?.code === 'EEXIST' ? SIDECAR_REASON.LOCK_HELD : SIDECAR_REASON.LOCK_FAILED, detail: String(e?.message ?? e) };
  }
  const release = () => { try { fs.unlinkSync(lockPath); } catch { /* gone */ } };
  try {
    if (!fs.existsSync(metaPath)) return { ok: false, reason: SIDECAR_REASON.META_MISSING };
    if (!fs.existsSync(ledgerPath)) return { ok: false, reason: SIDECAR_REASON.LEDGER_MISSING };
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (e) { return { ok: false, reason: SIDECAR_REASON.META_UNREADABLE, detail: String(e?.message ?? e) }; }
    if (!isPlainObject(meta) || meta.schema !== SIDECAR_SCHEMA) return { ok: false, reason: SIDECAR_REASON.SCHEMA_UNSUPPORTED };
    if (meta.subjectId !== subjectId) return { ok: false, reason: SIDECAR_REASON.SUBJECT_MISMATCH };
    const raw = fs.readFileSync(ledgerPath, 'utf8');
    if (raw.length === 0 || raw.endsWith('\n')) return { ok: false, reason: SIDECAR_REASON.REPAIR_NOT_PARTIAL };
    const parsed = validateLedgerText(raw, subjectId);
    if (!parsed.ok) return { ok: false, reason: SIDECAR_REASON.REPAIR_REFUSED, detail: parsed.reason };
    if (parsed.partialTail !== true) return { ok: false, reason: SIDECAR_REASON.REPAIR_NOT_PARTIAL };
    if (confirm !== true) return { ok: false, reason: SIDECAR_REASON.REPAIR_REFUSED, detail: 'confirm:true required' };
    const complete = raw.slice(0, raw.lastIndexOf('\n') + 1);
    const removedBytes = Buffer.byteLength(raw, 'utf8') - Buffer.byteLength(complete, 'utf8');
    fs.truncateSync(ledgerPath, Buffer.byteLength(complete, 'utf8'));
    try {
      fs.appendFileSync(auditPath, JSON.stringify({ at: now(), action: 'repair-truncated-tail', removedBytes, toSeq: parsed.entries.length }) + '\n');
    } catch { /* audit best-effort */ }
    return { ok: true, repaired: true, removedBytes, toSeq: parsed.entries.length };
  } catch (e) {
    return { ok: false, reason: SIDECAR_REASON.REPAIR_REFUSED, detail: String(e?.message ?? e) };
  } finally {
    release();
  }
}
