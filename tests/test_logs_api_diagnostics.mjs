// Batch 5：运维日志接口 / 链路追踪 / 限时 DEBUG / 脱敏诊断包 / /state?noLogs=1 单测。
//   node --test tests/test_logs_api_diagnostics.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-logs-api-home-'))
process.env.DSH_HOME = 临时家
delete process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE
delete process.env.DSH_WECHAT_BRIDGE_LOG_FILE
delete process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE
delete process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE

const 测试令牌 = 'secret-token-logs-123'
fs.writeFileSync(
  path.join(临时家, 'wechat-bridge-config.json'),
  JSON.stringify({
    令牌: 测试令牌,
    主人: ['wxid_owner_secret99'],
    主人显示名: '主人真名',
    绑定: [{ 聊天: '秘密聊天群', 会话: 'session-secret' }],
    日志级别: 'INFO',
    调试模式截止: 0,
    日志结构化事件: true,
  }, null, 2),
  'utf8',
)

const { apply } = await import('../lib/host.js')
const { 路由前缀 } = await import('../lib/host/constants.js')
const { buildDiagnosticBundle, createHostLogger } = await import('../lib/host_logger.js')

function 本地日志时刻(ms) {
  const d = new Date(ms)
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

const routes = new Map()
const disposers = []
const mockCtx = {
  logger: { info() {}, warn() {}, error() {} },
  effect(fn) {
    try {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    } catch {}
    return () => {}
  },
  on() { return () => {} },
  agents: { list() { return [] }, resume: async () => null },
  sessions: { list() { return [] }, flush: async () => {} },
  sessionTitle: { get() { return '' } },
  workspaceRegistry: { list() { return [] } },
  timer: { setInterval() { return () => {} } },
  tools: {
    register() { return () => {} },
    list() { return [] },
    view() { return [] },
  },
  webServer: {
    getOrigin() { return 'http://127.0.0.1:0' },
    register(opts) {
      routes.set(opts.path, opts.handler)
      return () => {}
    },
  },
}
const api = apply(mockCtx)

after(() => {
  for (const d of disposers) {
    try { d() } catch {}
  }
  try { fs.rmSync(临时家, { recursive: true, force: true }) } catch {}
})

async function 调(subpath, { method = 'GET', body, headers = {} } = {}) {
  const 问号位 = subpath.indexOf('?')
  const 路径部分 = 问号位 >= 0 ? subpath.slice(0, 问号位) : subpath
  const 带参数路径 = `${路由前缀}${subpath}`
  const handler = routes.get(`${路由前缀}${路径部分}`)
  assert.ok(handler, `路由未注册: ${路由前缀}${路径部分}`)
  let 响应体 = null
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader() {},
    end(txt) {
      响应体 = JSON.parse(String(txt || '{}'))
      this.headersSent = true
    },
  }
  const req = {
    url: 带参数路径,
    method,
    headers: { ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    ...(body !== undefined ? { _dshParsedBody: body } : {}),
    async *[Symbol.asyncIterator]() {},
  }
  await handler(req, res)
  return { statusCode: res.statusCode, body: 响应体 }
}

const 授权头 = {
  'x-bridge-token': 测试令牌,
  'content-type': 'application/json',
}

test('/logs/level 鉴权拦截（未授权 403）且开启限时 DEBUG 会入队 set_log_level 指令', async () => {
  // 先清掉此前可能排队的指令
  await 调('/heartbeat', { method: 'POST', headers: 授权头, body: { 微信在线: true, UIA存活: true } })

  const 拒绝 = await 调('/logs/level', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { debugMinutes: 10 },
  })
  assert.equal(拒绝.statusCode, 403)
  assert.equal(拒绝.body.ok, false)

  const 非法 = await 调('/logs/level', {
    method: 'POST',
    headers: 授权头,
    body: { debugMinutes: 999 },
  })
  assert.equal(非法.body.ok, false)

  const 开启 = await 调('/logs/level', {
    method: 'POST',
    headers: 授权头,
    body: { debugMinutes: 10, persist: false },
  })
  assert.equal(开启.body.ok, true)
  assert.equal(开启.body.日志摘要.effectiveLevel, 'DEBUG')
  assert.ok(Number(开启.body.日志摘要.debugUntilMs) > Date.now())
  assert.match(开启.body.说, /DEBUG/)

  const 心跳 = await 调('/heartbeat', {
    method: 'POST',
    headers: 授权头,
    body: { 微信在线: true, UIA存活: true },
  })
  assert.equal(心跳.body.ok, true)
  const 指令 = (心跳.body.commands || []).find((x) => x.action === 'set_log_level')
  assert.ok(指令, '心跳应带回 set_log_level 桥接指令')
  assert.equal(指令.payload.level, 'INFO')
  assert.ok(Number(指令.payload.debugUntilMs) > Date.now())
})

test('/logs/query 支持 source/level/mod/traceId/q/sinceMs 过滤与分页；/logs/trace 返回合并时间线', async () => {
  const 开启 = await 调('/logs/level', {
    method: 'POST',
    headers: 授权头,
    body: { debugMinutes: 10, persist: false },
  })
  assert.equal(开启.body.ok, true)
  await 调('/heartbeat', {
    method: 'POST',
    headers: 授权头,
    body: { 微信在线: true, UIA存活: true },
  })

  const 入站1 = await 调('/receive', {
    method: 'POST',
    headers: 授权头,
    body: {
      text: '测试入站忽略',
      chat: '测试群A',
      chatId: '12345@chatroom',
      chatType: 'group',
      traceId: 'tr_api0001',
      msgId: 'msg_1001',
      batchId: 'batch_1',
    },
  })
  assert.equal(入站1.body.ok, false)
  // 仅通过请求头携带 X-Trace-Id，也应写入 http.receive
  await 调('/receive', {
    method: 'POST',
    headers: { ...授权头, 'x-trace-id': 'tr_api0002' },
    body: { text: '第二条', chat: '测试群B', chatType: 'group' },
  })
  api.记账('⚠ 测试告警日志：用于查询过滤')

  const 仅告警 = await 调('/logs/query?source=host&level=WARN&limit=50')
  assert.equal(仅告警.body.ok, true)
  assert.ok(仅告警.body.items.length >= 1)
  assert.ok(仅告警.body.items.every((x) => x.level === 'WARN'))
  assert.ok(仅告警.body.items.some((x) => x.msg.includes('测试告警日志')))

  const 按模块链路 = await 调('/logs/query?source=all&mod=http&traceId=tr_api0001&limit=50')
  assert.equal(按模块链路.body.ok, true)
  assert.ok(按模块链路.body.items.length >= 1)
  assert.ok(按模块链路.body.items.every((x) => x.traceId === 'tr_api0001' && x.mod === 'http'))
  assert.ok(按模块链路.body.items.some((x) => x.event === 'http.receive'))

  const 按头链路 = await 调('/logs/query?source=all&traceId=tr_api0002&limit=50')
  assert.equal(按头链路.body.ok, true)
  assert.ok(按头链路.body.items.some((x) => x.traceId === 'tr_api0002'))

  const 按关键字 = await 调('/logs/query?source=all&q=' + encodeURIComponent('入站请求处理完成') + '&limit=50')
  assert.equal(按关键字.body.ok, true)
  assert.ok(按关键字.body.items.length >= 2)

  const 未来下界 = await 调(`/logs/query?source=all&sinceMs=${Date.now() + 60_000}`)
  assert.equal(未来下界.body.ok, true)
  assert.equal(未来下界.body.items.length, 0)
  assert.equal(未来下界.body.totalMatched, 0)

  const 第一页 = await 调('/logs/query?source=all&limit=1')
  assert.equal(第一页.body.ok, true)
  assert.equal(第一页.body.items.length, 1)
  assert.ok(第一页.body.totalMatched > 1)
  assert.equal(第一页.body.hasMore, true)
  assert.ok(第一页.body.nextCursor)
  const 第二页 = await 调('/logs/query?source=all&limit=1&cursor=' + encodeURIComponent(第一页.body.nextCursor))
  assert.equal(第二页.body.ok, true)
  assert.equal(第二页.body.items.length, 1)
  assert.notEqual(第二页.body.items[0].raw, 第一页.body.items[0].raw)

  const 磁盘查询 = await 调('/logs/query?scope=disk&source=host&limit=20')
  assert.equal(磁盘查询.body.ok, true)
  assert.ok(Array.isArray(磁盘查询.body.items))

  const 链路 = await 调('/logs/trace?traceId=tr_api0001')
  assert.equal(链路.body.ok, true)
  assert.equal(链路.body.traceId, 'tr_api0001')
  assert.ok(链路.body.items.some((x) => x.traceId === 'tr_api0001'))
  assert.ok(Number(链路.body.summary.e2eMs) >= 0)
  assert.equal(typeof 链路.body.summary.stages, 'object')
})

test('/diagnostics/bundle 输出脱敏诊断包，不含令牌 / wxid / 主人名 / 群名 / 长正文', async () => {
  api.记账(
    `⚠ 诊断敏感日志 令牌 ${测试令牌} wxid_friend_abc999 主人真名 秘密聊天群 `
    + '「这是一段超过十六个字的长聊天正文内容示例」 C:\\Users\\Alice\\secret.txt',
  )
  const json = await 调('/diagnostics/bundle', {
    method: 'POST',
    headers: 授权头,
    body: { format: 'json', lines: 100, maskChatText: true },
  })
  assert.equal(json.body.ok, true)
  assert.match(json.body.filename, /^wxbridge-diag-.*\.json$/)
  assert.match(json.body.contentType, /application\/json/)
  const 解析 = JSON.parse(json.body.content)
  assert.ok(解析._meta && 解析._meta.schemaVersion === 1)
  assert.ok(解析.safeConfig && 解析.safeConfig.config)
  assert.ok(解析.outboxSnapshot && typeof 解析.outboxSnapshot.total === 'number')
  assert.ok(Array.isArray(解析.recentErrors))
  assert.ok(解析.recentErrors.some((line) => line.includes('wxid_***')))
  for (const 禁词 of [
    测试令牌,
    'wxid_friend_abc999',
    'wxid_owner_secret99',
    '主人真名',
    '秘密聊天群',
    '这是一段超过十六个字的长聊天正文内容示例',
    'Alice',
  ]) {
    assert.equal(json.body.content.includes(禁词), false, `诊断包泄露敏感内容: ${禁词}`)
  }
  assert.match(json.body.content, /\[REDACTED_SECRET\]|wxid_\*\*\*[a-f0-9]{4}|<USER>|<CHAT_1>/)

  const txt = await 调('/diagnostics/bundle', {
    method: 'POST',
    headers: 授权头,
    body: { format: 'txt', lines: 80, traceId: 'tr_api0001' },
  })
  assert.equal(txt.body.ok, true)
  assert.match(txt.body.filename, /^wxbridge-diag-.*\.txt$/)
  assert.match(txt.body.contentType, /text\/plain/)
  assert.equal(txt.body.content.includes(测试令牌), false)
  assert.equal(txt.body.content.includes('wxid_friend_abc999'), false)
  assert.match(txt.body.content, /DSH 微信桥脱敏诊断包/)
})

test('/state?noLogs=1 省略日志数组但返回 日志摘要；无参数 /state 保持兼容', async () => {
  const 轻 = await 调('/state?noLogs=1')
  assert.equal(轻.body.ok, true)
  assert.equal(Object.prototype.hasOwnProperty.call(轻.body, '日志'), false)
  assert.equal(轻.body.桥接 && Object.prototype.hasOwnProperty.call(轻.body.桥接, '进程日志'), false)
  assert.ok(轻.body.日志摘要 && typeof 轻.body.日志摘要 === 'object')
  assert.ok(轻.body.日志摘要.configuredLevel)
  assert.ok(轻.body.日志摘要.effectiveLevel)
  assert.ok(Object.prototype.hasOwnProperty.call(轻.body.日志摘要, 'recentErrorCount'))

  const 全 = await 调('/state')
  assert.equal(全.body.ok, true)
  assert.ok(Array.isArray(全.body.日志))
  assert.ok(全.body.桥接 && Array.isArray(全.body.桥接.进程日志))
  assert.ok(全.body.日志摘要 && typeof 全.body.日志摘要 === 'object')
})

test('buildDiagnosticBundle 时间窗：sinceMinutes 折算 sinceMs 传给 logger.query，过滤旧宿主/桥接/错误日志并标注范围', () => {
  const now = Date.now()
  const oldTs = now - 40 * 60_000
  const freshTs = now - 60_000
  const 全量 = {
    host: [
      { tsMs: oldTs, raw: 'DIAG_OLD_HOST_MARKER 宿主旧日志', level: 'INFO', source: 'host' },
      { tsMs: freshTs, raw: 'DIAG_NEW_HOST_MARKER 宿主新日志', level: 'INFO', source: 'host' },
    ],
    bridge: [
      { tsMs: oldTs, raw: 'DIAG_OLD_BRIDGE_MARKER 桥接旧日志', level: 'INFO', source: 'bridge' },
      { tsMs: freshTs, raw: 'DIAG_NEW_BRIDGE_MARKER 桥接新日志', level: 'INFO', source: 'bridge' },
    ],
    errors: [
      { tsMs: oldTs, raw: 'DIAG_OLD_ERROR_MARKER 错误旧日志', level: 'ERROR', source: 'host' },
      { tsMs: freshTs, raw: 'DIAG_NEW_ERROR_MARKER 错误新日志', level: 'ERROR', source: 'bridge' },
    ],
  }
  const calls = []
  const logger = {
    query(args = {}) {
      calls.push({ ...args })
      const list = 全量[args.source] || []
      const since = Number(args.sinceMs) || 0
      const items = list.filter((x) => !since || x.tsMs >= since)
      return { ok: true, items, totalMatched: items.length, hasMore: false }
    },
    getSummary: () => ({ effectiveLevel: 'INFO' }),
    buildTraceTimeline: () => ({ ok: true, summary: {}, items: [] }),
  }

  // 无时间窗（缺省 / 0 / 非法值）不传 sinceMs，保持「最近 N 行」格式且不过滤。
  for (const [标签, extra] of [['缺省', {}], ['sinceMinutes=0', { sinceMinutes: 0 }], ['sinceMinutes=abc', { sinceMinutes: 'abc' }]]) {
    calls.length = 0
    const 包 = buildDiagnosticBundle({ logger, format: 'txt', lines: 100, ...extra })
    assert.equal(calls.length, 3, `${标签}: 应查询 host/bridge/errors 三次`)
    for (const c of calls) assert.equal(Object.prototype.hasOwnProperty.call(c, 'sinceMs'), false, `${标签}: 无时间窗不应向 logger.query 传 sinceMs`)
    assert.match(包.content, /## 5\. 宿主日志 \(最近 2 行\)/)
    assert.match(包.content, /## 6\. 桥接日志 \(最近 2 行\)/)
    assert.equal(包.content.includes('范围:'), false, `${标签}: 无时间窗不应写范围`)
    for (const 标 of ['DIAG_OLD_HOST_MARKER', 'DIAG_NEW_HOST_MARKER', 'DIAG_OLD_BRIDGE_MARKER', 'DIAG_NEW_BRIDGE_MARKER', 'DIAG_OLD_ERROR_MARKER', 'DIAG_NEW_ERROR_MARKER']) {
      assert.ok(包.content.includes(标), `${标签}: 无时间窗应保留 ${标}`)
    }
  }
  const 默认json = JSON.parse(buildDiagnosticBundle({ logger, format: 'json' }).content)
  assert.equal(默认json._meta.rangeLabel, '')
  assert.equal(默认json._meta.sinceMinutes, 0)
  assert.equal(默认json._meta.sinceMs, 0)
  assert.equal(默认json.hostLogs.length, 2)
  assert.equal(默认json.bridgeLogs.length, 2)
  assert.equal(默认json.recentErrors.length, 2)

  // 最近 10 分钟：logger.query 真实解构的参数名是 sinceMs（不是 minTs）。
  calls.length = 0
  const before = Date.now()
  const 窗 = buildDiagnosticBundle({ logger, format: 'txt', lines: 100, sinceMinutes: 10 })
  const after = Date.now()
  assert.equal(calls.length, 3)
  const hostCall = calls.find((c) => c.source === 'host')
  const bridgeCall = calls.find((c) => c.source === 'bridge')
  const errCall = calls.find((c) => c.source === 'errors')
  assert.equal(hostCall.scope, 'disk')
  assert.equal(bridgeCall.scope, 'disk')
  assert.equal(errCall.scope, 'memory')
  for (const c of calls) {
    assert.equal(typeof c.sinceMs, 'number', `${c.source}: sinceMs 必须是数值`)
    assert.ok(c.sinceMs >= before - 10 * 60_000 && c.sinceMs <= after - 10 * 60_000, `${c.source}: sinceMs 应为 10 分钟前的下界`)
    assert.equal(Object.prototype.hasOwnProperty.call(c, 'minTs'), false, `${c.source}: logger.query 不解构 minTs，不能传错参数名`)
  }
  assert.equal(hostCall.sinceMs, bridgeCall.sinceMs)
  assert.equal(bridgeCall.sinceMs, errCall.sinceMs)
  assert.match(窗.content, /范围: 最近 10 分钟/)
  assert.match(窗.content, /## 5\. 宿主日志 \(最近 10 分钟，1 行\)/)
  assert.match(窗.content, /## 6\. 桥接日志 \(最近 10 分钟，1 行\)/)
  assert.match(窗.content, /## 4\. 最近错误与警告 \(1 条\)/)
  for (const 标 of ['DIAG_OLD_HOST_MARKER', 'DIAG_OLD_BRIDGE_MARKER', 'DIAG_OLD_ERROR_MARKER']) {
    assert.equal(窗.content.includes(标), false, `时间窗外旧日志不应出现: ${标}`)
  }
  for (const 标 of ['DIAG_NEW_HOST_MARKER', 'DIAG_NEW_BRIDGE_MARKER', 'DIAG_NEW_ERROR_MARKER']) {
    assert.ok(窗.content.includes(标), `时间窗内新日志应保留: ${标}`)
  }

  const 窗json = JSON.parse(buildDiagnosticBundle({ logger, format: 'json', sinceMinutes: 10 }).content)
  assert.equal(窗json._meta.rangeLabel, '最近 10 分钟')
  assert.equal(窗json._meta.sinceMinutes, 10)
  assert.ok(窗json._meta.sinceMs > 0)
  assert.equal(窗json.hostLogs.length, 1)
  assert.equal(窗json.bridgeLogs.length, 1)
  assert.equal(窗json.recentErrors.length, 1)
  assert.equal(JSON.parse(buildDiagnosticBundle({ logger, format: 'json', sinceMinutes: 60 }).content)._meta.rangeLabel, '最近 1 小时')
  assert.equal(JSON.parse(buildDiagnosticBundle({ logger, format: 'json', sinceMinutes: 180 }).content)._meta.rangeLabel, '最近 3 小时')

  // 显式 sinceMs 优先于 sinceMinutes。
  const 下界 = freshTs - 30_000
  const 指定 = JSON.parse(buildDiagnosticBundle({ logger, format: 'json', sinceMinutes: 10, sinceMs: 下界 }).content)
  assert.equal(指定._meta.sinceMs, Math.floor(下界))
  assert.equal(指定.hostLogs.some((x) => x.includes('DIAG_OLD_HOST_MARKER')), false)
  assert.equal(指定.recentErrors.some((x) => x.includes('DIAG_OLD_ERROR_MARKER')), false)
  assert.equal(指定.recentErrors.some((x) => x.includes('DIAG_NEW_ERROR_MARKER')), true)
  assert.equal(calls[calls.length - 1].sinceMs, Math.floor(下界))
})

test('真实 logger：buildDiagnosticBundle 按时间窗过滤宿主/桥接磁盘日志与内存错误', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-diag-time-window-'))
  try {
    const hostFile = path.join(dir, 'host.log')
    const bridgeFile = path.join(dir, 'bridge.log')
    const logger = createHostLogger({
      logDir: dir,
      hostLogFile: hostFile,
      bridgeLogFile: bridgeFile,
      hostEventsFile: path.join(dir, 'host-events.jsonl'),
      bridgeEventsFile: path.join(dir, 'py-events.jsonl'),
      getConfig: () => ({ 日志级别: 'INFO', 调试模式截止: 0, 日志结构化事件: true }),
    })
    const oldTs = Date.now() - 40 * 60_000
    const freshTs = Date.now() - 30_000
    fs.appendFileSync(hostFile, `${本地日志时刻(oldTs)} [INFO] [host] DIAG_REAL_OLD_HOST\n${本地日志时刻(freshTs)} [INFO] [host] DIAG_REAL_NEW_HOST\n`, 'utf8')
    fs.appendFileSync(bridgeFile, `${本地日志时刻(oldTs)} [INFO] [bridge] DIAG_REAL_OLD_BRIDGE\n${本地日志时刻(freshTs)} [INFO] [bridge] DIAG_REAL_NEW_BRIDGE\n`, 'utf8')
    // ingestBridgeLine 只入内存环（bridgeEntries + recentErrors），用于覆盖 errors(source=memory) 的时间过滤。
    logger.ingestBridgeLine(`${本地日志时刻(oldTs)} [ERROR] [bridge] DIAG_REAL_OLD_ERROR`)
    logger.ingestBridgeLine(`${本地日志时刻(freshTs)} [ERROR] [bridge] DIAG_REAL_NEW_ERROR`)

    const before = Date.now()
    const 窗 = buildDiagnosticBundle({ logger, format: 'json', lines: 200, sinceMinutes: 10 })
    const after = Date.now()
    const j = JSON.parse(窗.content)
    assert.ok(j._meta.sinceMs >= before - 10 * 60_000 && j._meta.sinceMs <= after - 10 * 60_000)
    assert.equal(j._meta.rangeLabel, '最近 10 分钟')
    assert.deepEqual(j.hostLogs.map((x) => x.includes('DIAG_REAL_NEW_HOST')), [true])
    assert.deepEqual(j.bridgeLogs.map((x) => x.includes('DIAG_REAL_NEW_BRIDGE')), [true])
    assert.equal(j.recentErrors.length, 1)
    assert.ok(j.recentErrors[0].includes('DIAG_REAL_NEW_ERROR'))
    assert.equal(窗.content.includes('DIAG_REAL_OLD_'), false)

    // 无时间窗：旧日志全部回来，标题/元数据不带范围。
    const 全 = JSON.parse(buildDiagnosticBundle({ logger, format: 'json', lines: 200 }).content)
    assert.equal(全._meta.rangeLabel, '')
    assert.equal(全._meta.sinceMs, 0)
    assert.ok(全.hostLogs.some((x) => x.includes('DIAG_REAL_OLD_HOST')))
    assert.ok(全.bridgeLogs.some((x) => x.includes('DIAG_REAL_OLD_BRIDGE')))
    assert.ok(全.recentErrors.some((x) => x.includes('DIAG_REAL_OLD_ERROR')))
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('/diagnostics/bundle 时间范围参数：sinceMinutes / sinceMs 透传并过滤旧磁盘日志，0 或缺省保持旧行为', async () => {
  const 日志目录 = path.join(临时家, 'logs')
  fs.mkdirSync(日志目录, { recursive: true })
  const 旧时 = 本地日志时刻(Date.now() - 40 * 60_000)
  const 新时 = 本地日志时刻(Date.now() - 30_000)
  fs.appendFileSync(
    path.join(日志目录, 'wechat-bridge-host.log'),
    `${旧时} [INFO] [host] DIAG_API_OLD_HOST 宿主旧日志\n${新时} [INFO] [host] DIAG_API_NEW_HOST 宿主新日志\n`,
    'utf8',
  )
  fs.appendFileSync(
    path.join(日志目录, 'wechat-bridge.log'),
    `${旧时} [INFO] [bridge] DIAG_API_OLD_BRIDGE 桥接旧日志\n${新时} [INFO] [bridge] DIAG_API_NEW_BRIDGE 桥接新日志\n`,
    'utf8',
  )

  const 窗 = await 调('/diagnostics/bundle', {
    method: 'POST',
    headers: 授权头,
    body: { format: 'txt', lines: 500, sinceMinutes: 10 },
  })
  assert.equal(窗.body.ok, true)
  assert.match(窗.body.content, /范围: 最近 10 分钟/)
  assert.match(窗.body.content, /## 5\. 宿主日志 \(最近 10 分钟，\d+ 行\)/)
  assert.match(窗.body.content, /## 6\. 桥接日志 \(最近 10 分钟，\d+ 行\)/)
  assert.ok(窗.body.content.includes('DIAG_API_NEW_HOST'))
  assert.ok(窗.body.content.includes('DIAG_API_NEW_BRIDGE'))
  assert.equal(窗.body.content.includes('DIAG_API_OLD_HOST'), false)
  assert.equal(窗.body.content.includes('DIAG_API_OLD_BRIDGE'), false)

  // 默认（不传）与显式 0：保持「最近 N 行」标题，不写范围，不过滤旧日志。
  for (const [标签, body] of [
    ['缺省', { format: 'txt', lines: 500 }],
    ['sinceMinutes=0', { format: 'txt', lines: 500, sinceMinutes: 0 }],
  ]) {
    const 旧 = await 调('/diagnostics/bundle', { method: 'POST', headers: 授权头, body })
    assert.equal(旧.body.ok, true, 标签)
    assert.match(旧.body.content, /## 5\. 宿主日志 \(最近 \d+ 行\)/, 标签)
    assert.match(旧.body.content, /## 6\. 桥接日志 \(最近 \d+ 行\)/, 标签)
    assert.equal(旧.body.content.includes('范围:'), false, `${标签}: 无时间窗不应在标题写范围`)
    assert.ok(旧.body.content.includes('DIAG_API_OLD_HOST'), `${标签}: 无时间窗应保留旧宿主日志`)
    assert.ok(旧.body.content.includes('DIAG_API_OLD_BRIDGE'), `${标签}: 无时间窗应保留旧桥接日志`)
  }

  // JSON + 显式 sinceMs：sinceMs 优先于 sinceMinutes；sinceMinutes 仍按 0~1440 钳制。
  const 下界 = Date.now() - 30 * 60_000
  const 指定 = await 调('/diagnostics/bundle', {
    method: 'POST',
    headers: 授权头,
    body: { format: 'json', lines: 500, sinceMs: 下界, sinceMinutes: 99999 },
  })
  assert.equal(指定.body.ok, true)
  const 解析 = JSON.parse(指定.body.content)
  assert.equal(解析._meta.sinceMs, 下界)
  assert.equal(解析._meta.sinceMinutes, 1440)
  assert.equal(解析.hostLogs.some((x) => x.includes('DIAG_API_OLD_HOST')), false)
  assert.equal(解析.hostLogs.some((x) => x.includes('DIAG_API_NEW_HOST')), true)
  assert.equal(解析.bridgeLogs.some((x) => x.includes('DIAG_API_OLD_BRIDGE')), false)
  assert.equal(解析.bridgeLogs.some((x) => x.includes('DIAG_API_NEW_BRIDGE')), true)

  // JSON + 0：_meta 标注空范围，旧日志保留。
  const 全部 = await 调('/diagnostics/bundle', {
    method: 'POST',
    headers: 授权头,
    body: { format: 'json', lines: 500, sinceMinutes: 0 },
  })
  const 解析全 = JSON.parse(全部.body.content)
  assert.equal(解析全._meta.rangeLabel, '')
  assert.equal(解析全._meta.sinceMinutes, 0)
  assert.equal(解析全._meta.sinceMs, 0)
  assert.equal(解析全.hostLogs.some((x) => x.includes('DIAG_API_OLD_HOST')), true)
  assert.equal(解析全.bridgeLogs.some((x) => x.includes('DIAG_API_OLD_BRIDGE')), true)
})
