// Trace 透传与关键业务日志单测：出站队列 trace 保留/告警、host_llm 选型与失败原因、vision 耗时与回落。
//   node --test tests/test_trace_propagation.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trace-prop-home-'))
process.env.DSH_HOME = 临时家
process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_LOG_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE = 'off'

const { createHostRuntime } = await import('../lib/host/runtime.js')
const { createOutboxQueue } = await import('../lib/host/outbox_queue.js')
const {
  listHostLlmCatalog,
  resolveHostLlmSelection,
  callHostLlmText,
  callHostLlmVision,
} = await import('../lib/host_llm.js')
const {
  看图详情,
  flushVisionCacheSync,
  _resetVisionCacheForTest,
} = await import('../lib/vision.js')

after(() => {
  try { flushVisionCacheSync() } catch {}
  try { _resetVisionCacheForTest() } catch {}
  try { fs.rmSync(临时家, { recursive: true, force: true }) } catch {}
})

let 序号 = 0
function 建队列运行时() {
  序号 += 1
  const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  rt.读人物卡 = () => null
  rt.取聊天记忆桶 = () => ''
  rt.outbox.length = 0
  rt.出站队列文件 = path.join(临时家, `outbox-${序号}.json`)
  fs.writeFileSync(rt.出站队列文件, JSON.stringify({ 消息: [] }), 'utf8')
  createOutboxQueue(rt)
  // 清理启动恢复阶段的日志，便于精确断言业务日志
  rt.宿主日志条.length = 0
  rt.最近错误.length = 0
  rt.日志.length = 0
  return rt
}

function 捕获日志器() {
  const calls = []
  const push = (level) => (mod, msg, meta = {}) => {
    calls.push({ level, mod, msg, meta })
  }
  return {
    calls,
    debug: push('debug'),
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
  }
}

test('压队列保留 traceId/msgId/receivedAtMs（含拆条与回补重试），过期/满溢/回补均打 WARN', () => {
  const rt = 建队列运行时()
  const receivedAtMs = 1700000000123
  const 入 = rt.压队列({
    text: '第一条第二段',
    段们: ['第一条', '第二段'],
    chat: '测试私聊',
    isGroup: false,
    traceId: 'tr_prop0001',
    msgId: 'msg_1001',
    receivedAtMs,
  })
  assert.equal(入.length, 2)
  for (const it of 入) {
    assert.equal(it.traceId, 'tr_prop0001')
    assert.equal(it.msgId, 'msg_1001')
    assert.equal(it.receivedAtMs, receivedAtMs)
  }
  assert.equal(入[0].groupId, 入[1].groupId)
  assert.notEqual(入[0].id, 入[1].id)
  assert.ok(rt.宿主日志条.some((x) => x.event === 'outbox.enq' && x.traceId === 'tr_prop0001'))

  // 模拟 120 秒未确认私聊回补：副本保留 traceId/msgId/receivedAtMs，并写 WARN 含 ID 列表
  const 原件 = { ...入[0] }
  rt.outbox.length = 0
  rt.交付记录.push({
    项: 原件,
    原项: { ...原件 },
    at: Date.now() - 130_000,
    acked: false,
    isGroup: false,
    已回补: false,
  })
  const 回补 = rt.回补未确认私聊(Date.now())
  assert.equal(回补, 1)
  assert.equal(rt.outbox.length, 1)
  assert.equal(rt.outbox[0].traceId, 'tr_prop0001')
  assert.equal(rt.outbox[0].msgId, 'msg_1001')
  assert.equal(rt.outbox[0].receivedAtMs, receivedAtMs)
  const 回补日志 = rt.最近错误.find((x) => x.event === 'outbox.requeue')
  assert.ok(回补日志)
  assert.equal(回补日志.level, 'WARN')
  assert.equal(回补日志.fields.count, 1)
  assert.ok(回补日志.fields.outboxIds.includes(原件.id))
  assert.ok(回补日志.fields.traceIds.includes('tr_prop0001'))

  // 过期丢弃 WARN
  rt.outbox.length = 0
  rt.outbox.push({
    id: 'ob_expire1',
    text: '过期消息',
    chat: '测试私聊',
    traceId: 'tr_expire1',
    at: Date.now() - 5000,
    expiresAt: Date.now() - 10,
  })
  const 丢弃 = rt.清过期队列()
  assert.equal(丢弃, 1)
  assert.equal(rt.outbox.length, 0)
  const 过期日志 = rt.最近错误.find((x) => x.event === 'outbox.expire')
  assert.ok(过期日志)
  assert.equal(过期日志.level, 'WARN')
  assert.equal(过期日志.fields.droppedCount, 1)
  assert.equal(过期日志.fields.items[0].outboxId, 'ob_expire1')
  assert.equal(过期日志.fields.items[0].traceId, 'tr_expire1')

  // 队列满 50 条挤出 WARN
  rt.outbox.length = 0
  rt.最近错误.length = 0
  const 批量 = Array.from({ length: 51 }, (_, i) => ({
    text: `批量消息 ${i}`,
    chat: '测试私聊',
    isGroup: false,
    traceId: `tr_evict${i}`,
    msgId: `msg_evict_${i}`,
    receivedAtMs: 1700000000000 + i,
  }))
  rt.压队列(批量)
  assert.equal(rt.outbox.length, 50)
  const 挤出日志 = rt.最近错误.find((x) => x.event === 'outbox.evict')
  assert.ok(挤出日志)
  assert.equal(挤出日志.level, 'WARN')
  assert.equal(挤出日志.fields.evictedCount, 1)
  assert.equal(挤出日志.fields.queueLen, 50)
  assert.equal(挤出日志.traceId, 'tr_evict0')

  // 收可发出站放行时保留 trace，并记录 DEBUG dispatch
  rt.log.setLevelPolicy({ level: 'DEBUG' })
  const 取 = rt.收可发出站()
  assert.equal(取.给.length, 50)
  assert.ok(取.给.every((x) => String(x.traceId || '').startsWith('tr_evict')))
  assert.ok(rt.宿主日志条.some((x) => x.event === 'outbox.dispatch' && x.level === 'DEBUG' && x.traceId))
})

function 建LlmCtx(streamFactory) {
  let streamImpl = streamFactory
  return {
    setStream(fn) { streamImpl = fn },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'p', model: 'text-only' }),
    },
    get(name) {
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'p', name: 'P' }],
          listModels: async () => [
            { id: 'text-only', name: 'Text', inputModalities: ['text'] },
            { id: 'vision-flash', name: 'Vision Flash', inputModalities: ['text', 'image'] },
          ],
          resolveModelInfo: async (_p, m) => ({
            inputModalities: m === 'vision-flash' ? ['text', 'image'] : ['text'],
          }),
          resolveCallConfig: async (cfg) => ({ ...cfg, resolved: true }),
          prepareCall: async (base) => ({
            stream: async function* () {
              yield* streamImpl(base)
            },
          }),
        }
      }
      if (name === 'attachments') {
        return { saveImage: async () => ({ attachmentId: 'att-1' }) }
      }
      return undefined
    },
  }
}

test('host_llm：模型目录/选型/文本/看图日志覆盖正常、空正文、仅思考、超时与流错误', async () => {
  const logger = 捕获日志器()
  const ctx = 建LlmCtx(async function* () {
    yield { type: 'text-delta', text: '正常回复' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })

  const cat = await listHostLlmCatalog(ctx, { force: true, logger, traceId: 'tr_cat0001', scene: 'test' })
  assert.equal(cat.available, true)
  const catLog = logger.calls.find((x) => x.meta?.event === 'llm.catalog')
  assert.ok(catLog)
  assert.equal(catLog.level, 'debug')
  assert.equal(catLog.meta.traceId, 'tr_cat0001')
  assert.equal(catLog.meta.fields.providers, 1)

  const sel = await resolveHostLlmSelection(ctx, {}, { requireImage: true, logger, traceId: 'tr_sel0001', scene: 'test' })
  assert.deepEqual(sel, { ok: true, provider: 'p', model: 'vision-flash' })
  const selLog = logger.calls.find((x) => x.meta?.event === 'llm.select' && x.meta?.traceId === 'tr_sel0001')
  assert.ok(selLog)
  assert.equal(selLog.level, 'debug')
  assert.equal(selLog.meta.fields.branch, 'flash')

  const normal = await callHostLlmText(ctx, {}, { system: 's', user: 'u', logger, traceId: 'tr_llm0001', scene: 'profile' })
  assert.equal(normal.ok, true)
  assert.equal(normal.文, '正常回复')
  const normalLog = logger.calls.find((x) => x.meta?.event === 'llm.text' && x.meta?.traceId === 'tr_llm0001')
  assert.ok(normalLog)
  assert.equal(normalLog.level, 'debug')
  assert.equal(normalLog.meta.fields.ok, true)
  assert.equal(normalLog.meta.fields.scene, 'profile')
  assert.ok(Number(normalLog.meta.costMs) >= 0)

  ctx.setStream(async function* () {
    yield { type: 'reasoning-delta', text: '先想一下' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const onlyThink = await callHostLlmText(ctx, {}, { user: 'u', logger, traceId: 'tr_think001', scene: 'think' })
  assert.equal(onlyThink.ok, false)
  assert.match(onlyThink.说, /仅输出思考过程无正文/)
  const thinkLog = logger.calls.find((x) => x.meta?.event === 'llm.text' && x.meta?.traceId === 'tr_think001')
  assert.equal(thinkLog.level, 'warn')
  assert.equal(thinkLog.meta.event, 'llm.text')
  assert.equal(thinkLog.meta.fields.ok, false)
  assert.match(thinkLog.meta.fields.reason, /仅输出思考过程无正文/)

  ctx.setStream(async function* () {
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const empty = await callHostLlmText(ctx, {}, { user: 'u', logger, traceId: 'tr_empty001', scene: 'empty' })
  assert.equal(empty.ok, false)
  assert.match(empty.说, /宿主模型返回空内容/)
  const emptyLog = logger.calls.find((x) => x.meta?.event === 'llm.text' && x.meta?.traceId === 'tr_empty001')
  assert.equal(emptyLog.level, 'warn')
  assert.match(emptyLog.meta.fields.reason, /空内容/)

  ctx.setStream(async function* () {
    await new Promise(() => {})
  })
  const timeout = await callHostLlmText(ctx, {}, { user: 'u', timeoutMs: 25, logger, traceId: 'tr_time001', scene: 'timeout' })
  assert.equal(timeout.ok, false)
  assert.match(timeout.说, /超时/)
  const timeoutLog = logger.calls.find((x) => x.meta?.event === 'llm.text' && x.meta?.traceId === 'tr_time001')
  assert.equal(timeoutLog.level, 'warn')
  assert.match(timeoutLog.meta.fields.err, /超时/)

  ctx.setStream(async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'stream boom' } } }
  })
  const streamErr = await callHostLlmText(ctx, {}, { user: 'u', logger, traceId: 'tr_err0001', scene: 'stream' })
  assert.equal(streamErr.ok, false)
  assert.match(streamErr.说, /stream boom/)
  const streamLog = logger.calls.find((x) => x.meta?.event === 'llm.text' && x.meta?.traceId === 'tr_err0001')
  assert.equal(streamLog.level, 'error')
  assert.match(streamLog.meta.fields.err, /stream boom/)

  ctx.setStream(async function* () {
    yield { type: 'text-delta', text: '看图描述' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const vis = await callHostLlmVision(ctx, {}, {
    dataBuf: Buffer.from([0xff, 0xd8, 0xff]),
    mime: 'image/jpeg',
    fileName: 'a.jpg',
    prompt: '描述',
    logger,
    traceId: 'tr_visllm01',
    scene: 'vision',
  })
  assert.equal(vis.ok, true)
  const visLog = logger.calls.find((x) => x.meta?.event === 'llm.vision' && x.meta?.traceId === 'tr_visllm01')
  assert.ok(visLog)
  assert.equal(visLog.level, 'debug')
  assert.equal(visLog.meta.fields.ok, true)
  assert.equal(visLog.meta.fields.descLen, '看图描述'.length)
})

function makeMinimalJpeg(width, height) {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00])
  const sof = Buffer.alloc(19)
  sof[0] = 0xff
  sof[1] = 0xc0
  sof.writeUInt16BE(17, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  sof[9] = 3
  return Buffer.concat([head, sof, Buffer.from([0xff, 0xd9])])
}

test('vision：看图详情透传 traceId，记录 prepMs/inferMs/costMs，通道回落打 WARN', async () => {
  _resetVisionCacheForTest()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trace-vision-'))
  const img = path.join(dir, 'trace.jpg')
  fs.writeFileSync(img, makeMinimalJpeg(800, 600))
  const logger = 捕获日志器()
  try {
    const d = await 看图详情(img, '图片', { 看图: true, 反重力看图: true, 视觉走宿主账号: true }, {
      knownBlank: false,
      logger,
      traceId: 'tr_vis0001',
      agyVision: async () => ({ ok: false, 说: '模拟 agy 失败' }),
      hostVision: async () => ({ ok: true, 描述: '宿主成功描述' }),
    })
    assert.equal(d.描述, '宿主成功描述')
    assert.equal(d.引擎, 'host')
    const fallback = logger.calls.find((x) => x.level === 'warn' && x.meta?.event === 'vision.infer')
    assert.ok(fallback)
    assert.equal(fallback.mod, 'vision')
    assert.equal(fallback.meta.traceId, 'tr_vis0001')
    assert.equal(fallback.meta.fields.fallbackFrom, 'agy')
    assert.match(String(fallback.meta.fields.err), /模拟 agy 失败/)
    const done = logger.calls.find((x) => x.level === 'info' && x.meta?.event === 'vision.infer' && x.meta?.traceId === 'tr_vis0001')
    assert.ok(done)
    assert.equal(done.meta.fields.engine, 'host')
    assert.equal(typeof done.meta.fields.prepMs, 'number')
    assert.equal(typeof done.meta.fields.inferMs, 'number')
    assert.ok(Number(done.meta.fields.costMs) >= 0)
  } finally {
    _resetVisionCacheForTest()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('2026-12-19：wx_draw 入队带 trace 并记已入队画图；draw_service onComplete 透传 trace 到出站；视觉默认 16s', () => {
  const wxDrawSrc = fs.readFileSync(new URL('../lib/host/tools/wx_draw.js', import.meta.url), 'utf8')
  const drawSvcSrc = fs.readFileSync(new URL('../lib/host/draw_service.js', import.meta.url), 'utf8')
  assert.match(wxDrawSrc, /const 活跃Trace = 键 \? rt\.活跃Trace表\?\.get\?\.\(键\) : null/)
  assert.match(wxDrawSrc, /traceId: \(活跃Trace && 活跃Trace\.traceId\) \|\| ''/)
  assert.match(wxDrawSrc, /msgId: \(活跃Trace && 活跃Trace\.msgId\) \|\| ''/)
  assert.match(wxDrawSrc, /receivedAtMs: Number\(\(活跃Trace && 活跃Trace\.receivedAtMs\) \|\| 0\) \|\| 0/)
  assert.match(wxDrawSrc, /if \(键 && rt\.本轮已入队画图 && typeof rt\.本轮已入队画图\.add === 'function'\) rt\.本轮已入队画图\.add\(键\)/)
  assert.match(drawSvcSrc, /traceId: \(job && job\.traceId\) \|\| ''/)
  assert.match(drawSvcSrc, /msgId: \(job && job\.msgId\) \|\| ''/)
  assert.match(drawSvcSrc, /receivedAtMs: Number\(\(job && job\.receivedAtMs\) \|\| 0\) \|\| 0/)
  // 群聊实时入站宿主视觉默认超时收紧到 16 秒，显式 timeoutMs>0 的调用方仍优先
  const profileSrc = fs.readFileSync(new URL('../lib/host/profile_memory.js', import.meta.url), 'utf8')
  assert.match(profileSrc, /宿主看图默认超时毫秒 = 16000/)
  assert.match(profileSrc, /Number\(params && params\.timeoutMs\) > 0/)
})
