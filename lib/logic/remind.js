// lib/logic/remind.js — wx_remind 时间解析 / 周期计划 / 外人限额
import shared from './shared.js'
import { isAnonymousSpeakerKey, normalizeNickname } from './profile_mood.js'
import { formatLocalDateStr } from './session_memory.js'
const { 是对象, 串们, 数, 数或默认, 夹数 } = shared
// 私有副本：与 profile_mood 的脏键护栏保持一致
const 是危险键 = (k) => ['__proto__', 'constructor', 'prototype'].includes(k)
// ---------- 微信轻提醒（wx_remind：持久化定时提醒纯逻辑，默认全开放 + 外人安全限额）----------

const 提醒最小提前毫秒 = 30_000

const 提醒最大跨度毫秒 = 30 * 24 * 3600_000

const 提醒历史保留毫秒 = 7 * 24 * 3600_000

const 提醒过期宽限毫秒 = 24 * 3600_000


/**
 * 解析提醒触发时间（本机时区）：
 *   - 支持 `delay_minutes`（1..43200 分钟，支持小数如 0.5）
 *   - 支持 `at`：相对中文（如「30分钟后」「半小时后」「1小时30分后」「2天后」）
 *     或绝对时间（「21:30」「明天 09:00」「后天 8:30」「2026-12-06 10:00」「12-06 10:00」/ ISO）
 *
 * @param {{ delay_minutes?: unknown, at?: unknown }} args
 * @param {number} [nowMs]
 * @returns {{ ok: boolean, dueAt: number, reason: string }}
 */
export function parseReminderTime(args = {}, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  const rawDelay = args && (args.delay_minutes ?? args.delayMinutes ?? args.minutes)
  if (rawDelay !== undefined && rawDelay !== null && String(rawDelay).trim() !== '') {
    const mins = Number(rawDelay)
    if (!Number.isFinite(mins) || mins <= 0) {
      return { ok: false, dueAt: 0, reason: 'delay_minutes 必须是大于 0 的数字（单位：分钟）' }
    }
    const deltaMs = Math.round(mins * 60_000)
    if (deltaMs < 提醒最小提前毫秒) {
      return { ok: false, dueAt: 0, reason: '提醒时间至少提前 30 秒（建议至少 1 分钟）' }
    }
    if (deltaMs > 提醒最大跨度毫秒) {
      return { ok: false, dueAt: 0, reason: '单次提醒最多支持提前 30 天内' }
    }
    return { ok: true, dueAt: now + deltaMs, reason: '' }
  }

  const atStr = String((args && (args.at ?? args.time ?? args.when)) || '').trim()
  if (!atStr) {
    return { ok: false, dueAt: 0, reason: '请提供提醒时间：填 delay_minutes（几分钟后）或 at（如 "21:30"、"明天 09:00"、"30分钟后"）' }
  }

  // 1) 相对中文表达：半小时后 / X小时Y分钟后 / X分钟后 / X天后
  const norm = atStr.replace(/：/g, ':').replace(/\s+/g, ' ').trim()
  if (/^半(?:个)?小时(?:以?后|之后)?$/.test(norm)) {
    return { ok: true, dueAt: now + 30 * 60_000, reason: '' }
  }
  const relHm = norm.match(/^(\d+(?:\.\d+)?)\s*(?:个)?小时\s*(?:零\s*)?(?:(\d+)\s*分(?:钟)?)?(?:以?后|之后)?$/)
  if (relHm) {
    const ms = Math.round(parseFloat(relHm[1]) * 3600_000 + (parseInt(relHm[2] || '0', 10) || 0) * 60_000)
    if (ms < 提醒最小提前毫秒 || ms > 提醒最大跨度毫秒) {
      return { ok: false, dueAt: 0, reason: '提醒时间需在 30 秒后至 30 天内' }
    }
    return { ok: true, dueAt: now + ms, reason: '' }
  }
  const relMin = norm.match(/^(\d+(?:\.\d+)?)\s*分(?:钟)?(?:以?后|之后)?$/)
  if (relMin) {
    const ms = Math.round(parseFloat(relMin[1]) * 60_000)
    if (ms < 提醒最小提前毫秒 || ms > 提醒最大跨度毫秒) {
      return { ok: false, dueAt: 0, reason: '提醒时间需在 30 秒后至 30 天内' }
    }
    return { ok: true, dueAt: now + ms, reason: '' }
  }
  const relDay = norm.match(/^(\d+)\s*天(?:以?后|之后)?$/)
  if (relDay) {
    const ms = parseInt(relDay[1], 10) * 86400_000
    if (ms < 提醒最小提前毫秒 || ms > 提醒最大跨度毫秒) {
      return { ok: false, dueAt: 0, reason: '提醒时间需在 30 天内' }
    }
    return { ok: true, dueAt: now + ms, reason: '' }
  }

  // 2) 今天 / 明天 / 后天 + HH:mm 或纯 HH:mm
  const dNow = new Date(now)
  const dayTime = norm.match(/^(?:(今天|明天|后天)\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (dayTime) {
    const dayTag = dayTime[1] || ''
    const hh = parseInt(dayTime[2], 10)
    const mm = parseInt(dayTime[3], 10)
    const ss = parseInt(dayTime[4] || '0', 10)
    if (hh > 23 || mm > 59 || ss > 59) {
      return { ok: false, dueAt: 0, reason: `时间格式不合法：${atStr}` }
    }
    const target = new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate(), hh, mm, ss, 0)
    if (dayTag === '明天') target.setDate(target.getDate() + 1)
    else if (dayTag === '后天') target.setDate(target.getDate() + 2)
    else if (!dayTag && target.getTime() <= now + 10_000) {
      // 未指定日期且今天该时刻已过，自动顺延到明天
      target.setDate(target.getDate() + 1)
    }
    const ts = target.getTime()
    if (ts < now + 提醒最小提前毫秒) {
      return { ok: false, dueAt: 0, reason: '指定时间已过或太近，请至少提前 1 分钟' }
    }
    if (ts > now + 提醒最大跨度毫秒) {
      return { ok: false, dueAt: 0, reason: '提醒时间不能超过 30 天' }
    }
    return { ok: true, dueAt: ts, reason: '' }
  }

  // 3) YYYY-MM-DD HH:mm / MM-DD HH:mm
  const ymd = norm.match(/^(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (ymd) {
    const 显式年份 = Boolean(ymd[1])
    const yr = 显式年份 ? parseInt(ymd[1], 10) : dNow.getFullYear()
    const mo = parseInt(ymd[2], 10)
    const da = parseInt(ymd[3], 10)
    const hh = parseInt(ymd[4], 10)
    const mm = parseInt(ymd[5], 10)
    const ss = parseInt(ymd[6] || '0', 10)
    if (mo < 1 || mo > 12 || da < 1 || da > 31 || hh > 23 || mm > 59 || ss > 59) {
      return { ok: false, dueAt: 0, reason: `日期或时间不合法：${atStr}` }
    }
    const 造目标 = (y) => new Date(y, mo - 1, da, hh, mm, ss, 0)
    let target = 造目标(yr)
    // 拦截 02-31 之类被 Date 静默溢出的无效日期
    if (
      target.getFullYear() !== yr
      || target.getMonth() !== mo - 1
      || target.getDate() !== da
      || target.getHours() !== hh
      || target.getMinutes() !== mm
      || target.getSeconds() !== ss
    ) {
      return { ok: false, dueAt: 0, reason: `日期或时间不合法：${atStr}` }
    }
    let ts = target.getTime()
    // 未显式指定年份且同年已过期时，自动尝试下一年（仍受 30 天上限约束）
    if (!显式年份 && Number.isFinite(ts) && ts < now + 提醒最小提前毫秒) {
      const 次年 = yr + 1
      const 明年目标 = 造目标(次年)
      if (
        !(
          明年目标.getFullYear() === 次年
          && 明年目标.getMonth() === mo - 1
          && 明年目标.getDate() === da
          && 明年目标.getHours() === hh
          && 明年目标.getMinutes() === mm
          && 明年目标.getSeconds() === ss
        )
      ) {
        return { ok: false, dueAt: 0, reason: `日期或时间不合法：${atStr}` }
      }
      target = 明年目标
      ts = target.getTime()
    }
    if (!Number.isFinite(ts) || ts < now + 提醒最小提前毫秒) {
      return { ok: false, dueAt: 0, reason: '指定的日期时间已过或太近' }
    }
    if (ts > now + 提醒最大跨度毫秒) {
      return { ok: false, dueAt: 0, reason: '提醒时间不能超过 30 天' }
    }
    return { ok: true, dueAt: ts, reason: '' }
  }

  // 4) 标准 ISO 时间兜底
  const parsedIso = Date.parse(norm)
  if (Number.isFinite(parsedIso)) {
    if (parsedIso < now + 提醒最小提前毫秒) {
      return { ok: false, dueAt: 0, reason: '指定时间已过或太近' }
    }
    if (parsedIso > now + 提醒最大跨度毫秒) {
      return { ok: false, dueAt: 0, reason: '提醒时间不能超过 30 天' }
    }
    return { ok: true, dueAt: parsedIso, reason: '' }
  }

  return { ok: false, dueAt: 0, reason: `无法识别提醒时间「${atStr}」，请用如 "30分钟后"、"21:30"、"明天 09:00" 或传 delay_minutes` }
}


/** 生成小写串及「小写下标 → 原串下标」映射，规避 İ 等大小写展开后长度变化导致的索引偏移。 */
function 构建小写映射(raw) {
  const src = String(raw == null ? '' : raw)
  const map = []
  let low = ''
  let origIdx = 0
  for (const ch of src) {
    const chLow = ch.toLowerCase()
    low += chLow
    for (let i = 0; i < chLow.length; i++) map.push(origIdx)
    origIdx += ch.length
  }
  map.push(origIdx)
  return { low, map }
}


/** 按 Unicode codepoint 做大小写不敏感前缀匹配，返回原串命中的 UTF-16 长度；不匹配返回 -1。 */
function 匹配低化前缀(raw, targetLow) {
  const src = String(raw == null ? '' : raw)
  const target = String(targetLow == null ? '' : targetLow)
  if (!target) return 0
  let lowLen = 0
  let i = 0
  while (i < src.length && lowLen < target.length) {
    const cp = src.codePointAt(i)
    const ch = String.fromCodePoint(cp)
    const chLow = ch.toLowerCase()
    if (!target.startsWith(chLow, lowLen)) return -1
    lowLen += chLow.length
    i += ch.length
  }
  return lowLen === target.length ? i : -1
}


/** 格式化提醒时间为易读中文（带今天/明天标签）。 */
export function formatReminderTime(dueAt, nowMs = Date.now()) {
  const ts = Number(dueAt)
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const d = new Date(ts)
  const n = new Date(nowMs)
  const pad = (x) => String(x).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const dayKey = (x) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`
  const tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1)
  if (dayKey(d) === dayKey(n)) return `今天 ${hm}`
  if (dayKey(d) === dayKey(tomorrow)) return `明天 ${hm}`
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
}


/**
 * 将群聊 @ 目标（可能是外号、曾用名、昵称简写或真名）结合人物卡还原为真实微信名，
 * 显著提升微信 4.2 选人框的真 @ 命中率。未命中或多人歧义时原样返回。
 *
 * @param {unknown} rawTarget
 * @param {Record<string, any>|null|undefined} profiles
 * @returns {string}
 */
export function resolveMentionTarget(rawTarget, profiles) {
  const s = String(rawTarget == null ? '' : rawTarget)
    .replace(/^[@＠]+/, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 40)
  if (!s) return ''
  if (!是对象(profiles)) return s

  const low = s.toLowerCase()
  const rows = Object.entries(profiles).filter(([, v]) => 是对象(v) && String(v.name || '').trim())
  // 1) 精确命中真实微信名
  for (const [, p] of rows) {
    const nm = String(p.name || '').trim()
    if (nm.toLowerCase() === low) return nm
  }
  // 2) 精确命中人物卡首选外号、多外号池（nicknames）或曾用名（aliases）
  for (const [, p] of rows) {
    const nm = String(p.name || '').trim()
    const nick = String(p.nickname || '').trim()
    if (nick && nick.toLowerCase() === low) return nm
    const nicks = Array.isArray(p.nicknames) ? p.nicknames : []
    if (nicks.some((a) => String(a || '').trim().toLowerCase() === low)) return nm
    const aliases = Array.isArray(p.aliases) ? p.aliases : []
    if (aliases.some((a) => String(a || '').trim().toLowerCase() === low)) return nm
  }
  // 3) 长度 >= 2 时尝试对真名/外号/别名池做唯一子串匹配（例如「好梦」→「一次好梦？」），多候选歧义时不猜
  if (s.length >= 2) {
    const hits = new Set()
    for (const [, p] of rows) {
      const nm = String(p.name || '').trim()
      const nick = String(p.nickname || '').trim()
      const nicks = Array.isArray(p.nicknames) ? p.nicknames : []
      if (
        nm.toLowerCase().includes(low)
        || (nick && nick.toLowerCase().includes(low))
        || nicks.some((a) => String(a || '').trim().toLowerCase().includes(low))
      ) {
        hits.add(nm)
      }
    }
    if (hits.size === 1) return [...hits][0]
  }
  return s
}


const 通用占位人名集 = new Set(['群友', '群里的人', '对方', '某人', '所有人', 'everyone', 'all'])

const 点名后边界正则 = /^(?:$|[\s\u2005,，。.!！?？、:：;；)）】\]》~～])/


/**
 * 群聊 wx_say 真 @ 双防呆纯函数：
 *   1) 自动升真 @：没传 mention 但正文开头手打了「@熟人/主人/当前说话人」时，自动提取进 mentions 并剥掉开头纯文本；
 *   2) 剥重防叠两遍：同时传了 mention 又在正文开头手打了「@同一人（含外号/曾用名/真名）」时，自动剥掉开头重复的 @ 文本。
 * 非群聊或未知词（如邮箱、不存在的梗词）保持原样不误伤；剥完正文变空且无附带图时保留原文不误拦。
 *
 * @param {string} rawText
 * @param {string|string[]} rawMention
 * @param {{ isGroup?: boolean, profiles?: Record<string, any>|null, owners?: string[], speakerName?: string, hasImages?: boolean, limit?: number }} [opts]
 * @returns {{ text: string, mentions: string[], extractedFromText: string[], strippedLeading: boolean }}
 */
export function extractLeadingMentionsFromText(rawText, rawMention, opts = {}) {
  const origText = String(rawText == null ? '' : rawText)
  const isGroup = Boolean(opts && opts.isGroup)
  const limit = Math.max(1, Math.min(5, Number((opts && opts.limit) || 3) || 3))
  if (!isGroup) {
    return { text: origText, mentions: [], extractedFromText: [], strippedLeading: false }
  }

  const profiles = 是对象(opts && opts.profiles) ? opts.profiles : null
  const explicitRaw = 归一提醒点名列(rawMention, limit)
  const mentions = []
  const explicitResolvedSet = new Set()

  const 加入真名 = (name) => {
    const resolved = resolveMentionTarget(name, profiles)
    const clean = String(resolved || '').replace(/^[@＠]+/, '').replace(/[\r\n\t]+/g, '').trim().slice(0, 24)
    if (!clean) return ''
    if (!mentions.some((m) => m.toLowerCase() === clean.toLowerCase()) && mentions.length < limit) {
      mentions.push(clean)
    }
    return clean
  }

  for (const r of explicitRaw) {
    const clean = 加入真名(r)
    if (clean) explicitResolvedSet.add(clean.toLowerCase())
  }

  // 构建可识别的「表面称呼 -> 解析真名」词表（含人物卡真名/外号/曾用名、主人名、本轮说话人及显式 mention 本身）
  const surfaceMap = new Map() // low(surface) -> { surface, resolved, isExplicit }
  const 登记称呼 = (surface, resolved, isExplicit = false) => {
    const s = String(surface == null ? '' : surface).replace(/^[@＠]+/, '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32)
    if (!s || /^wxid_/i.test(s) || /@chatroom$/i.test(s) || 通用占位人名集.has(s.toLowerCase())) return
    const res = String(resolved || s).trim()
    if (!res) return
    const key = s.toLowerCase()
    const prev = surfaceMap.get(key)
    if (!prev || (isExplicit && !prev.isExplicit)) {
      surfaceMap.set(key, { surface: s, resolved: res, isExplicit: Boolean(isExplicit) })
    }
  }

  if (profiles) {
    for (const [, p] of Object.entries(profiles)) {
      if (!是对象(p)) continue
      const nm = String(p.name || '').trim()
      if (!nm) continue
      const isExp = explicitResolvedSet.has(nm.toLowerCase())
      登记称呼(nm, nm, isExp)
      if (p.nickname) 登记称呼(p.nickname, nm, isExp)
      if (Array.isArray(p.nicknames)) {
        for (const n of p.nicknames) 登记称呼(n, nm, isExp)
      }
      if (Array.isArray(p.aliases)) {
        for (const a of p.aliases) 登记称呼(a, nm, isExp)
      }
    }
  }

  for (const ow of Array.isArray(opts && opts.owners) ? opts.owners : []) {
    const s = String(ow == null ? '' : ow).trim()
    if (!s || /^wxid_/i.test(s)) continue
    const res = resolveMentionTarget(s, profiles) || s
    登记称呼(s, res, explicitResolvedSet.has(res.toLowerCase()))
  }

  const speaker = String((opts && opts.speakerName) || '').trim()
  if (speaker) {
    const res = resolveMentionTarget(speaker, profiles) || speaker
    登记称呼(speaker, res, explicitResolvedSet.has(res.toLowerCase()))
  }

  for (const r of explicitRaw) {
    const res = resolveMentionTarget(r, profiles) || r
    登记称呼(r, res, true)
    登记称呼(res, res, true)
  }

  const candidates = [...surfaceMap.values()].sort((a, b) => b.surface.length - a.surface.length)
  if (!candidates.length || !/^\s*[@＠]/.test(origText)) {
    return { text: origText, mentions, extractedFromText: [], strippedLeading: false }
  }

  let rest = origText
  const extractedFromText = []
  let strippedCount = 0

  while (strippedCount < limit + 2) {
    const mHead = rest.match(/^\s*[@＠](.+)$/s)
    if (!mHead) break
    const afterAt = mHead[1]
    let hit = null
    for (const cand of candidates) {
      const consumed = 匹配低化前缀(afterAt, cand.surface.toLowerCase())
      if (consumed < 0) continue
      const tail = afterAt.slice(consumed)
      if (!点名后边界正则.test(tail)) continue
      hit = { cand, tail }
      break
    }
    if (!hit) break

    const resLow = hit.cand.resolved.toLowerCase()
    const alreadyIn = mentions.some((m) => m.toLowerCase() === resLow)
    if (!alreadyIn) {
      if (mentions.length >= limit) break
      mentions.push(hit.cand.resolved)
      extractedFromText.push(hit.cand.resolved)
    }

    // 剥掉紧跟在 @名字 后的空白或逗号/冒号（如 "@大酱法师，快看" -> "快看"），保留换行后的主体
    rest = hit.tail.replace(/^[\u2005 \t]*[,，、:：]?[\u2005 \t]*/, '')
    strippedCount += 1
  }

  if (strippedCount === 0) {
    return { text: origText, mentions, extractedFromText, strippedLeading: false }
  }

  const trimmedRest = rest.trim()
  const hasImages = Boolean(opts && opts.hasImages)
  if (!trimmedRest && !hasImages) {
    // 只有裸 "@某人" 且无附带图：避免把正文剥空导致上游误拦空消息，回退保留原正文且不叠加真 @
    return {
      text: origText,
      mentions: explicitRaw.map((x) => resolveMentionTarget(x, profiles)).filter(Boolean).slice(0, limit),
      extractedFromText: [],
      strippedLeading: false,
    }
  }
  return {
    text: trimmedRest,
    mentions,
    extractedFromText,
    strippedLeading: true,
  }
}


// 正文裸扫停用词：显式 @ 仍可命中，但非 @ 正文里不触发裸扫，防常见泛称误注无关画像。
const 正文裸扫停用词集 = new Set([
  '群友', '群里的人', '对方', '某人', '所有人', '大家', '各位', '老板', '大佬', '大神',
  '哥哥', '姐姐', '妹妹', '弟弟', '兄弟', '姐妹', '朋友', '哥们', '师傅', '老师', '同学',
  '宝宝', '宝贝', '猫猫', '狗狗', '小猫', '小狗', '鲸鱼', '小鲸鱼', '主人', '系统', '管理员',
  '测试', '哈哈', '好的', '可以', '什么', '这个', '那个', '今天', '明天', '昨天', '现在',
])


// 常见英文词：正文裸扫要求大小写严格一致（例如 `Less今天来吗` 命中 `Less`，`more or less` 不误中）。
const 裸扫严格大小写英文词集 = new Set([
  'less', 'more', 'cat', 'dog', 'max', 'may', 'will', 'mark', 'just', 'like', 'good', 'nice',
  'test', 'code', 'file', 'data', 'time', 'line', 'name', 'text', 'chat', 'help', 'info',
  'true', 'false', 'null', 'none', 'user', 'bot', 'admin', 'open', 'play', 'game', 'work',
  'star', 'moon', 'fish', 'bird', 'king', 'queen', 'blue', 'pink', 'dark', 'cool', 'free',
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was', 'one', 'our',
  'out', 'yes', 'new', 'now', 'how', 'who', 'why', 'what', 'this', 'that', 'with', 'from', 'have',
])


const 纯ASCII正则 = /^[\x00-\x7f]+$/

const ASCII词字符正则 = /[A-Za-z0-9_]/

const 邮箱前导字符正则 = /[A-Za-z0-9._+-]/

const 含有效文字正则 = /[A-Za-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/


function 清洗入站扫描正文(rawText) {
  const src = String(rawText == null ? '' : rawText)
  if (!src) return ''
  return src
    .split('\n')
    .map((line) => {
      // 跳过群批包装头：`（「测试群」刚才在聊：`
      if (/^（「[^」]+」刚才在聊[：:]\s*$/.test(line.trim())) return ''
      // 剥离行首发言署名：`[04:29] 继德：`（行首发言人已由通道 A 处理）
      let s = line.replace(/^\s*\[\d{1,2}:\d{2}(?::\d{2})?\]\s+[^：\n:]{1,40}[：:]/, '')
      // 剥离 URL 与入站短引用占位，避免随机 hex / 链接片段撞短英文名
      s = s
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ')
        .replace(/\[(?:表情包|图)#[0-9a-f]{6,16}\]/gi, ' ')
      return s
    })
    .filter(Boolean)
    .join('\n')
}


/**
 * 入站双通道 · 通道 B（纯只读）：
 * 从入站消息正文中扫描被 `@` 或直接点名提及的非主人熟人人物卡，供顶部熟人画像注入。
 *   - 绝不修改 profiles，不增加 count，不改 lastSeen；
 *   - 自动排除主人、排除通道 A 已处理的发言人（excludeIds / excludeNames）；
 *   - 显式 `@目标` 支持真名/外号/别名池/曾用名与唯一子串兜底，并跳过邮箱 `@`；
 *   - 正文直接点名施加单字禁扫、纯 ASCII >=3 + 词边界、停用词与常见英文词大小写护栏。
 *
 * @param {unknown} rawText
 * @param {Record<string, any>|null|undefined} profiles
 * @param {{
 *   excludeIds?: Iterable<string>,
 *   excludeNames?: Iterable<string>,
 *   isMasterFn?: ((id: string, name: string) => boolean)|null,
 *   limit?: number,
 * }} [opts]
 * @returns {Array<{ key: string, profile: any, matchedBy: 'at'|'text', matchedTerm: string }>}
 */
export function extractMentionedProfilesFromText(rawText, profiles, opts = {}) {
  const body = 清洗入站扫描正文(rawText)
  if (!body || !是对象(profiles)) return []

  const limit = Math.max(1, Math.min(10, Math.floor(Number(opts.limit) || 5)))
  const isMasterFn = typeof opts.isMasterFn === 'function' ? opts.isMasterFn : null

  const exIds = new Set()
  if (opts.excludeIds) {
    for (const x of opts.excludeIds) {
      const s = String(x == null ? '' : x).trim().toLowerCase()
      if (s) exIds.add(s)
    }
  }
  const exNames = new Set()
  if (opts.excludeNames) {
    for (const x of opts.excludeNames) {
      const s = String(x == null ? '' : x).trim().toLowerCase()
      if (s) exNames.add(s)
    }
  }

  // 过滤可用非主人、非排除人物卡，并建立「称呼词 -> 人物卡列表」
  const eligible = []
  const termBuckets = new Map() // low(term) -> Array<{ term, key, profile }>

  const 登记词 = (rawTerm, key, profile) => {
    const t = String(rawTerm == null ? '' : rawTerm)
      .replace(/^[@＠]+/, '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 32)
    if (!t || /^wxid_/i.test(t) || /@chatroom$/i.test(t) || 通用占位人名集.has(t.toLowerCase())) return
    if (!含有效文字正则.test(t)) return
    const low = t.toLowerCase()
    let arr = termBuckets.get(low)
    if (!arr) {
      arr = []
      termBuckets.set(low, arr)
    }
    if (!arr.some((x) => x.key === key)) {
      arr.push({ term: t, key, profile })
    }
  }

  for (const [key, p] of Object.entries(profiles)) {
    if (!是对象(p) || 是危险键(key)) continue
    const nm = String(p.name == null ? '' : p.name).replace(/\s+/g, ' ').trim()
    if (!nm || isAnonymousSpeakerKey(key, nm)) continue
    if (isMasterFn && isMasterFn(key, nm)) continue
    if (exIds.has(key.toLowerCase()) || exNames.has(nm.toLowerCase())) continue
    eligible.push({ key, name: nm, profile: p })
    登记词(nm, key, p)
    const nick = normalizeNickname(p.nickname)
    if (nick) 登记词(nick, key, p)
    if (Array.isArray(p.nicknames)) {
      for (const n of p.nicknames) {
        const clean = normalizeNickname(n)
        if (clean) 登记词(clean, key, p)
      }
    }
    if (Array.isArray(p.aliases)) {
      for (const a of p.aliases) 登记词(a, key, p)
    }
  }

  if (!eligible.length || !termBuckets.size) return []

  // 只把无歧义词（映射到唯一人物卡）放入自动扫描词表，按长度降序优先长词
  const uniqueTerms = []
  for (const [low, list] of termBuckets.entries()) {
    if (list.length !== 1) continue
    const item = list[0]
    uniqueTerms.push({ ...item, low, isAscii: 纯ASCII正则.test(item.term) })
  }
  uniqueTerms.sort((a, b) => b.term.length - a.term.length)

  const hits = []
  const hitKeys = new Set()
  const 记录命中 = (key, profile, matchedBy, matchedTerm) => {
    if (hitKeys.has(key) || hits.length >= limit) return
    hitKeys.add(key)
    hits.push({ key, profile, matchedBy, matchedTerm })
  }

  const { low: bodyLow, map: bodyLowMap } = 构建小写映射(body)

  // 第一层：扫描显式 `@` / `＠`
  for (let i = 0; i < body.length && hits.length < limit; i++) {
    const ch = body[i]
    if (ch !== '@' && ch !== '＠') continue
    if (i > 0 && 邮箱前导字符正则.test(body[i - 1])) continue

    const after = body.slice(i + 1)
    let matchedAt = false

    for (const cand of uniqueTerms) {
      const consumed = 匹配低化前缀(after, cand.low)
      if (consumed < 0) continue
      const tail = after.slice(consumed)
      const tailChar = tail ? tail[0] : ''
      if (cand.term.length === 1) {
        if (!点名后边界正则.test(tail)) continue
      } else if (ASCII词字符正则.test(cand.term[cand.term.length - 1])) {
        if (tailChar && ASCII词字符正则.test(tailChar)) continue
      }
      记录命中(cand.key, cand.profile, 'at', cand.term)
      matchedAt = true
      break
    }

    if (!matchedAt) {
      // 唯一子串兜底（如 `@好梦` -> `一次好梦？`），多候选歧义时不猜
      const mTok = after.match(/^([^\s\u2005,，。.!！?？、:：;；)）】\]》~～@＠]{2,32})/)
      if (mTok) {
        const tokLow = mTok[1].toLowerCase()
        const subHits = []
        for (const e of eligible) {
          const nick = normalizeNickname(e.profile.nickname).toLowerCase()
          const nicks = Array.isArray(e.profile.nicknames) ? e.profile.nicknames : []
          const aliases = Array.isArray(e.profile.aliases) ? e.profile.aliases : []
          const ok = e.name.toLowerCase().includes(tokLow)
            || (nick && nick.includes(tokLow))
            || nicks.some((x) => normalizeNickname(x).toLowerCase().includes(tokLow))
            || aliases.some((x) => String(x == null ? '' : x).trim().toLowerCase().includes(tokLow))
          if (ok) subHits.push(e)
        }
        if (subHits.length === 1) {
          记录命中(subHits[0].key, subHits[0].profile, 'at', mTok[1])
        }
      }
    }
  }

  // 第二层：正文直接点名裸扫（严格长度 / 词边界 / 停用词 / 常见英文词大小写护栏）
  for (const cand of uniqueTerms) {
    if (hits.length >= limit) break
    if (hitKeys.has(cand.key)) continue
    if (正文裸扫停用词集.has(cand.low)) continue
    const charLen = [...cand.term].length
    if (cand.isAscii) {
      if (charLen < 3) continue
      const strictCase = 裸扫严格大小写英文词集.has(cand.low)
      const haystack = strictCase ? body : bodyLow
      const needle = strictCase ? cand.term : cand.low
      let from = 0
      while (from <= haystack.length - needle.length) {
        const idx = haystack.indexOf(needle, from)
        if (idx < 0) break
        let left = ''
        let right = ''
        if (strictCase) {
          left = idx > 0 ? body[idx - 1] : ''
          right = idx + needle.length < body.length ? body[idx + needle.length] : ''
        } else {
          const origStart = bodyLowMap[idx] ?? 0
          const origEnd = bodyLowMap[idx + needle.length] ?? body.length
          left = origStart > 0 ? body[origStart - 1] : ''
          right = origEnd < body.length ? body[origEnd] : ''
        }
        if ((!left || !ASCII词字符正则.test(left)) && (!right || !ASCII词字符正则.test(right))) {
          记录命中(cand.key, cand.profile, 'text', cand.term)
          break
        }
        from = idx + needle.length
      }
    } else {
      if (charLen < 2) continue
      if (bodyLow.includes(cand.low)) {
        记录命中(cand.key, cand.profile, 'text', cand.term)
      }
    }
  }

  return hits
}


function 归一提醒点名列(raw, limit = 3) {
  const arr = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' && raw.trim() ? raw.split(/[,，、]+/) : [])
  const out = []
  for (const x of arr) {
    const clean = String(x == null ? '' : x).replace(/^[@＠]+/, '').replace(/[\r\n\t]+/g, '').trim().slice(0, 30)
    if (clean && !out.includes(clean)) out.push(clean)
    if (out.length >= limit) break
  }
  return out
}


/** 规范化持久化的提醒数组，自动清理 7 天前的非 pending 历史记录。 */
export function normalizeReminderList(rawList, nowMs = Date.now()) {
  if (!Array.isArray(rawList)) return []
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  const out = []
  const seen = new Set()
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const id = String(item.id || '').trim()
    const chat = String(item.chat || '').trim()
    const text = String(item.text || '').trim()
    const dueAt = Number(item.dueAt)
    const createdAt = Number(item.createdAt) || now
    const status = ['pending', 'queued', 'sent', 'cancelled', 'expired', 'failed'].includes(item.status)
      ? item.status
      : 'pending'
    if (!id || !chat || !text || !Number.isFinite(dueAt) || dueAt <= 0) continue
    if (seen.has(id)) continue
    if (status !== 'pending' && now - Math.max(dueAt, createdAt) > 提醒历史保留毫秒) continue
    seen.add(id)
    out.push({
      id,
      chat,
      chatId: String(item.chatId || '').trim(),
      isGroup: Boolean(item.isGroup),
      text: text.slice(0, 120),
      dueAt,
      createdAt,
      status,
      outboxId: String(item.outboxId || '').trim(),
      isMaster: Boolean(item.isMaster),
      creatorKey: String(item.creatorKey || '').trim(),
      creatorName: String(item.creatorName || '').trim(),
      mentions: 归一提醒点名列(item.mentions, 3),
      sentAt: Number(item.sentAt) || 0,
    })
  }
  out.sort((a, b) => a.dueAt - b.dueAt)
  return out
}


/** 校验并生成一条待写入的新提醒（含外人条数/日上限保护）。 */
export function validateReminderCreate({
  list = [],
  chat = '',
  chatId = '',
  isGroup = false,
  text = '',
  dueAt = 0,
  isMaster = false,
  creatorKey = '',
  creatorName = '',
  mentions = [],
  allowOutsiders = true,
  nowMs = Date.now(),
  id = '',
} = {}) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  if (!isMaster && allowOutsiders === false) {
    return { ok: false, entry: null, reason: '主人当前关闭了群友定时提醒功能' }
  }
  const cleanChat = String(chat || '').trim()
  if (!cleanChat) return { ok: false, entry: null, reason: '缺少提醒目标聊天' }
  const cleanText = String(text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleanText) return { ok: false, entry: null, reason: '提醒内容不能为空' }
  if (cleanText.length > 120) {
    return { ok: false, entry: null, reason: '单条提醒内容最多 120 字，请精简一下' }
  }
  if (!Number.isFinite(Number(dueAt)) || Number(dueAt) < now + 提醒最小提前毫秒) {
    return { ok: false, entry: null, reason: '提醒时间已过或太近' }
  }

  const items = Array.isArray(list) ? list : []
  const pendingAll = items.filter((x) => x && x.status === 'pending')
  if (pendingAll.length >= 200) {
    return { ok: false, entry: null, reason: '当前待触发提醒已达上限（200 条），请先取消部分旧提醒' }
  }

  const key = String(creatorKey || creatorName || '').trim()
  if (!isMaster) {
    if (!key) return { ok: false, entry: null, reason: '无法确认你的身份，暂不能设置提醒' }
    const 同一创建者 = (x) => {
      if (!x || x.isMaster) return false
      const 条Key = String(x.creatorKey || '').trim()
      // 已有非空 creatorKey 时必须严格比对 key，绝不靠改昵称同名越权；
      // 仅历史旧条目 creatorKey 为空时才允许回退 creatorName。
      if (条Key) return 条Key === key
      const 条名 = String(x.creatorName || '').trim()
      const 现名 = String(creatorName || '').trim()
      return Boolean(条名 && 现名 && 条名 === 现名)
    }
    const myPending = pendingAll.filter((x) => !x.isMaster && 同一创建者(x))
    if (myPending.length >= 3) {
      return { ok: false, entry: null, reason: '每人最多同时挂 3 条待触发提醒，等触发或取消一条再加吧' }
    }
    const todayStr = formatLocalDateStr(new Date(now))
    const myToday = items.filter((x) => (
      x && !x.isMaster
      && 同一创建者(x)
      && formatLocalDateStr(new Date(x.createdAt || 0)) === todayStr
    ))
    if (myToday.length >= 10) {
      return { ok: false, entry: null, reason: '今天已经设了 10 条提醒啦，明天再继续吧' }
    }
  }

  const existingIds = new Set(items.map((x) => String((x && x.id) || '').trim()).filter(Boolean))
  let finalId = String(id || '').trim()
  if (!finalId) {
    for (let k = 0; k < 16; k++) {
      const cand = `r${Math.random().toString(36).slice(2, 7)}`
      if (!existingIds.has(cand)) {
        finalId = cand
        break
      }
    }
    if (!finalId) finalId = `r${Date.now().toString(36).slice(-5)}`
  }
  const allMentions = Boolean(isGroup)
    ? 归一提醒点名列(mentions, 64)
    : []
  const cleanMentions = allMentions.slice(0, 3)
  const truncatedMentions = allMentions.slice(3)
  return {
    ok: true,
    reason: '',
    truncatedMentions,
    entry: {
      id: finalId,
      chat: cleanChat,
      chatId: String(chatId || '').trim(),
      isGroup: Boolean(isGroup),
      text: cleanText,
      dueAt: Number(dueAt),
      createdAt: now,
      status: 'pending',
      isMaster: Boolean(isMaster),
      creatorKey: key,
      creatorName: String(creatorName || '').trim(),
      mentions: cleanMentions,
      sentAt: 0,
    },
  }
}


/** 扫描到期提醒：区分正常到期（due）与超时 >24h 应作废（expired），并格式化提醒文案。 */
export function pickDueReminders(list, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  const due = []
  const expired = []
  for (const item of (Array.isArray(list) ? list : [])) {
    if (!item || item.status !== 'pending') continue
    if (item.dueAt > now) continue
    if (now - item.dueAt > 提醒过期宽限毫秒) {
      expired.push(item)
      continue
    }
    const explicit = 归一提醒点名列(item.mentions, 3)
    const fallback = item.creatorName && item.creatorName !== '群友' ? [item.creatorName] : []
    const mentions = item.isGroup ? (explicit.length ? explicit : fallback) : []
    due.push({
      ...item,
      message: `到点提醒啦：${item.text}`,
      mentions,
    })
  }
  return { due, expired }
}
