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

async function 调(ctx, subpath, { method = 'GET', body, headers = {} } = {}) {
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
    socket: { remoteAddress: '127.0.0.1' },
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
  const client = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  for (const s of ['最小化自动弹子窗', '托盘隐藏自动弹子窗', '隐藏主窗弹子窗空闲毫秒', '主窗最小化时也自动弹子窗', '主窗收在托盘时也自动弹子窗']) {
    assert.ok(client.includes(s), `lib/client.js 缺 ${s}（需运行 node scripts/build-client.mjs）`)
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
