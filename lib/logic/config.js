// lib/logic/config.js — 配置归一化 / 系统屏蔽名单 / 屏蔽规则归一化与判定
import { normalizeDrawCdpUrl, normalizeDrawModelMode } from '../draw_audit.js'
import shared, { sanitizePersonaId } from './shared.js'
import { normalizeDailyTime } from './session_memory.js'
import { normalizePersonaList } from './persona_agy.js'
const { 是对象, 串们, 数, 数或默认, 夹数 } = shared
/** 内置系统号名单：「屏蔽系统号」开启时自动拦截，不污染用户的屏蔽规则列表。 */
export const SYSTEM_BLOCK_CHATS = Object.freeze([
  '微信运动',
  '微信团队',
  '微信支付',
  '服务通知',
  '订阅号消息',
  '折叠的群聊',
])


const SYSTEM_BLOCK_SET = new Set(SYSTEM_BLOCK_CHATS.map((x) => x.toLowerCase()))


const 归一屏蔽文本 = (v) => String(v == null ? '' : v).trim().toLowerCase()


const 归一屏蔽类型 = (v) => {
  const s = 归一屏蔽文本(v)
  if (s === 'chat' || s === '会话' || s === '群' || s === 'group') return 'chat'
  if (s === 'user' || s === '人' || s === '成员' || s === 'sender') return 'user'
  return ''
}


const 归一屏蔽模式 = (v) => {
  const s = 归一屏蔽文本(v)
  if (s === 'diary_only' || s === 'mute' || s === '只记不接' || s === '留档') return 'diary_only'
  if (s === 'block' || s === '彻底屏蔽' || s === '屏蔽' || !s) return 'block'
  return 'block'
}


const 屏蔽规则去重键 = (r) =>
  `${r.type}\0${归一屏蔽文本(r.target)}\0${r.type === 'user' ? 归一屏蔽文本(r.chat || '*') : ''}`


/**
 * 清洗并去重统一屏蔽规则：
 *   - type: 'chat'（整个会话）| 'user'（按发送者）
 *   - target: 会话名/chatId 或 昵称/wxid（必填，最多 80 字）
 *   - chat: 仅 type==='user' 有效；'*' = 全群与私聊，否则为具体群名/群 id
 *   - mode: 'block'（彻底屏蔽，不读不记不回）| 'diary_only'（只记日记不接话）
 *   - label: 可选展示名（例如按 wxid 屏蔽时附带当时昵称，纯展示不参与匹配）
 */
export function normalizeBlockRules(raw) {
  if (!Array.isArray(raw)) return []
  const 按键 = new Map()
  for (const item of raw) {
    if (!是对象(item)) continue
    const type = 归一屏蔽类型(item.type || item.范围类型)
    const target = String(item.target || item.目标 || '').trim().slice(0, 80)
    if (!type || !target) continue
    const mode = 归一屏蔽模式(item.mode || item.模式)
    const labelRaw = String(item.label || item.备注 || '').trim().slice(0, 40)
    const rule = { type, target, mode }
    if (type === 'user') {
      const chatRaw = String(item.chat || item.群 || '').trim().slice(0, 80)
      const chatLow = chatRaw.toLowerCase()
      rule.chat = !chatRaw || chatRaw === '*' || chatLow === 'all' || chatRaw === '全部' ? '*' : chatRaw
    }
    if (labelRaw && 归一屏蔽文本(labelRaw) !== 归一屏蔽文本(target)) {
      rule.label = labelRaw
    }
    按键.set(屏蔽规则去重键(rule), rule)
  }
  return [...按键.values()].slice(0, 500)
}


/**
 * 将历史 `屏蔽: string[]` 与 `黑名单: { 群: [人] }` 无损迁移为统一 `屏蔽规则`。
 * 内置 6 个系统号由 `屏蔽系统号` 开关接管，不再进入规则数组；其余项保留。
 */
export function migrateLegacyBlockConfig(legacyBlocked, legacyBlacklist) {
  const raw = []
  for (const name of 串们(legacyBlocked)) {
    if (SYSTEM_BLOCK_SET.has(name.toLowerCase())) continue
    raw.push({ type: 'chat', target: name, mode: 'block' })
  }
  if (是对象(legacyBlacklist)) {
    for (const k of Object.keys(legacyBlacklist)) {
      const 群 = String(k || '').trim()
      const 行 = Array.isArray(legacyBlacklist[k]) ? legacyBlacklist[k] : []
      if (!群) continue
      for (const p of 行) {
        const 人 = String(p == null ? '' : p).trim()
        if (!人) continue
        raw.push({ type: 'user', target: 人, chat: 群, mode: 'diary_only' })
      }
    }
  }
  return normalizeBlockRules(raw)
}


/** 新增或覆盖一条屏蔽规则（同一 type + target + chat 覆盖 mode/label）。 */
export function upsertBlockRule(rules, entry) {
  const 已有 = normalizeBlockRules(rules)
  const 新增 = normalizeBlockRules([entry])
  if (!新增.length) return 已有
  return normalizeBlockRules(已有.concat(新增))
}


/** 删除屏蔽规则：未指定 type 时按 target 匹配删除全部相关条目；指定 type 时精确匹配。 */
export function removeBlockRule(rules, matcher) {
  const 已有 = normalizeBlockRules(rules)
  if (!是对象(matcher)) return 已有
  const targetLow = 归一屏蔽文本(matcher.target || matcher.who)
  if (!targetLow) return 已有
  const type = matcher.type ? 归一屏蔽类型(matcher.type) : ''
  const hasChat = matcher.chat !== undefined && matcher.chat !== null && String(matcher.chat).trim() !== ''
  const chatLow = hasChat
    ? (() => {
        const c = String(matcher.chat).trim().toLowerCase()
        return c === 'all' || c === '全部' ? '*' : c
      })()
    : ''
  return 已有.filter((r) => {
    if (归一屏蔽文本(r.target) !== targetLow) return true
    if (type && r.type !== type) return true
    if (type === 'user' && hasChat && 归一屏蔽文本(r.chat || '*') !== chatLow) return true
    return false
  })
}


/**
 * 统一出站拦截判定（供 wx_say / wx_sticker / /send / 下线告别共用）：
 *   - 屏蔽系统号开启且目标命中内置系统号 → 拦
 *   - 命中任意 type==='chat' 规则（无论 block 还是 diary_only，潜水留档群也不该主动发消息）→ 拦
 *   - 非群聊（私聊）命中全局 type==='user' (chat==='*') 规则 → 拦
 */
export function isChatOutboundBlocked(config, chat, opts = {}) {
  const cfg = 是对象(config) ? config : {}
  const chatLow = 归一屏蔽文本(chat)
  const idLow = 归一屏蔽文本(opts.chatId)
  if (!chatLow && !idLow) return false
  const isGroup =
    typeof opts.isGroup === 'boolean'
      ? opts.isGroup
      : Boolean(chatLow.endsWith('@chatroom') || idLow.endsWith('@chatroom'))

  if (cfg.屏蔽系统号 !== false) {
    if ((chatLow && SYSTEM_BLOCK_SET.has(chatLow)) || (idLow && SYSTEM_BLOCK_SET.has(idLow))) {
      return true
    }
  }

  const rules = Array.isArray(cfg.屏蔽规则)
    ? normalizeBlockRules(cfg.屏蔽规则)
    : migrateLegacyBlockConfig(cfg.屏蔽, cfg.黑名单)

  for (const r of rules) {
    const t = 归一屏蔽文本(r.target)
    if (!t) continue
    if (r.type === 'chat') {
      if (t === chatLow || (idLow && t === idLow)) return true
    } else if (r.type === 'user' && !isGroup && (r.chat || '*') === '*') {
      if (t === chatLow || (idLow && t === idLow)) return true
    }
  }
  return false
}


const 洗绑定 = (原) => {
  const 绑定 = Array.isArray(原)
    ? 原
        .filter((x) => x && x.聊天 && x.会话)
        .map((x) => ({ 聊天: String(x.聊天).trim(), 会话: String(x.会话).trim() }))
    : []
  const 按聊天 = new Map()
  for (const b of 绑定) 按聊天.set(b.聊天, b)
  return [...按聊天.values()]
}


/**
 * 归一化「本机附目录」列表：数组或逗号 / 换行分隔字符串 → 去空、去重（大小写不敏感，适配 Windows 路径）、
 * 单项截断、数量封顶。只做纯字符串处理，不校验目录是否存在。
 * @param {unknown} v
 * @param {number} [最多=12]
 * @param {number} [单项上限=260]
 * @returns {string[]}
 */
const 洗目录列表 = (v, 最多 = 12, 单项上限 = 260) => {
  const 列 = Array.isArray(v) ? v : (v == null ? [] : String(v).split(/[,，\n\r]+/))
  const seen = new Set()
  const out = []
  for (const item of 列) {
    const clean = String(item == null ? '' : item).trim().slice(0, 单项上限)
    const key = clean.toLowerCase()
    if (!clean || seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= 最多) break
  }
  return out
}


// ---------- 配置归一化 ----------

/**
 * 把用户在 json 里写的配置洗成宿主认识的样子，同时**保留未知 / 高级键**。
 *
 * 顺序很重要：先拷贝原对象的所有键值，再覆盖标准归一化后的已知键。
 * 这样设置页点一次「保存」不会把用户手写的 批量群 / 表情标记 / 未来版本键抹掉。
 *
 * @param {unknown} raw 读进来的配置
 * @param {Record<string, unknown>} defaults host.js 的 默认配置
 * @returns {Record<string, unknown>}
 */
export function normalizeConfig(raw, defaults = {}) {
  const 原 = 是对象(raw) ? raw : {}
  const 默 = 是对象(defaults) ? defaults : {}
  const 出 = { ...原 }
  const 已知 = {}

  for (const k of Object.keys(默)) {
    已知[k] = 归一字段(k, 原, 默)
  }

  const 合并 = { ...出, ...已知 }
  // 统一屏蔽规则落地后，清掉历史遗留的双套旧键（已在 归一字段 中完成无损迁移）
  if (Object.prototype.hasOwnProperty.call(默, '屏蔽规则')) {
    delete 合并.屏蔽
    delete 合并.黑名单
  }
  // 默认人设若不在当前人设列表中，自动清空防悬空引用
  if (Object.prototype.hasOwnProperty.call(默, '人设列表') && Object.prototype.hasOwnProperty.call(默, '默认人设')) {
    const 人设们 = Array.isArray(合并.人设列表) ? 合并.人设列表 : []
    if (合并.默认人设 && !人设们.some((p) => p && p.id === 合并.默认人设)) 合并.默认人设 = ''
  }
  // 已退役历史键：落盘 / 归一化时自动清理，不留配置垃圾
  for (const 旧键 of [
    '去八股',
    '短口语直发',
    '上线撒娇',
    '上线撒娇冷却分',
    '固定窗口',
    '拆条上限',
    '聊天外号',
    '视觉密钥',
    '视觉密钥环境变量',
    '视觉模型',
    '视觉地址',
    '视觉备用密钥',
    '视觉备用密钥环境变量',
    '视觉备用模型',
    '视觉备用地址',
    '下线自动告别',
    '告别活跃窗口分',
    '下线告别文案',
    '连聊熔断自适应',
    '连聊熔断轮数',
    '连聊熔断冷却秒',
    '对话引擎',
    '反重力作用范围',
    '反重力超时秒',
    '价_缓存读',
    '价_输入',
    '价_输出',
    '画图启用AI审核',
  ]) {
    delete 合并[旧键]
  }
  return 合并
}


function 归一字段(k, 原, 默) {
  const 默认 = 默[k]
  const 原值 = 原[k]

  switch (k) {
    case '总开关':
    case '语音转文字':
    case '允许画图':
      // 默认关的开关：只认明确的 true，别被 'true' / 1 这种值误开。
      return 原值 === true
    case '试运行':
    case '看图':
    case '日记':
    case '批自适应':
    case '外人只能聊天':
    case '表情标记':
    // 2026-11-30 窗口策略三件套：默认开，只有明确 false 才关（配合 Python 侧 1+2+3）
    case '优先独立子窗':
    case '启动自动弹子窗':
    case '最小化自动弹子窗':
    case '托盘隐藏自动弹子窗':
    case '副屏常驻':
    case '用户活跃避让':
    case '全屏护航':
    // #3 / #5 新增的默认开开关
    case '外人人物卡':
    case '自动总结人物卡':
    case '异常桌面通知':
    case '自动轮换会话':
    case '群聊精简工具面':
    case '每日大事件总结':
    // 内置聊天基座：默认开，只有明确 false 才关；工作区已有完整 AGENTS.md 时自动让位。
    case '内置聊天基座':
    // 视觉走宿主账号：默认开，只有明确 false 才关；优先复用 DSH 已登录账号免填 API Key。
    case '视觉走宿主账号':
    // 冷处理静默跳过（沿用配置键「好感冷处理跳过」保持无痛兼容）：默认开，恶意骂人进冷处理档且群里未点名时跳过；点名/私聊/主人/小生气永远放行。
    case '好感冷处理跳过':
    // 屏蔽系统号：默认开，自动屏蔽微信运动/支付/服务通知等 6 个系统号，不污染用户规则列表。
    case '屏蔽系统号':
    // 外人可用提醒：默认开（全开放），群友可在当前群设轻提醒（受条数/日上限与本聊锁保护）。
    case '外人可用提醒':
    // 静态梗图可偷 / 表情包出站转 GIF 原生气泡 / 双帧静态 GIF 兼容：均默认开，只有明确 false 才关。
    case '静态梗图可偷':
    case '表情包转GIF发送':
    case '表情包GIF双帧兼容':
    case '人设独立记忆':
    case '主人点名自动切人设':
    // AI 乒乓防线总开关：默认开，只有明确 false 才关。
    case 'AI乒乓防线':
    // 内置原生看片（替代外部 dsh-bili-humanism 插件）：默认开，只有明确 false 才关。
    case 'B站内置看片':
      return 原值 !== false
    case '偷图模式': {
      const v = String(原值 == null ? (默认 || 'auto') : 原值).trim().toLowerCase()
      return ['off', 'manual', 'auto'].includes(v) ? v : (['off', 'manual', 'auto'].includes(String(默认 || '')) ? String(默认) : 'auto')
    }
    case '反重力看图':
      return 原值 !== false
    case '大事件总结时间':
      return normalizeDailyTime(原值, 默认 || '23:50')
    case '大事件日报私聊主人':
      // 安全默认关：只认明确的 true，绝不因为历史脏值 / 字符串误发私聊。
      return 原值 === true
    case '偷图需审核':
      // 安全默认关：只有明确 true 才先送入待审池，向下兼容旧配置。
      return 原值 === true
    case '绑定':
      return 洗绑定(原值)
    case '人设列表':
      return normalizePersonaList(原值 == null ? 默认 : 原值)
    case '默认人设':
      return sanitizePersonaId(原值 == null ? 默认 : 原值)
    case '屏蔽规则':
      if (Array.isArray(原值)) return normalizeBlockRules(原值)
      if (原.屏蔽 !== undefined || 原.黑名单 !== undefined) {
        return migrateLegacyBlockConfig(原.屏蔽, 原.黑名单)
      }
      return normalizeBlockRules(默认)
    case '主人':
    case '入站白名单':
    case '批量群':
      return 原值 == null ? 串们(默认) : 串们(原值)
    case '点名触发词': {
      // 群里不带 @ 直接喊这些名字也算点名：去空白 / 去重，最多 50 项、单项 40 字。
      const 列 = 串们(原值 == null ? 默认 : 原值)
        .map((x) => String(x).slice(0, 40))
        .filter(Boolean)
      return [...new Set(列)].slice(0, 50)
    }
    case 'AI乒乓账号': {
      // 同群其他 AI 账号（wxid / 群名片）：不拉黑，仅防纯 AI 无限互飙；最多 50 项。
      const 列 = 串们(原值 == null ? 默认 : 原值)
        .map((x) => String(x).slice(0, 80))
        .filter(Boolean)
      return [...new Set(列)].slice(0, 50)
    }
    case '令牌':
      return String(原值 || 默认 || '')
    case '默认会话':
    case '解释器':
    case '日记目录':
    case '主人显示名':
    case '语音接口':
    case '语音模型':
    case '宿主辅助模型':
    case '宿主视觉模型':
    case '反重力路径':
    case '画图Chrome路径':
    case '画图Chrome用户目录':
      return String(原值 || 默认 || '').trim()
    case '反重力模型':
      return String(原值 || 默认 || '').trim() || 'gemini-4-hydrogen-low'
    case '群上下文条数':
      return 原值 == null ? 数(默认, 6) : Math.max(0, Math.min(50, Number(原值) || 0))
    case '群回复间隔秒':
    case '群每小时上限':
    case '批最短秒':
    case '批静默秒':
    case '批最长秒':
    case '批过期秒':
      return 原值 == null ? 数(默认, 0) : Math.max(0, Number(原值) || 0)
    case '群过期秒':
      return 数或默认(原值, 数(默认, 90))
    // #2 / #3 / #5 新增的数值项：空 / 非数字回默认，数字夹在安全区间内。
    case '长轮询秒':
      return 夹数(原值, 默认, 0, 25)
    case '隐藏主窗弹子窗空闲毫秒':
      return Math.floor(夹数(原值, 默认, 1000, 60000))
    case '会话膨胀轮数':
      return 夹数(原值, 默认, 0, 500)
    case '私聊轮换轮数':
      return 夹数(原值, 默认, 0, 500)
    case '轮换上下文上限':
      return 夹数(原值, 默认, 0, 2_000_000)
    case '轮换携带条数':
      return 夹数(原值, 默认, 0, 20)
    case '看图缓存上限':
      return 夹数(原值, 默认, 50, 5000)
    case '自动清理天数':
      return 夹数(原值, 默认, 0, 90)
    // AI 乒乓防线：轮数 0 = 完全关闭；冷却秒 0 = 不锁定冷却（默认 2 轮 / 300 秒）。
    case 'AI乒乓上限':
      return Math.floor(夹数(原值, 默认, 0, 20))
    case 'AI乒乓冷却秒':
      return Math.floor(夹数(原值, 默认, 0, 3600))
    // 单轮最多发条数：0 = 不限；防止单轮连续调 wx_say 刷屏。
    case '单轮最多发条数':
      return 夹数(原值, 默认, 0, 30)
    // 表情包轻推：0 = 关闭；只收 0..30 的整数，空 / 非法值回默认 4。
    case '表情包轻推轮数':
      return Math.floor(夹数(原值, 默认, 0, 30))
    // 群热图自动偷阈值（2..10，同群被不同人发 >=N 次或累计 >=N+1 次自动偷）；每日偷图上限（0..50，0=不限）。
    case '热图自动偷阈值':
      return Math.floor(夹数(原值, 默认, 2, 10))
    case '偷图每日上限':
      return Math.floor(夹数(原值, 默认, 0, 50))
    // 反重力强多模态看图保底水位
    case '反重力五小时保底':
      return Math.floor(夹数(原值, 默认, 0, 95))
    case '反重力周保底':
      return Math.floor(夹数(原值, 默认, 0, 95))
    // 反重力 ACP 人设：对话超时 30..300 秒（默认 120）；主人私聊附目录最多 12 项、单项 260 字。
    case '反重力对话超时秒':
      return Math.floor(夹数(原值, 默认, 30, 300))
    case '反重力主人附目录':
      return 洗目录列表(原值 == null ? 默认 : 原值, 12, 260)
    case '画图CDP地址':
      return normalizeDrawCdpUrl(原值, 默认 || 'http://127.0.0.1:9224')
    case '画图单图超时秒':
      return Math.floor(夹数(原值, 默认, 30, 240))
    case '画图视频超时秒':
      return Math.floor(夹数(原值, 默认, 60, 480))
    case '群友每日视频上限':
      return Math.floor(夹数(原值, 默认, 0, 50))
    // 内置 B 站看片：档位只认 standard / detailed（trim + 小写），非法 / 空回落默认 detailed。
    case 'B站看片档位': {
      const 合法档位 = ['standard', 'detailed']
      const v = String(原值 == null ? (默认 || 'detailed') : 原值).trim().toLowerCase()
      if (合法档位.includes(v)) return v
      const 默认档 = String(默认 || '').trim().toLowerCase()
      return 合法档位.includes(默认档) ? 默认档 : 'detailed'
    }
    // 内置 B 站看片：最大抽帧数取整数 9..54，空 / 非数字回默认 36，越界夹紧。
    case 'B站最大抽帧数':
      return Math.floor(夹数(原值, 数(默认, 36), 9, 54))
    case '画图模型模式':
      return normalizeDrawModelMode(原值, 默认 || 'fast')
    case '日志级别': {
      const 合法 = ['DEBUG', 'INFO', 'WARN', 'ERROR']
      const 默认级 = String(默认 || 'INFO').trim().toUpperCase()
      const v = String(原值 == null ? (默认 || 'INFO') : 原值).trim().toUpperCase()
      if (合法.includes(v)) return v
      return 合法.includes(默认级) ? 默认级 : 'INFO'
    }
    case '调试模式截止': {
      if (原值 == null || 原值 === '') return 数(默认, 0)
      if (typeof 原值 === 'boolean' || typeof 原值 === 'object') return 数(默认, 0)
      const n = Number(原值)
      if (!Number.isFinite(n) || n < 0) return 数(默认, 0)
      return Math.floor(n)
    }
    case '日志结构化事件':
      return 原值 !== false
    default:
      // host.js 以后加键但还没写专门规则时：有原值就留原值，没有就落默认。
      // 未知键根本不会进这个循环（循环只走 defaults 的键）。
      return 原值 !== undefined ? 原值 : 默认
  }
}
