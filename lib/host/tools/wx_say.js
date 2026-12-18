import { isChatOutboundBlocked, composeWxSayText, searchMemeCatalog, normalizeStickerHandle, resolveTurnOutboxPlan, extractLeadingMentionsFromText, parseWxSayNicknameArg, stripRepliedDirective, extractMoodDirectives, extractNicknameDirectives, extractContinueChatDirective } from '../../host_logic.js'
import { 掐短, 会话键 } from '../constants.js'

// OPT-02：wx_say 图文同带时按聊天维度的跨图频次节流上限（连续配图轮数）。
export const MAX_CONSECUTIVE_WX_SAY_MEME = 2

export function registerWxSay(env) {
    const rt = env.rt
    const ctx = rt.ctx
    const 连续配图轮数 = new Map()
    try { if (rt) rt.连续配图轮数 = 连续配图轮数 } catch (error) {}
    const 更新配图节流计数 = (chatKey, hasImage, hasText) => {
      const k = String(chatKey || '').trim()
      if (!k || !hasText) return
      if (hasImage) {
        const cur = Number(连续配图轮数.get(k) || 0)
        连续配图轮数.set(k, Math.min(MAX_CONSECUTIVE_WX_SAY_MEME, cur + 1))
      } else {
        连续配图轮数.set(k, 0)
      }
    }
    const { 参数表, 输出, 注册托管工具, 解析聊天外号 } = env
    let 剥离并消费出站暗记 = (...__a) => rt.剥离并消费出站暗记(...__a)
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 取会话人设信息 = (...__a) => rt.取会话人设信息(...__a)
    let 取会话表情表 = (...__a) => rt.取会话表情表(...__a)
    let 取会话记忆桶 = (...__a) => rt.取会话记忆桶(...__a)
    let 取最近表情避重 = (...__a) => rt.取最近表情避重(...__a)
    let 取最近表情硬避重 = (...__a) => (typeof rt.取最近表情硬避重 === 'function' ? rt.取最近表情硬避重(...__a) : [])
    let 取聊天记忆桶 = (...__a) => rt.取聊天记忆桶(...__a)
    let 取贴纸引用 = (...__a) => rt.取贴纸引用(...__a)
    let 回批表 = rt.回批表
    let 回给表 = rt.回给表
    let 外人轮 = rt.外人轮
    let 工具已发 = rt.工具已发
    let 应用AI外号暗记 = (...__a) => rt.应用AI外号暗记(...__a)
    let 当前说话人 = rt.当前说话人
    let 执行偷表情 = (...__a) => rt.执行偷表情(...__a)
    let 拆出站段 = (...__a) => rt.拆出站段(...__a)
    let 推反馈 = (...__a) => rt.推反馈(...__a)
    let 摘沉默 = (...__a) => rt.摘沉默(...__a)
    let 摘表情标记 = (...__a) => rt.摘表情标记(...__a)
    let 摘贴纸引用 = (...__a) => rt.摘贴纸引用(...__a)
    let 新id = (...__a) => rt.新id(...__a)
    let 是主人 = (...__a) => rt.是主人(...__a)
    let 本轮出站组 = rt.本轮出站组
    let 本轮只图 = rt.本轮只图
    let 本轮已发图 = rt.本轮已发图
    let 本轮续聊 = rt.本轮续聊
    let 格式化外号执行注 = (...__a) => rt.格式化外号执行注(...__a)
    let 测试轮 = rt.测试轮
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 聊天到会话 = (...__a) => rt.聊天到会话(...__a)
    let 聊天码 = rt.聊天码
    let 解析当前或唯一绑定聊 = (...__a) => rt.解析当前或唯一绑定聊(...__a)
    let 记录反杀命中 = (...__a) => rt.记录反杀命中(...__a)
    let 记最近已发表情 = (...__a) => rt.记最近已发表情(...__a)
    let 记表情回复结果 = (...__a) => rt.记表情回复结果(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 轮来源 = rt.轮来源
    // 2026-11-28：两段生成（主人要的「视频原法」）。回微信一律走这个工具：
    // 文言压一句 → 翻成白话 → 自己压进发件队列；这一轮模型自己写的正文不再发。
    try {
      注册托管工具({
        name: 'wx_say',
        description:
          '微信发文字（可配表情包），多条可连续调用；纯发图用 wx_meme，真 @ 填 mention，可顺手 steal/set_nickname。用它本轮别再写正文。',
        parameters: 参数表({
          text: { type: 'string', description: '要发的文字（只发图可留空）' },
          meme: { type: 'string', description: '配图表情描述，如“开心”；只发图可留空' },
          steal: { type: 'string', description: '可选：偷本聊天表情包 8 位短号' },
          stealCaption: { type: 'string', description: '可选：偷图描述' },
          mention: { type: 'string', description: '可选：群聊真 @ 成员（最多 3 人）' },
          set_nickname: { type: 'string', description: '可选：记/换/删外号，格式 "微信名 -> 新外号"（清空 "删:微信名"）；受护栏保护' },
          chat: { type: 'string', description: '目标聊天；不填回当前' },
        }),
        output: 输出,
        execute: async (参数, 执行) => {
          const 原text = String((参数 && 参数.text) || '').trim()
          let 原meme = String((参数 && 参数.meme) || '').trim()
          const 结构化外号指令 = parseWxSayNicknameArg(参数 && 参数.set_nickname)
          let 原话 = composeWxSayText(原text, 原meme)
          if (!原话 && !结构化外号指令.length) {
            return { ok: false, 说: '要说什么？text 和 meme 至少给一个；只发表情包就传 meme（text 可留空）' }
          }
          // 先剥离并消费隐藏暗记（[记仇]/[冷处理]/[消气] 与 [记外号]/[删外号]），绝不把暗记发进微信。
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
            return { ok: false, 说: '这一轮是微信外人发的：只能发回当前聊天，不能指定别的聊天' }
          }
          // 目标聊天解析 / 屏蔽拦截 / 空正文预检前置：避免未实际发送就先消费暗记与外号写盘。
          let 聊天 = 指定聊天 || 当前聊 || ''
          if (聊天 && (!当前聊 || 聊天 !== 当前聊)) {
            const 聊析 = 解析聊天外号(配置, 聊天, 'wx_say')
            if (!聊析.ok) return { ok: false, 说: 聊析.reason }
            聊天 = 聊析.chat
          }
          if (!聊天) {
            记账(
              `wx_say 没发（${这轮是微信的 ? '这轮是微信的，但没记下是哪个聊天' : '这一轮不是微信叫的'}）：${掐短(原话, 40)}`,
            )
            return {
              ok: false,
              说: 这轮是微信的 ? '不知道发给谁：这一轮没记下是哪个聊天来的' : '这一轮不是微信叫的，不在微信里乱发',
            }
          }
          if (isChatOutboundBlocked(配置, 聊天, { chatId: 聊天码.get(聊天), isGroup: 猜群聊(聊天) })) {
            记账(`wx_say 没发（「${聊天}」在屏蔽规则里）：${掐短(原话, 40)}`)
            return { ok: false, 说: `「${聊天}」在屏蔽规则里，这里不发` }
          }
          // OPT-02：wx_say 图文同带时按聊天维度节流；纯文字 / 纯斗图（原text 空）豁免。
          let 节流注 = ''
          const 节流键 = String(聊天 || '').trim()
          if (原text && 原meme && 节流键 && Number(连续配图轮数.get(节流键) || 0) >= MAX_CONSECUTIVE_WX_SAY_MEME) {
            原meme = ''
            原话 = composeWxSayText(原text, '')
            连续配图轮数.set(节流键, 0)
            节流注 = `（刚连续配了 ${MAX_CONSECUTIVE_WX_SAY_MEME} 张图，本次只发文字，隔一轮可再配）`
          }
          const 预览已回 = stripRepliedDirective(原话)
          const 预览情绪 = extractMoodDirectives(预览已回.text)
          const 预览外号 = extractNicknameDirectives(预览情绪.text)
          const 预览续聊 = extractContinueChatDirective(预览外号.text)
          const 预览正文原文 = String(预览续聊.text || '')
          const 预览沉默 = 摘沉默(预览正文原文)
          const 人设表情 = 取会话表情表(键, 配置)
          const 预览表情 = 摘表情标记(预览沉默.text, {
            avoidKeys: 取最近表情避重(聊天, 聊天码.get(聊天)),
            hardAvoidKeys: 取最近表情硬避重(聊天, 聊天码.get(聊天)),
            rng: Math.random,
            sessionKey: 键,
          })
          const 预览贴纸 = 摘贴纸引用(预览表情.文本, 聊天, 聊天码.get(聊天))
          let 预览待翻 = 预览贴纸.文本
          const 预览图们 = 预览表情.图.concat(预览贴纸.图)
          const 预览终文 = String(预览待翻 || '').trim()
          const 冷却拦 = Array.isArray(预览表情.冷却拦截) ? 预览表情.冷却拦截 : []
          // 有正文时配图被硬冷却拦下只跳过图，文字照发；纯图（无正文）才走下面的拦截分支。
          const 冷却注 = 冷却拦.length
            ? (预览图们.length
              ? `（注：配图「${冷却拦[0]}」刚发过已跳过）`
              : `（注：配图「${冷却拦[0]}」刚发过已跳过，本次只发文字）`)
            : ''
          if (!预览沉默.silent && !预览终文 && !预览图们.length) {
            if (冷却拦.length) {
              const 拦避重 = 取最近表情避重(聊天, 聊天码.get(聊天))
              let 荐 = searchMemeCatalog(冷却拦[0], 人设表情, { limit: 5, avoidKeys: 拦避重, rng: Math.random })
                .filter((x) => x && x.cooling === false)
              if (!荐.length) {
                荐 = searchMemeCatalog('', 人设表情, { limit: 5, avoidKeys: 拦避重, rng: Math.random })
                  .filter((x) => x && x.cooling === false)
              }
              const 建 = 荐.length ? `；可改用其中之一：[${荐.map((x) => x.caption).join('] / [')}]` : ''
              记账(`wx_say 没发（表情硬冷却拦截：「${冷却拦[0]}」）`)
              return { ok: false, 说: `这张「${冷却拦[0]}」刚刚发过（15 分钟冷却中），别连着发同一张${建}` }
            }
            const 丢 = Array.isArray(预览表情.丢弃) ? 预览表情.丢弃 : []
            if (丢.length) {
              记账(`wx_say 没发（表情标记全未命中）：${丢.map((x) => 掐短(x, 20)).join('、')}`)
              const 避重 = 取最近表情避重(聊天, 聊天码.get(聊天))
              const 推荐 = searchMemeCatalog(丢[0], 人设表情, { limit: 5, avoidKeys: 避重, rng: Math.random })
              const 兜荐 = 推荐.length ? 推荐 : searchMemeCatalog('', 人设表情, { limit: 5, avoidKeys: 避重, rng: Math.random })
              const 建 = 兜荐.length ? `；库里可用参考：[${兜荐.map((x) => x.caption).join('] / [')}]` : ''
              return { ok: false, 说: `没发：表情标记都没找到对应图片（${丢.join('、')}），正文为空${建}` }
            }
            const 仅记录暗记 = Boolean(
              预览已回.hasReplied
              || 预览情绪.directives.length
              || 预览外号.directives.length
              || 预览续聊.continueChat
              || 结构化外号指令.length,
            )
            if (!仅记录暗记) {
              return { ok: false, 说: '要说什么？text 和 meme 都没有可发的内容' }
            }
          }
          const 暗记 = 剥离并消费出站暗记(原话, 键)
          // 结构化 set_nickname：与正文暗记自动去重，并同样走 应用AI外号暗记（by: 'ai'）全套安全护栏。
          let 结构化外号结果 = []
          if (结构化外号指令.length) {
            const 现人 = 键 ? (当前说话人.get(键) || null) : null
            const 已消费外号键 = new Set()
            for (const d of (Array.isArray(暗记.nicknameDirectives) ? 暗记.nicknameDirectives : [])) {
              const act = String(d.action || 'set')
              const nick = String(d.nickname || '').trim().toLowerCase()
              const rawTarget = String(d.target || '').trim().toLowerCase()
              const targets = new Set([rawTarget])
              if (!rawTarget) {
                // 正文省略 target 的 [记外号: 外号] 实际落在当前说话人；把其姓名/id 也登记，
                // 才能在结构化 set_nickname + 单点名兜底指向同一个人时正确去重。
                if (现人 && 现人.name) targets.add(String(现人.name).trim().toLowerCase())
                if (现人 && 现人.id) targets.add(String(现人.id).trim().toLowerCase())
              }
              for (const t of targets) 已消费外号键.add(`${act}|${t}|${nick}`)
            }
            const 原始点名列 = String((参数 && 参数.mention) || '')
              .split(/[,，、]+/)
              .map((x) => x.replace(/^[@＠]+/, '').trim())
              .filter(Boolean)
            const 单点名兜底 = (!外人 && 原始点名列.length === 1 && !是主人('', 原始点名列[0]))
              ? 原始点名列[0]
              : ''
            const 待执行外号 = []
            for (const d of 结构化外号指令) {
              const target = d.target || 单点名兜底
              // 非微信来源（如主人 GUI 触发）要求必须明确指定 target，避免误绑定空说话人
              if (!这轮是微信的 && (外人 || !target)) continue
              const dedupKey = `${d.action}|${target.toLowerCase()}|${String(d.nickname || '').trim().toLowerCase()}`
              if (已消费外号键.has(dedupKey)) continue
              已消费外号键.add(dedupKey)
              待执行外号.push({ ...d, target })
            }
            if (待执行外号.length) {
              const 外号桶 = 键
                ? 取会话记忆桶(键, 配置)
                : (当前聊 ? 取聊天记忆桶(当前聊, 聊天码.get(当前聊), 配置) : '')
              结构化外号结果 = 应用AI外号暗记(
                待执行外号,
                {
                  id: 现人 && 现人.id,
                  name: 现人 && 现人.name,
                  isMaster: !外人轮.has(键) && (!现人 || 是主人(现人.id, 现人.name)),
                  isTest: Boolean(键 && 测试轮.has(键)),
                },
                键,
                外号桶,
              )
            }
          }
          const 外号注 = 格式化外号执行注([
            ...(Array.isArray(暗记.nicknameResults) ? 暗记.nicknameResults : []),
            ...结构化外号结果,
          ])
          // wx_say 正文先剥离 [已回]；若仅剩空文且无图，静默结束，绝不发字面量或触发 [不回] 退避。
          if (暗记.repliedOnly && !原meme) {
            记账('wx_say 收尾 [已回] 仅静默收下')
            return { ok: true, 说: `已静默收下 [已回] 标记（未发送）${外号注}` }
          }
          const 沉默判 = 摘沉默(暗记.text)
          if (沉默判.silent && !原meme) {
            记账('wx_say 含 [不回] 且无实质正文，跳过不发送')
            if (这轮是微信的 && !(键 && 工具已发.has(键))) {
              const 回批 = 回批表.get(键) || {}
              const 静聊 = String((参数 && 参数.chat) || '').trim() || 回批.chat || 回给表.get(键) || ''
              if (回批.batchId && (!静聊 || !回批.chat || 回批.chat === 静聊)) {
                推反馈({ type: '不回', chat: 回批.chat || 静聊, batchId: 回批.batchId })
              }
            }
            return { ok: true, 说: `已跳过（[不回]）${外号注}` }
          }
          // 复用前置纯函数预检结果（文本已与暗记剥除结果一致）
          const 表情 = 预览表情
          let 待翻 = 预览待翻
          if (!待翻 && !表情.图.length) {
            if (暗记.hasDirectives || 结构化外号指令.length) {
              return { ok: true, 说: `已记录隐藏暗记（本条无正文未发送）${外号注}` }
            }
            const 丢 = Array.isArray(表情.丢弃) ? 表情.丢弃 : []
            if (丢.length) {
              记账(`wx_say 没发（表情标记全未命中）：${丢.map((x) => 掐短(x, 20)).join('、')}`)
              const 避重 = 取最近表情避重(聊天, 聊天码.get(聊天))
              const 推荐 = searchMemeCatalog(丢[0], 人设表情, { limit: 5, avoidKeys: 避重, rng: Math.random })
              const 兜荐 = 推荐.length ? 推荐 : searchMemeCatalog('', 人设表情, { limit: 5, avoidKeys: 避重, rng: Math.random })
              const 建 = 兜荐.length ? `；库里可用参考：[${兜荐.map((x) => x.caption).join('] / [')}]` : ''
              return { ok: false, 说: `没发：表情标记都没找到对应图片（${丢.join('、')}），正文为空${建}` }
            }
            return { ok: false, 说: '要说什么？text 和 meme 都没有可发的内容' }
          }
          // [表情包#xxxxxxxx] → 本聊天刚收到的真实图片；未知短号剥掉，绝不把标记发进微信。
          const 图们 = 预览图们
          // 2026-11-30：只有发回「这一批的来源聊天」才带 batchId，桥接才能把发言反馈算到那一批。
          const 回批 = 回批表.get(键) || {}
          const 批号 = 这轮是微信的 && 回批.chat === 聊天 ? (回批.batchId || '') : ''
          // 安全兜底：正文被剥空又没有图，绝不往微信发一条空消息。
          const 终文 = String(待翻 || '').trim()
          if (!终文 && !图们.length) {
            return { ok: false, 说: '没发：正文为空（表情标记可能都没命中）' }
          }
          // 回执要说清楚带没带图以及具体命中哪张 —— 不然她不知道发出去的是不是想发的那张
          const 只图 = Boolean(图们.length) && !终文
          const 命中名们 = Array.isArray(表情.命中) ? 表情.命中.filter(Boolean) : []
          const 命中注 = 命中名们.length ? `「${命中名们.map((x) => 掐短(x, 30)).join('、')}」` : ''
          const 带图 = 图们.length ? `（附带 ${图们.length} 张表情图${命中注}）` : ''
          const 段数 = 只图 ? 1 : Math.max(1, 拆出站段(终文).length)
          if (配置.试运行) {
            const 试运行计划 = resolveTurnOutboxPlan(
              键 ? 本轮出站组.get(键) : null,
              段数,
              配置.单轮最多发条数,
              聊天,
              () => `og-${新id()}`,
            )
            if (!试运行计划.allowed) {
              记账(`wx_say 没发（${试运行计划.reason}）：${掐短(终文, 40)}`)
              return { ok: false, 说: 试运行计划.reason }
            }
            记账(`（试运行）wx_say 该发：${只图 ? `只发表情包（${图们.length} 张${命中注}）` : `「${掐短(终文, 50)}」${带图}`}`)
            if (键) 本轮出站组.set(键, 试运行计划.nextState)
            if (键) 工具已发.add(键)
            if (键 && 图们.length) 本轮已发图.add(键)
            if (只图 && 键 && 这轮是微信的) 本轮只图.add(键)
            更新配图节流计数(节流键, 图们.length > 0, Boolean(原text))
            return {
              ok: true,
              说: (只图
                ? `（试运行）只记不发：已发表情包（${图们.length} 张${命中注}）`
                : 图们.length
                  ? `（试运行）只记不发：已发图文（附带 ${图们.length} 张表情包${命中注}）：「${终文}」`
                  : `（试运行）只记不发：已发纯文字（本次未附带表情包）：「${终文}」`) + 外号注 + 冷却注 + 节流注,
            }
          }
          const 本轮已由wx_say记过 = Boolean(键 && 工具已发.has(键))
          const 是群聊 = 猜群聊(聊天)
          const 原始点名 = String((参数 && 参数.mention) || '').trim()
          const 主人名列 = [配置.主人显示名, ...(Array.isArray(配置.主人) ? 配置.主人 : [])]
            .map((x) => String(x == null ? '' : x).trim())
            .filter(Boolean)
          const 当前说 = 键 ? 当前说话人.get(键) : null
          const 点名整理 = extractLeadingMentionsFromText(终文, 原始点名, {
            isGroup: 是群聊,
            profiles: 是群聊 ? 读人物卡(取聊天记忆桶(聊天, 聊天码.get(聊天), 配置)) : null,
            owners: 主人名列,
            speakerName: 当前说 && 当前说.name ? String(当前说.name) : '',
            hasImages: Boolean(图们.length),
            limit: 3,
          })
          const 发用正文 = 点名整理.text
          const 点名列 = 点名整理.mentions
          // 可选边聊边偷：steal 只认本聊天刚登记过的 8 位短引用，失败不阻断本条回复发出。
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
                isOwnerSender: !外人,
              })
              顺手偷注 = `；${偷果.说}`
            }
          }
          // 出站额度判定与占位必须在同一同步段内完成，避免跨 await 被同轮并发调用绕过单轮上限。
          // 兼容旧接线断言：isOwnerSender: 键 ? !外人轮.has(键) : false
          const 出站计划 = resolveTurnOutboxPlan(
            键 ? 本轮出站组.get(键) : null,
            段数,
            配置.单轮最多发条数,
            聊天,
            () => `og-${新id()}`,
          )
          if (!出站计划.allowed) {
            记账(`wx_say 没发（${出站计划.reason}）：${掐短(终文, 40)}`)
            return { ok: false, 说: 出站计划.reason }
          }
          if (键) 本轮出站组.set(键, 出站计划.nextState)
          const 活跃Trace = 键 ? rt.活跃Trace表?.get?.(键) : null
          压队列({
            id: 新id(),
            text: 发用正文,
            images: 图们,
            asSticker: Boolean(图们.length),
            mentions: 点名列,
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
          // 同一轮多次 wx_say 只把「纯文字」算一轮；只要带了图就立即清零。
          if (图们.length) 记表情回复结果(聊天, 聊天码.get(聊天), { hasImage: true })
          else if (!本轮已由wx_say记过) 记表情回复结果(聊天, 聊天码.get(聊天), { realReply: true })
          if (键) 工具已发.add(键)
          if (图们.length && 键) 本轮已发图.add(键)
          if (只图 && 键 && 这轮是微信的) 本轮只图.add(键)
          更新配图节流计数(节流键, 图们.length > 0, Boolean(原text))
          if (只图) {
            记账(`wx_say 只发表情包 → ${聊天}：${图们.length} 张${命中注}${顺手偷注}`)
          } else {
            const 点名注 = 点名列.length ? ` [真@${点名列.join(',@')}]` : ''
            记账(`wx_say → ${聊天}${点名注}：「${掐短(发用正文, 50)}」${带图}${顺手偷注}`)
          }
          return {
            ok: true,
            说: (只图
              ? `已发表情包（${图们.length} 张${命中注}）`
              : 图们.length
                ? `已发图文（附带 ${图们.length} 张表情包${命中注}）：${终文}`
                : `已发纯文字（本次未附带表情包）：${终文}`) + 顺手偷注 + 外号注 + 冷却注 + 节流注,
          }
        },
      })
      记账('工具 wx_say 挂上了')
    } catch (error) {
      记账('工具 wx_say 挂不上：' + String((error && error.message) || error))
    }
}
