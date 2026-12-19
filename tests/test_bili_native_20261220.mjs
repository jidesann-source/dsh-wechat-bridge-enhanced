// tests/test_bili_native_20261220.mjs — 内置原生看 B 站视频（零 AGY 消耗 + 高密度智能抽帧）定向单测
// 覆盖：WBI 签名 / 分档与三源融合选帧（Python plan）/ 412 风控持久暂停锁与解锁 / 缓存命中零网络与扣次 /
//       skipAgy 硬跳过反重力与专用 prompt / 外人白名单与协议提示 / 配置归一化与静态接线 / 扫码去耦。
// 隔离约定：全部使用临时 dshHome / DSH_HOME 与 mock fetcher，绝不访问真实网络或真实 ~/.dsh。

import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const 仓库根 = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const 临时根 = mkdtempSync(join(tmpdir(), 'dsh-bili-native-20261220-'))
const 默认临时DSH = join(临时根, 'dsh-home')
mkdirSync(默认临时DSH, { recursive: true })
// 必须在动态 import 业务模块前设置：constants.js / vision.js 等在模块加载时读取 DSH_HOME。
process.env.DSH_HOME = 默认临时DSH

let 临时序号 = 0
const 新临时Home = (tag = 'home') => {
  const dir = join(临时根, `${tag}-${++临时序号}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

const 读仓库 = (rel) => readFileSync(join(仓库根, rel), 'utf8')
const 读Json = (rel) => JSON.parse(读仓库(rel))
const 存在仓库 = (rel) => existsSync(join(仓库根, rel))

// ---------- Python / ffmpeg 探测（全部本地，不联网） ----------
function 找Python() {
  const 候选 = [
    process.env.DSH_ASR_PYTHON,
    process.env.DSH_WECHAT_PYTHON,
    join(homedir(), '.dsh', 'bili-humanism', 'media-runtime', 'venv', 'Scripts', 'python.exe'),
    'python',
  ].filter(Boolean)
  for (const exe of 候选) {
    if (exe !== 'python' && !existsSync(exe)) continue
    try {
      const r = spawnSync(exe, ['-c', 'import sys, PIL; print("ok")'], { encoding: 'utf8', timeout: 15000, windowsHide: true })
      if (r.status === 0 && String(r.stdout || '').includes('ok')) return exe
    } catch {}
  }
  return ''
}
const PY = 找Python()
// 宿主视觉预处理（lib/vision.js）优先读 DSH_WECHAT_PYTHON：把已探明带 Pillow 的本机解释器透传给它，
// 全程仍只用临时目录，不触碰真实 ~/.dsh。
if (PY) {
  if (!process.env.DSH_WECHAT_PYTHON) process.env.DSH_WECHAT_PYTHON = PY
  if (!process.env.DSH_ASR_PYTHON) process.env.DSH_ASR_PYTHON = PY
}
const FFMPEG = (() => {
  try {
    const r = spawnSync(process.env.DSH_FFMPEG || 'ffmpeg', ['-version'], { encoding: 'utf8', timeout: 10000, windowsHide: true })
    return r.status === 0 ? (process.env.DSH_FFMPEG || 'ffmpeg') : ''
  } catch {
    return ''
  }
})()

function 运行Py(脚本路径, 参数, 超时 = 120000) {
  const r = spawnSync(PY, [脚本路径, ...参数], { encoding: 'utf8', timeout: 超时, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
  assert.equal(r.error, undefined, `Python 启动失败：${r.error && r.error.message}`)
  return r
}

function 解析末行JSON(stdout) {
  const 行 = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
  assert.ok(行, `没有 JSON 输出：${String(stdout || '').slice(-400)}`)
  return JSON.parse(行)
}

// ---------- 小型非空白 PNG 夹具（固定 base64，写入临时目录；不依赖外部图片/网络） ----------
const PNG夹具 = {
  a: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAACDklEQVR42u2aP0gCYRjGH0sIoqAiIgx06h+1GAkXGIREgYNzW0MJRVFjOVRUgzQWSQfa0NjaINQQQUVCQw1JtgQGOYT9gSAIghouwr4yD03v9J5nueO5j+/TH+/7fe97nKnZMYjveq2wA5i2twr+6tkVgMvxBcFv31gE0LcVE/yD4TYA7/fHKGaVgSIgAiIgAtKtzPleYPt+QnCGWs4B1NatCP7jwwwAnzsu+P6wDcDNUo/gW+dPALj31gQ/PDAFYOf5TvA91Q0Amjpcgn8b3QewPBIU/LlNLyOIKab/FHva9wqO/Hmt+jE28OsMsifNU2Wi63IxleQAgASQZt2Ayl8uOwKMIKYYAREQARn8FKtxBVkoMsUMLFO+3yh29Y8WNyCrczavC6gBdLQupXvknIyU+CatBk0iUp9ugEWStMVk1i0aRcoADTGZtaKTEc2vmArPqEz/dFIx/bFbFesmLeglFsqOTsqulKxsGy3NCMqdjhJHL7EQC0XD9GKnT91f9x0I5WNaRhB7MQJSFG2ULVIyx0ksUjLaKJdsBOXIqMB0tEmxrBkVno4GhWJqTaSmF/tCA6CQ9aH2zaryby1SKFM3rxkaXbzuSMX0x4BSLhS9QTVLjPGYZx1EQAREEZAOT7Gg940RZJgIih/6/2teW6+PKaZK74MXTDGeYgREERABFekpZtrtBD+gYooZVx/r06/Fw5YgmwAAAABJRU5ErkJggg==',
  b: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAACEElEQVR42u2YTShEURTH/5gopSgJiaWZHSlRlLHwtaCsyIYJybcFYeNjIxZClJgkJbbUJDvSRDb0ImOjSEIKKUUpiyc91wwvY+Z9zP9s3vSf070zv3fOuefcsLLmcXy1I+kWwHRju6C3zk0BeFvYFfQIRy6AhpM0QZ+3nQNISQiHkc3Yv56ACIiACMjkZgn0Bmsv3YKS9TgKILv4UND3NzMALAxYBd0x5AEQtTEo6C+lgwA6Hk4FfTI2HcCJNVPQbZ4DAAW1Y4K+tdgDYHX2QtCrmlIZQUwx/afY9XqNoLh8vZt+CQAgif6F8rNS9N/2vmMRJABn39f5eJYIened5HUd1/YDI4gpRkAEREAhfoolli+zUWSKhbCFBfpGsaJtydiAUvN6A7qBGkArLa++vqqeiTR5kVaD5mov3pdDcs6dtpgsukUjm+ygISaLVnR+ReMVU/AZheufjhLTD9XKqEVasGeP8290lFUp2lpvzgjyn44cR88eJxvFkJnFbpK6Pj/H/N+bVy7LCOIsRkCyPdmP5ZbPz1PsyX5s2gjyk1GQ6WiTYn9mFHw6GjSKyp5IzSymHFmD2R9qP6zK/zY5x6lmmtcEjS6uO5SYfnAwc6M47Lar8PLt42YfxD6IgAiIgGi6axQZQTDhhdn5zsh/rZuW38cbRVWW0hnHFGMNIiAaARGQQU+xy4l7dtJMsRC2dza/vKQGBnuTAAAAAElFTkSuQmCC',
  c: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAACJklEQVR42mPMn3+VARWsn7uYgYFh5+xtaOLuqV4MDAxKV/jQxO/pfGJgYOjiSUMTL/syi4GBwdLenmEoAyaGUTAaQKMBNBpAowE0aAELrS3YxdqAJsK7x5GBgSG6RhxNfGnLSwYGhsNb8tHEbX0mMjAw6Lw9gSZ+RdiCgYFhiqoCmnjO7QcMDAx/YyvQxJkXdzAwMKROvYgmPjtbn4GB4ew5TTRxY6ProyloNIsN/ix2f3kAdon8H2gC5Qz8DAwMDOYL0MQvQcQZ3NFNeA0h32NX3zcdw0p+BgYGhjA7NNFcCCX7DN2c1/yjKWg0i40G0GgAjQbQCK/FFCM3jDYUR7PYCAaMtB5RzJl2f2gHkJxNBU0tICaAupz24pIq2+c8zAtpYoLm2QkRXAqkLPYObDCxDNqggQCIggEMJpaBCh2CQYM1mOgfRkyDP3SQgwlPaTVUC2k08O3GHPJCB6lUesOlkTI8UxDloQNJR99uzBltKI6Yvhib03qkFEQTY0dT0GhfbDSAIEAgS1jK4g2FhkhZvBHIEh62KYjCMKJz6AxMFiM7jOgfOgPQUERuExHTF4MHDQMDAz3bhwPfWYX4VspiDqHe/IAFzaAY7kAOJjwKhnNDcf67OsKKxHCreTfaDhptB40G0GgAjQbQKBh0DcXRFMQwDAfMHh5up5a58raVoyOKRAHLmX6jWWy0DBoNoFEwGkCjATREa7Hj6ZtGW9KjWWwEAwApsbHEoFl44QAAAABJRU5ErkJggg==',
  d: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAACH0lEQVR42u2YTyiDYRzHv7NdKEktY/nXXFzkpN4DokRK2RQH5GRRIkqiHN7bshxkLsrJwQFZDhLJxEW5EIedVi7+tQMpSonDG+bBtsy7Z3t9v5et7/vbb72ffr/n+T2Pae6sCJ/l7e8CEDp5FnxHpRlAU2a74G89rgDw168JvivQBqCjfxLprAxQBERABERAKSuL3n+wn+sVnCvPEwB1vUfw1dZFANc3m4Jvy2sG4HLkCL4/dAdgq7NP8JuW5gE4ZvcEPzRUB8B7lC/4Y1VXAO7Nw4Kf/TzDCmKLJSyT3oPirbWFFcQWIyCKgAgoTQfFcvc2B0W2GFtMP4005olWo/axK9hTgUIAgDvOzAqyARxjQ8zj1vJ0iz8IAMDLlzxT0OJXvzwpBGAqrh7XFdDba0fTYIH60yPfpWrwCooHzcWh9acAe4EqF5MlZdFo0gIkYrLIohMTzbeYks8oI/XpRGKKslrpdd2h9yIt6CG48Ds6H6uSEs4q7zVmBSVOR6ujh+ACB8V/MyiWDYTfv58O6pKWFcSzGAFpqvA57UqirWFXwhU+p2ErKEFGSaYjp8V+zSj5dCQMipEzUTxnsXc0AJI5H8o/rGpva1diYJKIJiWuOyIxRQkw8qC4Y9uJHWQrjZKAcxDnIAIiIAKiZO1iDdcNrKB/U0HnB56/yltSM8EWi0sd+9NsMe5iBEQREAGl6S62XDua1oCkXbmyxQyiV9nGrsJ8FfHgAAAAAElFTkSuQmCC',
  e: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAAB7UlEQVR42u2av0tCURzFjyIJRkHgUA9KaKmgIVp6Q0agUDhlQ1ERDdnWIoLUXxAIEpGjDQ0JtRgEkWEQuVhzgy2BSz9ACIIEI6Lhgdgl9aE9n0/PmeS8y3344fu993xFU8Lmw29tjNsBWDrcgv/1mQSwOXUg+JGbdQD3wQ/BHw11AgjsXcLIMoMiIAIiIAJqWlm0fsFd/77gpObPABw9xwR/pW8ZQLfjW/Dfs2YAwcUFwQ8dnwB43I0L/qDfC2AmbRX8hFwAEMea4HtxCKBXvhD8l/QsK4gtVrdMWgfFLmeIFcQWIyCKgAjIoEFxzJ9iUGSLMShqFxRjr0vGBjQwuaXpC9QAmntzlXt02nPV4oe0GjRPaXu5BZLs0heTpWnRKFIW6IjJohedqmj+xNR4Rubmp1OKqcJpZdRDWlA+E62NTsmplLMN+1qzguqno9RRPhNlUGybWWw6MlL8fO7WZFtWEGcxAlLkSYYlOVfnJpKc8yTDLVtBdTJqMB19WqxmRo2no0NQLM1EamaxIhoAjcyH+g+ryreV5Gi1aV43NE3xc0cppgoLWjkoPkwXVMS+1fLPCmAOYg4iIAIiIEqnW2zo2soKapsKyqZ2/mtfh3ObLaZKgdwtW4y3GAFRBERABr3FwvYJ8A9UbLH21Q8H+LAbmKqKDgAAAABJRU5ErkJggg==',
}
const 写PNG夹具 = (dir, name, key) => {
  const p = join(dir, name)
  writeFileSync(p, Buffer.from(PNG夹具[key], 'base64'))
  return p
}

after(async () => {
  try {
    // 清掉看图缓存防抖定时器后再删临时目录
    const vision = await import('../lib/vision.js')
    if (typeof vision._resetVisionCacheForTest === 'function') vision._resetVisionCacheForTest()
  } catch {}
  try { rmSync(临时根, { recursive: true, force: true }) } catch {}
})

// ======================================================================
// 1. 配置归一化 & 静态接线 / 编码守卫
// ======================================================================

test('g1 配置归一化：B站内置看片默认开、档位仅 standard/detailed、最大抽帧数 9..54 默认 36', async () => {
  const { normalizeConfig } = await import('../lib/logic/config.js')
  const { 默认配置 } = await import('../lib/host/constants.js')

  assert.equal(默认配置.B站内置看片, true, '默认配置应开启 B站内置看片')
  assert.equal(默认配置.B站看片档位, 'detailed', '默认档位 detailed')
  assert.equal(默认配置.B站最大抽帧数, 36, '默认最大抽帧数 36')

  const 空 = normalizeConfig({}, 默认配置)
  assert.equal(空.B站内置看片, true)
  assert.equal(空.B站看片档位, 'detailed')
  assert.equal(空.B站最大抽帧数, 36)

  // 默认开开关：只有明确 false 才关
  assert.equal(normalizeConfig({ B站内置看片: false }, 默认配置).B站内置看片, false)
  for (const 值 of [true, 'false', 0, 1, null, undefined, '', 'true', {}, []]) {
    assert.equal(normalizeConfig({ B站内置看片: 值 }, 默认配置).B站内置看片, true, `B站内置看片=${JSON.stringify(值)} 不应关闭`)
  }

  // 档位：trim + 小写；仅 standard / detailed；其余回落默认
  assert.equal(normalizeConfig({ B站看片档位: 'standard' }, 默认配置).B站看片档位, 'standard')
  assert.equal(normalizeConfig({ B站看片档位: '  STANDARD  ' }, 默认配置).B站看片档位, 'standard')
  assert.equal(normalizeConfig({ B站看片档位: 'Detailed' }, 默认配置).B站看片档位, 'detailed')
  for (const 坏 of ['fast', 'hd', '', '   ', null, undefined, 123, true, {}, ['other']]) {
    assert.equal(normalizeConfig({ B站看片档位: 坏 }, 默认配置).B站看片档位, 'detailed', `档位非法值 ${JSON.stringify(坏)} 应回落 detailed`)
  }
  // 自定义默认档位时，非法/空值回落到该默认
  const 默认标准 = { ...默认配置, B站看片档位: 'standard' }
  assert.equal(normalizeConfig({}, 默认标准).B站看片档位, 'standard')
  assert.equal(normalizeConfig({ B站看片档位: 'nope' }, 默认标准).B站看片档位, 'standard')

  // 最大抽帧数：空 / 非数字回默认 36，越界夹到 9 / 54，小数向下取整
  const 数例 = [
    [9, 9], [54, 54], [36, 36], ['45', 45], [45.9, 45], [100, 54], [9999, 54],
    [0, 9], [-5, 9], [8, 9], [55, 54],
    ['abc', 36], ['', 36], [null, 36], [undefined, 36], [true, 36], [false, 36], [{}, 36], [[], 36],
  ]
  for (const [入, 期] of 数例) {
    assert.equal(normalizeConfig({ B站最大抽帧数: 入 }, 默认配置).B站最大抽帧数, 期, `B站最大抽帧数=${JSON.stringify(入)}`)
  }
  // 旧键行为不变 + 未知键保留
  const 混 = normalizeConfig({ 群聊精简工具面: false, 自定义未来键: 'keep-me', B站最大抽帧数: 100 }, 默认配置)
  assert.equal(混.群聊精简工具面, false)
  assert.equal(混.自定义未来键, 'keep-me')
  assert.equal(混.B站最大抽帧数, 54)
})

test('g2 控制台 / 路由静态接线：B 站卡片展示三配置、保留旧字面量与 BILI_QR_RE、路由传 biliNativeEnabled', async () => {
  const capabilities = 读仓库('lib/assets/console/pages/capabilities.js')
  const routes = 读仓库('lib/host/http_routes.js')

  // 旧测试要求的字面量与结构保留
  assert.ok(capabilities.includes('B 站看片登录'), '保留「B 站看片登录」字面量')
  assert.ok(capabilities.includes("'data-card-key': 'cap-bili'"), '保留 cap-bili 卡片键')
  assert.ok(capabilities.includes('const BILI_QR_RE = /^data:image\\/(?:svg\\+xml|png|jpeg|webp);/i'), '保留 BILI_QR_RE 白名单')
  assert.ok(capabilities.includes('通道与高级参数'), '保留通道与高级参数折叠区')
  assert.ok(capabilities.includes('浏览器窗口与队列维护'), '保留浏览器窗口与队列维护折叠区')
  assert.equal(capabilities.includes('打开表情包工作台'), false, '不得回退重复按钮')

  // 三项新配置：开关 + 档位下拉 + 最大抽帧数 intInput
  assert.ok(capabilities.includes('B站内置看片'), '卡片绑定 B站内置看片')
  assert.ok(capabilities.includes('B站看片档位'), '卡片绑定 B站看片档位')
  assert.ok(capabilities.includes('B站最大抽帧数'), '卡片展示 B站最大抽帧数')
  assert.ok(/mark\(\{\s*B站内置看片:\s*v\s*\}/.test(capabilities), '内置看片开关走 mark 保存')
  assert.ok(/mark\(\{\s*B站看片档位:\s*e\.target\.value\s*\}/.test(capabilities), '档位下拉走 mark 保存')
  assert.ok(/el\(\s*'option',\s*\{\s*value:\s*'standard'\s*\}/.test(capabilities), '档位含 standard 选项')
  assert.ok(/el\(\s*'option',\s*\{\s*value:\s*'detailed'\s*\}/.test(capabilities), '档位含 detailed 选项')
  assert.ok(capabilities.includes("intInput(ctx, 'B站最大抽帧数', 36, 9, 54)"), '最大抽帧数复用 intInput 9..54 默认 36')
  assert.ok(capabilities.includes('B站内置看片 !== false') || capabilities.includes('cfg.B站内置看片 !== false'), '开关默认开')

  // 去旧插件依赖文案：说明无需安装、凭据沿用、成功自动解除内置暂停锁
  assert.ok(capabilities.includes('无需 dsh-bili-humanism') || capabilities.includes('无需安装 dsh-bili-humanism'), '说明无需安装旧插件')
  assert.ok(capabilities.includes('credential.json'), '说明沿用 credential.json 凭据')
  assert.ok(capabilities.includes('自动解除内置暂停锁'), '说明扫码成功自动解除内置暂停锁')
  assert.equal(capabilities.includes('未安装 dsh-bili-humanism 插件'), false, '不再提示未安装旧插件')
  assert.equal(capabilities.includes('B 站看片登录（dsh-bili-humanism）'), false, '标题不再以旧插件命名')
  assert.ok(capabilities.includes('builtinReady'), '状态展示兼容 builtinReady')
  assert.ok(capabilities.includes('pauseSource'), '状态展示兼容 pauseSource')
  assert.ok(capabilities.includes('解除暂停锁'), '恢复按钮文案为解除暂停锁')
  // 不允许拼接 HTML 字符串
  assert.equal(/innerHTML\s*=/.test(capabilities), false, 'capabilities 不得使用 innerHTML 拼接')

  // 路由：能力体检传 biliNativeEnabled；resume 成功后清体检缓存；文案改为内置语义
  assert.ok(routes.includes('biliNativeEnabled: 配置.B站内置看片 !== false'), '体检调用传 biliNativeEnabled')
  const 路由段 = (路径) => {
    const 起 = routes.indexOf('`${路由前缀}' + 路径 + '`')
    assert.ok(起 >= 0, `找不到路由 ${路径}`)
    const 尾 = routes.indexOf('路线(', 起 + 10)
    return routes.slice(起, 尾 > 0 ? 尾 : undefined)
  }
  for (const 路径 of ['/bili/status', '/bili/qr-start', '/bili/qr-poll', '/bili/resume']) {
    const 段 = 路由段(路径)
    assert.equal(段.includes('dsh-bili-humanism'), false, `${路径} 路由文案不应再依赖旧插件名`)
  }
  const 恢复段 = 路由段('/bili/resume')
  assert.ok(恢复段.includes('清能力体检B站缓存()'), 'resume 成功后清能力体检 B 站缓存')
  assert.ok(恢复段.includes('resumeBiliPause({ dshHome: 目录 })'), 'resume 仍调用 resumeBiliPause({ dshHome })')
  assert.ok(路由段('/bili/status').includes('checkBiliLoginStatus({ dshHome: 目录 })'), 'status 路由保持兼容')
  assert.ok(路由段('/bili/qr-poll').includes('pollBiliQrSession'), 'qr-poll 路由保持兼容')
  // /save 原本已有清体检缓存
  assert.ok(路由段('/save').includes('清能力体检B站缓存()'), '/save 保存配置后清体检缓存')
})

test('g3 测试接入与编码守卫：run-tests.ps1 5m 段、package.json test 脚本、改动文件 UTF-8 无 BOM + 纯 LF', () => {
  const ps1 = 读仓库('scripts/run-tests.ps1')
  const idxTest = ps1.indexOf('test_bili_native_20261220.mjs')
  const idxPassed = ps1.indexOf('=== ALL TESTS PASSED ===')
  assert.ok(idxTest > 0, 'run-tests.ps1 应包含 test_bili_native_20261220.mjs')
  assert.ok(idxPassed > idxTest, '定向测试段应位于 ALL TESTS PASSED 之前')
  assert.ok(/=== 5m\. Node: bili native 2026-12-20/.test(ps1), 'run-tests.ps1 应新增 5m 段标题')
  assert.ok(ps1.includes('if ($LASTEXITCODE -ne 0) { throw "test_bili_native_20261220.mjs failed" }'), '定向测试失败应 throw')

  const pkgRaw = 读仓库('package.json')
  const pkg = JSON.parse(pkgRaw)
  const 项 = String(pkg.scripts && pkg.scripts.test || '').split(/\s+/).filter(Boolean)
  assert.ok(项.includes('tests/test_bili_native_20261220.mjs'), 'package.json scripts.test 应追加新测试')
  assert.equal(项[项.length - 1], 'tests/test_bili_native_20261220.mjs', '新测试追加在 scripts.test 末尾')
  assert.ok(项.includes('tests/test_bili_qr.mjs') && 项.includes('tests/test_host_logic.mjs'), '既有测试项保留')

  // 验收基线：本轮改动文件 UTF-8 无 BOM + 纯 LF（不含 CR）
  for (const rel of [
    'lib/logic/config.js',
    'lib/host/http_routes.js',
    'lib/assets/console/pages/capabilities.js',
    'lib/host/tools/wx_bili.js',
    'bridge/wx_bili_frames.py',
    'tests/test_bili_native_20261220.mjs',
    'scripts/run-tests.ps1',
    'package.json',
  ]) {
    const raw = readFileSync(join(仓库根, rel))
    assert.notEqual(raw[0], 0xef, `${rel} 不应带 UTF-8 BOM`)
    const 文 = raw.toString('utf8')
    assert.equal(文.includes('\r'), false, `${rel} 应为纯 LF`)
    assert.ok(文.length > 0, `${rel} 不应为空`)
  }
})

// ======================================================================
// 2. 协议：外人白名单 / 提示 / 能力体检 / 群聊精简工具面 / 媒体配额
// ======================================================================

test('f1 协议：wx_bili_read/wx_bili_zoom 纳入只读媒体白名单与群聊精简工具面，越权仍拦截', async () => {
  const proto = await import('../lib/logic/protocol.js')
  const session = await import('../lib/logic/session_memory.js')
  const { isAllowedForeignTool } = proto

  for (const 工具 of ['wx_bili_read', 'wx_bili_zoom']) {
    assert.deepEqual(isAllowedForeignTool(工具, { video: 'BV1ds11zQEJo' }, { allowMediaRead: true }), { allowed: true, reason: '' }, `${工具} 应在外人只读媒体白名单`)
    assert.equal(isAllowedForeignTool(工具, { video: 'BV1ds11zQEJo' }).allowed, true, `${工具} 默认 allowMediaRead 放行`)
    assert.equal(isAllowedForeignTool(工具, { video: 'BV1ds11zQEJo' }, { allowMediaRead: false }).allowed, false, `allowMediaRead:false 时 ${工具} 应拦截`)
  }

  // 旧边界不回归：bili_comment 非只读、read_image 越界路径、wx_say 跨聊、文件/命令工具一律拦截
  const 边界 = [
    ['bili_comment', { bvid: 'BV1ds11zQEJo', text: 'test' }, { allowMediaRead: true }],
    ['read_image', { path: join(临时根, 'evil-BV1ds11zQEJo-sheet.png') }, { allowMediaRead: true, allowedImageDirs: [join(临时根, 'frames-only')] }],
    ['wx_say', { chat: '别的群', text: 'hi' }, { allowMediaRead: true, currentChat: '本群' }],
    ['bash', { command: 'dir' }, { allowMediaRead: true }],
    ['read', { path: 'C:\\Windows\\win.ini' }, { allowMediaRead: true }],
    ['wx_bili_read', { video: 'BV1ds11zQEJo' }, { allowMediaRead: false }],
  ]
  for (const [名, 参, 选] of 边界) {
    const r = isAllowedForeignTool(名, 参, 选)
    assert.equal(r.allowed, false, `${名} 越权应拦截：${JSON.stringify(参)}`)
    assert.equal(typeof r.reason, 'string')
    assert.ok(r.reason.length > 0)
  }

  // 群聊精简工具面：含两个新工具且保留旧项
  const 工具面 = proto.GROUP_SLIM_TOOLS || session.GROUP_SLIM_TOOLS
  assert.ok(工具面 && typeof 工具面[Symbol.iterator] === 'function', 'GROUP_SLIM_TOOLS 应可枚举')
  const 列表 = [...工具面]
  for (const 应有 of ['wx_bili_read', 'wx_bili_zoom', 'wx_say', 'wx_meme', 'wx_read_article', 'wx_draw', 'wx_profile', 'bili_humanism_read']) {
    assert.ok(列表.includes(应有), `GROUP_SLIM_TOOLS 应包含 ${应有}`)
  }
})

test('f2 协议：buildMediaToolHint 按 biliTool 切换提示、detectBiliToolFromNames 识别 native、能力体检生态项', async () => {
  const { buildMediaToolHint, detectBiliToolFromNames, evaluateBridgeCapabilities } = await import('../lib/logic/protocol.js')

  const 文本 = '看视频 BV1ds11zQEJo'
  // 默认（未传 biliTool）仍走旧 humanism 提示，向下兼容
  const 默认提示 = buildMediaToolHint(文本)
  assert.match(默认提示, /bili_humanism_read/)
  assert.equal(默认提示.includes('wx_bili_read'), false, '默认不应提示内置工具')
  assert.match(buildMediaToolHint(文本, { biliTool: 'humanism' }), /bili_humanism_read/)
  assert.match(buildMediaToolHint(文本, { biliTool: 'her' }), /her_transcript/)
  assert.equal(buildMediaToolHint('今天吃什么', { biliTool: 'native' }), '', '普通聊天零提示')
  assert.equal(buildMediaToolHint(文本, { biliTool: false }), '', 'biliTool:false 不提示')
  assert.equal(buildMediaToolHint(文本, { hasBiliWatch: false }), '', 'hasBiliWatch:false 兼容不提示')

  const 内置提示 = buildMediaToolHint(文本, { biliTool: 'native' })
  assert.match(内置提示, /wx_bili_read/, 'native 提示应含 wx_bili_read')
  assert.match(内置提示, /wx_bili_zoom/, 'native 提示应含 wx_bili_zoom')
  assert.equal(内置提示.includes('bili_humanism_read'), false, 'native 提示不应再含 bili_humanism_read')
  assert.match(buildMediaToolHint('看 https://b23.tv/wY9NCzx', { biliTool: 'native' }), /wx_bili_read/)

  // 工具名探测
  assert.equal(detectBiliToolFromNames(['wx_bili_read']), 'native')
  assert.equal(detectBiliToolFromNames(['wx_bili_zoom']), 'native')
  assert.equal(detectBiliToolFromNames(['wx_say', { name: 'wx_bili_read' }, { id: 'wx_bili_zoom' }]), 'native')
  assert.equal(detectBiliToolFromNames(['wx_bili_read', 'bili_humanism_read']), 'native', '内置优先于旧插件')
  assert.equal(detectBiliToolFromNames(['bili_humanism_read']), 'bili_humanism')
  assert.equal(detectBiliToolFromNames(['her_transcript']), 'her')
  assert.equal(detectBiliToolFromNames([]), '')

  // 能力体检生态项：native 就绪；旧无参调用仍 warn
  const 生态 = (r) => r.items.find((x) => x.key === 'ecosystem')
  const 内置 = evaluateBridgeCapabilities({ biliTool: 'native', memeCount: 1 })
  assert.equal(生态(内置).status, 'ok', 'biliTool native 生态项应 ok')
  assert.equal(内置.totalCount, 6)
  const 内置开关 = evaluateBridgeCapabilities({ memeCount: 1, biliNativeEnabled: true })
  assert.equal(生态(内置开关).status, 'ok', 'biliNativeEnabled:true 生态项应 ok')
  const 旧版 = evaluateBridgeCapabilities({ biliTool: 'bili_humanism', memeCount: 1 })
  assert.equal(生态(旧版).status, 'ok', '旧 bili_humanism 仍 ok')
  const 无参 = evaluateBridgeCapabilities()
  assert.equal(生态(无参).status, 'warn', '旧无参调用生态项仍应 warn')
  const 只表情 = evaluateBridgeCapabilities({ memeCount: 1 })
  assert.equal(生态(只表情).status, 'warn', '只给表情库、不传看片工具仍 warn')
})

test('f3 媒体配额：wx_bili_read 计入外人视频日限 15 次，wx_bili_zoom 不扣 video，旧工具与图文配额不回归', async () => {
  const { consumeForeignMediaQuota } = await import('../lib/host/constants.js')
  const 日 = '2026-12-20'

  // wx_bili_read：15 次放行，第 16 次拦截
  const 读态 = { day: 日, article: 0, video: 0, search: 0 }
  for (let i = 1; i <= 15; i += 1) {
    assert.equal(consumeForeignMediaQuota(读态, 'wx_bili_read', 日), '', `wx_bili_read 第 ${i} 次应放行`)
    assert.equal(读态.video, i)
  }
  assert.match(consumeForeignMediaQuota(读态, 'wx_bili_read', 日), /上限|够多|15|15 次|视频/, '第 16 次应拦截')
  assert.equal(读态.video, 15, '拦截后不继续累加')

  // wx_bili_zoom：不占 video 配额，也不受 15 次限制
  const 缩放态 = { day: 日, article: 0, video: 15, search: 0 }
  for (let i = 0; i < 20; i += 1) {
    assert.equal(consumeForeignMediaQuota(缩放态, 'wx_bili_zoom', 日), '', 'wx_bili_zoom 不计 video 日限')
  }
  assert.equal(缩放态.video, 15, 'wx_bili_zoom 不应改变 video 计数')

  // 旧工具与其它媒体配额保持不变
  const 旧态 = { day: 日, article: 0, video: 15, search: 0 }
  assert.notEqual(consumeForeignMediaQuota(旧态, 'bili_humanism_read', 日), '', '旧看片工具仍受 15 次限制')
  assert.equal(旧态.video, 15)
  const 图态 = { day: 日, article: 29, video: 15, search: 19 }
  assert.equal(consumeForeignMediaQuota(图态, 'wx_read_article', 日), '', '第 30 篇图文应放行')
  assert.match(consumeForeignMediaQuota(图态, 'wx_read_article', 日), /30|上限|够多/, '第 31 篇图文应拦截')
  assert.equal(consumeForeignMediaQuota(图态, 'web_search', 日), '', '第 20 次搜索放行')
  assert.match(consumeForeignMediaQuota(图态, 'web_search', 日), /20|上限|够多/, '第 21 次搜索拦截')
  assert.equal(consumeForeignMediaQuota(图态, 'unknown_tool', 日), '', '未知工具不计配额')
  // 跨日重置
  assert.equal(consumeForeignMediaQuota(读态, 'wx_bili_read', '2026-12-21'), '')
  assert.equal(读态.video, 1)
})

// ======================================================================
// 3. 宿主视觉：skipAgy 硬跳过反重力 + bili_grid / bili_zoom 专用 prompt
// ======================================================================

test('e1 buildVisionPrompt：bili_grid 含 3×3/MM:SS/时间顺序/原样抄录/禁止编造且无 100 字限制；bili_zoom 含小字/UI/图表/注释抄清；普通图片 prompt 不回归', async () => {
  const { buildVisionPrompt } = await import('../lib/vision.js')

  const 网格 = buildVisionPrompt({ 类型: 'bili_grid' })
  for (const 关键词 of ['3×3', 'MM:SS', '时间顺序', '原样抄', '编造', '不要套用普通图片的字数限制']) {
    assert.ok(网格.includes(关键词), `bili_grid prompt 应含「${关键词}」：${网格}`)
  }
  assert.equal(/100\s*字|不超过\s*100/.test(网格), false, 'bili_grid prompt 不应带 100 字截断要求')

  const 放大 = buildVisionPrompt({ 类型: 'bili_zoom' })
  for (const 关键词 of ['小字', 'UI', '图表', '注释', '原样抄', '不要套用普通图片的字数限制']) {
    assert.ok(放大.includes(关键词), `bili_zoom prompt 应含「${关键词}」：${放大}`)
  }
  assert.equal(/100\s*字|不超过\s*100/.test(放大), false, 'bili_zoom prompt 不应带 100 字截断要求')

  // 普通图片 / 表情包 / 拼图提示保持旧行为（存在字数上限）
  const 普通 = buildVisionPrompt({ 类型: '图片' })
  assert.match(普通, /\[图类:梗图\]/)
  assert.match(普通, /160字/)
  assert.match(buildVisionPrompt({ 类型: '表情包' }), /100字/)
  assert.match(buildVisionPrompt({ 类型: '图片', 拼图: true, 拼图格数: 6 }), /6格关键帧/)
})

test('e2 skipAgy 硬跳过：看图详情 / 描述图片明细们 / 描述图片们 即使允许反重力且传 agyVision 也不调用，引擎 host 且长描述不被 100 字截断', async (t) => {
  if (!PY) {
    t.skip('本机未找到带 Pillow 的 Python，按契约跳过真实看图测试（buildVisionPrompt 与静态守卫仍已覆盖）')
    return
  }
  const vision = await import('../lib/vision.js')
  const { 看图详情, 描述图片明细们, 描述图片们, _resetVisionCacheForTest } = vision
  const 图目录 = 新临时Home('vision-png')
  const p1 = 写PNG夹具(图目录, 'grid-1.png', 'a')
  const p2 = 写PNG夹具(图目录, 'grid-2.png', 'b')
  const p3 = 写PNG夹具(图目录, 'zoom-3.png', 'c')
  const p4 = 写PNG夹具(图目录, 'grid-4.png', 'd')
  const p5 = 写PNG夹具(图目录, 'grid-5.png', 'e')
  // 预检：宿主视觉预处理（bridge/wx_vision.py）在本机 Python 下可用才跑真实看图；不可用按契约 skip 不硬失败。
  const 预检目录 = 新临时Home('vision-preflight')
  const 预检 = 运行Py(join(仓库根, 'bridge', 'wx_vision.py'), ['--src', p1, '--out-dir', 预检目录], 60000)
  let 预检结果 = null
  try { 预检结果 = 解析末行JSON(预检.stdout) } catch {}
  if (!预检结果 || 预检结果.ok !== true) {
    t.skip(`本机图片预处理不可用（${String(预检.stderr || 预检.stdout || '').slice(-200)}），跳过真实看图测试`)
    return
  }
  const 配置 = { 反重力看图: true, 视觉走宿主账号: true, 看图缓存上限: 500 }
  const 长文 = (种子) => `【${种子}】` + Array.from({ length: 18 }, (_, i) => `第${i + 1}格（00:${String(i * 3).padStart(2, '0')}）画面主体清晰、动作由左向右推进，字幕原文逐字抄录，无编造内容。`).join('')
  const 记账目录 = []

  // —— 1) 看图详情(类型='bili_grid', skipAgy) ——
  {
    _resetVisionCacheForTest()
    let agy调用 = 0
    let host调用 = 0
    let 收到提示 = ''
    const 期望 = 长文('看图详情网格')
    const r = await 看图详情(p1, 'bili_grid', 配置, {
      skipAgy: true,
      类型: 'bili_grid',
      agyVision: async () => { agy调用 += 1; return { ok: true, 描述: 'AGY 不应被调用' } },
      hostVision: async (req) => { host调用 += 1; 收到提示 = String(req && req.prompt || ''); return { ok: true, 描述: 期望 } },
    })
    assert.equal(agy调用, 0, 'skipAgy:true 时严禁调用 agyVision')
    assert.equal(host调用, 1, '应走宿主视觉通道一次')
    assert.equal(r.引擎, 'host')
    assert.equal(r.描述, 期望)
    assert.ok(r.描述.length > 100, '长描述应 >100 字')
    assert.match(收到提示, /3×3/, '宿主收到的 prompt 应为 bili_grid 专用提示')
    assert.match(收到提示, /MM:SS/)
    assert.match(收到提示, /时间顺序/)
    assert.equal(/不超过\s*100/.test(收到提示), false)
  }

  // —— 2) 描述图片明细们：按 item.wxKind='bili_grid' 识别（2 张同批也不得合并为普通批识） ——
  {
    _resetVisionCacheForTest()
    let agy调用 = 0
    const host提示们 = []
    const 期望2 = 长文('明细网格二')
    const 期望5 = 长文('明细网格五')
    const 结果 = await 描述图片明细们(
      [{ path: p2, wxKind: 'bili_grid' }, { path: p5, wxKind: 'bili_grid' }],
      配置,
      (m) => 记账目录.push(m),
      {
        skipAgy: true,
        // 两张各自独立准备/看图，顺序与文件名无强绑定；测试显式串行以便按调用顺序核对逐项结果
        concurrency: 1,
        agyVision: async () => { agy调用 += 1; return { ok: true, 描述: 'AGY 不应被调用' } },
        hostVision: async (req) => {
          host提示们.push(String(req && req.prompt || ''))
          return { ok: true, 描述: host提示们.length === 1 ? 期望2 : 期望5 }
        },
      },
    )
    assert.equal(agy调用, 0, '描述图片明细们 skipAgy:true 时严禁调用 agyVision')
    assert.equal(host提示们.length, 2, '两张 bili_grid 应逐张走宿主视觉（不合并批识）')
    assert.ok(host提示们.every((p) => /3×3/.test(p) && /MM:SS/.test(p)), '每张都应使用 bili_grid 专用 prompt')
    assert.equal(结果.length, 2)
    for (const [i, 项] of 结果.entries()) {
      assert.equal(项.ok, true)
      assert.equal(项.engine, 'host')
      assert.equal(项.desc, i === 0 ? 期望2 : 期望5)
      assert.ok(项.desc.length > 100, '明细 desc 完整保留 >100 字')
      assert.equal(/\[图类:/.test(项.desc), false, 'bili 场景不应附加图类标签')
    }
  }

  // —— 3) 描述图片明细们：按 选项.类型='bili_zoom' 识别（item.wxKind 仍是普通 image） ——
  {
    _resetVisionCacheForTest()
    let agy调用 = 0
    let host调用 = 0
    let 收到提示 = ''
    const 期望3 = '小字逐行抄录：' + 长文('明细放大')
    const 结果 = await 描述图片明细们(
      [{ path: p3, wxKind: 'image' }],
      配置,
      null,
      {
        skipAgy: true,
        类型: 'bili_zoom',
        agyVision: async () => { agy调用 += 1; return { ok: true, 描述: 'AGY 不应被调用' } },
        hostVision: async (req) => { host调用 += 1; 收到提示 = String(req && req.prompt || ''); return { ok: true, 描述: 期望3 } },
      },
    )
    assert.equal(agy调用, 0)
    assert.equal(host调用, 1)
    assert.equal(结果.length, 1)
    assert.equal(结果[0].ok, true)
    assert.equal(结果[0].engine, 'host')
    assert.equal(结果[0].desc, 期望3)
    assert.ok(结果[0].desc.length > 100)
    for (const 关键词 of ['小字', 'UI', '图表', '注释']) {
      assert.ok(收到提示.includes(关键词), `选项.类型=bili_zoom 时宿主 prompt 应含「${关键词}」`)
    }
  }

  // —— 4) 描述图片们：透传 skipAgy 与 bili_grid 类型，不调用 agy ——
  {
    _resetVisionCacheForTest()
    let agy调用 = 0
    let host调用 = 0
    let 收到提示 = ''
    const 期望4 = 长文('描述图片们网格')
    const 文本 = await 描述图片们([p4], 'bili_grid', 配置, (m) => 记账目录.push(m), {
      skipAgy: true,
      agyVision: async () => { agy调用 += 1; return { ok: true, 描述: 'AGY 不应被调用' } },
      hostVision: async (req) => { host调用 += 1; 收到提示 = String(req && req.prompt || ''); return { ok: true, 描述: 期望4 } },
    })
    assert.equal(agy调用, 0, '描述图片们 必须透传 skipAgy')
    assert.equal(host调用, 1)
    assert.equal(文本, 期望4, '描述图片们 应完整返回长描述')
    assert.ok(文本.length > 100)
    assert.match(收到提示, /3×3/)
    assert.match(收到提示, /MM:SS/)
  }
})

test('e3 静态守卫：vision.js 的走反重力条件均带 skipAgy 排除；wx_bili.js 视觉调用全部带 skipAgy:true 且不直接使用 agyVision', () => {
  const vision源 = 读仓库('lib/vision.js')
  const 反重力行们 = vision源.split('\n').filter((行) => /const\s+走反重力\s*=/.test(行))
  assert.ok(反重力行们.length >= 2, `vision.js 应至少有 2 处走反重力判定，实际 ${反重力行们.length}`)
  for (const 行 of 反重力行们) {
    assert.ok(/skipAgy|跳反重力/.test(行), `走反重力条件缺少 skipAgy 排除：${行.trim()}`)
  }
  const 跳过定义数 = (vision源.match(/skipAgy\s*===\s*true/g) || []).length
  assert.ok(跳过定义数 >= 2, `vision.js 应至少在 看图详情 / 描述图片明细们 两处显式判定 skipAgy === true，实际 ${跳过定义数}`)
  // 描述图片们 透传选项 到 看图详情
  const 批段起 = vision源.indexOf('export async function 描述图片们')
  assert.ok(批段起 > 0)
  const 批段 = vision源.slice(批段起, 批段起 + 2600)
  assert.ok(/看图详情\(\s*p\s*,\s*类型\s*,\s*配置\s*,\s*选项\s*\)/.test(批段), '描述图片们 应原样透传选项（含 skipAgy）给 看图详情')

  const wxBili路径 = 'lib/host/tools/wx_bili.js'
  assert.ok(存在仓库(wxBili路径), '缺少 lib/host/tools/wx_bili.js')
  const wx源 = 读仓库(wxBili路径)
  const 视觉调用 = [...wx源.matchAll(/(?:描述图片明细们|描述图片们|看图详情)\s*\(/g)]
  assert.ok(视觉调用.length >= 1, 'wx_bili.js 应通过描述图片明细们/看图详情 走宿主视觉')
  const skip总数 = (wx源.match(/skipAgy\s*:\s*true/g) || []).length
  assert.ok(skip总数 >= 视觉调用.length, `wx_bili.js 视觉调用 ${视觉调用.length} 处，skipAgy:true 仅 ${skip总数} 处`)
  for (const m of 视觉调用) {
    const 上下文 = wx源.slice(Math.max(0, m.index - 240), m.index + 520)
    assert.ok(/skipAgy\s*:\s*true/.test(上下文), `视觉调用附近缺少 skipAgy:true：${wx源.slice(m.index, m.index + 90).replace(/\s+/g, ' ')}`)
  }
  assert.equal(/agyVision\s*[\(:=]/.test(wx源), false, 'wx_bili.js 不得直接调用/注入 agyVision')
  assert.equal(/反重力看图\s*:\s*true/.test(wx源), false, 'wx_bili.js 不得强制开启反重力看图')
})

test('e4 网格并发识图：受控并发峰值=3、严格按原网格顺序返回、单项失败不拖垮整批；汇总日志含分阶段耗时', async () => {
  const { 受控并发映射 } = await import('../lib/host/tools/wx_bili.js')
  // 6 张网格，故意让越靠前的越晚完成（完成顺序与网格顺序相反），验证结果仍按原网格顺序排列
  const 延迟们 = [80, 50, 30, 8, 20, 5]
  let 在途 = 0
  let 峰值 = 0
  const 启动顺序 = []
  const 结果 = await 受控并发映射(
    Array.from({ length: 6 }, (_, i) => ({ index: i + 1 })),
    3,
    async (网格, i) => {
      在途 += 1
      峰值 = Math.max(峰值, 在途)
      启动顺序.push(i)
      await new Promise((resolve) => setTimeout(resolve, 延迟们[i]))
      在途 -= 1
      return { ok: true, index: 网格.index, desc: `grid-${网格.index}` }
    },
  )
  assert.equal(峰值, 3, `并发峰值应受控为 3，实际 ${峰值}`)
  assert.deepEqual(启动顺序.slice(0, 3), [0, 1, 2], '前 3 张应先同时启动（不是串行）')
  assert.deepEqual(结果.map((x) => x.index), [1, 2, 3, 4, 5, 6], '返回结果必须保持原网格顺序')
  assert.deepEqual(结果.map((x) => x.desc), ['grid-1', 'grid-2', 'grid-3', 'grid-4', 'grid-5', 'grid-6'])

  // 单项抛错不能拖垮整批：异常位置保留，其余项照常按序返回
  const 容错 = await 受控并发映射([1, 2, 3, 4], 3, async (n) => {
    if (n === 2) throw new Error('vision boom')
    await new Promise((resolve) => setTimeout(resolve, n === 1 ? 15 : 1))
    return { ok: true, n }
  })
  assert.deepEqual(容错[0], { ok: true, n: 1 })
  assert.equal(容错[1].ok, false)
  assert.match(String(容错[1].error), /vision boom/)
  assert.deepEqual(容错[2], { ok: true, n: 3 })
  assert.deepEqual(容错[3], { ok: true, n: 4 })

  // 静态守卫：网格视觉确实走受控并发（3 路），且汇总日志带 fetchMs/framesMs/visionMs/totalMs
  const wx源 = 读仓库('lib/host/tools/wx_bili.js')
  assert.match(wx源, /视觉结果\s*=\s*await\s+受控并发映射\(\s*抽\.grids\s*,\s*3\s*,/, '多张网格应使用并发度 3 的受控并发映射')
  assert.match(
    wx源,
    /\[B站看片\][^\n]*fetchMs=\$\{fetchMs\}[^\n]*framesMs=\$\{抽帧耗时Ms\}[^\n]*visionMs=\$\{视觉耗时Ms\}[^\n]*totalMs=\$\{totalMs\}/,
    '汇总日志应附带分阶段耗时 fetchMs/framesMs/visionMs/totalMs',
  )
})

// ======================================================================
// 4. 智能抽帧：Python wx_bili_frames.py --mode plan（纯均匀退化 + 三源融合 + 配额 + 去重 + 覆盖）
// ======================================================================

const 抽帧脚本 = join(仓库根, 'bridge', 'wx_bili_frames.py')
const 跑计划 = (参数) => {
  const r = 运行Py(抽帧脚本, ['--mode', 'plan', ...参数])
  assert.equal(r.status, 0, `wx_bili_frames.py plan 退出码 ${r.status}：${String(r.stderr || r.stdout || '').slice(-500)}`)
  const o = 解析末行JSON(r.stdout)
  assert.equal(o.ok, true, `plan 输出 ok 应为 true：${JSON.stringify(o)}`)
  assert.ok(Array.isArray(o.times), 'plan 输出应含 times 数组')
  assert.ok(o.counts && typeof o.counts === 'object', 'plan 输出应含 counts 对象')
  return o
}

const 基本不变量 = (o, duration) => {
  const eps = 1e-6
  assert.equal(o.target, o.times.length, 'times 数量应等于 target')
  for (let i = 0; i < o.times.length; i += 1) {
    const t = Number(o.times[i])
    assert.ok(Number.isFinite(t), `times[${i}] 应为有限数字`)
    assert.ok(t >= 0 && t <= duration + eps, `times[${i}]=${t} 应落在 [0, ${duration}]`)
    if (i > 0) assert.ok(t >= o.times[i - 1], `times 应升序：${o.times[i - 1]} → ${t}`)
  }
  const 最小间隔 = Math.max(1.5, duration / (o.target * 2))
  for (let i = 1; i < o.times.length; i += 1) {
    assert.ok(o.times[i] - o.times[i - 1] >= 最小间隔 - 1e-6, `相邻帧间隔应 ≥ ${最小间隔.toFixed(3)} 秒：${o.times[i - 1]} → ${o.times[i]}`)
  }
  assert.equal(o.counts.peak + o.counts.scene + o.counts.uniform, o.target, 'counts 三源之和应等于 target')
  const 配额 = Math.floor(o.target * 0.35)
  assert.ok(o.counts.peak >= 0 && o.counts.peak <= 配额, `counts.peak=${o.counts.peak} 应 ≤ floor(target*0.35)=${配额}`)
  assert.ok(o.counts.scene >= 0 && o.counts.scene <= 配额, `counts.scene=${o.counts.scene} 应 ≤ floor(target*0.35)=${配额}`)
  assert.ok(o.counts.uniform >= 0)
}

test('b1 Python plan：无峰值/场景输入自动退化为纯均匀抽帧，数量=target、升序且覆盖前中后段', async (t) => {
  if (!PY) {
    t.skip('本机无带 Pillow 的 Python，跳过 Python 抽帧脚本测试')
    return
  }
  assert.ok(existsSync(抽帧脚本), '缺少 bridge/wx_bili_frames.py')
  const o = 跑计划(['--duration', '60', '--target', '12'])
  assert.equal(o.target, 12)
  基本不变量(o, 60)
  assert.equal(o.counts.peak, 0, '无 peaks 时不应有峰值帧')
  assert.equal(o.counts.scene, 0, '无 scene 时不应有场景帧')
  assert.equal(o.counts.uniform, 12, '应全部由均匀保底补齐')
  assert.ok(o.times[0] <= 60 * 0.2, `首帧 ${o.times[0]} 应覆盖前段`)
  assert.ok(o.times[o.times.length - 1] >= 60 * 0.8, `末帧 ${o.times[o.times.length - 1]} 应覆盖后段`)
  assert.ok(o.times.some((x) => x >= 60 * 0.35 && x <= 60 * 0.65), '应有中段帧')
  // 均匀退化时相邻间隔应大致等距（不扎堆）
  const 间隔 = o.times.slice(1).map((x, i) => x - o.times[i])
  const 均值 = 间隔.reduce((a, b) => a + b, 0) / 间隔.length
  for (const g of 间隔) assert.ok(g >= 均值 * 0.6 && g <= 均值 * 1.4, `均匀帧间隔 ${g.toFixed(2)} 应接近均值 ${均值.toFixed(2)}`)

  // 长视频（>300 秒，36 帧）同样保持覆盖与最小间隔
  const 长 = 跑计划(['--duration', '600', '--target', '36'])
  基本不变量(长, 600)
  assert.equal(长.counts.uniform, 36)
  assert.ok(长.times[0] <= 600 * 0.15 && 长.times[长.times.length - 1] >= 600 * 0.85)
})

test('b2 Python plan：peaks + scene 三源融合，配额 ≤ floor(target*0.35)，保留高能/切镜且均匀补齐', async (t) => {
  if (!PY) { t.skip('本机无带 Pillow 的 Python'); return }
  assert.ok(existsSync(抽帧脚本), '缺少 bridge/wx_bili_frames.py')
  const peaks = [10, 40, 80, 120, 160, 200, 240, 280]
  const scene = [20, 60, 100, 140, 180, 220, 260, 290]
  const o = 跑计划([
    '--duration', '300', '--target', '27',
    '--peaks', peaks.join(','),
    '--scene', scene.join(','),
  ])
  基本不变量(o, 300)
  const 配额 = Math.floor(27 * 0.35)
  assert.equal(配额, 9)
  assert.ok(o.counts.peak > 0, '应选中高能波峰帧')
  assert.ok(o.counts.scene > 0, '应选中镜头切换帧')
  assert.ok(o.counts.uniform > 0, '应保留均匀保底帧补齐空白时间段')
  assert.ok(o.counts.peak <= 配额 && o.counts.scene <= 配额, '单源不得超过 35% 配额')
  const 命中峰值 = o.times.filter((x) => peaks.some((p) => Math.abs(p - x) < 1e-6)).length
  const 命中场景 = o.times.filter((x) => scene.some((p) => Math.abs(p - x) < 1e-6)).length
  assert.ok(命中峰值 > 0 && 命中峰值 <= 配额, `选中峰值帧 ${命中峰值} 应在 (0, ${配额}]`)
  assert.ok(命中场景 > 0 && 命中场景 <= 配额, `选中场景帧 ${命中场景} 应在 (0, ${配额}]`)
  // 三源分布应覆盖前中后段（前 1/3、中 1/3、后 1/3 各至少 1 帧）
  for (const [lo, hi] of [[0, 100], [100, 200], [200, 300]]) {
    assert.ok(o.times.some((x) => x >= lo && x <= hi), `应覆盖 ${lo}~${hi} 秒区间`)
  }
})

test('b3 Python plan：peaks/scene 各自受 floor(target*0.35) 配额限制，多余候选让位给均匀保底', async (t) => {
  if (!PY) { t.skip('本机无带 Pillow 的 Python'); return }
  assert.ok(existsSync(抽帧脚本), '缺少 bridge/wx_bili_frames.py')
  // 用非整数候选避免与均匀保底时间戳巧合重合，便于核对实际入选来源
  const peaks = [5.1, 17.3, 29.5, 41.7, 53.9, 65.2, 77.4, 89.6, 101.8, 113.1]
  const scene = [11.2, 23.4, 35.6, 47.8, 59.1, 71.3, 83.5, 95.7, 107.9, 119.2]
  const o = 跑计划([
    '--duration', '120', '--target', '10',
    '--peaks', peaks.join(','),
    '--scene', scene.join(','),
  ])
  基本不变量(o, 120)
  const 配额 = Math.floor(10 * 0.35) // 3
  assert.equal(配额, 3)
  const 命中峰值 = o.times.filter((x) => peaks.some((p) => Math.abs(p - x) < 1e-4)).length
  const 命中场景 = o.times.filter((x) => scene.some((p) => Math.abs(p - x) < 1e-4)).length
  assert.equal(命中峰值, o.counts.peak, 'counts.peak 应与实际入选的峰值帧数一致')
  assert.equal(命中场景, o.counts.scene, 'counts.scene 应与实际入选的场景帧数一致')
  assert.ok(命中峰值 <= 配额, `最多从 peaks 取 ${配额} 帧，实际命中 ${命中峰值}`)
  assert.ok(命中场景 <= 配额, `最多从 scene 取 ${配额} 帧，实际命中 ${命中场景}`)
  assert.equal(o.counts.uniform, 10 - o.counts.peak - o.counts.scene)
  assert.ok(o.counts.uniform >= 10 - 配额 * 2, '多余候选应让位给均匀保底帧')
})

test('b4 Python plan：扎堆候选按 max(1.5, duration/(target*2)) 最小间隔去重，仍保持 target 总数', async (t) => {
  if (!PY) { t.skip('本机无带 Pillow 的 Python'); return }
  assert.ok(existsSync(抽帧脚本), '缺少 bridge/wx_bili_frames.py')
  const o = 跑计划([
    '--duration', '120', '--target', '12',
    '--peaks', '10,10.5,11,11.2,50,50.4,90',
    '--scene', '10.1,10.3,50.2,100,100.2',
  ])
  基本不变量(o, 120) // 最小间隔 = max(1.5, 120/24=5)
  assert.equal(o.times.length, 12, '去重后仍应补足 12 帧')
  assert.ok(o.times.filter((x) => x >= 9.5 && x <= 12.5).length <= 1, '10~12 秒扎堆候选最多保留 1 帧')
  assert.ok(o.times.filter((x) => x >= 49.5 && x <= 51).length <= 1, '50 秒附近扎堆候选最多保留 1 帧')
  assert.ok(o.times.filter((x) => x >= 99.5 && x <= 101).length <= 1, '100 秒附近扎堆候选最多保留 1 帧')
  assert.ok(o.counts.uniform >= 8, '扎堆去重后剩余名额由均匀帧补齐')
})

test('b6 Python grid / zoom 真实合成视频：3×3 拼图 1536×864 + MM:SS 水印帧元数据；zoom 抽原分辨率单帧（Pillow/ffmpeg 缺失自动 skip）', async (t) => {
  if (!PY || !FFMPEG) {
    t.skip(`缺少 Pillow Python 或 ffmpeg（PY=${PY || '无'}，FFMPEG=${FFMPEG || '无'}），跳过真实合成视频测试`)
    return
  }
  assert.ok(existsSync(抽帧脚本), '缺少 bridge/wx_bili_frames.py')
  const 媒体目录 = 新临时Home('frames-media')
  const 视频 = join(媒体目录, 'sample.mp4')
  const 合成 = spawnSync(
    FFMPEG,
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=10:duration=20', '-pix_fmt', 'yuv420p', 视频],
    { encoding: 'utf8', timeout: 120000, windowsHide: true },
  )
  assert.equal(合成.status, 0, `ffmpeg 合成测试视频失败：${String(合成.stderr || 合成.error || '').slice(-300)}`)
  assert.ok(existsSync(视频))

  const 读尺寸 = (图片路径) => {
    const r = spawnSync(PY, ['-c', 'from PIL import Image; import sys; im=Image.open(sys.argv[1]); print(f"{im.size[0]}x{im.size[1]}")', 图片路径], {
      encoding: 'utf8', timeout: 30000, windowsHide: true,
    })
    assert.equal(r.status, 0, `Pillow 读取尺寸失败：${String(r.stderr || '').slice(-200)}`)
    return String(r.stdout || '').trim()
  }

  // —— grid：时长 20s、target 9 → 恰好 1 张 3×3 拼图（1536×864），行/列 0-based 填满 ——
  const 拼图目录 = join(媒体目录, 'grid-out')
  const gRun = 运行Py(抽帧脚本, [
    '--mode', 'grid', '--video', 视频, '--out-dir', 拼图目录,
    '--duration', '20', '--target', '9', '--peaks', '5,15', '--scene', '0.5', '--prefix', 'probe',
  ], 180000)
  assert.equal(gRun.status, 0, `grid 退出码 ${gRun.status}：${String(gRun.stderr || gRun.stdout || '').slice(-400)}`)
  const g = 解析末行JSON(gRun.stdout)
  assert.equal(g.ok, true, `grid 应成功：${JSON.stringify(g).slice(0, 500)}`)
  assert.equal(g.target, 9)
  assert.equal(g.times.length, 9)
  assert.equal(g.frames.length, 9)
  assert.equal(g.grids.length, 1, '9 帧应只拼 1 张 3×3 网格图')
  for (let i = 0; i < g.times.length; i += 1) {
    assert.ok(g.times[i] >= 0 && g.times[i] < 20, `grid time ${g.times[i]} 应在 [0,20)`)
    if (i > 0) assert.ok(g.times[i] > g.times[i - 1], 'grid times 应严格升序')
  }
  const 拼图 = g.grids[0]
  assert.equal(拼图.index, 1)
  assert.ok(existsSync(拼图.path), `拼图文件应存在：${拼图.path}`)
  assert.equal(拼图.frames.length, 9)
  const 格子 = new Set(拼图.frames.map((f) => `${f.row},${f.col}`))
  assert.equal(格子.size, 9, '3×3 网格应占满 9 个不同格子')
  for (const f of 拼图.frames) {
    assert.ok(f.row >= 0 && f.row <= 2 && f.col >= 0 && f.col <= 2, `row/col 应为 0..2：${JSON.stringify(f)}`)
    assert.match(String(f.timestamp), /^\d{2,}:\d{2}$/, `timestamp 应为 MM:SS：${f.timestamp}`)
  }
  for (const f of g.frames) assert.match(String(f.timestamp), /^\d{2,}:\d{2}$/)
  const 拼图头 = readFileSync(拼图.path).subarray(0, 3)
  assert.deepEqual([...拼图头], [0xff, 0xd8, 0xff], '拼图应为 JPEG（FF D8 FF）')
  assert.equal(读尺寸(拼图.path), '1536x864', '3×3 拼图总尺寸应为 1536×864（单格 512×288）')

  // —— zoom：在 [2, 6] 秒窗口抽 3 张原分辨率单帧 ——
  const 放大目录 = join(媒体目录, 'zoom-out')
  const zRun = 运行Py(抽帧脚本, [
    '--mode', 'zoom', '--video', 视频, '--out-dir', 放大目录,
    '--start', '2', '--end', '6', '--max-frames', '3', '--duration', '20', '--prefix', 'probe',
  ], 180000)
  assert.equal(zRun.status, 0, `zoom 退出码 ${zRun.status}：${String(zRun.stderr || zRun.stdout || '').slice(-400)}`)
  const z = 解析末行JSON(zRun.stdout)
  assert.equal(z.ok, true, `zoom 应成功：${JSON.stringify(z).slice(0, 500)}`)
  assert.equal(z.start, 2)
  assert.equal(z.end, 6)
  assert.equal(z.frames.length, 3, '窗口 4 秒、max-frames 3 应抽 3 张')
  for (const f of z.frames) {
    assert.ok(f.time >= 2 - 1e-6 && f.time <= 6 + 1e-6, `zoom time ${f.time} 应在窗口内`)
    assert.ok(existsSync(f.path), `zoom 帧文件应存在：${f.path}`)
    assert.match(String(f.timestamp), /^\d{2,}:\d{2}$/)
    assert.equal(读尺寸(f.path), '320x180', 'zoom 应保留原分辨率（不缩放）')
  }
  const 放大时间 = z.frames.map((f) => f.time)
  assert.deepEqual(放大时间, [...放大时间].sort((a, b) => a - b), 'zoom 帧时间应升序')
})

test('b7 scene 检测参数：输入前 -skip_frame nokey；单帧提取输入前 -ss 快速定位；失败/候选缺失回落均匀抽帧', (t) => {
  const 源 = 读仓库('bridge/wx_bili_frames.py')
  const 场景段起 = 源.indexOf('def detect_scene_times')
  const 抽帧段起 = 源.indexOf('def extract_frame')
  assert.ok(场景段起 > 0 && 抽帧段起 > 场景段起, 'wx_bili_frames.py 应包含 detect_scene_times 与 extract_frame')
  const 场景段 = 源.slice(场景段起, 抽帧段起)
  assert.match(场景段, /'-skip_frame',\s*'nokey',\s*'-i'/, 'scene 检测命令应在输入 -i 前加入 -skip_frame nokey')
  const 抽帧段 = 源.slice(抽帧段起, 源.indexOf('# 水印 / 拼图 / 字体', 抽帧段起))
  assert.ok(
    抽帧段.indexOf("'-ss'") >= 0 && 抽帧段.indexOf("'-ss'") < 抽帧段.indexOf("'-i'"),
    '单帧提取 extract_frame 必须把 -ss 放在输入 -i 之前快速定位',
  )
  if (!PY) {
    t.diagnostic('本机未找到带 Pillow 的 Python，跳过 ffmpeg 参数行为探针（静态参数断言已覆盖）')
    return
  }
  // 行为探针：monkeypatch subprocess.run，核对 detect_scene_times 的实参顺序、showinfo 解析、
  // extract_frame 三次回退均用输入前 -ss、以及 ffmpeg 失败后 detect_scene_times 返回 [] 且 plan_frames 均匀补齐。
  const 探针 = join(临时根, 'probe_frame_args.py')
  writeFileSync(探针, [
    'import importlib.util',
    'import json',
    'import sys',
    'import tempfile',
    'from pathlib import Path',
    '',
    'spec = importlib.util.spec_from_file_location("wx_bili_frames_under_test", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    '',
    'class Result:',
    '    def __init__(self, returncode=0, stdout=b"", stderr=b""):',
    '        self.returncode = returncode',
    '        self.stdout = stdout',
    '        self.stderr = stderr',
    '',
    'calls = []',
    'scene_lines = [',
    '    b"[Parsed_showinfo_1 @ 0x1] n:0 pts_time:5.5 pos:1 fmt:yuv420p",',
    '    b"[Parsed_showinfo_1 @ 0x1] n:1 pts_time:12.25 pos:2 fmt:yuv420p",',
    '    b"[Parsed_showinfo_1 @ 0x1] n:2 pts_time:41.75 pos:3 fmt:yuv420p",',
    ']',
    'def fake_scene_run(cmd, **kwargs):',
    '    calls.append(list(cmd))',
    '    return Result(stderr=b"\\r\\n".join(scene_lines))',
    '',
    'mod.subprocess.run = fake_scene_run',
    'scene_times = mod.detect_scene_times("dummy-scene.mp4", duration=30)',
    'scene_cmd = calls[0] if calls else []',
    '',
    'attempts = []',
    'def fake_extract_run(cmd, **kwargs):',
    '    attempts.append(list(cmd))',
    '    if len(attempts) < 3:',
    '        return Result(returncode=1)',
    '    out = Path(cmd[-1])',
    '    out.parent.mkdir(parents=True, exist_ok=True)',
    '    out.write_bytes(b"\\xff\\xd8\\xff\\xd9")',
    '    return Result(returncode=0)',
    '',
    'mod.subprocess.run = fake_extract_run',
    'with tempfile.TemporaryDirectory() as td:',
    '    out_path = Path(td) / "frame.jpg"',
    '    extracted = mod.extract_frame("dummy-zoom.mp4", 2.5, out_path)',
    '',
    'mod.subprocess.run = lambda cmd, **kwargs: Result(returncode=1, stderr=b"decode failed")',
    'failed_scene = mod.detect_scene_times("dummy-bad.mp4", duration=30)',
    'fallback = mod.plan_frames(30, 6, peaks=[], scene=failed_scene)',
    '',
    'print(json.dumps({',
    '    "sceneCmd": scene_cmd,',
    '    "sceneTimes": scene_times,',
    '    "attempts": attempts,',
    '    "extracted": bool(extracted),',
    '    "failedScene": failed_scene,',
    '    "fallback": fallback,',
    '}))',
  ].join('\n'))
  const r = 运行Py(探针, [抽帧脚本])
  assert.equal(r.status, 0, `ffmpeg 参数探针退出码 ${r.status}：${String(r.stderr || r.stdout || '').slice(-500)}`)
  const o = 解析末行JSON(r.stdout)
  const 场景命令 = o.sceneCmd
  const 跳过下标 = 场景命令.indexOf('-skip_frame')
  const nokey下标 = 场景命令.indexOf('nokey')
  const 输入下标 = 场景命令.indexOf('-i')
  assert.ok(跳过下标 >= 0, `scene 检测命令缺少 -skip_frame：${JSON.stringify(场景命令)}`)
  assert.equal(nokey下标, 跳过下标 + 1, `-skip_frame 后应紧跟 nokey：${JSON.stringify(场景命令)}`)
  assert.ok(nokey下标 < 输入下标, `-skip_frame nokey 必须在 -i 输入之前：${JSON.stringify(场景命令)}`)
  assert.deepEqual(o.sceneTimes, [5.5, 12.25], '应解析 showinfo pts_time 并过滤 duration 之外的候选')
  assert.equal(o.extracted, true, '第三次回退应成功写出单帧')
  assert.equal(o.attempts.length, 3, '前两次失败后应回退到稍早位置重试，共 3 次尝试')
  for (const 命令 of o.attempts) {
    const ss下标 = 命令.indexOf('-ss')
    const i下标 = 命令.indexOf('-i')
    assert.ok(ss下标 >= 0 && ss下标 < i下标, `单帧提取必须用输入前 -ss 快速定位：${JSON.stringify(命令)}`)
  }
  assert.deepEqual(o.failedScene, [], 'scene 检测失败应静默返回 []')
  assert.equal(o.fallback.ok, true)
  assert.equal(o.fallback.counts.scene, 0)
  assert.equal(o.fallback.counts.uniform, 6, '候选缺失/失败时应由均匀抽帧补满 target')
  assert.equal(o.fallback.times.length, 6)
})

// ======================================================================
// 5. WBI 签名 / 时长分档 / URL 白名单与输入解析
// ======================================================================

const WBI_IMG = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png'
const WBI_SUB = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
const WBI_KNOWN_MIXIN = 'ea1db124af3c7062474693fa704f4ff8'

test('a1 WBI 签名：extractWbiKey 32 位 mixin 确定性、signWbiParams 稳定 wts 与 32 位 hex w_rid、改参/改时间变化、字符过滤生效', async () => {
  const { extractWbiKey, signWbiParams } = await import('../lib/bili_video.js')

  // mixinKey：img_key + sub_key 按 WBI 乱序表映射后的 32 位十六进制
  const mix = extractWbiKey(WBI_IMG, WBI_SUB)
  assert.equal(typeof mix, 'string')
  assert.equal(mix.length, 32)
  assert.match(mix, /^[0-9a-f]{32}$/)
  assert.equal(mix, WBI_KNOWN_MIXIN, '已知 img/sub 应生成标准 mixinKey')
  assert.equal(extractWbiKey(WBI_IMG, WBI_SUB), mix, '同输入应确定')
  assert.equal(extractWbiKey(WBI_SUB, WBI_IMG) !== mix, true, '交换 img/sub 应产生不同 mixinKey')
  for (const 坏 of [
    ['', ''],
    ['http://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', WBI_SUB],
    [WBI_IMG, 'https://i0.hdslb.com/bfs/wbi/not-a-32-hex.png'],
    [WBI_IMG, null],
  ]) {
    assert.equal(extractWbiKey(坏[0], 坏[1]), null, `非法 WBI 输入应返回 null：${JSON.stringify(坏)}`)
  }

  const 参数 = { foo: '114', bar: '514', baz: 1919810 }
  const 时间 = 1700000000
  const a = signWbiParams(参数, WBI_IMG, WBI_SUB, 时间)
  assert.equal(String(a.wts), String(时间), 'wts 应为传入时间戳')
  assert.match(a.w_rid, /^[0-9a-f]{32}$/, 'w_rid 应为 32 位小写 hex')
  assert.equal(a.foo, '114')
  assert.equal(a.bar, '514')
  assert.equal(a.baz, '1919810')
  assert.deepEqual(signWbiParams(参数, WBI_IMG, WBI_SUB, 时间), a, '同参数同时间签名应稳定')

  // 改参数 → w_rid 变化
  const 改参 = signWbiParams({ ...参数, foo: '115' }, WBI_IMG, WBI_SUB, 时间)
  assert.notEqual(改参.w_rid, a.w_rid, '改参数后 w_rid 应变化')
  const 增参 = signWbiParams({ ...参数, extra: '1' }, WBI_IMG, WBI_SUB, 时间)
  assert.notEqual(增参.w_rid, a.w_rid, '增参数后 w_rid 应变化')
  // 改时间 → wts 与 w_rid 变化
  const 改时 = signWbiParams(参数, WBI_IMG, WBI_SUB, 时间 + 1)
  assert.equal(String(改时.wts), String(时间 + 1))
  assert.notEqual(改时.w_rid, a.w_rid, '改时间戳后 w_rid 应变化')

  // 字符过滤：值里的 ! ' ( ) * 会被剔除，等价于干净串；输出参数同样已过滤
  const 脏 = signWbiParams({ keyword: "a!b'c(d)e*f", num: '1*2!3' }, WBI_IMG, WBI_SUB, 时间)
  const 净 = signWbiParams({ keyword: 'abcdef', num: '123' }, WBI_IMG, WBI_SUB, 时间)
  assert.equal(脏.keyword, 'abcdef', '输出值应已剔除 [!\'()*]')
  assert.equal(脏.num, '123')
  assert.equal(脏.w_rid, 净.w_rid, '字符过滤后签名应与干净串一致')
  const 异 = signWbiParams({ keyword: 'abcdeg', num: '123' }, WBI_IMG, WBI_SUB, 时间)
  assert.notEqual(异.w_rid, 净.w_rid)
  // 非法 WBI 密钥导致无法签名
  assert.throws(() => signWbiParams({}, 'https://evil.com/a.png', WBI_SUB, 时间), /WBI_UNAVAILABLE|WBI/i)
})

test('b0 resolveBiliTargetFrames / resolveBiliFramePlan：standard 9/18/27、detailed 12..16/27/36..45，maxFrames 夹 9..54 默认 36', async () => {
  const { resolveBiliTargetFrames, resolveBiliFramePlan } = await import('../lib/bili_video.js')

  // standard：≤60 → 9；≤300 → 18；>300 → 27
  assert.equal(resolveBiliTargetFrames(30, 'standard'), 9)
  assert.equal(resolveBiliTargetFrames(60, 'standard'), 9)
  assert.equal(resolveBiliTargetFrames(61, 'standard'), 18)
  assert.equal(resolveBiliTargetFrames(300, 'standard'), 18)
  assert.equal(resolveBiliTargetFrames(301, 'standard'), 27)
  assert.equal(resolveBiliTargetFrames(3600, 'standard'), 27)
  assert.equal(resolveBiliTargetFrames(3600, 'standard', 9), 9)
  assert.equal(resolveBiliTargetFrames(3600, 'standard', 100), 27)

  // detailed short：clamp(ceil(d/4), 12, 16)
  assert.equal(resolveBiliTargetFrames(20, 'detailed'), 12)
  assert.equal(resolveBiliTargetFrames(48, 'detailed'), 12)
  assert.equal(resolveBiliTargetFrames(52, 'detailed'), 13)
  assert.equal(resolveBiliTargetFrames(56, 'detailed'), 14)
  assert.equal(resolveBiliTargetFrames(60, 'detailed'), 15)
  assert.equal(resolveBiliTargetFrames(64, 'detailed'), 27, '超过 60 秒进入 medium 档 27 帧')
  assert.equal(resolveBiliTargetFrames(120, 'detailed'), 27, '超过 60 秒进入 medium 档 27 帧')
  assert.equal(resolveBiliTargetFrames(30, 'detailed', 9), 9, '短档也受 maxFrames 上限约束')
  assert.equal(resolveBiliTargetFrames(30, 'detailed', 12), 12)

  // detailed medium：27
  assert.equal(resolveBiliTargetFrames(61, 'detailed'), 27)
  assert.equal(resolveBiliTargetFrames(300, 'detailed'), 27)
  assert.equal(resolveBiliTargetFrames(300, 'detailed', 45), 27)
  assert.equal(resolveBiliTargetFrames(300, 'detailed', 9), 9)

  // detailed long：maxFrames>36 ? min(maxFrames,45) : 36；target=min(base,maxFrames)
  assert.equal(resolveBiliTargetFrames(301, 'detailed'), 36)
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 36), 36)
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 40), 40)
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 45), 45)
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 54), 45)
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 100), 45, '非法 100 夹到 54 后长档上限 45')
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 0), 9, '0 夹到下限 9')
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 9), 9)
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 30), 30)
  assert.equal(resolveBiliTargetFrames(600, 'detailed', 'abc'), 36, '非数字回默认 36')
  assert.equal(resolveBiliTargetFrames(600, 'detailed', undefined), 36)
  assert.equal(resolveBiliTargetFrames(600, 'standard', 'abc'), 27)

  // plan 结构
  const p1 = resolveBiliFramePlan(30, 'detailed', 36)
  assert.equal(p1.tier, 'short')
  assert.equal(p1.detail, 'detailed')
  assert.equal(p1.maxFrames, 36)
  assert.equal(p1.target, 12)
  assert.equal(p1.grids, Math.ceil(12 / 9))
  const p2 = resolveBiliFramePlan(120, 'detailed', 45)
  assert.equal(p2.tier, 'medium')
  assert.equal(p2.target, 27)
  assert.equal(p2.grids, 3)
  const p3 = resolveBiliFramePlan(600, 'detailed', 45)
  assert.equal(p3.tier, 'long')
  assert.equal(p3.target, 45)
  assert.equal(p3.grids, 5)
  const p4 = resolveBiliFramePlan(600, 'detailed', 100)
  assert.equal(p4.maxFrames, 54)
  assert.equal(p4.base, 45)
  assert.equal(p4.target, 45)
  assert.equal(p4.grids, 5)
  const p5 = resolveBiliFramePlan(600, 'detailed', 0)
  assert.equal(p5.maxFrames, 9)
  assert.equal(p5.base, 36)
  assert.equal(p5.target, 9)
  assert.equal(p5.grids, 1)
  const p6 = resolveBiliFramePlan(600, 'bogus', 36)
  assert.equal(p6.detail, 'detailed', '非法档位回落 detailed')
  assert.equal(p6.target, 36)
  const p7 = resolveBiliFramePlan(0, 'detailed', 36)
  assert.equal(p7.tier, 'short')
  assert.equal(p7.target, 12, '时长缺失/0 时按短档下限 12 帧')
})

test('b5 isAllowedBiliUrl 与 parseBiliVideoInput：白名单/防私网/短链 mock 展开/拒绝非法 page', async () => {
  const { isAllowedBiliUrl, parseBiliVideoInput } = await import('../lib/bili_video.js')

  for (const ok of [
    'https://www.bilibili.com/video/BV1ds11zQEJo',
    'https://m.bilibili.com/video/BV1ds11zQEJo?p=2',
    'https://bilibili.com/video/BV1ds11zQEJo',
    'https://api.bilibili.com/x/web-interface/view?bvid=BV1ds11zQEJo',
    'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
    'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/1.mp4',
    'https://foo.bilivideo.cn/a.mp4',
    'https://foo.akamaized.net/a.m4s',
  ]) {
    assert.equal(isAllowedBiliUrl(ok), true, `应允许 ${ok}`)
  }
  for (const bad of [
    'http://www.bilibili.com/video/BV1ds11zQEJo',
    'https://evil.com/video/BV1ds11zQEJo',
    'https://evilbilibili.com/x',
    'https://bilibili.com.evil.com/x',
    'https://127.0.0.1/x',
    'https://10.0.0.1/x',
    'https://192.168.1.1/x',
    'https://[::1]/x',
    'https://localhost/x',
    'https://user:pass@www.bilibili.com/x',
    'https://www.bilibili.com:8443/x',
    'ftp://www.bilibili.com/x',
    'file:///C:/x',
    'javascript:alert(1)',
    '//www.bilibili.com/x',
    '',
    null,
    undefined,
    123,
  ]) {
    assert.equal(isAllowedBiliUrl(bad), false, `应拒绝 ${String(bad)}`)
  }
  // 短链仅 allowShort 放行
  assert.equal(isAllowedBiliUrl('https://b23.tv/AbC123'), false)
  assert.equal(isAllowedBiliUrl('https://b23.tv/AbC123', { allowShort: true }), true)
  assert.equal(isAllowedBiliUrl('https://b23.tv.evil.com/AbC123', { allowShort: true }), false)
  assert.equal(isAllowedBiliUrl('https://evil.com/b23.tv/AbC123', { allowShort: true }), false)

  // 裸 BV / 裸 av / 大小写
  const bv = await parseBiliVideoInput('BV1ds11zQEJo')
  assert.equal(bv.ok, true)
  assert.equal(bv.bvid, 'BV1ds11zQEJo')
  assert.equal(bv.page, 1)
  assert.equal(bv.source, 'bv')
  assert.equal(bv.canonicalUrl, 'https://www.bilibili.com/video/BV1ds11zQEJo/?p=1')
  const bv2 = await parseBiliVideoInput('  bv1ds11zQEJo  ', { page: 3 })
  assert.equal(bv2.ok, true)
  assert.equal(bv2.bvid, 'BV1ds11zQEJo')
  assert.equal(bv2.page, 3)
  const av = await parseBiliVideoInput('av170001', { page: 2 })
  assert.equal(av.ok, true)
  assert.equal(av.bvid, '')
  assert.equal(av.aid, 170001)
  assert.equal(av.page, 2)
  assert.equal(av.canonicalUrl, 'https://www.bilibili.com/video/av170001/?p=2')

  // 完整 URL：?p= 解析；显式 page 优先
  const u1 = await parseBiliVideoInput('https://www.bilibili.com/video/BV1ds11zQEJo?p=4')
  assert.equal(u1.ok, true)
  assert.equal(u1.page, 4)
  assert.equal(u1.source, 'url')
  assert.equal(u1.urlPage, 4)
  const u2 = await parseBiliVideoInput('https://www.bilibili.com/video/BV1ds11zQEJo?p=4', { page: 2 })
  assert.equal(u2.ok, true)
  assert.equal(u2.page, 2)
  assert.equal(u2.urlPage, 4)
  const uav = await parseBiliVideoInput('https://www.bilibili.com/video/av170001?p=2')
  assert.equal(uav.ok, true)
  assert.equal(uav.aid, 170001)
  assert.equal(uav.page, 2)

  // 非法 page
  for (const badPage of [0, -1, 1.5, 101, 'abc', '2a', {}]) {
    const r = await parseBiliVideoInput('BV1ds11zQEJo', { page: badPage })
    assert.equal(r.ok, false, `显式 page=${JSON.stringify(badPage)} 应拒绝`)
    assert.equal(r.reason, 'invalid_page')
  }
  const badUrlPage = await parseBiliVideoInput('https://www.bilibili.com/video/BV1ds11zQEJo?p=0')
  assert.equal(badUrlPage.ok, false)
  assert.equal(badUrlPage.reason, 'invalid_page')

  // 短链 mock 展开（绝不访问真实网络）
  let shortCalls = 0
  const home = 新临时Home('parse-short')
  const fetcher = async (url) => {
    shortCalls += 1
    assert.match(String(url), /^https:\/\/b23\.tv\//)
    return new Response(null, { status: 302, headers: { location: 'https://www.bilibili.com/video/BV1ds11zQEJo?p=3' } })
  }
  const short = await parseBiliVideoInput('https://b23.tv/AbC123?share_source=copy_web', { dshHome: home, fetcher })
  assert.equal(short.ok, true, JSON.stringify(short))
  assert.equal(short.source, 'short')
  assert.equal(short.bvid, 'BV1ds11zQEJo')
  assert.equal(short.page, 3)
  assert.equal(shortCalls, 1)
  // 短链跳到非白名单 → 拒绝
  const evilRedirect = await parseBiliVideoInput('https://b23.tv/AbC123', {
    dshHome: home,
    fetcher: async () => new Response(null, { status: 302, headers: { location: 'https://evil.com/video/BV1ds11zQEJo' } }),
  })
  assert.equal(evilRedirect.ok, false)
  assert.equal(evilRedirect.reason, 'redirect_not_allowed')
  // http / 非白名单 / userinfo / 非法输入拒绝
  assert.equal((await parseBiliVideoInput('http://www.bilibili.com/video/BV1ds11zQEJo')).ok, false)
  assert.equal((await parseBiliVideoInput('https://evil.com/video/BV1ds11zQEJo')).ok, false)
  assert.equal((await parseBiliVideoInput('https://user:pass@www.bilibili.com/video/BV1ds11zQEJo')).ok, false)
  for (const bad of ['', '   ', 'hello', null, undefined, 123, {}]) {
    assert.equal((await parseBiliVideoInput(bad)).ok, false, `非法输入 ${JSON.stringify(bad)} 应拒绝`)
  }
  // 短链展开遇 412 → 写暂停锁
  const lockHome = 新临时Home('parse-lock')
  const locked = await parseBiliVideoInput('https://b23.tv/AbC123', {
    dshHome: lockHome,
    fetcher: async () => new Response('', { status: 412 }),
  })
  assert.equal(locked.ok, false)
  assert.equal(locked.paused, true)
  assert.equal(existsSync(join(lockHome, 'wechat-bili', 'pause.json')), true)
})

// ======================================================================
// 6. 风控持久暂停锁 / nav 公开密钥特例 / 观影缓存
// ======================================================================

test('c1 风控持久暂停锁：HTTP 412/401/403/429、JSON 风控码与 v_voucher/验证码立即落盘，后续请求零网络，清锁后恢复', async () => {
  const bili = await import('../lib/bili_video.js')
  const { fetchBiliView, fetchBiliHotReplies, getBiliPauseState, clearBiliPauseState } = bili
  const BV = 'BV1ds11zQEJo'
  const json = (obj, status = 200, headers = { 'content-type': 'application/json' }) => new Response(JSON.stringify(obj), { status, headers })

  const 用例们 = [
    { 名: 'HTTP 412', 响应: () => new Response('', { status: 412 }), 原因: 'HTTP_412', code: null, status: 412 },
    { 名: 'HTTP 401', 响应: () => new Response('', { status: 401 }), 原因: 'HTTP_401', code: null, status: 401 },
    { 名: 'HTTP 403', 响应: () => new Response('', { status: 403 }), 原因: 'HTTP_403', code: null, status: 403 },
    { 名: 'HTTP 429', 响应: () => new Response('', { status: 429 }), 原因: 'HTTP_429', code: null, status: 429 },
    { 名: 'JSON -412', 响应: () => json({ code: -412, message: '请求被拦截' }), 原因: 'API_-412', code: -412, status: 200 },
    { 名: 'JSON -352', 响应: () => json({ code: -352, message: '风控校验失败' }), 原因: 'API_-352', code: -352, status: 200 },
    { 名: 'JSON -509', 响应: () => json({ code: -509, message: '请求过于频繁' }), 原因: 'API_-509', code: -509, status: 200 },
    { 名: 'JSON -101', 响应: () => json({ code: -101, message: '账号未登录' }), 原因: 'API_-101', code: -101, status: 200 },
    { 名: 'JSON -111', 响应: () => json({ code: -111, message: 'csrf 校验失败' }), 原因: 'API_-111', code: -111, status: 200 },
    { 名: 'JSON -403', 响应: () => json({ code: -403, message: '访问权限不足' }), 原因: 'API_-403', code: -403, status: 200 },
    { 名: 'v_voucher', 响应: () => json({ code: 0, data: { v_voucher: 'voucher_demo_abc' } }), 原因: 'RISK_CONTROL', code: 0, status: 200 },
    { 名: '验证码 HTML', 响应: () => new Response('<html><body>请完成安全验证（验证码）</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }), 原因: 'RISK_CONTROL', code: null, status: 200 },
  ]

  for (const 例 of 用例们) {
    const home = 新临时Home('risk')
    let calls = 0
    const fetcher = async () => {
      calls += 1
      return 例.响应()
    }
    const r = await fetchBiliView({ bvid: BV, dshHome: home, fetcher })
    assert.equal(r.ok, false, `${例.名}：应返回失败`)
    assert.equal(r.paused, true, `${例.名}：应标记 paused`)
    assert.match(String(r.说 || ''), /暂停/, `${例.名}：文案应提示已暂停`)
    const pauseFile = join(home, 'wechat-bili', 'pause.json')
    assert.ok(existsSync(pauseFile), `${例.名}：应落盘 pause.json`)
    const raw = JSON.parse(readFileSync(pauseFile, 'utf8'))
    assert.equal(raw.version, 1)
    assert.equal(raw.paused, true)
    assert.equal(raw.reason, 例.原因, `${例.名}：暂停原因`)
    if (例.code !== null) assert.equal(raw.code, 例.code)
    if (例.status !== null) assert.equal(raw.status, 例.status)
    assert.ok(raw.at, '应记录 ISO 时间')
    assert.ok(Number.isFinite(raw.ts) && raw.ts > 0, '应记录毫秒时间戳')
    const st = getBiliPauseState({ dshHome: home })
    assert.equal(st.paused, true)
    assert.equal(st.reason, 例.原因)
    assert.equal(st.path, pauseFile)
    assert.equal(calls, 1, `${例.名}：首次请求应只发 1 次网络`)

    // 已暂停后再次请求：零网络（fetchBiliView / fetchBiliHotReplies / getBiliWbiKeys 一律拦截）
    const r2 = await fetchBiliView({ bvid: BV, dshHome: home, fetcher })
    assert.equal(r2.ok, false)
    assert.equal(r2.paused, true)
    assert.equal(r2.reason, 例.原因)
    const r3 = await fetchBiliHotReplies({ bvid: BV, aid: 170001, dshHome: home, fetcher })
    assert.equal(r3.ok, false)
    assert.equal(r3.paused, true)
    const r4 = await bili.getBiliWbiKeys({ dshHome: home, fetcher })
    assert.equal(r4.ok, false)
    assert.equal(r4.paused, true)
    assert.equal(calls, 1, `${例.名}：暂停锁生效后不得再发任何网络请求`)
    assert.equal((JSON.stringify(r2) + JSON.stringify(r3) + JSON.stringify(r4)).includes('voucher_demo_abc'), false, '响应不得回显 v_voucher')

    // 清锁后恢复网络
    const cl = clearBiliPauseState({ dshHome: home })
    assert.equal(cl.ok, true)
    assert.equal(cl.cleared, true)
    assert.equal(cl.hadLock, true)
    assert.equal(existsSync(pauseFile), false)
    assert.equal(getBiliPauseState({ dshHome: home }).paused, false)
    let 恢复调用 = 0
    const 恢复 = await fetchBiliView({
      bvid: BV,
      dshHome: home,
      fetcher: async () => {
        恢复调用 += 1
        return json({ code: 0, data: { bvid: BV, aid: 170001, title: '恢复读取', duration: 10, cid: 9, pages: [{ page: 1, cid: 9, duration: 10 }] } })
      },
    })
    assert.equal(恢复.ok, true, `${例.名}：清锁后应恢复读取`)
    assert.equal(恢复.data.title, '恢复读取')
    assert.equal(恢复调用, 1)
  }

  // fetchBiliHotReplies 自身遇到风控也写锁
  const hotHome = 新临时Home('risk-hot')
  let hotCalls = 0
  const hot = await fetchBiliHotReplies({
    bvid: BV,
    aid: 170001,
    dshHome: hotHome,
    fetcher: async () => {
      hotCalls += 1
      return new Response('', { status: 412 })
    },
  })
  assert.equal(hot.ok, false)
  assert.equal(hot.paused, true)
  assert.equal(hotCalls, 1)
  assert.equal(getBiliPauseState({ dshHome: hotHome }).paused, true)
  assert.equal(existsSync(join(hotHome, 'wechat-bili', 'pause.json')), true)
  const hot2 = await fetchBiliHotReplies({ bvid: BV, aid: 170001, dshHome: hotHome, fetcher: async () => { hotCalls += 1; return new Response('[]', { status: 200 }) } })
  assert.equal(hot2.paused, true)
  assert.equal(hotCalls, 1, '热评入口命中暂停锁同样零网络')
})

test('c2 暂停锁 API：set 字段/URL 脱敏、get 对损坏文件保守暂停、clear 幂等、resumeBiliPause 无旧插件也能清内置锁', async () => {
  const { setBiliPauseState, getBiliPauseState, clearBiliPauseState, resolveBiliPaths } = await import('../lib/bili_video.js')
  const home = 新临时Home('pause-api')
  const paths = resolveBiliPaths({ dshHome: home })
  assert.equal(paths.pauseFile, join(home, 'wechat-bili', 'pause.json'))
  assert.equal(getBiliPauseState({ dshHome: home }).paused, false, '无文件=未暂停')
  assert.equal(getBiliPauseState({ dshHome: home }).reason, '')
  const cl0 = clearBiliPauseState({ dshHome: home })
  assert.equal(cl0.ok, true)
  assert.equal(cl0.hadLock, false, 'clear 幂等')

  const now = 1766160000000
  const set = setBiliPauseState(
    { reason: 'HTTP_429', code: -412, status: 429, url: 'https://api.bilibili.com/x/web-interface/view?bvid=BV1ds11zQEJo&token=secret_value' },
    { dshHome: home, now },
  )
  assert.equal(set.ok, true)
  assert.equal(set.paused, true)
  assert.ok(existsSync(paths.pauseFile))
  const raw = JSON.parse(readFileSync(paths.pauseFile, 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(raw.paused, true)
  assert.equal(raw.reason, 'HTTP_429')
  assert.equal(raw.code, -412)
  assert.equal(raw.status, 429)
  assert.equal(raw.ts, now)
  assert.ok(raw.at)
  assert.equal(String(raw.url || '').includes('secret_value'), false, '暂停锁不得保存查询参数里的敏感值')
  assert.equal(String(raw.url || '').includes('?'), false, '暂停锁 URL 只保留 origin+path')
  const st = getBiliPauseState({ dshHome: home })
  assert.equal(st.paused, true)
  assert.equal(st.reason, 'HTTP_429')
  assert.equal(st.code, -412)
  assert.equal(st.status, 429)
  assert.equal(st.ts, now)
  assert.equal(st.path, paths.pauseFile)

  // 损坏 / 非法内容保守按已暂停处理
  writeFileSync(paths.pauseFile, '{broken json', 'utf8')
  const corrupt = getBiliPauseState({ dshHome: home })
  assert.equal(corrupt.paused, true)
  assert.equal(corrupt.reason, 'PAUSE_STATE_CORRUPT')
  writeFileSync(paths.pauseFile, JSON.stringify({ paused: false }), 'utf8')
  assert.equal(getBiliPauseState({ dshHome: home }).paused, true, 'paused 非 true 的异常记录也应保守暂停')
  writeFileSync(paths.pauseFile, JSON.stringify({ paused: true, reason: 'API_-352', ts: 123 }), 'utf8')
  assert.equal(getBiliPauseState({ dshHome: home }).paused, true)
  assert.equal(getBiliPauseState({ dshHome: home }).reason, 'API_-352')

  // 无旧插件 CLI：resumeBiliPause 仍应成功并清掉内置 pause.json
  setBiliPauseState({ reason: 'HTTP_412', status: 412 }, { dshHome: home })
  assert.equal(existsSync(paths.pauseFile), true)
  const { resumeBiliPause } = await import('../lib/bili_qr.js')
  const res = await resumeBiliPause({ dshHome: home, skipCli: true })
  assert.equal(res.ok, true, `resumeBiliPause 应成功：${JSON.stringify(res)}`)
  assert.equal(res.pauseCleared, true)
  assert.equal(existsSync(paths.pauseFile), false, 'resumeBiliPause 应清除内置 pause.json')
  assert.equal(getBiliPauseState({ dshHome: home }).paused, false)
  const cl2 = clearBiliPauseState({ dshHome: home })
  assert.equal(cl2.ok, true)
  assert.equal(cl2.hadLock, false)
})

test('c3 nav 匿名 code=-101 且带 wbi_img 属公开密钥特例：正常缓存不写暂停锁；fetchBiliSubtitle 签名流程同样不误锁', async () => {
  const bili = await import('../lib/bili_video.js')
  const { getBiliWbiKeys, fetchBiliSubtitle, getBiliPauseState, resetBiliVideoRuntimeForTest } = bili
  const home = 新临时Home('wbi-nav')
  resetBiliVideoRuntimeForTest()
  let navCalls = 0
  const navFetcher = async (url) => {
    const u = String(url)
    assert.match(u, /^https:\/\/api\.bilibili\.com\/x\/web-interface\/nav/)
    navCalls += 1
    return new Response(JSON.stringify({ code: -101, message: '账号未登录', data: { isLogin: false, wbi_img: { img_url: WBI_IMG, sub_url: WBI_SUB } } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const w1 = await getBiliWbiKeys({ dshHome: home, fetcher: navFetcher, now: 1000000 })
  assert.equal(w1.ok, true, `匿名 nav + wbi_img 应正常返回密钥：${JSON.stringify(w1)}`)
  assert.equal(w1.imgUrl, WBI_IMG)
  assert.equal(w1.subUrl, WBI_SUB)
  assert.equal(w1.cached, false)
  assert.equal(navCalls, 1)
  assert.equal(getBiliPauseState({ dshHome: home }).paused, false, 'nav -101 + wbi_img 不得误写暂停锁')
  assert.equal(existsSync(join(home, 'wechat-bili', 'pause.json')), false)
  // 12h 内命中进程内缓存，零网络
  const w2 = await getBiliWbiKeys({ dshHome: home, fetcher: navFetcher, now: 1000000 + 3600 * 1000 })
  assert.equal(w2.ok, true)
  assert.equal(w2.cached, true)
  assert.equal(navCalls, 1, 'WBI 密钥缓存命中不应再请求 nav')

  // fetchBiliSubtitle：nav -101 + wbi_img → WBI 签名请求 player/wbi/v2 → 拉字幕 JSON，全程不锁
  resetBiliVideoRuntimeForTest()
  const home2 = 新临时Home('wbi-subtitle')
  const subJsonUrl = 'https://i0.hdslb.com/bfs/subtitle/abc123.json'
  let subCalls = 0
  const subFetcher = async (url) => {
    const u = String(url)
    subCalls += 1
    if (u.includes('/x/web-interface/nav')) {
      return new Response(JSON.stringify({ code: -101, data: { wbi_img: { img_url: WBI_IMG, sub_url: WBI_SUB } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.includes('/x/player/wbi/v2')) {
      const q = new URL(u).searchParams
      assert.equal(q.get('bvid'), 'BV1ds11zQEJo')
      assert.equal(q.get('cid'), '12345')
      assert.equal(String(q.get('wts')), '1700000000')
      assert.match(String(q.get('w_rid') || ''), /^[0-9a-f]{32}$/, 'player 请求应携带 WBI 签名 w_rid')
      return new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [{ lan: 'zh-CN', subtitle_url: subJsonUrl }] } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (u.startsWith(subJsonUrl)) {
      return new Response(JSON.stringify({ body: [{ from: 1.5, to: 3, content: '第一句' }, { from: 0, to: 1, content: '第零句' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`unexpected url: ${u}`)
  }
  const sr = await fetchBiliSubtitle({ bvid: 'BV1ds11zQEJo', cid: 12345, dshHome: home2, fetcher: subFetcher, timestampSec: 1700000000 })
  assert.equal(sr.ok, true, `字幕读取应成功：${JSON.stringify(sr)}`)
  assert.equal(sr.route, 'A1')
  assert.equal(sr.segments.length, 2)
  assert.equal(sr.segments[0].text, '第零句')
  assert.equal(sr.segments[0].start, 0)
  assert.equal(sr.text, '第零句\n第一句')
  assert.equal(getBiliPauseState({ dshHome: home2 }).paused, false, '字幕流程中 nav -101 + wbi_img 不得误锁')
  assert.equal(existsSync(join(home2, 'wechat-bili', 'pause.json')), false)
  assert.equal(subCalls, 3)
})

test('d1 观影缓存：记录结构 {version:1,bvid,page,detail,cachedAt,data}、TTL 24h 过期删除、非法 key/损坏文件、100 条 LRU', async () => {
  const { readBiliCache, writeBiliCache } = await import('../lib/bili_video.js')
  const home = 新临时Home('cache')
  const BV = 'BV1ds11zQEJo'
  const 基础 = 1700000000000
  const 数据 = { 标题: '测试视频', 报告: '完整报告', 热评: ['好耶', '太乐了'] }
  const w = writeBiliCache(BV, 2, 'detailed', 数据, { dshHome: home, now: 基础 })
  assert.equal(w.ok, true)
  const file = join(home, 'wechat-bili', 'cache', `${BV}_p2_detailed.json`)
  assert.equal(w.path, file)
  assert.ok(existsSync(file))
  const rec = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(rec.version, 1)
  assert.equal(rec.bvid, BV)
  assert.equal(rec.page, 2)
  assert.equal(rec.detail, 'detailed')
  assert.equal(rec.cachedAt, 基础)
  assert.deepEqual(rec.data, 数据)

  // 命中与 age
  const hit = readBiliCache(BV, 2, 'detailed', { dshHome: home, now: 基础 + 3600_000 })
  assert.equal(hit.hit, true)
  assert.deepEqual(hit.data, 数据)
  assert.equal(hit.cachedAt, 基础)
  assert.equal(hit.ageMs, 3600_000)
  // 不同 page / detail 不串
  assert.equal(readBiliCache(BV, 1, 'detailed', { dshHome: home, now: 基础 + 1000 }).hit, false)
  assert.equal(readBiliCache(BV, 2, 'standard', { dshHome: home, now: 基础 + 1000 }).hit, false)
  assert.equal(readBiliCache(BV, 'p2', 'detailed', { dshHome: home, now: 基础 + 1000 }).hit, false)
  // TTL：恰好 24h 仍命中；超过 1ms 过期并惰性删除
  assert.equal(readBiliCache(BV, 2, 'detailed', { dshHome: home, now: 基础 + 24 * 3600_000 }).hit, true)
  const exp = readBiliCache(BV, 2, 'detailed', { dshHome: home, now: 基础 + 24 * 3600_000 + 1 })
  assert.equal(exp.hit, false)
  assert.equal(exp.expired, true)
  assert.equal(existsSync(file), false, '过期缓存文件应惰性删除')
  // 自定义 ttlMs
  writeBiliCache(BV, 3, 'standard', { x: 1 }, { dshHome: home, now: 基础 })
  assert.equal(readBiliCache(BV, 3, 'standard', { dshHome: home, now: 基础 + 5000 }).hit, true)
  assert.equal(readBiliCache(BV, 3, 'standard', { dshHome: home, now: 基础 + 5000, ttlMs: 1000 }).hit, false)
  // 非法 key
  assert.equal(writeBiliCache('bad', 1, 'detailed', {}, { dshHome: home }).ok, false)
  assert.equal(writeBiliCache(BV, 0, 'detailed', {}, { dshHome: home }).ok, false)
  assert.equal(writeBiliCache(BV, 1, 'fast', {}, { dshHome: home }).ok, false)
  assert.equal(readBiliCache('bad', 1, 'detailed', { dshHome: home }).hit, false)
  // 损坏 JSON 不命中、不抛
  const badFile = join(home, 'wechat-bili', 'cache', `${BV}_p4_detailed.json`)
  writeFileSync(badFile, '{bad', 'utf8')
  const cor = readBiliCache(BV, 4, 'detailed', { dshHome: home })
  assert.equal(cor.hit, false)
  assert.equal(cor.reason, 'corrupt')

  // LRU：默认最多 100 条；写入 105 条按 cachedAt 保留最新 100 条、淘汰最旧 5 条
  const lruHome = 新临时Home('cache-lru')
  const bvidOf = (i) => `BV${String(i).padStart(10, '0')}`
  for (let i = 0; i < 105; i += 1) {
    const r = writeBiliCache(bvidOf(i), 1, 'standard', { i }, { dshHome: lruHome, now: 基础 + i * 1000 })
    assert.equal(r.ok, true)
  }
  const cacheDir = join(lruHome, 'wechat-bili', 'cache')
  const files = readdirSync(cacheDir).filter((n) => n.endsWith('.json'))
  assert.equal(files.length, 100, `超过 100 条应清理为 100 条，实际 ${files.length}`)
  for (let i = 0; i < 5; i += 1) {
    assert.equal(existsSync(join(cacheDir, `${bvidOf(i)}_p1_standard.json`)), false, `最旧第 ${i} 条应被淘汰`)
  }
  assert.equal(readBiliCache(bvidOf(5), 1, 'standard', { dshHome: lruHome, now: 基础 + 200_000 }).hit, true)
  assert.equal(readBiliCache(bvidOf(104), 1, 'standard', { dshHome: lruHome, now: 基础 + 200_000 }).hit, true)
  // 自定义 maxEntries=3：写 5 条只留最新 3 条
  const smallHome = 新临时Home('cache-small')
  for (let i = 0; i < 5; i += 1) {
    writeBiliCache(bvidOf(i), 1, 'standard', { i }, { dshHome: smallHome, now: 基础 + i * 1000, maxEntries: 3 })
  }
  const smallFiles = readdirSync(join(smallHome, 'wechat-bili', 'cache')).filter((n) => n.endsWith('.json'))
  assert.equal(smallFiles.length, 3)
  assert.equal(readBiliCache(bvidOf(0), 1, 'standard', { dshHome: smallHome, now: 基础 + 10000 }).hit, false)
  assert.equal(readBiliCache(bvidOf(1), 1, 'standard', { dshHome: smallHome, now: 基础 + 10000 }).hit, false)
  assert.equal(readBiliCache(bvidOf(2), 1, 'standard', { dshHome: smallHome, now: 基础 + 10000 }).hit, true)
  assert.equal(readBiliCache(bvidOf(3), 1, 'standard', { dshHome: smallHome, now: 基础 + 10000 }).hit, true)
  assert.equal(readBiliCache(bvidOf(4), 1, 'standard', { dshHome: smallHome, now: 基础 + 10000 }).hit, true)
})

test('c4 扫码成功清内置暂停锁：pollBiliQrSession 确认后 pause.json 消失、pauseCleared/nativePauseCleared 为 true，且不泄露凭据原文', async () => {
  const home = 新临时Home('qr-clear')
  const { setBiliPauseState, getBiliPauseState } = await import('../lib/bili_video.js')
  const { pollBiliQrSession, startBiliQrSession } = await import('../lib/bili_qr.js')
  const pauseFile = join(home, 'wechat-bili', 'pause.json')
  setBiliPauseState({ reason: 'HTTP_412', status: 412 }, { dshHome: home })
  assert.equal(getBiliPauseState({ dshHome: home }).paused, true)
  assert.equal(existsSync(pauseFile), true)

  // start：二维码 SVG Data URL 仍正常生成
  const start = await startBiliQrSession({
    fetcher: async () => new Response(JSON.stringify({
      code: 0,
      data: { url: 'https://passport.bilibili.com/h5-app/passport/login/scan?qrcode_key=demo_key_123', qrcode_key: 'demo_key_123' },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  assert.equal(start.ok, true)
  assert.equal(start.qrcodeKey, 'demo_key_123')
  assert.match(start.svgDataUrl, /^data:image\/svg\+xml;base64,/)

  const credFile = join(home, 'bili-humanism', 'credential.json')
  const fetcher = async (u) => {
    const url = String(u)
    if (url.includes('/qrcode/poll')) {
      return new Response(JSON.stringify({
        code: 0,
        data: {
          code: 0,
          refresh_token: 'rt_secret_999',
          url: 'https://www.bilibili.com/?SESSDATA=sd_secret_abc&bili_jct=jct_secret_xyz&DedeUserID=123456',
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/finger/spi')) {
      return new Response(JSON.stringify({ code: 0, data: { b_3: 'buvid3_demo_001' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/web-interface/nav')) {
      return new Response(JSON.stringify({ code: 0, data: { isLogin: true, mid: 123456, uname: '测试UP' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`unexpected url: ${url}`)
  }
  const confirmed = await pollBiliQrSession('demo_key_123', { dshHome: home, credFile, skipCli: true, fetcher })
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed))
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.uname, '测试UP')
  assert.equal(confirmed.hasRefreshToken, true)
  assert.equal(confirmed.pauseCleared, true, '扫码成功后 pauseCleared 应为 true')
  assert.equal(confirmed.nativePauseCleared, true)
  assert.equal(existsSync(pauseFile), false, '扫码成功后内置 pause.json 应被清除')
  assert.equal(getBiliPauseState({ dshHome: home }).paused, false)
  // 严防把 SESSDATA / refresh_token / bili_jct 原文漏进接口响应
  const respText = JSON.stringify(confirmed)
  assert.equal(/sd_secret_abc|rt_secret_999|jct_secret_xyz/.test(respText), false, '扫码响应不得泄露 Cookie/refresh_token 原文')
  assert.equal(existsSync(credFile), true)
  const saved = JSON.parse(readFileSync(credFile, 'utf8'))
  assert.equal(saved.sessdata, 'sd_secret_abc')
  assert.equal(saved.refresh_token, 'rt_secret_999')
  assert.equal(saved.buvid3, 'buvid3_demo_001')
  // 无锁时再次扫码：clear 幂等，仍返回 pauseCleared:true
  const again = await pollBiliQrSession('demo_key_123', { dshHome: home, credFile, skipCli: true, fetcher })
  assert.equal(again.ok, true)
  assert.equal(again.pauseCleared, true)
})

test('h1 扫码/状态去耦：临时 home 无旧 CLI 时 checkBiliLoginStatus 返回 ok:true/builtinReady:true、不报未安装旧插件，并正确反映登录态与内置暂停锁', async () => {
  const home = 新临时Home('status-decoupled')
  const { checkBiliLoginStatus } = await import('../lib/bili_qr.js')
  const { setBiliPauseState, clearBiliPauseState } = await import('../lib/bili_video.js')
  const anonNav = async () => new Response(
    JSON.stringify({ code: -101, data: { isLogin: false, wbi_img: { img_url: WBI_IMG, sub_url: WBI_SUB } } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
  const st = await checkBiliLoginStatus({ dshHome: home, skipCli: true, fetcher: anonNav })
  assert.equal(st.ok, true, '无旧插件也必须 ok:true')
  assert.equal(st.builtinReady, true, '应报告内置看片就绪 builtinReady:true')
  assert.equal(st.installed, false, '临时 home 下旧 CLI 不存在')
  assert.equal(st.hasCredential, false)
  assert.equal(st.loggedIn, false)
  assert.equal(st.paused, false)
  const txt = JSON.stringify(st)
  assert.equal(txt.includes('未安装 dsh-bili-humanism 插件'), false, '绝不返回未安装旧插件错误')
  assert.equal(/未安装|dsh-bili-humanism/.test(txt), false, `状态响应不应再提旧插件依赖：${txt}`)

  // 写入凭据后校验登录态；不泄露凭据原文
  const credFile = join(home, 'bili-humanism', 'credential.json')
  mkdirSync(dirname(credFile), { recursive: true })
  writeFileSync(credFile, JSON.stringify({
    sessdata: 'sd_secret_abc',
    buvid3: 'buvid_demo_001',
    refresh_token: 'rt_secret_999',
    updated_at: '2026-12-20T00:00:00.000Z',
  }), 'utf8')
  let navCalls = 0
  const okNav = async (u) => {
    navCalls += 1
    assert.match(String(u), /\/x\/web-interface\/nav/)
    return new Response(JSON.stringify({ code: 0, data: { isLogin: true, mid: 123456, uname: '测试UP' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const st2 = await checkBiliLoginStatus({ dshHome: home, skipCli: true, fetcher: okNav })
  assert.equal(st2.ok, true)
  assert.equal(st2.builtinReady, true)
  assert.equal(st2.loggedIn, true)
  assert.equal(st2.uname, '测试UP')
  assert.equal(st2.mid, '123456')
  assert.equal(st2.hasCredential, true)
  assert.equal(st2.hasRefreshToken, true)
  assert.equal(navCalls, 1)
  const txt2 = JSON.stringify(st2)
  assert.equal(/sd_secret_abc|rt_secret_999/.test(txt2), false, '状态响应不得泄露凭据原文')

  // 内置暂停锁在 status 中可见，来源标为 native（内置语义）
  setBiliPauseState({ reason: 'HTTP_412', status: 412 }, { dshHome: home })
  const st3 = await checkBiliLoginStatus({ dshHome: home, skipCli: true, fetcher: okNav })
  assert.equal(st3.ok, true)
  assert.equal(st3.builtinReady, true)
  assert.equal(st3.paused, true, '内置 pause.json 应反映为 paused:true')
  assert.equal(st3.pauseReason, 'HTTP_412')
  assert.ok(st3.pauseSource === 'native' || st3.pauseSource === 'builtin', `内置暂停锁来源应为 native/builtin，实际 ${st3.pauseSource}`)
  clearBiliPauseState({ dshHome: home })
  const st4 = await checkBiliLoginStatus({ dshHome: home, skipCli: true, fetcher: okNav })
  assert.equal(st4.ok, true)
  assert.equal(st4.paused, false)
  assert.equal(st4.pauseSource || '', '')
})

test('c5 扫码/状态接口遇 412 或风控码同样落内置暂停锁，扫码/解除路径可恢复', async () => {
  const home = 新临时Home('qr-risk-lock')
  const { checkBiliLoginStatus, startBiliQrSession, pollBiliQrSession, resumeBiliPause } = await import('../lib/bili_qr.js')
  const { getBiliPauseState, clearBiliPauseState } = await import('../lib/bili_video.js')

  // 1) 申请二维码接口 HTTP 412 → 落盘暂停锁（错误正常上抛给路由兜底，不静默吞）
  await assert.rejects(
    () => startBiliQrSession({ dshHome: home, fetcher: async () => new Response('v_voucher required', { status: 412 }) }),
    /HTTP 412/,
  )
  const p1 = getBiliPauseState({ dshHome: home })
  assert.equal(p1.paused, true)
  assert.equal(p1.reason, 'HTTP_412')
  assert.equal(p1.status, 412)
  assert.equal(existsSync(join(home, 'wechat-bili', 'pause.json')), true)
  clearBiliPauseState({ dshHome: home })

  // 2) 状态体检 nav 接口 HTTP 412 → 落盘且本次响应即反映 paused:true / native
  const credFile = join(home, 'bili-humanism', 'credential.json')
  mkdirSync(dirname(credFile), { recursive: true })
  writeFileSync(credFile, JSON.stringify({ sessdata: 'sd_demo_only' }), 'utf8')
  const st = await checkBiliLoginStatus({
    dshHome: home,
    skipCli: true,
    fetcher: async () => new Response('{}', { status: 412 }),
  })
  assert.equal(st.ok, true)
  assert.equal(st.loggedIn, false)
  assert.equal(st.paused, true)
  assert.equal(st.pauseSource, 'native')
  assert.match(st.pauseReason, /412/)
  assert.equal(getBiliPauseState({ dshHome: home }).paused, true)

  // 3) 解除暂停锁后恢复
  const resumed = await resumeBiliPause({ dshHome: home, skipCli: true })
  assert.equal(resumed.ok, true)
  assert.equal(resumed.pauseCleared, true)
  assert.equal(getBiliPauseState({ dshHome: home }).paused, false)

  // 4) 轮询接口 HTTP 429 与 JSON 风控码 -412（顶层/嵌套）同样落盘
  await assert.rejects(
    () => pollBiliQrSession('demo_key', { dshHome: home, skipCli: true, fetcher: async () => new Response('{}', { status: 429 }) }),
    /HTTP 429/,
  )
  assert.equal(getBiliPauseState({ dshHome: home }).reason, 'HTTP_429')
  clearBiliPauseState({ dshHome: home })

  const nestedRisk = await pollBiliQrSession('demo_key', {
    dshHome: home,
    skipCli: true,
    fetcher: async () => new Response(JSON.stringify({ code: 0, data: { code: -412, message: 'risk' } }), { status: 200 }),
  })
  assert.equal(nestedRisk.ok, false)
  assert.equal(getBiliPauseState({ dshHome: home }).paused, true)
  assert.equal(getBiliPauseState({ dshHome: home }).reason, 'API_-412')
  clearBiliPauseState({ dshHome: home })
})

// ======================================================================
// 7. 宿主内置工具 wx_bili.js：缓存命中零网络/零宿主看图、zoom 限额、注册
// ======================================================================

test('d2 executeWxBiliRead 缓存命中：返回 cached:true 与缓存报告、fetch 0 次、宿主看图 0 次、不触发 agy；关闭开关/缺参数快速失败', async () => {
  const { executeWxBiliRead } = await import('../lib/host/tools/wx_bili.js')
  const { writeBiliCache, readBiliCache } = await import('../lib/bili_video.js')
  const BV = 'BV1ds11zQEJo'
  const home = 新临时Home('wx-bili-cache')
  const home2 = 新临时Home('wx-bili-cache2')
  const 报告 = '【完整观影报告】' + '按时间轴逐格细描，字幕与热评齐全，缓存命中直接复用。'.repeat(4)
  writeBiliCache(BV, 1, 'standard', { text: 报告, 报告, title: '缓存标题' }, { dshHome: home })
  writeBiliCache(BV, 2, 'detailed', 报告, { dshHome: home2 })
  const 配置标准 = { B站内置看片: true, B站看片档位: 'standard', B站最大抽帧数: 36, 视觉走宿主账号: true, 反重力看图: true }

  let fetchCalls = 0
  let hostCalls = 0
  let agyCalls = 0
  const 记账 = []
  const rt = {
    目录: home,
    读配置: () => 配置标准,
    宿主看图选项: () => ({
      hostVision: async () => { hostCalls += 1; throw new Error('缓存命中不应调用宿主看图') },
      agyVision: async () => { agyCalls += 1; throw new Error('缓存命中不应调用 agyVision') },
    }),
    记账: (m) => 记账.push(m),
  }
  const 原fetch = globalThis.fetch
  globalThis.fetch = async (url) => { fetchCalls += 1; throw new Error(`缓存命中不应访问网络：${url}`) }
  try {
    const r = await executeWxBiliRead({ video: BV }, rt)
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.cached, true)
    assert.equal(typeof r.说, 'string')
    assert.match(r.说, /缓存/, '缓存命中返回文案应含缓存说明')
    assert.ok(r.说.includes(报告), '缓存命中应返回缓存里的完整报告')
    assert.equal(fetchCalls, 0, '缓存命中不得发起任何网络请求')
    assert.equal(hostCalls, 0, '缓存命中不得调用宿主视觉')
    assert.equal(agyCalls, 0, '缓存命中不得调用 agyVision')
    // 未写缓存时不命中，才会走后续网络/视觉；此处仅验证 readBiliCache 仍为命中
    assert.equal(readBiliCache(BV, 1, 'standard', { dshHome: home }).hit, true)

    // 默认档位跟随配置 detailed，显式 detail 参数覆盖配置（standard 缓存也能命中）
    const rt2 = { ...rt, 目录: home2, 读配置: () => ({ ...配置标准, B站看片档位: 'detailed' }) }
    const r2 = await executeWxBiliRead({ video: BV, page: 2 }, rt2)
    assert.equal(r2.ok, true)
    assert.equal(r2.cached, true)
    assert.ok(r2.说.includes(报告))
    const r3 = await executeWxBiliRead({ video: BV, detail: 'standard' }, rt)
    assert.equal(r3.ok, true)
    assert.equal(r3.cached, true)
    assert.equal(fetchCalls, 0)
    assert.equal(hostCalls, 0)
    assert.equal(agyCalls, 0)

    // 缓存未命中（不同 page）不应误命中：这里用内置看片关闭快速失败，避免真实联网
    const rt关 = { ...rt, 读配置: () => ({ ...配置标准, B站内置看片: false }) }
    const 关 = await executeWxBiliRead({ video: BV }, rt关)
    assert.equal(关.ok, false)
    assert.match(关.说, /已关闭/)
    assert.equal(fetchCalls, 0)
    // 缺 video 参数
    const 缺 = await executeWxBiliRead({}, rt)
    assert.equal(缺.ok, false)
    assert.match(缺.说, /缺少 video/)
    assert.equal(fetchCalls, 0)
  } finally {
    globalThis.fetch = 原fetch
  }
})

test('d3 zoom 限额：checkAndConsumeBiliZoom 前 3 次放行、第 4 次拒绝且跨视频/分 P/上限/跨日独立；executeWxBiliZoom 第 4 次拒绝零网络零宿主看图', async () => {
  const { checkAndConsumeBiliZoom, executeWxBiliZoom } = await import('../lib/host/tools/wx_bili.js')
  const home = 新临时Home('zoom-limit')
  const BV = 'BV1ds11zQEJo'
  const 今天 = new Date(2026, 11, 20, 12, 0, 0).getTime()
  const 明天 = new Date(2026, 11, 21, 12, 0, 0).getTime()

  for (let i = 1; i <= 3; i += 1) {
    const r = checkAndConsumeBiliZoom({ bvid: BV, page: 1, dshHome: home, now: 今天 })
    assert.equal(r.allowed, true, `第 ${i} 次应放行`)
    assert.equal(r.used, i)
    assert.equal(r.remaining, 3 - i)
    assert.equal(r.limit, 3)
  }
  const 第4 = checkAndConsumeBiliZoom({ bvid: BV, page: 1, dshHome: home, now: 今天 })
  assert.equal(第4.allowed, false, '同一视频同一分 P 第 4 次应拒绝')
  assert.equal(第4.used, 3)
  assert.equal(第4.remaining, 0)
  assert.equal(第4.limit, 3)
  assert.match(String(第4.说 || 第4.reason || ''), /上限|次数/)
  assert.match(String(第4.说 || 第4.reason || ''), /3/)
  const 第5 = checkAndConsumeBiliZoom({ bvid: BV, page: 1, dshHome: home, now: 今天 })
  assert.equal(第5.allowed, false)
  assert.equal(第5.used, 3, '拒绝后不应继续累加')
  assert.equal(existsSync(join(home, 'wechat-bili', 'zoom_limits.json')), true, '限额应持久化到 wechat-bili/zoom_limits.json')

  // 不同视频 / 不同分 P 各自独立计数
  const 别的视频 = checkAndConsumeBiliZoom({ bvid: 'BV1xx411c7mD', page: 1, dshHome: home, now: 今天 })
  assert.equal(别的视频.allowed, true)
  assert.equal(别的视频.used, 1)
  const 别的分P = checkAndConsumeBiliZoom({ bvid: BV, page: 2, dshHome: home, now: 今天 })
  assert.equal(别的分P.allowed, true)
  assert.equal(别的分P.used, 1)
  // 自定义 limit
  const BV2 = 'BV1ab411c7mD'
  assert.equal(checkAndConsumeBiliZoom({ bvid: BV2, page: 1, dshHome: home, now: 今天, limit: 2 }).used, 1)
  const lim2 = checkAndConsumeBiliZoom({ bvid: BV2, page: 1, dshHome: home, now: 今天, limit: 2 })
  assert.equal(lim2.allowed, true)
  assert.equal(lim2.used, 2)
  assert.equal(lim2.remaining, 0)
  assert.equal(lim2.limit, 2)
  const lim3 = checkAndConsumeBiliZoom({ bvid: BV2, page: 1, dshHome: home, now: 今天, limit: 2 })
  assert.equal(lim3.allowed, false)
  assert.equal(lim3.used, 2)
  // 跨本地自然日重置并清理旧日期键
  const 次日 = checkAndConsumeBiliZoom({ bvid: BV, page: 1, dshHome: home, now: 明天 })
  assert.equal(次日.allowed, true, '次日本地自然日应重置计数')
  assert.equal(次日.used, 1)
  const 限额表 = JSON.parse(readFileSync(join(home, 'wechat-bili', 'zoom_limits.json'), 'utf8'))
  assert.equal(Object.keys(限额表).some((k) => k.startsWith('2026-12-21')), true, '应写入新日期键')
  assert.equal(Object.keys(限额表).some((k) => k.startsWith('2026-12-20')), false, '旧日期键应被清理')

  // executeWxBiliZoom 第 4 次拒绝：不触网、不调宿主看图
  const 消费家 = 新临时Home('zoom-exec-limit')
  const 配置 = { B站内置看片: true, B站看片档位: 'detailed', B站最大抽帧数: 36, 视觉走宿主账号: true, 反重力看图: true }
  for (let i = 1; i <= 3; i += 1) {
    assert.equal(checkAndConsumeBiliZoom({ bvid: BV, page: 1, dshHome: 消费家, now: 今天 }).allowed, true)
  }
  let fetchCalls = 0
  let hostCalls = 0
  let agyCalls = 0
  const 原fetch = globalThis.fetch
  globalThis.fetch = async (url) => { fetchCalls += 1; throw new Error(`第 4 次 zoom 不应触网：${url}`) }
  try {
    const rt = {
      目录: 消费家,
      现在: () => 今天,
      读配置: () => 配置,
      宿主看图选项: () => ({
        hostVision: async () => { hostCalls += 1; throw new Error('第 4 次 zoom 不应调用宿主看图') },
        agyVision: async () => { agyCalls += 1; throw new Error('不应调用 agyVision') },
      }),
      记账: () => {},
    }
    const r4 = await executeWxBiliZoom({ video: BV, start_sec: 10 }, rt)
    assert.equal(r4.ok, false, '第 4 次 zoom 应拒绝')
    assert.match(r4.说, /上限|次数/, `拒绝文案应说明次数上限：${r4.说}`)
    assert.match(r4.说, /3/, '拒绝文案应含 3/3 上限提示')
    assert.match(r4.说, /明天|wx_bili_read/, '拒绝文案应给出降级建议')
    assert.equal(fetchCalls, 0, 'zoom 第 4 次拒绝不应触网')
    assert.equal(hostCalls, 0)
    assert.equal(agyCalls, 0)
    // 关闭开关 / 缺参数 / 非法窗口 均快速失败且不触网
    const 关 = await executeWxBiliZoom({ video: BV, start_sec: 1 }, { ...rt, 读配置: () => ({ ...配置, B站内置看片: false }) })
    assert.equal(关.ok, false)
    assert.match(关.说, /已关闭/)
    const 缺起 = await executeWxBiliZoom({ video: BV }, rt)
    assert.equal(缺起.ok, false)
    assert.match(缺起.说, /start_sec/)
    const 负起 = await executeWxBiliZoom({ video: BV, start_sec: -2 }, rt)
    assert.equal(负起.ok, false)
    const 逆窗 = await executeWxBiliZoom({ video: BV, start_sec: 10, end_sec: 9 }, rt)
    assert.equal(逆窗.ok, false)
    assert.equal(fetchCalls, 0)
  } finally {
    globalThis.fetch = 原fetch
  }
})

test('d4 registerWxBili：注册 wx_bili_read / wx_bili_zoom 两个托管工具，schema 正确、execute 失败也归一为 {ok,说}、默认输出 render', async () => {
  const { registerWxBili } = await import('../lib/host/tools/wx_bili.js')
  const home = 新临时Home('wx-bili-register')
  const rt = {
    目录: home,
    读配置: () => ({ B站内置看片: true, B站看片档位: 'detailed', B站最大抽帧数: 36, 视觉走宿主账号: true, 反重力看图: true }),
    记账: () => {},
    宿主看图选项: () => ({ hostVision: async () => ({ ok: false, 说: '不应调用' }) }),
  }
  const specs = []
  const names = registerWxBili({ rt, 注册托管工具: (spec) => { specs.push(spec) } })
  assert.deepEqual(names, ['wx_bili_read', 'wx_bili_zoom'])
  assert.equal(specs.length, 2)
  const read = specs.find((s) => s.name === 'wx_bili_read')
  const zoom = specs.find((s) => s.name === 'wx_bili_zoom')
  assert.ok(read && zoom, '应同时注册 read 与 zoom')
  assert.equal(read.parameters.type, 'object')
  assert.deepEqual(read.parameters.required, ['video'])
  assert.equal(read.parameters.properties.video.type, 'string')
  assert.equal(read.parameters.properties.page.type, 'integer')
  assert.deepEqual(read.parameters.properties.detail.enum, ['standard', 'detailed'])
  assert.match(String(read.description), /零 AGY|内置/)
  assert.equal(zoom.parameters.type, 'object')
  assert.deepEqual(zoom.parameters.required, ['video', 'start_sec'])
  assert.equal(zoom.parameters.properties.start_sec.type, 'number')
  assert.equal(zoom.parameters.properties.end_sec.type, 'number')
  assert.equal(zoom.parameters.properties.page.type, 'integer')
  // 默认输出 schema/render：只输出 text
  assert.equal(read.output.schema.required.includes('ok') && read.output.schema.required.includes('说'), true)
  assert.deepEqual(read.output.render({}, { ok: true, 说: '观影报告' }), [{ type: 'text', text: '观影报告' }])
  assert.deepEqual(zoom.output.render({}, { ok: false, 说: '失败说明' }), [{ type: 'text', text: '失败说明' }])
  // execute 统一 try/catch 归一为 {ok:false,说}（缺参数快速失败，不触网）
  const r1 = await read.execute({})
  assert.equal(r1.ok, false)
  assert.equal(typeof r1.说, 'string')
  assert.ok(r1.说.length > 0)
  const r2 = await zoom.execute({})
  assert.equal(r2.ok, false)
  assert.equal(typeof r2.说, 'string')
  assert.ok(r2.说.length > 0)
  // 真实注册路径 rt.ctx.tools.register
  const seen = []
  const names2 = registerWxBili({ rt: { ...rt, ctx: { tools: { register: (spec) => seen.push(spec.name) } } } })
  assert.deepEqual(names2, ['wx_bili_read', 'wx_bili_zoom'])
  assert.deepEqual(seen, ['wx_bili_read', 'wx_bili_zoom'])
})

test('d5 外人配额缓存预判：wx_bili_read 命中 24h 缓存不重复扣视频日限（含 URL ?p= 与限额耗尽场景），wx_bili_zoom 不计视频限', async () => {
  const { createHostRuntime } = await import('../lib/host/runtime.js')
  const { writeBiliCache } = await import('../lib/bili_video.js')
  const { 目录 } = await import('../lib/host/constants.js')
  const BV = 'BV1AbCdEfGhI'
  assert.equal(目录, 默认临时DSH, '运行时目录应为测试临时 DSH_HOME')
  const rt = createHostRuntime({ logger: { info() {}, warn() {}, error() {} } })
  assert.equal(typeof rt.判外人工具拦截, 'function')
  const cacheFile1 = join(目录, 'wechat-bili', 'cache', `${BV}_p1_detailed.json`)
  const cacheFile2 = join(目录, 'wechat-bili', 'cache', `${BV}_p2_detailed.json`)
  const 清缓存 = () => {
    for (const f of [cacheFile1, cacheFile2]) {
      try { rmSync(f, { force: true }) } catch {}
    }
  }
  清缓存()
  try {
    const 日计 = rt.外人媒体日计
    // 1) 未缓存：放行并扣 1 次
    assert.equal(rt.判外人工具拦截('wx_bili_read', { video: BV }, {}), '')
    assert.equal(日计.video, 1)
    // 2) 写入 BV p1 detailed 缓存：命中缓存不再扣次（裸 BV / 完整 URL 均可）
    writeBiliCache(BV, 1, 'detailed', { text: '缓存报告' }, { dshHome: 目录 })
    assert.equal(rt.判外人工具拦截('wx_bili_read', { video: BV }, {}), '')
    assert.equal(日计.video, 1, '缓存命中不得重复扣外人视频日限')
    assert.equal(rt.判外人工具拦截('wx_bili_read', { video: `https://www.bilibili.com/video/${BV}/` }, {}), '')
    assert.equal(日计.video, 1)
    // 3) URL ?p=2 与缓存键 page 对齐
    writeBiliCache(BV, 2, 'detailed', { text: 'P2 缓存报告' }, { dshHome: 目录 })
    assert.equal(rt.判外人工具拦截('wx_bili_read', { video: `https://www.bilibili.com/video/${BV}?p=2` }, {}), '')
    assert.equal(日计.video, 1, 'URL ?p=2 缓存命中也不得扣次')
    // 显式 detail 档位与缓存键对齐
    writeBiliCache(BV, 1, 'standard', { text: '标准档缓存' }, { dshHome: 目录 })
    assert.equal(rt.判外人工具拦截('wx_bili_read', { video: BV, detail: 'standard' }, {}), '')
    assert.equal(日计.video, 1)
    // 4) wx_bili_zoom 不占外人视频日限计数
    assert.equal(rt.判外人工具拦截('wx_bili_zoom', { video: BV, start_sec: 1 }, {}), '')
    assert.equal(日计.video, 1)
    // 5) 额度耗尽：缓存命中仍放行且零扣次；未缓存则被拦
    日计.video = 15
    assert.equal(rt.判外人工具拦截('wx_bili_read', { video: BV }, {}), '', '额度用尽后复用已缓存视频不应被拦')
    assert.equal(日计.video, 15)
    const 拦截 = rt.判外人工具拦截('wx_bili_read', { video: 'BV1ZzZzZzZzZ' }, {})
    assert.match(拦截, /上限|够多|额度|明天/, '未命中缓存且额度耗尽应拦截')
    assert.equal(日计.video, 15)
  } finally {
    清缓存()
  }
})

test('f4 内置看片关闭时：能力探测/精简工具面/提示回落旧插件，不把已注册但禁用的 wx_bili_* 当就绪', async () => {
  const proto = await import('../lib/logic/protocol.js')
  assert.equal(proto.detectBiliToolFromNames(['wx_bili_read', 'wx_bili_zoom']), 'native')
  assert.equal(proto.detectBiliToolFromNames(['wx_bili_read', 'wx_bili_zoom'], { nativeEnabled: false }), '')
  assert.equal(proto.detectBiliToolFromNames(['wx_bili_read', 'bili_humanism_read'], { nativeEnabled: false }), 'bili_humanism')
  assert.equal(proto.detectBiliToolFromNames(['wx_bili_read', 'her_watch'], { nativeEnabled: false }), 'her')
  assert.equal(proto.resolveBiliCapability({ toolLists: [['wx_bili_read']], nativeEnabled: false }), '')
  assert.equal(proto.resolveBiliCapability({ toolLists: [['wx_bili_read', 'her_watch']], nativeEnabled: false }), 'her')
  assert.equal(
    proto.evaluateBridgeCapabilities({ memeCount: 1, biliNativeEnabled: true }).items.find((x) => x.key === 'ecosystem').status,
    'ok',
  )
  assert.equal(
    proto.evaluateBridgeCapabilities({ memeCount: 1, biliTool: '', biliNativeEnabled: false }).items.find((x) => x.key === 'ecosystem').status,
    'warn',
  )
  const 入站源码 = 读仓库('lib/host/inbound_outbound.js')
  assert.match(入站源码, /内置开 && \(names\.includes\('wx_bili_read'\)/)
  assert.match(入站源码, /配置\.B站内置看片 !== false/)
  const 生命周期源码 = 读仓库('lib/host/session_lifecycle.js')
  assert.match(生命周期源码, /nativeEnabled: !\(配置 && 配置\.B站内置看片 === false\)/)
})
