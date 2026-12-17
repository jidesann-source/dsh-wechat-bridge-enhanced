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
