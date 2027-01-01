/**
 * VI-DAY-01 · R1 最小候选：跨自然日的表达投影
 *
 * 缺口 D-1（见 docs/audits/VI-DAY01-R0BC-RECORD-20261020.md）：
 *   现役 `classifyGap()` 只按流逝小时数分档，不看自然日边界。
 *   于是 23:50 → 次日 09:10（9.33h）被判 `same_day`，注入文案是「同一自然日，正常继续」。
 *
 * 本模块的选择：**Adopt，不 Rekreate**。
 *   日界信号 `dayRolled` 已经由现役 `normalizeDaily()` 算出，只是在 index.mjs 里
 *   被 `.state` 丢弃。这里只把它送到表达层，做一次「档位重标」。
 *
 * 明确不做（避免一次改动动两个面）：
 *   - 不改 `classifyGap` 口径 ⇒ `policy.temporal.decay` 适用档位**不变**，
 *     体能/激素类衰减与本候选无关（`test/day01/r1.mjs` 用诱饵 decay 锁死这条）。
 *   - 不写 state、不加字段、不改 schema、不加事件。
 *   - 未跨日时，输出必须与原口径**逐字节一致**（差分保证）。
 *
 * 2026-10-20 第二轮裁决（主理人明示确认）新增第三种状态：
 *   `dayRolled === true` 但日期基线缺失（`dayFrom` 为 null / 空串 / 非字符串）时，
 *   既不说「已跨自然日」，也不说「同一自然日」——两个方向都是在编，改标 `day_unknown`。
 *   该降级**只作用于三档**（`RELABELABLE_GAPS`）：`overnight` / `multi_day` 的
 *   「跨夜 / 多日断档」由小时数本身支撑，日期基线缺失不会使它变成不确定。
 */

/** 跨日专用文案（note）：告诉模型「这是新的一天」。 */
export const CROSS_DAY_NOTE =
  "已跨自然日：这是新的一天。昨天的事可以提，但不要当作今天已经发生";

/** 跨日专用规则（rule）：与现役 `gapRule` 同位置、同作用。 */
export const CROSS_DAY_RULE =
  "别把昨天的场景、地点、情绪当作现在还挂着；要接就按今天重新开场";

/**
 * 日期基线缺失专用文案（note）—— 主理人 2026-10-20 第二轮裁决定稿措辞，勿改意思。
 *
 * 为什么要有第三种文案：`dayRolled === true` 但 `normalizeDaily().from === null`
 * 只说明「今天与记录里的日期不同」，而记录里**根本没有日期**。
 * 此时说「已跨自然日」和说「同一自然日」都是编造，只是编的方向不同。
 * 所以这一档两个都不说：既不断言换日，也不断言没换。
 */
export const CROSS_DAY_UNKNOWN_NOTE = "日期基线缺失，不确定是否换日";

/** 日期基线缺失专用规则（rule）：与 `CROSS_DAY_RULE` 同位置、同作用，但不预设方向。 */
export const CROSS_DAY_UNKNOWN_RULE =
  "不确定是不是新的一天：不要断言今天是昨天，也不要硬接昨天的场景；需要时用一句话确认";

/** 允许被跨日重标的档位：这三档的默认文案会明确说「同一自然日 / 正常继续」。 */
export const RELABELABLE_GAPS = Object.freeze(["same_moment", "short_gap", "same_day"]);

/**
 * 日期基线的三态（`dayBaseline` 输出值）。
 * - `known`：拿到了一个非空字符串日期（`normalizeDaily().from` 是有效值）
 * - `missing`：明确给了值但不可用（`null` / `""` / 非字符串）—— **是「不知道」，不是「没换日」**
 * - `unspecified`：调用方完全没传 `dayFrom`（兼容垫片，仅对内联调用方生效）
 */
export const DAY_BASELINE = Object.freeze({ KNOWN: "known", MISSING: "missing", UNSPECIFIED: "unspecified" });

const KNOWN_GAPS = Object.freeze(["same_moment", "short_gap", "same_day", "overnight", "multi_day", "first_seen", "cross_day", "day_unknown"]);

const BUILTIN_NOTE = Object.freeze({
  same_moment: "刚刚还在说话",
  short_gap: "同一段连续里隔了几小时",
  same_day: "同一自然日",
  overnight: "跨夜",
  multi_day: "多日断档",
  cross_day: CROSS_DAY_NOTE,
  day_unknown: CROSS_DAY_UNKNOWN_NOTE,
});

const BUILTIN_RULE = Object.freeze({
  same_moment: "顺序连续，直接接上，不当重逢",
  short_gap: "可以自然承认中间过了一段时间",
  same_day: "同一自然日，正常继续",
  overnight: "快状态已按夜衰减，慢关系不变；别假设昨晚的状态还挂着",
  multi_day: "不假设旧场景/旧情绪还成立；长期关系和承诺照旧；未完成的意图可以先问一句",
  cross_day: CROSS_DAY_RULE,
  day_unknown: CROSS_DAY_UNKNOWN_RULE,
});

/**
 * 日界归一。
 * - `true` → 已跨日
 * - `false` / `undefined` / `null` → 未跨日（保持现役行为）
 * - **其他任何值**（如 `1` / `"true"` / `"yes"` / `{}`）→ 视为「不确定」，**按已跨日处理**。
 *   理由：不确定时退回 `same_day` 会让 D-1 的原文案重新生效（fail-open 到错误方向）；
 *   多报一次「新的一天」是更小的代价。
 */
export function normalizeDayRolled(dayRolled) {
  if (dayRolled === true) return { crossed: true, coerced: false };
  if (dayRolled === false || dayRolled === undefined || dayRolled === null) return { crossed: false, coerced: false };
  return { crossed: true, coerced: true };
}

/**
 * 日期基线判读（纯函数，不抛错）。
 *
 * 主理人 2026-10-20 第二轮裁决（**明示确认**，非实现者推定）：
 * - 只有「非空字符串」才算已知日期；
 * - `null` / 空串 / 其它类型一律算**缺失**（`""` 是坏数据，`?? null` 兜不住它，
 *   见现役 `state-runtime.mjs:303` 的 `state?.meta?.dayStamp ?? null`）；
 * - 完全不传（`undefined`）是**兼容垫片**，视为已知，只为不把既有内联调用方改红；
 *   生产路径不会出现该态——`normalizeDaily().from` 恒为「字符串或 null」。
 *
 * @param {unknown} dayFrom
 * @returns {"known"|"missing"|"unspecified"}
 */
export function dayBaselineOf(dayFrom) {
  if (dayFrom === undefined) return DAY_BASELINE.UNSPECIFIED;
  if (typeof dayFrom === "string" && dayFrom !== "") return DAY_BASELINE.KNOWN;
  return DAY_BASELINE.MISSING;
}

/**
 * 把「现役档位」投影成「注入文案要用的档位」。
 *
 * 四条出口（优先级自上而下，主理人 2026-10-20 裁决）：
 * 1. `crossed` + 基线`missing` + 三档 → `day_unknown`（两个方向都不编）
 * 2. `crossed` + 基线`known`/`unspecified` + 三档 → `cross_day`
 * 3. `crossed` + `overnight`/`multi_day` → **原档位不动**（这两档的「跨夜/多日断档」
 *    由小时数本身支撑，不需要日期基线背书；用未知去覆盖已知是方向错误）
 * 4. 未跨日 → 原档位（与现役逐字节一致）
 *
 * @param {object} input
 * @param {string} input.gap        现役 classifyGap 的产物
 * @param {boolean} input.dayRolled normalizeDaily 的产物（是否跨自然日）
 * @param {string|null} [input.dayFrom] normalizeDaily 的产物（上一份日期基线）
 * @param {boolean} [input.firstSeen]
 * @param {object} [input.policy]   仅取 policy.temporal.gaps 的 note / rule；**不读 decay**
 * @returns {{ gapForCopy: string|null, crossedDay: boolean, relabeled: boolean, coerced: boolean,
 *             recognized: boolean, dayUnknown: boolean, dayBaseline: string, note: string, rule: string }}
 */
export function projectGapForCopy(input) {
  if (input === null || typeof input !== "object") {
    return { gapForCopy: null, crossedDay: false, relabeled: false, coerced: false, recognized: false, dayUnknown: false, dayBaseline: DAY_BASELINE.UNSPECIFIED, note: "", rule: "" };
  }
  const { gap, dayRolled, dayFrom, firstSeen = false, policy = {} } = input;
  const baseline = dayBaselineOf(dayFrom);

  // firstSeen（无任何时间戳）：保持现役行为——整条时间上下文本来就不注入，这里也不产出。
  if (firstSeen === true) {
    return { gapForCopy: null, crossedDay: false, relabeled: false, coerced: false, recognized: false, dayUnknown: false, dayBaseline: baseline, note: "", rule: "" };
  }
  if (typeof gap !== "string" || gap === "") {
    return { gapForCopy: null, crossedDay: normalizeDayRolled(dayRolled).crossed, relabeled: false, coerced: false, recognized: false, dayUnknown: false, dayBaseline: baseline, note: "", rule: "" };
  }

  const day = normalizeDayRolled(dayRolled);
  const relabelable = RELABELABLE_GAPS.includes(gap);
  const recognized = KNOWN_GAPS.includes(gap);

  // 出口 1：日期基线缺失 + 三档 → day_unknown（不编「跨了」，也不编「没跨」）
  if (day.crossed && relabelable && baseline === DAY_BASELINE.MISSING) {
    return {
      gapForCopy: "day_unknown",
      crossedDay: true,
      relabeled: false,
      coerced: day.coerced,
      recognized: true,
      dayUnknown: true,
      dayBaseline: baseline,
      note: noteFor("day_unknown", policy),
      rule: ruleFor("day_unknown"),
    };
  }

  // 出口 2 / 3 / 4：跨日已知（或未跨日、或非三档）→ 保持上一轮口径
  if (!(day.crossed && relabelable)) {
    return {
      gapForCopy: gap,
      crossedDay: day.crossed,
      relabeled: false,
      coerced: day.coerced,
      recognized,
      dayUnknown: false,
      dayBaseline: baseline,
      note: noteFor(gap, policy),
      rule: ruleFor(gap),
    };
  }

  return {
    gapForCopy: "cross_day",
    crossedDay: true,
    relabeled: true,
    coerced: day.coerced,
    recognized: true,
    dayUnknown: false,
    dayBaseline: baseline,
    note: noteFor("cross_day", policy),
    rule: ruleFor("cross_day"),
  };
}

/** 取 note：优先 policy.temporal.gaps 里同 label 的 note，取不到用内置兜底。 */
export function noteFor(label, policy = {}) {
  if (!label) return "";
  return pickFromPolicy(label, policy) || BUILTIN_NOTE[label] || "";
}

/**
 * 取 rule：**唯一来源是内置表**，不查 policy。
 *
 * 2026-10-20 结构对齐（主理人裁决 ②）：现役 `index.mjs` 的 `gapRule` 是代码内硬编码映射，
 * 从不读 `policy.temporal.gaps[].rule`。候选早先「policy 优先」等于**自己造了一个产品没有的配置面**——
 * 今天没分叉只因真实 `policy.json` 的 gaps 里没有 `rule` 键；一旦有人往 json 里加，两侧立刻静默分叉。
 * 因此这里删掉 policy 查找，与现役逐字对齐。
 */
export function ruleFor(label) {
  if (!label) return "";
  return BUILTIN_RULE[label] || "";
}

function pickFromPolicy(label, policy, key = "note") {
  const gaps = policy && typeof policy === "object" && Array.isArray(policy.temporal?.gaps) ? policy.temporal.gaps : [];
  const hit = gaps.find((g) => g && g.label === label);
  const v = hit && hit[key];
  return typeof v === "string" && v ? v : "";
}

/**
 * 构造「时间上下文」那一行——**这是产品实际注入给模型的那一行**。
 *
 * 结构对标现役 index.mjs 的 `bits` 拼装；差别只有一处：
 * 档位与文案来自 `projectGapForCopy`，而不是直接取 `tp.gap`。
 * 这样测试断言的对象是"会被送进 prompt 的字符串"，不是某个内部中间值。
 *
 * @param {object} input
 * @param {object} input.derived           现役 deriveTemporal 的返回值
 * @param {boolean} input.dayRolled        normalizeDaily 的产物
 * @param {string|null} [input.dayFrom]    normalizeDaily 的产物（上一份日期基线；缺失 ⇒ day_unknown）
 * @param {object} [input.policy]
 * @param {string} [input.clock]           形如 "09:10"；缺省则该位只出 dayPhase
 *
 * 注意（2026-10-20 结构对齐，主理人裁决 ①）：**没有** `sceneStaleAfterHours` 形参。
 * 现役那一侧的唯一来源是 `Number(P?.temporal?.sceneStaleAfterHours ?? 18)`；候选早先把它做成
 * 「入参优先」的显式参数，等于开了第二个来源——调用方硬传 18 而 policy 改成 24 就会静默分叉。
 * 这里把它删掉，阈值只从 policy 取，与现役逐字对齐。
 */
export function buildTimeContextLine(input) {
  if (input === null || typeof input !== "object") return "";
  const { derived, dayRolled, dayFrom, policy = {}, clock = "" } = input;
  if (!derived || typeof derived !== "object") return "";
  if (derived.firstSeen === true) return "";

  const p = projectGapForCopy({ gap: derived.gap, dayRolled, dayFrom, policy });
  if (!p.gapForCopy) return "";

  const hh = (x) => (x == null ? "?" : x < 1 ? Math.max(1, Math.round(x * 60)) + " 分钟" : x.toFixed(1) + " 小时");
  const bits = [clock ? clock + "（" + derived.dayPhase + "）" : derived.dayPhase];
  bits.push("距上次互动 " + hh(derived.sinceLastTurn ?? derived.sinceLastMeaningful) + " · " + p.gapForCopy + "（" + p.note + "）");
  if (derived.sceneAge != null) bits.push("本场景已持续 " + hh(derived.sceneAge));
  if (derived.sceneStale) {
    // 唯一来源：policy（与现役 index.mjs:487-488 逐字对齐），不接受任何入参覆盖
    const after = Number(policy?.temporal?.sceneStaleAfterHours ?? 18);
    bits.push("场景已陈旧（超 " + after + " 小时，可换场，不必硬接）");
  }
  if (p.rule) bits.push(p.rule);
  return "- 时间上下文：" + bits.join(" · ");
}
