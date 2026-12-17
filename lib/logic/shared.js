// lib/logic/shared.js — 底层纯工具：类型判断 / 安全切片 / 孤立代理清洗 / 人设 ID 净化
// 零内部依赖；供其余 10 个领域模块复用。
// ---------- 小工具 ----------

const 是对象 = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)


const 串们 = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
  return String(v == null ? '' : v)
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}


const 数 = (v, 默认) => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : 默认
}


const 数或默认 = (v, 默认) => (v == null || v === '' ? 默认 : 数(v, 默认))


/** 空 / 非数字回默认，数字夹在 [最小, 最大] 内（不要把用户填的 999 静默变成 0）。 */
const 夹数 = (v, 默认, 最小, 最大) => {
  if (v == null || v === '') return 数(默认, 最小)
  // 布尔 / 数组 / 对象不是「秒数」：回默认，别让 false 被 Number() 变成 0。
  if (typeof v === 'boolean' || typeof v === 'object') return 数(默认, 最小)
  const n = Number(v)
  if (!Number.isFinite(n)) return 数(默认, 最小)
  return Math.max(最小, Math.min(最大, n))
}


/**
 * 清洗字符串中的孤立 UTF-16 代理：保留完整代理对（emoji 等非 BMP 字符），只剥掉没有配对的高位/低位代理。
 * 逐字符扫描并显式配对，避免正则 lookbehind 的 Node 兼容性差异，也避免把完整 emoji 拆坏。
 * @param {unknown} text
 * @returns {string}
 */
export function sanitizeLoneSurrogates(text) {
  const s = String(text == null ? '' : text)
  let out = ''
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i] + s[i + 1]
        i += 1
      }
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue
    out += s[i]
  }
  return out
}


/**
 * 按 UTF-16 码元安全截取头部文本：先清洗孤立代理，切点若正好落在高位代理上则退 1 格，绝不劈开代理对。
 * @param {unknown} text
 * @param {number} maxUnits
 * @returns {string}
 */
export function safeSliceText(text, maxUnits) {
  const s = sanitizeLoneSurrogates(text)
  const max = Math.max(0, Math.floor(Number(maxUnits) || 0))
  if (s.length <= max) return s
  let cut = max
  if (cut > 0) {
    const code = s.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1
  }
  return s.slice(0, cut)
}


/**
 * 按 UTF-16 码元安全截取尾部文本：先清洗孤立代理，起点若落在低位代理上则后移 1 格，绝不劈开代理对。
 * @param {unknown} text
 * @param {number} maxUnits
 * @returns {string}
 */
export function safeSliceTailText(text, maxUnits) {
  const s = sanitizeLoneSurrogates(text)
  const max = Math.max(0, Math.floor(Number(maxUnits) || 0))
  if (s.length <= max) return s
  if (max <= 0) return ''
  let start = s.length - max
  const code = s.charCodeAt(start)
  if (code >= 0xdc00 && code <= 0xdfff) start += 1
  return s.slice(start)
}


// ---------- 多工作区独立人设与独立记忆分桶（纯逻辑） ----------

const RESERVED_PERSONA_IDS = new Set(['default', 'shared', 'global', 'all', '__default__', '__all__'])


/**
 * 净化人设 ID：仅保留安全文件名字符 `[a-z0-9_-]`，拦截保留字与路径穿越。
 *
 * @param {any} raw
 * @returns {string}
 */
export function sanitizePersonaId(raw) {
  const s = String(raw == null ? '' : raw)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 32)
  if (!s || RESERVED_PERSONA_IDS.has(s)) return ''
  return s
}

// 内部共享小工具：通过默认导出给其他逻辑模块复用，不被 Barrel 的 export * 泄出
  export default { 是对象, 串们, 数, 数或默认, 夹数 }

