#!/usr/bin/env node
/**
 * VI-DAY-01 · R1 候选验证入口（按独立验证复核重写 r2）
 *
 * 与 test/day01/run.mjs 的分工：
 *   run.mjs  → 验**现役机制**（只 import 现役 state-runtime.mjs）
 *   r1.mjs   → 验**本轮候选**，并且**断言产品实际会注入的那一行字符串**
 *
 * 用法：
 *   node test/day01/r1.mjs                                      # 候选自身（无外部依赖）
 *   VI_STATE_PLUGIN=<state 插件目录> node test/day01/r1.mjs      # 额外跑「候选 vs 现役」差分
 *
 * 零模型请求、零宿主运行、零网络、零现役状态读写。
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  projectGapForCopy,
  buildTimeContextLine,
  normalizeDayRolled,
  dayBaselineOf,
  noteFor,
  ruleFor,
  CROSS_DAY_NOTE,
  CROSS_DAY_RULE,
  CROSS_DAY_UNKNOWN_NOTE,
  CROSS_DAY_UNKNOWN_RULE,
  DAY_BASELINE,
  RELABELABLE_GAPS,
} from "../../packages/vi-day01/temporal-projection.mjs";
import {
  decideInitiative,
  cooldownRemaining,
  clockAnomaly,
  dedupSceneChange,
  DEDUP_RESPONSIBILITY,
  DEFAULT_INITIATIVE_POLICY,
  TIMING_ONLY_HINT,
} from "../../packages/vi-day01/initiative-policy.mjs";

const SYNTHETIC = JSON.parse(readFileSync(new URL("./policy.synthetic.json", import.meta.url), "utf8"));

const rows = [];
let failed = 0;
const t = (id, desc, fn) => {
  try { fn(); rows.push([id, "PASS", desc]); }
  catch (e) { failed++; rows.push([id, "FAIL", desc + " :: " + String(e && e.message).split("\n")[0].slice(0, 150)]); }
};
const notRun = (id, desc, why) => rows.push([id, "NOT-RUN", desc + " :: " + why]);

const NOW = new Date("2026-10-20T09:10:00+08:00");
const iso = (s) => new Date(s).toISOString();

/** 造一个「23:50 → 次日 09:10（9.33h）」的 derived，对标 R0-B 的真实观测。 */
const crossNightDerived = (over = {}) => ({
  timeZone: "Asia/Shanghai",
  day: "2026-10-20",
  dayPhase: "早上",
  sinceLastTurn: 9.3333,
  sinceLastMeaningful: 9.3333,
  sceneAge: 10.1667,
  stateAge: 9.3333,
  gap: "same_day",
  firstSeen: false,
  sceneStale: false,
  ...over,
});

// ======================= T1：跨日表达投影 =======================
t("R1-T1-a", "已跨日 + same_day → cross_day，且文案不含「同一自然日」", () => {
  const r = projectGapForCopy({ gap: "same_day", dayRolled: true, policy: SYNTHETIC });
  assert.equal(r.gapForCopy, "cross_day");
  assert.equal(r.relabeled, true);
  assert.equal(r.note, CROSS_DAY_NOTE);
  assert.equal(r.rule, CROSS_DAY_RULE);
  assert.ok(r.note.includes("已跨自然日"));
  assert.ok(!r.note.includes("同一自然日"));
  assert.ok(!r.rule.includes("正常继续"), "跨日规则不得残留「正常继续」");
});

t("R1-T1-b", "已跨日 + short_gap / same_moment → 同样重标", () => {
  for (const g of ["short_gap", "same_moment"]) {
    const r = projectGapForCopy({ gap: g, dayRolled: true, policy: {} });
    assert.equal(r.gapForCopy, "cross_day", g + " 也应重标");
  }
});

t("R1-T1-c", "已跨日 + overnight / multi_day → 不重标（原口径已够强）", () => {
  for (const g of ["overnight", "multi_day"]) {
    const r = projectGapForCopy({ gap: g, dayRolled: true, policy: {} });
    assert.equal(r.gapForCopy, g, g + " 不得被降级");
    assert.equal(r.relabeled, false);
    assert.equal(r.crossedDay, true);
  }
});

t("R1-T1-d", "差分保证：未跨日时全部档位输出与输入一致", () => {
  for (const g of ["same_moment", "short_gap", "same_day", "overnight", "multi_day"]) {
    const r = projectGapForCopy({ gap: g, dayRolled: false, policy: SYNTHETIC });
    assert.equal(r.gapForCopy, g);
    assert.equal(r.relabeled, false);
  }
});

t("R1-T1-e", "firstSeen → 不产出（保持现役「不注入」）", () => {
  const r = projectGapForCopy({ gap: "first_seen", dayRolled: true, firstSeen: true, policy: {} });
  assert.equal(r.gapForCopy, null);
  assert.equal(r.note, "");
  assert.equal(r.rule, "");
});

t("R1-T1-f", "强断言：跨夜 9.33h 的重标结果**必须精确等于** cross_day（不得错标成 overnight）", () => {
  const r = projectGapForCopy({ gap: "same_day", dayRolled: true, policy: SYNTHETIC });
  assert.equal(r.gapForCopy, "cross_day", "重标目标必须精确是 cross_day");
  assert.deepEqual(RELABELABLE_GAPS, ["same_moment", "short_gap", "same_day"], "可重标集合必须恰好是这三档");
});

t("R1-T1-g", "note 优先取 policy（现役口径）；rule 只认内置表，不查 policy（结构对齐）", () => {
  const withPolicy = projectGapForCopy({ gap: "same_day", dayRolled: true, policy: SYNTHETIC });
  assert.equal(withPolicy.note, CROSS_DAY_NOTE, "cross_day 不在政策表里时 note 应走内置跨日文案");
  assert.equal(noteFor("overnight", SYNTHETIC), "跨夜", "note：政策表命中时必须用政策");
  assert.equal(ruleFor("overnight").includes("别假设昨晚"), true, "rule：只从内置表取");
});

t("R1-T1-h", "纯函数：结果稳定且不改入参（深比较）", () => {
  const input = { gap: "same_day", dayRolled: true, policy: JSON.parse(JSON.stringify(SYNTHETIC)) };
  const snap = JSON.stringify(input);
  assert.deepEqual(projectGapForCopy(input), projectGapForCopy(input));
  assert.equal(JSON.stringify(input), snap, "不得改动入参");
});

t("R1-T1-i", "入参守卫：null / 字符串 / 缺 gap 一律返回空投影，不抛错", () => {
  for (const bad of [null, "same_day", 42, {}, { gap: null, dayRolled: true }, { gap: "", dayRolled: true }]) {
    const r = projectGapForCopy(bad);
    assert.equal(r.gapForCopy, null, String(bad) + " 应返回空投影");
    assert.equal(r.rule, "");
  }
});

t("R1-T1-j", "非布尔 dayRolled：不确定时按已跨日处理（fail-safe，不退回 D-1 原文案）", () => {
  for (const v of ["true", 1, "yes", {}]) {
    const r = projectGapForCopy({ gap: "same_day", dayRolled: v, policy: {} });
    assert.equal(r.gapForCopy, "cross_day", JSON.stringify(v) + " 应保守视为已跨日");
    assert.equal(r.coerced, true, "必须标记为 coerced");
  }
  assert.deepEqual(normalizeDayRolled(false), { crossed: false, coerced: false });
  assert.deepEqual(normalizeDayRolled(undefined), { crossed: false, coerced: false });
});

t("R1-T1-k", "未知档位：原样透传但 recognized=false（下游可据此不发空规则）", () => {
  const r = projectGapForCopy({ gap: "完全未知档位", dayRolled: true, policy: {} });
  assert.equal(r.gapForCopy, "完全未知档位");
  assert.equal(r.recognized, false);
  assert.equal(r.relabeled, false);
});

// ---- 产品实际注入的那一行（字符串级断言）----
t("R1-T1-L1", "注入行（跨日 9.33h）不含「同一自然日」，含「已跨自然日」", () => {
  const line = buildTimeContextLine({ derived: crossNightDerived(), dayRolled: true, policy: SYNTHETIC, clock: "09:10" });
  assert.ok(line.startsWith("- 时间上下文："), "必须还是时间上下文那一行: " + line);
  assert.ok(line.includes("cross_day"), "档位令牌应为 cross_day: " + line);
  assert.ok(line.includes("已跨自然日"), "必须明说已跨日: " + line);
  assert.equal(line.includes("同一自然日"), false, "跨日行不得出现「同一自然日」: " + line);
  assert.equal(line.includes("正常继续"), false, "跨日行不得出现「正常继续」: " + line);
});

t("R1-T1-L2", "注入行（同日 2.2h）保持原文案，差分不变", () => {
  const derived = crossNightDerived({ gap: "short_gap", sinceLastTurn: 2.1667, sinceLastMeaningful: 2.1667, sceneAge: 2 });
  const line = buildTimeContextLine({ derived, dayRolled: false, policy: SYNTHETIC, clock: "09:10" });
  assert.ok(line.includes("short_gap"), line);
  assert.ok(line.includes("同一段连续里隔了几小时"), line);
  assert.equal(line.includes("已跨自然日"), false, "未跨日不得出现跨日文案");
});

t("R1-T1-L3", "注入行：firstSeen 时不产出（空字符串）", () => {
  assert.equal(buildTimeContextLine({ derived: crossNightDerived({ firstSeen: true, gap: "first_seen" }), dayRolled: true, policy: SYNTHETIC }), "");
  assert.equal(buildTimeContextLine(null), "");
  assert.equal(buildTimeContextLine({}), "");
});

t("R1-T1-L4", "注入行：overnight 跨日时不被重标，仍用现役强规则", () => {
  const line = buildTimeContextLine({ derived: crossNightDerived({ gap: "overnight", sinceLastTurn: 19, sinceLastMeaningful: 19 }), dayRolled: true, policy: SYNTHETIC, clock: "09:10" });
  assert.ok(line.includes("overnight"), line);
  assert.ok(line.includes("别假设昨晚的状态还挂着"), line);
});

// ================= 日期基线缺失（day_unknown）：两个方向都不编 =================
// 主理人 2026-10-20 第二轮裁决（明示确认）。A/B/C/D/E 五条锁死这条口径。

t("R1-DAYUNKNOWN-A", "rolled=true + dayFrom=null + same_day → day_unknown；注入行既不跨日也不说同一自然日", () => {
  const r = projectGapForCopy({ gap: "same_day", dayRolled: true, dayFrom: null, policy: SYNTHETIC });
  assert.equal(r.gapForCopy, "day_unknown", "令牌必须是 day_unknown，不是保留原 gap");
  assert.equal(r.dayUnknown, true);
  assert.equal(r.dayBaseline, DAY_BASELINE.MISSING);
  assert.equal(r.relabeled, false, "day_unknown 不是 relabeled");
  assert.equal(r.recognized, true, "day_unknown 必须在 KNOWN_GAPS 里");

  const line = buildTimeContextLine({ derived: crossNightDerived(), dayRolled: true, dayFrom: null, policy: SYNTHETIC, clock: "09:10" });
  assert.ok(line.includes("day_unknown"), "注入行应带 day_unknown 令牌: " + line);
  assert.equal(line.includes("已跨自然日"), false, "不得断言已跨日: " + line);
  assert.equal(line.includes("同一自然日"), false, "不得断言同一自然日: " + line);
  assert.equal(line.includes("正常继续"), false, "不得残留「正常继续」: " + line);
});

t("R1-DAYUNKNOWN-B", "反例：rolled=false + dayFrom=null → 不标 unknown，原档位照旧", () => {
  const r = projectGapForCopy({ gap: "same_day", dayRolled: false, dayFrom: null, policy: SYNTHETIC });
  assert.equal(r.dayUnknown, false, "未跨日不得标 unknown（没有换日问题）");
  assert.equal(r.gapForCopy, "same_day");
  assert.equal(r.dayBaseline, DAY_BASELINE.MISSING, "基线观测仍是 missing，但没触发降级");
});

t("R1-DAYUNKNOWN-C", "保险：rolled=true + dayFrom=昨日字符串 → 仍必须重标 cross_day（防收紧过猛把关正向也关掉）", () => {
  const r = projectGapForCopy({ gap: "same_day", dayRolled: true, dayFrom: "2026-10-19", policy: SYNTHETIC });
  assert.equal(r.gapForCopy, "cross_day");
  assert.equal(r.relabeled, true);
  assert.equal(r.dayUnknown, false, "基线已知时不得标 unknown");
  assert.equal(r.dayBaseline, DAY_BASELINE.KNOWN);
  assert.equal(r.note, CROSS_DAY_NOTE);
});

t("R1-DAYUNKNOWN-D", "文案确实换过：day_unknown 的 note/rule 来自新常量对，且不等于 cross_day 那一对；**且规则文案真的进了注入行**", () => {
  const r = projectGapForCopy({ gap: "short_gap", dayRolled: true, dayFrom: null, policy: SYNTHETIC });
  assert.equal(r.gapForCopy, "day_unknown");
  assert.equal(r.note, CROSS_DAY_UNKNOWN_NOTE, "note 必须来自 CROSS_DAY_UNKNOWN_NOTE");
  assert.equal(r.rule, CROSS_DAY_UNKNOWN_RULE, "rule 必须来自 CROSS_DAY_UNKNOWN_RULE");
  assert.notEqual(r.note, CROSS_DAY_NOTE, "不得复用跨日 note（防「字段加了但文案没换」）");
  assert.notEqual(r.rule, CROSS_DAY_RULE, "不得复用跨日 rule");
  assert.ok(r.note.includes("不确定"), "note 必须表达不确定: " + r.note);
  assert.equal(r.note.includes("已跨自然日"), false);
  assert.equal(r.rule.includes("按今天重新开场"), false, "不得给出「重新开场」这种方向性指令");

  // 关键：`buildTimeContextLine` 里是 `if (p.rule) bits.push(p.rule)`——ruleFor 返回空串时规则尾巴会被静默吃掉。
  // 所以不能只断言 `rule` 字段非空，必须断言它**出现在注入行里**。
  const derived = crossNightDerived({ gap: "short_gap", sinceLastTurn: 10, sinceLastMeaningful: 10 });
  const line = buildTimeContextLine({ derived, dayRolled: true, dayFrom: null, policy: SYNTHETIC, clock: "09:10" });
  assert.ok(line.includes(CROSS_DAY_UNKNOWN_RULE), "规则文案必须出现在注入行里（防 BUILTIN_RULE 漏登记）: " + line);
  assert.ok(line.endsWith(CROSS_DAY_UNKNOWN_RULE), "规则应在行尾（与现役 bits.push(gapRule) 同位置）: " + line);
});

t("R1-DAYUNKNOWN-E", "空串/非字符串算缺失；且 day_unknown 只作用于三档（overnight/multi_day 不被降级）", () => {
  assert.equal(dayBaselineOf(""), DAY_BASELINE.MISSING, "空串是坏数据，算缺失");
  assert.equal(dayBaselineOf(123), DAY_BASELINE.MISSING, "非字符串算缺失");
  assert.equal(dayBaselineOf(null), DAY_BASELINE.MISSING);
  assert.equal(dayBaselineOf(undefined), DAY_BASELINE.UNSPECIFIED, "不传是兼容垫片");
  assert.equal(dayBaselineOf("2026-10-19"), DAY_BASELINE.KNOWN);

  for (const bad of ["", 123, false, {}]) {
    const r = projectGapForCopy({ gap: "same_day", dayRolled: true, dayFrom: bad, policy: {} });
    assert.equal(r.gapForCopy, "day_unknown", JSON.stringify(bad) + " 应算基线缺失");
  }
  // 三档限制：这两档的「跨夜 / 多日断档」由小时数支撑，不该被未知覆盖
  for (const g of ["overnight", "multi_day"]) {
    const r = projectGapForCopy({ gap: g, dayRolled: true, dayFrom: null, policy: {} });
    assert.equal(r.gapForCopy, g, g + " 不得被降级成 day_unknown");
    assert.equal(r.dayUnknown, false);
    assert.equal(r.dayBaseline, DAY_BASELINE.MISSING, "基线观测仍如实标记");
  }
});

t("R1-DAYUNKNOWN-F", "兼容回归：dayFrom 完全不传时，五档输出与「基线已知」逐档一致（既有调用方零变化）", () => {
  for (const g of ["same_moment", "short_gap", "same_day", "overnight", "multi_day"]) {
    const omitted = projectGapForCopy({ gap: g, dayRolled: true, policy: SYNTHETIC });
    const known = projectGapForCopy({ gap: g, dayRolled: true, dayFrom: "2026-10-19", policy: SYNTHETIC });
    assert.equal(omitted.gapForCopy, known.gapForCopy, g + " 两路令牌必须一致");
    assert.equal(omitted.note, known.note, g + " 两路 note 必须一致");
    assert.equal(omitted.rule, known.rule, g + " 两路 rule 必须一致");
    assert.equal(omitted.dayUnknown, false);
    assert.equal(omitted.dayBaseline, DAY_BASELINE.UNSPECIFIED);
  }
});

// ============ 结构对齐锁（2026-10-20）：候选不得多造现役没有的配置面 ============
// 这两条防的不是今天的分叉，是「将来有人把配置面加回来」导致静默分叉。

t("R1-MIRROR-RULE", "policy.gaps 里塞了 rule 键时，候选必须仍输出**内置**文案（rule 无配置面）", () => {
  const polluted = {
    ...SYNTHETIC,
    temporal: {
      ...SYNTHETIC.temporal,
      gaps: SYNTHETIC.temporal.gaps.map((g) => ({ ...g, rule: "【污染】这条来自 policy，不该被读" })),
    },
  };
  // 直接判定：rule 只认内置表
  assert.equal(ruleFor("same_day", polluted).includes("【污染】"), false, "ruleFor 不得读 policy");
  assert.equal(ruleFor("same_day", polluted), "同一自然日，正常继续", "必须回落到内置硬编码映射（与现役 gapRule 逐字相同）");

  // 端到端：注入行里不能出现污染文案，规则尾巴必须还是内置的
  const derived = crossNightDerived({ gap: "same_day" });
  const line = buildTimeContextLine({ derived, dayRolled: true, dayFrom: "2026-10-19", policy: polluted, clock: "09:10" });
  assert.equal(line.includes("【污染】"), false, "注入行不得携带 policy 的 rule: " + line);
  assert.ok(line.endsWith(CROSS_DAY_RULE), "规则尾巴必须是内置跨日规则: " + line);

  // note 仍应走 policy（这一侧现役确实是 policy 优先，不许一起砍掉）
  assert.equal(noteFor("same_day", polluted), "同一自然日", "note 必须仍优先取 policy");
});

t("R1-MIRROR-STALE", "陈旧阈值只从 policy 取：policy 改 24 → 行里就是 24；传任何入参都不得覆盖", () => {
  const policy24 = { ...SYNTHETIC, temporal: { ...SYNTHETIC.temporal, sceneStaleAfterHours: 24 } };
  const derived = crossNightDerived({ gap: "short_gap", sceneAge: 20, sceneStale: true });

  const line24 = buildTimeContextLine({ derived, dayRolled: false, policy: policy24, clock: "09:10" });
  assert.ok(line24.includes("超 24 小时"), "阈值必须来自 policy（24）: " + line24);

  const lineDefault = buildTimeContextLine({ derived, dayRolled: false, policy: SYNTHETIC, clock: "09:10" });
  assert.ok(lineDefault.includes("超 18 小时"), "policy 未给时应走 18 兜底: " + lineDefault);

  // 第二来源必须不存在：硬塞 sceneStaleAfterHours 入参不生效（形参已删）
  const lineInjected = buildTimeContextLine({ derived, dayRolled: false, policy: policy24, clock: "09:10", sceneStaleAfterHours: 99 });
  assert.equal(lineInjected.includes("超 99 小时"), false, "入参覆盖必须无效（不得存在第二来源）: " + lineInjected);
  assert.equal(lineInjected, line24, "带多余入参必须与不带时逐字节相同");
});

// ======================= 诱饵：decay 不被污染 =======================
t("R1-T1-D1", "诱饵有效：若把 cross_day 喂给 applyTemporalDecay，能量会变（说明这条不变量可被检测）", () => {
  assert.ok(SYNTHETIC.temporal.decay.cross_day, "合成 policy 必须带 cross_day 诱饵");
  assert.equal(SYNTHETIC.temporal.decay.cross_day["能量"].delta, 15);
});

// ======================= T4：主动时机判定 =======================
const base = (over = {}) => ({
  now: NOW, gap: "cross_day", firstSeen: false, quiet: false, focus: false,
  lastFiredAt: null, sceneChanged: false, policy: { enabled: true }, ...over,
});

t("R1-T4-a", "默认关闭 → 不触发（回退路径本身）", () => {
  const r = decideInitiative(base({ policy: {} }));
  assert.equal(r.fire, false);
  assert.equal(r.reason, "disabled");
  assert.equal(r.hint, "");
  assert.equal(DEFAULT_INITIATIVE_POLICY.enabled, false);
});

t("R1-T4-b", "跨日重逢 + 开关打开 → 触发，只给时机不给内容", () => {
  const r = decideInitiative(base());
  assert.equal(r.fire, true);
  assert.equal(r.reason, "cross_day");
  assert.equal(r.hint, TIMING_ONLY_HINT);
  assert.ok(r.hint.includes("你自己定"));
});

t("R1-T4-c", "负例：安静一票否决（场景切换也抵扣不掉）", () => {
  for (const over of [{}, { sceneChanged: true }]) {
    const r = decideInitiative(base({ quiet: true, ...over }));
    assert.equal(r.fire, false);
    assert.equal(r.reason, "quiet");
  }
});

t("R1-T4-d", "负例：专注不打断（含场景切换同问）", () => {
  for (const over of [{}, { sceneChanged: true }]) {
    const r = decideInitiative(base({ focus: true, ...over }));
    assert.equal(r.fire, false);
    assert.equal(r.reason, "focus");
  }
  assert.equal(decideInitiative(base({ quiet: true, focus: true, sceneChanged: true })).reason, "quiet", "quiet 优先级高于 focus");
});

t("R1-T4-e", "负例：同一段连续（same_moment / short_gap / same_day）不主动", () => {
  for (const g of ["same_moment", "short_gap", "same_day"]) {
    const r = decideInitiative(base({ gap: g }));
    assert.equal(r.fire, false, g + " 不得触发");
    assert.equal(r.reason, "gap-not-eligible");
  }
});

t("R1-T4-f", "冷却：向上取整（69.8 分钟报 70，宁可晚放行）", () => {
  const cases = [
    { minutesAgo: 10, expect: 80 },
    { minutesAgo: 10.1, expect: 80 },
    { minutesAgo: 10.6, expect: 80 },
    { minutesAgo: 20.2, expect: 70 },
    { minutesAgo: 45.5, expect: 45 },
    { minutesAgo: 89.9, expect: 1 },
  ];
  for (const c of cases) {
    const last = new Date(NOW.getTime() - c.minutesAgo * 60000);
    const r = decideInitiative(base({ lastFiredAt: last }));
    assert.equal(r.fire, false, c.minutesAgo + " 分钟前刚主动，不该触发");
    assert.equal(r.reason, "cooldown");
    assert.equal(r.cooldownRemainingMinutes, c.expect, c.minutesAgo + " 分钟 → 应剩 " + c.expect + " 分钟");
  }
});

t("R1-T4-g", "冷却过后恢复可触发", () => {
  const r = decideInitiative(base({ lastFiredAt: new Date(NOW.getTime() - 90 * 60000) }));
  assert.equal(r.fire, true);
  assert.equal(r.reason, "cross_day");
  assert.equal(r.cooldownRemainingMinutes, null);
});

t("R1-T4-h", "无时间基线 → 不主动", () => {
  assert.equal(decideInitiative(base({ firstSeen: true })).reason, "no-baseline");
  assert.equal(decideInitiative(base({ gap: null })).reason, "no-baseline");
});

t("R1-T4-i", "场景切换 → 可起头；冷却中则明确标注 bypassed 且不再报剩余分钟", () => {
  const free = decideInitiative(base({ gap: "short_gap", sceneChanged: true }));
  assert.equal(free.fire, true);
  assert.equal(free.reason, "scene-change");
  assert.equal(free.cooldownBypassed, false);

  const cooled = decideInitiative(base({ gap: "short_gap", sceneChanged: true, lastFiredAt: new Date(NOW.getTime() - 10 * 60000) }));
  assert.equal(cooled.fire, true, "bypass=true 时应放行");
  assert.equal(cooled.reason, "scene-change");
  assert.equal(cooled.cooldownBypassed, true);
  assert.equal(cooled.cooldownRemainingMinutes, null, "既然绕过了冷却，不得同时报剩余分钟");

  const noBypass = decideInitiative(base({ gap: "short_gap", sceneChanged: true, lastFiredAt: new Date(NOW.getTime() - 10 * 60000), policy: { enabled: true, sceneChangeBypassesCooldown: false } }));
  assert.equal(noBypass.fire, false);
  assert.equal(noBypass.reason, "cooldown");
  assert.equal(noBypass.cooldownRemainingMinutes, 80);
});

t("R1-T4-j", "确定性：同输入两次一致；关闭时无任何提示文本", () => {
  assert.deepEqual(decideInitiative(base()), decideInitiative(base()));
  assert.equal(decideInitiative(base({ policy: {} })).hint, "");
});

t("R1-T4-k", "时钟回拨（lastFiredAt 在未来）→ 按异常**抑制**主动", () => {
  const future = new Date(NOW.getTime() + 60 * 60000);
  assert.equal(clockAnomaly({ now: NOW, lastFiredAt: future }), true);
  assert.equal(cooldownRemaining({ now: NOW, lastFiredAt: future }, DEFAULT_INITIATIVE_POLICY), null, "回拨不构成冷却");
  const r = decideInitiative(base({ lastFiredAt: future }));
  assert.equal(r.fire, false, "回拨时不得照常主动");
  assert.equal(r.reason, "clock-rollback");
});

t("R1-T4-l", "入参守卫：null / 非对象不抛错；enabled 非布尔 true 一律视为关", () => {
  for (const bad of [null, undefined, "x", 7]) {
    const r = decideInitiative(bad);
    assert.equal(r.fire, false, String(bad) + " 不得触发");
    assert.equal(r.reason, "disabled");
  }
  assert.equal(decideInitiative(base({ policy: { enabled: "true" } })).reason, "disabled");
  assert.equal(decideInitiative(base({ policy: { enabled: 1 } })).reason, "disabled");
});

t("R1-T4-m", "eligibleGaps 非法（非数组）→ 回退默认表，不放行 same_moment", () => {
  const r = decideInitiative(base({ gap: "same_moment", policy: { enabled: true, eligibleGaps: "cross_day" } }));
  assert.equal(r.fire, false);
  assert.equal(r.reason, "gap-not-eligible");
});

// ============ F2 窄修（设计复核 复核）：时间输入失效不得放行主动 ============
t("R1-T4-N1", "缺 now + gap 可用 + lastFiredAt=null → 必须 invalid-now，不得 fire", () => {
  const r = decideInitiative({ gap: "cross_day", firstSeen: false, lastFiredAt: null, policy: { enabled: true } });
  assert.equal(r.fire, false, "缺 now 时不得放行主动");
  assert.equal(r.reason, "invalid-now");
  assert.equal(r.hint, "");
});

t("R1-T4-N2", "now 非法字符串 → invalid-now（与缺失同判）", () => {
  const r = decideInitiative(base({ now: "not-a-date" }));
  assert.equal(r.fire, false);
  assert.equal(r.reason, "invalid-now");
});

t("R1-T4-N3", "lastFiredAt 非法且非空 → invalid-time，不得把无法验证的冷却当已结束", () => {
  const r = decideInitiative(base({ lastFiredAt: "not-a-date" }));
  assert.equal(r.fire, false);
  assert.equal(r.reason, "invalid-time");
});

t("R1-T4-N4", "invalid-time 不被 sceneChanged / quiet 抵扣（判定顺序在前）", () => {
  for (const over of [{ sceneChanged: true }, { quiet: true, sceneChanged: true }]) {
    const r = decideInitiative(base({ lastFiredAt: "not-a-date", ...over }));
    assert.equal(r.fire, false, "非法 lastFiredAt 必须挡住");
    assert.equal(r.reason, "invalid-time");
  }
});

t("R1-T4-N5", "now=0（finite 但非有效时刻）→ invalid-now，不得用它算间隔", () => {
  const r = decideInitiative(base({ now: 0 }));
  assert.equal(r.fire, false, "now=0 不得当作有效当前时刻");
  assert.equal(r.reason, "invalid-now");
});

t("R1-T4-N6", "lastFiredAt=0 → invalid-time（与「无记录」判定保持一致）", () => {
  const r = decideInitiative(base({ lastFiredAt: 0 }));
  assert.equal(r.fire, false, "0 不是有效时间戳，不能当冷却已结束");
  assert.equal(r.reason, "invalid-time");
});

t("R1-T4-N7", "lastFiredAt=\"\" 视为无记录（显式口径，附回归防静默改变）", () => {
  const withEmpty = decideInitiative(base({ lastFiredAt: "" }));
  const withNull = decideInitiative(base({ lastFiredAt: null }));
  assert.equal(withEmpty.fire, true, "空串按「无记录」处理，允许触发");
  assert.equal(withEmpty.reason, withNull.reason, "必须与 null 同解，否则又开一条静默分叉");
});

t("R1-T4-D4", "sceneChangeId 为空串等于没有 id（不得让 scene-change 分支被永久静默关闭）", () => {
  const d = dedupSceneChange({ sceneChanged: true, sceneChangeId: "", lastSceneChangeId: "" });
  assert.equal(d.deduped, false, "空串 id 不得判为重复");
  assert.equal(d.effective, true);
  assert.equal(d.reason, "no-ids");
});

t("R1-T4-D1", "同一 sceneChangeId 重复投递 → 不再走 scene-change 分支（纯函数去重）", () => {
  const first = decideInitiative(base({ gap: "short_gap", sceneChanged: true, sceneChangeId: "sc-1" }));
  assert.equal(first.fire, true);
  assert.equal(first.reason, "scene-change");
  // 调用方按约定把 lastFiredAt 与 lastSceneChangeId 传回
  // 去重后落回普通规则：短跨度档本来就不该主动
  const sameShort = decideInitiative(base({
    gap: "short_gap", sceneChanged: true, sceneChangeId: "sc-1", lastSceneChangeId: "sc-1",
    lastFiredAt: new Date(NOW.getTime() - 60000),
  }));
  assert.equal(sameShort.fire, false, "同一场次事件不得二次放行");
  assert.equal(sameShort.reason, "gap-not-eligible", "去重后不再享受 scene-change 豁免");
  // 若跨度本身够格，则落回冷却规则
  const sameLong = decideInitiative(base({
    gap: "cross_day", sceneChanged: true, sceneChangeId: "sc-1", lastSceneChangeId: "sc-1",
    lastFiredAt: new Date(NOW.getTime() - 60000),
  }));
  assert.equal(sameLong.fire, false);
  assert.equal(sameLong.reason, "cooldown", "去重后由普通冷却挡住");
});

t("R1-T4-D2", "新的 sceneChangeId → 仍可绕过冷却（去重不能误伤新事件）", () => {
  const r = decideInitiative(base({
    gap: "short_gap", sceneChanged: true, sceneChangeId: "sc-2", lastSceneChangeId: "sc-1",
    lastFiredAt: new Date(NOW.getTime() - 60000),
  }));
  assert.equal(r.fire, true);
  assert.equal(r.reason, "scene-change");
  assert.equal(r.cooldownBypassed, true);
});

t("R1-T4-D3", "未传 id 时本层不去重，责任界面必须显式写死（防静默退化）", () => {
  const d = dedupSceneChange({ sceneChanged: true });
  assert.equal(d.deduped, false);
  assert.equal(d.reason, "no-ids");
  assert.ok(DEDUP_RESPONSIBILITY.includes("caller"), "责任归属必须明示调用方: " + DEDUP_RESPONSIBILITY);
});

// ======================= 候选 vs 现役：独立 oracle 差分 =======================
const PLUGIN = (process.env.VI_STATE_PLUGIN || "").trim();
if (!PLUGIN || !existsSync(join(PLUGIN, "state-runtime.mjs"))) {
  notRun("R1-DIFF", "候选 vs 现役 classifyGap 的逐档差分（独立 oracle）", "未提供 VI_STATE_PLUGIN，跳过（fail-closed）");
} else {
  const M = await import(pathToFileURL(join(PLUGIN, "state-runtime.mjs")).href);

  // 独立 oracle：期望值**手写在表里**，不从被测常量推导（避免自指）
  const ORACLE = [
    { h: 0.01, expect: "same_moment" },
    { h: 1, expect: "short_gap" },
    { h: 5, expect: "short_gap" },
    { h: 9.33, expect: "same_day" },
    { h: 19, expect: "overnight" },
    { h: 40, expect: "multi_day" },
  ];

  t("R1-DIFF", "现役 classifyGap 与手写 oracle 一致；候选在未跨日时逐档不变", () => {
    for (const c of ORACLE) {
      const live = M.classifyGap(c.h, SYNTHETIC);
      assert.equal(live, c.expect, `h=${c.h} 现役分档应=${c.expect}（实得 ${live}）`);
      const notCrossed = projectGapForCopy({ gap: live, dayRolled: false, policy: SYNTHETIC });
      assert.equal(notCrossed.gapForCopy, live, `h=${c.h} 未跨日必须与现役一致`);
    }
  });

  t("R1-DIFF2", "跨日时：只有三档被重标为 cross_day，其余档位不动（期望值手写，不从常量推导）", () => {
    const shouldRelabel = { 0.01: true, 1: true, 5: true, 9.33: true, 19: false, 40: false };
    for (const c of ORACLE) {
      const live = M.classifyGap(c.h, SYNTHETIC);
      const r = projectGapForCopy({ gap: live, dayRolled: true, policy: SYNTHETIC });
      if (shouldRelabel[c.h]) assert.equal(r.gapForCopy, "cross_day", `h=${c.h} 应重标`);
      else assert.equal(r.gapForCopy, live, `h=${c.h} 不应重标`);
    }
  });

  t("R1-DIFF3", "全链路：现役 normalizeDaily+deriveTemporal → 候选 → 注入行，且 decay 使用的仍是现役 gap", () => {
    const state = {
      meta: { dayStamp: "2026-10-19", temporal: { lastTurnAt: iso("2026-10-19T23:50:00+08:00"), lastMeaningfulAt: iso("2026-10-19T23:50:00+08:00"), sceneStartedAt: iso("2026-10-19T23:00:00+08:00") } },
      reality: { todayCount: 3 },
      resources: { energy: 40, count: 2 },
      mood: { intensity: 50 },
      scene: "客厅",
      note: "",
    };
    const daily = M.normalizeDaily(state, NOW, "Asia/Shanghai");
    assert.equal(daily.rolled, true);
    const tp = M.deriveTemporal(daily.state, NOW, SYNTHETIC);
    assert.equal(tp.gap, "same_day", "现役口径仍是 same_day（候选不改它）");

    const line = buildTimeContextLine({ derived: tp, dayRolled: daily.rolled, policy: SYNTHETIC, clock: "09:10" });
    assert.ok(line.includes("cross_day"), line);
    assert.equal(line.includes("同一自然日"), false, line);

    // decay 必须仍按现役 gap 计算 ⇒ same_day 无策略 ⇒ 能量不动（若被误喂 cross_day，诱饵会让它 +15）
    const dec = M.applyTemporalDecay(daily.state, tp, SYNTHETIC);
    assert.deepEqual(dec.applied, {}, "same_day 不应触发任何衰减");
    assert.equal(dec.state.resources.energy, 40, "能量必须仍是 40（未被 cross_day 诱饵污染）");
  });
}

// ---- 输出 ----
const w = (s, n) => String(s).padEnd(n);
console.log("id          result   description");
for (const [id, r, d] of rows) console.log(`${w(id, 18)}${w(r, 9)}${d}`);
const pass = rows.filter((x) => x[1] === "PASS").length;
const fail = rows.filter((x) => x[1] === "FAIL").length;
const nr = rows.filter((x) => x[1] === "NOT-RUN").length;
console.log(`\nsummary: PASS=${pass} FAIL=${fail} NOT-RUN=${nr}`);
console.log("scope: 候选为纯函数模块；未安装、未改现役插件、未写 state；注入行断言为字符串级");
process.exit(fail === 0 ? 0 : 1);
