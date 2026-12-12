// 2026-12-01 省钱与稳定性改造回归（发行仓版，纯逻辑 + 源码断言，不连微信）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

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
