import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isChatOutboundBlocked,
  normalizeReminderList,
  pickDueReminders,
} from '../host_logic.js'
import { 目录, 掐短 } from './constants.js'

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

  const 写提醒表 = (list, nowMs = Date.now()) => {
    const clean = normalizeReminderList(list, nowMs)
    提醒缓存 = clean
    try {
      安全写JSON(提醒文件, { version: 1, updatedAt: nowMs, items: clean })
    } catch (err) {
      记账(`写提醒文件失败：${String((err && err.message) || err)}`)
    }
    return clean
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
      const 桥活跃 = Boolean(rt.桥进程 && !rt.桥进程.killed)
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
      })
      if (入.length) {
        target.status = 'sent'
        target.sentAt = now
        改过 = true
        记账(`[轻提醒已压队] #${item.id} → ${item.chat}：「${掐短(item.message, 50)}」`)
      }
    }

    if (改过) 写提醒表(更新, now)
  }

  ctx.effect(() => {
    const t = setInterval(() => {
      try { 扫到期提醒() } catch (err) {
        记账(`扫描提醒异常：${String((err && err.message) || err)}`)
      }
    }, 15_000)
    if (typeof t.unref === 'function') t.unref()
    return () => clearInterval(t)
  }, 'wechat-bridge: 轻提醒定时扫描')

    rt.提醒文件 = 提醒文件
    Object.defineProperty(rt, '提醒缓存', { get: () => 提醒缓存, set: (v) => { 提醒缓存 = v }, configurable: true })
    rt.读提醒表 = 读提醒表
    rt.写提醒表 = 写提醒表
    rt.扫到期提醒 = 扫到期提醒
    return rt
}
