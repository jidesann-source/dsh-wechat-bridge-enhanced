import { existsSync } from 'node:fs'
import { flushVisionCacheSync } from './vision.js'
import { 配置文件, 插件版本 } from './host/constants.js'
export { normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota } from './host/constants.js'
import { createHostRuntime, flushUsageSync } from './host/runtime.js'
import { createProfileMemory } from './host/profile_memory.js'
import { createMemeStore } from './host/meme_store.js'
import { createOutboxQueue } from './host/outbox_queue.js'
import { createDrawService } from './host/draw_service.js'
import { createMemeWorkbenchService } from './host/meme_workbench_service.js'
import { createSessionLifecycle } from './host/session_lifecycle.js'
import { createAgyIntegration } from './host/agy_integration.js'
import { createPythonBridgeProc } from './host/python_bridge_proc.js'
import { createRemindersService } from './host/reminders_service.js'
import { createInboundOutbound } from './host/inbound_outbound.js'
import { createTools } from './host/tools/index.js'
import { registerHttpRoutes } from './host/http_routes.js'

export const name = 'wechat-bridge'

/** 宿主得给：webServer（路由 + 自己的地址）、agents（followup）、sessions / sessionTitle（挑会话）。 */
export const inject = ['agents', 'sessions', 'sessionTitle', 'webServer', 'workspaceRegistry', 'timer', 'tools']

export function apply(ctx) {
  const rt = createHostRuntime(ctx)
  const services = rt.services
  services.pythonBridgeProc = createPythonBridgeProc(rt)
  services.agyIntegration = createAgyIntegration(rt)
  services.profileMemory = createProfileMemory(rt)
  services.memeStore = createMemeStore(rt)
  services.outboxQueue = createOutboxQueue(rt)
  services.drawService = createDrawService(rt)
  services.memeWorkbench = createMemeWorkbenchService(rt)
  services.sessionLifecycle = createSessionLifecycle(rt)
  services.inboundOutbound = createInboundOutbound(rt)
  services.tools = createTools(rt)
  services.httpRoutes = registerHttpRoutes(rt)
  services.reminders = createRemindersService(rt)
  let venv就绪 = (...__a) => rt.venv就绪(...__a)
  let 写磁盘出站队列 = (...__a) => rt.写磁盘出站队列(...__a)
  let 写轮换状态 = (...__a) => rt.写轮换状态(...__a)
  let 写配置 = (...__a) => rt.写配置(...__a)
  let 启动大事件定时 = (...__a) => rt.启动大事件定时(...__a)
  let 启动补检轮换 = (...__a) => rt.启动补检轮换(...__a)
  let 回 = (...__a) => rt.回(...__a)
  let 强杀桥进程 = (...__a) => rt.强杀桥进程(...__a)
  let 挂工具 = (...__a) => rt.挂工具(...__a)
  let 收到事件 = (...__a) => rt.收到事件(...__a)
  let 记账 = (...__a) => rt.记账(...__a)
  let 读配置 = (...__a) => rt.读配置(...__a)
  let 队列等待者 = rt.队列等待者
  挂工具()

  // ---------- 挂监听 ----------

  ctx.effect(() => {
    let 摘
    try {
      摘 = ctx.on('session/event', (session, event) => {
        try {
          收到事件(session, event)
        } catch (error) {
          记账(`盯会话出错：${String((error && error.message) || error)}`)
        }
      })
      记账('session/event 订阅成功')
    } catch (error) {
      记账('session/event 订阅失败：' + String((error && error.message) || error))
      return
    }
    return () => {
      try {
        if (typeof 摘 === 'function') 摘()
      } catch (error) {}
    }
  }, 'wechat-bridge: 盯伙伴说话')
  记账('已挂 session/event 监听')

  // 2026-12-01：DSH 重启 / 插件热加载后补检一次已超阈值的绑定会话。
  // 放在 8 秒后，等 sessionProjections / workspaceRegistry 都就绪；只换房不发消息。
  rt.启动补检定时器 = setTimeout(() => {
    rt.启动补检定时器 = null
    void 启动补检轮换()
  }, 8000)
  try { if (typeof rt.启动补检定时器.unref === 'function') rt.启动补检定时器.unref() } catch (error) {}

  // 每日大事件总结：20 秒后轻量补昨日，之后每 10 分钟看是否到点 / 有昨日漏账。
  启动大事件定时()

  const 卸载收尾 = () => {
    // 插件卸载 / DSH 退出：先标记已卸载并关闭所有长轮询等待者，避免抽空刚回滚的未确认消息；
    // 再回滚未确认交付（不唤醒等待者），最后同步落盘出站队列。两段 effect 任意顺序执行都幂等安全。
    rt.已卸载 = true
    rt.手动停过 = true
    rt.取消启动 = true
    // 心跳属于旧桥进程，卸载/退出时立即失效，别让状态页继续显示在线。
    try { rt.桥接心跳 = null } catch (error) {}
    try {
      for (const w of [...队列等待者]) {
        const 未完 = !w.已结束
        w.已结束 = true
        if (w.定时) clearTimeout(w.定时)
        if (未完 && w.res && !w.res.writableEnded && !w.res.destroyed) {
          回(w.res, { ok: true, 条数: 0, 消息: [], 反馈: [] })
        }
      }
      队列等待者.clear()
    } catch (error) {}
    try {
      if (typeof rt.回滚未确认交付 === 'function') rt.回滚未确认交付(Date.now(), 'host_unload', { wake: false })
    } catch (error) {}
    try {
      if (rt.落盘定时) clearTimeout(rt.落盘定时)
      rt.落盘定时 = null
      写磁盘出站队列()
    } catch (error) {}
    try { flushUsageSync() } catch {}
    try { flushVisionCacheSync() } catch {}
    if (rt.启动补检定时器) {
      try { clearTimeout(rt.启动补检定时器) } catch (error) {}
      rt.启动补检定时器 = null
    }
    try { 写轮换状态(true) } catch (error) {}
    if (rt.自启定时器) {
      try { clearTimeout(rt.自启定时器) } catch (error) {}
      rt.自启定时器 = null
    }
    const proc = rt.桥进程
    rt.桥进程 = null
    if (proc) void 强杀桥进程(proc)
  }

  ctx.effect(() => () => {
    卸载收尾()
  }, 'wechat-bridge: 收尾')

  try {
    if (!existsSync(配置文件)) 写配置(读配置())
  } catch (error) {
    写配置(读配置())
  }

  ctx.effect(() => () => {
    // 收尾：把防抖中的队列立刻落盘，并叫醒/结束所有长轮询，别让请求悬着。
    卸载收尾()
  }, 'wechat-bridge: 出站队列落盘 / 长轮询收尾')

  const 配置 = 读配置()
  记账(
    `已装好 v${插件版本}｜总开关 ${配置.总开关 ? '开' : '关'}｜${配置.试运行 ? '试运行' : '真发'}｜`
      + `绑定 ${配置.绑定.length} 条｜屏蔽规则 ${配置.屏蔽规则.length} 条${配置.屏蔽系统号 === false ? '' : '(+系统号)'}｜venv ${venv就绪() ? '就绪' : '没建'}｜`
      + `长轮询 ${配置.长轮询秒} 秒｜人物卡 ${配置.外人人物卡 !== false ? '开' : '关'}｜`
      + `看图缓存上限 ${配置.看图缓存上限}`,
  )

  // 2026-11-29：DSH 起来 3 秒后自己拉桥接（总开关关着就不拉）
  if (配置.总开关) rt.自启函数(3000)

  return {
    记账: rt.记账,
    概况: rt.概况,
    转入消息: rt.转入消息,
    收到事件: rt.收到事件,
    启动桥接: rt.启动桥接,
    停止桥接: rt.停止桥接,
    装依赖: rt.装依赖,
    桥状态: rt.桥状态,
    日志: rt.日志,
  }
}
