/**
 * VI M6 · Continuity Reentry —— L2 纯逻辑层离线单测
 *
 * 约束：**不启宿主、不联网、真实模型调用 0**。全部输入来自 `fixtures/` 的合成记录。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWitness } from '../src/compaction-witness.mjs';
import { estimateTokens, fits, degrade, truncateStatement } from '../src/budget.mjs';
import { buildRecoveryCapsule } from '../src/recovery-capsule.mjs';
import { renderCapsuleText } from '../src/capsule-text.mjs';
import { createReentryLedger } from '../src/reentry-ledger.mjs';
import {
  REENTRY_REASON, DEFAULT_BUDGET, CAPSULE_FIXED_PHRASE, CAPSULE_MARKER_PREFIX,
  SECTION_ORDER, BANNED_PHRASES, capsuleIdOf, redactSessionId, scanBannedPhrases,
  expandUserProfile, expandConfigPaths,
} from '../src/contract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'fixtures', n), 'utf8'));

const projection = FIX('synthetic-projection.json');
const events = FIX('synthetic-events.json');

/** 把一组事件喂进 witness，返回 confirm(最后一个 compaction/end) 的结果。 */
function runCase(name) {
  const c = events.cases[name];
  const w = createWitness();
  let end = null;
  for (const e of c.events) {
    if (e.type === 'compaction/end') end = e;
    w.open(e);
  }
  return { c, w, end };
}
const goodCheckpoint = (compactionId) => ({ ok: true, compactionId, seq: 53 });

// ─────────────────────────────────────────────────────────────
// 1. 压缩事务见证（§5 #1 / #2 / #6 / #3）
// ─────────────────────────────────────────────────────────────

test('witness: 成功事务通过三重判据', () => {
  const { c, w, end } = runCase('success');
  const r = w.confirm(end, { checkpoint: goodCheckpoint(c.compactionId) });
  assert.equal(r.ok, true);
  assert.equal(r.verdict.compactionId, c.compactionId);
  assert.equal(r.verdict.startSeq, 51);
  assert.equal(r.verdict.summarySeq, 52);
  assert.equal(r.verdict.endSeq, 54);
  assert.deepEqual(r.verdict.shadowedRange, { start: 6, end: 49 });
});

test('witness: `end` 带 error 键 ⇒ END_HAS_ERROR（失败/重试不触发）', () => {
  const { w, end } = runCase('failure');
  const r = w.confirm(end, { checkpoint: goodCheckpoint(end.data.compactionId) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.END_HAS_ERROR);
});

test('witness: 陈旧锁（start 早于 session/end-seed）⇒ END_SEED_STALE', () => {
  const { c, w, end } = runCase('staleLock');
  const r = w.confirm(end, { checkpoint: goodCheckpoint(c.compactionId) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.END_SEED_STALE);
});

test('witness: 重复 summary ⇒ SUMMARY_DUPLICATE', () => {
  const { c, w, end } = runCase('summaryDuplicate');
  const r = w.confirm(end, { checkpoint: goodCheckpoint(c.compactionId) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.SUMMARY_DUPLICATE);
});

test('witness: 没有 start ⇒ START_MISSING', () => {
  const w = createWitness();
  const r = w.confirm({ seq: 9, type: 'compaction/end', data: { compactionId: 'no-start-id' } }, { checkpoint: { ok: true } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.START_MISSING);
});

test('witness: 没有 summary ⇒ SUMMARY_MISSING', () => {
  const w = createWitness();
  w.open({ seq: 1, type: 'compaction/start', data: { compactionId: 'x1' } });
  const r = w.confirm({ seq: 2, type: 'compaction/end', data: { compactionId: 'x1' } }, { checkpoint: { ok: true } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.SUMMARY_MISSING);
});

test('witness: checkpoint 结论未喂入 ⇒ CHECKPOINT_NOT_FOUND（fail-closed）', () => {
  const { w, end } = runCase('success');
  const r = w.confirm(end);
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.CHECKPOINT_NOT_FOUND);
});

test('witness: checkpoint id 不一致 ⇒ CHECKPOINT_ID_MISMATCH', () => {
  const { w, end } = runCase('success');
  const r = w.confirm(end, { checkpoint: { ok: true, compactionId: 'other-id' } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.CHECKPOINT_ID_MISMATCH);
});

// ─────────────────────────────────────────────────────────────
// 2. 预算（§5 #11）
// ─────────────────────────────────────────────────────────────

test('budget: token 粗估 = chars ÷ 4（向上取整，非精确计量）', () => {
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens(''), 0);
});

test('budget: fits 判空与超限', () => {
  assert.equal(fits('', { budgetChars: 10, budgetTokens: 10 }).reason, 'TEXT_EMPTY');
  assert.equal(fits('x'.repeat(11), { budgetChars: 10, budgetTokens: 100 }).reason, 'TEXT_OVER_BUDGET');
  assert.equal(fits('x'.repeat(8), { budgetChars: 100, budgetTokens: 1 }).reason, 'TEXT_OVER_BUDGET');
  assert.equal(fits('ok', { budgetChars: 100, budgetTokens: 100 }).ok, true);
});

test('budget: degrade 条数闸（itemCap）', () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ id: `i${i}`, statement: '短', source: { locator: 'dsn://x' } }));
  const d = degrade({ items, budget: { ...DEFAULT_BUDGET, itemCap: 5, budgetChars: 100000 }, fixedChars: 0 });
  assert.equal(d.included.length, 5);
  assert.equal(d.remaining.length, 4);
  assert.equal(d.truncated, true);
  assert.equal(d.degraded, true);
});

test('budget: degrade 字符闸（budgetChars）', () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ id: `i${i}`, statement: 'x'.repeat(100), source: { locator: 'dsn://x' } }));
  const d = degrade({ items, budget: { ...DEFAULT_BUDGET, itemCap: 50, budgetChars: 300 }, fixedChars: 0 });
  assert.ok(d.included.length < 9, '字符预算必须截断');
  assert.equal(d.truncated, true);
  assert.ok(d.consumedChars <= 300);
});

test('budget: 单条 statement 硬截断并加标记', () => {
  const t = truncateStatement('x'.repeat(300), 240);
  assert.equal(t.truncated, true);
  assert.ok(t.statement.endsWith('…[truncated]'));
  assert.ok(t.statement.length <= 240 + '…[truncated]'.length);
  const s = truncateStatement('短文本', 240);
  assert.equal(s.truncated, false);
});

test('budget: token 估算为中文保守档（CJK ≈ 1 token/字，其余 ≈ 1/4 字）', () => {
  // 拉丁沿用 ÷4（不破坏旧口径）
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  // 中文保守：不低于「1 字≈0.7–1 token」的下界 ⇒ 本档取 1
  assert.equal(estimateTokens('主体连续性'), 5);
  assert.ok(estimateTokens('中') >= 1);
  // 混合：CJK 记 1、其余记 1/4
  assert.equal(estimateTokens('中abcd'), 2);
});

test('budget(A4): DEFAULT_BUDGET 自洽 —— itemCap=5 在参考投影上可达、且 token 闸不先于 chars 闸', () => {
  const cap = buildRecoveryCapsule({ ...baseArgs });
  assert.ok(cap.bounds.itemsIncluded <= DEFAULT_BUDGET.itemCap, '不得超 itemCap');
  assert.ok(cap.bounds.itemsIncluded >= 5, `校准后 5 条应可达（实测 ${cap.bounds.itemsIncluded}）`);
  assert.ok(cap.bounds.consumedChars <= DEFAULT_BUDGET.budgetChars, '不得超字符预算');
  // budgetTokens 取 chars 的保守上界 ⇒ token 闸永不先于 chars 闸触发
  assert.ok(DEFAULT_BUDGET.budgetTokens >= DEFAULT_BUDGET.budgetChars);
});

// ─────────────────────────────────────────────────────────────
// 3. capsule 构建（§5 #9 / #10 / #11 + 不排序 + durability 不抬升）
// ─────────────────────────────────────────────────────────────

const baseArgs = {
  projection,
  subjectId: 'sirius',
  sessionId: 'TEST-M6-R2-01',
  compactionId: '11111111-2222-4333-8444-555555555555',
  endSeq: 54,
};

test('capsule: 只取 current，其余四类绝不进 evidence', () => {
  const cap = buildRecoveryCapsule(baseArgs);
  assert.equal(cap.status, 'content');
  assert.equal(cap.bounds.itemsAvailable, projection.current.length);
  const ids = cap.evidence.map((e) => e.id);
  for (const banned of [...projection.superseded, ...projection.unconfirmed, ...projection.declined, ...projection.withdrawn]) {
    assert.equal(ids.includes(banned.id), false, `${banned.id} 不该出现在 evidence 里`);
  }
});

test('capsule: 严格按 ledger 序，不排序', () => {
  const cap = buildRecoveryCapsule(baseArgs);
  const got = cap.evidence.map((e) => e.id);
  const want = projection.current.slice(0, got.length).map((e) => e.id);
  assert.deepEqual(got, want);
});

test('capsule: durability 恒为 unproven（无抬升路径）', () => {
  const cap = buildRecoveryCapsule(baseArgs);
  for (const e of cap.evidence) assert.equal(e.source.durability, 'unproven');
  assert.equal(cap.actionGuidance, null);
});

test('capsule: 有界 —— 条数不超过 itemCap', () => {
  const cap = buildRecoveryCapsule({ ...baseArgs, budget: { ...DEFAULT_BUDGET, itemCap: 3 } });
  assert.ok(cap.evidence.length <= 3);
  assert.equal(cap.bounds.truncated, true);
  assert.ok(Array.isArray(cap.indexOnly));
  for (const ix of cap.indexOnly) {
    assert.deepEqual(Object.keys(ix).sort(), ['id', 'kind', 'recordedAt']);
  }
});

test('capsule: 单条 statement 不超过 statementCapChars + 标记', () => {
  const long = {
    ...projection,
    current: [{ id: 'sirius#9001', action: 'adopt', statement: '长'.repeat(500), source: { kind: 'user_input', eventId: 'e1', locator: 'dsn://x' }, recordedAt: '2026-10-09T00:00:00.000Z', why: 'test' }],
  };
  const cap = buildRecoveryCapsule({ ...baseArgs, projection: long });
  const st = cap.evidence[0].statement;
  assert.ok(st.length <= DEFAULT_BUDGET.statementCapChars + '…[truncated]'.length);
  assert.ok(st.endsWith('…[truncated]'));
});

test('capsule: 投影 current 为空 ⇒ skip / EMPTY_CURRENT（静默，不强行插入自我叙述）', () => {
  const cap = buildRecoveryCapsule({ ...baseArgs, projection: { ok: true, current: [], notDoing: [] } });
  assert.equal(cap.status, 'skip');
  assert.equal(cap.skipReason, REENTRY_REASON.EMPTY_CURRENT);
  assert.equal(cap.evidence.length, 0);
});

test('capsule: 投影 ok:false ⇒ skip / PROJECTION_REFUSED', () => {
  const cap = buildRecoveryCapsule({ ...baseArgs, projection: { ok: false, reason: 'refused' } });
  assert.equal(cap.status, 'skip');
  assert.equal(cap.skipReason, REENTRY_REASON.PROJECTION_REFUSED);
});

test('capsule: 纯函数（同输入 ⇒ 同输出）', () => {
  const a = buildRecoveryCapsule(baseArgs);
  const b = buildRecoveryCapsule(baseArgs);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('capsule: capsuleId 确定性 + notDoing 合并 M5 声明', () => {
  const cap = buildRecoveryCapsule(baseArgs);
  assert.equal(cap.capsuleId, capsuleIdOf('sirius', baseArgs.compactionId));
  for (const d of projection.notDoing) assert.ok(cap.notDoing.includes(d));
  assert.equal(cap.authority, 'historical-evidence-replay');
  assert.equal(cap.schema, 'vi-continuity-reentry-capsule/v1');
});

// ─────────────────────────────────────────────────────────────
// 4. 渲染与禁用词（§5 #7 / #14）
// ─────────────────────────────────────────────────────────────

test('text: 成功渲染含固定串、capsule 标记与 durability 暴露', () => {
  const cap = buildRecoveryCapsule(baseArgs);
  const r = renderCapsuleText(cap);
  assert.equal(r.ok, true);
  assert.ok(r.text.includes(CAPSULE_FIXED_PHRASE), '必须含固定串 historical evidence replay');
  assert.ok(r.text.includes(`${CAPSULE_MARKER_PREFIX}${cap.capsuleId}`), '必须含 capsule 标记（送达确认用）');
  assert.ok(r.text.includes('durability: unproven'), '必须暴露 durability: unproven（A3）');
  assert.ok(r.text.includes('本次压缩之前'), '必须点明「压缩之前就已存在」（A3）');
  assert.ok(r.text.includes('historical evidence only') && r.text.includes('not as rules'), '英文限定词必须保留（A3）');
  assert.ok(r.text.includes('No action is implied by this block.'), '必须区分历史记录与此刻行动（A3）');
  assert.ok(r.text.includes('VI_current_self'));
  assert.ok(r.chars <= DEFAULT_BUDGET.budgetChars);
});

test('text: skip capsule 不渲染', () => {
  const cap = buildRecoveryCapsule({ ...baseArgs, projection: { ok: true, current: [] } });
  const r = renderCapsuleText(cap);
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.TEXT_EMPTY);
});

test('text: 命中禁用词 ⇒ 渲染失败，绝不输出该文本（#14）', () => {
  const bad = {
    ...projection,
    current: [{ id: 'sirius#9101', action: 'adopt', statement: '这是最相关的一条（测试禁用词）', source: { kind: 'user_input', eventId: 'e9', locator: 'dsn://x' }, recordedAt: '2026-10-09T00:00:00.000Z', why: 'test' }],
  };
  const cap = buildRecoveryCapsule({ ...baseArgs, projection: bad });
  const r = renderCapsuleText(cap);
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.TEXT_EVAL_FAILED);
  assert.ok(r.hits.includes('最相关'));
});

test('capsule/text: 预算不足 ⇒ 构建期就降级为索引（不是失败）', () => {
  const cap = buildRecoveryCapsule({ ...baseArgs, budget: { ...DEFAULT_BUDGET, budgetChars: 900 } });
  assert.equal(cap.status, 'content', '预算不足是降级，不是 skip（#11）');
  assert.equal(cap.bounds.degraded, true);
  assert.equal(cap.bounds.truncated, true);
  assert.ok(cap.evidence.length < cap.bounds.itemsAvailable, '必须有条目被降级到索引');
  assert.ok(Array.isArray(cap.indexOnly) && cap.indexOnly.length > 0);
  const r = renderCapsuleText(cap);
  assert.equal(r.ok, true);
  assert.ok(r.chars <= 900, `渲染长度 ${r.chars} 必须在预算内（构建期已验证）`);
});

test('capsule: 连骨架都放不下 ⇒ skip / TEXT_OVER_BUDGET（fail-closed，不输出半截文本）', () => {
  const cap = buildRecoveryCapsule({ ...baseArgs, budget: { ...DEFAULT_BUDGET, budgetChars: 120 } });
  assert.equal(cap.status, 'skip');
  assert.equal(cap.skipReason, REENTRY_REASON.TEXT_OVER_BUDGET);
  assert.equal(cap.evidence.length, 0);
  const r = renderCapsuleText(cap);
  assert.equal(r.ok, false);
  assert.equal(r.reason, REENTRY_REASON.TEXT_EMPTY);
});

test('contract: 禁用词扫描覆盖中英双轨', () => {
  for (const p of ['most relevant', 'you must', '最重要', '必须遵循']) {
    assert.equal(scanBannedPhrases(`x ${p} x`).ok, false);
  }
  assert.equal(scanBannedPhrases('historical evidence only, not as rules').ok, true);
  assert.ok(BANNED_PHRASES.length > 0);
});

// ─────────────────────────────────────────────────────────────
// 5. 账本（§5 #5 幂等 + 目录分离）
// ─────────────────────────────────────────────────────────────

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `vi-reentry-${name}-`));

test('ledger: append ⇒ has 为 true；跨「重启」（新实例）仍幂等', () => {
  const dir = tmp('ok');
  const cid = '11111111-2222-4333-8444-555555555555';
  const l1 = createReentryLedger({ dir, subjectId: 'sirius' });
  assert.equal(l1.has(cid), false);
  const a = l1.append({ compactionId: cid, sessionId: 'TEST-M6-R2-01', endSeq: 54, state: 'injected', capsuleId: 'sirius:' + cid });
  assert.equal(a.ok, true);
  assert.equal(l1.has(cid), true);

  const l2 = createReentryLedger({ dir, subjectId: 'sirius' });   // 模拟重启后重新打开
  assert.equal(l2.has(cid), true, '跨实例必须仍视为已消费（幂等）');
  assert.equal(l2.status().records, 1);
});

test('ledger: 终态不可重试（retryOnFailed 默认 false）', () => {
  const dir = tmp('terminal');
  const cid = 'deadbeef-0000-4000-8000-000000000000';
  const l = createReentryLedger({ dir, subjectId: 'sirius' });
  l.append({ compactionId: cid, state: 'failed', reason: REENTRY_REASON.TEXT_EVAL_FAILED });
  assert.equal(l.has(cid), true);
  const lRetry = createReentryLedger({ dir: tmp('retry'), subjectId: 'sirius', retryOnFailed: true });
  lRetry.append({ compactionId: cid, state: 'failed' });
  assert.equal(lRetry.has(cid), false, 'retryOnFailed:true 时 failed 不再是终态');
});

test('ledger: mark 推进状态且 deliveredSeq 落账', () => {
  const dir = tmp('mark');
  const cid = '22222222-3333-4444-8555-666666666666';
  const l = createReentryLedger({ dir, subjectId: 'sirius' });
  l.append({ compactionId: cid, sessionId: 'TEST-M6-R2-01', state: 'injected', capsuleId: 'sirius:' + cid });
  const m = l.mark(cid, 'delivered', { deliveredSeq: 80 });
  assert.equal(m.ok, true);
  const st = l.status();
  assert.equal(st.byState.delivered, 1);
  assert.equal(l.has(cid), true);
});

test('ledger: recoveryDir 落在 sidecarDir 之内 ⇒ 拒绝创建', () => {
  const sidecar = tmp('sidecar');
  const inside = path.join(sidecar, 'reentry');
  assert.throws(() => createReentryLedger({ dir: inside, subjectId: 'sirius', sidecarDir: sidecar }), /RECOVERY_DIR_INSIDE_SIDECAR/);
});

test('ledger: 不写原始 sessionId', () => {
  const dir = tmp('redact');
  const l = createReentryLedger({ dir, subjectId: 'sirius' });
  l.append({ compactionId: 'cid-1', sessionId: 'TEST-M6-R2-SECRET', state: 'skipped', reason: 'X' });
  const raw = fs.readFileSync(l.path, 'utf8');
  assert.equal(raw.includes('TEST-M6-R2-SECRET'), false, '账本不得出现原始 sessionId');
  assert.equal(redactSessionId('TEST-M6-R2-SECRET').length, 8);
});

// ─────────────────────────────────────────────────────────────
// 6. 契约常量（A2 落位）
// ─────────────────────────────────────────────────────────────

test('contract: SECTION_ORDER = 9500 且在允许区间内', () => {
  assert.equal(SECTION_ORDER, 9500);
  assert.ok(SECTION_ORDER >= 9000 && SECTION_ORDER <= 9800);
});

// ─────────────────────────────────────────────────────────────
// 7. 配置路径占位展开（修 forbiddenPrefixes 守卫静默失效）
// ─────────────────────────────────────────────────────────────

test('contract: expandUserProfile 仅展开 %USERPROFILE%（大小写不敏感），不做通用 shell 展开', () => {
  const home = process.env.USERPROFILE || os.homedir();
  assert.equal(expandUserProfile('%USERPROFILE%/.dsh/profiles/desktop'), `${home}/.dsh/profiles/desktop`);
  assert.equal(expandUserProfile('%userprofile%/x'), `${home}/x`);
  // 其他环境变量名/占位一律不展开（不引入变量注入面）
  assert.equal(expandUserProfile('%APPDATA%/x'), '%APPDATA%/x');
  assert.equal(expandUserProfile('$HOME/x'), '$HOME/x');
  // 非字符串 / 空串原样返回
  assert.equal(expandUserProfile(null), null);
  assert.equal(expandUserProfile(undefined), undefined);
  assert.equal(expandUserProfile(''), '');
  // 无占位 ⇒ 无变化
  assert.equal(expandUserProfile('C:/plain/path'), 'C:/plain/path');
});

test('contract: expandConfigPaths 展开 recoveryDir/sidecarDir/forbiddenPrefixes[]，且不改原对象（不写回）', () => {
  const home = process.env.USERPROFILE || os.homedir();
  const raw = {
    recoveryDir: '%USERPROFILE%/rec',
    sidecarDir: null,
    forbiddenPrefixes: ['%USERPROFILE%/.dsh/profiles/desktop', 'H:/example/vi-sidecar', 42],
    other: 'keep',
  };
  const out = expandConfigPaths(raw);
  assert.equal(out.recoveryDir, `${home}/rec`);
  assert.equal(out.sidecarDir, null, 'null 保持 null');
  assert.equal(out.forbiddenPrefixes[0], `${home}/.dsh/profiles/desktop`);
  assert.equal(out.forbiddenPrefixes[1], 'H:/example/vi-sidecar', '已展开的实值不变');
  assert.equal(out.forbiddenPrefixes[2], 42, '非字符串元素原样保留');
  assert.equal(out.other, 'keep', '非路径字段不动');
  // 原对象绝不被修改
  assert.equal(raw.recoveryDir, '%USERPROFILE%/rec');
  assert.equal(raw.forbiddenPrefixes[0], '%USERPROFILE%/.dsh/profiles/desktop');
  // 非 plain object 原样返回
  assert.equal(expandConfigPaths(null), null);
  assert.equal(expandConfigPaths('x'), 'x');
});

test('contract【默认配置】reentry.config.json 的 forbiddenPrefixes 占位展开为真实绝对路径（文件仍脱敏）', () => {
  const home = process.env.USERPROFILE || os.homedir();
  const raw = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'reentry.config.json'), 'utf8'));
  const out = expandConfigPaths(raw);
  const desktop = out.forbiddenPrefixes.find((p) => typeof p === 'string' && /profiles[\\/]desktop$/.test(p));
  assert.ok(desktop, '展开后应含 desktop profile 前缀');
  assert.ok(path.isAbsolute(desktop), `展开后应为真实绝对路径：${desktop}`);
  assert.ok(desktop.toLowerCase().startsWith(home.toLowerCase()), '应基于真实用户目录');
  assert.equal(desktop.startsWith('%USERPROFILE%'), false, '展开后不得仍含占位');
  // 磁盘文件保持脱敏：原配置对象里仍是占位
  assert.ok(raw.forbiddenPrefixes.includes('%USERPROFILE%/.dsh/profiles/desktop'));
});

