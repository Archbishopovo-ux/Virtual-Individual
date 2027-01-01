import {createHash} from 'node:crypto';

const idOk = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const key = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/u.test(value);
const sha = value => createHash('sha256').update(value).digest('hex');

/** Host-verified receipt adapter. The caller's exposedIds are only a claim;
 * verifyAction must return the trusted action ledger's terminal state and the
 * actual exposure set. Stable actionReceiptId, not a rotating receiptId, is
 * the deduplication identity across restarts. */
export function createMemoryUseReceiptAdapter({
  subjectId,
  namespace = 'default',
  store,
  verifyAction,
  maxExposed = 64,
  maxExplicit = 8,
  now = Date.now,
} = {}) {
  if (!key(subjectId) || !key(namespace) || !store || typeof store.applyVerifiedBatch !== 'function'
    || typeof verifyAction !== 'function') {
    throw Error('MEMORY_USE_RECEIPT_CONFIG');
  }

  const verify = receipt => {
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return {ok: false, reason: 'RECEIPT_SHAPE'};
    if (receipt.subjectId !== subjectId) return {ok: false, reason: 'RECEIPT_SUBJECT'};
    if (receipt.namespace !== namespace) return {ok: false, reason: 'RECEIPT_NAMESPACE'};
    if (!idOk(receipt.receiptId) || !idOk(receipt.actionReceiptId)) return {ok: false, reason: 'RECEIPT_IDS'};
    if (!Array.isArray(receipt.exposedIds) || !Array.isArray(receipt.explicitlyUsedIds)) {
      return {ok: false, reason: 'RECEIPT_SHAPE'};
    }
    const claimedExposed = [...new Set(receipt.exposedIds)];
    const claimedUsed = [...new Set(receipt.explicitlyUsedIds)];
    if (claimedExposed.length !== receipt.exposedIds.length || claimedUsed.length !== receipt.explicitlyUsedIds.length) {
      return {ok: false, reason: 'RECEIPT_DUPLICATE_IDS'};
    }
    if (claimedExposed.length === 0 || claimedExposed.length > maxExposed) {
      return {ok: false, reason: 'RECEIPT_LIMIT'};
    }
    if (!claimedExposed.every(idOk) || !claimedUsed.every(idOk)) return {ok: false, reason: 'RECEIPT_ID_SHAPE'};

    let action;
    try {
      action = verifyAction(receipt);
    } catch {
      return {ok: false, reason: 'RECEIPT_ACTION_UNAVAILABLE'};
    }
    if (!action || action.ok !== true) return {ok: false, reason: 'RECEIPT_ACTION_NOT_VERIFIED'};
    if (action.status !== 'completed') return {ok: false, reason: 'RECEIPT_ACTION_NOT_COMPLETED'};
    if (action.actionReceiptId !== receipt.actionReceiptId) return {ok: false, reason: 'RECEIPT_ACTION_ID'};
    if (action.subjectId !== subjectId || action.namespace !== namespace) return {ok: false, reason: 'RECEIPT_ACTION_BINDING'};
    if (action.sessionId !== receipt.sessionId || action.turn !== receipt.turn) return {ok: false, reason: 'RECEIPT_ACTION_CONTEXT'};
    if (action.withdrawn === true || action.revoked === true) return {ok: false, reason: 'RECEIPT_ACTION_WITHDRAWN'};
    const instant = now();
    if (!Number.isFinite(instant)) return {ok: false, reason: 'RECEIPT_CLOCK'};
    if (Number.isFinite(action.expiresAt) && action.expiresAt <= instant) return {ok: false, reason: 'RECEIPT_ACTION_EXPIRED'};

    if (!Array.isArray(action.exposedIds)) return {ok: false, reason: 'RECEIPT_ACTION_EXPOSURE'};
    const exposed = [...new Set(action.exposedIds)];
    if (exposed.length === 0 || exposed.length > maxExposed || !exposed.every(idOk)) {
      return {ok: false, reason: 'RECEIPT_ACTION_EXPOSURE'};
    }
    const trusted = new Set(exposed);
    if (!claimedExposed.every(id => trusted.has(id))) return {ok: false, reason: 'RECEIPT_NOT_EXPOSED'};
    const trustedUsed = action.usedIds ?? action.explicitlyUsedIds;
    if (!Array.isArray(trustedUsed)) return {ok: false, reason: 'RECEIPT_ACTION_USE_SET'};
    const used = [...new Set(trustedUsed)];
    if (used.length > maxExplicit || !used.every(idOk)) return {ok: false, reason: 'RECEIPT_ACTION_USE_SET'};
    if (!used.every(id => trusted.has(id))) return {ok: false, reason: 'RECEIPT_USE_NOT_EXPOSED'};
    return {ok: true, exposed, explicit: used};
  };

  const submit = receipt => {
    const checked = verify(receipt);
    if (!checked.ok) return checked;
    if (checked.explicit.length < 2) return {ok: true, noop: true, reason: 'RECEIPT_NOT_ENOUGH_EXPLICIT'};
    const mutations = [];
    for (let left = 0; left < checked.explicit.length; left += 1) {
      for (let right = left + 1; right < checked.explicit.length; right += 1) {
        mutations.push({kind: 'co-use', a: checked.explicit[left], b: checked.explicit[right]});
      }
    }
    const batch = {
      batchId: `assoc-${sha(receipt.actionReceiptId).slice(0, 32)}`,
      seq: store.readCursor().seq + 1,
      subjectId,
      namespace,
      sourceFrontier: receipt.sourceFrontier ?? null,
      receiptId: receipt.receiptId,
      actionReceiptId: receipt.actionReceiptId,
      mutations,
    };
    return store.applyVerifiedBatch(batch);
  };

  return Object.freeze({subjectId, namespace, verify, submit});
}
