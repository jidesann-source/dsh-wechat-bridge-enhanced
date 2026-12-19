// lib/assets/console/store.js — 微信桥 Web 控制台集中状态与动作层
// 完整迁移旧设置页 02_state_config.js 的业务动作与 R4/R5 并发/安全守卫：
// 状态代际/状态在途/状态待补拉/编辑代际、令牌独立脏态、日志与 Trace 代际、
// 选字保护、B 站扫码代际、调试倒计时与断连/登录状态。

import { apiGet, apiPost } from './api.js'

export const VALID_TABS = ['overview', 'personas', 'capabilities', 'memory', 'workbench', 'ops']
export const VALID_MEMORY_SUBS = ['profiles', 'digest']
export const VALID_CAPS_SUBS = ['chat', 'draw', 'visual', 'bili']
export const VALID_OVERVIEW_SUBS = ['status', 'usage']
export const VALID_PERSONAS_SUBS = ['list', 'trigger', 'rhythm']
export const VALID_OPS_SUBS = ['logs', 'window', 'advanced']

export const state = {
  // 远端 /state 快照（data.配置 为可编辑草稿，与旧设置页保持同构）
  data: null,
  loaded: false,
  loadingState: true,

  // 脏态与令牌独立跟踪
  dirty: false,
  nonTokenDirty: false,
  tokenNewValue: '',
  tokenClearRequested: false,

  // 操作态与提示
  busy: false,
  saving: false,
  message: '',
  messageId: 0,
  messageKind: 'info',

  // 路由/子页
  tab: 'overview',
  overviewSub: 'status',
  personasSub: 'list',
  memorySub: 'profiles',
  capsSub: 'chat',
  opsSub: 'logs',
  memoryPolicyOpen: false,
  formResetCounter: 0,
  rotateClean: false,
  digestForce: false,

  // 连接/鉴权
  connectionLost: false,
  connectionFailures: 0,
  authRequired: false,
  authMessage: '',
  loggingIn: false,

  // 调试倒计时
  nowMs: Date.now(),
  debugUntilMs: 0,
  debugRemainSec: 0,
  debugActive: false,
  调试截止: 0,
  调试剩余秒: 0,

  // 日志 / Trace / 诊断
  logFilter: {
    source: 'all',
    scope: 'memory',
    level: 'ALL',
    mod: '',
    traceId: '',
    q: '',
    sinceMs: 0,
  },
  logResult: {
    items: [],
    totalMatched: 0,
    hasMore: false,
    nextCursor: '',
    meta: null,
  },
  logLoading: false,
  logMessage: '',
  trace: null,
  traceLoading: false,
  debugBusy: false,
  diagnosticBusy: false,
  diagnosticMessage: '',
  // 诊断包时间范围（分钟）：默认最近 30 分钟；0 = 不按时间过滤，沿用最近 300 行。
  diagnosticMinutes: 30,

  // B 站看片登录
  biliStatus: null,
  biliBusy: false,
  biliQr: null,
  biliMessage: '',

  // 记忆 / 档案
  digests: null,
  digestsBusy: false,
  digestsMessage: '',
  profileBusy: false,
  summarizingWxid: '',

  // 其他动作态
  updateInfo: null,
  updateChecking: false,
  stolen: null,
  stolenBusy: false,
  stolenMessage: '',
  safeExportText: '',
  safeImportText: '',
  agyBusy: false,
  drawBusy: false,
  llmTestBusy: false,
  llmTestResult: null,
  capCheckBusy: false,
  capCheckMessage: '',
  personaSwitching: '',
}

// ---------- 并发/安全守卫引用 ----------
const mkRef = (v) => ({ current: v })

const 状态代际ref = mkRef(0)
const 状态在途ref = mkRef(false)
const 状态待补拉ref = mkRef(false)
const 编辑代际ref = mkRef(0)
const 非令牌脏ref = mkRef(false)
const 脏ref = mkRef(false)
const 卸载ref = mkRef(false)
const 令牌新值ref = mkRef('')
const 令牌清空请求ref = mkRef(false)
const 日志代际ref = mkRef(0)
const 日志在途ref = mkRef(false)
const 日志待补查ref = mkRef(false)
const 链路代际ref = mkRef(0)
const bili代际ref = mkRef(0)
const 选字中ref = mkRef(false)

export const refs = {
  状态代际ref,
  状态在途ref,
  状态待补拉ref,
  编辑代际ref,
  非令牌脏ref,
  脏ref,
  卸载ref,
  令牌新值ref,
  令牌清空请求ref,
  日志代际ref,
  日志在途ref,
  日志待补查ref,
  链路代际ref,
  bili代际ref,
  选字中ref,
}

// 模块内部可变引用
const 日志过滤ref = mkRef(state.logFilter)
const 日志结果ref = mkRef(state.logResult)
const 链路ref = mkRef(null)
let 日志拉一次ref = null
const 日志上次过滤ref = mkRef(null)

let statePollTimer = null
let logPollTimer = null
let biliPollTimer = null
let pollingStarted = false
let logsActive = false
let 人设uid序号 = 0

const subscribers = new Set()

// ---------- 订阅与通知 ----------
export function subscribe(fn) {
  if (typeof fn !== 'function') return () => {}
  subscribers.add(fn)
  return () => { subscribers.delete(fn) }
}

export function notify(reason = 'update', extra = {}) {
  const meta = { reason, ...(extra && typeof extra === 'object' ? extra : {}) }
  for (const fn of Array.from(subscribers)) {
    try { fn(state, meta) } catch (error) {}
  }
}

export function getState() {
  return state
}

// ---------- 通用小工具 ----------
export function getConfig() {
  return state.data && state.data.配置 && typeof state.data.配置 === 'object' ? state.data.配置 : {}
}

export function setMessage(text, kind = 'info') {
  const msg = text == null ? '' : String(text)
  state.message = msg
  state.messageId += 1
  state.messageKind = kind || 'info'
  if (msg) notify('message')
  return msg
}

export function clearMessage() {
  state.message = ''
  state.messageId += 1
  notify('message')
}

export function setTab(tab) {
  if (!VALID_TABS.includes(tab)) return false
  if (state.tab === tab) return true
  state.tab = tab
  notify('tab')
  return true
}

export function setMemorySub(sub) {
  if (!VALID_MEMORY_SUBS.includes(sub)) return false
  if (state.memorySub === sub) return true
  state.memorySub = sub
  notify('tab')
  return true
}

export function setCapsSub(sub) {
  if (!VALID_CAPS_SUBS.includes(sub)) return false
  if (state.capsSub === sub) return true
  state.capsSub = sub
  notify('tab')
  return true
}

export function setOverviewSub(sub) {
  if (!VALID_OVERVIEW_SUBS.includes(sub)) return false
  if (state.overviewSub === sub) return true
  state.overviewSub = sub
  notify('tab')
  return true
}

export function setPersonasSub(sub) {
  if (!VALID_PERSONAS_SUBS.includes(sub)) return false
  if (state.personasSub === sub) return true
  state.personasSub = sub
  notify('tab')
  return true
}

export function setOpsSub(sub) {
  if (!VALID_OPS_SUBS.includes(sub)) return false
  if (state.opsSub === sub) return true
  state.opsSub = sub
  notify('tab')
  return true
}

export function setMemoryPolicyOpen(v) {
  const next = Boolean(v)
  if (state.memoryPolicyOpen === next) return next
  state.memoryPolicyOpen = next
  notify('ui')
  return next
}

// 统一子标签切换入口（全局搜索 / 深链用）：tab 与 subTab 不匹配时忽略。
export function setSubTab(tab, sub) {
  const key = String(sub == null ? '' : sub)
  if (!key) return true
  if (tab === 'overview') return setOverviewSub(key)
  if (tab === 'personas') return setPersonasSub(key)
  if (tab === 'capabilities') return setCapsSub(key)
  if (tab === 'memory') return setMemorySub(key)
  if (tab === 'ops') return setOpsSub(key)
  return false
}

export function setRotateClean(v) {
  state.rotateClean = Boolean(v)
  notify('ui')
}

export function setDigestForce(v) {
  state.digestForce = Boolean(v)
  notify('ui')
}

export function setSafeImportText(text) {
  state.safeImportText = String(text == null ? '' : text)
  notify('ui')
}

export function isFormEditingFocused(rootId = 'pageRoot') {
  if (typeof document === 'undefined') return false
  const active = document.activeElement
  if (!active || typeof active.matches !== 'function') return false
  const root = typeof document.getElementById === 'function' ? document.getElementById(rootId) : null
  if (root) {
    if (active === root) return false
    if (typeof root.contains === 'function' && !root.contains(active)) return false
  }
  try {
    return active.matches('input, textarea, select')
  } catch (error) {
    return false
  }
}

// ---------- 人设稳定键与远程态规范化 ----------
function 补人设Uid(列表, 旧列表 = []) {
  if (!Array.isArray(列表)) return 列表
  const 旧序列 = Array.isArray(旧列表) ? 旧列表 : []
  const 旧按id = new Map()
  const 旧按ws = new Map()
  for (const q of 旧序列) {
    if (!q || typeof q !== 'object' || !q._uid) continue
    if (q.id) 旧按id.set(String(q.id), q._uid)
    if (q.workspaceId) 旧按ws.set(String(q.workspaceId), q._uid)
  }
  return 列表.map((p, idx) => {
    if (!p || typeof p !== 'object') return p
    if (p._uid) return p
    const 旧 = 旧序列[idx]
    const 命中 =
      (p.id && 旧按id.get(String(p.id))) ||
      (p.workspaceId && 旧按ws.get(String(p.workspaceId))) ||
      (旧 && 旧._uid && String(旧.id || '') === String(p.id || '') && String(旧.workspaceId || '') === String(p.workspaceId || '')
        ? 旧._uid
        : '')
    return { ...p, _uid: 命中 || `persona_${++人设uid序号}` }
  })
}

export function normalizeRemoteState(d, 旧人设列表 = []) {
  if (!d || typeof d !== 'object' || !d.配置 || !Array.isArray(d.配置.人设列表)) return d
  return {
    ...d,
    配置: { ...d.配置, 人设列表: 补人设Uid(d.配置.人设列表, 旧人设列表) },
  }
}

// ---------- 脏态与令牌守卫 ----------
function 设脏2(v) {
  脏ref.current = Boolean(v)
  state.dirty = Boolean(v)
  if (!v) {
    非令牌脏ref.current = false
    state.nonTokenDirty = false
  } else {
    state.nonTokenDirty = Boolean(非令牌脏ref.current)
  }
}

function 刷新脏态() {
  const next = Boolean(非令牌脏ref.current || String(state.tokenNewValue || '').trim() || state.tokenClearRequested)
  脏ref.current = next
  state.dirty = next
  state.nonTokenDirty = Boolean(非令牌脏ref.current)
}

export function setTokenValue(v) {
  const text = String(v == null ? '' : v)
  const 此前为空且无清空请求 = !令牌新值ref.current && !令牌清空请求ref.current
  编辑代际ref.current += 1
  令牌新值ref.current = text
  令牌清空请求ref.current = false
  state.tokenNewValue = text
  state.tokenClearRequested = false
  if (!text.trim()) {
    if (!此前为空且无清空请求 && !非令牌脏ref.current) 设脏2(false)
    else 刷新脏态()
  } else {
    设脏2(true)
  }
  notify('edit')
  return text
}

export function setTokenClearRequest(v) {
  编辑代际ref.current += 1
  令牌清空请求ref.current = Boolean(v)
  state.tokenClearRequested = Boolean(v)
  刷新脏态()
  notify('edit')
}

export function requestClearToken() {
  编辑代际ref.current += 1
  令牌新值ref.current = ''
  令牌清空请求ref.current = true
  state.tokenNewValue = ''
  state.tokenClearRequested = true
  设脏2(true)
  notify('edit')
}

// ---------- 调试倒计时派生 ----------
function 刷新调试派生(now = Date.now()) {
  state.nowMs = now
  const 日志摘要 = (state.data && state.data.日志摘要) || (state.logResult && state.logResult.meta) || {}
  const 调试截止 = Number(日志摘要.debugUntilMs || 0) || 0
  state.debugUntilMs = 调试截止
  const 调试剩余秒 = 调试截止 > 0
    ? Math.max(0, Math.ceil((调试截止 - now) / 1000))
    : Math.max(0, Number(日志摘要.debugRemainSec) || 0)
  state.debugRemainSec = 调试剩余秒
  state.debugActive = 调试截止 > now || 调试剩余秒 > 0
  state.调试截止 = 调试截止
  state.调试剩余秒 = 调试剩余秒
}

export function getDebugCountdown(now = Date.now()) {
  const 日志摘要 = (state.data && state.data.日志摘要) || (state.logResult && state.logResult.meta) || {}
  const 调试截止 = Number(日志摘要.debugUntilMs || 0) || 0
  const 调试剩余秒 = 调试截止 > 0
    ? Math.max(0, Math.ceil((调试截止 - now) / 1000))
    : Math.max(0, Number(日志摘要.debugRemainSec) || 0)
  return {
    截止: 调试截止,
    剩余秒: 调试剩余秒,
    进行中: 调试截止 > now || 调试剩余秒 > 0,
  }
}

export function tickDebugClock(now = Date.now()) {
  const 前剩余 = state.debugRemainSec
  const 前进行 = state.debugActive
  刷新调试派生(now)
  if (state.debugRemainSec !== 前剩余 || state.debugActive !== 前进行) {
    notify('clock')
  }
  return state.debugRemainSec
}

// ---------- 状态拉取与轮询（R4/R5 守卫） ----------
export async function loadState(opts = {}) {
  const 强制 = Boolean(opts && opts.force)
  if (卸载ref.current) return null
  if (状态在途ref.current) {
    if (强制) 状态待补拉ref.current = true
    return null
  }
  if (!强制 && typeof document !== 'undefined' && document.hidden) return null
  状态待补拉ref.current = false
  状态在途ref.current = true
  const 代 = ++状态代际ref.current
  try {
    let d = await apiGet('/state?noLogs=1', 10000)
    if (!d || !d.ok) {
      const 状态码 = Number(d && d.status) || 0
      // 鉴权失败或宿主 5xx 时绝不立刻补发全量 /state，避免雪崩。
      if (状态码 === 401 || 状态码 === 403) {
        state.authRequired = true
        if (!state.authMessage) state.authMessage = (d && d.说) || '请先输入接口令牌登录控制台'
        state.loadingState = false
        notify('auth')
        return d
      }
      if (状态码 >= 500) {
        if (!state.loaded) {
          state.loadingState = false
          notify('poll')
        }
        return d
      }
      if (卸载ref.current || 状态代际ref.current !== 代) return d
      d = await apiGet('/state', 15000)
    }
    if (!d || !d.ok) {
      if (d && (Number(d.status) === 401 || Number(d.status) === 403)) {
        state.authRequired = true
        if (!state.authMessage) state.authMessage = d.说 || '请先输入接口令牌登录控制台'
        state.loadingState = false
        notify('auth')
      } else if (!state.loaded) {
        state.loadingState = false
        notify('poll')
      }
      return d
    }
    if (状态代际ref.current !== 代 || 卸载ref.current) return d
    const 旧人设 = state.data && state.data.配置 ? state.data.配置.人设列表 : []
    // 手上有未保存改动时，只更新非配置状态，绝不覆盖本地草稿。
    const 目标 = state.data && 脏ref.current ? { ...d, 配置: state.data.配置 } : d
    state.data = normalizeRemoteState(目标, 旧人设)
    state.loaded = true
    state.loadingState = false
    state.authRequired = false
    state.authMessage = ''
    刷新调试派生(Date.now())
    notify('poll')
    return d
  } finally {
    状态在途ref.current = false
    if (状态待补拉ref.current && !卸载ref.current) {
      状态待补拉ref.current = false
      void loadState({ force: true })
    }
  }
}

function 清理状态轮询定时器() {
  if (statePollTimer) {
    clearTimeout(statePollTimer)
    statePollTimer = null
  }
}

export function scheduleStatePoll(delay = 4000) {
  if (!pollingStarted || 卸载ref.current) return
  if (typeof document !== 'undefined' && document.hidden) return
  清理状态轮询定时器()
  const timer = setTimeout(async () => {
    if (statePollTimer === timer) statePollTimer = null
    if (!pollingStarted || 卸载ref.current) return
    if (typeof document !== 'undefined' && document.hidden) return
    try {
      await loadState()
    } finally {
      if (pollingStarted && !卸载ref.current) scheduleStatePoll(4000)
    }
  }, delay)
  statePollTimer = timer
}

export function startStatePolling() {
  if (pollingStarted) return
  pollingStarted = true
  卸载ref.current = false
  scheduleStatePoll(0)
}

export function stopStatePolling() {
  pollingStarted = false
  清理状态轮询定时器()
}

// ---------- 配置编辑 / 校验 / 保存 ----------
export function markDirty(patch) {
  if (!patch || typeof patch !== 'object') return state.dirty
  编辑代际ref.current += 1
  非令牌脏ref.current = true
  if (state.data && state.data.配置 && typeof state.data.配置 === 'object') {
    state.data = { ...state.data, 配置: { ...state.data.配置, ...patch } }
  }
  设脏2(true)
  notify('edit')
  return state.dirty
}

// 兼容旧命名
export const 改配置 = markDirty

export function buildPendingConfig() {
  const cfg = { ...(getConfig() || {}) }
  const clampMap = [
    ['单轮最多发条数', 0, 0, 30],
    ['表情包轻推轮数', 4, 0, 30],
    ['热图自动偷阈值', 2, 2, 10],
    ['偷图每日上限', 10, 0, 50],
    ['反重力五小时保底', 25, 0, 95],
    ['反重力周保底', 20, 0, 95],
    ['反重力对话超时秒', 120, 30, 300],
    ['看图缓存上限', 500, 50, 5000],
    ['群上下文条数', 6, 0, 50],
    ['群回复间隔秒', 30, 0, 86400],
    ['群每小时上限', 6, 0, 1000],
    ['批最短秒', 30, 0, 600],
    ['批静默秒', 7, 0, 300],
    ['批最长秒', 90, 0, 1800],
    ['批过期秒', 120, 0, 3600],
    ['群过期秒', 90, 0, 3600],
    ['AI乒乓上限', 2, 0, 20],
    ['AI乒乓冷却秒', 300, 0, 3600],
    ['会话膨胀轮数', 50, 0, 500],
    ['轮换上下文上限', 60000, 0, 2000000],
    ['私聊轮换轮数', 70, 0, 500],
    ['轮换携带条数', 6, 0, 20],
    ['自动清理天数', 60, 0, 90],
    ['长轮询秒', 20, 0, 25],
    ['隐藏主窗弹子窗空闲毫秒', 8000, 1000, 60000],
    ['画图单图超时秒', 90, 30, 240],
    ['画图视频超时秒', 240, 60, 480],
    ['群友每日视频上限', 5, 0, 50],
  ]
  for (const [k, d, mn, mx] of clampMap) {
    const n = cfg[k] === '' || cfg[k] == null ? d : Number(cfg[k])
    cfg[k] = Number.isFinite(n) ? Math.max(mn, Math.min(mx, Math.floor(n))) : d
  }
  if (令牌清空请求ref.current) cfg.令牌 = ''
  else if (String(令牌新值ref.current || '').trim()) cfg.令牌 = String(令牌新值ref.current).trim()
  else if (cfg.令牌 === '（已设）') delete cfg.令牌
  // 提交保存前显式剥离前端临时稳定键 `_uid`，绝不写入磁盘配置。
  if (Array.isArray(cfg.人设列表)) {
    cfg.人设列表 = cfg.人设列表.map((p) => {
      if (!p || typeof p !== 'object') return p
      const 副本 = { ...p }
      delete 副本._uid
      return 副本
    })
  }
  return cfg
}

export const 构建待存配置 = buildPendingConfig

export function validateConfig(cfg) {
  const 原绑定 = Array.isArray(cfg.绑定) ? cfg.绑定 : []
  const 绑 = 原绑定.map((b) => (b && typeof b === 'object'
    ? { ...b, 聊天: String(b.聊天 == null ? '' : b.聊天).trim(), 会话: String(b.会话 == null ? '' : b.会话).trim() }
    : b))
  cfg.绑定 = 绑
  const 缺 = 绑
    .map((b, i) => ({ i: i + 1, 空: !String((b && b.聊天) || '').trim() || !String((b && b.会话) || '').trim() }))
    .filter((x) => x.空)
  if (缺.length) {
    setTab('overview')
    setOverviewSub('status')
    return `第 ${缺.map((x) => x.i).join('、')} 条绑定还缺聊天名 / 会话 —— 补上再存，或者点「删」去掉这一行`
  }
  const 已见聊天 = new Map()
  const 重复聊天 = []
  for (let i = 0; i < 绑.length; i += 1) {
    const 聊天 = String((绑[i] && 绑[i].聊天) || '').trim()
    if (!聊天) continue
    if (已见聊天.has(聊天)) 重复聊天.push({ i: i + 1, 首: 已见聊天.get(聊天) + 1, 聊天 })
    else 已见聊天.set(聊天, i)
  }
  if (重复聊天.length) {
    setTab('overview')
    setOverviewSub('status')
    const 焦点行 = 重复聊天[0].i - 1
    try {
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        setTimeout(() => {
          try {
            const 输入们 = document.querySelectorAll('input[list="wx-chat-names"]')
            const el = 输入们 && 输入们[焦点行]
            if (el && typeof el.focus === 'function') el.focus()
          } catch (error) {}
        }, 0)
      }
    } catch (error) {}
    return `第 ${重复聊天.map((x) => x.i).join('、')} 条绑定的聊天名「${重复聊天[0].聊天}」与第 ${重复聊天[0].首} 条重复，请合并或改名后再保存`
  }
  const 人设列 = Array.isArray(cfg.人设列表) ? cfg.人设列表 : []
  if (人设列.length) {
    const 残缺 = []
    const 已见id = new Map()
    const 重id = []
    for (let i = 0; i < 人设列.length; i += 1) {
      const p = 人设列[i]
      if (!p || typeof p !== 'object') {
        残缺.push({ i: i + 1, 缺: 'id/name/workspaceId' })
        continue
      }
      const id = String(p.id == null ? '' : p.id).trim()
      const name = String(p.name == null ? '' : p.name).trim()
      const workspaceId = String(p.workspaceId == null ? '' : p.workspaceId).trim()
      const 缺项 = []
      if (!id) 缺项.push('id')
      if (!name) 缺项.push('name')
      if (!workspaceId) 缺项.push('workspaceId')
      if (缺项.length) 残缺.push({ i: i + 1, 缺: 缺项.join('/') })
      if (id) {
        if (已见id.has(id)) 重id.push({ i: i + 1, 首: 已见id.get(id) + 1, id })
        else 已见id.set(id, i)
      }
    }
    if (残缺.length) {
      setTab('personas')
      setPersonasSub('list')
      return `第 ${残缺.map((x) => x.i).join('、')} 个人设缺少必填项（${残缺[0].缺}）—— id / name / workspaceId 都要填，别名等数组字段可为空数组`
    }
    if (重id.length) {
      setTab('personas')
      setPersonasSub('list')
      return `第 ${重id.map((x) => x.i).join('、')} 个人设的 id「${重id[0].id}」与第 ${重id[0].首} 个人设重复，请改成唯一 id`
    }
  }
  const 批最短 = Number(cfg.批最短秒) || 0
  const 批静默 = Number(cfg.批静默秒) || 0
  const 批最长 = Number(cfg.批最长秒) || 0
  const 批过期 = Number(cfg.批过期秒) || 0
  if (批最短 > 0 && 批最长 > 0 && 批最短 > 批最长) {
    setTab('personas')
    setPersonasSub('rhythm')
    return `「批最短秒」(${批最短}) 不能大于「批最长秒」(${批最长})`
  }
  if (批静默 > 0 && 批最长 > 0 && 批静默 > 批最长) {
    setTab('personas')
    setPersonasSub('rhythm')
    return `「批静默秒」(${批静默}) 不能大于「批最长秒」(${批最长})`
  }
  if (批最长 > 0 && 批过期 > 0 && 批最长 > 批过期) {
    setTab('personas')
    setPersonasSub('rhythm')
    return `「批最长秒」(${批最长}) 不能大于「批过期秒」(${批过期})`
  }
  if (批最短 > 0 && 批过期 > 0 && 批最短 > 批过期) {
    setTab('personas')
    setPersonasSub('rhythm')
    return `「批最短秒」(${批最短}) 不能大于「批过期秒」(${批过期})`
  }
  if (批静默 > 0 && 批过期 > 0 && 批静默 > 批过期) {
    setTab('personas')
    setPersonasSub('rhythm')
    return `「批静默秒」(${批静默}) 不能大于「批过期秒」(${批过期})`
  }
  if (cfg.每日大事件总结 === true) {
    const tm = String(cfg.大事件总结时间 || '').trim()
    const m = tm.match(/^(\d{1,2}):(\d{2})$/)
    const hh = m ? Number(m[1]) : -1
    const mm = m ? Number(m[2]) : -1
    if (!m || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      setTab('memory')
      setMemorySub('digest')
      setMemoryPolicyOpen(true)
      return `「大事件总结时间」格式不对（${tm || '空'}），请填 HH:MM（00:00~23:59）`
    }
    cfg.大事件总结时间 = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
  }
  return ''
}

export const 校验配置可保存 = validateConfig

export async function saveConfig() {
  if (!state.data || !state.data.配置) return { ok: false, 说: '状态尚未加载完成' }
  const 待存 = buildPendingConfig()
  const 错 = validateConfig(待存)
  if (错) {
    setMessage(错, 'err')
    return { ok: false, 说: 错 }
  }
  const 保存前代际 = 编辑代际ref.current
  state.busy = true
  state.saving = true
  notify('action')
  try {
    const r = await apiPost('/save', 待存)
    if (r && r.ok) {
      if (保存前代际 === 编辑代际ref.current) {
        状态代际ref.current += 1
        const 旧人设 = state.data && state.data.配置 ? state.data.配置.人设列表 : []
        state.data = normalizeRemoteState(r, 旧人设)
        设脏2(false)
        令牌新值ref.current = ''
        令牌清空请求ref.current = false
        state.tokenNewValue = ''
        state.tokenClearRequested = false
        state.formResetCounter += 1
        刷新调试派生(Date.now())
      }
      setMessage(r.说 || '保存好了', 'ok')
    } else {
      setMessage('保存失败：' + ((r && r.说) || '未知'), 'err')
    }
    return r
  } finally {
    state.busy = false
    state.saving = false
    notify('action')
  }
}

export async function discardDraft() {
  编辑代际ref.current += 1
  设脏2(false)
  令牌新值ref.current = ''
  令牌清空请求ref.current = false
  state.tokenNewValue = ''
  state.tokenClearRequested = false
  state.formResetCounter += 1
  notify('edit')
  await loadState({ force: true })
  setMessage('已放弃未保存的改动，恢复为当前生效配置', 'info')
}

export async function generateAgents(workspaceId = '') {
  state.capCheckBusy = true
  notify('action')
  try {
    const wid = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    const r = await apiPost('/ensure-agents', wid ? { workspaceId: wid } : {}, 20000)
    state.capCheckMessage = (r && r.说) || (r && r.ok ? '已写入 AGENTS.md 模板' : '写入失败')
    if (wid) setMessage(state.capCheckMessage, r && r.ok ? 'ok' : 'err')
    else setMessage(state.capCheckMessage, r && r.ok ? 'ok' : 'err')
    if (r && r.ok) void loadState({ force: true })
    return r
  } finally {
    state.capCheckBusy = false
    notify('action')
  }
}

// ---------- 桥接启停 / 快捷控制 ----------
export async function installDeps() {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/bridge/install', {}, 120000)
    setMessage((r && r.说) || '', r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.busy = false
    notify('action')
    void loadState({ force: true })
  }
}

export async function startBridge() {
  state.busy = true
  notify('action')
  try {
    // 起桥要挑 Python / 验 venv，慢机器上可能超过 12 秒，单独放宽到 35 秒。
    const r = await apiPost('/bridge/start', {}, 35000)
    setMessage((r && r.说) || '', r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.busy = false
    notify('action')
    void loadState({ force: true })
  }
}

export async function stopBridge() {
  state.busy = true
  notify('action')
  try {
    // 点停之前先把未保存的脏配置落盘，避免停桥后丢失改动。
    if (脏ref.current && state.data && state.data.配置) {
      const 待存 = buildPendingConfig()
      const 错 = validateConfig(待存)
      if (错) {
        setMessage(错, 'err')
        return { ok: false, 说: 错 }
      }
      const 保存前代际 = 编辑代际ref.current
      const s = await apiPost('/save', 待存)
      if (!s || !s.ok) {
        setMessage('保存失败，已取消停止：' + ((s && s.说) || '未知'), 'err')
        return s
      }
      if (保存前代际 === 编辑代际ref.current) {
        状态代际ref.current += 1
        const 旧人设 = state.data && state.data.配置 ? state.data.配置.人设列表 : []
        state.data = normalizeRemoteState(s, 旧人设)
        设脏2(false)
        令牌新值ref.current = ''
        令牌清空请求ref.current = false
        state.tokenNewValue = ''
        state.tokenClearRequested = false
        state.formResetCounter += 1
      }
    }
    const r = await apiPost('/bridge/stop')
    setMessage((r && r.说) || '', r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.busy = false
    notify('action')
    void loadState({ force: true })
  }
}

export async function testSend() {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/test-send', {})
    setMessage((r && r.说) || '', r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function testInbound() {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/test-inbound', {})
    setMessage((r && r.说) || '', r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function checkUpdate() {
  state.updateChecking = true
  notify('action')
  try {
    const d = await apiGet('/check-update')
    state.updateInfo = d || { ok: false, 说: '没拿到结果' }
    return state.updateInfo
  } finally {
    state.updateChecking = false
    notify('action')
  }
}

export async function testLlm() {
  state.llmTestBusy = true
  state.llmTestResult = null
  notify('action')
  try {
    const r = await apiPost('/llm-test', {}, 20000)
    state.llmTestResult = r || { ok: false, 说: '请求超时或宿主无响应' }
    return state.llmTestResult
  } finally {
    state.llmTestBusy = false
    notify('action')
  }
}

export async function cancelReminder(rid) {
  const id = String(rid || '').trim()
  if (!id) return null
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/reminders/cancel', { id })
    if (r && r.ok) {
      状态代际ref.current += 1
      if (state.data) {
        const 原列 = Array.isArray(state.data.提醒列表) ? state.data.提醒列表 : []
        const 新列 = 原列.filter((x) => x && x.id !== id)
        state.data = {
          ...state.data,
          提醒列表: 新列,
          健康: state.data.健康 ? { ...state.data.健康, 待触发提醒数: 新列.length } : state.data.健康,
        }
      }
      setMessage(`已取消定时提醒 #${id}`, 'ok')
    } else {
      setMessage((r && r.说) || '取消提醒失败', 'err')
    }
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function reparkPopouts() {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/bridge/command', { action: 'repark_popouts' })
    setMessage((r && r.说) || (r && r.ok ? '已下发重新泊车副屏指令' : '下发指令失败'), r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function ensurePopouts() {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/bridge/command', { action: 'ensure_popouts' })
    setMessage((r && r.说) || (r && r.ok ? '已下发弹出缺失子窗指令' : '下发指令失败'), r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

// ---------- 换新会话 / 切人设 ----------
export async function rotateSession(目标, opts = {}) {
  const 标 = String(目标 || '').trim()
  if (!标) return null
  const 清空 = opts && opts.clean !== undefined ? Boolean(opts.clean) : Boolean(state.rotateClean)
  const 是全换 = 标 === '__all__'
  const 是默认 = 标 === '__default__'
  if (是全换) {
    try {
      if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        const 模式文 = 清空 ? '纯清空重开（不带旧对话）' : '保留交接记忆'
        if (!window.confirm(`确定为所有已保存的绑定会话和默认会话一键换新吗？\n当前模式：${模式文}；旧会话都会原样留档不删。`)) {
          return null
        }
      }
    } catch (error) {}
  }
  state.busy = true
  notify('action')
  try {
    const body = 是全换
      ? { target: 'all', clean: 清空, useDefaultModel: true }
      : 是默认
        ? { target: 'default', clean: 清空, useDefaultModel: true }
        : { chat: 标, clean: 清空, useDefaultModel: true }
    const r = await apiPost('/rotate', body, 是全换 ? 60000 : 25000)
    if (r && (r.ok || r.partial)) {
      // 仅局部同步已切换的新 sessionId，绝不覆盖用户手上未保存的其他草稿字段
      const 成功项 = Array.isArray(r.results) ? r.results.filter((x) => x && x.ok && x.sessionId) : (r.sessionId ? [r] : [])
      if (成功项.length && state.data && state.data.配置) {
        状态代际ref.current += 1
        const 旧配置 = state.data.配置
        let 新默认 = 旧配置.默认会话
        let 新绑定 = Array.isArray(旧配置.绑定) ? 旧配置.绑定.slice() : []
        for (const item of 成功项) {
          if (item.target === 'default' || item.chat === '默认会话') {
            新默认 = item.sessionId
          } else if (item.chat) {
            新绑定 = 新绑定.map((b) => (b.聊天 === item.chat ? { ...b, 会话: item.sessionId } : b))
          }
        }
        state.data = { ...state.data, 配置: { ...旧配置, 默认会话: 新默认, 绑定: 新绑定 } }
      }
    }
    setMessage(
      (r && r.说)
        || (r && r.ok
          ? (是全换 ? '已全部换新会话' : 是默认 ? '已为「默认会话」换新会话' : `已为「${标}」换新会话`)
          : '换房失败'),
      r && r.ok ? 'ok' : 'err',
    )
    void loadState({ force: true })
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function switchPersona({ personaId = '', target = 'default', chat = '', useDefault = false } = {}) {
  const pid = String(personaId || '').trim()
  if (!pid && !useDefault) return null
  const 是全切 = target === 'all'
  const 是默认 = target === 'default' && !chat
  if (是全切) {
    try {
      if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        if (!window.confirm('确定将全部已保存的绑定会话和默认会话统一切换到该人设工作区吗？旧会话都会原样留档不删。')) {
          return null
        }
      }
    } catch (error) {}
  }
  state.personaSwitching = `${target}:${chat || ''}:${pid || 'default'}`
  state.busy = true
  notify('action')
  try {
    const r = await apiPost(
      '/persona/switch',
      {
        personaId: pid,
        target: chat ? 'current' : target,
        chat,
        useDefault,
        useDefaultModel: true,
      },
      是全切 ? 60000 : 25000,
    )
    if (r && (r.ok || r.partial)) {
      const 成功项 = Array.isArray(r.results) ? r.results.filter((x) => x && x.ok && x.sessionId) : (r.sessionId ? [r] : [])
      if (成功项.length && state.data && state.data.配置) {
        状态代际ref.current += 1
        const 旧配置 = state.data.配置
        let 新默认 = 旧配置.默认会话
        let 新绑定 = Array.isArray(旧配置.绑定) ? 旧配置.绑定.slice() : []
        for (const item of 成功项) {
          if (item.target === 'default' || item.chat === '默认会话') {
            新默认 = item.sessionId
          } else if (item.chat) {
            const 已有 = 新绑定.some((b) => b.聊天 === item.chat)
            新绑定 = 已有
              ? 新绑定.map((b) => (b.聊天 === item.chat ? { ...b, 会话: item.sessionId } : b))
              : 新绑定.concat([{ 聊天: item.chat, 会话: item.sessionId }])
          }
        }
        state.data = { ...state.data, 配置: { ...旧配置, 默认会话: 新默认, 绑定: 新绑定 } }
      }
    }
    setMessage(
      (r && r.说) || (r && r.ok ? (是默认 ? '已切换默认会话人设' : '已切换人设') : '切换人设失败'),
      r && r.ok ? 'ok' : 'err',
    )
    void loadState({ force: true })
    return r
  } finally {
    state.busy = false
    state.personaSwitching = ''
    notify('action')
  }
}

export async function refreshAgyQuota() {
  state.agyBusy = true
  notify('action')
  try {
    const r = await apiPost('/agy/refresh', {})
    if (r && r.ok) {
      状态代际ref.current += 1
      const 旧人设 = state.data && state.data.配置 ? state.data.配置.人设列表 : []
      const 目标 = state.data && 脏ref.current ? { ...r, 配置: state.data.配置 } : r
      state.data = normalizeRemoteState(目标, 旧人设)
      setMessage(r.说 || '反重力额度已刷新', 'ok')
    } else {
      setMessage((r && r.说) || '刷新反重力额度失败', 'err')
    }
    return r
  } finally {
    state.agyBusy = false
    notify('action')
  }
}

async function 画图动作(path, body, fallbackOkMsg, fallbackFailMsg) {
  state.drawBusy = true
  notify('action')
  try {
    const r = await apiPost(path, body || {})
    if (r) {
      状态代际ref.current += 1
      if (state.data) {
        state.data = {
          ...state.data,
          画图: r.画图 || state.data.画图,
          ...(r.视频配额 ? { 视频配额: r.视频配额 } : {}),
        }
      }
      setMessage(r.说 || (r.ok ? fallbackOkMsg : fallbackFailMsg), r.ok ? 'ok' : 'err')
    }
    return r
  } finally {
    state.drawBusy = false
    notify('action')
  }
}

export function detectDrawStatus() {
  return 画图动作('/draw/status', {}, '画图浏览器已检测', '检测画图状态失败')
}

export function resumeDrawQueue(force = false) {
  return 画图动作('/draw/resume', { force }, '画图队列已恢复', '尚未恢复画图队列')
}

export function clearDrawQueue() {
  return 画图动作('/draw/cancel', {}, '已清空画图排队', '清空画图队列失败')
}

export function launchDrawBrowser() {
  return 画图动作('/draw/launch', {}, '已启动专用 Chrome', '启动专用 Chrome 失败')
}

export function focusDrawWindow() {
  return 画图动作('/draw/focus', {}, '已将画图窗口拉回主屏', '拉回主屏失败')
}

export function parkDrawWindow() {
  return 画图动作('/draw/park', {}, '已将画图窗口停靠到 3 号副屏', '停靠副屏失败')
}

// ---------- 日志 / Trace / 限时 DEBUG / 诊断包 ----------
function 日志查询串(过滤, 覆盖 = {}) {
  const f = { ...(过滤 || {}), ...(覆盖 || {}) }
  const 片 = []
  const 加 = (k, v) => {
    if (v === undefined || v === null || String(v) === '') return
    片.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
  }
  加('source', f.source || 'all')
  加('scope', f.scope === 'disk' ? 'disk' : 'memory')
  加('level', f.level || 'ALL')
  加('mod', f.mod || '')
  加('traceId', f.traceId || '')
  加('q', f.q || '')
  if (Number(f.sinceMs) > 0) 加('sinceMs', Math.floor(Number(f.sinceMs)))
  加('limit', Number(f.limit) > 0 ? Math.floor(Number(f.limit)) : 150)
  if (覆盖 && 覆盖.cursor !== undefined) 加('cursor', 覆盖.cursor)
  return 片.join('&')
}

export async function fetchLogs(覆盖 = {}, 选项 = {}) {
  const 当 = 日志过滤ref.current
  const 覆盖副本 = { ...(覆盖 || {}) }
  const 游标 = 覆盖副本.cursor !== undefined ? 覆盖副本.cursor : ''
  const 代 = ++日志代际ref.current
  state.logLoading = true
  notify('logs')
  try {
    const d = await apiGet('/logs/query?' + 日志查询串(当, { ...覆盖副本, cursor: 游标 }))
    if (代 !== 日志代际ref.current) return d
    if (!d || !d.ok) {
      state.logMessage = (d && d.说) || '日志查询失败'
      notify('logs')
      return d
    }
    const 新项 = Array.isArray(d.items) ? d.items : []
    let 合并 = 新项
    if (选项 && 选项.appendOlder && state.logResult && Array.isArray(state.logResult.items) && state.logResult.items.length) {
      const 见过 = new Set()
      合并 = []
      for (const x of [...新项, ...state.logResult.items]) {
        const k = `${x.source || ''}|${x.seq || ''}|${x.ts || ''}|${x.msg || ''}`
        if (见过.has(k)) continue
        见过.add(k)
        合并.push(x)
      }
    }
    const 新结果 = {
      items: 合并,
      totalMatched: Number(d.totalMatched || 0),
      hasMore: Boolean(d.hasMore),
      nextCursor: String(d.nextCursor || ''),
      meta: d.meta || null,
    }
    state.logResult = 新结果
    日志结果ref.current = 新结果
    if (d.meta) {
      if (state.data) {
        state.data = { ...state.data, 日志摘要: { ...(state.data.日志摘要 || {}), ...d.meta } }
      }
      刷新调试派生(Date.now())
    }
    state.logMessage = 新项.length ? '' : '当前过滤条件下没有日志'
    notify('logs')
    return d
  } finally {
    if (代 === 日志代际ref.current) {
      state.logLoading = false
      notify('logs')
    }
  }
}

function 日志过滤快照(f) {
  return {
    source: f.source,
    scope: f.scope,
    level: f.level,
    mod: f.mod,
    traceId: f.traceId,
    q: f.q,
    sinceMs: f.sinceMs,
  }
}

export function setLogFilter(patch = {}) {
  const 上一 = 日志过滤ref.current
  const 新 = { ...上一, ...(patch || {}) }
  日志过滤ref.current = 新
  state.logFilter = 新
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'traceId') && !patch.traceId) {
    链路代际ref.current += 1
    state.trace = null
    链路ref.current = null
  }
  let 首次延迟 = 0
  const 上一快照 = 日志上次过滤ref.current
  const 当前快照 = 日志过滤快照(新)
  日志上次过滤ref.current = 当前快照
  if (上一快照) {
    const 非文本变化 =
      上一快照.source !== 当前快照.source
      || 上一快照.scope !== 当前快照.scope
      || 上一快照.level !== 当前快照.level
      || 上一快照.sinceMs !== 当前快照.sinceMs
    const 文本变化 =
      上一快照.mod !== 当前快照.mod
      || 上一快照.traceId !== 当前快照.traceId
      || 上一快照.q !== 当前快照.q
    if (文本变化 && !非文本变化) 首次延迟 = 250
  }
  if (logsActive) {
    scheduleLogPoll(首次延迟, 新.scope === 'memory')
  }
  notify('logs')
}

export async function refreshLogs() {
  state.logMessage = ''
  return await fetchLogs({ cursor: '' })
}

export function clearLogScreen() {
  setLogFilter({ sinceMs: Date.now() })
}

export async function loadOlderLogs() {
  const 当前 = 日志结果ref.current
  if (!当前 || !当前.hasMore || !当前.nextCursor) return null
  return await fetchLogs({ cursor: 当前.nextCursor }, { appendOlder: true })
}

export async function fetchTrace(traceId) {
  const tid = String(traceId || '').trim()
  if (!tid) return null
  setLogFilter({ traceId: tid, q: '' })
  const 代 = ++链路代际ref.current
  state.traceLoading = true
  notify('trace')
  try {
    const d = await apiGet('/logs/trace?traceId=' + encodeURIComponent(tid))
    if (卸载ref.current || 代 !== 链路代际ref.current) return d
    if (d && d.ok) {
      state.trace = d
      链路ref.current = d
      state.logMessage = ''
    } else {
      state.logMessage = (d && d.说) || '链路时间线查询失败'
    }
    notify('trace')
    return d
  } finally {
    if (代 === 链路代际ref.current) {
      state.traceLoading = false
      notify('trace')
    }
  }
}

// 兼容旧命名
export const 看链路 = fetchTrace

export function exitTrace() {
  链路代际ref.current += 1
  state.trace = null
  链路ref.current = null
  state.traceLoading = false
  setLogFilter({ traceId: '' })
  notify('trace')
}

export async function setLogLevel(input, extra) {
  let body = {}
  if (typeof input === 'number') body = { debugMinutes: Math.floor(input) }
  else if (typeof input === 'string') body = { level: input.trim().toUpperCase() }
  else if (input && typeof input === 'object') body = { ...input }
  if (extra && typeof extra === 'object') body = { ...body, ...extra }
  if (Object.prototype.hasOwnProperty.call(body, 'debugMinutes')) {
    const n = Number(body.debugMinutes)
    if (!Number.isFinite(n) || n < 0 || n > 60) {
      setMessage('限时 DEBUG 分钟数需在 0~60 之间', 'warn')
      return null
    }
    body.debugMinutes = Math.floor(n)
  }
  state.debugBusy = true
  notify('logs')
  try {
    const r = await apiPost('/logs/level', body, 15000)
    if (r && r.ok) {
      if (r.日志摘要) {
        状态代际ref.current += 1
        if (state.data) {
          state.data = { ...state.data, 日志摘要: { ...(state.data.日志摘要 || {}), ...r.日志摘要 } }
        }
        刷新调试派生(Date.now())
      }
      setMessage(r.说 || '日志级别已更新', 'ok')
    } else {
      setMessage((r && r.说) || '切换日志级别失败', 'err')
    }
    return r
  } finally {
    state.debugBusy = false
    notify('logs')
  }
}

/** 诊断包时间范围文案：与 store 的 diagnosticMinutes 取值一一对应。 */
export function diagnosticRangeLabel(minutes) {
  const m = Math.floor(Number(minutes))
  if (!Number.isFinite(m) || m <= 0) return '全部'
  if (m === 60) return '最近 1 小时'
  if (m === 180) return '最近 3 小时'
  return `最近 ${m} 分钟`
}

export function setDiagnosticMinutes(value) {
  const n = Math.floor(Number(value))
  const mins = Number.isFinite(n) ? Math.max(0, Math.min(1440, n)) : 30
  state.diagnosticMinutes = mins
  notify('action')
  return mins
}

export async function buildDiagnostic(format = 'txt', download = true, opts = {}) {
  const fmt = format === 'json' ? 'json' : 'txt'
  const 原始分钟 = opts && opts.sinceMinutes !== undefined && opts.sinceMinutes !== null
    ? Number(opts.sinceMinutes)
    : Number(state.diagnosticMinutes)
  const minutes = Number.isFinite(原始分钟) ? Math.max(0, Math.min(1440, Math.floor(原始分钟))) : 30
  const rangeText = diagnosticRangeLabel(minutes)
  state.diagnosticBusy = true
  state.diagnosticMessage = ''
  notify('action')
  try {
    const tid = String(
      (链路ref.current && 链路ref.current.traceId)
      || (日志过滤ref.current && 日志过滤ref.current.traceId)
      || '',
    ).trim()
    const 请求体 = minutes > 0
      ? { format: fmt, lines: 500, sinceMinutes: minutes, traceId: tid, maskChatText: true }
      : { format: fmt, lines: 300, traceId: tid, maskChatText: true }
    const r = await apiPost('/diagnostics/bundle', 请求体, 45000)
    if (!r || !r.ok) {
      state.diagnosticMessage = (r && r.说) || '生成诊断包失败'
      return r
    }
    const content = String(r.content || '')
    if (download) {
      try {
        if (
          typeof document !== 'undefined'
          && typeof Blob !== 'undefined'
          && typeof URL !== 'undefined'
          && typeof URL.createObjectURL === 'function'
        ) {
          const blob = new Blob(
            [content],
            { type: r.contentType || (fmt === 'json' ? 'application/json' : 'text/plain') },
          )
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = r.filename || `wxbridge-diag.${fmt}`
          document.body.appendChild(a)
          a.click()
          a.remove()
          setTimeout(() => { try { URL.revokeObjectURL(url) } catch (error) {} }, 1000)
        }
      } catch (error) {}
      state.diagnosticMessage = `已下载脱敏诊断包：${r.filename || ''}（${rangeText}）`
    } else {
      let copied = false
      try {
        if (
          typeof navigator !== 'undefined'
          && navigator.clipboard
          && typeof navigator.clipboard.writeText === 'function'
        ) {
          await navigator.clipboard.writeText(content)
          copied = true
        }
      } catch (error) {}
      state.diagnosticMessage = copied
        ? `脱敏诊断包已生成并复制到剪贴板（${rangeText}）`
        : `脱敏诊断包已生成（${rangeText}，可改用下载 .txt / .json）`
    }
    return r
  } finally {
    state.diagnosticBusy = false
    notify('action')
  }
}

export const exportDiagnosticBundle = buildDiagnostic

// ---------- 日志轮询与选字保护 ----------
async function pollLogsOnce() {
  if (卸载ref.current) return
  if (日志在途ref.current) {
    日志待补查ref.current = true
    return
  }
  if (typeof document !== 'undefined' && document.hidden) return
  if (选字中ref.current) return
  try {
    if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
      const sel = window.getSelection()
      if (sel && String(sel).trim()) return
    }
  } catch (error) {}
  日志在途ref.current = true
  try {
    await fetchLogs({ cursor: '' })
  } finally {
    日志在途ref.current = false
    if (日志待补查ref.current && !卸载ref.current) {
      日志待补查ref.current = false
      const 最新拉一次 = 日志拉一次ref
      if (typeof 最新拉一次 === 'function') {
        setTimeout(() => { void 最新拉一次() }, 0)
      }
    }
  }
}
日志拉一次ref = pollLogsOnce

function 清理日志轮询定时器() {
  if (logPollTimer) {
    clearTimeout(logPollTimer)
    logPollTimer = null
  }
}

export function scheduleLogPoll(delay = 4000, continuePoll) {
  if (!logsActive || 卸载ref.current) return
  if (typeof document !== 'undefined' && document.hidden) return
  清理日志轮询定时器()
  const 继续 = continuePoll === undefined ? state.logFilter.scope === 'memory' : Boolean(continuePoll)
  const timer = setTimeout(async () => {
    if (logPollTimer === timer) logPollTimer = null
    if (!logsActive || 卸载ref.current) return
    if (typeof document !== 'undefined' && document.hidden) return
    try {
      await pollLogsOnce()
    } finally {
      if (继续 && logsActive && state.logFilter.scope === 'memory' && !卸载ref.current) {
        scheduleLogPoll(4000, true)
      }
    }
  }, delay)
  logPollTimer = timer
}

export function startLogPolling() {
  logsActive = true
  日志上次过滤ref.current = 日志过滤快照(日志过滤ref.current)
  scheduleLogPoll(0, 日志过滤ref.current.scope === 'memory')
}

export function stopLogPolling() {
  logsActive = false
  清理日志轮询定时器()
  日志代际ref.current += 1
}

export function setSelecting(v) {
  选字中ref.current = Boolean(v)
}

export function isSelecting() {
  return 选字中ref.current
}

// ---------- 脱敏配置导出 / 安全导入 ----------
export async function exportSafeConfig() {
  state.busy = true
  notify('action')
  try {
    const r = await apiGet('/config/export-safe')
    if (r && r.ok && r.payload) {
      const text = JSON.stringify(r.payload, null, 2)
      state.safeExportText = text
      let copied = false
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          copied = true
        }
      } catch (error) {}
      setMessage(
        copied ? '脱敏配置已生成并复制到剪贴板（已自动剥离密钥/主人/绑定）' : '脱敏配置已生成（见下方文本框）',
        copied ? 'ok' : 'info',
      )
      return r
    } else {
      setMessage((r && r.说) || '导出失败', 'err')
      return r
    }
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function importSafeConfig(rawInput) {
  const raw = String(rawInput !== undefined ? rawInput : state.safeImportText || '').trim()
  if (!raw) {
    setMessage('请先粘贴要导入的脱敏配置 JSON', 'warn')
    return { ok: false, 说: '请先粘贴要导入的脱敏配置 JSON' }
  }
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    const msg = 'JSON 格式不对：' + String((error && error.message) || error)
    setMessage(msg, 'err')
    return { ok: false, 说: msg }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const msg = '脱敏配置必须是一个 JSON 对象（不能是数组或空值）'
    setMessage(msg, 'err')
    return { ok: false, 说: msg }
  }
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/config/import-safe', { payload: parsed })
    if (r && r.ok) {
      状态代际ref.current += 1
      const 旧人设 = state.data && state.data.配置 ? state.data.配置.人设列表 : []
      state.data = normalizeRemoteState(r, 旧人设)
      设脏2(false)
      令牌新值ref.current = ''
      令牌清空请求ref.current = false
      state.tokenNewValue = ''
      state.tokenClearRequested = false
      state.formResetCounter += 1
      state.safeImportText = ''
      setMessage(r.说 || '导入成功', 'ok')
    } else {
      setMessage((r && r.说) || '导入失败', 'err')
    }
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

// ---------- 记忆 / 档案 ----------
export async function fetchDigests() {
  const d = await apiPost('/digests', { action: 'list' }, 30000)
  if (d && d.ok) {
    state.digests = d
    state.digestsMessage = ''
  } else {
    state.digestsMessage = (d && d.说) || '大事件记忆加载失败'
  }
  notify('digests')
  return d
}

export async function refreshDigests() {
  state.digestsBusy = true
  notify('action')
  try {
    return await fetchDigests()
  } finally {
    state.digestsBusy = false
    notify('action')
  }
}

export async function runDigests(extra = {}) {
  state.digestsBusy = true
  notify('action')
  try {
    const body = { action: 'run', days: 5, force: state.digestForce, ...(extra || {}) }
    const r = await apiPost('/digests', body, 30000)
    state.digestsMessage = (r && r.说) || (r && r.ok ? '整理完成' : '整理失败')
    if (r && r.groups) state.digests = r
    else await fetchDigests()
    setMessage(state.digestsMessage, r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.digestsBusy = false
    notify('action')
  }
}

export async function deleteDigestDate(group, date, fileKey = '') {
  try {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm(`确定删除「${group}」${date} 的大事件记忆？`)) return null
    }
  } catch (error) {}
  state.digestsBusy = true
  notify('action')
  try {
    const r = await apiPost('/digests', { action: 'delete_date', group, fileKey, date }, 30000)
    state.digestsMessage = (r && r.说) || (r && r.ok ? '已删除' : '删除失败')
    if (r && r.groups) state.digests = r
    else await fetchDigests()
    setMessage(state.digestsMessage, r && r.ok ? 'ok' : 'err')
    return r
  } finally {
    state.digestsBusy = false
    notify('action')
  }
}

export async function clearAllMood(bucketId = '') {
  try {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm('确定清空全部群友的记仇/冷处理状态吗？人物卡标签和外号会保留。')) return null
    }
  } catch (error) {}
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/profile', { action: 'clear_all_mood', bucketId: String(bucketId || '') })
    if (r && r.ok) {
      setMessage(r.说 || '已帮群友全部消气', 'ok')
      void loadState({ force: true })
    } else {
      setMessage((r && r.说) || '清空状态失败', 'err')
    }
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function quickCalm(wxid, name, bucketId = '') {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/profile', {
      action: 'set_mood',
      wxid,
      name,
      mood: 'normal',
      reason: '主人一键哄好',
      bucketId: String(bucketId || ''),
    })
    if (r && r.ok) {
      setMessage(r.说 || `已帮「${name || wxid}」消气`, 'ok')
      void loadState({ force: true })
    } else {
      setMessage((r && r.说) || '操作失败', 'err')
    }
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function setProfileMood({ wxid, name, mood = 'normal', reason = '', bucketId = '' } = {}) {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/profile', {
      action: 'set_mood',
      wxid,
      name,
      mood: String(mood || 'normal'),
      reason: String(reason || '').trim(),
      bucketId: String(bucketId || ''),
    })
    if (r && r.ok) {
      setMessage(r.说 || '已更新情绪状态', 'ok')
      void loadState({ force: true })
    } else {
      setMessage((r && r.说) || '保存情绪状态失败', 'err')
    }
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function saveProfileCard(edit) {
  if (!edit || !edit.wxid) return null
  state.busy = true
  notify('action')
  try {
    const tags = Array.isArray(edit.tags)
      ? edit.tags
      : String(edit.tagsStr || '').split(/[,，、\n]+/).map((x) => x.trim()).filter(Boolean)
    const nicknames = Array.isArray(edit.nicknames)
      ? edit.nicknames
      : String(edit.nicknamesStr || '').split(/[,，、;/；\n]+/).map((x) => x.trim()).filter(Boolean)
    const r = await apiPost('/profile', {
      wxid: edit.wxid,
      name: edit.name,
      nickname: String(edit.nickname || '').trim(),
      nicknames,
      nicknameLocked: Boolean(edit.nicknameLocked),
      tags,
      bio: String(edit.bio || '').trim(),
      note: String(edit.note || '').trim(),
      bucketId: String(edit.bucketId || ''),
    })
    if (r && r.ok) {
      let 情绪错 = ''
      if (edit.moodDirty) {
        const mr = await apiPost('/profile', {
          action: 'set_mood',
          wxid: edit.wxid,
          name: edit.name,
          mood: String(edit.mood || 'normal'),
          reason: String(edit.moodReason || '').trim(),
          bucketId: String(edit.bucketId || ''),
        })
        if (!mr || !mr.ok) 情绪错 = (mr && mr.说) || '情绪状态保存失败'
      }
      if (情绪错) {
        setMessage('人物卡已保存，但情绪状态保存失败：' + 情绪错, 'err')
        void loadState({ force: true })
        return r
      }
      setMessage('已保存群友人物卡', 'ok')
      void loadState({ force: true })
    } else {
      setMessage((r && r.说) || '保存人物卡失败', 'err')
    }
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function deleteProfileCard(wxid, bucketId = '') {
  state.busy = true
  notify('action')
  try {
    const r = await apiPost('/profile', { action: 'delete', wxid, bucketId: String(bucketId || '') })
    if (r && r.ok) {
      setMessage((r && r.说) || '已删除人物卡', 'ok')
      void loadState({ force: true })
    } else {
      setMessage((r && r.说) || '删除人物卡失败', 'err')
    }
    return r
  } finally {
    state.busy = false
    notify('action')
  }
}

export async function resummarizeProfile(wxid, bucketId = '') {
  if (!wxid) return null
  state.summarizingWxid = wxid
  notify('action')
  try {
    const r = await apiPost('/profile', {
      action: 'summarize',
      wxid,
      bucketId: String(bucketId || ''),
    }, 35000)
    setMessage((r && r.说) || (r && r.ok ? '已重新提炼人物卡' : '重提炼失败'), r && r.ok ? 'ok' : 'err')
    if (r && r.ok) void loadState({ force: true })
    return r
  } finally {
    state.summarizingWxid = ''
    notify('action')
  }
}

// ---------- 偷图待审池（工作台外只读概览） ----------
export async function fetchStolen() {
  const d = await apiGet('/stolen-stickers')
  if (d && d.ok) {
    state.stolen = d
    state.stolenMessage = ''
  } else {
    state.stolenMessage = (d && d.说) || '读取待审池失败'
  }
  notify('stolen')
  return d
}

export async function refreshStolen() {
  state.stolenBusy = true
  notify('action')
  try {
    return await fetchStolen()
  } finally {
    state.stolenBusy = false
    notify('action')
  }
}

// ---------- B 站看片登录（扫码轮询代际隔离） ----------
function 停bili轮询() {
  bili代际ref.current += 1
  if (biliPollTimer) {
    clearTimeout(biliPollTimer)
    biliPollTimer = null
  }
}

export function stopBiliPolling() {
  停bili轮询()
}

export async function fetchBiliStatus() {
  state.biliBusy = true
  notify('bili')
  try {
    const r = await apiPost('/bili/status', {})
    if (r && r.ok) {
      state.biliStatus = r
      if (r.loggedIn && !r.paused) {
        state.biliMessage = `✓ B 站已登录（${r.uname || r.mid}）${r.hasRefreshToken ? ' · 独立扫码会话' : ''}`
      } else if (r.paused) {
        state.biliMessage = `⚠ 插件已暂停（${r.pauseReason || 'PERSISTENT_PAUSE'}），请扫码重登或解除暂停锁`
      } else {
        state.biliMessage = '○ B 站未登录或 Cookie 已过期，点「扫码登录 B 站」刷新'
      }
    } else {
      state.biliMessage = (r && r.说) || '查询 B 站登录态失败'
    }
    return r
  } finally {
    state.biliBusy = false
    notify('bili')
  }
}

export async function startBiliQr() {
  停bili轮询()
  const gen = bili代际ref.current
  state.biliBusy = true
  state.biliMessage = '正在向 B 站申请官方登录二维码…'
  notify('bili')
  try {
    const r = await apiPost('/bili/qr-start', {})
    if (卸载ref.current || gen !== bili代际ref.current) return r
    if (!r || !r.ok || !r.svgDataUrl || !r.qrcodeKey) {
      state.biliMessage = (r && r.说) || '申请二维码失败'
      return r
    }
    if (!/^data:image\/(?:svg\+xml|png|jpeg|webp);/i.test(String(r.svgDataUrl))) {
      state.biliMessage = '二维码数据格式不合法，已拒绝显示'
      return r
    }
    state.biliQr = { qrcodeKey: r.qrcodeKey, svgDataUrl: r.svgDataUrl }
    state.biliMessage = r.说 || '请用手机 B 站 App 扫一扫二维码，并在手机上点「确认登录」'
    notify('bili')
    const key = r.qrcodeKey
    let 连续错 = 0
    let 忙中 = false
    const 跑轮询 = async () => {
      if (卸载ref.current || gen !== bili代际ref.current || 忙中) return
      忙中 = true
      try {
        const pr = await apiPost('/bili/qr-poll', { qrcodeKey: key }, 25000)
        if (卸载ref.current || gen !== bili代际ref.current) return
        if (!pr) {
          连续错 += 1
          if (连续错 >= 3) {
            停bili轮询()
            state.biliQr = null
            state.biliBusy = false
            state.biliMessage = 'B 站扫码状态查询多次无响应，已停止轮询'
            notify('bili')
            return
          }
        } else {
          连续错 = 0
          if (pr.status === 'waiting' || pr.status === 'scanned') {
            if (pr.说) {
              state.biliMessage = pr.说
              notify('bili')
            }
          } else {
            停bili轮询()
            state.biliQr = null
            state.biliBusy = false
            state.biliMessage = pr.说 || (pr.ok ? '登录成功' : '扫码失败')
            notify('bili')
            if (pr.ok && pr.status === 'confirmed') {
              void fetchBiliStatus()
            }
            return
          }
        }
      } catch (e) {
        连续错 += 1
        if (连续错 >= 3) {
          停bili轮询()
          state.biliQr = null
          state.biliBusy = false
          state.biliMessage = 'B 站扫码查询出错，已停止轮询'
          notify('bili')
          return
        }
      } finally {
        忙中 = false
      }
      if (!卸载ref.current && gen === bili代际ref.current) {
        if (biliPollTimer) clearTimeout(biliPollTimer)
        biliPollTimer = setTimeout(跑轮询, 2000)
      }
    }
    if (biliPollTimer) {
      clearTimeout(biliPollTimer)
      biliPollTimer = null
    }
    biliPollTimer = setTimeout(跑轮询, 2000)
    return r
  } finally {
    if (gen === bili代际ref.current) {
      state.biliBusy = false
      notify('bili')
    }
  }
}

export function stopBiliQr() {
  停bili轮询()
  state.biliBusy = false
  state.biliQr = null
  state.biliMessage = '已取消扫码'
  notify('bili')
}

export async function resumeBili() {
  state.biliBusy = true
  notify('bili')
  try {
    const r = await apiPost('/bili/resume', {})
    state.biliMessage = (r && r.说) || (r && r.ok ? '已解除暂停锁' : '解除暂停失败')
    if (r && r.ok) void fetchBiliStatus()
    return r
  } finally {
    state.biliBusy = false
    notify('bili')
  }
}

// ---------- 登录 / 登出 / 断连 ----------
export function requireLogin(message) {
  state.authRequired = true
  if (message) state.authMessage = String(message)
  else if (!state.authMessage) state.authMessage = '请先输入接口令牌登录控制台'
  notify('auth')
}

export async function loginWithToken(token) {
  state.loggingIn = true
  state.authMessage = ''
  notify('auth')
  try {
    const r = await apiPost('/console/login', { token: String(token == null ? '' : token) }, {
      timeoutMs: 15000,
      skipUnauthorized: true,
    })
    if (r && r.ok) {
      state.authRequired = false
      state.authMessage = ''
      state.loggingIn = false
      notify('auth')
      await loadState({ force: true })
      return r
    }
    state.loggingIn = false
    state.authMessage = (r && r.说) || '登录失败'
    notify('auth')
    return r
  } catch (error) {
    state.loggingIn = false
    state.authMessage = String((error && error.message) || error)
    notify('auth')
    return { ok: false, status: 0, 说: state.authMessage }
  }
}

export async function logoutConsole() {
  try {
    await apiPost('/console/logout', {}, { timeoutMs: 10000, skipUnauthorized: true })
  } catch (error) {}
  stopStatePolling()
  stopLogPolling()
  停bili轮询()
  state.data = null
  state.loaded = false
  state.loadingState = false
  设脏2(false)
  令牌新值ref.current = ''
  令牌清空请求ref.current = false
  state.tokenNewValue = ''
  state.tokenClearRequested = false
  state.trace = null
  链路ref.current = null
  state.authRequired = true
  state.authMessage = '已退出登录，请重新输入接口令牌'
  state.loggingIn = false
  notify('auth')
  return { ok: true }
}

export function setConnectionState(info) {
  const connected = Boolean(info && info.connected)
  state.connectionLost = !connected
  state.connectionFailures = connected ? 0 : (Number(info && info.failures) || 0)
  notify('connection')
}

export async function retryConnection() {
  const wasLost = state.connectionLost
  const d = await loadState({ force: true })
  if (wasLost && d && d.ok) {
    setMessage('已重新连接 DSH 宿主', 'ok')
  }
  if (state.tab === 'ops' && logsActive) {
    void refreshLogs()
  }
  return d
}

// ---------- 可见性与生命周期 ----------
export function handleVisibilityChange() {
  const hidden = typeof document !== 'undefined' && document.hidden
  if (hidden) {
    清理状态轮询定时器()
    清理日志轮询定时器()
    return
  }
  if (pollingStarted) scheduleStatePoll(0)
  if (logsActive) scheduleLogPoll(0, state.logFilter.scope === 'memory')
}

export function dispose() {
  卸载ref.current = true
  stopStatePolling()
  stopLogPolling()
  停bili轮询()
  subscribers.clear()
}

// ---------- 对外聚合对象 ----------
export const store = {
  state,
  refs,
  getState,
  subscribe,
  notify,
  getConfig,
  setMessage,
  clearMessage,
  setTab,
  setOverviewSub,
  setPersonasSub,
  setMemorySub,
  setCapsSub,
  setOpsSub,
  setMemoryPolicyOpen,
  setSubTab,
  setRotateClean,
  setDigestForce,
  setSafeImportText,
  isFormEditingFocused,
  normalizeRemoteState,
  setTokenValue,
  setTokenClearRequest,
  requestClearToken,
  getDebugCountdown,
  tickDebugClock,
  loadState,
  scheduleStatePoll,
  startStatePolling,
  stopStatePolling,
  markDirty,
  改配置,
  buildPendingConfig,
  构建待存配置,
  validateConfig,
  校验配置可保存,
  saveConfig,
  discardDraft,
  generateAgents,
  installDeps,
  startBridge,
  stopBridge,
  testSend,
  testInbound,
  checkUpdate,
  testLlm,
  cancelReminder,
  reparkPopouts,
  ensurePopouts,
  rotateSession,
  switchPersona,
  refreshAgyQuota,
  detectDrawStatus,
  resumeDrawQueue,
  clearDrawQueue,
  launchDrawBrowser,
  focusDrawWindow,
  parkDrawWindow,
  fetchLogs,
  setLogFilter,
  refreshLogs,
  clearLogScreen,
  loadOlderLogs,
  fetchTrace,
  看链路,
  exitTrace,
  setLogLevel,
  diagnosticRangeLabel,
  setDiagnosticMinutes,
  buildDiagnostic,
  exportDiagnosticBundle,
  scheduleLogPoll,
  startLogPolling,
  stopLogPolling,
  setSelecting,
  isSelecting,
  exportSafeConfig,
  importSafeConfig,
  fetchDigests,
  refreshDigests,
  runDigests,
  deleteDigestDate,
  clearAllMood,
  quickCalm,
  setProfileMood,
  saveProfileCard,
  deleteProfileCard,
  resummarizeProfile,
  fetchStolen,
  refreshStolen,
  stopBiliPolling,
  fetchBiliStatus,
  startBiliQr,
  stopBiliQr,
  resumeBili,
  requireLogin,
  loginWithToken,
  logoutConsole,
  setConnectionState,
  retryConnection,
  handleVisibilityChange,
  dispose,
}

export default store
