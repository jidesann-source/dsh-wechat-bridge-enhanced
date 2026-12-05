// DSH「通到微信」· 宿主运维与配置安全工具模块
//
// 职责：
//   1. 宿主日志文件自动滚动（防 wechat-bridge-host.log 无限膨胀）
//   2. 语义化版本比较（支持 1.4.0-enhanced.6 > 1.4.0-enhanced.5）
//   3. 配置脱敏导出 & 白名单安全导入（绝不导出/覆盖密钥、主人身份与绑定）

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 写入一行日志并在文件超过 maxBytes 时自动滚动备份（.1 / .2）。
 */
export function appendRotatingLog(
  filePath,
  line,
  { maxBytes = 2 * 1024 * 1024, backupCount = 2 } = {},
) {
  const limit = Math.max(64 * 1024, Math.floor(Number(maxBytes) || 2 * 1024 * 1024))
  const backups = Math.max(1, Math.min(5, Math.floor(Number(backupCount) || 2)))
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    if (existsSync(filePath)) {
      const size = Number(statSync(filePath).size || 0)
      if (size >= limit) {
        for (let i = backups; i >= 1; i--) {
          const src = i === 1 ? filePath : `${filePath}.${i - 1}`
          const dst = `${filePath}.${i}`
          if (!existsSync(src)) continue
          try {
            if (existsSync(dst)) unlinkSync(dst)
          } catch (error) {}
          try {
            renameSync(src, dst)
          } catch (error) {}
        }
      }
    }
    appendFileSync(filePath, String(line))
    return true
  } catch (error) {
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
 * 绝不包含：令牌、视觉密钥/备用密钥、主人、主人显示名、绑定、屏蔽规则、聊天外号、批量群、入站白名单、本地路径、固定窗口坐标。
 */
export const SAFE_CONFIG_KEYS = Object.freeze([
  '屏蔽系统号',
  '看图',
  '视觉走宿主账号',
  '宿主辅助模型',
  '视觉模型',
  '看图缓存上限',
  '自动清理天数',
  '表情标记',
  '表情包轻推轮数',
  '内置聊天基座',
  '单轮最多发条数',
  '拆条上限',
  '上线撒娇',
  '上线撒娇冷却分',
  '下线自动告别',
  '告别活跃窗口分',
  '下线告别文案',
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
  '连聊熔断自适应',
  '连聊熔断轮数',
  '连聊熔断冷却秒',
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
  '轮换上下文上限',
  '自动轮换会话',
  '私聊轮换轮数',
  '轮换携带条数',
  '优先独立子窗',
  '副屏常驻',
  '用户活跃避让',
  '全屏护航',
  '长轮询秒',
  '异常桌面通知',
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

