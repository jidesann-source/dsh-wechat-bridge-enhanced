// DSH「通到微信」· 方案 B / Wave 1 路 A
// Antigravity ACP 常驻引擎 + 本地 Streamable HTTP MCP 桥。
//
// 本模块只依赖 Node 内置模块，提供三块能力：
//   1. evaluateAgyGroupPermission：群聊沙箱 Worker 的权限白名单纯函数
//   2. createAgyMcpBridge：给 agy 用的本机 loopback HTTP MCP JSON-RPC 服务
//   3. createAgyAcpPool：group / owner 两个懒启动常驻 ACP Worker 与多会话管理
//
// 协议以实测 Antigravity ACP Server 1.5.30 为准：JSON-RPC 2.0 按行（\n）走 stdio。

import { spawn as nodeSpawn } from 'node:child_process'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const safeStr = (v) => String(v == null ? '' : v).trim()
const IS_WIN = process.platform === 'win32'
const DEFAULT_MODEL_ID = 'gemini-4-hydrogen-low'
const MAX_HTTP_BODY = 2 * 1024 * 1024
const INITIALIZE_PARAMS = {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  },
  clientInfo: { name: 'dsh-wechat-bridge', version: '1.0.0' },
}
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const DEFAULT_HIDDEN_HELPER = join(
  dirname(fileURLToPath(import.meta.url)), '..', 'bridge', 'wx_agy_hidden.py',
)

/** 无外部依赖的字符串消息提取。 */
function errorMessage(err) {
  if (!err) return '未知错误'
  if (typeof err === 'string') return err
  return safeStr(err.message || err.error || err.reason) || String(err)
}

/** 构造带 code 的错误，便于 runTurn 判断是否需要重启 Worker。 */
function acpError(code, message, extra = {}) {
  const err = new Error(String(message || code || 'ACP 错误'))
  err.code = code
  Object.assign(err, extra)
  return err
}

/** SHA-256 十六进制摘要（人设变化时用于判断会话是否还能复用）。 */
function sha256(text) {
  return createHash('sha256').update(String(text == null ? '' : text), 'utf8').digest('hex')
}

/** 恒定时间字符串比较（长度不同直接失败；内容用 timingSafeEqual）。 */
function timingSafeStringEqual(a, b) {
  const left = Buffer.from(String(a == null ? '' : a), 'utf8')
  const right = Buffer.from(String(b == null ? '' : b), 'utf8')
  if (left.length !== right.length) return false
  try {
    return timingSafeEqual(left, right)
  } catch {
    return false
  }
}

/** 从 toolCall 里尽量安全地取出参数对象。 */
function toolCallArgs(tc) {
  const candidate = (tc && (tc.args || tc.rawInput)) || {}
  return candidate && typeof candidate === 'object' ? candidate : {}
}

/**
 * 群聊沙箱权限白名单（纯函数）。
 *
 * 只允许：
 *   - call_mcp_tool 且 ServerName/serverName === allowedServerName
 *   - mcp_<allowedServerName>_* 形式的 MCP 工具
 *   - read_file 且路径严格位于 mcpSchemaDir 内（防 .. 穿越）
 *
 * 其余（run_command / write_file / edit_file / 其他 MCP server / 普通 read_file
 * / browser / invoke_subagent 等）全部拒绝。
 */
export function evaluateAgyGroupPermission(params, {
  allowedServerName = 'wechat',
  mcpSchemaDir = '',
} = {}) {
  const serverName = safeStr(allowedServerName) || 'wechat'
  const schemaDir = safeStr(mcpSchemaDir)
  const tc = (params && typeof params === 'object' && params.toolCall) || {}
  const name = safeStr(tc.name).toLowerCase()
  const args = toolCallArgs(tc)

  if (!name) {
    return { allow: false, reason: '缺少工具名，拒绝' }
  }

  if (name === 'call_mcp_tool') {
    const got = safeStr(args.ServerName != null ? args.ServerName : args.serverName)
    if (got === serverName) {
      return { allow: true, reason: `允许调用 MCP 服务 ${serverName}` }
    }
    return { allow: false, reason: `仅允许调用 MCP 服务 ${serverName}，实际为 ${got || '(空)'}` }
  }

  const mcpPrefix = `mcp_${serverName.toLowerCase()}_`
  if (name.startsWith(mcpPrefix)) {
    return { allow: true, reason: `允许调用 MCP 工具 ${name}` }
  }

  if (name === 'read_file') {
    if (!schemaDir) {
      return { allow: false, reason: '未配置 MCP schema 目录，read_file 一律拒绝' }
    }
    const rawPath = args.Path != null ? args.Path : args.path
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      return { allow: false, reason: 'read_file 缺少有效路径' }
    }
    try {
      const root = resolve(schemaDir)
      const target = resolve(rawPath)
      // Windows 路径大小写不敏感：折叠后再做 relative 判断；其他平台保持原样。
      const cmpRoot = IS_WIN ? root.toLowerCase() : root
      const cmpTarget = IS_WIN ? target.toLowerCase() : target
      const rel = relative(cmpRoot, cmpTarget)
      const relFold = IS_WIN ? rel.toLowerCase() : rel
      const inside = Boolean(relFold)
        && relFold !== '..'
        && !relFold.startsWith(`..${sep}`)
        && !isAbsolute(rel)
      if (inside) {
        // 词法校验通过后，再对目标或最近存在的父目录做 realpath 校验，
        // 防止通过符号链接 / Windows 目录联接逃出 schemaDir。
        try {
          const realRoot = existsSync(root) ? realpathSync(root) : ''
          if (realRoot) {
            let probe = target
            while (probe && !existsSync(probe)) {
              const parent = dirname(probe)
              if (!parent || parent === probe) {
                probe = ''
                break
              }
              probe = parent
            }
            if (probe && existsSync(probe)) {
              const realProbe = realpathSync(probe)
              const cmpRealRoot = IS_WIN ? realRoot.toLowerCase() : realRoot
              const cmpRealProbe = IS_WIN ? realProbe.toLowerCase() : realProbe
              const realRel = relative(cmpRealRoot, cmpRealProbe)
              const realRelFold = IS_WIN ? realRel.toLowerCase() : realRel
              const realInside = realRelFold === ''
                || (realRelFold !== '..'
                  && !realRelFold.startsWith(`..${sep}`)
                  && !isAbsolute(realRel))
              if (!realInside) {
                return { allow: false, reason: 'read_file 路径经符号链接越出 MCP schema 目录，拒绝' }
              }
            }
          }
        } catch (realErr) {
          return { allow: false, reason: `read_file 路径解析失败：${errorMessage(realErr)}` }
        }
        return { allow: true, reason: '允许读取 MCP schema 目录内文件' }
      }
      return { allow: false, reason: 'read_file 路径越出 MCP schema 目录，拒绝' }
    } catch (err) {
      return { allow: false, reason: `read_file 路径非法：${errorMessage(err)}` }
    }
  }

  return { allow: false, reason: `群聊沙箱不允许工具：${name}` }
}

/** 把任意 callTool 返回值规范成 MCP tools/call 结果。 */
function toMcpToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const content = value.content.map((item) => {
      if (item && typeof item === 'object' && typeof item.text === 'string') {
        return { type: safeStr(item.type) || 'text', text: item.text }
      }
      let text = ''
      try {
        text = typeof item === 'string' ? item : JSON.stringify(item)
      } catch {
        text = String(item)
      }
      return { type: 'text', text: text == null ? '' : String(text) }
    })
    const result = { content }
    if (value.isError === true) result.isError = true
    return result
  }

  let text = ''
  if (value == null) {
    text = ''
  } else if (typeof value === 'string') {
    text = value
  } else if (typeof value === 'object' && typeof value.text === 'string') {
    text = value.text
  } else if (typeof value === 'object' && typeof value.content === 'string') {
    text = value.content
  } else {
    try {
      text = JSON.stringify(value)
    } catch {
      text = String(value)
    }
  }
  const result = { content: [{ type: 'text', text: text == null ? '' : String(text) }] }
  if (value && typeof value === 'object' && value.isError === true) result.isError = true
  return result
}

/** 读取请求体，上限 2MB。 */
function readRequestBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    if (!req || typeof req.on !== 'function') {
      rejectBody(acpError('HTTP_BODY', '请求对象不可读'))
      return
    }
    // 框架可能已经读完 body；此时再等 'end' 会永久挂起，交给上层按空体处理。
    if (req.readableEnded) {
      resolveBody('')
      return
    }
    const chunks = []
    let size = 0
    let settled = false

    const cleanup = () => {
      try { req.removeListener('data', onData) } catch {}
      try { req.removeListener('end', onEnd) } catch {}
      try { req.removeListener('error', onError) } catch {}
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      cleanup()
      rejectBody(err)
    }
    const onData = (chunk) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buf.length
      if (size > MAX_HTTP_BODY) {
        fail(acpError('HTTP_TOO_LARGE', '请求体超过 2MB 上限', { statusCode: 413 }))
        return
      }
      chunks.push(buf)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      cleanup()
      resolveBody(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = (err) => fail(err)

    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onError)
  })
}

/** 统一 JSON 响应；同时兼容 Node ServerResponse 与测试 mock。 */
function sendJson(res, status, payload, headers = {}) {
  if (!res) return
  const body = payload === undefined ? '' : JSON.stringify(payload)
  const outHeaders = { ...headers }
  if (payload === undefined) {
    outHeaders['content-length'] = '0'
  } else {
    outHeaders['content-type'] = 'application/json; charset=utf-8'
    outHeaders['content-length'] = Buffer.byteLength(body)
  }
  try {
    if (typeof res.writeHead === 'function') {
      res.writeHead(status, outHeaders)
    } else {
      res.statusCode = status
      if (typeof res.setHeader === 'function') {
        for (const [k, v] of Object.entries(outHeaders)) res.setHeader(k, v)
      }
    }
  } catch {
    try { res.statusCode = status } catch {}
  }
  try {
    if (typeof res.end === 'function') res.end(body)
  } catch {}
}

/** 从 Authorization 头做 Bearer 校验。 */
function authorizationHeader(req) {
  const headers = (req && req.headers) || {}
  let value = headers.authorization
  if (value == null) value = headers.Authorization
  if (Array.isArray(value)) value = value[0]
  return safeStr(value)
}

/**
 * 创建本地 HTTP MCP 桥。
 *
 * 安全边界：
 *   - 仅允许 loopback（mock 测试允许 remoteAddress 缺失）
 *   - 必须带 Authorization: Bearer <authToken>，恒定时间比对
 *
 * 路由遵循实测握手：server/discover → -32601，initialize → 标准 MCP，
 * notifications/* → 202，ping / tools/list / tools/call 正常处理。
 */
export function createAgyMcpBridge({
  getTools,
  callTool,
  authToken,
  logger = () => {},
} = {}) {
  const token = String(authToken == null ? '' : authToken)
  const expectedAuth = `Bearer ${token}`
  const mcpSessionId = randomUUID()
  const log = (msg) => {
    try { logger(String(msg)) } catch {}
  }

  const handleHttpRequest = async (req, res, parsedBody) => {
    try {
      const remote = safeStr(req && req.socket && req.socket.remoteAddress)
      if (remote && !LOOPBACK_ADDRESSES.has(remote)) {
        sendJson(res, 403, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'Forbidden: loopback only' },
        })
        return
      }

      const gotAuth = authorizationHeader(req)
      if (!timingSafeStringEqual(gotAuth, expectedAuth)) {
        sendJson(res, 401, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Unauthorized' },
        })
        return
      }

      const method = safeStr(req && req.method).toUpperCase() || 'POST'
      if (method === 'DELETE') {
        sendJson(res, 200, undefined)
        return
      }
      if (method !== 'POST') {
        sendJson(res, 405, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'Method Not Allowed' },
        })
        return
      }

      let payload = parsedBody
      if (payload === undefined && req && req.body !== undefined) payload = req.body
      if (payload === undefined) {
        let text = ''
        try {
          text = await readRequestBody(req)
        } catch (err) {
          const status = Number(err && err.statusCode) || 400
          sendJson(res, status, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: errorMessage(err) },
          })
          return
        }
        if (!text.trim()) {
          sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: empty body' },
          })
          return
        }
        payload = text
      }

      if (Buffer.isBuffer(payload)) payload = payload.toString('utf8')
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload)
        } catch {
          sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          })
          return
        }
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        })
        return
      }

      let url = null
      try {
        url = new URL(String((req && req.url) || '/'), 'http://127.0.0.1')
      } catch {
        url = null
      }
      const workerRaw = safeStr(url && url.searchParams.get('worker')).toLowerCase()
      const workerKind = workerRaw === 'owner' ? 'owner' : 'group'

      const hasId = Object.prototype.hasOwnProperty.call(payload, 'id')
        && payload.id !== undefined
        && payload.id !== null
      if (!hasId) {
        // notifications/initialized、notifications/roots/list_changed 等通知
        sendJson(res, 202, undefined)
        return
      }

      const id = payload.id
      const methodName = safeStr(payload.method)
      const replyResult = (result, headers = {}) => sendJson(
        res,
        200,
        { jsonrpc: '2.0', id, result },
        headers,
      )
      const replyError = (code, message) => sendJson(
        res,
        200,
        { jsonrpc: '2.0', id, error: { code, message } },
      )

      if (methodName === 'server/discover') {
        replyError(-32601, 'Method not found')
        return
      }
      if (methodName === 'initialize') {
        const proto = payload.params && payload.params.protocolVersion
        replyResult({
          protocolVersion: proto || '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'dsh-wechat-bridge-mcp', version: '1.0.0' },
        }, { 'mcp-session-id': mcpSessionId })
        return
      }
      if (methodName === 'ping') {
        replyResult({})
        return
      }
      if (methodName === 'tools/list') {
        try {
          const listed = typeof getTools === 'function'
            ? await getTools({ workerKind })
            : { tools: [] }
          const rawTools = Array.isArray(listed)
            ? listed
            : (Array.isArray(listed && listed.tools) ? listed.tools : [])
          const tools = rawTools
            .filter((tool) => tool && typeof tool === 'object')
            .map((tool) => ({
              ...tool,
              name: safeStr(tool.name),
              description: safeStr(tool.description),
              inputSchema: (tool.inputSchema && typeof tool.inputSchema === 'object')
                ? tool.inputSchema
                : { type: 'object', properties: {} },
            }))
          replyResult({ tools })
        } catch (err) {
          replyError(-32603, errorMessage(err))
        }
        return
      }
      if (methodName === 'tools/call') {
        const params = (payload.params && typeof payload.params === 'object') ? payload.params : {}
        const name = safeStr(params.name)
        const rawArgs = params.arguments
        const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {}
        const meta = (params._meta && typeof params._meta === 'object') ? params._meta : {}
        const acpSessionId = safeStr(
          meta['antigravity.google/conversation_id'] || meta.conversation_id,
        )

        if (!name) {
          replyResult({
            content: [{ type: 'text', text: '缺少工具名' }],
            isError: true,
          })
          return
        }
        if (typeof callTool !== 'function') {
          replyResult({
            content: [{ type: 'text', text: '工具执行器未配置' }],
            isError: true,
          })
          return
        }

        const controller = new AbortController()
        const onAbort = () => {
          try { controller.abort() } catch {}
        }
        try {
          if (req && typeof req.once === 'function') req.once('aborted', onAbort)
          if (res && typeof res.once === 'function') {
            res.once('close', () => {
              if (!res.writableEnded) onAbort()
            })
          }
        } catch {}

        try {
          const raw = await callTool({
            name,
            args,
            acpSessionId,
            workerKind,
            signal: controller.signal,
          })
          replyResult(toMcpToolResult(raw))
        } catch (err) {
          // 工具异常必须作为 MCP isError 结果返回，绝不能让 HTTP 500 打断 ACP。
          replyResult({
            content: [{ type: 'text', text: errorMessage(err) }],
            isError: true,
          })
        } finally {
          try { if (req && typeof req.removeListener === 'function') req.removeListener('aborted', onAbort) } catch {}
        }
        return
      }

      replyError(-32601, 'Method not found')
    } catch (err) {
      log(`[agy-mcp] 处理请求失败：${errorMessage(err)}`)
      try {
        if (!res || !res.writableEnded) {
          sendJson(res, 500, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32603, message: 'Internal error' },
          })
        }
      } catch {}
    }
  }

  return { handleHttpRequest, authToken: token }
}

/** 默认 Python 查找逻辑（与 wx_agy_usage.py 包装同一套运行时）。 */
function defaultResolvePython() {
  const home = process.env.USERPROFILE || process.env.HOME || homedir()
  const candidates = [
    process.env.DSH_WECHAT_PYTHON,
    home ? join(home, '.dsh', 'wechat-bridge-runtime', 'python', 'python.exe') : '',
  ]
  for (const candidate of candidates) {
    const p = safeStr(candidate)
    if (p && existsSync(p)) return p
  }
  return ''
}

/** settings.json 强制 useG1Credits:false，保留已有合法字段。 */
function ensureSettingsJson(geminiDir) {
  const dir = resolve(safeStr(geminiDir))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'settings.json')
  let data = {}
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed
    } catch {
      data = {}
    }
  }
  data.useG1Credits = false
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return file
}

/** 数值归一化。 */
function toNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/** 把 ACP 最终 usage 规范成固定字段。 */
function normalizeUsage(raw) {
  const u = (raw && typeof raw === 'object') ? raw : {}
  const inputTokens = toNumber(u.inputTokens != null ? u.inputTokens : u.input_tokens)
  const outputTokens = toNumber(u.outputTokens != null ? u.outputTokens : u.output_tokens)
  const cachedReadTokens = toNumber(
    u.cachedReadTokens != null ? u.cachedReadTokens : u.cached_read_tokens,
  )
  const cachedWriteTokens = toNumber(
    u.cachedWriteTokens != null ? u.cachedWriteTokens : u.cached_write_tokens,
  )
  const thoughtTokens = toNumber(u.thoughtTokens != null ? u.thoughtTokens : u.thought_tokens)
  let totalTokens = toNumber(u.totalTokens != null ? u.totalTokens : u.total_tokens)
  if (!totalTokens) {
    totalTokens = inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens + thoughtTokens
  }
  return {
    inputTokens,
    outputTokens,
    cachedReadTokens,
    cachedWriteTokens,
    thoughtTokens,
    totalTokens,
  }
}

function emptyUsage() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
    thoughtTokens: 0,
    totalTokens: 0,
  }
}

/** 额度类错误识别（用于 host 决定是否回落 DSH）。 */
function isQuotaError(text) {
  return /quota|rate[\s_-]?limit|resource[\s_-]?exhausted|too many requests|\b429\b|额度|配额|超限|限流/i
    .test(String(text == null ? '' : text))
}

/**
 * 创建 group / owner 两个懒启动常驻 ACP Worker 的会话池。
 */
export function createAgyAcpPool({
  resolveBin,
  getMcpUrl,
  mcpAuthToken,
  dataDir,
  logger = () => {},
  spawnImpl,
  resolvePython = defaultResolvePython,
  hiddenHelperPath,
  requestTimeoutMs = 30_000,
  promptTimeoutMs = 120_000,
  sessionIdleTtlMs,
  sessionTtlMs,
  maxSessions,
  maxSessionCount,
  onUsageUpdate,
} = {}) {
  const log = (msg) => {
    try { logger(String(msg)) } catch {}
  }
  const reqTimeout = Math.max(1, toNumber(requestTimeoutMs) || 30_000)
  const turnTimeout = Math.max(1, toNumber(promptTimeoutMs) || 120_000)
  const sessionIdleTtl = Math.max(
    1,
    toNumber(sessionIdleTtlMs != null ? sessionIdleTtlMs : sessionTtlMs) || 30 * 60_000,
  )
  const sessionCap = Math.max(
    1,
    Math.floor(toNumber(maxSessions != null ? maxSessions : maxSessionCount) || 128),
  )
  const baseDir = resolve(safeStr(dataDir) || process.cwd())
  const mcpToken = String(mcpAuthToken == null ? '' : mcpAuthToken)
  const helperPath = hiddenHelperPath === undefined
    ? DEFAULT_HIDDEN_HELPER
    : safeStr(hiddenHelperPath)

  const workerSpecs = {
    group: {
      kind: 'group',
      cwd: join(baseDir, 'agy-wechat-sandbox'),
      geminiDir: join(baseDir, 'agy-wechat-group-gemini'),
      cliDirName: 'wx-group',
      args: [
        'acp', '--stdio', '--sandbox', '--include-default-customizations=false',
        '--cli_dir_name', 'wx-group',
        '--gemini-dir', join(baseDir, 'agy-wechat-group-gemini'),
      ],
    },
    owner: {
      kind: 'owner',
      cwd: baseDir,
      geminiDir: join(baseDir, 'agy-wechat-owner-gemini'),
      cliDirName: 'wx-owner',
      args: [
        'acp', '--stdio',
        '--cli_dir_name', 'wx-owner',
        '--gemini-dir', join(baseDir, 'agy-wechat-owner-gemini'),
        '--dangerously-skip-permissions',
      ],
    },
  }

  const workers = { group: null, owner: null }
  const starting = new Map()
  const sessions = new Map() // chatKey -> session
  const acpIndex = new Map() // acpSessionId -> chatKey
  const activeTurns = new Map() // acpSessionId -> turn context
  const chatLocks = new Map()
  const workerTurns = { group: 0, owner: 0 }
  const consecutiveTimeouts = { group: 0, owner: 0 }
  const stats = { totalTurns: 0, totalTokens: 0 }
  let disposed = false
  let requestSeq = 0
  let sessionSweepTimer = null

  const specOf = (kind) => workerSpecs[kind === 'owner' ? 'owner' : 'group']

  async function resolveBinPath(kind) {
    let value
    if (typeof resolveBin === 'function') value = await resolveBin({ workerKind: kind })
    else value = resolveBin
    if (value && typeof value === 'object') {
      if (value.ok === false) {
        throw acpError('ACP_BIN_MISSING', safeStr(value.reason) || '未找到 agy 可执行文件')
      }
      value = value.path != null ? value.path : value.binPath
    }
    const bin = safeStr(value)
    if (!bin) throw acpError('ACP_BIN_MISSING', `未配置 ${kind} Worker 的 agy 路径`)
    return bin
  }

  async function mcpUrlFor(kind) {
    let value
    if (typeof getMcpUrl === 'function') value = await getMcpUrl({ workerKind: kind })
    else value = getMcpUrl
    if (value && typeof value === 'object') value = value.url
    let url = safeStr(value)
    if (!url) throw acpError('ACP_MCP_URL', 'MCP 桥 URL 未配置')
    // 确保 worker 参数严格对应本次 Worker（group / owner），避免宿主复用错 URL。
    try {
      const parsed = new URL(url)
      parsed.searchParams.set('worker', kind)
      url = parsed.toString()
    } catch {
      if (!/[?&]worker=/.test(url)) {
        url += `${url.includes('?') ? '&' : '?'}worker=${encodeURIComponent(kind)}`
      }
    }
    return url
  }

  function buildSpawnCommand(kind, binPath) {
    const spec = specOf(kind)
    let command = binPath
    let args = spec.args.slice()
    let viaHelper = false
    if (!spawnImpl && IS_WIN) {
      let py = ''
      try {
        py = typeof resolvePython === 'function' ? resolvePython() : resolvePython
      } catch {
        py = ''
      }
      py = safeStr(py)
      if (py && existsSync(py) && helperPath && existsSync(helperPath)) {
        command = py
        args = [helperPath, binPath, ...spec.args]
        viaHelper = true
      }
    }
    return {
      command,
      args,
      viaHelper,
      options: {
        cwd: spec.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        env: { ...process.env },
      },
    }
  }

  function rejectPending(worker, err) {
    for (const [, pending] of worker.pending) {
      try { clearTimeout(pending.timer) } catch {}
      try { pending.reject(err) } catch {}
    }
    worker.pending.clear()
  }

  function invalidateSessionsForWorker(kind, generation) {
    for (const [key, session] of [...sessions]) {
      if (session.workerKind !== kind || session.generation !== generation) continue
      if (sessions.get(key) === session) sessions.delete(key)
      if (acpIndex.get(session.acpSessionId) === key) acpIndex.delete(session.acpSessionId)
      const turn = activeTurns.get(session.acpSessionId)
      if (turn) turn.crashed = true
    }
  }

  function feedWorker(worker, chunk) {
    worker.buf += String(chunk)
    if (worker.buf.length > 8 * 1024 * 1024) {
      worker.buf = ''
      worker.lastError = 'ACP stdout 单行超过 8MB，已中止 Worker'
      void stopWorker(worker)
      return
    }
    for (;;) {
      const idx = worker.buf.indexOf('\n')
      if (idx < 0) break
      let line = worker.buf.slice(0, idx)
      worker.buf = worker.buf.slice(idx + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      line = line.trim()
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        worker.lastError = 'ACP stdout 返回非 JSON 行'
        continue
      }
      try {
        handleWorkerMessage(worker, msg)
      } catch (err) {
        worker.lastError = `ACP 消息处理异常：${errorMessage(err)}`
        log(`[agy-acp] 处理 Worker 消息失败：${errorMessage(err)}`)
      }
    }
  }

  function sendJsonLine(worker, payload) {
    try {
      if (!worker.alive || !worker.child || !worker.child.stdin || !worker.child.stdin.writable) {
        return false
      }
      worker.child.stdin.write(`${JSON.stringify(payload)}\n`)
      return true
    } catch (err) {
      worker.lastError = errorMessage(err)
      return false
    }
  }

  function sendSessionCancel(worker, acpSessionId) {
    const sid = safeStr(acpSessionId)
    if (!sid || !worker || !worker.alive) return false
    return sendJsonLine(worker, {
      jsonrpc: '2.0',
      method: 'session/cancel',
      params: { sessionId: sid },
    })
  }

  function replyServerRequest(worker, id, result) {
    sendJsonLine(worker, { jsonrpc: '2.0', id, result })
  }

  function replyServerError(worker, id, code, message) {
    sendJsonLine(worker, { jsonrpc: '2.0', id, error: { code, message } })
  }

  function recordToolFromPermission(acpSessionId, toolCall, allow, reason) {
    const turn = activeTurns.get(acpSessionId)
    if (!turn) return
    turn.hadToolCall = true
    const name = safeStr(toolCall && toolCall.name) || '(unknown)'
    const existing = turn.toolCalls.find(
      (item) => item && item.toolCallId && item.source === 'permission'
        && item.toolCallId === safeStr(toolCall && (toolCall.toolCallId || toolCall.id)),
    )
    const rec = {
      name,
      kind: safeStr(toolCall && toolCall.kind),
      title: safeStr(toolCall && toolCall.title),
      status: allow ? 'allowed' : 'rejected',
      toolCallId: safeStr(toolCall && (toolCall.toolCallId || toolCall.id)),
      source: 'permission',
      reason: safeStr(reason),
    }
    if (existing) Object.assign(existing, rec)
    else turn.toolCalls.push(rec)
  }

  function choosePermissionOption(options, allow) {
    const want = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']
    for (const kind of want) {
      const found = options.find(
        (opt) => safeStr(opt && opt.kind).toLowerCase() === kind,
      )
      if (found) return found
    }
    return null
  }

  function handlePermissionRequest(worker, msg) {
    const params = (msg && msg.params && typeof msg.params === 'object') ? msg.params : {}
    const acpSessionId = safeStr(params.sessionId)
    const toolCall = (params.toolCall && typeof params.toolCall === 'object')
      ? params.toolCall
      : {}
    const options = Array.isArray(params.options) ? params.options : []
    const turn = activeTurns.get(acpSessionId)
    if (!turn) {
      log(`[agy-acp] 拒绝脱管会话权限请求 session=${acpSessionId || '(空)'} tool=${safeStr(toolCall.name) || '(unknown)'}`)
      replyServerRequest(worker, msg.id, { outcome: { outcome: 'cancelled' } })
      return
    }
    let allow = false
    let reason = ''
    if (worker.kind === 'owner') {
      allow = true
      reason = 'owner 私聊自动放行'
    } else {
      const evaluated = evaluateAgyGroupPermission(params, {
        allowedServerName: 'wechat',
        mcpSchemaDir: join(specOf('group').geminiDir, 'antigravity-cli', 'mcp'),
      })
      allow = evaluated.allow
      reason = evaluated.reason
    }

    if (!allow) {
      log(`[agy-acp] 群聊权限拦截 tool=${safeStr(toolCall.name) || '(unknown)'} reason=${reason}`)
    }
    recordToolFromPermission(acpSessionId, toolCall, allow, reason)

    const chosen = choosePermissionOption(options, allow)
    if (!chosen) {
      replyServerRequest(worker, msg.id, { outcome: { outcome: 'cancelled' } })
      return
    }
    const optionId = chosen.optionId != null ? chosen.optionId : chosen.id
    replyServerRequest(worker, msg.id, {
      outcome: { outcome: 'selected', optionId },
    })
  }

  function handleWorkerMessage(worker, msg) {
    if (!msg || typeof msg !== 'object') return

    if (msg.method) {
      if (msg.id !== undefined && msg.id !== null) {
        if (msg.method === 'session/request_permission') {
          try {
            handlePermissionRequest(worker, msg)
          } catch (err) {
            log(`[agy-acp] 权限回调处理失败：${errorMessage(err)}`)
            replyServerRequest(worker, msg.id, { outcome: { outcome: 'cancelled' } })
          }
        } else {
          // 未知 Server → Client 请求必须回错，避免 agy 一直等待。
          replyServerError(worker, msg.id, -32601, 'Method not found')
        }
        return
      }
      if (msg.method === 'session/update') handleSessionUpdate(worker, msg.params)
      return
    }

    if (msg.id === undefined || msg.id === null) return
    const key = String(msg.id)
    const pending = worker.pending.get(key)
    if (!pending) return
    worker.pending.delete(key)
    try { clearTimeout(pending.timer) } catch {}
    if (msg.error) {
      pending.reject(acpError(
        'ACP_RPC_ERROR',
        safeStr(msg.error.message) || 'ACP 返回 JSON-RPC 错误',
        { rpcCode: msg.error.code },
      ))
    } else {
      pending.resolve(msg.result)
    }
  }

  function handleSessionUpdate(worker, params) {
    const p = (params && typeof params === 'object') ? params : {}
    const acpSessionId = safeStr(p.sessionId)
    const update = (p.update && typeof p.update === 'object') ? p.update : null
    if (!acpSessionId || !update) return
    const turn = activeTurns.get(acpSessionId)
    if (!turn) return

    const kind = safeStr(update.sessionUpdate)
    if (kind === 'agent_message_chunk') {
      const text = update.content && typeof update.content.text === 'string'
        ? update.content.text
        : (typeof update.text === 'string' ? update.text : '')
      if (text) turn.text += text
      return
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const tc = (update.toolCall && typeof update.toolCall === 'object') ? update.toolCall : null
      const toolCallId = safeStr(
        update.toolCallId || update.id || (tc && (tc.toolCallId || tc.id)),
      )
      const name = safeStr(update.name || (tc && tc.name) || turn.lastToolName)
      if (name) turn.lastToolName = name
      const status = safeStr(update.status || (tc && tc.status))
      const title = safeStr(update.title || (tc && tc.title))
      const toolKind = safeStr(update.kind || (tc && tc.kind))
      let rec = toolCallId
        ? turn.toolCalls.find((item) => item.toolCallId === toolCallId && item.source !== 'permission')
        : null
      if (!rec) {
        rec = {
          name,
          kind: toolKind,
          title,
          status,
          toolCallId,
          source: 'acp',
        }
        turn.toolCalls.push(rec)
      } else {
        if (name) rec.name = name
        if (toolKind) rec.kind = toolKind
        if (title) rec.title = title
        if (status) rec.status = status
      }
      turn.hadToolCall = true
      return
    }

    if (kind === 'usage_update') {
      const used = toNumber(update.used)
      const size = toNumber(update.size)
      const meta = (update._meta && typeof update._meta === 'object') ? update._meta : {}
      const anti = (meta.antigravity && typeof meta.antigravity === 'object') ? meta.antigravity : {}
      const turnUsage = anti.turnUsage != null ? anti.turnUsage : update.turnUsage
      turn.contextTokens = used
      turn.contextSize = size
      turn.turnUsage = turnUsage
      if (typeof onUsageUpdate === 'function') {
        try {
          const maybePromise = onUsageUpdate({
            acpSessionId,
            workerKind: worker.kind,
            chatKey: turn.chatKey,
            used,
            size,
            turnUsage,
          })
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {})
          }
        } catch {}
      }
    }
  }

  function request(worker, method, params, timeoutMs = reqTimeout) {
    return new Promise((resolveReq, rejectReq) => {
      if (!worker.alive || !worker.child || !worker.child.stdin || !worker.child.stdin.writable) {
        rejectReq(acpError('ACP_SEND_FAILED', 'ACP Worker 不可写或已退出'))
        return
      }
      const id = ++requestSeq
      const key = String(id)
      const waitMs = Math.max(1, toNumber(timeoutMs) || reqTimeout)
      const timer = setTimeout(() => {
        if (!worker.pending.has(key)) return
        worker.pending.delete(key)
        rejectReq(acpError('ACP_TIMEOUT', `ACP 请求超时：${method} (>${waitMs}ms)`))
      }, waitMs)
      if (timer && typeof timer.unref === 'function') timer.unref()
      worker.pending.set(key, { resolve: resolveReq, reject: rejectReq, timer, method })
      const ok = sendJsonLine(worker, { jsonrpc: '2.0', id, method, params })
      if (!ok) {
        worker.pending.delete(key)
        try { clearTimeout(timer) } catch {}
        rejectReq(acpError('ACP_SEND_FAILED', `ACP 请求写入失败：${method}`))
      }
    })
  }

  async function killChild(child) {
    if (!child) return
    if (child.exitCode !== null || child.signalCode !== null) return
    await new Promise((resolveKill) => {
      let finished = false
      let killTimer = null
      const finish = () => {
        if (finished) return
        finished = true
        if (killTimer) {
          try { clearTimeout(killTimer) } catch {}
        }
        try { child.removeListener('close', finish) } catch {}
        resolveKill()
      }
      killTimer = setTimeout(finish, 2000)
      if (killTimer && typeof killTimer.unref === 'function') killTimer.unref()
      try { child.once('close', finish) } catch {}

      if (IS_WIN && child.pid) {
        try {
          const killer = nodeSpawn(
            'taskkill',
            ['/PID', String(child.pid), '/T', '/F'],
            { stdio: 'ignore', windowsHide: true },
          )
          killer.once('error', () => {
            try { child.kill() } catch {}
          })
          killer.once('close', (code) => {
            if (code !== 0) {
              try { child.kill() } catch {}
            }
          })
        } catch {
          try { child.kill() } catch {}
        }
      } else {
        try { child.kill('SIGTERM') } catch {}
        const hardTimer = setTimeout(() => {
          try { child.kill('SIGKILL') } catch {}
        }, 800)
        if (hardTimer && typeof hardTimer.unref === 'function') hardTimer.unref()
        const clearHard = () => {
          try { clearTimeout(hardTimer) } catch {}
        }
        try { child.once('close', clearHard) } catch {}
      }
    })
  }

  async function stopWorker(worker) {
    if (!worker) return
    worker.stopping = true
    worker.alive = false
    rejectPending(worker, acpError('ACP_STOPPED', 'ACP Worker 已停止'))
    if (worker.child) {
      if (!worker.killPromise) worker.killPromise = killChild(worker.child)
      try { await worker.killPromise } catch {}
    }
  }

  function markWorkerExited(worker, code, signal) {
    worker.alive = false
    const err = acpError(
      'ACP_PROCESS_EXIT',
      `agy ACP 进程已退出（code=${code}, signal=${signal || 'none'}）`,
    )
    rejectPending(worker, err)
    invalidateSessionsForWorker(worker.kind, worker.generation)
    if (!worker.stopping && !disposed) {
      worker.lastError = err.message
      log(`[agy-acp] ${worker.kind} Worker 退出：${err.message}`)
    }
  }

  async function startWorker(kind) {
    if (disposed) throw acpError('ACP_DISPOSED', 'ACP 池已关闭')
    const previous = workers[kind]
    if (previous) await stopWorker(previous)

    const spec = specOf(kind)
    mkdirSync(spec.cwd, { recursive: true })
    ensureSettingsJson(spec.geminiDir)

    const binPath = await resolveBinPath(kind)
    const spawnInfo = buildSpawnCommand(kind, binPath)
    const spawner = typeof spawnImpl === 'function' ? spawnImpl : nodeSpawn
    let child
    try {
      child = spawner(spawnInfo.command, spawnInfo.args, spawnInfo.options)
    } catch (err) {
      throw acpError('ACP_SPAWN_FAILED', `agy 启动失败：${errorMessage(err)}`)
    }
    if (!child || typeof child.on !== 'function' || !child.stdin || !child.stdout) {
      throw acpError('ACP_SPAWN_FAILED', 'agy 子进程未提供 stdin/stdout 管道')
    }

    const worker = {
      kind,
      child,
      alive: true,
      initialized: false,
      stopping: false,
      pending: new Map(),
      buf: '',
      stderrTail: '',
      lastError: '',
      lastToolName: '',
      generation: previous ? previous.generation + 1 : 1,
      restarts: previous ? previous.restarts + 1 : 0,
      startedAt: Date.now(),
      viaHelper: spawnInfo.viaHelper,
      killPromise: null,
    }
    workers[kind] = worker

    child.stdout.setEncoding?.('utf8')
    child.stdout.on('data', (chunk) => feedWorker(worker, chunk))
    child.stderr.setEncoding?.('utf8')
    child.stderr.on('data', (chunk) => {
      worker.stderrTail = (worker.stderrTail + String(chunk)).slice(-8192)
    })
    child.stdout.on('error', () => {})
    child.stderr.on('error', () => {})
    if (child.stdin) {
      child.stdin.on('error', (err) => {
        worker.lastError = `ACP stdin 错误：${errorMessage(err)}`
      })
    }
    child.on('error', (err) => {
      worker.lastError = errorMessage(err)
      worker.alive = false
      rejectPending(worker, acpError('ACP_SPAWN_FAILED', `agy 子进程错误：${worker.lastError}`))
      invalidateSessionsForWorker(worker.kind, worker.generation)
    })
    child.on('exit', (code, signal) => markWorkerExited(worker, code, signal))

    if (disposed) {
      await stopWorker(worker)
      throw acpError('ACP_DISPOSED', 'ACP 池已关闭')
    }

    try {
      await request(worker, 'initialize', INITIALIZE_PARAMS, reqTimeout)
      worker.initialized = true
    } catch (err) {
      worker.lastError = errorMessage(err)
      await stopWorker(worker)
      throw err
    }
    if (disposed) {
      await stopWorker(worker)
      throw acpError('ACP_DISPOSED', 'ACP 池已关闭')
    }
    return worker
  }

  async function ensureWorker(kind) {
    const worker = workers[kind]
    if (worker && worker.alive && worker.initialized) return worker
    if (starting.has(kind)) return starting.get(kind)
    const promise = startWorker(kind).finally(() => {
      if (starting.get(kind) === promise) starting.delete(kind)
    })
    starting.set(kind, promise)
    return promise
  }

  async function restartWorker(kind) {
    const k = kind === 'owner' ? 'owner' : 'group'
    const inflight = starting.get(k)
    if (inflight) {
      // 等待并发启动落定后再停掉它产出的 Worker，避免 restart 与 starting 相互覆盖。
      try { await inflight } catch {}
    }
    const worker = workers[k]
    if (worker) {
      await stopWorker(worker)
      invalidateSessionsForWorker(k, worker.generation)
    } else {
      invalidateSessionsForWorker(k, 0)
    }
    if (starting.get(k) === inflight) starting.delete(k)
  }

  function detachSession(session) {
    if (!session) return
    if (sessions.get(session.chatKey) === session) sessions.delete(session.chatKey)
    if (acpIndex.get(session.acpSessionId) === session.chatKey) {
      acpIndex.delete(session.acpSessionId)
    }
  }

  async function closeAcpSession(session, timeoutMs = 1200) {
    try {
      const worker = workers[session.workerKind]
      if (!worker || !worker.alive || worker.generation !== session.generation) return false
      await request(worker, 'session/close', { sessionId: session.acpSessionId }, timeoutMs)
      return true
    } catch {
      return false
    }
  }

  function safelyDisposeSession(session) {
    if (!session) return
    detachSession(session)
    try {
      const p = closeAcpSession(session, 800)
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch {}
  }

  function pruneExpiredSessions(now = Date.now()) {
    let removed = 0
    for (const session of [...sessions.values()]) {
      if (!session) continue
      if (activeTurns.has(session.acpSessionId)) continue
      const last = toNumber(session.lastUsedAt) || toNumber(session.createdAt) || now
      if (now - last <= sessionIdleTtl) continue
      safelyDisposeSession(session)
      removed += 1
    }
    return removed
  }

  function evictSessionsForCapacity(reserve = 1) {
    let guard = 0
    while (sessions.size + reserve > sessionCap && guard < 10000) {
      guard += 1
      const all = [...sessions.values()].filter(Boolean)
      if (!all.length) break
      const idle = all
        .filter((s) => !activeTurns.has(s.acpSessionId))
        .sort((a, b) => (toNumber(a.lastUsedAt) || 0) - (toNumber(b.lastUsedAt) || 0))
      const victim = idle[0] || all.sort(
        (a, b) => (toNumber(a.lastUsedAt) || 0) - (toNumber(b.lastUsedAt) || 0),
      )[0]
      if (!victim) break
      safelyDisposeSession(victim)
    }
  }

  async function createSession({
    worker,
    spec,
    chatKey,
    cwd,
    additionalDirectories,
    modelId,
    systemPrompt,
    systemPromptHash,
  }) {
    const mcpUrl = await mcpUrlFor(worker.kind)
    const params = {
      cwd,
      mcpServers: [{
        type: 'http',
        name: 'wechat',
        url: mcpUrl,
        headers: [{ name: 'Authorization', value: `Bearer ${mcpToken}` }],
      }],
      _meta: {
        antigravity: {
          systemPrompt: { append: String(systemPrompt == null ? '' : systemPrompt) },
        },
      },
    }
    if (additionalDirectories.length) {
      params.additionalDirectories = additionalDirectories.slice()
    }

    const result = await request(worker, 'session/new', params, reqTimeout)
    const acpSessionId = safeStr(result && result.sessionId)
    if (!acpSessionId) throw acpError('ACP_PROTOCOL', 'session/new 未返回 sessionId')

    const currentModelId = safeStr(
      result && result.models && result.models.currentModelId,
    )
    let finalModelId = safeStr(modelId) || currentModelId || DEFAULT_MODEL_ID
    if (modelId && currentModelId !== modelId) {
      try {
        await request(worker, 'session/set_model', { sessionId: acpSessionId, modelId }, reqTimeout)
      } catch (err) {
        void request(worker, 'session/close', { sessionId: acpSessionId }, 800).catch(() => {})
        throw err
      }
      finalModelId = modelId
    }

    const now = Date.now()
    pruneExpiredSessions(now)
    evictSessionsForCapacity(1)
    const session = {
      chatKey,
      workerKind: worker.kind,
      acpSessionId,
      cwd,
      additionalDirectoriesDigest: sha256(JSON.stringify([...additionalDirectories].sort())),
      modelId: finalModelId,
      systemPromptHash,
      generation: worker.generation,
      turns: 0,
      contextTokens: 0,
      size: 0,
      totalUsage: emptyUsage(),
      createdAt: now,
      lastUsedAt: now,
    }
    sessions.set(chatKey, session)
    acpIndex.set(acpSessionId, chatKey)
    return session
  }

  function fallbackResult(reason, { isQuota = false, hadToolCall = false, acpSessionId = '' } = {}) {
    return {
      ok: false,
      fallbackToDsh: true,
      isQuotaError: Boolean(isQuota),
      reason: reason || 'agy ACP 调用失败',
      hadToolCall: Boolean(hadToolCall),
      acpSessionId: safeStr(acpSessionId),
    }
  }

  async function runTurnInner(opts) {
    const startedAt = Date.now()
    const chatKey = safeStr(opts.chatKey)
    const workerKind = opts.workerKind === 'owner' ? 'owner' : 'group'
    const spec = specOf(workerKind)
    const text = String(opts.text == null ? '' : opts.text)
    const systemPrompt = String(opts.systemPromptAppend == null ? '' : opts.systemPromptAppend)
    const systemPromptHash = sha256(systemPrompt)
    const modelId = safeStr(opts.modelId) || DEFAULT_MODEL_ID
    const effectiveCwd = resolve(safeStr(opts.cwd) || spec.cwd)
    const additionalDirectories = [...new Set(
      (Array.isArray(opts.additionalDirectories) ? opts.additionalDirectories : [])
        .map((dir) => safeStr(dir))
        .filter(Boolean)
        .map((dir) => resolve(dir)),
    )]
    const additionalDirectoriesDigest = sha256(JSON.stringify([...additionalDirectories].sort()))
    const timeoutMs = toNumber(opts.timeoutMs) > 0 ? toNumber(opts.timeoutMs) : turnTimeout

    let acpSessionId = ''
    let turn = null
    try {
      if (disposed) return fallbackResult('ACP 池已关闭')
      pruneExpiredSessions()

      const worker = await ensureWorker(workerKind)
      let session = sessions.get(chatKey)
      const reusable = Boolean(
        session
        && session.workerKind === workerKind
        && session.cwd === effectiveCwd
        && session.additionalDirectoriesDigest === additionalDirectoriesDigest
        && session.systemPromptHash === systemPromptHash
        && session.generation === worker.generation
        && worker.alive,
      )
      let created = false

      if (!reusable) {
        if (session) {
          detachSession(session)
          void closeAcpSession(session, 800)
        }
        session = await createSession({
          worker,
          spec,
          chatKey,
          cwd: effectiveCwd,
          additionalDirectories,
          modelId,
          systemPrompt,
          systemPromptHash,
        })
        created = true
      } else if (session.modelId !== modelId) {
        await request(worker, 'session/set_model', {
          sessionId: session.acpSessionId,
          modelId,
        }, reqTimeout)
        session.modelId = modelId
      }

      acpSessionId = session.acpSessionId
      session.lastUsedAt = Date.now()

      if (typeof opts.onSessionReady === 'function') {
        try {
          await opts.onSessionReady({
            acpSessionId,
            workerKind,
            chatKey,
            created,
          })
        } catch (err) {
          log(`[agy-acp] onSessionReady 回调失败：${errorMessage(err)}`)
        }
      }

      turn = {
        chatKey,
        acpSessionId,
        workerKind,
        text: '',
        toolCalls: [],
        contextTokens: 0,
        contextSize: 0,
        turnUsage: null,
        hadToolCall: false,
        crashed: false,
      }
      activeTurns.set(acpSessionId, turn)

      let response
      try {
        response = await request(worker, 'session/prompt', {
          sessionId: acpSessionId,
          prompt: [{ type: 'text', text }],
        }, timeoutMs)
      } finally {
        if (activeTurns.get(acpSessionId) === turn) activeTurns.delete(acpSessionId)
      }

      const usage = normalizeUsage(response && response.usage)
      session.turns += 1
      session.contextTokens = toNumber(turn.contextTokens)
      session.size = toNumber(turn.contextSize)
      session.totalUsage.inputTokens += usage.inputTokens
      session.totalUsage.outputTokens += usage.outputTokens
      session.totalUsage.cachedReadTokens += usage.cachedReadTokens
      session.totalUsage.cachedWriteTokens += usage.cachedWriteTokens
      session.totalUsage.thoughtTokens += usage.thoughtTokens
      session.totalUsage.totalTokens += usage.totalTokens
      session.lastUsedAt = Date.now()
      stats.totalTurns += 1
      stats.totalTokens += usage.totalTokens
      workerTurns[workerKind] += 1
      consecutiveTimeouts[workerKind] = 0

      return {
        ok: true,
        text: turn.text,
        stopReason: safeStr(response && response.stopReason) || 'end_turn',
        acpSessionId,
        modelId: session.modelId,
        workerKind,
        turns: session.turns,
        contextTokens: session.contextTokens,
        usage,
        toolCalls: turn.toolCalls,
        durationMs: Date.now() - startedAt,
      }
    } catch (err) {
      const reason = errorMessage(err)
      const isQuota = isQuotaError(reason)
      const hadToolCall = Boolean(turn && turn.hadToolCall)
      const code = safeStr(err && err.code)
      const worker = workers[workerKind]
      const isTimeout = code === 'ACP_TIMEOUT'
      let cancelSent = false
      if (isTimeout && acpSessionId) {
        cancelSent = sendSessionCancel(worker, acpSessionId)
      }
      let closeFailed = false
      const activeSession = sessions.get(chatKey)
      if (activeSession && (!acpSessionId || activeSession.acpSessionId === acpSessionId)) {
        acpSessionId = activeSession.acpSessionId
        detachSession(activeSession)
        try {
          closeFailed = !(await closeAcpSession(activeSession, 800))
        } catch {
          closeFailed = true
        }
      }

      if (isTimeout) consecutiveTimeouts[workerKind] += 1
      else consecutiveTimeouts[workerKind] = 0
      const ownerTimeout = isTimeout && workerKind === 'owner'
      const orphanRisk = isTimeout && Boolean(acpSessionId) && (
        !cancelSent || activeTurns.has(acpSessionId)
      )
      const fatalRestart = [
        'ACP_SEND_FAILED',
        'ACP_PROCESS_EXIT',
        'ACP_PROTOCOL',
        'ACP_SPAWN_FAILED',
        'ACP_STDIO_CLOSED',
      ].includes(code)
      const shouldRestart = fatalRestart
        || !worker
        || !worker.alive
        || closeFailed
        || ownerTimeout
        || orphanRisk
        || (isTimeout && consecutiveTimeouts[workerKind] >= 2)
      if (shouldRestart) {
        try { await restartWorker(workerKind) } catch {}
        if (isTimeout) consecutiveTimeouts[workerKind] = 0
      }
      log(`[agy-acp] ${workerKind} 轮次失败：${reason}`)
      return fallbackResult(reason, { isQuota, hadToolCall, acpSessionId })
    }
  }

  /**
   * 跑一轮对话。同一 chatKey 串行，避免同会话并发 session/prompt。
   * 任何失败都返回结构化 fallback，绝不抛出未捕获异常。
   */
  async function runTurn(opts = {}) {
    const chatKey = safeStr(opts.chatKey)
    if (!chatKey) return fallbackResult('缺少 chatKey')
    const previous = chatLocks.get(chatKey) || Promise.resolve()
    let release = null
    const hold = new Promise((resolveHold) => { release = resolveHold })
    const tail = previous.catch(() => {}).then(() => hold)
    chatLocks.set(chatKey, tail)
    try {
      await previous.catch(() => {})
      return await runTurnInner(opts)
    } catch (err) {
      // runTurnInner 理论上不会抛；这里做最后兜底。
      return fallbackResult(errorMessage(err))
    } finally {
      if (typeof release === 'function') release()
      if (chatLocks.get(chatKey) === tail) chatLocks.delete(chatKey)
    }
  }

  /** 根据 acpSessionId 反查轮次上下文，供工具调用映射。 */
  function resolveSessionMeta(acpSessionId) {
    const sid = safeStr(acpSessionId)
    const chatKey = acpIndex.get(sid)
    const session = chatKey ? sessions.get(chatKey) : null
    if (!session || session.acpSessionId !== sid) return null
    return {
      chatKey: session.chatKey,
      workerKind: session.workerKind,
      cwd: session.cwd,
      modelId: session.modelId,
      turns: session.turns,
      contextTokens: session.contextTokens,
    }
  }

  async function rotateSession(chatKey) {
    const key = safeStr(chatKey)
    if (!key) return false
    const previous = chatLocks.get(key) || Promise.resolve()
    let release = null
    const hold = new Promise((resolveHold) => { release = resolveHold })
    const tail = previous.catch(() => {}).then(() => hold)
    chatLocks.set(key, tail)
    try {
      await previous.catch(() => {})
      const session = sessions.get(key)
      if (!session) return false
      detachSession(session)
      await closeAcpSession(session)
      return true
    } finally {
      if (typeof release === 'function') release()
      if (chatLocks.get(key) === tail) chatLocks.delete(key)
    }
  }

  /** 与 rotateSession 同义：关闭并从会话表移除。 */
  async function closeSession(chatKey) {
    return rotateSession(chatKey)
  }

  function workerStatus(kind) {
    const worker = workers[kind]
    let sessionCount = 0
    for (const session of sessions.values()) {
      if (session.workerKind === kind) sessionCount += 1
    }
    if (!worker) {
      return {
        kind,
        state: disposed ? 'stopped' : 'idle',
        alive: false,
        initialized: false,
        pid: 0,
        startedAt: 0,
        restarts: 0,
        turns: workerTurns[kind],
        sessionCount,
        lastError: '',
        viaHelper: false,
      }
    }
    return {
      kind,
      state: worker.alive ? (worker.initialized ? 'ready' : 'starting') : 'stopped',
      alive: Boolean(worker.alive),
      initialized: Boolean(worker.initialized),
      pid: toNumber(worker.child && worker.child.pid),
      startedAt: worker.startedAt,
      restarts: worker.restarts,
      turns: workerTurns[kind],
      sessionCount,
      lastError: safeStr(worker.lastError),
      viaHelper: Boolean(worker.viaHelper),
    }
  }

  /** 轻量状态快照，供 /state 4s 轮询，绝不阻塞。 */
  function getStatus() {
    try { pruneExpiredSessions() } catch {}
    return {
      workers: {
        group: workerStatus('group'),
        owner: workerStatus('owner'),
      },
      sessions: [...sessions.values()].map((session) => ({
        chatKey: session.chatKey,
        acpSessionId: session.acpSessionId,
        workerKind: session.workerKind,
        cwd: session.cwd,
        modelId: session.modelId,
        turns: session.turns,
        contextTokens: session.contextTokens,
        lastUsedAt: session.lastUsedAt,
      })),
      totalTurns: stats.totalTurns,
      totalTokens: stats.totalTokens,
    }
  }

  /** 优雅关闭会话并彻底清理子进程；可重复调用。 */
  async function dispose() {
    if (disposed) return
    disposed = true
    if (sessionSweepTimer) {
      try { clearInterval(sessionSweepTimer) } catch {}
      sessionSweepTimer = null
    }

    const inFlightStarts = [...starting.values()]
    const activeSessions = [...sessions.values()]
    for (const session of activeSessions) detachSession(session)
    await Promise.allSettled(activeSessions.map((session) => closeAcpSession(session, 800)))

    // 先停现有 Worker（会 reject 正在等待 initialize 的请求），再等启动中的
    // Promise 落定，避免 dispose 被 30s initialize 超时拖住。
    await Promise.allSettled(['group', 'owner'].map((kind) => stopWorker(workers[kind])))
    if (inFlightStarts.length) {
      try { await Promise.allSettled(inFlightStarts) } catch {}
    }
    // 启动竞态兜底：dispose 开始后才 spawn 成功的 Worker 会在 startWorker 里
    // 自行 stop；这里再收一遍，确保没有漏网子进程。
    await Promise.allSettled(['group', 'owner'].map((kind) => stopWorker(workers[kind])))
    activeTurns.clear()
    starting.clear()
  }

  const sweepInterval = Math.max(20, Math.min(60_000, Math.floor(sessionIdleTtl / 2) || 30_000))
  sessionSweepTimer = setInterval(() => {
    try { pruneExpiredSessions() } catch {}
  }, sweepInterval)
  if (sessionSweepTimer && typeof sessionSweepTimer.unref === 'function') {
    sessionSweepTimer.unref()
  }

  return {
    runTurn,
    resolveSessionMeta,
    rotateSession,
    closeSession,
    getStatus,
    dispose,
  }
}
