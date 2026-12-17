// DSH「通到微信」· 画图配置、基础格式校验与提示词纯函数模块
//
// 职责：
//   1. normalizeDrawCdpUrl / buildDrawWebConfig：严格限制 CDP 地址为本机 loopback，防 SSRF
//   2. prepareDrawPrompt：仅做基础防错与防路径注入（零宽剥离、空白折叠、空/超长/本地路径拦截）
//   3. buildDrawPromptInstruction：组装发往 Gemini 网页端的生图指令
//   4. buildDrawRefusalGuidance：输出脱敏的人设口吻软拒绝指引（绝不向群友暴露风控/校验/CDP/主号等内部词）
//
// 零第三方依赖，纯函数无副作用，可直接被 lib/host_logic.js re-export 与 node:test 单测。

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g
const LOCAL_PATH_RE = /(?:^|[\s"'`([（【])(?:[a-z]:[\\/]|file:\/\/|\\\\[a-z0-9_.-]+\\|\/(?:etc|var|usr|home|root|windows|users)\/)/i

/** 全角 ASCII 转半角，用于反混淆。 */
function toHalfWidth(str) {
  let out = ''
  for (const ch of String(str || '')) {
    const code = ch.charCodeAt(0)
    if (code === 0x3000) out += ' '
    else if (code >= 0xFF01 && code <= 0xFF5E) out += String.fromCharCode(code - 0xFEE0)
    else out += ch
  }
  return out
}

/** 归一化文本：保留单空格版本 + 去分隔符紧缩版本，用于拦截拆字绕过。 */
export function normalizeDrawScreenText(raw) {
  const half = toHalfWidth(String(raw == null ? '' : raw))
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\r\n?/g, '\n')
  const normalized = half.replace(/\s+/g, ' ').trim()
  const lower = normalized.toLowerCase()
  const compact = lower.replace(/[\s_.\-*|/\\·•`'"~^+=,:;!?！？，。、；：（）()[\]【】{}]+/g, '')
  return { normalized, lower, compact }
}

/**
 * 归一化画图 CDP 地址：仅允许本机 loopback（127.0.0.1 / localhost），端口 1024..65535，防 SSRF。
 * 非法或空值一律回落默认 http://127.0.0.1:9224。
 *
 * @param {unknown} raw
 * @param {string} [fallback='http://127.0.0.1:9224']
 * @returns {string}
 */
export function normalizeDrawCdpUrl(raw, fallback = 'http://127.0.0.1:9224') {
  const def = String(fallback || 'http://127.0.0.1:9224').trim().replace(/\/+$/, '')
  const text = String(raw == null ? '' : raw).trim()
  if (!text) return def
  const withProto = /^https?:\/\//i.test(text) ? text : `http://${text}`
  try {
    const u = new URL(withProto)
    if (u.protocol !== 'http:') return def
    const host = String(u.hostname || '').toLowerCase()
    if (host !== '127.0.0.1' && host !== 'localhost') return def
    const port = Number(u.port || 9224)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return def
    return `http://${host}:${port}`
  } catch {
    return def
  }
}

/**
 * 归一化画图模型模式：'fast'（日常帮助 4 Hydrogen）| 'auto'（自动）| 'pro'（更深入的分析 4 Neon）| 'keep'（保持当前页面模式）。
 *
 * @param {unknown} raw
 * @param {string} [fallback='fast']
 * @returns {'fast'|'auto'|'pro'|'keep'}
 */
export function normalizeDrawModelMode(raw, fallback = 'fast') {
  const v = String(raw == null ? fallback : raw).trim().toLowerCase()
  if (v === 'fast' || v === 'auto' || v === 'pro' || v === 'keep') return v
  return fallback === 'auto' || fallback === 'pro' || fallback === 'keep' ? fallback : 'fast'
}

/**
 * 从微信桥配置中提取结构化画图运行配置（纯函数）。
 *
 * @param {Record<string, any>} config
 * @param {{ defaultUserDataDir?: string }} [opts]
 */
export function buildDrawWebConfig(config = {}, opts = {}) {
  const cfg = config && typeof config === 'object' ? config : {}
  const timeoutSecRaw = Number(cfg.画图单图超时秒)
  const timeoutSec = Number.isFinite(timeoutSecRaw)
    ? Math.max(30, Math.min(240, Math.floor(timeoutSecRaw)))
    : 90
  const videoTimeoutSecRaw = Number(cfg.画图视频超时秒)
  const videoTimeoutSec = Number.isFinite(videoTimeoutSecRaw)
    ? Math.max(60, Math.min(480, Math.floor(videoTimeoutSecRaw)))
    : 240
  const guestLimitRaw = Number(cfg.群友每日视频上限)
  const guestDailyVideoLimit = Number.isFinite(guestLimitRaw)
    ? Math.max(0, Math.min(50, Math.floor(guestLimitRaw)))
    : 5
  const cdpBaseUrl = normalizeDrawCdpUrl(cfg.画图CDP地址, 'http://127.0.0.1:9224')
  const portMatch = cdpBaseUrl.match(/:(\d+)$/)
  const cdpPort = portMatch ? Number(portMatch[1]) : 9224
  return {
    enabled: cfg.允许画图 === true,
    cdpBaseUrl,
    cdpPort,
    chromePath: String(cfg.画图Chrome路径 || '').trim(),
    userDataDir: String(cfg.画图Chrome用户目录 || opts.defaultUserDataDir || '').trim(),
    timeoutSec,
    timeoutMs: timeoutSec * 1000,
    videoTimeoutSec,
    videoTimeoutMs: videoTimeoutSec * 1000,
    guestDailyVideoLimit,
    modelMode: normalizeDrawModelMode(cfg.画图模型模式, 'fast'),
  }
}

// ---------- 基础格式与防路径校验（纯函数）----------

/**
 * 仅做基础防错与防路径注入：剥离零宽字符、折叠空白、拦截本地路径与空/超长请求。
 * 其余一切合法文本均原样放行（只做零宽/空白规范化，绝不改写或拦截正常创作内容）。
 *
 * @param {string} prompt
 * @param {string} [style='']
 * @returns {{ ok: boolean, code: string, reason?: string, sanitizedPrompt: string, cleanedStyle: string, randomStyle?: boolean }}
 */
// ---------- 1. 跨媒介画风目录与分桶元数据 ----------

export const DRAW_STYLE_BUCKETS = Object.freeze([
  'photo',
  'mixed_media',
  'bw_comic',
  'flat_graphic',
  'clay_3d',
  'painterly',
  'anime',
])

export const DRAW_HISTORY_MAX = 6

/**
 * 高视觉区分度跨媒介画风池（23 项覆盖 7 大桶，日系二次元占比 < 10%）。
 * 每项均满足 classifyDrawStyleBucket(item.label) === item.bucket。
 */
export const DRAW_STYLE_CATALOG = Object.freeze([
  // 1) photo：纪实/胶片摄影（3）
  Object.freeze({ label: '复古35mm胶片街头抓拍写实摄影', bucket: 'photo', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '自然光生活感日常抓拍摄影', bucket: 'photo', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '90年代家用胶片机直闪纪实抓拍', bucket: 'photo', isChibi: false, isCrossMedia: true }),

  // 2) mixed_media：跨媒介实物载体（5）
  Object.freeze({ label: '木桌上的复古拍立得相片实物俯拍', bucket: 'mixed_media', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '旧新闻报纸头版插图剪报特写', bucket: 'mixed_media', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '课后教室黑板彩色粉笔画实拍', bucket: 'mixed_media', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '真实书桌上的桌面手办微缩摆拍', bucket: 'mixed_media', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '杂志剪贴拼贴画与手账拍立得风', bucket: 'mixed_media', isChibi: false, isCrossMedia: true }),

  // 3) bw_comic：黑白漫画/素描/版画（3）
  Object.freeze({ label: '日系黑白网点漫画分镜稿', bucket: 'bw_comic', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '粗犷炭笔与蘸水钢笔手绘速写', bucket: 'bw_comic', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '复古黑白木刻版画印刷风', bucket: 'bw_comic', isChibi: false, isCrossMedia: true }),

  // 4) flat_graphic：波普/平面/矢量/像素（4）
  Object.freeze({ label: '美式复古波普丝网印刷漫画风', bucket: 'flat_graphic', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '极简扁平几何撞色矢量插画', bucket: 'flat_graphic', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '16-bit复古街机像素艺术', bucket: 'flat_graphic', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '瑞士平面设计复古印刷海报风', bucket: 'flat_graphic', isChibi: false, isCrossMedia: true }),

  // 5) clay_3d：粘土/羊毛毡/盲盒微缩（3）
  Object.freeze({ label: '手工粘土定格动画微缩模型风', bucket: 'clay_3d', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '手工羊毛毡微缩玩偶实拍风', bucket: 'clay_3d', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '精致Q版3D盲盒手办桌面微距', bucket: 'clay_3d', isChibi: true, isCrossMedia: true }),

  // 6) painterly：传统绘画媒介（3）
  Object.freeze({ label: '古典油画厚涂可见笔触质感', bucket: 'painterly', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '中国传统水墨淡彩写意画', bucket: 'painterly', isChibi: false, isCrossMedia: true }),
  Object.freeze({ label: '温暖手绘透明水彩绘本插画', bucket: 'painterly', isChibi: false, isCrossMedia: true }),

  // 7) anime：二次元/动画（仅留 2 项，大幅压低占比）
  Object.freeze({ label: '90年代复古赛璐璐动画风', bucket: 'anime', isChibi: false, isCrossMedia: false }),
  Object.freeze({ label: 'Q版萌系软糖童话绘本风', bucket: 'anime', isChibi: true, isCrossMedia: false }),
])

/** 向后兼容既有字符串数组导出（供 DRAW_RANDOM_STYLES.includes(...) 等调用与单测使用）。 */
export const DRAW_RANDOM_STYLES = Object.freeze(DRAW_STYLE_CATALOG.map((item) => item.label))

/** 明确渲染媒介/流派词：命中即视为有具体画风意图，抽签绝不覆盖。 */
const STRONG_EXPLICIT_STYLE_RE = /(?:写实|真人|摄影|胶片|拍立得|直闪|闪光灯|抓拍|纪实|实拍|摆拍|单反|相机|报纸|剪报|头版|头条|黑板|粉笔画|手账|拼贴|杂志封面|黑白(?:日)?漫|网点|素描|铅笔画|炭笔|钢笔|蘸水笔|速写|简笔画|木刻|版画|线稿|波普|丝网印刷|美漫|港漫|平面设计|海报风|矢量|扁平|像素|3d|盲盒|粘土|黏土|定格|羊毛毡|毛毡|微缩|手办|低多边形|水彩|油画|丙烯|粉彩|水墨|工笔|国画|写意|浮世绘|厚涂|平涂|赛璐璐|赛博朋克|蒸汽波|古风|吉卜力|新海诚|皮克斯|哥特|ova|polaroid|photorealistic|realistic|photo|newspaper|collage|chalk|sketch|woodcut|manga|risograph|pop\s*art|vector|flat|pixel|low\s*poly|clay|stop\s*motion|watercolor|oil\s*painting|ink\s*wash|ukiyo-e|cyberpunk|vaporwave|ghibli)/i

/** 宽泛画风泛称：单独出现时代表缺乏具体媒介（若用户没点名，允许系统补抽鲜明跨媒介画风）。 */
const VAGUE_STYLE_ONLY_RE = /(?:插画|二次元|动漫|漫画|日漫|绘本|手绘|卡通|q版|chibi|anime)/i

// 供 detectDrawChibiVariant 与 pickRandomDrawStyle 复用（与原 L209-L212 保持一致）
const EXPLICIT_CHIBI_RE = /(?:Q版|q版|chibi|二头身|三头身|豆丁|黏土人|粘土人|萌版|大头贴)/i
const EXPLICIT_ADULT_RE = /(?:正比|正常比例|成年|成女|少女比例|御姐|写实|真人|电影感|非Q版|不要Q版|别画Q版|成年立绘)/i
const ADULT_SCENE_RE = /(?:壁纸|桌面壁纸|横屏|全身立绘|风景|史诗|战斗大片|炫酷|唯美|穿搭|街拍|海报|写真)/i
const CHIBI_SCENE_RE = /(?:表情包|贴纸|头像|盲盒|手办|Q萌|软萌|撒娇|卖萌|吃瘪|抱大腿|滑跪|贴贴|整活|搞笑小剧场|恶搞)/i

// 风格桶分类规则（按特征优先级从强跨媒介到常规依次匹配）
const BUCKET_RULES = [
  { bucket: 'mixed_media', re: /(?:拍立得|报纸|剪报|头版|头条|黑板|粉笔画|手账|拼贴|杂志封面|桌面手办微缩摆拍|桌面微缩摆拍|polaroid|newspaper|collage|chalk)/i },
  { bucket: 'clay_3d', re: /(?:粘土|黏土|定格动画|定格|羊毛毡|毛毡|3d|盲盒|微缩模型|微缩玩偶|低多边形|low\s*poly|clay|stop\s*motion)/i },
  { bucket: 'bw_comic', re: /(?:黑白(?:日)?漫|网点|漫画分镜|素描|铅笔画|炭笔|蘸水笔|钢笔.*速写|简笔画|木刻|版画|黑白线稿|sketch|woodcut|ink\s*line)/i },
  { bucket: 'flat_graphic', re: /(?:波普|丝网印刷|美式复古.*漫|美漫|扁平|矢量|像素|16-bit|8-bit|平面设计|印刷海报|海报风|risograph|pop\s*art|vector|flat|pixel)/i },
  { bucket: 'painterly', re: /(?:油画|水彩|水墨|淡彩|写意|工笔|国画|丙烯|粉彩|浮世绘|厚涂|watercolor|oil\s*painting|ink\s*wash|ukiyo-e)/i },
  { bucket: 'photo', re: /(?:摄影|胶片|写实|抓拍|纪实|实拍|单反|相机|直闪|街头抓拍|photorealistic|realistic|photo)/i },
  { bucket: 'anime', re: /(?:赛璐璐|二次元|动漫|日漫|吉卜力|新海诚|赛博朋克|蒸汽波|q版|chibi|绘本|动画风|动漫风|anime|cyberpunk|ghibli)/i },
]

/**
 * 将画风或提示词文本归入 7 大画风桶之一；无法识别则返回 'default'。
 *
 * @param {string} [text='']
 * @returns {'photo'|'mixed_media'|'bw_comic'|'flat_graphic'|'clay_3d'|'painterly'|'anime'|'default'}
 */
export function classifyDrawStyleBucket(text = '') {
  const s = String(text == null ? '' : text).trim()
  if (!s) return 'default'
  const exact = DRAW_STYLE_CATALOG.find((item) => item.label === s)
  if (exact) return exact.bucket
  for (const rule of BUCKET_RULES) {
    if (rule.re.test(s)) return rule.bucket
  }
  return 'default'
}

// ---------- 2. 最近 N 次画风/场景记忆与复读惯性检测（纯函数）----------

const DRAW_THEME_RULES = [
  { tag: 'cyber_neon', re: /(?:赛博朋克|赛博|霓虹|数据流|算力机房|服务器机房|机房|未来城市|赛博都市|全息投影|科技感机房|cyberpunk|neon)/i },
  { tag: 'starry_rooftop', re: /(?:星空天台|天台.*烟花|璀璨星空|银河夜空)/i },
  { tag: 'cafe_study', re: /(?:咖啡馆|咖啡厅|奶茶店|温馨书桌|窗边书桌)/i },
  { tag: 'beach_sunset', re: /(?:海边落日|沙滩.*晚霞|夕阳海滩|日落海边)/i },
  { tag: 'campus_class', re: /(?:教室|操场|校园走廊|课桌)/i },
  { tag: 'night_street', re: /(?:雨夜街头|夜市|便利店门口|深夜街角)/i },
  { tag: 'kitchen_food', re: /(?:厨房|餐桌|火锅|大饭盆|干饭)/i },
]

/** 提取提示词中的高频场景/题材主题标签（去重数组）。 */
export function extractDrawThemeTags(text = '') {
  const s = String(text == null ? '' : text).trim()
  if (!s) return []
  const tags = []
  for (const rule of DRAW_THEME_RULES) {
    if (rule.re.test(s)) tags.push(rule.tag)
  }
  return tags
}

/** 构造单条画图历史指纹（纯 JSON，无副作用）。 */
export function buildDrawHistoryEntry({
  prompt = '',
  style = '',
  isRandom = false,
  userMessage = '',
  at = Date.now(),
} = {}) {
  const p = String(prompt == null ? '' : prompt).trim()
  const s = String(style == null ? '' : style).trim()
  const u = String(userMessage == null ? '' : userMessage).trim()
  const bucket = classifyDrawStyleBucket(s || p)
  const themes = extractDrawThemeTags(`${s} ${p}`)
  const userSpecifiedStyle = Boolean(
    u && (STRONG_EXPLICIT_STYLE_RE.test(u) || (s && u.toLowerCase().includes(s.toLowerCase()))),
  )
  const ts = Number(at)
  return {
    style: s,
    bucket,
    themes,
    isRandom: Boolean(isRandom),
    userSpecifiedStyle,
    at: Number.isFinite(ts) ? ts : Date.now(),
  }
}

/** 追加一条历史指纹并截断至最近 maxLen 条（不修改入参数组）。 */
export function pushDrawHistory(history = [], entry = null, maxLen = DRAW_HISTORY_MAX) {
  const cap = Number.isFinite(Number(maxLen)) ? Math.max(1, Math.min(20, Math.floor(Number(maxLen)))) : DRAW_HISTORY_MAX
  const list = Array.isArray(history) ? history.filter((x) => x && typeof x === 'object') : []
  if (!entry || typeof entry !== 'object') return list.slice(-cap)
  return [...list, entry].slice(-cap)
}

/**
 * 检测「AI 自填复读惯性」：
 * - 红线：只要用户原话（userMessage）显式点了该风格或该场景主题，100% 尊重用户，返回 repeated=false、shouldOverrideStyle=false。
 * - 当用户未点名风格/主题，而 AI 连续复读同风格大类或高频赛博霓虹模板时，返回结构化诊断用于：
 *   1) 在工具返回指引里注入破冰提示；
 *   2) 在启用 autoBreakInertia 时当场跨桶切新画风，打破长会话复读锁定。
 *
 * @param {{ prompt?: string, style?: string, userMessage?: string, recentHistory?: unknown[] }} [opts]
 */
export function detectDrawRepetitionInertia({
  prompt = '',
  style = '',
  userMessage = '',
  recentHistory = [],
} = {}) {
  const p = String(prompt == null ? '' : prompt).trim()
  const s = String(style == null ? '' : style).trim()
  const u = String(userMessage == null ? '' : userMessage).trim()
  const history = Array.isArray(recentHistory) ? recentHistory.filter((x) => x && typeof x === 'object') : []

  const userHasStrongStyle = Boolean(u && STRONG_EXPLICIT_STYLE_RE.test(u))
  const userNamedExplicitStyle = Boolean(u && s && u.toLowerCase().includes(s.toLowerCase()))
  const userThemes = extractDrawThemeTags(u)
  const currentThemes = extractDrawThemeTags(`${s} ${p}`)
  const unrequestedThemes = currentThemes.filter((t) => !userThemes.includes(t))

  // 用户原话明确点了画风（例如“再来一张赛博朋克”）：无条件豁免，绝不误伤
  if (userHasStrongStyle || userNamedExplicitStyle) {
    return {
      repeated: false,
      userRequested: true,
      shouldOverrideStyle: false,
      repeatedBucket: '',
      repeatedThemes: [],
      streak: 0,
      reason: '',
    }
  }

  // 用户虽然没写具体流派词，但明确点了本次全部主题词（例如“画个未来城市机房”）：豁免主题复读
  if (!history.length) {
    return {
      repeated: false,
      userRequested: false,
      shouldOverrideStyle: false,
      repeatedBucket: '',
      repeatedThemes: [],
      streak: 0,
      reason: '',
    }
  }

  const currentBucket = classifyDrawStyleBucket(s || p)
  let tailBucketStreak = 0
  if (currentBucket !== 'default') {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (String(history[i].bucket || '') === currentBucket) tailBucketStreak += 1
      else break
    }
  }
  const recent3 = history.slice(-3)
  const recent2 = history.slice(-2)
  const recent3BucketCount = currentBucket !== 'default'
    ? recent3.filter((h) => String(h.bucket || '') === currentBucket).length
    : 0

  const repeatedBucket = (currentBucket !== 'default' && (tailBucketStreak >= 1 || recent3BucketCount >= 2))
    ? currentBucket
    : ''

  const repeatedThemes = []
  for (const tag of unrequestedThemes) {
    if (tag === 'cyber_neon') {
      // 赛博/霓虹/算力机房是线上复读重灾区：近 2 次内出现过即触发警报
      if (recent2.some((h) => Array.isArray(h.themes) && h.themes.includes('cyber_neon'))) {
        repeatedThemes.push('cyber_neon')
      }
    } else {
      const hitRecent2 = recent2.filter((h) => Array.isArray(h.themes) && h.themes.includes(tag)).length
      const hitRecent3 = recent3.filter((h) => Array.isArray(h.themes) && h.themes.includes(tag)).length
      if (hitRecent2 >= 2 || hitRecent3 >= 2) {
        repeatedThemes.push(tag)
      }
    }
  }

  const repeated = Boolean(repeatedBucket || repeatedThemes.length > 0)
  const streak = repeatedBucket ? tailBucketStreak + 1 : (repeatedThemes.length ? 2 : 0)

  // 当场纠偏条件：用户未点名风格，且命中赛博霓虹复读、或同风格大类连击 >= 2（或近 3 轮已占 >= 2 次）
  const shouldOverrideStyle = Boolean(
    repeated && (
      repeatedThemes.includes('cyber_neon')
      || tailBucketStreak >= 1
      || recent3BucketCount >= 2
    ),
  )

  const reasons = []
  if (repeatedThemes.includes('cyber_neon')) reasons.push('连续复读赛博霓虹/机房场景')
  else if (repeatedThemes.length) reasons.push(`连续复读相似场景(${repeatedThemes.join(',')})`)
  if (repeatedBucket) reasons.push(`连续复用同类画风(${repeatedBucket})`)

  return {
    repeated,
    userRequested: false,
    shouldOverrideStyle,
    repeatedBucket,
    repeatedThemes,
    streak,
    reason: reasons.join('；'),
  }
}

/**
 * 生成给主模型的轻量破冰提示（附在 wx_draw 入队成功返回值里，严格不含内部技术词）。
 *
 * @param {{ repeated?: boolean, repeatedThemes?: string[], repeatedBucket?: string } | null} inertiaInfo
 * @param {{ inertiaBroken?: boolean, newStyle?: string }} [opts]
 * @returns {string}
 */
export function buildDrawDiversityHint(inertiaInfo, { inertiaBroken = false, newStyle = '' } = {}) {
  if (!inertiaBroken && !(inertiaInfo && inertiaInfo.repeated)) return ''
  const hasCyber = Boolean(inertiaInfo && Array.isArray(inertiaInfo.repeatedThemes) && inertiaInfo.repeatedThemes.includes('cyber_neon'))
  if (inertiaBroken) {
    const picked = String(newStyle || '').trim()
    return `；提醒：本群刚画过相近画风${hasCyber ? '或霓虹科幻场景' : ''}，本次已自动换用新视觉媒介${picked ? `（${picked}）` : ''}；下次调 wx_draw 请主动切换完全不同的画风、载体和环境，别沿用上一张设定`
  }
  return `；提醒：本群刚连续画过相近画风或场景${hasCyber ? '（别再默认塞赛博朋克/霓虹机房啦）' : ''}，下次调 wx_draw 请彻底换一种全新媒介与场景（如胶片抓拍、黑白漫、拍立得实物、黑板粉笔画或粘土微缩），不要沿用上一张设定`
}

// ---------- 3. 分桶避重随机抽签与提示词准备 ----------

/**
 * 若未显式传入 style 且 prompt 无明确具体流派词，则从 7 大类跨媒介画风池避重抽选一种。
 * 兼容红线：返回值严格仅包含 { style, isRandom } 两个键，确保既有 deepEqual 单测 100% 通过。
 *
 * @param {string} [prompt='']
 * @param {string} [explicitStyle='']
 * @param {{
 *   randFn?: () => number,
 *   mediaType?: string,
 *   userMessage?: string,
 *   recentHistory?: Array<{ style?: string, bucket?: string }>,
 *   avoidStyles?: string[],
 *   avoidBuckets?: string[],
 *   forcePick?: boolean,
 * }} [opts]
 * @returns {{ style: string, isRandom: boolean }}
 */
export function pickRandomDrawStyle(prompt = '', explicitStyle = '', opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const s = String(explicitStyle == null ? '' : explicitStyle).trim()
  const p = String(prompt == null ? '' : prompt).trim()
  const u = String(o.userMessage == null ? '' : o.userMessage).trim()

  if (!o.forcePick) {
    if (s) return { style: s, isRandom: false }
    if (p) {
      if (STRONG_EXPLICIT_STYLE_RE.test(p)) {
        return { style: '', isRandom: false }
      }
      // 仅含宽泛词（如“插画/Q版/二次元”）：仅当用户原话也点了该宽泛词时才跳过抽签；
      // 若用户未点（说明 AI 偷懒塞了个泛称），继续往下抽一种有鲜明媒介的新风格补足
      if (VAGUE_STYLE_ONLY_RE.test(p) && u && VAGUE_STYLE_ONLY_RE.test(u)) {
        return { style: '', isRandom: false }
      }
    }
  }

  const avoidChibi = EXPLICIT_ADULT_RE.test(p)
    || ADULT_SCENE_RE.test(p)
    || String(o.mediaType || '').trim().toLowerCase() === 'video'

  const baseCatalog = avoidChibi
    ? DRAW_STYLE_CATALOG.filter((item) => !item.isChibi && !/Q版/i.test(item.label))
    : DRAW_STYLE_CATALOG

  const history = Array.isArray(o.recentHistory) ? o.recentHistory.filter((x) => x && typeof x === 'object') : []
  const explicitAvoidStyles = new Set(
    (Array.isArray(o.avoidStyles) ? o.avoidStyles : []).map((x) => String(x || '').trim()).filter(Boolean),
  )
  const explicitAvoidBuckets = new Set(
    (Array.isArray(o.avoidBuckets) ? o.avoidBuckets : []).map((x) => String(x || '').trim()).filter(Boolean),
  )

  const recentStylesAll = new Set([...explicitAvoidStyles, ...history.map((h) => String(h.style || '').trim()).filter(Boolean)])
  const recentStyles3 = new Set([...explicitAvoidStyles, ...history.slice(-3).map((h) => String(h.style || '').trim()).filter(Boolean)])
  const lastStyle = history.length ? String(history[history.length - 1].style || '').trim() : ''

  const recentBuckets2 = new Set([
    ...explicitAvoidBuckets,
    ...history.slice(-2).map((h) => String(h.bucket || '').trim()).filter((b) => b && b !== 'default'),
  ])
  const recentBuckets1 = new Set([
    ...explicitAvoidBuckets,
    ...history.slice(-1).map((h) => String(h.bucket || '').trim()).filter((b) => b && b !== 'default'),
  ])

  // 4 级渐进避重回退池，保证永不为空且最大程度分散跨大类
  const level1 = baseCatalog.filter((item) => !recentStylesAll.has(item.label) && !recentBuckets2.has(item.bucket))
  const level2 = baseCatalog.filter((item) => !recentStyles3.has(item.label) && !recentBuckets1.has(item.bucket))
  const level3 = baseCatalog.filter((item) => !lastStyle || item.label !== lastStyle)
  const pool = level1.length ? level1 : (level2.length ? level2 : (level3.length ? level3 : baseCatalog))

  const randFn = typeof o.randFn === 'function' ? o.randFn : Math.random
  const raw = Number(randFn())
  const r = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0
  const idx = Math.floor(r * pool.length)
  const chosen = pool[idx] || pool[0]
  return { style: chosen ? chosen.label : DRAW_RANDOM_STYLES[0], isRandom: true }
}

/**
 * 基础格式与防路径校验 + 避重抽签 + 可选复读惯性破冰（纯函数，不改写 sanitizedPrompt 原文）。
 *
 * @param {string} prompt
 * @param {string} [style='']
 * @param {{
 *   mediaType?: string,
 *   userMessage?: string,
 *   recentHistory?: Array<{ style?: string, bucket?: string, themes?: string[] }>,
 *   avoidStyles?: string[],
 *   avoidBuckets?: string[],
 *   autoBreakInertia?: boolean,
 *   randFn?: () => number,
 * }} [opts]
 */
export function prepareDrawPrompt(prompt, style = '', opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const pRaw = String(prompt == null ? '' : prompt)
  const sRaw = String(style == null ? '' : style)
  const combinedRaw = sRaw ? `${pRaw} ${sRaw}` : pRaw

  if (LOCAL_PATH_RE.test(combinedRaw)) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      reason: '画图描述不能包含本地路径或文件协议',
      sanitizedPrompt: '',
      cleanedStyle: '',
    }
  }

  const cleanDisplay = (raw) => String(raw == null ? '' : raw)
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
  const cleanedPrompt = cleanDisplay(pRaw)
  const cleanedStyle = cleanDisplay(sRaw)

  if (!cleanedPrompt || cleanedPrompt.length < 2) {
    return {
      ok: false,
      code: 'INVALID_EMPTY',
      reason: '画图描述太短，请说明想画的具体画面',
      sanitizedPrompt: '',
      cleanedStyle: '',
    }
  }
  if (cleanedPrompt.length > 2000 || cleanedStyle.length > 150) {
    return {
      ok: false,
      code: 'INVALID_TOO_LONG',
      reason: '画图描述过长（上限 2000 字），请精简后再试',
      sanitizedPrompt: '',
      cleanedStyle: '',
    }
  }

  const recentHistory = Array.isArray(o.recentHistory) ? o.recentHistory : []
  const userMessage = String(o.userMessage == null ? '' : o.userMessage)
  const inertiaInfo = detectDrawRepetitionInertia({
    prompt: cleanedPrompt,
    style: cleanedStyle,
    userMessage,
    recentHistory,
  })

  let 风格选
  let inertiaBroken = false
  if (o.autoBreakInertia === true && inertiaInfo.shouldOverrideStyle) {
    // 二级破冰：用户未点名风格、AI 陷入复读惯性 → 保留原画面内容，强行跨桶抽全新媒介画风
    const extraAvoidBuckets = [
      ...(Array.isArray(o.avoidBuckets) ? o.avoidBuckets : []),
      ...(inertiaInfo.repeatedBucket ? [inertiaInfo.repeatedBucket] : []),
      'anime',
    ]
    风格选 = pickRandomDrawStyle(cleanedPrompt, '', {
      mediaType: o.mediaType,
      userMessage,
      recentHistory,
      avoidStyles: [...(Array.isArray(o.avoidStyles) ? o.avoidStyles : []), ...(cleanedStyle ? [cleanedStyle] : [])],
      avoidBuckets: extraAvoidBuckets,
      randFn: o.randFn,
      forcePick: true,
    })
    inertiaBroken = true
  } else {
    风格选 = pickRandomDrawStyle(cleanedPrompt, cleanedStyle, {
      mediaType: o.mediaType,
      userMessage,
      recentHistory,
      avoidStyles: o.avoidStyles,
      avoidBuckets: o.avoidBuckets,
      randFn: o.randFn,
    })
  }

  const finalBucket = classifyDrawStyleBucket(风格选.style || cleanedPrompt)
  return {
    ok: true,
    code: 'OK',
    sanitizedPrompt: cleanedPrompt,
    cleanedStyle: 风格选.style,
    randomStyle: 风格选.isRandom,
    styleBucket: finalBucket,
    inertiaBroken,
    inertiaInfo,
  }
}

// ---------- 4. 分桶画质尾缀与参考图跨媒介解耦指令 ----------

function inferAspectHint(promptText, styleText = '') {
  const combined = `${promptText || ''} ${styleText || ''}`
  if (/(?:9:16|16:9|1:1|3:4|4:3|竖幅|横幅|方图)/.test(combined)) return ''
  if (/(?:手机壁纸|竖屏|竖图|全身立绘)/.test(combined)) return '，9:16 竖幅构图'
  if (/(?:电脑壁纸|桌面壁纸|横屏|横图|宽屏|电影宽幅)/.test(combined)) return '，16:9 宽幅横构图'
  if (/(?:微信头像|当头像|头像)/.test(combined)) return '，1:1 居中特写构图'
  return ''
}

const LIGHTING_DETAIL_RE = /(?:光影|逆光|侧光|柔光|暖光|冷光|阳光|日光|月光|灯光|霓虹|轮廓光|丁达尔|反光|阴影|明暗|高光|自然光|闪光灯|直闪|漫射光|棚拍光|lighting|backlight|rim\s*light|shadow|sunlight|neon|flash)/i
const COMPOSITION_DETAIL_RE = /(?:构图|特写|半身|全身|全景|远景|近景|俯拍|仰拍|平视|广角|微距|景深|虚化|前景|背景|视角|分镜|镜头|鱼眼|过肩|窗框|移轴|摆拍|close-up|wide\s*shot|depth\s*of\s*field|bokeh|perspective|top-down|fisheye)/i
const TEXTURE_DETAIL_RE = /(?:细节|质感|纹理|材质|发丝|衣褶|笔触|毛发|水珠|颗粒|皮肤|精致|细腻|高清|4k|8k|纸纹|网点|油墨|粉笔|粘土|毛毡|相纸|胶片颗粒|texture|detailed|fabric|hair\s*strands|grain|halftone)/i
const MOTION_DETAIL_RE = /(?:运镜|推近|拉远|环绕|跟随|缓慢|飘动|摇曳|奔跑|转身|动作|连贯|camera\s*pan|zoom|slow\s*motion|dynamic)/i

const QUALITY_TAIL_BY_BUCKET = Object.freeze({
  photo: Object.freeze({
    composition: '自然抓拍构图，镜头视角与空间纵深真实克制',
    lighting: '自然环境光影真实，曝光与暗部层次克制自然',
    texture: '保留真实胶片颗粒与镜头原生肌理，杜绝塑料感与过度精修，无多余乱码文字',
  }),
  mixed_media: Object.freeze({
    composition: '主体与实物媒介载体边缘及周围物理环境自然融合',
    lighting: '贴合实物载体的真实自然环境光',
    texture: '突出相纸白边、纸纹油墨、粉笔颗粒或器物真实肌理，杜绝生硬抠图拼接感与多余乱码文字',
  }),
  bw_comic: Object.freeze({
    composition: '黑白构图张力明确，留白与墨块节奏清晰',
    lighting: '以纯粹黑白明暗反差、排线与网点塑造层次',
    texture: '墨线果断利落，纸面纤维与网点笔触纯正，无多余乱码文字',
  }),
  flat_graphic: Object.freeze({
    composition: '平面几何构图利落，主体剪影与色块对比鲜明',
    lighting: '保持扁平纯色块与利落硬边阴影，画面平整明快',
    texture: '图形边缘干净利落、配色克制有平面设计感，无多余乱码文字',
  }),
  clay_3d: Object.freeze({
    composition: '微缩场景视角自然，主体与微缩道具比例讨喜',
    lighting: '柔和棚拍漫射光，呈现真实微缩模型阴影',
    texture: '保留手工粘土指纹、哑光磨砂或毛毡纤维触感，拒绝平面二次元线稿，无多余乱码文字',
  }),
  painterly: Object.freeze({
    composition: '画面构图舒展有呼吸感，主次虚实呼应',
    lighting: '颜料冷暖色彩与明暗过渡自然柔和',
    texture: '保留清晰可见的手工笔触、水痕晕染或画布宣纸肌理，杜绝数码光滑精修感，无多余乱码文字',
  }),
  anime: Object.freeze({
    composition: '构图主次分明，镜头视角生动且空间层次清晰',
    lighting: '光影层次丰富，主光源方向明确且赛璐璐明暗干净利落',
    texture: '线条清爽、色彩通透有动画赛璐璐质感，无僵硬感与多余乱码文字',
  }),
  // 未命中具体异材质桶时保留默认档（兼容既有 test_draw_web.mjs#L228-230 断言，且去除强行堆砌“体积光/景深虚化/发丝”）
  default: Object.freeze({
    composition: '构图主次分明，前景、中景与背景空间层次自然',
    lighting: '光影层次丰富，主光源方向明确且环境反光协调',
    texture: '细节刻画饱满，材质纹理清晰自然，色彩通透有呼吸感，无僵硬感与多余乱码文字',
  }),
})

function buildDrawQualityTail(promptText, styleText = '', { mediaType = 'image', styleBucket = '' } = {}) {
  const promptOnly = String(promptText || '')
  const parts = []
  if (mediaType === 'video') {
    if (!MOTION_DETAIL_RE.test(promptOnly)) {
      parts.push('动作起承转合流畅自然，镜头运动平稳且发丝衣摆等物理微动态连贯')
    }
    if (!LIGHTING_DETAIL_RE.test(promptOnly)) {
      parts.push('光影与环境氛围随镜头角度自然流动')
    }
    parts.push('画面高清稳定无畸变闪烁')
    return parts.length ? `；${parts.join('，')}` : ''
  }

  const bucket = styleBucket || classifyDrawStyleBucket(styleText || promptOnly)
  const spec = QUALITY_TAIL_BY_BUCKET[bucket] || QUALITY_TAIL_BY_BUCKET.default
  if (!COMPOSITION_DETAIL_RE.test(promptOnly)) {
    parts.push(spec.composition)
  }
  if (!LIGHTING_DETAIL_RE.test(promptOnly)) {
    parts.push(spec.lighting)
  }
  if (!TEXTURE_DETAIL_RE.test(promptOnly)) {
    parts.push(spec.texture)
  }
  return parts.length ? `；${parts.join('，')}` : ''
}

/**
 * 带参考图 + 异材质/跨媒介画风时，显式解耦「角色辨识特征」与「整体渲染媒介」。
 * 仅作用于 image 模式且 bucket 属于非 anime / 非 default 的 6 大跨媒介桶。
 */
function buildRefStyleDecouplePart(bucket, refCount, mediaType) {
  if (mediaType !== 'image' || refCount <= 0) return ''
  if (bucket === 'photo') {
    return '；跨媒介转译：参考图仅保留角色核心辨识特征（发型、发色、瞳色、标志配饰或物种特征），整体彻底转译为真实世界摄影质感、真实人体与物体比例及自然光影，严禁停留在原二次元立绘画风'
  }
  if (bucket === 'mixed_media') {
    return '；跨媒介载体转译：参考图仅保留角色核心辨识特征（发型、发色、瞳色、标志配饰），整体笔触、材质、比例与载体完全按指定实物媒介（拍立得相片、报纸头条、黑板粉笔画或桌面微缩等）重新演绎并自然融入真实物理环境，严禁被参考图原画风锁定'
  }
  if (bucket === 'bw_comic' || bucket === 'flat_graphic' || bucket === 'clay_3d' || bucket === 'painterly') {
    return '；画风解耦：参考图仅保留角色核心辨识特征（发型、发色、瞳色、标志配饰或物种特征），整体线条笔触、材质肌理与比例必须完全按指定画风重新演绎，不要被参考图的原绘画风锁定'
  }
  return ''
}

export const MAX_DRAW_IMAGE_REFS = 10
export const MAX_DRAW_VIDEO_REFS = 3

export function getMaxDrawRefs(mediaType = 'image') {
  return String(mediaType || '').trim().toLowerCase() === 'video' ? MAX_DRAW_VIDEO_REFS : MAX_DRAW_IMAGE_REFS
}

export function buildDrawPromptInstruction(sanitizedPrompt, style = '', opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const p = String(sanitizedPrompt || '').replace(/\s+/g, ' ').trim()
  const s = String(style || '').replace(/\s+/g, ' ').trim()
  if (!p) return ''
  const mediaType = String(o.mediaType || 'image').trim().toLowerCase() === 'video' ? 'video' : 'image'
  const overrideInertialStyle = o.overrideInertialStyle === true && Boolean(s)
  const styleBucket = String(o.styleBucket || '').trim() || classifyDrawStyleBucket(s || p)

  const stylePart = s
    ? (overrideInertialStyle
        ? `，强制切换画风为：${s}（忽略描述中残留的旧画风标签，彻底按此新画风重新演绎）`
        : (!p.includes(s) ? `，画风：${s}` : ''))
    : ''
  const ratioPart = inferAspectHint(p, s)
  const refCount = Math.max(0, Math.min(getMaxDrawRefs(mediaType), Math.floor(Number(o.refCount) || 0)))
  const decouplePart = buildRefStyleDecouplePart(styleBucket, refCount, mediaType)
  const qualityTail = buildDrawQualityTail(p, s, { mediaType, styleBucket })

  const buildRefAnchor = () => {
    if (refCount <= 0) return ''
    const rawLabels = Array.isArray(o.refLabels) ? o.refLabels : []
    const labels = []
    for (let i = 0; i < refCount; i += 1) {
      labels.push(String(rawLabels[i] == null ? '' : rawLabels[i]).trim())
    }
    if (!labels.some(Boolean)) {
      return mediaType === 'video'
        ? `基于随附参考图（共 ${refCount} 张）自然生成连贯动作与新镜头：`
        : `基于随附参考图（共 ${refCount} 张）自然融入新动作与场景构图：`
    }
    const mapping = labels.map((label, i) => (
      label ? `图${i + 1}=「${label}」` : `图${i + 1}=附加参考`
    ))
    return mediaType === 'video'
      ? `参考图角色对应：${mapping.join('、')}（保持各自对应外貌特征并随镜头自然融入场景动态）：`
      : `参考图角色对应：${mapping.join('、')}（保持各自对应外貌特征并自然融入新动作、透视与场景光影）：`
  }

  const refAnchor = buildRefAnchor()
  if (mediaType === 'video') {
    if (refCount > 0) {
      return `请制作一段高清短视频（不要只回复文字或静态图），${refAnchor}${p}${stylePart}${ratioPart}${qualityTail}。`
    }
    return `请直接制作一段高清短视频（不要只回复文字或静态图）：${p}${stylePart}${ratioPart}${qualityTail}。`
  }
  if (refCount > 0) {
    return `请创作一张全新高清图片（不要只回复文字），${refAnchor}${p}${stylePart}${decouplePart}${ratioPart}${qualityTail}。`
  }
  return `请直接生成一张高清图片（不要只回复文字）：${p}${stylePart}${ratioPart}${qualityTail}。`
}


// ---------- 群友每日视频配额（纯函数，宿主零竞态门控）----------

/** 返回本机当地 YYYY-MM-DD 日期键。 */
export function getLocalDateKey(nowMs = Date.now()) {
  const n = Number(nowMs)
  const d = new Date(Number.isFinite(n) ? n : Date.now())
  const pad = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 归一化群友每日视频配额状态；跨天自动清零，不修改入参。 */
export function normalizeVideoQuotaState(raw, todayKey = getLocalDateKey()) {
  const key = String(todayKey || getLocalDateKey())
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  if (String(obj.date || '') !== key) {
    return { date: key, used: 0, records: [] }
  }
  const usedRaw = Number(obj.used)
  const used = Number.isFinite(usedRaw) && usedRaw > 0 ? Math.floor(usedRaw) : 0
  const records = Array.isArray(obj.records)
    ? obj.records.filter((r) => r && typeof r === 'object').slice(-30)
    : []
  return { date: key, used, records }
}

/**
 * 群友每日视频配额门控纯函数：主人不限次；群友把排队/执行中的群友视频也算进占位，防并发刷爆。
 * @param {{ isMaster?: boolean, quotaState?: any, inFlightGuestVideos?: number, dailyLimit?: number, todayKey?: string }} [opts]
 */
export function evaluateVideoQuotaGate({
  isMaster = false,
  quotaState = null,
  inFlightGuestVideos = 0,
  dailyLimit = 5,
  todayKey = getLocalDateKey(),
} = {}) {
  const limitRaw = Number(dailyLimit)
  const limit = Number.isFinite(limitRaw) ? Math.max(0, Math.min(50, Math.floor(limitRaw))) : 5
  if (isMaster) {
    return { allow: true, remaining: Infinity, used: 0, limit }
  }
  const state = normalizeVideoQuotaState(quotaState, todayKey)
  const used = Number(state.used) || 0
  const inFlight = Math.max(0, Math.floor(Number(inFlightGuestVideos) || 0))
  const effectiveUsed = used + inFlight
  if (limit <= 0 || effectiveUsed >= limit) {
    return { allow: false, code: 'VIDEO_QUOTA_EXCEEDED', remaining: 0, used, limit }
  }
  return { allow: true, code: 'OK', remaining: Math.max(0, limit - effectiveUsed - 1), used, limit }
}

/** 成功生成群友视频后扣减 1 次配额，返回新状态对象（不修改入参）。 */
export function consumeVideoQuota(quotaState, { todayKey = getLocalDateKey(), requester = '', chat = '', at = Date.now() } = {}) {
  const key = String(todayKey || getLocalDateKey())
  const base = normalizeVideoQuotaState(quotaState, key)
  const used = (Number(base.used) || 0) + 1
  const atNum = Number(at)
  const record = {
    at: Number.isFinite(atNum) ? atNum : Date.now(),
    requester: String(requester == null ? '' : requester).slice(0, 60),
    chat: String(chat == null ? '' : chat).slice(0, 80),
  }
  const records = [...base.records, record].slice(-30)
  return { date: key, used, records }
}

/**
 * 检测画图请求是否应优先选用 Q 版立绘（支持显式点名 + 分场合自动切换 + 同框防割裂）。
 * 纯函数。
 *
 * @param {{ prompt?: string, style?: string, userMessage?: string, mediaType?: string, hasAdultOnlyChar?: boolean }} [opts]
 * @returns {boolean}
 */
export function detectDrawChibiVariant({
  prompt = '',
  style = '',
  userMessage = '',
  mediaType = 'image',
  hasAdultOnlyChar = false,
} = {}) {
  const combined = `${String(userMessage == null ? '' : userMessage)}\n${String(prompt == null ? '' : prompt)}\n${String(style == null ? '' : style)}`
  if (EXPLICIT_ADULT_RE.test(combined)) return false
  if (EXPLICIT_CHIBI_RE.test(combined)) return true
  if (hasAdultOnlyChar) return false
  if (String(mediaType || '').trim().toLowerCase() === 'video') return false
  if (ADULT_SCENE_RE.test(combined)) return false
  if (CHIBI_SCENE_RE.test(combined)) return true
  return false
}

/**
 * 归一化客串 AI 角色参考库（可来自 cast.json 或直接数组）。
 * 纯函数。
 *
 * @param {unknown} raw
 * @returns {Array<{ id: string, personaId: string, name: string, aliases: string[], adultPath: string, chibiPath: string }>}
 */
export function normalizeDrawCastList(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (Array.isArray(raw.characters) ? raw.characters : (Array.isArray(raw.cast) ? raw.cast : []))
    : (Array.isArray(raw) ? raw : [])
  const out = []
  for (const item of src) {
    if (out.length >= 64) break
    if (!item || typeof item !== 'object') continue
    const pick = (...keys) => {
      for (const k of keys) {
        if (item[k] != null && String(item[k]).trim()) return String(item[k]).trim()
      }
      return ''
    }
    const name = pick('name', 'label', 'title', 'cnName')
    const id = pick('id', 'key', 'slug', 'name').toLowerCase()
    if (!id && !name) continue
    const personaId = pick('personaId', 'persona_id', 'persona')
    const adultPath = pick('adultPath', 'adult_path', 'adult', 'refImagePath', 'ref_image_path')
    const chibiPath = pick('chibiPath', 'chibi_path', 'chibi', 'qPath', 'q_path')
    const rawAliases = Array.isArray(item.aliases)
      ? item.aliases
      : (Array.isArray(item.alias) ? item.alias : [])
    const aliases = []
    for (const a of rawAliases) {
      const s = String(a == null ? '' : a).trim()
      if (s.length < 2) continue
      if (!aliases.includes(s)) aliases.push(s)
    }
    out.push({
      id,
      personaId,
      name: name || id,
      aliases,
      adultPath,
      chibiPath,
    })
  }
  return out
}

/**
 * 解析模型 / 宿主传入的参考图引用（纯函数）。
 * 兼容字符串（可用逗号/空白分隔多个）或数组，生图最多保留 10 个、生视频最多保留 3 个去重项：
 *   - `self` / `自画像` / `立绘` → 归一为 `self`
 *   - `[图#a1b2c3d4]` / `[表情包#a1b2c3d4]` / `#a1b2c3d4` / `a1b2c3d4` → 8 位小写十六进制
 *   - 人设 id / name / aliases（可带 `@` 或 `persona#` 前缀）→ 当前人设为 `self`，其他人设为 `persona:<id>`
 *   - 客串角色 id / name / aliases（可带 `@` 或 `cast#` 前缀）→ 有 personaId 归并人设句柄，否则 `cast:<id>`
 *   - 可选变体后缀 `#chibi` / `#adult`（如 `self#chibi` / `千问#chibi`）
 *   - 含路径特征（`/`、`\`、`:`、`file://`）直接返回错误标记
 *
 * @param {unknown} rawRefImages
 * @param {{ personas?: unknown[], currentPersonaId?: string, castChars?: unknown[], mediaType?: string, maxRefs?: number }} [opts]
 * @returns {{ ok: true, handles: string[] } | { ok: false, reason: string }}
 */
export function extractDrawRefHandles(rawRefImages, opts = {}) {
  const rawList = Array.isArray(rawRefImages)
    ? rawRefImages
    : (rawRefImages == null ? [] : String(rawRefImages).split(/[,，、\s]+/))
  const texts = []
  for (const item of rawList) {
    if (item == null) continue
    const s = typeof item === 'object'
      ? String((item && (item.handle ?? item.ref ?? item.value)) || '')
      : String(item)
    const clean = s.trim().replace(/^["'`]+|["'`]+$/g, '').trim()
    if (!clean) continue
    texts.push(clean)
  }

  const 含路径 = (s) => /[\\/:]/.test(s) || /file:\/\//i.test(s)
  for (const s of texts) {
    if (含路径(s)) {
      return { ok: false, reason: '参考图只能填短号或 self，不能传本地路径' }
    }
  }

  const maxRefs = Math.max(
    1,
    Math.min(MAX_DRAW_IMAGE_REFS, Math.floor(Number(opts && opts.maxRefs) || getMaxDrawRefs(opts && opts.mediaType))),
  )
  const handles = []
  const baseHandle = (h) => String(h || '').replace(/#(?:chibi|adult)$/i, '')
  const push = (h) => {
    if (!h) return
    if (handles.includes(h)) return
    const base = baseHandle(h)
    const existingIdx = handles.findIndex((x) => baseHandle(x) === base)
    if (existingIdx >= 0) {
      // 同一角色只保留一张：新句柄显式带变体而旧句柄没变体时，保留显式变体
      if (/#(?:chibi|adult)$/i.test(h) && !/#(?:chibi|adult)$/i.test(handles[existingIdx])) {
        handles[existingIdx] = h
      }
      return
    }
    if (handles.length >= maxRefs) return
    handles.push(h)
  }
  const personas = opts && Array.isArray(opts.personas) ? opts.personas : []
  const castChars = opts && Array.isArray(opts.castChars) ? opts.castChars : []
  const currentPersonaId = opts && opts.currentPersonaId != null
    ? String(opts.currentPersonaId).trim().toLowerCase()
    : ''
  for (const token of texts) {
    const parts = token.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean)
    for (const part of parts) {
      const vm = part.match(/^(.*?)(?:#(chibi|adult|q版))$/i)
      const variant = vm ? (vm[2].toLowerCase() === 'adult' ? 'adult' : 'chibi') : ''
      const core = vm ? vm[1].trim() : part
      const withVariant = (base) => base + (variant ? '#' + variant : '')
      if (/^(?:self|自画像|立绘)$/i.test(core)) {
        push(withVariant('self'))
        continue
      }
      const m = part.match(/^(?:[\[【]\s*(?:图|图片|表情包)\s*[#＃]\s*|[#＃])?([0-9a-fA-F]{8})(?:\s*[\]】])?$/)
      if (m) {
        push(m[1].toLowerCase())
        continue
      }
      let matchedPersona = false
      if (personas.length) {
        const key = core.replace(/^(?:persona#|@)/i, '').trim()
        if (key) {
          const low = key.toLowerCase()
          const 命中人设 = personas.find((p) => p && typeof p === 'object' && p.id != null && String(p.id).trim().toLowerCase() === low)
            || personas.find((p) => p && typeof p === 'object' && p.name != null && String(p.name).trim().toLowerCase() === low)
            || personas.find((p) => p && typeof p === 'object' && Array.isArray(p.aliases) && p.aliases.some((a) => String(a == null ? '' : a).trim().toLowerCase() === low))
          if (命中人设 && 命中人设.id != null && String(命中人设.id).trim()) {
            const id = String(命中人设.id).trim()
            if (currentPersonaId && id.toLowerCase() === currentPersonaId) push(withVariant('self'))
            else push(withVariant('persona:' + id))
            matchedPersona = true
          }
        }
      }
      if (matchedPersona) continue
      if (castChars.length) {
        const key = core.replace(/^(?:cast#|@)/i, '').trim()
        if (!key) continue
        const low = key.toLowerCase()
        const matched = castChars.find((c) => c && String(c.id == null ? '' : c.id).trim().toLowerCase() === low)
          || castChars.find((c) => c && String(c.name == null ? '' : c.name).trim().toLowerCase() === low)
          || castChars.find((c) => c && Array.isArray(c.aliases) && c.aliases.some((a) => String(a == null ? '' : a).trim().toLowerCase() === low))
        if (matched) {
          const pid = String(matched.personaId == null ? '' : matched.personaId).trim()
          if (pid) {
            if (currentPersonaId && pid.toLowerCase() === currentPersonaId) push(withVariant('self'))
            else push(withVariant('persona:' + pid))
          } else {
            const cid = String(matched.id == null ? '' : matched.id).trim().toLowerCase()
            if (cid) push(withVariant('cast:' + cid))
          }
        }
      }
    }
  }
  return { ok: true, handles }
}

/**
 * 判断 wx_draw 是否应自动兜底补全当前人设自画像参考图（self）。
 * 纯函数：调用方已传参考图、没有立绘、或用户明确拒绝参考图时不覆盖；
 * 仅在消息/提示词明确叫当前人设出镜（或 prompt 命中人设标识词）时返回 true。
 *
 * @param {{ existingHandles?: unknown[], hasSelfPortrait?: boolean, prompt?: string, userMessage?: string, persona?: unknown }} [opts]
 * @returns {boolean}
 */
export function shouldAutoAttachSelfRef({
  existingHandles = [],
  hasSelfPortrait = false,
  prompt = '',
  userMessage = '',
  persona = null,
} = {}) {
  if (Array.isArray(existingHandles) && existingHandles.length > 0) return false
  if (!hasSelfPortrait) return false

  const pText = String(prompt || '').trim()
  const uText = String(userMessage || '').trim()
  const combined = `${uText}\n${pText}`.trim()
  if (!combined) return false

  if (
    /(?:不要参考图|不用参考图|别带参考图|不带参考图|别用立绘|不要用立绘|不用立绘|纯文生图|自由发挥不用参考|重新设计形象)/.test(combined)
  ) {
    return false
  }

  const words = []
  const addWord = (v) => {
    const s = String(v == null ? '' : v).trim()
    if (s.length >= 2 && !words.includes(s)) words.push(s)
  }
  const p = persona && typeof persona === 'object' ? persona : null
  const pid = String((p && p.id) || '').trim()
  const personaText = p
    ? [p.id, p.name, ...(Array.isArray(p.aliases) ? p.aliases : []), ...(Array.isArray(p.mentionWords) ? p.mentionWords : [])]
        .map((x) => String(x == null ? '' : x))
        .join(' ')
    : ''
  if (p) addWord(p.name)
  if (pid === 'p1' || personaText.includes('鲸鱼')) {
    for (const w of ['小鲸鱼', '大肥鱼', '鲸鱼娘', '鲸鱼少女', 'deepseek娘']) addWord(w)
  } else if (pid === 'p2' || personaText.includes('基米奈')) {
    for (const w of ['基米奈', 'gemini娘', '星光猫娘', '猫娘基米奈']) addWord(w)
  } else if (p && Array.isArray(p.aliases)) {
    // 仅对自定义人设放开 aliases，避免 p1/p2 的泛化词（如 deepseek / gemini / 猫猫）误伤普通画图
    for (const a of p.aliases) addWord(a)
  }

  const 自称出镜 = /(?:自画像|画(?:一张|张|一个|个)?(?:你(?!的(?:猫|狗|宠物|朋友|房间))|自己|咱俩|我们|自画像)|你(?:拿|端|举|穿|拿盆|大战|出镜|的图))/
  const 用户叫人设 = 自称出镜.test(uText)
  const lowerPrompt = pText.toLowerCase()
  const prompt命名人设 = words.some((w) => lowerPrompt.includes(w.toLowerCase()))
  return Boolean(用户叫人设 || prompt命名人设)
}

/**
 * 解析 wx_draw 最终参考句柄：保留显式传入，按需补全当前人设（self）与其他关联人设（persona:<id>）。
 * 纯函数：不碰文件系统，人设是否具备立绘由调用方通过 hasPortrait 提供。
 *
 * @param {{ existingHandles?: unknown[], currentPersona?: unknown, allPersonas?: unknown[], castChars?: unknown[], prompt?: string, style?: string, userMessage?: string }} [opts]
 * @returns {{ handles: string[], preferChibi: boolean, autoAddedSelf: boolean, autoAddedPersonas: Array<{ id: string, name: string }>, autoAddedCast: Array<{ id: string, name: string }> }}
 */
export function resolveAutoDrawRefHandles({
  existingHandles = [],
  currentPersona = null,
  allPersonas = [],
  castChars = [],
  prompt = '',
  style = '',
  userMessage = '',
  mediaType = 'image',
  maxRefs: maxRefsOpt = 0,
} = {}) {
  const maxRefs = Math.max(1, Math.min(MAX_DRAW_IMAGE_REFS, Math.floor(Number(maxRefsOpt) || getMaxDrawRefs(mediaType))))
  const handles = Array.isArray(existingHandles) ? [...existingHandles] : []
  const combined = `${String(userMessage == null ? '' : userMessage)}\n${String(prompt == null ? '' : prompt)}`
  const 是视频 = String(mediaType || '').trim().toLowerCase() === 'video'
  if (
    /(?:不要参考图|不用参考图|别带参考图|不带参考图|别用立绘|不要用立绘|不用立绘|纯文生图|自由发挥不用参考|重新设计形象)/.test(combined)
  ) {
    const preferChibi = 是视频 ? false : detectDrawChibiVariant({ prompt, style, userMessage, mediaType })
    const 原句柄 = 是视频 ? handles.map((h) => String(h == null ? '' : h).replace(/#chibi$/i, '')) : handles
    return { handles: 原句柄, preferChibi, forceAdult: 是视频, autoAddedSelf: false, autoAddedPersonas: [], autoAddedCast: [] }
  }

  let autoAddedSelf = false
  const autoAddedPersonas = []
  const autoAddedCast = []
  const baseHandle = (h) => String(h == null ? '' : h).replace(/#(?:chibi|adult)$/i, '')
  const hasBase = (base) => handles.some((h) => baseHandle(h) === base)

  const currentId = currentPersona && currentPersona.id != null
    ? String(currentPersona.id).trim().toLowerCase()
    : ''
  const hasNonPersonaImage = handles.some((h) => (
    typeof h === 'string' && h !== 'self' && !h.startsWith('persona:') && !h.startsWith('cast:')
  ))
  const 自称出镜 = /(?:自画像|画(?:一张|张|一个|个)?(?:你(?!的(?:猫|狗|宠物|朋友|房间))|自己|咱俩|我们|自画像)|你(?:拿|端|举|穿|拿盆|大战|出镜|的图))/
  if (!hasBase('self') && handles.length < maxRefs) {
    const selfWanted = shouldAutoAttachSelfRef({
      existingHandles: [],
      hasSelfPortrait: Boolean(currentPersona && currentPersona.hasPortrait),
      prompt,
      userMessage,
      persona: currentPersona,
    })
    const allowWithSourceImage = !hasNonPersonaImage || 自称出镜.test(String(userMessage || ''))
    if (selfWanted && allowWithSourceImage) {
      handles.push('self')
      autoAddedSelf = true
    }
  }

  const lowerCombined = combined.toLowerCase()
  const list = Array.isArray(allPersonas) ? allPersonas : []
  for (const other of list) {
    if (!other || typeof other !== 'object' || !other.id || !other.hasPortrait) continue
    const otherId = String(other.id).trim()
    if (!otherId) continue
    if (currentId && otherId.toLowerCase() === currentId) continue
    const otherName = String(other.name == null ? '' : other.name).trim()
    let words = []
    if (otherId.toLowerCase() === 'p1' || otherName.includes('鲸鱼')) {
      words = ['小鲸鱼', '大肥鱼', '鲸鱼娘', '鲸鱼少女', 'deepseek娘', otherName]
    } else if (otherId.toLowerCase() === 'p2' || otherName.includes('基米奈')) {
      words = ['基米奈', 'gemini娘', '星光猫娘', 'gemini', otherName]
    } else {
      words = [otherName, ...(Array.isArray(other.aliases) ? other.aliases : [])]
    }
    const cleanWords = []
    for (const w of words) {
      const s = String(w == null ? '' : w).trim()
      if (s.length >= 2 && !cleanWords.includes(s)) cleanWords.push(s)
    }
    if (!cleanWords.length) continue
    const 命中 = cleanWords.some((w) => lowerCombined.includes(w.toLowerCase()))
    if (!命中) continue
    if (handles.length >= maxRefs) continue
    const handle = 'persona:' + otherId
    if (hasBase(handle)) continue
    handles.push(handle)
    autoAddedPersonas.push({ id: otherId, name: otherName })
  }

  const castList = Array.isArray(castChars) ? castChars : []
  for (const c of castList) {
    if (!c || typeof c !== 'object') continue
    if (c.personaId) continue
    if (!(c.hasAdult || c.hasChibi)) continue
    const cid = String(c.id == null ? '' : c.id).trim()
    if (!cid) continue
    const words = [cid, c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])]
      .map((w) => String(w == null ? '' : w).trim())
      .filter((w) => w.length >= 2)
    if (!words.length) continue
    const 命中 = words.some((w) => lowerCombined.includes(w.toLowerCase()))
    if (!命中) continue
    if (handles.length >= maxRefs) continue
    const castHandle = 'cast:' + cid
    if (hasBase(castHandle)) continue
    handles.push(castHandle)
    autoAddedCast.push({ id: cid, name: String(c.name == null ? '' : c.name).trim() || cid })
  }

  // 同框防割裂：若角色参考里有仅配了正比而没有 Q 版的角色（如豆包/混元/Seed 等），非显式点名 Q 版时统一用正比
  const hasAdultOnlyChar = handles.some((h) => {
    const base = baseHandle(h)
    if (base.startsWith('cast:')) {
      const cid = base.slice('cast:'.length).trim().toLowerCase()
      const c = castList.find((x) => x && String(x.id || '').trim().toLowerCase() === cid)
      return Boolean(c && c.hasAdult && !c.hasChibi)
    }
    if (base.startsWith('persona:')) {
      const pid = base.slice('persona:'.length).trim().toLowerCase()
      const p = list.find((x) => x && String(x.id || '').trim().toLowerCase() === pid)
      const c = castList.find((x) => x && x.personaId && String(x.personaId).trim().toLowerCase() === pid)
      return Boolean(p && p.hasPortrait && c && c.hasAdult && !c.hasChibi)
    }
    return false
  })
  const forceAdult = Boolean(hasAdultOnlyChar || 是视频)
  const preferChibi = forceAdult
    ? false
    : detectDrawChibiVariant({ prompt, style, userMessage, mediaType, hasAdultOnlyChar })
  const 最终句柄 = forceAdult
    ? (() => {
        const seen = new Set()
        const out = []
        for (const h of handles) {
          const s = String(h == null ? '' : h).replace(/#chibi$/i, '')
          const key = baseHandle(s)
          if (seen.has(key)) continue
          seen.add(key)
          out.push(s)
        }
        return out
      })()
    : handles

  return { handles: 最终句柄, preferChibi, forceAdult, autoAddedSelf, autoAddedPersonas, autoAddedCast }
}

/**
 * 生成提供给主对话模型（小鲸鱼 / 基米奈）的脱敏拒绝/异常指引。
 * 铁律：返回文案中绝对不出现 CDP / Gemini / 主号 / 风控 / 正则 / 审核 / 路径 等内部机制词。
 *
 * @param {string} code
 * @param {{ personaName?: string, position?: number }} [opts]
 * @returns {string}
 */
export function buildDrawRefusalGuidance(code, opts = {}) {
  const c = String(code || '').trim().toUpperCase()
  const who = String((opts && opts.personaName) || '').trim()
  const prefix = who ? `请保持「${who}」平时聊天的自然口吻，` : '请保持你平时聊天的自然口吻，'

  switch (c) {
    case 'DRAW_DISABLED':
      return `${prefix}随口说一句现在没开画图功能（暂时画不了），不要提任何后台配置细节。`
    case 'INVALID_EMPTY':
      return `${prefix}让对方说具体一点想画什么画面，再帮忙画。`
    case 'INVALID_TOO_LONG':
      return `${prefix}让对方把想画的画面说简短一点，再帮忙画。`
    case 'INVALID_PATH':
      return `${prefix}委婉拒绝这次画图请求（比如“这个题材画不了啦，换个正常点子吧”），绝对不要解释规则、原因或任何系统细节。`
    case 'AUTH_OR_CAPTCHA_REQUIRED':
      return `${prefix}自然说一句画板暂时卡住了、需要等主人回电脑前点一下确认才能继续画，不要暴露任何网页或账号细节。`
    case 'BROWSER_OFFLINE':
      return `${prefix}自然说一句画板现在没开着，等主人把画板打开了再画，不要提端口号或程序名。`
    case 'QUEUE_FULL':
      return `${prefix}告诉对方现在排队画的图有点多，稍等一会儿再喊你画。`
    case 'WEB_REFUSED':
      return `${prefix}自然说一句这张刚试着画没画出来，让对方换个描述或题材再试，不要提任何网页或系统细节。`
    case 'DRAW_TIMEOUT':
      return `${prefix}自然说一句这张画太久卡住了没出图，要不要换个简单点的描述再试一次。`
    case 'VIDEO_UNAVAILABLE':
      return `${prefix}自然说一句现在暂时做不了视频，让对方先换画图或者过会儿再试试，不要提任何网页或系统细节。`
    case 'VIDEO_TIMEOUT':
      return `${prefix}自然说一句这个视频做得有点久卡住了，让对方稍后再试一次或换个简单点的描述。`
    case 'VIDEO_QUOTA_EXCEEDED':
      return `${prefix}自然告诉大家今天群友视频额度 5 次已经用完，明天再来或让主人来喊，不要提任何后台或规则细节。`
    default:
      return `${prefix}随口说一句刚才没画成，过会儿再试试吧，不要透露任何内部报错信息。`
  }
}

// ---------- 外人画图情绪/态度门控（纯函数） ----------

/** 待哄台阶有效期：2 分钟（超时自动复原，绝不死锁） */
export const DRAW_BEG_TTL_MS = 2 * 60_000
/** 连续催画「手酸」观察窗：5 分钟 */
export const DRAW_GREEDY_COOLDOWN_MS = 5 * 60_000

/** 群聊/外人自主即兴画图冷却：8 分钟 */
export const AUTONOMOUS_DRAW_COOLDOWN_MS = 8 * 60 * 1000
/** 主人私聊自主即兴画图冷却：3 分钟 */
export const AUTONOMOUS_DRAW_MASTER_COOLDOWN_MS = 3 * 60 * 1000

/**
 * 自主即兴画图门控（纯函数）：防刷屏、视频拦截与队列让位。
 *
 * @param {Record<string, any>} [opts]
 * @returns {{ allow: boolean, code: string, cooldownMs?: number, remainingMs?: number, reason?: string }}
 */
export function evaluateAutonomousDrawGate(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  if (o.autonomous !== true) {
    return { allow: true, code: 'OK', cooldownMs: 0, remainingMs: 0 }
  }
  if (String(o.mediaType || 'image').toLowerCase() === 'video') {
    return {
      allow: false,
      code: 'AUTO_VIDEO_BLOCKED',
      reason: '自主即兴默认只画图片，做视频等主人或群友开口再做；现在直接用 wx_say 或 wx_meme 正常接话即可，不要再调 wx_draw。',
    }
  }
  if (Number(o.queueLength || 0) >= (Number(o.maxQueueForAutonomous) || 1)) {
    return {
      allow: false,
      code: 'AUTO_QUEUE_BUSY',
      reason: '当前画图队列正忙，自主即兴先让位；现在直接用 wx_say 或 wx_meme 正常接话即可，别提画图也别再调 wx_draw。',
    }
  }
  const cooldownMs = o.cooldownMs > 0
    ? Number(o.cooldownMs)
    : (o.isMaster ? AUTONOMOUS_DRAW_MASTER_COOLDOWN_MS : AUTONOMOUS_DRAW_COOLDOWN_MS)
  const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now()
  const lastAutonomousAt = Number(o.lastAutonomousAt) || 0
  if (lastAutonomousAt > 0 && nowMs - lastAutonomousAt >= 0 && nowMs - lastAutonomousAt < cooldownMs) {
    return {
      allow: false,
      code: 'AUTO_COOLDOWN',
      cooldownMs,
      remainingMs: cooldownMs - (nowMs - lastAutonomousAt),
      reason: '距离上次自主画图还不到冷却时间，先别连续刷图；现在直接用 wx_say 或 wx_meme 正常聊天即可，别提画图也别再调 wx_draw。',
    }
  }
  return { allow: true, code: 'OK', cooldownMs, remainingMs: 0 }
}

const SWEET_OR_BEGGING_RE = /(?:求求|求|拜托|麻烦|请|劳驾|大小姐|公主|天才|最厉害|最棒|最好看|最可爱|好不好|好吗|好呀|嘛|小鱼干|摸头|顺毛|哄|辛苦|谢谢|感谢|大佬|爸爸|姐姐|妹妹|乖|能不能|可不可以|可以吗|行不行|行吗|想看|好想看|试试|呜呜|贴贴|蹭蹭|可以.*?(?:吗|呢|呀|吧|\?|？))/u

/**
 * 识别画面请求里是否有明确礼貌 / 撒娇 / 友好商量 / 夸奖 / 投喂词。
 * 忽略常见 @ 提及与画图命令前缀；空文本返回 false。
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isSweetOrBeggingMessage(text) {
  let s = String(text == null ? '' : text).trim()
  if (!s) return false
  // 去掉开头的 @提及 与常见画图命令前缀，避免纯指令被误判成嘴甜
  s = s.replace(/^(?:\s*@[^\s]+)+\s*/u, '')
  s = s.replace(/^(?:\/draw|wx_draw|画图|帮我画|画一张图|画一张|画个|画图吧)\s*[:：]?\s*/iu, '')
  s = s.trim()
  if (!s) return false
  return SWEET_OR_BEGGING_RE.test(s)
}

/**
 * 解析不同人设 + 好感度（是否群里熟人）的画图傲娇拒画档位（纯函数）。
 * - p2 / 基米奈（猫娘千金）：普通路人 15%/35%，熟人仅 5%/18%，style='cat'
 * - p1 / 小鲸鱼（软萌女仆）：普通路人 5%/20%，熟人 0%/10%，style='whale'
 * - 其他未知人设：折中，style='default'
 *
 * @param {{ personaId?: string, personaName?: string, engine?: string, familiar?: boolean }} [opts]
 * @returns {{ normalRefuseRate: number, greedyRefuseRate: number, style: 'cat'|'whale'|'default' }}
 */
export function resolvePersonaDrawMoodProfile({ personaId = '', personaName = '', engine = '', familiar = false } = {}) {
  const pid = String(personaId || '').trim()
  const pname = String(personaName || '').trim()
  const eng = String(engine || '').trim().toLowerCase()
  const isFamiliar = familiar === true
  const isWhale = pid === 'p1' || (/鲸|dsh/i.test(pname) && eng !== 'agy')
  const isCat = pid === 'p2' || /基米|gemini|猫/i.test(pname) || eng === 'agy'
  if (isWhale) {
    return isFamiliar
      ? { normalRefuseRate: 0, greedyRefuseRate: 0.10, style: 'whale' }
      : { normalRefuseRate: 0.05, greedyRefuseRate: 0.20, style: 'whale' }
  }
  if (isCat) {
    return isFamiliar
      ? { normalRefuseRate: 0.05, greedyRefuseRate: 0.18, style: 'cat' }
      : { normalRefuseRate: 0.15, greedyRefuseRate: 0.35, style: 'cat' }
  }
  return isFamiliar
    ? { normalRefuseRate: 0.02, greedyRefuseRate: 0.12, style: 'default' }
    : { normalRefuseRate: 0.10, greedyRefuseRate: 0.25, style: 'default' }
}

/**
 * 生成「嘴上傲娇吐槽、手里照常画」的轻量演戏提示。
 *
 * @param {'cat'|'whale'|'default'} style
 * @param {string} [personaName='']
 * @param {boolean} [afterRefusal=false]
 */
export function buildDrawGrudgingPassHint(style = 'default', personaName = '', afterRefusal = false) {
  const who = String(personaName || '').trim()
  const prefix = who ? `保持「${who}」的自然口吻：` : ''
  if (afterRefusal) {
    if (style === 'cat') return `${prefix}嘴硬念叨一句“真拿你没办法，这回就破例勉强帮你画一次吧，下不为例喵”，顺坡下驴接下这单。`
    if (style === 'whale') return `${prefix}软萌嘀咕一句“好吧好吧，那就再帮你画这一次哦”，开开心心接下这单。`
    return `${prefix}嘴硬说一句“行吧，这次就勉强帮你画一下”，顺坡下驴接下这单。`
  }
  if (style === 'cat') return `${prefix}回“正在画”时可带点傲娇小傲气（如“哼，看在今天心情不错就勉强给你画一张吧~”）。`
  if (style === 'whale') return `${prefix}回“正在画”时可带点软萌小得意（如“交给我吧，马上给你画得漂漂亮亮的~”）。`
  return `${prefix}回“正在画”时可自然带点小傲娇或小俏皮语气。`
}

/**
 * 画图情绪/态度/傲娇门控（纯函数，方案 B：好感度分级 + 最多拦 1 次台阶 + 嘴硬心软）。
 *
 * @param {Record<string, any>} [opts]
 * @returns {{ allow: boolean, code: string, style: string, setPendingBeg: boolean, clearPendingBeg: boolean, grudgingHint?: string, reason?: string }}
 */
export function evaluateDrawMoodGate(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const profile = resolvePersonaDrawMoodProfile({
    personaId: o.personaId || '',
    personaName: o.personaName || '',
    engine: o.engine || '',
    familiar: o.familiar === true,
  })
  const style = profile.style
  // 1. 主人秒过
  if (o.isMaster === true) {
    return { allow: true, code: 'OK', style, setPendingBeg: false, clearPendingBeg: false }
  }

  const mood = String(o.mood || 'normal').trim().toLowerCase()
  const moodReason = String(o.moodReason || '').trim()

  // 2. 冷处理直接拒画
  if (mood === 'cold') {
    return {
      allow: false,
      code: 'MOOD_COLD',
      style,
      setPendingBeg: false,
      clearPendingBeg: false,
      reason: moodReason || '处于冷处理期',
    }
  }

  // 3. 闹别扭/记仇直接拒画，必须先哄到 [消气]
  if (mood === 'annoyed') {
    return {
      allow: false,
      code: 'MOOD_ANNOYED',
      style,
      setPendingBeg: false,
      clearPendingBeg: false,
      reason: moodReason || '还在记仇闹别扭',
    }
  }

  // 2.5 自主即兴画图：她自己灵机一动想画，跳过随机傲娇/陌生人拿乔，直接放行
  if (o.autonomous === true) {
    return { allow: true, code: 'AUTONOMOUS_PASS', style, setPendingBeg: false, clearPendingBeg: false }
  }

  const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now()
  const pendingBegAt = Number.isFinite(Number(o.pendingBegAt)) ? Number(o.pendingBegAt) : 0
  const lastSuccessAt = Number.isFinite(Number(o.lastSuccessAt)) ? Number(o.lastSuccessAt) : 0
  const randFn = typeof o.randFn === 'function' ? o.randFn : Math.random
  const roll = () => {
    const v = Number(randFn())
    return Number.isFinite(v) ? v : 1
  }

  // 4. 判定是否嘴甜/礼貌商量
  const sweet = isSweetOrBeggingMessage(o.userMessage) || isSweetOrBeggingMessage(o.rawPrompt)

  // 5. 待哄台阶期内（最多只拦 1 次）：嘴甜立即解锁，普通再喊也顺坡下驴「嘴硬心软」放行
  if (pendingBegAt > 0 && nowMs - pendingBegAt <= DRAW_BEG_TTL_MS) {
    if (sweet) {
      return { allow: true, code: 'BEG_UNLOCKED', style, setPendingBeg: false, clearPendingBeg: true }
    }
    return {
      allow: true,
      code: 'TSUNDERE_RELUCTANT_PASS',
      style,
      setPendingBeg: false,
      clearPendingBeg: true,
      grudgingHint: buildDrawGrudgingPassHint(style, o.personaName || '', true),
    }
  }

  // 6. 本来就嘴甜或有礼貌商量：直接放行
  if (sweet) {
    return {
      allow: true,
      code: 'SWEET_PASS',
      style,
      setPendingBeg: false,
      clearPendingBeg: pendingBegAt > 0,
    }
  }

  // 7. 5 分钟内连续催画：小概率手酸拒一次
  if (lastSuccessAt > 0 && nowMs - lastSuccessAt <= DRAW_GREEDY_COOLDOWN_MS) {
    if (roll() < profile.greedyRefuseRate) {
      return {
        allow: false,
        code: 'TSUNDERE_COOLDOWN',
        style,
        setPendingBeg: true,
        clearPendingBeg: false,
        reason: '刚画完一张又来催，小傲娇一下',
      }
    }
  }

  // 8. 普通硬邦邦命令：仅小概率拿乔拦一次
  if (roll() < profile.normalRefuseRate) {
    return {
      allow: false,
      code: 'TSUNDERE_NEED_BEG',
      style,
      setPendingBeg: true,
      clearPendingBeg: false,
      reason: '态度太生硬，小傲娇拿乔一次',
    }
  }

  // 9. 默认放行（猫系或小概率附上「嘴硬心软」语气提示，不拦画图）
  const grudgingHint = style === 'cat' || roll() < 0.25
    ? buildDrawGrudgingPassHint(style, o.personaName || '', false)
    : ''
  return {
    allow: true,
    code: 'OK',
    style,
    setPendingBeg: false,
    clearPendingBeg: pendingBegAt > 0,
    ...(grudgingHint ? { grudgingHint } : {}),
  }
}

const MOOD_GUIDANCE_FORBIDDEN_RE = /(概率|随机|冷却|状态机|pendingBeg|人物卡|情绪档|代码)/gi

/**
 * 生成给主模型当场演出来的拒画指引。
 * 铁律：严禁出现概率/随机/冷却/状态机/pendingBeg/人物卡/情绪档/代码等内部技术词。
 *
 * @param {string} code
 * @param {{ style?: string, personaName?: string, moodReason?: string }} [opts]
 * @returns {string}
 */
export function buildDrawMoodRefusalGuidance(code, { style = 'default', personaName = '', moodReason = '' } = {}) {
  const c = String(code || '').trim().toUpperCase()
  const who = String(personaName || '').trim()
  const prefix = who ? `请保持「${who}」平时聊天的自然口吻，` : '请保持你平时聊天的自然口吻，'
  const st = String(style || '').trim().toLowerCase() === 'cat'
    ? 'cat'
    : (String(style || '').trim().toLowerCase() === 'whale' ? 'whale' : 'default')
  const hint = String(moodReason || '').replace(MOOD_GUIDANCE_FORBIDDEN_RE, '').trim().slice(0, 40)

  if (c === 'MOOD_COLD') {
    if (st === 'cat') return `${prefix}直接冷着脸、高冷地简短拒画，完全不接对方画图的要求，也不要解释原因。`
    if (st === 'whale') return `${prefix}委屈地瘪瘪嘴、不太想搭理，简短拒画，不接对方画图的要求，也不要解释原因。`
    return `${prefix}冷淡地简短拒画，不接对方画图的要求，也不要解释原因。`
  }

  if (c === 'MOOD_ANNOYED') {
    const base = st === 'cat'
      ? `${prefix}还端着傲娇千金的架子闹小别扭、记着仇，明确说现在不想画，除非对方先诚恳道歉、好好哄你到消气，否则先不松口。`
      : st === 'whale'
        ? `${prefix}还委屈地鼓着脸闹小别扭、记着仇，明确说现在不想画，除非对方先诚恳道歉、好好哄你到消气，否则先不松口。`
        : `${prefix}还在闹小别扭、记着仇，明确说现在不想画，除非对方先诚恳道歉、好好哄你到消气，否则先不松口。`
    return hint ? `${base}（心里记着的缘由仅供语气参考：${hint}）` : base
  }

  if (c === 'TSUNDERE_NEED_BEG' || c === 'TSUNDERE_STILL_WAITING') {
    if (st === 'cat') {
      return `${prefix}以基米奈那股傲慢大小姐的傲娇劲儿故意拿乔拒画：嘴上嫌弃对方态度硬邦邦、使唤本喵，暗示“嘴甜夸我两句 / 求求本小姐 / 给颗小鱼干再考虑”，留个台阶等对方哄。`
    }
    if (st === 'whale') {
      return `${prefix}以小鲸鱼的软萌撒娇劲儿故意鼓脸拒画：说小鲸鱼才不是随便呼来喝去的打工鱼，要对方摸摸大尾巴、喊声好鲸鲸哄两句才给画。`
    }
    return `${prefix}故意拿乔拒绝画图，暗示对方嘴甜夸你两句、好好求你一下再考虑。`
  }

  if (c === 'TSUNDERE_COOLDOWN') {
    if (st === 'cat') {
      return `${prefix}以基米奈傲娇千金的口气埋怨对方刚画完没多久又来催，傲娇地喊手酸、算力很贵的，要对方再认真夸两句、求一求才勉强答应画下一张。`
    }
    if (st === 'whale') {
      return `${prefix}以小鲸鱼的软萌口气软软抱怨刚画完不久又来讨图，喊小手酸酸的、要喘口气，哄两句摸摸头才接着干活。`
    }
    return `${prefix}抱怨刚画完没多久又来催，喊手酸要歇口气，哄两句再考虑画下一张。`
  }

  return `${prefix}自然拒绝这次画图请求，不要解释原因。`
}

/**
 * 后台异步失败时，决定发往群聊/私聊的极简口语兜底（避免群友干等）。
 * 同样严格脱敏，不含任何内部技术词。
 *
 * @param {string} code
 * @returns {string}
 */
export function formatDrawAsyncFallbackText(code) {
  const c = String(code || '').trim().toUpperCase()
  switch (c) {
    case 'WEB_REFUSED':
      return '这张刚试着画没画出来，换个说法试试吧'
    case 'DRAW_TIMEOUT':
      return '刚刚那张画太久卡住了，没出成图，要不换个简单点儿的再画'
    case 'AUTH_OR_CAPTCHA_REQUIRED':
      return '画板临时卡住了，得等主人回来点一下确认再继续画'
    case 'BROWSER_OFFLINE':
      return '画板好像掉线了，先等主人重开一下再画'
    case 'VIDEO_UNAVAILABLE':
      return '现在暂时做不了视频，先画图或者过会儿再试试吧'
    case 'VIDEO_TIMEOUT':
      return '这个视频做得有点久卡住了，没出成，要不换个简单点的再试试'
    case 'VIDEO_QUOTA_EXCEEDED':
      return '今天群友视频额度 5 次已经用完啦，明天再来或者让主人来喊吧'
    default:
      return '刚刚那张没画成功，稍后再试试吧'
  }
}
