import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAssociationStore} from '../src/association-store.mjs';
import {createEpisodeIndex, extractEpisodeEntities} from '../src/episode-index.mjs';

const T = 1_700_000_000_000;
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vi-episode-'));
const document = id => ({kind: 'document', sourceId: id, revision: 'a'.repeat(64)});

test('two shared rare tokens create one provisional edge', () => {
  const root = dir();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root, now: () => T});
  const index = createEpisodeIndex({subjectId: 'Synthetic-Subject', namespace: 'vi-test', store, now: () => T});
  index.indexEpisode({id: 'E1', statement: '旧码头 仓库 薄荷茶 旧码头 仓库', source: document('baseline-1101')});
  const result = index.indexEpisode({id: 'E2', statement: '新码头 仓库 薄荷茶 码头 仓库', source: document('baseline-1102')});
  assert.equal(result.links, 1);
  const neighbors = store.getNeighbors(['E1']);
  assert.equal(neighbors.length, 1);
  assert.equal(neighbors[0].id, 'E2');
  assert.equal(neighbors[0].state, 'provisional');
  fs.rmSync(root, {recursive: true, force: true});
});

test('one shared token does not create an edge', () => {
  const root = dir();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root, now: () => T});
  const index = createEpisodeIndex({subjectId: 'Synthetic-Subject', namespace: 'vi-test', store, now: () => T});
  index.indexEpisode({id: 'E1', statement: '码头 薄荷茶', source: document('baseline-1101')});
  const result = index.indexEpisode({id: 'E2', statement: '码头 黑咖啡', source: document('baseline-1102')});
  assert.equal(result.links, 0);
  assert.deepEqual(store.getNeighbors(['E1']), []);
  fs.rmSync(root, {recursive: true, force: true});
});

test('duplicate episode ids are idempotent and do not add edges', () => {
  const root = dir();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root, now: () => T});
  const index = createEpisodeIndex({subjectId: 'Synthetic-Subject', namespace: 'vi-test', store, now: () => T});
  index.indexEpisode({id: 'E1', statement: '码头 仓库 薄荷茶', source: document('baseline-1101')});
  const duplicate = index.indexEpisode({id: 'E1', statement: '码头 仓库 薄荷茶', source: document('baseline-1102')});
  assert.equal(duplicate.duplicate, true);
  assert.equal(store.readCursor().seq, 0);
  fs.rmSync(root, {recursive: true, force: true});
});

test('snapshot revision is deterministic and list is rebuildable', () => {
  const root = dir();
  const store = createAssociationStore({subjectId: 'Synthetic-Subject', namespace: 'vi-test', root, now: () => T});
  const index = createEpisodeIndex({subjectId: 'Synthetic-Subject', namespace: 'vi-test', store, now: () => T});
  index.indexEpisode({id: 'E1', statement: '码头 仓库 薄荷茶', source: document('baseline-1101')});
  const first = index.snapshot();
  const second = index.snapshot();
  assert.equal(first.revision, second.revision);
  assert.equal(first.episodes.length, 1);
  index.rebuild();
  assert.equal(index.size(), 0);
  fs.rmSync(root, {recursive: true, force: true});
});

test('entity extraction is bounded and drops stop words', () => {
  const entities = extractEpisodeEntities('我们现在 觉得 码头 仓库 薄荷茶 码头 仓库', {maxEntities: 4});
  assert.ok(entities.includes('码头'));
  assert.ok(entities.includes('仓库'));
  assert.ok(!entities.includes('我们'));
  assert.ok(entities.length <= 4);
});
