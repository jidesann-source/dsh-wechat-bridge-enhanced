// W3-B 深度审计修复单测：DF-01 ~ DF-05 前端控制台与瘦身客户端守卫。
// 不启动浏览器、不发送微信、不重启桌面端，仅做纯逻辑与源码/构建格式断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseAcpStatusSnapshot, 归一化HHMM, 是合法HHMM } from '../lib/assets/console/ui.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC_DIR = join(ROOT, 'lib', 'client_src')
const OUT_FILE = join(ROOT, 'lib', 'client.js')
const CONSOLE_DIR = join(ROOT, 'lib', 'assets', 'console')

const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8')

function listFilesRecursive(dir, filter = () => true) {
  const out = []
  const walk = (current) => {
    for (const ent of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile() && filter(full)) out.push(full)
    }
  }
  walk(dir)
  return out.sort()
}

function assertNoBomPureLf(buffer, label) {
  assert.ok(
    !(buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf),
    `${label} 不应含 UTF-8 BOM`,
  )
  assert.equal(buffer.includes(Buffer.from('\r\n')), false, `${label} 应为纯 LF（发现 CRLF）`)
  assert.equal(buffer.includes(Buffer.from('\r')), false, `${label} 应为纯 LF（发现孤立 CR）`)
}

test('W3B-格式：Web 控制台资产、瘦身 client_src 分片与 lib/client.js 均为 UTF-8 无 BOM + 纯 LF，且保留关键标记', () => {
  const consoleFiles = listFilesRecursive(CONSOLE_DIR, (full) => full.endsWith('.js'))
  assert.ok(consoleFiles.length >= 9, `控制台 JS 资产数量异常：${consoleFiles.length}`)
  for (const full of consoleFiles) {
    assertNoBomPureLf(readFileSync(full), relative(ROOT, full))
  }
  const shards = readdirSync(SRC_DIR).filter((name) => name.endsWith('.js')).sort()
  assert.equal(shards.length, 3, '瘦身设置页应仅保留 3 个分片')
  for (const name of shards) {
    assertNoBomPureLf(readFileSync(join(SRC_DIR, name)), `lib/client_src/${name}`)
  }
  assertNoBomPureLf(readFileSync(OUT_FILE), 'lib/client.js')
  const persona = readRepo('lib/assets/console/pages/personas.js')
  assert.ok(persona.includes('agy-extradirs-'), 'personas.js 必须保留 agy-extradirs- 标记')
})

test('W3B-DF04：parseAcpStatusSnapshot 对齐 agy_acp.getStatus() 真实结构并兼容旧字段', () => {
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
  const personas = readRepo('lib/assets/console/pages/personas.js')
  const store = readRepo('lib/assets/console/store.js')
  const capabilities = readRepo('lib/assets/console/pages/capabilities.js')

  assert.ok(personas.includes('CommaListInput'), '人设页应使用 CommaListInput')
  const extraStart = personas.indexOf('主人附目录')
  const extraBlock = personas.slice(extraStart, personas.indexOf('群聊自动纯沙箱', extraStart))
  assert.ok(extraBlock.includes('CommaListInput'), 'agyExtraDirs 应改用 CommaListInput 缓冲输入')
  assert.ok(extraBlock.includes('agyExtraDirs'), 'agyExtraDirs 字段接线不得丢失')
  assert.equal(extraBlock.includes('e.target.value.split'), false, 'agyExtraDirs 不应实时 split 吞尾逗号')

  assert.ok(personas.includes('const 人设键 = String(p._uid || p.id'), '人设卡片应使用稳定临时 _uid 作为键')
  assert.ok(personas.includes("'data-persona-card': 人设键"), '人设卡片 DOM 标记应带稳定 _uid')
  assert.ok(personas.includes("'data-persona-name': 人设键"), '人设名称输入框应带稳定 _uid')
  assert.ok(personas.includes('persona-extradirs-${人设键}'), '附目录 CommaListInput 标记应带稳定 _uid')
  assert.ok(personas.includes('_uid: `persona_'), '新增人设应分配临时 _uid')
  assert.ok(store.includes('补人设Uid'), 'store 加载人设应补齐稳定 _uid')
  const stripBlock = store.slice(store.indexOf('export function buildPendingConfig()'), store.indexOf('export const 构建待存配置'))
  assert.ok(stripBlock.includes('delete 副本._uid'), '构建待存配置提交保存前必须显式剥离 _uid')
  assert.ok(personas.includes('view.personaModelFocus'), '选择 __custom__ 应记录人设模型聚焦状态')
  assert.ok(personas.includes("if (值 === '__custom__')"), '人设自定义模型选项不应静默 return')
  assert.ok(personas.includes('输入.focus()'), '选择人设自定义模型应自动聚焦右侧输入框')
  assert.ok(personas.includes("{ id: '', label: '沿用全局反重力模型' }"), '沿用全局模型语义应保留')
  assert.ok(capabilities.includes('反重力模型输入.focus()'), '能力页反重力自定义模型应自动聚焦输入框')
})

test('W3B-DF02：控制台能力卡片、工作台导入/待审入口与 B 站二维码数据白名单', () => {
  const capabilities = readRepo('lib/assets/console/pages/capabilities.js')
  const store = readRepo('lib/assets/console/store.js')
  const workbench = readRepo('lib/assets/meme_workbench.html')

  assert.ok(capabilities.includes('说话与表情'), '能力页应保留「说话与表情」卡片')
  assert.ok(capabilities.includes('表情包原生发送与偷图策略'), '能力页应保留表情包与偷图卡片')
  assert.ok(capabilities.includes('视觉看图与语音听写'), '能力页应保留视觉看图卡片')
  assert.ok(capabilities.includes('画图与多模态底层参数'), '能力页应保留多模态底层参数折叠卡')
  assert.ok(capabilities.includes('B 站看片登录'), '能力页应保留 B 站看片登录折叠卡')
  assert.ok(capabilities.includes('待审池') && capabilities.includes('去工作台审核'), '原图库批量导入卡片应改为待审池引导入口')
  assert.ok(capabilities.includes("ctx.openWorkbench('pending')"), '待审池入口应直达工作台待审池')
  assert.equal(capabilities.includes('图库批量导入卡片'), false, '不再保留图库批量导入卡片')

  assert.ok(workbench.includes("const targetPack = state.activePackId === 'all' ? 'dsh-meme-user' : state.activePackId"), '工作台上传应选择有效目标图库')
  assert.ok(workbench.includes("apiPost('/memes/import-one', { packId: targetPack"), '工作台批量上传应消费目标图库 packId')
  assert.ok(workbench.includes("apiPost('/stolen-stickers/pending/approve'"), '工作台待审池应接收入待审图')
  assert.ok(workbench.includes("apiPost('/stolen-stickers/pending/reject'"), '工作台待审池应接入拒绝并拉黑')

  const whitelistLiteral = String.raw`/^data:image\/(?:svg\+xml|png|jpeg|webp);/i`
  assert.ok(store.includes(whitelistLiteral), 'store 存入 B 站二维码 state 前应做 data URL 白名单校验')
  assert.ok(capabilities.includes(whitelistLiteral), '能力页渲染 B 站二维码前应做 data URL 白名单校验')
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

test('W3B-DF03：记忆页受控时间、函数式编辑态、桶切换清空与群聊 fileKey 传递', () => {
  const memory = readRepo('lib/assets/console/pages/memory.js')
  const store = readRepo('lib/assets/console/store.js')

  assert.equal(memory.includes("value: 配置.大事件总结时间 || '23:50'"), false, '不得用 || 23:50 掩盖空串')
  assert.ok(memory.includes("const 总结时间原值 = 配置.大事件总结时间 == null ? '' : String(配置.大事件总结时间)"))
  assert.ok(memory.includes('value: 总结时间原值'), '总结时间应绑定原始受控值')
  assert.match(memory, /onBlur:\s*\(ev\) => \{/, '总结时间失焦应归一化')
  assert.ok(memory.includes('ui.normalizeHHMM(原值)'), '失焦应做全角冒号转半角与 HH:MM 归一化')
  assert.ok(memory.includes('ui.isValidHHMM(总结时间原值)'), '应提供即时格式合法性提示')
  assert.ok(memory.includes('格式不对，请填 HH:MM（00:00~23:59）'))

  assert.ok(memory.includes('if (view.editCard) view.editCard = { ...view.editCard, ...补丁 }'), '人物卡编辑态应以最新 view.editCard 合并更新')
  assert.ok(memory.includes('const 当前 = view.editCard'), '保存时应读取当前编辑态而非旧闭包')
  const bucketResetBlock = memory.slice(memory.indexOf('if (有效 !== view.bucket) {'), memory.indexOf('const 卡列 = 取人物卡列'))
  assert.ok(bucketResetBlock.includes('view.editCard = null'), '有效记忆桶切换/失效应兜底清空编辑卡')
  const bucketClickBlock = memory.slice(memory.indexOf('view.bucket = b.id'), memory.indexOf('if (typeof ctx.refresh === \'function\') ctx.refresh()', memory.indexOf('view.bucket = b.id')))
  assert.ok(bucketClickBlock.includes('view.editCard = null'), '手动切桶也应清空编辑卡')
  assert.ok(memory.includes("store.deleteDigestDate(g.name, 段.date, g.fileKey || '')"), '大事件删除应按群 fileKey 对齐')
  assert.ok(store.includes('export async function deleteDigestDate(group, date, fileKey = \'\')'), 'store 删除大事件应接收 fileKey')
  assert.ok(store.includes('{ action: \'delete_date\', group, fileKey, date }'), '删除大事件请求体应透传 fileKey')
})

test('W3B-DF04：总览/多模态共用 ACP 解析、Token 日期与零柱条、膨胀会话操作栏守卫', () => {
  const ui = readRepo('lib/assets/console/ui.js')
  const overview = readRepo('lib/assets/console/pages/overview.js')
  const capabilities = readRepo('lib/assets/console/pages/capabilities.js')

  assert.ok(ui.includes('export function parseAcpStatusSnapshot(acp)'))
  assert.ok(overview.includes('ui.parseAcpStatusSnapshot(反重.acp)'), '总览应复用共享 ACP 解析器')
  assert.ok(capabilities.includes('parseAcpStatusSnapshot(cur反重.acp)'), '多模态页应复用共享 ACP 解析器')
  assert.equal(overview.includes('const 活数 ='), false, '总览不应保留重复 ACP 解析逻辑')
  assert.equal(capabilities.includes('const asWorker ='), false, '多模态页不应保留重复 ACP 解析逻辑')
  assert.ok(overview.includes('/^\\d{4}-\\d{2}-\\d{2}$/'), 'Token 看板应过滤校验日期键')
  assert.ok(overview.includes('v.tokens === 0 ? 0 :'), '零 Token 日柱条宽度应为 0%')
  assert.ok(overview.includes("可换房项们: 膨胀会话.filter((x) => String((x && x.聊天) || '').trim())"))
  assert.ok(overview.includes('可换房项们.length > 0'), '仅存在有效可换房项时才渲染膨胀会话操作栏')
})

test('W3B-DF05：偷图库失效兜底项、提醒 mentions 展示、群友视频配额在途占位', () => {
  const personas = readRepo('lib/assets/console/pages/personas.js')
  const overview = readRepo('lib/assets/console/pages/overview.js')
  const capabilities = readRepo('lib/assets/console/pages/capabilities.js')

  assert.ok(personas.includes('已失效/未加载 (${偷图当前})'), '偷图库失效应补充显式兜底 option')
  assert.ok(personas.includes("const 偷图当前 = String(p.stealPackId || '').trim()"))
  assert.ok(overview.includes('rm.mentions'), '定时提醒队列应展示 mentions')
  assert.ok(overview.includes('提醒点名.join('), '定时提醒应展示点名对象')

  assert.ok(capabilities.includes('画图.inFlightGuestVideoCount'), '能力页应读取画图在途群友视频数')
  assert.ok(capabilities.includes('const 视频配额在途数 = '), '能力页应计算在途占位')
  assert.ok(capabilities.includes('const 视频配额剩余 = '), '能力页应计算剩余可排队数')
  assert.ok(capabilities.includes('生成/排队中 ${视频配额在途数} 个'), '能力页应展示生成/排队中在途占位')
  assert.ok(capabilities.includes('剩余可排 ${视频配额可排数}'), '能力页应展示真实剩余可排队数')
})
