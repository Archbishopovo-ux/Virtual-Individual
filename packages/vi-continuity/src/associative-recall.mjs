const idOk = value => typeof value === 'string' && value.length > 0;

/** Fish direct recall plus one-hop association. Direct results keep the
 * majority of the budget; association only adds a small number of verified
 * neighbors and never mutates weights. Any graph failure falls back to Fish. */
export function createAssociativeRecall({
  fishSelector,
  store,
  resolveSource,
  maxSeeds = 16,
  maxNeighbors = 8,
  maxResults = 10,
  maxAssociative = 2,
  beta = 0.1,
} = {}) {
  if (!fishSelector || typeof fishSelector.select !== 'function') throw Error('ASSOCIATIVE_RECALL_FISH');
  if (!store || typeof store.getNeighbors !== 'function') throw Error('ASSOCIATIVE_RECALL_STORE');
  if (typeof resolveSource !== 'function') throw Error('ASSOCIATIVE_RECALL_RESOLVE');
  if (!Number.isSafeInteger(maxSeeds) || maxSeeds < 1 || maxSeeds > 32) throw Error('ASSOCIATIVE_RECALL_SEEDS');
  if (!Number.isSafeInteger(maxNeighbors) || maxNeighbors < 1 || maxNeighbors > 16) throw Error('ASSOCIATIVE_RECALL_NEIGHBORS');
  if (!Number.isSafeInteger(maxResults) || maxResults < 4 || maxResults > 20) throw Error('ASSOCIATIVE_RECALL_RESULTS');
  if (!Number.isSafeInteger(maxAssociative) || maxAssociative < 0 || maxAssociative > 4) throw Error('ASSOCIATIVE_RECALL_ASSOC');
  if (!Number.isFinite(beta) || beta < 0 || beta > 1) throw Error('ASSOCIATIVE_RECALL_BETA');

  const recall = ({view, query, sessionId} = {}) => {
    const direct = fishSelector.select({view, query, sessionId});
    if (!direct || direct.status !== 'ready') {
      return {status: direct?.status ?? 'fish-unavailable', reason: direct?.reason ?? 'FISH_UNAVAILABLE',
        revision: direct?.revision ?? null, records: [], directCount: 0, associativeCount: 0, degraded: true};
    }
    const records = Array.isArray(direct.records) ? direct.records : [];
    const scores = Array.isArray(direct.scores) ? direct.scores : [];
    const seeds = scores
      .filter(row => idOk(row?.id) && Number.isFinite(row.evidence) && row.evidence > 0)
      .sort((left, right) => right.evidence - left.evidence || left.id.localeCompare(right.id))
      .slice(0, maxSeeds)
      .map(row => row.id);
    if (seeds.length === 0 || maxAssociative === 0) {
      return {status: 'ready', revision: direct.revision ?? null, records, directCount: records.length,
        associativeCount: 0, degraded: false, associationRevision: store.readCursor?.().seq ?? 0};
    }

    let neighbors;
    try {
      neighbors = store.getNeighbors(seeds, {max: maxNeighbors});
    } catch {
      return {status: 'ready', revision: direct.revision ?? null, records, directCount: records.length,
        associativeCount: 0, degraded: true, associationUnavailable: true};
    }
    if (!Array.isArray(neighbors) || neighbors.length === 0) {
      return {status: 'ready', revision: direct.revision ?? null, records, directCount: records.length,
        associativeCount: 0, degraded: false, associationRevision: store.readCursor?.().seq ?? 0};
    }

    const directIds = new Set(records.map(row => row?.id).filter(idOk));
    const selectedIds = new Set(directIds);
    const associative = [];
    for (const neighbor of neighbors) {
      if (!idOk(neighbor?.id) || selectedIds.has(neighbor.id)) continue;
      let resolved;
      try {
        resolved = resolveSource({sourceId: neighbor.id});
      } catch {
        resolved = null;
      }
      if (!resolved || resolved.ok === false || !idOk(resolved.id ?? neighbor.id)) continue;
      if (selectedIds.has(resolved.id ?? neighbor.id)) continue;
      selectedIds.add(resolved.id ?? neighbor.id);
      associative.push({
        id: resolved.id ?? neighbor.id,
        statement: resolved.statement,
        source: resolved.source,
        associative: true,
        associationStrength: Number.isFinite(neighbor.strength) ? neighbor.strength : 0,
      });
      if (associative.length >= maxAssociative) break;
    }

    if (associative.length === 0) {
      return {status: 'ready', revision: direct.revision ?? null, records, directCount: records.length,
        associativeCount: 0, degraded: false, associationRevision: store.readCursor?.().seq ?? 0};
    }

    const directBudget = Math.max(3, maxResults - associative.length);
    const keptDirect = records.slice(0, directBudget);
    const merged = [...keptDirect];
    const insertAt = Math.min(3, merged.length);
    merged.splice(insertAt, 0, ...associative);
    return {
      status: 'ready',
      revision: direct.revision ?? null,
      records: merged.slice(0, maxResults),
      directCount: keptDirect.length,
      associativeCount: Math.min(associative.length, Math.max(0, merged.length - keptDirect.length)),
      degraded: false,
      associationRevision: store.readCursor?.().seq ?? 0,
      beta,
    };
  };

  return Object.freeze({recall});
}
