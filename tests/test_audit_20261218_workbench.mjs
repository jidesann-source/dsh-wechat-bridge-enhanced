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
