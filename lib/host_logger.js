// DSH「通到微信」· Node 侧统一日志、检索、限时 DEBUG 与脱敏诊断包核心
// 落地目标：lib/host_logger.js（Batch 1）
// 零第三方依赖，仅使用 Node 内置模块 + ./host_ops.js

import { existsSync, openSync, readSync, closeSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { appendRotatingLog, sanitizeConfigForExport } from './host_ops.js'

export const LOG_LEVELS = Object.freeze({
  DEBUG: 10,
  INFO: 20,
  WARN: 30,
  ERROR: 40,
})

const VALID_LEVEL_NAMES = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR'])

export const UNIFIED_LOG_RE =
  /^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d{3})?)\s+\[(DEBUG|INFO|WARN|ERROR)\]\s+\[([a-z0-9_-]{1,16})\](?:\s+\[trace=([A-Za-z0-9_-]{4,40})\])?\s+(.*)$/

export const LEGACY_PY_TS_RE = /^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s+(.*)$/

export function normalizeLogLevel(v, fallback = 'INFO') {
  const s = String(v == null ? '' : v).trim().toUpperCase()
  return VALID_LEVEL_NAMES.has(s) ? s : fallback
}

export function formatLocalTimestampMs(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

export function newTraceId(prefix = 'tr_') {
  const tsPart = Date.now().toString(36).slice(-6).padStart(6, '0')
  const randPart = randomBytes(3).toString('hex').slice(0, 4)
  return `${prefix}${tsPart}${randPart}`
}

export function parseTimestampToMs(tsStr) {
  const s = String(tsStr || '').trim()
  if (!s) return 0
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/)
  if (!m) return 0
  return new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6]),
    Number((m[7] || '0').padEnd(3, '0')),
  ).getTime()
}

function sanitizeSingleLine(v, maxLen = 600) {
  const s = String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/[\r\n]+/g, ' ⏎ ').trim()
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s
}

function formatFieldsSuffix(fields) {
  if (!fields || typeof fields !== 'object') return ''
  const parts = []
  for (const [k, raw] of Object.entries(fields)) {
    if (raw === undefined || raw === null || raw === '') continue
    const key = String(k).replace(/[^A-Za-z0-9_.-]/g, '')
    if (!key) continue
    let val = typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
    val = sanitizeSingleLine(val, 160)
    if (/\s|=/.test(val)) val = JSON.stringify(val)
    parts.push(`${key}=${val}`)
  }
  return parts.length ? ` | ${parts.join(' ')}` : ''
}

export function formatCompactError(error, { maxFrames = 5, maxStackChars = 1200 } = {}) {
  if (!error) return { errType: '', errMsg: '', stack: '' }
  if (typeof error === 'string') return { errType: 'Error', errMsg: sanitizeSingleLine(error, 200), stack: '' }
  const errType = String(error.name || 'Error').slice(0, 60)
  const errMsg = sanitizeSingleLine(error.message || String(error), 200)
  const rawStack = String(error.stack || '')
  const frames = rawStack
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l && !l.includes('node:internal'))
    .slice(0, maxFrames)
  const stack = frames.join(' ⏎ ').slice(0, maxStackChars)
  return { errType, errMsg, stack }
}

/** 从旧版 rt.记账(t) 中文文案中轻量推断级别，不改变任何旧调用签名。 */
export function inferLegacyLevel(text) {
  const s = String(text || '')
  if (/✗|崩溃(?!计数已清零)|彻底失败|回落 DSH 也失败|写配置失败|配置写不进去/.test(s)) return 'ERROR'
  if (/⚠|失败|异常|出错|超时|熔断|回落|取消同批|回补|过期|拦截|拒绝|损坏/.test(s)) return 'WARN'
  return 'INFO'
}

export function parseLogLine(line, { source = 'host', seq = 0, fallbackTsMs } = {}) {
  const raw = String(line || '').replace(/\r?\n$/, '')
  const m = raw.match(UNIFIED_LOG_RE)
  if (m) {
    const [, ts, level, mod, traceId = '', body = ''] = m
    let msg = body
    const fields = {}
    const sepIdx = body.lastIndexOf(' | ')
    if (sepIdx > 0) {
      msg = body.slice(0, sepIdx)
      const tail = body.slice(sepIdx + 3)
      for (const pair of tail.match(/[A-Za-z0-9_.-]+=(?:"(?:\\.|[^"])*"|\S+)/g) || []) {
        const eq = pair.indexOf('=')
        if (eq > 0) {
          const k = pair.slice(0, eq)
          let v = pair.slice(eq + 1)
          if (v.startsWith('"') && v.endsWith('"')) {
            try { v = JSON.parse(v) } catch {}
          }
          fields[k] = v
        }
      }
    }
    return { seq, tsMs: parseTimestampToMs(ts) || Date.now(), ts, source, level, mod, traceId, msg, fields, raw }
  }
  const lm = raw.match(LEGACY_PY_TS_RE)
  if (lm) {
    const [, ts, msg] = lm
    return {
      seq,
      tsMs: parseTimestampToMs(ts) || Date.now(),
      ts,
      source,
      level: inferLegacyLevel(msg),
      mod: source === 'bridge' ? 'bridge' : 'host',
      traceId: '',
      msg,
      fields: {},
      raw,
    }
  }
  return {
    seq,
    tsMs: Number.isFinite(fallbackTsMs) ? fallbackTsMs : Date.now(),
    ts: '',
    source,
    level: inferLegacyLevel(raw),
    mod: source === 'bridge' ? 'proc' : 'host',
    traceId: '',
    msg: raw,
    fields: {},
    raw,
  }
}

/**
 * 逆向读取文本日志文件末尾最多 maxBytes 字节，避免整文件读入内存。
 */
export function readTailLines(filePath, { maxBytes = 512 * 1024, maxLines = 2000 } = {}) {
  if (!filePath || !existsSync(filePath)) return []
  let fd = null
  try {
    const size = Number(statSync(filePath).size || 0)
    if (size <= 0) return []
    const readLen = Math.min(size, Math.max(4096, Number(maxBytes) || 512 * 1024))
    const start = Math.max(0, size - readLen)
    fd = openSync(filePath, 'r')
    const buf = Buffer.allocUnsafe(readLen)
    const bytesRead = readSync(fd, buf, 0, readLen, start)
    let text = buf.subarray(0, bytesRead).toString('utf8')
    if (start > 0) {
      const firstNl = text.indexOf('\n')
      if (firstNl >= 0) text = text.slice(firstNl + 1)
    }
    const lines = text.split(/\r?\n/).filter((l) => l.trim())
    return lines.length > maxLines ? lines.slice(-maxLines) : lines
  } catch {
    return []
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
}

/**
 * 创建统一宿主日志器：兼容旧 rt.日志 / rt.进程日志 数组，新增结构化环与独立最近错误环。
 */
export function createHostLogger({
  logDir,
  hostLogFile = '',
  bridgeLogFile = '',
  hostEventsFile = '',
  bridgeEventsFile = '',
  legacyHostLogFile = '',
  maxMemoryHost = 300,
  maxMemoryStruct = 400,
  maxMemoryErrors = 100,
  getConfig = () => ({}),
  ctxLogger = null,
} = {}) {
  const envOff = (v) => ['null', 'none', 'off', 'nul'].includes(String(v || '').trim().toLowerCase())
  const resolvedHostLog = process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE
    ? (envOff(process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE) ? '' : process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE)
    : (hostLogFile || join(logDir, 'wechat-bridge-host.log'))
  const resolvedBridgeLog = process.env.DSH_WECHAT_BRIDGE_LOG_FILE
    ? (envOff(process.env.DSH_WECHAT_BRIDGE_LOG_FILE) ? '' : process.env.DSH_WECHAT_BRIDGE_LOG_FILE)
    : (bridgeLogFile || join(logDir, 'wechat-bridge.log'))
  const resolvedHostEvents = process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE
    ? (envOff(process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE) ? '' : process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE)
    : (hostEventsFile || join(logDir, 'wechat-bridge-host-events.jsonl'))
  const resolvedBridgeEvents = process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE
    ? (envOff(process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE) ? '' : process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE)
    : (bridgeEventsFile || join(logDir, 'wechat-bridge-py-events.jsonl'))

  const legacyHostLines = []
  const hostEntries = []
  const bridgeEntries = []
  const recentErrors = []
  let seqCounter = 0
  let runtimeOverride = { level: '', debugUntilMs: null, expiredNoticeSentFor: 0 }
  let policyCache = null
  const POLICY_CACHE_TTL_MS = 1000

  const buildPolicy = (nowMs) => {
    const cfg = getConfig() || {}
    const configuredLevel = normalizeLogLevel(runtimeOverride.level || cfg.日志级别, 'INFO')
    // null = 未设置运行期覆盖，沿用磁盘配置；显式 0（关闭限时 DEBUG）必须覆盖旧磁盘值。
    const debugUntilMs = runtimeOverride.debugUntilMs === null || runtimeOverride.debugUntilMs === undefined
      ? Number(cfg.调试模式截止 || 0)
      : Number(runtimeOverride.debugUntilMs || 0)
    const debugActive = Number.isFinite(debugUntilMs) && debugUntilMs > nowMs
    const effectiveLevel = debugActive ? 'DEBUG' : configuredLevel
    return {
      configuredLevel,
      effectiveLevel,
      debugUntilMs: debugActive ? debugUntilMs : 0,
      debugRemainSec: debugActive ? Math.max(0, Math.ceil((debugUntilMs - nowMs) / 1000)) : 0,
      eventsEnabled: cfg.日志结构化事件 !== false,
    }
  }

  const getPolicy = (nowMs = Date.now(), { force = false } = {}) => {
    if (!force && policyCache && nowMs - policyCache.at >= 0 && nowMs - policyCache.at < POLICY_CACHE_TTL_MS) {
      const 当前 = policyCache
      const 调试仍有效 = Number(当前.debugUntilMs) > nowMs
      return {
        configuredLevel: 当前.configuredLevel,
        effectiveLevel: 调试仍有效 ? 'DEBUG' : 当前.configuredLevel,
        debugUntilMs: 调试仍有效 ? 当前.debugUntilMs : 0,
        debugRemainSec: 调试仍有效 ? Math.max(0, Math.ceil((当前.debugUntilMs - nowMs) / 1000)) : 0,
        eventsEnabled: 当前.eventsEnabled,
      }
    }
    const 新策略 = buildPolicy(nowMs)
    policyCache = { ...新策略, at: nowMs }
    return 新策略
  }

  const refreshPolicy = () => {
    policyCache = null
  }

  const pushRing = (arr, item, limit) => {
    arr.push(item)
    if (arr.length > limit) arr.splice(0, arr.length - limit)
  }

  const writeHost = (level, mod, msg, meta = {}) => {
    const nowMs = Date.now()
    const lv = normalizeLogLevel(level, 'INFO')
    // 低于当前缓存策略且缓存仍新鲜时直接丢弃，避免被丢弃的 DEBUG/INFO 每次都触发读盘归一化。
    if (
      policyCache
      && nowMs >= policyCache.at
      && nowMs - policyCache.at < POLICY_CACHE_TTL_MS
      && LOG_LEVELS[lv] < LOG_LEVELS[policyCache.effectiveLevel]
    ) {
      return null
    }
    const policy = getPolicy(nowMs, { force: true })
    if (LOG_LEVELS[lv] < LOG_LEVELS[policy.effectiveLevel]) return null

    const cleanMod = String(mod || 'host').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 16) || 'host'
    const traceId = String(meta.traceId || '').trim().slice(0, 40)
    const eventName = String(meta.event || '').trim().slice(0, 48)
    const errInfo = meta.error ? formatCompactError(meta.error) : null
    const fields = { ...(meta.fields || {}) }
    if (meta.costMs !== undefined) fields.costMs = Math.round(Number(meta.costMs) || 0)
    if (meta.outboxId) fields.outboxId = meta.outboxId
    if (meta.groupId) fields.groupId = meta.groupId
    if (meta.msgId) fields.msgId = meta.msgId
    if (meta.batchId) fields.batchId = meta.batchId
    if (errInfo && errInfo.errType) fields.errType = errInfo.errType

    const ts = formatLocalTimestampMs(new Date(nowMs))
    const bodyMsg = sanitizeSingleLine(msg, 400)
    const traceSeg = traceId ? ` [trace=${traceId}]` : ''
    const line = `${ts} [${lv}] [${cleanMod}]${traceSeg} ${bodyMsg}${formatFieldsSuffix(fields)}`
    const entry = {
      seq: ++seqCounter,
      tsMs: nowMs,
      ts,
      source: 'host',
      level: lv,
      mod: cleanMod,
      traceId,
      event: eventName,
      msg: bodyMsg,
      fields,
      raw: line,
    }

    pushRing(hostEntries, entry, maxMemoryStruct)
    // 兼容旧 rt.日志：仅 INFO+ 写入旧数组（或 DEBUG 模式下也写入）
    pushRing(legacyHostLines, line, maxMemoryHost)
    if (LOG_LEVELS[lv] >= LOG_LEVELS.WARN) pushRing(recentErrors, entry, maxMemoryErrors)

    try {
      const fn = lv === 'ERROR' ? (ctxLogger?.error || ctxLogger?.info)
        : lv === 'WARN' ? (ctxLogger?.warn || ctxLogger?.info)
        : ctxLogger?.info
      fn?.call(ctxLogger, `wechat-bridge: [${lv}][${cleanMod}]${traceSeg} ${bodyMsg}`)
    } catch {}

    if (resolvedHostLog) {
      appendRotatingLog(resolvedHostLog, `${line}\n`, { maxBytes: 4 * 1024 * 1024, backupCount: 3 })
    }
    if (resolvedHostEvents && policy.eventsEnabled && (eventName || LOG_LEVELS[lv] >= LOG_LEVELS.WARN)) {
      const ev = {
        tsMs: nowMs,
        ts,
        source: 'host',
        level: lv,
        mod: cleanMod,
        event: eventName || `log.${lv.toLowerCase()}`,
        traceId,
        msg: bodyMsg,
        fields,
        ...(errInfo && errInfo.stack ? { stack: errInfo.stack } : {}),
      }
      appendRotatingLog(resolvedHostEvents, `${JSON.stringify(ev)}\n`, { maxBytes: 2 * 1024 * 1024, backupCount: 2 })
    }
    return entry
  }

  /** 接收来自 python_bridge_proc.js 的子进程单行输出，去掉双重时间戳并结构化入环。 */
  const ingestBridgeLine = (rawLine, { stream = 'stdout' } = {}) => {
    const trimmed = String(rawLine || '').replace(/\r?\n$/, '')
    if (!trimmed.trim()) return null
    let finalLine = trimmed
    let parsed
    if (UNIFIED_LOG_RE.test(trimmed) || LEGACY_PY_TS_RE.test(trimmed)) {
      parsed = parseLogLine(trimmed, { source: 'bridge', seq: ++seqCounter })
    } else {
      const lv = /Traceback|Error:|Exception:/i.test(trimmed) ? 'ERROR' : (stream === 'stderr' ? 'WARN' : 'INFO')
      const ts = formatLocalTimestampMs()
      finalLine = `${ts} [${lv}] [proc] ${sanitizeSingleLine(trimmed, 600)}`
      parsed = parseLogLine(finalLine, { source: 'bridge', seq: ++seqCounter })
    }
    pushRing(bridgeEntries, parsed, maxMemoryStruct)
    if (LOG_LEVELS[parsed.level] >= LOG_LEVELS.WARN) pushRing(recentErrors, parsed, maxMemoryErrors)
    return { line: finalLine, entry: parsed }
  }

  const query = ({
    source = 'all',
    scope = 'memory',
    level = 'ALL',
    mod = '',
    traceId = '',
    q = '',
    sinceMs = 0,
    limit = 150,
    cursor = '',
  } = {}) => {
    const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 150)))
    const wantLevel = String(level || 'ALL').toUpperCase()
    const wantMod = String(mod || '').trim().toLowerCase()
    const wantTrace = String(traceId || '').trim().toLowerCase()
    const wantQ = String(q || '').trim().toLowerCase()
    const minTs = Number(sinceMs) || 0

    let pool = []
    if (scope === 'disk') {
      const loadFile = (basePath, srcName, fallbackPath = '') => {
        const files = [`${basePath}.1`, basePath].filter((p) => p && existsSync(p))
        if (!files.length && fallbackPath && existsSync(fallbackPath)) files.push(fallbackPath)
        const out = []
        let idx = 0
        for (const f of files) {
          let lastTsMs = 0
          for (const line of readTailLines(f, { maxBytes: 512 * 1024, maxLines: 1500 })) {
            const parsed = parseLogLine(line, { source: srcName, seq: ++idx, fallbackTsMs: lastTsMs })
            out.push(parsed)
            if (parsed.ts) lastTsMs = parsed.tsMs
          }
        }
        return out
      }
      if (source === 'host' || source === 'all' || source === 'errors') {
        pool.push(...loadFile(resolvedHostLog, 'host', legacyHostLogFile))
      }
      if (source === 'bridge' || source === 'all' || source === 'errors') {
        pool.push(...loadFile(resolvedBridgeLog, 'bridge'))
      }
      pool.sort((a, b) => a.tsMs - b.tsMs || a.seq - b.seq)
    } else {
      if (source === 'errors') pool = [...recentErrors]
      else if (source === 'host') pool = [...hostEntries]
      else if (source === 'bridge') pool = [...bridgeEntries]
      else pool = [...hostEntries, ...bridgeEntries].sort((a, b) => a.tsMs - b.tsMs || a.seq - b.seq)
    }

    const filtered = pool.filter((item) => {
      if (minTs && item.tsMs < minTs) return false
      if (source === 'errors' && LOG_LEVELS[item.level] < LOG_LEVELS.WARN) return false
      if (wantLevel === 'WARN+') {
        if (LOG_LEVELS[item.level] < LOG_LEVELS.WARN) return false
      } else if (wantLevel !== 'ALL' && item.level !== wantLevel) {
        return false
      }
      if (wantMod && item.mod !== wantMod) return false
      if (wantTrace && !String(item.traceId || '').toLowerCase().includes(wantTrace)) return false
      if (wantQ && !String(item.raw || '').toLowerCase().includes(wantQ)) return false
      return true
    })

    // 倒序分页：cursor 为从末尾跳过的条数（offset）
    const offset = Math.max(0, parseInt(String(cursor || '0').replace(/^off:/, ''), 10) || 0)
    const end = Math.max(0, filtered.length - offset)
    const start = Math.max(0, end - cap)
    const page = filtered.slice(start, end)
    const hasMore = start > 0
    return {
      ok: true,
      items: page,
      totalMatched: filtered.length,
      hasMore,
      nextCursor: hasMore ? `off:${offset + page.length}` : '',
      meta: getSummary(),
    }
  }

  const getSummary = () => {
    const policy = getPolicy(Date.now(), { force: true })
    const fileSize = (p) => {
      try { return p && existsSync(p) ? Number(statSync(p).size || 0) : 0 } catch { return 0 }
    }
    return {
      ...policy,
      recentErrorCount: recentErrors.length,
      hostLogPath: resolvedHostLog,
      bridgeLogPath: resolvedBridgeLog,
      hostLogBytes: fileSize(resolvedHostLog),
      bridgeLogBytes: fileSize(resolvedBridgeLog),
    }
  }

  const setLevelPolicy = ({ level, debugMinutes } = {}) => {
    if (level !== undefined && level !== '') {
      runtimeOverride.level = normalizeLogLevel(level, 'INFO')
    }
    if (debugMinutes !== undefined) {
      const mins = Number(debugMinutes)
      runtimeOverride.debugUntilMs = Number.isFinite(mins) && mins > 0
        ? Date.now() + Math.min(60, Math.max(1, Math.floor(mins))) * 60_000
        : 0
    }
    refreshPolicy()
    return getSummary()
  }

  const buildTraceTimeline = (traceId) => {
    const tid = String(traceId || '').trim()
    if (!tid) return { ok: false, 说: '缺少 traceId' }
    const memRes = query({ source: 'all', scope: 'memory', traceId: tid, limit: 500 })
    const diskRes = query({ source: 'all', scope: 'disk', traceId: tid, limit: 500 })
    const seen = new Set()
    const merged = []
    for (const item of [...diskRes.items, ...memRes.items]) {
      const key = `${item.source}|${item.level || ''}|${item.mod || ''}|${item.raw || `${item.ts}|${item.msg}`}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(item)
    }
    merged.sort((a, b) => a.tsMs - b.tsMs)
    const first = merged[0]
    const last = merged[merged.length - 1]
    const stages = {}
    for (const item of merged) {
      const ms = Number(item.fields?.costMs || item.fields?.uiaCostMs || 0)
      if (ms > 0) stages[item.mod] = (stages[item.mod] || 0) + ms
    }
    return {
      ok: true,
      traceId: tid,
      summary: {
        count: merged.length,
        startTs: first?.ts || '',
        endTs: last?.ts || '',
        e2eMs: first && last ? Math.max(0, last.tsMs - first.tsMs) : 0,
        stages,
        hasError: merged.some((x) => LOG_LEVELS[x.level] >= LOG_LEVELS.WARN),
      },
      items: merged,
    }
  }

  return {
    legacyHostLines,
    hostEntries,
    bridgeEntries,
    recentErrors,
    debug: (mod, msg, meta) => writeHost('DEBUG', mod, msg, meta),
    info: (mod, msg, meta) => writeHost('INFO', mod, msg, meta),
    warn: (mod, msg, meta) => writeHost('WARN', mod, msg, meta),
    error: (mod, msg, meta) => writeHost('ERROR', mod, msg, meta),
    event: (eventName, mod, msg, meta = {}) => writeHost(meta.level || 'INFO', mod, msg, { ...meta, event: eventName }),
    legacy: (text) => writeHost(inferLegacyLevel(text), 'host', String(text)),
    withTrace: (traceId) => ({
      debug: (mod, msg, meta = {}) => writeHost('DEBUG', mod, msg, { ...meta, traceId }),
      info: (mod, msg, meta = {}) => writeHost('INFO', mod, msg, { ...meta, traceId }),
      warn: (mod, msg, meta = {}) => writeHost('WARN', mod, msg, { ...meta, traceId }),
      error: (mod, msg, meta = {}) => writeHost('ERROR', mod, msg, { ...meta, traceId }),
    }),
    ingestBridgeLine,
    query,
    buildTraceTimeline,
    getSummary,
    setLevelPolicy,
    refreshPolicy,
  }
}

/**
 * 确定性脱敏器：同一次导出内相同 wxid/群ID/群名映射到固定占位符，保护隐私同时不丢关联性。
 */
export function createDiagnosticRedactor(config = {}, { maskChatText = true } = {}) {
  const salt = randomBytes(8).toString('hex')
  const shortHash = (val) => createHash('sha256').update(`${salt}:${val}`).digest('hex').slice(0, 4)

  const exactSecrets = []
  if (config.令牌) exactSecrets.push(String(config.令牌))

  const namedAliases = []
  const addAlias = (raw, label) => {
    const s = String(raw || '').trim()
    if (s.length >= 2) namedAliases.push([s, label])
  }
  ;(Array.isArray(config.主人) ? config.主人 : []).forEach((w, i) => addAlias(w, `<MASTER_${i + 1}>`))
  if (config.主人显示名) addAlias(config.主人显示名, '<MASTER_NICK>')
  ;(Array.isArray(config.绑定) ? config.绑定 : []).forEach((b, i) => {
    if (b && b.聊天) addAlias(b.聊天, `<CHAT_${i + 1}>`)
  })
  if (config.默认会话) addAlias(config.默认会话, '<DEFAULT_CHAT>')
  ;(Array.isArray(config.批量群) ? config.批量群 : []).forEach((g, i) => {
    if (typeof g === 'string') addAlias(g, `<BATCH_GROUP_${i + 1}>`)
    else if (g && g.聊天) addAlias(g.聊天, `<BATCH_GROUP_${i + 1}>`)
  })
  ;(Array.isArray(config.屏蔽规则) ? config.屏蔽规则 : []).forEach((r, i) => {
    if (!r || typeof r !== 'object') return
    if (r.target) addAlias(r.target, `<BLOCK_${i + 1}>`)
    if (r.chat) addAlias(r.chat, `<BLOCK_CHAT_${i + 1}>`)
    if (r.label) addAlias(r.label, `<BLOCK_LABEL_${i + 1}>`)
  })
  // 长串优先替换，避免子串部分替换
  namedAliases.sort((a, b) => b[0].length - a[0].length)

  return function redact(input) {
    let text = String(input == null ? '' : input)
    for (const sec of exactSecrets) {
      if (sec) text = text.split(sec).join('[REDACTED_SECRET]')
    }
    text = text
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{6,}/gi, '$1[REDACTED_SECRET]')
      .replace(/(x-bridge-token["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED_SECRET]')
      .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_SECRET]')
      .replace(/\b(SESSDATA|bili_jct|DedeUserID)=[^;\s"'&]+/gi, '$1=[REDACTED_SECRET]')
      .replace(/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s"']+/gi, '$1<USER>')
      .replace(/(\/(?:Users|home)\/)[^\/\s"']+/gi, '$1<USER>')
      .replace(/\bwxid_[A-Za-z0-9_-]{4,}\b/g, (m) => `wxid_***${shortHash(m)}`)
      .replace(/\b\d{5,}@chatroom(?![A-Za-z0-9])/g, (m) => `room_***${shortHash(m)}`)

    for (const [raw, alias] of namedAliases) {
      text = text.split(raw).join(alias)
    }
    if (maskChatText) {
      // 不只掩码超长正文：真实聊天短句（>=4 字）同样可能带私密信息；保留前 2 字供定位上下文。
      text = text.replace(/「([^」]{4,})」/g, (_, inner) => `「${inner.slice(0, Math.min(2, inner.length))}…(len=${inner.length})」`)
    }
    return text
  }
}

/** 生成一键脱敏诊断包（JSON 或可读 TXT）。 */
export function buildDiagnosticBundle({
  logger,
  config = {},
  health = {},
  outbox = [],
  pluginVersion = '0.0.0',
  lines = 300,
  sinceMinutes = 0,
  sinceMs = 0,
  traceId = '',
  format = 'txt',
  maskChatText = true,
} = {}) {
  // 诊断包始终强制掩码聊天正文；保留参数仅为兼容旧调用签名，不能通过 false 关闭脱敏。
  void maskChatText
  const redact = createDiagnosticRedactor(config, { maskChatText: true })
  // 递归对对象里的字符串值脱敏：不再对 JSON.stringify 后的文本做正则（Windows JSON 双反斜杠
  // 会让路径正则漏网，而且秘密中若含引号/反斜杠还可能破坏 JSON 结构）。
  const redactDeep = (value) => {
    if (typeof value === 'string') return redact(value)
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map((x) => redactDeep(x))
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v)
    return out
  }
  const lineCap = Math.max(50, Math.min(1000, Math.floor(Number(lines) || 300)))
  // 时间窗：sinceMs（绝对下界）优先；否则由 sinceMinutes 折算；0 = 不按时间过滤，保持旧的「最近 N 行」行为。
  // 注意 logger.query 解构的参数名是 sinceMs（内部再折算成 minTs 过滤，见 query()）。
  const rawSinceMs = Number(sinceMs) || 0
  const rawSinceMins = Math.max(0, Math.min(1440, Math.floor(Number(sinceMinutes) || 0)))
  const nowMs = Date.now()
  const minTs = rawSinceMs > 0
    ? Math.floor(rawSinceMs)
    : (rawSinceMins > 0 ? nowMs - rawSinceMins * 60_000 : 0)
  const windowMinutes = minTs > 0
    ? (rawSinceMs > 0 ? Math.max(1, Math.round((nowMs - minTs) / 60_000)) : rawSinceMins)
    : 0
  const rangeLabel = minTs > 0
    ? (windowMinutes === 60 ? '最近 1 小时' : (windowMinutes === 180 ? '最近 3 小时' : `最近 ${windowMinutes} 分钟`))
    : ''
  const timeQuery = minTs ? { sinceMs: minTs } : {}
  const hostRes = logger.query({ source: 'host', scope: 'disk', limit: lineCap, ...timeQuery })
  const bridgeRes = logger.query({ source: 'bridge', scope: 'disk', limit: lineCap, ...timeQuery })
  const errRes = logger.query({ source: 'errors', scope: 'memory', limit: 50, ...timeQuery })

  const payload = {
    _meta: {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      pluginVersion,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      rangeLabel,
      sinceMinutes: rawSinceMins,
      sinceMs: minTs,
      logSummary: redactDeep(logger.getSummary()),
    },
    health: redactDeep({
      微信在线: health.微信在线,
      UIA存活: health.UIA存活,
      熔断秒: health.熔断秒,
      上报新鲜: health.上报新鲜,
      上报距秒: health.上报距秒,
      队列积压: health.队列积压,
      看图缓存条数: health.看图缓存条数,
      膨胀会话数: Array.isArray(health.膨胀会话) ? health.膨胀会话.length : 0,
      独立子窗数: Array.isArray(health.独立子窗) ? health.独立子窗.length : 0,
      最近报错: health.最近报错 || null,
      桥接运行中: health.桥接运行中,
    }),
    safeConfig: sanitizeConfigForExport(config),
    outboxSnapshot: {
      total: Array.isArray(outbox) ? outbox.length : 0,
      items: (Array.isArray(outbox) ? outbox : []).slice(0, 15).map((x) => ({
        id: x.id || '',
        groupId: x.groupId || '',
        traceId: x.traceId || '',
        isGroup: Boolean(x.isGroup),
        attempt: Number(x.attempt || 0),
        hasImages: Array.isArray(x.images) && x.images.length > 0,
        ageSec: x.at ? Math.round((Date.now() - Number(x.at)) / 1000) : 0,
      })),
    },
    recentErrors: errRes.items.map((x) => redact(x.raw)),
    hostLogs: hostRes.items.map((x) => redact(x.raw)),
    bridgeLogs: bridgeRes.items.map((x) => redact(x.raw)),
    ...(traceId ? { traceTimeline: redactDeep(logger.buildTraceTimeline(traceId)) } : {}),
  }

  const stamp = formatLocalTimestampMs().replace(/[-:\s.]/g, '').slice(0, 14)
  if (format === 'json') {
    const content = JSON.stringify(payload, null, 2)
    return {
      ok: true,
      filename: `wxbridge-diag-${stamp}.json`,
      contentType: 'application/json; charset=utf-8',
      content,
      stats: { hostLines: payload.hostLogs.length, bridgeLines: payload.bridgeLogs.length, errorCount: payload.recentErrors.length, bytes: Buffer.byteLength(content, 'utf8') },
    }
  }

  const sections = [
    `# DSH 微信桥脱敏诊断包 (${payload._meta.exportedAt})`,
    `版本: v${pluginVersion} | Node: ${process.version} | 平台: ${process.platform}/${process.arch}${rangeLabel ? ` | 范围: ${rangeLabel}` : ''}`,
    '',
    '## 1. 健康快照',
    JSON.stringify(payload.health, null, 2),
    '',
    '## 2. 出站队列快照 (不含正文)',
    JSON.stringify(payload.outboxSnapshot, null, 2),
    '',
    '## 3. 安全策略配置',
    JSON.stringify(payload.safeConfig.config, null, 2),
    '',
    `## 4. 最近错误与警告 (${payload.recentErrors.length} 条)`,
    payload.recentErrors.join('\n') || '（无）',
    '',
    rangeLabel
      ? `## 5. 宿主日志 (${rangeLabel}，${payload.hostLogs.length} 行)`
      : `## 5. 宿主日志 (最近 ${payload.hostLogs.length} 行)`,
    payload.hostLogs.join('\n') || '（无）',
    '',
    rangeLabel
      ? `## 6. 桥接日志 (${rangeLabel}，${payload.bridgeLogs.length} 行)`
      : `## 6. 桥接日志 (最近 ${payload.bridgeLogs.length} 行)`,
    payload.bridgeLogs.join('\n') || '（无）',
  ]
  if (payload.traceTimeline) {
    sections.push('', `## 7. Trace 链路瀑布 (${traceId})`, JSON.stringify(payload.traceTimeline.summary, null, 2))
    sections.push(...(payload.traceTimeline.items || []).map((x) => x.raw || JSON.stringify(x)))
  }
  const content = sections.join('\n')
  return {
    ok: true,
    filename: `wxbridge-diag-${stamp}.txt`,
    contentType: 'text/plain; charset=utf-8',
    content,
    stats: { hostLines: payload.hostLogs.length, bridgeLines: payload.bridgeLogs.length, errorCount: payload.recentErrors.length, bytes: Buffer.byteLength(content, 'utf8') },
  }
}
