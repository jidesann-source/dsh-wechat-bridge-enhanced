// DSH「通到微信」· 看图
//
// 微信里发来的图片 / 表情包，先经本机 Pillow 统一预处理，再按
// 「本机反重力 agy 强视觉优先 → DSH 宿主免密钥账号通道兜底」看一遍，
// 把描述带进会话并按原图 SHA256 本地缓存。只做「看」，不碰微信、不发消息。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { atomicWriteJsonSync } from './host_ops.js'

const 家 = process.env.DSH_HOME || join(homedir(), '.dsh')
const 缓存文件 = join(家, 'wechat-vision-cache.json')
const 缓存上限 = 500
const 缓存版本 = 2
const 单图上限 = 20 * 1024 * 1024
// 进程内单飞表（按 内容哈希|场景 建键）：后台预热还没落盘缓存时，/receive 进来直接复用同一 Promise，
// 既不重复调模型花双份额度，也能直接承接剩余耗时。
const 在看任务 = new Map()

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

const 读缓存 = () => {
  try {
    const o = JSON.parse(readFileSync(缓存文件, 'utf8').replace(/^\uFEFF/, ''))
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
  } catch (error) {
    return {}
  }
}

const 写缓存 = (表, maxLimit = 缓存上限) => {
  try {
    const raw = Number(maxLimit)
    const 上限 = Number.isFinite(raw) ? Math.min(5000, Math.max(50, Math.floor(raw))) : 缓存上限
    const 条目 = Object.entries(表)
      .sort((a, b) => Number(b[1] && b[1].时间 || 0) - Number(a[1] && a[1].时间 || 0))
      .slice(0, 上限)
    atomicWriteJsonSync(缓存文件, Object.fromEntries(条目), { spaces: 0 })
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
 * 调用本机 Pillow 统一预处理一张图：
 *   - 魔数识别真实格式（扩展名只作参考）；
 *   - 动图选第一张有可见内容的帧（避开全透明首帧）；
 *   - 透明通道按内容铺白/深灰底；
 *   - 非 JPEG/PNG、扩展名不符、超大尺寸/体积统一转标准 JPEG（最长边 2048，≤4MB）。
 *
 * 返回 { ok, path, mime, 临时, 源格式, 转码, 空白, 说明 }。
 * `临时` 非空时调用方读完文件要删掉整个目录。
 */
export async function 准备图片(路径) {
  const p = String(路径 == null ? '' : 路径).trim()
  if (!p || !existsSync(p)) return { ok: false, reason: '图片文件不在了' }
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
  const 是表情 = String(类型 || '').includes('表情')
  const 是文档 = /文档|PDF/i.test(String(类型 || ''))
  const 格 = 拼图 ? (Number(拼图格数) > 0 ? Math.floor(Number(拼图格数)) : 6) : 0
  const 基础 = 是表情
    ? '这是微信聊天里对方发来的表情包。如有画面配文或字幕请先原样抄出，再用1句客观中文说明人物动作与表情；不要寒暄、不要硬编泛泛的“常用于某某场景”解说、不要提文件名或工具，不超过100字。'
    : (是文档
      ? '这是微信聊天里对方发来的文档/PDF扫描页图片。请按页面或左上角页码（P1/P2…）顺序，清晰提取并概括文档标题、核心正文、关键条款/数据或表格要点（关键原句、数字、日期请尽量原样抄录；看不清就直说看不清，严禁脑补未出现的文字；不要寒暄或提文件名/工具），不超过500字。'
      : '这是微信聊天里对方发来的图片。先原样抄录图里关键可见文字（如有），再用1~2句客观中文说清画面主体与重点；看不清就直说看不清，严禁脑补未出现的文字或人物身份，不要寒暄、不要提文件名或工具，不超过160字。')
  const 拼图注 = 拼图
    ? `（注意：这是一张动图按时间顺序从左到右、从上到下拼成的${格}格关键帧，左上角数字是时序；请综合前后动作变化或文字反转概括这个动图，不要描述成多格拼图/四宫格。）`
    : ''
  const 空白注 = 空白
    ? '（注意：这张图解码后仍是纯白/全透明，不要编造画面内容，直接说明是白图/透明图。）'
    : ''
  return 基础 + 拼图注 + 空白注
}

/**
 * 看一张图，返回描述 + 预处理元数据。
 * 同一张图（按原始文件内容哈希）只花一次钱，之后走本地缓存。
 */
export async function 看图详情(路径, 类型, 配置, 选项 = {}) {
  const p = String(路径 == null ? '' : 路径).trim()
  if (!p || !existsSync(p)) throw new Error('图片文件不在了')
  const st = statSync(p)
  if (!st.size) throw new Error('图片是空的')
  if (st.size > 单图上限) throw new Error('图片太大（>20MB）')
  const buf = readFileSync(p)
  if (!buf.length) throw new Error('图片是空的')
  if (buf.length > 单图上限) throw new Error('图片太大（>20MB）')

  const 哈希 = createHash('sha256').update(buf).digest('hex')
  const 缓存 = 读缓存()
  const 旧 = 缓存[哈希]
  if (旧 && 旧.描述 && Number(旧.版本 || 1) >= 缓存版本 && !缓存可疑(旧)) {
    return {
      描述: String(旧.描述),
      缓存: true,
      复用单飞: false,
      源格式: 旧.格式 || '',
      转码: !!旧.转码,
      空白: !!旧.空白,
      帧: Number(旧.帧 || 0),
      拼图: !!旧.拼图,
      拼图帧: Array.isArray(旧.拼图帧) ? 旧.拼图帧 : [],
      引擎: String(旧.引擎 || ''),
      说明: '本地缓存',
    }
  }

  // 单飞键与缓存键保持一致（按文件 SHA256）：即便混合批里图型归并不同，也能 100% 复用在看任务不重跑。
  const 单飞键 = 哈希
  const 已有任务 = 在看任务.get(单飞键)
  if (已有任务) {
    const 复用 = await 已有任务
    return { ...复用, 复用单飞: true }
  }

  const 任务 = (async () => {
    let 准备
    try {
      准备 = await 准备图片(p)
    } catch (err) {
      准备 = { ok: false, reason: `图片预处理失败：${String((err && err.message) || err)}` }
    }
    if (!准备.ok) {
      // 只有「预处理环境本身不可用」才回退原图；文件损坏/格式解不开必须明确报错，
      // 不能把坏 JPEG 头直传接口，最后只得到一条含糊的 400。
      const 可回退 = /找不到本机图片预处理解释器|图片预处理失败：/.test(String(准备.reason || ''))
      if (!可回退) throw new Error(`图片无法解码：${准备.reason || '格式不受支持'}`)
      const 原mime = 检测图片类型(buf)
      if (!原mime || 原mime === 'application/octet-stream') {
        throw new Error(`不是能认的图片格式（${准备.reason || '文件头无法识别'}）`)
      }
      // 预处理解释器/转码偶发失败时，至少把原生 JPEG/PNG/GIF/WebP 直传，别整张丢掉。
      准备 = {
        ok: true, path: p, mime: 原mime, 临时: '', 源格式: '', 转码: false,
        空白: false, 帧: 0, 说明: `预处理失败，回退原图：${准备.reason || ''}`,
      }
    }

    try {
      const 图buf = 准备.path === p ? buf : readFileSync(准备.path)
      if (!图buf.length) throw new Error('图片转码后是空的')
      const mime = 准备.mime || 检测图片类型(图buf) || 'image/jpeg'
      const 拼图格数 = 准备.拼图
        ? (Array.isArray(准备.拼图帧) && 准备.拼图帧.length ? 准备.拼图帧.length : 6)
        : 0
      const 提示 = buildVisionPrompt({
        类型: 类型 || '图片',
        拼图: !!准备.拼图,
        拼图格数,
        空白: !!准备.空白,
      })
      const 走反重力 = (!配置 || 配置.反重力看图 !== false) && 选项 && typeof 选项.agyVision === 'function'
      const 走宿主 = (!配置 || 配置.视觉走宿主账号 !== false) && 选项 && typeof 选项.hostVision === 'function'

      let 描述 = ''
      let 引擎 = ''
      let 主错 = null
      if (走反重力) {
        try {
          const rAgy = await 选项.agyVision({
            dataBuf: 图buf,
            mime,
            fileName: basename(准备.path || p) || 'wechat-image.jpg',
            prompt: 提示,
          })
          if (rAgy && rAgy.ok && rAgy.描述) {
            描述 = String(rAgy.描述).trim()
            引擎 = 'agy'
          } else if (rAgy && rAgy.说 && !rAgy.skipped) {
            主错 = new Error(rAgy.说)
          }
        } catch (error) {
          主错 = error
        }
      }
      if (!描述 && 走宿主) {
        try {
          const r = await 选项.hostVision({
            dataBuf: 图buf,
            mime,
            fileName: basename(准备.path || p) || 'wechat-image.jpg',
            prompt: 提示,
          })
          if (r && r.ok && r.描述) {
            描述 = String(r.描述).trim()
            引擎 = 'host'
          } else if (r && r.说) {
            主错 = new Error(r.说)
          }
        } catch (error) {
          主错 = error
        }
      }
      if (!描述) {
        throw new Error(主错
          ? String(主错.message || 主错)
          : '未检测到可用的看图通道（请确认反重力 agy 或 DSH 登录账号可用）')
      }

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
        说明: 准备.说明 || '',
      }
      // 写回前重读一次最新缓存再合并，防止多路并发看图互相覆盖丢条目。
      const 最新缓存 = 读缓存()
      最新缓存[哈希] = {
        版本: 缓存版本,
        描述, 时间: Date.now(), 类型: 类型 || '图片',
        格式: 详情.源格式, 转码: 详情.转码, 空白: 详情.空白, 帧: 详情.帧,
        拼图: 详情.拼图, 拼图帧: 详情.拼图帧, 引擎: 详情.引擎,
      }
      写缓存(最新缓存, 配置 && 配置.看图缓存上限)
      return 详情
    } finally {
      if (准备.临时) {
        try {
          rmSync(准备.临时, { recursive: true, force: true })
        } catch (error) {}
      }
    }
  })()

  在看任务.set(单飞键, 任务)
  try {
    return await 任务
  } finally {
    if (在看任务.get(单飞键) === 任务) 在看任务.delete(单飞键)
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
  if (配置 && 配置.看图 === false) return { total: 0, warmed: 0, cached: 0, failed: 0 }
  const 最大张数 = Math.max(1, Math.min(6, Math.floor(Number(选项 && 选项.maxCount) || 3)))
  const 并发数 = Math.max(1, Math.min(4, Math.floor(Number(选项 && 选项.concurrency) || 2)))
  const 清单 = [...new Set((Array.isArray(路径们) ? 路径们 : []).map(String).filter(Boolean))].slice(0, 最大张数)
  if (!清单.length) return { total: 0, warmed: 0, cached: 0, failed: 0 }
  let warmed = 0
  let cached = 0
  let failed = 0
  await 并发映射(清单, 并发数, async (p) => {
    try {
      const d = await 看图详情(p, 类型, 配置, 选项)
      if (d && d.描述) {
        if (d.缓存 || d.复用单飞) cached += 1
        else warmed += 1
      }
    } catch (error) {
      failed += 1
    }
  })
  if (warmed > 0) {
    try {
      if (typeof 记账 === 'function') {
        记账(`[预热看图] 完成（${类型 || '图片'}，新看 ${warmed} 张${cached ? ` / 已缓存 ${cached} 张` : ''}）`)
      }
    } catch (e) {}
  }
  return { total: 清单.length, warmed, cached, failed }
}

/** 一次看最多 N 张（默认 3，可由 选项.maxCount 覆盖到 1..6），默认 2 路并发并严格保序拼成一句；单张失败就跳过，不耽误整条消息。 */
export async function 描述图片们(路径们, 类型, 配置, 记账, 选项 = {}) {
  const 最大张数 = Math.max(1, Math.min(6, Math.floor(Number(选项 && 选项.maxCount) || 3)))
  const 并发数 = Math.max(1, Math.min(4, Math.floor(Number(选项 && 选项.concurrency) || 2)))
  const 清单 = [...new Set((Array.isArray(路径们) ? 路径们 : []).map(String).filter(Boolean))].slice(0, 最大张数)
  const 单项们 = await 并发映射(清单, 并发数, async (p) => {
    try {
      const d = await 看图详情(p, 类型, 配置, 选项)
      return { ok: true, p, d }
    } catch (error) {
      try {
        if (typeof 记账 === 'function') {
          记账(`看图失败（${掐短(basename(p), 60)}）：${掐短((error && error.message) || error, 100)}`)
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
  if (!得.length) return ''
  const 全 = 得.join('；')
  try {
    if (typeof 记账 === 'function') {
      记账(`看图（${类型 || '图片'}）：${掐短(全, 70)}${备注.length ? `｜${备注.join('；')}` : ''}`)
    }
  } catch (error) {}
  return 全
}
