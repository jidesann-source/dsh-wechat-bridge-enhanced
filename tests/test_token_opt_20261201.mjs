// 2026-12-01 省钱与稳定性改造回归（发行仓版，纯逻辑 + 源码断言，不连微信）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// 架构拆分后静态源码 = host.js + lib/host/**/*.js（按路径排序拼接）
function 读宿主全部源码() {
  const 文件表 = [fileURLToPath(new URL('../lib/host.js', import.meta.url))]
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile() && ent.name.endsWith('.js')) 文件表.push(full)
    }
  }
  walk(fileURLToPath(new URL('../lib/host', import.meta.url)))
  文件表.sort((a, b) => a.replace(/\\/g, '/').localeCompare(b.replace(/\\/g, '/')))
  return 文件表.map((f) => readFileSync(f, 'utf8')).join('\n')
}


const {
  shouldAutoRotateSession,
  nextRotationTurn,
  recordRotationProgress,
  recordContextPressure,
  readRotationProgress,
  selectStartupRotations,
  markSessionRotated,
  stripUnknownToolsFromError,
  lockGroupToolAllowlist,
  GROUP_SLIM_TOOLS,
  BRIDGE_PROTOCOL_PROMPT,
  BRIDGE_PROTOCOL_COMPACT_ANCHOR,
  buildBridgeProtocolPrompt,
  buildAgySystemPrompt,
  composeBootContextWithBudget,
  hasSubstantiveProfileInfo,
  normalizeConfig,
  parseWxSayNicknameArg,
} = await import(new URL('../lib/host_logic.js', import.meta.url).href)
const { resolveVisionKeys } = await import(new URL('../lib/vision.js', import.meta.url).href)

const T0 = 1_800_000_000_000
const 基础 = { autoRotate: true, lastTurnOk: true, now: T0, cooldownMs: 5 * 60_000 }

test('双阈值：群 50 / 私聊 70 / Context 60000，任一达标即换', () => {
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, turnCount: 49, contextTokens: 59_999 }).shouldRotate, false)
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, turnCount: 50, contextTokens: 1 }).shouldRotate, true)
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: false, turnCount: 69, contextTokens: 1 }).shouldRotate, false)
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: false, turnCount: 70, contextTokens: 1 }).shouldRotate, true)

  const byCtx = shouldAutoRotateSession({ ...基础, isGroup: true, turnCount: 3, contextTokens: 60_000 })
  assert.equal(byCtx.shouldRotate, true)
  assert.equal(byCtx.reason, 'context_exceeded')
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, turnCount: 3, contextTokens: 59_999 }).shouldRotate, false)

  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, groupThreshold: 0, contextThreshold: 0, turnCount: 999, contextTokens: 999_999 }).shouldRotate, false)
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, groupThreshold: 0, contextThreshold: 60_000, turnCount: 999, contextTokens: 60_000 }).shouldRotate, true)
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, turnCount: 60, lastRotatedAt: T0 - 60_000 }).reason, 'cooldown')
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, turnCount: 60, lastTurnOk: false }).shouldRotate, false)
  assert.equal(shouldAutoRotateSession({ ...基础, isGroup: true, turnCount: 60, autoRotate: false }).shouldRotate, false)
})

test('漏轮换回归：99 轮 / 95K context 的静默会话在启动补检时无需新事件也会被选中', () => {
  let 状态 = recordRotationProgress({ sessions: {} }, 'silent-session', { turn: 99, contextTokens: 95_203, now: T0 - 60 * 60_000 })
  const 待换 = selectStartupRotations([
    { key: 'silent-session', chat: '示例群A', isGroup: true, groupThreshold: 50, privateThreshold: 70, contextThreshold: 60_000 },
  ], 状态, { now: T0 })
  assert.equal(待换.length, 1)
  assert.equal(待换[0].reason, 'reached_threshold')
  assert.equal(待换[0].contextTokens, 95_203)

  const 只超上下文 = recordRotationProgress({ sessions: {} }, 'ctx-only', { turn: 8, contextTokens: 61_000, now: T0 })
  const 待换2 = selectStartupRotations([
    { key: 'ctx-only', chat: '示例群B', isGroup: false, groupThreshold: 50, privateThreshold: 70, contextThreshold: 60_000 },
  ], 只超上下文, { now: T0 })
  assert.equal(待换2.length, 1)
  assert.equal(待换2[0].reason, 'context_exceeded')

  状态 = markSessionRotated(状态, 'silent-session', T0)
  assert.equal(readRotationProgress(状态, 'silent-session').turns, 0)
  assert.equal(selectStartupRotations([
    { key: 'silent-session', chat: '示例群A', isGroup: true, groupThreshold: 50, contextThreshold: 60_000 },
  ], 状态, { now: T0 + 1000 }).length, 0)
})

test('计数不回退：事件 turn 缺失只在旧值 +1，context 只记峰值', () => {
  assert.equal(nextRotationTurn(0, 0), 1)
  assert.equal(nextRotationTurn(99, 0), 100)
  assert.equal(nextRotationTurn(99, 99), 99)
  assert.equal(nextRotationTurn(99, 120), 120)
  assert.equal(nextRotationTurn(120, 99), 120)
  let 状态 = recordRotationProgress({ sessions: {} }, 'k', { turn: 30, contextTokens: 10_000, now: T0 })
  assert.equal(readRotationProgress(recordContextPressure(状态, 'k', 5_000, T0 + 1), 'k').contextTokens, 10_000)
  assert.equal(readRotationProgress(recordContextPressure(状态, 'k', 66_000, T0 + 2), 'k').contextTokens, 66_000)
})

test('tools.restrict 未知工具：只剔除未知项重试，绝不返回全量；会话期名单锁定', () => {
  const 初始 = ['wx_say', 'send_meme', 'ghost_tool']
  const 第一次 = stripUnknownToolsFromError(初始, new Error('unknown global tools "ghost_tool"; known tools: wx_say, send_meme'))
  assert.deepEqual(第一次.allow, ['wx_say', 'send_meme'])
  assert.deepEqual(第一次.removed, ['ghost_tool'])
  assert.deepEqual(stripUnknownToolsFromError(初始, new Error('unknown tool "other_tool"')).allow, 初始)
  const 继承未知 = stripUnknownToolsFromError(['wx_say', 'read_image', 'web_search'], new Error('unknown inherited tools "read_image","web_search"'))
  assert.deepEqual(继承未知.allow, ['wx_say'])
  assert.deepEqual(继承未知.removed, ['read_image', 'web_search'])
  assert.deepEqual(lockGroupToolAllowlist(['wx_say', 'send_meme'], [...GROUP_SLIM_TOOLS]), ['wx_say', 'send_meme'])
  assert.deepEqual(lockGroupToolAllowlist(['wx_say', 'send_meme'], ['wx_say', 'read_image']), ['wx_say', 'send_meme'])
  assert.deepEqual(lockGroupToolAllowlist(null, ['wx_say']), ['wx_say'])
})

test('视觉密钥：环境变量优先、注册表兜底、配置空值优雅降级（假占位符）', { skip: 'resolveVisionKeys 已随视觉直连移除（现改用反重力 agy + DSH 宿主账号通道）而退役' }, () => {
  const 主 = resolveVisionKeys(
    { 视觉密钥: 'sk-config-placeholder', 视觉密钥环境变量: 'DSH_WECHAT_VISION_API_KEY' },
    { env: { DSH_WECHAT_VISION_API_KEY: 'sk-env-placeholder' }, userEnv: () => '', 鲸: { 主: '', 备: '' } },
  )
  assert.equal(主.主, 'sk-env-placeholder')
  const 注册表 = resolveVisionKeys(
    { 视觉密钥: '', 视觉密钥环境变量: 'DSH_WECHAT_VISION_API_KEY' },
    { env: {}, userEnv: (n) => (n === 'DSH_WECHAT_VISION_API_KEY' ? 'sk-registry-placeholder' : ''), 鲸: { 主: '', 备: '' } },
  )
  assert.equal(注册表.主, 'sk-registry-placeholder')
  const 引用 = resolveVisionKeys(
    { 视觉密钥: '${CUSTOM_VISION_KEY}' },
    { env: { CUSTOM_VISION_KEY: 'sk-ref-placeholder' }, userEnv: () => '', 鲸: { 主: '', 备: '' } },
  )
  assert.equal(引用.主, 'sk-ref-placeholder')
  assert.deepEqual(
    resolveVisionKeys({ 视觉密钥: '', 视觉备用密钥: '' }, { env: {}, userEnv: () => '', 鲸: { 主: '', 备: '' } }),
    { 主: '', 备: '' },
  )
})

const 蒸馏脚本 = fileURLToPath(new URL('../scripts/distill-diary.mjs', import.meta.url))
test('日记蒸馏：显式关思考 + 采样上限 4000', { skip: existsSync(蒸馏脚本) ? false : '发行仓未随包携带 distill-diary.mjs' }, () => {
  const src = readFileSync(蒸馏脚本, 'utf8')
  assert.match(src, /thinking:\s*\{\s*type:\s*'disabled'\s*\}/)
  assert.match(src, /sampleDiaryLines\(raw,\s*4000\)/)
  assert.doesNotMatch(src, /7000/)
})

test('OPT-2-07：25 轮紧凑锚点 <= 完整协议 35%，且保留主人显示名/微信昵称极简提示', () => {
  const full = buildBridgeProtocolPrompt()
  assert.equal(full, BRIDGE_PROTOCOL_PROMPT)
  const compact = buildBridgeProtocolPrompt({ compact: true })
  assert.equal(compact, BRIDGE_PROTOCOL_COMPACT_ANCHOR)
  assert.ok(compact.length >= 130 && compact.length <= 180, `紧凑锚点长度异常：${compact.length}`)
  assert.ok(compact.length <= full.length * 0.35, `紧凑锚点过长：${compact.length}/${full.length}`)
  assert.match(compact, /wx_say/)
  assert.match(compact, /wx_meme/)
  assert.match(compact, /\[已回\]/)
  assert.match(compact, /\[不回\]/)
  assert.match(compact, /绝不泄露/)

  const named = buildBridgeProtocolPrompt({
    compact: true,
    masterDisplayName: '示例主人',
    selfAccountName: '桥接号',
  })
  assert.match(named, /示例主人/)
  assert.match(named, /桥接号/)
  assert.ok(named.length <= full.length * 0.35, `带名紧凑锚点过长：${named.length}`)

  // 向后兼容：仅传主人显示名仍以完整协议开头
  const withMaster = buildBridgeProtocolPrompt({ masterDisplayName: '示例主人' })
  assert.ok(withMaster.startsWith(BRIDGE_PROTOCOL_PROMPT))
  assert.match(withMaster, /当前主人显示名：示例主人/)
})

test('OPT-2-07：仅按会话稳定维度裁剪（私聊/功能开关），主人与外人规则双身份保留', () => {
  const privatePrompt = buildBridgeProtocolPrompt({ isGroup: false })
  assert.doesNotMatch(privatePrompt, /wx_profile/)
  assert.doesNotMatch(privatePrompt, /mention=/)
  assert.doesNotMatch(privatePrompt, /别人互@/)
  assert.match(privatePrompt, /唯一主人/)
  assert.match(privatePrompt, /外人/)
  assert.match(privatePrompt, /wx_sticker/)
  assert.match(privatePrompt, /wx_draw/)
  assert.match(privatePrompt, /wx_remind/)

  const noMeme = buildBridgeProtocolPrompt({ memeEnabled: false })
  assert.doesNotMatch(noMeme, /wx_meme/)
  assert.match(noMeme, /wx_say/)
  const noSteal = buildBridgeProtocolPrompt({ stealEnabled: false })
  assert.doesNotMatch(noSteal, /wx_sticker/)
  const noDraw = buildBridgeProtocolPrompt({ drawEnabled: false })
  assert.doesNotMatch(noDraw, /wx_draw/)
  const noRemind = buildBridgeProtocolPrompt({ remindEnabled: false })
  assert.doesNotMatch(noRemind, /wx_remind/)

  const agyPrivate = buildAgySystemPrompt({
    agentsMd: '甲'.repeat(130),
    isGroup: false,
    enabledTools: ['wx_say'],
  })
  assert.doesNotMatch(agyPrivate, /wx_profile/)
  assert.match(agyPrivate, /\[微信桥运行协议\]/)

  const agyNoDraw = buildAgySystemPrompt({
    agentsMd: '甲'.repeat(130),
    isGroup: true,
    enabledTools: ['wx_say'],
    drawEnabled: false,
  })
  assert.doesNotMatch(agyNoDraw, /wx_draw/)
  assert.match(agyNoDraw, /wx_profile/)
})

test('OPT-2-09：首轮记忆预算严格不超限，停机近况优先并跳重复对话交接', () => {
  const r1 = composeBootContextWithBudget({
    missedSummary: '停机近况A',
    dialogHandoff: '旧对话B',
    groupExcerpt: '群聊摘要C',
    maxChars: 100,
  })
  assert.ok(r1.text.length <= 100)
  assert.match(r1.text, /停机近况A/)
  assert.doesNotMatch(r1.text, /旧对话B/)
  assert.equal(r1.parts.dialogHandoff, '')
  assert.match(r1.text, /群聊摘要C/)
  assert.equal(r1.text, [r1.parts.missedSummary, r1.parts.groupExcerpt].filter(Boolean).join('\n\n'))

  const huge = composeBootContextWithBudget({
    missedSummary: '甲'.repeat(200),
    dialogHandoff: '乙'.repeat(200),
    groupExcerpt: '丙'.repeat(200),
    maxChars: 50,
  })
  assert.equal(huge.text.length, 50)
  assert.equal(huge.parts.missedSummary.length, 50)
  assert.equal(huge.parts.dialogHandoff, '')
  assert.equal(huge.parts.groupExcerpt, '')

  const noMissed = composeBootContextWithBudget({
    missedSummary: '',
    dialogHandoff: '旧对话D',
    groupExcerpt: '群聊摘要E',
    maxChars: 100,
  })
  assert.ok(noMissed.text.length <= 100)
  assert.match(noMissed.text, /旧对话D/)
  assert.match(noMissed.text, /群聊摘要E/)
  assert.equal(noMissed.parts.missedSummary, '')

  const empty = composeBootContextWithBudget({ maxChars: 10 })
  assert.deepEqual(empty, {
    text: '',
    parts: { missedSummary: '', dialogHandoff: '', groupExcerpt: '' },
  })
})

test('OPT-2-09 / F5-04 / F1-10：空壳画像过滤、开关 false 归一化与删外号边界', () => {
  assert.equal(hasSubstantiveProfileInfo(null), false)
  assert.equal(
    hasSubstantiveProfileInfo({ name: '路人甲', tags: [], note: '', nicknames: [], mood: 'normal' }),
    false,
  )
  assert.equal(hasSubstantiveProfileInfo({ name: '路人甲', tags: ['爱发猫图'] }), true)
  assert.equal(hasSubstantiveProfileInfo({ name: '路人甲', summary: '夜猫子' }), true)
  assert.equal(hasSubstantiveProfileInfo({ name: '路人甲', note: '最近在找工作' }), true)
  assert.equal(hasSubstantiveProfileInfo({ name: '路人甲', nicknames: ['橘子'] }), true)
  assert.equal(
    hasSubstantiveProfileInfo({ name: '路人甲', mood: 'annoyed', moodReason: '被冒犯', moodAt: Date.now() }),
    true,
  )
  assert.equal(
    hasSubstantiveProfileInfo({ name: '路人甲', mood: 'cold', moodReason: '恶意辱骂', moodAt: Date.now() }),
    true,
  )

  const def = { 反重力看图: true }
  assert.equal(normalizeConfig({}, def).反重力看图, true)
  assert.equal(normalizeConfig({ 反重力看图: false }, def).反重力看图, false)
  // 与其余默认开开关同口径：只有明确 false 才关，字符串 'false' 不误关。
  assert.equal(normalizeConfig({ 反重力看图: 'false' }, def).反重力看图, true)
  assert.equal(normalizeConfig({ 反重力看图: 0 }, def).反重力看图, true)

  assert.deepEqual(parseWxSayNicknameArg('删:张三->原名'), [
    { action: 'clear', target: '张三', nickname: '' },
  ])
  assert.deepEqual(parseWxSayNicknameArg('删:张三=>'), [
    { action: 'clear', target: '张三', nickname: '' },
  ])
  assert.deepEqual(parseWxSayNicknameArg('清:张三→空'), [
    { action: 'clear', target: '张三', nickname: '' },
  ])
  // 含特殊符号微信名不因非占位后缀被误截断
  assert.deepEqual(parseWxSayNicknameArg('删:A->B'), [
    { action: 'clear', target: 'A->B', nickname: '' },
  ])
  assert.deepEqual(parseWxSayNicknameArg('删:A=B'), [
    { action: 'clear', target: 'A=B', nickname: '' },
  ])
  // 标准多指令拆分保持
  assert.deepEqual(parseWxSayNicknameArg('删:张三；Less -> 老莱'), [
    { action: 'clear', target: '张三', nickname: '' },
    { action: 'set', target: 'Less', nickname: '老莱' },
  ])
})

test('OPT-2-08：7 个 wx_* 工具 Schema 预算上限防膨胀，轻推 limit=4', () => {
  const host源码 = 读宿主全部源码()
  const budgets = {
    wx_say: 720,
    wx_meme: 810,
    wx_sticker: 750,
    wx_draw: 1370,
    wx_read_article: 770,
    wx_remind: 930,
    wx_profile: 290,
  }
  let total = 0
  for (const [name, budget] of Object.entries(budgets)) {
    const start = host源码.indexOf(`name: '${name}'`)
    const outIdx = start >= 0 ? host源码.indexOf('output:', start) : -1
    assert.ok(start >= 0 && outIdx > start, `未找到 ${name} 工具定义`)
    const block = host源码.slice(start, outIdx)
    assert.ok(block.trim().length > 0)
    assert.ok(block.length <= budget, `${name} Schema 膨胀：${block.length} > ${budget}`)
    total += block.length
  }
  assert.ok(total <= 5550, `7 个工具 Schema 总字符数膨胀：${total} > 5550`)

  // 关键安全/必填说明不得被瘦身删掉
  const 定义 = (name) => {
    const start = host源码.indexOf(`name: '${name}'`)
    return host源码.slice(start, host源码.indexOf('output:', start))
  }
  assert.match(定义('wx_draw'), /禁本地路径|严禁本地路径/)
  assert.match(定义('wx_draw'), /required: \['prompt'\]/)
  assert.match(定义('wx_sticker'), /必填/)
  assert.match(定义('wx_sticker'), /禁文件路径/)
  assert.match(定义('wx_remind'), /必填/)
  assert.match(定义('wx_say'), /set_nickname/)

  // 表情包轻推候选上限与注释一致：limit: 4
  assert.match(host源码, /pickMemeNudgeCandidates\(文字, 轻推表情, \{\s*limit: 4,/)
  assert.doesNotMatch(host源码, /pickMemeNudgeCandidates\(文字, 轻推表情, \{\s*limit: 8,/)
})
