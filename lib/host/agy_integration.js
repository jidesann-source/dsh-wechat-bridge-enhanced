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

export function createAgyIntegration(rt) {
    const ctx = rt.ctx
    let venvPython = rt.venvPython
    let 上次轮换时间 = rt.上次轮换时间
    let 会话最近对话 = rt.会话最近对话
    let 判外人工具拦截 = (...__a) => rt.判外人工具拦截(...__a)
    let 剥离并消费出站暗记 = (...__a) => rt.剥离并消费出站暗记(...__a)
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 兜底补发工具无图表情 = (...__a) => rt.兜底补发工具无图表情(...__a)
    let 取最近表情避重 = (...__a) => rt.取最近表情避重(...__a)
    let 回批表 = rt.回批表
    let 回给表 = rt.回给表
    let 外人轮 = rt.外人轮
    let 安全群名文件 = (...__a) => rt.安全群名文件(...__a)
    let 工具已发 = rt.工具已发
    let 当前原话 = rt.当前原话
    let 当前说话人 = rt.当前说话人
    let 待交接前言 = rt.待交接前言
    let 找agent = (...__a) => rt.找agent(...__a)
    let 找表情 = (...__a) => rt.找表情(...__a)
    let 推反馈 = (...__a) => rt.推反馈(...__a)
    let 摘沉默 = (...__a) => rt.摘沉默(...__a)
    let 摘表情标记 = (...__a) => rt.摘表情标记(...__a)
    let 摘贴纸引用 = (...__a) => rt.摘贴纸引用(...__a)
    let 新id = (...__a) => rt.新id(...__a)
    let 本轮出站组 = rt.本轮出站组
    let 本轮只图 = rt.本轮只图
    let 本轮已发图 = rt.本轮已发图
    let 本轮续聊 = rt.本轮续聊
    let 本进程已首轮会话 = rt.本进程已首轮会话
    let 清理轮态 = (...__a) => rt.清理轮态(...__a)
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 聊天码 = rt.聊天码
    let 自带python = (...__a) => rt.自带python(...__a)
    let 表情开关 = (...__a) => rt.表情开关(...__a)
    let 记上下文用量 = (...__a) => rt.记上下文用量(...__a)
    let 记会话轮次 = (...__a) => rt.记会话轮次(...__a)
    let 记录反杀命中 = (...__a) => rt.记录反杀命中(...__a)
    let 记最近入站 = (...__a) => rt.记最近入站(...__a)
    let 记最近回复 = (...__a) => rt.记最近回复(...__a)
    let 记最近已发表情 = (...__a) => rt.记最近已发表情(...__a)
    let 记表情回复结果 = (...__a) => rt.记表情回复结果(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 轮来源 = rt.轮来源
  const 反重力运行器 = createAgyRunner({ logger: 记账 })

  // ---------- 方案 B：反重力 ACP 常驻 Worker + 本地 HTTP MCP 桥 ----------
  //
  // 安全边界：
  //   - token 只存在于本进程内存与 ACP 子进程的 MCP 配置里，绝不写盘 / 进日志 / 进 /state；
  //   - HTTP 路由自身做 loopback + Bearer 恒定时间鉴权，不经过管理路由鉴权；
  //   - 群聊 Worker 只允许 5 个微信工具 + 3 个 B 站工具，cwd 锁死在 ~/.dsh/agy-wechat-sandbox。
  const agyMcpToken = randomBytes(24).toString('hex')
  const 托管微信工具表 = new Map()
  /** 按全局功能开关动态隐藏工具，避免把关闭能力的 schema / 提示暴露给模型。 */
  const 工具按开关隐藏 = (名, 配置当前 = 读配置(), 是主人轮 = false) => {
    if (名 === 'wx_draw' && 配置当前.允许画图 !== true) return true
    if (名 === 'wx_meme' && !表情开关()) return true
    if (名 === 'wx_remind' && !是主人轮 && 配置当前.外人可用提醒 === false) return true
    return false
  }
  const agyAcpContextBySid = new Map()
  const agyPersonaByVKey = new Map()
  const agyChatKeysByChat = new Map()
  const agyHostTurnLocks = new Map()

  const 枚举工具注册项 = (reg) => {
    const 出 = []
    if (!reg) return 出
    const 收 = (value, fallbackName = '') => {
      if (!value) return
      if (typeof value === 'string') return
      if (typeof value === 'object') {
        if (!value.name && fallbackName) 出.push({ ...value, name: fallbackName })
        else 出.push(value)
      }
    }
    try {
      if (typeof reg.entries === 'function') {
        for (const [k, v] of reg.entries()) 收(v, String(k || ''))
        return 出
      }
      if (Array.isArray(reg)) {
        for (const item of reg) 收(item)
        return 出
      }
      if (typeof reg.values === 'function') {
        for (const item of reg.values()) 收(item)
        return 出
      }
      if (typeof reg[Symbol.iterator] === 'function') {
        for (const item of reg) 收(item)
        return 出
      }
      if (是对象(reg)) {
        for (const [k, v] of Object.entries(reg)) 收(v, k)
      }
    } catch (error) {}
    return 出
  }

  /** 在宿主工具注册表里找真实工具对象；优先本会话，其次全局视图 / 列表。 */
  const 查找宿主B站工具 = (toolName, fallbackAgent) => {
    const 名 = String(toolName || '').trim()
    if (!名) return null
    const 源们 = []
    try {
      if (fallbackAgent && ctx.tools && typeof ctx.tools.view === 'function') {
        源们.push(ctx.tools.view(fallbackAgent))
      }
    } catch (error) {}
    try {
      if (ctx.tools && typeof ctx.tools.view === 'function') 源们.push(ctx.tools.view())
    } catch (error) {}
    try {
      if (ctx.tools && typeof ctx.tools.list === 'function') 源们.push(ctx.tools.list())
    } catch (error) {}
    for (const 源 of 源们) {
      const 命中 = 枚举工具注册项(源).find((t) => t && t.name === 名 && typeof t.execute === 'function')
      if (命中) return 命中
    }
    return null
  }

  /** 当前实际可暴露给反重力 MCP 的工具（微信 5 个 + 宿主已装的 B 站 3 个）。 */
  const 收集AgyMcp工具列表 = () => {
    const 出 = []
    const 配置当前 = 读配置()
    for (const 名 of AGY_WECHAT_TOOL_NAMES) {
      if (工具按开关隐藏(名, 配置当前, true)) continue
      const spec = 托管微信工具表.get(名)
      if (!spec) continue
      出.push({
        name: 名,
        description: String(spec.description || ''),
        inputSchema: normalizeToolParametersToJsonSchema(spec.parameters),
      })
    }
    for (const 名 of AGY_BILI_TOOL_NAMES) {
      const tool = 查找宿主B站工具(名)
      if (!tool) continue
      const rawSchema = (是对象(tool.inputSchema) && tool.inputSchema.type)
        ? tool.inputSchema
        : tool.parameters
      出.push({
        name: 名,
        description: String(tool.description || ''),
        inputSchema: normalizeToolParametersToJsonSchema(rawSchema),
      })
    }
    return 出
  }

  const 渲染工具结果文本 = (spec, args, res) => {
    let text = ''
    try {
      const rendered = spec && spec.output && typeof spec.output.render === 'function'
        ? spec.output.render(args || {}, res)
        : null
      if (typeof rendered === 'string') text = rendered
      else if (Array.isArray(rendered)) {
        text = rendered
          .map((item) => (item && typeof item.text === 'string' ? item.text : (item == null ? '' : String(item))))
          .filter(Boolean)
          .join('\n')
      } else if (rendered && Array.isArray(rendered.content)) {
        text = rendered.content
          .map((item) => (item && typeof item.text === 'string' ? item.text : ''))
          .filter(Boolean)
          .join('\n')
      }
    } catch (error) {}
    if (!text) {
      if (typeof res === 'string') text = res
      else if (res && typeof res === 'object') {
        if (typeof res.说 === 'string') text = res.说
        else if (typeof res.text === 'string') text = res.text
      }
    }
    if (!text) {
      try { text = JSON.stringify(res == null ? '' : res) } catch (error) { text = String(res == null ? '' : res) }
    }
    return String(text == null ? '' : text)
  }

  const agyMcpBridge = createAgyMcpBridge({
    authToken: agyMcpToken,
    logger: 记账,
    getTools: async () => 收集AgyMcp工具列表(),
    callTool: async ({ name, args, acpSessionId, workerKind, signal }) => {
      const 工具名 = String(name || '').trim()
      if (!AGY_ALLOWED_TOOL_NAMES.has(工具名)) {
        return { content: [{ type: 'text', text: '未授权的工具' }], isError: true }
      }

      let rt = agyAcpContextBySid.get(String(acpSessionId || '')) || null
      if (!rt) {
        try {
          const meta = agyAcpPool.resolveSessionMeta(acpSessionId)
          if (meta) {
            rt = {
              vKey: '',
              chatKey: meta.chatKey,
              chat: '',
              chatId: '',
              isGroup: meta.workerKind === 'group',
              isMaster: false,
              targetDshSessionId: '',
              persona: null,
              agent: null,
            }
            for (const 记 of agyAcpContextBySid.values()) {
              if (记 && 记.chatKey === meta.chatKey) { rt = 记; break }
            }
          }
        } catch (error) {}
      }

      // Fail-Closed：任何调用若拿不到有效会话上下文（rt / vKey 为空），绝不放行。
      if (!rt || !rt.vKey) {
        return { content: [{ type: 'text', text: '当前会话上下文未就绪，拒绝工具调用' }], isError: true }
      }

      // 二次安全锁：MCP 是模型可直接触达的边界，必须按 ACP 会话的真实身份重新落外人闸。
      // 物理终端/文件隔离已由 group Worker 沙箱 + 权限白名单硬锁死；
      // MCP 工具层按真实发送者身份判定外人轮，避免主人在群里设提醒/发消息被误当成外人。
      if (rt && rt.vKey) {
        if (rt.isMaster === true) {
          外人轮.delete(rt.vKey)
        } else {
          外人轮.set(rt.vKey, {
            who: (当前说话人.get(rt.vKey) || {}).name || rt.chat || '群友',
            chat: rt.chat || '',
            at: Date.now(),
          })
        }
      }

      const 配置 = 读配置()
      const 需外人工具闸 = !(rt && rt.isMaster === true) && 配置.外人只能聊天 !== false
      if (需外人工具闸) {
        const 现说话人 = rt && rt.vKey ? (当前说话人.get(rt.vKey) || null) : null
        const 当前聊 = String((rt && rt.vKey ? 回给表.get(rt.vKey) : '') || (rt && rt.chat) || '').trim()
        const 拦截原因 = 判外人工具拦截(工具名, args || {}, {
          键: rt && rt.vKey ? rt.vKey : '',
          当前聊,
          现: 现说话人,
        })
        if (拦截原因) {
          return { content: [{ type: 'text', text: 拦截原因 }], isError: true }
        }
      }

      const forceOutsider = !(rt && rt.isMaster === true)

      if (AGY_WECHAT_TOOL_NAMES.includes(工具名)) {
        const spec = 托管微信工具表.get(工具名)
        if (!spec || typeof spec.execute !== 'function') {
          return { content: [{ type: 'text', text: `工具 ${工具名} 当前不可用` }], isError: true }
        }
        const execCtx = {
          agent: { session: { id: rt && rt.vKey ? rt.vKey : '' } },
          signal,
          forceOutsider,
        }
        // 工具自身返回 ok:false 是业务提示（例如不知道发给谁），用普通文本回给模型，
        // 绝不让 MCP 协议报错中断模型自我修正。
        const res = await spec.execute(args || {}, execCtx)
        return {
          content: [{ type: 'text', text: 渲染工具结果文本(spec, args, res) }],
        }
      }

      const fallbackAgent = (rt && rt.agent) || 找agent(rt && rt.targetDshSessionId)
      const tool = 查找宿主B站工具(工具名, fallbackAgent)
      if (!tool) {
        return { content: [{ type: 'text', text: `宿主未安装工具 ${工具名}` }], isError: true }
      }
      const res = await tool.execute(args || {}, { agent: fallbackAgent, signal })
      return {
        content: [{ type: 'text', text: 渲染工具结果文本(tool, args, res) }],
      }
    },
  })

  const agyAcpPool = createAgyAcpPool({
    resolveBin: () => resolveAgyBinary(读配置().反重力路径),
    getMcpUrl: () => {
      let origin = ''
      try {
        origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '').replace(/\/$/, '')
      } catch (error) {}
      return origin ? `${origin}${路由前缀}/agy/mcp` : ''
    },
    mcpAuthToken: agyMcpToken,
    // 群聊沙箱 / 隔离 gemini 配置都自动落在 ~/.dsh 下。
    dataDir: 目录,
    logger: 记账,
    resolvePython: () => {
      try {
        if (existsSync(venvPython)) return venvPython
        const 环境解释器 = String(process.env.DSH_WECHAT_PYTHON || '').trim()
        if (环境解释器 && existsSync(环境解释器)) return 环境解释器
        const 配置解释器 = String(读配置().解释器 || '').trim()
        if (配置解释器 && existsSync(配置解释器)) return 配置解释器
        const 自带 = 自带python()
        if (自带) return 自带
      } catch (error) {}
      return ''
    },
    promptTimeoutMs: Math.max(
      30_000,
      Math.min(300_000, (Number(读配置().反重力对话超时秒) || 120) * 1000),
    ),
  })

  ctx.effect(() => () => { void agyAcpPool.dispose() }, 'wechat-bridge: agy-acp dispose')

  /** 关闭某聊天（不传则全部）的所有反重力 ACP 会话，切人设 / 换新会话时绝不残留旧上下文。 */
  const 关闭聊天反重力会话 = async (聊天 = '') => {
    const 聊天名 = String(聊天 || '').trim()
    const keys = []
    if (聊天名) {
      for (const key of agyChatKeysByChat.get(聊天名) || []) keys.push(key)
    } else {
      for (const set of agyChatKeysByChat.values()) {
        for (const key of set || []) keys.push(key)
      }
    }
    const 唯一keys = [...new Set(keys)]
    for (const key of 唯一keys) {
      try { await agyAcpPool.closeSession(key) } catch (error) {}
    }
    for (const key of 唯一keys) {
      const vKey = `agy:${key}`
      try { 清理轮态(vKey) } catch (error) {}
      try { agyPersonaByVKey.delete(vKey) } catch (error) {}
      try {
        for (const [sid, 记] of [...agyAcpContextBySid.entries()]) {
          if (记 && 记.chatKey === key) agyAcpContextBySid.delete(sid)
        }
      } catch (error) {}
    }
    if (聊天名) agyChatKeysByChat.delete(聊天名)
    else agyChatKeysByChat.clear()
  }

  // ---------- 用量账本：微信里谁花掉了多少 token ----------

  const 消费反重力交接前缀 = (vKey) => {
    const 原 = 待交接前言.get(vKey)
    if (!原) return ''
    const 列 = Array.isArray(原) ? 原 : [原]
    const 文 = 列
      .map((x) => {
        if (typeof x === 'string') return x
        if (x && typeof x === 'object') return x.groupExcerpt || x.dialogHandoff || ''
        return ''
      })
      .filter(Boolean)
      .join('\n\n')
      .trim()
    待交接前言.delete(vKey)
    return 文
  }

  /** 反重力 ACP 一轮的完整后台收尾：严格对齐 DSH turn/end 的出站 / 不回 / batchId 闭环。 */
  async function 运行反重力一轮({
    送入文本,
    persona,
    engineCfg,
    workspacePath,
    聊天,
    聊天id,
    批号,
    谁,
    谁id,
    主人说的,
    是不是群,
    目标,
    agent,
    atMe,
    missedSummary,
    fallbackDsh,
    原文字 = '',
    记忆桶 = '',
    traceId = '',
    msgId = '',
    receivedAtMs = 0,
  }) {
    const workerKind = decideAgyChatWorker({ isGroup: 是不是群, isMaster: 主人说的 })
    const 轮开始Ms = Date.now()
    const 人设id = String((persona && persona.id) || 'default')
    const chatKey = `${workerKind}:${人设id}:${聊天}`
    const vKey = `agy:${chatKey}`
    // 宿主级异步串行锁：同 chatKey 的前一轮必须完整走完 rotateSession 与 finally 清理后，
    // 后一轮才允许进入并写入 onSessionReady / 轮态，避免并发互相覆盖或清空前轮状态。
    const 本轮锁柄 = await acquireKeyedSerialLock(agyHostTurnLocks, chatKey)
    let acpSessionId = ''
    let turnRes = null
    let 已回落 = false
    let 本轮首次首轮 = false
    let 交接 = ''
    const 回滚交接与首轮 = () => {
      if (本轮首次首轮) 本进程已首轮会话.delete(vKey)
      if (交接) 待交接前言.set(vKey, [交接, ...(待交接前言.get(vKey) || [])].slice(0, 4))
    }

    try {
      const 配置 = 读配置()
      const 代理目录 = workerKind === 'group' ? join(目录, 'agy-wechat-sandbox') : (workspacePath || 目录)
      let agentsMd = ''
      if (workspacePath) {
        try {
          const agentsPath = join(workspacePath, 'AGENTS.md')
          if (existsSync(agentsPath)) agentsMd = String(readFileSync(agentsPath, 'utf8')).trim()
        } catch (error) {}
      }
      const systemPromptAppend = buildAgySystemPrompt({
        agentsMd,
        isGroup: 是不是群,
        isMaster: 主人说的,
        personaName: persona && persona.name,
        chatBasePrompt: 配置.内置聊天基座 !== false ? DEFAULT_PERSONA_FALLBACK : '',
        useFallbackPersona: 配置.内置聊天基座 !== false,
        masterDisplayName: 配置.主人显示名 || '',
        enabledTools: 收集AgyMcp工具列表().map((t) => t.name),
        selfWechatName: rt.当前本机微信名,
        memeEnabled: 表情开关(),
        stealEnabled: (配置.偷图模式 || 'auto') !== 'off',
        drawEnabled: Boolean(配置.允许画图),
      })
      // 交接记忆必须拼在当轮 user text 前而非 systemPromptAppend，
      // 否则下一轮交接清空会导致 systemPromptHash 变化而误触发 ACP 会话重建！
      交接 = 消费反重力交接前缀(vKey)
      // 顺序铁律：首轮重启记忆必须在记最近入站之前读取并消费，避免把前言写回最近对话。
      let 重启前言 = ''
      if (!本进程已首轮会话.has(vKey)) {
        本轮首次首轮 = true
        本进程已首轮会话.add(vKey)
        const 携数配置 = 配置.轮换携带条数 == null ? 8 : 配置.轮换携带条数
        const 携数 = Math.max(0, Math.min(20, Number(携数配置) || 0))
        const recentTurns = 携数 > 0 ? (会话最近对话.get(vKey) || []).slice(-携数) : []
        let groupExcerpt = ''
        if (是不是群 && 聊天) {
          try {
            const 群精华路 = join(目录, 'memory', 'groups', `${安全群名文件(聊天)}.md`)
            if (existsSync(群精华路)) {
              groupExcerpt = readGroupMemoryExcerpt(readFileSync(群精华路, 'utf8'), 5, 700)
            }
          } catch (error) {}
        }
        const 停机补拉 = String(missedSummary == null ? '' : missedSummary).trim()
        const 首轮预算 = composeBootContextWithBudget({
          missedSummary: 停机补拉,
          dialogHandoff: 交接,
          groupExcerpt,
          maxChars: 1800,
        })
        交接 = 首轮预算.parts.dialogHandoff
        try {
          重启前言 = buildRestartHandoff({
            recentTurns,
            chatName: 聊天,
            isGroup: 是不是群,
            groupExcerpt: 首轮预算.parts.groupExcerpt,
            missedSummary: 首轮预算.parts.missedSummary,
            maxChars: 1800,
          })
        } catch (error) {
          重启前言 = ''
        }
        if (重启前言) {
          记账(`[反重力] 首轮重启衔接已注入（${聊天}，历史=${recentTurns.length}轮${停机补拉 ? ' +停机补拉' : ''}）`)
        }
      }
      const 合并块 = []
      if (交接) {
        合并块.push(`[上一轮 ACP 会话交接]\n${交接}`)
      }
      if (重启前言 && !(交接 && 交接.includes(重启前言))) 合并块.push(重启前言)
      const 本轮文本 = 合并块.length ? `${合并块.join('\n\n')}\n\n${送入文本}` : 送入文本
      const additionalDirectories = workerKind === 'group'
        ? []
        : (engineCfg.extraDirs || []).filter((d) => d && existsSync(d))

      记最近入站(vKey, 谁 || 聊天, 原文字 || 送入文本)
      agyPersonaByVKey.set(vKey, persona || null)
      turnRes = await agyAcpPool.runTurn({
        chatKey,
        workerKind,
        cwd: 代理目录,
        additionalDirectories,
        modelId: engineCfg.model,
        systemPromptAppend,
        text: sanitizeLoneSurrogates(本轮文本),
        timeoutMs: engineCfg.timeoutSec * 1000,
        onSessionReady: async ({ acpSessionId: 本轮sid }) => {
          acpSessionId = String(本轮sid || '')
          agyAcpContextBySid.set(acpSessionId, {
            vKey,
            chatKey,
            chat: 聊天,
            chatId: 聊天id,
            isGroup: 是不是群,
            isMaster: 主人说的,
            targetDshSessionId: 目标,
            persona,
            agent,
          })
          清理轮态(vKey)
          轮来源.set(vKey, 'wechat')
          回给表.set(vKey, 聊天)
          回批表.set(vKey, { chat: 聊天, batchId: 批号 })
          当前原话.set(vKey, String(原文字 || ''))
          当前说话人.set(vKey, {
            id: 谁id,
            name: 谁 || 聊天,
            点我: !(atMe === false),
            chat: 聊天,
            batchId: 批号,
            text: String(原文字 || ''),
            memoryBucket: String(记忆桶 || ''),
          })
          if (!主人说的) {
            外人轮.set(vKey, { who: 谁 || 谁id || '群友', chat: 聊天, at: Date.now() })
          }
        },
      })

      if (!turnRes || !turnRes.ok) {
        const 原因 = String((turnRes && turnRes.reason) || '反重力 ACP 返回失败')
        if (turnRes && turnRes.isQuotaError) {
          void 反重力运行器.refreshUsage(配置, { force: true }).catch(() => {})
        }
        if (!工具已发.has(vKey)) {
          记账(`[反重力对话] 执行失败，无缝回落 DSH 同人设会话（${原因}）`)
          try {
            rt.log?.warn?.('agy', `[反重力对话] 执行失败，无缝回落 DSH 同人设会话（${原因}）`, {
              traceId,
              event: 'agy.fallback',
              costMs: Date.now() - 轮开始Ms,
              fields: { traceId, chat: 聊天, workerKind, fallback: true, err: 原因 },
            })
          } catch (error) {}
          if (typeof fallbackDsh === 'function') {
            已回落 = true
            回滚交接与首轮()
            try {
              await fallbackDsh()
            } catch (fallbackError) {
              const 双重原因 = String((fallbackError && fallbackError.message) || fallbackError)
              try {
                rt.log?.error?.('agy', `[反重力对话] 回落 DSH 也失败：${双重原因}`, {
                  traceId,
                  event: 'agy.fallback',
                  costMs: Date.now() - 轮开始Ms,
                  error: fallbackError,
                  fields: { traceId, chat: 聊天, workerKind, fallback: true, err: 双重原因 },
                })
              } catch (error) {}
            }
          }
        } else {
          记账(`[反重力对话] 执行失败，但本轮已通过微信工具发出消息，不再重复回落 DSH（${原因}）`)
        }
        return
      }

      记会话轮次(vKey, turnRes.turns, turnRes.contextTokens)
      const rawUsage = turnRes.usage && typeof turnRes.usage === 'object' ? turnRes.usage : {}
      const usage = {
        ...rawUsage,
        cacheReadTokens: rawUsage.cacheReadTokens != null
          ? rawUsage.cacheReadTokens
          : (rawUsage.cachedReadTokens || 0),
        cacheWriteTokens: rawUsage.cacheWriteTokens != null
          ? rawUsage.cacheWriteTokens
          : (rawUsage.cachedWriteTokens || 0),
      }
      记上下文用量(vKey, usage)

      const 暗记 = 剥离并消费出站暗记(String(turnRes.text || ''), vKey)
      const 沉默判 = 摘沉默(暗记.text)
      const 正文 = String(沉默判.text || '').trim()
      const 回批 = 回批表.get(vKey) || {}
      const 发送批号 = 回批.chat === 聊天 ? String(回批.batchId || '') : String(批号 || '')
      const 回给 = 回给表.get(vKey) || 聊天
      const 这轮发过图 = 本轮已发图.has(vKey)

      if (工具已发.has(vKey)) {
        if (!这轮发过图 && 正文) {
          const 避重 = 取最近表情避重(回给, 聊天码.get(回给))
          兜底补发工具无图表情({
            键: vKey,
            配置,
            回给,
            正文,
            避重,
            批号: 发送批号,
            附加图: [],
            标签: '[反重力] ',
            允许丢弃提示: false,
          })
        }
        if (本轮只图.has(vKey) && !正文) 记最近回复(vKey, '（发了一张表情包）')
        记账('这一轮已经由反重力微信工具发过，跳过模型正文')
      } else if (暗记.repliedOnly) {
        记账('[反重力] 收尾 [已回] 仅静默收下')
      } else if (沉默判.silent) {
        记账(`[反重力][不回] 本轮不发（${聊天}）`)
        if (批号) 推反馈({ type: '不回', chat: 聊天, batchId: 批号 })
      } else if (正文) {
        if (!配置.总开关) {
          记账('这一轮是反重力叫的，但总开关关着：不发')
        } else if (配置.试运行) {
          记账(`[反重力]（试运行）该发到微信：「${掐短(正文, 50)}」`)
        } else if (!回给) {
          记账('[反重力] 这一轮未记下来源聊天：跳过回复以防错群')
        } else if (isChatOutboundBlocked(配置, 回给, { chatId: 聊天码.get(回给), isGroup: 猜群聊(回给) })) {
          记账(`[反重力]「${回给}」在屏蔽规则里，拦截`)
        } else {
          const 出口摘 = 摘表情标记(正文, { avoidKeys: 取最近表情避重(回给, 聊天码.get(回给)), rng: Math.random, sessionKey: vKey })
          const 出口贴 = 摘贴纸引用(出口摘.文本, 回给, 聊天码.get(回给))
          const 发 = String(出口贴.文本 || '').trim()
          const 图们 = (出口摘.图 || []).concat(出口贴.图 || [])
            .filter((x, i, a) => x && a.indexOf(x) === i)
          if (!发 && !图们.length) {
            记账('反重力出口只剩未命中的表情标记（或空正文），已拦下不发空消息')
          } else {
            压队列({
              id: 新id(),
              text: 发,
              images: 图们,
              asSticker: Boolean((出口摘.图 || []).length || (出口贴.图 || []).length),
              chat: 回给,
              batchId: 发送批号,
              continueChat: Boolean(本轮续聊.has(vKey)),
              isGroup: 是不是群,
              at: Date.now(),
            })
            if (出口摘.命中.length) 记录反杀命中(回给, 出口摘.命中, 出口摘.命中路径)
            if (图们.length) 记最近已发表情(回给, 图们, 聊天码.get(回给))
            记最近回复(vKey, 发 || '（发了一张表情包）')
            记表情回复结果(回给, 聊天码.get(回给), {
              hasImage: 图们.length > 0,
              realReply: Boolean(发),
            })
            记账(
              `[反重力] 排队发到微信（${回给}）：「${掐短(发 || '（只有图）', 50)}」`
                + (图们.length ? ` +${图们.length} 张图` : ''),
            )
          }
        }
      }

      try {
        rt.log?.info?.('agy', `[反重力对话] 本轮完成（${聊天}）`, {
          traceId,
          event: 'agy.turn',
          costMs: Date.now() - 轮开始Ms,
          fields: {
            traceId,
            chat: 聊天,
            workerKind,
            toolSent: 工具已发.has(vKey),
            fallback: 已回落,
          },
        })
      } catch (error) {}

      const 轮换判 = shouldAutoRotateSession({
        isGroup: 是不是群,
        turnCount: turnRes.turns,
        contextTokens: turnRes.contextTokens,
        groupThreshold: 配置.会话膨胀轮数 == null ? 50 : 配置.会话膨胀轮数,
        privateThreshold: 配置.私聊轮换轮数 == null ? 70 : 配置.私聊轮换轮数,
        contextThreshold: 配置.轮换上下文上限 == null ? 60_000 : 配置.轮换上下文上限,
        autoRotate: 配置.自动轮换会话 !== false,
        lastTurnOk: true,
        lastRotatedAt: Number(上次轮换时间.get(chatKey) || 0),
      })
      if (轮换判.shouldRotate) {
        const 已换 = await agyAcpPool.rotateSession(chatKey)
        if (已换) {
          上次轮换时间.set(chatKey, Date.now())
          let 交接文 = ''
          const 最近 = (会话最近对话.get(vKey) || []).slice(-Math.max(1, Number(配置.轮换携带条数) || 6))
          if (最近.length) 交接文 = buildRotateHandoff(最近, 聊天, 是不是群, 1200)
          if (是不是群 && 聊天) {
            try {
              const 群精华路 = join(目录, 'memory', 'groups', `${安全群名文件(聊天)}.md`)
              if (existsSync(群精华路)) {
                const 摘 = readGroupMemoryExcerpt(readFileSync(群精华路, 'utf8'), 5, 900)
                if (摘) 交接文 = `${交接文 ? 交接文 + '\n\n' : ''}（群聊精华：\n${摘}\n）`
              }
            } catch (error) {}
          }
          if (交接文) {
            const 旧 = Array.isArray(待交接前言.get(vKey)) ? 待交接前言.get(vKey) : []
            旧.push(`（反重力 ACP 已换新会话，以下是上一段衔接记忆：\n${交接文}\n）`)
            待交接前言.set(vKey, 旧.slice(-4))
          }
          记账(`[反重力] ${workerKind} 会话已自动轮换（${聊天} / ${轮换判.reason}）`)
        }
      }
    } catch (error) {
      const 原因 = String((error && error.message) || error)
      记账(`[反重力对话] 后台轮次异常：${原因}`)
      if (!工具已发.has(vKey) && !已回落) {
        已回落 = true
        记账(`[反重力对话] 执行失败，无缝回落 DSH 同人设会话（${原因}）`)
        try {
          if (typeof fallbackDsh === 'function') {
            回滚交接与首轮()
            await fallbackDsh()
          }
        } catch (fallbackError) {
          const 双重原因 = String((fallbackError && fallbackError.message) || fallbackError)
          记账(`[反重力对话] 回落 DSH 也失败：${双重原因}`)
          try {
            rt.log?.error?.('agy', `[反重力对话] 回落 DSH 也失败：${双重原因}`, {
              traceId,
              event: 'agy.fallback',
              costMs: Date.now() - 轮开始Ms,
              error: fallbackError,
              fields: { traceId, chat: 聊天, workerKind, fallback: true, err: 双重原因 },
            })
          } catch (error) {}
        }
      }
    } finally {
      if (acpSessionId && agyAcpContextBySid.get(acpSessionId)?.vKey === vKey) {
        agyAcpContextBySid.delete(acpSessionId)
      }
      清理轮态(vKey)
      agyPersonaByVKey.delete(vKey)
      本轮锁柄.release()
    }
  }

    rt.反重力运行器 = 反重力运行器
    rt.agyMcpToken = agyMcpToken
    rt.托管微信工具表 = 托管微信工具表
    rt.工具按开关隐藏 = 工具按开关隐藏
    rt.agyAcpContextBySid = agyAcpContextBySid
    rt.agyPersonaByVKey = agyPersonaByVKey
    rt.agyChatKeysByChat = agyChatKeysByChat
    rt.agyHostTurnLocks = agyHostTurnLocks
    rt.枚举工具注册项 = 枚举工具注册项
    rt.查找宿主B站工具 = 查找宿主B站工具
    rt.收集AgyMcp工具列表 = 收集AgyMcp工具列表
    rt.渲染工具结果文本 = 渲染工具结果文本
    rt.agyMcpBridge = agyMcpBridge
    rt.agyAcpPool = agyAcpPool
    rt.关闭聊天反重力会话 = 关闭聊天反重力会话
    rt.消费反重力交接前缀 = 消费反重力交接前缀
    rt.运行反重力一轮 = 运行反重力一轮
    return rt
}
