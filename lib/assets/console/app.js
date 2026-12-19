// lib/assets/console/app.js — Web 控制台入口引导
// 导航与 URL 同步、侧栏折叠、全局「快速找设置」索引、快捷键、可见性轮询、
// 选字保护、脏态悬浮保存条、顶栏高度观测、限时 DEBUG 倒计时、
// 工作台 iframe 懒加载保活与页面模块契约调度。

import { apiGet, apiPost, setUnauthorizedHandler, setConnectionHandler } from './api.js'
import * as store from './store.js'
import * as ui from './ui.js'
import * as overview from './pages/overview.js'
import * as personas from './pages/personas.js'
import * as capabilities from './pages/capabilities.js'
import * as memory from './pages/memory.js'
import * as ops from './pages/ops.js'

const THEME_KEY = 'dsh_wechat_bridge_console_theme'
const SIDEBAR_KEY = 'dsh_wechat_bridge_console_sidebar_collapsed'
const PAGE_MODULES = {
  overview,
  personas,
  capabilities,
  memory,
  ops,
}

const $ = (id) => document.getElementById(id)

// ---------- 全局「快速找设置」索引（~35 条核心设置 + 关键字别名） ----------
const SETTING_INDEX = [
  { label: '总开关', keywords: '总开关 开关 发送 停用 enable', tab: 'overview', subTab: 'status', cardKey: 'overview-core' },
  { label: '试运行（只记不发）', keywords: '试运行 dry-run 演练 只记不发', tab: 'overview', subTab: 'status', cardKey: 'overview-core' },
  { label: '一键切人设', keywords: '人设 切换 一键切人设 默认会话 全部聊天', tab: 'overview', subTab: 'status', cardKey: 'overview-core' },
  { label: '默认会话 / 换新会话', keywords: '默认会话 换新 新会话 换房 会话路由', tab: 'overview', subTab: 'status', cardKey: 'overview-route' },
  { label: '按聊单独绑定', keywords: '绑定 单独绑定 聊天 会话 chat 路由 最近聊天', tab: 'overview', subTab: 'status', cardKey: 'overview-route' },
  { label: '健康摘要与待处理提醒', keywords: '健康 在线 UIA 熔断 队列 心跳 提醒 待处理', tab: 'overview', subTab: 'status', cardKey: 'overview-health' },
  { label: 'Token 用量看板', keywords: 'token 用量 消耗 缓存 看板', tab: 'overview', subTab: 'usage', cardKey: 'overview-token' },
  { label: '新手上手 & 能力体检', keywords: '体检 能力 自检 AGENTS 新手 就绪', tab: 'overview', subTab: 'usage', cardKey: 'overview-check' },
  { label: '多工作区人设与独立记忆', keywords: '人设 列表 工作区 默认人设 引擎 独立记忆 记忆桶', tab: 'personas', subTab: 'list', cardKey: 'persona-list' },
  { label: '反重力 ACP 全局设置', keywords: '反重力 agy ACP gemini 模型 保底 水位 超时 附目录', tab: 'personas', subTab: 'list', cardKey: 'persona-agy' },
  { label: '主人 / 主人显示名', keywords: '主人 wxid 显示名 身份 权限', tab: 'personas', subTab: 'trigger', cardKey: 'persona-trigger' },
  { label: '点名触发词 / 入站白名单', keywords: '点名 触发词 @ 入站 白名单 放行', tab: 'personas', subTab: 'trigger', cardKey: 'persona-trigger' },
  { label: '屏蔽规则（拉黑 / 只记不接）', keywords: '屏蔽 拉黑 只记不接 系统号 屏蔽规则 block diary', tab: 'personas', subTab: 'trigger', cardKey: 'persona-block' },
  { label: '群聊频率与常用节奏', keywords: '群上下文 频率 每小时 批量群 节奏 回复间隔', tab: 'personas', subTab: 'rhythm', cardKey: 'persona-rhythm' },
  { label: '安全防线（高级）', keywords: '外人 隔离 自适应 冷处理 AI乒乓 自动轮换 防上下文膨胀 护航', tab: 'personas', subTab: 'rhythm', cardKey: 'persona-safety' },
  { label: '内置聊天基座 / 表情标记', keywords: '聊天 基座 表情标记 单轮 发条数 轻推间隔', tab: 'capabilities', subTab: 'chat', cardKey: 'cap-chat' },
  { label: '偷表情包模式 / 待审池', keywords: 'meme sticker 偷图 偷表情包 审核 待审池 gif 表情包', tab: 'capabilities', subTab: 'chat', cardKey: 'cap-meme' },
  { label: '表情包原生 GIF 发送', keywords: 'gif 原生表情 表情包 发送 双帧', tab: 'capabilities', subTab: 'chat', cardKey: 'cap-meme' },
  { label: '网页版画图（Gemini Web）', keywords: '画图 wx_draw 绘画 Chrome CDP 视频 限额 网页模型', tab: 'capabilities', subTab: 'draw', cardKey: 'cap-draw' },
  { label: '浏览器窗口与队列维护', keywords: 'Chrome 窗口 副屏 队列 清空排队 恢复队列 停靠 拉回主屏', tab: 'capabilities', subTab: 'draw', cardKey: 'cap-draw' },
  { label: '视觉看图与语音听写', keywords: '识图 视觉 语音 听写 whisper 语音转文字', tab: 'capabilities', subTab: 'visual', cardKey: 'cap-visual' },
  { label: '反重力看图优先 / 额度', keywords: '反重力 看图 额度 模型 视觉 gemini', tab: 'capabilities', subTab: 'visual', cardKey: 'cap-visual' },
  { label: '宿主账号通道与高级参数', keywords: 'DSH 账号 宿主 辅助模型 视觉模型 语音接口 缓存 CDP 超时 通道 高级', tab: 'capabilities', subTab: 'visual', cardKey: 'cap-advanced' },
  { label: 'B 站看片登录', keywords: 'B站 哔哩哔哩 扫码 登录 bili 看片', tab: 'capabilities', subTab: 'bili', cardKey: 'cap-bili' },
  { label: '人物卡策略（外人人物卡 / 自动总结 / 清理）', keywords: '人物卡 策略 外人 自动总结 自动清理 天数', tab: 'memory', subTab: 'profiles', cardKey: 'memory-policy', openPolicy: true },
  { label: '群友人物卡', keywords: '人物卡 群友 外号 标签 记忆 档案', tab: 'memory', subTab: 'profiles', cardKey: 'memory-profiles' },
  { label: '群聊日记与自动总结策略', keywords: '日记 总结 大事件 策略 时间 私聊 清理', tab: 'memory', subTab: 'digest', cardKey: 'memory-policy', openPolicy: true },
  { label: '群聊大事件记忆库', keywords: '大事件 记忆 整理 日记 群聊 digest', tab: 'memory', subTab: 'digest', cardKey: 'memory-digest' },
  { label: '实时日志 / 日志过滤', keywords: '日志 log 实时 过滤 搜索 级别 模块 来源 范围', tab: 'ops', subTab: 'logs', cardKey: 'ops-logs' },
  { label: '诊断包 / 时间窗 / DEBUG', keywords: '诊断包 时间窗 导出 下载 DEBUG 调试 日志级别', tab: 'ops', subTab: 'logs', cardKey: 'ops-logs' },
  { label: '窗口与副屏泊车', keywords: '泊车 副屏 子窗 重新泊车 弹出缺失子窗 窗口', tab: 'ops', subTab: 'window', cardKey: 'ops-popouts' },
  { label: '窗口自动弹子窗与护航策略', keywords: '最小化 托盘 空闲 毫秒 护航 全屏 避让 副屏常驻 自动弹子窗', tab: 'ops', subTab: 'window', cardKey: 'ops-escort' },
  { label: 'Python 依赖与解释器', keywords: 'Python 依赖 解释器 venv 安装 环境', tab: 'ops', subTab: 'window', cardKey: 'ops-deps' },
  { label: '长轮询秒 / 接口令牌', keywords: '长轮询 令牌 接口 安全 网络 异常桌面通知', tab: 'ops', subTab: 'advanced', cardKey: 'ops-network' },
  { label: '配置脱敏导出 / 安全导入', keywords: '导入 导出 脱敏 迁移 配置 safe', tab: 'ops', subTab: 'advanced', cardKey: 'ops-migrate' },
  { label: '连通测试（发到微信 / 灌一条进会话）', keywords: '测试 连通 发到微信 灌一条 会话 微信', tab: 'ops', subTab: 'advanced', cardKey: 'ops-connect' },
  { label: '关于与检查更新', keywords: '版本 更新 关于 GitHub 升级', tab: 'ops', subTab: 'advanced', cardKey: 'ops-about' },
]

const TAB_TITLES = {
  overview: '总览与会话',
  personas: '人设与群管',
  capabilities: '能力与集成',
  memory: '记忆与档案',
  workbench: '表情包工作台',
  ops: '运维与诊断',
}
const SUB_TITLES = {
  overview: { status: '状态与路由', usage: '用量与体检' },
  personas: { list: '人设列表', trigger: '触发与屏蔽', rhythm: '群聊节奏与安全' },
  capabilities: { chat: '聊天与表情', draw: '画图（Gemini Web）', visual: '视觉与语音', bili: 'B 站集成' },
  memory: { profiles: '群友人物卡', digest: '群聊大事件' },
  ops: { logs: '实时日志', window: '窗口与环境', advanced: '高级与迁移' },
}

// ---------- 页面渲染调度 ----------
let currentRenderedTab = ''
let pendingWorkbenchTab = ''
let lastToastId = 0
let debugTimer = null
let loginModalShown = false
let sidebarOpen = false
let sidebarCollapsed = false
let pendingFocus = null
let highlightTimer = null
let topbarResizeObserver = null
let lastNarrow = false

function createCtx() {
  const snapshot = store.getState()
  return {
    store,
    api: { apiGet, apiPost },
    ui,
    state: snapshot,
    getState: store.getState,
    navigate,
    openWorkbench,
    showToast: store.setMessage,
    isFormEditingFocused: store.isFormEditingFocused,
    refresh: () => renderCurrentPage(),
    refreshStatus: () => refreshWidgets(),
    getTab: () => store.getState().tab,
  }
}

function renderError(container, error) {
  ui.clearEl(container)
  container.appendChild(
    ui.el(
      'div',
      { class: 'card' },
      ui.el('div', { class: 'card-title err-text' }, '页面渲染出错'),
      ui.el('div', { class: 'pre' }, String((error && error.stack) || (error && error.message) || error)),
    ),
  )
}

function renderCurrentPage() {
  const s = store.getState()
  if (s.tab === 'workbench') return
  const root = $('pageRoot')
  if (!root) return
  const mod = PAGE_MODULES[s.tab]
  ui.clearEl(root)
  if (!mod || typeof mod.renderPage !== 'function') {
    root.appendChild(ui.el('div', { class: 'empty-state' }, '该页面模块尚未注册'))
  } else {
    try {
      mod.renderPage(root, createCtx())
    } catch (error) {
      renderError(root, error)
    }
  }
  currentRenderedTab = s.tab
}

function refreshWidgets() {
  const s = store.getState()
  if (s.tab === 'workbench') return
  const root = $('pageRoot')
  const mod = PAGE_MODULES[s.tab]
  if (!root || !mod || typeof mod.refreshStatusWidgets !== 'function') return
  try {
    mod.refreshStatusWidgets(root, createCtx())
  } catch (error) {}
}

function updateNav(tab) {
  const nav = $('nav')
  if (!nav) return
  const items = nav.querySelectorAll('.nav-item')
  for (const item of items) {
    item.classList.toggle('active', item.getAttribute('data-tab') === tab)
  }
}

// ---------- 搜索定位与卡片高亮 ----------
function applyPendingFocus() {
  if (!pendingFocus) return
  const target = pendingFocus
  pendingFocus = null
  const s = store.getState()
  if (s.tab !== target.tab) return
  const root = $('pageRoot')
  if (!root) return
  const find = () => {
    let node = null
    try {
      node = root.querySelector(`[data-card-key="${String(target.cardKey || '').replace(/"/g, '')}"]`)
    } catch (error) {
      node = null
    }
    if (!node) return false
    try {
      if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } catch (error) {}
    node.classList.remove('card-highlight')
    void node.offsetWidth
    node.classList.add('card-highlight')
    if (highlightTimer !== null) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      highlightTimer = null
      try { node.classList.remove('card-highlight') } catch (error) {}
    }, 1300)
    return true
  }
  if (find()) return
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!find() && typeof setTimeout === 'function') setTimeout(find, 60)
    })
  } else {
    setTimeout(find, 30)
  }
}

// ---------- 工作台 iframe 懒加载与保活 ----------
function ensureWorkbenchFrame(requestedTab) {
  const frame = $('workbenchFrame')
  if (!frame) return
  const base = frame.getAttribute('data-src') || '/dsh-wechat-bridge/memes-workbench?embed=1'
  const wantTab = String(requestedTab || '').trim()
  const loaded = frame.getAttribute('data-loaded') === '1'
  const loadedTab = frame.getAttribute('data-loaded-tab') || ''
  let nextSrc = base
  if (wantTab) nextSrc += `&tab=${encodeURIComponent(wantTab)}`
  if (!loaded) {
    frame.setAttribute('src', nextSrc)
    frame.setAttribute('data-loaded', '1')
    frame.setAttribute('data-loaded-tab', wantTab)
  } else if (wantTab && loadedTab !== wantTab) {
    // 已在保活状态下收到明确的子页跳转（如待审池），切换 URL 直达对应子页。
    frame.setAttribute('src', nextSrc)
    frame.setAttribute('data-loaded-tab', wantTab)
  }
  const link = $('workbenchFullLink')
  if (link) {
    link.setAttribute('href', `/dsh-wechat-bridge/memes-workbench${wantTab ? `?tab=${encodeURIComponent(wantTab)}` : ''}`)
  }
  const hint = $('workbenchHint')
  if (hint) hint.textContent = loaded ? '已加载并保持状态，切页不会丢失当前筛选与滚动位置' : '首次打开后懒加载并保活，切页不会丢状态'
}

function renderRoute() {
  const s = store.getState()
  const tab = s.tab
  updateNav(tab)
  const root = $('pageRoot')
  const host = $('workbenchHost')
  if (tab === 'workbench') {
    if (root) root.classList.add('hidden')
    if (host) host.classList.remove('hidden')
    ensureWorkbenchFrame(pendingWorkbenchTab)
  } else {
    if (host) host.classList.add('hidden')
    if (root) root.classList.remove('hidden')
    renderCurrentPage()
  }
  syncDebugTimer()
}

// ---------- URL 与导航 ----------
function safeDecode(text) {
  try { return decodeURIComponent(text) } catch (error) { return text }
}

function parseLocationRoute() {
  const params = new URLSearchParams(location.search)
  const rawHash = safeDecode(String(location.hash || '').replace(/^#/, ''))
  let tab = String(params.get('tab') || '').trim()
  const sub = String(params.get('sub') || '').trim()
  let workbenchTab = ''
  if (rawHash) {
    const m = rawHash.match(/^workbench[?&:]tab=([^&]+)/i)
    if (m) {
      workbenchTab = m[1]
      if (!store.VALID_TABS.includes(tab)) tab = 'workbench'
    } else if (rawHash.startsWith('tab=')) {
      const v = rawHash.slice(4)
      if (v === 'pending') {
        tab = 'workbench'
        workbenchTab = 'pending'
      } else {
        tab = v
      }
    } else if (store.VALID_TABS.includes(rawHash)) {
      tab = rawHash
    }
  }
  if (!store.VALID_TABS.includes(tab)) tab = workbenchTab ? 'workbench' : 'overview'
  if (tab === 'workbench' && !workbenchTab && /(?:^|[?&:])tab=pending/i.test(rawHash)) {
    workbenchTab = 'pending'
  }
  return { tab, workbenchTab, subTab: sub }
}

function navigate(tab, options = {}) {
  if (!store.VALID_TABS.includes(tab)) return
  const opts = options && typeof options === 'object' ? options : {}
  let workbenchTab = ''
  if (tab === 'workbench') {
    if (opts.tab) workbenchTab = String(opts.tab).trim()
    else if (opts.keepWorkbenchTab) workbenchTab = pendingWorkbenchTab
  }
  pendingWorkbenchTab = workbenchTab
  const subTab = String(opts.subTab || '').trim()
  try {
    const url = new URL(location.href)
    url.searchParams.set('tab', tab)
    if (subTab) url.searchParams.set('sub', subTab)
    else url.searchParams.delete('sub')
    if (tab === 'workbench' && workbenchTab) url.hash = `workbench?tab=${encodeURIComponent(workbenchTab)}`
    else url.hash = ''
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  } catch (error) {}
  if (opts.openPolicy && typeof store.setMemoryPolicyOpen === 'function') store.setMemoryPolicyOpen(true)
  if (subTab) store.setSubTab(tab, subTab)
  const cardKey = String(opts.focusCard || '').trim()
  if (cardKey) pendingFocus = { tab, cardKey }
  if (store.getState().tab === tab) {
    renderRoute()
    updateShell(store.getState())
  } else {
    store.setTab(tab)
  }
  closeSidebar()
  applyPendingFocus()
}

function openWorkbench(workbenchTab) {
  navigate('workbench', workbenchTab ? { tab: workbenchTab } : { keepWorkbenchTab: true })
}

// ---------- 顶栏 / 断连 / 登录 / Toast ----------
function formatRunDuration(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  if (minutes < 60) return `${minutes}m${rest ? ` ${rest}s` : ''}`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function updateShell(s) {
  const bridge = s.data && s.data.桥接 && typeof s.data.桥接 === 'object' ? s.data.桥接 : null
  const running = Boolean(bridge && bridge.运行中)
  const statusPill = $('statusPill')
  const statusDot = $('statusDot')
  const statusText = $('statusText')
  if (statusPill) statusPill.classList.toggle('running', running && !s.authRequired)
  if (statusDot) statusDot.className = `dot${running && !s.authRequired ? ' ok' : ''}`
  if (statusText) {
    statusText.textContent = s.authRequired
      ? '未登录'
      : !s.data
        ? (s.loadingState ? '读取中…' : '未连接')
        : running
          ? `运行中 · ${formatRunDuration(bridge && bridge.运行秒)}`
          : '未运行'
  }
  const btnToggle = $('btnBridgeToggle')
  if (btnToggle) {
    btnToggle.textContent = running ? '停止' : '启动'
    btnToggle.classList.toggle('danger', running)
    btnToggle.disabled = running
      ? Boolean(s.busy || s.authRequired)
      : Boolean(s.busy || s.authRequired || !bridge || !bridge.python)
    btnToggle.title = running
      ? '停止桥接'
      : (bridge && !bridge.python ? '请先在「运维与诊断 → 窗口与环境」安装依赖或指定解释器' : '启动桥接')
  }
  const dirtyBar = $('dirtyBar')
  if (dirtyBar) dirtyBar.classList.toggle('hidden', !s.dirty)
  const btnSave = $('btnSave')
  const btnDiscard = $('btnDiscard')
  if (btnSave) btnSave.disabled = Boolean(s.busy || s.saving || s.authRequired || !s.data)
  if (btnDiscard) btnDiscard.disabled = Boolean(s.busy || s.saving || s.authRequired || !s.dirty)
  const busyIndicator = $('busyIndicator')
  if (busyIndicator) busyIndicator.classList.toggle('hidden', !(s.busy || s.saving || s.loggingIn))
  const disconnectBanner = $('disconnectBanner')
  if (disconnectBanner) disconnectBanner.classList.toggle('hidden', !s.connectionLost)
  const versionEl = $('sidebarVersion')
  if (versionEl) versionEl.textContent = s.data && s.data.版本 ? `v${s.data.版本}` : '微信桥'
  const sidebarState = $('sidebarState')
  if (sidebarState) {
    sidebarState.textContent = s.authRequired
      ? '未登录'
      : running
        ? '桥接运行中'
        : s.loaded
          ? '桥接待机'
          : '读取中…'
  }
  // 导航轻徽章：待审数 / 健康异常红点
  const pendingRaw = (() => {
    const stolen = s.stolen && typeof s.stolen === 'object' ? s.stolen : null
    const overviewInfo = s.data && s.data.偷图概览 && typeof s.data.偷图概览 === 'object' ? s.data.偷图概览 : null
    if (stolen && Array.isArray(stolen.pending) && stolen.pending.length) return stolen.pending.length
    if (stolen && stolen.pendingCount != null) return Number(stolen.pendingCount) || 0
    if (overviewInfo && overviewInfo.pendingCount != null) return Number(overviewInfo.pendingCount) || 0
    return 0
  })()
  const navBadgePending = $('navBadgePending')
  if (navBadgePending) {
    const count = Math.max(0, Math.floor(Number(pendingRaw) || 0))
    navBadgePending.textContent = count > 99 ? '99+' : String(count)
    navBadgePending.classList.toggle('hidden', count <= 0)
    navBadgePending.title = `待审池 ${count} 张`
  }
  const health = s.data && s.data.健康 && typeof s.data.健康 === 'object' ? s.data.健康 : null
  const healthBad = Boolean(
    health && !s.authRequired && (
      health.微信在线 === false
      || health.UIA存活 === false
      || (Number(health.熔断秒) || 0) > 0
      || (running && health.上报新鲜 === false)
    ),
  )
  const navDotHealth = $('navDotHealth')
  if (navDotHealth) navDotHealth.classList.toggle('hidden', !healthBad)
  syncLoginModal(s)
}

function syncLoginModal(s) {
  const modal = $('loginModal')
  if (!modal) return
  const errEl = $('loginError')
  const submit = $('loginSubmit')
  const input = $('loginToken')
  if (s.authRequired) {
    modal.classList.remove('hidden')
    if (errEl) errEl.textContent = s.authMessage || ''
    if (submit) submit.disabled = Boolean(s.loggingIn)
    if (submit) submit.textContent = s.loggingIn ? '登录中…' : '登录'
    if (!loginModalShown) {
      loginModalShown = true
      try { if (input) input.focus() } catch (error) {}
    }
  } else {
    modal.classList.add('hidden')
    loginModalShown = false
    if (errEl) errEl.textContent = ''
  }
}

function showToastFromState(s) {
  if (!s || !s.messageId || s.messageId === lastToastId) return
  lastToastId = s.messageId
  if (!s.message) return
  const container = $('toastContainer')
  if (!container) return
  const kind = s.messageKind === 'err' || s.messageKind === 'warn' || s.messageKind === 'ok' ? s.messageKind : 'info'
  const closeBtn = ui.el('button', { type: 'button', class: 'toast-close', title: '关闭' }, '×')
  const toast = ui.el(
    'div',
    { class: `toast${kind === 'info' ? '' : ` ${kind}`}`, role: 'status' },
    ui.el('div', { class: 'toast-text' }, s.message),
    closeBtn,
  )
  let removed = false
  const remove = () => {
    if (removed) return
    removed = true
    try { toast.remove() } catch (error) {}
  }
  closeBtn.addEventListener('click', remove)
  container.appendChild(toast)
  while (container.children.length > 5) container.removeChild(container.firstChild)
  setTimeout(remove, kind === 'err' ? 8000 : 5000)
}

// ---------- 页面路由与状态订阅 ----------
function onStoreChange(s, meta = {}) {
  updateShell(s)
  const reason = meta && meta.reason ? meta.reason : 'update'
  if (reason === 'message') {
    showToastFromState(s)
    return
  }
  if (reason === 'auth') {
    if (!s.authRequired) {
      renderRoute()
      if (s.loaded) syncDebugTimer()
    }
    return
  }
  if (reason === 'tab') {
    renderRoute()
    return
  }
  if (reason === 'connection') return
  if (s.tab === 'workbench') return
  const formFocused = store.isFormEditingFocused()
  if (reason === 'edit') {
    refreshWidgets()
    return
  }
  if (reason === 'logs' || reason === 'trace' || reason === 'clock') {
    if (s.tab === 'ops' && !formFocused) {
      refreshWidgets()
    } else if (formFocused) {
      refreshWidgets()
    } else if (!PAGE_MODULES[s.tab] || typeof PAGE_MODULES[s.tab].refreshStatusWidgets !== 'function') {
      renderCurrentPage()
    } else {
      refreshWidgets()
    }
    return
  }
  if (reason === 'bili' || reason === 'digests' || reason === 'stolen' || reason === 'poll') {
    if (formFocused) {
      refreshWidgets()
      return
    }
    if (s.tab === 'ops' && reason === 'poll' && PAGE_MODULES.ops && typeof PAGE_MODULES.ops.refreshStatusWidgets === 'function') {
      refreshWidgets()
      return
    }
    renderCurrentPage()
    return
  }
  // action / update / ui 等显式动作
  if (formFocused) {
    refreshWidgets()
  } else {
    renderCurrentPage()
  }
  syncDebugTimer()
}

// ---------- 限时 DEBUG 倒计时 ----------
function stopDebugTimer() {
  if (debugTimer !== null) {
    clearInterval(debugTimer)
    debugTimer = null
  }
}

function syncDebugTimer() {
  const s = store.getState()
  const hidden = typeof document !== 'undefined' && document.hidden
  const should = s.tab === 'ops' && s.debugActive && !hidden && !s.authRequired
  if (should && debugTimer === null) {
    store.tickDebugClock(Date.now())
    debugTimer = setInterval(() => {
      const cur = store.getState()
      if (cur.tab !== 'ops' || document.hidden || cur.authRequired) {
        stopDebugTimer()
        return
      }
      store.tickDebugClock(Date.now())
      if (!store.getState().debugActive) stopDebugTimer()
    }, 1000)
  } else if (!should) {
    stopDebugTimer()
  }
}

// ---------- 侧栏抽屉 / 折叠记忆 ----------
function isNarrowScreen() {
  try {
    return typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 1024px)').matches : false
  } catch (error) {
    return false
  }
}

function openSidebar() {
  sidebarOpen = true
  const sidebar = $('sidebar')
  const backdrop = $('sidebarBackdrop')
  if (sidebar) sidebar.classList.add('open')
  if (backdrop) backdrop.classList.remove('hidden')
}

function closeSidebar() {
  sidebarOpen = false
  const sidebar = $('sidebar')
  const backdrop = $('sidebarBackdrop')
  if (sidebar) sidebar.classList.remove('open')
  if (backdrop) backdrop.classList.add('hidden')
}

function readSidebarCollapsed() {
  try {
    return window.localStorage ? window.localStorage.getItem(SIDEBAR_KEY) === '1' : false
  } catch (error) {
    return false
  }
}

function writeSidebarCollapsed(v) {
  try {
    if (window.localStorage) window.localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0')
  } catch (error) {}
}

function applySidebarCollapsed(collapsed, persist) {
  sidebarCollapsed = Boolean(collapsed)
  const shell = $('appShell')
  const btn = $('sidebarCollapseBtn')
  const narrow = isNarrowScreen()
  if (shell) shell.classList.toggle('collapsed', sidebarCollapsed && !narrow)
  if (btn) {
    btn.setAttribute('aria-expanded', sidebarCollapsed ? 'false' : 'true')
    btn.setAttribute('title', sidebarCollapsed ? '展开侧栏' : '折叠侧栏')
    btn.setAttribute('aria-label', sidebarCollapsed ? '展开侧栏' : '折叠侧栏')
  }
  if (persist !== false) writeSidebarCollapsed(sidebarCollapsed)
}

function observeTopbarHeight() {
  const topbar = $('topbar')
  if (!topbar) return
  const apply = () => {
    try {
      const h = Math.ceil(topbar.getBoundingClientRect().height || 0)
      if (h > 0) document.documentElement.style.setProperty('--topbar-h', `${h}px`)
    } catch (error) {}
  }
  apply()
  if (typeof ResizeObserver === 'function' && topbarResizeObserver === null) {
    try {
      topbarResizeObserver = new ResizeObserver(apply)
      topbarResizeObserver.observe(topbar)
    } catch (error) {
      topbarResizeObserver = null
    }
  }
  window.addEventListener('resize', apply)
  try {
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
      document.fonts.ready.then(apply).catch(() => {})
    }
  } catch (error) {}
}

// ---------- 全局快速找设置（Ctrl+K） ----------
function setupSettingsSearch() {
  const input = $('settingsSearch')
  const box = $('settingsSearchResults')
  if (!input || !box) return
  let matches = []
  let activeIndex = -1

  const closeList = () => {
    box.classList.add('hidden')
    input.setAttribute('aria-expanded', 'false')
    activeIndex = -1
  }

  const choose = (entry) => {
    if (!entry) return
    input.value = ''
    closeList()
    try { input.blur() } catch (error) {}
    navigate(entry.tab, {
      subTab: entry.subTab,
      focusCard: entry.cardKey,
      openPolicy: Boolean(entry.openPolicy),
    })
  }

  const paintActive = () => {
    const buttons = box.querySelectorAll('.search-result')
    for (let i = 0; i < buttons.length; i += 1) {
      buttons[i].classList.toggle('active', i === activeIndex)
    }
  }

  const renderList = () => {
    const query = String(input.value || '').trim().toLowerCase()
    ui.clearEl(box)
    if (!query) {
      matches = []
      closeList()
      return
    }
    const terms = query.split(/\s+/).filter(Boolean)
    matches = SETTING_INDEX.filter((entry) => {
      const hay = `${entry.label} ${entry.keywords || ''}`.toLowerCase()
      return terms.every((t) => hay.includes(t))
    }).slice(0, 8)
    activeIndex = matches.length ? 0 : -1
    if (!matches.length) {
      box.appendChild(ui.el('div', { class: 'search-empty' }, '没有找到匹配的设置，换个关键词试试'))
    } else {
      matches.forEach((entry, idx) => {
        const pathParts = [TAB_TITLES[entry.tab] || entry.tab]
        const subTitle = entry.subTab && SUB_TITLES[entry.tab] ? SUB_TITLES[entry.tab][entry.subTab] : ''
        if (subTitle) pathParts.push(subTitle)
        const btn = ui.el(
          'button',
          {
            type: 'button',
            class: `search-result${idx === activeIndex ? ' active' : ''}`,
            role: 'option',
            'data-index': String(idx),
            onMouseEnter: () => { activeIndex = idx; paintActive() },
            onClick: () => choose(entry),
          },
          ui.el('span', { class: 'search-result-title' }, entry.label),
          ui.el('span', { class: 'search-result-path' }, pathParts.join(' / ')),
        )
        box.appendChild(btn)
      })
    }
    box.classList.remove('hidden')
    input.setAttribute('aria-expanded', 'true')
  }

  input.addEventListener('input', renderList)
  input.addEventListener('focus', () => { if (String(input.value || '').trim()) renderList() })
  input.addEventListener('keydown', (e) => {
    if (!e) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!matches.length) return
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      activeIndex = (activeIndex + step + matches.length) % matches.length
      paintActive()
      const activeBtn = box.querySelector('.search-result.active')
      if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
        try { activeBtn.scrollIntoView({ block: 'nearest' }) } catch (error) {}
      }
      return
    }
    if (e.key === 'Enter') {
      if (!matches.length) return
      e.preventDefault()
      choose(matches[activeIndex >= 0 ? activeIndex : 0])
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      input.value = ''
      closeList()
      try { input.blur() } catch (error) {}
    }
  })
  document.addEventListener('mousedown', (e) => {
    const wrap = input.closest ? input.closest('.nav-search-wrap') : null
    if (wrap && e && e.target && typeof wrap.contains === 'function' && wrap.contains(e.target)) return
    closeList()
  })
}

// ---------- 主题 ----------
function readTheme() {
  try {
    const saved = window.localStorage ? window.localStorage.getItem(THEME_KEY) : ''
    if (saved === 'dark' || saved === 'light') return saved
  } catch (error) {}
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark'
    }
  } catch (error) {}
  return 'light'
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light'
  document.documentElement.setAttribute('data-theme', next)
  const btn = $('btnTheme')
  if (btn) {
    btn.textContent = next === 'dark' ? '☀️' : '🌙'
    btn.title = next === 'dark' ? '切换到亮色主题' : '切换到暗色主题'
    btn.setAttribute('aria-label', next === 'dark' ? '切换到亮色主题' : '切换到暗色主题')
  }
  try {
    if (window.localStorage) window.localStorage.setItem(THEME_KEY, next)
  } catch (error) {}
  return next
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
  applyTheme(cur === 'dark' ? 'light' : 'dark')
}

// ---------- 选字保护（复制日志/文本框时暂停刷新，防闪烁与永久卡死） ----------
let 松开定时器 = null

function 清除松开定时器() {
  if (松开定时器 !== null) {
    clearTimeout(松开定时器)
    松开定时器 = null
  }
}

function 按下选字() {
  清除松开定时器()
  store.setSelecting(true)
}

function 松开选字() {
  清除松开定时器()
  松开定时器 = setTimeout(() => {
    松开定时器 = null
    store.setSelecting(false)
  }, 0)
}

function 复位选字() {
  清除松开定时器()
  store.setSelecting(false)
}

// ---------- 事件绑定 ----------
function bindUi() {
  const nav = $('nav')
  if (nav) {
    nav.addEventListener('click', (e) => {
      const target = e.target && typeof e.target.closest === 'function' ? e.target.closest('.nav-item') : null
      if (!target) return
      e.preventDefault()
      const tab = target.getAttribute('data-tab') || ''
      navigate(tab)
    })
  }
  const menuBtn = $('menuBtn')
  if (menuBtn) menuBtn.addEventListener('click', () => (sidebarOpen ? closeSidebar() : openSidebar()))
  const backdrop = $('sidebarBackdrop')
  if (backdrop) backdrop.addEventListener('click', closeSidebar)

  const collapseBtn = $('sidebarCollapseBtn')
  if (collapseBtn) {
    collapseBtn.addEventListener('click', () => {
      if (isNarrowScreen()) return
      applySidebarCollapsed(!sidebarCollapsed)
    })
  }
  const searchMini = $('sidebarSearchMini')
  if (searchMini) {
    searchMini.addEventListener('click', () => {
      applySidebarCollapsed(false)
      const input = $('settingsSearch')
      if (input) {
        try { input.focus(); input.select() } catch (error) {}
      }
    })
  }

  const btnToggle = $('btnBridgeToggle')
  if (btnToggle) {
    btnToggle.addEventListener('click', () => {
      const s = store.getState()
      const bridge = s.data && s.data.桥接 && typeof s.data.桥接 === 'object' ? s.data.桥接 : null
      if (bridge && bridge.运行中) void store.stopBridge()
      else void store.startBridge()
    })
  }
  const btnSave = $('btnSave')
  if (btnSave) btnSave.addEventListener('click', () => { void store.saveConfig() })
  const btnDiscard = $('btnDiscard')
  if (btnDiscard) btnDiscard.addEventListener('click', () => { void store.discardDraft() })
  const btnTheme = $('btnTheme')
  if (btnTheme) btnTheme.addEventListener('click', toggleTheme)
  const btnLogout = $('btnLogout')
  if (btnLogout) {
    btnLogout.addEventListener('click', () => {
      const s = store.getState()
      if (s.dirty) {
        try {
          if (typeof window.confirm === 'function' && !window.confirm('还有未保存的改动，确定退出登录吗？')) return
        } catch (error) {}
      }
      void store.logoutConsole()
    })
  }
  const btnRetry = $('btnRetryConnection')
  if (btnRetry) btnRetry.addEventListener('click', () => { void store.retryConnection() })

  const loginForm = $('loginForm')
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault()
      const input = $('loginToken')
      const token = input ? String(input.value || '') : ''
      const r = await store.loginWithToken(token)
      if (r && r.ok) {
        if (input) input.value = ''
        store.startStatePolling()
        if (store.getState().tab === 'ops') store.startLogPolling()
        renderRoute()
      }
    })
  }

  document.addEventListener('keydown', (e) => {
    if (!e) return
    const key = String(e.key || '').toLowerCase()
    if ((e.ctrlKey || e.metaKey) && key === 'k') {
      e.preventDefault()
      if (isNarrowScreen()) openSidebar()
      if (sidebarCollapsed) applySidebarCollapsed(false)
      const searchInput = $('settingsSearch')
      if (searchInput) {
        try { searchInput.focus(); searchInput.select() } catch (error) {}
      }
      return
    }
    if (e.key === 'Escape') {
      const searchInput = $('settingsSearch')
      const results = $('settingsSearchResults')
      if (searchInput && (document.activeElement === searchInput || (results && !results.classList.contains('hidden')))) {
        searchInput.value = ''
        if (results) results.classList.add('hidden')
        searchInput.setAttribute('aria-expanded', 'false')
        try { searchInput.blur() } catch (error) {}
      }
      return
    }
    if ((e.ctrlKey || e.metaKey) && key === 's') {
      if (store.getState().authRequired) return
      e.preventDefault()
      void store.saveConfig()
    }
  })

  document.addEventListener('mousedown', 按下选字)
  document.addEventListener('mouseup', 松开选字)
  window.addEventListener('blur', 复位选字)
  window.addEventListener('dragend', 复位选字)

  document.addEventListener('visibilitychange', () => {
    store.handleVisibilityChange()
    syncDebugTimer()
  })

  window.addEventListener('beforeunload', (e) => {
    if (!store.getState().dirty) return
    e.preventDefault()
    e.returnValue = ''
    return ''
  })

  window.addEventListener('hashchange', () => {
    const { tab, workbenchTab, subTab } = parseLocationRoute()
    if (subTab) store.setSubTab(tab, subTab)
    if (tab === 'workbench') {
      if (workbenchTab) pendingWorkbenchTab = workbenchTab
      if (store.getState().tab === 'workbench') renderRoute()
      else store.setTab('workbench')
      return
    }
    if (tab !== store.getState().tab) store.setTab(tab)
    else renderRoute()
  })

  window.addEventListener('resize', () => {
    const narrow = isNarrowScreen()
    if (narrow !== lastNarrow) {
      lastNarrow = narrow
      if (narrow) closeSidebar()
      applySidebarCollapsed(sidebarCollapsed, false)
    }
  })

  window.addEventListener('pagehide', () => {
    清除松开定时器()
    stopDebugTimer()
  })
}

function boot() {
  applyTheme(readTheme())
  sidebarCollapsed = readSidebarCollapsed()
  lastNarrow = isNarrowScreen()
  applySidebarCollapsed(sidebarCollapsed, false)
  observeTopbarHeight()
  setupSettingsSearch()
  setUnauthorizedHandler((info) => {
    if (!info || (info.status !== 401 && info.status !== 403)) return
    store.requireLogin(info.说 || '请先输入接口令牌登录控制台')
  })
  setConnectionHandler((info) => {
    store.setConnectionState(info)
  })
  const route = parseLocationRoute()
  pendingWorkbenchTab = route.workbenchTab
  if (route.subTab) store.setSubTab(route.tab, route.subTab)
  store.subscribe(onStoreChange)
  bindUi()

  const initial = store.getState()
  updateShell(initial)
  if (route.tab !== initial.tab) {
    store.setTab(route.tab)
  } else {
    renderRoute()
  }
  store.startStatePolling()
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot)
  } else {
    boot()
  }
}

export { navigate, openWorkbench, renderRoute, renderCurrentPage, SETTING_INDEX }
