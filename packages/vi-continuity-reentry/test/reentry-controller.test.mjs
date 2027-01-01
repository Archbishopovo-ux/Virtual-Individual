/**
 * VI M6 · Continuity Reentry —— L1 编排端到端单测（**假 host + 假 sidecar**，不启真实宿主）
 *
 * 覆盖 §5 的成功路径与各 fail-closed 分支：#1/#2/#3/#4/#5/#7/#9/#10/#12/#14/#15。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createReentryController } from '../src/reentry-controller.mjs';
import { createReentryLedger } from '../src/reentry-ledger.mjs';
import { createSectionInjector } from '../src/host/section-injector.mjs';
import { createCompactionObserver } from '../src/host/compaction-observer.mjs';
import { createEligibilityGate } from '../src/host/host-eligibility.mjs';
import { REENTRY_REASON, LEDGER_STATE, CAPSULE_MARKER_PREFIX, DEFAULT_BUDGET } from '../src/contract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const projection = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'fixtures', 'synthetic-projection.json'), 'utf8'));

const SID = 'TEST-M6-R2-01';
const CID = '11111111-2222-4333-8444-555555555555';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vi-reentry-ctl-'));

/** 假 ctx（只实现本用例需要的端口）。 */
function fakeCtx() {
  const subs = [];
  const disposed = { count: 0 };
  const ctx = {
    _subs: subs,
    _disposed: disposed,
    _lastSection: null,
    on(_n, handler, options) {
      const entry = { handler, options };
      subs.push(entry);
      return () => { const i = subs.indexOf(entry); if (i >= 0) subs.splice(i, 1); };
    },
    systemPrompt: {
      section(section) {
        ctx._lastSection = section;
        return () => { disposed.count += 1; };
      },
    },
  };
  return ctx;
}

/**
 * 组装一个完整的假环境。
 * @param {{
 *   preset?: string, allowed?: string[], endHasError?: boolean, checkpointOk?: boolean,
 *   currentSelf?: Function, readSession?: Function, sectionThrows?: boolean, maxTurnsToConfirm?: number,
 * }} over
 */
function harness(over = {}) {
  const ctx = fakeCtx();
  const calls = { currentSelf: 0, readSession: 0 };
  const sidecar = {
    currentSelf() {
      calls.currentSelf += 1;
      if (typeof over.currentSelf === 'function') return over.currentSelf();
      return { ok: true, current: projection.current, notDoing: projection.notDoing };
    },
  };

  const resolver = { sessionOwner: () => ({ ok: true, subjectId: 'sirius', snapshotVersion: 5 }) };
  const readSession = async (sid) => {
    calls.readSession += 1;
    if (typeof over.readSession === 'function') return over.readSession(sid);
    return {
      session: { id: SID },
      events: [
        { seq: 52, type: 'compaction/summary', data: {} },
        { seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } },
      ],
    };
  };
  const stateOf = () => (over.preset ?? 'sirius-active');

  const config = {
    schema: 'vi-continuity-reentry-config/v1',
    enabled: true,
    subjectId: 'sirius',
    expectedPreset: 'sirius-active',
    allowedSessions: over.allowed ?? [SID],
    budget: { ...DEFAULT_BUDGET },
    limits: { maxAssemble: 1, maxTurnsToConfirm: over.maxTurnsToConfirm ?? 3 },
    section: { name: 'vi:continuity-reentry', order: 9500, channel: 'section' },
  };

  const ledger = createReentryLedger({ dir: tmp(), subjectId: 'sirius' });
  const injectorOver = over.sectionThrows
    ? { ctx: { systemPrompt: { section() { throw new Error('duplicate section name'); } } }, name: 'vi:continuity-reentry', order: 9500 }
    : { ctx, name: 'vi:continuity-reentry', order: 9500, maxAssemble: 1, budgetChars: config.budget.budgetChars };
  const injector = createSectionInjector(injectorOver);
  const eligibility = createEligibilityGate({
    resolver,
    allowedSessions: config.allowedSessions,
    expectedPreset: config.expectedPreset,
    subjectId: config.subjectId,
    stateOf,
  });
  let controller = null;
  const observer = createCompactionObserver({
    ctx,
    onEvent: (s, e) => controller.handleEvent(s, e),
  });
  controller = createReentryController({
    config,
    ledger,
    injector,
    observer,
    sidecar,
    eligibility,
    checkpointPredicate: (src) => src?.kind === 'compact-checkpoint',
    readSession,
  });

  const session = { id: over.sessionId ?? SID };
  const emit = (event, s = session) => {
    for (const sub of ctx._subs.slice()) sub.handler(s, event);
  };
  const emitTurn = (turn, s = session) => emit({ seq: 100 + turn, type: 'turn/start', data: { turn } }, s);

  // 注意：不在此处自动 start()（由测试按需调用），以便单独断言 start 之前的零副作用。
  return { ctx, calls, sidecar, ledger, injector, eligibility, observer, controller, emit, emitTurn, session, config };
}

// ─────────────────────────────────────────────────────────────
// 成功路径 + 送达确认 + 撤走
// ─────────────────────────────────────────────────────────────

test('happy path: 对成功的 compaction/end 注入一次性 section，并在送达后撤走', async () => {
  const h = harness();
  h.observer.start();

  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID, turn: 5 } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID, turn: 5 } });
  await h.observer.whenIdle();

  // 注入成立
  assert.equal(h.injector.isActive(), true, 'section 必须已注册');
  assert.equal(h.ctx._lastSection.name, 'vi:continuity-reentry');
  assert.equal(h.ctx._lastSection.order, 9500);

  // 下一次装配：text() 产出有界文本（一次性）
  const text1 = h.ctx._lastSection.text({});
  assert.ok(text1.includes(CAPSULE_MARKER_PREFIX), '文本必须含 capsule 标记');
  assert.equal(h.ctx._lastSection.text({}), '', '第 2 次装配必须为空串');

  const st = h.controller.status();
  assert.equal(st.stats.injected, 1);
  assert.equal(st.pending.length, 1);

  // 送达确认（官方持久化 system/message 事件）
  h.emit({ seq: 80, type: 'system/message', data: { text: text1 } });
  await h.observer.whenIdle();

  const st2 = h.controller.status();
  assert.equal(st2.stats.delivered, 1);
  assert.equal(st2.pending.length, 0);
  assert.equal(h.injector.isActive(), false, '送达后必须撤走');
  assert.equal(h.ctx._disposed.count, 1);
  assert.equal(h.ledger.status().byState[LEDGER_STATE.DELIVERED], 1);
});

test('negative path: 撤走后下一轮不含该文本（文本提供者已失效）', async () => {
  const h = harness();
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  const text1 = h.ctx._lastSection.text({});
  h.emit({ seq: 80, type: 'system/message', data: { text: text1 } });
  await h.observer.whenIdle();
  // 撤走后宿主即便再问，也拿不到文本（disposer 已生效 + maxAssemble 已用完）
  assert.equal(h.ctx._lastSection.text({}), '');
});

// ─────────────────────────────────────────────────────────────
// fail-closed 分支
// ─────────────────────────────────────────────────────────────

test('#1 失败事务（end 带 error）⇒ skipped/END_HAS_ERROR，且零 sidecar 读', async () => {
  const h = harness();
  h.observer.start();
  h.emit({ seq: 61, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 62, type: 'compaction/end', data: { compactionId: CID, error: 'ManualCompactionError: summary' } });
  await h.observer.whenIdle();
  assert.equal(h.injector.isActive(), false);
  assert.equal(h.calls.currentSelf, 0, '失败路径不得读 sidecar');
  assert.equal(h.calls.readSession, 0, '纯判据失败时连 checkpoint 查询都不该发生');
  assert.equal(h.ledger.status().byState[LEDGER_STATE.SKIPPED], 1);
});

test('#4 会话不在 allowlist ⇒ skipped/SESSION_NOT_ALLOWED 且零查询', async () => {
  const h = harness({ allowed: ['ANOTHER-SESSION'] });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.calls.readSession, 0);
  assert.equal(h.calls.currentSelf, 0);
  assert.equal(h.injector.isActive(), false);
  assert.equal(h.ledger.status().byState[LEDGER_STATE.SKIPPED], 1);
});

test('#4 preset 不符 ⇒ skipped/PRESET_MISMATCH', async () => {
  const h = harness({ preset: 'some-other-preset' });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.calls.currentSelf, 0);
  assert.equal(h.ledger.status().byState[LEDGER_STATE.SKIPPED], 1);
});

test('#3 checkpoint 谓词为假 ⇒ skipped/CHECKPOINT_MARKER_FALSE', async () => {
  const h = harness({
    readSession: async () => ({ session: { id: SID }, events: [{ seq: 53, type: 'user/message', data: { source: { kind: 'ordinary', compactionId: CID } } }] }),
  });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.calls.currentSelf, 0, 'checkpoint 未过 ⇒ 不得读 sidecar');
  assert.equal(h.injector.isActive(), false);
});

test('#3 readSession 抛错 ⇒ failed/CHECKPOINT_QUERY_FAILED', async () => {
  const h = harness({ readSession: async () => { throw new Error('io boom'); } });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.ledger.status().byState[LEDGER_STATE.FAILED], 1);
});

test('#5 去重：同一 compactionId 第二次直接幂等返回（不重复注入）', async () => {
  const h = harness();
  h.observer.start();
  const feed = () => {
    h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
    h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
    h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
    h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  };
  feed();
  await h.observer.whenIdle();
  assert.equal(h.controller.status().stats.injected, 1);
  feed();   // 重放同一 id
  await h.observer.whenIdle();
  assert.equal(h.controller.status().stats.injected, 1, '不得重复注入');
  assert.equal(h.controller.status().stats.deduped, 1);
});

test('#9 投影为空 ⇒ skipped/EMPTY_CURRENT（静默，不注册 section）', async () => {
  const h = harness({ currentSelf: () => ({ ok: true, current: [], notDoing: [] }) });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.calls.currentSelf, 1);
  assert.equal(h.injector.isActive(), false);
  assert.equal(h.ledger.status().byState[LEDGER_STATE.SKIPPED], 1);
});

test('#10 sidecar fault ⇒ failed/SIDECAR_FAULT；closed ⇒ SIDECAR_CLOSED', async () => {
  const h1 = harness({ currentSelf: () => ({ ok: false, reason: 'sidecar is in fault state' }) });
  h1.observer.start();
  h1.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h1.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h1.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h1.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h1.observer.whenIdle();
  assert.equal(h1.ledger.status().byState[LEDGER_STATE.FAILED], 1);
  assert.equal(h1.injector.isActive(), false);

  const h2 = harness({ currentSelf: () => ({ ok: false, reason: 'sidecar is closed' }) });
  h2.observer.start();
  h2.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h2.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h2.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h2.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h2.observer.whenIdle();
  assert.equal(h2.ledger.status().byState[LEDGER_STATE.FAILED], 1);
});

test('#7/#12 section 注册抛错 ⇒ failed，且不重试', async () => {
  const h = harness({ sectionThrows: true });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.ledger.status().byState[LEDGER_STATE.FAILED], 1);
  assert.equal(h.controller.status().stats.injected, 0);
});

test('#14 禁用词命中 ⇒ failed/TEXT_EVAL_FAILED，绝不输出该文本', async () => {
  const bad = { ok: true, current: [{ ...projection.current[0], id: 'sirius#9999', statement: '这条最重要（测试）' }], notDoing: [] };
  const h = harness({ currentSelf: () => bad });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.injector.isActive(), false, '禁用词命中时不得注册 section');
  assert.equal(h.ledger.status().byState[LEDGER_STATE.FAILED], 1);
});

test('#15 送达确认超轮 ⇒ delivered_unconfirmed + 撤走（不重试）', async () => {
  const h = harness({ maxTurnsToConfirm: 1 });
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.injector.isActive(), true);
  h.emitTurn(1);
  await h.observer.whenIdle();
  assert.equal(h.injector.isActive(), true, '第 1 轮仍在等待窗口内');
  h.emitTurn(2);
  await h.observer.whenIdle();
  assert.equal(h.injector.isActive(), false, '超过 maxTurnsToConfirm 必须撤走');
  assert.equal(h.ledger.status().byState[LEDGER_STATE.DELIVERED_UNCONFIRMED], 1);
  assert.equal(h.controller.status().stats.unconfirmed, 1);
});

test('新 compaction/start 会撤走未确认的上一枚胶囊（不留孤儿 section）', async () => {
  const h = harness();
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  assert.equal(h.injector.isActive(), true);
  h.emit({ seq: 70, type: 'compaction/start', data: { compactionId: 'next-compaction-id' } });
  await h.observer.whenIdle();
  assert.equal(h.injector.isActive(), false);
  assert.equal(h.ledger.status().byState[LEDGER_STATE.DELIVERED_UNCONFIRMED], 1);
});

test('dispose：撤走 + 解绑观察者（后续事件不再进入）', async () => {
  const h = harness();
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  const d = h.controller.dispose();
  assert.equal(d.ok, true);
  assert.equal(h.injector.isActive(), false);
  assert.equal(h.ctx._subs.length, 0, '观察者必须已解绑');
  const before = h.controller.status().stats.injected;
  h.emit({ seq: 90, type: 'compaction/end', data: { compactionId: 'zzz' } });
  await h.observer.whenIdle();
  assert.equal(h.controller.status().stats.injected, before);
});

test('一次性：宿主连续 3 次询问，标记至多出现 1 次', async () => {
  const h = harness();
  h.observer.start();
  h.emit({ seq: 51, type: 'compaction/start', data: { compactionId: CID } });
  h.emit({ seq: 52, type: 'compaction/summary', data: { compactionId: CID } });
  h.emit({ seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } });
  h.emit({ seq: 54, type: 'compaction/end', data: { compactionId: CID } });
  await h.observer.whenIdle();
  const outs = [h.ctx._lastSection.text({}), h.ctx._lastSection.text({}), h.ctx._lastSection.text({})];
  assert.equal(outs.filter((o) => o.includes(CAPSULE_MARKER_PREFIX)).length, 1);
});

// ─────────────────────────────────────────────────────────────
// BUG-01 回归（编排级）：同进程内两次成功压缩，各自恰好交付一次
// ─────────────────────────────────────────────────────────────

test('【BUG-01 回归】同进程内 compaction#1 与 compaction#2 各自交付一次（delivered=2）', async () => {
  const CID2 = '22222222-3333-4444-8555-666666666666';
  const readSession = async () => ({
    session: { id: SID },
    events: [
      { seq: 52, type: 'compaction/summary', data: {} },
      { seq: 53, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID } } },
      { seq: 90, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: CID2 } } },
    ],
  });
  const h = harness({ readSession });
  h.observer.start();

  const tx = (cid, base) => [
    { seq: base + 0, type: 'compaction/start', data: { compactionId: cid, turn: 5 } },
    { seq: base + 1, type: 'compaction/summary', data: { compactionId: cid } },
    { seq: base + 2, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: cid } } },
    { seq: base + 3, type: 'compaction/end', data: { compactionId: cid, turn: 5 } },
  ];
  const runAndDeliver = async (cid, base, label) => {
    for (const e of tx(cid, base)) h.emit(e);
    await h.observer.whenIdle();
    const text = h.ctx._lastSection ? h.ctx._lastSection.text({}) : '';
    assert.ok(text.includes(CAPSULE_MARKER_PREFIX), `${label}：必须产出非空 capsule 文本（BUG-01 回归）`);
    assert.ok(text.includes(`sirius:${cid}`), `${label}：必须携带本枚 capsuleId`);
    h.emit({ seq: base + 40, type: 'system/message', data: { text } });
    await h.observer.whenIdle();
  };

  await runAndDeliver(CID, 50, 'compaction#1');
  await runAndDeliver(CID2, 80, 'compaction#2');

  const st = h.controller.status();
  assert.equal(st.stats.injected, 2, '两枚都应注入');
  assert.equal(st.stats.delivered, 2, '两枚都应交付（BUG-01 回归核心断言）');
  assert.equal(st.stats.unconfirmed, 0, '不得退化为 delivered_unconfirmed');
  assert.equal(h.ledger.status().byState[LEDGER_STATE.DELIVERED], 2);
  assert.ok(h.injector.status().registrations >= 2, 'injector 累计注册枚数应 ≥ 2');
  assert.equal(h.injector.status().maxAssemble, 1, '每枚仍只装配一次');
});

// ─────────────────────────────────────────────────────────────
// 边界回归（等价于泽 M6 边界探针 6 项；P1 ZE-M6-01/02、P2 ZE-M6-03/04）
// 独立 harness，**忠实复刻探针形状与判据**（不改探针文件）。
// ─────────────────────────────────────────────────────────────

const ZE_SID = 'TEST-ZE-M6-A';
const ZE_SUBJECT = 'test-ze-subject';
const zeEvent = (type, id = 'TEST-ZE-C1', seq = 10) => ({ type, seq, data: { compactionId: id } });
const zeCheckpoint = (id) => ({ session: { id: ZE_SID }, events: [{ seq: 12, type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId: id } } }] });
const zeProjection = (subjectId = ZE_SUBJECT) => ({
  ok: true,
  subjectId,
  current: [{
    id: 'TEST-ADOPT-1',
    action: 'adopt',
    statement: 'Synthetic preference for quiet conversation.',
    source: { kind: 'user_input', eventId: 'TEST-SOURCE', locator: 'TEST-LOCATOR' },
    recordedAt: '2026-10-10T00:00:00Z',
  }],
});
const zeGate = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

function zeHarness({ dir, readSession, subject = ZE_SUBJECT, ownerState, ledger } = {}) {
  const state = { section: null, reads: 0, registered: 0 };
  const ownership = ownerState ?? { ok: true, subjectId: ZE_SUBJECT, snapshotVersion: 1 };
  const ctx = { systemPrompt: { section(s) { state.section = s; state.registered += 1; return () => { state.section = null; }; } } };
  const log = ledger ?? createReentryLedger({ dir: dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'ze-m6-reg-')), subjectId: ZE_SUBJECT });
  const injector = createSectionInjector({ ctx, name: 'vi:continuity-reentry', order: 9500, budgetChars: DEFAULT_BUDGET.budgetChars });
  const eligibility = createEligibilityGate({
    resolver: { sessionOwner: () => ({ ...ownership }) },
    allowedSessions: [ZE_SID],
    expectedPreset: 'TEST-PRESET',
    subjectId: ZE_SUBJECT,
    stateOf: () => 'TEST-PRESET',
  });
  const controller = createReentryController({
    config: { budget: DEFAULT_BUDGET },
    ledger: log,
    injector,
    eligibility,
    sidecar: { currentSelf() { state.reads += 1; return zeProjection(subject); } },
    checkpointPredicate: (s) => s.kind === 'compact-checkpoint',
    readSession: readSession ?? (async () => zeCheckpoint('TEST-ZE-C1')),
  });
  const session = { id: ZE_SID };
  const seed = async (id = 'TEST-ZE-C1') => {
    await controller.handleEvent(session, zeEvent('compaction/start', id, 10));
    await controller.handleEvent(session, zeEvent('compaction/summary', id, 11));
  };
  return { state, ownership, ledger: log, injector, controller, session, seed };
}

test('boundary【ZE-M6-01】checkpoint await 期间撤销资格 ⇒ 零读零注册', async () => {
  const wait = zeGate();
  const h = zeHarness({ readSession: () => wait.promise });
  await h.seed();
  const running = h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  h.ownership.ok = false; h.ownership.snapshotVersion = 2;
  wait.resolve(zeCheckpoint('TEST-ZE-C1'));
  await running;
  assert.deepEqual({ reads: h.state.reads, registrations: h.state.registered }, { reads: 0, registrations: 0 });
});

test('boundary【ZE-M6-01】checkpoint await 期间 dispose ⇒ 不得复活 section', async () => {
  const wait = zeGate();
  const h = zeHarness({ readSession: () => wait.promise });
  await h.seed();
  const running = h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  h.controller.dispose();
  wait.resolve(zeCheckpoint('TEST-ZE-C1'));
  await running;
  assert.deepEqual({ disposed: h.controller.status().disposed, active: h.injector.isActive(), reads: h.state.reads }, { disposed: true, active: false, reads: 0 });
});

test('boundary【ZE-M6-02】持久去重写失败 ⇒ 首/次均 failed 且零注册（重启重放不注入）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ze-m6-writefail-'));
  const h = zeHarness({ dir });
  fs.mkdirSync(h.ledger.path);
  await h.seed();
  const first = await h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  const h2 = zeHarness({ dir });
  await h2.seed();
  const second = await h2.controller.handleEvent(h2.session, zeEvent('compaction/end', undefined, 13));
  assert.deepEqual({ first: first.stage, second: second.stage, totalRegistered: h.state.registered + h2.state.registered }, { first: 'failed', second: 'failed', totalRegistered: 0 });
});

test('boundary【ZE-M6-04】start 之后的 session/end-seed 使缓冲旧事务失效（END_SEED_STALE）', async () => {
  const h = zeHarness();
  await h.seed();
  await h.controller.handleEvent(h.session, { seq: 20, type: 'session/end-seed', data: {} });
  const result = await h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 21));
  assert.equal(result.reason, 'END_SEED_STALE');
  assert.equal(h.state.registered, 0);
});

test('boundary【ZE-M6-03】foreign session 不得确认目标会话 capsule', async () => {
  const h = zeHarness();
  await h.seed();
  const r = await h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  await h.controller.handleEvent({ id: 'TEST-ZE-M6-FOREIGN' }, { seq: 14, type: 'system/message', data: { text: `${CAPSULE_MARKER_PREFIX}${r.capsuleId}` } });
  assert.equal(h.controller.status().stats.delivered, 0);
  assert.equal(h.injector.isActive(), true);
});

test('boundary【ZE-M6-03】foreign subject projection 不得被渲染为目标主体历史', async () => {
  const h = zeHarness({ subject: 'TEST-FOREIGN-SUBJECT' });
  await h.seed();
  await h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  assert.equal(h.state.registered, 0);
});

// ─────────────────────────────────────────────────────────────
// 边界回归（续）：终态 mark 写失败「不伪报成功」（ZE-M6-02 原文范围）
// ─────────────────────────────────────────────────────────────

/** 构造「对指定 state 的 mark 恒失败」的真实 ledger 包装（append/has/status 仍走真实现）。 */
function zeLedgerFailingOn(stateToFail) {
  const l = createReentryLedger({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ze-m6-markfail-')), subjectId: ZE_SUBJECT });
  return { ...l, mark: (cid, state, patch) => (state === stateToFail ? { ok: false, reason: 'LEDGER_WRITE_FAILED' } : l.mark(cid, state, patch)) };
}

test('boundary【ZE-M6-02】DELIVERED mark 写失败 ⇒ 不伪报 delivered（stats.delivered=0、stage 非 delivered）', async () => {
  const h = zeHarness({ ledger: zeLedgerFailingOn(LEDGER_STATE.DELIVERED) });
  await h.seed();
  const r = await h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  assert.equal(r.stage, 'injected');
  const d = h.controller.confirmDelivery(h.session, { seq: 14, type: 'system/message', data: { text: `${CAPSULE_MARKER_PREFIX}${r.capsuleId}` } });
  assert.notEqual(d.stage, 'delivered', 'mark 失败不得返回 delivered');
  const st = h.controller.status();
  assert.equal(st.stats.delivered, 0, 'mark 失败不得伪报 delivered');
  assert.ok(st.stats.failed >= 1, '如实记 failed');
  assert.equal(h.injector.isActive(), false, '物理撤走照常');
  assert.equal(st.pending.length, 0, 'pending 移除照常');
});

test('boundary【ZE-M6-02】撤走时 DELIVERED_UNCONFIRMED mark 写失败 ⇒ 不伪报（unconfirmed 不增）', async () => {
  const h = zeHarness({ ledger: zeLedgerFailingOn(LEDGER_STATE.DELIVERED_UNCONFIRMED) });
  await h.seed();
  const r = await h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  assert.equal(r.stage, 'injected');
  const w = h.controller.withdraw(REENTRY_REASON.DELIVERY_UNCONFIRMED);
  assert.equal(w.ok, true);
  assert.equal(h.controller.status().stats.unconfirmed, 0, 'mark 失败不得伪报 unconfirmed');
  assert.equal(h.injector.isActive(), false, '物理撤走照常');
});

test('boundary【ZE-M6-02】turn/start 超轮撤走的 mark 写失败 ⇒ 不伪报（unconfirmed 不增）', async () => {
  const h = zeHarness({ ledger: zeLedgerFailingOn(LEDGER_STATE.DELIVERED_UNCONFIRMED) });
  await h.seed();
  const r = await h.controller.handleEvent(h.session, zeEvent('compaction/end', undefined, 13));
  assert.equal(r.stage, 'injected');
  for (let t = 1; t <= 4; t += 1) await h.controller.handleEvent(h.session, { seq: 100 + t, type: 'turn/start', data: { turn: t } });
  assert.equal(h.controller.status().stats.unconfirmed, 0, 'mark 失败不得伪报 unconfirmed');
  assert.equal(h.injector.isActive(), false, '超轮撤走照常');
});
