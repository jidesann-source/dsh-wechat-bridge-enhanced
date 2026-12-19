import { randomBytes } from 'node:crypto'
import { 描述图片明细们 } from '../vision.js'
import { resolveAgyBinary } from '../agy_runner.js'
import {
  isChatOutboundBlocked,
  resolveToolGate,
  extractFallbackMemeFromReply,
  filterStolenItemsForPersona,
  extractStickerRefs,
  normalizeStickerHandle,
  buildStickerRefHint,
  normalizeInboundMediaItems,
  injectMediaDescriptionsIntoText,
  classifyInboundMediaBranch,
  recordStickerHeat,
  isStickerBlocked,
  pickMemeNudgeCandidates,
  buildMemeNudgeHint,
  shouldNudgeMeme,
  resolveTurnOutboxPlan,
  resolveSpeakerDisplayName,
  annotateIncomingSpeakerNames,
  detectProfileRename,
  formatRenameNotice,
  formatProfileHint,
  shouldInjectProfileHint,
  buildChineseThinkAnchor,
  extractMentionedProfilesFromText,
  buildMediaToolHint,
  readRotationProgress,
  formatMasterRotateReply,
  parseMasterCommand,
  isUsageQueryCommand,
  formatMasterHelpReply,
  formatMasterStatusReply,
  resolveSessionModelFallback,
  buildBridgeProtocolPrompt,
  composeBootContextWithBudget,
  hasSubstantiveProfileInfo,
  stripRepliedDirective,
  DEFAULT_PERSONA_FALLBACK,
  shouldInjectChatBase,
  shouldInjectBridgeProtocol,
  shouldColdSkipGroupMessage,
  isAiPeerAccount,
  evaluateAgyQuota,
  resolvePersonaEngine,
  decideAgyChatWorker,
  sanitizeLoneSurrogates,
  formatMasterPersonaListReply,
  formatMasterPersonaSwitchReply,
  matchMasterAutoSwitchPersona,
} from '../host_logic.js'
import { 唤醒窗口, 空轮, 掐短, 会话键, 新traceId } from './constants.js'

export function createInboundOutbound(rt) {
    const ctx = rt.ctx
    const 会话态上限 = 500
    const 记有界Map = (map, key, val, limit = 会话态上限) => {
      if (!map || typeof map.set !== 'function') return
      if (map.has(key)) map.delete(key)
      map.set(key, val)
      while (map.size > limit) {
        const 最旧 = map.keys().next().value
        if (最旧 === undefined) break
        map.delete(最旧)
      }
    }
    const 记有界Set = (set, val, limit = 会话态上限) => {
      if (!set || typeof set.add !== 'function') return
      if (set.has(val)) set.delete(val)
      set.add(val)
      while (set.size > limit) {
        const 最旧 = set.values().next().value
        if (最旧 === undefined) break
        set.delete(最旧)
      }
    }
    const 限有界Map = (map, limit = 会话态上限) => {
      if (!map || typeof map.delete !== 'function') return
      while (map.size > limit) {
        const 最旧 = map.keys().next().value
        if (最旧 === undefined) break
        map.delete(最旧)
      }
    }
    let agyChatKeysByChat = rt.agyChatKeysByChat
    let outbox = rt.outbox
    let 上一轮们 = rt.上一轮们
    let 上轮上下文Token表 = rt.上轮上下文Token表
    let 主动搭话轮 = rt.主动搭话轮
    let 会话入站计数 = rt.会话入站计数
    let 会话模型记录 = rt.会话模型记录
    let 健康快照 = (...__a) => rt.健康快照(...__a)
    let 写偷图库 = (...__a) => rt.写偷图库(...__a)
    let 写表情轻推态 = (...__a) => rt.写表情轻推态(...__a)
    let 刚轮换旧会话 = rt.刚轮换旧会话
    let 剥离并消费出站暗记 = (...__a) => rt.剥离并消费出站暗记(...__a)
    let 协议注入后轮数表 = rt.协议注入后轮数表
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 参考图引用表 = rt.参考图引用表
    let 反重力运行器 = rt.反重力运行器
    let 取会话人设信息 = (...__a) => rt.取会话人设信息(...__a)
    let 取会话表情表 = (...__a) => rt.取会话表情表(...__a)
    let 取会话记忆桶 = (...__a) => rt.取会话记忆桶(...__a)
    let 取最近表情避重 = (...__a) => rt.取最近表情避重(...__a)
    let 取最近表情硬避重 = (...__a) => (typeof rt.取最近表情硬避重 === 'function' ? rt.取最近表情硬避重(...__a) : [])
    let 取聊天静音剩余 = (...__a) => rt.取聊天静音剩余(...__a)
    let 取贴纸引用 = (...__a) => rt.取贴纸引用(...__a)
    let 同步群聊工具面 = (...__a) => rt.同步群聊工具面(...__a)
    let 含工具调用 = (...__a) => rt.含工具调用(...__a)
    let 唤醒时间 = rt.唤醒时间
    let 回批表 = rt.回批表
    let 回给表 = rt.回给表
    let 处理模型报错 = (...__a) => rt.处理模型报错(...__a)
    let 外人轮 = rt.外人轮
    let 安全参考图路径 = (...__a) => rt.安全参考图路径(...__a)
    let 安全贴纸路径 = (...__a) => rt.安全贴纸路径(...__a)
    let 宿主看图选项 = (...__a) => rt.宿主看图选项(...__a)
    let 尝试自动轮换 = (...__a) => rt.尝试自动轮换(...__a)
    let 工作区Agents信息 = (...__a) => rt.工作区Agents信息(...__a)
    let 工作区列表 = (...__a) => rt.工作区列表(...__a)
    let 工具已发 = rt.工具已发
    let 已发轮 = rt.已发轮
    let 已提示贴纸会话 = rt.已提示贴纸会话
    let 已注入协议会话 = rt.已注入协议会话
    let 已注入基座会话 = rt.已注入基座会话
    let 已见入站Token = rt.已见入站Token
    let 已锚定中文思考会话 = rt.已锚定中文思考会话
    let 已锚定账号名会话 = rt.已锚定账号名会话
    let 当前原话 = rt.当前原话
    let 当前说话人 = rt.当前说话人
    let 待交接前言 = rt.待交接前言
    let 执行偷表情 = (...__a) => rt.执行偷表情(...__a)
    let 执行切换人设 = (...__a) => rt.执行切换人设(...__a)
    let 执行轮换全部会话 = (...__a) => rt.执行轮换全部会话(...__a)
    let 执行轮换绑定会话 = (...__a) => rt.执行轮换绑定会话(...__a)
    let 执行轮换默认会话 = (...__a) => rt.执行轮换默认会话(...__a)
    let 找agent = (...__a) => rt.找agent(...__a)
    let 找工作区详情 = (...__a) => rt.找工作区详情(...__a)
    let 找表情 = (...__a) => rt.找表情(...__a)
    let 挂工具闸 = (...__a) => rt.挂工具闸(...__a)
    let 推反馈 = (...__a) => rt.推反馈(...__a)
    let 提取图 = (...__a) => rt.提取图(...__a)
    let 提取正文 = (...__a) => rt.提取正文(...__a)
    let 摘markdown图 = (...__a) => rt.摘markdown图(...__a)
    let 摘沉默 = (...__a) => rt.摘沉默(...__a)
    let 摘表情标记 = (...__a) => rt.摘表情标记(...__a)
    let 摘贴纸引用 = (...__a) => rt.摘贴纸引用(...__a)
    let 解析表情本地路径 = (...__a) => (typeof rt.解析表情本地路径 === 'function' ? rt.解析表情本地路径(...__a) : '')
    let 新id = (...__a) => rt.新id(...__a)
    let 是主人 = (...__a) => rt.是主人(...__a)
    let 本轮出站组 = rt.本轮出站组
    let 本轮只图 = rt.本轮只图
    let 本轮已发图 = rt.本轮已发图
    let 本轮已退测试轮 = rt.本轮已退测试轮
    let 本轮续聊 = rt.本轮续聊
    let 测试固定句 = rt.测试固定句
    let 测试轮 = rt.测试轮
    let 清理轮态 = (...__a) => rt.清理轮态(...__a)
    let 清除聊天静音 = (...__a) => rt.清除聊天静音(...__a)
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 用量报告 = (...__a) => rt.用量报告(...__a)
    let 画像注入记录 = rt.画像注入记录
    let 画图待回执表 = rt.画图待回执表
    let 算文件Md5 = (...__a) => rt.算文件Md5(...__a)
    let 算文件Sha1 = (...__a) => rt.算文件Sha1(...__a)
    let 聊天到会话 = (...__a) => rt.聊天到会话(...__a)
    let 聊天码 = rt.聊天码
    let 表情开关 = (...__a) => rt.表情开关(...__a)
    let 表情轻推键 = (...__a) => rt.表情轻推键(...__a)
    let 记上下文用量 = (...__a) => rt.记上下文用量(...__a)
    let 记人物卡 = (...__a) => rt.记人物卡(...__a)
    let 记会话模型 = (...__a) => rt.记会话模型(...__a)
    let 记会话轮次 = (...__a) => rt.记会话轮次(...__a)
    let 记参考图引用 = (...__a) => rt.记参考图引用(...__a)
    let 记外人样本并按需总结 = (...__a) => rt.记外人样本并按需总结(...__a)
    let 记录反杀命中 = (...__a) => rt.记录反杀命中(...__a)
    let 记最近入站 = (...__a) => rt.记最近入站(...__a)
    let 记最近回复 = (...__a) => rt.记最近回复(...__a)
    let 记最近已发表情 = (...__a) => rt.记最近已发表情(...__a)
    let 记最近聊天 = (...__a) => rt.记最近聊天(...__a)
    let 记活跃群友 = (...__a) => rt.记活跃群友(...__a)
    let 记用量 = (...__a) => rt.记用量(...__a)
    let 记表情回复结果 = (...__a) => rt.记表情回复结果(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 记贴纸引用 = (...__a) => rt.记贴纸引用(...__a)
    let 设置聊天静音 = (...__a) => rt.设置聊天静音(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读会话当前模型 = (...__a) => rt.读会话当前模型(...__a)
    let 读偷图库 = (...__a) => rt.读偷图库(...__a)
    let 读表情轻推态 = (...__a) => rt.读表情轻推态(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 读默认模型 = (...__a) => rt.读默认模型(...__a)
    let 贴纸会话键 = (...__a) => rt.贴纸会话键(...__a)
    let 贴纸引用表 = rt.贴纸引用表
    let 贴纸表键 = (...__a) => rt.贴纸表键(...__a)
    let 轮来源 = rt.轮来源
    let 运行反重力一轮 = (...__a) => rt.运行反重力一轮(...__a)

    /** 本轮 wx_draw 是否已成功入队（尚未真的出图）。动态读 rt.本轮已入队画图，兼容旧 mock 没这个 Set。 */
    const 本轮画图已入队 = (键) => {
      try {
        const 集 = rt && rt.本轮已入队画图
        return Boolean(键 && 集 && typeof 集.has === 'function' && 集.has(键))
      } catch (error) {
        return false
      }
    }

    /**
     * 模型空写 [已回] 但本轮没有任何实际出站工具/入队/待发内容：降级为 [不回]，
     * 清掉待发轮态并按 [不回] 同口径回报桥接（排除测试轮），避免绕过退避。
     */
    const 降级空已回为不回 = (键, d = {}) => {
      try { 上一轮们.set(键, 空轮()) } catch (error) {}
      const 文案 = '模型标记 [已回] 但本轮无实际出站，降级为 [不回]'
      const 现说 = 当前说话人.get(键) || {}
      const 回批 = 回批表.get(键) || {}
      let 活跃Trace = null
      try {
        活跃Trace = rt.活跃Trace表 && typeof rt.活跃Trace表.get === 'function'
          ? rt.活跃Trace表.get(键)
          : null
      } catch (error) {}
      try {
        if (rt.log && typeof rt.log.warn === 'function') {
          rt.log.warn('outbound', 文案, {
            traceId: (活跃Trace && 活跃Trace.traceId) || '',
            event: 'outbound.replied_only_downgrade',
            fields: { sessionKey: 键, turn: (d && d.turn) ?? '' },
          })
        } else {
          记账('⚠ ' + 文案)
        }
      } catch (error) {
        try { 记账('⚠ ' + 文案) } catch (error2) {}
      }
      const 反馈聊天 = (现说 && 现说.chat) || 回批.chat || 回给表.get(键) || ''
      const 反馈批 = (现说 && 现说.batchId) || 回批.batchId || ''
      if (!测试轮.has(键) && 反馈聊天 && 反馈批) {
        推反馈({ type: '不回', chat: 反馈聊天, batchId: 反馈批 })
      }
    }

  /**
   * F4-03：工具已发纯文字但正文兜底命中表情意图时的唯一补发入口。
   * 反重力收尾与 DSH turn/end 收尾共用，避免两处 55 行复制逻辑漂移。
   */
  function 兜底补发工具无图表情({
    键,
    配置,
    回给,
    正文,
    避重,
    批号 = '',
    附加图 = [],
    标签 = '',
    允许丢弃提示 = true,
  }) {
    // 局部避重副本：同轮多个兜底描述选中一张后立刻压入，避免重复补同一张图。
    const 局部避重 = Array.isArray(避重) ? [...避重] : []
    const 硬避重 = 取最近表情硬避重(回给, 聊天码.get(回给))
    const 出口摘 = 摘表情标记(正文, { avoidKeys: 局部避重, hardAvoidKeys: 硬避重, rng: Math.random, sessionKey: 键 })
    const 出口贴 = 摘贴纸引用(出口摘.文本, 回给, 聊天码.get(回给))
    const 兜底 = extractFallbackMemeFromReply(出口贴.文本)
    const 兜底图 = []
    if (表情开关()) {
      for (const 描述 of (Array.isArray(兜底.descriptions) ? 兜底.descriptions : [])) {
        // 找表情 走 matchMemeWithCoolingPolicy：硬冷却命中且无替代图时返回 null（跳过补发）。
        const 命 = 找表情(描述, { avoidKeys: 局部避重, hardAvoidKeys: 硬避重, rng: Math.random, sessionKey: 键 })
        if (!命 || !命.url) {
          记账(`${标签}wx_say 正文兜底表情跳过（未命中或硬冷却拦截）：「${掐短(描述, 30)}」`)
          continue
        }
        // 与 摘表情标记 一致：本地路径优先，记最近已发表情 才能拿到完整元数据。
        const 候选图 = String(解析表情本地路径(命.packId, 命.path) || 命.url || '').trim()
        if (!候选图 || 兜底图.includes(候选图)) continue
        兜底图.push(候选图)
        if (命.url) 局部避重.push(命.url)
        if (命.path) 局部避重.push(命.path)
        if (命.hash) 局部避重.push(`hash:${命.hash}`)
        if (命.dhash && 命.ahash) 局部避重.push(`vhash:${命.dhash}:${命.ahash}`)
        记账(`${标签}wx_say 无图，正文兜底命中表情 → ${命.caption}`)
      }
    }
    const 图们 = 附加图.concat(出口摘.图 || [], 出口贴.图 || [], 兜底图)
      .filter((x, i, a) => x && a.indexOf(x) === i)
    const 提过配图 = Boolean(兜底.promised)
      || (允许丢弃提示 && ((Array.isArray(出口摘.丢弃) && 出口摘.丢弃.length > 0)
        || (Array.isArray(出口贴.丢弃) && 出口贴.丢弃.length > 0)))
    if (图们.length) {
      if (!配置.总开关) {
        记账(`${标签}wx_say 无图但正文兜底命中表情：总开关关着，不发`)
      } else if (配置.试运行) {
        记账(`${标签}（试运行）wx_say 无图但正文兜底该补发 → ${回给 || '未指定'}：${图们.length} 张`)
      } else if (!回给) {
        记账(`${标签}wx_say 无图但正文兜底命中表情：不知道发给谁，不发`)
      } else if (isChatOutboundBlocked(配置, 回给, { chatId: 聊天码.get(回给), isGroup: 猜群聊(回给) })) {
        记账(`${标签}wx_say 无图但正文兜底命中表情：「${回给}」在屏蔽规则里，拦截`)
      } else {
        const 补发计划 = resolveTurnOutboxPlan(
          本轮出站组.get(键),
          1,
          配置.单轮最多发条数,
          回给,
          () => `og-${新id()}`,
        )
        if (!补发计划.allowed) {
          记账(`${标签}wx_say 正文兜底表情拦截（${补发计划.reason}）`)
        } else {
          本轮出站组.set(键, 补发计划.nextState)
            压队列({
              id: 新id(),
              text: '',
              images: [图们[0]],
              asSticker: true,
              chat: 回给,
              groupId: 补发计划.groupId,
              groupIndexBase: 补发计划.groupIndexBase,
              batchId: 批号,
              isGroup: 猜群聊(回给),
              at: Date.now(),
              traceId: (rt.活跃Trace表?.get?.(键)?.traceId) || 新traceId(),
              msgId: (rt.活跃Trace表?.get?.(键)?.msgId) || '',
              receivedAtMs: (rt.活跃Trace表?.get?.(键)?.receivedAtMs) || Date.now(),
            })
          记录反杀命中(回给, 出口摘.命中, 出口摘.命中路径)
          记最近已发表情(回给, [图们[0]], 聊天码.get(回给))
          记表情回复结果(回给, 聊天码.get(回给), { hasImage: true })
          记账(`${标签}wx_say 无图但正文补发 → ${回给}：1 张（来源：${兜底.source || 'tag'}）`)
        }
      }
    } else if (提过配图) {
      记账(`${标签}wx_say 无图且正文提及配图未命中（${回给 || '?'}）：${掐短(出口贴.文本 || 正文, 40)}`)
    }
    return { 图们, 兜底, 出口摘, 出口贴, 提过配图 }
  }
  async function 转入消息(来) {
    const 原文字 = String((来 && (来.text ?? 来.content)) || '').trim()
    const 媒体明细 = normalizeInboundMediaItems(来)
    const 图片们 = 媒体明细.map((x) => x.path).filter(Boolean).slice(0, 3)
    const 聊天 = String((来 && (来.chat || 来.chatId)) || '').trim() || '微信'
    const 聊天id = String((来 && 来.chatId) || '').trim()
    const 谁 = String((来 && (来.sender || 来.nickname)) || '').trim()
    const traceId = String((来 && 来.traceId) || '').trim() || 新traceId()
    const msgId = String((来 && (来.msgId || 来.msg_id)) || '').trim()
    const receivedAtMs = Number(来 && 来.receivedAtMs) > 0 ? Math.floor(Number(来.receivedAtMs)) : Date.now()
    if (!原文字 && !图片们.length) return { ok: false, 说: '没有文字也没有图片（body 里给 text / 图片）' }

    // 桥接在入站正文里带了 [表情包#xxxxxxxx]，并额外给了 {handle, path, md5, kind} 元数据。
    // 这里只登记「确实在允许入站目录里的真实文件」；短号在本聊天内才可复发 / 偷图。
    let 入站贴纸 = []
    const 来贴纸 = Array.isArray(来 && 来.表情引用) ? 来.表情引用 : []
    const 文本贴纸 = extractStickerRefs(原文字)
    // 兼容旧桥接 / 手工 /test-inbound：没有 图片明细 时，从 图片 + 图片类型 + 表情引用 合成。
    // 文本里已有 [表情包#xxxxxxxx] 且旧桥接标为表情包但缺元数据时，按图片顺序兜底配对短号。
      if (媒体明细.length && 文本贴纸.refs.length
        && !(Array.isArray(来 && 来.图片明细) && 来.图片明细.length)
        && String((来 && 来.图片类型) || '').includes('表情')) {
      for (let i = 0; i < Math.min(文本贴纸.refs.length, 媒体明细.length); i++) {
        if (!媒体明细[i].handle) 媒体明细[i].handle = 文本贴纸.refs[i]
        if (媒体明细[i].wxKind === 'image' && !来贴纸.length) 媒体明细[i].wxKind = 'sticker'
      }
    }

    let 配置 = 读配置()
    if (!配置.总开关) return { ok: false, 说: '总开关关着 —— 去设置里打开' }

    // 记住「聊天名 → chatId」：出站每条消息都要带它（宿主重启后由聊天表补垫底）。
        if (聊天 && 聊天id) rt.记限Map(聊天码, 聊天, 聊天id, 500)
    const 活跃群聊键 = 聊天码.get(聊天) || 聊天

    // 入站白名单：空 = 谁都能进（默认）；填了只放行名单里的（主人永远放行，不用写进来）
    const 白名单 = 配置.入站白名单 || []
    if (白名单.length) {
      const 来id = String((来 && (来.senderId || 来.sender_id)) || '').trim()
      const 来名 = String((来 && (来.sender || 来.nickname)) || '').trim()
      const 放行 =
        是主人(来id, 来名) || (来id && 白名单.includes(来id)) || (来名 && 白名单.includes(来名))
      if (!放行) {
        记账(`入站白名单拦下一条（${聊天} / ${来名 || 来id || '?'}）：没转进去`)
        return { ok: false, 说: '这个发送者不在入站白名单里 —— 没有转进 DSH' }
      }
    }

    const 是不是群 = String((来 && (来.chatType || 来.type)) || '').includes('group') || 聊天.endsWith('@chatroom')
    // 2026-11-29：/test-inbound 灌进来的测试消息，不许往「最近聊天」里写名字和成员
    const 是测试 = Boolean(来 && 来.测试)

    // 「用量」这种问句不送去烧 token，直接本地查账（谁问回谁的）
    // 走统一净文本提取：群批量壳、前置提示、@点名 用量、/用量 都能命中
    const 问账的 = Boolean(原文字 && isUsageQueryCommand(原文字))
    if (问账的) {
      const 谁id问 = String((来 && (来.senderId || 来.sender_id)) || '').trim()
      const 问的是主人 = 是主人(谁id问, 谁)
      if (配置.试运行) {
        记账(`（试运行）用量查询未入队（${聊天} / ${谁 || '?'}）`)
        return { ok: true, 说: '（试运行）用量查询未入队' }
      }
      if (isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
        记账(`用量查询被屏蔽规则拦下（${聊天} / ${谁 || '?'}）`)
        return { ok: false, 说: `「${聊天}」在屏蔽规则里，不回用量` }
      }
      if (!问的是主人 && !是测试 && 取聊天静音剩余(聊天, 聊天id) > 0) {
        记账(`临时静音中跳过用量查询（${聊天} / ${谁 || '?'}）`)
        return { ok: true, skipped: true, muted: true, 说: '当前聊天处于临时静音中，已跳过用量查询' }
      }
      const 报 = 用量报告(配置, 谁id问, 谁, 问的是主人)
      压队列({ id: 新id(), text: 报, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
      记账(`回了一条用量（${聊天} / ${谁 || '?'}）`)
      return { ok: true, 说: '用量已经排进发件队列' }
    }

    // 主人微信快捷斜杠命令：/?、/状态、/新会话；严守主人身份锁，外人消息直接当普通聊天
    const 谁id令 = String((来 && (来.senderId || 来.sender_id)) || '').trim()
    const 主人令 = !图片们.length && 是主人(谁id令, 谁) ? parseMasterCommand(原文字) : null
    if (主人令) {
      const 反重力看图开 = 配置.看图 !== false && 配置.反重力看图 !== false
      const 取反重力额度短文 = async (cfgObj, { force = false } = {}) => {
        if (!反重力看图开) return ''
        try {
          const snap = await 反重力运行器.refreshUsage(cfgObj, { force })
          if (!snap || !snap.available) return '未检测到 agy.exe'
          const ev = evaluateAgyQuota(snap, {
            minFiveHourPct: cfgObj.反重力五小时保底,
            minWeeklyPct: cfgObj.反重力周保底,
          })
          return String((ev && ev.reason) || '').trim()
        } catch (error) {
          return ''
        }
      }

      if (主人令.kind === 'help') {
        const 额度文 = await 取反重力额度短文(配置, { force: false })
        const 复 = formatMasterHelpReply({
          agyVisionEnabled: 反重力看图开,
          quotaText: 额度文,
        })
        if (!isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
          压队列({ id: 新id(), text: 复, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
        }
        记账(`微信指令帮助菜单（${聊天} / ${谁 || 谁id令 || '主人'}）`)
        return { ok: true, command: 'help', 回复: 复, 说: 复 }
      }

      if (主人令.kind === 'mute') {
        if (主人令.action === 'unmute') {
          清除聊天静音(聊天, 聊天id)
          const 复 = `已解除「${聊天}」的临时静音`
          if (!isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
            压队列({ id: 新id(), text: 复, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
          }
          记账(`微信指令解除临时静音（${聊天} / ${谁 || 谁id令 || '主人'}）`)
          return { ok: true, command: 'mute', muted: false, 回复: 复, 说: 复 }
        }
        设置聊天静音(聊天, 聊天id, 主人令.minutes)
        const 复 = `已将「${聊天}」临时静音 ${主人令.minutes} 分钟（期间仅记日记不回复，可随时发 /静音 恢复）`
        if (!isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
          压队列({ id: 新id(), text: 复, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
        }
        记账(`微信指令临时静音（${聊天} / ${谁 || 谁id令 || '主人'}）：${主人令.minutes} 分钟`)
        return { ok: true, command: 'mute', muted: true, minutes: 主人令.minutes, 回复: 复, 说: 复 }
      }

      if (主人令.kind === 'status') {
        const 额度文 = await 取反重力额度短文(配置, { force: false })
        const 健 = 健康快照(配置, new Map())
        const 心 = 健 && 健.桥接上报 ? 健.桥接上报 : {}
        const 当前目标 = 聊天到会话(聊天, 聊天id)
        let 人设名 = ''
        let 人设引擎 = ''
        let 上下文数 = null
        let 上下文上限 = null
        let 轮数 = null
        let 轮数上限 = null
        if (当前目标) {
          const 人设态 = 取会话人设信息(当前目标, 配置)
          const 引擎 = resolvePersonaEngine(人设态.persona, 配置).engine
          人设名 = String((人设态.persona && 人设态.persona.name) || '').trim()
          人设引擎 = String(引擎 || '').trim()
          const 进度 = readRotationProgress(rt.轮换状态, 会话键(当前目标))
          let 最高轮 = Number(进度.turns) || 0
          let 最高上下文 = Number(进度.contextTokens) || 0
          if (引擎 === 'agy') {
            const vKey = `agy:${decideAgyChatWorker({ isGroup: 是不是群, isMaster: true })}:${(人设态.persona && 人设态.persona.id) || 'default'}:${聊天}`
            const v进度 = readRotationProgress(rt.轮换状态, vKey)
            最高轮 = Math.max(最高轮, Number(v进度.turns) || 0)
            最高上下文 = Math.max(最高上下文, Number(v进度.contextTokens) || 0)
          }
          上下文数 = 最高上下文
          轮数 = 最高轮
          上下文上限 = 配置.轮换上下文上限 == null ? 60000 : 配置.轮换上下文上限
          轮数上限 = 是不是群
            ? (配置.会话膨胀轮数 == null ? 50 : 配置.会话膨胀轮数)
            : (配置.私聊轮换轮数 == null ? 70 : 配置.私聊轮换轮数)
        }
        const 复 = formatMasterStatusReply({
          agyVisionEnabled: 反重力看图开,
          wechatOnline: Boolean(健 && 健.微信在线),
          uiaHealthy: Boolean(健 && 健.UIA存活),
          popouts: Array.isArray(健 && 健.独立子窗) ? 健.独立子窗 : [],
          sentToday: Number(心.sent_today || 心.今日已发 || 0),
          outbox: outbox.length,
          quotaText: 额度文,
          ...(当前目标
            ? {
                personaName: 人设名,
                personaEngine: 人设引擎,
                contextTokens: 上下文数,
                contextCap: 上下文上限,
                turns: 轮数,
                turnCap: 轮数上限,
              }
            : {}),
          muteRemainingMs: 取聊天静音剩余(聊天, 聊天id),
        })
        if (!isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
          压队列({ id: 新id(), text: 复, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
        }
        记账(`微信指令查状态（${聊天} / ${谁 || 谁id令 || '主人'}）`)
        return { ok: true, command: 'status', 回复: 复, 说: 复 }
      }

      if (主人令.kind === 'rotate') {
        let r
        if (主人令.scope === 'all') {
          r = await 执行轮换全部会话({ useDefaultModel: false, clean: 主人令.clean, 触发源: '微信指令' })
        } else {
          const 命中绑 = (配置.绑定 || []).find((b) => b.聊天 === 聊天 || (聊天id && b.聊天 === 聊天id))
          if (命中绑 && 命中绑.会话) {
            r = await 执行轮换绑定会话(命中绑.聊天, {
              useDefaultModel: false,
              clean: 主人令.clean,
              触发源: '微信指令',
              chatId: 聊天id,
            })
          } else if (配置.默认会话) {
            r = await 执行轮换默认会话({ useDefaultModel: false, clean: 主人令.clean, 触发源: '微信指令' })
          } else {
            r = { ok: false, 说: '还没绑定会话 —— 先去设置里选一间「默认会话」' }
          }
        }
        const 复 = formatMasterRotateReply(r)
        if (!isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
          压队列({ id: 新id(), text: 复, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
        }
        记账(`微信指令换新会话（${聊天} / ${谁 || 谁id令 || '主人'}）：${复}`)
        return { ok: Boolean(r && (r.ok || r.partial)), rotated: true, ...r, 回复: 复, 说: 复 }
      }

      if (主人令.kind === 'persona') {
        if (主人令.action === 'list') {
          const 当前目标 = 聊天到会话(聊天, 聊天id)
          const 当前态 = 当前目标 ? 取会话人设信息(当前目标, 配置) : { workspaceId: '', persona: null }
          const 当前工作区 = 当前态.workspaceId ? 工作区列表().find((w) => w.id === 当前态.workspaceId) : null
          const 复 = formatMasterPersonaListReply({
            personas: 配置.人设列表,
            defaultPersonaId: 配置.默认人设,
            currentPersonaId: 当前态.persona ? 当前态.persona.id : '',
            currentWorkspaceTitle: (当前工作区 && (当前工作区.title || 当前工作区.path)) || '',
            isolateMemory: 配置.人设独立记忆 !== false,
          })
          if (!isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
            压队列({ id: 新id(), text: 复, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
          }
          记账(`微信指令查人设（${聊天} / ${谁 || 谁id令 || '主人'}）`)
          return { ok: true, command: 'persona', 回复: 复, 说: 复 }
        }
        const r = await 执行切换人设({
          query: 主人令.target,
          useDefault: 主人令.useDefault,
          scope: 主人令.scope,
          chat: 聊天,
          chatId: 聊天id,
          isGroup: 是不是群,
          keepGroupMemory: 主人令.keepGroupMemory,
          keepDialog: 主人令.keepDialog,
          useDefaultModel: false,
          触发源: '微信指令',
        })
        const 复 = formatMasterPersonaSwitchReply(r)
        if (!isChatOutboundBlocked(配置, 聊天, { chatId: 聊天id, isGroup: 是不是群 })) {
          压队列({ id: 新id(), text: 复, images: [], chat: 聊天, isGroup: 是不是群, at: Date.now(), traceId, msgId, receivedAtMs })
        }
        记账(`微信指令切人设（${聊天} / ${谁 || 谁id令 || '主人'}）：${复}`)
        return { ok: Boolean(r && (r.ok || r.partial)), switchedPersona: true, ...r, 回复: 复, 说: 复 }
      }
    }

    // 记一笔最近聊过谁：设置页「单独绑定 / 不回谁」直接从这份清单里挑，不用自己对着微信手打。
    if (!是测试) 记最近聊天(聊天, 聊天id, 是不是群 ? '群' : '私聊', 谁)

    // 临时静音拦截：主人/群友的用量、主人的 /静音 恢复、/?、/状态、/人设、/新会话 已在上面处理完，
    // 这里只拦普通聊天——期间仅记最近聊天（日记在 Python 侧仍照记），绝不进 DSH 也不回任何消息。
    if (!是测试 && 取聊天静音剩余(聊天, 聊天id) > 0) {
      记账(`临时静音中跳过一条（${聊天} / ${谁 || 谁id令 || '?'}）：未转进 DSH`)
      return { ok: true, skipped: true, muted: true, 说: '当前聊天处于临时静音中，已跳过' }
    }

    let 目标 = 聊天到会话(聊天, 聊天id)
    // 主人句首点名新人设 → 静默切工作区并直接把本条消息转给新人设回复（仅主人生效，不发系统回执）
    if (!是测试 && 是主人(谁id令, 谁) && 配置.主人点名自动切人设 !== false && Array.isArray(配置.人设列表) && 配置.人设列表.length) {
      const 现人设态 = 目标 ? 取会话人设信息(目标, 配置) : { persona: null }
      const 呼唤 = matchMasterAutoSwitchPersona(原文字, 配置.人设列表, {
        currentPersonaId: 现人设态.persona ? 现人设态.persona.id : '',
      })
      if (呼唤 && 呼唤.matched && 呼唤.persona) {
        const 切果 = await 执行切换人设({
          personaId: 呼唤.persona.id,
          scope: 'current',
          chat: 聊天,
          chatId: 聊天id,
          isGroup: 是不是群,
          keepGroupMemory: false,
          keepDialog: false,
          useDefaultModel: false,
          触发源: '主人点名静默',
        })
        if (切果 && 切果.ok && 切果.sessionId) {
          目标 = 切果.sessionId
          记账(`✨ [静默切人设] 主人点名「${呼唤.trigger}」（${聊天}）→「${呼唤.persona.name}」（新会话 ${切果.sessionId}）`)
        } else {
          记账(`⚠ [静默切人设降级] 主人点名「${呼唤.trigger}」切往「${呼唤.persona.name}」失败，留在原会话继续回复：${(切果 && 切果.说) || '未知错误'}`)
        }
      }
    }
    if (!目标) return { ok: false, 说: '还没绑定会话 —— 设置里选一间「默认会话」' }

    let agent = 找agent(目标)
    if (!agent) {
      // 这间会话在磁盘上躺着，只是没被打开 —— 主动恢复一份，不然微信消息根本进不去。
      // 兜底模型按「本会话缓存 → DSH 全局默认」取；有就一起传给 resume，
      // 没有也必须照常 resume（老会话日志里可能已有 model/selection，不能误杀）。
      const 兜底 = resolveSessionModelFallback([
        会话模型记录.get(会话键(目标)),
        读默认模型(),
      ])
      try {
        await ctx.agents.resume({
          resumeSessionId: 目标,
          ...(兜底 ? { agentOptions: 兜底 } : {}),
        })
        agent = 找agent(目标)
        if (agent) {
          记账(
            `会话 ${目标} 原本没开着，已经把它从磁盘唤起来了`
              + (兜底 ? `（兜底模型 ${兜底.provider}/${兜底.model}）` : ''),
          )
        }
      } catch (error) {
        记账(`自动唤醒会话失败（${目标}）：${String((error && error.message) || error)}`)
      }
    }
    if (!agent) return { ok: false, 说: `会话 ${目标} 现在没活着（先在 DSH 里打开它一次）` }

    // 防误杀：老会话日志里可能已有 model/selection / request/header，但 resume 未传
    // agentOptions 时 agent.options.model 仍是 undefined。先读真正生效的模型
    // （agent.model.current() 会优先读持久化选择）；确实没有才补兜底，仍没有才拦。
    if (!读会话当前模型(agent)) {
      const 兜底 = resolveSessionModelFallback([
        会话模型记录.get(会话键(目标)),
        读默认模型(),
      ])
      let 补上了 = false
      if (兜底) {
        try {
          if (agent.model && typeof agent.model.select === 'function') {
            agent.model.select(兜底)
            记会话模型(会话键(目标), 兜底)
            补上了 = Boolean(读会话当前模型(agent))
          }
        } catch (error) {
          记账(`会话 ${目标} 补模型失败：${String((error && error.message) || error)}`)
        }
      }
      if (!补上了) {
        return {
          ok: false,
          说: 兜底
            ? `会话 ${目标} 还没选模型，自动补模型失败：请在 DSH 里打开它选一个可用模型后再发`
            : `会话 ${目标} 还没选模型，DSH 里也没有可用的默认模型：请在 DSH 里打开它选一个可用模型后再发`,
        }
      }
      记账(`会话 ${目标} 没有模型记录，已用兜底模型 ${兜底.provider}/${兜底.model} 补上`)
    }

    const 谁id = String((来 && (来.senderId || 来.sender_id)) || '').trim()
    const 批号 = String((来 && 来.batchId) || '').trim()
    const traceSessionKey = 会话键(目标)
    const 写活跃Trace = () => {
      const 当前键 = 会话键(目标) || traceSessionKey
      if (!当前键 || !rt.活跃Trace表 || typeof rt.活跃Trace表.set !== 'function') return
      rt.活跃Trace表.set(当前键, {
        traceId,
        msgId,
        batchId: 批号,
        receivedAtMs,
        chat: 聊天,
        chatId: 聊天id,
        startedAtMs: Date.now(),
      })
    }
    const 清活跃Trace = () => {
      try {
        if (!rt.活跃Trace表 || typeof rt.活跃Trace表.delete !== 'function') return
        rt.活跃Trace表.delete(traceSessionKey)
        const 当前键 = 会话键(目标)
        if (当前键 && 当前键 !== traceSessionKey) rt.活跃Trace表.delete(当前键)
      } catch {}
    }
    const 主人说的 = 是主人(谁id, 谁)
    const 人设态 = 取会话人设信息(目标, 配置)
    const 当前人设 = 人设态.persona || null
    const 人设引擎 = resolvePersonaEngine(当前人设, 配置)
    const 人设工作区 = 人设态.workspaceId
      ? 工作区列表().find((w) => w.id === 人设态.workspaceId)
      : null
    const 人设工作区路径 = String((人设工作区 && 人设工作区.path) || '').trim()
    const 匿名占位 = !谁id && (!谁 || ['群友', '某人', '系统', '系统消息', '微信里的人'].includes(谁))
    const 署名 = 是不是群 && 谁 ? `${谁}：` : ''

    // 外人轻量人物卡 + 改名检测：只记非主人、非测试、非匿名系统占位（如拍一拍/撤回无 wxid 落成「群友」）；
    // 批量群消息里可能有多人发言（来.batchSenders），全部按 wxid 查一遍，确保改名不漏检。
    const 改名们 = []
    const 画像提示们 = []
    const 匿名名集 = new Set(['群友', '某人', '系统', '系统消息', '微信里的人'])
    const 候查人 = []
    const 查过键 = new Set()
    const 加候查 = (sid, sname) => {
      const id = String(sid || '').trim()
      const nm = String(sname || '').trim()
      const 匿名 = !id && (!nm || 匿名名集.has(nm))
      if (匿名 || 是测试 || 是主人(id, nm)) return
      const key = id || nm
      if (!key || 查过键.has(key)) return
      查过键.add(key)
      候查人.push({ id, nm, key })
    }
    if (Array.isArray(来 && 来.batchSenders)) {
      for (const s of 来.batchSenders) {
        if (s && typeof s === 'object') 加候查(s.wxid || s.senderId || s.sid, s.name || s.sender)
      }
    }
    加候查(谁id, 谁)

    const 现在 = Date.now()
    const 记忆桶 = 取会话记忆桶(目标, 配置)
    const 旧人物表 = 候查人.length ? 读人物卡(记忆桶) : {}
    // 冷处理硬联动：仅在「群聊 + 未点名 + 非主人 + 非测试 + 批内全部发言人均处于冷处理档(mood=cold)」时跳过。
    // 闹别扭（annoyed）绝不跳过；点名、私聊、或批内有任意正常群友一律放行；30 天无再犯自动解除，绝不死锁。
    const 冷判 = shouldColdSkipGroupMessage({
      enabled: 配置.好感冷处理跳过 !== false,
      isGroup: 是不是群,
      isMaster: 主人说的,
      isTest: 是测试,
      atMe: !(来 && 来.atMe === false),
      speakers: 候查人,
      profiles: 旧人物表,
      nowMs: 现在,
    })
    if (冷判.skip) {
      清活跃Trace()
      记账(`[冷处理跳过] 群聊「${聊天}」未点名且发言人（${冷判.reason}）处于冷处理档，跳过本轮`)
      return { ok: true, skipped: true, 说: `对方（${冷判.reason}）处于冷处理档且未点名，已静默跳过` }
    }

    const 画像会话键 = 会话键(目标)
    const 本会话轮 = (会话入站计数.get(画像会话键) || 0) + (是测试 ? 0 : 1)
    if (!是测试) 记有界Map(会话入站计数, 画像会话键, 本会话轮)
    const 本会话画像 = 画像注入记录.get(画像会话键) || new Map()
    const 待记画像 = [] // 真正拼进文案后才落记录，免得主人混批时被吞掉却记成「已注入」
    let 画像省略 = 0
    for (const p of 候查人) {
      const 旧卡 = p.id ? 旧人物表[p.id] : null
      const 改名 = detectProfileRename(旧卡, p.nm)
      if (改名) {
        改名们.push(改名)
        记账(`[改名检测] ${p.id}：「${改名.oldName}」→「${改名.newName}」`)
      }
      const 新卡 = 记人物卡(p.id, p.nm, false, false, 记忆桶, 活跃群聊键)
      const 是Ai号 = isAiPeerAccount(配置, p.id, p.nm)
      if (!是测试 && !hasSubstantiveProfileInfo(新卡)) continue
      const 提示 = formatProfileHint(新卡 || { name: p.nm }, 现在, { isAiAccount: 是Ai号 })
      if (提示 && !画像提示们.includes(提示)) {
        const 判 = shouldInjectProfileHint(本会话画像.get(p.key), 提示, { turn: 本会话轮, now: 现在 })
        if (判.inject) {
          画像提示们.push(提示)
          if (判.next) 待记画像.push([p.key, 判.next])
        } else {
          画像省略 += 1
        }
      }
    }
    if (!是测试 && 候查人.length) 记活跃群友(活跃群聊键, 候查人, 现在)
    // 所有真正进到宿主的发言都在这里按说话人分拣：主人行永远进不了外人样本（是主人() 硬闸），
    // 混合批里送进 DSH 的那一包（主人包 / 被点名的外人包）也都会累计。
    // 注意：桥接日志「混合批：主人 X 行进 DSH，外人 Y 行只记日记」时，外人那几行根本没发到
    // /receive，Node 侧无数据可记；要让这部分也进人物卡，得由 Python 侧补送样本，宿主不越权猜。
    记外人样本并按需总结(候查人, 原文字, 是测试, 记忆桶)
    const 改名提示 = formatRenameNotice(改名们)
    const 现人物表 = !是测试 ? 读人物卡(记忆桶) : {}

    // 通道 B（纯只读）：扫描消息正文里的 @某人 / 直接点名（覆盖主人轮与未发言群友）。
    // 铁律：只注入画像提示，绝不调用 记人物卡（不加 count/不改 lastSeen）、不记活跃群友、不收样本、永不命中主人。
    if (!是测试 && 配置.外人人物卡 !== false && 现人物表 && Object.keys(现人物表).length) {
      const 已查id集 = new Set()
      const 已查名集 = new Set()
      for (const p of 候查人) {
        if (p.id) 已查id集.add(p.id)
        if (p.key) 已查id集.add(p.key)
        if (p.nm) 已查名集.add(p.nm)
      }
      const 提及们 = extractMentionedProfilesFromText(原文字, 现人物表, {
        excludeIds: 已查id集,
        excludeNames: 已查名集,
        isMasterFn: 是主人,
        limit: 5,
      })
      const 提及注入名们 = []
      for (const m of 提及们) {
        if (!m || !m.key || !m.profile) continue
        if (是主人(m.key, m.profile.name)) continue
        if (!是测试 && !hasSubstantiveProfileInfo(m.profile)) continue
        const 是Ai号 = isAiPeerAccount(配置, m.key, m.profile.name)
        const 提示 = formatProfileHint(m.profile, 现在, { isAiAccount: 是Ai号 })
        if (提示 && !画像提示们.includes(提示)) {
          const 判 = shouldInjectProfileHint(本会话画像.get(m.key), 提示, { turn: 本会话轮, now: 现在 })
          if (判.inject) {
            画像提示们.push(提示)
            if (判.next) 待记画像.push([m.key, 判.next])
            提及注入名们.push(`${m.profile.name || m.key}(${m.matchedBy})`)
          } else {
            画像省略 += 1
          }
        }
      }
      if (提及注入名们.length) {
        记账(`[熟人画像] 正文提及注入（${主人说的 ? '主人轮' : '群友轮'}）：${提及注入名们.join('、')}`)
      }
    }

    const 画像 = 画像提示们.join('\n')
    const 谁卡 = !主人说的 && !是测试 && !匿名占位
      ? ((谁id && 现人物表[谁id]) || (谁 && 现人物表[谁]) || null)
      : null
    const 谁展示 = !主人说的 && !是测试 && !匿名占位 && 谁
      ? resolveSpeakerDisplayName(谁, 谁卡, 现在)
      : { display: 谁 || '', usedNickname: false, cooled: false }
    const 显示署名 = 是不是群 && 谁展示.display ? `${谁展示.display}：` : 署名

    let 文字 = 原文字
    if (是不是群 && !是测试 && 现人物表 && Object.keys(现人物表).length) {
      文字 = annotateIncomingSpeakerNames(文字, {
        profiles: 现人物表,
        nowMs: 现在,
      })
    }
    if (图片们.length) {
      const 原图类型 = String((来 && 来.图片类型) || '图片').trim()
      let 逐图结果 = []
      if (配置.看图 !== false) {
        try {
          const 结果 = await 描述图片明细们(媒体明细, 配置, 记账, { ...宿主看图选项(配置), traceId, logger: rt.log })
          if (Array.isArray(结果)) 逐图结果 = 结果
        } catch (error) {
          记账(`看图出错：${String((error && error.message) || error)}`)
        }
      }
      const 结果按路径 = new Map()
      for (const r of 逐图结果) {
        if (r && r.path) 结果按路径.set(String(r.path), r)
      }
      const 贴纸会话 = 贴纸会话键(聊天, 聊天id) || 聊天 || ''
      const 生成引用Handle = (real, md5, 优先 = '') => {
        let handle = normalizeStickerHandle(优先)
        if (!handle) {
          const h = String(md5 || 算文件Md5(real) || '').toLowerCase()
          handle = h ? h.slice(0, 8) : randomBytes(4).toString('hex')
        }
        if (!/^[0-9a-f]{8}$/.test(handle)) handle = randomBytes(4).toString('hex')
        if (贴纸会话) {
          const key = 贴纸表键(贴纸会话, handle)
          const 旧贴 = 贴纸引用表.get(key)
          const 旧参 = 参考图引用表.get(key)
          if ((旧贴 && 旧贴.path && 旧贴.path !== real)
            || (旧参 && 旧参.path && 旧参.path !== real)) {
            handle = randomBytes(4).toString('hex')
          }
        }
        return handle
      }
      const 特殊标签 = (wxKind, rawType) => {
        if (wxKind === 'doc_page' || /文档|PDF/i.test(rawType)) return '扫描文档/PDF页面'
        if (wxKind === 'video_grid' || rawType.includes('视频画面拼图')) return '一段视频的关键帧画面拼图'
        if (wxKind === 'finder_cover' || rawType.includes('视频号封面')) return '这条视频号的封面图（仅封面，可顺着封面和文案聊）'
        if (wxKind === 'video_cover' || rawType.includes('视频封面')) return '视频封面缩略图'
        return '一张图片'
      }
      const 汇总们 = []
      const 参考图项 = []
      for (let i = 0; i < 媒体明细.length; i++) {
        const item = 媒体明细[i]
        const path = item.path
        const wxKind = item.wxKind
        const r = 结果按路径.get(String(path)) || null
        const desc = (r && r.ok && r.desc) ? String(r.desc) : ''
        const category = String((r && r.category) || 'other')
        const sender = item.sender || 谁
        const 分支 = classifyInboundMediaBranch({
          wxKind,
          category,
          staticMemeCandidate: item.staticMemeCandidate,
          静态梗图可偷: 配置.静态梗图可偷,
        })
        let 标签 = '一张图片'
        let 尾注 = ''
        if (分支 === 'sticker') {
          // 分支 A：原生表情包
          标签 = '一个表情包'
          const real = 安全贴纸路径(path, { allowImages: false })
          if (real) {
            const md5 = item.md5 || 算文件Md5(real)
            const handle = 生成引用Handle(real, md5, item.handle)
            if (handle) {
              入站贴纸.push({
                handle, path: real, md5, kind: 'sticker',
                sender, caption: desc,
              })
              尾注 = `，表情包引用 [表情包#${handle}]`
            }
          }
        } else if (分支 === 'meme_image') {
          // 分支 B：普通图片经 VLM 确认为静态梗图，升格进贴纸表（同时保留参考图）
          标签 = '一张静态梗图（图片形式）'
          const real = 安全贴纸路径(path, { allowImages: true }) || 安全参考图路径(path)
          if (real) {
            const md5 = item.md5 || 算文件Md5(real)
            const handle = 生成引用Handle(real, md5, item.handle)
            if (handle) {
              const 条 = { handle, path: real, md5, sender, caption: desc }
              入站贴纸.push({ ...条, kind: 'image' })
              参考图项.push({ handle, path: real, md5, sender, caption: desc })
              尾注 = `，表情包引用 [表情包#${handle}]`
            }
          }
        } else if (分支 === 'image') {
          // 分支 C：非梗图普通图片（截图 / 照片 / 插画 / 其他），只进参考图表，绝不进贴纸表
          标签 = category === 'screenshot'
            ? '一张截图'
            : category === 'photo'
              ? '一张照片'
              : category === 'illustration'
                ? '一张插画'
                : '一张图片'
          const real = 安全参考图路径(path)
          if (real) {
            const md5 = item.md5 || 算文件Md5(real)
            const handle = 生成引用Handle(real, md5, '')
            if (handle) {
              参考图项.push({ handle, path: real, md5, sender, caption: desc })
              尾注 = `，图引用 ${`[图#${handle}]`}`
            }
          }
        } else {
          // 分支 D：特殊媒体图（文档扫描页 / 视频拼图 / 封面等），只进参考图表
          标签 = 特殊标签(wxKind, 原图类型)
          const real = 安全参考图路径(path)
          if (real) {
            const md5 = item.md5 || 算文件Md5(real)
            const handle = 生成引用Handle(real, md5, '')
            if (handle) {
              参考图项.push({ handle, path: real, md5, sender, caption: desc })
              尾注 = `，图引用 ${`[图#${handle}]`}`
            }
          }
        }
        const 摘要 = desc
          ? `[对方发来${标签}：${desc}${尾注}]`
          : `[对方发来${标签}${配置.看图 === false ? '' : '，没看清内容'}${尾注}]`
        汇总们.push({ summary: 摘要, wxKind: 分支, isQuote: Boolean(item.isQuote) })
      }
      if (入站贴纸.length) 记贴纸引用(聊天, 聊天id, 入站贴纸, { sender: 谁 })
      if (参考图项.length) 记参考图引用(聊天, 聊天id, 参考图项, { sender: 谁 })
      // 群热图自动偷：同一群同一张图（按 MD5）被不同人发 >= 阈值 或累计 >= 阈值+1 次，静默入库。
      if (!是测试 && 入站贴纸.length && (配置.偷图模式 || 'auto') === 'auto') {
        try {
          let 偷库 = 读偷图库()
          let 库变 = false
          const 待热偷 = []
          for (const st of 入站贴纸) {
            const md5 = st.md5 || 算文件Md5(st.path)
            if (!md5) continue
            const sha1 = 算文件Sha1(st.path)
            if (isStickerBlocked(偷库, { md5, sha1 })) continue
            const 热 = recordStickerHeat(偷库, {
              md5,
              chat: 聊天,
              chatId: 聊天id,
              sender: 谁,
              senderId: String((来 && 来.senderId) || ''),
              nowMs: Date.now(),
            }, { threshold: 配置.热图自动偷阈值 || 2, markAttempted: false })
            偷库 = 热.store
            库变 = true
            if (热.hot) {
              const 条 = 取贴纸引用(聊天, 聊天id, st.handle)
              待热偷.push({
                st,
                md5,
                caption: (条 && 条.caption) || '',
                热,
              })
            }
          }
          if (待热偷.length && 待热偷[0].热 && 待热偷[0].热.heatKey && 偷库.heat[待热偷[0].热.heatKey]) {
            偷库.heat[待热偷[0].热.heatKey].autoAttempted = true
            库变 = true
          }
          if (库变) 写偷图库(偷库)
          if (待热偷.length) {
            // 后台异步入库，绝不阻塞当前回复链路；每次最多自动偷 1 张防刷屏。
            const 首 = 待热偷[0]
            const 热人设 = 目标 ? (取会话人设信息(目标, 配置).persona || null) : null
            void 执行偷表情({
              聊天,
              聊天id,
              handle: 首.st.handle,
              path: 首.st.path,
              md5: 首.md5,
              description: 首.caption,
              sender: 谁,
              source: 'auto',
              ignoreCooldown: true,
              personaId: (热人设 && 热人设.id) || '',
              personaName: (热人设 && 热人设.name) || '',
            }).catch(() => {})
          }
        } catch (error) {
          记账(`热图自动偷异常：${String((error && error.message) || error)}`)
        }
      }
      文字 = injectMediaDescriptionsIntoText(文字, 汇总们)
    }

    let 文案 = `${显示署名}${文字}`
    if (!主人说的 && !是测试 && !匿名占位) {
      文案 = `[非主人] ${文案}`
    }
    // OPT-03：群聊中主人 @其他群友 且未点名本机/当前人设时，给本条入站文案加一行旁观轻提示（不硬拦截、不写记忆）。
    if (!是测试 && 是不是群 && 主人说的) {
      const 原始文案 = String(原文字 || '')
      const 轻提示名集 = []
      const 轻加名 = (x) => {
        const s = String(x == null ? '' : x).trim()
        if (s && !轻提示名集.some((y) => y.toLowerCase() === s.toLowerCase())) 轻提示名集.push(s)
      }
      轻加名(来 && 来.selfNick)
      轻加名(rt.当前本机微信名)
      const 全局点名词 = 配置 && 配置.点名触发词
      if (Array.isArray(全局点名词)) {
        for (const w of 全局点名词) 轻加名(w)
      } else if (typeof 全局点名词 === 'string') {
        for (const w of 全局点名词.split(/[,，、\s]+/)) 轻加名(w)
      }
      if (当前人设) {
        const 人设点名词 = Array.isArray(当前人设.mentionWords) ? 当前人设.mentionWords : []
        for (const w of 人设点名词) 轻加名(w)
        const 人设别名 = Array.isArray(当前人设.aliases) ? 当前人设.aliases : []
        for (const w of 人设别名) 轻加名(w)
        轻加名(当前人设.name)
      }
      const 低文案 = 原始文案.toLowerCase()
      const 点名了自己 = Boolean(来 && 来.atMe) || 轻提示名集.some((n) => n && 低文案.includes(n.toLowerCase()))
      if (!点名了自己) {
        const 提及其他 = []
        const atPat = /(?:^|[^\w])[@＠]\s*([^\s@＠，,。.!！?？:：;；、)\]}）】》]{1,32})/g
        let atMatch
        while ((atMatch = atPat.exec(原始文案)) !== null) {
          const 名 = String(atMatch[1] || '').trim()
          if (!名) continue
          const 是自名 = 轻提示名集.some((n) => n.toLowerCase() === 名.toLowerCase())
          if (!是自名 && !提及其他.includes(名)) 提及其他.push(名)
        }
        if (提及其他.length) {
          文案 = `[旁观提示：主人正在 @群友 聊天，没叫你时优先直接输出 [不回]，别抢话]\n${文案}`
        }
      }
    }
    if (!是测试) {
      if (画像) {
        文案 = `${画像}\n${文案}`
        for (const [k, v] of 待记画像) 本会话画像.set(k, v)
        限有界Map(本会话画像)
        记有界Map(画像注入记录, 画像会话键, 本会话画像)
      }
      if (画像省略) 记账(`[熟人画像] 本会话近期已注入过，省略 ${画像省略} 条`)
    }
    if (改名提示) 文案 = `${改名提示}\n${文案}`
    // 按这间会话实际装了哪套 B 站看片工具给提示；都没装就不提示，免得模型去调不存在的工具。
    const 需要媒体提示 = /https?:\/\/|b23\.tv|bili2233\.cn|BV[0-9A-Za-z]{10}|\bav\d{1,12}\b/i.test(文字)
    if (需要媒体提示) {
      let B站工具 = false
      try {
        const reg = ctx.tools && typeof ctx.tools.view === 'function' ? ctx.tools.view(agent) : null
        if (reg) {
          const names = typeof reg[Symbol.iterator] === 'function'
            ? [...reg].map((x) => (typeof x === 'string' ? x : String((x && (x.name || x.id)) || '')))
            : (typeof reg.keys === 'function' ? [...reg.keys()] : [])
          // 内置看片工具优先于旧 bili_humanism / her。
          const 内置开 = !(配置 && 配置.B站内置看片 === false)
          if (内置开 && (names.includes('wx_bili_read') || names.includes('wx_bili_zoom'))) B站工具 = 'native'
          else if (names.includes('bili_humanism_read')) B站工具 = 'humanism'
          else if (names.includes('her_watch') || names.includes('her_transcript')) B站工具 = 'her'
        } else {
          // 工具表拿不到时按配置兜底：内置看片默认开（未显式 false 即 native），关闭则回退旧 humanism 提示。
          B站工具 = (配置 && 配置.B站内置看片 !== false) ? 'native' : 'humanism'
        }
      } catch (error) {
        B站工具 = (配置 && 配置.B站内置看片 !== false) ? 'native' : 'humanism'
      }
      const 媒体提示 = buildMediaToolHint(文字, { biliTool: B站工具 })
      if (媒体提示) 文案 = `${文案}\n${媒体提示}`
    }

    // 表情包短引用使用说明：同一会话仅首轮收到表情包时轻提示 1 次，后续轮次静默（正文已有 [表情包#xxxxxxxx]）。
    if (!是测试 && 入站贴纸.length) {
      const 已提 = 已提示贴纸会话.has(画像会话键)
      const 贴纸人设 = 目标 ? (取会话人设信息(目标, 配置).persona || null) : null
      const 贴纸提示 = buildStickerRefHint(入站贴纸.map((x) => x.handle), {
        stealEnabled: (配置.偷图模式 || 'auto') !== 'off',
        brief: 已提,
        stealPreference: (贴纸人设 && 贴纸人设.stealPreference) || '',
        personaName: (贴纸人设 && 贴纸人设.name) || '',
      })
      if (贴纸提示) {
        文案 = `${文案}\n${贴纸提示}`
        记有界Set(已提示贴纸会话, 画像会话键)
      }
    }

    // 表情包 2+3 融合：连续几轮真实文字回复都没带图时，在提示末尾附上精简候选（上限 4 个降噪）。
    // 偷图反杀回流：优先给「我的收藏 / 刚从本群偷的图」留 1~2 个专属槽位。
    if (!是测试 && 表情开关() && rt.表情表.length > 0) {
      const 轻推间隔 = Number(配置.表情包轻推轮数)
      if (Number.isFinite(轻推间隔) && 轻推间隔 > 0) {
        const 键轻推 = 表情轻推键(聊天, 聊天id)
        const 判 = shouldNudgeMeme(读表情轻推态(键轻推), { every: 轻推间隔 })
        if (判.nudge) {
          const 偷库 = 读偷图库()
          const 轻推表情 = 取会话表情表(目标, 配置)
          const 轻推人设态 = 取会话人设信息(目标, 配置)
          const 轻推偷库 = filterStolenItemsForPersona(偷库.items, {
            personaId: (轻推人设态.persona && 轻推人设态.persona.id) || '',
            defaultPersonaId: 配置.默认人设,
            isolateStolen: !(配置.人设独立记忆 === false),
          })
          const 候选 = pickMemeNudgeCandidates(文字, 轻推表情, {
            limit: 4,
            stolenSlots: 1,
            avoidKeys: 取最近表情避重(聊天, 聊天id),
            rng: Math.random,
            stolenItems: 轻推偷库,
            currentChat: 聊天,
            currentChatId: 聊天id,
            preferUserPack: true,
            returnMeta: true,
          })
          const 提示 = buildMemeNudgeHint(候选)
          if (提示) {
            文案 = `${文案}\n${提示}`
            写表情轻推态(键轻推, 判.state)
            const 偷数 = 候选.filter((x) => x && x.stolen).length
            记账(`表情包轻推（${聊天}）：附 ${候选.length} 个候选${偷数 ? `（含 ${偷数} 张收藏偷图）` : ''}`)
          }
        }
      }
    }

    // ⚠ 权限：只有主人能让它动电脑。外人说的话，这一轮所有工具都会被闸掉。
    // 2026-11-29：闸改成在「这一轮开始」时按它自己的来源设（见 收到事件 的 user/message），
    // 不再在这里（入队时）改 —— 排队进来的下一包不能改正在跑的这轮。
    let 键 = 会话键(目标)
    const 交接前沿 = { groupExcerpt: '', dialogHandoff: '' }
    let 交接已消费 = false
    let 交接原存在 = false
    let 交接原快照 = null
    if (待交接前言.has(键)) {
      const 原始值 = 待交接前言.get(键)
      交接已消费 = true
      交接原存在 = true
      交接原快照 = Array.isArray(原始值) ? 原始值.slice() : 原始值
      const 列表 = Array.isArray(原始值) ? 原始值 : [原始值]
      const nowH = Date.now()
      const 有效列 = 列表.filter((x) => x && (typeof x === 'string' || !x.at || nowH - Number(x.at) <= 3600_000))
      let 消费Idx = -1
      for (let i = 0; i < 有效列.length; i++) {
        const 项 = 有效列[i]
        if (typeof 项 === 'string') {
          消费Idx = i
          交接前沿.dialogHandoff = 项 || ''
          break
        }
        const 匹配聊 = !项.targetChat || 项.targetChat === 聊天
        if (!匹配聊) continue
        交接前沿.groupExcerpt = String(项.groupExcerpt || '')
        交接前沿.dialogHandoff = String(项.dialogHandoff || '')
        消费Idx = i
        break
      }
      if (消费Idx >= 0) 有效列.splice(消费Idx, 1)
      if (有效列.length) 待交接前言.set(键, 有效列)
      else 待交接前言.delete(键)
    }
    const 停机衔接 = sanitizeLoneSurrogates(String((来 && 来.startupGapContext) || '').trim()).slice(0, 1800)
    // 画图待回执在引擎分流前消费即可（DSH / AGY 都应看到回执）；
    // 协议与基座注入统一迁入 投递到DSH 内部，仅在真正走 DSH 时拼装与记位。
    let 回执已消费 = false
    let 回执原快照 = null
    if (!是测试) {
      const 待回执列表 = 画图待回执表.get(聊天)
      if (待回执列表 && 待回执列表.length) {
        回执已消费 = true
        回执原快照 = 待回执列表.slice()
        画图待回执表.delete(聊天)
        const 有效回执 = 待回执列表.filter((item) => Date.now() - item.at <= 30 * 60 * 1000)
        if (有效回执.length) {
          const 回执行 = 有效回执.map((item) => {
            const 媒 = item.isVideo ? '视频' : '图片'
            const 摘 = item.promptPreview ? `（${item.promptPreview}）` : ''
            return `[系统回执：你刚才异步生成的${媒}${摘}已成功生成并发送到当前微信聊天。]`
          })
          文案 = `${文案}\n${回执行.join('\n')}`
        }
      }
    }
    const 回滚交接与回执 = () => {
      if (交接已消费) {
        if (交接原存在) 待交接前言.set(键, 交接原快照)
        else 待交接前言.delete(键)
        交接已消费 = false
      }
      if (回执已消费) {
        画图待回执表.set(聊天, 回执原快照)
        回执已消费 = false
      }
    }
    if (!是测试) 记最近入站(键, 谁 || 聊天, 原文字)

    // OPT-2-09：停机补拉 + 交接前沿（dialogHandoff / groupExcerpt）三路统一按 1800 字预算分配，
    // 避免停机近况与轮换交接重叠堆爆上下文。
    const 交接预算 = composeBootContextWithBudget({
      missedSummary: 停机衔接,
      dialogHandoff: 交接前沿.dialogHandoff,
      groupExcerpt: 交接前沿.groupExcerpt,
      maxChars: 1800,
    })
    const 交接前缀块 = []
    if (交接预算.parts.dialogHandoff) 交接前缀块.push(交接预算.parts.dialogHandoff)
    if (交接预算.parts.groupExcerpt) 交接前缀块.push(交接预算.parts.groupExcerpt)
    if (交接前缀块.length) 文案 = `${交接前缀块.join('\n\n')}\n\n${文案}`
    const 基础文案 = 文案
    const 带停机文案 = 交接预算.parts.missedSummary
      ? `【重启/停机前后微信最近聊过（请自然接上，勿提重启）】\n${交接预算.parts.missedSummary}\n\n${基础文案}`
      : 基础文案

    const 投递到DSH = async (送入文本) => {
      // 兜底：任何发往 DSH 的入站文本（含交接前言、群记忆、用户消息）都不得含孤立代理。
      送入文本 = sanitizeLoneSurrogates(送入文本)
      写活跃Trace()
      // 首轮始终注入共享微信桥运行协议（不污染测试轮），并在每 25 轮或长会话压缩骤降时兜底重注；
      // 同时仅在无 / 过短 AGENTS.md 时额外注入纯兜底默认性格。
      // 运行协议独立于「内置聊天基座」兜底性格开关，始终 enabled: true。
      if (!是测试) {
        const 基座工作区 = 找工作区详情(目标, true)
        const 基座信息 = 工作区Agents信息(基座工作区 && 基座工作区.path)
        const 协议进度 = readRotationProgress(rt.轮换状态, 键)
        const 当前上下文Token = Number(协议进度 && 协议进度.contextTokens) || 0
        const 上轮上下文Token = Number(上轮上下文Token表.get(键)) || 0
        const 协议判定 = shouldInjectBridgeProtocol({
          enabled: true,
          alreadyInjected: 已注入协议会话.has(键),
          turnsSinceInject: 协议注入后轮数表.get(键) || 0,
          reInjectEveryTurns: 25,
          prevContextTokens: 上轮上下文Token,
          currentContextTokens: 当前上下文Token,
        })
        if (协议判定.inject) {
          const compactMode = 协议判定.reason === 'turn_interval'
          const 协议全文 = buildBridgeProtocolPrompt({
            masterDisplayName: 配置.主人显示名 || '',
            isGroup: 是不是群,
            memeEnabled: 表情开关(),
            stealEnabled: (配置.偷图模式 || 'auto') !== 'off',
            drawEnabled: Boolean(配置.允许画图),
            remindEnabled: true,
            selfAccountName: rt.当前本机微信名 || '',
            compact: compactMode,
          })
          送入文本 = `[系统微信桥运行协议]\n${协议全文}\n\n${送入文本}`
          已注入协议会话.add(键)
          记有界Map(协议注入后轮数表, 键, 0)
          记账(`已为会话 ${键} 注入微信桥运行协议（${协议判定.reason}）`)
        } else if (已注入协议会话.has(键)) {
          记有界Map(协议注入后轮数表, 键, (协议注入后轮数表.get(键) || 0) + 1)
        }
        if (当前上下文Token > 0) 记有界Map(上轮上下文Token表, 键, 当前上下文Token)
        if (shouldInjectChatBase({
          enabled: 配置.内置聊天基座 !== false,
          hasAgentsMd: 基座信息.exists,
          agentsMdLength: 基座信息.length,
          alreadyInjected: 已注入基座会话.has(键),
        })) {
          送入文本 = `[系统内置默认聊天性格（工作区暂无 AGENTS.md，自动启用默认性格）]\n${DEFAULT_PERSONA_FALLBACK}\n\n${送入文本}`
          已注入基座会话.add(键)
          记账(`已为会话 ${键} 首轮注入默认聊天性格`)
        }
        const 中文思考锚 = buildChineseThinkAnchor(已锚定中文思考会话.has(键))
        if (中文思考锚) {
          送入文本 = `${送入文本}\n${中文思考锚}`
          已锚定中文思考会话.add(键)
        }
        // selfAccountName 已由 buildBridgeProtocolPrompt 统一带入，不再重复拼接账号名后缀。
        if (rt.当前本机微信名) 已锚定账号名会话.add(键)
        送入文本 = sanitizeLoneSurrogates(送入文本)
      }
      挂工具闸(agent, 键)
      let 已消费测试标记 = false
      try {
        const turnToken = 新id()
        await agent.followup({
          id: 新id(),
          role: 'user',
          content: [{ type: 'text', text: 送入文本 }],
          source: {
            kind: 'wechat',
            turnToken,
            isTest: 是测试,
            fromMaster: 主人说的,
            sender: 谁id || 谁 || '',
            senderId: 谁id || '',
            senderName: 谁 || 聊天,
            atMe: !(来 && 来.atMe === false),
            chat: 聊天,
            batchId: 批号,
            traceId,
            msgId,
            receivedAtMs,
            text: String(原文字 || ''),
            memoryBucket: String(记忆桶 || ''),
          },
        })
        已消费测试标记 = true
        const 目标键 = 会话键(目标)
        唤醒时间.set(目标键, Date.now())
        // 仅在宿主尚未触发对应 user/message 事件、且本轮尚未进入或结束时做兼容性兜底；
        // 避免 followup 晚于 turn/end 或并发入站时覆写 轮来源/回给表 导致跨群串发或 GUI 外泄。
        if (!已见入站Token.has(turnToken) && !轮来源.has(目标键)) {
          轮来源.set(目标键, 'wechat')
          回给表.set(目标键, 聊天)
          回批表.set(目标键, { chat: 聊天, batchId: 批号 })
          if (是测试) 测试轮.set(目标键, (测试轮.get(目标键) || 0) + 1)
          else {
            当前原话.set(目标键, String(原文字 || ''))
            当前说话人.set(目标键, {
              id: 谁id,
              name: 谁 || 聊天,
              点我: !(来 && 来.atMe === false),
              chat: 聊天,
              batchId: 批号,
              text: String(原文字 || ''),
              memoryBucket: String(记忆桶 || ''),
            })
          }
        }
        if (ctx.sessions && typeof ctx.sessions.flush === 'function') {
          void Promise.resolve(ctx.sessions.flush(agent.session)).catch(() => {})
        }
        记账(`收到微信（${聊天}）→ 转进 DSH：「${掐短(送入文本, 50)}」`)
        try {
          rt.log?.info?.('inbound', `收到微信（${聊天}）→ 转进 DSH`, {
            traceId,
            event: 'inbound.route',
            fields: {
              traceId,
              msgId,
              batchId: 批号,
              chat: 聊天,
              sessionKey: 键,
              decision: 'inject',
              costMs: Math.max(0, Date.now() - receivedAtMs),
            },
          })
        } catch (error) {}
        return { ok: true, 说: '转进去了，它会照常开一轮' }
      } catch (error) {
        清活跃Trace()
        回滚交接与回执()
        if (是测试 && 已消费测试标记) {
          const 退 = (测试轮.get(键) || 0) - 1
          if (退 > 0) 测试轮.set(键, 退)
          else 测试轮.delete(键)
        }
        return { ok: false, 说: `followup 失败：${String((error && error.message) || error)}` }
      }
    }

    const 投递到反重力 = async (送入文本) => {
      // 自动化测试轮继续走 DSH 的固定话术，绝不把测试内容交给 ACP 真的发进微信。
      if (是测试 || !当前人设 || 人设引擎.engine !== 'agy') return await 投递到DSH(送入文本)

      const bin = resolveAgyBinary(配置.反重力路径)
      if (!bin.ok) {
        记账(`[反重力对话] 找不到 agy，回落 DSH 同人设会话（${bin.reason || '未检测到 agy'}）`)
        return await 投递到DSH(送入文本)
      }
      let origin = ''
      try {
        origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '').replace(/\/$/, '')
      } catch (error) {}
      if (!origin) {
        记账('[反重力对话] 拿不到 DSH 本地地址，回落 DSH 同人设会话')
        return await 投递到DSH(送入文本)
      }

      let quota = null
      try {
        const usageSnap = await 反重力运行器.refreshUsage(配置, { force: false })
        quota = evaluateAgyQuota(usageSnap, {
          minFiveHourPct: 配置.反重力五小时保底,
          minWeeklyPct: 配置.反重力周保底,
        })
      } catch (error) {
        记账(`[反重力对话] 额度检查失败，回落 DSH 同人设会话（${String((error && error.message) || error)}）`)
        return await 投递到DSH(送入文本)
      }
      if (!quota || !quota.allowed) {
        记账(`[反重力对话] 触发保底水位回落 DSH 同人设会话（${(quota && quota.reason) || '额度不可用'}）`)
        return await 投递到DSH(送入文本)
      }

      const workerKind = decideAgyChatWorker({ isGroup: 是不是群, isMaster: 主人说的 })
      const chatKey = `${workerKind}:${String(当前人设.id || 'default')}:${聊天}`
      let 键集 = agyChatKeysByChat.get(聊天)
      if (!键集) {
        键集 = new Set()
      }
      记有界Set(键集, chatKey)
      记有界Map(agyChatKeysByChat, 聊天, 键集)

      // 立即释放 /receive，后台跑 ACP；任何失败都在后台无缝回落 DSH。
      void 运行反重力一轮({
        送入文本: 基础文案,
        persona: 当前人设,
        engineCfg: 人设引擎,
        workspacePath: 人设工作区路径,
        聊天,
        聊天id,
        批号,
        谁,
        谁id,
        主人说的,
        是不是群,
        目标,
        agent,
        atMe: !(来 && 来.atMe === false),
        missedSummary: 停机衔接,
        fallbackDsh: () => {
          配置 = 读配置()
          const 新目标 = 聊天到会话(聊天, 聊天id)
          const 新agent = 新目标 ? 找agent(新目标) : null
          if (新目标 && 新agent) {
            目标 = 新目标
            agent = 新agent
            键 = 会话键(目标)
          }
          return 投递到DSH(带停机文案)
        },
        原文字,
        记忆桶,
        traceId,
        msgId,
        receivedAtMs,
      }).catch((error) => {
        记账(`[反重力对话] 后台任务未捕获异常：${String((error && error.message) || error)}`)
      })
      清活跃Trace()

      return {
        ok: true,
        engine: 'agy',
        worker: workerKind,
        说: `已交由反重力 ACP（${当前人设.name || 当前人设.id} / ${workerKind}）处理`,
      }
    }

    写活跃Trace()
    return await 投递到反重力(带停机文案)
  }

  // ---------- 盯会话：把最后一句丢进队列 ----------

  function 收到事件(session, event) {
    const 配置 = 读配置()
    const 键 = 会话键(session && session.id)
    const 当前Trace = rt.活跃Trace表 && typeof rt.活跃Trace表.get === 'function' ? rt.活跃Trace表.get(键) : null
    const traceId = (当前Trace && 当前Trace.traceId) || ''
    const 刚换态 = 刚轮换旧会话.get(键)
    const 旧会话在途放行 = Boolean(
      刚换态
      && Date.now() <= 刚换态.until
      && event
      && (event.type === 'assistant/message' || event.type === 'turn/end'),
    )
    const 绑着 =
      (配置.绑定 || []).some((b) => 会话键(b.会话) === 键) ||
      (配置.默认会话 && 会话键(配置.默认会话) === 键) ||
      旧会话在途放行
    try {
      const 型 = event && event.type
      if (型 === 'turn/end' || 型 === 'assistant/message' || 型 === 'user/message') {
        try {
          if (rt.log && typeof rt.log.debug === 'function') {
            rt.log.debug('inbound', `[事件] ${型} 会话=${键 || '(空)'} 绑着=${绑着}`, {
              traceId,
              event: 'session.event',
              fields: { traceId, eventType: 型, sessionKey: 键, bound: 绑着 },
            })
          } else if (型 === 'turn/end' || 型 === 'assistant/message') {
            记账(`[事件] ${型} 会话=${键 || '(空)'} 绑着=${绑着}`)
          }
        } catch (e) {}
      }
    } catch (error) {}
    // 2026-12-01：先记模型，再判绑定。轮换时 sc.selectModel 触发的 model/selection
    // 往往早于切绑；旧顺序把它整条丢掉，新会话下次唤醒就没有模型兜底。
    if (event && event.type === 'model/selection') {
      const md = (event && event.data) || {}
      记会话模型(键, md)
    }
    if (!绑着) return

    if (event && event.type === 'model/selection') return

    if (event && event.type === 'user/message') {
      const p = (event.data && (event.data.message || event.data)) || {}
      const src = p.source && p.source.kind ? String(p.source.kind) : ''
      if (src) {
        try {
          const 异常来源 = /error|fail|exception/i.test(src)
          if (rt.log && typeof rt.log[异常来源 ? 'error' : 'debug'] === 'function') {
            const srcTraceId = String((p.source && p.source.traceId) || traceId || '')
            rt.log[异常来源 ? 'error' : 'debug']('inbound', `[来源] src=${src}`, {
              traceId: srcTraceId,
              event: 'session.event',
              fields: { traceId: srcTraceId, eventType: 'user/message', src },
            })
          } else if (异常来源) {
            记账(`[来源] src=${src}`)
          }
        } catch (e) {}
      }
      if (src === 'wechat' && p.source) {
        if (p.source.traceId && rt.活跃Trace表 && typeof rt.活跃Trace表.set === 'function') {
          const 旧 = rt.活跃Trace表.get(键) || {}
          rt.活跃Trace表.set(键, {
            ...旧,
            traceId: String(p.source.traceId),
            msgId: String(p.source.msgId || 旧.msgId || ''),
            batchId: String(p.source.batchId || 旧.batchId || ''),
            receivedAtMs: Number(p.source.receivedAtMs) > 0 ? Number(p.source.receivedAtMs) : (旧.receivedAtMs || Date.now()),
            chat: String(p.source.chat || 旧.chat || ''),
            chatId: String(旧.chatId || ''),
            startedAtMs: 旧.startedAtMs || Date.now(),
          })
        }
        本轮已退测试轮.delete(键)
        if (p.source.isTest) {
          测试轮.set(键, (测试轮.get(键) || 0) + 1)
        }
        if (p.source.turnToken) {
          已见入站Token.add(String(p.source.turnToken))
          while (已见入站Token.size > 500) {
            const first = 已见入站Token.values().next().value
            if (!first) break
            已见入站Token.delete(first)
          }
        }
        唤醒时间.set(键, Date.now())
        if (p.source.chat) {
          回给表.set(键, String(p.source.chat))
        }
        if (p.source.batchId) {
          // 2026-11-30：跟着每一条微信入站消息刷新「这一轮属于哪一批」，
          // 比只靠 转入消息 时的 Map 更贴近事件本身（混合批两包连着来时不至于串批）。
          回批表.set(键, {
            chat: String(p.source.chat || ''),
            batchId: String(p.source.batchId || ''),
          })
        } else if (p.source.chat) {
          回批表.delete(键)
        }
        // 2026-12-06：混合批连发多包时，前一轮 turn/end 会删掉 当前说话人；
        // 这里按本轮 user/message 携带的 source 恢复当前说话人，防 wx_remind / wx_nickname 退化成「群友」。
        if (p.source.senderName || p.source.senderId || p.source.sender || p.source.chat) {
          const 恢复原文 = String(p.source.text || '')
          const 恢复记忆桶 = String(p.source.memoryBucket || 取会话记忆桶(键, 配置) || '')
          当前原话.set(键, 恢复原文)
          当前说话人.set(键, {
            id: String(p.source.senderId || ''),
            name: String(p.source.senderName || p.source.sender || p.source.chat || ''),
            点我: p.source.atMe !== false,
            chat: String(p.source.chat || 回给表.get(键) || ''),
            batchId: String(p.source.batchId || ''),
            text: 恢复原文,
            memoryBucket: 恢复记忆桶,
          })
        }
      }
      if (src === 'speak-up') 主动搭话轮.set(键, true)
      // 记住这一轮是谁开的头：只有微信开的头，回复才准发回微信。
      // 只认明确来源 wechat / user / speak-up，避免 runtime-context 等内部注入覆盖来源。
      if (src === 'wechat' || src === 'user' || src === 'speak-up') {
        轮来源.set(键, src)
      } else if (!轮来源.has(键)) {
        轮来源.set(键, src)
      }

      // 2026-11-29：工具闸跟着「这一轮自己的来源」走。
      // 以前是在转入消息（入队）时按会话设，结果：外人一句在主人那轮跑到一半时到达，
      // 会把主人那轮的工具当场关掉；反过来，外人那轮跑到一半、主人说一句，外人就拿到了工具。
      // src 为空的是 runtime context 这类注入，不能拿它改闸（见上面轮来源那段注释）。
      // 2026-11-29 实测：runtime-context 是**带 source 的**（src=runtime-context），第一版写成
      // 「src 非空就改」的话，外人轮刚开始就被它翻回「主人」，闸白关。所以只认三种：
      // wechat（按这一轮的 fromMaster）、user（主人在 GUI 里打字）、其它一律不动。
      // 2026-11-30 把这段状态机抽到 host_logic.resolveToolGate，纯函数单测覆盖注入场景。
      if (src === 'wechat' || src === 'user') {
        const 原来关着 = 外人轮.has(键)
        let 应开 = resolveToolGate(!原来关着, event, 配置.外人只能聊天 !== false)
        if (src === 'wechat') {
          const 数据 = event && event.data && typeof event.data === 'object' ? event.data : {}
          const 消息 = 数据.message && typeof 数据.message === 'object' ? 数据.message : 数据
          const 源 = (消息 && 消息.source && typeof 消息.source === 'object') ? 消息.source : {}
          const 来id = String(源.senderId || 源.sender || '').trim()
          const 来名 = String(源.senderName || '').trim()
          // fail-closed：微信轮必须显式 fromMaster=true 且发送者可确认是主人，否则视为外人。
          const 确认主人 = 源.fromMaster === true && Boolean(来id || 来名) && 是主人(来id, 来名)
          应开 = 确认主人 && 应开
        }
        if (应开) 外人轮.delete(键)
        else 外人轮.set(键, Date.now())
        if (原来关着 === 应开) 记账(`工具闸：这一轮是${应开 ? '主人' : '外人'}（${键}）`)
        const 这轮agent = 找agent(session && session.id)
        if (这轮agent) {
          同步群聊工具面(这轮agent, 键, null, { isMasterTurn: 应开 })
          挂工具闸(这轮agent, 键)
        }
      }
      return
    }

    if (event && event.type === 'assistant/message') {
      const d = event.data || {}
      const 现 = 当前说话人.get(键)
      const 回批 = 回批表.get(键) || {}
      // 记到这一轮说话的人头上（没有就是本地直接聊的）。测试轮不记 —— 别往用量账本里
      // 写一条不存在的「测试」。
      try {
        if (d.usage && !测试轮.has(键)) 记用量(现 ? 现.id : '', 现 ? 现.name : '本地（DSH 里直接聊）', d.usage)
        if (d.usage && !测试轮.has(键)) 记上下文用量(键, d.usage)
      } catch (error) {}
      if (d.interrupted) {
        清理轮态(键, { preserveReplyTarget: true, revertTest: !本轮已退测试轮.has(键) })
        本轮已退测试轮.add(键)
        return
      }
      const 摘 = 摘markdown图(提取正文(d.message) || '')
      const 预回给 = 回给表.get(键) || ''
      const 表 = 摘表情标记(摘.文本 || '', {
        avoidKeys: 取最近表情避重(预回给, 聊天码.get(预回给)),
        hardAvoidKeys: 取最近表情硬避重(预回给, 聊天码.get(预回给)),
        rng: Math.random,
        sessionKey: 键,
      })
      let 文 = String(表.文本 || '').trim()
      const 图 = 提取图(d.message).concat(摘.图, 表.图)
      // 2026-11-30：纯工具调用的中间消息（如模型刚发起 wx_say）正文为空，不是 [不回]，
      // 绝不能误报「连续 1 批 [不回]」反馈，也不能清空上一轮已攒的内容。
      if (!文 && !图.length && (含工具调用(d.message) || 工具已发.has(键))) {
        return
      }
      // 整条消息只剩未命中的 [表情: xxx]、剥完为空：这不是 [不回]，安全拦下，别误报。
      // 注意不要清空 上一轮们：同一轮前面可能已经有正常正文，这里只是这条没内容。
      if (!文 && !图.length && Array.isArray(表.丢弃) && 表.丢弃.length) {
        记账(`表情标记全未命中，本轮没有可发的正文：${表.丢弃.map((x) => 掐短(x, 20)).join('、')}`)
        return
      }
      // 剥离并消费隐藏暗记（情绪暗记 + 外号暗记），绝不发进微信；即便只回了 [不回] 也照样生效。
      const 暗记 = 剥离并消费出站暗记(文, 键)
      文 = 暗记.text
      // 若本条仅仅是在写隐藏暗记（前文已正常说/调 wx_say 完），剥完暗记成空时直接收下，绝不覆盖前文或误报 [不回] 退避。
      if (暗记.hasDirectives && !文 && !图.length) {
        记账('隐藏暗记已生效（本条仅含暗记，未覆盖前文/未计 [不回]）')
        return
      }
      // [已回] 已统一剥离；若剥完只剩空文且无图，静默收下，不覆盖前文、不计 [不回]。
      if (暗记.repliedOnly && !文 && !图.length) {
        const 有实际出站 = 工具已发.has(键) || 本轮画图已入队(键) || 含工具调用(d.message)
        const 旧轮 = 上一轮们.get(键)
        const 同轮待发 = !!(旧轮 && 旧轮.轮号 === d.turn
          && (String(旧轮.文本 || '').trim()
            || (Array.isArray(旧轮.图) && 旧轮.图.length > 0)))
        if (有实际出站 || 同轮待发) {
          记账('本轮收尾 [已回] 仅静默收下')
          return
        }
        // 空写 [已回]、本轮却没有任何出站：不能静默当已回，否则绕过 [不回] 退避。
        降级空已回为不回(键, d)
        return
      }
      // 工具已发后模型收尾写 [已回] / 已回：静默收下，绝不当作正文发进微信，也不计 [不回]。
      if (工具已发.has(键) && !图.length && /^[\[【（(]?\s*已回\s*[\]】）)]?[\s。！!~～.]*$/.test(文)) {
        记账('本轮已由工具发送，收尾 [已回] 仅静默收下')
        return
      }
      // 没点名的群消息，它可以选择不回：但标记不许发出去，也不许把有用的话一起吞掉。
      // 2026-11-29：以前「正文含 [不回] 就整条丢」—— 她写「[不回] 不过这句我得说…」，
      // 后半句跟着没了。现在统一成「摘掉标记，剩下当正文；摘完空才不发」（与桥接同一套）。
      let 正文 = 文
      const 沉默 = 摘沉默(文)
      if (沉默.silent) {
        if (图.length) {
          正文 = ''
          记账('[不回] 摘掉，只剩图，这轮只发图')
        } else if (含工具调用(d.message) || 工具已发.has(键)) {
          记账('本轮已由工具发送，收尾 [不回] 仅静默收下（未覆盖前文/未计 [不回]）')
          return
        } else {
          上一轮们.set(键, 空轮())
          记账('[不回] 只写了标记，本轮不发')
          // 2026-11-30：把「这一批是 [不回]」反馈给桥接（只对带 batchId 的批量群消息）。
          const 反馈聊天 = (现 && 现.chat) || 回批.chat || 回给表.get(键) || ''
          const 反馈批 = (现 && 现.batchId) || 回批.batchId || ''
          if (!测试轮.has(键) && 反馈聊天 && 反馈批) {
            推反馈({ type: '不回', chat: 反馈聊天, batchId: 反馈批 })
          }
          return
        }
      } else if (沉默.text !== 文) {
        正文 = 沉默.text
        记账(`[不回] 摘掉了，剩下的照发：「${掐短(正文, 40)}」`)
      }
      // 一轮里可能有好几条 assistant 消息（比如分两段说的两句话）：要拼起来，
      // 不能后一条盖掉前一条 —— 以前就是这么丢的，电脑上两句话、微信只剩一句。
      if (正文 || 图.length) {
        const 旧 = 上一轮们.get(键)
        const 同轮 = 旧 && 旧.轮号 === d.turn
        const 拼文 = 同轮 && 旧.文本 ? (旧.文本 + '\n' + 正文).trim() : 正文
        const 拼图 = 同轮 ? [...(旧.图 || []), ...图] : 图
        上一轮们.set(键, { 轮号: d.turn, 文本: 拼文, 图: 拼图, 来源: 轮来源.get(键) || '' })
      }
      return
    }

    if (event && event.type === 'turn/end') {
      const d = event.data || {}
      const 活跃 = rt.活跃Trace表 && typeof rt.活跃Trace表.get === 'function' ? rt.活跃Trace表.get(键) : null
      const turnTraceId = (活跃 && 活跃.traceId) || traceId || ''
      const turnMsgId = (活跃 && 活跃.msgId) || ''
      const turnReceivedAtMs = (活跃 && 活跃.receivedAtMs) || 0
      // #3 群会话膨胀：轮次只记不销毁，超过阈值在日志 / 仪表盘提示。
      const 进度 = 记会话轮次(键, d.turn)
      const 是报错 = 处理模型报错(键, event)
      const 完成 = !!(d.reason && d.reason.kind === 'completed')
      const 上一轮 = 上一轮们.get(键) || 空轮()
      const 轮耗时Ms = 活跃 && 活跃.startedAtMs ? Math.max(0, Date.now() - Number(活跃.startedAtMs)) : 0
      try {
        if (rt.log && typeof rt.log.debug === 'function') {
          rt.log.debug('session', `turn/end 会话=${键} 轮=${String(d.turn)}`, {
            traceId: turnTraceId,
            event: 'dsh.turn',
            costMs: 轮耗时Ms,
            fields: {
              traceId: turnTraceId,
              sessionKey: 键,
              turnNo: d.turn,
              costMs: 轮耗时Ms,
              replyChars: String(上一轮.文本 || '').length,
              errClass: 是报错 ? 'model_error' : '',
              reason: (d.reason && d.reason.kind) || '',
              completed: 完成,
            },
          })
        }
      } catch (error) {}
      // 出站兜底：万一上一轮文本仍夹带 [已回]，在真正出口前再剥一次，绝不发字面量或误触发 [不回]。
      {
        const 已回清 = stripRepliedDirective(String(上一轮.文本 || ''))
        if (已回清.hasReplied) {
          上一轮.文本 = String(已回清.text || '').trim()
          if (!上一轮.文本 && !(Array.isArray(上一轮.图) && 上一轮.图.length)) {
            记账('本轮收尾 [已回] 仅静默收下')
            // 同 assistant/message 口径兜底：未出站且无正文无图时降级 [不回]，
            // 防模型空写 [已回] 绕过退避（桥接按 batchId 批已记天然去重）。
            if (!工具已发.has(键) && !本轮画图已入队(键)) {
              降级空已回为不回(键, d)
            }
          }
        }
      }
      // 只发了图/表情包也要留一条轻量最近回复，避免下一轮完全不知道上一轮发过什么。
      const 只图占位 = !上一轮.文本 && (
        本轮只图.has(键)
        || ((上一轮.图 && 上一轮.图.length > 0) && !工具已发.has(键))
      ) ? '（发了一张表情包）' : ''
      if (完成 && (上一轮.文本 || 只图占位)) 记最近回复(键, 上一轮.文本 || 只图占位)
      const 现 = 当前说话人.get(键) || {}
      const 回批 = 回批表.get(键) || {}
      const 有东西 = Boolean(上一轮.文本) || (上一轮.图 && 上一轮.图.length > 0)
      const 轮标 = 键 + ':' + String(d.turn)
      // 连着说话时，第二句常常被并进同一轮：assistant 记的轮号会和 turn/end 差一拍，
      // 以前是严格相等，差一拍就不发 —— 表现就是「第二句回复卡住没出去」。
      if (有东西 && 完成 && 上一轮.轮号 !== d.turn) {
        记账(`轮号对不上（assistant=${上一轮.轮号} / turn/end=${d.turn}），照发`)
      }
      if (完成 && 有东西 && (上一轮.轮号 === d.turn || 上一轮.轮号 <= d.turn) && !已发轮.has(轮标)) {
        已发轮.add(轮标)
        const 醒 = 唤醒时间.get(键) || 0
        // 只认「这一轮头一条用户消息来自微信」的轮；Web/CLI 自己聊的不许发出去。
        // 兜底：老逻辑的十分钟窗口只在完全没有来源信息时才用（兼容旧事件）。
        const 是微信叫的 = 上一轮.来源
          ? 上一轮.来源 === 'wechat'
          : 醒 > 0 && Date.now() - 醒 < 唤醒窗口
        唤醒时间.delete(键)
        // 轮来源 统一在 turn/end 尾部清（见下）—— 这里不留，空的 [不回] 轮才不会粘住来源
        if (是微信叫的) {
          if (测试轮.has(键)) {
            // 2026-11-29：/test-inbound 匿名灌进来的那条，回复换成一句固定的卖萌话再发。
            // 以前她会对测试消息回「这条是测试消息，我不当真，也不往群里发」，而那句
            // 反而被发进群（14:50）。人设是她自己的，但「测试轮的输出」不该由模型自由发挥。
            工具已发.delete(键)
            本轮已发图.delete(键)
            const 回给0 = 回给表.get(键) || ''
            if (!配置.总开关) {
              记账('测试轮：总开关关着，跳过回复')
            } else if (配置.试运行) {
              记账(`（试运行）测试轮该发到微信（${回给0 || '未指定'}）：「${测试固定句}」`)
            } else if (!回给0) {
              记账('测试轮：未记下来源聊天，跳过回复')
            } else if (isChatOutboundBlocked(配置, 回给0, { chatId: 聊天码.get(回给0), isGroup: 猜群聊(回给0) })) {
              记账(`测试轮：「${回给0}」在屏蔽规则里，跳过回复`)
            } else {
               压队列({
                  id: 新id(),
                  text: 测试固定句,
                  images: [],
                  chat: 回给0,
                  isGroup: 猜群聊(回给0),
                  at: Date.now(),
                  traceId: turnTraceId || 新traceId(),
                  msgId: turnMsgId,
                  receivedAtMs: turnReceivedAtMs || Date.now(),
                })
              记账(`测试轮：回复换成固定句 → ${回给0}：「${测试固定句}」`)
            }
          } else if (工具已发.has(键)) {
            工具已发.delete(键)
            const 这轮发过图 = 本轮已发图.has(键)
            本轮已发图.delete(键)
            if (这轮发过图) {
              记账('这一轮已经由 wx_say 发过图，跳过模型自己写的正文')
            } else {
              // 这一轮只发了纯文字：模型可能在思考/正文里说「配图用…」却没填 meme。
              // 从它最终写的正文里再捞一次，只有命中库内真图 / 有效短句柄才补一张纯图。
              const 回给 = 回给表.get(键) || ''
              const 正文 = String(上一轮.文本 || '')
              const 兜避重 = 取最近表情避重(回给, 聊天码.get(回给))
              const 前轮图 = Array.isArray(上一轮.图) ? 上一轮.图 : []
              const 兜底结果 = 兜底补发工具无图表情({
                键,
                配置,
                回给,
                正文,
                避重: 兜避重,
                批号: 回批.chat === 回给 ? (回批.batchId || '') : '',
                附加图: 前轮图,
                标签: '',
                允许丢弃提示: true,
              })
              if (!兜底结果.图们.length) {
                记账('这一轮已经由 wx_say 发过，跳过模型自己写的正文')
              }
            }
          } else if (!配置.总开关) {
            记账('这一轮是微信叫的，但总开关关着：不发')
          } else if (配置.试运行) {
            记账(`（试运行）该发到微信：「${掐短(上一轮.文本 || '（只有图）', 50)}」`)
          } else {
            const 回给 = 回给表.get(键) || ''
            if (!回给) {
              记账('这一轮是微信叫的，但未记下来源聊天：跳过回复以防错群')
            } else if (isChatOutboundBlocked(配置, 回给, { chatId: 聊天码.get(回给), isGroup: 猜群聊(回给) })) {
              记账(`「${回给}」在屏蔽规则里，拦截`)
            } else {
            // 出口兜底 1/2：turn/end 出口也显式过一遍摘表情标记（未命中即丢弃），
            // 防止任何残留的 [表情: xxx] 原文被发进微信。
            const 出口摘 = 摘表情标记(String(上一轮.文本 || ''), {
              avoidKeys: 取最近表情避重(回给, 聊天码.get(回给)),
              hardAvoidKeys: 取最近表情硬避重(回给, 聊天码.get(回给)),
              rng: Math.random,
              sessionKey: 键,
            })
            // 短引用同样在出口换成本聊天刚收到的真图；未知短号剥掉。
            const 出口贴 = 摘贴纸引用(出口摘.文本, 回给, 聊天码.get(回给))
            const 原文 = 出口贴.文本
            const 图们 = (上一轮.图 || []).concat(出口摘.图, 出口贴.图)
            void (async () => {
              const 发 = 原文
              const 终图们 = 图们
              if (!String(发 || '').trim() && !终图们.length) {
                记账('出口只剩未命中的表情标记（或空正文），已拦下不发空消息')
                return
              }
              压队列({
                id: 新id(),
                text: 发,
                images: 终图们,
                asSticker: Boolean(出口摘.图.length || 出口贴.图.length),
                chat: 回给,
                batchId: 回批.chat === 回给 ? (回批.batchId || '') : '',
                continueChat: Boolean(键 && 本轮续聊.has(键)),
                isGroup: 猜群聊(回给),
                at: Date.now(),
                traceId: turnTraceId || 新traceId(),
                msgId: turnMsgId,
                receivedAtMs: turnReceivedAtMs || 0,
              })
              if (出口摘.命中.length) 记录反杀命中(回给, 出口摘.命中, 出口摘.命中路径)
              if (终图们.length) 记最近已发表情(回给, 终图们, 聊天码.get(回给))
              // 真实出站：带图清零；纯文字且不是 [不回] 才累计未发图轮数。
              记表情回复结果(回给, 聊天码.get(回给), {
                hasImage: 终图们.length > 0,
                realReply: Boolean(String(发 || '').trim()),
              })
              记账(
                `排队发到微信（${回给 || '未指定'}）：「${掐短(发 || '（只有图）', 50)}」`
                  + (终图们.length ? ` +${终图们.length} 张图` : ''),
              )
            })()
            }
          }
        } else if (主动搭话轮.get(键)) {
          主动搭话轮.delete(键)
          // 自己起的头：话是说给主人听的，走他的私聊（不是最近那个群）
          // 主人现在只存 wxid，发微信还得有个名字 —— 用「主人显示名」这一项
          const 主人聊天 = String(配置.主人显示名 || '').trim()
          if (!配置.总开关) {
            记账('这一轮是自己搭话，但总开关关着：不发')
          } else if (配置.试运行) {
            记账(`（试运行）自己搭话该发微信：「${掐短(上一轮.文本 || '（只有图）', 50)}」`)
          } else if (!rt.桥进程) {
            记账('自己搭话：微信桥没在跑，不发')
          } else if (!主人聊天) {
            记账('自己搭话：设置里没填主人的微信名，不知道发给谁')
          } else if (isChatOutboundBlocked(配置, 主人聊天, { chatId: 聊天码.get(主人聊天), isGroup: false })) {
            记账(`自己搭话：「${主人聊天}」在屏蔽规则里，跳过`)
          } else {
             压队列({
                id: 新id(),
                text: 上一轮.文本 || '',
                images: [],
                chat: 主人聊天,
                isGroup: false,
                at: Date.now(),
                traceId: turnTraceId || 新traceId(),
                msgId: turnMsgId,
                receivedAtMs: turnReceivedAtMs || Date.now(),
              })
            记账(`自己搭话 → 发到微信（${主人聊天}）：「${掐短(上一轮.文本 || '（只有图）', 50)}」`)
          }
        }
      }
      清理轮态(键, { preserveReplyTarget: true, revertTest: !本轮已退测试轮.delete(键) })
      当前原话.delete(键)
      // 本轮正常结束后按需触发自动轮换（报错轮不换房；单飞锁+冷却防抖）
      if (刚换态 && 完成) {
        const 轮末配置 = 读配置()
        const 旧会话仍在服役 = (Array.isArray(轮末配置.绑定) ? 轮末配置.绑定 : [])
          .some((b) => 会话键(b && b.会话) === 键)
          || Boolean(轮末配置.默认会话 && 会话键(轮末配置.默认会话) === 键)
        if (!旧会话仍在服役) {
          try { 刚换态.cleanup?.() } catch (e) {}
          刚轮换旧会话.delete(键)
        }
      }
      if (刚轮换旧会话.size > 50) {
        const _nowRot = Date.now()
        for (const [ok, ov] of 刚轮换旧会话.entries()) {
          if (!ov || _nowRot > ov.until) {
            try { ov?.cleanup?.() } catch (e) {}
            刚轮换旧会话.delete(ok)
          }
        }
      }
      if (完成 && !是报错 && !测试轮.has(键)) {
        void 尝试自动轮换(键, 进度.turns, session, 进度.contextTokens)
      }
      // 2026-11-29：这张表以前从不清，GUI 轮会把它当默认收件人 —— 但清也不能无条件清：
      // 混合批会连着进来两包（主人一包、外人点名一包），第一轮结束时把它清掉，
      // 排在后面的第二轮就「不知道消息该往哪个聊天发」，wx_say 直接拒发（14:36 踩过）。
      // 微信轮留着（下一轮还要用），非微信轮结束时才清。
      if (上一轮.来源 !== 'wechat') {
        回给表.delete(键)
        回批表.delete(键)
      }
      if (已发轮.size > 300) {
        const 全 = [...已发轮]
        for (const x of 全.slice(0, 全.length - 300)) 已发轮.delete(x)
      }
      try {
        if (rt.活跃Trace表 && typeof rt.活跃Trace表.delete === 'function') rt.活跃Trace表.delete(键)
      } catch (error) {}
    }
  }

  // ---------- Python 那半 ----------

    rt.转入消息 = 转入消息
    rt.收到事件 = 收到事件
    rt.兜底补发工具无图表情 = 兜底补发工具无图表情
    return rt
}
