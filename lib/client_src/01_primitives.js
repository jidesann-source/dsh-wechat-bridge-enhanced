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

