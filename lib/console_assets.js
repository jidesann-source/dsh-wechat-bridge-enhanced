// lib/console_assets.js — 读取独立 Web 控制台壳层与静态资产（白名单 + mtimeMs 轻量缓存）
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const CONSOLE_ASSET_FILES = Object.freeze({
  'console.css': Object.freeze({ rel: 'console.css', mime: 'text/css; charset=utf-8' }),
  'app.js': Object.freeze({ rel: 'app.js', mime: 'application/javascript; charset=utf-8' }),
  'api.js': Object.freeze({ rel: 'api.js', mime: 'application/javascript; charset=utf-8' }),
  'store.js': Object.freeze({ rel: 'store.js', mime: 'application/javascript; charset=utf-8' }),
  'ui.js': Object.freeze({ rel: 'ui.js', mime: 'application/javascript; charset=utf-8' }),
  'pages/overview.js': Object.freeze({ rel: 'pages/overview.js', mime: 'application/javascript; charset=utf-8' }),
  'pages/personas.js': Object.freeze({ rel: 'pages/personas.js', mime: 'application/javascript; charset=utf-8' }),
  'pages/capabilities.js': Object.freeze({ rel: 'pages/capabilities.js', mime: 'application/javascript; charset=utf-8' }),
  'pages/memory.js': Object.freeze({ rel: 'pages/memory.js', mime: 'application/javascript; charset=utf-8' }),
  'pages/ops.js': Object.freeze({ rel: 'pages/ops.js', mime: 'application/javascript; charset=utf-8' }),
})

let html缓存文件 = ''
let html缓存mtimeMs = -1
let html缓存内容 = ''

const 资产缓存 = new Map()

/**
 * 读取 lib/assets/console/index.html 的 UTF-8 文本；去 BOM，按 mtimeMs 缓存。
 * @param {string} pluginRoot 插件根目录
 * @returns {string}
 */
export function loadConsoleHtml(pluginRoot) {
  const root = String(pluginRoot == null ? '' : pluginRoot).trim()
  const filePath = join(root, 'lib', 'assets', 'console', 'index.html')
  const st = statSync(filePath)
  const mtimeMs = Number(st.mtimeMs) || 0
  if (html缓存文件 === filePath && html缓存mtimeMs === mtimeMs) {
    return html缓存内容
  }
  const html = String(readFileSync(filePath, 'utf8')).replace(/^\uFEFF/, '')
  html缓存文件 = filePath
  html缓存mtimeMs = mtimeMs
  html缓存内容 = html
  return html
}

/**
 * 按精确白名单读取控制台静态资产；非法键 / 路径穿越键直接返回 null。
 * @param {string} pluginRoot 插件根目录
 * @param {string} assetKey 白名单键（如 'app.js' 或 'pages/overview.js'）
 * @returns {{ content: string, mime: string } | null}
 */
export function loadConsoleAsset(pluginRoot, assetKey) {
  if (typeof assetKey !== 'string') return null
  if (!Object.prototype.hasOwnProperty.call(CONSOLE_ASSET_FILES, assetKey)) return null
  const entry = CONSOLE_ASSET_FILES[assetKey]
  if (!entry || typeof entry.rel !== 'string') return null
  const root = String(pluginRoot == null ? '' : pluginRoot).trim()
  if (!root) return null
  const filePath = join(root, 'lib', 'assets', 'console', entry.rel)
  let st
  try {
    st = statSync(filePath)
  } catch (error) {
    return null
  }
  const mtimeMs = Number(st.mtimeMs) || 0
  const cached = 资产缓存.get(filePath)
  if (cached && cached.mtimeMs === mtimeMs && cached.mime === entry.mime) {
    return { content: cached.content, mime: cached.mime }
  }
  let content = ''
  try {
    content = String(readFileSync(filePath, 'utf8')).replace(/^\uFEFF/, '')
  } catch (error) {
    return null
  }
  资产缓存.set(filePath, { mtimeMs, content, mime: entry.mime })
  return { content, mime: entry.mime }
}
