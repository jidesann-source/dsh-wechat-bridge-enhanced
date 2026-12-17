import { SYSTEM_BLOCK_CHATS, normalizeBlockRules, upsertBlockRule, removeBlockRule } from '../../host_logic.js'
import { 配置文件, 会话键 } from '../constants.js'

// 模块级串行 Promise 互斥锁：保证所有 读配置 -> 合并 -> 写配置 串行，避免并发覆盖。
let 存一版锁链 = Promise.resolve()

export function registerWxAdmin(env) {
    const rt = env.rt
    const ctx = rt.ctx
    const { 参数表, 输出, 注册托管工具, 解析聊天外号 } = env
    let 会话清单 = (...__a) => rt.会话清单(...__a)
    let 写配置 = (...__a) => rt.写配置(...__a)
    let 归一化 = (...__a) => rt.归一化(...__a)
    let 最近聊天列 = (...__a) => rt.最近聊天列(...__a)
    let 清能力体检B站缓存 = (...__a) => rt.清能力体检B站缓存(...__a)
    let 群聊精简名单 = rt.群聊精简名单
    let 记账 = (...__a) => rt.记账(...__a)
    let 读配置 = (...__a) => rt.读配置(...__a)
    let 外人轮 = rt.外人轮
    let 轮来源 = rt.轮来源
    let 当前说话人 = rt.当前说话人
    let 是主人 = (...__a) => rt.是主人(...__a)
  const 存一版 = (补或更新) => {
    const run = async () => {
      const 旧 = 读配置()
      const 补 = typeof 补或更新 === 'function' ? await 补或更新(旧) : 补或更新
      if (!补) return null
      const 新 = 归一化({ ...旧, ...补 })
      if (!写配置(新)) return null
      清能力体检B站缓存()
      群聊精简名单.clear()
      return 新
    }
    const p = 存一版锁链.then(run, run)
    存一版锁链 = p.then(() => undefined, () => undefined)
    return p
  }

  // wx_admin 是高权限管理工具：只允许身份已确认的主人调用（外人轮 / 无法确认身份的微信轮一律 fail-closed）。
  const 校验主人身份 = (执行) => {
    let 键 = ''
    try {
      键 = 会话键(执行 && 执行.agent && 执行.agent.session && 执行.agent.session.id)
    } catch {}
    const 外人 = Boolean(
      (执行 && 执行.forceOutsider)
      || (键 && 外人轮 && typeof 外人轮.has === 'function' && 外人轮.has(键)),
    )
    if (!键 || 外人) {
      return { ok: false, 键, 说: 'wechat 管理工具只允许主人使用：外人轮或无法确认主人身份的调用已拒绝' }
    }
    const 这轮是微信的 = Boolean(键 && 轮来源 && typeof 轮来源.get === 'function' && 轮来源.get(键) === 'wechat')
    if (这轮是微信的) {
      const 现 = 当前说话人 && typeof 当前说话人.get === 'function' ? 当前说话人.get(键) : null
      const 确认主人 = Boolean(
        现
        && typeof 是主人 === 'function'
        && 是主人(String(现.id || ''), String(现.name || '')),
      )
      if (!确认主人) {
        return { ok: false, 键, 说: 'wechat 管理工具只允许主人使用：无法确认当前微信轮的主人身份，已拒绝' }
      }
    }
    return { ok: true, 键, 说: '' }
  }

  const 猜会话 = (给) => {
    const 想 = String(给 == null ? '' : 给).trim()
    if (!想) return ''
    const 清单 = 会话清单()
    const 键 = 会话键(想)
    const 正 = 清单.find((x) => String(x.id) === 想 || 会话键(x.id) === 键)
    if (正) return String(正.id)
    const 像 = 清单.filter((x) => x.标题 && String(x.标题).includes(想))
    return 像.length === 1 ? String(像[0].id) : ''
  }

  const 会话标题Of = (id) => {
    const 键 = 会话键(id)
    const 中 = 会话清单().find((x) => 会话键(x.id) === 键)
    return (中 && 中.标题) || '…' + 键.slice(-8)
  }


    try {
      const 格式化屏蔽规则 = (r) => {
        const 模 = r.mode === 'diary_only' ? '只记不接' : '彻底屏蔽'
        const 显 = r.label ? `${r.label}(${r.target})` : r.target
        if (r.type === 'user') {
          const 域 = !r.chat || r.chat === '*' ? '全群/私聊' : `群「${r.chat}」`
          return `[${模}] ${域} · ${显}`
        }
        return `[${模}] 会话 · ${显}`
      }
      注册托管工具({
        name: 'wechat_block',
        description:
          '管理微信统一屏蔽规则（替代旧屏蔽与黑名单）：支持按整个会话（scope=chat）或按发送者（scope=user，可限定 chat 群名或 * 全局），'
          + '支持两种动作：block（彻底屏蔽，不读不记不回）与 diary_only（只记日记不进上下文不叫醒）。'
          + '改完桥接最多 30 秒认；action 默认 add，想查看用 list。',
        parameters: 参数表({
          who: { type: 'string', description: '目标：会话名/群名/chatId（scope=chat），或群友昵称/wxid（scope=user）' },
          action: { type: 'string', enum: ['add', 'remove', 'list'], description: '默认 add' },
          scope: { type: 'string', enum: ['chat', 'user'], description: 'chat=整个会话（默认），user=按发送者' },
          chat: { type: 'string', description: '仅 scope=user 有效：指定群名；留空或 * 表示全群与私聊' },
          mode: { type: 'string', enum: ['block', 'diary_only'], description: 'block=彻底屏蔽（默认），diary_only=只记不接' },
        }),
        output: 输出,
        execute: async (参数, 执行) => {
          const 身份 = 校验主人身份(执行)
          if (!身份.ok) return { ok: false, 说: 身份.说 }
          const 动 = String((参数 && 参数.action) || 'add').trim().toLowerCase()
          const 谁 = String((参数 && 参数.who) || '').trim()
           const 配置 = 读配置()
          const 规则们 = normalizeBlockRules(配置.屏蔽规则 || [])
          if (动 === 'list' || !谁) {
            const 头 = `系统号自动屏蔽：${配置.屏蔽系统号 === false ? '关' : `开（${SYSTEM_BLOCK_CHATS.join('、')}）`}`
            return {
              ok: true,
              说: 规则们.length
                ? `${头}\n当前屏蔽规则（${规则们.length} 条）：\n${规则们.map(格式化屏蔽规则).join('\n')}`
                : `${头}\n自定义屏蔽规则为空。`,
            }
          }
          const 显式scope = 参数 && 参数.scope ? String(参数.scope).trim().toLowerCase() : ''
          const 指定群 = 参数 && 参数.chat != null ? String(参数.chat).trim() : ''
          if (动 === 'remove' || 动 === 'del' || 动 === 'delete') {
            let 删数 = 0
            const 新 = await 存一版((旧) => {
              const 旧规则们 = normalizeBlockRules(旧.屏蔽规则 || [])
              const 剩 = removeBlockRule(旧规则们, {
                target: 谁,
                ...(显式scope ? { type: 显式scope } : {}),
                ...(指定群 ? { chat: 指定群 } : {}),
              })
              删数 = 旧规则们.length - 剩.length
              if (!删数) return null
              return { 屏蔽规则: 剩 }
            })
            if (!删数) return { ok: false, 说: `屏蔽规则里没有匹配「${谁}」的条目` }
            if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
            记账(`屏蔽规则 -${删数}：「${谁}」（剩 ${新.屏蔽规则.length} 条）`)
            return { ok: true, 说: `已移出「${谁}」相关规则 ${删数} 条，现在剩 ${新.屏蔽规则.length} 条。` }
          }
          const type = 显式scope === 'user' || (指定群 && 显式scope !== 'chat') ? 'user' : 'chat'
          const mode = String((参数 && 参数.mode) || 'block').trim().toLowerCase() === 'diary_only' ? 'diary_only' : 'block'
          const 新条目 = type === 'user'
            ? { type: 'user', target: 谁, chat: 指定群 || '*', mode }
            : { type: 'chat', target: 谁, mode }
          const 新 = await 存一版((旧) => {
            const 旧规则们 = normalizeBlockRules(旧.屏蔽规则 || [])
            return { 屏蔽规则: upsertBlockRule(旧规则们, 新条目) }
          })
          if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
          const 描 = 格式化屏蔽规则(新条目)
          记账(`屏蔽规则更新：${描}（共 ${新.屏蔽规则.length} 条）`)
          return {
            ok: true,
            说: `已写入屏蔽规则：${描}（共 ${新.屏蔽规则.length} 条，桥接 30 秒内生效）。`,
          }
        },
      })
      记账('工具 wechat_block 挂上了')
    } catch (error) {
      记账('工具 wechat_block 挂不上：' + String((error && error.message) || error))
    }

    try {
      注册托管工具({
        name: 'wechat_bind',
        description:
          '微信「单独绑定」：把某个微信聊天（好友 / 群）绑到某间 DSH 会话，它来的话就进那间；没绑的走「默认会话」。'
          + 'action=list 看现在绑了哪些、最近谁来找过；session 可以填会话 id 或标题里的几个字，不填 = 默认会话。',
        parameters: 参数表({
          chat: { type: 'string', description: '微信里显示的名字（好友昵称 / 群名），也认 wxid' },
          session: { type: 'string', description: '会话 id 或标题片段；不填 = 默认会话' },
          action: { type: 'string', enum: ['add', 'remove', 'list'], description: '默认 add' },
        }),
        output: 输出,
        execute: async (参数, 执行) => {
          const 身份 = 校验主人身份(执行)
          if (!身份.ok) return { ok: false, 说: 身份.说 }
          const 动 = String((参数 && 参数.action) || 'add').trim().toLowerCase()
          const 聊天 = String((参数 && 参数.chat) || '').trim()
          const 配置 = 读配置()
          if (动 === 'list' || (!聊天 && 动 !== 'remove')) {
            const 绑定表 = 配置.绑定 || []
            const 绑 = 绑定表.length
              ? 绑定表.map((b) => `「${b.聊天}」→ ${会话标题Of(b.会话)}`).join('\n')
              : '（还没单独绑定，全走默认会话）'
            const 最近 = 最近聊天列()
              .slice(0, 12)
              .map((x) => x.名)
              .join('、')
            return {
              ok: true,
              说:
                `${绑}\n默认会话：${配置.默认会话 ? 会话标题Of(配置.默认会话) : '（没设）'}`
                + `${最近 ? `\n最近来找过的：${最近}` : ''}`,
            }
          }
          if (动 === 'remove' || 动 === 'del' || 动 === 'delete') {
            let 找到 = false
            const 新 = await 存一版((旧) => {
              const 旧表 = Array.isArray(旧.绑定) ? 旧.绑定 : []
              const 剩 = 旧表.filter((b) => b.聊天 !== 聊天)
              if (剩.length === 旧表.length) return null
              找到 = true
              return { 绑定: 剩 }
            })
            if (!找到) return { ok: false, 说: `没绑过「${聊天}」` }
            if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
            记账(`解绑：「${聊天}」（剩 ${新.绑定.length} 条）`)
            return { ok: true, 说: `「${聊天}」解绑了，以后走默认会话。还剩 ${新.绑定.length} 条绑定。` }
          }
          const 想 = String((参数 && 参数.session) || '').trim()
          const 会话 = 想 ? 猜会话(想) : 配置.默认会话
          if (想 && !会话) {
            const 有名 = 会话清单().map((x) => x.标题 || x.id).join('、')
            return { ok: false, 说: `找不到「${想}」这间会话。现在有的是：${有名 || '（一间都没有）'}` }
          }
          if (!会话) return { ok: false, 说: '还没有会话能绑：先在 DSH 里开一间，或者去设置里选「默认会话」' }
          const 新 = await 存一版((旧) => {
            const 旧表 = Array.isArray(旧.绑定) ? 旧.绑定 : []
            return { 绑定: 旧表.filter((b) => b.聊天 !== 聊天).concat([{ 聊天, 会话 }]) }
          })
          if (!新) return { ok: false, 说: `配置写不进去：${配置文件}` }
          记账(`绑定：「${聊天}」→ ${会话标题Of(会话)}（共 ${新.绑定.length} 条）`)
          return {
            ok: true,
            说: `绑好了：「${聊天}」以后进「${会话标题Of(会话)}」。现在一共 ${新.绑定.length} 条绑定。`,
          }
        },
      })
      记账('工具 wechat_bind 挂上了')
    } catch (error) {
      记账('工具 wechat_bind 挂不上：' + String((error && error.message) || error))
    }
}
