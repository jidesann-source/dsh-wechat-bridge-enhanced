// 2026-12-18 全量复查 AUD-01/02/03/04/05/10 纯逻辑回归单测（零真实微信、零真实网络、零真实浏览器）。
//   node --test tests/test_audit_20261218.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-20261218-'))
process.env.DSH_HOME = 临时家
for (const k of [
  'DSH_WECHAT_BRIDGE_HOST_LOG_FILE', 'DSH_WECHAT_BRIDGE_LOG_FILE',
  'DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE', 'DSH_WECHAT_BRIDGE_PY_EVENTS_FILE',
  'DSH_WECHAT_BRIDGE_LOG_LEVEL', 'DSH_WECHAT_BRIDGE_DEBUG_UNTIL_MS',
]) delete process.env[k]

const 测试令牌 = 'audit-token-20261218'
fs.writeFileSync(
  path.join(临时家, 'wechat-bridge-config.json'),
  JSON.stringify({
    总开关: false,
    令牌: 测试令牌,
    主人: ['wxid_owner_audit'],
    日志级别: 'INFO',
    调试模式截止: 0,
    日志结构化事件: false,
  }, null, 2),
  'utf8',
)

// 拦截所有 spawn：/memes-workbench/open 的真实实现会拉系统浏览器，测试只验证入参，不启动任何进程。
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
const { 路由前缀, 默认配置 } = await import('../lib/host/constants.js')
const { normalizeConfig } = await import('../lib/logic/config.js')
const { SAFE_CONFIG_KEYS, appendRotatingLog } = await import('../lib/host_ops.js')
const { createHostLogger, createDiagnosticRedactor, buildDiagnosticBundle } = await import('../lib/host_logger.js')
const { createHostRuntime, flushUsageSync } = await import('../lib/host/runtime.js')
const { createOutboxQueue } = await import('../lib/host/outbox_queue.js')
const { registerWxSay } = await import('../lib/host/tools/wx_say.js')
const { registerWxMemeSticker } = await import('../lib/host/tools/wx_meme_sticker.js')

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
全部上下文.push(...[]) // contexts are registered per test below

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
    setHeader(k, v) { resHeaders[String(k).toLowerCase()] = String(v) },
    end(chunk) { raw = chunk === undefined ? null : chunk; this.headersSent = true },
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
  return { statusCode: res.statusCode, headers: resHeaders, body: raw, json }
}

const 授权头 = { 'x-bridge-token': 测试令牌, 'content-type': 'application/json' }
const 八个全局名 = ['当前本机微信名', '桥进程', '已卸载', '表情表', '已知表情图库列表', '轮换状态', '最近模型报错', '桥接心跳']

test('AUD-01：双 apply 交错卸载，旧实例 cleanup 绝不影响新实例 rt / 不再写 globalThis', async () => {
  const a = makeCtx('')
  const b = makeCtx('')
  全部上下文.push(a, b)
  const api1 = apply(a.ctx)
  const api2 = apply(b.ctx)
  assert.ok(api1 && typeof api1.启动桥接 === 'function')
  for (const name of 八个全局名) {
    assert.equal(Object.prototype.hasOwnProperty.call(globalThis, name), false, `不应再向 globalThis 写 ${name}`)
  }
  // 旧实例先卸载：只应影响自己的 rt；修复前会把全局「已卸载」置 true 并误杀新实例。
  a.dispose()
  for (const name of 八个全局名) {
    assert.equal(Object.prototype.hasOwnProperty.call(globalThis, name), false, `卸载后 globalThis 仍无 ${name}`)
  }
  // 用新实例的启动前判断间接验证其 rt.已卸载 仍为 false（origin 为空，不 spawn 任何进程）。
  const startRes = await api2.启动桥接()
  assert.equal(String((startRes && startRes.说) || '').includes('插件已卸载'), false, JSON.stringify(startRes))
  assert.ok(api2.桥状态().运行中 === false)
  b.dispose()
})

test('AUD-02：诊断包 JSON/TXT 零命中 RealName/群名/令牌，双反斜杠与 logSummary 均脱敏', () => {
  const fakeLogger = {
    query: () => ({ items: [], totalMatched: 0, hasMore: false }),
    getSummary: () => ({
      日志级别: 'INFO',
      hostLogPath: 'C:\\Users\\RealName\\.dsh\\logs\\wechat-bridge-host.log',
      bridgeLogPath: 'C:/Users/RealName/.dsh/logs/wechat-bridge.log',
    }),
    buildTraceTimeline: () => ({
      ok: true,
      items: [
        { raw: 'C:\\Users\\RealName\\.dsh\\secret.txt', msg: 'C:/Users/RealName/secret.txt' },
        { raw: '/home/RealName/private.txt', msg: '/Users/RealName/private.txt' },
      ],
    }),
  }
  const config = {
    令牌: 'audit-super-secret-token',
    批量群: ['秘密讨论群'],
    默认会话: '默认私聊名',
    屏蔽规则: [{ target: '屏蔽对象', chat: '隐藏群', label: '屏蔽备注名' }],
  }
  const health = {
    微信在线: true,
    最近报错: { msg: 'C:\\Users\\RealName\\AppData\\secret.txt', where: 'C:/Users/RealName/x' },
  }
  const json = buildDiagnosticBundle({ logger: fakeLogger, config, health, traceId: 'tr_audit_1', format: 'json' })
  assert.equal(json.ok, true)
  for (const secret of ['RealName', 'audit-super-secret-token', '秘密讨论群', '默认私聊名', '屏蔽对象', '隐藏群', '屏蔽备注名']) {
    assert.equal(json.content.includes(secret), false, `诊断 JSON 不应包含 ${secret}`)
  }
  assert.ok(json.content.includes('<USER>'))
  const txt = buildDiagnosticBundle({ logger: fakeLogger, config, health, traceId: 'tr_audit_1', format: 'txt' })
  assert.equal(txt.content.includes('RealName'), false, '诊断 TXT 也不应包含用户名')

  const redact = createDiagnosticRedactor({}, { maskChatText: true })
  const rawJson = JSON.stringify({ win: 'C:\\Users\\RealName\\x', fwd: 'C:/Users/RealName/y', unix: '/home/RealName/z' })
  const redacted = redact(rawJson)
  assert.equal(redacted.includes('RealName'), false)
  assert.match(redacted, /C:\\\\Users\\\\<USER>/, 'JSON 双反斜杠路径也应命中')
  assert.equal(redact('「这是短句秘密」').includes('这是短句秘密'), false, '短聊天正文也要掩码')
})

test('AUD-03：/memes-workbench/open 只发一次性 ticket；兑换 302 + HttpOnly Cookie；重放 403', async () => {
  const c = makeCtx('http://127.0.0.1:18080')
  全部上下文.push(c)
  apply(c.ctx)
  spawnCalls.length = 0
  const 授权同源头 = { ...授权头, origin: 'http://127.0.0.1:18080', 'sec-fetch-site': 'same-origin' }
  const open = await 调(c, '/memes-workbench/open', { method: 'POST', headers: 授权同源头, body: {} })
  assert.equal(open.statusCode, 200)
  assert.equal(open.json.ok, true)
  const openUrl = new URL(open.json.url)
  assert.equal(openUrl.searchParams.get('token'), null, 'URL 不得带长期令牌')
  assert.equal(open.json.url.includes(测试令牌), false)
  const ticket = openUrl.searchParams.get('ticket')
  assert.ok(ticket && ticket.length >= 32)
  const spawnedText = spawnCalls.flat().map((x) => String(x)).join(' ')
  assert.ok(spawnedText.includes('rundll32.exe') || spawnedText.includes('open') || spawnedText.includes('xdg-open'))
  assert.ok(spawnedText.includes(ticket), '命令行传的应为一次性 ticket，不是长期令牌')
  assert.equal(spawnedText.includes(测试令牌), false)

  const navHeaders = { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' }
  const redeem = await 调(c, `/memes-workbench?ticket=${encodeURIComponent(ticket)}`, { headers: navHeaders })
  assert.equal(redeem.statusCode, 302)
  assert.equal(redeem.headers.location, `${路由前缀}/memes-workbench`)
  assert.match(redeem.headers['set-cookie'] || '', /HttpOnly/)
  assert.match(redeem.headers['set-cookie'] || '', /SameSite=Strict/)
  assert.match(redeem.headers['set-cookie'] || '', /Path=\/dsh-wechat-bridge/)

  const replay = await 调(c, `/memes-workbench?ticket=${encodeURIComponent(ticket)}`, { headers: navHeaders })
  assert.equal(replay.statusCode, 403, '一次性票据兑换后必须立刻作废')

  const cookie = String(redeem.headers['set-cookie'] || '').split(';')[0]
  const page = await 调(c, '/memes-workbench', { headers: { cookie, 'sec-fetch-site': 'same-origin' } })
  assert.equal(page.statusCode, 200)
  assert.ok(String(page.body || '').includes('微信桥'))
  c.dispose()
})

test('AUD-03b：工作台 Cookie 只认工作台路径，且不绕过 method/Origin/sec-fetch-site/content-type 校验', async () => {
  const c = makeCtx('http://127.0.0.1:18080')
  全部上下文.push(c)
  apply(c.ctx)
  spawnCalls.length = 0
  const open = await 调(c, '/memes-workbench/open', {
    method: 'POST',
    headers: { ...授权头, origin: 'http://127.0.0.1:18080', 'sec-fetch-site': 'same-origin' },
    body: {},
  })
  assert.equal(open.statusCode, 200)
  const ticket = new URL(open.json.url).searchParams.get('ticket')
  assert.ok(ticket)
  const redeem = await 调(c, `/memes-workbench?ticket=${encodeURIComponent(ticket)}`, {
    headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
  })
  assert.equal(redeem.statusCode, 302)
  const cookie = String(redeem.headers['set-cookie'] || '').split(';')[0]
  assert.match(cookie, /^dsh_wxbridge_wb=/)

  const cookieJson = { cookie, 'content-type': 'application/json' }
  // 只有 Cookie + 合法 JSON 的 POST：凭证成立且请求形态校验通过，工作台路由放行。
  const allowed = await 调(c, '/memes/packs', { method: 'POST', headers: cookieJson, body: {} })
  assert.equal(allowed.statusCode, 200, JSON.stringify(allowed.json))
  assert.equal(allowed.json?.ok, true)

  // 全站配置 / 设置保存 / 桥接启停等管理写路由绝不接受工作台 Cookie。
  for (const p of ['/config/import-safe', '/save', '/bridge/start', '/bridge/stop']) {
    const r = await 调(c, p, { method: 'POST', headers: cookieJson, body: {} })
    assert.equal(r.statusCode, 403, `${p} 不应被工作台 Cookie 放行`)
    assert.equal(r.json?.ok, false)
  }

  // method：写路由的 GET 即使带合法 Cookie 也必须 405，不得被 Cookie 覆盖。
  const wrongMethod = await 调(c, '/memes/packs/create', { method: 'GET', headers: { cookie } })
  assert.equal(wrongMethod.statusCode, 405)

  // Origin：非同源 Origin 即使 Cookie + 合法 JSON + same-origin 也必须拒绝。
  const badOrigin = await 调(c, '/memes/packs/create', {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/json',
      origin: 'http://evil.example',
      'sec-fetch-site': 'same-origin',
    },
    body: { id: 'audit-bad-origin' },
  })
  assert.equal(badOrigin.statusCode, 403)

  // sec-fetch-site：cross-site 即使 Cookie + 同源 Origin + JSON 也必须拒绝。
  const badSite = await 调(c, '/memes/packs/create', {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:18080',
      'sec-fetch-site': 'cross-site',
    },
    body: { id: 'audit-bad-site' },
  })
  assert.equal(badSite.statusCode, 403)

  // content-type：同源浏览器头但非 application/json 的写请求必须拒绝。
  const badContentType = await 调(c, '/memes/packs/create', {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'text/plain',
      origin: 'http://127.0.0.1:18080',
      'sec-fetch-site': 'same-origin',
    },
    body: { id: 'audit-bad-ct' },
  })
  assert.equal(badContentType.statusCode, 403)
  c.dispose()
})

test('AUD-04：同一心跳周期连续两次 set_log_level，heartbeat 只取到最新 payload（LWW）', async () => {
  const c = makeCtx('http://127.0.0.1:18080')
  全部上下文.push(c)
  apply(c.ctx)
  const hbBody = { 微信在线: true, UIA存活: true }
  await 调(c, '/heartbeat', { method: 'POST', headers: 授权头, body: hbBody })
  const first = await 调(c, '/logs/level', { method: 'POST', headers: 授权头, body: { debugMinutes: 15, persist: false } })
  assert.equal(first.statusCode, 200)
  const d1 = Number(first.json?.日志摘要?.debugUntilMs)
  const second = await 调(c, '/logs/level', { method: 'POST', headers: 授权头, body: { debugMinutes: 45, persist: false } })
  assert.equal(second.statusCode, 200)
  const d2 = Number(second.json?.日志摘要?.debugUntilMs)
  assert.ok(d2 > d1)
  const hb = await 调(c, '/heartbeat', { method: 'POST', headers: 授权头, body: hbBody })
  assert.equal(hb.statusCode, 200)
  const cmds = Array.isArray(hb.json?.commands) ? hb.json.commands : []
  const setcmds = cmds.filter((x) => x && x.action === 'set_log_level')
  assert.equal(setcmds.length, 1, '同 action 队列只保留一条')
  assert.equal(Number(setcmds[0].payload.debugUntilMs), d2, '必须是后一次写入的新策略')
  c.dispose()
})

test('AUD-05：3 个弹子窗配置键进入默认配置/归一化/Safe 导出/前端生成物；毫秒键 1000..60000 夹紧', () => {
  assert.equal(默认配置.最小化自动弹子窗, true)
  assert.equal(默认配置.托盘隐藏自动弹子窗, true)
  assert.equal(默认配置.隐藏主窗弹子窗空闲毫秒, 8000)
  assert.equal(normalizeConfig({ 隐藏主窗弹子窗空闲毫秒: 5 }, 默认配置).隐藏主窗弹子窗空闲毫秒, 1000)
  assert.equal(normalizeConfig({ 隐藏主窗弹子窗空闲毫秒: 999999 }, 默认配置).隐藏主窗弹子窗空闲毫秒, 60000)
  assert.equal(normalizeConfig({ 最小化自动弹子窗: false }, 默认配置).最小化自动弹子窗, false)
  assert.equal(normalizeConfig({ 托盘隐藏自动弹子窗: false }, 默认配置).托盘隐藏自动弹子窗, false)
  for (const k of ['最小化自动弹子窗', '托盘隐藏自动弹子窗', '隐藏主窗弹子窗空闲毫秒']) {
    assert.ok(SAFE_CONFIG_KEYS.includes(k), `SAFE_CONFIG_KEYS 缺 ${k}`)
  }
  const opsPage = fs.readFileSync(new URL('../lib/assets/console/pages/ops.js', import.meta.url), 'utf8')
  for (const s of ['最小化自动弹子窗', '托盘隐藏自动弹子窗', '隐藏主窗弹子窗空闲毫秒', '主窗最小化时也自动弹子窗', '主窗收在托盘时也自动弹子窗']) {
    assert.ok(opsPage.includes(s), `lib/assets/console/pages/ops.js 缺 ${s}`)
  }
})

test('AUD-10：同毫秒同 msg 但 fields 不同的两条事件不被 traceTimeline 误去重', () => {
  const dir = fs.mkdtempSync(path.join(临时家, 'log-'))
  const logger = createHostLogger({
    logDir: dir,
    hostLogFile: path.join(dir, 'host.log'),
    bridgeLogFile: path.join(dir, 'bridge.log'),
    hostEventsFile: path.join(dir, 'host-events.jsonl'),
    bridgeEventsFile: path.join(dir, 'py-events.jsonl'),
    getConfig: () => ({ 日志级别: 'INFO', 日志结构化事件: false }),
  })
  const 原DateNow = Date.now
  const fixed = 1790000000123
  Date.now = () => fixed
  try {
    logger.info('mod', '同毫秒事件', { traceId: 'tr_same_ms', fields: { seq: 1 } })
    logger.info('mod', '同毫秒事件', { traceId: 'tr_same_ms', fields: { seq: 2 } })
  } finally {
    Date.now = 原DateNow
  }
  const tl = logger.buildTraceTimeline('tr_same_ms')
  assert.equal(tl.ok, true)
  assert.equal(tl.summary.count, 2, '同一毫秒同 msg 但 fields/raw 不同必须保留两条')
  assert.equal(tl.items.length, 2)
})

test('AUD-10b：appendRotatingLog 连续写入仍按 2 秒 statAt 校准，目录被删后 catch 清理可自愈', () => {
  const dir = fs.mkdtempSync(path.join(临时家, 'rot-audit-'))
  const logPath = path.join(dir, 'host.log')
  fs.writeFileSync(logPath, '', 'utf8')
  const 原DateNow = Date.now
  let now = 1790000000000
  Date.now = () => now
  try {
    const maxBytes = 64 * 1024
    const chunk = 'A'.repeat(40 * 1024) + '\n'
    assert.equal(appendRotatingLog(logPath, chunk, { maxBytes, backupCount: 2 }), true)
    fs.writeFileSync(logPath, '', 'utf8') // 外部截断，但内存缓存仍记着 40KB+
    now += 500
    assert.equal(appendRotatingLog(logPath, chunk, { maxBytes, backupCount: 2 }), true)
    now += 1600 // 距上次真正 stat 已 2.1 秒；距上次 append 仅 1.6 秒
    assert.equal(appendRotatingLog(logPath, 'tail\n', { maxBytes, backupCount: 2 }), true)
    assert.equal(fs.existsSync(`${logPath}.1`), false, '连续写入超过 2 秒必须重新 stat 校准，不能拿旧缓存误旋转')
    assert.equal(fs.statSync(logPath).size, 40 * 1024 + 1 + 'tail\n'.length)
    assert.ok(fs.readFileSync(logPath, 'utf8').endsWith('tail\n'))
  } finally {
    Date.now = 原DateNow
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const healParent = path.join(临时家, 'rot-audit-heal')
  const healDir = path.join(healParent, 'nested')
  const healPath = path.join(healDir, 'host.log')
  try {
    assert.equal(appendRotatingLog(healPath, 'first\n'), true)
    fs.rmSync(healDir, { recursive: true, force: true })
    assert.equal(appendRotatingLog(healPath, 'after-delete\n'), false)
    assert.equal(appendRotatingLog(healPath, 'after-heal\n'), true)
    assert.match(fs.readFileSync(healPath, 'utf8'), /after-heal/)
  } finally {
    fs.rmSync(healParent, { recursive: true, force: true })
  }
})

test('LOG-DEBUG-0：runtimeOverride 未设置时沿用磁盘值，显式 debugMinutes:0 覆盖并持久化写 0', async () => {
  const dir = fs.mkdtempSync(path.join(临时家, 'logger-zero-'))
  const cfg = { 日志级别: 'WARN', 调试模式截止: Date.now() + 60_000, 日志结构化事件: false }
  const logger = createHostLogger({
    logDir: dir,
    hostLogFile: path.join(dir, 'host.log'),
    bridgeLogFile: path.join(dir, 'bridge.log'),
    hostEventsFile: '',
    bridgeEventsFile: '',
    getConfig: () => cfg,
  })
  try {
    assert.equal(logger.getSummary().effectiveLevel, 'DEBUG', '未设置运行期覆盖时应沿用磁盘旧调试截止')
    const s0 = logger.setLevelPolicy({ debugMinutes: 0 })
    assert.equal(s0.debugUntilMs, 0)
    assert.equal(s0.effectiveLevel, 'WARN', '显式 0 必须压过磁盘里仍为未来的旧值')
    assert.equal(logger.getSummary().effectiveLevel, 'WARN')
    assert.equal(logger.debug('host', '关闭后应被挡'), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const c = makeCtx('http://127.0.0.1:18080')
  全部上下文.push(c)
  const cfgPath = path.join(临时家, 'wechat-bridge-config.json')
  const 原配置文本 = fs.readFileSync(cfgPath, 'utf8')
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({
      总开关: false,
      令牌: 测试令牌,
      主人: ['wxid_owner_audit'],
      日志级别: 'INFO',
      调试模式截止: Date.now() + 600_000,
      日志结构化事件: false,
    }, null, 2), 'utf8')
    apply(c.ctx)
    const res = await 调(c, '/logs/level', { method: 'POST', headers: 授权头, body: { debugMinutes: 0 } })
    assert.equal(res.statusCode, 200, JSON.stringify(res.json))
    assert.equal(res.json.ok, true)
    assert.equal(res.json.saved, true)
    assert.equal(Number(res.json.日志摘要.debugUntilMs), 0)
    assert.notEqual(res.json.日志摘要.effectiveLevel, 'DEBUG')
    const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    assert.equal(Number(saved.调试模式截止), 0, '/logs/level 关闭调试时必须直接把持久化截止写成 0')
  } finally {
    fs.writeFileSync(cfgPath, 原配置文本, 'utf8')
    c.dispose()
  }
})

test('DIAG-REDACT：@chatroom 后接下划线等文件名后缀时也必须脱敏群号', () => {
  const redact = createDiagnosticRedactor({}, { maskChatText: false })
  const filename = redact('C:\\tmp\\43019262253@chatroom_13324.jpg')
  assert.equal(filename.includes('43019262253@chatroom'), false, filename)
  assert.match(filename, /room_\*\*\*[0-9a-f]{4}_13324\.jpg/)

  const plain = redact('群 43019262253@chatroom 消息')
  assert.equal(plain.includes('43019262253@chatroom'), false, plain)
  assert.match(plain, /room_\*\*\*[0-9a-f]{4}/)

  // 负前瞻仍要求 @chatroom 后不是字母数字（_ 允许，字母数字仍是别的标识，不误伤）。
  assert.equal(redact('43019262253@chatroomabc'), '43019262253@chatroomabc')
})

test('P1 ND-01：runtime 读配置按 statSync 元数据缓存并返回克隆，写配置/刷新立即生效', () => {
  const cfgPath = path.join(临时家, 'wechat-bridge-config.json')
  const 原配置文本 = fs.readFileSync(cfgPath, 'utf8')
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({
      总开关: false, 日志级别: 'INFO', 调试模式截止: 0, 填充: 'a',
    }, null, 2), 'utf8')
    const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
    const c1 = rt.读配置()
    assert.equal(c1.日志级别, 'INFO')
    c1.日志级别 = 'ERROR'
    assert.equal(rt.读配置().日志级别, 'INFO', '读配置必须返回克隆，外部修改不能污染缓存')

    fs.writeFileSync(cfgPath, JSON.stringify({
      总开关: false, 日志级别: 'WARN', 调试模式截止: 0, 填充: 'bbbbbbbbbb',
    }, null, 2), 'utf8')
    assert.equal(rt.读配置().日志级别, 'WARN', '文件 metadata 变化后应重新读盘')

    assert.equal(rt.写配置({ ...rt.读配置(), 日志级别: 'DEBUG' }), true)
    assert.equal(rt.读配置().日志级别, 'DEBUG', '写配置成功后应主动刷新/失效缓存')

    fs.writeFileSync(cfgPath, JSON.stringify({
      总开关: false, 日志级别: 'ERROR', 调试模式截止: 0,
    }, null, 2), 'utf8')
    assert.equal(rt.刷新配置缓存().日志级别, 'ERROR', '外部修改后可主动刷新配置缓存')
  } finally {
    fs.writeFileSync(cfgPath, 原配置文本, 'utf8')
  }
})

test('P1 ND-01：host_logger 被丢弃的低级别日志走短缓存，不再每条触发 getConfig', () => {
  const dir = fs.mkdtempSync(path.join(临时家, 'logger-fastdrop-'))
  let getConfigCalls = 0
  const logger = createHostLogger({
    logDir: dir,
    hostLogFile: '',
    bridgeLogFile: '',
    hostEventsFile: '',
    bridgeEventsFile: '',
    getConfig: () => {
      getConfigCalls += 1
      return { 日志级别: 'INFO', 调试模式截止: 0, 日志结构化事件: false }
    },
  })
  try {
    for (let i = 0; i < 20; i += 1) assert.equal(logger.debug('host', `丢弃-${i}`), null)
    assert.equal(getConfigCalls, 1, '连续被丢弃的 DEBUG 不应每条都触发 getConfig')
    logger.setLevelPolicy({ level: 'DEBUG' })
    assert.ok(logger.debug('host', '显式切换后立刻可见'))
    assert.ok(getConfigCalls >= 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('P1 ND-03：核心桥接路由 loopback / CSRF / 前置令牌守卫，兼容 body 令牌', async () => {
  const { safeEqualToken } = await import('../lib/host_logic.js')
  assert.equal(safeEqualToken('same-token', 'same-token'), true)
  assert.equal(safeEqualToken('same-token', 'diff-token'), false)
  assert.equal(safeEqualToken('short', 'longer-token'), false)
  assert.doesNotThrow(() => safeEqualToken(null, undefined))

  const c = makeCtx('http://127.0.0.1:18080')
  全部上下文.push(c)
  apply(c.ctx)
  for (const p of ['/receive', '/vision-prewarm', '/outbox', '/outbox/ack', '/heartbeat', '/send', '/profile-samples']) {
    const r = await 调(c, p, { method: 'POST', headers: 授权头, body: {}, remoteAddress: '10.0.0.2' })
    assert.equal(r.statusCode, 403, `${p} 非回环地址必须 403`)
  }
  for (const badHeaders of [
    { origin: 'https://evil.example' },
    { 'sec-fetch-site': 'cross-site' },
    { referer: 'https://evil.example/page' },
  ]) {
    const r = await 调(c, '/heartbeat', {
      method: 'POST',
      headers: { ...授权头, ...badHeaders },
      body: { 微信在线: true, UIA存活: true },
    })
    assert.equal(r.statusCode, 403, `浏览器跨站头应拒绝: ${JSON.stringify(badHeaders)}`)
  }
  // Python 桥接形态：无浏览器头 + 请求头令牌，放行。
  const pythonLike = await 调(c, '/heartbeat', {
    method: 'POST',
    headers: { host: '127.0.0.1:18080', 'content-type': 'application/json', 'x-bridge-token': 测试令牌 },
    body: { 微信在线: true, UIA存活: true },
  })
  assert.equal(pythonLike.statusCode, 200)
  assert.equal(pythonLike.json?.ok, true)

  // 兼容 body.token：未带头令牌但带 body 令牌，通过 loopback + CSRF 后放行。
  const bodyToken = await 调(c, '/heartbeat', {
    method: 'POST',
    headers: { host: '127.0.0.1:18080', 'content-type': 'application/json' },
    body: { token: 测试令牌, 微信在线: true, UIA存活: true },
  })
  assert.equal(bodyToken.statusCode, 200)
  assert.equal(bodyToken.json?.ok, true)

  const wrongBodyToken = await 调(c, '/heartbeat', {
    method: 'POST',
    headers: { host: '127.0.0.1:18080', 'content-type': 'application/json' },
    body: { token: 'wrong-token', 微信在线: true },
  })
  assert.equal(wrongBodyToken.statusCode, 401)

  // 请求头带错误令牌：在读体前直接 401，不能消费大包/请求体。
  let chunksRead = 0
  const handler = c.routes.get(`${路由前缀}/heartbeat`)
  const res = {
    statusCode: 200,
    setHeader() {},
    end(chunk) { this.raw = chunk },
  }
  const req = {
    url: `${路由前缀}/heartbeat`,
    method: 'POST',
    headers: { host: '127.0.0.1:18080', 'x-bridge-token': 'wrong-header-token', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      chunksRead += 1
      yield Buffer.from('{}')
    },
  }
  await handler(req, res)
  assert.equal(res.statusCode, 401)
  assert.equal(chunksRead, 0, '错误头令牌应在读体前拒绝')
})

function 建工具环境() {
  const specs = new Map()
  const 压入 = []
  const rt = {
    活跃Trace表: new Map(),
    轮来源: new Map(),
    回给表: new Map(),
    回批表: new Map(),
    外人轮: new Set(),
    本轮出站组: new Map(),
    本轮只图: new Set(),
    本轮已发图: new Set(),
    本轮续聊: new Set(),
    工具已发: new Set(),
    测试轮: new Set(),
    当前说话人: new Map(),
    聊天码: new Map(),
    读配置: () => ({
      试运行: false,
      单轮最多发条数: 0,
      屏蔽规则: [],
      屏蔽系统号: false,
      静态梗图可偷: true,
      主人: [],
      主人显示名: '',
      绑定: [],
      默认会话: '',
    }),
    解析当前或唯一绑定聊: () => '测试私聊',
    剥离并消费出站暗记: (text) => ({
      text: String(text == null ? '' : text),
      hasDirectives: false,
      repliedOnly: false,
      nicknameDirectives: [],
      nicknameResults: [],
    }),
    摘沉默: (text) => ({ silent: false, text: String(text == null ? '' : text) }),
    取会话表情表: () => [],
    取最近表情避重: () => [],
    取聊天记忆桶: () => '',
    摘表情标记: (text) => ({
      文本: String(text == null ? '' : text),
      图: [],
      命中: [],
      命中路径: [],
      丢弃: [],
    }),
    摘贴纸引用: (text) => {
      const raw = String(text == null ? '' : text)
      const has = /\[表情包#[0-9a-fA-F]{8}\]/.test(raw)
      return {
        文本: has ? raw.replace(/\[表情包#[0-9a-fA-F]{8}\]/g, '') : raw,
        图: has ? ['/tmp/fake-sticker.gif'] : [],
      }
    },
    取贴纸引用: () => ({
      path: '/tmp/fake-sticker.gif',
      md5: '0123456789abcdef0123456789abcdef',
      caption: '',
      sender: '',
    }),
    安全贴纸路径: (p) => p,
    新id: (() => { let n = 0; return () => `audit_tool_${++n}` })(),
    拆出站段: (text) => [String(text == null ? '' : text)],
    猜群聊: () => false,
    压队列: (item) => { 压入.push(item); return [item] },
    记录反杀命中: () => {},
    记最近已发表情: () => {},
    记表情回复结果: () => {},
    记账: () => {},
    取会话人设信息: () => ({ persona: null }),
    应用AI外号暗记: () => [],
    格式化外号执行注: () => '',
    执行偷表情: async () => ({ ok: false, 说: 'mock' }),
    聊天到会话: () => '',
    推反馈: () => {},
    是主人: () => true,
  }
  const env = {
    rt,
    参数表: (o) => o,
    输出: {},
    注册托管工具: (spec) => { specs.set(spec.name, spec); return () => {} },
    解析聊天外号: (_cfg, chat) => ({ ok: true, chat }),
  }
  registerWxSay(env)
  registerWxMemeSticker(env)
  return { rt, specs, 压入 }
}

test('TOOL-TRACE：wx_say / wx_meme / wx_sticker 入队从活跃Trace表按会话键继承 trace 三件套', async () => {
  const { rt, specs, 压入 } = 建工具环境()
  for (const name of ['wx_say', 'wx_meme', 'wx_sticker']) {
    assert.ok(specs.get(name), `工具未注册: ${name}`)
  }
  const 键 = 'audit-trace-session'
  const 活跃 = {
    traceId: 'tr_tool_audit0001',
    msgId: 'msg_tool_audit1',
    receivedAtMs: 1700000000123,
    chat: '测试私聊',
    chatId: '12345@chatroom',
    startedAtMs: Date.now(),
  }
  rt.活跃Trace表.set(键, 活跃)
  rt.轮来源.set(键, 'wechat')
  rt.回给表.set(键, '测试私聊')
  const 执行 = { agent: { session: { id: `session-${键}` } } }
  const cases = [
    ['wx_say', { text: '工具 trace 测试' }],
    ['wx_meme', { meme: '[表情包#abcdef12]' }],
    ['wx_sticker', { action: 'send', handle: 'abcdef12' }],
  ]
  for (const [name, args] of cases) {
    压入.length = 0
    const result = await specs.get(name).execute(args, 执行)
    assert.equal(result && result.ok, true, `${name}: ${JSON.stringify(result)}`)
    assert.equal(压入.length, 1, `${name} 应压入 1 条`)
    assert.equal(压入[0].traceId, 活跃.traceId, `${name} traceId`)
    assert.equal(压入[0].msgId, 活跃.msgId, `${name} msgId`)
    assert.equal(压入[0].receivedAtMs, 活跃.receivedAtMs, `${name} receivedAtMs`)
  }
})

test('OUTBOX-TRACE：压队列未显式带 trace 时从活跃Trace表兜底并按会话键/聊天匹配', () => {
  const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  const file = path.join(临时家, 'audit-outbox-trace-fallback.json')
  fs.writeFileSync(file, JSON.stringify({ 消息: [] }), 'utf8')
  rt.outbox.length = 0
  rt.出站队列文件 = file
  rt.读人物卡 = () => null
  rt.取聊天记忆桶 = () => ''
  createOutboxQueue(rt)
  rt.宿主日志条.length = 0
  rt.最近错误.length = 0

  const receivedAtMs = 1700000000999
  rt.活跃Trace表.set('sess-fallback', {
    traceId: 'tr_outbox_fallback01',
    msgId: 'msg_outbox_fb1',
    receivedAtMs,
    chat: '测试兜底聊',
    chatId: '12345678@chatroom',
    startedAtMs: Date.now(),
  })

  const byChat = rt.压队列({ text: '兜底按聊天', chat: '测试兜底聊', isGroup: false })
  assert.equal(byChat.length, 1)
  assert.equal(byChat[0].traceId, 'tr_outbox_fallback01')
  assert.equal(byChat[0].msgId, 'msg_outbox_fb1')
  assert.equal(byChat[0].receivedAtMs, receivedAtMs)

  const byKey = rt.压队列({ text: '兜底按键', chat: '另一个聊', isGroup: false, 会话键: 'sess-fallback' })
  assert.equal(byKey.length, 1)
  assert.equal(byKey[0].traceId, 'tr_outbox_fallback01')
  assert.equal(byKey[0].msgId, 'msg_outbox_fb1')
  assert.equal(byKey[0].receivedAtMs, receivedAtMs)

  const explicit = rt.压队列({
    text: '显式优先',
    chat: '测试兜底聊',
    isGroup: false,
    traceId: 'tr_explicit123',
    msgId: 'msg_explicit',
    receivedAtMs: 1700000000111,
  })
  assert.equal(explicit[0].traceId, 'tr_explicit123')
  assert.equal(explicit[0].msgId, 'msg_explicit')
  assert.equal(explicit[0].receivedAtMs, 1700000000111)

  assert.ok(rt.宿主日志条.some((x) => x.event === 'outbox.enq' && x.traceId === 'tr_outbox_fallback01'))
})

test('P2 ND-07：挂工具闸只注册单个根 effect，cleanupSessionRuntime 主动 off 并清键', async () => {
  const { createSessionLifecycle } = await import('../lib/host/session_lifecycle.js')
  const effects = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn, label) {
      try {
        const d = fn()
        if (typeof d === 'function') effects.push({ d, label: String(label || '') })
      } catch {}
      return () => {}
    },
  }
  const rt = createHostRuntime(ctx)
  createSessionLifecycle(rt)
  const 根工具闸 = effects.find((x) => x.label.includes('工具闸统一清理'))
  assert.ok(根工具闸, '应存在单个工具闸统一清理根 effect')
  const effectCountAfterInit = effects.length
  let offCalls = 0
  const agent = {
    ctx: {
      tools: {
        guard: () => () => { offCalls += 1 },
      },
    },
  }
  rt.挂工具闸(agent, 'nd07-session-a')
  rt.挂工具闸(agent, 'nd07-session-b')
  assert.equal(effects.length, effectCountAfterInit, '每次挂工具闸不得再新增常驻根 effect')
  assert.equal(rt.工具闸卸载Map.size, 2)
  assert.equal(rt.挂了工具闸.size, 2)
  rt.cleanupSessionRuntime('nd07-session-a')
  assert.equal(offCalls, 1, 'cleanupSessionRuntime 必须主动调用旧键 off()')
  assert.equal(rt.工具闸卸载Map.has('nd07-session-a'), false)
  assert.equal(rt.挂了工具闸.has('nd07-session-a'), false)
  根工具闸.d()
  assert.equal(offCalls, 2, '根级统一清理应释放剩余会话工具闸')
  assert.equal(rt.工具闸卸载Map.size, 0)
})

test('P2 ND-10：用量账本 readJsonWithBackup + 内存缓存 + 防抖落盘 + flushUsageSync', () => {
  const usagePath = path.join(临时家, 'wechat-bridge-usage.json')
  const bakPath = `${usagePath}.bak`
  for (const p of [usagePath, bakPath]) {
    try { fs.unlinkSync(p) } catch {}
  }
  const initial = {
    users: {
      wxid_nd10: {
        name: '甲', input: 10, output: 5, cacheRead: 2, turns: 1,
        days: { '2026-01-01': { input: 10, output: 5, cacheRead: 2, turns: 1 } },
      },
    },
  }
  fs.writeFileSync(usagePath, JSON.stringify(initial), 'utf8')
  const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  assert.equal(rt.读用量().users.wxid_nd10.input, 10)
  const 副本 = rt.读用量()
  副本.users.wxid_nd10.input = 999
  assert.equal(rt.读用量().users.wxid_nd10.input, 10, '读用量返回克隆，不污染进程内缓存')

  rt.记用量('wxid_nd10', '甲', { inputTokens: 3, outputTokens: 4, cacheReadTokens: 1 })
  assert.equal(
    JSON.parse(fs.readFileSync(usagePath, 'utf8')).users.wxid_nd10.input,
    10,
    '防抖期内不应同步写盘',
  )
  assert.equal(flushUsageSync(), true)
  const saved1 = JSON.parse(fs.readFileSync(usagePath, 'utf8'))
  assert.equal(saved1.users.wxid_nd10.input, 13)
  assert.equal(saved1.users.wxid_nd10.output, 9)
  assert.ok(fs.existsSync(bakPath), 'atomicWriteJsonSync backup:true 应生成 .bak')

  rt.记用量('wxid_nd10', '甲', { inputTokens: 2, outputTokens: 0, cacheReadTokens: 0 })
  assert.equal(flushUsageSync(), true)
  const saved2 = JSON.parse(fs.readFileSync(usagePath, 'utf8'))
  assert.equal(saved2.users.wxid_nd10.input, 15)
  assert.equal(JSON.parse(fs.readFileSync(bakPath, 'utf8')).users.wxid_nd10.input, 13)

  // 主文件损坏时从 .bak 备份恢复
  fs.writeFileSync(usagePath, '{broken', 'utf8')
  const rt2 = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  assert.equal(rt2.读用量().users.wxid_nd10.input, 13)
  for (const p of [usagePath, bakPath]) {
    try { fs.unlinkSync(p) } catch {}
  }
})

test('P2 ND-14：概况同请求复用配置/提醒/人物卡快照，表情图库空列表后台单飞缓存', async () => {
  const { registerHttpRoutes } = await import('../lib/host/http_routes.js')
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
    get() { return undefined },
    webServer: {
      getOrigin() { return 'http://127.0.0.1:18080' },
      register(opts) { routes.set(opts.path, opts.handler); return () => {} },
    },
    workspaceRegistry: { list() { return [] } },
    tools: { list() { return [] }, view() { return [] } },
  }
  const rt = createHostRuntime(ctx)
  let 读配置次数 = 0
  let 读提醒次数 = 0
  let 读人物次数 = 0
  let 扫描次数 = 0
  const 配置 = {
    总开关: false, 令牌: '', 默认会话: '', 绑定: [], 人设列表: [],
    人设独立记忆: false, 视觉走宿主账号: false, 批量群: [], 屏蔽规则: [],
    屏蔽系统号: false, 主人: [],
  }
  rt.读配置 = () => { 读配置次数 += 1; return 配置 }
  rt.读提醒表 = () => { 读提醒次数 += 1; return [] }
  rt.读人物卡 = () => { 读人物次数 += 1; return {} }
  rt.会话清单 = () => []
  rt.桥状态 = () => ({})
  rt.找微信工作区 = () => null
  rt.工作区列表 = () => []
  rt.工作区Agents信息 = () => ({ exists: false, length: 0, path: '' })
  rt.探测能力体检B站工具 = () => ''
  rt.宿主看图可用 = () => false
  rt.今日视频配额概览 = () => ({})
  rt.列出活跃记忆桶 = () => [{ id: '', label: '默认共享桶', isolated: false }]
  rt.读偷图库 = () => ({})
  rt.最近聊天列 = () => []
  rt.膨胀会话列 = () => []
  rt.取会话人设信息 = () => ({ workspaceId: '', bucketId: '', persona: null, isolated: false })
  rt.反重力运行器 = { getSnapshot: () => ({}) }
  rt.agyAcpPool = { getStatus: () => ({}) }
  rt.drawManager = { getStatus: () => ({}) }
  rt.看图缓存条数 = () => 0
  rt.本地扫描全量表情图库 = () => {
    扫描次数 += 1
    return { packs: [{ id: 'pack-cache-1' }] }
  }
  registerHttpRoutes(rt)
  const handler = routes.get(`${路由前缀}/state`)
  assert.ok(handler)
  assert.equal(typeof rt.概况, 'function')
  const r1 = await rt.概况()
  assert.equal(r1.ok, true, JSON.stringify(r1))
  assert.equal(读配置次数, 1, '非 lite 概况同一请求只应读一次配置')
  assert.equal(读提醒次数, 1, '同一请求只应读一次提醒表')
  assert.equal(读人物次数, 1, '默认桶人物卡同一请求只读一次')
  await new Promise((resolve) => setImmediate(resolve))
  const r2 = await rt.概况()
  assert.equal(r2.ok, true)
  assert.deepEqual(r2.表情图库列表, [{ id: 'pack-cache-1' }])
  assert.equal(扫描次数, 1, '已知表情图库为空时只后台单飞扫描一次')
  const r3 = await rt.概况()
  assert.equal(r3.ok, true)
  assert.equal(扫描次数, 1, 'TTL 内后续 /state 复用扫描缓存，不重复同步扫描')
  for (const d of disposers.reverse()) {
    try { d() } catch {}
  }
})
