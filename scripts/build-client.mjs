// 零依赖拼装脚本：lib/client_src/*.js -> lib/client.js
//
// 用法：
//   node scripts/build-client.mjs          重新生成 lib/client.js
//   node scripts/build-client.mjs --check  仅校验磁盘上的 lib/client.js 与源码分片是否 100% 同步
//
// 产物固定为 UTF-8 无 BOM + 纯 LF，并保留 DSH 前端唯一认的
// window.__ModuleLoader__.load({ id, factory }) 单文件封装。

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const SRC_DIR = join(ROOT, 'lib', 'client_src')
export const OUT_FILE = join(ROOT, 'lib', 'client.js')

// 外框模板（原 lib/client.js L1-17）：单文件模块加载器头部，保持原样。
export const HEADER_LINES = [
  '// DSH「通到微信」· 网页半边',
  '//',
  '// 在 **DSH 设置** 左侧栏加一项「通到微信」：',
  '//   精简顶栏（标题 + 版本 + 状态胶囊 + 单启停按钮）+ 主行动卡 + 高频快捷控制 + 健康摘要：',
  '//   总览与会话 / 人设与群管 / 能力与集成 / 记忆与档案 / 表情包工作台 / 运维与诊断。',
  '//',
  '// ⚠ 这里不碰会话、不发消息，只是往宿主那几条 /dsh-wechat-bridge/* 路由上读写。',
  '',
  "window.__ModuleLoader__.load({",
  "  id: 'dsh-wechat-bridge',",
  '  factory: (require) => {',
  '    var module = { exports: {} }',
  '    var exports = module.exports',
  '',
  "    const React = require('react')",
  "    const inject = ['slots']",
  '',
]

function normalizeText(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function stripSingleTrailingNewline(text) {
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

export function listShardFiles() {
  return readdirSync(SRC_DIR)
    .filter((name) => name.endsWith('.js'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

export function buildClientSource() {
  const files = listShardFiles()
  if (files.length === 0) {
    throw new Error('lib/client_src 下没有找到任何 .js 源码分片')
  }
  const parts = files.map((name) => {
    const raw = readFileSync(join(SRC_DIR, name), 'utf8')
    return stripSingleTrailingNewline(normalizeText(raw))
  })
  const code = [HEADER_LINES.join('\n'), ...parts].join('\n') + '\n'
  const sha256 = createHash('sha256').update(Buffer.from(code, 'utf8')).digest('hex')
  return { code, files, sha256 }
}

export function sha256OfFile(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function main(argv) {
  const check = argv.includes('--check')
  const { code, files, sha256 } = buildClientSource()
  if (check) {
    if (!existsSync(OUT_FILE)) {
      console.error('[build-client --check] 失败：缺少产物 lib/client.js')
      process.exit(1)
    }
    const actual = sha256OfFile(OUT_FILE)
    if (actual !== sha256) {
      console.error('[build-client --check] 失败：lib/client.js 与 lib/client_src/*.js 不同步')
      console.error(`  期望 SHA256: ${sha256}`)
      console.error(`  实际 SHA256: ${actual}`)
      console.error('  请运行 node scripts/build-client.mjs 重新生成。')
      process.exit(1)
    }
    console.log(`[build-client --check] OK：${files.length} 个分片与 lib/client.js 完全同步 (${sha256.slice(0, 12)})`)
    return
  }
  writeFileSync(OUT_FILE, Buffer.from(code, 'utf8'))
  console.log(`[build-client] 已生成 lib/client.js：${files.length} 个分片，${code.length} 字符，SHA256 ${sha256.slice(0, 12)}`)
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) main(process.argv.slice(2))
