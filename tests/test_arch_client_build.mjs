// 架构守卫：lib/client_src/*.js 分片必须与单文件产物 lib/client.js 100% 同步，
// 且产物保持 DSH 前端唯一认的 window.__ModuleLoader__.load 外框与关键 UI 修复标记。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildClientSource, listShardFiles, OUT_FILE, SRC_DIR } from '../scripts/build-client.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUILD_SCRIPT = join(ROOT, 'scripts', 'build-client.mjs')

const EXPECTED_SHARDS = [
  '00_api_styles.js',
  '01_primitives.js',
  '02_state_config.js',
  '10_tab_overview.js',
  '20_tab_group_persona.js',
  '30_tab_media_cap.js',
  '40_tab_memory.js',
  '50_view_ops.js',
  '99_app_entry.js',
]

function assertNoBomPureLf(buffer, label) {
  assert.ok(!(buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf), `${label} 不应含 UTF-8 BOM`)
  assert.equal(buffer.includes(Buffer.from('\r\n')), false, `${label} 应为纯 LF（发现 CRLF）`)
  assert.equal(buffer.includes(Buffer.from('\r')), false, `${label} 应为纯 LF（发现孤立 CR）`)
}

test('client_src 分片齐全（9 个）且均为 UTF-8 无 BOM + 纯 LF', () => {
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

test('lib/client.js 字节级等于内存拼装结果，且为 UTF-8 无 BOM + 纯 LF', () => {
  const onDisk = readFileSync(OUT_FILE)
  assertNoBomPureLf(onDisk, 'lib/client.js')
  const { code, sha256, files } = buildClientSource()
  assert.equal(files.length, 9)
  assert.equal(createHash('sha256').update(onDisk).digest('hex'), sha256)
  assert.equal(onDisk.toString('utf8'), code)
})

test('lib/client.js 保留单文件模块加载外框与关键 UI 修复标记', () => {
  const text = readFileSync(OUT_FILE, 'utf8')
  assert.ok(text.includes('window.__ModuleLoader__.load({'), '缺少 window.__ModuleLoader__.load 外框')
  assert.ok(text.includes("id: 'dsh-wechat-bridge'"), '缺少模块 id')
  assert.ok(text.includes('agy-extradirs-'), '缺少 AGY 额外目录输入框标记 agy-extradirs-')
  assert.ok(text.includes('有反重力人设'), '缺少反重力人设判定标记')
  assert.ok(text.includes('exports.apply = apply'), '缺少 slots 挂载出口 exports.apply')
  assert.ok(text.includes('exports.inject = inject'), '缺少 exports.inject')
})
