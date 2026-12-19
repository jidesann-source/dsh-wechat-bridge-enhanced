import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, statSync, realpathSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join, dirname, resolve, sep, extname } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { 看图详情, 描述图片们, 预热图片们 } from '../vision.js'
import { checkBiliLoginStatus, startBiliQrSession, pollBiliQrSession, resumeBiliPause } from '../bili_qr.js'
import { listHostLlmCatalog, callHostLlmText } from '../host_llm.js'
import { compareVersions, sanitizeConfigForExport, mergeImportedSafeConfig, shouldLogHeartbeat } from '../host_ops.js'
import { buildDiagnosticBundle } from '../host_logger.js'
import { loadMemeWorkbenchHtml } from '../meme_workbench_html.js'
import { CONSOLE_ASSET_FILES, loadConsoleHtml, loadConsoleAsset } from '../console_assets.js'
import {
  isChatOutboundBlocked,
  isStickerPathAllowed,
  buildStickerLearnMeta,
  sanitizeMemeText,
  normalizeInboundMediaItems,
  isMemeEntryUntagged,
  normalizeMemeWorkbenchUrl,
  assessMemeQuality,
  filterMemeRowsByMode,
  isValidMemePackId,
  isSafeRelMemePath,
  isSafeDrawFileName,
  normalizeVisualHashHex,
  提取偷图包Id,
  upsertStolenSticker,
  removeStolenSticker,
  addBlockedSticker,
  removePendingSticker,
  resolveStolenMemeUrl,
  summarizeStolenStickers,
  ackSucceeded,
  matchDeliveryRecord,
  planRetryOnFailure,
  cancelGroupTail,
  upsertPersonProfile,
  formatReminderTime,
  parseGroupMemoryMarkdown,
  mergeGroupMemoryMarkdown,
  evaluateBridgeCapabilities,
  isAnonymousSpeakerKey,
  resolveProfileMood,
  applyProfileMoodUpdate,
  isAiPeerAccount,
  checkAdminHttpAccess,
  safeEqualToken,
  sanitizeLoneSurrogates,
  buildChatMentionMap,
  isWindowsUnsafeFileName,
} from '../host_logic.js'
import {
  插件根,
  目录,
  配置文件,
  自管表情库目录,
  待审贴纸目录,
  临时导入目录,
  出站画图目录,
  重绘暂存目录,
  贴纸目录,
  入站图目录,
  路由前缀,
  插件版本,
  掐短,
  会话键,
  环形,
  lazyProxy,
} from './constants.js'

const 本地图片扩展名集 = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'])
const 本地图片体积上限 = 20 * 1024 * 1024

const 归一比较路径 = (p) => {
  const s = String(p || '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

const 真实路径在根内 = (rootDir, targetPath) => {
  try {
    const realRoot = realpathSync(rootDir)
    const realTarget = realpathSync(targetPath)
    const base = 归一比较路径(realRoot)
    const target = 归一比较路径(realTarget)
    const prefix = base.endsWith(sep) ? base : base + sep
    if (target !== base && !target.startsWith(prefix)) return ''
    return realTarget
  } catch (error) {
    return ''
  }
}

const 收集受管媒体根 = () => {
  const roots = [
    自管表情库目录,
    待审贴纸目录,
    临时导入目录,
    出站画图目录,
    重绘暂存目录,
    贴纸目录,
    入站图目录,
    join(目录, 'wechat-inbound'),
    join(目录, 'wechat-outbound'),
    join(目录, 'meme-packs'),
  ]
  for (const base of [目录, join(homedir(), '.dsh')]) {
    try {
      for (const ent of readdirSync(base, { withFileTypes: true })) {
        if (ent && ent.isDirectory() && /^wechat-/i.test(ent.name)) roots.push(join(base, ent.name))
      }
    } catch (error) {}
  }
  return roots
}

const 在受管媒体根内 = (realTarget) => {
  for (const root of 收集受管媒体根()) {
    if (!root) continue
    try {
      if (真实路径在根内(root, realTarget) === realTarget) return true
    } catch (error) {}
  }
  try {
    const realTmp = realpathSync(tmpdir())
    const base = 归一比较路径(realTmp)
    const target = 归一比较路径(realTarget)
    const prefix = base.endsWith(sep) ? base : base + sep
    if (!target.startsWith(prefix)) return false
    const rel = target.slice(prefix.length)
    const parts = rel.split(sep)
    if (parts.length > 1) {
      return /^(?:dsh-|wechat-|wxbridge|wxvision_|wxvhash_|wxgf_)/i.test(parts[0])
    }
    return /^(?:wxbridge_|wxvision_|wxvhash_|wxgf_|dsh-|wechat-)/i.test(parts[0] || '')
  } catch (error) {
    return false
  }
}

/** 通用的安全本地图片路径校验：仅允许受管媒体目录（及系统临时目录下桥接产物）内真实存在的普通图片文件。 */
function 安全本地图片路径(rawPath) {
  const raw = String(rawPath == null ? '' : rawPath).trim()
  if (!raw || raw.includes('\u0000')) return ''
  const 片段 = raw.replace(/\\/g, '/').split('/')
  if (片段.includes('..')) return ''
  let real = ''
  try {
    real = realpathSync(raw)
  } catch (error) {
    return ''
  }
  const ext = extname(real).toLowerCase()
  if (!本地图片扩展名集.has(ext)) return ''
  let st = null
  try {
    st = statSync(real)
  } catch (error) {
    return ''
  }
  if (!st.isFile() || Number(st.size || 0) <= 0 || Number(st.size || 0) > 本地图片体积上限) return ''
  if (!在受管媒体根内(real)) return ''
  return real
}

function 校验图片魔数(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 2) return ''
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg'
  if (buf.length >= 6) {
    const gifHead = buf.subarray(0, 6).toString('ascii')
    if (gifHead === 'GIF87a' || gifHead === 'GIF89a') return 'gif'
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp'
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp'
  return ''
}

const 语音本地接口集 = new Set(['local', 'offline', 'whisper', 'faster-whisper', '本地', '本机'])

/** 只读探测语音听写环境（纯 existsSync 检查，不发起网络请求）。 */
export function 探测语音听写状态(配置 = {}) {
  const c = 配置 && typeof 配置 === 'object' ? 配置 : {}
  if (c.语音转文字 !== true) return { ready: false, reason: '' }
  const 接口 = String(c.语音接口 == null ? '' : c.语音接口).trim()
  if (!接口 || 语音本地接口集.has(接口.toLowerCase())) {
    const dshHome = String(process.env.DSH_HOME || '').trim() || join(homedir(), '.dsh')
    const 缺 = []
    const 解释器 = String(process.env.DSH_ASR_PYTHON || '').trim()
      || join(dshHome, 'bili-humanism', 'media-runtime', 'venv', 'Scripts', 'python.exe')
    if (!existsSync(解释器)) 缺.push(`ASR 解释器（DSH_ASR_PYTHON）：${解释器}`)
    const 模型 = String(process.env.DSH_ASR_MODEL || '').trim()
      || join(dshHome, 'bili-humanism', 'media-runtime', 'faster-whisper-small')
    if (!existsSync(模型)) 缺.push(`ASR 模型（DSH_ASR_MODEL）：${模型}`)
    let 脚本 = String(process.env.DSH_ASR_SCRIPT || '').trim()
    if (!脚本) {
      const 候选 = [
        join(dshHome, 'wechat-bridge-runtime', 'asr.py'),
        join(dshHome, 'fish-watch', 'lib', 'asr.py'),
      ]
      脚本 = 候选.find((p) => existsSync(p)) || 候选[0]
    }
    if (!existsSync(脚本)) 缺.push(`ASR 脚本（DSH_ASR_SCRIPT）：${脚本}`)
    if (缺.length) return { ready: false, reason: `缺少本机听写组件 → ${缺.join('；')}` }
    return { ready: true, reason: '' }
  }
  if (!/^https?:\/\//i.test(接口)) {
    return { ready: false, reason: `语音接口地址无效（仅支持 http:// 或 https://）：${接口}` }
  }
  return { ready: true, reason: '' }
}

export function registerHttpRoutes(rt) {
    const ctx = rt.ctx
    const agyAcpPool = lazyProxy(() => rt.agyAcpPool)
    const agyMcpBridge = lazyProxy(() => rt.agyMcpBridge)
    const drawManager = lazyProxy(() => rt.drawManager)
    let outbox = rt.outbox
    let 交付记录 = rt.交付记录
    let 人设表情表缓存 = rt.人设表情表缓存
    let 今日视频配额概览 = (...__a) => rt.今日视频配额概览(...__a)
    let 会话清单 = (...__a) => rt.会话清单(...__a)
    let 停止桥接 = (...__a) => rt.停止桥接(...__a)
    let 偷表情进图库 = (...__a) => rt.偷表情进图库(...__a)
    let 写人物卡 = (...__a) => rt.写人物卡(...__a)
    let 写偷图库 = (...__a) => rt.写偷图库(...__a)
    let 写提醒表 = (...__a) => rt.写提醒表(...__a)
    let 写配置 = (...__a) => rt.写配置(...__a)
    let 列出活跃记忆桶 = (...__a) => rt.列出活跃记忆桶(...__a)
    let 列出群大事件 = (...__a) => rt.列出群大事件(...__a)
    let 删除图库表情 = (...__a) => rt.删除图库表情(...__a)
    let 判断易失包 = (...__a) => rt.判断易失包(...__a)
    let 刷表情表 = (...__a) => rt.刷表情表(...__a)
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 反重力运行器 = rt.反重力运行器
    let 取会话人设信息 = (...__a) => rt.取会话人设信息(...__a)
    let 取会话记忆桶 = (...__a) => rt.取会话记忆桶(...__a)
    let 启动桥接 = (...__a) => rt.启动桥接(...__a)
    let 唤醒出站等待者 = (...__a) => rt.唤醒出站等待者(...__a)
    let 大事件记忆根 = (...__a) => rt.大事件记忆根(...__a)
    let 安全写文本 = (...__a) => rt.安全写文本(...__a)
    let 安全群名文件 = (...__a) => rt.安全群名文件(...__a)
    let 宿主看图可用 = (...__a) => rt.宿主看图可用(...__a)
    let 宿主看图选项 = (...__a) => rt.宿主看图选项(...__a)
    let 工作区Agents信息 = (...__a) => rt.工作区Agents信息(...__a)
    let 工作区列表 = (...__a) => rt.工作区列表(...__a)
    let 异步总结人物卡 = (...__a) => rt.异步总结人物卡(...__a)
    let 归一化 = (...__a) => rt.归一化(...__a)
    let 执行切换人设 = (...__a) => rt.执行切换人设(...__a)
    let 执行大事件总结 = (...__a) => rt.执行大事件总结(...__a)
    let 执行轮换全部会话 = (...__a) => rt.执行轮换全部会话(...__a)
    let 执行轮换绑定会话 = (...__a) => rt.执行轮换绑定会话(...__a)
    let 执行轮换默认会话 = (...__a) => rt.执行轮换默认会话(...__a)
    let 找微信工作区 = (...__a) => rt.找微信工作区(...__a)
    let 挂起出站 = (...__a) => rt.挂起出站(...__a)
    let 排落盘 = (...__a) => rt.排落盘(...__a)
    let 探测能力体检B站工具 = (...__a) => rt.探测能力体检B站工具(...__a)
    let 推反馈 = (...__a) => rt.推反馈(...__a)
    let 摘表情标记 = (...__a) => rt.摘表情标记(...__a)
    let 摘贴纸引用 = (...__a) => rt.摘贴纸引用(...__a)
    let 取最近表情避重 = (...__a) => (typeof rt.取最近表情避重 === 'function' ? rt.取最近表情避重(...__a) : [])
    let 记最近已发表情 = (...__a) => (typeof rt.记最近已发表情 === 'function' ? rt.记最近已发表情(...__a) : undefined)
    let 收可发出站 = (...__a) => rt.收可发出站(...__a)
    let 新id = (...__a) => rt.新id(...__a)
    let 日志 = rt.日志
    let 是主人 = (...__a) => rt.是主人(...__a)
    let 更新图库表情元数据 = (...__a) => rt.更新图库表情元数据(...__a)
    let 最近聊天列 = (...__a) => rt.最近聊天列(...__a)
    let 有可发出站 = (...__a) => rt.有可发出站(...__a)
    let 本地扫描全量表情图库 = (...__a) => rt.本地扫描全量表情图库(...__a)
    let 桥状态 = (...__a) => rt.桥状态(...__a)
    let 检查表情包重复与拉黑 = (...__a) => rt.检查表情包重复与拉黑(...__a)
    let 清Agents缓存 = (...__a) => rt.清Agents缓存(...__a)
    let 清掉某人样本 = (...__a) => rt.清掉某人样本(...__a)
    let 清理失效偷图条目 = (...__a) => rt.清理失效偷图条目(...__a)
    let 清联系人画像缓存 = (...__a) => rt.清联系人画像缓存(...__a)
    let 清能力体检B站缓存 = (...__a) => rt.清能力体检B站缓存(...__a)
    let 清过期队列 = (...__a) => rt.清过期队列(...__a)
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 画像注入记录 = rt.画像注入记录
    let 看图缓存条数 = (...__a) => rt.看图缓存条数(...__a)
    let 算文件Md5 = (...__a) => rt.算文件Md5(...__a)
    let 精炼贴纸元数据 = (...__a) => rt.精炼贴纸元数据(...__a)
    let 群聊精简名单 = rt.群聊精简名单
    let 聊天到会话 = (...__a) => rt.聊天到会话(...__a)
    let 聊天码 = rt.聊天码
    let 膨胀会话列 = (...__a) => rt.膨胀会话列(...__a)
    let 获取文件指纹 = (...__a) => rt.获取文件指纹(...__a)
    let 装 = rt.装
    let 装依赖 = (...__a) => rt.装依赖(...__a)
    let 规整记忆桶 = (...__a) => rt.规整记忆桶(...__a)
    let 解析表情本地路径 = (...__a) => rt.解析表情本地路径(...__a)
    let 记交付 = (...__a) => rt.记交付(...__a)
    let 记人物卡 = (...__a) => rt.记人物卡(...__a)
    let 记外人样本并按需总结 = (...__a) => rt.记外人样本并按需总结(...__a)
    let 记活跃群友 = (...__a) => rt.记活跃群友(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读偷图库 = (...__a) => rt.读偷图库(...__a)
    let 读图库索引行 = (...__a) => rt.读图库索引行(...__a)
    let 读大事件状态 = (...__a) => rt.读大事件状态(...__a)
    let 读提醒表 = (...__a) => rt.读提醒表(...__a)
    let 读用量 = (...__a) => rt.读用量(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 转入消息 = (...__a) => rt.转入消息(...__a)
    let 探测旧图库迁移状态 = (...__a) => rt.探测旧图库迁移状态(...__a)
    let 执行旧图库一键迁移 = (...__a) => rt.执行旧图库一键迁移(...__a)
    let 列出图库汇总 = (...__a) => rt.列出图库汇总(...__a)
    let 浏览图库条目 = (...__a) => rt.浏览图库条目(...__a)
    let 写回表情元数据 = (...__a) => rt.写回表情元数据(...__a)
    let 删除并按需拉黑表情 = (...__a) => rt.删除并按需拉黑表情(...__a)
    let 打标单张表情图 = (...__a) => rt.打标单张表情图(...__a)
    let 重打标单条表情 = (...__a) => rt.重打标单条表情(...__a)
    let 启动批量重打标任务 = (...__a) => rt.启动批量重打标任务(...__a)
    let 取重打标任务状态 = (...__a) => rt.取重打标任务状态(...__a)
    let 取消重打标任务 = (...__a) => rt.取消重打标任务(...__a)
    let 列出历史画图 = (...__a) => rt.列出历史画图(...__a)
    let 历史画图转存表情库 = (...__a) => rt.历史画图转存表情库(...__a)
    let 列出工作台人设与立绘 = (...__a) => rt.列出工作台人设与立绘(...__a)
    let 发起单张重绘 = (...__a) => rt.发起单张重绘(...__a)
    let 确认重绘入库 = (...__a) => rt.确认重绘入库(...__a)
    let 启动人设批量造表情 = (...__a) => rt.启动人设批量造表情(...__a)
    let 取消批量造图 = (...__a) => rt.取消批量造图(...__a)
    let 取工作台画图总览 = (...__a) => rt.取工作台画图总览(...__a)
    let 读取工作台静态图 = (...__a) => rt.读取工作台静态图(...__a)
    let 确保自管图库目录 = (...__a) => rt.确保自管图库目录(...__a)
    let 读自管表情设置 = (...__a) => rt.读自管表情设置(...__a)
    let 写自管表情设置 = (...__a) => rt.写自管表情设置(...__a)
    let 裁剪出站队列 = (...__a) => (
      typeof rt.裁剪出站队列 === 'function'
        ? rt.裁剪出站队列(...__a)
        : 环形(outbox, Number(__a[0]) || 50)
    )
  const 回 = (res, o) => {
    try {
      res.setHeader?.('x-content-type-options', 'nosniff')
      res.setHeader?.('content-type', 'application/json; charset=utf-8')
      res.end?.(JSON.stringify(o))
      return !res.destroyed
    } catch (error) {
      return false
    }
  }

  const 读体 = async (req, maxBytes = 4 * 1024 * 1024) => {
    if (req && req._dshParsedBody !== undefined) return req._dshParsedBody
    const 分片 = []
    let 总字节 = 0
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
        总字节 += buf.length
        if (总字节 > maxBytes) {
          const error = new Error('请求体超过大小限制')
          error.status = 413
          error.statusCode = 413
          try { req && typeof req.destroy === 'function' && req.destroy() } catch (error2) {}
          throw error
        }
        分片.push(buf)
      }
    } catch (error) {
      if (error && (error.status === 413 || error.statusCode === 413)) throw error
    }
    let out = {}
    try {
      const body = Buffer.concat(分片).toString('utf8')
      out = JSON.parse(body || '{}')
    } catch (error) {
      out = {}
    }
    if (req) req._dshParsedBody = out
    return out
  }

  const 提取请求头令牌 = (req) => {
    const 头 = String((req && req.headers && (req.headers['x-bridge-token'] || req.headers.authorization)) || '')
    return 头.replace(/^Bearer\s+/i, '')
  }

  const 是本机回环 = (req) => {
    const ip = String((req && req.socket && req.socket.remoteAddress) || '').trim()
    return !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
  }

  const 是跨站浏览器请求 = (req) => {
    const origin = 取请求头值(req, 'origin').trim()
    if (origin) return true
    const secFetchSite = 取请求头值(req, 'sec-fetch-site').trim().toLowerCase()
    if (secFetchSite && secFetchSite !== 'none') return true
    const referer = 取请求头值(req, 'referer').trim()
    if (referer) {
      try {
        const refUrl = new URL(referer)
        const host = 取请求头值(req, 'host').trim().toLowerCase()
        if (!host || refUrl.host.toLowerCase() !== host) return true
      } catch (error) {
        return true
      }
    }
    return false
  }

  const 桥接守卫 = (req, res) => {
    if (!是本机回环(req)) {
      if (res && typeof res.statusCode === 'number') res.statusCode = 403
      回(res, { ok: false, 说: '仅允许本机回环地址访问桥接接口' })
      return true
    }
    if (是跨站浏览器请求(req)) {
      if (res && typeof res.statusCode === 'number') res.statusCode = 403
      回(res, { ok: false, 说: '已拦截跨站或第三方网页请求' })
      return true
    }
    const 配置 = 读配置() || {}
    const 配置令牌 = String(配置.令牌 || '')
    const 头令牌 = 提取请求头令牌(req)
    if (配置令牌 && 头令牌 && !safeEqualToken(头令牌, 配置令牌)) {
      if (res && typeof res.statusCode === 'number') res.statusCode = 401
      回(res, { ok: false, 说: '令牌不对' })
      return true
    }
    return false
  }

  const 拒令牌 = (res) => {
    if (res && typeof res.statusCode === 'number') res.statusCode = 401
    return 回(res, { ok: false, 说: '令牌不对' })
  }


  // ---------- 独立表情包工作台：一次性票据 + HttpOnly 会话 Cookie（不把长期令牌放进 URL / 命令行） ----------
  const 工作台会话Cookie = 'dsh_wxbridge_wb'
  const 工作台票据 = new Map()
  const 工作台会话 = new Map()
  const 工作台票据TTL = 60_000
  const 工作台会话TTL = 12 * 60 * 60_000

  const 取请求头值 = (req, name) => {
    const 目标 = String(name || '').toLowerCase()
    const 头们 = (req && req.headers && typeof req.headers === 'object') ? req.headers : {}
    for (const [k, v] of Object.entries(头们)) {
      if (String(k).toLowerCase() === 目标) return Array.isArray(v) ? String(v[0] == null ? '' : v[0]) : String(v == null ? '' : v)
    }
    return ''
  }

  const 读Cookie值 = (req, name) => {
    const 原 = 取请求头值(req, 'cookie')
    if (!原) return ''
    for (const 段 of 原.split(';')) {
      const i = 段.indexOf('=')
      if (i < 0) continue
      if (段.slice(0, i).trim() !== name) continue
      const 原值 = 段.slice(i + 1).trim()
      try { return decodeURIComponent(原值) } catch (error) { return 原值 }
    }
    return ''
  }

  const 清理过期工作台票据 = (现在 = Date.now()) => {
    for (const [k, exp] of 工作台票据) if (!(Number(exp) > 现在)) 工作台票据.delete(k)
    for (const [k, exp] of 工作台会话) if (!(Number(exp) > 现在)) 工作台会话.delete(k)
  }

  const 签发工作台票据 = () => {
    const 现在 = Date.now()
    清理过期工作台票据(现在)
    if (工作台票据.size > 64) { const 最旧 = 工作台票据.keys().next().value; if (最旧) 工作台票据.delete(最旧) }
    const 票 = randomBytes(24).toString('hex')
    工作台票据.set(票, 现在 + 工作台票据TTL)
    return 票
  }

  const 工作台票据有效 = (票) => {
    const t = String(票 || '').trim()
    if (!t) return false
    const exp = Number(工作台票据.get(t) || 0)
    if (!(exp > Date.now())) { 工作台票据.delete(t); return false }
    return true
  }

  const 兑换工作台票据 = (票) => {
    if (!工作台票据有效(票)) return false
    工作台票据.delete(String(票 || '').trim())
    return true
  }

  const 签发工作台会话 = () => {
    const 现在 = Date.now()
    清理过期工作台票据(现在)
    if (工作台会话.size > 256) { const 最旧 = 工作台会话.keys().next().value; if (最旧) 工作台会话.delete(最旧) }
    const sid = randomBytes(24).toString('hex')
    工作台会话.set(sid, 现在 + 工作台会话TTL)
    return sid
  }

  const 工作台会话有效 = (req) => {
    const sid = 读Cookie值(req, 工作台会话Cookie)
    if (!sid) return false
    const exp = Number(工作台会话.get(sid) || 0)
    if (!(exp > Date.now())) { 工作台会话.delete(sid); return false }
    return true
  }

  // ---------- Web 控制台：独立一次性票据 + 管理会话 Cookie（与工作台 Cookie 严格隔离） ----------
  const 控制台会话Cookie = 'dsh_wxbridge_admin'
  const 控制台票据 = new Map()
  const 控制台会话 = new Map()
  const 控制台票据TTL = 60_000
  const 控制台会话TTL = 12 * 60 * 60_000
  const 控制台页签白名单 = new Set(['overview', 'personas', 'capabilities', 'memory', 'workbench', 'ops'])
  const 归一控制台页签 = (raw) => {
    const tab = String(raw == null ? '' : raw).trim()
    return 控制台页签白名单.has(tab) ? tab : ''
  }
  const 清理过期控制台票据 = (现在 = Date.now()) => {
    for (const [k, exp] of 控制台票据) if (!(Number(exp) > 现在)) 控制台票据.delete(k)
    for (const [k, exp] of 控制台会话) if (!(Number(exp) > 现在)) 控制台会话.delete(k)
  }
  const 签发控制台票据 = () => {
    const 现在 = Date.now()
    清理过期控制台票据(现在)
    if (控制台票据.size >= 64) { const 最旧 = 控制台票据.keys().next().value; if (最旧) 控制台票据.delete(最旧) }
    const 票 = randomBytes(24).toString('hex')
    控制台票据.set(票, 现在 + 控制台票据TTL)
    return 票
  }
  const 控制台票据有效 = (票) => {
    const t = String(票 || '').trim()
    if (!t) return false
    const exp = Number(控制台票据.get(t) || 0)
    if (!(exp > Date.now())) { 控制台票据.delete(t); return false }
    return true
  }
  const 兑换控制台票据 = (票) => {
    if (!控制台票据有效(票)) return false
    控制台票据.delete(String(票 || '').trim())
    return true
  }
  const 签发控制台会话 = () => {
    const 现在 = Date.now()
    清理过期控制台票据(现在)
    if (控制台会话.size >= 256) { const 最旧 = 控制台会话.keys().next().value; if (最旧) 控制台会话.delete(最旧) }
    const sid = randomBytes(24).toString('hex')
    控制台会话.set(sid, 现在 + 控制台会话TTL)
    return sid
  }
  const 控制台会话有效 = (req) => {
    const sid = 读Cookie值(req, 控制台会话Cookie)
    if (!sid) return false
    const exp = Number(控制台会话.get(sid) || 0)
    if (!(exp > Date.now())) { 控制台会话.delete(sid); return false }
    return true
  }
  const 撤销控制台会话 = (sid) => {
    const s = String(sid || '').trim()
    if (!s) return false
    return 控制台会话.delete(s)
  }
  const 控制台Cookie头 = (sid) => `${控制台会话Cookie}=${sid}; HttpOnly; SameSite=Strict; Path=${路由前缀}`
  const 控制台Cookie清除头 = () => `${控制台会话Cookie}=; HttpOnly; SameSite=Strict; Max-Age=0; Path=${路由前缀}`

  // 仅工作台相关路径接受工作台会话 Cookie 作为身份凭证；全站配置、桥接启停等管理路由不认这张 Cookie。
  const 是工作台会话路由 = (相对路径) => (
    相对路径 === '/memes-workbench'
    || 相对路径 === '/meme-file'
    || 相对路径 === '/draw/file'
    || 相对路径 === '/draw/history'
    || 相对路径 === '/stolen-stickers'
    || 相对路径 === '/pending-sticker-file'
    || 相对路径 === '/stolen-stickers/pending/approve'
    || 相对路径 === '/stolen-stickers/pending/reject'
    || 相对路径.startsWith('/memes/')
  )

  const 取日志摘要 = () => {
    try {
      const 原 = rt.log && typeof rt.log.getSummary === 'function' ? rt.log.getSummary() : null
      if (!原 || typeof 原 !== 'object') return null
      const 目录路径 = 原.logDir || (原.hostLogPath ? dirname(原.hostLogPath) : '')
      return { ...原, ...(目录路径 ? { logDir: 目录路径 } : {}) }
    } catch (error) {
      return null
    }
  }

  const 记运行日志 = (级别, 模块, 消息, 元 = {}) => {
    try {
      const 级 = String(级别 || 'info').toLowerCase()
      const 记录器 = rt.log
      if (!记录器) return
      const 函数 = typeof 记录器[级] === 'function'
        ? 记录器[级]
        : (typeof 记录器.info === 'function' ? 记录器.info : null)
      if (函数) 函数.call(记录器, String(模块 || 'http'), String(消息 || ''), 元 || {})
    } catch (error) {}
  }

  const 取查询参数 = (req) => {
    try {
      return new URL(String((req && req.url) || ''), 'http://localhost').searchParams
    } catch (error) {
      return new URLSearchParams()
    }
  }

  const 查令牌 = (req, 体) => {
    const 配置 = 读配置()
    if (!配置.令牌) return true
    const 带的 = 提取请求头令牌(req) || String((体 && 体.token) || '')
    return safeEqualToken(带的, 配置.令牌)
  }

  const 管理写路由 = new Set([
    '/ensure-agents', '/digests', '/bridge/command', '/config/import-safe',
    '/agy/refresh', '/profile', '/reminders/cancel', '/stolen-stickers/delete',
    '/stolen-stickers/pending/approve', '/stolen-stickers/pending/reject',
    '/memes/import-one', '/memes/retag-pack',
    '/memes/migration/run', '/memes/packs/create', '/memes/packs/toggle',
    '/memes/update', '/memes/delete', '/memes/retag/one',
    '/memes/retag/batch', '/memes/retag/cancel',
    '/memes/import-from-draw', '/memes/redraw/start', '/memes/redraw/commit',
    '/memes/batch-generate/start', '/memes/batch-generate/cancel',
    '/memes-workbench/open',
    '/console/open', '/console/logout',
    '/draw/resume', '/draw/cancel', '/draw/launch', '/draw/focus', '/draw/park',
    '/rotate', '/persona/switch', '/save', '/test-send', '/test-inbound', '/vision-test',
    '/llm-test', '/bili/qr-start', '/bili/qr-poll', '/bili/resume',
    '/bridge/install', '/bridge/start', '/bridge/stop',
    '/logs/level', '/diagnostics/bundle',
  ])
  const 管理读路由 = new Set([
    '/state', '/config/export-safe', '/reminders', '/stolen-stickers',
    '/pending-sticker-file', '/memes/pack-untagged',
    '/memes-workbench', '/meme-file', '/draw/file',
    '/memes/migration/status', '/memes/packs', '/memes/list',
    '/memes/retag/status', '/draw/history', '/draw/status',
    '/memes/workbench/personas', '/memes/workbench/draw/status',
    '/bili/status', '/check-update', '/bridge/status',
    '/logs/query', '/logs/trace',
    '/console',
  ])

  const 路线 = (路径, handler) =>
    ctx.effect(() =>
      ctx.webServer.register({
        kind: 'exact',
        path: 路径,
        // DSH 新版 webServer 默认 auth='required' 会把 Python 桥接与本地 MCP 拦截成 401；
        // 插件路由已在 handler 内通过 checkAdminHttpAccess / 查令牌 / Bearer 自行鉴权。
        auth: 'anonymous',
        handler: async (req, res) => {
          try {
            const 相对路径 = 路径.startsWith(路由前缀) ? 路径.slice(路由前缀.length) : 路径
            const 是管理写 = 管理写路由.has(相对路径)
            const 是管理读 = 管理读路由.has(相对路径)
            if (是管理写 || 是管理读) {
              const 鉴权配置 = 读配置()
              const token = String((鉴权配置 && 鉴权配置.令牌) || '')
              const headToken = 提取请求头令牌(req)
              let providedToken = headToken
              if (!providedToken && 是管理读) {
                const 查询 = 取查询参数(req)
                providedToken = String(查询.get('token') || '')
              }
              let auth = checkAdminHttpAccess(req, {
                token,
                providedToken,
                allowGet: 是管理读,
              })
              if (!auth.ok && auth.by === 'token-required') {
                const 来 = await 读体(req)
                auth = checkAdminHttpAccess(req, {
                  token,
                  providedToken: String((来 && 来.token) || ''),
                  allowGet: 是管理读,
                })
              }
              // 一次性票据（/memes-workbench/open 签发）可在标准鉴权失败时兑换；票据不可猜且 60 秒过期。
              if (!auth.ok && 相对路径 === '/memes-workbench' && String((req && req.method) || 'GET').toUpperCase() === 'GET') {
                const 票 = String(取查询参数(req).get('ticket') || '').trim()
                if (票 && 工作台票据有效(票)) auth = { ok: true, status: 200, by: 'workbench-ticket', reason: '' }
              }
              if (!auth.ok && 相对路径 === '/console' && String((req && req.method) || 'GET').toUpperCase() === 'GET') {
                const 票 = String(取查询参数(req).get('ticket') || '').trim()
                if (票 && 控制台票据有效(票)) auth = { ok: true, status: 200, by: 'console-ticket', reason: '' }
              }
              // 浏览器顶层本地导航（地址栏打开）只接受 sec-fetch-site:none + sec-fetch-mode:navigate；
              // 绝不允许 cross-site / same-site 页面借这段豁免读取本地图库 / 画图文件。
              if (
                !auth.ok
                && 是管理读
                && (相对路径 === '/memes-workbench' || 相对路径 === '/meme-file' || 相对路径 === '/draw/file')
                && (auth.by === 'sec-fetch-site' || auth.by === 'referer-mismatch' || auth.by === 'referer-invalid')
              ) {
                const remoteIp = String((req && req.socket && req.socket.remoteAddress) || '').trim()
                const isLoopback = !remoteIp || remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1'
                const 站点 = 取请求头值(req, 'sec-fetch-site').trim().toLowerCase()
                const 模式 = 取请求头值(req, 'sec-fetch-mode').trim().toLowerCase()
                if (isLoopback && 站点 === 'none' && 模式 === 'navigate' && (!token || safeEqualToken(providedToken, token))) {
                  auth = { ok: true, status: 200, by: 'local-browser-nav', reason: '' }
                }
              }
              // 控制台静态壳（HTML 不含任何配置/会话数据）：允许本机地址栏与同源页面加载，
              // 便于已配接口令牌时渲染登录弹窗；/state 等数据接口仍严格校验令牌或控制台会话 Cookie。
              if (
                !auth.ok
                && 是管理读
                && 相对路径 === '/console'
                && String((req && req.method) || 'GET').toUpperCase() === 'GET'
                && (auth.by === 'sec-fetch-site' || auth.by === 'referer-mismatch' || auth.by === 'referer-invalid' || auth.by === 'token-required')
              ) {
                const remoteIp = String((req && req.socket && req.socket.remoteAddress) || '').trim()
                const isLoopback = !remoteIp || remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1'
                const 站点 = 取请求头值(req, 'sec-fetch-site').trim().toLowerCase()
                if (isLoopback && (站点 === 'none' || 站点 === 'same-origin')) {
                  auth = { ok: true, status: 200, by: 'local-console-shell', reason: '' }
                }
              }
              // 经票据兑换得到的 HttpOnly + SameSite=Strict 会话 Cookie；
              // 仅在 checkAdminHttpAccess 已通过 method / 同源 Origin / sec-fetch-site / content-type 校验、
              // 只因缺少令牌返回 token-required 时放行，绝不覆盖任何校验失败。
              // 控制台会话（dsh_wxbridge_admin）可访问全部管理读写路由；工作台会话（dsh_wxbridge_wb）仅限工作台相关路径。
              if (
                !auth.ok
                && auth.by === 'token-required'
              ) {
                if (控制台会话有效(req)) {
                  auth = { ok: true, status: 200, by: 'console-session', reason: '' }
                } else if (是工作台会话路由(相对路径) && 工作台会话有效(req)) {
                  auth = { ok: true, status: 200, by: 'workbench-session', reason: '' }
                }
              }
              if (!auth.ok) {
                if (res && typeof res.statusCode === 'number') res.statusCode = auth.status || 403
                return 回(res, { ok: false, 说: auth.reason || '未授权的管理请求' })
              }
            }
            await handler(req, res)
          } catch (error) {
            const 状态 = Number(error && (error.status || error.statusCode))
            if (Number.isFinite(状态) && 状态 >= 100 && 状态 <= 599) {
              if (res && typeof res.statusCode === 'number') res.statusCode = 状态
            }
            回(res, { ok: false, 说: String((error && error.message) || error) })
          }
        },
      }),
    )

  // 本地 Streamable HTTP MCP：不登记到管理写/读路由 —— 桥自身做 loopback + Bearer 恒定时间鉴权。
  路线(`${路由前缀}/agy/mcp`, async (req, res) => {
    await agyMcpBridge.handleHttpRequest(req, res)
  })

  // ---------- #5 桥接实时健康快照 / 仪表盘 ----------

  let 桥接心跳 = null
  const 待发桥接指令 = []
  const 入队桥接指令 = (action, payload = {}) => {
    const 动 = String(action || '').trim()
    if (!动) return
    // 同 action 以最新载荷为准（Last-Write-Wins）：日志级别 / 限时 DEBUG 这类带 payload 的指令
    // 不能因为队列里已有一条同名指令就被静默丢弃，否则 Python 侧会永远停在旧策略上。
    const 新条 = { action: 动, payload, at: Date.now() }
    const 已存在 = 待发桥接指令.findIndex((x) => x && x.action === 动)
    if (已存在 >= 0) 待发桥接指令[已存在] = 新条
    else 待发桥接指令.push(新条)
    if (待发桥接指令.length > 20) 待发桥接指令.splice(0, 待发桥接指令.length - 20)
  }
  const 取出桥接指令 = () => {
    if (!待发桥接指令.length) return []
    return 待发桥接指令.splice(0, 待发桥接指令.length)
  }
  let 心跳上次记账 = 0
  let 心跳上次摘要 = ''

  const 取布尔值 = (...值们) => {
    for (const v of 值们) {
      if (v === true || v === false) return v
      if (v === 1 || v === 0) return v === 1
      if (typeof v === 'string') {
        const s = v.trim().toLowerCase()
        if (['true', '1', '在线', '活着', 'ok', 'up'].includes(s)) return true
        if (['false', '0', '离线', '挂了', 'down', 'die'].includes(s)) return false
      }
    }
    return null
  }

  const 取数列 = (v) => {
    if (Array.isArray(v)) return v.slice(0, 30)
    if (v == null || v === '') return []
    if (typeof v === 'object') return [v]
    return [String(v)]
  }

  const 取数值 = (...值们) => {
    for (const v of 值们) {
      const n = Number(v)
      if (Number.isFinite(n)) return n
    }
    return 0
  }

  const 健康快照 = (配置, 标题表, 快照 = null) => {
    const 心跳 = rt.桥接心跳
    const 老 = 心跳 ? Math.max(0, Date.now() - Number(心跳.收到时间 || 0)) : Infinity
    // 超过 2 分钟没上报就当「状态未知」，别拿一份旧快照一直亮绿灯。
    const 新鲜 = Boolean(心跳 && 老 < 120000)
    const 人物卡表 = (快照 && 快照.人物卡) || 读人物卡()
    const 提醒列表 = Array.isArray(快照 && 快照.提醒列表) ? 快照.提醒列表 : 读提醒表()
    return {
      微信在线: 新鲜
        ? 取布尔值(心跳.微信在线, 心跳.微信状态, 心跳.wechatOnline, 心跳.wechat_online)
        : rt.桥进程
          ? null
          : false,
      UIA存活: 新鲜
        ? 取布尔值(心跳.UIA存活, 心跳.uia存活, 心跳.uiaAlive, 心跳.uiaHealthy, 心跳.uia_healthy, 心跳.UIA)
        : null,
      熔断秒: 新鲜 ? 取数值(心跳.熔断秒, 心跳.熔断剩余秒, 心跳.circuitSeconds, 心跳.uiaBrokenSec, 心跳.uia_broken_sec) : 0,
      独立子窗: 新鲜 ? 取数列(心跳.独立子窗 || 心跳.子窗列表 || 心跳.popoutWindows || 心跳.popout_windows || 心跳.windows) : [],
      最近拦截: 新鲜 ? 取数列(心跳.最近拦截 || 心跳.拦截记录 || 心跳.recentBlocks || 心跳.recent_blocks || 心跳.blocked) : [],
      磁盘清理: 新鲜 ? 心跳.磁盘清理 || 心跳.清理统计 || 心跳.lastCleanup || 心跳.last_cleanup || null : null,
      主窗口坐标: 新鲜 ? 心跳.主窗口坐标 || 心跳.main_window_rect || null : null,
      上报新鲜: 新鲜,
      上报于: 心跳 ? Number(心跳.收到时间 || 0) : 0,
      上报距秒: 心跳 ? Math.round(老 / 1000) : 0,
      桥接上报: 心跳,
      队列积压: outbox.length,
      看图缓存条数: 看图缓存条数(),
      膨胀会话: 膨胀会话列(标题表, 配置),
      最近报错: rt.最近模型报错 && Date.now() - Number(rt.最近模型报错.at || 0) < 30 * 60_000 ? rt.最近模型报错 : null,
      人物卡数量: Object.keys(人物卡表).length,
      待触发提醒数: 提醒列表.filter((x) => x.status === 'pending').length,
      桥接运行中: Boolean(rt.桥进程),
      长轮询秒: 配置.长轮询秒,
    }
  }

  const 表情图库缓存TTL = 60_000
  let 表情图库缓存 = []
  let 表情图库缓存于 = 0
  let 表情图库扫描单飞 = null
  const 触发表情图库后台扫描 = () => {
    if (表情图库扫描单飞) return 表情图库扫描单飞
    表情图库扫描单飞 = new Promise((resolve) => {
      setImmediate(() => {
        try {
          const 结果 = 本地扫描全量表情图库()
          const packs = Array.isArray(结果 && 结果.packs)
            ? 结果.packs
            : (Array.isArray(结果) ? 结果 : [])
          表情图库缓存 = packs
          表情图库缓存于 = Date.now()
          resolve(packs)
        } catch (error) {
          表情图库缓存于 = Date.now()
          resolve(表情图库缓存)
        } finally {
          表情图库扫描单飞 = null
        }
      })
    })
    return 表情图库扫描单飞
  }
  const 取表情图库列表 = async () => {
    const 已知 = rt.已知表情图库列表
    if (Array.isArray(已知) && 已知.length) {
      表情图库缓存 = 已知
      表情图库缓存于 = Date.now()
      return 已知
    }
    const 现在 = Date.now()
    if (Array.isArray(表情图库缓存) && 表情图库缓存.length && 现在 - 表情图库缓存于 < 表情图库缓存TTL) {
      return 表情图库缓存
    }
    if (表情图库缓存于 === 0 || 现在 - 表情图库缓存于 >= 表情图库缓存TTL) {
      void 触发表情图库后台扫描()
    }
    return Array.isArray(表情图库缓存) ? 表情图库缓存 : []
  }

  const 概况 = async (options = {}) => {
    const 配置 = 读配置()
    // OPT-2-05：?lite=1 只回设置页首屏必需的最小快照，跳过模型目录、图库扫描、全量人物卡/工作区/提醒。
    const 轻量 = options === true || options.lite === true || String(options && options.lite != null ? options.lite : '') === '1'
    const 省日志 = Boolean(options && typeof options === 'object' && (
      options.noLogs === true || options.noLogs === 1 || String(options.noLogs) === '1'
    ))
    const 轻量健康快照 = { 人物卡: {}, 提醒列表: [] }
    if (轻量) {
      const 默认人设态 = 配置.默认会话
        ? 取会话人设信息(配置.默认会话, 配置)
        : { workspaceId: '', bucketId: '', persona: null, isolated: false }
      let 轻量origin = ''
      try {
        轻量origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '')
      } catch (error) {}
      const 绑定情况轻 = (配置.绑定 || []).map((b) => {
        const 态 = 取会话人设信息(b.会话, 配置)
        return {
          ...b,
          人设Id: 态.persona ? 态.persona.id : '',
          人设名: 态.persona ? 态.persona.name : '',
          记忆桶: 态.bucketId || '',
        }
      })
      const 人设点名映射 = buildChatMentionMap({
        bindings: 绑定情况轻,
        defaultPersona: 默认人设态.persona || null,
        personas: 配置.人设列表,
        enableMasterAutoSwitch: 配置.主人点名自动切人设 !== false,
      })
      return {
        ok: true,
        版本: 插件版本,
        配置: { ...配置, 令牌: 配置.令牌 ? '（已设）' : '' },
        人设点名映射,
        默认会话工作区Id: 默认人设态.workspaceId || '',
        默认会话人设: 默认人设态.persona || null,
        DSH地址: 轻量origin,
        桥接: 桥状态(),
        健康: 健康快照(配置, new Map(), 轻量健康快照),
        偷图概览: (() => {
          const 偷库 = 读偷图库() || {}
          return { pendingCount: Array.isArray(偷库.pending) ? 偷库.pending.length : 0 }
        })(),
        日志摘要: 取日志摘要(),
      }
    }
    const 清单 = 会话清单()
    const 标题表 = new Map(清单.map((x) => [会话键(x.id), x.标题 || ('…' + String(x.id).slice(-8))]))
    let origin = ''
    try {
      origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '')
    } catch (error) {}
    const 请求时刻 = Date.now()
    const 请求人物卡缓存 = new Map()
    const 请求人物卡 = (桶 = '') => {
      const 键 = String(桶 || '')
      if (请求人物卡缓存.has(键)) return 请求人物卡缓存.get(键)
      const 表 = 读人物卡(键)
      请求人物卡缓存.set(键, 表)
      return 表
    }
    const 默认人物卡 = 请求人物卡('')
    const 请求提醒表 = 读提醒表(请求时刻)
    const 健康 = 健康快照(配置, 标题表, { 人物卡: 默认人物卡, 提醒列表: 请求提醒表 })
    const 宿主模型 = await listHostLlmCatalog(ctx)
    const 宿主看图就绪 = 配置.视觉走宿主账号 !== false && Boolean(宿主模型 && 宿主模型.available) && 宿主看图可用()
    // 能力体检：把工作区人设、视觉通道、语音、表情库与 B 站工具汇总成 6 项。
    const 体检工作区 = 找微信工作区(配置)
    const 体检Agents = 工作区Agents信息(体检工作区 && 体检工作区.path)
    const 体检B站 = 探测能力体检B站工具(配置, 清单)
    const 语音听写 = 探测语音听写状态(配置)
    const 能力体检 = {
      ...evaluateBridgeCapabilities({
        hasMaster: Array.isArray(配置.主人) && 配置.主人.length > 0,
        hasBindings: Array.isArray(配置.绑定) && 配置.绑定.length > 0,
        hasHostLlm: 宿主看图就绪,
        hasAgentsMd: 体检Agents.exists,
        agentsMdLength: 体检Agents.length,
        basePromptEnabled: 配置.内置聊天基座 !== false,
        voiceEnabled: 配置.语音转文字 === true,
        voiceReady: 语音听写.ready,
        voiceReason: 语音听写.reason,
        memeCount: Array.isArray(rt.表情表) ? rt.表情表.length : 0,
        biliTool: 体检B站,
        biliNativeEnabled: 配置.B站内置看片 !== false,
      }),
      wsPath: (体检工作区 && 体检工作区.path) || '',
      wsTitle: (体检工作区 && 体检工作区.title) || '',
      canCreateAgents: Boolean(体检工作区 && 体检工作区.path && existsSync(体检工作区.path)),
      hasAgentsMd: 体检Agents.exists,
      agentsMdLength: 体检Agents.length,
    }
    const 全部工作区 = 工作区列表().map((w) => {
      const ag = 工作区Agents信息(w.path)
      return { ...w, hasAgentsMd: ag.exists, agentsMdLength: ag.length }
    })
    const 工作区名表 = new Map(全部工作区.map((w) => [w.id, w.title || w.path || w.id]))
    const 默认人设态 = 配置.默认会话 ? 取会话人设信息(配置.默认会话, 配置) : { workspaceId: '', bucketId: '', persona: null, isolated: false }
    const nowProfileTs = Date.now()
    const 丰富人物卡表 = (raw) => {
      const enriched = {}
      for (const [k, p] of Object.entries(raw || {})) {
        enriched[k] = { ...p, effectiveMood: resolveProfileMood(p, nowProfileTs) }
      }
      return enriched
    }
    const 分桶人物卡 = {}
    const 人设记忆桶 = 列出活跃记忆桶(配置).map((b) => {
      const rich = 丰富人物卡表(请求人物卡(b.id))
      分桶人物卡[b.id] = rich
      return { ...b, count: Object.keys(rich).length }
    })
    const 绑定情况 = (配置.绑定 || []).map((b) => {
      const 态 = 取会话人设信息(b.会话, 配置)
      return {
        ...b,
        会话标题: 标题表.get(会话键(b.会话)) || '',
        活着: 清单.some((x) => 会话键(x.id) === 会话键(b.会话)),
        工作区Id: 态.workspaceId || '',
        工作区名: 工作区名表.get(态.workspaceId || '') || '',
        人设Id: 态.persona ? 态.persona.id : '',
        人设名: 态.persona ? 态.persona.name : '',
        记忆桶: 态.bucketId || '',
      }
    })
    const 人设点名映射 = buildChatMentionMap({
      bindings: 绑定情况,
      defaultPersona: 默认人设态.persona || null,
      personas: 配置.人设列表,
      enableMasterAutoSwitch: 配置.主人点名自动切人设 !== false,
    })
    const 桥接数据 = 桥状态()
    let 桥接最终 = 桥接数据
    if (省日志 && 桥接最终 && typeof 桥接最终 === 'object') {
      const 副本 = { ...桥接最终 }
      delete 副本.进程日志
      桥接最终 = 副本
    }
    const 结果 = {
      ok: true,
      版本: 插件版本,
      能力体检,
      宿主模型,
      反重力: {
        ...反重力运行器.getSnapshot(配置),
        acp: agyAcpPool.getStatus(),
      },
      配置: {
        ...配置,
        令牌: 配置.令牌 ? '（已设）' : '',
      },
      配置文件,
      DSH地址: origin,
      活着的会话: 清单,
      工作区列表: 全部工作区,
      默认会话工作区Id: 默认人设态.workspaceId || '',
      默认会话工作区名: 工作区名表.get(默认人设态.workspaceId || '') || '',
      默认会话人设: 默认人设态.persona || null,
      绑定情况,
      人设点名映射,
      表情图库列表: await 取表情图库列表(),
      最近聊天: 最近聊天列(),
      待发队列: outbox.length,
      膨胀会话: 健康.膨胀会话,
      健康,
      桥接: 桥接最终,
      画图: drawManager.getStatus(),
      视频配额: 今日视频配额概览(配置),
      人物卡: 分桶人物卡[''] || 丰富人物卡表(默认人物卡),
      人设记忆桶,
      分桶人物卡,
      提醒列表: (() => {
        const nowTs = 请求时刻
        return 请求提醒表
          .filter((x) => x.status === 'pending')
          .map((x) => ({ ...x, dueLabel: formatReminderTime(x.dueAt, nowTs) }))
      })(),
      偷图概览: (() => {
        const 偷库 = 读偷图库()
        return {
          ...summarizeStolenStickers(偷库),
          dailyLimit: Number(配置.偷图每日上限) || 0,
          mode: String(配置.偷图模式 || 'auto'),
        }
      })(),
      用量: 读用量(),
      日志摘要: 取日志摘要(),
    }
    if (!省日志) 结果.日志 = 日志
    return 结果
  }

  // —— 桥接用 ——
  路线(`${路由前缀}/receive`, async (req, res) => {
    if (桥接守卫(req, res)) return
    const 开始时刻 = Date.now()
    const 来 = await 读体(req)
    const 头Trace = String((req && req.headers && (req.headers['x-trace-id'] || req.headers['X-Trace-Id'])) || '').trim()
    const 来对象 = 来 && typeof 来 === 'object' ? 来 : {}
    const traceId = String(来对象.traceId || 来对象.trace_id || 头Trace || '').trim()
    if (!查令牌(req, 来)) {
      记运行日志('warn', 'http', '入站请求令牌不对', {
        traceId,
        event: 'http.receive',
        fields: { traceId, ok: false, costMs: Date.now() - 开始时刻 },
      })
      return 拒令牌(res)
    }
    if (traceId && 来 && typeof 来 === 'object' && !来.traceId) 来.traceId = traceId
    const 来微信名 = sanitizeLoneSurrogates(String((来 && (来.selfNick || 来.self_nick)) || '').replace(/\s+/g, ' ').trim()).slice(0, 40)
    if (来微信名) rt.当前本机微信名 = 来微信名
    const 结果 = await 转入消息(来)
    const 耗时 = Date.now() - 开始时刻
    const 有效Trace = traceId || String((结果 && (结果.traceId || 结果.trace_id)) || '')
    const msgId = String(来对象.msgId || 来对象.msg_id || '').trim()
    const batchId = String(来对象.batchId || '').trim()
    const chat = String(来对象.chat || 来对象.chatId || '').trim()
    记运行日志('debug', 'http', `入站请求处理完成（${chat || '未知聊天'}）`, {
      traceId: 有效Trace,
      event: 'http.receive',
      costMs: 耗时,
      fields: {
        traceId: 有效Trace,
        msgId,
        batchId,
        chat,
        ok: Boolean(结果 && 结果.ok !== false),
        costMs: 耗时,
      },
    })
    return 回(res, 结果)
  })

  // 落盘即异步预热看图：不阻塞 Python 桥，提前把群批里的表情包/图片看完写进缓存，
  // 等攒批结束进 /receive 时毫秒级命中（未看完也直接单飞复用，不重复调模型）。
  路线(`${路由前缀}/vision-prewarm`, async (req, res) => {
    if (桥接守卫(req, res)) return
    const 开始时刻 = Date.now()
    const 来 = await 读体(req)
    const 头Trace = String((req && req.headers && (req.headers['x-trace-id'] || req.headers['X-Trace-Id'])) || '').trim()
    const traceId = String((来 && (来.traceId || 来.trace_id)) || 头Trace || '').trim()
    if (!查令牌(req, 来)) return 拒令牌(res)
    const 当前配置 = 读配置()
    if (当前配置.总开关 === false || 当前配置.看图 === false) {
      记运行日志('debug', 'http', '预热看图已跳过（总开关或看图关闭）', {
        traceId,
        event: 'http.prewarm',
        fields: { traceId, accepted: 0, skipped: true, costMs: Date.now() - 开始时刻 },
      })
      return 回(res, { ok: true, accepted: 0, skipped: true })
    }
    const 入站根 = join(目录, 'wechat-inbound')
    const 原图类型 = String((来 && (来.类型 || 来.图片类型)) || '图片').trim()
    const 类型 = 原图类型.includes('表情')
      ? '表情包'
      : (/文档|PDF/i.test(原图类型) ? '文档扫描页' : '图片')
    const 候选们 = normalizeInboundMediaItems({
      ...(来 && typeof 来 === 'object' ? 来 : {}),
      图片类型: 原图类型,
      类型: 原图类型,
    })
    const 合法项 = []
    const 合法路径集 = new Set()
    for (const item of 候选们) {
      if (合法项.length >= 3) break
      const raw = item && item.path
      if (!raw) continue
      try {
        if (!existsSync(raw)) continue
        const real = realpathSync(raw)
        if (!isStickerPathAllowed(real, [入站根])) continue
        const st = statSync(real)
        if (!st.isFile() || st.size <= 0 || st.size > 20 * 1024 * 1024) continue
        if (合法路径集.has(real)) continue
        合法路径集.add(real)
        合法项.push({ path: real, wxKind: item.wxKind || 'image' })
      } catch (error) {}
    }
    if (!合法项.length) {
      记运行日志('debug', 'http', '预热看图无合法图片', {
        traceId,
        event: 'http.prewarm',
        fields: { traceId, accepted: 0, skipped: false, costMs: Date.now() - 开始时刻 },
      })
      return 回(res, { ok: true, accepted: 0 })
    }
    回(res, { ok: true, accepted: 合法项.length })
    记运行日志('debug', 'http', `预热看图已受理 ${合法项.length} 张`, {
      traceId,
      event: 'http.prewarm',
      fields: { traceId, accepted: 合法项.length, skipped: false, costMs: Date.now() - 开始时刻 },
    })
    void 预热图片们(合法项, 类型, 当前配置, 记账, { ...(宿主看图选项(当前配置) || {}), traceId }).catch(() => {})
  })

  路线(`${路由前缀}/outbox`, async (req, res) => {
    if (桥接守卫(req, res)) return
    if (!查令牌(req, null)) return 拒令牌(res)

    // ?wait=<秒> 长轮询：0 / 不传 = 老行为，立刻返回；最大 25 秒。
    let 等待 = 0
    try {
      const u = new URL(String(req.url || ''), 'http://127.0.0.1')
      const 原 = Number(u.searchParams.get('wait'))
      if (Number.isFinite(原) && 原 > 0) 等待 = Math.min(25, 原)
    } catch (error) {}
    清过期队列()

    const 立即回 = () => {
      const { 给, 反馈 } = 收可发出站()
      记交付(给)
      if (给.length) 排落盘()
      回(res, { ok: true, 条数: 给.length, 消息: 给, 反馈 })
    }

    if (等待 <= 0 || 有可发出站()) return 立即回()
    // 没有可发的就挂起，等 压队列 / 推反馈 / 15 秒重试到点 / 超时。
    return 挂起出站(res, 等待)
  })

  /** 在「最近交付」里认领这次 ack 对应哪一条（纯逻辑见 matchDeliveryRecord）。 */
  const 找交付项 = (来) => {
    const 中 = matchDeliveryRecord(交付记录, 来)
    if (中) 中.acked = true
    return 中 ? 中.项 : null
  }

  路线(`${路由前缀}/outbox/ack`, async (req, res) => {
    if (桥接守卫(req, res)) return
    const 原始 = await 读体(req)
    const 来 = 原始 && typeof 原始 === 'object' ? 原始 : {}
    if (!查令牌(req, 来)) return 拒令牌(res)
    const ack时刻 = Date.now()
    // 只有显式 ok === true 才算成功：空 body {} 绝不能再被当成「发成功了」。
    const 成 = ackSucceeded(来)
    const 已认领项 = 找交付项(来)
    let 取消数 = 0
    let 重试结果 = null

    if (成 && 来 && 来.batchId) {
      // 真发出去了才算「小鲸鱼实际发言」；桥接也会在收到 ack 时自己记一次，双保险。
      推反馈({ type: '发言', chat: 来.chat || '', batchId: 来.batchId, continueChat: Boolean(已认领项 && 已认领项.continueChat) })
    }

    if (!成 && 已认领项) {
      // ① 先把同一批还没发出去的拆条取消，避免对方收到半截话。
      const 组 = String(已认领项.groupId || (来 && 来.groupId) || '').trim()
      if (组) {
        const { kept, cancelled } = cancelGroupTail(outbox, 组)
        if (cancelled.length) {
          取消数 = cancelled.length
          outbox.length = 0
          outbox.push(...kept)
          记账(`发送失败：取消同批后续 ${cancelled.length} 条（groupId=${掐短(组, 20)}）`)
        }
      }
      // ② 私聊再给一次机会：15 秒后重试；群聊 / 超次 / 过期都由纯函数判 null。
      const 重试 = planRetryOnFailure(已认领项, Date.now())
      if (重试) {
        重试结果 = 重试
        outbox.push(重试)
        裁剪出站队列(50)
        记账(`私聊发送失败，${Math.round((重试.nextTryAt - Date.now()) / 1000)} 秒后重试（第 ${重试.attempt}/${重试.maxRetry} 次）`)
      }
      排落盘()
    }
    if (已认领项) 唤醒出站等待者()

    记账(成 ? `微信发送成功（${来.chat || '?'}）` : `微信发送失败（${来.chat || '?'}）：${掐短(来.说 || '原因不明', 80)}`)
    const traceId = String(来.traceId || (已认领项 && 已认领项.traceId) || '').trim()
    const outboxId = String(来.id || (已认领项 && 已认领项.id) || '').trim()
    const groupId = String(来.groupId || (已认领项 && 已认领项.groupId) || '').trim()
    const chat = String(来.chat || (已认领项 && 已认领项.chat) || '').trim()
    if (typeof rt.标记提醒状态 === 'function') {
      try {
        const 提醒Id = String((来 && 来.reminderId) || (已认领项 && 已认领项.reminderId) || '').trim()
        if (提醒Id || outboxId) {
          rt.标记提醒状态({
            reminderId: 提醒Id,
            outboxId,
            status: 成 ? 'sent' : 'failed',
            nowMs: ack时刻,
            reason: 成 ? 'ack_ok' : 'ack_failed',
            alert: !成,
            detail: 成 ? '' : String((来 && 来.说) || '原因不明'),
          })
        }
      } catch (error) {}
    }
    const sendMode = String(来.sendMode || '').trim()
    const 原始发送耗时 = Number(来.sendCostMs != null ? 来.sendCostMs : (来.uiaCostMs != null ? 来.uiaCostMs : 0))
    const uiaCostMs = Number.isFinite(原始发送耗时) && 原始发送耗时 > 0 ? Math.round(原始发送耗时) : 0
    const 延迟次数 = Number(来.deferCount)
    const deferCount = Number.isFinite(延迟次数) && 延迟次数 > 0 ? Math.floor(延迟次数) : 0
    const deferReason = String(来.deferReason || '').trim()
    const 认领记录 = 已认领项 ? 交付记录.find((r) => r && r.项 === 已认领项) : null
    const 入队时刻 = Number(已认领项 && 已认领项.at) || 0
    const 交付时刻 = Number(认领记录 && 认领记录.at) || ack时刻
    const queueWaitMs = 入队时刻 > 0 ? Math.max(0, Math.round(交付时刻 - 入队时刻)) : 0
    const receivedAtMs = Number(来.receivedAtMs || (已认领项 && 已认领项.receivedAtMs)) || 0
    const e2eMs = receivedAtMs > 0
      ? Math.max(0, Math.round(ack时刻 - receivedAtMs))
      : (queueWaitMs + uiaCostMs)
    const ack级别 = 成 ? 'info' : (重试结果 ? 'warn' : 'error')
    const ack消息 = 成
      ? '微信发送成功'
      : (重试结果 ? '微信发送失败，已安排重试' : '微信发送失败，已彻底失败')
    记运行日志(ack级别, 'outbox', ack消息, {
      traceId,
      event: 'outbox.ack',
      fields: {
        traceId,
        outboxId,
        groupId,
        chat,
        ok: 成,
        sendMode,
        queueWaitMs,
        uiaCostMs,
        e2eMs,
        attempt: Number(已认领项 && 已认领项.attempt) || 0,
        cancelledTail: 取消数,
        deferCount,
        deferReason,
        ...(成 ? {} : { err: 掐短(String((来 && 来.说) || '原因不明'), 160) }),
      },
    })
    return 回(res, { ok: true })
  })

  // —— 设置页用 ——
  路线(`${路由前缀}/state`, async (req, res) => {
    await 读体(req)
    let 轻量 = false
    let 无日志 = false
    try {
      const u = new URL(String((req && req.url) || ''), 'http://localhost')
      轻量 = u.searchParams.get('lite') === '1'
      无日志 = u.searchParams.get('noLogs') === '1'
    } catch (error) {}
    const 结果 = 无日志
      ? await 概况({ lite: 轻量, noLogs: true })
      : await 概况({ lite: 轻量 })
    return 回(res, 结果)
  })

  // —— 一键写入 AGENTS.md 人设模板（绝不覆盖已有非空文件）——
  路线(`${路由前缀}/ensure-agents`, async (req, res) => {
    const 来 = await 读体(req)
    const 指定工作区Id = String((来 && (来.workspaceId || 来.工作区Id)) || '').trim()
    const 工作区 = 指定工作区Id
      ? 工作区列表().find((w) => w.id === 指定工作区Id) || null
      : 找微信工作区()
    const wsPath = 工作区 && 工作区.path ? String(工作区.path) : ''
    if (!wsPath) return 回(res, { ok: false, 说: '未找到绑定的工作区目录' })
    const targetPath = join(wsPath, 'AGENTS.md')

    let 旧文本 = ''
    try {
      if (existsSync(targetPath)) 旧文本 = readFileSync(targetPath, 'utf8')
    } catch (error) {}
    if (String(旧文本 || '').trim()) {
      return 回(res, { ok: true, created: false, path: targetPath, 说: '工作区已存在 AGENTS.md，未覆盖' })
    }

    let 模板 = ''
    try {
      模板 = readFileSync(join(插件根, 'AGENTS.template.md'), 'utf8')
    } catch (error) {
      return 回(res, { ok: false, 说: '插件目录里缺少 AGENTS.template.md' })
    }

    try {
      mkdirSync(wsPath, { recursive: true })
      writeFileSync(targetPath, 模板, 'utf8')
    } catch (error) {
      return 回(res, { ok: false, 说: `写入 AGENTS.md 失败：${String((error && error.message) || error)}` })
    }
    清Agents缓存(targetPath)
    记账(`已在微信工作区生成 AGENTS.md 模板：${targetPath}`)
    return 回(res, { ok: true, created: true, path: targetPath, 说: '已在微信工作区生成 AGENTS.md 模板' })
  })

  // —— 每日大事件记忆：列表 / 手动整理 / 删除某天 ——
  路线(`${路由前缀}/digests`, async (req, res) => {
    const 来 = await 读体(req)
    const 动 = String((来 && (来.action || 来.动作)) || 'list').trim().toLowerCase()

    if (动 === 'list' || 动 === '' || 动 === 'all') {
      return 回(res, { ok: true, groups: 列出群大事件(), state: 读大事件状态() })
    }

    if (动 === 'run') {
      const 结果 = await 执行大事件总结({
        force: Boolean(来.force),
        days: Math.min(7, Number(来.days) || 5),
        onlyDate: String((来 && 来.date) || '').trim(),
        onlyGroup: String((来 && 来.group) || '').trim(),
        source: '手动',
        sendOwnerReport: false,
      })
      return 回(res, {
        ...结果,
        ok: 结果.ok !== false,
        groups: 列出群大事件(),
        state: 读大事件状态(),
      })
    }

    if (动 === 'delete_date' || 动 === 'delete' || 动 === 'remove') {
      const 原始群 = String((来 && 来.group) || '')
      const 原始传键 = String((来 && 来.fileKey) || '')
      const 群 = 原始群.trim()
      const 传键 = 原始传键.trim()
      const 日 = String((来 && 来.date) || '').trim()
      if (!群 && !传键) return 回(res, { ok: false, 说: '缺群名' })
      const 名称不合法 = (s) => {
        if (!s) return false
        if (s === '.' || s === '..' || s.includes('..')) return true
        if (/[\\/:\u0000-\u001f*?"<>|]/.test(s)) return true
        if (isWindowsUnsafeFileName(s)) return true
        return false
      }
      for (const s of [原始传键, 原始群, 传键, 群]) {
        if (名称不合法(s)) {
          return 回(res, { ok: false, 说: '群名或 fileKey 不合法，拒绝路径穿越或非法文件名' })
        }
      }
      const 日匹配 = 日.match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!日匹配) return 回(res, { ok: false, 说: '日期要写成 YYYY-MM-DD' })
      const 年 = Number(日匹配[1])
      const 月 = Number(日匹配[2])
      const 号 = Number(日匹配[3])
      const 校验日 = new Date(年, 月 - 1, 号)
      if (校验日.getFullYear() !== 年 || 校验日.getMonth() !== 月 - 1 || 校验日.getDate() !== 号) {
        return 回(res, { ok: false, 说: '日期不存在' })
      }

      const 记忆根绝对 = resolve(大事件记忆根())
      const 物理名 = 传键 || 安全群名文件(群)
      if (!物理名 || 名称不合法(物理名)) {
        return 回(res, { ok: false, 说: '群名或 fileKey 不合法，拒绝路径穿越或非法文件名' })
      }
      const 候选文件 = resolve(记忆根绝对, `${物理名}.md`)
      const 文件 = 候选文件
      const 根前缀 = 归一比较路径(记忆根绝对 + sep)
      if (!归一比较路径(文件).startsWith(根前缀)) {
        return 回(res, { ok: false, 说: '群名不合法，拒绝路径穿越' })
      }
      if (!existsSync(文件)) {
        return 回(res, { ok: true, 说: `「${群}」还没有大事件记忆`, groups: 列出群大事件(), state: 读大事件状态() })
      }
      let 旧文本 = ''
      try {
        旧文本 = readFileSync(文件, 'utf8')
      } catch (error) {
        return 回(res, { ok: false, 说: `读不到「${群}」的大事件记忆` })
      }
      const 解析 = parseGroupMemoryMarkdown(旧文本)
      const 有这段 = 解析.sections.some((s) => s.date === 日)
      // 用空 items 触发 merge 的「删除这一天」语义；keepDays 放大，删除操作不顺手裁历史。
      const 新文本 = mergeGroupMemoryMarkdown(旧文本, 群, 日, [], 3650)
      if (!安全写文本(文件, 新文本)) return 回(res, { ok: false, 说: '写盘失败' })
      记账(`大事件记忆删除：${群} · ${日}`)
      return 回(res, {
        ok: true,
        说: 有这段 ? `已删除「${群}」${日} 的大事件记忆` : `「${群}」本来就没有 ${日} 的记录`,
        groups: 列出群大事件(),
        state: 读大事件状态(),
      })
    }

    return 回(res, { ok: false, 说: `不认识的动作：${动 || '（空）'}` })
  })

  // —— 桥接实时健康上报（微信在线 / UIA / 子窗 / 拦截 / 磁盘清理）——
  路线(`${路由前缀}/heartbeat`, async (req, res) => {
    if (桥接守卫(req, res)) return
    const 来 = await 读体(req)
    if (!查令牌(req, 来)) return 拒令牌(res)
    if (!来 || typeof 来 !== 'object' || Array.isArray(来)) {
      return 回(res, { ok: false, 说: '心跳要是一个 JSON 对象' })
    }
    // 只留常用字段 + 原始快照；数组截断，别让一次上报把内存撑大。
    const 快照 = { ...来 }
    for (const k of ['独立子窗', '子窗列表', 'popoutWindows', 'popout_windows', '最近拦截', '拦截记录', 'recentBlocks', 'recent_blocks', 'windows', 'blocked']) {
      if (Array.isArray(快照[k])) 快照[k] = 快照[k].slice(0, 30)
    }
    rt.桥接心跳 = { ...快照, 收到时间: Date.now() }
    // 心跳日志降噪：状态变化立刻记，状态正常不变每 30 分钟记一条保活，避免冲空 80 条内存日志。
    const 微 = 取布尔值(来.微信在线, 来.微信状态, 来.wechatOnline, 来.wechat_online)
    const uia = 取布尔值(来.UIA存活, 来.uia存活, 来.uiaAlive, 来.uiaHealthy, 来.uia_healthy)
    const 熔断 = 取数值(来.熔断秒, 来.熔断剩余秒, 来.circuitSeconds, 来.uiaBrokenSec, 来.uia_broken_sec)
    const 摘要 =
      `微信 ${微 === true ? '在线' : 微 === false ? '离线' : '未知'}`
      + `｜UIA ${熔断 > 0 ? `熔断(${熔断}s)` : uia === true ? '正常' : uia === false ? '异常' : '未知'}`
    const 比较摘要 = `${微 === true ? '1' : 微 === false ? '0' : '?'}|${熔断 > 0 ? 'brk' : uia === true ? '1' : uia === false ? '0' : '?'}`
    const 现在时刻 = Date.now()
    if (shouldLogHeartbeat(心跳上次摘要, 比较摘要, 现在时刻, 心跳上次记账, 30 * 60_000)) {
      const 上次关键 = String(心跳上次摘要 || '')
      const 当前稳态 = 比较摘要 === '1|1'
      const 上次稳态 = 上次关键 === '1|1'
      const 心跳级别 = !当前稳态
        ? 'warn'
        : (!上次关键 || !上次稳态 ? 'info' : 'debug')
      心跳上次记账 = 现在时刻
      心跳上次摘要 = 比较摘要
      记运行日志(心跳级别, 'http', `桥接心跳：${摘要}`, {
        event: 'bridge.heartbeat',
        fields: {
          微信在线: 微,
          uiaAlive: uia,
          circuitSec: 熔断,
          costMs: 0,
        },
      })
    }
    return 回(res, { ok: true, 收到时间: rt.桥接心跳.收到时间, commands: 取出桥接指令(), 说: '心跳已收' })
  })

  // —— 运维日志查询 / 链路追踪 / 限时 DEBUG / 脱敏诊断包 ——
  路线(`${路由前缀}/logs/query`, async (req, res) => {
    await 读体(req)
    if (!rt.log || typeof rt.log.query !== 'function') {
      return 回(res, { ok: false, 说: '日志器尚未就绪' })
    }
    const 参 = 取查询参数(req)
    const 结果 = rt.log.query({
      source: String(参.get('source') || 'all').trim().toLowerCase() || 'all',
      scope: String(参.get('scope') || 'memory').trim().toLowerCase() === 'disk' ? 'disk' : 'memory',
      level: String(参.get('level') || 'ALL').trim().toUpperCase() || 'ALL',
      mod: String(参.get('mod') || '').trim(),
      traceId: String(参.get('traceId') || '').trim(),
      q: String(参.get('q') || '').trim(),
      sinceMs: Number(参.get('sinceMs') || 0) || 0,
      limit: Number(参.get('limit') || 150) || 150,
      cursor: String(参.get('cursor') || '').trim(),
    })
    return 回(res, 结果)
  })

  路线(`${路由前缀}/logs/trace`, async (req, res) => {
    await 读体(req)
    if (!rt.log || typeof rt.log.buildTraceTimeline !== 'function') {
      return 回(res, { ok: false, 说: '日志器尚未就绪' })
    }
    const 参 = 取查询参数(req)
    const traceId = String(参.get('traceId') || '').trim()
    return 回(res, rt.log.buildTraceTimeline(traceId))
  })

  路线(`${路由前缀}/logs/level`, async (req, res) => {
    const 来 = await 读体(req)
    const 体 = 来 && typeof 来 === 'object' ? 来 : {}
    if (!rt.log || typeof rt.log.setLevelPolicy !== 'function') {
      return 回(res, { ok: false, 说: '日志器尚未就绪' })
    }
    const 有级别 = 体.level !== undefined && 体.level !== null && String(体.level).trim() !== ''
    const 有调试 = 体.debugMinutes !== undefined && 体.debugMinutes !== null && String(体.debugMinutes).trim() !== ''
    if (!有级别 && !有调试) {
      return 回(res, { ok: false, 说: '请提供 level 或 debugMinutes' })
    }
    let 新级别 = ''
    if (有级别) {
      const 级 = String(体.level).trim().toUpperCase()
      if (!['DEBUG', 'INFO', 'WARN', 'ERROR'].includes(级)) {
        return 回(res, { ok: false, 说: '日志级别只能是 DEBUG / INFO / WARN / ERROR' })
      }
      新级别 = 级
    }
    let 调试分钟 = null
    if (有调试) {
      const 分钟 = Number(体.debugMinutes)
      if (!Number.isFinite(分钟) || 分钟 < 0 || 分钟 > 60) {
        return 回(res, { ok: false, 说: 'debugMinutes 需在 0~60 分钟之间' })
      }
      调试分钟 = Math.floor(分钟)
    }
    const 摘要初 = rt.log.setLevelPolicy({
      ...(新级别 ? { level: 新级别 } : {}),
      ...(调试分钟 !== null ? { debugMinutes: 调试分钟 } : {}),
    })
    const 配置当前 = 读配置()
    const 应保存 = Boolean(有级别 || 体.persist !== false)
    let 摘要 = 摘要初
    let 保存失败 = false
    if (应保存) {
      const 截止 = 调试分钟 !== null
        ? (调试分钟 === 0 ? 0 : (Number(摘要初 && 摘要初.debugUntilMs) > 0 ? Number(摘要初.debugUntilMs) : 0))
        : Number(配置当前 && 配置当前.调试模式截止) || 0
      const 新配置 = 归一化({
        ...配置当前,
        ...(新级别 ? { 日志级别: 新级别 } : {}),
        ...(调试分钟 !== null ? { 调试模式截止: 截止 } : {}),
      })
      if (!写配置(新配置)) 保存失败 = true
      try { 摘要 = rt.log.getSummary() } catch (error) { 摘要 = 摘要初 }
    }
    const 发级别 = 新级别
      || (摘要 && 摘要.configuredLevel)
      || (配置当前 && 配置当前.日志级别)
      || 'INFO'
    const 截止时间 = Number(摘要 && 摘要.debugUntilMs) || 0
    入队桥接指令('set_log_level', {
      level: 发级别,
      debugUntilMs: 截止时间,
      eventsEnabled: 配置当前.日志结构化事件 !== false,
    })
    const 提示 = 调试分钟 !== null && 调试分钟 > 0
      ? `已开启限时 DEBUG ${调试分钟} 分钟，到期自动回落 ${发级别}`
      : (调试分钟 === 0
        ? `已关闭限时 DEBUG，恢复常驻级别 ${发级别}`
        : `日志级别已设为 ${发级别}${保存失败 ? '（但配置写盘失败）' : ''}`)
    记运行日志('info', 'ops', '日志级别策略已更新', {
      event: 'log.policy',
      fields: {
        level: 发级别,
        debugUntilMs: 截止时间,
        effectiveLevel: 摘要 && 摘要.effectiveLevel,
        persist: 应保存 && !保存失败,
      },
    })
    return 回(res, {
      ok: !保存失败,
      日志摘要: 摘要,
      saved: 应保存 && !保存失败,
      说: 保存失败 ? `${提示}，但配置写盘失败` : 提示,
    })
  })

  路线(`${路由前缀}/diagnostics/bundle`, async (req, res) => {
    const 来 = await 读体(req)
    const 体 = 来 && typeof 来 === 'object' ? 来 : {}
    if (!rt.log || typeof rt.log.query !== 'function') {
      return 回(res, { ok: false, 说: '日志器尚未就绪' })
    }
    const 格式 = String(体.format || 'txt').trim().toLowerCase() === 'json' ? 'json' : 'txt'
    const 行数 = Math.max(50, Math.min(1000, Math.floor(Number(体.lines) || 300)))
    const sinceMinutes = Math.max(0, Math.min(1440, Math.floor(Number(体.sinceMinutes) || 0)))
    const sinceMs = Math.max(0, Math.floor(Number(体.sinceMs) || 0))
    const traceId = String(体.traceId || '').trim()
    // 诊断包始终强制脱敏聊天正文，忽略请求体里的 maskChatText:false。
    const maskChatText = true
    const 配置 = 读配置()
    let 概况数据 = null
    try { 概况数据 = await 概况({ noLogs: true }) } catch (error) { 概况数据 = null }
    const 诊断包 = buildDiagnosticBundle({
      logger: rt.log,
      config: 配置,
      health: (概况数据 && 概况数据.健康) || {},
      outbox,
      pluginVersion: 插件版本,
      lines: 行数,
      sinceMinutes,
      sinceMs,
      traceId,
      format: 格式,
      maskChatText,
    })
    return 回(res, {
      ...诊断包,
      说: 诊断包 && 诊断包.ok ? '脱敏诊断包已生成' : '诊断包生成失败',
    })
  })

  // —— 下发一次性桥接运维指令（例如一键重新泊车副屏 / 弹出缺失子窗）——
  路线(`${路由前缀}/bridge/command`, async (req, res) => {
    const 来 = await 读体(req)
    const 动 = String((来 && (来.action || 来.动作)) || '').trim()
    if (!['repark_popouts', 'ensure_popouts'].includes(动)) {
      return 回(res, { ok: false, 说: `不支持的桥接指令：${动 || '空'}` })
    }
    if (!rt.桥进程) return 回(res, { ok: false, 说: '桥接没在运行，启动后再试' })
    入队桥接指令(动, (来 && 来.payload) || {})
    记账(`已下发桥接指令：${动}（将在下一次心跳执行）`)
    const 提示 = 动 === 'ensure_popouts'
      ? '已下发弹出缺失子窗指令，桥接将在空闲时自动弹出并泊进副屏'
      : '已下发重新泊车副屏指令，桥接将在几秒内执行'
    return 回(res, { ok: true, 说: 提示 })
  })

  // —— 配置脱敏导出 & 白名单安全导入 ——
  路线(`${路由前缀}/config/export-safe`, async (req, res) => {
    await 读体(req)
    return 回(res, { ok: true, payload: sanitizeConfigForExport(读配置()) })
  })

  路线(`${路由前缀}/config/import-safe`, async (req, res) => {
    const 来 = await 读体(req)
    const 源 = 来 && typeof 来 === 'object' && 来.payload !== undefined ? 来.payload : 来
    const 旧 = 读配置()
    const r = mergeImportedSafeConfig(旧, 源)
    if (!r.ok) return 回(res, { ok: false, 说: r.reason || '导入失败' })
    const 新 = 归一化(r.merged)
    if (!写配置(新)) return 回(res, { ok: false, 说: '写入配置文件失败' })
    清能力体检B站缓存()
    群聊精简名单.clear()
    记账(`已安全导入 ${r.appliedKeys.length} 项策略配置（密钥/主人/绑定保持不变）`)
    return 回(res, {
      ...(await 概况()),
      appliedCount: r.appliedKeys.length,
      说: `已安全导入 ${r.appliedKeys.length} 项通用策略（密钥、主人身份与绑定已受保护未改动）`,
    })
  })

  // —— 反重力看图：实时额度刷新 ——
  路线(`${路由前缀}/agy/refresh`, async (req, res) => {
    await 读体(req)
    const 配置 = 读配置()
    const info = await 反重力运行器.refreshUsage(配置, { force: true })
    const 概况数据 = await 概况()
    return 回(res, {
      ...概况数据,
      ok: true,
      说: info && info.ok && info.target
        ? `反重力额度已刷新：${info.target.label} 5h ${info.target.fiveHourPct ?? '?'}% / 周 ${info.target.weeklyPct ?? '?'}%`
        : (info && info.reason) || '未能读取反重力额度（请确认已安装并登录 agy）',
    })
  })

  // —— 外人人物卡：查看 / 编辑 / 删除（设置页或工具维护）——
  路线(`${路由前缀}/profile`, async (req, res) => {
    const 原始 = await 读体(req)
    const 来 = 原始 && typeof 原始 === 'object' ? 原始 : {}
    const 动 = String((来 && (来.action || 来.动作)) || '').trim().toLowerCase()
    const 桶 = 规整记忆桶((来 && (来.bucketId ?? 来.personaId)) || '')
    const 表 = 读人物卡(桶)
    const 键 = String((来 && (来.wxid || 来.id || 来.who)) || '').trim()

    if (动 === 'clear_all_mood' || 动 === 'reset_all_affinity') {
      const 现在 = Date.now()
      let 变更数 = 0
      for (const [k, p] of Object.entries(表)) {
        const r = applyProfileMoodUpdate(p, { action: 'normal', reason: '主人一键消气', by: 'master', nowMs: 现在 })
        if (r.changed) {
          表[k] = r.profile
          变更数 += 1
        }
      }
      if (变更数 > 0 && !写人物卡(表, 桶)) return 回(res, { ok: false, 说: '写入人物卡文件失败' })
      画像注入记录.clear()
      记账(`已清空全部群友记仇/冷处理状态${桶 ? `（人设:${桶}）` : ''}（共恢复 ${变更数} 人）`)
      return 回(res, { ok: true, bucketId: 桶, 恢复人数: 变更数, 说: 变更数 ? `已帮小鲸鱼消气（共恢复 ${变更数} 人）` : '当前没人处于记仇或冷处理状态' })
    }

    if (动 === 'list' || 动 === 'all' || (!键 && 动 !== 'delete' && 动 !== 'remove')) {
      return 回(res, { ok: true, bucketId: 桶, 数量: Object.keys(表).length, 人物卡: 表 })
    }
    if (!键) return 回(res, { ok: false, 说: '缺 wxid（要看全部就给 action=list）' })

    if (动 === 'delete' || 动 === 'remove' || 动 === 'del') {
      if (!表[键]) return 回(res, { ok: false, 说: `没有「${键}」的人物卡` })
      const 新表 = { ...表 }
      delete 新表[键]
      写人物卡(新表, 桶)
      // 人物卡删了，待总结样本也一起清掉，别让下次同名 / 同 wxid 回来带着旧话成卡。
      清掉某人样本(键, 桶)
      记账(`人物卡删除${桶 ? `（人设:${桶}）` : ''}：${键}`)
      return 回(res, { ok: true, bucketId: 桶, 说: `删掉了「${键}」的人物卡`, 数量: Object.keys(新表).length })
    }

    if (动 === 'get' || 动 === 'view') {
      return 回(res, { ok: Boolean(表[键]), 人物卡: 表[键] || null, 说: 表[键] ? '' : '没有这张人物卡' })
    }

    if (动 === 'summarize' || 动 === 'refresh') {
      const r = await 异步总结人物卡(键, { force: true, bucketId: 桶 })
      return 回(res, r)
    }

    if (动 === 'set_mood') {
      const 现在 = Date.now()
      const 联系名 = String(来.name || (表[键] && 表[键].name) || '').trim()
      if (isAnonymousSpeakerKey(键, 联系名)) {
        return 回(res, { ok: false, 说: '匿名占位不支持设置情绪状态' })
      }
      const 目标档 = String(来.mood || 'normal').trim().toLowerCase()
      const 旧卡 = 表[键] || { name: 联系名 || 键, count: 0 }
      const r = applyProfileMoodUpdate(旧卡, {
        action: 目标档,
        reason: 来.reason,
        by: 'master',
        nowMs: 现在,
      })
      if (!r.ok) return 回(res, { ok: false, 说: r.reason || '设置情绪状态失败' })
      表[键] = { ...r.profile, name: 联系名 || r.profile.name || 键 }
      if (!写人物卡(表, 桶)) return 回(res, { ok: false, 说: '写入人物卡文件失败' })
      清联系人画像缓存(键, 表[键].name)
      const 标 = r.effective.mood === 'cold' ? '冷处理' : r.effective.mood === 'annoyed' ? '闹别扭' : '正常'
      const 说明 = `已将「${表[键].name || 键}」情绪状态设为「${标}」${r.effective.reason ? `（${r.effective.reason}）` : ''}`
      记账(`人物卡情绪更新：${说明}`)
      return 回(res, { ok: true, 人物卡: { ...表[键], effectiveMood: r.effective }, 说: 说明 })
    }

    // 默认 set / update：收 name / nickname / nicknames / nicknameLocked / tags / bio / note / count，手工编辑不会自动 +1。
    const 旧 = 表[键] || {}
    const 补 = {}
    if (来.name !== undefined) 补.name = 来.name
    if (来.nickname !== undefined) {
      补.nickname = 来.nickname
      补.nicknameSource = 'owner'
    }
    if (来.nicknames !== undefined) 补.nicknames = 来.nicknames
    if (来.nicknameLocked !== undefined) 补.nicknameLocked = Boolean(来.nicknameLocked)
    if (来.tags !== undefined) 补.tags = 来.tags
    if (来.bio !== undefined) 补.bio = 来.bio
    if (来.note !== undefined) 补.note = 来.note
    const 旧数 = Number(旧.count)
    补.count = Number.isFinite(Number(来.count))
      ? Math.max(0, Math.floor(Number(来.count)))
      : Number.isFinite(旧数) && 旧数 >= 0
        ? Math.floor(旧数)
        : 0
    const 新表 = upsertPersonProfile(表, 键, 补, Date.now())
    写人物卡(新表, 桶)
    // 手工改了卡（尤其称呼/外号）：下次会话自然重注入，别等到 20 轮 / 60 分钟节流点。
    画像注入记录.clear()
    const 新卡 = 新表[键]
    const 称段 = 新卡.nickname ? `，称呼 ${新卡.nickname}${新卡.nicknameLocked ? '(锁)' : ''}` : ''
    const 池段 = Array.isArray(新卡.nicknames) && 新卡.nicknames.length ? `，别名 ${新卡.nicknames.length} 条` : ''
    记账(`人物卡更新${桶 ? `（人设:${桶}）` : ''}：${键}（标签 ${新卡.tags.length} 条${称段}${池段}）`)
    return 回(res, { ok: true, bucketId: 桶, 人物卡: 新卡, 数量: Object.keys(新表).length })
  })

  // ---------- 微信轻提醒持久化存储（wechat-reminders.json）与 15s 定时触发 ----------

  路线(`${路由前缀}/reminders`, async (req, res) => {
    const now = Date.now()
    const all = 读提醒表(now)
    const pending = all.filter((x) => x.status === 'pending').map((x) => ({
      ...x,
      dueLabel: formatReminderTime(x.dueAt, now),
    }))
    const recent = all.filter((x) => x.status !== 'pending').slice(-10).reverse().map((x) => ({
      ...x,
      dueLabel: formatReminderTime(x.dueAt, now),
    }))
    return 回(res, { ok: true, pending, recent })
  })

  路线(`${路由前缀}/reminders/cancel`, async (req, res) => {
    const 来 = await 读体(req)
    const rid = String((来 && 来.id) || '').trim()
    if (!rid) return 回(res, { ok: false, 说: '缺少提醒 id' })
    const now = Date.now()
    const list = 读提醒表(now)
    const idx = list.findIndex((x) => x.id === rid && x.status === 'pending')
    if (idx < 0) return 回(res, { ok: false, 说: `未找到待触发的提醒 #${rid}` })
    const 更新 = list.map((x, i) => (i === idx ? { ...x, status: 'cancelled' } : x))
    写提醒表(更新, now)
    记账(`[轻提醒] 设置页已取消 #${rid}（${list[idx].chat}：${掐短(list[idx].text, 30)}）`)
    return 回(res, { ok: true, id: rid })
  })

  // ---------- 偷图战利品墙 API（设置页展示与一键删图）----------
  路线(`${路由前缀}/stolen-stickers`, async (req, res) => {
    const 配置 = 读配置()
    const { store: 偷库 } = 清理失效偷图条目(读偷图库(), { blockMissing: true })
    const pending = (Array.isArray(偷库.pending) ? 偷库.pending : []).map((x) => ({
      ...x,
      url: `${路由前缀}/pending-sticker-file?name=${encodeURIComponent(x.tempFile || '')}`,
    }))
    const items = 偷库.items.slice(0, 60).map((x) => {
      // 统一返回同源相对路径，按真实物理包解析，避免硬编码 dsh-meme-user 裂图。
      const pid = String(x.packId || 提取偷图包Id(x) || '').trim()
      const relRaw = String(x.relPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
      let url = ''
      if (pid && relRaw) {
        url = normalizeMemeWorkbenchUrl(pid, relRaw, 路由前缀)
      }
      if (!url) url = resolveStolenMemeUrl(x)
      if (!url && x.url) {
        url = String(x.url).replace(/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i, '')
      }
      return {
        ...x,
        url,
        packId: x.packId || '',
        personaId: x.personaId || '',
        personaIds: Array.isArray(x.personaIds) ? x.personaIds : [],
        personaName: x.personaName || '',
      }
    })
    return 回(res, {
      ok: true,
      stats: {
        ...summarizeStolenStickers(偷库),
        dailyLimit: Number(配置.偷图每日上限) || 0,
        mode: String(配置.偷图模式 || 'auto'),
      },
      pendingCount: 偷库.pending.length,
      blockedCount: 偷库.blockedMd5s.length,
      pending,
      items,
    })
  })

  路线(`${路由前缀}/stolen-stickers/delete`, async (req, res) => {
    const 来 = await 读体(req)
    const md5 = String((来 && 来.md5) || '').trim().toLowerCase()
    const relPath = String((来 && 来.relPath) || '').trim()
    const memePath = String((来 && 来.memePath) || '').trim()
    if (!md5 && !relPath && !memePath) {
      return 回(res, { ok: false, 说: '缺少 md5 或 relPath' })
    }
    const 偷库 = 读偷图库()
    const 删 = removeStolenSticker(偷库, { md5, relPath, memePath })
    const 已删 = 删.removed || null
    const 目标路径 = (已删 && (已删.memePath || 已删.relPath)) || memePath || relPath
    const 目标包 = (已删 && 已删.packId) || ''
    let 拉黑指纹 = {
      md5: (已删 && 已删.md5) || md5,
      sha1: (已删 && 已删.sha1) || '',
      dhash: normalizeVisualHashHex(已删 && 已删.dhash),
      ahash: normalizeVisualHashHex(已删 && 已删.ahash),
    }
    if (已删) {
      try {
        const 物理文件 = 解析表情本地路径(目标包 || 提取偷图包Id(已删), 已删.memePath || 已删.relPath)
        if (物理文件 && existsSync(物理文件)) {
          const fp = await 获取文件指纹(物理文件, { md5Hint: 拉黑指纹.md5, sha1Hint: 拉黑指纹.sha1 })
          拉黑指纹 = {
            md5: fp.md5 || 拉黑指纹.md5,
            sha1: fp.sha1 || 拉黑指纹.sha1,
            dhash: fp.dhash || 拉黑指纹.dhash,
            ahash: fp.ahash || 拉黑指纹.ahash,
          }
        }
      } catch (error) {}
    }
    let 图库提示 = ''
    if (目标路径) {
      const r = await 删除图库表情(目标路径, 目标包)
      if (!r.ok) {
        // 文件可能已手动删过；索引仍照常清理并把提示带回给前端。
        图库提示 = r.说 || ''
      }
    }
    const 拉黑库 = addBlockedSticker(删.store, {
      md5: 拉黑指纹.md5,
      sha1: 拉黑指纹.sha1,
      dhash: 拉黑指纹.dhash,
      ahash: 拉黑指纹.ahash,
      caption: (已删 && 已删.caption) || '',
    })
    写偷图库(拉黑库)
    void 刷表情表()
    记账(`[偷图删除] 已移除收藏「${掐短((删.removed && 删.removed.caption) || 目标路径 || md5, 24)}」${图库提示 ? `（${图库提示}）` : ''}`)
    return 回(res, {
      ok: true,
      removed: 删.removed,
      warn: 图库提示,
      stats: summarizeStolenStickers(拉黑库),
    })
  })

  // ---------- 待审池图片流 / 审批 / 拒绝 ----------
  路线(`${路由前缀}/pending-sticker-file`, async (req, res) => {
    try {
      const u = new URL(String((req && req.url) || ''), 'http://localhost')
      const name = String(u.searchParams.get('name') || '').trim()
      if (!/^[a-f0-9]{16,64}\.(?:jpg|jpeg|png|gif|webp)$/i.test(name)) {
        res.statusCode = 400
        return 回(res, { ok: false, 说: '非法文件名' })
      }
      const fp = join(待审贴纸目录, name)
      if (!existsSync(fp)) {
        res.statusCode = 404
        return 回(res, { ok: false, 说: '待审图片不存在' })
      }
      const real = 真实路径在根内(待审贴纸目录, fp)
      if (!real) {
        res.statusCode = 400
        return 回(res, { ok: false, 说: '待审图片路径不合法' })
      }
      let st = null
      try {
        st = statSync(real)
      } catch (error) {
        res.statusCode = 404
        return 回(res, { ok: false, 说: '待审图片不存在' })
      }
      if (!st.isFile()) {
        res.statusCode = 400
        return 回(res, { ok: false, 说: '待审图片不是普通文件' })
      }
      if (Number(st.size || 0) > 本地图片体积上限) {
        res.statusCode = 413
        return 回(res, { ok: false, 说: '待审图片超过 20MB 上限' })
      }
      const buf = readFileSync(real)
      const ext = name.split('.').pop().toLowerCase()
      const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg'
      res.statusCode = 200
      res.setHeader?.('x-content-type-options', 'nosniff')
      res.setHeader?.('content-type', mime)
      res.setHeader?.('cache-control', 'no-store')
      res.end?.(buf)
    } catch (error) {
      res.statusCode = 500
      return 回(res, { ok: false, 说: '读取待审图片失败' })
    }
  })

  路线(`${路由前缀}/stolen-stickers/pending/approve`, async (req, res) => {
    const 来 = await 读体(req)
    const all = Boolean(来 && 来.all)
    const md5 = String((来 && 来.md5) || '').trim().toLowerCase()
    const 配置 = 读配置()
    const store0 = 读偷图库()
    const targets = store0.pending.filter((x) => all || (md5 && x.md5 === md5))
    if (!targets.length) return 回(res, { ok: false, 说: all ? '待审池为空' : '未找到待审条目' })
    let store = store0
    const approved = []
    const failed = []
    const skipped = []
    const duplicates = []
    for (const item of targets) {
      try {
        const tempFile = String(item.tempFile || '').trim()
        if (!/^[a-f0-9]{16,64}\.(?:jpg|jpeg|png|gif|webp)$/i.test(tempFile)) {
          failed.push({ md5: item.md5, 说: '待审文件名校验失败' })
          continue
        }
        const tempPath = join(待审贴纸目录, tempFile)
        if (!existsSync(tempPath)) {
          failed.push({ md5: item.md5, 说: '待审文件已丢失' })
          continue
        }
        const 对应人设 = item.personaId && Array.isArray(配置.人设列表)
          ? (配置.人设列表.find((p) => p && p.id === item.personaId) || null)
          : null
        const 查重 = await 检查表情包重复与拉黑({
          filePath: tempPath,
          md5: item.md5,
          sha1: item.sha1,
          targetPackId: item.packId || 'dsh-meme-user',
          persona: 对应人设,
          配置,
          checkBlocked: true,
          checkPending: false,
          checkEnabledPacks: true,
        })
        if (查重 && (查重.blocked || 查重.duplicate)) {
          store = removePendingSticker(store, item.md5)
          try { unlinkSync(tempPath) } catch (error) {}
          if (查重.blocked) {
            skipped.push({ md5: item.md5, caption: item.caption || '', reason: 'blocked', 说: 查重.说 || '已被拉黑' })
          } else {
            duplicates.push({
              md5: item.md5,
              caption: item.caption || '',
              scope: 查重.scope || '',
              matchType: 查重.matchType || '',
              说: 查重.说 || '图库已有同图',
            })
          }
          continue
        }
        const 指纹 = (查重 && 查重.fp) || {
          md5: item.md5,
          sha1: item.sha1 || '',
          dhash: item.dhash || '',
          ahash: item.ahash || '',
        }
        const 写 = await 偷表情进图库(tempPath, {
          tag: item.tag,
          caption: item.caption,
          keywords: item.keywords,
        }, { targetPackId: item.packId || 'dsh-meme-user' })
        if (!写 || !写.ok) {
          failed.push({ md5: item.md5, 说: (写 && 写.说) || '写入图库失败' })
          continue
        }
        const 写后 = upsertStolenSticker(store, {
          md5: 指纹.md5 || item.md5,
          sha1: 指纹.sha1 || item.sha1 || '',
          dhash: 指纹.dhash || item.dhash || '',
          ahash: 指纹.ahash || item.ahash || '',
          handle: item.handle,
          packId: 写.packId || item.packId || 'dsh-meme-user',
          memePath: 写.memePath,
          relPath: 写.relPath,
          url: 写.url,
          caption: item.caption,
          tag: item.tag,
          fromChat: item.fromChat,
          fromChatId: item.fromChatId,
          fromSender: item.fromSender,
          source: item.source,
          stolenAt: Date.now(),
          personaId: item.personaId,
          personaName: item.personaName,
        })
        store = removePendingSticker(写后, item.md5)
        try { unlinkSync(tempPath) } catch (error) {}
        approved.push({
          md5: item.md5,
          caption: item.caption,
          tag: item.tag,
          packId: 写.packId || item.packId || 'dsh-meme-user',
          memePath: 写.memePath,
          url: 写.url,
        })
      } catch (error) {
        failed.push({ md5: item.md5, 说: String((error && error.message) || error).slice(0, 120) })
      }
    }
    if (approved.length || skipped.length || duplicates.length) {
      写偷图库(store)
      await 刷表情表()
      const 跳过注 = [duplicates.length ? `重复 ${duplicates.length} 张` : '', skipped.length ? `拉黑 ${skipped.length} 张` : ''].filter(Boolean).join('、')
      记账(`[偷图待审通过] 收入 ${approved.length} 张${跳过注 ? `，跳过${跳过注}` : ''}${failed.length ? `，失败 ${failed.length} 张` : ''}`)
    }
    const 跳过说明 = [
      duplicates.length ? `${duplicates.length} 张重复` : '',
      skipped.length ? `${skipped.length} 张拉黑` : '',
    ].filter(Boolean).join('、')
    return 回(res, {
      ok: approved.length > 0 || duplicates.length > 0 || skipped.length > 0,
      approved: approved.length,
      failed: failed.length,
      skipped: skipped.length,
      duplicates: duplicates.length,
      skippedItems: skipped,
      duplicateItems: duplicates,
      items: approved,
      errors: failed,
      pendingCount: store.pending.length,
      说: approved.length
        ? `已收入 ${approved.length} 张${跳过说明 ? `，跳过 ${跳过说明}` : ''}${failed.length ? `（${failed.length} 张失败）` : ''}`
        : (跳过说明
          ? `已跳过 ${跳过说明}，待审池已清理`
          : ((failed[0] && failed[0].说) || '未能收入任何待审图')),
    })
  })

  路线(`${路由前缀}/stolen-stickers/pending/reject`, async (req, res) => {
    const 来 = await 读体(req)
    const all = Boolean(来 && 来.all)
    const md5 = String((来 && 来.md5) || '').trim().toLowerCase()
    const block = !(来 && 来.block === false)
    let store = 读偷图库()
    const targets = store.pending.filter((x) => all || (md5 && x.md5 === md5))
    if (!targets.length) return 回(res, { ok: false, 说: all ? '待审池为空' : '未找到待审条目' })
    let rejected = 0
    for (const item of targets) {
      const tempFile = String(item.tempFile || '').trim()
      if (/^[a-f0-9]{16,64}\.(?:jpg|jpeg|png|gif|webp)$/i.test(tempFile)) {
        try { unlinkSync(join(待审贴纸目录, tempFile)) } catch (error) {}
      }
      if (block) {
        store = addBlockedSticker(store, {
          md5: item.md5,
          sha1: item.sha1,
          dhash: item.dhash,
          ahash: item.ahash,
          caption: item.caption,
          blockedAt: Date.now(),
        })
      }
      store = removePendingSticker(store, item.md5)
      rejected += 1
    }
    写偷图库(store)
    记账(`[偷图待审拒绝] ${rejected} 张${block ? '，已拉黑 MD5' : ''}`)
    return 回(res, {
      ok: true,
      rejected,
      blocked: block,
      pendingCount: store.pending.length,
      blockedCount: store.blockedMd5s.length,
      说: `已清空 ${rejected} 张待审图${block ? '并拉黑' : ''}`,
    })
  })

  // ---------- 图库批量导入自动打标 / 存量补标 ----------
  const 读取兼容图库册 = (packId) => {
    if (!isValidMemePackId(packId)) {
      return { ok: false, rows: [], packRoot: '', 说: '图库 ID 不合法' }
    }
    const 候选根 = [
      join(自管表情库目录, packId),
      join(目录, 'meme-packs', packId),
    ]
    for (const packRoot of 候选根) {
      const dbPath = join(packRoot, 'index.db')
      if (!existsSync(dbPath)) continue
      let db = null
      try {
        db = new DatabaseSync(dbPath)
        const cols = new Set(
          (db.prepare('PRAGMA table_info(memes)').all() || []).map((c) => String((c && c.name) || '')),
        )
        const selectCols = [
          'path', 'tag', 'file_name', 'caption', 'keywords', 'mtime',
          'captioned_at', 'ocr_text', 'source', 'updated_at', 'quality_flag',
        ].filter((c) => cols.has(c))
        if (!selectCols.includes('path')) {
          return { ok: true, rows: [], packRoot, 说: '' }
        }
        const rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM memes`).all() || []
        return { ok: true, rows: Array.isArray(rows) ? rows : [], packRoot, 说: '' }
      } catch (error) {
        return {
          ok: false,
          rows: [],
          packRoot,
          说: `读取图库索引失败：${String((error && error.message) || error).slice(0, 120)}`,
        }
      } finally {
        try { if (db) db.close() } catch (error) {}
      }
    }
    return { ok: false, rows: [], packRoot: '', 说: '目标图库目录不存在' }
  }

  const 响应工作台静态图 = (req, res, info) => {
    if (!info || !info.fp) {
      res.statusCode = 404
      return 回(res, { ok: false, 说: '图片不存在' })
    }
    res.setHeader?.('x-content-type-options', 'nosniff')
    const 安全fp = 安全本地图片路径(info.fp)
    if (!安全fp) {
      res.statusCode = 404
      return 回(res, { ok: false, 说: '图片不存在或路径不合法' })
    }
    let st
    try {
      st = statSync(安全fp)
      if (!st.isFile() || Number(st.size || 0) > 本地图片体积上限) {
        res.statusCode = 404
        return 回(res, { ok: false, 说: '图片不存在或路径不合法' })
      }
    } catch (error) {
      res.statusCode = 404
      return 回(res, { ok: false, 说: '图片不存在' })
    }
    const etag = `"${Number(st.size || 0).toString(16)}-${Math.floor(Number(st.mtimeMs || 0)).toString(16)}"`
    const 请求头 = (req && req.headers) || {}
    const inm = String(请求头['if-none-match'] || 请求头['If-None-Match'] || '').trim()
    res.setHeader?.('etag', etag)
    res.setHeader?.('cache-control', 'private, max-age=60')
    if (inm && (inm === etag || inm === `W/${etag}`)) {
      res.statusCode = 304
      return res.end?.()
    }
    let buf = null
    try {
      buf = readFileSync(安全fp)
    } catch (error) {
      res.statusCode = 404
      return 回(res, { ok: false, 说: '图片读取失败' })
    }
    res.statusCode = 200
    res.setHeader?.('content-type', info.mime || 'application/octet-stream')
    res.setHeader?.('content-length', String(buf.length))
    return res.end?.(buf)
  }

  路线(`${路由前缀}/memes/pack-untagged`, async (req, res) => {
    const u = 取查询参数(req)
    const packId = String(u.get('packId') || '').trim() || 'dsh-meme-user'
    const 册 = 读取兼容图库册(packId)
    if (!册.ok) return 回(res, { ok: false, 说: 册.说 })
    const 质量们 = 册.rows.map((row) => assessMemeQuality(row).status)
    return 回(res, {
      ok: true,
      packId,
      untaggedCount: 质量们.filter((q) => q === 'untagged').length,
      suspectCount: 质量们.filter((q) => q === 'suspect').length,
      totalCount: 册.rows.length,
    })
  })

  路线(`${路由前缀}/memes/import-one`, async (req, res) => {
    const 来 = await 读体(req, 16 * 1024 * 1024)
    const rawName = String((来 && 来.fileName) || '').trim()
    const extMatch = /\.([A-Za-z0-9]+)$/.exec(rawName)
    const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : ''
    if (!['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'].includes(ext)) {
      return 回(res, { ok: false, 说: '仅支持 jpg/jpeg/png/gif/webp/bmp 图片' })
    }
    let b64 = String((来 && 来.dataBase64) || '').trim()
    b64 = b64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
    if (!b64) return 回(res, { ok: false, 说: '缺少图片数据' })
    let buf = null
    try {
      buf = Buffer.from(b64, 'base64')
    } catch (error) {
      return 回(res, { ok: false, 说: '图片数据不是合法 base64' })
    }
    if (!buf || buf.length < 1) return 回(res, { ok: false, 说: '图片为空' })
    if (buf.length > 8 * 1024 * 1024) return 回(res, { ok: false, 说: '图片超过 8MB，图库收不下' })
    if (!校验图片魔数(buf)) {
      return 回(res, { ok: false, 说: '文件内容不是受支持的图片格式，已拒绝落盘' })
    }
    const packId = String((来 && 来.packId) || '').trim() || 'dsh-meme-user'
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(packId)) {
      return 回(res, { ok: false, 说: '目标图库 ID 不合法' })
    }
    let 图库已登记 = packId === 'dsh-meme-user'
    if (!图库已登记) {
      try {
        if (existsSync(join(自管表情库目录, packId)) || existsSync(join(目录, 'meme-packs', packId))) {
          图库已登记 = true
        }
        if (!图库已登记) {
          const 自管设置 = typeof 读自管表情设置 === 'function' ? 读自管表情设置() : null
          const 启用包 = Array.isArray(自管设置 && 自管设置.enabledPacks) ? 自管设置.enabledPacks : []
          if (启用包.includes(packId)) 图库已登记 = true
        }
      } catch (error) {
        图库已登记 = false
      }
    }
    if (!图库已登记) {
      return 回(res, { ok: false, 说: '目标图库不存在或未登记，请先在工作台创建图库' })
    }
    if (typeof rt.确保自管图库目录 === 'function') {
      try {
        确保自管图库目录(packId)
      } catch (error) {
        return 回(res, { ok: false, 说: '目标图库目录不可用' })
      }
    }
    const 配置 = 读配置()
    const baseCaption = sanitizeMemeText(
      rawName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '),
      40,
    ) || '表情包'
    const tmpPath = join(临时导入目录, `${Date.now()}_${randomBytes(4).toString('hex')}${ext}`)
    try {
      mkdirSync(临时导入目录, { recursive: true })
      writeFileSync(tmpPath, buf)
      const 查重 = await 检查表情包重复与拉黑({
        filePath: tmpPath,
        targetPackId: packId,
        配置,
        checkBlocked: false,
        checkPending: true,
        checkEnabledPacks: false,
      })
      if (查重 && 查重.duplicate) {
        const 命中 = 查重.entry || {}
        记账(`[图库批量导入跳过重复] ${packId} ← ${rawName}（${查重.matchType || 'duplicate'}）`)
        return 回(res, {
          ok: true,
          duplicate: true,
          packId,
          caption: 命中.caption || '',
          memePath: 命中.memePath || 命中.path || '',
          说: `跳过重复：图库已有同图${命中.caption ? `「${命中.caption}」` : ''}`,
        })
      }
      const autoTag = !(来 && 来.autoTag === false)
      let meta = null
      if (autoTag && typeof rt.打标单张表情图 === 'function') {
        try {
          const ai = await 打标单张表情图(tmpPath, {
            userHint: String((来 && 来.userHint) || '').trim(),
          })
          if (ai && (ai.caption || ai.tag || ai.keywords)) {
            meta = {
              tag: ai.tag,
              caption: ai.caption,
              keywords: ai.keywords,
              ocrText: ai.ocrText || '',
            }
          }
        } catch (error) {
          meta = null
        }
      }
      if (!meta) {
        let desc = ''
        if (autoTag) {
          try {
            const d = await 看图详情(tmpPath, '表情包', 配置, 宿主看图选项(配置))
            desc = String((d && d.描述) || '').trim()
          } catch (error) {
            desc = ''
          }
        }
        const 兜底 = buildStickerLearnMeta({
          caption: baseCaption,
          description: desc || baseCaption,
          handle: '',
        })
        meta = autoTag && desc
          ? await 精炼贴纸元数据(desc, 兜底, { timeoutMs: 15000 })
          : 兜底
      }
      const 写 = await 偷表情进图库(tmpPath, { ...meta, source: String((来 && 来.source) || 'import') }, { targetPackId: packId })
      if (!写 || !写.ok) return 回(res, { ok: false, 说: (写 && 写.说) || '写入图库失败' })
      await 刷表情表()
      const 落包 = 写.packId || packId
      记账(`[图库批量导入] ${落包} ← ${rawName} → [${meta.tag}]「${meta.caption}」`)
      return 回(res, {
        ok: true,
        packId: 落包,
        tag: meta.tag,
        caption: meta.caption,
        keywords: meta.keywords,
        ocrText: meta.ocrText || '',
        memePath: 写.memePath,
        url: 写.url,
      })
    } finally {
      try { unlinkSync(tmpPath) } catch (error) {}
    }
  })

  路线(`${路由前缀}/memes/retag-pack`, async (req, res) => {
    const 来 = await 读体(req)
    const packId = String((来 && 来.packId) || '').trim() || 'dsh-meme-user'
    let withPackRetagLock = null
    try {
      const svcMod = await import('./meme_workbench_service.js')
      withPackRetagLock = svcMod.withPackRetagLock
    } catch (error) {}
    if (typeof withPackRetagLock !== 'function') {
      return 回(res, { ok: false, 说: '重标互斥锁不可用' })
    }
    const 锁定结果 = await withPackRetagLock(packId, async () => {
      const 册 = 读取兼容图库册(packId)
      if (!册.ok) return { ok: false, 说: 册.说 }
      const modeRaw = String((来 && 来.mode) || 'untagged').trim().toLowerCase()
      const mode = ['untagged', 'suspect', 'force', 'selected'].includes(modeRaw) ? modeRaw : 'untagged'
      const userHint = String((来 && 来.userHint) || '').trim()
      const paths = Array.isArray(来 && 来.paths) ? 来.paths.map((x) => String(x || '').trim()).filter(Boolean) : []
      const untaggedCount = 册.rows.filter(isMemeEntryUntagged).length
      const allTargets = filterMemeRowsByMode(册.rows, mode, paths)
      const limitRaw = Number(来 && 来.limit)
      const limit = Math.min(50, Math.max(1, Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 30))
      const targets = allTargets.slice(0, limit)
      const items = []
      let updated = 0
      let failed = 0
      let 已中止 = false
      let 处理中 = false
      const 控制器 = new AbortController()
      const 触发中止 = () => {
        if (已中止) return
        已中止 = true
        try { 控制器.abort() } catch (error) {}
      }
      const onReqClose = () => {
        if (!处理中) return
        if (res && res.writableEnded) return
        触发中止()
      }
      const onResClose = () => {
        if (res && res.writableEnded) return
        触发中止()
      }
      const onReqAborted = () => 触发中止()
      req.on?.('close', onReqClose)
      req.on?.('aborted', onReqAborted)
      res.on?.('close', onResClose)
      try {
        处理中 = true
        for (const row of targets) {
          if (已中止 || 控制器.signal.aborted) break
          const relPath = String((row && row.path) || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
          if (!isSafeRelMemePath(relPath)) {
            failed += 1
            items.push({ path: relPath, ok: false, 说: '图库路径不合法' })
            continue
          }
          try {
            let meta = null
            if (typeof rt.重打标单条表情 === 'function') {
              const r = await 重打标单条表情({ packId, relPath, userHint, apply: true })
              if (已中止 || 控制器.signal.aborted) break
              if (!r || !r.ok) throw new Error((r && (r.error || r.说)) || '重打标失败')
              meta = (r && r.after) || {}
            } else {
              const filePath = join(册.packRoot, relPath)
              if (!existsSync(filePath)) throw new Error('磁盘文件不存在')
              const ai = await 打标单张表情图(filePath, { userHint })
              if (已中止 || 控制器.signal.aborted) break
              const upd = await 更新图库表情元数据(packId, relPath, ai)
              if (已中止 || 控制器.signal.aborted) break
              if (!upd || !upd.ok) throw new Error('写回图库元数据失败')
              meta = ai
            }
            updated += 1
            items.push({
              path: relPath,
              ok: true,
              tag: meta.tag,
              caption: meta.caption,
              keywords: meta.keywords,
              ocrText: meta.ocrText || '',
            })
          } catch (error) {
            failed += 1
            items.push({ path: relPath, ok: false, 说: String((error && error.message) || error).slice(0, 120) })
          }
        }
        await 刷表情表()
        记账(`[图库补标] ${packId}(${mode})：处理 ${items.length}/${allTargets.length}，成功 ${updated}，失败 ${failed}${已中止 ? '（客户端已断开，提前中止）' : ''}`)
        return {
          ok: true,
          packId,
          mode,
          totalTargets: allTargets.length,
          totalUntagged: untaggedCount,
          processed: items.length,
          updated,
          failed,
          aborted: 已中止,
          items,
        }
      } finally {
        处理中 = false
        req.off?.('close', onReqClose)
        req.off?.('aborted', onReqAborted)
        res.off?.('close', onResClose)
      }
    })
    if (锁定结果 && 锁定结果.ok === false && (锁定结果.error || 锁定结果.说)) {
      return 回(res, { ok: false, 说: 锁定结果.error || 锁定结果.说 })
    }
    return 回(res, 锁定结果)
  })

  // ---------- 独立表情包工作台（脱离 dsh-meme · AI 重打标 · 网页画图联动）----------
  路线(`${路由前缀}/memes-workbench`, async (req, res) => {
    const 参 = 取查询参数(req)
    const 票 = String(参.get('ticket') || '').trim()
    if (票) {
      if (!兑换工作台票据(票)) {
        res.statusCode = 403
        return 回(res, { ok: false, 说: '工作台票据无效或已过期，请回到设置页重新打开' })
      }
      const sid = 签发工作台会话()
      res.statusCode = 302
      res.setHeader?.('set-cookie', `${工作台会话Cookie}=${sid}; HttpOnly; SameSite=Strict; Path=${路由前缀}`)
      res.setHeader?.('location', `${路由前缀}/memes-workbench`)
      res.setHeader?.('cache-control', 'no-store')
      return res.end?.('')
    }
    const html = loadMemeWorkbenchHtml(插件根)
    res.statusCode = 200
    res.setHeader?.('content-type', 'text/html; charset=utf-8')
    res.setHeader?.('cache-control', 'no-store')
    return res.end?.(html)
  })

  路线(`${路由前缀}/memes-workbench/open`, async (req, res) => {
    await 读体(req)
    let origin = ''
    try {
      origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '').replace(/\/$/, '')
    } catch (error) {}
    if (!origin) return 回(res, { ok: false, 说: '拿不到 DSH 本地服务地址' })
    const 票 = 签发工作台票据()
    const url = `${origin}${路由前缀}/memes-workbench?ticket=${encodeURIComponent(票)}`
    try {
      if (process.platform === 'win32') {
        const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
        if (child && typeof child.unref === 'function') child.unref()
      } else if (process.platform === 'darwin') {
        const child = spawn('open', [url], { detached: true, stdio: 'ignore' })
        if (child && typeof child.unref === 'function') child.unref()
      } else {
        const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
        if (child && typeof child.unref === 'function') child.unref()
      }
      return 回(res, { ok: true, url, 说: `已在系统浏览器打开：${url}` })
    } catch (error) {
      return 回(res, { ok: false, url, 说: `拉起系统浏览器失败，请复制网址打开：${url}` })
    }
  })

  // ---------- 独立 Web 控制台（双 Cookie 隔离：管理会话 dsh_wxbridge_admin） ----------
  路线(`${路由前缀}/console`, async (req, res) => {
    const 参 = 取查询参数(req)
    const 票 = String(参.get('ticket') || '').trim()
    if (票) {
      if (!兑换控制台票据(票)) {
        res.statusCode = 403
        return 回(res, { ok: false, 说: '控制台票据无效或已过期，请回到设置页重新打开' })
      }
      const sid = 签发控制台会话()
      const safeTab = 归一控制台页签(参.get('tab'))
      res.statusCode = 302
      res.setHeader?.('set-cookie', 控制台Cookie头(sid))
      res.setHeader?.('location', `${路由前缀}/console${safeTab ? `?tab=${safeTab}` : ''}`)
      res.setHeader?.('cache-control', 'no-store')
      return res.end?.('')
    }
    let html = ''
    try {
      html = loadConsoleHtml(插件根)
    } catch (error) {
      res.statusCode = 500
      return 回(res, { ok: false, 说: '读取控制台页面失败' })
    }
    res.statusCode = 200
    res.setHeader?.('content-type', 'text/html; charset=utf-8')
    res.setHeader?.('x-content-type-options', 'nosniff')
    res.setHeader?.('cache-control', 'no-store')
    return res.end?.(html)
  })

  路线(`${路由前缀}/console/open`, async (req, res) => {
    const 来 = await 读体(req)
    let origin = ''
    try {
      origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '').replace(/\/$/, '')
    } catch (error) {}
    if (!origin) return 回(res, { ok: false, 说: '拿不到 DSH 本地服务地址' })
    const 票 = 签发控制台票据()
    const safeTab = 归一控制台页签(来 && 来.tab)
    const url = `${origin}${路由前缀}/console?ticket=${encodeURIComponent(票)}${safeTab ? `&tab=${safeTab}` : ''}`
    try {
      if (process.platform === 'win32') {
        const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
        if (child && typeof child.unref === 'function') child.unref()
      } else if (process.platform === 'darwin') {
        const child = spawn('open', [url], { detached: true, stdio: 'ignore' })
        if (child && typeof child.unref === 'function') child.unref()
      } else {
        const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
        if (child && typeof child.unref === 'function') child.unref()
      }
      return 回(res, { ok: true, url, 说: `已在系统浏览器打开：${url}` })
    } catch (error) {
      return 回(res, { ok: false, url, 说: `拉起系统浏览器失败，请复制网址打开：${url}` })
    }
  })

  路线(`${路由前缀}/console/login`, async (req, res) => {
    if (!是本机回环(req)) {
      res.statusCode = 403
      return 回(res, { ok: false, 说: '仅允许本机回环地址登录控制台' })
    }
    const 访问 = checkAdminHttpAccess(req, { token: '', providedToken: '', allowGet: false })
    if (!访问.ok) {
      res.statusCode = 访问.status || 403
      return 回(res, { ok: false, 说: 访问.reason || '控制台登录请求形态不合法' })
    }
    const 类型 = 取请求头值(req, 'content-type').split(';')[0].trim().toLowerCase()
    if (String((req && req.method) || '').toUpperCase() !== 'POST' || 类型 !== 'application/json') {
      res.statusCode = 403
      return 回(res, { ok: false, 说: '控制台登录仅接受同源 application/json POST 请求' })
    }
    const 来 = await 读体(req)
    const 配置 = 读配置() || {}
    const 配置令牌 = String(配置.令牌 || '')
    if (配置令牌 && !safeEqualToken(String((来 && 来.token) || ''), 配置令牌)) {
      res.statusCode = 403
      return 回(res, { ok: false, 说: '接口令牌不正确' })
    }
    const sid = 签发控制台会话()
    res.setHeader?.('set-cookie', 控制台Cookie头(sid))
    res.setHeader?.('cache-control', 'no-store')
    return 回(res, { ok: true, ...(配置令牌 ? {} : { mode: 'local-no-token' }) })
  })

  路线(`${路由前缀}/console/logout`, async (req, res) => {
    await 读体(req)
    const sid = 读Cookie值(req, 控制台会话Cookie)
    if (sid) 撤销控制台会话(sid)
    res.setHeader?.('set-cookie', 控制台Cookie清除头())
    res.setHeader?.('cache-control', 'no-store')
    return 回(res, { ok: true })
  })

  for (const assetKey of Object.keys(CONSOLE_ASSET_FILES)) {
    路线(`${路由前缀}/console/assets/${assetKey}`, async (req, res) => {
      if (!是本机回环(req)) {
        res.statusCode = 403
        return 回(res, { ok: false, 说: '仅允许本机回环地址读取控制台静态资源' })
      }
      const method = String((req && req.method) || 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405
        return 回(res, { ok: false, 说: '控制台静态资源仅允许 GET/HEAD 请求' })
      }
      const 访问 = checkAdminHttpAccess(req, { token: '', providedToken: '', allowGet: true })
      if (!访问.ok) {
        res.statusCode = 访问.status || 403
        return 回(res, { ok: false, 说: 访问.reason || '控制台静态资源访问被拒绝' })
      }
      const 站点 = 取请求头值(req, 'sec-fetch-site').trim().toLowerCase()
      if (站点 && 站点 !== 'same-origin' && 站点 !== 'none') {
        res.statusCode = 403
        return 回(res, { ok: false, 说: '跨站请求已拦截' })
      }
      const 资产 = loadConsoleAsset(插件根, assetKey)
      if (!资产) {
        res.statusCode = 404
        return 回(res, { ok: false, 说: '控制台静态资源不存在' })
      }
      res.statusCode = 200
      res.setHeader?.('content-type', 资产.mime)
      res.setHeader?.('x-content-type-options', 'nosniff')
      res.setHeader?.('cache-control', 'no-store')
      return res.end?.(method === 'HEAD' ? undefined : 资产.content)
    })
  }

  路线(`${路由前缀}/meme-file`, async (req, res) => {
    const u = 取查询参数(req)
    const packId = String(u.get('packId') || '').trim()
    const relPath = String(u.get('path') || '').trim()
    if (!isValidMemePackId(packId) || !isSafeRelMemePath(relPath)) {
      res.statusCode = 400
      return 回(res, { ok: false, 说: '图库 ID 或相对路径不合法' })
    }
    const info = 读取工作台静态图('meme', { packId, relPath })
    return 响应工作台静态图(req, res, info)
  })

  路线(`${路由前缀}/draw/file`, async (req, res) => {
    const u = 取查询参数(req)
    const scopeRaw = String(u.get('scope') || 'outbound').trim().toLowerCase()
    const scope = scopeRaw === 'staging' ? 'staging' : (scopeRaw === '' || scopeRaw === 'outbound' ? 'outbound' : '')
    const fileName = String(u.get('name') || '').trim()
    if (!scope || !isSafeDrawFileName(fileName)) {
      res.statusCode = 400
      return 回(res, { ok: false, 说: '画图文件名或 scope 不合法' })
    }
    const info = 读取工作台静态图(scope, { fileName })
    return 响应工作台静态图(req, res, info)
  })

  路线(`${路由前缀}/memes/migration/status`, async (req, res) => {
    const status = 探测旧图库迁移状态() || {}
    return 回(res, { ok: true, ...status })
  })

  路线(`${路由前缀}/memes/migration/run`, async (req, res) => {
    const 来 = await 读体(req)
    const r = await 执行旧图库一键迁移({
      packIds: Array.isArray(来 && 来.packIds) ? 来.packIds : null,
      overwriteMeta: Boolean(来 && 来.overwriteMeta),
    })
    return 回(res, r || { ok: false, error: '迁移执行失败' })
  })

  路线(`${路由前缀}/memes/packs`, async (req, res) => {
    return 回(res, 列出图库汇总())
  })

  路线(`${路由前缀}/memes/packs/create`, async (req, res) => {
    const 来 = await 读体(req)
    const id = String((来 && 来.id) || '').trim()
    const name = String((来 && (来.name || 来.title)) || '').trim() || id
    if (!isValidMemePackId(id)) {
      return 回(res, { ok: false, error: '图库 ID 不合法（仅允许字母/数字/-/_，1~60 位）' })
    }
    try {
      确保自管图库目录(id, name)
      const meta = 读自管表情设置() || {}
      if (Array.isArray(meta.enabledPacks) && !meta.enabledPacks.includes(id)) {
        写自管表情设置({ enabledPacks: [...meta.enabledPacks, id] })
      }
    } catch (error) {
      return 回(res, { ok: false, error: String((error && error.message) || error).slice(0, 120) })
    }
    return 回(res, {
      ok: true,
      pack: { id, name, count: 0, untaggedCount: 0, suspectCount: 0, writable: true, enabled: true },
    })
  })

  路线(`${路由前缀}/memes/packs/toggle`, async (req, res) => {
    const 来 = await 读体(req)
    const enabledPacks = Array.isArray(来 && 来.enabledPacks)
      ? 来.enabledPacks.map((x) => String(x || '').trim()).filter(isValidMemePackId)
      : []
    const next = 写自管表情设置({ enabledPacks })
    await 刷表情表()
    return 回(res, { ok: true, enabledPacks: Array.isArray(next && next.enabledPacks) ? next.enabledPacks : enabledPacks })
  })

  路线(`${路由前缀}/memes/list`, async (req, res) => {
    const u = 取查询参数(req)
    const r = 浏览图库条目({
      packId: String(u.get('packId') || '').trim(),
      q: String(u.get('q') || '').trim(),
      tag: String(u.get('tag') || '').trim(),
      quality: String(u.get('quality') || 'all').trim(),
      page: Number(u.get('page') || 1),
      pageSize: Number(u.get('pageSize') || 60),
    })
    return 回(res, r)
  })

  路线(`${路由前缀}/memes/update`, async (req, res) => {
    const 来 = await 读体(req)
    const packId = String((来 && 来.packId) || '').trim()
    const relPath = String((来 && 来.relPath) || '').trim()
    const r = await 写回表情元数据(packId, relPath, {
      tag: 来 && 来.tag,
      caption: 来 && 来.caption,
      keywords: 来 && 来.keywords,
      ocrText: (来 && 来.ocrText) || '',
      qualityFlag: 'manual',
    })
    if (r && r.ok) await 刷表情表()
    return 回(res, r || { ok: false, error: '保存失败' })
  })

  路线(`${路由前缀}/memes/delete`, async (req, res) => {
    const 来 = await 读体(req)
    const r = await 删除并按需拉黑表情({
      packId: String((来 && 来.packId) || '').trim(),
      relPath: String((来 && 来.relPath) || '').trim(),
      block: Boolean(来 && 来.block),
    })
    return 回(res, r || { ok: false, error: '删除失败' })
  })

  路线(`${路由前缀}/memes/retag/one`, async (req, res) => {
    const 来 = await 读体(req)
    const r = await 重打标单条表情({
      packId: String((来 && 来.packId) || '').trim(),
      relPath: String((来 && 来.relPath) || '').trim(),
      userHint: String((来 && 来.userHint) || '').trim(),
      apply: !(来 && 来.apply === false),
    })
    return 回(res, r || { ok: false, error: '重打标失败' })
  })

  路线(`${路由前缀}/memes/retag/batch`, async (req, res) => {
    const 来 = await 读体(req)
    const r = 启动批量重打标任务({
      packId: String((来 && 来.packId) || '').trim(),
      mode: String((来 && 来.mode) || 'suspect').trim(),
      paths: Array.isArray(来 && 来.paths) ? 来.paths : [],
      userHint: String((来 && 来.userHint) || '').trim(),
      limit: 来 && 来.limit,
    })
    return 回(res, r || { ok: false, error: '启动批量重打标失败' })
  })

  路线(`${路由前缀}/memes/retag/status`, async (req, res) => {
    const u = 取查询参数(req)
    const jobId = String(u.get('jobId') || '').trim()
    const job = 取重打标任务状态(jobId)
    if (Array.isArray(job)) {
      return 回(res, { ok: true, job: null, jobs: job })
    }
    return 回(res, { ok: true, job: job || null })
  })

  路线(`${路由前缀}/memes/retag/cancel`, async (req, res) => {
    const 来 = await 读体(req)
    const r = 取消重打标任务(String((来 && 来.jobId) || '').trim())
    return 回(res, r || { ok: false, error: '取消失败' })
  })

  路线(`${路由前缀}/draw/history`, async (req, res) => {
    const u = 取查询参数(req)
    const r = 列出历史画图({
      limit: Number(u.get('limit') || 40),
      offset: Number(u.get('offset') || 0),
    })
    return 回(res, r)
  })

  路线(`${路由前缀}/memes/import-from-draw`, async (req, res) => {
    const 来 = await 读体(req)
    const r = await 历史画图转存表情库({
      fileName: String((来 && 来.fileName) || '').trim(),
      packId: String((来 && 来.packId) || '').trim() || 'dsh-meme-user',
      autoTag: !(来 && 来.autoTag === false),
      tag: String((来 && 来.tag) || '').trim(),
      caption: String((来 && 来.caption) || '').trim(),
      keywords: String((来 && 来.keywords) || '').trim(),
      userHint: String((来 && 来.userHint) || '').trim(),
      allowDuplicate: Boolean(来 && 来.allowDuplicate),
    })
    return 回(res, r || { ok: false, error: '收图失败' })
  })

  路线(`${路由前缀}/memes/redraw/start`, async (req, res) => {
    const 来 = await 读体(req)
    const r = await 发起单张重绘({
      packId: String((来 && 来.packId) || '').trim(),
      relPath: String((来 && 来.relPath) || '').trim(),
      prompt: String((来 && 来.prompt) || '').trim(),
      style: String((来 && 来.style) || '').trim(),
      keepCharacter: !(来 && 来.keepCharacter === false),
      stickerFriendly: !(来 && 来.stickerFriendly === false),
      autoCommit: Boolean(来 && 来.autoCommit),
      commitMode: String((来 && 来.commitMode) || 'new').trim(),
    })
    return 回(res, r || { ok: false, error: '发起重绘失败' })
  })

  路线(`${路由前缀}/memes/redraw/commit`, async (req, res) => {
    const 来 = await 读体(req)
    const r = await 确认重绘入库({
      jobId: String((来 && 来.jobId) || '').trim(),
      mode: String((来 && 来.mode) || 'new').trim(),
      targetPackId: String((来 && 来.targetPackId) || '').trim(),
      tag: String((来 && 来.tag) || '').trim(),
      caption: String((来 && 来.caption) || '').trim(),
      keywords: String((来 && 来.keywords) || '').trim(),
      ocrText: String((来 && 来.ocrText) || '').trim(),
      autoTag: Boolean(来 && 来.autoTag),
    })
    return 回(res, r || { ok: false, error: '重绘入库失败' })
  })

  路线(`${路由前缀}/memes/workbench/personas`, async (req, res) => {
    const r = 列出工作台人设与立绘() || { ok: true, personas: [], cast: [], defaultEmotions: [] }
    const { _internalPersonas, _internalCast, ...pub } = r
    return 回(res, pub)
  })

  路线(`${路由前缀}/memes/batch-generate/start`, async (req, res) => {
    const 来 = await 读体(req)
    const r = await 启动人设批量造表情(来 || {})
    return 回(res, r || { ok: false, error: '启动批量造表情失败' })
  })

  路线(`${路由前缀}/memes/batch-generate/cancel`, async (req, res) => {
    const 来 = await 读体(req)
    const r = 取消批量造图(String((来 && 来.batchId) || '').trim())
    return 回(res, r || { ok: false, error: '取消批量造图失败' })
  })

  路线(`${路由前缀}/memes/workbench/draw/status`, async (req, res) => {
    const u = 取查询参数(req)
    const r = 取工作台画图总览({
      jobId: String(u.get('jobId') || '').trim(),
      batchId: String(u.get('batchId') || '').trim(),
    })
    return 回(res, r || { ok: false, error: '读取画图状态失败' })
  })

  路线(`${路由前缀}/rotate`, async (req, res) => {
    const 来 = await 读体(req)
    const 目标类型 = String((来 && (来.target || 来.scope)) || '').trim().toLowerCase()
    const 聊名 = String((来 && (来.chat || 来.聊天)) || '').trim()
    const 清空 = Boolean(来 && 来.clean)
    const 用默认 = Boolean(来 && (来.useDefaultModel !== false))
    let r
    if (目标类型 === 'all' || 聊名 === '__all__') {
      r = await 执行轮换全部会话({ useDefaultModel: 用默认, clean: 清空, 触发源: '手动' })
    } else if (目标类型 === 'default' || 聊名 === '__default__') {
      r = await 执行轮换默认会话({ useDefaultModel: 用默认, clean: 清空, 触发源: '手动' })
    } else {
      r = await 执行轮换绑定会话(聊名, { useDefaultModel: 用默认, clean: 清空, 触发源: '手动' })
    }
    return 回(res, r)
  })

  路线(`${路由前缀}/persona/switch`, async (req, res) => {
    const 来 = await 读体(req)
    const 目标类型 = String((来 && (来.target || 来.scope)) || '').trim().toLowerCase()
    const 聊名 = String((来 && (来.chat || 来.聊天)) || '').trim()
    const 聊码 = String((来 && 来.chatId) || '').trim()
    const 域 = 目标类型 === 'all' || 聊名 === '__all__'
      ? 'all'
      : (目标类型 === 'default' || 聊名 === '__default__' || (!聊名 && !聊码))
        ? 'default'
        : 'current'
    const r = await 执行切换人设({
      personaId: String((来 && (来.personaId || 来.id)) || '').trim(),
      query: String((来 && (来.query || 来.name)) || '').trim(),
      useDefault: Boolean(来 && (来.useDefault || 来.personaId === '__default__')),
      scope: 域,
      chat: 聊名,
      chatId: 聊码,
      keepGroupMemory: Boolean(来 && 来.keepGroupMemory),
      keepDialog: Boolean(来 && 来.keepDialog),
      useDefaultModel: Boolean(来 && (来.useDefaultModel !== false)),
      触发源: '设置页',
    })
    return 回(res, r)
  })

  路线(`${路由前缀}/save`, async (req, res) => {
    const 来 = await 读体(req)
    const 旧 = 读配置()
    const 来配 = 来 && typeof 来 === 'object' ? { ...来 } : {}
    // 页面拿到的令牌是「（已设）」：没改就保留旧值，别把真令牌覆盖成三个字
    if (来配.令牌 === '（已设）') 来配.令牌 = 旧.令牌
    const 新 = 归一化({ ...旧, ...来配 })
    if (!写配置(新)) return 回(res, { ok: false, 说: `写不进配置文件：${配置文件}` })
    if (String(旧.令牌 || '') !== String(新.令牌 || '')) {
      const 当前sid = 读Cookie值(req, 控制台会话Cookie)
      for (const sid of [...控制台会话.keys()]) {
        if (sid !== 当前sid) 控制台会话.delete(sid)
      }
    }
    清能力体检B站缓存()
    群聊精简名单.clear()
    人设表情表缓存.clear()
    void 刷表情表()
    if (旧.总开关 && !新.总开关 && rt.桥进程) {
      await 停止桥接()
    }
    // 少写半边（只填了聊天名没选会话，或者反过来）的行会被丢掉 —— 别让它在页面上无声消失。
    const 来绑 = Array.isArray(来配.绑定) ? 来配.绑定 : []
    const 丢行 = 来绑
      .map((x, i) => ({ i: i + 1, 聊天: String((x && x.聊天) || '').trim(), 会话: String((x && x.会话) || '').trim() }))
      .filter((x) => !(x.聊天 && x.会话))
    const 尾 = 丢行.length
      ? `；第 ${丢行.map((x) => x.i).join('、')} 行没填全（聊天名 / 会话），没收`
      : ''
    记账(`设置已保存：绑定 ${新.绑定.length} 条｜${新.总开关 ? (新.试运行 ? '试运行' : '真发') : '总开关关着'}${尾}`)
    return 回(res, {
      ...(await 概况()),
      丢掉绑定: 丢行,
      说: `保存好了（绑定 ${新.绑定.length} 条、屏蔽规则 ${新.屏蔽规则.length} 条${新.屏蔽系统号 === false ? '' : ' + 系统号'}）${尾}`,
    })
  })

  路线(`${路由前缀}/test-send`, async (req, res) => {
    const 来 = await 读体(req)
    const 配置 = 读配置()
    const 聊天 = String(来.聊天 || ((配置.绑定 || [])[0] && (配置.绑定 || [])[0].聊天) || '')
    if (!聊天) return 回(res, { ok: false, 说: '还没绑定任何聊天 —— 先加一条绑定' })
    const 文字 = '（这是一条测试消息：DSH → 微信通了）'
    压队列({ id: 新id(), text: 文字, chat: 聊天, isGroup: 猜群聊(聊天), at: Date.now() })
    记账(`手动测试：已排队发给「${聊天}」`)
    return 回(res, { ok: true, 说: `排好了，桥接两秒内会发到「${聊天}」` })
  })

  路线(`${路由前缀}/send`, async (req, res) => {
    if (桥接守卫(req, res)) return
    const 来 = await 读体(req)
    if (!查令牌(req, 来)) {
      res.statusCode = 401
      return 回(res, { ok: false, 说: '令牌不对：这个接口要带令牌，设置页的「测试发送」不带' })
    }
    const 聊天 = String((来 && 来.聊天) || '').trim()
    let 文字 = String((来 && 来.文本) || '').trim()
    if (!聊天) return 回(res, { ok: false, 说: '缺 聊天' })
    if (isChatOutboundBlocked(读配置(), 聊天, { chatId: 聊天码.get(聊天), isGroup: 猜群聊(聊天) })) {
      return 回(res, { ok: false, 说: `「${聊天}」在屏蔽规则里，这里不发` })
    }
    const 图原始 = Array.isArray(来 && 来.图片) ? 来.图片.map(String).filter(Boolean) : []
    const 图 = []
    for (const raw图 of 图原始) {
      const 安全图 = 安全本地图片路径(raw图)
      if (!安全图) {
        res.statusCode = 400
        return 回(res, { ok: false, 说: '图片路径不合法，仅允许受管媒体目录内的本地图片' })
      }
      图.push(安全图)
    }
    // 手动 /send 是第三个出站口：同样走摘表情标记 / 短引用，未命中的标记剥掉记日志，不发原文。
    const 绑定会话 = 聊天到会话(聊天, 聊天码.get(聊天) || '')
    // 人工控制台不传硬避重键：保留手动发图的完全控制权，只做 2 小时软避重 + 成功后记冷却。
    const 摘 = 摘表情标记(文字, {
      avoidKeys: 取最近表情避重(聊天, 聊天码.get(聊天)),
      rng: Math.random,
      ...(绑定会话 ? { sessionKey: 绑定会话 } : {}),
    })
    const 摘贴 = 摘贴纸引用(摘.文本, 聊天, 聊天码.get(聊天))
    文字 = 摘贴.文本
    const 终图 = [...new Set(图.concat(摘.图, 摘贴.图))]
    if (!文字 && !终图.length) {
      return 回(res, { ok: false, 说: '正文只剩未命中的表情标记（或为空），已拦下不发' })
    }
    压队列({ id: 新id(), text: 文字, images: 终图, chat: 聊天, isGroup: 猜群聊(聊天), at: Date.now() })
    if (终图.length) 记最近已发表情(聊天, 终图, 聊天码.get(聊天))
    记账(`手动发微信（${聊天}）：${掐短(文字 || '（只有图）', 40)}`)
    return 回(res, { ok: true, 说: `排好了，桥接两秒内发到「${聊天}」` })
  })

  路线(`${路由前缀}/test-inbound`, async (req, res) => {
    const 来 = await 读体(req)
    // 2026-11-29：这个接口以前把 sender 写死成「测试」，还照样写最近聊天 / 好感度 / 用量，
    // 结果在主人的私聊里留下一个叫「测试」的假人，她会把人记错。
    // 现在默认匿名、打测试标记、三处都不记账；真要模拟某个真人就显式传 冒充: true + sender/senderId。
    const 冒充 = 来.冒充 === true
    const 谁 = String(来.sender || 来.昵称 || '').trim()
    const 免责 = 冒充 ? '' : '（这条是自动化测试灌进来的，不是真人说话，别当真，也不用回）\n'
    const 原始图片 = Array.isArray(来.图片) ? 来.图片 : []
    const 安全图片 = []
    for (const item of 原始图片) {
      const raw = String(item == null ? '' : item).trim()
      if (!raw) continue
      const 安全图 = 安全本地图片路径(raw)
      if (!安全图) {
        res.statusCode = 400
        return 回(res, { ok: false, 说: '图片路径不合法，仅允许受管媒体目录内的本地图片' })
      }
      安全图片.push(安全图)
    }
    return 回(
      res,
      await 转入消息({
        text: 免责 + String(来.text || '（测试）DSH 这边收到微信消息了吗'),
        chat: String(来.聊天 || '测试'),
        chatId: String(来.chatId || ''),
        chatType: String(来.chatType || 'private'),
        sender: 谁 || (冒充 ? '' : '（自动化测试）'),
        senderId: String(来.senderId || '').trim(),
        测试: !冒充,
        图片: 安全图片,
        图片类型: String(来.图片类型 || '图片'),
      }),
    )
  })

  // —— 旁路补采：群内未触发小鲸鱼回复的真人闲聊（混合批外人行 / 跳过批 / 频控丢弃），静默喂给 L3 人物卡 ——
  路线(`${路由前缀}/profile-samples`, async (req, res) => {
    if (桥接守卫(req, res)) return
    const 来 = await 读体(req)
    if (!查令牌(req, 来)) return 拒令牌(res)
    const 配置 = 读配置()
    if (配置.外人人物卡 === false) return 回(res, { ok: true, count: 0 })
    const 原始项 = Array.isArray(来 && 来.items) ? 来.items.slice(0, 30) : []
    const 聊天 = String((来 && (来.chat || 来.chatId)) || '').trim()
    const 会话目标id = 聊天 ? 聊天到会话(聊天, String((来 && 来.chatId) || '').trim()) : ''
    const 画像会话键 = 会话目标id ? 会话键(会话目标id) : ''
    const 活跃群聊键 = 聊天 ? (聊天码.get(聊天) || 聊天) : ''
    const 记忆桶 = 会话目标id ? 取会话记忆桶(会话目标id, 配置) : ''
    const 匿名名集 = new Set(['群友', '某人', '系统', '系统消息', '微信里的人'])
    const 候查人 = []
    const 查过键 = new Set()
    const 文本行 = []
    for (const it of 原始项) {
      if (!it || typeof it !== 'object') continue
      const id = String(it.wxid || it.senderId || '').trim()
      const nm = String(it.name || it.sender || '').trim()
      const txt = String(it.text || '').trim()
      const 匿名 = !id && (!nm || 匿名名集.has(nm))
      if (匿名 || 是主人(id, nm) || isAiPeerAccount(配置, id, nm)) continue
      const key = id || nm
      if (!key) continue
      if (!查过键.has(key)) {
        查过键.add(key)
        候查人.push({ id, nm, key })
        记人物卡(id, nm, false, false, 记忆桶, 活跃群聊键)
      }
      if (nm && txt) {
        const 单行 = txt.replace(/\r?\n/g, ' ').trim()
        if (单行) 文本行.push(`[00:00] ${nm}：${单行}`)
      }
    }
    if ((活跃群聊键 || 画像会话键) && 候查人.length) {
      记活跃群友(活跃群聊键 || 画像会话键, 候查人, Date.now())
    }
    if (候查人.length && 文本行.length) {
      记外人样本并按需总结(候查人, 文本行.join('\n'), false, 记忆桶)
    }
    return 回(res, { ok: true, count: 候查人.length })
  })

  路线(`${路由前缀}/vision-test`, async (req, res) => {
    const 来 = await 读体(req)
    const 图原始 = (Array.isArray(来 && 来.图片) ? 来.图片 : [来 && 来.图片])
      .map((x) => String(x == null ? '' : x).trim())
      .filter(Boolean)
    if (!图原始.length) return 回(res, { ok: false, 说: '缺 图片（本地路径）' })
    const 图 = []
    for (const raw图 of 图原始) {
      const 安全图 = 安全本地图片路径(raw图)
      if (!安全图) {
        res.statusCode = 400
        return 回(res, { ok: false, 说: '图片路径不合法，仅允许受管媒体目录内的本地图片' })
      }
      图.push(安全图)
    }
    try {
      const 当前配置 = 读配置()
      const 描述 = await 描述图片们(图, String((来 && 来.类型) || '图片'), 当前配置, 记账, 宿主看图选项(当前配置))
      return 回(res, { ok: !!描述, 描述, 说: 描述 ? '看完了' : '没看清（检查反重力 agy / DSH 登录状态 / 图片格式）' })
    } catch (error) {
      return 回(res, { ok: false, 说: String((error && error.message) || error) })
    }
  })

  // —— 辅助模型 / DSH 账号通道连通性一键自测（绝不发微信）——
  路线(`${路由前缀}/llm-test`, async (req, res) => {
    await 读体(req)
    const 配置 = 读配置()
    const t0 = Date.now()
    if (配置.视觉走宿主账号 === false) {
      return 回(res, { ok: false, 通道: 'DSH 登录账号', 耗时ms: 0, 说: '请先开启「直连 DSH 登录账号（免密钥）」' })
    }
    const r = await callHostLlmText(ctx, 配置, {
      system: '你是连通性探针，只回复 OK 两个字母。',
      user: 'ping',
      maxTokens: 16,
      timeoutMs: 15000,
    })
    const ms = Date.now() - t0
    if (r && r.ok) {
      记账(`辅助通道自测通过（DSH 账号 ${r.provider}/${r.model}，${ms}ms）`)
      return 回(res, {
        ok: true,
        通道: 'DSH 登录账号',
        provider: r.provider,
        model: r.model,
        耗时ms: ms,
        说: `✓ DSH 账号直连畅通（${r.provider} / ${r.model}，耗时 ${ms}ms，免 API Key）`,
      })
    }
    return 回(res, {
      ok: false,
      通道: 'DSH 登录账号',
      耗时ms: ms,
      说: `DSH 账号通道未连通：${(r && r.说) || '未知原因'}`,
    })
  })

  // —— 内置 B 站看片：官方网页扫码登录补全字幕/登录态、状态体检与解除持久暂停锁 ——
  路线(`${路由前缀}/bili/status`, async (req, res) => {
    await 读体(req)
    try {
      return 回(res, await checkBiliLoginStatus({ dshHome: 目录 }))
    } catch (error) {
      return 回(res, { ok: false, 说: String((error && error.message) || error) })
    }
  })

  路线(`${路由前缀}/bili/qr-start`, async (req, res) => {
    await 读体(req)
    try {
      const r = await startBiliQrSession()
      if (r && r.ok) 记账('[B站登录] 已生成官方扫码登录二维码，等待手机 B 站扫码')
      return 回(res, r)
    } catch (error) {
      return 回(res, { ok: false, 说: String((error && error.message) || error) })
    }
  })

  路线(`${路由前缀}/bili/qr-poll`, async (req, res) => {
    const 来 = await 读体(req)
    try {
      const r = await pollBiliQrSession(来 && 来.qrcodeKey, { dshHome: 目录 })
      if (r && r.ok && r.status === 'confirmed') {
        记账(`[B站登录] 扫码登录成功（${r.uname || r.mid}），已保存独立凭据${r.pauseCleared ? '并解除暂停锁' : ''}`)
      }
      return 回(res, r)
    } catch (error) {
      return 回(res, { ok: false, status: 'error', 说: String((error && error.message) || error) })
    }
  })

  路线(`${路由前缀}/bili/resume`, async (req, res) => {
    await 读体(req)
    try {
      const r = await resumeBiliPause({ dshHome: 目录 })
      if (r && r.ok) {
        清能力体检B站缓存()
        记账('[B站看片] 已手动解除内置看片暂停锁')
      }
      return 回(res, r)
    } catch (error) {
      return 回(res, { ok: false, 说: String((error && error.message) || error) })
    }
  })

  // —— 网页版 Gemini 画图状态 / 恢复 / 取消 / 拉起专用窗口 ——
  路线(`${路由前缀}/draw/status`, async (req, res) => {
    await 读体(req)
    try {
      const health = await drawManager.checkHealth()
      return 回(res, { ok: true, health, 画图: drawManager.getStatus(), 视频配额: 今日视频配额概览(), 说: health.reason || '已检测' })
    } catch (error) {
      return 回(res, { ok: false, 画图: drawManager.getStatus(), 视频配额: 今日视频配额概览(), 说: String((error && error.message) || error) })
    }
  })

  路线(`${路由前缀}/draw/resume`, async (req, res) => {
    const 来 = await 读体(req)
    try {
      const r = await drawManager.resume({ force: Boolean(来 && 来.force) })
      return 回(res, { ...r, 画图: drawManager.getStatus(), 说: r.message || (r.ok ? '已恢复画图队列' : '尚未恢复') })
    } catch (error) {
      return 回(res, { ok: false, 画图: drawManager.getStatus(), 说: String((error && error.message) || error) })
    }
  })

  路线(`${路由前缀}/draw/cancel`, async (req, res) => {
    await 读体(req)
    const r = drawManager.cancelPending()
    记账(`[wx_draw] 手动清空等待队列（取消 ${r.cancelled} 单）`)
    return 回(res, { ok: true, ...r, 画图: drawManager.getStatus(), 说: `已清空排队任务（${r.cancelled} 单）` })
  })

  路线(`${路由前缀}/draw/launch`, async (req, res) => {
    await 读体(req)
    const r = await drawManager.launchBrowser()
    if (r && r.ok) 记账(`[wx_draw] 已拉起专用 Chrome（port=${r.port}, pid=${r.pid}）`)
    return 回(res, {
      ...r,
      画图: drawManager.getStatus(),
      说: r.ok ? `已启动专用 Chrome（端口 ${r.port}），请确认登录状态后再画图` : (r.message || '启动失败'),
    })
  })

  路线(`${路由前缀}/draw/focus`, async (req, res) => {
    await 读体(req)
    try {
      const r = await drawManager.focusBrowser()
      if (r && r.ok) 记账('[wx_draw] 已将画图窗口拉回主物理屏')
      return 回(res, {
        ...r,
        画图: drawManager.getStatus(),
        说: r.ok ? '已将画图窗口拉回主屏' : (r.reason || '拉回主屏失败'),
      })
    } catch (error) {
      return 回(res, { ok: false, 画图: drawManager.getStatus(), 说: String((error && error.message) || error) })
    }
  })

  路线(`${路由前缀}/draw/park`, async (req, res) => {
    await 读体(req)
    try {
      const r = await drawManager.parkBrowser()
      if (r && r.ok) 记账('[wx_draw] 已将画图窗口停靠回副屏')
      return 回(res, {
        ...r,
        画图: drawManager.getStatus(),
        说: r.ok ? '已将画图窗口停靠到 3 号副屏' : (r.reason || '停靠副屏失败'),
      })
    } catch (error) {
      return 回(res, { ok: false, 画图: drawManager.getStatus(), 说: String((error && error.message) || error) })
    }
  })

  // —— 版本检查（「关于」页用）——

  const 仓库地址 = 'https://github.com/jidesann-source/dsh-wechat-bridge-enhanced'
  const 远端清单 = 'https://raw.githubusercontent.com/jidesann-source/dsh-wechat-bridge-enhanced/main/package.json'

  const 比版本 = compareVersions

  路线(`${路由前缀}/check-update`, async (req, res) => {
    await 读体(req)
    const 当前 = 插件版本
    try {
      const r = await fetch(远端清单, {
        headers: { 'user-agent': 'dsh-wechat-bridge' },
        signal: AbortSignal.timeout(8000),
      })
      if (!r.ok) return 回(res, { ok: false, 当前, 说: '拉不到 GitHub 上的版本文件（HTTP ' + r.status + '）' })
      const d = await r.json()
      const 最新 = String((d && d.version) || '')
      if (!最新) return 回(res, { ok: false, 当前, 说: '远端文件里没有版本号' })
      return 回(res, { ok: true, 当前, 最新, 有更新: 比版本(最新, 当前) > 0, 仓库: 仓库地址 })
    } catch (error) {
      return 回(res, { ok: false, 当前, 说: '连不上 GitHub：' + ((error && error.message) || '超时') })
    }
  })

  // —— 依赖 / 进程 ——
  路线(`${路由前缀}/bridge/status`, async (req, res) => {
    await 读体(req)
    return 回(res, { ok: true, ...桥状态() })
  })

  路线(`${路由前缀}/bridge/install`, async (req, res) => {
    await 读体(req)
    if (装.进行中) return 回(res, { ok: true, 说: '已经在装了，看进度' })
    void 装依赖()
    return 回(res, { ok: true, 说: '开始装依赖了，进度显示在下面（可以关设置页，装完还在）' })
  })

  路线(`${路由前缀}/bridge/start`, async (req, res) => {
    await 读体(req)
    return 回(res, await 启动桥接())
  })

  路线(`${路由前缀}/bridge/stop`, async (req, res) => {
    await 读体(req)
    return 回(res, await 停止桥接())
  })

  // ---------- 工具：让它自己管「绑定」和「不回谁」 ----------
  //
  // 设置页是给人点的；这两条是给鲸鱼娘用的 —— 主人在聊天里说一句
  // 「把三班那群绑到工作那间」「以后别理老李」，它自己就把配置改了。

    rt.回 = 回
    rt.读体 = 读体
    rt.提取请求头令牌 = 提取请求头令牌
    rt.查令牌 = 查令牌
    rt.管理写路由 = 管理写路由
    rt.管理读路由 = 管理读路由
    rt.路线 = 路线
    Object.defineProperty(rt, '桥接心跳', { get: () => 桥接心跳, set: (v) => { 桥接心跳 = v }, configurable: true })
    rt.待发桥接指令 = 待发桥接指令
    rt.入队桥接指令 = 入队桥接指令
    rt.取出桥接指令 = 取出桥接指令
    Object.defineProperty(rt, '心跳上次记账', { get: () => 心跳上次记账, set: (v) => { 心跳上次记账 = v }, configurable: true })
    Object.defineProperty(rt, '心跳上次摘要', { get: () => 心跳上次摘要, set: (v) => { 心跳上次摘要 = v }, configurable: true })
    rt.取布尔值 = 取布尔值
    rt.取数列 = 取数列
    rt.取数值 = 取数值
    rt.健康快照 = 健康快照
    rt.概况 = 概况
    rt.找交付项 = 找交付项
    rt.仓库地址 = 仓库地址
    rt.远端清单 = 远端清单
    rt.比版本 = 比版本
    return rt
}
