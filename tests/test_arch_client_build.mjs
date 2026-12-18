// 架构守卫：瘦身后的 3 个 client_src 分片必须与单文件产物 lib/client.js 100% 同步，
// 且产物保持 DSH 前端唯一认的 window.__ModuleLoader__.load 外框与极简入口卡关键标记。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildClientSource, listShardFiles, OUT_FILE, SRC_DIR } from '../scripts/build-client.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUILD_SCRIPT = join(ROOT, 'scripts', 'build-client.mjs')
const PERSONAS_PAGE = join(ROOT, 'lib', 'assets', 'console', 'pages', 'personas.js')

const EXPECTED_SHARDS = [
  '00_api_styles.js',
  '01_launcher_state.js',
  '99_app_entry.js',
]

function assertNoBomPureLf(buffer, label) {
  assert.ok(!(buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf), `${label} 不应含 UTF-8 BOM`)
  assert.equal(buffer.includes(Buffer.from('\r\n')), false, `${label} 应为纯 LF（发现 CRLF）`)
  assert.equal(buffer.includes(Buffer.from('\r')), false, `${label} 应为纯 LF（发现孤立 CR）`)
}

test('client_src 瘦身分片齐全（3 个）且均为 UTF-8 无 BOM + 纯 LF', () => {
  assert.deepEqual(listShardFiles(), EXPECTED_SHARDS)
  for (const name of EXPECTED_SHARDS) {
    const buf = readFileSync(join(SRC_DIR, name))
    assert.ok(buf.length > 0, `${name} 不应为空`)
    assertNoBomPureLf(buf, `lib/client_src/${name}`)
  }
})

test('build-client.mjs --check 断言源码分片与 lib/client.js 100% 同步', () => {
  const stdout = execFileSync(process.execPath, [BUILD_SCRIPT, '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.match(stdout, /OK/)
})

test('lib/client.js 字节级等于内存拼装结果，为 UTF-8 无 BOM + 纯 LF 且体积 < 35 KB', () => {
  const onDisk = readFileSync(OUT_FILE)
  assertNoBomPureLf(onDisk, 'lib/client.js')
  const { code, sha256, files } = buildClientSource()
  assert.equal(files.length, 3)
  assert.equal(createHash('sha256').update(onDisk).digest('hex'), sha256)
  assert.equal(onDisk.toString('utf8'), code)
  const size = statSync(OUT_FILE).size
  assert.ok(size < 35 * 1024, `lib/client.js 体积 ${size} 字节应小于 35 KB`)
})

test('lib/client.js 保留单文件模块加载外框与极简入口卡关键标记', () => {
  const text = readFileSync(OUT_FILE, 'utf8')
  assert.ok(text.includes('window.__ModuleLoader__.load({'), '缺少 window.__ModuleLoader__.load 外框')
  assert.ok(text.includes("id: 'dsh-wechat-bridge'"), '缺少模块 id')
  assert.ok(text.includes('exports.apply = apply'), '缺少 slots 挂载出口 exports.apply')
  assert.ok(text.includes('exports.inject = inject'), '缺少 exports.inject')
  assert.ok(text.includes("id: 'wechat-bridge'"), '缺少 settings.section 注册 id')
  assert.ok(text.includes("label: () => '通到微信'"), '缺少 settings.section 注册标题')
  assert.ok(text.includes("'/console/open'"), '缺少打开 Web 控制台入口 /console/open')
  assert.ok(text.includes("'/memes-workbench/open'"), '缺少打开表情包工作台入口 /memes-workbench/open')
  assert.ok(text.includes("'/state?lite=1&noLogs=1'"), '缺少轻量状态拉取 /state?lite=1&noLogs=1')
  assert.ok(text.includes("'/persona/switch'"), '缺少默认人设切换 /persona/switch')
  assert.ok(!/战利品墙|刷新战利品|图库批量导入与自动打标/.test(text), 'lib/client.js 不应残留已迁出的旧文案')
})

test('AGY 额外目录与反重力人设守卫已迁入 Web 控制台 personas 页', () => {
  const buf = readFileSync(PERSONAS_PAGE)
  assertNoBomPureLf(buf, 'lib/assets/console/pages/personas.js')
  const text = buf.toString('utf8')
  assert.ok(text.includes('agy-extradirs-'), 'personas.js 缺少 AGY 额外目录输入框标记 agy-extradirs-')
  assert.ok(text.includes('有反重力人设'), 'personas.js 缺少反重力人设判定标记')
})
