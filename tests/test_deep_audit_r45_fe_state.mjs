// R4-12 ~ R4-17 深度审计修复：Web 控制台状态/并发守卫与瘦身构建产物守卫。
// 不启动浏览器、不发送微信、不重启桌面端，仅做纯源码/构建格式静态断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildClientSource, OUT_FILE, SRC_DIR } from '../scripts/build-client.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUILD_SCRIPT = join(ROOT, 'scripts', 'build-client.mjs')
const STORE_PATH = join(ROOT, 'lib', 'assets', 'console', 'store.js')
const APP_PATH = join(ROOT, 'lib', 'assets', 'console', 'app.js')
const OPS_PATH = join(ROOT, 'lib', 'assets', 'console', 'pages', 'ops.js')
const readState = () => readFileSync(STORE_PATH, 'utf8')
const readApp = () => readFileSync(APP_PATH, 'utf8')
const readOps = () => readFileSync(OPS_PATH, 'utf8')
const readBuilt = () => readFileSync(OUT_FILE, 'utf8')

function assertNoBomPureLf(buffer, label) {
  assert.ok(
    !(buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf),
    `${label} 不应含 UTF-8 BOM`,
  )
  assert.equal(buffer.includes(Buffer.from('\r\n')), false, `${label} 应为纯 LF（发现 CRLF）`)
  assert.equal(buffer.includes(Buffer.from('\r')), false, `${label} 应为纯 LF（发现孤立 CR）`)
}

function blockBetween(text, startMarker, endMarker) {
  const a = text.indexOf(startMarker)
  assert.ok(a >= 0, `缺少标记 ${startMarker}`)
  const b = text.indexOf(endMarker, a + startMarker.length)
  assert.ok(b > a, `缺少结束标记 ${endMarker}`)
  return text.slice(a, b)
}

test('R45-FE-格式：store.js / app.js / pages/ops.js 与 lib/client.js 保持无 BOM 纯 LF 且构建同步', () => {
  assertNoBomPureLf(readFileSync(STORE_PATH), 'lib/assets/console/store.js')
  assertNoBomPureLf(readFileSync(APP_PATH), 'lib/assets/console/app.js')
  assertNoBomPureLf(readFileSync(OPS_PATH), 'lib/assets/console/pages/ops.js')
  assertNoBomPureLf(readFileSync(OUT_FILE), 'lib/client.js')
  const stdout = execFileSync(process.execPath, [BUILD_SCRIPT, '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.match(stdout, /OK/)
  const { code, sha256 } = buildClientSource()
  const onDisk = readFileSync(OUT_FILE)
  assert.equal(createHash('sha256').update(onDisk).digest('hex'), sha256)
  assert.equal(onDisk.toString('utf8'), code)
})

test('R45-FE 既有字面守卫：FE-06 日志过滤防抖、FE-09 调试倒计时锚点保留', () => {
  const state = readState()
  const app = readApp()
  const ops = readOps()
  const filterBlock = blockBetween(state, 'export function setLogFilter', 'export async function refreshLogs')
  assert.doesNotMatch(filterBlock, /fetchLogs\(/, '改日志过滤内不得直接调查日志')
  assert.match(filterBlock, /首次延迟 = 250/)
  assert.match(filterBlock, /文本变化/)
  assert.match(filterBlock, /scheduleLogPoll\(首次延迟/)

  const pollBlock = blockBetween(state, 'async function pollLogsOnce()', 'function 清理日志轮询定时器()')
  assert.match(pollBlock, /日志在途ref\.current/)
  assert.match(pollBlock, /日志待补查ref\.current/)
  assert.equal(state.includes('React.useEffect'), false, 'Web 控制台 store 不应残留 React useEffect')

  const timerBlock = blockBetween(state, 'function 刷新调试派生(now = Date.now())', 'export function getDebugCountdown')
  assert.match(timerBlock, /const 调试剩余秒 = 调试截止 > 0/)
  assert.match(timerBlock, /Math\.max\(0, Math\.ceil\(\(调试截止 - now\) \/ 1000\)\)/)
  const syncBlock = blockBetween(app, 'function syncDebugTimer()', '// ---------- 侧栏抽屉')
  assert.match(syncBlock, /s\.tab === 'ops' && s\.debugActive/)
  assert.match(syncBlock, /setInterval\(/)
  assert.match(syncBlock, /, 1000\)/)
  assert.match(ops, /store\.getDebugCountdown\(/)
})

test('R4-12：状态待补拉、写操作失效旧轮询与编辑代际保护存/停', () => {
  const state = readState()
  assert.match(state, /const 状态待补拉ref = mkRef\(false\)/)
  assert.match(state, /const 编辑代际ref = mkRef\(0\)/)
  const pullBlock = blockBetween(state, 'export async function loadState(opts = {}) {', 'function 清理状态轮询定时器()')
  assert.match(pullBlock, /const 强制 = Boolean\(opts && opts\.force\)/)
  assert.match(pullBlock, /if \(强制\) 状态待补拉ref\.current = true/)
  assert.match(pullBlock, /状态在途ref\.current = true/)
  assert.match(pullBlock, /状态在途ref\.current = false/)
  assert.match(pullBlock, /if \(状态待补拉ref\.current && !卸载ref\.current\)/)
  assert.match(pullBlock, /void loadState\(\{ force: true \}\)/)

  const changeBlock = blockBetween(state, 'export function markDirty(patch) {', 'export function buildPendingConfig()')
  assert.match(changeBlock, /编辑代际ref\.current \+= 1/)
  assert.match(changeBlock, /非令牌脏ref\.current = true/)
  const tokenSetterBlock = blockBetween(state, 'export function setTokenValue(v) {', 'export function setTokenClearRequest(v) {')
  assert.match(tokenSetterBlock, /编辑代际ref\.current \+= 1/)
  assert.match(tokenSetterBlock, /const 此前为空且无清空请求 = !令牌新值ref\.current && !令牌清空请求ref\.current/)
  assert.match(tokenSetterBlock, /if \(!此前为空且无清空请求 && !非令牌脏ref\.current\) 设脏2\(false\)/)

  const saveBlock = blockBetween(state, 'export async function saveConfig() {', 'export async function discardDraft()')
  assert.match(saveBlock, /const 保存前代际 = 编辑代际ref\.current/)
  assert.match(saveBlock, /if \(保存前代际 === 编辑代际ref\.current\)/)
  assert.match(saveBlock, /normalizeRemoteState\(r, 旧人设\)/)
  const stopBlock = blockBetween(state, 'export async function stopBridge() {', 'export async function testSend() {')
  assert.match(stopBlock, /const 保存前代际 = 编辑代际ref\.current/)
  assert.match(stopBlock, /if \(保存前代际 === 编辑代际ref\.current\)/)
  assert.match(stopBlock, /normalizeRemoteState\(s, 旧人设\)/)
  assert.match(stopBlock, /state\.formResetCounter \+= 1/)

  for (const fn of ['rotateSession', 'switchPersona', 'cancelReminder']) {
    const marker = `export async function ${fn}`
    const idx = state.indexOf(marker)
    assert.ok(idx >= 0, `缺少 ${fn}`)
    const snippet = state.slice(idx, idx + 3200)
    assert.match(snippet, /状态代际ref\.current \+= 1/, `${fn} 更新态前应递增状态代际`)
  }
  const drawHelper = blockBetween(state, 'async function 画图动作(', 'export function detectDrawStatus()')
  assert.match(drawHelper, /状态代际ref\.current \+= 1/, '画图动作更新态前应递增状态代际')
  for (const fn of ['detectDrawStatus', 'resumeDrawQueue', 'clearDrawQueue', 'launchDrawBrowser', 'focusDrawWindow', 'parkDrawWindow']) {
    const marker = `export function ${fn}`
    const idx = state.indexOf(marker)
    assert.ok(idx >= 0, `缺少 ${fn}`)
    const snippet = state.slice(idx, idx + 260)
    assert.match(snippet, /画图动作\(/, `${fn} 应复用带状态代际守卫的画图动作`)
  }
  const debugBlock = blockBetween(state, 'export async function setLogLevel(input, extra) {', 'export async function buildDiagnostic(')
  assert.match(debugBlock, /状态代际ref\.current \+= 1/)
})

test('R4-13：运维日志过滤切换撞锁时置待补查并在释放锁后补发最新查询', () => {
  const state = readState()
  assert.match(state, /const 日志待补查ref = mkRef\(false\)/)
  assert.match(state, /let 日志拉一次ref = null/)
  const pollBlock = blockBetween(state, 'async function pollLogsOnce()', 'function 清理日志轮询定时器()')
  assert.match(pollBlock, /if \(日志在途ref\.current\) \{/)
  assert.match(pollBlock, /日志待补查ref\.current = true/)
  assert.match(pollBlock, /日志在途ref\.current = false/)
  assert.match(pollBlock, /if \(日志待补查ref\.current && !卸载ref\.current\)/)
  assert.match(pollBlock, /日志待补查ref\.current = false/)
  assert.match(pollBlock, /const 最新拉一次 = 日志拉一次ref/)
  assert.match(pollBlock, /setTimeout\(\(\) => \{ void 最新拉一次\(\) \}, 0\)/)
  assert.match(state, /日志拉一次ref = pollLogsOnce/)
})

test('R4-14：B 站扫码异步代际校验与脱敏配置/反重力额度写入不丢人设 _uid', () => {
  const state = readState()
  const biliBlock = blockBetween(state, 'export async function startBiliQr() {', 'export function stopBiliQr()')
  assert.match(biliBlock, /停bili轮询\(\)\n\s+const gen = bili代际ref\.current/)
  assert.match(biliBlock, /await apiPost\('\/bili\/qr-start', \{\}\)/)
  assert.match(biliBlock, /if \(卸载ref\.current \|\| gen !== bili代际ref\.current\) return/)
  assert.match(biliBlock, /biliPollTimer = setTimeout\(跑轮询, 2000\)/)

  const importSafe = blockBetween(state, 'export async function importSafeConfig(rawInput) {', 'export async function fetchDigests()')
  assert.match(importSafe, /if \(!parsed \|\| typeof parsed !== 'object' \|\| Array\.isArray\(parsed\)\)/)
  assert.match(importSafe, /normalizeRemoteState\(r, 旧人设\)/)
  assert.doesNotMatch(importSafe, /state\.data = r(?![a-zA-Z])/)

  const refreshAgy = blockBetween(state, 'export async function refreshAgyQuota() {', 'async function 画图动作(')
  assert.match(refreshAgy, /normalizeRemoteState\(目标, 旧人设\)/)
  assert.match(refreshAgy, /const 旧人设 = state\.data && state\.data\.配置 \? state\.data\.配置\.人设列表 : \[\]/)
})

test('R4-15：校验配置可保存补绑定 trim/唯一、人设必填/唯一与批处理时间窗口约束', () => {
  const state = readState()
  const validateBlock = blockBetween(state, 'export function validateConfig(cfg) {', 'export async function saveConfig() {')
  assert.match(validateBlock, /\.trim\(\)/)
  assert.match(validateBlock, /已见聊天/)
  assert.match(validateBlock, /重复聊天/)
  assert.match(validateBlock, /querySelectorAll\('input\[list="wx-chat-names"\]'\)/)
  assert.match(validateBlock, /\.focus\(\)/)

  assert.match(validateBlock, /const 人设列 = Array\.isArray\(cfg\.人设列表\) \? cfg\.人设列表 : \[\]/)
  assert.match(validateBlock, /if \(人设列\.length\)/)
  for (const field of ['id', 'name', 'workspaceId']) {
    assert.match(validateBlock, new RegExp(`if \\(!${field}\\) 缺项\\.push\\('${field}'\\)`))
  }
  assert.match(validateBlock, /已见id/)
  assert.match(validateBlock, /重id/)
  assert.match(validateBlock, /setTab\('personas'\)/)

  assert.match(validateBlock, /批最短 > 0 && 批最长 > 0 && 批最短 > 批最长/)
  assert.match(validateBlock, /批静默 > 0 && 批最长 > 0 && 批静默 > 批最长/)
  assert.match(validateBlock, /批最长 > 0 && 批过期 > 0 && 批最长 > 批过期/)
})

test('R4-16：链路代际保护、查更新 finally 与写动作并发防线', () => {
  const state = readState()
  assert.match(state, /const 链路代际ref = mkRef\(0\)/)

  const chainBlock = blockBetween(state, 'export async function fetchTrace(traceId) {', 'export function exitTrace() {')
  assert.match(chainBlock, /const 代 = \+\+链路代际ref\.current/)
  assert.match(chainBlock, /if \(卸载ref\.current \|\| 代 !== 链路代际ref\.current\) return d/)
  const exitBlock = blockBetween(state, 'export function exitTrace() {', 'export async function setLogLevel(')
  assert.match(exitBlock, /链路代际ref\.current \+= 1/)

  const updateBlock = blockBetween(state, 'export async function checkUpdate() {', 'export async function testLlm() {')
  assert.match(updateBlock, /try \{/)
  assert.match(updateBlock, /finally \{\n\s+state\.updateChecking = false/)

  assert.equal(state.includes('未标代际ref'), false, '废弃的未标代际ref 应已移除')
  assert.equal(state.includes('处理批量导入'), false, '旧批量导入前端守卫应已迁往工作台')
})

test('R4-17：倒计时到期不回退旧剩余秒，拖拽/失焦复位选字中并清理定时器', () => {
  const state = readState()
  const app = readApp()
  const ops = readOps()
  const timerBlock = blockBetween(state, 'function 刷新调试派生(now = Date.now())', 'export function getDebugCountdown')
  assert.match(timerBlock, /const 调试剩余秒 = 调试截止 > 0/)
  assert.match(timerBlock, /Math\.max\(0, Math\.ceil\(\(调试截止 - now\) \/ 1000\)\)/)
  const countdownBlock = blockBetween(state, 'export function getDebugCountdown', 'export function tickDebugClock')
  assert.match(countdownBlock, /进行中: 调试截止 > now \|\| 调试剩余秒 > 0/)

  const mouseFull = blockBetween(app, 'let 松开定时器 = null', '// ---------- 事件绑定 ----------')
  assert.match(mouseFull, /clearTimeout\(松开定时器\)/)
  assert.match(mouseFull, /store\.setSelecting\(false\)/)
  assert.match(app, /window\.addEventListener\('blur', 复位选字\)/)
  assert.match(app, /window\.addEventListener\('dragend', 复位选字\)/)
  assert.match(app, /document\.addEventListener\('mousedown', 按下选字\)/)
  assert.match(app, /window\.addEventListener\('pagehide',/)
  assert.match(ops, /store\.setSelecting\(true\)/)
  assert.match(ops, /store\.setSelecting\(false\)/)
})

test('R45-FE-守卫落地：Web 控制台资产含全部并发/选字守卫且瘦身 client 保留入口状态守卫', () => {
  const state = readState()
  const app = readApp()
  for (const marker of [
    '状态待补拉ref',
    '编辑代际ref',
    '日志待补查ref',
    '日志拉一次ref',
    '链路代际ref',
    'bili代际ref',
    '非令牌脏ref',
  ]) {
    assert.ok(state.includes(marker), `store.js 缺少 ${marker}`)
  }
  assert.match(state, /Math\.max\(0, Math\.ceil\(\(调试截止 - now\) \/ 1000\)\)/)
  assert.match(app, /window\.addEventListener\('blur', 复位选字\)/)
  assert.match(app, /window\.addEventListener\('dragend', 复位选字\)/)

  const built = readBuilt()
  for (const marker of ['状态待补拉ref', '编辑代际ref', '状态轮询ref', '状态代际ref']) {
    assert.ok(built.includes(marker), `lib/client.js 瘦身入口卡缺少 ${marker}`)
  }
})
