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

export function registerWxAdmin(env) {
    const rt = env.rt
    const ctx = rt.ctx
    const { 参数表, 输出, 注册托管工具, 解析聊天外号 } = env
    let 会话清单 = (...__a) => rt.会话清单(...__a)
    let 写配置 = (...__a) => rt.写配置(...__a)
    let 归一化 = (...__a) => rt.归一化(...__a)
    let 最近聊天列 = (...__a) => rt.最近聊天列(...__a)
    let 清能力体检B站缓存 = (...__a) => rt.清能力体检B站缓存(...__a)
    let 群聊精简名单 = rt.群聊精简名单
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
  const 存一版 = (补) => {
    const 旧 = 读配置()
    const 新 = 归一化({ ...旧, ...补 })
    if (!写配置(新)) return null
    清能力体检B站缓存()
    群聊精简名单.clear()
    return 新
  }

  const 猜会话 = (给) => {
    const 想 = String(给 == null ? '' : 给).trim()
    if (!想) return ''
    const 清单 = 会话清单()
    const 键 = 会话键(想)
    const 正 = 清单.find((x) => String(x.id) === 想 || 会话键(x.id) === 键)
    if (正) return String(正.id)
    const 像 = 清单.filter((x) => x.标题 && String(x.标题).includes(想))
    return 像.length === 1 ? String(像[0].id) : ''
  }

  const 会话标题Of = (id) => {
    const 键 = 会话键(id)
    const 中 = 会话清单().find((x) => 会话键(x.id) === 键)
    return (中 && 中.标题) || '…' + 键.slice(-8)
  }


    try {
      const 格式化屏蔽规则 = (r) => {
        const 模 = r.mode === 'diary_only' ? '只记不接' : '彻底屏蔽'
        const 显 = r.label ? `${r.label}(${r.target})` : r.target
        if (r.type === 'user') {
          const 域 = !r.chat || r.chat === '*' ? '全群/私聊' : `群「${r.chat}」`
          return `[${模}] ${域} · ${显}`
        }
        return `[${模}] 会话 · ${显}`
      }
      注册托管工具({
        name: 'wechat_block',
        description:
          '管理微信统一屏蔽规则（替代旧屏蔽与黑名单）：支持按整个会话（scope=chat）或按发送者（scope=user，可限定 chat 群名或 * 全局），'
          + '支持两种动作：block（彻底屏蔽，不读不记不回）与 diary_only（只记日记不进上下文不叫醒）。'
          + '改完桥接最多 30 秒认；action 默认 add，想查看用 list。',
        parameters: 参数表({
          who: { type: 'string', description: '目标：会话名/群名/chatId（scope=chat），或群友昵称/wxid（scope=user）' },
          action: { type: 'string', enum: ['add', 'remove', 'list'], description: '默认 add' },
          scope: { type: 'string', enum: ['chat', 'user'], description: 'chat=整个会话（默认），user=按发送者' },
          chat: { type: 'string', description: '仅 scope=user 有效：指定群名；留空或 * 表示全群与私聊' },
          mode: { type: 'string', enum: ['block', 'diary_only'], description: 'block=彻底屏蔽（默认），diary_only=只记不接' },
        }),
        output: 输出,
        execute: async (参数) => {
          const 动 = String((参数 && 参数.action) || 'add').trim().toLowerCase()
          const 谁 = String((参数 && 参数.who) || '').trim()
          const 配置 = 读配置()
          const 规则们 = normalizeBlockRules(配置.屏蔽规则 || [])
          if (动 === 'list' || !谁) {
            const 头 = `系统号自动屏蔽：${配置.屏蔽系统号 === false ? '关' : `开（${SYSTEM_BLOCK_CHATS.join('、')}）`}`
            return {
              ok: true,
              说: 规则们.length
                ? `${头}\n当前屏蔽规则（${规则们.length} 条）：\n${规则们.map(格式化屏蔽规则).join('\n')}`
                : `${头}\n自定义屏蔽规则为空。`,
            }
          }
          const 显式scope = 参数 && 参数.scope ? String(参数.scope).trim().toLowerCase() : ''
          const 指定群 = 参数 && 参数.chat != null ? String(参数.chat).trim() : ''
          if (动 === 'remove' || 动 === 'del' || 动 === 'delete') {
            const 剩 = removeBlockRule(规则们, {
              target: 谁,
              ...(显式scope ? { type: 显式scope } : {}),
              ...(指定群 ? { chat: 指定群 } : {}),
            })
            if (剩.length === 规则们.length) return { ok: false, 说: `屏蔽规则里没有匹配「${谁}」的条目` }
            const 新 = 存一版({ 屏蔽规则: 剩 })
            if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
            const 删数 = 规则们.length - 剩.length
            记账(`屏蔽规则 -${删数}：「${谁}」（剩 ${新.屏蔽规则.length} 条）`)
            return { ok: true, 说: `已移出「${谁}」相关规则 ${删数} 条，现在剩 ${新.屏蔽规则.length} 条。` }
          }
          const type = 显式scope === 'user' || (指定群 && 显式scope !== 'chat') ? 'user' : 'chat'
          const mode = String((参数 && 参数.mode) || 'block').trim().toLowerCase() === 'diary_only' ? 'diary_only' : 'block'
          const 新条目 = type === 'user'
            ? { type: 'user', target: 谁, chat: 指定群 || '*', mode }
            : { type: 'chat', target: 谁, mode }
          const 合并 = upsertBlockRule(规则们, 新条目)
          const 新 = 存一版({ 屏蔽规则: 合并 })
          if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
          const 描 = 格式化屏蔽规则(新条目)
          记账(`屏蔽规则更新：${描}（共 ${新.屏蔽规则.length} 条）`)
          return {
            ok: true,
            说: `已写入屏蔽规则：${描}（共 ${新.屏蔽规则.length} 条，桥接 30 秒内生效）。`,
          }
        },
      })
      记账('工具 wechat_block 挂上了')
    } catch (error) {
      记账('工具 wechat_block 挂不上：' + String((error && error.message) || error))
    }

    try {
      注册托管工具({
        name: 'wechat_bind',
        description:
          '微信「单独绑定」：把某个微信聊天（好友 / 群）绑到某间 DSH 会话，它来的话就进那间；没绑的走「默认会话」。'
          + 'action=list 看现在绑了哪些、最近谁来找过；session 可以填会话 id 或标题里的几个字，不填 = 默认会话。',
        parameters: 参数表({
          chat: { type: 'string', description: '微信里显示的名字（好友昵称 / 群名），也认 wxid' },
          session: { type: 'string', description: '会话 id 或标题片段；不填 = 默认会话' },
          action: { type: 'string', enum: ['add', 'remove', 'list'], description: '默认 add' },
        }),
        output: 输出,
        execute: async (参数) => {
          const 动 = String((参数 && 参数.action) || 'add').trim().toLowerCase()
          const 聊天 = String((参数 && 参数.chat) || '').trim()
          const 配置 = 读配置()
          if (动 === 'list' || (!聊天 && 动 !== 'remove')) {
            const 绑定表 = 配置.绑定 || []
            const 绑 = 绑定表.length
              ? 绑定表.map((b) => `「${b.聊天}」→ ${会话标题Of(b.会话)}`).join('\n')
              : '（还没单独绑定，全走默认会话）'
            const 最近 = 最近聊天列()
              .slice(0, 12)
              .map((x) => x.名)
              .join('、')
            return {
              ok: true,
              说:
                `${绑}\n默认会话：${配置.默认会话 ? 会话标题Of(配置.默认会话) : '（没设）'}`
                + `${最近 ? `\n最近来找过的：${最近}` : ''}`,
            }
          }
          if (动 === 'remove' || 动 === 'del' || 动 === 'delete') {
            const 旧表 = 配置.绑定 || []
            const 剩 = 旧表.filter((b) => b.聊天 !== 聊天)
            if (剩.length === 旧表.length) return { ok: false, 说: `没绑过「${聊天}」` }
            const 新 = 存一版({ 绑定: 剩 })
            if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
            记账(`解绑：「${聊天}」（剩 ${新.绑定.length} 条）`)
            return { ok: true, 说: `「${聊天}」解绑了，以后走默认会话。还剩 ${新.绑定.length} 条绑定。` }
          }
          const 想 = String((参数 && 参数.session) || '').trim()
          const 会话 = 想 ? 猜会话(想) : 配置.默认会话
          if (想 && !会话) {
            const 有名 = 会话清单().map((x) => x.标题 || x.id).join('、')
            return { ok: false, 说: `找不到「${想}」这间会话。现在有的是：${有名 || '（一间都没有）'}` }
          }
          if (!会话) return { ok: false, 说: '还没有会话能绑：先在 DSH 里开一间，或者去设置里选「默认会话」' }
          const 新表 = (配置.绑定 || []).filter((b) => b.聊天 !== 聊天).concat([{ 聊天, 会话 }])
          const 新 = 存一版({ 绑定: 新表 })
          if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
          记账(`绑定：「${聊天}」→ ${会话标题Of(会话)}（共 ${新.绑定.length} 条）`)
          return {
            ok: true,
            说: `绑好了：「${聊天}」以后进「${会话标题Of(会话)}」。现在一共 ${新.绑定.length} 条绑定。`,
          }
        },
      })
      记账('工具 wechat_bind 挂上了')
    } catch (error) {
      记账('工具 wechat_bind 挂不上：' + String((error && error.message) || error))
    }
}
