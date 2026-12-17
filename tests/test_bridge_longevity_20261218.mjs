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
