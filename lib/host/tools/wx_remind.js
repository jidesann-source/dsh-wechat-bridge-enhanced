import { isChatOutboundBlocked, parseReminderTime, formatReminderTime, validateReminderCreate, resolveMentionTarget } from '../../host_logic.js'
import { 掐短, 会话键 } from '../constants.js'
import { withRemindersLock } from '../reminders_service.js'

export function registerWxRemind(env) {
    const rt = env.rt
    const ctx = rt.ctx
    const { 参数表, 输出, 注册托管工具, 解析聊天外号 } = env
    let 写提醒表 = (...__a) => rt.写提醒表(...__a)
    let 取聊天记忆桶 = (...__a) => rt.取聊天记忆桶(...__a)
    let 回给表 = rt.回给表
    let 外人轮 = rt.外人轮
    let 当前说话人 = rt.当前说话人
    let 猜群聊 = (...__a) => rt.猜群聊(...__a)
    let 聊天码 = rt.聊天码
    let 记账 = (...__a) => rt.记账(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读提醒表 = (...__a) => rt.读提醒表(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    // 2026-12-05：微信轻提醒工具 wx_remind（默认全开放：主人 + 群友均可用；持久化至 wechat-reminders.json）
    try {
      注册托管工具({
        name: 'wx_remind',
        description:
          '设置/查看/取消微信定时提醒（重启不丢）；群友仅限当前聊天（≤3 条、每天 10 条）且仅可取消自己的，主人管全部。',
        parameters: 参数表({
          action: { type: 'string', enum: ['add', 'list', 'cancel'], description: '默认 add' },
          text: {
            type: 'string',
            description: '内容（add 必填，120 字内）',
          },
          delay_minutes: {
            type: 'number',
            description: '几分钟后（二选一）',
          },
          at: {
            type: 'string',
            description: '"21:30"/"明天 09:00"（与 delay_minutes 二选一）',
          },
          id: {
            type: 'string',
            description: '短编号（cancel 必填）',
          },
          mention: {
            type: 'string',
            description: '可选：真 @ 的人（≤3 人）',
          },
          chat: {
            type: 'string',
            description: '目标聊天（主人可跨聊）',
          },
        }),
        output: 输出,
        execute: async (参数, 执行) => {
          const 来 = 参数 && typeof 参数 === 'object' ? 参数 : {}
          const action = String(来.action == null ? 'add' : 来.action).trim().toLowerCase() || 'add'
          if (!['add', 'list', 'cancel'].includes(action)) {
            return { ok: false, 说: 'action 只能是 add / list / cancel' }
          }
          let 键 = ''
          try {
            键 = 会话键(执行 && 执行.agent && 执行.agent.session && 执行.agent.session.id)
          } catch {}
          const 外人 = Boolean((执行 && 执行.forceOutsider) || (键 && 外人轮.has(键)))
          const 现 = 键 ? 当前说话人.get(键) : null
          const 现id = String((现 && 现.id) || '').trim()
          const 现名 = String((现 && 现.name) || '').trim()
          const 当前聊 = 键 ? String(回给表.get(键) || '').trim() : ''
          const 配置 = 读配置()
          const myKey = 现id || 现名

          if (外人 && 配置.外人可用提醒 === false) {
            return { ok: false, 说: '主人当前关闭了群友定时提醒功能，只有主人本人可以设置提醒。' }
          }
          // fail-closed：无名外人不能被合并成同一个「群友」共享提醒
          if (外人 && !myKey) {
            return { ok: false, 说: '无法确认你的微信身份，暂不能查看/设置/取消群友提醒' }
          }
          const 是本人条目 = (x) => {
            if (!x || x.isMaster || x.chat !== 当前聊) return false
            if (!myKey) return false
            const 条Key = String(x.creatorKey || '').trim()
            // 已有非空 creatorKey 严格只比对 key；仅历史空 key 旧条目回退 creatorName
            if (条Key) return 条Key === myKey
            return Boolean(现名 && String(x.creatorName || '').trim() === 现名)
          }

          return await withRemindersLock(async () => {
            const now = Date.now()
            const list = 读提醒表(now)

            if (action === 'list') {
              const pending = list.filter((x) => {
                if (x.status !== 'pending') return false
                if (!外人) return true
                return 是本人条目(x)
              })
              if (!pending.length) {
                return { ok: true, 说: 外人 ? '你当前没有待触发的提醒' : '当前没有待触发的提醒' }
              }
              const lines = pending.map((x) => `#${x.id} [${formatReminderTime(x.dueAt, now)}] ${x.chat}${x.creatorName ? `（${x.creatorName}）` : ''}：${x.text}`)
              return { ok: true, 说: `待触发提醒（${pending.length} 条）：\n${lines.join('\n')}` }
            }

            if (action === 'cancel') {
              const rid = String(来.id || '').trim().replace(/^#/, '')
              if (!rid) return { ok: false, 说: '请提供要取消的提醒编号 id（可先用 action=list 查看）' }
              const idx = list.findIndex((x) => x.id === rid && x.status === 'pending')
              if (idx < 0) return { ok: false, 说: `没找到待触发的提醒 #${rid}` }
              const target = list[idx]
              if (外人 && !是本人条目(target)) {
                return { ok: false, 说: '只能取消你自己设的提醒，不能动别人的提醒哦' }
              }
              const 更新 = list.map((x, i) => (i === idx ? { ...x, status: 'cancelled' } : x))
              写提醒表(更新, now)
              记账(`[轻提醒取消] #${rid}（${target.chat}：${掐短(target.text, 30)}）`)
              return { ok: true, 说: `已取消提醒 #${rid}（${formatReminderTime(target.dueAt, now)}：${target.text}）` }
            }

            // action === 'add'
            let 目标聊 = String(来.chat || '').trim()
            if (外人) {
              if (目标聊 && (!当前聊 || 目标聊 !== 当前聊)) {
                return { ok: false, 说: '只能给当前所在聊天设提醒，不能跨聊天给别人发提醒' }
              }
              目标聊 = 当前聊
            } else if (目标聊) {
              if (typeof 解析聊天外号 === 'function') {
                const 聊析 = 解析聊天外号(配置, 目标聊, 'wx_remind')
                if (聊析 && 聊析.ok === false) return { ok: false, 说: 聊析.reason }
                if (聊析 && 聊析.chat) 目标聊 = String(聊析.chat).trim()
              }
            } else {
              let 回退主人聊 = String(配置.主人显示名 || '').trim()
              if (!回退主人聊) {
                const 主首 = String((配置.主人 && 配置.主人[0]) || '').trim()
                if (主首) {
                  let 映射聊 = ''
                  if (typeof 解析聊天外号 === 'function') {
                    const 聊析 = 解析聊天外号(配置, 主首, 'wx_remind')
                    if (聊析 && 聊析.ok && 聊析.chat && 聊析.chat !== 主首) 映射聊 = String(聊析.chat).trim()
                  }
                  if (!映射聊 && !/^wxid_/i.test(主首)) 映射聊 = 主首
                  if (!映射聊 && 聊天码 && typeof 聊天码.entries === 'function') {
                    for (const [名, 码] of 聊天码.entries()) {
                      if (String(码 || '').trim() === 主首) { 映射聊 = String(名 || '').trim(); break }
                    }
                  }
                  if (!映射聊) {
                    return { ok: false, 说: '不知道提醒要发到哪个聊天：主人显示名未设置，且主人内部 ID 无法映射到微信聊天' }
                  }
                  回退主人聊 = 映射聊
                }
              }
              目标聊 = 当前聊 || 回退主人聊
            }
            if (!目标聊) {
              return { ok: false, 说: '不知道提醒要发到哪个聊天：请传 chat 或在微信聊天里触发' }
            }
            if (isChatOutboundBlocked(配置, 目标聊, { chatId: 聊天码.get(目标聊), isGroup: 猜群聊(目标聊) })) {
              return { ok: false, 说: `「${目标聊}」在屏蔽名单里，不能给它设提醒` }
            }

            const tCheck = parseReminderTime(来, now)
            if (!tCheck.ok) return { ok: false, 说: tCheck.reason }

            const creatorName = 外人
              ? (现名 || 现id)
              : (String(配置.主人显示名 || '').trim() || 现名 || '主人')
            const 卡表 = 读人物卡(取聊天记忆桶(目标聊, 聊天码.get(目标聊), 配置))
            const 原始提醒点名 = String(来.mention || '').trim()
            const 提醒点名列 = 猜群聊(目标聊) && 原始提醒点名
              ? 原始提醒点名
                  .split(/[,，、]+|\s+(?=[@＠])/)
                  .map((x) => resolveMentionTarget(x, 卡表))
                  .filter(Boolean)
              : []
            const cCheck = validateReminderCreate({
              list,
              chat: 目标聊,
              chatId: 聊天码.get(目标聊) || '',
              isGroup: 猜群聊(目标聊),
              text: 来.text,
              dueAt: tCheck.dueAt,
              isMaster: !外人,
              creatorKey: 外人 ? myKey : 'master',
              creatorName,
              mentions: 提醒点名列,
              allowOutsiders: 配置.外人可用提醒 !== false,
              nowMs: now,
            })
            if (!cCheck.ok) return { ok: false, 说: cCheck.reason }

            写提醒表([...list, cCheck.entry], now)
            const whenStr = formatReminderTime(cCheck.entry.dueAt, now)
            const 点名标 = (cCheck.entry.mentions && cCheck.entry.mentions.length)
              ? ` [@${cCheck.entry.mentions.join(',@')}]`
              : ''
            const 截断提示 = (cCheck.truncatedMentions && cCheck.truncatedMentions.length)
              ? `（单条最多 @ 3 人，已忽略：${cCheck.truncatedMentions.join('、')}）`
              : ''
            记账(`[轻提醒已设] #${cCheck.entry.id} ${whenStr} → ${目标聊}（${creatorName}）${点名标}：${掐短(cCheck.entry.text, 40)}`)
            return {
              ok: true,
              说: `已设好提醒 #${cCheck.entry.id}：将在 ${whenStr} 在「${目标聊}」${点名标 ? `提醒 ${cCheck.entry.mentions.map((x) => '@' + x).join(' ')}：` : '提醒'}「${cCheck.entry.text}」${截断提示}`,
            }
          })
        },
      })
      记账('工具 wx_remind 挂上了')
    } catch (error) {
      记账('工具 wx_remind 挂不上：' + String((error && error.message) || error))
    }
}
