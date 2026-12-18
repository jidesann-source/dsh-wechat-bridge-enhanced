// W2-A 深度审计回归单测：DN-07 / DN-09(store/service) / DN-14 / DN-15 / DN-18 / DN-21
// 跑法：node --test tests/test_deep_audit_w2a.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deep-audit-w2a-'))
process.env.DSH_HOME = tmp
for (const k of [
  'DSH_WECHAT_BRIDGE_HOST_LOG_FILE', 'DSH_WECHAT_BRIDGE_LOG_FILE',
  'DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE', 'DSH_WECHAT_BRIDGE_PY_EVENTS_FILE',
]) delete process.env[k]

globalThis.__w2aVision = { prepareCalls: [], prepareGate: null, prepareDelayMs: 0, onPrepare: null }
const fakeVisionSource = `
const cfg = () => globalThis.__w2aVision || {}
export async function 准备图片(src) {
  const c = cfg()
  if (Array.isArray(c.prepareCalls)) c.prepareCalls.push(String(src || ''))
  if (c.prepareGate) await c.prepareGate
  if (Number(c.prepareDelayMs) > 0) await new Promise((r) => setTimeout(r, Number(c.prepareDelayMs)))
  if (typeof c.onPrepare === 'function') await c.onPrepare(String(src || ''))
  return { ok: true, path: src }
}
export async function 看图详情() { throw new Error('vision disabled in w2a test') }
`
const fakeVisionUrl = `data:text/javascript;base64,${Buffer.from(fakeVisionSource, 'utf8').toString('base64')}`

const fakeManagerSource = `
export function createDrawWebManager(deps) {
  globalThis.__w2aDrawDeps = deps
  return {
    enqueue(job) { return { ok: true, jobId: 'fake-' + String((job && job.id) || '1'), position: 1 } },
    getStatus() { return { enabled: true, pausedForAuth: false, queueLength: 0, pendingWorkbenchCount: 0, activeJobSource: '' } },
    cancelByPredicate() { return { ok: true, cancelled: 0 } },
    dispose() {},
  }
}
`
const fakeManagerUrl = `data:text/javascript;base64,${Buffer.from(fakeManagerSource, 'utf8').toString('base64')}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = String(context.parentURL || '').replace(/\\/g, '/')
    if (
      (specifier === '../vision.js' || specifier === '../../vision.js')
      && (parent.includes('/lib/host/meme_workbench_service.js') || parent.includes('/lib/host/tools/wx_draw.js'))
    ) {
      return { url: fakeVisionUrl, shortCircuit: true }
    }
    if (
      specifier === '../draw_web.js'
      && parent.includes('/lib/host/draw_service.js')
    ) {
      return { url: fakeManagerUrl, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const logic = await import(pathToFileURL(path.join(ROOT, 'lib', 'logic', 'meme_workbench.js')).href)
const drawWeb = await import(pathToFileURL(path.join(ROOT, 'lib', 'draw_web.js')).href)
const drawAudit = await import(pathToFileURL(path.join(ROOT, 'lib', 'draw_audit.js')).href)
const constants = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'constants.js')).href)
const {
  createMemeWorkbenchService,
  withPackRetagLock,
} = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'meme_workbench_service.js')).href)
const { createDrawService } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'draw_service.js')).href)
const { registerWxDraw } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'tools', 'wx_draw.js')).href)
const { createHostRuntime } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'runtime.js')).href)
const { createMemeStore } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'meme_store.js')).href)

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
}

function waitFor(cond, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const tick = () => {
      let ok = false
      try { ok = Boolean(cond()) } catch { ok = false }
      if (ok) return resolve()
      if (Date.now() > deadline) return reject(new Error('waitFor timeout'))
      setTimeout(tick, 10)
    }
    tick()
  })
}

after(() => {
  globalThis.__w2aVision = { prepareCalls: [], prepareGate: null, prepareDelayMs: 0, onPrepare: null }
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
})

// ---------- DN-21：Windows 危险文件名 / URL 解析 / 括号配平 JSON 解析 ----------

test('DN-21：isWindowsUnsafeFileName 拦截保留设备名与段尾点空格，并接入三处校验', () => {
  const {
    isWindowsUnsafeFileName,
    isValidMemePackId,
    isSafeRelMemePath,
    isSafeDrawFileName,
    extractPackAndRelFromMemeUrl,
  } = logic
  for (const bad of ['CON', 'con', 'CON.png', 'Prn.txt', 'AUX', 'NUL', 'COM1', 'com9.jpg', 'LPT1', 'lpt9.webp', 'foo.', 'foo ']) {
    assert.equal(isWindowsUnsafeFileName(bad), true, bad)
  }
  for (const ok of ['console.png', 'COM0', 'a.png', 'draw-1.jpg', 'normal']) {
    assert.equal(isWindowsUnsafeFileName(ok), false, ok)
  }
  assert.equal(isValidMemePackId('CON'), false)
  assert.equal(isValidMemePackId('COM1'), false)
  assert.equal(isValidMemePackId('nul'), false)
  assert.equal(isValidMemePackId('console-1'), true)

  assert.equal(isSafeRelMemePath('memes/happy/CON.png'), false)
  assert.equal(isSafeRelMemePath('memes/LPT1.gif'), false)
  assert.equal(isSafeRelMemePath('memes/happy/a.png.'), false)
  assert.equal(isSafeRelMemePath('memes /a.png'), false)
  assert.equal(isSafeRelMemePath('memes/happy/ok.png'), true)

  assert.equal(isSafeDrawFileName('CON.png'), false)
  assert.equal(isSafeDrawFileName('com1.jpg'), false)
  assert.equal(isSafeDrawFileName('draw-ok.webp'), true)

  assert.equal(extractPackAndRelFromMemeUrl('/dsh-memes/CON/memes/a.png'), null)
  assert.equal(extractPackAndRelFromMemeUrl('/dsh-memes/pack-ok/memes/a.txt'), null)
  assert.equal(
    extractPackAndRelFromMemeUrl('/dsh-wechat-bridge/meme-file?packId=CON&path=memes%2Fa.png'),
    null,
  )
  assert.deepEqual(
    extractPackAndRelFromMemeUrl('/dsh-memes/pack-ok/memes/happy/a.png'),
    { packId: 'pack-ok', relPath: 'memes/happy/a.png' },
  )
})

test('DN-21：parseMemeRetagResult 使用括号配平扫描，兼容字符串内花括号/转义与前置坏 JSON', () => {
  const { parseMemeRetagResult } = logic
  const withBraces = parseMemeRetagResult(
    '前言 {"tag":"happy","caption":"开心笑脸","keywords":"开心 笑 元气","ocrText":"a}\\"b"} 结尾',
  )
  assert.equal(withBraces.tag, 'happy')
  assert.equal(withBraces.caption, '开心笑脸')
  assert.equal(withBraces.ocrText, 'a}"b')

  const afterBad = parseMemeRetagResult(
    '说明 {bad json} 然后 {"tag":"sad","caption":"委屈哭唧唧","keywords":"委屈 哭 求安慰","ocrText":""}',
  )
  assert.equal(afterBad.tag, 'sad')
  assert.equal(afterBad.caption, '委屈哭唧唧')

  const nested = parseMemeRetagResult('{"tag":"daily","caption":"干饭贴贴","keywords":"干饭 贴贴","ocrText":"","meta":{"x":1}}')
  assert.equal(nested.tag, 'daily')
})

// ---------- DN-07 / DN-14：draw_web 取消详情、dispose、健康暂停、握手/下载兜底 ----------

test('DN-07/DN-14：cancelByPredicate 保留旧可枚举契约并附带 removed 详情；dispose 中止在途且不回调', async () => {
  const tmpOut = fs.mkdtempSync(path.join(tmp, 'draw-mgr-'))
  let releaseActive = null
  let startedResolve = null
  const started = new Promise((r) => { startedResolve = r })
  const completed = []
  const errors = []
  const cleaned = []
  let aborted = false
  const mgr = drawWeb.createDrawWebManager({
    getConfig: () => drawAudit.buildDrawWebConfig({ 允许画图: true }),
    outDir: tmpOut,
    maxQueueSize: 6,
    onComplete: (job) => completed.push(job.id),
    onError: (job) => errors.push(job.id),
    generateImpl: async ({ instruction }) => {
      if (instruction === 'active') {
        startedResolve()
        await new Promise((r) => { releaseActive = r })
      }
      return { ok: true, filePath: path.join(tmpOut, 'mock.png'), width: 1, height: 1, bytes: 1, method: 'canvas', elapsedMs: 1 }
    },
  })
  const active = mgr.enqueue({
    id: 'active-job',
    instruction: 'active',
    onAbort: () => { aborted = true },
  })
  assert.equal(active.ok, true)
  await started
  mgr.enqueue({ id: 'wb-job-1', source: 'meme_workbench', workbenchBatchId: 'b1', workbenchItemId: 'it-1', instruction: 'q1', onCleanup: () => cleaned.push('q1') })
  mgr.enqueue({ id: 'wb-job-2', source: 'meme_workbench', workbenchBatchId: 'b1', workbenchItemId: 'it-2', instruction: 'q2', onCleanup: () => cleaned.push('q2') })
  const cancel = mgr.cancelByPredicate((job) => job && job.source === 'meme_workbench')
  assert.deepEqual(cancel, { ok: true, cancelled: 2 })
  assert.equal(Array.isArray(cancel.removed), true)
  assert.deepEqual(cancel.removed.map((j) => [j.id, j.workbenchItemId]), [['wb-job-1', 'it-1'], ['wb-job-2', 'it-2']])
  assert.deepEqual(cleaned.sort(), ['q1', 'q2'])

  mgr.dispose()
  assert.equal(aborted, true)
  const rejected = mgr.enqueue({ instruction: 'after-dispose' })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'DISPOSED')
  releaseActive()
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(completed.length, 0, 'dispose 后 pump 不得触发 onComplete')
  assert.equal(errors.length, 0, 'dispose 后 pump 不得触发 onError')
})

test('DN-14：CdpClient 握手阶段 onClose 立即 reject；checkHealth 暂停触发 onAuthPause；resume 单飞', async () => {
  class ClosingSocket {
    constructor() {
      this.listeners = new Map()
      queueMicrotask(() => this.emit('close', {}))
    }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, new Set())
      this.listeners.get(ev).add(fn)
    }
    emit(ev, payload) {
      const set = this.listeners.get(ev)
      if (set) for (const fn of set) fn(payload)
    }
    close() {}
  }
  const cdp = new drawWeb.CdpClient('ws://127.0.0.1:9224/devtools/page/1', {
    WebSocketImpl: ClosingSocket,
    connectTimeoutMs: 5000,
  })
  const t0 = Date.now()
  await assert.rejects(() => cdp.connect(), (err) => err && err.code === 'BROWSER_OFFLINE')
  assert.equal(Date.now() - t0 < 2000, true)

  const alerts = []
  let parkCalls = 0
  const mgr = drawWeb.createDrawWebManager({
    getConfig: () => drawAudit.buildDrawWebConfig({ 允许画图: true }),
    outDir: tmp,
    maxQueueSize: 2,
    onAuthPause: (info) => alerts.push(info),
    healthImpl: async () => ({ ok: false, online: true, needAuth: true, code: 'AUTH_OR_CAPTCHA_REQUIRED', reason: '仍在验证页' }),
    getParkBounds: async () => { parkCalls += 1; await new Promise((r) => setTimeout(r, 20)); return { left: 0, top: 0, width: 400, height: 400 } },
    moveWindowImpl: async () => ({ ok: true }),
  })
  await mgr.checkHealth()
  assert.equal(mgr.getStatus().pausedForAuth, true)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].reason, '仍在验证页')
  await mgr.checkHealth()
  assert.equal(alerts.length, 1, '已暂停时重复 checkHealth 不应重复触发 onAuthPause')
  const [r1, r2] = await Promise.all([mgr.resume({ force: true }), mgr.resume({ force: true })])
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)
  assert.equal(parkCalls, 1, 'resume 单飞防重入应只执行一次')
  mgr.dispose()
})

test('DN-14：图片 Canvas 提取异常降级下载并复位 DownloadBehavior；视频取回脚本限制 50MB', async () => {
  const tmpOut = fs.mkdtempSync(path.join(tmp, 'draw-download-'))
  const commands = []
  let downloadPath = ''
  const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=', 'base64')
  class MockWS {
    constructor() {
      this.listeners = new Map()
      queueMicrotask(() => this.emit('open', {}))
    }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, new Set())
      this.listeners.get(ev).add(fn)
    }
    emit(ev, payload) {
      const set = this.listeners.get(ev)
      if (set) for (const fn of set) fn(payload)
    }
    send(raw) {
      const msg = JSON.parse(raw)
      commands.push(msg)
      queueMicrotask(() => {
        let result = {}
        if (msg.method === 'Page.setDownloadBehavior' || msg.method === 'Browser.setDownloadBehavior') {
          if (msg.params && msg.params.behavior === 'allow') downloadPath = msg.params.downloadPath || ''
          result = {}
        } else if (msg.method === 'Runtime.evaluate') {
          const expr = String(msg.params.expression || '')
          if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
            result = { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
          } else if (expr.includes('imgs.map(i => String')) {
            result = { result: { value: [] } }
          } else if (expr.includes('el.focus()')) {
            result = { result: { value: true } }
          } else if (expr.includes('aria-label="发送"')) {
            result = { result: { value: true } }
          } else if (expr.includes('refusedRe')) {
            result = { result: { value: { state: 'image_ready', isGenerating: false, readyIndex: 0, readyWidth: 1024, readyHeight: 1024, lastResponseText: '' } } }
          } else if (expr.includes('toDataURL')) {
            result = { exceptionDetails: { text: 'canvas blocked' } }
          } else if (expr.includes('下载完整尺寸')) {
            if (downloadPath) fs.writeFileSync(path.join(downloadPath, 'full.png'), TINY_PNG)
            result = { result: { value: true } }
          }
        }
        this.emit('message', { data: JSON.stringify({ id: msg.id, result }) })
      })
    }
    close() {}
  }
  const res = await drawWeb.generateGeminiWebImage({
    instruction: '请直接生成一张图片：下载降级测试',
    outDir: tmpOut,
    cdpBaseUrl: 'http://127.0.0.1:9224',
    modelMode: 'keep',
    timeoutMs: 10_000,
    pollIntervalMs: 30,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [{ type: 'page', url: 'https://gemini.google.com/app', webSocketDebuggerUrl: 'ws://127.0.0.1:9224/devtools/page/1' }] }),
    WebSocketImpl: MockWS,
  })
  assert.equal(res.ok, true)
  assert.equal(res.method, 'download')
  assert.ok(fs.existsSync(res.filePath))
  assert.ok(commands.some((c) => c.method === 'Page.setDownloadBehavior' && c.params && c.params.behavior === 'default'))
  assert.ok(commands.some((c) => c.method === 'Browser.setDownloadBehavior' && c.params && c.params.behavior === 'default'))

  const src = fs.readFileSync(path.join(ROOT, 'lib', 'draw_web.js'), 'utf8')
  assert.match(src, /MAX_VIDEO_BYTES = 50 \* 1024 \* 1024/)
  assert.match(src, /evaluatePollWithRetry\(cdp, buildPollVideoGenerationScript/)
  assert.match(src, /evaluatePollWithRetry\(cdp, buildPollGenerationScript/)
  assert.match(src, /detectVideoMagic\(readFileHeadBytes\(downloadedFile/)
  assert.match(src, /const dlDeadline = Math\.min\(deadline, Date\.now\(\) \+ 60_000\)/)
})

// ---------- DN-15 / DN-09：service 与 store ----------

const svcDrawQueue = []
let svcDrawSeq = 0
const svcDrawManager = {
  enqueue(job) {
    svcDrawQueue.push(job)
    svcDrawSeq += 1
    return { ok: true, jobId: job && job.id ? job.id : `svc-draw-${svcDrawSeq}`, position: svcDrawQueue.length }
  },
  getStatus() {
    return { enabled: true, pausedForAuth: false, queueLength: svcDrawQueue.length, activeJob: null }
  },
  cancelByPredicate(pred) {
    const removed = []
    const kept = []
    for (const job of svcDrawQueue) {
      let hit = false
      try { hit = Boolean(pred(job)) } catch { hit = false }
      if (hit) removed.push(job)
      else kept.push(job)
    }
    svcDrawQueue.length = 0
    svcDrawQueue.push(...kept)
    const res = { ok: true, cancelled: removed.length }
    Object.defineProperty(res, 'removed', { value: removed.map((j) => ({ ...j })), enumerable: false })
    return res
  },
  dispose() {},
}

let svcRefreshCalls = 0
const svcRt = {
  ctx: { effect() { return () => {} } },
  记账() {},
  async 刷表情表() { svcRefreshCalls += 1 },
  读配置() { return { 看图: false } },
  宿主看图选项() { return {} },
  记限Map(map, key, val) { if (map instanceof Map) map.set(key, val) },
  读偷图库() { return { items: [], pending: [], blocked: [] } },
  写偷图库() {},
  读客串参考图库() { return [] },
  async 获取文件指纹() { return {} },
  async 检查表情包重复与拉黑() { return { ok: true, duplicate: false } },
  async 偷表情进图库() { return { ok: true, packId: 'x', relPath: 'x', memePath: 'x' } },
  async 删除图库表情() { return { ok: true } },
  async 更新图库表情元数据() { return { ok: true } },
  async 精炼贴纸元数据() { return { tag: 'happy', caption: 'x', keywords: 'x' } },
  解析表情本地路径(pidRaw, rawPath) {
    const raw = String(rawPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
    const pid = String(pidRaw || '').trim()
    const rel = pid && raw.startsWith(pid + '/') ? raw.slice(pid.length + 1) : raw
    const fp = path.join(constants.自管表情库目录, pid, rel)
    return fs.existsSync(fp) ? fp : ''
  },
  async 写回表情元数据(packId, relPath, meta) {
    return { ok: true, item: { packId, relPath, ...(meta || {}) } }
  },
  drawManager: svcDrawManager,
}
const svc = createMemeWorkbenchService(svcRt)

test('DN-15：withPackRetagLock 模块级单飞互斥，供路由与批量重标共享', async () => {
  let release = null
  const first = withPackRetagLock('pack-lock-a', async () => {
    await new Promise((r) => { release = r })
    return { ok: true, value: 'first' }
  })
  const second = await withPackRetagLock('pack-lock-a', async () => ({ ok: true, value: 'second' }))
  assert.equal(second.ok, false)
  assert.match(String(second.error || ''), /已有批量重标任务/)
  const otherPack = await withPackRetagLock('pack-lock-b', async () => ({ ok: true, value: 'other' }))
  assert.equal(otherPack.ok, true)
  release()
  assert.deepEqual(await first, { ok: true, value: 'first' })
  const after = await withPackRetagLock('pack-lock-a', async () => ({ ok: true, value: 'after' }))
  assert.deepEqual(after, { ok: true, value: 'after' })
  const bad = await withPackRetagLock('../evil', async () => ({ ok: true }))
  assert.equal(bad.ok, false)
})

test('DN-07/DN-15：取消批量造图根据 removed 详情修正子项状态，避免 running 假死', async () => {
  svcDrawQueue.length = 0
  const started = await svc.启动人设批量造表情({
    targetPackId: 'pack-batch-cancel',
    emotions: [
      { label: '开心比耶', prompt: '开心比耶大笑' },
      { label: '气鼓鼓', prompt: '叉腰生气' },
    ],
  })
  assert.equal(started.ok, true, JSON.stringify(started))
  await waitFor(() => svcDrawQueue.length > 0)
  const before = svc.取工作台画图总览({ batchId: started.batchId }).batch
  assert.equal(before.status, 'running')
  assert.ok(before.items.some((it) => it.status === 'running'))
  const cancel = svc.取消批量造图(started.batchId)
  assert.equal(cancel.ok, true)
  const after = svc.取工作台画图总览({ batchId: started.batchId }).batch
  assert.equal(after.cancelled, true)
  assert.equal(after.status, 'cancelled')
  assert.equal(after.items.some((it) => it.status === 'running' || it.status === 'tagging'), false)
  assert.equal(after.items.every((it) => it.status === 'cancelled'), true)
  assert.equal(svcDrawQueue.length, 0)
})

test('DN-15：确认重绘入库 committing 互斥 + committed 幂等 + 暂存清理，copyFile 失败回写 failed', async () => {
  const packId = 'pack-redraw-w2a'
  const { packRoot } = svc.确保自管图库目录(packId, '重绘W2A')
  const srcFile = path.join(packRoot, 'memes', 'happy', 'a.png')
  writeFile(srcFile, 'ORIGINAL')
  svcDrawQueue.length = 0
  const started = await svc.发起单张重绘({ packId, relPath: 'memes/happy/a.png', prompt: '重绘测试', autoCommit: false })
  assert.equal(started.ok, true, JSON.stringify(started))
  const enq = svcDrawQueue[svcDrawQueue.length - 1]
  const produced = path.join(tmp, 'produced-redraw.png')
  writeFile(produced, 'NEW-REDRAW-BYTES')
  await svc.处理工作台画图完成(enq, { filePath: produced })
  const readyJob = svc.取工作台画图总览({ jobId: started.jobId }).job
  assert.equal(readyJob.status, 'ready')
  const stagedPath = path.join(constants.重绘暂存目录, readyJob.stagedFileName)
  assert.equal(fs.existsSync(stagedPath), true)

  const oldSteal = svcRt.偷表情进图库
  let stealCalls = 0
  let releaseSteal = null
  svcRt.偷表情进图库 = async () => {
    stealCalls += 1
    await new Promise((r) => { releaseSteal = r })
    return { ok: true, packId, relPath: `memes/happy/out-${stealCalls}.png`, memePath: `${packId}/memes/happy/out-${stealCalls}.png`, 说: 'ok' }
  }
  try {
    const p1 = svc.确认重绘入库({ jobId: started.jobId, mode: 'new', tag: 'happy', caption: '新标题', keywords: '新 标题' })
    const p2 = await svc.确认重绘入库({ jobId: started.jobId, mode: 'new', tag: 'happy', caption: '新标题', keywords: '新 标题' })
    assert.equal(p2.ok, false)
    assert.match(String(p2.error || ''), /正在入库中/)
    assert.equal(stealCalls, 1)
    releaseSteal()
    const r1 = await p1
    assert.equal(r1.ok, true, JSON.stringify(r1))
    assert.equal(stealCalls, 1)
    const r3 = await svc.确认重绘入库({ jobId: started.jobId, mode: 'new', tag: 'happy', caption: '新标题', keywords: '新 标题' })
    assert.equal(r3.ok, true)
    assert.equal(r3.idempotent, true)
    assert.equal(stealCalls, 1, 'committed 后再次入库不应重复写入')
    assert.equal(fs.existsSync(stagedPath), false, '入库后应清理暂存文件')
  } finally {
    svcRt.偷表情进图库 = oldSteal
  }

  // copyFileSync 失败回写 failed
  const src2 = path.join(packRoot, 'memes', 'happy', 'b.png')
  writeFile(src2, 'ORIGINAL-2')
  const started2 = await svc.发起单张重绘({ packId, relPath: 'memes/happy/b.png', prompt: '重绘失败测试', autoCommit: false })
  assert.equal(started2.ok, true)
  const enq2 = svcDrawQueue[svcDrawQueue.length - 1]
  await svc.处理工作台画图完成(enq2, { filePath: path.join(tmp, 'missing-source.png') })
  const failedJob = svc.取工作台画图总览({ jobId: started2.jobId }).job
  assert.equal(failedJob.status, 'failed')
  assert.match(String(failedJob.error || ''), /保存重绘成图失败/)
})

test('DN-15/DN-09：读取工作台静态图与 meme_store 真实路径归一并校验普通文件与 20MB 上限', () => {
  const packId = 'pack-static-w2a'
  const packRoot = path.join(constants.自管表情库目录, packId)
  const okFile = path.join(packRoot, 'memes', 'happy', 'ok.png')
  const bigFile = path.join(packRoot, 'memes', 'happy', 'big.png')
  writeFile(okFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]))
  writeFile(bigFile, Buffer.alloc(20 * 1024 * 1024 + 1, 1))

  const got = svc.读取工作台静态图('meme', { packId, relPath: 'memes/happy/ok.png' })
  assert.ok(got && got.fp)
  assert.equal(got.mime, 'image/png')
  assert.equal(svc.读取工作台静态图('meme', { packId, relPath: 'memes/happy/big.png' }), null)
  assert.equal(svc.读取工作台静态图('meme', { packId: 'CON', relPath: 'memes/happy/ok.png' }), null)
  assert.equal(svc.读取工作台静态图('outbound', { fileName: 'CON.png' }), null)

  fs.mkdirSync(constants.重绘暂存目录, { recursive: true })
  writeFile(path.join(constants.重绘暂存目录, 'stage-ok.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const staged = svc.读取工作台静态图('staging', { fileName: 'stage-ok.png' })
  assert.ok(staged && staged.fp)
  assert.equal(svc.读取工作台静态图('staging', { fileName: '../escape.png' }), null)

  // meme_store 真实路径校验：合法文件放行，超 20MB / 穿越拒绝。
  const hostRt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  hostRt.读人物卡 = () => null
  hostRt.清人物卡 = () => {}
  hostRt.取聊天记忆桶 = () => ''
  hostRt.安全写JSON = () => true
  createMemeStore(hostRt)
  assert.equal(hostRt.解析表情本地路径(packId, `${packId}/memes/happy/ok.png`), okFile)
  assert.equal(hostRt.解析表情本地路径(packId, `${packId}/memes/happy/big.png`), '')
  assert.equal(hostRt.解析表情本地路径(packId, '../escape.png'), '')
})

test('DN-15：旧图库一键迁移模块级单飞锁生效', async () => {
  const legacyPack = path.join(tmp, 'meme-packs', 'pack-mig-w2a')
  writeFile(path.join(legacyPack, 'manifest.json'), JSON.stringify({ id: 'pack-mig-w2a', name: '迁移W2A' }))
  writeFile(path.join(legacyPack, 'memes', 'happy', 'a.png'), 'mig-a')
  const db = new DatabaseSync(path.join(legacyPack, 'index.db'))
  try {
    db.exec("CREATE TABLE memes (path TEXT PRIMARY KEY, tag TEXT, file_name TEXT, caption TEXT, keywords TEXT, mtime REAL, captioned_at REAL)")
    db.prepare('INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('memes/happy/a.png', 'happy', 'a.png', '迁移图', '迁移', 1, 1)
  } finally {
    db.close()
  }
  const [r1, r2] = await Promise.all([svc.执行旧图库一键迁移(), svc.执行旧图库一键迁移()])
  const busy = [r1, r2].filter((r) => r && r.busy)
  const ok = [r1, r2].filter((r) => r && r.ok)
  assert.equal(busy.length, 1)
  assert.equal(ok.length, 1)
  assert.match(String(busy[0].error || ''), /迁移正在进行中/)
})

// ---------- DN-18：draw_service 试运行不扣配额/入队日期键；wx_draw 立绘路径与门控复核 ----------

test('DN-18：draw_service 试运行绝不扣真实视频配额；扣账使用入队 quotaDateKey', async () => {
  const calls = { quotaWrites: [], queue: [] }
  let currentConfig = { 总开关: true, 试运行: true, 主人显示名: '', 画图CDP地址: 'http://127.0.0.1:9224' }
  let idSeq = 0
  const dsRt = {
    ctx: { effect() { return () => {} } },
    记账() {},
    压队列(msg) { calls.queue.push(msg) },
    发宿主桌面通知() {},
    找解释器: async () => '',
    新id() { idSeq += 1; return `id-${idSeq}` },
    聊天码: new Map(),
    自带python() { return '' },
    记限Map() {},
    读配置() { return currentConfig },
    处理工作台画图完成: async () => {},
    处理工作台画图失败: async () => {},
    处理工作台画图暂停: async () => {},
    写视频配额(state) { calls.quotaWrites.push(state) },
  }
  createDrawService(dsRt)
  const deps = globalThis.__w2aDrawDeps
  assert.equal(typeof deps.onComplete, 'function')
  const job = {
    id: 'video-job',
    chat: '测试群',
    isGroup: true,
    requester: '群友',
    isMaster: false,
    mediaType: 'video',
    quotaDateKey: '2020-01-01',
    sanitizedPrompt: '测试视频',
    traceId: 'tr_draw_video_1',
    msgId: 'msg_draw_video_1',
    receivedAtMs: 1700000000456,
  }
  const res = { filePath: path.join(tmp, 'v.mp4'), mediaType: 'video', width: 720, height: 1280, bytes: 2048, method: 'video_fetch', elapsedMs: 10, durationSec: 3 }
  await deps.onComplete(job, res)
  assert.equal(calls.quotaWrites.length, 0, '试运行不得写视频配额')
  assert.equal(calls.queue.length, 0, '试运行不得压队列发微信')
  assert.equal(fs.existsSync(constants.视频配额文件), false, '试运行不得写出视频配额文件')

  currentConfig = { ...currentConfig, 试运行: false }
  await deps.onComplete(job, res)
  assert.equal(fs.existsSync(constants.视频配额文件), true)
  const quota = JSON.parse(fs.readFileSync(constants.视频配额文件, 'utf8'))
  assert.equal(quota.date, '2020-01-01')
  assert.equal(quota.used, 1)
  const lastOut = calls.queue[calls.queue.length - 1]
  assert.ok(lastOut, '非试运行画图完成应压入出站队列')
  assert.equal(lastOut.traceId, 'tr_draw_video_1')
  assert.equal(lastOut.msgId, 'msg_draw_video_1')
  assert.equal(lastOut.receivedAtMs, 1700000000456)
})

test('DN-18：wx_draw 校验立绘 realpath/isFile/扩展名，未通过校验前不写画图待哄表，入队前复核自主门控', async () => {
  const { 会话键 } = constants
  const key = 会话键('s1')
  let toolSpec = null
  const pendingBegMap = new Map()
  const wxQueue = []
  let wxQueueLength = 0
  let wxPaused = false
  const wxManager = {
    enqueue(job) {
      wxQueue.push(job)
      return { ok: true, jobId: `wx-${wxQueue.length}`, position: wxQueue.length }
    },
    getStatus() {
      return { pausedForAuth: wxPaused, queueLength: wxQueueLength, activeJob: null, inFlightGuestVideoCount: 0 }
    },
    cancelByPredicate() { return { ok: true, cancelled: 0 } },
    dispose() {},
  }
  const invalidPortrait = path.join(tmp, 'portrait.txt')
  const validPortrait = path.join(tmp, 'portrait.png')
  writeFile(invalidPortrait, 'not image ext')
  writeFile(validPortrait, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const persona = { id: 'p1', name: '小鲸鱼', drawRefImagePath: invalidPortrait }
  let wxConfig = {
    允许画图: true,
    总开关: true,
    试运行: false,
    人设列表: [persona],
    群友每日视频上限: 5,
  }
  const speaker = { id: 'u1', name: '群友', text: '求求你给我画一只猫嘛', memoryBucket: '' }
  const wxRt = {
    ctx: {},
    活跃Trace表: new Map(),
    本轮已入队画图: new Set(),
    工具已发: new Set(),
    读配置: () => wxConfig,
    取会话人设信息: () => ({ persona }),
    轮来源: new Map([[key, 'wechat']]),
    外人轮: new Set(),
    解析当前或唯一绑定聊: () => '测试聊',
    猜群聊: () => false,
    聊天码: new Map([['测试聊', 'chat-1']]),
    记账() {},
    记限Map(map, k, v) { if (map instanceof Map) map.set(k, v) },
    读人物卡: () => ({}),
    读客串参考图库: () => [],
    取参考图引用: () => null,
    画图待哄表: pendingBegMap,
    画图最近历史表: new Map(),
    画图最近成功表: new Map(),
    画图自主冷却表: new Map(),
    回批表: new Map(),
    取画图配置: () => ({ guestDailyVideoLimit: 5 }),
    读视频配额: () => ({ date: '2026-12-15', used: 0, records: [] }),
    安全参考图路径: (p) => p,
    当前说话人: new Map([[key, speaker]]),
    drawManager: wxManager,
  }
  registerWxDraw({
    rt: wxRt,
    ctx: {},
    参数表: {},
    输出: {},
    注册托管工具(spec) { toolSpec = spec },
    解析聊天外号: () => ({ ok: true, chat: '测试聊' }),
  })
  assert.ok(toolSpec && typeof toolSpec.execute === 'function')
  const exec = (args) => toolSpec.execute(args, { forceOutsider: true, agent: { session: { id: 's1' } } })
  const validPrompt = '画一只戴着墨镜的橘猫在窗台上晒太阳'

  // 非法扩展名的立绘不得当作可用 self 立绘
  const badPortraitRes = await exec({ prompt: validPrompt, ref_images: ['self'] })
  assert.equal(badPortraitRes.ok, false)
  assert.match(String(badPortraitRes.说 || ''), /自画像|立绘/)
  assert.equal(wxQueue.length, 0)

  persona.drawRefImagePath = validPortrait
  const okRes = await exec({ prompt: validPrompt, ref_images: ['self'] })
  assert.equal(okRes.ok, true, JSON.stringify(okRes))
  assert.equal(wxQueue.length, 1)
  assert.deepEqual(wxQueue[0].refImagePaths, [fs.realpathSync(validPortrait)])
  assert.ok(wxQueue[0].quotaDateKey)

  // 甜言蜜语本应 clearPendingBeg，但提示词校验失败时不得提前清掉待哄状态
  const gateKey = 'chat-1|u1'
  pendingBegMap.set(gateKey, Date.now() - 10_000)
  const invalidPromptRes = await exec({ prompt: '' })
  assert.equal(invalidPromptRes.ok, false)
  assert.equal(pendingBegMap.has(gateKey), true, '提示词未通过校验前不得写画图待哄表')
  const okClearRes = await exec({ prompt: validPrompt })
  assert.equal(okClearRes.ok, true, JSON.stringify(okClearRes))
  assert.equal(pendingBegMap.has(gateKey), false)

  // 参考图准备期间队列变忙，自主画图门控必须在 enqueue 前复核并拦截
  const beforeEnq = wxQueue.length
  globalThis.__w2aVision.onPrepare = async () => { wxQueueLength = 1 }
  try {
    const autoBlocked = await exec({ prompt: validPrompt, ref_images: ['self'], autonomous: true })
    assert.equal(autoBlocked.ok, false)
    assert.match(String(autoBlocked.说 || ''), /队列|忙|稍后/)
    assert.equal(wxQueue.length, beforeEnq, '复核拦截后不得 enqueue')
  } finally {
    globalThis.__w2aVision.onPrepare = null
    wxQueueLength = 0
  }

  // 2026-12-19：wx_draw 入队带 trace，并记 本轮已入队画图（绝不进 工具已发）
  wxRt.活跃Trace表.set(key, { traceId: 'tr_wxdraw_1', msgId: 'msg_wxdraw_1', receivedAtMs: 1700000000789 })
  const enqBefore = wxQueue.length
  const traceRes = await exec({ prompt: validPrompt })
  assert.equal(traceRes.ok, true, JSON.stringify(traceRes))
  assert.equal(wxQueue.length, enqBefore + 1)
  const traceJob = wxQueue[wxQueue.length - 1]
  assert.equal(traceJob.traceId, 'tr_wxdraw_1')
  assert.equal(traceJob.msgId, 'msg_wxdraw_1')
  assert.equal(traceJob.receivedAtMs, 1700000000789)
  assert.equal(wxRt.本轮已入队画图.has(key), true)
  assert.equal(wxRt.工具已发.has(key), false)
})
