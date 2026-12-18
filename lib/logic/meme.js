// lib/logic/meme.js — 表情标记 / 图库去重搜索 / 人设过滤 / 轻推候选 / 正文配图兜底
import shared, { sanitizePersonaId } from './shared.js'
import { 提取偷图包Id, isVisualFingerprintMatch, normalizeVisualHashHex } from './sticker_steal.js'
const { 是对象, 串们, 数, 数或默认, 夹数 } = shared
// ---------- 表情标记 ----------

const 表情标记 = /[\[【［]\s*表情\s*[:：]\s*([^\]】］\n]+?)\s*[\]】］]/g


// 表情描述归一化：去空白 / 标点 / 符号 / emoji，统一小写。中文不做分词，按字算。
const 表情标点 = /[\s\p{P}\p{S}\uFE0F\u200D]+/gu

const 清表情文 = (s) => String(s == null ? '' : s).toLowerCase().replace(表情标点, '')


/** 最长公共子串长度（O(n*m) 两行动规；表情描述都很短，够用）。 */
const 最长公共子串长 = (a, b) => {
  const x = Array.from(a)
  const y = Array.from(b)
  if (!x.length || !y.length) return 0
  let 上一行 = new Array(y.length + 1).fill(0)
  let 最大 = 0
  for (let i = 1; i <= x.length; i++) {
    const 本行 = new Array(y.length + 1).fill(0)
    for (let j = 1; j <= y.length; j++) {
      if (x[i - 1] === y[j - 1]) {
        本行[j] = 上一行[j - 1] + 1
        if (本行[j] > 最大) 最大 = 本行[j]
      }
    }
    上一行 = 本行
  }
  return 最大
}


/** 多重的字符重合数（不去重，按最少出现次数算）。 */
const 字符重合数 = (a, b) => {
  const 计 = new Map()
  for (const ch of Array.from(a)) 计.set(ch, (计.get(ch) || 0) + 1)
  let 重 = 0
  for (const ch of Array.from(b)) {
    const n = 计.get(ch) || 0
    if (n > 0) {
      重 += 1
      计.set(ch, n - 1)
    }
  }
  return 重
}


/** 从一条表情库里抽出可比较的字段：caption / name 权重高，aliases 次之，keywords / key / tag 权重低。 */
const 表情候选字段 = (条目) => {
  const 出 = []
  const 加 = (值, 权重, 两向) => {
    const v = 清表情文(值)
    if (v) 出.push({ 值: v, 权重, 两向 })
  }
  if (typeof 条目 === 'string') {
    加(条目, 2, true)
    return 出
  }
  if (!是对象(条目)) return 出
  for (const k of ['caption', 'name', 'tag', 'keywords', 'key']) {
    const v = 条目[k]
    if (typeof v !== 'string' || !v.trim()) continue
    const 权重 = k === 'caption' || k === 'name' ? 2 : 1
    const 两向 = 权重 === 2
    加(v, 权重, 两向)
    // keywords / key 常写成 "开心,大笑,猫猫"：拆成词片，默认「词片包含 query」（>=2字词片也允许被长 query 包含）。
    if (!两向) {
      for (const 片 of v.split(/[,，、/|;；\s]+/)) {
        const t = 清表情文(片)
        if (t && t !== 清表情文(v)) 出.push({ 值: t, 权重, 两向: false })
      }
    }
  }
  if (Array.isArray(条目.aliases)) {
    for (const alt of 条目.aliases) {
      if (typeof alt === 'string' && alt.trim()) 加(alt, 1.8, true)
    }
  }
  // 同值去重，保留更高权重 / 两向那一份。
  const 表 = new Map()
  for (const f of 出) {
    const 旧 = 表.get(f.值)
    if (!旧 || f.权重 > 旧.权重 || (f.权重 === 旧.权重 && f.两向 && !旧.两向)) 表.set(f.值, f)
  }
  return [...表.values()]
}


const 否定前缀字 = new Set(['不', '没', '别', '非', '勿', '莫', '未', '无'])


/**
 * 子串匹配防反义词倒挂：
 * 当小串本身不以否定字开头时，若在大串中的出现位置紧贴在否定字后面
 * （例如「可以」落在「不可以」里、「开心」落在「不开心」里），则不算有效命中；
 * 只有存在至少一处非否定反转的出现位置才返回 true。
 */
const 安全包含子串 = (大串, 小串) => {
  if (!大串 || !小串) return false
  const 首字 = Array.from(小串)[0] || ''
  if (否定前缀字.has(首字)) return 大串.includes(小串)
  let pos = 大串.indexOf(小串)
  while (pos !== -1) {
    if (pos === 0) return true
    const 前字 = 大串[pos - 1]
    if (!否定前缀字.has(前字)) return true
    pos = 大串.indexOf(小串, pos + 1)
  }
  return false
}


const 规范表情路径 = (raw) => String(raw == null ? '' : raw)
  .trim()
  .replace(/\\/g, '/')
  .replace(/^\/+/, '')


/** 从表情条目中提取所属图库 ID（兼容 packId 字段、带前缀 path、新旧表情 URL）。 */
const 提取表情包Id = (条目) => {
  if (!是对象(条目)) return ''
  const 显式 = String(条目.packId || '').trim()
  if (显式) return 显式
  const p = 规范表情路径(条目.path)
  if (p) {
    const slash = p.indexOf('/')
    if (slash > 0) {
      const first = p.slice(0, slash)
      if (first && first !== 'memes') return first
    }
  }
  const u = String(条目.url || '').trim()
  const m = u.match(/\/dsh-memes\/([^/?#]+)\//)
  if (m && m[1] && m[1] !== 'memes') return decodeURIComponent(m[1])
  if (u) {
    try {
      const 解析 = new URL(u, 'http://localhost')
      if (/\/meme-file$/i.test(解析.pathname)) {
        const 包 = String(解析.searchParams.get('packId') || '').trim()
        if (包) return 包
      }
    } catch (error) {}
    const 新式 = u.match(/\/meme-file\?(?:[^#]*&)?packId=([^&#]+)/)
    if (新式 && 新式[1]) {
      try {
        const 包 = decodeURIComponent(新式[1]).trim()
        if (包) return 包
      } catch (error) {}
    }
  }
  return ''
}


/**
 * 按 dsh-meme 的 enabledPacks 过滤表情库条目；
 * enabledPackIds 缺失/为空/过滤后结果为空时安全回退全量，绝不把表情库滤空。
 *
 * @param {unknown} entries
 * @param {unknown} enabledPackIds
 * @returns {{ entries: any[], filtered: boolean, totalCount: number, keptCount: number }}
 */
export function filterEnabledMemes(entries, enabledPackIds) {
  const 全部 = Array.isArray(entries) ? entries : []
  const 允许列表 = Array.isArray(enabledPackIds)
    ? enabledPackIds.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
    : []
  if (!全部.length || !允许列表.length) {
    return { entries: 全部, filtered: false, totalCount: 全部.length, keptCount: 全部.length }
  }
  const 允许 = new Set(允许列表)
  const 留 = 全部.filter((条目) => {
    const pid = 提取表情包Id(条目)
    return !pid || 允许.has(pid)
  })
  if (!留.length) {
    return { entries: 全部, filtered: false, totalCount: 全部.length, keptCount: 全部.length }
  }
  return {
    entries: 留,
    filtered: 留.length < 全部.length,
    totalCount: 全部.length,
    keptCount: 留.length,
  }
}


/**
 * 表情描述二级模糊匹配（纯逻辑，可单测）。
 *
 * 顺序固定，防张冠李戴：
 *   0. 精确 path / url 标识直发；
 *   1. 去标点后全等；
 *   2. 子串（带否定词守卫，防「可以」误命中「不可以」；caption/name 双向，keywords/key/tag 只认字段包含 query）；
 *   3. 字重合度 + 最长公共子串评分（仅对 >= 3 字启用，禁止 2 字词单字碰瓷，如「早安→晚安」「抱抱→抱歉」「哭了→卡了」）。
 *
 * 评分 = 0.4 * (最长公共子串 / 较长长度) + 0.6 * (字重合 / 较长长度)。
 * 较长长度 >= 3 时还要求「公共子串 >= 2」或「字重合 >= 60%」，避免只共用一个字就乱配。
 *
 * @param {unknown} query 模型写的表情描述（或精确 path）
 * @param {unknown} catalogEntries 表情库条目（对象数组，至少带 caption；也可传字符串数组）
 * @returns {any|null} 命中的原始条目；没命中返回 null（调用方据此不乱配图）
 */
/** 解析 `vhash:<dhash>:<ahash>` 视觉避重键；不合法返回 null。 */
const 解析视觉避重键 = (s) => {
  const m = /^vhash:([0-9a-f]{16}):([0-9a-f]{16})$/i.exec(String(s || '').trim())
  if (!m) return null
  const dhash = normalizeVisualHashHex(m[1])
  const ahash = normalizeVisualHashHex(m[2])
  return dhash && ahash ? { dhash, ahash } : null
}


const 规范避重键集合 = (opts = {}) => {
  const 集合 = new Set()
  const visuals = []
  const seenVis = new Set()
  const 加视觉 = (dhashRaw, ahashRaw) => {
    const dhash = normalizeVisualHashHex(dhashRaw)
    const ahash = normalizeVisualHashHex(ahashRaw)
    if (!dhash || !ahash) return
    const key = `${dhash}:${ahash}`
    if (seenVis.has(key)) return
    seenVis.add(key)
    visuals.push({ dhash, ahash })
  }
  const 加 = (val, prefix = '') => {
    const s = String(val == null ? '' : val).trim()
    if (!s) return
    if (!prefix) {
      const vis = 解析视觉避重键(s)
      if (vis) {
        加视觉(vis.dhash, vis.ahash)
        return
      }
    }
    if (prefix) {
      集合.add(`${prefix}${s.toLowerCase()}`)
      return
    }
    集合.add(s)
    const np = 规范表情路径(s)
    if (np) 集合.add(np)
  }
  const o = 是对象(opts) ? opts : {}
  for (const src of [o.avoidKeys, o.avoidUrls, o.avoidPaths]) {
    if (src && typeof src[Symbol.iterator] === 'function' && typeof src !== 'string') {
      for (const item of src) 加(item)
    }
  }
  if (o.avoidHashes && typeof o.avoidHashes[Symbol.iterator] === 'function' && typeof o.avoidHashes !== 'string') {
    for (const h of o.avoidHashes) 加(h, 'hash:')
  }
  if (Array.isArray(o.avoidVisuals)) {
    for (const v of o.avoidVisuals) {
      if (是对象(v)) 加视觉(v.dhash, v.ahash)
    }
  }
  return { keys: 集合, visuals, size: 集合.size + visuals.length }
}


const 条目内容哈希 = (条目) => {
  if (!是对象(条目)) return ''
  return String(条目.hash || 条目.file_hash || 条目.sha256 || 条目.md5 || '').trim().toLowerCase()
}


const 条目命中避重 = (条目, avoidSpec) => {
  if (!avoidSpec) return false
  // 兼容旧调用：若直接传 Set
  const keys = avoidSpec instanceof Set ? avoidSpec : avoidSpec.keys
  const visuals = avoidSpec instanceof Set ? [] : (avoidSpec.visuals || [])
  if ((!keys || !keys.size) && !visuals.length) return false
  if (typeof 条目 === 'string') return Boolean(keys && keys.has(条目.trim()))
  if (!是对象(条目)) return false
  if (keys && keys.size) {
    const h = 条目内容哈希(条目)
    if (h && (keys.has(h) || keys.has(`hash:${h}`))) return true
    const u = String(条目.url || '').trim()
    if (u && keys.has(u)) return true
    const p = 规范表情路径(条目.path)
    if (p && keys.has(p)) return true
    const lp = 规范表情路径(条目.localPath)
    if (lp && (keys.has(lp) || keys.has(lp.toLowerCase()))) return true
    const c = String(条目.caption || '').trim()
    if (c && keys.has(`caption:${c}`)) return true
  }
  if (visuals.length && 条目.dhash && 条目.ahash) {
    for (const v of visuals) {
      if (isVisualFingerprintMatch(条目, v, { maxDhash: 2, maxAhash: 2 })) return true
    }
  }
  return false
}


const 从候选池挑一张 = (items, rng) => {
  if (!items.length) return null
  if (items.length === 1 || typeof rng !== 'function') return items[0]
  const r = Number(rng())
  const idx = Number.isFinite(r) ? Math.max(0, Math.min(items.length - 1, Math.floor(r * items.length))) : 0
  return items[idx]
}


const 表情包优先权 = (条目) => {
  const pid = 提取表情包Id(条目)
  if (pid === 'dsh-meme-user') return 100
  if (pid === 'dafeiyu-learned') return 40
  if (pid === 'maid-emoji') return 30
  if (pid === 'pack-mvc2p5cv') return 20
  if (pid === 'dafeiyu-001') return 15
  return 10
}


/**
 * 合并跨包完全同图（相同内容哈希）的重复条目：
 * - 同一张图片只留 1 个主席位，避免“刚避开 A 包的图，下一轮又抽中 B 包里的同一张图”；
 * - 把副条目的 caption 收进主条目的 aliases，把副条目的 keywords/key 词片合并进主条目的 key，
 *   确保两种描述词都能正常命中。
 *
 * @param {unknown} entries
 * @returns {any[]}
 */
export function dedupeMemeCatalogEntries(entries) {
  const 列表 = Array.isArray(entries) ? entries : []
  if (!列表.length) return []
  const 分组 = new Map()
  const 无哈希 = []
  for (let i = 0; i < 列表.length; i++) {
    const 条目 = 列表[i]
    if (!是对象(条目)) {
      无哈希.push({ 序: i, 条目 })
      continue
    }
    const h = 条目内容哈希(条目)
    if (!h) {
      无哈希.push({ 序: i, 条目 })
      continue
    }
    if (!分组.has(h)) 分组.set(h, [])
    分组.get(h).push({ 序: i, 条目 })
  }

  const 合并结果 = []
  for (const [, 组] of 分组.entries()) {
    组.sort((a, b) => (
      表情包优先权(b.条目) - 表情包优先权(a.条目)
      || String(b.条目.caption || '').length - String(a.条目.caption || '').length
      || a.序 - b.序
    ))
    const 主 = { ...组[0].条目 }
    const 首序 = 组[0].序
    const 包集合 = new Set()
    for (const { 条目 } of 组) {
      if (!是对象(条目)) continue
      const pid = 提取表情包Id(条目)
      if (pid) 包集合.add(pid)
      if (Array.isArray(条目.packIds)) {
        for (const x of 条目.packIds) {
          const p = String(x == null ? '' : x).trim()
          if (p) 包集合.add(p)
        }
      }
    }
    主.packIds = [...包集合]
    const 别名集 = new Set(Array.isArray(主.aliases) ? 主.aliases.map((x) => String(x || '').trim()).filter(Boolean) : [])
    const 主清 = 清表情文(主.caption || '')
    const 词片集 = new Set()
    const 词清集 = new Set()
    const 吸词 = (raw) => {
      for (const 片 of String(raw == null ? '' : raw).split(/[,，、/|;；\s]+/)) {
        const s = 片.trim()
        const k = 清表情文(s)
        if (s && k && !词清集.has(k)) {
          词清集.add(k)
          词片集.add(s)
        }
      }
    }
    吸词(主.keywords)
    吸词(主.key)
    for (let i = 1; i < 组.length; i++) {
      const 副 = 组[i].条目
      const 副描 = String(副.caption || '').trim()
      if (副描 && 清表情文(副描) !== 主清) 别名集.add(副描)
      if (Array.isArray(副.aliases)) {
        for (const a of 副.aliases) {
          const sa = String(a || '').trim()
          if (sa && 清表情文(sa) !== 主清) 别名集.add(sa)
        }
      }
      吸词(副.keywords)
      吸词(副.key)
    }
    if (别名集.size) 主.aliases = [...别名集]
    if (词片集.size) {
      const 合并词 = [...词片集].join(' ')
      主.key = 合并词
      if (typeof 主.keywords === 'string' || !主.key) 主.keywords = 合并词
    }
    合并结果.push({ 序: 首序, 条目: 主 })
  }

  return 合并结果
    .concat(无哈希)
    .sort((a, b) => a.序 - b.序)
    .map((x) => x.条目)
}


/**
 * 汇总全局与各人设引用的表情包 ID，供底座一次拉取足够多的图库。
 * 全局列表为 null / 空时返回 null（表示拉全库）。
 *
 * @param {unknown} globalEnabledPackIds
 * @param {unknown} personas
 * @returns {string[]|null}
 */
export function collectAllReferencedMemePackIds(globalEnabledPackIds, personas) {
  if (!Array.isArray(globalEnabledPackIds)) return null
  const 全局 = globalEnabledPackIds.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
  if (!全局.length) return null
  const 集合 = new Set(全局)
  for (const p of Array.isArray(personas) ? personas : []) {
    if (!p || typeof p !== 'object') continue
    if (Array.isArray(p.memePackIds)) {
      for (const x of p.memePackIds) {
        const s = String(x == null ? '' : x).trim()
        if (s) 集合.add(s)
      }
    }
    const stealPack = String(p.stealPackId ?? p.偷图目标包 ?? '').trim()
    if (stealPack) 集合.add(stealPack)
  }
  return [...集合]
}


// 偷图记录 / 表情条目的路径规范化匹配键：兼容 memePath、relPath、相对 / 同源 URL。
const 偷图条目路径键 = (entry) => {
  const keys = new Set()
  const addRaw = (raw) => {
    if (raw == null || raw === '') return
    let s = String(raw).trim().replace(/\\/g, '/')
    if (!s) return
    s = s.replace(/^https?:\/\/[^/?#]+/i, '')
    // 新版工作台静态图路由 /dsh-wechat-bridge/meme-file?packId=...&path=... 必须先解析 query 再剥除，
    // 否则全库所有条目会被截断成同一个裸路径 "dsh-wechat-bridge/meme-file" 导致人设隔离误杀全库！
    if (/\/meme-file(?:\?|$)/i.test(s)) {
      try {
        const u = new URL(s.startsWith('/') ? s : `/${s}`, 'http://localhost')
        const pack = String(u.searchParams.get('packId') || '').trim()
        const rel = 规范表情路径(u.searchParams.get('path') || '')
        if (pack && rel) {
          keys.add(`${pack}/${rel}`)
          if (pack === 'dsh-meme-user') keys.add(rel)
        }
      } catch (error) {}
      return
    }
    s = 规范表情路径(s).replace(/[?#].*$/, '')
    if (!s) return
    keys.add(s)
    if (s.startsWith('dsh-meme-user/')) keys.add(s.slice('dsh-meme-user/'.length))
    const m = s.match(/^dsh-memes\/([^/]+)\/(.+)$/)
    if (m) {
      let pack = m[1]
      let rest = m[2]
      try {
        pack = decodeURIComponent(pack)
        rest = decodeURIComponent(rest)
      } catch (error) {}
      keys.add(`${pack}/${rest}`)
      if (pack === 'dsh-meme-user') {
        keys.add(rest)
        keys.add(`dsh-meme-user/${rest}`)
      }
    }
  }
  if (是对象(entry)) {
    addRaw(entry.memePath)
    const rel = String(entry.relPath || '').trim().replace(/^\/+/, '')
    if (rel) {
      addRaw(rel)
      const packId = String(entry.packId || '').trim() || 提取偷图包Id(entry) || 'dsh-meme-user'
      addRaw(`${packId}/${rel}`)
      if (packId === 'dsh-meme-user') addRaw(`dsh-meme-user/${rel}`)
    }
    addRaw(entry.url)
    addRaw(entry.path)
  }
  return keys
}


const 计算偷图归属人设 = (rec, defaultPersonaId) => {
  const 集合 = new Set()
  if (是对象(rec)) {
    if (Array.isArray(rec.personaIds)) {
      for (const x of rec.personaIds) {
        const p = sanitizePersonaId(x)
        if (p) 集合.add(p)
      }
    }
    const p = sanitizePersonaId(rec.personaId)
    if (p) 集合.add(p)
  }
  if (!集合.size) {
    const d = sanitizePersonaId(defaultPersonaId)
    if (d) 集合.add(d)
  }
  return [...集合]
}


/**
 * 按当前人设切出专属表情表：
 *   ① 先按人设专属图库（空则回退全局启用图库）过滤；
 *   ② 再按偷图归属隔离 dsh-meme-user 里的偷图（主人手传的无记录图所有人可用）；
 *   ③ 最后才做跨包同图去重，保留当前人设所在包的 caption。
 *
 * @param {unknown} rawEntries
 * @param {{ persona?: any, defaultPersonaId?: string, globalEnabledPackIds?: unknown, stolenItems?: unknown, isolateStolen?: boolean, dedupe?: boolean }} [opts]
 * @returns {any[]}
 */
export function filterMemesForPersona(rawEntries, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const 列表 = Array.isArray(rawEntries) ? rawEntries : []
  const persona = o.persona && typeof o.persona === 'object' ? o.persona : null
  const defaultPersonaId = o.defaultPersonaId
  const rawTarget = persona && Array.isArray(persona.memePackIds) && persona.memePackIds.length > 0
    ? persona.memePackIds
    : o.globalEnabledPackIds
  const targetPacks = Array.isArray(rawTarget)
    ? [...new Set(rawTarget.map((x) => String(x == null ? '' : x).trim()).filter(Boolean))]
    : []
  const 目标集 = new Set(targetPacks)
  let out = 列表
  if (目标集.size) {
    out = out.filter((条目) => {
      const pid = 提取表情包Id(条目)
      if (!pid) return true
      if (目标集.has(pid)) return true
      if (是对象(条目) && Array.isArray(条目.packIds) && 条目.packIds.some((x) => 目标集.has(String(x == null ? '' : x).trim()))) return true
      return false
    })
  }
  if (o.isolateStolen !== false) {
    const stolen = Array.isArray(o.stolenItems) ? o.stolenItems : []
    const 偷图索引 = new Map()
    for (const it of stolen) {
      if (!是对象(it)) continue
      for (const k of 偷图条目路径键(it)) {
        if (!偷图索引.has(k)) 偷图索引.set(k, it)
      }
    }
    if (偷图索引.size) {
      const curPid = sanitizePersonaId((persona && persona.id) || defaultPersonaId)
      out = out.filter((条目) => {
        let rec = null
        for (const k of 偷图条目路径键(条目)) {
          if (偷图索引.has(k)) {
            rec = 偷图索引.get(k)
            break
          }
        }
        // 无偷图记录 = 主人手动上传（任意本地包）：放行给所有人设。
        if (!rec) return true
        const owners = 计算偷图归属人设(rec, defaultPersonaId)
        if (!owners.length) return true
        return owners.includes(curPid)
      })
    }
  }
  return o.dedupe !== false ? dedupeMemeCatalogEntries(out) : out
}


/**
 * 按当前人设过滤偷图轻索引条目，供轻推候选 / 反杀槽位隔离他人设的偷图。
 *
 * @param {unknown} stolenItems
 * @param {{ personaId?: string, defaultPersonaId?: string, isolateStolen?: boolean }} [opts]
 * @returns {any[]}
 */
export function filterStolenItemsForPersona(stolenItems, opts = {}) {
  const 列表 = Array.isArray(stolenItems) ? stolenItems : []
  const o = opts && typeof opts === 'object' ? opts : {}
  if (o.isolateStolen === false) return 列表.slice()
  const curPid = sanitizePersonaId(o.personaId || o.defaultPersonaId)
  return 列表.filter((it) => {
    if (!是对象(it)) return true
    const owners = 计算偷图归属人设(it, o.defaultPersonaId)
    if (!owners.length) return true
    return owners.includes(curPid)
  })
}


// 精准同义情绪/动作桥接表（严格同极性，仅在精确/子串/模糊全部失配时才启用，绝不跨极性或单字碰瓷）。
const 表情同义词组 = Object.freeze([
  ['馋', '流口水', '想吃', '干饭', '吃白饭', '奶茶', '美食', '吃面'],
  ['瑟瑟发抖', '发抖', '害怕', '惊恐', '求放过', '吓死'],
  ['无聊', '发呆', '摸鱼', '躺平', '摆烂', '不想努力', '叹气'],
  ['打哈欠', '困了打哈欠', '犯困', '好困', '睡不醒', '打盹', '睡觉', '枕头'],
  ['瘫着', '猫猫瘫着', '趴着', '猫猫趴着摆烂', '趴桌', '躺平', '摆烂', '瘫倒', '瘫成一摊'],
  ['脸红了', '脸红', '害羞', '腼腆', '心动', '不好意思'],
  ['指指点点', '指着你', '伸手指', '鄙夷地指着你'],
  ['拿锅铲', '举刀', '劈成两半', '拔剑', '挥拳'],
  ['猫猫', '小猫', '橘猫', '白猫', '黑猫'],
  ['得意', '坏笑', '嘿嘿', '偷笑', '俏皮', '憨笑'],
  ['震惊', '惊讶', '呆滞', '懵圈', '瞳孔地震', '石化'],
  ['气鼓鼓', '炸毛', '生气', '怒吼', '生胖气'],
])


const 表情虚词正则 = /[了着过的啊呀吧呢嘛啦哇哦哈]/g


const 扩充同义词 = (q) => {
  const 否定 = 否定前缀字.has(Array.from(q)[0] || '')
  const 精确出 = new Set()
  const 包含出 = new Set()
  for (const 组 of 表情同义词组) {
    const 精确 = 组.some((w) => 清表情文(w) === q)
    if (否定 && !精确) continue
    if (精确) {
      for (const w of 组) {
        const cw = 清表情文(w)
        if (cw && cw !== q) 精确出.add(cw)
      }
      continue
    }
    const 命中 = 组.some((w) => {
      const cw = 清表情文(w)
      return cw && Array.from(cw).length >= 2 && q.includes(cw)
    })
    if (!命中) continue
    for (const w of 组) {
      const cw = 清表情文(w)
      if (cw && cw !== q) 包含出.add(cw)
    }
  }
  return 精确出.size ? [...精确出] : [...包含出]
}


export function fuzzyMatchMemeCaption(query, catalogEntries, opts = {}) {
  const 原始 = String(query == null ? '' : query).trim()
  const 表 = Array.isArray(catalogEntries) ? catalogEntries : []
  if (!原始 || !表.length) return null
  const o = 是对象(opts) ? opts : {}
  const 避重集 = 规范避重键集合(o)
  const rng = typeof o.rng === 'function' ? o.rng : null

  // 0. 精确 path / url 标识直发（支持 packId/memes/... 或去前缀相对路径）
  if (原始.includes('/')) {
    const qp = 规范表情路径(原始)
    for (const 条目 of 表) {
      if (!是对象(条目)) continue
      const ep = 规范表情路径(条目.path)
      const eu = String(条目.url || '').trim()
      if ((ep && ep === qp) || (eu && (eu === 原始 || eu.endsWith('/' + qp)))) return 条目
    }
  }

  const q = 清表情文(原始)
  if (!q) return null

  // ① 全等：caption / aliases / keywords / 任意字段都算；多条命中时避开近期刚发过的图。
  const 全等们 = []
  for (const 条目 of 表) {
    for (const f of 表情候选字段(条目)) {
      if (f.值 === q) {
        全等们.push(条目)
        break
      }
    }
  }
  if (全等们.length) {
    const 未冷 = 避重集.size ? 全等们.filter((x) => !条目命中避重(x, 避重集)) : 全等们
    return 从候选池挑一张(未冷.length ? 未冷 : 全等们, rng)
  }

  // ② 子串（带否定词反转守卫）：
  //    - caption / name / aliases 双向；
  //    - keywords / key / tag 允许「词片包含 query」，也允许「>=2 字词片被 query 包含」（如「脸红了」→「脸红」，严格禁止 1 字反向碰瓷）。
  const 子串们 = []
  const q字长 = Array.from(q).length
  for (const 条目 of 表) {
    let 最低 = null
    for (const f of 表情候选字段(条目)) {
      let 命中 = false
      let 惩罚 = 0
      if (f.两向) {
        命中 = 安全包含子串(f.值, q) || 安全包含子串(q, f.值)
      } else if (安全包含子串(f.值, q)) {
        命中 = true
      } else if (Array.from(f.值).length >= 2 && 安全包含子串(q, f.值)) {
        命中 = true
        惩罚 = 35
      }
      if (!命中) continue
      const 差 = Math.abs(Array.from(f.值).length - q字长)
      const 分 = 差 * 10 + 惩罚 - f.权重
      if (最低 === null || 分 < 最低) 最低 = 分
    }
    if (最低 !== null) 子串们.push({ 条目, 分: 最低 })
  }
  if (子串们.length) {
    子串们.sort((a, b) => a.分 - b.分)
    const 最优分 = 子串们[0].分
    const 未冷高分 = 避重集.size
      ? 子串们.filter((x) => !条目命中避重(x.条目, 避重集) && x.分 <= 最优分 + 70)
      : []
    const 池 = 未冷高分.length
      ? 未冷高分.filter((x) => x.分 <= 未冷高分[0].分 + 45)
      : 子串们.filter((x) => x.分 <= 最优分 + 20)
    return (从候选池挑一张(池, rng) || 子串们[0]).条目
  }

  // ③ 模糊：只对 >= 3 字的描述与候选启用，彻底封死 2 字词单字碰瓷（如「早安→晚安」「抱抱→抱歉」「哭了→卡了」）
  // 并禁止跨越否定前缀极性做模糊匹配（如「不开心」不能模糊撞到「开心大笑」）。
  const q长 = Array.from(q).length
  if (q长 >= 3) {
    const q否定 = 否定前缀字.has(Array.from(q)[0] || '')
    const 模糊们 = []
    for (const 条目 of 表) {
      let 最高 = null
      for (const f of 表情候选字段(条目)) {
        const c = f.值
        const c长 = Array.from(c).length
        if (c长 < 3) continue
        const c否定 = 否定前缀字.has(Array.from(c)[0] || '')
        if (q否定 !== c否定) continue
        const 长 = Math.max(q长, c长)
        const 子串 = 最长公共子串长(q, c)
        const 重 = 字符重合数(q, c)
        if (!子串 && !重) continue
        const 分 = 0.4 * (子串 / 长) + 0.6 * (重 / 长)
        if (分 < 0.5) continue
        // 长描述必须有两个字以上的实在重合，不能只凭一个字碰瓷。
        if (长 >= 3 && 子串 < 2 && 重 < Math.ceil(长 * 0.6)) continue
        const 排序 = 分 * 10 + f.权重
        if (最高 === null || 排序 > 最高) 最高 = 排序
      }
      if (最高 !== null) 模糊们.push({ 条目, 排序: 最高 })
    }
    if (模糊们.length) {
      模糊们.sort((a, b) => b.排序 - a.排序)
      const 最高分 = 模糊们[0].排序
      const 未冷高分 = 避重集.size
        ? 模糊们.filter((x) => !条目命中避重(x.条目, 避重集) && x.排序 >= 最高分 * 0.85)
        : []
      const 池 = 未冷高分.length
        ? 未冷高分.filter((x) => x.排序 >= 未冷高分[0].排序 - 0.8)
        : 模糊们.filter((x) => x.排序 >= 最高分 - 0.35)
      return (从候选池挑一张(池, rng) || 模糊们[0]).条目
    }
  }

  // ④ 安全拆词共现 + 同义词桥接兜底：
  //    仅当上述 ①②③ 全未命中时启用，解决「猫猫瘫着 / 瑟瑟发抖 / 馋 / 无聊 / 困了打哈欠」等自然短语。
  //    严格守卫：不碰 2 字叠词（如「抱抱」）的单字拆解，不跨否定字反转。
  const 兜底们 = []
  const 同义词们 = 扩充同义词(q)
  const 实干 = q.replace(表情虚词正则, '')
  const 实字 = [...new Set(Array.from(实干))]
  const 切片2 = []
  const 实字数组 = Array.from(实干)
  for (let i = 0; i <= 实字数组.length - 2; i++) {
    const p2 = 实字数组[i] + 实字数组[i + 1]
    if (实字数组[i] !== 实字数组[i + 1]) 切片2.push(p2)
  }

  if (同义词们.length || 实字.length >= 2 || 切片2.length) {
    for (const 条目 of 表) {
      let 最高 = 0
      const 全串 = 表情候选字段(条目).map((f) => f.值).join(' ')
      if (!全串) continue
      // 4a. 同义词严格子串匹配（>=2 字同义词或与关键字全等）
      for (const syn of 同义词们) {
        for (const f of 表情候选字段(条目)) {
          if (f.值 === syn || (Array.from(syn).length >= 2 && 安全包含子串(f.值, syn))) {
            最高 = Math.max(最高, 12 + f.权重)
          }
        }
      }
      // 4b. >=4 字短语拆词 / 多实字共现（例如「猫猫瘫着」→ 猫 + 瘫，或 2 字非叠词片）
      if (q长 >= 4 && !否定前缀字.has(Array.from(q)[0] || '')) {
        for (const p2 of 切片2) {
          if (安全包含子串(全串, p2)) 最高 = Math.max(最高, 10)
        }
        if (实字.length >= 2) {
          let 命中实字 = 0
          for (const ch of 实字) {
            if (全串.includes(ch)) 命中实字 += 1
          }
          if (命中实字 >= 2) 最高 = Math.max(最高, 6 + 命中实字 * 2)
        }
      }
      if (最高 > 0) 兜底们.push({ 条目, 分: 最高 })
    }
  }
  if (!兜底们.length) return null
  兜底们.sort((a, b) => b.分 - a.分)
  const 兜底最高 = 兜底们[0].分
  const 未冷兜底 = 避重集.size
    ? 兜底们.filter((x) => !条目命中避重(x.条目, 避重集) && x.分 >= 兜底最高 - 4)
    : []
  const 兜底池 = 未冷兜底.length ? 未冷兜底 : 兜底们.filter((x) => x.分 >= 兜底最高 - 2)
  return (从候选池挑一张(兜底池, rng) || 兜底们[0]).条目
}


/**
 * 带双窗口防重策略的表情匹配（纯逻辑）：
 *   - avoidKeys / avoidVisuals：2 小时软避重集合
 *   - hardAvoidKeys / hardAvoidVisuals：15 分钟硬冷却集合（为空时退化为仅软避重）
 *   - allowSameTagSubstitute：当首选命中冷却图时，优先在同一 tag / 同义情绪内挑未冷却替代图（默认 true）
 *   - bypassExplicitPath：显式传 packId/memes/... 路径时跳过硬拦截（默认 true）
 *
 * @returns {{
 *   entry: any|null,
 *   substituted: boolean,
 *   originalCaption: string,
 *   blockedByHardCooldown: boolean,
 *   blockedCaption: string,
 * }}
 */
export function matchMemeWithCoolingPolicy(query, catalogEntries, opts = {}) {
  const 原始 = String(query == null ? '' : query).trim()
  const 表 = Array.isArray(catalogEntries) ? catalogEntries : []
  const 空果 = { entry: null, substituted: false, originalCaption: '', blockedByHardCooldown: false, blockedCaption: '' }
  if (!原始 || !表.length) return 空果

  const o = 是对象(opts) ? opts : {}
  const rng = typeof o.rng === 'function' ? o.rng : null
  const 显式路径 = 原始.includes('/')
  const 软避重 = 规范避重键集合(o)
  const 硬避重 = 规范避重键集合({
    avoidKeys: o.hardAvoidKeys,
    avoidUrls: o.hardAvoidUrls,
    avoidPaths: o.hardAvoidPaths,
    avoidHashes: o.hardAvoidHashes,
    avoidVisuals: o.hardAvoidVisuals,
  })

  // 1. 先跑常规匹配（已自动避开软避重集合中的多数多候选）
  const 首选 = fuzzyMatchMemeCaption(原始, 表, o)
  if (!首选) return 空果
  if (显式路径 && o.bypassExplicitPath !== false) {
    return { ...空果, entry: 首选 }
  }

  const 命中硬冷 = 硬避重.size > 0 && 条目命中避重(首选, 硬避重)
  const 命中软冷 = 软避重.size > 0 && 条目命中避重(首选, 软避重)
  if (!命中硬冷 && !命中软冷) {
    return { ...空果, entry: 首选 }
  }

  // 2. 首选处于冷却中：尝试同情绪（同 tag 且非通用泛标签 / 或同关键词重合）的未冷却图替换
  const 允许替换 = o.allowSameTagSubstitute !== false
  const 泛标签 = new Set(['', 'wechat', 'daily', 'other', 'misc', 'default', 'general'])
  if (允许替换) {
    const 原tag = 清表情文(是对象(首选) ? (首选.tag || '') : '')
    const 原词集 = new Set(
      (是对象(首选) ? String(首选.keywords || 首选.key || '') : '')
        .split(/[,，、/|;；\s]+/)
        .map((w) => 清表情文(w))
        .filter((w) => Array.from(w).length >= 2 && !轻推噪声词.has(w)),
    )
    // 注意：替换图严禁跨否定前缀反转（如原图是「不开心」不能换成「开心」）
    const 原否定 = 否定前缀字.has(Array.from(清表情文(是对象(首选) ? (首选.caption || '') : 原始))[0] || '')

    const 候选 = []
    for (const 条目 of 表) {
      if (条目 === 首选) continue
      if (条目命中避重(条目, 软避重) || 条目命中避重(条目, 硬避重)) continue
      const 候描 = 清表情文(是对象(条目) ? (条目.caption || '') : String(条目 || ''))
      if (候描 && 否定前缀字.has(Array.from(候描)[0] || '') !== 原否定) continue

      let 分 = 0
      const 候tag = 清表情文(是对象(条目) ? (条目.tag || '') : '')
      if (原tag && !泛标签.has(原tag) && 候tag === 原tag) 分 += 10
      if (原词集.size) {
        const 候字段 = 表情候选字段(条目)
        let 词重合 = 0
        for (const w of 原词集) {
          if (候字段.some((f) => f.值 === w || 安全包含子串(f.值, w))) 词重合 += 1
        }
        if (词重合 > 0) 分 += 词重合 * 8
      }
      if (分 > 0) 候选.push({ 条目, 分 })
    }
    if (候选.length) {
      候选.sort((a, b) => b.分 - a.分)
      const 最高分 = 候选[0].分
      const 池 = 候选.filter((x) => x.分 >= 最高分 - 2).map((x) => x.条目)
      const 替 = 从候选池挑一张(池, rng) || 候选[0].条目
      return {
        entry: 替,
        substituted: true,
        originalCaption: 表情展示描述(首选),
        blockedByHardCooldown: false,
        blockedCaption: '',
      }
    }
  }

  // 3. 找不到任何未冷却同情绪替代图：
  //    - 在 15 分钟硬冷却内：明确拦截，返回 blockedByHardCooldown = true
  //    - 仅在 2 小时软冷却内：允许回退发出首选
  if (命中硬冷) {
    return {
      entry: null,
      substituted: false,
      originalCaption: 表情展示描述(首选),
      blockedByHardCooldown: true,
      blockedCaption: 表情展示描述(首选),
    }
  }
  return { ...空果, entry: 首选 }
}


/**
 * 搜图 / 失配推荐专用检索函数：
 *   - 传了 query 时按多关键词拆分、同义词、字符重合打分，只保留分 > 0 的结果；
 *   - query 为空时按 tag 筛选（或全库随机抽一批未冷却图）；
 *   - 自动把冷却中的图沉底，优先把近期没发过的新图推到前面。
 */
export function searchMemeCatalog(query, catalogEntries, opts = {}) {
  const 库 = Array.isArray(catalogEntries) ? catalogEntries : []
  if (!库.length) return []
  const o = 是对象(opts) ? opts : {}
  const limitRaw = Number(o.limit)
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(24, Math.floor(limitRaw))) : 10
  const tagFilter = 清表情文(o.tag || '')
  const 避重集 = 规范避重键集合(o)
  const rng = typeof o.rng === 'function' ? o.rng : null
  const qRaw = String(query == null ? '' : query).trim()
  const qTokens = qRaw
    ? qRaw.split(/[\s,，、/|;；]+/).map((t) => 清表情文(t)).filter(Boolean)
    : []

  const 候选们 = []
  for (let i = 0; i < 库.length; i++) {
    const 条目 = 库[i]
    const 描述 = 表情展示描述(条目)
    if (!描述) continue
    if (tagFilter) {
      const t = 清表情文(是对象(条目) ? (条目.tag || '') : '')
      if (!t || (!t.includes(tagFilter) && !tagFilter.includes(t))) continue
    }
    const 冷却中 = 条目命中避重(条目, 避重集)
    if (!qTokens.length) {
      候选们.push({ 条目, 描述, 分: 1, 冷却中, 序: i })
      continue
    }
    const 字段们 = 表情候选字段(条目)
    let 总分 = 0
    for (const qt of qTokens) {
      let 词最高 = 0
      for (const f of 字段们) {
        if (f.值 === qt) 词最高 = Math.max(词最高, 20 + f.权重)
        else if (安全包含子串(f.值, qt)) 词最高 = Math.max(词最高, 12 + f.权重)
        else if (Array.from(f.值).length >= 2 && 安全包含子串(qt, f.值)) 词最高 = Math.max(词最高, 9 + f.权重)
      }
      if (!词最高) {
        for (const syn of 扩充同义词(qt)) {
          for (const f of 字段们) {
            if (f.值 === syn || (Array.from(syn).length >= 2 && 安全包含子串(f.值, syn))) {
              词最高 = Math.max(词最高, 8 + f.权重)
            }
          }
        }
      }
      if (!词最高 && Array.from(qt).length >= 2) {
        const 全 = 字段们.map((f) => f.值).join(' ')
        const 单字们 = [...new Set(Array.from(qt.replace(表情虚词正则, '')))]
        let 命中 = 0
        for (const ch of 单字们) if (全.includes(ch)) 命中 += 1
        if (命中 >= 2 || (单字们.length === 1 && 命中 === 1 && Array.from(qt).length === 1)) {
          词最高 = Math.max(词最高, 3 + 命中)
        }
      }
      总分 += 词最高
    }
    if (总分 > 0) 候选们.push({ 条目, 描述, 分: 总分, 冷却中, 序: i })
  }

  if (!候选们.length) return []
  const 未冷 = 候选们.filter((x) => !x.冷却中)
  const 已冷 = 候选们.filter((x) => x.冷却中)

  const 排 = (arr) => {
    if (!qTokens.length && rng) {
      for (let i = arr.length - 1; i > 0; i--) {
        const r = Number(rng())
        const j = Number.isFinite(r) ? Math.max(0, Math.min(i, Math.floor(r * (i + 1)))) : 0
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t
      }
      return arr
    }
    arr.sort((a, b) => {
      if (b.分 !== a.分) return b.分 - a.分
      if (rng) return (Number(rng()) || 0) - 0.5
      return a.序 - b.序
    })
    return arr
  }

  return 排(未冷).concat(排(已冷)).slice(0, limit).map((x) => ({
    caption: x.描述,
    tag: 是对象(x.条目) ? String(x.条目.tag || '') : '',
    keywords: 是对象(x.条目) ? String(x.条目.keywords || x.条目.key || '') : '',
    path: 是对象(x.条目) ? String(x.条目.path || '') : '',
    url: 是对象(x.条目) ? String(x.条目.url || '') : '',
    hash: 条目内容哈希(x.条目),
    cooling: x.冷却中,
  }))
}


// ---------- 表情包轻推：定时给模型几个现成候选，让它一步抄进 [表情: ...] ----------

const 轻推候选默认数 = 7

const 轻推候选最大数 = 12

const 轻推相关最多 = 4


const 轻推展示 = (v) => String(v == null ? '' : v)
  .replace(/\s+/g, ' ')
  .replace(/[\[\]【】［］]/g, '')
  .trim()
  .slice(0, 40)


/** 从表情库条目里挑一个给人看的标准描述；caption 优先，其次 name / tag / 首个关键词。 */
const 表情展示描述 = (条目) => {
  if (typeof 条目 === 'string') return 轻推展示(条目)
  if (!是对象(条目)) return ''
  for (const k of ['caption', 'name', 'tag']) {
    const v = 轻推展示(条目[k])
    if (v) return v
  }
  for (const k of ['keywords', 'key']) {
    const 首 = String(条目[k] == null ? '' : 条目[k]).split(/[,，、/|;；\s]+/).find(Boolean)
    const v = 轻推展示(首)
    if (v) return v
  }
  return ''
}


/** 表情条目的可比较词片：caption / name 整体算，keywords / tag 再拆成小词。 */
const 表情可比较词片 = (条目) => {
  const 出 = new Set()
  const 加 = (v) => {
    const t = 清表情文(v)
    if (t) 出.add(t)
  }
  if (typeof 条目 === 'string') {
    加(条目)
    return [...出]
  }
  if (!是对象(条目)) return []
  for (const k of ['caption', 'name', 'tag', 'keywords', 'key']) {
    const raw = String(条目[k] == null ? '' : 条目[k]).trim()
    if (!raw) continue
    加(raw)
    if (k === 'keywords' || k === 'key') {
      for (const 片 of raw.split(/[,，、/|;；\s]+/)) 加(片)
    }
  }
  return [...出]
}


const 轻推噪声词 = new Set(['微信', '表情', '表情包', '偷图', '图片', '动图', '日常', '通用'])


/** 轻量相关性：词片全等 / 包含最重，其次字重合 + 最长公共子串（过滤通用标签防刷高分）。 */
const 表情相关分 = (text, 条目) => {
  const q = 清表情文(text)
  if (!q) return 0
  const q字 = new Set(Array.from(q))
  let 分 = 0
  for (const 词 of 表情可比较词片(条目)) {
    if (!词 || 轻推噪声词.has(词)) continue
    if (词 === q) {
      分 += 12
      continue
    }
    if (词.length >= 2 && q.includes(词)) {
      分 += 7
      continue
    }
    if (q.length >= 2 && 词.includes(q)) {
      分 += 6
      continue
    }
    let 重合 = 0
    for (const ch of new Set(Array.from(词))) {
      if (q字.has(ch)) 重合 += 1
    }
    const 子串 = 最长公共子串长(q, 词)
    if (重合 >= 2) 分 += 重合 * 1.5
    if (子串 >= 2) 分 += 子串 * 2
  }
  return 分
}


/** 由字符串生成一个稳定的 [0, 1) 伪随机序列，缺省时也能换一批而不是每次同一批。 */
const 稳定随机 = (seed) => {
  let h = 2166136261
  for (const ch of String(seed == null ? '' : seed)) {
    h = Math.imul(h ^ ch.codePointAt(0), 16777619)
  }
  let 状态 = h >>> 0
  return () => {
    状态 = (Math.imul(状态, 1664525) + 1013904223) >>> 0
    return 状态 / 4294967296
  }
}


/**
 * 从表情库里给「这一轮」挑几个现成候选。
 *
 * 规则：
 *   - 先按当前消息 text 的相关性排序，最多取 4 个命中词 / 情绪重合的；
 *   - 剩余名额用 rng（可注入）洗牌补足，保证去重、不总是同一批；
 *   - limit 默认 7，夹在 1..12；图库为空返回 []。
 *
 * @param {unknown} text 当前微信消息
 * @param {Array<string|{caption?: string, name?: string, keywords?: string, tag?: string}>} catalogEntries 表情库
 * @param {{ limit?: number, rng?: () => number, seed?: unknown }} [opts]
 * @returns {string[]} 标准展示描述（已去重）
 */
export function pickMemeNudgeCandidates(text, catalogEntries, opts = {}) {
  const 库 = Array.isArray(catalogEntries) ? catalogEntries : []
  if (!库.length) return []
  const o = 是对象(opts) ? opts : {}
  const limit数 = Number(o.limit)
  const limit = Number.isFinite(limit数)
    ? Math.max(1, Math.min(轻推候选最大数, Math.floor(limit数)))
    : 轻推候选默认数
  const 返回元 = Boolean(o.returnMeta)
  const 当前聊 = String(o.currentChat || '').trim()
  const 当前聊Id = String(o.currentChatId || '').trim()
  const 偷图槽位 = Number.isFinite(Number(o.stolenSlots))
    ? Math.max(0, Math.min(3, Math.floor(Number(o.stolenSlots))))
    : 2

  // 建立偷图元数据索引，便于识别「我的收藏」与「刚从本群偷的」条目。
  const 偷图列表 = Array.isArray(o.stolenItems) ? o.stolenItems : []
  const 偷按路径 = new Map()
  const 偷按描述 = new Map()
  for (const s of 偷图列表) {
    if (!是对象(s)) continue
    const mp = String(s.memePath || '').trim()
    const rp = String(s.relPath || '').trim()
    const ck = 清表情文(s.caption || '')
    if (mp) 偷按路径.set(mp, s)
    if (rp) {
      偷按路径.set(rp, s)
      偷按路径.set(`dsh-meme-user/${rp}`, s)
    }
    if (ck && !偷按描述.has(ck)) 偷按描述.set(ck, s)
  }

  const 避重集 = 规范避重键集合(o)
  const 全部 = []
  const 见过 = new Set()
  for (const 条目 of 库) {
    const 描述 = 表情展示描述(条目)
    const 键 = 清表情文(描述)
    if (!描述 || !键 || 见过.has(键)) continue
    见过.add(键)
    const 路径 = 是对象(条目) ? String(条目.path || '').trim() : ''
    const 包Id = 是对象(条目)
      ? (String(条目.packId || '').trim() || (路径.includes('/') ? 路径.split('/')[0] : ''))
      : ''
    const 偷记 = (路径 && 偷按路径.get(路径)) || 偷按描述.get(键) || null
    const 是收藏偷图 = Boolean(偷记) || 包Id === 'dsh-meme-user'
    const 来自本群 = Boolean(
      偷记 && (
        (当前聊Id && 偷记.fromChatId && String(偷记.fromChatId) === 当前聊Id)
        || (当前聊 && 偷记.fromChat && String(偷记.fromChat) === 当前聊)
      ),
    )
    全部.push({
      描述,
      条目,
      分: 表情相关分(text, 条目),
      序: 全部.length,
      冷却中: 条目命中避重(条目, 避重集),
      是收藏偷图,
      来自本群,
      来源群: 偷记 ? String(偷记.fromChat || '') : '',
      偷时: 偷记 ? Number(偷记.stolenAt || 0) : 0,
      用次: 偷记 ? Number(偷记.useCount || 0) : 0,
    })
  }
  if (!全部.length) return []

  // 若存在偷图/收藏图且允许预留反杀槽位，仅从未在近期冷却的偷图里挑（全部冷却时直接让位给全库新图）。
  const 专属偷图 = []
  if (偷图槽位 > 0 && (偷图列表.length > 0 || o.preferUserPack === true)) {
    const 偷候选 = 全部
      .filter((x) => x.是收藏偷图 && !x.冷却中)
      .sort((a, b) => (
        Number(b.来自本群) - Number(a.来自本群)
        || b.分 - a.分
        || a.用次 - b.用次
        || b.偷时 - a.偷时
        || a.序 - b.序
      ))
    for (const x of 偷候选.slice(0, Math.min(偷图槽位, limit))) {
      专属偷图.push(x)
    }
  }
  const 已挑 = new Set(专属偷图.map((x) => x.描述))
  const 偷图上限 = Math.max(1, 偷图槽位 || 1)
  let 已选偷图数 = 专属偷图.length

  const 相关上限 = Math.max(0, Math.min(轻推相关最多, limit - 专属偷图.length))
  const 相关候选 = 全部
    .filter((x) => !已挑.has(x.描述) && x.分 > 0)
    .sort((a, b) => Number(a.冷却中) - Number(b.冷却中) || b.分 - a.分 || a.序 - b.序)
  const 相关 = []
  for (const x of 相关候选) {
    if (相关.length >= 相关上限) break
    // 防止收藏偷图在「相关」阶段继续霸占剩余席位，优先留给全库常规表情
    if (x.是收藏偷图 && 已选偷图数 >= 偷图上限) continue
    相关.push(x)
    已挑.add(x.描述)
    if (x.是收藏偷图) 已选偷图数 += 1
  }
  const 余未冷常规 = 全部.filter((x) => !已挑.has(x.描述) && !x.冷却中 && !x.是收藏偷图)
  const 余未冷偷图 = 全部.filter((x) => !已挑.has(x.描述) && !x.冷却中 && x.是收藏偷图)
  const 余已冷常规 = 全部.filter((x) => !已挑.has(x.描述) && x.冷却中 && !x.是收藏偷图)
  const 余已冷偷图 = 全部.filter((x) => !已挑.has(x.描述) && x.冷却中 && x.是收藏偷图)

  const rng = typeof o.rng === 'function'
    ? o.rng
    : 稳定随机(`${String(text == null ? '' : text)}\u0000${全部.map((x) => x.描述).join('\u0001')}`)
  const 洗牌 = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const r = Number(rng())
      const j = Number.isFinite(r) ? Math.max(0, Math.min(i, Math.floor(r * (i + 1)))) : 0
      const t = arr[i]
      arr[i] = arr[j]
      arr[j] = t
    }
    return arr
  }
  const 余 = 洗牌(余未冷常规)
    .concat(洗牌(余未冷偷图))
    .concat(洗牌(余已冷常规))
    .concat(洗牌(余已冷偷图))

  const 最终 = 专属偷图
    .concat(相关)
    .concat(余.slice(0, Math.max(0, limit - 专属偷图.length - 相关.length)))

  if (返回元) {
    return 最终.map((x) => ({
      caption: x.描述,
      stolen: x.是收藏偷图,
      fromCurrentChat: x.来自本群,
      fromChat: x.来源群,
    }))
  }
  return 最终.map((x) => x.描述)
}


/**
 * 把候选拼成一句极简提示。每个候选都保留 [表情: ...] 原样格式，
 * 但明确要求模型把它填进 wx_say 的 meme 参数（或 wx_say 的 text），
 * 只写在最终回复正文里宿不会补发 —— 这是「说了配图但没真发」的主要漏点。
 *
 * @param {unknown} candidates
 * @returns {string}
 */
export function buildMemeNudgeHint(candidates) {
  if (!Array.isArray(candidates)) return ''
  const 项们 = []
  const 见过 = new Set()
  for (const x of candidates) {
    const 是元 = 是对象(x) && typeof x.caption === 'string'
    const 描述 = 轻推展示(是元 ? x.caption : x)
    const 键 = 清表情文(描述)
    if (!描述 || !键 || 见过.has(键)) continue
    见过.add(键)
    项们.push({
      描述,
      stolen: Boolean(是元 && x.stolen),
      fromCurrentChat: Boolean(是元 && x.fromCurrentChat),
    })
    if (项们.length >= 轻推候选最大数) break
  }
  if (!项们.length) return ''
  const 有本群偷图 = 项们.some((x) => x.fromCurrentChat)
  const 标记 = 项们
    .map((x) => {
      const 注 = x.fromCurrentChat ? '（刚从本群偷的）' : (x.stolen ? '（收藏偷图）' : '')
      return `[表情: ${x.描述}]${注}`
    })
    .join(' / ')
  const 反杀语 = 有本群偷图 ? '用刚偷的图反杀群友更带感；' : ''
  return `（表情参考：优先挑近期没发过的新表情换着发；只甩图/斗图直接调 wx_meme（不配字不报幕），想找别的图可调 wx_meme(action="search", query="关键词")；边聊边配图再填 wx_say 的 meme 参数，写在正文里无效；${反杀语}${标记}；不合气氛就别硬加）`
}


// ---------- 兜底：从最终正文里捞「说要配图」的意图 ----------

const 兜底引号描述 = /[「『“"'][^」』”"'\n]{1,40}[」』”"']/

const 兜底裸描述 = /[^\s，。！？；、,.!?;:：\n]{1,40}/

const 兜底配图句式 = [
  // 配图用「xxx」 / 配图：xxx / 配图是 xxx
  new RegExp(`配图\\s*(?:用|是|为|[:：])\\s*(${兜底引号描述.source}|${兜底裸描述.source})`, 'g'),
  // 配图一张xxx
  new RegExp(`配图\\s*(?:一|1)?\\s*张\\s*(${兜底引号描述.source}|${兜底裸描述.source})`, 'g'),
  // 另配一张xxx / 配上一张xxx / 再配一张xxx / 还配了一张xxx
  new RegExp(`(?:另外?|再|还|又|顺便|补)?配(?:上|了)?\\s*(?:一|1)?\\s*张\\s*(${兜底引号描述.source}|${兜底裸描述.source})`, 'g'),
  // 配上xxx
  new RegExp(`配上\\s*(${兜底引号描述.source}|${兜底裸描述.source})`, 'g'),
]


// 否定语境：只认明确的「不配 / 没发 / 不用发」这类说法；宁可漏救，不许乱配。
const 兜底否定 = /不配图|不配(?:一张|张)?|没配|没有配|没发|没有发|不发(?:图|表情包?)?|不用发|不用配|不需要配|无需配|别配|不要配|不另配|不再配|不加图|别加图|不用加图|不发图|没图|没有图|不放图/


const 兜底句界 = '。！？!?；;\n'


function 取兜底句(s, start, end) {
  let 左 = 0
  for (const ch of 兜底句界) {
    const i = s.lastIndexOf(ch, Math.max(0, start - 1))
    if (i >= 左) 左 = i + 1
  }
  let 右 = s.length
  for (const ch of 兜底句界) {
    const i = s.indexOf(ch, end)
    if (i >= 0 && i < 右) 右 = i
  }
  return s.slice(左, 右)
}


function 清兜底描述(raw) {
  let s = String(raw == null ? '' : raw).trim()
  s = s.replace(/^[「『“"'（(\[]+/, '').replace(/[」』”"'）)\]]+$/, '').trim()
  s = s.replace(/^(?:一|1)\s*张\s*/, '').trim()
  s = s.replace(/(?:表情包|表情|图片)$/u, '').trim()
  s = s.replace(/[，,。.!！?？;；:：、\s]+$/u, '').trim()
  return s
}


/**
 * 从模型最终正文里提取「它以为自己配了图」的兜底意图（纯函数，可单测）。
 *
 * 顺序：
 *   1. 优先 `[表情: 描述]` / `【表情：描述】`，原样交给宿主表情库解析；
 *      `[表情包#xxxxxxxx]` 不在这里处理，由宿主原有 摘贴纸引用 负责。
 *   2. 没有方括号标记时，只认明确的配图承诺句式：`配图用「xxx」`、`配图：xxx`、
 *      `另配一张xxx`、`配上一张xxx`、`再配一张xxx`、`还配了一张xxx` 等。
 *   3. 命中句 / 触发词前文出现「不配图 / 没发 / 没配 / 不用发」等否定语境就跳过。
 *
 * 这里只负责「提取描述」，不负责命中图库：宿主拿 descriptions 走
 * fuzzyMatchMemeCaption，没命中真图就不发（宁缺毋滥）。
 *
 * @param {unknown} text 模型最终正文
 * @param {{ max?: number }} [options] max = 最多返回几条（默认 3，夹在 1..10）
 * @returns {{ descriptions: string[], promised: boolean, source: 'tag'|'promise'|'none' }}
 */
export function extractFallbackMemeFromReply(text, options = {}) {
  const 原文 = String(text == null ? '' : text)
  const o = 是对象(options) ? options : {}
  const max数 = Number(o.max)
  const max = Number.isFinite(max数) ? Math.max(1, Math.min(10, Math.floor(max数))) : 3
  const 收 = []
  const 收描述 = (raw, 允许短 = false) => {
    const d = 清兜底描述(raw)
    if (!d) return
    // 自然语言承诺只认 >= 2 字描述，单字太容易碰瓷图库。
    if (!允许短 && Array.from(d).length < 2) return
    if (收.length >= max || 收.includes(d)) return
    收.push(d)
  }

  // 1) 显式表情标记优先；有标记就不再从自然语言里猜。
  const 标签描述 = []
  for (const m of 原文.matchAll(表情标记)) 标签描述.push(m[1])
  if (标签描述.length) {
    for (const d of 标签描述) 收描述(d, true)
    return { descriptions: 收, promised: true, source: 'tag' }
  }

  // 2) 自然语言配图承诺；否定语境宁可不救。
  let 提过 = false
  for (const 式 of 兜底配图句式) {
    for (const m of 原文.matchAll(式)) {
      const 句 = 取兜底句(原文, m.index, m.index + m[0].length)
      const 前文 = 原文.slice(Math.max(0, m.index - 10), m.index)
      if (兜底否定.test(句) || 兜底否定.test(前文)) continue
      const d = 清兜底描述(m[1])
      if (!d || Array.from(d).length < 2) {
        // 提到了「要配图」但描述不可用：让宿主记一条「未命中」便于观测。
        提过 = true
        continue
      }
      提过 = true
      收描述(d)
    }
  }
  if (!收.length) return { descriptions: [], promised: 提过, source: 'none' }
  return { descriptions: 收, promised: true, source: 'promise' }
}


const 轻推整数 = (v, 默认 = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 默认
}


const 规整轻推态 = (state) => {
  const s = 是对象(state) ? state : {}
  return {
    turnsWithoutMeme: 轻推整数(s.turnsWithoutMeme, 0),
    turnsSinceNudge: 轻推整数(s.turnsSinceNudge, 0),
    nudged: s.nudged === true,
  }
}


/**
 * 判断当前会话该不该附表情候选（纯函数，不修改入参）。
 *
 * 状态由宿主按会话保存：
 *   - turnsWithoutMeme：连续「真实回复但没带图」的轮数；
 *   - turnsSinceNudge：距上次轻推又过了几轮；
 *   - nudged：是否已经轻推过（首次到阈值时不受间隔限制）。
 *
 * 首次满足 every 就推；没被采纳时，至少再隔 max(2, floor(every / 2)) 轮才再推，
 * 避免连着每轮轰炸。发出表情图后由 recordMemeReply 把两项计数清零。
 *
 * @param {{ turnsWithoutMeme?: number, turnsSinceNudge?: number, nudged?: boolean }|null} state
 * @param {{ every?: number }} [opts]
 * @returns {{ nudge: boolean, reason: string, state: object, every: number, gap: number }}
 */
export function shouldNudgeMeme(state, opts = {}) {
  const s = 规整轻推态(state)
  const o = 是对象(opts) ? opts : {}
  const every原 = o.every == null ? 4 : Number(o.every)
  const every = Number.isFinite(every原)
    ? Math.max(0, Math.min(30, Math.floor(every原)))
    : 4
  const gap = Math.max(2, Math.floor(every / 2))

  if (every <= 0) {
    return { nudge: false, reason: 'disabled', state: s, every: 0, gap }
  }
  if (s.turnsWithoutMeme < every) {
    return { nudge: false, reason: 'not_enough', state: s, every, gap }
  }
  if (s.nudged && s.turnsSinceNudge < gap) {
    return { nudge: false, reason: 'cooldown', state: s, every, gap }
  }
  return {
    nudge: true,
    reason: 'due',
    state: { ...s, nudged: true, turnsSinceNudge: 0 },
    every,
    gap,
  }
}


/**
 * 记一次真实出站结果，推进轻推状态（纯函数，不修改入参）。
 *
 * - hasImage / images 非空：发出表情图，两项计数全部归 0；
 * - realReply === false 或 silent === true：不是真实文字回复，状态不动；
 * - 其余纯文字回复：turnsWithoutMeme +1；轻推过后 turnsSinceNudge 也 +1。
 *
 * @param {{ turnsWithoutMeme?: number, turnsSinceNudge?: number, nudged?: boolean }|null} state
 * @param {{ hasImage?: boolean, images?: unknown[], realReply?: boolean, silent?: boolean }} [opts]
 * @returns {{ turnsWithoutMeme: number, turnsSinceNudge: number, nudged: boolean }}
 */
export function recordMemeReply(state, opts = {}) {
  const s = 规整轻推态(state)
  const o = 是对象(opts) ? opts : {}
  const 有图 = o.hasImage === true || (Array.isArray(o.images) && o.images.length > 0)
  if (有图) return { turnsWithoutMeme: 0, turnsSinceNudge: 0, nudged: false }
  if (o.realReply === false || o.silent === true) return s
  return {
    turnsWithoutMeme: s.turnsWithoutMeme + 1,
    turnsSinceNudge: s.nudged ? s.turnsSinceNudge + 1 : 0,
    nudged: s.nudged,
  }
}


const 取路径 = (命中) => {
  if (typeof 命中 === 'string') return 命中.trim()
  if (!命中 || typeof 命中 !== 'object') return ''
  for (const k of ['url', 'path', 'filePath', 'localPath', '绝对路径']) {
    if (typeof 命中[k] === 'string' && 命中[k].trim()) return 命中[k].trim()
  }
  return ''
}


/**
 * 把正文里的 [表情: 描述] 交给宿主表情库解析成真图。
 *
 * resolver 可以是 (描述) => 绝对路径 / URL，也可以返回 { url } / { path }。
 * 命中：图片进 images，标记从正文摘掉；一条回复最多 1 张（与旧行为一致）。
 *
 * 默认（opts.stripUnmatched 不为 true）保持旧行为：没命中 / resolver 抛错时标记原样留着，
 * 宁可露出一行字也别静默吞内容。传 { stripUnmatched: true } 时，未命中的标记会被彻底
 * 从正文剥掉，描述词记进返回对象的 unmatched（宿主据此记日志），绝不把标记原文发进微信。
 *
 * @param {unknown} text
 * @param {(描述: string) => unknown} resolveMemePath
 * @param {{ stripUnmatched?: boolean }} [opts]
 * @returns {{ text: string, images: string[], unmatched?: string[] }}
 */
export function extractMemeTags(text, resolveMemePath, opts = {}) {
  const 原文 = String(text == null ? '' : text)
  const 剥未命中 = Boolean(opts && opts.stripUnmatched === true)
  const 图 = []
  const 未命中 = []
  let 剥过 = false
  const 记未命中 = (描述) => {
    const d = String(描述 == null ? '' : 描述).trim()
    if (d && !未命中.includes(d)) 未命中.push(d)
  }

  if (typeof resolveMemePath !== 'function') {
    if (!剥未命中) return 结果对象(原文.trim(), 图)
    const 剩 = 原文.replace(表情标记, (标记, 描述) => {
      记未命中(描述)
      剥过 = true
      return ''
    })
    return 结果对象(剥过 ? 规整剥离空白(剩) : 剩.trim(), 图, 未命中)
  }

  const 文 = 原文.replace(表情标记, (标记, 描述) => {
    let 命中 = null
    try {
      命中 = resolveMemePath(String(描述).trim())
    } catch (error) {
      if (剥未命中) {
        记未命中(描述)
        剥过 = true
        return ''
      }
      return 标记
    }
    const 路径 = 取路径(命中)
    if (!路径) {
      if (剥未命中) {
        记未命中(描述)
        剥过 = true
        return ''
      }
      return 标记
    }
    if (!图.length) 图.push(路径)
    剥过 = true
    return ''
  })

  return 结果对象(剥过 ? 规整剥离空白(文) : 文.trim(), 图, 剥未命中 ? 未命中 : null)
}


/** 剥掉表情标记后，收掉标记留下的多余水平空格 / 连续空行；单换行原样保留。 */
function 规整剥离空白(s) {
  return String(s == null ? '' : s)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}


function 结果对象(text, images, unmatched = null) {
  const 结果 = { text, images }
  const 未命 = Array.isArray(unmatched) ? unmatched : []
  // 兼容宿主里原来的中文键名，不参与 deepEqual / JSON 序列化。
  Object.defineProperties(结果, {
    文本: { value: text, enumerable: false },
    图: { value: images, enumerable: false },
  })
  if (Array.isArray(unmatched)) {
    // stripUnmatched 模式：显式暴露被剥离的描述词，方便宿主逐条记日志。
    结果.unmatched = 未命
  } else {
    // 默认模式保持旧 deepEqual 形状，但调用方仍可读取（空数组）。
    Object.defineProperty(结果, 'unmatched', { value: 未命, enumerable: false })
  }
  return 结果
}


/** 把 wx_say 的 meme 参数归一成纯表情描述；支持 "开心" / "[表情: 开心]" / "【表情：开心】"。 */
export function normalizeWxMeme(value) {
  let raw = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  if (!raw) return ''
  const 命中 = raw.match(/[\[【［]\s*表情\s*[:：]\s*([^\]】］\n]*?)\s*[\]】］]/)
  if (命中) raw = String(命中[1] || '')
  else {
    raw = raw
      .replace(/^[\[【［]\s*表情\s*[:：]\s*/, '')
      .replace(/\s*[\]】］]$/, '')
      .replace(/^表情\s*[:：]\s*/, '')
  }
  // 处理 "[表情: [表情: 开心]]" 这类嵌套外壳；描述本身不该带标记。
  for (let i = 0; i < 3; i += 1) {
    const 下一 = raw
      .replace(/^[\[【［\s]+/, '')
      .replace(/[\]】］\s]+$/, '')
      .replace(/^表情\s*[:：]\s*/, '')
      .trim()
    if (下一 === raw) break
    raw = 下一
  }
  return raw.trim()
}


/**
 * 合成 wx_say 的最终正文：text 为空时只返回 [表情: 描述]；text 已有表情标记时不重复追加。
 * 空 text + 空 meme 返回空串，交给 host.js 统一拦截。
 */
export function composeWxSayText(text, meme) {
  const 正文 = String(text == null ? '' : text).trim()
  const 描述 = normalizeWxMeme(meme)
  if (!描述) return 正文
  const 标记 = `[表情: ${描述}]`
  if (!正文) return 标记
  if (/[\[【［]\s*表情\s*[:：]/.test(正文)) return 正文
  return `${正文} ${标记}`
}
