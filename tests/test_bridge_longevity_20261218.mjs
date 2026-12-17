// 2026-12-18 长稳与可观测性回归：自启退避/稳定清零/退出清心跳/未 ACK 出站回滚。
//   node --test tests/test_bridge_longevity_20261218.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'

const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-longevity-20261218-'))
process.env.DSH_HOME = 临时家
process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_LOG_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE = 'off'

const { createHostRuntime } = await import('../lib/host/runtime.js')
const { createOutboxQueue } = await import('../lib/host/outbox_queue.js')
const { matchDeliveryRecord } = await import('../lib/logic/outbox.js')
const { calcAutoStartDelay, 自启退避, createPythonBridgeProc } = await import('../lib/host/python_bridge_proc.js')

after(() => {
  try { fs.rmSync(临时家, { recursive: true, force: true }) } catch {}
})

function 建队列运行时(文件后缀) {
  const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  rt.读人物卡 = () => null
  rt.取聊天记忆桶 = () => ''
  rt.outbox.length = 0
  rt.出站队列文件 = path.join(临时家, `outbox-${文件后缀}.json`)
  fs.writeFileSync(rt.出站队列文件, JSON.stringify({ 消息: [] }), 'utf8')
  createOutboxQueue(rt)
  rt.宿主日志条.length = 0
  rt.最近错误.length = 0
  return rt
}

test('自启退避：指数增长、最大 60s 封顶、±20% 抖动', () => {
  assert.equal(自启退避.基础毫秒, 5000)
  assert.equal(自启退避.最大毫秒, 60000)
  assert.equal(自启退避.稳定窗口毫秒, 60000)
  assert.equal(calcAutoStartDelay(0, 0.5), 5000)
  assert.equal(calcAutoStartDelay(1, 0.5), 5000)
  assert.equal(calcAutoStartDelay(2, 0.5), 10000)
  assert.equal(calcAutoStartDelay(3, 0.5), 20000)
  assert.equal(calcAutoStartDelay(4, 0.5), 40000)
  assert.equal(calcAutoStartDelay(9, 0.5), 60000)
  assert.equal(calcAutoStartDelay(1, 0), 4000)
  assert.equal(calcAutoStartDelay(1, 1), 6000)
  assert.equal(calcAutoStartDelay(2, 0), 8000)
  assert.equal(calcAutoStartDelay(2, 1), 12000)
  assert.equal(calcAutoStartDelay(9, 0), 48000)
  assert.equal(calcAutoStartDelay(9, 1), 72000)
  // 非法输入安全兜底，至少不退化成负延迟
  assert.ok(calcAutoStartDelay(-5, Number.NaN) >= 0)
})

test('未 ACK 回滚：桥接退出时群聊与私聊都回滚，已 ACK/过期/告别/已回滚跳过', () => {
  const rt = 建队列运行时('rollback')
  const 群项 = rt.压队列({
    text: '群聊话题',
    chat: '测试群',
    isGroup: true,
    groupId: 'g-rollback',
    traceId: 'tr_group_rollback',
    msgId: 'm_group',
  })
  const 私聊项 = rt.压队列({ text: '私聊话题', chat: '测试好友', isGroup: false, traceId: 'tr_priv_rollback' })
  const 告别项 = rt.压队列({ text: '拜拜', chat: '测试好友', isGroup: false, isGoodbye: true, traceId: 'tr_bye' })
  assert.equal(群项.length, 1)
  assert.equal(私聊项.length, 1)
  assert.equal(告别项.length, 1)

  const 取 = rt.收可发出站()
  assert.equal(取.给.length, 3)
  rt.记交付(取.给)
  const 私聊记录 = rt.交付记录.find((r) => r.项.id === 私聊项[0].id)
  assert.ok(私聊记录)
  私聊记录.acked = true
  // 追加一条已过期的群聊交付记录：退出回滚也不能复活过期消息。
  const 过期群 = {
    ...群项[0], id: 'ob_expired_group', groupId: 'g-expired', traceId: 'tr_expired',
    expiresAt: Date.now() - 1,
  }
  rt.交付记录.push({
    项: 过期群, 原项: { ...过期群 }, at: Date.now(), acked: false, isGroup: true, 已回补: false,
  })

  const now = Date.now()
  const 回滚数 = rt.回滚未确认交付(now, 'bridge_exit')
  assert.equal(回滚数, 1, '只有未 ACK 且未过期的群聊应回滚，私聊已 ACK、告别、过期都跳过')
  assert.equal(rt.outbox.length, 1)
  const 回滚项 = rt.outbox[0]
  assert.equal(回滚项.id, 群项[0].id)
  assert.equal(回滚项.isGroup, true)
  assert.equal(回滚项.traceId, 'tr_group_rollback')
  assert.equal(回滚项.msgId, 'm_group')
  assert.equal(回滚项.已回滚, true)
  assert.equal(回滚项.回滚原因, 'bridge_exit')
  assert.equal('nextTryAt' in 回滚项, false)

  const 群记录 = rt.交付记录.find((r) => r.项.id === 群项[0].id)
  assert.equal(群记录.已回滚, true)
  assert.equal(rt.交付记录.find((r) => r.项.id === 告别项[0].id).已回滚, true)
  assert.equal(rt.取在途出站组(now).has('g-rollback'), false, '回滚后旧交付不能继续占着群聊在途锁')
  assert.equal(matchDeliveryRecord(rt.交付记录, { id: 群项[0].id }), null, '旧交付记录已回滚，不能再被 ack 匹配')

  const 警告 = rt.最近错误.find((x) => x.event === 'outbox.rollback')
  assert.ok(警告)
  assert.equal(警告.level, 'WARN')
  assert.equal(警告.fields.count, 1)
  assert.equal(警告.fields.groupCount, 1)
  assert.equal(警告.fields.reason, 'bridge_exit')
  assert.ok(警告.fields.outboxIds.includes(群项[0].id))
  assert.ok(警告.fields.traceIds.includes('tr_group_rollback'))

  // 幂等：再次退出不重复入队
  assert.equal(rt.回滚未确认交付(Date.now(), 'bridge_exit'), 0)
  assert.equal(rt.outbox.length, 1)

  // 回滚后的群聊可再次交付并正常被新 ACK 认领
  const 再取 = rt.收可发出站()
  assert.equal(再取.给.length, 1)
  assert.equal(再取.给[0].id, 群项[0].id)
  rt.记交付(再取.给)
  const 新认领 = matchDeliveryRecord(rt.交付记录, { id: 群项[0].id })
  assert.ok(新认领)
  assert.equal(新认领.项, 再取.给[0])
  assert.notEqual(新认领, 群记录)
})

function 假子进程() {
  const proc = new EventEmitter()
  proc.pid = 424242
  proc.exitCode = null
  proc.signalCode = null
  proc.killed = false
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.kill = () => {
    proc.killed = true
    return true
  }
  return proc
}

test('桥接退出：立即清心跳+回滚；稳定窗口清零自启计数；崩溃按退避延迟重启', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const 原spawn = childProcess.spawn
  const spawned = []
  childProcess.spawn = () => {
    const proc = 假子进程()
    spawned.push(proc)
    return proc
  }
  syncBuiltinESMExports()
  try {
    const 配置 = { 总开关: true, 解释器: process.execPath, 令牌: '', 允许画图: false }
    const rt = {
      ctx: { webServer: { getOrigin: () => 'http://127.0.0.1:18080' } },
      log: {},
      记账: () => {},
      读配置: () => 配置,
    }
    createPythonBridgeProc(rt)
    const 回滚调用 = []
    rt.回滚未确认交付 = (now, reason) => {
      回滚调用.push({ now, reason })
      return 2
    }
    rt.桥接心跳 = { 收到时间: Date.now(), 微信在线: true }
    rt.自启次数 = 2
    const 启动 = await rt.启动桥接()
    assert.equal(启动.ok, true, JSON.stringify(启动))
    assert.equal(spawned.length, 1)
    assert.equal(rt.桥接心跳.微信在线, true)

    // 稳定窗口（60s）之前崩溃计数不被清零；满窗口后清零。
    t.mock.timers.tick(59999)
    assert.equal(rt.自启次数, 2)
    t.mock.timers.tick(1)
    assert.equal(rt.自启次数, 0)

    const proc = spawned[0]
    rt.桥接心跳 = { 收到时间: Date.now(), 微信在线: true }
    proc.exitCode = 1
    proc.emit('exit', 1)
    assert.equal(rt.桥接心跳, null, '桥接退出必须立即清空心跳')
    assert.equal(rt.桥进程, null)
    assert.equal(回滚调用.length, 1)
    assert.equal(回滚调用[0].reason, 'bridge_exit')
    assert.ok(rt.自启定时器, '意外退出应安排自启')

    // 首次退避延迟在 5s ±20%（4000..6000ms）内：3.999s 不重启，到 6s 必然重启。
    t.mock.timers.tick(3999)
    await Promise.resolve()
    assert.equal(spawned.length, 1)
    t.mock.timers.tick(2001)
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
    assert.equal(spawned.length, 2)
    assert.equal(rt.自启次数, 1)

    // 清理第二个进程，避免测试结束时残留 mock 定时器。
    配置.总开关 = false
    rt.手动停过 = true
    spawned[1].exitCode = 1
    spawned[1].emit('exit', 1)
    if (rt.自启定时器) clearTimeout(rt.自启定时器)
    t.mock.timers.reset()
  } finally {
    childProcess.spawn = 原spawn
    syncBuiltinESMExports()
  }
})

test('桥接退出清理：旧进程回调不会误清后来新起进程的心跳', async () => {
  const 原spawn = childProcess.spawn
  childProcess.spawn = () => 假子进程()
  syncBuiltinESMExports()
  try {
    const 配置 = { 总开关: false, 解释器: process.execPath, 令牌: '', 允许画图: false }
    const rt = {
      ctx: { webServer: { getOrigin: () => 'http://127.0.0.1:18080' } },
      log: {},
      记账: () => {},
      读配置: () => 配置,
    }
    createPythonBridgeProc(rt)
    const 启动 = await rt.启动桥接()
    assert.equal(启动.ok, true)
    const 旧进程 = rt.桥进程
    rt.桥接心跳 = { 收到时间: Date.now(), 微信在线: true }
    // 模拟新桥已接管：旧进程此时才晚到 exit 回调，不得清掉新心跳。
    rt.桥进程 = 假子进程()
    const 当前心跳 = { 收到时间: Date.now(), 微信在线: true }
    rt.桥接心跳 = 当前心跳
    旧进程.exitCode = 1
    旧进程.emit('exit', 1)
    assert.equal(rt.桥接心跳, 当前心跳)
    // 清掉本次 start 遗留的稳定定时器
    rt.桥进程 = null
  } finally {
    childProcess.spawn = 原spawn
    syncBuiltinESMExports()
  }
})

test('P1 ND-04：回滚未确认交付支持 wake:false 不唤醒长轮询，默认仍唤醒', () => {
  const rt = 建队列运行时('rollback-wake-off')
  rt.回 = (res, o) => { res.end?.(JSON.stringify(o)) }
  const items = rt.压队列({ text: '待确认回滚', chat: '测试好友', isGroup: true, traceId: 'tr_wake_off' })
  const got = rt.收可发出站()
  rt.记交付(got.给)
  let 响应 = null
  const res = {
    writableEnded: false,
    destroyed: false,
    once() {},
    end(txt) { 响应 = JSON.parse(String(txt || '{}')); this.writableEnded = true },
  }
  rt.挂起出站(res, 5)
  assert.equal(rt.队列等待者.size, 1)
  assert.equal(rt.回滚未确认交付(Date.now(), 'host_unload', { wake: false }), 1)
  assert.equal(响应, null, 'wake:false 不得唤醒长轮询抽空刚回滚的未确认消息')
  assert.ok(rt.outbox.some((x) => x.id === items[0].id))
  for (const w of [...rt.队列等待者]) {
    w.已结束 = true
    if (w.定时) clearTimeout(w.定时)
    rt.队列等待者.delete(w)
  }
  if (rt.落盘定时) clearTimeout(rt.落盘定时)

  const rt2 = 建队列运行时('rollback-wake-on')
  rt2.回 = (res, o) => { res.end?.(JSON.stringify(o)) }
  const items2 = rt2.压队列({ text: '默认唤醒', chat: '测试好友', isGroup: true })
  const got2 = rt2.收可发出站()
  rt2.记交付(got2.给)
  let 响应2 = null
  const res2 = {
    writableEnded: false,
    destroyed: false,
    once() {},
    end(txt) { 响应2 = JSON.parse(String(txt || '{}')); this.writableEnded = true },
  }
  rt2.挂起出站(res2, 5)
  assert.equal(rt2.回滚未确认交付(Date.now(), 'bridge_exit'), 1)
  assert.ok(响应2 && 响应2.ok === true && 响应2.条数 === 1, '默认仍应唤醒长轮询取回滚消息')
  assert.ok(items2.length === 1)
  if (rt2.落盘定时) clearTimeout(rt2.落盘定时)
})

test('P1 ND-04：host.js 卸载 effect 任意顺序安全，先清长轮询再回滚并落盘', async () => {
  const cfgPath = path.join(临时家, 'wechat-bridge-config.json')
  const 原配置文本 = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : null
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
    tools: { register() { return () => {} }, list() { return [] }, view() { return [] } },
    webServer: {
      getOrigin() { return 'http://127.0.0.1:18080' },
      register(opts) { routes.set(opts.path, opts.handler); return () => {} },
    },
  }
  fs.writeFileSync(cfgPath, JSON.stringify({ 总开关: false, 令牌: 'p1-unload-token', 日志结构化事件: false }, null, 2), 'utf8')
  const { apply } = await import('../lib/host.js')
  try {
    apply(ctx)
    const call = async (subpath, { method = 'POST', body, headers = {}, rawReq = null } = {}) => {
      const 问号位 = subpath.indexOf('?')
      const 路径部分 = 问号位 >= 0 ? subpath.slice(0, 问号位) : subpath
      const handler = routes.get(`/dsh-wechat-bridge${路径部分}`)
      assert.ok(handler, `路由未注册: ${路径部分}`)
      let raw = null
      const res = {
        statusCode: 200,
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        setHeader() {},
        once() {},
        end(txt) { raw = txt; this.writableEnded = true; this.headersSent = true; return true },
      }
      const req = rawReq || {
        url: `/dsh-wechat-bridge${subpath}`,
        method,
        headers: { host: '127.0.0.1:18080', 'x-bridge-token': 'p1-unload-token', 'content-type': 'application/json', ...headers },
        socket: { remoteAddress: '127.0.0.1' },
        ...(body !== undefined ? { _dshParsedBody: body } : {}),
        async *[Symbol.asyncIterator]() {},
      }
      await handler(req, res)
      return { res, raw, json: raw ? (() => { try { return JSON.parse(String(raw)) } catch { return null } })() : null }
    }
    const sent = await call('/send', { body: { 聊天: '测试好友', 文本: 'P1 卸载回滚消息' } })
    assert.equal(sent.res.statusCode, 200, String(sent.raw))
    const took = await call('/outbox', { method: 'GET' })
    assert.equal(took.res.statusCode, 200, String(took.raw))
    assert.equal(took.json?.条数, 1)
    let 长轮询响应 = null
    const waitRes = {
      statusCode: 200,
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader() {},
      once() {},
      end(txt) { 长轮询响应 = JSON.parse(String(txt || '{}')); this.writableEnded = true; this.headersSent = true; return true },
    }
    const waitReq = {
      url: '/dsh-wechat-bridge/outbox?wait=5',
      method: 'GET',
      headers: { host: '127.0.0.1:18080', 'x-bridge-token': 'p1-unload-token' },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() {},
    }
    const waitHandler = routes.get('/dsh-wechat-bridge/outbox')
    await waitHandler(waitReq, waitRes)
    assert.equal(长轮询响应, null, '长轮询应处于挂起状态')
    for (const d of [...disposers].reverse()) {
      try { d() } catch {}
    }
    assert.ok(长轮询响应 && 长轮询响应.条数 === 0, '卸载应先结束长轮询返回空')
    const outboxFile = path.join(临时家, 'wechat-bridge-outbox.json')
    const saved = JSON.parse(fs.readFileSync(outboxFile, 'utf8'))
    const msgs = Array.isArray(saved?.消息) ? saved.消息 : []
    assert.ok(msgs.some((x) => x && x.text === 'P1 卸载回滚消息'), '卸载应把未确认交付回滚并同步落盘')
  } finally {
    if (原配置文本 === null) { try { fs.unlinkSync(cfgPath) } catch {} }
    else fs.writeFileSync(cfgPath, 原配置文本, 'utf8')
  }
})

test('P1 ND-05：表情本地路径与本地扫描拒绝图库 ID / 相对路径穿越', async () => {
  const packDir = path.join(临时家, 'wechat-memes', 'pack-safe')
  const okFile = path.join(packDir, 'memes', 'happy', 'ok.png')
  fs.mkdirSync(path.dirname(okFile), { recursive: true })
  fs.writeFileSync(okFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  fs.writeFileSync(path.join(临时家, 'secret.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(packDir, 'index.db'))
  db.exec(
    'CREATE TABLE memes ('
    + 'path TEXT PRIMARY KEY, tag TEXT NOT NULL DEFAULT \'wechat\', file_name TEXT NOT NULL DEFAULT \'\', '
    + 'caption TEXT NOT NULL DEFAULT \'\', keywords TEXT NOT NULL DEFAULT \'\', mtime REAL DEFAULT 0, '
    + 'captioned_at REAL, ocr_text TEXT DEFAULT \'\', source TEXT DEFAULT \'local\', '
    + 'updated_at REAL DEFAULT 0, quality_flag TEXT DEFAULT \'\')',
  )
  db.prepare('INSERT INTO memes (path, caption, file_name) VALUES (?, ?, ?)').run('memes/happy/ok.png', '正常图', 'ok.png')
  db.prepare('INSERT INTO memes (path, caption, file_name) VALUES (?, ?, ?)').run('../../secret.png', '穿越图', 'secret.png')
  db.close()
  const badPack = path.join(临时家, 'wechat-memes', 'bad pack')
  fs.mkdirSync(badPack, { recursive: true })
  fs.writeFileSync(path.join(badPack, 'manifest.json'), JSON.stringify({ name: 'bad' }), 'utf8')

  const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  rt.读人物卡 = () => null
  rt.清人物卡 = () => {}
  rt.取聊天记忆桶 = () => ''
  rt.安全写JSON = () => true
  const { createMemeStore } = await import('../lib/host/meme_store.js')
  createMemeStore(rt)
  assert.equal(rt.解析表情本地路径('pack-safe', 'pack-safe/memes/happy/ok.png'), okFile)
  assert.equal(rt.解析表情本地路径('', 'pack-safe/memes/happy/ok.png'), okFile, '不传 pidRaw 时从首段拆分兼容')
  assert.equal(rt.解析表情本地路径('pack-safe', '../secret.png'), '')
  assert.equal(rt.解析表情本地路径('pack-safe', 'pack-safe/../../secret.png'), '')
  assert.equal(rt.解析表情本地路径('../evil', '../evil/secret.png'), '')
  const scanned = rt.本地扫描全量表情图库()
  const memes = Array.isArray(scanned?.memes) ? scanned.memes : []
  assert.ok(memes.some((x) => x.caption === '正常图'), '合法图库条目应被扫描')
  assert.equal(memes.some((x) => x.caption === '穿越图'), false, '穿越路径条目必须被丢弃')
  const root = path.resolve(临时家, 'wechat-memes') + path.sep
  for (const item of memes) {
    assert.ok(path.resolve(item.localPath).toLowerCase().startsWith(root.toLowerCase()), `localPath 越界: ${item.localPath}`)
  }
  // 该包内的 index.db 也被安全验证覆盖：坏包名/坏路径不会产生越界 localPath。
  assert.equal(scanned.packs.some((p) => p.id === 'bad pack'), false)
})

test('P2 ND-06：长轮询只认 res.close；写响应失败回滚刚弹出消息并清交付；队列裁剪带 evict 告警', () => {
  const rt = 建队列运行时('nd06-poll-close')
  rt.回 = () => true
  let reqOnce = 0
  let resClose = null
  const req = { once() { reqOnce += 1 } }
  const res = {
    writableEnded: false,
    destroyed: false,
    req,
    once(ev, fn) { if (ev === 'close') resClose = fn },
    end() {},
  }
  rt.挂起出站(res, 5)
  assert.equal(rt.队列等待者.size, 1)
  assert.equal(reqOnce, 0, '不得再绑定 res.req 的 close，防止请求流读完提前作废长轮询')
  assert.equal(typeof resClose, 'function')
  // writableEnded 为 true 时 close 不应当作断连作废
  res.writableEnded = true
  resClose()
  assert.equal(rt.队列等待者.size, 1)
  res.writableEnded = false
  resClose()
  assert.equal(rt.队列等待者.size, 0)

  const rt2 = 建队列运行时('nd06-write-fail')
  rt2.回 = () => false
  const item = rt2.压队列({ text: '长轮询写失败回滚', chat: '测试好友', isGroup: true, traceId: 'tr_nd06' })
  const res2 = { writableEnded: false, destroyed: false, once() {}, end() {} }
  rt2.挂起出站(res2, 5)
  assert.equal(rt2.交付记录.length, 0, '写响应失败必须清掉刚记的交付记录')
  assert.equal(rt2.outbox.length, 1, '刚弹出的消息必须回滚回 outbox')
  assert.equal(rt2.outbox[0].id, item[0].id)
  assert.equal(rt2.outbox[0].traceId, 'tr_nd06')
  if (rt2.落盘定时) clearTimeout(rt2.落盘定时)

  const rt3 = 建队列运行时('nd06-trim')
  rt3.压队列(Array.from({ length: 51 }, (_, i) => ({
    text: `裁剪消息 ${i}`,
    chat: '测试好友',
    isGroup: false,
    traceId: `tr_nd06_${i}`,
  })))
  assert.equal(rt3.outbox.length, 50)
  const 挤出 = rt3.最近错误.find((x) => x.event === 'outbox.evict')
  assert.ok(挤出)
  assert.equal(挤出.fields.evictedCount, 1)
  if (rt3.落盘定时) clearTimeout(rt3.落盘定时)
})

test('P2 ND-09：提醒 queued/outboxId 生命周期、探活看 exitCode/signalCode、失败/超期/挤出告警', async () => {
  const disposers = []
  const rt = createHostRuntime({
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) {
      try {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
      } catch {}
      return () => {}
    },
  })
  rt.读人物卡 = () => null
  rt.取聊天记忆桶 = () => ''
  rt.outbox.length = 0
  rt.出站队列文件 = path.join(临时家, 'outbox-nd09.json')
  fs.writeFileSync(rt.出站队列文件, JSON.stringify({ 消息: [] }), 'utf8')
  rt.读配置 = () => ({
    总开关: true,
    试运行: false,
    屏蔽规则: [],
    屏蔽系统号: false,
    偷图模式: 'auto',
    外人可用提醒: true,
    绑定: [],
    批量群: [],
  })
  createOutboxQueue(rt)
  const { createRemindersService } = await import('../lib/host/reminders_service.js')
  createRemindersService(rt)
  rt.宿主日志条.length = 0
  rt.最近错误.length = 0
  const 提醒文件 = path.join(临时家, 'wechat-reminders.json')
  const 写提醒 = (items) => {
    fs.writeFileSync(提醒文件, JSON.stringify({ version: 1, items }), 'utf8')
    rt.提醒缓存 = null
  }
  const 建到期提醒 = (id) => ({
    id,
    chat: '测试好友',
    text: `提醒 ${id}`,
    dueAt: Date.now() - 1000,
    createdAt: Date.now() - 2000,
    status: 'pending',
    isMaster: true,
  })

  try {
    // 进程已退出（exitCode 非 null）：即便 killed=false 也不该当活着
    写提醒([建到期提醒('r-dead')])
    rt.桥进程 = { killed: false, exitCode: 1, signalCode: null }
    rt.桥接心跳 = null
    rt.扫到期提醒()
    assert.equal(rt.读提醒表()[0].status, 'pending')
    assert.equal(rt.outbox.length, 0)

    // 进程仍在（exitCode/signalCode 均 null）：即使 killed=true 也视为活着；心跳亦兜底
    写提醒([建到期提醒('r1')])
    rt.桥进程 = { killed: true, exitCode: null, signalCode: null }
    rt.扫到期提醒()
    const r1 = rt.读提醒表().find((x) => x.id === 'r1')
    assert.equal(r1.status, 'queued')
    assert.ok(r1.outboxId)
    const ob1 = rt.outbox.find((x) => x.id === r1.outboxId)
    assert.ok(ob1)
    assert.equal(ob1.reminderId, 'r1')
    rt.标记提醒状态({ reminderId: 'r1', outboxId: r1.outboxId, status: 'sent', nowMs: Date.now() })
    assert.equal(rt.读提醒表().find((x) => x.id === 'r1').status, 'sent')
    assert.ok(rt.读提醒表().find((x) => x.id === 'r1').sentAt > 0)
    rt.收可发出站()

    // 失败（ack 失败等）转 failed 并打 WARN
    写提醒([建到期提醒('r2')])
    rt.扫到期提醒()
    const r2 = rt.读提醒表().find((x) => x.id === 'r2')
    assert.equal(r2.status, 'queued')
    rt.标记提醒状态({
      reminderId: 'r2', outboxId: r2.outboxId, status: 'failed',
      nowMs: Date.now(), reason: 'ack_failed', alert: true, detail: '测试失败',
    })
    assert.equal(rt.读提醒表().find((x) => x.id === 'r2').status, 'failed')
    assert.ok(rt.最近错误.some((x) => x.event === 'reminder.failed' && x.level === 'WARN'))
    rt.收可发出站()

    // 超期丢弃转 failed 并告警
    写提醒([建到期提醒('r3')])
    rt.扫到期提醒()
    const r3 = rt.读提醒表().find((x) => x.id === 'r3')
    const ob3 = rt.outbox.find((x) => x.id === r3.outboxId)
    assert.ok(ob3)
    ob3.expiresAt = Date.now() - 1
    rt.清过期队列()
    assert.equal(rt.读提醒表().find((x) => x.id === 'r3').status, 'failed')
    assert.ok(rt.最近错误.some((x) => x.event === 'reminder.failed' && x.fields && x.fields.reason === 'outbox_expire'))

    // 队列挤出转 failed 并告警
    写提醒([建到期提醒('r4')])
    rt.扫到期提醒()
    const r4 = rt.读提醒表().find((x) => x.id === 'r4')
    assert.equal(r4.status, 'queued')
    rt.压队列(Array.from({ length: 51 }, (_, i) => ({
      text: `挤占消息 ${i}`,
      chat: '测试好友',
      isGroup: false,
    })))
    assert.equal(rt.读提醒表().find((x) => x.id === 'r4').status, 'failed')
    assert.ok(rt.最近错误.some((x) => x.event === 'reminder.failed' && x.fields && x.fields.reason === 'outbox_evict'))

    // normalizeReminderList 读盘保留 queued，不会退回 pending 重复下发
    const queuedNorm = rt.读提醒表().find((x) => x.id === 'r4')
    assert.equal(queuedNorm.status, 'failed')
  } finally {
    for (const d of disposers.reverse()) {
      try { d() } catch {}
    }
    if (rt.落盘定时) clearTimeout(rt.落盘定时)
    try { fs.unlinkSync(path.join(临时家, 'wechat-reminders.json')) } catch {}
  }
})
