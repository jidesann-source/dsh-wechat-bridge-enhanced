// DSH「通到微信」· 看图
//
// 微信里发来的图片 / 表情包，先经本机 Pillow 统一预处理，再按
// 「本机反重力 agy 强视觉优先 → DSH 宿主免密钥账号通道兜底」看一遍，
// 把描述带进会话并按原图 SHA256 本地缓存。只做「看」，不碰微信、不发消息。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { atomicWriteJsonSync } from './host_ops.js'
import { parseVisionImageCategory, parseMultiImageDescriptions } from './host_logic.js'

const 家 = process.env.DSH_HOME || join(homedir(), '.dsh')
const 缓存文件 = join(家, 'wechat-vision-cache.json')
const 缓存上限 = 500
const 缓存版本 = 3
const 单图上限 = 20 * 1024 * 1024
const 最小边 = 32
// 进程内单飞表（按 内容哈希|场景 建键）：后台预热还没落盘缓存时，/receive 进来直接复用同一 Promise，
// 既不重复调模型花双份额度，也能直接承接剩余耗时。
const 在看任务 = new Map()
// 进程内缓存与防抖落盘：首次读惰性加载一次，后续 O(1) 读内存；写回只更新内存并挂 500ms 防抖定时器。
let memCache = null
let flushTimer = null
let cacheDirty = false
let memCachePath = ''
let pendingCacheLimit = 缓存上限
const 缓存防抖毫秒 = 500

// 统一预处理：格式识别、动图选帧、透明铺底、限边长/体积都交给本机 Python/Pillow。
// 运行时自带的嵌入式 Python 里已经装好 Pillow，不额外引入 sharp 等原生依赖。
const 本文件目录 = dirname(fileURLToPath(import.meta.url))
const 预处理脚本 = join(本文件目录, '..', 'bridge', 'wx_vision.py')
const 运行版Python = join(家, 'wechat-bridge-runtime', 'python', 'python.exe')
const execFileAsync = promisify(execFile)

const 找Python = () => {
  const 候选 = [
    process.env.DSH_WECHAT_PYTHON,
    process.env.DSH_BRIDGE_PYTHON,
    运行版Python,
    'python',
  ]
  for (const c of 候选) {
    const s = String(c == null ? '' : c).trim()
    if (!s) continue
    if (s === 'python' || s === 'python3' || existsSync(s)) return s
  }
  return ''
}

const 掐短 = (s, n = 80) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

const 视觉记日志 = (logger, level, msg, meta = {}) => {
  try {
    if (logger && typeof logger[level] === 'function') logger[level]('vision', msg, meta)
  } catch (error) {}
}

const 读缓存 = () => {
  if (memCache && memCachePath === 缓存文件) return memCache
  try {
    const o = JSON.parse(readFileSync(缓存文件, 'utf8').replace(/^\uFEFF/, ''))
    memCache = o && typeof o === 'object' && !Array.isArray(o) ? o : {}
  } catch (error) {
    memCache = {}
  }
  memCachePath = 缓存文件
  return memCache
}

const 裁剪缓存表 = (表, maxLimit = 缓存上限) => {
  const raw = Number(maxLimit)
  const 上限 = Number.isFinite(raw) ? Math.min(5000, Math.max(50, Math.floor(raw))) : 缓存上限
  const 条目 = Object.entries(表)
    .sort((a, b) => Number(b[1] && b[1].时间 || 0) - Number(a[1] && a[1].时间 || 0))
    .slice(0, 上限)
  return Object.fromEntries(条目)
}

const 立即落盘 = () => {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!cacheDirty || !memCache) {
    cacheDirty = false
    return
  }
  try {
    const 裁剪后 = 裁剪缓存表(memCache, pendingCacheLimit)
    memCache = 裁剪后
    memCachePath = 缓存文件
    atomicWriteJsonSync(缓存文件, 裁剪后, { spaces: 0 })
  } catch (error) {}
  cacheDirty = false
}

/** 同步把内存里待落盘的看图缓存刷到磁盘（进程退出 / 测试 / 关键节点调用）。 */
export function flushVisionCacheSync() {
  立即落盘()
}

/** 仅供测试隔离：清空进程内缓存与防抖定时器，不写磁盘。 */
export function _resetVisionCacheForTest() {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  memCache = null
  memCachePath = ''
  cacheDirty = false
  pendingCacheLimit = 缓存上限
  在看任务.clear()
}

const 写缓存 = (表, maxLimit = 缓存上限) => {
  try {
    const raw = Number(maxLimit)
    pendingCacheLimit = Number.isFinite(raw) ? Math.min(5000, Math.max(50, Math.floor(raw))) : 缓存上限
    memCache = 表
    memCachePath = 缓存文件
    cacheDirty = true
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = setTimeout(() => {
      flushTimer = null
      立即落盘()
    }, 缓存防抖毫秒)
    if (flushTimer && typeof flushTimer.unref === 'function') flushTimer.unref()
  } catch (error) {}
}

/**
 * 认文件头，不信扩展名 —— 微信存的图经常没后缀，或者 `.png` 里其实是 WebP。
 *
 * 以前只认 GIF/PNG/JPEG/WebP 四种，BMP/TIFF/HEIC/AVIF 一律当成
 * 「不是能认的图片格式」直接丢掉；GIF/WebP 又把原始字节直传接口，
 * 各家视觉模型对 MIME 支持不一，400 的时候只留下一条笼统的看图失败。
 * 现在这里只负责「认出真实格式」，真正发给接口前统一走 准备图片() 转 JPEG。
 */
export const 检测图片类型 = (buf) => {
  if (!buf || typeof buf.length !== 'number' || !buf.length) return ''
  const 头 = (a, b) => buf.subarray(a, b).toString('ascii')
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 8 && buf[0] === 0x89 && 头(1, 4) === 'PNG') return 'image/png'
  if (buf.length >= 6 && (头(0, 6) === 'GIF87a' || 头(0, 6) === 'GIF89a')) return 'image/gif'
  if (buf.length >= 12 && 头(0, 4) === 'RIFF' && 头(8, 12) === 'WEBP') return 'image/webp'
  if (buf.length >= 2 && 头(0, 2) === 'BM') return 'image/bmp'
  if (buf.length >= 4 && (头(0, 4) === 'II*\x00' || 头(0, 4) === 'MM\x00*')) return 'image/tiff'
  if (buf.length >= 12 && 头(4, 8) === 'ftyp') {
    let 品牌 = 头(8, 12)
    for (let i = 16; i + 4 <= Math.min(buf.length, 64); i += 4) {
      const b = 头(i, i + 4)
      if (['avif', 'avis'].includes(b)) return 'image/avif'
      if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'].includes(b)) {
        return 'image/heic'
      }
    }
    if (['avif', 'avis'].includes(品牌)) return 'image/avif'
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(品牌)) return 'image/heic'
  }
  if (buf.length >= 4 && 头(0, 4) === '\x00\x00\x01\x00') return 'image/x-icon'
  if (buf.length >= 4 && 头(0, 4) === 'wxgf') return 'application/octet-stream'
  return ''
}

const 图片类型 = 检测图片类型

/**
 * 纯 Node 零依赖读取 JPEG 尺寸：扫描 SOF0~SOF3（0xFFC0..0xFFC3）段。
 * 解析失败返回 null。
 */
export function readJpegDimensions(buf) {
  if (!buf || typeof buf.length !== 'number' || buf.length < 4) return null
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null
  let i = 2
  while (i + 1 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1
      continue
    }
    while (i < buf.length && buf[i] === 0xff) i += 1
    if (i >= buf.length) break
    const marker = buf[i]
    i += 1
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (marker === 0xd9 || marker === 0xda) break
    if (i + 1 >= buf.length) break
    const len = buf.readUInt16BE(i)
    if (len < 2) break
    if (marker >= 0xc0 && marker <= 0xc3) {
      if (i + 7 > buf.length) return null
      const height = buf.readUInt16BE(i + 3)
      const width = buf.readUInt16BE(i + 5)
      if (!width || !height) return null
      return { width, height }
    }
    i += len
  }
  return null
}

/** 纯 Node 洁净 JPEG 快路径：小体积、≤2048 且明确非空白时直接跳过 Python 冷启动。 */
const 尝试图片快路径 = (p) => {
  try {
    const st = statSync(p)
    if (!st.size || st.size > 4 * 1024 * 1024) return null
    const buf = readFileSync(p)
    if (!buf.length || buf.length > 4 * 1024 * 1024) return null
    if (检测图片类型(buf) !== 'image/jpeg') return null
    const dims = readJpegDimensions(buf)
    if (
      !dims
      || dims.width > 2048 || dims.height > 2048
      || dims.width < 最小边 || dims.height < 最小边
    ) return null
    return {
      ok: true,
      path: p,
      mime: 'image/jpeg',
      临时: '',
      源格式: 'JPEG',
      转码: false,
      空白: false,
      帧: 0,
      帧数: 1,
      拼图: false,
      拼图帧: [],
      说明: 'node-fastpath',
    }
  } catch (error) {
    return null
  }
}

/**
 * 调用本机 Pillow 统一预处理一张图：
 *   - 魔数识别真实格式（扩展名只作参考）；
 *   - 动图选第一张有可见内容的帧（避开全透明首帧）；
 *   - 透明通道按内容铺白/深灰底；
 *   - 非 JPEG/PNG、扩展名不符、超大尺寸/体积统一转标准 JPEG（最长边 2048，≤4MB）。
 *
 * 返回 { ok, path, mime, 临时, 源格式, 转码, 空白, 说明 }。
 * `临时` 非空时调用方读完文件要删掉整个目录。
 */
export async function 准备图片(路径, opts = {}) {
  const p = String(路径 == null ? '' : 路径).trim()
  if (!p || !existsSync(p)) return { ok: false, reason: '图片文件不在了' }
  if (opts && opts.knownBlank === false) {
    const 快 = 尝试图片快路径(p)
    if (快) return 快
  }
  const py = 找Python()
  if (!py || !existsSync(预处理脚本)) {
    return { ok: false, reason: '找不到本机图片预处理解释器（Pillow）' }
  }
  const 临时 = mkdtempSync(join(tmpdir(), 'dsh-vision-'))
  try {
    const { stdout } = await execFileAsync(
      py,
      [预处理脚本, '--src', p, '--out-dir', 临时],
      { encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
    )
    const 行 = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
    const o = JSON.parse(行)
    if (!o || !o.ok) {
      try { rmSync(临时, { recursive: true, force: true }) } catch (e) {}
      return { ok: false, reason: String((o && o.reason) || '图片预处理失败') }
    }
    const 要清理 = o.path !== p
    if (!要清理) {
      try { rmSync(临时, { recursive: true, force: true }) } catch (e) {}
    }
    return {
      ok: true,
      path: o.path,
      mime: o.mime || 'image/jpeg',
      临时: 要清理 ? 临时 : '',
      源格式: o.source_format || '',
      转码: !!o.converted,
      空白: !!o.blank,
      帧: Number(o.chosen_frame || 0),
      帧数: Number(o.frames || 1),
      拼图: !!o.storyboard,
      拼图帧: Array.isArray(o.storyboard_frames) ? o.storyboard_frames : [],
      说明: o.reason || '',
    }
  } catch (error) {
    // 助手用退出码 1 表示「这张图解不开」，stdout 里仍是完整 JSON；
    // 只有连 JSON 都没拿到，才算预处理环境本身失败（可回退原图）。
    const 原 = String((error && (error.stdout || error.message)) || '').trim()
    const 行 = 原.split(/\r?\n/).filter(Boolean).pop() || ''
    try {
      const o = JSON.parse(行)
      if (o && o.reason) {
        try { rmSync(临时, { recursive: true, force: true }) } catch (e) {}
        return { ok: false, reason: String(o.reason) }
      }
    } catch (e) {}
    try { rmSync(临时, { recursive: true, force: true }) } catch (e) {}
    return { ok: false, reason: `图片预处理失败：${原.slice(0, 140)}` }
  }
}

// 以前把「纯白/透明」也当成正常描述缓存下来，文件本身没变就一直错下去。
// 命中这类旧缓存时重算一次（新预处理会选可见帧 / 铺底 / 换缩略图档）。
const 缓存可疑 = (条目) => Boolean(
  条目 && typeof 条目.空白 === 'undefined'
  && /(纯白|全白|空白图|空无一物|加载失败|无可见内容|无法判断|没看清|透明图)/.test(
    String(条目.描述 || ''),
  ),
)

/**
 * 按「普通图片/截图」与「表情包/GIF」拆分看图提示词：
 * - 截图/照片优先原样抄录可见文字（上限 160 字），禁止脑补未出现的字；
 * - 表情包/GIF 优先抄清画面配文或前后字幕反转，再用一句客观说明动作表情（上限 100 字）。
 */
export function buildVisionPrompt({ 类型 = '图片', 拼图 = false, 拼图格数 = 0, 空白 = false } = {}) {
  const 类型文 = String(类型 || '')
  // B 站内置看片：网格图与局部放大图各有专用视觉提示，不套用普通图片/表情包的字数截断。
  if (类型文 === 'bili_grid') {
    return '这是 B 站视频的 3×3 关键帧网格图：九格按从左到右、从上到下的顺序排列，每格左上角标有 MM:SS 时间戳。请严格按时间顺序逐段客观描述画面主体、动作转折、场景变化，并原样抄出画面中清晰可见的字幕/大字/梗图配文；看不清就直说看不清，严禁编造未出现的文字或人物身份，不要寒暄、不要提文件名或工具、不要输出图类标签；不要套用普通图片的字数限制，尽量详尽完整，每一格都要写到。'
  }
  if (类型文 === 'bili_zoom') {
    return '这是 B 站视频指定时间窗内抽出的高清单帧放大图。请优先原样抄清画面中的全部小字、UI、图表、注释（看不清就注明看不清，严禁脑补未出现的文字），再用 1~2 句客观中文描述画面细节；不要寒暄、不要提文件名或工具、不要输出图类标签；不要套用普通图片的字数限制。'
  }
  const 是表情 = 类型文.includes('表情')
  const 是文档 = /文档|PDF/i.test(类型文)
  const 格 = 拼图 ? (Number(拼图格数) > 0 ? Math.floor(Number(拼图格数)) : 6) : 0
  const 基础 = 是表情
    ? '这是微信聊天里对方发来的表情包。如有画面配文或字幕请先原样抄出，再用1句客观中文说明人物动作与表情；不要寒暄、不要硬编泛泛的“常用于某某场景”解说、不要提文件名或工具，不超过100字。'
    : (是文档
      ? '这是微信聊天里对方发来的文档/PDF扫描页图片。请按页面或左上角页码（P1/P2…）顺序，清晰提取并概括文档标题、核心正文、关键条款/数据或表格要点（关键原句、数字、日期请尽量原样抄录；看不清就直说看不清，严禁脑补未出现的文字；不要寒暄或提文件名/工具），不超过500字。'
      : '这是微信聊天里对方发来的图片。先在开头用方括号标出最贴切的一类（只能选一个：[图类:梗图] / [图类:截图] / [图类:照片] / [图类:插画] / [图类:其他]；其中带吐槽配字、熊猫头、二次元反应图、搞笑表情配图归为[图类:梗图]，软件/网页/聊天/游戏界面归为[图类:截图]，实拍人物/风景/物品归为[图类:照片]，无配字美图/壁纸/二创画作归为[图类:插画]），紧接着先原样抄录图里关键可见文字（如有），再用1~2句客观中文说清画面主体与重点；看不清就直说看不清，严禁脑补未出现的文字或人物身份，不要寒暄、不要提文件名或工具，不超过160字。')
  const 拼图注 = 拼图
    ? `（注意：这是一张动图按时间顺序从左到右、从上到下拼成的${格}格关键帧，左上角数字是时序；请综合前后动作变化或文字反转概括这个动图，不要描述成多格拼图/四宫格。）`
    : ''
  const 空白注 = 空白
    ? '（注意：这张图解码后仍是纯白/全透明，不要编造画面内容，直接说明是白图/透明图。）'
    : ''
  return 基础 + 拼图注 + 空白注
}

/** 同批多张普通图片合并为一次视觉请求时的提示词：要求按「第N张：…；第N+1张：…」逐张输出。 */
const 多图批识提示 = (张数) => {
  const n = Math.max(1, Math.floor(Number(张数) || 0))
  const 示例 = Array.from({ length: n }, (_, i) => `第${i + 1}张：[图类:...] ...`).join('；')
  return `这次同一条消息里一共有 ${n} 张图片，按顺序编号为第1张到第${n}张（图片顺序与编号一一对应）。请对这些图片逐张独立识别，不要把不同图片的内容混在一起。必须严格按下面这样的单行格式输出，张与张之间用全角分号「；」分隔，恰好 ${n} 项：${示例}。每项都以「第N张：」开头并带对应的图类标签，只输出这 ${n} 项，不要额外解释。每张的具体要求同下：${buildVisionPrompt({ 类型: '图片' })}`
}

const 清理临时目录 = (dir) => {
  if (!dir) return
  try { rmSync(dir, { recursive: true, force: true }) } catch (error) {}
  try {
    const parent = dirname(dir)
    if (basename(parent).startsWith('dsh-vision-batch-') && existsSync(parent)) {
      rmdirSync(parent)
    }
  } catch (error) {}
}

const 清理预备临时 = (预备) => {
  if (!Array.isArray(预备)) return
  for (const 项 of 预备) {
    if (项 && 项.临时) 清理临时目录(项.临时)
  }
}

const 批项转准备结果 = (o, src, subDir) => {
  if (!o || !o.ok) {
    清理临时目录(subDir)
    return { ok: false, reason: String((o && o.reason) || '图片预处理失败') }
  }
  const 要清理 = o.path !== src
  if (!要清理) 清理临时目录(subDir)
  return {
    ok: true,
    path: o.path,
    mime: o.mime || 'image/jpeg',
    临时: 要清理 ? subDir : '',
    源格式: o.source_format || '',
    转码: !!o.converted,
    空白: !!o.blank,
    帧: Number(o.chosen_frame || 0),
    帧数: Number(o.frames || 1),
    拼图: !!o.storyboard,
    拼图帧: Array.isArray(o.storyboard_frames) ? o.storyboard_frames : [],
    说明: o.reason || '',
  }
}

/** 单进程批量预处理（--prep-batch），失败返回 null 由调用方回退单张。 */
async function 跑批量预处理(paths, knownBlank们 = []) {
  const py = 找Python()
  if (!py || !existsSync(预处理脚本)) return null
  const 根 = mkdtempSync(join(tmpdir(), 'dsh-vision-batch-'))
  const 清单文件 = join(根, 'paths.json')
  let 已交付 = false
  try {
    writeFileSync(清单文件, JSON.stringify(paths), 'utf8')
    let 原始 = ''
    try {
      const { stdout } = await execFileAsync(
        py,
        [预处理脚本, '--prep-batch', 清单文件, '--out-dir', 根],
        {
          encoding: 'utf8',
          timeout: Math.min(180000, Math.max(30000, paths.length * 30000)),
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
        },
      )
      原始 = stdout
    } catch (error) {
      原始 = (error && (error.stdout || error.message)) || ''
    }
    const 行 = String(原始 || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
    let 数组 = null
    try {
      const o = JSON.parse(行)
      if (Array.isArray(o)) 数组 = o
    } catch (error) {}
    try { rmSync(清单文件, { force: true }) } catch (error) {}
    if (!数组 || 数组.length !== paths.length) {
      try { rmSync(根, { recursive: true, force: true }) } catch (error) {}
      return null
    }
    const 结果 = 数组.map((o, idx) => ({
      o,
      subDir: join(根, `img_${idx}`),
      src: paths[idx],
      knownBlank: knownBlank们[idx],
    }))
    已交付 = true
    return 结果
  } catch (error) {
    try { rmSync(根, { recursive: true, force: true }) } catch (e) {}
    return null
  } finally {
    if (!已交付) {
      try { rmSync(清单文件, { force: true }) } catch (e) {}
    }
  }
}

/**
 * 批量准备多张图片：先对 knownBlank === false 的图走纯 Node JPEG 快路径；
 * 剩余 ≥2 张时单进程调用 --prep-batch，失败则安全回退逐张 准备图片。
 */
async function 批量准备图片(条目们) {
  const 清单 = Array.isArray(条目们) ? 条目们 : []
  const 结果 = new Array(清单.length).fill(null)
  const 待处理 = []
  for (let i = 0; i < 清单.length; i += 1) {
    const item = 清单[i] || {}
    const p = String(item.path == null ? '' : item.path).trim()
    if (!p || !existsSync(p)) {
      结果[i] = { ok: false, reason: '图片文件不在了' }
      continue
    }
    if (item.knownBlank === false) {
      const 快 = 尝试图片快路径(p)
      if (快) {
        结果[i] = 快
        continue
      }
    }
    待处理.push({ index: i, path: p, knownBlank: item.knownBlank })
  }
  if (!待处理.length) return 结果
  if (待处理.length >= 2) {
    const 批结果 = await 跑批量预处理(
      待处理.map((x) => x.path),
      待处理.map((x) => x.knownBlank),
    )
    if (批结果) {
      for (let k = 0; k < 待处理.length; k += 1) {
        const 项 = 批结果[k]
        结果[待处理[k].index] = 批项转准备结果(项.o, 项.src, 项.subDir)
      }
      return 结果
    }
  }
  for (const item of 待处理) {
    结果[item.index] = await 准备图片(item.path, { knownBlank: item.knownBlank })
  }
  return 结果
}

const BILI缓存场景们 = new Set(['bili_grid', 'bili_zoom'])

const 判缓存场景 = (类型) => {
  const 类型文 = String(类型 || '')
  // B 站网格图 / 局部放大图各自独立场景：既不读写普通图片缓存，也不互相串用。
  if (BILI缓存场景们.has(类型文)) return 类型文
  return /表情/.test(类型文)
    ? 'sticker'
    : (/文档|PDF/i.test(类型文) ? 'doc' : 'image')
}

const 场景兼容条目 = (条目, 场景) => {
  if (!条目 || typeof 条目 !== 'object') return false
  const 旧场景 = String(条目.场景 || '')
  // bili 场景必须精确匹配；旧的无场景条目只属于普通图片/文档/表情包，绝不串给 bili。
  if (BILI缓存场景们.has(场景)) return 旧场景 === 场景
  if (场景 === 'image') return 旧场景 === 'image' && Boolean(条目.图类)
  return !旧场景 || 旧场景 === 场景
}

const 缓存条目可用 = (条目) => Boolean(
  条目 && typeof 条目 === 'object'
  && 条目.描述
  && Number(条目.版本 || 1) >= 缓存版本
  && !缓存可疑(条目),
)

const 组装缓存详情 = (旧, 场景, 描述, 来自图缓存 = false) => {
  const 旧场景 = 来自图缓存 ? 场景 : (String(旧.场景 || '') || 场景)
  return {
    描述,
    缓存: true,
    复用单飞: false,
    源格式: 旧.格式 || '',
    转码: !!旧.转码,
    空白: !!旧.空白,
    帧: Number(旧.帧 || 0),
    拼图: !!旧.拼图,
    拼图帧: Array.isArray(旧.拼图帧) ? 旧.拼图帧 : [],
    引擎: String(旧.引擎 || ''),
    场景: 旧场景,
    图类: 来自图缓存 ? '' : String(旧.图类 || ''),
    说明: '本地缓存',
  }
}

/** 查内存缓存（含 sticker 单向复用 image 缓存，返回前剥掉 [图类:...]）。 */
const 查缓存详情 = (哈希, 场景) => {
  const 缓存 = 读缓存()
  const 复合键 = `${哈希}|${场景}`
  let 旧 = 缓存[复合键] || null
  if (!场景兼容条目(旧, 场景)) {
    const 旧键条目 = 缓存[哈希] || null
    旧 = 场景兼容条目(旧键条目, 场景) ? 旧键条目 : null
  }
  if (缓存条目可用(旧)) {
    return 组装缓存详情(旧, 场景, String(旧.描述))
  }
  if (场景 === 'sticker') {
    const 图条目 = 缓存[`${哈希}|image`] || null
    if (
      图条目 && typeof 图条目 === 'object'
      && 缓存条目可用(图条目)
      && (!图条目.场景 || String(图条目.场景) === 'image')
    ) {
      const 描述 = parseVisionImageCategory(String(图条目.描述)).cleanDesc
      return 组装缓存详情(图条目, 'sticker', 描述, true)
    }
  }
  return null
}

/** 预处理前轻量预判是否已有可用缓存，避免缓存命中还去冷启 Python。 */
const 已有可用缓存 = (路径, 类型) => {
  try {
    const p = String(路径 == null ? '' : 路径).trim()
    if (!p || !existsSync(p)) return false
    const st = statSync(p)
    if (!st.size || st.size > 单图上限) return false
    const buf = readFileSync(p)
    if (!buf.length || buf.length > 单图上限) return false
    const 哈希 = createHash('sha256').update(buf).digest('hex')
    return Boolean(查缓存详情(哈希, 判缓存场景(类型)))
  } catch (error) {
    return false
  }
}

/**
 * 看一张图，返回描述 + 预处理元数据。
 * 同一张图（按原始文件内容哈希）只花一次钱，之后走本地缓存。
 */
export async function 看图详情(路径, 类型, 配置, 选项 = {}) {
  const 开始Ms = Date.now()
  const p = String(路径 == null ? '' : 路径).trim()
  if (!p || !existsSync(p)) throw new Error('图片文件不在了')
  const st = statSync(p)
  if (!st.size) throw new Error('图片是空的')
  if (st.size > 单图上限) throw new Error('图片太大（>20MB）')
  const buf = readFileSync(p)
  if (!buf.length) throw new Error('图片是空的')
  if (buf.length > 单图上限) throw new Error('图片太大（>20MB）')

  const 哈希 = createHash('sha256').update(buf).digest('hex')
  const 场景 = 判缓存场景(类型)
  const 复合键 = `${哈希}|${场景}`
  const 选项对象 = 选项 && typeof 选项 === 'object' ? 选项 : {}
  const 日志器 = 选项对象.logger || null
  const traceId = String(选项对象.traceId || '').trim()
  const 记 = (level, msg, meta = {}) => 视觉记日志(日志器, level, msg, { traceId, ...meta })
  const 预备结果 = 选项对象.prepResult || null
  const customPrompt = String(选项对象.customPrompt || '').trim()
  const bypassCache = Boolean(选项对象.bypassCache || customPrompt)
  const 缓存命中 = bypassCache ? null : 查缓存详情(哈希, 场景)
  if (缓存命中) {
    if (预备结果 && 预备结果.临时) {
      清理临时目录(预备结果.临时)
    }
    记('debug', '看图命中本地缓存', {
      event: 'vision.infer',
      costMs: Math.max(0, Date.now() - 开始Ms),
      fields: {
        traceId,
        engine: 缓存命中.引擎 || '',
        fallbackFrom: '',
        cacheHit: true,
        singleFlight: false,
        prepMs: 0,
        inferMs: 0,
        costMs: Math.max(0, Date.now() - 开始Ms),
        srcFmt: 缓存命中.源格式 || '',
        blank: Boolean(缓存命中.空白),
        storyboard: Boolean(缓存命中.拼图),
      },
    })
    return 缓存命中
  }

  // 单飞键按文件 SHA256|场景区分；仅允许 sticker 复用进行中的 image 任务（返回前剥标签），
  // image 场景严禁复用 sticker 缓存或进行中任务，避免结果串用。
  const 单飞键 = `${哈希}|${场景}`
  let 已有任务 = bypassCache ? null : 在看任务.get(单飞键)
  let 复用自图任务 = false
  if (!bypassCache && !已有任务 && 场景 === 'sticker') {
    const 图任务 = 在看任务.get(`${哈希}|image`)
    if (图任务) {
      已有任务 = 图任务
      复用自图任务 = true
    }
  }
  if (已有任务) {
    if (预备结果 && 预备结果.临时) {
      清理临时目录(预备结果.临时)
    }
    const 复用完 = await 已有任务
    const 单飞耗时 = Math.max(0, Date.now() - 开始Ms)
    记('debug', '看图复用进行中的单飞任务', {
      event: 'vision.infer',
      costMs: 单飞耗时,
      fields: {
        traceId,
        engine: (复用完 && 复用完.引擎) || '',
        fallbackFrom: '',
        cacheHit: false,
        singleFlight: true,
        prepMs: 0,
        inferMs: 单飞耗时,
        costMs: 单飞耗时,
        srcFmt: (复用完 && 复用完.源格式) || '',
        blank: Boolean(复用完 && 复用完.空白),
        storyboard: Boolean(复用完 && 复用完.拼图),
      },
    })
    const 复用 = 复用完
    if (复用自图任务) {
      return {
        ...复用,
        描述: parseVisionImageCategory(复用 && 复用.描述).cleanDesc,
        场景: 'sticker',
        图类: '',
        复用单飞: true,
      }
    }
    return { ...复用, 复用单飞: true }
  }

  const 任务 = (async () => {
    const 准备开始Ms = Date.now()
    let 准备
    if (预备结果) {
      准备 = 预备结果
    } else {
      try {
        准备 = await 准备图片(p, { knownBlank: 选项对象.knownBlank })
      } catch (err) {
        准备 = { ok: false, reason: `图片预处理失败：${String((err && err.message) || err)}` }
      }
    }
    const 准备Ms = Math.max(0, Date.now() - 准备开始Ms)
    if (!准备.ok) {
      // 只有「预处理环境本身不可用」才回退原图；文件损坏/格式解不开必须明确报错，
      // 不能把坏 JPEG 头直传接口，最后只得到一条含糊的 400。
      const 可回退 = /找不到本机图片预处理解释器|图片预处理失败：/.test(String(准备.reason || ''))
      if (!可回退) {
        const 错 = new Error(`图片无法解码：${准备.reason || '格式不受支持'}`)
        记('error', `看图失败：${错.message}`, {
          event: 'vision.infer',
          costMs: Math.max(0, Date.now() - 开始Ms),
          error: 错,
          fields: { traceId, prepMs: 准备Ms, inferMs: 0, err: 掐短(错.message, 140) },
        })
        throw 错
      }
      const 原mime = 检测图片类型(buf)
      if (!原mime || 原mime === 'application/octet-stream') {
        const 错 = new Error(`不是能认的图片格式（${准备.reason || '文件头无法识别'}）`)
        记('error', `看图失败：${错.message}`, {
          event: 'vision.infer',
          costMs: Math.max(0, Date.now() - 开始Ms),
          error: 错,
          fields: { traceId, prepMs: 准备Ms, inferMs: 0, err: 掐短(错.message, 140) },
        })
        throw 错
      }
      // 预处理解释器/转码偶发失败时，至少把原生 JPEG/PNG/GIF/WebP 直传，别整张丢掉。
      准备 = {
        ok: true, path: p, mime: 原mime, 临时: '', 源格式: '', 转码: false,
        空白: false, 帧: 0, 说明: `预处理失败，回退原图：${准备.reason || ''}`,
      }
    }

    try {
      const 推理开始Ms = Date.now()
      const 图buf = 准备.path === p ? buf : readFileSync(准备.path)
      if (!图buf.length) throw new Error('图片转码后是空的')
      const mime = 准备.mime || 检测图片类型(图buf) || 'image/jpeg'
      const 拼图格数 = 准备.拼图
        ? (Array.isArray(准备.拼图帧) && 准备.拼图帧.length ? 准备.拼图帧.length : 6)
        : 0
      let 提示 = ''
      if (customPrompt) {
        const 拼图注 = 准备.拼图
          ? `（注意：这是一张动图按时间顺序从左到右、从上到下拼成的${拼图格数}格关键帧，左上角数字是时序；请综合前后动作变化或文字反转概括这个动图，不要描述成多格拼图/四宫格。）`
          : ''
        提示 = customPrompt + 拼图注
      } else {
        提示 = buildVisionPrompt({
          类型: 类型 || '图片',
          拼图: !!准备.拼图,
          拼图格数,
          空白: !!准备.空白,
        })
      }
      // skipAgy:true 是硬约束（B 站内置看片零 AGY 消耗）：即使配置允许且传了 agyVision 也绝不调用。
      const 跳反重力 = 选项对象.skipAgy === true
      const 走反重力 = !跳反重力 && (!配置 || 配置.反重力看图 !== false) && 选项 && typeof 选项.agyVision === 'function'
      const 走宿主 = (!配置 || 配置.视觉走宿主账号 !== false) && 选项 && typeof 选项.hostVision === 'function'

      let 描述 = ''
      let 引擎 = ''
      let 主错 = null
      let agy错误原因 = ''
      if (走反重力) {
        try {
          const rAgy = await 选项.agyVision({
            dataBuf: 图buf,
            mime,
            fileName: basename(准备.path || p) || 'wechat-image.jpg',
            prompt: 提示,
            traceId,
          })
          if (rAgy && rAgy.ok && rAgy.描述) {
            描述 = String(rAgy.描述).trim()
            引擎 = 'agy'
          } else if (rAgy && rAgy.说 && !rAgy.skipped) {
            主错 = new Error(rAgy.说)
            agy错误原因 = String(rAgy.说)
          }
        } catch (error) {
          主错 = error
          agy错误原因 = String((error && error.message) || error)
        }
      }
      if (!描述 && 走宿主) {
        try {
          // 调用方可选传 timeoutMs / maxTokens（如 B 站看片长报告）；不传则保持宿主默认，旧调用零变化。
          const 宿主超时Ms = Number(选项对象.timeoutMs)
          const 宿主最大token = Number(选项对象.maxTokens)
          const r = await 选项.hostVision({
            dataBuf: 图buf,
            mime,
            fileName: basename(准备.path || p) || 'wechat-image.jpg',
            prompt: 提示,
            traceId,
            logger: 日志器,
            scene: 'vision',
            ...(Number.isFinite(宿主超时Ms) && 宿主超时Ms > 0 ? { timeoutMs: 宿主超时Ms } : {}),
            ...(Number.isFinite(宿主最大token) && 宿主最大token > 0 ? { maxTokens: Math.floor(宿主最大token) } : {}),
          })
          if (r && r.ok && r.描述) {
            描述 = String(r.描述).trim()
            引擎 = 'host'
            if (agy错误原因) {
              记('warn', `反重力看图失败，已回落宿主通道：${掐短(agy错误原因, 120)}`, {
                event: 'vision.infer',
                costMs: Math.max(0, Date.now() - 开始Ms),
                fields: {
                  traceId,
                  engine: 'host',
                  fallbackFrom: 'agy',
                  cacheHit: false,
                  singleFlight: false,
                  prepMs: 准备Ms,
                  inferMs: Math.max(0, Date.now() - 推理开始Ms),
                  costMs: Math.max(0, Date.now() - 开始Ms),
                  srcFmt: 准备.源格式 || '',
                  blank: !!准备.空白,
                  storyboard: !!准备.拼图,
                  err: 掐短(agy错误原因, 140),
                },
              })
            }
          } else if (r && r.说) {
            主错 = new Error(r.说)
          }
        } catch (error) {
          主错 = error
        }
      }
      if (!描述) {
        const 错 = new Error(主错
          ? String(主错.message || 主错)
          : (跳反重力
              ? '未检测到可用的宿主看图通道（已跳过反重力通道；请确认 DSH 宿主视觉账号可用）'
              : '未检测到可用的看图通道（请确认反重力 agy 或 DSH 登录账号可用）'))
        记('error', `看图全部通道失败：${掐短(错.message, 120)}`, {
          event: 'vision.infer',
          costMs: Math.max(0, Date.now() - 开始Ms),
          error: 错,
          fields: {
            traceId,
            engine: '',
            fallbackFrom: agy错误原因 ? 'agy' : '',
            cacheHit: false,
            singleFlight: false,
            prepMs: 准备Ms,
            inferMs: Math.max(0, Date.now() - 推理开始Ms),
            costMs: Math.max(0, Date.now() - 开始Ms),
            srcFmt: 准备.源格式 || '',
            blank: !!准备.空白,
            storyboard: !!准备.拼图,
            err: 掐短(错.message, 140),
          },
        })
        throw 错
      }
      const 推理Ms = Math.max(0, Date.now() - 推理开始Ms)
      const 总耗时Ms = Math.max(0, Date.now() - 开始Ms)
      记('info', `看图完成（${引擎}）`, {
        event: 'vision.infer',
        costMs: 总耗时Ms,
        fields: {
          traceId,
          engine: 引擎,
          fallbackFrom: 引擎 === 'host' && agy错误原因 ? 'agy' : '',
          cacheHit: false,
          singleFlight: false,
          prepMs: 准备Ms,
          inferMs: 推理Ms,
          costMs: 总耗时Ms,
          srcFmt: 准备.源格式 || '',
          blank: !!准备.空白,
          storyboard: !!准备.拼图,
        },
      })

      const 详情 = {
        描述,
        缓存: false,
        复用单飞: false,
        源格式: 准备.源格式 || '',
        转码: !!准备.转码,
        空白: !!准备.空白,
        帧: Number(准备.帧 || 0),
        拼图: !!准备.拼图,
        拼图帧: Array.isArray(准备.拼图帧) ? 准备.拼图帧 : [],
        引擎,
        场景,
        图类: 场景 === 'image' ? parseVisionImageCategory(描述).category : '',
        说明: 准备.说明 || '',
      }
      // 写回前重读一次最新缓存再合并，防止多路并发看图互相覆盖丢条目。
      if (!bypassCache) {
        const 最新缓存 = 读缓存()
        最新缓存[复合键] = {
          版本: 缓存版本,
          描述, 时间: Date.now(), 类型: 类型 || '图片',
          场景, 图类: 详情.图类,
          格式: 详情.源格式, 转码: 详情.转码, 空白: 详情.空白, 帧: 详情.帧,
          拼图: 详情.拼图, 拼图帧: 详情.拼图帧, 引擎: 详情.引擎,
        }
        写缓存(最新缓存, 配置 && 配置.看图缓存上限)
      }
      return 详情
    } finally {
      if (准备.临时) {
        清理临时目录(准备.临时)
      }
    }
  })()

  if (!bypassCache) 在看任务.set(单飞键, 任务)
  try {
    return await 任务
  } finally {
    if (!bypassCache && 在看任务.get(单飞键) === 任务) 在看任务.delete(单飞键)
  }
}

/** 兼容旧调用：只返回一句描述。 */
export async function 看图(路径, 类型, 配置, 选项 = {}) {
  return (await 看图详情(路径, 类型, 配置, 选项)).描述
}

async function 并发映射(清单, 并发数, fn) {
  const 结果 = new Array(清单.length)
  if (!清单.length) return 结果
  let 游标 = 0
  const 路数 = Math.max(1, Math.min(并发数, 清单.length))
  const workers = Array.from({ length: 路数 }, async () => {
    while (游标 < 清单.length) {
      const i = 游标++
      结果[i] = await fn(清单[i], i)
    }
  })
  await Promise.all(workers)
  return 结果
}

/**
 * 后台预热看图：入批落盘时提前看图并写入本地缓存，等攒批结束时直接毫秒级命中。
 * 已有缓存或已在看（单飞）的图自动零开销复用；失败静默忽略，绝不阻塞主流程。
 */
export async function 预热图片们(路径们, 类型, 配置, 记账, 选项 = {}) {
  const 开始Ms = Date.now()
  const 选项对象 = 选项 && typeof 选项 === 'object' ? 选项 : {}
  const 日志器 = 选项对象.logger || null
  const traceId = String(选项对象.traceId || '').trim()
  const 记 = (level, msg, meta = {}) => 视觉记日志(日志器, level, msg, { traceId, ...meta })
  if (配置 && 配置.看图 === false) return { total: 0, warmed: 0, cached: 0, failed: 0 }
  const 最大张数 = Math.max(1, Math.min(6, Math.floor(Number(选项 && 选项.maxCount) || 3)))
  const 并发数 = Math.max(1, Math.min(4, Math.floor(Number(选项 && 选项.concurrency) || 2)))
  const 类型_for_kind = (wxKind) => {
    if (wxKind === 'sticker') return '表情包'
    if (wxKind === 'doc_page') return '文档扫描页'
    return '图片'
  }
  const 清单 = []
  const 已见 = new Set()
  for (const raw of (Array.isArray(路径们) ? 路径们 : [])) {
    let p = ''
    let 项类型 = String(类型 || '图片')
    let 项空白 = undefined
    if (raw && typeof raw === 'object') {
      p = String(raw.path == null ? '' : raw.path).trim()
      if (raw.wxKind) 项类型 = 类型_for_kind(String(raw.wxKind))
      项空白 = raw.blank
    } else {
      p = String(raw == null ? '' : raw).trim()
    }
    if (!p || 已见.has(p)) continue
    已见.add(p)
    清单.push({ path: p, 类型: 项类型, blank: 项空白 })
    if (清单.length >= 最大张数) break
  }
  if (!清单.length) return { total: 0, warmed: 0, cached: 0, failed: 0 }
  const 待准备 = []
  const 预备 = new Array(清单.length).fill(null)
  try {
  for (let i = 0; i < 清单.length; i += 1) {
    const item = 清单[i]
    if (已有可用缓存(item.path, item.类型)) continue
    const knownBlank = item.blank === false ? false : undefined
    if (knownBlank === false) {
      const 快 = 尝试图片快路径(item.path)
      if (快) {
        预备[i] = 快
        continue
      }
    }
    待准备.push({
      index: i,
      path: item.path,
      knownBlank,
    })
  }
  if (待准备.length >= 2) {
    const 准备结果们 = await 批量准备图片(待准备.map((x) => ({ path: x.path, knownBlank: x.knownBlank })))
    for (let k = 0; k < 待准备.length; k += 1) 预备[待准备[k].index] = 准备结果们[k]
  }
  let warmed = 0
  let cached = 0
  let failed = 0
  let 首错 = ''
  await 并发映射(清单, 并发数, async (item, idx) => {
    try {
      const d = await 看图详情(item.path, item.类型, 配置, {
        ...(选项 || {}),
        knownBlank: item.blank === false ? false : (选项 && 选项.knownBlank),
        prepResult: 预备[idx] || (选项 && 选项.prepResult),
      })
      if (d && d.描述) {
        if (d.缓存 || d.复用单飞) cached += 1
        else warmed += 1
      }
    } catch (error) {
      failed += 1
      if (!首错) 首错 = String((error && error.message) || error)
    }
  })
  const costMs = Math.max(0, Date.now() - 开始Ms)
  if (failed > 0) {
    if (日志器) {
      记('warn', `预热看图有 ${failed} 张失败：${掐短(首错, 120)}`, {
        event: 'vision.prewarm',
        costMs,
        fields: { traceId, total: 清单.length, warmed, cached, failed, costMs, sampleErr: 掐短(首错, 140) },
      })
    } else if (typeof 记账 === 'function') {
      try { 记账(`⚠ [预热看图] 有 ${failed} 张失败：${掐短(首错, 120)}`) } catch (e) {}
    }
  } else if (日志器) {
    记('debug', `预热看图完成（新看 ${warmed} 张 / 缓存 ${cached} 张）`, {
      event: 'vision.prewarm',
      costMs,
      fields: { traceId, total: 清单.length, warmed, cached, failed, costMs, sampleErr: '' },
    })
  } else if (warmed > 0) {
    try {
      if (typeof 记账 === 'function') {
        const 类型汇总 = [...new Set(清单.map((x) => x.类型))].join('/')
        记账(`[预热看图] 完成（${类型汇总 || 类型 || '图片'}，新看 ${warmed} 张${cached ? ` / 已缓存 ${cached} 张` : ''}）`)
      }
    } catch (e) {}
  }
  return { total: 清单.length, warmed, cached, failed }
  } finally {
    清理预备临时(预备)
  }
}

/**
 * 按逐图 wxKind 分别看图，返回逐图结果数组（严格保序，最多 3 张，默认 2 路并发）：
 * [{ path, wxKind, ok, desc, category, blank, storyboard, engine }]
 * 普通图片的 desc 已剥离 `[图类:...]` 内部标签，category 用于宿主静态梗图升格判定。
 * 走宿主视觉时同批多张未缓存普通图片会合并为一次请求；贴纸/单图仍逐图，
 * 批识失败会回退逐图并分别写单图 SHA256 缓存。
 */
export async function 描述图片明细们(items, 配置, 记账, 选项 = {}) {
  const 开始Ms = Date.now()
  const 选项对象 = 选项 && typeof 选项 === 'object' ? 选项 : {}
  const 日志器 = 选项对象.logger || null
  const traceId = String(选项对象.traceId || '').trim()
  const 记 = (level, msg, meta = {}) => 视觉记日志(日志器, level, msg, { traceId, ...meta })
  const 最大张数 = Math.max(1, Math.min(6, Math.floor(Number(选项 && 选项.maxCount) || 3)))
  const 并发数 = Math.max(1, Math.min(4, Math.floor(Number(选项 && 选项.concurrency) || 2)))
  const 是Bili类型 = (t) => t === 'bili_grid' || t === 'bili_zoom'
  const 选项类型 = String(选项对象.类型 || '').trim()
  const 清单 = (Array.isArray(items) ? items : [])
    .filter((x) => x && typeof x === 'object')
    .map((x) => {
      const 原kind = String(x.wxKind || '').trim()
      const 项类型 = String(x.类型 || '').trim()
      // 兼容 items[].wxKind 或 item.类型 为 bili_grid / bili_zoom；其余保持旧 wxKind 语义。
      const wxKind = 是Bili类型(原kind)
        ? 原kind
        : (是Bili类型(项类型) ? 项类型 : (原kind || 'image'))
      return {
        ...x,
        path: String(x.path == null ? '' : x.path).trim(),
        wxKind,
      }
    })
    .filter((x) => x.path)
    .slice(0, 最大张数)
  if (!清单.length) return []
  const 类型_for_kind = (wxKind) => {
    if (是Bili类型(wxKind)) return wxKind
    if (wxKind === 'sticker') return '表情包'
    if (wxKind === 'doc_page') return '文档扫描页'
    return '图片'
  }
  // 选项级 类型 覆盖（bili_grid / bili_zoom 等）；未传时保持按 wxKind 映射的旧行为。
  const 有效类型 = (item) => (选项类型 || 类型_for_kind(item.wxKind))
  // B 站场景 / skipAgy 必须逐张走 看图详情，绝不合并批识（否则会套普通图片提示与 image 缓存）；
  // 预处理也不走多图批量（避免为逐张视觉再建临时批次目录），逐张 准备图片。
  const 跳反重力 = 选项对象.skipAgy === true
  const 禁批 = 跳反重力 || 是Bili类型(选项类型) || 清单.some((x) => 是Bili类型(有效类型(x)))
  const 待准备 = []
  const 预备 = new Array(清单.length).fill(null)
  const 已缓存 = new Array(清单.length).fill(false)
  try {
  for (let i = 0; i < 清单.length; i += 1) {
    const item = 清单[i]
    const 类型 = 有效类型(item)
    if (已有可用缓存(item.path, 类型)) {
      已缓存[i] = true
      continue
    }
    const knownBlank = item.blank === false ? false : undefined
    if (knownBlank === false) {
      const 快 = 尝试图片快路径(item.path)
      if (快) {
        预备[i] = 快
        continue
      }
    }
    待准备.push({
      index: i,
      path: item.path,
      knownBlank,
    })
  }
  if (待准备.length >= 2 && !禁批) {
    const 准备结果们 = await 批量准备图片(待准备.map((x) => ({ path: x.path, knownBlank: x.knownBlank })))
    for (let k = 0; k < 待准备.length; k += 1) 预备[待准备[k].index] = 准备结果们[k]
  }

  // OPT-2-03：同批 2 张及以上未命中缓存的普通图片，在走宿主视觉时合并成一次多图请求；
  // 贴纸/文档/单图/缓存命中混排仍走原逐图路径，批识失败则安全回退逐图并分别写单图缓存。
  const 走反重力 = !跳反重力 && (!配置 || 配置.反重力看图 !== false) && typeof 选项对象.agyVision === 'function'
  const 走宿主 = (!配置 || 配置.视觉走宿主账号 !== false) && typeof 选项对象.hostVision === 'function'
  const 可批识 = 走宿主 && !走反重力 && !禁批 && !选项对象.bypassCache && !String(选项对象.customPrompt || '').trim()
  const 批下标 = []
  const 批缓存 = new Map()
  if (可批识) {
    const 已选哈希 = new Set()
    for (let i = 0; i < 清单.length; i += 1) {
      if (已缓存[i] || 有效类型(清单[i]) !== '图片') continue
      const 准备 = 预备[i]
      if (!(准备 && 准备.ok)) continue
      try {
        const item = 清单[i]
        const st = statSync(item.path)
        if (!st.size || st.size > 单图上限) continue
        const 原buf = readFileSync(item.path)
        if (!原buf.length || 原buf.length > 单图上限) continue
        const 哈希 = createHash('sha256').update(原buf).digest('hex')
        const 单飞键 = `${哈希}|image`
        if (在看任务.has(单飞键) || 已选哈希.has(哈希)) continue
        已选哈希.add(哈希)
        批下标.push(i)
        批缓存.set(i, { 哈希, 原buf })
      } catch {
        continue
      }
    }
  }
  const 批详情 = new Array(清单.length).fill(null)
  if (批下标.length >= 2) {
    let 批项 = []
    const 批单飞们 = []
    const 批单飞ByHash = new Map()
    try {
      for (const idx of 批下标) {
        const item = 清单[idx]
        const 准备 = 预备[idx]
        const 缓存项 = 批缓存.get(idx)
        if (!(准备 && 准备.ok) || !缓存项) throw new Error('批识准备数据缺失')
        const 原buf = 缓存项.原buf
        const 图buf = 准备.path === item.path ? 原buf : readFileSync(准备.path)
        if (!图buf.length) throw new Error('图片转码后是空的')
        批项.push({
          idx,
          item,
          准备,
          哈希: 缓存项.哈希,
          buf: 图buf,
          mime: 准备.mime || 检测图片类型(图buf) || 'image/jpeg',
          fileName: basename(准备.path || item.path) || 'wechat-image.jpg',
        })
      }
      // 批识期间为每张图注册共享子 Promise，让后台预热 / 并发单飞直接复用本次批请求结果。
      for (const x of 批项) {
        const 单飞键 = `${x.哈希}|image`
        let 放行 = null
        let 拒绝 = null
        const 子任务 = new Promise((resolveSub, rejectSub) => {
          放行 = resolveSub
          拒绝 = rejectSub
        })
        // 防止无外部等待者时批识失败造成 unhandledRejection；外部 await 仍能收到原拒绝。
        子任务.catch(() => {})
        在看任务.set(单飞键, 子任务)
        const 记录 = { 键: 单飞键, 子任务, 放行, 拒绝, 详情: null }
        批单飞们.push(记录)
        批单飞ByHash.set(x.哈希, 记录)
      }
      const r = await 选项对象.hostVision({
        images: 批项.map((x) => ({ dataBuf: x.buf, mime: x.mime, fileName: x.fileName })),
        dataBuf: 批项[0].buf,
        mime: 批项[0].mime,
        fileName: 批项[0].fileName,
        prompt: 多图批识提示(批项.length),
        traceId,
        logger: 日志器,
        scene: 'vision',
        timeoutMs: 60000,
      })
      if (!(r && r.ok && r.描述)) throw new Error(String((r && r.说) || '宿主批量看图失败'))
      const 拆 = parseMultiImageDescriptions(String(r.描述), 批项.length)
      if (
        !Array.isArray(拆)
        || 拆.length !== 批项.length
        || 拆.some((x) => !String(x == null ? '' : x).trim())
      ) throw new Error('批量看图结果格式不完整')
      const 最新缓存 = 读缓存()
      const 现在 = Date.now()
      for (let k = 0; k < 批项.length; k += 1) {
        const x = 批项[k]
        const 描述 = String(拆[k]).trim()
        const 解析类 = parseVisionImageCategory(描述)
        const 详情 = {
          描述,
          缓存: false,
          复用单飞: false,
          源格式: x.准备.源格式 || '',
          转码: !!x.准备.转码,
          空白: !!x.准备.空白,
          帧: Number(x.准备.帧 || 0),
          拼图: !!x.准备.拼图,
          拼图帧: Array.isArray(x.准备.拼图帧) ? x.准备.拼图帧 : [],
          引擎: 'host',
          场景: 'image',
          图类: 解析类.category,
          说明: x.准备.说明 || '',
        }
        批详情[x.idx] = 详情
        const 单飞记录 = 批单飞ByHash.get(x.哈希)
        if (单飞记录) 单飞记录.详情 = 详情
        最新缓存[`${x.哈希}|image`] = {
          版本: 缓存版本,
          描述, 时间: 现在, 类型: '图片',
          场景: 'image', 图类: 解析类.category,
          格式: 详情.源格式, 转码: 详情.转码, 空白: 详情.空白, 帧: 详情.帧,
          拼图: 详情.拼图, 拼图帧: 详情.拼图帧, 引擎: 'host',
        }
      }
      写缓存(最新缓存, 配置 && 配置.看图缓存上限)
      记('info', `批量看图完成（host，${批项.length} 张）`, {
        event: 'vision.infer',
        costMs: Math.max(0, Date.now() - 开始Ms),
        fields: { traceId, engine: 'host', count: 批项.length },
      })
      for (const x of 批项) {
        if (x.准备 && x.准备.临时) 清理临时目录(x.准备.临时)
      }
      for (const 记录 of 批单飞们) {
        if (记录.详情) 记录.放行(记录.详情)
        else 记录.拒绝(new Error('批量看图结果缺失'))
      }
    } catch (error) {
      批项 = []
      for (const idx of 批下标) 批详情[idx] = null
      for (const 记录 of 批单飞们) {
        try { 记录.拒绝(error instanceof Error ? error : new Error(String(error))) } catch {}
      }
      记('warn', `批量看图失败，回退逐图：${掐短(String((error && error.message) || error), 120)}`, {
        event: 'vision.batch',
        error,
        fields: { traceId, count: 批下标.length },
      })
    } finally {
      for (const 记录 of 批单飞们) {
        if (在看任务.get(记录.键) === 记录.子任务) 在看任务.delete(记录.键)
      }
    }
  }

  const 转结果 = (item, d) => {
    const 类型 = 有效类型(item)
    if (是Bili类型(类型)) {
      // B 站网格/放大场景：原样保留完整 desc，绝不走 parseVisionImageCategory（不截断、不剥前缀、不加图类）。
      return {
        path: item.path,
        wxKind: item.wxKind,
        ok: true,
        desc: String((d && d.描述) || '').trim(),
        category: '',
        blank: !!(d && d.空白),
        storyboard: !!(d && d.拼图),
        engine: String((d && d.引擎) || ''),
      }
    }
    const 解析 = parseVisionImageCategory(d && d.描述)
    const category = (item.wxKind === 'image' && d && d.图类 && 解析.category === 'other')
      ? String(d.图类)
      : 解析.category
    return {
      path: item.path,
      wxKind: item.wxKind,
      ok: true,
      desc: 解析.cleanDesc,
      category,
      blank: !!d.空白,
      storyboard: !!d.拼图,
      engine: String(d.引擎 || ''),
    }
  }
  const 原始 = new Array(清单.length)
  for (let i = 0; i < 清单.length; i += 1) {
    if (批详情[i]) 原始[i] = 转结果(清单[i], 批详情[i])
  }
  const 剩余下标 = []
  for (let i = 0; i < 清单.length; i += 1) {
    if (!批详情[i]) 剩余下标.push(i)
  }
  const 逐图结果们 = await 并发映射(剩余下标, 并发数, async (idx) => {
    const item = 清单[idx]
    try {
      const d = await 看图详情(item.path, 有效类型(item), 配置, {
        ...(选项 || {}),
        knownBlank: item.blank === false ? false : (选项 && 选项.knownBlank),
        prepResult: 预备[idx] || (选项 && 选项.prepResult),
      })
      return 转结果(item, d)
    } catch (error) {
      const 错文 = String((error && error.message) || error)
      if (日志器) {
        记('warn', `看图失败（${掐短(basename(item.path), 60)}）：${掐短(错文, 100)}`, {
          event: 'vision.batch',
          error,
          fields: { traceId, total: 清单.length, path: basename(item.path), err: 掐短(错文, 140) },
        })
      } else try {
        if (typeof 记账 === 'function') {
          记账(`看图失败（${掐短(basename(item.path), 60)}）：${掐短(错文, 100)}`)
        }
      } catch (e) {}
      return {
        path: item.path,
        wxKind: item.wxKind,
        ok: false,
        desc: '',
        category: 'other',
        blank: false,
        storyboard: false,
        engine: '',
        error: 错文,
        reason: 错文,
      }
    }
  })
  for (let k = 0; k < 剩余下标.length; k += 1) {
    原始[剩余下标[k]] = 逐图结果们[k]
  }
  const 成功 = 原始.filter((x) => x.ok && x.desc)
  const failCount = 原始.length - 成功.length
  const costMs = Math.max(0, Date.now() - 开始Ms)
  if (日志器) {
    记(failCount > 0 ? 'warn' : 'info', `看图明细汇总（成功 ${成功.length} / 失败 ${failCount}）`, {
      event: 'vision.batch',
      costMs,
      fields: { traceId, total: 原始.length, okCount: 成功.length, failCount, costMs },
    })
  }
  if (成功.length) {
    try {
      if (typeof 记账 === 'function') {
        const 摘要 = 成功.map((x) => `第${原始.indexOf(x) + 1}张：${x.desc}`).join('；')
        记账(`看图明细（${成功.length} 张）：${掐短(摘要, 70)}`)
      }
    } catch (e) {}
  }
  return 原始
  } finally {
    清理预备临时(预备)
  }
}

/** 一次看最多 N 张（默认 3，可由 选项.maxCount 覆盖到 1..6），默认 2 路并发并严格保序拼成一句；单张失败就跳过，不耽误整条消息。 */
export async function 描述图片们(路径们, 类型, 配置, 记账, 选项 = {}) {
  const 开始Ms = Date.now()
  const 选项对象 = 选项 && typeof 选项 === 'object' ? 选项 : {}
  const 日志器 = 选项对象.logger || null
  const traceId = String(选项对象.traceId || '').trim()
  const 记 = (level, msg, meta = {}) => 视觉记日志(日志器, level, msg, { traceId, ...meta })
  const 最大张数 = Math.max(1, Math.min(6, Math.floor(Number(选项 && 选项.maxCount) || 3)))
  const 并发数 = Math.max(1, Math.min(4, Math.floor(Number(选项 && 选项.concurrency) || 2)))
  const 清单 = [...new Set((Array.isArray(路径们) ? 路径们 : []).map(String).filter(Boolean))].slice(0, 最大张数)
  const 单项们 = await 并发映射(清单, 并发数, async (p) => {
    try {
      const d = await 看图详情(p, 类型, 配置, 选项)
      return { ok: true, p, d }
    } catch (error) {
      const 错文 = String((error && error.message) || error)
      if (日志器) {
        记('warn', `看图失败（${掐短(basename(p), 60)}）：${掐短(错文, 100)}`, {
          event: 'vision.batch',
          error,
          fields: { traceId, total: 清单.length, path: basename(p), err: 掐短(错文, 140) },
        })
      } else try {
        if (typeof 记账 === 'function') {
          记账(`看图失败（${掐短(basename(p), 60)}）：${掐短(错文, 100)}`)
        }
      } catch (e) {}
      return { ok: false, p, d: null }
    }
  })
  const 得 = []
  const 备注 = []
  for (const item of 单项们) {
    if (!item || !item.ok || !item.d || !item.d.描述) continue
    const { p, d } = item
    const 状态注 = d.缓存 ? '[缓存] ' : (d.复用单飞 ? '[预热] ' : '')
    const 引擎注 = d.引擎 === 'agy' ? '[agy] ' : ''
    const 前缀注 = `${状态注}${引擎注}`
    if (d.空白) {
      备注.push(`${前缀注}${basename(p)} 解码后纯白/全透明`)
    } else if (d.拼图) {
      const 格 = Array.isArray(d.拼图帧) && d.拼图帧.length ? d.拼图帧.length : 6
      备注.push(`${前缀注}${basename(p)} ${d.源格式 || '?'}→动图拼图(${格}帧)`)
    } else if (d.转码) {
      备注.push(`${前缀注}${basename(p)} ${d.源格式 || '?'}→JPEG${d.帧 ? `（第${d.帧}帧）` : ''}`)
    } else if (前缀注) {
      备注.push(`${前缀注}${basename(p)}`)
    }
    得.push(清单.length > 1 ? `第${得.length + 1}张：${d.描述}` : d.描述)
  }
  const failCount = 单项们.filter((x) => !x || !x.ok || !x.d || !x.d.描述).length
  const costMs = Math.max(0, Date.now() - 开始Ms)
  if (日志器) {
    记(failCount > 0 ? 'warn' : 'info', `看图汇总（成功 ${清单.length - failCount} / 失败 ${failCount}）`, {
      event: 'vision.batch',
      costMs,
      fields: { traceId, total: 清单.length, okCount: 清单.length - failCount, failCount, costMs },
    })
  }
  if (!得.length) return ''
  const 全 = 得.join('；')
  try {
    if (typeof 记账 === 'function') {
      记账(`看图（${类型 || '图片'}）：${掐短(全, 70)}${备注.length ? `｜${备注.join('；')}` : ''}`)
    }
  } catch (error) {}
  return 全
}

const 解析末行JSON = (文本) => {
  const 行 = String(文本 == null ? '' : 文本).trim().split(/\r?\n/).filter(Boolean).pop() || ''
  if (!行) return null
  try {
    const o = JSON.parse(行)
    return o && typeof o === 'object' ? o : null
  } catch (error) {
    return null
  }
}

/**
 * 计算单张图片的视觉感知指纹：返回 { dhash, ahash, width, height, frames }。
 * 环境缺失或解码失败返回 null（不抛异常），方便去重网关静默降级为 MD5/SHA1 查重。
 */
export async function 计算图片视觉指纹(路径) {
  const p = String(路径 == null ? '' : 路径).trim()
  if (!p || !existsSync(p)) return null
  const py = 找Python()
  if (!py || !existsSync(预处理脚本)) return null
  try {
    const { stdout } = await execFileAsync(
      py,
      [预处理脚本, '--vhash', '--src', p],
      { encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
    )
    const o = 解析末行JSON(stdout)
    if (!o || !o.ok || !o.dhash || !o.ahash) return null
    return {
      dhash: String(o.dhash || '').toLowerCase(),
      ahash: String(o.ahash || '').toLowerCase(),
      width: Number(o.width || 0),
      height: Number(o.height || 0),
      frames: Number(o.frames || 1),
    }
  } catch (error) {
    const o = 解析末行JSON((error && (error.stdout || error.message)) || '')
    if (o && o.ok && o.dhash && o.ahash) {
      return {
        dhash: String(o.dhash || '').toLowerCase(),
        ahash: String(o.ahash || '').toLowerCase(),
        width: Number(o.width || 0),
        height: Number(o.height || 0),
        frames: Number(o.frames || 1),
      }
    }
    return null
  }
}

/**
 * 单进程批量计算多张图片的视觉感知指纹，返回普通对象 { [路径]: { dhash, ahash, width, height, frames } }。
 * 失败或环境缺失返回 {}；不修改入参数组，不留下临时文件。
 */
export async function 批量计算图片视觉指纹(路径数组) {
  const 清单 = [...new Set(
    (Array.isArray(路径数组) ? 路径数组 : [])
      .map((x) => String(x == null ? '' : x).trim())
      .filter(Boolean),
  )]
  if (!清单.length) return {}
  const py = 找Python()
  if (!py || !existsSync(预处理脚本)) return {}
  const 临时 = mkdtempSync(join(tmpdir(), 'dsh-vhash-batch-'))
  try {
    const 清单文件 = join(临时, 'paths.json')
    writeFileSync(清单文件, JSON.stringify(清单), 'utf8')
    let 原始 = ''
    try {
      const { stdout } = await execFileAsync(
        py,
        [预处理脚本, '--vhash-batch', 清单文件],
        { encoding: 'utf8', timeout: 180000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      )
      原始 = stdout
    } catch (error) {
      原始 = (error && (error.stdout || error.message)) || ''
    }
    const o = 解析末行JSON(原始)
    if (!o || !o.ok || !o.results || typeof o.results !== 'object') return {}
    const 结果 = {}
    for (const p of 清单) {
      const r = o.results[p]
      if (!r || !r.ok || !r.dhash || !r.ahash) continue
      结果[p] = {
        dhash: String(r.dhash || '').toLowerCase(),
        ahash: String(r.ahash || '').toLowerCase(),
        width: Number(r.width || 0),
        height: Number(r.height || 0),
        frames: Number(r.frames || 1),
      }
    }
    return 结果
  } catch (error) {
    return {}
  } finally {
    try { rmSync(临时, { recursive: true, force: true }) } catch (error) {}
  }
}
