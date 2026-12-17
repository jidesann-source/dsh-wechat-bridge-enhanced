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
