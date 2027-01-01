import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAssociationStore} from '../src/association-store.mjs';

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vi-assoc-'));
const T = 1_700_000_000_000;

test('empty graph returns no neighbors', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  assert.deepEqual(store.getNeighbors(['A']), []);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('a verified co-use batch creates an edge and is idempotent', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  const batch = {batchId: 'b1', seq: 1, subjectId: 'Synthetic-Subject', namespace: 'vi-test',
    receiptId: 'r1', actionReceiptId: 'a1', mutations: [{kind: 'co-use', a: 'A', b: 'B'}]};
  assert.equal(store.applyVerifiedBatch(batch).ok, true);
  assert.deepEqual(store.getNeighbors(['A']).map(row => row.id), ['B']);
  const duplicate = store.applyVerifiedBatch({...batch, seq: 2});
  assert.equal(duplicate.duplicate, true);
  assert.equal(store.readCursor().seq, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('restart rebuilds the same edges and weights', () => {
  const dir = root();
  const first = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  first.applyVerifiedBatch({batchId: 'b1', seq: 1, subjectId: 'Synthetic-Subject', namespace: 'vi-test',
    receiptId: 'r1', actionReceiptId: 'a1', mutations: [{kind: 'co-use', a: 'A', b: 'B'}]});
  const second = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  assert.equal(second.readCursor().seq, 1);
  assert.deepEqual(second.getNeighbors(['A']).map(row => row.id), ['B']);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('foreign namespace and corrupt lines are rejected without losing good edges', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  const foreign = store.applyVerifiedBatch({batchId: 'b1', seq: 1, subjectId: 'Synthetic-Subject',
    namespace: 'other', receiptId: 'r1', actionReceiptId: 'a1', mutations: [{kind: 'co-use', a: 'A', b: 'B'}]});
  assert.equal(foreign.ok, false);
  assert.equal(foreign.reason, 'ASSOCIATION_NAMESPACE');
  store.applyVerifiedBatch({batchId: 'b2', seq: 1, subjectId: 'Synthetic-Subject', namespace: 'vi-test',
    receiptId: 'r2', actionReceiptId: 'a2', mutations: [{kind: 'co-use', a: 'A', b: 'C'}]});
  fs.appendFileSync(path.join(dir, 'associations.jsonl'), 'not-json\n');
  const fresh = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  assert.equal(fresh.readCursor().corruptLines, 1);
  assert.deepEqual(fresh.getNeighbors(['A']).map(row => row.id), ['C']);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('effective weight decays with the fixed clock', () => {
  const dir = root();
  let instant = T;
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => instant});
  store.applyVerifiedBatch({batchId: 'b1', seq: 1, subjectId: 'Synthetic-Subject', namespace: 'vi-test',
    receiptId: 'r1', actionReceiptId: 'a1', mutations: [{kind: 'co-use', a: 'A', b: 'B'}]});
  const before = store.getNeighbors(['A'])[0].strength;
  instant = T + 30 * 24 * 60 * 60 * 1000;
  const after = store.getNeighbors(['A'])[0].strength;
  assert.ok(after < before, `${after} should be lower than ${before}`);
  fs.rmSync(dir, {recursive: true, force: true});
});
