import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {extractEpisodeEntities} from './episode-index.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const idOk = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const sourceOk = source => source && typeof source === 'object' && (
  (source.kind === 'document' && typeof source.sourceId === 'string' && typeof source.revision === 'string')
  || (typeof source.sessionId === 'string' && Number.isSafeInteger(source.seq))
);

/** G4 review port: three or more episodes sharing a rare pattern become one
 * candidate. This module never commits; only the existing M5 commit tool can
 * move a candidate into current. Review progress is persisted by pattern, not
 * by revision, so a later revision does not repropose the same pattern. */
export function createConsolidationReview({
  subjectId,
  namespace = 'default',
  memory,
  root,
  now = Date.now,
  minEpisodes = 3,
  minSharedEntities = 2,
  maxEpisodes = 24,
} = {}) {
  if (!idOk(subjectId) || !idOk(namespace) || !path.isAbsolute(root ?? '')
    || !memory || typeof memory.read !== 'function' || typeof memory.propose !== 'function'
    || typeof memory.candidateStatus !== 'function' || typeof memory.forgetCandidate !== 'function') {
    throw Error('CONSOLIDATION_REVIEW_CONFIG');
  }
  if (!Number.isSafeInteger(minEpisodes) || minEpisodes < 2 || minEpisodes > 8) throw Error('CONSOLIDATION_REVIEW_MIN');
  if (!Number.isSafeInteger(minSharedEntities) || minSharedEntities < 1 || minSharedEntities > 8) throw Error('CONSOLIDATION_REVIEW_SHARED');

  fs.mkdirSync(root, {recursive: true});
  const reviewPath = path.join(root, 'consolidation-review.json');
  let reviewed = {};
  try {
    reviewed = JSON.parse(fs.readFileSync(reviewPath, 'utf8'));
    if (!reviewed || typeof reviewed !== 'object' || Array.isArray(reviewed)) reviewed = {};
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const persist = () => {
    const temporary = `${reviewPath}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(reviewed)}\n`, 'utf8');
    fs.renameSync(temporary, reviewPath);
  };

  const observe = ({episodes, expectedRevision} = {}) => {
    if (!Array.isArray(episodes)) return {ok: false, reason: 'CONSOLIDATION_REVIEW_EPISODES'};
    const current = expectedRevision ?? memory.read()?.revision;
    if (!(current === 'empty' || (typeof current === 'string' && /^[a-f0-9]{64}$/u.test(current)))) {
      return {ok: false, reason: 'CONSOLIDATION_REVIEW_REVISION'};
    }
    const rows = episodes.slice(0, maxEpisodes)
      .filter(episode => idOk(episode?.id) && typeof episode?.statement === 'string' && sourceOk(episode.source))
      .map(episode => ({...episode, entities: extractEpisodeEntities(episode.statement, {maxEntities: 8})}));
    const signatures = new Map();
    for (let left = 0; left < rows.length; left += 1) {
      for (let right = left + 1; right < rows.length; right += 1) {
        const shared = rows[left].entities.filter(entity => rows[right].entities.includes(entity));
        if (shared.length < minSharedEntities) continue;
        const signature = [...shared].sort().join('|');
        if (!signatures.has(signature)) signatures.set(signature, new Set());
        signatures.get(signature).add(rows[left].id);
        signatures.get(signature).add(rows[right].id);
      }
    }
    const proposed = [];
    for (const [signature, ids] of signatures) {
      const entities = signature.split('|');
      const members = rows.filter(episode => entities.every(entity => episode.entities.includes(entity)));
      if (members.length < minEpisodes) continue;
      const patternId = sha(JSON.stringify([subjectId, namespace, [...entities].sort()]));
      if (reviewed[patternId]) continue;
      const first = members[0];
      const supportSources = [...new Map(members.map(episode => [JSON.stringify(episode.source), episode.source])).values()];
      const statement = `这 ${members.length} 次经历都围绕：${entities.join('、')}。`;
      const candidate = memory.propose({
        action: 'adopt',
        source: first.source,
        supportSources,
        statement,
        expectedRevision: current,
        supportCount: Math.min(4, members.length),
      });
      if (!candidate?.ok) return {ok: false, reason: candidate?.reason ?? 'CONSOLIDATION_REVIEW_PROPOSE'};
      reviewed[patternId] = {
        candidateId: candidate.id,
        status: candidate.status,
        episodeIds: members.map(episode => episode.id),
        sharedEntities: entities,
        source: first.source,
        supportSources,
        statement,
        supportCount: Math.min(4, members.length),
        at: now(),
      };
      persist();
      proposed.push({patternId, candidateId: candidate.id, status: candidate.status, episodeIds: reviewed[patternId].episodeIds});
    }
    return {ok: true, proposed, reviewedCount: Object.keys(reviewed).length};
  };

  const settle = ({patternId, decision} = {}) => {
    const record = reviewed[patternId];
    if (!record) return {ok: false, reason: 'CONSOLIDATION_REVIEW_UNKNOWN'};
    if (!['proposed', 'approved'].includes(record.status)) return {ok: false, reason: 'CONSOLIDATION_REVIEW_SETTLED'};
    if (!['adopt', 'reject'].includes(decision)) return {ok: false, reason: 'CONSOLIDATION_REVIEW_DECISION'};
    if (decision === 'reject') {
      const result = memory.forgetCandidate(record.candidateId);
      if (!result?.ok) return {ok: false, reason: result?.reason ?? 'CONSOLIDATION_REVIEW_FORGET'};
      record.status = 'rejected';
    } else {
      // Approval is not adoption: only the existing M5 commit can write current.
      record.status = 'approved';
    }
    persist();
    return {ok: true, patternId, candidateId: record.candidateId, status: record.status};
  };

  const confirmCommit = ({patternId} = {}) => {
    const record = reviewed[patternId];
    if (!record) return {ok: false, reason: 'CONSOLIDATION_REVIEW_UNKNOWN'};
    if (record.status === 'adopted') return {ok: true, patternId, candidateId: record.candidateId, status: 'adopted', idempotent: true};
    if (record.status !== 'approved') return {ok: false, reason: 'CONSOLIDATION_REVIEW_NOT_APPROVED'};
    if (memory.candidateStatus(record.candidateId) !== 'committed') {
      return {ok: false, reason: 'CONSOLIDATION_REVIEW_NOT_COMMITTED'};
    }
    record.status = 'adopted';
    persist();
    return {ok: true, patternId, candidateId: record.candidateId, status: 'adopted'};
  };

  /** A cold restart loses in-memory candidates. Re-propose only what the review
   * had already approved, so the operator can still commit it; never resurrect
   * a rejected or already committed record. */
  const restorePending = () => {
    const restored = [], adopted = [], failed = [];
    const sourceMatches = (entrySource, source) => {
      if (!entrySource || !source) return false;
      if (source.kind === 'document') {
        return entrySource.kind === 'document'
          && entrySource.eventId === `document:${source.sourceId}:${source.revision}`;
      }
      return entrySource.sessionId === source.sessionId && entrySource.seq === source.seq;
    };
    for (const [patternId, record] of Object.entries(reviewed)) {
      if (!['proposed', 'approved'].includes(record.status)) continue;
      const status = memory.candidateStatus(record.candidateId);
      if (status === 'committed') {
        record.status = 'adopted';
        adopted.push({patternId, candidateId: record.candidateId});
        continue;
      }
      if (status !== 'unknown') continue;
      // The commit may have succeeded before the process closed, while the review
      // status was still approved. Reconcile against the actual current projection
      // instead of proposing the same statement again.
      const current = memory.read()?.projection?.current;
      const existing = Array.isArray(current)
        ? current.find(entry => entry?.statement === record.statement && sourceMatches(entry.source, record.source))
        : null;
      if (existing) {
        record.status = 'adopted';
        record.entryId = existing.id;
        adopted.push({patternId, entryId: existing.id});
        continue;
      }
      if (!record.source || !record.statement) {
        failed.push({patternId, reason: 'CONSOLIDATION_REVIEW_NO_RESTORE_DATA'});
        continue;
      }
      const view = memory.read();
      const candidate = memory.propose({
        action: 'adopt',
        source: record.source,
        supportSources: record.supportSources,
        statement: record.statement,
        expectedRevision: view?.revision,
        supportCount: record.supportCount,
      });
      if (candidate?.ok) {
        record.candidateId = candidate.id;
        restored.push({patternId, candidateId: candidate.id});
      } else {
        failed.push({patternId, reason: candidate?.reason ?? 'CONSOLIDATION_REVIEW_RESTORE'});
      }
    }
    persist();
    return {ok: failed.length === 0, restored, adopted, failed};
  };

  return Object.freeze({
    subjectId,
    namespace,
    observe,
    settle,
    confirmCommit,
    restorePending,
    snapshot: () => ({schema: 'vi-consolidation-review/1', subjectId, namespace, reviewed: structuredClone(reviewed)}),
    rebuild() {
      try {
        reviewed = JSON.parse(fs.readFileSync(reviewPath, 'utf8'));
      } catch {
        reviewed = {};
      }
      return {reviewedCount: Object.keys(reviewed).length};
    },
  });
}
