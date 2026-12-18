// lib/assets/console/pages/overview.js — 总览与会话页面模块
// 快捷总控 + 待处理轻提醒 + 会话路由 + 宽屏 4 列健康仪表盘 + 能力体检 + Token 用量看板。
// 所有动态文本统一走 ui.el / textContent，绝不拼接动态 HTML。

import * as ui from '../ui.js'
import * as store from '../store.js'

const view = {
  personaScope: 'default',
  showToken: false,
  showUsageDetail: false,
  showCheck: false,
  rowPersona: {},
}

function n0(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function 键(id) {
  return String(id == null ? '' : id).trim().replace(/^session-/, '')
}

function 格式Token(n) {
  const v = n0(n)
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`
  if (v >= 1e4) return `${(v / 1e4).toFixed(1)} 万`
  return String(Math.round(v))
}

function 算缓存率(inp, cache) {
  const i = n0(inp)
  const c = n0(cache)
  return i + c > 0 ? Math.round((c / (i + c)) * 100) : 0
}

function 会话下拉(会话们, 值, 改, 允许空) {
  const 中 = 会话们.find((x) => 键(x && x.id) === 键(值))
  const options = []
  if (允许空) options.push(ui.el('option', { value: '' }, '（不选）'))
  for (const s of 会话们) {
    if (!s || !s.id) continue
    options.push(ui.el('option', { value: s.id }, `${s.标题 || '（没标题）'}  ·  ${String(s.id).slice(-8)}`))
  }
  if (!中 && 值) {
    options.push(ui.el('option', { value: 值 }, `（已不活）${String(值).slice(-8)}`))
  }
  return ui.el(
    'select',
    {
      class: 'input',
      style: { minWidth: '260px', maxWidth: '100%' },
      value: 中 ? 中.id : (值 || ''),
      onChange: (e) => 改(e && e.target ? e.target.value : ''),
    },
    options,
  )
}

function 灯类(值) {
  if (值 === true) return 'dot ok'
  if (值 === false) return 'dot err'
  return 'dot'
}

function 健康项(标签, 值, 文字, 提示) {
  return ui.el(
    'div',
    { class: 'card stat-card' },
    ui.el(
      'div',
      { class: 'stat-label' },
      ui.el('span', { class: 灯类(值), style: { width: '8px', height: '8px' } }),
      ui.el('span', null, 标签),
      ui.el(
        'span',
        {
          style: {
            marginLeft: 'auto',
            fontWeight: '600',
            color: 值 === false ? 'var(--err)' : 'inherit',
            whiteSpace: 'nowrap',
          },
        },
        文字,
      ),
    ),
    提示 ? ui.el('div', { class: 'stat-desc' }, 提示) : null,
  )
}

function 体检灯类(状态) {
  if (状态 === 'ok') return 'dot ok'
  if (状态 === 'warn') return 'dot warn'
  return 'dot err'
}

function 体检项(项) {
  const 状态 = 项 && 项.status ? String(项.status) : ''
  const 文案 = 状态 === 'ok' ? '就绪' : 状态 === 'warn' ? '可优化' : '缺失'
  return ui.el(
    'div',
    { class: 'card stat-card' },
    ui.el(
      'div',
      { class: 'stat-label' },
      ui.el('span', { class: 体检灯类(状态), style: { width: '8px', height: '8px' } }),
      ui.el('span', null, ui.safeText(项 && 项.label, '')),
      ui.el(
        'span',
        {
          style: {
            marginLeft: 'auto',
            fontWeight: '600',
            color: 状态 === 'missing' ? 'var(--err)' : 状态 === 'warn' ? 'var(--warn)' : 'inherit',
            whiteSpace: 'nowrap',
          },
        },
        文案,
      ),
    ),
    ui.el('div', { class: 'stat-desc' }, ui.safeText(项 && 项.summary, '')),
    项 && 项.hint ? ui.el('div', { class: 'field-hint' }, ui.safeText(项.hint, '')) : null,
  )
}

function 计算健康数据(态, 配置, 健康) {
  const 桥 = 态 && 态.桥接 ? 态.桥接 : {}
  const 子窗们 = Array.isArray(健康.独立子窗) ? 健康.独立子窗 : []
  const 拦截们 = Array.isArray(健康.最近拦截) ? 健康.最近拦截 : []
  const 膨胀会话 = Array.isArray(健康.膨胀会话) ? 健康.膨胀会话 : []
  const 熔断秒 = n0(健康.熔断秒)
  const 队列积压 = n0(健康.队列积压 != null ? 健康.队列积压 : 态.待发队列)
  const 缓存条数 = n0(健康.看图缓存条数)
  const 缓存上限Raw = Number(配置.看图缓存上限)
  const 缓存上限 = Number.isFinite(缓存上限Raw) && 缓存上限Raw > 0 ? 缓存上限Raw : 500
  const 人物卡数 = Number.isFinite(Number(健康.人物卡数量)) ? Number(健康.人物卡数量) : Object.keys((态 && 态.人物卡) || {}).length
  const 拦截文字 = 拦截们.length
    ? 拦截们
        .slice(0, 3)
        .map((x) => (typeof x === 'string' ? x : String((x && (x.说 || x.原因 || x.text || x.消息)) || JSON.stringify(x))))
        .join('；')
    : '最近没有拦截记录'
  const 子窗文字 = 子窗们.length
    ? 子窗们
        .slice(0, 3)
        .map((x) => (typeof x === 'string' ? x : String((x && (x.标题 || x.聊天 || x.chat || x.name)) || '子窗')))
        .join('、') + (子窗们.length > 3 ? ` 等 ${子窗们.length} 个` : '')
    : '暂时没有命中独立子窗'
  const 反重 = (态 && 态.反重力) || {}
  const 看图开 = 配置.看图 !== false && 配置.反重力看图 !== false
  const 目标 = 反重.target || null
  const 快照 = ui.parseAcpStatusSnapshot(反重.acp)
  const acp文 =
    快照 && 快照.enabled
      ? ` · ACP 群${快照.workers.group.alive ? '●' : '○'}${快照.workers.group.sessionCount}/主${快照.workers.owner.alive ? '●' : '○'}${快照.workers.owner.sessionCount}`
      : ''
  const 反重标 = !看图开 ? '已关' : 反重.available ? (反重.quotaAllowed !== false ? 'Gemini 4 优先' : '保底回落 DSH') : '未检到 agy'
  const 反重绿 = !看图开 ? null : 反重.available ? (反重.quotaAllowed !== false ? true : null) : false
  const 反重副 =
    (!看图开
      ? '走 DSH 宿主通道'
      : 目标
        ? `5h ${目标.fiveHourPct ?? '?'}% / 周 ${目标.weeklyPct ?? '?'}%`
        : 反重.available ? 'agy 就绪' : '将自动回落 DSH') + acp文
  const 项 = [
    健康项(
      '微信在线',
      健康.微信在线 === true ? true : 健康.微信在线 === false ? false : null,
      健康.微信在线 === true ? '在线' : 健康.微信在线 === false ? '离线' : '未知',
    ),
    健康项(
      'UIA 存活',
      熔断秒 > 0 ? false : 健康.UIA存活 === true ? true : 健康.UIA存活 === false ? false : null,
      熔断秒 > 0 ? `熔断 · 剩 ${熔断秒}s` : 健康.UIA存活 === true ? '存活' : 健康.UIA存活 === false ? '异常' : '未知',
      熔断秒 > 0 ? '熔断期间会跳过发送，等它自己恢复' : '',
    ),
    健康项('独立子窗', 子窗们.length ? true : null, 子窗们.length ? `已命中 ${子窗们.length} 个` : '暂无', 子窗文字),
    健康项(
      '队列积压',
      队列积压 === 0 ? true : false,
      队列积压 === 0 ? '0 条 · 畅通' : `${队列积压} 条待发`,
      队列积压 ? '桥接每 2 秒取一次；长轮询会让它马上醒' : '',
    ),
    健康项(
      '看图缓存',
      缓存条数 <= 缓存上限 ? true : false,
      `${缓存条数} / ${缓存上限}`,
      缓存条数 > 缓存上限 ? '超过上限，下一次定时清理会压回去' : '',
    ),
    健康项('人物卡', true, `${人物卡数} 张`, '只记外人，不碰主人记忆'),
    健康项(
      '膨胀会话',
      膨胀会话.length === 0 ? true : false,
      膨胀会话.length === 0 ? '正常' : `${膨胀会话.length} 间需关注`,
      膨胀会话.length ? 膨胀会话.slice(0, 2).map((x) => x.标题 || x.会话).join('、') : '',
    ),
    健康项(
      '桌面通知',
      配置.异常桌面通知 !== false ? true : null,
      配置.异常桌面通知 !== false ? '已开' : '已关',
      '异常 / 熔断 / API 报错时提醒',
    ),
    健康项('反重力看图/人设', 反重绿, 反重标, 反重副),
  ]
  if (健康.最近报错) {
    项.push(
      健康项(
        '模型接口',
        false,
        健康.最近报错.title || '调用报错',
        `${健康.最近报错.chat || ''}：${String(健康.最近报错.detail || '').slice(0, 50)}`,
      ),
    )
  }
  return {
    桥,
    子窗们,
    膨胀会话,
    可换房项们: 膨胀会话.filter((x) => String((x && x.聊天) || '').trim()),
    拦截文字,
    项,
    健康,
  }
}

function 填充健康区(body, 态, 配置, ctx) {
  const 数据 = 计算健康数据(态, 配置, 态.健康 || {})
  const 子节点 = [
    ui.el('div', { class: 'grid grid-4' }, 数据.项),
    ui.el(
      'div',
      {
        class: 'field-hint',
        style: {
          marginTop: '8px',
          paddingTop: '7px',
          borderTop: '1px dashed var(--border)',
        },
      },
      '最近拦截：' + 数据.拦截文字,
    ),
  ]
  if (数据.可换房项们.length > 0) {
    const 行 = ui.el('div', { class: 'row', style: { marginTop: '8px', marginBottom: '0' } })
    if (数据.桥.运行中) {
      行.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            disabled: Boolean(态 && 态.busy),
            onClick: () => {
              void store.reparkPopouts()
            },
          },
          '一键重新泊车副屏',
        ),
      )
    }
    for (let idx = 0; idx < 数据.可换房项们.length; idx += 1) {
      const x = 数据.可换房项们[idx] || {}
      const 聊名 = String(x.聊天 || '').trim()
      const 展名 = 聊名 || String(x.标题 || x.会话 || '').trim()
      行.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            disabled: Boolean(态 && 态.busy),
            onClick: () => {
              void store.rotateSession(聊名)
            },
          },
          `立即换房：${展名}`,
        ),
      )
    }
    子节点.push(行)
  }
  body.replaceChildren(...子节点)
}

function 计算Token数据(态) {
  const 今天 = (() => {
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  })()
  const 用量表 = 态 && 态.用量 && 态.用量.users && typeof 态.用量.users === 'object' ? 态.用量.users : {}
  const 日汇总 = new Map()
  const 人列 = []
  let 总输入 = 0
  let 总输出 = 0
  let 总缓存 = 0
  let 总轮 = 0
  let 今总量 = 0
  let 今轮 = 0
  for (const [k, u] of Object.entries(用量表)) {
    if (!u || typeof u !== 'object') continue
    const inp = n0(u.input)
    const out = n0(u.output)
    const cr = n0(u.cacheRead)
    const 轮 = n0(u.turns)
    const 合计 = inp + out + cr
    总输入 += inp
    总输出 += out
    总缓存 += cr
    总轮 += 轮
    人列.push({
      id: k,
      name: String(u.name || k),
      turns: 轮,
      tokens: 合计,
      cachePct: 算缓存率(inp, cr),
    })
    const days = u.days && typeof u.days === 'object' ? u.days : {}
    for (const [day, dv] of Object.entries(days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
      if (!dv || typeof dv !== 'object') continue
      const dtTok = n0(dv.input) + n0(dv.output) + n0(dv.cacheRead)
      const dt = n0(dv.turns)
      const prev = 日汇总.get(day) || { tokens: 0, turns: 0 }
      prev.tokens += dtTok
      prev.turns += dt
      日汇总.set(day, prev)
      if (day === 今天) {
        今总量 += dtTok
        今轮 += dt
      }
    }
  }
  const 总Token = 总输入 + 总输出 + 总缓存
  const 总缓存率 = 算缓存率(总输入, 总缓存)
  人列.sort((a, b) => b.tokens - a.tokens)
  const 近七天 = [...日汇总.entries()]
    .filter(([day]) => /^\d{4}-\d{2}-\d{2}$/.test(day))
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .slice(-7)
  const 最大日Token = Math.max(1, ...近七天.map(([, v]) => v.tokens))
  return { 今总量, 今轮, 总Token, 总轮, 总缓存率, 人列, 近七天, 最大日Token }
}

function Token摘要文字(数据) {
  return `今日 ${格式Token(数据.今总量)} tokens（${数据.今轮} 轮） · 累计 ${格式Token(数据.总Token)}`
}

function 构建Token主体(数据, ctx) {
  const 节点 = []
  节点.push(
    ui.el(
      'div',
      { class: 'row', style: { marginBottom: '0' } },
      ui.el('span', { class: 'dim' }, `累计 ${格式Token(数据.总Token)} · ${数据.总轮} 轮 · 缓存命中 ${数据.总缓存率}% · ${数据.人列.length} 位对象`),
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          style: { marginLeft: 'auto' },
          onClick: () => {
            view.showUsageDetail = !view.showUsageDetail
            if (ctx && typeof ctx.refresh === 'function') ctx.refresh()
          },
        },
        view.showUsageDetail ? '收起明细' : '展开明细',
      ),
    ),
  )
  if (view.showUsageDetail) {
    const 明细 = ui.el('div', { style: { marginTop: '10px' } })
    if (数据.近七天.length) {
      const 日块 = ui.el('div', { style: { marginBottom: '10px' } })
      日块.appendChild(ui.el('div', { class: 'dim', style: { marginBottom: '5px' } }, '近 7 天每日 Token 用量（输入 + 输出 + 缓存读）'))
      const 日列表 = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } })
      for (const [day, v] of 数据.近七天) {
        const 宽 = v.tokens === 0 ? 0 : Math.max(2, Math.min(100, (v.tokens / 数据.最大日Token) * 100))
        日列表.appendChild(
          ui.el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' } },
            ui.el('span', { class: 'dim', style: { width: '82px' } }, day),
            ui.el(
              'div',
              { style: { flex: '1', height: '8px', borderRadius: '999px', background: 'var(--surface-2)', overflow: 'hidden' } },
              ui.el('div', {
                style: {
                  width: `${宽}%`,
                  height: '100%',
                  background: 'var(--accent)',
                },
              }),
            ),
            ui.el('span', { style: { minWidth: '125px', textAlign: 'right' } }, `${格式Token(v.tokens)} · ${v.turns} 轮`),
          ),
        )
      }
      日块.appendChild(日列表)
      明细.appendChild(日块)
    } else {
      明细.appendChild(ui.el('div', { class: 'dim' }, '暂无按日明细'))
    }
    if (数据.人列.length) {
      const 人块 = ui.el('div')
      人块.appendChild(ui.el('div', { class: 'dim', style: { marginBottom: '5px' } }, '累计用量 Top 8'))
      const 人网格 = ui.el('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '6px' } })
      for (const u of 数据.人列.slice(0, 8)) {
        人网格.appendChild(
          ui.el(
            'div',
            { class: 'pill', style: { justifyContent: 'space-between', gap: '6px', fontSize: '12px' } },
            ui.el('span', { style: { fontWeight: '600', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, u.name),
            ui.el('span', { class: 'dim' }, `${格式Token(u.tokens)} · ${u.turns} 轮 · 缓存 ${u.cachePct}%`),
          ),
        )
      }
      人块.appendChild(人网格)
      明细.appendChild(人块)
    }
    节点.push(明细)
  }
  return 节点
}

function 构建能力体检主体(体检, 就绪, 总数, ctx) {
  const 项们 = Array.isArray(体检.items) ? 体检.items : []
  const 缺Agents =
    体检.hasAgentsMd != null
      ? 体检.hasAgentsMd !== true
      : 项们.some((x) => x && x.key === 'agents' && x.status !== 'ok')
  const 节点 = [
    ui.el('span', { class: 'dim' }, 体检.wsTitle ? `工作区：${体检.wsTitle}` : '还没找到微信工作区'),
    ui.el('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px', marginTop: '10px' } }, 项们.map(体检项)),
  ]
  if (缺Agents && 体检.canCreateAgents) {
    const 行 = ui.el('div', { class: 'row', style: { marginTop: '10px', marginBottom: '0' } })
    行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn primary',
          disabled: Boolean(store.getState().capCheckBusy),
          onClick: () => {
            void store.generateAgents()
          },
        },
        store.getState().capCheckBusy ? '写入中…' : '一键写入 AGENTS.md 人设模板到工作区',
      ),
    )
    行.appendChild(ui.el('span', { class: 'dim' }, 体检.wsPath || ''))
    节点.push(行)
  }
  const 体检说 = store.getState().capCheckMessage
  if (体检说) 节点.push(ui.el('div', { class: 'dim', style: { marginTop: '6px' } }, 体检说))
  节点.push(
    ui.el(
      'div',
      {
        class: 'field-hint',
        style: { marginTop: '8px', paddingTop: '7px', borderTop: '1px dashed var(--border)' },
      },
      '配套的 AGENTS.template.md 与 docs/GUIDE.md 都在插件目录里；即使不生成，也已由「内置聊天基座」自动托底。',
    ),
  )
  return 节点
}

function 渲染提醒列表(态, ctx) {
  const 提醒列 = Array.isArray(态.提醒列表) ? 态.提醒列表 : []
  const 块 = ui.el('div', { style: { marginTop: '10px' } })
  块.appendChild(
    ui.el(
      'div',
      { class: 'row', style: { justifyContent: 'space-between', marginBottom: '6px' } },
      ui.el('span', { class: 'card-subtitle', style: { margin: '0' } }, `待处理轻提醒（待触发 ${提醒列.length} 条）`),
      ui.el('span', { class: 'dim' }, '支持「半小时后提醒我…」「明天 9:00 提醒…」'),
    ),
  )
  if (!提醒列.length) {
    块.appendChild(ui.el('div', { class: 'dim' }, '暂无待触发提醒'))
    return 块
  }
  const 列表 = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } })
  for (const rm of 提醒列) {
    if (!rm) continue
    const 提醒点名 = Array.isArray(rm.mentions)
      ? rm.mentions.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
      : rm.mentions ? [String(rm.mentions)] : []
    const 行 = ui.el(
      'div',
      { class: 'pill', style: { justifyContent: 'space-between', alignItems: 'center', gap: '8px', borderRadius: '6px', fontSize: '12px', padding: '6px 8px' } },
      ui.el(
        'div',
        { style: { flex: '1', minWidth: '0' } },
        ui.el('span', { style: { fontWeight: '600', marginRight: '6px' } }, `[${rm.dueLabel || ''}]`),
        ui.el('span', { class: 'dim', style: { marginRight: '6px' } }, `${rm.chat || ''}${rm.creatorName ? ` · ${rm.creatorName}` : ''}`),
        提醒点名.length ? ui.el('span', { class: 'dim', style: { marginRight: '6px' } }, `点名：${提醒点名.join('、')}`) : null,
        ui.el('span', null, rm.text || ''),
      ),
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: Boolean(态.busy),
          onClick: () => {
            void store.cancelReminder(rm.id)
          },
        },
        '取消',
      ),
    )
    列表.appendChild(行)
  }
  块.appendChild(列表)
  return 块
}

export function renderPage(container, ctx) {
  const s = store.getState()
  const 态 = s.data || {}
  const 配置 = 态.配置 || {}
  const 桥 = 态.桥接 || {}
  const 健康 = 态.健康 || {}
  const 会话们 = Array.isArray(态.活着的会话) ? 态.活着的会话 : []
  const 工作区们 = Array.isArray(态.工作区列表) ? 态.工作区列表 : []
  void 工作区们
  const 人设们 = Array.isArray(配置.人设列表) ? 配置.人设列表 : []
  const 绑定 = Array.isArray(配置.绑定) ? 配置.绑定 : []
  const 最近聊天 = Array.isArray(态.最近聊天) ? 态.最近聊天 : []
  const 忙 = Boolean(s.busy)
  const 脏 = Boolean(s.dirty)
  const 换新清空 = Boolean(s.rotateClean)
  const 人物卡数 = (() => {
    const 健康数 = Number(健康.人物卡数量)
    if (Number.isFinite(健康数)) return 健康数
    const 卡表 = 态.人物卡 && typeof 态.人物卡 === 'object' ? 态.人物卡 : {}
    return Object.keys(卡表).length
  })()
  const 导航 = (tab) => {
    if (typeof ctx.navigate === 'function') ctx.navigate(tab)
    else store.setTab(tab)
  }
  const 改配置 = (补丁) => {
    store.markDirty(补丁)
  }
  const 改绑定 = (更新) => {
    const 当前 = store.getConfig()
    const 原 = Array.isArray(当前.绑定) ? 当前.绑定 : []
    改配置({ 绑定: 更新(原) })
  }

  const 根 = ui.el('div', null)

  // ---------- 页头 ----------
  根.appendChild(
    ui.el(
      'div',
      { class: 'page-header' },
      ui.el('h1', null, '总览与会话'),
      ui.el('p', null, '快捷总控、待处理轻提醒、会话路由、健康仪表盘、能力体检与 Token 用量看板。'),
    ),
  )

  // ---------- 1. 快捷总控 ----------
  const 快捷卡 = ui.el('div', { class: 'card' })
  快捷卡.appendChild(
    ui.el(
      'div',
      { class: 'card-title' },
      ui.el('span', null, '快捷总控'),
      ui.el('span', { class: 'dim', style: { fontWeight: '400' } }, '读微信本地库收消息、UI 自动化发消息；不注入、不 hook、不改微信'),
    ),
  )
  快捷卡.appendChild(
    ui.SwitchRow({
      label: '总开关',
      checked: Boolean(配置.总开关),
      onChange: (v) => 改配置({ 总开关: v }),
      desc: '关着 = 一句都不发',
    }),
  )
  快捷卡.appendChild(
    ui.SwitchRow({
      label: '试运行',
      checked: Boolean(配置.试运行),
      onChange: (v) => 改配置({ 试运行: v }),
      desc: '开着 = 只在日志里记「该发什么」，不真发',
    }),
  )
  快捷卡.appendChild(
    ui.FieldRow(
      { label: '默认会话' },
      ui.el(
        'div',
        { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
        会话下拉(会话们, 配置.默认会话, (v) => 改配置({ 默认会话: v }), true),
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            disabled: 忙 || !配置.默认会话,
            title: '在同工作区新建默认会话并自动切绑，旧会话留档不删',
            onClick: () => {
              void store.rotateSession('__default__', { clean: false })
            },
          },
          '换新会话',
        ),
      ),
      { desc: `已单独绑定 ${绑定.length} 个聊天` },
    ),
  )
  const 切人设行 = ui.FieldRow({ label: '切换人设', top: true })
  if (人设们.length) {
    const 容器 = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } })
    const 行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
    行.appendChild(
      ui.el(
        'select',
        {
          class: 'input',
          style: { width: '120px' },
          value: view.personaScope,
          onChange: (e) => {
            view.personaScope = e && e.target && e.target.value === 'all' ? 'all' : 'default'
          },
        },
        ui.el('option', { value: 'default' }, '仅默认会话'),
        ui.el('option', { value: 'all' }, '全部聊天'),
      ),
    )
    for (const p of 人设们) {
      if (!p) continue
      const 是当前 = Boolean(态.默认会话人设 && 态.默认会话人设.id === p.id)
      行.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: `btn sm${是当前 ? ' primary' : ''}`,
            disabled: 忙 || 脏 || !p.id,
            title: 脏 ? '请先保存设置后再切人设' : `切换到人设「${p.name}」${p.engine === 'agy' ? '（反重力 ACP）' : ''}（工作区独立会话）`,
            onClick: () => {
              void store.switchPersona({ personaId: p.id, target: view.personaScope })
            },
          },
          `${是当前 ? '● ' : ''}${p.name || p.id}${p.engine === 'agy' ? ' ⚡' : ''}`,
        ),
      )
    }
    容器.appendChild(行)
    切人设行.appendChild(容器)
  } else {
    切人设行.appendChild(
      ui.el(
        'button',
        { type: 'button', class: 'btn sm', onClick: () => 导航('personas') },
        '＋ 去配置多工作区人设 →',
      ),
    )
  }
  切人设行.appendChild(
    ui.el(
      'span',
      { class: 'field-hint' },
      人设们.length
        ? `当前默认会话：${态.默认会话人设 ? 态.默认会话人设.name : (态.默认会话工作区名 || '未登记人设')}；微信里也可发 /人设 切换`
        : '给不同人设绑定独立 DSH 工作区，支持一键切换与人物卡记忆隔离',
    ),
  )
  快捷卡.appendChild(切人设行)
  快捷卡.appendChild(
    ui.el(
      'div',
      { class: 'row', style: { marginTop: '4px' } },
      ui.el('button', { type: 'button', class: 'btn sm', onClick: () => 导航('personas') }, '配置单独绑定与权限 →'),
      ui.el('button', { type: 'button', class: 'btn sm', onClick: () => 导航('memory') }, `管理人物卡与大事件 (${人物卡数}) →`),
      ui.el('button', { type: 'button', class: 'btn sm', onClick: () => 导航('ops') }, '查看实时日志与诊断 →'),
    ),
  )
  快捷卡.appendChild(渲染提醒列表(态, ctx))
  根.appendChild(快捷卡)

  // ---------- 聊天名自动补全表 ----------
  根.appendChild(
    ui.el(
      'datalist',
      { id: 'wx-chat-names' },
      最近聊天.map((x, i) => ui.el('option', { key: `chat-${i}`, value: x && x.名 ? x.名 : '' }, x && x.类型 ? x.类型 : '')),
    ),
  )

  // ---------- 2. 会话路由 ----------
  const 路由卡 = ui.el('div', { class: 'card' })
  const 路由头 = ui.el('div', { class: 'row', style: { marginBottom: '10px' } })
  路由头.appendChild(ui.el('div', { class: 'card-title', style: { margin: '0' } }, '会话路由'))
  路由头.appendChild(
    ui.el(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginLeft: 'auto' } },
      ui.el(
        'label',
        {
          class: 'dim',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer', userSelect: 'none' },
          title: '默认关闭（换新时保留最近对话要点与群记忆）；勾选后换新不携带旧对话',
        },
        ui.el('input', {
          type: 'checkbox',
          checked: 换新清空,
          onChange: (e) => store.setRotateClean(Boolean(e && e.target ? e.target.checked : false)),
        }),
        '纯清空重开',
      ),
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 忙 || (!配置.默认会话 && !绑定.length),
          title: '为所有已保存的绑定会话和默认会话一键新建会话并切绑（旧会话留档不删）',
          onClick: () => {
            void store.rotateSession('__all__')
          },
        },
        '全部一键换新',
      ),
    ),
  )
  路由卡.appendChild(路由头)

  const 默认行 = ui.FieldRow({ label: '默认会话', desc: '没单独绑定的聊天默认进这一间' })
  const 默认容器 = ui.el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } })
  默认容器.appendChild(会话下拉(会话们, 配置.默认会话, (v) => 改配置({ 默认会话: v }), true))
  默认容器.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        disabled: 忙 || !配置.默认会话,
        title: 换新清空 ? '新建全新默认会话（不带旧对话），旧会话留档不删' : '新建默认会话并保留交接记忆，旧会话留档不删',
        onClick: () => {
          void store.rotateSession('__default__')
        },
      },
      '换新',
    ),
  )
  if (态.默认会话人设) {
    默认容器.appendChild(ui.el('span', { class: 'badge accent' }, `人设：${态.默认会话人设.name || ''}`))
  }
  if (人设们.length) {
    const 人设按钮组 = ui.el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' } })
    const 当前默认Id = 态.默认会话人设 && 态.默认会话人设.id ? 态.默认会话人设.id : ''
    for (const p of 人设们) {
      if (!p) continue
      const 是当前 = Boolean(当前默认Id && p.id && 当前默认Id === p.id)
      人设按钮组.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: `btn sm${是当前 ? ' primary' : ''}`,
            disabled: 忙 || 脏 || !p.id,
            title: 脏 ? '请先保存设置后再切人设' : `将默认会话切到「${p.name}」${p.engine === 'agy' ? '（反重力 ACP）' : ''}`,
            onClick: () => {
              void store.switchPersona({ personaId: p.id, target: 'default' })
            },
          },
          `${p.name || p.id}${p.engine === 'agy' ? ' ⚡' : ''}`,
        ),
      )
    }
    默认容器.appendChild(人设按钮组)
  }
  默认行.appendChild(默认容器)
  路由卡.appendChild(默认行)
  路由卡.appendChild(ui.el('div', { class: 'divider' }))
  路由卡.appendChild(ui.el('div', { class: 'card-subtitle' }, '单独绑定（可选）'))
  路由卡.appendChild(
    ui.el(
      'div',
      { class: 'field-hint' },
      '一行 = 一个微信聊天 → 一间会话。左边填微信里显示的名字；下面的候选直接点，改过备注也认 wxid。',
    ),
  )

  const 绑定情况 = Array.isArray(态.绑定情况) ? 态.绑定情况 : []
  for (let i = 0; i < 绑定.length; i += 1) {
    const b = 绑定[i] || {}
    const 好 = 绑定情况.find((x) => x && x.聊天 === b.聊天)
    const 可换新 = Boolean(好 && b.聊天 && b.会话)
    const 行 = ui.el('div', { class: 'row-top', style: { marginTop: '8px', marginBottom: '0' } })
    const 左列 = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } })
    左列.appendChild(
      ui.el('input', {
        class: 'input',
        style: { width: '200px' },
        list: 'wx-chat-names',
        value: b.聊天 || '',
        placeholder: '微信聊天名',
        onInput: (e) => {
          const 值 = e && e.target ? e.target.value : ''
          改绑定((列表) => 列表.map((x, j) => (j === i ? { ...(x || {}), 聊天: 值 } : x)))
        },
      }),
    )
    左列.appendChild(
      ui.el(
        'span',
        { class: 好 ? 'ok-text' : 'field-hint' },
        好
          ? `已接上：${好.会话标题 || String(b.会话 || '').slice(-8)}${好.人设名 ? ` · 人设:${好.人设名}` : ''}${好.活着 ? '' : '（那间现在没开）'}`
          : b.聊天 && b.会话
            ? '还没保存 —— 点顶栏「保存设置」'
            : '还差聊天名 / 会话',
      ),
    )
    行.appendChild(左列)
    行.appendChild(ui.el('span', { class: 'dim', style: { paddingTop: '5px' } }, '→'))
    行.appendChild(
      会话下拉(会话们, b.会话, (v) => {
        改绑定((列表) => 列表.map((x, j) => (j === i ? { ...(x || {}), 会话: v } : x)))
      }, false),
    )
    行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 忙 || !可换新,
          title: 可换新
            ? (换新清空 ? `为「${b.聊天}」换纯新会话（不带旧对话）` : `为「${b.聊天}」换新会话（保留交接记忆）`)
            : '先点顶栏「保存设置」后再换新',
          onClick: () => {
            void store.rotateSession(b.聊天)
          },
        },
        '换新',
      ),
    )
    if (人设们.length) {
      const 行选 = 人设们
      const 当前选 = view.rowPersona[b.聊天] || (好 && 好.人设Id) || (行选[0] && 行选[0].id) || ''
      const 人设组 = ui.el('div', { style: { display: 'flex', gap: '4px', alignItems: 'center' } })
      人设组.appendChild(
        ui.el(
          'select',
          {
            class: 'input',
            style: { width: '112px' },
            value: 当前选,
            onChange: (e) => {
              const v = e && e.target ? e.target.value : ''
              view.rowPersona[b.聊天] = v
            },
          },
          行选.filter((p) => p && p.id).map((p) => ui.el('option', { key: p.id, value: p.id }, p.name || p.id)),
        ),
      )
      人设组.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            disabled: 忙 || 脏 || !可换新,
            title: 脏 ? '请先保存设置后再切人设' : `将「${b.聊天}」切到所选人设工作区`,
            onClick: () => {
              const targetPid = view.rowPersona[b.聊天] || (好 && 好.人设Id) || (行选[0] && 行选[0].id) || ''
              if (targetPid) void store.switchPersona({ personaId: targetPid, chat: b.聊天 })
            },
          },
          '切人设',
        ),
      )
      行.appendChild(人设组)
    }
    行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          onClick: () => {
            改绑定((列表) => 列表.filter((_, j) => j !== i))
            if (typeof ctx.refresh === 'function') ctx.refresh()
          },
        },
        '删',
      ),
    )
    路由卡.appendChild(行)
  }
  路由卡.appendChild(
    ui.el(
      'div',
      { class: 'field-hint' },
      '微信里也可直接发 /新会话 或 /换房 原地换新（仅主人有效，默认保留交接记忆；加「清空」纯新开，加「全部」一键全换）。',
    ),
  )
  const 添加行 = ui.el('div', { class: 'row', style: { marginTop: '10px' } })
  添加行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        onClick: () => {
          改绑定((列表) => 列表.concat([{ 聊天: '', 会话: store.getConfig().默认会话 || '' }]))
          if (typeof ctx.refresh === 'function') ctx.refresh()
        },
      },
      '＋ 加一条绑定',
    ),
  )
  添加行.appendChild(ui.el('span', { class: 'dim' }, '增删后记得点顶栏「保存设置」生效'))
  路由卡.appendChild(添加行)

  if (最近聊天.length) {
    const 最近块 = ui.el('div', { style: { marginTop: '10px' } })
    最近块.appendChild(ui.el('div', { class: 'field-hint' }, '最近来找过的（点一下绑到默认会话，✓ 的再点一下解绑）：'))
    const 最近行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '5px' } })
    for (const x of 最近聊天.slice(0, 12)) {
      if (!x || !x.名) continue
      const 已有 = 绑定.some((b) => b && b.聊天 === x.名)
      最近行.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            style: { opacity: 已有 ? '0.58' : '1' },
            title: `${x.类型 || ''}${x.id ? ' · ' + x.id : ''}`,
            onClick: () => {
              改绑定((列表) => {
                const 已绑 = 列表.some((b) => b && b.聊天 === x.名)
                return 列表
                  .filter((b) => b && b.聊天 !== x.名)
                  .concat(已绑 ? [] : [{ 聊天: x.名, 会话: store.getConfig().默认会话 || '' }])
              })
              if (typeof ctx.refresh === 'function') ctx.refresh()
            },
          },
          (已有 ? '✓ ' : '＋ ') + x.名,
        ),
      )
    }
    最近块.appendChild(最近行)
    路由卡.appendChild(最近块)
  } else {
    路由卡.appendChild(
      ui.el('div', { class: 'field-hint', style: { marginTop: '10px' } }, '（等桥接跑起来、有人来找过之后，这里会列出最近聊天名字，直接点就行）'),
    )
  }
  根.appendChild(路由卡)

  // ---------- 3. 宽屏 4 列健康仪表盘 ----------
  const 健康卡 = ui.el('div', { class: 'card' })
  const 健康头 = ui.el('div', { class: 'row', style: { marginBottom: '4px' } })
  健康头.appendChild(ui.el('div', { class: 'card-title', style: { margin: '0' } }, '健康仪表盘'))
  健康头.appendChild(
    ui.el(
      'span',
      { class: 桥.运行中 ? 'ok-text' : 'dim', 'data-ref': 'health-status' },
      桥.运行中 ? '● 桥接在跑' : '○ 桥接没跑',
    ),
  )
  健康头.appendChild(
    ui.el(
      'span',
      { class: 'dim', style: { marginLeft: 'auto' }, 'data-ref': 'health-report' },
      健康.上报新鲜
        ? `桥接上报于 ${n0(健康.上报距秒)} 秒前`
        : 桥.运行中 ? '桥接还没上报健康快照（旧版桥接）' : '启动桥接后这里会实时更新',
    ),
  )
  健康卡.appendChild(健康头)
  const 健康区 = ui.el('div', { 'data-ref': 'health-body' })
  填充健康区(健康区, 态, 配置, ctx)
  健康卡.appendChild(健康区)
  根.appendChild(健康卡)

  // ---------- 4. Token 用量看板（可折叠） ----------
  const Token数据 = 计算Token数据(态)
  const Token卡 = ui.CollapsibleCard({
    title: 'Token 用量看板',
    statusNode: ui.el('span', { class: 'ok-text', 'data-ref': 'token-summary' }, Token摘要文字(Token数据)),
    open: view.showToken,
    onToggle: (next) => {
      view.showToken = Boolean(next)
      if (typeof ctx.refresh === 'function') ctx.refresh()
    },
    children: ui.el('div', { 'data-ref': 'token-body' }, 构建Token主体(Token数据, ctx)),
  })
  根.appendChild(Token卡)

  // ---------- 5. 能力体检（可折叠 + 一键生成 AGENTS.md） ----------
  const 体检 = 态.能力体检 && typeof 态.能力体检 === 'object' ? 态.能力体检 : {}
  const 体检项们 = Array.isArray(体检.items) ? 体检.items : []
  const 就绪数Raw = Number(体检.readyCount)
  const 就绪 = Number.isFinite(就绪数Raw) ? 就绪数Raw : 0
  const 总数Raw = Number(体检.totalCount)
  const 总数 = Number.isFinite(总数Raw) && 总数Raw > 0 ? 总数Raw : 体检项们.length
  const 体检卡 = ui.CollapsibleCard({
    title: '新手上手 & 能力体检',
    statusNode: ui.el(
      'span',
      { class: 就绪 >= 总数 && 总数 > 0 ? 'ok-text' : 'dim', 'data-ref': 'cap-status' },
      `${就绪} / ${总数} 项就绪`,
    ),
    open: view.showCheck,
    onToggle: (next) => {
      view.showCheck = Boolean(next)
      if (typeof ctx.refresh === 'function') ctx.refresh()
    },
    children: ui.el('div', { 'data-ref': 'cap-body' }, 构建能力体检主体(体检, 就绪, 总数, ctx)),
  })
  根.appendChild(体检卡)

  container.appendChild(根)
}

export function refreshStatusWidgets(container, ctx) {
  if (!container || typeof container.querySelector !== 'function') return
  const s = store.getState()
  const 态 = s.data || {}
  const 配置 = 态.配置 || {}
  const 健康 = 态.健康 || {}
  const 桥 = 态.桥接 || {}

  const 健康区 = container.querySelector('[data-ref="health-body"]')
  if (健康区) 填充健康区(健康区, 态, 配置, ctx)

  const 健康状态 = container.querySelector('[data-ref="health-status"]')
  if (健康状态) {
    健康状态.textContent = 桥.运行中 ? '● 桥接在跑' : '○ 桥接没跑'
    健康状态.className = 桥.运行中 ? 'ok-text' : 'dim'
  }
  const 健康上报 = container.querySelector('[data-ref="health-report"]')
  if (健康上报) {
    健康上报.textContent = 健康.上报新鲜
      ? `桥接上报于 ${n0(健康.上报距秒)} 秒前`
      : 桥.运行中 ? '桥接还没上报健康快照（旧版桥接）' : '启动桥接后这里会实时更新'
  }

  const Token数据 = 计算Token数据(态)
  const Token摘要 = container.querySelector('[data-ref="token-summary"]')
  if (Token摘要) Token摘要.textContent = Token摘要文字(Token数据)
  const Token主体 = container.querySelector('[data-ref="token-body"]')
  if (Token主体) Token主体.replaceChildren(...构建Token主体(Token数据, ctx))

  const 体检 = 态.能力体检 && typeof 态.能力体检 === 'object' ? 态.能力体检 : {}
  const 体检项们 = Array.isArray(体检.items) ? 体检.items : []
  const 就绪数Raw = Number(体检.readyCount)
  const 就绪 = Number.isFinite(就绪数Raw) ? 就绪数Raw : 0
  const 总数Raw = Number(体检.totalCount)
  const 总数 = Number.isFinite(总数Raw) && 总数Raw > 0 ? 总数Raw : 体检项们.length
  const 体检状态 = container.querySelector('[data-ref="cap-status"]')
  if (体检状态) {
    体检状态.textContent = `${就绪} / ${总数} 项就绪`
    体检状态.className = 就绪 >= 总数 && 总数 > 0 ? 'ok-text' : 'dim'
  }
  const 体检主体 = container.querySelector('[data-ref="cap-body"]')
  if (体检主体) 体检主体.replaceChildren(...构建能力体检主体(体检, 就绪, 总数, ctx))
}

export default { renderPage, refreshStatusWidgets }
