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

export function registerWxProfile(env) {
    const rt = env.rt
    const ctx = rt.ctx
    const { 参数表, 输出, 注册托管工具, 解析聊天外号 } = env
    let 列出活跃记忆桶 = (...__a) => rt.列出活跃记忆桶(...__a)
    let 取会话活跃群友键集 = (...__a) => rt.取会话活跃群友键集(...__a)
    let 取会话记忆桶 = (...__a) => rt.取会话记忆桶(...__a)
    let 取聊天记忆桶 = (...__a) => rt.取聊天记忆桶(...__a)
    let 回给表 = rt.回给表
    let 外人轮 = rt.外人轮
    let 当前说话人 = rt.当前说话人
    let 是主人 = (...__a) => rt.是主人(...__a)
    let 聊天码 = rt.聊天码
    let 规整记忆桶 = (...__a) => rt.规整记忆桶(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    // 2026-12-16：极简只读熟人档案查询工具 wx_profile（主人轮 + 外人轮 + AGY MCP 均可用；
    // 绝不读写文件、绝不暴露 wxid / 本机路径 / 主人资料，支持人设独立记忆下的跨桶只读附注）。
    try {
      注册托管工具({
        name: 'wx_profile',
        description:
          '只读查熟人档案（真名/外号/别名/标签/备注）；问群友是谁/外号时调用，严禁翻工作区文件；留空或 "*" 列清单。',
        parameters: 参数表({
          query: {
            type: 'string',
            description: '可选：微信名/外号/@名',
          },
        }),
        output: 输出,
        execute: async (参数, 执行) => {
          const 配置 = 读配置()
          if (配置.外人人物卡 === false) {
            return { ok: true, 说: '当前已关闭熟人人物卡功能，没有可查档案。' }
          }
          let 键 = ''
          try {
            键 = 会话键(执行 && 执行.agent && 执行.agent.session && 执行.agent.session.id)
          } catch (error) {}
          const 现 = 键 ? (当前说话人.get(键) || null) : null
          const 当前聊 = 键 ? String(回给表.get(键) || (现 && 现.chat) || '').trim() : ''
          const 当前聊天id = 当前聊 ? String(聊天码.get(当前聊) || '').trim() : ''
          const 当前桶 = (现 && 现.memoryBucket != null && 现.memoryBucket !== '')
            ? 规整记忆桶(现.memoryBucket)
            : (键
              ? 取会话记忆桶(键, 配置)
              : (当前聊 ? 取聊天记忆桶(当前聊, 聊天码.get(当前聊), 配置) : ''))

          let 主表 = 读人物卡(当前桶)
          const 外人 = Boolean((执行 && 执行.forceOutsider) || (键 && 外人轮.has(键)))
          const 独立记忆开 = 配置.人设独立记忆 !== false
          let 其他桶们 = 独立记忆开
            ? 列出活跃记忆桶(配置)
                .filter((b) => 规整记忆桶(b.id) !== 规整记忆桶(当前桶))
                .map((b) => ({
                  id: b.id,
                  label: b.label,
                  table: 读人物卡(b.id),
                }))
            : []
          if (外人) {
            const 活跃群聊键 = 当前聊 ? (聊天码.get(当前聊) || 当前聊) : ''
            const 活跃键们 = [...取会话活跃群友键集(活跃群聊键, 现)]
            主表 = filterPersonProfilesByChatDomain(主表, {
              chat: 当前聊,
              chatId: 当前聊天id,
              activeKeys: 活跃键们,
            })
            其他桶们 = []
          }

          const 查 = queryPersonProfiles(主表, 参数 && 参数.query, {
            isMasterFn: 是主人,
            otherBuckets: 其他桶们,
            nowMs: Date.now(),
            limit: 20,
          })
          const 查询词 = String((参数 && 参数.query) || '*').trim().slice(0, 30) || '*'
          记账(`[熟人查询] wx_profile("${查询词}") 桶=${当前桶 || '默认'} 命中=${查.count}${查.crossBucketNotes.length ? ` (+跨桶${查.crossBucketNotes.length})` : ''}`)
          return { ok: true, 说: 查.text }
        },
      })
      记账('工具 wx_profile 挂上了')
    } catch (error) {
      记账('工具 wx_profile 挂不上：' + String((error && error.message) || error))
    }
}
