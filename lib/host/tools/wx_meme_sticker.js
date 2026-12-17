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

export function registerWxMemeSticker(env) {
    const rt = env.rt
    const ctx = rt.ctx
    const { 参数表, 输出, 注册托管工具, 解析聊天外号 } = env
    let 剥离并消费出站暗记 = (...__a) => rt.剥离并消费出站暗记(...__a)
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 取会话人设信息 = (...__a) => rt.取会话人设信息(...__a)
    let 取会话表情表 = (...__a) => rt.取会话表情表(...__a)
    let 取最近表情避重 = (...__a) => rt.取最近表情避重(...__a)
    let 取贴纸引用 = (...__a) => rt.取贴纸引用(...__a)
    let 回批表 = rt.回批表
    let 回给表 = rt.回给表
    let 外人轮 = rt.外人轮
    let 安全贴纸路径 = (...__a) => rt.安全贴纸路径(...__a)
    let 工具已发 = rt.工具已发
    let 执行偷表情 = (...__a) => rt.执行偷表情(...__a)
    let 摘沉默 = (...__a) => rt.摘沉默(...__a)
    let 摘表情标记 = (...__a) => rt.摘表情标记(...__a)
    let 摘贴纸引用 = (...__a) => rt.摘贴纸引用(...__a)
    let 新id = (...__a) => rt.新id(...__a)
    let 本轮出站组 = rt.本轮出站组
    let 本轮只图 = rt.本轮只图
    let 本轮已发图 = rt.本轮已发图
    let 本轮续聊 = rt.本轮续聊
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 聊天到会话 = (...__a) => rt.聊天到会话(...__a)
    let 聊天码 = rt.聊天码
    let 解析当前或唯一绑定聊 = (...__a) => rt.解析当前或唯一绑定聊(...__a)
    let 记录反杀命中 = (...__a) => rt.记录反杀命中(...__a)
    let 记最近已发表情 = (...__a) => rt.记最近已发表情(...__a)
    let 记表情回复结果 = (...__a) => rt.记表情回复结果(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 轮来源 = rt.轮来源
    // 2026-12-07：纯发表情包 / 斗图轰炸专用工具（物理不设 text 参数，切断发图前硬凑报幕词的惯性）。
    // 2026-12-08：补充 action="search" 搜图/翻图库模式（只返回描述+分类，不泄本地路径，外人轮安全可用）。
    try {
      注册托管工具({
        name: 'wx_meme',
        description:
          '只发表情包或检索图库：默认按 meme 发图（不报幕，可连调）；不确定传 action="search" 看候选；边聊配图用 wx_say。',
        parameters: 参数表({
          action: { type: 'string', enum: ['send', 'search'], description: '默认 send；search 只检索' },
          meme: { type: 'string', description: '表情描述，如“开心”；send 必填' },
          query: { type: 'string', description: 'search 关键词；留空随机' },
          tag: { type: 'string', description: '分类：happy/angry/sad/shy/confused/daily/wechat' },
          limit: { type: 'number', description: 'search 候选 1..16，默认 10' },
          steal: { type: 'string', description: '可选：偷本聊天表情包 8 位短号' },
          stealCaption: { type: 'string', description: '可选：偷图描述' },
          chat: { type: 'string', description: '目标聊天；不填回当前' },
        }),
        output: 输出,
        execute: async (参数, 执行) => {
          let 键 = ''
          try {
            键 = 会话键(执行 && 执行.agent && 执行.agent.session && 执行.agent.session.id)
          } catch (error) {}
          const 这轮是微信的 = Boolean(键 && 轮来源.get(键) === 'wechat')
          const 预聊 = String((参数 && 参数.chat) || '').trim() || (这轮是微信的 ? 回给表.get(键) : '') || ''
          const action = String((参数 && 参数.action) || '').trim().toLowerCase()
          const 原meme = String((参数 && 参数.meme) || '').trim()
          const 原query = String((参数 && 参数.query) || '').trim()
          const 原tag = String((参数 && 参数.tag) || '').trim()

          if (action === 'search' || (!原meme && (原query || 原tag))) {
            const 搜词 = 原query || 原meme
            const 限 = Number.isFinite(Number(参数 && 参数.limit)) ? Math.max(1, Math.min(16, Math.floor(Number(参数.limit)))) : 10
            const 避重 = 取最近表情避重(预聊, 聊天码.get(预聊))
            const 人设表情 = 取会话表情表(键, 读配置())
            const 命中们 = searchMemeCatalog(搜词, 人设表情, { tag: 原tag, limit: 限, avoidKeys: 避重, rng: Math.random })
            if (命中们.length) {
              const 行们 = 命中们.map((x, i) => `${i + 1}. [${x.tag || '表情'}] ${x.caption}${x.cooling ? '（近期发过）' : ''}`)
              return {
                ok: true,
                说: `图库共 ${人设表情.length} 张（已跨包去重），找到 ${命中们.length} 个候选：\n${行们.join('\n')}\n挑中哪条直接调 wx_meme(meme="对应描述") 或 wx_say(text=..., meme="对应描述") 发出。`,
              }
            }
            const 兜 = searchMemeCatalog('', 人设表情, { limit: Math.min(8, 限), avoidKeys: 避重, rng: Math.random })
            const 行们 = 兜.map((x, i) => `${i + 1}. [${x.tag || '表情'}] ${x.caption}`)
            return {
              ok: true,
              说: 搜词
                ? `没搜到直接匹配「${搜词}」的图；随机挑了 ${兜.length} 张近期没发过的新图：\n${行们.join('\n')}`
                : `当前图库为空或暂无匹配，请稍后再试`,
            }
          }

          const 原话 = composeWxSayText('', 原meme)
          if (!原话) {
            return { ok: false, 说: '请传 meme 表情描述（如“开心”或“[表情: 开心]”），或传 action="search" 先搜图' }
          }
          const 配置 = 读配置()
          const 人设表情 = 取会话表情表(键, 配置)
          const 外人 = Boolean((执行 && 执行.forceOutsider) || (键 && 外人轮.has(键)))
          const 指定聊天 = String((参数 && 参数.chat) || '').trim()
          const 当前聊 = 解析当前或唯一绑定聊(配置, 键, 这轮是微信的)
          if (外人 && 指定聊天 && (!当前聊 || 指定聊天 !== 当前聊)) {
            return { ok: false, 说: '这一轮是微信外人发的：只能发回当前聊天，不能指定别的聊天' }
          }
          let 聊天 =
            指定聊天
            || 当前聊
            || ''
          if (!聊天) {
            return {
              ok: false,
              说: 这轮是微信的 ? '不知道发给谁：这一轮没记下是哪个聊天来的' : '这一轮不是微信叫的，不在微信里乱发',
            }
          }
          if (聊天 && (!当前聊 || 聊天 !== 当前聊)) {
            const 聊析 = 解析聊天外号(配置, 聊天, 'wx_meme')
            if (!聊析.ok) return { ok: false, 说: 聊析.reason }
            聊天 = 聊析.chat
          }
          // 若传入的是 [表情包#xxxxxxxx] 短引用，优先直接走贴纸库解析，避免先被表情词库误报丢弃日志
          const 聊贴 = 摘贴纸引用(原meme, 聊天, 聊天码.get(聊天))
          const 表情 = 聊贴.图.length
            ? { 文本: '', 图: [], 命中: [], 命中路径: [], 丢弃: [] }
            : 摘表情标记(原话, { avoidKeys: 取最近表情避重(聊天, 聊天码.get(聊天)), rng: Math.random, sessionKey: 键 })
          const 图们 = 表情.图.concat(聊贴.图).filter((x, i, a) => x && a.indexOf(x) === i)
          if (!图们.length) {
            const 丢 = Array.isArray(表情.丢弃) ? 表情.丢弃 : []
            记账(`wx_meme 没发（未命中图库）：${掐短(原meme, 30)}`)
            const 避重 = 取最近表情避重(聊天, 聊天码.get(聊天))
            const 相近 = searchMemeCatalog(丢[0] || 原meme, 人设表情, { limit: 6, avoidKeys: 避重, rng: Math.random })
            const 兜 = 相近.length ? 相近 : searchMemeCatalog('', 人设表情, { limit: 6, avoidKeys: 避重, rng: Math.random })
            const 建议 = 兜.length ? `；可改用其中之一：${兜.map((x) => `「${x.caption}」`).join(' / ')}` : ''
            return { ok: false, 说: `没找到匹配的表情包（${丢.length ? 丢.join('、') : 原meme}）${建议}` }
          }
          const 是群聊 = 猜群聊(聊天)
          if (isChatOutboundBlocked(配置, 聊天, { chatId: 聊天码.get(聊天), isGroup: 是群聊 })) {
            记账(`wx_meme 没发（「${聊天}」在屏蔽规则里）`)
            return { ok: false, 说: `「${聊天}」在屏蔽规则里，这里不发` }
          }
          const 命中名们 = Array.isArray(表情.命中) ? 表情.命中.filter(Boolean) : []
          const 命中注 = 命中名们.length ? `「${命中名们.map((x) => 掐短(x, 30)).join('、')}」` : ''
          const 出站计划 = resolveTurnOutboxPlan(
            键 ? 本轮出站组.get(键) : null,
            1,
            配置.单轮最多发条数,
            聊天,
            () => `og-${新id()}`,
          )
          if (!出站计划.allowed) {
            记账(`wx_meme 没发（${出站计划.reason}）`)
            return { ok: false, 说: 出站计划.reason }
          }
          if (配置.试运行) {
            记账(`（试运行）wx_meme 该发：只发表情包（${图们.length} 张${命中注}）`)
            if (键) 本轮出站组.set(键, 出站计划.nextState)
            if (键) 工具已发.add(键)
            if (键 && 图们.length) 本轮已发图.add(键)
            if (键 && 这轮是微信的) 本轮只图.add(键)
            return { ok: true, 说: `（试运行）只记不发：已发表情包（${图们.length} 张${命中注}）` }
          }
          let 顺手偷注 = ''
          const 原始偷 = String((参数 && 参数.steal) || '').trim()
          if (原始偷) {
            const 偷号 = normalizeStickerHandle(原始偷)
            const 偷条 = 偷号 ? 取贴纸引用(聊天, 聊天码.get(聊天), 偷号) : null
            if (!偷号 || !偷条) {
              顺手偷注 = `；顺手偷图未找到短引用 #${偷号 || 原始偷}`
            } else {
              const 偷人设sid = 键 || 聊天到会话(聊天, 聊天码.get(聊天) || '')
              const 偷人设 = 偷人设sid ? (取会话人设信息(偷人设sid, 配置).persona || null) : null
              const 偷果 = await 执行偷表情({
                聊天,
                聊天id: 聊天码.get(聊天) || '',
                handle: 偷号,
                path: 偷条.path,
                md5: 偷条.md5,
                caption: String((参数 && 参数.stealCaption) || '').trim(),
                description: 偷条.caption,
                sender: 偷条.sender || '',
                source: 'say',
                personaId: (偷人设 && 偷人设.id) || '',
                personaName: (偷人设 && 偷人设.name) || '',
                isOwnerSender: 键 ? !外人轮.has(键) : false,
              })
              顺手偷注 = `；${偷果.说}`
            }
          }
          const 回批 = 回批表.get(键) || {}
          const 批号 = 这轮是微信的 && 回批.chat === 聊天 ? (回批.batchId || '') : ''
          const 活跃Trace = 键 ? rt.活跃Trace表?.get?.(键) : null
          压队列({
            id: 新id(),
            text: '',
            images: 图们,
            asSticker: true,
            mentions: [],
            chat: 聊天,
            batchId: 批号,
            continueChat: Boolean(键 && 本轮续聊.has(键)),
            isGroup: 是群聊,
            at: Date.now(),
            groupId: 出站计划.groupId,
            groupIndexBase: 出站计划.groupIndexBase,
            ...(活跃Trace && 活跃Trace.traceId ? { traceId: String(活跃Trace.traceId) } : {}),
            ...(活跃Trace && 活跃Trace.msgId ? { msgId: String(活跃Trace.msgId) } : {}),
            ...(活跃Trace && Number(活跃Trace.receivedAtMs) > 0 ? { receivedAtMs: Math.floor(Number(活跃Trace.receivedAtMs)) } : {}),
          })
          if (表情.命中.length) 记录反杀命中(聊天, 表情.命中, 表情.命中路径)
          if (图们.length) 记最近已发表情(聊天, 图们, 聊天码.get(聊天))
          if (键) 本轮出站组.set(键, 出站计划.nextState)
          记表情回复结果(聊天, 聊天码.get(聊天), { hasImage: true })
          if (键) 工具已发.add(键)
          if (键) 本轮已发图.add(键)
          if (键 && 这轮是微信的) 本轮只图.add(键)
          记账(`wx_meme 只发表情包 → ${聊天}：${图们.length} 张${命中注}${顺手偷注}`)
          return { ok: true, 说: `已只发表情包（${图们.length} 张${命中注}）${顺手偷注}` }
        },
      })
      记账('工具 wx_meme 挂上了')
    } catch (error) {
      记账('工具 wx_meme 挂不上：' + String((error && error.message) || error))
    }

    // 2026-12-01：收到别人发的表情包后，按上下文里的短引用当场发回，或偷进 dsh-meme 图库。
    // 继德确认按方案 1：外人轮也允许 send / learn / both；但仍只认本聊天登记过的
    // [表情包#xxxxxxxx]，不接受文件路径、不接受 chat 覆盖，入库另有 60 秒/聊天防刷屏。
    try {
      注册托管工具({
        name: 'wx_sticker',
        description:
          '处理刚收到的表情包（[表情包#xxxxxxxx]）：send 发回（可带 text）；learn 收藏；both 收藏并发回。只认本聊天短引用，禁文件路径；同聊天 60 秒最多入库 1 张。',
        parameters: 参数表({
          action: { type: 'string', enum: ['send', 'learn', 'both'], description: '默认 send' },
          handle: { type: 'string', description: '[表情包#xxxxxxxx] 短引用（必填）' },
          text: { type: 'string', description: 'send/both 配一句话（可选）' },
          caption: { type: 'string', description: 'learn/both 描述' },
          tag: { type: 'string', description: 'learn/both 分类' },
          keywords: { type: 'string', description: 'learn/both 关键词' },
          chat: { type: 'string', description: '目标聊天；不填回当前（外人轮禁指定）' },
        }),
        output: 输出,
        execute: async (参数, 执行) => {
          const action = String((参数 && 参数.action) || 'send').trim().toLowerCase()
          if (!['send', 'learn', 'both'].includes(action)) {
            return { ok: false, 说: 'action 只能是 send / learn / both' }
          }
          const 路径字段 = ['path', 'filePath', 'file', 'image', 'imagePath', 'localPath']
          if (路径字段.some((k) => String((参数 && 参数[k]) || '').trim())) {
            return { ok: false, 说: 'wx_sticker 只认 [表情包#xxxxxxxx] 短引用，不接受本地文件路径' }
          }
          const handle = normalizeStickerHandle(参数 && 参数.handle)
          if (!handle) {
            return { ok: false, 说: 'handle 必须是上下文里的 [表情包#xxxxxxxx] 8 位短引用，不能传文件路径' }
          }
          let 键 = ''
          try {
            键 = 会话键(执行 && 执行.agent && 执行.agent.session && 执行.agent.session.id)
          } catch (error) {}
          const 这轮是微信的 = Boolean(键 && 轮来源.get(键) === 'wechat')
          const 配置 = 读配置()
          const 外人 = Boolean((执行 && 执行.forceOutsider) || (键 && 外人轮.has(键)))
          const 指定聊天 = String((参数 && 参数.chat) || '').trim()
          const 当前聊 = 解析当前或唯一绑定聊(配置, 键, 这轮是微信的)
          if (外人 && 指定聊天 && (!当前聊 || 指定聊天 !== 当前聊)) {
            return { ok: false, 说: '这一轮是微信外人发的：只能操作当前聊天，不能指定别的聊天' }
          }
          let 聊天 = 指定聊天 || 当前聊 || ''
          if (!聊天) {
            return { ok: false, 说: 这轮是微信的 ? '不知道发给谁：这一轮没记下是哪个聊天来的' : '这一轮不是微信叫的，不在微信里乱发' }
          }
          if (聊天 && (!当前聊 || 聊天 !== 当前聊)) {
            const 聊析 = 解析聊天外号(配置, 聊天, 'wx_sticker')
            if (!聊析.ok) return { ok: false, 说: 聊析.reason }
            聊天 = 聊析.chat
          }
          if (isChatOutboundBlocked(配置, 聊天, { chatId: 聊天码.get(聊天), isGroup: 猜群聊(聊天) })) {
            return { ok: false, 说: `「${聊天}」在屏蔽规则里，这里不发` }
          }
          const 条 = 取贴纸引用(聊天, 聊天码.get(聊天), handle)
          if (!条) {
            return { ok: false, 说: `这个聊天里没有 #${handle} 这条表情包引用（可能已过期，或不是发给这个聊天的）` }
          }
          const 允许静态 = 配置.静态梗图可偷 !== false
          const 路径 = 安全贴纸路径(条.path, { allowImages: 允许静态 })
          if (!路径) {
            return { ok: false, 说: '这条表情包的本地文件已不在允许目录里，不能复发 / 收藏' }
          }

          let 收藏 = ''
          if (action === 'learn' || action === 'both') {
            const 贴人设态 = 键 ? 取会话人设信息(键, 配置) : { persona: null }
            const 偷果 = await 执行偷表情({
              聊天,
              聊天id: 聊天码.get(聊天) || '',
              handle,
              path: 路径,
              md5: 条.md5,
              caption: 参数 && 参数.caption,
              tag: 参数 && 参数.tag,
              keywords: 参数 && 参数.keywords,
              description: 条.caption,
              sender: 条.sender || '',
              source: 'manual',
              personaId: (贴人设态.persona && 贴人设态.persona.id) || '',
              personaName: (贴人设态.persona && 贴人设态.persona.name) || '',
              isOwnerSender: 键 ? !外人轮.has(键) : false,
            })
            if (!偷果.ok) {
              if (action === 'learn') return { ok: false, 说: 偷果.说 }
              收藏 = `${偷果.说}；本次只发不偷`
              记账(`wx_sticker 入库跳过（${聊天}）：${偷果.说}`)
            } else {
              收藏 = 偷果.说
            }
          }

          if (action === 'send' || action === 'both') {
            // 配文里如果还写了暗记 / [不回] / [表情: 描述] / [表情包#...]，照样剥干净并按需换成真图。
            const 贴暗 = 剥离并消费出站暗记(String((参数 && 参数.text) || ''), 键)
            const 贴沉 = 摘沉默(贴暗.text)
            const 待配文 = 贴沉.silent ? '' : 贴沉.text
            const 文摘 = 摘表情标记(待配文, {
              avoidKeys: 取最近表情避重(聊天, 聊天码.get(聊天)),
              rng: Math.random,
              sessionKey: 键,
            })
            const 文贴 = 摘贴纸引用(文摘.文本, 聊天, 聊天码.get(聊天))
            const 图们 = [路径, ...文摘.图, ...文贴.图].filter((x, i, a) => x && a.indexOf(x) === i)
            const 只图 = Boolean(图们.length) && !String(文贴.文本 || '').trim()
            const 回批 = 回批表.get(键) || {}
            const 批号 = 这轮是微信的 && 回批.chat === 聊天 ? (回批.batchId || '') : ''
            const 出站计划 = resolveTurnOutboxPlan(
              键 ? 本轮出站组.get(键) : null,
              1,
              配置.单轮最多发条数,
              聊天,
              () => `og-${新id()}`,
            )
            if (!出站计划.allowed) {
              记账(`wx_sticker 没发（${出站计划.reason}）：#${handle}`)
              return { ok: false, 说: 出站计划.reason }
            }
            if (配置.试运行) {
              记账(`（试运行）wx_sticker 该发：${聊天} #${handle}${收藏 ? `（${收藏}）` : ''}`)
              if (键) 本轮出站组.set(键, 出站计划.nextState)
              if (键) 工具已发.add(键)
              if (键 && 图们.length) 本轮已发图.add(键)
              if (只图 && 键 && 这轮是微信的) 本轮只图.add(键)
              return {
                ok: true,
                说: 只图
                  ? `（试运行）只记不发：只发表情包 #${handle}${收藏 ? `；${收藏}` : ''}`
                  : `（试运行）只记不发：表情包 #${handle}${收藏 ? `；${收藏}` : ''}`,
              }
            }
            const 活跃Trace = 键 ? rt.活跃Trace表?.get?.(键) : null
            压队列({
              id: 新id(),
              text: 文贴.文本,
              images: 图们,
              asSticker: true,
              chat: 聊天,
              groupId: 出站计划.groupId,
              groupIndexBase: 出站计划.groupIndexBase,
              batchId: 批号,
              continueChat: Boolean(键 && 本轮续聊.has(键)),
              isGroup: 猜群聊(聊天),
              at: Date.now(),
              ...(活跃Trace && 活跃Trace.traceId ? { traceId: String(活跃Trace.traceId) } : {}),
              ...(活跃Trace && 活跃Trace.msgId ? { msgId: String(活跃Trace.msgId) } : {}),
              ...(活跃Trace && Number(活跃Trace.receivedAtMs) > 0 ? { receivedAtMs: Math.floor(Number(活跃Trace.receivedAtMs)) } : {}),
            })
            if (键) 本轮出站组.set(键, 出站计划.nextState)
            if (图们.length) 记最近已发表情(聊天, 图们, 聊天码.get(聊天))
            记表情回复结果(聊天, 聊天码.get(聊天), { hasImage: true })
            if (键) 工具已发.add(键)
            if (键) 本轮已发图.add(键)
            if (只图 && 键 && 这轮是微信的) 本轮只图.add(键)
            记账(`wx_sticker ${只图 ? '只发表情包' : '发'} → ${聊天}：#${handle}${收藏 ? `（${收藏}）` : ''}`)
            return {
              ok: true,
              说: 只图
                ? `已只发表情包 #${handle} → ${聊天}${收藏 ? `；${收藏}` : ''}`
                : `发了表情包 #${handle} → ${聊天}${收藏 ? `；${收藏}` : ''}`,
            }
          }
          return { ok: true, 说: 收藏 || `已处理 #${handle}` }
        },
      })
      记账('工具 wx_sticker 挂上了')
    } catch (error) {
      记账('工具 wx_sticker 挂不上：' + String((error && error.message) || error))
    }
}
