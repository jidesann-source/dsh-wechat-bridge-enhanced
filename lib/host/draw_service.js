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
import { 插件根, 桥脚本, 目录, 配置文件, 最近对话文件, 贴纸目录, 入站图目录, 出站画图目录, 客串立绘索引文件, 默认画图Chrome目录, 偷图索引文件, 待审贴纸目录, 临时导入目录, 近期表情冷却文件, 视频配额文件, 虚拟环境, 路由前缀, 插件版本, 日志上限, 进程日志上限, 唤醒窗口, 依赖包, 核心依赖, 默认配置, 空轮, 掐短, 会话键, 环形, 时间戳, 串们, 是对象, AGY_WECHAT_TOOL_NAMES, AGY_BILI_TOOL_NAMES, AGY_ALLOWED_TOOL_NAMES, 深拷贝JSON值, normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota } from './constants.js'

export function createDrawService(rt) {
    const ctx = rt.ctx
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 发宿主桌面通知 = (...__a) => rt.发宿主桌面通知(...__a)
    let 找解释器 = (...__a) => rt.找解释器(...__a)
    let 新id = (...__a) => rt.新id(...__a)
    let 聊天码 = rt.聊天码
    let 自带python = (...__a) => rt.自带python(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 记限Map = (...__a) => rt.记限Map(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
  const 画图待哄表 = new Map()
  const 画图最近成功表 = new Map()
  const 画图最近历史表 = new Map()
  const 画图自主冷却表 = new Map()
  const 画图待回执表 = new Map()
  let 上次画图验证告警 = 0
  const 取画图配置 = () => buildDrawWebConfig(读配置(), { defaultUserDataDir: 默认画图Chrome目录 })

  /** 读写群友每日视频配额（跨天由 normalizeVideoQuotaState 自动清零）。 */
  const 读视频配额 = () => {
    const res = readJsonWithBackup(视频配额文件)
    return normalizeVideoQuotaState(res.ok && res.data ? res.data : null, getLocalDateKey())
  }
  const 写视频配额 = (state) => {
    try {
      return Boolean(atomicWriteJsonSync(视频配额文件, state, { spaces: 2, backup: true }))
    } catch (error) {
      记账(`[wx_draw] 视频配额写盘失败：${String((error && error.message) || error)}`)
      return false
    }
  }
  const 今日视频配额概览 = () => {
    const state = 读视频配额()
    const limit = 取画图配置().guestDailyVideoLimit
    const used = Number(state.used) || 0
    return {
      date: state.date,
      used,
      limit,
      remaining: Math.max(0, limit - used),
    }
  }

  /**
   * 读取画图专用 Chrome 的停靠屏区与主物理屏区（带 30 秒缓存）。
   * 复用 bridge/wx_window.py 的显示器枚举与泊车/物理屏挑选逻辑；任意异常返回空值，绝不阻断。
   */
  const 取画图屏区 = (() => {
    let 缓存 = null
    let 缓存于 = 0
    const 空屏区 = () => ({ park: null, primary: null })
    const 取矩形 = (rect) => {
      if (!Array.isArray(rect) || rect.length < 4) return null
      const [l, t, r, b] = rect.map((x) => Number(x))
      if (![l, t, r, b].every(Number.isFinite)) return null
      if (r - l <= 0 || b - t <= 0) return null
      return { wl: l, wt: t, wr: r, wb: b }
    }
    const 算泊车区 = (mon, 允许) => {
      if (!允许 || !mon || typeof mon !== 'object' || Boolean(mon.is_primary)) return null
      const rect = 取矩形(mon.work_rect) || 取矩形(mon.monitor_rect)
      if (!rect) return null
      const { wl, wt, wr, wb } = rect
      const w = wr - wl
      let left = wl + Math.max(780, Math.floor(w * 0.42))
      if (wr - left - 16 < 600) left = wl + 20
      const width = Math.min(1080, wr - left - 16)
      const top = wt + 20
      const height = Math.min(960, wb - top - 16)
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 300 || height < 300) return null
      return { left, top, width, height }
    }
    const 算主屏区 = (mon) => {
      if (!mon || typeof mon !== 'object') return null
      const rect = 取矩形(mon.work_rect) || 取矩形(mon.monitor_rect)
      if (!rect) return null
      const { wl, wt, wr, wb } = rect
      const w = wr - wl
      const h = wb - wt
      const width = Math.min(1100, w - 40)
      const height = Math.min(820, h - 40)
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 300 || height < 300) return null
      const left = wl + Math.floor((w - width) / 2)
      const top = wt + Math.floor((h - height) / 2)
      return { left, top, width, height }
    }
    return async () => {
      if (process.platform !== 'win32') return 空屏区()
      const now = Date.now()
      if (缓存 && now - 缓存于 < 30_000) return 缓存
      try {
        const py = 自带python() || await 找解释器()
        if (!py) {
          缓存 = 空屏区()
          缓存于 = now
          return 缓存
        }
        const bridge目录 = join(插件根, 'bridge')
        const 代码 = [
          'import json, sys',
          `sys.path.insert(0, ${JSON.stringify(bridge目录)})`,
          'import wx_window as w',
          'ms = w.list_active_monitors()',
          'print("DSH_MONITORS=" + json.dumps({"park": w.pick_parking_monitor(ms), "primary": w.pick_physical_monitor(ms)}))',
        ].join('\n')
        const 输出 = await new Promise((resolve, reject) => {
          execFile(
            py,
            ['-c', 代码],
            { timeout: 8000, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } },
            (err, stdout) => (err ? reject(err) : resolve(String(stdout || ''))),
          )
        })
        const 行 = 输出.split(/\r?\n/).find((x) => x.startsWith('DSH_MONITORS='))
        const 解析 = 行 ? JSON.parse(行.slice('DSH_MONITORS='.length)) : {}
        const 允许停靠 = 读配置().副屏常驻 !== false
        缓存 = {
          park: 算泊车区(解析 && 解析.park, 允许停靠),
          primary: 算主屏区(解析 && 解析.primary),
        }
        缓存于 = now
        return 缓存
      } catch {
        缓存 = 空屏区()
        缓存于 = now
        return 缓存
      }
    }
  })()

  const drawManager = createDrawWebManager({
    getConfig: 取画图配置,
    outDir: 出站画图目录,
    maxQueueSize: 6,
    autoLaunch: true,
    logger: 记账,
    getParkBounds: async () => (await 取画图屏区()).park,
    getPrimaryBounds: async () => (await 取画图屏区()).primary,
    onComplete: async (job, res) => {
      if (job && (job.source === 'meme_workbench' || job.skipWechatSend === true)) {
        if (typeof rt.处理工作台画图完成 === 'function') {
          await rt.处理工作台画图完成(job, res)
        }
        return
      }
      const 配置 = 读配置()
      if (!配置.总开关) return
      const 聊天 = String((job && job.chat) || '').trim()
      const 是群聊 = Boolean(job && job.isGroup)
      const 是视频 = (job && job.mediaType === 'video') || (res && res.mediaType === 'video')
      if (!聊天 || !res || !res.filePath) return

      if (isChatOutboundBlocked(配置, 聊天, { chatId: 聊天码.get(聊天), isGroup: 是群聊 })) {
        记账(`[wx_draw] ${是视频 ? '视频' : '成图'}完成但「${聊天}」已被屏蔽，放弃发送（${res.filePath}）`)
        return
      }
      // 只有成功出片才扣群友配额：失败/拒画走 onError，不扣；主人不限次。
      if (是视频 && job && !job.isMaster) {
        const 新配额 = consumeVideoQuota(读视频配额(), {
          todayKey: getLocalDateKey(),
          requester: String(job.requester || ''),
          chat: 聊天,
          at: Date.now(),
        })
        写视频配额(新配额)
      }
      if (配置.试运行) {
        记账(`（试运行）[wx_draw] ${是视频 ? '视频' : '成图'}完成只记不发 → ${聊天}（${res.width}x${res.height}, ${Math.round((res.bytes || 0) / 1024)}KB, ${res.method}, ${Math.round((res.elapsedMs || 0) / 1000)}s）`)
        return
      }
      // 后台异步回发不传 batchId，避免与当前回合已消费/已过期的 wx_say 批次冲突。
      压队列({
        id: 新id(),
        text: '',
        images: [res.filePath],
        asSticker: false,
        mentions: [],
        chat: 聊天,
        isGroup: 是群聊,
        at: Date.now(),
      })
      const 既有回执 = 画图待回执表.get(聊天) || []
      // 成功表与去重历史只在真正出图后落账；生成好的历史指纹由 wx_draw 挂在 job 上。
      const 成功键 = String((job && job.successGateKey) || '').trim()
      if (成功键) 记限Map(画图最近成功表, 成功键, Date.now())
      const 历史键 = String((job && job.historyKey) || '').trim()
      const 历史指纹 = (job && job.historyFingerprint) || ''
      if (历史键 && 历史指纹) {
        const 旧历史 = 画图最近历史表.get(历史键) || []
        记限Map(画图最近历史表, 历史键, pushDrawHistory(旧历史, 历史指纹), 200)
      }
      const 提示摘要 = 掐短(String((job && (job.sanitizedPrompt || job.prompt)) || '').replace(/\s+/g, ' ').trim(), 40)
      记限Map(
        画图待回执表,
        聊天,
        [...既有回执, { isVideo: 是视频, promptPreview: 提示摘要, at: Date.now() }].slice(-3),
        100,
      )
      if (是视频) {
        记账(`[wx_draw] 已排队发视频 → ${聊天}（${res.width}x${res.height}, ${Number(res.durationSec) || 0}s, ${Math.round((res.bytes || 0) / 1024)}KB, ${res.method}, ${Math.round((res.elapsedMs || 0) / 1000)}s）`)
      } else {
        记账(`[wx_draw] 已排队发高清图 → ${聊天}（${res.width}x${res.height}, ${Math.round((res.bytes || 0) / 1024)}KB, ${res.method}, ${Math.round((res.elapsedMs || 0) / 1000)}s）`)
      }
    },
    onError: async (job, err) => {
      if (job && (job.source === 'meme_workbench' || job.skipWechatSend === true)) {
        if (typeof rt.处理工作台画图失败 === 'function') {
          await rt.处理工作台画图失败(job, err)
        }
        return
      }
      const 配置 = 读配置()
      if (!配置.总开关) return
      const 聊天 = String((job && job.chat) || '').trim()
      const 是群聊 = Boolean(job && job.isGroup)
      if (job && job.autonomous) {
        const 冷却键 = String(job.autoCooldownKey || 聊天码.get(聊天) || 聊天 || '').trim()
        if (冷却键) 画图自主冷却表.delete(冷却键)
      }
      const code = (err && err.code) || 'DRAW_ERROR'
      记账(`[wx_draw] 生图失败（${聊天 || '未知聊天'} · ${code}）：${掐短((err && err.message) || err, 120)}`)

      // 非试运行且未被屏蔽时，发一句极简脱敏口语避免群友干等（不泄露任何内部技术词）
      if (!聊天 || 配置.试运行) return
      if (isChatOutboundBlocked(配置, 聊天, { chatId: 聊天码.get(聊天), isGroup: 是群聊 })) return
      const fallbackText = formatDrawAsyncFallbackText(code)
      if (fallbackText) {
        // 后台异步兜底同样不传 batchId，避免污染当前回合批次状态。
        压队列({
          id: 新id(),
          text: fallbackText,
          images: [],
          mentions: [],
          chat: 聊天,
          isGroup: 是群聊,
          at: Date.now(),
        })
      }
    },
    onAuthPause: async ({ reason }) => {
      if (typeof rt.处理工作台画图暂停 === 'function') await rt.处理工作台画图暂停({ reason })
      const now = Date.now()
      const 配置 = 读配置()
      const 画配 = 取画图配置()
      const 详情 = String(reason || '检测到登录失效或人机验证')
      if (now - 上次画图验证告警 >= 10 * 60_000) {
        上次画图验证告警 = now
        发宿主桌面通知(
          '微信桥 · 画图需要人工确认',
          `${详情}。画图队列已自动暂停，请到专用 Chrome（端口 ${画配.cdpPort}）手动处理后在设置页恢复。`,
        )
        // 若非试运行、已配置主人显示名、桥接在线且未屏蔽主人私聊，同时发一条简短私聊提醒主人
        const 主人聊 = String(配置.主人显示名 || '').trim()
        if (
          配置.总开关
          && !配置.试运行
          && rt.桥进程
          && 主人聊
          && !isChatOutboundBlocked(配置, 主人聊, { chatId: 聊天码.get(主人聊), isGroup: false })
        ) {
          压队列({
            id: 新id(),
            text: `【画图提醒】${详情}，画图队列已自动暂停。请你方便时去专用 Chrome 窗口手动确认一下，完事后在设置页点「恢复队列」就行。`,
            images: [],
            chat: 主人聊,
            isGroup: false,
            at: now,
          })
        }
      }
    },
  })

  ctx.effect(() => () => {
    try { drawManager.dispose() } catch {}
  }, 'wechat-bridge: drawManager cleanup')

  /** 新建会话后立刻记下 sessionKey -> workspaceId，防止 workspaceRegistry 未即时刷新前误判人设记忆桶。 */
  rt.清理过期画图表 = (nowMs = Date.now()) => {
    const TTL = 6 * 60 * 60_000
    let 清掉 = 0
    const 扫时间表 = (map) => {
      if (!map || typeof map.entries !== 'function') return
      for (const [k, v] of [...map.entries()]) {
        if (!Number.isFinite(Number(v)) || nowMs - Number(v) > TTL) {
          map.delete(k)
          清掉 += 1
        }
      }
    }
    扫时间表(画图待哄表)
    扫时间表(画图最近成功表)
    扫时间表(画图自主冷却表)
    if (画图待回执表 && typeof 画图待回执表.entries === 'function') {
      for (const [k, 列表] of [...画图待回执表.entries()]) {
        const 留 = (Array.isArray(列表) ? 列表 : []).filter((x) => x && nowMs - Number(x.at || 0) <= TTL)
        if (留.length) 画图待回执表.set(k, 留)
        else { 画图待回执表.delete(k); 清掉 += 1 }
      }
    }
    if (画图最近历史表 && typeof 画图最近历史表.size === 'number' && 画图最近历史表.size > 400) {
      while (画图最近历史表.size > 400) {
        const 最旧 = 画图最近历史表.keys().next().value
        if (最旧 === undefined) break
        画图最近历史表.delete(最旧)
        清掉 += 1
      }
    }
    return 清掉
  }
    rt.画图待哄表 = 画图待哄表
    rt.画图最近成功表 = 画图最近成功表
    rt.画图最近历史表 = 画图最近历史表
    rt.画图自主冷却表 = 画图自主冷却表
    rt.画图待回执表 = 画图待回执表
    Object.defineProperty(rt, '上次画图验证告警', { get: () => 上次画图验证告警, set: (v) => { 上次画图验证告警 = v }, configurable: true })
    rt.取画图配置 = 取画图配置
    rt.读视频配额 = 读视频配额
    rt.写视频配额 = 写视频配额
    rt.今日视频配额概览 = 今日视频配额概览
    rt.取画图屏区 = 取画图屏区
    rt.drawManager = drawManager
    return rt
}
