// DSH「通到微信」· B 站内置看片扫码登录与状态体检
//
// 零外部依赖：内置标准 ISO/IEC 18004 Byte Mode QR Code（Version 1..12, ECC-M）矩阵与 SVG 生成器。
// 仅调用 B 站官方 passport.bilibili.com / api.bilibili.com 接口；凭据复用 ~/.dsh/bili-humanism/credential.json，
// 暂停锁读取/解除内置 ~/.dsh/wechat-bili/pause.json（若旧 dsh-bili-humanism CLI 仍存在则顺手同步其暂停锁）。
// 全程绝不返回或打印任何 Cookie / SESSDATA / refresh_token 原文。

import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { atomicWriteJsonSync } from './host_ops.js'
import { resolveBiliPaths, getBiliPauseState, setBiliPauseState, clearBiliPauseState } from './bili_video.js'

const execFileAsync = promisify(execFile)
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const BILI_RISK_HTTP = new Set([401, 403, 412, 429])
const BILI_RISK_CODES = new Set([-101, -111, -352, -412, -509, -403])
const BILI_RISK_TEXT_RE = /v_voucher|captcha|验证码|风控|账号异常|账号存在风险|异常访问/i

function detectQrRisk(status, data, raw, { allowNotLoggedIn = false } = {}) {
  const st = Number(status)
  if (BILI_RISK_HTTP.has(st)) return { reason: `HTTP_${st}`, status: st, code: null }
  if (data && typeof data === 'object') {
    const code = Number(data.code)
    if (BILI_RISK_CODES.has(code) && !(allowNotLoggedIn && code === -101)) {
      return { reason: `API_${code}`, status: Number.isFinite(st) ? st : null, code }
    }
    if (data.data && typeof data.data === 'object') {
      const innerCode = Number(data.data.code)
      if (BILI_RISK_CODES.has(innerCode) && !(allowNotLoggedIn && innerCode === -101)) {
        return { reason: `API_${innerCode}`, status: Number.isFinite(st) ? st : null, code: innerCode }
      }
    }
    if (data.v_voucher || (data.data && typeof data.data === 'object' && data.data.v_voucher)) {
      return { reason: 'RISK_VOUCHER', status: Number.isFinite(st) ? st : null, code: null }
    }
    if (typeof data.message === 'string' && BILI_RISK_TEXT_RE.test(data.message)) {
      return { reason: 'RISK_TEXT', status: Number.isFinite(st) ? st : null, code: null }
    }
    return null
  }
  if (raw && BILI_RISK_TEXT_RE.test(String(raw).slice(0, 65536))) {
    return { reason: 'RISK_TEXT', status: Number.isFinite(st) ? st : null, code: null }
  }
  return null
}

// 任何扫码/状态接口遇到风控（HTTP 401/403/412/429、风控 code、v_voucher/验证码）同样落内置暂停锁；
// nav 匿名 code=-101 属未登录正常态，经 allowNotLoggedIn 放行。
async function fetchJsonChecked(fetcher, url, init, riskOpts = null, { allowNotLoggedIn = false } = {}) {
  const res = await fetcher(url, init)
  if (!res || !res.ok) {
    const status = res ? Number(res.status) : 0
    const rawErr = (() => { try { return String(res && res.statusText || '') } catch { return '' } })()
    const risk = detectQrRisk(status, null, rawErr, { allowNotLoggedIn })
    if (riskOpts && risk) setBiliPauseState({ reason: risk.reason, status: risk.status, code: risk.code, url }, riskOpts)
    throw new Error(`HTTP ${res ? res.status : 'unknown'}`)
  }
  let raw = ''
  try { raw = typeof res.text === 'function' ? await res.text() : '' } catch {}
  let data = null
  if (raw) {
    try { data = JSON.parse(raw) } catch { data = null }
  }
  if (!data && typeof res.json === 'function') {
    try { data = await res.json() } catch {}
  }
  const risk = detectQrRisk(res.status, data, raw, { allowNotLoggedIn })
  if (riskOpts && risk) setBiliPauseState({ reason: risk.reason, status: risk.status, code: risk.code, url }, riskOpts)
  return { res, data }
}

// ======================================================================
// 1. 零外部依赖标准 QR Code 编码器（Byte Mode, Version 1..12, ECC-M）
// ======================================================================

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]])

function rsGeneratorPoly(ecLen) {
  let poly = [1]
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0)
    const factor = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen)
  const rem = new Uint8Array(ecLen)
  for (const byte of data) {
    const factor = byte ^ rem[0]
    for (let i = 0; i < ecLen - 1; i++) rem[i] = rem[i + 1]
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) rem[i] ^= gfMul(gen[i + 1], factor)
    }
  }
  return rem
}

// ISO/IEC 18004 Table 9（ECC Level M，Version 1..12）：
// [totalDataCodewords, ecCodewordsPerBlock, group1Blocks, group1Data, group2Blocks, group2Data]
const QR_M_SPEC = [
  null,
  [16, 10, 1, 16, 0, 0],   // V1  (21x21)  max 14 bytes
  [28, 16, 1, 28, 0, 0],   // V2  (25x25)  max 26 bytes
  [44, 26, 1, 44, 0, 0],   // V3  (29x29)  max 42 bytes
  [64, 18, 2, 32, 0, 0],   // V4  (33x33)  max 62 bytes
  [86, 24, 2, 43, 0, 0],   // V5  (37x37)  max 84 bytes
  [108, 16, 4, 27, 0, 0],  // V6  (41x41)  max 106 bytes
  [124, 18, 4, 31, 0, 0],  // V7  (45x45)  max 122 bytes
  [154, 22, 2, 38, 2, 39], // V8  (49x49)  max 152 bytes
  [182, 22, 3, 36, 2, 37], // V9  (53x53)  max 180 bytes
  [216, 26, 4, 43, 1, 44], // V10 (57x57)  max 213 bytes
  [254, 30, 1, 50, 4, 51], // V11 (61x61)  max 251 bytes
  [290, 22, 6, 36, 2, 37], // V12 (65x65)  max 287 bytes
]

const ALIGN_POSITIONS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
]

// 18-bit version info for Version 7..12 (ISO/IEC 18004 Annex D)
const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
  11: 0x0bbf6,
  12: 0x0c762,
}

// 15-bit format info for ECC Level M (00) + mask 0..7 (pre-XORed with 0x5412)
const FORMAT_INFO_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
]

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

function chooseVersion(byteLen) {
  for (let v = 1; v < QR_M_SPEC.length; v++) {
    const countBits = v <= 9 ? 8 : 16
    const maxBytes = Math.floor((QR_M_SPEC[v][0] * 8 - 4 - countBits) / 8)
    if (byteLen <= maxBytes) return v
  }
  throw new Error(`QR 内容过长（${byteLen} 字节，超出 V12 容量）`)
}

function encodeCodewords(bytes, version) {
  const [totalData, ecLen, g1Blocks, g1Data, g2Blocks, g2Data] = QR_M_SPEC[version]
  const bits = []
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  // Byte mode indicator 0100
  pushBits(0b0100, 4)
  pushBits(bytes.length, version <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)
  const capBits = totalData * 8
  const term = Math.min(4, capBits - bits.length)
  for (let i = 0; i < term; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)
  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    data.push(byte)
  }
  const pads = [0xec, 0x11]
  let padIdx = 0
  while (data.length < totalData) data.push(pads[padIdx++ & 1])

  const dataBlocks = []
  const ecBlocks = []
  let offset = 0
  const groups = [
    [g1Blocks, g1Data],
    [g2Blocks, g2Data],
  ]
  for (const [count, len] of groups) {
    for (let i = 0; i < count; i++) {
      const blk = data.slice(offset, offset + len)
      offset += len
      dataBlocks.push(blk)
      ecBlocks.push(rsRemainder(blk, ecLen))
    }
  }
  const out = []
  const maxDataLen = Math.max(g1Data, g2Data)
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i])
  }
  for (let i = 0; i < ecLen; i++) {
    for (const blk of ecBlocks) out.push(blk[i])
  }
  return out
}

function drawFunctionPatterns(size, version) {
  const mat = Array.from({ length: size }, () => new Uint8Array(size))
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size))
  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    mat[r][c] = dark ? 1 : 0
    isFunc[r][c] = 1
  }
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr
        const c = c0 + dc
        if (r < 0 || c < 0 || r >= size || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark = inOuter && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6
          || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        )
        setFunc(r, c, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const pos = ALIGN_POSITIONS[version] || []
  for (const r of pos) {
    for (const c of pos) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunc(r + dr, c + dc, dark)
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false)
    setFunc(i, 8, false)
  }
  setFunc(size - 8, 8, true)

  // Version info for V7+
  if (version >= 7) {
    const vbits = VERSION_INFO_BITS[version]
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vbits >>> i) & 1)
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }
  return { mat, isFunc }
}

function writeFormatBits(mat, size, maskIdx) {
  const bits = FORMAT_INFO_M[maskIdx]
  // Around top-left finder
  const coordsA = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ]
  for (let i = 0; i < 15; i++) {
    const bit = (bits >>> (14 - i)) & 1
    const [r, c] = coordsA[i]
    mat[r][c] = bit
  }
  // Split between bottom-left and top-right finders
  for (let i = 0; i < 7; i++) {
    mat[size - 1 - i][8] = (bits >>> (14 - i)) & 1
  }
  for (let i = 0; i < 8; i++) {
    mat[8][size - 8 + i] = (bits >>> (7 - i)) & 1
  }
}

function penaltyScore(mat, size) {
  let score = 0
  // N1: 5+ same color in a row / col
  for (let r = 0; r < size; r++) {
    let run = 1
    for (let c = 1; c < size; c++) {
      if (mat[r][c] === mat[r][c - 1]) run += 1
      else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
  }
  for (let c = 0; c < size; c++) {
    let run = 1
    for (let r = 1; r < size; r++) {
      if (mat[r][c] === mat[r - 1][c]) run += 1
      else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
  }
  // N2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = mat[r][c]
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3
    }
  }
  // N3: finder-like 1:1:3:1:1 patterns
  const matchP = (arr, i) => {
    const a = arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 && arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1
    if (!a) return false
    const leftWhite = i >= 4 && !arr[i - 1] && !arr[i - 2] && !arr[i - 3] && !arr[i - 4]
    const rightWhite = i + 10 < arr.length && !arr[i + 7] && !arr[i + 8] && !arr[i + 9] && !arr[i + 10]
    return leftWhite || rightWhite
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 7; c++) if (matchP(mat[r], c)) score += 40
  }
  const colArr = new Uint8Array(size)
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colArr[r] = mat[r][c]
    for (let r = 0; r <= size - 7; r++) if (matchP(colArr, r)) score += 40
  }
  // N4: dark ratio balance
  let dark = 0
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (mat[r][c]) dark += 1
  const pct = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(pct - 50) / 5) * 10
  return score
}

/** 生成标准 QR Code 布尔矩阵（size × size）。 */
export function generateQrMatrix(text) {
  const bytes = Buffer.from(String(text == null ? '' : text), 'utf8')
  const version = chooseVersion(bytes.length)
  const size = version * 4 + 17
  const codewords = encodeCodewords(bytes, version)
  const { mat: base, isFunc } = drawFunctionPatterns(size, version)

  // Place data bits in upward/downward 2-column zigzag
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (isFunc[r][c]) continue
        let bit = 0
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1
          bitIdx += 1
        }
        base[r][c] = bit
      }
    }
    upward = !upward
  }

  let bestMask = 0
  let bestScore = Infinity
  let bestMat = null
  for (let m = 0; m < 8; m++) {
    const fn = MASK_FNS[m]
    const cand = base.map((row) => new Uint8Array(row))
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && fn(r, c)) cand[r][c] ^= 1
      }
    }
    writeFormatBits(cand, size, m)
    const sc = penaltyScore(cand, size)
    if (sc < bestScore) {
      bestScore = sc
      bestMask = m
      bestMat = cand
    }
  }
  return { version, size, mask: bestMask, matrix: bestMat }
}

/** 将文本编码为紧凑 SVG 字符串及可直接塞进 `<img src>` 的 Data URL。 */
export function renderQrSvg(text, { margin = 4, moduleSize = 6 } = {}) {
  const { size, version, matrix } = generateQrMatrix(text)
  const m = Math.max(2, Math.floor(Number(margin) || 4))
  const s = Math.max(2, Math.floor(Number(moduleSize) || 6))
  const dim = (size + m * 2) * s
  const parts = []
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) {
        parts.push(`M${(c + m) * s},${(r + m) * s}h${s}v${s}h-${s}z`)
      }
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges">`
    + `<rect width="100%" height="100%" fill="#ffffff"/>`
    + `<path d="${parts.join('')}" fill="#000000"/>`
    + `</svg>`
  const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
  return { svg, svgDataUrl, size, version }
}

// ======================================================================
// 2. B 站官方扫码登录、状态检测与 dsh-bili-humanism 暂停锁管理
// ======================================================================

function parseSetCookies(res) {
  const out = {}
  const list = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : [])
  for (const line of list) {
    const first = String(line || '').split(';')[0] || ''
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const k = first.slice(0, eq).trim()
    const v = first.slice(eq + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

function parseUrlCookies(rawUrl) {
  const out = {}
  try {
    const u = new URL(rawUrl)
    for (const k of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5']) {
      const v = u.searchParams.get(k)
      if (v) out[k] = v
    }
  } catch {}
  return out
}

function resolvePaths(opts = {}) {
  // 路径约定与 lib/bili_video.js 单一同源：凭据仍复用 credential.json，内置状态在 ~/.dsh/wechat-bili/。
  const base = resolveBiliPaths(opts)
  const biliCli = String(
    opts.biliCli || join(base.dshHome, 'profiles', 'desktop', 'node_modules', 'dsh-bili-humanism', 'bin', 'cli.mjs'),
  ).trim()
  return { ...base, biliCli }
}

async function fetchBuvid3(fetcher = globalThis.fetch, opts = {}) {
  try {
    const { data: j } = await fetchJsonChecked(fetcher, 'https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(10_000),
    }, opts, { allowNotLoggedIn: true })
    return String((j && j.data && j.data.b_3) || '').trim()
  } catch {
    return ''
  }
}

async function verifyNav(sessdata, buvid3, fetcher = globalThis.fetch, opts = {}) {
  if (!sessdata) return { code: -101, isLogin: false, mid: '', uname: '' }
  const cookie = [`SESSDATA=${sessdata}`, ...(buvid3 ? [`buvid3=${buvid3}`] : [])].join('; ')
  const { data: j } = await fetchJsonChecked(fetcher, 'https://api.bilibili.com/x/web-interface/nav', {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie },
    signal: AbortSignal.timeout(10_000),
  }, opts, { allowNotLoggedIn: true })
  const d = (j && j.data) || {}
  return {
    code: Number(j && j.code),
    isLogin: Boolean(d.isLogin),
    mid: d.mid ? String(d.mid) : '',
    uname: d.uname ? String(d.uname) : '',
  }
}

async function runBiliCli(args, paths) {
  if (!paths.biliCli || !existsSync(paths.biliCli)) {
    // 旧插件未安装属正常形态：内置看片已就绪，静默跳过旧 CLI 同步，不算失败。
    return { ok: false, installed: false, skipped: true, note: '' }
  }
  try {
    const { stdout } = await execFileAsync(process.execPath, [paths.biliCli, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 12_000,
      env: {
        ...process.env,
        BILI_HUMANISM_HOME: paths.biliHome,
        BILI_HUMANISM_CREDENTIAL_FILE: paths.credFile,
      },
    })
    let parsed = null
    try {
      parsed = JSON.parse(String(stdout || '').trim())
    } catch {}
    return { ok: true, installed: true, parsed, raw: String(stdout || '').trim() }
  } catch (e) {
    const errText = String((e && (e.stderr || e.stdout || e.message)) || e).trim().slice(0, 220)
    return { ok: false, installed: true, note: errText }
  }
}

/**
 * 查询当前 B 站凭据登录态、内置暂停锁与（若仍安装）旧 dsh-bili-humanism 暂停状态。
 * 返回 ok:true、installed（旧 CLI 是否存在）、builtinReady/nativeReady、loggedIn、uname、mid、
 * hasCredential、hasRefreshToken、updatedAt、paused、pauseReason、pauseSource('native'|'legacy'|'')。
 * 绝不返回 Cookie / refresh_token 原文。
 */
export async function checkBiliLoginStatus(opts = {}) {
  const paths = resolvePaths(opts)
  const fetcher = opts.fetcher || globalThis.fetch
  const cliInstalled = existsSync(paths.biliCli)
  const hasCredFile = existsSync(paths.credFile)
  let cred = null
  if (hasCredFile) {
    try {
      cred = JSON.parse(readFileSync(paths.credFile, 'utf8'))
    } catch {}
  }

  let nav = { code: -101, isLogin: false, mid: '', uname: '' }
  if (cred && cred.sessdata) {
    try {
      nav = await verifyNav(String(cred.sessdata), String(cred.buvid3 || ''), fetcher, opts)
    } catch (e) {
      nav = { code: -1, isLogin: false, mid: '', uname: '', error: String((e && e.message) || e) }
    }
  }

  // 内置暂停锁优先；旧插件存在且未 skipCli 时再合并其暂停状态（不存在不算错误）。
  const nativePause = getBiliPauseState(opts)
  let paused = Boolean(nativePause.paused)
  let pauseReason = nativePause.paused ? String(nativePause.reason || 'RISK_CONTROL') : ''
  let pauseSource = nativePause.paused ? 'native' : ''
  if (cliInstalled && opts.skipCli !== true) {
    let legacyPaused = false
    let legacyReason = ''
    const st = await runBiliCli(['status'], paths)
    if (st.ok && st.parsed && typeof st.parsed === 'object') {
      const pObj = st.parsed.pause || (st.parsed.control && st.parsed.control.pause) || null
      if (pObj) {
        legacyPaused = true
        legacyReason = typeof pObj === 'object' ? String(pObj.reason || 'PERSISTENT_PAUSE') : String(pObj)
      }
    } else if (st.note && st.note.includes('PERSISTENT_PAUSE')) {
      legacyPaused = true
      legacyReason = 'PERSISTENT_PAUSE'
    }
    if (legacyPaused && !nativePause.paused) {
      paused = true
      pauseReason = legacyReason
      pauseSource = 'legacy'
    }
  }

  return {
    ok: true,
    installed: cliInstalled,
    builtinReady: true,
    nativeReady: true,
    hasCredential: Boolean(cred && cred.sessdata),
    loggedIn: Boolean(nav.isLogin),
    uname: nav.uname || '',
    mid: nav.mid || '',
    hasRefreshToken: Boolean(cred && cred.refresh_token),
    updatedAt: String((cred && cred.updated_at) || ''),
    paused,
    pauseReason,
    pauseSource,
  }
}

/** 申请 B 站官方登录二维码，返回可直接放进 `<img src>` 的 SVG Data URL。 */
export async function startBiliQrSession(opts = {}) {
  const fetcher = opts.fetcher || globalThis.fetch
  const { data: j } = await fetchJsonChecked(fetcher, 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
    signal: AbortSignal.timeout(10_000),
  }, opts)
  if (!j || j.code !== 0 || !j.data || !j.data.url || !j.data.qrcode_key) {
    return { ok: false, 说: `申请 B 站登录二维码失败（code=${j && j.code}）` }
  }
  const { url, qrcode_key: qrcodeKey } = j.data
  const { svgDataUrl, version } = renderQrSvg(url, { margin: 4, moduleSize: 6 })
  return {
    ok: true,
    qrcodeKey,
    svgDataUrl,
    qrVersion: version,
    expiresInSec: 180,
    说: '请打开手机哔哩哔哩 App 扫一扫二维码，并在手机上点「确认登录」',
  }
}

/** 轮询扫码结果；登录成功后自动写入 credential.json 并解除 dsh-bili-humanism 暂停锁。 */
export async function pollBiliQrSession(qrcodeKey, opts = {}) {
  const key = String(qrcodeKey || '').trim()
  if (!key) return { ok: false, status: 'invalid', 说: '缺 qrcodeKey' }
  const paths = resolvePaths(opts)
  const fetcher = opts.fetcher || globalThis.fetch

  const { res, data: j } = await fetchJsonChecked(
    fetcher,
    `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`,
    {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(10_000),
    },
    opts,
  )
  const data = (j && j.data) || {}
  const code = Number(data.code)

  if (code === 86101) {
    return { ok: true, status: 'waiting', 说: '等待手机 B 站扫码…' }
  }
  if (code === 86090) {
    return { ok: true, status: 'scanned', 说: '已扫码，请在手机上点「确认登录」…' }
  }
  if (code === 86038) {
    return { ok: true, status: 'expired', 说: '二维码已过期，请重新点击生成' }
  }
  if (code !== 0) {
    return { ok: false, status: 'error', 说: `扫码接口返回异常（code=${code}：${data.message || ''}）` }
  }

  const cookies = { ...parseUrlCookies(data.url || ''), ...parseSetCookies(res) }
  const sessdata = String(cookies.SESSDATA || '').trim()
  if (!sessdata) {
    return { ok: false, status: 'error', 说: '扫码已确认但未提取到 SESSDATA，请重试' }
  }
  const refreshToken = String(data.refresh_token || '').trim()

  let oldCred = {}
  try {
    if (existsSync(paths.credFile)) oldCred = JSON.parse(readFileSync(paths.credFile, 'utf8'))
  } catch {}
  const buvid3 = (await fetchBuvid3(fetcher, opts)) || String(oldCred.buvid3 || '').trim()
  const nav = await verifyNav(sessdata, buvid3, fetcher, opts)
  if (!nav.isLogin) {
    return { ok: false, status: 'error', 说: `新凭据校验未通过（code=${nav.code}）` }
  }

  if (existsSync(paths.credFile)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    try { copyFileSync(paths.credFile, `${paths.credFile}.bak-${stamp}`) } catch {}
  }
  const nextCred = {
    sessdata,
    buvid3,
    ...(cookies.bili_jct ? { bili_jct: cookies.bili_jct } : {}),
    ...(cookies.DedeUserID ? { dede_user_id: cookies.DedeUserID } : {}),
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    updated_at: new Date().toISOString(),
  }
  atomicWriteJsonSync(paths.credFile, nextCred, { spaces: 2 })

  // 扫码成功即解除内置暂停锁；旧 CLI 仅在确实安装且未 skipCli 时顺手 resume，不存在静默跳过。
  const nativeCleared = clearBiliPauseState(opts)
  const cliInstalled = existsSync(paths.biliCli)
  let legacyCleared = true
  let legacyTried = false
  let legacyNote = ''
  if (cliInstalled && opts.skipCli !== true) {
    legacyTried = true
    const resumed = await runBiliCli(['resume', '--acknowledge-account-risk'], paths)
    legacyCleared = Boolean(resumed.ok)
    legacyNote = String(resumed.note || '')
  }
  const pauseCleared = Boolean(nativeCleared.ok && legacyCleared)
  return {
    ok: true,
    status: 'confirmed',
    uname: nav.uname,
    mid: nav.mid,
    hasRefreshToken: Boolean(refreshToken),
    pauseCleared,
    nativePauseCleared: Boolean(nativeCleared.ok),
    legacyResumed: legacyTried ? legacyCleared : null,
    ...(legacyTried && !legacyCleared && legacyNote ? { legacyNote } : {}),
    说: `✓ B 站登录成功（${nav.uname || nav.mid}），已保存独立凭据${pauseCleared ? '并解除暂停锁' : ''}；内置看片已就绪，无需额外插件。`,
  }
}

/**
 * 单独解除 B 站看片暂停锁：先清内置 pause.json；若旧 dsh-bili-humanism CLI 仍存在则顺手同步解除其
 * PERSISTENT_PAUSE；旧插件不存在也返回成功（不再报“未安装插件”）。
 */
export async function resumeBiliPause(opts = {}) {
  const paths = resolvePaths(opts)
  const native = clearBiliPauseState(opts)
  const cliInstalled = existsSync(paths.biliCli)
  if (!cliInstalled || opts.skipCli === true) {
    if (!native.ok) return { ok: false, pauseCleared: false, nativeCleared: false, legacyCleared: false, 说: '解除 B 站内置暂停锁失败' }
    return { ok: true, pauseCleared: true, nativeCleared: true, legacyCleared: false, legacySkipped: true, 说: '✓ 已解除 B 站内置暂停锁' }
  }
  const r = await runBiliCli(['resume', '--acknowledge-account-risk'], paths)
  if (!r.ok) {
    return {
      ok: false,
      pauseCleared: false,
      nativeCleared: Boolean(native.ok),
      legacyCleared: false,
      说: `已解除 B 站内置暂停锁，但旧插件暂停锁解除失败：${String(r.note || '').trim().slice(0, 160) || '未知错误'}`,
    }
  }
  if (!native.ok) return { ok: false, pauseCleared: false, nativeCleared: false, legacyCleared: true, 说: '旧插件暂停锁已解除，但 B 站内置暂停锁解除失败' }
  return { ok: true, pauseCleared: true, nativeCleared: true, legacyCleared: true, 说: '✓ 已解除 B 站内置暂停锁与旧插件 PERSISTENT_PAUSE' }
}
