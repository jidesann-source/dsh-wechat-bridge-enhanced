// DSH「通到微信」· 宿主运维与配置安全工具模块
//
// 职责：
//   1. 宿主日志文件自动滚动（防 wechat-bridge-host.log 无限膨胀）
//   2. 语义化版本比较（支持 1.4.0-enhanced.6 > 1.4.0-enhanced.5）
//   3. 配置脱敏导出 & 白名单安全导入（绝不导出/覆盖密钥、主人身份与绑定）

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

/**
 * 原子写入文本文件：先写带 PID + 随机后缀的临时文件再 rename 替换，
 * 避免崩溃或并发写盘截断目标文件；可选在写前留存 .bak 备份。
 */
export function atomicWriteFileSync(filePath, content, { backup = false, encoding = 'utf8' } = {}) {
  const target = String(filePath || '').trim()
  if (!target) throw new Error('atomicWriteFileSync: empty filePath')
  const text = String(content == null ? '' : content)
  mkdirSync(dirname(target), { recursive: true })
  if (backup && existsSync(target)) {
    try {
      copyFileSync(target, `${target}.bak`)
    } catch (error) {}
  }
  const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, text, encoding)
  try {
    renameSync(tmp, target)
  } catch (error) {
    try {
      writeFileSync(target, text, encoding)
    } finally {
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      } catch (e) {}
    }
  }
  return true
}

/** 原子写入 JSON 文件（复用 atomicWriteFileSync）。 */
export function atomicWriteJsonSync(filePath, data, { spaces = 2, backup = false } = {}) {
  return atomicWriteFileSync(filePath, JSON.stringify(data, null, spaces), { backup, encoding: 'utf8' })
}

/** 读取 JSON 文件，主文件解析失败且存在 .bak 时尝试从 .bak 恢复。 */
export function readJsonWithBackup(filePath) {
  const candidates = [String(filePath || '').trim(), `${String(filePath || '').trim()}.bak`]
  for (let i = 0; i < candidates.length; i++) {
    const p = candidates[i]
    if (!p || !existsSync(p)) continue
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
      if (parsed && typeof parsed === 'object') {
        return { ok: true, data: parsed, recoveredFromBackup: i === 1 }
      }
    } catch (error) {}
  }
  return { ok: false, data: null, recoveredFromBackup: false }
}

/**
 * 写入一行日志并在文件超过 maxBytes 时自动滚动备份（.1 / .2）。
 * 目录只建一次；文件大小用内存计数 + 2 秒一次 stat 校准，避免每条日志都叠加
 * mkdir/stat 系统调用（DEBUG 时双通道高频写入的 Windows 主瓶颈）。
 */
const 已建日志目录 = new Set()
const 日志大小缓存 = new Map()

export function appendRotatingLog(
  filePath,
  line,
  { maxBytes = 2 * 1024 * 1024, backupCount = 2 } = {},
) {
  const target = String(filePath || '').trim()
  if (!target) return false
  const limit = Math.max(64 * 1024, Math.floor(Number(maxBytes) || 2 * 1024 * 1024))
  const backups = Math.max(1, Math.min(5, Math.floor(Number(backupCount) || 2)))
  const text = String(line)
  const now = Date.now()
  const dir = dirname(target)
  try {
    if (!已建日志目录.has(dir)) {
      mkdirSync(dir, { recursive: true })
      已建日志目录.add(dir)
    }
    let 记录 = 日志大小缓存.get(target)
    if (!记录 || now - Number(记录.statAt || 0) > 2000) {
      let 实际 = 0
      try { 实际 = existsSync(target) ? Number(statSync(target).size || 0) : 0 } catch (error) { 实际 = 0 }
      // statAt 只在本轮真正校准/stat 时更新；不能每次 append 都刷新，否则连续写入永远触发不了 2 秒校准。
      记录 = { size: 实际, statAt: now }
    }
    if (Number(记录.size || 0) >= limit) {
      for (let i = backups; i >= 1; i--) {
        const src = i === 1 ? target : `${target}.${i - 1}`
        const dst = `${target}.${i}`
        if (!existsSync(src)) continue
        try {
          if (existsSync(dst)) unlinkSync(dst)
        } catch (error) {}
        try {
          renameSync(src, dst)
        } catch (error) {}
      }
      记录.size = 0
    }
    appendFileSync(target, text)
    记录.size = Number(记录.size || 0) + Buffer.byteLength(text, 'utf8')
    日志大小缓存.set(target, 记录)
    return true
  } catch (error) {
    日志大小缓存.delete(target)
    已建日志目录.delete(dir)
    return false
  }
}

/**
 * 比较版本号，支持标准 semver 与增强版后缀（如 1.4.0-enhanced.6 > 1.4.0-enhanced.5 > 1.4.0）。
 * 返回：1 (a > b) / -1 (a < b) / 0 (相等)。
 */
export function compareVersions(a, b) {
  const parse = (raw) => {
    const clean = String(raw || '').trim().replace(/^v/i, '')
    const [coreStr, suffixStr = ''] = clean.split('-', 2)
    const core = coreStr.split('.').map((x) => parseInt(x, 10) || 0)
    const suffixMatch = suffixStr.match(/enhanced\.(\d+)/i)
    const enhanced = suffixMatch ? parseInt(suffixMatch[1], 10) || 0 : 0
    return { core, enhanced }
  }
  const x = parse(a)
  const y = parse(b)
  const len = Math.max(x.core.length, y.core.length)
  for (let i = 0; i < len; i++) {
    const d = (x.core[i] || 0) - (y.core[i] || 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  if (x.enhanced !== y.enhanced) return x.enhanced > y.enhanced ? 1 : -1
  return 0
}

/**
 * 允许脱敏导出与安全导入的「非隐私通用策略键」白名单。
 * 绝不包含：令牌、主人、主人显示名、绑定、屏蔽规则、批量群、入站白名单、本地路径。
 */
export const SAFE_CONFIG_KEYS = Object.freeze([
  '屏蔽系统号',
  '看图',
  '视觉走宿主账号',
  '宿主辅助模型',
  '看图缓存上限',
  '自动清理天数',
  '表情标记',
  '表情包轻推轮数',
  '偷图模式',
  '热图自动偷阈值',
  '偷图每日上限',
  '静态梗图可偷',
  '表情包转GIF发送',
  '表情包GIF双帧兼容',
  '偷图需审核',
  '内置聊天基座',
  '单轮最多发条数',
  '语音转文字',
  '语音接口',
  '语音模型',
  '群上下文条数',
  '群回复间隔秒',
  '群每小时上限',
  '批最短秒',
  '批静默秒',
  '批最长秒',
  '批过期秒',
  '群过期秒',
  '批自适应',
  'AI乒乓防线',
  'AI乒乓上限',
  'AI乒乓冷却秒',
  '外人只能聊天',
  '外人可用提醒',
  '群聊精简工具面',
  '外人人物卡',
  '自动总结人物卡',
  '好感冷处理跳过',
  '日记',
  '每日大事件总结',
  '大事件总结时间',
  '大事件日报私聊主人',
  '会话膨胀轮数',
  '人设独立记忆',
  '主人点名自动切人设',
  '轮换上下文上限',
  '自动轮换会话',
  '私聊轮换轮数',
  '轮换携带条数',
  '优先独立子窗',
  '副屏常驻',
  '用户活跃避让',
  '全屏护航',
  '启动自动弹子窗',
  '最小化自动弹子窗',
  '托盘隐藏自动弹子窗',
  '隐藏主窗弹子窗空闲毫秒',
  '长轮询秒',
  '异常桌面通知',
  '反重力模型',
  '反重力看图',
  '宿主视觉模型',
  '反重力五小时保底',
  '反重力周保底',
  // 对话超时是通用策略值；「反重力主人附目录」是本机绝对路径，严禁进入脱敏导出白名单。
  '反重力对话超时秒',
  // 网页版画图通用策略项（不含本机 Chrome 路径与用户目录）
  '允许画图',
  '画图CDP地址',
  '画图单图超时秒',
  '画图视频超时秒',
  '群友每日视频上限',
  '画图模型模式',
  '日志级别',
  '日志结构化事件',
])

export function sanitizeConfigForExport(config = {}) {
  const src = config && typeof config === 'object' ? config : {}
  const data = {}
  for (const k of SAFE_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(src, k) && src[k] !== undefined) {
      data[k] = src[k]
    }
  }
  return {
    _meta: {
      format: 'dsh-wechat-bridge-config-safe',
      version: 1,
      exportedAt: new Date().toISOString(),
      note: '已自动剥离所有密钥、令牌、主人身份、绑定、屏蔽规则与本机路径，可安全备份或分享。',
    },
    config: data,
  }
}

export function mergeImportedSafeConfig(currentConfig = {}, incoming = {}) {
  const cur = currentConfig && typeof currentConfig === 'object' ? currentConfig : {}
  const raw =
    incoming && typeof incoming === 'object' && incoming.config && typeof incoming.config === 'object'
      ? incoming.config
      : incoming
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: '导入内容必须是 JSON 对象', appliedKeys: [], merged: cur }
  }
  const merged = { ...cur }
  const appliedKeys = []
  for (const k of SAFE_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, k) && raw[k] !== undefined) {
      merged[k] = raw[k]
      appliedKeys.push(k)
    }
  }
  if (!appliedKeys.length) {
    return { ok: false, reason: '未识别到任何可导入的策略配置项', appliedKeys: [], merged: cur }
  }
  return { ok: true, appliedKeys, merged }
}

/**
 * 判断桥接心跳是否需要落一条宿主日志：
 *   - 首次或状态摘要发生变化（掉线/恢复/熔断）→ 立即记；
 *   - 状态持续不变 → 每 intervalMs（默认 30 分钟）仅记一条保活，避免 80 条内存日志被心跳冲空。
 */
export function shouldLogHeartbeat(prevSummary, nextSummary, now = Date.now(), lastLogAt = 0, intervalMs = 30 * 60_000) {
  const prev = String(prevSummary || '')
  const next = String(nextSummary || '')
  if (!prev || prev !== next) return true
  const gap = Math.max(60_000, Number(intervalMs) || 30 * 60_000)
  return Number(now) - Number(lastLogAt || 0) >= gap
}
