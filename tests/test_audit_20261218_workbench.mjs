// 2026-12-18 全量复查 AUD-06 纯逻辑回归单测（工作台 SQLite 迁移/覆盖/批量互斥/重绘改扩展名不撞库）。
//   node --test tests/test_audit_20261218_workbench.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-audit-workbench-'))
process.env.DSH_HOME = tmp
for (const k of [
  'DSH_WECHAT_BRIDGE_HOST_LOG_FILE', 'DSH_WECHAT_BRIDGE_LOG_FILE',
  'DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE', 'DSH_WECHAT_BRIDGE_PY_EVENTS_FILE',
]) delete process.env[k]

// 用数据 URL 替换 vision.js：不联网、不进视觉模型、也不真正解码测试图片。
globalThis.__auditVision = { delayMs: 0, throwError: true, desc: '' }
const fakeVisionSource = `
const mode = () => globalThis.__auditVision || {}
export async function 准备图片(src) { return { ok: true, path: src } }
export async function 看图详情() {
  const m = mode()
  if (m.delayMs > 0) await new Promise((r) => setTimeout(r, m.delayMs))
  if (m.throwError) throw new Error('vision disabled in audit test')
  return { 描述: m.desc || '', 引擎: 'mock-vision', 图类: '' }
}
`
const fakeVisionUrl = `data:text/javascript;base64,${Buffer.from(fakeVisionSource, 'utf8').toString('base64')}`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../vision.js'
      && String(context.parentURL || '').replace(/\\/g, '/').includes('/lib/host/meme_workbench_service.js')
    ) {
      return { url: fakeVisionUrl, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { createMemeWorkbenchService } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'meme_workbench_service.js')).href)
const { 自管表情库目录 } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'constants.js')).href)

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
}

function createLegacyDb(dbPath, rows) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  try {
    db.exec("CREATE TABLE memes (path TEXT PRIMARY KEY, tag TEXT, file_name TEXT, caption TEXT, keywords TEXT, mtime REAL, captioned_at REAL)")
    const st = db.prepare('INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    for (const r of rows) st.run(r.path, r.tag, r.file_name, r.caption, r.keywords, r.mtime, r.captioned_at)
  } finally {
    db.close()
  }
}

// 旧图库迁移 fixture
const legacyPack = path.join(tmp, 'meme-packs', 'pack-audit')
writeFile(path.join(legacyPack, '.dsh-remote.json'), JSON.stringify({ id: 'pack-audit', remote: true }))
writeFile(path.join(legacyPack, 'manifest.json'), JSON.stringify({ id: 'pack-audit', name: '迁移测试包' }))
writeFile(path.join(legacyPack, 'memes', 'happy', 'a.png'), 'png-a-content')
createLegacyDb(path.join(legacyPack, 'index.db'), [
  { path: 'memes/happy/a.png', tag: 'wechat', file_name: 'a.png', caption: '旧标题', keywords: '旧词', mtime: 111, captioned_at: 222 },
])

let refreshCalls = 0
let lastEnqueued = null
const fakeRt = {
  ctx: { effect() { return () => {} } },
  记账() {},
  async 刷表情表() { refreshCalls += 1 },
  读配置() { return { 看图: false, 日志级别: 'INFO' } },
  宿主看图选项() { return {} },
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
    return path.join(自管表情库目录, pid, rel)
  },
  drawManager: {
    enqueue(job) {
      lastEnqueued = job
      return { ok: true, jobId: 'draw-mock-1', position: 1 }
    },
    getStatus() { return { enabled: true, pausedForAuth: false, queueLength: 0 } },
  },
}
const rt = createMemeWorkbenchService(fakeRt)

after(() => {
  globalThis.__auditVision = { delayMs: 0, throwError: true, desc: '' }
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
})

test('AUD-06：旧图库迁移接受 overwriteMeta 并在事务中提交（改回旧库后覆盖已有元数据）', async () => {
  const r1 = await rt.执行旧图库一键迁移()
  assert.equal(r1.ok, true)
  assert.equal(r1.copiedFiles, 1)
  assert.deepEqual(r1.errors, [])
  const selfDb = path.join(自管表情库目录, 'pack-audit', 'index.db')
  let db = new DatabaseSync(selfDb)
  try {
    assert.equal(db.prepare('SELECT caption FROM memes WHERE path = ?').get('memes/happy/a.png').caption, '旧标题')
  } finally { db.close() }

  // 改旧库元数据 → 以 overwriteMeta:true 再迁移；不能再“复制0张但什么都不更新”。
  const ldb = new DatabaseSync(path.join(legacyPack, 'index.db'))
  try {
    ldb.prepare('UPDATE memes SET caption = ?, keywords = ?, tag = ? WHERE path = ?')
      .run('旧标题改', '新词', 'happy', 'memes/happy/a.png')
  } finally { ldb.close() }
  const r2 = await rt.执行旧图库一键迁移({ overwriteMeta: true })
  assert.equal(r2.ok, true)
  assert.equal(r2.copiedFiles, 0)
  assert.deepEqual(r2.errors, [])
  db = new DatabaseSync(selfDb)
  try {
    const row = db.prepare('SELECT tag, caption, keywords FROM memes WHERE path = ?').get('memes/happy/a.png')
    assert.equal(row.caption, '旧标题改')
    assert.equal(row.keywords, '新词')
    assert.equal(row.tag, 'happy')
  } finally { db.close() }
})

test('AUD-06：批量重标同 pack 单飞互斥、回调成功写回且整个批量只刷新一次表情库', async () => {
  globalThis.__auditVision = {
    delayMs: 30,
    throwError: false,
    desc: '{"tag":"happy","caption":"开心笑脸","keywords":"开心 笑","ocrText":""}',
  }
  refreshCalls = 0
  const started = rt.启动批量重打标任务({ packId: 'pack-audit', mode: 'force', limit: 10 })
  assert.equal(started.ok, true)
  assert.ok(started.jobId)
  const second = rt.启动批量重打标任务({ packId: 'pack-audit', mode: 'force', limit: 10 })
  assert.equal(second.ok, false, '同 pack 已有任务运行时必须拒绝并发启动')
  assert.match(String(second.error || ''), /已有批量重标任务/)

  let job = null
  for (let i = 0; i < 200; i += 1) {
    job = rt.取重打标任务状态(started.jobId)
    if (job && job.status !== 'running') break
    await new Promise((r) => setTimeout(r, 15))
  }
  assert.ok(job && job.status === 'done', JSON.stringify(job && { status: job.status, failed: job.failed }))
  assert.equal(job.updated, 1)
  assert.equal(job.failed, 0)
  assert.equal(refreshCalls, 1, '批量内每张图不再刷全库，结束时只刷一次')
  const db = new DatabaseSync(path.join(自管表情库目录, 'pack-audit', 'index.db'))
  try {
    const row = db.prepare('SELECT caption, tag FROM memes WHERE path = ?').get('memes/happy/a.png')
    assert.equal(row.caption, '开心笑脸')
    assert.equal(row.tag, 'happy')
  } finally { db.close() }
  globalThis.__auditVision = { delayMs: 0, throwError: true, desc: '' }
})

test('AUD-06：重绘 jpg→png 改扩展名遇到同名 .png 记录时避让新名，原图与碰名图都不丢', async () => {
  const packId = 'audit-redraw'
  const { packRoot, dbPath } = rt.确保自管图库目录(packId, '重绘测试')
  const db0 = new DatabaseSync(dbPath)
  try {
    rt.确保表情库表结构(db0)
    const ins = db0.prepare(
      'INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    ins.run('memes/happy/a.jpg', 'happy', 'a.jpg', '原图', '原词', 1, 1, '', 'local', 0, '')
    ins.run('memes/happy/a.png', 'sad', 'a.png', '已存在的同名png', '原样', 1, 1, '', 'local', 0, '')
  } finally { db0.close() }
  const origJpg = path.join(packRoot, 'memes', 'happy', 'a.jpg')
  const existingPng = path.join(packRoot, 'memes', 'happy', 'a.png')
  writeFile(origJpg, 'JPEG-ORIGINAL')
  writeFile(existingPng, 'PNG-EXISTING')

  globalThis.__auditVision = { delayMs: 0, throwError: true, desc: '' }
  const started = await rt.发起单张重绘({ packId, relPath: 'memes/happy/a.jpg', prompt: '重画测试', autoCommit: false, commitMode: 'replace' })
  assert.equal(started.ok, true, JSON.stringify(started))
  assert.ok(lastEnqueued && lastEnqueued.workbenchKind === 'redraw')

  const producedPng = path.join(tmp, 'fake-redraw-output.png')
  writeFile(producedPng, 'NEW-PNG-FROM-REDRAW')
  await rt.处理工作台画图完成(lastEnqueued, { filePath: producedPng })
  const committed = await rt.确认重绘入库({ jobId: started.jobId, mode: 'replace', tag: 'happy', caption: '新图标题', keywords: '新图' })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  assert.notEqual(committed.item.relPath, 'memes/happy/a.png')
  assert.match(committed.item.relPath, /^memes\/happy\/a-redraw-[a-z0-9-]+\.png$/i)

  assert.equal(fs.existsSync(origJpg), false, 'DB 改指向成功后原 jpg 才应删除')
  assert.equal(fs.readFileSync(existingPng, 'utf8'), 'PNG-EXISTING', '同名 .png 记录的文件绝不能被覆盖')
  assert.equal(fs.readFileSync(path.join(packRoot, committed.item.relPath), 'utf8'), 'NEW-PNG-FROM-REDRAW')
  const db = new DatabaseSync(dbPath)
  try {
    const rows = db.prepare('SELECT path, caption FROM memes ORDER BY path').all()
    assert.equal(rows.length, 2)
    const collided = rows.find((r) => r.path === 'memes/happy/a.png')
    assert.ok(collided && collided.caption === '已存在的同名png')
    const moved = rows.find((r) => r.path === committed.item.relPath)
    assert.ok(moved && moved.caption === '新图标题')
  } finally { db.close() }
})

test('AUD-06：重绘改扩展名成功后同步偷图索引旧 relPath，其他包/记录不动', async () => {
  const packId = 'audit-redraw-stolen'
  const { packRoot, dbPath } = rt.确保自管图库目录(packId, '重绘偷图同步')
  const oldRel = 'memes/happy/s.jpg'
  const newRel = 'memes/happy/s.png'
  const db0 = new DatabaseSync(dbPath)
  try {
    rt.确保表情库表结构(db0)
    db0.prepare(
      'INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(oldRel, 'happy', 's.jpg', '原图', '原词', 1, 1, '', 'local', 0, '')
  } finally { db0.close() }
  const origJpg = path.join(packRoot, 'memes', 'happy', 's.jpg')
  writeFile(origJpg, 'OLD-STOLEN-JPG')

  const md5 = '1'.repeat(32)
  const otherMd5 = '2'.repeat(32)
  const keepMd5 = '3'.repeat(32)
  let stolenStore = {
    items: [
      { md5, packId, relPath: oldRel, memePath: `${packId}/${oldRel}`, caption: '旧标题', tag: 'happy', stolenAt: 10 },
      { md5: otherMd5, packId: 'other-pack', relPath: oldRel, memePath: `other-pack/${oldRel}`, caption: '别包同路径', stolenAt: 20 },
      { md5: keepMd5, packId, relPath: 'memes/happy/keep.jpg', memePath: `${packId}/memes/happy/keep.jpg`, caption: '别图', stolenAt: 30 },
    ],
    pending: [],
    heat: {},
    blockedMd5s: [],
  }
  const oldRead = fakeRt.读偷图库
  const oldWrite = fakeRt.写偷图库
  let writes = 0
  fakeRt.读偷图库 = () => JSON.parse(JSON.stringify(stolenStore))
  fakeRt.写偷图库 = (next) => { writes += 1; stolenStore = JSON.parse(JSON.stringify(next)) }
  try {
    globalThis.__auditVision = { delayMs: 0, throwError: true, desc: '' }
    const started = await rt.发起单张重绘({ packId, relPath: oldRel, prompt: '重画偷图同步', autoCommit: false, commitMode: 'replace' })
    assert.equal(started.ok, true, JSON.stringify(started))
    const enqueued = lastEnqueued
    const produced = path.join(tmp, 'fake-redraw-stolen.png')
    writeFile(produced, 'NEW-STOLEN-PNG')
    await rt.处理工作台画图完成(enqueued, { filePath: produced })
    const committed = await rt.确认重绘入库({ jobId: started.jobId, mode: 'replace', tag: 'happy', caption: '新标题', keywords: '新词' })
    assert.equal(committed.ok, true, JSON.stringify(committed))
    assert.equal(committed.item.relPath, newRel)
    assert.ok(writes > 0)

    const moved = stolenStore.items.find((x) => x.md5 === md5)
    assert.ok(moved, '命中旧 relPath 的偷图记录不能丢')
    assert.equal(moved.relPath, newRel)
    assert.equal(moved.memePath, `${packId}/${newRel}`)
    assert.equal(moved.caption, '新标题')
    assert.equal(stolenStore.items.some((x) => x.packId === packId && x.relPath === oldRel), false)
    const other = stolenStore.items.find((x) => x.md5 === otherMd5)
    assert.ok(other && other.relPath === oldRel && other.memePath === `other-pack/${oldRel}`)
    const keep = stolenStore.items.find((x) => x.md5 === keepMd5)
    assert.ok(keep && keep.relPath === 'memes/happy/keep.jpg' && keep.memePath === `${packId}/memes/happy/keep.jpg`)

    const db = new DatabaseSync(dbPath)
    try {
      const row = db.prepare('SELECT path, caption FROM memes WHERE path = ?').get(newRel)
      assert.ok(row && row.caption === '新标题')
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memes').get().n, 1)
    } finally { db.close() }
    assert.equal(fs.existsSync(origJpg), false)
    assert.equal(fs.readFileSync(path.join(packRoot, newRel), 'utf8'), 'NEW-STOLEN-PNG')
  } finally {
    fakeRt.读偷图库 = oldRead
    fakeRt.写偷图库 = oldWrite
  }
})

test('AUD-06：重绘改扩展名同名冲突最多重试 50 次，超限报错且不丢原图', async () => {
  const packId = 'audit-redraw-cap'
  const oldRel = 'memes/happy/b.jpg'
  const { packRoot, dbPath } = rt.确保自管图库目录(packId, '重绘冲突上限')
  const db0 = new DatabaseSync(dbPath)
  try {
    rt.确保表情库表结构(db0)
    db0.prepare(
      'INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(oldRel, 'happy', 'b.jpg', '原图', '原词', 1, 1, '', 'local', 0, '')
  } finally { db0.close() }
  const origJpg = path.join(packRoot, 'memes', 'happy', 'b.jpg')
  writeFile(origJpg, 'ORIG-OWN')
  const dir = path.dirname(origJpg)
  writeFile(path.join(dir, 'b.png'), 'OCCUPIED-BASE')
  const fixedNow = 1790000123456
  const stamp = fixedNow.toString(36)
  for (let i = 0; i <= 50; i += 1) {
    const name = i === 0 ? `b-redraw-${stamp}.png` : `b-redraw-${stamp}-${i}.png`
    writeFile(path.join(dir, name), `occupied-${i}`)
  }

  globalThis.__auditVision = { delayMs: 0, throwError: true, desc: '' }
  const started = await rt.发起单张重绘({ packId, relPath: oldRel, prompt: '重画冲突', autoCommit: false, commitMode: 'replace' })
  assert.equal(started.ok, true, JSON.stringify(started))
  const enqueued = lastEnqueued
  const produced = path.join(tmp, 'fake-redraw-cap.png')
  writeFile(produced, 'NEW-CAP')
  await rt.处理工作台画图完成(enqueued, { filePath: produced })
  const realNow = Date.now
  Date.now = () => fixedNow
  let committed = null
  try {
    committed = await rt.确认重绘入库({ jobId: started.jobId, mode: 'replace', tag: 'happy', caption: '不应入库', keywords: 'x' })
  } finally {
    Date.now = realNow
  }
  assert.equal(committed.ok, false)
  assert.match(String(committed.error || ''), /重试超过 50 次/)
  assert.equal(fs.readFileSync(origJpg, 'utf8'), 'ORIG-OWN')
  assert.equal(fs.readFileSync(path.join(dir, 'b.png'), 'utf8'), 'OCCUPIED-BASE')
  const db = new DatabaseSync(dbPath)
  try {
    const row = db.prepare('SELECT path, caption FROM memes WHERE path = ?').get(oldRel)
    assert.ok(row && row.caption === '原图')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memes').get().n, 1)
  } finally { db.close() }
})

// ---------- FE-01 ~ FE-04 前端设置页 / 独立表情包工作台 P1 回归守卫 ----------
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const workbenchHtml = () => readRepoFile('lib/assets/meme_workbench.html')
const clientApiSrc = () => readRepoFile('lib/client_src/00_api_styles.js')
const clientStateSrc = () => readRepoFile('lib/client_src/02_state_config.js')
const builtClient = () => readRepoFile('lib/client.js')

function blockBetween(text, startMarker, endMarker) {
  const a = text.indexOf(startMarker)
  assert.ok(a >= 0, `缺少标记 ${startMarker}`)
  const b = text.indexOf(endMarker, a + startMarker.length)
  assert.ok(b > a, `缺少结束标记 ${endMarker}`)
  return text.slice(a, b)
}

test('FE-01：工作台统一 apiRequest（超时/文本安全解析/明确 HTTP 错误）与首屏隔离容错', () => {
  const html = workbenchHtml()
  const apiBlock = blockBetween(html, 'async function apiRequest(', 'let toastTimer = null')
  assert.match(apiBlock, /new AbortController\(\)/)
  assert.match(apiBlock, /setTimeout\(/)
  assert.match(apiBlock, /15\d{3}/, '常规请求应有 15s 默认超时')
  assert.match(apiBlock, /await res\.text\(\)/)
  assert.match(apiBlock, /JSON\.parse\(text\)/)
  assert.match(apiBlock, /pickErr\(data\)/)
  assert.match(apiBlock, /HTTP \$\{res\.status\}/)
  assert.match(apiBlock, /async function apiGet|async function apiPost/)
  const bootBlock = blockBetween(html, 'async function boot()', 'async function checkMigration()')
  assert.match(bootBlock, /Promise\.all/)
  for (const fn of ['checkMigration', 'loadPacks', 'loadLibrary', 'loadPersonasForBatch']) {
    assert.match(bootBlock, new RegExp(fn), `boot 应隔离调用 ${fn}`)
  }
  assert.match(bootBlock, /scheduleBackgroundPoll\(0\)/)
  const pollBlock = blockBetween(html, 'async function pollBackground()', '// ---------- 事件绑定 ----------')
  assert.match(pollBlock, /bgPollInFlight/)
  assert.match(pollBlock, /isDocumentHidden\(\)/)
  assert.match(pollBlock, /scheduleBackgroundPoll\(\)/)
  assert.match(html, /visibilitychange/)
  assert.doesNotMatch(html, /setInterval\(pollBackground/)
  const loadLibBlock = blockBetween(html, 'async function loadLibrary()', 'function renderMemeGrid()')
  assert.match(loadLibBlock, /librarySeq/)
  assert.match(loadLibBlock, /new AbortController\(\)/)
  assert.match(loadLibBlock, /seq !== librarySeq/)
  for (const marker of ['$(\'edSaveBtn\').onclick', 'const runSingleRetag', '$(\'startBatchGenBtn\').onclick']) {
    const idx = html.indexOf(marker)
    assert.ok(idx >= 0, `缺少 ${marker}`)
    const snippet = html.slice(idx, idx + 2600)
    assert.match(snippet, /try\s*\{/, `${marker} 应有外层 try/catch`)
    assert.match(snippet, /catch\s*\(/, `${marker} 应有外层 catch`)
    assert.match(snippet, /toast\(/, `${marker} 失败应有 toast 提示`)
  }
})

test('FE-02：地址栏剥离 token、401/403 清凭据提示、跨图库勾选按包提交并仅移除成功项', () => {
  const html = workbenchHtml()
  const tokenBlock = blockBetween(html, 'let URL_TOKEN = (() => {', 'function pickErr(')
  assert.match(tokenBlock, /sessionStorage\.setItem\('wx_bridge_token', t\)/)
  assert.match(tokenBlock, /sp\.delete\('token'\)/)
  assert.match(tokenBlock, /history\.replaceState\(null, '', cleanUrl\)/)
  assert.match(tokenBlock, /if \(!URL_TOKEN \|\| !full \|\| full\.includes\('token='\)\) return full/)
  assert.match(html, /sessionStorage\.removeItem\('wx_bridge_token'\)/)
  assert.match(html, /从 DSH 设置页重新打开工作台/)
  const retagBlock = blockBetween(html, "$('retagSelectedBtn').onclick", "$('cancelRetagBtn').onclick")
  assert.match(retagBlock, /for \(const \[pid, paths\] of byPack\.entries\(\)\)/)
  assert.match(retagBlock, /\/memes\/retag\/batch/)
  assert.match(retagBlock, /state\.selected\.delete\(`\$\{pid\}::\$\{rel\}`\)/)
  assert.doesNotMatch(retagBlock, /state\.selected\.clear\(\)/)
  assert.match(retagBlock, /failedPacks/)
})

test('FE-03：设置页 get/post 保留后端错误体、串行轮询隐藏暂停与失败不雪崩', () => {
  const api = clientApiSrc()
  assert.match(api, /const get = async \(p, timeoutMs = 10000\)/)
  assert.match(api, /new AbortController\(\)/)
  assert.match(api, /if \(!r\.ok\)/)
  assert.match(api, /数据\.说 \|\| 数据\.error \|\| 数据\.message/)
  assert.match(api, /HTTP \$\{status\}/)
  assert.match(api, /const post = async \(p, body, timeoutMs = 12000\)/)
  assert.doesNotMatch(api, /if \(!r\.ok\) return \{ ok: false, 说: '请求超时或宿主无响应' \}/)
  const postBlock = blockBetween(api, 'const post = async', 'const h = React.createElement')
  assert.match(postBlock, /读错误信息\(r\)/)
  assert.match(postBlock, /组装错误\(r\.status, 详情\)/)

  const stateSrc = clientStateSrc()
  assert.match(stateSrc, /状态轮询ref/)
  assert.match(stateSrc, /状态在途ref/)
  assert.match(stateSrc, /日志轮询ref/)
  assert.match(stateSrc, /日志在途ref/)
  assert.match(stateSrc, /document\.hidden/)
  assert.match(stateSrc, /visibilitychange/)
  assert.match(stateSrc, /卸载ref\.current/)
  assert.match(stateSrc, /状态码 === 401 \|\| 状态码 === 403 \|\| 状态码 >= 500/)
  assert.doesNotMatch(stateSrc, /setInterval\(拉/)
  assert.doesNotMatch(stateSrc, /setInterval\(拉一次/)
  const built = builtClient()
  assert.match(built, /const get = async \(p, timeoutMs = 10000\)/)
  assert.match(built, /状态轮询ref/)
  assert.match(built, /日志轮询ref/)
})

test('FE-04：重绘建议只回填一次且图片/批量网格 DOM 无变更不重写', () => {
  const html = workbenchHtml()
  assert.match(html, /filledRedrawJobIds: new Set\(\)/)
  const redrawBlock = blockBetween(html, 'function renderRedrawProgress(job)', 'function renderBatchMonitor(batch)')
  assert.match(redrawBlock, /!state\.filledRedrawJobIds\.has\(job\.id\)/)
  assert.match(redrawBlock, /state\.filledRedrawJobIds\.add\(job\.id\)/)
  assert.doesNotMatch(redrawBlock, /job\._filled/)
  assert.match(redrawBlock, /getAttribute\('src'\) !== origSrc/)
  assert.match(redrawBlock, /getAttribute\('src'\) !== newSrc/)
  const batchBlock = blockBetween(html, 'function renderBatchMonitor(batch)', 'async function pollRetagStatus()')
  assert.match(batchBlock, /lastBatchGridFingerprint/)
  assert.match(batchBlock, /if \(state\.lastBatchGridFingerprint !== fingerprint\)/)
  assert.match(batchBlock, /grid\.innerHTML = batchHtml/)
  assert.match(html, /state\.filledRedrawJobIds\.delete\(r\.jobId\)/)
})

// ---------- FE-05 ~ FE-10 前端设置页 / 独立表情包工作台 P2/P3 回归守卫 ----------
const clientOverviewSrc = () => readRepoFile('lib/client_src/10_tab_overview.js')
const clientPersonaSrc = () => readRepoFile('lib/client_src/20_tab_group_persona.js')
const clientOpsSrc = () => readRepoFile('lib/client_src/50_view_ops.js')

test('FE-05：路由与权限页拆成具名卡片并移除魔法下标，首页同步挂载聊天名自动补全', () => {
  const overview = clientOverviewSrc()
  const persona = clientPersonaSrc()
  for (const fn of [
    '聊天名自动补全表', '会话路由卡片', '多工作区人设卡片', '身份与触发卡片',
    '外人安全隔离卡片', '网页版画图卡片', '画图底层参数卡片', '屏蔽规则卡片',
  ]) {
    assert.match(persona, new RegExp(`const ${fn} = \\(\\) =>`), `缺少具名卡片函数 ${fn}`)
  }
  assert.doesNotMatch(overview, /路由与权限页\(\)/)
  assert.match(overview, /聊天名自动补全表\(\)/)
  assert.match(overview, /会话路由卡片\(\)/)
  assert.match(overview, /wx-chat-names/)
  const groupPage = persona.slice(persona.indexOf('const 群管与人设页 = () =>'))
  assert.doesNotMatch(groupPage, /路由卡\[/)
  assert.match(groupPage, /聊天名自动补全表\(\)/)
  assert.match(groupPage, /多工作区人设卡片\(\)/)
  assert.match(groupPage, /身份与触发卡片\(\)/)
  assert.match(groupPage, /屏蔽规则卡片\(\)/)
  assert.match(groupPage, /外人安全隔离卡片\(\)/)
  const built = builtClient()
  assert.match(built, /const 聊天名自动补全表 = \(\) =>/)
  assert.match(built, /聊天名自动补全表\(\),\s*会话路由卡片\(\)/)
})

test('FE-06：运维日志计数改读日志摘要，过滤统一由 250ms 防抖 useEffect 触发一次查询', () => {
  const ops = clientOpsSrc()
  const state = clientStateSrc()
  assert.match(ops, /日志摘要\.hostLogBytes/)
  assert.match(ops, /日志摘要\.bridgeLogBytes/)
  assert.match(ops, /日志摘要\.recentErrorCount/)
  assert.doesNotMatch(ops, /桥接进程日志 \(\$\{进程日志\.length\}\)/)
  assert.doesNotMatch(ops, /宿主日志 \(\$\{宿主日志\.length\}\)/)
  assert.doesNotMatch(ops, /进程日志\.length|宿主日志\.length/)
  const filterBlock = blockBetween(state, 'const 改日志过滤 =', 'const 刷新日志 =')
  assert.doesNotMatch(filterBlock, /查日志\(/, '改日志过滤内不得立即触发查日志')
  const pollBlock = blockBetween(state, 'React.useEffect(() => {\n        if (!看运维) return undefined\n        let 已清理', 'if (!态) return')
  assert.match(pollBlock, /首次延迟 = 250/)
  assert.match(pollBlock, /文本变化/)
  assert.match(pollBlock, /调度\(首次延迟/)
  assert.doesNotMatch(state, /日志子页/, '死状态 日志子页 应已清理')
  assert.doesNotMatch(state, /设日志常驻级别/, '死函数 设日志常驻级别 应已清理')
})

test('FE-07：情绪网格本地重绘不重载人设，上传校验 8MB/进度/失败明细，pickErr 统一并加写按钮锁', () => {
  const html = workbenchHtml()
  const emoBlock = blockBetween(html, 'function renderEmotionGrid()', 'async function loadPersonasForBatch()')
  assert.match(emoBlock, /renderEmotionGrid\(\)/)
  assert.doesNotMatch(emoBlock, /loadPersonasForBatch\(\)/)
  assert.match(html, /const MAX_UPLOAD_BYTES = 8 \* 1024 \* 1024/)
  const uploadBlock = blockBetween(html, "$('uploadInput').onchange", "$('cleanSuspectBtn').onclick")
  assert.match(uploadBlock, /MAX_UPLOAD_BYTES/)
  assert.match(uploadBlock, /uploadBtn\.disabled = true/)
  assert.match(uploadBlock, /uploadBtn\.textContent = `上传中/)
  assert.match(uploadBlock, /failed\.push/)
  assert.match(uploadBlock, /pickErr\(r, '上传失败'\)/)
  assert.match(uploadBlock, /finally/)
  const pickBlock = blockBetween(html, 'function pickErr(r, fallback', 'let authNoticeAt = 0')
  assert.match(pickBlock, /r\.error \|\| r\.说 \|\| r\.message/)
  assert.match(pickBlock, /return fb/)
  const lockMarkers = [
    "$('edSaveBtn').onclick",
    'const runSingleRetag = async (apply, btn)',
    "$('edRedrawStartBtn').onclick",
    'const commitRedraw = async (mode, btn)',
    "$('startBatchGenBtn').onclick",
    "$('cleanSuspectBtn').onclick",
    "$('forceRetagPackBtn').onclick",
    "$('retagSelectedBtn').onclick",
  ]
  for (const marker of lockMarkers) {
    const idx = html.indexOf(marker)
    assert.ok(idx >= 0, `缺少 ${marker}`)
    const snippet = html.slice(idx, idx + 2400)
    assert.match(snippet, /disabled = true/, `${marker} 应有防重禁用`)
    assert.match(snippet, /finally\s*\{[\s\S]{0,220}disabled = false/, `${marker} 应在 finally 恢复按钮`)
  }
})

test('FE-08：批量导入 8MB/取消/纯 Base64，停桥自动保存后重置表单，存卡校验情绪保存', () => {
  const state = clientStateSrc()
  const ops = clientOpsSrc()
  const built = builtClient()
  assert.match(built, /const files = Array\.from\(\(e && e\.target && e\.target\.files\) \|\| \[\]\)/)
  const importBlock = blockBetween(state, 'const 处理批量导入 = async', 'const 执行补标 = async')
  assert.match(importBlock, /const files = Array\.from\(\(e && e\.target && e\.target\.files\) \|\| \[\]\)/)
  assert.match(importBlock, /8 \* 1024 \* 1024/)
  assert.match(importBlock, /卸载ref\.current/)
  assert.match(importBlock, /导入取消ref\.current/)
  assert.match(importBlock, /取消批量导入/)
  assert.match(importBlock, /原文\.slice\(逗号位 \+ 1\)/)
  const stopBlock = blockBetween(state, 'const 停 = async () => {', 'const 测发 = async () => {')
  assert.match(stopBlock, /设表单重置号\(\(n\) => n \+ 1\)/)
  const cardBlock = blockBetween(state, 'const 存卡 = async () => {', 'const 删卡 = async')
  assert.match(cardBlock, /const mr = await post\('\/profile'/)
  assert.match(cardBlock, /if \(!mr \|\| !mr\.ok\)/)
  assert.match(ops, /非令牌脏ref\.current/)
  assert.match(ops, /此前为空且无清空请求/)
  assert.match(ops, /if \(!此前为空且无清空请求 && !非令牌脏ref\.current\) 设脏2\(false\)/)
})

test('FE-09：现在刻 1s 定时器仅在运维页且限时 DEBUG 倒计时进行中启动', () => {
  const state = clientStateSrc()
  const timerBlock = blockBetween(state, 'const 日志摘要 = (态 && 态.日志摘要)', 'React.useEffect(() => {\n        if (!看运维) return undefined\n        let 已清理')
  assert.match(timerBlock, /const 调试进行中 =/)
  assert.match(timerBlock, /if \(!看运维 \|\| !调试进行中\) return undefined/)
  assert.match(timerBlock, /setInterval\(\(\) => 设现在刻\(Date\.now\(\)\), 1000\)/)
  assert.match(timerBlock, /\[看运维, 调试进行中\]/)
})

test('FE-10：抽屉统一 closeEditor 并支持 Esc，Tab3 刷新人设，新图库 ID 前端预校验', () => {
  const html = workbenchHtml()
  const closeBlock = blockBetween(html, 'function closeEditor()', 'function renderEditorTagChips')
  assert.match(closeBlock, /editorMask/)
  assert.match(closeBlock, /state\.editing = null/)
  assert.match(closeBlock, /state\.activeRedrawJobId = ''/)
  assert.match(html, /\$\('closeEditorBtn'\)\.onclick = \(\) => closeEditor\(\)/)
  assert.match(html, /\$\('editorMask'\)\.onclick = \(e\) => \{ if \(e\.target === \$\('editorMask'\)\) closeEditor\(\) \}/)
  assert.match(html, /e\.key !== 'Escape'/)
  assert.match(html, /if \(state\.tab === 'batch'\) loadPersonasForBatch\(\)/)
  assert.match(html, /const PACK_ID_RE = \/\^\[a-zA-Z0-9\]\[a-zA-Z0-9_-\]\{0,59\}\$\//)
  assert.match(html, /PACK_ID_RE\.test\(id\)/)
})
