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
  normalizeMemeWorkbenchUrl,
} from '../host_logic.js'
import { 插件根, 宿主模块根, 桥脚本, 目录, 配置文件, 最近对话文件, 贴纸目录, 入站图目录, 出站画图目录, 客串立绘索引文件, 默认画图Chrome目录, 偷图索引文件, 待审贴纸目录, 临时导入目录, 近期表情冷却文件, 视频配额文件, 虚拟环境, 路由前缀, 插件版本, 日志上限, 进程日志上限, 唤醒窗口, 依赖包, 核心依赖, 默认配置, 空轮, 掐短, 会话键, 环形, 时间戳, 串们, 是对象, AGY_WECHAT_TOOL_NAMES, AGY_BILI_TOOL_NAMES, AGY_ALLOWED_TOOL_NAMES, 深拷贝JSON值, normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota, 自管表情库目录, 自管表情库设置文件 } from './constants.js'

export function createMemeStore(rt) {
    const ctx = rt.ctx
    let 人设表情表缓存 = rt.人设表情表缓存
    let 取会话人设信息 = (...__a) => rt.取会话人设信息(...__a)
    let 回 = (...__a) => rt.回(...__a)
    let 安全写JSON = (...__a) => rt.安全写JSON(...__a)
    let 清人物卡 = (...__a) => rt.清人物卡(...__a)
    let 聊天码 = rt.聊天码
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 调轻量画像模型 = (...__a) => rt.调轻量画像模型(...__a)
    let 跑 = (...__a) => rt.跑(...__a)
  let 表情表 = []
  let 原始全量表情表 = []
  let 已知表情图库列表 = []
  let 表情底座版本 = 0
  let 表情表时间 = 0
  let 表情表错误 = ''
  let 上次表情数 = -1
  const 表情文件哈希缓存 = new Map()

  /** 幂等建表并补齐 ocr_text / source / updated_at / quality_flag 扩展列。 */
  const 确保本地memes表结构 = (db) => {
    db.exec(
      'CREATE TABLE IF NOT EXISTS memes ('
      + 'path TEXT PRIMARY KEY, tag TEXT NOT NULL DEFAULT \'wechat\', file_name TEXT NOT NULL DEFAULT \'\', '
      + 'caption TEXT NOT NULL DEFAULT \'\', keywords TEXT NOT NULL DEFAULT \'\', mtime REAL DEFAULT 0, '
      + 'captioned_at REAL, ocr_text TEXT DEFAULT \'\', source TEXT DEFAULT \'local\', '
      + 'updated_at REAL DEFAULT 0, quality_flag TEXT DEFAULT \'\')',
    )
    const cols = new Set(
      (db.prepare('PRAGMA table_info(memes)').all() || []).map((c) => String((c && c.name) || '')),
    )
    if (!cols.has('ocr_text')) db.exec("ALTER TABLE memes ADD COLUMN ocr_text TEXT DEFAULT ''")
    if (!cols.has('source')) db.exec("ALTER TABLE memes ADD COLUMN source TEXT DEFAULT 'local'")
    if (!cols.has('updated_at')) db.exec('ALTER TABLE memes ADD COLUMN updated_at REAL DEFAULT 0')
    if (!cols.has('quality_flag')) db.exec("ALTER TABLE memes ADD COLUMN quality_flag TEXT DEFAULT ''")
  }

  /** 自管元配置优先；未迁移时回退旧 dsh-expression.json。 */
  const 读自管或旧表情设置 = () => {
    try {
      if (existsSync(自管表情库设置文件)) {
        const raw = JSON.parse(String(readFileSync(自管表情库设置文件, 'utf8')).replace(/^\uFEFF/, ''))
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
      }
    } catch (error) {}
    return 读表情设置()
  }

  /** 自管图库是否已完成完整迁移（仅当 packs-meta.json 存在且 migratedAt > 0 时，才停止合并扫描旧目录）。 */
  const 自管库已初始化 = () => {
    try {
      if (!existsSync(自管表情库设置文件)) return false
      const raw = JSON.parse(String(readFileSync(自管表情库设置文件, 'utf8')).replace(/^\uFEFF/, ''))
      return Boolean(raw && typeof raw === 'object' && Number(raw.migratedAt) > 0)
    } catch (error) {}
    return false
  }

  const 解析表情本地路径 = (pidRaw, pathRaw) => {
    const rawPath = String(pathRaw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
    if (!rawPath) return ''
    const pid = String(pidRaw || (rawPath.includes('/') ? rawPath.split('/')[0] : '')).trim()
    const rel = pid && rawPath.startsWith(pid + '/') ? rawPath.slice(pid.length + 1) : rawPath
    const 候选 = []
    if (pid) {
      候选.push(join(自管表情库目录, pid, rel))
      候选.push(join(目录, 'meme-packs', pid, rel))
      候选.push(join(宿主模块根, 'dsh-meme', 'memes', pid, rel))
      候选.push(join(宿主模块根, 'dsh-meme-user', pid, rel))
    }
    候选.push(join(宿主模块根, 'dsh-meme-user', rel))
    for (const fp of 候选) {
      try {
        if (existsSync(fp)) return fp
      } catch (error) {}
    }
    return ''
  }

  /** 本地兜底扫描全量图库（防止 dsh-meme HTTP 路由受 webServer 401 鉴权阻断；未完整迁移前合并自管与旧目录）。 */
  const 本地扫描全量表情图库 = () => {
    const packMap = new Map()
    const seenMemePath = new Set()
    const memes = []
    const 内置包根 = join(宿主模块根, 'dsh-meme', 'memes')
    const 用户包根 = join(目录, 'meme-packs')
    const 自管 = 自管库已初始化()
    const 扫根 = 自管
      ? [{ dir: 自管表情库目录, bundled: false, self: true }]
      : [
        { dir: 自管表情库目录, bundled: false, self: true },
        { dir: 用户包根, bundled: false, self: false },
        { dir: 内置包根, bundled: true, self: false },
      ]
    for (const { dir: rootDir, bundled, self } of 扫根) {
      if (!existsSync(rootDir)) continue
      let entries = []
      try { entries = readdirSync(rootDir, { withFileTypes: true }) } catch (error) { entries = [] }
      for (const ent of entries) {
        if (!ent || !ent.isDirectory()) continue
        const pid = String(ent.name || '').trim()
        if (!pid || pid.startsWith('.')) continue
        if (自管 && packMap.has(pid)) continue
        const pDir = join(rootDir, pid)
        const mf = join(pDir, 'manifest.json')
        const dbFile = join(pDir, 'index.db')
        if (!existsSync(mf) && !existsSync(dbFile)) continue
        let name = pid === 'dsh-meme-user' ? '我的收藏' : pid
        try {
          if (existsSync(mf)) {
            const m = JSON.parse(String(readFileSync(mf, 'utf8')).replace(/^\uFEFF/, ''))
            if (m && (m.name || m.title)) name = String(m.name || m.title).trim()
          }
        } catch (error) {}
        let rows = []
        if (existsSync(dbFile)) {
          let db = null
          try {
            db = new DatabaseSync(dbFile)
            rows = db.prepare('SELECT path, tag, file_name, caption, keywords FROM memes').all()
          } catch (error) {
            rows = []
          } finally {
            try { if (db) db.close() } catch (error) {}
          }
        }
        const writable = self ? true : (!bundled && !判断易失包(pDir, pid))
        let addedInPack = 0
        for (const r of Array.isArray(rows) ? rows : []) {
          const rel = String((r && r.path) || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
          if (!rel) continue
          const cap = String((r && (r.caption || r.file_name)) || '').trim()
          if (!cap) continue
          const fullKey = `${pid}/${rel}`
          if (seenMemePath.has(fullKey)) continue
          seenMemePath.add(fullKey)
          addedInPack += 1
          const 本地图 = join(pDir, rel)
          const 条 = {
            packId: pid,
            path: fullKey,
            tag: String((r && r.tag) || ''),
            caption: cap,
            keywords: String((r && r.keywords) || ''),
            url: normalizeMemeWorkbenchUrl(pid, rel),
            localPath: 本地图,
          }
          const 缓存指纹 = 读取缓存视觉指纹(本地图)
          if (缓存指纹) {
            条.dhash = 缓存指纹.dhash
            条.ahash = 缓存指纹.ahash
          }
          memes.push(条)
        }
        const prevPack = packMap.get(pid)
        if (!prevPack) {
          packMap.set(pid, { id: pid, name, count: addedInPack, writable })
        } else {
          prevPack.count += addedInPack
          prevPack.writable = prevPack.writable || writable
        }
      }
    }
    if (!packMap.has('dsh-meme-user')) {
      packMap.set('dsh-meme-user', { id: 'dsh-meme-user', name: '我的收藏', count: 0, writable: true })
    }
    return { packs: [...packMap.values()], memes }
  }

  const 计算表情内容哈希 = (m, pid) => {
    const 现成 = String((m && (m.file_hash || m.hash || m.sha256 || m.md5)) || '').trim().toLowerCase()
    if (现成) return 现成
    const fp = 解析表情本地路径(pid, m && m.path)
    if (!fp) return ''
    try {
      const st = statSync(fp)
      const 缓存 = 表情文件哈希缓存.get(fp)
      if (缓存 && 缓存.size === st.size && 缓存.mtimeMs === st.mtimeMs) return 缓存.hash
      const hash = createHash('sha1').update(readFileSync(fp)).digest('hex')
      if (表情文件哈希缓存.size > 4000) 表情文件哈希缓存.clear()
      表情文件哈希缓存.set(fp, { size: st.size, mtimeMs: st.mtimeMs, hash })
      return hash
    } catch (error) {}
    return ''
  }
  const 算文件Sha1 = (filePath) => {
    try {
      return createHash('sha1').update(readFileSync(filePath)).digest('hex')
    } catch (error) {
      return ''
    }
  }

  // 本地视觉感知指纹磁盘缓存（按 realpath|size|mtimeMs 建键，上限 5000 条）。
  const 视觉指纹缓存文件 = join(目录, 'wechat-meme-vhash-cache.json')
  const 视觉指纹缓存上限 = 5000
  let 视觉指纹缓存表 = null
  const 规范缓存摘要 = (raw) => {
    const s = String(raw == null ? '' : raw).trim().toLowerCase()
    return /^[0-9a-f]{16,64}$/.test(s) ? s : ''
  }
  const 视觉缓存键信息 = (filePath) => {
    try {
      const real = realpathSync(filePath)
      const st = statSync(real)
      return { key: `${real}|${st.size}|${st.mtimeMs}`, real, st }
    } catch (error) {
      return null
    }
  }
  const 确保视觉指纹缓存 = () => {
    if (视觉指纹缓存表) return 视觉指纹缓存表
    const 表 = new Map()
    try {
      if (existsSync(视觉指纹缓存文件)) {
        const raw = JSON.parse(String(readFileSync(视觉指纹缓存文件, 'utf8')).replace(/^\uFEFF/, ''))
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [k, v] of Object.entries(raw)) {
            if (!k || !v || typeof v !== 'object') continue
            表.set(k, v)
            while (表.size > 视觉指纹缓存上限) {
              const 最旧 = 表.keys().next().value
              if (最旧 == null) break
              表.delete(最旧)
            }
          }
        }
      }
    } catch (error) {}
    视觉指纹缓存表 = 表
    return 表
  }
  const 落盘视觉指纹缓存 = () => {
    if (!视觉指纹缓存表) return
    while (视觉指纹缓存表.size > 视觉指纹缓存上限) {
      const 最旧 = 视觉指纹缓存表.keys().next().value
      if (最旧 == null) break
      视觉指纹缓存表.delete(最旧)
    }
    try {
      atomicWriteJsonSync(视觉指纹缓存文件, Object.fromEntries(视觉指纹缓存表), { spaces: 0 })
    } catch (error) {}
  }
  const 写视觉缓存记录 = (键信息, 补丁 = {}) => {
    if (!键信息) return null
    const 表 = 确保视觉指纹缓存()
    const 旧 = 表.get(键信息.key) || {}
    const rec = {
      md5: 规范缓存摘要(补丁.md5 != null ? 补丁.md5 : 旧.md5),
      sha1: 规范缓存摘要(补丁.sha1 != null ? 补丁.sha1 : 旧.sha1),
      dhash: normalizeVisualHashHex(补丁.dhash != null ? 补丁.dhash : 旧.dhash),
      ahash: normalizeVisualHashHex(补丁.ahash != null ? 补丁.ahash : 旧.ahash),
      at: Number(补丁.at) > 0 ? Number(补丁.at) : Date.now(),
    }
    表.delete(键信息.key)
    表.set(键信息.key, rec)
    return rec
  }
  const 计算文件Md5Sha1 = (filePath) => {
    try {
      const buf = readFileSync(filePath)
      return {
        md5: createHash('md5').update(buf).digest('hex'),
        sha1: createHash('sha1').update(buf).digest('hex'),
      }
    } catch (error) {
      return { md5: '', sha1: '' }
    }
  }

  /** 一次返回本地文件的完整指纹 { md5, sha1, dhash, ahash }；视觉指纹走磁盘缓存。 */
  const 获取文件指纹 = async (filePath, { md5Hint = '', sha1Hint = '' } = {}) => {
    const p = String(filePath == null ? '' : filePath).trim()
    const hintMd5 = 规范缓存摘要(md5Hint)
    const hintSha1 = 规范缓存摘要(sha1Hint)
    if (!p || !existsSync(p)) {
      return { md5: hintMd5, sha1: hintSha1, dhash: '', ahash: '' }
    }
    const 键信息 = 视觉缓存键信息(p)
    const 表 = 确保视觉指纹缓存()
    const 旧 = 键信息 ? (表.get(键信息.key) || {}) : {}
    const 旧md5 = 规范缓存摘要(旧.md5)
    const 旧sha1 = 规范缓存摘要(旧.sha1)
    let md5 = hintMd5 || 旧md5
    let sha1 = hintSha1 || 旧sha1
    let 新算md5 = ''
    let 新算sha1 = ''
    const dhash旧 = normalizeVisualHashHex(旧.dhash)
    const ahash旧 = normalizeVisualHashHex(旧.ahash)
    let dhash = dhash旧
    let ahash = ahash旧
    if ((!md5 || !sha1) && 键信息) {
      const h = 计算文件Md5Sha1(键信息.real)
      新算md5 = h.md5
      新算sha1 = h.sha1
      md5 = md5 || h.md5
      sha1 = sha1 || h.sha1
    }
    if (!dhash || !ahash) {
      try {
        const v = await 计算图片视觉指纹(键信息 ? 键信息.real : p)
        if (v) {
          dhash = normalizeVisualHashHex(v.dhash)
          ahash = normalizeVisualHashHex(v.ahash)
        }
      } catch (error) {}
    }
    if (键信息) {
      const 存md5 = 旧md5 || 新算md5 || hintMd5
      const 存sha1 = 旧sha1 || 新算sha1 || hintSha1
      const 需写 = !旧.at
        || 旧md5 !== 存md5 || 旧sha1 !== 存sha1
        || dhash旧 !== dhash || ahash旧 !== ahash
        || !存md5 || !存sha1
      if (需写) {
        写视觉缓存记录(键信息, { md5: 存md5, sha1: 存sha1, dhash, ahash, at: Date.now() })
        落盘视觉指纹缓存()
      }
    }
    return { md5, sha1, dhash, ahash }
  }

  const 读取缓存视觉指纹 = (filePath) => {
    const p = String(filePath == null ? '' : filePath).trim()
    if (!p) return null
    const 键信息 = 视觉缓存键信息(p)
    if (!键信息) return null
    const 表 = 确保视觉指纹缓存()
    const rec = 表.get(键信息.key)
    if (!rec || typeof rec !== 'object') return null
    const dhash = normalizeVisualHashHex(rec.dhash)
    const ahash = normalizeVisualHashHex(rec.ahash)
    if (!dhash || !ahash) return null
    return { md5: 规范缓存摘要(rec.md5), sha1: 规范缓存摘要(rec.sha1), dhash, ahash }
  }

  /** 批量补齐本地图库图片的视觉指纹缓存（未命中的才批量算一次），返回 { [路径]: 指纹 }。 */
  const 补齐目录视觉指纹 = async (filePaths) => {
    const 结果 = {}
    const 清单 = []
    const 已见 = new Set()
    for (const raw of Array.isArray(filePaths) ? filePaths : []) {
      const p = String(raw == null ? '' : raw).trim()
      if (!p || 已见.has(p) || !existsSync(p)) continue
      已见.add(p)
      清单.push(p)
    }
    if (!清单.length) return 结果
    const 表 = 确保视觉指纹缓存()
    const 信息表 = new Map()
    const 待算 = []
    const 待算集 = new Set()
    let 变 = false
    for (const p of 清单) {
      const 键信息 = 视觉缓存键信息(p)
      if (!键信息) continue
      信息表.set(p, 键信息)
      const 旧 = 表.get(键信息.key) || {}
      let md5 = 规范缓存摘要(旧.md5)
      let sha1 = 规范缓存摘要(旧.sha1)
      let 哈希变 = false
      if (!md5 || !sha1) {
        const h = 计算文件Md5Sha1(键信息.real)
        if (!md5 && h.md5) { md5 = h.md5; 哈希变 = true }
        if (!sha1 && h.sha1) { sha1 = h.sha1; 哈希变 = true }
      }
      const dhash = normalizeVisualHashHex(旧.dhash)
      const ahash = normalizeVisualHashHex(旧.ahash)
      if (!dhash || !ahash) {
        if (!待算集.has(键信息.real)) {
          待算集.add(键信息.real)
          待算.push(键信息.real)
        }
      }
      if (哈希变 || !旧.at) {
        写视觉缓存记录(键信息, { md5, sha1, dhash, ahash })
        变 = true
      }
    }
    let 视觉结果 = {}
    if (待算.length) {
      try { 视觉结果 = await 批量计算图片视觉指纹(待算) } catch (error) { 视觉结果 = {} }
    }
    for (const p of 清单) {
      const 键信息 = 信息表.get(p)
      if (!键信息) continue
      const rec = 表.get(键信息.key) || {}
      const v = 视觉结果[键信息.real] || 视觉结果[p] || null
      const dhash = normalizeVisualHashHex(v ? v.dhash : rec.dhash)
      const ahash = normalizeVisualHashHex(v ? v.ahash : rec.ahash)
      const md5 = 规范缓存摘要(rec.md5)
      const sha1 = 规范缓存摘要(rec.sha1)
      结果[p] = { md5, sha1, dhash, ahash }
      if (v || normalizeVisualHashHex(rec.dhash) !== dhash || normalizeVisualHashHex(rec.ahash) !== ahash) {
        写视觉缓存记录(键信息, { md5, sha1, dhash, ahash, at: Date.now() })
        变 = true
      }
    }
    if (变) 落盘视觉指纹缓存()
    return 结果
  }

  const 表情开关 = () => {
    // 归一化现在会保住这个键；默认开，只有明确写了 false 才关。
    try {
      return 读配置().表情标记 !== false
    } catch (error) {
      return true
    }
  }

  const 读启用表情包Id = () => {
    try {
      if (existsSync(自管表情库设置文件)) {
        const raw = JSON.parse(String(readFileSync(自管表情库设置文件, 'utf8')).replace(/^\uFEFF/, ''))
        if (raw && Array.isArray(raw.enabledPacks)) return raw.enabledPacks
      }
    } catch (error) {}
    try {
      const p = join(目录, 'dsh-expression.json')
      if (!existsSync(p)) return null
      const raw = JSON.parse(String(readFileSync(p, 'utf8')).replace(/^\uFEFF/, ''))
      return Array.isArray(raw && raw.enabledPacks) ? raw.enabledPacks : null
    } catch (error) {
      return null
    }
  }

  const 找本地图库目录 = (packId) => {
    const pid = String(packId || '').trim()
    if (!pid) return ''
    const 候选 = [
      join(自管表情库目录, pid),
      join(目录, 'meme-packs', pid),
      join(宿主模块根, 'dsh-meme', 'memes', pid),
    ]
    if (pid === 'dsh-meme-user') 候选.push(join(宿主模块根, 'dsh-meme-user'))
    for (const dir of 候选) {
      try {
        if (existsSync(dir) && (existsSync(join(dir, 'index.db')) || existsSync(join(dir, 'manifest.json')))) return dir
      } catch (error) {}
    }
    return ''
  }

  /**
   * 实时扫描指定图库包的 index.db 与磁盘文件，解析出真实本地路径 + MD5/SHA1/缓存视觉指纹。
   * 直接读磁盘，不依赖 5 分钟才刷一次的 原始全量表情表 内存快照，也不受跨包合并影响。
   */
  const 扫描指定图库条目 = (packIds) => {
    const ids = [...new Set(
      (Array.isArray(packIds) ? packIds : [packIds])
        .map((x) => String(x == null ? '' : x).trim())
        .filter(Boolean),
    )]
    const out = []
    const 表 = 确保视觉指纹缓存()
    for (const pid of ids) {
      const packDir = 找本地图库目录(pid)
      if (!packDir) continue
      let rows = []
      const dbFile = join(packDir, 'index.db')
      if (existsSync(dbFile)) {
        let db = null
        try {
          db = new DatabaseSync(dbFile)
          rows = db.prepare('SELECT path, tag, file_name, caption, keywords FROM memes').all()
        } catch (error) {
          rows = []
        } finally {
          try { if (db) db.close() } catch (error) {}
        }
      }
      for (const r of Array.isArray(rows) ? rows : []) {
        const rel = String((r && r.path) || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
        if (!rel) continue
        let fp = join(packDir, rel)
        if (!existsSync(fp)) {
          fp = 解析表情本地路径(pid, `${pid}/${rel}`) || 解析表情本地路径(pid, rel)
        }
        if (!fp || !existsSync(fp)) continue
        let md5 = ''
        let sha1 = ''
        let dhash = ''
        let ahash = ''
        const 键信息 = 视觉缓存键信息(fp)
        if (键信息) {
          const rec = 表.get(键信息.key)
          if (rec && typeof rec === 'object') {
            md5 = 规范缓存摘要(rec.md5)
            sha1 = 规范缓存摘要(rec.sha1)
            dhash = normalizeVisualHashHex(rec.dhash)
            ahash = normalizeVisualHashHex(rec.ahash)
          }
        }
        if (!md5 || !sha1) {
          const h = 计算文件Md5Sha1(fp)
          md5 = md5 || h.md5
          sha1 = sha1 || h.sha1
          if (键信息 && (md5 || sha1)) {
            写视觉缓存记录(键信息, { md5, sha1, dhash, ahash })
          }
        }
        const cap = String((r && (r.caption || r.file_name)) || '').trim()
        out.push({
          packId: pid,
          path: `${pid}/${rel}`,
          relPath: rel,
          localPath: fp,
          tag: String((r && r.tag) || ''),
          caption: cap,
          keywords: String((r && r.keywords) || ''),
          url: `/dsh-memes/${pid}/${rel}`,
          md5,
          sha1,
          dhash,
          ahash,
        })
      }
    }
    return out
  }

  /**
   * 统一去重网关：MD5/SHA1 精确查重 + dHash/aHash 视觉同图查重，覆盖拉黑、待审池、
   * 偷图轻索引、实时磁盘图库（目标包 + 当前人设启用包）。
   */
  const 检查表情包重复与拉黑 = async ({
    filePath = '',
    md5 = '',
    sha1 = '',
    targetPackId = 'dsh-meme-user',
    persona = null,
    配置 = null,
    checkBlocked = true,
    checkPending = true,
    checkEnabledPacks = true,
  } = {}) => {
    const targetPid = String(targetPackId || '').trim() || 'dsh-meme-user'
    const 指纹 = await 获取文件指纹(filePath, { md5Hint: md5, sha1Hint: sha1 })
    const fp = {
      md5: String(指纹.md5 || 规范缓存摘要(md5) || '').trim().toLowerCase(),
      sha1: String(指纹.sha1 || 规范缓存摘要(sha1) || '').trim().toLowerCase(),
      dhash: normalizeVisualHashHex(指纹.dhash),
      ahash: normalizeVisualHashHex(指纹.ahash),
    }
    const 偷库 = 读偷图库()
    if (checkBlocked && isStickerBlocked(偷库, fp)) {
      return {
        ok: false,
        blocked: true,
        duplicate: false,
        fp,
        reason: 'blocked',
        说: '主人之前删过并拉黑了这张图，不能再偷',
      }
    }
    if (checkPending) {
      const hitPending = findDuplicateCandidate(偷库.pending, fp)
      if (hitPending) {
        return {
          ok: true,
          duplicate: true,
          scope: 'pending',
          entry: hitPending.matched,
          matchType: hitPending.matchType,
          fp,
          说: `这张（或同款图）已在待审池里啦：${(hitPending.matched && (hitPending.matched.caption || hitPending.matched.handle)) || '待审核'}`,
        }
      }
    }

    const 目标包偷图 = 偷库.items.filter((x) => 提取偷图包Id(x) === targetPid)
    const hitTarget = findDuplicateCandidate(目标包偷图, fp)
    if (hitTarget) {
      return {
        ok: true,
        duplicate: true,
        scope: 'stolen_target',
        entry: hitTarget.matched,
        matchType: hitTarget.matchType,
        fp,
        说: `这张早就在「${表情包展示名(targetPid)}」里啦：${(hitTarget.matched && (hitTarget.matched.caption || hitTarget.matched.handle)) || '已收藏'}`,
      }
    }

    let 启用包Ids = []
    if (checkEnabledPacks) {
      const 人设包 = persona && Array.isArray(persona.memePackIds)
        ? persona.memePackIds.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
        : []
      if (人设包.length) {
        启用包Ids = 人设包
      } else {
        const 读出 = 读启用表情包Id()
        if (Array.isArray(读出)) {
          启用包Ids = 读出.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
        } else if (Array.isArray(已知表情图库列表) && 已知表情图库列表.length) {
          启用包Ids = 已知表情图库列表.map((p) => String((p && p.id) || '').trim()).filter(Boolean)
        }
      }
      const 其它包 = [...new Set(启用包Ids)].filter((id) => id && id !== targetPid)
      if (其它包.length) {
        const 其它偷图 = 偷库.items.filter((x) => {
          const pid = 提取偷图包Id(x)
          return pid !== targetPid && 其它包.includes(pid)
        })
        const hitOther = findDuplicateCandidate(其它偷图, fp)
        if (hitOther) {
          return {
            ok: true,
            duplicate: true,
            scope: 'enabled_pack',
            entry: hitOther.matched,
            matchType: hitOther.matchType,
            fp,
            说: `已启用的图库（${表情包展示名(提取偷图包Id(hitOther.matched))}）里已经有这张啦：${(hitOther.matched && hitOther.matched.caption) || '已入库'}`,
          }
        }
      }
    }

    const 待查包Ids = [targetPid]
    if (checkEnabledPacks) {
      for (const id of 启用包Ids) {
        if (id && !待查包Ids.includes(id)) 待查包Ids.push(id)
      }
    }
    const 磁盘条目 = 扫描指定图库条目(待查包Ids)
    if (磁盘条目.length) {
      const 补 = await 补齐目录视觉指纹(磁盘条目.map((e) => e.localPath))
      for (const e of 磁盘条目) {
        const f = 补[e.localPath]
        if (!f) continue
        if (f.md5) e.md5 = f.md5
        if (f.sha1) e.sha1 = f.sha1
        if (f.dhash) e.dhash = f.dhash
        if (f.ahash) e.ahash = f.ahash
      }
      const hitDisk = findDuplicateCandidate(磁盘条目, fp)
      if (hitDisk) {
        const hitPack = String((hitDisk.matched && hitDisk.matched.packId) || targetPid)
        return {
          ok: true,
          duplicate: true,
          scope: hitPack === targetPid ? 'pack' : 'enabled_pack',
          entry: hitDisk.matched,
          matchType: hitDisk.matchType,
          fp,
          说: `图库里已经有这张啦：${(hitDisk.matched && (hitDisk.matched.caption || hitDisk.matched.keywords)) || '已入库'}`,
        }
      }
    }

    return { ok: true, duplicate: false, blocked: false, fp }
  }

  const 读表情设置 = () => {
    try {
      const p = join(目录, 'dsh-expression.json')
      if (!existsSync(p)) return {}
      const raw = JSON.parse(readFileSync(p, 'utf8'))
      return raw && typeof raw === 'object' ? raw : {}
    } catch (error) {
      return {}
    }
  }

  /** 当前全局激活的表情包 ID；读不到时回退「我的收藏」。 */
  const 读当前激活表情包Id = () => {
    const raw = 读自管或旧表情设置()
    const id = String((raw && (raw.packId || raw.defaultPackId)) || '').trim()
    return id || 'dsh-meme-user'
  }

  /** 判断图库是否为易失包（远程安装 / 订阅包，更新时会整目录替换）。 */
  const 判断易失包 = (packDir, packId = '') => {
    try {
      const 解析包目录 = resolve(packDir)
      if (解析包目录 === resolve(自管表情库目录) || 解析包目录.startsWith(resolve(自管表情库目录) + sep)) {
        return false
      }
    } catch (error) {}
    try {
      if (existsSync(join(packDir, '.dsh-remote.json'))) return true
    } catch (error) {}
    try {
      const raw = 读表情设置()
      const pid = String(packId || 取文件名(packDir) || '').trim()
      if (!pid) return false
      const subs = Array.isArray(raw && raw.remoteSubs) ? raw.remoteSubs : []
      return subs.some((s) => s && String(s.id || '').trim() === pid)
    } catch (error) {
      return false
    }
  }

  const 表情包展示名 = (packId) => {
    const id = String(packId || '').trim()
    if (!id) return '我的收藏'
    if (id === 'dsh-meme-user') return '我的收藏'
    const hit = 已知表情图库列表.find((p) => p && p.id === id)
    return (hit && hit.name) || id
  }

  const 刷表情表 = async () => {
    try {
      let origin = ''
      try {
        origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '').replace(/\/$/, '')
      } catch (error) {}
      const o = 本地扫描全量表情图库()
      const 配置 = 读配置()
      已知表情图库列表 = Array.isArray(o && o.packs)
        ? o.packs.map((p) => {
          const pid = String((p && p.id) || '').trim()
          const pDir = pid ? (existsSync(join(自管表情库目录, pid)) ? join(自管表情库目录, pid) : join(目录, 'meme-packs', pid)) : ''
          const writable = typeof (p && p.writable) === 'boolean'
            ? p.writable
            : Boolean(pid && pDir && existsSync(pDir) && !判断易失包(pDir, pid))
          return {
            id: pid,
            name: String((p && (p.name || p.title)) || '').trim(),
            count: Math.max(0, Math.floor(Number(p && p.count) || 0)),
            writable,
          }
        }).filter((p) => p.id)
        : []
      const 原行 = Array.isArray(o && o.memes) ? o.memes : []
      const 全局启用 = 读启用表情包Id()
      const 全引用 = collectAllReferencedMemePackIds(全局启用, 配置.人设列表)
      const 过滤 = filterEnabledMemes(原行, 全引用)
      const 行 = 过滤.entries
      const 原始表 = 行
        .filter((m) => m && m.url && m.caption)
        .map((m) => {
          const p = String(m.path || '')
          const pid = String(m.packId || (p.includes('/') ? p.split('/')[0] : ''))
          const 条 = {
            caption: String(m.caption),
            tag: String(m.tag || ''),
            key: String(m.keywords || ''),
            path: p,
            packId: pid,
            hash: 计算表情内容哈希(m, pid),
            url: /^https?:/i.test(m.url) ? m.url : (origin ? origin + m.url : m.url),
          }
          const 本地图 = 解析表情本地路径(pid, p)
          条.localPath = String(m.localPath || 本地图 || '')
          const 缓存指纹 = 本地图 ? 读取缓存视觉指纹(本地图) : null
          if (缓存指纹) {
            条.dhash = 缓存指纹.dhash
            条.ahash = 缓存指纹.ahash
          }
          return 条
        })
      // 底座保留每包原始条目，不在这一步跨包合并，留给按人设切片后再去重。
      原始全量表情表 = 原始表
      const isolateStolen = 配置.人设独立记忆 !== false
      const 有效偷库 = 清理失效偷图条目(读偷图库(), { blockMissing: true }).store
      表情表 = filterMemesForPersona(原始全量表情表, {
        persona: null,
        defaultPersonaId: 配置.默认人设,
        globalEnabledPackIds: 全局启用,
        stolenItems: 有效偷库.items,
        isolateStolen,
      })
      表情底座版本 += 1
      人设表情表缓存.clear()
      表情表时间 = Date.now()
      表情表错误 = ''
      if (表情表.length !== 上次表情数) {
        上次表情数 = 表情表.length
        const 过滤注 = 过滤.filtered ? `（按已启用图库过滤，全库 ${过滤.totalCount} 张）` : ''
        const 去重数 = Math.max(0, 原始全量表情表.length - 表情表.length)
        const 去重注 = 去重数 > 0 ? `（跨包合并 ${去重数} 组同图副本）` : ''
        记账(`表情库就绪：${表情表.length} 张${去重注}${过滤注}`)
      }
    } catch (error) {
      表情表错误 = String((error && error.message) || error)
    }
  }

  /**
   * 取某会话 / 人设专属的表情表上下文：
   * - agy 虚拟会话键经 agyPersonaByVKey 直接映射到人设；
   * - 缓存键包含 personaId / 专属图库 / 默认人设 / 隔离开关 / 全局图库 / 底座版本。
   */
  const 取人设表情上下文 = (键, 配置 = 读配置()) => {
    const 人设态 = 键 ? 取会话人设信息(键, 配置) : { persona: null, bucketId: '' }
    const persona = 人设态.persona || null
    const defaultPersonaId = (配置 && 配置.默认人设) || ''
    const isolateStolen = !(配置 && 配置.人设独立记忆 === false)
    const 全局启用 = 读启用表情包Id()
    const 专属包 = persona && Array.isArray(persona.memePackIds) ? persona.memePackIds : []
    const cacheKey = JSON.stringify({
      personaId: persona ? persona.id || '' : '',
      memePackIds: 专属包,
      defaultPersonaId,
      isolateStolen,
      globalPacks: 全局启用 || [],
      版本: 表情底座版本,
    })
    let catalog = 人设表情表缓存.get(cacheKey)
    if (!catalog) {
      catalog = filterMemesForPersona(原始全量表情表, {
        persona,
        defaultPersonaId,
        globalEnabledPackIds: 全局启用,
        stolenItems: 读偷图库().items,
        isolateStolen,
      })
      人设表情表缓存.set(cacheKey, catalog)
    }
    return {
      ...人设态,
      persona,
      catalog,
    }
  }

  const 取会话表情表 = (键, 配置 = 读配置()) => 取人设表情上下文(键, 配置).catalog

  // 偷图入口：直接写微信桥自管图库目录与独立 index.db，不再调用 /dsh-memes-api。
  const 偷表情进图库 = async (path, meta, { targetPackId = '' } = {}) => {
    try {
      const buf = readFileSync(path)
      if (!buf.length || buf.length > 8 * 1024 * 1024) {
        return { ok: false, 说: '这张图超过 8MB（或为空），收不下' }
      }
      const fileName = 取文件名(path)
      const wantedPack = String(targetPackId || '').trim() || 'dsh-meme-user'
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(wantedPack)) {
        return { ok: false, 说: '目标图库 ID 不合法' }
      }
      const extMatch = /(\.[A-Za-z0-9]+)$/.exec(fileName)
      const ext = extMatch ? extMatch[1].toLowerCase() : ''
      if (!['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext)) {
        return { ok: false, 说: '仅支持 jpg/png/gif/webp 图片' }
      }
      const tagRaw = String((meta && meta.tag) || 'wechat').trim().toLowerCase()
      const tag = /^[a-z0-9_-]+$/.test(tagRaw) ? tagRaw : 'wechat'
      const name = `${Date.now()}_${Math.floor(Math.random() * 1000)}${ext}`
      const relPath = `memes/${tag}/${name}`
      const packRoot = join(自管表情库目录, wantedPack)
      mkdirSync(join(packRoot, 'memes', tag), { recursive: true })
      const mfPath = join(packRoot, 'manifest.json')
      if (!existsSync(mfPath)) {
        const packName = wantedPack === 'dsh-meme-user' ? '我的收藏' : wantedPack
        writeFileSync(
          mfPath,
          JSON.stringify({ id: wantedPack, name: packName, version: '1.0.0', createdAt: Date.now() }, null, 2),
          'utf8',
        )
      }
      writeFileSync(join(packRoot, 'memes', tag, name), buf)
      const nowTs = Date.now()
      const caption = String((meta && meta.caption) || '')
      const keywords = String((meta && meta.keywords) || '')
      const ocrText = String((meta && (meta.ocrText != null ? meta.ocrText : meta.ocr_text)) || '')
      const source = String((meta && meta.source) || 'steal')
      let db = null
      try {
        db = new DatabaseSync(join(packRoot, 'index.db'))
        确保本地memes表结构(db)
        db.exec('BEGIN')
        try {
          db.prepare(
            'INSERT OR REPLACE INTO memes (path, tag, file_name, caption, keywords, mtime, captioned_at, ocr_text, source, updated_at, quality_flag) '
            + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          ).run(relPath, tag, name, caption, keywords, nowTs, nowTs, ocrText, source, nowTs, '')
          db.exec('COMMIT')
        } catch (error) {
          try { db.exec('ROLLBACK') } catch (e) {}
          throw error
        }
      } finally {
        try { if (db) db.close() } catch (error) {}
      }
      const 展示名 = 表情包展示名(wantedPack)
      return {
        ok: true,
        packId: wantedPack,
        relPath,
        memePath: `${wantedPack}/${relPath}`,
        url: normalizeMemeWorkbenchUrl(wantedPack, relPath),
        说: `已收进「${展示名}」图库：[${tag}] ${caption || fileName}`,
      }
    } catch (error) {
      return { ok: false, 说: `写图库失败：${String((error && error.message) || error).slice(0, 120)}` }
    }
  }

  /** 从自管图库删除指定路径图片并同步清理 index.db；未迁移时允许兜底旧非易失包。 */
  const 删除图库表情 = async (relPathOrMemePath, packIdHint = '') => {
    let raw = String(relPathOrMemePath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
    if (raw.startsWith('dsh-memes/')) raw = raw.slice('dsh-memes/'.length)
    let pid = ''
    let rel = ''
    if (raw) {
      const slash = raw.indexOf('/')
      if (slash > 0) {
        const first = raw.slice(0, slash)
        if (first !== 'memes' && first !== 'dsh-meme-user') {
          pid = first
          rel = raw.slice(slash + 1)
        } else if (first === 'dsh-meme-user') {
          pid = 'dsh-meme-user'
          rel = raw.slice(slash + 1)
        } else {
          rel = raw
        }
      } else {
        rel = raw
      }
    }
    if (!pid) pid = String(packIdHint || '').trim() || 'dsh-meme-user'
    rel = rel.replace(/^\/+/, '')
    if (!rel) return { ok: false, 说: '缺少图库路径' }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(pid)) return { ok: false, 说: '图库 ID 不合法' }
    if (rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return { ok: false, 说: '图库路径不合法' }
    try {
      const selfRoot = join(自管表情库目录, pid)
      let packRootRaw = selfRoot
      if (!existsSync(selfRoot) && !自管库已初始化()) {
        const legacyDir = 找本地图库目录(pid)
        if (legacyDir && !判断易失包(legacyDir, pid)) packRootRaw = legacyDir
      }
      const packRoot = resolve(packRootRaw)
      const 目标文件 = resolve(join(packRoot, rel))
      if (目标文件 === packRoot || !目标文件.startsWith(packRoot + sep)) {
        return { ok: false, 说: '图库路径不合法' }
      }
      if (!existsSync(packRoot) && !existsSync(join(packRoot, 'index.db'))) {
        return { ok: false, 说: '目标图库目录不存在' }
      }
      try {
        unlinkSync(目标文件)
      } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error
      }
      const dbPath = join(packRoot, 'index.db')
      if (existsSync(dbPath)) {
        let db = null
        try {
          db = new DatabaseSync(dbPath)
          确保本地memes表结构(db)
          db.prepare('DELETE FROM memes WHERE path = ?').run(rel)
        } finally {
          try { if (db) db.close() } catch (error) {}
        }
      }
      return { ok: true }
    } catch (error) {
      return { ok: false, 说: `删除图库失败：${String((error && error.message) || error).slice(0, 120)}` }
    }
  }

  /** 原地更新图库条目元数据（直写自管 index.db，兼容扩展列）。 */
  const 更新图库表情元数据 = async (packId, relPath, opts = {}) => {
    const { tag, caption, keywords, ocrText, ocr_text, qualityFlag, quality_flag, source } = opts || {}
    const pid = String(packId || '').trim() || 'dsh-meme-user'
    const rel = String(relPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
    if (!rel || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(pid)) return { ok: false }
    if (rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return { ok: false }
    try {
      const selfRoot = join(自管表情库目录, pid)
      let packRoot = selfRoot
      if (!existsSync(selfRoot) && !自管库已初始化()) {
        const legacyDir = 找本地图库目录(pid)
        if (legacyDir && !判断易失包(legacyDir, pid)) packRoot = legacyDir
      }
      const dbPath = join(packRoot, 'index.db')
      if (!existsSync(dbPath)) return { ok: false }
      let db = null
      try {
        db = new DatabaseSync(dbPath)
        确保本地memes表结构(db)
        const now = Date.now()
        const sets = ['tag = ?', 'caption = ?', 'keywords = ?', 'captioned_at = ?', 'updated_at = ?']
        const vals = [String(tag || 'wechat'), String(caption || ''), String(keywords || ''), now, now]
        if (ocrText != null || ocr_text != null) {
          sets.push('ocr_text = ?')
          vals.push(String(ocrText != null ? ocrText : ocr_text))
        }
        if (qualityFlag != null || quality_flag != null) {
          sets.push('quality_flag = ?')
          vals.push(String(qualityFlag != null ? qualityFlag : quality_flag))
        }
        if (source != null) {
          sets.push('source = ?')
          vals.push(String(source))
        }
        vals.push(rel)
        db.prepare(`UPDATE memes SET ${sets.join(', ')} WHERE path = ?`).run(...vals)
      } finally {
        try { if (db) db.close() } catch (error) {}
      }
      return { ok: true }
    } catch (error) {
      return { ok: false }
    }
  }

  /** 偷图入库后后台纯文本精炼：把看图长描述凝炼成 6~14 字梗名 + 13 情绪桶 + 搜索关键词。 */
  const 异步精炼偷图元数据 = async ({
    md5 = '',
    packId = '',
    relPath = '',
    handle = '',
    description = '',
    fallbackMeta = {},
    keepExplicitCaption = false,
    keepExplicitTag = false,
  } = {}) => {
    const desc = sanitizeMemeText(description, 240)
    if (!desc || desc.length < 4) return
    const sys = '你是微信表情包整理助手，把看图描述精炼为JSON，只输出JSON不要任何解释。'
    const usr =
      `看图描述：${desc}\n`
      + '请输出：{"tag":"只能选 angry/happy/sad/shy/confused/surprised/speechless/sleep/work/like/see/meow/daily 之一",'
      + '"caption":"6~14字精炼中文梗名或情绪标题（不要写画面中/图中/无文字等套话）",'
      + '"keywords":"3~5个中文搜索词空格分隔"}'
    const r = await 调轻量画像模型(sys, usr, { maxTokens: 200, timeoutMs: 15000 })
    if (!r || !r.ok || !r.文) return
    const parsed = parseRefinedStickerMeta(r.文, {
      fallbackCaption: fallbackMeta.caption,
      fallbackTag: fallbackMeta.tag,
    })
    if (!parsed) return
    const finalTag = keepExplicitTag && fallbackMeta.tag ? fallbackMeta.tag : parsed.tag
    const finalCaption = keepExplicitCaption && fallbackMeta.caption ? fallbackMeta.caption : parsed.caption
    const finalKeywords = parsed.keywords || fallbackMeta.keywords || ''
    if (finalTag === fallbackMeta.tag && finalCaption === fallbackMeta.caption) return

    const upd = await 更新图库表情元数据(packId, relPath, {
      tag: finalTag,
      caption: finalCaption,
      keywords: finalKeywords,
    })
    if (!upd || !upd.ok) return

    const curStore = 读偷图库()
    const hit = md5 ? findStolenByMd5(curStore, md5, packId) : null
    if (hit) {
      const nextStore = upsertStolenSticker(curStore, {
        md5: hit.md5,
        packId,
        relPath,
        memePath: hit.memePath,
        caption: finalCaption,
        tag: finalTag,
      })
      写偷图库(nextStore)
    }
    人设表情表缓存.clear()
    void 刷表情表()
    记账(`[偷图精炼] #${handle || '?'} → [${finalTag}]「${finalCaption}」`)
  }

  /** 把看图描述精炼成 { tag, caption, keywords }；模型不可用/解析失败时回退 fallbackMeta。 */
  const 精炼贴纸元数据 = async (description, fallbackMeta = {}, opts = {}) => {
    const desc = sanitizeMemeText(description, 240)
    const fb = {
      tag: sanitizeMemeTag(fallbackMeta && fallbackMeta.tag),
      caption: sanitizeMemeText(fallbackMeta && fallbackMeta.caption, 40),
      keywords: sanitizeMemeText(fallbackMeta && fallbackMeta.keywords, 120),
    }
    if (!desc || desc.length < 2) return fb
    const sys = '你是微信表情包整理助手，把看图描述精炼为JSON，只输出JSON不要任何解释。'
    const usr =
      `看图描述：${desc}\n`
      + '请输出：{"tag":"只能选 angry/happy/sad/shy/confused/surprised/speechless/sleep/work/like/see/meow/daily 之一",'
      + '"caption":"6~14字精炼中文梗名或情绪标题（不要写画面中/图中/无文字等套话）",'
      + '"keywords":"3~5个中文搜索词空格分隔"}'
    try {
      const r = await 调轻量画像模型(sys, usr, {
        maxTokens: Number(opts && opts.maxTokens) || 200,
        timeoutMs: Number(opts && opts.timeoutMs) || 15000,
      })
      if (!r || !r.ok || !r.文) return fb
      const parsed = parseRefinedStickerMeta(r.文, {
        fallbackCaption: fb.caption,
        fallbackTag: fb.tag,
      })
      if (!parsed) return fb
      return {
        tag: (opts && opts.keepExplicitTag && fb.tag) ? fb.tag : parsed.tag,
        caption: (opts && opts.keepExplicitCaption && fb.caption) ? fb.caption : parsed.caption,
        keywords: parsed.keywords || fb.keywords || '',
      }
    } catch (error) {
      return fb
    }
  }

  /** 读取本地图库 index.db 的全部行（用于批量补标 / 未打标统计）。 */
  const 读图库索引行 = (packId) => {
    const pid = String(packId || '').trim() || 'dsh-meme-user'
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(pid)) return { ok: false, rows: [], 说: '图库 ID 不合法' }
    const selfRoot = join(自管表情库目录, pid)
    let packRoot = selfRoot
    if (!existsSync(packRoot) && !自管库已初始化()) {
      const legacyDir = 找本地图库目录(pid)
      if (legacyDir && !判断易失包(legacyDir, pid)) packRoot = legacyDir
    }
    if (!existsSync(packRoot)) return { ok: false, rows: [], 说: '目标图库目录不存在' }
    if (判断易失包(packRoot, pid)) return { ok: false, rows: [], 说: '易失图库不支持就地补标' }
    const dbPath = join(packRoot, 'index.db')
    if (!existsSync(dbPath)) return { ok: false, rows: [], 说: '图库索引不存在' }
    let db = null
    try {
      db = new DatabaseSync(dbPath)
      确保本地memes表结构(db)
      const rows = db.prepare('SELECT path, caption, keywords, captioned_at, tag FROM memes').all()
      return { ok: true, rows: Array.isArray(rows) ? rows : [], packRoot, 说: '' }
    } catch (error) {
      return { ok: false, rows: [], 说: `读取图库索引失败：${String((error && error.message) || error).slice(0, 120)}` }
    } finally {
      try { if (db) db.close() } catch (error) {}
    }
  }

  // ---------- 偷图轻索引（wechat-stolen-stickers.json）：MD5 去重 / 热度追踪 / 反杀统计 ----------
  const 读偷图库 = () => {
    try {
      if (!existsSync(偷图索引文件)) return normalizeStolenStickerStore(null)
      const raw = JSON.parse(readFileSync(偷图索引文件, 'utf8'))
      return normalizeStolenStickerStore(raw)
    } catch (error) {
      return normalizeStolenStickerStore(null)
    }
  }
  // 客串 AI 姐妹参考立绘库（persona-refs/cast.json）：常规 adult + Q 版 chibi 双版本
  const 读客串参考图库 = () => {
    try {
      if (!existsSync(客串立绘索引文件)) return []
      const raw = JSON.parse(String(readFileSync(客串立绘索引文件, 'utf8')).replace(/^\uFEFF/, ''))
      return normalizeDrawCastList(raw)
    } catch (error) {
      return []
    }
  }
  const 写偷图库 = (store) => {
    try {
      const 规 = normalizeStolenStickerStore(store)
      atomicWriteJsonSync(偷图索引文件, 规, { spaces: 2 })
      人设表情表缓存.clear()
    } catch (error) {
      记账(`偷图索引落盘失败：${String((error && error.message) || error)}`)
    }
  }
  /** 扫描偷图轻索引：自动剔除磁盘物理文件已被删除（如在 dsh-meme 面板手动删图）的幽灵条目，并同步拉黑 MD5。 */
  const 清理失效偷图条目 = (store = 读偷图库(), { blockMissing = true } = {}) => {
    const s = normalizeStolenStickerStore(store)
    if (!s.items.length) return { store: s, pruned: 0 }
    let next = s
    let pruned = 0
    for (const item of s.items) {
      const pid = String(item.packId || 'dsh-meme-user').trim() || 'dsh-meme-user'
      const rel = String(item.relPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '')
      if (!rel || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(pid)) continue
      const packDir = 找本地图库目录(pid)
      if (!packDir) continue
      const filePath = 解析表情本地路径(pid, `${pid}/${rel}`) || 解析表情本地路径(pid, rel) || join(packDir, rel)
      if (existsSync(filePath)) continue
      const r = removeStolenSticker(next, { md5: item.md5, packId: pid, relPath: rel, memePath: item.memePath })
      next = r.store
      if (blockMissing && (item.md5 || item.sha1 || (item.dhash && item.ahash))) {
        next = addBlockedSticker(next, {
          md5: item.md5,
          sha1: item.sha1,
          dhash: item.dhash,
          ahash: item.ahash,
          caption: item.caption || '',
        })
      }
      pruned += 1
    }
    if (pruned > 0) {
      写偷图库(next)
      人设表情表缓存.clear()
      记账(`[偷图同步] 已自动清理 ${pruned} 条磁盘已删幽灵记录${blockMissing ? '并拉黑 MD5' : ''}`)
    }
    return { store: next, pruned }
  }
  const 算文件Md5 = (filePath) => {
    try {
      return createHash('md5').update(readFileSync(filePath)).digest('hex')
    } catch (error) {
      return ''
    }
  }
  const 记录反杀命中 = (聊天, 命中描述们 = [], 命中路径们 = []) => {
    try {
      const 列表 = Array.isArray(命中描述们) ? 命中描述们 : []
      const 路径列 = Array.isArray(命中路径们) ? 命中路径们 : []
      if (!列表.length && !路径列.length) return
      let 库 = 读偷图库()
      if (!库.items.length) return
      let 变 = false
      for (let i = 0; i < Math.max(列表.length, 路径列.length); i++) {
        const r = bumpStolenUseCount(库, { caption: 列表[i] || '', path: 路径列[i] || '' })
        if (r.hit) {
          库 = r.store
          变 = true
          记账(`[偷图反杀] ${聊天 || '?'} 命中收藏「${掐短(r.hit.caption, 24)}」（来自 ${r.hit.fromChat || '未知'}，累计反杀 ${r.hit.useCount} 次）`)
        }
      }
      if (变) 写偷图库(库)
    } catch (error) {}
  }


  // 二级模糊匹配统一放在 host_logic.fuzzyMatchMemeCaption：
  // 先全等 / 子串，失配再按「字重合度 + 最长公共子串」评分，阈值防乱配错图。
  // 支持传入 avoidKeys（当前聊天近期发过的图）与 rng，实现自动轮换冷却防重。
  const 找表情 = (描述, 选项 = {}) => {
    const 表 = 选项 && Array.isArray(选项.catalog)
      ? 选项.catalog
      : (选项 && 选项.sessionKey ? 取会话表情表(选项.sessionKey) : 表情表)
    return fuzzyMatchMemeCaption(描述, 表, 选项)
  }

  // 宿主表情库是唯一出口：wx_say、turn/end 兜底、/send 手动发微信都走这里。
  // 命中就把真实图片地址塞进队列的 images，正文里不再留 [表情: 描述]；
  // 未命中的标记一律剥掉（stripUnmatched），只把描述词记进日志，绝不把标记原文发进微信。
  const 摘表情标记 = (text, 选项 = {}) => {
    const 文本 = String(text || '')
    if (!表情开关()) return { 文本: 文本.trim(), 图: [], 丢弃: [], 命中: [], 命中路径: [] }
    const 命中 = []
    const 命中路径 = []
    const 额外避重 = new Set(Array.isArray(选项 && 选项.avoidKeys) ? 选项.avoidKeys : [])
    const 找选项基础 = { rng: 选项 && 选项.rng }
    if (选项 && Array.isArray(选项.catalog)) 找选项基础.catalog = 选项.catalog
    else if (选项 && 选项.sessionKey) 找选项基础.sessionKey = 选项.sessionKey
    const 结果 = extractMemeTags(文本, (描述) => {
      const 命 = 找表情(描述, { ...找选项基础, avoidKeys: [...额外避重] })
      if (!命) return ''
      记账(`表情标记 → ${命.caption}`)
      if (命.url) 额外避重.add(命.url)
      if (命.path) 额外避重.add(命.path)
      if (命.hash) 额外避重.add(`hash:${命.hash}`)
      if (!命中.length) {
        命中.push(命.caption)
        if (命.path) 命中路径.push(命.path)
      }
      const 本地图 = 解析表情本地路径(命.packId, 命.path)
      return 本地图 || 命.url
    }, { stripUnmatched: true })
    const 丢弃 = Array.isArray(结果.unmatched) ? 结果.unmatched : []
    for (const 描述 of 丢弃) 记账(`表情标记丢弃：${掐短(描述, 30)}`)
    return { 文本: 结果.text, 图: 结果.images, 丢弃, 命中, 命中路径 }
  }

  try {
    void 刷表情表()
    const 表情定时 = setInterval(() => {
      void 刷表情表()
    }, 5 * 60 * 1000)
    if (typeof 表情定时.unref === 'function') 表情定时.unref()
    ctx.effect(
      () => () => {
        try {
          clearInterval(表情定时)
        } catch (error) {}
      },
      'wechat-bridge: 表情库定时刷新',
    )
  } catch (error) {
    记账('表情库定时刷新挂不上：' + String((error && error.message) || error))
  }

  // ---------- 出站队列（DSH → 微信）----------
  //
  // #2 可靠队列：出站消息带 TTL / attempt / maxRetry / groupId，
  // 进程重启后从 ~/.dsh/wechat-bridge-outbox.json 恢复未过期的那部分。

  const 贴纸引用表 = new Map()
  const 贴纸引用上限 = 400
  const 贴纸会话键 = (聊天, 聊天id = '') => String(
    聊天id || resolveChatId(聊天, '', 聊天码) || 聊天 || '',
  ).trim()
  const 贴纸表键 = (会话键, handle) => `${会话键}|${handle}`

  // 偷图防刷屏：同一聊天 60 秒内最多成功入库 1 张；另用 in-flight 集合挡住并发。
  const 贴纸入库上次 = new Map()
  const 贴纸入库中 = new Set()
  const 贴纸入库冷却毫秒 = 60_000
  const 贴纸入库表上限 = 200

  const 安全贴纸路径 = (raw, { allowImages = false } = {}) => {
    const p = String(raw == null ? '' : raw).trim()
    if (!p) return ''
    try {
      if (!existsSync(p)) return ''
      const real = realpathSync(p)
      const 允许目录 = allowImages ? [贴纸目录, 入站图目录] : [贴纸目录]
      if (!isStickerPathAllowed(real, 允许目录)) return ''
      const st = statSync(real)
      if (!st.isFile() || st.size <= 0 || st.size > 8 * 1024 * 1024) return ''
      return real
    } catch (error) {
      return ''
    }
  }

  /** 登记一条入站表情包（含静态梗图）；同一聊天同一短号覆盖更新，旧记录挪到队尾。 */
  const 记贴纸引用 = (聊天, 聊天id, refs, 附加 = {}) => {
    const 会话键 = 贴纸会话键(聊天, 聊天id)
    if (!会话键) return 0
    const 允许静态 = 读配置().静态梗图可偷 !== false
    let n = 0
    for (const item of Array.isArray(refs) ? refs : []) {
      const handle = normalizeStickerHandle(item && item.handle)
      const 是静态 = item && item.kind === 'image'
      const path = 安全贴纸路径(item && item.path, { allowImages: 允许静态 || 是静态 })
      if (!handle || !path) continue
      const key = 贴纸表键(会话键, handle)
      const 旧 = 贴纸引用表.get(key)
      贴纸引用表.delete(key)
      const cap = String(
        (item && item.caption != null && item.caption !== '')
          ? item.caption
          : (附加.caption || (旧 && 旧.caption) || ''),
      ).slice(0, 200)
      const md5 = String((item && item.md5) || (旧 && 旧.md5) || '').trim().toLowerCase()
      const sender = String((item && item.sender) || 附加.sender || (旧 && 旧.sender) || '').trim()
      贴纸引用表.set(key, {
        handle,
        path,
        md5,
        kind: 是静态 ? 'image' : ((旧 && 旧.kind) || 'sticker'),
        sender,
        at: Date.now(),
        chat: String(聊天 || ''),
        chatId: String(聊天id || ''),
        caption: cap,
      })
      n += 1
    }
    while (贴纸引用表.size > 贴纸引用上限) {
      const 最旧 = 贴纸引用表.keys().next().value
      if (!最旧) break
      贴纸引用表.delete(最旧)
    }
    return n
  }

  let 偷图全局串行链 = Promise.resolve()
  const 排队执行偷图 = (fn) => {
    const 跑 = 偷图全局串行链.then(fn, fn)
    偷图全局串行链 = 跑.catch(() => {})
    return 跑
  }

  /** 统一偷图核心：模式检查 + MD5 强去重 + 每日上限 + 冷却 + 精炼短标题 + 写库与轻索引。 */
  const 执行偷表情 = ({
    聊天,
    聊天id = '',
    handle,
    path: 显式路径 = '',
    md5: 显式Md5 = '',
    caption = '',
    tag = '',
    keywords = '',
    description = '',
    sender = '',
    source = 'manual',
    ignoreCooldown = false,
    personaId = '',
    personaName = '',
    bypassAudit = false,
    isOwnerSender = false,
  } = {}) => 排队执行偷图(async () => {
    const 配置 = 读配置()
    const curPid = sanitizePersonaId(personaId || '')
    const curPersonaName = String(personaName || '').trim().slice(0, 24)
    const 当前人设 = curPid && Array.isArray(配置.人设列表)
      ? (配置.人设列表.find((p) => p && p.id === curPid) || null)
      : null
    // 未配置专属偷图包时稳定落「我的收藏」，避免被面板临时切换的激活包带偏。
    const targetPackId = (当前人设 && 当前人设.stealPackId) || 'dsh-meme-user'
    const isolateStolen = 配置.人设独立记忆 !== false
    const 模式 = String(配置.偷图模式 || 'auto')
    if (模式 === 'off') {
      return { ok: false, reason: 'disabled', 说: '主人当前关闭了偷表情包功能' }
    }
    if (source === 'auto' && 模式 !== 'auto') {
      return { ok: false, reason: 'auto_disabled', 说: '当前仅允许主动偷图' }
    }
    const 允许静态 = 配置.静态梗图可偷 !== false
    const 路径 = 安全贴纸路径(显式路径, { allowImages: 允许静态 })
    if (!路径) {
      return { ok: false, reason: 'bad_path', 说: '这条表情包的本地文件已不在允许目录里，不能收藏' }
    }
    const md5 = String(显式Md5 || '').trim().toLowerCase() || 算文件Md5(路径)
    const sha1 = 算文件Sha1(路径)
    const 偷库 = 读偷图库()
    const 查重 = await 检查表情包重复与拉黑({
      filePath: 路径,
      md5,
      sha1,
      targetPackId,
      persona: 当前人设,
      配置,
      checkBlocked: true,
      checkPending: true,
      checkEnabledPacks: true,
    })
    const 入参指纹 = (查重 && 查重.fp) || { md5, sha1, dhash: '', ahash: '' }
    const 指纹md5 = String(入参指纹.md5 || md5 || '').trim().toLowerCase()
    const 指纹sha1 = String(入参指纹.sha1 || sha1 || '').trim().toLowerCase()
    const 指纹dhash = normalizeVisualHashHex(入参指纹.dhash)
    const 指纹ahash = normalizeVisualHashHex(入参指纹.ahash)
    if (查重 && 查重.blocked) {
      return {
        ok: false,
        blocked: true,
        duplicate: false,
        reason: 'blocked',
        fp: 入参指纹,
        说: 查重.说 || '主人之前删过并拉黑了这张图，不能再偷',
      }
    }
    if (查重 && 查重.duplicate) {
      if (查重.scope === 'pending') {
        return {
          ok: true,
          duplicate: true,
          pending: true,
          entry: 查重.entry,
          matchType: 查重.matchType,
          fp: 入参指纹,
          说: '这张（或同款图）已在待审池里啦，无需重复收录',
        }
      }
      if (查重.scope === 'stolen_target' && 查重.entry) {
        const 已有 = 查重.entry
        const 已有归属 = Array.isArray(已有.personaIds) ? 已有.personaIds : []
        const 默认归属 = sanitizePersonaId(配置.默认人设)
        const 有效归属 = 已有归属.length ? 已有归属 : (默认归属 ? [默认归属] : [])
        const 已拥有 = !isolateStolen || !curPid || 有效归属.includes(curPid)
        if (!已拥有) {
          const 合并库 = upsertStolenSticker(偷库, {
            md5: 已有.md5 || 指纹md5,
            sha1: 已有.sha1 || 指纹sha1,
            dhash: 已有.dhash || 指纹dhash,
            ahash: 已有.ahash || 指纹ahash,
            packId: 已有.packId || targetPackId,
            relPath: 已有.relPath,
            memePath: 已有.memePath,
            personaId: curPid,
            personaIds: [...有效归属, curPid],
            personaName: curPersonaName,
          })
          写偷图库(合并库)
          人设表情表缓存.clear()
          const 新条 = (指纹md5 && findStolenByMd5(合并库, 指纹md5, targetPackId)) || 合并库.items.find((x) => x && x.md5 === (已有.md5 || 指纹md5)) || 已有
          return {
            ok: true,
            duplicate: false,
            scope: 'stolen_target',
            matchType: 查重.matchType,
            fp: 入参指纹,
            entry: 新条,
            说: `已收录到「${curPersonaName || '当前人设'}」的表情收藏`,
          }
        }
        return {
          ok: true,
          duplicate: true,
          scope: 'stolen_target',
          matchType: 查重.matchType,
          fp: 入参指纹,
          entry: 已有,
          说: `这张早就在「${表情包展示名(targetPackId)}」里啦：${已有.caption || 已有.handle || '已收藏'}`,
        }
      }
      const 命中条 = 查重.entry || {}
      return {
        ok: true,
        duplicate: true,
        scope: 查重.scope,
        matchType: 查重.matchType,
        fp: 入参指纹,
        entry: 命中条,
        说: `图库里已经有这张啦：${命中条.caption || 命中条.key || 命中条.keywords || '已入库'}`,
      }
    }
    // AI 后端硬质检门控：主人主动操作 / 显式 bypass 放行，其余来源都过一道偏好质检。
    if (!bypassAudit && !isOwnerSender && description) {
      if (配置.视觉走宿主账号 !== false) {
        try {
          const { system: 审sys, user: 审usr } = buildStealAuditPrompt({
            description,
            caption,
            stealPreference: (当前人设 && 当前人设.stealPreference) || '',
            personaName: curPersonaName,
          })
          const 审r = await 调轻量画像模型(审sys, 审usr, { maxTokens: 160, timeoutMs: 12000 })
          if (审r && 审r.ok && 审r.文) {
            const parsed = parseStealAuditResult(审r.文)
            if (parsed && parsed.pass === false) {
              记账(`[偷图质检拦截] #${handle || '?'}：${parsed.reason || '不符合偷图偏好'}`)
              return {
                ok: false,
                reason: 'steal_rejected',
                说: `未通过质检（${parsed.reason || '不符合偷图偏好'}）`,
              }
            }
          }
        } catch (error) {}
      }
    }
    const 日上限 = Number(配置.偷图每日上限)
    if (Number.isFinite(日上限) && 日上限 > 0) {
      const 今日 = countStolenToday(偷库)
      if (今日 >= 日上限) {
        return {
          ok: false,
          reason: 'daily_limit',
          说: `今天已经偷满 ${日上限} 张啦，明天再继续收图`,
        }
      }
    }

    const 入库键 = 贴纸会话键(聊天, 聊天id) || 'global'
    const 判 = ignoreCooldown
      ? { allowed: true, waitMs: 0 }
      : shouldAllowStickerLearn(贴纸入库上次.get(入库键), Date.now(), 贴纸入库冷却毫秒)
    const 忙 = 贴纸入库中.has(入库键)
    if (!判.allowed || 忙) {
      const 秒 = Math.max(1, Math.ceil((判.waitMs || 贴纸入库冷却毫秒) / 1000))
      const 原因 = 忙 ? '上一张还在入库' : `图库刚收过一张，${秒} 秒后再偷`
      return { ok: false, reason: 'cooldown', 说: 原因 }
    }

    贴纸入库中.add(入库键)
    try {
      const 精炼标题 = String(caption || '').trim() || refineStolenCaption(description, handle)
      const 元 = buildStickerLearnMeta({
        caption: 精炼标题,
        tag,
        keywords,
        description,
        handle,
      })
      // 待审池模式：只精炼 + 暂存，不写正式图库 / 不写 store.items。
      if (配置.偷图需审核 === true && !bypassAudit) {
        const 审元 = await 精炼贴纸元数据(description, 元, { timeoutMs: 15000 })
        const extMatch = /(\.[A-Za-z0-9]+)$/.exec(路径)
        const rawExt = extMatch ? extMatch[1].toLowerCase() : '.jpg'
        const ext = ['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(rawExt) ? rawExt : '.jpg'
        const tempFile = `${指纹md5}${ext}`
        mkdirSync(待审贴纸目录, { recursive: true })
        copyFileSync(路径, join(待审贴纸目录, tempFile))
        const 待审库 = upsertPendingSticker(读偷图库(), {
          md5: 指纹md5,
          sha1: 指纹sha1,
          dhash: 指纹dhash,
          ahash: 指纹ahash,
          handle,
          tempFile,
          packId: targetPackId,
          caption: 审元.caption,
          tag: 审元.tag,
          keywords: 审元.keywords,
          description,
          fromChat: 聊天,
          fromChatId: 聊天id || 聊天码.get(聊天) || '',
          fromSender: sender,
          source,
          personaId: curPid,
          personaName: curPersonaName,
          createdAt: Date.now(),
        })
        写偷图库(待审库)
        记账(`[偷图待审] ${聊天} #${handle || '?'} →「${审元.caption}」`)
        return {
          ok: true,
          pending: true,
          caption: 审元.caption,
          说: `已送入待审池：[${审元.tag}] ${审元.caption}`,
        }
      }
      const 写 = await 偷表情进图库(路径, 元, { targetPackId })
      if (!写.ok) return { ok: false, reason: 'upload_failed', 说: 写.说 }

      贴纸入库上次.delete(入库键)
      贴纸入库上次.set(入库键, Date.now())
      while (贴纸入库上次.size > 贴纸入库表上限) {
        const 最旧 = 贴纸入库上次.keys().next().value
        if (!最旧) break
        贴纸入库上次.delete(最旧)
      }

      const 新库 = upsertStolenSticker(读偷图库(), {
        md5: 指纹md5,
        sha1: 指纹sha1,
        dhash: 指纹dhash,
        ahash: 指纹ahash,
        handle,
        packId: 写.packId || targetPackId,
        memePath: 写.memePath,
        relPath: 写.relPath,
        url: 写.url,
        caption: 元.caption,
        tag: 元.tag,
        fromChat: 聊天,
        fromChatId: 聊天id || 聊天码.get(聊天) || '',
        fromSender: sender,
        source,
        stolenAt: Date.now(),
        personaId: curPid,
        personaName: curPersonaName,
      })
      写偷图库(新库)
      人设表情表缓存.clear()
      void 刷表情表()
      const 方式标 = source === 'auto' ? '热图自动' : (source === 'say' ? '边聊边偷' : '主动偷图')
      记账(`[偷图·${方式标}] ${聊天 || '?'} #${handle || '?'} →「${元.caption}」`)
      const expTag = sanitizeMemeTag(tag, '')
      const hasExplicitTag = Boolean(String(tag || '').trim() && expTag && expTag !== 'wechat')
      const hasExplicitCaption = Boolean(String(caption || '').trim())
      if (description && (!hasExplicitTag || !hasExplicitCaption)) {
        void 异步精炼偷图元数据({
          md5: 指纹md5,
          packId: 写.packId || targetPackId,
          relPath: 写.relPath,
          handle,
          description,
          fallbackMeta: 元,
          keepExplicitCaption: hasExplicitCaption,
          keepExplicitTag: hasExplicitTag,
        }).catch(() => {})
      }
      return { ok: true, duplicate: false, caption: 元.caption, 说: 写.说 }
    } finally {
      贴纸入库中.delete(入库键)
    }
  })

  const 取贴纸引用 = (聊天, 聊天id, rawHandle) => {
    const 会话键 = 贴纸会话键(聊天, 聊天id)
    const handle = normalizeStickerHandle(rawHandle)
    if (!会话键 || !handle) return null
    return 贴纸引用表.get(贴纸表键(会话键, handle)) || null
  }

  // ---------- 收到过的普通图片短引用（仅本聊天内可作 wx_draw 参考图）----------
  // 模型只能看到 [图#xxxxxxxx] 短号；这里不落盘、不暴露路径，且只允许入站图目录与贴纸目录下的真实文件。
  const 参考图引用表 = new Map()
  const 参考图引用上限 = 400
  const 安全参考图路径 = (raw) => {
    const p = String(raw == null ? '' : raw).trim()
    if (!p) return ''
    try {
      if (!existsSync(p)) return ''
      const real = realpathSync(p)
      if (!isStickerPathAllowed(real, [入站图目录, 贴纸目录])) return ''
      const st = statSync(real)
      if (!st.isFile() || st.size <= 0 || st.size > 20 * 1024 * 1024) return ''
      return real
    } catch (error) {
      return ''
    }
  }
  const 记参考图引用 = (聊天, 聊天id, items, 附加 = {}) => {
    const 会话键 = 贴纸会话键(聊天, 聊天id)
    if (!会话键) return 0
    let n = 0
    for (const item of Array.isArray(items) ? items : []) {
      const handle = normalizeStickerHandle(item && item.handle)
      const path = 安全参考图路径(item && item.path)
      if (!handle || !path) continue
      const key = 贴纸表键(会话键, handle)
      const 旧 = 参考图引用表.get(key)
      参考图引用表.delete(key)
      const cap = String(
        (item && item.caption != null && item.caption !== '')
          ? item.caption
          : (附加.caption || (旧 && 旧.caption) || ''),
      ).slice(0, 200)
      const md5 = String((item && item.md5) || (旧 && 旧.md5) || '').trim().toLowerCase()
      const sender = String((item && item.sender) || 附加.sender || (旧 && 旧.sender) || '').trim()
      参考图引用表.set(key, {
        handle,
        path,
        md5,
        kind: 'image',
        sender,
        at: Date.now(),
        chat: String(聊天 || ''),
        chatId: String(聊天id || ''),
        caption: cap,
      })
      n += 1
    }
    while (参考图引用表.size > 参考图引用上限) {
      const 最旧 = 参考图引用表.keys().next().value
      if (!最旧) break
      参考图引用表.delete(最旧)
    }
    return n
  }
  const 取参考图引用 = (聊天, 聊天id, rawHandle) => {
    const 会话键 = 贴纸会话键(聊天, 聊天id)
    const handle = normalizeStickerHandle(rawHandle)
    if (!会话键 || !handle) return null
    const key = 贴纸表键(会话键, handle)
    return 参考图引用表.get(key) || 贴纸引用表.get(key) || null
  }

  /** 出站前把正文里的 [表情包#xxxxxxxx] 换成真图片；未知/过期的短号剥掉并记日志。 */
  const 摘贴纸引用 = (text, 聊天, 聊天id = '') => {
    const 抽 = extractStickerRefs(text, { strip: true })
    const 图 = []
    const 丢弃 = []
    const 允许静态 = 读配置().静态梗图可偷 !== false
    for (const handle of 抽.refs) {
      const 条 = 取贴纸引用(聊天, 聊天id, handle)
      const 安全 = 条 && 安全贴纸路径(条.path, { allowImages: 允许静态 })
      if (安全) {
        if (!图.includes(安全)) 图.push(安全)
      } else {
        丢弃.push(handle)
        记账(`表情包短引用失效（${聊天 || '?'}）：#${handle}`)
      }
    }
    return { 文本: 抽.text, 图, 丢弃 }
  }

  /**
   * 表情包轻推状态：按「chatId 优先，退回聊天名」记。
   * 最多 200 条，写入时把最旧的一条挤掉，防长期运行内存膨胀。
   */
  const 表情轻推表 = new Map()
  const 表情轻推上限 = 200
  const 空表情轻推态 = () => ({ turnsWithoutMeme: 0, turnsSinceNudge: 0, nudged: false })
  const 表情轻推键 = (聊天, 聊天id = '') => String(
    聊天id || resolveChatId(聊天, '', 聊天码) || 聊天 || '',
  ).trim()
  const 读表情轻推态 = (键) => {
    const 旧 = 键 ? 表情轻推表.get(键) : null
    return 旧 ? { ...旧 } : 空表情轻推态()
  }
  const 写表情轻推态 = (键, 态) => {
    if (!键) return
    表情轻推表.delete(键)
    表情轻推表.set(键, { ...空表情轻推态(), ...(态 || {}) })
    while (表情轻推表.size > 表情轻推上限) {
      const 最旧 = 表情轻推表.keys().next().value
      if (最旧 == null) break
      表情轻推表.delete(最旧)
    }
  }
  const 记表情回复结果 = (聊天, 聊天id, 结果) => {
    const 键 = 表情轻推键(聊天, 聊天id)
    if (!键) return
    写表情轻推态(键, recordMemeReply(读表情轻推态(键), 结果))
  }

  /** 每个聊天近期已发表情冷却表（2 小时 / 最近 40 条 + 内容哈希 + 磁盘持久化）：防止重启或跨包同图撞脸。 */
  const 最近表情表 = new Map()
  const 最近表情冷却毫秒 = 2 * 60 * 60 * 1000
  const 最近表情保留条数 = 40
  const 写近期表情冷却文件 = () => {
    try {
      const obj = {}
      const nowMs = Date.now()
      for (const [k, list] of 最近表情表.entries()) {
        const 有效 = (Array.isArray(list) ? list : [])
          .filter((x) => x && (nowMs - Number(x.at || 0)) <= 最近表情冷却毫秒)
          .slice(-最近表情保留条数)
        if (有效.length) obj[k] = 有效
      }
      atomicWriteJsonSync(近期表情冷却文件, { version: 1, chats: obj }, { spaces: 2 })
    } catch (error) {}
  }
  try {
    if (existsSync(近期表情冷却文件)) {
      const raw = JSON.parse(readFileSync(近期表情冷却文件, 'utf8'))
      const chats = raw && typeof raw.chats === 'object' ? raw.chats : {}
      const nowMs = Date.now()
      for (const [k, list] of Object.entries(chats)) {
        if (!k || !Array.isArray(list)) continue
        const 有效 = list
          .filter((x) => x && (nowMs - Number(x.at || 0)) <= 最近表情冷却毫秒)
          .slice(-最近表情保留条数)
        if (有效.length) 最近表情表.set(k, 有效)
      }
    }
  } catch (error) {}
  const 表情Url规范化 = (u) => {
    const raw = String(u || '').trim()
    if (!raw) return ''
    try {
      const parsed = new URL(raw)
      if (/^(127\.0\.0\.1|localhost)$/i.test(parsed.hostname)) {
        return parsed.pathname + parsed.search
      }
    } catch (e) {}
    return raw
  }
  const 取最近表情避重 = (聊天, 聊天id = '', nowMs = Date.now()) => {
    const cid = String(聊天id || '').trim()
    // 已知精确 chatId 时严格按 chatId 隔离，避免两个同名聊天串冷却；未知 chatId 时才按聊天名兜底
    const 键们 = cid ? [表情轻推键(聊天, cid)] : [String(聊天 || '').trim()].filter(Boolean)
    const 出 = []
    const 见过 = new Set()
    for (const 键 of new Set(键们)) {
      const 列表 = 最近表情表.get(键)
      if (!Array.isArray(列表) || !列表.length) continue
      const 有效 = 列表.filter((x) => x && (nowMs - Number(x.at || 0)) <= 最近表情冷却毫秒)
      if (有效.length !== 列表.length) 最近表情表.set(键, 有效)
      for (const item of 有效) {
        if (item.hash && !见过.has(`hash:${item.hash}`)) { 见过.add(`hash:${item.hash}`); 出.push(`hash:${item.hash}`) }
        if (item.url) {
          const nu = 表情Url规范化(item.url)
          if (!见过.has(item.url)) { 见过.add(item.url); 出.push(item.url) }
          const 同图 = nu ? 表情表.find((m) => m && 表情Url规范化(m.url) === nu) : null
          if (同图 && 同图.url && !见过.has(同图.url)) { 见过.add(同图.url); 出.push(同图.url) }
          if (同图 && 同图.hash && !见过.has(`hash:${同图.hash}`)) { 见过.add(`hash:${同图.hash}`); 出.push(`hash:${同图.hash}`) }
        }
        if (item.path && !见过.has(item.path)) { 见过.add(item.path); 出.push(item.path) }
        if (item.caption && !见过.has(`caption:${item.caption}`)) { 见过.add(`caption:${item.caption}`); 出.push(`caption:${item.caption}`) }
      }
    }
    return 出
  }
  const 记最近已发表情 = (聊天, urlsOrPaths = [], 聊天id = '', nowMs = Date.now()) => {
    const 键 = 表情轻推键(聊天, 聊天id)
    if (!键) return
    const 已有 = (最近表情表.get(键) || []).filter((x) => x && (nowMs - Number(x.at || 0)) <= 最近表情冷却毫秒)
    for (const raw of (Array.isArray(urlsOrPaths) ? urlsOrPaths : [urlsOrPaths])) {
      const s = String(raw || '').trim()
      if (!s) continue
      const ns = 表情Url规范化(s)
      const 命中项 = 表情表.find((m) => m && (m.url === s || m.path === s || (ns && 表情Url规范化(m.url) === ns))) || null
      const url = 命中项 ? 命中项.url : s
      const path = 命中项 ? 命中项.path : ''
      const caption = 命中项 ? 命中项.caption : ''
      const hash = (命中项 && 命中项.hash ? String(命中项.hash) : '') || (existsSync(s) ? 算文件Sha1(s) : '')
      const 去重idx = 已有.findIndex((x) => (hash && x.hash === hash) || (url && x.url === url) || (path && x.path === path))
      if (去重idx >= 0) 已有.splice(去重idx, 1)
      已有.push({ url, path, caption, hash, at: nowMs })
    }
    最近表情表.delete(键)
    最近表情表.set(键, 已有.slice(-最近表情保留条数))
    while (最近表情表.size > 表情轻推上限) {
      const 最旧 = 最近表情表.keys().next().value
      if (最旧 == null) break
      最近表情表.delete(最旧)
    }
    写近期表情冷却文件()
  }
  const 看图缓存文件 = join(目录, 'wechat-vision-cache.json')
  let 看图缓存上次清理 = 0
  let 看图缓存上次清掉 = 0

  const 读看图缓存表 = () => {
    try {
      const o = JSON.parse(readFileSync(看图缓存文件, 'utf8').replace(/^\uFEFF/, ''))
      return o && typeof o === 'object' && !Array.isArray(o) ? o : {}
    } catch (error) {
      return {}
    }
  }

  const 看图缓存条数 = () => Object.keys(读看图缓存表()).length

  const 清看图缓存 = (原因 = '定时') => {
    const 配置 = 读配置()
    const 上限数 = Number(配置.看图缓存上限)
    const 上限 = Number.isFinite(上限数) ? Math.max(50, Math.min(5000, Math.floor(上限数))) : 500
    const 原 = 读看图缓存表()
    const { kept, removedCount } = pruneVisionCache(原, 上限)
    看图缓存上次清理 = Date.now()
    看图缓存上次清掉 = removedCount
    if (removedCount) {
      安全写JSON(看图缓存文件, kept)
      记账(`看图缓存清理（${原因}）：清掉 ${removedCount} 条，留 ${Object.keys(kept).length} 条（上限 ${上限}）`)
    }
    return { 条数: Object.keys(kept).length, 清掉: removedCount, 上限 }
  }

  // 启动先清一次；之后每小时一次，别让缓存 / 人物卡无限长。
  try {
    const 眼 = 清看图缓存('启动')
    if (眼.清掉) 记账(`启动看图缓存：${眼.条数} 条（清掉 ${眼.清掉}）`)
    清人物卡('启动')
  } catch (error) {
    记账(`启动清理失败：${String((error && error.message) || error)}`)
  }

  try {
    const 清理定时 = setInterval(() => {
      try {
        清看图缓存('每小时')
        清人物卡('每小时')
        if (typeof rt.清理过期临时静音 === 'function') rt.清理过期临时静音()
        if (typeof rt.清理过期画图表 === 'function') rt.清理过期画图表()
      } catch (error) {
        记账(`定时清理出错：${String((error && error.message) || error)}`)
      }
    }, 60 * 60 * 1000)
    if (typeof 清理定时.unref === 'function') 清理定时.unref()
    ctx.effect(
      () => () => {
        try {
          clearInterval(清理定时)
        } catch (error) {}
        try {
          flushVisionCacheSync()
        } catch (error) {}
      },
      'wechat-bridge: 看图缓存 / 人物卡定时清理',
    )
  } catch (error) {
    记账('定时清理挂不上：' + String((error && error.message) || error))
  }

  // ---------- 人物卡 3 档情绪 / 记仇暗记（取代旧 6 档浮点好感与 wx_affinity）----------

    Object.defineProperty(rt, '表情表', { get: () => 表情表, set: (v) => { 表情表 = v }, configurable: true })
    Object.defineProperty(rt, '原始全量表情表', { get: () => 原始全量表情表, set: (v) => { 原始全量表情表 = v }, configurable: true })
    Object.defineProperty(rt, '已知表情图库列表', { get: () => 已知表情图库列表, set: (v) => { 已知表情图库列表 = v }, configurable: true })
    Object.defineProperty(rt, '表情底座版本', { get: () => 表情底座版本, set: (v) => { 表情底座版本 = v }, configurable: true })
    Object.defineProperty(rt, '表情表时间', { get: () => 表情表时间, set: (v) => { 表情表时间 = v }, configurable: true })
    Object.defineProperty(rt, '表情表错误', { get: () => 表情表错误, set: (v) => { 表情表错误 = v }, configurable: true })
    Object.defineProperty(rt, '上次表情数', { get: () => 上次表情数, set: (v) => { 上次表情数 = v }, configurable: true })
    rt.表情文件哈希缓存 = 表情文件哈希缓存
    rt.解析表情本地路径 = 解析表情本地路径
    rt.确保本地memes表结构 = 确保本地memes表结构
    rt.读自管或旧表情设置 = 读自管或旧表情设置
    rt.自管库已初始化 = 自管库已初始化
    rt.本地扫描全量表情图库 = 本地扫描全量表情图库
    rt.计算表情内容哈希 = 计算表情内容哈希
    rt.算文件Sha1 = 算文件Sha1
    rt.视觉指纹缓存文件 = 视觉指纹缓存文件
    rt.视觉指纹缓存上限 = 视觉指纹缓存上限
    Object.defineProperty(rt, '视觉指纹缓存表', { get: () => 视觉指纹缓存表, set: (v) => { 视觉指纹缓存表 = v }, configurable: true })
    rt.规范缓存摘要 = 规范缓存摘要
    rt.视觉缓存键信息 = 视觉缓存键信息
    rt.确保视觉指纹缓存 = 确保视觉指纹缓存
    rt.落盘视觉指纹缓存 = 落盘视觉指纹缓存
    rt.写视觉缓存记录 = 写视觉缓存记录
    rt.计算文件Md5Sha1 = 计算文件Md5Sha1
    rt.获取文件指纹 = 获取文件指纹
    rt.读取缓存视觉指纹 = 读取缓存视觉指纹
    rt.补齐目录视觉指纹 = 补齐目录视觉指纹
    rt.表情开关 = 表情开关
    rt.读启用表情包Id = 读启用表情包Id
    rt.找本地图库目录 = 找本地图库目录
    rt.扫描指定图库条目 = 扫描指定图库条目
    rt.检查表情包重复与拉黑 = 检查表情包重复与拉黑
    rt.读表情设置 = 读表情设置
    rt.读当前激活表情包Id = 读当前激活表情包Id
    rt.判断易失包 = 判断易失包
    rt.表情包展示名 = 表情包展示名
    rt.刷表情表 = 刷表情表
    rt.取人设表情上下文 = 取人设表情上下文
    rt.取会话表情表 = 取会话表情表
    rt.偷表情进图库 = 偷表情进图库
    rt.删除图库表情 = 删除图库表情
    rt.更新图库表情元数据 = 更新图库表情元数据
    rt.异步精炼偷图元数据 = 异步精炼偷图元数据
    rt.精炼贴纸元数据 = 精炼贴纸元数据
    rt.读图库索引行 = 读图库索引行
    rt.读偷图库 = 读偷图库
    rt.读客串参考图库 = 读客串参考图库
    rt.写偷图库 = 写偷图库
    rt.清理失效偷图条目 = 清理失效偷图条目
    rt.算文件Md5 = 算文件Md5
    rt.记录反杀命中 = 记录反杀命中
    rt.找表情 = 找表情
    rt.摘表情标记 = 摘表情标记
    rt.贴纸引用表 = 贴纸引用表
    rt.贴纸引用上限 = 贴纸引用上限
    rt.贴纸会话键 = 贴纸会话键
    rt.贴纸表键 = 贴纸表键
    rt.贴纸入库上次 = 贴纸入库上次
    rt.贴纸入库中 = 贴纸入库中
    rt.贴纸入库冷却毫秒 = 贴纸入库冷却毫秒
    rt.贴纸入库表上限 = 贴纸入库表上限
    rt.安全贴纸路径 = 安全贴纸路径
    rt.记贴纸引用 = 记贴纸引用
    Object.defineProperty(rt, '偷图全局串行链', { get: () => 偷图全局串行链, set: (v) => { 偷图全局串行链 = v }, configurable: true })
    rt.排队执行偷图 = 排队执行偷图
    rt.执行偷表情 = 执行偷表情
    rt.取贴纸引用 = 取贴纸引用
    rt.参考图引用表 = 参考图引用表
    rt.参考图引用上限 = 参考图引用上限
    rt.安全参考图路径 = 安全参考图路径
    rt.记参考图引用 = 记参考图引用
    rt.取参考图引用 = 取参考图引用
    rt.摘贴纸引用 = 摘贴纸引用
    rt.表情轻推表 = 表情轻推表
    rt.表情轻推上限 = 表情轻推上限
    rt.空表情轻推态 = 空表情轻推态
    rt.表情轻推键 = 表情轻推键
    rt.读表情轻推态 = 读表情轻推态
    rt.写表情轻推态 = 写表情轻推态
    rt.记表情回复结果 = 记表情回复结果
    rt.最近表情表 = 最近表情表
    rt.最近表情冷却毫秒 = 最近表情冷却毫秒
    rt.最近表情保留条数 = 最近表情保留条数
    rt.写近期表情冷却文件 = 写近期表情冷却文件
    rt.表情Url规范化 = 表情Url规范化
    rt.取最近表情避重 = 取最近表情避重
    rt.记最近已发表情 = 记最近已发表情
    rt.看图缓存文件 = 看图缓存文件
    Object.defineProperty(rt, '看图缓存上次清理', { get: () => 看图缓存上次清理, set: (v) => { 看图缓存上次清理 = v }, configurable: true })
    Object.defineProperty(rt, '看图缓存上次清掉', { get: () => 看图缓存上次清掉, set: (v) => { 看图缓存上次清掉 = v }, configurable: true })
    rt.读看图缓存表 = 读看图缓存表
    rt.看图缓存条数 = 看图缓存条数
    rt.清看图缓存 = 清看图缓存
    return rt
}
