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
const { 检测图片类型, 准备图片, 看图详情, 描述图片们, 预热图片们, buildVisionPrompt } = await import('../lib/vision.js')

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

test('看图详情：v2 缓存自动淘汰旧 v1 缓存，agyVision 优先且失败无缝回落 hostVision', { skip: !有Python }, async () => {
  makeFixtures()
  const p = join(夹具, 'big.png')
  const buf = readFileSync(p)
  const hash = createHash('sha256').update(buf).digest('hex')
  // 写入旧版 v1 缓存（无 版本 字段）：必须被 v2 淘汰并重新识图
  writeFileSync(join(临时家, 'wechat-vision-cache.json'), JSON.stringify({
    [hash]: { 描述: '旧版看歪的缓存描述', 时间: Date.now() },
  }), 'utf8')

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

  let calls = 0
  const opts = {
    agyVision: async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 120))
      return { ok: true, 描述: '红色方块表情包' }
    },
  }
  const cfg = { 看图: true, 反重力看图: true, 视觉走宿主账号: false }

  // 先发起预热，20ms 后（尚未落盘缓存）并发触发看图详情（且场景名不同以验证纯哈希单飞）
  const pWarm = 预热图片们([p], '表情包', cfg, null, opts)
  await new Promise((r) => setTimeout(r, 20))
  const dJoin = await 看图详情(p, '图片', cfg, opts)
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

  assert.equal(maxActive, 2, '应实际达到 2 路并发')

  // 3 张图都必须完整落入 wechat-vision-cache.json（不因并发写缓存覆盖丢失），
  // 且输出顺序必须与 files[0], files[1], files[2] 各自写入缓存的描述 100% 一致
  const cacheObj = JSON.parse(readFileSync(join(临时家, 'wechat-vision-cache.json'), 'utf8'))
  const expected = files.map((f, idx) => {
    const h = createHash('sha256').update(readFileSync(f)).digest('hex')
    assert.ok(cacheObj[h] && cacheObj[h].描述, `缓存缺失 ${f}`)
    return `第${idx + 1}张：${cacheObj[h].描述}`
  }).join('；')
  assert.equal(out, expected)
})
