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
