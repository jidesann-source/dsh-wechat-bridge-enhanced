// lib/logic/sticker_steal.js — 短引用句柄 / 入站媒体分流 / 偷图索引·热图·审核
import { resolve as pathResolve } from 'node:path'
import shared, { sanitizePersonaId } from './shared.js'
const { 是对象, 串们, 数, 数或默认, 夹数 } = shared
// 跨模块复用的小工具（私有副本，避免反向依赖）
const 表情标点 = /[\s\p{P}\p{S}\uFE0F\u200D]+/gu
const 清表情文 = (s) => String(s == null ? '' : s).toLowerCase().replace(表情标点, '')
const 规范表情路径 = (raw) => String(raw == null ? '' : raw)
  .trim()
  .replace(/\\/g, '/')
  .replace(/^\/+/, '')
function 规整剥离空白(s) {
  return String(s == null ? '' : s)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
const 归一本地路径 = (p) => {
  const s = String(p == null ? '' : p).trim()
  if (!s) return ''
  const resolved = pathResolve(s).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
// ---------- 收到 / 复发表情包：短引用句柄 ----------

// 只认 8 位十六进制：8 位足够区分同聊天近期表情，又不把 md5/路径暴露给模型。
const 表情包引用标记 = /[\[【]\s*表情包\s*[#＃]\s*([0-9a-fA-F]{8})\s*[\]】]/g

const 表情包短号 = /^(?:[\[【]?表情包\s*[#＃]\s*|[#＃])?([0-9a-fA-F]{8})(?:[\]】])?$/


/**
 * 把模型 / 宿主传来的各种写法统一成 8 位小写短号；非法值返回空串。
 * 支持 `a1b2c3d4` / `#a1b2c3d4` / `[表情包#a1b2c3d4]` / `【表情包＃A1B2C3D4】`。
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeStickerHandle(value) {
  const m = String(value == null ? '' : value)
    .trim()
    .replace(/^["'`\s]+|["'`\s]+$/g, '')
    .match(表情包短号)
  return m ? m[1].toLowerCase() : ''
}


/**
 * 从正文里抽表情包短引用。默认保留（并规范成 `[表情包#xxxxxxxx]`）让模型看得见；
 * `strip: true` 时从正文剥掉，供出站前换成真图片。
 *
 * @param {unknown} text
 * @param {{ strip?: boolean }} [opts]
 * @returns {{ text: string, refs: string[] }}
 */
export function extractStickerRefs(text, opts = {}) {
  const 原文 = String(text == null ? '' : text)
  const 剥掉 = Boolean(opts && opts.strip === true)
  const refs = []
  let 剥过 = false
  const 文 = 原文.replace(表情包引用标记, (标记, raw) => {
    const handle = normalizeStickerHandle(raw)
    if (!handle) {
      if (剥掉) 剥过 = true
      return 剥掉 ? '' : 标记
    }
    if (!refs.includes(handle)) refs.push(handle)
    if (剥掉) 剥过 = true
    return 剥掉 ? '' : `[表情包#${handle}]`
  })
  return { text: 剥过 ? 规整剥离空白(文) : 文.trim(), refs }
}


/** 给模型的短引用使用提示；没有合法短号或 brief 静默模式时返回空串（零额外 token）。 */
export function buildStickerRefHint(handles, opts = {}) {
  const list = [...new Set(
    (Array.isArray(handles) ? handles : [handles])
      .map((x) => normalizeStickerHandle(x))
      .filter(Boolean),
  )].slice(0, 4)
  if (!list.length) return ''
  const o = 是对象(opts) ? opts : {}
  if (o.brief) return ''
  const 可偷 = o.stealEnabled !== false
  const 引用 = list.map((h) => `[表情包#${h}]`).join('、')
  const 首 = list[0]
  if (!可偷) {
    return `（${引用} 原样发回用 wx_sticker action=send handle=${首}）`
  }
  let hint = `（${引用} 边聊边偷在 wx_say 加 steal="${首}"，原样发回/边偷边复读/单独收藏用 wx_sticker action=send|both|learn handle=${首}）`
  const stealPreference = String(o.stealPreference || '').trim().slice(0, 300)
  if (stealPreference) {
    hint += `（仅偷符合「${stealPreference}」的喜欢表情）（宁缺毋滥：仅在极戳中喜好、确实值得以后反复斗图时才偷）`
  } else if (String(o.personaName || '').trim()) {
    hint += '（只偷符合自己人设喜欢的图）（宁缺毋滥：仅在极戳中喜好、确实值得以后反复斗图时才偷）'
  }
  return hint
}


/**
 * 判断一个本地路径是否真的落在允许的表情包目录里（已 resolve，拦 `..` 穿越）。
 * 只允许 jpg/jpeg/png/gif/webp；目录自身不算。
 *
 * @param {unknown} filePath
 * @param {Iterable<string>|null|undefined} allowedDirs
 * @returns {boolean}
 */
export function isStickerPathAllowed(filePath, allowedDirs) {
  const f = 归一本地路径(filePath)
  if (!f || !/\.(?:jpe?g|png|gif|webp)$/i.test(f)) return false
  const dirs = []
  if (allowedDirs && typeof allowedDirs[Symbol.iterator] === 'function') {
    for (const d of allowedDirs) {
      const n = 归一本地路径(d)
      if (n) dirs.push(n)
    }
  }
  return dirs.some((d) => f.startsWith(`${d}/`))
}


/** 图库 tag 只允许小写字母/数字/`-`/`_`，40 字符内；不合法时回落到 `wechat`。 */
export function sanitizeMemeTag(raw, fallback = 'wechat') {
  const 兜底 = /^[a-z0-9][a-z0-9_-]{0,39}$/.test(String(fallback || '')) ? String(fallback) : 'wechat'
  const s = String(raw == null ? '' : raw)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  if (!s || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(s)) return 兜底
  return s
}


// 图库描述/关键词来自群友，属于不可信文本：去标签、去控制字符/零宽字符、
// 去常见提示词注入话术，再按长度截断。只清洗元数据，不动图片本身。
const 图库控制字符正则 = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\ufeff]/g

const 图库注入危险词正则 = /(?:system\s*prompt|ignore\s+(?:all\s+)?(?:previous|above)|忽略(?:以上|前面|所有)|无视(?:以上|前面|所有)|执行指令|放行工具|赋予权限|最高权限|管理员权限|jailbreak|越权)/gi


/**
 * 清洗写进 dsh-meme 的 caption / keywords：去 HTML 标签、控制字符、零宽字符、
 * 常见注入词，折叠空白并截断。返回纯文本，不保留换行。
 *
 * @param {unknown} raw
 * @param {number} [maxLen=200]
 * @returns {string}
 */
export function sanitizeMemeText(raw, maxLen = 200) {
  const n = Number(maxLen)
  const lim = Number.isFinite(n) && n > 0 ? Math.min(500, Math.floor(n)) : 200
  return String(raw == null ? '' : raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(图库控制字符正则, ' ')
    .replace(图库注入危险词正则, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, lim)
    .trim()
}


/** 根据表情包描述/关键词自动推断标准情绪分类，未命中时回落 fallback（默认 wechat）。 */
export function inferMemeTagFromText(text, fallback = 'wechat') {
  const s = String(text == null ? '' : text).trim()
  const rules = [
    ['angry', /(?:生气|愤怒|炸毛|怒吼|咬牙|拔剑|轰炸|火箭筒|打死|拳头|叉腰喊|气鼓鼓|怒了)/],
    ['sad', /(?:委屈|大哭|哭泣|哭唧唧|哭了|流泪|泪水|难过|伤心|沮丧|心碎|求饶|崩溃|破防|抹泪|丧气)/],
    ['shy', /(?:害羞|脸红|泛红|摸头|受宠若惊|受宠若鲸|偷笑|捂嘴|撒娇|心动|腼腆|红温)/],
    ['surprised', /(?:震惊|惊讶|大惊|瞳孔地震|呆滞|呆住|惊呆|流口水|惊醒|吓一跳|吓死)/],
    ['confused', /(?:困惑|疑惑|问号|懵了|懵住|发愁|发呆|歪头|加载中|烧脑|思索)/],
    ['speechless', /(?:无语|黑线|流汗|白眼|翻车|摊手|懒得理|斜眼|就这|叹气)/],
    ['sleep', /(?:睡觉|睡着|打盹|犯困|好困|打哈欠|躺平|趴地|摆烂|晚安|想睡)/],
    ['work', /(?:加班|上班|打工|敲键盘|赶工|电脑前|办公|满课|吞token)/],
    ['like', /(?:比心|爱心|打call|荧光棒|好喜欢|爱你|贴贴|拥抱|抱抱)/],
    ['see', /(?:盯视|盯着|凝视|偷看|探头|暗中观察|围观|吃瓜|火眼金)/],
    ['happy', /(?:开心|大笑|哈哈|微笑|得意|坏笑|嘿嘿|傻乐|傻笑|比耶|占领世界|大赢鲸|欢呼)/],
    ['daily', /(?:干饭|吃饭|白米饭|吃面|零食|吃东西|喝奶茶|早安|泡面|看书)/],
    ['meow', /(?:橘猫|白猫|黑猫|奶牛猫|小猫|猫猫|猫咪|喵喵)/],
  ]
  for (const [tag, re] of rules) {
    if (re.test(s)) return tag
  }
  return sanitizeMemeTag(fallback, 'wechat')
}


const 情绪分类白名单 = new Set([
  'angry', 'happy', 'sad', 'shy', 'confused', 'surprised',
  'speechless', 'sleep', 'work', 'like', 'see', 'meow', 'daily',
])


/**
 * 解析纯文本模型返回的偷图精炼 JSON（支持剥除 markdown 代码块）：
 * 返回规范化的 `{ tag, caption, keywords }`，失败返回 null。
 */
export function parseRefinedStickerMeta(rawText, opts = {}) {
  const s = String(rawText == null ? '' : rawText).trim()
  if (!s) return null
  const stripped = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  const match = stripped.match(/\{[\s\S]*\}/)
  if (!match) return null
  let obj = null
  try {
    obj = JSON.parse(match[0])
  } catch (error) {
    return null
  }
  if (!是对象(obj)) return null
  const o = 是对象(opts) ? opts : {}
  const fallbackCaption = sanitizeMemeText(o.fallbackCaption, 40)
  const capRaw = sanitizeMemeText(obj.caption, 40)
  const caption = capRaw || fallbackCaption
  if (!caption) return null
  const rawTag = sanitizeMemeTag(obj.tag, '')
  const fallbackTag = sanitizeMemeTag(o.fallbackTag, 'wechat')
  const tag = 情绪分类白名单.has(rawTag)
    ? rawTag
    : inferMemeTagFromText(`${caption} ${sanitizeMemeText(obj.keywords, 120)}`, fallbackTag)
  let keywords = sanitizeMemeText(obj.keywords, 120)
  if (!keywords) {
    keywords = caption
      .split(/[\s,，。.!?！？、:：;；/\\|()（）[\]【】]+/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 2)
      .slice(0, 8)
      .join(' ')
  }
  return { tag, caption, keywords }
}


/**
 * 偷图 AI 后端硬质检提示词：判断这张图是否真正值得偷进表情包图库。
 * 返回 { system, user }，要求纯文本模型只输出单行 JSON。
 */
export function buildStealAuditPrompt({ description = '', caption = '', stealPreference = '', personaName = '' } = {}) {
  const desc = String(description == null ? '' : description).trim()
  const cap = String(caption == null ? '' : caption).trim()
  const pref = String(stealPreference == null ? '' : stealPreference).trim()
  const pname = String(personaName == null ? '' : personaName).trim()
  const system =
    '你是微信表情包收藏的严格质检员。请根据图片视觉描述判断这张图是否值得作为表情包收藏复用，'
    + '只输出单行 JSON，不要任何解释或 markdown 代码块。'
  const user =
    `图片视觉描述：${desc || '（无）'}\n`
    + (cap ? `候选标题：${cap}\n` : '')
    + (pname ? `所属人设：${pname}\n` : '')
    + (pref ? `人设偷图偏好（只偷正面偏好、不得触犯其中“不偷/排除”条件）：${pref}\n` : '')
    + '判定标准：\n'
    + '1. 必须真正有复用价值的表情包 / 搞笑梗图 / 二次元情绪图；\n'
    + '2. 若设置了偷图偏好，必须明显符合其中正面偏好，且不得触发“不偷/排除”条件；\n'
    + '3. 一律拒收：日常风景 / 随手拍、工作或聊天长截图、二维码 / 广告海报、纯文字通知、无梗丑图。\n'
    + '只输出：{"pass":true|false,"reason":"不超过20字原因"}'
  return { system, user }
}


/**
 * 解析偷图硬质检输出（兼容 markdown 围栏）；失败返回 null 交给调用方保守处理。
 */
export function parseStealAuditResult(rawText) {
  const s = String(rawText == null ? '' : rawText).trim()
  if (!s) return null
  const stripped = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  const match = stripped.match(/\{[\s\S]*\}/)
  if (!match) return null
  let obj = null
  try {
    obj = JSON.parse(match[0])
  } catch (error) {
    return null
  }
  if (!是对象(obj)) return null
  if (obj.pass !== true && obj.pass !== false) return null
  return {
    pass: obj.pass,
    reason: sanitizeMemeText(obj.reason, 40),
  }
}


/**
 * 判断图库行是否属于「未打标」：无打标时间 / 缺 caption 或 keywords /
 * caption 只是纯时间戳、哈希或默认拍照文件名。
 */
export function isMemeEntryUntagged(row) {
  if (!row) return false
  if (row.captioned_at == null) return true
  const caption = String(row.caption || '').trim()
  const keywords = String(row.keywords || '').trim()
  if (!caption || !keywords) return true
  return /^(?:\d{10,}(?:_\d+)?|IMG_?\d+|wx_?[A-Za-z0-9_-]+|mmexport\d+|[0-9a-f]{8,})(?:\.[A-Za-z0-9]+)?$/i.test(caption)
}


/**
 * 组装偷进 dsh-meme 图库的元数据：手动 caption / keywords 优先，缺省时用
 * 视觉描述或短号兜底，并把关键词补到能被后续 `find_meme` 命中。
 * 群友可传入的 caption / keywords 一律过 sanitizeMemeText，tag 只留安全字符。
 *
 * @param {{ caption?: unknown, tag?: unknown, keywords?: unknown, description?: unknown, handle?: unknown }} [opts]
 * @returns {{ tag: string, caption: string, keywords: string }}
 */
export function buildStickerLearnMeta(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const handle = normalizeStickerHandle(o.handle)
  const caption = sanitizeMemeText(o.caption, 200)
    || sanitizeMemeText(o.description, 200)
    || (handle ? `微信表情包 ${handle}` : '微信表情包')
  const rawTag = String(o.tag == null ? '' : o.tag).trim().toLowerCase()
  const baseTag = sanitizeMemeTag(o.tag)
  const tag = (!rawTag || baseTag === 'wechat')
    ? inferMemeTagFromText(`${caption} ${sanitizeMemeText(o.description, 200)} ${sanitizeMemeText(o.keywords, 200)}`, 'wechat')
    : baseTag
  let keywords = sanitizeMemeText(o.keywords, 200)
  if (!keywords) {
    const 词 = caption
      .split(/[\s,，。.!?！？、:：;；/\\|()（）[\]【】]+/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 2)
    keywords = [...new Set([...词, '微信', '表情包', '偷图'])].slice(0, 12).join(' ')
  }
  return { tag, caption, keywords: keywords.slice(0, 200).trim() }
}


/**
 * 图库入库防刷屏：同一聊天短冷却内最多入库 1 张。默认 60 秒；
 * 传 0 可关闭冷却（测试 / 特殊场景）。纯函数，便于单测。
 *
 * @param {unknown} prevAt 上次成功入库时间（毫秒）
 * @param {number} [nowMs=Date.now()]
 * @param {number} [cooldownMs=60000]
 * @returns {{ allowed: boolean, waitMs: number, reason: string }}
 */
export function shouldAllowStickerLearn(prevAt, nowMs = Date.now(), cooldownMs = 60_000) {
  const now = Number(nowMs)
  const prev = Number(prevAt)
  const n = Number(cooldownMs)
  const cool = Number.isFinite(n) ? Math.max(0, n) : 60_000
  if (!Number.isFinite(now) || now <= 0) {
    return { allowed: false, waitMs: cool, reason: 'bad_time' }
  }
  if (!Number.isFinite(prev) || prev <= 0) {
    return { allowed: true, waitMs: 0, reason: 'first' }
  }
  const elapsed = now - prev
  if (elapsed >= cool) return { allowed: true, waitMs: 0, reason: 'elapsed' }
  return {
    allowed: false,
    waitMs: Math.max(0, cool - Math.max(0, elapsed)),
    reason: 'cooldown',
  }
}


// ---------- 偷图全闭环：多图描述拆分 / 精炼短描述 / MD5去重 / 热图自动偷 / 战利品统计 ----------

/**
 * 把 vision.js 返回的多图拼接描述（如 `第1张：...；第2张：...`）按索引拆成数组，
 * 避免批量收到多张表情包时把整段合并描述写串到同一张图上。
 *
 * @param {unknown} combinedText
 * @param {number} [expectedCount=1]
 * @returns {string[]}
 */
export function parseMultiImageDescriptions(combinedText, expectedCount = 1) {
  const raw = String(combinedText == null ? '' : combinedText).trim()
  const count = Math.max(0, Math.floor(Number(expectedCount) || 0))
  if (!raw || count <= 0) return []
  if (count === 1) return [raw.replace(/^第1张[:：]\s*/, '').trim() || raw]

  const out = new Array(count).fill('')
  const re = /第(\d+)张[:：]\s*([\s\S]*?)(?=(?:[；;]\s*第\d+张[:：])|$)/g
  let matched = 0
  let m
  while ((m = re.exec(raw)) !== null) {
    const idx = Number(m[1]) - 1
    const body = String(m[2] || '').replace(/[；;\s]+$/, '').trim()
    if (idx >= 0 && idx < count && body) {
      out[idx] = body
      matched += 1
    }
  }
  if (matched > 0) return out
  // 没带「第N张：」标记时仅给第 1 张，绝不把未区分的描述错摊给后面几张。
  out[0] = raw
  return out
}


/**
 * 解析视觉模型在普通图片描述开头输出的极短类别标签 `[图类:梗图]` / `【图类：截图】`。
 * 返回 { category, cleanDesc }，并彻底剥离标签前缀，绝不把内部标签发进会话。
 *
 * @param {unknown} rawDesc
 * @returns {{ category: 'meme'|'screenshot'|'photo'|'illustration'|'other', cleanDesc: string }}
 */
export function parseVisionImageCategory(rawDesc) {
  const raw = String(rawDesc == null ? '' : rawDesc).trim()
  if (!raw) return { category: 'other', cleanDesc: '' }
  const m = raw.match(/^[\[【［]\s*图\s*类\s*[:：]\s*([^\]】］]+?)\s*[\]】］]\s*/u)
  if (!m) return { category: 'other', cleanDesc: raw }
  const tag = String(m[1] || '').trim()
  let category = 'other'
  if (/梗图|表情包|表情/.test(tag)) category = 'meme'
  else if (/截图|截屏/.test(tag)) category = 'screenshot'
  else if (/照片|实拍/.test(tag)) category = 'photo'
  else if (/插画|画作|壁纸|漫画/.test(tag)) category = 'illustration'
  const cleanDesc = raw.slice(m[0].length).trim()
  return { category, cleanDesc }
}


/**
 * 入站媒体分流判定（纯函数，与 host.js 装配逻辑共用）：
 *   sticker     原生表情包
 *   meme_image  普通图片经 VLM 确认为静态梗图且开关/尺寸候选均放行（升格进贴纸表）
 *   image       普通图片（截图/照片/插画/其他，或关闭开关/非候选，绝不进贴纸表）
 *   special     文档扫描页/视频拼图/封面等特殊媒体
 */
export function classifyInboundMediaBranch({
  wxKind = 'image',
  category = 'other',
  staticMemeCandidate = true,
  静态梗图可偷 = true,
} = {}) {
  const kind = String(wxKind || 'image').trim() || 'image'
  if (kind === 'sticker') return 'sticker'
  if (kind === 'image') {
    const allowMemes = 静态梗图可偷 !== false
    if (category === 'meme' && allowMemes && staticMemeCandidate !== false) return 'meme_image'
    return 'image'
  }
  return 'special'
}


const WX_MEDIA_KINDS = new Set([
  'sticker', 'image', 'doc_page', 'video_grid',
  'video_cover', 'finder_cover', 'card_cover',
])


function wxKindFromImageType(rawType) {
  const t = String(rawType == null ? '' : rawType).trim()
  if (t.includes('表情')) return 'sticker'
  if (/文档|PDF/i.test(t)) return 'doc_page'
  if (t.includes('视频画面拼图')) return 'video_grid'
  if (t.includes('视频号封面')) return 'finder_cover'
  if (t.includes('卡片封面')) return 'card_cover'
  if (t.includes('视频封面')) return 'video_cover'
  return 'image'
}


/**
 * 归一化入站图片明细：新版优先使用 `图片明细`，旧版桥接/手工请求回落
 * `图片 + 图片类型 + 表情引用`，最多 3 张，保持与旧行为完全兼容。
 *
 * @param {unknown} body
 * @returns {Array<{ path: string, wxKind: string, handle: string, md5: string, sender: string, staticMemeCandidate: boolean, isQuote: boolean }>}
 */
export function normalizeInboundMediaItems(body) {
  const 来 = 是对象(body) ? body : {}
  const 明细原始 = Array.isArray(来.图片明细) ? 来.图片明细 : []
  const out = []
  if (明细原始.length) {
    for (const raw of 明细原始) {
      if (out.length >= 3) break
      if (!是对象(raw)) continue
      const path = String(raw.path == null ? '' : raw.path).trim()
      if (!path) continue
      const kindRaw = String(raw.wxKind == null ? '' : raw.wxKind).trim()
      const wxKind = WX_MEDIA_KINDS.has(kindRaw)
        ? kindRaw
        : wxKindFromImageType(raw.wxKind || 来.图片类型 || '图片')
      out.push({
        path,
        wxKind,
        handle: String(raw.handle == null ? '' : raw.handle).trim(),
        md5: String(raw.md5 == null ? '' : raw.md5).trim().toLowerCase(),
        sender: String(raw.sender == null ? '' : raw.sender).trim(),
        isQuote: Boolean(raw && raw.isQuote),
        staticMemeCandidate: raw.staticMemeCandidate === false
          ? false
          : (wxKind === 'sticker' ? false : raw.staticMemeCandidate !== false),
      })
    }
    if (out.length) return out
  }
  const 图片们 = (Array.isArray(来.图片) ? 来.图片 : [来.图片])
    .map((x) => String(x == null ? '' : x).trim())
    .filter(Boolean)
  const 原图类型 = String(来.图片类型 || '图片').trim()
  const 默认kind = wxKindFromImageType(原图类型)
  const refs = Array.isArray(来.表情引用) ? 来.表情引用 : []
  const 谁 = String(来.sender || 来.nickname || '').trim()
  for (const rawPath of 图片们) {
    if (out.length >= 3) break
    const ref = refs.find((x) => 是对象(x) && String(x.path || '').trim() === rawPath) || null
    let wxKind = 默认kind
    if (ref && (ref.kind === 'sticker' || 原图类型.includes('表情'))) wxKind = 'sticker'
    else if (ref && ref.kind === 'image') wxKind = 'image'
    out.push({
      path: rawPath,
      wxKind,
      handle: String((ref && ref.handle) || '').trim(),
      md5: String((ref && ref.md5) || '').trim().toLowerCase(),
      sender: 谁,
      isQuote: false,
      staticMemeCandidate: wxKind === 'sticker' ? false : true,
    })
  }
  return out
}


/**
 * 把逐图描述摘要一对一注入正文占位符 `（发来一张图片）` / `（发来一个表情包）`；
 * 占位符少于图数时，剩余条目换行前置，彻底杜绝多图描述挤在第一条占位。
 *
 * @param {unknown} text
 * @param {unknown} mediaSummaries
 * @returns {string}
 */
export function injectMediaDescriptionsIntoText(text, mediaSummaries) {
  const 原 = String(text == null ? '' : text)
  const 清单 = (Array.isArray(mediaSummaries) ? mediaSummaries : [])
    .map((x) => {
      if (x && typeof x === 'object') {
        const summary = String(x.summary == null ? '' : x.summary)
        if (!summary.trim()) return null
        return {
          summary,
          wxKind: String(x.wxKind == null ? '' : x.wxKind).trim(),
          isQuote: x.isQuote === true,
        }
      }
      const summary = String(x == null ? '' : x)
      if (!summary.trim()) return null
      return { summary, wxKind: 'unknown', isQuote: false }
    })
    .filter(Boolean)
  if (!清单.length) return 原
  let 文本 = 原
  const 前置 = []
  const 特殊类 = new Set(['video_grid', 'doc_page', 'finder_cover', 'card_cover', 'video_cover', 'special'])
  const 旧短号尾 = String.raw`(?:\s*\[表情包#[0-9a-f]{8}\])?`
  const 发来图 = new RegExp(String.raw`（发来(?:一)?(?:张|个)?图片）${旧短号尾}`)
  const 发来表情 = new RegExp(String.raw`（发来(?:一)?(?:张|个)?表情包）${旧短号尾}`)
  const 引用表情 = new RegExp(String.raw`（引用了一个表情包）${旧短号尾}`)
  const 引用图 = new RegExp(String.raw`（引用了一张图片）${旧短号尾}`)
  const 引用任意 = new RegExp(String.raw`（引用了一(?:张|个)(?:图片|表情包)）${旧短号尾}`)
  const 旧版占位 = new RegExp(String.raw`（发来(?:一)?(?:张|个)?(?:图片|表情包)）${旧短号尾}`)
  for (const 项 of 清单) {
    const { summary, wxKind, isQuote } = 项
    if (特殊类.has(wxKind)) {
      前置.push(summary)
      continue
    }
    let 匹配 = null
    if (isQuote) {
      匹配 = 引用任意
    } else if (wxKind === 'sticker') {
      匹配 = 发来表情.test(文本) ? 发来表情 : 引用表情
    } else if (wxKind === 'image' || wxKind === 'meme_image') {
      匹配 = 发来图.test(文本) ? 发来图 : 引用图
    } else {
      // 兼容旧字符串数组：维持原来「发来图片/表情包」通用占位匹配。
      匹配 = 旧版占位
    }
    if (匹配.test(文本)) {
      文本 = 文本.replace(匹配, () => summary)
    } else {
      前置.push(summary)
    }
  }
  if (!前置.length) return 文本
  const 前缀 = 前置.join('\n')
  return 文本 ? `${前缀}\n${文本}` : 前缀
}


/**
 * 把冗长的视觉看图描述精炼成适合 dsh-meme 图库检索的短 caption（约 8~28 字）。
 * 优先保留引号内的情绪/梗词与核心画面，去掉套话（如「画面中」「表达一种」「常用于」）。
 *
 * @param {unknown} rawDesc
 * @param {unknown} [handle]
 * @returns {string}
 */
export function refineStolenCaption(rawDesc, handle = '') {
  // 先剥除看图模型常带的无意义“无字提示”前缀，防止截出「无清晰可辨的关键文字」作标题。
  let clean = sanitizeMemeText(rawDesc, 200)
    .replace(/^(?:(?:图中?|画面中?|图片中?)?(?:无清晰可辨的关键文字|未见(?:清晰)?可辨(?:识|认)?(?:的)?(?:关键)?文字|无(?:清晰)?可见(?:的)?(?:关键)?文字|没有(?:清晰)?可辨(?:识|认)?(?:的)?文字|无配文或字幕|无配文|无字幕)(?:[（(][^）)]{0,40}[）)])?[。，,：:；;\s]*)+/u, '')
    .replace(/^配文[:：]\s*/u, '')
    .trim()
  if (!clean) clean = sanitizeMemeText(rawDesc, 200)
  const h = normalizeStickerHandle(handle)
  if (!clean) return h ? `微信表情包 ${h}` : '微信表情包'
  if (clean.length <= 26) return clean

  // 提取引号里的情绪/文案（如 “嘿嘿傻乐”、“就这？”）
  const quotes = []
  const qre = /[“"「『]([^”"」』]{1,14})[”"」』]/g
  let m
  while ((m = qre.exec(clean)) !== null) {
    const q = String(m[1] || '').trim()
    if (q && !quotes.includes(q)) quotes.push(q)
    if (quotes.length >= 2) break
  }

  // 取主句核心画面（去掉「表达……」「常用于……」这类后缀说明）
  let core = clean
    .split(/[。！？!?;；]/)[0]
    .replace(/^(?:画面(?:主体)?(?:中|为|里|是)?|图(?:片|中)?(?:主体)?(?:为|里|是)?|一张|一个|表情包(?:中|里)?(?:是|为)?)\s*/u, '')
    .replace(/(?:，|,)?\s*(?:表达|展现|传达|流露|体现|常用于|适合用于)[\s\S]*$/u, '')
    .trim()

  if (quotes.length) {
    const mood = quotes.join('/')
    if (core && !core.includes(quotes[0])) {
      const shortCore = core.length > 16 ? core.slice(0, 16).replace(/[，,、\s]+$/, '') : core
      const merged = `${shortCore}·${mood}`
      return merged.slice(0, 32).trim()
    }
    if (core && core.length <= 30) return core
    return mood.slice(0, 30).trim()
  }

  if (core.length >= 4) {
    return core.slice(0, 28).replace(/[，,、\s]+$/, '').trim()
  }
  return clean.slice(0, 28).replace(/[，,、\s]+$/, '').trim()
}


const 偷图索引上限 = 500

const 热度表上限 = 400

const 热度过期毫秒 = 7 * 24 * 60 * 60 * 1000


function 归一Md5(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase()
  return /^[0-9a-f]{16,64}$/.test(s) ? s : ''
}


/** 提取偷图条目所属物理包 ID：优先 packId，其次 memePath 首段；无前缀 / 仅 memes/... 回退 dsh-meme-user。 */
export function 提取偷图包Id(entry) {
  if (!是对象(entry)) return 'dsh-meme-user'
  const explicit = String(entry.packId || '').trim()
  if (explicit) return explicit
  const mp = 规范表情路径(entry.memePath)
  if (mp) {
    const slash = mp.indexOf('/')
    if (slash > 0) {
      const first = mp.slice(0, slash)
      if (first && first !== 'memes' && first !== 'dsh-memes') return first
    }
  }
  return 'dsh-meme-user'
}


/** 规范化 64-bit 视觉指纹十六进制串（16 位小写）；不合法返回空串。 */
export function normalizeVisualHashHex(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase()
  return /^[0-9a-f]{16}$/.test(s) ? s : ''
}


/** 两个 16 位十六进制指纹串的汉明距离；任一不合法返回 64。 */
export function hexHammingDistance(a, b) {
  const ha = normalizeVisualHashHex(a)
  const hb = normalizeVisualHashHex(b)
  if (!ha || !hb) return 64
  let dist = 0
  for (let i = 0; i < 16; i++) {
    let v = parseInt(ha[i], 16) ^ parseInt(hb[i], 16)
    while (v) {
      dist += v & 1
      v >>= 1
    }
  }
  return dist
}


/** 两张图是否视觉同图：dHash 与 aHash 距离均在阈值内且两枚指纹都合法。 */
export function isVisualFingerprintMatch(fpA, fpB, { maxDhash = 2, maxAhash = 2 } = {}) {
  if (!是对象(fpA) || !是对象(fpB)) return false
  const aD = normalizeVisualHashHex(fpA.dhash)
  const aA = normalizeVisualHashHex(fpA.ahash)
  const bD = normalizeVisualHashHex(fpB.dhash)
  const bA = normalizeVisualHashHex(fpB.ahash)
  if (!aD || !aA || !bD || !bA) return false
  const md = Number.isFinite(Number(maxDhash)) ? Number(maxDhash) : 2
  const ma = Number.isFinite(Number(maxAhash)) ? Number(maxAhash) : 2
  return hexHammingDistance(aD, bD) <= md && hexHammingDistance(aA, bA) <= ma
}


/**
 * 在候选数组里按优先级排查重复：md5 完全匹配 → sha1/hash 完全匹配 → 视觉感知同图。
 * 命中返回 { matched, matchType }，未命中返回 null。
 */
export function findDuplicateCandidate(candidates, target = {}, opts = {}) {
  if (!Array.isArray(candidates) || !candidates.length) return null
  const t = 是对象(target) ? target : {}
  const tMd5 = 归一Md5(t.md5)
  const tShas = [归一摘要值(t.sha1), 归一摘要值(t.hash)].filter(Boolean)
  const tDhash = normalizeVisualHashHex(t.dhash)
  const tAhash = normalizeVisualHashHex(t.ahash)
  const tVis = { dhash: tDhash, ahash: tAhash }
  for (const item of candidates) {
    if (!是对象(item)) continue
    const iMd5 = 归一Md5(item.md5)
    if (tMd5 && iMd5 && iMd5 === tMd5) return { matched: item, matchType: 'md5' }
    if (tShas.length) {
      const iShas = [归一摘要值(item.sha1), 归一摘要值(item.hash)].filter(Boolean)
      if (iShas.some((x) => tShas.includes(x))) return { matched: item, matchType: 'sha1' }
    }
    if (tDhash && tAhash && isVisualFingerprintMatch(item, tVis, opts)) {
      return { matched: item, matchType: 'visual' }
    }
  }
  return null
}


/** 规范化偷图轻索引结构（`wechat-stolen-stickers.json`）。 */
export function normalizeStolenStickerStore(raw) {
  const o = 是对象(raw) ? raw : {}
  const items = []
  const seenMd5Pack = new Set()
  for (const it of Array.isArray(o.items) ? o.items : []) {
    if (!是对象(it)) continue
    const md5 = 归一Md5(it.md5)
    const relPath = String(it.relPath || '').trim()
    const packId = String(提取偷图包Id(it) || 'dsh-meme-user').trim() || 'dsh-meme-user'
    const memePath = String(it.memePath || '').trim() || (relPath ? `${packId}/${relPath}` : '')
    if (!md5 && !relPath && !memePath) continue
    const dedupKey = md5 ? `${md5}@${packId}` : ''
    if (dedupKey && seenMd5Pack.has(dedupKey)) continue
    if (dedupKey) seenMd5Pack.add(dedupKey)
    const personaId = sanitizePersonaId(it.personaId)
    const personaIds = []
    const 加归属 = (v) => {
      const p = sanitizePersonaId(v)
      if (p && !personaIds.includes(p)) personaIds.push(p)
    }
    加归属(it.personaId)
    if (Array.isArray(it.personaIds)) {
      for (const x of it.personaIds) 加归属(x)
    }
    const personaName = String(it.personaName || '').trim().slice(0, 24)
    items.push({
      md5,
      sha1: 归一摘要值(it.sha1),
      dhash: normalizeVisualHashHex(it.dhash),
      ahash: normalizeVisualHashHex(it.ahash),
      handle: normalizeStickerHandle(it.handle),
      packId,
      memePath,
      relPath,
      url: String(it.url || '').trim(),
      caption: sanitizeMemeText(it.caption, 120),
      tag: sanitizeMemeTag(it.tag),
      fromChat: String(it.fromChat || '').trim().slice(0, 80),
      fromChatId: String(it.fromChatId || '').trim().slice(0, 80),
      fromSender: String(it.fromSender || '').trim().slice(0, 60),
      source: ['manual', 'auto', 'say'].includes(String(it.source || '')) ? String(it.source) : 'manual',
      stolenAt: Number(it.stolenAt) > 0 ? Number(it.stolenAt) : 0,
      useCount: Math.max(0, Math.floor(Number(it.useCount) || 0)),
      lastUsedAt: Number(it.lastUsedAt) > 0 ? Number(it.lastUsedAt) : 0,
      personaId,
      personaIds,
      personaName,
    })
  }
  items.sort((a, b) => b.stolenAt - a.stolenAt)
  const prunedItems = items.slice(0, 偷图索引上限)

  const heat = {}
  if (是对象(o.heat)) {
    const entries = Object.entries(o.heat)
      .filter(([k, v]) => k && 是对象(v))
      .sort((a, b) => Number(b[1].lastAt || 0) - Number(a[1].lastAt || 0))
      .slice(0, 热度表上限)
    for (const [k, v] of entries) {
      heat[k] = {
        md5: 归一Md5(v.md5),
        chatKey: String(v.chatKey || '').trim(),
        count: Math.max(0, Math.floor(Number(v.count) || 0)),
        senders: [...new Set((Array.isArray(v.senders) ? v.senders : []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 20),
        firstAt: Number(v.firstAt) > 0 ? Number(v.firstAt) : 0,
        lastAt: Number(v.lastAt) > 0 ? Number(v.lastAt) : 0,
        autoAttempted: Boolean(v.autoAttempted),
      }
    }
  }
  const blockedMd5s = []
  const seenBlocked = new Set()
  for (const it of Array.isArray(o.blockedMd5s) ? o.blockedMd5s : []) {
    if (!是对象(it)) continue
    const md5 = 归一Md5(it.md5)
    const sha1Raw = String(it.sha1 == null ? '' : it.sha1).trim().toLowerCase()
    const sha1 = /^[0-9a-f]{16,64}$/.test(sha1Raw) ? sha1Raw : ''
    const dhash = normalizeVisualHashHex(it.dhash)
    const ahash = normalizeVisualHashHex(it.ahash)
    if (!md5 && !sha1 && !(dhash && ahash)) continue
    const key = md5 || sha1 || (dhash && ahash ? `${dhash}:${ahash}` : '')
    if (seenBlocked.has(key)) continue
    seenBlocked.add(key)
    blockedMd5s.push({
      md5,
      sha1,
      dhash,
      ahash,
      caption: sanitizeMemeText(it.caption, 120),
      blockedAt: Number(it.blockedAt) > 0 ? Number(it.blockedAt) : 0,
    })
  }
  blockedMd5s.sort((a, b) => b.blockedAt - a.blockedAt)
  const prunedBlocked = blockedMd5s.slice(0, 500)

  const pending = []
  const seenPending = new Set()
  for (const it of Array.isArray(o.pending) ? o.pending : []) {
    if (!是对象(it)) continue
    const md5 = 归一Md5(it.md5)
    if (!md5 || seenPending.has(md5)) continue
    seenPending.add(md5)
    const sha1Raw = String(it.sha1 == null ? '' : it.sha1).trim().toLowerCase()
    const sha1 = /^[0-9a-f]{16,64}$/.test(sha1Raw) ? sha1Raw : ''
    pending.push({
      md5,
      sha1,
      dhash: normalizeVisualHashHex(it.dhash),
      ahash: normalizeVisualHashHex(it.ahash),
      handle: normalizeStickerHandle(it.handle),
      tempFile: String(it.tempFile || '').trim().slice(0, 120),
      packId: String(it.packId || '').trim().slice(0, 60) || 'dsh-meme-user',
      caption: sanitizeMemeText(it.caption, 120),
      tag: sanitizeMemeTag(it.tag),
      keywords: sanitizeMemeText(it.keywords, 200),
      description: sanitizeMemeText(it.description, 240),
      fromChat: String(it.fromChat || '').trim().slice(0, 80),
      fromChatId: String(it.fromChatId || '').trim().slice(0, 80),
      fromSender: String(it.fromSender || '').trim().slice(0, 60),
      source: ['manual', 'auto', 'say'].includes(String(it.source || '')) ? String(it.source) : 'manual',
      personaId: sanitizePersonaId(it.personaId),
      personaName: String(it.personaName || '').trim().slice(0, 24),
      createdAt: Number(it.createdAt) > 0 ? Number(it.createdAt) : 0,
    })
  }
  pending.sort((a, b) => b.createdAt - a.createdAt)
  const prunedPending = pending.slice(0, 50)
  return { version: 1, items: prunedItems, heat, blockedMd5s: prunedBlocked, pending: prunedPending }
}


function 归一摘要值(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase()
  return /^[0-9a-f]{16,64}$/.test(s) ? s : ''
}


/** 判断一张图是否被主人删图拉黑（按 md5/sha1 精确命中，或视觉感知同图命中）。 */
export function isStickerBlocked(store, { md5 = '', sha1 = '', dhash = '', ahash = '' } = {}) {
  const s = normalizeStolenStickerStore(store)
  const m = 归一摘要值(md5)
  const h = 归一摘要值(sha1)
  const d = normalizeVisualHashHex(dhash)
  const a = normalizeVisualHashHex(ahash)
  if (!m && !h && !(d && a)) return false
  return s.blockedMd5s.some((x) => (
    (m && x.md5 === m)
    || (h && x.sha1 === h)
    || (d && a && isVisualFingerprintMatch(x, { dhash: d, ahash: a }))
  ))
}


/** 追加/更新一条删图拉黑记录（上限 500，按 md5/sha1/视觉指纹去重，按时间降序）。 */
export function addBlockedSticker(store, { md5 = '', sha1 = '', dhash = '', ahash = '', caption = '', blockedAt = 0 } = {}) {
  const s = normalizeStolenStickerStore(store)
  const m = 归一摘要值(md5)
  const h = 归一摘要值(sha1)
  const d = normalizeVisualHashHex(dhash)
  const a = normalizeVisualHashHex(ahash)
  if (!m && !h && !(d && a)) return s
  const at = Number(blockedAt) > 0 ? Number(blockedAt) : Date.now()
  const rest = s.blockedMd5s.filter((x) => !(
    (m && x.md5 === m)
    || (h && x.sha1 === h)
    || (d && a && x.dhash === d && x.ahash === a)
  ))
  const next = [
    { md5: m, sha1: h, dhash: d, ahash: a, caption: sanitizeMemeText(caption, 120), blockedAt: at },
    ...rest,
  ].sort((a, b) => b.blockedAt - a.blockedAt).slice(0, 500)
  return normalizeStolenStickerStore({ ...s, blockedMd5s: next })
}


/** 写入/更新待审池条目（上限 50，按 md5 去重，按创建时间降序）。 */
export function upsertPendingSticker(store, entry = {}) {
  const s = normalizeStolenStickerStore(store)
  const e = 是对象(entry) ? entry : {}
  const md5 = 归一Md5(e.md5)
  if (!md5) return s
  const sha1Raw = String(e.sha1 == null ? '' : e.sha1).trim().toLowerCase()
  const sha1 = /^[0-9a-f]{16,64}$/.test(sha1Raw) ? sha1Raw : ''
  const item = {
    md5,
    sha1,
    dhash: normalizeVisualHashHex(e.dhash),
    ahash: normalizeVisualHashHex(e.ahash),
    handle: normalizeStickerHandle(e.handle),
    tempFile: String(e.tempFile || '').trim().slice(0, 120),
    packId: String(e.packId || '').trim().slice(0, 60) || 'dsh-meme-user',
    caption: sanitizeMemeText(e.caption, 120),
    tag: sanitizeMemeTag(e.tag),
    keywords: sanitizeMemeText(e.keywords, 200),
    description: sanitizeMemeText(e.description, 240),
    fromChat: String(e.fromChat || '').trim().slice(0, 80),
    fromChatId: String(e.fromChatId || '').trim().slice(0, 80),
    fromSender: String(e.fromSender || '').trim().slice(0, 60),
    source: ['manual', 'auto', 'say'].includes(String(e.source || '')) ? String(e.source) : 'manual',
    personaId: sanitizePersonaId(e.personaId),
    personaName: String(e.personaName || '').trim().slice(0, 24),
    createdAt: Number(e.createdAt) > 0 ? Number(e.createdAt) : Date.now(),
  }
  const list = [item, ...s.pending.filter((x) => x.md5 !== md5)]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50)
  return normalizeStolenStickerStore({ ...s, pending: list })
}


/** 从待审池移除指定 md5 的条目。 */
export function removePendingSticker(store, md5 = '') {
  const s = normalizeStolenStickerStore(store)
  const m = 归一Md5(md5)
  if (!m) return s
  return normalizeStolenStickerStore({ ...s, pending: s.pending.filter((x) => x.md5 !== m) })
}


/** 按内容 MD5 在偷图轻索引里查重；传第 3 个参数 packId 时只在指定物理包内匹配。 */
export function findStolenByMd5(store, md5, packId = '') {
  const m = 归一Md5(md5)
  if (!m) return null
  const s = normalizeStolenStickerStore(store)
  const targetPack = String(packId == null ? '' : packId).trim()
  return s.items.find((x) => x.md5 === m && (!targetPack || 提取偷图包Id(x) === targetPack)) || null
}


/**
 * 解析偷图记录对应的图库访问 URL。
 * 优先使用带包前缀的 memePath；仅当只有 relPath 时才回退按 packId 拼接。
 */
export function resolveStolenMemeUrl(item) {
  if (!是对象(item)) return ''
  const mpRaw = String(item.memePath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
  const mp = mpRaw && !mpRaw.startsWith('dsh-memes/') && !mpRaw.startsWith('memes/')
    ? mpRaw
    : mpRaw.startsWith('dsh-memes/')
      ? mpRaw
      : ''
  if (mp) {
    return mp.startsWith('dsh-memes/')
      ? `/${mp}`
      : `/dsh-memes/${mp}`
  }
  const rel = String(item.relPath || mpRaw.replace(/^memes\//, '') || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!rel) {
    const u = String(item.url || '').trim()
    return u
  }
  const packId = String(item.packId || 提取偷图包Id(item) || 'dsh-meme-user').trim() || 'dsh-meme-user'
  return `/dsh-memes/${packId}/${rel}`
}


/** 统计今天（本地 0 点起）成功入库的表情包张数。 */
export function countStolenToday(store, nowMs = Date.now()) {
  const s = normalizeStolenStickerStore(store)
  const d = new Date(Number(nowMs) || Date.now())
  d.setHours(0, 0, 0, 0)
  const start = d.getTime()
  return s.items.filter((x) => Number(x.stolenAt || 0) >= start).length
}


/**
 * 记录某聊天的表情包出现热度，判断是否触发「群热图自动偷」。
 * 规则：同聊同一张图（按 MD5），若不同发送者数 >= threshold 或累计出现 >= threshold + 1，
 * 且尚未入库、未尝试过自动偷，返回 `hot: true`。
 */
export function recordStickerHeat(store, event = {}, opts = {}) {
  const s = normalizeStolenStickerStore(store)
  const ev = 是对象(event) ? event : {}
  const md5 = 归一Md5(ev.md5)
  const chatKey = String(ev.chatId || ev.chat || '').trim()
  const now = Number(ev.nowMs) > 0 ? Number(ev.nowMs) : Date.now()
  const threshold = Math.max(2, Math.min(10, Math.floor(Number(opts.threshold) || 2)))

  if (!md5 || !chatKey) {
    return { store: s, hot: false, count: 0, uniqueSenders: 0, reason: 'missing_key' }
  }

  // 清理过期热度项
  for (const [k, v] of Object.entries(s.heat)) {
    if (now - Number(v.lastAt || 0) > 热度过期毫秒) delete s.heat[k]
  }

  const key = `${chatKey}|${md5}`
  const prev = s.heat[key] || {
    md5,
    chatKey,
    count: 0,
    senders: [],
    firstAt: now,
    lastAt: now,
    autoAttempted: false,
  }
  const senderKey = String(ev.senderId || ev.sender || '').trim()
  const senders = [...prev.senders]
  if (senderKey && !senders.includes(senderKey)) senders.push(senderKey)
  const next = {
    ...prev,
    count: prev.count + 1,
    senders: senders.slice(0, 20),
    lastAt: now,
  }
  s.heat[key] = next

  const alreadyStolen = Boolean(s.items.find((x) => x.md5 === md5))
  if (alreadyStolen) {
    return { store: s, hot: false, count: next.count, uniqueSenders: next.senders.length, reason: 'already_stolen' }
  }
  if (next.autoAttempted) {
    return { store: s, hot: false, count: next.count, uniqueSenders: next.senders.length, reason: 'already_attempted' }
  }

  const bySenders = next.senders.length >= threshold
  const byCount = next.count >= threshold + 1
  if (bySenders || byCount) {
    if (opts.markAttempted !== false) {
      s.heat[key] = { ...next, autoAttempted: true }
    }
    return {
      store: s,
      hot: true,
      heatKey: key,
      count: next.count,
      uniqueSenders: next.senders.length,
      reason: bySenders ? 'unique_senders' : 'repeat_count',
    }
  }
  return { store: s, hot: false, count: next.count, uniqueSenders: next.senders.length, reason: 'warming' }
}


/** 写入或更新一条偷图记录（按 md5 + packId 去重，支持同一张图物理落入多个包）。 */
export function upsertStolenSticker(store, entry = {}) {
  const s = normalizeStolenStickerStore(store)
  const e = 是对象(entry) ? entry : {}
  const md5 = 归一Md5(e.md5)
  const relPath = String(e.relPath || '').trim()
  const packId = String(提取偷图包Id(e) || 'dsh-meme-user').trim() || 'dsh-meme-user'
  const memePath = String(e.memePath || '').trim() || (relPath ? `${packId}/${relPath}` : '')
  if (!md5 && !relPath && !memePath) return s
  const now = Number(e.stolenAt) > 0 ? Number(e.stolenAt) : Date.now()
  const idx = s.items.findIndex((x) => {
    if (md5 && x.md5 === md5 && 提取偷图包Id(x) === packId) return true
    if (memePath && x.memePath === memePath) return true
    if (!e.packId && relPath && x.relPath === relPath && 提取偷图包Id(x) === packId) return true
    return false
  })
  const old = idx >= 0 ? s.items[idx] : null
  const newPid = sanitizePersonaId(e.personaId)
  const newName = String(e.personaName || '').trim().slice(0, 24)
  const 归属集合 = new Set()
  const 加归属 = (v) => {
    const p = sanitizePersonaId(v)
    if (p) 归属集合.add(p)
  }
  if (old) {
    加归属(old.personaId)
    if (Array.isArray(old.personaIds)) {
      for (const x of old.personaIds) 加归属(x)
    }
  }
  加归属(e.personaId)
  if (Array.isArray(e.personaIds)) {
    for (const x of e.personaIds) 加归属(x)
  }
  const mergedPackId = String(old ? 提取偷图包Id(old) : packId || 'dsh-meme-user').trim() || 'dsh-meme-user'
  const mergedMemePath = memePath || (old ? old.memePath : '') || (relPath || (old && old.relPath) ? `${mergedPackId}/${relPath || old.relPath}` : '')
  const merged = {
    md5: md5 || (old ? old.md5 : ''),
    sha1: 归一摘要值(e.sha1) || (old ? old.sha1 : ''),
    dhash: normalizeVisualHashHex(e.dhash) || (old ? old.dhash : ''),
    ahash: normalizeVisualHashHex(e.ahash) || (old ? old.ahash : ''),
    handle: normalizeStickerHandle(e.handle) || (old ? old.handle : ''),
    packId: mergedPackId,
    memePath: mergedMemePath,
    relPath: relPath || (old ? old.relPath : ''),
    url: String(e.url || (old ? old.url : '')).trim(),
    caption: sanitizeMemeText(e.caption || (old ? old.caption : ''), 120),
    tag: sanitizeMemeTag(e.tag || (old ? old.tag : 'wechat')),
    fromChat: String(e.fromChat || (old ? old.fromChat : '')).trim().slice(0, 80),
    fromChatId: String(e.fromChatId || (old ? old.fromChatId : '')).trim().slice(0, 80),
    fromSender: String(e.fromSender || (old ? old.fromSender : '')).trim().slice(0, 60),
    source: ['manual', 'auto', 'say'].includes(String(e.source || '')) ? String(e.source) : (old ? old.source : 'manual'),
    stolenAt: old && old.stolenAt > 0 ? old.stolenAt : now,
    useCount: old ? old.useCount : 0,
    lastUsedAt: old ? old.lastUsedAt : 0,
    personaId: (old && old.personaId) || newPid,
    personaIds: [...归属集合],
    personaName: (old && old.personaName) || newName,
  }
  const rest = idx >= 0 ? s.items.filter((_, i) => i !== idx) : s.items
  return normalizeStolenStickerStore({ ...s, items: [merged, ...rest] })
}


/** 命中偷来的表情包发出反杀时，累加其 useCount。 */
export function bumpStolenUseCount(store, matcher = {}, nowMs = Date.now()) {
  const s = normalizeStolenStickerStore(store)
  const m = 是对象(matcher) ? matcher : {}
  const md5 = 归一Md5(m.md5)
  const mp = String(m.memePath || m.path || '').trim()
  const ck = 清表情文(m.caption || '')
  let hit = null
  const items = s.items.map((x) => {
    if (hit) return x
    const matched = (md5 && x.md5 === md5)
      || (mp && (x.memePath === mp || x.relPath === mp || `dsh-meme-user/${x.relPath}` === mp))
      || (ck && 清表情文(x.caption) === ck)
    if (!matched) return x
    hit = { ...x, useCount: (x.useCount || 0) + 1, lastUsedAt: Number(nowMs) || Date.now() }
    return hit
  })
  return { store: { ...s, items }, hit }
}


/** 从偷图索引里移除指定条目（供设置页一键删图用）。 */
export function removeStolenSticker(store, matcher = {}) {
  const s = normalizeStolenStickerStore(store)
  const m = 是对象(matcher) ? matcher : {}
  const md5 = 归一Md5(m.md5)
  const packId = String(m.packId || '').trim()
  const relPath = String(m.relPath || '').trim()
  const memePath = String(m.memePath || '').trim()
  let removed = null
  const items = s.items.filter((x) => {
    const packOk = !packId || 提取偷图包Id(x) === packId
    const match = (md5 && x.md5 === md5 && packOk)
      || (relPath && x.relPath === relPath && packOk)
      || (memePath && x.memePath === memePath)
    if (match && !removed) {
      removed = x
      return false
    }
    return true
  })
  return { store: { ...s, items }, removed }
}


/** 汇总设置页战利品墙统计数据。 */
export function summarizeStolenStickers(store, nowMs = Date.now()) {
  const s = normalizeStolenStickerStore(store)
  const now = Number(nowMs) || Date.now()
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000
  const todayCount = countStolenToday(s, now)
  const weekCount = s.items.filter((x) => Number(x.stolenAt || 0) >= weekAgo).length
  const totalUses = s.items.reduce((acc, x) => acc + (Number(x.useCount) || 0), 0)
  return {
    total: s.items.length,
    todayCount,
    weekCount,
    totalUses,
    pendingCount: s.pending.length,
    blockedCount: s.blockedMd5s.length,
  }
}
