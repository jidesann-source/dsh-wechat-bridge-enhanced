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

export function createOutboxQueue(rt) {
    const ctx = rt.ctx
    let outbox = rt.outbox
    let 出站队列文件 = rt.出站队列文件
    let 取聊天记忆桶 = (...__a) => rt.取聊天记忆桶(...__a)
    let 回 = (...__a) => rt.回(...__a)
    let 新id = (...__a) => rt.新id(...__a)
    let 桥接反馈 = rt.桥接反馈
    let 聊天码 = rt.聊天码
    let 记账 = (...__a) => rt.记账(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读聊天表 = (...__a) => rt.读聊天表(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
  const 交付记录 = []
  const 队列等待者 = new Set()
  let 落盘定时 = null

  const 记事件 = (level, msg, meta = {}) => {
    try {
      if (rt.log && typeof rt.log[level] === 'function') {
        rt.log[level]('outbox', msg, meta)
        return
      }
    } catch (error) {}
    if (level === 'debug') return
    try { 记账(msg) } catch (error) {}
  }

  /** 安全写 JSON：通过 host_ops.atomicWriteJsonSync 原子替换，防止截断写坏文件。 */
  const 安全写JSON = (文件, 数据) => {
    try {
      return atomicWriteJsonSync(文件, 数据, { spaces: 2 })
    } catch (error) {
      记账(`写 ${文件} 失败：${String((error && error.message) || error)}`)
      return false
    }
  }

  const 读磁盘出站队列 = () => {
    try {
      const o = JSON.parse(readFileSync(出站队列文件, 'utf8').replace(/^\uFEFF/, ''))
      const 行 = Array.isArray(o) ? o : o && Array.isArray(o.消息) ? o.消息 : []
      // 告别只在退桥那几秒有意义：上次关机没发出去的残留，开机一律丢弃，绝不 replay。
      const { kept } = pruneExpiredOutbox(filterRestoredOutbox(行), Date.now())
      return kept.slice(-50).map((x) => ({
        ...x,
        attempt: Number.isFinite(Number(x.attempt)) ? Math.max(0, Math.floor(Number(x.attempt))) : 0,
        maxRetry: Number.isFinite(Number(x.maxRetry))
          ? Math.max(0, Math.floor(Number(x.maxRetry)))
          : x.isGroup
            ? 0
            : 2,
        isGroup: x.isGroup === true,
      }))
    } catch (error) {
      const 错文 = String((error && error.message) || error)
      记事件('warn', `出站队列文件损坏或无法读取：${错文}`, {
        event: 'outbox.restore',
        error,
        fields: { restored: 0, dropped: 0, err: 错文 },
      })
      return []
    }
  }

  const 写磁盘出站队列 = () => {
    落盘定时 = null
    // 磁盘上永远不存告别：即使崩溃也留不下可 replay 的残留。
    return 安全写JSON(出站队列文件, { at: Date.now(), 消息: filterRestoredOutbox(outbox).slice(-50) })
  }

  /** 变更时防抖落盘；退出时由 ctx.effect 再兜一次同步写。 */
  const 排落盘 = () => {
    try {
      if (落盘定时) return
      落盘定时 = setTimeout(() => {
        落盘定时 = null
        写磁盘出站队列()
      }, 800)
      if (typeof 落盘定时.unref === 'function') 落盘定时.unref()
    } catch (error) {
      写磁盘出站队列()
    }
  }

  const 出站过期 = (项, now) => {
    const 到期 = Number(项 && 项.expiresAt)
    return Number.isFinite(到期) && 到期 > 0 && now > 到期
  }

  const 出站到点 = (项, now) => {
    const 下次 = Number(项 && 项.nextTryAt)
    return !Number.isFinite(下次) || 下次 <= now
  }

  /** 取最近交付但尚未 ack 的 groupId 在途锁：groupId -> 最早解锁时刻。 */
  const 取在途出站组 = (现在) => {
    const 在途组 = new Map()
    for (const rec of 交付记录) {
      if (!rec || rec.acked) continue
      const 时间 = Number(rec.at)
      if (!Number.isFinite(时间) || 现在 - 时间 > 90_000) continue
      const 组 = String((rec.项 && rec.项.groupId) || rec.groupId || '').trim()
      if (!组) continue
      const unlockAt = 时间 + 90_000
      const 旧 = 在途组.get(组)
      if (旧 === undefined || unlockAt < 旧) 在途组.set(组, unlockAt)
    }
    return 在途组
  }

  const 有可发出站 = () => {
    if (桥接反馈.length) return true
    const 现在 = Date.now()
    const 在途组 = 取在途出站组(现在)
    return outbox.some((项) => {
      if (出站过期(项, 现在) || !出站到点(项, 现在)) return false
      const 组 = String((项 && 项.groupId) || '').trim()
      return !组 || !在途组.has(组)
    })
  }

  /** 队列里最近一条「延迟重试」的到点时刻；长轮询据此提前醒来，别傻等满 25 秒。 */
  const 最近重试时刻 = () => {
    const 现在 = Date.now()
    const 在途组 = 取在途出站组(现在)
    let 最早 = 0
    const 纳入 = (t) => {
      if (Number.isFinite(t) && t > 现在 && (!最早 || t < 最早)) 最早 = t
    }
    for (const 项 of outbox) {
      if (出站过期(项, 现在)) continue
      const 下次 = Number(项 && 项.nextTryAt)
      if (Number.isFinite(下次) && 下次 > 现在) 纳入(下次)
      const 组 = String((项 && 项.groupId) || '').trim()
      if (组 && 在途组.has(组)) 纳入(Number(在途组.get(组)))
    }
    return 最早
  }

  const 记交付 = (给) => {
    const 现在 = Date.now()
    for (const 项 of 给) {
      交付记录.push({
        项,
        原项: { ...项 },
        at: 现在,
        acked: false,
        isGroup: Boolean(项 && 项.isGroup),
        已回补: Boolean(项 && 项.已回补),
      })
    }
    // 只留最近 10 分钟 / 最多 300 条，别把宿主内存撑爆。
    while (交付记录.length > 300 || (交付记录.length && 现在 - 交付记录[0].at > 10 * 60 * 1000)) {
      交付记录.shift()
    }
  }

  /** 取走此刻能发的消息 + 桥接反馈。同一 groupId 一次只放一条，留出失败取消尾巴的窗口。 */
  const 收可发出站 = () => {
    const 现在 = Date.now()
    const 给 = []
    const 留 = []
    // 跨轮询串行锁：最近 90 秒内已交付但还没 ack 的 groupId，也先占住，
    // 防止桥接长轮询/ack 还没回来时同批拆条被下一轮提前取走。
    const 已给组 = new Set(取在途出站组(现在).keys())
    for (const 项 of outbox) {
      if (出站过期(项, 现在)) continue
      const 组 = String((项 && 项.groupId) || '').trim()
      if (!出站到点(项, 现在)) {
        留.push(项)
        记事件('debug', '出站消息等待重试退避', {
          traceId: 项 && 项.traceId ? String(项.traceId) : '',
          event: 'outbox.dispatch',
          fields: { outboxId: (项 && 项.id) || '', groupId: 组, heldByLock: false, heldByRetry: true, dispatched: false },
        })
        continue
      }
      if (组 && 已给组.has(组)) {
        留.push(项)
        记事件('debug', '出站消息暂留在途组锁', {
          traceId: 项 && 项.traceId ? String(项.traceId) : '',
          event: 'outbox.dispatch',
          fields: { outboxId: (项 && 项.id) || '', groupId: 组, heldByLock: true, heldByRetry: false, dispatched: false },
        })
        continue
      }
      if (组) 已给组.add(组)
      给.push(项)
      记事件('debug', '出站消息放行交付', {
        traceId: 项 && 项.traceId ? String(项.traceId) : '',
        event: 'outbox.dispatch',
        fields: { outboxId: (项 && 项.id) || '', groupId: 组, heldByLock: false, heldByRetry: false, dispatched: true },
      })
    }
    outbox.length = 0
    outbox.push(...留)
    const 反馈 = 桥接反馈.splice(0, 桥接反馈.length)
    return { 给, 反馈 }
  }

  /** 交付后 120 秒仍未收到 ack 的私聊消息：最多自动回补入队 1 次，防桥接瞬断丢消息。 */
  const 回补未确认私聊 = (现在) => {
    let 回补数 = 0
    const 回补ids = []
    const 回补traceIds = []
    for (const rec of 交付记录) {
      if (!rec || rec.acked || rec.已回补 || rec.isGroup) continue
      const 已过 = 现在 - Number(rec.at || 0)
      if (!Number.isFinite(已过) || 已过 < 120_000) continue
      const 原 = rec.原项 || rec.项
      if (!原 || 原.isGroup) continue
      if (原.isGoodbye === true || 出站过期(原, 现在)) continue
      const 原id = String(原.id || '').trim()
      if (原id && outbox.some((x) => String((x && x.id) || '').trim() === 原id)) {
        rec.已回补 = true
        continue
      }
      const 副本 = { ...原, 已回补: true, at: 现在 }
      delete 副本.nextTryAt
      outbox.push(副本)
      rec.已回补 = true
      回补数 += 1
      回补ids.push(String(副本.id || ''))
      if (副本.traceId) 回补traceIds.push(String(副本.traceId))
    }
    if (回补数) {
      环形(outbox, 50)
      排落盘()
      记事件('warn', `私聊消息 120 秒未确认，已自动回补入队 ${回补数} 条（每条最多 1 次）`, {
        event: 'outbox.requeue',
        fields: { count: 回补数, outboxIds: 回补ids, traceIds: [...new Set(回补traceIds)] },
      })
    }
    return 回补数
  }

  /** 清掉过期项并回补超时未确认私聊；有变化就落盘。返回清掉的条数。 */
  const 清过期队列 = () => {
    const 现在 = Date.now()
    回补未确认私聊(现在)
    const { kept, dropped } = pruneExpiredOutbox(outbox, 现在)
    if (!dropped.length) return 0
    outbox.length = 0
    outbox.push(...kept)
    排落盘()
    记事件('warn', `出站队列过期丢弃 ${dropped.length} 条`, {
      event: 'outbox.expire',
      fields: {
        droppedCount: dropped.length,
        items: dropped.slice(0, 12).map((x) => ({
          outboxId: String((x && x.id) || ''),
          traceId: String((x && x.traceId) || ''),
          chat: String((x && x.chat) || ''),
          ageMs: Math.max(0, 现在 - Number((x && x.at) || 现在)),
        })),
      },
    })
    return dropped.length
  }

  const 推反馈 = (项) => {
    try {
      桥接反馈.push({ ...项, at: 项 && 项.at ? 项.at : Date.now() })
      环形(桥接反馈, 200)
    } catch (error) {}
    唤醒出站等待者()
  }

  /**
   * 把这次 /outbox 请求挂起，直到有东西可发 / 反馈 / 超时 / 延迟重试到点。
   * 不传 wait（或 0）时根本不会走到这里，保持老桥接的立即返回。
   */
  const 挂起出站 = (res, 秒) => {
    const 截止 = Date.now() + Math.max(0, 秒) * 1000
    const w = { res, 截止, 已结束: false, 定时: null }
    const 清 = () => {
      if (!w.定时) return
      try {
        clearTimeout(w.定时)
      } catch (error) {}
      w.定时 = null
    }
    const 作废 = () => {
      if (w.已结束) return
      w.已结束 = true
      清()
      队列等待者.delete(w)
    }
    try {
      res.once?.('close', 作废)
      res.req?.once?.('close', 作废)
    } catch (error) {}
    const 结束 = () => {
      if (w.已结束) return
      if (res.writableEnded || res.destroyed) {
        作废()
        return
      }
      w.已结束 = true
      清()
      队列等待者.delete(w)
      const { 给, 反馈 } = 收可发出站()
      记交付(给)
      if (给.length) 排落盘()
      回(res, { ok: true, 条数: 给.length, 消息: 给, 反馈 })
    }
    w.试试 = () => {
      if (w.已结束) return
      if (res.writableEnded || res.destroyed) {
        作废()
        return
      }
      if (有可发出站()) return 结束()
      const 剩 = w.截止 - Date.now()
      if (剩 <= 0) return 结束()
      // 队列里有 15 秒后重试的项：到点就醒，不必等满整个 wait。
      const 重试 = 最近重试时刻()
      const 等 = 重试 ? Math.min(剩, Math.max(50, 重试 - Date.now())) : 剩
      清()
      w.定时 = setTimeout(() => {
        w.定时 = null
        w.试试()
      }, 等)
      if (typeof w.定时.unref === 'function') w.定时.unref()
    }
    队列等待者.add(w)
    w.试试()
  }

  /** 压队列 / 推反馈 / 重试到点都从这里把长轮询唤醒。 */
  function 唤醒出站等待者() {
    for (const w of [...队列等待者]) {
      try {
        w.试试()
      } catch (error) {
        队列等待者.delete(w)
      }
    }
  }

  const 拆出站段 = (text) => {
    const 文 = String(text == null ? '' : text).trim()
    return 文 ? [文] : []
  }

  const 猜群聊 = (聊天, 显式) => {
    if (typeof 显式 === 'boolean') return 显式
    const 名 = String(聊天 == null ? '' : 聊天).trim()
    if (!名) return false
    if (/@chatroom$/i.test(名)) return true
    try {
      const 条 = 读聊天表().find((x) => String(x.名) === 名)
      if (条 && String(条.类型 || '').includes('群')) return true
    } catch (error) {}
    try {
      if ((读配置().批量群 || []).includes(名)) return true
    } catch (error) {}
    return false
  }

  /**
   * 压入出站队列：补齐 groupId / groupIndex / groupTotal / typingDelayMs /
   * expiresAt / attempt / maxRetry / isGroup，并落盘 + 唤醒长轮询。
   *
   * 一条文字会按「拆条上限」自动拆成多条，同批共用一个 groupId；
   * 传数组时每个元素按独立消息处理（各自分组）。
   * 返回实际入队的条目，方便测试 / 日志。
   */
  const 压队列 = (项或项们) => {
    const 现在 = Date.now()
    const 输入 = Array.isArray(项或项们) ? 项或项们 : 项或项们 ? [项或项们] : []
    const 入队 = []
    const 配置 = 读配置()

    for (const 项 of 输入) {
      if (!是对象(项)) continue
      const 文本 = String(项.text == null ? '' : 项.text)
      const 图 = Array.isArray(项.images) ? 项.images.map(String).filter(Boolean) : []
      if (!文本.trim() && !图.length) continue

      let 段们
      if (Array.isArray(项.段们)) 段们 = 项.段们.map((x) => String(x == null ? '' : x)).filter((x) => x.trim())
      else if (项.不拆 === true || 项.已拆 === true) 段们 = 文本 ? [文本] : []
      else 段们 = 拆出站段(文本)
      if (!段们.length && 图.length) 段们 = ['']
      if (!段们.length) continue

      const 群 = 猜群聊(项.chat, 项.isGroup)
      const 人物卡表 = 群 ? 读人物卡(取聊天记忆桶(项.chat, 项.chatId, 配置)) : null
      const 点名们 = 群
        ? [...new Set(
            (Array.isArray(项.mentions) ? 项.mentions : (项.mention ? [项.mention] : []))
              .map((x) => resolveMentionTarget(x, 人物卡表))
              .map((x) => String(x == null ? '' : x).replace(/^[@＠]+/, '').replace(/[\r\n\t]+/g, '').trim().slice(0, 24))
              .filter(Boolean),
          )].slice(0, 3)
        : []
      const groupId = String(项.groupId || '').trim() || `og-${新id()}`
      // 同一轮第二次及以后的 wx_say 可能只有 1 段：靠 groupIndexBase 顺延序号，
      // 让它照样拿到 groupIndex >= 1 与拟人打字停顿。
      const indexBase = Math.max(0, Math.floor(Number(项.groupIndexBase) || 0))
      const groupTotal = Math.max(
        indexBase + 段们.length,
        Math.floor(Number(项.groupTotal) || 0),
      )
      const expiresAt = 现在 + (群 ? 90_000 : 300_000)

      段们.forEach((段, i) => {
        const groupIndex = indexBase + i
         const 条 = {
          ...项,
          id: (i === 0 && 项.id) ? 项.id : 新id(),
          text: 段,
          // 文字拆成多条时，图片跟本次调用的最后一条走：顺序与老桥接「先文字后图片」一致，不重复发。
          images: i === 段们.length - 1 ? 图 : [],
          mentions: i === 0 ? 点名们 : [],
          chatId: resolveChatId(项.chat, 项.chatId, 聊天码),
          groupId,
          groupIndex,
          groupTotal,
          typingDelayMs: groupIndex === 0 ? 0 : calcTypingDelayMs(段),
          expiresAt,
          attempt: 0,
          maxRetry: 群 ? 0 : 2,
          isGroup: 群,
          at: 项.at || 现在,
          ...(项.traceId ? { traceId: String(项.traceId).trim() } : {}),
          ...(项.msgId ? { msgId: String(项.msgId).trim() } : {}),
          ...(Number(项.receivedAtMs) > 0 ? { receivedAtMs: Math.floor(Number(项.receivedAtMs)) } : {}),
        }
        入队.push(条)
        outbox.push(条)
        记事件('info', `出站消息已入队（${条.traceId || '无 trace'}）`, {
          traceId: 条.traceId || '',
          event: 'outbox.enq',
          fields: {
            outboxId: 条.id || '',
            groupId,
            groupIndex,
            groupTotal,
            isGroup: Boolean(条.isGroup),
            imgCount: Array.isArray(条.images) ? 条.images.length : 0,
            queueLen: outbox.length,
          },
        })
      })
    }

    let 挤出项们 = []
    if (outbox.length > 50) {
      挤出项们 = outbox.splice(0, outbox.length - 50)
    }
    if (挤出项们.length) {
      const 首 = 挤出项们[挤出项们.length - 1] || {}
      记事件('warn', `出站队列已满 50 条，挤出 ${挤出项们.length} 条`, {
        traceId: 首.traceId ? String(首.traceId) : '',
        event: 'outbox.evict',
        fields: {
          outboxId: 首.id || '',
          groupId: 首.groupId || '',
          groupIndex: 首.groupIndex,
          groupTotal: 首.groupTotal,
          isGroup: Boolean(首.isGroup),
          imgCount: Array.isArray(首.images) ? 首.images.length : 0,
          queueLen: outbox.length,
          evictedCount: 挤出项们.length,
          evictedIds: 挤出项们.slice(0, 10).map((x) => String((x && x.id) || '')),
        },
      })
    }
    if (入队.length) {
      排落盘()
      唤醒出站等待者()
    }
    return 入队
  }

  // 启动时恢复：只加载没到期的正常消息；告别残留一律不恢复。
  // 加载阶段不唤醒等待者（路由还没挂）。
  try {
    const 恢复 = filterRestoredOutbox(读磁盘出站队列())
    if (恢复.length) {
      outbox.push(...恢复)
      环形(outbox, 50)
      记事件('info', `出站队列已从磁盘恢复 ${恢复.length} 条未过期消息`, {
        event: 'outbox.restore',
        fields: { restored: 恢复.length, dropped: 0 },
      })
    }
  } catch (error) {
    记事件('warn', `出站队列恢复失败：${String((error && error.message) || error)}`, {
      event: 'outbox.restore',
      error,
      fields: { restored: 0, dropped: 0, err: String((error && error.message) || error) },
    })
  }

  /**
   * 这一轮已经由 wx_say 发过 —— turn/end 时要跳过模型自己写的正文，
   * 免得同一条消息发两遍（文言→白话那条已经进队列了）。
   */
    rt.交付记录 = 交付记录
    rt.队列等待者 = 队列等待者
    Object.defineProperty(rt, '落盘定时', { get: () => 落盘定时, set: (v) => { 落盘定时 = v }, configurable: true })
    rt.安全写JSON = 安全写JSON
    rt.读磁盘出站队列 = 读磁盘出站队列
    rt.写磁盘出站队列 = 写磁盘出站队列
    rt.排落盘 = 排落盘
    rt.出站过期 = 出站过期
    rt.出站到点 = 出站到点
    rt.取在途出站组 = 取在途出站组
    rt.有可发出站 = 有可发出站
    rt.最近重试时刻 = 最近重试时刻
    rt.记交付 = 记交付
    rt.收可发出站 = 收可发出站
    rt.回补未确认私聊 = 回补未确认私聊
    rt.清过期队列 = 清过期队列
    rt.推反馈 = 推反馈
    rt.挂起出站 = 挂起出站
    rt.唤醒出站等待者 = 唤醒出站等待者
    rt.拆出站段 = 拆出站段
    rt.猜群聊 = 猜群聊
    rt.压队列 = 压队列
    return rt
}
