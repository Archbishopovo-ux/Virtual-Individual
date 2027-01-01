/**
 * 可恢复测试基线（项目负责人 2026-11-17 交接包第 4 步）。
 *
 * 只做编排：枚举可写持久域、取一致快照、按 run_id 恢复测试增量。
 * 真实字节由泽的私域快照与各域 adapter 持有；本模块不复制、不删除原始证据。
 *
 * 契约：
 *   - adapter: {name, kind, version?, quiesce?, watermark(), snapshot(),
 *               restore({runId,before,after,allowNaturalWrites}), rebuildIndex?}
 *   - 恢复只允许回退本次 run_id 的增量；真实自然新增默认触发 NATURAL_WRITE_CONFLICT。
 *   - 任何 adapter 缺失或恢复失败即停，不继续后续域。
 */
import {createHash} from 'node:crypto';
export const SNAPSHOT_MANIFEST_SCHEMA = 'vi-memory-snapshot-manifest/1';
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const DOMAIN_KINDS = Object.freeze([
  'code-config', 'identity-binding', 'session-history', 'attachments', 'subject-state',
  'world', 'memory-ledger', 'index', 'cache', 'pending-queue',
]);

const nonempty = v => typeof v === 'string' && v.length > 0;
const reason = code => Object.freeze({ok: false, reason: code});

function assertAdapter(adapter) {
  if (!adapter || !nonempty(adapter.name) || !nonempty(adapter.kind)) throw Error('RESTORE_ADAPTER_INVALID');
  if (!DOMAIN_KINDS.includes(adapter.kind)) throw Error('RESTORE_ADAPTER_KIND');
  if (typeof adapter.watermark !== 'function' || typeof adapter.snapshot !== 'function' || typeof adapter.restore !== 'function') {
    throw Error('RESTORE_ADAPTER_INVALID');
  }
}

/**
 * @param {{runId:string, subjectId:string, adapters:Array<object>, now?:()=>string}} options
 */
export function createSnapshotOrchestrator({runId, subjectId, adapters, now = () => new Date().toISOString(),
  requireSafeRestore = false, onRestoreEvent = null, trustedManifestSha256 = null} = {}) {
  if (!nonempty(runId) || !nonempty(subjectId) || !Array.isArray(adapters) || adapters.length === 0) {
    throw Error('RESTORE_CONFIG');
  }
  for (const adapter of adapters) assertAdapter(adapter);
  const byName = new Map();
  let manifestSha256 = trustedManifestSha256;
  for (const adapter of adapters) {
    if (byName.has(adapter.name)) throw Error('RESTORE_ADAPTER_DUPLICATE');
    byName.set(adapter.name, adapter);
  }
  if (requireSafeRestore && DOMAIN_KINDS.some(kind => !adapters.some(a => a.kind === kind))) {
    throw Error('RESTORE_DOMAIN_COVERAGE');
  }
  // Production callers must supply a real stopped-writer barrier and a durable
  // journal. Legacy adapters remain useful for bounded synthetic contracts only.
  if (requireSafeRestore && (adapters.some(a => typeof a.quiesce !== 'function'
      || typeof a.prepareRestore !== 'function') || typeof onRestoreEvent !== 'function')) {
    throw Error('RESTORE_SAFE_ADAPTER_REQUIRED');
  }

  async function capture({code = null, identityBinding = null} = {}) {
    const domains = [];
    if (requireSafeRestore && (!code || !identityBinding)) throw Error('RESTORE_BINDING_REQUIRED');
    if (requireSafeRestore) for (const adapter of adapters) {
      if ((await adapter.quiesce())?.ok !== true) throw Error('ADAPTER_QUIESCE_FAILED');
    }
    for (const adapter of adapters) {
      const before = await adapter.watermark();
      const snapshot = await adapter.snapshot();
      if (requireSafeRestore && JSON.stringify(before) !== JSON.stringify(await adapter.watermark())) {
        throw Error('SNAPSHOT_WRITER_NOT_QUIET');
      }
      domains.push({
        name: adapter.name,
        kind: adapter.kind,
        version: nonempty(adapter.version) ? adapter.version : null,
        before,
        snapshot,
      });
    }
    if (requireSafeRestore) for (const domain of domains) {
      if (JSON.stringify(domain.before) !== JSON.stringify(await byName.get(domain.name).watermark())) {
        throw Error('SNAPSHOT_WRITER_NOT_QUIET');
      }
    }
    const manifest = {
      schema: SNAPSHOT_MANIFEST_SCHEMA,
      runId,
      subjectId,
      capturedAt: now(),
      code,
      identityBinding,
      domains,
    };
    manifestSha256 = fingerprint(manifest);
    return manifest;
  }

  async function restore(manifest, {runId: confirmRunId, allowNaturalWrites = false} = {}) {
    if (manifest?.schema !== SNAPSHOT_MANIFEST_SCHEMA) return reason('MANIFEST_SCHEMA');
    if (manifest.runId !== runId) return reason('MANIFEST_RUN_ID');
    if (confirmRunId !== runId) return reason('RUN_ID_CONFIRMATION');
    if (manifest.subjectId !== subjectId) return reason('MANIFEST_SUBJECT');
    if (!Array.isArray(manifest.domains)) return reason('MANIFEST_DOMAINS');
    const names = new Set();
    // Validate the entire manifest before any adapter can change a byte.
    for (const domain of manifest.domains) {
      const adapter = byName.get(domain?.name);
      if (!adapter) return reason('ADAPTER_MISSING');
      if (names.has(domain.name)) return reason('MANIFEST_DUPLICATE_DOMAIN');
      names.add(domain.name);
      if (domain.kind !== adapter.kind || domain.version !== (adapter.version ?? null)) return reason('MANIFEST_DOMAIN_VERSION');
    }
    if (names.size !== byName.size) return reason('MANIFEST_DOMAIN_COVERAGE');
    if (requireSafeRestore && (!manifest.code || !manifest.identityBinding)) return reason('MANIFEST_BINDING');
    if (requireSafeRestore && (!manifestSha256 || fingerprint(manifest) !== manifestSha256)) return reason('MANIFEST_INTEGRITY');

    // 先让所有 owned writer / 后台任务退出在途，再取恢复前水位。
    for (const adapter of adapters) {
      if (typeof adapter.quiesce === 'function') {
        const quiet = await adapter.quiesce();
        if (quiet?.ok === false || (requireSafeRestore && quiet?.ok !== true)) return reason(quiet?.reason ?? 'ADAPTER_QUIESCE_FAILED');
      }
    }

    if (requireSafeRestore) {
      const plans = [], applied = [];
      try {
        // Every domain must prove ownership/conflict freedom before the first
        // commit. Plans keep private preimages for compensating a later failure.
        for (const domain of manifest.domains) {
          const adapter = byName.get(domain.name), after = await adapter.watermark();
          const plan = await adapter.prepareRestore({runId, domain, before: domain.before, after,
            allowNaturalWrites, code: manifest.code, identityBinding: manifest.identityBinding});
          if (plan?.ok !== true) return {ok:false,reason:plan?.reason ?? 'RESTORE_PREFLIGHT_FAILED',domain:domain.name};
          if (typeof plan.commit !== 'function' || typeof plan.rollback !== 'function'
              || typeof plan.verify !== 'function' || typeof adapter.rebuildIndex === 'function') return reason('RESTORE_PLAN_INVALID');
          plans.push({adapter, plan});
        }
        await onRestoreEvent({runId, phase:'prepared', domains:plans.map(p=>p.adapter.name),
          recovery:plans.map(p=>p.plan.recovery ?? {name:p.adapter.name})});
        for (const item of plans) {
          // Include the current item: a failed commit may have partially applied.
          applied.push(item);
          const result = await item.plan.commit();
          if (result?.ok !== true) throw Error(result?.reason ?? 'RESTORE_COMMIT_FAILED');
          await onRestoreEvent({runId, phase:'applied', domain:item.adapter.name});
        }
        // Index/cache rebuilding belongs inside its prepared domain transaction,
        // including preimages and compensation, never an untracked final write.
        for (const {plan} of plans) if ((await plan.verify())?.ok !== true) throw Error('RESTORE_VERIFY_FAILED');
        await onRestoreEvent({runId, phase:'complete'});
        return {ok:true, runId, restoredAt:now(), domains:plans.map(({adapter})=>({domain:adapter.name,status:'restored'}))};
      } catch (error) {
        let rolledBack = true;
        for (const {plan} of applied.toReversed()) {
          try { if ((await plan.rollback())?.ok !== true) rolledBack = false; }
          catch { rolledBack = false; }
        }
        try { await onRestoreEvent({runId,phase:'failed',rolledBack}); } catch { rolledBack = false; }
        return {ok:false,reason:'RESTORE_TRANSACTION_FAILED',rolledBack,
          detail:String(error?.message ?? error).slice(0,160)};
      }
    }

    const results = [];
    for (const domain of manifest.domains) {
      const adapter = byName.get(domain.name);
      if (!adapter) return reason('ADAPTER_MISSING');
      const after = await adapter.watermark();
      let result;
      try {
        result = await adapter.restore({
          runId, domain, before: domain.before, after, allowNaturalWrites,
        });
      } catch (error) {
        return {ok: false, reason: 'RESTORE_FAILED', domain: domain.name, detail: String(error?.message ?? error).slice(0, 160)};
      }
      if (result?.ok !== true) {
        return {ok: false, reason: result?.reason ?? 'RESTORE_REFUSED', domain: domain.name, detail: result?.detail ?? null};
      }
      if (typeof adapter.rebuildIndex === 'function') {
        const rebuilt = await adapter.rebuildIndex({runId});
        if (rebuilt?.ok !== true) return {ok: false, reason: 'INDEX_REBUILD_FAILED', domain: domain.name};
      }
      results.push({domain: domain.name, status: 'restored', before: domain.before, after, detail: result.detail ?? null});
    }
    return {ok: true, runId, restoredAt: now(), domains: results};
  }

  return {capture, restore};
}
