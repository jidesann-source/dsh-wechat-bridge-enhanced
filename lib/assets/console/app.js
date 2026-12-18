// lib/assets/console/app.js — Web 控制台入口引导
// 导航与 URL 同步、快捷键、可见性轮询、选字保护、脏态离开提醒、
// 限时 DEBUG 倒计时、工作台 iframe 懒加载保活与页面模块契约调度。

import { apiGet, apiPost, setUnauthorizedHandler, setConnectionHandler } from './api.js'
import * as store from './store.js'
import * as ui from './ui.js'
import * as overview from './pages/overview.js'
import * as personas from './pages/personas.js'
import * as capabilities from './pages/capabilities.js'
import * as memory from './pages/memory.js'
import * as ops from './pages/ops.js'

const THEME_KEY = 'dsh_wechat_bridge_console_theme'
const PAGE_MODULES = {
  overview,
  personas,
  capabilities,
  memory,
  ops,
}

const $ = (id) => document.getElementById(id)

// ---------- 页面渲染调度 ----------
let currentRenderedTab = ''
let pendingWorkbenchTab = ''
let lastToastId = 0
let debugTimer = null
let loginModalShown = false
let sidebarOpen = false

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
  return { tab, workbenchTab }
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
  try {
    const url = new URL(location.href)
    url.searchParams.set('tab', tab)
    if (tab === 'workbench' && workbenchTab) url.hash = `workbench?tab=${encodeURIComponent(workbenchTab)}`
    else url.hash = ''
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  } catch (error) {}
  if (store.getState().tab === tab) {
    renderRoute()
    updateShell(store.getState())
  } else {
    store.setTab(tab)
  }
  closeSidebar()
}

function openWorkbench(workbenchTab) {
  navigate('workbench', workbenchTab ? { tab: workbenchTab } : { keepWorkbenchTab: true })
}

// ---------- 顶栏 / 断连 / 登录 / Toast ----------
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
          ? `桥接在跑 · ${Number(bridge && bridge.运行秒) || 0}s`
          : '桥接未跑'
  }
  const btnStart = $('btnStart')
  const btnStop = $('btnStop')
  const btnSave = $('btnSave')
  const btnDiscard = $('btnDiscard')
  if (btnStart) {
    btnStart.disabled = Boolean(s.busy || s.authRequired || !bridge || running || !bridge.python)
  }
  if (btnStop) btnStop.disabled = Boolean(s.busy || s.authRequired || !running)
  if (btnSave) btnSave.disabled = Boolean(s.busy || s.saving || s.authRequired || !s.data)
  if (btnDiscard) btnDiscard.disabled = Boolean(s.busy || s.saving || s.authRequired || !s.dirty)
  const dirtyPill = $('dirtyPill')
  if (dirtyPill) dirtyPill.classList.toggle('hidden', !s.dirty)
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

// ---------- 侧栏抽屉 / 主题 ----------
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
  if (btn) btn.textContent = next === 'dark' ? '☀️ 亮色' : '🌙 暗色'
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

  const btnStart = $('btnStart')
  if (btnStart) btnStart.addEventListener('click', () => { void store.startBridge() })
  const btnStop = $('btnStop')
  if (btnStop) btnStop.addEventListener('click', () => { void store.stopBridge() })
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
    if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 's') {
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
    const { tab, workbenchTab } = parseLocationRoute()
    if (tab === 'workbench') {
      if (workbenchTab) pendingWorkbenchTab = workbenchTab
      if (store.getState().tab === 'workbench') renderRoute()
      else store.setTab('workbench')
      return
    }
    if (tab !== store.getState().tab) store.setTab(tab)
  })

  window.addEventListener('pagehide', () => {
    清除松开定时器()
    stopDebugTimer()
  })
}

function boot() {
  applyTheme(readTheme())
  setUnauthorizedHandler((info) => {
    if (!info || (info.status !== 401 && info.status !== 403)) return
    store.requireLogin(info.说 || '请先输入接口令牌登录控制台')
  })
  setConnectionHandler((info) => {
    store.setConnectionState(info)
  })
  store.subscribe(onStoreChange)
  bindUi()

  const route = parseLocationRoute()
  pendingWorkbenchTab = route.workbenchTab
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

export { navigate, openWorkbench, renderRoute, renderCurrentPage }
