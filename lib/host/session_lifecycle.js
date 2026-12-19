import { readFileSync, existsSync } from 'node:fs'
import { join, dirname, basename as 取文件名 } from 'node:path'
import { spawn } from 'node:child_process'
import { atomicWriteJsonSync } from '../host_ops.js'
import {
  checkSessionBloat,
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
  classifyTurnError,
  resolveSessionModelFallback,
  GROUP_SLIM_TOOLS,
  shouldSlimGroupTools,
  resolveFallbackBoundChat,
  resolveGroupToolAllowlist,
  stripUnknownToolsFromError,
  readGroupMemoryExcerpt,
  detectBiliToolFromNames,
  resolveBiliCapability,
  sanitizePersonaId,
  normalizePersonaList,
  parsePersonaDshModel,
  resolveRotateModelCandidates,
  findPersonaByQuery,
  findPersonaByWorkspace,
  resolvePersonaMemoryBucket,
} from '../host_logic.js'
import { 宿主模块根, 目录, 最近对话文件, 掐短, 会话键 } from './constants.js'

export function createSessionLifecycle(rt) {
    const ctx = rt.ctx
    let agyPersonaByVKey = rt.agyPersonaByVKey
    let 上次报错通知 = rt.上次报错通知
    let 上次轮换时间 = rt.上次轮换时间
    let 上轮上下文Token表 = rt.上轮上下文Token表
    let 会话入站计数 = rt.会话入站计数
    let 会话工作区缓存 = rt.会话工作区缓存
    let 会话最近对话 = rt.会话最近对话
    let 会话模型记录 = rt.会话模型记录
    let 会话模型记录上限 = rt.会话模型记录上限
    let 会话活跃群友 = rt.会话活跃群友
    let 会话清单 = (...__a) => rt.会话清单(...__a)
    let 关闭聊天反重力会话 = (...__a) => rt.关闭聊天反重力会话(...__a)
    let 写配置 = (...__a) => rt.写配置(...__a)
    let 刚轮换旧会话 = rt.刚轮换旧会话
    let 判外人工具拦截 = (...__a) => rt.判外人工具拦截(...__a)
    let 协议注入后轮数表 = rt.协议注入后轮数表
    let 回给表 = rt.回给表
    let 基座探测缓存 = rt.基座探测缓存
    let 基座缓存毫秒 = rt.基座缓存毫秒
    let 外人轮 = rt.外人轮
    let 安全写JSON = (...__a) => rt.安全写JSON(...__a)
    let 工具按开关隐藏 = (...__a) => rt.工具按开关隐藏(...__a)
    let 已提示贴纸会话 = rt.已提示贴纸会话
    let 已注入协议会话 = rt.已注入协议会话
    let 已注入基座会话 = rt.已注入基座会话
    let 已锚定中文思考会话 = rt.已锚定中文思考会话
    let 已锚定账号名会话 = rt.已锚定账号名会话
    let 当前说话人 = rt.当前说话人
    let 待交接前言 = rt.待交接前言
    let 找agent = (...__a) => rt.找agent(...__a)
    let 挂了工具闸 = rt.挂了工具闸
    let 新id = (...__a) => rt.新id(...__a)
    let 正在轮换 = rt.正在轮换
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 画像注入记录 = rt.画像注入记录
    let 聊天到会话 = (...__a) => rt.聊天到会话(...__a)
    let 膨胀已提示 = rt.膨胀已提示
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 活跃Trace表 = rt.活跃Trace表
    let 轮来源 = rt.轮来源
  const 群聊精简卸载 = new Map()
  const 群聊精简AgentMap = new Map()
  ctx.effect(() => () => {
    for (const off of 群聊精简卸载.values()) {
      try { if (typeof off === 'function') off() } catch (error) {}
    }
    群聊精简卸载.clear()
    群聊精简AgentMap.clear()
  }, 'wechat-bridge: 群聊精简工具面统一清理')
  // 工具闸卸载函数按会话键登记，统一在根级 effect 清理，避免每次挂闸都新增常驻根 effect 闭包。
  const 工具闸卸载Map = new Map()
  const 工具闸AgentMap = new Map()
  ctx.effect(() => () => {
    for (const off of [...工具闸卸载Map.values()]) {
      try { if (typeof off === 'function') off() } catch (error) {}
    }
    工具闸卸载Map.clear()
    工具闸AgentMap.clear()
    try { 挂了工具闸.clear() } catch (error) {}
  }, 'wechat-bridge: 工具闸统一清理')
  // 会话期锁定的工具名单：一旦成功收窄，后续热加载 / 插件增减都复用这份，绝不中途变脸。
  const 群聊精简名单 = new Map()
  const 群聊精简缺工具已告警 = new Set()
  // 进程级：tools.restrict 明确不认识、已从名单剔除的工具名。新开会话直接预过滤，
  // 不再每个新会话都先抛一次 unknown tool 再重试（宿主重启/插件变化后自然清空重新学习）。
  const 群聊精简未知工具 = new Set()
  const 旧会话轮换锁 = new Set()
  const 有界表上限 = 500
  /** 有界 FIFO/LRU 写入：写前刷新位置，超限淘汰最旧键，防长跑进程 Map 无限膨胀。 */
  const 记有界 = (表, 键, 值, 上限 = 有界表上限) => {
    if (!表 || typeof 表.set !== 'function' || !键) return
    try { 表.delete(键) } catch (error) {}
    表.set(键, 值)
    while (表.size > 上限) {
      const 最旧 = 表.keys().next()
      if (最旧.done) break
      表.delete(最旧.value)
    }
  }

  const 会话是群聊绑定 = (键) => {
    if (!键) return false
    const 绑 = 读配置().绑定 || []
    const 命中 = 绑.filter((b) => 会话键(b.会话) === 键)
    if (!命中.length) return false
    // 如果同一间会话同时绑着私聊，保守不收窄，避免误伤主人私聊工具面
    return 命中.every((b) => 猜群聊(b.聊天))
  }

  const 解析当前或唯一绑定聊 = (配置, 键, 这轮是微信的) => {
    if (这轮是微信的) return (键 ? 回给表.get(键) : '') || ''
    const 源 = 键 ? String(轮来源.get(键) || '') : ''
    return resolveFallbackBoundChat(配置, 键, 源, 会话键)
  }

  /** 群聊绑定会话（含自动轮换新房间）自动关闭智能体团队协作，防止全局 defaultEnabled:true 给小鲸鱼群聊注入 team:policy。 */
  const 关闭群聊团队模式 = (agent, 键) => {
    if (!agent || !键) return
    try {
      const teams = (ctx && ctx.agentTeams) || (agent.ctx && agent.ctx.agentTeams)
      if (!teams || typeof teams.isEnabled !== 'function' || typeof teams.setEnabled !== 'function') return
      if (teams.isEnabled(agent) !== true) return
      Promise.resolve(teams.setEnabled(agent, false)).catch((error) => {
        记账(`群聊自动关闭团队模式失败（${键}）：${String((error && error.message) || error).slice(0, 120)}`)
      })
      记账(`群聊会话已自动关闭智能体团队协作（${键}）`)
    } catch (error) {
      记账(`群聊自动关闭团队模式异常（${键}）：${String((error && error.message) || error).slice(0, 120)}`)
    }
  }

  /** 对纯群聊绑定的非主人轮收窄工具面（仅暴露 GROUP_SLIM_TOOLS），大幅省 prompt token 并物理隔离；主人轮与私聊恢复全开。 */
  const 同步群聊工具面 = (agent, 键, 明确是群 = null, 选项 = null) => {
    if (!agent || !键) return
    const 配置当前 = 读配置()
    const 开启 = 配置当前.群聊精简工具面 !== false
    const 是纯群 = 明确是群 === false ? false : 会话是群聊绑定(键)
    if (是纯群) 关闭群聊团队模式(agent, 键)
    const 是主人轮 = Boolean(选项 && 选项.isMasterTurn)
    if (!shouldSlimGroupTools({ enabled: 开启, isGroup: 是纯群, isMasterTurn: 是主人轮 })) {
      const oldOff = 群聊精简卸载.get(键)
      群聊精简AgentMap.delete(键)
      if (oldOff) {
        群聊精简卸载.delete(键)
        try { oldOff() } catch (error) {}
        记账(`群聊精简工具面已${是主人轮 ? '对主人轮暂停' : '收回'}（${键}），恢复完整工具集`)
      }
      return
    }
    const hadSlim = 群聊精简卸载.has(键)
    const sameAgent = 群聊精简AgentMap.get(键) === agent
    try {
      const 工具 = agent.ctx && agent.ctx.tools
      if (!工具 || typeof 工具.restrict !== 'function') return
      let 可见工具 = null
      try {
        const 源 = (ctx.tools && typeof ctx.tools.view === 'function' && ctx.tools.view(agent))
          || (typeof 工具.view === 'function' && 工具.view(agent))
          || (typeof 工具.list === 'function' && 工具.list())
        if (源 && typeof 源[Symbol.iterator] === 'function') 可见工具 = [...源]
        else if (源 && typeof 源.keys === 'function') 可见工具 = [...源.keys()]
      } catch (error) {}
      let 锁定 = 群聊精简名单.get(键)
      // 先按本机实际安装的 B 站插件预过滤，避免每次群聊初始化都对未装的旧 her_* 工具试错刷 3 条告警
      const 当前B站 = 探测能力体检B站工具(配置当前, 会话清单())
      const 基础白名单 = GROUP_SLIM_TOOLS.filter((名) => {
        if (工具按开关隐藏(名, 配置当前, 是主人轮)) return false
        if (名.startsWith('her_') && 当前B站 !== 'her') return false
        if (名.startsWith('bili_humanism_') && 当前B站 && 当前B站 !== 'bili_humanism') return false
        if (群聊精简未知工具.has(名)) return false
        return true
      })
      const 计算 = resolveGroupToolAllowlist(可见工具, 基础白名单)
      const 锁定有效 = Array.isArray(锁定) && 锁定.length > 0
      const 名单有变化 = 锁定有效 && (
        计算.some((n) => !锁定.includes(n))
        || 锁定.some((n) => !计算.includes(n))
      )
      const 需要刷新 = !锁定有效 || 名单有变化 || !sameAgent
      if (hadSlim && sameAgent && !需要刷新) return
      if (!计算.length) {
        记账(`群聊精简工具面跳过（${键}）：已注册工具与本插件白名单无交集，未下空刀`)
        return
      }
      if (hadSlim && 需要刷新) {
        const prevOff = 群聊精简卸载.get(键)
        群聊精简卸载.delete(键)
        群聊精简AgentMap.delete(键)
        try { if (typeof prevOff === 'function') prevOff() } catch (e) {}
      }
      if (需要刷新) {
        if (可见工具 && 可见工具.length) {
          const 有 = new Set(可见工具.map((x) => String((x && (x.name || x.id)) || x || '').trim()).filter(Boolean))
          for (const 名 of 基础白名单) {
            if (!有.has(名) && !群聊精简缺工具已告警.has(名)) {
              群聊精简缺工具已告警.add(名)
              记账(`[群聊工具面] 跳过未注册工具：${名}`)
            }
          }
        }
        锁定 = Object.freeze([...计算])
        记有界(群聊精简名单, 键, 锁定)
      }
      let 名单 = [...锁定]
      let off = null
      let 最后错误 = null
      // 只对 unknown tool 做剔除重试；其它错误绝不回退全量工具（不回退 = 不收窄失败就保持原样会塞爆 prompt）。
      for (let 试 = 0; 试 < 8; 试++) {
        try {
          off = 工具.restrict({ allow: [...名单] })
          break
        } catch (err) {
          最后错误 = err
          const 剔 = stripUnknownToolsFromError(名单, err)
          if (!剔.removed.length) break
          for (const 名 of 剔.removed) {
            群聊精简未知工具.add(名)
            if (!群聊精简缺工具已告警.has(名)) {
              群聊精简缺工具已告警.add(名)
              记账(`[群聊工具面] tools.restrict 不认识 ${名}，已从名单剔除后重试`)
            }
          }
          名单 = 剔.allow
          if (!名单.length) {
            // 全部工具名都未注册：收窄成空工具面（仍可纯聊天），绝不放开全量。
            try {
              off = 工具.restrict({ allow: [] })
            } catch (error) {
              最后错误 = error
            }
            break
          }
        }
      }
      if (typeof off === 'function') {
        记有界(群聊精简名单, 键, Object.freeze([...名单]))
        群聊精简卸载.set(键, off)
        群聊精简AgentMap.set(键, agent)
        记账(`群聊精简工具面已生效（${键}）：仅暴露 ${名单.length} 个工具（${名单.join(', ')}）`)
        return
      }
      // restrict 整体失败：用 guard 兜底拒绝白名单外工具，绝不因为失败就把全量工具放开。
      const 兜底名单 = new Set(名单)
      let 兜底挂上 = false
      if (typeof 工具.guard === 'function') {
        const offGuard = 工具.guard((执行) => {
          const 名 = String((执行 && (执行.name || (执行.call && 执行.call.name))) || '').trim()
          if (!兜底名单.has(名)) return `群聊精简工具面：${名 || '未知工具'} 不在白名单`
          return undefined
        })
        if (typeof offGuard === 'function') {
          兜底挂上 = true
          const offWrapper = () => {
            try { offGuard() } catch (error) {}
          }
          群聊精简卸载.set(键, offWrapper)
          群聊精简AgentMap.set(键, agent)
        }
      }
      const msg = String((最后错误 && 最后错误.message) || 最后错误 || 'unknown').slice(0, 100)
      记账(
        `群聊精简工具面施加失败（${键}）：${msg}；`
          + (兜底挂上
            ? '已用 guard 兜底拒绝白名单外工具，未回退全量'
            : '宿主没有 tools.guard 可兜底，但仍未主动放开全量'),
      )
    } catch (error) {
      记账(`群聊精简工具面挂载异常（未回退全量）：${String((error && error.message) || error).slice(0, 120)}`)
    }
  }

  /** 给这间会话的 agent 挂一个工具闸：外人轮仅放行 wx_say 与安全的只读公众号/B 站看片工具。 */
  const 挂工具闸 = (agent, 键) => {
    if (!agent || !键) return
    if (挂了工具闸.has(键) && 工具闸AgentMap.get(键) === agent) return
    try {
      const 旧卸载 = 工具闸卸载Map.get(键)
      if (旧卸载) {
        try { if (typeof 旧卸载 === 'function') 旧卸载() } catch (error) {}
        工具闸卸载Map.delete(键)
      }
      工具闸AgentMap.delete(键)
      const 工具 = agent.ctx && agent.ctx.tools
      if (!工具 || typeof 工具.guard !== 'function') {
        记账('这层宿主没有 tools.guard —— 外人只能聊天这条挡不住，自己留神')
        return
      }
      const off = 工具.guard((执行) => {
        if (外人轮.has(键)) {
          const 名 = String((执行 && (执行.name || (执行.call && 执行.call.name))) || '').trim()
          const 参 = 执行 && (执行.arguments ?? 执行.args ?? 执行.input ?? 执行.params ?? (执行.call && 执行.call.arguments))
          const 现 = 当前说话人.get(键)
          const 拦截原因 = 判外人工具拦截(名, 参, { 键, 当前聊: 回给表.get(键) || '', 现 })
          if (拦截原因) return 拦截原因
          return undefined
        }
        return undefined
      })
      挂了工具闸.add(键)
      工具闸卸载Map.set(键, off)
      工具闸AgentMap.set(键, agent)
    } catch (error) {
      记账('挂工具闸失败：' + String((error && error.message) || error))
    }
  }


  // ---------- 最近聊过谁（设置页的「绑定」和「屏蔽」直接从这里点，不用手打名字） ----------

  const 轮换状态文件 = join(目录, 'wechat-bridge-rotation.json')
  const 读轮换状态盘 = () => {
    try {
      const o = JSON.parse(readFileSync(轮换状态文件, 'utf8').replace(/^\uFEFF/, ''))
      return pruneRotationState(o, 200)
    } catch (error) {
      return { sessions: {} }
    }
  }
  let 轮换状态 = 读轮换状态盘()
  let 轮换状态上次写 = 0
  let 轮换状态落盘定时 = null
  const 落盘轮换状态 = () => {
    try {
      atomicWriteJsonSync(轮换状态文件, 轮换状态, { spaces: 0 })
    } catch (error) {}
  }
  const 写轮换状态 = (强制 = false) => {
    const 现在 = Date.now()
    if (强制) {
      if (轮换状态落盘定时) {
        try { clearTimeout(轮换状态落盘定时) } catch (error) {}
        轮换状态落盘定时 = null
      }
      轮换状态上次写 = 现在
      落盘轮换状态()
      return
    }
    if (现在 - 轮换状态上次写 < 2000) {
      if (!轮换状态落盘定时) {
        const 延迟 = Math.max(50, 2000 - (现在 - 轮换状态上次写))
        try {
          轮换状态落盘定时 = setTimeout(() => {
            轮换状态落盘定时 = null
            轮换状态上次写 = Date.now()
            落盘轮换状态()
          }, 延迟)
          if (typeof 轮换状态落盘定时.unref === 'function') 轮换状态落盘定时.unref()
        } catch (error) {
          轮换状态上次写 = 现在
          落盘轮换状态()
        }
      }
      return
    }
    轮换状态上次写 = 现在
    落盘轮换状态()
  }

  const 膨胀阈值 = () => {
    const 数 = Number(读配置().会话膨胀轮数)
    return Number.isFinite(数) && 数 >= 0 ? Math.min(500, Math.floor(数)) : 50
  }
  const 上下文阈值 = () => {
    const 数 = Number(读配置().轮换上下文上限)
    return Number.isFinite(数) && 数 >= 0 ? Math.min(2_000_000, Math.floor(数)) : 60_000
  }

  /**
   * 从 DSH 的权威投影读真实进度：sessionStats.turns（全日志轮次，重启不丢）
   * + contextPressure.pressureTokens（最近一次请求的 input + cache 压力）。
   * 读不到就返回 null，绝不猜、绝不把已经在跑的会话归零。
   */
  const 读会话真实进度 = (id) => {
    try {
      const 会话服务 = ctx.get && ctx.get('sessions')
      const 投影 = ctx.get && ctx.get('sessionProjections')
      if (!会话服务 || typeof 会话服务.list !== 'function') return null
      const 目标键 = 会话键(id)
      const 会话 = (会话服务.list() || []).find((x) => 会话键(x && x.id) === 目标键)
      if (!会话) return null
      const 快照 = 投影 && typeof 投影.snapshot === 'function' ? 投影.snapshot(会话) : null
      const 值 = (快照 && 快照.values) || {}
      const 统计 = 值.sessionStats || {}
      const 压力 = 值.contextPressure || {}
      const 轮 = Number(统计.turns != null ? 统计.turns : (会话.turns != null ? 会话.turns : 会话.turnCount))
      const 上 = Number(压力.pressureTokens != null ? 压力.pressureTokens : 会话.contextTokens)
      const turns = Number.isFinite(轮) && 轮 > 0 ? Math.floor(轮) : 0
      const contextTokens = Number.isFinite(上) && 上 > 0 ? Math.floor(上) : 0
      if (!turns && !contextTokens) return null
      return { turns, contextTokens }
    } catch (error) {
      return null
    }
  }

  const 记会话轮次 = (键, 轮, 上下文 = 0) => {
    if (!键) return readRotationProgress(轮换状态, '')
    轮换状态 = recordRotationProgress(轮换状态, 键, { turn: 轮, contextTokens: 上下文, now: Date.now() })
    const 进度 = readRotationProgress(轮换状态, 键)
    const 查 = checkSessionBloat(进度.turns, 膨胀阈值())
    if (查.bloated && !膨胀已提示.has(键)) {
      膨胀已提示.add(键)
      记账(`[会话膨胀] ${键} 已 ${进度.turns} 轮 / context ${进度.contextTokens}（阈值 ${查.threshold} 轮 / ${上下文阈值()}）—— 自动轮换会接续`)
    } else if (!查.bloated) {
      膨胀已提示.delete(键)
    }
    写轮换状态()
    return 进度
  }

  const 记上下文用量 = (键, usage) => {
    if (!键 || !usage) return
    const 总 = Number(usage.totalTokens)
      || (Number(usage.inputTokens) || 0) + (Number(usage.outputTokens) || 0)
        + (Number(usage.cacheReadTokens) || 0) + (Number(usage.cacheWriteTokens) || 0)
    if (!(总 > 0)) return
    轮换状态 = recordContextPressure(轮换状态, 键, 总, Date.now())
    写轮换状态()
  }

  const 膨胀会话列 = (标题表, 配置 = null) => {
    const 阈 = 膨胀阈值()
    const cfg = 配置 || 读配置()
    const 绑定聊天 = new Map()
    for (const b of (cfg.绑定 || [])) {
      const k = 会话键(b && b.会话)
      const c = String((b && b.聊天) || '').trim()
      if (k && c && !绑定聊天.has(k)) 绑定聊天.set(k, c)
    }
    const 出 = []
    for (const [键, 记] of Object.entries(轮换状态.sessions || {})) {
      const 查 = checkSessionBloat(记.turns, 阈)
      if (!查.bloated) continue
      出.push({
        会话: 键,
        聊天: 绑定聊天.get(键) || '',
        标题: (标题表 && 标题表.get(键)) || '…' + String(键).slice(-8),
        轮数: 查.turnCount,
        上下文tokens: 记.contextTokens,
        阈值: 查.threshold,
        建议: 查.advice,
      })
    }
    return 出.sort((a, b) => b.轮数 - a.轮数)
  }

  // ---------- 2026-11-30 会话自动轮换 & 模型报错提醒 ----------

  const 安全群名文件 = (群名) => String(群名 || '').replace(/[\\/:"*?<>|]/g, '_').replace(/\.\.+/g, '_').trim() || 'group'
  let 最近模型报错 = null
  const 记会话模型 = (键, 模型) => {
    if (!键 || !模型) return
    const 净 = resolveSessionModelFallback([模型])
    if (!净) return
    会话模型记录.set(键, 净)
    while (会话模型记录.size > 会话模型记录上限) {
      const 最旧 = 会话模型记录.keys().next()
      if (最旧.done) break
      会话模型记录.delete(最旧.value)
    }
  }

  /**
   * 读 DSH 全局默认模型。
   * 实查内核：Cordis 服务名是 `agentDefaultModel`，准确方法是 `currentSelection()`，
   * 返回扁平 `{ provider, model, reasoningEffort? }`。这里保留 `ctx.get` / 属性访问
   * 与 `current()` / `get()` 的多层兼容，任何一层异常都安全回 null。
   */
  const 读默认模型 = () => {
    try {
      let 服务 = null
      try {
        if (ctx.get) 服务 = ctx.get('agentDefaultModel')
      } catch (error) {}
      if (!服务) {
        try {
          服务 = ctx.agentDefaultModel
        } catch (error) {}
      }
      if (!服务) return null
      let 原 = null
      if (typeof 服务.currentSelection === 'function') 原 = 服务.currentSelection()
      else if (typeof 服务.current === 'function') 原 = 服务.current()
      else if (typeof 服务.get === 'function') 原 = 服务.get()
      return resolveSessionModelFallback([原])
    } catch (error) {
      return null
    }
  }

  /**
   * 读一间会话当前真正生效的模型。
   * ⚠ 实查内核：`ctx.agents.resume({ resumeSessionId })` 不传 agentOptions 时，
   * 内核会用 `agentOptions ?? {}`（见 dsh-agent-loop resume），因此老会话哪怕日志里
   * 已有 `model/selection` / `request/header`，`agent.options.model` 仍是 undefined。
   * 绝不能只看 `agent.options.model` 判死刑；必须先用 `agent.model.current()`
   * （内核会优先读持久化 selection，再回退 options）。
   */
  const 读会话当前模型 = (agent) => {
    if (!agent) return null
    try {
      if (agent.model && typeof agent.model.current === 'function') {
        const 得 = resolveSessionModelFallback([agent.model.current()])
        if (得) return 得
      }
    } catch (error) {}
    try {
      return resolveSessionModelFallback([agent.options])
    } catch (error) {
      return null
    }
  }

  /**
   * 收集去重后的有效模型候选，严格保持调用方给的优先级。
   * 同一 provider/model 只留第一个（reasoningEffort 差异不重复尝试）。
   */
  const 收集模型候选 = (候选们) => {
    const 出 = []
    const 见过 = new Set()
    for (const c of Array.isArray(候选们) ? 候选们 : []) {
      const 得 = resolveSessionModelFallback([c])
      if (!得) continue
      const 键 = `${得.provider}\u0000${得.model}`
      if (见过.has(键)) continue
      见过.add(键)
      出.push(得)
    }
    return 出
  }

  let 最近对话落盘定时 = null
  let 最近对话脏 = false
  const 写最近对话 = () => {
    最近对话脏 = false
    try {
      return 安全写JSON(最近对话文件, serializeRecentDialogs(会话最近对话))
    } catch (error) {
      return false
    }
  }
  /** 会话最近对话修改后防抖约 600ms 落盘；进程退出时由 ctx.effect 同步兜底 flush。 */
  const 调度落盘最近对话 = () => {
    最近对话脏 = true
    try {
      if (最近对话落盘定时) return
      最近对话落盘定时 = setTimeout(() => {
        最近对话落盘定时 = null
        if (最近对话脏) 写最近对话()
      }, 600)
      if (typeof 最近对话落盘定时.unref === 'function') 最近对话落盘定时.unref()
    } catch (error) {
      写最近对话()
    }
  }
  const 立即落盘最近对话 = () => {
    try {
      if (最近对话落盘定时) clearTimeout(最近对话落盘定时)
    } catch (error) {}
    最近对话落盘定时 = null
    if (!最近对话脏) return false
    return 写最近对话()
  }

  const 记最近入站 = (键, who, text) => {
    if (!键) return
    const 净 = String(text || '').replace(/\s+/g, ' ').trim()
    if (!净) return
    const 表 = 会话最近对话.get(键) || []
    表.push({ who: String(who || '').trim(), text: 净.slice(0, 200), reply: '', ts: Date.now() })
    if (表.length > 20) 表.splice(0, 表.length - 20)
    记有界(会话最近对话, 键, 表)
    调度落盘最近对话()
  }

  const 记最近回复 = (键, reply) => {
    if (!键) return
    const 净 = String(reply || '').replace(/\s+/g, ' ').trim()
    if (!净) return
    const 表 = 会话最近对话.get(键)
    if (表 && 表.length && !表[表.length - 1].reply) {
      表[表.length - 1].reply = 净.slice(0, 200)
      表[表.length - 1].ts = Date.now()
      记有界(会话最近对话, 键, 表)
      调度落盘最近对话()
    } else if (表) {
      表.push({ who: '', text: '', reply: 净.slice(0, 200), ts: Date.now() })
      if (表.length > 20) 表.splice(0, 表.length - 20)
      记有界(会话最近对话, 键, 表)
      调度落盘最近对话()
    }
  }

  // 启动水合：从磁盘恢复最近对话 Map；文件不存在或损坏静默忽略。
  try {
    if (existsSync(最近对话文件)) {
      const 原文 = readFileSync(最近对话文件, 'utf8').replace(/^\uFEFF/, '')
      const 水合 = hydrateRecentDialogs(原文)
      const 对们 = Array.isArray(水合) ? 水合 : Object.entries(水合 || {})
      let 条数 = 0
      for (const pair of 对们) {
        if (!Array.isArray(pair) || pair.length < 2) continue
        const 键 = String(pair[0] == null ? '' : pair[0]).trim()
        const 轮 = Array.isArray(pair[1]) ? pair[1] : []
        if (!键 || !轮.length) continue
        记有界(会话最近对话, 键, 轮)
        条数 += 1
      }
      if (条数) 记账(`已从磁盘恢复最近对话 ${条数} 个会话`)
    }
  } catch (error) {}
  ctx.effect(() => () => {
    try {
      立即落盘最近对话()
    } catch (error) {}
  }, 'wechat-bridge: 最近对话落盘收尾')

  const 发宿主桌面通知 = (标题, 内容) => {
    if (process.platform !== 'win32') return
    if (读配置().异常桌面通知 === false) return
    const t = String(标题 || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 60)
    const m = String(内容 || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 180)
    if (!m) return
    try {
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$n = New-Object System.Windows.Forms.NotifyIcon',
        '$n.Icon = [System.Drawing.SystemIcons]::Warning',
        '$n.Visible = $true',
        '$n.ShowBalloonTip(6000, $env:WX_NOTIFY_TITLE, $env:WX_NOTIFY_BODY, [System.Windows.Forms.ToolTipIcon]::Warning)',
        'Start-Sleep -Milliseconds 6500',
        '$n.Dispose()',
      ].join('; ')
      const enc = Buffer.from(ps, 'utf16le').toString('base64')
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', enc],
        {
          windowsHide: true,
          detached: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            WX_NOTIFY_TITLE: t || '微信桥提醒',
            WX_NOTIFY_BODY: m,
          },
        },
      )
      child.unref()
    } catch (error) {}
  }

  const 处理模型报错 = (键, event) => {
    const 错 = classifyTurnError(event)
    if (!错.isError) return false
    const now = Date.now()
    const 配置 = 读配置()
    const 绑项 = (配置.绑定 || []).find((b) => 会话键(b.会话) === 键)
    const 聊名 = (绑项 && 绑项.聊天) || 键
    const 活跃Trace = 活跃Trace表 && typeof 活跃Trace表.get === 'function' ? 活跃Trace表.get(键) : null
    const traceId = (活跃Trace && 活跃Trace.traceId) || ''
    最近模型报错 = { ...错, chat: 聊名, session: 键, at: now }
    try {
      if (rt.log && typeof rt.log.error === 'function') {
        rt.log.error('session', `⚠ [模型报错] ${聊名}：${错.title} —— ${掐短(错.detail, 120)}`, {
          traceId,
          event: 'dsh.error',
          error: { name: 错.code || 'ModelError', message: String(错.detail || 错.title || '') },
          fields: {
            traceId,
            sessionKey: 键,
            errClass: 错.code || '',
            errMsg: 掐短(错.detail || '', 160),
            costMs: 活跃Trace && 活跃Trace.startedAtMs ? Math.max(0, now - Number(活跃Trace.startedAtMs)) : undefined,
          },
        })
      } else {
        记账(`⚠ [模型报错] ${聊名}：${错.title} —— ${掐短(错.detail, 120)}`)
      }
    } catch (error) {}
    const 冷却键 = `${错.code}:${聊名}`
    const 上次 = Number(上次报错通知.get(冷却键) || 0)
    for (const [k, ts] of [...上次报错通知.entries()]) {
      if (k !== 冷却键 && now - Number(ts || 0) >= 10 * 60_000) 上次报错通知.delete(k)
    }
    if (now - 上次 >= 10 * 60_000) {
      记有界(上次报错通知, 冷却键, now)
      发宿主桌面通知(`微信桥 · ${错.title}`, `${聊名} 回复失败：${错.detail}`)
    }
    return true
  }

  // ---------- 2026-12-14 网页版 Gemini 生图（基础格式校验 + 单飞队列 + 验证码暂停告警）----------

  const 找会话所属工作区Id = (原id, { fallbackWechat = true } = {}) => {
    const 目标键 = 会话键(原id)
    const 登记 = ctx.workspaceRegistry || (ctx.get && ctx.get('workspaceRegistry'))
    const 列表 = 登记 && typeof 登记.list === 'function' ? (登记.list() || []) : []
    if (目标键) {
      for (const ws of 列表) {
        const ids = Array.isArray(ws && ws.sessionIds)
          ? ws.sessionIds
          : Array.isArray(ws && ws.sessions)
            ? ws.sessions.map((x) => (x && x.id ? x.id : x))
            : []
        if (ids.some((x) => 会话键(x) === 目标键)) {
          const wid = String(ws.id || ws.workspaceId || '')
          if (wid) 记有界(会话工作区缓存, 目标键, wid)
          return wid
        }
      }
      const 缓存wid = 会话工作区缓存.get(目标键)
      if (缓存wid) return 缓存wid
    }
    if (!fallbackWechat) return ''
    // 兜底：选 wechat 工作区
    const wx = 列表.find((w) => String((w && (w.title || w.path)) || '').toLowerCase().includes('wechat'))
    return wx ? String(wx.id || wx.workspaceId || '') : ''
  }

  const 找会话工作区Id = (原id) => 找会话所属工作区Id(原id, { fallbackWechat: true })

  const 取会话人设信息 = (sessionId, 配置 = 读配置()) => {
    const 虚拟人设 = agyPersonaByVKey.get(sessionId)
    if (虚拟人设 && typeof 虚拟人设 === 'object') {
      const mem = resolvePersonaMemoryBucket({
        personas: 配置 && 配置.人设列表,
        defaultPersonaId: 配置 && 配置.默认人设,
        workspaceId: 虚拟人设.workspaceId,
        isolateMemory: !(配置 && 配置.人设独立记忆 === false),
      })
      return { workspaceId: 虚拟人设.workspaceId || '', ...mem, persona: 虚拟人设 }
    }
    const wsId = 找会话所属工作区Id(sessionId, { fallbackWechat: false })
    const mem = resolvePersonaMemoryBucket({
      personas: 配置 && 配置.人设列表,
      defaultPersonaId: 配置 && 配置.默认人设,
      workspaceId: wsId,
      isolateMemory: !(配置 && 配置.人设独立记忆 === false),
    })
    return { workspaceId: wsId, ...mem }
  }

  const 取会话记忆桶 = (sessionId, 配置 = 读配置()) => 取会话人设信息(sessionId, 配置).bucketId

  const 取聊天记忆桶 = (聊天, 聊天id = '', 配置 = 读配置()) => {
    const sid = 聊天到会话(聊天, 聊天id)
    return sid ? 取会话记忆桶(sid, 配置) : ''
  }

  // ---------- 工作区 AGENTS.md 探测 / 内置聊天基座 ----------

  /** 工作区 AGENTS.md 探测缓存：path → { at, 值 }，TTL 30 秒；/ensure-agents 写入后立刻清。 */
  const 规整工作区 = (ws) => {
    if (!ws || typeof ws !== 'object') return null
    const id = String(ws.id || ws.workspaceId || '').trim()
    const title = String(ws.title || ws.name || ws.label || '').trim()
    const path = String(ws.path || ws.dir || ws.rootPath || ws.directory || '').trim()
    if (!id && !path) return null
    return { id, title, path }
  }

  const 工作区列表 = () => {
    try {
      const 登记 = ctx.workspaceRegistry || (ctx.get && ctx.get('workspaceRegistry'))
      if (!登记 || typeof 登记.list !== 'function') return []
      return (登记.list() || []).map(规整工作区).filter(Boolean)
    } catch (error) {
      return []
    }
  }

  /** 按会话 id 找工作区；兜底（兜底=true）时找名称 / 路径含 wechat 的工作区。 */
  const 找工作区详情 = (会话id = '', 兜底 = true) => {
    try {
      const 登记 = ctx.workspaceRegistry || (ctx.get && ctx.get('workspaceRegistry'))
      if (!登记) return null
      const 键 = 会话键(会话id)
      const 取登记工作区 = (wid) => {
        const id = String(wid || '').trim()
        if (!id || typeof 登记.get !== 'function') return null
        try {
          const 原始 = 登记.get(id)
          const raw = 原始 && 原始.workspace ? 原始.workspace : 原始
          return 规整工作区(raw)
        } catch (error) {
          return null
        }
      }
      const 取列表 = () => {
        if (typeof 登记.list !== 'function') return []
        try {
          return 登记.list() || []
        } catch (error) {
          return []
        }
      }
      if (键) {
        const 缓存wid = 会话工作区缓存.get(键)
        const 缓存命中 = 取登记工作区(缓存wid)
        if (缓存命中) return 缓存命中
        const 列表 = 取列表()
        for (const raw of 列表) {
          const 原会话 = Array.isArray(raw && raw.sessionIds)
            ? raw.sessionIds
            : Array.isArray(raw && raw.sessions)
              ? raw.sessions
              : []
          if (原会话.some((x) => 会话键(x && x.id ? x.id : x) === 键)) {
            const ws = 规整工作区(raw)
            if (ws) {
              if (ws.id) 记有界(会话工作区缓存, 键, ws.id)
              return ws
            }
          }
        }
        if (缓存wid) {
          const 命中 = 列表.map(规整工作区).filter(Boolean).find((w) => w.id === 缓存wid)
          if (命中) return 命中
        }
      }
      if (!兜底) return null
      for (const raw of 取列表()) {
        const ws = 规整工作区(raw)
        if (!ws) continue
        if (`${ws.title} ${ws.path}`.toLowerCase().includes('wechat')) return ws
      }
      return null
    } catch (error) {
      return null
    }
  }

  /** 优先默认会话，其次各绑定会话所属工作区，最后兜底名称 / 路径含 wechat 的工作区。 */
  const 找微信工作区 = (配置参数 = null) => {
    const 配置 = 配置参数 && typeof 配置参数 === 'object' ? 配置参数 : 读配置()
    const 候选 = [配置.默认会话]
      .concat((配置.绑定 || []).map((b) => b && b.会话))
      .map((x) => String(x || '').trim())
      .filter(Boolean)
    for (const id of 候选) {
      const ws = 找工作区详情(id, false)
      if (ws && ws.path) return ws
    }
    return 找工作区详情('', true)
  }

  const 工作区Agents信息 = (wsPath) => {
    const 目录路径 = String(wsPath || '').trim()
    if (!目录路径) return { exists: false, length: 0, path: '' }
    const targetPath = join(目录路径, 'AGENTS.md')
    const 现在 = Date.now()
    const 缓存 = 基座探测缓存.get(targetPath)
    if (缓存 && 现在 - Number(缓存.at || 0) < 基座缓存毫秒) return 缓存.值
    let 值 = { exists: false, length: 0, path: targetPath }
    try {
      if (existsSync(targetPath)) {
        const 文本 = readFileSync(targetPath, 'utf8')
        值 = { exists: true, length: String(文本).length, path: targetPath }
      }
    } catch (error) {}
    基座探测缓存.set(targetPath, { at: 现在, 值 })
    return 值
  }

  const 清Agents缓存 = (targetPath) => {
    try {
      if (targetPath) 基座探测缓存.delete(targetPath)
    } catch (error) {}
  }

  const 取工具名列表 = (reg) => {
    if (!reg) return []
    if (typeof reg[Symbol.iterator] === 'function') {
      return [...reg].map((x) => (typeof x === 'string' ? x : String((x && (x.name || x.id)) || '')))
    }
    return typeof reg.keys === 'function' ? [...reg.keys()] : []
  }

  /** 从活会话的工具表里认出 B 站看片工具；拿不到就回空串，不抛异常。 */
  const 读B站工具 = (agent) => {
    if (!agent) return ''
    try {
      const reg = ctx.tools && typeof ctx.tools.view === 'function' ? ctx.tools.view(agent) : null
      const 配置 = typeof 读配置 === 'function' ? 读配置() : null
      return detectBiliToolFromNames(取工具名列表(reg), { nativeEnabled: !(配置 && 配置.B站内置看片 === false) })
    } catch (error) {
      return ''
    }
  }

  /** 能力体检 B 站探测 30 秒进程内缓存：{ result, at }，配置保存 / 新建切绑会话时清空。 */
  const 能力体检B站缓存 = { result: '', at: 0 }
  const 能力体检B站缓存TTL = 30_000
  const 清能力体检B站缓存 = () => {
    能力体检B站缓存.result = ''
    能力体检B站缓存.at = 0
  }

  /** 能力体检专用：按全局工具表 → 默认/绑定/其他活会话 → profile 启用包依次探测 B 站插件。 */
  const 探测能力体检B站工具 = (配置, 清单) => {
    const 现在 = Date.now()
    if (能力体检B站缓存.at > 0 && 现在 - 能力体检B站缓存.at < 能力体检B站缓存TTL) {
      return 能力体检B站缓存.result
    }
    const toolLists = []
    try {
      if (ctx.tools && typeof ctx.tools.list === 'function') {
        const g = 取工具名列表(ctx.tools.list())
        if (g.length) toolLists.push(g)
      }
    } catch (error) {}
    try {
      if (ctx.tools && typeof ctx.tools.view === 'function') {
        const g = 取工具名列表(ctx.tools.view())
        if (g.length) toolLists.push(g)
      }
    } catch (error) {}

    const 候选会话 = [
      配置 && 配置.默认会话,
      ...((配置 && Array.isArray(配置.绑定) ? 配置.绑定 : []).map((b) => b && b.会话)),
      ...(Array.isArray(清单) ? 清单.map((x) => x && x.id) : []),
    ]
    const 已查 = new Set()
    for (const sid of 候选会话) {
      const id = String(sid || '').trim()
      if (!id || 已查.has(id)) continue
      已查.add(id)
      const a = 找agent(id)
      if (!a) continue
      try {
        const reg = ctx.tools && typeof ctx.tools.view === 'function' ? ctx.tools.view(a) : null
        const list = 取工具名列表(reg)
        if (list.length) toolLists.push(list)
      } catch (error) {}
    }

    let profilePkg = null
    let installedPackages = null
    try {
      const nmDir = 宿主模块根
      if (取文件名(nmDir) === 'node_modules') {
        const pkgPath = join(dirname(nmDir), 'package.json')
        if (existsSync(pkgPath)) {
          const raw = String(readFileSync(pkgPath, 'utf8')).replace(/^\uFEFF/, '')
          profilePkg = JSON.parse(raw)
          installedPackages = existsSync(join(nmDir, 'dsh-bili-humanism')) ? ['dsh-bili-humanism'] : []
        }
      }
    } catch (error) {}

    const result = resolveBiliCapability({
      toolLists,
      profilePkg,
      installedPackages,
      nativeEnabled: !(配置 && 配置.B站内置看片 === false),
    })
    能力体检B站缓存.result = result
    能力体检B站缓存.at = 现在
    return result
  }

  const 执行轮换会话核心 = async ({
    锁键,
    展示名,
    原id,
    是群 = false,
    当前轮数 = 0,
    原会话 = null,
    useDefaultModel = false,
    触发源 = '自动',
    clean = false,
    目标工作区Id = '',
    人设名 = '',
    人设专属模型 = '',
    carryGroupMemory = true,
    preserveOldSession = false,
    提交绑定,
  }) => {
    const lockKey = String(锁键 || '').trim()
    const label = String(展示名 || lockKey || '微信会话').trim()
    const oldId = String((原会话 && 原会话.id) || 原id || '').trim()
    const 指定工作区 = String(目标工作区Id || '').trim()
    if (!lockKey || (!oldId && !指定工作区)) return { ok: false, chat: label, 说: '缺少原会话信息' }
    if (正在轮换.has(lockKey)) return { ok: false, chat: label, 说: '正在轮换中，请稍候' }

    const sc = (ctx.get && ctx.get('sessionController')) || ctx.sessionController
    if (!sc || typeof sc.create !== 'function') {
      记账(`${触发源}轮换跳过（${label}）：宿主没有 sessionController.create`)
      return { ok: false, chat: label, 说: '宿主没有 sessionController.create' }
    }
    const 键 = oldId ? 会话键(oldId) : ''
    const wsId = 指定工作区 || 找会话工作区Id(oldId)
    if (!wsId) {
      记账(`${触发源}轮换跳过（${label}）：找不到原会话所属工作区`)
      return { ok: false, chat: label, 说: '找不到原会话所属工作区' }
    }

    // 2026-12-01：轮换前先把全部有效候选排好序并去重。按触发源决定优先级：
    // - useDefaultModel：DSH 全局默认 → 旧会话缓存 / 旧 agent
    // - 自动轮换 / 微信指令：旧会话缓存 / 旧 agent → DSH 全局默认
    // 完全拿不到可用模型时，必须在 sc.create 之前取消，绝不制造无主空会话。
    const 目标人设 = findPersonaByWorkspace(normalizePersonaList(读配置().人设列表), wsId)
    const 人设模型 = parsePersonaDshModel(人设专属模型 || (目标人设 && 目标人设.dshModel) || '')
    const 旧缓存 = 键 ? 会话模型记录.get(键) : null
    const 旧agent = oldId ? 找agent(oldId) : null
    const 旧会话模型 = 读会话当前模型(旧agent)
    const 默认模型 = 读默认模型()
    const 原wsId = oldId ? 找会话所属工作区Id(oldId, { fallbackWechat: false }) : ''
    const 跨工作区 = Boolean(原wsId && wsId && 原wsId !== wsId)
    const 候选们 = 收集模型候选(
      resolveRotateModelCandidates({
        personaModel: 人设模型,
        defaultModel: 默认模型,
        cachedModel: 旧缓存,
        sessionModel: 旧会话模型,
        useDefaultModel,
        isCrossWorkspace: 跨工作区,
      }),
    )
    if (!候选们.length) {
      记账(`${触发源}轮换取消（${label}）：拿不到可用模型，未创建新会话`)
      return {
        ok: false,
        chat: label,
        说: `「${label}」旧会话和 DSH 都没有可用模型，已取消轮换（不创建无模型空会话）：请先在 DSH 里给旧会话选一个可用模型`,
      }
    }

    if (键 && 旧会话轮换锁.has(键)) return { ok: false, chat: label, 说: '旧会话正在轮换中，请稍候' }
    const 回滚新会话 = async (新id值) => {
      const 新键值 = 会话键(新id值)
      if (新键值) {
        try { 会话工作区缓存.delete(新键值) } catch (error) {}
        try { 会话模型记录.delete(新键值) } catch (error) {}
        try { 待交接前言.delete(新键值) } catch (error) {}
      }
      const 清理方法 = [
        [sc, 'delete'], [sc, 'remove'], [sc, 'dispose'],
        [sc, 'deleteSession'], [sc, 'removeSession'],
        [ctx.sessions, 'delete'], [ctx.sessions, 'remove'],
        [ctx.sessions, 'deleteSession'], [ctx.sessions, 'removeSession'],
      ]
      for (const [对象, 方法名] of 清理方法) {
        if (对象 && typeof 对象[方法名] === 'function') {
          try {
            await 对象[方法名](新id值)
            return true
          } catch (error) {}
        }
      }
      return false
    }

    正在轮换.add(lockKey)
    if (键) 旧会话轮换锁.add(键)
    let 已创建新id = ''
    try {
      const created = await sc.create({ workspaceId: wsId })
      const 新id = String((created && (created.sessionId || created.id)) || '').trim()
      if (!新id) {
        记账(`${触发源}轮换失败（${label}）：宿主创建会话未返回 sessionId`)
        return { ok: false, chat: label, 说: '宿主创建会话未返回 sessionId' }
      }
      已创建新id = 新id
      const 新键 = 会话键(新id)
      记有界(会话工作区缓存, 新键, wsId)
      清能力体检B站缓存()
      const 新标题 = buildRotateTitle(label, Date.now(), 人设名)
      if (typeof sc.rename === 'function') {
        await sc.rename({ sessionId: 新id, title: 新标题 }).catch(() => {})
      }
      // 2026-12-19：create 成功后优先直接通过 live Agent 的 agent.model.select 写入单会话模型
      // （先经 ctx.llm.resolveCallConfig 校验可用性），绕开 sc.selectModel 顺带调用
      // agentDefaultModel.saveSelection 覆盖 DSH 全局默认模型的副作用；仅当宿主未暴露
      // agent.model.select 时才兼容回退 sc.selectModel/setModel 并尝试还原全局默认。
      let 新agent = 找agent(新id)
      if (!新agent && ctx.agents && typeof ctx.agents.resume === 'function') {
        try {
          await ctx.agents.resume({ resumeSessionId: 新id })
          新agent = 找agent(新id)
        } catch (error) {}
      }
      const 构选型 = (候选) => ({
        provider: 候选.provider,
        model: 候选.model,
        ...(候选.reasoningEffort ? { reasoningEffort: 候选.reasoningEffort } : {}),
      })
      const 取llm服务 = () => {
        try {
          return (ctx.get && ctx.get('llm')) || ctx.llm || null
        } catch (error) {
          return (ctx && ctx.llm) || null
        }
      }
      const 写单会话模型 = 新agent && 新agent.model && typeof 新agent.model.select === 'function'
        ? async (候选) => {
            const selected = 构选型(候选)
            const llm = 取llm服务()
            if (llm && typeof llm.resolveCallConfig === 'function') {
              await llm.resolveCallConfig(selected)
            }
            新agent.model.select(selected)
            if (typeof 新agent.model.current === 'function') {
              const 实生效 = 读会话当前模型(新agent)
              if (!实生效 || 实生效.provider !== selected.provider || 实生效.model !== selected.model) {
                throw new Error('agent.model.select 后未生效')
              }
            }
            if (ctx.sessions && typeof ctx.sessions.flush === 'function' && 新agent.session) {
              await Promise.resolve(ctx.sessions.flush(新agent.session)).catch(() => {})
            }
          }
        : null
      const 走兼容写模型 = !写单会话模型
      const 写模型 = 写单会话模型
        || (typeof sc.selectModel === 'function'
          ? (候选) => sc.selectModel({ sessionId: 新id, ...构选型(候选) })
          : typeof sc.setModel === 'function'
            ? (候选) => sc.setModel({ sessionId: 新id, ...构选型(候选) })
            : null)
      if (!写模型) {
        记账(`${触发源}轮换取消（${label}）：宿主没有 agent.model.select / selectModel / setModel，已放弃切绑`)
        await 回滚新会话(新id)
        return { ok: false, chat: label, 说: '宿主没有 agent.model.select / selectModel / setModel，已放弃切绑（聊天仍留在旧会话）' }
      }
      let 已选模型 = null
      let 最后错误 = ''
      for (const 候选 of 候选们) {
        try {
          await 写模型(候选)
          已选模型 = 候选
          break
        } catch (error) {
          最后错误 = String((error && error.message) || error).slice(0, 160)
          记账(`${触发源}轮换（${label}）：候选 ${候选.provider}/${候选.model} 写入失败，试下一个：${最后错误}`)
        }
      }
      if (!已选模型) {
        记账(`${触发源}轮换取消（${label}）：新会话 ${新id} 所有候选模型都写失败，已放弃切绑：${最后错误}`)
        await 回滚新会话(新id)
        return { ok: false, chat: label, 说: `新会话写模型失败，已放弃切绑（聊天仍留在旧会话）：${最后错误}` }
      }
      if (走兼容写模型 && 默认模型) {
        const 变了 = 默认模型.provider !== 已选模型.provider
          || 默认模型.model !== 已选模型.model
          || String(默认模型.reasoningEffort || '') !== String(已选模型.reasoningEffort || '')
        if (变了) {
          try {
            const 默认服务 = (ctx.get && ctx.get('agentDefaultModel')) || ctx.agentDefaultModel
            if (默认服务 && typeof 默认服务.saveSelection === 'function') {
              void Promise.resolve(默认服务.saveSelection(构选型(默认模型))).catch(() => {})
            }
          } catch (error) {}
        }
      }
      记会话模型(新键, 已选模型)

      const 配置 = 读配置()
      const 携数 = clean ? 0 : Math.max(0, Math.min(20, Number(配置.轮换携带条数 == null ? 6 : 配置.轮换携带条数) || 0))
      const 同会话绑定数 = 键 ? (配置.绑定 || []).filter((b) => 会话键(b.会话) === 键).length : 0
      const 是否默认共享 = !键 || preserveOldSession || 同会话绑定数 > 1 || Boolean(配置.默认会话 && 会话键(配置.默认会话) === 键)
      const 最近 = 携数 > 0 && !是否默认共享 ? (会话最近对话.get(键) || []).slice(-携数) : []
      let 对话前言 = 携数 > 0 && 最近.length ? buildRotateHandoff(最近, label, 是群, 1200) : ''
      let 群精华前言 = ''
      let 带群精华 = false
      // 2026-11-30：群聊换房时顺手携带 ~/.dsh/memory/groups/<群名>.md 最近 5 天精华摘要，防换房失忆（即使 clean 清对话泡沫换房也保留群精华）。
      if (carryGroupMemory && 是群 && label) {
        try {
          const 群精华路 = join(目录, 'memory', 'groups', `${安全群名文件(label)}.md`)
          if (existsSync(群精华路)) {
            const 摘 = readGroupMemoryExcerpt(readFileSync(群精华路, 'utf8'), 5, 900)
            if (摘) {
              带群精华 = true
              群精华前言 = `（这是「${label}」最近几天的群聊精华记忆，像本来就记得一样自然接话，别提“根据记忆文档”：\n${摘}\n）`
            }
          }
        } catch (error) {}
      }
      // 再次读最新配置后原子切绑，避免覆盖用户刚改的其他项；旧会话原样留档不动
      const 切果 = 提交绑定(读配置(), 键, 新id)
      if (!切果 || !切果.ok) {
         const 原因 = (切果 && 切果.说) || '绑定配置写入失败'
        记账(`${触发源}轮换取消（${label}）：${原因}`)
        await 回滚新会话(新id)
        return { ok: false, chat: label, 说: 原因 }
      }
      清能力体检B站缓存()
      if (对话前言 || 群精华前言) {
        const 原队列 = Array.isArray(待交接前言.get(新键))
          ? 待交接前言.get(新键).filter((x) => x && x.targetChat !== label)
          : []
        原队列.push({
          targetChat: label,
          isGroup: 是群,
          groupExcerpt: 群精华前言,
          dialogHandoff: 对话前言,
          at: Date.now(),
        })
        待交接前言.set(新键, 原队列.slice(-12))
      }

      // 只有确认「写模型 + 切绑」都成功后才记冷却，避免写模型失败白卡 5 分钟。
      记有界(上次轮换时间, lockKey, Date.now())
      if (键 && !preserveOldSession) {
        轮换状态 = markSessionRotated(轮换状态, 键, Date.now())
        写轮换状态(true)
        // 提交绑定成功后重读最新配置：旧会话可能仍被其他绑定 / 默认会话共享引用。
        const 最新配置 = 读配置()
        const 旧会话仍共享 = (Array.isArray(最新配置.绑定) ? 最新配置.绑定 : [])
          .some((b) => 会话键(b && b.会话) === 键)
          || Boolean(最新配置.默认会话 && 会话键(最新配置.默认会话) === 键)
        if (!旧会话仍共享) {
          const 旧活跃 = 会话活跃群友.get(键)
          if (是群 && 旧活跃 && 旧活跃.size) {
            记有界(会话活跃群友, 新键, new Map(旧活跃))
          }
          会话活跃群友.delete(键)
          const oldOffSlim = 群聊精简卸载.get(键)
          if (oldOffSlim) 群聊精简卸载.delete(键)
          const 旧会话清理 = () => {
            try {
              if (typeof oldOffSlim === 'function') oldOffSlim()
            } catch (e) {}
            if (typeof rt.cleanupSessionRuntime === 'function') rt.cleanupSessionRuntime(键)
            try { 上次轮换时间.delete(键) } catch (e) {}
          }
          const 旧放行 = 刚轮换旧会话.get(键)
          if (旧放行 && typeof 旧放行.cleanup === 'function') {
            try { 旧放行.cleanup() } catch (e) {}
          }
          let gcTimer = null
          const 安全旧清理 = () => {
            if (gcTimer) {
              clearTimeout(gcTimer)
              gcTimer = null
            }
            const 复核配置 = 读配置()
            const 仍被引用 = (Array.isArray(复核配置.绑定) ? 复核配置.绑定 : [])
              .some((b) => 会话键(b && b.会话) === 键)
              || Boolean(复核配置.默认会话 && 会话键(复核配置.默认会话) === 键)
            if (仍被引用) return
            旧会话清理()
          }
          gcTimer = setTimeout(() => {
            gcTimer = null
            const cur = 刚轮换旧会话.get(键)
            if (cur && cur.cleanup === 安全旧清理) {
              刚轮换旧会话.delete(键)
              try { 安全旧清理() } catch (e) {}
            }
          }, 61_000)
          try { if (typeof gcTimer.unref === 'function') gcTimer.unref() } catch (e) {}
          // 保留旧会话工具面与工具闸 60s（或到旧会话在途 turn/end 完成），防宽限期内放行回全量。
          刚轮换旧会话.set(键, { until: Date.now() + 60_000, chat: label, cleanup: 安全旧清理 })
        }
      }
      const 交接说明 = clean
        ? '全新上下文'
        : 最近.length
          ? `携带 ${最近.length} 轮交接${带群精华 ? ' + 群记忆' : ''}`
          : 带群精华
            ? '衔接群记忆'
            : ''
      记账(
        `🔄 ${触发源}轮换会话（${label}）：旧会话${当前轮数 ? ` ${当前轮数} 轮` : ''}留档 → 新会话「${新标题}」（${新id}`
          + `${交接说明 ? `，${交接说明}` : ''}）`,
      )
      return {
        ok: true,
        chat: label,
        oldSessionId: oldId,
        sessionId: 新id,
        title: 新标题,
        carried: 最近.length,
        hasGroupMemory: 带群精华,
        clean: Boolean(clean),
        说: `已为「${label}」换新会话「${新标题}」${交接说明 ? `（${交接说明}）` : ''}`,
      }
    } catch (error) {
      if (已创建新id) {
        try { await 回滚新会话(已创建新id) } catch (e) {}
      }
      const msg = String((error && error.message) || error).slice(0, 120)
      记账(`${触发源}轮换失败（${label}）：${msg}`)
      return { ok: false, chat: label, 说: msg }
    } finally {
      正在轮换.delete(lockKey)
      if (键) 旧会话轮换锁.delete(键)
    }
  }

  const 执行轮换绑定会话 = async (聊天, { 当前轮数 = 0, 原会话 = null, useDefaultModel = false, 触发源 = '自动', clean = false, chatId = '' } = {}) => {
    const 聊名 = String(聊天 || '').trim()
    const 码 = String(chatId || '').trim()
    if (!聊名 && !码) return { ok: false, 说: '缺聊天名' }

    const 配置 = 读配置()
    const 绑项 = (配置.绑定 || []).find((b) => (聊名 && b.聊天 === 聊名) || (码 && b.聊天 === 码))
    if (!绑项 || !绑项.会话) return { ok: false, 说: `未找到「${聊名 || 码}」的绑定会话` }
    const 目标聊名 = String(绑项.聊天 || 聊名).trim()

    const r = await 执行轮换会话核心({
      锁键: 目标聊名,
      展示名: 目标聊名,
      原id: 绑项.会话,
      是群: 猜群聊(目标聊名),
      当前轮数,
      原会话,
      useDefaultModel,
      触发源,
      clean,
      提交绑定: (最新, 旧键, 新id) => {
        const 仍绑旧 = (最新.绑定 || []).some((b) => b.聊天 === 目标聊名 && 会话键(b.会话) === 旧键)
        if (!仍绑旧) return { ok: false, 说: '绑定已被手动修改' }
        const 新绑 = (最新.绑定 || []).map((b) => (b.聊天 === 目标聊名 ? { ...b, 会话: 新id } : b))
        if (!写配置({ ...最新, 绑定: 新绑 })) {
          return { ok: false, 说: '新会话模型已写，但绑定配置写不进去，已放弃切绑（聊天仍留在旧会话）' }
        }
        return { ok: true }
      },
    })
    if (r && r.ok) void 关闭聊天反重力会话(目标聊名)
    return r
  }

  const 执行轮换默认会话 = async ({ useDefaultModel = false, 触发源 = '手动', clean = false } = {}) => {
    const 配置 = 读配置()
    const 原默认 = String(配置.默认会话 || '').trim()
    if (!原默认) return { ok: false, chat: '默认会话', target: 'default', 说: '还没设置「默认会话」' }
    const r = await 执行轮换会话核心({
      锁键: '__default__',
      展示名: '默认会话',
      原id: 原默认,
      是群: false,
      useDefaultModel,
      触发源,
      clean,
      提交绑定: (最新, 旧键, 新id) => {
        if (会话键(最新.默认会话) !== 旧键) return { ok: false, 说: '默认会话已被手动修改' }
        if (!写配置({ ...最新, 默认会话: 新id })) {
          return { ok: false, 说: '新会话模型已写，但默认会话配置写不进去，已放弃切绑' }
        }
        return { ok: true }
      },
    })
    if (r && r.ok) void 关闭聊天反重力会话()
    return { ...r, target: 'default' }
  }

  const 执行轮换全部会话 = async ({ useDefaultModel = false, 触发源 = '手动', clean = false } = {}) => {
    const 配置 = 读配置()
    const 绑们 = []
    const 见过 = new Set()
    for (const b of 配置.绑定 || []) {
      const 名 = String((b && b.聊天) || '').trim()
      const 会 = String((b && b.会话) || '').trim()
      if (!名 || !会 || 见过.has(名)) continue
      见过.add(名)
      绑们.push(名)
    }
    const 有默认 = Boolean(String(配置.默认会话 || '').trim())
    const results = []
    for (const 名 of 绑们) {
      results.push(await 执行轮换绑定会话(名, { useDefaultModel, 触发源, clean }))
    }
    if (有默认) {
      results.push(await 执行轮换默认会话({ useDefaultModel, 触发源, clean }))
    }
    const total = results.length
    if (!total) {
      return { ok: false, scope: 'all', clean: Boolean(clean), total: 0, succeeded: 0, failed: 0, results: [], 说: '还没有可换新的绑定会话或默认会话' }
    }
    if (results.some((x) => x && x.ok)) void 关闭聊天反重力会话()
    const succeeded = results.filter((x) => x && x.ok).length
    const failed = total - succeeded
    const 说 = failed === 0
      ? `已全部换新 ${succeeded} 间会话${clean ? '（全新上下文）' : '（保留交接记忆）'}`
      : succeeded > 0
        ? `已换新 ${succeeded}/${total} 间会话，${failed} 间失败：${results.filter((x) => !x.ok).map((x) => `${x.chat || '会话'}(${x.说 || '失败'})`).join('；')}`
        : `全部换新失败：${results.map((x) => `${x.chat || '会话'}(${x.说 || '失败'})`).join('；')}`
    return {
      ok: succeeded > 0 && failed === 0,
      partial: succeeded > 0 && failed > 0,
      scope: 'all',
      clean: Boolean(clean),
      total,
      succeeded,
      failed,
      results,
      说,
    }
  }

  const 解析人设目标 = (配置, { personaId = '', query = '', useDefault = false } = {}) => {
    const 列表 = Array.isArray(配置 && 配置.人设列表) ? 配置.人设列表 : []
    if (!列表.length) {
      return { ok: false, 说: '还没有配置人设工作区（请先去设置页「路由与权限 → 多工作区人设」添加）' }
    }
    let 命中 = null
    if (useDefault || personaId === '__default__') {
      const defId = sanitizePersonaId(配置.默认人设)
      if (!defId) return { ok: false, 说: '还没设置「默认人设」（请先在设置页选一个默认人设）' }
      命中 = 列表.find((p) => p.id === defId) || null
      if (!命中) return { ok: false, 说: `默认人设「${defId}」不在人设列表里` }
    } else {
      命中 = findPersonaByQuery(列表, personaId || query)
      if (!命中) {
        const 可用 = 列表.map((p) => p.name).slice(0, 6).join('、')
        return { ok: false, 说: `没找到人设「${personaId || query || '空'}」${可用 ? `；可用：${可用}` : ''}` }
      }
    }
    const 工作区 = 工作区列表().find((w) => w.id === 命中.workspaceId)
    if (!工作区) {
      return { ok: false, 说: `人设「${命中.name}」绑定的工作区不存在或未加载，请到设置页重新选择工作区` }
    }
    const 桶判 = resolvePersonaMemoryBucket({
      personas: 列表,
      defaultPersonaId: 配置.默认人设,
      personaId: 命中.id,
      isolateMemory: 配置.人设独立记忆 !== false,
    })
    return { ok: true, persona: 命中, workspace: 工作区, bucketId: 桶判.bucketId, isolatedMemory: 桶判.isolated }
  }

  const 执行切换人设 = async ({
    personaId = '',
    query = '',
    useDefault = false,
    scope = 'current',
    chat = '',
    chatId = '',
    isGroup = null,
    keepGroupMemory = false,
    keepDialog = false,
    useDefaultModel = false,
    触发源 = '手动',
  } = {}) => {
    const 配置 = 读配置()
    const 查 = 解析人设目标(配置, { personaId, query, useDefault })
    if (!查.ok) return { ok: false, 说: 查.说 }
    const { persona, workspace, bucketId, isolatedMemory } = 查
    const clean = !keepDialog
    const carryGroupMemory = Boolean(keepGroupMemory)
    const 公共附加 = {
      persona,
      personaId: persona.id,
      personaName: persona.name,
      workspaceId: workspace.id,
      workspaceTitle: workspace.title || workspace.path || workspace.id,
      bucketId,
      isolatedMemory,
    }

    const 切默认 = async () => {
      const 现 = 读配置()
      const 原默认 = String(现.默认会话 || '').trim()
      const r = await 执行轮换会话核心({
        锁键: '__default__',
        展示名: '默认会话',
        原id: 原默认,
        是群: false,
        useDefaultModel,
        触发源: `${触发源}切人设(${persona.name})`,
        clean,
        目标工作区Id: workspace.id,
        人设名: persona.name,
        人设专属模型: persona.dshModel || '',
        carryGroupMemory: false,
        提交绑定: (最新, 旧键, 新id) => {
          if (旧键 && 会话键(最新.默认会话) !== 旧键) return { ok: false, 说: '默认会话已被手动修改' }
          if (!写配置({ ...最新, 默认会话: 新id })) {
            return { ok: false, 说: '新会话模型已写，但默认会话配置写不进去，已放弃切绑' }
          }
          return { ok: true }
        },
      })
      if (r && r.ok) void 关闭聊天反重力会话()
      return { ...r, ...公共附加, target: 'default' }
    }

    const 切指定聊 = async (聊名入, 码入 = '', 群判 = null) => {
      const 聊名 = String(聊名入 || '').trim()
      const 码 = String(码入 || '').trim()
      if (!聊名 && !码) return { ok: false, 说: '缺少目标聊天名' }
      const 现 = 读配置()
      const 绑项 = (现.绑定 || []).find((b) => (聊名 && b.聊天 === 聊名) || (码 && b.聊天 === 码))
      const 目标聊名 = String((绑项 && 绑项.聊天) || 聊名 || 码).trim()
      const 是群聊 = typeof 群判 === 'boolean' ? 群判 : 猜群聊(目标聊名)
      if (绑项 && 绑项.会话) {
        const r = await 执行轮换会话核心({
          锁键: 目标聊名,
          展示名: 目标聊名,
          原id: 绑项.会话,
          是群: 是群聊,
          useDefaultModel,
          触发源: `${触发源}切人设(${persona.name})`,
          clean,
          目标工作区Id: workspace.id,
          人设名: persona.name,
          人设专属模型: persona.dshModel || '',
          carryGroupMemory,
          提交绑定: (最新, 旧键, 新id) => {
            const 仍绑旧 = (最新.绑定 || []).some((b) => b.聊天 === 目标聊名 && 会话键(b.会话) === 旧键)
            if (!仍绑旧) return { ok: false, 说: '绑定已被手动修改' }
            const 新绑 = (最新.绑定 || []).map((b) => (b.聊天 === 目标聊名 ? { ...b, 会话: 新id } : b))
            if (!写配置({ ...最新, 绑定: 新绑 })) {
              return { ok: false, 说: '新会话模型已写，但绑定配置写不进去，已放弃切绑' }
            }
            return { ok: true }
          },
        })
        if (r && r.ok) void 关闭聊天反重力会话(目标聊名)
        return { ...r, ...公共附加, createdBinding: false }
      }
      // 该聊尚未单独绑定：自动为它新建指向目标工作区的独立绑定，不波及其他共享默认会话的聊天。
      const r = await 执行轮换会话核心({
        锁键: 目标聊名,
        展示名: 目标聊名,
        原id: String(现.默认会话 || '').trim(),
        是群: 是群聊,
        useDefaultModel,
        触发源: `${触发源}切人设(${persona.name})`,
        clean: true,
        目标工作区Id: workspace.id,
        人设名: persona.name,
        人设专属模型: persona.dshModel || '',
        carryGroupMemory,
        preserveOldSession: true,
        提交绑定: (最新, _旧键, 新id) => {
          const 原绑 = Array.isArray(最新.绑定) ? 最新.绑定 : []
          const 已有 = 原绑.some((b) => b.聊天 === 目标聊名)
          const 新绑 = 已有
            ? 原绑.map((b) => (b.聊天 === 目标聊名 ? { ...b, 会话: 新id } : b))
            : 原绑.concat([{ 聊天: 目标聊名, 会话: 新id }])
          if (!写配置({ ...最新, 绑定: 新绑 })) {
            return { ok: false, 说: '新会话模型已写，但绑定配置写不进去，已放弃切绑' }
          }
          return { ok: true }
        },
      })
      if (r && r.ok) void 关闭聊天反重力会话(目标聊名)
      return { ...r, ...公共附加, createdBinding: Boolean(r && r.ok) }
    }

    if (scope === 'default') return 切默认()
    if (scope === 'all') {
      const 绑们 = []
      const 见过 = new Set()
      for (const b of 配置.绑定 || []) {
        const 名 = String((b && b.聊天) || '').trim()
        const 会 = String((b && b.会话) || '').trim()
        if (!名 || !会 || 见过.has(名)) continue
        见过.add(名)
        绑们.push(名)
      }
      const results = []
      for (const 名 of 绑们) results.push(await 切指定聊(名))
      if (String(配置.默认会话 || '').trim() || !绑们.length) {
        results.push(await 切默认())
      }
      const total = results.length
      if (results.some((x) => x && x.ok)) void 关闭聊天反重力会话()
      const succeeded = results.filter((x) => x && x.ok).length
      const failed = total - succeeded
      const 说 = failed === 0
        ? `已将全部 ${succeeded} 间会话切到人设「${persona.name}」${isolatedMemory ? '（独立人物卡记忆）' : ''}`
        : succeeded > 0
          ? `已切 ${succeeded}/${total} 间到「${persona.name}」，${failed} 间失败：${results.filter((x) => !x.ok).map((x) => `${x.chat || '会话'}(${x.说 || '失败'})`).join('；')}`
          : `切换人设失败：${results.map((x) => `${x.chat || '会话'}(${x.说 || '失败'})`).join('；')}`
      return {
        ok: succeeded > 0 && failed === 0,
        partial: succeeded > 0 && failed > 0,
        scope: 'all',
        ...公共附加,
        total,
        succeeded,
        failed,
        results,
        说,
      }
    }
    return 切指定聊(chat, chatId, isGroup)
  }

  const 尝试自动轮换 = async (键, 当前轮数, 原会话, 上下文tokens = 0, 触发源 = '自动') => {
    if (!键) return { ok: false, 说: '缺会话键' }
    const 配置 = 读配置()
    const 绑项 = (配置.绑定 || []).find((b) => 会话键(b.会话) === 键)
    if (!绑项 || !绑项.聊天) return { ok: false, 说: '未绑定' }
    const 聊天 = String(绑项.聊天)
    if (正在轮换.has(聊天)) return { ok: false, 说: '正在轮换中' }

    const 进度 = readRotationProgress(轮换状态, 键)
    const 轮数 = Math.max(0, Math.floor(Number(当前轮数) || 0), Number(进度.turns) || 0)
    const 上下文 = Math.max(0, Math.floor(Number(上下文tokens) || 0), Number(进度.contextTokens) || 0)
    const 是群 = 猜群聊(聊天)
    const 判 = shouldAutoRotateSession({
      isGroup: 是群,
      turnCount: 轮数,
      contextTokens: 上下文,
      groupThreshold: 配置.会话膨胀轮数 == null ? 50 : 配置.会话膨胀轮数,
      privateThreshold: 配置.私聊轮换轮数 == null ? 70 : 配置.私聊轮换轮数,
      contextThreshold: 配置.轮换上下文上限 == null ? 60_000 : 配置.轮换上下文上限,
      autoRotate: 配置.自动轮换会话 !== false,
      lastTurnOk: true,
      cooldownMs: 5 * 60_000,
      lastRotatedAt: Math.max(Number(上次轮换时间.get(聊天) || 0) || 0, Number(进度.rotatedAt) || 0),
    })
    if (!判.shouldRotate) return { ok: false, 说: 判.reason, ...判 }
    const 结果 = await 执行轮换绑定会话(聊天, { 当前轮数: 轮数, 原会话, useDefaultModel: false, 触发源 })
    if (结果 && 结果.ok) {
      记有界(上次轮换时间, 聊天, Date.now())
      轮换状态 = markSessionRotated(轮换状态, 键, Date.now())
      写轮换状态(true)
    }
    return 结果
  }

  // 插件加载 / DSH 重启后补检一次：不用等下一轮微信消息，已在阈值上的绑定会话也能换房。
  let 启动补检定时器 = null
  let 启动补检做过 = false
  const 启动补检轮换 = async () => {
    if (启动补检做过) return
    启动补检做过 = true
    try {
      const 配置 = 读配置()
      if (配置.自动轮换会话 === false) return
      const 项们 = []
      for (const b of 配置.绑定 || []) {
        if (!b || !b.聊天 || !b.会话) continue
        const 键 = 会话键(b.会话)
        const 真实 = 读会话真实进度(b.会话)
        if (真实) {
          轮换状态 = recordRotationProgress(轮换状态, 键, {
            turn: 真实.turns,
            contextTokens: 真实.contextTokens,
            now: Date.now(),
          })
        }
        const 进度 = readRotationProgress(轮换状态, 键)
        项们.push({
          key: 键,
          chat: b.聊天,
          isGroup: 猜群聊(b.聊天),
          turnCount: Math.max(进度.turns, 真实 ? 真实.turns : 0),
          contextTokens: Math.max(进度.contextTokens, 真实 ? 真实.contextTokens : 0),
          groupThreshold: 配置.会话膨胀轮数 == null ? 50 : 配置.会话膨胀轮数,
          privateThreshold: 配置.私聊轮换轮数 == null ? 70 : 配置.私聊轮换轮数,
          contextThreshold: 配置.轮换上下文上限 == null ? 60_000 : 配置.轮换上下文上限,
          autoRotate: true,
        })
      }
      const 待换 = selectStartupRotations(项们, 轮换状态)
      写轮换状态(true)
      for (const 项 of 待换) {
        if (rt.已卸载) return
        await 尝试自动轮换(项.key, 项.turnCount, 项.key, 项.contextTokens, '启动补检')
        if (rt.已卸载) return
      }
    } catch (error) {
      记账(`启动补检轮换失败：${String((error && error.message) || error).slice(0, 120)}`)
    }
  }

  // ---------- #3 看图缓存 LRU 维护（不改 lib/vision.js）----------

    rt.群聊精简卸载 = 群聊精简卸载
    rt.工具闸卸载Map = 工具闸卸载Map
    rt.群聊精简名单 = 群聊精简名单
    rt.群聊精简缺工具已告警 = 群聊精简缺工具已告警
    rt.会话是群聊绑定 = 会话是群聊绑定
    rt.解析当前或唯一绑定聊 = 解析当前或唯一绑定聊
    rt.同步群聊工具面 = 同步群聊工具面
    rt.挂工具闸 = 挂工具闸
    rt.轮换状态文件 = 轮换状态文件
    rt.读轮换状态盘 = 读轮换状态盘
    Object.defineProperty(rt, '轮换状态', { get: () => 轮换状态, set: (v) => { 轮换状态 = v }, configurable: true })
    Object.defineProperty(rt, '轮换状态上次写', { get: () => 轮换状态上次写, set: (v) => { 轮换状态上次写 = v }, configurable: true })
    rt.写轮换状态 = 写轮换状态
    rt.膨胀阈值 = 膨胀阈值
    rt.上下文阈值 = 上下文阈值
    rt.读会话真实进度 = 读会话真实进度
    rt.记会话轮次 = 记会话轮次
    rt.记上下文用量 = 记上下文用量
    rt.膨胀会话列 = 膨胀会话列
    rt.安全群名文件 = 安全群名文件
    Object.defineProperty(rt, '最近模型报错', { get: () => 最近模型报错, set: (v) => { 最近模型报错 = v }, configurable: true })
    rt.记会话模型 = 记会话模型
    rt.读默认模型 = 读默认模型
    rt.读会话当前模型 = 读会话当前模型
    rt.收集模型候选 = 收集模型候选
    Object.defineProperty(rt, '最近对话落盘定时', { get: () => 最近对话落盘定时, set: (v) => { 最近对话落盘定时 = v }, configurable: true })
    Object.defineProperty(rt, '最近对话脏', { get: () => 最近对话脏, set: (v) => { 最近对话脏 = v }, configurable: true })
    rt.写最近对话 = 写最近对话
    rt.调度落盘最近对话 = 调度落盘最近对话
    rt.立即落盘最近对话 = 立即落盘最近对话
    rt.记最近入站 = 记最近入站
    rt.记最近回复 = 记最近回复
    rt.发宿主桌面通知 = 发宿主桌面通知
    rt.处理模型报错 = 处理模型报错
    rt.找会话所属工作区Id = 找会话所属工作区Id
    rt.找会话工作区Id = 找会话工作区Id
    rt.取会话人设信息 = 取会话人设信息
    rt.取会话记忆桶 = 取会话记忆桶
    rt.取聊天记忆桶 = 取聊天记忆桶
    rt.规整工作区 = 规整工作区
    rt.工作区列表 = 工作区列表
    rt.找工作区详情 = 找工作区详情
    rt.找微信工作区 = 找微信工作区
    rt.工作区Agents信息 = 工作区Agents信息
    rt.清Agents缓存 = 清Agents缓存
    rt.取工具名列表 = 取工具名列表
    rt.读B站工具 = 读B站工具
    rt.能力体检B站缓存 = 能力体检B站缓存
    rt.能力体检B站缓存TTL = 能力体检B站缓存TTL
    rt.清能力体检B站缓存 = 清能力体检B站缓存
    rt.探测能力体检B站工具 = 探测能力体检B站工具
    rt.执行轮换会话核心 = 执行轮换会话核心
    rt.执行轮换绑定会话 = 执行轮换绑定会话
    rt.执行轮换默认会话 = 执行轮换默认会话
    rt.执行轮换全部会话 = 执行轮换全部会话
    rt.解析人设目标 = 解析人设目标
    rt.执行切换人设 = 执行切换人设
    rt.尝试自动轮换 = 尝试自动轮换
    Object.defineProperty(rt, '启动补检定时器', { get: () => 启动补检定时器, set: (v) => { 启动补检定时器 = v }, configurable: true })
    Object.defineProperty(rt, '启动补检做过', { get: () => 启动补检做过, set: (v) => { 启动补检做过 = v }, configurable: true })
    rt.启动补检轮换 = 启动补检轮换
    return rt
}
