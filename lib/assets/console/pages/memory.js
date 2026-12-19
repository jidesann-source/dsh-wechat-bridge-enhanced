// lib/assets/console/pages/memory.js — 记忆与档案页面模块
// 顶部二级切换：群友人物卡（宽屏双栏）/ 群聊日记与大事件。
// 所有动态文本统一走 ui.el / textContent，绝不拼接动态 HTML。

import * as ui from '../ui.js'
import * as store from '../store.js'

const view = {
  search: '',
  bucket: '',
  selectedWxid: '',
  editCard: null,
  digestRequested: false,
}

function n0(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function 记忆桶与有效桶(态) {
  const 桶列表 =
    Array.isArray(态 && 态.人设记忆桶) && 态.人设记忆桶.length
      ? 态.人设记忆桶
      : [{ id: '', label: '默认共享桶', count: Object.keys((态 && 态.人物卡) || {}).length }]
  const 有效 = 桶列表.some((b) => b && b.id === view.bucket) ? view.bucket : ''
  return { 桶列表, 有效 }
}

function 取人物卡列(态, 有效桶) {
  const 分桶卡表 = 态 && 态.分桶人物卡 && typeof 态.分桶人物卡 === 'object' ? 态.分桶人物卡 : null
  const 卡表 =
    分桶卡表 && 分桶卡表[有效桶]
      ? 分桶卡表[有效桶]
      : (态 && 态.人物卡 && typeof 态.人物卡 === 'object' ? 态.人物卡 : {})
  return Object.entries(卡表)
    .map(([wxid, p]) => ({ wxid, ...(p && typeof p === 'object' ? p : {}) }))
    .sort((a, b) => n0(b.count) - n0(a.count))
}

function 过滤人物卡列(卡列, 关键词) {
  const 关键 = String(关键词 || '').trim().toLowerCase()
  if (!关键) return 卡列
  return 卡列.filter((p) => {
    const 字段 = [
      p.name,
      p.nickname,
      p.wxid,
      p.bio,
      p.note,
      ...(Array.isArray(p.nicknames) ? p.nicknames : []),
      ...(Array.isArray(p.tags) ? p.tags : []),
      ...(Array.isArray(p.aliases) ? p.aliases : []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return 字段.includes(关键)
  })
}

function 人物情绪态(p) {
  if (p && p.effectiveMood && typeof p.effectiveMood === 'object') return p.effectiveMood
  const m = String((p && p.mood) || 'normal').trim().toLowerCase()
  const familiar = n0(p && p.count) >= 15
  if (m === 'cold') {
    return { mood: 'cold', label: '冷处理', color: '#dc3545', reason: String((p && p.moodReason) || '') }
  }
  if (m === 'annoyed') {
    return { mood: 'annoyed', label: '闹别扭', color: '#fd7e14', reason: String((p && p.moodReason) || '') }
  }
  return {
    mood: 'normal',
    label: familiar ? '群里熟人' : '普通群友',
    color: familiar ? '#0d6efd' : '#6c757d',
    reason: '',
  }
}

function 查人物屏蔽规则(配置, wxid, name) {
  const 规则们 = Array.isArray(配置.屏蔽规则) ? 配置.屏蔽规则 : []
  const w = String(wxid || '').trim().toLowerCase()
  const n = String(name || '').trim().toLowerCase()
  return (
    规则们.find((r) => {
      if (!r || r.type !== 'user' || (r.chat || '*') !== '*') return false
      const t = String(r.target || '').trim().toLowerCase()
      return Boolean((w && t === w) || (n && t === n))
    }) || null
  )
}

function 查人物AI标记(配置, wxid, name) {
  const 账号列 = Array.isArray(配置.AI乒乓账号) ? 配置.AI乒乓账号 : []
  const w = String(wxid || '').trim().toLowerCase()
  const n = String(name || '').trim().toLowerCase()
  if (!w && !n) return false
  return 账号列.some((x) => {
    const v = String(x || '').trim().toLowerCase()
    return Boolean(v) && Boolean((w && v === w) || (n && v === n))
  })
}

function 设人物快捷屏蔽(p, mode, ctx) {
  if (!p) return
  const 当前配置 = store.getConfig()
  const 原规则 = Array.isArray(当前配置.屏蔽规则) ? 当前配置.屏蔽规则 : []
  const wxid = String(p.wxid || '').trim()
  const name = String(p.name || '').trim()
  const target = wxid || name
  if (!target) return
  const wLow = wxid.toLowerCase()
  const nLow = name.toLowerCase()
  const 去旧 = 原规则.filter((r) => {
    if (!r || r.type !== 'user' || (r.chat || '*') !== '*') return true
    const t = String(r.target || '').trim().toLowerCase()
    return !(wLow && t === wLow) && !(nLow && t === nLow)
  })
  if (!mode) {
    store.markDirty({ 屏蔽规则: 去旧 })
    store.setMessage(`已解除「${name || target}」的屏蔽规则（点顶栏「保存设置」生效）`, 'info')
    if (typeof ctx.refresh === 'function') ctx.refresh()
    return
  }
  const 新条目 = {
    type: 'user',
    target,
    chat: '*',
    mode,
    ...(name && name !== target ? { label: name } : {}),
  }
  store.markDirty({ 屏蔽规则: 去旧.concat([新条目]) })
  store.setMessage(`已将「${name || target}」加入${mode === 'diary_only' ? '只记不接' : '彻底屏蔽'}（按 wxid 锁定，点顶栏「保存设置」生效）`, 'info')
  if (typeof ctx.refresh === 'function') ctx.refresh()
}

function 切换人物AI号(p, ctx) {
  if (!p) return
  const 当前配置 = store.getConfig()
  const 原账号 = Array.isArray(当前配置.AI乒乓账号) ? 当前配置.AI乒乓账号 : []
  const wxid = String(p.wxid || '').trim()
  const name = String(p.name || '').trim()
  const target = wxid || name
  if (!target) return
  const wLow = wxid.toLowerCase()
  const nLow = name.toLowerCase()
  const 已标 = 查人物AI标记(当前配置, wxid, name)
  const 去旧 = 原账号.filter((x) => {
    const v = String(x || '').trim().toLowerCase()
    return Boolean(v) && !(wLow && v === wLow) && !(nLow && v === nLow)
  })
  if (已标) {
    store.markDirty({ AI乒乓账号: 去旧 })
    store.setMessage(`已取消「${name || target}」的 AI 号标记（点顶栏「保存设置」生效）`, 'info')
  } else {
    store.markDirty({ AI乒乓账号: 去旧.concat([target]) })
    store.setMessage(`已将「${name || target}」标为 AI 号（不拉黑，仅防纯 AI 无限互飙；点顶栏「保存设置」生效）`, 'info')
  }
  if (typeof ctx.refresh === 'function') ctx.refresh()
}

function 填充人物列表(listBox, 滤卡, 卡列, ctx) {
  if (!listBox) return
  if (!滤卡.length) {
    listBox.replaceChildren(
      ui.el(
        'div',
        { class: 'dim' },
        卡列.length === 0
          ? '还没有记录到群友人物卡；群聊开启后会自动累计发言并异步提炼标签。'
          : '没有匹配搜索条件的人物卡。',
      ),
    )
    return
  }
  const 列表 = ui.el('div', { class: 'list-panel' })
  for (const p of 滤卡) {
    const 激活 = view.selectedWxid === p.wxid
    const 曾用 = Array.isArray(p.aliases) && p.aliases.length ? `（原名：${p.aliases.join(' / ')}）` : ''
    const 情绪 = 人物情绪态(p)
    const 配置 = store.getConfig()
    const 人屏蔽 = 查人物屏蔽规则(配置, p.wxid, p.name)
    const 是AI号 = 查人物AI标记(配置, p.wxid, p.name)
    const 按钮 = ui.el('button', {
      type: 'button',
      class: `list-item${激活 ? ' active' : ''}`,
      onClick: () => {
        view.selectedWxid = p.wxid
        view.editCard = null
        if (typeof ctx.refresh === 'function') ctx.refresh()
      },
    })
    按钮.appendChild(
      ui.el(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } },
        ui.el('span', { class: 'list-item-title' }, p.name || p.wxid),
        人屏蔽 ? ui.el('span', { class: `badge ${人屏蔽.mode === 'diary_only' ? 'warn' : 'err'}` }, 人屏蔽.mode === 'diary_only' ? '🔇 只记不接' : '🚫 已屏蔽') : null,
        是AI号 ? ui.el('span', { class: 'badge accent' }, '🤖 AI 号') : null,
        p.nickname ? ui.el('span', { class: 'badge accent' }, `${p.nicknameLocked ? '称呼' : '外号'}：${p.nickname}${p.nicknameLocked ? ' 🔒' : p.nicknameSource === 'ai' ? ' (自起)' : ''}`) : null,
        ui.el('span', { class: 'badge' }, 情绪.mood === 'cold' ? '🧊 冷处理' : 情绪.mood === 'annoyed' ? '😤 闹别扭' : 情绪.label),
      ),
    )
    按钮.appendChild(
      ui.el(
        'span',
        { class: 'list-item-sub' },
        `${p.count != null ? `发言 ${n0(p.count)} 次 · ` : ''}${p.wxid}${曾用}`,
      ),
    )
    if (Array.isArray(p.tags) && p.tags.length) {
      按钮.appendChild(ui.el('span', { class: 'list-item-sub' }, p.tags.join('、')))
    }
    列表.appendChild(按钮)
  }
  listBox.replaceChildren(列表)
}

function 构建人物详情(容器, p, 卡列, 有效桶, ctx) {
  if (!p) {
    容器.replaceChildren(ui.el('div', { class: 'empty-state' }, '从左侧选择一位群友，查看详情、重提炼、屏蔽或标记 AI 号。'))
    return
  }
  const 配置 = store.getConfig()
  const 情绪 = 人物情绪态(p)
  const 人屏蔽 = 查人物屏蔽规则(配置, p.wxid, p.name)
  const 是AI号 = 查人物AI标记(配置, p.wxid, p.name)
  const 忙 = Boolean(store.getState().busy)
  const 提炼中 = store.getState().summarizingWxid === p.wxid
  const 正在编辑 = view.editCard && view.editCard.wxid === p.wxid

  const 盒 = ui.el('div', null)
  // 标题与徽章
  盒.appendChild(
    ui.el(
      'div',
      { class: 'card-title' },
      ui.el('span', null, p.name || p.wxid),
      人屏蔽
        ? ui.el(
            'span',
            { class: `badge ${人屏蔽.mode === 'diary_only' ? 'warn' : 'err'}` },
            人屏蔽.mode === 'diary_only' ? '🔇 只记不接' : '🚫 已屏蔽',
          )
        : null,
      是AI号
        ? ui.el(
            'span',
            { class: 'badge accent', title: '已加入 AI 乒乓防线（不拉黑，真人顶号与群友同聊零影响；仅限纯 AI 互飙 2 轮停火）' },
            '🤖 AI 号',
          )
        : null,
      p.nickname
        ? ui.el(
            'span',
            {
              class: 'badge accent',
              title: p.nicknameLocked
                ? '首选称呼已锁定（仅主人可改）'
                : p.nicknameSource === 'ai'
                  ? 'AI 自起外号（觉着不合适会自己换）'
                  : '日常外号',
            },
            `${p.nicknameLocked ? '称呼' : '外号'}：${p.nickname}${p.nicknameLocked ? ' 🔒' : p.nicknameSource === 'ai' ? ' (自起)' : ''}`,
          )
        : null,
      ui.el(
        'span',
        {
          class: 'badge',
          style: { color: 情绪.color, borderColor: 情绪.color },
        },
        情绪.mood === 'cold' ? '🧊 冷处理' : 情绪.mood === 'annoyed' ? '😤 闹别扭' : 情绪.label,
      ),
    ),
  )
  盒.appendChild(
    ui.el('div', { class: 'dim', style: { marginBottom: '8px' } }, `发言 ${n0(p.count)} 次 · ${p.wxid}`),
  )

  if (正在编辑) {
    const e = view.editCard
    const 改编辑卡 = (补丁) => {
      if (view.editCard) view.editCard = { ...view.editCard, ...补丁 }
    }
    const 昵称行 = ui.el('div', { class: 'row' })
    昵称行.appendChild(
      ui.el('input', {
        class: 'input',
        style: { flex: '1 1 220px' },
        value: e.nickname || '',
        placeholder: '首选称呼（可选，1~12 字；留空即清空）',
        onInput: (ev) => 改编辑卡({ nickname: ev && ev.target ? ev.target.value : '' }),
      }),
    )
    昵称行.appendChild(
      ui.el(
        'label',
        {
          class: 'dim',
          style: { display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap', cursor: 'pointer' },
          title: '锁定后，群聊里或自动提炼都不会覆盖首选称呼（仍可往别名池记新梗）',
        },
        ui.el('input', {
          type: 'checkbox',
          checked: Boolean(e.nicknameLocked),
          onChange: (ev) => 改编辑卡({ nicknameLocked: Boolean(ev && ev.target ? ev.target.checked : false) }),
        }),
        '🔒 锁定称呼',
      ),
    )
    盒.appendChild(昵称行)
    盒.appendChild(
      ui.el('input', {
        class: 'input',
        style: { marginBottom: '8px' },
        value: e.nicknamesStr || '',
        placeholder: '额外外号 / 别名池（逗号分隔，最多 5 个，如：九一法师，巴马时光；全部参与真 @ 解析）',
        onInput: (ev) => 改编辑卡({ nicknamesStr: ev && ev.target ? ev.target.value : '' }),
      }),
    )
    盒.appendChild(
      ui.el('input', {
        class: 'input',
        style: { marginBottom: '8px' },
        value: e.tagsStr || '',
        placeholder: '标签（用逗号分隔，例如：猫系傲娇，嘴硬心软）',
        onInput: (ev) => 改编辑卡({ tagsStr: ev && ev.target ? ev.target.value : '' }),
      }),
    )
    盒.appendChild(
      ui.el('input', {
        class: 'input',
        style: { marginBottom: '8px' },
        value: e.bio || '',
        placeholder: '长期背景（可选，如所在城市、职业、家庭情况等，不会被近期闲聊洗掉）',
        onInput: (ev) => 改编辑卡({ bio: ev && ev.target ? ev.target.value : '' }),
      }),
    )
    盒.appendChild(
      ui.el('input', {
        class: 'input',
        style: { marginBottom: '8px' },
        value: e.note || '',
        placeholder: '近期动态 / 常玩梗备注',
        onInput: (ev) => 改编辑卡({ note: ev && ev.target ? ev.target.value : '' }),
      }),
    )
    const 情绪行 = ui.el('div', { class: 'row' })
    情绪行.appendChild(ui.el('span', { class: 'dim' }, '情绪状态：'))
    情绪行.appendChild(
      ui.el(
        'select',
        {
          class: 'input',
          style: { width: 'min(170px, 100%)', maxWidth: '100%' },
          value: e.mood || 'normal',
          onChange: (ev) => 改编辑卡({ mood: ev && ev.target ? ev.target.value : 'normal', moodDirty: true }),
        },
        ui.el('option', { value: 'normal' }, '正常（熟人/普通）'),
        ui.el('option', { value: 'annoyed' }, '😤 闹别扭（24h自动消气）'),
        ui.el('option', { value: 'cold' }, '🧊 冷处理（未点名跳过）'),
      ),
    )
    情绪行.appendChild(
      ui.el('input', {
        class: 'input',
        style: { flex: '1 1 180px' },
        value: e.moodReason || '',
        placeholder: '记仇/冷处理原因（可选）',
        onInput: (ev) => 改编辑卡({ moodReason: ev && ev.target ? ev.target.value : '', moodDirty: true }),
      }),
    )
    盒.appendChild(情绪行)
    const 编辑按钮行 = ui.el('div', { class: 'row' })
    编辑按钮行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn primary sm',
          disabled: 忙,
          onClick: async () => {
            const 当前 = view.editCard
            if (!当前) return
            const 结果 = await store.saveProfileCard({ ...当前, bucketId: 有效桶 })
            if (结果 && 结果.ok) {
              view.editCard = null
              if (typeof ctx.refresh === 'function') ctx.refresh()
            }
          },
        },
        '保存',
      ),
    )
    编辑按钮行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          onClick: () => {
            view.editCard = null
            if (typeof ctx.refresh === 'function') ctx.refresh()
          },
        },
        '取消',
      ),
    )
    盒.appendChild(编辑按钮行)
    容器.replaceChildren(盒)
    return
  }

  // 详情展示
  const 详情 = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '10px' } })
  if (Array.isArray(p.aliases) && p.aliases.length) {
    详情.appendChild(ui.el('div', { class: 'dim' }, `原名：${p.aliases.join(' / ')}`))
  }
  if (Array.isArray(p.nicknames) && p.nicknames.length) {
    详情.appendChild(ui.el('div', { class: 'dim' }, `别名池：${p.nicknames.join('、')}`))
  }
  if (Array.isArray(p.tags) && p.tags.length) {
    详情.appendChild(
      ui.el(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
        p.tags.map((t, idx) => ui.el('span', { class: 'badge', key: `${t}-${idx}` }, t)),
      ),
    )
  } else {
    详情.appendChild(ui.el('span', { class: 'dim' }, '（暂无标签）'))
  }
  if (p.bio) 详情.appendChild(ui.el('div', { class: 'dim' }, `背景：${p.bio}`))
  if (p.note) 详情.appendChild(ui.el('div', { class: 'dim' }, `${p.bio ? '近期' : '印象'}：${p.note}`))
  const 记仇事 = Array.isArray(p.moodHistory) ? p.moodHistory.slice(0, 2) : []
  if (情绪.reason) {
    详情.appendChild(ui.el('div', { style: { color: 情绪.color, fontSize: '12px' } }, `当前记仇：${情绪.reason}`))
  } else if (记仇事.length) {
    详情.appendChild(
      ui.el(
        'div',
        { class: 'dim' },
        '情绪记录：' + 记仇事.map((ev) => `${ev && ev.level === 'cold' ? '冷处理' : ev && ev.level === 'annoyed' ? '闹别扭' : '消气'} ${ev && ev.reason ? ev.reason : ''}`.trim()).join('；'),
      ),
    )
  }
  盒.appendChild(详情)

  const 操作行 = ui.el('div', { class: 'row' })
  操作行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm primary',
        onClick: () => {
          view.editCard = {
            wxid: p.wxid,
            name: p.name || '',
            nickname: p.nickname || '',
            nicknamesStr: Array.isArray(p.nicknames) ? p.nicknames.join('，') : '',
            nicknameLocked: Boolean(p.nicknameLocked),
            tagsStr: Array.isArray(p.tags) ? p.tags.join('，') : '',
            bio: p.bio || '',
            note: p.note || '',
            mood: 情绪.mood || 'normal',
            moodReason: 情绪.reason || '',
            moodDirty: false,
          }
          if (typeof ctx.refresh === 'function') ctx.refresh()
        },
      },
      '编辑',
    ),
  )
  操作行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        disabled: 忙 || 提炼中,
        title: '用近期未总结样本立即重新提炼标签与印象',
        onClick: () => {
          void store.resummarizeProfile(p.wxid, 有效桶)
        },
      },
      提炼中 ? '提炼中…' : '重提炼',
    ),
  )
  操作行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        disabled: 忙,
        title: 是AI号 ? '从 AI 乒乓账号中移除' : '标记为同群 AI 号（不拉黑，仅防纯 AI 无限互飙）',
        onClick: () => 切换人物AI号(p, ctx),
      },
      是AI号 ? '取消 AI 号' : '标为 AI 号',
    ),
  )
  if (!人屏蔽) {
    操作行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 忙,
          title: '按 wxid 写入全群/私聊「只记不接」规则（改名也不失效）',
          onClick: () => 设人物快捷屏蔽(p, 'diary_only', ctx),
        },
        '只记不接',
      ),
    )
    操作行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm danger',
          disabled: 忙,
          title: '按 wxid 写入全群/私聊「彻底屏蔽」规则（改名也不失效）',
          onClick: () => 设人物快捷屏蔽(p, 'block', ctx),
        },
        '拉黑',
      ),
    )
  } else {
    操作行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 忙,
          title: '切换此人的屏蔽模式',
          onClick: () => 设人物快捷屏蔽(p, 人屏蔽.mode === 'diary_only' ? 'block' : 'diary_only', ctx),
        },
        人屏蔽.mode === 'diary_only' ? '改拉黑' : '改只记不接',
      ),
    )
    操作行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 忙,
          title: '从屏蔽规则中移除此人',
          onClick: () => 设人物快捷屏蔽(p, null, ctx),
        },
        '解除屏蔽',
      ),
    )
  }
  if (情绪.mood !== 'normal') {
    操作行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 忙,
          title: '清除闹别扭/冷处理状态，恢复正常聊天',
          onClick: () => {
            void store.quickCalm(p.wxid, p.name, 有效桶)
          },
        },
        '哄好消气',
      ),
    )
  }
  操作行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm danger',
        style: { marginLeft: 'auto' },
        disabled: 忙,
        onClick: async () => {
          try {
            if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
              if (!window.confirm(`确定删除「${p.name || p.wxid}」的人物卡吗？`)) return
            }
          } catch (error) {}
          const 结果 = await store.deleteProfileCard(p.wxid, 有效桶)
          if (结果 && 结果.ok) {
            if (view.selectedWxid === p.wxid) view.selectedWxid = ''
            if (view.editCard && view.editCard.wxid === p.wxid) view.editCard = null
            if (typeof ctx.refresh === 'function') ctx.refresh()
          }
        },
      },
      '删',
    ),
  )
  盒.appendChild(操作行)
  容器.replaceChildren(盒)
  void 卡列
}

export function renderPage(container, ctx) {
  const s = store.getState()
  const 态 = s.data || {}
  const 配置 = 态.配置 || {}
  const 记忆子页 = s.memorySub === 'digest' ? 'digest' : 'profiles'
  const { 桶列表, 有效 } = 记忆桶与有效桶(态)
  if (有效 !== view.bucket) {
    view.bucket = 有效
    view.selectedWxid = ''
    view.editCard = null
  }
  const 卡列 = 取人物卡列(态, 有效)
  const 忙 = Boolean(s.busy)

  const 根 = ui.el('div', null)
  const 策略开 = Boolean(s.memoryPolicyOpen)
  根.appendChild(
    ui.el(
      'div',
      { class: 'page-header', style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
      ui.el(
        'div',
        null,
        ui.el('h1', null, '记忆与档案'),
        ui.el('p', null, '内容优先：群友人物卡双栏编辑与群聊日记、大事件管理；低频策略收进右上角「⚙ 策略设置」。'),
      ),
      ui.el(
        'button',
        {
          type: 'button',
          class: `btn sm${策略开 ? ' active' : ''}`,
          'aria-expanded': 策略开 ? 'true' : 'false',
          title: '人物卡策略 / 群聊日记与自动总结策略',
          onClick: () => store.setMemoryPolicyOpen(!策略开),
        },
        `⚙ 策略设置 ${策略开 ? '▴' : '▾'}`,
      ),
    ),
  )

  // 顶部二级切换
  const 切换行 = ui.el('div', { class: 'row', style: { marginBottom: '12px' } })
  切换行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: `chip-btn${记忆子页 === 'profiles' ? ' active' : ''}`,
        onClick: () => store.setMemorySub('profiles'),
      },
      `群友人物卡 (${卡列.length})`,
    ),
  )
  切换行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: `chip-btn${记忆子页 === 'digest' ? ' active' : ''}`,
        onClick: () => store.setMemorySub('digest'),
      },
      '群聊日记与大事件',
    ),
  )
  根.appendChild(切换行)

  if (记忆子页 === 'profiles') {
    const 人物卡开 = 配置.外人人物卡 !== false
    // 策略卡（默认收起，由右上角「⚙ 策略设置」控制）
    const 策略卡 = ui.el('div', { class: 'card', 'data-card-key': 'memory-policy' })
    策略卡.appendChild(ui.el('div', { class: 'card-title' }, '人物卡策略'))
    策略卡.appendChild(
      ui.SwitchRow({
        label: '外人人物卡',
        checked: 人物卡开,
        onChange: (v) => store.markDirty({ 外人人物卡: v }),
        desc: '给非主人群友记轻量画像（昵称 / 标签 / 发言次数），绝不写进主人记忆',
      }),
    )
    策略卡.appendChild(
      ui.SwitchRow({
        label: '自动总结人物卡',
        checked: 配置.自动总结人物卡 !== false,
        onChange: (v) => store.markDirty({ 自动总结人物卡: v }),
        muted: !人物卡开,
        desc: '群友首次 3 句成卡、后续每 12 句且隔 60 分钟后台提炼长期背景、标签与近期动态（跳过 AI 号，防洗掉老记忆）',
      }),
    )
    const 清理行 = ui.FieldRow({
      label: '自动清理天数',
      muted: !人物卡开,
      desc: '天没说话的人物卡自动清掉（默认 60 天，0 = 不按天数清）',
    })
    清理行.appendChild(
      ui.el(
        'input',
        ui.intInputProps(
          配置,
          '自动清理天数',
          60,
          0,
          90,
          (v) => store.markDirty({ 自动清理天数: v }),
          { style: { width: 'min(96px, 100%)', maxWidth: '100%' } },
        ),
      ),
    )
    策略卡.appendChild(清理行)
    if (策略开) 根.appendChild(策略卡)

    // 宽屏双栏
    const 双栏 = ui.el('div', { class: 'memory-layout', 'data-card-key': 'memory-profiles' })

    // 左栏：记忆桶胶囊 + 搜索 + 全部消气 + 列表
    const 左栏 = ui.el('div', { class: 'card memory-side' })
    const 左头 = ui.el('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '8px' } })
    左头.appendChild(ui.el('span', { class: 'card-title', style: { margin: '0' } }, '群友人物卡管理'))
    左头.appendChild(
      ui.el('span', { class: 'dim', 'data-ref': 'profile-count' }, `共 ${卡列.length} 人`),
    )
    左栏.appendChild(左头)

    if (桶列表.length > 1) {
      const 桶胶囊行 = ui.el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '8px' } })
      桶胶囊行.appendChild(ui.el('span', { class: 'dim' }, '角色记忆桶：'))
      for (const b of 桶列表) {
        if (!b) continue
        const 激活 = 有效 === b.id
        桶胶囊行.appendChild(
          ui.el(
            'button',
            {
              type: 'button',
              class: `chip-btn bucket-chip${激活 ? ' active' : ''}`,
              style: { padding: '3px 10px', fontSize: '12px' },
              onClick: () => {
                view.bucket = b.id
                view.selectedWxid = ''
                view.editCard = null
                if (typeof ctx.refresh === 'function') ctx.refresh()
              },
            },
            `${b.label || b.id || '默认共享桶'} (${n0(b.count)})`,
          ),
        )
      }
      左栏.appendChild(桶胶囊行)
    }

    const 搜索行 = ui.el('div', { class: 'row', style: { marginBottom: '8px' } })
    const 搜索输入 = ui.el('input', {
      class: 'input',
      style: { flex: '1', minWidth: 'min(120px, 100%)', maxWidth: '100%' },
      value: view.search,
      placeholder: '搜索昵称 / 外号 / 标签 / 印象…',
      onInput: (ev) => {
        view.search = ev && ev.target ? ev.target.value : ''
        const 滤卡 = 过滤人物卡列(卡列, view.search)
        const 列表盒 = container.querySelector('[data-ref="profile-list"]')
        填充人物列表(列表盒, 滤卡, 卡列, ctx)
        const 计数 = container.querySelector('[data-ref="profile-count"]')
        if (计数) 计数.textContent = `共 ${过滤人物卡列(卡列, '').length} 人 · 匹配 ${滤卡.length}`
      },
    })
    搜索行.appendChild(搜索输入)
    搜索行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 忙,
          title: '清空全部群友的记仇/冷处理状态（保留人物卡标签与外号）',
          onClick: () => {
            void store.clearAllMood(有效)
          },
        },
        '全部消气',
      ),
    )
    左栏.appendChild(搜索行)

    const 列表盒 = ui.el('div', { 'data-ref': 'profile-list' })
    填充人物列表(列表盒, 过滤人物卡列(卡列, view.search), 卡列, ctx)
    左栏.appendChild(列表盒)
    双栏.appendChild(左栏)

    // 右栏：人物卡详情编辑 / 重提炼 / 删除 / 屏蔽 / AI 标记
    const 右栏 = ui.el('div', { class: 'card', 'data-ref': 'profile-detail' })
    const 选中卡 = 卡列.find((p) => p.wxid === view.selectedWxid) || null
    构建人物详情(右栏, 选中卡, 卡列, 有效, ctx)
    双栏.appendChild(右栏)
    根.appendChild(双栏)
  } else {
    // 日记与大事件首次进入自动拉取
    if (!s.digests && !s.digestsBusy && !view.digestRequested) {
      view.digestRequested = true
      void store.fetchDigests()
    }

    const 日记开 = 配置.日记 !== false
    const 每日总结开 = 配置.每日大事件总结 !== false
    const 数据 = s.digests && typeof s.digests === 'object' ? s.digests : {}
    const 状态 = 数据.state && typeof 数据.state === 'object' ? 数据.state : {}
    const 群们 = Array.isArray(数据.groups) ? 数据.groups : []
    const 最后时间 = Number(状态.lastRunAt)
    const 最后 = Number.isFinite(最后时间) && 最后时间 > 0
      ? new Date(最后时间).toLocaleString('zh-CN', { hour12: false })
      : '还没跑过'
    const 总结时间原值 = 配置.大事件总结时间 == null ? '' : String(配置.大事件总结时间)
    const 总结时间合法 = !总结时间原值.trim() || ui.isValidHHMM(总结时间原值)

    // 策略卡（默认收起，由右上角「⚙ 策略设置」控制）
    const 日记策略卡 = ui.el('div', { class: 'card', 'data-card-key': 'memory-policy' })
    日记策略卡.appendChild(ui.el('div', { class: 'card-title' }, '群聊日记与自动总结策略'))
    日记策略卡.appendChild(
      ui.SwitchRow({
        label: '群聊日记',
        checked: 日记开,
        onChange: (v) => store.markDirty({ 日记: v }),
        desc: '把群里的对话按天写成 markdown（不点名的也记）',
      }),
    )
    const 日记目录行 = ui.FieldRow({ label: '日记目录', muted: !日记开 })
    日记目录行.appendChild(
      ui.el('input', {
        class: 'input',
        style: { width: 'min(380px, 100%)', maxWidth: '100%' },
        value: 配置.日记目录 || '',
        placeholder: '留空 = ~/.dsh/wechat-diary',
        onInput: (ev) => {
          const 值 = ev && ev.target ? ev.target.value : ''
          store.markDirty({ 日记目录: 值 })
        },
      }),
    )
    日记策略卡.appendChild(日记目录行)
    日记策略卡.appendChild(ui.el('div', { class: 'divider' }))
    日记策略卡.appendChild(
      ui.SwitchRow({
        label: '每日大事件总结',
        checked: 每日总结开,
        onChange: (v) => store.markDirty({ 每日大事件总结: v }),
        desc: '每天到点把群日记提炼成 3~6 条群聊精华，写入 memory/groups；默认开启',
      }),
    )
    if (每日总结开) {
      const 时间行 = ui.FieldRow({
        label: '大事件总结时间',
        desc: '本地时间 HH:MM（默认 23:50）',
      })
      const 时间控件 = ui.el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } })
      const 错误提示 = ui.el(
        'span',
        { class: 'err-text', style: { display: 总结时间合法 ? 'none' : 'inline' } },
        '格式不对，请填 HH:MM（00:00~23:59）',
      )
      const 时间输入 = ui.el('input', {
        class: 'input',
        style: {
          width: 'min(100px, 100%)',
          maxWidth: '100%',
          ...(总结时间合法 ? {} : { borderColor: 'var(--err)' }),
        },
        type: 'text',
        inputMode: 'numeric',
        placeholder: 'HH:MM（默认 23:50）',
        value: 总结时间原值,
        onInput: (ev) => {
          const 值 = ev && ev.target ? ev.target.value : ''
          store.markDirty({ 大事件总结时间: 值 })
          const 合法 = !值.trim() || ui.isValidHHMM(值)
          错误提示.style.display = 合法 ? 'none' : 'inline'
          if (ev && ev.target) ev.target.style.borderColor = 合法 ? '' : 'var(--err)'
        },
        onBlur: (ev) => {
          const 目标 = ev && ev.target ? ev.target : null
          const 原值 = 目标 ? String(目标.value || '') : ''
          const 归一 = ui.normalizeHHMM(原值)
          if (目标 && 归一 !== 原值) {
            目标.value = 归一
            store.markDirty({ 大事件总结时间: 归一 })
          }
          const 合法 = !归一.trim() || ui.isValidHHMM(归一)
          错误提示.style.display = 合法 ? 'none' : 'inline'
          if (目标) 目标.style.borderColor = 合法 ? '' : 'var(--err)'
        },
      })
      时间控件.appendChild(时间输入)
      时间控件.appendChild(错误提示)
      时间行.appendChild(时间控件)
      日记策略卡.appendChild(时间行)
      日记策略卡.appendChild(
        ui.SwitchRow({
          label: '大事件日报私聊主人',
          checked: 配置.大事件日报私聊主人 === true,
          onChange: (v) => store.markDirty({ 大事件日报私聊主人: v }),
          desc: '默认关闭；仅每日自动总结、总开关开启且非试运行时私聊发简报。手动整理和补检永远不发',
        }),
      )
    }
    if (策略开) 根.appendChild(日记策略卡)

    const 大事件忙 = Boolean(s.digestsBusy)
    // 大事件手动整理与查看
    const 记忆库卡 = ui.el('div', { class: 'card', 'data-card-key': 'memory-digest' })
    const 库头 = ui.el('div', { class: 'row', style: { alignItems: 'center', marginBottom: '4px' } })
    库头.appendChild(ui.el('span', { class: 'card-title', style: { margin: '0' } }, '群聊大事件记忆库'))
    库头.appendChild(
      ui.el(
        'span',
        { class: 'dim', 'data-ref': 'digest-last-run' },
        `上次运行：${最后}${状态.lastSource ? `（${状态.lastSource}）` : ''}`,
      ),
    )
    if (状态.lastError) {
      库头.appendChild(ui.el('span', { class: 'err-text' }, `最近错误：${状态.lastError}`))
    }
    记忆库卡.appendChild(库头)
    记忆库卡.appendChild(
      ui.el(
        'div',
        { class: 'dim', style: { marginTop: '4px' } },
        '每天把群日记提炼成 3~6 条精华，按群写入 memory/groups；历史残句会自动清理。手动整理只写本地记忆，绝不私聊发微信。',
      ),
    )
    const 整理行 = ui.el('div', { class: 'row', style: { marginTop: '10px', marginBottom: '0' } })
    整理行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn primary',
          disabled: 大事件忙,
          onClick: () => {
            void store.runDigests()
          },
        },
        大事件忙 ? '整理中…' : '立即整理最近 5 天',
      ),
    )
    整理行.appendChild(
      ui.el(
        'label',
        { class: 'dim', style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
        ui.el('input', {
          type: 'checkbox',
          checked: Boolean(s.digestForce),
          onChange: (ev) => store.setDigestForce(Boolean(ev && ev.target ? ev.target.checked : false)),
        }),
        '强制重整（忽略已有记忆和源文件未变）',
      ),
    )
    整理行.appendChild(
      ui.el(
        'button',
        {
          type: 'button',
          class: 'btn sm',
          disabled: 大事件忙,
          onClick: () => {
            view.digestRequested = true
            void store.refreshDigests()
          },
        },
        '刷新',
      ),
    )
    if (s.digestsMessage) {
      整理行.appendChild(ui.el('span', { class: 'dim', 'data-ref': 'digest-message' }, s.digestsMessage))
    }
    记忆库卡.appendChild(整理行)
    根.appendChild(记忆库卡)

    if (群们.length === 0) {
      根.appendChild(
        ui.el(
          'div',
          { class: 'card' },
          ui.el('span', { class: 'dim' }, '还没有群聊大事件记忆；等日记积累后到点自动整理，或点上面的「立即整理」。'),
        ),
      )
    } else {
      for (const g of 群们) {
        if (!g) continue
        const 群卡 = ui.el('div', { class: 'card' })
        const 群头 = ui.el('div', { class: 'row', style: { alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '4px' } })
        群头.appendChild(ui.el('span', { class: 'card-title', style: { margin: '0' } }, g.name || ''))
        const 更新时间数 = Number(g.updatedAt)
        if (Number.isFinite(更新时间数) && 更新时间数 > 0) {
          群头.appendChild(ui.el('span', { class: 'dim' }, `更新于 ${new Date(更新时间数).toLocaleString('zh-CN', { hour12: false })}`))
        }
        群卡.appendChild(群头)
        const 段们 = (Array.isArray(g.sections) ? [...g.sections] : []).sort((a, b) =>
          String((b && b.date) || '').localeCompare(String((a && a.date) || '')),
        )
        if (段们.length === 0) {
          群卡.appendChild(ui.el('div', { class: 'dim', style: { marginTop: '6px' } }, '暂无有效要点'))
        } else {
          for (const 段 of 段们) {
            if (!段) continue
            const 段盒 = ui.el('div', {
              style: {
                marginTop: '8px',
                paddingTop: '6px',
                borderTop: '1px dashed var(--border)',
              },
            })
            const 段头 = ui.el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } })
            段头.appendChild(ui.el('strong', { style: { fontSize: '12.5px' } }, 段.date || ''))
            段头.appendChild(
              ui.el(
                'button',
                {
                  type: 'button',
                  class: 'btn sm',
                  style: { padding: '1px 7px', fontSize: '11.5px' },
                  disabled: 大事件忙,
                  onClick: () => {
                    void store.runDigests({ force: true, days: 7, date: 段.date, group: g.name })
                  },
                },
                '重整当天',
              ),
            )
            段头.appendChild(
              ui.el(
                'button',
                {
                  type: 'button',
                  class: 'btn sm danger',
                  style: { padding: '1px 7px', fontSize: '11.5px' },
                  disabled: 大事件忙,
                  onClick: () => {
                    void store.deleteDigestDate(g.name, 段.date, g.fileKey || '')
                  },
                },
                '删除',
              ),
            )
            段盒.appendChild(段头)
            const 要点们 = Array.isArray(段.items) ? 段.items : []
            const ul = ui.el('ul', { style: { margin: '4px 0 0', paddingLeft: '20px', lineHeight: '1.7' } })
            for (let i = 0; i < 要点们.length; i += 1) {
              ul.appendChild(
                ui.el(
                  'li',
                  { style: { fontSize: '12.5px' } },
                  String(要点们[i] == null ? '' : 要点们[i]).replace(/^-\s*/, ''),
                ),
              )
            }
            段盒.appendChild(ul)
            群卡.appendChild(段盒)
          }
        }
        根.appendChild(群卡)
      }
    }
  }

  container.appendChild(根)
}

export function refreshStatusWidgets(container, ctx) {
  if (!container || typeof container.querySelector !== 'function') return
  const s = store.getState()
  const 态 = s.data || {}
  const 配置 = 态.配置 || {}
  const { 有效 } = 记忆桶与有效桶(态)
  const 卡列 = 取人物卡列(态, 有效)
  const 计数 = container.querySelector('[data-ref="profile-count"]')
  if (计数) 计数.textContent = `共 ${卡列.length} 人`

  const 数据 = s.digests && typeof s.digests === 'object' ? s.digests : {}
  const 状态 = 数据.state && typeof 数据.state === 'object' ? 数据.state : {}
  const 最后时间 = Number(状态.lastRunAt)
  const 最后 = Number.isFinite(最后时间) && 最后时间 > 0
    ? new Date(最后时间).toLocaleString('zh-CN', { hour12: false })
    : '还没跑过'
  const 上次 = container.querySelector('[data-ref="digest-last-run"]')
  if (上次) 上次.textContent = `上次运行：${最后}${状态.lastSource ? `（${状态.lastSource}）` : ''}`
  const 消息 = container.querySelector('[data-ref="digest-message"]')
  if (消息) 消息.textContent = s.digestsMessage || ''
  void 配置
  void ctx
}

export default { renderPage, refreshStatusWidgets }
