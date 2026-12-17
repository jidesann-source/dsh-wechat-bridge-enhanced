// lib/logic/outbox.js — chatId 解析 / 单轮出站分组 / 拟人停顿 / TTL / 重试 / 拆条 / ACK
import shared from './shared.js'
const { 是对象, 串们, 数, 数或默认, 夹数 } = shared
// ---------- 出站 chatId ----------

// wxid_xxx / xxx@chatroom：底层码本身就能当 chatId 用（绑定里直接填码的情况）。
const 聊天码形状 = /^(?:wxid_[A-Za-z0-9_-]+|[A-Za-z0-9_.-]+@chatroom|@openim)/i


/**
 * 出站消息该带的 chatId —— Python 侧拿它做独立子窗 AutomationId 的唯一匹配。
 *
 * 优先级：消息自己带的 > 入站 /receive 记下的「聊天名 → chatId」> 聊天名本身就是
 * wxid_xxx / xxx@chatroom。一个都没有就给 ''（桥接会退回按昵称找窗口），不编造。
 *
 * @param {unknown} chat 聊天名（微信里显示的名字）
 * @param {unknown} explicit 消息显式带的 chatId
 * @param {Map<string, string>|Record<string, string>|null} [remembered] 入站记下的映射
 * @returns {string}
 */
export function resolveChatId(chat, explicit = '', remembered = null) {
  const 显式 = String(explicit == null ? '' : explicit).trim()
  if (显式) return 显式

  const 名 = String(chat == null ? '' : chat).trim()
  if (!名) return ''

  let 记 = ''
  if (remembered instanceof Map) 记 = remembered.get(名)
  else if (remembered && typeof remembered === 'object') 记 = remembered[名]
  const 映射 = String(记 == null ? '' : 记).trim()
  if (映射) return 映射

  return 聊天码形状.test(名) ? 名 : ''
}


// ---------- 单轮出站分组计划 ----------

/**
 * 规划一次 wx_say 该落在哪个出站组、组内序号从几开始。
 *
 * 同一轮同一聊天复用 groupId，让第二次及以后的 wx_say 也拿到 groupIndex >= 1
 * 与拟人打字停顿；换聊天 / 新轮则新开一组。maxPerTurn > 0 时超过单轮上限直接拒绝。
 *
 * @param {{groupId?: string, sentCount?: number, chat?: string}|null} turnState
 * @param {number} segmentCount 本次待发段数（至少 1）
 * @param {number} maxPerTurn 0 = 不限，>0 = 单轮上限
 * @param {unknown} chat 本次聊天
 * @param {() => string} newGroupIdFn 新组 id 生成器
 * @returns {{allowed: boolean, limit?: number, sentCount?: number, reason?: string,
 *            groupId?: string, groupIndexBase?: number,
 *            nextState?: {groupId: string, sentCount: number, chat: string}}}
 */
export function resolveTurnOutboxPlan(turnState, segmentCount, maxPerTurn, chat, newGroupIdFn) {
  const 旧 = turnState && typeof turnState === 'object' ? turnState : null
  const 已发 = Math.max(0, Math.floor(Number(旧 && 旧.sentCount) || 0))
  const 段数 = Math.max(1, Math.floor(Number(segmentCount) || 0))
  const 上限 = Math.max(0, Math.floor(Number(maxPerTurn) || 0))
  const 聊天 = String(chat == null ? '' : chat)

  if (上限 > 0 && 已发 + 段数 > 上限) {
    return {
      allowed: false,
      limit: 上限,
      sentCount: 已发,
      reason: `本轮最多发 ${上限} 条，已发 ${已发} 条，这次还要发 ${段数} 条，已拦下`,
    }
  }

  const 复用 = Boolean(旧 && 旧.groupId && (!旧.chat || String(旧.chat) === 聊天))
  const groupId = 复用 ? String(旧.groupId) : String(newGroupIdFn())
  const groupIndexBase = 复用 ? 已发 : 0
  return {
    allowed: true,
    groupId,
    groupIndexBase,
    nextState: {
      groupId,
      sentCount: (复用 ? 已发 : 0) + 段数,
      chat: 聊天,
    },
  }
}


// ---------- #2 出站可靠队列：拟人停顿 / TTL / 重试 / 拆条联动 ----------

/**
 * 按正文长度算拟人打字停顿（毫秒）。
 * 0.5 秒起步，每个字符 +40ms，封顶 2.2 秒；空串（或只有空白）返回 0。
 *
 * @param {unknown} text
 * @returns {number}
 */
export function calcTypingDelayMs(text) {
  const 文 = String(text == null ? '' : text)
  if (!文.trim()) return 0
  // 按用户看到的字符数算（emoji 算一个），别拿 UTF-16 码元糊弄。
  const 长 = Array.from(文).length
  return Math.min(2200, Math.max(500, 500 + 长 * 40))
}


/**
 * 过滤掉已经过期的出站消息。
 * expiresAt 缺失 / 0 视为永不过期（老队列 / 手动入队的兼容行为）。
 *
 * @param {unknown} items
 * @param {number} nowMs
 * @returns {{ kept: any[], dropped: any[] }}
 */
export function pruneExpiredOutbox(items, nowMs) {
  const 列 = Array.isArray(items) ? items : []
  const 现在 = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  const kept = []
  const dropped = []
  for (const 项 of 列) {
    const 到期 = Number(项 && 项.expiresAt)
    if (Number.isFinite(到期) && 到期 > 0 && 现在 > 到期) dropped.push(项)
    else kept.push(项)
  }
  return { kept, dropped }
}


/**
 * 从磁盘恢复出站队列时，丢掉所有「下线告别」残留。
 *
 * 告别只在退桥的那几秒有意义：上次关机没发出去的，下次开机绝不能再当普通消息冒出来。
 * 纯函数，不修改入参。
 *
 * @param {unknown} items
 * @returns {any[]}
 */
export function filterRestoredOutbox(items) {
  const 列 = Array.isArray(items) ? items : []
  return 列.filter((项) => 是对象(项) && 项.isGoodbye !== true)
}


/**
 * 发送失败之后，私聊是否值得晚 15 秒再试一次。
 *
 * 规则（与 host.js 的 /outbox/ack 对齐）：
 * - 群聊不重试（半截话已经够尴尬了，别补刀）；
 * - 私聊最多重试 maxRetry 次（默认 2）；
 * - 已经过期的不重试。
 *
 * 返回「下一条重试项」，不重试返回 null；不修改原对象。
 *
 * @param {unknown} item
 * @param {number} nowMs
 * @returns {Record<string, any>|null}
 */
export function planRetryOnFailure(item, nowMs) {
  if (!是对象(item)) return null
  // 下线告别是「说一声就走」的一次性消息：失败就放弃，绝不重试，否则会变复读机。
  if (item.isGoodbye === true) return null
  const 现在 = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  if (item.isGroup) return null

  const 尝试数 = Number(item.attempt)
  const 尝试 = Number.isFinite(尝试数) && 尝试数 >= 0 ? Math.floor(尝试数) : 0
  const 上限数 = Number(item.maxRetry)
  const 上限 = Number.isFinite(上限数) && 上限数 >= 0 ? Math.floor(上限数) : 2
  if (尝试 >= 上限) return null

  const 到期 = Number(item.expiresAt)
  if (Number.isFinite(到期) && 到期 > 0 && 现在 > 到期) return null

  return { ...item, attempt: 尝试 + 1, nextTryAt: 现在 + 15000 }
}


/**
 * 一条拆条发失败时，把同一批里还没发出去的后续拆条从队列里摘掉，
 * 免得对方先收到半截话、过几秒又收到后半截。
 *
 * @param {unknown} queue
 * @param {unknown} groupId
 * @returns {{ kept: any[], cancelled: any[] }}
 */
export function cancelGroupTail(queue, groupId) {
  const 原 = Array.isArray(queue) ? queue : []
  const 组 = String(groupId == null ? '' : groupId).trim()
  if (!组) return { kept: 原.slice(), cancelled: [] }

  const kept = []
  const cancelled = []
  for (const 项 of 原) {
    const 项组 = String(项 && 项.groupId != null ? 项.groupId : '').trim()
    if (项组 && 项组 === 组) cancelled.push(项)
    else kept.push(项)
  }
  return { kept, cancelled }
}


// ---------- ack 判定 / 交付认领（纯逻辑，防畸形 ack 污染状态）----------

/**
 * ack 是否真的成功：只有显式 `ok === true` 才算。
 *
 * 空 body / ok 缺失 / ok: "true" / ok: 1 一律不算成功 ——
 * 否则一个 `{}` 就能把没发出去的消息记成成功、污染告别计数。
 *
 * @param {unknown} body
 * @returns {boolean}
 */
export function ackSucceeded(body) {
  return Boolean(body)
    && typeof body === 'object'
    && !Array.isArray(body)
    && body.ok === true
}


/**
 * 在「最近交付」里认领一次 ack 对应哪一条（纯函数，不修改 records）。
 *
 * 规则：
 * - 显式带 id 的 ack：只认 id 精确匹配，匹配不到直接 null；
 * - 显式带 groupId（且没带 id）的 ack：只认 groupId 精确匹配，匹配不到直接 null；
 * - 老桥接不带 id / groupId：才按 chat + batchId 兜底；两个线索都没有也返回 null。
 *
 * 已 acked 的项不会被重复认领；调用方负责把返回项的 acked 置 true。
 *
 * @param {Array<{ 项?: Record<string, any>, at?: number, acked?: boolean }>} records
 * @param {unknown} ack
 * @returns {{ 项?: Record<string, any>, at?: number, acked?: boolean }|null}
 */
export function matchDeliveryRecord(records, ack) {
  const 列 = Array.isArray(records) ? records : []
  const 找 = (筛) => 列.find((x) => x && !x.acked && !x.已回滚 && 筛(x.项)) || null
  const 来 = ack && typeof ack === 'object' && !Array.isArray(ack) ? ack : {}
  const 来id = String(来.id == null ? '' : 来.id).trim()
  const 来组 = String(来.groupId == null ? '' : 来.groupId).trim()

  if (来id) return 找((项) => String(项 && 项.id) === 来id)
  if (来组) return 找((项) => String((项 && 项.groupId) || '').trim() === 来组)

  // 老桥接 / 没带显式 id：才退回聊天 + batch 兜底；没有线索绝不乱认领最早一条。
  const 聊天 = String(来.chat == null ? '' : 来.chat).trim()
  const 批 = String(来.batchId == null ? '' : 来.batchId).trim()
  if (!聊天 && !批) return null
  return 找((项) => (
    (!聊天 || String((项 && 项.chat) || '').trim() === 聊天)
    && (!批 || String((项 && 项.batchId) || '').trim() === 批)
  ))
}
