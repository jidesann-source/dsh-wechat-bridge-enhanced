// lib/host_logger.js 单测：统一格式、限时 DEBUG、独立错误环、磁盘分页、脱敏、子进程日志接入。
//   node --test tests/test_host_logger.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-logger-home-'))
process.env.DSH_HOME = 临时家
delete process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE
delete process.env.DSH_WECHAT_BRIDGE_LOG_FILE
delete process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE
delete process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE

const {
  createHostLogger,
  UNIFIED_LOG_RE,
  parseLogLine,
  normalizeLogLevel,
  newTraceId,
  createDiagnosticRedactor,
  buildDiagnosticBundle,
  formatLocalTimestampMs,
  inferLegacyLevel,
} = await import('../lib/host_logger.js')
const { createHostRuntime } = await import('../lib/host/runtime.js')
const { createPythonBridgeProc, createLineBuffer } = await import('../lib/host/python_bridge_proc.js')

const 临时目录们 = [临时家]
function 新建目录(prefix = 'dsh-host-logger-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  临时目录们.push(dir)
  return dir
}

after(() => {
  for (const dir of 临时目录们) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

function 新建日志器(dir, extra = {}) {
  return createHostLogger({
    logDir: dir,
    hostLogFile: path.join(dir, 'host.log'),
    bridgeLogFile: path.join(dir, 'bridge.log'),
    hostEventsFile: path.join(dir, 'host-events.jsonl'),
    bridgeEventsFile: path.join(dir, 'py-events.jsonl'),
    getConfig: () => ({ 日志级别: 'INFO', 调试模式截止: 0, 日志结构化事件: true }),
    ...extra,
  })
}

test('统一格式生成与 UNIFIED_LOG_RE 双向解析', () => {
  const dir = 新建目录()
  const logger = 新建日志器(dir)
  const traceId = newTraceId()
  assert.match(traceId, /^tr_[a-z0-9]{10}$/)
  const entry = logger.info('outbox', '发送完成', {
    traceId,
    event: 'outbox.ack',
    costMs: 123,
    fields: { outboxId: 'ob_1', chat: '测试群', note: 'a=b' },
  })
  assert.ok(entry)
  assert.match(entry.raw, UNIFIED_LOG_RE)
  assert.ok(entry.raw.includes(`[trace=${traceId}]`))
  assert.ok(entry.raw.includes('costMs=123'))
  const parsed = parseLogLine(entry.raw, { source: 'host', seq: 1 })
  assert.equal(parsed.level, 'INFO')
  assert.equal(parsed.mod, 'outbox')
  assert.equal(parsed.traceId, traceId)
  assert.equal(parsed.msg, '发送完成')
  assert.equal(parsed.fields.outboxId, 'ob_1')
  assert.equal(parsed.fields.costMs, '123')
  assert.equal(normalizeLogLevel('debug'), 'DEBUG')
  assert.equal(normalizeLogLevel('bad'), 'INFO')
  const disk = fs.readFileSync(path.join(dir, 'host.log'), 'utf8')
  assert.ok(disk.includes(entry.raw))
  const evLines = fs.readFileSync(path.join(dir, 'host-events.jsonl'), 'utf8').trim().split('\n')
  const ev = JSON.parse(evLines[evLines.length - 1])
  assert.equal(ev.event, 'outbox.ack')
  assert.equal(ev.traceId, traceId)
  assert.equal(ev.fields.chat, '测试群')
})

test('rt.记账 向后兼容、自动级别推断与旧宿主日志迁移提示', () => {
  const oldFile = path.join(临时家, 'wechat-bridge-host.log')
  fs.writeFileSync(oldFile, 'legacy\n', 'utf8')
  const rt = createHostRuntime({
    logger: { info() {}, warn() {}, error() {} },
  })
  assert.ok(Array.isArray(rt.日志))
  assert.equal(rt.日志, rt.log.legacyHostLines)
  assert.ok(Array.isArray(rt.宿主日志条))
  assert.ok(Array.isArray(rt.最近错误))
  assert.ok(rt.活跃Trace表 instanceof Map)
  rt.记账('普通流水一条')
  rt.记账('⚠ 看图回落了一条')
  rt.记账('✗ 彻底失败')
  const entries = rt.宿主日志条
  const 普通 = entries.find((x) => x.msg.includes('普通流水一条'))
  const 警告 = entries.find((x) => x.msg.includes('看图回落了一条'))
  const 错误 = entries.find((x) => x.msg.includes('彻底失败'))
  assert.equal(普通.level, 'INFO')
  assert.equal(警告.level, 'WARN')
  assert.equal(错误.level, 'ERROR')
  assert.ok(rt.最近错误.some((x) => x.msg.includes('彻底失败')))
  assert.ok(entries.some((x) => x.event === 'log.migrate' && x.msg.includes('收敛至 logs/')))
  assert.ok(rt.日志.every((line) => UNIFIED_LOG_RE.test(line)))
  fs.rmSync(oldFile, { force: true })
})

test('inferLegacyLevel：计数已清零不误标 ERROR，真崩溃仍为 ERROR', () => {
  assert.equal(inferLegacyLevel('桥接稳定运行 60 秒，自启退避计数已清零'), 'INFO')
  assert.equal(inferLegacyLevel('桥接稳定运行 60 秒，自启崩溃计数已清零'), 'INFO')
  assert.equal(inferLegacyLevel('桥接进程崩溃退出'), 'ERROR')
  const rt = createHostRuntime({
    logger: { info() {}, warn() {}, error() {} },
  })
  rt.记账('桥接稳定运行 60 秒，自启崩溃计数已清零')
  assert.equal(
    rt.宿主日志条.find((x) => x.msg.includes('自启崩溃计数已清零')).level,
    'INFO',
  )
  assert.equal(
    rt.最近错误.some((x) => x.msg.includes('自启崩溃计数已清零')),
    false,
  )
})

test('限时 DEBUG 生效与到期自动回落 INFO', () => {
  const dir = 新建目录()
  let cfg = { 日志级别: 'WARN', 调试模式截止: Date.now() + 5000, 日志结构化事件: false }
  const logger = 新建日志器(dir, { getConfig: () => cfg, hostLogFile: '', hostEventsFile: '' })
  assert.equal(logger.getSummary().effectiveLevel, 'DEBUG')
  assert.ok(logger.debug('host', '调试可见'))
  cfg = { ...cfg, 调试模式截止: Date.now() - 1 }
  assert.equal(logger.debug('host', '调试应被挡'), null)
  assert.equal(logger.getSummary().effectiveLevel, 'WARN')
  assert.equal(logger.info('host', '低于 WARN 被挡'), null)
  assert.ok(logger.warn('host', 'WARN 可落'))
  logger.setLevelPolicy({ level: 'INFO', debugMinutes: 10 })
  assert.equal(logger.getSummary().effectiveLevel, 'DEBUG')
  assert.ok(logger.debug('host', '临时调试可见'))
  logger.setLevelPolicy({ debugMinutes: 0 })
  assert.equal(logger.getSummary().effectiveLevel, 'INFO')
})

test('recentErrors 独立防刷洗：灌入 500 条 INFO 后 ERROR 仍完整保留', () => {
  const dir = 新建目录()
  const logger = 新建日志器(dir, {
    getConfig: () => ({ 日志级别: 'INFO', 调试模式截止: 0, 日志结构化事件: false }),
    maxMemoryHost: 50,
    maxMemoryStruct: 50,
    maxMemoryErrors: 100,
  })
  for (let i = 0; i < 500; i += 1) logger.info('host', `info-${i}`)
  for (let i = 0; i < 10; i += 1) logger.error('host', `err-${i}`)
  for (let i = 0; i < 500; i += 1) logger.info('host', `after-${i}`)
  assert.equal(logger.recentErrors.length, 10)
  assert.ok(logger.recentErrors.every((x) => x.level === 'ERROR'))
  assert.ok(logger.recentErrors.some((x) => x.msg === 'err-0'))
  assert.equal(logger.hostEntries.length, 50)
})

test('磁盘日志分页读取：跨 .1 备份文件与 cursor 翻页', () => {
  const dir = 新建目录()
  const base = path.join(dir, 'host.log')
  const lines = []
  for (let i = 0; i < 6; i += 1) {
    lines.push(`${formatLocalTimestampMs(new Date(2026, 0, 1, 10, 0, i))} [INFO] [ops] 磁盘行 ${i}`)
  }
  fs.writeFileSync(`${base}.1`, `${lines.slice(0, 3).join('\n')}\n`, 'utf8')
  fs.writeFileSync(base, `${lines.slice(3).join('\n')}\n`, 'utf8')
  const logger = createHostLogger({
    logDir: dir,
    hostLogFile: base,
    getConfig: () => ({ 日志级别: 'INFO', 日志结构化事件: false }),
  })
  const p1 = logger.query({ source: 'host', scope: 'disk', limit: 2 })
  assert.equal(p1.totalMatched, 6)
  assert.equal(p1.hasMore, true)
  assert.deepEqual(p1.items.map((x) => x.msg), ['磁盘行 4', '磁盘行 5'])
  const p2 = logger.query({ source: 'host', scope: 'disk', limit: 2, cursor: p1.nextCursor })
  assert.deepEqual(p2.items.map((x) => x.msg), ['磁盘行 2', '磁盘行 3'])
  const p3 = logger.query({ source: 'host', scope: 'disk', limit: 2, cursor: p2.nextCursor })
  assert.deepEqual(p3.items.map((x) => x.msg), ['磁盘行 0', '磁盘行 1'])
  assert.equal(p3.hasMore, false)
  assert.equal(p3.nextCursor, '')
})

test('磁盘日志无时间戳残片继承上一个时间戳，不倒挂到新日志之后', () => {
  const dir = 新建目录()
  const base = path.join(dir, 'host.log')
  const oldTs = formatLocalTimestampMs(new Date(2026, 0, 1, 10, 0, 0))
  const newTs = formatLocalTimestampMs(new Date(2026, 0, 1, 10, 1, 0))
  fs.writeFileSync(base, [
    `${oldTs} [INFO] [ops] 旧时间戳行`,
    '无时间戳残片行',
    `${newTs} [INFO] [ops] 新时间戳行`,
  ].join('\n') + '\n', 'utf8')
  const logger = createHostLogger({
    logDir: dir,
    hostLogFile: base,
    getConfig: () => ({ 日志级别: 'INFO', 日志结构化事件: false }),
  })
  const page = logger.query({ source: 'host', scope: 'disk', limit: 10 })
  const msgs = page.items.map((x) => x.msg)
  const fragIdx = msgs.indexOf('无时间戳残片行')
  const newIdx = msgs.indexOf('新时间戳行')
  assert.ok(fragIdx >= 0 && newIdx >= 0)
  assert.ok(fragIdx < newIdx, msgs.join(' | '))
})

test('脱敏器覆盖密钥、wxid、群 ID、本机路径、长正文，同包内映射一致', () => {
  const redact = createDiagnosticRedactor({
    令牌: 'super-secret-token',
    主人: ['wxid_owner9999'],
    主人显示名: '主人昵称',
    绑定: [{ 聊天: '测试群' }],
  }, { maskChatText: true })
  const raw = [
    '令牌 super-secret-token',
    'Authorization: Bearer abcdef123456',
    'x-bridge-token: token-xyz',
    'sk-abcdefghijklmnopqrstuv',
    'SESSDATA=abc123; bili_jct=def456',
    'C:\\Users\\Alice\\Documents\\file.txt',
    'wxid_friendabc123 和 wxid_friendabc123 和 wxid_owner9999',
    '12345678@chatroom 群聊 测试群 主人昵称',
    '「' + '这是一段超过十六个字的长聊天正文内容示例' + '」',
  ].join('\n')
  const out = redact(raw)
  assert.doesNotMatch(out, /super-secret-token/)
  assert.doesNotMatch(out, /abcdef123456/)
  assert.doesNotMatch(out, /token-xyz/)
  assert.doesNotMatch(out, /sk-abcdefghijklmnopqrstuv/)
  assert.doesNotMatch(out, /abc123/)
  assert.doesNotMatch(out, /Alice/)
  assert.match(out, /C:\\Users\\<USER>\\Documents/)
  assert.doesNotMatch(out, /wxid_friendabc123/)
  assert.doesNotMatch(out, /wxid_owner9999/)
  assert.doesNotMatch(out, /12345678@chatroom/)
  assert.equal(out.includes('测试群'), false)
  assert.equal(out.includes('主人昵称'), false)
  const m = out.match(/wxid_\*\*\*([a-f0-9]{4})/g) || []
  assert.ok(m.length >= 3)
  assert.equal(m[0], m[1])
  assert.notEqual(m[0], m[2])
  assert.match(out, /12345678@chatroom|room_\*\*\*[a-f0-9]{4}/)
  assert.doesNotMatch(out, /超过十六个字的长聊天正文内容示例/)
  assert.match(out, /…\(len=\d+\)」/)

  const logger = 新建日志器(新建目录())
  logger.error('inbound', '主人昵称 触发 wxid_owner9999 令牌 super-secret-token', { traceId: 'tr_diag1' })
  const bundle = buildDiagnosticBundle({
    logger,
    config: { 令牌: 'super-secret-token', 主人: ['wxid_owner9999'], 日志级别: 'INFO' },
    format: 'json',
    traceId: 'tr_diag1',
  })
  assert.equal(bundle.ok, true)
  assert.doesNotMatch(bundle.content, /super-secret-token/)
  assert.doesNotMatch(bundle.content, /wxid_owner9999/)
  assert.match(bundle.content, /"日志级别": "INFO"/)
})

test('python_bridge_proc.记进() 去掉双重时间戳、分片拆包拼接与结构化入环', () => {
  const dir = 新建目录()
  const logger = 新建日志器(dir)
  const rt = { ctx: {}, log: logger }
  createPythonBridgeProc(rt)
  assert.ok(Array.isArray(rt.进程日志))
  assert.ok(Array.isArray(rt.进程日志条))
  rt.记进('2026-12-17 17:34:00 旧时间戳桥接日志')
  const last1 = rt.进程日志[rt.进程日志.length - 1]
  assert.equal(last1, '2026-12-17 17:34:00 旧时间戳桥接日志')
  assert.equal((last1.match(/\d{4}-\d{2}-\d{2}/g) || []).length, 1)
  assert.equal(rt.进程日志条[rt.进程日志条.length - 1].source, 'bridge')

  rt.记进('2026-12-17 17:34:00.123 [INFO] [bridge] 统一格式日志', { stream: 'stdout' })
  const last2 = rt.进程日志[rt.进程日志.length - 1]
  assert.equal(last2, '2026-12-17 17:34:00.123 [INFO] [bridge] 统一格式日志')
  assert.equal((last2.match(/2026-12-17/g) || []).length, 1)

  rt.记进('[进程出错] Traceback: boom', { stream: 'stderr' })
  const last3 = rt.进程日志[rt.进程日志.length - 1]
  assert.match(last3, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[ERROR\] \[proc\]/)
  assert.ok(logger.recentErrors.some((x) => x.source === 'bridge' && x.level === 'ERROR'))

  const chunks = []
  const buf = createLineBuffer((line) => chunks.push(line))
  buf.push('第一行\n第二')
  buf.push('行后半\r\n第三行')
  buf.flush()
  assert.deepEqual(chunks, ['第一行', '第二行后半', '第三行'])
})
