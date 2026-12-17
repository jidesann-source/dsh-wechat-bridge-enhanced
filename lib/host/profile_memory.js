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

export function createProfileMemory(rt) {
    const ctx = rt.ctx
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 反重力运行器 = rt.反重力运行器
    let 取会话活跃外号目标 = (...__a) => rt.取会话活跃外号目标(...__a)
    let 取会话记忆桶 = (...__a) => rt.取会话记忆桶(...__a)
    let 回 = (...__a) => rt.回(...__a)
    let 回批表 = rt.回批表
    let 回给表 = rt.回给表
    let 外人轮 = rt.外人轮
    let 安全写JSON = (...__a) => rt.安全写JSON(...__a)
    let 安全群名文件 = (...__a) => rt.安全群名文件(...__a)
    let 工具已发 = rt.工具已发
    let 当前说话人 = rt.当前说话人
    let 推反馈 = (...__a) => rt.推反馈(...__a)
    let 新id = (...__a) => rt.新id(...__a)
    let 是主人 = (...__a) => rt.是主人(...__a)
    let 本轮续聊 = rt.本轮续聊
    let 测试轮 = rt.测试轮
    let 画像注入记录 = rt.画像注入记录
    let 聊天码 = rt.聊天码
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 轮来源 = rt.轮来源
  const 规整记忆桶 = (bucketId = '') => sanitizePersonaId(bucketId)
  const 人物卡文件路径 = (bucketId = '') => join(目录, buildPersonaProfileFilename(bucketId, 'profiles'))
  const 人物样本文件路径 = (bucketId = '') => join(目录, buildPersonaProfileFilename(bucketId, 'samples'))
  /** 分桶人物卡缓存：bucketId('' = 主桶) -> 表对象 */
  const 人物卡缓存表 = new Map()

  const 读人物卡 = (bucketId = '') => {
    const b = 规整记忆桶(bucketId)
    if (人物卡缓存表.has(b)) return 人物卡缓存表.get(b)
    let 表 = {}
    try {
      const o = JSON.parse(readFileSync(人物卡文件路径(b), 'utf8').replace(/^\uFEFF/, ''))
      if (o && typeof o === 'object' && !Array.isArray(o)) 表 = o
    } catch (error) {
      表 = {}
    }
    人物卡缓存表.set(b, 表)
    return 表
  }

  const 写人物卡 = (表, bucketId = '') => {
    const b = 规整记忆桶(bucketId)
    人物卡缓存表.set(b, 表)
    return 安全写JSON(人物卡文件路径(b), 表)
  }

  // 2026-11-30：待总结发言样本单独落盘（wechat-profile-samples.json），
  // 不再随 DSH 重启清零；也绝不写进 wechat-profiles.json，老版本仍能原样读人物卡。
  // 文件形状：{ [wxid]: { name, samples: string[<=16], pending } }
  /** 分桶样本池：bucketId('' = 主桶) -> { map: Map, cache: object|null, loaded: boolean } */
  const 样本池表 = new Map()
  const 取样本池 = (bucketId = '') => {
    const b = 规整记忆桶(bucketId)
    let 池 = 样本池表.get(b)
    if (!池) {
      池 = { map: new Map(), cache: null, loaded: false }
      样本池表.set(b, 池)
    }
    return 池
  }

  /** 懒加载样本文件；不存在 / 损坏 / 形状不对都安全回退 {}。 */
  const 读样本文件 = (bucketId = '') => {
    const b = 规整记忆桶(bucketId)
    const 池 = 取样本池(b)
    if (池.cache) return 池.cache
    let 表 = {}
    try {
      const o = JSON.parse(readFileSync(人物样本文件路径(b), 'utf8').replace(/^\uFEFF/, ''))
      表 = sanitizeProfileSamplesTable(o)
    } catch (error) {
      表 = {}
    }
    池.cache = 表
    return 池.cache
  }

  const 写样本文件 = (表, bucketId = '') => {
    const b = 规整记忆桶(bucketId)
    const 池 = 取样本池(b)
    池.cache = 表
    return 安全写JSON(人物样本文件路径(b), 表)
  }

  /** 启动 / 首次用到时把磁盘上的样本 + pending 灌回内存（重启不清零）。 */
  const 确保样本已加载 = (bucketId = '') => {
    const b = 规整记忆桶(bucketId)
    const 池 = 取样本池(b)
    if (池.loaded) return
    池.loaded = true
    const 表 = 读样本文件(b)
    for (const [键, 桶] of Object.entries(表)) {
      if (池.map.has(键)) continue
      池.map.set(键, { name: 桶.name, samples: [...桶.samples], pending: 桶.pending })
    }
  }

  /** 内存 Map → 磁盘整表落盘（每次入站写一次，量很小，无需额外定时器）。 */
  const 落盘外人样本 = (bucketId = '') => {
    const b = 规整记忆桶(bucketId)
    确保样本已加载(b)
    const 池 = 取样本池(b)
    const 表 = {}
    for (const [键, 桶] of 池.map) {
      const 净 = normalizeProfileSampleBucket(桶)
      if (!净.samples.length && !净.pending) continue
      表[键] = 净
    }
    写样本文件(表, b)
  }

  /** 清掉某人的内存 + 磁盘待总结样本（提炼成功 / 删除人物卡时用）。 */
  const 清掉某人样本 = (键, bucketId = '') => {
    const k = String(键 == null ? '' : 键).trim()
    if (!k) return false
    const b = 规整记忆桶(bucketId)
    const 池 = 取样本池(b)
    池.map.delete(k)
    const 表 = 读样本文件(b)
    if (!Object.prototype.hasOwnProperty.call(表, k)) return false
    const 新 = { ...表 }
    delete 新[k]
    写样本文件(新, b)
    return true
  }

  /** 人物卡表里已经没了的 key：把样本文件的残留一并清掉（防孤儿样本越攒越多）。 */
  const 清残留样本 = (人物表, 原因 = '定时', bucketId = '') => {
    const 键们 = new Set(Object.keys(人物表 || {}))
    // 人物卡整表读空（文件损坏 / 还没建过）时绝不跟着清样本，免得一次读坏把攒的样本全抹了。
    if (!键们.size) return 0
    const b = 规整记忆桶(bucketId)
    确保样本已加载(b)
    const 池 = 取样本池(b)
    const 原表 = 读样本文件(b)
    const { kept, removed } = pruneProfileSamples(原表, 键们)
    if (!removed.length) return 0
    for (const 键 of removed) 池.map.delete(键)
    写样本文件(kept, b)
    记账(`人物卡样本清理（${原因}${b ? ` · 人设:${b}` : ''}）：清掉 ${removed.length} 份已不在人物卡里的待总结样本`)
    return removed.length
  }

  /** 列出全部活跃人物卡记忆桶：始终含主桶 ''，开启人设独立记忆时附带各非默认人设桶。 */
  const 列出活跃记忆桶 = (配置 = 读配置()) => {
    const 列表 = Array.isArray(配置 && 配置.人设列表) ? 配置.人设列表 : []
    const 默认Id = sanitizePersonaId(配置 && 配置.默认人设)
    const 独立开 = !(配置 && 配置.人设独立记忆 === false)
    const 默人设 = 默认Id ? 列表.find((p) => p.id === 默认Id) || null : null
    const 出 = [{
      id: '',
      label: 默人设 ? `${默人设.name}（默认）` : '默认共享桶',
      personaId: 默人设 ? 默人设.id : '',
      isolated: false,
    }]
    if (!独立开) return 出
    for (const p of 列表) {
      const r = resolvePersonaMemoryBucket({
        personas: 列表,
        defaultPersonaId: 默认Id,
        personaId: p.id,
        isolateMemory: true,
      })
      if (!r.bucketId) continue
      出.push({
        id: r.bucketId,
        label: p.name,
        personaId: p.id,
        isolated: true,
      })
    }
    return 出
  }

  /** 按「自动清理天数」清掉很久没说话的人物卡；0 = 不按天数清。 */
  const 清人物卡 = (原因 = '定时', 指定桶 = null) => {
    const 配置 = 读配置()
    const 天 = Number(配置.自动清理天数)
    const 桶们 = 指定桶 != null ? [规整记忆桶(指定桶)] : 列出活跃记忆桶(配置).map((x) => x.id)
    let 总条数 = 0
    let 总清掉 = 0
    for (const b of 桶们) {
      const 表 = 读人物卡(b)
      if (!Number.isFinite(天) || 天 <= 0) {
        // 不按天数清也要顺手收掉样本文件里的孤儿 key（人物卡整表为空时内部会自动跳过）。
        清残留样本(表, 原因, b)
        总条数 += Object.keys(表).length
        continue
      }
      const 截止 = Date.now() - 天 * 86400000
      const 新 = {}
      let 清掉 = 0
      for (const [k, v] of Object.entries(表)) {
        const 末 = Number(v && v.lastSeen)
        if (Number.isFinite(末) && 末 > 0 && 末 < 截止) {
          清掉 += 1
          continue
        }
        新[k] = v
      }
      if (清掉) {
        写人物卡(新, b)
        记账(`人物卡清理（${原因}${b ? ` · 人设:${b}` : ''}）：清掉 ${清掉} 张 ${天} 天没说话的，留 ${Object.keys(新).length} 张`)
      }
      // 清掉的人物卡不再留着待总结样本，否则下次同名 / 同 wxid 回来会带着旧话。
      清残留样本(新, 原因, b)
      总条数 += Object.keys(新).length
      总清掉 += 清掉
    }
    return { 条数: 总条数, 清掉: 总清掉 }
  }

  /** 入站消息自动更新人物卡；主人 / 测试 / 开关关着都不记。 */
  const 记人物卡 = (谁id, 谁名, 主人说的, 是测试, bucketId = '', 当前聊天标识 = '') => {
    if (主人说的 || 是测试) return null
    const 配置 = 读配置()
    if (配置.外人人物卡 === false) return null
    const 键 = String(谁id || 谁名 || '').trim()
    if (!键) return null
    const b = 规整记忆桶(bucketId)
    try {
      const 旧表 = 读人物卡(b)
      const 补 = 谁名 ? { name: 谁名 } : {}
      if (String(当前聊天标识 || '').trim()) 补.chatKey = String(当前聊天标识).trim()
      const 新表 = upsertPersonProfile(旧表, 键, 补, Date.now())
      // 同一个人可能先后用昵称 / wxid 当键：把昵称键上的标签、备注迁到 wxid 名下，
      // 别因为换了键就把手工维护过的画像弄丢。
      if (谁id && 谁名 && 键 === String(谁id).trim()) {
        const 名键 = String(谁名).trim()
        const 旧名卡 = 名键 && 名键 !== 键 ? 新表[名键] : null
        if (旧名卡) {
          const 新卡 = 新表[键]
          if ((!新卡.tags || !新卡.tags.length) && Array.isArray(旧名卡.tags)) {
            新卡.tags = 旧名卡.tags.map(String).filter(Boolean).slice(0, 5)
          }
          if (!新卡.bio && 旧名卡.bio) 新卡.bio = String(旧名卡.bio).slice(0, 100)
          if (!新卡.note && 旧名卡.note) 新卡.note = String(旧名卡.note).slice(0, 120)
          const 旧外号 = normalizeNickname(旧名卡.nickname)
          if (!新卡.nickname && 旧外号) {
            新卡.nickname = 旧外号
            if (旧名卡.nicknameSource) 新卡.nicknameSource = 旧名卡.nicknameSource
          }
          if (!新卡.nicknameLocked && 旧名卡.nicknameLocked) 新卡.nicknameLocked = true
          const 旧池 = Array.isArray(旧名卡.nicknames) ? 旧名卡.nicknames : []
          const 现池 = Array.isArray(新卡.nicknames) ? 新卡.nicknames : []
          const 合池 = normalizeNicknameList([...现池, ...旧池], { exclude: [新卡.name, 新卡.nickname], max: 5 })
          if (合池.length) 新卡.nicknames = 合池
          delete 新表[名键]
          // 待总结样本也跟着从昵称键迁到 wxid 键，别让换键把攒的句子变成孤儿。
          const 旧样本 = 读样本文件(b)[名键]
          if (旧样本) {
            确保样本已加载(b)
            const 池 = 取样本池(b)
            const 现桶 = 池.map.get(键) || { name: 谁名 || 键, samples: [], pending: 0 }
            const 合桶 = normalizeProfileSampleBucket({
              name: 现桶.name || 谁名 || 键,
              samples: [...现桶.samples, ...旧样本.samples],
              pending: 现桶.pending + 旧样本.pending,
            })
            池.map.delete(名键)
            池.map.set(键, 合桶)
            落盘外人样本(b)
          }
        }
      }
      写人物卡(新表, b)
      return 新表[键] || null
    } catch (error) {
      记账(`人物卡更新失败：${String((error && error.message) || error)}`)
      return null
    }
  }

  // ---------- 2026-11-30 外人人物卡异步自动提炼（只写 wechat-profiles.json，绝不碰主人记忆）----------

  const 正在总结人物卡 = new Set()
  // 2026-11-30：熟人画像按「会话 × 说话人」节流注入，别每轮重复塞同一行（见 host_logic.shouldInjectProfileHint）
  const 宿主看图可用 = () => {
    try {
      const llm = ctx && typeof ctx.get === 'function' ? ctx.get('llm') : ctx && ctx.llm
      const att = ctx && typeof ctx.get === 'function' ? ctx.get('attachments') : ctx && ctx.attachments
      return Boolean(llm && typeof llm.prepareCall === 'function' && att && typeof att.saveImage === 'function')
    } catch (error) {
      return false
    }
  }

  const 宿主看图选项 = (配置) => ({
    hostAvailable: 宿主看图可用(),
    agyVision: 配置 && 配置.反重力看图 !== false
      ? (params) => 反重力运行器.inspectImage({ ...params, cfg: 配置 })
      : null,
    hostVision: 宿主看图可用()
      ? (params) => callHostLlmVision(ctx, 配置, params)
      : null,
  })

  const 调轻量画像模型 = async (系统, 用户, opts = {}) => {
    const 配置 = 读配置()
    const 最大token = Math.max(100, Math.min(4000, Math.floor(Number(opts && opts.maxTokens) || 600)))
    const 超时毫秒 = Math.max(1000, Math.min(120000, Math.floor(Number(opts && opts.timeoutMs) || 20_000)))
    if (配置.视觉走宿主账号 === false) {
      return { ok: false, 说: '已关闭 DSH 登录账号直连，无法调用辅助模型' }
    }
    const rHost = await callHostLlmText(ctx, 配置, {
      system: 系统,
      user: 用户,
      maxTokens: 最大token,
      timeoutMs: 超时毫秒,
    })
    if (rHost && rHost.ok) return rHost
    return {
      ok: false,
      说: `DSH 账号通道失败（${(rHost && rHost.说) || '未知原因'}）`,
    }
  }

  const 异步总结人物卡 = async (键, { force = false, bucketId = '' } = {}) => {
    if (!键) return { ok: false, 说: '缺 wxid' }
    const b = 规整记忆桶(bucketId)
    const 总结锁键 = `${b}:${键}`
    if (正在总结人物卡.has(总结锁键)) return { ok: false, 说: '该人物卡正在提炼中，请稍候' }
    确保样本已加载(b)
    const 池 = 取样本池(b)
    const 桶 = 池.map.get(键)
    const 旧表预读 = 读人物卡(b)
    const 预卡 = 旧表预读[键]
    if (!桶 || !桶.samples.length) {
      if (!force) return { ok: false, 说: '暂无样本' }
      return { ok: false, 说: `「${(预卡 && 预卡.name) || 键}」目前没有新的发言样本，等对方在群里说几句后再点重提炼` }
    }
    const 配置 = 读配置()
    if (!force && (配置.外人人物卡 === false || 配置.自动总结人物卡 === false)) {
      return { ok: false, 说: '人物卡自动总结已关闭' }
    }
    if (!force && isAiPeerAccount(配置, 键, 桶.name || (预卡 && 预卡.name) || '')) {
      return { ok: false, 说: 'AI 乒乓账号跳过自动人物卡提炼' }
    }

    正在总结人物卡.add(总结锁键)
    const 取样 = 桶.samples.slice(-15)
    // 记下开始提炼时的 pending：提炼期间新到的发言要留下，不能被成功回调顺手清掉。
    const 本次待结 = 桶.pending
    const 谁名 = 桶.name || (预卡 && 预卡.name) || 键
    try {
      const 旧表 = 读人物卡(b)
      const 现卡 = 旧表[键] || { name: 谁名, tags: [], note: '' }
      const { system, user } = buildProfileSummaryPrompt(现卡.name || 谁名, 现卡, 取样)
      // 给带思维链的轻量模型留足 token 预算，避免 600 token 被 reasoning 吃满截断 JSON。
      const res = await 调轻量画像模型(system, user, { maxTokens: 1500, timeoutMs: 25000 })
      if (!res.ok) {
        // 提炼失败不清样本：下一句到了还能接着攒 / 重试，别让一次网络抖动白攒 5 句。
        记账(`人物卡自动提炼跳过（${现卡.name || 键}）：${res.说}`)
        return { ok: false, 说: res.说 || '提炼失败' }
      }
      const parsed = parseProfileSummaryJson(res.文)
      if (!parsed.ok) {
        // 同上：解析失败也保留样本，等下次再试；记录原文前 80 字便于排查格式跑偏或截断。
        const 预览 = String(res.文 || '').replace(/\s+/g, ' ').trim().slice(0, 80)
        记账(`人物卡自动提炼丢弃（${现卡.name || 键}）：${parsed.reason}${预览 ? `｜原文=${预览}` : ''}`)
        return { ok: false, 说: parsed.reason || '模型输出无法解析' }
      }
      const 最新表 = 读人物卡(b)
      const 最新卡 = 最新表[键] || 现卡
      const 现名 = 最新卡.name || 谁名
      const 补 = {
        name: 现名,
        bio: parsed.bio || String(最新卡.bio || ''),
        tags: parsed.tags.length ? parsed.tags : (Array.isArray(最新卡.tags) ? 最新卡.tags : []),
        note: parsed.note || String(最新卡.note || ''),
        count: Number.isFinite(Number(最新卡.count)) ? Math.floor(Number(最新卡.count)) : 0,
        summarizedAt: Date.now(),
      }
      const 写后表 = upsertPersonProfile(最新表, 键, 补, Date.now())
      const 写卡 = 写后表[键]
      写人物卡(写后表, b)
      画像注入记录.clear()
      // 提炼成功：把这人的待总结样本从内存和 wechat-profile-samples.json 一起清掉并写盘。
      // 若提炼期间又来了新发言（pending 变大），只留下新增那部分。
      const 现桶 = 池.map.get(键)
      const 新到 = 现桶 ? Math.max(0, 现桶.pending - 本次待结) : 0
      if (新到 > 0) {
        池.map.set(键, { name: 现桶.name, samples: 现桶.samples.slice(-新到), pending: 新到 })
        落盘外人样本(b)
      } else {
        清掉某人样本(键, b)
      }
      const 背景注 = 写卡.bio ? `｜背景=${掐短(写卡.bio, 30)}` : ''
      记账(`🧠 人物卡${force ? '手动重提炼' : '自动提炼'}（${写卡.name}${b ? ` · 人设:${b}` : ''}）：标签=[${写卡.tags.join('、')}]${背景注}｜近期=${掐短(写卡.note, 40)}`)
      return { ok: true, 人物卡: 写卡, 说: `已重新提炼「${写卡.name}」的人物卡` }
    } catch (error) {
      // 出错同样保留样本，下一次触发再试。
      const msg = String((error && error.message) || error).slice(0, 100)
      记账(`人物卡自动提炼出错（${谁名}）：${msg}`)
      return { ok: false, 说: msg }
    } finally {
      正在总结人物卡.delete(总结锁键)
    }
  }

  const 记外人样本并按需总结 = (外人列表, 原文字, 是测试, bucketId = '') => {
    if (是测试 || !Array.isArray(外人列表) || !外人列表.length) return
    const 配置 = 读配置()
    if (配置.外人人物卡 === false || 配置.自动总结人物卡 === false) return
    const 名字到人 = new Map()
    for (const p of 外人列表) {
      if (p && p.nm && (p.id || p.nm)) 名字到人.set(String(p.nm).trim(), p)
    }
    const 默认人 = 外人列表.length === 1 ? 外人列表[0] : null
    const 样本们 = extractSpeakerSamples(原文字, 默认人 ? 默认人.nm : '')
    if (!样本们.length) return

    const b = 规整记忆桶(bucketId)
    // 首次用到才把 wechat-profile-samples.json 灌回内存（重启后 pending 不再清零）。
    确保样本已加载(b)
    const 池 = 取样本池(b)
    const 触碰键 = new Set()
    for (const s of 样本们) {
      const 人 = 名字到人.get(s.name) || (默认人 && s.name === 默认人.nm ? 默认人 : null)
      if (!人) continue
      const 键 = String(人.id || 人.nm || '').trim()
      // ⚠ 主人隔离红线与 AI 号隔离：主人的 id / 名字与 AI 乒乓号永远不攒入外人自动提炼样本。
      if (!键 || 是主人(人.id, 人.nm) || isAiPeerAccount(配置, 人.id, 人.nm)) continue
      const 旧桶 = 池.map.get(键) || { name: 人.nm || 键, samples: [], pending: 0 }
      const 新桶 = pushProfileSample({ ...旧桶, name: 人.nm || 旧桶.name }, s.text)
      池.map.set(键, 新桶)
      触碰键.add(键)
    }

    if (!触碰键.size) return
    // 先落盘再触发总结：哪怕提炼途中 DSH 被关掉，攒到的句数也不会退回上一次。
    落盘外人样本(b)
    const 表 = 读人物卡(b)
    const now = Date.now()
    for (const 键 of 触碰键) {
      const 桶 = 池.map.get(键)
      if (!桶 || 正在总结人物卡.has(`${b}:${键}`)) continue
      // 默认门槛：首次 3 句成卡；已有画像每 12 句刷新，且两次提炼至少隔 60 分钟（见 shouldSummarizeProfile）。
      if (isAiPeerAccount(配置, 键, 桶.name)) continue
      if (shouldSummarizeProfile(表[键], 桶.pending, { now })) {
        void 异步总结人物卡(键, { bucketId: b })
      }
    }
  }

  // ---------- #3 会话膨胀 / 自动轮换进度（2026-12-01 持久化 + Context 双阈值）----------

  function 清联系人画像缓存(targetKey, targetName = '', onlySessionKey = '') {
    const cleanMap = (m) => {
      if (!m || typeof m.delete !== 'function') return
      if (targetKey) m.delete(targetKey)
      if (targetName) m.delete(targetName)
    }
    if (onlySessionKey) {
      cleanMap(画像注入记录.get(onlySessionKey))
      return
    }
    for (const m of 画像注入记录.values()) cleanMap(m)
  }

  /**
   * 消费 AI 回复中的隐藏情绪暗记（[记仇: 原因] / [冷处理: 原因] / [消气]）：
   * - 主人物理免疫，匿名/测试轮免疫；
   * - 同人 30 分钟冷却防连扣（明确 [冷处理] 恶意辱骂可直接升级，[消气] 随时秒原谅）；
   * - 写回人物卡并刷新画像缓存，DSH 与反重力 agy 双引擎统一走这里。
   */
  function 应用AI情绪暗记(directives, targetInfo, sessionKey = '') {
    if (!Array.isArray(directives) || !directives.length) return
    const info = targetInfo && typeof targetInfo === 'object' ? targetInfo : null
    if (!info || info.isMaster || info.isTest) return
    const tid = String(info.id || '').trim()
    const tnm = String(info.name || '').trim()
    if (isAnonymousSpeakerKey(tid, tnm) || 是主人(tid, tnm)) return
    const 桶 = 取会话记忆桶(sessionKey)
    const 表 = 读人物卡(桶)
    const 目标键 = tid || tnm
    if (!目标键) return
    const 旧卡 = 表[目标键] || { name: tnm || 目标键, count: 1 }
    let 现卡 = 旧卡
    let 有变 = false
    const 现在 = Date.now()
    for (const d of directives) {
      if (!d || !d.action) continue
      const r = applyProfileMoodUpdate(现卡, {
        action: d.action,
        reason: d.reason,
        by: 'ai',
        nowMs: 现在,
      })
      if (r.ok && r.changed) {
        现卡 = { ...r.profile, name: tnm || r.profile.name || 目标键 }
        有变 = true
        const 标 = r.effective.mood === 'cold' ? '冷处理' : r.effective.mood === 'annoyed' ? '闹别扭(24h自动消气)' : '消气恢复正常'
        记账(`[小鲸鱼情绪] 「${tnm || 目标键}」→ ${标}${r.reason ? `（${r.reason}）` : ''}`)
      } else if (r.code === 'cooldown') {
        记账(`[小鲸鱼情绪] 「${tnm || 目标键}」命中 30 分钟冷却，跳过重复记仇`)
      }
    }
    if (有变) {
      表[目标键] = 现卡
      写人物卡(表, 桶)
      清联系人画像缓存(目标键, tnm, sessionKey)
    }
  }

  /**
   * 消费 AI 回复中的外号指令（末尾 [记外号]/[删外号] 暗记 或 wx_say.set_nickname 结构化参数）：
   * - 支持群聊里给当前说话人或本群活跃非主人群友起外号、换外号、退回原名；
   * - 受主人锁定(nicknameLocked)、保留称呼、脏词、2 字叠字拦截保护；
   * - 写回人物卡并刷新本会话画像注入缓存，返回逐条执行结果供工具回执。
   */
  function 应用AI外号暗记(directives, targetInfo, sessionKey = '', bucketOverride = null) {
    const 结果们 = []
    if (!Array.isArray(directives) || !directives.length) return 结果们
    const info = targetInfo && typeof targetInfo === 'object' ? targetInfo : null
    if (!info || info.isTest) return 结果们
    const 桶 = bucketOverride != null ? 规整记忆桶(bucketOverride) : 取会话记忆桶(sessionKey)
    let 表 = 读人物卡(桶)
    const 当前聊 = String(回给表.get(sessionKey) || (当前说话人.get(sessionKey) || {}).chat || '').trim()
    const 活跃群聊键 = 当前聊 ? (聊天码.get(当前聊) || 当前聊) : ''
    const allowedTargets = info.isMaster
      ? null
      : 取会话活跃外号目标(活跃群聊键, 表, { id: info.id, name: info.name })
    let 有变 = false
    const 现在 = Date.now()
    for (const d of directives) {
      if (!d || !d.action) continue
      const r = applyProfileNicknameUpdate(表, {
        target: d.target,
        action: d.action,
        nickname: d.nickname,
        speakerId: info.id,
        speakerName: info.name,
        by: 'ai',
        allowedTargets,
        isMasterFn: 是主人,
        nowMs: 现在,
      })
      结果们.push({
        ok: Boolean(r.ok),
        changed: Boolean(r.changed),
        code: r.code || '',
        name: r.name || d.target || info.name || '',
        nickname: r.nickname || '',
        prevNick: r.prevNick || '',
        reason: r.reason || '',
      })
      if (r.ok && r.changed) {
        表 = r.table
        有变 = true
        清联系人画像缓存(r.key, r.name, sessionKey)
        const 动作文 = r.code === 'cleared'
          ? `退回原名（原「${r.prevNick}」）`
          : r.code === 'replaced'
            ? `换外号「${r.prevNick}」→「${r.nickname}」`
            : `起外号「${r.nickname}」`
        记账(`[小鲸鱼外号] 「${r.name || r.key}」${动作文}`)
      } else if (!r.ok && r.code !== 'unchanged' && r.code !== 'already_empty' && r.reason) {
        记账(`[小鲸鱼外号] 忽略「${d.target || info.name || ''}」：${r.reason}`)
      }
    }
    if (有变) 写人物卡(表, 桶)
    return 结果们
  }

  /** 把 应用AI外号暗记 的结果数组压成简短工具回执后缀（空串表示无变动且无报错）。 */
  function 格式化外号执行注(results) {
    if (!Array.isArray(results) || !results.length) return ''
    const 段 = []
    for (const r of results) {
      if (!r) continue
      if (r.ok && r.changed) {
        if (r.code === 'cleared') 段.push(`已清外号「${r.name}」（退回原名）`)
        else if (r.code === 'replaced') 段.push(`已换外号「${r.name}：${r.prevNick} → ${r.nickname}」`)
        else 段.push(`已记外号「${r.name} → ${r.nickname}」`)
      } else if (r.ok && (r.code === 'unchanged' || r.code === 'already_empty' || r.code === 'same_as_name')) {
        段.push(`外号未变（${r.name}）`)
      } else if (!r.ok && r.reason) {
        段.push(`外号未改（${r.reason}）`)
      }
    }
    return 段.length ? `；${段.join('；')}` : ''
  }

  /** 统一剥离并消费出站文本中的情绪暗记、外号暗记与 [继续聊] 信号，绝不发进微信。 */
  function 剥离并消费出站暗记(rawText, sessionKey = '') {
    const 原 = String(rawText == null ? '' : rawText)
    const 已回析 = stripRepliedDirective(原)
    const 情绪析 = extractMoodDirectives(已回析.text)
    const 外号析 = extractNicknameDirectives(情绪析.text)
    const 续聊析 = extractContinueChatDirective(外号析.text)
    const 这轮是微信的 = Boolean(sessionKey && 轮来源.get(sessionKey) === 'wechat')
    let 外号结果 = []
    if (这轮是微信的 && (情绪析.directives.length || 外号析.directives.length)) {
      const 现人 = 当前说话人.get(sessionKey) || null
      const info = {
        id: 现人 && 现人.id,
        name: 现人 && 现人.name,
        isMaster: !外人轮.has(sessionKey),
        isTest: 测试轮.has(sessionKey),
      }
      if (情绪析.directives.length) 应用AI情绪暗记(情绪析.directives, info, sessionKey)
      if (外号析.directives.length) 外号结果 = 应用AI外号暗记(外号析.directives, info, sessionKey)
    }
    if (这轮是微信的 && 续聊析.continueChat && sessionKey) {
      本轮续聊.add(sessionKey)
      if (工具已发.has(sessionKey)) {
        const 回批 = 回批表.get(sessionKey) || {}
        const 现 = 当前说话人.get(sessionKey) || null
        const 续聊群 = 回批.chat || (现 && 现.chat) || 回给表.get(sessionKey) || ''
        const 续聊批 = (现 && 现.batchId) || 回批.batchId || ''
        if (!测试轮.has(sessionKey) && 续聊群 && 续聊批) {
          推反馈({ type: '续聊', chat: 续聊群, batchId: 续聊批 })
        }
      }
    }
    return {
      text: 续聊析.text,
      continueChat: 续聊析.continueChat,
      hasReplied: 已回析.hasReplied,
      repliedOnly: Boolean(已回析.hasReplied && !String(续聊析.text || '').trim()),
      hasDirectives: 情绪析.directives.length > 0 || 外号析.directives.length > 0 || 续聊析.continueChat,
      nicknameDirectives: 这轮是微信的 ? 外号析.directives : [],
      nicknameResults: 外号结果,
    }
  }

  const 大事件状态文件 = join(目录, 'wechat-digest-state.json')
  let 正在总结大事件 = false

  const 默认大事件状态 = () => ({
    lastRunDate: '',
    lastRunAt: 0,
    lastDailyReportDate: '',
    lastSource: '',
    lastError: '',
    lastUpdatedGroups: [],
    diaryMtimeByKey: {},
    lastBackfillDate: '',
  })

  const 读大事件状态 = () => {
    const 基 = 默认大事件状态()
    try {
      const o = JSON.parse(readFileSync(大事件状态文件, 'utf8').replace(/^\uFEFF/, ''))
      if (!o || typeof o !== 'object' || Array.isArray(o)) return 基
      const 出 = { ...基, ...o }
      出.lastUpdatedGroups = Array.isArray(出.lastUpdatedGroups) ? 出.lastUpdatedGroups.map(String) : []
      出.diaryMtimeByKey = 是对象(出.diaryMtimeByKey) ? { ...出.diaryMtimeByKey } : {}
      return 出
    } catch (error) {
      return 基
    }
  }

  const 写大事件状态 = (状态) => 安全写JSON(大事件状态文件, 状态)

  const 大事件记忆根 = () => join(目录, 'memory', 'groups')
  const 大事件日记根 = (配置) => {
    const 自定义 = String((配置 && 配置.日记目录) || '').trim()
    return 自定义 || join(目录, 'wechat-diary')
  }

  const 安全写文本 = (文件, 文本) => {
    try {
      return atomicWriteFileSync(文件, String(文本), { encoding: 'utf8' })
    } catch (error) {
      记账(`写大事件文件失败（${文件}）：${String((error && error.message) || error)}`)
      return false
    }
  }

  const 读群精华 = (群名) => {
    const 文件 = join(大事件记忆根(), `${安全群名文件(群名)}.md`)
    try {
      if (!existsSync(文件)) return { 文件, 文本: '', 解析: parseGroupMemoryMarkdown('') }
      const 文本 = readFileSync(文件, 'utf8')
      return { 文件, 文本, 解析: parseGroupMemoryMarkdown(文本) }
    } catch (error) {
      return { 文件, 文本: '', 解析: parseGroupMemoryMarkdown('') }
    }
  }

  /** 列表只扫目标记忆目录下的 .md，不把大段 markdown 塞进 /state 轮询。 */
  const 列出群大事件 = () => {
    const 根 = 大事件记忆根()
    let 文件们 = []
    try {
      文件们 = readdirSync(根, { withFileTypes: true })
        .filter((x) => x.isFile() && /\.md$/i.test(x.name))
        .map((x) => x.name)
    } catch (error) {
      return []
    }
    const 出 = []
    for (const 文件名 of 文件们) {
      const 路径 = join(根, 文件名)
      try {
        const st = statSync(路径)
        const 文本 = readFileSync(路径, 'utf8')
        const 解析 = parseGroupMemoryMarkdown(文本)
        const 名 = String(解析.groupName || 文件名.replace(/\.md$/i, '')).trim()
        if (!名) continue
        出.push({ name: 名, fileKey: 文件名.replace(/\.md$/i, ''), updatedAt: Number(st.mtimeMs) || 0, sections: 解析.sections })
      } catch (error) {}
    }
    return 出.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** 统计最近 days 个本地日期内、指定群 / 日期的日记文件。 */
  const 扫大事件日记 = (配置, { days = 5, onlyDate = '', onlyGroup = '' } = {}) => {
    const 根 = 大事件日记根(配置)
    const 日期们 = []
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(onlyDate || ''))) {
      日期们.push(String(onlyDate))
    } else {
      const 天数 = Math.max(1, Math.min(30, Math.floor(Number(days) || 5)))
      const now = Date.now()
      for (let i = 0; i < 天数; i++) 日期们.push(formatLocalDateStr(now - i * 24 * 60 * 60 * 1000))
    }

    const 出 = []
    for (const 日期 of 日期们) {
      const 日期目录 = join(根, 日期)
      let 目录项 = []
      try {
        目录项 = readdirSync(日期目录, { withFileTypes: true })
      } catch (error) {
        continue
      }
      const 安全指定群 = onlyGroup ? 安全群名文件(onlyGroup) : ''
      for (const 项 of 目录项) {
        if (!项.isFile() || !/\.(?:md|txt)$/i.test(项.name)) continue
        const 群名 = 项.name.replace(/\.(?:md|txt)$/i, '').trim()
        if (!群名 || (onlyGroup && 群名 !== onlyGroup && 群名 !== 安全指定群)) continue
        const 路径 = join(日期目录, 项.name)
        let st = null
        try { st = statSync(路径) } catch (error) { continue }
        出.push({ 日期, 群名, 路径, mtimeMs: Number(st.mtimeMs) || 0 })
      }
    }
    return 出
  }

  const 有昨日待补 = (配置 = 读配置()) => {
    const 昨日 = formatLocalDateStr(Date.now() - 24 * 60 * 60 * 1000)
    for (const 日记 of 扫大事件日记(配置, { onlyDate: 昨日 })) {
      const 解析 = 读群精华(日记.群名).解析
      const 段 = 解析.sections.find((s) => s.date === 昨日)
      if (!段 || !段.items.length) return true
    }
    return false
  }

  const 执行大事件总结 = async ({
    force = false,
    days = 5,
    onlyDate = '',
    onlyGroup = '',
    source = '定时',
    sendOwnerReport = false,
  } = {}) => {
    if (正在总结大事件) return { ok: false, 说: '正在总结大事件，请稍后再试' }
    正在总结大事件 = true
    const 状态 = 读大事件状态()
    const 配置 = 读配置()
    const 今天 = formatLocalDateStr()
    const 更新群 = new Set()
    const 错误 = []
    let 处理数 = 0
    let 日报说明 = ''
    try {
      const 日记们 = 扫大事件日记(配置, { days, onlyDate, onlyGroup })
      for (const 日记 of 日记们) {
        const 键 = `${日记.日期}/${日记.群名}`
        const 记忆 = 读群精华(日记.群名)
        const 旧段 = 记忆.解析.sections.find((s) => s.date === 日记.日期)
        const 已有有效 = Boolean(旧段 && 旧段.items.length)
        const 源未变 = Number(状态.diaryMtimeByKey[键]) === Number(日记.mtimeMs)
        // 历史日期已有有效条目就别重复花钱；今天则要求源日记 mtime 没变。
        if (!force && 已有有效 && (日记.日期 !== 今天 || 源未变)) continue

        let 原文 = ''
        try {
          原文 = readFileSync(日记.路径, 'utf8')
        } catch (error) {
          错误.push(`${日记.日期}/${日记.群名} 读取失败`)
          continue
        }
        const 忽略人 = new Set()
        const 配置Ai = Array.isArray(配置.AI乒乓账号) ? 配置.AI乒乓账号 : []
        if (配置Ai.length) {
          const 现人物表 = 读人物卡()
          for (const rawAi of 配置Ai) {
            const k = String(rawAi == null ? '' : rawAi).trim()
            if (!k) continue
            忽略人.add(k)
            const card = 现人物表[k]
            if (card && card.name) 忽略人.add(String(card.name).trim())
          }
        }
        const 样本 = sampleDiaryForDigest(原文, 4000, { ignoreSenders: 忽略人 })
        const 样本行数 = 样本 ? 样本.split('\n').filter(Boolean).length : 0
        if (!样本 || 样本行数 < 5 || 样本.length < 70) {
          // 只有图片 / 短水话 / 当天没聊几句（如寡淡日），不改旧精华也不报错，记下 mtime 免得重复耗费。
          状态.diaryMtimeByKey[键] = 日记.mtimeMs
        const 剪截止 = formatLocalDateStr(Date.now() - 45 * 24 * 60 * 60 * 1000)
        for (const mk of Object.keys(状态.diaryMtimeByKey)) {
          const 日期段 = mk.slice(0, 10)
          if (/^\d{4}-\d{2}-\d{2}$/.test(日期段) && 日期段 < 剪截止) delete 状态.diaryMtimeByKey[mk]
        }
          continue
        }
        const { system, user } = buildGroupDigestPrompt(日记.群名, 日记.日期, 样本)
        const 回 = await 调轻量画像模型(system, user, { maxTokens: 800, timeoutMs: 25000 })
        if (!回 || !回.ok) {
          错误.push(`${日记.日期}/${日记.群名} 提炼失败：${(回 && 回.说) || '未知'}`)
          continue
        }
        const 解析 = parseGroupDigestLines(回.文, { minChars: 6, maxItems: 7 })
        if (!解析.ok) {
          if (解析.emptyOk) {
            // 模型按规则确认当日无重要内容，记下 mtime 静默跳过，不再作为报错循环重跑。
            状态.diaryMtimeByKey[键] = 日记.mtimeMs
        const 剪截止 = formatLocalDateStr(Date.now() - 45 * 24 * 60 * 60 * 1000)
        for (const mk of Object.keys(状态.diaryMtimeByKey)) {
          const 日期段 = mk.slice(0, 10)
          if (/^\d{4}-\d{2}-\d{2}$/.test(日期段) && 日期段 < 剪截止) delete 状态.diaryMtimeByKey[mk]
        }
            continue
          }
          错误.push(`${日记.日期}/${日记.群名} ${解析.reason}`)
          continue
        }
        const 新文本 = mergeGroupMemoryMarkdown(记忆.文本, 日记.群名, 日记.日期, 解析.items, 14)
        if (!安全写文本(记忆.文件, 新文本)) {
          错误.push(`${日记.日期}/${日记.群名} 写入失败`)
          continue
        }
        状态.diaryMtimeByKey[键] = 日记.mtimeMs
        const 剪截止 = formatLocalDateStr(Date.now() - 45 * 24 * 60 * 60 * 1000)
        for (const mk of Object.keys(状态.diaryMtimeByKey)) {
          const 日期段 = mk.slice(0, 10)
          if (/^\d{4}-\d{2}-\d{2}$/.test(日期段) && 日期段 < 剪截止) delete 状态.diaryMtimeByKey[mk]
        }
        更新群.add(日记.群名)
        处理数++
        记账(`🧾 大事件总结（${日记.群名} · ${日记.日期}）：${解析.items.length} 条`)
      }

      const 报告日期 = /^\d{4}-\d{2}-\d{2}$/.test(String(onlyDate || '')) ? String(onlyDate) : 今天
      let 简报 = ''
      let 本次已发 = false
      if (sendOwnerReport && 配置.大事件日报私聊主人 === true && 更新群.size > 0) {
        const 群简报 = 列出群大事件()
          .map((g) => ({
            groupName: g.name,
            items: (g.sections.find((s) => s.date === 报告日期) || {}).items || [],
          }))
          .filter((g) => g.items.length)
        简报 = buildOwnerDailyBriefing(报告日期, 群简报, 700)
        if (!简报) {
          日报说明 = '今天没有可发的大事件简报'
        } else if (状态.lastDailyReportDate === 报告日期) {
          日报说明 = `日报 ${报告日期} 已经发过，跳过`
        } else if (!(配置.总开关 && !配置.试运行 && rt.桥进程 && String(配置.主人显示名 || '').trim())) {
          日报说明 = '总开关关 / 试运行 / 桥未运行 / 未设主人显示名，日报只记录不发送'
        } else {
          压队列({
            id: 新id(),
            text: 简报,
            images: [],
            chat: String(配置.主人显示名 || '').trim(),
            isGroup: false,
            at: Date.now(),
          })
          状态.lastDailyReportDate = 报告日期
          本次已发 = true
          日报说明 = `已把 ${报告日期} 群聊大事件简报私聊排队给主人`
          记账(日报说明)
        }
      }

      状态.lastRunAt = Date.now()
      状态.lastSource = String(source || '定时')
      状态.lastUpdatedGroups = [...更新群]
      状态.lastError = 错误.length ? 错误.slice(-5).join('；') : ''
      // 只有定时主跑才推进 lastRunDate；手动 / 补检不能把当天 23:50 的定时任务顶掉。
      if (source === '定时') 状态.lastRunDate = 今天
      if (source === '补检') 状态.lastBackfillDate = 今天
      写大事件状态(状态)
      return {
        ok: 错误.length === 0,
        说: 处理数
          ? `已整理 ${处理数} 个群日期的精华${错误.length ? `，另有 ${错误.length} 个失败` : ''}`
          : (错误.length ? `没有更新，${错误.length} 个失败` : '没有需要整理的群日记'),
        处理数,
        updatedGroups: [...更新群],
        reportDate: 报告日期,
        reportSent: 本次已发,
        reportNote: 日报说明,
        errors: 错误.slice(-5),
      }
    } catch (error) {
      状态.lastError = String((error && error.message) || error).slice(0, 200)
      状态.lastRunAt = Date.now()
      状态.lastSource = String(source || '定时')
      写大事件状态(状态)
      记账(`大事件总结失败：${状态.lastError}`)
      return { ok: false, 说: 状态.lastError }
    } finally {
      正在总结大事件 = false
    }
  }

  const 启动大事件定时 = () => {
    let 补检定时 = null
    let 轮询定时 = null
    const 补检昨日 = async () => {
      try {
        if (有昨日待补()) {
          const 昨日 = formatLocalDateStr(Date.now() - 24 * 60 * 60 * 1000)
          await 执行大事件总结({ days: 2, onlyDate: 昨日, source: '补检', sendOwnerReport: false })
        }
      } catch (error) {
        记账(`大事件昨日补检失败：${String((error && error.message) || error).slice(0, 120)}`)
      }
    }
    const 定时检查 = async () => {
      try {
        const 配置 = 读配置()
        const 状态 = 读大事件状态()
        const 判 = shouldRunDailyDigest({
          now: Date.now(),
          lastRunDate: 状态.lastRunDate,
          lastBackfillDate: 状态.lastBackfillDate,
          targetHHMM: 配置.大事件总结时间,
          enabled: 配置.每日大事件总结 !== false,
          hasPendingYesterday: 有昨日待补(配置),
        })
        if (!判.shouldRun) return
        if (判.reason === 'scheduled') {
          await 执行大事件总结({ days: 2, source: '定时', sendOwnerReport: true })
        } else if (判.reason === 'backfill') {
          await 执行大事件总结({
            days: 2,
            onlyDate: 判.targetDate,
            source: '补检',
            sendOwnerReport: false,
          })
        }
      } catch (error) {
        记账(`大事件定时检查失败：${String((error && error.message) || error).slice(0, 120)}`)
      }
    }
    try {
      补检定时 = setTimeout(() => { void 补检昨日() }, 20_000)
      if (typeof 补检定时.unref === 'function') 补检定时.unref()
      轮询定时 = setInterval(() => { void 定时检查() }, 10 * 60_000)
      if (typeof 轮询定时.unref === 'function') 轮询定时.unref()
    } catch (error) {
      记账(`大事件定时器启动失败：${String((error && error.message) || error)}`)
    }
    ctx.effect(() => () => {
      try { if (补检定时) clearTimeout(补检定时) } catch (error) {}
      try { if (轮询定时) clearInterval(轮询定时) } catch (error) {}
      补检定时 = null
      轮询定时 = null
    }, 'wechat-bridge: 大事件定时器')
  }

  // ---------- HTTP ----------

    rt.规整记忆桶 = 规整记忆桶
    rt.人物卡文件路径 = 人物卡文件路径
    rt.人物样本文件路径 = 人物样本文件路径
    rt.人物卡缓存表 = 人物卡缓存表
    rt.读人物卡 = 读人物卡
    rt.写人物卡 = 写人物卡
    rt.样本池表 = 样本池表
    rt.取样本池 = 取样本池
    rt.读样本文件 = 读样本文件
    rt.写样本文件 = 写样本文件
    rt.确保样本已加载 = 确保样本已加载
    rt.落盘外人样本 = 落盘外人样本
    rt.清掉某人样本 = 清掉某人样本
    rt.清残留样本 = 清残留样本
    rt.列出活跃记忆桶 = 列出活跃记忆桶
    rt.清人物卡 = 清人物卡
    rt.记人物卡 = 记人物卡
    rt.正在总结人物卡 = 正在总结人物卡
    rt.宿主看图可用 = 宿主看图可用
    rt.宿主看图选项 = 宿主看图选项
    rt.调轻量画像模型 = 调轻量画像模型
    rt.异步总结人物卡 = 异步总结人物卡
    rt.记外人样本并按需总结 = 记外人样本并按需总结
    rt.清联系人画像缓存 = 清联系人画像缓存
    rt.应用AI情绪暗记 = 应用AI情绪暗记
    rt.应用AI外号暗记 = 应用AI外号暗记
    rt.格式化外号执行注 = 格式化外号执行注
    rt.剥离并消费出站暗记 = 剥离并消费出站暗记
    rt.大事件状态文件 = 大事件状态文件
    Object.defineProperty(rt, '正在总结大事件', { get: () => 正在总结大事件, set: (v) => { 正在总结大事件 = v }, configurable: true })
    rt.默认大事件状态 = 默认大事件状态
    rt.读大事件状态 = 读大事件状态
    rt.写大事件状态 = 写大事件状态
    rt.大事件记忆根 = 大事件记忆根
    rt.大事件日记根 = 大事件日记根
    rt.安全写文本 = 安全写文本
    rt.读群精华 = 读群精华
    rt.列出群大事件 = 列出群大事件
    rt.扫大事件日记 = 扫大事件日记
    rt.有昨日待补 = 有昨日待补
    rt.执行大事件总结 = 执行大事件总结
    rt.启动大事件定时 = 启动大事件定时
    return rt
}
