import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync, renameSync, unlinkSync, copyFileSync, statSync, realpathSync, readdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, resolve, sep, basename as 取文件名 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash, randomBytes } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { 看图详情, 描述图片们, 预热图片们, 准备图片, 计算图片视觉指纹, 批量计算图片视觉指纹, flushVisionCacheSync } from '../vision.js'
import { 描述图片明细们 } from '../vision.js'
import { checkBiliLoginStatus, startBiliQrSession, pollBiliQrSession, resumeBiliPause } from '../bili_qr.js'
import { listHostLlmCatalog, callHostLlmText, callHostLlmVision } from '../host_llm.js'
import { createAgyRunner, resolveAgyBinary } from '../agy_runner.js'
import { createAgyMcpBridge, createAgyAcpPool } from '../agy_acp.js'
import { appendRotatingLog, compareVersions, sanitizeConfigForExport, mergeImportedSafeConfig, shouldLogHeartbeat, atomicWriteFileSync, atomicWriteJsonSync, readJsonWithBackup } from '../host_ops.js'
import { createHostLogger } from '../host_logger.js'
import { createDrawWebManager } from '../draw_web.js'
import { evaluateAutonomousDrawGate } from '../draw_audit.js'
import {
  normalizeConfig,
  SYSTEM_BLOCK_CHATS,
  normalizeBlockRules,
  upsertBlockRule,
  removeBlockRule,
  isChatOutboundBlocked,
  stripSilenceHost,
  resolveToolGate,
  extractMemeTags,
  composeWxSayText,
  extractFallbackMemeFromReply,
  fuzzyMatchMemeCaption,
  dedupeMemeCatalogEntries,
  searchMemeCatalog,
  filterEnabledMemes,
  collectAllReferencedMemePackIds,
  filterMemesForPersona,
  filterStolenItemsForPersona,
  extractStickerRefs,
  normalizeStickerHandle,
  buildStickerRefHint,
  isStickerPathAllowed,
  buildStickerLearnMeta,
  sanitizeMemeTag,
  sanitizeMemeText,
  shouldAllowStickerLearn,
  parseMultiImageDescriptions,
  parseVisionImageCategory,
  normalizeInboundMediaItems,
  injectMediaDescriptionsIntoText,
  classifyInboundMediaBranch,
  refineStolenCaption,
  parseRefinedStickerMeta,
  buildStealAuditPrompt,
  parseStealAuditResult,
  isMemeEntryUntagged,
  normalizeStolenStickerStore,
  findStolenByMd5,
  findDuplicateCandidate,
  normalizeVisualHashHex,
  提取偷图包Id,
  countStolenToday,
  recordStickerHeat,
  upsertStolenSticker,
  bumpStolenUseCount,
  removeStolenSticker,
  isStickerBlocked,
  addBlockedSticker,
  upsertPendingSticker,
  removePendingSticker,
  resolveStolenMemeUrl,
  summarizeStolenStickers,
  pickMemeNudgeCandidates,
  buildMemeNudgeHint,
  shouldNudgeMeme,
  recordMemeReply,
  resolveChatId,
  resolveTurnOutboxPlan,
  calcTypingDelayMs,
  pruneExpiredOutbox,
  filterRestoredOutbox,
  ackSucceeded,
  matchDeliveryRecord,
  planRetryOnFailure,
  cancelGroupTail,
  upsertPersonProfile,
  normalizeNickname,
  normalizeNicknameList,
  resolveSpeakerDisplayName,
  annotateIncomingSpeakerNames,
  resolveChatByNickname,
  resolveProfileByTarget,
  detectProfileRename,
  formatRenameNotice,
  formatProfileHint,
  queryPersonProfiles,
  filterPersonProfilesByChatDomain,
  shouldInjectProfileHint,
  buildChineseThinkAnchor,
  checkSessionBloat,
  pruneVisionCache,
  parseMpWeixinUrl,
  normalizeMpImageUrl,
  extractMpArticle,
  parseBiliOpusUrl,
  normalizeBiliImageUrl,
  extractBiliOpusFromHtml,
  extractBiliDynamicFromApi,
  parseTiebaPostUrl,
  normalizeTiebaImageUrl,
  extractTiebaThreadFromApi,
  parseGithubUrl,
  formatGithubPayload,
  parseDoubanUrl,
  normalizeDoubanImageUrl,
  extractDoubanFromHtml,
  parseReadableArticleUrl,
  parseReminderTime,
  formatReminderTime,
  normalizeReminderList,
  validateReminderCreate,
  pickDueReminders,
  resolveMentionTarget,
  extractLeadingMentionsFromText,
  extractMentionedProfilesFromText,
  isAllowedForeignTool,
  buildMediaToolHint,
  shouldAutoRotateSession,
  readRotationProgress,
  recordRotationProgress,
  recordContextPressure,
  markSessionRotated,
  selectStartupRotations,
  pruneRotationState,
  buildRotateTitle,
  buildRotateHandoff,
  serializeRecentDialogs,
  hydrateRecentDialogs,
  buildRestartHandoff,
  parseMasterRotateCommand,
  formatMasterRotateReply,
  parseMasterCommand,
  extractMasterCommandBody,
  isUsageQueryCommand,
  formatMasterHelpReply,
  formatMasterStatusReply,
  classifyTurnError,
  resolveSessionModelFallback,
  GROUP_SLIM_TOOLS,
  shouldSlimGroupTools,
  resolveFallbackBoundChat,
  extractContinueChatDirective,
  resolveGroupToolAllowlist,
  stripUnknownToolsFromError,
  lockGroupToolAllowlist,
  extractSpeakerSamples,
  shouldSummarizeProfile,
  normalizeProfileSampleBucket,
  pushProfileSample,
  sanitizeProfileSamplesTable,
  pruneProfileSamples,
  buildProfileSummaryPrompt,
  parseProfileSummaryJson,
  readGroupMemoryExcerpt,
  normalizeDailyTime,
  formatLocalDateStr,
  sampleDiaryForDigest,
  buildGroupDigestPrompt,
  parseGroupDigestLines,
  parseGroupMemoryMarkdown,
  mergeGroupMemoryMarkdown,
  shouldRunDailyDigest,
  buildOwnerDailyBriefing,
  BUILTIN_CHAT_BASE_PROMPT,
  BRIDGE_PROTOCOL_PROMPT,
  buildBridgeProtocolPrompt,
  composeBootContextWithBudget,
  hasSubstantiveProfileInfo,
  stripRepliedDirective,
  DEFAULT_PERSONA_FALLBACK,
  shouldInjectChatBase,
  shouldInjectBridgeProtocol,
  evaluateBridgeCapabilities,
  isAnonymousSpeakerKey,
  extractMoodDirectives,
  resolveProfileMood,
  applyProfileMoodUpdate,
  shouldColdSkipGroupMessage,
  isAiPeerAccount,
  extractNicknameDirectives,
  parseWxSayNicknameArg,
  applyProfileNicknameUpdate,
  detectBiliToolFromNames,
  resolveBiliCapability,
  evaluateAgyQuota,
  resolvePersonaEngine,
  decideAgyChatWorker,
  buildAgySystemPrompt,
  checkAdminHttpAccess,
  sanitizeLoneSurrogates,
  sanitizePersonaId,
  normalizePersonaList,
  parsePersonaDshModel,
  resolveRotateModelCandidates,
  findPersonaByQuery,
  findPersonaByWorkspace,
  resolvePersonaMemoryBucket,
  buildPersonaProfileFilename,
  formatMasterPersonaListReply,
  formatMasterPersonaSwitchReply,
  buildChatMentionMap,
  matchMasterAutoSwitchPersona,
  buildDrawWebConfig,
  prepareDrawPrompt,
  buildDrawPromptInstruction,
  pickRandomDrawStyle,
  buildDrawHistoryEntry,
  pushDrawHistory,
  buildDrawDiversityHint,
  extractDrawRefHandles,
  shouldAutoAttachSelfRef,
  resolveAutoDrawRefHandles,
  detectDrawChibiVariant,
  normalizeDrawCastList,
  buildDrawRefusalGuidance,
  formatDrawAsyncFallbackText,
  getLocalDateKey,
  normalizeVideoQuotaState,
  evaluateVideoQuotaGate,
  consumeVideoQuota,
  evaluateDrawMoodGate,
  buildDrawMoodRefusalGuidance,
} from '../host_logic.js'
import { 插件根, 桥脚本, 目录, 配置文件, 日志目录, 宿主日志文件, 桥接日志文件, 宿主事件日志文件, 桥接事件日志文件, 最近对话文件, 贴纸目录, 入站图目录, 出站画图目录, 客串立绘索引文件, 默认画图Chrome目录, 偷图索引文件, 待审贴纸目录, 临时导入目录, 近期表情冷却文件, 视频配额文件, 虚拟环境, 路由前缀, 插件版本, 日志上限, 进程日志上限, 唤醒窗口, 依赖包, 核心依赖, 默认配置, 空轮, 掐短, 会话键, 环形, 时间戳, 串们, 是对象, AGY_WECHAT_TOOL_NAMES, AGY_BILI_TOOL_NAMES, AGY_ALLOWED_TOOL_NAMES, 深拷贝JSON值, normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota } from './constants.js'

function installRuntime(rt) {
    const ctx = rt.ctx
  let 当前本机微信名 = ''
  const 活跃Trace表 = new Map()
  let __ho_日志配置读取中 = false
  const log = createHostLogger({
    logDir: 日志目录,
    hostLogFile: 宿主日志文件,
    bridgeLogFile: 桥接日志文件,
    hostEventsFile: 宿主事件日志文件,
    bridgeEventsFile: 桥接事件日志文件,
    legacyHostLogFile: join(目录, 'wechat-bridge-host.log'),
    getConfig: () => {
      if (__ho_日志配置读取中) return 默认配置
      __ho_日志配置读取中 = true
      try {
        return 读配置()
      } catch (error) {
        return 默认配置
      } finally {
        __ho_日志配置读取中 = false
      }
    },
    ctxLogger: ctx.logger || null,
  })
  const 记账 = (t) => {
    return log.legacy(t)
  }

  // ---------- 配置 ----------

  /**
   * 归一化全部交给 lib/host_logic.js：先拷贝原对象，再覆盖标准已知键。
   * 这样设置页保存时不会把「批量群 / 表情标记 / 群过期秒 / 上线撒娇」以及
   * 用户手写在 json 里的高级自定义键悄悄抹掉。
   */
  const 归一化 = (o) => normalizeConfig(o, 默认配置)

  const 读配置 = () => {
    const res = readJsonWithBackup(配置文件)
    if (res.ok && res.data) {
      if (res.recoveredFromBackup) {
        记账('⚠ 主配置文件损坏，已自动从 .bak 备份恢复')
      }
      return 归一化(res.data)
    }
    return 归一化(默认配置)
  }

  const 写配置 = (c) => {
    try {
      const ok = atomicWriteJsonSync(配置文件, c, { spaces: 2, backup: true })
      if (ok) {
        try { 人设表情表缓存.clear() } catch (error) {}
      }
      return ok
    } catch (error) {
      记账(`配置写不进去：${String((error && error.message) || error)}`)
      return false
    }
  }

  // ---------- 反重力强多模态看图运行器 ----------

  const 用量文件 = join(目录, 'wechat-bridge-usage.json')

  const 读用量 = () => {
    try {
      const o = JSON.parse(readFileSync(用量文件, 'utf8').replace(/^\uFEFF/, ''))
      if (o && typeof o === 'object' && o.users && typeof o.users === 'object') return o
    } catch (error) {}
    return { users: {} }
  }

  const 写用量 = (u) => {
    try {
      return atomicWriteJsonSync(用量文件, u, { spaces: 2 })
    } catch (error) {
      return false
    }
  }

  const 今天键 = () => {
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }

  const 空格桶 = (u) => ({
    input: Number(u && u.input) || 0,
    output: Number(u && u.output) || 0,
    cacheRead: Number(u && u.cacheRead) || 0,
    turns: Number(u && u.turns) || 0,
  })

  const 加桶 = (a, b) => ({
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    turns: a.turns + b.turns,
  })

  /** 把一条 usage 记到某人头上 */
  const 记用量 = (谁id, 谁名, usage) => {
    if (!usage) return
    const 本 = {
      input: Number(usage.inputTokens) || 0,
      output: Number(usage.outputTokens) || 0,
      cacheRead: Number(usage.cacheReadTokens) || 0,
      turns: 1,
    }
    if (!本.input && !本.output && !本.cacheRead) return
    const 账 = 读用量()
    const 人键 = String(谁id || 谁名 || 'local')
    const 人 = 账.users[人键] || { name: 谁名 || '本地', input: 0, output: 0, cacheRead: 0, turns: 0, days: {} }
    人.name = 谁名 || 人.name
    const 总 = 加桶(空格桶(人), 本)
    人.input = 总.input
    人.output = 总.output
    人.cacheRead = 总.cacheRead
    人.turns = 总.turns
    人.last = Date.now()
    人.days = 人.days && typeof 人.days === 'object' ? 人.days : {}
    const 日键 = 今天键()
    人.days[日键] = 加桶(空格桶(人.days[日键]), 本)
    const 日们 = Object.keys(人.days).sort()
    while (日们.length > 60) delete 人.days[日们.shift()]
    账.users[人键] = 人
    写用量(账)
  }

  const 多少数 = (n) => {
    const v = Number(n) || 0
    if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 亿'
    if (v >= 1e4) return (v / 1e4).toFixed(2) + ' 万'
    return String(Math.round(v))
  }

  const 缓存命中率 = (u) => {
    const inp = Number(u && u.input) || 0
    const cr = Number(u && u.cacheRead) || 0
    const den = inp + cr
    if (den <= 0) return '0%'
    return `${Math.round((cr / den) * 100)}%`
  }

  /** 谁在问就回谁的 token 账；主人问的时候额外带一行总计 */
  const 用量报告 = (_配置, 谁id, 谁名, 全体) => {
    const 账 = 读用量()
    const 人 = 账.users[String(谁id || '')] || 账.users[String(谁名 || '')] || null
    const 行 = []
    if (人) {
      const 总 = 空格桶(人)
      const 日 = 空格桶(人.days && 人.days[今天键()])
      const 名 = 人.name || 谁名 || '你'
      const 总量 = 总.input + 总.output + 总.cacheRead
      行.push(`${名}：累计 ${总.turns} 轮（总 ${多少数(总量)} tokens，缓存命中 ${缓存命中率(总)}）`)
      行.push(`输入 ${多少数(总.input)} / 输出 ${多少数(总.output)} / 缓存读 ${多少数(总.cacheRead)}`)
      if (日.turns) {
        const 日量 = 日.input + 日.output + 日.cacheRead
        行.push(`今天 ${日.turns} 轮（共 ${多少数(日量)} tokens，缓存命中 ${缓存命中率(日)}）`)
      }
    } else {
      行.push(`${谁名 || '你'}：还没有记录`)
    }
    if (全体) {
      let 合 = { input: 0, output: 0, cacheRead: 0, turns: 0 }
      for (const k of Object.keys(账.users)) 合 = 加桶(合, 空格桶(账.users[k]))
      const 合量 = 合.input + 合.output + 合.cacheRead
      行.push(`全部 ${合.turns} 轮（总 ${多少数(合量)} tokens，缓存命中 ${缓存命中率(合)}）`)
    }
    return 行.join('\n')
  }

  // ---------- 会话 ----------

  const 会话清单 = () => {
    const 出 = []
    try {
      const 归档 = new Set()
      try {
        const 登记 = ctx.workspaceRegistry || ctx.get('workspaceRegistry')
        for (const x of (登记 && 登记.archivedSessionIds) || []) 归档.add(String(x))
      } catch (error) {}
      const 会话服务 = ctx.get('sessions')
      const 标题服务 = ctx.get('sessionTitle')
      if (会话服务 && typeof 会话服务.list === 'function') {
        for (const s of 会话服务.list()) {
          if (归档.has(String(s.id))) continue
          let 标题 = ''
          try {
            const 快照 = 标题服务 && typeof 标题服务.get === 'function' ? 标题服务.get(s) : undefined
            标题 = 快照 && 快照.title ? String(快照.title) : ''
          } catch (error) {}
          出.push({ id: String(s.id), 标题 })
        }
      }
    } catch (error) {}
    return 出
  }

  const 找agent = (id) => {
    const 原 = String(id == null ? '' : id).trim()
    if (原 === '') return undefined
    const 候选 = [原]
    if (原.startsWith('session-')) 候选.push(原.slice('session-'.length))
    else 候选.push('session-' + 原)
    for (const 一个 of 候选) {
      try {
        const a = ctx.agents.get(一个)
        if (a !== undefined) return a
      } catch (error) {}
    }
    return undefined
  }

  const 新id = () => {
    try {
      return randomUUID()
    } catch (error) {
      return 'wx-' + Date.now() + '-' + Math.random().toString(36).slice(2)
    }
  }

  const 提取正文 = (message) => {
    if (!message) return ''
    const c = message.content
    if (typeof c === 'string') return c
    if (!Array.isArray(c)) return ''
    return c
      .filter((x) => x && x.type === 'text' && typeof x.text === 'string')
      .map((x) => x.text)
      .join('')
  }

  /** 判断一条 assistant 消息是否带工具调用（如 wx_say / web_search），避免空正文被误判为 [不回]。 */
  const 含工具调用 = (message) => {
    if (!message || typeof message !== 'object') return false
    if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) return true
    if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) return true
    const c = message.content
    if (!Array.isArray(c)) return false
    return c.some(
      (x) =>
        x &&
        typeof x === 'object' &&
        (x.type === 'tool_use' ||
          x.type === 'tool_call' ||
          x.type === 'tool-call' ||
          x.type === 'function_call' ||
          Boolean(x.toolUse) ||
          Boolean(x.toolCall)),
    )
  }

  /** 从消息里抽本地图片路径（附件形式的图）。 */
  const 提取图 = (message) => {
    const out = []
    const c = message && message.content
    if (!Array.isArray(c)) return out
    for (const x of c) {
      if (!x || x.type !== 'image') continue
      const 候选 = [
        x.path,
        x.localPath,
        x.filePath,
        x.attachment && (x.attachment.hostPath || x.attachment.path || x.attachment.localPath),
      ]
      for (const p of 候选) {
        if (p && typeof p === 'string' && existsSync(p)) {
          out.push(p)
          break
        }
      }
    }
    return out
  }

  /** 正文里写的 markdown 图片也算（`![x](C:\a.png)` 或本机 DSH 服务的 `http://127.0.0.1:端口/...`），并从文字里摘掉，免得发出去一串路径。 */
  const 摘markdown图 = (text) => {
    const 图 = []
    const 剩 = String(text || '').replace(/!\[[^\]]*\]\(([^)\s]+)\)/g, (m, p) => {
      let q = String(p)
      if (q.startsWith('file:///')) q = decodeURIComponent(q.slice(8)).replace(/\//g, '\\')
      // 表情包插件给的是本机 HTTP 地址（127.0.0.1:端口/x-nekowhale-stickers/...），
      // 先记下来，发给微信前由 Python 那半下载成本地文件再发 —— 不然微信只会收到一行 markdown。
      if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i.test(q)) {
        图.push(q)
        return ''
      }
      if (existsSync(q)) {
        图.push(q)
        return ''
      }
      return m
    })
    return { 文本: 剩.trim(), 图 }
  }

  // ---------- 表情标记：[表情: 描述] → 真图 ----------
  //
  // dsh-meme 给所有会话的规则是「先取候选，再把 [表情: 描述] 抄进回复」——
  // 那是网页版的做法。微信这边要的是文件/URL，所以在这儿把标记翻成一张真图：
  //   ① 启动时、每 5 分钟拉一次 /dsh-memes-api，缓存「描述 → 图地址」
  //   ② 回复里扫到标记就按描述模糊找图，命中就把地址塞进图片队列、标记从正文里删掉
  //   ③ 没命中就把标记剥掉并记日志，绝不把 [表情: xxx] 原文发进微信（stripUnmatched）
  //   ④ 一条回复最多 1 张；配置里写 "表情标记": false 可以整个关掉
  const 人设表情表缓存 = new Map()
  const outbox = []
  const 出站队列文件 = join(目录, 'wechat-bridge-outbox.json')
  /**
   * 微信聊天名 → chatId（wxid_xxx / xxx@chatroom）。入站 /receive 带什么就记什么；
   * 出站每条消息都经 resolveChatId 带上它，给 Python 侧独立子窗做 AutomationId 唯一匹配。
   */
  const 聊天码 = new Map()

  // ---------- 收到过的表情包短引用（只在本聊天内可复发）----------
  // 桥接落盘后把 {handle, path} 随入站消息带上来；这里按「chatId 优先、聊天名兜底」
  // 建表。模型只能看到 8 位短号，不能看到路径；出站时再用 isStickerPathAllowed +
  // realpath 双重校验，防止 handle 被编造成任意本地文件。
  const 上一轮们 = new Map()
  const 已见入站Token = new Set()
  const 本轮已退测试轮 = new Set()
  const 记限Map = (map, key, val, limit = 400) => {
    if (!map || typeof map.set !== 'function') return
    if (map.has(key)) map.delete(key)
    map.set(key, val)
    while (map.size > limit) {
      const 最旧 = map.keys().next().value
      if (最旧 == null) break
      map.delete(最旧)
    }
  }
  const 清理轮态 = (键, { preserveReplyTarget = false, revertTest = false } = {}) => {
    if (!键) return
    上一轮们.set(键, 空轮())
    当前说话人.delete(键)
    当前原话.delete(键)
    if (revertTest) {
      const 测试剩 = (测试轮.get(键) || 0) - 1
      if (测试剩 > 0) 测试轮.set(键, 测试剩)
      else 测试轮.delete(键)
    }
    外人轮.delete(键)
    工具已发.delete(键)
    本轮续聊.delete(键)
    本轮已发图.delete(键)
    本轮只图.delete(键)
    本轮出站组.delete(键)
    轮来源.delete(键)
    主动搭话轮.delete(键)
    if (!preserveReplyTarget) {
      回给表.delete(键)
      回批表.delete(键)
    }
  }
  /** 这一轮是哪个微信用户说的 —— 用量记到他头上 */
  const 当前说话人 = new Map()
  /** 这一轮对方的原话（与当前说话人同生命周期清理） */
  const 当前原话 = new Map()
  /** 这一轮是「自动化测试」灌进来的（/test-inbound）：不记用量、不记好感度、不记最近聊天 */
  const 测试轮 = new Map()
  /** 这一轮是不是「主动搭话」自己起的头（跟微信无关，但话要说给主人听） */
  const 主动搭话轮 = new Map()
  const 已发轮 = new Set()
  /** 这一轮是「微信叫的」还是「本地自己聊的」——按轮记，别拿十分钟窗口糊弄 */
  const 轮来源 = new Map()
  const 唤醒时间 = new Map()
  const 回给表 = new Map()
  /** 这一轮是从哪一批（batchId）来的 —— 桥接用它归并 [不回] / 实际发言反馈 */
  const 回批表 = new Map()
  /** 2026-11-29：/test-inbound 匿名测试那一轮的回复，统一换成这句（不让她自由发挥） */
  const 测试固定句 = '收到～本鱼在的，测试信号满格。'

  /** 2026-11-30：桥接反馈队列。桥接来取消息时顺手把「[不回] / 实际发言」带回去。 */
  const 桥接反馈 = []

  // 摘沉默标记：统一交给 host_logic.stripSilenceHost。
  // 支持 [不回] / 【不回】 / （不回） / 纯「不回」；摘完空（或只剩标点）才算沉默。
  const 摘沉默 = (t) => stripSilenceHost(t)

  /** 同一批拆条共用一个 groupId；ack 失败时用它取消还没发出去的后续拆条。 */
  const 工具已发 = new Set()

  /**
   * 这一轮是否真的通过 wx_say / wx_sticker 发过图片。
   * turn/end 的「工具已发」分支靠它判断：只发了纯文字时，才需要从模型正文里
   * 兜底捞「它以为配了图」的表情意图；已经发过图就照旧跳过，绝不重复补发。
   */
  const 本轮已发图 = new Set()
  const 本轮续聊 = new Set()

  // 本轮实际只发出了图片/表情包（没有文字）：turn/end 用它补一条轻量最近回复占位。
  const 本轮只图 = new Set()

  // 本轮出站分组：键 -> { groupId, sentCount, chat }。同一轮多次 wx_say 复用一个组，
  // 让第二次及以后的调用也拿到 groupIndex >= 1 与拟人打字停顿。
  const 本轮出站组 = new Map()

  // ---------- 内存级聊天临时静音：仅本进程有效，到期自动清理 ----------
  // 键为规范化聊天标识（名字与 chatId 同时登记，任一命中即生效）；存储 { until, chat, chatId }。
  const 临时静音表 = new Map()
  const 静音键列表 = (聊天, 聊天id) => {
    const 键们 = []
    const 名 = String(聊天 == null ? '' : 聊天).trim()
    const 码 = String(聊天id == null ? '' : 聊天id).trim()
    if (名) 键们.push(`名:${名}`)
    if (码) 键们.push(`码:${码}`)
    return 键们
  }
  const 取聊天静音剩余 = (聊天, 聊天id, nowMs = Date.now()) => {
    let until = 0
    for (const k of 静音键列表(聊天, 聊天id)) {
      const 记 = 临时静音表.get(k)
      if (!记) continue
      const u = Number(记.until) || 0
      if (u > nowMs) {
        if (u > until) until = u
      } else {
        临时静音表.delete(k)
      }
    }
    return until > nowMs ? until - nowMs : 0
  }
  const 设置聊天静音 = (聊天, 聊天id, minutes) => {
    const 分 = Math.max(1, Math.min(1440, Number(minutes) || 30))
    const until = Date.now() + 分 * 60000
    for (const k of 静音键列表(聊天, 聊天id)) {
      临时静音表.set(k, { until, chat: 聊天, chatId: 聊天id })
    }
    return until
  }
  const 清除聊天静音 = (聊天, 聊天id) => {
    for (const k of 静音键列表(聊天, 聊天id)) 临时静音表.delete(k)
  }

  const 聊天到会话 = (聊天, 聊天id) => {
    const 配置 = 读配置()
    const 名 = String(聊天 == null ? '' : 聊天).trim()
    const 码 = String(聊天id == null ? '' : 聊天id).trim()
    // 绑定的左边既可以填「微信里显示的名字」，也可以填 wxid / xxx@chatroom。
    // 名字会被改备注、群里还可能有同名，所以底层那个码永远认一份 —— 填哪个都能对上。
    const 命中 = (配置.绑定 || []).find((b) => b.聊天 === 名 || (码 && b.聊天 === 码))
    return (命中 && 命中.会话) || 配置.默认会话 || ''
  }

  // ---------- 收消息：微信 → DSH ----------

  // 外人轮：这一轮是微信里「非主人」叫来的 —— 工具一律不许动（不是靠嘴劝，是硬拦）
  const 外人轮 = new Map()
  const 挂了工具闸 = new Set()
  // 本会话近期活跃的非主人群友（供群内暗记起/换外号识别「同群活跃目标」，防隔空乱改无关联系人）
  const 会话活跃群友 = new Map()
  const 记活跃群友 = (键, 列表, nowMs = Date.now()) => {
    if (!键 || !Array.isArray(列表) || !列表.length) return
    const 桶 = 会话活跃群友.get(键) || new Map()
    const 过期线 = nowMs - 12 * 3600_000
    for (const [k, v] of 桶.entries()) {
      if (!v || (Number(v.at) || 0) < 过期线) 桶.delete(k)
    }
    for (const p of 列表) {
      if (!p) continue
      const key = String(p.key || p.id || p.nm || '').trim()
      if (!key) continue
      桶.set(key, { id: String(p.id || '').trim(), name: String(p.nm || '').trim(), at: nowMs })
    }
    while (桶.size > 30) {
      const oldest = 桶.keys().next().value
      if (oldest === undefined) break
      桶.delete(oldest)
    }
    会话活跃群友.set(键, 桶)
  }
  const 取会话活跃群友键集 = (键, 现) => {
    const 集 = new Set()
    const nowMs = Date.now()
    const 过期线 = nowMs - 12 * 3600_000
    const 桶 = 键 ? 会话活跃群友.get(键) : null
    if (桶) {
      for (const [k, v] of 桶.entries()) {
        if (!v || (Number(v.at) || 0) < 过期线) continue
        集.add(k)
        if (v.id) 集.add(v.id)
        if (v.name) 集.add(v.name)
      }
    }
    if (现) {
      if (现.id) 集.add(String(现.id).trim())
      if (现.name) 集.add(String(现.name).trim())
    }
    return 集
  }
  const 取会话活跃外号目标 = (键, 表, 现) => {
    const 集 = new Set()
    const 加 = (v) => {
      const s = String(v == null ? '' : v).trim()
      if (s) 集.add(s)
    }
    const 活跃键 = 取会话活跃群友键集(键, 现)
    for (const k of 活跃键) 加(k)
    if (表 && typeof 表 === 'object') {
      for (const [wxid, 卡] of Object.entries(表)) {
        if (!卡 || typeof 卡 !== 'object') continue
        const 名 = String(卡.name || '').trim()
        if (!活跃键.has(wxid) && (!名 || !活跃键.has(名))) continue
        if (是主人(wxid, 名)) continue
        加(wxid)
        加(名)
        if (卡.nickname) 加(卡.nickname)
        if (Array.isArray(卡.nicknames)) {
          for (const n of 卡.nicknames) 加(n)
        }
        if (Array.isArray(卡.aliases)) {
          for (const a of 卡.aliases) 加(a)
        }
      }
    }
    return [...集]
  }

  // 认人看「微信里显示的名字」（昵称/备注），wxid 也认一份当补充。
  // 规矩：微信里叫什么就是谁，别看底层那串英文码。
  const 是主人 = (谁id, 谁名) => {
    const 名单 = 读配置().主人 || []
    if (!名单.length) return false
    return 名单.some((m) => m && ((谁id && m === 谁id) || (谁名 && m === 谁名)))
  }

  // 允许外人轮通过 read_image 打开的目录（仅限 B 站视频抽帧输出目录，严防读取本机其他文件）
  const 外人允许图目录 = [
    join(homedir(), '.dsh-fish', 'media'),
    join(homedir(), '.dsh-fish', 'watch'),
  ]
  // 外人轮轻量日限（防群友恶意刷爆额度；主人轮不走此计数）
  const 外人媒体日计 = { day: '', article: 0, video: 0, search: 0 }
  const 查外人媒体额度 = (名) =>
    consumeForeignMediaQuota(外人媒体日计, 名, new Date().toISOString().slice(0, 10))

  /** 外人工具统一闸：isAllowedForeignTool + 查外人媒体额度；同源于挂工具闸与 AGY MCP 桥。 */
  const 判外人工具拦截 = (名, 参, { 键 = '', 当前聊 = '', 现 = null } = {}) => {
    const 判 = isAllowedForeignTool(名, 参, {
      allowMediaRead: true,
      allowOutsiderRemind: 读配置().外人可用提醒 !== false,
      allowDraw: 读配置().允许画图 === true,
      stealMode: 读配置().偷图模式 || 'auto',
      currentChat: 当前聊 || (键 ? (回给表.get(键) || '') : ''),
      allowedImageDirs: 外人允许图目录,
      currentSpeakerId: 现?.id,
      currentSpeakerName: 现?.name,
    })
    if (!判.allowed) return 判.reason
    const 限 = 查外人媒体额度(名)
    if (限) return 限
    return ''
  }

  const 聊天文件 = join(目录, 'wechat-bridge-chats.json')
  let 聊天缓存 = null

  const 读聊天表 = () => {
    if (聊天缓存) return 聊天缓存
    let 行 = []
    try {
      const o = JSON.parse(readFileSync(聊天文件, 'utf8').replace(/^\uFEFF/, ''))
      if (Array.isArray(o)) 行 = o
      else if (o && Array.isArray(o.聊天)) 行 = o.聊天
    } catch (error) {
      行 = []
    }
    聊天缓存 = 行.filter((x) => x && String(x.名 || '').trim())
    return 聊天缓存
  }

  const 写聊天表 = (行) => {
    聊天缓存 = 行
    try {
      atomicWriteJsonSync(聊天文件, 行, { spaces: 2 })
    } catch (error) {}
  }

  // 出站 chatId 垫底：聊天表里已经记过 id 的，先补进映射 —— 宿主刚重启、还没等到
  // 新入站消息时，也能把 chatId 带给 Python 侧，不至于退化成按昵称找窗口。
  for (const x of 读聊天表()) {
    const 名 = String((x && x.名) || '').trim()
    const 码 = String((x && x.id) || '').trim()
    if (名 && 码) 记限Map(聊天码, 名, 码, 500)
  }

  /**
   * 每来一条微信消息记一笔：名字、底层 id、群还是私聊、谁说的、什么时候。
   * 设置页据此给下拉候选；改了备注也不怕对不上。
   */
  const 记最近聊天 = (名, id, 类型, 谁) => {
    const 真名 = String(名 || '').trim()
    if (!真名 || 真名 === '微信') return
    const 状 = String(类型 || '').includes('群') ? '群' : '私聊'
    const 表 = 读聊天表()
    const 旧条 = 表.find((x) => String(x.名) === 真名) || {}
    // 2026-11-29：顺手记这个群最近谁说过话，设置页加黑名单时直接点选，不用手打。
    const 说过 = Array.isArray(旧条.成员) ? 旧条.成员.slice() : []
    const 这谁 = String(谁 || '').trim()
    if (这谁 && 这谁 !== '微信') {
      const i = 说过.indexOf(这谁)
      if (i >= 0) 说过.splice(i, 1)
      说过.unshift(这谁)
    }
    const 旧 = 表.filter((x) => String(x.名) !== 真名)
    旧.unshift({
      名: 真名,
      // 2026-11-29：新来的 id 是空的时候别把原来记下的覆盖掉（/test-inbound 不传 chatId，
      // 之前把「主人A」的 wxid 冲成了空字符串，设置页和测试都跟着查不到）
      id: String(id || '').trim() || String(旧条.id || '').trim(),
      类型: 状,
      谁: 这谁,
      成员: 说过.slice(0, 20),
      最后: Date.now(),
    })
    写聊天表(旧.slice(0, 60))
  }

  const 最近聊天列 = () =>
    读聊天表()
      .slice()
      .sort((a, b) => Number(b.最后 || 0) - Number(a.最后 || 0))
      .slice(0, 40)
      .map((x) => ({
        名: String(x.名),
        id: String(x.id || ''),
        类型: String(x.类型 || '私聊'),
        成员: Array.isArray(x.成员) ? x.成员 : [],
        最后: Number(x.最后 || 0),
      }))

  // ---------- #3 外人轻量人物卡（绝不污染主人记忆）----------
  //
  // 只对「非主人、非自动化测试」的群友 / 私聊来客生效：
  //   { name, tags(<=5), note, count, lastSeen }
  // 没有标签或备注时不往上下文塞任何东西，避免每句话都多一行噪音。

  const 画像注入记录 = new Map() // 会话键 -> Map(人键 -> { hint, turn, at })
  const 会话入站计数 = new Map() // 会话键 -> 已转入的微信消息条数

  const 膨胀已提示 = new Set()

  const 刚轮换旧会话 = new Map() // oldKey -> { until, chat }，防轮换瞬间旧会话在跑的最后一轮被吞
  const 会话模型记录 = new Map()
  const 会话模型记录上限 = 500
  const 会话最近对话 = new Map()
  /** 本进程生命周期内已跑过首轮的会话键（重启清空），用于只注入一次重启衔接。 */
  const 本进程已首轮会话 = new Set()
  const 待交接前言 = new Map()
  const 正在轮换 = new Set()
  const 上次轮换时间 = new Map()
  const 上次报错通知 = new Map()
  const 会话工作区缓存 = new Map()

  const 基座探测缓存 = new Map()
  const 基座缓存毫秒 = 30_000
  /** 已注入过内置聊天基座的会话键（会话键(目标)）。一个会话只注入首轮。 */
  const 已注入基座会话 = new Set()
  /** 已注入过共享微信桥运行协议的会话键（DSH 入站消息注入）。 */
  const 已注入协议会话 = new Set()
  /** 每个会话自上次注入协议后的轮数（用于每 25 轮兜底重注）。 */
  const 协议注入后轮数表 = new Map()
  /** 每个会话上一轮观测到的上下文字数（用于检测长会话压缩骤降）。 */
  const 上轮上下文Token表 = new Map()
  /** 已提示过表情包短引用用法的会话键（每会话首轮收到表情包提示 1 次，后续静默免噪音）。 */
  const 已提示贴纸会话 = new Set()
  /** 已注入过首轮中文思考锚点的会话键（每会话首轮末尾锚定 1 次，防底层英文系统提示把思考链带偏）。 */
  const 已锚定中文思考会话 = new Set()
  /** 已注入过首轮本机微信号昵称锚定的会话键。 */
  const 已锚定账号名会话 = new Set()

    Object.defineProperty(rt, '当前本机微信名', { get: () => 当前本机微信名, set: (v) => { 当前本机微信名 = v }, configurable: true })
    rt.日志 = log.legacyHostLines
    rt.log = log
    rt.宿主日志条 = log.hostEntries
    rt.最近错误 = log.recentErrors
    rt.活跃Trace表 = 活跃Trace表
    rt.记账 = 记账
    rt.归一化 = 归一化
    rt.读配置 = 读配置
    rt.写配置 = 写配置
    rt.用量文件 = 用量文件
    rt.读用量 = 读用量
    rt.写用量 = 写用量
    rt.今天键 = 今天键
    rt.空格桶 = 空格桶
    rt.加桶 = 加桶
    rt.记用量 = 记用量
    rt.多少数 = 多少数
    rt.缓存命中率 = 缓存命中率
    rt.用量报告 = 用量报告
    rt.会话清单 = 会话清单
    rt.找agent = 找agent
    rt.新id = 新id
    rt.提取正文 = 提取正文
    rt.含工具调用 = 含工具调用
    rt.提取图 = 提取图
    rt.摘markdown图 = 摘markdown图
    rt.人设表情表缓存 = 人设表情表缓存
    rt.outbox = outbox
    rt.出站队列文件 = 出站队列文件
    rt.聊天码 = 聊天码
    rt.上一轮们 = 上一轮们
    rt.已见入站Token = 已见入站Token
    rt.本轮已退测试轮 = 本轮已退测试轮
    rt.记限Map = 记限Map
    rt.清理轮态 = 清理轮态
    rt.当前说话人 = 当前说话人
    rt.当前原话 = 当前原话
    rt.测试轮 = 测试轮
    rt.主动搭话轮 = 主动搭话轮
    rt.已发轮 = 已发轮
    rt.轮来源 = 轮来源
    rt.唤醒时间 = 唤醒时间
    rt.回给表 = 回给表
    rt.回批表 = 回批表
    rt.测试固定句 = 测试固定句
    rt.桥接反馈 = 桥接反馈
    rt.摘沉默 = 摘沉默
    rt.工具已发 = 工具已发
    rt.本轮已发图 = 本轮已发图
    rt.本轮续聊 = 本轮续聊
    rt.本轮只图 = 本轮只图
    rt.本轮出站组 = 本轮出站组
    rt.临时静音表 = 临时静音表
    rt.静音键列表 = 静音键列表
    rt.取聊天静音剩余 = 取聊天静音剩余
    rt.设置聊天静音 = 设置聊天静音
    rt.清除聊天静音 = 清除聊天静音
    rt.聊天到会话 = 聊天到会话
    rt.外人轮 = 外人轮
    rt.挂了工具闸 = 挂了工具闸
    rt.会话活跃群友 = 会话活跃群友
    rt.记活跃群友 = 记活跃群友
    rt.取会话活跃群友键集 = 取会话活跃群友键集
    rt.取会话活跃外号目标 = 取会话活跃外号目标
    rt.是主人 = 是主人
    rt.外人允许图目录 = 外人允许图目录
    rt.外人媒体日计 = 外人媒体日计
    rt.查外人媒体额度 = 查外人媒体额度
    rt.判外人工具拦截 = 判外人工具拦截
    rt.聊天文件 = 聊天文件
    Object.defineProperty(rt, '聊天缓存', { get: () => 聊天缓存, set: (v) => { 聊天缓存 = v }, configurable: true })
    rt.读聊天表 = 读聊天表
    rt.写聊天表 = 写聊天表
    rt.记最近聊天 = 记最近聊天
    rt.最近聊天列 = 最近聊天列
    rt.画像注入记录 = 画像注入记录
    rt.会话入站计数 = 会话入站计数
    rt.膨胀已提示 = 膨胀已提示
    rt.刚轮换旧会话 = 刚轮换旧会话
    rt.会话模型记录 = 会话模型记录
    rt.会话模型记录上限 = 会话模型记录上限
    rt.会话最近对话 = 会话最近对话
    rt.本进程已首轮会话 = 本进程已首轮会话
    rt.待交接前言 = 待交接前言
    rt.正在轮换 = 正在轮换
    rt.上次轮换时间 = 上次轮换时间
    rt.上次报错通知 = 上次报错通知
    rt.会话工作区缓存 = 会话工作区缓存
    rt.基座探测缓存 = 基座探测缓存
    rt.基座缓存毫秒 = 基座缓存毫秒
    rt.已注入基座会话 = 已注入基座会话
    rt.已注入协议会话 = 已注入协议会话
    rt.协议注入后轮数表 = 协议注入后轮数表
    rt.上轮上下文Token表 = 上轮上下文Token表
    rt.已提示贴纸会话 = 已提示贴纸会话
    rt.已锚定中文思考会话 = 已锚定中文思考会话
    rt.已锚定账号名会话 = 已锚定账号名会话
    // F4-01：集中清理某会话键的全部 per-session 运行态（轮换 / 卸载时统一调用，避免漏清）
    rt.cleanupSessionRuntime = (键, { preserveReplyTarget = false } = {}) => {
      const key = String(键 == null ? '' : 键).trim()
      if (!key) return 0
      let 清掉 = 0
      const 清Map或Set = (map) => {
        if (!map || typeof map.delete !== 'function') return
        if (map.delete(key)) 清掉 += 1
      }
      const 卸载 = rt.群聊精简卸载 && typeof rt.群聊精简卸载.get === 'function'
        ? rt.群聊精简卸载.get(key)
        : null
      if (typeof 卸载 === 'function') {
        try { 卸载() } catch (error) {}
      }
      const 全部表 = [
        '上一轮们', '当前说话人', '当前原话', '测试轮', '主动搭话轮', '已发轮', '轮来源', '唤醒时间',
        '回给表', '回批表', '工具已发', '本轮已发图', '本轮续聊', '本轮只图', '本轮出站组',
        '外人轮', '挂了工具闸', '会话活跃群友', '本轮已退测试轮', '群聊精简卸载', '群聊精简名单',
        '群聊精简缺工具已告警', '画像注入记录', '会话入站计数', '膨胀已提示', '会话模型记录',
        '会话最近对话', '本进程已首轮会话', '待交接前言', '上次报错通知', '会话工作区缓存',
        '已注入基座会话', '已注入协议会话', '协议注入后轮数表', '上轮上下文Token表',
        '已提示贴纸会话', '已锚定中文思考会话', '已锚定账号名会话', '活跃Trace表',
      ]
      for (const 名 of 全部表) {
        if (preserveReplyTarget && (名 === '回给表' || 名 === '回批表')) continue
        清Map或Set(rt[名])
      }
      return 清掉
    }
    // 临时静音并入每小时定时清理
    rt.清理过期临时静音 = (nowMs = Date.now()) => {
      let n = 0
      for (const [k, v] of [...临时静音表.entries()]) {
        if (!v || (Number(v.until) || 0) <= nowMs) {
          临时静音表.delete(k)
          n += 1
        }
      }
      return n
    }
    try {
      if (existsSync(join(目录, 'wechat-bridge-host.log'))) {
        log.info('host', '检测到旧宿主日志 wechat-bridge-host.log，已收敛至 logs/ 目录', {
          event: 'log.migrate',
          fields: { legacyPath: join(目录, 'wechat-bridge-host.log'), logDir: 日志目录 },
        })
      }
    } catch (error) {}
    return rt
}

export function createHostRuntime(ctx) {
  const rt = {
    ctx, services: {},
    // 所有按 apply(ctx) 隔离实例的生命周期/健康默认值；具体服务创建后再接管为实时 getter。
    当前本机微信名: '',
    桥进程: null,
    已卸载: false,
    表情表: [],
    已知表情图库列表: [],
    轮换状态: {},
    最近模型报错: null,
    桥接心跳: null,
  }
  installRuntime(rt)
  return rt
}
