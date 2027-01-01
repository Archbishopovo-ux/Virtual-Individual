import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSyncedPreset, diffPersona, readPersonaBlock} from '../src/state/persona-sync.mjs';

const yml = () => [
  '- id: persona',
  '  config:',
  '    prefix: |+',
  '      line one',
  '      line two',
  '  other: x',
].join('\n');

test('读取 prefix 块：6 空格缩进，空行保持', () => {
  const parsed = readPersonaBlock(yml());
  assert.deepEqual(parsed.block, ['line one', 'line two']);
  assert.equal(parsed.lines[parsed.start], '    prefix: |+');
});

test('漂移判断：内容一致 / 变化', () => {
  assert.deepEqual(diffPersona('line one\nline two', yml()), {drift: false, soulLines: 2, presetLines: 2});
  assert.deepEqual(diffPersona('line one\nchanged', yml()), {drift: true, soulLines: 2, presetLines: 2});
});

test('重建只替换 prefix 块，保留后续行', () => {
  const result = buildSyncedPreset('new a\n\nnew b', yml());
  assert.ok(result.text.includes('    prefix: |+\n      new a\n\n      new b\n  other: x'));
  assert.equal(result.lines, 3);
  assert.equal(diffPersona('new a\n\nnew b', result.text).drift, false);
});

test('找不到 marker 抛错', () => {
  assert.throws(() => readPersonaBlock('- id: x'), /PERSONA_MARKER_MISSING/);
});
