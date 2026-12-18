// W1-A 深度审计回归单测：DN-05 / DN-12 / DN-16 / DN-17 / DN-19 / DN-20
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  parseReminderTime,
  extractLeadingMentionsFromText,
  extractMentionedProfilesFromText,
  validateReminderCreate,
} from '../lib/host_logic.js'
import { createInboundOutbound } from '../lib/host/inbound_outbound.js'
import { 会话键 } from '../lib/host/constants.js'
import { registerWxSay } from '../lib/host/tools/wx_say.js'
import { registerWxMemeSticker } from '../lib/host/tools/wx_meme_sticker.js'
import { registerWxRemind } from '../lib/host/tools/wx_remind.js'
import { registerWxAdmin } from '../lib/host/tools/wx_admin.js'
import { withRemindersLock } from '../lib/host/reminders_service.js'

const 根目录 = dirname(dirname(fileURLToPath(import.meta.url)))

function 建工具环境(选项 = {}) {
  const specs = new Map()
  const 压入 = []
  const 应用外号 = []
  const 消费暗记 = []
  const 配置 = {
    试运行: false,
    单轮最多发条数: 0,
    屏蔽规则: [],
    屏蔽系统号: false,
    静态梗图可偷: true,
    主人: ['owner'],
    主人显示名: '主人',
    绑定: [],
    默认会话: '',
    外人可用提醒: true,
    ...(选项.配置 || {}),
  }
  const 贴纸条 = 选项.贴纸 || {
    path: '/tmp/fake-sticker.gif',
    md5: '0123456789abcdef0123456789abcdef',
    caption: '测试图',
    sender: '',
  }
  const rt = {
    活跃Trace表: new Map(),
    轮来源: new Map(),
    回给表: new Map(),
    回批表: new Map(),
    外人轮: 选项.外人轮 || new Set(),
    本轮出站组: new Map(),
    本轮只图: new Set(),
    本轮已发图: new Set(),
    本轮续聊: new Set(),
    工具已发: new Set(),
    测试轮: new Set(),
    当前说话人: 选项.当前说话人 || new Map(),
    聊天码: 选项.聊天码 || new Map(),
    读配置: () => 配置,
    解析当前或唯一绑定聊: () => 选项.当前聊 ?? '测试私聊',
    剥离并消费出站暗记: (text) => {
      消费暗记.push(text)
      return {
        text: String(text == null ? '' : text),
        hasDirectives: false,
        repliedOnly: false,
        nicknameDirectives: [],
        nicknameResults: [],
      }
    },
    摘沉默: (text) => ({ silent: false, text: String(text == null ? '' : text) }),
    取会话表情表: 选项.取会话表情表 || (() => []),
    取最近表情避重: () => [],
    取聊天记忆桶: () => '',
    摘表情标记: 选项.摘表情标记 || ((text) => ({
      文本: String(text == null ? '' : text),
      图: [],
      命中: [],
      命中路径: [],
      丢弃: [],
    })),
    摘贴纸引用: (text) => {
      const raw = String(text == null ? '' : text)
      const has = /\[表情包#[0-9a-fA-F]{8}\]/.test(raw)
      return {
        文本: has ? raw.replace(/\[表情包#[0-9a-fA-F]{8}\]/g, '') : raw,
        图: has ? ['/tmp/fake-sticker.gif'] : [],
      }
    },
    取贴纸引用: 选项.取贴纸引用 || (() => 贴纸条),
    安全贴纸路径: (p) => p,
    新id: (() => { let n = 0; return () => `w1a_tool_${++n}` })(),
    拆出站段: (text) => [String(text == null ? '' : text)],
    猜群聊: () => false,
    压队列: (item) => { 压入.push(item); return [item] },
    记录反杀命中: () => {},
    记最近已发表情: () => {},
    记表情回复结果: () => {},
    记账: () => {},
    取会话人设信息: () => ({ persona: null }),
    应用AI外号暗记: (...args) => { 应用外号.push(args); return [] },
    格式化外号执行注: () => '',
    执行偷表情: 选项.执行偷表情 || (async () => ({ ok: false, 说: 'mock' })),
    聊天到会话: () => '',
    推反馈: () => {},
    是主人: (id, name) => id === 'owner' || name === '主人',
    ...(选项.rt || {}),
  }
  const env = {
    rt,
    参数表: (o) => o,
    输出: {},
    注册托管工具: (spec) => { specs.set(spec.name, spec) },
    解析聊天外号: 选项.解析聊天外号 || ((_cfg, chat) => ({ ok: true, chat })),
  }
  return { rt, env, 配置, specs, 压入, 应用外号, 消费暗记 }
}

// ---------------- DN-20：时间解析与 Unicode 大小写索引 ----------------

test('DN-20：parseReminderTime 拦截无效日期溢出，未指定年份过期自动顺延次年并受 30 天上限约束', () => {
  const base = new Date(2026, 11, 31, 20, 0, 0).getTime()
  const bad = parseReminderTime({ at: '2026-02-31 10:00' }, base)
  assert.equal(bad.ok, false)
  assert.match(bad.reason, /不合法/)
  assert.equal(parseReminderTime({ at: '02-31 10:00' }, base).ok, false)
  assert.equal(parseReminderTime({ at: '2026-13-01 10:00' }, base).ok, false)

  // 同年 MM-DD 已过期，自动尝试下一年（次日仍在 30 天内）
  const nextYear = parseReminderTime({ at: '01-01 10:00' }, base)
  assert.equal(nextYear.ok, true)
  assert.equal(nextYear.dueAt, new Date(2027, 0, 1, 10, 0, 0).getTime())

  // 顺延到次年仍超过 30 天上限 → 拒绝
  const farBase = new Date(2026, 5, 1, 20, 0, 0).getTime()
  const tooFar = parseReminderTime({ at: '01-02 10:00' }, farBase)
  assert.equal(tooFar.ok, false)
  assert.match(tooFar.reason, /30 天/)
})

test('DN-20：extractLeadingMentionsFromText / extractMentionedProfilesFromText 不受 İ 等大小写展开索引偏移影响', () => {
  const profiles = {
    wxid_1: { name: 'İrem', nickname: 'irem', aliases: [] },
    wxid_2: { name: 'Alice', nickname: '', aliases: [] },
  }
  const lead = extractLeadingMentionsFromText('@İrem 你好', '', { isGroup: true, profiles })
  assert.deepEqual(lead.mentions, ['İrem'])
  assert.equal(lead.text, '你好')

  const lead2 = extractLeadingMentionsFromText('@Aİrem 你好', '', {
    isGroup: true,
    profiles: { wxid_3: { name: 'Aİrem', nickname: '', aliases: [] } },
  })
  assert.deepEqual(lead2.mentions, ['Aİrem'])
  assert.equal(lead2.text, '你好')

  const atHit = extractMentionedProfilesFromText('İ @Alice 你好', profiles, {})
  assert.deepEqual(atHit.map((x) => x.key), ['wxid_2'])
  const textHit = extractMentionedProfilesFromText('İ 去找 Alice 吧', profiles, {})
  assert.deepEqual(textHit.map((x) => x.key), ['wxid_2'])
})

// ---------------- DN-17：提醒归属严格 creatorKey、无名外人 fail-closed、主人跨聊规范化 ----------------

test('DN-17：validateReminderCreate 已有 creatorKey 严格比对，仅空 key 旧条目回退昵称', () => {
  const base = new Date(2026, 11, 5, 20, 0, 0).getTime()
  const make = (id, creatorKey, creatorName) => ({
    id,
    chat: '测试群',
    isGroup: true,
    text: `提醒${id}`,
    dueAt: base + 300_000,
    createdAt: base,
    status: 'pending',
    isMaster: false,
    creatorKey,
    creatorName,
    mentions: [],
    sentAt: 0,
  })
  const victimList = [make('a1', 'wxid_a', '甲'), make('a2', 'wxid_a', '甲'), make('a3', 'wxid_a', '甲')]
  // 同名不同 key 不能越权计入对方的 3 条上限
  const impostor = validateReminderCreate({
    list: victimList,
    chat: '测试群',
    isGroup: true,
    text: '我也想设',
    dueAt: base + 600_000,
    isMaster: false,
    creatorKey: 'wxid_b',
    creatorName: '甲',
    allowOutsiders: true,
    nowMs: base,
  })
  assert.equal(impostor.ok, true)

  // 历史空 creatorKey 旧条目仍按 creatorName 计入
  const legacyList = [make('l1', '', '甲'), make('l2', '', '甲'), make('l3', '', '甲')]
  const capped = validateReminderCreate({
    list: legacyList,
    chat: '测试群',
    isGroup: true,
    text: '第四条',
    dueAt: base + 600_000,
    isMaster: false,
    creatorKey: 'wxid_a',
    creatorName: '甲',
    allowOutsiders: true,
    nowMs: base,
  })
  assert.equal(capped.ok, false)
  assert.match(capped.reason, /最多同时挂 3 条/)

  // 无名外人 fail-closed
  const nameless = validateReminderCreate({
    list: [],
    chat: '测试群',
    isGroup: true,
    text: '匿名',
    dueAt: base + 600_000,
    isMaster: false,
    creatorKey: '',
    creatorName: '',
    allowOutsiders: true,
    nowMs: base,
  })
  assert.equal(nameless.ok, false)
})

test('DN-17：wx_remind 无名外人 fail-closed、改昵称同名不能取消/查看他人提醒、主人跨聊解析外号且不落 wxid', async () => {
  const 建提醒运行时 = (配置补 = {}, 解析外号 = null) => {
    const listRef = { list: [] }
    const 写入 = []
    const envPack = 建工具环境({
      配置: { 外人可用提醒: true, 主人显示名: '主人', ...配置补 },
      解析聊天外号: 解析外号 || ((_c, chat) => ({ ok: true, chat })),
      rt: {
        读提醒表: () => listRef.list,
        写提醒表: (next) => { listRef.list = next; 写入.push(next); return next },
        读人物卡: () => ({}),
        猜群聊: () => false,
      },
    })
    registerWxRemind(envPack.env)
    return { ...envPack, listRef, 写入 }
  }
  const 键 = 'wx_remind_sess'
  const sessionId = `session-${键}`

  // 无名外人：list/add/cancel 均拒绝且不写盘
  {
    const { rt, specs, 写入 } = 建提醒运行时()
    rt.轮来源.set(键, 'wechat')
    const 执行 = { agent: { session: { id: sessionId } }, forceOutsider: true }
    for (const args of [
      { action: 'list' },
      { action: 'add', text: '测试', delay_minutes: 10 },
      { action: 'cancel', id: 'r1' },
    ]) {
      const res = await specs.get('wx_remind').execute(args, 执行)
      assert.equal(res.ok, false)
    }
    assert.equal(写入.length, 0)
  }

  // 改昵称同名越权（creatorKey 不同）应被拒绝
  {
    const { rt, specs, listRef, 写入 } = 建提醒运行时()
    const future = Date.now() + 600_000
    listRef.list = [{
      id: 'r1', chat: '测试群', chatId: '', isGroup: true, text: '受害者提醒',
      dueAt: future, createdAt: Date.now(), status: 'pending', isMaster: false,
      creatorKey: 'wxid_a', creatorName: '甲', mentions: [], sentAt: 0,
    }]
    rt.回给表.set(键, '测试群')
    rt.当前说话人.set(键, { id: 'wxid_b', name: '甲' })
    const 执行 = { agent: { session: { id: sessionId } }, forceOutsider: true }
    const listRes = await specs.get('wx_remind').execute({ action: 'list' }, 执行)
    assert.equal(listRes.ok, true)
    assert.doesNotMatch(listRes.说, /受害者提醒/)
    const cancelRes = await specs.get('wx_remind').execute({ action: 'cancel', id: 'r1' }, 执行)
    assert.equal(cancelRes.ok, false)
    assert.equal(写入.length, 0)

    // 真正 creatorKey 主人即使改名也能取消自己的提醒
    rt.当前说话人.set(键, { id: 'wxid_a', name: '改了个名' })
    const okCancel = await specs.get('wx_remind').execute({ action: 'cancel', id: 'r1' }, 执行)
    assert.equal(okCancel.ok, true)
    assert.equal(写入.length, 1)
  }

  // 主人跨聊 add 前解析聊天外号
  {
    const 调用 = []
    const { rt, specs, 写入 } = 建提醒运行时({}, (_cfg, chat) => {
      调用.push(chat)
      return { ok: true, chat: chat === '别名聊' ? '真实群' : chat }
    })
    rt.当前说话人.set(键, { id: 'owner', name: '主人' })
    const res = await specs.get('wx_remind').execute(
      { action: 'add', chat: '别名聊', text: '跨聊提醒', delay_minutes: 10 },
      { agent: { session: { id: sessionId } } },
    )
    assert.equal(res.ok, true)
    assert.ok(调用.includes('别名聊'))
    assert.equal(写入.length, 1)
    assert.equal(写入[0][0].chat, '真实群')
  }

  // 主人[0] 退化为 wxid 且无法映射时应拒绝，不直接落内部 ID
  {
    const { rt, specs, 写入 } = 建提醒运行时({ 主人显示名: '', 主人: ['wxid_owner_raw'] })
    rt.当前说话人.set(键, { id: 'owner', name: '主人' })
    const res = await specs.get('wx_remind').execute(
      { action: 'add', text: '默认聊提醒', delay_minutes: 10 },
      { agent: { session: { id: sessionId } } },
    )
    assert.equal(res.ok, false)
    assert.equal(写入.length, 0)
  }
})

test('DN-17：withRemindersLock 串行化异步读改写，提醒服务使用同目录 .tmp + renameSync 原子写盘', async () => {
  assert.equal(typeof withRemindersLock, 'function')
  const order = []
  const p1 = withRemindersLock(async () => {
    order.push('a1')
    await new Promise((resolve) => setTimeout(resolve, 10))
    order.push('a2')
  })
  const p2 = withRemindersLock(async () => {
    order.push('b1')
    order.push('b2')
  })
  await Promise.all([p1, p2])
  assert.deepEqual(order, ['a1', 'a2', 'b1', 'b2'])

  const svcSrc = readFileSync(join(根目录, 'lib/host/reminders_service.js'), 'utf8')
  assert.match(svcSrc, /export function withRemindersLock/)
  assert.match(svcSrc, /renameSync\(tmp, 提醒文件\)/)
  assert.match(svcSrc, /const tmp = `\$\{提醒文件\}\.tmp`/)
  const remindSrc = readFileSync(join(根目录, 'lib/host/tools/wx_remind.js'), 'utf8')
  assert.match(remindSrc, /withRemindersLock/)
})

// ---------------- DN-19：出站工具归属判定、前置校验与竞态 ----------------

test('DN-19：wx_say 屏蔽聊天/空正文在消费暗记与外号写盘之前拦截', async () => {
  const blocked = 建工具环境({
    配置: {
      屏蔽规则: [{ type: 'chat', target: '测试私聊', mode: 'block' }],
    },
  })
  registerWxSay(blocked.env)
  const exec = { agent: { session: { id: 'sess-say' } } }
  const r1 = await blocked.specs.get('wx_say').execute({
    text: '你好',
    set_nickname: '甲 -> 乙',
  }, exec)
  assert.equal(r1.ok, false)
  assert.match(r1.说, /屏蔽/)
  assert.equal(blocked.消费暗记.length, 0)
  assert.equal(blocked.应用外号.length, 0)

  const emptyMeme = 建工具环境({
    配置: { 屏蔽规则: [] },
    摘表情标记: (text) => ({
      文本: String(text == null ? '' : text).replace(/\[表情:[^\]]*\]/g, ''),
      图: [],
      命中: [],
      命中路径: [],
      丢弃: ['不存在梗图'],
    }),
  })
  registerWxSay(emptyMeme.env)
  const r2 = await emptyMeme.specs.get('wx_say').execute({
    text: '[表情: 不存在梗图]',
    set_nickname: '甲 -> 乙',
  }, exec)
  assert.equal(r2.ok, false)
  assert.match(r2.说, /没发/)
  assert.equal(emptyMeme.消费暗记.length, 0)
  assert.equal(emptyMeme.应用外号.length, 0)
})

test('DN-19：isOwnerSender 统一包含 forceOutsider，wx_meme search 前置外人跨聊校验', async () => {
  const 偷参数 = []
  const envPack = 建工具环境({
    配置: { 单轮最多发条数: 0 },
    执行偷表情: async (args) => { 偷参数.push(args); return { ok: true, 说: '偷到了' } },
  })
  registerWxSay(envPack.env)
  registerWxMemeSticker(envPack.env)
  const exec = { agent: { session: { id: 'sess-force' } }, forceOutsider: true }
  envPack.rt.轮来源.set('sess-force', 'wechat')
  envPack.rt.回给表.set('sess-force', '测试私聊')

  const rSay = await envPack.specs.get('wx_say').execute({ text: '哈哈', steal: 'a1b2c3d4' }, exec)
  assert.equal(rSay.ok, true)
  const rMeme = await envPack.specs.get('wx_meme').execute({ meme: '[表情包#abcdef12]', steal: 'a1b2c3d4' }, exec)
  assert.equal(rMeme.ok, true)
  const rSticker = await envPack.specs.get('wx_sticker').execute({
    action: 'learn',
    handle: 'abcdef12',
    caption: '收藏',
  }, exec)
  assert.equal(rSticker.ok, true)
  assert.ok(偷参数.length >= 2)
  assert.ok(偷参数.every((x) => x.isOwnerSender === false))

  const searchEnv = 建工具环境({
    配置: { 单轮最多发条数: 0 },
    取会话表情表: () => { throw new Error('search 不应在跨聊校验前读取图库') },
  })
  registerWxMemeSticker(searchEnv.env)
  const rSearch = await searchEnv.specs.get('wx_meme').execute(
    { action: 'search', query: '猫', chat: '别的群' },
    { agent: { session: { id: 'sess-search' } }, forceOutsider: true },
  )
  assert.equal(rSearch.ok, false)
  assert.match(rSearch.说, /不能指定别的聊天/)
})

test('DN-19：wx_say / wx_meme 跨 await 偷图时出站计划同步占位，禁止同轮并发绕过单轮上限', async () => {
  let 放行偷图
  const 偷图门 = new Promise((resolve) => { 放行偷图 = resolve })
  const 偷图 = async () => {
    await 偷图门
    return { ok: true, 说: '偷好了' }
  }
  const envPack = 建工具环境({
    配置: { 单轮最多发条数: 1 },
    执行偷表情: 偷图,
  })
  registerWxSay(envPack.env)
  registerWxMemeSticker(envPack.env)
  const exec = { agent: { session: { id: 'sess-race' } } }
  envPack.rt.回给表.set('sess-race', '测试私聊')

  const p1 = envPack.specs.get('wx_say').execute({ text: '第一条', steal: 'a1b2c3d4' }, exec)
  const p2 = envPack.specs.get('wx_say').execute({ text: '第二条', steal: 'a1b2c3d4' }, exec)
  await Promise.resolve()
  放行偷图()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal([r1, r2].filter((x) => x.ok).length, 1)
  assert.equal([r1, r2].filter((x) => !x.ok).length, 1)
  assert.equal(envPack.压入.length, 1)

  // wx_meme 同样竞态
  let 放行偷图2
  const 偷图门2 = new Promise((resolve) => { 放行偷图2 = resolve })
  const envPack2 = 建工具环境({
    配置: { 单轮最多发条数: 1 },
    执行偷表情: async () => { await 偷图门2; return { ok: true, 说: '偷好了' } },
  })
  registerWxMemeSticker(envPack2.env)
  envPack2.rt.回给表.set('sess-race2', '测试私聊')
  const exec2 = { agent: { session: { id: 'sess-race2' } } }
  const m1 = envPack2.specs.get('wx_meme').execute({ meme: '[表情包#abcdef12]', steal: 'a1b2c3d4' }, exec2)
  const m2 = envPack2.specs.get('wx_meme').execute({ meme: '[表情包#abcdef12]', steal: 'a1b2c3d4' }, exec2)
  await Promise.resolve()
  放行偷图2()
  const [mr1, mr2] = await Promise.all([m1, m2])
  assert.equal([mr1, mr2].filter((x) => x.ok).length, 1)
  assert.equal([mr1, mr2].filter((x) => !x.ok).length, 1)
  assert.equal(envPack2.压入.length, 1)
})

// ---------------- DN-16：wx_admin 主人身份 fail-closed 与串行存配置 ----------------

test('DN-16：wx_admin 外人/无法确认身份的微信轮拒绝，并发存一版不覆盖', async () => {
  const 状态 = {
    配置: { 屏蔽规则: [], 绑定: [], 默认会话: '', 屏蔽系统号: false },
    写次数: 0,
  }
  const rt = {
    外人轮: new Set(),
    轮来源: new Map(),
    当前说话人: new Map(),
    是主人: (id, name) => id === 'owner' || name === '主人',
    读配置: () => JSON.parse(JSON.stringify(状态.配置)),
    归一化: (c) => ({ ...c }),
    写配置: (c) => { 状态.配置 = c; 状态.写次数 += 1; return true },
    清能力体检B站缓存: () => {},
    群聊精简名单: new Set(),
    会话清单: () => [{ id: 's1', 标题: '会话一' }],
    最近聊天列: () => [{ 名: '测试群' }],
    记账: () => {},
  }
  const specs = new Map()
  registerWxAdmin({
    rt,
    参数表: (o) => o,
    输出: {},
    注册托管工具: (spec) => specs.set(spec.name, spec),
    解析聊天外号: (_c, chat) => ({ ok: true, chat }),
  })
  const block = specs.get('wechat_block')
  const bind = specs.get('wechat_bind')

  // forceOutsider / 外人轮 / 无会话键 均 fail-closed
  assert.equal((await block.execute({ who: '甲' }, { forceOutsider: true })).ok, false)
  assert.equal((await block.execute({ who: '甲' }, { agent: { session: { id: '' } } })).ok, false)
  rt.外人轮.add('sess-out')
  assert.equal((await block.execute({ who: '甲' }, { agent: { session: { id: 'sess-out' } } })).ok, false)
  assert.equal((await bind.execute({ chat: '测试群', session: 's1' }, { agent: { session: { id: 'sess-out' } } })).ok, false)

  // 微信轮但无法确认主人身份（轮来源 wechat、当前说话人缺失）拒绝
  rt.轮来源.set('sess-unconfirmed', 'wechat')
  assert.equal((await block.execute({ who: '甲' }, { agent: { session: { id: 'sess-unconfirmed' } } })).ok, false)
  assert.equal(状态.写次数, 0)

  // 已确认主人：并发添加两条屏蔽规则，串行读改写后两条都保留
  rt.轮来源.set('sess-owner', 'wechat')
  rt.当前说话人.set('sess-owner', { id: 'owner', name: '主人' })
  const 执行 = { agent: { session: { id: 'sess-owner' } } }
  const [a, b] = await Promise.all([
    block.execute({ who: '甲', scope: 'chat' }, 执行),
    block.execute({ who: '乙', scope: 'chat' }, 执行),
  ])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.deepEqual(状态.配置.屏蔽规则.map((x) => x.target).sort(), ['乙', '甲'])

  // 并发绑定不互相覆盖
  const [c, d] = await Promise.all([
    bind.execute({ chat: '群A', session: 's1' }, 执行),
    bind.execute({ chat: '群B', session: 's1' }, 执行),
  ])
  assert.equal(c.ok, true)
  assert.equal(d.ok, true)
  assert.deepEqual(状态.配置.绑定.map((x) => x.聊天).sort(), ['群A', '群B'])
})

// ---------------- DN-05 / DN-12：入站审计 ----------------

function 建入站运行时(选项 = {}) {
  const 配置 = {
    总开关: true,
    试运行: false,
    绑定: [],
    默认会话: 'sess1',
    主人: ['owner'],
    主人显示名: '主人',
    屏蔽规则: [],
    屏蔽系统号: false,
    外人只能聊天: true,
    好感冷处理跳过: false,
    外人人物卡: false,
    表情包轻推轮数: 0,
    内置聊天基座: false,
    主人点名自动切人设: false,
    偷图模式: 'off',
    自动轮换会话: false,
    轮换上下文上限: 60000,
    会话膨胀轮数: 50,
    私聊轮换轮数: 70,
    ...(选项.配置 || {}),
  }
  const 压入 = []
  const 记账们 = []
  const agent = 选项.agent === undefined
    ? {
        session: { id: 'sess1' },
        model: { current: () => 'mock-model', select() {} },
        followup: 选项.followup || (async () => {}),
      }
    : 选项.agent
  const 表 = () => new Map()
  const 集 = () => new Set()
  const base = {
    ctx: { agents: {}, tools: { view: () => null }, sessions: { flush() {} } },
    活跃Trace表: 表(),
    轮来源: 表(),
    回给表: 表(),
    回批表: 表(),
    外人轮: 表(),
    本轮出站组: 表(),
    本轮只图: 集(),
    本轮已发图: 集(),
    本轮续聊: 集(),
    工具已发: 集(),
    测试轮: 集(),
    当前说话人: 表(),
    当前原话: 表(),
    唤醒时间: 表(),
    已见入站Token: 集(),
    本轮已退测试轮: 集(),
    已发轮: 集(),
    上一轮们: 表(),
    主动搭话轮: 表(),
    待交接前言: 表(),
    画图待回执表: 表(),
    画像注入记录: 表(),
    会话入站计数: 表(),
    已提示贴纸会话: 集(),
    协议注入后轮数表: 表(),
    上轮上下文Token表: 表(),
    已注入协议会话: 集(),
    已注入基座会话: 集(),
    已锚定中文思考会话: 集(),
    已锚定账号名会话: 集(),
    会话模型记录: 表(),
    刚轮换旧会话: 表(),
    聊天码: 表(),
    轮换状态: {},
    表情表: [],
    测试固定句: '固定测试回复',
    桥进程: { exitCode: null, signalCode: null },
    桥接心跳: null,
    当前本机微信名: '',
    log: undefined,
    读配置: () => 配置,
    是主人: (id, name) => id === 'owner' || name === '主人',
    记账: (msg) => { 记账们.push(String(msg)) },
    新id: (() => { let n = 0; return () => `w1a_in_${++n}` })(),
    记限Map: (map, k, v, limit = 500) => {
      if (map.has(k)) map.delete(k)
      map.set(k, v)
      while (map.size > limit) map.delete(map.keys().next().value)
    },
    用量报告: () => '用量报告文本',
    压队列: (item) => { 压入.push(item); return [item] },
    取聊天静音剩余: 选项.静音剩余 || (() => 0),
    聊天到会话: () => 'sess1',
    找agent: () => agent,
    读会话当前模型: () => 'mock-model',
    读默认模型: () => null,
    取会话人设信息: () => ({ persona: null, workspaceId: '' }),
    取会话记忆桶: () => 'bucket',
    读人物卡: 选项.读人物卡 || (() => ({})),
    记人物卡: (_id, nm) => ({ name: nm }),
    记活跃群友: () => {},
    记外人样本并按需总结: () => {},
    记最近聊天: () => {},
    记最近入站: () => {},
    记最近回复: () => {},
    记表情回复结果: () => {},
    记会话轮次: () => ({ turns: 1, contextTokens: 0 }),
    记最近已发表情: () => {},
    记录反杀命中: () => {},
    处理模型报错: () => false,
    表情开关: () => false,
    猜群聊: (chat) => String(chat || '').includes('群'),
    取会话表情表: () => [],
    取最近表情避重: () => [],
    摘表情标记: (text) => ({
      文本: String(text == null ? '' : text),
      图: [],
      命中: [],
      命中路径: [],
      丢弃: [],
    }),
    摘贴纸引用: (text) => ({ 文本: String(text == null ? '' : text), 图: [], 丢弃: [] }),
    找工作区详情: () => ({ path: '' }),
    工作区Agents信息: () => ({ exists: false, length: 0 }),
    挂工具闸: () => {},
    同步群聊工具面: () => {},
    清理轮态: () => {},
    尝试自动轮换: () => {},
    推反馈: () => {},
    补发工具无图表情: () => {},
    ...(选项.rt || {}),
  }
  const rt = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop]
      return () => undefined
    },
  })
  createInboundOutbound(rt)
  return { rt, 配置, 压入, 记账们, agent, 表, 集 }
}

test('DN-05：问账遵守总开关/试运行/屏蔽规则，非主人受临时静音约束', async () => {
  // 试运行不入队
  {
    const { rt, 压入 } = 建入站运行时({ 配置: { 试运行: true } })
    const r = await rt.转入消息({ text: '用量', chat: '测试群', chatType: 'group', sender: '群友甲', senderId: 'u1' })
    assert.equal(r.ok, true)
    assert.equal(压入.length, 0)
  }
  // 屏蔽规则拦截
  {
    const { rt, 压入 } = 建入站运行时({
      配置: { 屏蔽规则: [{ type: 'chat', target: '测试群', mode: 'block' }] },
    })
    const r = await rt.转入消息({ text: '用量', chat: '测试群', chatType: 'group', sender: '群友甲', senderId: 'u1' })
    assert.equal(r.ok, false)
    assert.equal(压入.length, 0)
  }
  // 非主人临时静音跳过；主人不受影响
  {
    const env1 = 建入站运行时({ 静音剩余: () => 60_000 })
    const r1 = await env1.rt.转入消息({ text: '用量', chat: '测试群', chatType: 'group', sender: '群友甲', senderId: 'u1' })
    assert.equal(r1.ok, true)
    assert.equal(r1.muted, true)
    assert.equal(env1.压入.length, 0)
    const env2 = 建入站运行时({ 静音剩余: () => 60_000 })
    const r2 = await env2.rt.转入消息({ text: '用量', chat: '测试群', chatType: 'group', sender: '主人', senderId: 'owner' })
    assert.equal(r2.ok, true)
    assert.equal(env2.压入.length, 1)
  }
  // 总开关关闭入口拦截
  {
    const { rt, 压入 } = 建入站运行时({ 配置: { 总开关: false } })
    const r = await rt.转入消息({ text: '用量', chat: '测试群', chatType: 'group', sender: '群友甲', senderId: 'u1' })
    assert.equal(r.ok, false)
    assert.equal(压入.length, 0)
  }
})

test('DN-05：测试轮与主动搭话轮出站前校验总开关/试运行/屏蔽规则', () => {
  const 键 = 会话键('sess1')
  const 准备测试轮 = (env, turn) => {
    env.rt.上一轮们.set(键, { 轮号: turn, 文本: '测试回复', 图: [], 来源: 'wechat' })
    env.rt.测试轮.add(键)
    env.rt.回给表.set(键, '测试群')
    env.rt.已发轮.clear()
  }
  {
    const env = 建入站运行时({ 配置: { 试运行: true } })
    准备测试轮(env, 1)
    env.rt.收到事件({ id: 'sess1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    assert.equal(env.压入.length, 0)
  }
  {
    const env = 建入站运行时({
      配置: { 屏蔽规则: [{ type: 'chat', target: '测试群', mode: 'block' }] },
    })
    准备测试轮(env, 1)
    env.rt.收到事件({ id: 'sess1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    assert.equal(env.压入.length, 0)
  }
  {
    const env = 建入站运行时({ 配置: { 总开关: false } })
    准备测试轮(env, 1)
    env.rt.收到事件({ id: 'sess1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    assert.equal(env.压入.length, 0)
  }
  {
    const env = 建入站运行时()
    准备测试轮(env, 1)
    env.rt.收到事件({ id: 'sess1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    assert.equal(env.压入.length, 1)
    assert.equal(env.压入[0].text, '固定测试回复')
  }

  const 准备主动 = (env, turn) => {
    env.rt.上一轮们.set(键, { 轮号: turn, 文本: '主动问候', 图: [], 来源: '' })
    env.rt.主动搭话轮.set(键, true)
    env.rt.唤醒时间.set(键, 0)
    env.rt.已发轮.clear()
  }
  {
    const env = 建入站运行时({
      配置: {
        主人显示名: '主人私聊',
        屏蔽规则: [{ type: 'chat', target: '主人私聊', mode: 'block' }],
      },
    })
    准备主动(env, 1)
    env.rt.收到事件({ id: 'sess1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    assert.equal(env.压入.length, 0)
  }
  {
    const env = 建入站运行时({ 配置: { 主人显示名: '主人私聊' } })
    准备主动(env, 1)
    env.rt.收到事件({ id: 'sess1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    assert.equal(env.压入.length, 1)
    assert.equal(env.压入[0].chat, '主人私聊')
  }
})

test('DN-12：外人轮更新不依赖找agent结果，wechat 轮无法确认主人时 fail-closed', () => {
  const 键 = 会话键('sess1')
  const 触发 = (env, source) => env.rt.收到事件(
    { id: 'sess1' },
    {
      type: 'user/message',
      data: { message: { source: { kind: 'wechat', ...source } } },
    },
  )
  {
    const env = 建入站运行时({ agent: null })
    触发(env, { fromMaster: false, senderId: 'u1', senderName: '外人' })
    assert.equal(env.rt.外人轮.has(键), true)
  }
  {
    const env = 建入站运行时({ agent: null })
    // fromMaster 缺失 = 无法确认主人，按外人处理
    触发(env, { senderId: 'owner', senderName: '主人' })
    assert.equal(env.rt.外人轮.has(键), true)
  }
  {
    const env = 建入站运行时({ agent: null })
    env.rt.外人轮.set(键, Date.now())
    触发(env, { fromMaster: true, senderId: 'owner', senderName: '主人' })
    assert.equal(env.rt.外人轮.has(键), false)
  }
})

test('DN-12：冷判跳过清活跃Trace；followup 失败清Trace并回滚待交接前言与画图待回执表', async () => {
  const 键 = 会话键('sess1')
  {
    const env = 建入站运行时({
      配置: { 总开关: true, 好感冷处理跳过: true },
      agent: { session: { id: 'sess1' }, model: { current: () => 'm' }, followup: async () => {} },
      rt: {
        是主人: (id, name) => id === 'owner' || name === '主人',
        读人物卡: () => ({
          u1: { name: '甲', mood: 'cold', moodAt: Date.now(), count: 0 },
        }),
      },
    })
    env.rt.活跃Trace表.set(键, { traceId: 'stale-cold' })
    const r = await env.rt.转入消息({
      text: '冷处理消息',
      chat: '测试群',
      chatType: 'group',
      sender: '甲',
      senderId: 'u1',
      atMe: false,
    })
    assert.equal(r.skipped, true)
    assert.equal(env.rt.活跃Trace表.has(键), false)
  }
  {
    const env = 建入站运行时({
      followup: async () => { throw new Error('followup boom') },
    })
    const 原始交接 = [{ targetChat: '测试私聊', dialogHandoff: '旧接力', groupExcerpt: '' }]
    const 原始回执 = [{ at: Date.now(), promptPreview: '猫图', isVideo: false }]
    env.rt.待交接前言.set(键, 原始交接)
    env.rt.画图待回执表.set('测试私聊', 原始回执)
    env.rt.活跃Trace表.set(键, { traceId: 'stale-fail' })
    const r = await env.rt.转入消息({
      text: '你好',
      chat: '测试私聊',
      chatType: 'private',
      sender: '主人',
      senderId: 'owner',
      traceId: 'tr_w1a_fail',
      msgId: 'msg_w1a_fail',
    })
    assert.equal(r.ok, false)
    assert.match(r.说, /followup 失败/)
    assert.equal(env.rt.待交接前言.has(键), true)
    assert.deepEqual(env.rt.待交接前言.get(键), 原始交接)
    assert.equal(env.rt.画图待回执表.has('测试私聊'), true)
    assert.deepEqual(env.rt.画图待回执表.get('测试私聊'), 原始回执)
    assert.equal(env.rt.活跃Trace表.has(键), false)
  }
})

test('DN-12：agy 失败收尾 finally 清理活跃Trace，会话态 Map/Set 具备有界淘汰实现', () => {
  const agySrc = readFileSync(join(根目录, 'lib/host/agy_integration.js'), 'utf8')
  assert.match(agySrc, /rt\.活跃Trace表\?\.delete\?\.\(vKey\)/)
  const inSrc = readFileSync(join(根目录, 'lib/host/inbound_outbound.js'), 'utf8')
  assert.match(inSrc, /const 会话态上限 = 500/)
  assert.match(inSrc, /记有界Map\(会话入站计数/)
  assert.match(inSrc, /记有界Set\(已提示贴纸会话/)
  assert.match(inSrc, /记有界Map\(协议注入后轮数表/)
  assert.match(inSrc, /记有界Map\(上轮上下文Token表/)
  assert.match(inSrc, /记有界Map\(agyChatKeysByChat/)
  assert.match(inSrc, /限有界Map\(本会话画像\)/)
})


test('OPT-03：群聊中主人 @其他群友且未点名自己时注入旁观轻提示；点名自己或私聊不注入', async () => {
  const 提取文本 = (env) => env.捕获.map((p) => (p && Array.isArray(p.content)
    ? p.content.map((c) => (c && c.text) || '').join('\n')
    : String((p && p.content) || '')))
  const 建带捕获入站 = (选项 = {}) => {
    const 捕获 = []
    const env = 建入站运行时({ ...选项, followup: async (payload) => { 捕获.push(payload) } })
    return { ...env, 捕获 }
  }

  // 1) 群聊主人 @Less、atMe=false → 注入旁观轻提示（不硬拦截，仍送进 DSH）
  {
    const env = 建带捕获入站()
    const r = await env.rt.转入消息({
      text: '@Less 你个也够', chat: '测试群', chatType: 'group',
      sender: '主人', senderId: 'owner', atMe: false,
      traceId: 'tr_opt03_a', msgId: 'msg_opt03_a',
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    const 文本 = 提取文本(env)[0] || ''
    assert.match(文本, /\[旁观提示：主人正在 @群友 聊天，没叫你时优先直接输出 \[不回\]，别抢话\]/)
    assert.ok(文本.includes('@Less 你个也够'))
  }

  // 2) 群聊主人 @鱼干拌白饭 且 atMe=true → 不注入旁观提示
  {
    const env = 建带捕获入站()
    const r = await env.rt.转入消息({
      text: '@鱼干拌白饭 看看这个', chat: '测试群', chatType: 'group',
      sender: '主人', senderId: 'owner', atMe: true,
      traceId: 'tr_opt03_b', msgId: 'msg_opt03_b',
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    const 文本 = 提取文本(env)[0] || ''
    assert.ok(!文本.includes('旁观提示：主人正在 @群友 聊天'))
  }

  // 3) 私聊场景 → 不注入旁观提示
  {
    const env = 建带捕获入站()
    const r = await env.rt.转入消息({
      text: '@Less 你个也够', chat: '测试私聊', chatType: 'private',
      sender: '主人', senderId: 'owner', atMe: false,
      traceId: 'tr_opt03_c', msgId: 'msg_opt03_c',
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    const 文本 = 提取文本(env)[0] || ''
    assert.ok(!文本.includes('旁观提示：主人正在 @群友 聊天'))
  }

  // 4) 群聊主人同时 @其他群友与当前人设点名触发词（atMe=false），命中本机/人设点名时也不注入旁观提示
  {
    const env = 建带捕获入站({
      配置: { 点名触发词: ['小鲸鱼'] },
      rt: { 当前本机微信名: '本机号' },
    })
    const r = await env.rt.转入消息({
      text: '@Less 你别跟小鲸鱼学', chat: '测试群', chatType: 'group',
      sender: '主人', senderId: 'owner', atMe: false,
      traceId: 'tr_opt03_d', msgId: 'msg_opt03_d',
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    const 文本 = 提取文本(env)[0] || ''
    assert.ok(!文本.includes('旁观提示：主人正在 @群友 聊天'), '提及当前人设点名触发词时不应误判为旁观')
  }

  // 5) 批量群文案（「群名刚才在聊：\n[时] 主人：@Less ...」）且 atMe=false 同样注入旁观提示
  {
    const env = 建带捕获入站()
    const batchText = '（「测试群」刚才在聊：\n[04:18] 主人：@Less 你个也够\n）\n（没点你名：想插话就自然接话，短说或连发几句都行）'
    const r = await env.rt.转入消息({
      text: batchText, chat: '测试群', chatType: 'group',
      sender: '主人', senderId: 'owner', atMe: false,
      traceId: 'tr_opt03_e', msgId: 'msg_opt03_e',
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    const 文本 = 提取文本(env)[0] || ''
    assert.match(文本, /\[旁观提示：主人正在 @群友 聊天，没叫你时优先直接输出 \[不回\]，别抢话\]/)
  }
})

test('2026-12-19：[已回] 无实际出站降级 [不回] 并推反馈；工具已发/画图已入队则静默收下', () => {
  const 键 = 会话键('sess1')
  const 建回执环境 = () => {
    const 反馈 = []
    const env = 建入站运行时({
      rt: {
        剥离并消费出站暗记: (text) => {
          const raw = String(text == null ? '' : text)
          const only = raw.trim() === '[已回]'
          return {
            text: only ? '' : raw,
            hasDirectives: false,
            repliedOnly: only,
            nicknameDirectives: [],
            nicknameResults: [],
          }
        },
        摘沉默: (text) => ({ silent: false, text: String(text == null ? '' : text) }),
        提取正文: (msg) => String((msg && msg.text) || ''),
        提取图: () => [],
        摘markdown图: (t) => ({ 文本: String(t == null ? '' : t), 图: [] }),
        含工具调用: (msg) => Boolean(msg && msg.tool),
        推反馈: (x) => { 反馈.push(x) },
      },
    })
    env.rt.回批表.set(键, { chat: '测试群', batchId: 'batch_20261219' })
    env.反馈 = 反馈
    return env
  }
  const 发已回 = (env, extra = {}) => env.rt.收到事件(
    { id: 'sess1' },
    { type: 'assistant/message', data: { turn: 7, message: { text: '[已回]', ...extra } } },
  )

  // 1) 空写 [已回]、本轮没有任何出站：降级 [不回]、清徒劳轮态、推反馈
  {
    const env = 建回执环境()
    发已回(env)
    assert.equal(env.反馈.length, 1)
    assert.deepEqual(env.反馈[0], { type: '不回', chat: '测试群', batchId: 'batch_20261219' })
    assert.ok(env.记账们.some((x) => x.includes('模型标记 [已回] 但本轮无实际出站，降级为 [不回]')))
    assert.equal(env.rt.上一轮们.get(键).文本, '')
    assert.ok(!env.记账们.some((x) => x.includes('本轮收尾 [已回] 仅静默收下')))
  }

  // 2) 本轮工具已发：静默收下，不计 [不回]
  {
    const env = 建回执环境()
    env.rt.工具已发.add(键)
    发已回(env)
    assert.equal(env.反馈.length, 0)
    assert.ok(env.记账们.some((x) => x.includes('本轮收尾 [已回] 仅静默收下')))
  }

  // 3) 本轮 wx_draw 已入队（故意不在 工具已发）：静默收下，绝不误降级
  {
    const env = 建回执环境()
    env.rt.本轮已入队画图 = new Set([键])
    assert.equal(env.rt.工具已发.has(键), false)
    发已回(env)
    assert.equal(env.反馈.length, 0)
    assert.ok(env.记账们.some((x) => x.includes('本轮收尾 [已回] 仅静默收下')))
  }

  // 4) 本轮含工具调用：静默收下
  {
    const env = 建入站运行时({
      rt: {
        剥离并消费出站暗记: (text) => {
          const raw = String(text == null ? '' : text)
          return { text: '', hasDirectives: false, repliedOnly: raw.trim() === '[已回]', nicknameDirectives: [], nicknameResults: [] }
        },
        摘沉默: (text) => ({ silent: false, text: String(text == null ? '' : text) }),
        提取正文: (msg) => String((msg && msg.text) || ''),
        提取图: () => [],
        摘markdown图: (t) => ({ 文本: String(t == null ? '' : t), 图: [] }),
        含工具调用: () => true,
        推反馈: () => { throw new Error('含工具调用时不应推 [不回] 反馈') },
      },
    })
    env.rt.收到事件({ id: 'sess1' }, { type: 'assistant/message', data: { turn: 5, message: { text: '[已回]' } } })
    assert.ok(env.记账们.some((x) => x.includes('本轮收尾 [已回] 仅静默收下')))
  }

  // 5) 同轮已攒待发正文：静默收下且绝不覆盖前文
  {
    const env = 建回执环境()
    env.rt.上一轮们.set(键, { 轮号: 7, 文本: '前面已经攒的一句', 图: [], 来源: 'wechat' })
    发已回(env)
    assert.equal(env.反馈.length, 0)
    assert.ok(env.记账们.some((x) => x.includes('本轮收尾 [已回] 仅静默收下')))
    assert.equal(env.rt.上一轮们.get(键).文本, '前面已经攒的一句')
  }

  // 6) turn/end 兜底：仍保留「收尾 [已回] 仅静默收下」日志字样，同时补降级日志/反馈
  {
    const env = 建回执环境()
    env.rt.上一轮们.set(键, { 轮号: 3, 文本: '[已回]', 图: [], 来源: 'wechat' })
    env.rt.收到事件({ id: 'sess1' }, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
    assert.equal(env.反馈.length, 1)
    assert.ok(env.记账们.some((x) => x.includes('本轮收尾 [已回] 仅静默收下')))
    assert.ok(env.记账们.some((x) => x.includes('模型标记 [已回] 但本轮无实际出站，降级为 [不回]')))
    assert.equal(env.压入.length, 0)
  }
})
