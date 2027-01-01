import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAssociationStore} from '../src/association-store.mjs';
import {createMemoryUseReceiptAdapter} from '../src/memory-use-receipt.mjs';

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vi-receipt-'));
const T = 1_700_000_000_000;
const make = overrides => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  const verifyAction = receipt => ({
    ok: true,
    status: 'completed',
    actionReceiptId: receipt.actionReceiptId,
    subjectId: 'Synthetic-Subject',
    namespace: 'vi-test',
    sessionId: receipt.sessionId,
    turn: receipt.turn,
    exposedIds: receipt.exposedIds,
    usedIds: receipt.explicitlyUsedIds,
    ...overrides,
  });
  const adapter = createMemoryUseReceiptAdapter({subjectId: 'Synthetic-Subject', namespace: 'vi-test', store, verifyAction, now: () => T});
  return {dir, store, adapter};
};
const receipt = overrides => ({
  receiptId: 'receipt-1',
  subjectId: 'Synthetic-Subject',
  namespace: 'vi-test',
  sessionId: 'session-A',
  turn: 3,
  exposedIds: ['A', 'B'],
  explicitlyUsedIds: ['A', 'B'],
  actionReceiptId: 'action-1',
  sourceFrontier: 'frontier-1',
  ...overrides,
});

test('a verifier is required; caller-only receipts are refused', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  assert.throws(() => createMemoryUseReceiptAdapter({subjectId: 'Synthetic-Subject', namespace: 'vi-test', store}), /MEMORY_USE_RECEIPT_CONFIG/);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('explicit ids must be a subset of the trusted exposed set', () => {
  const {dir, adapter} = make();
  const result = adapter.submit(receipt({explicitlyUsedIds: ['A', 'C']}));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'RECEIPT_USE_NOT_EXPOSED');
  const claimedExtra = make({exposedIds: ['A']});
  const extra = claimedExtra.adapter.submit(receipt({exposedIds: ['A', 'B'], explicitlyUsedIds: ['A', 'B']}));
  assert.equal(extra.ok, false);
  assert.equal(extra.reason, 'RECEIPT_NOT_EXPOSED');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.rmSync(claimedExtra.dir, {recursive: true, force: true});
});

test('no explicit use means no reinforcement', () => {
  const {dir, store, adapter} = make();
  const result = adapter.submit(receipt({explicitlyUsedIds: []}));
  assert.equal(result.ok, true);
  assert.equal(result.noop, true);
  assert.equal(store.readCursor().seq, 0);
  assert.deepEqual(store.getNeighbors(['A']), []);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('caller self-reported use cannot override the trusted empty use set', () => {
  const {dir, store, adapter} = make({usedIds: []});
  const result = adapter.submit(receipt({exposedIds: ['A', 'B'], explicitlyUsedIds: ['A', 'B']}));
  assert.equal(result.ok, true);
  assert.equal(result.noop, true);
  assert.equal(store.readCursor().seq, 0);
  assert.deepEqual(store.getNeighbors(['A']), []);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('verified co-use creates an edge and the same receipt is idempotent', () => {
  const {dir, store, adapter} = make();
  assert.equal(adapter.submit(receipt()).ok, true);
  assert.deepEqual(store.getNeighbors(['A']).map(row => row.id), ['B']);
  assert.equal(adapter.submit(receipt()).duplicate, true);
  assert.equal(store.readCursor().seq, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('the same stable action with a new receipt id cannot reinforce after restart', () => {
  const {dir, store, adapter} = make();
  adapter.submit(receipt({receiptId: 'receipt-1', actionReceiptId: 'action-stable'}));
  const before = store.getNeighbors(['A']).find(row => row.id === 'B').strength;
  const secondStore = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  const verifyAction = input => ({ok: true, status: 'completed', actionReceiptId: input.actionReceiptId,
    subjectId: 'Synthetic-Subject', namespace: 'vi-test', sessionId: input.sessionId, turn: input.turn,
    exposedIds: input.exposedIds, usedIds: input.explicitlyUsedIds});
  const second = createMemoryUseReceiptAdapter({subjectId: 'Synthetic-Subject', namespace: 'vi-test', store: secondStore, verifyAction, now: () => T});
  const result = second.submit(receipt({receiptId: 'receipt-2', actionReceiptId: 'action-stable'}));
  assert.equal(result.duplicate, true);
  const after = secondStore.getNeighbors(['A']).find(row => row.id === 'B').strength;
  assert.equal(after, before);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('withdrawn, expired and non-completed actions are refused', () => {
  for (const [overrides, reason] of [
    [{withdrawn: true}, 'RECEIPT_ACTION_WITHDRAWN'],
    [{revoked: true}, 'RECEIPT_ACTION_WITHDRAWN'],
    [{status: 'pending'}, 'RECEIPT_ACTION_NOT_COMPLETED'],
    [{expiresAt: T - 1}, 'RECEIPT_ACTION_EXPIRED'],
  ]) {
    const {dir, adapter} = make(overrides);
    const result = adapter.submit(receipt());
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('the persisted log contains ids only, never prose', () => {
  const {dir, store, adapter} = make();
  adapter.submit(receipt());
  const log = fs.readFileSync(path.join(dir, 'associations.jsonl'), 'utf8');
  assert.equal(log.includes('secret private statement'), false);
  assert.equal(store.readCursor().edges, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});
