// 表情包防重发加固（MEME_DEDUP_FIX_PLAN）新增单测与回归：
//   视觉同图避重 / 15 分钟硬冷却 + 2 小时软冷却 / 宿主存储元数据反查 / 各出站出口接线与回执分叉。
//   node --test tests/test_meme_dedup_hardening.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-meme-dedup-'))
process.env.DSH_HOME = tmp
for (const k of [
  'DSH_WECHAT_BRIDGE_HOST_LOG_FILE', 'DSH_WECHAT_BRIDGE_LOG_FILE',
  'DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE', 'DSH_WECHAT_BRIDGE_PY_EVENTS_FILE',
]) delete process.env[k]

const logic = await import(pathToFileURL(path.join(ROOT, 'lib', 'logic', 'meme.js')).href)
const constants = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'constants.js')).href)
const { createHostRuntime } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'runtime.js')).href)
const { createMemeStore } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'meme_store.js')).href)
const { registerWxSay } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'tools', 'wx_say.js')).href)
const { registerWxMemeSticker } = await import(pathToFileURL(path.join(ROOT, 'lib', 'host', 'tools', 'wx_meme_sticker.js')).href)
const { matchMemeWithCoolingPolicy, fuzzyMatchMemeCaption, searchMemeCatalog } = logic

after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
})

const 读源码 = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// 视觉指纹对：DH_A/DH_B 与 AH_A/AH_B 各只差 1 bit（汉明距离 1，<= 2 判同图）。
const DH_A = '0123456789abcdef'
const DH_B = '0123456789abcdee'
const AH_A = 'fedcba9876543210'
const AH_B = 'fedcba9876543211'

// ---------- Batch 1：纯逻辑层 ----------

test('MD-04：vhash / avoidVisuals 视觉避重键让 fuzzyMatchMemeCaption / searchMemeCatalog 判同图冷却并优先另一张', () => {
  const A = {
    caption: '猫猫探头', tag: 'happy', path: 'pack-v/memes/happy/a.png',
    url: 'http://127.0.0.1:8565/dsh-memes/pack-v/memes/happy/a.png',
    hash: 'a'.repeat(40), dhash: DH_A, ahash: AH_A,
  }
  // B 与 A：不同 path / 不同 hash，但 dHash / aHash 汉明距离各只有 1 bit → 视觉同图
  const B = {
    caption: '猫猫探头', tag: 'happy', path: 'pack-v/memes/happy/b.png',
    url: 'http://127.0.0.1:8565/dsh-memes/pack-v/memes/happy/b.png',
    hash: 'b'.repeat(40), dhash: DH_B, ahash: AH_B,
  }
  // C：视觉完全不同，是应被优先返回的另一张图
  const C = {
    caption: '猫猫探头', tag: 'happy', path: 'pack-v/memes/happy/c.png',
    url: 'http://127.0.0.1:8565/dsh-memes/pack-v/memes/happy/c.png',
    hash: 'c'.repeat(40), dhash: 'ffffffffffffffff', ahash: 'ffffffffffffffff',
  }
  assert.notEqual(A.path, B.path)
  assert.notEqual(A.hash, B.hash)
  const vk = `vhash:${DH_A}:${AH_A}`
  // 不带避重时取第一条
  assert.equal(fuzzyMatchMemeCaption('猫猫探头', [A, B, C]), A)
  // 只传 vhash（不传 A 的 path/url/hash）：A 与视觉同图的 B 都算冷却，优先返回 C
  assert.equal(fuzzyMatchMemeCaption('猫猫探头', [A, B, C], { avoidKeys: [vk] }), C)
  assert.equal(fuzzyMatchMemeCaption('猫猫探头', [A, B, C], { avoidVisuals: [{ dhash: DH_A, ahash: AH_A }] }), C)
  const 搜 = searchMemeCatalog('猫猫探头', [A, B, C], { avoidKeys: [vk], rng: () => 0 })
  const 甲 = 搜.find((x) => x.path === A.path)
  const 乙 = 搜.find((x) => x.path === B.path)
  const 丙 = 搜.find((x) => x.path === C.path)
  assert.ok(甲 && 乙 && 丙)
  assert.equal(甲.cooling, true)
  assert.equal(乙.cooling, true, '不同 path / hash 但视觉同图应一起判定冷却')
  assert.equal(丙.cooling, false)
  assert.equal(搜[0].path, C.path)
})

test('MD-02：命中 15 分钟硬冷却时自动换成同 tag 未冷却图并标 substituted', () => {
  const A = { caption: '开心转圈', tag: 'happy', keywords: '开心', path: 'pack-p/memes/happy/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40) }
  const B = { caption: '哈哈大笑', tag: 'happy', keywords: '大笑', path: 'pack-p/memes/happy/b.png', url: 'http://x/b.png', hash: 'b'.repeat(40) }
  const r = matchMemeWithCoolingPolicy('开心转圈', [A, B], { hardAvoidKeys: [`hash:${A.hash}`] })
  assert.equal(r.substituted, true)
  assert.equal(r.entry, B)
  assert.equal(r.originalCaption, '开心转圈')
  assert.equal(r.blockedByHardCooldown, false)
  assert.equal(r.blockedCaption, '')
})

test('MD-02：否定极性守卫——「不开心」硬冷却时绝不跨否定前缀换成「开心」', () => {
  const A = { caption: '不开心', tag: 'sad', keywords: '难过', path: 'pack-n/memes/sad/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40) }
  const B = { caption: '开心', tag: 'sad', keywords: '高兴', path: 'pack-n/memes/sad/b.png', url: 'http://x/b.png', hash: 'b'.repeat(40) }
  const r = matchMemeWithCoolingPolicy('不开心', [A, B], { hardAvoidKeys: [`hash:${A.hash}`] })
  assert.equal(r.entry, null)
  assert.equal(r.substituted, false)
  assert.equal(r.blockedByHardCooldown, true)
  assert.equal(r.blockedCaption, '不开心')
})

test('MD-02：硬冷却拦截 vs 软冷却回退（某情绪只有 1 张图 A）', () => {
  const A = { caption: '委屈巴巴', tag: 'sad', keywords: '委屈', path: 'pack-s/memes/sad/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40) }
  const 软 = matchMemeWithCoolingPolicy('委屈巴巴', [A], { avoidKeys: [`hash:${A.hash}`] })
  assert.equal(软.entry, A)
  assert.equal(软.blockedByHardCooldown, false)
  assert.equal(软.substituted, false)
  const 硬 = matchMemeWithCoolingPolicy('委屈巴巴', [A], { hardAvoidKeys: [`hash:${A.hash}`] })
  assert.equal(硬.entry, null)
  assert.equal(硬.blockedByHardCooldown, true)
  assert.equal(硬.blockedCaption, '委屈巴巴')
})

test('MD-02：泛标签不乱换——daily 且无关键词重合时硬冷却直接拦截', () => {
  const A = { caption: '今天摸鱼', tag: 'daily', keywords: '摸鱼', path: 'pack-d/memes/daily/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40) }
  const B = { caption: '晚安睡觉', tag: 'daily', keywords: '睡觉', path: 'pack-d/memes/daily/b.png', url: 'http://x/b.png', hash: 'b'.repeat(40) }
  const r = matchMemeWithCoolingPolicy('今天摸鱼', [A, B], { hardAvoidKeys: [`hash:${A.hash}`] })
  assert.equal(r.entry, null)
  assert.equal(r.substituted, false)
  assert.equal(r.blockedByHardCooldown, true)
})

test('MD-02：显式路径豁免——packId/memes/... 精确路径直发默认不受硬冷却拦截', () => {
  const A = { caption: '开心', tag: 'happy', keywords: '开心', path: 'pack-x/memes/happy/a.png', url: 'http://x/a.png', packId: 'pack-x', hash: 'a'.repeat(40) }
  const B = { caption: '大笑', tag: 'happy', keywords: '大笑', path: 'pack-x/memes/happy/b.png', url: 'http://x/b.png', packId: 'pack-x', hash: 'b'.repeat(40) }
  const r = matchMemeWithCoolingPolicy('pack-x/memes/happy/a.png', [A, B], { hardAvoidKeys: [`hash:${A.hash}`] })
  assert.equal(r.entry, A)
  assert.equal(r.substituted, false)
  assert.equal(r.blockedByHardCooldown, false)
})

// ---------- Batch 2：宿主存储与各出口 ----------

function 造图文件(packId, rel) {
  const fp = path.join(constants.自管表情库目录, packId, rel)
  fs.mkdirSync(path.dirname(fp), { recursive: true })
  if (!fs.existsSync(fp)) fs.writeFileSync(fp, 'fake-image-' + rel)
  return fp
}

const 图A = 造图文件('dedup-persona-pack', 'memes/happy/a.png')
const 图B = 造图文件('dedup-persona-pack', 'memes/happy/b.png')

function 造专属条目() {
  const A = {
    caption: '专属开心', tag: 'happy', keywords: '专属 开心',
    path: 'dedup-persona-pack/memes/happy/a.png', packId: 'dedup-persona-pack',
    url: 'http://127.0.0.1:8565/dsh-memes/persona/a.png', localPath: 图A,
    hash: 'a'.repeat(40), dhash: DH_A, ahash: AH_A,
  }
  const B = {
    caption: '专属大笑', tag: 'happy', keywords: '专属 大笑',
    path: 'dedup-persona-pack/memes/happy/b.png', packId: 'dedup-persona-pack',
    url: 'http://127.0.0.1:8565/dsh-memes/persona/b.png', localPath: 图B,
    hash: 'b'.repeat(40), dhash: 'ffffffffffffffff', ahash: 'ffffffffffffffff',
  }
  return [A, B]
}

let 共享宿主 = null
function 取宿主() {
  if (共享宿主) return 共享宿主
  const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  rt.读人物卡 = () => null
  rt.清人物卡 = () => {}
  rt.取聊天记忆桶 = () => ''
  rt.安全写JSON = () => true
  createMemeStore(rt)
  共享宿主 = rt
  return rt
}

test('MD-01：记最近已发表情 用本地绝对路径反查人设专属包，持久化补齐 url/path/localPath/caption/hash/dhash/ahash', () => {
  const rt = 取宿主()
  rt.最近表情表.clear()
  rt.聊天码.clear()
  const [A, B] = 造专属条目()
  const 默认图 = {
    caption: '默认图', tag: 'happy', keywords: '默认',
    path: 'dedup-default-pack/memes/happy/d.png', packId: 'dedup-default-pack',
    url: 'http://127.0.0.1:8565/dsh-memes/default/d.png', localPath: '',
    hash: 'd'.repeat(40), dhash: DH_A, ahash: AH_A,
  }
  rt.原始全量表情表 = [默认图, A, B]
  // 默认 表情表 里没有人设专属包 —— 旧实现只查 表情表 会丢全部元数据。
  rt.表情表 = [默认图]
  rt.记最近已发表情('专属测试群', [图A], 'persona-chat-1')
  const raw = JSON.parse(fs.readFileSync(constants.近期表情冷却文件, 'utf8'))
  assert.equal(raw.version, 1)
  const list = raw.chats['persona-chat-1']
  assert.ok(Array.isArray(list) && list.length === 1, JSON.stringify(raw))
  const rec = list[0]
  for (const k of ['url', 'path', 'localPath', 'caption', 'hash', 'dhash', 'ahash']) {
    assert.ok(typeof rec[k] === 'string' && rec[k].length > 0, `持久化记录缺字段: ${k}`)
  }
  assert.equal(rec.url, A.url)
  assert.equal(rec.path, A.path)
  assert.equal(rec.localPath, 图A)
  assert.equal(rec.caption, A.caption)
  assert.equal(rec.hash, A.hash)
  assert.equal(rec.dhash, A.dhash)
  assert.equal(rec.ahash, A.ahash)
  const 避重 = rt.取最近表情避重('专属测试群', 'persona-chat-1')
  assert.ok(避重.includes(`hash:${A.hash}`))
  assert.ok(避重.includes(`caption:${A.caption}`))
  assert.ok(避重.includes(`vhash:${A.dhash}:${A.ahash}`))
  assert.ok(避重.includes(A.path) && 避重.includes(A.url) && 避重.includes(图A))
})

test('MD-03：按聊天名写入的冷启动记录在拿到 chatId 后平滑迁移；同名不同 chatId 不串读', () => {
  const rt = 取宿主()
  rt.最近表情表.clear()
  rt.聊天码.clear()
  const [A, B] = 造专属条目()
  rt.原始全量表情表 = [A, B]
  rt.表情表 = [A, B]
  const now = Date.now()

  // 1) 没有 chatId、聊天码里也没映射时，按聊天名写入
  rt.记最近已发表情('迁移测试群', [图A], '', now)
  assert.ok(rt.最近表情表.has('迁移测试群'))
  assert.equal(rt.取最近表情避重('迁移测试群', '', now).length > 0, true)

  // 2) 聊天码拿到 chatId 后，带 chatId 读取应能读到并迁移到 chatId 键
  rt.聊天码.set('迁移测试群', 'room-1@chatroom')
  const 键们 = rt.取最近表情避重('迁移测试群', 'room-1@chatroom', now)
  assert.ok(键们.includes(`hash:${A.hash}`), JSON.stringify(键们))
  assert.ok(键们.includes(`caption:${A.caption}`))
  assert.ok(键们.includes(A.path) && 键们.includes(A.url))
  assert.equal(rt.最近表情表.has('迁移测试群'), false, '名字键应已迁走')
  assert.ok(rt.最近表情表.has('room-1@chatroom'))

  // 3) 另一个同名但不同 chatId 的群读不到这批记录
  assert.deepEqual(rt.取最近表情避重('迁移测试群', 'room-2@chatroom', now), [])

  // 4) 冲突保护：聊天码里同名的映射是 room-x，却被显式要求按 room-y 读 → 不迁移、不串
  rt.记最近已发表情('同名群', [图B], '', now)
  assert.ok(rt.最近表情表.has('同名群'))
  rt.聊天码.set('同名群', 'room-x@chatroom')
  assert.deepEqual(rt.取最近表情避重('同名群', 'room-y@chatroom', now), [])
  assert.ok(rt.最近表情表.has('同名群'), '有同名冲突时不得把名字键迁给不匹配的 chatId')
  const 迁后 = rt.取最近表情避重('同名群', 'room-x@chatroom', now)
  assert.ok(迁后.includes(`hash:${B.hash}`), JSON.stringify(迁后))
  assert.equal(rt.最近表情表.has('同名群'), false)
  assert.ok(rt.最近表情表.has('room-x@chatroom'))

  // 5) 时间窗口可确定性断言：14m59s 仍在硬冷却；15m01s 出硬冷却但仍软冷却；2h01m 全清
  const t0 = now
  rt.最近表情表.clear()
  rt.聊天码.clear()
  rt.记最近已发表情('窗口群', [图A], 'chat-window', t0)
  assert.ok(rt.取最近表情硬避重('窗口群', 'chat-window', t0 + 14 * 60 * 1000 + 59 * 1000).length > 0)
  assert.equal(rt.取最近表情硬避重('窗口群', 'chat-window', t0 + 15 * 60 * 1000 + 1000).length, 0)
  assert.ok(rt.取最近表情避重('窗口群', 'chat-window', t0 + 15 * 60 * 1000 + 1000).length > 0)
  assert.equal(rt.取最近表情避重('窗口群', 'chat-window', t0 + 2 * 60 * 60 * 1000 + 1000).length, 0)
  assert.equal(rt.最近表情硬冷却毫秒, 15 * 60 * 1000)
  assert.equal(rt.最近表情冷却毫秒, 2 * 60 * 60 * 1000)
})

test('MD-01/02/05：摘表情标记 端到端——硬冷却拦截剥标记、同情绪替换写 已替换、文字保留', () => {
  const rt = 取宿主()
  rt.最近表情表.clear()
  rt.聊天码.clear()
  const [A, B] = 造专属条目()
  rt.原始全量表情表 = [A, B]
  rt.表情表 = [A, B]
  const now = Date.now()
  rt.记最近已发表情('摘标记测试群', [图A], 'chat-mark', now)
  const 避重 = rt.取最近表情避重('摘标记测试群', 'chat-mark', now)
  const 硬避重 = rt.取最近表情硬避重('摘标记测试群', 'chat-mark', now)
  assert.ok(硬避重.length > 0)

  // 1) 精确点名 A.caption 且 A 在硬冷却：自动换同 tag 的另一张 B，记录 已替换
  const 替 = rt.摘表情标记('[表情: 专属开心]', { avoidKeys: 避重, hardAvoidKeys: 硬避重, catalog: [A, B], rng: () => 0 })
  assert.equal(替.文本, '')
  assert.equal(替.图.length, 1)
  assert.equal(path.resolve(替.图[0]), path.resolve(图B))
  assert.deepEqual(替.已替换, [{ from: '专属开心', to: '专属大笑' }])
  assert.deepEqual(替.冷却拦截, [])
  assert.deepEqual(替.命中, ['专属大笑'])

  // 2) 只有 A 一张：硬冷却拦截，标记从正文剥掉，绝不漏 [表情: ...] 原文
  const 拦 = rt.摘表情标记('那就这样 [表情: 专属开心]', { hardAvoidKeys: 硬避重, catalog: [A], rng: () => 0 })
  assert.equal(拦.文本, '那就这样')
  assert.deepEqual(拦.图, [])
  assert.deepEqual(拦.冷却拦截, ['专属开心'])
  assert.deepEqual(拦.命中, [])

  // 3) 只传 avoidKeys（软冷却）不改写也不拦截：唯一图仍可回退发出
  const 软 = rt.摘表情标记('[表情: 专属开心]', { avoidKeys: 避重, catalog: [A], rng: () => 0 })
  assert.equal(软.图.length, 1)
  assert.equal(path.resolve(软.图[0]), path.resolve(图A))
  assert.deepEqual(软.冷却拦截, [])
  assert.deepEqual(软.已替换, [])

  // 4) 宿主 找表情 也走同一策略：硬冷却唯一图 → null；显式路径豁免 → 原图
  assert.equal(rt.找表情('专属开心', { hardAvoidKeys: 硬避重, catalog: [A] }), null)
  const 直发 = rt.找表情('dedup-persona-pack/memes/happy/a.png', { hardAvoidKeys: 硬避重, catalog: [A, B] })
  assert.equal(直发 && 直发.caption, '专属开心')
})

test('接线校验：各出站出口传 hardAvoidKeys；手动 /send 只接通 avoidKeys + 记最近已发表情', () => {
  const memeStoreSrc = 读源码('lib/host/meme_store.js')
  assert.match(memeStoreSrc, /const 最近表情硬冷却毫秒 = 15 \* 60 \* 1000/)
  assert.match(memeStoreSrc, /rt\.最近表情硬冷却毫秒 = 最近表情硬冷却毫秒/)
  assert.match(memeStoreSrc, /rt\.取最近表情硬避重 = 取最近表情硬避重/)
  assert.match(memeStoreSrc, /matchMemeWithCoolingPolicy\(描述, 取找表情表\(找选项基础\)/)

  const wxMemeSrc = 读源码('lib/host/tools/wx_meme_sticker.js')
  assert.match(wxMemeSrc, /let 取最近表情硬避重 = /)
  assert.ok(
    (wxMemeSrc.match(/hardAvoidKeys: 取最近表情硬避重\(聊天, 聊天码\.get\(聊天\)\)/g) || []).length >= 2,
    'wx_meme 发图与 wx_sticker 配文都应传 hardAvoidKeys',
  )
  assert.match(wxMemeSrc, /冷却拦截/)
  assert.match(wxMemeSrc, /15 分钟冷却中/)

  const wxSaySrc = 读源码('lib/host/tools/wx_say.js')
  assert.match(wxSaySrc, /let 取最近表情硬避重 = /)
  assert.match(wxSaySrc, /hardAvoidKeys: 取最近表情硬避重\(聊天, 聊天码\.get\(聊天\)\)/)
  assert.match(wxSaySrc, /刚发过已跳过，本次只发文字/)

  const inboundSrc = 读源码('lib/host/inbound_outbound.js')
  assert.match(inboundSrc, /let 取最近表情硬避重 = /)
  assert.ok((inboundSrc.match(/hardAvoidKeys:/g) || []).length >= 4, '入站出口 / 兜底补发的 摘表情标记 与 找表情 都应传 hardAvoidKeys')
  assert.match(inboundSrc, /解析表情本地路径\(命\.packId, 命\.path\) \|\| 命\.url/)
  assert.match(inboundSrc, /局部避重\.push\(`hash:\$\{命\.hash\}`\)/)

  const agySrc = 读源码('lib/host/agy_integration.js')
  assert.match(agySrc, /let 取最近表情硬避重 = /)
  assert.match(agySrc, /hardAvoidKeys: 取最近表情硬避重\(回给, 聊天码\.get\(回给\)\)/)

  const httpSrc = 读源码('lib/host/http_routes.js')
  const sendStart = httpSrc.indexOf('路线(`${路由前缀}/send`')
  const sendEnd = httpSrc.indexOf('路线(`${路由前缀}/test-inbound`', sendStart)
  assert.ok(sendStart > 0 && sendEnd > sendStart, '找不到 /send 路由块')
  const sendBlock = httpSrc.slice(sendStart, sendEnd)
  assert.match(sendBlock, /avoidKeys: 取最近表情避重\(聊天, 聊天码\.get\(聊天\)\)/)
  assert.match(sendBlock, /if \(终图\.length\) 记最近已发表情\(聊天, 终图, 聊天码\.get\(聊天\)\)/)
  assert.doesNotMatch(sendBlock, /hardAvoidKeys/, '手动 /send 保留完全控制权：不应传 hardAvoidKeys')
})

// ---------- 工具回执分叉：wx_meme / wx_say ----------

function 造工具环境({ 摘结果, 人设表情 = [], 摘表情标记Fn }) {
  const specs = new Map()
  const 压入 = []
  const 调用 = { 摘选项: [], 硬避重参数: [], 避重参数: [], 记最近: [], 记账: [] }
  const rt = {
    活跃Trace表: new Map(),
    轮来源: new Map(),
    回给表: new Map(),
    回批表: new Map(),
    外人轮: new Set(),
    本轮出站组: new Map(),
    本轮只图: new Set(),
    本轮已发图: new Set(),
    本轮续聊: new Set(),
    工具已发: new Set(),
    测试轮: new Set(),
    当前说话人: new Map(),
    聊天码: new Map(),
    读配置: () => ({
      总开关: true,
      试运行: false,
      单轮最多发条数: 0,
      屏蔽规则: [],
      屏蔽系统号: false,
      静态梗图可偷: true,
      表情标记: true,
      主人: [],
      主人显示名: '',
      绑定: [],
      默认会话: '',
    }),
    解析当前或唯一绑定聊: () => '测试私聊',
    取会话表情表: () => 人设表情,
    取最近表情避重: (聊天, id) => { 调用.避重参数 = [聊天, id]; return [] },
    取最近表情硬避重: (聊天, id) => { 调用.硬避重参数.push([聊天, id]); return [`hash:${'a'.repeat(40)}`] },
    摘贴纸引用: (text) => ({ 文本: String(text == null ? '' : text), 图: [], 丢弃: [] }),
    摘表情标记: (text, 选项) => {
      调用.摘选项.push({ text, 选项: 选项 || {} })
      if (typeof 摘表情标记Fn === 'function') return 摘表情标记Fn(text, 选项)
      return { ...摘结果 }
    },
    记账: (m) => { 调用.记账.push(String(m)) },
    记最近已发表情: (...a) => { 调用.记最近.push(a) },
    记表情回复结果: () => {},
    记录反杀命中: () => {},
    压队列: (item) => { 压入.push(item); return [item] },
    猜群聊: () => false,
    新id: (() => { let n = 0; return () => `dedup-tool-${++n}` })(),
    拆出站段: (t) => [String(t == null ? '' : t)],
    剥离并消费出站暗记: (text) => ({
      text: String(text == null ? '' : text),
      hasDirectives: false,
      repliedOnly: false,
      nicknameDirectives: [],
      nicknameResults: [],
    }),
    摘沉默: (text) => ({ silent: false, text: String(text == null ? '' : text) }),
    格式化外号执行注: () => '',
  }
  const env = {
    rt,
    参数表: (o) => o,
    输出: {},
    注册托管工具: (spec) => { specs.set(spec.name, spec); return () => {} },
    解析聊天外号: (_cfg, chat) => ({ ok: true, chat }),
  }
  registerWxSay(env)
  registerWxMemeSticker(env)
  return { rt, specs, 压入, 调用 }
}

test('MD-02：wx_meme 硬冷却无替代图时返回 ok:false + 未冷却候选，且确实传入 hardAvoidKeys', async () => {
  const A = { caption: '开心', tag: 'happy', keywords: '开心', path: 'dedup-persona-pack/memes/happy/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40), dhash: DH_A, ahash: AH_A }
  const { specs, 调用, 压入 } = 造工具环境({
    人设表情: [A],
    摘结果: { 文本: '', 图: [], 命中: [], 命中路径: [], 丢弃: ['开心'], 冷却拦截: ['开心'], 已替换: [] },
  })
  const r = await specs.get('wx_meme').execute({ meme: '开心' }, { agent: { session: { id: 'dedup-sess-meme' } } })
  assert.equal(r.ok, false)
  assert.match(r.说, /15 分钟冷却中/)
  assert.match(r.说, /开心/)
  assert.equal(压入.length, 0, '被硬冷却拦下时不得入队')
  assert.ok(调用.摘选项.length >= 1)
  assert.deepEqual(调用.摘选项[0].选项.hardAvoidKeys, [`hash:${'a'.repeat(40)}`], 'wx_meme 必须把硬冷却键传进 摘表情标记')
  assert.deepEqual(调用.硬避重参数[0], ['测试私聊', undefined])
})

test('MD-02：wx_meme 同情绪替换后回执附注新图标题并正常入队', async () => {
  const A = { caption: '开心转圈', tag: 'happy', keywords: '开心', path: 'dedup-persona-pack/memes/happy/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40), dhash: DH_A, ahash: AH_A }
  const { specs, 压入, 调用 } = 造工具环境({
    人设表情: [A],
    摘结果: { 文本: '', 图: [图B], 命中: ['专属大笑'], 命中路径: ['dedup-persona-pack/memes/happy/b.png'], 丢弃: [], 冷却拦截: [], 已替换: [{ from: '专属开心', to: '专属大笑' }] },
  })
  const r = await specs.get('wx_meme').execute({ meme: '专属开心' }, { agent: { session: { id: 'dedup-sess-meme2' } } })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.match(r.说, /专属大笑/)
  assert.match(r.说, /已换成同情绪新图/)
  assert.equal(压入.length, 1)
  assert.deepEqual(压入[0].images, [图B])
  assert.deepEqual(调用.记最近[0][1], [图B], '实际发出的替代图要写入冷却')
})

test('MD-02：wx_say 有正文时硬冷却跳过配图、只发文字并在回执注明', async () => {
  const A = { caption: '开心', tag: 'happy', keywords: '开心', path: 'dedup-persona-pack/memes/happy/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40), dhash: DH_A, ahash: AH_A }
  const { specs, 压入, 调用 } = 造工具环境({
    人设表情: [A],
    摘结果: { 文本: '那就这样', 图: [], 命中: [], 命中路径: [], 丢弃: ['开心'], 冷却拦截: ['开心'], 已替换: [] },
  })
  const r = await specs.get('wx_say').execute({ text: '那就这样', meme: '开心' }, { agent: { session: { id: 'dedup-sess-say' } } })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.match(r.说, /已发纯文字/)
  assert.match(r.说, /配图「开心」刚发过已跳过，本次只发文字/)
  assert.equal(压入.length, 1)
  assert.equal(压入[0].text, '那就这样')
  assert.deepEqual(压入[0].images, [])
  assert.ok(调用.摘选项[0].选项.hardAvoidKeys && 调用.摘选项[0].选项.hardAvoidKeys.length > 0, 'wx_say 必须传 hardAvoidKeys')
  assert.equal(调用.记最近.length, 0, '没有发图就不该写降温表')
})

test('MD-02：wx_say 纯图（无正文）硬冷却时拦截并给未冷却候选', async () => {
  const A = { caption: '开心', tag: 'happy', keywords: '开心', path: 'dedup-persona-pack/memes/happy/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40), dhash: DH_A, ahash: AH_A }
  const { specs, 压入 } = 造工具环境({
    人设表情: [A],
    摘结果: { 文本: '', 图: [], 命中: [], 命中路径: [], 丢弃: ['开心'], 冷却拦截: ['开心'], 已替换: [] },
  })
  const r = await specs.get('wx_say').execute({ meme: '开心' }, { agent: { session: { id: 'dedup-sess-say2' } } })
  assert.equal(r.ok, false)
  assert.match(r.说, /15 分钟冷却中/)
  assert.match(r.说, /可改用/)
  assert.equal(压入.length, 0, '纯图被硬冷却拦截时不得发出空文字或旧图')
})


test('OPT-02：wx_say 连续配图节流——同聊连发 2 张后第 3 次仅文字，第 4 次恢复；纯文字清零；wx_meme 豁免', async () => {
  const 图 = { caption: '开心', tag: 'happy', keywords: '开心', path: 'dedup-persona-pack/memes/happy/a.png', url: 'http://x/a.png', hash: 'a'.repeat(40), dhash: DH_A, ahash: AH_A }
  const { specs, 压入, rt } = 造工具环境({
    人设表情: [图],
    摘表情标记Fn: (text) => {
      const has = /\[表情:/.test(text)
      return has
        ? { 文本: String(text).replace(/\[表情:[^\]]*\]/g, '').trim(), 图: [图], 命中: ['开心'], 命中路径: [图.path], 丢弃: [], 冷却拦截: [], 已替换: [] }
        : { 文本: String(text || ''), 图: [], 命中: [], 命中路径: [], 丢弃: [], 冷却拦截: [], 已替换: [] }
    },
  })
  const say = specs.get('wx_say')
  const meme = specs.get('wx_meme')
  const ex = { agent: { session: { id: 'opt02-sess' } } }

  // 第 1、2 次：文字+图均发出，连续配图轮数 -> 2
  for (let i = 1; i <= 2; i++) {
    const r = await say.execute({ text: `第${i}句`, meme: '开心' }, ex)
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(压入.length, i)
    assert.equal(压入[压入.length - 1].images.length, 1, `第 ${i} 次应附带图片`)
    assert.equal(压入[压入.length - 1].text, `第${i}句`)
  }
  assert.equal(rt.连续配图轮数.get('测试私聊'), 2)

  // 第 3 次：超过上限，仅发文字并跳过配图，计数归零，回执给温和提示
  const r3 = await say.execute({ text: '第3句', meme: '开心' }, ex)
  assert.equal(r3.ok, true, JSON.stringify(r3))
  assert.equal(压入.length, 3)
  assert.equal(压入[2].images.length, 0, '第 3 次应静默跳过配图')
  assert.equal(压入[2].text, '第3句')
  assert.match(r3.说, /已发纯文字/)
  assert.match(r3.说, /本次只发文字/)

  // 第 4 次：计数已归零，恢复允许配图
  const r4 = await say.execute({ text: '第4句', meme: '开心' }, ex)
  assert.equal(r4.ok, true, JSON.stringify(r4))
  assert.equal(压入.length, 4)
  assert.equal(压入[3].images.length, 1, '第 4 次应恢复允许配图')

  // 连续再配 1 次到上限后，穿插一次纯文字 wx_say({text})：计数归零，下一次带图正常放行
  const r5 = await say.execute({ text: '第5句', meme: '开心' }, ex)
  assert.equal(r5.ok, true)
  assert.equal(压入[4].images.length, 1)
  assert.equal(rt.连续配图轮数.get('测试私聊'), 2)
  const r6 = await say.execute({ text: '只说话' }, ex)
  assert.equal(r6.ok, true)
  assert.equal(压入[5].images.length, 0)
  assert.equal(rt.连续配图轮数.get('测试私聊'), 0)
  const r7 = await say.execute({ text: '又说一句', meme: '开心' }, ex)
  assert.equal(r7.ok, true)
  assert.equal(压入[6].images.length, 1, '纯文字归零后应恢复允许配图')

  // 单独调用 wx_meme 不受连续配图轮数拦截（即使当前已在节流点）
  const r8 = await say.execute({ text: '连配一', meme: '开心' }, ex)
  assert.equal(r8.ok, true)
  assert.equal(rt.连续配图轮数.get('测试私聊'), 2)
  const beforeMeme = 压入.length
  const rm = await meme.execute({ meme: '开心' }, ex)
  assert.equal(rm.ok, true, JSON.stringify(rm))
  assert.equal(压入.length, beforeMeme + 1)
  assert.equal(压入[压入.length - 1].images.length, 1, 'wx_meme 纯斗图豁免不受节流拦截')
  assert.equal(rt.连续配图轮数.get('测试私聊'), 2, 'wx_meme 不应改动 wx_say 配图计数')
  // 紧接着 wx_say 图文同带仍在节流点：本次只发文字、计数归零，再下一次恢复配图
  const r9 = await say.execute({ text: '连配二', meme: '开心' }, ex)
  assert.equal(r9.ok, true)
  assert.equal(压入[压入.length - 1].images.length, 0)
  assert.equal(rt.连续配图轮数.get('测试私聊'), 0)
  const r10 = await say.execute({ text: '连配三', meme: '开心' }, ex)
  assert.equal(r10.ok, true)
  assert.equal(压入[压入.length - 1].images.length, 1)
})
