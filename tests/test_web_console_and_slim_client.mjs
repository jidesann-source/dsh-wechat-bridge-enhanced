// Web 控制台 + 瘦身设置页专项回归测试（零真实浏览器、零真实微信、零真实网络）。
//   node --test tests/test_web_console_and_slim_client.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'

import { CONSOLE_ASSET_FILES, loadConsoleAsset, loadConsoleHtml } from '../lib/console_assets.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-web-console-'))
process.env.DSH_HOME = 临时家
for (const k of [
  'DSH_WECHAT_BRIDGE_HOST_LOG_FILE', 'DSH_WECHAT_BRIDGE_LOG_FILE',
  'DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE', 'DSH_WECHAT_BRIDGE_PY_EVENTS_FILE',
  'DSH_WECHAT_BRIDGE_LOG_LEVEL', 'DSH_WECHAT_BRIDGE_DEBUG_UNTIL_MS',
]) delete process.env[k]

const 测试令牌 = 'console-test-token-20261218'
const 初始配置 = {
  总开关: false,
  令牌: 测试令牌,
  主人: ['wxid_owner_console_test'],
  日志级别: 'INFO',
  调试模式截止: 0,
  日志结构化事件: false,
}
const 配置路径 = path.join(临时家, 'wechat-bridge-config.json')
const 写初始配置 = () => {
  fs.writeFileSync(配置路径, JSON.stringify(初始配置, null, 2), 'utf8')
}
写初始配置()

// 拦截所有 spawn：/console/open 与 /memes-workbench/open 的真实实现会拉起系统浏览器，
// 测试只验证入参，绝不启动任何真实进程。
const spawnCalls = []
const 原始spawn = childProcess.spawn
childProcess.spawn = (...args) => {
  spawnCalls.push(args)
  return {
    unref() {}, on() {}, kill() { return true }, killed: false, pid: 0,
    stdout: { on() {} }, stderr: { on() {} },
  }
}
syncBuiltinESMExports()

const { apply } = await import('../lib/host.js')
const { 路由前缀 } = await import('../lib/host/constants.js')

const 全部上下文 = []
after(() => {
  for (const c of 全部上下文.splice(0)) {
    try { c.dispose() } catch {}
  }
  childProcess.spawn = 原始spawn
  try { syncBuiltinESMExports() } catch {}
  try { fs.rmSync(临时家, { recursive: true, force: true }) } catch {}
})

function makeCtx(origin = 'http://127.0.0.1:18080') {
  const routes = new Map()
  const disposers = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) {
      try {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
      } catch {}
      return () => {}
    },
    on() { return () => {} },
    get() { return undefined },
    agents: { list() { return [] }, resume: async () => null },
    sessions: { list() { return [] }, flush: async () => {} },
    sessionTitle: { get() { return '' } },
    workspaceRegistry: { list() { return [] } },
    timer: { setInterval() { return () => {} }, setTimeout() { return () => {} } },
    tools: {
      register() { return () => {} },
      list() { return [] },
      view() { return [] },
    },
    webServer: {
      getOrigin() { return origin },
      register(opts) {
        routes.set(opts.path, opts.handler)
        return () => {}
      },
    },
  }
  return {
    ctx, routes, disposers,
    dispose() {
      const ds = disposers.splice(0)
      for (const d of ds.reverse()) {
        try { d() } catch {}
      }
    },
  }
}

async function 调(ctx, subpath, { method = 'GET', body, headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  const 问号位 = subpath.indexOf('?')
  const 路径部分 = 问号位 >= 0 ? subpath.slice(0, 问号位) : subpath
  const handler = ctx.routes.get(`${路由前缀}${路径部分}`)
  assert.ok(handler, `路由未注册: ${路由前缀}${路径部分}`)
  const resHeaders = {}
  let raw = null
  const res = {
    statusCode: 200,
    headersSent: false,
    destroyed: false,
    setHeader(k, v) { resHeaders[String(k).toLowerCase()] = String(v) },
    end(chunk) {
      raw = chunk === undefined ? null : chunk
      this.headersSent = true
    },
  }
  const req = {
    url: `${路由前缀}${subpath}`,
    method,
    headers: { host: '127.0.0.1:18080', ...headers },
    socket: { remoteAddress },
    ...(body !== undefined ? { _dshParsedBody: body } : {}),
    async *[Symbol.asyncIterator]() {},
  }
  await handler(req, res)
  let json = null
  if (String(resHeaders['content-type'] || '').includes('application/json') && raw != null) {
    try { json = JSON.parse(String(raw)) } catch {}
  }
  return {
    statusCode: res.statusCode,
    headers: resHeaders,
    body: raw == null ? null : String(raw),
    json,
  }
}

function assertNoBomPureLf(buffer, label) {
  assert.ok(
    !(buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf),
    `${label} 不应含 UTF-8 BOM`,
  )
  assert.equal(buffer.includes(Buffer.from('\r\n')), false, `${label} 应为纯 LF（发现 CRLF）`)
  assert.equal(buffer.includes(Buffer.from('\r')), false, `${label} 应为纯 LF（发现孤立 CR）`)
}

const 授权头 = { 'x-bridge-token': 测试令牌, 'content-type': 'application/json' }
const 同源头 = { origin: 'http://127.0.0.1:18080', 'sec-fetch-site': 'same-origin' }
const cookieJson = (cookie) => ({ cookie, 'content-type': 'application/json' })
const cookieOf = (res) => String(res.headers['set-cookie'] || '').split(';')[0]

test('① 控制台票据与会话安全：一次性兑换、CSRF 防线、登录/登出与改密轮换', async () => {
  const c = makeCtx()
  全部上下文.push(c)
  apply(c.ctx)
  try {
    // /console/open：tab 白名单透传 + 非法 tab 过滤
    const open = await 调(c, '/console/open', {
      method: 'POST',
      headers: { ...授权头, ...同源头 },
      body: { tab: 'ops' },
    })
    assert.equal(open.statusCode, 200)
    assert.equal(open.json?.ok, true)
    const openUrl = new URL(open.json.url)
    assert.equal(openUrl.pathname, `${路由前缀}/console`)
    assert.equal(openUrl.searchParams.get('tab'), 'ops')
    assert.equal(openUrl.searchParams.get('token'), null)
    assert.equal(open.json.url.includes(测试令牌), false)
    const ticket = openUrl.searchParams.get('ticket')
    assert.ok(ticket && ticket.length >= 32)

    const openBadTab = await 调(c, '/console/open', {
      method: 'POST',
      headers: { ...授权头, ...同源头 },
      body: { tab: 'evil-tab' },
    })
    assert.equal(openBadTab.statusCode, 200)
    const badUrl = new URL(openBadTab.json.url)
    assert.equal(badUrl.searchParams.get('tab'), null, '非法 tab 必须被过滤')

    // 一次性票据兑换：302 + 管理会话 Cookie + 清洗 URL 里的 ticket
    const redeem = await 调(c, `/console?ticket=${encodeURIComponent(ticket)}&tab=ops`, {
      headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
    })
    assert.equal(redeem.statusCode, 302)
    assert.equal(redeem.headers.location, `${路由前缀}/console?tab=ops`)
    assert.equal(String(redeem.headers.location).includes('ticket'), false)
    assert.match(
      redeem.headers['set-cookie'] || '',
      /^dsh_wxbridge_admin=[a-f0-9]+; HttpOnly; SameSite=Strict; Path=\/dsh-wechat-bridge$/,
    )
    const adminCookie = cookieOf(redeem)
    assert.match(adminCookie, /^dsh_wxbridge_admin=/)

    const replay = await 调(c, `/console?ticket=${encodeURIComponent(ticket)}`, {
      headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
    })
    assert.equal(replay.statusCode, 403, '同一票据二次使用必须 403')
    const badTicket = await 调(c, '/console?ticket=not-a-real-ticket', {
      headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
    })
    assert.equal(badTicket.statusCode, 403)

    // 持管理会话 Cookie 访问管理读/写路由
    for (const p of ['/state', '/bridge/status', '/memes/packs', '/stolen-stickers']) {
      const r = await 调(c, p, { headers: { cookie: adminCookie } })
      assert.equal(r.statusCode, 200, `${p} 应允许管理会话访问`)
      assert.notEqual(r.json?.ok, false, `${p} 不应返回 ok:false`)
    }
    const save = await 调(c, '/save', { method: 'POST', headers: cookieJson(adminCookie), body: {} })
    assert.equal(save.statusCode, 200, JSON.stringify(save.json))
    assert.equal(save.json?.ok, true)

    // 持管理 Cookie 仍不得绕过 Origin / sec-fetch-site / method / content-type 校验
    const badOrigin = await 调(c, '/save', {
      method: 'POST',
      headers: { ...cookieJson(adminCookie), origin: 'http://evil.example', 'sec-fetch-site': 'same-origin' },
      body: {},
    })
    assert.equal(badOrigin.statusCode, 403)
    const badSite = await 调(c, '/save', {
      method: 'POST',
      headers: { ...cookieJson(adminCookie), origin: 'http://127.0.0.1:18080', 'sec-fetch-site': 'cross-site' },
      body: {},
    })
    assert.equal(badSite.statusCode, 403)
    const badMethod = await 调(c, '/save', { method: 'GET', headers: { cookie: adminCookie } })
    assert.equal(badMethod.statusCode, 405)
    const badContentType = await 调(c, '/save', {
      method: 'POST',
      headers: { cookie: adminCookie, 'content-type': 'text/plain' },
      body: {},
    })
    assert.equal(badContentType.statusCode, 403)

    // /console/login 错密 403，对密 200 下发 Cookie
    const loginHeaders = { ...同源头, 'content-type': 'application/json' }
    const wrongLogin = await 调(c, '/console/login', {
      method: 'POST',
      headers: loginHeaders,
      body: { token: 'wrong-token' },
    })
    assert.equal(wrongLogin.statusCode, 403)
    assert.equal(wrongLogin.json?.ok, false)
    const login = await 调(c, '/console/login', {
      method: 'POST',
      headers: loginHeaders,
      body: { token: 测试令牌 },
    })
    assert.equal(login.statusCode, 200)
    assert.equal(login.json?.ok, true)
    assert.match(login.headers['set-cookie'] || '', /HttpOnly/)
    assert.match(login.headers['set-cookie'] || '', /SameSite=Strict/)
    assert.match(login.headers['set-cookie'] || '', /Path=\/dsh-wechat-bridge/)
    const loginCookie = cookieOf(login)
    assert.match(loginCookie, /^dsh_wxbridge_admin=/)

    // /console/logout 后旧 Cookie 立即失效
    const logout = await 调(c, '/console/logout', {
      method: 'POST',
      headers: cookieJson(loginCookie),
      body: {},
    })
    assert.equal(logout.statusCode, 200)
    assert.match(logout.headers['set-cookie'] || '', /^dsh_wxbridge_admin=;/)
    assert.match(logout.headers['set-cookie'] || '', /Max-Age=0/)
    const afterLogout = await 调(c, '/save', {
      method: 'POST',
      headers: cookieJson(loginCookie),
      body: {},
    })
    assert.equal(afterLogout.statusCode, 403, '登出后旧 Cookie 必须失效')

    // /save 改密后其他旧控制台会话失效，当前会话仍可用
    const login2 = await 调(c, '/console/login', {
      method: 'POST',
      headers: loginHeaders,
      body: { token: 测试令牌 },
    })
    const session1 = cookieOf(login2)
    const login3 = await 调(c, '/console/login', {
      method: 'POST',
      headers: loginHeaders,
      body: { token: 测试令牌 },
    })
    const session2 = cookieOf(login3)
    assert.notEqual(session1, session2)
    const rotate = await 调(c, '/save', {
      method: 'POST',
      headers: cookieJson(session1),
      body: { 令牌: 'new-console-token' },
    })
    assert.equal(rotate.statusCode, 200, JSON.stringify(rotate.json))
    assert.equal(rotate.json?.ok, true)
    const otherAfterRotate = await 调(c, '/save', {
      method: 'POST',
      headers: cookieJson(session2),
      body: {},
    })
    assert.equal(otherAfterRotate.statusCode, 403, '改密后其他旧控制台会话必须失效')
    const currentAfterRotate = await 调(c, '/save', {
      method: 'POST',
      headers: cookieJson(session1),
      body: { 令牌: 测试令牌 },
    })
    assert.equal(currentAfterRotate.statusCode, 200, '当前会话改密后仍应可用并能恢复原令牌')
    assert.equal(spawnCalls.length >= 2, true, '/console/open 应通过 spawn 拉起浏览器')
  } finally {
    写初始配置()
    c.dispose()
  }
})

test('② 双 Cookie 隔离回归：工作台 Cookie 仅能访问工作台/待审池路由', async () => {
  const c = makeCtx()
  全部上下文.push(c)
  apply(c.ctx)
  try {
    const openWb = await 调(c, '/memes-workbench/open', {
      method: 'POST',
      headers: { ...授权头, ...同源头 },
      body: {},
    })
    assert.equal(openWb.statusCode, 200)
    const ticket = new URL(openWb.json.url).searchParams.get('ticket')
    assert.ok(ticket)
    const redeem = await 调(c, `/memes-workbench?ticket=${encodeURIComponent(ticket)}`, {
      headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
    })
    assert.equal(redeem.statusCode, 302)
    const wbCookie = cookieOf(redeem)
    assert.match(wbCookie, /^dsh_wxbridge_wb=/)

    const stolen = await 调(c, '/stolen-stickers', { headers: { cookie: wbCookie } })
    assert.equal(stolen.statusCode, 200)
    assert.equal(stolen.json?.ok, true)

    const pendingFile = await 调(c, `/pending-sticker-file?name=${'0'.repeat(32)}.jpg`, {
      headers: { cookie: wbCookie },
    })
    assert.equal(pendingFile.statusCode, 404, '工作台 Cookie 应可访问待审图片路由（文件不存在为 404 而非 403）')

    const approve = await 调(c, '/stolen-stickers/pending/approve', {
      method: 'POST',
      headers: cookieJson(wbCookie),
      body: { md5: '0'.repeat(32) },
    })
    assert.equal(approve.statusCode, 200, '工作台 Cookie 应可访问待审通过路由')
    assert.equal(approve.json?.ok, false)

    const reject = await 调(c, '/stolen-stickers/pending/reject', {
      method: 'POST',
      headers: cookieJson(wbCookie),
      body: { md5: '0'.repeat(32) },
    })
    assert.equal(reject.statusCode, 200, '工作台 Cookie 应可访问待审拒绝路由')
    assert.equal(reject.json?.ok, false)

    for (const p of ['/save', '/bridge/start', '/bridge/stop', '/config/import-safe', '/console/open']) {
      const r = await 调(c, p, {
        method: 'POST',
        headers: cookieJson(wbCookie),
        body: {},
      })
      assert.equal(r.statusCode, 403, `${p} 绝不能被工作台 Cookie 放行`)
      assert.equal(r.json?.ok, false)
    }
  } finally {
    c.dispose()
  }
})

test('③ 静态资源白名单与安全头：全部资产可加载且无 BOM 纯 LF、MIME/nosniff 正确、穿越键返回 null', async () => {
  const c = makeCtx()
  全部上下文.push(c)
  apply(c.ctx)
  try {
    const entries = Object.entries(CONSOLE_ASSET_FILES)
    assert.equal(entries.length, 10)
    for (const [key, entry] of entries) {
      const asset = loadConsoleAsset(ROOT, key)
      assert.ok(asset, `应能加载白名单资产 ${key}`)
      assert.equal(asset.mime, entry.mime)
      const raw = fs.readFileSync(path.join(ROOT, 'lib', 'assets', 'console', entry.rel))
      assertNoBomPureLf(raw, `lib/assets/console/${entry.rel}`)
      assert.equal(asset.content, raw.toString('utf8').replace(/^\uFEFF/, ''))
      const r = await 调(c, `/console/assets/${key}`, {
        headers: { 'sec-fetch-site': 'same-origin' },
      })
      assert.equal(r.statusCode, 200, `${key} 应可正常加载`)
      assert.equal(r.headers['content-type'], entry.mime)
      assert.equal(r.headers['x-content-type-options'], 'nosniff')
      assert.equal(r.headers['cache-control'], 'no-store')
      assert.equal(r.body, asset.content)
    }
    const cross = await 调(c, '/console/assets/app.js', {
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    assert.equal(cross.statusCode, 403)

    const html = loadConsoleHtml(ROOT)
    assert.ok(html && html.includes('微信桥'))

    for (const badKey of ['../host.js', '../../package.json', 'pages/../app.js', 'index.html', '', null, undefined]) {
      assert.equal(loadConsoleAsset(ROOT, badKey), null, `非法/穿越资产键应返回 null: ${String(badKey)}`)
    }
  } finally {
    c.dispose()
  }
})

test('④ 冗余清理与功能完整守卫：无旧冗余文案、工作台待审/嵌入完整、瘦身体积与关键配置键覆盖', () => {
  const clientBuf = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'))
  const client = clientBuf.toString('utf8')
  assert.ok(clientBuf.length < 35 * 1024, `lib/client.js 体积 ${clientBuf.length} 字节应小于 35 KB`)

  const forbidden = ['战利品墙', '刷新战利品', '图库批量导入与自动打标']
  for (const word of forbidden) {
    assert.equal(client.includes(word), false, `lib/client.js 不应包含「${word}」`)
  }
  const consoleDir = path.join(ROOT, 'lib', 'assets', 'console')
  const consoleFiles = []
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile()) consoleFiles.push(full)
    }
  }
  walk(consoleDir)
  assert.ok(consoleFiles.length >= 11)
  for (const full of consoleFiles) {
    const text = fs.readFileSync(full, 'utf8')
    for (const word of forbidden) {
      assert.equal(text.includes(word), false, `${path.relative(ROOT, full)} 不应包含「${word}」`)
    }
  }

  const workbench = fs.readFileSync(path.join(ROOT, 'lib', 'assets', 'meme_workbench.html'), 'utf8')
  for (const marker of [
    'data-tab="pending"',
    '/stolen-stickers/pending/approve',
    '/stolen-stickers/pending/reject',
    'embed=1',
  ]) {
    assert.ok(workbench.includes(marker), `meme_workbench.html 缺少 ${marker}`)
  }

  const pagesDir = path.join(ROOT, 'lib', 'assets', 'console', 'pages')
  const pagesSrc = fs.readdirSync(pagesDir)
    .filter((n) => n.endsWith('.js'))
    .map((n) => fs.readFileSync(path.join(pagesDir, n), 'utf8'))
    .join('\n')
  const requiredMarkers = [
    '总开关', '试运行', '默认会话', '人设列表',
    '偷图模式', '偷图需审核', '偷图先入待审池',
    '群友每日视频上限', '视觉走宿主账号', '反重力看图', '内置聊天基座',
    '外人人物卡',
    '最小化自动弹子窗', '托盘隐藏自动弹子窗', '隐藏主窗弹子窗空闲毫秒',
    '长轮询秒', '令牌',
  ]
  for (const key of requiredMarkers) {
    assert.ok(pagesSrc.includes(key), `控制台 pages/*.js 缺少关键配置键/文案: ${key}`)
  }
})

test('⑤ store.js 日志轮询与过滤状态回归：startLogPolling / setLogFilter / stopLogPolling 正常读写 ref', async () => {
  const consoleStore = await import('../lib/assets/console/store.js')
  try {
    assert.doesNotThrow(() => {
      consoleStore.startLogPolling()
      consoleStore.stopLogPolling()
      consoleStore.setLogFilter({ q: 'bridge', mod: 'wx' })
      consoleStore.setLogFilter({ scope: 'file' })
      consoleStore.startLogPolling()
      consoleStore.stopLogPolling()
    })
    assert.equal(consoleStore.getState().logFilter.q, 'bridge')
    assert.equal(consoleStore.getState().logFilter.mod, 'wx')
    assert.equal(consoleStore.getState().logFilter.scope, 'file')
    // 诊断包时间范围：默认最近 30 分钟，可切到 15/60/180 或 0（全部），非法值回落 30。
    assert.equal(consoleStore.getState().diagnosticMinutes, 30)
    assert.equal(consoleStore.diagnosticRangeLabel(30), '最近 30 分钟')
    assert.equal(consoleStore.diagnosticRangeLabel(60), '最近 1 小时')
    assert.equal(consoleStore.diagnosticRangeLabel(180), '最近 3 小时')
    assert.equal(consoleStore.diagnosticRangeLabel(0), '全部')
    assert.equal(consoleStore.setDiagnosticMinutes('60'), 60)
    assert.equal(consoleStore.getState().diagnosticMinutes, 60)
    assert.equal(consoleStore.setDiagnosticMinutes('0'), 0)
    assert.equal(consoleStore.getState().diagnosticMinutes, 0)
    assert.equal(consoleStore.setDiagnosticMinutes('abc'), 30)
    assert.equal(consoleStore.getState().diagnosticMinutes, 30)
  } finally {
    consoleStore.dispose()
  }
})

test('⑥ 控制台信息架构/搜索/缩放/默认态修复守卫（20261219 布局重构规格）', () => {
  const readConsole = (rel) => fs.readFileSync(path.join(ROOT, 'lib', 'assets', 'console', rel), 'utf8')
  const appSrc = readConsole('app.js')
  const storeSrc = readConsole('store.js')
  const css = readConsole('console.css')
  const html = readConsole('index.html')
  const uiSrc = readConsole('ui.js')
  const overviewSrc = readConsole('pages/overview.js')
  const personasSrc = readConsole('pages/personas.js')
  const capabilitiesSrc = readConsole('pages/capabilities.js')
  const memorySrc = readConsole('pages/memory.js')
  const opsSrc = readConsole('pages/ops.js')
  const pagesAll = overviewSrc + personasSrc + capabilitiesSrc + memorySrc + opsSrc
  const client = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')

  // ── 子标签状态与 setter ──
  for (const marker of ['overviewSub', 'personasSub', 'capsSub', 'opsSub', 'setOverviewSub', 'setPersonasSub', 'setCapsSub', 'setOpsSub', 'setSubTab']) {
    assert.ok(storeSrc.includes(marker), `store.js 缺少 ${marker}`)
  }
  for (const marker of [
    "{ key: 'usage', label: '用量与体检' }",
    "{ key: 'trigger', label: '触发与屏蔽' }",
    "{ key: 'rhythm', label: '群聊节奏与安全' }",
    "{ key: 'visual', label: '视觉与语音' }",
    "{ key: 'bili', label: 'B 站集成' }",
    "{ key: 'window', label: '窗口与环境' }",
    "{ key: 'advanced', label: '高级与迁移' }",
  ]) {
    assert.ok(pagesAll.includes(marker), `子标签缺失：${marker}`)
  }
  assert.ok(uiSrc.includes('export function Subtabs') && uiSrc.includes('export function Fold'), 'ui.js 缺少 Subtabs/Fold')

  // ── 全局搜索索引 + 跳转高亮 + dirtyBar + 单启停按钮 ──
  assert.ok(appSrc.includes('const SETTING_INDEX = ['), 'app.js 缺少 SETTING_INDEX')
  const indexEntries = appSrc.match(/\{[^\n]*label:[^\n]*tab: '(?:overview|personas|capabilities|memory|ops)'[^\n]*\}/g) || []
  assert.ok(indexEntries.length >= 30, `SETTING_INDEX 条目应 >= 30，实际 ${indexEntries.length}`)
  for (const marker of ['focusCard: entry.cardKey', "classList.add('card-highlight')", "key === 'k'", 'SETTING_INDEX.filter', '.slice(0, 8)']) {
    assert.ok(appSrc.includes(marker), `app.js 缺少搜索契约 ${marker}`)
  }
  for (const marker of ['id="settingsSearch"', 'id="settingsSearchResults"', 'id="dirtyBar"', 'id="btnBridgeToggle"', 'id="sidebarCollapseBtn"']) {
    assert.ok(html.includes(marker), `index.html 缺少 ${marker}`)
  }
  assert.equal(html.includes('id="btnStart"') || html.includes('id="btnStop"'), false, '顶栏应只有单个启停按钮')
  assert.equal(html.includes('id="btnSave"') && html.includes('id="btnDiscard"') && html.includes('id="dirtyBar"'), true, '保存/放弃应归 dirtyBar')
  assert.ok(appSrc.includes('new ResizeObserver') && appSrc.includes("setProperty('--topbar-h'"), '缺少 ResizeObserver 动态 --topbar-h')
  assert.ok(appSrc.includes('SIDEBAR_KEY') && appSrc.includes('localStorage'), '缺少侧栏折叠记忆')

  // ── 缩放与视觉防线 ──
  for (const marker of [
    'overflow-x: clip;',
    'repeat(auto-fill, minmax(min(210px, 100%), 1fr))',
    'height: clamp(280px, 50vh, 520px)',
    'calc(100dvh - var(--topbar-h) - 82px)',
    'grid-template-columns: minmax(240px, 280px) minmax(0, 1fr)',
    'appearance: none;',
    'width: 36px;',
    '.subtabs',
    '.dirty-bar',
    '.card-highlight',
    'var(--topbar-h)',
    '[hidden] { display: none !important; }',
    '.field-row > input:not([type="checkbox"]):not([type="number"])',
    'overflow-wrap: anywhere',
  ]) {
    assert.ok(css.includes(marker), `console.css 缺少缩放/视觉防线：${marker}`)
  }
  const hardWidths = []
  for (const [name, src] of Object.entries({ overviewSrc, personasSrc, capabilitiesSrc, memorySrc, opsSrc, uiSrc })) {
    const re = /(?:width|minWidth):\s*'(\d+)px'/g
    let hit
    while ((hit = re.exec(src))) {
      if (hit[1] !== '8') hardWidths.push(`${name}:${hit[0]}`)
    }
  }
  assert.deepEqual(hardWidths, [], `残留写死的 px 宽度（应改 min(Npx, 100%)）：${hardWidths.join(', ')}`)

  // ── 按钮减法 / 折叠归位 ──
  assert.equal(overviewSrc.includes('配置单独绑定与权限'), false, 'overview 冗余跳转按钮应删除')
  assert.equal(overviewSrc.includes('管理人物卡与大事件'), false, 'overview 冗余跳转按钮应删除')
  assert.equal(overviewSrc.includes('查看实时日志与诊断'), false, 'overview 冗余跳转按钮应删除')
  assert.equal(capabilitiesSrc.includes('打开表情包工作台'), false, '偷图卡右上角重复按钮应删除')
  assert.ok(capabilitiesSrc.includes('浏览器窗口与队列维护'), 'capabilities 缺队列维护折叠区')
  assert.ok(capabilitiesSrc.includes('通道与高级参数'), 'capabilities 缺通道与高级参数折叠区')
  assert.ok(personasSrc.includes('展开详细配置'), 'personas 缺人设卡详细配置折叠')
  assert.ok(personasSrc.includes('安全防线（高级）'), 'personas 缺安全防线高级折叠')
  assert.equal(opsSrc.includes('群管与人设'), false, 'ops 旧页面名引用应清除')
  assert.ok(opsSrc.includes('请在「总览 → 状态与路由」绑定你的微信或群聊即可在微信里直接对话。'))
  assert.ok(opsSrc.includes('ops-connect') && opsSrc.includes('测：发到微信') && opsSrc.includes('测：灌一条进会话'))
  assert.ok(memorySrc.includes('⚙ 策略设置') && memorySrc.includes('memoryPolicyOpen'))
  assert.ok(opsSrc.includes("class: 'log-toolbar-row'"), 'ops 日志工具栏应为两行结构')

  // ── 3 处开关默认态反向 Bug 已修复 ──
  assert.ok(client.includes('checked: 配置.总开关 === true'), 'client_src 总开关默认态应为 === true')
  assert.equal(client.includes('checked: 配置.总开关 !== false'), false, 'client_src 总开关不应再 !== false')
  assert.ok(personasSrc.includes('checked: 配置.外人只能聊天 !== false'), '外人只能聊天默认态应为 !== false')
  assert.equal(personasSrc.includes('checked: Boolean(配置.外人只能聊天)'), false)
  assert.ok(memorySrc.includes('const 日记开 = 配置.日记 !== false'), '日记默认态应为 !== false')
  assert.equal(memorySrc.includes('const 日记开 = Boolean(配置.日记)'), false)

  // ── 8 处不准确 / 过时文案 ──
  assert.equal(client.includes('小鲸鱼'), false, 'client.js 不应硬编码人设名')
  assert.equal(capabilitiesSrc.includes('小鲸鱼'), false, 'capabilities 不应硬编码人设名')
  assert.equal(personasSrc.includes('小鲸鱼'), false, 'personas 不应硬编码人设名')
  assert.ok(capabilitiesSrc.includes('仅主动（对话中按需偷图）'))
  assert.ok(capabilitiesSrc.includes('仅点击「启动专用 Chrome」时使用'))
  assert.ok(capabilitiesSrc.includes('用于人物卡提炼、大事件总结与兜底识图；留空自动跟随 DSH 账号挑轻量模型'))
  assert.ok(personasSrc.includes('在微信里直接说「以后别理某某」'))
  assert.ok(personasSrc.includes('让 AI 设当前群定时提醒'))
  assert.ok(personasSrc.includes('只有 AI 号与本机机器人互接'))
  assert.ok(personasSrc.includes('冷处理 30 天无再犯自动解除'))
  assert.ok(personasSrc.includes('仅对纯群聊的非主人轮收窄工具面，主人轮与私聊自动恢复完整工具集'))
  assert.ok(personasSrc.includes('关掉 = 固定按上方「起攒 / 安静 / 封顶」三个基准秒数打包（不走点名快通道与热聊自适应）'))
  assert.ok(personasSrc.includes('建议优先填 wxid_xxx（也支持昵称，但群内存在改名风险）'))
  assert.ok(memorySrc.includes('默认 60 天，0 = 不按天数清'))
  assert.ok(memorySrc.includes('本地时间 HH:MM（默认 23:50）'))
})
