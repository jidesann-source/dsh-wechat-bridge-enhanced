// W3-B 深度审计修复单测：DF-01 ~ DF-05 前端客户端分片与构建产物守卫。
// 不启动浏览器、不发送微信、不重启桌面端，仅做纯逻辑与源码/构建格式断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC_DIR = join(ROOT, 'lib', 'client_src')
const OUT_FILE = join(ROOT, 'lib', 'client.js')

const readShard = (name) => readFileSync(join(SRC_DIR, name), 'utf8')

function assertNoBomPureLf(buffer, label) {
  assert.ok(
    !(buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf),
    `${label} 不应含 UTF-8 BOM`,
  )
  assert.equal(buffer.includes(Buffer.from('\r\n')), false, `${label} 应为纯 LF（发现 CRLF）`)
  assert.equal(buffer.includes(Buffer.from('\r')), false, `${label} 应为纯 LF（发现孤立 CR）`)
}

function loadPrimitives() {
  const code = readShard('01_primitives.js')
  const sandbox = {
    React: { useState: (v) => [v, () => {}] },
    h: () => null,
    S: {},
  }
  vm.createContext(sandbox)
  vm.runInContext(
    `${code}\n;globalThis.__w3b = { parseAcpStatusSnapshot, 归一化HHMM, 是合法HHMM }`,
    sandbox,
  )
  return sandbox.__w3b
}

test('W3B-格式：client_src 全部分片与 lib/client.js 均为 UTF-8 无 BOM + 纯 LF，且保留关键标记', () => {
  const shards = readdirSync(SRC_DIR).filter((name) => name.endsWith('.js')).sort()
  assert.ok(shards.length >= 9)
  for (const name of shards) {
    assertNoBomPureLf(readFileSync(join(SRC_DIR, name)), `lib/client_src/${name}`)
  }
  assertNoBomPureLf(readFileSync(OUT_FILE), 'lib/client.js')
  const src30 = readShard('30_tab_media_cap.js')
  const client = readFileSync(OUT_FILE, 'utf8')
  assert.ok(src30.includes("'agy-extradirs-'"), '30_tab_media_cap.js 必须保留 agy-extradirs- 标记')
  assert.ok(client.includes('agy-extradirs-'), 'lib/client.js 必须保留 agy-extradirs- 标记')
})

test('W3B-DF04：parseAcpStatusSnapshot 对齐 agy_acp.getStatus() 真实结构并兼容旧字段', () => {
  const { parseAcpStatusSnapshot } = loadPrimitives()
  assert.equal(parseAcpStatusSnapshot(null), null)
  assert.equal(parseAcpStatusSnapshot('bad'), null)

  const real = parseAcpStatusSnapshot({
    workers: {
      group: { kind: 'group', state: 'ready', alive: true, initialized: true, sessionCount: 2, turns: 5 },
      owner: { kind: 'owner', state: 'idle', alive: false, initialized: false, sessionCount: 1, turns: 0 },
    },
    sessions: [
      {
        chatKey: 'group:abc',
        acpSessionId: 'sess-1',
        workerKind: 'group',
        cwd: 'C:/tmp',
        modelId: 'gemini-4-hydrogen-low',
        turns: 3,
        contextTokens: 1200,
        lastUsedAt: 100,
      },
      {
        chatKey: 'owner:master',
        acpSessionId: 'sess-2',
        workerKind: 'owner',
        turns: 1,
        contextTokens: 50,
        lastUsedAt: 200,
      },
    ],
    totalTurns: 7,
    totalTokens: 99999,
  })
  assert.equal(real.enabled, true)
  assert.equal(real.workers.group.alive, true)
  assert.equal(real.workers.group.sessionCount, 2)
  assert.equal(real.workers.group.turns, 5)
  assert.equal(real.workers.owner.alive, false)
  assert.equal(real.workers.owner.sessionCount, 1)
  assert.equal(real.sessions.length, 2)
  assert.equal(real.sessions[0].chatKey, 'group:abc')
  assert.equal(real.sessions[0].turns, 3)
  assert.equal(real.sessions[0].contextTokens, 1200)
  assert.equal(real.sessions[1].chatKey, 'owner:master')
  assert.equal(real.sessions[1].workerKind, 'owner')
  assert.equal(real.totalTurns, 7)
  assert.equal(real.totalTokens, 99999)

  const legacy = parseAcpStatusSnapshot({
    group: { running: true, activeSessions: 3 },
    owner: { 运行中: true, 活跃会话数: 2 },
    activeSessions: [{ chat: '旧群会话', 轮数: 4, 上下文tokens: 88 }],
    累计轮数: 11,
    总tokens: 777,
  })
  assert.equal(legacy.workers.group.alive, true)
  assert.equal(legacy.workers.group.sessionCount, 3)
  assert.equal(legacy.workers.owner.alive, true)
  assert.equal(legacy.workers.owner.sessionCount, 2)
  assert.equal(legacy.sessions.length, 1)
  assert.equal(legacy.sessions[0].chatKey, '旧群会话')
  assert.equal(legacy.sessions[0].turns, 4)
  assert.equal(legacy.sessions[0].contextTokens, 88)
  assert.equal(legacy.totalTurns, 11)
  assert.equal(legacy.totalTokens, 777)

  const negative = parseAcpStatusSnapshot({
    workers: { group: { alive: false, sessionCount: -5 }, owner: { sessionCount: -1 } },
    sessions: null,
    totalTurns: -9,
    totalTokens: 'bad',
  })
  assert.equal(negative.workers.group.sessionCount, 0)
  assert.equal(negative.workers.owner.sessionCount, 0)
  assert.equal(negative.totalTurns, 0)
  assert.equal(negative.totalTokens, 0)
})

test('W3B-DF03：HH:MM 归一化与合法性校验（全角冒号、补零、范围 00:00~23:59）', () => {
  const { 归一化HHMM, 是合法HHMM } = loadPrimitives()
  assert.equal(归一化HHMM('9：5'), '09:05')
  assert.equal(归一化HHMM(' 23:50 '), '23:50')
  assert.equal(归一化HHMM('00:00'), '00:00')
  assert.equal(归一化HHMM('24:00'), '24:00')
  assert.equal(归一化HHMM(''), '')
  assert.equal(是合法HHMM('00:00'), true)
  assert.equal(是合法HHMM('23:59'), true)
  assert.equal(是合法HHMM('9：5'), true)
  assert.equal(是合法HHMM('24:00'), false)
  assert.equal(是合法HHMM('12:60'), false)
  assert.equal(是合法HHMM('abc'), false)
  assert.equal(是合法HHMM(''), false)
})

test('W3B-DF01：人设 _uid 稳定键、CommaListInput 缓冲、保存前剥离与自定义模型聚焦', () => {
  const src02 = readShard('02_state_config.js')
  const src20 = readShard('20_tab_group_persona.js')
  const src30 = readShard('30_tab_media_cap.js')

  assert.ok(src20.includes('CommaListInput'), '20 人设卡片应使用 CommaListInput')
  const extraStart = src20.indexOf('主人附目录')
  const extraBlock = src20.slice(extraStart, src20.indexOf('群聊自动纯沙箱', extraStart))
  assert.ok(extraBlock.includes('CommaListInput'), 'agyExtraDirs 应改用 CommaListInput 缓冲输入')
  assert.ok(extraBlock.includes('agyExtraDirs'), 'agyExtraDirs 字段接线不得丢失')
  assert.equal(extraBlock.includes('e.target.value.split'), false, 'agyExtraDirs 不应实时 split 吞尾逗号')

  assert.ok(src20.includes('const 人设键 = String(p._uid || p.id'), '人设卡片应使用稳定临时 _uid 作为 key')
  assert.ok(src20.includes('key: 人设键'), '卡片 React key 应取稳定 _uid')
  assert.ok(src20.includes('persona-alias-${人设键}'), '别名 CommaListInput key 应带稳定 _uid')
  assert.ok(src20.includes('persona-mw-${人设键}'), '点名触发词 CommaListInput key 应带稳定 _uid')
  assert.ok(src20.includes('persona-extradirs-${人设键}'), '附目录 CommaListInput key 应带稳定 _uid')
  assert.ok(src20.includes('_uid: `persona_'), '新增人设应分配临时 _uid')
  assert.ok(src02.includes('补人设Uid'), '02 加载人设应补齐稳定 _uid')
  const stripBlock = src02.slice(src02.indexOf('const 构建待存配置'), src02.indexOf('const 校验配置可保存'))
  assert.ok(stripBlock.includes('delete 副本._uid'), '构建待存配置提交保存前必须显式剥离 _uid')
  assert.ok(src02.includes('设人设自定义模型展开'), '选择 __custom__ 应切换局部展开状态')
  assert.ok(src02.includes('人设模型输入refs'), '20 自定义模型输入应自动聚焦')
  assert.ok(src20.includes("if (v === '__custom__')"), '人设自定义模型选项不应静默 return')
  assert.ok(src20.includes('el.focus()'), '选择人设自定义模型应自动聚焦右侧输入框')
  assert.ok(src20.includes("{ id: '', label: '沿用全局反重力模型' }"), '沿用全局模型语义应保留')
  assert.ok(src30.includes('设反重力模型自定义聚焦(true)'), '30 自定义模型选项应切换聚焦状态')
  assert.ok(src30.includes('反重力模型输入ref'), '30 自定义模型输入应自动聚焦')
})

test('W3B-DF02：具名卡片对象、有效导入图库回落、B 站二维码数据白名单', () => {
  const src02 = readShard('02_state_config.js')
  const src20 = readShard('20_tab_group_persona.js')
  const src30 = readShard('30_tab_media_cap.js')

  assert.ok(src20.includes('const 路由与权限页 = () => ({'), '路由与权限页应返回具名卡片对象')
  assert.ok(src30.includes('const 聊天与多模态页 = () => {') && src30.includes('return {\n          // 1. 说话与表情'), '聊天与多模态页应返回具名卡片对象')
  assert.ok(src30.includes('说话与表情卡片: h('), '说话与表情卡片应为具名属性')
  for (const key of ['表情包与偷图卡片', '图库批量导入卡片', '视觉看图卡片', '多模态底层参数卡片', 'B站看片登录卡片']) {
    assert.ok(src30.includes(`${key}:`), `聊天与多模态页缺具名卡片 ${key}`)
  }
  assert.ok(src30.includes('聊天卡.说话与表情卡片'), '能力与素材页应按名称取卡片')
  assert.ok(src30.includes('路由卡.网页版画图卡片'), '能力与素材页应按名称取路由卡片')
  assert.equal(src30.includes('聊天卡['), false, '不得再按数组下标取聊天卡片')
  assert.equal(src30.includes('路由卡['), false, '不得再按数组下标取路由卡片')

  assert.ok(src02.includes('const 导入图库候选们 = '), '02 应集中计算可写图库候选')
  assert.ok(src02.includes('const 有效导入图库 = '), '02 应计算有效导入图库')
  assert.ok(src02.includes('设导入图库(有效导入图库)'), '失效图库应自动回落并同步 state')
  assert.ok(src02.includes('packId: 有效导入图库'), '批量导入应消费有效导入图库')
  assert.ok(src02.includes("post('/memes/retag-pack', { packId: 有效导入图库"), '补标应消费有效导入图库')
  assert.ok(src30.includes('value: 有效导入图库'), '导入图库下拉应消费有效导入图库')

  const whitelistLiteral = String.raw`/^data:image\/(?:svg\+xml|png|jpeg|webp);/i`
  assert.ok(src02.includes(whitelistLiteral), '02 存入 B 站二维码 state 前应做 data URL 白名单校验')
  assert.ok(src30.includes(whitelistLiteral), '30 渲染 B 站二维码 img 前应做 data URL 白名单校验')
  const re = /^data:image\/(?:svg\+xml|png|jpeg|webp);/i
  for (const ok of [
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:image/png;base64,iVBORw0KGgo=',
    'data:image/jpeg;base64,/9j/4AA=',
    'data:image/webp;base64,UklGRg==',
  ]) {
    assert.equal(re.test(ok), true, `应放行 ${ok}`)
  }
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'https://evil.example/qr.svg',
    'data:image/svg+xml<script>',
  ]) {
    assert.equal(re.test(bad), false, `应拒绝 ${bad}`)
  }
})

test('W3B-DF03：记忆页受控时间、函数式编辑态、桶切换清空与群聊 fileKey key', () => {
  const src02 = readShard('02_state_config.js')
  const src40 = readShard('40_tab_memory.js')

  assert.equal(src40.includes('value: 配置.大事件总结时间 || \'23:50\''), false, '不得用 || 23:50 掩盖空串')
  assert.ok(src40.includes('const 总结时间原值 = 配置.大事件总结时间 == null ? \'\' : String(配置.大事件总结时间)'))
  assert.ok(src40.includes('value: 总结时间原值'), '总结时间应绑定原始受控值')
  assert.ok(src40.includes('onBlur: (e) => {'), '总结时间失焦应归一化')
  assert.ok(src40.includes('归一化HHMM(e.target.value)'), '失焦应做全角冒号转半角与 HH:MM 归一化')
  assert.ok(src40.includes('是合法HHMM(总结时间原值)'), '应提供即时格式合法性提示')
  assert.ok(src40.includes('格式不对，请填 HH:MM（00:00~23:59）'))

  const funcUpdates = src40.match(/设编辑卡\(\(prev\) => \(prev \? \{ \.\.\.prev/g) || []
  assert.ok(funcUpdates.length >= 8, `人物卡编辑态应全部函数式更新，实际 ${funcUpdates.length} 处`)
  assert.equal(src40.includes('设编辑卡({ ...编辑卡'), false, '不得残留旧闭包式 设编辑卡({ ...编辑卡 })')

  assert.ok(src02.includes('设编辑卡(null)\n      }, [有效记忆桶])'), '有效记忆桶切换/失效应兜底清空编辑卡')
  assert.ok(src40.includes('key: g.fileKey || g.name'), '大事件群聊 key 应使用 g.fileKey || g.name')
  assert.ok(src40.includes('key: (g.fileKey || g.name) + \':\' + 段.date'), '大事件日期段 key 应与群聊 fileKey 对齐')
})

test('W3B-DF04：总览/多模态共用 ACP 解析、Token 日期与零柱条、膨胀会话操作栏守卫', () => {
  const src01 = readShard('01_primitives.js')
  const src10 = readShard('10_tab_overview.js')
  const src30 = readShard('30_tab_media_cap.js')

  assert.ok(src01.includes('function parseAcpStatusSnapshot(acp)'))
  assert.ok(src10.includes('parseAcpStatusSnapshot(反重.acp)'), '总览应复用共享 ACP 解析器')
  assert.ok(src30.includes('parseAcpStatusSnapshot(反重.acp)'), '多模态页应复用共享 ACP 解析器')
  assert.equal(src10.includes('const 活数 ='), false, '总览不应保留重复 ACP 解析逻辑')
  assert.equal(src30.includes('const asWorker ='), false, '多模态页不应保留重复 ACP 解析逻辑')
  assert.ok(src10.includes('/^\\d{4}-\\d{2}-\\d{2}$/'), 'Token 看板应过滤校验日期键')
  assert.ok(src10.includes('v.tokens === 0 ? 0 :'), '零 Token 日柱条宽度应为 0%')
  assert.ok(src10.includes('const 可换房项们 = 膨胀会话.filter((x) => String((x && x.聊天) || \'\').trim())'))
  assert.ok(src10.includes('可换房项们.length > 0'), '仅存在有效可换房项时才渲染膨胀会话操作栏')
})

test('W3B-DF05：偷图库失效兜底项、提醒 mentions 展示、群友视频配额在途占位', () => {
  const src02 = readShard('02_state_config.js')
  const src20 = readShard('20_tab_group_persona.js')

  assert.ok(src20.includes('已失效/未加载 (${当前偷图库})'), '偷图库失效应补充显式兜底 option')
  assert.ok(src20.includes('const 当前偷图库 = String(p.stealPackId || \'\').trim()'))
  assert.ok(src20.includes('rm.mentions'), '定时提醒队列应展示 mentions')
  assert.ok(src20.includes('提醒点名.join('), '定时提醒应展示点名对象')

  assert.ok(src02.includes('画图.inFlightGuestVideoCount'), '02 应读取画图在途群友视频数')
  assert.ok(src02.includes('const 视频配额在途 = '), '02 应计算在途占位')
  assert.ok(src02.includes('const 视频配额真实剩余 = '), '02 应计算真实剩余可排队数')
  assert.ok(src20.includes('画图.inFlightGuestVideoCount'), '20 展示同步读取画图在途群友视频数')
  assert.ok(src20.includes('生成/排队中 ${视频配额在途数} 个'), '20 应展示生成/排队中在途占位')
  assert.ok(src20.includes('剩余可排 ${视频配额可排数}'), '20 应展示真实剩余可排队数')
})
