import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isChatOutboundBlocked,
  normalizeReminderList,
  pickDueReminders,
} from '../host_logic.js'
import { 目录, 掐短 } from './constants.js'

// 模块级共享异步串行锁：wx_remind 工具与提醒服务所有读改写共用，避免跨 await 覆盖写。
let 提醒写锁链 = Promise.resolve()
export function withRemindersLock(task) {
  const run = typeof task === 'function' ? task : () => undefined
  const p = 提醒写锁链.then(() => run(), () => run())
  提醒写锁链 = p.then(() => undefined, () => undefined)
  return p
}

export function createRemindersService(rt) {
    const ctx = rt.ctx
    let 压队列 = (...__a) => rt.压队列(...__a)
    let 安全写JSON = (...__a) => rt.安全写JSON(...__a)
    let 聊天码 = rt.聊天码
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
  const 提醒文件 = join(目录, 'wechat-reminders.json')
  let 提醒缓存 = null

  const 读提醒表 = (nowMs = Date.now()) => {
    if (!提醒缓存) {
      let raw = []
      try {
        const parsed = JSON.parse(readFileSync(提醒文件, 'utf8').replace(/^\uFEFF/, ''))
        if (Array.isArray(parsed)) raw = parsed
        else if (parsed && Array.isArray(parsed.items)) raw = parsed.items
      } catch {}
      提醒缓存 = normalizeReminderList(raw, nowMs)
    }
    return 提醒缓存
  }

  const 原子写提醒文件 = (数据) => {
    const tmp = `${提醒文件}.tmp`
    writeFileSync(tmp, JSON.stringify(数据, null, 2), 'utf8')
    renameSync(tmp, 提醒文件)
  }

  const 写提醒表 = (list, nowMs = Date.now()) => {
    const clean = normalizeReminderList(list, nowMs)
    提醒缓存 = clean
    try {
      原子写提醒文件({ version: 1, updatedAt: nowMs, items: clean })
    } catch (err) {
      记账(`写提醒文件失败：${String((err && err.message) || err)}`)
    }
    return clean
  }

  const 告警提醒失败 = (item, reason, detail = '') => {
    const 详情 = String(detail || '').trim()
    const msg = `[轻提醒失败] #${item && item.id} → ${item && item.chat}：${reason || '发送失败'}`
      + `${详情 ? `（${掐短(详情, 80)}）` : ''}`
    try {
      if (rt.log && typeof rt.log.warn === 'function') {
        rt.log.warn('reminder', msg, {
          event: 'reminder.failed',
          fields: {
            reminderId: String((item && item.id) || ''),
            outboxId: String((item && item.outboxId) || ''),
            chat: String((item && item.chat) || ''),
            status: 'failed',
            reason: String(reason || ''),
          },
        })
        return
      }
    } catch (error) {}
    try { 记账(msg) } catch (error) {}
  }

  /**
   * 按提醒 id 或 outboxId 推进提醒状态（pending → queued → sent/failed）。
   * 供 /outbox/ack、出站超期与挤出回收调用；失败时打 WARN 告警日志。
   */
  const 标记提醒状态 = ({
    reminderId = '',
    outboxId = '',
    status = '',
    nowMs = Date.now(),
    reason = '',
    alert = false,
    detail = '',
  } = {}) => {
    const 新状态 = String(status || '').trim()
    if (!['pending', 'queued', 'sent', 'cancelled', 'expired', 'failed'].includes(新状态)) return 0
    const rid = String(reminderId || '').trim()
    const oid = String(outboxId || '').trim()
    if (!rid && !oid) return 0
    const 现在 = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
    const list = 读提醒表(现在)
    const 失败项们 = []
    let 改过 = 0
    const 更新 = list.map((item) => {
      const 原 = item && typeof item === 'object' ? item : {}
      const 命中 = Boolean(
        (oid && String(原.outboxId || '').trim() === oid)
        || (rid && String(原.id || '').trim() === rid),
      )
      if (!命中) return 原
      let 可改 = false
      if (新状态 === 'queued') 可改 = 原.status === 'pending'
      else if (新状态 === 'sent') 可改 = 原.status === 'queued' || 原.status === 'failed'
      else if (新状态 === 'failed') 可改 = 原.status === 'queued'
      else 可改 = 原.status !== 新状态
      if (!可改) return 原
      const 新项 = { ...原, status: 新状态 }
      if (oid && (新状态 === 'queued' || 新状态 === 'failed' || 新状态 === 'sent')) {
        新项.outboxId = oid
      }
      if (新状态 === 'sent') 新项.sentAt = 现在
      if (新状态 === 'failed') 失败项们.push(新项)
      改过 += 1
      return 新项
    })
    if (改过) 写提醒表(更新, 现在)
    if (alert && 新状态 === 'failed') {
      for (const 失败项 of 失败项们) 告警提醒失败(失败项, reason || '发送失败', detail)
    }
    return 改过
  }

  const 扫到期提醒 = () => {
    const now = Date.now()
    const list = 读提醒表(now)
    if (!list.some((x) => x.status === 'pending')) return
    const { due, expired } = pickDueReminders(list, now)
    if (!due.length && !expired.length) return

    const 配置 = 读配置()
    let 改过 = false
    const 更新 = list.map((item) => ({ ...item }))
    const byId = new Map(更新.map((x) => [x.id, x]))

    for (const exp of expired) {
      const target = byId.get(exp.id)
      if (target) {
        target.status = 'expired'
        改过 = true
      }
    }

    for (const item of due) {
      const target = byId.get(item.id)
      if (!target) continue
      // 总开关关着时暂不误发，等开启后在 24h 宽限内再发
      if (!配置.总开关) continue
      if (isChatOutboundBlocked(配置, item.chat, { chatId: item.chatId, isGroup: item.isGroup })) {
        target.status = 'cancelled'
        改过 = true
        记账(`[轻提醒] 目标「${item.chat}」已在屏蔽名单，跳过并取消提醒 #${item.id}`)
        continue
      }
      if (配置.试运行) {
        target.status = 'sent'
        target.sentAt = now
        改过 = true
        记账(`[轻提醒·试运行] #${item.id} → ${item.chat}：「${掐短(item.message, 50)}」（未真发）`)
        continue
      }
      const 桥活跃 = Boolean(rt.桥进程 && rt.桥进程.exitCode === null && rt.桥进程.signalCode === null)
        || Boolean(rt.桥接心跳 && now - Number(rt.桥接心跳.收到时间 || 0) <= 35_000)
      if (!桥活跃) {
        continue
      }
      const 入 = 压队列({
        chat: item.chat,
        chatId: item.chatId || 聊天码.get(item.chat) || '',
        isGroup: item.isGroup,
        text: item.message,
        mentions: item.mentions,
        不拆: true,
        来源: 'wx_remind',
        reminderId: item.id,
      })
      if (入.length) {
        target.status = 'queued'
        target.outboxId = String((入[0] && 入[0].id) || '')
        改过 = true
        记账(`[轻提醒已压队] #${item.id} → ${item.chat}：「${掐短(item.message, 50)}」`)
      }
    }

    if (改过) 写提醒表(更新, now)
  }

  ctx.effect(() => {
    const t = setInterval(() => {
      void withRemindersLock(() => {
        try { 扫到期提醒() } catch (err) {
          记账(`扫描提醒异常：${String((err && err.message) || err)}`)
        }
      })
    }, 15_000)
    if (typeof t.unref === 'function') t.unref()
    return () => clearInterval(t)
  }, 'wechat-bridge: 轻提醒定时扫描')

    rt.提醒文件 = 提醒文件
    Object.defineProperty(rt, '提醒缓存', { get: () => 提醒缓存, set: (v) => { 提醒缓存 = v }, configurable: true })
    rt.读提醒表 = 读提醒表
    rt.写提醒表 = 写提醒表
    rt.标记提醒状态 = 标记提醒状态
    rt.扫到期提醒 = 扫到期提醒
    return rt
}
