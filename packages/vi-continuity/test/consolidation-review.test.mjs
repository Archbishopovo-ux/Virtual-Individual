import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createConsolidationReview} from '../src/consolidation-review.mjs';

const T = 1_700_000_000_000;
const hash = value => createHash('sha256').update(value).digest('hex');
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vi-consolidation-'));
const episode = (id, statement, seq) => ({id, statement, source: {sessionId: 'session-A', seq}});
const episodeSet = () => [
  episode('E1', '码头 仓库 薄荷茶 码头 仓库', 1),
  episode('E2', '码头 仓库 薄荷茶 新到 一批', 2),
  episode('E3', '又去 码头 仓库 薄荷茶 看了看', 3),
];
const fakeMemory = () => {
  const candidates = new Map();
  const current = [];
  let revision = 'empty';
  return {
    read: () => ({revision, projection: {ok: true, subjectId: 'Synthetic-Subject', current: [...current]}}),
    propose: input => {
      const id = `memory-${hash(JSON.stringify(input))}`;
      if (candidates.has(id)) return {ok: true, id, idempotent: true, status: candidates.get(id).status};
      candidates.set(id, {status: 'proposed', ...input});
      return {ok: true, id, idempotent: false, status: 'proposed'};
    },
    candidateStatus: id => candidates.get(id)?.status ?? 'unknown',
    forgetCandidate: id => { candidates.delete(id); return {ok: true}; },
    candidates,
    current,
    setRevision: value => { revision = value; },
  };
};

test('three episodes sharing a pattern propose one candidate without writing current', () => {
  const dir = root();
  const memory = fakeMemory();
  const review = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const result = review.observe({episodes: episodeSet()});
  assert.equal(result.ok, true);
  assert.equal(result.proposed.length, 1);
  assert.equal(memory.current.length, 0);
  assert.equal(memory.candidateStatus(result.proposed[0].candidateId), 'proposed');
  fs.rmSync(dir, {recursive: true, force: true});
});

test('two episodes are not enough', () => {
  const dir = root();
  const memory = fakeMemory();
  const review = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const result = review.observe({episodes: episodeSet().slice(0, 2)});
  assert.equal(result.proposed.length, 0);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('review progress survives restart and a revision change does not repropose', () => {
  const dir = root();
  const memory = fakeMemory();
  const first = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const initial = first.observe({episodes: episodeSet()});
  assert.equal(initial.proposed.length, 1);
  memory.setRevision('b'.repeat(64));
  const second = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const again = second.observe({episodes: episodeSet()});
  assert.equal(again.proposed.length, 0);
  assert.equal(again.reviewedCount, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('reject removes the candidate and never touches current', () => {
  const dir = root();
  const memory = fakeMemory();
  const review = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const result = review.observe({episodes: episodeSet()});
  const settled = review.settle({patternId: result.proposed[0].patternId, decision: 'reject'});
  assert.equal(settled.ok, true);
  assert.equal(memory.candidateStatus(result.proposed[0].candidateId), 'unknown');
  assert.equal(memory.current.length, 0);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('approved review restores its pending candidate after a cold restart', () => {
  const dir = root();
  const memory = fakeMemory();
  const review = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const result = review.observe({episodes: episodeSet()});
  const patternId = result.proposed[0].patternId;
  assert.equal(review.settle({patternId, decision: 'adopt'}).status, 'approved');
  memory.candidates.clear();
  assert.equal(memory.candidateStatus(result.proposed[0].candidateId), 'unknown');

  const reopened = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const restored = reopened.restorePending();
  assert.equal(restored.ok, true, JSON.stringify(restored.failed));
  assert.equal(restored.restored.length, 1);
  const record = reopened.snapshot().reviewed[patternId];
  assert.equal(record.status, 'approved');
  assert.equal(memory.candidateStatus(record.candidateId), 'proposed');
  memory.candidates.get(record.candidateId).status = 'committed';
  assert.equal(reopened.confirmCommit({patternId}).status, 'adopted');
  assert.equal(memory.current.length, 0);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('approved review reconciles a commit that finished before confirmCommit', () => {
  const dir = root();
  const memory = fakeMemory();
  const review = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const result = review.observe({episodes: episodeSet()});
  const patternId = result.proposed[0].patternId;
  const record = review.snapshot().reviewed[patternId];
  assert.equal(review.settle({patternId, decision: 'adopt'}).status, 'approved');
  memory.current.push({id: 'M5-ENTRY', action: 'adopt', statement: record.statement, source: record.source});
  memory.candidates.clear();
  const reopened = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const reconciled = reopened.restorePending();
  assert.equal(reconciled.ok, true, JSON.stringify(reconciled.failed));
  assert.equal(reconciled.restored.length, 0);
  assert.equal(reconciled.adopted.length, 1);
  assert.equal(reopened.snapshot().reviewed[patternId].status, 'adopted');
  assert.equal(memory.current.length, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('adopt is recorded as approved, and only a committed candidate becomes adopted', () => {
  const dir = root();
  const memory = fakeMemory();
  const review = createConsolidationReview({subjectId: 'Synthetic-Subject', namespace: 'vi-test', memory, root: dir, now: () => T});
  const result = review.observe({episodes: episodeSet()});
  const patternId = result.proposed[0].patternId;
  const settled = review.settle({patternId, decision: 'adopt'});
  assert.equal(settled.status, 'approved');
  assert.equal(memory.current.length, 0);
  assert.equal(review.confirmCommit({patternId}).reason, 'CONSOLIDATION_REVIEW_NOT_COMMITTED');
  memory.candidates.get(settled.candidateId).status = 'committed';
  const confirmed = review.confirmCommit({patternId});
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.status, 'adopted');
  assert.equal(memory.current.length, 0);
  fs.rmSync(dir, {recursive: true, force: true});
});
