// Batch 3：独立表情包工作台 HTTP 路由与鉴权单测（轻量 mock rt + 模拟 req/res）
//
// 跑法：node --test tests/test_meme_workbench_routes.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-meme-routes-'))
process.env.DSH_HOME = 临时家

const 测试令牌 = 'secret-token-meme-workbench'
const 路由前缀 = '/dsh-wechat-bridge'

// 构造自管表情库测试包（3 条：未打标 / 疑似打歪 / 正常）
const 自管包目录 = path.join(临时家, 'wechat-memes', 'dsh-meme-user')
fs.mkdirSync(自管包目录, { recursive: true })
{
  const db = new DatabaseSync(path.join(自管包目录, 'index.db'))
  db.exec(
    'CREATE TABLE memes ('
    + 'path TEXT PRIMARY KEY, tag TEXT NOT NULL DEFAULT \'wechat\', file_name TEXT NOT NULL DEFAULT \'\', '
    + 'caption TEXT NOT NULL DEFAULT \'\', keywords TEXT NOT NULL DEFAULT \'\', mtime REAL DEFAULT 0, '
    + 'captioned_at REAL, ocr_text TEXT DEFAULT \'\', source TEXT DEFAULT \'local\', '
    + 'updated_at REAL DEFAULT 0, quality_flag TEXT DEFAULT \'\')',
  )
  const ins = db.prepare(
    'INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  ins.run('memes/happy/a.png', 'wechat', 'a.png', '', '', 1, null, '', 'local', 0, '')
  ins.run('memes/sad/b.png', 'sad', 'b.png', '画面中一只猫在哭', '猫', 1, 1, '', 'local', 0, '')
  ins.run('memes/like/c.png', 'like', 'c.png', '比心贴贴', '比心 爱心 喜欢 贴贴', 1, 1, '', 'local', 0, '')
  db.close()
}

const 测试图片 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04])
const 测试图片路径 = path.join(临时家, 'sample.png')
fs.writeFileSync(测试图片路径, 测试图片)

const { registerHttpRoutes } = await import('../lib/host/http_routes.js')

const routes = new Map()
const calls = []
const ctx = {
  logger: { info() {}, warn() {}, error() {} },
  effect(fn) {
    const d = fn()
    return () => { if (typeof d === 'function') d() }
  },
  on() { return () => {} },
  timer: { setInterval() { return () => {} }, setTimeout() { return () => {} } },
  webServer: {
    getOrigin() { return 'http://127.0.0.1:18080' },
    register(opts) {
      routes.set(opts.path, opts.handler)
      return () => {}
    },
  },
}

const 方法实现 = {
  读配置: () => ({ 令牌: 测试令牌, 人设列表: [], 偷图每日上限: 0, 偷图模式: 'auto' }),
  记账: () => {},
  刷表情表: async () => ({ ok: true }),
  探测旧图库迁移状态: () => ({ selfRoot: 自管包目录, migrated: true, selfPackCount: 1 }),
  执行旧图库一键迁移: async (arg) => ({ ok: true, migratedPacks: 1, copiedFiles: 2, arg }),
  列出图库汇总: () => ({
    ok: true,
    defaultPackId: 'dsh-meme-user',
    enabledPacks: ['dsh-meme-user'],
    packs: [{ id: 'dsh-meme-user', name: '我的收藏', count: 3 }],
  }),
  确保自管图库目录: (id, name) => ({ packRoot: path.join(临时家, 'wechat-memes', String(id)), id, name }),
  读自管表情设置: () => ({ version: 1, enabledPacks: ['dsh-meme-user'] }),
  写自管表情设置: (patch) => ({ version: 1, ...(patch || {}) }),
  浏览图库条目: (arg) => ({
    ok: true,
    packId: arg.packId,
    total: 3,
    items: [{ packId: arg.packId, relPath: 'memes/happy/a.png' }],
  }),
  写回表情元数据: async (packId, relPath, meta) => ({
    ok: true,
    item: { packId, relPath, ...(meta || {}) },
  }),
  删除并按需拉黑表情: async (arg) => ({ ok: true, deleted: true, blocked: Boolean(arg && arg.block) }),
  打标单张表情图: async () => ({ tag: 'happy', caption: '开心比耶', keywords: '开心 比耶', ocrText: '耶' }),
  重打标单条表情: async (arg) => ({
    ok: true,
    applied: Boolean(arg && arg.apply !== false),
    engine: 'mock-vision',
    before: { tag: 'wechat', caption: '', keywords: '', ocrText: '' },
    after: { tag: 'happy', caption: '开心比耶', keywords: '开心 比耶', ocrText: '耶' },
    item: { packId: arg.packId, relPath: arg.relPath },
  }),
  启动批量重打标任务: () => ({ ok: true, jobId: 'retag-1', total: 2, status: 'running' }),
  取重打标任务状态: (jobId) => (jobId ? { id: jobId, status: 'done', done: 2 } : [{ id: 'retag-1' }]),
  取消重打标任务: () => ({ ok: true, cancelled: true }),
  列出历史画图: () => ({ ok: true, total: 1, items: [{ fileName: 'draw-1.png', alreadyImported: false }] }),
  历史画图转存表情库: async (arg) => ({ ok: true, item: { packId: arg.packId || 'dsh-meme-user' }, 说: '已收入' }),
  列出工作台人设与立绘: () => ({
    ok: true,
    defaultPersonaId: 'p1',
    personas: [{ id: 'p1', name: '小鲸鱼', hasAdult: true, hasChibi: false, memePackIds: [] }],
    cast: [],
    defaultEmotions: [{ id: 'happy', label: '开心比耶' }],
    _internalPersonas: [{ id: 'p1', _adultPath: 'secret-path' }],
    _internalCast: [{ id: 'c1', adultPath: 'secret-cast' }],
  }),
  发起单张重绘: async () => ({ ok: true, jobId: 'redraw-1', position: 1, status: 'queued' }),
  确认重绘入库: async (arg) => ({ ok: true, mode: arg.mode, item: { packId: 'dsh-meme-user' }, 说: '已入库' }),
  启动人设批量造表情: async (arg) => ({ ok: true, batchId: 'mgen-1', targetPackId: arg.targetPackId, total: 2, status: 'running' }),
  取消批量造图: (batchId) => ({ ok: true, batchId, cancelledCount: 2 }),
  取工作台画图总览: (arg) => ({ ok: true, drawStatus: { queueLength: 0 }, redrawJobs: [], batches: [], arg }),
  读取工作台静态图: (scope, opts = {}) => {
    if (opts.fileName === 'missing.png' || opts.relPath === 'memes/missing.png') return null
    return { fp: 测试图片路径, mime: 'image/png', scope }
  },
  清理失效偷图条目: (store) => ({ store, removed: [] }),
  读偷图库: () => ({
    items: [{ packId: 'dsh-meme-user', relPath: 'memes/happy/a.png', caption: '偷图', md5: 'abc' }],
    pending: [],
    blockedMd5s: [],
  }),
  写偷图库: () => {},
  更新图库表情元数据: async () => ({ ok: true }),
  转入消息: async (来) => ({ ok: true, 收到文本: 来 && 来.text }),
}

const rt = {
  ctx,
  log: { info() {}, warn() {}, error() {} },
  outbox: [],
  交付记录: new Map(),
  人设表情表缓存: new Map(),
  画像注入记录: new Map(),
  群聊精简名单: new Set(),
  聊天码: new Map(),
  装: {},
  反重力运行器: null,
}
for (const [name, impl] of Object.entries(方法实现)) {
  rt[name] = (...args) => {
    calls.push({ name, args })
    return impl(...args)
  }
}
registerHttpRoutes(rt)

async function 调(subpath, { method = 'GET', body, headers = {} } = {}) {
  const 问号位 = subpath.indexOf('?')
  const 路径部分 = 问号位 >= 0 ? subpath.slice(0, 问号位) : subpath
  const handler = routes.get(`${路由前缀}${路径部分}`)
  assert.ok(handler, `路由未注册: ${路由前缀}${路径部分}`)
  const resHeaders = {}
  let raw = null
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(k, v) { resHeaders[String(k).toLowerCase()] = String(v) },
    end(chunk) {
      raw = chunk === undefined ? null : chunk
      this.headersSent = true
    },
  }
  const req = {
    url: `${路由前缀}${subpath}`,
    method,
    headers: { host: '127.0.0.1:18080', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    ...(body !== undefined ? { _dshParsedBody: body } : {}),
    async *[Symbol.asyncIterator]() {},
  }
  await handler(req, res)
  let json = null
  if (String(resHeaders['content-type'] || '').includes('application/json') && raw != null) {
    try { json = JSON.parse(String(raw)) } catch {}
  }
  return { statusCode: res.statusCode, headers: resHeaders, body: raw, json }
}

const 授权头 = { 'x-bridge-token': 测试令牌, 'content-type': 'application/json' }
const 清空调用 = () => { calls.length = 0 }
const 最近调用 = (name) => [...calls].reverse().find((c) => c.name === name)

test('鉴权：管理写/读未带令牌拦截 403，管理读支持 ?token= 放行', async () => {
  清空调用()
  const 写拒绝 = await 调('/memes/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { packId: 'dsh-meme-user', relPath: 'memes/happy/a.png', caption: 'x' },
  })
  assert.equal(写拒绝.statusCode, 403)
  assert.equal(写拒绝.json.ok, false)

  const 读拒绝 = await 调('/memes/packs', { headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(读拒绝.statusCode, 403)
  assert.equal(读拒绝.json.ok, false)

  const 错误令牌 = await 调('/memes/packs?token=wrong', { headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(错误令牌.statusCode, 403)

  const 读放行 = await 调(`/memes/packs?token=${encodeURIComponent(测试令牌)}`, {
    headers: { 'sec-fetch-site': 'cross-site' },
  })
  assert.equal(读放行.statusCode, 200)
  assert.equal(读放行.json.ok, true)
  assert.equal(最近调用('列出图库汇总')?.name, '列出图库汇总')

  const 写放行 = await 调('/memes/update', {
    method: 'POST',
    headers: 授权头,
    body: { packId: 'dsh-meme-user', relPath: 'memes/happy/a.png', tag: 'happy', caption: '开心', keywords: '开心' },
  })
  assert.equal(写放行.statusCode, 200)
  assert.equal(写放行.json.ok, true)
})

test('GET /memes-workbench 返回独立工作台 HTML（no-store）', async () => {
  const r = await 调('/memes-workbench', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(r.statusCode, 200)
  assert.match(r.headers['content-type'] || '', /text\/html; charset=utf-8/i)
  assert.equal(r.headers['cache-control'], 'no-store')
  assert.match(String(r.body), /独立表情包工作台/)
})

test('GET /meme-file 与 /draw/file：正常出图、ETag 304、路径非法 400、缺失 404', async () => {
  清空调用()
  const r1 = await 调('/meme-file?packId=dsh-meme-user&path=memes%2Fhappy%2Fa.png', {
    headers: { 'x-bridge-token': 测试令牌 },
  })
  assert.equal(r1.statusCode, 200)
  assert.equal(r1.headers['content-type'], 'image/png')
  assert.ok(r1.headers['etag'])
  assert.deepEqual(r1.body, 测试图片)
  assert.deepEqual(最近调用('读取工作台静态图')?.args, ['meme', { packId: 'dsh-meme-user', relPath: 'memes/happy/a.png' }])

  const r304 = await 调('/meme-file?packId=dsh-meme-user&path=memes%2Fhappy%2Fa.png', {
    headers: { 'x-bridge-token': 测试令牌, 'if-none-match': r1.headers['etag'] },
  })
  assert.equal(r304.statusCode, 304)
  assert.equal(r304.body, null)

  const bad1 = await 调('/meme-file?packId=..%2Fevil&path=..%2Fa.png', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(bad1.statusCode, 400)
  assert.equal(bad1.json.ok, false)

  const bad2 = await 调('/meme-file?packId=dsh-meme-user&path=..%2Fa.png', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(bad2.statusCode, 400)

  const miss = await 调('/meme-file?packId=dsh-meme-user&path=memes%2Fmissing.png', {
    headers: { 'x-bridge-token': 测试令牌 },
  })
  assert.equal(miss.statusCode, 404)

  清空调用()
  const r3 = await 调('/draw/file?name=draw-1.png&scope=outbound', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(r3.statusCode, 200)
  assert.equal(r3.headers['content-type'], 'image/png')
  assert.deepEqual(最近调用('读取工作台静态图')?.args, ['outbound', { fileName: 'draw-1.png' }])

  const rStaging = await 调('/draw/file?name=stage-1.png&scope=staging', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(rStaging.statusCode, 200)
  assert.deepEqual(最近调用('读取工作台静态图')?.args, ['staging', { fileName: 'stage-1.png' }])

  const badDraw = await 调('/draw/file?name=..%2Fsecret.png', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(badDraw.statusCode, 400)

  const badScope = await 调('/draw/file?name=draw-1.png&scope=evil', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(badScope.statusCode, 400)

  const missDraw = await 调('/draw/file?name=missing.png', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(missDraw.statusCode, 404)
})

test('旧兼容接口 /memes/pack-untagged 与 /memes/retag-pack 走自管库并复用新版打标', async () => {
  const r = await 调('/memes/pack-untagged?packId=dsh-meme-user', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.untaggedCount, 1)
  assert.equal(r.json.suspectCount, 1)
  assert.equal(r.json.totalCount, 3)

  清空调用()
  const retag = await 调('/memes/retag-pack', {
    method: 'POST',
    headers: 授权头,
    body: { packId: 'dsh-meme-user', mode: 'suspect', limit: 10, userHint: '测试语境' },
  })
  assert.equal(retag.statusCode, 200)
  assert.equal(retag.json.ok, true, JSON.stringify(retag.json))
  assert.equal(retag.json.mode, 'suspect')
  assert.equal(retag.json.totalUntagged, 1)
  assert.equal(retag.json.totalTargets, 2)
  assert.equal(retag.json.processed, 2)
  assert.equal(retag.json.updated, 2)
  assert.equal(retag.json.failed, 0)
  assert.equal(retag.json.items.length, 2)
  const singleCalls = calls.filter((c) => c.name === '重打标单条表情')
  assert.equal(singleCalls.length, 2)
  assert.equal(singleCalls[0].args[0].userHint, '测试语境')
  assert.equal(singleCalls[0].args[0].apply, true)
  assert.ok(calls.some((c) => c.name === '刷表情表'))
})

test('工作台核心路由均正确派发到 rt.* 并返回期望 JSON', async () => {
  const cases = [
    { path: '/memes/migration/status', method: 'GET', rtName: '探测旧图库迁移状态', check: (j) => assert.equal(j.migrated, true) },
    { path: '/memes/migration/run', method: 'POST', body: { packIds: ['dsh-meme-user'] }, rtName: '执行旧图库一键迁移', check: (j, c) => assert.deepEqual(c.args[0].packIds, ['dsh-meme-user']) },
    { path: '/memes/packs', method: 'GET', rtName: '列出图库汇总', check: (j) => assert.equal(j.defaultPackId, 'dsh-meme-user') },
    {
      path: '/memes/packs/create',
      method: 'POST',
      body: { id: 'new-pack', name: '新图库' },
      rtName: '确保自管图库目录',
      check: (j, c) => {
        assert.equal(j.pack.id, 'new-pack')
        assert.deepEqual(c.args, ['new-pack', '新图库'])
      },
    },
    {
      path: '/memes/packs/toggle',
      method: 'POST',
      body: { enabledPacks: ['dsh-meme-user', 'new-pack'] },
      rtName: '写自管表情设置',
      check: (j, c) => {
        assert.deepEqual(j.enabledPacks, ['dsh-meme-user', 'new-pack'])
        assert.deepEqual(c.args[0].enabledPacks, ['dsh-meme-user', 'new-pack'])
      },
    },
    {
      path: '/memes/list?packId=dsh-meme-user&q=cat&tag=happy&quality=suspect&page=2&pageSize=12',
      method: 'GET',
      rtName: '浏览图库条目',
      check: (j, c) => {
        assert.equal(j.total, 3)
        assert.deepEqual(c.args[0], { packId: 'dsh-meme-user', q: 'cat', tag: 'happy', quality: 'suspect', page: 2, pageSize: 12 })
      },
    },
    {
      path: '/memes/update',
      method: 'POST',
      body: { packId: 'dsh-meme-user', relPath: 'memes/happy/a.png', tag: 'happy', caption: '开心', keywords: '开心 比耶', ocrText: '耶' },
      rtName: '写回表情元数据',
      check: (j, c) => {
        assert.equal(j.ok, true)
        assert.equal(c.args[2].qualityFlag, 'manual')
        assert.equal(c.args[2].ocrText, '耶')
      },
    },
    {
      path: '/memes/delete',
      method: 'POST',
      body: { packId: 'dsh-meme-user', relPath: 'memes/happy/a.png', block: true },
      rtName: '删除并按需拉黑表情',
      check: (j, c) => {
        assert.equal(j.deleted, true)
        assert.equal(c.args[0].block, true)
      },
    },
    {
      path: '/memes/retag/one',
      method: 'POST',
      body: { packId: 'dsh-meme-user', relPath: 'memes/happy/a.png', userHint: '语境', apply: false },
      rtName: '重打标单条表情',
      check: (j, c) => {
        assert.equal(j.applied, false)
        assert.equal(c.args[0].apply, false)
        assert.equal(c.args[0].userHint, '语境')
      },
    },
    {
      path: '/memes/retag/batch',
      method: 'POST',
      body: { packId: 'dsh-meme-user', mode: 'selected', paths: ['memes/happy/a.png'], userHint: 'h', limit: 8 },
      rtName: '启动批量重打标任务',
      check: (j, c) => {
        assert.equal(j.jobId, 'retag-1')
        assert.equal(c.args[0].mode, 'selected')
        assert.deepEqual(c.args[0].paths, ['memes/happy/a.png'])
        assert.equal(c.args[0].limit, 8)
      },
    },
    {
      path: '/memes/retag/status?jobId=retag-1',
      method: 'GET',
      rtName: '取重打标任务状态',
      check: (j, c) => {
        assert.equal(j.job.id, 'retag-1')
        assert.deepEqual(c.args, ['retag-1'])
      },
    },
    {
      path: '/memes/retag/cancel',
      method: 'POST',
      body: { jobId: 'retag-1' },
      rtName: '取消重打标任务',
      check: (j, c) => {
        assert.equal(j.cancelled, true)
        assert.deepEqual(c.args, ['retag-1'])
      },
    },
    {
      path: '/draw/history?limit=12&offset=4',
      method: 'GET',
      rtName: '列出历史画图',
      check: (j, c) => {
        assert.equal(j.total, 1)
        assert.deepEqual(c.args[0], { limit: 12, offset: 4 })
      },
    },
    {
      path: '/memes/import-from-draw',
      method: 'POST',
      body: { fileName: 'draw-1.png', packId: 'dsh-meme-user', autoTag: true, userHint: '画图' },
      rtName: '历史画图转存表情库',
      check: (j, c) => {
        assert.equal(j.item.packId, 'dsh-meme-user')
        assert.equal(c.args[0].autoTag, true)
        assert.equal(c.args[0].userHint, '画图')
      },
    },
    {
      path: '/memes/redraw/start',
      method: 'POST',
      body: { packId: 'dsh-meme-user', relPath: 'memes/happy/a.png', prompt: '改成哭唧唧', style: 'Q版' },
      rtName: '发起单张重绘',
      check: (j, c) => {
        assert.equal(j.jobId, 'redraw-1')
        assert.equal(c.args[0].keepCharacter, true)
        assert.equal(c.args[0].stickerFriendly, true)
        assert.equal(c.args[0].prompt, '改成哭唧唧')
      },
    },
    {
      path: '/memes/redraw/commit',
      method: 'POST',
      body: { jobId: 'redraw-1', mode: 'new', targetPackId: 'dsh-meme-user', tag: 'sad', caption: '委屈' },
      rtName: '确认重绘入库',
      check: (j, c) => {
        assert.equal(j.mode, 'new')
        assert.equal(c.args[0].jobId, 'redraw-1')
        assert.equal(c.args[0].targetPackId, 'dsh-meme-user')
      },
    },
    {
      path: '/memes/workbench/personas',
      method: 'GET',
      rtName: '列出工作台人设与立绘',
      check: (j) => {
        assert.equal(j.personas.length, 1)
        assert.equal('_internalPersonas' in j, false)
        assert.equal('_internalCast' in j, false)
      },
    },
    {
      path: '/memes/batch-generate/start',
      method: 'POST',
      body: { personaId: 'p1', targetPackId: 'dsh-meme-user', emotions: [{ label: '开心', prompt: '开心比耶' }] },
      rtName: '启动人设批量造表情',
      check: (j, c) => {
        assert.equal(j.batchId, 'mgen-1')
        assert.equal(c.args[0].personaId, 'p1')
      },
    },
    {
      path: '/memes/batch-generate/cancel',
      method: 'POST',
      body: { batchId: 'mgen-1' },
      rtName: '取消批量造图',
      check: (j, c) => {
        assert.equal(j.cancelledCount, 2)
        assert.deepEqual(c.args, ['mgen-1'])
      },
    },
    {
      path: '/memes/workbench/draw/status?jobId=redraw-1&batchId=mgen-1',
      method: 'GET',
      rtName: '取工作台画图总览',
      check: (j, c) => {
        assert.equal(j.ok, true)
        assert.deepEqual(c.args[0], { jobId: 'redraw-1', batchId: 'mgen-1' })
      },
    },
  ]

  for (const c of cases) {
    清空调用()
    const r = await 调(c.path, {
      method: c.method,
      headers: 授权头,
      ...(c.body !== undefined ? { body: c.body } : {}),
    })
    assert.equal(r.statusCode, 200, `${c.path} status`)
    assert.equal(r.json?.ok, true, `${c.path} ok`)
    const called = 最近调用(c.rtName)
    assert.ok(called, `${c.path} 应调用 rt.${c.rtName}`)
    c.check(r.json, called)
  }
})

test('GET /stolen-stickers 输出图片 URL 统一走 normalizeMemeWorkbenchUrl', async () => {
  const r = await 调('/stolen-stickers', { headers: { 'x-bridge-token': 测试令牌 } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json.ok, true)
  assert.equal(
    r.json.items[0].url,
    '/dsh-wechat-bridge/meme-file?packId=dsh-meme-user&path=memes%2Fhappy%2Fa.png',
  )
})

test('AUD-03：无令牌时跨站读取工作台/图片一律 403；顶层本地导航仍放行', async () => {
  const savedRead = rt.读配置
  rt.读配置 = () => ({ 令牌: '', 人设列表: [], 偷图每日上限: 0, 偷图模式: 'auto' })
  try {
    const rPage = await 调('/memes-workbench', {
      method: 'GET',
      headers: { 'sec-fetch-site': 'cross-site', referer: 'http://localhost:5173/' },
    })
    assert.equal(rPage.statusCode, 403, '跨站 iframe/导航不得读取本地工作台 HTML')
    assert.equal(rPage.json.ok, false)

    const rMeme = await 调('/meme-file?packId=dsh-meme-user&path=memes%2Fhappy%2Fa.png', {
      method: 'GET',
      headers: { 'sec-fetch-site': 'cross-site', referer: 'http://evil.example/' },
    })
    assert.equal(rMeme.statusCode, 403, '跨站 <img> 不得读取本地图库文件')

    const rDraw = await 调('/draw/file?scope=outbound&name=draw-1.png', {
      method: 'GET',
      headers: { 'sec-fetch-site': 'cross-site', referer: 'http://evil.example/' },
    })
    assert.equal(rDraw.statusCode, 403, '跨站 <img> 不得读取本地画图成图')

    const rNav = await 调('/memes-workbench', {
      method: 'GET',
      headers: { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' },
    })
    assert.equal(rNav.statusCode, 200, '地址栏顶层本地导航（none + navigate）应仍可用')
    assert.ok(String(rNav.body || '').includes('微信桥'))

    const rWriteCross = await 调('/memes-workbench/open', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      body: {},
    })
    assert.equal(rWriteCross.statusCode, 403, 'POST 写路由绝不放行跨站请求')
  } finally {
    rt.读配置 = savedRead
  }
})

test('P1 ND-02：读体按 Buffer 分片拼接，跨 TCP 分片中文/emoji 不乱码；超限 413 且 import-one 限制 16MB', async () => {
  const handler = routes.get(`${路由前缀}/receive`)
  assert.ok(handler)
  const payload = { text: '中文跨分片😀测试', chat: '测试', token: 测试令牌 }
  const raw = Buffer.from(JSON.stringify(payload), 'utf8')
  const chunks = []
  for (let i = 0; i < raw.length; i += 1) chunks.push(raw.subarray(i, i + 1))
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader() {},
    end(chunk) { this.raw = chunk; this.headersSent = true },
  }
  const req = {
    url: `${路由前缀}/receive`,
    method: 'POST',
    headers: { host: '127.0.0.1:18080', 'content-type': 'application/json', 'x-bridge-token': 测试令牌 },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
  await handler(req, res)
  assert.equal(res.statusCode, 200)
  const parsed = JSON.parse(String(res.raw))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.收到文本, '中文跨分片😀测试', '跨分片 UTF-8 不得出现 U+FFFD 乱码')

  // 超过默认 4MB：立即停止读取、destroy，并由路线 catch 同步 413。
  let destroyed = false
  const big = Buffer.alloc(4 * 1024 * 1024 + 16, 0x61)
  const res413 = {
    statusCode: 200,
    headersSent: false,
    setHeader() {},
    end(chunk) { this.raw = chunk; this.headersSent = true },
  }
  const req413 = {
    url: `${路由前缀}/receive`,
    method: 'POST',
    headers: { host: '127.0.0.1:18080', 'content-type': 'application/json', 'x-bridge-token': 测试令牌 },
    socket: { remoteAddress: '127.0.0.1' },
    destroy() { destroyed = true },
    async *[Symbol.asyncIterator]() {
      yield big.subarray(0, 2 * 1024 * 1024)
      yield big.subarray(2 * 1024 * 1024)
    },
  }
  await handler(req413, res413)
  assert.equal(res413.statusCode, 413)
  assert.equal(destroyed, true, '超限应立即停止读取并 destroy 请求')
  assert.equal(JSON.parse(String(res413.raw)).ok, false)

  const src = fs.readFileSync(new URL('../lib/host/http_routes.js', import.meta.url), 'utf8')
  const importSec = src.slice(src.indexOf('`${路由前缀}/memes/import-one`'))
  assert.ok(importSec.slice(0, 260).includes('读体(req, 16 * 1024 * 1024)'), '/memes/import-one 需放宽到 16MB')
})

test.after(() => {
  try { fs.rmSync(临时家, { recursive: true, force: true }) } catch {}
})
