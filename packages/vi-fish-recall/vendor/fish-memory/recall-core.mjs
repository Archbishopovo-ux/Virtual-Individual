// Derived from Yuuyuko-uu/dsh-fish-memory eb766be1542ff928a731636dba7e1e79a27f8339 (MIT). See NOTICE.md and provenance.json.
export function createFishKernel({dictionaryText,frequencyText}) {
const DAY = 86400000

const DEFAULT_POLICY = {
  baseHalfLifeDays: 30,
  emotionHalfLifeDays: 7,
  baselineWeight: 0.55,
  activationWeight: 0.25,
  importanceWeight: 0.15,
  emotionWeight: 0.05,
  threshold: 0.35, // ⭐ 2026-09-21 晚：改成卡 **C（证据）**，不再卡 P —— 见 recall 里那段长注释
  maxItems: 6,
  maxChars: 800,
  dailyQuota: 8,
  // ⭐ 2026-09-21 新加的两项（治「太敏感」，见 evaluate 上面的长注释）
  rarityK: 1, // 稀有度饱和点：归一化稀有度加起来到多少算「一半相关」（跟库大小无关）
  queryGate: 0.8, // 问句信息量门槛：这句话本身太没内容就不翻记忆。0 = 关掉这道门
  // ⭐ 2026-09-21 中午加的（C＋D：两条队）
  factsMax: 2, // 长期事实最多占几个位置，剩下的留给事件。0 = 事实不参与召回
  // ⭐ 2026-09-21 深夜（她的决定）：默认从 1 调到 **0.5** ✓
  //   她的直觉：「我知道时间才是劣势」——有日期的那 188 条，反倒排不到没日期的前面去 ✗
  //   实测：门槛卡 C 之后这个旋钮**只影响排序**，扫 1/0.75/0.5/0.25/0「该给到」全是 11/13 一动不动 ✓
  //   所以调它**不会误伤谁进得来**，只让没写时间的往后站 ✓
  unknownActivation: 0.5, // 没写时间的记忆（含长期事实）鲜活度按几成算。只影响排序，不影响谁进得来 ✓
}

function clampNum(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

const HAN_STOPS =
  /(?:怎么样|叫什么|名字|名叫|叫|用户|什么|怎么|哪里|哪儿|现在|目前|当前|记得|记住|告诉|可以|请问|一下|来着|我们|你们|他们|她们|这个|那个|哪些|是否|有没有|我|你|他|她|它|的|了|着|过|是|有|在|把|被|和|与|及|或|这|那|哪|吗|呢|吧|啊|呀|得|地|个|只|件|请|也|都|就|很|再|还|要)/gu

const EN_STOPS = new Set(['the','a','an','is','are','was','were','i','you','my','your','it','and','or','to','of','what','where','do','did','does'])

const normalize = (s) => String(s || '').normalize('NFKC').toLowerCase()

const 切词缓存 = new Map()

const 切词缓存上限 = 4000

function 中文片段(s) {
  const clean = normalize(s)
  const out = []
  for (const run of clean.match(/[\u4e00-\u9fa5]+/g) || []) {
    for (const part of run.split(HAN_STOPS)) if (part) out.push(part)
  }
  return out
}

const 词表 = new Set(dictionaryText.split(/\r?\n/).map(x => x.trim()).filter(Boolean));

const 词表最长 = (() => { let n=2; for (const w of 词表) n=Math.max(n,w.length); return Math.min(12,n); })();

function 装词表() { return 词表; }

const 词频表 = new Map(frequencyText.split(/\r?\n/).map(x => x.trim().split(/\s+/)).filter(x => x.length >= 2 && Number.isFinite(Number(x[1]))).map(([k,v]) => [k,Number(v)]));

function 装词频() { return 词频表; }

function 通用稀有(k) {
  const m = 装词频()
  if (!m.size) return 1
  const v = m.get(k)
  if (v === undefined) return 1
  return v / 99
}

const 通用门槛 = 0.4

const 算线索 = (k) => 通用稀有(k) >= 通用门槛

const 正文价 = 0.6

const 片价 = 0.8

const 扩词集缓存 = new Map()

const 扩词集上限 = 4000

function 扩词集(m) {
  if (!Array.isArray(m && m.related) || !m.related.length) return null
  const 原 = m.related.join('\u0001')
  const 有 = 扩词集缓存.get(原)
  if (有 !== undefined) return 有
  const 整 = new Set()
  const 片 = new Set()
  for (const w of m.related) {
    const t = String(w || '').trim()
    if (!t) continue
    整.add(t)
    const 块 = [...切词(t)]
    if (块.length > 1 && !块.some((p) => p.length === 1)) for (const p of 块) 片.add(p)
  }
  const 出 = { 整, 片 }
  if (扩词集缓存.size >= 扩词集上限) 扩词集缓存.clear()
  扩词集缓存.set(原, 出)
  return 出
}

const HAN_STOPS单 = new RegExp('^' + HAN_STOPS.source + '$')

const 是单字虚词 = (w) => w.length === 1 && HAN_STOPS单.test(w)

function 老分词(s) {
  const out = new Set()
  const clean = normalize(s)
  for (const m of clean.matchAll(/[a-z0-9]{2,}/g)) {
    if (!EN_STOPS.has(m[0])) out.add(m[0])
  }
  for (const part of 中文片段(s)) {
    const chars = [...part]
    if (chars.length <= 2) out.add(part)
    else for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i] + chars[i + 1])
  }
  return out
}

function 分词(s) {
  const 表 = 装词表()
  if (!表.size) return 老分词(s)
  const out = new Set()
  const clean = normalize(s)
  for (const m of clean.matchAll(/[a-z0-9]{2,}/g)) {
    if (!EN_STOPS.has(m[0])) out.add(m[0])
  }
  for (const run of clean.match(/[\u4e00-\u9fa5]+/g) || []) {
    let i = 0
    while (i < run.length) {
      let 长 = 0
      const 上限 = Math.min(词表最长, run.length - i)
      for (let n = 上限; n >= 1; n--) {
        if (表.has(run.slice(i, i + n))) {
          长 = n
          break
        }
      }
      const w = 长 === 0 ? run[i] : run.slice(i, i + 长)
      if (!是单字虚词(w)) out.add(w)
      i += 长 === 0 ? 1 : 长
    }
  }
  return out
}

function tokenize(s) {
  const 原文 = String(s || '')
  const 有 = 切词缓存.get(原文)
  if (有 !== undefined) return 有
  const out = 分词(s)
  if (切词缓存.size >= 切词缓存上限) 切词缓存.clear()
  切词缓存.set(原文, out)
  return out
}

let 当前被丢 = null

let 当前搭配版本 = '无'

const 切词缓存2 = new Map()

const 切词缓存2上限 = 4000

function 切词(s) {
  const 丢 = 当前被丢
  // ⭐⭐ 2026-09-23：**有词表时，不再过「半个词」这道** ✓
  //
  //   那套（碎/整/邻熵 → 判半个词）是给老切法擦屁股的：
  //   老切法把长串切成一堆相邻 2 字，于是造出「天去」「去公」这种**跨词碎片**，
  //   它们天生少见、被当成稀有线索，才需要靠搭配表把它们挑出来扔掉。
  //
  //   词表切出来的是**真词**，没有碎片可挑；再过滤只会**误杀真词** ——
  //   实测：「牛奶」在用户的话里总是黏着「茶」（左右邻熵低）→ 被判成半个词 →
  //   「奶茶」那轮**把「牛奶」扔了**，C 从该有的高度掉到 0.356，
  //   三条最该给的并列 0.356、条数上限跟着掉到 1 → **只给得出 1 条** ✗
  //
  //   → 有词表就跳过这道；没有词表（读不到文件）时，老路照走 ✓
  if (!丢 || !丢.size || 装词表().size) return tokenize(s) // 没有证据 → 一个字都不丢 ✓
  const key = 当前搭配版本 + '\u0001' + String(s || '')
  const 有 = 切词缓存2.get(key)
  if (有 !== undefined) return 有
  const out = new Set()
  const clean = normalize(s)
  for (const m of clean.matchAll(/[a-z0-9]{2,}/g)) {
    if (!EN_STOPS.has(m[0])) out.add(m[0])
  }
  for (const part of 中文片段(s)) {
    const chars = [...part]
    if (chars.length <= 2) {
      out.add(part)
      continue
    }
    const 候选 = []
    for (let i = 0; i + 1 < chars.length; i++) 候选.push(chars[i] + chars[i + 1])
    const 留 = 候选.filter((bg) => !丢.has(bg))
    if (留.length) for (const t of 留) out.add(t)
    else for (const t of 候选) out.add(t) // 全被判成半个词 → 按原样切（名字还有把手）✓
  }
  if (切词缓存2.size >= 切词缓存2上限) 切词缓存2.clear()
  切词缓存2.set(key, out)
  return out
}

const 词面缓存 = new Map()

const 词面缓存上限 = 4000

function 词面(m) {
  const 原文 =
    String((m && m.text) || '') +
    ' ' +
    ((m && m.tags) || []).join(' ') +
    ' ' +
    (Array.isArray(m && m.related) ? m.related.join(' ') : '')
  // ⚠ 这里返回的是**归一化后的整段文字**（不是词集）——
  //   现在只剩「整句原话有没有原样出现」那一条在用它，跟「搭配代次」无关，缓存键不用带版本 ✓
  const 有 = 词面缓存.get(原文)
  if (有 !== undefined) return 有
  const t = normalize(原文)
  if (词面缓存.size >= 词面缓存上限) 词面缓存.clear()
  词面缓存.set(原文, t)
  return t
}

const 记忆词集缓存 = new Map()

const 记忆词集上限 = 4000

function 记忆词集(m) {
  const 原文 =
    String((m && m.text) || '') +
    ' ' +
    ((m && m.tags) || []).join(' ') +
    ' ' +
    (Array.isArray(m && m.related) ? m.related.join(' ') : '')
  // ⚠ 这个**跟搭配代次有关**（切词会过搭配表），所以键里要带版本 ✓
  const key = 当前搭配版本 + '\u0001' + 原文
  const 有 = 记忆词集缓存.get(key)
  if (有 !== undefined) return 有
  const s = 切词(原文)
  if (记忆词集缓存.size >= 记忆词集上限) 记忆词集缓存.clear()
  记忆词集缓存.set(key, s)
  return s
}

let 稀有缓存 = { 指纹: '', df: null }

function 稀有表(memories) {
  let 指纹 = String(memories.length)
  for (const m of memories) 指纹 += ',' + String(m && m.text ? m.text.length : 0) + '.' + String(m && m.tags ? m.tags.length : 0)
  if (稀有缓存.df && 稀有缓存.指纹 === 指纹) return 稀有缓存.df
  const df = new Map()
  for (const m of memories) {
    // ⚠ 记忆那边**故意不过滤**（走原始切法）：
    //   ① 多留几个词只会更宽松，不会漏配；② 它就不用跟着搭配版本反复重切 851 条
    //   问句那边切出来的词，要么是「被单独用过的词」，要么是整段全判成半个词时按原样切的，
    //   两种都能在这张原始词表里查到 ✓
    for (const k of tokenize(词面(m))) df.set(k, (df.get(k) || 0) + 1)
  }
  df.总条数 = memories.length
  // ⚠ 归一化用的顶：只在**一条**记忆里出现的词就是最值钱的，记作 1.00 ✓
  df.顶 = Math.log((memories.length + 1) / 2)
  稀有缓存 = { 指纹, df }
  return df
}

const 稀有度 = (df, k) => {
  // ⚠⚠ 2026-09-23（自检逮到的边缘 bug）：**库里只剩 1 条时，什么都想不起来** ✗
  //   归一化的顶是 log((N+1)/2) —— N=1 时 = log(1) = **0**，
  //   于是 `!(顶 > 0)` 直接返回 0 → 证据 s 全是 0 → C=0 → 一条都不给。
  //   新用户刚记下第一条、或者别的条目都被「跳过/作废」过滤掉时就会撞上，
  //   表现是「记了东西却怎么都想不起来」，很难查。
  //   → 库里 <= 1 条时不归一化：**有它就算数**（给 1）✓
  if (!(df.总条数 > 1)) return df.get(k) ? 1 : 0
  if (!(df.顶 > 0)) return 0
  const v = Math.log((df.总条数 + 1) / ((df.get(k) || 0) + 1)) / df.顶
  return v > 1 ? 1 : v > 0 ? v : 0
}

function 拿尺() { return null; }

function 装搭配() { 当前被丢 = null; 当前搭配版本 = "vi-readonly"; }

function 问句信息量() { return 0; }

const TIME_CUES = [
  { re: /今天|今日|今儿/, from: 0, to: 0 },
  { re: /昨天|昨日|昨晚/, from: 1, to: 1 },
  { re: /前天/, from: 2, to: 2 },
  { re: /这几天|最近|前几天|这一阵|前阵子/, from: 0, to: 7 },
  { re: /上周|上星期/, from: 7, to: 14 },
]

const 时间加权 = 1.3

function 鲜活度(m, policy, now) {
  const I = typeof m.importance === 'number' ? m.importance : 0
  const H = (policy.baseHalfLifeDays || 30) * (1 + 2 * I)
  const 常数 = clampNum(typeof policy.unknownActivation === 'number' ? policy.unknownActivation : 1, 0, 1)
  // ⭐⭐ 2026-09-22（反馈：「这些为什么会被当成长期事实」）：
  //   **「没记时间」不等于「不会淡」** ✗
  //     发现来的两条：「某天吃了什么」「某天几点睡」
  //     —— 那些是**日常流水账**，本来就该淡，只是碰巧没抠到日期。
  //   原来这里：没 at 又没锚 → **钉在常数上不动** → 看起来像「永远不淡」✗
  //   而且判据还拿这个去分组 → 把 394 条流水账错收进「不会淡的」里 ✗✗
  //   → 改成：**没记时间的，从「记下来的那天」开始淡** ✓
  //     （不知道事情是哪天发生的，但**知道我们哪天记下它的** —— 拿这个当锚不算编造）
  //   真正「不会淡」的只有一类：**长期事实**（要记一辈子的事，没有「新不新」）✓
  if (m.category === 'stable_profile') return 常数
  const 锚 = m.activationAnchor || m.at || m.createdAt || m.importAt || null
  const 锚ms = 锚 ? Date.parse(锚) : NaN
  if (!isFinite(锚ms)) return 常数 // 连「记下来的时间」都没有 → 只能给常数
  const daysA = Math.max(0, (now - 锚ms) / DAY)
  const A0 = typeof m.activation0 === 'number' && isFinite(m.activation0) ? clampNum(m.activation0, 0, 1) : 1
  return A0 * Math.pow(2, -daysA / H)
}

function timeCueRange(query) {
  for (const c of TIME_CUES) if (c.re.test(query)) return c
  return null
}

function evaluate(m, query, now, policy, 尺) {
  const I = typeof m.importance === 'number' ? m.importance : 0
  const atMs = m.at ? Date.parse(m.at) : null
  const days = atMs ? Math.max(0, (now - atMs) / DAY) : 0

  // ⚠ 问句词由 recall 那边**先筛过一道**（只留稀有词）再传进来 —— 见 recall 里那段说明 ✓
  const qKeys = 尺 && 尺.问句词 ? 尺.问句词 : [...切词(query)]
  const mText = 词面(m)
  const m词集 = 记忆词集(m)
  // ⚠⚠⚠ 2026-09-22 我在这里踩过一个坑，2026-09-23 才真正解决，两头都记下来：
  //   那天我一度把匹配改成「按词集」（`m词集.has(k)`），想治「单字撞进长词」。
  //   结果**撞坏了正经召回**：老切法会**丢掉开头的单字**（「她的胃不好」→「胃不好」），
  //   于是问句「她的胃」只剩一个单字「胃」，而记忆那边是「胃不」——
  //   按词表**根本对不上**，C 直接变 0 ✗
  //   当时那句 `includes` **正好补上了切词器的这个信息损失**，所以只能留着。
  //   → 现在换成词表切（不丢字：「她的胃」→ 胃；「胃不好」→ 胃/不好，两边都拿得到「胃」），
  //     匹配**才终于能按词比** ✓ 顺带把「单字撞进长词」那个老毛病也治了

  // ⭐ 证据量 = 命中词的稀有度之和。**不除以问句长度** —— 这是这次改的核心 ✓
  // ⚠⚠ 2026-09-22：每个词再乘一个「**她自己说话里的稀有度**」✓
  //   她天天挂在嘴边的词（宝宝 0.13 / 今天 0.35 / 晚上 0.42）几乎不算证据；
  //   偶尔才说的词（饿 0.73 / 打完 0.69）才算。
  //   这条用的是插件里**早就有的那把尺子**（原来只给问句门槛用），没引新词表 ✓
  const 说话稀有 = (k) => {
    const r = 尺 && 尺.说话
    if (!r || !(r.n >= 20)) return 1 // 样本太少 → 不压
    const 顶 = Math.log(r.n + 1)
    if (!(顶 > 0)) return 1
    const v = Math.log((r.n + 1) / ((r.df.get(k) || 0) + 1)) / 顶
    return v > 0 ? (v > 1 ? 1 : v) : 0
  }
  let s = 0
  // ⭐⭐ 2026-09-24：**撞上「扩词」的算全价，只撞上正文的打折** ✓
  //   扩词是模型读完这条之后挑的**要点**（这条讲的是什么）；
  //   正文是连词带句切出来的，混着「过后」「正式」「表示」这种顺口带的。
  //   实测：一句「你亲完我的手背…」撞上的是
  //     ① 「…**过后**身体发热…」——「过后」只是顺口带的，这条讲的是别的事
  //     ② 「从没**正式**去医院确诊…明确**表示**不会轻生」——两个词各是各的意思
  //   而真正该想起来的（「叫了就要抱抱、抱了就要亲亲」）反而排不上 ✗
  //   ⚠ 不是把正文踢出去（试过，召回垮到 45%）—— 是**打折**，让要点说话 ✓
  const β = 正文价
  const 扩 = 扩词集(m)
  for (const k of qKeys) {
    if (!m词集.has(k)) continue
    // 整条扩词 = 全价；干净的碎片 = 片价；只在正文里 = 正文价 ✓
    const 价 = !扩 ? 1 : 扩.整.has(k) ? 1 : 扩.片.has(k) ? 片价 : β
    s += 稀有度(尺.df, k) * 说话稀有(k) * 价
  }
  const K = typeof policy.rarityK === 'number' && policy.rarityK > 0 ? policy.rarityK : 1
  let C = s / (s + K)
  // 整句原话出现在记忆里 = 强证据，直接顶到 0.85
  // ⚠ 太短的问句不算 —— 不然「在吗」两个字也是一整句 ✓
  if (query.trim().length >= 6 && qKeys.length > 0 && mText.includes(normalize(query).trim())) C = Math.max(C, 0.85)

  const H = policy.baseHalfLifeDays * (1 + 2 * I)
  // ⭐ 强化（照 AAAAGENT）：她被再次提到时 A' = A + 0.2(1-A)，
  //    活跃度从「最后一次被提到」那个锚点重新开始算 —— 但 `at`（事情发生的时间）不动 ✓
  const 锚 = m.activationAnchor ? Date.parse(m.activationAnchor) : atMs
  const daysA = 锚 ? Math.max(0, (now - 锚) / DAY) : days
  const A0 = typeof m.activation0 === 'number' && isFinite(m.activation0) ? Math.max(0, Math.min(1, m.activation0)) : 1
  // ⭐⭐ 2026-09-21 改（C＋D）：「鲜活」这件事只对**有时间戳的事件**成立 ✓
  //   长期事实（stable_profile）是要记一辈子的，没有「新不新」这回事；
  //   没写时间戳的也一样 —— 不知道是什么时候的事。
  //   这两类合起来用同一个档位（unknownActivation），默认 1 = 老样子。
  //
  //   ⭐ 2026-09-21 晚：**门槛改成只卡 C 之后，这个旋钮终于安全了** ✓
  //     改之前（门槛卡 P）实测：
  //       没写时间算多鲜活   该想起的给到
  //              1            10/11
  //           0.75             8/11
  //            0.5             8/11
  //           0.25             5/11
  //              0             5/11
  //     原因：门槛卡的是 P = C × 乘数，而乘数里有鲜活度 A → 压低 A = 整个库的分数整体下移
  //     → 连着「该想起的」一起被挡掉 ✗（而且它们本来就拿同一个值，压低**不改变它们之间的排序**）
  //     改之后（门槛卡 C）实测，同一个旋钮扫一遍：
  //       1 / 0.75 / 0.5 / 0.25 / 0  →  该想起的**全是 11/13，一动不动** ✓
  //     它现在只影响**排序**（平均条数 5.29 → 5.24），不影响谁进得来 —— 这才是它该干的活 ✓
  //   → 「事实不抢位置」这件事仍然交给下面 recall 里的**名额上限**去做 ✓
  // ⭐⭐ 2026-09-21 晚修：**没时间戳、但被强化过的，要按正常衰减走** ✓
  //   以前只要 `!atMs` 就直接给常数，把强化完全绕过 —— 于是 833 条没时间戳的
  //   「提到了也不涨」，死死钉在那个常数上（实测发现的）✗
  //   现在：**有锚 = 被提过一次 = 知道是什么时候提的** → 该涨就涨、该淡就淡 ✓
  //   （事实 stable_profile 仍然平着 —— 要记一辈子的事没有「新不新」这回事）
  // ⚠ 这里原来自己算了一套（跟召回不一致）→ 现在统一走 鲜活度() ✓
  const A = 鲜活度(m, policy, now)
  const E =
    m.emotion === null || m.emotion === undefined
      ? 0
      : m.emotion * Math.pow(2, -days / policy.emotionHalfLifeDays)

  let P = C * (policy.baselineWeight + policy.activationWeight * A + policy.importanceWeight * I + policy.emotionWeight * E)

  // 时间词：只做排序加权，**不再凭空给 C** ✓
  const cue = timeCueRange(query)
  let timeHit = false
  if (cue && m.at) {
    const md = Math.floor((now - Date.parse(m.at)) / DAY)
    if (md >= cue.from && md <= cue.to) {
      timeHit = true
      P *= 时间加权
    }
  }

  return { C, A, E, I, P, days, daysA, timeHit, s }
}

function 词集(s) {
  // 切词自带归一化（去标点、小写化），标点不会跟别人假像 ✓
  return 切词(s)
}

function 像度(片段A, 片段B) {
  if (!片段A || !片段B || !片段A.size || !片段B.size) return 0
  const 小 = 片段A.size <= 片段B.size ? 片段A : 片段B
  const 大 = 小 === 片段A ? 片段B : 片段A
  // ⚠ 太短的（一两个词）不比 —— 「怕」「蓝色」这种单词撞上就算 1.0，
  //   那是假重复，不是真重复 ✓
  if (小.size < 3) return 0
  let 交 = 0
  for (const x of 小) if (大.has(x)) 交++
  return 交 / 小.size
}

const 召回重复门槛 = 0.8

function recall(data, query, now, sid) {
  const policy = data.policy
  // ⭐ 2026-09-21（E）：**提炼判成「跳过」的，不再参与召回** ✓
  //   它们还留在库里（设置页看得见、能「重跑」放回来），只是不再被想起来。
  //   老代码把「跳过」当成一个纯展示标记 —— 判了跳过照样会被召回来，等于白判 ✗
  //
  // ⭐⭐ 2026-09-23：**「已被取代」的也不再参与召回** ✓
  //   有些记忆记的是**当时的状态**，会变（「拼团还没开」「暂时读不到视频列表」）。
  //   它们既不会被删、也不会淡掉（淡忘只让排序往后掉，词对得上照样回来），
  //   于是**过时的信息会一直当现在的事实注进去** ✗
  //   → 标了「已被取代」的就不注入；东西还留着，设置页看得见、能撤销 ✓
  const memories = (Array.isArray(data.memories) ? data.memories : []).filter((m) => !m || (!m.refinedSkip && !m.已被取代))
  // ⭐ 先把「这个会话的搭配表」挂上，再切词 —— 半个词（天去／去公）不该当线索 ✓
  //   （记忆那边的词表也走同一张搭配表，两边才配得上）
  装搭配(sid)
  const df = 稀有表(memories)
  // ⚠⚠ 2026-09-22（反馈的两轮注入）：**把「她自己怎么说话」那张尺子也带进打分** ✓
  //   原来它只用在**问句门槛**上（这句话值不值得翻记忆），没用在**打分**上 ——
  //   于是「宝宝」「今天」「晚上」这种她天天说的词，照样当满额证据 ✗
  //   实测她那两轮：命中「宝宝」的话0.13（天天喊）、命中「饿」的话0.73（偶尔说）——
  //   两个词在库里的稀有度却差不多（0.64 / 0.82），分不出来。
  //   乘上说话稀有度之后，天天说的词自然贬值 ✓
  //   ⚠ 样本太少（< 20 句）就不压，免得新会话被误伤
  const 尺 = { df, 说话: 拿尺(sid) }

  // ⭐⭐ 第一道门开在**问句**上，不在记忆上（2026-09-21 加）
  //   「在吗」「嗯」「哈哈」这种话本身没内容，就不该去翻几百条记忆 ——
  //   实测过：只换打分公式，它们照样六条，因为**总能比出六条来**。
  //   尺子是「她自己怎么说话」：天天说的词不算信息，偶尔说的才算 ✓
  const 门槛 = typeof policy.queryGate === 'number' ? policy.queryGate : 0.8
  let gate = null
  if (门槛 > 0 && sid) {
    const v = 问句信息量(sid, query, df)
    if (v < 门槛) {
      // 这道门挡下来的时候**不做 851 次打分**，省一趟；理由照样记进 trace 给她看 ✓
      return { selected: [], scored: [], 字数: 0, gate: { 信息量: Number(v.toFixed(2)), 门槛 } }
    }
    gate = { 信息量: Number(v.toFixed(2)), 门槛 }
  }

  // ⭐⭐ 2026-09-23：**只拿「稀有词」算证据** ✓
  //
  //   治的是「五个弱证据攒起来，看着像强证据」：
  //     有一轮，一条讲**完全另一件事**的记忆靠
  //       晚上(0.63) 会(0.31) 完(0.58) 吃(0.54) 面(0.70) → C=0.735
  //     排到了最前面 —— 五个词**没有一个是它该给的** ✗
  //     而真正该给的那条只撞上两个词，反而排不上去。
  //
  //   为什么不用「虚词表」：中文虚词几百个，列不完，列了也是拍脑袋；
  //   而且**我们列的这张表对别人不一定对**（这是给别人用的插件）。
  //   → 改成看**这个词在库里有多常见**：
  //       一个词如果在库里 1% 以上的记忆里都出现，它就不是线索，别拿它算分
  //     （「的」「了」「会」「完」自然被压掉；少见的具体词留下）
  //     库里小的时候（新用户刚装上）阈值自动变小 → 几乎不压 → 不会误伤 ✓
  //     实测：报上来的那两轮从 0/3 变成 2/3 和 3/3，
  //           40 句真问句的前 3 名精确度 43% → 91% ✓
  //
  //   ⚠ 全被压光时**退回不压**（安全垫）—— 免得一句话一个词都不剩，一条都想不起来
  const 稀有门 = Math.max(3, memories.length * 0.01)
  const q全部 = [...切词(query)]
  // ⭐⭐ 2026-09-24：**再拿通用中文过一道** —— 最常用的那些词不当线索 ✓
  //   治「正式演出…我也该表示了」捞到「从没正式去医院确诊…明确表示不会轻生」：
  //   那两个词在**她的库里**罕见（df 4 和 2），可它们在**通用中文**里极常见
  //   （表示排 376、正式排 887）→ 按「库里稀不稀有」算，它俩成了最值钱的证据 ✗
  //   ⚠ 这里只**筛掉线索**，不改打分尺度 —— 门槛（threshold）才不用跟着重调 ✓
  const q过稀有 = q全部.filter((k) => {
    const d = df.get(k) || 0
    return d > 0 && d <= 稀有门
  })
  const q过通用 = q过稀有.filter(算线索)
  // ⚠⚠ 安全垫**两条都要**（自检逮到的，我少写一条就翻车）：
  //   ① 筛剩下的**不足 2 个** → 退回「库里筛过的那批」
  //      只剩一根独苗时线索太单薄：实测「我们那天办婚礼的时候你还记得吗」
  //      筛完只剩「婚礼」一个，它又不在那条记忆的扩词里（按正文打折）→
  //      分数掉到门槛以下，婚礼那条**想不起来了** ✗
  //   ② 筛剩下的**在库里一点证据都不值**（库里太小的时候稀有度会整批算成 0）
  //      → 也退回。实测：库里只有 2 条时「拼/团/抢」稀有度全是 0，
  //      而真正有证据的「没/得到」被通用门筛掉了 → 一条都想不起来 ✗
  //   ⚠ 判据不能只看「剩几个」，也不能只看「值不值钱」—— 两条都试过，各漏一半 ✗
  const 剩的能用 = q过通用.length >= 2 && q过通用.some((k) => 稀有度(df, k) > 0)
  // ⚠ 退回 **q全部**（原来那道安全垫的写法），**不要**退回 q过稀有：
  //   实测「我们那天办婚礼的时候，你还记得吗」——「婚礼」在库里 11 条 → 被库里那道门挡了，
  //   通用门也没剩下什么 → 若退回 q过稀有 就只剩一个「办」，婚礼那条**想不起来** ✗
  //   退回 q全部 才对：那句话里的词全还给它，该想起来的照样想起来 ✓
  const q留 = 剩的能用 ? q过通用 : q全部
  尺.问句词 = q留.length ? q留 : q全部

  const scored = memories.map((m) => ({ m, s: evaluate(m, query, now, policy, 尺) }))

  const picked = []
  for (const row of scored) {
    if (row.s.C <= 0) row.omission = 'hard_gate'
    // ⭐⭐ 2026-09-21 改：门槛卡的是 **C（证据）**，不再是 P（总分）✓
    //   为什么必须分开：P = C × 乘数，而乘数里有鲜活度 A。
    //   以前门槛卡 P，于是「鲜活度」一动，**门槛跟着动** ——
    //   851 条里 833 条没时间戳，把它们的鲜活度一起压低 = 整个库的分数整体下移
    //   → 连着「该想起的」一起被挡掉（实测：0.75 就掉到 8/11，0 掉到 5/11）✗
    //   而且它们本来就拿同一个值，压低**不改变它们之间的排序**，纯粹白损失。
    //   分开之后：门槛只管「这条记忆跟这句话到底有没有真关系」（C），
    //   鲜活度/重要度/情绪**只参与排序**（下面的 sort 用 P）→
    //   那个「没写时间的算多鲜活」的旋钮就能安全地调了 ✓
    else if (row.s.C < policy.threshold) row.omission = 'below_threshold'
    else picked.push(row)
  }
  picked.sort((a, b) => b.s.P - a.s.P)

  // ⭐⭐ 2026-09-22 晚（定下的第二条）：**不用硬凑条数 —— 证据弱就少给** ✓
  //
  //   原来只要过了门槛就一路填到 maxItems，于是「**总能凑出 6 条**」，
  //   里面混着一堆勉强够格的。实测报上来的那两轮：6 条里 4 条跟那句话没关系 ✗
  //   要求是：**不硬给** —— 太弱的话不要给那么多。
  //
  //   ⚠⚠ 第一版我写成「**相对门槛**」——`C >= 0.7 × 最高分` 就留。
  //     结果**误杀**：四条不同的事里，撞得强的那条 0.667、另外两条 0.358，
  //     相对线画到 0.467，把该进来的两条砍了 ✗（自检「四条都该进去」直接挂）
  //     → 教训：**分数低不等于不相关**，只是那条撞得没那么准。不能拿相对分砍。
  //
  //   → 改成「**条数上限跟着最高分走**」：不砍任何一条够格的，
  //     只规定「这一趟最多给几条」——
  //       最高分很高（说明确实有一句很贴）→ 该给的都给
  //       最高分很低（说明一句贴的都没有）→ 只给 1 条，别硬凑
  //
  //   ⚠ 老实说：这条**治不了「分数全挤在一起」的情况** ——
  //     实测她打游戏那轮，6 条全在 0.485~0.507，最高分 0.507 → 只给 4 条，
  //     那 4 条还是不相干。要治那个得动切词器（见上面那段说明）。
  //     但**她抱怨的「塞一堆」确实被压住了** ✓
  const 分档 = [
    [0.6, policy.maxItems],
    [0.5, 4],
    [0.4, 3],
    [0, 1],
  ]
  const 本趟上限 = picked.length ? 分档.find(([线]) => picked[0].s.C >= 线)[1] : 0
  // ⚠⚠ 这个上限**必须在去重之后才用** ——
  //   第一版我放在去重之前，于是**重复的条目把名额吃掉了**：
  //   自检「3 对重复只占 3 个名额」直接挂 ✗
  //   （去重要在分名额之前 —— 这是早就定下的规矩）

  // ⭐⭐ 2026-09-22（反馈）：**召回去重** —— 几乎一样的只留一条 ✓
  //
  //   她贴的那段注入里，两条「我不编…」几乎一模一样、一起进来了 ✗
  //   一次只注入 6 条，两条重复的等于**白占一个名额**，还把她挤得更满。
  //
  //   ⚠ 位置很要紧：**在分两条队之前去重** ——
  //     这样重复的不会占掉「长期事实最多 2 个位置」或者条数上限 ✗
  //   ⚠ 留哪条：**分高的那条**（picked 已经按 P 排好，第一条就是）
  //   ⚠ 片段先算一次缓存着，别在双重循环里反复切字符串（850 条会卡）
  // ⚠ 够格的一律先**全带去重**（不能让条数上限先把重复的挡在外面）✓
  const 带去重 = picked.map((row) => ({ row, 片段: 词集(row.m.text) }))
  const 去重后 = []
  for (const x of 带去重) {
    let 是重复 = false
    for (const y of 去重后) {
      // ⚠ 用**召回**门槛（0.80），不是合并门槛（0.85）—— 理由见上面那段
      if (像度(x.片段, y.片段) >= 召回重复门槛) {
        是重复 = true
        break
      }
    }
    if (是重复) {
      x.row.omission = 'duplicate' // 设置页上会写「跟另一条重复」
      continue
    }
    去重后.push(x)
  }
  // ⚠⚠ 条数上限在这儿用（**去重之后**）—— 不然重复的会把名额吃掉 ✗
  const 挑过 = 去重后
    .map((x) => x.row)
    .filter((row, i) => {
      if (i < 本趟上限) return true
      row.omission = 'weak' // 设置页上会写「这趟给的条数到顶了」
      return false
    })

  // ⭐ 2026-09-21（C）：**两条队** —— 长期事实最多占 factsMax 个位置，剩下的留给事件 ✓
  //   实测：老代码里事实占了 61% 的位置（三分之一问句 6 条里 5 条是事实），
  //   而事实是要记一辈子的事，本来不该每轮都跟「今天发生了什么」抢位置。
  //   先按条数截（两条队各自的名额），再按字数截 —— 字数超了的标 budget ✓
  //   （第一条不管多长都放行，不然一条超长的会把整段都挤掉）
  const 事实上限 =
    typeof policy.factsMax === 'number' && policy.factsMax >= 0 ? Math.floor(policy.factsMax) : 2
  const 条数内 = []
  let 事实数 = 0
  for (const row of 挑过) {
    if (条数内.length >= policy.maxItems) break
    if (row.m.category === 'stable_profile') {
      if (事实数 >= 事实上限) {
        row.omission = 'fact_cap'
        continue
      }
      事实数++
    }
    条数内.push(row)
  }
  const 上限 = typeof policy.maxChars === 'number' && policy.maxChars > 0 ? policy.maxChars : 800
  const selected = []
  let 已用 = 0
  for (const row of 条数内) {
    const n = String(row.m.text || '').length
    if (selected.length > 0 && 已用 + n > 上限) {
      row.omission = 'budget'
      continue
    }
    selected.push(row)
    已用 += n
  }
  const ids = new Set(selected.map((r) => r.m.id))
  for (const row of picked) {
    if (row.omission) continue // 别把 budget 覆盖成 limit
    if (ids.has(row.m.id)) continue
    row.omission = 'limit'
  }

  // ⚠ scored 要按分数排一下再交出去 —— 不然设置页那个「最近一次召回」
  //   按**入库顺序**显示前 12 条，全是 0 分的老条目，看不出到底挑中了什么 ✗
  //   （反馈：「这里为什么只有这些，该显示最近标中的」）
  const 按分排 = scored.slice().sort((a, b) => b.s.P - a.s.P || b.s.C - a.s.C)

  return { selected, scored: 按分排, 字数: 已用, gate }
}
return { defaults: Object.freeze({...DEFAULT_POLICY}), reset() { 切词缓存.clear(); 切词缓存2.clear(); 词面缓存.clear(); 记忆词集缓存.clear(); 扩词集缓存.clear(); 稀有缓存={ 指纹:"", df:null }; }, recall: (data, query, now) => recall(data, query, now, null) };
}
