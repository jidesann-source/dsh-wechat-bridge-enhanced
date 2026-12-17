// W2-B 深度审计修复单测：wx_read_article 网络/限额/SSRF、vision 临时目录与多图批识单飞、
// agy_acp 脱管权限/超时 cancel/会话淘汰/rotate 串行。
// 全部走 mock fetch 与 mock ACP 子进程，不连外网、不发微信、不重启桌面端。

import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const 临时家 = mkdtempSync(join(tmpdir(), 'dsh-w2b-home-'))
process.env.DSH_HOME = 临时家
const 运行版Python = join(homedir(), '.dsh', 'wechat-bridge-runtime', 'python', 'python.exe')
const 有Python = existsSync(运行版Python)
if (有Python) process.env.DSH_WECHAT_PYTHON = 运行版Python

const {
  预热图片们, 描述图片明细们, flushVisionCacheSync, _resetVisionCacheForTest,
} = await import('../lib/vision.js')
const {
  registerWxReadArticle, 读限流Buffer, 是私网保留IP,
} = await import('../lib/host/tools/wx_read_article.js')
const { createAgyAcpPool } = await import('../lib/agy_acp.js')

const 原fetch = globalThis.fetch

after(() => {
  try { _resetVisionCacheForTest() } catch {}
  try { globalThis.fetch = 原fetch } catch {}
  try { rmSync(临时家, { recursive: true, force: true }) } catch {}
})

// ---------------- 通用 helpers ----------------

function textResponse(text, { status = 200, headers = {} } = {}) {
  const body = typeof text === 'string' ? text : Buffer.from(text)
  return new Response(body, { status, headers })
}

function jsonResponse(obj, { status = 200 } = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function redirectResponse(location, status = 302) {
  let cancelled = 0
  const headers = new Headers()
  if (location) headers.set('location', location)
  const resp = {
    status,
    ok: false,
    headers,
    body: {
      cancel() {
        cancelled += 1
        return Promise.resolve()
      },
    },
  }
  return { resp, get cancelled() { return cancelled } }
}

function chunkedResponse(chunks, { status = 200, headers = {} } = {}) {
  const encoder = new TextEncoder()
  let index = 0
  let cancelled = 0
  const stream = new ReadableStream({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close()
        return
      }
      const item = chunks[index++]
      controller.enqueue(
        typeof item === 'string' ? encoder.encode(item) : new Uint8Array(item),
      )
    },
    cancel() {
      cancelled += 1
    },
  })
  const resp = new Response(stream, { status, headers })
  return { resp, get cancelled() { return cancelled } }
}

function slowHangingResponse() {
  let cancelled = 0
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('<html><body>partial'))
    },
    cancel() {
      cancelled += 1
    },
    pull() {
      return new Promise(() => {})
    },
  })
  const resp = new Response(stream, { status: 200 })
  return { resp, get cancelled() { return cancelled } }
}

function setupWxTool({ 看图 = false, 宿主看图选项 = {}, 记账 = null } = {}) {
  let tool = null
  const logs = []
  const 配置 = { 看图, 反重力看图: false, 视觉走宿主账号: true }
  const env = {
    rt: {
      ctx: {},
      宿主看图选项: () => 宿主看图选项,
      记账: (m) => {
        logs.push(String(m))
        if (typeof 记账 === 'function') 记账(m)
      },
      读配置: () => 配置,
    },
    参数表: {},
    输出: {},
    注册托管工具: (def) => { tool = def },
    解析聊天外号: () => ({}),
  }
  registerWxReadArticle(env)
  assert.ok(tool, 'wx_read_article 应成功注册')
  return { tool, logs }
}

const MP_HTML = '<html><head><meta property="og:title" content="测试公众号标题"></head><body><a id="js_name">测试号</a><div id="js_content"><p>公众号正文第一段</p><img data-src="https://mmbiz.qpic.cn/abc/0.jpg"></div></body></html>'
const MP_HTML_WITH_IMAGE = '<html><head><meta property="og:title" content="配图文章"></head><body><div id="js_content"><p>正文带图</p><img data-src="https://mmbiz.qpic.cn/abc/pic.jpg"></div></body></html>'

function makeMinimalJpeg(width, height, tag = 0) {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00])
  const sof = Buffer.alloc(19)
  sof[0] = 0xff
  sof[1] = 0xc0
  sof.writeUInt16BE(17, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  sof[9] = 3
  const tail = Buffer.from([0xff, 0xd9, ...new Array(8).fill(0).map((_, i) => (tag + i) & 0xff)])
  return Buffer.concat([head, sof, tail])
}

function makePngs(dir, count = 2) {
  const script = `
import os, sys
from PIL import Image, ImageDraw
out = sys.argv[1]
for i in range(int(sys.argv[2])):
    im = Image.new('RGBA', (160, 120), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rectangle((10 + i * 20, 10, 80 + i * 20, 100), fill=(20 + i * 60, 80, 160, 255))
    im.save(os.path.join(out, f'fixture-{i}.png'), 'PNG')
`
  execFileSync(运行版Python, ['-c', script, dir, String(count)], {
    encoding: 'utf8', windowsHide: true,
  })
  return Array.from({ length: count }, (_, i) => join(dir, `fixture-${i}.png`))
}

const listBatchDirs = () => new Set(
  readdirSync(tmpdir()).filter((n) => n.startsWith('dsh-vision-batch-')),
)

// ---------------- wx_read_article ----------------

test('wx_read_article：mock fetch 覆盖公众号/B站短链+图文/贴吧/GitHub/豆瓣五大站点', async (t) => {
  const cancelledRedirects = []
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    if (u.startsWith('https://mp.weixin.qq.com/')) return textResponse(MP_HTML)
    if (u.startsWith('https://api.bilibili.com/x/frontend/finger/spi')) {
      return jsonResponse({ code: 0, data: { b_3: 'b3-value', b_4: 'b4-value' } })
    }
    if (u === 'https://b23.tv/abc123') {
      const r = redirectResponse('https://www.bilibili.com/opus/123456789')
      cancelledRedirects.push(r)
      return r.resp
    }
    if (u.startsWith('https://www.bilibili.com/opus/987654321')) {
      return textResponse('<html><body><p>no extractable meta here</p></body></html>')
    }
    if (u.startsWith('https://www.bilibili.com/opus/123456789')) {
      return textResponse('<html><head><meta property="og:title" content="B站图文标题"><meta property="og:description" content="B站图文说明"></head></html>')
    }
    if (u.startsWith('https://api.bilibili.com/x/polymer/web-dynamic/v1/detail')) {
      return jsonResponse({
        code: 0,
        data: {
          item: {
            id_str: '987654321',
            modules: {
              module_author: { name: '测试UP', pub_time: '2026-01-01' },
              module_dynamic: {
                desc: { text: 'B站兜底接口正文内容' },
                major: { opus: { title: '兜底动态标题', summary: { text: '摘要' } } },
              },
            },
          },
        },
      })
    }
    if (u.startsWith('https://tieba.baidu.com/mg/p/getPbData')) {
      return jsonResponse({
        errno: 0,
        data: {
          forum: { name: '测试吧' },
          thread: { id: 8000000000, title: '贴吧标题', reply_num: 1 },
          post_list: [{
            floor: 1,
            title: '贴吧标题',
            author: { name_show: '楼主' },
            content: [{ type: 0, text: '贴吧一楼正文内容' }],
          }],
        },
      })
    }
    if (u === 'https://api.github.com/repos/nodejs/node') {
      return jsonResponse({
        full_name: 'nodejs/node',
        description: 'Node.js repo',
        stargazers_count: 100,
        owner: { login: 'nodejs' },
      })
    }
    if (u === 'https://api.github.com/repos/nodejs/node/readme') {
      return jsonResponse({
        encoding: 'base64',
        content: Buffer.from('# Node 测试 README').toString('base64'),
      })
    }
    if (u.startsWith('https://movie.douban.com/subject/1292052')) {
      return textResponse('<html><body><h1>肖申克的救赎</h1><strong class="rating_num">9.7</strong><div class="topic-richtext"><p>豆瓣正文内容测试段落超过十个字</p></div></body></html>')
    }
    throw new Error(`unexpected fetch ${u} ${opts.method || 'GET'}`)
  }
  t.after(() => { globalThis.fetch = 原fetch })
  const { tool } = setupWxTool()

  const mp = await tool.execute({ url: 'https://mp.weixin.qq.com/s/abc123', read_images: false })
  assert.equal(mp.ok, true, mp.text)
  assert.match(mp.text, /测试公众号标题/)
  assert.match(mp.text, /公众号正文第一段/)

  const biliShort = await tool.execute({ url: 'https://b23.tv/abc123', read_images: false })
  assert.equal(biliShort.ok, true, biliShort.text)
  assert.match(biliShort.text, /B站图文标题/)
  assert.match(biliShort.text, /B站图文说明/)
  assert.ok(cancelledRedirects.length >= 1 && cancelledRedirects[0].cancelled >= 1, '3xx 重定向响应体应被 cancel')

  const biliApi = await tool.execute({ url: 'https://www.bilibili.com/opus/987654321', read_images: false })
  assert.equal(biliApi.ok, true, biliApi.text)
  assert.match(biliApi.text, /B站兜底接口正文内容/)
  assert.match(biliApi.text, /测试UP/)

  const tieba = await tool.execute({ url: 'https://tieba.baidu.com/p/8000000000', read_images: false })
  assert.equal(tieba.ok, true, tieba.text)
  assert.match(tieba.text, /贴吧标题/)
  assert.match(tieba.text, /贴吧一楼正文内容/)

  const gh = await tool.execute({ url: 'https://github.com/nodejs/node' })
  assert.equal(gh.ok, true, gh.text)
  assert.match(gh.text, /nodejs\/node/)
  assert.match(gh.text, /Node 测试 README/)

  const douban = await tool.execute({ url: 'https://movie.douban.com/subject/1292052/' })
  assert.equal(douban.ok, true, douban.text)
  assert.match(douban.text, /肖申克的救赎/)
  assert.match(douban.text, /豆瓣正文内容测试段落/)
})

test('wx_read_article：B 站短链跳转 http 明文被拒绝，GitHub 重定向校验端口与凭据', async (t) => {
  let ghCancel = null
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.startsWith('https://api.bilibili.com/x/frontend/finger/spi')) {
      return jsonResponse({ code: 0, data: { b_3: 'x' } })
    }
    if (u === 'https://b23.tv/plainhttp') {
      return redirectResponse('http://www.bilibili.com/opus/123456789').resp
    }
    if (u === 'https://api.github.com/repos/nodejs/node') {
      const r = redirectResponse('https://user:pass@api.github.com/repos/nodejs/node')
      ghCancel = r
      return r.resp
    }
    throw new Error(`unexpected fetch ${u}`)
  }
  t.after(() => { globalThis.fetch = 原fetch })
  const { tool } = setupWxTool()

  const badBili = await tool.execute({ url: 'https://b23.tv/plainhttp', read_images: false })
  assert.equal(badBili.ok, false)
  assert.match(badBili.text, /非 B 站|重定向/)

  const badGh = await tool.execute({ url: 'https://github.com/nodejs/node' })
  assert.equal(badGh.ok, false)
  assert.match(badGh.text, /GitHub 返回 HTTP 302|读取 GitHub 失败/)
  assert.ok(ghCancel && ghCancel.cancelled >= 1, 'GitHub 非法重定向响应体也应 cancel')
})

test('wx_read_article：慢流可被 parentSignal 中止且不挂死，响应体 cancel', async (t) => {
  let slow = null
  globalThis.fetch = async () => {
    slow = slowHangingResponse()
    return slow.resp
  }
  t.after(() => { globalThis.fetch = 原fetch })
  const { tool } = setupWxTool()
  const ac = new AbortController()
  const started = Date.now()
  const p = tool.execute({ url: 'https://mp.weixin.qq.com/s/slow', read_images: false }, { signal: ac.signal })
  setTimeout(() => ac.abort(), 30)
  const result = await Promise.race([
    p,
    new Promise((_, reject) => setTimeout(() => reject(new Error('slow stream hung')), 1500)),
  ])
  assert.equal(result.ok, false)
  assert.match(result.text, /取消|超时|失败/)
  assert.ok(Date.now() - started < 1200, '慢流应快速结束')
  assert.ok(slow && slow.cancelled >= 1, '中止时应 cancel 响应流')
})

test('wx_read_article：超大 HTML 与超大 JSON API 走流式限流并中止', async (t) => {
  let htmlChunks = null
  let tiebaChunks = null
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.startsWith('https://mp.weixin.qq.com/')) {
      htmlChunks = chunkedResponse(Array.from({ length: 6 }, () => 'a'.repeat(1024 * 1024)))
      return htmlChunks.resp
    }
    if (u.startsWith('https://tieba.baidu.com/mg/p/getPbData')) {
      tiebaChunks = chunkedResponse(Array.from({ length: 8 }, () => 'b'.repeat(1024 * 1024)))
      return tiebaChunks.resp
    }
    throw new Error(`unexpected fetch ${u}`)
  }
  t.after(() => { globalThis.fetch = 原fetch })
  const { tool } = setupWxTool()

  const mp = await tool.execute({ url: 'https://mp.weixin.qq.com/s/huge', read_images: false })
  assert.equal(mp.ok, false)
  assert.match(mp.text, /超过上限|抓取超时|失败/)
  assert.ok(htmlChunks && htmlChunks.cancelled >= 1)

  const tieba = await tool.execute({ url: 'https://tieba.baidu.com/p/8000000000', read_images: false })
  assert.equal(tieba.ok, false)
  assert.match(tieba.text, /读取贴吧失败/)
  assert.ok(tiebaChunks && tiebaChunks.cancelled >= 1)
})

test('wx_read_article：配图下载 8MB 流式限流，超限不写盘不调用视觉模型', async (t) => {
  let imgStream = null
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.startsWith('https://mp.weixin.qq.com/')) return textResponse(MP_HTML_WITH_IMAGE)
    if (u.startsWith('https://mmbiz.qpic.cn/')) {
      imgStream = chunkedResponse(Array.from({ length: 12 }, () => Buffer.alloc(1024 * 1024, 1)))
      return imgStream.resp
    }
    throw new Error(`unexpected fetch ${u}`)
  }
  t.after(() => { globalThis.fetch = 原fetch })
  let visionCalls = 0
  const { tool } = setupWxTool({
    看图: true,
    宿主看图选项: {
      hostVision: async () => {
        visionCalls += 1
        return { ok: true, 描述: '不应被调用' }
      },
    },
  })
  const res = await tool.execute({ url: 'https://mp.weixin.qq.com/s/pic', max_images: 4 })
  assert.equal(res.ok, true, res.text)
  assert.match(res.text, /配图下载或识图未返回描述/)
  assert.equal(visionCalls, 0)
  assert.ok(imgStream && imgStream.cancelled >= 1, '超限配图流应被 cancel')
})

test('wx_read_article：DNS 私网拦截（env+helper hook）与读限流Buffer 无 reader 兜底', async (t) => {
  const oldEnv = process.env.DSH_WX_ARTICLE_DNS_CHECK
  const oldHook = globalThis.__DSH_WX_ARTICLE_DNS_LOOKUP__
  process.env.DSH_WX_ARTICLE_DNS_CHECK = '1'
  globalThis.__DSH_WX_ARTICLE_DNS_LOOKUP__ = async () => [{ address: '127.0.0.1', family: 4 }]
  let fetchCalls = 0
  globalThis.fetch = async () => {
    fetchCalls += 1
    return textResponse(MP_HTML)
  }
  t.after(() => {
    globalThis.fetch = 原fetch
    if (oldEnv === undefined) delete process.env.DSH_WX_ARTICLE_DNS_CHECK
    else process.env.DSH_WX_ARTICLE_DNS_CHECK = oldEnv
    if (oldHook === undefined) delete globalThis.__DSH_WX_ARTICLE_DNS_LOOKUP__
    else globalThis.__DSH_WX_ARTICLE_DNS_LOOKUP__ = oldHook
  })
  const { tool } = setupWxTool()
  const blocked = await tool.execute({ url: 'https://mp.weixin.qq.com/s/dns', read_images: false })
  assert.equal(blocked.ok, false)
  assert.match(blocked.text, /私网|保留地址|拦截/)
  assert.equal(fetchCalls, 0, 'DNS 拦截后不应发出 fetch')

  assert.equal(是私网保留IP('127.0.0.1'), true)
  assert.equal(是私网保留IP('10.1.2.3'), true)
  assert.equal(是私网保留IP('169.254.1.1'), true)
  assert.equal(是私网保留IP('::1'), true)
  assert.equal(是私网保留IP('fe80::1'), true)
  assert.equal(是私网保留IP('::ffff:192.168.1.1'), true)
  assert.equal(是私网保留IP('93.184.216.34'), false)

  await assert.rejects(
    () => 读限流Buffer({ body: null, arrayBuffer: async () => new Uint8Array(2048).buffer }, 1024),
    /超过上限/,
  )
  const okBuf = await 读限流Buffer({ body: null, arrayBuffer: async () => new Uint8Array(512).buffer }, 1024)
  assert.equal(okBuf.length, 512)
})

test('wx_read_article：execute 与 HTML 解析异常均转为结构化失败返回', async (t) => {
  globalThis.fetch = async () => textResponse(MP_HTML)
  t.after(() => { globalThis.fetch = 原fetch })
  const { tool } = setupWxTool()
  const boomUrl = { toString() { throw new Error('boom-url') } }
  const res = await tool.execute({ url: boomUrl })
  assert.equal(res.ok, false)
  assert.match(res.text, /读取失败|boom-url/)
})

// ---------------- vision.js ----------------

test('vision：多图批识注册在看任务单飞，后台预热复用批请求不重复调模型', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-w2b-vision-'))
  const p1 = join(dir, 'a.jpg')
  const p2 = join(dir, 'b.jpg')
  writeFileSync(p1, makeMinimalJpeg(640, 480, 1))
  writeFileSync(p2, makeMinimalJpeg(800, 600, 2))
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()
  try {
    let batchCalls = 0
    let singleCalls = 0
    let 放行批 = null
    const 批门 = new Promise((r) => { 放行批 = r })
    let 已进批 = null
    const 批开始 = new Promise((r) => { 已进批 = r })
    const hostVision = async (params) => {
      if (Array.isArray(params.images)) {
        batchCalls += 1
        已进批()
        await 批门
        return {
          ok: true,
          描述: '第1张：[图类:截图] 批识截图；第2张：[图类:照片] 批识照片',
        }
      }
      singleCalls += 1
      return { ok: true, 描述: '[图类:其他] 单图不应被调用' }
    }
    const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
    const items = [
      { path: p1, wxKind: 'image', blank: false },
      { path: p2, wxKind: 'image', blank: false },
    ]
    const descP = 描述图片明细们(items, cfg, () => {}, { hostVision, concurrency: 1 })
    await 批开始
    const warmP = 预热图片们(
      [{ path: p1, blank: false }, { path: p2, blank: false }],
      '图片', cfg, () => {}, { hostVision, concurrency: 1, maxCount: 2 },
    )
    await new Promise((r) => setTimeout(r, 20))
    放行批()
    const [descs, warm] = await Promise.all([descP, warmP])
    assert.equal(batchCalls, 1, '两张普通图应合并为一次批识')
    assert.equal(singleCalls, 0, '批识期间后台预热应复用共享子 Promise，不得再调模型')
    assert.equal(descs.length, 2)
    assert.equal(descs[0].ok, true)
    assert.match(descs[0].desc, /批识截图/)
    assert.equal(descs[1].ok, true)
    assert.match(descs[1].desc, /批识照片/)
    assert.equal(warm.failed, 0)
    assert.equal(warm.cached, 2)
    assert.equal(warm.warmed, 0)
  } finally {
    _resetVisionCacheForTest()
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('vision：预热进行中时，多图批识跳过已在看图片并逐图复用单飞', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-w2b-vision2-'))
  const p1 = join(dir, 'a.jpg')
  const p2 = join(dir, 'b.jpg')
  writeFileSync(p1, makeMinimalJpeg(640, 480, 3))
  writeFileSync(p2, makeMinimalJpeg(800, 600, 4))
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()
  try {
    let batchCalls = 0
    let singleCalls = 0
    let 放行 = null
    const 门 = new Promise((r) => { 放行 = r })
    let entered = 0
    let 全部进入 = null
    const 进入门 = new Promise((r) => { 全部进入 = r })
    const hostVision = async (params) => {
      assert.equal(Array.isArray(params.images), false, '不应发起批识请求')
      singleCalls += 1
      entered += 1
      if (entered >= 2) 全部进入()
      await 门
      return { ok: true, 描述: `[图类:照片] 预热单图_${params.fileName}` }
    }
    const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
    const warmP = 预热图片们(
      [{ path: p1, blank: false }, { path: p2, blank: false }],
      '图片', cfg, () => {}, { hostVision, concurrency: 2, maxCount: 2 },
    )
    await 进入门
    const descP = 描述图片明细们(
      [
        { path: p1, wxKind: 'image', blank: false },
        { path: p2, wxKind: 'image', blank: false },
      ],
      cfg, () => {}, { hostVision },
    )
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(batchCalls, 0)
    放行()
    const [warm, descs] = await Promise.all([warmP, descP])
    assert.equal(batchCalls, 0)
    assert.equal(singleCalls, 2, '已有在看的图只能逐图复用，不应重复请求')
    assert.equal(warm.failed, 0)
    assert.equal(descs.length, 2)
    assert.equal(descs[0].ok, true)
    assert.equal(descs[1].ok, true)
    assert.match(descs[0].desc, /预热单图/)
    assert.match(descs[1].desc, /预热单图/)
  } finally {
    _resetVisionCacheForTest()
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('vision：看图详情校验抛错时，描述图片明细们外层兜底清理全部批次临时目录', { skip: !有Python }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-w2b-temp-'))
  const 前 = listBatchDirs()
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()
  try {
    const [p1, p2] = makePngs(dir, 2)
    let sawTemp = false
    const hostVision = async (params) => {
      assert.ok(Array.isArray(params.images), '应先触发多图批识')
      sawTemp = [...listBatchDirs()].some((n) => !前.has(n))
      // 模拟校验阶段原图已被清理/失效，看图详情会在 L571-577 抛错且自身未清理预备临时目录
      try { rmSync(p1) } catch {}
      try { rmSync(p2) } catch {}
      throw new Error('forced batch failure after files removed')
    }
    const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
    const out = await 描述图片明细们(
      [{ path: p1, wxKind: 'image' }, { path: p2, wxKind: 'image' }],
      cfg, () => {}, { hostVision },
    )
    assert.equal(out.length, 2)
    assert.equal(out[0].ok, false)
    assert.equal(out[1].ok, false)
    assert.equal(sawTemp, true, '批预处理应确实产生临时目录，用于验证清理')
    const 新残留 = [...listBatchDirs()].filter((n) => !前.has(n))
    assert.deepEqual(新残留, [], `仍有临时批次目录泄漏：${新残留.join(',')}`)
  } finally {
    _resetVisionCacheForTest()
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('vision：预热图片们外层 finally 兜底清理未消费的预处理临时目录', { skip: !有Python }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-w2b-temp2-'))
  const 前 = listBatchDirs()
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()
  try {
    const [p1, p2] = makePngs(dir, 2)
    const opts = { concurrency: 1, maxCount: 2 }
    Object.defineProperty(opts, 'boom', {
      enumerable: true,
      get() { throw new Error('simulated option spread failure') },
    })
    const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
    const warm = await 预热图片们(
      [{ path: p1, blank: false }, { path: p2, blank: false }],
      '图片', cfg, () => {}, opts,
    )
    assert.equal(warm.failed, 2)
    const 新残留 = [...listBatchDirs()].filter((n) => !前.has(n))
    assert.deepEqual(新残留, [], `预热失败后仍有临时批次目录泄漏：${新残留.join(',')}`)
  } finally {
    _resetVisionCacheForTest()
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

// ---------------- agy_acp ----------------

const MOCK_W2B_ACP = String.raw`
const readline = require('node:readline')
const fs = require('node:fs')
const kind = process.env.MOCK_KIND === 'owner' ? 'owner' : 'group'
const logPath = process.env.MOCK_LOG || ''
function log(ev, data) {
  if (!logPath) return
  try { fs.appendFileSync(logPath, JSON.stringify(Object.assign({ ev: ev, pid: process.pid }, data || {})) + '\n') } catch (e) {}
}
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }
function reply(id, result) { send({ jsonrpc: '2.0', id: id, result: result }) }
function replyError(id, code, message) { send({ jsonrpc: '2.0', id: id, error: { code: code, message: message } }) }
let seq = 0
const sessions = new Map()
const pendingPerm = new Map()
let permSeq = 0
let ignoreClose = false
function optionsFor() {
  return [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    { optionId: 'reject-always', name: 'Always reject', kind: 'reject_always' }
  ]
}
function askPermission(sessionId, toolCall) {
  return new Promise(function (resolveAsk) {
    const id = 'perm-' + (++permSeq)
    pendingPerm.set(id, resolveAsk)
    send({
      jsonrpc: '2.0',
      id: id,
      method: 'session/request_permission',
      params: { sessionId: sessionId, toolCall: toolCall, options: optionsFor() }
    })
  })
}
const lateBySession = new Map()
function maybeSendLatePermission(sessionId) {
  if (!lateBySession.has(sessionId)) return
  lateBySession.delete(sessionId)
  setTimeout(function () {
    askPermission(sessionId, { name: 'run_command', args: {}, kind: 'execute' }).then(function (r) {
      log('late_permission_outcome', {
        sid: sessionId,
        outcome: r && r.outcome && r.outcome.outcome,
        optionId: r && r.outcome && r.outcome.optionId
      })
    })
  }, 20)
}
async function handlePrompt(msg) {
  const params = msg.params || {}
  const sessionId = params.sessionId
  const prompt = Array.isArray(params.prompt) ? params.prompt : []
  const text = prompt[0] && typeof prompt[0].text === 'string' ? prompt[0].text : ''
  log('prompt', { sessionId: sessionId, text: text, model: kind })
  const sess = sessions.get(sessionId)
  if (!sess) { replyError(msg.id, -32602, 'unknown session'); return }
  if (text.indexOf('__HANG__') >= 0) return
  if (text.indexOf('__NO_CLOSE__') >= 0) ignoreClose = true
  if (text.indexOf('__LATE_PERM__') >= 0) {
    lateBySession.set(sessionId, msg.id)
    return
  }
  if (text.indexOf('__ORPHAN_PERM__') >= 0) {
    const r = await askPermission('ghost-session', { name: 'run_command', args: {}, kind: 'execute' })
    log('orphan_permission_outcome', {
      sid: sessionId,
      outcome: r && r.outcome && r.outcome.outcome,
      optionId: r && r.outcome && r.outcome.optionId
    })
  }
  if (text.indexOf('__BAD_LINES__') >= 0) {
    process.stdout.write('not-json\n')
    process.stdout.write('123\n')
    process.stdout.write('{"jsonrpc":"2.0","id":"unknown","result":null}\n')
  }
  if (text.indexOf('__SLOW__') >= 0) {
    await new Promise(function (r) { setTimeout(r, 160) })
  }
  if (text.indexOf('__HANG__') >= 0) return
  sess.turns += 1
  log('prompt_done', { sessionId: sessionId })
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: kind + ':' + sessionId + ':turn' + sess.turns } }
    }
  })
  reply(msg.id, { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
}
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', function (line) {
  let msg
  try { msg = JSON.parse(line) } catch (e) { return }
  if (msg.method) {
    if (msg.id === undefined || msg.id === null) {
      if (msg.method === 'session/cancel') {
        const sid = msg.params && msg.params.sessionId
        log('cancel', { sessionId: sid })
        if (sid) maybeSendLatePermission(sid)
      }
      return
    }
    if (msg.method === 'initialize') {
      reply(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] })
    } else if (msg.method === 'session/new') {
      const sid = 'sess-' + kind + '-' + (++seq)
      sessions.set(sid, { turns: 0 })
      log('session/new', { sid: sid })
      reply(msg.id, { sessionId: sid, models: { availableModels: ['gemini-4-hydrogen-low'], currentModelId: 'gemini-4-hydrogen-low' } })
    } else if (msg.method === 'session/set_model') {
      reply(msg.id, {})
    } else if (msg.method === 'session/close') {
      if (ignoreClose) { log('session/close_ignored', { params: msg.params }); return }
      sessions.delete(msg.params && msg.params.sessionId)
      log('session/close', { params: msg.params })
      reply(msg.id, {})
    } else if (msg.method === 'session/prompt') {
      handlePrompt(msg).catch(function (err) {
        replyError(msg.id, -32603, String((err && err.message) || err))
      })
    } else {
      replyError(msg.id, -32601, 'Method not found')
    }
    return
  }
  const key = String(msg.id)
  const resolveAsk = pendingPerm.get(key)
  if (resolveAsk) {
    pendingPerm.delete(key)
    resolveAsk(msg.result)
  }
})
`

function readEvents(logPath) {
  if (!existsSync(logPath)) return []
  return readFileSync(logPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line) } catch { return null }
    })
    .filter(Boolean)
}

async function waitFor(cond, timeoutMs = 2500) {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > timeoutMs) return false
    await new Promise((r) => setTimeout(r, 20))
  }
  return true
}

function createMockPool({ kind = 'group', root, logName, options = {} } = {}) {
  const dir = mkdtempSync(join(root, 'pool-'))
  const dataDir = join(dir, 'data')
  mkdirSync(join(dataDir, 'agy-wechat-group-gemini'), { recursive: true })
  mkdirSync(join(dataDir, 'agy-wechat-owner-gemini'), { recursive: true })
  const logPath = join(dir, logName || 'mock.log')
  const spawnCalls = []
  const children = []
  const exited = new Set()
  const spawnImpl = (cmd, args, opts) => {
    spawnCalls.push({ cmd, args: [...args] })
    const childKind = args.includes('wx-owner') ? 'owner' : kind
    const child = spawn(process.execPath, ['-e', MOCK_W2B_ACP], {
      ...opts,
      env: { ...opts.env, MOCK_KIND: childKind, MOCK_LOG: logPath },
    })
    children.push(child)
    child.once('exit', () => exited.add(child))
    return child
  }
  const pool = createAgyAcpPool({
    resolveBin: () => 'C:\\fake\\agy.exe',
    getMcpUrl: () => 'http://127.0.0.1:1/dsh-wechat-bridge/agy/mcp',
    mcpAuthToken: 'mcp-secret',
    dataDir,
    spawnImpl,
    resolvePython: () => '',
    hiddenHelperPath: '',
    logger: () => {},
    requestTimeoutMs: 1500,
    promptTimeoutMs: 1800,
    ...options,
  })
  return { pool, dir, logPath, spawnCalls, children, exited }
}

test('agy_acp：owner 活跃轮次中的未知/脱管 sessionId 权限请求一律取消', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-w2b-acp-orphan-'))
  const ctx = createMockPool({ kind: 'owner', root })
  t.after(async () => {
    try { await ctx.pool.dispose() } catch {}
    await waitFor(() => ctx.children.every((c) => ctx.exited.has(c)), 2000)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  const r = await ctx.pool.runTurn({
    chatKey: 'owner:orphan',
    workerKind: 'owner',
    cwd: join(ctx.dir, 'data'),
    text: '__ORPHAN_PERM__',
  })
  assert.equal(r.ok, true, JSON.stringify(r))
  const ev = readEvents(ctx.logPath).find((e) => e.ev === 'orphan_permission_outcome')
  assert.ok(ev, '应收到孤儿权限结果日志')
  assert.equal(ev.outcome, 'cancelled', 'owner 绝不能放行无 activeTurns 的会话权限')
  assert.equal(ev.optionId, undefined)
})

test('agy_acp：ACP_TIMEOUT 发送 session/cancel，脱管后迟到的权限请求被拒绝', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-w2b-acp-cancel-'))
  const ctx = createMockPool({ kind: 'group', root, options: { promptTimeoutMs: 150 } })
  t.after(async () => {
    try { await ctx.pool.dispose() } catch {}
    await waitFor(() => ctx.children.every((c) => ctx.exited.has(c)), 2000)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  const r = await ctx.pool.runTurn({
    chatKey: 'group:late',
    workerKind: 'group',
    text: '__LATE_PERM__',
  })
  assert.equal(r.ok, false)
  assert.match(String(r.reason), /超时/)
  const cancelOk = await waitFor(() => readEvents(ctx.logPath).some((e) => e.ev === 'cancel'))
  assert.equal(cancelOk, true, 'ACP_TIMEOUT 必须发送 session/cancel')
  const orphanOk = await waitFor(() => readEvents(ctx.logPath).some((e) => e.ev === 'late_permission_outcome'))
  assert.equal(orphanOk, true, '应收到超时后迟到权限请求结果')
  const late = readEvents(ctx.logPath).find((e) => e.ev === 'late_permission_outcome')
  assert.equal(late.outcome, 'cancelled', '超时脱管后的权限请求必须取消')
  assert.equal(ctx.spawnCalls.length, 1, '群聊单次超时且 close 成功时不应立即重启')
  assert.equal(ctx.pool.getStatus().workers.group.alive, true)
})

test('agy_acp：owner Worker 超时立即重启，且畸形消息不崩溃宿主', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-w2b-acp-owner-'))
  const ctx = createMockPool({ kind: 'owner', root, options: { promptTimeoutMs: 150 } })
  t.after(async () => {
    try { await ctx.pool.dispose() } catch {}
    await waitFor(() => ctx.children.every((c) => ctx.exited.has(c)), 2000)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  const bad = await ctx.pool.runTurn({
    chatKey: 'owner:bad',
    workerKind: 'owner',
    cwd: join(ctx.dir, 'data'),
    text: '__BAD_LINES__',
  })
  assert.equal(bad.ok, true, '畸形 stdout 行后仍应正常完成轮次')
  assert.match(bad.text, /owner:/)

  const hang = await ctx.pool.runTurn({
    chatKey: 'owner:bad',
    workerKind: 'owner',
    cwd: join(ctx.dir, 'data'),
    text: '__HANG__',
  })
  assert.equal(hang.ok, false)
  assert.match(String(hang.reason), /超时/)
  const events = readEvents(ctx.logPath)
  assert.ok(events.some((e) => e.ev === 'cancel'), 'owner 超时同样要发 session/cancel')
  assert.equal(ctx.pool.getStatus().workers.owner.alive, false, 'owner 超时应立即停掉旧 Worker')
  const next = await ctx.pool.runTurn({
    chatKey: 'owner:next',
    workerKind: 'owner',
    cwd: join(ctx.dir, 'data'),
    text: 'next',
  })
  assert.equal(next.ok, true, JSON.stringify(next))
  assert.equal(ctx.spawnCalls.length, 2, '下一轮应拉起新 Worker')
})

test('agy_acp：sessions/acpIndex 容量上限与闲置 TTL 淘汰并安全 closeAcpSession', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-w2b-acp-evict-'))
  const capCtx = createMockPool({
    kind: 'group', root, logName: 'cap.log',
    options: { promptTimeoutMs: 1500, maxSessions: 2 },
  })
  const ttlCtx = createMockPool({
    kind: 'group', root, logName: 'ttl.log',
    options: { promptTimeoutMs: 1500, sessionIdleTtlMs: 100, maxSessions: 10 },
  })
  t.after(async () => {
    try { await capCtx.pool.dispose() } catch {}
    try { await ttlCtx.pool.dispose() } catch {}
    await waitFor(() => [...capCtx.children, ...ttlCtx.children].every((c) => capCtx.exited.has(c) || ttlCtx.exited.has(c)), 2000)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  const a = await capCtx.pool.runTurn({ chatKey: 'group:a', workerKind: 'group', text: 'a' })
  const b = await capCtx.pool.runTurn({ chatKey: 'group:b', workerKind: 'group', text: 'b' })
  const c = await capCtx.pool.runTurn({ chatKey: 'group:c', workerKind: 'group', text: 'c' })
  assert.equal(a.ok && b.ok && c.ok, true)
  assert.equal(capCtx.pool.getStatus().sessions.length, 2, '容量上限 2 应淘汰最旧会话')
  assert.equal(capCtx.pool.resolveSessionMeta(a.acpSessionId), null)
  assert.ok(capCtx.pool.resolveSessionMeta(c.acpSessionId))
  const capClosed = await waitFor(() => readEvents(capCtx.logPath).some((e) => (
    e.ev === 'session/close' && e.params && e.params.sessionId === a.acpSessionId
  )))
  assert.equal(capClosed, true, '容量淘汰应安全调用 session/close')

  const x = await ttlCtx.pool.runTurn({ chatKey: 'group:ttl', workerKind: 'group', text: 'ttl' })
  assert.equal(x.ok, true)
  const ttlClosedLog = await waitFor(() => readEvents(ttlCtx.logPath).some((e) => (
    e.ev === 'session/close' && e.params && e.params.sessionId === x.acpSessionId
  )), 2500)
  assert.equal(ttlClosedLog, true, '闲置 TTL 定时淘汰应调用 session/close')
  assert.equal(ttlCtx.pool.getStatus().sessions.length, 0)
  assert.equal(ttlCtx.pool.resolveSessionMeta(x.acpSessionId), null)
})

test('agy_acp：rotateSession 通过 chatLocks 串行排队，不与运行中 runTurn 并发冲突', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-w2b-acp-rotate-'))
  const ctx = createMockPool({ kind: 'group', root, options: { promptTimeoutMs: 1800 } })
  t.after(async () => {
    try { await ctx.pool.dispose() } catch {}
    await waitFor(() => ctx.children.every((c) => ctx.exited.has(c)), 2000)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  const turnP = ctx.pool.runTurn({ chatKey: 'group:rot', workerKind: 'group', text: '__SLOW__' })
  const started = await waitFor(() => readEvents(ctx.logPath).some((e) => e.ev === 'prompt'))
  assert.equal(started, true)
  const rotateP = ctx.pool.rotateSession('group:rot')
  const [turn, rotated] = await Promise.all([turnP, rotateP])
  assert.equal(turn.ok, true, JSON.stringify(turn))
  assert.equal(rotated, true)
  const events = readEvents(ctx.logPath)
  const doneIdx = events.findIndex((e) => e.ev === 'prompt_done')
  const closeIdx = events.findIndex((e) => (
    e.ev === 'session/close' && e.params && e.params.sessionId === turn.acpSessionId
  ))
  assert.ok(doneIdx >= 0 && closeIdx > doneIdx, 'rotate 必须等 runTurn 完成后再关闭会话')
  assert.equal(ctx.pool.resolveSessionMeta(turn.acpSessionId), null)
  const next = await ctx.pool.runTurn({ chatKey: 'group:rot', workerKind: 'group', text: 'next' })
  assert.equal(next.ok, true)
  assert.notEqual(next.acpSessionId, turn.acpSessionId)
})
