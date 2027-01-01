/**
 * SOUL → preset persona 块的单向同步：移植自 retired dsh-sirius-state `sync-persona.mjs:1-45`。
 * 只做解析/漂移判断/重建文本；本模块不写文件，写入由调用方显式执行。
 */
const INDENT = '      '; // 6 空格块标量缩进
const MARKER = '    prefix: |+';

export function readPersonaBlock(presetYml) {
  const lines = String(presetYml ?? '').split('\n');
  const start = lines.findIndex(line => line === MARKER);
  if (start < 0) throw Error('PERSONA_MARKER_MISSING');
  let end = start + 1;
  while (end < lines.length && (lines[end].startsWith(INDENT) || lines[end] === '')) end++;
  const block = lines.slice(start + 1, end).map(line => line.startsWith(INDENT) ? line.slice(INDENT.length) : line);
  return {lines, start, end, block};
}

export function diffPersona(soulText, presetYml) {
  const parsed = readPersonaBlock(presetYml);
  const wanted = String(soulText ?? '').split('\n');
  const drift = !(wanted.length === parsed.block.length && wanted.every((line, index) => line === parsed.block[index]));
  return {drift, soulLines: wanted.length, presetLines: parsed.block.length};
}

export function buildSyncedPreset(soulText, presetYml) {
  const parsed = readPersonaBlock(presetYml);
  const wanted = String(soulText ?? '').split('\n');
  const block = wanted.map(line => line.length === 0 ? '' : INDENT + line);
  const out = [...parsed.lines.slice(0, parsed.start + 1), ...block, ...parsed.lines.slice(parsed.end)];
  return {text: out.join('\n'), lines: block.length, changed: true};
}
