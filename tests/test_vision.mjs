// lib/vision.js 单测：魔数识别、统一转码、动图选帧、缓存与纯白提示。
//
// 跑法：node --test tests/test_vision.mjs
// 只读临时目录；视觉接口用假 fetch，不花真钱、不发微信。

import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const 临时家 = mkdtempSync(join(tmpdir(), 'dsh-vision-home-'))
process.env.DSH_HOME = 临时家
const 运行版Python = join(homedir(), '.dsh', 'wechat-bridge-runtime', 'python', 'python.exe')
if (existsSync(运行版Python)) process.env.DSH_WECHAT_PYTHON = 运行版Python

const 有Python = existsSync(运行版Python)
const 预处理脚本 = fileURLToPath(new URL('../bridge/wx_vision.py', import.meta.url))
const {
  检测图片类型, 准备图片, 看图详情, 描述图片们, 描述图片明细们, 预热图片们, buildVisionPrompt,
  计算图片视觉指纹, 批量计算图片视觉指纹,
  readJpegDimensions, flushVisionCacheSync, _resetVisionCacheForTest,
} = await import('../lib/vision.js')
const { callHostLlmVision } = await import('../lib/host_llm.js')

const 夹具 = mkdtempSync(join(tmpdir(), 'dsh-vision-fixture-'))
const 输出 = join(夹具, 'out')

function py(code, args = []) {
  return execFileSync(运行版Python, ['-c', code, ...args], {
    encoding: 'utf8', windowsHide: true,
  })
}

function makeFixtures() {
  const script = `
import os, sys
from PIL import Image, ImageDraw
out = sys.argv[1]
os.makedirs(out, exist_ok=True)
# WebP
im = Image.new('RGBA', (300, 200), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
d.rectangle((30, 30, 270, 170), fill=(220, 30, 30, 255))
im.save(os.path.join(out, 'a.webp'), 'WEBP', lossless=True)
# 动图：前三帧全透明，后面才有内容
frames = []
for i in range(10):
    f = Image.new('RGBA', (100, 100), (0, 0, 0, 0))
    if i >= 4:
        ImageDraw.Draw(f).rectangle((20, 20, 80, 80), fill=(30, 180, 60, 255))
    frames.append(f)
frames[0].save(os.path.join(out, 'fade.gif'), 'GIF', save_all=True,
               append_images=frames[1:], duration=100, loop=0, disposal=2)
# 纯白图
Image.new('RGB', (640, 480), (255, 255, 255)).save(os.path.join(out, 'blank.jpg'), 'JPEG')
# 带内容的大图
big = Image.new('RGB', (3000, 1000), (245, 245, 245))
bd = ImageDraw.Draw(big)
for x in range(0, 3000, 40):
    bd.line((x, 0, x, 1000), fill=(20, 80, 160), width=3)
big.save(os.path.join(out, 'big.png'), 'PNG')
# 带剧情变化的动图：8 帧不同位置/颜色块，应触发 2x2 关键帧拼图
story_colors = [(220, 30, 30), (220, 30, 30), (30, 180, 50), (30, 180, 50),
                (30, 80, 220), (30, 80, 220), (230, 200, 20), (230, 200, 20)]
story_frames = []
for idx, color in enumerate(story_colors):
    sf = Image.new('RGB', (160, 120), (245, 245, 245))
    x0 = 10 + (idx % 4) * 30
    ImageDraw.Draw(sf).rectangle((x0, 20, x0 + 50, 100), fill=color)
    story_frames.append(sf)
story_frames[0].save(os.path.join(out, 'story.gif'), 'GIF', save_all=True,
                     append_images=story_frames[1:], duration=100, loop=0)
# 坏图
open(os.path.join(out, 'broken.jpg'), 'wb').write(b'\\xff\\xd8\\xff\\xe0' + b'x' * 100)
`
  py(script, [夹具])
}

function info(path) {
  const out = execFileSync(运行版Python, [
    预处理脚本, '--src', path, '--out-dir', 输出, '--info',
  ], { encoding: 'utf8', windowsHide: true })
  return JSON.parse(out.trim().split(/\r?\n/).pop())
}

after(() => {
  _resetVisionCacheForTest()
  rmSync(临时家, { recursive: true, force: true })
  rmSync(夹具, { recursive: true, force: true })
})

test('检测图片类型：认魔数而不是扩展名', () => {
  assert.equal(检测图片类型(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(检测图片类型(Buffer.from('89504e470d0a1a0a', 'hex')), 'image/png')
  assert.equal(检测图片类型(Buffer.from('GIF89a')), 'image/gif')
  assert.equal(检测图片类型(Buffer.from('RIFF0000WEBP')), 'image/webp')
  assert.equal(检测图片类型(Buffer.from('BM000000')), 'image/bmp')
  assert.equal(检测图片类型(Buffer.from('II*\x00')), 'image/tiff')
  assert.equal(检测图片类型(Buffer.from('wxgf0000')), 'application/octet-stream')
  const avif = Buffer.concat([
    Buffer.from([0, 0, 0, 20]), Buffer.from('ftypavif'), Buffer.alloc(8),
  ])
  assert.equal(检测图片类型(avif), 'image/avif')
  assert.equal(检测图片类型(Buffer.from('not an image')), '')
})

test('准备图片：WebP 统一转 JPEG，不再直传 image/webp', { skip: !有Python }, async () => {
  makeFixtures()
  const r = await 准备图片(join(夹具, 'a.webp'))
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.源格式, 'webp')
  assert.equal(r.转码, true)
  assert.equal(r.mime, 'image/jpeg')
  assert.equal(r.空白, false)
  assert.ok(readFileSync(r.path).length > 0)
  assert.equal(info(r.path).blank, false)
  if (r.临时) rmSync(r.临时, { recursive: true, force: true })
})

test('准备图片：动图跳过全透明首帧', { skip: !有Python }, async () => {
  const r = await 准备图片(join(夹具, 'fade.gif'))
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.源格式, 'gif')
  assert.equal(r.空白, false)
  assert.ok(r.帧数 >= 2)
  assert.ok(r.帧 >= 1)
  assert.equal(info(r.path).blank, false)
  if (r.临时) rmSync(r.临时, { recursive: true, force: true })
})

test('准备图片：坏图/不支持格式给出明确原因', { skip: !有Python }, async () => {
  const r = await 准备图片(join(夹具, 'broken.jpg'))
  assert.equal(r.ok, false)
  assert.match(String(r.reason), /解码|格式|损坏/)
})

test('看图详情：经预处理转 JPEG 交给宿主看图，且第二次命中缓存', { skip: !有Python }, async () => {
  makeFixtures()
  const calls = []
  const hostVision = async (params) => {
    calls.push(params)
    return { ok: true, 描述: '一张蓝色图片' }
  }
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const d = await 看图详情(join(夹具, 'a.webp'), '表情包', cfg, { hostVision })
  assert.equal(d.描述, '一张蓝色图片')
  assert.equal(d.源格式, 'webp')
  assert.equal(d.转码, true)
  assert.equal(d.引擎, 'host')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].mime, 'image/jpeg')
  assert.ok(calls[0].dataBuf && calls[0].dataBuf.length > 100)
  // 第二次：同一文件内容应直接走缓存，不再请求通道
  const d2 = await 看图详情(join(夹具, 'a.webp'), '表情包', cfg, { hostVision })
  assert.equal(d2.缓存, true)
  assert.equal(calls.length, 1)
})

test('看图详情：纯白图给模型明确提示，不静默当正常图', { skip: !有Python }, async () => {
  let prompt = ''
  let calls = 0
  const hostVision = async (params) => {
    calls += 1
    prompt = params.prompt
    return { ok: true, 描述: '一张纯白图' }
  }
  // 先写一条旧的「可疑空白」缓存，确认不会被永久钉死
  const buf = readFileSync(join(夹具, 'blank.jpg'))
  const hash = createHash('sha256').update(buf).digest('hex')
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), JSON.stringify({
    [hash]: { 描述: '画面纯白，无可见内容', 时间: Date.now() },
  }), 'utf8')
  _resetVisionCacheForTest()
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const d = await 看图详情(join(夹具, 'blank.jpg'), '图片', cfg, { hostVision })
  assert.equal(d.空白, true)
  assert.match(prompt, /纯白.*全透明/)
  assert.equal(d.描述, '一张纯白图')
  // 新缓存条目带「空白」标记，第二次应直接命中，不再重复调通道
  const d2 = await 看图详情(join(夹具, 'blank.jpg'), '图片', cfg, { hostVision })
  assert.equal(d2.缓存, true)
  assert.equal(calls, 1)
})

test('看图详情：坏图抛错而不是返回空描述', { skip: !有Python }, async () => {
  await assert.rejects(
    () => 看图详情(join(夹具, 'broken.jpg'), '图片', { 看图: true }),
    /不是能认|解码/,
  )
})

test('准备图片与看图详情：有明显变化的动图自动拼 3x2 关键帧并在提示词标注时序', { skip: !有Python }, async () => {
  makeFixtures()
  const r = await 准备图片(join(夹具, 'story.gif'))
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.拼图, true)
  assert.equal(r.拼图帧.length, 6)
  if (r.临时) rmSync(r.临时, { recursive: true, force: true })

  let prompt = ''
  const hostVision = async (params) => {
    prompt = params.prompt
    return { ok: true, 描述: '一个连续变色移动的搞笑动图' }
  }
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const d = await 看图详情(join(夹具, 'story.gif'), '表情包', cfg, { hostVision })
  assert.equal(d.拼图, true)
  assert.equal(d.拼图帧.length, 6)
  assert.match(prompt, /按时间顺序.*关键帧/)
  assert.match(prompt, /不要描述成多格拼图/)
})

test('看图详情：v3 缓存自动淘汰旧 v1 缓存，agyVision 优先且失败无缝回落 hostVision', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'big.png')
  const buf = readFileSync(p)
  const hash = createHash('sha256').update(buf).digest('hex')
  // 写入旧版 v1 缓存（无 版本 字段）：必须被 v2 淘汰并重新识图
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), JSON.stringify({
    [hash]: { 描述: '旧版看歪的缓存描述', 时间: Date.now() },
  }), 'utf8')
  _resetVisionCacheForTest()

  let agyCalls = 0
  let hostCalls = 0
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: true }
  const d1 = await 看图详情(p, '图片', cfg, {
    agyVision: async () => {
      agyCalls += 1
      return { ok: true, 描述: '反重力高清看图结果' }
    },
    hostVision: async () => {
      hostCalls += 1
      return { ok: true, 描述: '宿主兜底结果' }
    },
  })
  assert.equal(d1.缓存, false)
  assert.equal(d1.引擎, 'agy')
  assert.equal(d1.描述, '反重力高清看图结果')
  assert.equal(agyCalls, 1)
  assert.equal(hostCalls, 0)

  // 第二次走 v2 缓存，零外部调用
  const d2 = await 看图详情(p, '图片', cfg, {
    agyVision: async () => {
      agyCalls += 1
      return { ok: true, 描述: '不应再次调用' }
    },
  })
  assert.equal(d2.缓存, true)
  assert.equal(d2.描述, '反重力高清看图结果')
  assert.equal(agyCalls, 1)

  // 清除缓存再测 agyVision 报错/触发保底 → 无缝回落 hostVision
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()
  const d3 = await 看图详情(p, '图片', cfg, {
    agyVision: async () => ({ ok: false, skipped: true, 说: '触发保底' }),
    hostVision: async () => {
      hostCalls += 1
      return { ok: true, 描述: '宿主无缝回落成功' }
    },
  })
  assert.equal(d3.引擎, 'host')
  assert.equal(d3.描述, '宿主无缝回落成功')
  assert.equal(hostCalls, 1)

  // 验证多场景看图 Prompt：图片强调原样抄文字 <=160 字，表情包强调配文与动作 <=100 字，文档扫描页强调按页码提取 <=500 字
  const pImg = buildVisionPrompt({ 类型: '图片' })
  const pSticker = buildVisionPrompt({ 类型: '表情包', 拼图: true, 拼图格数: 6 })
  const pDoc = buildVisionPrompt({ 类型: '文档扫描页' })
  assert.match(pImg, /原样抄录.*160字/)
  assert.match(pSticker, /配文.*100字/)
  assert.match(pSticker, /6格关键帧/)
  assert.match(pDoc, /文档\/PDF扫描页.*P1\/P2.*500字/)
})

test('看图详情与预热图片们：单飞去重不重复调用模型，预热完成后直走缓存', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()

  let calls = 0
  const opts = {
    agyVision: async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 120))
      return { ok: true, 描述: '红色方块表情包' }
    },
  }
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }

  // 先发起预热，20ms 后（尚未落盘缓存）以同场景并发触发看图详情，验证精确单飞复用
  const pWarm = 预热图片们([p], '表情包', cfg, null, opts)
  await new Promise((r) => setTimeout(r, 20))
  const dJoin = await 看图详情(p, '表情包', cfg, opts)
  const warmRes = await pWarm

  assert.equal(calls, 1)
  assert.equal(dJoin.描述, '红色方块表情包')
  assert.equal(dJoin.复用单飞, true)
  assert.equal(warmRes.warmed, 1)

  // 预热完成后再次描述图片们：直接命中本地缓存，0 次外部调用
  const logs = []
  const text = await 描述图片们([p], '表情包', cfg, (m) => logs.push(m), opts)
  assert.equal(calls, 1)
  assert.equal(text, '红色方块表情包')
  assert.ok(logs.some((l) => l.includes('[缓存]')))
})

test('描述图片们：2 路并发提速、严格保序且并发写缓存不丢条目', { skip: !有Python }, async () => {
  makeFixtures()
  const files = [join(夹具, 'a.webp'), join(夹具, 'fade.gif'), join(夹具, 'big.png')]
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()

  let active = 0
  let maxActive = 0
  let seq = 0
  const opts = {
    concurrency: 2,
    agyVision: async ({ fileName }) => {
      const k = ++seq
      active += 1
      if (active > maxActive) maxActive = active
      // 让先进来的任务比后进来的慢，刻意制造完成乱序，验证最终拼接与缓存仍严格对齐
      await new Promise((r) => setTimeout(r, k === 1 ? 220 : 50))
      active -= 1
      return { ok: true, 描述: `图_${fileName}` }
    },
  }
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }
  const out = await 描述图片们(files, '表情包', cfg, () => {}, opts)
  flushVisionCacheSync()

  assert.equal(maxActive, 2, '应实际达到 2 路并发')

  // 3 张图都必须完整落入 wechat-vision-cache.json（不因并发写缓存覆盖丢失），
  // 且输出顺序必须与 files[0], files[1], files[2] 各自写入缓存的描述 100% 一致
  const cacheObj = JSON.parse(readFileSync(join(临时家, 'wechat-vision-cache.json'), 'utf8'))
  const expected = files.map((f, idx) => {
    const h = createHash('sha256').update(readFileSync(f)).digest('hex')
    const entry = cacheObj[`${h}|sticker`]
    assert.ok(entry && entry.描述, `缓存缺失 ${f}`)
    return `第${idx + 1}张：${entry.描述}`
  }).join('；')
  assert.equal(out, expected)
})

test('计算图片视觉指纹：返回 dHash/aHash/尺寸/帧数，缺失或坏图返回 null', { skip: !有Python }, async () => {
  makeFixtures()
  const fp = await 计算图片视觉指纹(join(夹具, 'a.webp'))
  assert.ok(fp, '应返回视觉指纹')
  assert.match(fp.dhash, /^[0-9a-f]{16}$/)
  assert.match(fp.ahash, /^[0-9a-f]{16}$/)
  assert.ok(fp.width > 0 && fp.height > 0)
  assert.ok(fp.frames >= 1)
  assert.equal(await 计算图片视觉指纹(join(夹具, 'missing.png')), null)
  assert.equal(await 计算图片视觉指纹(join(夹具, 'broken.jpg')), null)
})

test('批量计算图片视觉指纹：单进程批量返回对象，自动去重并忽略失败项', { skip: !有Python }, async () => {
  makeFixtures()
  const a = join(夹具, 'a.webp')
  const big = join(夹具, 'big.png')
  const missing = join(夹具, 'missing.png')
  const singleA = await 计算图片视觉指纹(a)
  const singleBig = await 计算图片视觉指纹(big)
  const all = await 批量计算图片视觉指纹([a, big, missing, a])
  assert.ok(all && typeof all === 'object')
  assert.deepEqual(Object.keys(all).sort(), [a, big].sort())
  assert.deepEqual(all[a], singleA)
  assert.deepEqual(all[big], singleBig)
  assert.equal(Object.prototype.hasOwnProperty.call(all, missing), false)
  assert.deepEqual(await 批量计算图片视觉指纹([]), {})
})

test('buildVisionPrompt：普通图片带图类前缀指令，表情包与文档扫描页保持原样', () => {
  const pImg = buildVisionPrompt({ 类型: '图片' })
  for (const tag of ['[图类:梗图]', '[图类:截图]', '[图类:照片]', '[图类:插画]', '[图类:其他]']) {
    assert.ok(pImg.includes(tag), `普通图片提示词缺少 ${tag}`)
  }
  assert.match(pImg, /带吐槽配字.*熊猫头.*归为\[图类:梗图\]/)
  assert.match(pImg, /软件\/网页\/聊天\/游戏界面.*\[图类:截图\]/)
  assert.match(pImg, /原样抄录.*160字/)

  const pSticker = buildVisionPrompt({ 类型: '表情包' })
  assert.doesNotMatch(pSticker, /\[图类:/)
  assert.match(pSticker, /配文.*100字/)

  const pDoc = buildVisionPrompt({ 类型: '文档扫描页' })
  assert.doesNotMatch(pDoc, /\[图类:/)
  assert.match(pDoc, /文档\/PDF扫描页.*500字/)
})

test('描述图片明细们：逐图按 wxKind 分流并剥离类别标签，旧缓存缺图类零重调降级 other', { skip: !有Python }, async () => {
  makeFixtures()
  const pImage = join(夹具, 'a.webp')
  const pSticker = join(夹具, 'fade.gif')
  const pLegacy = join(夹具, 'big.png')
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()

  const prompts = {}
  const opts = {
    agyVision: async ({ prompt, fileName }) => {
      prompts[fileName] = prompt
      if (prompt.includes('[图类:')) {
        return { ok: true, 描述: '[图类:截图] 聊天窗口里显示报错信息' }
      }
      return { ok: true, 描述: '红色方块表情包' }
    },
  }
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }
  const out = await 描述图片明细们([
    { path: pImage, wxKind: 'image', staticMemeCandidate: true },
    { path: pSticker, wxKind: 'sticker' },
  ], cfg, () => {}, opts)
  flushVisionCacheSync()
  assert.equal(out.length, 2)
  assert.equal(out[0].path, pImage)
  assert.equal(out[0].wxKind, 'image')
  assert.equal(out[0].ok, true)
  assert.equal(out[0].category, 'screenshot')
  assert.equal(out[0].desc, '聊天窗口里显示报错信息')
  assert.doesNotMatch(out[0].desc, /图类/)
  assert.equal(out[1].path, pSticker)
  assert.equal(out[1].wxKind, 'sticker')
  assert.equal(out[1].ok, true)
  assert.equal(out[1].category, 'other')
  assert.equal(out[1].desc, '红色方块表情包')
  // 两张图各自收到了对应场景的提示词，互不串用
  assert.ok(Object.values(prompts).some((p) => p.includes('[图类:')))
  assert.ok(Object.values(prompts).some((p) => p.includes('这是微信聊天里对方发来的表情包')))

  const cacheObj = JSON.parse(readFileSync(join(临时家, 'wechat-vision-cache.json'), 'utf8'))
  const hImage = createHash('sha256').update(readFileSync(pImage)).digest('hex')
  assert.equal(cacheObj[`${hImage}|image`].场景, 'image')
  assert.equal(cacheObj[`${hImage}|image`].图类, 'screenshot')
  const hSticker = createHash('sha256').update(readFileSync(pSticker)).digest('hex')
  assert.equal(cacheObj[`${hSticker}|sticker`].场景, 'sticker')

  // 旧缓存（v2，缺 场景/图类）不得误命中 image 场景：必须重新识图并写入带图类的新缓存
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), JSON.stringify({
    [createHash('sha256').update(readFileSync(pLegacy)).digest('hex')]: {
      版本: 2, 描述: '旧缓存里的一张照片描述', 时间: Date.now(),
    },
  }), 'utf8')
  _resetVisionCacheForTest()
  let legacyCalls = 0
  const legacyD = await 描述图片明细们([
    { path: pLegacy, wxKind: 'image', staticMemeCandidate: true },
  ], cfg, () => {}, {
    agyVision: async () => {
      legacyCalls += 1
      return { ok: true, 描述: '[图类:照片] 重新识图结果' }
    },
  })
  assert.equal(legacyCalls, 1)
  assert.equal(legacyD[0].ok, true)
  assert.equal(legacyD[0].category, 'photo')
  assert.equal(legacyD[0].desc, '重新识图结果')
})

test('描述图片明细们：同批多张普通图片合并为一次宿主视觉请求，并分别写入单图 image 缓存', { skip: !有Python }, async () => {
  makeFixtures()
  const p1 = join(夹具, 'a.webp')
  const p2 = join(夹具, 'big.png')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()

  const calls = []
  const hostVision = async (params) => {
    calls.push(params)
    if (!Array.isArray(params.images) || params.images.length !== 2) {
      throw new Error('普通图片应合并成一次两张的请求')
    }
    return {
      ok: true,
      描述: '第1张：[图类:截图] 聊天窗口里的报错提示；第2张：[图类:照片] 一张海边日落照片',
    }
  }
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const out = await 描述图片明细们([
    { path: p1, wxKind: 'image' },
    { path: p2, wxKind: 'image' },
  ], cfg, () => {}, { hostVision })

  assert.equal(calls.length, 1, '两张普通图只应发一次视觉请求')
  assert.equal(calls[0].images.length, 2)
  assert.ok(calls[0].images.every((x) => x.dataBuf && x.dataBuf.length > 0 && x.mime === 'image/jpeg'))
  assert.match(calls[0].prompt, /第1张/)
  assert.match(calls[0].prompt, /第2张/)
  assert.match(calls[0].prompt, /\[图类:/)
  assert.deepEqual(out.map((x) => x.path), [p1, p2])
  assert.equal(out[0].ok, true)
  assert.equal(out[0].desc, '聊天窗口里的报错提示')
  assert.equal(out[0].category, 'screenshot')
  assert.equal(out[0].engine, 'host')
  assert.equal(out[1].ok, true)
  assert.equal(out[1].desc, '一张海边日落照片')
  assert.equal(out[1].category, 'photo')
  assert.equal(out[1].engine, 'host')

  flushVisionCacheSync()
  const disk = JSON.parse(readFileSync(cacheFile, 'utf8'))
  const h1 = createHash('sha256').update(readFileSync(p1)).digest('hex')
  const h2 = createHash('sha256').update(readFileSync(p2)).digest('hex')
  assert.equal(disk[`${h1}|image`].描述, '[图类:截图] 聊天窗口里的报错提示')
  assert.equal(disk[`${h1}|image`].图类, 'screenshot')
  assert.equal(disk[`${h1}|image`].场景, 'image')
  assert.equal(disk[`${h2}|image`].描述, '[图类:照片] 一张海边日落照片')
  assert.equal(disk[`${h2}|image`].图类, 'photo')
  assert.equal(disk[`${h2}|image`].场景, 'image')

  // 缓存键语义不变：批识写入的单图缓存，随后单独看图详情可直接命中且不再请求通道
  let againCalls = 0
  const again = await 看图详情(p1, '图片', cfg, {
    hostVision: async () => {
      againCalls += 1
      return { ok: true, 描述: '不应再调用' }
    },
  })
  assert.equal(again.缓存, true)
  assert.equal(again.描述, '[图类:截图] 聊天窗口里的报错提示')
  assert.equal(againCalls, 0)
  _resetVisionCacheForTest()
})

test('描述图片明细们：缓存命中与未命中混排时只批识未命中普通图且严格保序', { skip: !有Python }, async () => {
  makeFixtures()
  const pCached = join(夹具, 'a.webp')
  const pNew1 = join(夹具, 'big.png')
  const pNew2 = join(夹具, 'story.gif')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  const hCached = createHash('sha256').update(readFileSync(pCached)).digest('hex')
  const oldTime = Date.now() - 5000
  writeFileSync(cacheFile, JSON.stringify({
    [`${hCached}|image`]: {
      版本: 3, 场景: 'image', 图类: 'photo', 描述: '[图类:照片] 早先缓存好的照片',
      时间: oldTime, 类型: '图片', 引擎: 'host',
    },
  }), 'utf8')
  _resetVisionCacheForTest()

  const calls = []
  const hostVision = async (params) => {
    calls.push(params)
    if (!Array.isArray(params.images) || params.images.length !== 2) {
      throw new Error('只应把两张未命中缓存普通图合并成一次请求')
    }
    return {
      ok: true,
      描述: '第1张：[图类:截图] 新看的聊天截图；第2张：[图类:插画] 新看的插画',
    }
  }
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const out = await 描述图片明细们([
    { path: pCached, wxKind: 'image' },
    { path: pNew1, wxKind: 'image' },
    { path: pNew2, wxKind: 'image' },
  ], cfg, () => {}, { hostVision })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].images.length, 2, '已命中缓存的普通图不应再进批识请求')
  assert.deepEqual(out.map((x) => x.path), [pCached, pNew1, pNew2])
  assert.equal(out[0].ok, true)
  assert.equal(out[0].desc, '早先缓存好的照片')
  assert.equal(out[0].category, 'photo')
  assert.equal(out[1].desc, '新看的聊天截图')
  assert.equal(out[1].category, 'screenshot')
  assert.equal(out[2].desc, '新看的插画')
  assert.equal(out[2].category, 'illustration')

  flushVisionCacheSync()
  const disk = JSON.parse(readFileSync(cacheFile, 'utf8'))
  assert.equal(disk[`${hCached}|image`].描述, '[图类:照片] 早先缓存好的照片')
  assert.equal(disk[`${hCached}|image`].时间, oldTime, '缓存命中项不应被重写')
  const hNew1 = createHash('sha256').update(readFileSync(pNew1)).digest('hex')
  const hNew2 = createHash('sha256').update(readFileSync(pNew2)).digest('hex')
  assert.equal(disk[`${hNew1}|image`].描述, '[图类:截图] 新看的聊天截图')
  assert.equal(disk[`${hNew2}|image`].描述, '[图类:插画] 新看的插画')
  _resetVisionCacheForTest()
})

test('描述图片明细们：普通图片批识不混入贴纸，贴纸仍走独立表情包请求与 sticker 缓存', { skip: !有Python }, async () => {
  makeFixtures()
  const pImg1 = join(夹具, 'a.webp')
  const pSticker = join(夹具, 'fade.gif')
  const pImg2 = join(夹具, 'big.png')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()

  const calls = []
  const hostVision = async (params) => {
    calls.push(params)
    if (Array.isArray(params.images) && params.images.length > 1) {
      return { ok: true, 描述: '第1张：[图类:截图] 普通图一；第2张：[图类:插画] 普通图二' }
    }
    assert.match(params.prompt, /表情包/)
    return { ok: true, 描述: '红色方块表情包' }
  }
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const out = await 描述图片明细们([
    { path: pImg1, wxKind: 'image' },
    { path: pSticker, wxKind: 'sticker' },
    { path: pImg2, wxKind: 'image' },
  ], cfg, () => {}, { hostVision })

  assert.equal(calls.length, 2, '两张普通图一次批识 + 贴纸一次独立请求')
  const batchCall = calls.find((c) => Array.isArray(c.images))
  const stickerCall = calls.find((c) => !Array.isArray(c.images))
  assert.ok(batchCall && stickerCall)
  assert.equal(batchCall.images.length, 2, '批识请求里只能包含两张普通图，不能混入贴纸')
  assert.doesNotMatch(batchCall.prompt, /这是微信聊天里对方发来的表情包/)
  assert.match(stickerCall.prompt, /这是微信聊天里对方发来的表情包/)
  assert.deepEqual(out.map((x) => x.wxKind), ['image', 'sticker', 'image'])
  assert.equal(out[0].desc, '普通图一')
  assert.equal(out[0].category, 'screenshot')
  assert.equal(out[1].desc, '红色方块表情包')
  assert.equal(out[1].category, 'other')
  assert.equal(out[2].desc, '普通图二')
  assert.equal(out[2].category, 'illustration')

  flushVisionCacheSync()
  const disk = JSON.parse(readFileSync(cacheFile, 'utf8'))
  const hImg1 = createHash('sha256').update(readFileSync(pImg1)).digest('hex')
  const hSticker = createHash('sha256').update(readFileSync(pSticker)).digest('hex')
  const hImg2 = createHash('sha256').update(readFileSync(pImg2)).digest('hex')
  assert.equal(disk[`${hImg1}|image`].场景, 'image')
  assert.equal(disk[`${hImg2}|image`].场景, 'image')
  assert.equal(disk[`${hSticker}|sticker`].场景, 'sticker')
  assert.equal(disk[`${hSticker}|sticker`].描述, '红色方块表情包')
  assert.equal(disk[`${hSticker}|image`], undefined)
  _resetVisionCacheForTest()
})

test('描述图片明细们：批识解析失败时安全回退逐图并分别写单图缓存', { skip: !有Python }, async () => {
  makeFixtures()
  const p1 = join(夹具, 'a.webp')
  const p2 = join(夹具, 'big.png')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()

  const batchText = '[图类:截图] 这是一段没有分张编号的错误合并输出'
  let batchCalls = 0
  let singleCalls = 0
  const hostVision = async (params) => {
    if (Array.isArray(params.images)) {
      batchCalls += 1
      return { ok: true, 描述: batchText }
    }
    singleCalls += 1
    return { ok: true, 描述: '[图类:照片] 逐图回退得到的描述' }
  }
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const out = await 描述图片明细们([
    { path: p1, wxKind: 'image' },
    { path: p2, wxKind: 'image' },
  ], cfg, () => {}, { hostVision })

  assert.equal(batchCalls, 1)
  assert.equal(singleCalls, 2, '批识解析失败后应逐图重看两张')
  assert.equal(out.length, 2)
  for (const item of out) {
    assert.equal(item.ok, true)
    assert.equal(item.desc, '逐图回退得到的描述')
    assert.equal(item.category, 'photo')
    assert.equal(item.engine, 'host')
  }
  flushVisionCacheSync()
  const disk = JSON.parse(readFileSync(cacheFile, 'utf8'))
  for (const p of [p1, p2]) {
    const h = createHash('sha256').update(readFileSync(p)).digest('hex')
    assert.equal(disk[`${h}|image`].描述, '[图类:照片] 逐图回退得到的描述')
    assert.notEqual(disk[`${h}|image`].描述, batchText)
  }
  _resetVisionCacheForTest()
})

test('描述图片明细们：单张普通图片不触发批识，保持原有单图提示与 image 缓存语义', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()

  const calls = []
  const hostVision = async (params) => {
    calls.push(params)
    return { ok: true, 描述: '[图类:截图] 单图截图描述' }
  }
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const out = await 描述图片明细们([{ path: p, wxKind: 'image' }], cfg, () => {}, { hostVision })

  assert.equal(calls.length, 1)
  assert.equal(Array.isArray(calls[0].images), false)
  assert.match(calls[0].prompt, /这是微信聊天里对方发来的图片/)
  assert.doesNotMatch(calls[0].prompt, /第1张/)
  assert.equal(out.length, 1)
  assert.equal(out[0].ok, true)
  assert.equal(out[0].desc, '单图截图描述')
  assert.equal(out[0].category, 'screenshot')
  flushVisionCacheSync()
  const h = createHash('sha256').update(readFileSync(p)).digest('hex')
  const disk = JSON.parse(readFileSync(cacheFile, 'utf8'))
  assert.equal(disk[`${h}|image`].描述, '[图类:截图] 单图截图描述')
  _resetVisionCacheForTest()
})

test('host_llm.js：callHostLlmVision 多图批识只发一次请求、携带全部图片附件且放宽描述截断', async () => {
  const saved = []
  const streams = []
  const fakeCtx = {
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek-account-platform', model: 'deepseek-reasoner' }),
    },
    get(name) {
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'deepseek-account-platform', name: 'DeepSeek 账号' }],
          listModels: async () => [
            { id: 'deepseek-reasoner', name: 'Reasoner', inputModalities: ['text'] },
            { id: 'deepseek-flash', name: 'Flash', inputModalities: ['text', 'image'] },
          ],
          resolveModelInfo: async (_p, m) => ({
            inputModalities: m === 'deepseek-flash' ? ['text', 'image'] : ['text'],
          }),
          resolveCallConfig: async (cfg) => ({ ...cfg, resolved: true }),
          prepareCall: async (base) => ({
            stream: async function* (params) {
              streams.push({ base, params })
              yield { type: 'text-delta', text: reply }
              yield { type: 'finish', reason: { kind: 'stop' } }
            },
          }),
        }
      }
      if (name === 'attachments') {
        return {
          saveImage: async (img) => {
            saved.push(img)
            return { attachmentId: `att-${saved.length}`, mediaType: img.mediaType }
          },
        }
      }
      return undefined
    },
  }
  const reply = `第1张：[图类:截图] ${'甲'.repeat(120)}；第2张：[图类:照片] ${'乙'.repeat(120)}`
  const r = await callHostLlmVision(fakeCtx, {}, {
    images: [
      { dataBuf: Buffer.from([0xff, 0xd8, 0xff, 1]), mime: 'image/jpeg', fileName: 'a.jpg' },
      { dataBuf: Buffer.from([0xff, 0xd8, 0xff, 2, 3]), mime: 'image/jpeg', fileName: 'b.jpg' },
    ],
    prompt: '按第N张逐张描述',
  })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(saved.length, 2)
  assert.equal(saved[0].name, 'a.jpg')
  assert.equal(saved[1].name, 'b.jpg')
  assert.equal(saved[0].mediaType, 'image/jpeg')
  assert.equal(streams.length, 1, '多图应只发一次模型请求')
  const content = streams[0].params.messages[0].content
  assert.equal(content[0].type, 'text')
  assert.equal(content[0].text, '按第N张逐张描述')
  assert.equal(content.filter((x) => x.type === 'image').length, 2)
  assert.ok(streams[0].base.maxTokens >= 1200)
  assert.equal(r.描述, reply)
  assert.ok(r.描述.length > 180, '多图批识结果不应被单图 180 字截断')
})

test('看图详情：同 SHA256 先 sticker 后 image 不跨场景污染，image 独立持久化图类', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }
  let calls = 0
  const prompts = []
  const opts = {
    agyVision: async ({ prompt }) => {
      calls += 1
      prompts.push(prompt)
      if (prompt.includes('表情包')) return { ok: true, 描述: '红方块表情包' }
      return { ok: true, 描述: '[图类:截图] 红方块聊天截图' }
    },
  }
  const dSticker = await 看图详情(p, '表情包', cfg, opts)
  assert.equal(dSticker.场景, 'sticker')
  assert.equal(dSticker.图类, '')
  assert.equal(dSticker.描述, '红方块表情包')

  const dImage = await 看图详情(p, '图片', cfg, opts)
  assert.equal(dImage.缓存, false)
  assert.equal(dImage.场景, 'image')
  assert.equal(dImage.图类, 'screenshot')
  assert.match(dImage.描述, /红方块聊天截图/)
  assert.equal(calls, 2)
  assert.ok(prompts.some((x) => x.includes('这是微信聊天里对方发来的表情包')))
  assert.ok(prompts.some((x) => x.includes('[图类:')))
  flushVisionCacheSync()

  const h = createHash('sha256').update(readFileSync(p)).digest('hex')
  const cacheObj = JSON.parse(readFileSync(join(临时家, 'wechat-vision-cache.json'), 'utf8'))
  assert.equal(cacheObj[`${h}|sticker`].描述, '红方块表情包')
  assert.equal(cacheObj[`${h}|sticker`].图类, '')
  assert.equal(cacheObj[`${h}|image`].描述, '[图类:截图] 红方块聊天截图')
  assert.equal(cacheObj[`${h}|image`].图类, 'screenshot')
  assert.equal(cacheObj[h], undefined)

  // 旧 v2 缓存（即便有 场景=image 但缺 图类）也不得误命中 image 场景
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), JSON.stringify({
    [`${h}|image`]: { 版本: 2, 场景: 'image', 描述: '旧 v2 无图类', 时间: Date.now() },
    [h]: { 版本: 2, 场景: 'image', 描述: '旧哈希键无图类', 时间: Date.now() },
  }), 'utf8')
  _resetVisionCacheForTest()
  let calls2 = 0
  const dAgain = await 看图详情(p, '图片', cfg, {
    agyVision: async () => {
      calls2 += 1
      return { ok: true, 描述: '[图类:照片] 重新识图照片' }
    },
  })
  assert.equal(calls2, 1)
  assert.equal(dAgain.缓存, false)
  assert.equal(dAgain.图类, 'photo')
})

test('看图详情：跨场景单飞严格隔离，sticker 进行中时 image 不复用其 Promise', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), '{}', 'utf8')
  _resetVisionCacheForTest()
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }
  let calls = 0
  let 放行贴纸
  const 贴纸门 = new Promise((resolve) => { 放行贴纸 = resolve })
  const opts = {
    agyVision: async ({ prompt }) => {
      calls += 1
      if (prompt.includes('表情包')) {
        await 贴纸门
        return { ok: true, 描述: '贴纸结果' }
      }
      return { ok: true, 描述: '[图类:插画] 图片结果' }
    },
  }
  const 贴纸任务 = 看图详情(p, '表情包', cfg, opts)
  await new Promise((r) => setTimeout(r, 10))
  const 图片结果 = await 看图详情(p, '图片', cfg, opts)
  assert.equal(图片结果.描述, '[图类:插画] 图片结果')
  assert.equal(图片结果.复用单飞, false)
  assert.equal(图片结果.图类, 'illustration')
  assert.equal(calls, 2)
  放行贴纸()
  const 贴纸结果 = await 贴纸任务
  assert.equal(贴纸结果.描述, '贴纸结果')
  assert.equal(贴纸结果.复用单飞, false)
})

function makeMinimalJpeg(width, height, sofMarker = 0xc0) {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00])
  const sof = Buffer.alloc(19)
  sof[0] = 0xff
  sof[1] = sofMarker
  sof.writeUInt16BE(17, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  sof[9] = 3
  return Buffer.concat([head, sof, Buffer.from([0xff, 0xd9])])
}

test('readJpegDimensions：解析 SOF0~SOF3 尺寸并拒绝坏数据', () => {
  assert.deepEqual(readJpegDimensions(makeMinimalJpeg(640, 480)), { width: 640, height: 480 })
  assert.deepEqual(readJpegDimensions(makeMinimalJpeg(2048, 1024, 0xc2)), { width: 2048, height: 1024 })
  assert.equal(readJpegDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), null)
  assert.equal(readJpegDimensions(Buffer.from('not jpeg')), null)
  assert.equal(readJpegDimensions(null), null)
})

test('准备图片：洁净小 JPEG 走纯 Node 快路径跳过 Python', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-vision-fast-'))
  try {
    const p = join(dir, 'clean.jpg')
    writeFileSync(p, makeMinimalJpeg(800, 600))
    const r = await 准备图片(p, { knownBlank: false })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.path, p)
    assert.equal(r.mime, 'image/jpeg')
    assert.equal(r.临时, '')
    assert.equal(r.源格式, 'JPEG')
    assert.equal(r.转码, false)
    assert.equal(r.空白, false)
    assert.equal(r.帧, 0)
    assert.equal(r.帧数, 1)
    assert.equal(r.拼图, false)
    assert.deepEqual(r.拼图帧, [])
    assert.equal(r.说明, 'node-fastpath')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('看图缓存：内存缓存 O(1) 命中，不再重复读盘', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()
  let calls = 0
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const d1 = await 看图详情(p, '图片', cfg, {
    hostVision: async () => {
      calls += 1
      return { ok: true, 描述: '内存缓存描述' }
    },
  })
  assert.equal(d1.缓存, false)
  flushVisionCacheSync()
  // 直接篡改磁盘缓存为 {}，但不调用 reset：仍应直接命中进程内缓存，不再调模型
  writeFileSync(cacheFile, '{}', 'utf8')
  const d2 = await 看图详情(p, '图片', cfg, {
    hostVision: async () => {
      calls += 1
      return { ok: true, 描述: '不应调用' }
    },
  })
  assert.equal(d2.缓存, true)
  assert.equal(d2.描述, '内存缓存描述')
  assert.equal(calls, 1)
  _resetVisionCacheForTest()
})

test('看图缓存：500ms 防抖落盘并支持 flushVisionCacheSync 立即刷盘', { skip: !有Python }, async () => {
  makeFixtures()
  const p1 = join(夹具, 'a.webp')
  const p2 = join(夹具, 'fade.gif')
  const p3 = join(夹具, 'big.png')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()
  let calls = 0
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }
  const opts = {
    agyVision: async () => {
      calls += 1
      return { ok: true, 描述: '防抖测试描述' }
    },
  }
  await 看图详情(p1, '表情包', cfg, opts)
  // 写入后立即读盘：仍为空表，尚未落盘
  assert.deepEqual(JSON.parse(readFileSync(cacheFile, 'utf8')), {})
  await 看图详情(p2, '表情包', cfg, opts)
  assert.equal(calls, 2)
  // 等待超过防抖窗口，定时器自动落盘
  await new Promise((r) => setTimeout(r, 650))
  const disk = JSON.parse(readFileSync(cacheFile, 'utf8'))
  const h1 = createHash('sha256').update(readFileSync(p1)).digest('hex')
  const h2 = createHash('sha256').update(readFileSync(p2)).digest('hex')
  assert.ok(disk[`${h1}|sticker`] && disk[`${h1}|sticker`].描述)
  assert.ok(disk[`${h2}|sticker`] && disk[`${h2}|sticker`].描述)
  // 再写一张后立即 flushVisionCacheSync，无需等待
  await 看图详情(p3, '表情包', cfg, opts)
  flushVisionCacheSync()
  const disk2 = JSON.parse(readFileSync(cacheFile, 'utf8'))
  const h3 = createHash('sha256').update(readFileSync(p3)).digest('hex')
  assert.ok(disk2[`${h3}|sticker`] && disk2[`${h3}|sticker`].描述)
  _resetVisionCacheForTest()
})

test('缓存单向复用：sticker 复用 image 缓存并剥 [图类:...]，image 绝不复用 sticker', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }
  let calls = 0
  const opts = {
    agyVision: async ({ prompt }) => {
      calls += 1
      return {
        ok: true,
        描述: prompt.includes('[图类:') ? '[图类:截图] 聊天窗口报错截图' : '贴纸描述',
      }
    },
  }
  const dImg = await 看图详情(p, '图片', cfg, opts)
  assert.equal(dImg.描述, '[图类:截图] 聊天窗口报错截图')
  const dSticker = await 看图详情(p, '表情包', cfg, opts)
  assert.equal(calls, 1)
  assert.equal(dSticker.缓存, true)
  assert.equal(dSticker.场景, 'sticker')
  assert.equal(dSticker.图类, '')
  assert.equal(dSticker.描述, '聊天窗口报错截图')
  assert.doesNotMatch(dSticker.描述, /图类/)

  // 反向：清空缓存后先 sticker 再 image，image 必须重新识图
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()
  calls = 0
  const s1 = await 看图详情(p, '表情包', cfg, opts)
  assert.equal(s1.描述, '贴纸描述')
  assert.equal(calls, 1)
  const i1 = await 看图详情(p, '图片', cfg, opts)
  assert.equal(calls, 2)
  assert.equal(i1.缓存, false)
  assert.equal(i1.描述, '[图类:截图] 聊天窗口报错截图')
  _resetVisionCacheForTest()
})

test('单飞单向复用：sticker 复用进行中的 image 任务并剥 [图类:...]', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }
  let calls = 0
  let 放行
  const 门 = new Promise((resolve) => { 放行 = resolve })
  let 已开始
  const 开始 = new Promise((resolve) => { 已开始 = resolve })
  const opts = {
    agyVision: async () => {
      calls += 1
      已开始()
      await 门
      return { ok: true, 描述: '[图类:照片] 一张实拍照片' }
    },
  }
  const imgTask = 看图详情(p, '图片', cfg, opts)
  await 开始
  const stickerTask = 看图详情(p, '表情包', cfg, opts)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(calls, 1)
  放行()
  const [dImg, dSticker] = await Promise.all([imgTask, stickerTask])
  assert.equal(dImg.描述, '[图类:照片] 一张实拍照片')
  assert.equal(dSticker.复用单飞, true)
  assert.equal(dSticker.描述, '一张实拍照片')
  assert.equal(dSticker.场景, 'sticker')
  assert.equal(dSticker.图类, '')
  _resetVisionCacheForTest()
})

test('准备图片：极窄 JPEG（高度 27）绕开快路径并补齐至最小边 >= 32', { skip: !有Python }, async () => {
  const narrowJpg = join(夹具, 'narrow_27.jpg')
  py(`
import sys
from PIL import Image, ImageDraw
im = Image.new('RGB', (470, 27), (245, 245, 245))
ImageDraw.Draw(im).rectangle((12, 5, 458, 22), fill=(30, 90, 200))
im.save(sys.argv[1], 'JPEG', quality=90)
`, [narrowJpg])
  const r = await 准备图片(narrowJpg, { knownBlank: false })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.转码, true)
  assert.notEqual(r.说明, 'node-fastpath')
  const dims = readJpegDimensions(readFileSync(r.path))
  assert.ok(dims && dims.width >= 32 && dims.height >= 32, JSON.stringify(dims))
  if (r.临时) rmSync(r.临时, { recursive: true, force: true })
})

test('看图详情：bypassCache/customPrompt 跳过缓存查写且不覆写常规聊天缓存', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'a.webp')
  const cacheFile = join(临时家, 'wechat-vision-cache.json')
  writeFileSync(cacheFile, '{}', 'utf8')
  _resetVisionCacheForTest()
  const cfg = { 看图: true, 反重力看图: false, 视觉走宿主账号: true }
  const prompts = []
  let calls = 0

  // 1) 常规调用写入聊天缓存
  const normal = await 看图详情(p, '表情包', cfg, {
    hostVision: async ({ prompt }) => {
      calls += 1
      prompts.push(prompt)
      return { ok: true, 描述: '常规聊天描述' }
    },
  })
  assert.equal(normal.缓存, false)
  flushVisionCacheSync()

  // 2) customPrompt（隐式 bypassCache）：绕过缓存、覆盖默认 Prompt、不覆写缓存
  const custom = await 看图详情(p, '表情包', cfg, {
    customPrompt: '请直接输出表情包打标 JSON',
    hostVision: async ({ prompt }) => {
      calls += 1
      prompts.push(prompt)
      return { ok: true, 描述: '{"tag":"happy"}' }
    },
  })
  assert.equal(custom.缓存, false)
  assert.equal(custom.描述, '{"tag":"happy"}')
  assert.match(prompts.at(-1), /请直接输出表情包打标 JSON/)
  assert.doesNotMatch(prompts.at(-1), /这是微信聊天里对方发来的表情包/)
  assert.equal(calls, 2)

  // 3) 显式 bypassCache：同样绕过缓存并跳过写缓存
  const bypassed = await 看图详情(p, '表情包', cfg, {
    bypassCache: true,
    hostVision: async ({ prompt }) => {
      calls += 1
      prompts.push(prompt)
      return { ok: true, 描述: '绕过缓存的新描述' }
    },
  })
  assert.equal(bypassed.缓存, false)
  assert.equal(bypassed.描述, '绕过缓存的新描述')
  assert.equal(calls, 3)

  // 4) 常规调用仍命中旧缓存，确认 bypass 调用未污染/覆写聊天缓存
  const again = await 看图详情(p, '表情包', cfg, {
    hostVision: async () => {
      calls += 1
      return { ok: true, 描述: '不应再次调用' }
    },
  })
  assert.equal(again.缓存, true)
  assert.equal(again.描述, '常规聊天描述')
  assert.equal(calls, 3)
  const h = createHash('sha256').update(readFileSync(p)).digest('hex')
  const cacheObj = JSON.parse(readFileSync(cacheFile, 'utf8'))
  assert.equal(cacheObj[`${h}|sticker`].描述, '常规聊天描述')
  _resetVisionCacheForTest()
})
