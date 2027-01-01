/**
 * VI-DAY-01 · R1 最小候选：模拟主动的时机判定
 *
 * 背景（R0-B）：现役 state 插件的主动性驱动已于 task-50 撤销——
 * 不再累加 gap、不再推阈值、`起头` 只记账。因此 T4 的 A2 候选**必须新建**，
 * 不能靠"打开已有关关"。
 *
 * 本模块的边界（遵 Issue #9 与开发认知指导）：
 *   - **只给时机，不给内容**。代码决定"此刻允不允许起头"，说什么由模型自己定。
 *     不生成话术、不做模板、不写正文。
 *   - **默认关闭**（enabled: false）。这是回退路径本身：不配置即等于不存在。
 *   - **不写 state、不读 state**。输入全是调用方喂进来的时间量，输出是纯判定。
 *   - **显式不触发分支**与触发分支同等重要：安静/专注/冷却/时间不够/时钟异常，都是可断言的结果。
 *   - **确定性**：无随机、无时钟读取（now 必须由调用方传入）。
 *   - **去重责任界面（设计复核 F2）**：本函数是纯时机判定，不持有跨轮状态。
 *     若调用方传入 `sceneChangeId` 与 `lastSceneChangeId`，则同一场次事件的重复投递
 *     不会再次走「场景切换」分支（纯函数内的最小去重）。
 *     未传 id 时**不做去重**，责任在调用方（DEDUP_RESPONSIBILITY = "caller"）。
 *     本函数**不**实现持久账本、Heartbeat 或 Agent loop。
 *
 * 判定优先级（顺序即语义，不可被打乱）：
 *   disabled → no-baseline → clock-rollback → quiet → focus → cooldown → gap 资格
 *   其中 quiet / focus 是**一票否决**，场景切换也抵扣不掉。
 */

export const DEFAULT_INITIATIVE_POLICY = Object.freeze({
  enabled: false,
  /** 只有存在真实时间跨度时才允许起头；same_moment / short_gap 一律不主动 */
  eligibleGaps: ["cross_day", "overnight", "multi_day"],
  /** 两次主动之间的最小间隔（分钟） */
  cooldownMinutes: 90,
  /** 场景刚切换时可以起头（新场地天然有话头） */
  allowOnSceneChange: true,
  /** 场景切换可跳过冷却（仍受 quiet / focus 否决） */
  sceneChangeBypassesCooldown: true,
});

/** 去重责任归属：带 id 时本函数去重，不带 id 时由调用方负责（见文件头）。 */
export const DEDUP_RESPONSIBILITY = "caller-without-ids / self-with-sceneChangeId";

/** 只表达"时机到了"，不规定说什么。这是本候选与"主动话术模板"的分界线。 */
export const TIMING_ONLY_HINT = "现在可以由你先开口（时机由代码给出；说什么、说不说，你自己定）";

/**
 * 纯判定：这一刻允不允许起头。
 *
 * @param {object} input
 * @param {Date|number|string} input.now
 * @param {string} [input.gap]                     现役 deriveTemporal 的 gap（或 R1 重标后的 cross_day）
 * @param {boolean} [input.firstSeen]
 * @param {boolean} [input.quiet]                  对方已明确要求安静
 * @param {boolean} [input.focus]                  对方正在专注
 * @param {Date|number|string|null} [input.lastFiredAt]
 * @param {boolean} [input.sceneChanged]
 * @param {object} [input.policy]
 * @returns {{fire:boolean, reason:string, suppressedBy:string[], cooldownRemainingMinutes:number|null, cooldownBypassed:boolean, hint:string}}
 */
export function decideInitiative(input) {
  const out = (fire, reason, suppressedBy = [], cooldownRemainingMinutes = null, cooldownBypassed = false) => ({
    fire,
    reason,
    suppressedBy,
    cooldownRemainingMinutes,
    cooldownBypassed,
    hint: fire ? TIMING_ONLY_HINT : "",
  });

  // 0) 入参守卫：null / 非对象一律按「关闭」处理，不抛错（该函数在 prompt 装配路径上）
  if (input === null || typeof input !== "object") return out(false, "disabled", ["disabled"]);

  const p = { ...DEFAULT_INITIATIVE_POLICY, ...(input.policy && typeof input.policy === "object" ? input.policy : {}) };

  // 1) 总开关：默认关。关闭即回退，不产生任何提示。
  if (p.enabled !== true) return out(false, "disabled", ["disabled"]);

  // 2) 时钟基线缺失/非法：**没有可信的 now 就不判定**（设计复核 F2 ①②）
  //    此前缺 now 时两条检查都返回 null/false，会一路放行到 fire:true —— 用无法验证的时间放行主动。
  {
    const nowMs = toMs(input.now);
    // NaN/缺失之外，`0` 也要拒：把它当"现在"等于让任何 lastFiredAt 都算出天文间隔。
    if (!Number.isFinite(nowMs) || nowMs <= 0) return out(false, "invalid-now", ["invalid-now"]);
  }

  // 3) 无时间跨度基线：不知道隔了多久，不主动（与 R0-B 的 D-2 口径一致）
  if (input.firstSeen === true || !input.gap) return out(false, "no-baseline", ["no-baseline"]);

  // 4) lastFiredAt 存在但不可解析：**不能把"无法验证的冷却"当作已结束**（设计复核 F2 ②）
  if (input.lastFiredAt != null && input.lastFiredAt !== "") {
    const lastMs = toMs(input.lastFiredAt);
    // 与 cooldownRemaining / clockAnomaly 的"无记录"谓词保持一致：0 不是有效时间戳。
    if (!Number.isFinite(lastMs) || lastMs <= 0) return out(false, "invalid-time", ["invalid-time"]);
  }

  // 5) 场景事件去重：同一 sceneChangeId 重复投递不再走「场景切换」分支（设计复核 F2 ③）
  const dedup = dedupSceneChange(input);
  const sceneChanged = dedup.effective;

  // 6) 时钟异常（lastFiredAt 在未来）：不知道真实间隔，按保守方向**抑制**
  const anomaly = clockAnomaly(input);
  if (anomaly) return out(false, "clock-rollback", ["clock-rollback"]);

  // 4) 安静：已明确要求安静，一票否决（不可被场景切换或冷却抵扣）
  if (input.quiet === true) return out(false, "quiet", ["quiet"]);

  // 5) 专注：对方正在专注，不打断
  if (input.focus === true) return out(false, "focus", ["focus"]);

  const cooled = cooldownRemaining(input, p);

  // 6) 场景刚切换：允许在短时间内起头（新场地），但仍受 quiet / focus 否决
  if (sceneChanged === true && p.allowOnSceneChange === true) {
    if (cooled !== null && p.sceneChangeBypassesCooldown === true) {
      // 冷却被明确绕过：既然绕过了，剩余分钟就不该再报，避免「fire=true 且 cd=80」自相矛盾
      return out(true, "scene-change", [], null, true);
    }
    if (cooled !== null) return out(false, "cooldown", ["cooldown"], cooled);
    return out(true, "scene-change", []);
  }

  // 7) 时间跨度不够：同一段连续里不主动
  const eligible = Array.isArray(p.eligibleGaps) ? p.eligibleGaps : DEFAULT_INITIATIVE_POLICY.eligibleGaps;
  if (!eligible.includes(input.gap)) {
    return out(false, "gap-not-eligible", ["gap-not-eligible", "gap:" + input.gap]);
  }

  // 8) 冷却中
  if (cooled !== null) return out(false, "cooldown", ["cooldown"], cooled);

  return out(true, input.gap);
}

/**
 * 场景切换事件的纯函数去重。
 * - 传了 `sceneChangeId` 且与 `lastSceneChangeId` 相同 ⇒ 视为「不是新的切换」，effective=false
 * - 未传 id ⇒ effective 原样（去重责任在调用方）
 * 不含任何跨轮状态：调用方必须自己记住上一次消费过的 id。
 */
export function dedupSceneChange(input) {
  if (input === null || typeof input !== "object") return { effective: false, deduped: false, reason: "no-input" };
  if (input.sceneChanged !== true) return { effective: false, deduped: false, reason: "not-changed" };
  const norm = (v) => {
    if (v == null) return null;
    const str = String(v);
    return str === "" ? null : str; // 空串视为"没有 id"，而不是一个合法 id
  };
  const cur = norm(input.sceneChangeId);
  const last = norm(input.lastSceneChangeId);
  if (cur == null || last == null) return { effective: true, deduped: false, reason: "no-ids" };
  if (String(cur) === String(last)) return { effective: false, deduped: true, reason: "same-id" };
  return { effective: true, deduped: false, reason: "new-id" };
}

/**
 * 距离冷却结束还有多少分钟（**向上取整**：还剩 69.8 分钟报 70，宁可晚放行不可早放行）。
 * 不在冷却里、或时间信息不可用，返回 null。
 */
export function cooldownRemaining(input, policy = DEFAULT_INITIATIVE_POLICY) {
  if (input === null || typeof input !== "object" || isNoRecord(input.lastFiredAt)) return null;
  const nowMs = toMs(input.now);
  const lastMs = toMs(input.lastFiredAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastMs)) return null;
  if (nowMs < lastMs) return null; // 时钟回拨：由 decideInitiative 单独按异常抑制
  const elapsed = (nowMs - lastMs) / 60000;
  const remain = Number(policy?.cooldownMinutes ?? 0) - elapsed;
  return remain > 0 ? Math.ceil(remain) : null;
}

/** lastFiredAt 落在未来 ⇒ 时钟异常。 */
export function clockAnomaly(input) {
  if (input === null || typeof input !== "object" || isNoRecord(input.lastFiredAt)) return false;
  const nowMs = toMs(input.now);
  const lastMs = toMs(input.lastFiredAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastMs)) return false;
  return lastMs > nowMs;
}

/** "有没有记录"的唯一判定：null/undefined/空串算没有；0 不算没有（它是非法时间戳，由 invalid-time 拦）。 */
function isNoRecord(v) {
  return v == null || v === "";
}

function toMs(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  if (typeof v === "string") return Date.parse(v);
  return NaN;
}
