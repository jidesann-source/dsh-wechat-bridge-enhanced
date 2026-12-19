import { resolveChatByNickname } from '../../host_logic.js'
import { registerWxAdmin } from './wx_admin.js'
import { registerWxSay } from './wx_say.js'
import { registerWxMemeSticker } from './wx_meme_sticker.js'
import { registerWxDraw } from './wx_draw.js'
import { registerWxReadArticle } from './wx_read_article.js'
import { registerWxRemind } from './wx_remind.js'
import { registerWxProfile } from './wx_profile.js'
import { registerWxBili } from './wx_bili.js'

export function createTools(rt) {
    const ctx = rt.ctx
    let 托管微信工具表 = rt.托管微信工具表
    let 记账 = (...__a) => rt.记账(...__a)
    let 读人物卡 = (...__a) => rt.读人物卡(...__a)
    let 读聊天表 = (...__a) => rt.读聊天表(...__a)
    const 参数表 = (o) => ({ type: 'object', properties: o, additionalProperties: false })
    const 输出 = {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, 说: { type: 'string' } },
        required: ['ok', '说'],
      },
      render: (_参数, 值) => [{ type: 'text', text: String((值 && 值.说) || '') }],
    }
    const 注册托管工具 = (spec) => {
      const dispose = ctx.tools.register(spec)
      const 工具名 = String((spec && spec.name) || '').trim()
      if (工具名) 托管微信工具表.set(工具名, spec)
      const 卸载 = () => {
        if (工具名 && 托管微信工具表.get(工具名) === spec) 托管微信工具表.delete(工具名)
        try {
          if (typeof dispose === 'function') dispose()
        } catch (error) {}
      }
      ctx.effect(() => 卸载, `wechat-bridge: tool ${工具名}`)
      return dispose
    }
    const 解析聊天外号 = (配置, 原聊天, 工具名 = 'wx_say') => {
      try {
        const 已知聊天 = [
          ...(配置.绑定 || []).map((b) => String((b && b.聊天) || '').trim()),
          ...(读聊天表() || []).map((c) => String((c && (c.聊天 || c.名)) || '').trim()),
        ].filter(Boolean)
        const 解析 = resolveChatByNickname(原聊天, {
          profiles: 读人物卡(),
          knownChats: 已知聊天,
        })
        if (!解析.ok) {
          记账(`${工具名} 外号解析失败：「${原聊天}」${解析.reason}`)
          return { ok: false, chat: 原聊天, reason: 解析.reason }
        }
        if (解析.chat && 解析.chat !== 原聊天) {
          记账(`${工具名} 外号解析：「${原聊天}」→「${解析.chat}」（${解析.resolvedBy}）`)
          return { ok: true, chat: 解析.chat }
        }
      } catch (error) {
        记账(`${工具名} 外号解析异常（按原名继续）：${String((error && error.message) || error)}`)
      }
      return { ok: true, chat: 原聊天 }
    }
    const env = { rt, 参数表, 输出, 注册托管工具, 解析聊天外号 }
    const 挂工具 = () => {
      registerWxAdmin(env)
      registerWxSay(env)
      registerWxMemeSticker(env)
      registerWxDraw(env)
      registerWxReadArticle(env)
      registerWxRemind(env)
      registerWxProfile(env)
      registerWxBili(env)
    }
    rt.挂工具 = 挂工具
    rt.托管微信工具表 = rt.托管微信工具表
    return { 挂工具 }
}
