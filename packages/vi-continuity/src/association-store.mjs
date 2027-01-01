import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const SCHEMA = 'vi-association-batch/1';
const SNAPSHOT_SCHEMA = 'vi-association-snapshot/1';
const DAY_MS = 24 * 60 * 60 * 1000;
const key = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/u.test(value);
const idOk = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const nonempty = value => typeof value === 'string' && value.length > 0;
const sha = value => createHash('sha256').update(value).digest('hex');
const edgeKey = (a, b) => a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
const pair = (a, b) => a < b ? [a, b] : [b, a];

/** Append-only association graph. Edges are undirected and persisted as one
 * checksummed JSONL batch per verified use receipt; a snapshot is only a cache,
 * never the authority. No private prose, only IDs and counts. */
export function createAssociationStore({
  subjectId,
  namespace = 'default',
  root,
  now = Date.now,
  decayPerDay = 0.02,
  reinforceStep = 0.1,
  provisionalStrength = 0.03,
} = {}) {
  if (!key(subjectId) || !key(namespace) || !path.isAbsolute(root ?? '') || typeof now !== 'function') {
    throw Error('ASSOCIATION_STORE_CONFIG');
  }
  if (!Number.isFinite(decayPerDay) || decayPerDay < 0 || decayPerDay > 1) throw Error('ASSOCIATION_STORE_DECAY');
  if (!Number.isFinite(reinforceStep) || reinforceStep <= 0 || reinforceStep > 1) throw Error('ASSOCIATION_STORE_STEP');

  fs.mkdirSync(root, {recursive: true});
  const logPath = path.join(root, 'associations.jsonl');
  const snapshotPath = path.join(root, 'associations.snapshot.json');
  const edges = new Map();
  const receipts = new Set();
  const actions = new Set();
  let cursor = 0;
  let corruptLines = 0;

  const effective = (edge, instant) => {
    const ageDays = Math.max(0, instant - edge.lastReinforcedAt) / DAY_MS;
    return Math.max(0, Math.min(1, edge.strength * Math.exp(-decayPerDay * ageDays)));
  };

  const record = batch => {
    const body = {
      schema: SCHEMA,
      subjectId,
      namespace,
      batchId: batch.batchId,
      seq: batch.seq,
      sourceFrontier: batch.sourceFrontier ?? null,
      receiptId: batch.receiptId,
      actionReceiptId: batch.actionReceiptId,
      mutations: batch.mutations,
      at: batch.at,
    };
    return JSON.stringify({...body, checksum: sha(JSON.stringify(body))});
  };

  const applyMutations = (mutations, instant, receiptId) => {
    for (const mutation of mutations) {
      if (!mutation || !['co-use', 'discover'].includes(mutation.kind) || !idOk(mutation.a) || !idOk(mutation.b) || mutation.a === mutation.b) {
        continue;
      }
      const [a, b] = pair(mutation.a, mutation.b);
      const keyValue = edgeKey(a, b);
      const existing = edges.get(keyValue);
      if (existing === undefined) {
        edges.set(keyValue, {
          a,
          b,
          strength: mutation.kind === 'discover' ? provisionalStrength : reinforceStep,
          state: mutation.kind === 'discover' ? 'provisional' : 'reinforced',
          coUseCount: mutation.kind === 'discover' ? 0 : 1,
          firstSeenAt: instant,
          lastReinforcedAt: instant,
          evidenceReceiptIds: receiptId === null ? [] : [receiptId],
        });
        continue;
      }
      if (mutation.kind === 'discover') continue;
      existing.strength = Math.min(1, existing.strength + reinforceStep);
      existing.state = 'reinforced';
      existing.coUseCount += 1;
      existing.lastReinforcedAt = instant;
      if (receiptId !== null && !existing.evidenceReceiptIds.includes(receiptId)) {
        existing.evidenceReceiptIds.push(receiptId);
        if (existing.evidenceReceiptIds.length > 16) existing.evidenceReceiptIds.shift();
      }
    }
  };

  const replay = () => {
    edges.clear();
    receipts.clear();
    actions.clear();
    cursor = 0;
    corruptLines = 0;
    let text;
    try {
      text = fs.readFileSync(logPath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let item;
      try {
        item = JSON.parse(line);
      } catch {
        corruptLines += 1;
        continue;
      }
      if (!item || item.schema !== SCHEMA || item.subjectId !== subjectId || item.namespace !== namespace
        || !key(item.batchId) || !Number.isSafeInteger(item.seq) || item.seq !== cursor + 1
        || typeof item.actionReceiptId !== 'string' || !idOk(item.actionReceiptId)
        || !Array.isArray(item.mutations) || typeof item.checksum !== 'string') {
        corruptLines += 1;
        continue;
      }
      const body = {
        schema: item.schema,
        subjectId: item.subjectId,
        namespace: item.namespace,
        batchId: item.batchId,
        seq: item.seq,
        sourceFrontier: item.sourceFrontier ?? null,
        receiptId: item.receiptId,
        actionReceiptId: item.actionReceiptId,
        mutations: item.mutations,
        at: item.at,
      };
      if (sha(JSON.stringify(body)) !== item.checksum) {
        corruptLines += 1;
        continue;
      }
      if (receipts.has(item.batchId) || actions.has(item.actionReceiptId)) continue;
      const instant = Number.isFinite(item.at) ? item.at : now();
      applyMutations(item.mutations, instant, typeof item.receiptId === 'string' ? item.receiptId : null);
      receipts.add(item.batchId);
      actions.add(item.actionReceiptId);
      cursor = item.seq;
    }
  };

  const append = line => {
    const fd = fs.openSync(logPath, 'a');
    try {
      fs.writeSync(fd, `${line}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };

  replay();

  const applyVerifiedBatch = batch => {
    if (!batch || !key(batch.batchId) || !Number.isSafeInteger(batch.seq) || batch.seq < 1
      || !Array.isArray(batch.mutations) || typeof batch.receiptId !== 'string' || !idOk(batch.receiptId)
      || typeof batch.actionReceiptId !== 'string' || !idOk(batch.actionReceiptId)) {
      return {ok: false, reason: 'ASSOCIATION_BATCH_SHAPE'};
    }
    if (batch.namespace !== namespace || batch.subjectId !== subjectId) {
      return {ok: false, reason: 'ASSOCIATION_NAMESPACE'};
    }
    if (receipts.has(batch.batchId) || actions.has(batch.actionReceiptId)) return {ok: true, duplicate: true, cursor};
    if (batch.seq !== cursor + 1) return {ok: false, reason: 'ASSOCIATION_SEQ'};
    const instant = now();
    if (!Number.isFinite(instant)) return {ok: false, reason: 'ASSOCIATION_CLOCK'};
    const line = record({...batch, at: instant});
    const parsed = JSON.parse(line);
    const body = {...parsed};
    delete body.checksum;
    if (sha(JSON.stringify(body)) !== parsed.checksum) return {ok: false, reason: 'ASSOCIATION_CHECKSUM'};
    append(line);
    applyMutations(batch.mutations, instant, batch.receiptId);
    receipts.add(batch.batchId);
    actions.add(batch.actionReceiptId);
    cursor = batch.seq;
    return {ok: true, duplicate: false, cursor};
  };

  const getNeighbors = (ids, {max = 8} = {}) => {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const wanted = new Set(ids.filter(idOk));
    if (wanted.size === 0) return [];
    const instant = now();
    if (!Number.isFinite(instant)) return [];
    const found = [];
    for (const edge of edges.values()) {
      const other = wanted.has(edge.a) ? edge.b : (wanted.has(edge.b) ? edge.a : null);
      if (other === null || wanted.has(other)) continue;
      const weight = effective(edge, instant);
      if (weight < 0.01) continue;
      found.push({id: other, strength: weight, state: edge.state, coUseCount: edge.coUseCount, lastReinforcedAt: edge.lastReinforcedAt});
    }
    found.sort((left, right) => right.strength - left.strength || left.id.localeCompare(right.id));
    return found.slice(0, max);
  };

  const snapshot = () => {
    const instant = now();
    const payload = {
      schema: SNAPSHOT_SCHEMA,
      subjectId,
      namespace,
      cursor,
      writtenAt: instant,
      edges: [...edges.values()].map(edge => ({...edge, evidenceReceiptIds: [...edge.evidenceReceiptIds]})),
    };
    const temporary = `${snapshotPath}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(payload)}\n`, 'utf8');
    fs.renameSync(temporary, snapshotPath);
    return payload;
  };

  return Object.freeze({
    subjectId,
    namespace,
    root,
    logPath,
    snapshotPath,
    readCursor: () => ({seq: cursor, batches: receipts.size, edges: edges.size, corruptLines}),
    getNeighbors,
    applyVerifiedBatch,
    snapshot,
    rebuild() {
      replay();
      return {seq: cursor, edges: edges.size, corruptLines};
    },
    close() {},
  });
}
