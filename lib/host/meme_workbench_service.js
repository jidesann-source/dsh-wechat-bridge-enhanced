// lib/host/meme_workbench_service.js — 独立表情包工作台宿主服务
// 严格遵守 tests/test_arch_host.mjs：禁止 import 除 ./constants.js 以外的同级 ./ 模块，跨模块走 rt.* 与 lazyProxy。
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  unlinkSync,
  copyFileSync,
  statSync,
  realpathSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve, sep, extname, dirname, basename as 取文件名 } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { 看图详情, 准备图片 } from '../vision.js'
import { atomicWriteJsonSync } from '../host_ops.js'
import {
  sanitizeMemeTag,
  sanitizeMemeText,
  buildStickerLearnMeta,
  upsertStolenSticker,
  removeStolenSticker,
  addBlockedSticker,
  normalizePersonaList,
  isValidMemePackId,
  isSafeRelMemePath,
  isSafeDrawFileName,
  normalizeMemeWorkbenchUrl,
  assessMemeQuality,
  filterMemeRowsByMode,
  buildMemeRetagVisionPrompt,
  parseMemeRetagResult,
  buildWorkbenchRedrawInstruction,
  buildBatchEmotionPrompt,
  normalizeWorkbenchBatchInput,
  DEFAULT_STICKER_EMOTIONS,
} from '../host_logic.js'
import {
  目录,
  宿主模块根,
  出站画图目录,
  自管表情库目录,
  自管表情库设置文件,
  重绘暂存目录,
  路由前缀,
  掐短,
  lazyProxy,
} from './constants.js'

const MAX_RETAG_JOBS = 20
const MAX_REDRAW_JOBS = 40
const MAX_BATCH_JOBS = 20
const MAX_REDRAW_NAME_RETRIES = 50
const MAX_WORKBENCH_STATIC_BYTES = 20 * 1024 * 1024

// 批量重标并发互斥：模块级共享，供本服务与后续 http_routes.js 直接复用。
const 重标运行中包 = new Map()
let 迁移单飞中 = false

function 校验真实路径在根内(rootDir, targetPath) {
  try {
    const realRoot = realpathSync(rootDir)
    const realTarget = realpathSync(targetPath)
    const base = realRoot.toLowerCase()
    const prefix = base.endsWith(sep) ? base : base + sep
    const target = realTarget.toLowerCase()
    if (target !== base && !target.startsWith(prefix)) return ''
    return realTarget
  } catch (error) {
    return ''
  }
}

function 路径真实包含(rootDir, targetPath) {
  try {
    const realRoot = realpathSync(rootDir)
    const realTarget = realpathSync(targetPath)
    const base = realRoot.toLowerCase()
    const prefix = base.endsWith(sep) ? base : base + sep
    return realTarget.toLowerCase().startsWith(prefix)
  } catch (error) {
    return false
  }
}

function 校验静态图片文件(rootDir, targetPath) {
  try {
    const real = 校验真实路径在根内(rootDir, targetPath)
    if (!real) return ''
    const st = statSync(real)
    if (!st.isFile() || st.size > MAX_WORKBENCH_STATIC_BYTES) return ''
    return real
  } catch (error) {
    return ''
  }
}

/** 以模块级「重标运行中包」实现单飞互斥执行回调；供批量重标与路由层共用。 */
export async function withPackRetagLock(packId, fn) {
  const pid = String(packId == null ? '' : packId).trim()
  if (!isValidMemePackId(pid)) return { ok: false, error: '图库 ID 不合法' }
  if (typeof fn !== 'function') return { ok: false, error: '缺少回调函数' }
  if (重标运行中包.has(pid)) {
    return { ok: false, error: `该图库已有批量重标任务在运行（${重标运行中包.get(pid)}），请等待完成或先取消` }
  }
  const token = `retag-lock-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  重标运行中包.set(pid, token)
  try {
    return await fn()
  } finally {
    if (重标运行中包.get(pid) === token) 重标运行中包.delete(pid)
  }
}

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

function 算BufferSha1(buf) {
  return createHash('sha1').update(buf).digest('hex')
}

function 算本地Sha1(fp) {
  try {
    return 算BufferSha1(readFileSync(fp))
  } catch (error) {
    return ''
  }
}

function 扫目录图片(baseDir, subDir = '') {
  const out = []
  const dir = subDir ? join(baseDir, subDir) : baseDir
  if (!existsSync(dir)) return out
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch (error) { entries = [] }
  for (const ent of entries) {
    if (!ent || !ent.name || ent.name.startsWith('.')) continue
    const rel = subDir ? `${subDir}/${ent.name}` : ent.name
    if (ent.isDirectory()) {
      out.push(...扫目录图片(baseDir, rel))
    } else if (ent.isFile() && /\.(?:jpe?g|png|gif|webp)$/i.test(ent.name)) {
      out.push(rel.replace(/\\/g, '/'))
    }
  }
  return out
}

export function createMemeWorkbenchService(rt) {
  const drawManager = lazyProxy(() => rt.drawManager)
  const 记账 = (...a) => rt.记账(...a)
  const 读配置 = (...a) => rt.读配置(...a)
  const 刷表情表 = (...a) => rt.刷表情表(...a)
  const 宿主看图选项 = (...a) => rt.宿主看图选项(...a)
  const 精炼贴纸元数据 = (...a) => rt.精炼贴纸元数据(...a)
  const 读偷图库 = (...a) => rt.读偷图库(...a)
  const 写偷图库 = (...a) => rt.写偷图库(...a)
  const 读客串参考图库 = (...a) => rt.读客串参考图库(...a)
  const 获取文件指纹 = (...a) => rt.获取文件指纹(...a)
  const 检查表情包重复与拉黑 = (...a) => rt.检查表情包重复与拉黑(...a)
  const 偷表情进图库 = (...a) => rt.偷表情进图库(...a)
  const 更新图库表情元数据 = (...a) => rt.更新图库表情元数据(...a)
  const 删除图库表情 = (...a) => rt.删除图库表情(...a)
  const 解析表情本地路径 = (...a) => rt.解析表情本地路径(...a)

  const 重标任务表 = new Map()
  const 重绘任务表 = new Map()
  const 批量造图任务表 = new Map()
  let 调度器运行中 = false

  const 裁剪任务Map = (map, max, onEvict) => {
    while (map.size > max) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      const value = map.get(oldest)
      map.delete(oldest)
      if (typeof onEvict === 'function') {
        try { onEvict(value, oldest) } catch (error) {}
      }
    }
  }

  const 清理重绘暂存文件 = (rec) => {
    const name = String((rec && rec.stagedFileName) || '').trim()
    if (!name) return
    try {
      const root = resolve(重绘暂存目录)
      const fp = resolve(join(root, name))
      if (!fp.toLowerCase().startsWith((root + sep).toLowerCase())) return
      if (existsSync(fp)) unlinkSync(fp)
    } catch (error) {}
  }

  // ---------- 1. SQLite 扩展列守卫 & 自管元配置 ----------

  const 确保表情库表结构 = (db) => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS memes ('
      + 'path TEXT PRIMARY KEY, tag TEXT NOT NULL DEFAULT \'wechat\', file_name TEXT NOT NULL DEFAULT \'\', '
      + 'caption TEXT NOT NULL DEFAULT \'\', keywords TEXT NOT NULL DEFAULT \'\', mtime REAL DEFAULT 0, '
      + 'captioned_at REAL, ocr_text TEXT DEFAULT \'\', source TEXT DEFAULT \'local\', '
      + 'updated_at REAL DEFAULT 0, quality_flag TEXT DEFAULT \'\')',
    )
    const cols = new Set(
      (db.prepare('PRAGMA table_info(memes)').all() || []).map((c) => String((c && c.name) || '')),
    )
    if (!cols.has('ocr_text')) db.exec("ALTER TABLE memes ADD COLUMN ocr_text TEXT DEFAULT ''")
    if (!cols.has('source')) db.exec("ALTER TABLE memes ADD COLUMN source TEXT DEFAULT 'local'")
    if (!cols.has('updated_at')) db.exec('ALTER TABLE memes ADD COLUMN updated_at REAL DEFAULT 0')
    if (!cols.has('quality_flag')) db.exec("ALTER TABLE memes ADD COLUMN quality_flag TEXT DEFAULT ''")
  }

  const 读自管表情设置 = () => {
    try {
      if (existsSync(自管表情库设置文件)) {
        const raw = JSON.parse(String(readFileSync(自管表情库设置文件, 'utf8')).replace(/^\uFEFF/, ''))
        if (raw && typeof raw === 'object') return raw
      }
    } catch (error) {}
    return {
      version: 1,
      defaultPackId: 'dsh-meme-user',
      enabledPacks: null,
      migratedAt: 0,
    }
  }

  const 写自管表情设置 = (patch = {}) => {
    mkdirSync(自管表情库目录, { recursive: true })
    const next = { ...读自管表情设置(), ...patch, version: 1 }
    atomicWriteJsonSync(自管表情库设置文件, next, { spaces: 2 })
    return next
  }

  const 确保自管图库目录 = (packId, name = '') => {
    if (!isValidMemePackId(packId)) throw new Error('图库 ID 不合法')
    const packRoot = join(自管表情库目录, packId)
    mkdirSync(join(packRoot, 'memes'), { recursive: true })
    const mfPath = join(packRoot, 'manifest.json')
    if (!existsSync(mfPath)) {
      const displayName = sanitizeMemeText(name, 40) || (packId === 'dsh-meme-user' ? '我的收藏' : packId)
      writeFileSync(
        mfPath,
        JSON.stringify({
          id: packId,
          name: displayName,
          version: '1.0.0',
          createdAt: Date.now(),
        }, null, 2),
        'utf8',
      )
    }
    const dbPath = join(packRoot, 'index.db')
    let db = null
    try {
      db = new DatabaseSync(dbPath)
      确保表情库表结构(db)
    } finally {
      try { if (db) db.close() } catch (error) {}
    }
    return { packRoot, dbPath }
  }

  const 读包展示名 = (packDir, packId) => {
    if (packId === 'dsh-meme-user') return '我的收藏'
    try {
      const mf = join(packDir, 'manifest.json')
      if (existsSync(mf)) {
        const o = JSON.parse(String(readFileSync(mf, 'utf8')).replace(/^\uFEFF/, ''))
        if (o && (o.name || o.title)) return String(o.name || o.title).trim()
      }
    } catch (error) {}
    return packId
  }

  // ---------- 2. 旧 dsh-meme 图库探测与一键无损迁移 ----------

  const 列出旧图库源 = () => {
    const roots = [
      { dir: join(目录, 'meme-packs'), source: 'dsh-meme-packs' },
      { dir: join(宿主模块根, 'dsh-meme', 'memes'), source: 'dsh-meme-bundled' },
    ]
    const seen = new Map()
    for (const { dir: rootDir, source } of roots) {
      if (!existsSync(rootDir)) continue
      let ents = []
      try { ents = readdirSync(rootDir, { withFileTypes: true }) } catch (error) { ents = [] }
      for (const ent of ents) {
        if (!ent || !ent.isDirectory()) continue
        const pid = String(ent.name || '').trim()
        if (!isValidMemePackId(pid) || seen.has(pid)) continue
        const pDir = join(rootDir, pid)
        const dbPath = join(pDir, 'index.db')
        const mfPath = join(pDir, 'manifest.json')
        if (!existsSync(dbPath) && !existsSync(mfPath) && !existsSync(join(pDir, 'memes'))) continue
        let count = 0
        if (existsSync(dbPath)) {
          let db = null
          try {
            db = new DatabaseSync(dbPath)
            const r = db.prepare('SELECT COUNT(1) AS c FROM memes').get()
            count = Number((r && r.c) || 0)
          } catch (error) {
            count = 0
          } finally {
            try { if (db) db.close() } catch (error) {}
          }
        }
        if (!count) {
          count = 扫目录图片(join(pDir, 'memes')).length
        }
        seen.set(pid, {
          id: pid,
          name: 读包展示名(pDir, pid),
          dir: pDir,
          source,
          count,
          isVolatile: existsSync(join(pDir, '.dsh-remote.json')),
        })
      }
    }
    return [...seen.values()]
  }

  const 探测旧图库迁移状态 = () => {
    const meta = 读自管表情设置()
    const legacyPacks = 列出旧图库源()
    const selfPacks = []
    let selfMemeCount = 0
    if (existsSync(自管表情库目录)) {
      let ents = []
      try { ents = readdirSync(自管表情库目录, { withFileTypes: true }) } catch (error) { ents = [] }
      for (const ent of ents) {
        if (!ent || !ent.isDirectory() || ent.name.startsWith('.')) continue
        const pid = String(ent.name).trim()
        if (!isValidMemePackId(pid)) continue
        const pDir = join(自管表情库目录, pid)
        const dbPath = join(pDir, 'index.db')
        let count = 0
        if (existsSync(dbPath)) {
          let db = null
          try {
            db = new DatabaseSync(dbPath)
            const r = db.prepare('SELECT COUNT(1) AS c FROM memes').get()
            count = Number((r && r.c) || 0)
          } catch (error) {} finally {
            try { if (db) db.close() } catch (error) {}
          }
        }
        selfMemeCount += count
        selfPacks.push({ id: pid, name: 读包展示名(pDir, pid), count })
      }
    }
    const selfMap = new Map(selfPacks.map((p) => [p.id, p.count]))
    const enrichedLegacy = legacyPacks.map((p) => ({
      id: p.id,
      name: p.name,
      source: p.source,
      count: p.count,
      isVolatile: p.isVolatile,
      migratedCount: selfMap.get(p.id) || 0,
      needsMigration: (selfMap.get(p.id) || 0) < p.count,
    }))
    const legacyMemeCount = enrichedLegacy.reduce((acc, p) => acc + p.count, 0)
    const pendingPacks = enrichedLegacy.filter((p) => p.needsMigration)
    return {
      selfRoot: 自管表情库目录,
      migrated: Boolean(meta.migratedAt > 0 && pendingPacks.length === 0),
      migratedAt: Number(meta.migratedAt || 0),
      hasPendingLegacy: pendingPacks.length > 0,
      selfPackCount: selfPacks.length,
      selfMemeCount,
      legacyPackCount: enrichedLegacy.length,
      legacyMemeCount,
      legacyPacks: enrichedLegacy,
    }
  }

  const 执行旧图库一键迁移 = async ({ packIds = null, overwriteMeta = false } = {}) => {
    if (迁移单飞中) {
      return { ok: false, busy: true, error: '旧图库迁移正在进行中，请稍候再试', status: 探测旧图库迁移状态() }
    }
    迁移单飞中 = true
    try {
    const legacyPacks = 列出旧图库源()
    const filterSet = Array.isArray(packIds) && packIds.length
      ? new Set(packIds.map((x) => String(x || '').trim()).filter(Boolean))
      : null
    const targets = filterSet ? legacyPacks.filter((p) => filterSet.has(p.id)) : legacyPacks

    let migratedPacks = 0
    let copiedFiles = 0
    let skippedDuplicates = 0
    let indexedRows = 0
    const errors = []

    for (const lp of targets) {
      let dstDb = null
      try {
        const { packRoot, dbPath } = 确保自管图库目录(lp.id, lp.name)
        // 写入干净的 manifest.json（明确去掉 .dsh-remote.json 易失标记）
        writeFileSync(
          join(packRoot, 'manifest.json'),
          JSON.stringify({
            id: lp.id,
            name: lp.name,
            version: '1.0.0',
            migratedFrom: lp.source,
            migratedAt: Date.now(),
          }, null, 2),
          'utf8',
        )
        const remoteMarker = join(packRoot, '.dsh-remote.json')
        if (existsSync(remoteMarker)) {
          try { unlinkSync(remoteMarker) } catch (error) {}
        }

        // 收集目标包已有 relPath 与 SHA1，确保幂等不重复搬运、不覆写人工编辑
        dstDb = new DatabaseSync(dbPath)
        确保表情库表结构(dstDb)
        const existingRows = dstDb.prepare('SELECT path FROM memes').all() || []
        const existingRelSet = new Set(existingRows.map((r) => String(r.path || '').replace(/\\/g, '/')))
        const existingSha1Set = new Set()
        for (const rel of existingRelSet) {
          const fp = join(packRoot, rel)
          if (existsSync(fp) && 路径真实包含(packRoot, fp)) {
            const h = 算本地Sha1(fp)
            if (h) existingSha1Set.add(h)
          }
        }

        // 读取旧包 index.db + 磁盘孤图
        const srcRowMap = new Map()
        const srcDbPath = join(lp.dir, 'index.db')
        if (existsSync(srcDbPath)) {
          let srcDb = null
          try {
            srcDb = new DatabaseSync(srcDbPath)
            const rows = srcDb.prepare('SELECT path, tag, file_name, caption, keywords, mtime, captioned_at FROM memes').all() || []
            for (const r of rows) {
              const rel = String((r && r.path) || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
              if (!isSafeRelMemePath(rel)) continue
              srcRowMap.set(rel, r)
            }
          } catch (error) {} finally {
            try { if (srcDb) srcDb.close() } catch (error) {}
          }
        }
        for (const relSub of 扫目录图片(join(lp.dir, 'memes'))) {
          const rel = `memes/${relSub}`
          if (!isSafeRelMemePath(rel) || srcRowMap.has(rel)) continue
          const parts = relSub.split('/')
          srcRowMap.set(rel, {
            path: rel,
            tag: parts.length > 1 ? sanitizeMemeTag(parts[0], 'wechat') : 'wechat',
            file_name: 取文件名(rel),
            caption: '',
            keywords: '',
            mtime: Date.now(),
            captioned_at: null,
          })
        }

        const insertStmt = dstDb.prepare(
          'INSERT OR IGNORE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        const overwriteStmt = dstDb.prepare(
          'UPDATE memes SET tag = ?, caption = ?, keywords = ?, mtime = ?, captioned_at = ?, updated_at = ? WHERE path = ?',
        )
        try {
          // 整个包一次事务，避免数百张图逐行同步写入长时间锁住主线程；失败整包回滚。
          dstDb.exec('BEGIN IMMEDIATE')
          for (const [rel, row] of srcRowMap.entries()) {
            const srcFile = resolve(join(lp.dir, rel))
            if (!existsSync(srcFile) || !路径真实包含(lp.dir, srcFile)) continue
            if (existingRelSet.has(rel)) {
              if (overwriteMeta) {
                overwriteStmt.run(
                  sanitizeMemeTag(row.tag, 'wechat'),
                  String(row.caption || ''),
                  String(row.keywords || ''),
                  Number(row.mtime) || Date.now(),
                  row.captioned_at == null ? null : Number(row.captioned_at),
                  Date.now(),
                  rel,
                )
              }
              skippedDuplicates += 1
              continue
            }
            const sha1 = 算本地Sha1(srcFile)
            if (sha1 && existingSha1Set.has(sha1)) {
              skippedDuplicates += 1
              continue
            }
            const dstFile = resolve(join(packRoot, rel))
            mkdirSync(dirname(dstFile), { recursive: true })
            if (existsSync(dstFile)) {
              if (!路径真实包含(packRoot, dstFile)) continue
            } else if (!路径真实包含(packRoot, dirname(dstFile))) {
              continue
            }
            copyFileSync(srcFile, dstFile)
            copiedFiles += 1
            if (sha1) existingSha1Set.add(sha1)
            existingRelSet.add(rel)

            const res = insertStmt.run(
              rel,
              sanitizeMemeTag(row.tag, 'wechat'),
              String(row.file_name || 取文件名(rel)),
              String(row.caption || ''),
              String(row.keywords || ''),
              Number(row.mtime) || Date.now(),
              row.captioned_at == null ? null : Number(row.captioned_at),
              '',
              'migrated',
              Date.now(),
              '',
            )
            if (res && res.changes) indexedRows += 1
          }
          dstDb.exec('COMMIT')
        } catch (txError) {
          try { dstDb.exec('ROLLBACK') } catch (rollbackError) {}
          throw txError
        }
        migratedPacks += 1
      } catch (error) {
        errors.push({ packId: lp.id, error: String((error && error.message) || error).slice(0, 140) })
      } finally {
        // dstDb 在打开后任何异常（含建表/查询/事务失败）都必须关闭，Windows 下防文件锁残留。
        try { if (dstDb) dstDb.close() } catch (error) {}
      }
    }

    // 首次迁移时继承一次旧 dsh-expression.json 的 enabledPacks，此后完全自管
    const curMeta = 读自管表情设置()
    let inheritedEnabled = curMeta.enabledPacks
    if (!Array.isArray(inheritedEnabled)) {
      try {
        const legacyCfgPath = join(目录, 'dsh-expression.json')
        if (existsSync(legacyCfgPath)) {
          const raw = JSON.parse(String(readFileSync(legacyCfgPath, 'utf8')).replace(/^\uFEFF/, ''))
          if (Array.isArray(raw && raw.enabledPacks) && raw.enabledPacks.length) {
            inheritedEnabled = raw.enabledPacks.map((x) => String(x || '').trim()).filter(isValidMemePackId)
          }
        }
      } catch (error) {}
    }
    写自管表情设置({
      migratedAt: Date.now(),
      ...(Array.isArray(inheritedEnabled) ? { enabledPacks: inheritedEnabled } : {}),
    })
    await 刷表情表()
    记账(`[图库迁移] 完成：迁移 ${migratedPacks} 个包，复制 ${copiedFiles} 张图，跳过重复 ${skippedDuplicates} 张`)
    return {
      ok: errors.length === 0 || copiedFiles > 0 || migratedPacks > 0,
      migratedPacks,
      copiedFiles,
      skippedDuplicates,
      indexedRows,
      errors,
      status: 探测旧图库迁移状态(),
    }
    } finally {
      迁移单飞中 = false
    }
  }

  // ---------- 3. 图库浏览、编辑与删除 ----------

  const 读自管包全行 = (packId) => {
    if (!isValidMemePackId(packId)) return { ok: false, error: '图库 ID 不合法', rows: [] }
    const packRoot = join(自管表情库目录, packId)
    const dbPath = join(packRoot, 'index.db')
    if (!existsSync(dbPath)) {
      return { ok: true, packRoot, rows: [] }
    }
    let db = null
    try {
      db = new DatabaseSync(dbPath)
      确保表情库表结构(db)
      const rows = db.prepare(
        'SELECT path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag FROM memes ORDER BY COALESCE(updated_at, mtime, 0) DESC, path ASC',
      ).all() || []
      return { ok: true, packRoot, rows }
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error).slice(0, 120), rows: [] }
    } finally {
      try { if (db) db.close() } catch (error) {}
    }
  }

  const 列出图库汇总 = ({ includeRows = false } = {}) => {
    确保自管图库目录('dsh-meme-user', '我的收藏')
    const meta = 读自管表情设置()
    const enabledSet = Array.isArray(meta.enabledPacks) && meta.enabledPacks.length
      ? new Set(meta.enabledPacks)
      : null
    const packs = []
    const rowsByPack = includeRows ? {} : null
    let ents = []
    try { ents = readdirSync(自管表情库目录, { withFileTypes: true }) } catch (error) { ents = [] }
    for (const ent of ents) {
      if (!ent || !ent.isDirectory() || ent.name.startsWith('.')) continue
      const pid = String(ent.name).trim()
      if (!isValidMemePackId(pid)) continue
      const pDir = join(自管表情库目录, pid)
      const r = 读自管包全行(pid)
      if (rowsByPack) rowsByPack[pid] = r.rows
      let untaggedCount = 0
      let suspectCount = 0
      for (const row of r.rows) {
        const q = assessMemeQuality(row).status
        if (q === 'untagged') untaggedCount += 1
        else if (q === 'suspect') suspectCount += 1
      }
      packs.push({
        id: pid,
        name: 读包展示名(pDir, pid),
        count: r.rows.length,
        untaggedCount,
        suspectCount,
        writable: true,
        enabled: enabledSet ? enabledSet.has(pid) : true,
      })
    }
    packs.sort((a, b) => (a.id === 'dsh-meme-user' ? -1 : b.id === 'dsh-meme-user' ? 1 : b.count - a.count))
    return {
      ok: true,
      defaultPackId: meta.defaultPackId || 'dsh-meme-user',
      enabledPacks: Array.isArray(meta.enabledPacks) ? meta.enabledPacks : packs.map((p) => p.id),
      migrated: Boolean(meta.migratedAt > 0),
      packs,
      ...(rowsByPack ? { rowsByPack } : {}),
    }
  }

  const 浏览图库条目 = ({ packId = '', q = '', tag = '', quality = 'all', page = 1, pageSize = 60 } = {}) => {
    const summary = 列出图库汇总({ includeRows: true })
    const targetPackIds = packId && packId !== 'all'
      ? (isValidMemePackId(packId) ? [packId] : [])
      : summary.packs.map((p) => p.id)

    const stolenStore = 读偷图库()
    const stolenPathSet = new Set(
      stolenStore.items.map((x) => String(x.memePath || `${x.packId || 'dsh-meme-user'}/${x.relPath || ''}`)),
    )

    const allRows = []
    const tagSet = new Set()
    const qualityCounts = { all: 0, untagged: 0, suspect: 0, ok: 0 }
    for (const pid of targetPackIds) {
      const rows = (summary.rowsByPack && summary.rowsByPack[pid]) || []
      for (const row of rows) {
        const rel = String(row.path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
        if (!rel) continue
        const qual = assessMemeQuality(row)
        const item = {
          packId: pid,
          relPath: rel,
          memePath: `${pid}/${rel}`,
          url: normalizeMemeWorkbenchUrl(pid, rel, 路由前缀),
          tag: String(row.tag || 'wechat'),
          fileName: String(row.file_name || 取文件名(rel)),
          caption: String(row.caption || ''),
          keywords: String(row.keywords || ''),
          ocrText: String(row.ocr_text || ''),
          source: String(row.source || 'local'),
          captionedAt: row.captioned_at == null ? null : Number(row.captioned_at),
          updatedAt: Number(row.updated_at || row.mtime || 0),
          quality: qual.status,
          qualityReasons: qual.reasons,
          qualityFlag: String(row.quality_flag || ''),
          isStolen: stolenPathSet.has(`${pid}/${rel}`),
        }
        if (item.tag) tagSet.add(item.tag)
        qualityCounts.all += 1
        qualityCounts[qual.status] = (qualityCounts[qual.status] || 0) + 1
        allRows.push(item)
      }
    }

    const qLow = String(q || '').trim().toLowerCase()
    const tagLow = String(tag || '').trim().toLowerCase()
    const qualLow = String(quality || 'all').trim().toLowerCase()
    const filtered = allRows.filter((item) => {
      if (tagLow && item.tag.toLowerCase() !== tagLow) return false
      if (qualLow && qualLow !== 'all' && item.quality !== qualLow) return false
      if (qLow) {
        const hay = `${item.caption} ${item.keywords} ${item.ocrText} ${item.tag} ${item.fileName}`.toLowerCase()
        if (!hay.includes(qLow)) return false
      }
      return true
    })

    const pSize = Math.min(200, Math.max(12, Math.floor(Number(pageSize) || 60)))
    const pNum = Math.max(1, Math.floor(Number(page) || 1))
    const start = (pNum - 1) * pSize
    return {
      ok: true,
      packId: packId || 'all',
      total: filtered.length,
      page: pNum,
      pageSize: pSize,
      tags: [...tagSet].sort(),
      qualityCounts,
      items: filtered.slice(start, start + pSize),
    }
  }

  const 同步偷图索引元数据 = (packId, relPath, { tag, caption }) => {
    const store = 读偷图库()
    const hit = store.items.find((x) => (
      x.memePath === `${packId}/${relPath}`
      || (x.relPath === relPath && String(x.packId || 'dsh-meme-user') === packId)
    ))
    if (!hit) return false
    const next = upsertStolenSticker(store, {
      md5: hit.md5,
      packId: hit.packId || packId,
      relPath: hit.relPath || relPath,
      memePath: hit.memePath || `${packId}/${relPath}`,
      caption,
      tag,
    })
    写偷图库(next)
    return true
  }

  const 同步偷图改名记录 = (packId, oldRelPath, newRelPath) => {
    const oldRel = String(oldRelPath || '')
    const newRel = String(newRelPath || '')
    if (!oldRel || !newRel || oldRel === newRel) return false
    const store = 读偷图库()
    const base = store && typeof store === 'object' ? store : {}
    const items = Array.isArray(base.items) ? base.items : []
    const oldMemePath = `${packId}/${oldRel}`
    let changed = false
    const nextItems = items.map((item) => {
      if (!item || typeof item !== 'object') return item
      const samePack = String(item.packId || 'dsh-meme-user') === packId
      const hit = String(item.memePath || '') === oldMemePath
        || (samePack && String(item.relPath || '') === oldRel)
      if (!hit) return item
      changed = true
      return { ...item, relPath: newRel, memePath: `${packId}/${newRel}` }
    })
    if (changed) 写偷图库({ ...base, items: nextItems })
    return changed
  }

  const 写回表情元数据 = async (packId, relPath, { tag, caption, keywords, ocrText = '', qualityFlag = '' } = {}) => {
    if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) {
      return { ok: false, error: '图库 ID 或相对路径不合法' }
    }
    const dbPath = join(自管表情库目录, packId, 'index.db')
    if (!existsSync(dbPath)) {
      // 若尚未迁移则兜底走旧更新接口
      return 更新图库表情元数据(packId, relPath, { tag, caption, keywords })
    }
    const cleanTag = sanitizeMemeTag(tag, 'wechat')
    const cleanCap = sanitizeMemeText(caption, 40)
    const cleanKw = sanitizeMemeText(keywords, 120)
    const cleanOcr = sanitizeMemeText(ocrText, 80)
    const now = Date.now()
    let db = null
    try {
      db = new DatabaseSync(dbPath)
      确保表情库表结构(db)
      db.prepare(
        'UPDATE memes SET tag = ?, caption = ?, keywords = ?, ocr_text = ?, captioned_at = ?, updated_at = ?, quality_flag = ? WHERE path = ?',
      ).run(cleanTag, cleanCap, cleanKw, cleanOcr, now, now, String(qualityFlag || ''), relPath)
    } finally {
      try { if (db) db.close() } catch (error) {}
    }
    同步偷图索引元数据(packId, relPath, { tag: cleanTag, caption: cleanCap })
    return {
      ok: true,
      item: {
        packId,
        relPath,
        memePath: `${packId}/${relPath}`,
        url: normalizeMemeWorkbenchUrl(packId, relPath, 路由前缀),
        tag: cleanTag,
        caption: cleanCap,
        keywords: cleanKw,
        ocrText: cleanOcr,
        updatedAt: now,
        captionedAt: now,
        qualityFlag: String(qualityFlag || ''),
      },
    }
  }

  const 删除并按需拉黑表情 = async ({ packId, relPath, block = false } = {}) => {
    if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) {
      return { ok: false, error: '图库 ID 或路径不合法' }
    }
    const filePath = 解析表情本地路径(packId, `${packId}/${relPath}`)
    let fp = null
    let oldCaption = ''
    if (block && filePath && existsSync(filePath)) {
      fp = await 获取文件指纹(filePath)
    }
    const del = await 删除图库表情(`${packId}/${relPath}`, packId)
    if (!del || !del.ok) {
      return { ok: false, error: (del && del.说) || '删除图库文件失败' }
    }
    let store = 读偷图库()
    const rem = removeStolenSticker(store, { packId, relPath, memePath: `${packId}/${relPath}`, md5: fp && fp.md5 })
    store = rem.store
    if (rem.removed && rem.removed.caption) oldCaption = rem.removed.caption
    if (block && fp && (fp.md5 || fp.sha1 || (fp.dhash && fp.ahash))) {
      store = addBlockedSticker(store, {
        md5: fp.md5,
        sha1: fp.sha1,
        dhash: fp.dhash,
        ahash: fp.ahash,
        caption: oldCaption,
        blockedAt: Date.now(),
      })
    }
    写偷图库(store)
    await 刷表情表()
    return { ok: true, deleted: true, blocked: Boolean(block) }
  }

  // ---------- 4. 升级版 AI 重打标（1-Pass 视觉直出 + 异步批量任务） ----------

  const 打标单张表情图 = async (filePath, { userHint = '', oldCaption = '', oldTag = '' } = {}) => {
    const 配置 = 读配置()
    const customPrompt = buildMemeRetagVisionPrompt({ userHint, oldCaption, oldTag })
    const d = await 看图详情(filePath, '表情包', 配置, {
      ...宿主看图选项(配置),
      bypassCache: true,
      customPrompt,
    })
    const raw = String((d && d.描述) || '').trim()
    if (!raw) throw new Error('视觉模型返回为空')
    const baseCap = sanitizeMemeText(
      取文件名(filePath).replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '),
      40,
    ) || '表情包'
    const direct = parseMemeRetagResult(raw, { fallbackCaption: oldCaption || baseCap, fallbackTag: oldTag || 'daily' })
    if (direct) {
      return { ...direct, engine: String((d && d.引擎) || ''), mode: '1-pass' }
    }
    // 2-pass 兜底：若视觉模型未按 JSON 格式输出，交由纯文本精炼模型浓缩
    const combinedDesc = userHint ? `${raw}（人工语境提示：${userHint}）` : raw
    const fallbackMeta = buildStickerLearnMeta({ caption: oldCaption || baseCap, description: raw, handle: '' })
    const refined = await 精炼贴纸元数据(combinedDesc, fallbackMeta, { timeoutMs: 18000 })
    return {
      tag: refined.tag,
      caption: refined.caption,
      keywords: refined.keywords,
      ocrText: '',
      engine: String((d && d.引擎) || ''),
      mode: '2-pass-fallback',
    }
  }

  const 重打标单条表情 = async ({ packId, relPath, userHint = '', apply = true, refreshCatalog = true } = {}) => {
    if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) {
      return { ok: false, error: '图库 ID 或路径不合法' }
    }
    const filePath = 解析表情本地路径(packId, `${packId}/${relPath}`)
    if (!filePath || !existsSync(filePath)) {
      return { ok: false, error: '本地图片文件不存在' }
    }
    const rowsRes = 读自管包全行(packId)
    const oldRow = rowsRes.rows.find((r) => String(r.path || '').replace(/\\/g, '/') === relPath) || {}
    const before = {
      tag: String(oldRow.tag || ''),
      caption: String(oldRow.caption || ''),
      keywords: String(oldRow.keywords || ''),
      ocrText: String(oldRow.ocr_text || ''),
    }
    const after = await 打标单张表情图(filePath, {
      userHint,
      oldCaption: before.caption,
      oldTag: before.tag,
    })
    let item = null
    if (apply) {
      const saved = await 写回表情元数据(packId, relPath, {
        tag: after.tag,
        caption: after.caption,
        keywords: after.keywords,
        ocrText: after.ocrText,
        qualityFlag: 'ok',
      })
      if (!saved || !saved.ok) return { ok: false, error: (saved && saved.error) || '写回索引失败' }
      item = saved.item
      if (refreshCatalog) await 刷表情表()
      记账(`[工作台重标] ${packId}/${relPath} → [${after.tag}]「${after.caption}」(${after.mode}/${after.engine})`)
    }
    return { ok: true, applied: Boolean(apply), engine: after.engine, mode: after.mode, before, after, item }
  }

  const 启动批量重打标任务 = ({ packId, mode = 'suspect', paths = [], userHint = '', limit = 60 } = {}) => {
    if (!isValidMemePackId(packId)) return { ok: false, error: '图库 ID 不合法' }
    if (重标运行中包.has(packId)) {
      return { ok: false, error: `该图库已有批量重标任务在运行（${重标运行中包.get(packId)}），请等待完成或先取消` }
    }
    const rowsRes = 读自管包全行(packId)
    if (!rowsRes.ok) return { ok: false, error: rowsRes.error || '读取图库失败' }
    const lim = Math.min(200, Math.max(1, Math.floor(Number(limit) || 60)))
    const targets = filterMemeRowsByMode(rowsRes.rows, mode, paths).slice(0, lim)
    if (!targets.length) {
      return { ok: true, jobId: '', total: 0, status: 'done', message: '没有符合条件的待重标图片' }
    }
    const jobId = `retag-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const job = {
      id: jobId,
      packId,
      mode,
      userHint: sanitizeMemeText(userHint, 180),
      status: 'running',
      total: targets.length,
      done: 0,
      updated: 0,
      failed: 0,
      cancelled: false,
      currentPath: '',
      startedAt: Date.now(),
      finishedAt: 0,
      items: [],
    }
    重标任务表.set(jobId, job)
    裁剪任务Map(重标任务表, MAX_RETAG_JOBS)
    重标运行中包.set(packId, jobId)

    void (async () => {
      try {
        for (const row of targets) {
          if (job.cancelled) break
          const rel = String(row.path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
          job.currentPath = rel
          try {
            const r = await 重打标单条表情({ packId, relPath: rel, userHint: job.userHint, apply: true, refreshCatalog: false })
            if (r && r.ok) {
              job.updated += 1
              job.items.push({ path: rel, ok: true, before: r.before, after: r.after })
            } else {
              job.failed += 1
              job.items.push({ path: rel, ok: false, error: (r && r.error) || '打标失败' })
            }
          } catch (error) {
            job.failed += 1
            job.items.push({ path: rel, ok: false, error: String((error && error.message) || error).slice(0, 120) })
          }
          job.done += 1
        }
        job.currentPath = ''
        job.status = job.cancelled ? 'cancelled' : 'done'
        job.finishedAt = Date.now()
        // 一张一轮回刷新会让 200 张图触发 201 次全库扫描；批量结束后统一刷新一次即可。
        await 刷表情表()
        记账(`[工作台批量重标] ${packId}(${mode})：完成 ${job.updated}/${job.total}，失败 ${job.failed}`)
      } catch (error) {
        job.currentPath = ''
        job.status = 'failed'
        job.finishedAt = Date.now()
        job.items.push({ path: '', ok: false, error: String((error && error.message) || error).slice(0, 120) })
        记账(`[工作台批量重标] ${packId}(${mode}) 异常中止：${String((error && error.message) || error).slice(0, 120)}`)
      } finally {
        if (重标运行中包.get(packId) === jobId) 重标运行中包.delete(packId)
      }
    })()

    return { ok: true, jobId, total: job.total, status: 'running' }
  }

  // ---------- 5. 历史画图浏览与一键转存 ----------

  const 列出历史画图 = ({ limit = 40, offset = 0 } = {}) => {
    if (!existsSync(出站画图目录)) return { ok: true, total: 0, items: [] }
    const knownSha1 = new Set(
      (Array.isArray(rt.原始全量表情表) ? rt.原始全量表情表 : [])
        .map((m) => String((m && m.hash) || '').toLowerCase())
        .filter(Boolean),
    )
    let ents = []
    try { ents = readdirSync(出站画图目录, { withFileTypes: true }) } catch (error) { ents = [] }
    const files = []
    for (const ent of ents) {
      if (!ent || !ent.isFile() || !isSafeDrawFileName(ent.name)) continue
      const fp = join(出站画图目录, ent.name)
      try {
        const st = statSync(fp)
        if (!st.isFile() || st.size <= 0) continue
        files.push({ fileName: ent.name, fp, bytes: st.size, mtimeMs: st.mtimeMs })
      } catch (error) {}
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs)
    const lim = Math.min(100, Math.max(1, Math.floor(Number(limit) || 40)))
    const off = Math.max(0, Math.floor(Number(offset) || 0))
    const slice = files.slice(off, off + lim).map((f) => {
      const sha1 = 算本地Sha1(f.fp)
      return {
        fileName: f.fileName,
        bytes: f.bytes,
        mtimeMs: f.mtimeMs,
        sha1,
        alreadyImported: Boolean(sha1 && knownSha1.has(sha1)),
        previewUrl: `${路由前缀}/draw/file?scope=outbound&name=${encodeURIComponent(f.fileName)}`,
      }
    })
    return { ok: true, total: files.length, items: slice }
  }

  const 历史画图转存表情库 = async ({
    fileName = '',
    packId = 'dsh-meme-user',
    autoTag = true,
    tag = '',
    caption = '',
    keywords = '',
    userHint = '',
    allowDuplicate = false,
  } = {}) => {
    if (!isSafeDrawFileName(fileName)) return { ok: false, error: '画图文件名不合法' }
    if (!isValidMemePackId(packId)) return { ok: false, error: '目标图库 ID 不合法' }
    const fp = resolve(join(出站画图目录, fileName))
    if (!fp.startsWith(resolve(出站画图目录) + sep) || !existsSync(fp)) {
      return { ok: false, error: '历史画图文件不存在或已过期清理' }
    }
    确保自管图库目录(packId)
    if (!allowDuplicate) {
      const dup = await 检查表情包重复与拉黑({
        filePath: fp,
        targetPackId: packId,
        checkBlocked: false,
        checkPending: false,
        checkEnabledPacks: false,
      })
      if (dup && dup.duplicate) {
        return { ok: true, duplicate: true, 说: dup.说 || '图库已有同图' }
      }
    }
    let meta = {
      tag: sanitizeMemeTag(tag, 'daily'),
      caption: sanitizeMemeText(caption, 40),
      keywords: sanitizeMemeText(keywords, 120),
      ocrText: '',
    }
    if (autoTag || !meta.caption) {
      try {
        const ai = await 打标单张表情图(fp, { userHint: userHint || meta.caption })
        meta = {
          tag: tag ? sanitizeMemeTag(tag, ai.tag) : ai.tag,
          caption: caption ? sanitizeMemeText(caption, 40) : ai.caption,
          keywords: keywords ? sanitizeMemeText(keywords, 120) : ai.keywords,
          ocrText: ai.ocrText || '',
        }
      } catch (error) {
        if (!meta.caption) meta.caption = '画图表情'
      }
    }
    const saved = await 偷表情进图库(fp, { ...meta, source: 'draw_history' }, { targetPackId: packId })
    if (!saved || !saved.ok) return { ok: false, error: (saved && saved.说) || '入库失败' }
    await 刷表情表()
    return {
      ok: true,
      item: {
        packId: saved.packId,
        relPath: saved.relPath,
        memePath: saved.memePath,
        url: normalizeMemeWorkbenchUrl(saved.packId, saved.relPath, 路由前缀),
        ...meta,
      },
      说: `已收入「${saved.packId}」：[${meta.tag}] ${meta.caption}`,
    }
  }

  // ---------- 6. 联动 wx_draw：单张重绘 & 按人设批量生成表情包 ----------

  const 列出工作台人设与立绘 = () => {
    const 配置 = 读配置()
    const personas = normalizePersonaList(配置.人设列表)
    const castList = 读客串参考图库()
    const castByPersona = new Map()
    const standaloneCast = []
    for (const c of castList) {
      const hasAdult = Boolean(c.adultPath && existsSync(c.adultPath))
      const hasChibi = Boolean(c.chibiPath && existsSync(c.chibiPath))
      const item = {
        id: c.id,
        name: c.name || c.id,
        personaId: c.personaId || '',
        adultPath: hasAdult ? c.adultPath : '',
        chibiPath: hasChibi ? c.chibiPath : '',
        hasAdult,
        hasChibi,
      }
      if (item.personaId) castByPersona.set(item.personaId.toLowerCase(), item)
      else if (hasAdult || hasChibi) standaloneCast.push(item)
    }
    const outPersonas = personas.map((p) => {
      const linked = castByPersona.get(String(p.id || '').toLowerCase())
      const adultPath = (linked && linked.adultPath) || (p.drawRefImagePath && existsSync(p.drawRefImagePath) ? p.drawRefImagePath : '')
      const chibiPath = (linked && linked.chibiPath) || ''
      return {
        id: p.id,
        name: p.name || p.id,
        hasAdult: Boolean(adultPath),
        hasChibi: Boolean(chibiPath),
        memePackIds: Array.isArray(p.memePackIds) ? p.memePackIds : [],
        _adultPath: adultPath,
        _chibiPath: chibiPath,
      }
    })
    return {
      ok: true,
      defaultPersonaId: String(配置.默认人设 || (outPersonas[0] && outPersonas[0].id) || ''),
      personas: outPersonas.map(({ _adultPath, _chibiPath, ...pub }) => pub),
      cast: standaloneCast.map(({ adultPath, chibiPath, ...pub }) => pub),
      defaultEmotions: DEFAULT_STICKER_EMOTIONS,
      _internalPersonas: outPersonas,
      _internalCast: standaloneCast,
    }
  }

  const 发起单张重绘 = async ({
    packId = '',
    relPath = '',
    prompt = '',
    style = '',
    keepCharacter = true,
    stickerFriendly = true,
    autoCommit = false,
    commitMode = 'new',
  } = {}) => {
    if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) {
      return { ok: false, error: '图库 ID 或路径不合法' }
    }
    const rawPath = 解析表情本地路径(packId, `${packId}/${relPath}`)
    if (!rawPath || !existsSync(rawPath)) return { ok: false, error: '原表情包文件不存在' }

    const prep = await 准备图片(rawPath)
    if (!prep || !prep.ok) return { ok: false, error: `参考图预处理失败：${(prep && prep.reason) || '未知错误'}` }
    const tempDirs = prep.临时 ? [prep.临时] : []

    const jobId = `redraw-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const instruction = buildWorkbenchRedrawInstruction({
      userPrompt: prompt,
      style,
      keepCharacter,
      stickerFriendly,
    })

    const record = {
      id: jobId,
      kind: 'redraw',
      packId,
      relPath,
      originalUrl: normalizeMemeWorkbenchUrl(packId, relPath, 路由前缀),
      prompt: sanitizeMemeText(prompt, 300),
      style: sanitizeMemeText(style, 60),
      autoCommit: Boolean(autoCommit),
      commitMode: commitMode === 'replace' ? 'replace' : 'new',
      status: 'queued',
      error: '',
      stagedFileName: '',
      previewUrl: '',
      suggestedMeta: null,
      committedItem: null,
      createdAt: Date.now(),
      finishedAt: 0,
    }
    重绘任务表.set(jobId, record)
    裁剪任务Map(重绘任务表, MAX_REDRAW_JOBS, (rec) => 清理重绘暂存文件(rec))

    const enq = drawManager.enqueue({
      source: 'meme_workbench',
      skipWechatSend: true,
      workbenchKind: 'redraw',
      workbenchJobId: jobId,
      mediaType: 'image',
      isMaster: true,
      sanitizedPrompt: record.prompt || '表情包二创重绘',
      instruction,
      refImagePaths: [String(prep.path || rawPath)],
      cleanupDirs: tempDirs,
      cleanupPaths: tempDirs,
    })
    if (!enq || !enq.ok) {
      for (const d of tempDirs) { try { rmSync(d, { recursive: true, force: true }) } catch (e) {} }
      record.status = 'failed'
      record.error = (enq && enq.reason) || '画图队列入队失败'
      return { ok: false, error: record.error, code: enq && enq.code }
    }
    record.drawJobId = enq.jobId
    记账(`[工作台重绘] 已入单飞画图队列 #${enq.position}（${packId}/${relPath} · ${掐短(record.prompt, 30)}）`)
    return { ok: true, jobId, position: enq.position, status: 'queued' }
  }

  const 确认重绘入库 = async ({
    jobId = '',
    mode = 'new',
    targetPackId = '',
    tag = '',
    caption = '',
    keywords = '',
    ocrText = '',
    autoTag = false,
  } = {}) => {
    const rec = 重绘任务表.get(String(jobId || '').trim())
    if (!rec) return { ok: false, error: '找不到该重绘任务或已过期' }
    if (rec.status === 'committed') {
      return {
        ok: true,
        mode: rec.committedMode || rec.commitMode || 'new',
        item: rec.committedItem || null,
        说: '该重绘已入库',
        idempotent: true,
      }
    }
    if (rec.committing) return { ok: false, error: '该重绘任务正在入库中，请稍候' }
    if (!rec.stagedFileName) return { ok: false, error: '重绘尚未产出可用成图' }
    const stagedPath = resolve(join(重绘暂存目录, rec.stagedFileName))
    if (!stagedPath.startsWith(resolve(重绘暂存目录) + sep) || !existsSync(stagedPath)) {
      return { ok: false, error: '暂存成图已丢失，请重新绘制' }
    }

    rec.committing = true
    try {
      let meta = {
        tag: sanitizeMemeTag(tag || (rec.suggestedMeta && rec.suggestedMeta.tag), 'daily'),
        caption: sanitizeMemeText(caption || (rec.suggestedMeta && rec.suggestedMeta.caption), 40),
        keywords: sanitizeMemeText(keywords || (rec.suggestedMeta && rec.suggestedMeta.keywords), 120),
        ocrText: sanitizeMemeText(ocrText || (rec.suggestedMeta && rec.suggestedMeta.ocrText), 80),
      }
      if (autoTag || !meta.caption) {
        try {
          const ai = await 打标单张表情图(stagedPath, { userHint: rec.prompt || meta.caption })
          meta = {
            tag: tag ? sanitizeMemeTag(tag, ai.tag) : ai.tag,
            caption: caption ? sanitizeMemeText(caption, 40) : ai.caption,
            keywords: keywords ? sanitizeMemeText(keywords, 120) : ai.keywords,
            ocrText: ai.ocrText || '',
          }
        } catch (error) {
          if (!meta.caption) meta.caption = rec.prompt.slice(0, 14) || '重绘表情'
        }
      }

      if (mode === 'replace') {
        const dstPack = rec.packId
        const origPath = 解析表情本地路径(dstPack, `${dstPack}/${rec.relPath}`)
        const packRoot = join(自管表情库目录, dstPack)
        if (!origPath || !resolve(origPath).startsWith(resolve(packRoot) + sep)) {
          return { ok: false, error: '原图不在自管图库目录中，无法原地覆盖（请先迁移或选择存为新表情）' }
        }
        const newExt = extname(stagedPath).toLowerCase() || '.png'
        const oldExt = extname(origPath).toLowerCase()
        let finalRel = rec.relPath
        if (newExt === oldExt) {
          copyFileSync(stagedPath, origPath)
        } else {
          const dbPath = join(packRoot, 'index.db')
          const oldBaseRel = rec.relPath.slice(0, -oldExt.length)
          // 先避开目标包中已有的同名记录/文件（jpg → png 时很容易撞上另一张同名 .png）；
          // 撞上就生成独立的 -redraw-<ts> 名字，绝不覆盖别人的图，也不提前删原图。
          const hasTarget = (rel) => {
            if (!isSafeRelMemePath(rel)) return true
            const abs = resolve(join(packRoot, rel))
            if (!abs.startsWith(resolve(packRoot) + sep)) return true
            if (existsSync(abs) && abs !== resolve(origPath)) return true
            let dbCheck = null
            try {
              dbCheck = new DatabaseSync(dbPath)
              确保表情库表结构(dbCheck)
              return Boolean(dbCheck.prepare('SELECT 1 AS hit FROM memes WHERE path = ? LIMIT 1').get(rel))
            } catch (error) {
              return true
            } finally {
              try { if (dbCheck) dbCheck.close() } catch (error) {}
            }
          }
          let candidateRel = `${oldBaseRel}${newExt}`
          if (hasTarget(candidateRel)) {
            const stamp = Date.now().toString(36)
            candidateRel = `${oldBaseRel}-redraw-${stamp}${newExt}`
            let seq = 1
            let nameRetries = 0
            while (hasTarget(candidateRel)) {
              if (nameRetries >= MAX_REDRAW_NAME_RETRIES) {
                return { ok: false, error: `重绘入库失败：目标文件名冲突重试超过 ${MAX_REDRAW_NAME_RETRIES} 次，已保留原图` }
              }
              nameRetries += 1
              candidateRel = `${oldBaseRel}-redraw-${stamp}-${seq++}${newExt}`
            }
          }
          finalRel = candidateRel
          const newAbs = resolve(join(packRoot, finalRel))
          if (!newAbs.startsWith(resolve(packRoot) + sep)) return { ok: false, error: '重绘目标路径越界' }
          mkdirSync(resolve(newAbs, '..'), { recursive: true })
          copyFileSync(stagedPath, newAbs)
          let db = null
          let movedDb = false
          try {
            db = new DatabaseSync(dbPath)
            确保表情库表结构(db)
            db.exec('BEGIN IMMEDIATE')
            const res = db.prepare('UPDATE memes SET path = ?, file_name = ? WHERE path = ?')
              .run(finalRel, 取文件名(finalRel), rec.relPath)
            if (!res || !res.changes) throw new Error('原图索引记录不存在，无法改扩展名')
            db.exec('COMMIT')
            movedDb = true
          } catch (moveError) {
            try { if (db) db.exec('ROLLBACK') } catch (rollbackError) {}
            try { unlinkSync(newAbs) } catch (cleanupError) {}
            return { ok: false, error: `重绘入库失败（已保留原图）：${String((moveError && moveError.message) || moveError).slice(0, 80)}` }
          } finally {
            try { if (db) db.close() } catch (error) {}
          }
          if (movedDb) {
            // DB 已成功指向新文件后，偷图轻索引里命中旧 relPath/memePath 的记录也同步改到新路径。
            try { 同步偷图改名记录(dstPack, rec.relPath, finalRel) } catch (error) {}
            // DB 已成功指向新文件后才移除旧扩展名原图；原图丢失风险彻底消除。
            try { unlinkSync(origPath) } catch (error) {}
          }
        }
        const saved = await 写回表情元数据(dstPack, finalRel, { ...meta, qualityFlag: 'ok' })
        if (!saved || !saved.ok) {
          return { ok: false, error: (saved && saved.error) || '写回表情元数据失败' }
        }
        rec.status = 'committed'
        rec.committedMode = 'replace'
        rec.committedItem = saved.item
        清理重绘暂存文件(rec)
        rec.stagedFileName = ''
        rec.previewUrl = ''
        await 刷表情表()
        return { ok: true, mode: 'replace', item: saved.item, 说: `已替换原图并更新标签：[${meta.tag}] ${meta.caption}` }
      }

      const dstPack = isValidMemePackId(targetPackId) ? targetPackId : rec.packId
      确保自管图库目录(dstPack)
      const saved = await 偷表情进图库(stagedPath, { ...meta, source: 'redraw' }, { targetPackId: dstPack })
      if (!saved || !saved.ok) return { ok: false, error: (saved && saved.说) || '存为新表情失败' }
      const item = {
        packId: saved.packId,
        relPath: saved.relPath,
        memePath: saved.memePath,
        url: normalizeMemeWorkbenchUrl(saved.packId, saved.relPath, 路由前缀),
        ...meta,
      }
      rec.status = 'committed'
      rec.committedMode = 'new'
      rec.committedItem = item
      清理重绘暂存文件(rec)
      rec.stagedFileName = ''
      rec.previewUrl = ''
      await 刷表情表()
      return { ok: true, mode: 'new', item, 说: `已存为新表情：[${meta.tag}] ${meta.caption}` }
    } finally {
      rec.committing = false
    }
  }

  // ---------- 7. 按人设 + 情绪批量生成表情包（反饥饿节流调度器） ----------

  const 启动人设批量造表情 = async (rawBody) => {
    const parsed = normalizeWorkbenchBatchInput(rawBody)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const input = parsed.data
    确保自管图库目录(input.targetPackId, input.targetPackName || input.targetPackId)

    const pInfo = 列出工作台人设与立绘()
    const persona = pInfo._internalPersonas.find((p) => p.id === input.personaId) || null
    const rawRefPaths = []
    const refLabels = []

    const pickPortrait = (adultPath, chibiPath, labelName) => {
      if (input.refVariant === 'chibi') {
        if (chibiPath) return { path: chibiPath, label: `${labelName}（Q版）` }
        if (adultPath) return { path: adultPath, label: labelName }
      } else {
        if (adultPath) return { path: adultPath, label: labelName }
        if (chibiPath) return { path: chibiPath, label: `${labelName}（Q版）` }
      }
      return null
    }

    if (persona) {
      const p = pickPortrait(persona._adultPath, persona._chibiPath, persona.name)
      if (p) { rawRefPaths.push(p.path); refLabels.push(p.label) }
    }
    for (const cid of input.castIds) {
      const c = pInfo._internalCast.find((x) => x.id === cid)
      if (!c) continue
      const p = pickPortrait(c.adultPath, c.chibiPath, c.name)
      if (p) { rawRefPaths.push(p.path); refLabels.push(p.label) }
    }

    const batchId = `mgen-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const batch = {
      id: batchId,
      personaId: persona ? persona.id : input.personaId,
      personaName: persona ? persona.name : (input.personaId || '自定义角色'),
      refVariant: input.refVariant,
      rawRefPaths,
      refLabels,
      targetPackId: input.targetPackId,
      style: input.style,
      extraPrompt: input.extraPrompt,
      autoTag: input.autoTag,
      status: 'running',
      pauseReason: '',
      total: input.emotions.length,
      done: 0,
      succeeded: 0,
      failed: 0,
      cancelled: false,
      createdAt: Date.now(),
      finishedAt: 0,
      items: input.emotions.map((e, idx) => ({
        index: idx,
        id: `${batchId}-${idx + 1}`,
        emotionLabel: e.label,
        tag: e.tag,
        prompt: e.prompt,
        textOnImage: e.textOnImage,
        status: 'queued',
        drawJobId: '',
        error: '',
        memePath: '',
        url: '',
        caption: '',
        keywords: '',
      })),
    }
    批量造图任务表.set(batchId, batch)
    裁剪任务Map(批量造图任务表, MAX_BATCH_JOBS)
    记账(`[工作台批量造表情] 创建批次 ${batchId}：人设=${batch.personaName}，共 ${batch.total} 张 → 图库 ${batch.targetPackId}`)
    queueMicrotask(() => { void 推进批量造图调度() })
    return { ok: true, batchId, targetPackId: batch.targetPackId, total: batch.total, status: 'running' }
  }

  const 推进批量造图调度 = async () => {
    if (调度器运行中) return
    调度器运行中 = true
    try {
      const st = drawManager.getStatus()
      if (st.pausedForAuth) return
      // 反饥饿保护：如果已有工作台批量项正在运行，或公共队列积压 >= 2（给微信群留足通道），暂缓推送
      const hasRunningBatchItem = [...批量造图任务表.values()].some(
        (b) => b.status === 'running' && b.items.some((it) => it.status === 'running' || it.status === 'tagging'),
      )
      if (hasRunningBatchItem) return
      if (Number(st.queueLength || 0) >= 2) {
        setTimeout(() => { void 推进批量造图调度() }, 3000).unref?.()
        return
      }

      for (const batch of 批量造图任务表.values()) {
        if (batch.cancelled || batch.status !== 'running') continue
        const nextItem = batch.items.find((it) => it.status === 'queued')
        if (!nextItem) {
          batch.status = 'done'
          batch.finishedAt = Date.now()
          continue
        }
        const tempDirs = []
        const refImagePaths = []
        for (const rp of batch.rawRefPaths) {
          try {
            const prep = await 准备图片(rp)
            if (prep && prep.ok) {
              if (prep.临时) tempDirs.push(prep.临时)
              refImagePaths.push(String(prep.path || rp))
            }
          } catch (error) {}
        }
        const instruction = buildBatchEmotionPrompt({
          personaName: batch.personaName,
          emotionLabel: nextItem.emotionLabel,
          emotionPrompt: nextItem.prompt,
          textOnImage: nextItem.textOnImage,
          style: batch.style,
          extraPrompt: batch.extraPrompt,
          hasRefImage: refImagePaths.length > 0,
          refLabels: batch.refLabels,
        })
        // await 准备图片 之后、enqueue 之前复检批次状态，取消/暂停期间绝不继续入队。
        if (batch.cancelled || batch.status !== 'running' || nextItem.status !== 'queued') {
          for (const d of tempDirs) { try { rmSync(d, { recursive: true, force: true }) } catch (e) {} }
          return
        }
        const enq = drawManager.enqueue({
          source: 'meme_workbench',
          skipWechatSend: true,
          workbenchKind: 'batch_gen',
          workbenchBatchId: batch.id,
          workbenchItemId: nextItem.id,
          mediaType: 'image',
          isMaster: true,
          sanitizedPrompt: `${batch.personaName}·${nextItem.emotionLabel}`,
          instruction,
          refImagePaths,
          cleanupDirs: tempDirs,
          cleanupPaths: tempDirs,
        })
        if (!enq || !enq.ok) {
          for (const d of tempDirs) { try { rmSync(d, { recursive: true, force: true }) } catch (e) {} }
          if (enq && enq.code === 'DISPOSED') {
            nextItem.status = 'failed'
            nextItem.error = enq.reason || '画图队列已停止'
            batch.status = 'failed'
            batch.pauseReason = enq.reason || '画图队列已停止'
            batch.finishedAt = Date.now()
            return
          }
          if (enq && enq.code === 'AUTH_OR_CAPTCHA_REQUIRED') {
            batch.status = 'paused_for_auth'
            batch.pauseReason = enq.reason || '画图队列因验证暂停中'
            return
          }
          setTimeout(() => { void 推进批量造图调度() }, 3000).unref?.()
          return
        }
        nextItem.status = 'running'
        nextItem.drawJobId = enq.jobId
        return
      }
    } finally {
      调度器运行中 = false
    }
  }

  const 取消批量造图 = (batchId) => {
    const batch = 批量造图任务表.get(String(batchId || '').trim())
    if (!batch) return { ok: false, error: '找不到该批量任务' }
    batch.cancelled = true
    let cancelledCount = 0
    for (const it of batch.items) {
      if (it.status === 'queued') {
        it.status = 'cancelled'
        cancelledCount += 1
      }
    }
    if (typeof drawManager.cancelByPredicate === 'function') {
      const res = drawManager.cancelByPredicate((j) => j && j.workbenchBatchId === batch.id)
      const removed = Array.isArray(res && res.removed) ? res.removed : []
      if (removed.length) {
        for (const job of removed) {
          const itemId = String((job && job.workbenchItemId) || '').trim()
          const item = itemId ? batch.items.find((x) => x.id === itemId) : null
          if (item) {
            if (item.status !== 'cancelled' && item.status !== 'done' && item.status !== 'failed') {
              item.status = 'cancelled'
              cancelledCount += 1
            }
          } else {
            cancelledCount += 1
          }
        }
      } else {
        cancelledCount += Number((res && res.cancelled) || 0)
      }
    }
    const stillActive = batch.items.some((it) => it.status === 'running' || it.status === 'tagging')
    if (!stillActive) {
      batch.status = 'cancelled'
      batch.finishedAt = Date.now()
    }
    return { ok: true, batchId: batch.id, cancelledCount }
  }

  // ---------- 8. draw_service 零干扰分流回调 ----------

  const 处理工作台画图完成 = async (job, res) => {
    if (!job || !res || !res.filePath) return
    if (job.workbenchKind === 'redraw') {
      const rec = 重绘任务表.get(job.workbenchJobId)
      if (!rec) return
      mkdirSync(重绘暂存目录, { recursive: true })
      const ext = extname(res.filePath).toLowerCase() || '.png'
      const stagedName = `${rec.id}${ext}`
      const stagedPath = join(重绘暂存目录, stagedName)
      try {
        copyFileSync(res.filePath, stagedPath)
      } catch (error) {
        rec.status = 'failed'
        rec.error = `保存重绘成图失败：${String((error && error.message) || error).slice(0, 120)}`
        rec.finishedAt = Date.now()
        return
      }
      rec.stagedFileName = stagedName
      rec.previewUrl = `${路由前缀}/draw/file?scope=staging&name=${encodeURIComponent(stagedName)}`
      rec.status = 'ready'
      rec.finishedAt = Date.now()
      try {
        rec.suggestedMeta = await 打标单张表情图(stagedPath, { userHint: rec.prompt })
      } catch (error) {
        rec.suggestedMeta = null
      }
      if (rec.autoCommit) {
        await 确认重绘入库({ jobId: rec.id, mode: rec.commitMode, autoTag: !rec.suggestedMeta })
      }
      return
    }

    if (job.workbenchKind === 'batch_gen') {
      const batch = 批量造图任务表.get(job.workbenchBatchId)
      if (!batch) return
      const item = batch.items.find((x) => x.id === job.workbenchItemId)
      if (!item) return
      if (batch.cancelled || batch.status === 'cancelled' || item.status === 'cancelled') {
        item.status = 'cancelled'
        batch.status = 'cancelled'
        if (!batch.finishedAt) batch.finishedAt = Date.now()
        return
      }
      item.status = 'tagging'
      try {
        let meta = {
          tag: item.tag || 'daily',
          caption: `${batch.personaName}${item.emotionLabel}`.slice(0, 14),
          keywords: `${batch.personaName} ${item.emotionLabel} ${item.textOnImage || ''}`.trim(),
          ocrText: item.textOnImage || '',
        }
        if (batch.autoTag) {
          try {
            const hint = `角色是「${batch.personaName}」，目标情绪为「${item.emotionLabel}」${item.textOnImage ? `，图中梗字「${item.textOnImage}」` : ''}`
            const ai = await 打标单张表情图(res.filePath, { userHint: hint, oldTag: item.tag })
            meta = {
              tag: ai.tag || meta.tag,
              caption: ai.caption || meta.caption,
              keywords: ai.keywords || meta.keywords,
              ocrText: ai.ocrText || meta.ocrText,
            }
          } catch (error) {}
        }
        if (batch.cancelled || batch.status === 'cancelled' || item.status === 'cancelled') {
          item.status = 'cancelled'
          batch.status = 'cancelled'
          if (!batch.finishedAt) batch.finishedAt = Date.now()
          return
        }
        const saved = await 偷表情进图库(res.filePath, { ...meta, source: 'batch_gen' }, { targetPackId: batch.targetPackId })
        if (!saved || !saved.ok) throw new Error((saved && saved.说) || '写入图库失败')
        item.status = 'done'
        item.memePath = saved.memePath
        item.url = normalizeMemeWorkbenchUrl(saved.packId, saved.relPath, 路由前缀)
        item.tag = meta.tag
        item.caption = meta.caption
        item.keywords = meta.keywords
        batch.succeeded += 1
        await 刷表情表()
      } catch (error) {
        item.status = 'failed'
        item.error = String((error && error.message) || error).slice(0, 120)
        batch.failed += 1
      }
      batch.done += 1
      const remain = batch.items.some((x) => x.status === 'queued')
      if (!remain || batch.cancelled) {
        batch.status = batch.cancelled ? 'cancelled' : 'done'
        batch.finishedAt = Date.now()
      } else {
        setTimeout(() => { void 推进批量造图调度() }, 1500).unref?.()
      }
    }
  }

  const 处理工作台画图失败 = async (job, err) => {
    const msg = String((err && err.message) || err || '画图失败').slice(0, 140)
    const isAuth = err && err.code === 'AUTH_OR_CAPTCHA_REQUIRED'
    if (job && job.workbenchKind === 'redraw') {
      const rec = 重绘任务表.get(job.workbenchJobId)
      if (rec) {
        rec.status = isAuth ? 'paused_for_auth' : 'failed'
        rec.error = msg
        rec.finishedAt = Date.now()
      }
      return
    }
    if (job && job.workbenchKind === 'batch_gen') {
      const batch = 批量造图任务表.get(job.workbenchBatchId)
      if (!batch) return
      const item = batch.items.find((x) => x.id === job.workbenchItemId)
      if (isAuth) {
        if (item) item.status = 'queued' // 退回排队，恢复后继续
        batch.status = 'paused_for_auth'
        batch.pauseReason = msg
        return
      }
      if (item) {
        item.status = 'failed'
        item.error = msg
      }
      batch.failed += 1
      batch.done += 1
      const remain = batch.items.some((x) => x.status === 'queued')
      if (!remain || batch.cancelled) {
        batch.status = batch.cancelled ? 'cancelled' : 'done'
        batch.finishedAt = Date.now()
      } else {
        setTimeout(() => { void 推进批量造图调度() }, 1500).unref?.()
      }
    }
  }

  const 处理工作台画图暂停 = ({ reason = '' } = {}) => {
    for (const batch of 批量造图任务表.values()) {
      if (batch.status === 'running') {
        batch.status = 'paused_for_auth'
        batch.pauseReason = String(reason || '检测到 Google 登录失效或人机验证')
      }
    }
  }

  const 恢复工作台暂停批次 = () => {
    for (const batch of 批量造图任务表.values()) {
      if (batch.status === 'paused_for_auth' && !batch.cancelled) {
        batch.status = 'running'
        batch.pauseReason = ''
      }
    }
    queueMicrotask(() => { void 推进批量造图调度() })
  }

  const 取工作台画图总览 = ({ jobId = '', batchId = '' } = {}) => {
    const drawStatus = drawManager.getStatus()
    // 若画图队列已从验证暂停恢复，自动唤醒暂停的工作台批次
    if (!drawStatus.pausedForAuth) {
      const hasPaused = [...批量造图任务表.values()].some((b) => b.status === 'paused_for_auth')
      if (hasPaused) 恢复工作台暂停批次()
    }
    return {
      ok: true,
      drawStatus,
      job: jobId ? (重绘任务表.get(jobId) || null) : null,
      batch: batchId ? (批量造图任务表.get(batchId) || null) : null,
      redrawJobs: [...重绘任务表.values()].slice(-10).reverse(),
      batches: [...批量造图任务表.values()].slice(-6).reverse(),
    }
  }

  const 读取工作台静态图 = (scope, { packId = '', relPath = '', fileName = '' } = {}) => {
    if (scope === 'meme') {
      if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) return null
      const fp = 解析表情本地路径(packId, `${packId}/${relPath}`)
      if (!fp || !existsSync(fp)) return null
      const roots = [
        join(自管表情库目录, packId),
        join(目录, 'meme-packs', packId),
        join(宿主模块根, 'dsh-meme', 'memes', packId),
        join(宿主模块根, 'dsh-meme-user'),
      ]
      let real = ''
      for (const root of roots) {
        real = 校验静态图片文件(root, fp)
        if (real) break
      }
      if (!real) return null
      const ext = extname(real).toLowerCase()
      return { fp: real, mime: MIME_BY_EXT[ext] || 'application/octet-stream' }
    }
    if (!isSafeDrawFileName(fileName)) return null
    const root = scope === 'staging' ? 重绘暂存目录 : 出站画图目录
    const candidate = resolve(join(root, fileName))
    if (!candidate.startsWith(resolve(root) + sep) || !existsSync(candidate)) return null
    const real = 校验静态图片文件(root, candidate)
    if (!real) return null
    const ext = extname(real).toLowerCase()
    return { fp: real, mime: MIME_BY_EXT[ext] || 'application/octet-stream' }
  }

  // ---------- 挂载到 rt ----------
  rt.确保表情库表结构 = 确保表情库表结构
  rt.读自管表情设置 = 读自管表情设置
  rt.写自管表情设置 = 写自管表情设置
  rt.确保自管图库目录 = 确保自管图库目录
  rt.探测旧图库迁移状态 = 探测旧图库迁移状态
  rt.执行旧图库一键迁移 = 执行旧图库一键迁移
  rt.列出图库汇总 = 列出图库汇总
  rt.浏览图库条目 = 浏览图库条目
  rt.写回表情元数据 = 写回表情元数据
  rt.删除并按需拉黑表情 = 删除并按需拉黑表情
  rt.打标单张表情图 = 打标单张表情图
  rt.重打标单条表情 = 重打标单条表情
  rt.启动批量重打标任务 = 启动批量重打标任务
  rt.取重打标任务状态 = (jobId) => (jobId ? (重标任务表.get(jobId) || null) : [...重标任务表.values()].slice(-8).reverse())
  rt.取消重打标任务 = (jobId) => {
    const j = 重标任务表.get(String(jobId || ''))
    if (!j) return { ok: false, error: '找不到任务' }
    j.cancelled = true
    return { ok: true, cancelled: true }
  }
  rt.列出历史画图 = 列出历史画图
  rt.历史画图转存表情库 = 历史画图转存表情库
  rt.列出工作台人设与立绘 = 列出工作台人设与立绘
  rt.发起单张重绘 = 发起单张重绘
  rt.确认重绘入库 = 确认重绘入库
  rt.启动人设批量造表情 = 启动人设批量造表情
  rt.取消批量造图 = 取消批量造图
  rt.处理工作台画图完成 = 处理工作台画图完成
  rt.处理工作台画图失败 = 处理工作台画图失败
  rt.处理工作台画图暂停 = 处理工作台画图暂停
  rt.恢复工作台暂停批次 = 恢复工作台暂停批次
  rt.取工作台画图总览 = 取工作台画图总览
  rt.读取工作台静态图 = 读取工作台静态图

  return rt
}
