// DSH「通到微信」· 网页半边
//
// 在 **DSH 设置** 左侧栏加一项「通到微信」：
//   极简顶栏（运行态 + 快捷启停 + 全局保存）+ 4 个主分页 + 右上角运维入口：
//   总览与会话 / 群管与人设 / 能力与素材 / 记忆与档案；运维与诊断。
//
// ⚠ 这里不碰会话、不发消息，只是往宿主那几条 /dsh-wechat-bridge/* 路由上读写。

window.__ModuleLoader__.load({
  id: 'dsh-wechat-bridge',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const inject = ['slots']

    const B = '/dsh-wechat-bridge'
    const TAB_STORAGE_KEY = 'dsh_wechat_bridge_active_tab_v3'
    const MEM_SUB_STORAGE_KEY = 'dsh_wechat_bridge_memory_sub_v2'
    const VALID_TABS = ['overview', 'group', 'media', 'memory']
    const VALID_MEM_SUBS = ['profiles', 'digest']
    const VALID_MEDIA_SUBS = ['chat', 'draw', 'bili']

    const readStored = (key, allowed, fallback) => {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          const v = window.localStorage.getItem(key)
          if (v && allowed.includes(v)) return v
        }
      } catch (error) {}
      return fallback
    }

    const writeStored = (key, value) => {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(key, value)
        }
      } catch (error) {}
    }

    const 读错误信息 = async (r) => {
      try {
        const 文本 = await r.text()
        if (!文本) return ''
        let 数据 = null
        try { 数据 = JSON.parse(文本) } catch (error) { 数据 = 文本 }
        if (数据 && typeof 数据 === 'object') {
          const 候选 = 数据.说 || 数据.error || 数据.message
          return 候选 != null ? String(候选).trim() : ''
        }
        return String(数据 || '').trim()
      } catch (error) {
        return ''
      }
    }

    const 组装错误 = (status, 详情) => {
      const 头 = 详情 || '请求失败'
      return { ok: false, status, 说: `${头}（HTTP ${status}）` }
    }

    const 解析响应 = async (r) => {
      let 文本 = ''
      try {
        文本 = await r.text()
      } catch (error) {
        return { ok: false, status: r.status, 说: `读取响应失败（HTTP ${r.status}）` }
      }
      if (!文本) return { ok: false, status: r.status, 说: `响应为空（HTTP ${r.status}）` }
      try {
        return JSON.parse(文本)
      } catch (error) {
        return { ok: false, status: r.status, 说: `响应解析失败（HTTP ${r.status}）` }
      }
    }

    const get = async (p, timeoutMs = 10000) => {
      const 控 = new AbortController()
      const 超时 = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 10000
      const 定时 = setTimeout(() => {
        try { 控.abort() } catch (error) {}
      }, 超时)
      try {
        const r = await fetch(B + p, { cache: 'no-store', signal: 控.signal })
        if (!r.ok) {
          const 详情 = await 读错误信息(r)
          return 组装错误(r.status, 详情)
        }
        return await 解析响应(r)
      } catch (error) {
        return { ok: false, status: 0, 说: '请求超时或宿主无响应' }
      } finally {
        clearTimeout(定时)
      }
    }

    // 12 秒硬超时（可传 timeoutMs 覆盖）：宿主卡死 / 路由没挂时，别让设置页的按钮永远转圈。
    const post = async (p, body, timeoutMs = 12000) => {
      const 控 = new AbortController()
      const 超时 = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 12000
      const 定时 = setTimeout(() => {
        try { 控.abort() } catch (error) {}
      }, 超时)
      try {
        const r = await fetch(B + p, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body || {}),
          signal: 控.signal,
        })
        if (!r.ok) {
          const 详情 = await 读错误信息(r)
          return 组装错误(r.status, 详情)
        }
        return await 解析响应(r)
      } catch (error) {
        return { ok: false, status: 0, 说: '请求超时或宿主无响应' }
      } finally {
        clearTimeout(定时)
      }
    }

    const h = React.createElement

    const S = {
      wrap: {
        padding: '0 0 24px',
        fontSize: 13,
        lineHeight: 1.65,
        background: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,.92))',
        border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08))',
        borderRadius: 12,
        overflow: 'visible',
      },
      stickyHeader: {
        position: 'sticky',
        top: 0,
        zIndex: 10,
        padding: '12px 14px 10px',
        background: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,.97))',
        borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08))',
        borderRadius: '12px 12px 0 0',
        backdropFilter: 'blur(8px)',
      },
      body: {
        padding: '12px 14px 0',
      },
      h: { fontSize: 13.5, fontWeight: 700, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      subH: { fontSize: 12.5, fontWeight: 600, margin: '12px 0 6px' },
      dim: { opacity: 0.64, fontSize: 12 },
      card: {
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
        borderRadius: 9,
        padding: '12px 14px',
        marginBottom: 12,
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      subCard: {
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
        borderRadius: 8,
        padding: '9px 11px',
        marginTop: 8,
        background: 'rgba(127,127,127,.035)',
      },
      row: { display: 'flex', gap: 10, alignItems: 'center', marginBottom: 9, flexWrap: 'wrap' },
      rowTop: { display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 9, flexWrap: 'wrap' },
      lab: { minWidth: 165, fontSize: 12.5, fontWeight: 500 },
      input: {
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 6,
        padding: '4px 8px',
        background: 'transparent',
        color: 'inherit',
        fontSize: 12.5,
        boxSizing: 'border-box',
      },
      hint: { opacity: 0.62, fontSize: 11.5, marginTop: 3 },
      divider: { borderTop: '1px dashed var(--dsw-alias-border-l1, rgba(0,0,0,.1))', margin: '10px 0' },
      ok: { color: '#27ae60', fontSize: 12, fontWeight: 600 },
      primaryText: { color: 'var(--dsw-alias-state-business-primary)', fontSize: 12, fontWeight: 600 },
      warn: { color: '#b9770e', fontSize: 12, fontWeight: 600 },
      bad: { color: '#c0392b', fontSize: 12, fontWeight: 600 },
      pre: {
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontSize: 11.5,
        lineHeight: 1.5,
        maxHeight: 280,
        overflow: 'auto',
        background: 'rgba(127,127,127,.08)',
        borderRadius: 6,
        padding: '8px 10px',
        fontFamily: 'ui-monospace, Consolas, monospace',
      },
      btn: (primary, compact) => ({
        border: '1px solid ' + (primary ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)'),
        borderRadius: 6,
        padding: compact ? '3px 9px' : '5px 12px',
        background: primary ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
        color: primary ? '#fff' : 'inherit',
        cursor: 'pointer',
        fontSize: compact ? 12 : 12.5,
        lineHeight: 1.35,
      }),
      tabBtn: (active) => ({
        border: '1px solid ' + (active ? 'var(--dsw-alias-state-business-primary)' : 'transparent'),
        borderRadius: 7,
        padding: '5px 11px',
        background: active ? 'rgba(64,128,255,.12)' : 'rgba(127,127,127,.06)',
        color: active ? 'var(--dsw-alias-state-business-primary)' : 'inherit',
        cursor: 'pointer',
        fontSize: 12.5,
        fontWeight: active ? 600 : 500,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
      }),
      pillBtn: (active) => ({
        border: '1px solid ' + (active ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)'),
        borderRadius: 999,
        padding: '3px 11px',
        background: active ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
        color: active ? '#fff' : 'inherit',
        cursor: 'pointer',
        fontSize: 12,
        fontWeight: active ? 600 : 400,
      }),
      dot: (color) => ({
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: color,
        display: 'inline-block',
        flex: '0 0 auto',
      }),
      badge: {
        fontSize: 11,
        padding: '0 6px',
        borderRadius: 999,
        background: 'rgba(127,127,127,.14)',
        lineHeight: '16px',
      },
      statusPill: (running) => ({
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 12,
        padding: '2px 9px',
        borderRadius: 999,
        border: '1px solid ' + (running ? 'rgba(39,174,96,.4)' : 'var(--dsw-alias-border-l2)'),
        background: running ? 'rgba(39,174,96,.10)' : 'rgba(127,127,127,.07)',
        color: running ? '#27ae60' : 'inherit',
        fontWeight: 600,
      }),
      dirtyPill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        fontSize: 11.5,
        padding: '2px 8px',
        borderRadius: 999,
        background: 'rgba(243,156,18,.14)',
        color: '#b9770e',
        fontWeight: 600,
      },
      toast: {
        marginTop: 8,
        padding: '6px 10px',
        borderRadius: 7,
        background: 'rgba(64,128,255,.09)',
        border: '1px solid rgba(64,128,255,.25)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        fontSize: 12,
      },
      tag: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 12,
        padding: '1px 5px 1px 8px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'rgba(127,127,127,.08)',
      },
      tagX: {
        border: 'none',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: 13,
        lineHeight: 1,
        padding: '2px 3px',
        opacity: 0.7,
      },
      mutedBlock: {
        opacity: 0.55,
      },
    }
    // ---------- 通用轻量控件 ----------
    const 开关 = (值, 改, disabled) =>
      h('input', {
        type: 'checkbox',
        checked: !!值,
        disabled: !!disabled,
        onChange: (e) => 改(e.target.checked),
      })

    const SwitchRow = ({ label, checked, onChange, desc, muted, disabled }) =>
      h(
        'div',
        { style: muted ? { ...S.row, ...S.mutedBlock } : S.row },
        h('span', { style: S.lab }, label),
        开关(checked, onChange, disabled),
        desc ? h('span', { style: S.dim }, desc) : null,
      )

    const FieldRow = ({ label, children, desc, top, muted }) =>
      h(
        'div',
        { style: muted ? { ...(top ? S.rowTop : S.row), ...S.mutedBlock } : (top ? S.rowTop : S.row) },
        h('span', { style: S.lab }, label),
        children,
        desc ? h('span', { style: S.dim }, desc) : null,
      )

    // 列表分隔输入框：编辑中保留本地草稿，避免刚敲分隔符（逗号或空格）就被 split/join 吞掉。
    function CommaListInput({ items, onChange, placeholder, width, desc, splitRe, joinStr, inline }) {
      const [draft, setDraft] = React.useState(null)
      const sep = splitRe || /[,，]/
      const glue = joinStr != null ? joinStr : ', '
      const joined = (Array.isArray(items) ? items : []).join(glue)
      const inputEl = h('input', {
        style: { ...S.input, width: width || 380, maxWidth: '100%' },
        value: draft != null ? draft : joined,
        placeholder: placeholder || '',
        onChange: (e) => {
          const raw = e.target.value
          setDraft(raw)
          onChange(
            raw
              .split(sep)
              .map((s) => s.trim())
              .filter(Boolean),
          )
        },
        onBlur: () => setDraft(null),
      })
      if (inline && !desc) return inputEl
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 260 } },
        inputEl,
        desc ? h('span', { style: S.dim }, desc) : null,
      )
    }

    const CollapsibleCard = ({ title, statusNode, open, onToggle, children }) =>
      h(
        'div',
        { style: S.card },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              cursor: 'pointer',
              userSelect: 'none',
            },
            onClick: onToggle,
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, title),
            statusNode || null,
          ),
          h(
            'button',
            {
              type: 'button',
              style: S.btn(false, true),
              onClick: (e) => {
                e.stopPropagation()
                onToggle()
              },
            },
            open ? '收起' : '展开',
          ),
        ),
        open ? h('div', { style: { marginTop: 10 } }, children) : null,
      )

    // 会话 id 有的带 session- 前缀、有的不带，比的时候统一剥掉
    const 键 = (id) => String(id == null ? '' : id).trim().replace(/^session-/, '')

    // 大事件总结时间：全角冒号转半角，合法 HH:MM 归一化补零（非法值原样返回，由校验提示兜底）
    function 归一化HHMM(raw) {
      const s = String(raw == null ? '' : raw).trim().replace(/：/g, ':')
      if (!s) return ''
      const m = s.match(/^(\d{1,2}):(\d{1,2})$/)
      if (!m) return s
      const hh = Number(m[1])
      const mm = Number(m[2])
      if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return s
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
    }

    function 是合法HHMM(raw) {
      const s = 归一化HHMM(raw)
      return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)
    }

    // 单一共享 ACP 状态解析器：直接对齐 lib/agy_acp.js getStatus() 真实结构
    // （workers.group / workers.owner / sessionCount / sessions[].chatKey / totalTurns / totalTokens），
    // 并保留旧版扁平字段兼容；所有计数统一走 Math.max(0, n) 口径。
    function parseAcpStatusSnapshot(acp) {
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
    function Section() {
      const [态, 设态] = React.useState(null)
      const [脏, 设脏] = React.useState(false)
      const [说, 设说] = React.useState('')
      const [忙, 设忙] = React.useState(false)
      const [页签, 设页签状态] = React.useState(() => readStored(TAB_STORAGE_KEY, VALID_TABS, 'overview'))
      const [记忆子页, 设记忆子页状态] = React.useState(() => readStored(MEM_SUB_STORAGE_KEY, VALID_MEM_SUBS, 'profiles'))
      const [媒体子页, 设媒体子页状态] = React.useState('chat')
      const [看运维, 设看运维] = React.useState(false)
      const [展Token看板, 设展Token看板] = React.useState(false)
      const [展体检, 设展体检] = React.useState(false)
      const [展高级群管, 设展高级群管] = React.useState(false)
      const [展GIF细节, 设展GIF细节] = React.useState(false)
      const [展图库导入, 设展图库导入] = React.useState(false)
      const [展多模态底层, 设展多模态底层] = React.useState(false)
      const [展窗口底层, 设展窗口底层] = React.useState(false)
      const [展依赖, 设展依赖] = React.useState(null) // null = 自动按就绪态决定
      const [新规则模式, 设新规则模式] = React.useState('block')
      const [新规则范围, 设新规则范围] = React.useState('__chat__')
      const [新规则目标, 设新规则目标] = React.useState('')
      const [更新, 设更新] = React.useState(null)
      const [查中, 设查中] = React.useState(false)
      const [编辑卡, 设编辑卡] = React.useState(null)
      const [搜卡, 设搜卡] = React.useState('')
      const [大事件, 设大事件] = React.useState(null)
      const [大事件忙, 设大事件忙] = React.useState(false)
      const [大事件说, 设大事件说] = React.useState('')
      const [大事件强制, 设大事件强制] = React.useState(false)
      const [体检说, 设体检说] = React.useState('')
      const [体检忙, 设体检忙] = React.useState(false)
      const [表单重置号, 设表单重置号] = React.useState(0)
      const [提炼中卡, 设提炼中卡] = React.useState('')
      const [导出文本, 设导出文本] = React.useState('')
      const [导入文本, 设导入文本] = React.useState('')
      const [展导入导出, 设展导入导出] = React.useState(false)
      const [展用量明细, 设展用量明细] = React.useState(false)
      const [通道测中, 设通道测中] = React.useState(false)
      const [通道测果, 设通道测果] = React.useState(null)
      const [换新清空, 设换新清空] = React.useState(false)
      const [人设范围, 设人设范围] = React.useState('default')
      const [人设切中, 设人设切中] = React.useState('')
      const [行选人设, 设行选人设] = React.useState({})
      const [人设自定义模型展开, 设人设自定义模型展开] = React.useState('')
      const [反重力模型自定义聚焦, 设反重力模型自定义聚焦] = React.useState(false)
      const [当前记忆桶, 设当前记忆桶] = React.useState('')
      const [偷图态, 设偷图态] = React.useState(null)
      const [偷图忙, 设偷图忙] = React.useState(false)
      const [偷图说, 设偷图说] = React.useState('')
      const [待审忙, 设待审忙] = React.useState(false)
      const [导入图库, 设导入图库] = React.useState('dsh-meme-user')
      const [导入未标, 设导入未标] = React.useState(null)
      const [导入忙, 设导入忙] = React.useState(false)
      const [导入进度, 设导入进度] = React.useState('')
      const [导入结果, 设导入结果] = React.useState([])
      const [导入可取消, 设导入可取消] = React.useState(false)
      const [补标忙, 设补标忙] = React.useState(false)
      const [补标进度, 设补标进度] = React.useState('')
      const [补标结果, 设补标结果] = React.useState(null)
      const 导入文件ref = React.useRef(null)
      const [bili态, 设bili态] = React.useState(null)
      const [bili忙, 设bili忙] = React.useState(false)
      const [bili二维码, 设bili二维码] = React.useState(null)
      const [bili说, 设bili说] = React.useState('')
      const [令牌新值, 设令牌新值状态] = React.useState('')
      const [令牌清空请求, 设令牌清空请求状态] = React.useState(false)
      const [日志过滤, 设日志过滤] = React.useState({
        source: 'all',
        scope: 'memory',
        level: 'ALL',
        mod: '',
        traceId: '',
        q: '',
        sinceMs: 0,
      })
      const [日志结果, 设日志结果] = React.useState({
        items: [],
        totalMatched: 0,
        hasMore: false,
        nextCursor: '',
        meta: null,
      })
      const [日志载入中, 设日志载入中] = React.useState(false)
      const [日志说, 设日志说] = React.useState('')
      const [链路态, 设链路态] = React.useState(null)
      const [调试忙, 设调试忙] = React.useState(false)
      const [诊断忙, 设诊断忙] = React.useState(false)
      const [诊断说, 设诊断说] = React.useState('')
      const [现在刻, 设现在刻] = React.useState(() => Date.now())
      const bili轮询ref = React.useRef(null)
      const bili代际ref = React.useRef(0)
      const 状态代际ref = React.useRef(0)
      const 状态待补拉ref = React.useRef(false)
      const 编辑代际ref = React.useRef(0)
      const 状态轮询ref = React.useRef(null)
      const 状态在途ref = React.useRef(false)
      const 卸载ref = React.useRef(false)
      const 日志代际ref = React.useRef(0)
      const 日志待补查ref = React.useRef(false)
      const 日志拉一次ref = React.useRef(null)
      const 日志轮询ref = React.useRef(null)
      const 日志在途ref = React.useRef(false)
      const 日志过滤ref = React.useRef(日志过滤)
      const 日志结果ref = React.useRef(日志结果)
      const 日志上次过滤ref = React.useRef(null)
      const 链路ref = React.useRef(链路态)
      const 链路代际ref = React.useRef(0)
      const 未标代际ref = React.useRef(0)
      const 选字中ref = React.useRef(false)
      const 导入取消ref = React.useRef(false)
      const 导入在途ref = React.useRef(false)
      const 非令牌脏ref = React.useRef(false)
      const 人设模型输入refs = React.useRef({})
      const 反重力模型输入ref = React.useRef(null)
      日志过滤ref.current = 日志过滤
      日志结果ref.current = 日志结果
      链路ref.current = 链路态
      const 设令牌新值 = (v) => {
        编辑代际ref.current += 1
        设令牌新值状态(v)
      }
      const 设令牌清空请求 = (v) => {
        编辑代际ref.current += 1
        设令牌清空请求状态(v)
      }

      // 人设临时稳定键：仅前端编辑期使用，构建待存配置时显式剥离，避免删行草稿错位。
      const 人设uid序号ref = React.useRef(0)
      const 补人设Uid = (列表, 旧列表 = []) => {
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
          return { ...p, _uid: 命中 || `persona_${++人设uid序号ref.current}` }
        })
      }
      const 规范化远程态 = (d, 旧人设列表 = []) => {
        if (!d || typeof d !== 'object' || !d.配置 || !Array.isArray(d.配置.人设列表)) return d
        return {
          ...d,
          配置: { ...d.配置, 人设列表: 补人设Uid(d.配置.人设列表, 旧人设列表) },
        }
      }

      const 记忆桶列表 = Array.isArray(态 && 态.人设记忆桶) && 态.人设记忆桶.length
        ? 态.人设记忆桶
        : [{ id: '', label: '默认共享桶', count: Object.keys((态 && 态.人物卡) || {}).length }]
      const 有效记忆桶 = 记忆桶列表.some((b) => b.id === 当前记忆桶) ? 当前记忆桶 : ''

      const 导入图库候选们 = (() => {
        const 原始 = (态 && Array.isArray(态.表情图库列表)) ? 态.表情图库列表 : []
        const 可写 = 原始.filter((p) => p && p.writable !== false)
        const 候选 = 可写.length ? 可写 : 原始
        return 候选.some((p) => String((p && p.id) || '').trim() === 'dsh-meme-user')
          ? 候选
          : [{ id: 'dsh-meme-user', name: '我的收藏' }, ...候选]
      })()
      const 有效导入图库 = 导入图库候选们.some((p) => String((p && p.id) || '').trim() === String(导入图库 || '').trim())
        ? 导入图库
        : (String((导入图库候选们[0] && 导入图库候选们[0].id) || '').trim() || 'dsh-meme-user')

      // 轮询是异步的：脏这个 state 到回调里可能还是旧值，所以拿 ref 兜一份
      const 脏ref = React.useRef(false)
      const 设脏2 = (v) => {
        脏ref.current = !!v
        if (!v) 非令牌脏ref.current = false
        设脏(!!v)
      }

      const 设页签 = (nextTab) => {
        if (!VALID_TABS.includes(nextTab)) return
        设页签状态(nextTab)
        writeStored(TAB_STORAGE_KEY, nextTab)
        设看运维(false)
      }

      const 设记忆子页 = (nextSub) => {
        if (!VALID_MEM_SUBS.includes(nextSub)) return
        设记忆子页状态(nextSub)
        writeStored(MEM_SUB_STORAGE_KEY, nextSub)
      }

      const 设媒体子页 = (nextSub) => {
        if (!VALID_MEDIA_SUBS.includes(nextSub)) return
        设媒体子页状态(nextSub)
      }

      const 拉 = React.useCallback(async (选项 = {}) => {
        const 强制 = Boolean(选项 && 选项.force)
        if (卸载ref.current) return
        if (状态在途ref.current) {
          if (强制) 状态待补拉ref.current = true
          return
        }
        if (typeof document !== 'undefined' && document.hidden) return
        状态待补拉ref.current = false
        状态在途ref.current = true
        const 代 = ++状态代际ref.current
        try {
          let d = await get('/state?noLogs=1', 10000)
          if (!d || !d.ok) {
            const 状态码 = Number(d && d.status) || 0
            // /state?lite=1 等轻量首屏请求若遭遇鉴权失败或宿主 5xx，绝不立刻补发全量 /state，
            // 避免并发轮询把连接池打满形成雪崩。
            if (状态码 === 401 || 状态码 === 403 || 状态码 >= 500) return
            if (卸载ref.current || 状态代际ref.current !== 代) return
            d = await get('/state', 15000)
          }
          if (!d || !d.ok || 状态代际ref.current !== 代 || 卸载ref.current) return
          // 手上有没保存的改动时，只更新状态（桥接/日志/会话清单），**别拿服务器那份配置盖掉**。
          设态((旧) => {
            const 旧人设 = 旧 && 旧.配置 ? 旧.配置.人设列表 : []
            const 目标 = 旧 && 脏ref.current ? { ...d, 配置: 旧.配置 } : d
            return 规范化远程态(目标, 旧人设)
          })
        } finally {
          状态在途ref.current = false
          if (状态待补拉ref.current && !卸载ref.current) {
            状态待补拉ref.current = false
            void 拉({ force: true })
          }
        }
      }, [])

      React.useEffect(() => {
        let 已清理 = false
        const 调度 = (delay = 4000) => {
          if (已清理 || 卸载ref.current) return
          if (typeof document !== 'undefined' && document.hidden) return
          if (状态轮询ref.current) {
            clearTimeout(状态轮询ref.current)
            状态轮询ref.current = null
          }
          const 定时器 = setTimeout(async () => {
            if (状态轮询ref.current === 定时器) 状态轮询ref.current = null
            if (已清理 || 卸载ref.current) return
            if (typeof document !== 'undefined' && document.hidden) return
            try {
              await 拉()
            } finally {
              调度(4000)
            }
          }, delay)
          状态轮询ref.current = 定时器
        }
        const 处理可见性 = () => {
          if (typeof document !== 'undefined' && document.hidden) {
            if (状态轮询ref.current) {
              clearTimeout(状态轮询ref.current)
              状态轮询ref.current = null
            }
            return
          }
          调度(0)
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', 处理可见性)
        }
        调度(0)
        return () => {
          已清理 = true
          状态代际ref.current += 1
          if (状态轮询ref.current) {
            clearTimeout(状态轮询ref.current)
            状态轮询ref.current = null
          }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', 处理可见性)
          }
        }
      }, [拉])

      const 拉大事件 = React.useCallback(async () => {
        const d = await post('/digests', { action: 'list' }, 30000)
        if (d && d.ok) {
          设大事件(d)
          return d
        }
        设大事件说((d && d.说) || '大事件记忆加载失败')
        return d
      }, [])

      React.useEffect(() => {
        if (页签 === 'memory' && 记忆子页 === 'digest') void 拉大事件()
      }, [页签, 记忆子页, 拉大事件])

      React.useEffect(() => {
        设编辑卡(null)
      }, [有效记忆桶])

      const 拉偷图列表 = React.useCallback(async () => {
        const d = await get('/stolen-stickers')
        if (d && d.ok) {
          设偷图态(d)
          return d
        }
        return d
      }, [])

      const 拉未标数 = React.useCallback(async (packId) => {
        const pid = String(packId || 'dsh-meme-user').trim() || 'dsh-meme-user'
        const 代 = ++未标代际ref.current
        const d = await get(`/memes/pack-untagged?packId=${encodeURIComponent(pid)}`)
        if (卸载ref.current || 代 !== 未标代际ref.current) return d
        if (d && d.ok) {
          设导入未标(Number(d.untaggedCount) || 0)
          return d
        }
        设导入未标(null)
        return d
      }, [])

      React.useEffect(() => {
        if (页签 === 'media' && 媒体子页 === 'chat') {
          void 拉偷图列表()
          void 拉未标数(有效导入图库)
        }
      }, [页签, 媒体子页, 有效导入图库, 拉偷图列表, 拉未标数])

      React.useEffect(() => {
        if (态 && 有效导入图库 && 有效导入图库 !== 导入图库) 设导入图库(有效导入图库)
      }, [态, 有效导入图库, 导入图库])

      const 刷新偷图列表 = async () => {
        设偷图忙(true)
        设偷图说('')
        try {
          await 拉偷图列表()
        } finally {
          设偷图忙(false)
        }
      }

      const 删除偷图 = async (item) => {
        if (!item) return
        设偷图忙(true)
        设偷图说('')
        try {
          const r = await post('/stolen-stickers/delete', {
            md5: item.md5 || '',
            relPath: item.relPath || '',
            memePath: item.memePath || '',
          })
          if (r && r.ok) {
            设偷图态((旧) => {
              if (!旧) return 旧
              const 新列 = (旧.items || []).filter(
                (x) => !((item.md5 && x.md5 === item.md5) || (item.relPath && x.relPath === item.relPath)),
              )
              return { ...旧, items: 新列, stats: r.stats ? { ...(旧.stats || {}), ...r.stats } : 旧.stats }
            })
            设偷图说(r.warn ? `已移出战利品列表（${r.warn}）` : `已删除「${item.caption || item.handle || '表情包'}」`)
          } else {
            设偷图说((r && r.说) || '删除失败')
          }
        } finally {
          设偷图忙(false)
        }
      }

      const 审批待审 = async (payload) => {
        设待审忙(true)
        设偷图说('')
        try {
          const r = await post('/stolen-stickers/pending/approve', payload || {}, 60000)
          await 拉偷图列表()
          设偷图说((r && r.说) || (r && r.ok ? '已收入正式图库' : '操作失败'))
        } finally {
          设待审忙(false)
        }
      }

      const 拒绝待审 = async (payload) => {
        设待审忙(true)
        设偷图说('')
        try {
          const r = await post('/stolen-stickers/pending/reject', payload || {}, 30000)
          await 拉偷图列表()
          设偷图说((r && r.说) || (r && r.ok ? '已清空待审图' : '操作失败'))
        } finally {
          设待审忙(false)
        }
      }

      const 取消批量导入 = () => {
        if (!导入忙) return
        导入取消ref.current = true
        设导入进度('正在取消批量导入，等待当前图片处理完成…')
      }

      const 处理批量导入 = async (e) => {
        const files = Array.from((e && e.target && e.target.files) || [])
        if (!files.length && Array.isArray(e)) files.push(...e.filter(Boolean))
        if (e && e.target) {
          try { e.target.value = '' } catch (error) {}
        }
        if (!files.length) return
        if (导入在途ref.current) return
        导入在途ref.current = true
        const 单文件上限 = 8 * 1024 * 1024
        导入取消ref.current = false
        设导入忙(true)
        设导入可取消(true)
        设导入进度('')
        设导入结果([])
        const 成功们 = []
        const 重复们 = []
        const 失败们 = []
        try {
          for (let i = 0; i < files.length; i += 1) {
            if (卸载ref.current || 导入取消ref.current) break
            const f = files[i]
            if (Number(f && f.size) > 单文件上限) {
              失败们.push({ ok: false, fileName: (f && f.name) || '', 说: '单文件超过 8MB 上限' })
              if (!卸载ref.current) 设导入结果([...成功们, ...重复们, ...失败们])
              continue
            }
            if (!卸载ref.current) 设导入进度(`正在打标入库 ${i + 1}/${files.length}：${f.name}（按 Esc 取消）`)
            try {
              const 原文 = await new Promise((resolve, reject) => {
                const fr = new FileReader()
                fr.onload = () => resolve(String(fr.result || ''))
                fr.onerror = () => reject(new Error('读取文件失败'))
                fr.readAsDataURL(f)
              })
              if (卸载ref.current || 导入取消ref.current) break
              const 逗号位 = 原文.indexOf(',')
              const dataBase64 = 逗号位 >= 0 ? 原文.slice(逗号位 + 1) : 原文
              const r = await post('/memes/import-one', {
                packId: 有效导入图库,
                fileName: f.name,
                dataBase64,
                autoTag: true,
              }, 90000)
              if (r && r.ok) {
                if (r.duplicate === true) {
                  重复们.push({ ok: true, duplicate: true, ...r, fileName: f.name })
                } else {
                  成功们.push({ ok: true, ...r, fileName: f.name })
                }
              } else {
                失败们.push({ ok: false, fileName: f.name, 说: (r && r.说) || '入库失败' })
              }
            } catch (error) {
              失败们.push({ ok: false, fileName: f.name, 说: String((error && error.message) || error) })
            }
            if (!卸载ref.current) 设导入结果([...成功们, ...重复们, ...失败们])
          }
          const 已中止 = 卸载ref.current || 导入取消ref.current
          if (!卸载ref.current) {
            if (已中止) {
              设导入进度(`已中止导入：新增 ${成功们.length} 张，跳过重复 ${重复们.length} 张，失败 ${失败们.length} 张`)
            } else {
              设导入进度(`导入完成：新增 ${成功们.length} 张，跳过重复 ${重复们.length} 张，失败 ${失败们.length} 张`)
            }
          }
          if (!卸载ref.current) await 拉未标数(有效导入图库)
        } finally {
          导入在途ref.current = false
          导入取消ref.current = false
          if (!卸载ref.current) {
            设导入可取消(false)
            设导入忙(false)
          }
        }
      }

      React.useEffect(() => {
        if (!导入可取消) return undefined
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const 按下 = (ev) => {
          if (ev && ev.key === 'Escape') 取消批量导入()
        }
        document.addEventListener('keydown', 按下)
        return () => document.removeEventListener('keydown', 按下)
      }, [导入可取消])

      const 执行补标 = async () => {
        设补标忙(true)
        设补标进度('')
        设补标结果(null)
        try {
          设补标进度('正在扫描未打标图片并逐张补标…')
          const r = await post('/memes/retag-pack', { packId: 有效导入图库, limit: 30 }, 180000)
          if (r && r.ok) {
            设补标结果(r)
            设补标进度(`补标完成：未标 ${r.totalUntagged || 0} 张，本次处理 ${r.processed || 0} 张，成功 ${r.updated || 0}，失败 ${r.failed || 0}`)
            await 拉未标数(有效导入图库)
          } else {
            设补标进度((r && r.说) || '补标失败')
          }
        } finally {
          设补标忙(false)
        }
      }

      const 刷新大事件 = async () => {
        设大事件忙(true)
        try {
          await 拉大事件()
        } finally {
          设大事件忙(false)
        }
      }

      const 整理大事件 = async (补 = {}) => {
        设大事件忙(true)
        try {
          const r = await post(
            '/digests',
            { action: 'run', days: 5, force: 大事件强制, ...补 },
            30000,
          )
          设大事件说((r && r.说) || (r && r.ok ? '整理完成' : '整理失败'))
          if (r && r.groups) 设大事件(r)
          else await 拉大事件()
        } finally {
          设大事件忙(false)
        }
      }

      const 删除大事件日期 = async (group, date, fileKey = '') => {
        try {
          if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm(`确定删除「${group}」${date} 的大事件记忆？`)) return
          }
        } catch (error) {}
        设大事件忙(true)
        try {
          const r = await post('/digests', { action: 'delete_date', group, fileKey, date }, 30000)
          设大事件说((r && r.说) || (r && r.ok ? '已删除' : '删除失败'))
          if (r && r.groups) 设大事件(r)
          else await 拉大事件()
        } finally {
          设大事件忙(false)
        }
      }

      const 改配置 = (补) => {
        编辑代际ref.current += 1
        非令牌脏ref.current = true
        设态((旧) => (旧 ? { ...旧, 配置: { ...旧.配置, ...补 } } : 旧))
        设脏2(true)
      }

      const 整数框属性 = (key, defVal, min, max, extraStyle = {}) => ({
        style: { ...S.input, width: 90, ...extraStyle },
        type: 'number',
        min,
        max,
        value: 配置[key] === '' ? '' : (配置[key] == null ? defVal : 配置[key]),
        onChange: (e) => {
          const raw = e.target.value
          if (raw === '') { 改配置({ [key]: '' }); return }
          const n = Number(raw)
          if (Number.isFinite(n)) 改配置({ [key]: n })
        },
        onBlur: (e) => {
          const raw = String(e.target.value || '').trim()
          const n = raw === '' ? defVal : Number(raw)
          const clamped = Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : defVal
          if (配置[key] !== clamped) 改配置({ [key]: clamped })
        },
      })

      const 放弃改动 = async () => {
        编辑代际ref.current += 1
        设脏2(false)
        设令牌新值状态('')
        设令牌清空请求状态(false)
        设表单重置号((n) => n + 1)
        await 拉({ force: true })
        设说('已放弃未保存的改动，恢复为当前生效配置')
      }

      const 生成Agents = async (workspaceId = '') => {
        设体检忙(true)
        try {
          const wid = typeof workspaceId === 'string' ? workspaceId.trim() : ''
          const r = await post('/ensure-agents', wid ? { workspaceId: wid } : {}, 20000)
          设体检说((r && r.说) || (r && r.ok ? '已写入 AGENTS.md 模板' : '写入失败'))
          if (wid) 设说((r && r.说) || (r && r.ok ? '已为目标工作区写入 AGENTS.md 模板' : '写入失败'))
          if (r && r.ok) void 拉({ force: true })
        } finally {
          设体检忙(false)
        }
      }

      const 构建待存配置 = () => {
        const cfg = { ...(态.配置 || {}) }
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
        if (令牌清空请求) cfg.令牌 = ''
        else if (令牌新值.trim()) cfg.令牌 = 令牌新值.trim()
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

      const 校验配置可保存 = (cfg) => {
        const 原绑定 = Array.isArray(cfg.绑定) ? cfg.绑定 : []
        const 绑 = 原绑定.map((b) => (b && typeof b === 'object'
          ? { ...b, 聊天: String(b.聊天 == null ? '' : b.聊天).trim(), 会话: String(b.会话 == null ? '' : b.会话).trim() }
          : b))
        cfg.绑定 = 绑
        const 缺 = 绑
          .map((b, i) => ({ i: i + 1, 空: !String((b && b.聊天) || '').trim() || !String((b && b.会话) || '').trim() }))
          .filter((x) => x.空)
        if (缺.length) {
          设页签('overview')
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
          设页签('overview')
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
            设页签('group')
            return `第 ${残缺.map((x) => x.i).join('、')} 个人设缺少必填项（${残缺[0].缺}）—— id / name / workspaceId 都要填，别名等数组字段可为空数组`
          }
          if (重id.length) {
            设页签('group')
            return `第 ${重id.map((x) => x.i).join('、')} 个人设的 id「${重id[0].id}」与第 ${重id[0].首} 个人设重复，请改成唯一 id`
          }
        }
        const 批最短 = Number(cfg.批最短秒) || 0
        const 批静默 = Number(cfg.批静默秒) || 0
        const 批最长 = Number(cfg.批最长秒) || 0
        const 批过期 = Number(cfg.批过期秒) || 0
        if (批最短 > 0 && 批最长 > 0 && 批最短 > 批最长) {
          设页签('group')
          return `「批最短秒」(${批最短}) 不能大于「批最长秒」(${批最长})`
        }
        if (批静默 > 0 && 批最长 > 0 && 批静默 > 批最长) {
          设页签('group')
          return `「批静默秒」(${批静默}) 不能大于「批最长秒」(${批最长})`
        }
        if (批最长 > 0 && 批过期 > 0 && 批最长 > 批过期) {
          设页签('group')
          return `「批最长秒」(${批最长}) 不能大于「批过期秒」(${批过期})`
        }
        if (批最短 > 0 && 批过期 > 0 && 批最短 > 批过期) {
          设页签('group')
          return `「批最短秒」(${批最短}) 不能大于「批过期秒」(${批过期})`
        }
        if (批静默 > 0 && 批过期 > 0 && 批静默 > 批过期) {
          设页签('group')
          return `「批静默秒」(${批静默}) 不能大于「批过期秒」(${批过期})`
        }
        if (cfg.每日大事件总结 === true) {
          const tm = String(cfg.大事件总结时间 || '').trim()
          const m = tm.match(/^(\d{1,2}):(\d{2})$/)
          const hh = m ? Number(m[1]) : -1
          const mm = m ? Number(m[2]) : -1
          if (!m || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
            设页签('memory')
            return `「大事件总结时间」格式不对（${tm || '空'}），请填 HH:MM（00:00~23:59）`
          }
          cfg.大事件总结时间 = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
        }
        return ''
      }

      const 存 = async () => {
        const 待存 = 构建待存配置()
        const 错 = 校验配置可保存(待存)
        if (错) { 设说(错); return }
        const 保存前代际 = 编辑代际ref.current
        设忙(true)
        try {
          const r = await post('/save', 待存)
          if (r && r.ok) {
            if (保存前代际 === 编辑代际ref.current) {
              状态代际ref.current += 1
              设态((旧) => 规范化远程态(r, 旧 && 旧.配置 ? 旧.配置.人设列表 : []))
              设脏2(false)
              设令牌新值状态('')
              设令牌清空请求状态(false)
              设表单重置号((n) => n + 1)
            }
            设说(r.说 || '保存好了')
          } else {
            设说('保存失败：' + ((r && r.说) || '未知'))
          }
        } finally {
          设忙(false)
        }
      }

      const 装依赖 = async () => {
        设忙(true)
        设展依赖(true)
        try {
          const r = await post('/bridge/install')
          设说((r && r.说) || '')
        } finally {
          设忙(false)
        }
        void 拉({ force: true })
      }

      const 起 = async () => {
        设忙(true)
        try {
          // 起桥要挑 Python / 验 venv，慢机器上可能超过 12 秒，单独放宽到 35 秒。
          const r = await post('/bridge/start', {}, 35000)
          设说((r && r.说) || '')
        } finally {
          设忙(false)
        }
        void 拉({ force: true })
      }

      const 停 = async () => {
        设忙(true)
        try {
          // 点停之前先把未保存的脏配置落盘，避免停桥后丢失改动。
          if (脏ref.current && 态 && 态.配置) {
            const 待存 = 构建待存配置()
            const 错 = 校验配置可保存(待存)
            if (错) { 设说(错); return }
            const 保存前代际 = 编辑代际ref.current
            const s = await post('/save', 待存)
            if (!s || !s.ok) {
              设说('保存失败，已取消停止：' + ((s && s.说) || '未知'))
              return
            }
            if (保存前代际 === 编辑代际ref.current) {
              状态代际ref.current += 1
              设态((旧) => 规范化远程态(s, 旧 && 旧.配置 ? 旧.配置.人设列表 : []))
              设脏2(false)
              设令牌新值状态('')
              设令牌清空请求状态(false)
              设表单重置号((n) => n + 1)
            }
          }
          const r = await post('/bridge/stop')
          设说((r && r.说) || '')
        } finally {
          设忙(false)
        }
        void 拉({ force: true })
      }

      const 测发 = async () => {
        设忙(true)
        try {
          const r = await post('/test-send', {})
          设说((r && r.说) || '')
        } finally {
          设忙(false)
        }
      }

      const 测收 = async () => {
        设忙(true)
        try {
          const r = await post('/test-inbound', {})
          设说((r && r.说) || '')
        } finally {
          设忙(false)
        }
      }

      const 查更新 = async () => {
        设查中(true)
        try {
          const d = await get('/check-update')
          设更新(d || { ok: false, 说: '没拿到结果' })
        } finally {
          设查中(false)
        }
      }

      const 测辅助通道 = async () => {
        设通道测中(true)
        设通道测果(null)
        try {
          const r = await post('/llm-test', {}, 20000)
          设通道测果(r || { ok: false, 说: '请求超时或宿主无响应' })
        } finally {
          设通道测中(false)
        }
      }

      const 立即换房 = async (目标, opts = {}) => {
        const 标 = String(目标 || '').trim()
        if (!标) return
        const 清空 = opts.clean !== undefined ? Boolean(opts.clean) : Boolean(换新清空)
        const 是全换 = 标 === '__all__'
        const 是默认 = 标 === '__default__'
        if (是全换) {
          try {
            if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
              const 模式文 = 清空 ? '纯清空重开（不带旧对话）' : '保留交接记忆'
              if (!window.confirm(`确定为所有已保存的绑定会话和默认会话一键换新吗？\n当前模式：${模式文}；旧会话都会原样留档不删。`)) {
                return
              }
            }
          } catch (error) {}
        }
        设忙(true)
        try {
          const body = 是全换
            ? { target: 'all', clean: 清空, useDefaultModel: true }
            : 是默认
              ? { target: 'default', clean: 清空, useDefaultModel: true }
              : { chat: 标, clean: 清空, useDefaultModel: true }
          const r = await post('/rotate', body, 是全换 ? 60000 : 25000)
          if (r && (r.ok || r.partial)) {
            // 仅局部同步已切换的新 sessionId，绝不覆盖用户手上未保存的其他草稿字段
            const 成功项 = Array.isArray(r.results) ? r.results.filter((x) => x && x.ok && x.sessionId) : (r.sessionId ? [r] : [])
            if (成功项.length) {
              状态代际ref.current += 1
              设态((旧) => {
                if (!旧 || !旧.配置) return 旧
                let 新默认 = 旧.配置.默认会话
                let 新绑定 = Array.isArray(旧.配置.绑定) ? 旧.配置.绑定.slice() : []
                for (const item of 成功项) {
                  if (item.target === 'default' || item.chat === '默认会话') {
                    新默认 = item.sessionId
                  } else if (item.chat) {
                    新绑定 = 新绑定.map((b) => (b.聊天 === item.chat ? { ...b, 会话: item.sessionId } : b))
                  }
                }
                return { ...旧, 配置: { ...旧.配置, 默认会话: 新默认, 绑定: 新绑定 } }
              })
            }
          }
          设说(
            (r && r.说)
              || (r && r.ok
                ? (是全换 ? '已全部换新会话' : 是默认 ? '已为「默认会话」换新会话' : `已为「${标}」换新会话`)
                : '换房失败'),
          )
          void 拉({ force: true })
        } finally {
          设忙(false)
        }
      }

      const 立即切人设 = async ({ personaId = '', target = 'default', chat = '', useDefault = false } = {}) => {
        const pid = String(personaId || '').trim()
        if (!pid && !useDefault) return
        const 是全切 = target === 'all'
        const 是默认 = target === 'default' && !chat
        if (是全切) {
          try {
            if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
              if (!window.confirm('确定将全部已保存的绑定会话和默认会话统一切换到该人设工作区吗？旧会话都会原样留档不删。')) {
                return
              }
            }
          } catch (error) {}
        }
        设人设切中(`${target}:${chat || ''}:${pid || 'default'}`)
        设忙(true)
        try {
          const r = await post(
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
            if (成功项.length) {
              状态代际ref.current += 1
              设态((旧) => {
                if (!旧 || !旧.配置) return 旧
                let 新默认 = 旧.配置.默认会话
                let 新绑定 = Array.isArray(旧.配置.绑定) ? 旧.配置.绑定.slice() : []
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
                return { ...旧, 配置: { ...旧.配置, 默认会话: 新默认, 绑定: 新绑定 } }
              })
            }
          }
          设说((r && r.说) || (r && r.ok ? (是默认 ? '已切换默认会话人设' : '已切换人设') : '切换人设失败'))
          void 拉({ force: true })
        } finally {
          设忙(false)
          设人设切中('')
        }
      }

      const 取消提醒 = async (rid) => {
        const id = String(rid || '').trim()
        if (!id) return
        设忙(true)
        try {
          const r = await post('/reminders/cancel', { id })
          if (r && r.ok) {
            状态代际ref.current += 1
            设态((旧) => {
              if (!旧) return 旧
              const 原列 = Array.isArray(旧.提醒列表) ? 旧.提醒列表 : []
              const 新列 = 原列.filter((x) => x && x.id !== id)
              return {
                ...旧,
                提醒列表: 新列,
                健康: 旧.健康 ? { ...旧.健康, 待触发提醒数: 新列.length } : 旧.健康,
              }
            })
            设说(`已取消定时提醒 #${id}`)
          } else {
            设说((r && r.说) || '取消提醒失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 重新泊车副屏 = async () => {
        设忙(true)
        try {
          const r = await post('/bridge/command', { action: 'repark_popouts' })
          设说((r && r.说) || (r && r.ok ? '已下发重新泊车副屏指令' : '下发指令失败'))
        } finally {
          设忙(false)
        }
      }

      const 弹出缺失子窗 = async () => {
        设忙(true)
        try {
          const r = await post('/bridge/command', { action: 'ensure_popouts' })
          设说((r && r.说) || (r && r.ok ? '已下发弹出缺失子窗指令' : '下发指令失败'))
        } finally {
          设忙(false)
        }
      }

      const 停bili轮询 = () => {
        bili代际ref.current += 1
        if (bili轮询ref.current) {
          clearTimeout(bili轮询ref.current)
          bili轮询ref.current = null
        }
      }

      React.useEffect(() => {
        卸载ref.current = false
        return () => {
          卸载ref.current = true
          停bili轮询()
        }
      }, [])

      const 查bili登录态 = async () => {
        设bili忙(true)
        try {
          const r = await post('/bili/status', {})
          if (r && r.ok) {
            设bili态(r)
            if (r.loggedIn && !r.paused) {
              设bili说(`✓ B 站已登录（${r.uname || r.mid}）${r.hasRefreshToken ? ' · 独立扫码会话' : ''}`)
            } else if (r.paused) {
              设bili说(`⚠ 插件已暂停（${r.pauseReason || 'PERSISTENT_PAUSE'}），请扫码重登或解除暂停锁`)
            } else {
              设bili说('○ B 站未登录或 Cookie 已过期，点「扫码登录 B 站」刷新')
            }
          } else {
            设bili说((r && r.说) || '查询 B 站登录态失败')
          }
        } finally {
          设bili忙(false)
        }
      }

      const 开始bili扫码 = async () => {
        停bili轮询()
        const gen = bili代际ref.current
        设bili忙(true)
        设bili说('正在向 B 站申请官方登录二维码…')
        try {
          const r = await post('/bili/qr-start', {})
          if (卸载ref.current || gen !== bili代际ref.current) return
          if (!r || !r.ok || !r.svgDataUrl || !r.qrcodeKey) {
            设bili说((r && r.说) || '申请二维码失败')
            return
          }
          if (!/^data:image\/(?:svg\+xml|png|jpeg|webp);/i.test(String(r.svgDataUrl))) {
            设bili说('二维码数据格式不合法，已拒绝显示')
            return
          }
          设bili二维码({ qrcodeKey: r.qrcodeKey, svgDataUrl: r.svgDataUrl })
          设bili说(r.说 || '请用手机 B 站 App 扫一扫二维码，并在手机上点「确认登录」')
          const key = r.qrcodeKey
          let 连续错 = 0
          let 忙中 = false
          const 跑轮询 = async () => {
            if (卸载ref.current || gen !== bili代际ref.current || 忙中) return
            忙中 = true
            try {
              const pr = await post('/bili/qr-poll', { qrcodeKey: key }, 25000)
              if (卸载ref.current || gen !== bili代际ref.current) return
              if (!pr) {
                连续错 += 1
                if (连续错 >= 3) {
                  停bili轮询()
                  设bili二维码(null)
                  设bili说('B 站扫码状态查询多次无响应，已停止轮询')
                  return
                }
              } else {
                连续错 = 0
                if (pr.status === 'waiting' || pr.status === 'scanned') {
                  if (pr.说) 设bili说(pr.说)
                } else {
                  停bili轮询()
                  设bili二维码(null)
                  设bili说(pr.说 || (pr.ok ? '登录成功' : '扫码失败'))
                  if (pr.ok && pr.status === 'confirmed') {
                    void 查bili登录态()
                  }
                  return
                }
              }
            } catch (e) {
              连续错 += 1
              if (连续错 >= 3) {
                停bili轮询()
                设bili二维码(null)
                设bili说('B 站扫码查询出错，已停止轮询')
                return
              }
            } finally {
              忙中 = false
            }
            if (!卸载ref.current && gen === bili代际ref.current && bili轮询ref.current !== null) {
              clearTimeout(bili轮询ref.current)
              bili轮询ref.current = setTimeout(跑轮询, 2000)
            }
          }
          if (bili轮询ref.current) {
            clearTimeout(bili轮询ref.current)
            bili轮询ref.current = null
          }
          bili轮询ref.current = setTimeout(跑轮询, 2000)
        } finally {
          if (gen === bili代际ref.current) 设bili忙(false)
        }
      }

      const 取消bili扫码 = () => {
        停bili轮询()
        设bili忙(false)
        设bili二维码(null)
        设bili说('已取消扫码')
      }

      const 解锁bili暂停 = async () => {
        设bili忙(true)
        try {
          const r = await post('/bili/resume', {})
          设bili说((r && r.说) || (r && r.ok ? '已解除暂停锁' : '解除暂停失败'))
          if (r && r.ok) void 查bili登录态()
        } finally {
          设bili忙(false)
        }
      }

      const 导出脱敏配置 = async () => {
        设忙(true)
        try {
          const r = await get('/config/export-safe')
          if (r && r.ok && r.payload) {
            const text = JSON.stringify(r.payload, null, 2)
            设导出文本(text)
            设展导入导出(true)
            let copied = false
            try {
              if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text)
                copied = true
              }
            } catch (error) {}
            设说(copied ? '脱敏配置已生成并复制到剪贴板（已自动剥离密钥/主人/绑定）' : '脱敏配置已生成（见下方文本框）')
          } else {
            设说((r && r.说) || '导出失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 导入脱敏配置 = async () => {
        const raw = String(导入文本 || '').trim()
        if (!raw) return 设说('请先粘贴要导入的脱敏配置 JSON')
        let parsed = null
        try {
          parsed = JSON.parse(raw)
        } catch (error) {
          return 设说('JSON 格式不对：' + String((error && error.message) || error))
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return 设说('脱敏配置必须是一个 JSON 对象（不能是数组或空值）')
        }
        设忙(true)
        try {
          const r = await post('/config/import-safe', { payload: parsed })
          if (r && r.ok) {
            状态代际ref.current += 1
            设态((旧) => 规范化远程态(r, 旧 && 旧.配置 ? 旧.配置.人设列表 : []))
            设脏2(false)
            设令牌新值状态('')
            设令牌清空请求状态(false)
            设表单重置号((n) => n + 1)
            设导入文本('')
            设说(r.说 || '导入成功')
          } else {
            设说((r && r.说) || '导入失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 刷新反重力额度 = async () => {
        设忙(true)
        try {
          const r = await post('/agy/refresh', {})
          if (r && r.ok) {
            状态代际ref.current += 1
            设态((旧) => {
              const 旧人设 = 旧 && 旧.配置 ? 旧.配置.人设列表 : []
              const 目标 = 旧 && 脏ref.current ? { ...r, 配置: 旧.配置 } : r
              return 规范化远程态(目标, 旧人设)
            })
            设说(r.说 || '反重力额度已刷新')
          } else {
            设说((r && r.说) || '刷新反重力额度失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 检测画图状态 = async () => {
        设忙(true)
        try {
          const r = await post('/draw/status', {})
          if (r) {
            状态代际ref.current += 1
            设态((旧) => (旧 ? { ...旧, 画图: r.画图 || 旧.画图, ...(r.视频配额 ? { 视频配额: r.视频配额 } : {}) } : 旧))
            设说(r.说 || (r.ok ? '画图浏览器已检测' : '检测画图状态失败'))
          }
        } finally {
          设忙(false)
        }
      }

      const 恢复画图队列 = async (force = false) => {
        设忙(true)
        try {
          const r = await post('/draw/resume', { force })
          if (r) {
            状态代际ref.current += 1
            设态((旧) => (旧 ? { ...旧, 画图: r.画图 || 旧.画图 } : 旧))
            设说(r.说 || (r.ok ? '画图队列已恢复' : '尚未恢复画图队列'))
          }
        } finally {
          设忙(false)
        }
      }

      const 清空画图队列 = async () => {
        设忙(true)
        try {
          const r = await post('/draw/cancel', {})
          if (r) {
            状态代际ref.current += 1
            设态((旧) => (旧 ? { ...旧, 画图: r.画图 || 旧.画图 } : 旧))
            设说(r.说 || '已清空画图排队')
          }
        } finally {
          设忙(false)
        }
      }

      const 启动画图浏览器 = async () => {
        设忙(true)
        try {
          const r = await post('/draw/launch', {})
          if (r) {
            状态代际ref.current += 1
            设态((旧) => (旧 ? { ...旧, 画图: r.画图 || 旧.画图 } : 旧))
            设说(r.说 || (r.ok ? '已启动专用 Chrome' : '启动专用 Chrome 失败'))
          }
        } finally {
          设忙(false)
        }
      }

      const 拉回画图窗口 = async () => {
        设忙(true)
        try {
          const r = await post('/draw/focus', {})
          if (r) {
            状态代际ref.current += 1
            设态((旧) => (旧 ? { ...旧, 画图: r.画图 || 旧.画图 } : 旧))
            设说(r.说 || (r.ok ? '已将画图窗口拉回主屏' : '拉回主屏失败'))
          }
        } finally {
          设忙(false)
        }
      }

      const 停靠画图窗口 = async () => {
        设忙(true)
        try {
          const r = await post('/draw/park', {})
          if (r) {
            状态代际ref.current += 1
            设态((旧) => (旧 ? { ...旧, 画图: r.画图 || 旧.画图 } : 旧))
            设说(r.说 || (r.ok ? '已将画图窗口停靠到 3 号副屏' : '停靠副屏失败'))
          }
        } finally {
          设忙(false)
        }
      }

      // ---------- 运维日志查询 / 链路追踪 / 限时 DEBUG / 脱敏诊断包 ----------
      const 日志查询串 = (过滤, 覆盖 = {}) => {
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

      const 查日志 = React.useCallback(async (覆盖 = {}, 选项 = {}) => {
        const 当 = 日志过滤ref.current
        const 覆盖副本 = { ...(覆盖 || {}) }
        const 游标 = 覆盖副本.cursor !== undefined ? 覆盖副本.cursor : ''
        const 代 = ++日志代际ref.current
        设日志载入中(true)
        try {
          const d = await get('/logs/query?' + 日志查询串(当, { ...覆盖副本, cursor: 游标 }))
          if (代 !== 日志代际ref.current) return d
          if (!d || !d.ok) {
            设日志说((d && d.说) || '日志查询失败')
            return d
          }
          const 新项 = Array.isArray(d.items) ? d.items : []
          设日志结果((旧) => {
            let 合并 = 新项
            if (选项 && 选项.appendOlder && 旧 && Array.isArray(旧.items) && 旧.items.length) {
              const 见过 = new Set()
              合并 = []
              for (const x of [...新项, ...旧.items]) {
                const k = `${x.source || ''}|${x.seq || ''}|${x.ts || ''}|${x.msg || ''}`
                if (见过.has(k)) continue
                见过.add(k)
                合并.push(x)
              }
            }
            return {
              items: 合并,
              totalMatched: Number(d.totalMatched || 0),
              hasMore: Boolean(d.hasMore),
              nextCursor: String(d.nextCursor || ''),
              meta: d.meta || null,
            }
          })
          if (d.meta) {
            设态((旧) => (旧 ? { ...旧, 日志摘要: { ...(旧.日志摘要 || {}), ...d.meta } } : 旧))
          }
          设日志说(新项.length ? '' : '当前过滤条件下没有日志')
          return d
        } finally {
          if (代 === 日志代际ref.current) 设日志载入中(false)
        }
      }, [])

      const 改日志过滤 = (补 = {}) => {
        const 新 = { ...日志过滤ref.current, ...(补 || {}) }
        日志过滤ref.current = 新
        设日志过滤(新)
        if (补 && Object.prototype.hasOwnProperty.call(补, 'traceId') && !补.traceId) {
          链路代际ref.current += 1
          设链路态(null)
        }
        // 统一由下方带 250ms 文本防抖的 useEffect 触发一次 /logs/query，避免双倍请求。
      }

      const 刷新日志 = async () => {
        设日志说('')
        return await 查日志({ cursor: '' })
      }

      const 清屏日志 = () => {
        改日志过滤({ sinceMs: Date.now() })
      }

      const 看链路 = async (traceId) => {
        const tid = String(traceId || '').trim()
        if (!tid) return null
        改日志过滤({ traceId: tid, q: '' })
        const 代 = ++链路代际ref.current
        const d = await get('/logs/trace?traceId=' + encodeURIComponent(tid))
        if (卸载ref.current || 代 !== 链路代际ref.current) return d
        if (d && d.ok) {
          设链路态(d)
          设日志说('')
        } else {
          设日志说((d && d.说) || '链路时间线查询失败')
        }
        return d
      }

      const 退出链路视图 = () => {
        链路代际ref.current += 1
        设链路态(null)
        改日志过滤({ traceId: '' })
      }

      const 加载更早日志 = async () => {
        const 当前 = 日志结果ref.current
        if (!当前 || !当前.hasMore || !当前.nextCursor) return null
        return await 查日志({ cursor: 当前.nextCursor }, { appendOlder: true })
      }

      const 切限时调试 = async (分钟 = 10) => {
        const n = Number(分钟)
        if (!Number.isFinite(n) || n < 0 || n > 60) {
          设说('限时 DEBUG 分钟数需在 0~60 之间')
          return null
        }
        设调试忙(true)
        try {
          const r = await post('/logs/level', { debugMinutes: Math.floor(n) }, 15000)
          if (r && r.ok) {
            if (r.日志摘要) {
              状态代际ref.current += 1
              设态((旧) => (旧 ? { ...旧, 日志摘要: r.日志摘要 } : 旧))
            }
            设说(r.说 || '日志级别已更新')
          } else {
            设说((r && r.说) || '切换日志级别失败')
          }
          return r
        } finally {
          设调试忙(false)
        }
      }

      const 导出诊断包 = async (格式 = 'txt', 下载 = true) => {
        const fmt = 格式 === 'json' ? 'json' : 'txt'
        设诊断忙(true)
        设诊断说('')
        try {
          const tid = String(
            (链路ref.current && 链路ref.current.traceId)
            || (日志过滤ref.current && 日志过滤ref.current.traceId)
            || '',
          ).trim()
          const r = await post('/diagnostics/bundle', {
            format: fmt,
            lines: 300,
            traceId: tid,
            maskChatText: true,
          }, 45000)
          if (!r || !r.ok) {
            设诊断说((r && r.说) || '生成诊断包失败')
            return r
          }
          const content = String(r.content || '')
          if (下载) {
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
            设诊断说(`已下载脱敏诊断包：${r.filename || ''}`)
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
            设诊断说(copied ? '脱敏诊断包已生成并复制到剪贴板' : '脱敏诊断包已生成（可改用下载 .txt / .json）')
          }
          return r
        } finally {
          设诊断忙(false)
        }
      }

      React.useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        let 松开定时器 = null
        const 清除松开定时器 = () => {
          if (松开定时器 !== null) {
            clearTimeout(松开定时器)
            松开定时器 = null
          }
        }
        const 按下 = () => {
          清除松开定时器()
          选字中ref.current = true
        }
        const 松开 = () => {
          清除松开定时器()
          松开定时器 = setTimeout(() => {
            松开定时器 = null
            选字中ref.current = false
          }, 0)
        }
        const 复位选字 = () => {
          清除松开定时器()
          选字中ref.current = false
        }
        document.addEventListener('mousedown', 按下)
        document.addEventListener('mouseup', 松开)
        const 有window = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
        if (有window) {
          window.addEventListener('blur', 复位选字)
          window.addEventListener('dragend', 复位选字)
        }
        return () => {
          清除松开定时器()
          document.removeEventListener('mousedown', 按下)
          document.removeEventListener('mouseup', 松开)
          if (有window) {
            window.removeEventListener('blur', 复位选字)
            window.removeEventListener('dragend', 复位选字)
          }
          选字中ref.current = false
        }
      }, [])

      const 日志摘要 = (态 && 态.日志摘要) || (日志结果 && 日志结果.meta) || {}
      const 调试截止 = Number(日志摘要.debugUntilMs || 0) || 0
      const 当前时间戳 = Number(现在刻 || Date.now()) || Date.now()
      const 调试剩余秒 = 调试截止 > 0
        ? Math.max(0, Math.ceil((调试截止 - 现在刻) / 1000))
        : Math.max(0, Number(日志摘要.debugRemainSec) || 0)
      const 调试进行中 = 调试截止 > 当前时间戳 || 调试剩余秒 > 0

      React.useEffect(() => {
        if (!看运维 || !调试进行中) return undefined
        设现在刻(Date.now())
        const t = setInterval(() => 设现在刻(Date.now()), 1000)
        return () => clearInterval(t)
      }, [看运维, 调试进行中])

      React.useEffect(() => {
        if (!看运维) return undefined
        let 已清理 = false
        const 拉一次 = async () => {
          if (已清理 || 卸载ref.current) return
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
            await 查日志({ cursor: '' })
          } finally {
            日志在途ref.current = false
            if (日志待补查ref.current && !卸载ref.current) {
              日志待补查ref.current = false
              const 最新拉一次 = 日志拉一次ref.current
              if (typeof 最新拉一次 === 'function') {
                setTimeout(() => { void 最新拉一次() }, 0)
              }
            }
          }
        }
        日志拉一次ref.current = 拉一次
        const 调度 = (delay = 4000, 继续轮询 = true) => {
          if (已清理 || 卸载ref.current) return
          if (typeof document !== 'undefined' && document.hidden) return
          if (日志轮询ref.current) {
            clearTimeout(日志轮询ref.current)
            日志轮询ref.current = null
          }
          const 定时器 = setTimeout(async () => {
            if (日志轮询ref.current === 定时器) 日志轮询ref.current = null
            if (已清理 || 卸载ref.current) return
            if (typeof document !== 'undefined' && document.hidden) return
            try {
              await 拉一次()
            } finally {
              if (继续轮询 && 日志过滤.scope === 'memory') 调度(4000, true)
            }
          }, delay)
          日志轮询ref.current = 定时器
        }
        const 处理可见性 = () => {
          if (typeof document !== 'undefined' && document.hidden) {
            if (日志轮询ref.current) {
              clearTimeout(日志轮询ref.current)
              日志轮询ref.current = null
            }
            return
          }
          调度(0, 日志过滤.scope === 'memory')
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', 处理可见性)
        }
        const 上一 = 日志上次过滤ref.current
        const 当前快照 = {
          source: 日志过滤.source,
          scope: 日志过滤.scope,
          level: 日志过滤.level,
          mod: 日志过滤.mod,
          traceId: 日志过滤.traceId,
          q: 日志过滤.q,
          sinceMs: 日志过滤.sinceMs,
        }
        日志上次过滤ref.current = 当前快照
        let 首次延迟 = 0
        if (上一) {
          const 非文本变化 =
            上一.source !== 当前快照.source
            || 上一.scope !== 当前快照.scope
            || 上一.level !== 当前快照.level
            || 上一.sinceMs !== 当前快照.sinceMs
          const 文本变化 =
            上一.mod !== 当前快照.mod
            || 上一.traceId !== 当前快照.traceId
            || 上一.q !== 当前快照.q
          if (文本变化 && !非文本变化) 首次延迟 = 250
        }
        调度(首次延迟, 日志过滤.scope === 'memory')
        return () => {
          已清理 = true
          日志代际ref.current += 1
          if (日志轮询ref.current) {
            clearTimeout(日志轮询ref.current)
            日志轮询ref.current = null
          }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', 处理可见性)
          }
        }
      }, [
        看运维,
        日志过滤.source,
        日志过滤.scope,
        日志过滤.level,
        日志过滤.mod,
        日志过滤.traceId,
        日志过滤.q,
        日志过滤.sinceMs,
        查日志,
      ])

      if (!态) return h('div', { style: { ...S.wrap, padding: '16px 18px' } }, '读取中…')

      const 配置 = 态.配置 || {}
      const 桥 = 态.桥接 || {}
      const 会话们 = 态.活着的会话 || []
      const 工作区们 = Array.isArray(态.工作区列表) ? 态.工作区列表 : []
      const 人设们 = Array.isArray(配置.人设列表) ? 配置.人设列表 : []
      const 绑定 = 配置.绑定 || []
      const 屏蔽规则 = Array.isArray(配置.屏蔽规则) ? 配置.屏蔽规则 : []
      const 健康 = 态.健康 || {}

      const 子窗们 = Array.isArray(健康.独立子窗) ? 健康.独立子窗 : []
      const 膨胀会话 = Array.isArray(健康.膨胀会话) ? 健康.膨胀会话 : []
      const 拦截们 = Array.isArray(健康.最近拦截) ? 健康.最近拦截 : []
      const 熔断秒 = Number(健康.熔断秒) || 0
      const 队列积压 = Number(健康.队列积压 != null ? 健康.队列积压 : 态.待发队列) || 0
      const 缓存条数 = Number(健康.看图缓存条数) || 0
      const 缓存上限 = Number(配置.看图缓存上限) || 500
      const 分桶卡表 = 态.分桶人物卡 && typeof 态.分桶人物卡 === 'object' ? 态.分桶人物卡 : null
      const 卡表 = (分桶卡表 && 分桶卡表[有效记忆桶])
        ? 分桶卡表[有效记忆桶]
        : (态.人物卡 && typeof 态.人物卡 === 'object' ? 态.人物卡 : {})
      const 卡列 = Object.entries(卡表)
        .map(([wxid, p]) => ({ wxid, ...(p && typeof p === 'object' ? p : {}) }))
        .sort((a, b) => Number(b.count || 0) - Number(a.count || 0))
      const 人物卡数 = Number(健康.人物卡数量) || 卡列.length
      const 提醒列 = Array.isArray(态.提醒列表) ? 态.提醒列表 : []
      const 画图 = (态 && 态.画图) || {}
      const 视频配额 = (态 && 态.视频配额) || 画图.视频配额 || {}
      const 视频配额上限 = Number.isFinite(Number(配置.群友每日视频上限)) ? Number(配置.群友每日视频上限) : 5
      const 视频配额已用 = Number(视频配额.used) || 0
      const 视频配额在途 = Math.max(0, Math.floor(Number(画图.inFlightGuestVideoCount) || 0))
      const 视频配额剩余 = 视频配额.remaining != null
        ? Math.max(0, Number(视频配额.remaining) || 0)
        : Math.max(0, 视频配额上限 - 视频配额已用)
      const 视频配额真实剩余 = Math.max(0, 视频配额剩余 - 视频配额在途)

      const 概览有告警 =
        健康.微信在线 === false ||
        健康.UIA存活 === false ||
        熔断秒 > 0 ||
        膨胀会话.length > 0 ||
        Boolean(健康.最近报错) ||
        Boolean(画图.pausedForAuth)
      const 运维有告警 = !桥.python || Boolean(桥.安装?.失败)

      const 会话下拉 = (值, 改, 允许空) => {
        const 中 = 会话们.find((x) => 键(x.id) === 键(值))
        return h(
          'select',
          {
            style: { ...S.input, minWidth: 260, maxWidth: '100%' },
            value: 中 ? 中.id : 值 || '',
            onChange: (e) => 改(e.target.value),
          },
          允许空 ? h('option', { value: '' }, '（不选）') : null,
          会话们.map((s) =>
            h('option', { key: s.id, value: s.id }, (s.标题 || '（没标题）') + '  ·  ' + String(s.id).slice(-8)),
          ),
          !中 && 值 ? h('option', { value: 值 }, '（已不活）' + String(值).slice(-8)) : null,
        )
      }

      // ---------- 统一屏蔽规则辅助 ----------
      const 群候选 = (态.最近聊天 || []).filter((x) => String(x.类型 || '').includes('群'))
      const 选中群名 = 新规则范围.startsWith('group:') ? 新规则范围.slice(6) : ''
      const 群条 = 选中群名 ? 群候选.find((x) => x.名 === 选中群名) : null
      const 群人候选 = (群条 && Array.isArray(群条.成员) ? 群条.成员 : []).slice()
      const 人物卡列表 = Array.isArray(态.人物卡)
        ? 态.人物卡
        : (态.人物卡 && typeof 态.人物卡 === 'object' ? Object.values(态.人物卡) : [])
      const 全局人候选 = [
        ...new Set([
          ...人物卡列表.map((p) => String((p && p.name) || '').trim()).filter(Boolean),
          ...人物卡列表.map((p) => String((p && p.wxid) || '').trim()).filter(Boolean),
          ...群候选.flatMap((g) => (Array.isArray(g.成员) ? g.成员 : [])),
        ]),
      ]

      const 规则去重键 = (r) =>
        `${r.type}\0${String(r.target || '').trim().toLowerCase()}\0${r.type === 'user' ? String(r.chat || '*').trim().toLowerCase() : ''}`

      const 写入屏蔽规则 = (新条目) => {
        const key = 规则去重键(新条目)
        const 过滤 = 屏蔽规则.filter((r) => 规则去重键(r) !== key)
        改配置({ 屏蔽规则: 过滤.concat([新条目]) })
      }

      const 添加屏蔽规则 = () => {
        const 目标 = String(新规则目标 || '').trim()
        if (!目标) return
        const mode = 新规则模式 === 'diary_only' ? 'diary_only' : 'block'
        let 条目
        if (新规则范围 === '__chat__') {
          条目 = { type: 'chat', target: 目标, mode }
        } else {
          const chat = 新规则范围 === '__user_all__' ? '*' : 新规则范围.slice(6)
          const 命中卡 = 人物卡列表.find((p) => p && (p.wxid === 目标 || p.name === 目标))
          条目 = {
            type: 'user',
            target: 目标,
            chat: chat || '*',
            mode,
            ...(命中卡 && 命中卡.wxid === 目标 && 命中卡.name && 命中卡.name !== 目标 ? { label: 命中卡.name } : {}),
          }
        }
        写入屏蔽规则(条目)
        设新规则目标('')
      }

      const 删屏蔽规则 = (idx) => {
        改配置({ 屏蔽规则: 屏蔽规则.filter((_, i) => i !== idx) })
      }

      const 切换规则模式 = (idx) => {
        const 下一 = 屏蔽规则.map((r, i) =>
          i === idx ? { ...r, mode: r.mode === 'diary_only' ? 'block' : 'diary_only' } : r,
        )
        改配置({ 屏蔽规则: 下一 })
      }

      const 查人物屏蔽规则 = (wxid, name) => {
        const w = String(wxid || '').trim().toLowerCase()
        const n = String(name || '').trim().toLowerCase()
        return (
          屏蔽规则.find((r) => {
            if (!r || r.type !== 'user' || (r.chat || '*') !== '*') return false
            const t = String(r.target || '').trim().toLowerCase()
            return (w && t === w) || (n && t === n)
          }) || null
        )
      }

      const 设人物快捷屏蔽 = (p, mode) => {
        if (!p) return
        const wxid = String(p.wxid || '').trim()
        const name = String(p.name || '').trim()
        const target = wxid || name
        if (!target) return
        const wLow = wxid.toLowerCase()
        const nLow = name.toLowerCase()
        const 去旧 = 屏蔽规则.filter((r) => {
          if (!r || r.type !== 'user' || (r.chat || '*') !== '*') return true
          const t = String(r.target || '').trim().toLowerCase()
          return !(wLow && t === wLow) && !(nLow && t === nLow)
        })
        if (!mode) {
          改配置({ 屏蔽规则: 去旧 })
          设说(`已解除「${name || target}」的屏蔽规则（点顶栏「保存设置」生效）`)
          return
        }
        const 新条目 = {
          type: 'user',
          target,
          chat: '*',
          mode,
          ...(name && name !== target ? { label: name } : {}),
        }
        改配置({ 屏蔽规则: 去旧.concat([新条目]) })
        设说(
          `已将「${name || target}」加入${mode === 'diary_only' ? '只记不接' : '彻底屏蔽'}（按 wxid 锁定，点顶栏「保存设置」生效）`,
        )
      }

      // ---------- AI 乒乓账号辅助（与人物卡双向联动，单一事实源：配置.AI乒乓账号）----------
      const ai账号列 = Array.isArray(配置.AI乒乓账号) ? 配置.AI乒乓账号 : []
      const 查人物AI标记 = (wxid, name) => {
        const w = String(wxid || '').trim().toLowerCase()
        const n = String(name || '').trim().toLowerCase()
        if (!w && !n) return false
        return ai账号列.some((x) => {
          const v = String(x || '').trim().toLowerCase()
          return Boolean(v) && ((w && v === w) || (n && v === n))
        })
      }
      const 切换人物AI号 = (p) => {
        if (!p) return
        const wxid = String(p.wxid || '').trim()
        const name = String(p.name || '').trim()
        const target = wxid || name
        if (!target) return
        const wLow = wxid.toLowerCase()
        const nLow = name.toLowerCase()
        const 已标 = 查人物AI标记(wxid, name)
        const 去旧 = ai账号列.filter((x) => {
          const v = String(x || '').trim().toLowerCase()
          return Boolean(v) && !(wLow && v === wLow) && !(nLow && v === nLow)
        })
        if (已标) {
          改配置({ AI乒乓账号: 去旧 })
          设说(`已取消「${name || target}」的 AI 号标记（点顶栏「保存设置」生效）`)
        } else {
          改配置({ AI乒乓账号: 去旧.concat([target]) })
          设说(`已将「${name || target}」标为 AI 号（不拉黑，仅防纯 AI 无限互飙；点顶栏「保存设置」生效）`)
        }
      }

      // ---------- 人物卡辅助 ----------
      const 人物情绪态 = (p) => {
        if (p && p.effectiveMood && typeof p.effectiveMood === 'object') return p.effectiveMood
        const m = String((p && p.mood) || 'normal').trim().toLowerCase()
        const familiar = Number((p && p.count) || 0) >= 15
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
      const 用量表 = (态.用量 && 态.用量.users && typeof 态.用量.users === 'object') ? 态.用量.users : {}
      const 格式Token = (n) => {
        const v = Number(n) || 0
        if (v >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`
        if (v >= 1e4) return `${(v / 1e4).toFixed(1)} 万`
        return String(Math.round(v))
      }
      const 算缓存率 = (inp, cache) => {
        const i = Number(inp) || 0
        const c = Number(cache) || 0
        return i + c > 0 ? Math.round((c / (i + c)) * 100) : 0
      }

      const 全部消气 = async () => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('确定清空全部群友的记仇/冷处理状态吗？人物卡标签和外号会保留。')) return
        }
        设忙(true)
        try {
          const r = await post('/profile', { action: 'clear_all_mood', bucketId: 有效记忆桶 })
          if (r && r.ok) {
            设说(r.说 || '已帮小鲸鱼全部消气')
            void 拉({ force: true })
          } else {
            设说((r && r.说) || '清空状态失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 快捷消气 = async (wxid, name) => {
        设忙(true)
        try {
          const r = await post('/profile', {
            action: 'set_mood',
            wxid,
            name,
            mood: 'normal',
            reason: '主人一键哄好',
            bucketId: 有效记忆桶,
          })
          if (r && r.ok) {
            设说(r.说 || `已帮「${name || wxid}」消气`)
            void 拉({ force: true })
          } else {
            设说((r && r.说) || '操作失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 存卡 = async () => {
        if (!编辑卡 || !编辑卡.wxid) return
        设忙(true)
        try {
          const tags = String(编辑卡.tagsStr || '')
            .split(/[,，、\n]+/)
            .map((x) => x.trim())
            .filter(Boolean)
          const nicknames = String(编辑卡.nicknamesStr || '')
            .split(/[,，、;/；\n]+/)
            .map((x) => x.trim())
            .filter(Boolean)
          const r = await post('/profile', {
            wxid: 编辑卡.wxid,
            name: 编辑卡.name,
            nickname: String(编辑卡.nickname || '').trim(),
            nicknames,
            nicknameLocked: Boolean(编辑卡.nicknameLocked),
            tags,
            bio: String(编辑卡.bio || '').trim(),
            note: String(编辑卡.note || '').trim(),
            bucketId: 有效记忆桶,
          })
          if (r && r.ok) {
            let 情绪错 = ''
            if (编辑卡.moodDirty) {
              const mr = await post('/profile', {
                action: 'set_mood',
                wxid: 编辑卡.wxid,
                name: 编辑卡.name,
                mood: String(编辑卡.mood || 'normal'),
                reason: String(编辑卡.moodReason || '').trim(),
                bucketId: 有效记忆桶,
              })
              if (!mr || !mr.ok) 情绪错 = (mr && mr.说) || '情绪状态保存失败'
            }
            if (情绪错) {
              设说('人物卡已保存，但情绪状态保存失败：' + 情绪错)
              void 拉({ force: true })
              return
            }
            设编辑卡(null)
            设说('已保存群友人物卡')
            void 拉({ force: true })
          } else {
            设说((r && r.说) || '保存人物卡失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 删卡 = async (wxid) => {
        设忙(true)
        try {
          const r = await post('/profile', { action: 'delete', wxid, bucketId: 有效记忆桶 })
          if (r && r.ok) {
            if (编辑卡 && 编辑卡.wxid === wxid) 设编辑卡(null)
            设说((r && r.说) || '已删除人物卡')
            void 拉({ force: true })
          } else {
            设说((r && r.说) || '删除人物卡失败')
          }
        } finally {
          设忙(false)
        }
      }

      const 重提炼卡 = async (wxid) => {
        if (!wxid) return
        设提炼中卡(wxid)
        try {
          const r = await post('/profile', { action: 'summarize', wxid, bucketId: 有效记忆桶 }, 35000)
          设说((r && r.说) || (r && r.ok ? '已重新提炼人物卡' : '重提炼失败'))
          if (r && r.ok) void 拉({ force: true })
        } finally {
          设提炼中卡('')
        }
      }
      // ============================================================
      // Tab 1：概览（快捷总控 + 健康仪表盘 + 能力体检）
      // ============================================================
      const 灯色 = (值) => (值 === true ? '#27ae60' : 值 === false ? '#c0392b' : '#9aa0a6')
      const 健康项 = (标签, 值, 文字, 提示) =>
        h(
          'div',
          {
            key: 标签,
            style: {
              border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
              borderRadius: 8,
              padding: '7px 9px',
              background: 'rgba(127,127,127,.04)',
              minWidth: 0,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
            h('span', {
              style: {
                ...S.dot(灯色(值)),
                width: 8,
                height: 8,
                boxShadow: 值 === null ? 'none' : '0 0 0 2px rgba(127,127,127,.10)',
              },
            }),
            h('span', { style: { fontSize: 12, opacity: 0.72 } }, 标签),
            h(
              'span',
              {
                style: {
                  marginLeft: 'auto',
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: 值 === false ? '#c0392b' : 'inherit',
                  whiteSpace: 'nowrap',
                },
              },
              文字,
            ),
          ),
          提示
            ? h(
                'div',
                { style: { ...S.hint, marginLeft: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                提示,
              )
            : null,
        )

      const 体检灯色 = (状态) => (状态 === 'ok' ? '#27ae60' : 状态 === 'warn' ? '#f39c12' : '#c0392b')
      const 体检项 = (项) =>
        h(
          'div',
          {
            key: 项.key || 项.label,
            style: {
              border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
              borderRadius: 8,
              padding: '7px 9px',
              background: 'rgba(127,127,127,.04)',
              minWidth: 0,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
            h('span', {
              style: {
                ...S.dot(体检灯色(项.status)),
                width: 8,
                height: 8,
                boxShadow: '0 0 0 2px rgba(127,127,127,.10)',
              },
            }),
            h('span', { style: { fontSize: 12, opacity: 0.72 } }, 项.label || ''),
            h(
              'span',
              {
                style: {
                  marginLeft: 'auto',
                  fontSize: 12,
                  fontWeight: 600,
                  color: 项.status === 'missing' ? '#c0392b' : 项.status === 'warn' ? '#b9770e' : 'inherit',
                  whiteSpace: 'nowrap',
                },
              },
              项.status === 'ok' ? '就绪' : 项.status === 'warn' ? '可优化' : '缺失',
            ),
          ),
          h(
            'div',
            { style: { fontSize: 12, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            项.summary || '',
          ),
          项.hint
            ? h('div', { style: { ...S.hint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, 项.hint)
            : null,
        )

      const 总览与会话页 = () => {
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
        const 体检 = 态.能力体检 && typeof 态.能力体检 === 'object' ? 态.能力体检 : {}
        const 体检项们 = Array.isArray(体检.items) ? 体检.items : []
        const 就绪 = Number(体检.readyCount) || 0
        const 总数 = Number(体检.totalCount) || 体检项们.length
        const 缺Agents =
          体检.hasAgentsMd != null
            ? 体检.hasAgentsMd !== true
            : 体检项们.some((x) => x && x.key === 'agents' && x.status !== 'ok')
        const 可换房项们 = 膨胀会话.filter((x) => String((x && x.聊天) || '').trim())

        return h(
          'div',
          null,
          // 1. 快捷总控
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: S.h },
              h('span', null, '快捷总控'),
              h('span', { style: { ...S.dim, fontWeight: 400 } }, '读微信本地库收消息、UI 自动化发消息；不注入、不 hook、不改微信'),
            ),
            SwitchRow({
              label: '总开关',
              checked: 配置.总开关,
              onChange: (v) => 改配置({ 总开关: v }),
              desc: '关着 = 一句都不发',
            }),
            SwitchRow({
              label: '试运行',
              checked: 配置.试运行,
              onChange: (v) => 改配置({ 试运行: v }),
              desc: '开着 = 只在日志里记「该发什么」，不真发',
            }),
            FieldRow({
              label: '默认会话',
              children: h(
                'div',
                { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                会话下拉(配置.默认会话, (v) => 改配置({ 默认会话: v }), true),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 忙 || !配置.默认会话,
                    title: '在同工作区新建默认会话并自动切绑，旧会话留档不删',
                    onClick: () => 立即换房('__default__', { clean: false }),
                  },
                  '换新会话',
                ),
              ),
              desc: `已单独绑定 ${绑定.length} 个聊天`,
            }),
            FieldRow({
              label: '切换人设',
              top: true,
              children: 人设们.length
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                    h(
                      'div',
                      { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                      h(
                        'select',
                        {
                          style: { ...S.input, width: 120 },
                          value: 人设范围,
                          onChange: (e) => 设人设范围(e.target.value === 'all' ? 'all' : 'default'),
                        },
                        h('option', { value: 'default' }, '仅默认会话'),
                        h('option', { value: 'all' }, '全部聊天'),
                      ),
                      人设们.map((p) => {
                        const 是当前 = Boolean(态.默认会话人设 && 态.默认会话人设.id === p.id)
                        return h(
                          'button',
                          {
                            key: p.id || p.name,
                            type: 'button',
                            style: S.btn(是当前, true),
                            disabled: 忙 || 脏 || !p.id,
                            title: 脏 ? '请先保存设置后再切人设' : `切换到人设「${p.name}」${p.engine === 'agy' ? '（反重力 ACP）' : ''}（工作区独立会话）`,
                            onClick: () => 立即切人设({ personaId: p.id, target: 人设范围 }),
                          },
                          `${是当前 ? '● ' : ''}${p.name}${p.engine === 'agy' ? ' ⚡' : ''}`,
                        )
                      }),
                    ),
                  )
                : h(
                    'button',
                    { type: 'button', style: S.btn(false, true), onClick: () => 设页签('group') },
                    '＋ 去配置多工作区人设 →',
                  ),
              desc: 人设们.length
                ? `当前默认会话：${态.默认会话人设 ? 态.默认会话人设.name : (态.默认会话工作区名 || '未登记人设')}；微信里也可发 /人设 切换`
                : '给不同人设绑定独立 DSH 工作区，支持一键切换与人物卡记忆隔离',
            }),
            h(
              'div',
              { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 } },
              h('button', { style: S.btn(false, true), onClick: () => 设页签('group') }, '配置单独绑定与权限 →'),
              h('button', { style: S.btn(false, true), onClick: () => 设页签('memory') }, `管理人物卡与大事件 (${人物卡数}) →`),
              h('button', { style: S.btn(false, true), onClick: () => 设看运维(true) }, '查看实时日志与诊断 →'),
            ),
          ),
          // 1.5 会话路由（原 Tab 2 移至首页）
          // 同步挂载 <datalist id="wx-chat-names">，让首页默认会话/绑定输入框也能自动补全
          聊天名自动补全表(),
          会话路由卡片(),
          // 2. 健康仪表盘
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('div', { style: { fontSize: 13.5, fontWeight: 700 } }, '健康仪表盘'),
              h('span', { style: 桥.运行中 ? S.ok : S.dim }, 桥.运行中 ? '● 桥接在跑' : '○ 桥接没跑'),
              h(
                'span',
                { style: { ...S.dim, marginLeft: 'auto' } },
                健康.上报新鲜
                  ? `桥接上报于 ${Number(健康.上报距秒) || 0} 秒前`
                  : 桥.运行中
                    ? '桥接还没上报健康快照（旧版桥接）'
                    : '启动桥接后这里会实时更新',
              ),
            ),
            h(
              'div',
              {
                style: {
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
                  gap: 8,
                  marginTop: 10,
                },
              },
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
              健康项(
                '独立子窗',
                子窗们.length ? true : null,
                子窗们.length ? `已命中 ${子窗们.length} 个` : '暂无',
                子窗文字,
              ),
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
              (() => {
                const 反重 = (态 && 态.反重力) || {}
                const 开着 = 配置.看图 !== false && 配置.反重力看图 !== false
                const 目标 = 反重.target || null
                const 快照 = parseAcpStatusSnapshot(反重.acp)
                const acp文 = 快照 && 快照.enabled
                  ? ` · ACP 群${快照.workers.group.alive ? '●' : '○'}${快照.workers.group.sessionCount}/主${快照.workers.owner.alive ? '●' : '○'}${快照.workers.owner.sessionCount}`
                  : ''
                const 标 = !开着 ? '已关' : (反重.available ? (反重.quotaAllowed !== false ? 'Gemini 4 优先' : '保底回落 DSH') : '未检到 agy')
                const 绿 = !开着 ? null : (反重.available ? (反重.quotaAllowed !== false ? true : null) : false)
                const 副 = (!开着
                  ? '走 DSH 宿主通道'
                  : (目标 ? `5h ${目标.fiveHourPct ?? '?'}% / 周 ${目标.weeklyPct ?? '?'}%` : (反重.available ? 'agy 就绪' : '将自动回落 DSH'))) + acp文
                return 健康项('反重力看图/人设', 绿, 标, 副)
              })(),
              健康.最近报错
                ? 健康项(
                    '模型接口',
                    false,
                    健康.最近报错.title || '调用报错',
                    `${健康.最近报错.chat || ''}：${String(健康.最近报错.detail || '').slice(0, 50)}`,
                  )
                : null,
            ),
            h(
              'div',
              { style: { ...S.hint, marginTop: 8, paddingTop: 7, borderTop: '1px dashed var(--dsw-alias-border-l1, rgba(0,0,0,.08))' } },
              '最近拦截：' + 拦截文字,
            ),
            可换房项们.length > 0
              ? h(
                  'div',
                  { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 } },
                  桥.运行中
                    ? h(
                        'button',
                        { style: S.btn(false, true), disabled: 忙, onClick: 重新泊车副屏 },
                        '一键重新泊车副屏',
                      )
                    : null,
                  可换房项们.map((x, idx) => {
                    const 聊名 = String(x.聊天 || '').trim()
                    const 展名 = 聊名 || String(x.标题 || x.会话 || '').trim()
                    return h(
                      'button',
                      {
                        key: 聊名 + idx,
                        style: S.btn(false, true),
                        disabled: 忙,
                        onClick: () => 立即换房(聊名),
                      },
                      `立即换房：${展名}`,
                    )
                  }),
                )
              : null,
          ),
          // 3. Token 用量看板
          (() => {
            const 今天 = (() => {
              const d = new Date()
              const pad = (n) => String(n).padStart(2, '0')
              return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
            })()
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
              const inp = Number(u.input) || 0
              const out = Number(u.output) || 0
              const cr = Number(u.cacheRead) || 0
              const 轮 = Number(u.turns) || 0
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
                const dtTok = (Number(dv.input) || 0) + (Number(dv.output) || 0) + (Number(dv.cacheRead) || 0)
                const dt = Number(dv.turns) || 0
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
            return CollapsibleCard({
              title: 'Token 用量看板',
              statusNode: h('span', { style: S.primaryText }, `今日 ${格式Token(今总量)} tokens（${今轮} 轮） · 累计 ${格式Token(总Token)}`),
              open: 展Token看板,
              onToggle: () => 设展Token看板(!展Token看板),
              children: h(
                'div',
                null,
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
                  h('span', { style: S.dim }, `累计 ${格式Token(总Token)} · ${总轮} 轮 · 缓存命中 ${总缓存率}% · ${人列.length} 位对象`),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { ...S.btn(false, true), marginLeft: 'auto' },
                      onClick: () => 设展用量明细(!展用量明细),
                    },
                    展用量明细 ? '收起明细' : '展开明细',
                  ),
                ),
                展用量明细
                  ? h(
                      'div',
                      { style: { marginTop: 10 } },
                    近七天.length
                      ? h(
                          'div',
                          { style: { marginBottom: 10 } },
                          h('div', { style: { ...S.dim, marginBottom: 5 } }, '近 7 天每日 Token 用量（输入 + 输出 + 缓存读）'),
                          h(
                            'div',
                            { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                            近七天.map(([day, v]) =>
                              h(
                                'div',
                                { key: day, style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 } },
                                h('span', { style: { width: 82, opacity: 0.72 } }, day),
                                h(
                                  'div',
                                  { style: { flex: 1, height: 8, borderRadius: 999, background: 'rgba(127,127,127,.12)', overflow: 'hidden' } },
                                  h('div', {
                                    style: {
                                      width: `${v.tokens === 0 ? 0 : Math.max(2, Math.min(100, (v.tokens / 最大日Token) * 100))}%`,
                                      height: '100%',
                                      background: 'var(--dsw-alias-state-business-primary)',
                                    },
                                  }),
                                ),
                                h('span', { style: { minWidth: 125, textAlign: 'right' } }, `${格式Token(v.tokens)} · ${v.turns} 轮`),
                              ),
                            ),
                          ),
                        )
                      : h('div', { style: S.dim }, '暂无按日明细'),
                    人列.length
                      ? h(
                          'div',
                          null,
                          h('div', { style: { ...S.dim, marginBottom: 5 } }, '累计用量 Top 8'),
                          h(
                            'div',
                            { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 6 } },
                            人列.slice(0, 8).map((u) =>
                              h(
                                'div',
                                {
                                  key: u.id,
                                  style: {
                                    padding: '6px 9px',
                                    borderRadius: 7,
                                    border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
                                    background: 'rgba(127,127,127,.035)',
                                    fontSize: 12,
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    gap: 6,
                                  },
                                },
                                h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, u.name),
                                h('span', { style: S.dim }, `${格式Token(u.tokens)} · ${u.turns} 轮 · 缓存 ${u.cachePct}%`),
                              ),
                            ),
                          ),
                        )
                      : null,
                    )
                  : null,
              ),
            })
          })(),
          // 4. 新手上手 & 能力体检
          CollapsibleCard({
            title: '新手上手 & 能力体检',
            statusNode: h('span', { style: 就绪 >= 总数 && 总数 > 0 ? S.ok : S.dim }, `${就绪} / ${总数} 项就绪`),
            open: 展体检,
            onToggle: () => 设展体检(!展体检),
            children: h(
              'div',
              null,
              h('span', { style: S.dim }, 体检.wsTitle ? `工作区：${体检.wsTitle}` : '还没找到微信工作区'),
              h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                    gap: 8,
                    marginTop: 10,
                  },
                },
                体检项们.map(体检项),
              ),
              缺Agents && 体检.canCreateAgents
                ? h(
                    'div',
                    { style: { ...S.row, marginTop: 10, marginBottom: 0 } },
                    h(
                      'button',
                      { style: S.btn(true), disabled: 体检忙, onClick: 生成Agents },
                      体检忙 ? '写入中…' : '一键写入 AGENTS.md 人设模板到工作区',
                    ),
                    h('span', { style: S.dim }, 体检.wsPath || ''),
                  )
                : null,
              体检说 ? h('div', { style: { ...S.dim, marginTop: 6 } }, 体检说) : null,
              h(
                'div',
                { style: { ...S.hint, marginTop: 8, paddingTop: 7, borderTop: '1px dashed var(--dsw-alias-border-l1, rgba(0,0,0,.08))' } },
                '配套的 AGENTS.template.md 与 docs/GUIDE.md 都在插件目录里；即使不生成，也已由「内置聊天基座」自动托底。',
              ),
            ),
          }),
        )
      }
      // ============================================================
      // Tab 2：路由与权限（会话路由 + 身份触发 + 外人隔离 + 屏蔽规则）
      // ============================================================
      const 聊天名自动补全表 = () =>
        h(
          'datalist',
          { id: 'wx-chat-names' },
          (态.最近聊天 || []).map((x, i) => h('option', { key: i, value: x.名 }, x.类型 || '')),
        )

      // 1. 会话路由
      const 会话路由卡片 = () =>
        h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 } },
              h('div', { style: { ...S.h, marginBottom: 0 } }, '会话路由'),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginLeft: 'auto' } },
                h(
                  'label',
                  {
                    style: { ...S.dim, display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', userSelect: 'none' },
                    title: '默认关闭（换新时保留最近对话要点与群记忆）；勾选后换新不携带旧对话',
                  },
                  h('input', {
                    type: 'checkbox',
                    checked: 换新清空,
                    onChange: (e) => 设换新清空(Boolean(e.target.checked)),
                  }),
                  '纯清空重开',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 忙 || (!配置.默认会话 && !(态.绑定情况 || []).length),
                    title: '为所有已保存的绑定会话和默认会话一键新建会话并切绑（旧会话留档不删）',
                    onClick: () => 立即换房('__all__'),
                  },
                  '全部一键换新',
                ),
              ),
            ),
            FieldRow({
              label: '默认会话',
              children: h(
                'div',
                { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                会话下拉(配置.默认会话, (v) => 改配置({ 默认会话: v }), true),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 忙 || !配置.默认会话,
                    title: 换新清空 ? '新建全新默认会话（不带旧对话），旧会话留档不删' : '新建默认会话并保留交接记忆，旧会话留档不删',
                    onClick: () => 立即换房('__default__'),
                  },
                  '换新',
                ),
                态.默认会话人设
                  ? h('span', { style: S.tag }, `人设：${态.默认会话人设.name}`)
                  : null,
                人设们.length
                  ? h(
                      'div',
                      { style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
                      人设们.map((p) =>
                        h(
                          'button',
                          {
                            key: 'def-' + (p.id || p.name),
                            type: 'button',
                            style: S.btn(Boolean(态.默认会话人设 && 态.默认会话人设.id === p.id), true),
                            disabled: 忙 || 脏 || !p.id,
                            title: 脏 ? '请先保存设置后再切人设' : `将默认会话切到「${p.name}」${p.engine === 'agy' ? '（反重力 ACP）' : ''}`,
                            onClick: () => 立即切人设({ personaId: p.id, target: 'default' }),
                          },
                          `${p.name}${p.engine === 'agy' ? ' ⚡' : ''}`,
                        ),
                      ),
                    )
                  : null,
              ),
              desc: '没单独绑定的聊天默认进这一间',
            }),
            h('div', { style: S.divider }),
            h('div', { style: S.subH }, '单独绑定（可选）'),
            h(
              'div',
              { style: S.hint },
              '一行 = 一个微信聊天 → 一间会话。左边填微信里显示的名字；下面的候选直接点，改过备注也认 wxid。',
            ),
            绑定.map((b, i) => {
              const 好 = (态.绑定情况 || []).find((x) => x.聊天 === b.聊天)
              const 可换新 = Boolean(好 && b.聊天 && b.会话)
              return h(
                'div',
                { key: i, style: { ...S.rowTop, marginTop: 8, marginBottom: 0 } },
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
                  h('input', {
                    style: { ...S.input, width: 200 },
                    list: 'wx-chat-names',
                    value: b.聊天,
                    placeholder: '微信聊天名',
                    onChange: (e) => {
                      const 新 = 绑定.map((x, j) => (j === i ? { ...x, 聊天: e.target.value } : x))
                      改配置({ 绑定: 新 })
                    },
                  }),
                  h(
                    'span',
                    { style: 好 ? S.primaryText : S.hint },
                    好
                      ? `已接上：${好.会话标题 || String(b.会话).slice(-8)}${好.人设名 ? ` · 人设:${好.人设名}` : ''}${好.活着 ? '' : '（那间现在没开）'}`
                      : b.聊天 && b.会话
                        ? '还没保存 —— 点顶栏「保存设置」'
                        : '还差聊天名 / 会话',
                  ),
                ),
                h('span', { style: { ...S.dim, paddingTop: 5 } }, '→'),
                会话下拉(
                  b.会话,
                  (v) => {
                    const 新 = 绑定.map((x, j) => (j === i ? { ...x, 会话: v } : x))
                    改配置({ 绑定: 新 })
                  },
                  false,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 忙 || !可换新,
                    title: 可换新
                      ? (换新清空 ? `为「${b.聊天}」换纯新会话（不带旧对话）` : `为「${b.聊天}」换新会话（保留交接记忆）`)
                      : '先点顶栏「保存设置」后再换新',
                    onClick: () => 立即换房(b.聊天),
                  },
                  '换新',
                ),
                人设们.length
                  ? h(
                      'div',
                      { style: { display: 'flex', gap: 4, alignItems: 'center' } },
                      h(
                        'select',
                        {
                          style: { ...S.input, width: 112 },
                          value: 行选人设[b.聊天] || (好 && 好.人设Id) || (人设们[0] && 人设们[0].id) || '',
                          onChange: (e) => {
                            const v = e.target.value
                            设行选人设((prev) => ({ ...prev, [b.聊天]: v }))
                          },
                        },
                        人设们.map((p) => h('option', { key: p.id || p.name, value: p.id || '' }, p.name || p.id)),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: S.btn(false, true),
                          disabled: 忙 || 脏 || !可换新,
                          title: 脏 ? '请先保存设置后再切人设' : `将「${b.聊天}」切到所选人设工作区`,
                          onClick: () => {
                            const targetPid = 行选人设[b.聊天] || (好 && 好.人设Id) || (人设们[0] && 人设们[0].id) || ''
                            if (targetPid) void 立即切人设({ personaId: targetPid, chat: b.聊天 })
                          },
                        },
                        '切人设',
                      ),
                    )
                  : null,
                h(
                  'button',
                  {
                    style: S.btn(false, true),
                    onClick: () => 改配置({ 绑定: 绑定.filter((_, j) => j !== i) }),
                  },
                  '删',
                ),
              )
            }),
            h(
              'div',
              { style: S.hint },
              '微信里也可直接发 /新会话 或 /换房 原地换新（仅主人有效，默认保留交接记忆；加「清空」纯新开，加「全部」一键全换）。',
            ),
            h(
              'div',
              { style: { marginTop: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
              h(
                'button',
                {
                  style: S.btn(false, true),
                  onClick: () => 改配置({ 绑定: 绑定.concat([{ 聊天: '', 会话: 配置.默认会话 || '' }]) }),
                },
                '＋ 加一条绑定',
              ),
              h('span', { style: S.dim }, '增删后记得点顶栏「保存设置」生效'),
            ),
            (态.最近聊天 || []).length
              ? h(
                  'div',
                  { style: { marginTop: 10 } },
                  h('div', { style: S.hint }, '最近来找过的（点一下绑到默认会话，✓ 的再点一下解绑）：'),
                  h(
                    'div',
                    { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 5 } },
                    (态.最近聊天 || []).slice(0, 12).map((x) => {
                      const 已有 = 绑定.some((b) => b.聊天 === x.名)
                      return h(
                        'button',
                        {
                          key: x.名,
                          style: { ...S.btn(false, true), opacity: 已有 ? 0.58 : 1 },
                          title: `${x.类型 || ''}${x.id ? ' · ' + x.id : ''}`,
                          onClick: () =>
                            改配置({
                              绑定: 绑定
                                .filter((b) => b.聊天 !== x.名)
                                .concat(已有 ? [] : [{ 聊天: x.名, 会话: 配置.默认会话 || '' }]),
                            }),
                        },
                        (已有 ? '✓ ' : '＋ ') + x.名,
                      )
                    }),
                  ),
                )
              : h('div', { style: S.hint }, '（等桥接跑起来、有人来找过之后，这里会列出最近聊天名字，直接点就行）'),
          )

      // 1.5 多工作区人设与独立记忆
      const 多工作区人设卡片 = () =>
        h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 } },
              h('div', { style: { ...S.h, marginBottom: 0 } }, '多工作区人设与独立记忆'),
              h('span', { style: S.dim }, '每个独立人设对应一个 DSH 工作区（各自独立的 AGENTS.md），切换时原地新建会话'),
            ),
            SwitchRow({
              label: '人设独立记忆',
              checked: 配置.人设独立记忆 !== false,
              onChange: (v) => 改配置({ 人设独立记忆: v }),
              desc: '开启后不同人设的外人人物卡（外号/印象/记仇）按人设分桶隔离；默认人设继续沿用原有主文件，关闭即恢复共享',
            }),
            SwitchRow({
              label: '主人点名自动切人设',
              checked: 配置.主人点名自动切人设 !== false,
              onChange: (v) => 改配置({ 主人点名自动切人设: v }),
              desc: '开启后主人在句首喊新人设名或群内点名触发词时静默切到对应工作区并直接回复（仅主人生效，不开放给群友）',
            }),
            FieldRow({
              label: '默认人设',
              children: h(
                'select',
                {
                  style: { ...S.input, minWidth: 220 },
                  value: 配置.默认人设 || '',
                  onChange: (e) => 改配置({ 默认人设: e.target.value }),
                },
                h('option', { value: '' }, '（不指定，全部按各自工作区生效）'),
                人设们.filter((p) => p && p.id).map((p) => h('option', { key: p.id, value: p.id }, `${p.name}${p.engine === 'agy' ? ' ⚡ 反重力' : ''}（${p.id}）`)),
              ),
              desc: '用于 `/人设 默认` 还原；命中默认人设时人物卡复用原有主文件',
            }),
            h('div', { style: S.divider }),
            人设们.length === 0
              ? h('div', { style: S.dim }, '还没有添加人设。先在 DSH 建好各人设对应的工作区，再点下方「＋ 添加人设」把工作区登记进来。')
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  人设们.map((p, idx) => {
                    const 选区 = 工作区们.find((w) => w.id === p.workspaceId)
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
                    const 表情图库列表 = (态 && Array.isArray(态.表情图库列表)) ? 态.表情图库列表 : []
                    const 已选图库 = Array.isArray(p.memePackIds) ? p.memePackIds : []
                    const 人设键 = String(p._uid || p.id || `new-${idx}`)
                    return h(
                      'div',
                      {
                        key: 人设键,
                        style: {
                          padding: '8px 10px',
                          borderRadius: 7,
                          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
                          background: 'rgba(127,127,127,.035)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        },
                      },
                      h(
                        'div',
                        { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                        h('input', {
                          style: { ...S.input, width: 130 },
                          value: p.name || '',
                          placeholder: '人设名称（如 猫猫）',
                          onChange: (e) => {
                            const 新 = 人设们.map((x, j) => (j === idx ? { ...x, name: e.target.value } : x))
                            改配置({ 人设列表: 新 })
                          },
                        }),
                        h(
                          'select',
                          {
                            style: { ...S.input, minWidth: 220, flex: '1 1 220px' },
                            value: p.workspaceId || '',
                            onChange: (e) => {
                              const 新 = 人设们.map((x, j) => (j === idx ? { ...x, workspaceId: e.target.value } : x))
                              改配置({ 人设列表: 新 })
                            },
                          },
                          h('option', { value: '' }, '选择对应的 DSH 工作区…'),
                          工作区们.map((w) =>
                            h(
                              'option',
                              { key: w.id, value: w.id },
                              `${w.title || w.path || w.id}${w.hasAgentsMd ? '（已有 AGENTS.md）' : '（缺 AGENTS.md）'}`,
                            ),
                          ),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            style: S.btn(是当前默, true),
                            disabled: 忙 || !已保存,
                            title: 已保存 ? `将默认会话切换到「${p.name}」` : '请先填全名称与工作区并点顶栏「保存设置」',
                            onClick: () => 立即切人设({ personaId: p.id, target: 'default' }),
                          },
                          是当前默 ? '默认正用' : '切默认',
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            style: S.btn(false, true),
                            disabled: 忙 || !已保存,
                            title: 已保存 ? `将全部聊天与默认会话统一切换到「${p.name}」` : '请先填全并保存设置',
                            onClick: () => 立即切人设({ personaId: p.id, target: 'all' }),
                          },
                          '全部切换',
                        ),
                        缺模板
                          ? h(
                              'button',
                              {
                                type: 'button',
                                style: S.btn(false, true),
                                disabled: 体检忙,
                                title: '向该工作区写入 AGENTS.template.md 骨架（不覆盖已有文件）',
                                onClick: () => 生成Agents(p.workspaceId),
                              },
                              '生成模板',
                            )
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            style: S.btn(false, true),
                            onClick: () => 改配置({ 人设列表: 人设们.filter((_, j) => j !== idx) }),
                          },
                          '删',
                        ),
                      ),
                      h(
                        'div',
                        { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                        h('span', { style: S.dim }, '引擎'),
                        h(
                          'select',
                          {
                            style: { ...S.input, width: 230 },
                            value: 是反重力 ? 'agy' : 'dsh',
                            title: 'agy = 反重力 ACP 常驻 Worker（Gemini 4）；dsh = DSH 工作区对话',
                            onChange: (e) => {
                              const 新 = 人设们.map((x, j) => (j === idx ? { ...x, engine: e.target.value === 'agy' ? 'agy' : 'dsh' } : x))
                              改配置({ 人设列表: 新 })
                            },
                          },
                          h('option', { value: 'dsh' }, 'DSH 引擎（默认）'),
                          h('option', { value: 'agy' }, '反重力 ACP · Gemini 4'),
                        ),
                        是反重力
                          ? h('span', { style: S.tag }, '⚡ 反重力常驻')
                          : h('span', { style: S.dim }, 'DSH 工作区对话'),
                      ),
                      是反重力
                        ? h(
                            'div',
                            {
                              style: {
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 6,
                                padding: '8px 10px',
                                borderRadius: 6,
                                border: '1px dashed var(--dsw-alias-border-l2, rgba(0,0,0,.14))',
                                background: 'rgba(127,127,127,.03)',
                              },
                            },
                            h(
                              'div',
                              { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                              h('span', { style: { ...S.dim, minWidth: 84 } }, '专属模型'),
                              h(
                                'select',
                                {
                                  style: { ...S.input, minWidth: 230 },
                                  value: 是推荐人设模型 ? 人设模型 : '__custom__',
                                  onChange: (e) => {
                                    const v = e.target.value
                                    if (v === '__custom__') {
                                      设人设自定义模型展开(人设键)
                                      setTimeout(() => {
                                        const el = 人设模型输入refs.current[人设键]
                                        if (el && typeof el.focus === 'function') el.focus()
                                      }, 0)
                                      return
                                    }
                                    设人设自定义模型展开('')
                                    const 新 = 人设们.map((x, j) => (j === idx ? { ...x, agyModel: v } : x))
                                    改配置({ 人设列表: 新 })
                                  },
                                },
                                ...人设模型选项.map((m) => h('option', { key: m.id || 'inherit', value: m.id }, m.label)),
                                h('option', { value: '__custom__' }, '自定义模型 ID…'),
                              ),
                              h('input', {
                                ref: (el) => {
                                  if (el) 人设模型输入refs.current[人设键] = el
                                  else delete 人设模型输入refs.current[人设键]
                                },
                                style: {
                                  ...S.input,
                                  width: 210,
                                  ...(人设自定义模型展开 === 人设键
                                    ? {
                                        borderColor: 'var(--dsw-alias-state-business-primary)',
                                        boxShadow: '0 0 0 2px rgba(64,128,255,.18)',
                                      }
                                    : {}),
                                },
                                value: 人设模型,
                                placeholder: '留空 = 沿用全局反重力模型',
                                onChange: (e) => {
                                  const 新 = 人设们.map((x, j) => (j === idx ? { ...x, agyModel: e.target.value } : x))
                                  改配置({ 人设列表: 新 })
                                },
                              }),
                            ),
                            h(
                              'div',
                              { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                              h('span', { style: { ...S.dim, minWidth: 84 } }, '主人附目录'),
                              h(CommaListInput, {
                                key: `persona-extradirs-${人设键}-${表单重置号}`,
                                inline: true,
                                width: 340,
                                splitRe: /[,，\n\r]+/,
                                joinStr: ', ',
                                items: Array.isArray(p.agyExtraDirs)
                                  ? p.agyExtraDirs
                                  : String(p.agyExtraDirs || '').split(/[,，\n\r]+/).map((s) => s.trim()).filter(Boolean),
                                placeholder: '可选：主人私聊挂载的额外目录，逗号分隔；群聊强制隔离沙箱',
                                onChange: (目录) => {
                                  const 新 = 人设们.map((x, j) => (j === idx ? { ...x, agyExtraDirs: 目录 } : x))
                                  改配置({ 人设列表: 新 })
                                },
                              }),
                            ),
                            h('div', { style: S.hint }, '群聊自动纯沙箱 · 触保底无缝回落 DSH 同人设'),
                          )
                        : h(
                            'div',
                            {
                              style: {
                                display: 'flex',
                                gap: 6,
                                flexWrap: 'wrap',
                                alignItems: 'center',
                              },
                            },
                            h('span', { style: { ...S.dim, minWidth: 84 } }, '专属 DSH 模型'),
                            h('input', {
                              style: { ...S.input, flex: '1 1 280px' },
                              value: String(p.dshModel || ''),
                              placeholder: '留空 = 沿用会话/全局默认（如 google::gemini-3.8-flash）',
                              onChange: (e) => {
                                const 新 = 人设们.map((x, j) => (j === idx ? { ...x, dshModel: e.target.value } : x))
                                改配置({ 人设列表: 新 })
                              },
                            }),
                          ),
                      h(
                        'div',
                        { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                        h(CommaListInput, {
                          key: `persona-alias-${人设键}-${表单重置号}`,
                          inline: true,
                          width: 190,
                          splitRe: /[\s,，、]+/,
                          joinStr: ' ',
                          items: Array.isArray(p.aliases) ? p.aliases : String(p.aliases || '').split(/[\s,，、]+/).filter(Boolean),
                          placeholder: '切换别名（用于 /人设，空格分隔）',
                          onChange: (别) => {
                            const 新 = 人设们.map((x, j) => (j === idx ? { ...x, aliases: 别 } : x))
                            改配置({ 人设列表: 新 })
                          },
                        }),
                        h(CommaListInput, {
                          key: `persona-mw-${人设键}-${表单重置号}`,
                          inline: true,
                          width: 220,
                          splitRe: /[\s,，、]+/,
                          joinStr: ' ',
                          items: Array.isArray(p.mentionWords) ? p.mentionWords : String(p.mentionWords || '').split(/[\s,，、]+/).filter(Boolean),
                          placeholder: '群内点名触发词（仅本设生效，空格分隔）',
                          onChange: (词) => {
                            const 新 = 人设们.map((x, j) => (j === idx ? { ...x, mentionWords: 词 } : x))
                            改配置({ 人设列表: 新 })
                          },
                        }),
                        h('input', {
                          style: { ...S.input, flex: '1 1 160px' },
                          value: p.note || '',
                          placeholder: '备注（如：毒舌开黑 / 温柔陪伴，可选）',
                          onChange: (e) => {
                            const 新 = 人设们.map((x, j) => (j === idx ? { ...x, note: e.target.value } : x))
                            改配置({ 人设列表: 新 })
                          },
                        }),
                        p.id ? h('span', { style: S.dim }, `id: ${p.id}`) : h('span', { style: S.dim }, '保存后自动生成 id'),
                      ),
                      h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 } },
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                          h('span', { style: S.dim }, '专属表情图库（不选 = 沿用全局）'),
                          表情图库列表.length
                            ? 表情图库列表.map((pack) => {
                                const pid = String((pack && pack.id) || '').trim()
                                if (!pid) return null
                                const 已选 = 已选图库.includes(pid)
                                const 名 = String((pack && (pack.name || pack.id)) || pid)
                                const 数 = Number(pack && pack.count)
                                return h(
                                  'button',
                                  {
                                    key: pid,
                                    type: 'button',
                                    style: S.btn(已选, true),
                                    title: `${名}${Number.isFinite(数) ? ` · ${数} 张` : ''}`,
                                    onClick: () => {
                                      const 下 = 已选
                                        ? 已选图库.filter((x) => x !== pid)
                                        : [...已选图库, pid]
                                      const 新 = 人设们.map((x, j) => (j === idx ? { ...x, memePackIds: 下 } : x))
                                      改配置({ 人设列表: 新 })
                                    },
                                  },
                                  `${已选 ? '✓ ' : ''}${名}${Number.isFinite(数) ? `（${数}）` : ''}`,
                                )
                              })
                            : h('span', { style: S.dim }, '（暂无图库列表，刷新/保存后会加载）'),
                        ),
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                          h('span', { style: S.dim, title: '新偷到的表情包物理写入该图库' }, '偷图存入图库'),
                          h(
                            'select',
                            {
                              style: { ...S.input, flex: '1 1 220px', minWidth: 180 },
                              title: '新偷到的表情包物理写入该图库',
                              value: String(p.stealPackId || ''),
                              onChange: (e) => {
                                const 新 = 人设们.map((x, j) => (j === idx ? { ...x, stealPackId: e.target.value } : x))
                                改配置({ 人设列表: 新 })
                              },
                            },
                            h('option', { value: '' }, '默认（我的收藏 · dsh-meme-user）'),
                            (() => {
                              const 当前偷图库 = String(p.stealPackId || '').trim()
                              const 已加载 = !当前偷图库 || 表情图库列表.some((pack) => String((pack && pack.id) || '').trim() === 当前偷图库)
                              return 当前偷图库 && !已加载
                                ? h('option', { key: '__stale_steal_pack__', value: 当前偷图库 }, `已失效/未加载 (${当前偷图库})`)
                                : null
                            })(),
                            表情图库列表.map((pack) => {
                              const pid = String((pack && pack.id) || '').trim()
                              if (!pid) return null
                              const 名 = String((pack && (pack.name || pack.id)) || pid)
                              return h('option', { key: pid, value: pid }, `${名}（${pid}）`)
                            }),
                          ),
                        ),
                        h('input', {
                          style: { ...S.input, width: '100%' },
                          value: String(p.stealPreference || ''),
                          placeholder: '可选：只偷哪类表情（如：只偷猫猫、傲娇梗图，不偷大肥鱼）',
                          onChange: (e) => {
                            const 新 = 人设们.map((x, j) => (j === idx ? { ...x, stealPreference: e.target.value } : x))
                            改配置({ 人设列表: 新 })
                          },
                        }),
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                          h('span', { style: { ...S.dim, minWidth: 84 }, title: '用于 wx_draw 传 ref_images: ["self"] 时的默认自画像立绘' }, '自画像默认立绘路径（ref_images: ["self"]）'),
                          h('input', {
                            style: { ...S.input, flex: '1 1 260px' },
                            value: String(p.drawRefImagePath || ''),
                            placeholder: '留空不填即可；填写本机图片路径后，画图传 self 会默认用它作参考图',
                            onChange: (e) => {
                              const 新 = 人设们.map((x, j) => (j === idx ? { ...x, drawRefImagePath: e.target.value } : x))
                              改配置({ 人设列表: 新 })
                            },
                          }),
                        ),
                      ),
                    )
                  }),
                ),
            h(
              'div',
              { style: { marginTop: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
              h(
                'button',
                {
                  type: 'button',
                  style: S.btn(false, true),
                  onClick: () =>
                    改配置({
                      人设列表: 人设们.concat([
                        {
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
                        },
                      ]),
                    }),
                },
                '＋ 添加人设',
              ),
              h('span', { style: S.dim }, '保存后即可点上方按钮切换，或在微信里发 `/人设 名字` 秒切（加「全局」「全部」「带群记忆」可选）'),
            ),
          )

      // 2. 身份与触发
      const 身份与触发卡片 = () =>
        h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '身份与触发'),
            FieldRow({
              label: '主人',
              top: true,
              children: h(CommaListInput, {
                key: 'owner-' + 表单重置号,
                items: 配置.主人 || [],
                placeholder: 'wxid_xxx 或昵称，逗号分隔；主人说话不点名也进',
                desc: '主人轮拥有完整本机工具权限，且群里不点名也会响应',
                onChange: (list) => 改配置({ 主人: list }),
              }),
            }),
            FieldRow({
              label: '主人显示名',
              children: h('input', {
                style: { ...S.input, width: 240 },
                list: 'wx-chat-names',
                value: 配置.主人显示名 || '',
                placeholder: '你的微信备注 / 昵称（可选）',
                onChange: (e) => 改配置({ 主人显示名: e.target.value }),
              }),
              desc: '用于每日大事件日报私聊、主动搭话找你，以及对话协议中对主人的称呼',
            }),
            FieldRow({
              label: '点名触发词',
              top: true,
              children: h(CommaListInput, {
                key: 'mention-' + 表单重置号,
                items: 配置.点名触发词 || [],
                splitRe: /[\s,，、]+/,
                joinStr: ' ',
                placeholder: '空格分隔，如：小助手 旺财（留空只认微信 @ 和当前微信昵称）',
                desc: '全局通用点名触发词（所有人设共用；想按人设隔离请留空并在上方人设里填「群内点名触发词」）；支持热更新',
                onChange: (list) => 改配置({ 点名触发词: list }),
              }),
            }),
            FieldRow({
              label: '入站白名单',
              top: true,
              children: h(CommaListInput, {
                key: 'allowlist-' + 表单重置号,
                items: 配置.入站白名单 || [],
                placeholder: '留空 = 谁都能发进来；填了只放行名单里的（wxid 或昵称，逗号分隔）',
                onChange: (list) => 改配置({ 入站白名单: list }),
              }),
            }),
          )

      // 3. 外人安全隔离
      const 外人安全隔离卡片 = () =>
        h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '安全隔离'),
            SwitchRow({
              label: '外人只能聊天',
              checked: 配置.外人只能聊天,
              onChange: (v) => 改配置({ 外人只能聊天: v }),
              desc: '只有「主人」能动电脑；别人发的那一轮，工具会被硬拦',
            }),
            SwitchRow({
              label: '群聊精简工具面',
              checked: 配置.群聊精简工具面 !== false,
              onChange: (v) => 改配置({ 群聊精简工具面: v }),
              desc: '群聊会话只暴露聊天/多站图文直读（公众号/B站图文/贴吧/GitHub/豆瓣）/看B站/轻提醒等轻量工具（省 token、防误触）',
            }),
            SwitchRow({
              label: '允许群友设轻提醒',
              checked: 配置.外人可用提醒 !== false,
              onChange: (v) => 改配置({ 外人可用提醒: v }),
              desc: '默认全开放：群友可在当前群让小鲸鱼定时提醒（严禁跨聊，每人最多 3 条待触发 / 每日上限 10 条）',
            }),
            h('div', { style: S.divider }),
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
              h('span', { style: { fontWeight: 600, fontSize: 13 } }, `定时轻提醒队列（待触发 ${提醒列.length} 条）`),
              h('span', { style: S.dim }, '支持「半小时后提醒我…」「明天 9:00 提醒…」'),
            ),
            提醒列.length === 0
              ? h('div', { style: { ...S.dim, padding: '4px 0' } }, '暂无待触发提醒')
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  提醒列.map((rm) => {
                    const 提醒点名 = Array.isArray(rm.mentions)
                      ? rm.mentions.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
                      : (rm.mentions ? [String(rm.mentions)] : [])
                    return h(
                      'div',
                      {
                        key: rm.id,
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--dsh-border-subtle, #2b2f36)',
                          fontSize: 12,
                        },
                      },
                      h(
                        'div',
                        { style: { flex: 1, minWidth: 0 } },
                        h('span', { style: { fontWeight: 600, marginRight: 6 } }, `[${rm.dueLabel || ''}]`),
                        h('span', { style: { ...S.dim, marginRight: 6 } }, `${rm.chat}${rm.creatorName ? ` · ${rm.creatorName}` : ''}`),
                        提醒点名.length
                          ? h('span', { style: { ...S.dim, marginRight: 6 } }, `点名：${提醒点名.join('、')}`)
                          : null,
                        h('span', null, rm.text),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: { ...S.btn(false, true), whiteSpace: 'nowrap' },
                          disabled: 忙,
                          onClick: () => 取消提醒(rm.id),
                        },
                        '取消',
                      ),
                    )
                  }),
                ),
          )

      // 3.5 网页版画图（Gemini Web · CDP）
      const 网页版画图卡片 = () =>
        (() => {
          const 视频配额在途数 = Math.max(
            0,
            Math.floor(Number((画图 && 画图.inFlightGuestVideoCount) ?? 视频配额在途) || 0),
          )
          const 视频配额可排数 = Math.max(0, 视频配额剩余 - 视频配额在途数)
          return h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' } },
              h('div', { style: { ...S.h, marginBottom: 0 } }, '网页版画图（Gemini Web · CDP）'),
              h(
                'span',
                {
                  style: {
                    ...S.tag,
                    borderColor: 画图.pausedForAuth
                      ? 'rgba(234,179,8,.6)'
                      : (画图.status === 'running' ? 'rgba(59,130,246,.55)' : undefined),
                    color: 画图.pausedForAuth ? '#eab308' : undefined,
                  },
                },
                画图.pausedForAuth
                  ? '⚠ 验证暂停（需人工确认）'
                  : 画图.status === 'running'
                    ? `画图中（排队 ${Number(画图.queueLength) || 0}）`
                    : 配置.允许画图 === true
                      ? `已启用（排队 ${Number(画图.queueLength) || 0} · 成功 ${Number(画图.stats?.totalSuccess) || 0}）`
                      : '未启用',
              ),
            ),
            画图.pausedForAuth
              ? h(
                  'div',
                  {
                    style: {
                      marginBottom: 10,
                      padding: '8px 10px',
                      borderRadius: 7,
                      background: 'rgba(234,179,8,.12)',
                      border: '1px solid rgba(234,179,8,.45)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                      fontSize: 12,
                    },
                  },
                  h(
                    'div',
                    null,
                    h('strong', null, '画图队列已自动暂停：'),
                    h('span', null, `${画图.pausedReason || '检测到登录失效或人机验证'}。请到专用 Chrome 窗口手动确认，完成后点右侧恢复。`),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: S.btn(true),
                      disabled: 忙,
                      onClick: () => 恢复画图队列(false),
                    },
                    '已人工处理，恢复队列',
                  ),
                )
              : null,
            SwitchRow({
              label: '启用 wx_draw 画图',
              checked: 配置.允许画图 === true,
              onChange: (v) => 改配置({ 允许画图: v }),
              desc: '主人与群友均可喊画，底层单飞排队（并发 1），成图走普通高清图片并遵循全屏护航与试运行',
            }),
            h(
              'div',
              { style: { ...S.dim, fontSize: 12, marginBottom: 10 } },
              `今日群友视频配额：已用 ${视频配额已用} / ${视频配额上限}（生成/排队中 ${视频配额在途数} 个 · 剩余可排 ${视频配额可排数}）`,
            ),
            FieldRow({
              label: '网页模型模式',
              children: h(
                'select',
                {
                  style: { ...S.input, minWidth: 210 },
                  value: 配置.画图模型模式 || 'fast',
                  onChange: (e) => 改配置({ 画图模型模式: e.target.value }),
                },
                h('option', { value: 'fast' }, '日常帮助（4 Hydrogen，省耗时）'),
                h('option', { value: 'auto' }, '自动模式'),
                h('option', { value: 'pro' }, '更深入的分析（4 Neon · 最高档）'),
                h('option', { value: 'keep' }, '保持网页当前模式不切换'),
              ),
              desc: '每次开新对话后自动切到所选模式，失败则静默沿用当前模式',
            }),
            h('div', { style: S.divider }),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h(
                'button',
                { type: 'button', style: S.btn(false), disabled: 忙, onClick: 检测画图状态 },
                '检测浏览器连通',
              ),
              h(
                'button',
                { type: 'button', style: S.btn(false), disabled: 忙, onClick: 启动画图浏览器 },
                '启动专用 Chrome',
              ),
              h(
                'button',
                { type: 'button', style: { ...S.btn(false), padding: '3px 8px', fontSize: 12 }, disabled: 忙, onClick: 拉回画图窗口 },
                '拉回主屏',
              ),
              h(
                'button',
                { type: 'button', style: { ...S.btn(false), padding: '3px 8px', fontSize: 12 }, disabled: 忙, onClick: 停靠画图窗口 },
                '停靠 3 号屏',
              ),
              Number(画图.queueLength) > 0
                ? h(
                    'button',
                    { type: 'button', style: S.btn(false, true), disabled: 忙, onClick: 清空画图队列 },
                    `清空排队（${画图.queueLength}）`,
                  )
                : null,
              画图.lastHealth && 画图.lastHealth.reason
                ? h('span', { style: S.dim }, `最近探测：${画图.lastHealth.reason}`)
                : null,
              画图.lastError
                ? h('span', { style: { ...S.dim, color: '#ef4444' } }, `最近异常：${画图.lastError}`)
                : null,
            ),
          )
        })()

      // 3.6 画图底层参数（收纳进「画图与多模态底层参数」折叠卡片）
      const 画图底层参数卡片 = () =>
        h(
            'div',
            null,
            FieldRow({
              label: 'CDP 调试地址',
              children: h('input', {
                style: { ...S.input, width: 220 },
                value: 配置.画图CDP地址 || 'http://127.0.0.1:9224',
                placeholder: 'http://127.0.0.1:9224',
                onChange: (e) => 改配置({ 画图CDP地址: e.target.value }),
              }),
              desc: '仅允许本机 127.0.0.1 / localhost 端口（默认 9224）',
            }),
            FieldRow({
              label: '单图超时（秒）',
              children: h('input', 整数框属性('画图单图超时秒', 90, 30, 240, { width: 100 })),
              desc: '30~240 秒（实测单张约 30~35 秒，默认 90 秒）',
            }),
            FieldRow({
              label: '视频超时（秒）',
              children: h('input', 整数框属性('画图视频超时秒', 240, 60, 480, { width: 100 })),
              desc: '60~480 秒（短视频较慢，默认 240 秒）',
            }),
            FieldRow({
              label: '群友每日视频总上限（默认 5）',
              children: h('input', 整数框属性('群友每日视频上限', 5, 0, 50, { width: 100 })),
              desc: '0~50 次（0 = 禁止群友生视频；主人不限次）',
            }),
            FieldRow({
              label: '专用 Chrome 路径',
              children: h('input', {
                style: { ...S.input, width: 380, maxWidth: '100%' },
                value: 配置.画图Chrome路径 || '',
                placeholder: '留空自动探测本机 Chrome（仅点击「启动专用窗口」时使用）',
                onChange: (e) => 改配置({ 画图Chrome路径: e.target.value }),
              }),
            }),
            FieldRow({
              label: 'Chrome 用户目录',
              children: h('input', {
                style: { ...S.input, width: 380, maxWidth: '100%' },
                value: 配置.画图Chrome用户目录 || '',
                placeholder: '留空默认 ~/.dsh/gemini-web-chrome',
                onChange: (e) => 改配置({ 画图Chrome用户目录: e.target.value }),
              }),
              desc: '独立持久化目录，与日常浏览器隔离',
            }),
          )

      // 4. 统一屏蔽规则
      const 屏蔽规则卡片 = () =>
        h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
              h('div', { style: { ...S.h, marginBottom: 0 } }, '屏蔽规则'),
              h('span', { style: S.dim }, `自定义 ${屏蔽规则.length} 条`),
            ),
            SwitchRow({
              label: '自动屏蔽微信系统号',
              checked: 配置.屏蔽系统号 !== false,
              onChange: (v) => 改配置({ 屏蔽系统号: v }),
              desc: '自动忽略微信运动、微信团队、微信支付、服务通知、订阅号消息、折叠的群聊，无需手填',
            }),
            h('div', { style: S.divider }),
            h(
              'div',
              { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 } },
              h(
                'select',
                {
                  style: { ...S.input, minWidth: 145 },
                  value: 新规则模式,
                  onChange: (e) => 设新规则模式(e.target.value),
                },
                h('option', { value: 'block' }, '彻底屏蔽（不读不记）'),
                h('option', { value: 'diary_only' }, '只记不接（留日记）'),
              ),
              h(
                'select',
                {
                  style: { ...S.input, minWidth: 165 },
                  value: 新规则范围,
                  onChange: (e) => {
                    设新规则范围(e.target.value)
                    设新规则目标('')
                  },
                },
                h('option', { value: '__chat__' }, '整个会话（群或私聊）'),
                h('option', { value: '__user_all__' }, '全部群与私聊（按人）'),
                群候选.map((x, i) => h('option', { key: x.名 + i, value: 'group:' + x.名 }, `群「${x.名}」内某人`)),
              ),
              h('input', {
                style: { ...S.input, flex: 1, minWidth: 190 },
                list:
                  新规则范围 === '__chat__'
                    ? 'wx-chat-names'
                    : 新规则范围 === '__user_all__'
                      ? 'wx-all-users'
                      : 'wx-group-members',
                value: 新规则目标,
                placeholder:
                  新规则范围 === '__chat__'
                    ? '群名 / 好友名 / 文件传输助手'
                    : 新规则范围 === '__user_all__'
                      ? '对方昵称或 wxid（回车添加）'
                      : '人在该群的昵称或 wxid（回车添加）',
                onChange: (e) => 设新规则目标(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    添加屏蔽规则()
                  }
                },
              }),
              h('datalist', { id: 'wx-group-members' }, 群人候选.map((n, i) => h('option', { key: n + i, value: n }))),
              h('datalist', { id: 'wx-all-users' }, 全局人候选.map((n, i) => h('option', { key: n + i, value: n }))),
              h(
                'button',
                { style: S.btn(false, true), disabled: !新规则目标.trim(), onClick: 添加屏蔽规则 },
                '添加规则',
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 } },
              屏蔽规则.length
                ? 屏蔽规则.map((r, i) => {
                    const 是留档 = r.mode === 'diary_only'
                    const 徽章色 = 是留档 ? '#b45309' : '#dc3545'
                    const 徽章底 = 是留档 ? 'rgba(217,119,6,.12)' : 'rgba(220,53,69,.12)'
                    const 范围文 =
                      r.type === 'chat'
                        ? '会话'
                        : !r.chat || r.chat === '*'
                          ? '全群/私聊'
                          : r.chat
                    const 目标文 = r.label ? `${r.label} (${r.target})` : r.target
                    return h(
                      'span',
                      {
                        key: 规则去重键(r) + i,
                        style: {
                          ...S.tag,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '3px 8px',
                        },
                      },
                      h(
                        'button',
                        {
                          type: 'button',
                          title: '点击切换「彻底屏蔽 / 只记不接」',
                          onClick: () => 切换规则模式(i),
                          style: {
                            border: `1px solid ${徽章色}`,
                            background: 徽章底,
                            color: 徽章色,
                            borderRadius: 4,
                            padding: '0 5px',
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: 'pointer',
                            lineHeight: '18px',
                          },
                        },
                        是留档 ? '只记不接' : '彻底屏蔽',
                      ),
                      h('span', { style: S.dim }, 范围文 + ' ·'),
                      h('span', null, 目标文),
                      h('button', { style: S.tagX, title: '移出规则', onClick: () => 删屏蔽规则(i) }, '×'),
                    )
                  })
                : h('span', { style: S.dim }, '（暂无自定义规则 —— 系统号由上方开关自动处理）'),
            ),
            h(
              'div',
              { style: S.hint },
              '彻底屏蔽 = 不读不记不回；只记不接 = 日记照写（0 token 纯留档），不进上下文不叫醒。点击彩色徽章可一键切换模式；改完点顶栏「保存设置」统一生效，也可以直接对小鲸鱼说「以后别理某某」。',
            ),
          )

      // 具名卡片对象：调用方（如能力与素材页）按名称取卡片（lazy getter 保持按需渲染），消除脆弱数组下标耦合。
      const 路由与权限页 = () => ({
        get 聊天名自动补全表() { return 聊天名自动补全表() },
        get 会话路由卡片() { return 会话路由卡片() },
        get 多工作区人设卡片() { return 多工作区人设卡片() },
        get 身份与触发卡片() { return 身份与触发卡片() },
        get 外人安全隔离卡片() { return 外人安全隔离卡片() },
        get 网页版画图卡片() { return 网页版画图卡片() },
        get 画图底层参数卡片() { return 画图底层参数卡片() },
        get 屏蔽规则卡片() { return 屏蔽规则卡片() },
      })

      // ============================================================
      // Tab 4：群聊与节奏（频率批量 + AI 乒乓防线 + 会话轮换）
      // ============================================================
      const 群聊与节奏页 = () => {
        return [
          // 1. 群聊上下文与批量节奏
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '群聊频率与常用节奏'),
            FieldRow({
              label: '群上下文条数',
              children: h('input', 整数框属性('群上下文条数', 6, 0, 50)),
              desc: '被叫到时，往前带几条群聊天给模型看（0 = 不带）',
            }),
            FieldRow({
              label: '群回复频率',
              children: h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('input', 整数框属性('群回复间隔秒', 30, 0, 86400, { width: 80 })),
                h('span', { style: S.dim }, '秒内不重复接'),
                h('input', 整数框属性('群每小时上限', 6, 0, 1000, { width: 80 })),
                h('span', { style: S.dim }, '条/小时（都填 0 = 不限）'),
              ),
            }),
            FieldRow({
              label: '批量群',
              top: true,
              children: h(CommaListInput, {
                key: 'batchgroups-' + 表单重置号,
                items: 配置.批量群 || [],
                placeholder: '示例群A, 示例群B',
                desc: '逗号分隔；这些群先攒一小段再统一回复',
                onChange: (list) => 改配置({ 批量群: list }),
              }),
            }),
          ),
          h(
            'div',
            null,
            FieldRow({
              label: '批量节奏',
              children: h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
                h('input', 整数框属性('批最短秒', 30, 0, 600, { width: 68 })),
                h('span', { style: S.dim }, '秒起攒'),
                h('input', 整数框属性('批静默秒', 7, 0, 300, { width: 68 })),
                h('span', { style: S.dim }, '秒安静'),
                h('input', 整数框属性('批最长秒', 90, 0, 1800, { width: 68 })),
                h('span', { style: S.dim }, '秒封顶'),
                h('input', 整数框属性('批过期秒', 120, 0, 3600, { width: 68 })),
                h('span', { style: S.dim }, '秒批过期'),
                h('input', 整数框属性('群过期秒', 90, 0, 3600, { width: 68 })),
                h('span', { style: S.dim }, '秒单条过期'),
              ),
            }),
            SwitchRow({
              label: '自适应节奏',
              checked: 配置.批自适应 !== false,
              onChange: (v) => 改配置({ 批自适应: v }),
              desc: '点名 5 秒直发 / 热聊 90 秒内最短 12 秒 / 刷屏旁观 / [不回] 连续 2 批退避；关掉 = 只用上面三个基准值',
            }),
            SwitchRow({
              label: '冷处理静默跳过',
              checked: 配置.好感冷处理跳过 !== false,
              onChange: (v) => 改配置({ 好感冷处理跳过: v }),
              desc: '仅针对恶意骂人进入「冷处理」档且群里没点名时静默跳过；闹小别扭（24h消气）、点名、私聊和主人永远放行',
            }),
          ),

          // 2. AI 乒乓防线
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, 'AI 乒乓防线（防同群多 AI 无限互聊）'),
            SwitchRow({
              label: '启用 AI 乒乓防线',
              checked: 配置.AI乒乓防线 !== false,
              onChange: (v) => 改配置({ AI乒乓防线: v }),
              desc: '关闭后不再限制与同群 AI 号的连续互聊轮数（不触发停火冷却）；保留下方名单与阈值方便随时重开',
            }),
            FieldRow({
              label: '同群 AI 账号',
              top: true,
              children: h(CommaListInput, {
                key: 'aipingpong-' + 表单重置号,
                items: 配置.AI乒乓账号 || [],
                placeholder: '填 wxid 或群名片，逗号分隔；也可去「记忆与档案 → 群友人物卡」一键标为 AI 号',
                desc: '不拉黑（真人顶号或群友在场时照常聊），仅拦截「只有 AI 号和小鲸鱼互接」的连续乒乓',
                onChange: (list) => 改配置({ AI乒乓账号: list }),
              }),
            }),
            FieldRow({
              label: '停火轮数与冷却',
              children: h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('input', 整数框属性('AI乒乓上限', 2, 0, 20, { width: 76 })),
                h('span', { style: S.dim }, '轮（0..20，默认 2；填 0 = 关闭）'),
                h('input', 整数框属性('AI乒乓冷却秒', 300, 0, 3600, { width: 88 })),
                h('span', { style: S.dim }, '秒冷却（默认 300）'),
              ),
              desc: '与标记 AI 号纯互聊满轮立即停火（就算对方 @ 我也不清零）；主人或任意真人插一句立刻解冻，不回放积压废话',
            }),
          ),

          // 3. 会话自动轮换
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '会话自动轮换（防上下文膨胀）'),
            SwitchRow({
              label: '自动轮换会话',
              checked: 配置.自动轮换会话 !== false,
              onChange: (v) => 改配置({ 自动轮换会话: v }),
              desc: '满阈值自动在同工作区新开会话并携带最近对话交接，旧会话原样留档不删；重启后会补检一次',
            }),
            FieldRow({
              label: '群聊轮换轮数',
              children: h('input', 整数框属性('会话膨胀轮数', 50, 0, 500, { width: 100 })),
              desc: '轮；群聊达到后提示膨胀，开启自动轮换时会建新会话接续（0 = 关闭该维度）',
            }),
            FieldRow({
              label: 'Context 轮换阈值',
              children: h('input', 整数框属性('轮换上下文上限', 60000, 0, 2000000, { width: 120 })),
              desc: 'tokens；上下文峰值达到也换房（默认 60000，0 = 关闭；轮次与 Context 任一达标即换）',
            }),
            FieldRow({
              label: '私聊轮换轮数',
              children: h('input', 整数框属性('私聊轮换轮数', 70, 0, 500, { width: 100 })),
              desc: '轮；私聊达到后自动换新会话（0 = 私聊不按轮次换；默认 70 轮）',
            }),
            FieldRow({
              label: '换房携带最近轮数',
              children: h('input', 整数框属性('轮换携带条数', 6, 0, 20, { width: 100 })),
              desc: '条；自动/手动换新会话时带入最近几轮对话作交接背景（0..20，默认 6）',
            }),
          ),
        ]
      }

      // ============================================================
      // Tab 2：群管与人设（多工作区人设 + 身份触发 + 屏蔽规则 + 群聊频率；低频折叠）
      // ============================================================
      const 群管与人设页 = () => {
        const 群聊卡 = 群聊与节奏页()
        const 自动轮换开 = 配置.自动轮换会话 !== false
        const 乒乓上限数 = Number(配置.AI乒乓上限)
        const 乒乓上限显示 = Number.isFinite(乒乓上限数) ? 乒乓上限数 : 2
        const 乒乓防线开 = 配置.AI乒乓防线 !== false && 乒乓上限显示 > 0
        return h(
          'div',
          null,
          聊天名自动补全表(),
          // 1. 多工作区人设与独立记忆
          多工作区人设卡片(),
          // 2. 身份与触发
          身份与触发卡片(),
          // 3. 屏蔽规则
          屏蔽规则卡片(),
          // 4. 群聊频率与常用节奏（高频 3 项）
          群聊卡[0],
          // 5. 高级规则与防线（默认折叠）
          CollapsibleCard({
            title: '高级规则与防线（外人隔离 · 批量细节 · AI 乒乓 · 自动轮换）',
            statusNode: h('span', { style: S.dim }, `自动轮换 ${自动轮换开 ? '开' : '关'} · AI乒乓 ${乒乓防线开 ? `${乒乓上限显示} 轮` : '关'}`),
            open: 展高级群管,
            onToggle: () => 设展高级群管(!展高级群管),
            children: h(
              'div',
              null,
              h('div', { style: S.subH }, '外人安全隔离'),
              外人安全隔离卡片(),
              h('div', { style: S.subH }, '批量节奏与冷处理'),
              群聊卡[1],
              群聊卡[2],
              群聊卡[3],
            ),
          }),
        )
      }
      // ============================================================
      // Tab 3：聊天与多模态（说话表情 + 视觉看图 + 语音听写 + B 站看片登录）
      // ============================================================
      const 聊天与多模态页 = () => {
        const 看图开 = 配置.看图 !== false
        const 语音开 = 配置.语音转文字 === true
        return {
          // 1. 说话与表情
          说话与表情卡片: h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '说话与表情'),
            SwitchRow({
              label: '内置聊天基座',
              checked: 配置.内置聊天基座 !== false,
              onChange: (v) => 改配置({ 内置聊天基座: v }),
              desc: '工作区无 AGENTS.md 时首轮自动注入零 AI 味聊天准则与工具用法（已有完整 AGENTS.md 自动让位，零 token 消耗）',
            }),
            FieldRow({
              label: '单轮最多发条数',
              children: h('input', 整数框属性('单轮最多发条数', 0, 0, 30)),
              desc: '0 = 不限制；防止单轮连续调 wx_say 刷屏',
            }),
            SwitchRow({
              label: '表情标记',
              checked: 配置.表情标记 !== false,
              onChange: (v) => 改配置({ 表情标记: v }),
              desc: '把 [表情: 描述] 按宿主表情库换成真图；关掉就原样发',
            }),
            FieldRow({
              label: '表情包轻推间隔（轮）',
              children: h('input', 整数框属性('表情包轻推轮数', 4, 0, 30)),
              desc: '0 = 关闭；每隔 N 轮无图回复自动给模型附 6~8 个现成表情候选（优先回流本群刚偷来的图），1 步直发',
            }),
          ),

          // 1.5 表情包原生 GIF 与偷图收藏
          表情包与偷图卡片: (() => {
            const 偷图模式值 = String(配置.偷图模式 || 'auto')
            const 转Gif开 = 配置.表情包转GIF发送 !== false
            const 偷图列表 = (偷图态 && Array.isArray(偷图态.items)) ? 偷图态.items : []
            const 待审列表 = (偷图态 && Array.isArray(偷图态.pending)) ? 偷图态.pending : []
            const 偷图统计 = (偷图态 && 偷图态.stats) || (态 && 态.偷图概览) || { total: 0, todayCount: 0, weekCount: 0, totalUses: 0 }
            const 来源标 = (src) => (src === 'auto' ? '热图自动' : src === 'say' ? '边聊边偷' : '主动偷')
            return h(
              'div',
              null,
              h(
                'div',
                { style: S.card },
                h('div', { style: S.h }, '表情包原生发送与偷图收藏'),
                (() => {
                  const dshOrigin = (态 && 态.DSH地址 ? String(态.DSH地址).replace(/\/$/, '') : '')
                  const 工作台地址 = `${dshOrigin}${B}/memes-workbench`
                  return h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '10px 12px',
                        marginBottom: 10,
                        borderRadius: 8,
                        border: '1px solid var(--border-color, rgba(79,110,247,0.35))',
                        background: 'rgba(79,110,247,0.08)',
                        flexWrap: 'wrap',
                      },
                    },
                    h(
                      'div',
                      { style: { minWidth: 220, flex: 1 } },
                      h('div', { style: { fontSize: 13, fontWeight: 600 } }, '独立表情包工作台（已脱离 dsh-meme）'),
                      h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)' } }, '全屏浏览图库、AI 批量重打标、历史画图收图、按人设批量生成 Q 版表情包'),
                      h('div', { style: { fontSize: 11, color: 'var(--text-secondary, #6b7280)', marginTop: 2, wordBreak: 'break-all' } }, `地址：${工作台地址}`),
                    ),
                    h(
                      'div',
                      { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          style: S.btn(true, false),
                          onClick: async () => {
                            const r = await post('/memes-workbench/open', {})
                            if (r && r.ok) {
                              设说(r.说 || `已在浏览器打开：${r.url || 工作台地址}`)
                            } else {
                              try { window.open((r && r.url) || 工作台地址, '_blank', 'noopener,noreferrer') } catch {}
                              设说((r && r.说) || `请复制地址到浏览器打开：${工作台地址}`)
                            }
                          },
                        },
                        '在浏览器打开工作台 ↗',
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: S.btn(false, true),
                          onClick: async () => {
                            try {
                              if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                                await navigator.clipboard.writeText(工作台地址)
                                设说(`已复制工作台地址：${工作台地址}`)
                                return
                              }
                            } catch {}
                            设说(`工作台地址：${工作台地址}`)
                          },
                        },
                        '复制网址',
                      ),
                    ),
                  )
                })(),
                SwitchRow({
                  label: '表情包以原生 GIF 表情发送',
                  checked: 转Gif开,
                  onChange: (v) => 改配置({ 表情包转GIF发送: v }),
                  desc: '原图库一字节不动，出站前自动按需转标准 GIF + 哈希缓存，走微信原生表情气泡（无白框、保留透明底、群友可直接收藏）',
                }),
                h('div', { style: S.divider }),
              FieldRow({
                label: '偷表情包模式',
                children: h(
                  'select',
                  {
                    style: { ...S.input, width: 220 },
                    value: 偷图模式值,
                    onChange: (e) => 改配置({ 偷图模式: e.target.value }),
                  },
                  h('option', { value: 'auto' }, '自动（主动偷 + 群热图自动偷）'),
                  h('option', { value: 'manual' }, '仅主动（小鲸鱼边聊边偷）'),
                  h('option', { value: 'off' }, '关闭偷图'),
                ),
                desc: '支持 MD5 强去重、精炼短标题、轻推优先回流反杀群友；偷来的图统一存入「我的收藏」图库；已接入 AI 偏好硬质检与删图 MD5 永久拉黑',
              }),
                h('div', { style: S.divider }),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 } },
                h(
                  'div',
                  { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)' } },
                  `战利品墙：已收藏 ${偷图统计.total || 0} 张 · 今日 +${偷图统计.todayCount || 0} · 累计反杀 ${偷图统计.totalUses || 0} 次 · 已拉黑 ${偷图统计.blockedCount || 0} 张`,
                ),
                h(
                  'button',
                  {
                    style: S.btn(false, true),
                    disabled: 偷图忙,
                    onClick: 刷新偷图列表,
                  },
                  偷图忙 ? '刷新中…' : '刷新战利品',
                ),
              ),
              偷图说
                ? h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginBottom: 8 } }, 偷图说)
                : null,
              待审列表.length
                ? h(
                    'div',
                    { style: { marginBottom: 10 } },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 } },
                      h('div', { style: { fontSize: 12, fontWeight: 600 } }, `待审池（${待审列表.length} 张）`),
                      h(
                        'div',
                        { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                        h(
                          'button',
                          {
                            style: { ...S.btn(false, true), padding: '2px 8px', fontSize: 11 },
                            disabled: 待审忙,
                            onClick: () => void 审批待审({ all: true }),
                          },
                          '全部收入',
                        ),
                        h(
                          'button',
                          {
                            style: { ...S.btn(false, true), padding: '2px 8px', fontSize: 11 },
                            disabled: 待审忙,
                            onClick: () => void 拒绝待审({ all: true, block: true }),
                          },
                          '全部清空并拉黑',
                        ),
                      ),
                    ),
                    h(
                      'div',
                      {
                        style: {
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(136px, 1fr))',
                          gap: 8,
                          maxHeight: 280,
                          overflowY: 'auto',
                          paddingRight: 2,
                        },
                      },
                      待审列表.map((item, idx) =>
                        h(
                          'div',
                          {
                            key: item.md5 || item.tempFile || String(idx),
                            style: {
                              border: '1px dashed var(--border-color, rgba(128,128,128,0.35))',
                              borderRadius: 8,
                              padding: 6,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                              background: 'var(--bg-subtle, rgba(128,128,128,0.04))',
                            },
                          },
                          item.url
                            ? h('img', {
                                src: item.url,
                                alt: item.caption || '',
                                style: {
                                  width: '100%',
                                  height: 78,
                                  objectFit: 'contain',
                                  borderRadius: 4,
                                  background: 'rgba(128,128,128,0.08)',
                                },
                              })
                            : h(
                                'div',
                                {
                                  style: {
                                    height: 78,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: 11,
                                    color: 'var(--text-secondary, #888)',
                                  },
                                },
                                '无预览',
                              ),
                          h(
                            'div',
                            {
                              title: item.caption || '',
                              style: {
                                fontSize: 12,
                                fontWeight: 500,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              },
                            },
                            `${item.tag ? `[${item.tag}] ` : ''}${item.caption || item.handle || '未命名'}`,
                          ),
                          h(
                            'div',
                            { style: { fontSize: 11, color: 'var(--text-secondary, #6b7280)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                            `${item.fromChat || '未知'}${item.personaName ? ` · ${item.personaName}` : ''}`,
                          ),
                          h(
                            'div',
                            { style: { display: 'flex', gap: 4, justifyContent: 'flex-end' } },
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '2px 6px', fontSize: 11 },
                                disabled: 待审忙,
                                onClick: () => void 审批待审({ md5: item.md5 }),
                              },
                              '✓ 收入',
                            ),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '2px 6px', fontSize: 11 },
                                disabled: 待审忙,
                                onClick: () => void 拒绝待审({ md5: item.md5, block: true }),
                              },
                              '✗ 拉黑',
                            ),
                          ),
                        ),
                      ),
                    ),
                  )
                : null,
              偷图列表.length
                ? h(
                    'div',
                    {
                      style: {
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(136px, 1fr))',
                        gap: 8,
                        maxHeight: 280,
                        overflowY: 'auto',
                        paddingRight: 2,
                      },
                    },
                    偷图列表.slice(0, 30).map((item, idx) =>
                      h(
                        'div',
                        {
                          key: item.md5 || item.relPath || String(idx),
                          style: {
                            border: '1px solid var(--border-color, rgba(128,128,128,0.2))',
                            borderRadius: 8,
                            padding: 6,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            background: 'var(--bg-subtle, rgba(128,128,128,0.04))',
                          },
                        },
                        item.url
                          ? h('img', {
                              src: item.url,
                              alt: item.caption || '',
                              style: {
                                width: '100%',
                                height: 78,
                                objectFit: 'contain',
                                borderRadius: 4,
                                background: 'rgba(128,128,128,0.08)',
                              },
                            })
                          : h(
                              'div',
                              {
                                style: {
                                  height: 78,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontSize: 11,
                                  color: 'var(--text-secondary, #888)',
                                },
                              },
                              '无预览',
                            ),
                        h(
                          'div',
                          {
                            title: item.caption || '',
                            style: {
                              fontSize: 12,
                              fontWeight: 500,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            },
                          },
                          item.caption || item.handle || '未命名',
                        ),
                        h(
                          'div',
                          { style: { fontSize: 11, color: 'var(--text-secondary, #6b7280)', display: 'flex', justifyContent: 'space-between', gap: 4 } },
                          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${item.fromChat || '未知'}${(() => {
                            const ids = Array.isArray(item.personaIds) && item.personaIds.length
                              ? item.personaIds
                              : (item.personaId ? [item.personaId] : [])
                            const 名表 = new Map((Array.isArray(配置 && 配置.人设列表) ? 配置.人设列表 : []).map((p) => [p && p.id, (p && (p.name || p.id)) || '']))
                            const labels = ids.map((id) => 名表.get(id) || id).filter(Boolean)
                            if (!labels.length && item.personaName) labels.push(item.personaName)
                            return labels.length ? ` [${labels.join('、')}]` : ''
                          })()}${(() => {
                            const pid = String(item.packId || '').trim()
                            if (!pid || pid === 'dsh-meme-user') return ''
                            const 包表 = new Map((态 && Array.isArray(态.表情图库列表) ? 态.表情图库列表 : []).map((pack) => [String((pack && pack.id) || '').trim(), String((pack && (pack.name || pack.id)) || '').trim()]))
                            return ` · ${包表.get(pid) || pid}`
                          })()} · ${来源标(item.source)}`),
                          h('span', null, `反杀${item.useCount || 0}`),
                        ),
                        h(
                          'button',
                          {
                            style: { ...S.btn(false, true), padding: '2px 6px', fontSize: 11, alignSelf: 'flex-end' },
                            disabled: 偷图忙,
                            onClick: () => 删除偷图(item),
                          },
                          '删除',
                        ),
                      ),
                    ),
                  )
                : h(
                    'div',
                    { style: { fontSize: 12, color: 'var(--text-secondary, #888)', padding: '6px 0' } },
                    '还没有新偷到的表情包。群里聊起来后，小鲸鱼会边聊边顺手收图，群热图也会自动入库并回流反杀。',
                  ),
              ),
              CollapsibleCard({
                title: '表情包与偷图细节参数',
                statusNode: h('span', { style: S.dim }, '双帧兼容 · 自动偷阈值 · 每日上限 · 待审池'),
                open: 展GIF细节,
                onToggle: () => 设展GIF细节(!展GIF细节),
                children: h(
                  'div',
                  null,
                  转Gif开
                    ? SwitchRow({
                        label: '双帧静态 GIF 兼容',
                        checked: 配置.表情包GIF双帧兼容 !== false,
                        onChange: (v) => 改配置({ 表情包GIF双帧兼容: v }),
                        desc: '静态图转 2 帧同画面（肉眼完全静止）100% 触发 PC 微信原生表情气泡；若单帧已生效可关闭',
                      })
                    : null,
                  偷图模式值 === 'auto'
                    ? FieldRow({
                        label: '群热图自动偷阈值（人）',
                        children: h('input', 整数框属性('热图自动偷阈值', 2, 2, 10)),
                        desc: '同一群里同一张图被 ≥N 个不同人发过（或累计 ≥N+1 次）即静默自动收进图库',
                      })
                    : null,
                  偷图模式值 !== 'off'
                    ? FieldRow({
                        label: '每日偷图上限（张）',
                        children: h('input', 整数框属性('偷图每日上限', 10, 0, 50)),
                        desc: '0 = 不限；防止热闹群聊把「我的收藏」灌爆（已接入 AI 偏好硬质检与删图 MD5 永久拉黑）',
                      })
                    : null,
                  偷图模式值 !== 'off'
                    ? SwitchRow({
                        label: '静态梗图也可偷',
                        checked: 配置.静态梗图可偷 !== false,
                        onChange: (v) => 改配置({ 静态梗图可偷: v }),
                        desc: '群友发的普通静态梗图/小尺寸表情图片（非长截图）也自动发短引用，支持偷图与复读',
                      })
                    : null,
                  偷图模式值 !== 'off'
                    ? SwitchRow({
                        label: '偷图先入待审池（需我点头才进正式图库）',
                        checked: 配置.偷图需审核 === true,
                        onChange: (v) => 改配置({ 偷图需审核: v }),
                        desc: '开启后偷到的图先暂存待审池，逐张确认才写入正式图库；拒绝时可同步 MD5 永久拉黑',
                      })
                    : null,
                ),
              }),
            )
          })(),

          // 1.6 图库批量导入与自动打标
          图库批量导入卡片: (() => {
            const 图库们 = 导入图库候选们
            const 走宿主 = 配置.视觉走宿主账号 !== false
            const 反重力看图开 = 配置.反重力看图 !== false
            const 宿主视觉模型 = String(配置.宿主视觉模型 || '').trim()
            const 看图引擎说明 = 反重力看图开
              ? `当前实际看图引擎：反重力优先${宿主视觉模型 ? `，失败回落宿主视觉模型（${宿主视觉模型}）` : '，失败回落 DSH 宿主视觉'}`
              : (走宿主
                ? `当前实际看图引擎：DSH 宿主视觉模型${宿主视觉模型 ? `（${宿主视觉模型}）` : ''}`
                : '当前实际看图引擎：未启用（视觉走宿主账号已关闭）')
            return CollapsibleCard({
              title: '图库批量导入与自动打标',
              statusNode: h('span', { style: S.dim }, '批量导入 · 自动补标 · 强制重打标'),
              open: 展图库导入,
              onToggle: () => 设展图库导入(!展图库导入),
              children: h(
                'div',
                null,
                h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginBottom: 8 } }, 看图引擎说明),
                h(
                  'div',
                  { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginBottom: 8 } },
                  '图库已切换到微信桥自管目录，并支持浏览器全屏工作台与强制重打标（可清洗打歪/套话/缺词条目），不再依赖旧 dsh-meme 只读图库。',
                ),
              FieldRow({
                label: '目标图库',
                children: h(
                  'select',
                  {
                    style: { ...S.input, width: 260, maxWidth: '100%' },
                    value: 有效导入图库,
                    onChange: (e) => {
                      const v = e.target.value
                      设导入图库(v)
                      void 拉未标数(v)
                    },
                  },
                  图库们.map((pack) => {
                    const pid = String((pack && pack.id) || '').trim()
                    return h('option', { key: pid, value: pid }, `${(pack && (pack.name || pack.id)) || pid}（${pid}）`)
                  }),
                ),
                desc: 导入未标 == null ? '未打标数量：—' : `当前未打标：${导入未标} 张`,
              }),
              h(
                'div',
                { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 } },
                h('input', {
                  ref: 导入文件ref,
                  type: 'file',
                  multiple: true,
                  accept: '.jpg,.jpeg,.png,.gif,.webp',
                  style: { display: 'none' },
                  onChange: (e) => {
                    const files = Array.from((e && e.target && e.target.files) || [])
                    try { if (e && e.target) e.target.value = '' } catch (error) {}
                    void 处理批量导入(files)
                  },
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 导入忙 || 补标忙,
                    onClick: () => {
                      if (导入文件ref.current && typeof 导入文件ref.current.click === 'function') {
                        导入文件ref.current.click()
                      }
                    },
                  },
                  导入忙 ? '正在打标入库…' : '批量选择图片并自动打标入库',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 补标忙 || 导入忙,
                    onClick: () => void 执行补标(),
                  },
                  补标忙 ? '正在补标未打标图片…' : '一键补标未打标图片',
                ),
              ),
              导入进度
                ? h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginTop: 8 } }, 导入进度)
                : null,
              导入结果.length
                ? h(
                    'div',
                    {
                      style: {
                        fontSize: 12,
                        marginTop: 6,
                        maxHeight: 120,
                        overflowY: 'auto',
                        paddingRight: 2,
                      },
                    },
                    导入结果.map((r, i) =>
                      h(
                        'div',
                        { key: String(i), style: { color: r.ok ? (r.duplicate === true ? 'var(--text-secondary, #6b7280)' : 'inherit') : 'var(--text-secondary, #b45309)' } },
                        r.ok
                          ? (r.duplicate === true
                            ? `↺ 跳过重复：${r.fileName || r.caption || ''}${r.说 ? `｜${r.说}` : ''}`
                            : `✓ [${r.tag || ''}] ${r.caption || r.fileName || ''}`)
                          : `✗ ${r.fileName || ''}：${r.说 || '失败'}`,
                      ),
                    ),
                  )
                : null,
              补标进度
                ? h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginTop: 8 } }, 补标进度)
                : null,
              补标结果 && Array.isArray(补标结果.items) && 补标结果.items.length
                ? h(
                    'div',
                    {
                      style: {
                        fontSize: 12,
                        marginTop: 6,
                        maxHeight: 140,
                        overflowY: 'auto',
                        paddingRight: 2,
                      },
                    },
                    补标结果.items.slice(0, 40).map((x, i) =>
                      h(
                        'div',
                        { key: String(i), style: { color: x.ok ? 'inherit' : 'var(--text-secondary, #b45309)' } },
                        x.ok
                          ? `✓ [${x.tag || ''}] ${x.caption || ''}`
                          : `✗ ${x.path || ''}：${x.说 || '失败'}`,
                      ),
                    ),
                  )
                : null,
              ),
            })
          })(),

          // 2. 视觉看图与语音听写（高频区）
          视觉看图卡片: (() => {
            const 走宿主 = 配置.视觉走宿主账号 !== false
            const 反重 = (态 && 态.反重力) || {}
            const 反重力看图开 = 配置.反重力看图 !== false
            const 有反重力人设 = Array.isArray(配置.人设列表) && 配置.人设列表.some((p) => p && p.engine === 'agy')
            const 反重力模型 = String(配置.反重力模型 || 'gemini-4-hydrogen-low').trim()
            const 推荐反重力模型 = [
              { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low · 最省额推荐)' },
              { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
              { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
              { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
              { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
            ]
            const 目标池 = 反重.target || null
            const 反重力额度文 = 目标池
              ? `${目标池.label || 'Gemini'} · 5h 剩 ${目标池.fiveHourPct ?? '?'}% / 周剩 ${目标池.weeklyPct ?? '?'}%`
              : (反重.available ? 'agy 已就绪（点「刷新额度」拉取）' : (反重.binReason || '未检测到 agy.exe'))
            const 反重力额度样式 = !反重.available
              ? S.dim
              : (反重.quotaAllowed === false ? S.warn : S.ok)

            const 宿主模型目录 = 态.宿主模型 && typeof 态.宿主模型 === 'object' ? 态.宿主模型 : {}
            const 宿主可用 = Boolean(宿主模型目录.available)

            return h(
              'div',
              { style: S.card },
              h(
                'div',
                { style: S.h },
                h('span', null, '视觉看图与语音听写'),
                走宿主
                  ? h('span', { style: 宿主可用 ? S.ok : S.warn }, 宿主可用 ? '✓ 已直连 DSH 账号（免填密钥）' : '○ 未检测到 DSH 登录模型')
                  : h('span', { style: S.dim }, '已关闭 DSH 账号辅助通道'),
              ),
              SwitchRow({
                label: '识图',
                checked: 看图开,
                onChange: (v) => 改配置({ 看图: v }),
                desc: '收到图片 / 表情包优先走本机反重力强视觉，失败自动回落 DSH 宿主账号',
              }),
              看图开 || 有反重力人设
                ? h(
                    'div',
                    { style: S.subCard },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '反重力强多模态看图 / ACP 人设（Gemini 4）'),
                      h('span', { style: 反重力额度样式 }, 反重.available ? `● ${反重力额度文}` : `○ ${反重力额度文}`),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: { ...S.btn(false, true), marginLeft: 'auto' },
                          disabled: 忙,
                          onClick: 刷新反重力额度,
                        },
                        '刷新额度',
                      ),
                    ),
                    (() => {
                      const 快照 = parseAcpStatusSnapshot(反重.acp)
                      if (!快照) return null
                      const 轮 = 快照.totalTurns
                      const tok = 快照.totalTokens
                      const kTok = (n) => {
                        const v = Number(n) || 0
                        return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v)
                      }
                      const 会话列 = 快照.sessions.slice(0, 5).map((s) => ({
                        聊天: s.chatKey,
                        轮: s.turns,
                        上下文: s.contextTokens,
                      }))
                      const worker文 = (label, w) =>
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 } },
                          h('span', { style: { fontWeight: 600 } }, label),
                          h('span', { style: w.alive ? S.ok : S.dim }, w.alive ? '● 运行中' : '○ 待命'),
                          h('span', { style: S.dim }, `活跃会话 ${w.sessionCount}`),
                        )
                      return h(
                        'div',
                        {
                          style: {
                            ...S.subCard,
                            margin: '0 0 8px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                            background: 'rgba(127,127,127,.045)',
                          },
                        },
                        h(
                          'div',
                          { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                          h('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '反重力 ACP 常驻 Worker'),
                          快照.enabled === false ? h('span', { style: S.dim }, '已关') : h('span', { style: S.ok }, '● 常驻'),
                          h('span', { style: S.dim }, `累计 ${轮} 轮 · ${kTok(tok)} tokens`),
                        ),
                        worker文('群聊沙箱 Worker', 快照.workers.group),
                        worker文('主人私聊 Worker', 快照.workers.owner),
                        会话列.length
                          ? h(
                              'div',
                              { style: { ...S.hint, display: 'flex', gap: 10, flexWrap: 'wrap' } },
                              会话列.map((s, i) =>
                                h('span', { key: `acp-s-${i}` }, `${s.聊天 || '会话'}：${s.轮} 轮 / ${kTok(s.上下文)} tok`),
                              ),
                            )
                          : null,
                      )
                    })(),
                    看图开
                      ? SwitchRow({
                          label: '优先用反重力看图',
                          checked: 反重力看图开,
                          onChange: (v) => 改配置({ 反重力看图: v }),
                          desc: '看图与反重力人设共用 5h/周保底水位；硬锁禁超额计费，触底或报错无缝回落 DSH（人设回落同人设 DSH 引擎）',
                        })
                      : null,
                    (看图开 && 反重力看图开) || 有反重力人设
                      ? FieldRow({
                          label: '反重力模型',
                          children: h(
                            'div',
                            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                            h(
                              'select',
                              {
                                style: { ...S.input, minWidth: 240 },
                                value: 推荐反重力模型.some((x) => x.id === 反重力模型) ? 反重力模型 : '__custom__',
                                onChange: (e) => {
                                  const v = e.target.value
                                  if (v === '__custom__') {
                                    设反重力模型自定义聚焦(true)
                                    setTimeout(() => {
                                      const el = 反重力模型输入ref.current
                                      if (el && typeof el.focus === 'function') el.focus()
                                    }, 0)
                                    return
                                  }
                                  设反重力模型自定义聚焦(false)
                                  改配置({ 反重力模型: v })
                                },
                              },
                              ...推荐反重力模型.map((m) => h('option', { key: m.id, value: m.id }, m.label)),
                              h('option', { value: '__custom__' }, '自定义模型 ID…'),
                            ),
                            h('input', {
                              ref: 反重力模型输入ref,
                              style: {
                                ...S.input,
                                width: 190,
                                ...(反重力模型自定义聚焦
                                  ? {
                                      borderColor: 'var(--dsw-alias-state-business-primary)',
                                      boxShadow: '0 0 0 2px rgba(64,128,255,.18)',
                                    }
                                  : {}),
                              },
                              value: 反重力模型,
                              placeholder: 'gemini-4-hydrogen-low',
                              onChange: (e) => 改配置({ 反重力模型: e.target.value }),
                            }),
                          ),
                          desc: 'Gemini 池与 Claude 池独立；强制会话级关闭超额付费（useG1Credits=false）',
                        })
                      : null,
                  )
                : null,
              h(
                'div',
                { style: { ...S.row, marginTop: 8, marginBottom: 4 } },
                h(
                  'button',
                  { type: 'button', style: S.btn(false, true), disabled: 通道测中 || 忙, onClick: 测辅助通道 },
                  通道测中 ? '正在测试通道…' : '测试 DSH 账号通道（不发微信）',
                ),
                通道测果
                  ? h('span', { style: 通道测果.ok ? S.ok : S.bad }, 通道测果.说 || (通道测果.ok ? '通道畅通' : '通道异常'))
                  : h('span', { style: S.dim }, '2 秒验证 DSH 账号直连是否畅通'),
              ),
              SwitchRow({
                label: '语音转文字',
                checked: 语音开,
                onChange: (v) => 改配置({ 语音转文字: v }),
                desc: '把微信语音条转成文字再进对话；接口填 local 或留空将自动走本机离线 faster-whisper 听写',
              }),
              !语音开 ? h('div', { style: S.hint }, '已关闭语音转文字；开启后默认走本机离线 faster-whisper 听写。') : null,
            )
          })(),

          // 2.5 多模态底层参数（收纳进「画图与多模态底层参数」折叠卡片）
          多模态底层参数卡片: (() => {
            const 走宿主 = 配置.视觉走宿主账号 !== false
            const 反重 = (态 && 态.反重力) || {}
            const 反重力看图开 = 配置.反重力看图 !== false
            const 有反重力人设 = Array.isArray(配置.人设列表) && 配置.人设列表.some((p) => p && p.engine === 'agy')
            const 宿主模型目录 = 态.宿主模型 && typeof 态.宿主模型 === 'object' ? 态.宿主模型 : {}
            const 宿主提供方 = Array.isArray(宿主模型目录.providers) ? 宿主模型目录.providers : []
            const 已配辅助模型 = String(配置.宿主辅助模型 || '').trim()
            const 辅助在目录 = !已配辅助模型 || 宿主提供方.some((p) =>
              (Array.isArray(p.models) ? p.models : []).some((m) => `${p.id}::${m.id}` === 已配辅助模型),
            )
            const 已配视觉模型 = String(配置.宿主视觉模型 || '').trim()
            const 视觉在目录 = !已配视觉模型 || 宿主提供方.some((p) =>
              (Array.isArray(p.models) ? p.models : []).some((m) => m.image !== false && `${p.id}::${m.id}` === 已配视觉模型),
            )
            const 默认选 = 宿主模型目录.defaultSelection
            const 默认提示 =
              默认选 && 默认选.model
                ? `自动跟随 DSH 账号（优先轻量识图，当前默认：${默认选.model}）`
                : '自动跟随 DSH 账号（优先轻量识图模型）'

            return h(
              'div',
              null,
              (看图开 && 反重力看图开) || 有反重力人设
                ? h(
                    'div',
                    null,
                    FieldRow({
                      label: '反重力回落保底水位（看图与对话共用）',
                      children: h(
                        'div',
                        { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
                        h('span', { style: S.dim }, '5 小时余量 ≤'),
                        h('input', 整数框属性('反重力五小时保底', 25, 0, 95, { width: 64 })),
                        h('span', { style: S.dim }, '% 或 周余量 ≤'),
                        h('input', 整数框属性('反重力周保底', 20, 0, 95, { width: 64 })),
                        h('span', { style: S.dim }, '% 时自动回落 DSH'),
                      ),
                      desc: '保底留给你日常写代码；同一张图按内容哈希本地缓存，不重复消耗额度',
                    }),
                    FieldRow({
                      label: '反重力对话超时（秒）',
                      children: h('input', 整数框属性('反重力对话超时秒', 120, 30, 300, { width: 80 })),
                      desc: '30..300 秒，默认 120；主人私聊与群聊沙箱共用，超时中断后回落 DSH 同人设',
                    }),
                    FieldRow({
                      label: '主人私聊默认附目录',
                      top: true,
                      children: h(CommaListInput, {
                        key: 'agy-extradirs-' + 表单重置号,
                        items: Array.isArray(配置.反重力主人附目录)
                          ? 配置.反重力主人附目录
                          : (配置.反重力主人附目录 ? [String(配置.反重力主人附目录)] : []),
                        splitRe: /[,，\n\r]+/,
                        placeholder: '可选：主人私聊挂载的额外目录，逗号分隔；群聊强制隔离沙箱',
                        desc: '绝对路径，最多 12 项；仅主人私聊生效，群聊永不挂载，且不参与脱敏导出',
                        onChange: (list) => 改配置({ 反重力主人附目录: list }),
                      }),
                    }),
                    FieldRow({
                      label: 'agy 路径（可选）',
                      children: h('input', {
                        style: { ...S.input, minWidth: 260, width: '100%', maxWidth: 420 },
                        value: String(配置.反重力路径 || ''),
                        placeholder: '留空自动探测 agy.exe',
                        onChange: (e) => 改配置({ 反重力路径: e.target.value }),
                      }),
                      desc: 反重.binPath ? `已探测：${反重.binPath}` : '留空将自动查找 %LOCALAPPDATA%\\agy\\bin\\agy.exe 与 PATH',
                    }),
                  )
                : null,
              SwitchRow({
                label: '直连 DSH 登录账号（免密钥）',
                checked: 走宿主,
                onChange: (v) => 改配置({ 视觉走宿主账号: v }),
                desc: '兜底看图、人物卡提炼与大事件总结直接复用 DSH 已登录账号，无需外部 API Key',
              }),
              走宿主
                ? FieldRow({
                    label: '宿主辅助模型',
                    children: h(
                      'select',
                      {
                        style: { ...S.input, minWidth: 280, maxWidth: '100%' },
                        value: 配置.宿主辅助模型 || '',
                        onChange: (e) => 改配置({ 宿主辅助模型: e.target.value }),
                      },
                      h('option', { value: '' }, 默认提示),
                      !辅助在目录
                        ? h('option', { key: '__saved_aux__', value: 已配辅助模型 }, `当前已配（未在目录中）：${已配辅助模型}`)
                        : null,
                      宿主提供方.map((p) =>
                        h(
                          'optgroup',
                          { key: p.id, label: p.name || p.id },
                          (Array.isArray(p.models) ? p.models : []).map((m) =>
                            h(
                              'option',
                              { key: p.id + '::' + m.id, value: p.id + '::' + m.id },
                              `${m.name || m.id}${m.image === true ? '（支持看图）' : m.image === false ? '（仅文本）' : ''}`,
                            ),
                          ),
                        ),
                      ),
                    ),
                    desc: '留空自动挑支持看图的轻量模型（如 deepseek-flash）',
                  })
                : null,
              走宿主 && 看图开
                ? FieldRow({
                    label: '宿主视觉模型',
                    children: h(
                      'select',
                      {
                        style: { ...S.input, minWidth: 280, maxWidth: '100%' },
                        value: 配置.宿主视觉模型 || '',
                        onChange: (e) => 改配置({ 宿主视觉模型: e.target.value }),
                      },
                      h('option', { value: '' }, '沿用宿主辅助模型 / 自动挑选'),
                      !视觉在目录
                        ? h('option', { key: '__saved_vis__', value: 已配视觉模型 }, `当前已配（未在目录中）：${已配视觉模型}`)
                        : null,
                      宿主提供方.map((p) => {
                        const imgModels = (Array.isArray(p.models) ? p.models : []).filter((m) => m.image !== false)
                        if (!imgModels.length) return null
                        return h(
                          'optgroup',
                          { key: p.id, label: p.name || p.id },
                          imgModels.map((m) =>
                            h(
                              'option',
                              { key: p.id + '::' + m.id, value: p.id + '::' + m.id },
                              `${m.name || m.id}${m.image === true ? '（支持看图）' : ''}`,
                            ),
                          ),
                        )
                      }),
                    ),
                    desc: '仅用于微信识图（不影响人物卡/审核等纯文本辅助）；例如 siliconflow::Qwen/Qwen3-VL-32B-Instruct',
                  })
                : null,
              看图开
                ? FieldRow({
                    label: '看图缓存上限',
                    children: h('input', 整数框属性('看图缓存上限', 500, 50, 5000, { width: 100 })),
                    desc: '条；超了自动按时间清最旧的（启动 + 每小时）',
                  })
                : null,
              语音开
                ? h(
                    'div',
                    null,
                    FieldRow({
                      label: '语音接口',
                      children: h('input', {
                        style: { ...S.input, width: 380, maxWidth: '100%' },
                        value: 配置.语音接口 || '',
                        placeholder: 'local 或留空 = 本机离线 faster-whisper；也可填 OpenAI 兼容 STT 地址',
                        onChange: (e) => 改配置({ 语音接口: e.target.value }),
                      }),
                    }),
                    String(配置.语音接口 || '').trim() && String(配置.语音接口 || '').trim().toLowerCase() !== 'local'
                      ? FieldRow({
                          label: '语音模型',
                          children: h('input', {
                            style: { ...S.input, width: 260 },
                            value: 配置.语音模型 || '',
                            placeholder: '远端 OpenAI 兼容 STT 模型名（如 whisper-1）',
                            onChange: (e) => 改配置({ 语音模型: e.target.value }),
                          }),
                        })
                      : null,
                  )
                : h('div', { style: S.hint }, '已关闭语音转文字；开启后默认走本机离线 faster-whisper 听写。'),
              h('div', { style: { ...S.hint, marginTop: 4 } }, '同一张图按内容 SHA256 本地缓存；群批落盘即后台预热，攒批结束毫秒级命中。'),
            )
          })(),

          // 5. B 站看片登录（dsh-bili-humanism 原地扫码 + 暂停解锁）
          B站看片登录卡片: h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: S.h },
              h('span', null, 'B 站看片登录（dsh-bili-humanism）'),
              bili态
                ? bili态.loggedIn && !bili态.paused
                  ? h('span', { style: S.ok }, `✓ 已登录：${bili态.uname || bili态.mid}`)
                  : bili态.paused
                    ? h('span', { style: S.bad }, `⚠ 已暂停（${bili态.pauseReason || 'PERSISTENT_PAUSE'}）`)
                    : h('span', { style: S.warn }, '○ 未登录 / Cookie 已过期')
                : h('span', { style: S.dim }, '点击检查状态或直接扫码刷新独立会话'),
            ),
            h(
              'div',
              { style: { ...S.row, gap: 8, marginTop: 4 } },
              h(
                'button',
                { type: 'button', style: S.btn(true, true), disabled: bili忙, onClick: 开始bili扫码 },
                bili二维码 ? '刷新二维码' : '扫码登录 B 站',
              ),
              bili二维码
                ? h('button', { type: 'button', style: S.btn(false, true), onClick: 取消bili扫码 }, '取消扫码')
                : null,
              h(
                'button',
                { type: 'button', style: S.btn(false, true), disabled: bili忙, onClick: 查bili登录态 },
                bili忙 ? '检查中…' : '检查登录态',
              ),
              bili态 && bili态.paused
                ? h(
                    'button',
                    { type: 'button', style: S.btn(false, true), disabled: bili忙, onClick: 解锁bili暂停 },
                    '解除暂停锁',
                  )
                : null,
            ),
            bili说 ? h('div', { style: { fontSize: 12, marginTop: 6, color: bili说.startsWith('✓') ? '#198754' : bili说.startsWith('⚠') ? '#dc3545' : undefined } }, bili说) : null,
            bili二维码 && bili二维码.svgDataUrl && /^data:image\/(?:svg\+xml|png|jpeg|webp);/i.test(String(bili二维码.svgDataUrl))
              ? h(
                  'div',
                  {
                    style: {
                      marginTop: 10,
                      padding: 12,
                      borderRadius: 8,
                      border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
                      background: 'rgba(127,127,127,.04)',
                      display: 'inline-flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 6,
                    },
                  },
                  h('img', {
                    src: bili二维码.svgDataUrl,
                    alt: 'B 站官方登录二维码',
                    style: { width: 220, height: 220, background: '#fff', borderRadius: 6, border: '1px solid #e5e7eb' },
                  }),
                  h('div', { style: S.dim }, '手机哔哩哔哩 App 扫一扫 → 点「确认登录」（独立会话稳用约 180 天）'),
                )
              : null,
            h(
              'div',
              { style: { ...S.hint, marginTop: 6 } },
              '纯走 B 站官方网页扫码接口，生成与浏览器隔离的独立会话并自动保存 refresh_token、解除 PERSISTENT_PAUSE 锁；换完凭据后重启一次 DSH 让看片插件加载新 Cookie 即可。',
            ),
          ),
        }
      }


      // ============================================================
      // Tab 3：能力与素材（二级胶囊：说话与表情 / 画图与多模态 / B 站看片登录）
      // ============================================================
      const 能力与素材页 = () => {
        const 聊天卡 = 聊天与多模态页()
        const 路由卡 = 路由与权限页()
        return h(
          'div',
          null,
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
            h(
              'button',
              { type: 'button', style: S.pillBtn(媒体子页 === 'chat'), onClick: () => 设媒体子页('chat') },
              '说话与表情',
            ),
            h(
              'button',
              { type: 'button', style: S.pillBtn(媒体子页 === 'draw'), onClick: () => 设媒体子页('draw') },
              '画图与多模态',
            ),
            h(
              'button',
              { type: 'button', style: S.pillBtn(媒体子页 === 'bili'), onClick: () => 设媒体子页('bili') },
              'B 站看片登录',
            ),
          ),
          媒体子页 === 'chat'
            ? h('div', null, 聊天卡.说话与表情卡片, 聊天卡.表情包与偷图卡片, 聊天卡.图库批量导入卡片)
            : 媒体子页 === 'draw'
              ? h(
                  'div',
                  null,
                  路由卡.网页版画图卡片,
                  聊天卡.视觉看图卡片,
                  CollapsibleCard({
                    title: '画图与多模态底层参数',
                    statusNode: h('span', { style: S.dim }, 'CDP · 超时 · 配额 · 宿主模型 · 语音'),
                    open: 展多模态底层,
                    onToggle: () => 设展多模态底层(!展多模态底层),
                    children: h(
                      'div',
                      null,
                      h('div', { style: S.subH }, '网页版画图底层'),
                      路由卡.画图底层参数卡片,
                      h('div', { style: S.subH }, '看图与语音底层'),
                      聊天卡.多模态底层参数卡片,
                    ),
                  }),
                )
              : h('div', null, 聊天卡.B站看片登录卡片),
        )
      }
      // ============================================================
      // Tab 4：记忆与档案（二级胶囊：群友人物卡 / 群日记与大事件）
      // ============================================================
      const 人物卡子页 = () => {
        const 人物卡开 = 配置.外人人物卡 !== false
        const 关键 = String(搜卡 || '').trim().toLowerCase()
        const 滤卡 = 关键
          ? 卡列.filter((p) => {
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
          : 卡列

        return h(
          'div',
          null,
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '人物卡策略'),
            SwitchRow({
              label: '外人人物卡',
              checked: 人物卡开,
              onChange: (v) => 改配置({ 外人人物卡: v }),
              desc: '给非主人群友记轻量画像（昵称 / 标签 / 发言次数），绝不写进主人记忆',
            }),
            SwitchRow({
              label: '自动总结人物卡',
              checked: 配置.自动总结人物卡 !== false,
              onChange: (v) => 改配置({ 自动总结人物卡: v }),
              muted: !人物卡开,
              desc: '群友首次 3 句成卡、后续每 12 句且隔 60 分钟后台提炼长期背景、标签与近期动态（跳过 AI 号，防洗掉老记忆）',
            }),
            FieldRow({
              label: '自动清理天数',
              muted: !人物卡开,
              children: h('input', 整数框属性('自动清理天数', 60, 0, 90)),
              desc: '天没说话的人物卡自动清掉；0 = 不按天数清',
            }),
          ),

          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
              h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, `群友人物卡管理（共 ${卡列.length} 人）`),
              记忆桶列表.length > 1
                ? h(
                    'div',
                    { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } },
                    h('span', { style: S.dim }, '角色记忆桶：'),
                    记忆桶列表.map((b) =>
                      h(
                        'button',
                        {
                          key: b.id || '__default__',
                          type: 'button',
                          style: S.pillBtn(有效记忆桶 === b.id),
                          onClick: () => {
                            设编辑卡(null)
                            设当前记忆桶(b.id)
                          },
                        },
                        `${b.label} (${Number(b.count) || 0})`,
                      ),
                    ),
                  )
                : null,
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('input', {
                  style: { ...S.input, width: 210 },
                  value: 搜卡,
                  placeholder: '搜索昵称 / 外号 / 标签 / 印象…',
                  onChange: (e) => 设搜卡(e.target.value),
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    style: { ...S.btn(false, true), opacity: 0.85 },
                    disabled: 忙,
                    title: '清空全部群友的记仇/冷处理状态（保留人物卡标签与外号）',
                    onClick: 全部消气,
                  },
                  '全部消气',
                ),
              ),
            ),
            滤卡.length === 0
              ? h(
                  'div',
                  { style: S.dim },
                  卡列.length === 0
                    ? '还没有记录到群友人物卡；群聊开启后会自动累计发言并异步提炼标签。'
                    : '没有匹配搜索条件的人物卡。',
                )
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 420, overflowY: 'auto' } },
                  滤卡.map((p) => {
                    const 正编 = 编辑卡 && 编辑卡.wxid === p.wxid
                    const 曾用 = Array.isArray(p.aliases) && p.aliases.length ? `（原名：${p.aliases.join(' / ')}）` : ''
                    const 情绪 = 人物情绪态(p)
                    const 记仇事 = Array.isArray(p.moodHistory) ? p.moodHistory.slice(0, 2) : []
                    const 人屏蔽 = 查人物屏蔽规则(p.wxid, p.name)
                    const 是AI号 = 查人物AI标记(p.wxid, p.name)
                    return h(
                      'div',
                      {
                        key: p.wxid,
                        style: {
                          padding: '8px 10px',
                          borderRadius: 7,
                          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
                          background: 'rgba(127,127,127,.04)',
                        },
                      },
                      h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h(
                          'div',
                          { style: { fontSize: 12.5 } },
                          h('strong', null, p.name || p.wxid),
                          人屏蔽
                            ? h(
                                'span',
                                {
                                  style: {
                                    ...S.tag,
                                    marginLeft: 6,
                                    fontWeight: 600,
                                    color: 人屏蔽.mode === 'diary_only' ? '#b45309' : '#dc3545',
                                    borderColor: 人屏蔽.mode === 'diary_only' ? '#b45309' : '#dc3545',
                                    background: 人屏蔽.mode === 'diary_only' ? 'rgba(217,119,6,.12)' : 'rgba(220,53,69,.12)',
                                  },
                                },
                                人屏蔽.mode === 'diary_only' ? '🔇 只记不接' : '🚫 已屏蔽',
                              )
                            : null,
                          是AI号
                            ? h(
                                'span',
                                {
                                  style: {
                                    ...S.tag,
                                    marginLeft: 6,
                                    fontWeight: 600,
                                    color: '#7c3aed',
                                    borderColor: '#7c3aed',
                                    background: 'rgba(124,58,237,.12)',
                                  },
                                  title: '已加入 AI 乒乓防线（不拉黑，真人顶号与群友同聊零影响；仅限纯 AI 互飙 2 轮停火）',
                                },
                                '🤖 AI 号',
                              )
                            : null,
                          p.nickname
                            ? h(
                                'span',
                                {
                                  style: {
                                    ...S.tag,
                                    marginLeft: 6,
                                    fontWeight: 600,
                                    color: 'var(--dsw-alias-state-business-primary)',
                                    borderColor: 'var(--dsw-alias-state-business-primary)',
                                    background: 'rgba(64,128,255,.12)',
                                  },
                                  title: p.nicknameLocked
                                    ? '首选称呼已锁定（仅主人可改）'
                                    : p.nicknameSource === 'ai'
                                      ? '小鲸鱼自起外号（觉着不合适会自己换）'
                                      : '日常外号',
                                },
                                `${p.nicknameLocked ? '称呼' : '外号'}：${p.nickname}${p.nicknameLocked ? ' 🔒' : p.nicknameSource === 'ai' ? ' (自起)' : ''}`,
                              )
                            : null,
                          h(
                            'span',
                            {
                              style: {
                                ...S.tag,
                                marginLeft: 6,
                                fontWeight: 600,
                                color: 情绪.color,
                                borderColor: 情绪.color,
                                background: 情绪.mood === 'cold'
                                  ? 'rgba(220,53,69,.12)'
                                  : 情绪.mood === 'annoyed'
                                    ? 'rgba(253,126,20,.12)'
                                    : 'rgba(127,127,127,.08)',
                              },
                            },
                            情绪.mood === 'cold'
                              ? '🧊 冷处理'
                              : 情绪.mood === 'annoyed'
                                ? '😤 闹别扭'
                                : 情绪.label,
                          ),
                          曾用 ? h('span', { style: { ...S.dim, marginLeft: 4 } }, 曾用) : null,
                          h('span', { style: { ...S.dim, marginLeft: 8 } }, `发言 ${Number(p.count || 0)} 次 · ${p.wxid}`),
                        ),
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                          !正编
                            ? h(
                                'button',
                                {
                                  style: 是AI号
                                    ? { ...S.btn(false, true), color: '#7c3aed', borderColor: '#7c3aed' }
                                    : S.btn(false, true),
                                  disabled: 忙,
                                  title: 是AI号
                                    ? '从 AI 乒乓账号中移除'
                                    : '标记为同群 AI 号（不拉黑，仅防纯 AI 无限互飙）',
                                  onClick: () => 切换人物AI号(p),
                                },
                                是AI号 ? '取消 AI 号' : '标为 AI 号',
                              )
                            : null,
                          !正编 && !人屏蔽
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '按 wxid 写入全群/私聊「只记不接」规则（改名也不失效）',
                                  onClick: () => 设人物快捷屏蔽(p, 'diary_only'),
                                },
                                '只记不接',
                              )
                            : null,
                          !正编 && !人屏蔽
                            ? h(
                                'button',
                                {
                                  style: { ...S.btn(false, true), color: '#dc3545' },
                                  disabled: 忙,
                                  title: '按 wxid 写入全群/私聊「彻底屏蔽」规则（改名也不失效）',
                                  onClick: () => 设人物快捷屏蔽(p, 'block'),
                                },
                                '拉黑',
                              )
                            : null,
                          !正编 && 人屏蔽
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '切换此人的屏蔽模式',
                                  onClick: () => 设人物快捷屏蔽(p, 人屏蔽.mode === 'diary_only' ? 'block' : 'diary_only'),
                                },
                                人屏蔽.mode === 'diary_only' ? '改拉黑' : '改只记不接',
                              )
                            : null,
                          !正编 && 人屏蔽
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '从屏蔽规则中移除此人',
                                  onClick: () => 设人物快捷屏蔽(p, null),
                                },
                                '解除屏蔽',
                              )
                            : null,
                          !正编
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙 || 提炼中卡 === p.wxid,
                                  title: '用近期未总结样本立即重新提炼标签与印象',
                                  onClick: () => 重提炼卡(p.wxid),
                                },
                                提炼中卡 === p.wxid ? '提炼中…' : '重提炼',
                              )
                            : null,
                          !正编 && 情绪.mood !== 'normal'
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '清除闹别扭/冷处理状态，恢复正常聊天',
                                  onClick: () => 快捷消气(p.wxid, p.name),
                                },
                                '哄好消气',
                              )
                            : null,
                          !正编
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  onClick: () =>
                                    设编辑卡({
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
                                    }),
                                },
                                '编辑',
                              )
                            : null,
                          h(
                            'button',
                            {
                              style: { ...S.btn(false, true), opacity: 0.8 },
                              disabled: 忙,
                              onClick: () => 删卡(p.wxid),
                            },
                            '删',
                          ),
                        ),
                      ),
                      !正编
                        ? h(
                            'div',
                            { style: { marginTop: 5, fontSize: 12 } },
                            Array.isArray(p.nicknames) && p.nicknames.length
                              ? h(
                                  'div',
                                  { style: { ...S.dim, marginBottom: 4 } },
                                  `别名池：${p.nicknames.join('、')}`,
                                )
                              : null,
                            Array.isArray(p.tags) && p.tags.length
                              ? h(
                                  'div',
                                  { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: p.note || 情绪.reason || 记仇事.length ? 4 : 0 } },
                                  p.tags.map((t, idx) => h('span', { key: t + idx, style: { ...S.tag, padding: '1px 7px' } }, t)),
                                )
                              : h('span', { style: S.dim }, '（暂无标签）'),
                            p.bio ? h('div', { style: { ...S.dim, marginTop: 2 } }, `背景：${p.bio}`) : null,
                            p.note ? h('div', { style: { ...S.dim, marginTop: 2 } }, `${p.bio ? '近期' : '印象'}：${p.note}`) : null,
                            情绪.reason
                              ? h('div', { style: { color: 情绪.color, marginTop: 3, fontSize: 12 } }, `当前记仇：${情绪.reason}`)
                              : 记仇事.length
                                ? h(
                                    'div',
                                    { style: { ...S.dim, marginTop: 3 } },
                                    '情绪记录：' + 记仇事.map((e) => `${e.level === 'cold' ? '冷处理' : e.level === 'annoyed' ? '闹别扭' : '消气'} ${e.reason || ''}`.trim()).join('；'),
                                  )
                                : null,
                          )
                        : h(
                            'div',
                            { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 7 } },
                            h(
                              'div',
                              { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                              h('input', {
                                style: { ...S.input, flex: '1 1 220px' },
                                value: 编辑卡.nickname || '',
                                placeholder: '首选称呼（可选，1~12 字；留空即清空）',
                                onChange: (e) =>
                                  设编辑卡((prev) => (prev ? { ...prev, nickname: e.target.value } : prev)),
                              }),
                              h(
                                'label',
                                {
                                  style: { ...S.dim, display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', cursor: 'pointer' },
                                  title: '锁定后，群聊里或自动提炼都不会覆盖首选称呼（仍可往别名池记新梗）',
                                },
                                h('input', {
                                  type: 'checkbox',
                                  checked: Boolean(编辑卡.nicknameLocked),
                                  onChange: (e) =>
                                    设编辑卡((prev) => (prev ? { ...prev, nicknameLocked: e.target.checked } : prev)),
                                }),
                                '🔒 锁定称呼',
                              ),
                            ),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.nicknamesStr || '',
                              placeholder: '额外外号 / 别名池（逗号分隔，最多 5 个，如：九一法师，巴马时光；全部参与真 @ 解析）',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, nicknamesStr: e.target.value } : prev)),
                            }),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.tagsStr,
                              placeholder: '标签（用逗号分隔，例如：猫系傲娇，嘴硬心软）',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, tagsStr: e.target.value } : prev)),
                            }),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.bio || '',
                              placeholder: '长期背景（可选，如所在城市、职业、家庭情况等，不会被近期闲聊洗掉）',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, bio: e.target.value } : prev)),
                            }),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.note,
                              placeholder: '近期动态 / 常玩梗备注',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, note: e.target.value } : prev)),
                            }),
                            h(
                              'div',
                              { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                              h('span', { style: S.dim }, '情绪状态：'),
                              h(
                                'select',
                                {
                                  style: { ...S.input, width: 170 },
                                  value: 编辑卡.mood || 'normal',
                                  onChange: (e) =>
                                    设编辑卡((prev) => (prev ? { ...prev, mood: e.target.value, moodDirty: true } : prev)),
                                },
                                h('option', { value: 'normal' }, '正常（熟人/普通）'),
                                h('option', { value: 'annoyed' }, '😤 闹别扭（24h自动消气）'),
                                h('option', { value: 'cold' }, '🧊 冷处理（未点名跳过）'),
                              ),
                              h('input', {
                                style: { ...S.input, flex: '1 1 180px' },
                                value: 编辑卡.moodReason || '',
                                placeholder: '记仇/冷处理原因（可选）',
                                onChange: (e) =>
                                  设编辑卡((prev) => (prev ? { ...prev, moodReason: e.target.value, moodDirty: true } : prev)),
                              }),
                            ),
                            h(
                              'div',
                              { style: { display: 'flex', gap: 6 } },
                              h('button', { style: S.btn(true, true), disabled: 忙, onClick: 存卡 }, '保存'),
                              h('button', { style: S.btn(false, true), onClick: () => 设编辑卡(null) }, '取消'),
                            ),
                          ),
                    )
                  }),
                ),
          ),
        )
      }

      const 日记与大事件子页 = () => {
        const 日记开 = !!配置.日记
        const 每日总结开 = 配置.每日大事件总结 !== false
        const 数据 = 大事件 && typeof 大事件 === 'object' ? 大事件 : {}
        const 状态 = 数据.state && typeof 数据.state === 'object' ? 数据.state : {}
        const 群们 = Array.isArray(数据.groups) ? 数据.groups : []
        const 最后 = Number(状态.lastRunAt)
          ? new Date(Number(状态.lastRunAt)).toLocaleString('zh-CN', { hour12: false })
          : '还没跑过'
        const 总结时间原值 = 配置.大事件总结时间 == null ? '' : String(配置.大事件总结时间)
        const 总结时间合法 = !总结时间原值.trim() || 是合法HHMM(总结时间原值)

        return h(
          'div',
          null,
          // 日记 & 大事件定时策略
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '群聊日记与自动总结策略'),
            SwitchRow({
              label: '群聊日记',
              checked: 日记开,
              onChange: (v) => 改配置({ 日记: v }),
              desc: '把群里的对话按天写成 markdown（不点名的也记）',
            }),
            FieldRow({
              label: '日记目录',
              muted: !日记开,
              children: h('input', {
                style: { ...S.input, width: 380, maxWidth: '100%' },
                value: 配置.日记目录 || '',
                placeholder: '留空 = ~/.dsh/wechat-diary',
                onChange: (e) => 改配置({ 日记目录: e.target.value }),
              }),
            }),
            h('div', { style: S.divider }),
            SwitchRow({
              label: '每日大事件总结',
              checked: 每日总结开,
              onChange: (v) => 改配置({ 每日大事件总结: v }),
              desc: '每天到点把群日记提炼成 3~6 条群聊精华，写入 memory/groups；默认开启',
            }),
            每日总结开
              ? h(
                  'div',
                  null,
                  FieldRow({
                    label: '大事件总结时间',
                    children: h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                      h('input', {
                        style: {
                          ...S.input,
                          width: 100,
                          ...(总结时间合法 ? {} : { borderColor: '#dc3545' }),
                        },
                        type: 'text',
                        inputMode: 'numeric',
                        placeholder: 'HH:MM（默认 23:50）',
                        value: 总结时间原值,
                        onChange: (e) => 改配置({ 大事件总结时间: e.target.value }),
                        onBlur: (e) => {
                          const 归一 = 归一化HHMM(e.target.value)
                          if (归一 !== e.target.value) 改配置({ 大事件总结时间: 归一 })
                        },
                      }),
                      总结时间合法
                        ? null
                        : h('span', { style: S.bad }, '格式不对，请填 HH:MM（00:00~23:59）'),
                    ),
                    desc: '本地时间 HH:MM（00:00~23:59，默认 23:50；失焦自动把全角冒号转半角并补零，保存时会严格校验）',
                  }),
                  SwitchRow({
                    label: '大事件日报私聊主人',
                    checked: 配置.大事件日报私聊主人 === true,
                    onChange: (v) => 改配置({ 大事件日报私聊主人: v }),
                    desc: '默认关闭；仅每日自动总结、总开关开启且非试运行时私聊发简报。手动整理和补检永远不发',
                  }),
                )
              : null,
          ),

          // 大事件手动整理与查看
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '群聊大事件记忆库'),
              h('span', { style: S.dim }, `上次运行：${最后}${状态.lastSource ? `（${状态.lastSource}）` : ''}`),
              状态.lastError ? h('span', { style: S.bad }, `最近错误：${状态.lastError}`) : null,
            ),
            h(
              'div',
              { style: { ...S.dim, marginTop: 4 } },
              '每天把群日记提炼成 3~6 条精华，按群写入 memory/groups；历史残句会自动清理。手动整理只写本地记忆，绝不私聊发微信。',
            ),
            h(
              'div',
              { style: { ...S.row, marginTop: 10, marginBottom: 0 } },
              h(
                'button',
                { style: S.btn(true, true), disabled: 大事件忙, onClick: () => 整理大事件() },
                大事件忙 ? '整理中…' : '立即整理最近 5 天',
              ),
              h(
                'label',
                { style: { ...S.dim, display: 'inline-flex', alignItems: 'center', gap: 4 } },
                h('input', {
                  type: 'checkbox',
                  checked: 大事件强制,
                  onChange: (e) => 设大事件强制(e.target.checked),
                }),
                '强制重整（忽略已有记忆和源文件未变）',
              ),
              h('button', { style: S.btn(false, true), disabled: 大事件忙, onClick: 刷新大事件 }, '刷新'),
              大事件说 ? h('span', { style: S.dim }, 大事件说) : null,
            ),
          ),

          群们.length === 0
            ? h('div', { style: S.card }, h('span', { style: S.dim }, '还没有群聊大事件记忆；等日记积累后到点自动整理，或点上面的「立即整理」。'))
            : 群们.map((g) => {
                const 段们 = (Array.isArray(g.sections) ? [...g.sections] : []).sort((a, b) =>
                  String(b.date).localeCompare(String(a.date)),
                )
                const 更新时间 = Number(g.updatedAt)
                  ? new Date(Number(g.updatedAt)).toLocaleString('zh-CN', { hour12: false })
                  : ''
                return h(
                  'div',
                  { key: g.fileKey || g.name, style: S.card },
                  h(
                    'div',
                    { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, g.name),
                    更新时间 ? h('span', { style: S.dim }, `更新于 ${更新时间}`) : null,
                  ),
                  段们.length === 0
                    ? h('div', { style: { ...S.dim, marginTop: 6 } }, '暂无有效要点')
                    : 段们.map((段) =>
                        h(
                          'div',
                          { key: (g.fileKey || g.name) + ':' + 段.date, style: { marginTop: 8, paddingTop: 6, borderTop: '1px dashed var(--dsw-alias-border-l2)' } },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                            h('strong', { style: { fontSize: 12.5 } }, 段.date),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '1px 7px', fontSize: 11.5 },
                                disabled: 大事件忙,
                                onClick: () => 整理大事件({ force: true, days: 7, date: 段.date, group: g.name }),
                              },
                              '重整当天',
                            ),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '1px 7px', fontSize: 11.5, opacity: 0.8 },
                                disabled: 大事件忙,
                                onClick: () => 删除大事件日期(g.name, 段.date, g.fileKey || ''),
                              },
                              '删除',
                            ),
                          ),
                          h(
                            'ul',
                            { style: { margin: '4px 0 0', paddingLeft: 20, lineHeight: 1.7 } },
                            (Array.isArray(段.items) ? 段.items : []).map((x, i) =>
                              h('li', { key: i, style: { fontSize: 12.5 } }, String(x).replace(/^-\s*/, '')),
                            ),
                          ),
                        ),
                      ),
                )
              }),
        )
      }

      const 记忆与档案页 = () =>
        h(
          'div',
          null,
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
            h(
              'button',
              { type: 'button', style: S.pillBtn(记忆子页 === 'profiles'), onClick: () => 设记忆子页('profiles') },
              `群友人物卡 (${卡列.length})`,
            ),
            h(
              'button',
              { type: 'button', style: S.pillBtn(记忆子页 === 'digest'), onClick: () => 设记忆子页('digest') },
              '群日记与大事件',
            ),
          ),
          记忆子页 === 'profiles' ? 人物卡子页() : 日记与大事件子页(),
        )

      // ============================================================
      // Tab 6：运维与诊断（依赖折叠 + 窗口底层 + 连通测试 + 日志切换 + 关于）
      // ============================================================
      const 运维与诊断页 = () => {
        const 依赖就绪 = Boolean(桥.python && !桥.安装?.进行中 && !桥.安装?.失败)
        const 依赖展开 = 展依赖 === null ? !依赖就绪 : 展依赖
        const 进程日志 = Array.isArray(桥.进程日志) ? 桥.进程日志 : []
        const 宿主日志 = Array.isArray(态.日志) ? 态.日志 : []
        const 日志摘要 = (态 && 态.日志摘要) || (日志结果 && 日志结果.meta) || {}
        const 当前过滤 = 日志过滤 || { source: 'all', scope: 'memory', level: 'ALL', mod: '', traceId: '', q: '', sinceMs: 0 }
        const 调试截止 = Number(日志摘要.debugUntilMs || 0) || 0
        const 当前时间戳 = Number(现在刻 || Date.now()) || Date.now()
        const 调试剩余秒 = 调试截止 > 当前时间戳
          ? Math.max(0, Math.ceil((调试截止 - 当前时间戳) / 1000))
          : Math.max(0, Number(日志摘要.debugRemainSec) || 0)
        const 调试进行中 = 调试截止 > 当前时间戳 || 调试剩余秒 > 0
        const 当前有效级别 = String(日志摘要.effectiveLevel || 配置.日志级别 || 'INFO').toUpperCase()
        const 错误数 = Number(日志摘要.recentErrorCount || 0) || 0
        const 有日志摘要 = Boolean(日志摘要 && typeof 日志摘要 === 'object')
        const 宿主日志字节 = Number(日志摘要.hostLogBytes) || 0
        const 桥接日志字节 = Number(日志摘要.bridgeLogBytes) || 0
        const 格式字节 = (n) => {
          const v = Number(n) || 0
          if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`
          if (v >= 1024) return `${Math.round(v / 1024)} KB`
          return `${v} B`
        }
        const 倒计时文 = `${String(Math.floor(调试剩余秒 / 60)).padStart(2, '0')}:${String(调试剩余秒 % 60).padStart(2, '0')}`
        const 结果项 = (日志结果 && Array.isArray(日志结果.items)) ? 日志结果.items : []
        const 格式耗时 = (ms) => {
          const n = Number(ms) || 0
          return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`
        }
        const 兜底日志行 = () => {
          const 源 = String(当前过滤.source || 'all')
          let 行们 = []
          if (源 === 'host') 行们 = 宿主日志.slice()
          else if (源 === 'bridge') 行们 = 进程日志.slice()
          else if (源 === 'errors') {
            行们 = [...宿主日志, ...进程日志].filter((x) => /\[(WARN|ERROR)\]|⚠|失败|异常|出错|超时/.test(String(x || '')))
          } else {
            行们 = [...宿主日志, ...进程日志]
          }
          return 行们.map((x) => String(x == null ? '' : x))
        }
        const 显示日志项 = 结果项.length
          ? 结果项
          : 兜底日志行().map((raw, i) => ({ raw, source: 'host', level: '', mod: '', traceId: '', seq: i }))
        const 渲染日志行 = (item, idx) => {
          const raw = String(item && item.raw != null ? item.raw : (item && item.msg) || '')
          const 段们 = []
          const 正 = /\[trace=([A-Za-z0-9_-]+)\]|\[(tr_[A-Za-z0-9_-]+)\]/g
          let 游标 = 0
          let 命中 = null
          while ((命中 = 正.exec(raw))) {
            if (命中.index > 游标) 段们.push(raw.slice(游标, 命中.index))
            const tid = 命中[1] || 命中[2]
            段们.push(h(
              'button',
              {
                key: `${idx}-tr-${命中.index}`,
                type: 'button',
                title: `查看链路 ${tid}`,
                style: {
                  ...S.pillBtn(false),
                  borderColor: 'rgba(64,128,255,.45)',
                  color: 'var(--dsw-alias-state-business-primary)',
                  fontSize: 10.5,
                  padding: '0 6px',
                  margin: '0 2px',
                },
                onClick: (e) => {
                  if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
                  void 看链路(tid)
                },
              },
              `[${tid}]`,
            ))
            游标 = 命中.index + 命中[0].length
          }
          if (游标 < raw.length) 段们.push(raw.slice(游标))
          if (!段们.length) 段们.push(raw)
          const 行色 = item && item.level === 'ERROR'
            ? '#c0392b'
            : item && item.level === 'WARN'
              ? '#b9770e'
              : (item && item.level === 'DEBUG' ? 'rgba(127,127,127,.85)' : 'inherit')
          return h(
            'div',
            {
              key: `${item && item.source || ''}-${item && item.seq || idx}-${idx}`,
              style: { color: 行色, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
            },
            段们,
          )
        }
        const 链路 = 链路态 && 链路态.ok ? 链路态 : null
        const 链路摘要 = (链路 && 链路.summary) || {}
        const 链路阶段们 = Object.entries(链路摘要.stages || {})

        return h(
          'div',
          null,
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
            h('div', { style: { fontSize: 14, fontWeight: 700 } }, '运维与诊断'),
            h(
              'button',
              { type: 'button', style: S.btn(false, true), onClick: () => 设看运维(false) },
              '← 返回设置',
            ),
          ),

          // 1. 运行日志（最常用放最前）
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
              h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '运行日志'),
              h('span', { style: S.badge }, `当前 ${当前有效级别}`),
              h(
                'button',
                {
                  type: 'button',
                  disabled: 调试忙,
                  style: 调试进行中
                    ? { ...S.btn(false, true), borderColor: '#f39c12', color: '#b9770e', background: 'rgba(243,156,18,.14)' }
                    : S.btn(false, true),
                  onClick: () => { void 切限时调试(调试进行中 ? 0 : 10) },
                },
                调试进行中 ? `DEBUG 生效中（剩余 ${倒计时文}）· 点此提前关闭` : '临时开启 DEBUG 10m',
              ),
              h(
                'button',
                { type: 'button', style: S.btn(false, true), disabled: 诊断忙, onClick: () => { void 导出诊断包('txt', false) } },
                诊断忙 ? '生成中…' : '复制诊断包',
              ),
              h(
                'button',
                { type: 'button', style: S.btn(false, true), disabled: 诊断忙, onClick: () => { void 导出诊断包('txt', true) } },
                '下载 .txt',
              ),
              h(
                'button',
                { type: 'button', style: S.btn(false, true), disabled: 诊断忙, onClick: () => { void 导出诊断包('json', true) } },
                '下载 .json',
              ),
              h('span', { style: { ...S.dim, marginLeft: 'auto' } }, `共 ${Number(日志结果 && 日志结果.totalMatched) || 显示日志项.length} 条`),
            ),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 } },
              h('span', { style: S.dim }, '来源'),
              h(
                'button',
                { type: 'button', style: S.pillBtn(当前过滤.source === 'all'), onClick: () => 改日志过滤({ source: 'all' }) },
                '合并时间线',
              ),
              h(
                'button',
                { type: 'button', style: S.pillBtn(当前过滤.source === 'errors'), onClick: () => 改日志过滤({ source: 'errors' }) },
                `仅错误 (${错误数})`,
              ),
              h(
                'button',
                { type: 'button', style: S.pillBtn(当前过滤.source === 'bridge'), onClick: () => 改日志过滤({ source: 'bridge' }) },
                有日志摘要 ? `桥接进程日志 (${格式字节(桥接日志字节)})` : '桥接进程日志',
              ),
              h(
                'button',
                { type: 'button', style: S.pillBtn(当前过滤.source === 'host'), onClick: () => 改日志过滤({ source: 'host' }) },
                有日志摘要 ? `宿主日志 (${格式字节(宿主日志字节)})` : '宿主日志',
              ),
              h('span', { style: { ...S.dim, marginLeft: 8 } }, '范围'),
              h(
                'button',
                { type: 'button', style: S.pillBtn(当前过滤.scope !== 'disk'), onClick: () => 改日志过滤({ scope: 'memory' }) },
                '实时内存',
              ),
              h(
                'button',
                { type: 'button', style: S.pillBtn(当前过滤.scope === 'disk'), onClick: () => 改日志过滤({ scope: 'disk' }) },
                '磁盘历史',
              ),
            ),
            h(
              'div',
              { style: { ...S.row, marginBottom: 8 } },
              h(
                'select',
                {
                  style: { ...S.input, width: 120 },
                  value: 当前过滤.level || 'ALL',
                  onChange: (e) => 改日志过滤({ level: e.target.value }),
                },
                [
                  ['ALL', '级别: ALL'],
                  ['WARN+', '级别: WARN+'],
                  ['ERROR', '级别: ERROR'],
                  ['WARN', '级别: WARN'],
                  ['INFO', '级别: INFO'],
                  ['DEBUG', '级别: DEBUG'],
                ].map(([值, 标]) => h('option', { key: 值, value: 值 }, 标)),
              ),
              h('input', {
                style: { ...S.input, width: 130 },
                placeholder: '模块过滤，如 outbox',
                value: 当前过滤.mod || '',
                onChange: (e) => 改日志过滤({ mod: e.target.value }),
              }),
              h('input', {
                style: { ...S.input, minWidth: 240, flex: 1 },
                placeholder: '搜索关键字 / traceId / 聊天名...',
                value: 当前过滤.traceId || 当前过滤.q || '',
                onChange: (e) => {
                  const v = String((e && e.target && e.target.value) || '')
                  if (v.trim().toLowerCase().startsWith('tr_')) 改日志过滤({ traceId: v, q: '' })
                  else 改日志过滤({ traceId: '', q: v })
                },
              }),
              h(
                'button',
                { type: 'button', style: S.btn(false, true), disabled: 日志载入中, onClick: () => { void 刷新日志() } },
                日志载入中 ? '刷新中…' : '刷新',
              ),
              h(
                'button',
                { type: 'button', style: S.btn(false, true), onClick: 清屏日志 },
                '清屏',
              ),
            ),
            链路
              ? h(
                  'div',
                  {
                    style: {
                      border: '1px solid rgba(64,128,255,.35)',
                      background: 'rgba(64,128,255,.08)',
                      borderRadius: 7,
                      padding: '6px 10px',
                      marginBottom: 8,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                      fontSize: 12,
                    },
                  },
                  h('span', { style: { fontWeight: 600 } }, `链路追踪 ${链路.traceId || 当前过滤.traceId || ''}`),
                  h('span', { style: { opacity: 0.82 } }, `总耗时 ${格式耗时(链路摘要.e2eMs)}`),
                  ...链路阶段们.map(([阶段, 耗时]) => h(
                    'span',
                    { key: 阶段, style: S.badge },
                    `${阶段} ${格式耗时(耗时)}`,
                  )),
                  h(
                    'button',
                    { type: 'button', style: { ...S.btn(false, true), marginLeft: 'auto' }, onClick: 退出链路视图 },
                    '退出链路视图',
                  ),
                )
              : null,
            h(
              'div',
              { style: S.pre },
              显示日志项.length
                ? 显示日志项.map((item, idx) => 渲染日志行(item, idx))
                : h('div', { style: S.dim }, 日志说 || '（还没有日志）'),
            ),
            (日志结果 && 当前过滤.scope === 'disk' && 日志结果.hasMore)
              ? h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'center', marginTop: 8 } },
                  h(
                    'button',
                    { type: 'button', style: S.btn(false, true), disabled: 日志载入中, onClick: () => { void 加载更早日志() } },
                    日志载入中 ? '加载中…' : '加载更早历史日志...',
                  ),
                )
              : null,
            (日志说 || 诊断说)
              ? h('div', { style: { ...S.hint, marginTop: 6 } }, [日志说, 诊断说].filter(Boolean).join(' · '))
              : null,
          ),

          // 2. 快捷启停与连通测试
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '快捷启停与连通测试'),
            h(
              'div',
              { style: S.row },
              h('button', { style: S.btn(true, true), disabled: 忙 || 桥.运行中 || !桥.python, onClick: 起 }, '启动桥接'),
              h('button', { style: S.btn(false, true), disabled: 忙 || !桥.运行中, onClick: 停 }, '停止桥接'),
              h(
                'span',
                { style: S.dim },
                桥.运行中 ? '桥接运行中，日志见上方' : 桥.python ? '可以启动了' : '先装依赖或填一个能用的解释器',
              ),
            ),
            FieldRow({
              label: '窗口与副屏',
              children: h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                桥.运行中
                  ? h('button', { style: S.btn(false, true), disabled: 忙, onClick: 重新泊车副屏 }, '重新泊车副屏')
                  : null,
                桥.运行中
                  ? h('button', { style: S.btn(false, true), disabled: 忙, onClick: 弹出缺失子窗 }, '弹出缺失子窗')
                  : h('span', { style: S.dim }, '桥接运行后可一键重泊副屏或补弹独立子窗'),
              ),
              desc: 健康.主窗口坐标
                ? `当前主窗：${健康.主窗口坐标.宽}×${健康.主窗口坐标.高} @ (${健康.主窗口坐标.左}, ${健康.主窗口坐标.上})`
                : '',
            }),
            h('div', { style: S.divider }),
            h(
              'div',
              { style: S.row },
              h('button', { style: S.btn(false, true), disabled: 忙, onClick: 测发 }, '测：发到微信'),
              h('button', { style: S.btn(false, true), disabled: 忙, onClick: 测收 }, '测：灌一条进会话'),
              h('span', { style: S.dim }, '「发到微信」会真的发一条固定测试句。'),
            ),
            h(
              'div',
              { style: S.hint },
              '正式用法：默认已屏蔽「文件传输助手」防回环；请在「群管与人设」绑定你的微信或群聊即可在微信里直接对话。',
            ),
          ),

          // 3. 环境与依赖（就绪时默认折叠）
          CollapsibleCard({
            title: '环境与 Python 依赖',
            open: 依赖展开,
            onToggle: () => 设展依赖(!依赖展开),
            statusNode: 桥.安装?.进行中
              ? h('span', { style: S.warn }, '● 正在安装依赖…')
              : 桥.安装?.失败
                ? h('span', { style: S.bad }, '✕ 安装失败')
                : 依赖就绪
                  ? h('span', { style: S.ok }, '✓ 已就绪')
                  : h('span', { style: S.warn }, '○ 未就绪，请先装依赖或指定解释器'),
            children: h(
              'div',
              null,
              FieldRow({
                label: '虚拟环境',
                children: h(
                  'span',
                  { style: 桥.venv就绪 ? S.ok : S.dim },
                  桥.venv就绪 ? '✓ 已建好' : '还没建（用现成解释器就不需要）',
                ),
                desc: 桥.虚拟环境 || '',
              }),
              FieldRow({
                label: '微信自动化库',
                children: h(
                  'span',
                  { style: 桥.python ? S.ok : S.dim },
                  桥.依赖就绪 ? '✓ 已验证' : 桥.python ? '（会用现成的解释器）' : '（还没就绪）',
                ),
              }),
              h(
                'div',
                { style: S.row },
                h(
                  'button',
                  { style: S.btn(true, true), disabled: 忙 || 桥.安装?.进行中, onClick: 装依赖 },
                  桥.安装?.进行中 ? '正在装…' : '装依赖（第一次几分钟）',
                ),
                h('span', { style: S.dim }, '会用系统里的 Python 建一个独立环境，不动你别的环境。'),
              ),
              FieldRow({
                label: '解释器（可选）',
                children: h('input', {
                  style: { ...S.input, width: 380, maxWidth: '100%' },
                  value: 配置.解释器 || '',
                  placeholder: '留空 = 自动找；或填一个已装好 wechatauto 的 python.exe',
                  onChange: (e) => 改配置({ 解释器: e.target.value }),
                }),
              }),
              h('div', { style: S.hint }, '实际在用的：' + (桥.python || '（还没有）')),
              桥.安装?.进行中 || 桥.安装?.日志?.length
                ? h(
                    'div',
                    { style: { marginTop: 8 } },
                    h('div', { style: { ...S.dim, marginBottom: 4 } }, '进度：' + (桥.安装?.步骤 || '')),
                    h('div', { style: S.pre }, (桥.安装?.日志 || []).join('\n') || '（还没输出）'),
                  )
                : null,
              桥.安装?.失败 ? h('div', { style: { ...S.bad, marginTop: 6 } }, '失败：' + 桥.安装.失败) : null,
            ),
          }),

          // 4. 窗口护航与底层参数（默认折叠）
          CollapsibleCard({
            title: '窗口护航与底层参数',
            statusNode: h(
              'span',
              { style: S.dim },
              Number(配置.长轮询秒) === 0
                ? '窗口/副屏设置 · 长轮询关闭（立即返回）'
                : `窗口/副屏设置 · 长轮询 ${Number(配置.长轮询秒) || 20} 秒`,
            ),
            open: 展窗口底层,
            onToggle: () => 设展窗口底层(!展窗口底层),
            children: h(
              'div',
              null,
              SwitchRow({
                label: '优先独立子窗',
                checked: 配置.优先独立子窗 !== false,
                onChange: (v) => 改配置({ 优先独立子窗: v }),
                desc: '先直发微信独立聊天子窗口，免切会话；按 chatId 精准匹配',
              }),
              SwitchRow({
                label: '启动时自动弹出独立子窗',
                checked: 配置.启动自动弹子窗 !== false,
                onChange: (v) => 改配置({ 启动自动弹子窗: v }),
                desc: '桥接启动或微信重启后，趁空闲自动把已绑定聊天弹为独立子窗并泊进副屏（主人手动关窗不强行重开）',
              }),
              SwitchRow({
                label: '主窗最小化时也自动弹子窗',
                checked: 配置.最小化自动弹子窗 !== false,
                onChange: (v) => 改配置({ 最小化自动弹子窗: v }),
                desc: '主窗最小化在任务栏时，空闲时仍按安全策略自动弹缺失的独立子窗（手动操作不受限）',
              }),
              SwitchRow({
                label: '主窗收在托盘时也自动弹子窗',
                checked: 配置.托盘隐藏自动弹子窗 !== false,
                onChange: (v) => 改配置({ 托盘隐藏自动弹子窗: v }),
                desc: '主窗收在托盘时，空闲时仍按安全策略自动弹缺失的独立子窗（手动操作不受限）',
              }),
              SwitchRow({
                label: '副屏常驻（防 UIA 假死）',
                checked: 配置.副屏常驻 !== false,
                onChange: (v) => 改配置({ 副屏常驻: v }),
                desc: '发完沉底常驻副屏，不最小化回托盘（配合 UIA 保活）',
              }),
              SwitchRow({
                label: '用户活跃避让（不抢鼠标）',
                checked: 配置.用户活跃避让 !== false,
                onChange: (v) => 改配置({ 用户活跃避让: v }),
                desc: '检测到主人正在动鼠标 / 打字时，先礼貌避让再发（独立子窗纯文字走纯后台零打扰免避让）',
              }),
              SwitchRow({
                label: '全屏游戏护航',
                checked: 配置.全屏护航 !== false,
                onChange: (v) => 改配置({ 全屏护航: v }),
                desc: '检测到前台在跑全屏游戏/应用时，只放行零抢焦点的独立子窗纯文字，暂缓发图与切主窗',
              }),
              h('div', { style: S.divider }),
              FieldRow({
                label: '长轮询秒',
                children: h('input', 整数框属性('长轮询秒', 20, 0, 25, { width: 80 })),
                desc: '秒；没消息时桥接最多挂这么久（0 = 立即返回，最大 25）',
              }),
              FieldRow({
                label: '主窗隐藏时等待空闲毫秒',
                children: h('input', 整数框属性('隐藏主窗弹子窗空闲毫秒', 8000, 1000, 60000, { width: 100 })),
                desc: '主窗最小化/收在托盘时，等待用户空闲这么久再自动弹子窗（1000~60000 毫秒）',
              }),
              SwitchRow({
                label: '异常桌面通知',
                checked: 配置.异常桌面通知 !== false,
                onChange: (v) => 改配置({ 异常桌面通知: v }),
                desc: '桥接异常 / UIA 熔断时发桌面提醒；嫌吵可以关',
              }),
              FieldRow({
                label: '接口令牌',
                children: h(
                  'div',
                  { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                  h('input', {
                    style: { ...S.input, width: 220 },
                    type: 'password',
                    value: 令牌新值,
                    placeholder: 令牌清空请求
                      ? '保存后将清空令牌'
                      : (配置.令牌 ? '已设置（留空表示不修改）' : '留空 = 不校验（只建议本机）'),
                    onChange: (e) => {
                      const v = String((e && e.target && e.target.value) || '')
                      const 此前为空且无清空请求 = !令牌新值 && !令牌清空请求
                      设令牌新值(v)
                      设令牌清空请求(false)
                      if (!v.trim()) {
                        if (!此前为空且无清空请求 && !非令牌脏ref.current) 设脏2(false)
                        return
                      }
                      设脏2(true)
                    },
                  }),
                  配置.令牌 && !令牌清空请求
                    ? h(
                        'button',
                        {
                          type: 'button',
                          style: S.btn(false, true),
                          onClick: () => {
                            设令牌新值('')
                            设令牌清空请求(true)
                            设脏2(true)
                          },
                        },
                        '清空令牌',
                      )
                    : null,
                ),
                desc: '桥接与宿主 HTTP 通信校验令牌',
              }),
            ),
          }),

          // 5. 配置脱敏导出 / 安全导入
          CollapsibleCard({
            title: '配置脱敏导出 / 安全导入',
            open: 展导入导出,
            onToggle: () => 设展导入导出(!展导入导出),
            statusNode: h('span', { style: S.dim }, '自动剥离密钥、主人身份与绑定，安全分享或迁移策略'),
            children: h(
              'div',
              null,
              h(
                'div',
                { style: S.row },
                h('button', { style: S.btn(true, true), disabled: 忙, onClick: 导出脱敏配置 }, '生成并复制脱敏配置'),
                h('span', { style: S.dim }, '只包含开关、节奏与多模态策略，绝不包含任何密钥、wxid 或群名'),
              ),
              导出文本
                ? h('textarea', {
                    style: { ...S.input, width: '100%', height: 110, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 11.5, marginBottom: 8 },
                    readOnly: true,
                    value: 导出文本,
                  })
                : null,
              h('div', { style: S.subH }, '导入脱敏配置 JSON（仅覆写安全策略，本地密钥/主人/绑定保持不动）'),
              h('textarea', {
                style: { ...S.input, width: '100%', height: 90, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 11.5 },
                placeholder: '把别人分享或之前导出的脱敏配置 JSON 粘到这里…',
                value: 导入文本,
                onChange: (e) => 设导入文本(e.target.value),
              }),
              h(
                'div',
                { style: { marginTop: 6 } },
                h('button', { style: S.btn(false, true), disabled: 忙 || !导入文本.trim(), onClick: 导入脱敏配置 }, '安全导入并立即生效'),
              ),
            ),
          }),

          // 6. 关于与检查更新
          h(
            'div',
            { style: { ...S.card, lineHeight: 1.7 } },
            h('div', { style: { fontSize: 13.5, fontWeight: 700 } }, '关于 · 通到微信 v' + (态.版本 || '?')),
            h(
              'div',
              { style: { ...S.dim, marginTop: 6, marginBottom: 10 } },
              '把 DSH 里的 AI 伙伴和微信打通：读微信本地库收消息、UI 自动化发消息，支持收图看表情包、群聊上下文与日记、主人权限、群回复频率。不注入、不 hook、不改微信。',
            ),
            h(
              'div',
              { style: { ...S.row, marginTop: 4 } },
              h('button', { style: S.btn(true, true), disabled: 查中, onClick: 查更新 }, 查中 ? '查着…' : '检查更新'),
              h(
                'a',
                {
                  href: 'https://github.com/jidesann-source/dsh-wechat-bridge-enhanced',
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { color: 'var(--dsw-alias-state-business-primary)', fontSize: 12.5 },
                },
                '⭐ GitHub 增强发行仓',
              ),
              h(
                'a',
                {
                  href: 'https://github.com/thawline/dsh-wechat-bridge',
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { color: 'var(--dsw-alias-state-business-primary)', fontSize: 12.5, opacity: 0.8 },
                },
                '上游原仓',
              ),
              h(
                'a',
                {
                  href: 'https://space.bilibili.com/490199152',
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { color: 'var(--dsw-alias-state-business-primary)', fontSize: 12.5 },
                },
                '📺 B 站：「繼德」',
              ),
            ),
            更新
              ? h(
                  'div',
                  { style: { ...S.dim, marginTop: 6 } },
                  更新.ok
                    ? 更新.有更新
                      ? '有新版本：v' + 更新.最新 + '（你现在 v' + 更新.当前 + '）。请前往 GitHub 增强发行仓下载最新 Release 或更新包，再重启 DSH。'
                      : '已经是最新版本：v' + 更新.当前
                    : '没查成：' + (更新.说 || ''),
                )
              : null,
            h(
              'div',
              { style: { ...S.dim, marginTop: 10, fontSize: 11.5 } },
              '致谢：Python 那半的思路来自 wechatauto-replica；界面与宿主这半是为 DSH 重写的。',
            ),
          ),
        )
      }
      // ============================================================
      // 顶部吸顶栏（状态 + 快捷启停 + 全局保存 + 4 一级页签 + 右上角运维入口）
      // ============================================================
      const 顶部栏 = () => {
        const 页签定义 = [
          { id: 'overview', label: '总览与会话', dot: 概览有告警 ? '#c0392b' : null },
          {
            id: 'group',
            label: '群管与人设',
            badge: 绑定.length ? String(绑定.length) : (人设们.length ? String(人设们.length) : null),
          },
          { id: 'media', label: '能力与素材' },
          { id: 'memory', label: '记忆与档案', badge: 人物卡数 ? String(人物卡数) : null },
        ]
        return h(
          'div',
          { style: S.stickyHeader },
          // 第 1 行：身份 + 桥接状态 + 快捷启停 + 全局保存
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 15, fontWeight: 700 } }, '通到微信'),
            h('span', { style: S.dim }, 'v' + (态.版本 || '?')),
            h('span', { style: S.dim }, 'DSH ' + (态.DSH地址 || '?')),
            h(
              'span',
              { style: S.statusPill(!!桥.运行中) },
              h('span', { style: S.dot(桥.运行中 ? '#27ae60' : '#9aa0a6') }),
              桥.运行中 ? `桥接在跑 · ${桥.运行秒 || 0}s` : '桥接未跑',
            ),
            h(
              'div',
              { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              桥.运行中
                ? h('button', { style: S.btn(false, true), disabled: 忙, onClick: 停 }, '停止桥接')
                : h(
                    'button',
                    {
                      style: S.btn(false, true),
                      disabled: 忙 || !桥.python,
                      title: 桥.python ? '启动微信桥接进程' : '请先在「运维与诊断」装依赖或指定解释器',
                      onClick: 起,
                    },
                    '启动桥接',
                  ),
              脏 ? h('span', { style: S.dirtyPill }, '● 有未保存改动') : null,
              脏
                ? h('button', { style: S.btn(false, true), disabled: 忙, onClick: 放弃改动 }, '放弃')
                : null,
              h(
                'button',
                { style: S.btn(脏, true), disabled: 忙 || !脏, onClick: 存 },
                忙 ? '处理中…' : 脏 ? '保存设置' : '已保存',
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: S.btn(看运维, true),
                  title: '运维与诊断：日志、依赖、窗口护航',
                  onClick: () => 设看运维(!看运维),
                },
                运维有告警 ? h('span', { style: S.dot('#f39c12') }) : null,
                '⚙ 运维/日志',
              ),
            ),
          ),
          // 反馈条（按需出现）
          说
            ? h(
                'div',
                { style: S.toast },
                h('span', null, 说),
                h('button', { style: S.tagX, title: '关闭提示', onClick: () => 设说('') }, '×'),
              )
            : null,
          // 第 2 行：4 个一级分页
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 } },
            页签定义.map((t) =>
              h(
                'button',
                {
                  key: t.id,
                  type: 'button',
                  style: S.tabBtn(!看运维 && 页签 === t.id),
                  onClick: () => 设页签(t.id),
                },
                t.dot ? h('span', { style: S.dot(t.dot) }) : null,
                t.label,
                t.badge ? h('span', { style: S.badge }, t.badge) : null,
              ),
            ),
          ),
        )
      }

      return h(
        'div',
        { style: S.wrap },
        顶部栏(),
        h(
          'div',
          { style: S.body },
          看运维
            ? 运维与诊断页()
            : 页签 === 'overview'
              ? 总览与会话页()
              : 页签 === 'group'
                ? 群管与人设页()
                : 页签 === 'media'
                  ? 能力与素材页()
                  : 记忆与档案页(),
        ),
      )
    }

    function apply(ctx) {
      const slots = ctx.get('slots')
      if (slots === undefined) return
      slots.inject('settings.section', () =>
        slots.register(
          { name: 'settings.section', id: 'wechat-bridge', order: 55, label: () => '通到微信' },
          Section,
        ),
      )
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
