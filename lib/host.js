import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync, renameSync, unlinkSync, copyFileSync, statSync, realpathSync, readdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, resolve, sep, basename as 取文件名 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash, randomBytes } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { 看图详情, 描述图片们, 预热图片们, 准备图片, 计算图片视觉指纹, 批量计算图片视觉指纹, flushVisionCacheSync } from './vision.js'
import { 描述图片明细们 } from './vision.js'
import { checkBiliLoginStatus, startBiliQrSession, pollBiliQrSession, resumeBiliPause } from './bili_qr.js'
import { listHostLlmCatalog, callHostLlmText, callHostLlmVision } from './host_llm.js'
import { createAgyRunner, resolveAgyBinary } from './agy_runner.js'
import { createAgyMcpBridge, createAgyAcpPool } from './agy_acp.js'
import { appendRotatingLog, compareVersions, sanitizeConfigForExport, mergeImportedSafeConfig, shouldLogHeartbeat, atomicWriteFileSync, atomicWriteJsonSync, readJsonWithBackup } from './host_ops.js'
import { createDrawWebManager } from './draw_web.js'
import { evaluateAutonomousDrawGate } from './draw_audit.js'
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
} from './host_logic.js'
import { normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota } from './host/constants.js'
import { 插件根, 桥脚本, 目录, 配置文件, 最近对话文件, 贴纸目录, 入站图目录, 出站画图目录, 客串立绘索引文件, 默认画图Chrome目录, 偷图索引文件, 待审贴纸目录, 临时导入目录, 近期表情冷却文件, 视频配额文件, 虚拟环境, 路由前缀, 插件版本, 日志上限, 进程日志上限, 唤醒窗口, 依赖包, 核心依赖, 默认配置, 空轮, 掐短, 会话键, 环形, 时间戳, 串们, 是对象, AGY_WECHAT_TOOL_NAMES, AGY_BILI_TOOL_NAMES, AGY_ALLOWED_TOOL_NAMES, 深拷贝JSON值 } from './host/constants.js'
export { normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota } from './host/constants.js'
import { createHostRuntime } from './host/runtime.js'
import { createProfileMemory } from './host/profile_memory.js'
import { createMemeStore } from './host/meme_store.js'
import { createOutboxQueue } from './host/outbox_queue.js'
import { createDrawService } from './host/draw_service.js'
import { createMemeWorkbenchService } from './host/meme_workbench_service.js'
import { createSessionLifecycle } from './host/session_lifecycle.js'
import { createAgyIntegration } from './host/agy_integration.js'
import { createPythonBridgeProc } from './host/python_bridge_proc.js'
import { createRemindersService } from './host/reminders_service.js'
import { createInboundOutbound } from './host/inbound_outbound.js'
import { createTools } from './host/tools/index.js'
import { registerHttpRoutes } from './host/http_routes.js'

export const name = 'wechat-bridge'

/** 宿主得给：webServer（路由 + 自己的地址）、agents（followup）、sessions / sessionTitle（挑会话）。 */
export const inject = ['agents', 'sessions', 'sessionTitle', 'webServer', 'workspaceRegistry', 'timer', 'tools']

export function apply(ctx) {
  const rt = createHostRuntime(ctx)
  const services = rt.services
  services.pythonBridgeProc = createPythonBridgeProc(rt)
  services.agyIntegration = createAgyIntegration(rt)
  services.profileMemory = createProfileMemory(rt)
  services.memeStore = createMemeStore(rt)
  services.outboxQueue = createOutboxQueue(rt)
  services.drawService = createDrawService(rt)
  services.memeWorkbench = createMemeWorkbenchService(rt)
  services.sessionLifecycle = createSessionLifecycle(rt)
  services.inboundOutbound = createInboundOutbound(rt)
  services.tools = createTools(rt)
  services.httpRoutes = registerHttpRoutes(rt)
  services.reminders = createRemindersService(rt)
  let venv就绪 = (...__a) => rt.venv就绪(...__a)
  let 写磁盘出站队列 = (...__a) => rt.写磁盘出站队列(...__a)
  let 写轮换状态 = (...__a) => rt.写轮换状态(...__a)
  let 写配置 = (...__a) => rt.写配置(...__a)
  let 启动大事件定时 = (...__a) => rt.启动大事件定时(...__a)
  let 启动补检轮换 = (...__a) => rt.启动补检轮换(...__a)
  let 回 = (...__a) => rt.回(...__a)
  let 强杀桥进程 = (...__a) => rt.强杀桥进程(...__a)
  let 挂工具 = (...__a) => rt.挂工具(...__a)
  let 收到事件 = (...__a) => rt.收到事件(...__a)
  let 记账 = (...__a) => rt.记账(...__a)
  let 读配置 = (...__a) => rt.读配置(...__a)
  let 队列等待者 = rt.队列等待者
  挂工具()

  // ---------- 挂监听 ----------

  ctx.effect(() => {
    let 摘
    try {
      摘 = ctx.on('session/event', (session, event) => {
        try {
          收到事件(session, event)
        } catch (error) {
          记账(`盯会话出错：${String((error && error.message) || error)}`)
        }
      })
      记账('session/event 订阅成功')
    } catch (error) {
      记账('session/event 订阅失败：' + String((error && error.message) || error))
      return
    }
    return () => {
      try {
        if (typeof 摘 === 'function') 摘()
      } catch (error) {}
    }
  }, 'wechat-bridge: 盯伙伴说话')
  记账('已挂 session/event 监听')

  // 2026-12-01：DSH 重启 / 插件热加载后补检一次已超阈值的绑定会话。
  // 放在 8 秒后，等 sessionProjections / workspaceRegistry 都就绪；只换房不发消息。
  rt.启动补检定时器 = setTimeout(() => {
    rt.启动补检定时器 = null
    void 启动补检轮换()
  }, 8000)
  try { if (typeof rt.启动补检定时器.unref === 'function') rt.启动补检定时器.unref() } catch (error) {}

  // 每日大事件总结：20 秒后轻量补昨日，之后每 10 分钟看是否到点 / 有昨日漏账。
  启动大事件定时()

  ctx.effect(() => () => {
    // 插件卸载 / DSH 退出：先掐自启定时器、标记已卸载，再杀整棵进程树。
    rt.已卸载 = true
    rt.手动停过 = true
    rt.取消启动 = true
    if (rt.启动补检定时器) {
      try { clearTimeout(rt.启动补检定时器) } catch (error) {}
      rt.启动补检定时器 = null
    }
    try { 写轮换状态(true) } catch (error) {}
    if (rt.自启定时器) {
      try { clearTimeout(rt.自启定时器) } catch (error) {}
      rt.自启定时器 = null
    }
    const proc = rt.桥进程
    rt.桥进程 = null
    if (proc) void 强杀桥进程(proc)
  }, 'wechat-bridge: 收尾')

  try {
    if (!existsSync(配置文件)) 写配置(读配置())
  } catch (error) {
    写配置(读配置())
  }

  ctx.effect(() => () => {
    // 收尾：把防抖中的队列立刻落盘，并叫醒/结束所有长轮询，别让请求悬着。
    try {
      if (rt.落盘定时) clearTimeout(rt.落盘定时)
      rt.落盘定时 = null
      写磁盘出站队列()
    } catch (error) {}
    try {
      for (const w of [...队列等待者]) {
        const 未完 = !w.已结束
        w.已结束 = true
        if (w.定时) clearTimeout(w.定时)
        if (未完 && w.res && !w.res.writableEnded && !w.res.destroyed) {
          回(w.res, { ok: true, 条数: 0, 消息: [], 反馈: [] })
        }
      }
      队列等待者.clear()
    } catch (error) {}
  }, 'wechat-bridge: 出站队列落盘 / 长轮询收尾')

  const 配置 = 读配置()
  记账(
    `已装好 v${插件版本}｜总开关 ${配置.总开关 ? '开' : '关'}｜${配置.试运行 ? '试运行' : '真发'}｜`
      + `绑定 ${配置.绑定.length} 条｜屏蔽规则 ${配置.屏蔽规则.length} 条${配置.屏蔽系统号 === false ? '' : '(+系统号)'}｜venv ${venv就绪() ? '就绪' : '没建'}｜`
      + `长轮询 ${配置.长轮询秒} 秒｜人物卡 ${配置.外人人物卡 !== false ? '开' : '关'}｜`
      + `看图缓存上限 ${配置.看图缓存上限}`,
  )

  // 2026-11-29：DSH 起来 3 秒后自己拉桥接（总开关关着就不拉）
  if (配置.总开关) rt.自启函数(3000)

  return {
    记账: rt.记账,
    概况: rt.概况,
    转入消息: rt.转入消息,
    收到事件: rt.收到事件,
    启动桥接: rt.启动桥接,
    停止桥接: rt.停止桥接,
    装依赖: rt.装依赖,
    桥状态: rt.桥状态,
    日志: rt.日志,
  }
}
