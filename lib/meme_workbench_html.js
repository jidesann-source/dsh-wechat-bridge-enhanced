// lib/meme_workbench_html.js — 读取独立表情包工作台单页 HTML（按 mtimeMs 轻量缓存）
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

let 缓存文件 = ''
let 缓存mtimeMs = -1
let 缓存内容 = ''

/**
 * 读取 lib/assets/meme_workbench.html 的 UTF-8 文本；文件 mtimeMs 未变时复用内存缓存。
 * @param {string} pluginRoot 插件根目录
 * @returns {string}
 */
export function loadMemeWorkbenchHtml(pluginRoot) {
  const root = String(pluginRoot == null ? '' : pluginRoot).trim()
  const filePath = join(root, 'lib', 'assets', 'meme_workbench.html')
  const st = statSync(filePath)
  const mtimeMs = Number(st.mtimeMs) || 0
  if (缓存文件 === filePath && 缓存mtimeMs === mtimeMs) {
    return 缓存内容
  }
  const html = String(readFileSync(filePath, 'utf8')).replace(/^\uFEFF/, '')
  缓存文件 = filePath
  缓存mtimeMs = mtimeMs
  缓存内容 = html
  return html
}
