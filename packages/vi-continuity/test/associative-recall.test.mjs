import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAssociationStore} from '../src/association-store.mjs';
import {createAssociativeRecall} from '../src/associative-recall.mjs';

const T = 1_700_000_000_000;
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vi-assoc-recall-'));
const direct = () => ({
  status: 'ready',
  revision: 'a'.repeat(64),
  records: [{id: 'A'}, {id: 'B'}, {id: 'C'}, {id: 'D'}],
  scores: [{id: 'A', evidence: 3}, {id: 'B', evidence: 2}, {id: 'C', evidence: 1}, {id: 'D', evidence: 0.5}],
});
const resolve = ({sourceId}) => sourceId === 'E' ? {ok: true, id: 'E', statement: 'synthetic E', source: {kind: 'document'}} : null;

test('without edges the result is exactly the direct Fish result', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  const recall = createAssociativeRecall({fishSelector: {select: direct}, store, resolveSource: resolve});
  const result = recall.recall({view: {}, query: 'q', sessionId: 's'});
  assert.deepEqual(result.records.map(row => row.id), ['A', 'B', 'C', 'D']);
  assert.equal(result.associativeCount, 0);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('a query returning two memories does not reinforce an edge', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  store.applyVerifiedBatch({batchId: 'b1', seq: 1, subjectId: 'Synthetic-Subject', namespace: 'vi-test',
    receiptId: 'r1', actionReceiptId: 'a1', mutations: [{kind: 'co-use', a: 'C', b: 'E'}]});
  const before = store.readCursor().seq;
  const recall = createAssociativeRecall({fishSelector: {select: direct}, store, resolveSource: resolve});
  recall.recall({view: {}, query: 'q', sessionId: 's'});
  recall.recall({view: {}, query: 'q', sessionId: 's'});
  assert.equal(store.readCursor().seq, before);
  assert.equal(store.getNeighbors(['C'])[0].strength, 0.1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('one-hop association adds at most two results after three direct results', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  store.applyVerifiedBatch({batchId: 'b1', seq: 1, subjectId: 'Synthetic-Subject', namespace: 'vi-test',
    receiptId: 'r1', actionReceiptId: 'a1', mutations: [{kind: 'co-use', a: 'C', b: 'E'}]});
  const recall = createAssociativeRecall({fishSelector: {select: direct}, store, resolveSource: resolve});
  const result = recall.recall({view: {}, query: 'q', sessionId: 's'});
  assert.deepEqual(result.records.map(row => row.id), ['A', 'B', 'C', 'E', 'D']);
  assert.equal(result.associativeCount, 1);
  assert.equal(result.records.filter(row => !row.associative).length, 4);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('an unresolvable neighbor is dropped', () => {
  const dir = root();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root: dir, now: () => T});
  store.applyVerifiedBatch({batchId: 'b1', seq: 1, subjectId: 'Synthetic-Subject', namespace: 'vi-test',
    receiptId: 'r1', actionReceiptId: 'a1', mutations: [{kind: 'co-use', a: 'C', b: 'E'}]});
  const recall = createAssociativeRecall({fishSelector: {select: direct}, store, resolveSource: () => null});
  const result = recall.recall({view: {}, query: 'q', sessionId: 's'});
  assert.deepEqual(result.records.map(row => row.id), ['A', 'B', 'C', 'D']);
  assert.equal(result.associativeCount, 0);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('a neighbor shared by multiple direct seeds is projected only once', () => {
  const dir = root();
  const store = createAssociationStore({subjectId:'Synthetic-Subject',namespace:'vi-test',root:dir,now:()=>T});
  try {
    store.applyVerifiedBatch({batchId:'shared',seq:1,subjectId:'Synthetic-Subject',namespace:'vi-test',
      receiptId:'shared',actionReceiptId:'shared-action',
      mutations:[{kind:'co-use',a:'A',b:'E'},{kind:'co-use',a:'B',b:'E'}]});
    const recall=createAssociativeRecall({fishSelector:{select:direct},store,resolveSource:resolve});
    const found=recall.recall({view:{},query:'q',sessionId:'s'});
    assert.equal(found.records.filter(row=>row.id==='E').length,1);
    assert.equal(found.associativeCount,1);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('graph failure falls back to the direct result', () => {
  const broken = {getNeighbors() { throw Error('GRAPH_DOWN'); }, readCursor: () => ({seq: 0})};
  const recall = createAssociativeRecall({fishSelector: {select: direct}, store: broken, resolveSource: resolve});
  const result = recall.recall({view: {}, query: 'q', sessionId: 's'});
  assert.deepEqual(result.records.map(row => row.id), ['A', 'B', 'C', 'D']);
  assert.equal(result.degraded, true);
  assert.equal(result.associationUnavailable, true);
});
