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
import { 插件根, 桥脚本, 目录, 配置文件, 最近对话文件, 贴纸目录, 入站图目录, 出站画图目录, 客串立绘索引文件, 默认画图Chrome目录, 偷图索引文件, 待审贴纸目录, 临时导入目录, 近期表情冷却文件, 视频配额文件, 虚拟环境, 路由前缀, 插件版本, 日志上限, 进程日志上限, 唤醒窗口, 依赖包, 核心依赖, 默认配置, 空轮, 掐短, 会话键, 环形, 时间戳, 串们, 是对象, AGY_WECHAT_TOOL_NAMES, AGY_BILI_TOOL_NAMES, AGY_ALLOWED_TOOL_NAMES, 深拷贝JSON值, normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota, lazyProxy } from '../constants.js'

export function registerWxDraw(env) {
    const rt = env.rt
    const ctx = rt.ctx
    const { 参数表, 输出, 注册托管工具, 解析聊天外号 } = env
    const drawManager = lazyProxy(() => rt.drawManager)
    let 取会话人设信息 = (...__a) => rt.取会话人设信息(...__a)
    let 取参考图引用 = (...__a) => rt.取参考图引用(...__a)
    let 取画图配置 = (...__a) => rt.取画图配置(...__a)
    let 回批表 = rt.回批表
    let 外人轮 = rt.外人轮
    let 安全参考图路径 = (...__a) => rt.安全参考图路径(...__a)
    let 当前说话人 = rt.当前说话人
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 画图待哄表 = rt.画图待哄表
    let 画图最近历史表 = rt.画图最近历史表
    let 画图最近成功表 = rt.画图最近成功表
    let 画图自主冷却表 = rt.画图自主冷却表
    let 聊天码 = rt.聊天码
    let 解析当前或唯一绑定聊 = (...__a) => rt.解析当前或唯一绑定聊(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 记限Map = (...__a) => rt.记限Map(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读客串参考图库 = (...__a) => rt.读客串参考图库(...__a)
    let 读视频配额 = (...__a) => rt.读视频配额(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 轮来源 = rt.轮来源
    // 2026-12-14：网页版画图工具 wx_draw（主人与群友均可喊画，基础格式校验 + 单飞异步出图回发）。
    try {
      注册托管工具({
        name: 'wx_draw',
        description:
          '后台异步画图或短视频，完成自动发当前聊天（约 30~40 秒）。自主二创传 autonomous: true；入队后用 wx_say 应一声稍等，勿重复或假装已发。',
        parameters: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description: '100~350 字视觉分镜，严禁干瘪短句。带 ref_images 勿复述外貌，专注动态/机位/道具；无参考图写外貌；视频写运镜动作。',
            },
            style: {
              type: 'string',
              description: '可选画风',
            },
            media_type: {
              type: 'string',
              enum: ['image', 'video'],
              description: 'image（默认）/video；自主仅支持 image',
            },
            ref_images: {
              type: 'array',
              items: { type: 'string' },
              description: '参考图（生图≤10，视频≤3，禁本地路径）；自己必带 "self"；他人设填名字/ID；群图填 8 位短号；Q 版加 #chibi',
            },
            ref_image: {
              type: 'string',
              description: '单张参考图：8 位短号/"self"/人设名；禁本地路径',
            },
            autonomous: {
              type: 'boolean',
              description: '自主即兴传 true',
            },
            chat: {
              type: 'string',
              description: '目标聊天（外人轮禁指定他聊）',
            },
          },
          required: ['prompt'],
          additionalProperties: false,
        },
        output: 输出,
        execute: async (参数, 执行) => {
          let 键 = ''
          try {
            键 = 会话键(执行 && 执行.agent && 执行.agent.session && 执行.agent.session.id)
          } catch {}
          const 配置 = 读配置()
          const 人设态 = 键 ? 取会话人设信息(键, 配置) : { persona: null }
          const 人设名 = (人设态 && 人设态.persona && 人设态.persona.name) || ''
          const 自主画图 = Boolean(参数 && 参数.autonomous)
          const 媒体类型 = 自主画图 ? 'image' : (String((参数 && 参数.media_type) || 'image').trim().toLowerCase() === 'video' ? 'video' : 'image')

          if (配置.允许画图 !== true) {
            return { ok: false, 说: buildDrawRefusalGuidance('DRAW_DISABLED', { personaName: 人设名 }) }
          }

          const 这轮是微信的 = Boolean(键 && 轮来源.get(键) === 'wechat')
          const 外人 = Boolean((执行 && 执行.forceOutsider) || (键 && 外人轮.has(键)))
          const 指定聊天 = String((参数 && 参数.chat) || '').trim()
          const 当前聊 = 解析当前或唯一绑定聊(配置, 键, 这轮是微信的)
          if (外人 && 指定聊天 && (!当前聊 || 指定聊天 !== 当前聊)) {
            return { ok: false, 说: '这一轮是微信外人发的：画完只能发回当前聊天，不能指定别的聊天' }
          }
          let 聊天 = 指定聊天 || 当前聊 || ''
          if (!聊天) {
            return {
              ok: false,
              说: 这轮是微信的 ? '不知道发给谁：这一轮没记下是哪个聊天来的' : '这一轮不是微信叫的，且未指定已绑定聊天',
            }
          }
          if (聊天 && (!当前聊 || 聊天 !== 当前聊)) {
            const 聊析 = 解析聊天外号(配置, 聊天, 'wx_draw')
            if (!聊析.ok) return { ok: false, 说: 聊析.reason }
            聊天 = 聊析.chat
          }
          const 是群聊 = 猜群聊(聊天)
          if (isChatOutboundBlocked(配置, 聊天, { chatId: 聊天码.get(聊天), isGroup: 是群聊 })) {
            记账(`wx_draw 没入队（「${聊天}」在屏蔽规则里）`)
            return { ok: false, 说: `「${聊天}」在屏蔽规则里，这里不发` }
          }

          // 若队列已因验证码/掉登录暂停，直接返回脱敏提示，不再跑审核浪费 token
          const 现状 = drawManager.getStatus()
          if (现状.pausedForAuth) {
            return {
              ok: false,
              说: buildDrawRefusalGuidance('AUTH_OR_CAPTCHA_REQUIRED', { personaName: 人设名 }),
            }
          }

          // 自主即兴画图冷却/视频/队列门控（防刷屏护栏）
          const autoChatKey = 聊天码.get(聊天) || 聊天
          const autoGate = evaluateAutonomousDrawGate({
            autonomous: 自主画图,
            isMaster: !外人,
            lastAutonomousAt: 画图自主冷却表.get(autoChatKey) || 0,
            queueLength: Number(现状.queueLength || 0) + (现状.activeJob ? 1 : 0),
            mediaType: 媒体类型,
          })
          if (!autoGate.allow) {
            记账(`[wx_draw] 自主画图门控拦截（${聊天} · ${autoGate.code}）：${autoGate.reason || ''}`)
            return { ok: false, 说: autoGate.reason }
          }

          // 群友每日视频配额门控（把排队/执行中的群友视频也算占位，防并发刷爆；主人生视频不限次）
          if (媒体类型 === 'video') {
            const 画配 = 取画图配置()
            const 视频配额门 = evaluateVideoQuotaGate({
              isMaster: !外人,
              quotaState: 读视频配额(),
              inFlightGuestVideos: drawManager.getStatus().inFlightGuestVideoCount,
              dailyLimit: 画配.guestDailyVideoLimit,
            })
            if (!视频配额门.allow) {
              记账(`[wx_draw] 群友视频配额拦截（${聊天} · ${(外人 ? '群友' : '主人')} · used=${视频配额门.used}/${视频配额门.limit}）`)
              return {
                ok: false,
                说: buildDrawRefusalGuidance('VIDEO_QUOTA_EXCEEDED', { personaName: 人设名 }),
              }
            }
          }

          const rawPrompt = String((参数 && 参数.prompt) || '').trim()
          const rawStyle = String((参数 && 参数.style) || '').trim()

          // 外人画图情绪/傲娇门控：被拒时不耗审核 token、也不碰浏览器
          const 现说 = 键 ? 当前说话人.get(键) : null
          const speakerKey = (现说 && (现说.id || 现说.name)) || (外人 ? 'outsider' : 'owner')
          const gateKey = `${聊天码.get(聊天) || 聊天}|${speakerKey}`
          let moodEff = { mood: 'normal', reason: '', familiar: false }
          if (外人) {
            const 卡表 = 读人物卡((现说 && 现说.memoryBucket) || '')
            const 谁卡 = (现说 && ((现说.id && 卡表[现说.id]) || (现说.name && 卡表[现说.name]))) || null
            const eff = resolveProfileMood(谁卡, Date.now())
            moodEff = { mood: eff.mood, reason: eff.reason, familiar: Boolean(eff.familiar) }
          }
          const gate = evaluateDrawMoodGate({
            isMaster: !外人,
            personaId: (人设态 && 人设态.persona && 人设态.persona.id) || '',
            personaName: 人设名,
            engine: (人设态 && 人设态.persona && 人设态.persona.engine) || '',
            mood: moodEff.mood,
            moodReason: moodEff.reason,
            familiar: moodEff.familiar,
            userMessage: (现说 && 现说.text) || '',
            rawPrompt,
            pendingBegAt: 画图待哄表.get(gateKey) || 0,
            lastSuccessAt: 画图最近成功表.get(gateKey) || 0,
            autonomous: 自主画图,
          })
          if (gate.clearPendingBeg) 画图待哄表.delete(gateKey)
          if (gate.setPendingBeg) 记限Map(画图待哄表, gateKey, Date.now())
          if (!gate.allow) {
            记账(`[wx_draw] 情绪/傲娇拒画（${聊天} · ${gate.code}/${gate.style} · ${(现说 && 现说.name) || '群友'}）：${gate.reason}`)
            return {
              ok: false,
              说: buildDrawMoodRefusalGuidance(gate.code, {
                style: gate.style,
                personaName: 人设名,
                moodReason: moodEff.reason,
              }),
            }
          }

          const 当人设 = 人设态 && 人设态.persona
          const 人设们 = normalizePersonaList(配置.人设列表)
          const 客串角色们 = 读客串参考图库()
          const 可用客串态 = 客串角色们.map((c) => ({
            ...c,
            hasAdult: Boolean(c.adultPath && existsSync(c.adultPath)),
            hasChibi: Boolean(c.chibiPath && existsSync(c.chibiPath)),
          }))
          const 可用人设态 = 人设们.map((p) => {
            const lp = String((p && p.drawRefImagePath) || '').trim()
            const pid = String((p && p.id) || '').trim().toLowerCase()
            const 客串项 = 可用客串态.find((c) => c.personaId && String(c.personaId).trim().toLowerCase() === pid)
            const adultPath = (客串项 && 客串项.adultPath) || lp
            const chibiPath = (客串项 && 客串项.chibiPath) || ''
            return {
              ...p,
              adultPath,
              chibiPath,
              hasPortrait: Boolean((adultPath && existsSync(adultPath)) || (chibiPath && existsSync(chibiPath))),
            }
          })
          const 引用析 = extractDrawRefHandles(
            参数 && 参数.ref_images != null ? 参数.ref_images : (参数 && 参数.ref_image),
            { personas: 人设们, currentPersonaId: 当人设 && 当人设.id, castChars: 可用客串态, mediaType: 媒体类型 },
          )
          if (!引用析.ok) {
            记账(`[wx_draw] 参考图引用非法（${聊天}）：${引用析.reason}`)
            return { ok: false, 说: 引用析.reason }
          }
          const 立绘路径 = String((当人设 && 当人设.drawRefImagePath) || '').trim()
          const 当前人设Id = String((当人设 && 当人设.id) || '').trim().toLowerCase()
          const 当前人设态 = 可用人设态.find((p) => p && String(p.id || '').trim().toLowerCase() === 当前人设Id) || null
          const 当前客串 = 可用客串态.find((c) => c.personaId && String(c.personaId).trim().toLowerCase() === 当前人设Id)
          const 有立绘 = Boolean((立绘路径 && existsSync(立绘路径)) || (当前客串 && 当前客串.hasChibi))
          const 参考解析 = resolveAutoDrawRefHandles({
            existingHandles: 引用析.handles,
            currentPersona: 当人设 ? { ...当人设, hasPortrait: 有立绘 } : null,
            allPersonas: 可用人设态,
            castChars: 可用客串态,
            prompt: rawPrompt,
            style: rawStyle,
            userMessage: (现说 && 现说.text) || '',
            mediaType: 媒体类型,
          })
          const 参考句柄们 = 参考解析.handles
          if (参考解析.autoAddedSelf) {
            记账(`[wx_draw] 兜底补全当前人设自画像参考图（self）→ ${聊天}`)
          }
          if (参考解析.autoAddedPersonas.length) {
            记账(`[wx_draw] 兜底补全关联人设参考图（${参考解析.autoAddedPersonas.map((x) => x.name || x.id).join('、')}）→ ${聊天}`)
          }
          if (参考解析.autoAddedCast.length) {
            记账(`[wx_draw] 兜底补全客串 AI 角色参考图（${参考解析.autoAddedCast.map((x) => x.name || x.id).join('、')}）→ ${聊天}`)
          }
          const 聊天id = 聊天码.get(聊天) || ''
          const tempDirs = []
          let 已入队 = false
          try {
            const 参考路径们 = []
            const 参考标签们 = []
            for (const handle of 参考句柄们) {
              let rawPath = ''
              let 标签 = ''
              const hm = String(handle).match(/^(.*?)(?:#(chibi|adult))$/i)
              const 基础句柄 = hm ? hm[1] : String(handle)
              const 显式变体 = hm ? hm[2].toLowerCase() : ''
              const 期望变体 = 参考解析.forceAdult ? 'adult' : (显式变体 || (参考解析.preferChibi ? 'chibi' : 'adult'))
              const 选立绘 = (adultPath, chibiPath, name) => {
                const 规 = String(adultPath || '').trim()
                const Q = String(chibiPath || '').trim()
                const 有规 = Boolean(规 && existsSync(规))
                const 有Q = Boolean(Q && existsSync(Q))
                if (期望变体 === 'chibi') {
                  if (有Q) return { path: Q, usedChibi: true, label: `${name}（Q版）` }
                  if (有规) return { path: 规, usedChibi: false, label: name }
                } else {
                  if (有规) return { path: 规, usedChibi: false, label: name }
                  if (有Q) return { path: Q, usedChibi: true, label: `${name}（Q版）` }
                }
                return { path: '', usedChibi: false, label: name }
              }
              if (基础句柄 === 'self') {
                const 规 = String((当前人设态 && 当前人设态.adultPath) || 立绘路径).trim()
                const Q = String((当前人设态 && 当前人设态.chibiPath) || (当前客串 && 当前客串.chibiPath) || '').trim()
                if (!规 && !Q) {
                  return { ok: false, 说: '当前人设还没设置自画像默认立绘，请改用纯文字画，或自然告诉对方还没配自画像立绘。' }
                }
                const 选 = 选立绘(规, Q, String((当人设 && 当人设.name) || '主角').trim())
                if (!选.path) {
                  return { ok: false, 说: '当前人设的自画像默认立绘文件不存在，请改用纯文字画，或提醒主人重新设置自画像立绘。' }
                }
                rawPath = 选.path
                标签 = 选.label
              } else if (基础句柄.startsWith('persona:')) {
                const targetId = 基础句柄.slice('persona:'.length).trim()
                const 目标设 = 可用人设态.find((p) => p && String(p.id || '').trim().toLowerCase() === targetId.toLowerCase())
                const 目标真设 = 人设们.find((p) => p && String(p.id || '').trim().toLowerCase() === targetId.toLowerCase())
                const 目标规 = String((目标设 && 目标设.adultPath) || (目标真设 && 目标真设.drawRefImagePath) || '').trim()
                const 目标Q = String((目标设 && 目标设.chibiPath) || '').trim()
                const 目标名 = String((目标设 && 目标设.name) || (目标真设 && 目标真设.name) || targetId).trim()
                if (!目标设 || (!目标规 && !目标Q)) {
                  return { ok: false, 说: `人设「${目标名}」还没设置自画像默认立绘，请改用纯文字画，或自然告诉对方还没配自画像立绘。` }
                }
                const 选 = 选立绘(目标规, 目标Q, 目标名)
                if (!选.path) {
                  return { ok: false, 说: `人设「${目标名}」的自画像默认立绘文件不存在，请改用纯文字画，或提醒主人重新设置自画像立绘。` }
                }
                rawPath = 选.path
                标签 = 选.label
              } else if (基础句柄.startsWith('cast:')) {
                const castId = 基础句柄.slice('cast:'.length).trim().toLowerCase()
                const 客串 = 可用客串态.find((c) => String((c && c.id) || '').trim().toLowerCase() === castId && !c.personaId)
                const 客串名 = String((客串 && 客串.name) || castId).trim()
                if (!客串 || (!客串.hasAdult && !客串.hasChibi)) {
                  return { ok: false, 说: `客串角色「${客串名}」还没配置可用的参考立绘，请改用纯文字画。` }
                }
                const 选 = 选立绘(客串.adultPath, 客串.chibiPath, 客串名)
                if (!选.path) {
                  return { ok: false, 说: `客串角色「${客串名}」的参考立绘文件不存在，请改用纯文字画。` }
                }
                rawPath = 选.path
                标签 = 选.label
              } else {
                const 条 = 取参考图引用(聊天, 聊天id, 基础句柄)
                const 安全路径 = 条 ? 安全参考图路径(条.path) : ''
                if (!条 || !安全路径) {
                  return { ok: false, 说: `参考图短号 #${基础句柄} 在当前聊天找不到或已过期，请改用纯文字画，或让对方重新发一次图。` }
                }
                rawPath = 安全路径
                标签 = ''
              }

              let 准备 = null
              try {
                准备 = await 准备图片(rawPath)
              } catch (error) {
                准备 = { ok: false, reason: String((error && error.message) || error) }
              }
              if (!准备 || !准备.ok) {
                return { ok: false, 说: `参考图处理失败（${(准备 && 准备.reason) || '无法读取'}），请改用纯文字画。` }
              }
              if (准备.临时) tempDirs.push(准备.临时)
              const 供图路径 = String(准备.path || rawPath)
              参考路径们.push(供图路径)
              参考标签们.push(标签 || '')
            }

            // 读取当前聊天最近 N 次画图历史（按群/私聊隔离，纯内存零落盘）
            const 历史键 = 聊天id || 聊天
            const 最近画图历史 = 画图最近历史表.get(历史键) || []
            const 当前用户原话 = (现说 && 现说.text) || ''

            // 基础格式/防路径校验 + 分桶避重抽签 + 非用户点名时的复读惯性破冰
            const 审 = prepareDrawPrompt(rawPrompt, rawStyle, {
              mediaType: 媒体类型,
              userMessage: 当前用户原话,
              recentHistory: 最近画图历史,
              autoBreakInertia: true,
            })
            if (!审.ok) {
              记账(`[wx_draw] 提示词校验未通过（${聊天} · ${审.code}）：${审.reason} | 原词=${掐短(rawPrompt, 40)}`)
              return {
                ok: false,
                说: buildDrawRefusalGuidance(审.code, { personaName: 人设名 }),
              }
            }

            const instruction = buildDrawPromptInstruction(审.sanitizedPrompt, 审.cleanedStyle, {
              refCount: 参考路径们.length,
              refLabels: 参考标签们,
              mediaType: 媒体类型,
              styleBucket: 审.styleBucket,
              overrideInertialStyle: 审.inertiaBroken === true,
            })
            const 回批 = 回批表.get(键) || {}
            const 批号 = 这轮是微信的 && 回批.chat === 聊天 ? (回批.batchId || '') : ''

            // 所有 await（包括参考图准备）结束后、紧贴 enqueue 之前同步复核视频配额，消除并发 TOCTOU。
            if (媒体类型 === 'video') {
              const 画配复核 = 取画图配置()
              const 视频配额复核 = evaluateVideoQuotaGate({
                isMaster: !外人,
                quotaState: 读视频配额(),
                inFlightGuestVideos: drawManager.getStatus().inFlightGuestVideoCount,
                dailyLimit: 画配复核.guestDailyVideoLimit,
              })
              if (!视频配额复核.allow) {
                记账(`[wx_draw] 群友视频配额复核拦截（${聊天} · ${(外人 ? '群友' : '主人')} · used=${视频配额复核.used}/${视频配额复核.limit}）`)
                return {
                  ok: false,
                  说: buildDrawRefusalGuidance('VIDEO_QUOTA_EXCEEDED', { personaName: 人设名 }),
                }
              }
            }
            const 新指纹 = buildDrawHistoryEntry({
              prompt: 审.sanitizedPrompt,
              style: 审.cleanedStyle,
              isRandom: 审.randomStyle,
              userMessage: 当前用户原话,
            })
            const 入 = drawManager.enqueue({
              chat: 聊天,
              isGroup: 是群聊,
              batchId: 批号,
              requester: (现说 && 现说.name) || (外人 ? '群友' : '主人'),
              mediaType: 媒体类型,
              isMaster: !外人,
              sanitizedPrompt: 审.sanitizedPrompt,
              instruction,
              refImagePaths: 参考路径们,
              cleanupDirs: tempDirs,
              cleanupPaths: tempDirs,
              successGateKey: 外人 ? gateKey : '',
              autonomous: 自主画图,
              autoCooldownKey: autoChatKey,
              historyKey: 历史键,
              historyFingerprint: 新指纹,
            })
            if (!入.ok) {
              记账(`[wx_draw] 入队失败（${聊天} · ${入.code}）：${入.reason}`)
              return {
                ok: false,
                说: buildDrawRefusalGuidance(入.code, { personaName: 人设名 }),
              }
            }
            if (自主画图) 记限Map(画图自主冷却表, autoChatKey, Date.now(), 100)
            已入队 = true
            const 标签摘要 = 参考标签们.some(Boolean)
              ? `：${参考标签们.map((x, i) => (x ? `图${i + 1}=${x}` : `图${i + 1}=附加参考图`)).join('、')}`
              : ''
            const 风格摘要 = 审.inertiaBroken
              ? `（破冰切风：${审.cleanedStyle}）`
              : (审.randomStyle && 审.cleanedStyle ? `（随机画风：${审.cleanedStyle}）` : '')
            记账(`[wx_draw] 已入单飞画图队列 #${入.position} → ${聊天}${参考路径们.length ? `（带参考图 ${参考路径们.length} 张${标签摘要}）` : ''}${风格摘要}（画面词：${掐短(审.sanitizedPrompt, 45)}）`)
            const 语气提示 = 外人 && gate.grudgingHint ? `（${gate.grudgingHint}）` : ''
            const 多样性提示 = buildDrawDiversityHint(审.inertiaInfo, {
              inertiaBroken: 审.inertiaBroken,
              newStyle: 审.cleanedStyle,
            })
            if (自主画图) {
              return {
                ok: true,
                说: `自主画图已入后台队列（当前排第 ${入.position} 位，约 30~40 秒出图），画完会自动把高清图片发回「${聊天}」；你可以自然接话或卖个关子（不用非得说“稍等我画一下”），切勿重复调 wx_draw${多样性提示}。`,
              }
            }
            if (媒体类型 === 'video') {
              return {
                ok: true,
                说: `视频已加入后台队列（当前排第 ${入.position} 位，约 1~3 分钟出视频），做完后会自动把短视频发回「${聊天}」；`
                  + `你现在可以自然回一句“稍等我做个视频”${语气提示}，不要重复调 wx_draw，也不要说已经发出${多样性提示}。`,
              }
            }
            return {
              ok: true,
              说: `画图已加入后台队列（当前排第 ${入.position} 位，约 30~40 秒出图），画完后会自动把高清图片发回「${聊天}」；`
                + `你现在可以自然回一句“稍等我画一下”${语气提示}，不要重复调 wx_draw，也不要说已经发出${多样性提示}。`,
            }
          } finally {
            if (!已入队 && tempDirs.length) {
              for (const d of tempDirs) {
                try { rmSync(d, { recursive: true, force: true }) } catch {}
              }
            }
          }
        },
      })
      记账('工具 wx_draw 挂上了')
    } catch (error) {
      记账('工具 wx_draw 挂不上：' + String((error && error.message) || error))
    }
}
