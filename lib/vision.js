// DSH「通到微信」· 看图
//
// 微信里发来的图片 / 表情包，先让视觉模型看一遍，再把一句话描述带进会话。
// 只做「看」，不碰微信、不发消息。
//
// 主模型默认 deepseek-flash（OpenAI 兼容，支持 GIF），
// 失败时退到智谱 glm-4v-flash。密钥留空会自动去环境变量 /
// 鲸鱼娘的设置里找，找不到就安静地退回「没看清」。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const 家 = process.env.DSH_HOME || join(homedir(), '.dsh')
const 缓存文件 = join(家, 'wechat-vision-cache.json')
const 鲸鱼设置 = process.env.DSH_BRIDGE_VISION_SETTINGS || join(家, 'wechat-vision-settings.json')
const 缓存上限 = 500
const 单图上限 = 20 * 1024 * 1024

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

const 写缓存 = (表) => {
  try {
    const 条目 = Object.entries(表)
      .sort((a, b) => Number(b[1] && b[1].时间 || 0) - Number(a[1] && a[1].时间 || 0))
      .slice(0, 缓存上限)
    mkdirSync(家, { recursive: true })
    writeFileSync(缓存文件, JSON.stringify(Object.fromEntries(条目), null, 0), 'utf8')
  } catch (error) {}
}

/**
 * 从鲸鱼娘的设置里借钥匙 —— 本机老用户不用再填一遍。
 *
 * 只缓存「非空有效密钥」，且 60 秒短 TTL；读空绝不缓存。这样用户把新视觉密钥
 * 写进设置文件后，下一张图就能恢复（不必重装 / 重启），也不会把空结果永久钉死。
 * 导出是为了单测能在临时目录里验证「读空不缓存」。
 */
const 鲸鱼钥匙有效期 = 60_000
let 鲸鱼钥匙 = null
let 鲸鱼钥匙时刻 = 0

export const 读鲸鱼钥匙 = () => {
  const 现在 = Date.now()
  if (鲸鱼钥匙 && 现在 - 鲸鱼钥匙时刻 < 鲸鱼钥匙有效期) return 鲸鱼钥匙

  const 表 = { 主: '', 备: '' }
  try {
    if (existsSync(鲸鱼设置)) {
      const o = JSON.parse(readFileSync(鲸鱼设置, 'utf8').replace(/^\uFEFF/, ''))
      表.主 = String(o.apiKey || '').trim()
      表.备 = String(o.visionApiKey || '').trim()
    }
  } catch (error) {}

  if (表.主 || 表.备) {
    鲸鱼钥匙 = 表
    鲸鱼钥匙时刻 = 现在
    return 鲸鱼钥匙
  }

  // 读空：丢掉旧缓存，下次调用立刻重新读文件（不把空结果永久缓存）。
  鲸鱼钥匙 = null
  鲸鱼钥匙时刻 = 0
  return 表
}

// ---------- 环境变量 / Windows 用户环境（未重启 DSH 也能读到新设的 User 变量）----------

const 用户环境缓存 = new Map()
const 用户环境有效期 = 30_000

const 转义正则 = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 读 Windows `HKCU\Environment` 里的用户级环境变量。
 *
 * 为什么需要它：`[Environment]::SetEnvironmentVariable(..., 'User')` 只写注册表，
 * 已经在跑的 DSH 桌面端 / 子进程的 `process.env` 不会自动刷新。看图密钥迁到
 * User 环境变量后，如果只认 `process.env`，用户不重启就看不到图。这里用 `reg query`
 * 兜底，只读取、不写回、不打印值；读不到就返回空串。
 *
 * @param {string} name
 * @returns {string}
 */
export const 读Windows用户环境变量 = (name) => {
  const 名 = String(name == null ? '' : name).trim()
  if (!名 || process.platform !== 'win32') return ''
  const 现在 = Date.now()
  const 旧 = 用户环境缓存.get(名)
  if (旧 && 现在 - 旧.at < 用户环境有效期) return 旧.value
  let 值 = ''
  try {
    const 出 = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 名], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const m = String(出 || '').match(new RegExp(`^\\s*${转义正则(名)}\\s+REG_\\S+\\s+(.*)$`, 'mi'))
    值 = m && m[1] ? String(m[1]).trim() : ''
  } catch (error) {
    // 变量不存在 / reg 不可用：静默降级，绝不把值或错误细节写进日志。
    值 = ''
  }
  用户环境缓存.set(名, { value: 值, at: 现在 })
  return 值
}

const 解析密钥引用 = (raw) => {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return ''
  const m = s.match(/^env:([A-Za-z_][A-Za-z0-9_]*)$/i) || s.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/)
  return m ? m[1] : ''
}

/**
 * 解析视觉主 / 备密钥。优先级（高 → 低）：
 *   1. 配置里显式指定的环境变量名（视觉密钥环境变量 / apiKeyEnv；也认 `env:NAME`、`${NAME}` 引用）
 *   2. 标准环境变量 DSH_WECHAT_VISION_API_KEY / DEEPSEEK_API_KEY / VISION_API_KEY
 *   3. Windows User 环境变量注册表兜底（未重启 DSH 也能生效）
 *   4. 旧配置里的明文 视觉密钥（兼容老用户，迁移后可留空）
 *   5. 鲸鱼娘设置文件里的钥匙
 *
 * 纯函数部分可注入 env / 注册表读取器 / 鲸鱼钥匙，方便单测，不会读真实密钥。
 *
 * @param {object} 配置
 * @param {{ env?: object, userEnv?: (name: string) => string, 鲸?: {主?: string, 备?: string} }} [opts]
 * @returns {{主: string, 备: string}}
 */
export function resolveVisionKeys(配置, opts = {}) {
  const cfg = 配置 && typeof 配置 === 'object' ? 配置 : {}
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env
  const userEnv = typeof opts.userEnv === 'function' ? opts.userEnv : 读Windows用户环境变量
  const 鲸 = opts.鲸 && typeof opts.鲸 === 'object' ? opts.鲸 : 读鲸鱼钥匙()

  const 取 = (name) => {
    const 名 = String(name == null ? '' : name).trim()
    if (!名) return ''
    const fromEnv = String(env[名] == null ? '' : env[名]).trim()
    if (fromEnv) return fromEnv
    return String(userEnv(名) || '').trim()
  }

  const 主键名 = String(cfg.视觉密钥环境变量 || cfg.apiKeyEnv || '').trim()
  const 主引用 = 解析密钥引用(cfg.视觉密钥)
  const 主明文 = 主引用 ? '' : String(cfg.视觉密钥 || '').trim()
  const 主 =
    取(主键名)
    || 取('DSH_WECHAT_VISION_API_KEY')
    || 取('DEEPSEEK_API_KEY')
    || 取('VISION_API_KEY')
    || 取(主引用)
    || 主明文
    || String(鲸.主 || '').trim()

  const 备键名 = String(cfg.视觉备用密钥环境变量 || '').trim()
  const 备引用 = 解析密钥引用(cfg.视觉备用密钥)
  const 备明文 = 备引用 ? '' : String(cfg.视觉备用密钥 || '').trim()
  const 备 =
    取(备键名)
    || 取('DSH_WECHAT_VISION_BACKUP_API_KEY')
    || 取('ZHIPU_API_KEY')
    || 取('ZHIPUAI_API_KEY')
    || 取(备引用)
    || 备明文
    || String(鲸.备 || '').trim()

  return { 主, 备 }
}

const 钥匙 = (配置) => resolveVisionKeys(配置)


// ---------- 「看图开了但密钥全空」显式告警（节流，别每张图刷屏）----------

let 上次空钥告警 = 0
const 空钥告警间隔 = 10 * 60_000
const 空钥告警文 =
  '⚠ 微信桥看图：设置里「看图」已开启，但视觉密钥和视觉备用密钥都是空的 —— '
  + '新图片 / 新表情包现在都认不出来。请设 DSH_WECHAT_VISION_API_KEY 环境变量'
  + '（也兼容 DEEPSEEK_API_KEY / VISION_API_KEY），或在设置页「看图」里填一个视觉密钥；'
  + '填好后不用重启，下一张图就能看。'

const 告警空钥 = (配置, 记账, 钥们, 选项 = {}) => {
  if (!配置 || 配置.看图 === false) return
  if (选项 && 选项.hostAvailable && 配置.视觉走宿主账号 !== false) return
  const { 主, 备 } = 钥们 || 钥匙(配置)
  if (主 || 备) return
  const 现在 = Date.now()
  if (上次空钥告警 && 现在 - 上次空钥告警 < 空钥告警间隔) return
  上次空钥告警 = 现在
  try {
    if (typeof 记账 === 'function') 记账(空钥告警文)
    else console.warn(空钥告警文)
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
      rmSync(临时, { recursive: true, force: true })
      return { ok: false, reason: String((o && o.reason) || '图片预处理失败') }
    }
    const 要清理 = o.path !== p
    if (!要清理) rmSync(临时, { recursive: true, force: true })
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
        rmSync(临时, { recursive: true, force: true })
        return { ok: false, reason: String(o.reason) }
      }
    } catch (e) {}
    rmSync(临时, { recursive: true, force: true })
    return { ok: false, reason: `图片预处理失败：${原.slice(0, 140)}` }
  }
}

async function 请求(基址, 密钥, 模型, dataUrl, 提示) {
  const 地址 = String(基址 || '').replace(/\/+$/, '') + '/chat/completions'
  const 体 = {
    model: 模型,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 提示 },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } },
        ],
      },
    ],
    max_tokens: 700,
  }
  // DeepSeek 默认开着思考：看图只要一句描述，关掉既快又省 token。
  // 智谱不认这个字段，所以只对 DeepSeek 带。
  if (String(基址 || '').includes('deepseek')) 体.thinking = { type: 'disabled' }
  const r = await fetch(地址, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${密钥}` },
    body: JSON.stringify(体),
    signal: AbortSignal.timeout(60000),
  })
  const 文 = await r.text()
  let o = {}
  try {
    o = JSON.parse(文)
  } catch (error) {}
  if (!r.ok) {
    const 错 = o && o.error && (o.error.message || o.error.code)
    throw new Error(`视觉接口 ${r.status}：${错 || 文.slice(0, 160)}`)
  }
  const m = o && o.choices && o.choices[0] && o.choices[0].message
  const 说 = String((m && m.content) || '').trim()
  if (!说) throw new Error('视觉接口没返回文字')
  return 说.replace(/\s+/g, ' ').slice(0, 180)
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
 * 看一张图，返回描述 + 预处理元数据。
 * 同一张图（按原始文件内容哈希）只花一次钱，之后走本地缓存。
 */
export async function 看图详情(路径, 类型, 配置, 选项 = {}) {
  const p = String(路径 == null ? '' : 路径).trim()
  if (!p || !existsSync(p)) throw new Error('图片文件不在了')
  const buf = readFileSync(p)
  if (!buf.length) throw new Error('图片是空的')
  if (buf.length > 单图上限) throw new Error('图片太大（>20MB）')

  const 哈希 = createHash('sha256').update(buf).digest('hex')
  const 缓存 = 读缓存()
  const 旧 = 缓存[哈希]
  if (旧 && 旧.描述 && !缓存可疑(旧)) {
    return {
      描述: String(旧.描述),
      缓存: true,
      源格式: 旧.格式 || '',
      转码: !!旧.转码,
      空白: !!旧.空白,
      帧: Number(旧.帧 || 0),
      拼图: !!旧.拼图,
      拼图帧: Array.isArray(旧.拼图帧) ? 旧.拼图帧 : [],
      说明: '本地缓存',
    }
  }

  let 准备 = await 准备图片(p)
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
      ? (Array.isArray(准备.拼图帧) && 准备.拼图帧.length ? 准备.拼图帧.length : 4)
      : 0
    const 提示 =
      `这是微信聊天里对方发来的${类型 || '图片'}。` +
      '用一两句中文说清画面内容，以及它表达的情绪、语气或梗；不要寒暄，不超过60字。'
      + (准备.拼图
        ? `（注意：这是一张动图按时间顺序从左到右、从上到下拼成的${拼图格数}格关键帧，左上角数字是时序；请综合前后动作变化或文字反转概括这个动图，不要描述成多格拼图/四宫格。）`
        : '')
      + (准备.空白
        ? '（注意：这张图解码后仍是纯白/全透明，不要编造画面内容，直接说明是白图/透明图。）'
        : '')
    const dataUrl = `data:${mime};base64,${图buf.toString('base64')}`
    const 钥们 = 钥匙(配置)
    const { 主, 备 } = 钥们
    const 走宿主 = (!配置 || 配置.视觉走宿主账号 !== false) && 选项 && typeof 选项.hostVision === 'function'
    // 看图开着且既没宿主通道又主备全空：首图就明确告警（10 分钟节流）。
    告警空钥(配置, null, 钥们, 选项)

    let 描述 = ''
    let 主错 = null
    if (走宿主) {
      try {
        const r = await 选项.hostVision({
          dataBuf: 图buf,
          mime,
          fileName: basename(准备.path || p) || 'wechat-image.jpg',
          prompt: 提示,
        })
        if (r && r.ok && r.描述) {
          描述 = String(r.描述).trim()
        } else if (r && r.说) {
          主错 = new Error(r.说)
        }
      } catch (error) {
        主错 = error
      }
    }
    if (!描述 && 主) {
      try {
        描述 = await 请求(
          (配置 && 配置.视觉地址) || 'https://api.deepseek.com',
          主,
          (配置 && 配置.视觉模型) || 'deepseek-flash',
          dataUrl,
          提示,
        )
      } catch (error) {
        主错 = error
      }
    }
    if (!描述 && 备) {
      try {
        描述 = await 请求(
          (配置 && 配置.视觉备用地址) || 'https://open.bigmodel.cn/api/paas/v4',
          备,
          (配置 && 配置.视觉备用模型) || 'glm-4v-flash',
          dataUrl,
          提示,
        )
      } catch (error) {
        if (!主错) 主错 = error
      }
    }
    if (!描述) {
      throw new Error(主错
        ? String(主错.message || 主错)
        : '未检测到可用的 DSH 登录账号看图通道，且视觉密钥 / 备用密钥均为空')
    }

    const 详情 = {
      描述,
      缓存: false,
      源格式: 准备.源格式 || '',
      转码: !!准备.转码,
      空白: !!准备.空白,
      帧: Number(准备.帧 || 0),
      拼图: !!准备.拼图,
      拼图帧: Array.isArray(准备.拼图帧) ? 准备.拼图帧 : [],
      说明: 准备.说明 || '',
    }
    缓存[哈希] = {
      描述, 时间: Date.now(), 类型: 类型 || '图片',
      格式: 详情.源格式, 转码: 详情.转码, 空白: 详情.空白, 帧: 详情.帧,
      拼图: 详情.拼图, 拼图帧: 详情.拼图帧,
    }
    写缓存(缓存)
    return 详情
  } finally {
    if (准备.临时) {
      try {
        rmSync(准备.临时, { recursive: true, force: true })
      } catch (error) {}
    }
  }
}

/** 兼容旧调用：只返回一句描述。 */
export async function 看图(路径, 类型, 配置, 选项 = {}) {
  return (await 看图详情(路径, 类型, 配置, 选项)).描述
}

/** 一次看最多 N 张（默认 3，可由 选项.maxCount 覆盖到 1..6），拼成一句；单张失败就跳过，不耽误整条消息。 */
export async function 描述图片们(路径们, 类型, 配置, 记账, 选项 = {}) {
  const 最大张数 = Math.max(1, Math.min(6, Math.floor(Number(选项 && 选项.maxCount) || 3)))
  const 清单 = [...new Set((Array.isArray(路径们) ? 路径们 : []).map(String).filter(Boolean))].slice(0, 最大张数)
  // 整批开始前先检查一次：无宿主通道且主备密钥全空时给一条显式、节流的告警。
  告警空钥(配置, 记账, null, 选项)
  const 得 = []
  const 备注 = []
  for (const p of 清单) {
    try {
      const d = await 看图详情(p, 类型, 配置, 选项)
      if (!d || !d.描述) continue
      if (d.空白) {
        备注.push(`${basename(p)} 解码后纯白/全透明`)
      } else if (d.拼图) {
        const 格 = Array.isArray(d.拼图帧) && d.拼图帧.length ? d.拼图帧.length : 4
        备注.push(`${basename(p)} ${d.源格式 || '?'}→动图拼图(${格}帧)`)
      } else if (d.转码) {
        备注.push(`${basename(p)} ${d.源格式 || '?'}→JPEG${d.帧 ? `（第${d.帧}帧）` : ''}`)
      }
      得.push(清单.length > 1 ? `第${得.length + 1}张：${d.描述}` : d.描述)
    } catch (error) {
      try {
        记账(`看图失败（${掐短(basename(p), 60)}）：${掐短((error && error.message) || error, 100)}`)
      } catch (e) {}
    }
  }
  if (!得.length) return ''
  const 全 = 得.join('；')
  try {
    记账(`看图（${类型 || '图片'}）：${掐短(全, 70)}${备注.length ? `｜${备注.join('；')}` : ''}`)
  } catch (error) {}
  return 全
}
