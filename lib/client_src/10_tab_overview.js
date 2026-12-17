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
                const acp = 反重.acp && typeof 反重.acp === 'object' ? 反重.acp : null
                const 活数 = (x) => {
                  const v = x.activeSessions ?? x.活跃会话数 ?? x.sessions
                  if (Array.isArray(v)) return v.length
                  const n = Number(v)
                  return Number.isFinite(n) ? n : 0
                }
                const 在跑 = (x) => Boolean(x.running ?? x.运行中 ?? x.alive)
                const 群W = acp ? (acp.group || acp.群聊 || acp.sandbox || {}) : {}
                const 主W = acp ? (acp.owner || acp.主人 || acp.master || {}) : {}
                const acp文 = acp && acp.enabled !== false
                  ? ` · ACP 群${在跑(群W) ? '●' : '○'}${活数(群W)}/主${在跑(主W) ? '●' : '○'}${活数(主W)}`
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
            (膨胀会话.length > 0 || 桥.运行中)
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
                  膨胀会话.map((x, idx) => {
                    const 聊名 = String(x.聊天 || '').trim()
                    const 展名 = 聊名 || String(x.标题 || x.会话 || '').trim()
                    if (!聊名) return null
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
                                      width: `${Math.max(2, Math.min(100, (v.tokens / 最大日Token) * 100))}%`,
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
