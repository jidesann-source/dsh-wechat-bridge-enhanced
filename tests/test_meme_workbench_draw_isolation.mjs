// Batch 2：工作台画图任务零微信干扰分流守卫单测
//   node --test tests/test_meme_workbench_draw_isolation.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-draw-isolation-'))
process.env.DSH_HOME = tmp

const fakeManagerSource = `
export function createDrawWebManager(deps) {
  globalThis.__drawIsolationDeps = deps
  return {
    enqueue(job) { return { ok: true, jobId: 'fake-' + String((job && job.id) || '1'), position: 1 } },
    getStatus() {
      return { enabled: true, pausedForAuth: false, queueLength: 0, pendingWorkbenchCount: 0, activeJobSource: '' }
    },
    cancelByPredicate() { return { ok: true, cancelled: 0 } },
    dispose() {},
  }
}
`
const fakeManagerUrl = `data:text/javascript;base64,${Buffer.from(fakeManagerSource, 'utf8').toString('base64')}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../draw_web.js'
      && String(context.parentURL || '').replace(/\\/g, '/').includes('/lib/host/draw_service.js')
    ) {
      return { url: fakeManagerUrl, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const drawServiceMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'draw_service.js')).href)
const { createDrawService } = drawServiceMod

after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
})

const calls = {
  queue: [],
  desktop: [],
  quotaWrites: 0,
  complete: [],
  fail: [],
  pause: [],
}
let idSeq = 0
const rt = {
  ctx: { effect() { return () => {} } },
  记账() {},
  压队列(msg) { calls.queue.push(msg) },
  发宿主桌面通知(title, body) { calls.desktop.push({ title, body }) },
  找解释器: async () => '',
  新id() { idSeq += 1; return `fake-id-${idSeq}` },
  聊天码: new Map(),
  自带python() { return '' },
  记限Map() {},
  读配置() {
    return {
      总开关: true,
      试运行: false,
      主人显示名: '',
      画图CDP地址: 'http://127.0.0.1:9224',
    }
  },
  处理工作台画图完成: async (job, res) => { calls.complete.push({ job, res }) },
  处理工作台画图失败: async (job, err) => { calls.fail.push({ job, err }) },
  处理工作台画图暂停: async (info) => { calls.pause.push(info) },
  写视频配额() { calls.quotaWrites += 1 },
}
const rtOut = createDrawService(rt)
const deps = globalThis.__drawIsolationDeps

test('createDrawService 挂载 fake drawManager 并捕获回调', () => {
  assert.ok(rtOut.drawManager)
  assert.equal(typeof deps.onComplete, 'function')
  assert.equal(typeof deps.onError, 'function')
  assert.equal(typeof deps.onAuthPause, 'function')
})

test('工作台任务完成：绝不压队列/扣视频配额/写回执，仅触发工作台完成回调', async () => {
  const res = {
    filePath: path.join(tmp, 'fake.png'),
    mediaType: 'video',
    width: 512,
    height: 512,
    bytes: 1234,
    method: 'fake',
    elapsedMs: 12,
    durationSec: 5,
  }
  const jobBySource = {
    id: 'wb-complete-1',
    source: 'meme_workbench',
    skipWechatSend: true,
    chat: '测试群',
    isGroup: true,
    requester: '群友',
    mediaType: 'video',
    successGateKey: 'gate-1',
    historyKey: 'hist-1',
    historyFingerprint: 'fp-1',
  }
  await deps.onComplete(jobBySource, res)
  const jobBySkipFlag = {
    id: 'wb-complete-2',
    skipWechatSend: true,
    chat: '测试群',
    isGroup: true,
    requester: '群友',
    mediaType: 'video',
  }
  await deps.onComplete(jobBySkipFlag, res)

  assert.equal(calls.complete.length, 2)
  assert.equal(calls.complete[0].job.id, 'wb-complete-1')
  assert.equal(calls.complete[0].res, res)
  assert.equal(calls.complete[1].job.id, 'wb-complete-2')
  assert.equal(calls.queue.length, 0, '工作台任务绝不能进压队列发微信')
  assert.equal(calls.quotaWrites, 0, '工作台任务绝不能扣视频配额')
  assert.equal(fs.existsSync(path.join(tmp, 'wechat-video-quota.json')), false, '不应写出视频配额文件')
  assert.equal(rtOut.画图待回执表.size, 0, '不应写画图待回执表')
  assert.equal(rtOut.画图最近成功表.size, 0, '不应写画图最近成功表')
  assert.equal(rtOut.画图最近历史表.size, 0, '不应写画图最近历史表')
})

test('工作台任务失败：绝不发群聊兜底文本，仅触发工作台失败回调', async () => {
  const job = {
    id: 'wb-fail-1',
    skipWechatSend: true,
    chat: '测试群',
    isGroup: true,
    requester: '群友',
  }
  const err = Object.assign(new Error('fake draw failure'), { code: 'DRAW_ERROR' })
  await deps.onError(job, err)

  assert.equal(calls.fail.length, 1)
  assert.equal(calls.fail[0].job.id, 'wb-fail-1')
  assert.equal(calls.fail[0].err, err)
  assert.equal(calls.queue.length, 0, '失败兜底文本绝不能发群')
  assert.equal(calls.quotaWrites, 0)
  assert.equal(rtOut.画图待回执表.size, 0)
})

test('验证暂停：通知工作台同时保留原有桌面告警', async () => {
  await deps.onAuthPause({ reason: '检测到人机验证' })
  assert.equal(calls.pause.length, 1)
  assert.equal(calls.pause[0].reason, '检测到人机验证')
  assert.equal(calls.desktop.length, 1)
  assert.match(calls.desktop[0].title, /画图需要人工确认/)
  assert.equal(calls.queue.length, 0)
})
