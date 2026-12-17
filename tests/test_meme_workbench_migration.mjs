// Batch 2：旧 dsh-meme 图库探测与一键无损迁移集成单测
//   node --test tests/test_meme_workbench_migration.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-meme-migration-'))
process.env.DSH_HOME = tmp

const legacyUserRoot = path.join(tmp, 'meme-packs')
const bundledRoot = path.join(tmp, 'profiles', 'desktop', 'node_modules', 'dsh-meme', 'memes')

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}

function createLegacyDb(dbPath, rows) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(
      "CREATE TABLE memes (path TEXT PRIMARY KEY, tag TEXT, file_name TEXT, caption TEXT, keywords TEXT, mtime REAL, captioned_at REAL)",
    )
    const stmt = db.prepare(
      'INSERT INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    for (const r of rows) {
      stmt.run(r.path, r.tag, r.file_name, r.caption, r.keywords, r.mtime, r.captioned_at)
    }
  } finally {
    db.close()
  }
}

function setupLegacyFixtures() {
  const packA = path.join(legacyUserRoot, 'pack-legacy')
  writeFile(path.join(packA, '.dsh-remote.json'), JSON.stringify({ id: 'pack-legacy', remote: true }))
  writeFile(path.join(packA, 'manifest.json'), JSON.stringify({ id: 'pack-legacy', name: '旧远程包' }))
  writeFile(path.join(packA, 'memes', 'happy', 'a.png'), 'png-a-content')
  writeFile(path.join(packA, 'memes', 'sad', 'b.gif'), 'gif-b-content')
  writeFile(path.join(packA, 'memes', 'happy', 'orphan.webp'), 'webp-orphan-content')
  createLegacyDb(path.join(packA, 'index.db'), [
    { path: 'memes/happy/a.png', tag: 'happy', file_name: 'a.png', caption: '开心', keywords: 'happy 开心', mtime: 111, captioned_at: 222 },
    { path: 'memes/sad/b.gif', tag: 'sad', file_name: 'b.gif', caption: '难过', keywords: 'sad 难过', mtime: 333, captioned_at: null },
  ])

  const packB = path.join(bundledRoot, 'pack-bundled')
  writeFile(path.join(packB, 'manifest.json'), JSON.stringify({ id: 'pack-bundled', name: '内置包' }))
  writeFile(path.join(packB, 'memes', 'daily', 'c.png'), 'png-c-content')
  createLegacyDb(path.join(packB, 'index.db'), [
    { path: 'memes/daily/c.png', tag: 'daily', file_name: 'c.png', caption: '日常', keywords: 'daily 日常', mtime: 444, captioned_at: 555 },
  ])

  writeFile(
    path.join(tmp, 'dsh-expression.json'),
    JSON.stringify({ packId: 'pack-legacy', enabledPacks: ['pack-legacy', 'pack-bundled'] }),
  )
}

setupLegacyFixtures()

const logs = []
let refreshCalls = 0
const fakeRt = {
  记账(msg) { logs.push(String(msg || '')) },
  async 刷表情表() { refreshCalls += 1 },
  读配置() { return {} },
  读偷图库() { return { items: [], pending: [], blocked: [] } },
  写偷图库() {},
  读客串参考图库() { return [] },
  async 获取文件指纹() { return {} },
  async 检查表情包重复与拉黑() { return { ok: true, duplicate: false } },
  async 偷表情进图库() { return { ok: true } },
  async 删除图库表情() { return { ok: true } },
  async 更新图库表情元数据() { return { ok: true } },
  解析表情本地路径() { return '' },
  async 精炼贴纸元数据() { return {} },
}

const serviceMod = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'meme_workbench_service.js')).href)
const { createMemeWorkbenchService } = serviceMod
const rt = createMemeWorkbenchService(fakeRt)
const selfRoot = path.join(tmp, 'wechat-memes')
const metaFile = path.join(selfRoot, 'packs-meta.json')

after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
})

test('探测旧图库迁移状态：识别未迁移旧包与易失标记', () => {
  const status = rt.探测旧图库迁移状态()
  assert.equal(status.selfRoot, selfRoot)
  assert.equal(status.hasPendingLegacy, true)
  assert.equal(status.migrated, false)
  assert.equal(status.selfPackCount, 0)
  assert.equal(status.legacyPackCount, 2)
  const byId = new Map(status.legacyPacks.map((p) => [p.id, p]))
  assert.equal(byId.get('pack-legacy').isVolatile, true)
  assert.equal(byId.get('pack-legacy').needsMigration, true)
  assert.equal(byId.get('pack-bundled').isVolatile, false)
  assert.equal(byId.get('pack-bundled').needsMigration, true)
})

test('执行旧图库一键迁移：剥离易失标记、补齐扩展列、继承启用包并可写', async () => {
  const res = await rt.执行旧图库一键迁移()
  assert.equal(res.ok, true)
  assert.equal(res.migratedPacks, 2)
  assert.equal(res.copiedFiles, 4)
  assert.deepEqual(res.errors, [])
  assert.equal(refreshCalls, 1)

  // 目标包存在干净 manifest.json 且绝不含 .dsh-remote.json
  const selfA = path.join(selfRoot, 'pack-legacy')
  assert.ok(fs.existsSync(path.join(selfA, 'manifest.json')))
  assert.equal(fs.existsSync(path.join(selfA, '.dsh-remote.json')), false)
  assert.equal(fs.existsSync(path.join(selfRoot, 'pack-bundled', '.dsh-remote.json')), false)
  assert.equal(fs.readFileSync(path.join(selfA, 'memes', 'happy', 'a.png'), 'utf8'), 'png-a-content')
  assert.equal(fs.readFileSync(path.join(selfA, 'memes', 'happy', 'orphan.webp'), 'utf8'), 'webp-orphan-content')

  // 扩展列补齐
  for (const pid of ['pack-legacy', 'pack-bundled']) {
    const db = new DatabaseSync(path.join(selfRoot, pid, 'index.db'))
    try {
      const cols = new Set(db.prepare('PRAGMA table_info(memes)').all().map((c) => String(c.name)))
      for (const col of ['ocr_text', 'source', 'updated_at', 'quality_flag']) {
        assert.ok(cols.has(col), `${pid} index.db 缺少扩展列 ${col}`)
      }
      if (pid === 'pack-legacy') {
        const rows = db.prepare('SELECT path, caption, source, captioned_at FROM memes ORDER BY path').all()
        assert.equal(rows.length, 3)
        const orphan = rows.find((r) => r.path === 'memes/happy/orphan.webp')
        assert.ok(orphan)
        assert.equal(orphan.captioned_at, null)
        assert.equal(orphan.source, 'migrated')
      }
    } finally {
      db.close()
    }
  }

  // packs-meta.json 继承旧 enabledPacks 并记录迁移时间
  assert.ok(fs.existsSync(metaFile))
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
  assert.ok(Number(meta.migratedAt) > 0)
  assert.deepEqual(meta.enabledPacks, ['pack-legacy', 'pack-bundled'])

  // 全部可写 + 状态转为已迁移
  const summary = rt.列出图库汇总()
  for (const p of summary.packs) {
    assert.equal(p.writable, true, `自管包 ${p.id} 应可写`)
  }
  const status = rt.探测旧图库迁移状态()
  assert.equal(status.migrated, true)
  assert.equal(status.hasPendingLegacy, false)
  assert.equal(status.selfMemeCount, 4)
})

test('二次迁移幂等：不重复复制、不覆盖人工修改的 caption', async () => {
  const dbPath = path.join(selfRoot, 'pack-legacy', 'index.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare("UPDATE memes SET caption = ? WHERE path = ?").run('人工改过的标题', 'memes/happy/a.png')
  } finally {
    db.close()
  }
  const before = refreshCalls
  const res = await rt.执行旧图库一键迁移()
  assert.equal(res.ok, true)
  assert.equal(res.copiedFiles, 0)
  assert.equal(res.skippedDuplicates, 4)
  assert.equal(refreshCalls, before + 1)

  const db2 = new DatabaseSync(dbPath)
  try {
    const row = db2.prepare('SELECT caption FROM memes WHERE path = ?').get('memes/happy/a.png')
    assert.equal(row.caption, '人工改过的标题')
    const cnt = db2.prepare('SELECT COUNT(1) AS c FROM memes').get()
    assert.equal(Number(cnt.c), 3)
  } finally {
    db2.close()
  }
})
