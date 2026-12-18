// lib/assets/console/api.js — 微信桥 Web 控制台 HTTP 基础设施
// 零依赖：AbortController 超时（GET 10s / POST 12s，可覆盖）、文本安全 JSON 解析、
// HTTP 状态与错误文案保留、401/403 登录回调、连续 2 次网络失败断连回调。

export const API_BASE = '/dsh-wechat-bridge'

let unauthorizedHandler = null
let connectionHandler = null
let networkFailures = 0
let connectionDown = false

function notifyUnauthorized(info) {
  if (typeof unauthorizedHandler !== 'function') return
  try { unauthorizedHandler(info || {}) } catch (error) {}
}

function notifyConnection(info) {
  if (typeof connectionHandler !== 'function') return
  try { connectionHandler(info || {}) } catch (error) {}
}

function recordResponse() {
  networkFailures = 0
  if (connectionDown) {
    connectionDown = false
    notifyConnection({ connected: true, failures: 0 })
  }
}

function recordNetworkFailure(message) {
  networkFailures += 1
  if (networkFailures >= 2) {
    connectionDown = true
    notifyConnection({ connected: false, failures: networkFailures, message: message || '请求超时或宿主无响应' })
  }
}

function resolveTimeout(opts, fallback) {
  if (typeof opts === 'number' && Number.isFinite(opts) && opts > 0) return opts
  if (opts && typeof opts === 'object') {
    const raw = opts.timeoutMs != null ? opts.timeoutMs : opts.timeout
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) return n
  }
  return fallback
}

function shouldSkipUnauthorized(opts) {
  return Boolean(opts && typeof opts === 'object' && (opts.skipUnauthorized || opts.skipAuthHandler))
}

function extractErrorDetail(text) {
  const raw = String(text == null ? '' : text).trim()
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      const candidate = parsed.说 != null ? parsed.说 : (parsed.error != null ? parsed.error : parsed.message)
      return candidate != null ? String(candidate).trim() : ''
    }
    return String(parsed == null ? '' : parsed).trim()
  } catch (error) {
    return raw.length > 300 ? raw.slice(0, 300) : raw
  }
}

function buildHttpError(status, detail) {
  const head = detail || '请求失败'
  return { ok: false, status, 说: `${head}（HTTP ${status}）` }
}

async function parseResponseText(res) {
  let text = ''
  try {
    text = await res.text()
  } catch (error) {
    return { ok: false, status: res.status, 说: `读取响应失败（HTTP ${res.status}）` }
  }
  if (!text) return { ok: false, status: res.status, 说: `响应为空（HTTP ${res.status}）` }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, status: res.status, 说: `响应解析失败（HTTP ${res.status}）` }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (parsed.status == null) return { ...parsed, status: res.status }
    return parsed
  }
  return parsed
}

async function request(method, path, body, opts, fallbackTimeout) {
  const timeoutMs = resolveTimeout(opts, fallbackTimeout)
  const controller = new AbortController()
  const timer = setTimeout(() => {
    try { controller.abort() } catch (error) {}
  }, timeoutMs)
  const url = `${API_BASE}${path}`
  const init = { method, signal: controller.signal }
  if (method === 'GET') {
    init.cache = 'no-store'
  } else {
    init.headers = { 'content-type': 'application/json' }
    init.body = JSON.stringify(body === undefined ? {} : body)
  }
  let res
  try {
    res = await fetch(url, init)
  } catch (error) {
    clearTimeout(timer)
    recordNetworkFailure(error && error.name === 'AbortError' ? '请求超时' : '请求超时或宿主无响应')
    return { ok: false, status: 0, 说: '请求超时或宿主无响应' }
  }
  // 已拿到 HTTP 响应即说明宿主可达，复位连续网络失败计数。
  recordResponse()
  try {
    if (!res.ok) {
      let detail = ''
      try {
        const text = await res.text()
        detail = extractErrorDetail(text)
      } catch (error) {}
      const result = buildHttpError(res.status, detail)
      if ((res.status === 401 || res.status === 403) && !shouldSkipUnauthorized(opts)) {
        notifyUnauthorized({ status: res.status, 说: result.说, path })
      }
      return result
    }
    return await parseResponseText(res)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * GET 请求：默认 10 秒超时，opts 可传 number 或 { timeoutMs, skipUnauthorized }。
 * @param {string} path 以 / 开头的相对路径（不含 API_BASE）
 * @param {number|object} [opts]
 */
export function apiGet(path, opts) {
  return request('GET', path, undefined, opts, 10000)
}

/**
 * POST 请求：默认 12 秒超时，opts 可传 number 或 { timeoutMs, skipUnauthorized }。
 * @param {string} path 以 / 开头的相对路径（不含 API_BASE）
 * @param {object} [body]
 * @param {number|object} [opts]
 */
export function apiPost(path, body, opts) {
  return request('POST', path, body, opts, 12000)
}

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = typeof fn === 'function' ? fn : null
}

export function setConnectionHandler(fn) {
  connectionHandler = typeof fn === 'function' ? fn : null
}

export function getConnectionFailures() {
  return networkFailures
}

export default {
  API_BASE,
  apiGet,
  apiPost,
  setUnauthorizedHandler,
  setConnectionHandler,
  getConnectionFailures,
}
