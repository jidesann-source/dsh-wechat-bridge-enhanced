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
