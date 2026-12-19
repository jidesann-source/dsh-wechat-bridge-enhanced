// lib/assets/console/pages/personas.js — 人设与群管页面模块
// 多工作区人设与独立记忆、反重力 ACP 全局设置、身份与触发、安全隔离、
// 屏蔽规则、群聊频率与节奏、AI 乒乓防线、会话自动轮换与高级群管折叠区。
// 所有动态文本统一走 ui.el / textContent，绝不拼接动态 HTML。

import * as ui from '../ui.js'
import * as store from '../store.js'

const view = {
  showAdvanced: false,
  newRuleMode: 'block',
  newRuleScope: '__chat__',
  newRuleTarget: '',
  personaModelFocus: '',
  globalModelFocus: false,
}

function n0(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function 列表项(值, 分隔) {
  if (Array.isArray(值)) return 值
  return String(值 == null ? '' : 值)
    .split(分隔 || /[,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function 整数框(配置, key, 默认值, 最小, 最大, 改配置, 宽度) {
  const width = 宽度 === undefined ? 90 : 宽度
  const props = ui.intInputProps(
    配置,
    key,
    默认值,
    最小,
    最大,
    (v) => 改配置({ [key]: v }),
    { style: { width: `min(${typeof width === 'number' ? `${width}px` : String(width)}, 100%)`, maxWidth: '100%' } },
  )
  return ui.el('input', props)
}

function 规则去重键(r) {
  return `${r && r.type}\0${String((r && r.target) || '').trim().toLowerCase()}\0${r && r.type === 'user' ? String(r.chat || '*').trim().toLowerCase() : ''}`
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

export function renderPage(container, ctx) {
  const s = store.getState()
  const 态 = s.data || {}
  const 配置 = 态.配置 || {}
  const 工作区们 = Array.isArray(态.工作区列表) ? 态.工作区列表 : []
  const 人设们 = Array.isArray(配置.人设列表) ? 配置.人设列表 : []
  const 屏蔽规则 = Array.isArray(配置.屏蔽规则) ? 配置.屏蔽规则 : []
  const 最近聊天 = Array.isArray(态.最近聊天) ? 态.最近聊天 : []
  const 忙 = Boolean(s.busy)
  const 脏 = Boolean(s.dirty)
  const 表单重置号 = n0(s.formResetCounter)
  const 有反重力人设 = 人设们.some((p) => p && p.engine === 'agy')
  const 自动轮换开 = 配置.自动轮换会话 !== false
  const 乒乓上限数 = Number(配置.AI乒乓上限)
  const 乒乓上限显示 = Number.isFinite(乒乓上限数) ? 乒乓上限数 : 2
  const 乒乓防线开 = 配置.AI乒乓防线 !== false && 乒乓上限显示 > 0

  const 导航 = (tab) => {
    if (typeof ctx.navigate === 'function') ctx.navigate(tab)
    else store.setTab(tab)
  }
  const 改配置 = (补丁) => {
    store.markDirty(补丁)
  }
  const 改人设列表 = (更新) => {
    const 当前配置 = store.getConfig()
    const 当前列表 = Array.isArray(当前配置.人设列表) ? 当前配置.人设列表 : []
    store.markDirty({ 人设列表: 更新(当前列表) })
  }
  const 改屏蔽规则 = (更新) => {
    const 当前配置 = store.getConfig()
    const 当前规则 = Array.isArray(当前配置.屏蔽规则) ? 当前配置.屏蔽规则 : []
    store.markDirty({ 屏蔽规则: 更新(当前规则) })
  }

  const 记忆桶列表 =
    Array.isArray(态.人设记忆桶) && 态.人设记忆桶.length
      ? 态.人设记忆桶
      : [{ id: '', label: '默认共享桶', count: Object.keys(态.人物卡 || {}).length }]

  const 根 = ui.el('div', null)
  const 子页 = s.personasSub === 'trigger' ? 'trigger' : s.personasSub === 'rhythm' ? 'rhythm' : 'list'

  // ---------- 页头 ----------
  根.appendChild(
    ui.el(
      'div',
      { class: 'page-header' },
      ui.el('h1', null, '人设与群管'),
      ui.el('p', null, '人设列表 / 触发与屏蔽 / 群聊节奏与安全：三枚子标签各管一件事，低频防线默认折叠。'),
    ),
  )
  根.appendChild(
    ui.Subtabs({
      items: [
        { key: 'list', label: '人设列表' },
        { key: 'trigger', label: '触发与屏蔽' },
        { key: 'rhythm', label: '群聊节奏与安全' },
      ],
      active: 子页,
      onSelect: (k) => store.setPersonasSub(k),
    }),
  )

  // ---------- 聊天名自动补全表 ----------
  根.appendChild(
    ui.el(
      'datalist',
      { id: 'wx-chat-names' },
      最近聊天.map((x, i) => ui.el('option', { key: `chat-${i}`, value: x && x.名 ? x.名 : '' }, x && x.类型 ? x.类型 : '')),
    ),
  )

  // ---------- 1. 多工作区人设与独立记忆 ----------
  if (子页 === 'list') {
  const 人设卡 = ui.el('div', { class: 'card', 'data-card-key': 'persona-list' })
  人设卡.appendChild(
    ui.el(
      'div',
      { class: 'card-title' },
      ui.el('span', null, '多工作区人设与独立记忆'),
      ui.el(
        'span',
        { class: 'dim', 'data-ref': 'persona-status' },
        `人设 ${人设们.length} 个 · 默认 ${态.默认会话人设 ? (态.默认会话人设.name || 态.默认会话人设.id || '') : '未登记'}`,
      ),
    ),
  )
  人设卡.appendChild(
    ui.el('div', { class: 'field-hint', style: { marginBottom: '8px' } }, '每个独立人设对应一个 DSH 工作区（各自独立的 AGENTS.md），切换时原地新建会话'),
  )
  人设卡.appendChild(
    ui.SwitchRow({
      label: '人设独立记忆',
      checked: 配置.人设独立记忆 !== false,
      onChange: (v) => 改配置({ 人设独立记忆: v }),
      desc: '开启后不同人设的外人人物卡（外号/印象/记仇）按人设分桶隔离；默认人设继续沿用原有主文件，关闭即恢复共享',
    }),
  )
  人设卡.appendChild(
    ui.SwitchRow({
      label: '主人点名自动切人设',
      checked: 配置.主人点名自动切人设 !== false,
      onChange: (v) => 改配置({ 主人点名自动切人设: v }),
      desc: '开启后主人在句首喊新人设名或群内点名触发词时静默切到对应工作区并直接回复（仅主人生效，不开放给群友）',
    }),
  )
  const 默认人设行 = ui.FieldRow({
    label: '默认人设',
    desc: '用于 `/人设 默认` 还原；命中默认人设时人物卡复用原有主文件',
  })
  默认人设行.appendChild(
    ui.el(
      'select',
      {
        class: 'input',
        style: { width: 'min(220px, 100%)', maxWidth: '100%' },
        value: 配置.默认人设 || '',
        onChange: (e) => 改配置({ 默认人设: e && e.target ? e.target.value : '' }),
      },
      ui.el('option', { value: '' }, '（不指定，全部按各自工作区生效）'),
      人设们
        .filter((p) => p && p.id)
        .map((p) => ui.el('option', { key: p.id, value: p.id }, `${p.name || p.id}${p.engine === 'agy' ? ' ⚡ 反重力' : ''}（${p.id}）`)),
    ),
  )
  人设卡.appendChild(默认人设行)

  // 人设记忆桶概览
  const 桶行 = ui.el('div', { class: 'row', style: { marginTop: '2px' } })
  桶行.appendChild(ui.el('span', { class: 'lab' }, '人设记忆桶'))
  const 桶列表 = ui.el('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', alignItems: 'center', flex: '1' } })
  for (const b of 记忆桶列表) {
    if (!b) continue
    桶列表.appendChild(
      ui.el(
        'span',
        { class: 'pill' },
        `${b.label || b.id || '默认共享桶'} (${n0(b.count)})`,
      ),
    )
  }
  桶行.appendChild(桶列表)
  桶行.appendChild(
    ui.el(
      'span',
      { class: 'field-hint', style: { width: '100%' } },
      '开启「人设独立记忆」后，各人设人物卡按工作区独立分桶；关闭即共用默认共享桶。',
    ),
  )
  人设卡.appendChild(桶行)

  人设卡.appendChild(ui.el('div', { class: 'divider' }))

  if (!人设们.length) {
    人设卡.appendChild(
      ui.el('div', { class: 'dim' }, '还没有添加人设。先在 DSH 建好各人设对应的工作区，再点下方「＋ 添加人设」把工作区登记进来。'),
    )
  } else {
    const 人设列表盒 = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } })
    for (let idx = 0; idx < 人设们.length; idx += 1) {
      const p = 人设们[idx] || {}
      const 选区 = 工作区们.find((w) => w && w.id === p.workspaceId)
      const 缺模板 = Boolean(选区 && !选区.hasAgentsMd)
      const 已保存 = Boolean(p.id && p.name && p.workspaceId && !脏)
      const 是当前默 = Boolean(态.默认会话人设 && p.id && 态.默认会话人设.id === p.id)
      const 是反重力 = p.engine === 'agy'
      const 人设模型 = String(p.agyModel || '')
      const 人设模型选项 = [
        { id: '', label: '沿用全局反重力模型' },
        { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low · 最省额)' },
        { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
        { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
        { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
        { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      ]
      const 是推荐人设模型 = 人设模型选项.some((m) => m.id === 人设模型)
      const 表情图库列表 = Array.isArray(态.表情图库列表) ? 态.表情图库列表 : []
      const 已选图库 = Array.isArray(p.memePackIds) ? p.memePackIds : []
      const 人设键 = String(p._uid || p.id || `new-${idx}`)
      const 卡片 = ui.el('div', {
        class: 'card sub-card',
        'data-persona-card': 人设键,
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          marginTop: '0',
          marginBottom: '0',
        },
      })
      const 详细体 = ui.el('div', null)

      // 行 1（高频 4 项）：名称 / 引擎 / 工作区 / 默认·切换
      const 行1 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
      行1.appendChild(
        ui.el('input', {
          class: 'input',
          style: { width: 'min(150px, 100%)', maxWidth: '100%' },
          'data-persona-name': 人设键,
          value: p.name || '',
          placeholder: '人设名称（如 猫猫）',
          onInput: (e) => {
            const 值 = e && e.target ? e.target.value : ''
            改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), name: 值 } : x)))
          },
        }),
      )
      行1.appendChild(
        ui.el(
          'select',
          {
            class: 'input',
            style: { width: 'min(170px, 100%)', maxWidth: '100%' },
            title: 'agy = 反重力 ACP 常驻 Worker（Gemini 4）；dsh = DSH 工作区对话',
            value: 是反重力 ? 'agy' : 'dsh',
            onChange: (e) => {
              const 值 = e && e.target && e.target.value === 'agy' ? 'agy' : 'dsh'
              改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), engine: 值 } : x)))
              if (typeof ctx.refresh === 'function') ctx.refresh()
            },
          },
          ui.el('option', { value: 'dsh' }, '引擎：DSH（默认）'),
          ui.el('option', { value: 'agy' }, '引擎：反重力 ACP · Gemini 4'),
        ),
      )
      行1.appendChild(
        ui.el(
          'select',
          {
            class: 'input',
            style: { flex: '1 1 220px', width: 'min(260px, 100%)', minWidth: 0, maxWidth: '100%' },
            value: p.workspaceId || '',
            onChange: (e) => {
              const 值 = e && e.target ? e.target.value : ''
              改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), workspaceId: 值 } : x)))
              if (typeof ctx.refresh === 'function') ctx.refresh()
            },
          },
          ui.el('option', { value: '' }, '选择对应的 DSH 工作区…'),
          工作区们.map((w) =>
            ui.el(
              'option',
              { key: w.id, value: w.id },
              `${w.title || w.path || w.id}${w.hasAgentsMd ? '（已有 AGENTS.md）' : '（缺 AGENTS.md）'}`,
            ),
          ),
        ),
      )
      行1.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: `btn sm${是当前默 ? ' primary' : ''}`,
            disabled: 忙 || !已保存,
            title: 已保存 ? `将默认会话切换到「${p.name}」` : '请先填全名称与工作区并点顶栏「保存设置」',
            onClick: () => {
              void store.switchPersona({ personaId: p.id, target: 'default' })
            },
          },
          是当前默 ? '默认正用' : '切默认',
        ),
      )
      行1.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            disabled: 忙 || !已保存,
            title: 已保存 ? `将全部聊天与默认会话统一切换到「${p.name}」` : '请先填全并保存设置',
            onClick: () => {
              void store.switchPersona({ personaId: p.id, target: 'all' })
            },
          },
          '全部切换',
        ),
      )
      行1.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            onClick: () => {
              改人设列表((列表) => 列表.filter((_, j) => j !== idx))
              if (typeof ctx.refresh === 'function') ctx.refresh()
            },
          },
          '删',
        ),
      )
      卡片.appendChild(行1)

      if (是反重力) {
        const agy盒 = ui.el('div', {
          class: 'card sub-card',
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            marginTop: '0',
            borderStyle: 'dashed',
          },
        })
        const 模型行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
        模型行.appendChild(ui.el('span', { class: 'dim', style: { minWidth: 'min(84px, 100%)', maxWidth: '100%' } }, '专属模型'))
        模型行.appendChild(
          ui.el(
            'select',
            {
              class: 'input',
              style: { width: 'min(230px, 100%)', maxWidth: '100%' },
              value: 是推荐人设模型 ? 人设模型 : '__custom__',
              onChange: (e) => {
                const 值 = e && e.target ? e.target.value : ''
                const 父 = e && e.target && e.target.parentElement ? e.target.parentElement : null
                const 输入 = 父 ? 父.querySelector('[data-persona-model]') : null
                if (值 === '__custom__') {
                  view.personaModelFocus = 人设键
                  if (输入) {
                    输入.style.borderColor = 'var(--accent)'
                    输入.style.boxShadow = '0 0 0 2px var(--accent-soft)'
                    setTimeout(() => {
                      try { 输入.focus() } catch (error) {}
                    }, 0)
                  }
                  return
                }
                view.personaModelFocus = ''
                if (输入) {
                  输入.value = 值
                  输入.style.borderColor = ''
                  输入.style.boxShadow = ''
                }
                改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), agyModel: 值 } : x)))
              },
            },
            人设模型选项.map((m) => ui.el('option', { key: m.id || 'inherit', value: m.id }, m.label)),
            ui.el('option', { value: '__custom__' }, '自定义模型 ID…'),
          ),
        )
        模型行.appendChild(
          ui.el('input', {
            class: 'input',
            'data-persona-model': 人设键,
            style: {
              width: 'min(210px, 100%)',
              maxWidth: '100%',
              ...(view.personaModelFocus === 人设键
                ? {
                    borderColor: 'var(--accent)',
                    boxShadow: '0 0 0 2px var(--accent-soft)',
                  }
                : {}),
            },
            value: 人设模型,
            placeholder: '留空 = 沿用全局反重力模型',
            onInput: (e) => {
              const 值 = e && e.target ? e.target.value : ''
              view.personaModelFocus = 人设键
              改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), agyModel: 值 } : x)))
            },
          }),
        )
        agy盒.appendChild(模型行)

        const 附目录行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
        附目录行.appendChild(ui.el('span', { class: 'dim', style: { minWidth: 'min(84px, 100%)', maxWidth: '100%' } }, '主人附目录'))
        const 附目录输入 = ui.CommaListInput({
          inline: true,
          width: 340,
          splitRe: /[,，\n\r]+/,
          joinStr: ', ',
          items: Array.isArray(p.agyExtraDirs)
            ? p.agyExtraDirs
            : String(p.agyExtraDirs || '').split(/[,，\n\r]+/).map((s) => s.trim()).filter(Boolean),
          placeholder: '可选：主人私聊挂载的额外目录，逗号分隔；群聊强制隔离沙箱',
          onChange: (目录) => {
            改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), agyExtraDirs: 目录 } : x)))
          },
        })
        if (附目录输入 && 附目录输入._input) 附目录输入._input.setAttribute('data-key', `persona-extradirs-${人设键}-${表单重置号}`)
        附目录行.appendChild(附目录输入)
        agy盒.appendChild(附目录行)
        agy盒.appendChild(ui.el('div', { class: 'field-hint' }, '群聊自动纯沙箱 · 触保底无缝回落 DSH 同人设'))
      详细体.appendChild(agy盒)
      } else {
        const dsh模型行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
        dsh模型行.appendChild(ui.el('span', { class: 'dim', style: { minWidth: 'min(84px, 100%)', maxWidth: '100%' } }, '专属 DSH 模型'))
        dsh模型行.appendChild(
          ui.el('input', {
            class: 'input',
            style: { flex: '1 1 280px' },
            value: String(p.dshModel || ''),
            placeholder: '留空 = 沿用会话/全局默认（如 google::gemini-3.8-flash）',
            onInput: (e) => {
              const 值 = e && e.target ? e.target.value : ''
              改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), dshModel: 值 } : x)))
            },
          }),
        )
      详细体.appendChild(dsh模型行)
      }

      // 行 3：别名 / 群内点名触发词 / 备注 / id
      const 行3 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
      行3.appendChild(
        ui.CommaListInput({
          inline: true,
          width: 190,
          splitRe: /[\s,，、]+/,
          joinStr: ' ',
          items: 列表项(p.aliases, /[\s,，、]+/),
          placeholder: '切换别名（用于 /人设，空格分隔）',
          onChange: (别) => {
            改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), aliases: 别 } : x)))
          },
        }),
      )
      行3.appendChild(
        ui.CommaListInput({
          inline: true,
          width: 220,
          splitRe: /[\s,，、]+/,
          joinStr: ' ',
          items: 列表项(p.mentionWords, /[\s,，、]+/),
          placeholder: '群内点名触发词（仅本设生效，空格分隔）',
          onChange: (词) => {
            改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), mentionWords: 词 } : x)))
          },
        }),
      )
      行3.appendChild(
        ui.el('input', {
          class: 'input',
          style: { flex: '1 1 160px' },
          value: p.note || '',
          placeholder: '备注（如：毒舌开黑 / 温柔陪伴，可选）',
          onInput: (e) => {
            const 值 = e && e.target ? e.target.value : ''
            改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), note: 值 } : x)))
          },
        }),
      )
      行3.appendChild(ui.el('span', { class: 'dim' }, p.id ? `id: ${p.id}` : '保存后自动生成 id'))
      详细体.appendChild(行3)

      // 行 4：专属表情图库 / 偷图存入图库 / 偷图偏好 / 自画像立绘
      const 图库盒 = ui.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '2px' } })
      const 图库行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
      图库行.appendChild(ui.el('span', { class: 'dim' }, '专属表情图库（不选 = 沿用全局）'))
      if (表情图库列表.length) {
        for (const pack of 表情图库列表) {
          const pid = String((pack && pack.id) || '').trim()
          if (!pid) continue
          const 已选 = 已选图库.includes(pid)
          const 名 = String((pack && (pack.name || pack.id)) || pid)
          const 数Num = Number(pack && pack.count)
          const 数文 = Number.isFinite(数Num) ? ` · ${数Num} 张` : ''
          图库行.appendChild(
            ui.el(
              'button',
              {
                type: 'button',
                class: `btn sm${已选 ? ' primary' : ''}`,
                title: `${名}${数文}`,
                onClick: () => {
                  改人设列表((列表) => 列表.map((x, j) => {
                    if (j !== idx) return x
                    const 当前已选 = Array.isArray(x && x.memePackIds) ? x.memePackIds : []
                    const 下 = 当前已选.includes(pid) ? 当前已选.filter((v) => v !== pid) : [...当前已选, pid]
                    return { ...(x || {}), memePackIds: 下 }
                  }))
                },
              },
              `${已选 ? '✓ ' : ''}${名}${Number.isFinite(数Num) ? `（${数Num}）` : ''}`,
            ),
          )
        }
      } else {
        图库行.appendChild(ui.el('span', { class: 'dim' }, '（暂无图库列表，刷新/保存后会加载）'))
      }
      图库盒.appendChild(图库行)

      const 偷图行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
      偷图行.appendChild(ui.el('span', { class: 'dim', title: '新偷到的表情包物理写入该图库' }, '偷图存入图库'))
      const 偷图当前 = String(p.stealPackId || '').trim()
      const 偷图已加载 = !偷图当前 || 表情图库列表.some((pack) => String((pack && pack.id) || '').trim() === 偷图当前)
      const 偷图选项 = [ui.el('option', { value: '' }, '默认（我的收藏 · dsh-meme-user）')]
      if (偷图当前 && !偷图已加载) {
        偷图选项.push(ui.el('option', { key: '__stale_steal_pack__', value: 偷图当前 }, `已失效/未加载 (${偷图当前})`))
      }
      for (const pack of 表情图库列表) {
        const pid = String((pack && pack.id) || '').trim()
        if (!pid) continue
        const 名 = String((pack && (pack.name || pack.id)) || pid)
        偷图选项.push(ui.el('option', { key: pid, value: pid }, `${名}（${pid}）`))
      }
      偷图行.appendChild(
        ui.el(
          'select',
          {
            class: 'input',
            style: { flex: '1 1 220px', minWidth: 'min(180px, 100%)', maxWidth: '100%' },
            title: '新偷到的表情包物理写入该图库',
            value: 偷图当前,
            onChange: (e) => {
              const 值 = e && e.target ? e.target.value : ''
              改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), stealPackId: 值 } : x)))
            },
          },
          偷图选项,
        ),
      )
      偷图行.appendChild(
        ui.el('input', {
          class: 'input',
          style: { flex: '1 1 200px' },
          value: String(p.stealPreference || ''),
          placeholder: '可选：只偷哪类表情（如：只偷猫猫、傲娇梗图，不偷大肥鱼）',
          onInput: (e) => {
            const 值 = e && e.target ? e.target.value : ''
            改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), stealPreference: 值 } : x)))
          },
        }),
      )
      图库盒.appendChild(偷图行)

      const 立绘行 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
      立绘行.appendChild(ui.el('span', { class: 'dim', style: { minWidth: 'min(84px, 100%)', maxWidth: '100%' }, title: '用于 wx_draw 传 ref_images: ["self"] 时的默认自画像立绘' }, '自画像默认立绘路径（ref_images: ["self"]）'))
      立绘行.appendChild(
        ui.el('input', {
          class: 'input',
          style: { flex: '1 1 260px' },
          value: String(p.drawRefImagePath || ''),
          placeholder: '留空不填即可；填写本机图片路径后，画图传 self 会默认用它作参考图',
          onInput: (e) => {
            const 值 = e && e.target ? e.target.value : ''
            改人设列表((列表) => 列表.map((x, j) => (j === idx ? { ...(x || {}), drawRefImagePath: 值 } : x)))
          },
        }),
      )
      图库盒.appendChild(立绘行)
      详细体.appendChild(图库盒)

      // 详细配置折叠区：专属模型 / 附目录 / 别名 / 表情图库 / 立绘 / 模板
      if (缺模板) {
        详细体.appendChild(
          ui.el(
            'div',
            { class: 'row', style: { marginTop: '6px', marginBottom: '0' } },
            ui.el(
              'button',
              {
                type: 'button',
                class: 'btn sm',
                disabled: Boolean(s.capCheckBusy),
                title: '向该工作区写入 AGENTS.template.md 骨架（不覆盖已有文件）',
                onClick: () => {
                  void store.generateAgents(p.workspaceId)
                },
              },
              '生成模板',
            ),
            ui.el('span', { class: 'dim' }, '向该工作区写入 AGENTS.template.md 骨架（不覆盖已有文件）'),
          ),
        )
      }
      const 详细折叠 = ui.Fold({
        key: `persona-detail-${人设键}`,
        title: '展开详细配置',
        desc: '专属模型 · 附目录 · 别名 · 表情图库 · 立绘',
        className: 'fold-card',
        children: 详细体,
      })
      卡片.appendChild(详细折叠)

      人设列表盒.appendChild(卡片)
    }
    人设卡.appendChild(人设列表盒)
  }

  const 添加人设行 = ui.el('div', { class: 'row', style: { marginTop: '10px', marginBottom: '0' } })
  添加人设行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        onClick: () => {
          改人设列表((列表) => 列表.concat([{
            id: '',
            name: '',
            aliases: [],
            mentionWords: [],
            workspaceId: '',
            note: '',
            engine: 'dsh',
            agyModel: '',
            dshModel: '',
            agyExtraDirs: [],
            memePackIds: [],
            stealPackId: '',
            stealPreference: '',
            drawRefImagePath: '',
            _uid: `persona_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          }]))
          if (typeof ctx.refresh === 'function') ctx.refresh()
        },
      },
      '＋ 添加人设',
    ),
  )
  添加人设行.appendChild(
    ui.el('span', { class: 'dim' }, '保存后即可点上方按钮切换，或在微信里发 `/人设 名字` 秒切（加「全局」「全部」「带群记忆」可选）'),
  )
  人设卡.appendChild(添加人设行)
  根.appendChild(人设卡)

  // ---------- 1.5 反重力 ACP 全局设置（仅当存在反重力人设时） ----------
  if (有反重力人设) {
    const agy体 = ui.el('div')
    {
      const 推荐模型 = [
        { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low · 最省额推荐)' },
        { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
        { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
        { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
        { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      ]
      const 当前模型 = String(配置.反重力模型 || 'gemini-4-hydrogen-low').trim()
      const 是推荐模型 = 推荐模型.some((m) => m.id === 当前模型)
      const 模型行 = ui.el('div', { class: 'row' })
      模型行.appendChild(ui.el('span', { class: 'lab' }, '反重力模型'))
      const 模型控件 = ui.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } })
      模型控件.appendChild(
        ui.el(
          'select',
          {
            class: 'input',
            style: { width: 'min(240px, 100%)', maxWidth: '100%' },
            value: 是推荐模型 ? 当前模型 : '__custom__',
            onChange: (e) => {
              const 值 = e && e.target ? e.target.value : ''
              const 父 = e && e.target && e.target.parentElement ? e.target.parentElement : null
              const 输入 = 父 ? 父.querySelector('[data-ref="agy-model-input"]') : null
              if (值 === '__custom__') {
                view.globalModelFocus = true
                if (输入) {
                  输入.style.borderColor = 'var(--accent)'
                  输入.style.boxShadow = '0 0 0 2px var(--accent-soft)'
                  setTimeout(() => {
                    try { 输入.focus() } catch (error) {}
                  }, 0)
                }
                return
              }
              view.globalModelFocus = false
              if (输入) {
                输入.value = 值
                输入.style.borderColor = ''
                输入.style.boxShadow = ''
              }
              改配置({ 反重力模型: 值 })
            },
          },
          推荐模型.map((m) => ui.el('option', { key: m.id, value: m.id }, m.label)),
          ui.el('option', { value: '__custom__' }, '自定义模型 ID…'),
        ),
      )
      模型控件.appendChild(
        ui.el('input', {
          class: 'input',
          'data-ref': 'agy-model-input',
          style: {
            width: 'min(190px, 100%)',
            maxWidth: '100%',
            ...(view.globalModelFocus
              ? {
                  borderColor: 'var(--accent)',
                  boxShadow: '0 0 0 2px var(--accent-soft)',
                }
              : {}),
          },
          value: 当前模型,
          placeholder: 'gemini-4-hydrogen-low',
          onInput: (e) => {
            const 值 = e && e.target ? e.target.value : ''
            view.globalModelFocus = true
            改配置({ 反重力模型: 值 })
          },
        }),
      )
      模型行.appendChild(模型控件)
      模型行.appendChild(ui.el('span', { class: 'field-hint', style: { width: '100%' } }, 'Gemini 池与 Claude 池独立；强制会话级关闭超额付费（useG1Credits=false）'))
      agy体.appendChild(模型行)

      const 保底行 = ui.el('div', { class: 'row' })
      保底行.appendChild(ui.el('span', { class: 'lab' }, '反重力回落保底水位（看图与对话共用）'))
      const 保底控件 = ui.el('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } })
      保底控件.appendChild(ui.el('span', { class: 'dim' }, '5 小时余量 ≤'))
      保底控件.appendChild(整数框(配置, '反重力五小时保底', 25, 0, 95, 改配置, 64))
      保底控件.appendChild(ui.el('span', { class: 'dim' }, '% 或 周余量 ≤'))
      保底控件.appendChild(整数框(配置, '反重力周保底', 20, 0, 95, 改配置, 64))
      保底控件.appendChild(ui.el('span', { class: 'dim' }, '% 时自动回落 DSH'))
      保底行.appendChild(保底控件)
      保底行.appendChild(ui.el('span', { class: 'field-hint', style: { width: '100%' } }, '保底留给你日常写代码；同一张图按内容哈希本地缓存，不重复消耗额度'))
      agy体.appendChild(保底行)

      const 超时行 = ui.FieldRow({
        label: '反重力对话超时（秒）',
        desc: '30..300 秒，默认 120；主人私聊与群聊沙箱共用，超时中断后回落 DSH 同人设',
      })
      超时行.appendChild(整数框(配置, '反重力对话超时秒', 120, 30, 300, 改配置, 80))
      agy体.appendChild(超时行)

      const 附目录行 = ui.FieldRow({
        label: '主人私聊默认附目录',
        top: true,
      })
      const 附目录键 = `agy-extradirs-${表单重置号}`
      const 附目录输入 = ui.CommaListInput({
        splitRe: /[,，\n\r]+/,
        joinStr: ', ',
        items: Array.isArray(配置.反重力主人附目录)
          ? 配置.反重力主人附目录
          : (配置.反重力主人附目录 ? [String(配置.反重力主人附目录)] : []),
        placeholder: '可选：主人私聊挂载的额外目录，逗号分隔；群聊强制隔离沙箱',
        desc: '绝对路径，最多 12 项；仅主人私聊生效，群聊永不挂载，且不参与脱敏导出',
        onChange: (list) => 改配置({ 反重力主人附目录: list }),
      })
      if (附目录输入 && 附目录输入._input) 附目录输入._input.setAttribute('data-key', 附目录键)
      else if (附目录输入 && typeof 附目录输入.setAttribute === 'function') 附目录输入.setAttribute('data-key', 附目录键)
      附目录行.appendChild(附目录输入)
      agy体.appendChild(附目录行)

      const 路径行 = ui.FieldRow({
        label: 'agy 路径（可选）',
        desc: 态.反重力 && 态.反重力.binPath ? `已探测：${态.反重力.binPath}` : '留空将自动查找 %LOCALAPPDATA%\\agy\\bin\\agy.exe 与 PATH',
      })
      路径行.appendChild(
        ui.el('input', {
          class: 'input',
          style: { width: 'min(420px, 100%)', maxWidth: '100%' },
          value: String(配置.反重力路径 || ''),
          placeholder: '留空自动探测 agy.exe',
          onInput: (e) => {
            const 值 = e && e.target ? e.target.value : ''
            改配置({ 反重力路径: 值 })
          },
        }),
      )
      agy体.appendChild(路径行)
    }
    const agy卡 = ui.Fold({
      key: 'persona-agy-fold',
      title: '反重力 ACP 全局设置',
      statusNode: ui.el(
        'span',
        { class: 'badge accent', 'data-ref': 'agy-status' },
        `有反重力人设 · 模型 ${String(配置.反重力模型 || 'gemini-4-hydrogen-low')}`,
      ),
      desc: '模型 · 保底水位 · 超时 · 附目录 · agy 路径',
      children: agy体,
    })
    agy卡.setAttribute('data-card-key', 'persona-agy')
    根.appendChild(agy卡)
  }
  }

  // ---------- 2. 身份与触发 ----------
  if (子页 === 'trigger') {
  const 身份卡 = ui.el('div', { class: 'card', 'data-card-key': 'persona-trigger' })
  身份卡.appendChild(ui.el('div', { class: 'card-title' }, '身份与触发'))
  const 主人行 = ui.FieldRow({ label: '主人', top: true })
  主人行.appendChild(
    ui.CommaListInput({
      items: 列表项(配置.主人, /[,，]/),
      placeholder: 'wxid_xxx 或昵称，逗号分隔；主人说话不点名也进',
      desc: '主人轮拥有完整本机工具权限，且群里不点名也会响应；建议优先填 wxid_xxx（也支持昵称，但群内存在改名风险）',
      onChange: (list) => 改配置({ 主人: list }),
    }),
  )
  身份卡.appendChild(主人行)

  const 显示名行 = ui.FieldRow({
    label: '主人显示名',
    desc: '用于每日大事件日报私聊、主动搭话找你，以及对话协议中对主人的称呼',
  })
  显示名行.appendChild(
    ui.el('input', {
      class: 'input',
      style: { width: 'min(240px, 100%)', maxWidth: '100%' },
      list: 'wx-chat-names',
      value: 配置.主人显示名 || '',
      placeholder: '你的微信备注 / 昵称（可选）',
      onInput: (e) => {
        const 值 = e && e.target ? e.target.value : ''
        改配置({ 主人显示名: 值 })
      },
    }),
  )
  身份卡.appendChild(显示名行)

  const 点名行 = ui.FieldRow({ label: '点名触发词', top: true })
  点名行.appendChild(
    ui.CommaListInput({
      items: 列表项(配置.点名触发词, /[\s,，、]+/),
      splitRe: /[\s,，、]+/,
      joinStr: ' ',
      placeholder: '空格分隔，如：小助手 旺财（留空只认微信 @ 和当前微信昵称）',
      desc: '全局通用点名触发词（所有人设共用；想按人设隔离请留空并在上方人设里填「群内点名触发词」）；支持热更新',
      onChange: (list) => 改配置({ 点名触发词: list }),
    }),
  )
  身份卡.appendChild(点名行)

  const 白名单行 = ui.FieldRow({ label: '入站白名单', top: true })
  白名单行.appendChild(
    ui.CommaListInput({
      items: 列表项(配置.入站白名单, /[,，]/),
      placeholder: '留空 = 谁都能发进来；填了只放行名单里的（wxid 或昵称，逗号分隔）',
      onChange: (list) => 改配置({ 入站白名单: list }),
    }),
  )
  身份卡.appendChild(白名单行)
  根.appendChild(身份卡)

  // ---------- 3. 屏蔽规则 ----------
  const 规则卡 = ui.el('div', { class: 'card', 'data-card-key': 'persona-block' })
  const 规则头 = ui.el('div', { class: 'row', style: { marginBottom: '8px' } })
  规则头.appendChild(ui.el('div', { class: 'card-title', style: { margin: '0' } }, '屏蔽规则'))
  规则头.appendChild(
    ui.el('span', { class: 'dim', style: { marginLeft: 'auto' }, 'data-ref': 'rules-status' }, `自定义 ${屏蔽规则.length} 条`),
  )
  规则卡.appendChild(规则头)
  规则卡.appendChild(
    ui.SwitchRow({
      label: '自动屏蔽微信系统号',
      checked: 配置.屏蔽系统号 !== false,
      onChange: (v) => 改配置({ 屏蔽系统号: v }),
      desc: '自动忽略微信运动、微信团队、微信支付、服务通知、订阅号消息、折叠的群聊，无需手填',
    }),
  )
  规则卡.appendChild(ui.el('div', { class: 'divider' }))

  const 群候选 = 最近聊天.filter((x) => x && String(x.类型 || '').includes('群'))
  const 选中群名 = view.newRuleScope.startsWith('group:') ? view.newRuleScope.slice(6) : ''
  const 群条 = 选中群名 ? 群候选.find((x) => x.名 === 选中群名) : null
  const 群人候选 = 群条 && Array.isArray(群条.成员) ? 群条.成员.slice() : []
  const 人物卡列表 = 态.人物卡 && typeof 态.人物卡 === 'object' ? Object.values(态.人物卡) : []
  const 全局人候选 = [
    ...new Set([
      ...人物卡列表.map((p) => String((p && p.name) || '').trim()).filter(Boolean),
      ...人物卡列表.map((p) => String((p && p.wxid) || '').trim()).filter(Boolean),
      ...群候选.flatMap((g) => (Array.isArray(g && g.成员) ? g.成员 : [])),
    ]),
  ]

  const 添加屏蔽规则 = () => {
    const 目标 = String(view.newRuleTarget || '').trim()
    if (!目标) return
    const 当前配置 = store.getConfig()
    const mode = view.newRuleMode === 'diary_only' ? 'diary_only' : 'block'
    let 条目
    if (view.newRuleScope === '__chat__') {
      条目 = { type: 'chat', target: 目标, mode }
    } else {
      const chat = view.newRuleScope === '__user_all__' ? '*' : view.newRuleScope.slice(6)
      const 当前态 = store.getState().data || {}
      const 当前人物卡 = 当前态.人物卡 && typeof 当前态.人物卡 === 'object' ? Object.values(当前态.人物卡) : []
      const 命中卡 = 当前人物卡.find((p) => p && (p.wxid === 目标 || p.name === 目标))
      条目 = {
        type: 'user',
        target: 目标,
        chat: chat || '*',
        mode,
        ...(命中卡 && 命中卡.wxid === 目标 && 命中卡.name && 命中卡.name !== 目标 ? { label: 命中卡.name } : {}),
      }
    }
    const 原规则 = Array.isArray(当前配置.屏蔽规则) ? 当前配置.屏蔽规则 : []
    const key = 规则去重键(条目)
    const 过滤 = 原规则.filter((r) => 规则去重键(r) !== key)
    store.markDirty({ 屏蔽规则: 过滤.concat([条目]) })
    view.newRuleTarget = ''
    if (typeof ctx.refresh === 'function') ctx.refresh()
  }

  const 规则工具行 = ui.el('div', { class: 'row' })
  规则工具行.appendChild(
    ui.el(
      'select',
      {
        class: 'input',
        style: { width: 'min(145px, 100%)', maxWidth: '100%' },
        value: view.newRuleMode,
        onChange: (e) => {
          view.newRuleMode = e && e.target && e.target.value === 'diary_only' ? 'diary_only' : 'block'
        },
      },
      ui.el('option', { value: 'block' }, '彻底屏蔽（不读不记）'),
      ui.el('option', { value: 'diary_only' }, '只记不接（留日记）'),
    ),
  )
  规则工具行.appendChild(
    ui.el(
      'select',
      {
        class: 'input',
        style: { width: 'min(165px, 100%)', maxWidth: '100%' },
        value: view.newRuleScope,
        onChange: (e) => {
          view.newRuleScope = e && e.target ? e.target.value : '__chat__'
          view.newRuleTarget = ''
          if (typeof ctx.refresh === 'function') ctx.refresh()
        },
      },
      ui.el('option', { value: '__chat__' }, '整个会话（群或私聊）'),
      ui.el('option', { value: '__user_all__' }, '全部群与私聊（按人）'),
      群候选.map((x, i) => ui.el('option', { key: `${x.名}-${i}`, value: `group:${x.名}` }, `群「${x.名}」内某人`)),
    ),
  )
  const 目标是群内人 = view.newRuleScope.startsWith('group:')
  const 规则输入 = ui.el('input', {
    class: 'input',
    style: { flex: '1', minWidth: 'min(190px, 100%)', maxWidth: '100%' },
    list:
      view.newRuleScope === '__chat__'
        ? 'wx-chat-names'
        : view.newRuleScope === '__user_all__'
          ? 'wx-all-users'
          : 'wx-group-members',
    value: view.newRuleTarget,
    placeholder:
      view.newRuleScope === '__chat__'
        ? '群名 / 好友名 / 文件传输助手'
        : view.newRuleScope === '__user_all__'
          ? '对方昵称或 wxid（回车添加）'
          : '人在该群的昵称或 wxid（回车添加）',
    onInput: (e) => {
      view.newRuleTarget = e && e.target ? e.target.value : ''
    },
    onKeyDown: (e) => {
      if (e && e.key === 'Enter') {
        if (typeof e.preventDefault === 'function') e.preventDefault()
        添加屏蔽规则()
      }
    },
  })
  规则工具行.appendChild(规则输入)
  规则工具行.appendChild(
    ui.el(
      'datalist',
      { id: 'wx-group-members' },
      群人候选.map((n, i) => ui.el('option', { key: `${n}-${i}`, value: n })),
    ),
  )
  规则工具行.appendChild(
    ui.el(
      'datalist',
      { id: 'wx-all-users' },
      全局人候选.map((n, i) => ui.el('option', { key: `${n}-${i}`, value: n })),
    ),
  )
  规则工具行.appendChild(
    ui.el(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        disabled: !view.newRuleTarget.trim(),
        onClick: 添加屏蔽规则,
      },
      '添加规则',
    ),
  )
  规则卡.appendChild(规则工具行)

  const 规则列表 = ui.el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' } })
  if (屏蔽规则.length) {
    屏蔽规则.forEach((r, i) => {
      if (!r) return
      const 是留档 = r.mode === 'diary_only'
      const 范围文 = r.type === 'chat' ? '会话' : !r.chat || r.chat === '*' ? '全群/私聊' : r.chat
      const 目标文 = r.label ? `${r.label} (${r.target})` : r.target
      const 胶囊 = ui.el('span', { class: 'pill', key: `${规则去重键(r)}-${i}` })
      胶囊.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: `badge ${是留档 ? 'warn' : 'err'}`,
            style: { cursor: 'pointer' },
            title: '点击切换「彻底屏蔽 / 只记不接」',
            onClick: () => {
              改屏蔽规则((规则) => 规则.map((x, j) => (j === i ? { ...(x || {}), mode: x && x.mode === 'diary_only' ? 'block' : 'diary_only' } : x)))
              if (typeof ctx.refresh === 'function') ctx.refresh()
            },
          },
          是留档 ? '只记不接' : '彻底屏蔽',
        ),
      )
      胶囊.appendChild(ui.el('span', { class: 'dim' }, 范围文 + ' ·'))
      胶囊.appendChild(ui.el('span', null, 目标文 || ''))
      胶囊.appendChild(
        ui.el(
          'button',
          {
            type: 'button',
            class: 'btn ghost sm',
            style: { padding: '0 4px', minWidth: '0' },
            title: '移出规则',
            onClick: () => {
              改屏蔽规则((规则) => 规则.filter((_, j) => j !== i))
              if (typeof ctx.refresh === 'function') ctx.refresh()
            },
          },
          '×',
        ),
      )
      规则列表.appendChild(胶囊)
    })
  } else {
    规则列表.appendChild(ui.el('span', { class: 'dim' }, '（暂无自定义规则 —— 系统号由上方开关自动处理）'))
  }
  规则卡.appendChild(规则列表)
  规则卡.appendChild(
    ui.el(
      'div',
      { class: 'field-hint' },
      '彻底屏蔽 = 不读不记不回；只记不接 = 日记照写（0 token 纯留档），不进上下文不叫醒。点击彩色徽章可一键切换模式；改完点底部「保存设置」统一生效，也可以在微信里直接说「以后别理某某」。',
    ),
  )
  根.appendChild(规则卡)
  }

  // ---------- 4. 群聊频率与常用节奏（高频 3 项） ----------
  if (子页 === 'rhythm') {
  const 频率卡 = ui.el('div', { class: 'card', 'data-card-key': 'persona-rhythm' })
  频率卡.appendChild(ui.el('div', { class: 'card-title' }, '群聊频率与常用节奏'))

  const 上下文行 = ui.FieldRow({
    label: '群上下文条数',
    desc: '被叫到时，往前带几条群聊天给模型看（0 = 不带）',
  })
  上下文行.appendChild(整数框(配置, '群上下文条数', 6, 0, 50, 改配置))
  频率卡.appendChild(上下文行)

  const 频率行 = ui.FieldRow({ label: '群回复频率' })
  const 频率控件 = ui.el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } })
  频率控件.appendChild(整数框(配置, '群回复间隔秒', 30, 0, 86400, 改配置, 80))
  频率控件.appendChild(ui.el('span', { class: 'dim' }, '秒内不重复接'))
  频率控件.appendChild(整数框(配置, '群每小时上限', 6, 0, 1000, 改配置, 80))
  频率控件.appendChild(ui.el('span', { class: 'dim' }, '条/小时（都填 0 = 不限）'))
  频率行.appendChild(频率控件)
  频率卡.appendChild(频率行)

  const 批量群行 = ui.FieldRow({ label: '批量群', top: true })
  批量群行.appendChild(
    ui.CommaListInput({
      items: 列表项(配置.批量群, /[,，]/),
      placeholder: '示例群A, 示例群B',
      desc: '逗号分隔；这些群先攒一小段再统一回复',
      onChange: (list) => 改配置({ 批量群: list }),
    }),
  )
  频率卡.appendChild(批量群行)
  根.appendChild(频率卡)

  // ---------- 5. 高级规则与防线（默认折叠） ----------
  const 高级盒 = ui.el('div', null)

  // 5.1 外人安全隔离
  高级盒.appendChild(ui.el('div', { class: 'card-subtitle' }, '外人安全隔离'))
  const 隔离卡 = ui.el('div', { class: 'card sub-card', style: { marginBottom: '10px' } })
  隔离卡.appendChild(
    ui.SwitchRow({
      label: '外人只能聊天',
      checked: 配置.外人只能聊天 !== false,
      onChange: (v) => 改配置({ 外人只能聊天: v }),
      desc: '只有「主人」能动电脑；别人发的那一轮，工具会被硬拦',
    }),
  )
  隔离卡.appendChild(
    ui.SwitchRow({
      label: '群聊精简工具面',
      checked: 配置.群聊精简工具面 !== false,
      onChange: (v) => 改配置({ 群聊精简工具面: v }),
      desc: '仅对纯群聊的非主人轮收窄工具面，主人轮与私聊自动恢复完整工具集：群聊会话只暴露聊天/多站图文直读（公众号/B站图文/贴吧/GitHub/豆瓣）/看B站/轻提醒等轻量工具（省 token、防误触）',
    }),
  )
  隔离卡.appendChild(
    ui.SwitchRow({
      label: '允许群友设轻提醒',
      checked: 配置.外人可用提醒 !== false,
      onChange: (v) => 改配置({ 外人可用提醒: v }),
      desc: '默认全开放：群友可在当前群让 AI 设当前群定时提醒（严禁跨聊，每人最多 3 条待触发 / 每日上限 10 条）',
    }),
  )
  高级盒.appendChild(隔离卡)

  // 5.2 批量节奏与冷处理
  高级盒.appendChild(ui.el('div', { class: 'card-subtitle' }, '批量节奏与冷处理'))
  const 节奏行 = ui.FieldRow({ label: '批量节奏' })
  const 节奏控件 = ui.el('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' } })
  节奏控件.appendChild(整数框(配置, '批最短秒', 30, 0, 600, 改配置, 68))
  节奏控件.appendChild(ui.el('span', { class: 'dim' }, '秒起攒'))
  节奏控件.appendChild(整数框(配置, '批静默秒', 7, 0, 300, 改配置, 68))
  节奏控件.appendChild(ui.el('span', { class: 'dim' }, '秒安静'))
  节奏控件.appendChild(整数框(配置, '批最长秒', 90, 0, 1800, 改配置, 68))
  节奏控件.appendChild(ui.el('span', { class: 'dim' }, '秒封顶'))
  节奏控件.appendChild(整数框(配置, '批过期秒', 120, 0, 3600, 改配置, 68))
  节奏控件.appendChild(ui.el('span', { class: 'dim' }, '秒批过期'))
  节奏控件.appendChild(整数框(配置, '群过期秒', 90, 0, 3600, 改配置, 68))
  节奏控件.appendChild(ui.el('span', { class: 'dim' }, '秒单条过期'))
  节奏行.appendChild(节奏控件)
  高级盒.appendChild(节奏行)
  高级盒.appendChild(
    ui.SwitchRow({
      label: '自适应节奏',
      checked: 配置.批自适应 !== false,
      onChange: (v) => 改配置({ 批自适应: v }),
      desc: '点名 5 秒直发 / 热聊 90 秒内最短 12 秒 / 刷屏旁观 / [不回] 连续 2 批退避；关掉 = 固定按上方「起攒 / 安静 / 封顶」三个基准秒数打包（不走点名快通道与热聊自适应）',
    }),
  )
  高级盒.appendChild(
    ui.SwitchRow({
      label: '冷处理静默跳过',
      checked: 配置.好感冷处理跳过 !== false,
      onChange: (v) => 改配置({ 好感冷处理跳过: v }),
      desc: '仅针对恶意骂人进入「冷处理」档且群里没点名时静默跳过；闹小别扭（24h消气）、点名、私聊和主人永远放行；冷处理 30 天无再犯自动解除',
    }),
  )

  // 5.3 AI 乒乓防线
  高级盒.appendChild(ui.el('div', { class: 'card-subtitle' }, 'AI 乒乓防线（防同群多 AI 无限互聊）'))
  高级盒.appendChild(
    ui.SwitchRow({
      label: '启用 AI 乒乓防线',
      checked: 配置.AI乒乓防线 !== false,
      onChange: (v) => 改配置({ AI乒乓防线: v }),
      desc: '关闭后不再限制与同群 AI 号的连续互聊轮数（不触发停火冷却）；保留下方名单与阈值方便随时重开',
    }),
  )
  const AI账号行 = ui.FieldRow({ label: '同群 AI 账号', top: true })
  AI账号行.appendChild(
    ui.CommaListInput({
      items: 列表项(配置.AI乒乓账号, /[,，]/),
      placeholder: '填 wxid 或群名片，逗号分隔；也可去「记忆与档案 → 群友人物卡」一键标为 AI 号',
      desc: '不拉黑（真人顶号或群友在场时照常聊），仅拦截「只有 AI 号与本机机器人互接」的连续乒乓',
      onChange: (list) => 改配置({ AI乒乓账号: list }),
    }),
  )
  高级盒.appendChild(AI账号行)
  const 乒乓行 = ui.FieldRow({
    label: '停火轮数与冷却',
    desc: '与标记 AI 号纯互聊满轮立即停火（就算对方 @ 我也不清零）；主人或任意真人插一句立刻解冻，不回放积压废话',
  })
  const 乒乓控件 = ui.el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } })
  乒乓控件.appendChild(整数框(配置, 'AI乒乓上限', 2, 0, 20, 改配置, 76))
  乒乓控件.appendChild(ui.el('span', { class: 'dim' }, '轮（0..20，默认 2；填 0 = 关闭）'))
  乒乓控件.appendChild(整数框(配置, 'AI乒乓冷却秒', 300, 0, 3600, 改配置, 88))
  乒乓控件.appendChild(ui.el('span', { class: 'dim' }, '秒冷却（默认 300）'))
  乒乓行.appendChild(乒乓控件)
  高级盒.appendChild(乒乓行)

  // 5.4 会话自动轮换
  高级盒.appendChild(ui.el('div', { class: 'card-subtitle' }, '会话自动轮换（防上下文膨胀）'))
  高级盒.appendChild(
    ui.SwitchRow({
      label: '自动轮换会话',
      checked: 配置.自动轮换会话 !== false,
      onChange: (v) => 改配置({ 自动轮换会话: v }),
      desc: '满阈值自动在同工作区新开会话并携带最近对话交接，旧会话原样留档不删；重启后会补检一次',
    }),
  )
  const 轮换轮数行 = ui.FieldRow({
    label: '群聊轮换轮数',
    desc: '轮；群聊达到后提示膨胀，开启自动轮换时会建新会话接续（0 = 关闭该维度）',
  })
  轮换轮数行.appendChild(整数框(配置, '会话膨胀轮数', 50, 0, 500, 改配置, 100))
  高级盒.appendChild(轮换轮数行)

  const 上下文阈值行 = ui.FieldRow({
    label: 'Context 轮换阈值',
    desc: 'tokens；上下文峰值达到也换房（默认 60000，0 = 关闭；轮次与 Context 任一达标即换）',
  })
  上下文阈值行.appendChild(整数框(配置, '轮换上下文上限', 60000, 0, 2000000, 改配置, 120))
  高级盒.appendChild(上下文阈值行)

  const 私聊轮换行 = ui.FieldRow({
    label: '私聊轮换轮数',
    desc: '轮；私聊达到后自动换新会话（0 = 私聊不按轮次换；默认 70 轮）',
  })
  私聊轮换行.appendChild(整数框(配置, '私聊轮换轮数', 70, 0, 500, 改配置, 100))
  高级盒.appendChild(私聊轮换行)

  const 携带条数行 = ui.FieldRow({
    label: '换房携带最近轮数',
    desc: '条；自动/手动换新会话时带入最近几轮对话作交接背景（0..20，默认 6）',
  })
  携带条数行.appendChild(整数框(配置, '轮换携带条数', 6, 0, 20, 改配置, 100))
  高级盒.appendChild(携带条数行)

  // 高级规则与防线（默认折叠）：外人隔离 · 批量细节 · AI 乒乓 · 自动轮换
  const 安全折叠 = ui.Fold({
    key: 'persona-safety-fold',
    title: '安全防线（高级）',
    statusNode: ui.el(
      'span',
      { class: 'dim', 'data-ref': 'advanced-status' },
      `自动轮换 ${自动轮换开 ? '开' : '关'} · AI乒乓 ${乒乓防线开 ? `${乒乓上限显示} 轮` : '关'}`,
    ),
    desc: '外人隔离 · 批量细节 · AI 乒乓 · 自动轮换',
    children: 高级盒,
  })
  安全折叠.setAttribute('data-card-key', 'persona-safety')
  根.appendChild(安全折叠)
  }

  container.appendChild(根)
}

export function refreshStatusWidgets(container, ctx) {
  if (!container || typeof container.querySelector !== 'function') return
  const s = store.getState()
  const 态 = s.data || {}
  const 配置 = 态.配置 || {}
  const 人设们 = Array.isArray(配置.人设列表) ? 配置.人设列表 : []
  const 屏蔽规则 = Array.isArray(配置.屏蔽规则) ? 配置.屏蔽规则 : []
  const 自动轮换开 = 配置.自动轮换会话 !== false
  const 乒乓上限数 = Number(配置.AI乒乓上限)
  const 乒乓上限显示 = Number.isFinite(乒乓上限数) ? 乒乓上限数 : 2
  const 乒乓防线开 = 配置.AI乒乓防线 !== false && 乒乓上限显示 > 0

  const 人设状态 = container.querySelector('[data-ref="persona-status"]')
  if (人设状态) {
    人设状态.textContent = `人设 ${人设们.length} 个 · 默认 ${态.默认会话人设 ? (态.默认会话人设.name || 态.默认会话人设.id || '') : '未登记'}`
  }
  const agy状态 = container.querySelector('[data-ref="agy-status"]')
  if (agy状态) {
    agy状态.textContent = `有反重力人设 · 模型 ${String(配置.反重力模型 || 'gemini-4-hydrogen-low')}`
  }
  const 规则状态 = container.querySelector('[data-ref="rules-status"]')
  if (规则状态) {
    规则状态.textContent = `自定义 ${屏蔽规则.length} 条`
  }
  const 高级状态 = container.querySelector('[data-ref="advanced-status"]')
  if (高级状态) {
    高级状态.textContent = `自动轮换 ${自动轮换开 ? '开' : '关'} · AI乒乓 ${乒乓防线开 ? `${乒乓上限显示} 轮` : '关'}`
  }
}

export default { renderPage, refreshStatusWidgets }
