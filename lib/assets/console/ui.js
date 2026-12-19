// lib/assets/console/ui.js — 纯工具函数 + 零依赖安全 DOM 构造原语
// 安全约定：所有用户可控内容只通过 textContent / 文本节点写入，绝不拼接动态 HTML。

// ---------- 纯工具函数（可供 Node 单测直接 import） ----------

// 大事件总结时间：全角冒号转半角，合法 HH:MM 归一化补零（非法值原样返回，由校验提示兜底）
export function 归一化HHMM(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/：/g, ':')
  if (!s) return ''
  const m = s.match(/^(\d{1,2}):(\d{1,2})$/)
  if (!m) return s
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return s
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

export const normalizeHHMM = 归一化HHMM

export function 是合法HHMM(raw) {
  const s = 归一化HHMM(raw)
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)
}

export const isValidHHMM = 是合法HHMM

export function formatBytes(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = n
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  if (idx === 0) return `${Math.round(value)} B`
  const fixed = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)
  return `${String(fixed).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')} ${units[idx]}`
}

export function safeText(value, fallback = '') {
  if (value === null || value === undefined || value === '') return fallback
  try {
    return String(value)
  } catch (error) {
    return fallback
  }
}

export function clampInt(value, defVal = 0, min, max) {
  const hasDef = defVal !== null && defVal !== undefined && defVal !== '' && Number.isFinite(Number(defVal))
  const fallback = hasDef ? Math.floor(Number(defVal)) : 0
  const empty = value === '' || value === null || value === undefined
  let n = empty ? fallback : Number(value)
  if (!Number.isFinite(n)) n = fallback
  n = Math.floor(n)
  const minN = min !== null && min !== undefined && min !== '' && Number.isFinite(Number(min)) ? Number(min) : null
  const maxN = max !== null && max !== undefined && max !== '' && Number.isFinite(Number(max)) ? Number(max) : null
  if (minN !== null && n < minN) n = minN
  if (maxN !== null && n > maxN) n = maxN
  return n
}

// 单一共享 ACP 状态解析器：对齐 lib/agy_acp.js getStatus() 真实结构
// （workers.group / workers.owner / sessionCount / sessions[].chatKey / totalTurns / totalTokens），
// 并保留旧版扁平字段兼容；所有计数统一走 Math.max(0, n) 口径。
export function parseAcpStatusSnapshot(acp) {
  if (!acp || typeof acp !== 'object') return null
  const asObj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {})
  const toCount = (v) => {
    if (Array.isArray(v)) return Math.max(0, v.length)
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(0, n) : 0
  }
  const 取Worker = (...候选) => {
    for (const c of 候选) {
      if (c && typeof c === 'object' && !Array.isArray(c)) return c
    }
    return {}
  }
  const 原始workers = asObj(acp.workers)
  const 群原始 = 取Worker(原始workers.group, acp.group, acp.群聊, acp.sandbox)
  const 主原始 = 取Worker(原始workers.owner, acp.owner, acp.主人, acp.master)
  const 运行中 = (w) =>
    Boolean(w.alive ?? w.running ?? w.运行中 ?? (w.state === 'ready' || w.state === 'starting'))
  const 会话数 = (w) => {
    if (w.sessionCount != null) return Math.max(0, Math.floor(Number(w.sessionCount) || 0))
    const v = w.activeSessions ?? w.活跃会话数 ?? w.sessions
    if (Array.isArray(v)) return Math.max(0, v.length)
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0
  }
  const 原始会话 = []
  if (Array.isArray(acp.sessions)) 原始会话.push(...acp.sessions)
  else if (Array.isArray(acp.activeSessions)) 原始会话.push(...acp.activeSessions)
  if (Array.isArray(群原始.sessions)) 原始会话.push(...群原始.sessions)
  if (Array.isArray(主原始.sessions)) 原始会话.push(...主原始.sessions)
  const sessions = []
  for (const s of 原始会话) {
    if (!s || typeof s !== 'object') continue
    sessions.push({
      chatKey: String(s.chatKey ?? s.chat ?? s.聊天 ?? s.title ?? '').trim(),
      acpSessionId: String(s.acpSessionId || ''),
      workerKind: s.workerKind === 'owner' ? 'owner' : s.workerKind === 'group' ? 'group' : '',
      cwd: String(s.cwd || ''),
      modelId: String(s.modelId || ''),
      turns: toCount(s.turns ?? s.轮数 ?? s.rounds),
      contextTokens: toCount(s.contextTokens ?? s.上下文tokens ?? s.tokens),
      lastUsedAt: toCount(s.lastUsedAt),
    })
  }
  return {
    enabled: acp.enabled !== false,
    workers: {
      group: {
        alive: 运行中(群原始),
        sessionCount: 会话数(群原始),
        turns: toCount(群原始.turns),
        state: String(群原始.state || ''),
      },
      owner: {
        alive: 运行中(主原始),
        sessionCount: 会话数(主原始),
        turns: toCount(主原始.turns),
        state: String(主原始.state || ''),
      },
    },
    sessions,
    totalTurns: toCount(acp.totalTurns ?? acp.累计轮数 ?? acp.turns),
    totalTokens: toCount(acp.totalTokens ?? acp.总tokens ?? acp.tokens),
  }
}

// ---------- 安全 DOM 构造原语 ----------

const SVG_NS = 'http://www.w3.org/2000/svg'
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'text', 'use'])

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue
    if (Array.isArray(child)) {
      appendChildren(node, child)
      continue
    }
    if (typeof child === 'object' && typeof child.nodeType === 'number') {
      node.appendChild(child)
      continue
    }
    node.appendChild(document.createTextNode(String(child)))
  }
}

function applyAttrs(node, attrs) {
  const pendingProps = {}
  for (const key of Object.keys(attrs)) {
    const value = attrs[key]
    if (value === null || value === undefined || value === false) continue
    if (key === 'style') {
      if (typeof value === 'string') {
        node.setAttribute('style', value)
      } else if (typeof value === 'object') {
        for (const styleKey of Object.keys(value)) {
          const styleVal = value[styleKey]
          if (styleVal === null || styleVal === undefined) continue
          if (styleKey.startsWith('--')) node.style.setProperty(styleKey, String(styleVal))
          else node.style[styleKey] = String(styleVal)
        }
      }
      continue
    }
    if (key === 'dataset' && value && typeof value === 'object') {
      for (const dataKey of Object.keys(value)) {
        if (value[dataKey] === null || value[dataKey] === undefined) continue
        node.dataset[dataKey] = String(value[dataKey])
      }
      continue
    }
    if (key === 'text') {
      node.textContent = safeText(value, '')
      continue
    }
    if (key === 'class' || key === 'className') {
      node.setAttribute('class', String(value))
      continue
    }
    if (key === 'htmlFor' || key === 'for') {
      node.setAttribute('for', String(value))
      continue
    }
    if (key === 'tabIndex') {
      node.setAttribute('tabindex', String(value))
      continue
    }
    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value)
      continue
    }
    if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected'
      || key === 'readOnly' || key === 'required' || key === 'multiple' || key === 'autofocus') {
      pendingProps[key] = value
      continue
    }
    if (value === true) {
      node.setAttribute(key, '')
      continue
    }
    node.setAttribute(key, String(value))
  }
  return pendingProps
}

function applyPendingProps(node, pendingProps) {
  for (const key of Object.keys(pendingProps)) {
    const value = pendingProps[key]
    if (key === 'value') node.value = value === null || value === undefined ? '' : String(value)
    else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly'
      || key === 'required' || key === 'multiple' || key === 'autofocus') {
      if (key in node) node[key] = Boolean(value)
      else if (value) node.setAttribute(key.toLowerCase(), '')
    }
  }
}

/**
 * 安全 DOM 构造函数：attrs 支持 class/style/dataset/onXxx/普通属性；children 支持节点、字符串、数字、嵌套数组。
 * 永不解析 HTML 字符串。
 */
export function el(tag, attrs, ...children) {
  const name = String(tag == null ? 'div' : tag)
  const isSvg = SVG_TAGS.has(name.toLowerCase())
  const node = isSvg
    ? document.createElementNS(SVG_NS, name)
    : document.createElement(name)
  let pendingProps = {}
  if (attrs && typeof attrs === 'object') {
    pendingProps = applyAttrs(node, attrs) || {}
  }
  appendChildren(node, children)
  applyPendingProps(node, pendingProps)
  return node
}

export function clearEl(node) {
  if (!node) return node
  if (typeof node.replaceChildren === 'function') node.replaceChildren()
  else {
    while (node.firstChild) node.removeChild(node.firstChild)
  }
  return node
}

/**
 * 开关行：{ label, checked, onChange, desc, muted, disabled } -> DOM 节点
 */
export function SwitchRow(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const input = el('input', {
    type: 'checkbox',
    checked: Boolean(opts.checked),
    disabled: Boolean(opts.disabled),
    onChange: (e) => {
      if (typeof opts.onChange === 'function') opts.onChange(Boolean(e && e.target ? e.target.checked : false))
    },
  })
  const wrap = el(
    'div',
    { class: `switch-row${opts.muted ? ' muted' : ''}` },
    opts.label != null ? el('span', { class: 'lab field-label' }, safeText(opts.label)) : null,
    input,
    opts.desc ? el('span', { class: 'dim field-hint' }, safeText(opts.desc)) : null,
  )
  wrap._input = input
  return wrap
}

/**
 * 字段行：{ label, children, desc, top, muted } + 额外子节点 -> DOM 节点
 */
export function FieldRow(options = {}, ...extraChildren) {
  const opts = options && typeof options === 'object' ? options : {}
  const wrap = el(
    'div',
    { class: opts.top ? 'field-row row-top' : 'field-row row', ...(opts.muted ? { style: { opacity: 0.55 } } : {}) },
    opts.label != null ? el('span', { class: 'lab field-label' }, safeText(opts.label)) : null,
  )
  if (opts.children !== undefined && opts.children !== null) appendChildren(wrap, [opts.children])
  appendChildren(wrap, extraChildren)
  if (opts.desc) wrap.appendChild(el('span', { class: 'dim field-hint' }, safeText(opts.desc)))
  return wrap
}

/**
 * 列表分隔输入框：编辑中保留本地草稿，避免刚敲分隔符（逗号或空格）就被 split/join 吞掉；失焦规范化。
 * { items, onChange, placeholder, width, desc, splitRe, joinStr, inline }
 */
export function CommaListInput(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const sep = opts.splitRe || /[,，]/
  const glue = opts.joinStr != null ? opts.joinStr : ', '
  const items = Array.isArray(opts.items) ? opts.items : []
  const parseItems = (raw) => String(raw == null ? '' : raw).split(sep).map((s) => s.trim()).filter(Boolean)
  let draft = null
  const width = opts.width
  const widthVal = typeof width === 'number'
    ? `min(${width}px, 100%)`
    : (width ? String(width) : '')
  const input = el('input', {
    type: 'text',
    class: 'input',
    placeholder: opts.placeholder || '',
    value: items.join(glue),
    style: widthVal ? { width: widthVal, maxWidth: '100%', minWidth: '0' } : null,
  })
  input.addEventListener('focus', () => {
    if (draft === null) draft = input.value
  })
  input.addEventListener('input', () => {
    draft = input.value
    if (typeof opts.onChange === 'function') opts.onChange(parseItems(draft))
  })
  input.addEventListener('blur', () => {
    const raw = draft !== null ? draft : input.value
    draft = null
    const next = parseItems(raw)
    input.value = next.join(glue)
    if (typeof opts.onChange === 'function') opts.onChange(next)
  })
  if (opts.inline && !opts.desc) return input
  const wrap = el(
    'div',
    { class: 'comma-input', style: { display: 'flex', flexDirection: 'column', gap: '3px', flex: '1 1 220px', minWidth: '0', maxWidth: '100%' } },
    input,
    opts.desc ? el('span', { class: 'dim field-hint' }, safeText(opts.desc)) : null,
  )
  wrap._input = input
  return wrap
}

/**
 * 可折叠卡片：{ title, statusNode, open, onToggle, children } -> DOM 节点
 * 传入 onToggle 时由调用方控制；不传时组件内部自行切换展开状态。
 */
export function CollapsibleCard(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  let isOpen = Boolean(opts.open)
  const btn = el('button', { type: 'button', class: 'btn sm' }, isOpen ? '收起' : '展开')
  const body = el('div', { class: 'collapsible-body' })
  if (opts.children !== undefined && opts.children !== null) appendChildren(body, [opts.children])
  body.hidden = !isOpen
  const wrap = el('div', { class: `card collapsible${isOpen ? ' open' : ''}` })
  const applyOpen = () => {
    wrap.classList.toggle('open', isOpen)
    body.hidden = !isOpen
    btn.textContent = isOpen ? '收起' : '展开'
  }
  const toggle = () => {
    const next = !isOpen
    if (typeof opts.onToggle === 'function') {
      opts.onToggle(next)
      if (opts.open === undefined) {
        isOpen = next
        applyOpen()
      }
      return
    }
    isOpen = next
    applyOpen()
  }
  const head = el(
    'div',
    {
      class: 'card-head',
      onClick: toggle,
    },
    el(
      'div',
      { class: 'card-head-left' },
      el('span', { class: 'card-head-title' }, safeText(opts.title)),
      opts.statusNode || null,
    ),
    btn,
  )
  btn.addEventListener('click', (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
    toggle()
  })
  wrap.appendChild(head)
  wrap.appendChild(body)
  wrap._body = body
  return wrap
}

/**
 * 页内子标签栏：items [{ key, label, badge? }]，active，onSelect(key)。
 * 轻量胶囊样式（.subtabs / .subtab-btn），支持 flex-wrap。
 */
export function Subtabs(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const bar = el('div', { class: 'subtabs', role: 'tablist' })
  for (const item of Array.isArray(opts.items) ? opts.items : []) {
    if (!item) continue
    const active = String(item.key) === String(opts.active)
    bar.appendChild(
      el(
        'button',
        {
          type: 'button',
          class: `subtab-btn${active ? ' active' : ''}`,
          role: 'tab',
          'aria-selected': active ? 'true' : 'false',
          onClick: () => {
            if (!active && typeof opts.onSelect === 'function') opts.onSelect(item.key)
          },
        },
        el('span', { class: 'subtab-label' }, safeText(item.label)),
        item.badge != null && item.badge !== ''
          ? el('span', { class: 'subtab-badge' }, String(item.badge))
          : null,
      ),
    )
  }
  return bar
}

const foldOpenState = new Map()

/**
 * 原生 <details> 折叠区：默认折叠，展开状态按 key 跨重绘记忆。
 * { key, title, statusNode, desc, open, className, children }
 */
export function Fold(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const key = opts.key ? String(opts.key) : ''
  const isOpen = key && foldOpenState.has(key) ? Boolean(foldOpenState.get(key)) : Boolean(opts.open)
  const summary = el(
    'summary',
    { class: 'fold-summary' },
    el('span', { class: 'fold-caret', 'aria-hidden': 'true' }, '▸'),
    el('span', { class: 'fold-title' }, safeText(opts.title)),
    opts.statusNode || null,
    opts.desc ? el('span', { class: 'dim fold-desc' }, safeText(opts.desc)) : null,
  )
  const body = el('div', { class: 'fold-body' })
  if (opts.children !== undefined && opts.children !== null) appendChildren(body, [opts.children])
  const wrap = el(
    'details',
    { class: `fold${opts.className ? ` ${String(opts.className)}` : ''}` },
    summary,
    body,
  )
  if (isOpen) wrap.setAttribute('open', '')
  if (key) {
    wrap.addEventListener('toggle', () => {
      foldOpenState.set(key, Boolean(wrap.open))
    })
  }
  wrap._body = body
  return wrap
}

/**
 * 整数输入框属性：禁止用 `|| 0` 吞掉合法 0 值；保留空串编辑态，失焦夹取到 [min, max]。
 * 签名：intInputProps(cfg, key, defVal, min, max, onChange, extraAttrs)
 */
export function intInputProps(cfg, key, defVal, min, max, onChange, extraAttrs) {
  const source = cfg && typeof cfg === 'object' ? cfg : {}
  const hasOwn = Object.prototype.hasOwnProperty.call(source, key)
  const raw = hasOwn ? source[key] : undefined
  const value = raw === '' ? '' : (raw === null || raw === undefined ? defVal : raw)
  const minN = min !== null && min !== undefined && Number.isFinite(Number(min)) ? Number(min) : undefined
  const maxN = max !== null && max !== undefined && Number.isFinite(Number(max)) ? Number(max) : undefined
  const attrs = {
    type: 'number',
    class: 'input num',
    min: minN,
    max: maxN,
    step: 1,
    value,
    onInput: (e) => {
      const text = String(e && e.target ? e.target.value : '')
      if (text === '') {
        if (typeof onChange === 'function') onChange('')
        return
      }
      const n = Number(text)
      if (Number.isFinite(n)) {
        if (typeof onChange === 'function') onChange(n)
      }
    },
    onBlur: (e) => {
      const target = e && e.target ? e.target : null
      const clamped = clampInt(target ? target.value : '', defVal, minN, maxN)
      if (target) target.value = String(clamped)
      if (raw !== clamped && typeof onChange === 'function') onChange(clamped)
    },
  }
  if (extraAttrs && typeof extraAttrs === 'object') Object.assign(attrs, extraAttrs)
  return attrs
}

export default {
  归一化HHMM,
  normalizeHHMM,
  是合法HHMM,
  isValidHHMM,
  formatBytes,
  safeText,
  clampInt,
  parseAcpStatusSnapshot,
  el,
  clearEl,
  SwitchRow,
  FieldRow,
  CommaListInput,
  CollapsibleCard,
  Subtabs,
  Fold,
  intInputProps,
}
