// lib/logic/meme_workbench.js — 独立表情包工作台纯逻辑（无 fs / 无网络 / 100% 可单测）
import shared from './shared.js'
import {
  sanitizeMemeTag,
  sanitizeMemeText,
  inferMemeTagFromText,
  parseRefinedStickerMeta,
  isMemeEntryUntagged,
} from './sticker_steal.js'

const { 是对象 } = shared

export const MEME_PACK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/
export const MEME_IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp)$/i
export const SAFE_DRAW_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,140}\.(?:jpe?g|png|gif|webp)$/i
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

/**
 * 判断单个文件名/路径段是否触发 Windows 保留设备名或段尾点/空格危险规则。
 * 纯函数，供表情包路径校验与后续 HTTP 路由复用。
 */
export function isWindowsUnsafeFileName(name) {
  const s = String(name == null ? '' : name)
  if (!s) return false
  if (/[. ]$/.test(s)) return true
  const trimmed = s.replace(/[. ]+$/g, '')
  const stem = trimmed.split('.')[0].trim()
  if (!stem) return true
  return WINDOWS_RESERVED_DEVICE_RE.test(stem)
}

export const STANDARD_MEME_TAGS = Object.freeze([
  'happy', 'angry', 'sad', 'shy', 'confused', 'surprised',
  'speechless', 'sleep', 'work', 'like', 'see', 'meow', 'daily',
])

const STANDARD_TAG_SET = new Set(STANDARD_MEME_TAGS)

// 视觉长描述残余套话（用于识别「打歪/质量可疑」条目）
const BOILERPLATE_CAPTION_RE = /(?:画面中|图中|这张图|图片里|图片显示|一只.*?正在|一个.*?正在|无文字|表情包|梗图|配文为|写着“|白色背景上)/

export const DEFAULT_STICKER_EMOTIONS = Object.freeze([
  { id: 'happy', label: '开心比耶', tag: 'happy', prompt: '开心地比耶大笑，眼睛弯成月牙，洋溢快乐元气', textOnImage: '好耶' },
  { id: 'angry', label: '气鼓鼓', tag: 'angry', prompt: '双手叉腰鼓起腮帮子生气，头顶冒怒气符号，表情傲娇炸毛', textOnImage: '哼！' },
  { id: 'sad', label: '委屈哭唧唧', tag: 'sad', prompt: '眼眶含泪委屈巴巴地抹眼泪，可怜兮兮求安慰', textOnImage: '委屈' },
  { id: 'shy', label: '害羞红温', tag: 'shy', prompt: '双手捂脸脸颊通红，眼神躲闪冒蒸汽，害羞扭捏', textOnImage: '别看啦' },
  { id: 'speechless', label: '无语黑线', tag: 'speechless', prompt: '额头挂着三条黑线，半眯眼翻白眼叹气，满脸无语', textOnImage: '就这？' },
  { id: 'surprised', label: '震惊呆住', tag: 'surprised', prompt: '瞳孔地震张大嘴巴，双手举起吓一大跳，背景有惊叹闪电线', textOnImage: '啊？！' },
  { id: 'confused', label: '疑惑问号', tag: 'confused', prompt: '歪着脑袋眨巴大眼，头顶飘着大问号，一脸懵懂困惑', textOnImage: '？' },
  { id: 'see', label: '暗中观察', tag: 'see', prompt: '从屏幕边缘或墙角悄悄探出半个脑袋偷看，眼神犀利吃瓜', textOnImage: '暗中观察' },
  { id: 'like', label: '比心贴贴', tag: 'like', prompt: '双手比出大大的爱心，周围飘满粉红小桃心，满眼喜欢', textOnImage: '贴贴' },
  { id: 'sleep', label: '困倦摆烂', tag: 'sleep', prompt: '趴在枕头上打哈欠闭眼流口水，头顶飘着 Zzz，彻底躺平', textOnImage: '晚安' },
  { id: 'work', label: '苦命打工', tag: 'work', prompt: '顶着黑眼圈疯狂敲键盘赶工，灵魂出窍的打工状态', textOnImage: '在忙了' },
  { id: 'daily', label: '干饭贴纸', tag: 'daily', prompt: '双手捧着大碗米饭或奶茶幸福大口吃东西，腮帮鼓鼓', textOnImage: '干饭！' },
  { id: 'mock', label: '嘲讽斜眼', tag: 'speechless', prompt: '单手托腮斜眼坏笑，嘴角上扬带着欠揍又可爱的调侃表情', textOnImage: '略略略' },
  { id: 'ok', label: '收到没问题', tag: 'happy', prompt: '自信地竖起大拇指或比出 OK 手势，闪闪发光很靠谱', textOnImage: '收到' },
])

export function isValidMemePackId(raw) {
  const s = String(raw == null ? '' : raw).trim()
  return Boolean(s && MEME_PACK_ID_RE.test(s) && !isWindowsUnsafeFileName(s))
}

export function isSafeRelMemePath(raw) {
  const rawStr = String(raw == null ? '' : raw)
  if (/[. ]$/.test(rawStr)) return false
  const rel = rawStr.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!rel || !MEME_IMAGE_EXT_RE.test(rel)) return false
  const segs = rel.split('/')
  if (segs.length < 1 || segs.length > 6) return false
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || /[\u0000-\u001f<>:"|?*]/.test(seg)) return false
    if (isWindowsUnsafeFileName(seg)) return false
  }
  return true
}

export function isSafeDrawFileName(raw) {
  const name = String(raw == null ? '' : raw).trim()
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return false
  if (isWindowsUnsafeFileName(name)) return false
  return SAFE_DRAW_FILENAME_RE.test(name)
}

/** 生成微信桥自管静态图 URL（支持子路径拼接）。 */
export function normalizeMemeWorkbenchUrl(packId, relPath, routePrefix = '/dsh-wechat-bridge') {
  const pid = String(packId == null ? '' : packId).trim()
  const rel = String(relPath == null ? '' : relPath).trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!pid || !rel) return ''
  const prefix = String(routePrefix || '/dsh-wechat-bridge').replace(/\/+$/, '')
  return `${prefix}/meme-file?packId=${encodeURIComponent(pid)}&path=${encodeURIComponent(rel)}`
}

/** 兼容解析新版 /dsh-wechat-bridge/meme-file?... 与旧版 /dsh-memes/<packId>/<rel> URL。 */
export function extractPackAndRelFromMemeUrl(urlRaw) {
  const s = String(urlRaw == null ? '' : urlRaw).trim()
  if (!s) return { packId: '', relPath: '' }
  try {
    const u = new URL(s, 'http://localhost')
    if (u.pathname.endsWith('/meme-file')) {
      const packId = String(u.searchParams.get('packId') || '').trim()
      const relPath = String(u.searchParams.get('path') || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
      if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) return null
      return { packId, relPath }
    }
    const m = u.pathname.match(/\/dsh-memes\/([^/]+)\/(.+)$/)
    if (m && m[1] && m[2] && m[1] !== 'memes') {
      const packId = decodeURIComponent(m[1]).trim()
      const relPath = decodeURIComponent(m[2]).trim().replace(/\\/g, '/').replace(/^\/+/, '')
      if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) return null
      return { packId, relPath }
    }
  } catch (error) {}
  return { packId: '', relPath: '' }
}

/**
 * 评估单条表情包元数据质量：
 * - untagged：未打标或文件名占位
 * - suspect：已打标但存在明显质量问题（含套话 / 过短 / 过长 / 缺有效关键词 / 泛化 wechat 分类）
 * - ok：正常或人工已确认（quality_flag === 'manual'）
 */
export function assessMemeQuality(row) {
  if (!是对象(row)) {
    return { status: 'untagged', reasons: ['条目为空'] }
  }
  const qualityFlag = String(row.quality_flag || row.qualityFlag || '').trim().toLowerCase()
  const caption = String(row.caption || '').trim()
  const keywords = String(row.keywords || '').trim()
  const tag = String(row.tag || '').trim().toLowerCase()

  if (isMemeEntryUntagged(row)) {
    const reasons = []
    if (row.captioned_at == null && row.captionedAt == null) reasons.push('尚未打标')
    if (!caption) reasons.push('缺少标题')
    if (!keywords) reasons.push('缺少关键词')
    if (caption && /^(?:\d{10,}(?:_\d+)?|IMG_?\d+|wx_?[A-Za-z0-9_-]+|mmexport\d+|[0-9a-f]{8,})(?:\.[A-Za-z0-9]+)?$/i.test(caption)) {
      reasons.push('标题为文件名占位')
    }
    return { status: 'untagged', reasons: reasons.length ? reasons : ['未打标'] }
  }

  if (qualityFlag === 'manual') {
    return { status: 'ok', reasons: [] }
  }

  const reasons = []
  const compactCap = caption.replace(/[\s\p{P}\p{S}]+/gu, '')
  if (compactCap.length < 2) reasons.push('标题过短')
  if (caption.length > 26) reasons.push('标题过长像看图长文')
  if (BOILERPLATE_CAPTION_RE.test(caption)) reasons.push('包含视觉套话')

  const kwTokens = keywords
    .split(/[\s,，、/|;；]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2)
  if (kwTokens.length < 2) reasons.push('有效搜索关键词不足')

  if (!tag || (tag === 'wechat' && !STANDARD_TAG_SET.has(tag))) {
    reasons.push('情绪分类未细化(wechat)')
  }

  if (reasons.length) {
    return { status: 'suspect', reasons }
  }
  return { status: 'ok', reasons: [] }
}

/** 按重打标模式筛选目标条目：untagged / suspect / force / selected。 */
export function filterMemeRowsByMode(rows, mode = 'untagged', selectedPaths = []) {
  const list = Array.isArray(rows) ? rows : []
  const m = String(mode || 'untagged').trim().toLowerCase()
  if (m === 'selected') {
    const set = new Set(
      (Array.isArray(selectedPaths) ? selectedPaths : [])
        .map((p) => String(p == null ? '' : p).trim().replace(/\\/g, '/').replace(/^\/+/, ''))
        .filter(Boolean),
    )
    return list.filter((r) => {
      const rel = String((r && (r.path || r.relPath)) || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
      return Boolean(rel && set.has(rel))
    })
  }
  if (m === 'force' || m === 'all') {
    return list.slice()
  }
  if (m === 'suspect') {
    return list.filter((r) => {
      const q = assessMemeQuality(r).status
      return q === 'untagged' || q === 'suspect'
    })
  }
  return list.filter((r) => assessMemeQuality(r).status === 'untagged')
}

/**
 * 构造一步到位表情包视觉打标 Prompt：
 * 直接让强视觉模型看图输出结构化 JSON（含图中文字 OCR、精准情绪桶、梗名标题、高频检索词）。
 */
export function buildMemeRetagVisionPrompt({
  userHint = '',
  oldCaption = '',
  oldTag = '',
  isStoryboard = false,
} = {}) {
  const hint = sanitizeMemeText(userHint, 180)
  const prevCap = sanitizeMemeText(oldCaption, 40)
  const prevTag = sanitizeMemeTag(oldTag, '')
  const lines = [
    '你是微信斗图表情包图库的专业编目助手。请直接观察这张表情包图片，精准提炼其文字梗意、主体特征、核心情绪与聊天使用场景。',
    isStoryboard
      ? '注意：这是一张动图的多帧拼接图（按从左到右、从上到下顺序），请结合连贯动作判断情绪与梗意。'
      : '',
    hint ? `【人工补充语境（高优先级参考，请据此纠正偏差）】：${hint}` : '',
    prevCap && !hint ? `（仅供参考，旧标题可能不准请以真实画面为准：${prevTag ? `[${prevTag}] ` : ''}${prevCap}）` : '',
    '请严格只输出单行合法 JSON，不要输出 markdown 代码块、前言或任何解释：',
    '{"tag":"必须且只能选 happy/angry/sad/shy/confused/surprised/speechless/sleep/work/like/see/meow/daily 之一","caption":"6~14字精炼中文梗名或情绪标题","keywords":"4~6个高频聊天搜索词，用空格分隔","ocrText":"图中原始文字，没有文字则为空串"}',
    '硬性要求：',
    '1. 若图中有清晰中文/英文梗字，ocrText 如实提取，caption 必须体现图中文字的真实梗意或笑点；',
    '2. caption 严禁出现「画面中」「图中」「这是一张」「表情包」「无文字」「白色背景」等套话；',
    '3. keywords 需覆盖：角色/动物特征 + 核心情绪 + 图中关键词 + 适用聊天语气（如：嘲讽 答应 晚安 贴贴 破防）。',
  ].filter(Boolean)
  return lines.join('\n')
}

/**
 * 解析一步到位视觉打标 JSON（兼容 markdown 围栏）；
 * 返回 { tag, caption, keywords, ocrText }，无法解析 JSON 时返回 null 以便回退两段式精炼。
 */
export function parseMemeRetagResult(rawText, opts = {}) {
  const s = String(rawText == null ? '' : rawText).trim()
  if (!s) return null
  const stripped = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  // 用字符串/转义感知的括号配平扫描替代贪婪正则，逐段尝试合法 JSON。
  for (let start = stripped.indexOf('{'); start >= 0; start = stripped.indexOf('{', start + 1)) {
    let depth = 0
    let inString = false
    let escaped = false
    let end = -1
    for (let i = start; i < stripped.length; i += 1) {
      const ch = stripped[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') { inString = true; continue }
      if (ch === '{') depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) { end = i; break }
      }
    }
    if (end < 0) continue
    const candidate = stripped.slice(start, end + 1)
    let obj = null
    try {
      obj = JSON.parse(candidate)
    } catch (error) {
      continue
    }
    if (!是对象(obj)) continue
    const base = parseRefinedStickerMeta(candidate, opts)
    if (!base) continue
    const ocrText = sanitizeMemeText(obj.ocrText ?? obj.ocr_text ?? obj.text ?? '', 80)
    let caption = base.caption
      .replace(/^(?:画面中|图中|这是一张|图片显示)[:：]?\s*/g, '')
      .trim()
    if (!caption) caption = base.caption
    const tag = STANDARD_TAG_SET.has(base.tag)
      ? base.tag
      : inferMemeTagFromText(`${caption} ${base.keywords} ${ocrText}`, opts.fallbackTag || 'daily')
    return {
      tag,
      caption: sanitizeMemeText(caption, 40),
      keywords: sanitizeMemeText(base.keywords, 120),
      ocrText,
    }
  }
  return null
}

/** 构造「单张表情包重画二创」给 Gemini 网页版的画图指令。 */
export function buildWorkbenchRedrawInstruction({
  userPrompt = '',
  style = '',
  keepCharacter = true,
  stickerFriendly = true,
} = {}) {
  const req = sanitizeMemeText(userPrompt, 300)
  const st = sanitizeMemeText(style, 60)
  const parts = [
    '请以我上传的参考表情包图片为蓝本进行二次创作重画，直接生成一张高质量新图（只输出图片，不要文字解释）：',
    keepCharacter ? '1. 保留参考图中主体角色的外貌特征、发型/动物形态与配色辨识度；' : '1. 参考原图的构图与神态，但可按要求重新演绎角色造型；',
    req ? `2. 核心修改要求：${req}；` : '2. 将画面重绘得更加精致清晰、表情动作更具戏剧张力；',
    st ? `3. 画面风格：${st}；` : '3. 画面风格：干净精致的动漫/Q版聊天表情包质感，线条清晰，色彩明快；',
    stickerFriendly
      ? '4. 聊天贴纸构图约束：主体居中占画面约 75%，使用纯白或极简浅色干净背景，边缘利落无杂物、无水印、无边框，缩成小图时表情依然一眼看清。'
      : '4. 构图完整清晰，无水印、无多余乱码文字。',
  ]
  return parts.join('\n')
}

/** 构造「按人设 + 情绪批量生成整套表情包」的单张绘图指令。 */
export function buildBatchEmotionPrompt({
  personaName = '',
  personaHint = '',
  emotionLabel = '',
  emotionPrompt = '',
  textOnImage = '',
  style = '',
  extraPrompt = '',
  hasRefImage = true,
  refLabels = [],
} = {}) {
  const name = sanitizeMemeText(personaName, 30) || '主角'
  const hint = sanitizeMemeText(personaHint, 120)
  const eLabel = sanitizeMemeText(emotionLabel, 24)
  const ePrompt = sanitizeMemeText(emotionPrompt, 200)
  const textOverlay = sanitizeMemeText(textOnImage, 16)
  const st = sanitizeMemeText(style, 60) || 'Q版二头身可爱二次元贴纸画风，粗细适中的柔和描边，清新明亮赛璐璐上色'
  const extra = sanitizeMemeText(extraPrompt, 160)
  const labels = (Array.isArray(refLabels) ? refLabels : []).filter(Boolean)

  const lines = [
    '请直接生成一张微信聊天表情包贴纸插画（只输出单张图片，不要拼图/九宫格，不要文字回复）：',
    hasRefImage
      ? `1. 角色一致性：严格参考上传的立绘参考图${labels.length ? `（${labels.join('、')}）` : ''}还原「${name}」的发型、发色、瞳色、服饰标志与萌点，不要擅自换人；`
      : `1. 主角设定：${name}${hint ? `（${hint}）` : ''}；`,
    `2. 表情与动作：主题为「${eLabel || '日常表情'}」——${ePrompt || eLabel || '可爱生动的情绪表情'}，面部表情与肢体动作夸张有感染力，半身或大头特写；`,
    `3. 画面风格：${st}${extra ? `；附加要求：${extra}` : ''}；`,
    textOverlay
      ? `4. 贴纸文字：在画面空白角落配清晰可爱、易读的中文手写/卡通大字「${textOverlay}」，切勿遮挡脸部，不要出现其他乱码字符；`
      : '4. 画面内不要添加任何文字、字母或水印；',
    '5. 构图规范：单格单张独立表情（严禁多格分镜/角色设定三视图），角色居中留白适中，纯白或极简柔和纯色背景，缩略图清晰醒目。',
  ]
  return lines.join('\n')
}

/** 校验并归一化「人设批量生成表情包」入参。 */
export function normalizeWorkbenchBatchInput(raw) {
  const body = 是对象(raw) ? raw : {}
  const personaId = String(body.personaId || '').trim()
  const castIds = Array.isArray(body.castIds)
    ? [...new Set(body.castIds.map((x) => String(x == null ? '' : x).trim()).filter(Boolean))].slice(0, 2)
    : []
  const refVariant = String(body.refVariant || 'chibi').trim().toLowerCase() === 'adult' ? 'adult' : 'chibi'
  const targetPackId = String(body.targetPackId || '').trim() || 'dsh-meme-user'
  if (!isValidMemePackId(targetPackId)) {
    return { ok: false, error: '目标图库 ID 不合法（仅允许字母/数字/连字符/下划线，1~60位）' }
  }
  const targetPackName = sanitizeMemeText(body.targetPackName || '', 40)
  const style = sanitizeMemeText(body.style || '', 80)
  const extraPrompt = sanitizeMemeText(body.extraPrompt || '', 180)
  const autoTag = body.autoTag !== false

  const rawEmotions = Array.isArray(body.emotions) ? body.emotions : []
  const emotions = []
  for (const item of rawEmotions) {
    if (typeof item === 'string') {
      const label = sanitizeMemeText(item, 24)
      if (!label) continue
      const preset = DEFAULT_STICKER_EMOTIONS.find((x) => x.id === label || x.label === label)
      emotions.push(preset ? { ...preset } : {
        id: `custom-${emotions.length + 1}`,
        label,
        tag: inferMemeTagFromText(label, 'daily'),
        prompt: label,
        textOnImage: '',
      })
    } else if (是对象(item)) {
      const label = sanitizeMemeText(item.label || item.prompt || '', 24)
      const prompt = sanitizeMemeText(item.prompt || item.label || '', 180)
      if (!label && !prompt) continue
      const rawTag = sanitizeMemeTag(item.tag, '')
      const tag = STANDARD_TAG_SET.has(rawTag)
        ? rawTag
        : inferMemeTagFromText(`${label} ${prompt}`, 'daily')
      emotions.push({
        id: sanitizeMemeTag(item.id || `e${emotions.length + 1}`, `e${emotions.length + 1}`),
        label: label || prompt.slice(0, 12),
        tag,
        prompt: prompt || label,
        textOnImage: sanitizeMemeText(item.textOnImage || '', 16),
      })
    }
    if (emotions.length >= 20) break
  }

  if (!emotions.length) {
    return { ok: false, error: '请至少选择或填写 1 个表情情绪' }
  }

  return {
    ok: true,
    data: {
      personaId,
      castIds,
      refVariant,
      targetPackId,
      targetPackName,
      style,
      extraPrompt,
      autoTag,
      emotions,
    },
  }
}
