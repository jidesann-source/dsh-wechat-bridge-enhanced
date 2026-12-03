// DSH「通到微信」· 网页半边
//
// 在 **DSH 设置** 左侧栏加一项「通到微信」：
//   装依赖 → 启动桥接 → 选会话 → 开关 → 试一下。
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
    const get = (p) => fetch(B + p, { cache: 'no-store' }).then((r) => r.json()).catch(() => null)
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
        if (!r.ok) return { ok: false, 说: '请求超时或宿主无响应' }
        return await r.json()
      } catch (error) {
        return { ok: false, 说: '请求超时或宿主无响应' }
      } finally {
        clearTimeout(定时)
      }
    }

    const h = React.createElement

    const S = {
      wrap: {
        padding: '12px 14px 24px',
        fontSize: 13,
        lineHeight: 1.7,
        background: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,.92))',
        border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08))',
        borderRadius: 12,
      },
      h: { fontSize: 14, fontWeight: 600, margin: '18px 0 8px' },
      dim: { opacity: 0.62, fontSize: 12 },
      card: {
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
        borderRadius: 8,
        padding: '10px 12px',
        marginBottom: 10,
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      row: { display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' },
      lab: { minWidth: 170, fontSize: 12.5 },
      input: {
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 6,
        padding: '4px 8px',
        background: 'transparent',
        color: 'inherit',
        fontSize: 12.5,
        boxSizing: 'border-box',
      },
      hint: { opacity: 0.6, fontSize: 11.5, marginTop: 2 },
      ok: { color: 'var(--dsw-alias-state-business-primary)', fontSize: 12 },
      bad: { color: '#c0392b', fontSize: 12, fontWeight: 600 },
      pre: {
        whiteSpace: 'pre-wrap',
        fontSize: 11.5,
        lineHeight: 1.5,
        maxHeight: 220,
        overflow: 'auto',
        background: 'rgba(127,127,127,.08)',
        borderRadius: 6,
        padding: '8px 10px',
        fontFamily: 'ui-monospace, Consolas, monospace',
      },
      btn: (primary) => ({
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 6,
        padding: '5px 12px',
        background: primary ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
        color: primary ? '#fff' : 'inherit',
        cursor: 'pointer',
        fontSize: 12.5,
      }),
      tag: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 12,
        padding: '1px 4px 1px 8px',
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
    }

    const 开关 = (值, 改) =>
      h('input', { type: 'checkbox', checked: !!值, onChange: (e) => 改(e.target.checked) })

    // 会话 id 有的带 session- 前缀、有的不带，比的时候统一剥掉
    const 键 = (id) => String(id == null ? '' : id).trim().replace(/^session-/, '')

    function Section() {
      const [态, 设态] = React.useState(null)
      const [脏, 设脏] = React.useState(false)
      const [说, 设说] = React.useState('')
      const [忙, 设忙] = React.useState(false)
      const [新屏蔽, 设新屏蔽] = React.useState('')
      const [新黑群, 设新黑群] = React.useState('')
      const [新黑人, 设新黑人] = React.useState('')
      const [视图, 设视图] = React.useState('设置')
      const [更新, 设更新] = React.useState(null)
      const [查中, 设查中] = React.useState(false)
      const [编辑卡, 设编辑卡] = React.useState(null)
      const [展卡, 设展卡] = React.useState(true)
      const [新聊天外号, 设新聊天外号] = React.useState('')
      const [新聊天真名, 设新聊天真名] = React.useState('')
      const [展聊天外号, 设展聊天外号] = React.useState(true)
      const [大事件, 设大事件] = React.useState(null)
      const [大事件忙, 设大事件忙] = React.useState(false)
      const [大事件说, 设大事件说] = React.useState('')
      const [大事件强制, 设大事件强制] = React.useState(false)
      const [体检说, 设体检说] = React.useState('')
      const [体检忙, 设体检忙] = React.useState(false)
      const [触发词草稿, 设触发词草稿] = React.useState(null)
      // 轮询是异步的：脏这个 state 到回调里可能还是旧值，所以拿 ref 兜一份
      const 脏ref = React.useRef(false)
      const 设脏2 = (v) => {
        脏ref.current = !!v
        设脏(!!v)
      }

      const 拉 = React.useCallback(async () => {
        const d = await get('/state')
        if (!d || !d.ok) return
        // 手上有没保存的改动时，只更新状态（桥接/日志/会话清单），**别拿服务器那份配置盖掉**。
        // 以前就是这里每 4 秒盖一次：刚加的绑定行、刚打的聊天名、刚敲进屏蔽框的字，全被冲掉，
        // 于是「单独绑定根本用不了」「不回谁加不进去」。
        设态((旧) => (旧 && 脏ref.current ? { ...d, 配置: 旧.配置 } : d))
      }, [])

      React.useEffect(() => {
        拉()
        const t = setInterval(拉, 4000)
        return () => clearInterval(t)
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
        if (视图 === '大事件') void 拉大事件()
      }, [视图, 拉大事件])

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

      const 删除大事件日期 = async (group, date) => {
        try {
          if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm(`确定删除「${group}」${date} 的大事件记忆？`)) return
          }
        } catch (error) {}
        设大事件忙(true)
        try {
          const r = await post('/digests', { action: 'delete_date', group, date }, 30000)
          设大事件说((r && r.说) || (r && r.ok ? '已删除' : '删除失败'))
          if (r && r.groups) 设大事件(r)
          else await 拉大事件()
        } finally {
          设大事件忙(false)
        }
      }

      const 改配置 = (补) => {
        设态((旧) => (旧 ? { ...旧, 配置: { ...旧.配置, ...补 } } : 旧))
        设脏2(true)
      }

      const 生成Agents = async () => {
        设体检忙(true)
        try {
          const r = await post('/ensure-agents', {}, 20000)
          设体检说((r && r.说) || (r && r.ok ? '已写入 AGENTS.md 模板' : '写入失败'))
          if (r && r.ok) void 拉()
        } finally {
          设体检忙(false)
        }
      }

      const 存 = async () => {
        const 绑 = 态.配置.绑定 || []
        // 只填了半边（聊天名没填 / 会话没选）的行会被服务端丢掉 —— 先拦住，别无声消失
        const 缺 = 绑
          .map((b, i) => ({ i: i + 1, 空: !String(b.聊天 || '').trim() || !String(b.会话 || '').trim() }))
          .filter((x) => x.空)
        if (缺.length) {
          设说(`第 ${缺.map((x) => x.i).join('、')} 行还缺聊天名 / 会话 —— 补上再存，或者点「删」去掉这一行`)
          return
        }
        设忙(true)
        try {
          const r = await post('/save', 态.配置)
          if (r && r.ok) {
            设态(r)
            设脏2(false)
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
        try {
          const r = await post('/bridge/install')
          设说((r && r.说) || '')
        } finally {
          设忙(false)
        }
        void 拉()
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
        void 拉()
      }

      const 停 = async () => {
        设忙(true)
        try {
          // 点停之前先把脏配置落盘：保证用户刚勾掉的「下线自动告别」立刻生效。
          // 保存失败就保留脏状态并取消停止 —— 绝不带着旧配置强停、误发告别。
          if (脏ref.current && 态 && 态.配置) {
            const s = await post('/save', 态.配置)
            if (!s || !s.ok) {
              设说('保存失败，已取消停止：' + ((s && s.说) || '未知'))
              return
            }
            设态(s)
            设脏2(false)
          }
          const r = await post('/bridge/stop')
          设说((r && r.说) || '')
        } finally {
          设忙(false)
        }
        void 拉()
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

      if (!态) return h('div', { style: S.wrap }, '读取中…')

      const 配置 = 态.配置 || {}
      const 桥 = 态.桥接 || {}
      const 会话们 = 态.活着的会话 || []
      const 绑定 = 配置.绑定 || []
      const 屏蔽 = 配置.屏蔽 || []
      const 健康 = 态.健康 || {}

      // ---------- #5 健康仪表盘：红 / 绿 / 灰三色灯 ----------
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
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: 灯色(值),
                display: 'inline-block',
                flex: '0 0 auto',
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
          提示 ? h('div', { style: { ...S.hint, marginLeft: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, 提示) : null,
        )

      const 子窗们 = Array.isArray(健康.独立子窗) ? 健康.独立子窗 : []
      const 膨胀会话 = Array.isArray(健康.膨胀会话) ? 健康.膨胀会话 : []
      const 拦截们 = Array.isArray(健康.最近拦截) ? 健康.最近拦截 : []
      const 熔断秒 = Number(健康.熔断秒) || 0
      const 队列积压 = Number(健康.队列积压 != null ? 健康.队列积压 : 态.待发队列) || 0
      const 缓存条数 = Number(健康.看图缓存条数) || 0
      const 缓存上限 = Number(配置.看图缓存上限) || 500
      const 人物卡数 = Number(健康.人物卡数量) || 0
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

      const 健康卡片 = () =>
        h(
          'div',
          { style: { ...S.card, marginTop: 14, padding: '12px 14px' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 14, fontWeight: 700 } }, '健康仪表盘'),
            h(
              'span',
              { style: 桥.运行中 ? S.ok : S.dim },
              桥.运行中 ? '● 桥接在跑' : '○ 桥接没跑',
            ),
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
              膨胀会话.length
                ? 膨胀会话.slice(0, 2).map((x) => x.标题 || x.会话).join('、')
                : '',
            ),
            健康项(
              '桌面通知',
              配置.异常桌面通知 !== false ? true : null,
              配置.异常桌面通知 !== false ? '已开' : '已关',
              '异常 / 熔断 / API 报错时提醒',
            ),
            健康.最近报错
              ? 健康项(
                  '模型接口',
                  false,
                  健康.最近报错.title || '调用报错',
                  `${健康.最近报错.chat || ''}：${String(健康.最近报错.detail || '').slice(0, 50)}`,
                )
              : null,
          ),
          h('div', { style: { ...S.hint, marginTop: 8, paddingTop: 7, borderTop: '1px dashed var(--dsw-alias-border-l1, rgba(0,0,0,.08))' } },
            '最近拦截：' + 拦截文字),
        )

      // ---------- 新手上手 & 能力体检 ----------
      const 体检灯色 = (状态) =>
        状态 === 'ok' ? '#27ae60' : 状态 === 'warn' ? '#f39c12' : '#c0392b'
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
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: 体检灯色(项.status),
                display: 'inline-block',
                flex: '0 0 auto',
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
          h('div', { style: { fontSize: 12, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, 项.summary || ''),
          项.hint ? h('div', { style: { ...S.hint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, 项.hint) : null,
        )

      const 能力体检卡片 = () => {
        const 体检 = 态.能力体检 && typeof 态.能力体检 === 'object' ? 态.能力体检 : {}
        const 项们 = Array.isArray(体检.items) ? 体检.items : []
        const 就绪 = Number(体检.readyCount) || 0
        const 总数 = Number(体检.totalCount) || 项们.length
        const 缺Agents = 体检.hasAgentsMd != null
          ? 体检.hasAgentsMd !== true
          : 项们.some((x) => x && x.key === 'agents' && x.status !== 'ok')
        return h(
          'div',
          { style: { ...S.card, marginTop: 12, padding: '12px 14px' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 14, fontWeight: 700 } }, '新手上手 & 能力体检'),
            h(
              'span',
              { style: 就绪 >= 总数 && 总数 > 0 ? S.ok : S.dim },
              `${就绪} / ${总数} 项就绪`,
            ),
            h('span', { style: { ...S.dim, marginLeft: 'auto' } }, 体检.wsTitle ? `工作区：${体检.wsTitle}` : '还没找到微信工作区'),
          ),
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
            项们.map(体检项),
          ),
          缺Agents && 体检.canCreateAgents
            ? h(
                'div',
                { style: { ...S.row, marginTop: 10 } },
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
        )
      }

      // 「不回谁」：一条一条加、点 × 放出来。以前是个整块 textarea，
      // 打字打到一半就被轮询冲掉，所以怎么都加不进去。
      const 加屏蔽 = () => {
        const 名 = 新屏蔽.trim()
        if (!名) return
        设新屏蔽('')
        if (屏蔽.includes(名)) return
        改配置({ 屏蔽: 屏蔽.concat([名]) })
      }
      const 删屏蔽 = (名) => 改配置({ 屏蔽: 屏蔽.filter((x) => x !== 名) })

      // ---------- 黑名单（人 + 群）：只记不接，点了立即生效 ----------
      // 跟「屏蔽」的区别：屏蔽是整个会话不读不记；黑名单只挡这个人的话，
      // 日记照写，而且不进上下文、不叫醒。2026-11-29
      const 黑名单 = 配置.黑名单 || {}
      const 群候选 = (态.最近聊天 || []).filter((x) => String(x.类型 || '').includes('群'))
      const 群条 = 群候选.find((x) => x.名 === 新黑群)
      const 人候选 = (群条 && Array.isArray(群条.成员) ? 群条.成员 : []).slice()

      const 存黑名单 = async (表) => {
        设忙(true)
        try {
          const r = await post('/save', { ...(态.配置 || {}), 黑名单: 表 })
          if (r && r.ok) {
            设态(r)
            设脏2(false)
            设说('黑名单已写入 —— 桥接 30 秒内认')
          } else {
            设说('保存失败：' + ((r && r.说) || '未知'))
          }
        } finally {
          设忙(false)
        }
      }

      const 加黑名单 = () => {
        const 群 = String(新黑群 || '').trim()
        const 人 = String(新黑人 || '').trim()
        if (!群 || !人) return
        const 旧 = Array.isArray(黑名单[群]) ? 黑名单[群] : []
        if (旧.includes(人)) return
        const 新表 = { ...黑名单, [群]: 旧.concat([人]) }
        设新黑人('')
        存黑名单(新表)
      }

      const 删黑名单 = (群, 人) => {
        const 旧 = Array.isArray(黑名单[群]) ? 黑名单[群] : []
        const 剩 = 旧.filter((x) => x !== 人)
        const 新表 = { ...黑名单 }
        if (剩.length) 新表[群] = 剩
        else delete 新表[群]
        存黑名单(新表)
      }

      const 会话下拉 = (值, 改, 允许空) => {
        const 中 = 会话们.find((x) => 键(x.id) === 键(值))
        return h(
          'select',
          {
            style: { ...S.input, minWidth: 280 },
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

      const 页签样式 = (开) => ({
        ...S.btn(false),
        fontSize: 12.5,
        opacity: 开 ? 1 : 0.6,
        borderColor: 开 ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)',
        fontWeight: 开 ? 600 : 400,
      })

      const 查更新 = async () => {
        设查中(true)
        const d = await get('/check-update')
        设更新(d || { ok: false, 说: '没拿到结果' })
        设查中(false)
      }

      const 关于内容 = () =>
        h(
          'div',
          { style: { ...S.card, marginTop: 12, lineHeight: 1.7 } },
          h('div', { style: { fontSize: 14, fontWeight: 700 } }, '通到微信 · v' + (态.版本 || '?')),
          h(
            'div',
            { style: { ...S.dim, marginTop: 6, marginBottom: 10 } },
            '把 DSH 里的 AI 伙伴和微信打通：读微信本地库收消息、UI 自动化发消息，支持收图看表情包、群聊上下文与日记、主人权限、群回复频率。不注入、不 hook、不改微信。',
          ),
          h(
            'div',
            { style: { ...S.row, marginTop: 4 } },
            h('button', { style: S.btn(true), disabled: 查中, onClick: 查更新 }, 查中 ? '查着…' : '检查更新'),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 12 } },
            h(
              'a',
              {
                href: 'https://github.com/thawline/dsh-wechat-bridge',
                target: '_blank',
                rel: 'noreferrer',
                style: { color: 'var(--dsw-alias-state-business-primary)', fontSize: 12.5 },
              },
              '⭐ 去 GitHub 点个 Star',
            ),
            h(
              'a',
              {
                href: 'https://space.bilibili.com/366416862',
                target: '_blank',
                rel: 'noreferrer',
                style: { color: 'var(--dsw-alias-state-business-primary)', fontSize: 12.5 },
              },
              '📺 B 站：关注「你若化成冰」',
            ),
          ),
          更新
            ? h(
                'div',
                { style: { ...S.dim, marginTop: 8 } },
                更新.ok
                  ? 更新.有更新
                    ? '有新版本：v' + 更新.最新 + '（你现在 v' + 更新.当前 + '）。更新方式：在 profile 目录跑一次 pnpm add github:thawline/dsh-wechat-bridge，再重启 DSH。'
                    : '已经是最新版本：v' + 更新.当前
                  : '没查成：' + (更新.说 || ''),
              )
            : null,
          h(
            'div',
            { style: { ...S.dim, marginTop: 14, fontSize: 11.5, lineHeight: 1.7 } },
            '致谢：Python 那半的思路来自 wechatauto-replica；界面与宿主这半是为 DSH 重写的。',
          ),
        )

      const 大事件内容 = () => {
        const 数据 = 大事件 && typeof 大事件 === 'object' ? 大事件 : {}
        const 状态 = 数据.state && typeof 数据.state === 'object' ? 数据.state : {}
        const 群们 = Array.isArray(数据.groups) ? 数据.groups : []
        const 最后 = Number(状态.lastRunAt)
          ? new Date(Number(状态.lastRunAt)).toLocaleString('zh-CN', { hour12: false })
          : '还没跑过'
        return h(
          'div',
          { style: { marginTop: 12 } },
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 13.5, fontWeight: 600 } }, '群聊大事件记忆'),
              h('span', { style: S.dim }, `上次运行：${最后}${状态.lastSource ? `（${状态.lastSource}）` : ''}`),
              状态.lastError ? h('span', { style: S.bad }, `最近错误：${状态.lastError}`) : null,
            ),
            h(
              'div',
              { style: { ...S.dim, marginTop: 4 } },
              '每天把群日记提炼成 3~6 条精华，按群写入 memory/groups；历史残句会自动清理。'
                + '手动整理只写本地记忆，绝不私聊发微信。',
            ),
            h(
              'div',
              { style: { ...S.row, marginTop: 8, marginBottom: 0 } },
              h(
                'button',
                { style: S.btn(true), disabled: 大事件忙, onClick: () => 整理大事件() },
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
              h('button', { style: S.btn(false), disabled: 大事件忙, onClick: 刷新大事件 }, '刷新'),
              大事件说 ? h('span', { style: S.dim }, 大事件说) : null,
            ),
          ),
          群们.length === 0
            ? h('div', { style: { ...S.card, marginTop: 10 } }, h('span', { style: S.dim }, '还没有群聊大事件记忆；等日记积累后到点自动整理，或点上面的「立即整理」。'))
            : 群们.map((g) => {
                const 段们 = (Array.isArray(g.sections) ? [...g.sections] : []).sort((a, b) => String(b.date).localeCompare(String(a.date)))
                const 更新时间 = Number(g.updatedAt)
                  ? new Date(Number(g.updatedAt)).toLocaleString('zh-CN', { hour12: false })
                  : ''
                return h(
                  'div',
                  { key: g.name, style: { ...S.card, marginTop: 10 } },
                  h(
                    'div',
                    { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: 13.5, fontWeight: 600 } }, g.name),
                    更新时间 ? h('span', { style: S.dim }, `更新于 ${更新时间}`) : null,
                  ),
                  段们.length === 0
                    ? h('div', { style: { ...S.dim, marginTop: 6 } }, '暂无有效要点')
                    : 段们.map((段) =>
                        h(
                          'div',
                          { key: g.name + ':' + 段.date, style: { marginTop: 8, paddingTop: 6, borderTop: '1px dashed var(--dsw-alias-border-l2)' } },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                            h('strong', { style: { fontSize: 12.5 } }, 段.date),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false), padding: '1px 7px', fontSize: 11.5 },
                                disabled: 大事件忙,
                                onClick: () => 整理大事件({ force: true, days: 7, date: 段.date, group: g.name }),
                              },
                              '重整当天',
                            ),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false), padding: '1px 7px', fontSize: 11.5, opacity: 0.8 },
                                disabled: 大事件忙,
                                onClick: () => 删除大事件日期(g.name, 段.date),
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

      return h(
        'div',
        { style: S.wrap },

        // ---------- 顶部 ----------
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 15, fontWeight: 700 } }, '通到微信'),
          h('span', { style: S.dim }, 'v' + (态.版本 || '?')),
          h('span', { style: S.dim }, 'DSH ' + (态.DSH地址 || '?')),
          h('span', { style: 桥.运行中 ? S.ok : S.dim }, 桥.运行中 ? '● 桥接在跑（' + (桥.运行秒 || 0) + ' 秒）' : '○ 桥接没跑'),
        ),
        h(
          'div',
          { style: { ...S.dim, marginTop: 4 } },
          '读微信本地库收消息、UI 自动化发消息。不注入、不 hook、不改微信。',
        ),

        // ---------- #5 顶部健康仪表盘 ----------
        健康卡片(),

        // ---------- 新手上手 & 能力体检 ----------
        能力体检卡片(),

        // ---------- 页签 ----------
        h(
          'div',
          { style: { display: 'flex', gap: 6, marginTop: 14 } },
          h('button', { style: 页签样式(视图 === '设置'), onClick: () => 设视图('设置') }, '设置'),
          h('button', { style: 页签样式(视图 === '关于'), onClick: () => 设视图('关于') }, '关于'),
          h('button', { style: 页签样式(视图 === '大事件'), onClick: () => 设视图('大事件') }, '大事件记忆'),
        ),

        视图 === '关于'
          ? 关于内容()
          : 视图 === '大事件'
            ? 大事件内容()
            : h('div', { style: { display: 'contents' } },

        // ---------- 一、依赖 ----------
        h('div', { style: S.h }, '一、装依赖'),
        h(
          'div',
          { style: S.card },
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '虚拟环境'),
            h('span', { style: 桥.venv就绪 ? S.ok : S.dim }, 桥.venv就绪 ? '✓ 已建好' : '还没建（用现成解释器就不需要）'),
            h('span', { style: { ...S.dim, marginLeft: 8 } }, 桥.虚拟环境 || ''),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '微信自动化库'),
            h(
              'span',
              { style: 桥.python ? S.ok : S.dim },
              桥.依赖就绪 ? '✓ 已验证' : 桥.python ? '（会用现成的解释器）' : '（还没就绪）',
            ),
          ),
          h(
            'div',
            { style: S.row },
            h('button', { style: S.btn(true), disabled: 忙 || 桥.安装?.进行中, onClick: 装依赖 },
              桥.安装?.进行中 ? '正在装…' : '装依赖（第一次几分钟）'),
            h('span', { style: S.dim }, '会用系统里的 Python 建一个独立环境，不动你别的环境。'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '解释器（可选）'),
            h('input', {
              style: { ...S.input, width: 380 },
              value: 配置.解释器 || '',
              placeholder: '留空 = 自动找；或填一个已装好 wechatauto 的 python.exe',
              onChange: (e) => 改配置({ 解释器: e.target.value }),
            }),
          ),
          h('div', { style: S.hint }, '实际在用的：' + (桥.python || '（还没有）')),
          桥.安装?.进行中 || 桥.安装?.日志?.length
            ? h('div', null,
                h('div', { style: { ...S.dim, marginBottom: 4 } }, '进度：' + (桥.安装?.步骤 || '')),
                h('div', { style: S.pre }, (桥.安装?.日志 || []).join('\n') || '（还没输出）'))
            : null,
          桥.安装?.失败 ? h('div', { style: { ...S.bad, marginTop: 6 } }, '失败：' + 桥.安装.失败) : null,
        ),

        // ---------- 二、启动 ----------
        h('div', { style: S.h }, '二、启动桥接'),
        h(
          'div',
          { style: S.card },
          h(
            'div',
            { style: S.row },
            h('button', { style: S.btn(true), disabled: 忙 || 桥.运行中 || !桥.python, onClick: 起 }, '启动'),
            h('button', { style: S.btn(false), disabled: 忙 || !桥.运行中, onClick: 停 }, '停止'),
            h('span', { style: S.dim }, 桥.运行中 ? '日志会实时滚在下面' : 桥.python ? '可以启动了' : '先点「装依赖」，或者填一个能用的解释器'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '窗口定位'),
            配置.固定窗口 && typeof 配置.固定窗口 === 'object'
              ? h(
                  'span',
                  { style: S.ok },
                  '已固定 ' +
                    (配置.固定窗口.宽 || '?') + '×' + (配置.固定窗口.高 || '?') +
                    ' @ (' + (配置.固定窗口.左 ?? '?') + ', ' + (配置.固定窗口.上 ?? '?') + ')',
                )
              : h('span', { style: S.dim }, '没设（窗口会跟着上次的位置走；窄了切会话会失败）'),
            h('span', { style: S.dim }, '只读；要改就改配置文件里的「固定窗口」'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '优先独立子窗'),
            开关(配置.优先独立子窗 !== false, (v) => 改配置({ 优先独立子窗: v })),
            h('span', { style: S.dim }, '先直发微信独立聊天子窗口，免切会话；按 chatId 精准匹配'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '副屏常驻（防 UIA 假死）'),
            开关(配置.副屏常驻 !== false, (v) => 改配置({ 副屏常驻: v })),
            h('span', { style: S.dim }, '发完沉底常驻副屏，不最小化回托盘（配合 UIA 保活）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '用户活跃避让（不抢鼠标）'),
            开关(配置.用户活跃避让 !== false, (v) => 改配置({ 用户活跃避让: v })),
            h('span', { style: S.dim }, '检测到主人正在动鼠标 / 打字时，先礼貌避让再发（独立子窗纯文字走纯后台零打扰免避让）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '全屏游戏护航'),
            开关(配置.全屏护航 !== false, (v) => 改配置({ 全屏护航: v })),
            h('span', { style: S.dim }, '检测到前台在跑全屏游戏/应用时，只放行零抢焦点的独立子窗纯文字，暂缓发图与切主窗'),
          ),
          h(
            'div',
            { style: S.hint },
            '以上四个窗口开关默认都开，只有明确关掉才生效；改完点下面的「保存设置」。',
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '长轮询秒'),
            h('input', {
              style: { ...S.input, width: 80 },
              type: 'number',
              min: 0,
              max: 25,
              value: 配置.长轮询秒 == null ? 20 : 配置.长轮询秒,
              onChange: (e) => 改配置({ 长轮询秒: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '秒；没消息时桥接最多挂这么久（0 = 立即返回，最大 25）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '异常桌面通知'),
            开关(配置.异常桌面通知 !== false, (v) => 改配置({ 异常桌面通知: v })),
            h('span', { style: S.dim }, '桥接异常 / UIA 熔断时发桌面提醒；嫌吵可以关'),
          ),
          h('div', { style: S.pre }, (桥.进程日志 || []).join('\n') || '（还没输出）'),
        ),

        // ---------- 三、怎么接 ----------
        h('div', { style: S.h }, '三、接到哪间会话'),
        h(
          'div',
          { style: S.card },
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '总开关'),
            开关(配置.总开关, (v) => 改配置({ 总开关: v })),
            h('span', { style: S.dim }, '关着 = 一句都不发'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '试运行'),
            开关(配置.试运行, (v) => 改配置({ 试运行: v })),
            h('span', { style: S.dim }, '开着 = 只在日志里记「该发什么」，不真发'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '默认会话'),
            会话下拉(配置.默认会话, (v) => 改配置({ 默认会话: v }), true),
          ),
          h('div', { style: S.hint }, '微信里来的消息默认进这一间；没单独绑定的聊天都走它。'),

          h(
            'datalist',
            { id: 'wx-chat-names' },
            (态.最近聊天 || []).map((x, i) => h('option', { key: i, value: x.名 }, x.类型 || '')),
          ),

          h('div', { style: { ...S.h, marginTop: 12 } }, '单独绑定（可选）'),
          h('div', { style: S.hint },
            '一行 = 一个微信聊天 → 一间会话。左边填微信里显示的名字；下面的候选直接点，改过备注也认 wxid。'),
          绑定.map((b, i) => {
            const 好 = (态.绑定情况 || []).find((x) => x.聊天 === b.聊天)
            return h(
              'div',
              { key: i, style: { ...S.row, marginTop: 6, marginBottom: 0, alignItems: 'flex-start' } },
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
                  { style: 好 ? S.ok : S.hint },
                  好
                    ? `已接上：${好.会话标题 || String(b.会话).slice(-8)}${好.活着 ? '' : '（那间现在没开）'}`
                    : b.聊天 && b.会话
                      ? '还没保存 —— 点下面的「保存设置」'
                      : '还差聊天名 / 会话',
                ),
              ),
              h('span', { style: S.dim }, '→'),
              会话下拉(b.会话, (v) => {
                const 新 = 绑定.map((x, j) => (j === i ? { ...x, 会话: v } : x))
                改配置({ 绑定: 新 })
              }, false),
              h('button', {
                style: S.btn(false),
                onClick: () => 改配置({ 绑定: 绑定.filter((_, j) => j !== i) }),
              }, '删'),
            )
          }),
          h(
            'div',
            { style: { marginTop: 8, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', {
              style: S.btn(false),
              onClick: () => 改配置({ 绑定: 绑定.concat([{ 聊天: '', 会话: 配置.默认会话 || '' }]) }),
            }, '＋ 加一条绑定'),
            h('span', { style: S.dim }, '加完要点「保存设置」才生效'),
          ),
          (态.最近聊天 || []).length
            ? h(
                'div',
                { style: { marginTop: 10 } },
                h('div', { style: S.hint }, '最近来找过的（点一下绑到默认会话，✓ 的再点一下解绑）：'),
                h(
                  'div',
                  { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 } },
                  (态.最近聊天 || []).slice(0, 10).map((x) => {
                    const 已有 = 绑定.some((b) => b.聊天 === x.名)
                    return h(
                      'button',
                      {
                        key: x.名,
                        style: { ...S.btn(false), padding: '2px 8px', opacity: 已有 ? 0.55 : 1 },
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
            : h('div', { style: S.hint }, '（等桥接跑起来、有人来找过我之后，这里会列出这些名字，直接点就行）'),

          h(
            'div',
            { style: { ...S.row, marginTop: 14 } },
            h('span', { style: S.lab }, '接口令牌'),
            h('input', {
              style: { ...S.input, width: 240 },
              value: 配置.令牌 || '',
              placeholder: '留空 = 不校验（只建议本机）',
              onChange: (e) => 改配置({ 令牌: e.target.value }),
            }),
          ),

          h('div', { style: { ...S.h, marginTop: 18 } }, '看图（微信里的图片和表情包）'),
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '识图'),
              开关(配置.看图 !== false, (v) => 改配置({ 看图: v })),
              h('span', { style: S.dim }, '收到图片 / 表情包先让视觉模型看一遍，再把描述带进对话'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '视觉密钥'),
              h('input', {
                style: { ...S.input, width: 300 },
                type: 'password',
                value: 配置.视觉密钥 || '',
                placeholder: '推荐留空：用 DSH_WECHAT_VISION_API_KEY 环境变量（兼容 DEEPSEEK_API_KEY）',
                onChange: (e) => 改配置({ 视觉密钥: e.target.value }),
              }),
              h('span', { style: S.dim }, '明文不再推荐写进配置；环境变量 / Windows 用户变量会优先读取'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '视觉模型'),
              h('input', {
                style: { ...S.input, width: 200 },
                value: 配置.视觉模型 || 'deepseek-flash',
                onChange: (e) => 改配置({ 视觉模型: e.target.value }),
              }),
              h('span', { style: S.dim }, '默认 deepseek-flash，支持 GIF'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '备用视觉密钥（智谱）'),
              h('input', {
                style: { ...S.input, width: 300 },
                type: 'password',
                value: 配置.视觉备用密钥 || '',
                placeholder: '推荐留空：DSH_WECHAT_VISION_BACKUP_API_KEY / ZHIPU_API_KEY',
                onChange: (e) => 改配置({ 视觉备用密钥: e.target.value }),
              }),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '看图缓存上限'),
              h('input', {
                style: { ...S.input, width: 100 },
                type: 'number',
                min: 50,
                max: 5000,
                value: 配置.看图缓存上限 == null ? 500 : 配置.看图缓存上限,
                onChange: (e) => 改配置({ 看图缓存上限: Number(e.target.value) || 500 }),
              }),
              h('span', { style: S.dim }, '条；超了自动按时间清最旧的（启动 + 每小时）'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '自动清理天数'),
              h('input', {
                style: { ...S.input, width: 90 },
                type: 'number',
                min: 0,
                max: 90,
                value: 配置.自动清理天数 == null ? 60 : 配置.自动清理天数,
                onChange: (e) => 改配置({ 自动清理天数: Number(e.target.value) || 0 }),
              }),
              h('span', { style: S.dim }, '天没说话的人物卡自动清掉；0 = 不按天数清'),
            ),
            h(
              'div',
              { style: S.hint },
              '同一张图按内容哈希缓存，只花一次钱；没配密钥也不会挡消息，只是标一句「没看清」。',
            ),
          ),

          h('div', { style: { ...S.h, marginTop: 18 } }, '说话与表情'),
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '表情标记'),
              开关(配置.表情标记 !== false, (v) => 改配置({ 表情标记: v })),
              h('span', { style: S.dim }, '把 [表情: 描述] 按宿主表情库换成真图；关掉就原样发'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '表情包轻推间隔（轮）'),
              h('input', {
                style: { ...S.input, width: 90 },
                type: 'number',
                min: 0,
                max: 30,
                value: 配置.表情包轻推轮数 == null ? 4 : 配置.表情包轻推轮数,
                onChange: (e) => 改配置({ 表情包轻推轮数: Number(e.target.value) || 0 }),
              }),
              h('span', { style: S.dim }, '0 = 关闭；每隔 N 轮无图回复自动给模型附 6~8 个现成表情候选，1 步直发'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '短口语直发'),
              开关(配置.短口语直发 !== false, (v) => 改配置({ 短口语直发: v })),
              h('span', { style: S.dim }, '1..8 字短句跳过「文言→白话」两次小模型，原文直接入队'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '内置聊天基座'),
              开关(配置.内置聊天基座 !== false, (v) => 改配置({ 内置聊天基座: v })),
              h(
                'span',
                { style: S.dim },
                '工作区无 AGENTS.md 时，首轮自动注入零 AI 味聊天准则与工具用法（已有完整 AGENTS.md 则自动让位，不消耗额外 token）',
              ),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '单轮最多发条数'),
              h('input', {
                style: { ...S.input, width: 90 },
                type: 'number',
                min: 0,
                max: 30,
                value: 配置.单轮最多发条数 == null ? 0 : 配置.单轮最多发条数,
                onChange: (e) => 改配置({ 单轮最多发条数: Number(e.target.value) || 0 }),
              }),
              h('span', { style: S.dim }, '0 = 不限制；防止单轮连续调 wx_say 刷屏'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '上线撒娇'),
              开关(配置.上线撒娇 !== false, (v) => 改配置({ 上线撒娇: v })),
              h('span', { style: S.dim }, '桥接连上时给主人发一句；关掉完全不发（下次连上生效）'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '撒娇冷却'),
              h('input', {
                style: { ...S.input, width: 90 },
                type: 'number',
                min: 0,
                value: 配置.上线撒娇冷却分 == null ? 120 : 配置.上线撒娇冷却分,
                onChange: (e) => 改配置({ 上线撒娇冷却分: Number(e.target.value) || 0 }),
              }),
              h('span', { style: S.dim }, '分钟内不重复；0 = 每次连上都发'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '下线自动告别'),
              开关(配置.下线自动告别 !== false, (v) => 改配置({ 下线自动告别: v })),
              h('span', { style: S.dim }, '停桥或关总开关前，给最近还在聊天的群/私聊说一句下线告别（30 分钟冷却防刷屏）'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '告别活跃窗口分'),
              h('input', {
                style: { ...S.input, width: 90 },
                type: 'number',
                min: 1,
                max: 120,
                value: 配置.告别活跃窗口分 == null ? 15 : 配置.告别活跃窗口分,
                onChange: (e) => 改配置({ 告别活跃窗口分: Number(e.target.value) || 15 }),
              }),
              h('span', { style: S.dim }, '分钟内小鲸鱼实际发过言的聊天才会通知（最多 3 个）'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '下线告别文案'),
              h('textarea', {
                style: { ...S.input, width: 380, height: 54, resize: 'vertical' },
                value: 配置.下线告别文案 || '',
                placeholder: '留空 = 用内置小鲸鱼短句池随机挑；可每行写一句自定义',
                onChange: (e) => 改配置({ 下线告别文案: e.target.value }),
              }),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '语音转文字'),
              开关(配置.语音转文字 === true, (v) => 改配置({ 语音转文字: v })),
              h('span', { style: S.dim }, '把微信语音条转成文字再进对话；接口填 local 或留空将自动走本机离线 faster-whisper 听写'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '语音接口'),
              h('input', {
                style: { ...S.input, width: 380 },
                value: 配置.语音接口 || '',
                placeholder: 'local 或留空 = 本机离线 faster-whisper；也可填 OpenAI 兼容 STT 地址',
                onChange: (e) => 改配置({ 语音接口: e.target.value }),
              }),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '语音模型'),
              h('input', {
                style: { ...S.input, width: 260 },
                value: 配置.语音模型 || 'FunAudioLLM/SenseVoiceSmall',
                placeholder: 'FunAudioLLM/SenseVoiceSmall',
                onChange: (e) => 改配置({ 语音模型: e.target.value }),
              }),
            ),
            h(
              'div',
              { style: S.hint },
              '上线撒娇的时间戳在 ~/.dsh/wx-greeting.json；真正发出去成功后由桥接写回。',
            ),
          ),

          h('div', { style: { ...S.h, marginTop: 18 } }, '群聊与记忆'),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '群上下文条数'),
            h('input', {
              style: { ...S.input, width: 90 },
              type: 'number',
              min: 0,
              max: 50,
              value: 配置.群上下文条数 == null ? 6 : 配置.群上下文条数,
              onChange: (e) => 改配置({ 群上下文条数: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '被叫到时，往前带几条群聊天给模型看（0 = 不带）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '群回复频率'),
            h('input', {
              style: { ...S.input, width: 80 },
              type: 'number',
              min: 0,
              value: 配置.群回复间隔秒 == null ? 30 : 配置.群回复间隔秒,
              onChange: (e) => 改配置({ 群回复间隔秒: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '秒内不重复接'),
            h('input', {
              style: { ...S.input, width: 80 },
              type: 'number',
              min: 0,
              value: 配置.群每小时上限 == null ? 6 : 配置.群每小时上限,
              onChange: (e) => 改配置({ 群每小时上限: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '条/小时（都填 0 = 不限）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '批量节奏'),
            h('input', {
              style: { ...S.input, width: 70 },
              type: 'number',
              min: 0,
              value: 配置.批最短秒 == null ? 30 : 配置.批最短秒,
              onChange: (e) => 改配置({ 批最短秒: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '秒起攒'),
            h('input', {
              style: { ...S.input, width: 70 },
              type: 'number',
              min: 0,
              value: 配置.批静默秒 == null ? 7 : 配置.批静默秒,
              onChange: (e) => 改配置({ 批静默秒: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '秒安静'),
            h('input', {
              style: { ...S.input, width: 70 },
              type: 'number',
              min: 0,
              value: 配置.批最长秒 == null ? 90 : 配置.批最长秒,
              onChange: (e) => 改配置({ 批最长秒: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '秒封顶'),
            h('input', {
              style: { ...S.input, width: 70 },
              type: 'number',
              min: 0,
              value: 配置.群过期秒 == null ? 90 : 配置.群过期秒,
              onChange: (e) => 改配置({ 群过期秒: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '秒过期（超过就整批丢）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '批量群'),
            h('input', {
              style: { ...S.input, width: 380 },
              value: (配置.批量群 || []).join(', '),
              placeholder: '示例群A, 示例群B',
              onChange: (e) =>
                改配置({
                  批量群: e.target.value
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                }),
            }),
            h('span', { style: S.dim }, '逗号分隔；这些群先攒一小段再回'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '自适应节奏'),
            开关(配置.批自适应 !== false, (v) => 改配置({ 批自适应: v })),
            h(
              'span',
              { style: S.dim },
              '点名 5 秒直发 / 热聊 90 秒内最短 12 秒 / 刷屏旁观 / [不回] 连续 2 批退避；关掉 = 只用上面三个基准值',
            ),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '自适应连聊熔断'),
            开关(配置.连聊熔断自适应 !== false, (v) => 改配置({ 连聊熔断自适应: v })),
            h(
              'span',
              { style: S.dim },
              '未被点名连续接话时按群热度自动切换：慢聊 6 轮/180 秒｜常态 5 轮/300 秒｜刷屏 3 轮/480 秒',
            ),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '固定连聊熔断'),
            h('input', {
              style: { ...S.input, width: 90 },
              type: 'number',
              min: 0,
              max: 50,
              value: 配置.连聊熔断轮数 == null ? 5 : 配置.连聊熔断轮数,
              onChange: (e) => 改配置({ 连聊熔断轮数: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '轮（0..50，默认 5）'),
            h('input', {
              style: { ...S.input, width: 100 },
              type: 'number',
              min: 0,
              max: 3600,
              value: 配置.连聊熔断冷却秒 == null ? 300 : 配置.连聊熔断冷却秒,
              onChange: (e) => 改配置({ 连聊熔断冷却秒: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '秒（0..3600，默认 300）；关闭「自适应连聊熔断」时生效；轮数填 0 = 完全关闭熔断'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '外人只能聊天'),
            开关(配置.外人只能聊天, (v) => 改配置({ 外人只能聊天: v })),
            h('span', { style: S.dim }, '只有「主人」能动电脑；别人发的那一轮，工具会被硬拦'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '群聊精简工具面'),
            开关(配置.群聊精简工具面 !== false, (v) => 改配置({ 群聊精简工具面: v })),
            h('span', { style: S.dim }, '群聊会话只暴露聊天/读公众号/看B站等轻量工具（更省 token、防误触）；私聊仍保留全套工具'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '外人人物卡'),
            开关(配置.外人人物卡 !== false, (v) => 改配置({ 外人人物卡: v })),
            h('span', { style: S.dim }, '给非主人群友记轻量画像（昵称 / 标签 / 发言次数），绝不写进主人记忆'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '自动总结人物卡'),
            开关(配置.自动总结人物卡 !== false, (v) => 改配置({ 自动总结人物卡: v })),
            h('span', { style: S.dim }, '群友首次 3 句成卡、后续每 12 句且隔 60 分钟后台提炼 2~4 个标签 + 30~95 字印象（防注入、换房不失忆）'),
          ),
          (() => {
            const 卡表 = 态.人物卡 && typeof 态.人物卡 === 'object' ? 态.人物卡 : {}
            const 卡列 = Object.entries(卡表)
              .map(([wxid, p]) => ({ wxid, ...(p && typeof p === 'object' ? p : {}) }))
              .sort((a, b) => Number(b.count || 0) - Number(a.count || 0))
            const 存卡 = async () => {
              if (!编辑卡 || !编辑卡.wxid) return
              设忙(true)
              try {
                const tags = String(编辑卡.tagsStr || '')
                  .split(/[,，、\n]+/)
                  .map((x) => x.trim())
                  .filter(Boolean)
                const r = await post('/profile', {
                  wxid: 编辑卡.wxid,
                  name: 编辑卡.name,
                  nickname: String(编辑卡.nickname || '').trim(),
                  tags,
                  note: String(编辑卡.note || '').trim(),
                })
                if (r && r.ok) {
                  设编辑卡(null)
                  设说('已保存群友人物卡')
                  void 拉()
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
                const r = await post('/profile', { action: 'delete', wxid })
                if (r && r.ok) {
                  if (编辑卡 && 编辑卡.wxid === wxid) 设编辑卡(null)
                  设说((r && r.说) || '已删除人物卡')
                  void 拉()
                } else {
                  设说((r && r.说) || '删除人物卡失败')
                }
              } finally {
                设忙(false)
              }
            }
            return h(
              'div',
              {
                style: {
                  margin: '8px 0 12px',
                  padding: '8px 10px',
                  border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
                  borderRadius: 8,
                  background: 'rgba(127,127,127,.03)',
                },
              },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 展卡 ? 8 : 0 } },
                h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, `群友人物卡管理（已记录 ${卡列.length} 人）`),
                h(
                  'button',
                  { style: { ...S.btn(false), padding: '2px 8px', fontSize: 12 }, onClick: () => 设展卡(!展卡) },
                  展卡 ? '收起' : '展开',
                ),
              ),
              展卡 &&
                (卡列.length === 0
                  ? h('div', { style: S.dim }, '还没有记录到群友人物卡；群聊开启后会自动累计发言并异步提炼标签。')
                  : h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 320, overflowY: 'auto' } },
                      卡列.map((p) => {
                        const 正编 = 编辑卡 && 编辑卡.wxid === p.wxid
                        const 曾用 = Array.isArray(p.aliases) && p.aliases.length ? `（原名：${p.aliases.join(' / ')}）` : ''
                        return h(
                          'div',
                          {
                            key: p.wxid,
                            style: {
                              padding: '6px 8px',
                              borderRadius: 6,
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
                                    },
                                    `外号：${p.nickname}`,
                                  )
                                : null,
                              曾用 ? h('span', { style: { ...S.dim, marginLeft: 4 } }, 曾用) : null,
                              h('span', { style: { ...S.dim, marginLeft: 8 } }, `发言 ${Number(p.count || 0)} 次 · ${p.wxid}`),
                            ),
                            h(
                              'div',
                              { style: { display: 'flex', gap: 6 } },
                              !正编
                                ? h(
                                    'button',
                                    {
                                      style: { ...S.btn(false), padding: '2px 8px', fontSize: 12 },
                                      onClick: () =>
                                        设编辑卡({
                                          wxid: p.wxid,
                                          name: p.name || '',
                                          nickname: p.nickname || '',
                                          tagsStr: Array.isArray(p.tags) ? p.tags.join('，') : '',
                                          note: p.note || '',
                                        }),
                                    },
                                    '编辑',
                                  )
                                : null,
                              h(
                                'button',
                                {
                                  style: { ...S.btn(false), padding: '2px 8px', fontSize: 12, opacity: 0.8 },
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
                                { style: { marginTop: 4, fontSize: 12 } },
                                Array.isArray(p.tags) && p.tags.length
                                  ? h(
                                      'div',
                                      { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: p.note ? 4 : 0 } },
                                      p.tags.map((t, idx) => h('span', { key: t + idx, style: { ...S.tag, padding: '1px 7px' } }, t)),
                                    )
                                  : h('span', { style: S.dim }, '（暂无标签）'),
                                p.note ? h('div', { style: { ...S.dim, marginTop: 2 } }, `印象：${p.note}`) : null,
                              )
                            : h(
                                'div',
                                { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 } },
                                h('input', {
                                  style: { ...S.input, width: '100%', boxSizing: 'border-box' },
                                  value: 编辑卡.nickname || '',
                                  placeholder: '外号（可选，最多 12 字；留空即清空）',
                                  onChange: (e) => 设编辑卡({ ...编辑卡, nickname: e.target.value }),
                                }),
                                h('input', {
                                  style: { ...S.input, width: '100%', boxSizing: 'border-box' },
                                  value: 编辑卡.tagsStr,
                                  placeholder: '标签（用逗号分隔，例如：猫系傲娇，嘴硬心软）',
                                  onChange: (e) => 设编辑卡({ ...编辑卡, tagsStr: e.target.value }),
                                }),
                                h('input', {
                                  style: { ...S.input, width: '100%', boxSizing: 'border-box' },
                                  value: 编辑卡.note,
                                  placeholder: '一句话印象备注',
                                  onChange: (e) => 设编辑卡({ ...编辑卡, note: e.target.value }),
                                }),
                                h(
                                  'div',
                                  { style: { display: 'flex', gap: 6 } },
                                  h('button', { style: { ...S.btn(true), padding: '3px 10px', fontSize: 12 }, disabled: 忙, onClick: 存卡 }, '保存'),
                                  h('button', { style: { ...S.btn(false), padding: '3px 10px', fontSize: 12 }, onClick: () => 设编辑卡(null) }, '取消'),
                                ),
                              ),
                        )
                      }),
                    )),
            )
          })(),
          // 聊天窗口外号：wx_say 的 chat 可以直接写外号，真实聊天名优先。
          (() => {
            const 别名原 = 配置.聊天外号 && typeof 配置.聊天外号 === 'object' && !Array.isArray(配置.聊天外号)
              ? 配置.聊天外号
              : {}
            const 别名条 = Object.entries(别名原)
              .map(([别名, 真名]) => [String(别名), String(真名 == null ? '' : 真名)])
              .filter(([别名, 真名]) => 别名 && 真名)
            const 真名候选 = [...new Set(
              (态.最近聊天 || [])
                .map((x) => String((x && x.名) || '').trim())
                .filter(Boolean),
            )]
            const 存别名 = async (表) => {
              改配置({ 聊天外号: 表 })
              设忙(true)
              try {
                const r = await post('/save', { ...(态.配置 || {}), 聊天外号: 表 })
                if (r && r.ok) {
                  设态(r)
                  设脏2(false)
                  设说('聊天窗口外号已保存')
                } else {
                  设说('保存聊天窗口外号失败：' + ((r && r.说) || '未知'))
                }
              } finally {
                设忙(false)
              }
            }
            const 加别名 = () => {
              const 别名 = String(新聊天外号 || '').trim()
              const 真名 = String(新聊天真名 || '').trim()
              if (!别名) return 设说('先填外号')
              if (!真名) return 设说('再填真实微信聊天名 / 群名')
              if (别名 === 真名) return 设说('外号不能和真实微信聊天名一模一样')
              const 新表 = { ...别名原, [别名]: 真名 }
              设新聊天外号('')
              设新聊天真名('')
              void 存别名(新表)
            }
            const 删别名 = (别名) => {
              const 新表 = { ...别名原 }
              delete 新表[别名]
              void 存别名(新表)
            }
            return h(
              'div',
              {
                style: {
                  margin: '8px 0 12px',
                  padding: '8px 10px',
                  border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
                  borderRadius: 8,
                  background: 'rgba(127,127,127,.03)',
                },
              },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 展聊天外号 ? 8 : 0 } },
                h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, `聊天窗口外号（wx_say 别名，已设 ${别名条.length} 条）`),
                h(
                  'button',
                  { style: { ...S.btn(false), padding: '2px 8px', fontSize: 12 }, onClick: () => 设展聊天外号(!展聊天外号) },
                  展聊天外号 ? '收起' : '展开',
                ),
              ),
              展聊天外号 &&
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  h(
                    'div',
                    { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                    h('input', {
                      style: { ...S.input, width: 150 },
                      value: 新聊天外号,
                      placeholder: '外号（最多 12 字）',
                      onChange: (e) => 设新聊天外号(e.target.value),
                    }),
                    h('input', {
                      style: { ...S.input, width: 220 },
                      value: 新聊天真名,
                      list: 'wx-chat-alias-targets',
                      placeholder: '真实微信聊天名 / 群名',
                      onChange: (e) => 设新聊天真名(e.target.value),
                    }),
                    h('datalist', { id: 'wx-chat-alias-targets' }, 真名候选.map((名, i) => h('option', { key: 名 + i, value: 名 }))),
                    h('button', { style: { ...S.btn(true), padding: '3px 10px', fontSize: 12 }, disabled: 忙, onClick: 加别名 }, '添加 / 修改'),
                  ),
                  别名条.length === 0
                    ? h('div', { style: S.dim }, '还没有聊天窗口外号；加一条后，wx_say 的 chat 就能直接写外号，真实聊天名仍然优先。')
                    : h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' } },
                        别名条.map(([别名, 真名]) => h(
                          'div',
                          {
                            key: 别名,
                            style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12 },
                          },
                          h('span', null, `${别名} → ${真名}`),
                          h(
                            'button',
                            { style: { ...S.btn(false), padding: '1px 8px', fontSize: 11.5, opacity: 0.8 }, disabled: 忙, onClick: () => 删别名(别名) },
                            '删',
                          ),
                        )),
                      ),
                  h('span', { style: S.dim }, '只影响 wx_say 的发送目标；exact 真实聊天名永远优先，不会被外号抢走。'),
                ),
            )
          })(),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '每日大事件总结'),
            开关(配置.每日大事件总结 !== false, (v) => 改配置({ 每日大事件总结: v })),
            h('span', { style: S.dim }, '每天到点把群日记提炼成 3~6 条群聊精华，写入 memory/groups；默认开启'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '大事件总结时间'),
            h('input', {
              style: { ...S.input, width: 100 },
              type: 'text',
              inputMode: 'numeric',
              placeholder: 'HH:MM',
              value: 配置.大事件总结时间 || '23:50',
              onChange: (e) => 改配置({ 大事件总结时间: e.target.value }),
            }),
            h('span', { style: S.dim }, '本地时间 HH:MM（00:00~23:59，默认 23:50；保存时会严格校验）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '大事件日报私聊主人'),
            开关(配置.大事件日报私聊主人 === true, (v) => 改配置({ 大事件日报私聊主人: v })),
            h(
              'span',
              { style: S.dim },
              '默认关闭；仅每日自动总结、总开关开启且非试运行时私聊发简报。手动整理和补检永远不发。',
            ),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '群聊轮换轮数'),
            h('input', {
              style: { ...S.input, width: 100 },
              type: 'number',
              min: 0,
              max: 500,
              value: 配置.会话膨胀轮数 == null ? 50 : 配置.会话膨胀轮数,
              onChange: (e) => 改配置({ 会话膨胀轮数: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '轮；群聊达到后提示膨胀，开启自动轮换时会建新会话接续（0 = 关闭该维度）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, 'Context 轮换阈值'),
            h('input', {
              style: { ...S.input, width: 120 },
              type: 'number',
              min: 0,
              max: 2000000,
              value: 配置.轮换上下文上限 == null ? 60000 : 配置.轮换上下文上限,
              onChange: (e) => 改配置({ 轮换上下文上限: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, 'tokens；上下文峰值达到也换房（默认 60000，0 = 关闭该维度；轮次与 Context 任一达标即换）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '自动轮换会话'),
            开关(配置.自动轮换会话 !== false, (v) => 改配置({ 自动轮换会话: v })),
            h('span', { style: S.dim }, '满阈值自动在同工作区新开会话并携带最近对话交接，旧会话原样留档不删；重启后会补检一次'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '私聊轮换轮数'),
            h('input', {
              style: { ...S.input, width: 100 },
              type: 'number',
              min: 0,
              max: 500,
              value: 配置.私聊轮换轮数 == null ? 70 : 配置.私聊轮换轮数,
              onChange: (e) => 改配置({ 私聊轮换轮数: Number(e.target.value) || 0 }),
            }),
            h('span', { style: S.dim }, '轮；私聊达到后自动换新会话（0 = 私聊不按轮次换；默认 70 轮）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '群聊日记'),
            开关(配置.日记, (v) => 改配置({ 日记: v })),
            h('span', { style: S.dim }, '把群里的对话按天写成 markdown（不点名的也记）'),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '日记目录'),
            h('input', {
              style: { ...S.input, width: 380 },
              value: 配置.日记目录 || '',
              placeholder: '留空 = ~/.dsh/wechat-diary',
              onChange: (e) => 改配置({ 日记目录: e.target.value }),
            }),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '主人'),
            h('input', {
              style: { ...S.input, width: 380 },
              value: (配置.主人 || []).join(', '),
              placeholder: 'wxid_xxx 或昵称，逗号分隔；主人说话不点名也进',
              onChange: (e) =>
                改配置({
                  主人: e.target.value
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                }),
            }),
          ),
          h(
            'div',
            { style: { ...S.row, alignItems: 'flex-start', marginBottom: 2 } },
            h('span', { style: S.lab }, '点名触发词'),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 320 } },
              h('input', {
                style: { ...S.input, width: 380 },
                value: 触发词草稿 != null ? 触发词草稿 : (配置.点名触发词 || []).join(', '),
                placeholder: '逗号分隔，如：小助手, 旺财（留空只认微信 @ 和当前微信昵称）',
                onChange: (e) => {
                  const 原 = e.target.value
                  设触发词草稿(原)
                  改配置({
                    点名触发词: 原
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                },
                onBlur: () => 设触发词草稿(null),
              }),
              h(
                'span',
                { style: S.dim },
                '群里不带 @ 直接喊这些名字时也触发点名快通道并破除静默；支持热更新，改完无需重启',
              ),
            ),
          ),
          h(
            'div',
            { style: S.row },
            h('span', { style: S.lab }, '入站白名单'),
            h('input', {
              style: { ...S.input, width: 380 },
              value: (配置.入站白名单 || []).join(', '),
              placeholder: '留空 = 谁都能发进来；填了只放行名单里的（wxid 或昵称，逗号分隔）',
              onChange: (e) =>
                改配置({
                  入站白名单: e.target.value
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                }),
            }),
          ),
          h(
            'div',
            { style: { ...S.row, alignItems: 'flex-start', marginBottom: 2 } },
            h('span', { style: S.lab }, '屏蔽（整个会话不读不记）'),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 320 } },
              h(
                'div',
                { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                h('input', {
                  style: { ...S.input, width: 240 },
                  list: 'wx-chat-names',
                  value: 新屏蔽,
                  placeholder: '微信名 / 群名（回车也行）',
                  onChange: (e) => 设新屏蔽(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      加屏蔽()
                    }
                  },
                }),
                h('button', { style: S.btn(false), onClick: 加屏蔽 }, '加上'),
                h('span', { style: S.dim }, `现在 ${屏蔽.length} 个`),
              ),
              h(
                'div',
                { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                屏蔽.length
                  ? 屏蔽.map((名, i) =>
                      h(
                        'span',
                        { key: 名 + i, style: S.tag },
                        名,
                        h('button', { style: S.tagX, title: '放出来', onClick: () => 删屏蔽(名) }, '×'),
                      ),
                    )
                  : h('span', { style: S.dim }, '（空 —— 谁的都回）'),
              ),
            ),
          ),
          h(
            'div',
            { style: S.hint },
            '这些人 / 群发消息不进对话、也不写群日记。改完点「保存设置」，桥接最多 30 秒认；'
              + '也可以直接跟我说「以后别理某某」，它自己会加。',
          ),

          h(
            'div',
            { style: { ...S.row, alignItems: 'flex-start', marginBottom: 2 } },
            h('span', { style: S.lab }, '黑名单（只记不接）'),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 320 } },
              h(
                'div',
                { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                h(
                  'select',
                  {
                    style: { ...S.input, minWidth: 160 },
                    value: 新黑群,
                    onChange: (e) => {
                      设新黑群(e.target.value)
                      设新黑人('')
                    },
                  },
                  h('option', { value: '' }, '（选群）'),
                  群候选.map((x, i) => h('option', { key: i, value: x.名 }, x.名)),
                ),
                h('input', {
                  style: { ...S.input, width: 180 },
                  list: 'wx-group-members',
                  value: 新黑人,
                  placeholder: '人在这个群的名字',
                  onChange: (e) => 设新黑人(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      加黑名单()
                    }
                  },
                }),
                h('datalist', { id: 'wx-group-members' },
                  人候选.map((n, i) => h('option', { key: i, value: n }))),
                h(
                  'button',
                  { style: S.btn(false), disabled: 忙 || !新黑群.trim() || !新黑人.trim(), onClick: 加黑名单 },
                  '加入黑名单',
                ),
              ),
              h(
                'div',
                { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                Object.keys(黑名单).length
                  ? Object.keys(黑名单).map((群) =>
                      h(
                        'span',
                        { key: 群, style: { ...S.tag, display: 'inline-flex', gap: 4, alignItems: 'center' } },
                        h('span', { style: S.dim }, 群 + ' →'),
                        (黑名单[群] || []).map((人) =>
                          h(
                            'span',
                            { key: 群 + 人, style: { display: 'inline-flex', alignItems: 'center', gap: 2 } },
                            人,
                            h('button', { style: S.tagX, title: '移出黑名单', onClick: () => 删黑名单(群, 人) }, '×'),
                          ),
                        ),
                      ),
                    )
                  : h('span', { style: S.dim }, '（空 —— 谁说话都算数）'),
              ),
            ),
          ),
          h(
            'div',
            { style: S.hint },
            '黑名单 = 这个人在这个群说的话**不进上下文、不叫醒**，但日记照写（纯留档）。'
              + '和「屏蔽」不一样：屏蔽是整个会话不读不记。点「加入黑名单」立即生效，不用再点保存。',
          ),

          h(
            'div',
            { style: { ...S.row, marginTop: 10 } },
            h('button', { style: S.btn(脏), disabled: 忙 || !脏, onClick: 存 }, 脏 ? '保存设置' : '已保存'),
            说 ? h('span', { style: S.dim }, 说) : null,
          ),
        ),

        // ---------- 四、试一试 ----------
        h('div', { style: S.h }, '四、试一试'),
        h(
          'div',
          { style: S.card },
          h(
            'div',
            { style: S.row },
            h('button', { style: S.btn(false), disabled: 忙, onClick: 测发 }, '测：发到微信'),
            h('button', { style: S.btn(false), disabled: 忙, onClick: 测收 }, '测：灌一条进会话'),
            h('span', { style: S.dim }, '「发到微信」会真的发一条固定测试句。'),
          ),
          h('div', { style: S.hint },
            '正式用法：在微信里跟「文件传输助手」说话，就等于跟我说话；别人发给你的私聊、群里的话也会转进来。'),
        ),

        // ---------- 日志 ----------
        h('div', { style: S.h }, '日志'),
        h('div', { style: S.pre }, (态.日志 || []).join('\n') || '（还空着）'),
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
