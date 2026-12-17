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
import { newTraceId } from '../host_logger.js'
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

// ---------- 常量 ----------

export const 插件根 = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
export const 桥脚本 = join(插件根, 'bridge', 'wechat_bridge.py')
export const 目录 = process.env.DSH_HOME || join(homedir(), '.dsh')
// 单仓直连（symlink/link:）时 ESM 的 import.meta.url 会解析到真实仓库路径，
// 其父目录不再是 node_modules；此处统一兜底到 desktop profile 的 node_modules。
const _插件父目录 = dirname(插件根)
export const 宿主模块根 = 取文件名(_插件父目录) === 'node_modules'
  ? _插件父目录
  : join(目录, 'profiles', 'desktop', 'node_modules')
export const 配置文件 = join(目录, 'wechat-bridge-config.json')
export const 日志目录 = join(目录, 'logs')
export const 宿主日志文件 = join(日志目录, 'wechat-bridge-host.log')
export const 桥接日志文件 = join(日志目录, 'wechat-bridge.log')
export const 宿主事件日志文件 = join(日志目录, 'wechat-bridge-host-events.jsonl')
export const 桥接事件日志文件 = join(日志目录, 'wechat-bridge-py-events.jsonl')
export const 最近对话文件 = join(目录, 'wechat-recent-dialogs.json')
// 桥接把收到的表情包按 md5 落在这里；宿主只允许从这两个入站目录复发 / 偷图。
export const 贴纸目录 = join(目录, 'wechat-inbound', 'stickers')
export const 入站图目录 = join(目录, 'wechat-inbound', 'images')
export const 出站画图目录 = join(目录, 'wechat-outbound', 'draw')
export const 自管表情库目录 = join(目录, 'wechat-memes')
export const 自管表情库设置文件 = join(自管表情库目录, 'packs-meta.json')
export const 重绘暂存目录 = join(自管表情库目录, '.redraw-staging')
export const 客串立绘索引文件 = join(目录, 'persona-refs', 'cast.json')
export const 默认画图Chrome目录 = join(目录, 'gemini-web-chrome')
export const 偷图索引文件 = join(目录, 'wechat-stolen-stickers.json')
export const 待审贴纸目录 = join(目录, 'wechat-inbound', 'pending-stickers')
export const 临时导入目录 = join(目录, 'wechat-inbound', 'tmp-import')
export const 近期表情冷却文件 = join(目录, 'wechat-meme-recent.json')
export const 视频配额文件 = join(目录, 'wechat-video-quota.json')
export const 虚拟环境 = join(目录, 'wechat-bridge-venv')
export const 路由前缀 = '/dsh-wechat-bridge'
/** 插件版本：从 package.json 读，免得跟写死的那份对不上。 */
export const 插件版本 = (() => {
  try {
    // 用记事本之类的存过会带 BOM，JSON.parse 见到 BOM 直接抛错，先剥掉
    const 原文 = String(readFileSync(join(插件根, 'package.json'), 'utf8')).replace(/^\uFEFF/, '')
    return String(JSON.parse(原文).version || '0.0.0')
  } catch (error) {
    return '0.0.0'
  }
})()
export const 日志上限 = 300
export const 进程日志上限 = 300
/** 被微信叫醒之后，多久以内这一轮才算「该发回微信」的。 */
export const 唤醒窗口 = 10 * 60 * 1000
export const 依赖包 = 'wechatauto-replica'
/**
 * wechatauto-replica 声明了 winsdk，但它只发源码包（要 Rust + VS 工具链才能编译），
 * 而桥接根本用不到它 —— 所以跳过它，只装真正需要的这几个。
 */
export const 核心依赖 = ['uiautomation', 'pywin32', 'pyperclip', 'Pillow', 'psutil', 'colorama', 'cryptography', 'numpy']

export const 默认配置 = {
  总开关: false,
  试运行: true,
  默认会话: '',
  绑定: [],
  令牌: '',
  解释器: '',
  /** 看图：微信里发来的图片 / 表情包，先让视觉模型看一遍 */
  看图: true,
  /** 优先复用 DSH 宿主已登录账号（ctx.get('llm')），免填 API Key */
  视觉走宿主账号: true,
  /** 可选指定宿主模型（provider::model）；留空则自动跟随 DSH 账号默认/优先轻量识图模型 */
  宿主辅助模型: '',
  /** 可选单独指定识图专用宿主模型（provider::model）；留空则沿用宿主辅助模型 */
  宿主视觉模型: '',
  /** 群消息进 DSH 时，往前带几条上下文（0 = 不带） */
  群上下文条数: 6,
  /** 把群聊记成日记（按天一个文件） */
  日记: true,
  日记目录: '',
  /** 这些 wxid 算主人：只认 id，不认名字（名字谁都能改） */
  主人: [],
  /** 群里不带 @ 直接喊这些名字也算点名（开源默认留空：只认微信 @ 与本机昵称/备注） */
  点名触发词: [],
  /** 主人的微信显示名 —— 主动搭话要发私聊时用它 */
  主人显示名: '',
  /** 自动屏蔽微信系统号（微信运动/微信团队/微信支付/服务通知/订阅号消息/折叠的群聊） */
  屏蔽系统号: true,
  /** 统一屏蔽规则：[{ type: 'chat'|'user', target, chat?, mode: 'block'|'diary_only', label? }] */
  屏蔽规则: [],
  /** 同一个群两条回复之间至少隔几秒（0 = 不限） */
  群回复间隔秒: 30,
  /** 同一个群每小时最多接几次（0 = 不限） */
  群每小时上限: 6,
  /** 批量群攒多久才回一轮（2026-11-30 改成可调）：第一批从第一条算起至少攒这么多秒 */
  批最短秒: 30,
  /** 群安静这么多秒才打包（有人还在说就接着攒） */
  批静默秒: 7,
  /** 一直有人说话，最多等这么多秒就打包 */
  批最长秒: 90,
  /** 攒了这么久还没人接着说，整批丢掉别回 */
  批过期秒: 120,
  /** 批量节奏自适应（2026-11-30）：点名快通道 / 热聊 90 秒 / 刷屏旁观 / [不回] 退避 */
  批自适应: true,
  /** AI 乒乓防线总开关（默认开；关闭后不限制同群 AI 连续互聊，也不触发停火冷却） */
  AI乒乓防线: true,
  /** AI 乒乓防线：同群其他 AI 账号（wxid / 群名片），不拉黑，仅拦无真人插话的连续互飙 */
  AI乒乓账号: [],
  /** 与标记 AI 号纯互聊满几轮即停火（0..20，默认 2；0 = 关闭防线） */
  AI乒乓上限: 2,
  /** 停火冷却秒（0..3600，默认 300 秒；期间主人或任意真人插话立即解冻） */
  AI乒乓冷却秒: 300,
  /** 单轮最多发条数（0 = 不限）；防止单轮连续调 wx_say 刷屏 */
  单轮最多发条数: 0,
  /** 这些群走「攒一小段再一次交给它」的批量模式（设置页可改；桥接也认这个键） */
  批量群: [],
  /** 群消息从收到算起过了这么久就算过期，宁可沉默也别补聊旧话题 */
  群过期秒: 90,
  /** 回复里的 [表情: 描述] 按宿主表情库换成真图；false = 原样发 */
  表情标记: true,
  /** 每隔这么多轮真实文字回复都没带图，就在下一轮提示里附几个现成表情候选；0 = 关闭 */
  表情包轻推轮数: 4,
  /** 2026-12-05 偷表情包全闭环：off=关 / manual=仅模型与主人主动偷 / auto=主动 + 群热图自动偷 */
  偷图模式: 'auto',
  /** 群热图自动偷阈值（2..10）：同聊被 >=N 个不同人发过或累计 >=N+1 次自动静默入库 */
  热图自动偷阈值: 2,
  /** 每日偷图上限（0..50；0=不限），防止把「我的收藏」灌爆 */
  偷图每日上限: 10,
  /** 偷图需审核：默认关；只有明确 true 时，偷图先送待审池等主人确认后才进正式图库 */
  偷图需审核: false,
  /** 微信普通图片里符合小尺寸表情包比例的静态梗图也生成短号，支持偷图/复读 */
  静态梗图可偷: true,
  /** 发往微信的表情包/图库图在出站层按需转标准 GIF + 哈希缓存，走原生微信表情气泡（原图库不动） */
  表情包转GIF发送: true,
  /** 静态图转 GIF 时是否写 2 帧同画面（肉眼静止，100% 触发 PC 微信原生表情气泡；关则写单帧） */
  表情包GIF双帧兼容: true,
  /** 只有主人能让它动电脑；外人只能聊天（工具会被硬拦） */
  外人只能聊天: true,
  /** 2026-12-05 微信轻提醒：默认对群友也开放（仅限当前聊天 + 每人 3 条并发/日上限 10 条），可随时关 */
  外人可用提醒: true,
  /** 2026-11-30 群聊精简工具面：群聊绑定会话只暴露聊天/公众号/B站看片工具，省每轮 tool schema token；私聊保持全工具 */
  群聊精简工具面: true,
  /** 入站白名单：空 = 谁都能发进来；填了只有名单里的人能触发一轮（主人永远放行） */
  入站白名单: [],
  /**
   * 2026-11-30 窗口策略三件套（配合 Python 侧 1+2+3 窗口大改）：
   * 默认都开，只有明确 false 才关 —— 老桥接不认识这几个键，忽略即可。
   */
  /** 优先直发微信独立聊天子窗口（按 chatId 匹配 AutomationId），免切会话 */
  优先独立子窗: true,
  /** 桥接启动或微信重启后，趁空闲自动把已绑定聊天弹为独立子窗并泊进副屏 */
  启动自动弹子窗: true,
  /** 主窗最小化在任务栏时，是否仍允许按安全策略自动弹独立子窗（默认开；手动操作不受限） */
  最小化自动弹子窗: true,
  /** 主窗收在托盘时，是否仍允许按安全策略自动弹独立子窗（默认开；手动操作不受限） */
  托盘隐藏自动弹子窗: true,
  /** 主窗隐藏/最小化时等待用户空闲多久再自动弹子窗（1000~60000 毫秒，默认 8000） */
  隐藏主窗弹子窗空闲毫秒: 8000,
  /** 发完沉底常驻副屏、不最小化回托盘，配合 UIA 保活防假死 */
  副屏常驻: true,
  /** 检测到主人正在动鼠标 / 打字时先礼貌避让再发 */
  用户活跃避让: true,
  /** 检测到全屏游戏/应用时，只放行零抢焦点的独立子窗纯文字，暂缓发图与切主窗 */
  全屏护航: true,
  /** #2 长轮询：桥接没消息时 /outbox 最多挂这么多秒；0 = 老行为，立刻返回（0..25） */
  长轮询秒: 20,
  /** #3 外人轻量人物卡：只记非主人的昵称 / 标签 / 发言次数 / 最后活跃，不碰主人记忆 */
  外人人物卡: true,
  /** 2026-11-30 自动总结外人人物卡：攒够发言后后台用小模型提炼 2~4 个标签 + 一句简短备注（与主人记忆完全隔离） */
  自动总结人物卡: true,
  /** 2026-12-05 好感度 v2：低好感（<= -20）且群里未点名时跳过本轮；点名、私聊、主人永远放行且 7 天不惹自动消气 */
  好感冷处理跳过: true,
  /** #3 群会话超过这么多轮就提示膨胀 / 触发自动轮换（0..500；0 = 关闭轮次阈值） */
  会话膨胀轮数: 50,
  /** 2026-11-30 会话自动轮换：满阈值后自动在同工作区新建会话并切绑，旧会话留档不删 */
  自动轮换会话: true,
  /** 私聊自动轮换轮数（0..500；0 = 私聊不按轮次换；默认 70 轮） */
  私聊轮换轮数: 70,
  /** 第二把闸：上下文 token 峰值达到这么多也换（0..2000000；0 = 关闭 context 阈值） */
  轮换上下文上限: 60_000,
  /** 换房时携带最近几轮精简对话要点给新会话（0..20） */
  轮换携带条数: 6,
  /** #3 看图缓存最多留多少条（50..5000），启动时 + 每小时清理一次 */
  看图缓存上限: 500,
  /** #5 人物卡 / 看图缓存等本地数据自动清理天数（0..90；0 = 不按天数清） */
  自动清理天数: 60,
  /** #5 桥接异常时是否发桌面通知（宿主只记开关，实际通知由桥接 / 宿主外层决定） */
  异常桌面通知: true,
  /** #5 语音转文字：默认关；打开后接口留空或 local 走本机离线 faster-whisper，填远端地址则可配语音模型 */
  语音转文字: false,
  语音接口: 'local',
  语音模型: '',
  /** 每日大事件总结：每天把群日记提炼成 3~6 条群聊精华，写入 memory/groups */
  每日大事件总结: true,
  /** 每日触发时间（本地时区，HH:MM） */
  大事件总结时间: '23:50',
  /** 大事件日报私聊主人：默认关，只有明确 true 才发；手动整理永远不发 */
  大事件日报私聊主人: false,
  /** 内置聊天基座：工作区没有完整 AGENTS.md 时，首轮自动注入通用聊天准则；默认开 */
  内置聊天基座: true,
  /** 优先使用本机反重力（Gemini 4 订阅额度，禁超额计费）做强多模态看图，触及保底或失败自动无缝回落 DSH */
  反重力看图: true,
  /** 可选手动指定 agy.exe 路径；留空自动探测本机安装位置 */
  反重力路径: '',
  /** 反重力强多模态看图使用的模型 ID（推荐 gemini-4-hydrogen-low 最省额） */
  反重力模型: 'gemini-4-hydrogen-low',
  /** 反重力看图 5 小时额度剩余 <= 此百分比时自动回落 DSH，给主人留写代码余量 */
  反重力五小时保底: 25,
  /** 反重力看图周额度剩余 <= 此百分比时自动回落 DSH */
  反重力周保底: 20,
  /** 反重力 ACP 对话单轮超时（秒，30..300） */
  反重力对话超时秒: 120,
  /** 主人私聊 owner Worker 允许额外挂载的工作区目录（群聊侧强制忽略） */
  反重力主人附目录: [],
  /** 多工作区独立人设列表：[{ id, name, aliases, mentionWords, workspaceId, note }] */
  人设列表: [],
  /** 默认人设 ID（空串 = 不指定；命中默认人设时人物卡复用主文件，零迁移） */
  默认人设: '',
  /** 各独立人设是否隔离外人人物卡与待总结样本（默认开；关闭后统一读写主文件） */
  人设独立记忆: true,
  /** 主人句首喊新人设名或群内点名触发词时静默自动切换人设并直接由新人设回复（仅主人生效） */
  主人点名自动切人设: true,
  /** 2026-12-14 浏览器版 Gemini 画图总开关（安全默认关，主人确认专用 Chrome 就绪后再开） */
  允许画图: false,
  /** 专用 Chrome CDP 监听地址（仅允许本机 127.0.0.1 / localhost） */
  画图CDP地址: 'http://127.0.0.1:9224',
  /** 可选指定本机 Chrome 可执行路径；留空自动探测 */
  画图Chrome路径: '',
  /** 专用 Chrome 持久化用户目录；留空默认 ~/.dsh/gemini-web-chrome */
  画图Chrome用户目录: '',
  /** 单张成图超时秒数（30..240，默认 90） */
  画图单图超时秒: 90,
  /** 短视频生成超时秒数（60..480，默认 240） */
  画图视频超时秒: 240,
  /** 群友每日短视频总次数上限（0..50，默认 5；0 = 禁止群友生视频；主人不限次） */
  群友每日视频上限: 5,
  /** 生图时网页模型模式：fast（日常帮助 4 Hydrogen，省耗时）/ auto（自动）/ keep（保持当前） */
  画图模型模式: 'fast',
  /** 日志级别：DEBUG / INFO / WARN / ERROR（限时 DEBUG 到期自动回落） */
  日志级别: 'INFO',
  /** 限时 DEBUG 截止时间（Unix 毫秒；0 = 未开启） */
  调试模式截止: 0,
  /** 是否写入结构化 JSONL 事件流 */
  日志结构化事件: true,
}

// ---------- 小工具 ----------

export const 空轮 = () => ({ 轮号: -1, 文本: '', 图: [], 来源: '' })

export const 掐短 = (s, n = 60) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

export const 会话键 = (id) => String(id == null ? '' : id).trim().replace(/^session-/, '')

export const 环形 = (arr, 上限) => {
  if (arr.length > 上限) arr.splice(0, arr.length - 上限)
  return arr
}

export const 时间戳 = () => new Date().toLocaleTimeString('zh-CN', { hour12: false })

export const 新traceId = newTraceId

export const 串们 = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  return String(v == null ? '' : v)
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

export const 是对象 = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export const AGY_WECHAT_TOOL_NAMES = Object.freeze([
  'wx_say', 'wx_meme', 'wx_sticker', 'wx_remind', 'wx_read_article', 'wx_draw', 'wx_profile',
])
export const AGY_BILI_TOOL_NAMES = Object.freeze([
  'bili_humanism_read', 'bili_humanism_visual', 'bili_humanism_frames',
])
export const AGY_ALLOWED_TOOL_NAMES = new Set([...AGY_WECHAT_TOOL_NAMES, ...AGY_BILI_TOOL_NAMES])

export const 深拷贝JSON值 = (value) => {
  if (Array.isArray(value)) return value.map(深拷贝JSON值)
  if (!是对象(value)) return value
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = 深拷贝JSON值(v)
  return out
}

/**
 * 把宿主工具注册表里的 parameters 统一成 MCP inputSchema。
 *
 * dsh-bili-humanism 等宿主工具使用「扁平字段映射 + 子字段 required: true」，
 * 而 MCP / Antigravity 只认标准 JSON Schema，因此在这里一次性归一化：
 *   - 已是 { type:'object', properties:{...} } 的原样深拷贝；
 *   - 扁平映射提取顶层 required 数组并删除子字段 required；
 *   - 空对象给一个合法的空 object schema。
 */
export function normalizeToolParametersToJsonSchema(params) {
  const empty = () => ({ type: 'object', properties: {}, additionalProperties: false })
  if (!是对象(params) || Object.keys(params).length === 0) return empty()

  const isWrapped = params.type === 'object' && 是对象(params.properties)
  const rawProps = isWrapped ? params.properties : params
  const properties = {}
  const required = isWrapped && Array.isArray(params.required)
    ? params.required.map((x) => String(x || '').trim()).filter(Boolean)
    : []
  const reqSet = new Set(required)

  for (const [name, raw] of Object.entries(rawProps)) {
    if (!是对象(raw)) {
      properties[name] = 深拷贝JSON值(raw)
      continue
    }
    const child = 深拷贝JSON值(raw)
    if (child.required === true && !reqSet.has(name)) {
      reqSet.add(name)
      required.push(name)
    }
    delete child.required
    properties[name] = child
  }
  const schema = isWrapped ? 深拷贝JSON值(params) : { type: 'object', additionalProperties: false }
  schema.type = 'object'
  schema.properties = properties
  if (schema.additionalProperties === undefined) schema.additionalProperties = false
  if (required.length) schema.required = required
  else delete schema.required
  return schema
}

/**
 * 宿主级按 key 串行异步锁：前一个持有者 release 后，下一个才拿到锁。
 * release 只在当前链仍是自己时清理 Map，避免前轮 finally 误删后轮登记的锁。
 */
export async function acquireKeyedSerialLock(locks, key) {
  const 前序 = locks.get(key) || Promise.resolve()
  let 放行 = () => {}
  const 本轮 = new Promise((resolve) => { 放行 = resolve })
  const 链 = 前序.catch(() => {}).then(() => 本轮)
  locks.set(key, 链)
  await 前序.catch(() => {})
  return {
    release() {
      try { 放行() } catch (error) {}
      if (locks.get(key) === 链) locks.delete(key)
    },
  }
}

/** 外人媒体日限纯逻辑：按本地日滚动计数，返回空串=放行、非空=拦截原因。 */
export function consumeForeignMediaQuota(state, name, today) {
  if (!state || typeof state !== 'object') return ''
  if (state.day !== today) {
    state.day = today
    state.article = 0
    state.video = 0
    state.search = 0
  }
  if (name === 'wx_read_article') {
    if (state.article >= 30) return '今天外人触发读图文/帖子已经达到上限（30 篇），明天再看吧。'
    state.article += 1
    return ''
  }
  if (name === 'web_search') {
    if (state.search >= 20) return '今天外人触发联网搜索已经达到上限（20 次），明天再查吧。'
    state.search += 1
    return ''
  }
  if (
    name === 'bili_humanism_read'
    || name === 'bili_humanism_visual'
    || name === 'bili_humanism_frames'
    || name === 'her_watch'
    || name === 'her_transcript'
    || name === 'her_look'
    || name === 'her_frame'
  ) {
    if (state.video >= 15) return '今天外人触发看 B 站视频次数够多了，留点额度明天再看吧。'
    state.video += 1
    return ''
  }
  return ''
}

/**
 * 延迟对象代理：供模块装配顺序尚未就绪前安全引用 rt 上的服务对象（如 drawManager / agyAcpPool / agyMcpBridge），
 * 避免拆出时被包装成函数 `(...a) => rt.obj(...a)` 导致 `.method is not a function`。
 */
export const lazyProxy = (getTarget) => new Proxy({}, {
  get(_, prop) {
    const t = getTarget()
    if (!t) return undefined
    const v = t[prop]
    return typeof v === 'function' ? v.bind(t) : v
  },
})
