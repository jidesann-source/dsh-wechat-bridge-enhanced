// W3-A 深度审计回归单测：DN-04 / DN-09(http_routes) / DN-10
// 跑法：node --test tests/test_deep_audit_w3a.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deep-audit-w3a-'))
process.env.DSH_HOME = 临时家
for (const k of [
  'DSH_WECHAT_BRIDGE_HOST_LOG_FILE', 'DSH_WECHAT_BRIDGE_LOG_FILE',
  'DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE', 'DSH_WECHAT_BRIDGE_PY_EVENTS_FILE',
]) delete process.env[k]

globalThis.__w3aVision = { calls: [] }
const fakeVisionSource = `
export async function 准备图片(src) { return { ok: true, path: src } }
export async function 看图详情() { return { 描述: 'w3a 描述', 引擎: 'mock' } }
export async function 描述图片们(paths) {
  const c = globalThis.__w3aVision || {}
  if (Array.isArray(c.calls)) c.calls.push(...paths)
  return 'w3a描述'
}
export async function 预热图片们() { return { ok: true } }
`
const fakeVisionUrl = `data:text/javascript;base64,${Buffer.from(fakeVisionSource, 'utf8').toString('base64')}`
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = String(context.parentURL || '').replace(/\\/g, '/')
    if (
      specifier === '../vision.js'
      && (parent.includes('/lib/host/http_routes.js') || parent.includes('/lib/host/meme_workbench_service.js'))
    ) {
      return { url: fakeVisionUrl, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const constants = await import('../lib/host/constants.js')
const { registerHttpRoutes } = await import('../lib/host/http_routes.js')
const { buildDiagnosticBundle } = await import('../lib/host_logger.js')

const 路由前缀 = constants.路由前缀
const 测试令牌 = 'w3a-audit-token'
const 授权头 = { 'x-bridge-token': 测试令牌, 'content-type': 'application/json' }

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x11, 0x22, 0x33])
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const GIF_BYTES = Buffer.from('GIF89a' + 'xxxx', 'ascii')
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP', 'ascii'), Buffer.from('VP8 ')])
const BMP_BYTES = Buffer.from([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00])

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
}

const 受管图 = path.join(constants.入站图目录, 'ok.png')
writeFile(受管图, PNG_BYTES)
const 画图成图 = path.join(constants.出站画图目录, 'draw-ok.png')
writeFile(画图成图, PNG_BYTES)

// 受管目录外的真实图片文件（用于验证白名单拒绝）
const 外部目录 = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-secret-'))
const 外部图片 = path.join(外部目录, 'secret.png')
writeFile(外部图片, PNG_BYTES)

let 静态图返回路径 = 画图成图
const 压队列记录 = []
const 转入记录 = []
const 确保图库记录 = []
const 重复检查记录 = []
const 入库记录 = []
const 重标记录 = []
const visionCalls = globalThis.__w3aVision.calls
let 自管设置 = { version: 1, enabledPacks: ['dsh-meme-user'] }
let 重打标实现 = async () => ({ ok: true, after: { tag: 'happy', caption: '开心', keywords: '开心', ocrText: '' } })

const rt = {
  ctx: {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) {
      const d = fn()
      return () => { if (typeof d === 'function') d() }
    },
    on() { return () => {} },
    timer: { setInterval() { return () => {} }, setTimeout() { return () => {} } },
    webServer: {
      getOrigin() { return 'http://127.0.0.1:18080' },
      register() { return () => {} },
    },
  },
  log: {
    info() {}, warn() {}, error() {},
    query({ source } = {}) {
      if (source === 'errors') return { items: [], totalMatched: 0, hasMore: false }
      if (source === 'host' || source === 'bridge') {
        return {
          items: [{ raw: '⚠ 诊断聊天日志 「这是一段必须被掩码的绝密聊天正文」' }],
          totalMatched: 1,
          hasMore: false,
        }
      }
      return { items: [], totalMatched: 0, hasMore: false }
    },
    getSummary() { return { 日志级别: 'INFO' } },
    buildTraceTimeline() { return { ok: true, items: [] } },
  },
  outbox: [],
  交付记录: new Map(),
  人设表情表缓存: new Map(),
  群聊精简名单: new Set(),
  聊天码: new Map(),
  装: {},
  读配置: () => ({
    令牌: 测试令牌,
    主人: [],
    绑定: [],
    人设列表: [],
    偷图模式: 'auto',
    偷图每日上限: 0,
  }),
  记账: () => {},
  宿主看图选项: () => ({}),
  压队列: (item) => { 压队列记录.push(item); return [item] },
  新id: (() => { let n = 0; return () => `w3a_${++n}` })(),
  猜群聊: () => false,
  聊天到会话: () => '',
  摘表情标记: (text) => ({ 文本: String(text || ''), 图: [] }),
  摘贴纸引用: (text) => ({ 文本: String(text || ''), 图: [] }),
  转入消息: async (msg) => { 转入记录.push(msg); return { ok: true, 收到文本: msg.text } },
  大事件记忆根: () => path.join(临时家, 'memory', 'groups'),
  安全群名文件: (s) => String(s || '').replace(/[\\/:"*?<>|]/g, '_').replace(/\.\.+/g, '_').trim() || 'group',
  列出群大事件: () => [],
  读大事件状态: () => ({ ok: true }),
  安全写文本: (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, String(text), 'utf8')
    return true
  },
  读取工作台静态图: (scope, opts = {}) => {
    if (opts.relPath === 'memes/missing.png' || opts.fileName === 'missing.png') return null
    if (!静态图返回路径) return null
    return { fp: 静态图返回路径, mime: 'image/png', scope }
  },
  确保自管图库目录: (id, name) => {
    确保图库记录.push(String(id))
    const packRoot = path.join(constants.自管表情库目录, String(id))
    fs.mkdirSync(packRoot, { recursive: true })
    return { packRoot, id, name }
  },
  读自管表情设置: () => 自管设置,
  写自管表情设置: (patch) => {
    自管设置 = { ...自管设置, ...(patch || {}) }
    return 自管设置
  },
  检查表情包重复与拉黑: async (arg) => {
    重复检查记录.push(arg)
    return { ok: true, duplicate: false }
  },
  偷表情进图库: async (file, meta, opts = {}) => {
    入库记录.push({ file, meta, opts })
    return { ok: true, packId: opts.targetPackId || 'dsh-meme-user', memePath: 'memes/happy/a.png', url: '/u' }
  },
  刷表情表: async () => ({ ok: true }),
  打标单张表情图: async () => ({ tag: 'happy', caption: '开心', keywords: '开心', ocrText: '' }),
  重打标单条表情: async (arg) => {
    重标记录.push(arg)
    return 重打标实现(arg)
  },
}

after(() => {
  globalThis.__w3aVision = { calls: [] }
  try { fs.rmSync(临时家, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(外部目录, { recursive: true, force: true }) } catch {}
})

const 当前路由 = new Map()
rt.ctx.webServer.register = (opts) => {
  当前路由.set(opts.path, opts.handler)
  return () => {}
}
registerHttpRoutes(rt)

async function 调(subpath, { method = 'GET', body, headers = {}, reqHooks } = {}) {
  const 问号位 = subpath.indexOf('?')
  const 路径部分 = 问号位 >= 0 ? subpath.slice(0, 问号位) : subpath
  const handler = 当前路由.get(`${路由前缀}${路径部分}`)
  assert.ok(handler, `路由未注册: ${路由前缀}${路径部分}`)
  const resHeaders = {}
  let raw = null
  const listeners = new Map()
  const res = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    setHeader(k, v) { resHeaders[String(k).toLowerCase()] = String(v) },
    end(chunk) {
      raw = chunk === undefined ? null : chunk
      this.headersSent = true
      this.writableEnded = true
      return true
    },
    on(ev, cb) {
      if (!listeners.has(`res:${ev}`)) listeners.set(`res:${ev}`, [])
      listeners.get(`res:${ev}`).push(cb)
    },
    off(ev, cb) {
      const arr = listeners.get(`res:${ev}`) || []
      const i = arr.indexOf(cb)
      if (i >= 0) arr.splice(i, 1)
    },
    emit(ev) {
      for (const cb of [...(listeners.get(`res:${ev}`) || [])]) cb()
    },
  }
  const req = {
    url: `${路由前缀}${subpath}`,
    method,
    headers: { host: '127.0.0.1:18080', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    ...(body !== undefined ? { _dshParsedBody: body } : {}),
    async *[Symbol.asyncIterator]() {},
    on(ev, cb) {
      if (!listeners.has(`req:${ev}`)) listeners.set(`req:${ev}`, [])
      listeners.get(`req:${ev}`).push(cb)
    },
    off(ev, cb) {
      const arr = listeners.get(`req:${ev}`) || []
      const i = arr.indexOf(cb)
      if (i >= 0) arr.splice(i, 1)
    },
    emit(ev) {
      for (const cb of [...(listeners.get(`req:${ev}`) || [])]) cb()
    },
    listeners,
  }
  if (typeof reqHooks === 'function') reqHooks(req, res)
  await handler(req, res)
  let json = null
  if (String(resHeaders['content-type'] || '').includes('application/json') && raw != null) {
    try { json = JSON.parse(String(raw)) } catch {}
  }
  return { statusCode: res.statusCode, headers: resHeaders, body: raw, json, req, res }
}

function createPackDb(packId, paths) {
  const packRoot = path.join(constants.自管表情库目录, packId)
  fs.mkdirSync(packRoot, { recursive: true })
  const db = new DatabaseSync(path.join(packRoot, 'index.db'))
  try {
    db.exec(
      'CREATE TABLE memes (path TEXT PRIMARY KEY, tag TEXT, file_name TEXT, caption TEXT, keywords TEXT, '
      + 'mtime REAL, captioned_at REAL, ocr_text TEXT, source TEXT, updated_at REAL, quality_flag TEXT)',
    )
    const ins = db.prepare(
      'INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    for (const rel of paths) {
      ins.run(rel, 'wechat', path.basename(rel), '', '', 1, null, '', 'local', 0, '')
    }
  } finally {
    db.close()
  }
}

// ---------- DN-04：受管媒体白名单本地图片路径校验 ----------

test('DN-04：/send、/test-inbound、/vision-test 仅接受受管媒体目录内的真实图片，拒绝系统盘与穿越路径', async () => {
  压队列记录.length = 0
  const okSend = await 调('/send', {
    method: 'POST',
    headers: 授权头,
    body: { 聊天: '测试好友', 文本: '看图', 图片: [受管图] },
  })
  assert.equal(okSend.statusCode, 200)
  assert.equal(okSend.json.ok, true)
  assert.equal(压队列记录.length, 1)
  assert.deepEqual(压队列记录[0].images, [fs.realpathSync(受管图)])

  const badSend = await 调('/send', {
    method: 'POST',
    headers: 授权头,
    body: { 聊天: '测试好友', 文本: '看图', 图片: [外部图片] },
  })
  assert.equal(badSend.statusCode, 400)
  assert.equal(badSend.json.ok, false)
  assert.equal(badSend.headers['x-content-type-options'], 'nosniff')
  assert.equal(压队列记录.length, 1, '非法路径不得入队')

  const traversal = await 调('/send', {
    method: 'POST',
    headers: 授权头,
    body: { 聊天: '测试好友', 文本: '看图', 图片: [path.join(constants.入站图目录, '..', '..', 'wechat-bridge-config.json')] },
  })
  assert.equal(traversal.statusCode, 400)

  const systemPath = await 调('/send', {
    method: 'POST',
    headers: 授权头,
    body: { 聊天: '测试好友', 文本: '看图', 图片: ['C:\\Windows\\win.ini'] },
  })
  assert.equal(systemPath.statusCode, 400)

  转入记录.length = 0
  const okInbound = await 调('/test-inbound', {
    method: 'POST',
    headers: 授权头,
    body: { text: '测试', 聊天: '测试', 图片: [受管图], 图片类型: '图片' },
  })
  assert.equal(okInbound.statusCode, 200)
  assert.equal(okInbound.json.ok, true)
  assert.equal(转入记录.length, 1)
  assert.deepEqual(转入记录[0].图片, [fs.realpathSync(受管图)])

  const badInbound = await 调('/test-inbound', {
    method: 'POST',
    headers: 授权头,
    body: { text: '测试', 聊天: '测试', 图片: [外部图片] },
  })
  assert.equal(badInbound.statusCode, 400)
  assert.equal(badInbound.json.ok, false)
  assert.equal(转入记录.length, 1)

  visionCalls.length = 0
  const okVision = await 调('/vision-test', {
    method: 'POST',
    headers: 授权头,
    body: { 图片: [受管图], 类型: '图片' },
  })
  assert.equal(okVision.statusCode, 200)
  assert.equal(okVision.json.ok, true)
  assert.deepEqual(visionCalls, [fs.realpathSync(受管图)])

  const badVision = await 调('/vision-test', {
    method: 'POST',
    headers: 授权头,
    body: { 图片: [外部图片] },
  })
  assert.equal(badVision.statusCode, 400)
  assert.equal(badVision.json.ok, false)
  assert.equal(visionCalls.length, 1, '非法路径不得调用视觉模型')

  // 系统 tmpdir 下桥接生成前缀的临时图片仍应允许。
  const tmpBridge = path.join(os.tmpdir(), `wxbridge_w3a_${Date.now()}.png`)
  writeFile(tmpBridge, PNG_BYTES)
  try {
    const tmpSend = await 调('/send', {
      method: 'POST',
      headers: 授权头,
      body: { 聊天: '测试好友', 文本: '临时图', 图片: [tmpBridge] },
    })
    assert.equal(tmpSend.statusCode, 200, JSON.stringify(tmpSend.json))
  } finally {
    try { fs.unlinkSync(tmpBridge) } catch {}
  }
})

// ---------- DN-09：待审贴纸与工作台静态图真实路径/普通文件/20MB/nosniff ----------

test('DN-09：/pending-sticker-file 防穿越/目录/超大文件/500 强状态码与 nosniff', async () => {
  const pendingDir = constants.待审贴纸目录
  fs.mkdirSync(pendingDir, { recursive: true })
  const goodName = '0123456789abcdef0123456789abcdef.png'
  writeFile(path.join(pendingDir, goodName), PNG_BYTES)

  const 读头 = { 'x-bridge-token': 测试令牌 }
  const ok = await 调(`/pending-sticker-file?name=${goodName}`, { headers: 读头 })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['content-type'], 'image/png')
  assert.equal(ok.headers['x-content-type-options'], 'nosniff')
  assert.deepEqual(ok.body, PNG_BYTES)

  const dirName = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'
  fs.mkdirSync(path.join(pendingDir, dirName), { recursive: true })
  const dirResp = await 调(`/pending-sticker-file?name=${dirName}`, { headers: 读头 })
  assert.equal(dirResp.statusCode, 400)
  assert.equal(dirResp.json.ok, false)

  const bigName = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png'
  const bigPath = path.join(pendingDir, bigName)
  writeFile(bigPath, Buffer.alloc(1))
  fs.truncateSync(bigPath, 20 * 1024 * 1024 + 1)
  const bigResp = await 调(`/pending-sticker-file?name=${bigName}`, { headers: 读头 })
  assert.equal(bigResp.statusCode, 413)
  assert.equal(bigResp.json.ok, false)

  // 符号链接逃逸（Windows 无权限创建时跳过该断言，不误判环境）
  const linkName = 'cccccccccccccccccccccccccccccccc.png'
  const linkPath = path.join(pendingDir, linkName)
  try {
    fs.symlinkSync(外部图片, linkPath, 'file')
    const linkResp = await 调(`/pending-sticker-file?name=${linkName}`, { headers: 读头 })
    assert.notEqual(linkResp.statusCode, 200)
    assert.equal(linkResp.json.ok, false)
  } catch (error) {
    // EPERM / EACCES：当前环境不允许创建 symlink
  } finally {
    try { fs.unlinkSync(linkPath) } catch {}
  }

  const src = fs.readFileSync(path.join(ROOT, 'lib', 'host', 'http_routes.js'), 'utf8')
  const pendingBlock = src.slice(
    src.indexOf('路线(`${路由前缀}/pending-sticker-file`'),
    src.indexOf('路线(`${路由前缀}/stolen-stickers/pending/approve`'),
  )
  assert.match(pendingBlock, /catch\s*\(error\)\s*\{[\s\S]{0,120}res\.statusCode = 500/)
  assert.match(pendingBlock, /x-content-type-options['"],\s*'nosniff'/)
})

test('DN-09：响应工作台静态图校验真实路径/普通文件/20MB 且附带 nosniff', async () => {
  静态图返回路径 = 画图成图
  const ok = await 调('/draw/file?scope=outbound&name=draw-ok.png', { headers: 授权头 })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['x-content-type-options'], 'nosniff')
  assert.equal(ok.headers['content-type'], 'image/png')
  assert.deepEqual(ok.body, PNG_BYTES)

  静态图返回路径 = 外部图片
  const outside = await 调('/draw/file?scope=outbound&name=draw-ok.png', { headers: 授权头 })
  assert.equal(outside.statusCode, 404)
  assert.equal(outside.json.ok, false)

  const dirPath = path.join(constants.出站画图目录, 'dir-as-image.png')
  fs.mkdirSync(dirPath, { recursive: true })
  静态图返回路径 = dirPath
  const dirResp = await 调('/draw/file?scope=outbound&name=dir-as-image.png', { headers: 授权头 })
  assert.equal(dirResp.statusCode, 404)

  const bigPath = path.join(constants.出站画图目录, 'big-static.png')
  writeFile(bigPath, Buffer.alloc(1))
  fs.truncateSync(bigPath, 20 * 1024 * 1024 + 1)
  静态图返回路径 = bigPath
  const bigResp = await 调('/draw/file?scope=outbound&name=big-static.png', { headers: 授权头 })
  assert.equal(bigResp.statusCode, 404)

  // symlink 逃逸：链接建在受管目录内，目标在受管目录外
  const linkPath = path.join(constants.出站画图目录, 'escape-link.png')
  try {
    fs.symlinkSync(外部图片, linkPath, 'file')
    静态图返回路径 = linkPath
    const linkResp = await 调('/draw/file?scope=outbound&name=escape-link.png', { headers: 授权头 })
    assert.equal(linkResp.statusCode, 404)
  } catch (error) {
    // 环境不允许 symlink 时跳过
  } finally {
    try { fs.unlinkSync(linkPath) } catch {}
    静态图返回路径 = 画图成图
  }
})

// ---------- DN-10：诊断包强制脱敏 / import-one / retag-pack / digests ----------

test('DN-10：诊断包与 buildDiagnosticBundle 无视 maskChatText:false 强制掩码聊天正文', async () => {
  const secret = '这是一段必须被掩码的绝密聊天正文'
  const bundle = buildDiagnosticBundle({
    logger: rt.log,
    config: { 令牌: 测试令牌 },
    maskChatText: false,
    format: 'json',
  })
  assert.equal(bundle.ok, true)
  assert.equal(bundle.content.includes(secret), false)
  assert.match(bundle.content, /这是…\(len=\d+\)/)

  const routeResp = await 调('/diagnostics/bundle', {
    method: 'POST',
    headers: 授权头,
    body: { format: 'json', lines: 50, maskChatText: false },
  })
  assert.equal(routeResp.statusCode, 200)
  assert.equal(routeResp.json.ok, true)
  assert.equal(String(routeResp.json.content).includes(secret), false)
  assert.equal(String(routeResp.json.content).includes(测试令牌), false)
})

test('DN-10：/memes/import-one 校验真实图片魔数、限制未登记 packId、临时文件 finally 清理', async () => {
  确保图库记录.length = 0
  重复检查记录.length = 0
  入库记录.length = 0
  const tmpImportDir = constants.临时导入目录

  const fakeScript = Buffer.from('#!/bin/sh\necho hacked\n', 'utf8')
  const bad = await 调('/memes/import-one', {
    method: 'POST',
    headers: 授权头,
    body: { fileName: 'evil.png', dataBase64: fakeScript.toString('base64'), packId: 'dsh-meme-user', autoTag: false },
  })
  assert.equal(bad.json.ok, false)
  assert.match(String(bad.json.说), /不是受支持的图片格式|图片/)
  assert.equal(入库记录.length, 0)
  assert.equal(重复检查记录.length, 0)
  assert.deepEqual(fs.existsSync(tmpImportDir) ? fs.readdirSync(tmpImportDir) : [], [])

  const unknownPack = await 调('/memes/import-one', {
    method: 'POST',
    headers: 授权头,
    body: { fileName: 'ok.png', dataBase64: PNG_BYTES.toString('base64'), packId: 'evil-new-pack', autoTag: false },
  })
  assert.equal(unknownPack.json.ok, false)
  assert.match(String(unknownPack.json.说), /不存在或未登记/)
  assert.equal(确保图库记录.includes('evil-new-pack'), false, '不得为未登记 packId 静默建目录')

  const magics = [
    ['ok.png', PNG_BYTES],
    ['ok.jpg', JPEG_BYTES],
    ['ok.gif', GIF_BYTES],
    ['ok.webp', WEBP_BYTES],
    ['ok.bmp', BMP_BYTES],
  ]
  for (const [fileName, bytes] of magics) {
    const r = await 调('/memes/import-one', {
      method: 'POST',
      headers: 授权头,
      body: { fileName, dataBase64: bytes.toString('base64'), packId: 'dsh-meme-user', autoTag: false },
    })
    assert.equal(r.json.ok, true, `${fileName}: ${JSON.stringify(r.json)}`)
  }
  assert.equal(入库记录.length, magics.length)
  assert.deepEqual(fs.existsSync(tmpImportDir) ? fs.readdirSync(tmpImportDir) : [], [], '临时导入文件必须清理')

  // 显式已登记包允许落盘
  自管设置 = { version: 1, enabledPacks: ['dsh-meme-user', 'registered-pack'] }
  const registered = await 调('/memes/import-one', {
    method: 'POST',
    headers: 授权头,
    body: { fileName: 'ok.png', dataBase64: PNG_BYTES.toString('base64'), packId: 'registered-pack', autoTag: false },
  })
  assert.equal(registered.json.ok, true, JSON.stringify(registered.json))
  assert.equal(确保图库记录.includes('registered-pack'), true)
  自管设置 = { version: 1, enabledPacks: ['dsh-meme-user'] }

  const src = fs.readFileSync(path.join(ROOT, 'lib', 'host', 'http_routes.js'), 'utf8')
  const importBlock = src.slice(
    src.indexOf('路线(`${路由前缀}/memes/import-one`'),
    src.indexOf('路线(`${路由前缀}/memes/retag-pack`'),
  )
  const writeIdx = importBlock.indexOf('writeFileSync(tmpPath, buf)')
  const tryIdx = importBlock.lastIndexOf('try {', writeIdx)
  const finallyIdx = importBlock.indexOf('finally {', writeIdx)
  assert.ok(writeIdx > tryIdx && finallyIdx > writeIdx, 'writeFileSync 必须在 try/finally 内')
})

test('DN-10：/memes/retag-pack 整段走 withPackRetagLock 互斥；客户端断开立即中止循环', async () => {
  const packId = 'w3a-lock-pack'
  createPackDb(packId, ['memes/happy/a.png', 'memes/sad/b.png'])
  重标记录.length = 0

  let releaseGate = null
  const gate = new Promise((resolve) => { releaseGate = resolve })
  let startedResolve = null
  const started = new Promise((resolve) => { startedResolve = resolve })
  重打标实现 = async () => {
    startedResolve()
    await gate
    return { ok: true, after: { tag: 'happy', caption: '开心', keywords: '开心', ocrText: '' } }
  }

  const p1 = 调('/memes/retag-pack', {
    method: 'POST',
    headers: 授权头,
    body: { packId, mode: 'force', limit: 10 },
  })
  await started
  const second = await 调('/memes/retag-pack', {
    method: 'POST',
    headers: 授权头,
    body: { packId, mode: 'force', limit: 10 },
  })
  assert.equal(second.statusCode, 200)
  assert.equal(second.json.ok, false)
  assert.match(String(second.json.说 || second.json.error || ''), /已有批量重标任务/)
  releaseGate()
  const first = await p1
  assert.equal(first.json.ok, true, JSON.stringify(first.json))
  assert.equal(first.json.updated, 2)
  assert.equal(重标记录.length, 2)

  // 断连中止：3 张图，第一张处理中触发客户端 close，后续不得继续调用视觉/打标。
  const abortPack = 'w3a-abort-pack'
  createPackDb(abortPack, ['memes/happy/a.png', 'memes/sad/b.png', 'memes/like/c.png'])
  重标记录.length = 0
  let activeReq = null
  重打标实现 = async () => {
    if (activeReq) activeReq.emit('close')
    return { ok: true, after: { tag: 'happy', caption: '开心', keywords: '开心', ocrText: '' } }
  }
  const aborted = await 调('/memes/retag-pack', {
    method: 'POST',
    headers: 授权头,
    body: { packId: abortPack, mode: 'force', limit: 10 },
    reqHooks: (req) => { activeReq = req },
  })
  assert.equal(aborted.json.ok, true)
  assert.equal(aborted.json.aborted, true)
  assert.equal(重标记录.length, 1, '断连后应立即停止后续循环，不得继续空烧视觉模型')
  assert.ok(aborted.json.processed < 3)

  重打标实现 = async () => ({ ok: true, after: { tag: 'happy', caption: '开心', keywords: '开心', ocrText: '' } })
})

test('DN-10：/digests delete_date 拦截冒号 ADS、Windows 保留设备名、段尾点/空格且不落未过滤群名文件', async () => {
  const groupRoot = path.join(临时家, 'memory', 'groups')
  fs.mkdirSync(groupRoot, { recursive: true })
  const badCases = [
    { action: 'delete_date', group: '测试群:stream', date: '2026-01-01' },
    { action: 'delete_date', fileKey: 'CON', date: '2026-01-01' },
    { action: 'delete_date', fileKey: 'NUL', date: '2026-01-01' },
    { action: 'delete_date', group: '测试群.', date: '2026-01-01' },
    { action: 'delete_date', group: '测试群 ', date: '2026-01-01' },
    { action: 'delete_date', group: '测试群', fileKey: 'aux', date: '2026-01-01' },
  ]
  const beforeFiles = fs.readdirSync(groupRoot)
  for (const body of badCases) {
    const r = await 调('/digests', { method: 'POST', headers: 授权头, body })
    assert.equal(r.json.ok, false, `${JSON.stringify(body)} 应被拦截`)
    assert.match(String(r.json.说), /不合法/)
  }
  assert.deepEqual(fs.readdirSync(groupRoot), beforeFiles, '被拦截请求不得创建任何文件')

  const okResp = await 调('/digests', {
    method: 'POST',
    headers: 授权头,
    body: { action: 'delete_date', group: '正常群', date: '2026-01-01' },
  })
  assert.equal(okResp.json.ok, true)
  assert.equal(okResp.headers['x-content-type-options'], 'nosniff')
})
