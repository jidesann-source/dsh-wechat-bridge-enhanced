// DSH「通到微信」· 网页版 Gemini 生图 CDP 驱动与单飞队列模块
//
// 零第三方依赖：仅使用 Node v26 内建 fetch / WebSocket 与 node:* 标准库。
//
// 核心约束：
//   1. 严格单飞（并发 = 1）：同一时刻只有一个生图任务操作专用 Chrome 标签页。
//   2. 严禁绕过验证码：检测到 accounts.google.com / 登录按钮 / reCAPTCHA / 验证挑战时，
//      立即抛 AUTH_OR_CAPTCHA_REQUIRED，暂停队列并回调告警，等待主人人工处理后手动恢复。
//   3. 网页端明确拒画（WEB_REFUSED）严禁自动重试，避免连续撞 Google 主号风控。
//   4. 每次生图强制打开 https://gemini.google.com/app 新对话，防止上下文串图。
//   5. 成图提取首选 Canvas DataURL（实测 2048x2048 成功），备选 CDP 下载完整尺寸按钮。

import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync, rmSync, openSync, readSync, closeSync } from 'node:fs'
import { join, extname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { normalizeDrawCdpUrl, normalizeDrawModelMode } from './draw_audit.js'

const GEMINI_APP_URL = 'https://gemini.google.com/app'
const MODE_OPTION_SELECTORS = Object.freeze({
  fast: '[data-test-id="bard-mode-option-56fdd199312815e2"]',
  auto: '[data-test-id="bard-mode-option-8c46e95b1a07cecc"]',
  pro: '[data-test-id="bard-mode-option-e6fa609c3fa255c0"]',
})

const COMMON_CHROME_PATHS_WIN = Object.freeze([
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
].filter(Boolean))

export class DrawWebError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, any>} [meta]
   */
  constructor(code, message, meta = {}) {
    super(String(message || code))
    this.name = 'DrawWebError'
    this.code = String(code || 'DRAW_ERROR')
    this.meta = meta && typeof meta === 'object' ? meta : {}
  }
}

const sleep = (ms) => new Promise((resolve) => {
  const t = setTimeout(resolve, Math.max(0, Number(ms) || 0))
  if (t && typeof t.unref === 'function') t.unref()
})

const POLL_CDP_TIMEOUT_RETRIES = 2

async function evaluatePollWithRetry(cdp, expression, timeoutMs = 10_000, maxRetries = POLL_CDP_TIMEOUT_RETRIES) {
  let retries = 0
  for (;;) {
    try {
      return await cdp.evaluate(expression, { timeoutMs })
    } catch (err) {
      if (err && err.code === 'CDP_TIMEOUT' && retries < maxRetries) {
        retries += 1
        continue
      }
      throw err
    }
  }
}

function readFileHeadBytes(filePath, maxBytes = 16) {
  let fd = null
  try {
    fd = openSync(filePath, 'r')
    const buf = Buffer.alloc(Math.max(1, Number(maxBytes) || 16))
    const n = readSync(fd, buf, 0, buf.length, 0)
    return n > 0 ? buf.subarray(0, n) : Buffer.alloc(0)
  } catch {
    return Buffer.alloc(0)
  } finally {
    try { if (fd != null) closeSync(fd) } catch {}
  }
}

async function resetDownloadBehavior(cdp) {
  try { await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' }, 10_000) } catch {}
  try { await cdp.send('Page.setDownloadBehavior', { behavior: 'default' }, 10_000) } catch {}
}

const makeId = () => randomBytes(4).toString('hex')

/** 探测本机 Chrome 可执行路径（仅当配置留空时调用）。 */
export function resolveChromeBinary(configuredPath = '', existsImpl = existsSync) {
  const explicit = String(configuredPath || '').trim()
  if (explicit) return explicit
  for (const p of COMMON_CHROME_PATHS_WIN) {
    try {
      if (existsImpl(p)) return p
    } catch {}
  }
  return ''
}

/**
 * 以独立进程（detached: true + unref）拉起专用 Chrome 实例。
 * 注意：不绑定宿主生命周期，宿主退出不会连杀专用 Chrome；
 * 生产环境亦推荐通过独立快捷方式/计划任务常驻。
 */
export function launchDedicatedChrome({
  chromePath = '',
  userDataDir = '',
  cdpPort = 9224,
  startUrl = GEMINI_APP_URL,
  bounds = null,
  spawnImpl = spawn,
  existsImpl = existsSync,
} = {}) {
  const bin = resolveChromeBinary(chromePath, existsImpl)
  if (!bin) {
    return { ok: false, code: 'CHROME_NOT_FOUND', message: '未找到本机 Chrome，请在设置里填写画图Chrome路径' }
  }
  const dir = String(userDataDir || '').trim()
  if (!dir) {
    return { ok: false, code: 'MISSING_PROFILE_DIR', message: '缺少画图Chrome用户目录' }
  }
  const port = Number(cdpPort)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, code: 'INVALID_PORT', message: 'CDP 端口不合法' }
  }
  try {
    mkdirSync(dir, { recursive: true })
  } catch (err) {
    return { ok: false, code: 'MKDIR_FAILED', message: `无法创建 Chrome 用户目录：${err.message}` }
  }
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${dir}`,
    '--no-first-run',
    '--no-default-browser-check',
  ]
  const hasBounds = bounds && typeof bounds === 'object'
    && ['left', 'top', 'width', 'height'].every((k) => Number.isFinite(Number(bounds[k])))
    && Number(bounds.width) >= 300 && Number(bounds.height) >= 300
  if (hasBounds) {
    args.push(`--window-position=${Math.round(Number(bounds.left))},${Math.round(Number(bounds.top))}`)
    args.push(`--window-size=${Math.round(Number(bounds.width))},${Math.round(Number(bounds.height))}`)
  }
  args.push(startUrl)
  try {
    const child = spawnImpl(bin, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    })
    if (child && typeof child.unref === 'function') child.unref()
    return { ok: true, pid: child && child.pid ? child.pid : 0, bin, port, userDataDir: dir }
  } catch (err) {
    return { ok: false, code: 'LAUNCH_FAILED', message: `启动 Chrome 失败：${err.message}` }
  }
}

/** 校验窗口矩形：left/top/width/height 均为有限数字且宽高 >= 300。 */
function normalizeWindowBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null
  const left = Number(bounds.left)
  const top = Number(bounds.top)
  const width = Number(bounds.width)
  const height = Number(bounds.height)
  if (![left, top, width, height].every(Number.isFinite)) return null
  if (width < 300 || height < 300) return null
  return { left, top, width, height }
}

/**
 * 通过 CDP 把浏览器窗口停靠到指定矩形（纯 CDP 辅助函数，绝不抛错影响画图）。
 * @param {CdpClient} cdp 已连接的 CDP 客户端
 * @param {{left:number, top:number, width:number, height:number}} bounds
 * @param {string} [targetId]
 * @returns {Promise<{ok:boolean, reason?:string, skipped?:boolean}>}
 */
export async function parkBrowserWindow(cdp, bounds, targetId = '') {
  try {
    const rect = normalizeWindowBounds(bounds)
    if (!rect) return { ok: false, reason: '窗口矩形不合法' }
    if (!cdp || typeof cdp.send !== 'function') return { ok: false, reason: '缺少 CDP 客户端' }

    let tid = String(targetId || '').trim()
    if (!tid) {
      const targetsRes = await cdp.send('Target.getTargets', {}, 8000)
      const infos = Array.isArray(targetsRes && targetsRes.targetInfos) ? targetsRes.targetInfos : []
      const page = infos.find((t) => t && t.type === 'page')
      tid = String((page && page.targetId) || '').trim()
    }
    if (!tid) return { ok: false, reason: '未找到可用页面目标' }

    const winRes = await cdp.send('Browser.getWindowForTarget', { targetId: tid }, 8000)
    const windowId = winRes && winRes.windowId
    if (windowId == null) return { ok: false, reason: '未取得窗口 ID' }

    let current = null
    try {
      const curRes = await cdp.send('Browser.getWindowBounds', { windowId }, 8000)
      current = curRes && curRes.bounds ? curRes.bounds : null
    } catch {
      current = (winRes && winRes.bounds) || null
    }

    const state = String((current && current.windowState) || 'normal')
    const diff = (a, b) => Math.abs(Number(a) - Number(b))
    const sameRect = current
      && diff(current.left, rect.left) <= 30
      && diff(current.top, rect.top) <= 30
      && diff(current.width, rect.width) <= 30
      && diff(current.height, rect.height) <= 30
    if (state === 'normal' && sameRect) return { ok: true, skipped: true }

    if (state === 'minimized' || state === 'maximized') {
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'normal' },
      }, 8000)
    }
    await cdp.send('Browser.setWindowBounds', {
      windowId,
      bounds: {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    }, 8000)
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err) }
  }
}

/**
 * 把专用 Chrome 的页面窗口移动到指定矩形（通过 CDP HTTP + WebSocket）。
 * @param {{
 *   cdpBaseUrl?: string,
 *   bounds?: {left:number, top:number, width:number, height:number}|null,
 *   fetchImpl?: typeof fetch,
 *   WebSocketImpl?: typeof WebSocket,
 * }} opts
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
export async function moveDrawBrowserWindow({
  cdpBaseUrl = 'http://127.0.0.1:9224',
  bounds = null,
  fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
} = {}) {
  let cdp = null
  try {
    const rect = normalizeWindowBounds(bounds)
    if (!rect) return { ok: false, reason: '窗口矩形不合法' }
    if (typeof fetchImpl !== 'function') return { ok: false, reason: '缺少 fetch 实现' }
    if (typeof WebSocketImpl !== 'function') return { ok: false, reason: '缺少 WebSocket 实现' }

    const base = String(cdpBaseUrl || '').replace(/\/+$/, '')
    const resp = await fetchImpl(`${base}/json`, { signal: AbortSignal.timeout(8000) }).catch(() => null)
    if (!resp || !resp.ok) return { ok: false, reason: '专用 Chrome 未连接' }
    const targets = await resp.json().catch(() => null)
    const pages = (Array.isArray(targets) ? targets : [])
      .filter((t) => t && t.type === 'page' && t.webSocketDebuggerUrl)
    if (pages.length === 0) return { ok: false, reason: '未找到可用页面目标' }
    const preferred = pages.find((t) => /gemini\.google\.com|accounts\.google\.com/i.test(String(t.url || '')))
    const target = preferred || pages[0]

    cdp = new CdpClient(target.webSocketDebuggerUrl, { WebSocketImpl, connectTimeoutMs: 8000 })
    await cdp.connect()
    const r = await parkBrowserWindow(cdp, rect, target.id || '')
    if (r && r.ok) return { ok: true }
    return { ok: false, reason: (r && r.reason) || '调整窗口失败' }
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err) }
  } finally {
    try { if (cdp) cdp.close() } catch {}
  }
}

// ---------- 最小零依赖 CDP WebSocket 客户端 ----------

export class CdpClient {
  /**
   * @param {string} wsUrl
   * @param {{ WebSocketImpl?: typeof WebSocket, connectTimeoutMs?: number }} [opts]
   */
  constructor(wsUrl, { WebSocketImpl = globalThis.WebSocket, connectTimeoutMs = 10000 } = {}) {
    this.wsUrl = String(wsUrl || '').trim()
    this.WebSocketImpl = WebSocketImpl
    this.connectTimeoutMs = Math.max(1000, Number(connectTimeoutMs) || 10000)
    this.ws = null
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    this.closed = false
  }

  async connect() {
    if (!this.wsUrl) throw new DrawWebError('BROWSER_OFFLINE', '缺少 CDP WebSocket 地址')
    if (typeof this.WebSocketImpl !== 'function') {
      throw new DrawWebError('CDP_UNSUPPORTED', '当前 Node 运行时缺少内建 WebSocket')
    }

    await new Promise((resolve, reject) => {
      let settled = false
      const ws = new this.WebSocketImpl(this.wsUrl)
      this.ws = ws

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { ws.close() } catch {}
        reject(new DrawWebError('BROWSER_OFFLINE', '连接 Chrome CDP WebSocket 超时'))
      }, this.connectTimeoutMs)
      if (timer && typeof timer.unref === 'function') timer.unref()

      const done = (fn, arg) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn(arg)
      }

      const onOpen = () => done(resolve)
      const onError = (ev) => {
        const msg = (ev && (ev.message || (ev.error && ev.error.message))) || 'CDP WebSocket 连接失败'
        done(reject, new DrawWebError('BROWSER_OFFLINE', msg))
      }
      const onMessage = (ev) => this._handleMessage(ev && ev.data != null ? ev.data : ev)
      const onClose = () => {
        this.closed = true
        const err = new DrawWebError('BROWSER_OFFLINE', 'Chrome CDP 连接已断开')
        done(reject, err)
        for (const [, entry] of this.pending.entries()) {
          clearTimeout(entry.timer)
          entry.reject(err)
        }
        this.pending.clear()
      }

      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener('open', onOpen)
        ws.addEventListener('error', onError)
        ws.addEventListener('message', onMessage)
        ws.addEventListener('close', onClose)
      } else if (typeof ws.on === 'function') {
        ws.on('open', onOpen)
        ws.on('error', onError)
        ws.on('message', onMessage)
        ws.on('close', onClose)
      } else {
        ws.onopen = onOpen
        ws.onerror = onError
        ws.onmessage = onMessage
        ws.onclose = onClose
      }
    })
    return this
  }

  _handleMessage(raw) {
    let msg = null
    try {
      const str = typeof raw === 'string'
        ? raw
        : (Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || ''))
      msg = JSON.parse(str)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return

    if (typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        entry.reject(new DrawWebError('CDP_COMMAND_FAILED', msg.error.message || JSON.stringify(msg.error)))
      } else {
        entry.resolve(msg.result || {})
      }
      return
    }

    if (typeof msg.method === 'string') {
      const set = this.listeners.get(msg.method)
      if (set) {
        for (const fn of set) {
          try { fn(msg.params || {}) } catch {}
        }
      }
    }
  }

  on(method, fn) {
    const key = String(method || '')
    if (!this.listeners.has(key)) this.listeners.set(key, new Set())
    this.listeners.get(key).add(fn)
    return () => {
      const set = this.listeners.get(key)
      if (set) set.delete(fn)
    }
  }

  send(method, params = {}, timeoutMs = 20000) {
    if (this.closed || !this.ws) {
      return Promise.reject(new DrawWebError('BROWSER_OFFLINE', 'CDP 连接未就绪'))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new DrawWebError('CDP_TIMEOUT', `CDP 指令超时：${method}`))
      }, Math.max(1000, Number(timeoutMs) || 20000))
      if (timer && typeof timer.unref === 'function') timer.unref()

      this.pending.set(id, { resolve, reject, timer })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new DrawWebError('BROWSER_OFFLINE', `CDP 发送失败：${err.message}`))
      }
    })
  }

  /** 在页面上下文执行 JS 表达式并返回反序列化的值。 */
  async evaluate(expression, { awaitPromise = true, timeoutMs = 20000 } = {}) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression: String(expression),
        returnByValue: true,
        awaitPromise: Boolean(awaitPromise),
      },
      timeoutMs,
    )
    if (res && res.exceptionDetails) {
      const desc = (res.exceptionDetails.exception && res.exceptionDetails.exception.description)
        || res.exceptionDetails.text
        || '页面脚本执行异常'
      throw new DrawWebError('PAGE_EVAL_ERROR', desc)
    }
    return res && res.result ? res.result.value : undefined
  }

  close() {
    this.closed = true
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(new DrawWebError('CDP_CLOSED', 'CDP 连接已主动关闭'))
    }
    this.pending.clear()
    this.listeners.clear()
    try {
      if (this.ws && typeof this.ws.close === 'function') this.ws.close()
    } catch {}
    this.ws = null
  }
}

// ---------- CDP HTTP 发现目标页 ----------

async function fetchJsonWithTimeout(url, opts = {}, fetchImpl = globalThis.fetch, timeoutMs = 8000) {
  if (typeof fetchImpl !== 'function') {
    throw new DrawWebError('CDP_UNSUPPORTED', '当前 Node 运行时缺少 fetch')
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), Math.max(1000, Number(timeoutMs) || 8000))
  if (timer && typeof timer.unref === 'function') timer.unref()
  try {
    const resp = await fetchImpl(url, { ...opts, signal: ac.signal })
    if (!resp || !resp.ok) {
      const st = resp ? resp.status : 0
      throw new DrawWebError('BROWSER_OFFLINE', `CDP HTTP ${st || 'ERR'} (${url})`, { status: st })
    }
    return await resp.json()
  } catch (err) {
    if (err instanceof DrawWebError) throw err
    throw new DrawWebError('BROWSER_OFFLINE', `无法连接专用 Chrome (${url})：${err.message}`)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 轻量探测专用 Chrome 的 CDP HTTP 端口是否已就绪（仅查 /json，不建立 WebSocket）。
 * @param {{ cdpBaseUrl?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<boolean>}
 */
export async function probeCdpOnline({
  cdpBaseUrl = 'http://127.0.0.1:9224',
  fetchImpl = globalThis.fetch,
  timeoutMs = 2000,
} = {}) {
  try {
    const base = normalizeDrawCdpUrl(cdpBaseUrl)
    const list = await fetchJsonWithTimeout(`${base}/json`, { method: 'GET' }, fetchImpl, timeoutMs)
    return Array.isArray(list)
  } catch {
    return false
  }
}

/**
 * 查找现有 gemini.google.com 页面目标；若没有则通过 CDP /json/new 新开一个。
 */
export async function resolveGeminiTarget({
  cdpBaseUrl = 'http://127.0.0.1:9224',
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
} = {}) {
  const base = normalizeDrawCdpUrl(cdpBaseUrl)
  const list = await fetchJsonWithTimeout(`${base}/json`, { method: 'GET' }, fetchImpl, timeoutMs)
  const pages = Array.isArray(list) ? list.filter((t) => t && t.type === 'page' && t.webSocketDebuggerUrl) : []
  const hit = pages.find((t) => String(t.url || '').includes('gemini.google.com'))
  if (hit) return hit

  // 未找到 Gemini 标签页，自动新开
  const newUrl = `${base}/json/new?${encodeURIComponent(GEMINI_APP_URL)}`
  try {
    const created = await fetchJsonWithTimeout(newUrl, { method: 'PUT' }, fetchImpl, timeoutMs)
    if (created && created.webSocketDebuggerUrl) return created
  } catch (err) {
    // 部分旧版 Chrome 只接受 GET /json/new
    if (err && err.meta && err.meta.status === 405) {
      const created = await fetchJsonWithTimeout(newUrl, { method: 'GET' }, fetchImpl, timeoutMs)
      if (created && created.webSocketDebuggerUrl) return created
    }
    throw err
  }
  throw new DrawWebError('BROWSER_OFFLINE', '无法在专用 Chrome 中打开 Gemini 页面')
}

// ---------- 页面 DOM 探针与交互脚本（严格基于 2026-12-14 实测选择器）----------

const SCRIPT_INSPECT_PAGE = `(() => {
  const href = String(location.href || '');
  const bodyText = String((document.body && document.body.innerText) || '').slice(0, 4000);
  const hasRecaptcha = Boolean(
    document.querySelector('iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], iframe[src*="challenge"], .g-recaptcha')
  );
  const hasLoginLink = Boolean(
    document.querySelector('a[href*="accounts.google.com/ServiceLogin"], button[data-action="sign in"]')
  );
  const hasInput = Boolean(document.querySelector('div.ql-editor[role="textbox"]'));
  const authUrl = /accounts\\.google\\.com|google\\.com\\/sorry/i.test(href);
  const captchaText = /verify it'?s you|unusual traffic|i'?m not a robot|证明您不是机器人|人机身份验证|异常流量/i.test(bodyText);
  const needAuth = authUrl || hasRecaptcha || captchaText || (!hasInput && hasLoginLink);
  let authReason = '';
  if (authUrl) authReason = '页面跳转到了 Google 登录或验证地址';
  else if (hasRecaptcha || captchaText) authReason = '页面出现了人机验证（reCAPTCHA / 挑战）';
  else if (!hasInput && hasLoginLink) authReason = 'Gemini 页面处于未登录状态';
  return { href, hasInput, needAuth, authReason };
})()`

const SCRIPT_FOCUS_INPUT = `(() => {
  const el = document.querySelector('div.ql-editor[role="textbox"]');
  if (!el) return false;
  el.click();
  el.focus();
  return true;
})()`

const SCRIPT_CLICK_SEND = `(() => {
  const btn = document.querySelector('button[aria-label="发送"], button[aria-label*="Send"]');
  if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
  btn.click();
  return true;
})()`

const SCRIPT_CLICK_STOP = `(() => {
  const btn = document.querySelector('button[aria-label*="停止"], button[aria-label*="Stop"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`

function buildSwitchModeScript(mode) {
  const optSel = MODE_OPTION_SELECTORS[mode]
  if (!optSel) return 'false'
  return `(async () => {
    const menuBtn = document.querySelector('button[data-test-id="bard-mode-menu-button"]');
    if (!menuBtn) return { switched: false, reason: 'no_menu_btn' };
    menuBtn.click();
    await new Promise(r => setTimeout(r, 350));
    const opt = document.querySelector(${JSON.stringify(optSel)});
    if (!opt) {
      document.body.click();
      return { switched: false, reason: 'no_option' };
    }
    opt.click();
    await new Promise(r => setTimeout(r, 300));
    return { switched: true };
  })()`
}

const SCRIPT_SNAPSHOT_IMAGES = `(() => {
  const imgs = Array.from(document.querySelectorAll('generated-image img, .generated-image img, model-response img'));
  return imgs.map(i => String(i.currentSrc || i.src || '')).filter(Boolean);
})()`

function buildUploadPreviewScript(expectedCount) {
  return `(() => {
    const expected = ${JSON.stringify(Math.max(1, Number(expectedCount) || 1))};
    const href = String(location.href || '');
    const bodyText = String((document.body && document.body.innerText) || '').slice(0, 4000);
    const hasRecaptcha = Boolean(
      document.querySelector('iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], iframe[src*="challenge"], .g-recaptcha')
    );
    const hasLoginLink = Boolean(
      document.querySelector('a[href*="accounts.google.com/ServiceLogin"], button[data-action="sign in"]')
    );
    const hasInput = Boolean(document.querySelector('div.ql-editor[role="textbox"]'));
    const authUrl = /accounts\\.google\\.com|google\\.com\\/sorry/i.test(href);
    const captchaText = /verify it'?s you|unusual traffic|i'?m not a robot|证明您不是机器人|人机身份验证|异常流量/i.test(bodyText);
    const needAuth = authUrl || hasRecaptcha || captchaText || (!hasInput && hasLoginLink);
    let authReason = '';
    if (authUrl) authReason = '页面跳转到了 Google 登录或验证地址';
    else if (hasRecaptcha || captchaText) authReason = '页面出现了人机验证（reCAPTCHA / 挑战）';
    else if (!hasInput && hasLoginLink) authReason = 'Gemini 页面处于未登录状态';

    const containers = Array.from(document.querySelectorAll('input-area-v2, .input-area-container, input-container, rich-textarea'));
    const previews = [];
    for (const box of containers) {
      for (const img of Array.from(box.querySelectorAll('img.gem-attachment-style-img, [data-test-id*="image-preview"] img'))) {
        if (!previews.includes(img)) previews.push(img);
      }
    }
    if (!previews.length) {
      for (const img of Array.from(document.querySelectorAll('img.gem-attachment-style-img, [data-test-id*="image-preview"] img'))) {
        if (!previews.includes(img)) previews.push(img);
      }
    }
    const loaded = previews.filter((img) => img.complete && Number(img.naturalWidth || 0) > 0).length;
    // 仅统计输入区容器内的可见进度指示器，避开侧边栏隐藏的「正在加载 Gem 和近期对话」progressbar。
    const spinnerSet = [];
    const spinnerRoots = containers.length ? containers : [document];
    for (const root of spinnerRoots) {
      for (const el of Array.from(root.querySelectorAll('mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"]'))) {
        if (el.offsetParent === null) continue;
        if (!spinnerSet.includes(el)) spinnerSet.push(el);
      }
    }
    const spinning = spinnerSet.length;
    return {
      href,
      needAuth,
      authReason,
      previewCount: previews.length,
      loadedCount: loaded,
      spinning,
      ready: previews.length >= expected && loaded >= expected && spinning === 0,
    };
  })()`
}

function buildPollGenerationScript(knownSrcs) {
  return `(() => {
    const known = new Set(${JSON.stringify(Array.isArray(knownSrcs) ? knownSrcs : [])});
    const href = String(location.href || '');
    const bodyText = String((document.body && document.body.innerText) || '').slice(0, 4000);
    const hasRecaptcha = Boolean(
      document.querySelector('iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], iframe[src*="challenge"]')
    );
    const authUrl = /accounts\\.google\\.com|google\\.com\\/sorry/i.test(href);
    const captchaText = /verify it'?s you|unusual traffic|证明您不是机器人|人机身份验证/i.test(bodyText);
    if (authUrl || hasRecaptcha || captchaText) {
      return { state: 'auth_required', authReason: authUrl ? '跳转登录页' : '出现人机验证' };
    }

    const isGenerating = Boolean(
      document.querySelector('button[aria-label*="停止"], button[aria-label*="Stop"]')
    );
    const imgs = Array.from(document.querySelectorAll('generated-image img, .generated-image img, model-response img'));
    let readyIndex = -1;
    let readyWidth = 0;
    let readyHeight = 0;
    for (let i = imgs.length - 1; i >= 0; i--) {
      const img = imgs[i];
      const src = String(img.currentSrc || img.src || '');
      if (src && known.has(src)) continue;
      if (img.complete && img.naturalWidth >= 256 && img.naturalHeight >= 256) {
        readyIndex = i;
        readyWidth = img.naturalWidth;
        readyHeight = img.naturalHeight;
        break;
      }
    }

    const responses = Array.from(document.querySelectorAll('model-response'));
    const lastResponseText = responses.length
      ? String(responses[responses.length - 1].innerText || '').trim().slice(0, 1200)
      : '';

    const refusedRe = /(?:无法生成|不能生成|无法为你(?:生成|创建|绘制)|无法创建该图片|违反(?:了)?(?:安全|内容)?政策|不能创建这类图片|can'?t generate|cannot generate|unable to generate|cannot create|can'?t create|against (?:my|our) (?:policy|guidelines)|safety guidelines)/i;
    const looksRefused = !isGenerating && readyIndex === -1 && Boolean(lastResponseText) && refusedRe.test(lastResponseText);

    return {
      state: readyIndex >= 0 ? 'image_ready' : (looksRefused ? 'refused' : (isGenerating ? 'generating' : 'waiting')),
      isGenerating,
      readyIndex,
      readyWidth,
      readyHeight,
      lastResponseText: lastResponseText.slice(0, 240),
    };
  })()`
}

function buildCanvasExtractScript(imgIndex) {
  return `(() => {
    const imgs = Array.from(document.querySelectorAll('generated-image img, .generated-image img, model-response img'));
    const img = imgs[${Number(imgIndex)}] || imgs[imgs.length - 1];
    if (!img || !img.complete || img.naturalWidth < 256) {
      return { ok: false, reason: 'image_not_ready' };
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      let dataUrl = canvas.toDataURL('image/png');
      let ext = 'png';
      // 若 PNG DataURL 体积过大（>10MB），改用高质量 JPEG 防止 CDP 帧过重
      if (!dataUrl || dataUrl.length > 14 * 1024 * 1024) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.92);
        ext = 'jpg';
      }
      if (!dataUrl || !dataUrl.startsWith('data:image/')) {
        return { ok: false, reason: 'empty_data_url' };
      }
      return { ok: true, dataUrl, ext, width: canvas.width, height: canvas.height };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  })()`
}

const SCRIPT_CLICK_DOWNLOAD = `(() => {
  const btn = document.querySelector('button[aria-label="下载完整尺寸的图片"], button[aria-label*="Download full size"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`

// ---------- 「制作视频」工具激活与视频取回脚本 ----------

const VIDEO_TOOL_DRAWER_SELECTOR = 'button[aria-label*="上传和工具"], button[aria-label*="工具"], button.toolbox-drawer-button'
const VIDEO_TOOL_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], .mat-mdc-menu-item, button.toolbox-drawer-item-button'
const VIDEO_ACTIVE_CHIP_SELECTOR = '[data-test-id="deselect-drawer-item-gem-button"], button[aria-label*="取消选择“视频”"]'

function buildEnableVideoToolScript() {
  return `(async () => {
    /* dw-video-enable */
    const drawerBtn = document.querySelector(${JSON.stringify(VIDEO_TOOL_DRAWER_SELECTOR)});
    if (!drawerBtn) return { clicked: false, reason: 'no_drawer' };
    drawerBtn.click();
    await new Promise(r => setTimeout(r, 350));
    const items = Array.from(document.querySelectorAll(${JSON.stringify(VIDEO_TOOL_ITEM_SELECTOR)}));
    const isVideoItem = (el) => {
      const text = String((el.innerText || el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
      return text.includes('制作视频') || /create video/i.test(text);
    };
    const target = items.find(isVideoItem);
    if (!target) {
      try { document.body.click(); } catch {}
      return { clicked: false, reason: 'not_found' };
    }
    const disabled = Boolean(target.disabled)
      || target.getAttribute('aria-disabled') === 'true'
      || target.classList.contains('mat-mdc-menu-item-disabled');
    if (disabled) {
      try { document.body.click(); } catch {}
      return { clicked: false, reason: 'disabled' };
    }
    target.click();
    return { clicked: true };
  })()`
}

const SCRIPT_CHECK_VIDEO_CHIP = `(() => {
  /* dw-video-chip */
  return Boolean(document.querySelector(${JSON.stringify(VIDEO_ACTIVE_CHIP_SELECTOR)}));
})()`

const SCRIPT_SNAPSHOT_VIDEOS = `(() => {
  /* dw-video-snapshot */
  return Array.from(document.querySelectorAll('video'))
    .map(v => String(v.currentSrc || v.src || ''))
    .filter(Boolean);
})()`

export function buildPollVideoGenerationScript(knownVideoSrcs) {
  return `(() => {
    /* dw-video-poll */
    const known = new Set(${JSON.stringify(Array.isArray(knownVideoSrcs) ? knownVideoSrcs : [])});
    const href = String(location.href || '');
    const bodyText = String((document.body && document.body.innerText) || '').slice(0, 4000);
    const hasRecaptcha = Boolean(
      document.querySelector('iframe[src*="recaptcha"], iframe[title*="reCAPTCHA"], iframe[src*="challenge"]')
    );
    const authUrl = /accounts\\.google\\.com|google\\.com\\/sorry/i.test(href);
    const captchaText = /verify it'?s you|unusual traffic|证明您不是机器人|人机身份验证|异常流量/i.test(bodyText);
    if (authUrl || hasRecaptcha || captchaText) {
      return { state: 'auth_required', authReason: authUrl ? '跳转登录页' : '出现人机验证' };
    }

    const isGenerating = Boolean(
      document.querySelector('button[aria-label*="停止"], button[aria-label*="Stop"]')
    );
    const videos = Array.from(document.querySelectorAll('generated-video video, video-player video, model-response video, video'));
    let readyVideo = null;
    for (let i = videos.length - 1; i >= 0; i--) {
      const v = videos[i];
      const src = String(v.currentSrc || v.src || (v.querySelector('source') && v.querySelector('source').src) || '').trim();
      if (!src || known.has(src)) continue;
      const w = Number(v.videoWidth || 0);
      const h = Number(v.videoHeight || 0);
      const rawDur = Number(v.duration);
      const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
      // Gemini 网页版 <generated-video> 内的 <video> 默认不预加载元信息，生成完成时常见 readyState=0 / videoWidth=0；
      // 只要位于成品视频容器内或 src 指向有效视频地址（download/mp4/blob），即可直接进入 fetch/下载提取。
      const inGeneratedBox = Boolean(typeof v.closest === 'function' && v.closest('generated-video, video-player, model-response'));
      const hasVideoUrl = /^(?:blob:|https?:\\/\\/)/i.test(src) && (inGeneratedBox || /(?:filename=video\\.|\\.mp4|\\.webm|\\/download\\b)/i.test(src));
      const ready = Number(v.readyState || 0) >= 1 || w > 0 || dur > 0 || hasVideoUrl;
      if (ready) {
        readyVideo = { src, width: w, height: h, duration: dur };
        break;
      }
    }

    const responses = Array.from(document.querySelectorAll('model-response'));
    const rawResponseText = responses.length
      ? String(responses[responses.length - 1].innerText || '').trim().slice(0, 1200)
      : '';
    // 剥离“Gemini 说 / Gemini said”固定前缀，避免视频无配文时把占位标题误判成“仅文字回复”
    const lastResponseText = rawResponseText.replace(/^(?:Gemini\\s*说|Gemini\\s*said)\\s*[:：]?\\s*/i, '').trim();

    const videoRefusedRe = /(?:无法生成视频|视频生成[^。\\n]{0,24}上限|达到[^。\\n]{0,12}上限|reached\\s+(?:the\\s+)?(?:daily\\s+)?limit|video\\s*(?:generation\\s*)?quota|无法生成|不能生成|无法为你(?:生成|创建|绘制)|无法创建该视频|违反(?:了)?(?:安全|内容)?政策|不能创建这类(?:图片|视频)|can'?t generate|cannot generate|unable to generate|cannot create|can'?t create|against (?:my|our) (?:policy|guidelines)|safety guidelines)/i;
    const looksRefused = !isGenerating && !readyVideo && Boolean(lastResponseText) && videoRefusedRe.test(lastResponseText);

    return {
      state: readyVideo ? 'video_ready' : (looksRefused ? 'refused' : (isGenerating ? 'generating' : 'waiting')),
      isGenerating,
      videoSrc: readyVideo ? readyVideo.src : '',
      videoWidth: readyVideo ? readyVideo.width : 0,
      videoHeight: readyVideo ? readyVideo.height : 0,
      videoDuration: readyVideo ? readyVideo.duration : 0,
      lastResponseText: lastResponseText.slice(0, 240),
    };
  })()`
}

function buildVideoFetchScript(src) {
  return `(async () => {
    /* dw-video-fetch */
    const src = ${JSON.stringify(String(src || ''))};
    if (!src) return { ok: false, reason: 'empty_src' };
    const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
    try {
      const resp = await fetch(src, { credentials: 'include' });
      if (!resp || !resp.ok) return { ok: false, status: resp ? resp.status : 0 };
      const contentLength = resp.headers && typeof resp.headers.get === 'function'
        ? Number(resp.headers.get('content-length') || 0)
        : 0;
      if (Number.isFinite(contentLength) && contentLength > MAX_VIDEO_BYTES) {
        return { ok: false, reason: 'too_large' };
      }
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!bytes.length) return { ok: false, reason: 'empty_body' };
      if (bytes.length > MAX_VIDEO_BYTES) return { ok: false, reason: 'too_large' };
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      const contentType = resp.headers && typeof resp.headers.get === 'function'
        ? String(resp.headers.get('content-type') || '')
        : '';
      return { ok: true, base64: btoa(bin), contentType };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  })()`
}

const SCRIPT_CLICK_VIDEO_DOWNLOAD = `(() => {
  /* dw-video-download-click */
  const btn = document.querySelector('generated-video button[aria-label*="下载"], video-player button[aria-label*="下载"], button[aria-label="下载视频"], button[aria-label*="下载"], button[data-test-id*="download"], a[download]');
  if (!btn) return false;
  btn.click();
  return true;
})()`

// ---------- 落盘与旧图清理 ----------

function formatFileStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** 原子写入图片字节到出站目录。 */
export function saveDrawImageBuffer(outDir, buf, ext = 'png') {
  const safeExt = ext === 'jpg' || ext === 'jpeg' || ext === 'webp' ? ext : 'png'
  mkdirSync(outDir, { recursive: true })
  const fileName = `draw-${formatFileStamp()}-${makeId()}.${safeExt}`
  const targetPath = join(outDir, fileName)
  const tmpPath = `${targetPath}.${process.pid}.tmp`
  writeFileSync(tmpPath, buf)
  try {
    renameSync(tmpPath, targetPath)
  } catch {
    writeFileSync(targetPath, buf)
    try { if (existsSync(tmpPath)) unlinkSync(tmpPath) } catch {}
  }
  return targetPath
}

/** 原子写入视频字节到出站目录（wx-draw-<ts>-<rand>.mp4/.webm）。 */
export function saveDrawVideoBuffer(outDir, buf, ext = 'mp4') {
  const safeExt = ext === 'webm' ? 'webm' : 'mp4'
  mkdirSync(outDir, { recursive: true })
  const fileName = `wx-draw-${formatFileStamp()}-${makeId()}.${safeExt}`
  const targetPath = join(outDir, fileName)
  const tmpPath = `${targetPath}.${process.pid}.tmp`
  writeFileSync(tmpPath, buf)
  try {
    renameSync(tmpPath, targetPath)
  } catch {
    writeFileSync(targetPath, buf)
    try { if (existsSync(tmpPath)) unlinkSync(tmpPath) } catch {}
  }
  return targetPath
}

/** 校验视频魔数：MP4（偏移 4 处 ftyp）或 WebM（1A 45 DF A3），返回扩展名或 null。 */
export function detectVideoMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return { ext: 'mp4' }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return { ext: 'webm' }
  return null
}

/** 清理过旧或超量的画图出站文件，防止磁盘膨胀。 */
export function pruneDrawOutboundFiles(outDir, { maxFiles = 60, maxAgeMs = 24 * 3600_000, nowMs = Date.now() } = {}) {
  if (!outDir || !existsSync(outDir)) return 0
  let deleted = 0
  try {
    const entries = readdirSync(outDir)
      .filter((name) => /^(?:wx-)?draw-.*\.(?:png|jpe?g|webp|mp4|webm)$/i.test(name))
      .map((name) => {
        const full = join(outDir, name)
        try {
          const st = statSync(full)
          return { full, mtimeMs: st.mtimeMs || 0 }
        } catch {
          return null
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)

    for (let i = 0; i < entries.length; i++) {
      const item = entries[i]
      if (i >= maxFiles || (maxAgeMs > 0 && nowMs - item.mtimeMs > maxAgeMs)) {
        try {
          unlinkSync(item.full)
          deleted += 1
        } catch {}
      }
    }
  } catch {}
  return deleted
}

/** 解码 DataURL 为 Buffer + 扩展名。 */
export function decodeImageDataUrl(dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i)
  if (!m) return null
  const mimeSub = m[1].toLowerCase()
  const ext = mimeSub === 'jpeg' ? 'jpg' : mimeSub
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
  if (!buf.length) return null
  return { buf, ext }
}

// ---------- 浏览器健康检查 ----------

/**
 * 检查专用 Chrome 是否在线，以及当前页面是否处于登录失效/验证码拦截态。
 */
export async function checkDrawBrowserHealth({
  cdpBaseUrl = 'http://127.0.0.1:9224',
  fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = 8000,
} = {}) {
  let target
  try {
    target = await resolveGeminiTarget({ cdpBaseUrl, fetchImpl, timeoutMs })
  } catch (err) {
    return {
      ok: false,
      online: false,
      needAuth: false,
      code: (err && err.code) || 'BROWSER_OFFLINE',
      reason: (err && err.message) || '专用 Chrome 未连接',
    }
  }

  const cdp = new CdpClient(target.webSocketDebuggerUrl, { WebSocketImpl, connectTimeoutMs: timeoutMs })
  try {
    await cdp.connect()
    await cdp.send('Runtime.enable', {}, timeoutMs)
    const info = await cdp.evaluate(SCRIPT_INSPECT_PAGE, { timeoutMs })
    if (info && info.needAuth) {
      return {
        ok: false,
        online: true,
        needAuth: true,
        code: 'AUTH_OR_CAPTCHA_REQUIRED',
        reason: info.authReason || '需要主人人工登录或通过人机验证',
        url: info.href || '',
      }
    }
    return {
      ok: true,
      online: true,
      needAuth: false,
      code: 'OK',
      reason: info && info.hasInput ? '专用 Chrome 在线且 Gemini 已就绪' : '专用 Chrome 在线',
      url: (info && info.href) || target.url || '',
    }
  } catch (err) {
    return {
      ok: false,
      online: false,
      needAuth: false,
      code: (err && err.code) || 'BROWSER_OFFLINE',
      reason: (err && err.message) || 'CDP 检测失败',
    }
  } finally {
    cdp.close()
  }
}

// ---------- 单次生图核心执行（无队列）----------

/**
 * 驱动网页版 Gemini 生成单张图片并落盘到 outDir（向后兼容入口）。
 * 内部委派给 generateGeminiWebMedia({ ...opts, mediaType: 'image' })。
 */
export async function generateGeminiWebImage(opts = {}) {
  return generateGeminiWebMedia({ ...(opts && typeof opts === 'object' ? opts : {}), mediaType: 'image' })
}

/**
 * 驱动网页版 Gemini 生成图片或短视频并落盘到 outDir。
 *
 * @param {{
 *   instruction: string,
 *   outDir: string,
 *   refImagePaths?: string[],
 *   cdpBaseUrl?: string,
 *   modelMode?: 'fast'|'auto'|'pro'|'keep',
 *   timeoutMs?: number,
 *   pollIntervalMs?: number,
 *   fetchImpl?: typeof fetch,
 *   WebSocketImpl?: typeof WebSocket,
 *   logger?: (msg: string) => void,
 *   mediaType?: 'image'|'video',
 * }} opts
 */
export async function generateGeminiWebMedia({
  instruction,
  outDir,
  refImagePaths = [],
  cdpBaseUrl = 'http://127.0.0.1:9224',
  modelMode = 'fast',
  timeoutMs = 90_000,
  pollIntervalMs = 1200,
  fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
  logger = () => {},
  parkBounds = null,
  mediaType = 'image',
} = {}) {
  const startedAt = Date.now()
  const effectiveMediaType = String(mediaType || 'image').trim().toLowerCase() === 'video' ? 'video' : 'image'
  const promptText = String(instruction || '').trim()
  if (!promptText) throw new DrawWebError('INVALID_EMPTY', effectiveMediaType === 'video' ? '生视频指令为空' : '生图指令为空')
  const maxRefs = effectiveMediaType === 'video' ? 3 : 10
  const refFiles = [...new Set(
    (Array.isArray(refImagePaths) ? refImagePaths : [refImagePaths])
      .map((p) => String(p == null ? '' : p).trim())
      .filter((p) => p && existsSync(p)),
  )].slice(0, maxRefs)

  const deadline = startedAt + Math.max(15_000, Number(timeoutMs) || 90_000)
  const target = await resolveGeminiTarget({ cdpBaseUrl, fetchImpl, timeoutMs: 10_000 })
  const cdp = new CdpClient(target.webSocketDebuggerUrl, { WebSocketImpl, connectTimeoutMs: 10_000 })

  try {
    await cdp.connect()
    await cdp.send('Page.enable', {}, 10_000)
    await cdp.send('Runtime.enable', {}, 10_000)

    // 1. 每次生图开新对话防串图
    await cdp.send('Page.navigate', { url: GEMINI_APP_URL }, 15_000)

    // 等待输入框出现或检测到登录/验证码
    const navDeadline = Math.min(deadline, Date.now() + 18_000)
    let pageReady = false
    while (Date.now() < navDeadline) {
      const info = await cdp.evaluate(SCRIPT_INSPECT_PAGE, { timeoutMs: 10_000 })
      if (info && info.needAuth) {
        throw new DrawWebError('AUTH_OR_CAPTCHA_REQUIRED', info.authReason || '需要人工处理登录或验证码')
      }
      if (info && info.hasInput) {
        pageReady = true
        break
      }
      await sleep(500)
    }
    if (!pageReady) {
      throw new DrawWebError('DRAW_TIMEOUT', '等待 Gemini 输入框就绪超时')
    }
    if (parkBounds) {
      try { await parkBrowserWindow(cdp, parkBounds, target.id) } catch {}
    }

    // 2. 可选切换模型模式（fast / auto / pro，失败仅记日志不阻塞）
    const mode = normalizeDrawModelMode(modelMode, 'fast')
    if (mode !== 'keep' && MODE_OPTION_SELECTORS[mode]) {
      try {
        const sw = await cdp.evaluate(buildSwitchModeScript(mode), { timeoutMs: 8000 })
        if (sw && sw.switched) logger(`[wx_draw] 已切换 Gemini 模式：${mode}`)
      } catch {}
    }

    // 2.2 视频模式：点击「上传和工具」→「制作视频」，并确认出现激活芯片
    if (effectiveMediaType === 'video') {
      let enabled = null
      try {
        enabled = await cdp.evaluate(buildEnableVideoToolScript(), { timeoutMs: 12_000 })
      } catch (err) {
        throw new DrawWebError('VIDEO_UNAVAILABLE', `未能激活制作视频工具：${String((err && err.message) || err)}`)
      }
      if (!enabled || !enabled.clicked) {
        throw new DrawWebError('VIDEO_UNAVAILABLE', '当前网页端未找到可用的制作视频入口', {
          reason: (enabled && enabled.reason) || 'unknown',
        })
      }
      const chipDeadline = Math.min(deadline, Date.now() + 5000)
      const chipPollMs = Number(pollIntervalMs) < 200 ? 50 : 150
      let chipReady = false
      while (Date.now() < chipDeadline) {
        const active = await cdp.evaluate(SCRIPT_CHECK_VIDEO_CHIP, { timeoutMs: 5000 })
        if (active) {
          chipReady = true
          break
        }
        await sleep(chipPollMs)
      }
      if (!chipReady) {
        throw new DrawWebError('VIDEO_UNAVAILABLE', '制作视频工具未能确认激活')
      }
      logger('[wx_draw] 已激活「制作视频」工具')
    }

    // 2.5 带参考图生图：通过 CDP 上传参考图并等待页面预览完成（先于成图快照，避免误判）
    if (refFiles.length > 0) {
      await cdp.send('DOM.enable', {}, 10_000)
      // Gemini 页面在 Page.navigate 后输入框虽已出现，Angular 上传框（ng-star-inserted）常晚 300~2000ms 才挂载；
      // 轮询等待 input[type="file"][accept*="image"] 出现，避免刚开新对话瞬间秒抛 UPLOAD_FAILED。
      const inputWaitMs = Math.min(8000, Math.max(300, (Number(pollIntervalMs) || 1200) * 6))
      const inputIntervalMs = Math.min(300, Math.max(40, Number(pollIntervalMs) || 1200))
      const inputDeadline = Math.min(deadline, Date.now() + inputWaitMs)
      let uploadNodeId = 0
      while (Date.now() < inputDeadline) {
        try {
          const doc = await cdp.send('DOM.getDocument', { depth: -1 }, 10_000)
          const rootNodeId = doc && doc.root && doc.root.nodeId
          if (rootNodeId != null) {
            for (const selector of [
              'input[type="file"][accept*="image"]',
              'input[type="file"].hidden-file-input[accept*="image"]',
            ]) {
              const q = await cdp.send('DOM.querySelector', { nodeId: rootNodeId, selector }, 10_000).catch(() => null)
              if (q && q.nodeId) {
                uploadNodeId = q.nodeId
                break
              }
            }
          }
        } catch {}
        if (uploadNodeId) break
        await sleep(inputIntervalMs)
      }
      if (!uploadNodeId) {
        throw new DrawWebError('UPLOAD_FAILED', '未找到网页端图片上传入口')
      }
      await cdp.send('DOM.setFileInputFiles', { nodeId: uploadNodeId, files: refFiles }, 10_000)

      const uploadTimeoutMs = 25_000 + Math.max(0, refFiles.length - 1) * 10_000
      const uploadDeadline = Math.min(deadline, Date.now() + uploadTimeoutMs)
      const previewScript = buildUploadPreviewScript(refFiles.length)
      let uploadReady = false
      let lastUploadState = null
      while (Date.now() < uploadDeadline) {
        const st = await cdp.evaluate(previewScript, { timeoutMs: 10_000 })
        if (st && typeof st === 'object') lastUploadState = st
        if (st && st.needAuth) {
          throw new DrawWebError('AUTH_OR_CAPTCHA_REQUIRED', st.authReason || '上传参考图时遇到登录失效或人机验证')
        }
        if (st && st.ready) {
          uploadReady = true
          break
        }
        await sleep(400)
      }
      if (!uploadReady) {
        const snap = lastUploadState
          ? `，最后状态 preview=${lastUploadState.previewCount}/${refFiles.length}, loaded=${lastUploadState.loadedCount}, spinning=${lastUploadState.spinning}`
          : ''
        throw new DrawWebError('UPLOAD_TIMEOUT', `等待参考图（${refFiles.length} 张）上传预览超时（>${Math.round(uploadTimeoutMs / 1000)}s${snap}）`)
      }
      logger(`[wx_draw] 已上传参考图 ${refFiles.length} 张`)
    }

    // 3. 记录已有图片/视频快照，防误抓旧图旧视频
    const knownSrcs = effectiveMediaType === 'video'
      ? []
      : await cdp.evaluate(SCRIPT_SNAPSHOT_IMAGES, { timeoutMs: 8000 })
    const knownVideoSrcs = effectiveMediaType === 'video'
      ? (await cdp.evaluate(SCRIPT_SNAPSHOT_VIDEOS, { timeoutMs: 8000 }) || [])
      : []

    // 4. 聚焦输入并点击发送
    const focused = await cdp.evaluate(SCRIPT_FOCUS_INPUT, { timeoutMs: 8000 })
    if (!focused) throw new DrawWebError('PAGE_EVAL_ERROR', '未找到 Gemini 输入框')

    await cdp.send('Input.insertText', { text: promptText }, 10_000)
    await sleep(250)

    let sent = await cdp.evaluate(SCRIPT_CLICK_SEND, { timeoutMs: 8000 })
    if (!sent) {
      await sleep(400)
      sent = await cdp.evaluate(SCRIPT_CLICK_SEND, { timeoutMs: 8000 })
    }
    if (!sent) {
      throw new DrawWebError('PAGE_EVAL_ERROR', effectiveMediaType === 'video' ? '发送按钮不可用，未能提交生视频请求' : '发送按钮不可用，未能提交生图请求')
    }

    // 5/6. 轮询等待生成完成并取回文件（严禁拒画重试）
    let result
    if (effectiveMediaType === 'video') {
      let readyVideo = null
      let idleNoVideoSince = 0
      let seenGeneratingVideo = false

      while (Date.now() < deadline) {
        await sleep(Math.max(100, Number(pollIntervalMs) || 1200))
        const poll = await evaluatePollWithRetry(cdp, buildPollVideoGenerationScript(knownVideoSrcs), 10_000)
        if (!poll) continue

        if (poll.state === 'auth_required') {
          throw new DrawWebError('AUTH_OR_CAPTCHA_REQUIRED', poll.authReason || '生视频过程中遇到人机验证或掉登录')
        }

        if (poll.isGenerating) {
          seenGeneratingVideo = true
          idleNoVideoSince = 0
        }

        if (poll.state === 'refused') {
          throw new DrawWebError('WEB_REFUSED', `网页端拒绝生成视频：${poll.lastResponseText || '无详情'}`)
        }

        if (poll.state === 'video_ready') {
          readyVideo = poll
          break
        }

        if (!poll.isGenerating && seenGeneratingVideo && poll.lastResponseText) {
          if (!idleNoVideoSince) idleNoVideoSince = Date.now()
          if (Date.now() - idleNoVideoSince >= 4000) {
            throw new DrawWebError('WEB_REFUSED', `网页端未返回视频（仅文字回复）：${poll.lastResponseText}`)
          }
        }
      }

      if (!readyVideo) {
        try { await cdp.evaluate(SCRIPT_CLICK_STOP, { timeoutMs: 3000 }) } catch {}
        throw new DrawWebError('VIDEO_TIMEOUT', `等待视频生成超时（>${Math.round((Date.now() - startedAt) / 1000)}s）`)
      }

      // 6. 取回视频：优先页面上下文 fetch 转 Base64 并校验魔数，失败兜底 CDP 下载
      let filePath = ''
      let bytes = 0
      let method = 'video_fetch'

      const fetched = await cdp.evaluate(buildVideoFetchScript(readyVideo.videoSrc), { timeoutMs: 60_000 }).catch(() => null)
      if (fetched && fetched.ok && fetched.base64) {
        const buf = Buffer.from(String(fetched.base64).replace(/\s+/g, ''), 'base64')
        const kind = detectVideoMagic(buf)
        if (kind) {
          filePath = saveDrawVideoBuffer(outDir, buf, kind.ext)
          bytes = buf.length
        }
      }

      if (!filePath) {
        method = 'video_download'
        const dlDir = join(outDir, `.dl-${makeId()}`)
        mkdirSync(dlDir, { recursive: true })
        try {
          try {
            await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir }, 10_000)
          } catch {}
          try {
            await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir }, 10_000)
          } catch {}
          const clicked = await cdp.evaluate(SCRIPT_CLICK_VIDEO_DOWNLOAD, { timeoutMs: 8000 })
          if (!clicked) {
            throw new DrawWebError('EXTRACT_FAILED', '页面取回视频失败且未找到视频下载按钮')
          }
          const dlDeadline = Math.min(deadline, Date.now() + 60_000)
          let downloadedFile = ''
          let lastSize = -1
          while (Date.now() < dlDeadline) {
            await sleep(400)
            const files = readdirSync(dlDir).filter((f) => (
              /\.(?:mp4|webm)$/i.test(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp')
            ))
            if (!files.length) {
              lastSize = -1
              continue
            }
            const candidate = join(dlDir, files[0])
            try {
              const st = statSync(candidate)
              if (st.size > 0 && st.size === lastSize) {
                downloadedFile = candidate
                break
              }
              lastSize = st.size > 0 ? st.size : -1
            } catch {
              lastSize = -1
            }
          }
          if (!downloadedFile) {
            throw new DrawWebError('EXTRACT_FAILED', '等待浏览器下载视频超时')
          }
          const magic = detectVideoMagic(readFileHeadBytes(downloadedFile, 16))
          if (!magic) {
            try { unlinkSync(downloadedFile) } catch {}
            throw new DrawWebError('EXTRACT_FAILED', '浏览器下载的视频文件校验失败')
          }
          const safeExt = magic.ext
          mkdirSync(outDir, { recursive: true })
          filePath = join(outDir, `wx-draw-${formatFileStamp()}-${makeId()}.${safeExt}`)
          renameSync(downloadedFile, filePath)
          bytes = statSync(filePath).size
        } finally {
          await resetDownloadBehavior(cdp)
          try { rmSync(dlDir, { recursive: true, force: true }) } catch {}
        }
      }

      result = {
        ok: true,
        mediaType: 'video',
        filePath,
        width: Number(readyVideo.videoWidth) || 0,
        height: Number(readyVideo.videoHeight) || 0,
        durationSec: Number(readyVideo.videoDuration) || 0,
        bytes,
        method,
        elapsedMs: Date.now() - startedAt,
      }
    } else {
      let readyImage = null
      let idleNoImageSince = 0
      let imageSeenSince = 0
      let seenGenerating = false

      while (Date.now() < deadline) {
        await sleep(Math.max(100, Number(pollIntervalMs) || 1200))
        const poll = await evaluatePollWithRetry(cdp, buildPollGenerationScript(knownSrcs), 10_000)
        if (!poll) continue

        if (poll.state === 'auth_required') {
          throw new DrawWebError('AUTH_OR_CAPTCHA_REQUIRED', poll.authReason || '生图过程中遇到人机验证或掉登录')
        }

        if (poll.isGenerating) {
          seenGenerating = true
          idleNoImageSince = 0
        }

        if (poll.state === 'refused') {
          throw new DrawWebError('WEB_REFUSED', `网页端拒绝生成图片：${poll.lastResponseText || '无详情'}`)
        }

        if (poll.state === 'image_ready') {
          if (!imageSeenSince) imageSeenSince = Date.now()
          // 停止按钮已消失，或大图已经稳定渲染超过 1.5s，立即提取
          if (!poll.isGenerating || Date.now() - imageSeenSince >= 1500) {
            readyImage = poll
            break
          }
          continue
        }

        // 若已停止生成、无图且已有纯文本回复超过 4 秒，判定为未出图（拒画或纯文字回复），不自动重试
        if (!poll.isGenerating && seenGenerating && poll.lastResponseText) {
          if (!idleNoImageSince) idleNoImageSince = Date.now()
          if (Date.now() - idleNoImageSince >= 4000) {
            throw new DrawWebError('WEB_REFUSED', `网页端未返回图片（仅文字回复）：${poll.lastResponseText}`)
          }
        }
      }

      if (!readyImage) {
        // 超时前尝试点一次停止按钮，避免页面继续空转
        try { await cdp.evaluate(SCRIPT_CLICK_STOP, { timeoutMs: 3000 }) } catch {}
        throw new DrawWebError('DRAW_TIMEOUT', `等待成图超时（>${Math.round((Date.now() - startedAt) / 1000)}s）`)
      }

      // 6. 提取图片字节：首选方法 A（Canvas DataURL），备选方法 B（CDP 下载完整尺寸）
      let filePath = ''
      let bytes = 0
      let method = 'canvas'

      const canvasRes = await cdp.evaluate(buildCanvasExtractScript(readyImage.readyIndex), { timeoutMs: 25_000 }).catch(() => null)
      if (canvasRes && canvasRes.ok && canvasRes.dataUrl) {
        const decoded = decodeImageDataUrl(canvasRes.dataUrl)
        if (decoded) {
          filePath = saveDrawImageBuffer(outDir, decoded.buf, decoded.ext)
          bytes = decoded.buf.length
        }
      }

      if (!filePath) {
        method = 'download'
        const dlDir = join(outDir, `.dl-${makeId()}`)
        mkdirSync(dlDir, { recursive: true })
        try {
          await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir }, 10_000)
          const clicked = await cdp.evaluate(SCRIPT_CLICK_DOWNLOAD, { timeoutMs: 8000 })
          if (!clicked) {
            throw new DrawWebError('EXTRACT_FAILED', 'Canvas 提取失败且未找到完整尺寸下载按钮')
          }
          const dlDeadline = Math.min(deadline + 15_000, Date.now() + 15_000)
          let downloadedFile = ''
          let lastSize = -1
          while (Date.now() < dlDeadline) {
            await sleep(400)
            const files = readdirSync(dlDir).filter((f) => !f.endsWith('.crdownload') && !f.endsWith('.tmp'))
            if (!files.length) {
              lastSize = -1
              continue
            }
            const candidate = join(dlDir, files[0])
            try {
              const st = statSync(candidate)
              if (st.size > 0 && st.size === lastSize) {
                downloadedFile = candidate
                break
              }
              lastSize = st.size > 0 ? st.size : -1
            } catch {
              lastSize = -1
            }
          }
          if (!downloadedFile) {
            throw new DrawWebError('EXTRACT_FAILED', '等待浏览器下载图片超时')
          }
          const rawExt = extname(downloadedFile).replace(/^\./, '').toLowerCase()
          const safeExt = rawExt === 'jpeg' || rawExt === 'jpg' ? 'jpg' : (rawExt === 'webp' ? 'webp' : 'png')
          mkdirSync(outDir, { recursive: true })
          filePath = join(outDir, `draw-${formatFileStamp()}-${makeId()}.${safeExt}`)
          renameSync(downloadedFile, filePath)
          bytes = statSync(filePath).size
        } finally {
          await resetDownloadBehavior(cdp)
          try { rmSync(dlDir, { recursive: true, force: true }) } catch {}
        }
      }

      result = {
        ok: true,
        mediaType: 'image',
        filePath,
        width: Number(readyImage.readyWidth) || 0,
        height: Number(readyImage.readyHeight) || 0,
        bytes,
        method,
        elapsedMs: Date.now() - startedAt,
      }
    }

    pruneDrawOutboundFiles(outDir, { maxFiles: 60, maxAgeMs: 24 * 3600_000 })
    return result
  } finally {
    cdp.close()
  }
}

// ---------- 异步单飞画图队列管理器（并发 = 1）----------

/**
 * 创建单飞画图队列管理器（并发 = 1）。
 *
 * @param {{
 *   getConfig: () => ReturnType<import('./draw_audit.js').buildDrawWebConfig>,
 *   outDir: string,
 *   maxQueueSize?: number,
 *   logger?: (msg: string) => void,
 *   onComplete?: (job: any, result: any) => Promise<void>|void,
 *   onError?: (job: any, error: DrawWebError) => Promise<void>|void,
 *   onAuthPause?: (info: { reason: string, job: any, at: number }) => Promise<void>|void,
 *   generateImpl?: typeof generateGeminiWebMedia,
 *   healthImpl?: typeof checkDrawBrowserHealth,
 *   launchImpl?: typeof launchDedicatedChrome,
 *   probeImpl?: typeof probeCdpOnline,
 *   autoLaunch?: boolean,
 *   launchWaitMs?: number,
 *   launchPollMs?: number,
 * }} deps
 */
export function createDrawWebManager(deps) {
  const {
    getConfig,
    outDir,
    maxQueueSize = 6,
    logger = () => {},
    onComplete = () => {},
    onError = () => {},
    onAuthPause = () => {},
    generateImpl = generateGeminiWebMedia,
    healthImpl = checkDrawBrowserHealth,
    launchImpl = launchDedicatedChrome,
    probeImpl = probeCdpOnline,
    autoLaunch = false,
    launchWaitMs = 12_000,
    launchPollMs = 350,
    getParkBounds = async () => null,
    getPrimaryBounds = async () => null,
    moveWindowImpl = moveDrawBrowserWindow,
  } = deps

  const 取边界 = async (fn) => {
    try {
      const b = await Promise.resolve(fn())
      return b && typeof b === 'object' ? b : null
    } catch {
      return null
    }
  }

  const 静默移动窗口 = async (bounds) => {
    if (!bounds) return null
    try {
      return await Promise.resolve(moveWindowImpl({
        cdpBaseUrl: getConfig().cdpBaseUrl,
        bounds,
      }))
    } catch {
      return null
    }
  }

  const queue = []
  let activeJob = null
  let disposed = false
  let pausedForAuth = false
  let pausedReason = ''
  let pausedAt = 0
  let lastRunAt = 0
  let lastError = ''
  let lastHealth = null
  let ensurePromise = null
  let resumePromise = null
  let stats = { totalSuccess: 0, totalRefused: 0, totalFailed: 0 }

  const cleanupJob = (job) => {
    if (!job || typeof job !== 'object') return
    const dirs = []
    for (const key of ['cleanupPaths', 'cleanupDirs', 'tempDirs']) {
      const val = job[key]
      if (Array.isArray(val)) {
        for (const x of val) if (x) dirs.push(String(x))
      } else if (typeof val === 'string' && val) {
        dirs.push(val)
      }
    }
    for (const dir of new Set(dirs)) {
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
    }
    if (typeof job.onCleanup === 'function') {
      try { job.onCleanup(job) } catch {}
    }
  }

  const pump = async () => {
    if (disposed || activeJob || pausedForAuth || queue.length === 0) return
    const job = queue.shift()
    activeJob = { ...job, startedAt: Date.now() }
    const cfg = getConfig()
    let requeuedForAuth = false

    try {
      if (autoLaunch) {
        const ensured = await ensureBrowser({ reason: '执行画图任务' })
        if (ensured.code === 'PAUSED_FOR_AUTH') {
          // 验证/登录暂停期间把任务退回队头，等主人恢复后原样继续，绝不进入 generateImpl。
          queue.unshift(job)
          requeuedForAuth = true
          return
        }
        if (!ensured.ok) {
          // 包括 DISABLED 在内一律硬失败，绝不放行进入 generateImpl。
          throw new DrawWebError(ensured.code || 'DRAW_DISABLED', ensured.reason || '无法自动拉起专用 Chrome')
        }
      }
      const parkBounds = await 取边界(getParkBounds)
      const isVideo = job.mediaType === 'video'
      const jobTimeoutMs = isVideo
        ? Math.max(180_000, Number(cfg.videoTimeoutMs || cfg.timeoutMs) || 240_000)
        : cfg.timeoutMs
      const res = await generateImpl({
        instruction: job.instruction,
        outDir,
        refImagePaths: Array.isArray(job.refImagePaths) ? job.refImagePaths : [],
        cdpBaseUrl: cfg.cdpBaseUrl,
        modelMode: cfg.modelMode,
        timeoutMs: jobTimeoutMs,
        mediaType: isVideo ? 'video' : 'image',
        logger,
        parkBounds,
      })
      lastRunAt = Date.now()
      lastError = ''
      if (disposed) return
      stats.totalSuccess += 1
      await Promise.resolve(onComplete(job, res)).catch((e) => {
        logger(`[wx_draw] onComplete 回调异常：${String((e && e.message) || e)}`)
      })
    } catch (rawErr) {
      const err = rawErr instanceof DrawWebError
        ? rawErr
        : new DrawWebError('DRAW_ERROR', String((rawErr && rawErr.message) || rawErr))
      lastRunAt = Date.now()
      lastError = `${err.code}: ${err.message}`
      if (disposed) return

      if (err.code === 'AUTH_OR_CAPTCHA_REQUIRED') {
        pausedForAuth = true
        pausedReason = err.message || '检测到 Google 登录失效或人机验证'
        pausedAt = Date.now()
        stats.totalFailed += 1
        const primaryBounds = await 取边界(getPrimaryBounds)
        if (primaryBounds) await 静默移动窗口(primaryBounds)
        logger(`[wx_draw] ⚠ 暂停画图队列：${pausedReason}`)
        await Promise.resolve(onAuthPause({ reason: pausedReason, job, at: pausedAt })).catch(() => {})
      } else if (err.code === 'WEB_REFUSED') {
        stats.totalRefused += 1
      } else {
        stats.totalFailed += 1
      }

      await Promise.resolve(onError(job, err)).catch((e) => {
        logger(`[wx_draw] onError 回调异常：${String((e && e.message) || e)}`)
      })
    } finally {
      if (!requeuedForAuth) cleanupJob(job)
      activeJob = null
      if (!disposed && !pausedForAuth && queue.length > 0) {
        queueMicrotask(() => { void pump() })
      }
    }
  }

  /** 将已通过双层审核的生图任务加入单飞队列。 */
  const enqueue = (jobInput) => {
    if (disposed) {
      return { ok: false, code: 'DISPOSED', reason: '画图队列已停止' }
    }
    if (pausedForAuth) {
      return { ok: false, code: 'AUTH_OR_CAPTCHA_REQUIRED', reason: pausedReason || '画图队列因验证暂停中' }
    }
    const pendingCount = queue.length + (activeJob ? 1 : 0)
    if (pendingCount >= maxQueueSize) {
      return { ok: false, code: 'QUEUE_FULL', reason: `画图队列已满（最多 ${maxQueueSize} 单）` }
    }
    const requestMediaType = String(jobInput && jobInput.mediaType || '').trim().toLowerCase() === 'video' ? 'video' : 'image'
    const job = {
      id: `draw-${makeId()}`,
      enqueuedAt: Date.now(),
      ...jobInput,
      mediaType: requestMediaType,
      isMaster: Boolean(jobInput && jobInput.isMaster),
    }
    queue.push(job)
    const position = (activeJob ? 1 : 0) + queue.length
    queueMicrotask(() => { void pump() })
    return { ok: true, code: 'QUEUED', jobId: job.id, position }
  }

  /** 主动探测专用 Chrome 状态。 */
  const checkHealth = async () => {
    const cfg = getConfig()
    const res = await healthImpl({ cdpBaseUrl: cfg.cdpBaseUrl })
    lastHealth = { ...res, checkedAt: Date.now() }
    if (res.needAuth && !pausedForAuth) {
      pausedForAuth = true
      pausedReason = res.reason || '检测到需要人工验证或重新登录'
      pausedAt = Date.now()
      await Promise.resolve(onAuthPause({ reason: pausedReason, job: null, at: pausedAt })).catch(() => {})
    }
    return lastHealth
  }

  /** 人工处理完登录/验证码后手动恢复队列（先探测确认已脱离验证页）。 */
  const resume = async ({ force = false } = {}) => {
    if (resumePromise) return resumePromise
    resumePromise = (async () => {
      if (!force) {
        const h = await checkHealth()
        if (!h.online) {
          return { ok: false, code: 'BROWSER_OFFLINE', message: `专用 Chrome 尚未连通：${h.reason}` }
        }
        if (h.needAuth) {
          return { ok: false, code: 'AUTH_OR_CAPTCHA_REQUIRED', message: `页面仍处于登录或验证状态：${h.reason}` }
        }
      }
      pausedForAuth = false
      pausedReason = ''
      pausedAt = 0
      const parkBounds = await 取边界(getParkBounds)
      if (parkBounds) await 静默移动窗口(parkBounds)
      logger('[wx_draw] 主人已确认恢复画图队列')
      if (queue.length > 0 && !activeJob) {
        queueMicrotask(() => { void pump() })
      }
      return { ok: true, message: '画图队列已恢复' }
    })().finally(() => {
      resumePromise = null
    })
    return resumePromise
  }

  /** 清空尚未开始执行的排队任务（不影响当前正在画的那一张），并清理其临时参考图目录。 */
  const cancelPending = () => {
    const removed = queue.splice(0, queue.length)
    for (const job of removed) cleanupJob(job)
    return { ok: true, cancelled: removed.length }
  }

  /** 仅取消队列中满足 predicateFn 的待执行任务（不波及其他任务，也不影响当前正在画的那一张）。 */
  const cancelByPredicate = (predicateFn) => {
    if (typeof predicateFn !== 'function') return { ok: true, cancelled: 0 }
    const removed = []
    const kept = []
    for (const job of queue) {
      let matched = false
      try { matched = Boolean(predicateFn(job)) } catch (error) { matched = false }
      if (matched) removed.push(job)
      else kept.push(job)
    }
    queue.length = 0
    queue.push(...kept)
    for (const job of removed) cleanupJob(job)
    const result = { ok: true, cancelled: removed.length }
    // 兼容旧契约的深比较（仅 ok/cancelled 可枚举），同时把被撤任务详情以非枚举属性暴露给工作台联动。
    try {
      Object.defineProperty(result, 'removed', {
        value: removed.map((job) => ({ ...job })),
        enumerable: false,
        configurable: true,
      })
    } catch {}
    return result
  }

  /** 拉起专用 Chrome 窗口（异步：先计算停靠屏区）。 */
  const launchBrowser = async () => {
    const cfg = getConfig()
    const bounds = await 取边界(getParkBounds)
    return launchImpl({
      chromePath: cfg.chromePath,
      userDataDir: cfg.userDataDir,
      cdpPort: cfg.cdpPort,
      bounds,
    })
  }

  /**
   * 确保专用 Chrome 已就绪（单飞防重拉）：已在线则零开销直接返回；
   * 离线时自动调 launchBrowser() 并轮询等待 CDP 端口就绪。
   */
  const ensureBrowser = async ({ reason = '' } = {}) => {
    if (disposed) {
      return { ok: false, launched: false, code: 'DISPOSED', reason: '画图队列已停止' }
    }
    if (pausedForAuth) {
      return { ok: false, launched: false, code: 'PAUSED_FOR_AUTH', reason: pausedReason || '画图队列因验证暂停中' }
    }
    const cfg = getConfig()
    if (!cfg || !cfg.enabled) {
      return { ok: false, launched: false, code: 'DISABLED', reason: '画图功能未启用' }
    }
    if (await probeImpl({ cdpBaseUrl: cfg.cdpBaseUrl })) {
      return { ok: true, launched: false, port: cfg.cdpPort }
    }
    if (ensurePromise) {
      return ensurePromise
    }

    ensurePromise = (async () => {
      if (await probeImpl({ cdpBaseUrl: cfg.cdpBaseUrl })) {
        return { ok: true, launched: false, port: cfg.cdpPort }
      }
      logger(`[wx_draw] 专用 Chrome 未连接，正在自动拉起${reason ? `（${reason}）` : ''}...`)
      const launched = await launchBrowser()
      if (!launched || !launched.ok) {
        return {
          ok: false,
          launched: false,
          code: (launched && launched.code) || 'LAUNCH_FAILED',
          reason: (launched && launched.message) || '自动启动专用 Chrome 失败',
        }
      }

      const waitDeadline = Date.now() + Math.max(400, Number(launchWaitMs) || 12_000)
      const pollMs = Math.max(20, Number(launchPollMs) || 350)
      while (!disposed && Date.now() < waitDeadline) {
        if (await probeImpl({ cdpBaseUrl: cfg.cdpBaseUrl })) {
          return {
            ok: true,
            launched: true,
            pid: launched.pid || 0,
            port: launched.port || cfg.cdpPort,
          }
        }
        await sleep(pollMs)
      }
      if (disposed) {
        return { ok: false, launched: false, code: 'DISPOSED', reason: '画图队列已停止' }
      }
      return {
        ok: false,
        launched: true,
        code: 'BROWSER_OFFLINE',
        reason: `自动拉起专用 Chrome 后 CDP (${cfg.cdpBaseUrl}) 仍未就绪`,
      }
    })().finally(() => {
      ensurePromise = null
    })

    return ensurePromise
  }

  /** 把画图专用窗口拉回主物理屏（供人工处理登录/验证）。 */
  const focusBrowser = async () => {
    const bounds = await 取边界(getPrimaryBounds)
    if (!bounds) return { ok: false, reason: '未找到可用主物理屏' }
    try {
      const r = await Promise.resolve(moveWindowImpl({
        cdpBaseUrl: getConfig().cdpBaseUrl,
        bounds,
      }))
      return r && typeof r === 'object' ? r : { ok: true }
    } catch (err) {
      return { ok: false, reason: String((err && err.message) || err) }
    }
  }

  /** 把画图专用窗口停靠回 3 号副屏（泊车屏）。 */
  const parkBrowser = async () => {
    const bounds = await 取边界(getParkBounds)
    if (!bounds) return { ok: false, reason: '未找到可用副屏或停靠已关闭' }
    try {
      const r = await Promise.resolve(moveWindowImpl({
        cdpBaseUrl: getConfig().cdpBaseUrl,
        bounds,
      }))
      return r && typeof r === 'object' ? r : { ok: true }
    } catch (err) {
      return { ok: false, reason: String((err && err.message) || err) }
    }
  }

  const getStatus = () => {
    const cfg = getConfig()
    let status = 'idle'
    if (!cfg.enabled) status = 'disabled'
    else if (pausedForAuth) status = 'paused_auth'
    else if (activeJob) status = 'running'
    else if (lastHealth && lastHealth.online === false) status = 'offline'

    const isGuestVideo = (job) => Boolean(job && job.mediaType === 'video' && !job.isMaster)
    const inFlightGuestVideoCount =
      (isGuestVideo(activeJob) ? 1 : 0) + queue.filter(isGuestVideo).length

    return {
      enabled: cfg.enabled,
      status,
      cdpBaseUrl: cfg.cdpBaseUrl,
      modelMode: cfg.modelMode,
      pausedForAuth,
      pausedReason,
      pausedAt,
      activeJob: activeJob
        ? {
            id: activeJob.id,
            chat: activeJob.chat || '',
            requester: activeJob.requester || '',
            mediaType: activeJob.mediaType || 'image',
            startedAt: activeJob.startedAt,
          }
        : null,
      queueLength: queue.length,
      pendingWorkbenchCount: queue.filter((job) => job && job.source === 'meme_workbench').length,
      activeJobSource: activeJob ? String(activeJob.source || 'wechat') : '',
      inFlightGuestVideoCount,
      lastRunAt,
      lastError,
      lastHealth,
      stats: { ...stats },
    }
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    const removed = queue.splice(0, queue.length)
    for (const job of removed) cleanupJob(job)
    const job = activeJob
    if (job) {
      const abortError = new DrawWebError('DISPOSED', '画图队列已停止')
      try {
        if (job.abortController && typeof job.abortController.abort === 'function') {
          job.abortController.abort(abortError)
        }
      } catch {}
      try {
        if (typeof job.onAbort === 'function') job.onAbort(abortError)
      } catch {}
      try {
        if (typeof job.abort === 'function') job.abort(abortError)
      } catch {}
      try { job.aborted = true } catch {}
    }
  }

  return {
    enqueue,
    checkHealth,
    resume,
    cancelPending,
    cancelByPredicate,
    launchBrowser,
    ensureBrowser,
    focusBrowser,
    parkBrowser,
    getStatus,
    dispose,
  }
}
