import {createHash} from 'node:crypto';

const sha = value => createHash('sha256').update(value).digest('hex');
const idOk = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const statementOk = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 2000;
const sourceOk = source => {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
  if (source.kind === 'document') {
    return typeof source.sourceId === 'string' && /^[A-Za-z0-9._-]{1,120}$/u.test(source.sourceId)
      && typeof source.revision === 'string' && /^[a-f0-9]{64}$/u.test(source.revision);
  }
  return typeof source.sessionId === 'string' && Number.isSafeInteger(source.seq) && source.seq >= 0;
};

const STOP = new Set([
  '我们', '你们', '他们', '现在', '一个', '没有', '自己', '什么', '这个', '那个', '因为', '所以',
  '可以', '已经', '还是', '就是', '不是', '觉得', '知道', '时候', '东西', '事情', '地方', '真的',
  '有点', '然后', '如果', '但是', '而且', '以及', '之后', '之前', '今天', '昨天', '明天', '这里',
  '那里', '还是', '只是', '不过', '其实', '应该', '可能', '需要', '喜欢', '一次', '一点',
]);

/** Extract deterministic, rare-ish tokens. This is a discovery hint, not a
 * semantic model: shared tokens only create a low-strength provisional edge. */
export function extractEpisodeEntities(statement, {maxEntities = 8} = {}) {
  const tokens = [];
  const push = token => {
    const normalized = token.toLowerCase();
    if (normalized.length < 2 || STOP.has(normalized)) return;
    if (!tokens.includes(normalized)) tokens.push(normalized);
  };
  for (const match of statement.matchAll(/[\u4e00-\u9fff]{2,4}/gu)) push(match[0]);
  for (const match of statement.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,30}/gu)) push(match[0]);
  return tokens.slice(0, maxEntities);
}

/** Rebuildable episode index. It only writes provisional `discover` edges when
 * two episodes share at least two tokens; no Host receipt is implied. */
export function createEpisodeIndex({subjectId, namespace = 'default', store, now = Date.now, minSharedEntities = 2, maxEntities = 8, maxDocumentFrequencyRatio = 0.5} = {}) {
  if (!idOk(subjectId) || !idOk(namespace) || !store || typeof store.applyVerifiedBatch !== 'function') {
    throw Error('EPISODE_INDEX_CONFIG');
  }
  if (!Number.isSafeInteger(minSharedEntities) || minSharedEntities < 1 || minSharedEntities > 8) throw Error('EPISODE_INDEX_SHARED');
  const episodes = new Map();

  const indexEpisode = ({id, statement, source} = {}) => {
    if (!idOk(id) || !statementOk(statement) || !sourceOk(source)) return {ok: false, reason: 'EPISODE_SHAPE'};
    if (episodes.has(id)) return {ok: true, duplicate: true, links: 0};
    const entities = extractEpisodeEntities(statement, {maxEntities});
    if (entities.length < minSharedEntities) {
      episodes.set(id, {id, statement, source, entities, at: now()});
      return {ok: true, duplicate: false, links: 0, entities};
    }
    const frequent = new Set();
    if (episodes.size >= 3) {
      for (const entity of entities) {
        let count = 0;
        for (const episode of episodes.values()) if (episode.entities.includes(entity)) count += 1;
        if (count / episodes.size > maxDocumentFrequencyRatio) frequent.add(entity);
      }
    }
    let links = 0;
    for (const existing of episodes.values()) {
      const shared = entities.filter(entity => !frequent.has(entity) && existing.entities.includes(entity));
      if (shared.length < minSharedEntities) continue;
      const pair = [id, existing.id].sort();
      const digest = sha(JSON.stringify(pair)).slice(0, 32);
      const result = store.applyVerifiedBatch({
        batchId: `discover-${digest}`,
        seq: store.readCursor().seq + 1,
        subjectId,
        namespace,
        sourceFrontier: null,
        receiptId: `discover-${digest}`,
        actionReceiptId: `discover-${digest}`,
        mutations: [{kind: 'discover', a: pair[0], b: pair[1]}],
      });
      if (result?.ok === true) links += 1;
    }
    episodes.set(id, {id, statement, source, entities, at: now()});
    return {ok: true, duplicate: false, links, entities};
  };

  const list = () => [...episodes.values()].map(({id, statement, source}) => ({id, statement, source}));
  const snapshot = () => {
    const ordered = [...episodes.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(({id, statement, source, entities}) => ({id, statement, source, entities}));
    return {schema: 'vi-episode-index/1', subjectId, namespace, revision: sha(JSON.stringify(ordered)), episodes: ordered};
  };

  return Object.freeze({
    subjectId,
    namespace,
    indexEpisode,
    list,
    snapshot,
    rebuild() { episodes.clear(); },
    size: () => episodes.size,
  });
}
