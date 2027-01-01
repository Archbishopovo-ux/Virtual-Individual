/**
 * VI M6 · Continuity Reentry —— L3 注入器（一次性、可撤回、有界）
 *
 * 机制：官方 `ctx.systemPrompt.section({name, order, text})`（`dsh-system-prompt/lib/index.js:240`），
 * 备选通道 `ctx.systemPrompt.context({…})`（`:266`）。二者都返回**精确的 Cordis effect disposer**。
 *
 * 三重一次性保险（§3.4 第 2/3 条 + 幂等账本）：
 *  ① `register()` 在**同一活跃期**只允许一次（active 期间再次 register ⇒ `SECTION_REGISTER_FAILED`）；
 *     `dispose()` 之后再 `register()` ⇒ 开启**新的一枚 capsule**（配额随之重置，见 BUG-01 修复）。
 *  ② `text()` **每枚 capsule 的装配次数上限**（默认 `maxAssemble=1`）：同一枚的第 2 次起返回 `''`。
 *     **裁决（R2，MED）**：这是**有意设计**，不是 bug —— 保证一枚 capsule 在模型可见面上**至多出现一次**
 *     （宿主可能在单轮内多次装配系统提示，或 section 在送达确认前持续存活若干轮；若每次求值都返回文本，
 *     就会出现重复注入）。其代价是「首次求值必须落入正式请求」；R2 隔离实跑已证首次求值确实落进
 *     下一轮请求的 `messages[0]`（`postInjectRequests[0].capsuleMarkerInSystem=true`）。若首次求值未落入
 *     正式请求，则该 capsule 走正常生命周期：`maxTurnsToConfirm` 轮内未确认送达 ⇒ `delivered_unconfirmed`
 *     （**有记账、非静默**），不会被误报为 `delivered`。要改变该权衡须走设计变更，不在本层。
 *  ③ `dispose()` 主动撤走。
 *
 * `order` 守卫：构造时用 `assertSectionOrder()` 校验，把 F3 补证实测的禁止值固化成代码闸
 * （`≤200` 会与 `dsh-infinite-gen-4` 同桶混层、`≥10200` 进人格层、`9900`/`10000` 是官方保留位）。
 *
 * 本层**不抛异常给宿主**：`text()` 内部 try/catch，异常 ⇒ 返回 `''` 并记账；注册异常 ⇒
 * `{ok:false, reason: SECTION_REGISTER_FAILED}`。
 */

import { REENTRY_REASON, assertSectionOrder } from '../contract.mjs';

const isFn = (v) => typeof v === 'function';

/**
 * @param {{
 *   ctx?: object, name: string, order: number, channel?: 'section'|'context',
 *   maxAssemble?: number, budgetChars?: number,
 *   onAssembled?: (info: {calls: number, chars: number}) => void,
 *   onTextError?: (info: {reason: string, detail?: string}) => void,
 * }} options
 */
export function createSectionInjector({
  ctx,
  name,
  order,
  channel = 'section',
  maxAssemble = 1,
  budgetChars = 1600,
  onAssembled = null,
  onTextError = null,
} = {}) {
  const orderCheck = assertSectionOrder(order);
  const state = {
    active: false,
    disposer: null,
    /** 当前**这一次注册（= 这一枚 capsule）**的装配次数；register() 成功时重置为 0。 */
    assembleCalls: 0,
    /** 已完成的注册次数（审计用；一次成功 register 记一次，不受 dispose 影响）。 */
    registrations: 0,
    lastChars: 0,
    lastError: null,
    registeredAt: null,
  };

  const reportError = (reason, detail) => {
    state.lastError = { reason, detail };
    if (isFn(onTextError)) {
      try { onTextError({ reason, detail }); } catch { /* 回调异常不外溢 */ }
    }
  };

  return {
    /**
     * 注册一次性 section。
     * @param {(context: any) => string} textFn 必须返回**已渲染完成**的有界文本
     * @returns {{ok: true, name: string, order: number, channel: string} | {ok: false, reason: string, detail?: string}}
     */
    register(textFn) {
      if (!isFn(textFn)) {
        return { ok: false, reason: REENTRY_REASON.SECTION_REGISTER_FAILED, detail: 'text provider must be a function' };
      }
      if (state.active) {
        return { ok: false, reason: REENTRY_REASON.SECTION_REGISTER_FAILED, detail: 'injector is already active (one-shot)' };
      }
      if (!orderCheck.ok) {
        return { ok: false, reason: orderCheck.reason, detail: orderCheck.detail };
      }
      const sp = ctx?.systemPrompt ?? null;
      const method = sp && isFn(sp[channel]) ? sp[channel].bind(sp) : null;
      if (!method) {
        return { ok: false, reason: REENTRY_REASON.SECTION_REGISTER_FAILED, detail: `ctx.systemPrompt.${channel}() is unavailable` };
      }

      const text = (context) => {
        if (state.assembleCalls >= maxAssemble) return '';
        state.assembleCalls += 1;
        try {
          const out = textFn(context);
          if (typeof out !== 'string') {
            reportError(REENTRY_REASON.TEXT_EVAL_FAILED, `text provider returned ${typeof out}`);
            return '';
          }
          if (out.length === 0) {
            reportError(REENTRY_REASON.TEXT_EMPTY, 'text provider returned an empty string');
            return '';
          }
          if (out.length > budgetChars) {
            reportError(REENTRY_REASON.TEXT_OVER_BUDGET, `${out.length} > ${budgetChars}`);
            return '';
          }
          state.lastChars = out.length;
          if (isFn(onAssembled)) {
            try { onAssembled({ calls: state.assembleCalls, chars: out.length }); } catch { /* 回调异常不外溢 */ }
          }
          return out;
        } catch (e) {
          reportError(REENTRY_REASON.TEXT_EVAL_FAILED, String(e?.message ?? e).slice(0, 200));
          return '';   // 绝不把异常抛回宿主的装配路径
        }
      };

      let disposer;
      try {
        disposer = method({ name, order, text });
      } catch (e) {
        reportError(REENTRY_REASON.SECTION_REGISTER_FAILED, String(e?.message ?? e).slice(0, 200));
        return { ok: false, reason: REENTRY_REASON.SECTION_REGISTER_FAILED, detail: String(e?.message ?? e).slice(0, 200) };
      }
      if (!isFn(disposer)) {
        reportError(REENTRY_REASON.SECTION_REGISTER_FAILED, 'systemPrompt.section() did not return a disposer');
        return { ok: false, reason: REENTRY_REASON.SECTION_REGISTER_FAILED, detail: 'no disposer returned' };
      }
      state.disposer = disposer;
      state.active = true;
      state.registeredAt = new Date().toISOString();
      // ⚠️ BUG-01 根因修复：`assembleCalls` 的语义是「**每枚 capsule** 的装配次数上限」
      //    （设计 §3.4 机制②），不是「每进程一次」。装配器（L0 reentry-plugin）在全进程内
      //    只创建一个 injector，若不在此处重置，则第 2 枚及以后 capsule 的 `text()` 会恒返回空串
      //    ⇒ 注入标记永不进可见面 ⇒ 静默不交付（长生命周期 DSH 里 M6 至多恢复一次）。
      //    每次成功的 register 都开启一枚**新 capsule 的配额**：归零本枚的计数与残留错误。
      state.assembleCalls = 0;
      state.lastChars = 0;
      state.lastError = null;
      state.registrations += 1;
      return { ok: true, name, order, channel };
    },

    /** 撤走（幂等）。 */
    dispose() {
      if (!state.active) return { ok: true, alreadyInactive: true };
      try {
        state.disposer();
      } catch (e) {
        reportError(REENTRY_REASON.SECTION_REGISTER_FAILED, `disposer threw: ${String(e?.message ?? e).slice(0, 120)}`);
      }
      state.active = false;
      state.disposer = null;
      return { ok: true, alreadyInactive: false };
    },

    isActive() {
      return state.active;
    },

    /** 只读状态（审计用，不含宿主对象）。 */
    status() {
      return {
        name,
        order,
        channel,
        maxAssemble,
        budgetChars,
        active: state.active,
        /** 当前这一枚 capsule 已产出的装配次数（≤ maxAssemble）。 */
        assembleCalls: state.assembleCalls,
        /** 本 injector 生命周期内成功注册过的 capsule 枚数（跨 dispose）。 */
        registrations: state.registrations,
        lastChars: state.lastChars,
        lastError: state.lastError,
        registeredAt: state.registeredAt,
        orderCheck,
      };
    },
  };
}
