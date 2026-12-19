// DSH「通到微信」· B 站内置看片核心引擎（零外部依赖，仅 Node 标准库）
//
// 职责：
//   1. WBI 签名（nav 公开密钥 12h 内存缓存 + mixinKey + MD5）
//   2. 风控持久暂停锁（~/.dsh/wechat-bili/pause.json，原子写；损坏时保守按已暂停处理）
//   3. 观影结果持久缓存（cache/<bvid>_p<page>_<detail>.json，TTL 24h，最多 100 条）
//   4. 输入解析（BV / av / 完整视频链接 / b23.tv、bili2233.cn 短链逐跳校验）
//   5. 元数据、字幕（A1：player/wbi/v2）、高能波峰（pbp）、热评、低清播放流（durl → DASH）
//   6. 媒体流式下载（白名单逐跳校验 + HTTP 风控暂停锁 + 40MiB 硬上限 + 残文件清理）
//   7. 抽帧规划（时长分档 + 最大帧数夹取，供 bridge/wx_bili_frames.py 使用）
//
// 约定：所有网络函数支持注入 fetcher（默认 globalThis.fetch）；绝不打印或返回 Cookie /
// SESSDATA / refresh_token 原文；测试不得访问真实 B 站网络或真实 ~/.dsh。

import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const API_BASE = 'https://api.bilibili.com'
const MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024
const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const DEFAULT_CACHE_MAX_ENTRIES = 100
const DEFAULT_RECENT_TTL_MS = 15 * 60 * 1000
const DEFAULT_RECENT_MAX = 3
const DEFAULT_WBI_TTL_MS = 12 * 60 * 60 * 1000
const RISK_HTTP_STATUS = [401, 403, 412, 429]
const RISK_API_CODES = [-101, -111, -352, -412, -509, -403]
const RISK_TEXT_RE = /v_voucher|captcha|验证码|风控|账号异常|账号存在风险|账号存在安全风险|异常访问/i
const BV_RE = /^BV[0-9A-Za-z]{10}$/
const MAIN_HOST_SUFFIXES = ['bilibili.com', 'bilivideo.com', 'bilivideo.cn', 'hdslb.com', 'akamaized.net']
const SHORT_HOST_SUFFIXES = ['b23.tv', 'bili2233.cn']
const RECENT_MEDIA_EXTS = new Set(['.mp4', '.flv', '.m4s', '.mkv', '.webm', '.mov', '.ts', '.m4v', '.f4v', '.avi', '.wmv', '.mpeg', '.mpg'])

// ======================================================================
// 0. 基础工具
// ======================================================================

function nowMs(opts = {}) {
  const raw = typeof opts.now === 'function' ? opts.now() : opts.now
  const n = Number(raw)
  return Number.isFinite(n) ? n : Date.now()
}

function pickFetcher(opts = {}) {
  return typeof opts.fetcher === 'function' ? opts.fetcher : globalThis.fetch
}

function timeoutSignal(ms) {
  const n = Number(ms)
  const value = Number.isFinite(n) && n > 0 ? n : 15000
  try {
    return AbortSignal.timeout(value)
  } catch {
    return undefined
  }
}

function isTimeoutError(error) {
  const name = String((error && error.name) || '')
  const msg = String((error && error.message) || error || '')
  return name === 'TimeoutError' || name === 'AbortError' || /timed?\s*out|aborted|abort/i.test(msg)
}

function safeErrorMessage(error, max = 120) {
  return String((error && error.message) || error || 'error').replace(/\s+/g, ' ').slice(0, max)
}

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const text = JSON.stringify(data, null, 2)
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, text, 'utf8')
  try {
    renameSync(tmp, filePath)
  } catch {
    try {
      writeFileSync(filePath, text, 'utf8')
    } finally {
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      } catch {}
    }
  }
}

function safeUnlink(filePath) {
  try {
    if (filePath && existsSync(filePath)) unlinkSync(filePath)
  } catch {}
}

function getHeader(res, name) {
  const headers = res && res.headers
  if (!headers) return null
  try {
    if (typeof headers.get === 'function') {
      const value = headers.get(name)
      return value == null ? null : String(value)
    }
    const lower = name.toLowerCase()
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) return headers[key] == null ? null : String(headers[key])
    }
  } catch {}
  return null
}

async function cancelBody(body) {
  if (!body) return
  try {
    if (typeof body.cancel === 'function') await body.cancel()
  } catch {}
}

function toBufferChunk(chunk) {
  if (typeof chunk === 'string') return Buffer.from(chunk)
  if (Buffer.isBuffer(chunk)) return chunk
  if (ArrayBuffer.isView(chunk)) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  if (chunk instanceof ArrayBuffer) return Buffer.from(chunk)
  return Buffer.from(chunk)
}

async function readBodyText(res, maxBytes = 4 * 1024 * 1024) {
  if (!res) return ''
  if (typeof res.text === 'function') {
    const text = await res.text()
    return String(text == null ? '' : text).slice(0, maxBytes)
  }
  if (typeof res.json === 'function') {
    const json = await res.json()
    try {
      return JSON.stringify(json).slice(0, maxBytes)
    } catch {
      return ''
    }
  }
  if (typeof res.arrayBuffer === 'function') {
    const buf = Buffer.from(await res.arrayBuffer())
    return buf.toString('utf8').slice(0, maxBytes)
  }
  return ''
}

// ======================================================================
// 1. 路径约定
// ======================================================================

/** 解析 DSH / wechat-bili / 旧插件凭据路径；只读函数不得据此创建目录。 */
export function resolveBiliPaths(opts = {}) {
  const dshHome = String(opts.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')).trim()
  const stateDir = String(opts.biliStateDir || join(dshHome, 'wechat-bili')).trim()
  const biliHome = String(opts.biliHome || process.env.BILI_HUMANISM_HOME || join(dshHome, 'bili-humanism')).trim()
  const credFile = String(
    opts.credFile || process.env.BILI_HUMANISM_CREDENTIAL_FILE || join(biliHome, 'credential.json'),
  ).trim()
  return {
    dshHome,
    stateDir,
    cacheDir: join(stateDir, 'cache'),
    tmpDir: join(stateDir, 'tmp'),
    pauseFile: join(stateDir, 'pause.json'),
    zoomFile: join(stateDir, 'zoom_limits.json'),
    credFile,
    biliHome,
  }
}

function cacheDirOf(opts = {}) {
  if (typeof opts.cacheDir === 'string' && opts.cacheDir.trim()) return opts.cacheDir.trim()
  return resolveBiliPaths(opts).cacheDir
}

// ======================================================================
// 2. URL 白名单（https / 无 userinfo / 默认端口 / 防 IP 与私网 / 域名后缀）
// ======================================================================

function hostMatches(hostname, suffix) {
  return hostname === suffix || hostname.endsWith(`.${suffix}`)
}

function isIpLiteralHost(hostname) {
  if (!hostname) return true
  if (hostname.includes(':') || hostname.startsWith('[') || hostname.endsWith(']')) return true
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true
  if (/^(0x[0-9a-f]+|\d+)$/i.test(hostname)) return true
  return false
}

/** 仅允许 https、无 userinfo、默认 443 端口、非 IP/私网字面量的 B 站及其 CDN 域名。 */
export function isAllowedBiliUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== 'string') return false
  const raw = rawUrl.trim()
  if (!raw) return false
  let u
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  if (u.port && u.port !== '443') return false
  const host = u.hostname.toLowerCase()
  if (!host || isIpLiteralHost(host)) return false
  if (MAIN_HOST_SUFFIXES.some((suffix) => hostMatches(host, suffix))) return true
  if (opts.allowShort && SHORT_HOST_SUFFIXES.some((suffix) => hostMatches(host, suffix))) return true
  return false
}

// ======================================================================
// 3. WBI 签名
// ======================================================================

const WBI_MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
]

function wbiStem(raw) {
  try {
    const u = new URL(String(raw))
    if (u.protocol !== 'https:' || u.username || u.password) return null
    const value = u.pathname.split('/').at(-1).split('.')[0]
    return /^[a-f0-9]{32}$/.test(value) ? value : null
  } catch {
    return null
  }
}

/** 由 nav.wbi_img.img_url / sub_url 派生 32 位 mixinKey；非法输入返回 null。 */
export function extractWbiKey(imgUrl, subUrl) {
  const a = wbiStem(imgUrl)
  const b = wbiStem(subUrl)
  if (!a || !b) return null
  const raw = a + b
  return WBI_MIXIN_TAB.map((i) => raw[i]).join('').slice(0, 32)
}

/** 给参数追加 wts、过滤 [!'()*]、按 key 排序、URLSearchParams 编码后 md5(query + mixinKey) 得 w_rid。 */
export function signWbiParams(params, imgUrl, subUrl, timestampSec) {
  const mix = extractWbiKey(imgUrl, subUrl)
  if (!mix) throw new Error('WBI_UNAVAILABLE')
  const tsNumber = Number(timestampSec)
  const ts = timestampSec !== undefined && timestampSec !== null && Number.isFinite(tsNumber)
    ? Math.floor(tsNumber)
    : Math.floor(Date.now() / 1000)
  const merged = { ...(params && typeof params === 'object' ? params : {}), wts: ts }
  const entries = Object.entries(merged)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => [k, String(v).replace(/[!'()*]/g, '')])
  const p = Object.fromEntries(entries)
  const query = new URLSearchParams(p).toString()
  return {
    ...p,
    w_rid: createHash('md5').update(query + mix).digest('hex'),
  }
}

// ======================================================================
// 4. 暂停锁（persistent pause.json）
// ======================================================================

function pauseText(reason) {
  const r = String(reason || 'RISK_CONTROL')
  return `B 站看片已暂停（${r}）：请到控制台「能力与集成 → B 站集成」解除暂停锁或重新扫码`
}

/** 读取暂停锁；缺文件=未暂停；文件损坏/不可读时保守按已暂停处理（防绕过）。 */
export function getBiliPauseState(opts = {}) {
  const { pauseFile } = resolveBiliPaths(opts)
  const base = { paused: false, reason: '', code: null, status: null, at: '', ts: 0, path: pauseFile }
  if (!existsSync(pauseFile)) return base
  try {
    const raw = readFileSync(pauseFile, 'utf8')
    let j
    try {
      j = JSON.parse(raw)
    } catch {
      return { ...base, paused: true, reason: 'PAUSE_STATE_CORRUPT' }
    }
    if (!j || typeof j !== 'object' || Array.isArray(j) || j.paused !== true) {
      return { ...base, paused: true, reason: 'PAUSE_STATE_CORRUPT' }
    }
    return {
      paused: true,
      reason: String(j.reason || 'RISK_CONTROL'),
      code: j.code == null ? null : j.code,
      status: j.status == null ? null : j.status,
      at: String(j.at || ''),
      ts: Number.isFinite(Number(j.ts)) ? Number(j.ts) : 0,
      path: pauseFile,
    }
  } catch {
    return { ...base, paused: true, reason: 'PAUSE_STATE_CORRUPT' }
  }
}

function pausedFailure(opts = {}) {
  const st = getBiliPauseState(opts)
  const reason = st.reason || 'RISK_CONTROL'
  return { ok: false, paused: true, reason, 说: pauseText(reason) }
}

function sanitizeUrlForState(raw) {
  try {
    const u = new URL(String(raw))
    return `${u.origin}${u.pathname}`.slice(0, 300)
  } catch {
    return ''
  }
}

/** 写入原子化持久暂停锁（含 paused/reason/code/status/at ISO/ts ms）。 */
export function setBiliPauseState(trigger, opts = {}) {
  const { pauseFile } = resolveBiliPaths(opts)
  let reason = ''
  let code = null
  let status = null
  let url = ''
  if (typeof trigger === 'string') {
    reason = trigger.trim()
  } else if (typeof trigger === 'number' && Number.isFinite(trigger)) {
    code = trigger
  } else if (trigger && typeof trigger === 'object') {
    if (trigger.reason !== undefined && trigger.reason !== null && String(trigger.reason).trim()) reason = String(trigger.reason).trim()
    if (trigger.code !== undefined) code = trigger.code
    if (trigger.status !== undefined) status = trigger.status
    if (trigger.url) url = sanitizeUrlForState(trigger.url)
  }
  if (!reason) {
    if (status !== null && status !== undefined) reason = `HTTP_${status}`
    else if (code !== null && code !== undefined) reason = `API_${code}`
    else reason = 'RISK_CONTROL'
  }
  const ts = nowMs(opts)
  const at = new Date(ts).toISOString()
  const record = {
    version: 1,
    paused: true,
    reason,
    code: code === undefined ? null : code,
    status: status === undefined ? null : status,
    at,
    ts,
    ...(url ? { url } : {}),
  }
  try {
    atomicWriteJson(pauseFile, record)
    return { ok: true, paused: true, reason, code: record.code, status: record.status, at, ts, path: pauseFile }
  } catch (error) {
    return { ok: false, paused: false, reason, code: record.code, status: record.status, at, ts, path: pauseFile, error: safeErrorMessage(error) }
  }
}

/** 解除内置暂停锁（幂等；文件不存在也返回成功）。 */
export function clearBiliPauseState(opts = {}) {
  const { pauseFile } = resolveBiliPaths(opts)
  const hadLock = existsSync(pauseFile)
  if (!hadLock) return { ok: true, cleared: true, hadLock: false }
  try {
    unlinkSync(pauseFile)
    return { ok: true, cleared: true, hadLock: true }
  } catch {
    if (!existsSync(pauseFile)) return { ok: true, cleared: true, hadLock: true }
    return { ok: false, cleared: false, hadLock: true, reason: 'unlink_failed' }
  }
}

/** 风控信号判定：HTTP 401/403/412/429、JSON 风控 code、v_voucher / 验证码 / captcha / 风控 关键字。 */
export function isBiliRiskSignal({ status, code, text, data } = {}) {
  const statusNum = status === undefined || status === null || status === '' ? NaN : Number(status)
  if (RISK_HTTP_STATUS.includes(statusNum)) return true

  const codes = []
  if (code !== undefined && code !== null && code !== '') codes.push(Number(code))
  let hasVoucher = false
  if (data && typeof data === 'object') {
    if (data.code !== undefined && data.code !== null && data.code !== '') codes.push(Number(data.code))
    let cursor = data
    for (let depth = 0; depth < 5 && cursor && typeof cursor === 'object'; depth++) {
      if (cursor.v_voucher) hasVoucher = true
      if (cursor.code !== undefined && cursor.code !== null && cursor.code !== '' && depth > 0) codes.push(Number(cursor.code))
      cursor = cursor.data && typeof cursor.data === 'object' ? cursor.data : null
    }
  }
  if (hasVoucher) return true
  if (codes.some((c) => RISK_API_CODES.includes(c))) return true

  if (typeof text === 'string' && text) {
    if (RISK_TEXT_RE.test(text.slice(0, 65536))) return true
  }
  if (typeof data === 'string' && data) {
    if (RISK_TEXT_RE.test(data.slice(0, 65536))) return true
  }
  if (data && typeof data === 'object') {
    const messages = [data.message, data.msg, data.data && data.data.message, data.data && data.data.msg, data.error]
    if (messages.some((m) => typeof m === 'string' && RISK_TEXT_RE.test(m))) return true
  }
  return false
}

function pauseForRisk({ status, code, text, data, url } = {}, opts = {}) {
  const existing = getBiliPauseState(opts)
  if (existing.paused) return existing
  let reason = ''
  const statusNum = status === undefined || status === null || status === '' ? NaN : Number(status)
  const codeNum = code === undefined || code === null || code === '' ? NaN : Number(code)
  if (RISK_HTTP_STATUS.includes(statusNum)) reason = `HTTP_${statusNum}`
  else if (RISK_API_CODES.includes(codeNum)) reason = `API_${codeNum}`
  else reason = 'RISK_CONTROL'
  setBiliPauseState({ reason, code: Number.isFinite(codeNum) ? codeNum : null, status: Number.isFinite(statusNum) ? statusNum : null, url: url || '' }, opts)
  return getBiliPauseState(opts)
}

// ======================================================================
// 5. 凭据读取（只读；绝不外泄）
// ======================================================================

function readCredential(opts = {}) {
  try {
    const file = resolveBiliPaths(opts).credFile
    if (!file || !existsSync(file)) return null
    const j = JSON.parse(readFileSync(file, 'utf8'))
    if (!j || typeof j !== 'object' || j.disabled === true) return null
    if (typeof j.sessdata !== 'string' || !j.sessdata || /[\r\n;]/.test(j.sessdata)) return null
    return j
  } catch {
    return null
  }
}

function buildCookie(cred) {
  if (!cred) return ''
  const parts = []
  if (cred.sessdata) parts.push(`SESSDATA=${cred.sessdata}`)
  if (typeof cred.buvid3 === 'string' && cred.buvid3 && !/[\r\n;]/.test(cred.buvid3)) parts.push(`buvid3=${cred.buvid3}`)
  return parts.join('; ')
}

// ======================================================================
// 6. WBI 密钥缓存（12h 进程内）
// ======================================================================

let wbiMemory = { imgUrl: '', subUrl: '', fetchedAt: 0 }

/** 仅测试用：清空 WBI 进程内缓存。 */
export function resetBiliVideoRuntimeForTest() {
  wbiMemory = { imgUrl: '', subUrl: '', fetchedAt: 0 }
}

/**
 * 取 WBI 公开密钥（/x/web-interface/nav），进程内缓存 12h。
 * nav 返回 code=-101 但带合法 data.wbi_img 时视为匿名公开密钥正常接受，不触发暂停锁；
 * HTTP 401/403/412/429、其他风控 code、v_voucher/验证码等才写暂停锁。
 * 返回 {ok:true,imgUrl,subUrl,img_url,sub_url,fetchedAt,cached} 或 {ok:false,reason,说,paused?}。
 */
export async function getBiliWbiKeys(opts = {}) {
  const st = getBiliPauseState(opts)
  if (st.paused) return pausedFailure(opts)
  const now = nowMs(opts)
  const rawTtl = Number(opts.wbiTtlMs)
  const ttl = Number.isFinite(rawTtl) && rawTtl > 0 ? rawTtl : DEFAULT_WBI_TTL_MS
  if (!opts.forceRefresh && wbiMemory.imgUrl && wbiMemory.subUrl && now >= wbiMemory.fetchedAt && now - wbiMemory.fetchedAt < ttl) {
    return {
      ok: true,
      imgUrl: wbiMemory.imgUrl,
      subUrl: wbiMemory.subUrl,
      img_url: wbiMemory.imgUrl,
      sub_url: wbiMemory.subUrl,
      fetchedAt: wbiMemory.fetchedAt,
      cached: true,
    }
  }
  const fetcher = pickFetcher(opts)
  const cred = readCredential(opts)
  const cookie = buildCookie(cred)
  const headers = { 'user-agent': UA, referer: 'https://www.bilibili.com/', accept: 'application/json, text/plain, */*' }
  if (cookie) headers.cookie = cookie
  let res
  try {
    res = await fetcher(`${API_BASE}/x/web-interface/nav`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: timeoutSignal(opts.timeoutMs ?? 12000),
    })
  } catch (error) {
    return { ok: false, reason: isTimeoutError(error) ? 'timeout' : 'network_error', 说: '获取 B 站签名密钥失败（网络异常）' }
  }
  const status = Number(res && res.status != null ? res.status : (res && res.ok === false ? 0 : 200))
  if (RISK_HTTP_STATUS.includes(status)) {
    await cancelBody(res && res.body)
    pauseForRisk({ status, url: `${API_BASE}/x/web-interface/nav` }, opts)
    return pausedFailure(opts)
  }
  let text = ''
  try {
    text = await readBodyText(res)
  } catch (error) {
    return { ok: false, reason: isTimeoutError(error) ? 'timeout' : 'body_read_failed', 说: '获取 B 站签名密钥失败（响应读取异常）' }
  }
  let j
  try {
    j = JSON.parse(text)
  } catch {
    const message = String(text || '').slice(0, 65536)
    if (/v_voucher|captcha|验证码|风控|账号异常|账号存在风险|异常访问/i.test(message)) {
      pauseForRisk({ status, text: message, url: `${API_BASE}/x/web-interface/nav` }, opts)
      return pausedFailure(opts)
    }
    return { ok: false, reason: status >= 200 && status < 300 ? 'invalid_json' : `http_${status}`, 说: '获取 B 站签名密钥失败（接口返回异常）' }
  }
  if (!(status >= 200 && status < 300)) {
    if (isBiliRiskSignal({ status, code: j && j.code, data: j })) {
      pauseForRisk({ status, code: j && j.code, text, data: j, url: `${API_BASE}/x/web-interface/nav` }, opts)
      return pausedFailure(opts)
    }
    return { ok: false, reason: `http_${status}`, 说: `获取 B 站签名密钥失败（HTTP ${status}）` }
  }
  const wbi = j && j.data && j.data.wbi_img
  const imgUrl = wbi && typeof wbi.img_url === 'string' ? wbi.img_url : ''
  const subUrl = wbi && typeof wbi.sub_url === 'string' ? wbi.sub_url : ''
  const key = imgUrl && subUrl ? extractWbiKey(imgUrl, subUrl) : null
  // 匿名公开 nav：code=-101 但带合法 wbi_img → 正常接受，不锁。
  if (key && (Number(j.code) === 0 || Number(j.code) === -101)) {
    const fetchedAt = nowMs(opts)
    wbiMemory = { imgUrl, subUrl, fetchedAt }
    return { ok: true, imgUrl, subUrl, img_url: imgUrl, sub_url: subUrl, fetchedAt, cached: false }
  }
  if (isBiliRiskSignal({ code: j && j.code, data: j })) {
    pauseForRisk({ status, code: j && j.code, data: j, url: `${API_BASE}/x/web-interface/nav` }, opts)
    return pausedFailure(opts)
  }
  return { ok: false, reason: key ? 'wbi_unavailable' : 'wbi_keys_missing', 说: '获取 B 站签名密钥失败（响应缺少 wbi_img）' }
}

// ======================================================================
// 7. 通用 API JSON 请求（手动重定向 + 风控暂停）
// ======================================================================

async function apiGetJson(rawUrl, { fetcher, opts = {}, headers: extraHeaders = {} } = {}) {
  if (!isAllowedBiliUrl(rawUrl)) {
    return { ok: false, failure: { ok: false, reason: 'url_not_allowed', 说: '请求地址不在允许的 B 站域名内' } }
  }
  const f = typeof fetcher === 'function' ? fetcher : pickFetcher(opts)
  const cred = readCredential(opts)
  const cookie = buildCookie(cred)
  const headers = {
    'user-agent': UA,
    referer: 'https://www.bilibili.com/',
    accept: 'application/json, text/plain, */*',
    ...extraHeaders,
  }
  if (cookie) headers.cookie = cookie
  let res
  try {
    res = await f(rawUrl, { method: 'GET', headers, redirect: 'manual', signal: timeoutSignal(opts.timeoutMs ?? 15000) })
  } catch (error) {
    return { ok: false, failure: { ok: false, reason: isTimeoutError(error) ? 'timeout' : 'network_error' } }
  }
  const status = Number(res && res.status != null ? res.status : (res && res.ok === false ? 0 : 200))
  if (RISK_HTTP_STATUS.includes(status)) {
    await cancelBody(res && res.body)
    pauseForRisk({ status, url: rawUrl }, opts)
    return { ok: false, failure: pausedFailure(opts) }
  }
  let text = ''
  try {
    text = await readBodyText(res)
  } catch (error) {
    return { ok: false, failure: { ok: false, reason: isTimeoutError(error) ? 'timeout' : 'body_read_failed' } }
  }
  let j
  try {
    j = JSON.parse(text)
  } catch {
    if (isBiliRiskSignal({ status, text })) {
      pauseForRisk({ status, text, url: rawUrl }, opts)
      return { ok: false, failure: pausedFailure(opts) }
    }
    return {
      ok: false,
      failure: { ok: false, reason: status >= 200 && status < 300 ? 'invalid_json' : `http_${status}`, status },
    }
  }
  if (j && typeof j === 'object' && isBiliRiskSignal({ status, code: j.code, data: j })) {
    pauseForRisk({ status, code: j.code, data: j, url: rawUrl }, opts)
    return { ok: false, failure: pausedFailure(opts) }
  }
  if (!(status >= 200 && status < 300)) {
    return { ok: false, failure: { ok: false, reason: `http_${status}`, status } }
  }
  return { ok: true, json: j, status }
}

function apiFail(failure, fallback说) {
  if (!failure) return { ok: false, reason: 'unknown_error', 说: fallback说 || '请求失败' }
  if (failure.paused) return { ...failure }
  return { ...failure, 说: fallback说 || '请求失败（接口或网络异常）' }
}

// ======================================================================
// 8. 输入解析（BV / av / 完整视频链接 / 短链）
// ======================================================================

const VIDEO_PATH_RE = /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i

function normalizeBvToken(raw) {
  const m = /^[Bb][Vv]([0-9A-Za-z]{10})$/.exec(String(raw || ''))
  return m ? `BV${m[1]}` : ''
}

function parsePageValue(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, page: 1 }
  const s = String(raw).trim()
  if (!/^\d+$/.test(s)) return { ok: false }
  const n = Number(s)
  if (!Number.isInteger(n) || n < 1 || n > 100) return { ok: false }
  return { ok: true, page: n }
}

function canonicalVideoUrl({ bvid, aid, page }) {
  const id = bvid ? bvid : `av${aid}`
  return `https://www.bilibili.com/video/${id}/?p=${page}`
}

function parseDirectBiliUrl(rawUrl, { explicitPage = null, hasExplicit = false } = {}) {
  let u
  try {
    u = new URL(rawUrl)
  } catch {
    return { ok: false, reason: 'invalid_url', 说: '视频链接格式不正确' }
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'https_required', 说: '仅支持 https 链接' }
  if (u.username || u.password) return { ok: false, reason: 'userinfo_not_allowed', 说: '链接不允许携带用户名或密码' }
  if (u.port && u.port !== '443') return { ok: false, reason: 'port_not_allowed', 说: '仅支持默认 HTTPS 端口' }
  const host = u.hostname.toLowerCase()
  if (!isAllowedBiliUrl(rawUrl)) return { ok: false, reason: 'url_not_allowed', 说: '链接不在允许的 B 站视频域名内' }
  if (!['www.bilibili.com', 'm.bilibili.com', 'bilibili.com'].includes(host)) {
    return { ok: false, reason: 'unsupported_url', 说: '仅支持 bilibili.com 的 /video/ 视频链接' }
  }
  const match = VIDEO_PATH_RE.exec(u.pathname)
  if (!match) return { ok: false, reason: 'unsupported_url', 说: '仅支持 /video/BV... 或 /video/av... 形式的视频链接' }
  const rawP = u.searchParams.get('p')
  const pRes = parsePageValue(rawP)
  if (!pRes.ok && !hasExplicit) return { ok: false, reason: 'invalid_page', 说: '分 P 必须是 1~100 的整数' }
  const urlPage = pRes.ok ? pRes.page : 1
  const page = hasExplicit ? explicitPage : pRes.page
  const seg = match[1]
  if (/^[Aa][Vv]/.test(seg)) {
    const aid = Number(seg.slice(2))
    if (!Number.isSafeInteger(aid) || aid <= 0) return { ok: false, reason: 'invalid_av', 说: 'av 号无效' }
    return { ok: true, bvid: '', aid, page, canonicalUrl: canonicalVideoUrl({ aid, page }), source: 'url', urlPage }
  }
  const bvid = `BV${seg.slice(2)}`
  return { ok: true, bvid, page, canonicalUrl: canonicalVideoUrl({ bvid, page }), source: 'url', urlPage }
}

/**
 * 解析视频输入：裸 BV / 裸 av / bilibili.com/video 链接 / b23.tv、bili2233.cn 短链。
 * opts.page 优先于 URL ?p=；page 必须是 1..100 整数。短链仅 https，手动重定向最多 3 跳、逐跳校验白名单。
 */
export async function parseBiliVideoInput(input, opts = {}) {
  if (typeof input !== 'string') return { ok: false, reason: 'invalid_input', 说: '请输入 BV 号、av 号或 B 站视频链接' }
  const raw = input.trim()
  if (!raw) return { ok: false, reason: 'invalid_input', 说: '请输入 BV 号、av 号或 B 站视频链接' }

  const explicitRaw = opts.page
  const hasExplicit = !(explicitRaw === undefined || explicitRaw === null || explicitRaw === '')
  let explicitPage = null
  if (hasExplicit) {
    const pp = parsePageValue(explicitRaw)
    if (!pp.ok) return { ok: false, reason: 'invalid_page', 说: '分 P 必须是 1~100 的整数' }
    explicitPage = pp.page
  }

  const bareBv = normalizeBvToken(raw)
  if (bareBv) {
    const page = hasExplicit ? explicitPage : 1
    return { ok: true, bvid: bareBv, page, canonicalUrl: canonicalVideoUrl({ bvid: bareBv, page }), source: 'bv', urlPage: 1 }
  }
  const bareAv = /^[Aa][Vv](\d{1,12})$/.exec(raw)
  if (bareAv) {
    const aid = Number(bareAv[1])
    if (!Number.isSafeInteger(aid) || aid <= 0) return { ok: false, reason: 'invalid_av', 说: 'av 号无效' }
    const page = hasExplicit ? explicitPage : 1
    return { ok: true, bvid: '', aid, page, canonicalUrl: canonicalVideoUrl({ aid, page }), source: 'av', urlPage: 1 }
  }
  if (!/^https?:\/\//i.test(raw)) return { ok: false, reason: 'invalid_input', 说: '无法识别的视频输入' }

  let u
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, reason: 'invalid_url', 说: '视频链接格式不正确' }
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'https_required', 说: '仅支持 https 链接' }
  if (u.username || u.password) return { ok: false, reason: 'userinfo_not_allowed', 说: '链接不允许携带用户名或密码' }
  if (u.port && u.port !== '443') return { ok: false, reason: 'port_not_allowed', 说: '仅支持默认 HTTPS 端口' }
  if (!isAllowedBiliUrl(raw, { allowShort: true })) return { ok: false, reason: 'url_not_allowed', 说: '链接不在允许的 B 站视频域名内' }

  const host = u.hostname.toLowerCase()
  const isShortHost = SHORT_HOST_SUFFIXES.some((suffix) => hostMatches(host, suffix))
  if (!isShortHost) return parseDirectBiliUrl(u.href, { explicitPage, hasExplicit })

  // 短链：先查暂停锁（零网络），再手动重定向（最多 3 跳），逐跳重新校验白名单。
  const st = getBiliPauseState(opts)
  if (st.paused) return { ok: false, paused: true, reason: st.reason || 'RISK_CONTROL', 说: pauseText(st.reason) }

  const fetcher = pickFetcher(opts)
  let current = u.href
  let hops = 0
  let finalUrl = ''
  while (true) {
    let res
    try {
      res = await fetcher(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', accept: 'text/html,application/xhtml+xml,*/*' },
        signal: timeoutSignal(opts.timeoutMs ?? 12000),
      })
    } catch (error) {
      return { ok: false, reason: isTimeoutError(error) ? 'short_link_timeout' : 'short_link_failed', 说: '短链展开失败，请改用完整视频链接' }
    }
    const status = Number(res && res.status != null ? res.status : (res && res.ok === false ? 0 : 200))
    await cancelBody(res && res.body)
    if (RISK_HTTP_STATUS.includes(status)) {
      pauseForRisk({ status, url: current }, opts)
      const st2 = getBiliPauseState(opts)
      const reason = st2.reason || `HTTP_${status}`
      return { ok: false, paused: true, reason, 说: pauseText(reason) }
    }
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = getHeader(res, 'location')
      if (!location) return { ok: false, reason: 'short_link_no_location', 说: '短链缺少跳转地址' }
      let next
      try {
        next = new URL(String(location), current).href
      } catch {
        return { ok: false, reason: 'short_link_bad_location', 说: '短链跳转地址无效' }
      }
      if (!isAllowedBiliUrl(next, { allowShort: true })) return { ok: false, reason: 'redirect_not_allowed', 说: '短链跳转到了不允许的地址' }
      hops += 1
      if (hops > 3) return { ok: false, reason: 'too_many_redirects', 说: '短链跳转次数过多' }
      current = next
      let nextHost = ''
      try {
        nextHost = new URL(next).hostname.toLowerCase()
      } catch {}
      const nextIsShort = SHORT_HOST_SUFFIXES.some((suffix) => hostMatches(nextHost, suffix))
      if (!nextIsShort) {
        finalUrl = next
        break
      }
      continue
    }
    if (status >= 200 && status < 300) {
      return { ok: false, reason: 'short_link_unresolved', 说: '短链未跳转到视频地址，请改用完整视频链接' }
    }
    return { ok: false, reason: `short_link_http_${status}`, 说: '短链展开失败' }
  }
  const finalParsed = parseDirectBiliUrl(finalUrl, { explicitPage, hasExplicit })
  if (!finalParsed.ok) return finalParsed
  return { ...finalParsed, source: 'short' }
}

// ======================================================================
// 9. 视频元数据
// ======================================================================

/** 取视频元数据（/x/web-interface/view）。 */
export async function fetchBiliView({ bvid, aid, fetcher, ...opts } = {}) {
  const O = { ...opts, ...(typeof fetcher === 'function' ? { fetcher } : {}) }
  const st = getBiliPauseState(O)
  if (st.paused) return pausedFailure(O)
  const bv = bvid == null ? '' : String(bvid).trim()
  const aidNum = aid == null || aid === '' ? null : Number(aid)
  if (bv && !BV_RE.test(bv)) return { ok: false, reason: 'invalid_bvid', 说: '视频 BV 号格式不正确' }
  if (!bv && !(Number.isSafeInteger(aidNum) && aidNum > 0)) return { ok: false, reason: 'invalid_video_id', 说: '缺少有效的视频 BV 号或 av 号' }
  const params = new URLSearchParams()
  if (bv) params.set('bvid', bv)
  else params.set('aid', String(aidNum))
  try {
    const r = await apiGetJson(`${API_BASE}/x/web-interface/view?${params.toString()}`, { fetcher: O.fetcher, opts: O })
    if (!r.ok) return apiFail(r.failure, '获取视频信息失败（接口或网络异常）')
    const j = r.json || {}
    if (Number(j.code) !== 0) return { ok: false, reason: `api_code_${j.code}`, 说: `获取视频信息失败（接口 code=${j.code}）` }
    const d = j.data && typeof j.data === 'object' ? j.data : null
    if (!d) return { ok: false, reason: 'empty_video_data', 说: '未获取到视频信息' }
    const pagesRaw = Array.isArray(d.pages) ? d.pages : []
    const pages = pagesRaw
      .map((p, i) => ({
        page: Number(p && p.page) || i + 1,
        cid: p && p.cid != null ? p.cid : null,
        part: String((p && p.part) || ''),
        duration: Number((p && p.duration) || 0) || 0,
      }))
      .filter((p) => p.cid != null)
    if (!pages.length && d.cid != null) {
      pages.push({ page: 1, cid: d.cid, part: String(d.title || ''), duration: Number(d.duration) || 0 })
    }
    const data = {
      ...d,
      bvid: String(d.bvid || bv || ''),
      aid: d.aid != null ? d.aid : (aidNum != null ? aidNum : ''),
      title: String(d.title || ''),
      desc: String(d.desc || ''),
      pic: String(d.pic || ''),
      duration: Number(d.duration) || 0,
      owner: {
        ...(d.owner && typeof d.owner === 'object' ? d.owner : {}),
        name: String((d.owner && d.owner.name) || ''),
        mid: d.owner && d.owner.mid != null ? d.owner.mid : '',
      },
      pages,
    }
    return { ok: true, data }
  } catch (error) {
    const st2 = getBiliPauseState(O)
    if (st2.paused) return pausedFailure(O)
    return { ok: false, reason: 'view_failed', 说: '获取视频信息失败（网络异常）' }
  }
}

// ======================================================================
// 10. 受控白名单文本/JSON 拉取（字幕 CDN，逐跳校验重定向）
// ======================================================================

async function fetchAllowedText(rawUrl, { fetcher, opts = {}, referer = 'https://www.bilibili.com/', maxRedirects = 3, maxBytes = 8 * 1024 * 1024, allowSubtitle = true } = {}) {
  const f = typeof fetcher === 'function' ? fetcher : pickFetcher(opts)
  let current = String(rawUrl || '')
  let hops = 0
  try {
    while (true) {
      const allowOpts = allowSubtitle ? { allowSubtitle: true } : {}
      if (!isAllowedBiliUrl(current, allowOpts)) return { ok: false, failure: { ok: false, reason: 'url_not_allowed' } }
      const st = getBiliPauseState(opts)
      if (st.paused) return { ok: false, failure: pausedFailure(opts) }
      const cred = readCredential(opts)
      const cookie = buildCookie(cred)
      const headers = { 'user-agent': UA, referer, accept: '*/*' }
      if (cookie) headers.cookie = cookie
      let res
      try {
        res = await f(current, { method: 'GET', headers, redirect: 'manual', signal: timeoutSignal(opts.timeoutMs ?? 20000) })
      } catch (error) {
        return { ok: false, failure: { ok: false, reason: isTimeoutError(error) ? 'timeout' : 'network_error' } }
      }
      const status = Number(res && res.status != null ? res.status : (res && res.ok === false ? 0 : 200))
      if (RISK_HTTP_STATUS.includes(status)) {
        await cancelBody(res && res.body)
        pauseForRisk({ status, url: current }, opts)
        return { ok: false, failure: pausedFailure(opts) }
      }
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = getHeader(res, 'location')
        await cancelBody(res && res.body)
        if (!location) return { ok: false, failure: { ok: false, reason: 'redirect_without_location' } }
        let next
        try {
          next = new URL(String(location), current).href
        } catch {
          return { ok: false, failure: { ok: false, reason: 'invalid_redirect' } }
        }
        if (!isAllowedBiliUrl(next, allowOpts)) return { ok: false, failure: { ok: false, reason: 'redirect_not_allowed' } }
        hops += 1
        if (hops > maxRedirects) return { ok: false, failure: { ok: false, reason: 'too_many_redirects' } }
        current = next
        continue
      }
      if (status < 200 || status >= 300) {
        await cancelBody(res && res.body)
        return { ok: false, failure: { ok: false, reason: `http_${status}`, status } }
      }
      let text = ''
      try {
        text = await readBodyText(res, maxBytes)
      } catch (error) {
        return { ok: false, failure: { ok: false, reason: isTimeoutError(error) ? 'timeout' : 'body_read_failed' } }
      }
      return { ok: true, text, status, url: current }
    }
  } catch (error) {
    const st = getBiliPauseState(opts)
    if (st.paused) return { ok: false, failure: pausedFailure(opts) }
    return { ok: false, failure: { ok: false, reason: 'network_error' } }
  }
}

// ======================================================================
// 11. 字幕（A1：/x/player/wbi/v2 + subtitle_url JSON）
// ======================================================================

function subtitleFail(reason, extra = {}) {
  return { ok: false, segments: [], reason, ...extra }
}

/**
 * 取 A1 字幕：WBI 签名调用 /x/player/wbi/v2，优先 zh 非 ai → zh → 第一项，
 * 下载 subtitle_url JSON 并映射 body[{from,to,content}]。无可用字幕返回 reason:'no_subtitle'。
 */
export async function fetchBiliSubtitle({ bvid, aid, cid, fetcher, ...opts } = {}) {
  const O = { ...opts, ...(typeof fetcher === 'function' ? { fetcher } : {}) }
  const st = getBiliPauseState(O)
  if (st.paused) return subtitleFail(st.reason, { paused: true, 说: pauseText(st.reason) })
  const bv = bvid ? String(bvid).trim() : ''
  const cidNum = Number(cid)
  if (!BV_RE.test(bv) || !Number.isFinite(cidNum) || !Number.isInteger(cidNum) || cidNum <= 0) {
    return subtitleFail('invalid_params', { 说: '缺少有效的 bvid/cid，无法获取字幕' })
  }
  try {
    const wi = await getBiliWbiKeys(O)
    if (!wi.ok) {
      if (wi.paused) return subtitleFail(wi.reason, { paused: true, 说: wi.说 })
      return subtitleFail(wi.reason || 'wbi_unavailable', { 说: wi.说 || '获取 B 站签名密钥失败' })
    }
    const wbiParams = { bvid: bv, cid: String(cidNum) }
    if (aid !== undefined && aid !== null && aid !== '') wbiParams.aid = String(aid)
    let signed
    try {
      signed = signWbiParams(wbiParams, wi.imgUrl, wi.subUrl, O.timestampSec ?? O.wts)
    } catch {
      return subtitleFail('wbi_unavailable', { 说: '生成 WBI 签名失败' })
    }
    const qs = new URLSearchParams(signed).toString()
    const referer = `https://www.bilibili.com/video/${bv}/`
    const r = await apiGetJson(`${API_BASE}/x/player/wbi/v2?${qs}`, {
      fetcher: O.fetcher,
      opts: O,
      headers: { referer },
    })
    if (!r.ok) {
      const f = apiFail(r.failure, '获取视频字幕失败（接口或网络异常）')
      return subtitleFail(f.reason, { ...(f.paused ? { paused: true } : {}), 说: f.说 || '获取视频字幕失败' })
    }
    const j = r.json || {}
    if (Number(j.code) !== 0) return subtitleFail(`api_code_${j.code}`, { 说: `获取视频字幕失败（接口 code=${j.code}）` })
    const rawSubs = j.data && j.data.subtitle && Array.isArray(j.data.subtitle.subtitles) ? j.data.subtitle.subtitles : []
    const subs = rawSubs.filter((s) => s && typeof s.subtitle_url === 'string' && s.subtitle_url.trim())
    if (!subs.length) return subtitleFail('no_subtitle', { 说: '该视频暂无可用字幕' })
    const pick = subs.find((s) => /^zh/i.test(String(s.lan || '')) && !/^ai/i.test(String(s.lan || '')))
      || subs.find((s) => /zh/i.test(String(s.lan || '')))
      || subs[0]
    let subUrl = String(pick.subtitle_url || '').trim()
    if (subUrl.startsWith('//')) subUrl = `https:${subUrl}`
    if (!isAllowedBiliUrl(subUrl, { allowSubtitle: true })) {
      return subtitleFail('no_subtitle', { 说: '字幕地址不在允许的 B 站域名内' })
    }
    const sr = await fetchAllowedText(subUrl, { fetcher: O.fetcher, opts: O, referer, maxRedirects: 3, maxBytes: 8 * 1024 * 1024, allowSubtitle: true })
    if (!sr.ok) {
      const f = sr.failure || { ok: false, reason: 'subtitle_fetch_failed' }
      if (f.paused) return subtitleFail(f.reason, { paused: true, 说: f.说 })
      return subtitleFail(f.reason || 'subtitle_fetch_failed', { 说: '字幕下载失败' })
    }
    let sj
    try {
      sj = JSON.parse(sr.text)
    } catch {
      if (isBiliRiskSignal({ text: sr.text })) {
        pauseForRisk({ text: sr.text, url: subUrl }, O)
        const st2 = getBiliPauseState(O)
        const rr = st2.reason || 'RISK_CONTROL'
        return subtitleFail(rr, { paused: true, 说: pauseText(rr) })
      }
      return subtitleFail('invalid_subtitle_json', { 说: '字幕内容解析失败' })
    }
    const body = sj && Array.isArray(sj.body) ? sj.body : []
    const segs = body
      .map((it) => ({
        start: Number(it && it.from),
        end: Number(it && it.to),
        text: String((it && it.content) == null ? '' : it.content).trim(),
      }))
      .filter((s) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
      .sort((a, b) => a.start - b.start)
      .map((s) => ({ start: s.start, end: s.end, text: s.text }))
    if (!segs.length) return subtitleFail('no_subtitle', { 说: '该视频字幕内容为空' })
    return {
      ok: true,
      segments: segs,
      text: segs.map((s) => s.text).join('\n'),
      route: 'A1',
      lan: String(pick.lan || ''),
      reason: '',
    }
  } catch (error) {
    const st2 = getBiliPauseState(O)
    if (st2.paused) return subtitleFail(st2.reason, { paused: true, 说: pauseText(st2.reason) })
    return subtitleFail('subtitle_failed', { 说: '获取字幕时发生异常' })
  }
}

// ======================================================================
// 12. 高能波峰（pbp）
// ======================================================================

function findStepSec(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return NaN
  for (const key of ['step_sec', 'stepSec', 'step', 'interval_sec', 'interval']) {
    const n = Number(node[key])
    if (Number.isFinite(n) && n > 0) return n
  }
  for (const key of Object.keys(node)) {
    const value = node[key]
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const found = findStepSec(value, depth + 1)
      if (Number.isFinite(found) && found > 0) return found
    }
  }
  return NaN
}

function extractPbpSeries(root) {
  if (!root || typeof root !== 'object') return null
  const candidates = []
  const paths = [
    [], ['data'], ['result'], ['params'], ['params', 'data'], ['data', 'params'], ['data', 'params', 'data'],
    ['modules', 'pbp'], ['modules', 'pbp', 'params'], ['modules', 'pbp', 'params', 'data'], ['modules', 'pbp', 'data'], ['modules', 'pbp', 'result'],
    ['data', 'modules', 'pbp'], ['data', 'modules', 'pbp', 'params'], ['data', 'modules', 'pbp', 'params', 'data'], ['data', 'modules', 'pbp', 'data'], ['data', 'modules', 'pbp', 'result'],
    ['pbp'], ['pbp', 'params'], ['pbp', 'params', 'data'], ['pbp', 'data'],
    ['data', 'pbp'], ['data', 'pbp', 'params'], ['data', 'pbp', 'params', 'data'], ['data', 'pbp', 'data'],
    ['data', 'result'], ['data', 'data'], ['result', 'data'],
  ]
  for (const path of paths) {
    let node = root
    for (const key of path) {
      node = node && typeof node === 'object' ? node[key] : undefined
    }
    if (node && typeof node === 'object' && !Array.isArray(node)) candidates.push(node)
  }
  const globalStep = findStepSec(root)
  const listKeys = ['samples', 'curve', 'points', 'values', 'pbp', 'list']
  for (const node of candidates) {
    let events = null
    if (Array.isArray(node.events)) events = node.events
    else if (node.events && typeof node.events === 'object') {
      for (const key of ['default', 'events', 'data', 'pbp', 'list']) {
        if (Array.isArray(node.events[key])) {
          events = node.events[key]
          break
        }
      }
    }
    if (!events) {
      for (const key of listKeys) {
        if (Array.isArray(node[key])) {
          events = node[key]
          break
        }
      }
    }
    if (!events) continue
    let step = Number(node.step_sec ?? node.stepSec ?? node.step ?? node.interval ?? node.interval_sec)
    if (!Number.isFinite(step) || step <= 0) step = Number.isFinite(globalStep) && globalStep > 0 ? globalStep : 1
    return { events, stepSec: step }
  }
  return null
}

/**
 * 取 pbp 高能曲线并提取局部峰值（最多 32 个，升序秒）。
 * 兼容顶层 {step_sec,events:{default:[]}} 与 {modules:{pbp:{params:{data:{...}}}}}。
 * 失败/空数据不阻断、非风控不锁；风控则立即写暂停锁。
 */
export async function fetchBiliPbp({ bvid, aid, cid, duration, fetcher, ...opts } = {}) {
  const O = { ...opts, ...(typeof fetcher === 'function' ? { fetcher } : {}) }
  const fail = (reason, extra = {}) => ({ ok: false, peaks: [], reason, ...extra })
  const st = getBiliPauseState(O)
  if (st.paused) return fail(st.reason, { paused: true, 说: pauseText(st.reason) })
  try {
    const bv = bvid ? String(bvid).trim() : ''
    const cidOk = cid !== undefined && cid !== null && cid !== '' && Number.isFinite(Number(cid)) && Number(cid) > 0
    if (!cidOk || (!bv && (aid === undefined || aid === null || aid === ''))) return fail('missing_params')
    const params = new URLSearchParams()
    if (aid !== undefined && aid !== null && aid !== '') params.set('aid', String(aid))
    if (cid !== undefined && cid !== null && cid !== '') params.set('cid', String(cid))
    if (bv) params.set('bvid', bv)
    params.set('r', 'loader')
    const referer = bv ? `https://www.bilibili.com/video/${bv}/` : `https://www.bilibili.com/video/av${aid}/`
    const r = await apiGetJson(`https://bvc.bilivideo.com/pbp/data?${params.toString()}`, {
      fetcher: O.fetcher,
      opts: O,
      headers: { referer },
    })
    if (!r.ok) {
      if (r.failure && r.failure.paused) return fail(r.failure.reason, { paused: true, 说: r.failure.说 })
      return fail((r.failure && r.failure.reason) || 'pbp_failed')
    }
    const j = r.json
    if (j && typeof j === 'object' && !Array.isArray(j) && j.code !== undefined && j.code !== null && Number(j.code) !== 0) {
      return fail(`api_code_${j.code}`)
    }
    const series = extractPbpSeries(j)
    if (!series) return fail('no_pbp_data')
    const rows = []
    for (let i = 0; i < series.events.length; i++) {
      const item = series.events[i]
      let value = NaN
      let explicitTime = NaN
      if (typeof item === 'number') value = item
      else if (item && typeof item === 'object') {
        const raw = item.value ?? item.v ?? item.score ?? item.count ?? item.ratio ?? item.weight
        value = raw === undefined ? NaN : Number(raw)
        const rawTime = item.time ?? item.t ?? item.seconds ?? item.timestamp
        if (rawTime !== undefined) explicitTime = Number(rawTime)
      } else if (item !== null && item !== undefined && item !== '') value = Number(item)
      rows.push({ index: i, value: Number.isFinite(value) ? value : 0, time: Number.isFinite(explicitTime) ? explicitTime : i * series.stepSec })
    }
    if (!rows.length) return { ok: true, peaks: [], stepSec: series.stepSec, samples: 0 }
    const durNum = Number(duration)
    const upper = Number.isFinite(durNum) && durNum > 0 ? durNum : Infinity
    const inWindow = (t) => Number.isFinite(t) && t >= 0 && t <= upper
    const localPeaks = []
    for (let i = 0; i < rows.length; i++) {
      const v = rows[i].value
      if (!(v > 0)) continue
      const prev = i > 0 ? rows[i - 1].value : -Infinity
      const next = i + 1 < rows.length ? rows[i + 1].value : -Infinity
      if (v >= prev && v > next && inWindow(rows[i].time)) localPeaks.push({ time: rows[i].time, value: v })
    }
    let chosen = localPeaks
    if (!chosen.length) {
      const positive = rows.filter((row) => row.value > 0 && inWindow(row.time))
      if (!positive.length) return { ok: true, peaks: [], stepSec: series.stepSec, samples: rows.length }
      positive.sort((a, b) => (b.value - a.value) || (a.time - b.time))
      chosen = [{ time: positive[0].time, value: positive[0].value }]
    }
    chosen.sort((a, b) => (b.value - a.value) || (a.time - b.time))
    const maxPeaks = 32
    const picked = chosen.slice(0, maxPeaks)
    const seen = new Set()
    const peaks = []
    for (const p of picked) {
      const t = Math.round(Math.max(0, Math.min(p.time, upper === Infinity ? p.time : upper)) * 1000) / 1000
      if (!Number.isFinite(t)) continue
      const key = t.toFixed(3)
      if (seen.has(key)) continue
      seen.add(key)
      peaks.push(t)
    }
    peaks.sort((a, b) => a - b)
    return { ok: true, peaks, stepSec: series.stepSec, samples: rows.length }
  } catch (error) {
    const st2 = getBiliPauseState(O)
    if (st2.paused) return fail(st2.reason, { paused: true, 说: pauseText(st2.reason) })
    return fail('pbp_failed')
  }
}

// ======================================================================
// 13. 热评（最多 5 条，按点赞降序；除风控外静默失败）
// ======================================================================

function collectReplies(d) {
  const out = []
  const seen = new Set()
  const add = (raw) => {
    if (!raw || typeof raw !== 'object') return
    const member = raw.member && typeof raw.member === 'object' ? raw.member : {}
    const content = raw.content && typeof raw.content === 'object' ? raw.content : {}
    const author = String(member.uname ?? (raw.author && raw.author.name) ?? member.name ?? raw.uname ?? (typeof raw.author === 'string' ? raw.author : '') ?? '').trim()
    const like = Number(raw.like ?? raw.likes ?? 0) || 0
    let message = String(
      content.message ?? raw.message ?? raw.content_text ?? (typeof raw.content === 'string' ? raw.content : '') ?? '',
    ).trim()
    if (!message) return
    if (message.length > 500) message = message.slice(0, 500)
    const rpid = raw.rpid ?? raw.reply_id ?? raw.id ?? null
    const key = rpid != null ? `id:${rpid}` : `${author}\u0000${message}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ author: author.slice(0, 80), like, message })
  }
  const lists = []
  if (Array.isArray(d.replies)) lists.push(d.replies)
  else if (d.replies && typeof d.replies === 'object' && Array.isArray(d.replies.list)) lists.push(d.replies.list)
  for (const key of ['top_replies', 'topReplies', 'hots', 'hot_replies', 'upper_top_replies']) {
    if (Array.isArray(d[key])) lists.push(d[key])
  }
  if (d.top && typeof d.top === 'object') {
    if (Array.isArray(d.top.upper)) lists.push(d.top.upper)
    if (Array.isArray(d.top.replies)) lists.push(d.top.replies)
    if (d.top.upper && typeof d.top.upper === 'object') add(d.top.upper)
    else add(d.top)
  }
  if (d.upper && typeof d.upper === 'object') {
    if (d.upper.top && typeof d.upper.top === 'object') add(d.upper.top)
    if (Array.isArray(d.upper.top_replies)) lists.push(d.upper.top_replies)
  }
  for (const list of lists) {
    for (const item of list) add(item)
  }
  return out
}

/** 取前排高赞评论（最多 5 条）。除风控写暂停锁并返回 paused 外，其余失败静默不抛。 */
export async function fetchBiliHotReplies({ bvid, aid, limit = 5, fetcher, ...opts } = {}) {
  const O = { ...opts, ...(typeof fetcher === 'function' ? { fetcher } : {}) }
  const fail = (reason, extra = {}) => ({ ok: false, replies: [], reason, ...extra })
  try {
    const st = getBiliPauseState(O)
    if (st.paused) return fail(st.reason, { paused: true, 说: pauseText(st.reason) })
    const limitNum = Number(limit)
    const limitN = Math.max(1, Math.min(5, Number.isFinite(limitNum) ? Math.floor(limitNum) : 5))
    const aidNum = Number(aid)
    if (!Number.isFinite(aidNum) || aidNum <= 0) return fail('missing_aid')
    const referer = bvid ? `https://www.bilibili.com/video/${bvid}/` : `https://www.bilibili.com/video/av${aidNum}/`
    const urls = [
      `${API_BASE}/x/v2/reply/main?type=1&oid=${encodeURIComponent(String(aidNum))}&mode=3&next=0&ps=20`,
      `${API_BASE}/x/v2/reply?type=1&oid=${encodeURIComponent(String(aidNum))}&sort=2&ps=20&pn=1`,
    ]
    let anySuccess = false
    let lastReason = 'no_replies'
    let collected = []
    for (const url of urls) {
      const stNow = getBiliPauseState(O)
      if (stNow.paused) return fail(stNow.reason, { paused: true, 说: pauseText(stNow.reason) })
      const r = await apiGetJson(url, { fetcher: O.fetcher, opts: O, headers: { referer } })
      if (!r.ok) {
        if (r.failure && r.failure.paused) return fail(r.failure.reason, { paused: true, 说: r.failure.说 })
        lastReason = (r.failure && r.failure.reason) || 'reply_failed'
        continue
      }
      const j = r.json || {}
      if (j && typeof j === 'object' && j.code !== undefined && j.code !== null && Number(j.code) !== 0) {
        lastReason = `api_code_${j.code}`
        continue
      }
      anySuccess = true
      const d = j && j.data && typeof j.data === 'object' ? j.data : {}
      collected = collectReplies(d)
      if (collected.length) break
    }
    if (!collected.length) {
      if (anySuccess) return { ok: true, replies: [], reason: '' }
      return fail(lastReason)
    }
    const sorted = collected.slice().sort((a, b) => b.like - a.like)
    const picked = []
    for (const row of sorted) {
      if (picked.length >= limitN) break
      picked.push({ author: row.author, like: row.like, message: row.message })
    }
    return { ok: true, replies: picked, reason: '' }
  } catch (error) {
    const st2 = getBiliPauseState(O)
    if (st2.paused) return fail(st2.reason, { paused: true, 说: pauseText(st2.reason) })
    return fail('reply_failed')
  }
}

// ======================================================================
// 14. 播放流（优先 ≤480p 带音轨 MP4 durl；否则 DASH 低清）
// ======================================================================

function normalizeDashTrack(track) {
  if (!track || typeof track !== 'object') return null
  const rawCandidates = [
    track.baseUrl, track.base_url,
    ...(Array.isArray(track.backupUrl) ? track.backupUrl : track.backupUrl ? [track.backupUrl] : []),
    ...(Array.isArray(track.backup_url) ? track.backup_url : track.backup_url ? [track.backup_url] : []),
  ].filter((x) => typeof x === 'string' && x.trim())
  const valid = []
  for (const candidate of rawCandidates) {
    const url = candidate.trim()
    if (isAllowedBiliUrl(url) && !valid.includes(url)) valid.push(url)
  }
  if (!valid.length) return null
  return {
    url: valid[0],
    backupUrls: valid.slice(1),
    bandwidth: Number(track.bandwidth ?? track.bandwidth_bps ?? 0) || 0,
    id: Number(track.id ?? track.quality ?? 0) || 0,
  }
}

function pickLowBandwidth(tracks) {
  if (!tracks.length) return null
  return tracks.slice().sort((a, b) => (a.bandwidth - b.bandwidth) || (a.id - b.id))[0]
}

/**
 * 取低清可播放流：先 fnval=1&qn=32 取 durl MP4；若无 durl 再 fnval=16&qn=32 取 DASH
 * （video 优先 id<=32 中码率最小、否则总体最小；audio 码率最小）。所有 URL 过白名单。
 */
export async function fetchBiliPlayUrl({ bvid, aid, cid, fetcher, ...opts } = {}) {
  const O = { ...opts, ...(typeof fetcher === 'function' ? { fetcher } : {}) }
  const fail = (reason, extra = {}) => ({ ok: false, reason, 说: '获取可播放视频流失败', ...extra })
  const st = getBiliPauseState(O)
  if (st.paused) return fail(st.reason, { paused: true, 说: pauseText(st.reason) })
  try {
    const bv = bvid ? String(bvid).trim() : ''
    const aidNum = aid === undefined || aid === null || aid === '' ? null : Number(aid)
    const cidNum = cid === undefined || cid === null || cid === '' ? null : Number(cid)
    const cidOk = cidNum !== null && Number.isFinite(cidNum) && Number(cidNum) > 0
    if (!cidOk || (!BV_RE.test(bv) && !(Number.isSafeInteger(aidNum) && aidNum > 0))) {
      return fail('missing_params', { 说: '缺少有效的 bvid/aid/cid，无法获取视频流' })
    }
    const referer = bv ? `https://www.bilibili.com/video/${bv}/` : `https://www.bilibili.com/video/av${aidNum}/`
    const baseParams = () => {
      const p = new URLSearchParams()
      if (bv) p.set('bvid', bv)
      p.set('cid', String(cid))
      if (aid !== undefined && aid !== null && aid !== '') p.set('aid', String(aid))
      return p
    }

    // 1) 低码率 MP4（durl）
    const p1 = baseParams()
    p1.set('qn', '32')
    p1.set('fnval', '1')
    p1.set('fourk', '0')
    p1.set('platform', 'html5')
    const r1 = await apiGetJson(`${API_BASE}/x/player/playurl?${p1.toString()}`, {
      fetcher: O.fetcher,
      opts: O,
      headers: { referer },
    })
    if (!r1.ok) return apiFail(r1.failure, '获取视频流失败（接口或网络异常）')
    const j1 = r1.json || {}
    if (j1.code !== undefined && j1.code !== null && Number(j1.code) !== 0) {
      return fail(`api_code_${j1.code}`, { 说: `获取视频流失败（接口 code=${j1.code}）` })
    }
    const d1 = j1.data && typeof j1.data === 'object' ? j1.data : {}
    const durls = Array.isArray(d1.durl) ? d1.durl : []
    let primary = ''
    let backups = []
    let quality = Number(d1.quality) || 0
    let sizeBytes = null
    for (const item of durls) {
      if (!item || typeof item !== 'object') continue
      const mainUrl = typeof item.url === 'string' ? item.url.trim() : ''
      if (!mainUrl || !isAllowedBiliUrl(mainUrl)) continue
      const backupCandidates = [
        ...(Array.isArray(item.backup_url) ? item.backup_url : item.backup_url ? [item.backup_url] : []),
        ...(Array.isArray(item.backupUrl) ? item.backupUrl : item.backupUrl ? [item.backupUrl] : []),
      ].filter((x) => typeof x === 'string' && x.trim())
      const validBackups = []
      for (const candidate of backupCandidates) {
        const url = candidate.trim()
        if (url !== mainUrl && isAllowedBiliUrl(url) && !validBackups.includes(url)) validBackups.push(url)
      }
      primary = mainUrl
      backups = validBackups
      sizeBytes = Number.isFinite(Number(item.size)) && Number(item.size) > 0 ? Number(item.size) : null
      quality = Number(d1.quality) || quality
      break
    }
    if (primary) {
      const out = { ok: true, format: 'mp4', url: primary, backupUrls: backups, audioUrl: '', audioBackupUrls: [], quality }
      if (sizeBytes !== null) out.sizeBytes = sizeBytes
      return out
    }

    // 2) 无 durl → DASH 低码率
    const p2 = baseParams()
    p2.set('qn', '32')
    p2.set('fnval', '16')
    p2.set('fourk', '0')
    const r2 = await apiGetJson(`${API_BASE}/x/player/playurl?${p2.toString()}`, {
      fetcher: O.fetcher,
      opts: O,
      headers: { referer },
    })
    if (!r2.ok) return apiFail(r2.failure, '获取视频流失败（接口或网络异常）')
    const j2 = r2.json || {}
    if (j2.code !== undefined && j2.code !== null && Number(j2.code) !== 0) {
      return fail(`api_code_${j2.code}`, { 说: `获取视频流失败（接口 code=${j2.code}）` })
    }
    const d2 = j2.data && typeof j2.data === 'object' ? j2.data : {}
    const dash = d2.dash && typeof d2.dash === 'object' ? d2.dash : null
    if (!dash) return fail('no_playable_url', { 说: '该视频没有可用的低清视频流' })
    const videos = (Array.isArray(dash.video) ? dash.video : []).map(normalizeDashTrack).filter(Boolean)
    if (!videos.length) return fail('no_playable_url', { 说: '该视频没有可用的低清视频流' })
    const lowVideos = videos.filter((v) => v.id > 0 && v.id <= 32)
    const chosenVideo = pickLowBandwidth(lowVideos.length ? lowVideos : videos)
    if (!chosenVideo) return fail('no_playable_url', { 说: '该视频没有可用的低清视频流' })
    const audios = (Array.isArray(dash.audio) ? dash.audio : []).map(normalizeDashTrack).filter(Boolean)
    const chosenAudio = pickLowBandwidth(audios)
    return {
      ok: true,
      format: 'dash',
      url: chosenVideo.url,
      backupUrls: chosenVideo.backupUrls,
      audioUrl: chosenAudio ? chosenAudio.url : '',
      audioBackupUrls: chosenAudio ? chosenAudio.backupUrls : [],
      quality: Number(chosenVideo.id || d2.quality || 0) || 0,
    }
  } catch (error) {
    const st2 = getBiliPauseState(O)
    if (st2.paused) return fail(st2.reason, { paused: true, 说: pauseText(st2.reason) })
    return fail('playurl_failed', { 说: '获取视频流时发生异常' })
  }
}

// ======================================================================
// 15. 媒体流式下载（40MiB 硬上限 + 逐跳白名单 + 残文件清理）
// ======================================================================

/**
 * 流式下载 B 站媒体到 outPath。支持默认 fetch 与测试 mock Response（body 可为
 * ReadableStream / getReader() / 异步可迭代对象 / Buffer）。超过 maxBytes（硬上限 40MiB）
 * 立即中止并删除残文件；HTTP 401/403/412/429 写暂停锁；任何失败清理残文件。
 */
export async function downloadBiliMedia({
  url,
  outPath,
  referer = 'https://www.bilibili.com/',
  fetcher,
  maxBytes = MAX_DOWNLOAD_BYTES,
  timeoutMs = 60000,
  ...opts
} = {}) {
  const O = { ...opts, ...(typeof fetcher === 'function' ? { fetcher } : {}) }
  const st = getBiliPauseState(O)
  if (st.paused) return pausedFailure(O)
  const initialUrl = typeof url === 'string' ? url.trim() : ''
  if (!isAllowedBiliUrl(initialUrl)) {
    return { ok: false, reason: 'url_not_allowed', 说: '视频流地址不在允许的 B 站 CDN 域名内' }
  }
  if (typeof outPath !== 'string' || !outPath.trim()) return { ok: false, reason: 'invalid_out_path', 说: '缺少保存路径' }
  const out = outPath
  const reqMax = Number(maxBytes)
  const cap = Number.isFinite(reqMax) && reqMax > 0 ? Math.min(Math.floor(reqMax), MAX_DOWNLOAD_BYTES) : MAX_DOWNLOAD_BYTES
  const rawTimeout = Number(timeoutMs)
  const timeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(rawTimeout, 10 * 60 * 1000) : 60000
  const f = pickFetcher(O)
  let current = initialUrl
  let hops = 0
  let res = null
  let body = null
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      controller.abort()
    } catch {}
  }, timeout)
  try {
    while (true) {
      const cred = readCredential(O)
      const cookie = buildCookie(cred)
      const headers = {
        'user-agent': UA,
        referer: String(referer || 'https://www.bilibili.com/'),
        accept: '*/*',
        'accept-encoding': 'identity',
      }
      if (cookie) headers.cookie = cookie
      try {
        res = await f(current, { method: 'GET', headers, redirect: 'manual', signal: controller.signal })
      } catch (error) {
        const reason = timedOut || isTimeoutError(error) ? 'timeout' : 'network_error'
        return { ok: false, reason, 说: reason === 'timeout' ? '下载视频流超时' : '下载视频流失败（网络异常）' }
      }
      const status = Number(res && res.status != null ? res.status : (res && res.ok === false ? 0 : 200))
      if (RISK_HTTP_STATUS.includes(status)) {
        await cancelBody(res && res.body)
        pauseForRisk({ status, url: current }, O)
        const st2 = getBiliPauseState(O)
        const reason = st2.reason || `HTTP_${status}`
        return { ok: false, paused: true, reason, 说: pauseText(reason) }
      }
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = getHeader(res, 'location')
        await cancelBody(res && res.body)
        if (!location) return { ok: false, reason: 'redirect_without_location', 说: '视频流重定向缺少地址' }
        let next
        try {
          next = new URL(String(location), current).href
        } catch {
          return { ok: false, reason: 'invalid_redirect', 说: '视频流重定向地址无效' }
        }
        if (!isAllowedBiliUrl(next)) return { ok: false, reason: 'redirect_not_allowed', 说: '视频流重定向到了不允许的地址' }
        hops += 1
        if (hops > 3) return { ok: false, reason: 'too_many_redirects', 说: '视频流重定向次数过多' }
        current = next
        res = null
        continue
      }
      break
    }

    const status = Number(res && res.status != null ? res.status : (res && res.ok === false ? 0 : 200))
    if (status !== 200 && status !== 206) {
      await cancelBody(res && res.body)
      return { ok: false, reason: `http_${status}`, 说: `下载视频流失败（HTTP ${status}）` }
    }
    const clRaw = getHeader(res, 'content-length')
    const declared = clRaw == null || clRaw === '' ? NaN : Number(clRaw)
    if (Number.isFinite(declared) && declared > cap) {
      await cancelBody(res && res.body)
      return { ok: false, reason: 'too_large', 说: `视频流超过 ${Math.round((cap / 1024 / 1024) * 10) / 10}MiB 上限` }
    }

    body = res && res.body != null ? res.body : null
    let fd = -1
    let created = false
    let total = 0
    let written = 0
    const writeChunk = (chunk) => {
      if (chunk == null) return
      const buf = toBufferChunk(chunk)
      if (!buf || !buf.length) return
      if (total + buf.length > cap) {
        const err = new Error('MEDIA_TOO_LARGE')
        err.code = 'MEDIA_TOO_LARGE'
        throw err
      }
      if (fd < 0) {
        mkdirSync(dirname(out), { recursive: true })
        fd = openSync(out, 'w')
        created = true
      }
      let offset = 0
      while (offset < buf.length) {
        offset += writeSync(fd, buf, offset, buf.length - offset)
      }
      total += buf.length
      written += buf.length
    }
    try {
      if (body == null) {
        if (typeof res.arrayBuffer === 'function') {
          const ab = await res.arrayBuffer()
          if (ab && ab.byteLength) writeChunk(ab)
        } else if (typeof res.text === 'function') {
          const text = await res.text()
          if (text) writeChunk(text)
        }
      } else if (typeof body === 'string' || Buffer.isBuffer(body) || ArrayBuffer.isView(body) || body instanceof ArrayBuffer) {
        writeChunk(body)
      } else if (typeof body.getReader === 'function') {
        const reader = body.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value != null) writeChunk(value)
          }
        } catch (error) {
          try {
            await reader.cancel(error)
          } catch {}
          throw error
        } finally {
          try {
            reader.releaseLock()
          } catch {}
        }
      } else if (typeof body[Symbol.asyncIterator] === 'function' || typeof body[Symbol.iterator] === 'function') {
        for await (const chunk of body) {
          if (chunk != null) writeChunk(chunk)
        }
      } else {
        throw Object.assign(new Error('unsupported body'), { code: 'UNSUPPORTED_BODY' })
      }
      if (fd < 0) {
        mkdirSync(dirname(out), { recursive: true })
        fd = openSync(out, 'w')
        created = true
      }
      closeSync(fd)
      fd = -1
      return { ok: true, path: out, bytes: written, contentType: getHeader(res, 'content-type') || '' }
    } catch (error) {
      if (fd >= 0) {
        try {
          closeSync(fd)
        } catch {}
        fd = -1
      }
      await cancelBody(body)
      if (created) safeUnlink(out)
      if (error && error.code === 'MEDIA_TOO_LARGE') {
        return { ok: false, reason: 'too_large', 说: `视频流超过 ${Math.round((cap / 1024 / 1024) * 10) / 10}MiB 上限` }
      }
      if (timedOut || isTimeoutError(error)) return { ok: false, reason: 'timeout', 说: '下载视频流超时' }
      return { ok: false, reason: 'download_failed', 说: '下载视频流失败（传输中断）' }
    }
  } finally {
    clearTimeout(timer)
  }
}

// ======================================================================
// 16. 观影缓存（cache/<bvid>_p<page>_<detail>.json）
// ======================================================================

const CACHE_FILE_RE = /^(BV[0-9A-Za-z]{10})_p(\d+)_(standard|detailed)\.json$/

function validCacheKey(bvid, page, detail) {
  const bv = typeof bvid === 'string' ? bvid : ''
  const pg = Number(page)
  return BV_RE.test(bv) && Number.isInteger(pg) && pg >= 1 && (detail === 'standard' || detail === 'detailed')
}

function cacheFilePath(bvid, page, detail, opts = {}) {
  return join(cacheDirOf(opts), `${bvid}_p${Number(page)}_${detail}.json`)
}

/** 读取观影缓存；默认 TTL 24h，过期文件惰性删除。非法 key 返回 {hit:false}。 */
export function readBiliCache(bvid, page, detail, opts = {}) {
  if (!validCacheKey(bvid, page, detail)) return { hit: false, reason: 'invalid_key' }
  const file = cacheFilePath(bvid, page, detail, opts)
  if (!existsSync(file)) return { hit: false, path: file }
  let record
  try {
    record = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return { hit: false, reason: 'corrupt', path: file }
  }
  const cachedAt = Number(record && record.cachedAt)
  if (
    !record || typeof record !== 'object'
    || record.bvid !== bvid
    || Number(record.page) !== Number(page)
    || record.detail !== detail
    || !Number.isFinite(cachedAt)
  ) {
    return { hit: false, reason: 'corrupt', path: file }
  }
  const now = nowMs(opts)
  const rawTtl = Number(opts.ttlMs)
  const ttl = Number.isFinite(rawTtl) && rawTtl >= 0 ? rawTtl : DEFAULT_CACHE_TTL_MS
  const ageMs = Math.max(0, now - cachedAt)
  if (now - cachedAt > ttl) {
    safeUnlink(file)
    return { hit: false, expired: true, cachedAt, ageMs, path: file }
  }
  return { hit: true, data: record.data, cachedAt, ageMs, path: file }
}

/** 写入观影缓存（原子写），并按 cachedAt 保留最新 maxEntries（默认 100）条、删除其余旧文件。 */
export function writeBiliCache(bvid, page, detail, data, opts = {}) {
  if (!validCacheKey(bvid, page, detail)) return { ok: false, reason: 'invalid_key', pruned: 0 }
  const dir = cacheDirOf(opts)
  const file = join(dir, `${bvid}_p${Number(page)}_${detail}.json`)
  const now = nowMs(opts)
  const record = { version: 1, bvid, page: Number(page), detail, cachedAt: now, data }
  try {
    atomicWriteJson(file, record)
  } catch (error) {
    return { ok: false, reason: 'write_failed', error: safeErrorMessage(error), pruned: 0 }
  }
  let pruned = 0
  try {
    const rawMax = Number(opts.maxEntries)
    const max = Number.isFinite(rawMax) && rawMax >= 0 ? Math.floor(rawMax) : DEFAULT_CACHE_MAX_ENTRIES
    const entries = []
    let names = []
    try {
      names = readdirSync(dir)
    } catch {
      names = []
    }
    for (const name of names) {
      if (!CACHE_FILE_RE.test(name) || name.endsWith('.tmp')) continue
      const full = join(dir, name)
      let cachedAt = NaN
      try {
        const rec = JSON.parse(readFileSync(full, 'utf8'))
        cachedAt = Number(rec && rec.cachedAt)
      } catch {}
      if (!Number.isFinite(cachedAt)) {
        try {
          cachedAt = statSync(full).mtimeMs
        } catch {
          cachedAt = 0
        }
      }
      entries.push({ name, full, cachedAt })
    }
    entries.sort((a, b) => (b.cachedAt - a.cachedAt) || a.name.localeCompare(b.name))
    for (const item of entries.slice(max)) {
      if (item.full === file) continue
      safeUnlink(item.full)
      pruned += 1
    }
  } catch {}
  return { ok: true, path: file, pruned }
}

// ======================================================================
// 17. 近期视频轻缓存（tmp/recent-videos.json，15 分钟，最多 3 个）
// ======================================================================

function isPathInsideDir(child, dir) {
  try {
    const base = resolve(dir)
    const target = resolve(String(child || ''))
    const rel = relative(base, target)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
    if (existsSync(base) && existsSync(target)) {
      try {
        const realBase = realpathSync(base)
        const realTarget = realpathSync(target)
        const realRel = relative(realBase, realTarget)
        if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) return false
      } catch {}
    }
    return true
  } catch {
    return false
  }
}

function isAllowedRecentMedia(filePath, tmpDir) {
  try {
    if (typeof filePath !== 'string' || !filePath.trim()) return false
    if (!isPathInsideDir(filePath, tmpDir)) return false
    if (!RECENT_MEDIA_EXTS.has(extname(filePath).toLowerCase())) return false
    const st = statSync(filePath)
    return st.isFile()
  } catch {
    return false
  }
}

function safeUnlinkInTmp(filePath, tmpDir) {
  try {
    if (typeof filePath !== 'string') return
    if (!isPathInsideDir(filePath, tmpDir)) return
    if (!RECENT_MEDIA_EXTS.has(extname(filePath).toLowerCase())) return
    if (existsSync(filePath)) unlinkSync(filePath)
  } catch {}
}

function recentStorePath(paths) {
  return join(paths.tmpDir, 'recent-videos.json')
}

function readRecentStore(storePath) {
  try {
    if (!existsSync(storePath)) return []
    const j = JSON.parse(readFileSync(storePath, 'utf8'))
    const list = Array.isArray(j) ? j : (j && Array.isArray(j.entries) ? j.entries : [])
    return list.filter((e) => e && typeof e === 'object')
  } catch {
    return []
  }
}

function writeRecentStore(storePath, entries) {
  try {
    atomicWriteJson(storePath, { version: 1, updatedAt: Date.now(), entries })
    return true
  } catch {
    return false
  }
}

function recentLimits(opts = {}) {
  const ttlRaw = Number(opts.recentTtlMs ?? opts.ttlMs)
  const maxRaw = Number(opts.recentMax ?? opts.maxEntries)
  const ttlMs = Number.isFinite(ttlRaw) && ttlRaw >= 0 ? ttlRaw : DEFAULT_RECENT_TTL_MS
  const max = Number.isFinite(maxRaw) && maxRaw >= 1 ? Math.floor(maxRaw) : DEFAULT_RECENT_MAX
  return { ttlMs, max }
}

/** 记录近期下载的视频（tmp 内已存在的 .mp4/.flv 等）；TTL 15 分钟、最多 3 个，自动清理过期文件。 */
export async function rememberRecentBiliVideo({ bvid, page, path, duration } = {}, opts = {}) {
  try {
    const paths = resolveBiliPaths(opts)
    const now = nowMs(opts)
    const { ttlMs, max } = recentLimits(opts)
    const storePath = recentStorePath(paths)
    const bv = String(bvid || '').trim()
    const pg = Number(page)
    const pageNum = Number.isInteger(pg) && pg >= 1 ? pg : 1
    const entries = readRecentStore(storePath)
    const kept = []
    for (const e of entries) {
      const at = Number(e.at)
      if (!Number.isFinite(at)) continue
      const age = now - at
      const expired = age > ttlMs || age < -60000
      if (expired || !isAllowedRecentMedia(e.path, paths.tmpDir)) {
        safeUnlinkInTmp(e.path, paths.tmpDir)
        continue
      }
      if (String(e.bvid || '') === bv && Number(e.page) === pageNum) {
        if (e.path !== path) safeUnlinkInTmp(e.path, paths.tmpDir)
        continue
      }
      kept.push({ bvid: String(e.bvid || ''), page: Number(e.page) || 1, path: e.path, duration: Number(e.duration) || 0, at })
    }
    if (!bv || !isAllowedRecentMedia(path, paths.tmpDir)) {
      writeRecentStore(storePath, kept)
      return { ok: false, reason: 'invalid_media_path', count: kept.length }
    }
    const entry = {
      bvid: bv,
      page: pageNum,
      path: String(path),
      duration: Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : 0,
      at: now,
    }
    kept.unshift(entry)
    kept.sort((a, b) => b.at - a.at)
    const dropped = kept.slice(max)
    const finalList = kept.slice(0, max)
    for (const d of dropped) {
      if (!finalList.some((k) => k.path === d.path)) safeUnlinkInTmp(d.path, paths.tmpDir)
    }
    writeRecentStore(storePath, finalList)
    return { ok: true, count: finalList.length, bvid: bv, page: pageNum, path: entry.path, duration: entry.duration, at: now }
  } catch {
    return { ok: false, reason: 'remember_failed' }
  }
}

/** 查找近期下载的视频（15 分钟内、tmp 内仍存在的媒体文件）；返回 {hit,path,duration,ageMs} 或 {hit:false}。 */
export async function findRecentBiliVideo({ bvid, page } = {}, opts = {}) {
  try {
    const paths = resolveBiliPaths(opts)
    const now = nowMs(opts)
    const { ttlMs, max } = recentLimits(opts)
    const storePath = recentStorePath(paths)
    if (!existsSync(storePath)) return { hit: false }
    const entries = readRecentStore(storePath)
    const bv = String(bvid || '').trim()
    const pgRaw = Number(page)
    const pg = Number.isInteger(pgRaw) && pgRaw >= 1 ? pgRaw : 1
    let changed = false
    const kept = []
    for (const e of entries) {
      const at = Number(e.at)
      if (!Number.isFinite(at)) {
        changed = true
        continue
      }
      const age = now - at
      const expired = age > ttlMs || age < -60000
      if (expired || !isAllowedRecentMedia(e.path, paths.tmpDir)) {
        changed = true
        safeUnlinkInTmp(e.path, paths.tmpDir)
        continue
      }
      kept.push({ bvid: String(e.bvid || ''), page: Number(e.page) || 1, path: e.path, duration: Number(e.duration) || 0, at })
    }
    kept.sort((a, b) => b.at - a.at)
    if (kept.length > max) {
      changed = true
      for (const d of kept.slice(max)) safeUnlinkInTmp(d.path, paths.tmpDir)
      kept.length = max
    }
    if (changed) writeRecentStore(storePath, kept)
    const hit = kept.find((e) => e.bvid === bv && e.page === pg)
    if (!hit) return { hit: false }
    return { hit: true, path: hit.path, duration: hit.duration, ageMs: Math.max(0, now - hit.at) }
  } catch {
    return { hit: false }
  }
}

// ======================================================================
// 18. 抽帧规划（与 bridge/wx_bili_frames.py 的 plan 规则一致）
// ======================================================================

function clampFrameMax(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return 36
  return Math.min(54, Math.max(9, Math.floor(n)))
}

/**
 * 时长分档 + 抽帧目标数规划：
 *   ≤60s short、≤300s medium、否则 long；standard base=9/18/27；
 *   detailed：short=clamp(ceil(d/4),12,16)（d<=0 用 12）、medium=27、long=maxFrames>36?min(maxFrames,45):36；
 *   target=min(base,maxFrames)（至少 1）；grids=ceil(target/9)。
 */
export function resolveBiliFramePlan(durationSec, detail = 'detailed', maxFrames = 36) {
  const maxF = clampFrameMax(maxFrames)
  const det = detail === 'standard' ? 'standard' : 'detailed'
  const durRaw = Number(durationSec)
  const dur = Number.isFinite(durRaw) && durRaw > 0 ? durRaw : 0
  const tier = dur <= 60 ? 'short' : dur <= 300 ? 'medium' : 'long'
  let base
  if (det === 'standard') {
    base = tier === 'short' ? 9 : tier === 'medium' ? 18 : 27
  } else if (tier === 'short') {
    base = dur <= 0 ? 12 : Math.min(16, Math.max(12, Math.ceil(dur / 4)))
  } else if (tier === 'medium') {
    base = 27
  } else {
    base = maxF > 36 ? Math.min(maxF, 45) : 36
  }
  const target = Math.max(1, Math.min(base, maxF))
  return { tier, detail: det, maxFrames: maxF, base, target, grids: Math.ceil(target / 9) }
}

/** 仅返回 resolveBiliFramePlan(...).target。 */
export function resolveBiliTargetFrames(durationSec, detail = 'detailed', maxFrames = 36) {
  return resolveBiliFramePlan(durationSec, detail, maxFrames).target
}
