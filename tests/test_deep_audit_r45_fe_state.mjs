// R4-12 ~ R4-17 深度审计修复：设置页状态分片与构建产物守卫。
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
const statePath = join(SRC_DIR, '02_state_config.js')
const readState = () => readFileSync(statePath, 'utf8')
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

test('R45-FE-格式：02_state_config.js 与 lib/client.js 保持无 BOM 纯 LF 且构建同步', () => {
  assertNoBomPureLf(readFileSync(statePath), 'lib/client_src/02_state_config.js')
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

test('R45-FE 既有字面守卫：FE-06 日志过滤、FE-08 批量导入、FE-09 调试倒计时锚点保留', () => {
  const state = readState()
  const filterBlock = blockBetween(state, 'const 改日志过滤 =', 'const 刷新日志 =')
  assert.doesNotMatch(filterBlock, /查日志\(/, '改日志过滤内不得直接调查日志')

  const pollBlock = blockBetween(
    state,
    'React.useEffect(() => {\n        if (!看运维) return undefined\n        let 已清理',
    'if (!态) return',
  )
  assert.match(pollBlock, /首次延迟 = 250/)
  assert.match(pollBlock, /文本变化/)
  assert.match(pollBlock, /调度\(首次延迟/)
  assert.match(pollBlock, /日志轮询ref/)
  assert.match(pollBlock, /日志在途ref/)

  const importBlock = blockBetween(state, 'const 处理批量导入 = async', 'const 执行补标 = async')
  assert.match(importBlock, /const files = Array\.from\(\(e && e\.target && e\.target\.files\) \|\| \[\]\)/)
  assert.match(importBlock, /8 \* 1024 \* 1024/)
  assert.match(importBlock, /卸载ref\.current/)
  assert.match(importBlock, /导入取消ref\.current/)
  assert.match(importBlock, /取消批量导入/)
  assert.match(importBlock, /原文\.slice\(逗号位 \+ 1\)/)

  const timerBlock = blockBetween(
    state,
    'const 日志摘要 = (态 && 态.日志摘要)',
    'React.useEffect(() => {\n        if (!看运维) return undefined\n        let 已清理',
  )
  assert.match(timerBlock, /const 调试进行中 =/)
  assert.match(timerBlock, /if \(!看运维 \|\| !调试进行中\) return undefined/)
  assert.match(timerBlock, /setInterval\(\(\) => 设现在刻\(Date\.now\(\)\), 1000\)/)
  assert.match(timerBlock, /\[看运维, 调试进行中\]/)
})

test('R4-12：后台轮询待补拉、写操作失效旧轮询与编辑代际保护存/停', () => {
  const state = readState()
  assert.match(state, /const 状态待补拉ref = React\.useRef\(false\)/)
  assert.match(state, /const 编辑代际ref = React\.useRef\(0\)/)
  const pullBlock = blockBetween(state, 'const 拉 = React.useCallback(async (选项 = {}) => {', 'React.useEffect(() => {')
  assert.match(pullBlock, /const 强制 = Boolean\(选项 && 选项\.force\)/)
  assert.match(pullBlock, /if \(强制\) 状态待补拉ref\.current = true/)
  assert.match(pullBlock, /状态在途ref\.current = false/)
  assert.match(pullBlock, /if \(状态待补拉ref\.current && !卸载ref\.current\)/)
  assert.match(pullBlock, /void 拉\(\{ force: true \}\)/)

  assert.match(state, /void 拉\(\{ force: true \}\)/)
  const changeBlock = blockBetween(state, 'const 改配置 = (补) => {', 'const 整数框属性 =')
  assert.match(changeBlock, /编辑代际ref\.current \+= 1/)
  const tokenSetterBlock = blockBetween(state, 'const 设令牌新值 = (v) => {', '// 人设临时稳定键')
  assert.match(tokenSetterBlock, /编辑代际ref\.current \+= 1/)
  assert.match(tokenSetterBlock, /const 设令牌清空请求 = \(v\) => \{/)

  const saveBlock = blockBetween(state, 'const 存 = async () => {', 'const 装依赖 = async () => {')
  assert.match(saveBlock, /const 保存前代际 = 编辑代际ref\.current/)
  assert.match(saveBlock, /if \(保存前代际 === 编辑代际ref\.current\)/)
  assert.match(saveBlock, /设态\(\(旧\) => 规范化远程态\(r, 旧 && 旧\.配置 \? 旧\.配置\.人设列表 : \[\]\)\)/)
  const stopBlock = blockBetween(state, 'const 停 = async () => {', 'const 测发 = async () => {')
  assert.match(stopBlock, /const 保存前代际 = 编辑代际ref\.current/)
  assert.match(stopBlock, /if \(保存前代际 === 编辑代际ref\.current\)/)
  assert.match(stopBlock, /设态\(\(旧\) => 规范化远程态\(s, 旧 && 旧\.配置 \? 旧\.配置\.人设列表 : \[\]\)\)/)

  for (const fn of ['立即换房', '立即切人设', '取消提醒', '检测画图状态', '恢复画图队列', '清空画图队列', '启动画图浏览器', '拉回画图窗口', '停靠画图窗口']) {
    const marker = `const ${fn} = async`
    const idx = state.indexOf(marker)
    assert.ok(idx >= 0, `缺少 ${fn}`)
    const snippet = state.slice(idx, idx + 3200)
    assert.match(snippet, /状态代际ref\.current \+= 1/, `${fn} 更新态前应递增状态代际`)
  }
  const debugBlock = blockBetween(state, 'const 切限时调试 = async', 'const 导出诊断包 = async')
  assert.match(debugBlock, /状态代际ref\.current \+= 1/)
})

test('R4-13：运维日志过滤切换撞锁时置待补查并在释放锁后补发最新查询', () => {
  const state = readState()
  assert.match(state, /const 日志待补查ref = React\.useRef\(false\)/)
  assert.match(state, /const 日志拉一次ref = React\.useRef\(null\)/)
  const pollBlock = blockBetween(
    state,
    'React.useEffect(() => {\n        if (!看运维) return undefined\n        let 已清理',
    'if (!态) return',
  )
  assert.match(pollBlock, /if \(日志在途ref\.current\) \{/)
  assert.match(pollBlock, /日志待补查ref\.current = true/)
  assert.match(pollBlock, /日志在途ref\.current = false/)
  assert.match(pollBlock, /if \(日志待补查ref\.current && !卸载ref\.current\)/)
  assert.match(pollBlock, /日志待补查ref\.current = false/)
  assert.match(pollBlock, /日志拉一次ref\.current = 拉一次/)
  assert.match(pollBlock, /const 最新拉一次 = 日志拉一次ref\.current/)
  assert.match(pollBlock, /setTimeout\(\(\) => \{ void 最新拉一次\(\) \}, 0\)/)
})

test('R4-14：B 站扫码异步代际校验与脱敏配置/反重力额度写入不丢人设 _uid', () => {
  const state = readState()
  const biliBlock = blockBetween(state, 'const 开始bili扫码 = async () => {', 'const 取消bili扫码 = () => {')
  assert.match(biliBlock, /停bili轮询\(\)\n\s+const gen = bili代际ref\.current/)
  assert.match(biliBlock, /await post\('\/bili\/qr-start', \{\}\)/)
  assert.match(biliBlock, /if \(卸载ref\.current \|\| gen !== bili代际ref\.current\) return/)
  assert.match(biliBlock, /clearTimeout\(bili轮询ref\.current\)\n\s+bili轮询ref\.current = setTimeout\(跑轮询, 2000\)/)

  const importSafe = blockBetween(state, 'const 导入脱敏配置 = async () => {', 'const 刷新反重力额度 = async () => {')
  assert.match(importSafe, /if \(!parsed \|\| typeof parsed !== 'object' \|\| Array\.isArray\(parsed\)\)/)
  assert.match(importSafe, /设态\(\(旧\) => 规范化远程态\(r, 旧 && 旧\.配置 \? 旧\.配置\.人设列表 : \[\]\)\)/)
  assert.doesNotMatch(importSafe, /设态\(r\)/)

  const refreshAgy = blockBetween(state, 'const 刷新反重力额度 = async () => {', 'const 检测画图状态 = async () => {')
  assert.match(refreshAgy, /规范化远程态\(目标, 旧人设\)/)
  assert.match(refreshAgy, /const 旧人设 = 旧 && 旧\.配置 \? 旧\.配置\.人设列表 : \[\]/)
})

test('R4-15：校验配置可保存补绑定 trim/唯一、人设必填/唯一与批处理时间窗口约束', () => {
  const state = readState()
  const validateBlock = blockBetween(state, 'const 校验配置可保存 = (cfg) => {', 'const 存 = async () => {')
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
  assert.match(validateBlock, /设页签\('group'\)/)

  assert.match(validateBlock, /批最短 > 0 && 批最长 > 0 && 批最短 > 批最长/)
  assert.match(validateBlock, /批静默 > 0 && 批最长 > 0 && 批静默 > 批最长/)
  assert.match(validateBlock, /批最长 > 0 && 批过期 > 0 && 批最长 > 批过期/)
})

test('R4-16：链路/未标数代际保护、查更新 finally、批量导入重入与卸载保护', () => {
  const state = readState()
  assert.match(state, /const 链路代际ref = React\.useRef\(0\)/)
  assert.match(state, /const 未标代际ref = React\.useRef\(0\)/)
  assert.match(state, /const 导入在途ref = React\.useRef\(false\)/)

  const unmarkBlock = blockBetween(state, 'const 拉未标数 = React.useCallback(async (packId) => {', 'React.useEffect(() => {')
  assert.match(unmarkBlock, /const 代 = \+\+未标代际ref\.current/)
  assert.match(unmarkBlock, /if \(卸载ref\.current \|\| 代 !== 未标代际ref\.current\) return d/)

  const chainBlock = blockBetween(state, 'const 看链路 = async (traceId) => {', 'const 退出链路视图 = () => {')
  assert.match(chainBlock, /const 代 = \+\+链路代际ref\.current/)
  assert.match(chainBlock, /if \(卸载ref\.current \|\| 代 !== 链路代际ref\.current\) return d/)
  const exitBlock = blockBetween(state, 'const 退出链路视图 = () => {', 'const 加载更早日志 = async')
  assert.match(exitBlock, /链路代际ref\.current \+= 1/)

  const updateBlock = blockBetween(state, 'const 查更新 = async () => {', 'const 测辅助通道 = async () => {')
  assert.match(updateBlock, /try \{/)
  assert.match(updateBlock, /finally \{\n\s+设查中\(false\)/)

  const importBlock = blockBetween(state, 'const 处理批量导入 = async', 'const 执行补标 = async')
  assert.match(importBlock, /if \(导入在途ref\.current\) return/)
  assert.match(importBlock, /导入在途ref\.current = true/)
  assert.match(importBlock, /导入在途ref\.current = false/)
  assert.match(importBlock, /e\.target\.value = ''/)
  assert.match(importBlock, /if \(!卸载ref\.current\) \{/)
  assert.match(importBlock, /if \(!卸载ref\.current\) 设导入结果/)
  assert.match(importBlock, /if \(!卸载ref\.current\) await 拉未标数\(有效导入图库\)/)
})

test('R4-17：倒计时到期不回退旧剩余秒，拖拽/失焦复位选字中并清理定时器', () => {
  const state = readState()
  const timerBlock = blockBetween(state, 'const 日志摘要 = (态 && 态.日志摘要)', 'React.useEffect(() => {\n        if (!看运维) return undefined\n        let 已清理')
  assert.match(timerBlock, /const 调试剩余秒 = 调试截止 > 0/)
  assert.match(timerBlock, /Math\.max\(0, Math\.ceil\(\(调试截止 - 现在刻\) \/ 1000\)\)/)
  const mouseBlock = blockBetween(state, "document.addEventListener('mousedown', 按下)", 'const 日志摘要 = (态 && 态.日志摘要)')
  const mouseFull = state.slice(state.indexOf('let 松开定时器 = null'), state.indexOf('const 日志摘要 = (态 && 态.日志摘要)'))
  assert.match(mouseFull, /window\.addEventListener\('blur', 复位选字\)/)
  assert.match(mouseFull, /window\.addEventListener\('dragend', 复位选字\)/)
  assert.match(mouseFull, /clearTimeout\(松开定时器\)/)
  assert.match(mouseBlock, /选字中ref\.current = false/)
})

test('R45-FE-构建产物：关键新增守卫已同步进 lib/client.js', () => {
  const built = readBuilt()
  for (const marker of [
    '状态待补拉ref',
    '编辑代际ref',
    '日志待补查ref',
    '日志拉一次ref',
    '链路代际ref',
    '未标代际ref',
    '导入在途ref',
  ]) {
    assert.ok(built.includes(marker), `lib/client.js 缺少 ${marker}`)
  }
  assert.match(built, /const 调试剩余秒 = 调试截止 > 0/)
  assert.match(built, /window\.addEventListener\('blur', 复位选字\)/)
})
