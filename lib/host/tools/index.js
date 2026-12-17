import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync, renameSync, unlinkSync, copyFileSync, statSync, realpathSync, readdirSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, resolve, sep, basename as 取文件名 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash, randomBytes } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { 看图详情, 描述图片们, 预热图片们, 准备图片, 计算图片视觉指纹, 批量计算图片视觉指纹, flushVisionCacheSync } from '../../vision.js'
import { 描述图片明细们 } from '../../vision.js'
import { checkBiliLoginStatus, startBiliQrSession, pollBiliQrSession, resumeBiliPause } from '../../bili_qr.js'
import { listHostLlmCatalog, callHostLlmText, callHostLlmVision } from '../../host_llm.js'
import { createAgyRunner, resolveAgyBinary } from '../../agy_runner.js'
import { createAgyMcpBridge, createAgyAcpPool } from '../../agy_acp.js'
import { appendRotatingLog, compareVersions, sanitizeConfigForExport, mergeImportedSafeConfig, shouldLogHeartbeat, atomicWriteFileSync, atomicWriteJsonSync, readJsonWithBackup } from '../../host_ops.js'
import { createDrawWebManager } from '../../draw_web.js'
import { evaluateAutonomousDrawGate } from '../../draw_audit.js'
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
} from '../../host_logic.js'
import { 插件根, 桥脚本, 目录, 配置文件, 最近对话文件, 贴纸目录, 入站图目录, 出站画图目录, 客串立绘索引文件, 默认画图Chrome目录, 偷图索引文件, 待审贴纸目录, 临时导入目录, 近期表情冷却文件, 视频配额文件, 虚拟环境, 路由前缀, 插件版本, 日志上限, 进程日志上限, 唤醒窗口, 依赖包, 核心依赖, 默认配置, 空轮, 掐短, 会话键, 环形, 时间戳, 串们, 是对象, AGY_WECHAT_TOOL_NAMES, AGY_BILI_TOOL_NAMES, AGY_ALLOWED_TOOL_NAMES, 深拷贝JSON值, normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota } from '../constants.js'
import { registerWxAdmin } from './wx_admin.js'
import { registerWxSay } from './wx_say.js'
import { registerWxMemeSticker } from './wx_meme_sticker.js'
import { registerWxDraw } from './wx_draw.js'
import { registerWxReadArticle } from './wx_read_article.js'
import { registerWxRemind } from './wx_remind.js'
import { registerWxProfile } from './wx_profile.js'

export function createTools(rt) {
    const ctx = rt.ctx
    let 托管微信工具表 = rt.托管微信工具表
    let 记账 = (...__a) => rt.记账(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读聊天表 = (...__a) => rt.读聊天表(...__a)
    const 参数表 = (o) => ({ type: 'object', properties: o, additionalProperties: false })
    const 输出 = {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, 说: { type: 'string' } },
        required: ['ok', '说'],
      },
      render: (_参数, 值) => [{ type: 'text', text: String((值 && 值.说) || '') }],
    }
    const 注册托管工具 = (spec) => {
      const dispose = ctx.tools.register(spec)
      const 工具名 = String((spec && spec.name) || '').trim()
      if (工具名) 托管微信工具表.set(工具名, spec)
      const 卸载 = () => {
        if (工具名 && 托管微信工具表.get(工具名) === spec) 托管微信工具表.delete(工具名)
        try {
          if (typeof dispose === 'function') dispose()
        } catch (error) {}
      }
      ctx.effect(() => 卸载, `wechat-bridge: tool ${工具名}`)
      return dispose
    }
    const 解析聊天外号 = (配置, 原聊天, 工具名 = 'wx_say') => {
      try {
        const 已知聊天 = [
          ...(配置.绑定 || []).map((b) => String((b && b.聊天) || '').trim()),
          ...(读聊天表() || []).map((c) => String((c && (c.聊天 || c.名)) || '').trim()),
        ].filter(Boolean)
        const 解析 = resolveChatByNickname(原聊天, {
          profiles: 读人物卡(),
          knownChats: 已知聊天,
        })
        if (!解析.ok) {
          记账(`${工具名} 外号解析失败：「${原聊天}」${解析.reason}`)
          return { ok: false, chat: 原聊天, reason: 解析.reason }
        }
        if (解析.chat && 解析.chat !== 原聊天) {
          记账(`${工具名} 外号解析：「${原聊天}」→「${解析.chat}」（${解析.resolvedBy}）`)
          return { ok: true, chat: 解析.chat }
        }
      } catch (error) {
        记账(`${工具名} 外号解析异常（按原名继续）：${String((error && error.message) || error)}`)
      }
      return { ok: true, chat: 原聊天 }
    }
    const env = { rt, 参数表, 输出, 注册托管工具, 解析聊天外号 }
    const 挂工具 = () => {
      registerWxAdmin(env)
      registerWxSay(env)
      registerWxMemeSticker(env)
      registerWxDraw(env)
      registerWxReadArticle(env)
      registerWxRemind(env)
      registerWxProfile(env)
    }
    rt.挂工具 = 挂工具
    rt.托管微信工具表 = rt.托管微信工具表
    return { 挂工具 }
}
