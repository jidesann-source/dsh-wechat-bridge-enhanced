// DSH「通到微信」· 网页半边
//
// 在 **DSH 设置** 左侧栏加一项「通到微信」：
//   精简顶栏（标题 + 版本 + 状态胶囊 + 单启停按钮）+ 主行动卡 + 高频快捷控制 + 健康摘要：
//   总览与会话 / 人设与群管 / 能力与集成 / 记忆与档案 / 表情包工作台 / 运维与诊断。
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

    const 组装错误 = (status, 详情) => ({ ok: false, status, 说: `${详情 || '请求失败'}（HTTP ${status}）` })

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
      wrap: { padding: '0 0 24px', fontSize: 13, lineHeight: 1.65, background: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,.92))', border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08))', borderRadius: 12 },
      stickyHeader: { position: 'sticky', top: 0, zIndex: 10, padding: '12px 14px 10px', background: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,.97))', borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08))', borderRadius: '12px 12px 0 0' },
      body: { padding: '12px 14px 0' },
      topRow: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'nowrap', minWidth: 0 },
      subH: { fontSize: 12.5, fontWeight: 600, margin: '0 0 8px' },
      dim: { opacity: 0.64, fontSize: 12 },
      card: { border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))', borderRadius: 9, padding: '12px 14px', marginBottom: 12, background: 'var(--dsw-alias-bg-layer-1)' },
      row: { display: 'flex', gap: 10, alignItems: 'center', marginBottom: 9, flexWrap: 'wrap' },
      lab: { minWidth: 96, fontSize: 12.5, fontWeight: 500 },
      input: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, padding: '4px 8px', background: 'transparent', color: 'inherit', fontSize: 12.5, boxSizing: 'border-box' },
      hint: { opacity: 0.62, fontSize: 11.5, marginTop: 3 },
      bad: { color: '#c0392b', fontSize: 12, fontWeight: 600 },
      btn: (primary, compact) => ({
        border: '1px solid ' + (primary ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)'),
        borderRadius: 6, padding: compact ? '3px 9px' : '5px 12px',
        background: primary ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
        color: primary ? '#fff' : 'inherit', cursor: 'pointer', fontSize: compact ? 12 : 12.5, lineHeight: 1.35,
      }),
      dot: (color) => ({ width: 7, height: 7, borderRadius: '50%', background: color, display: 'inline-block', flex: '0 0 auto' }),
      badge: { fontSize: 11, padding: '0 6px', borderRadius: 999, background: 'rgba(127,127,127,.14)', lineHeight: '16px' },
      statusPill: (running) => ({
        display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '2px 9px', borderRadius: 999,
        border: '1px solid ' + (running ? 'rgba(39,174,96,.4)' : 'var(--dsw-alias-border-l2)'),
        background: running ? 'rgba(39,174,96,.10)' : 'rgba(127,127,127,.07)',
        color: running ? '#27ae60' : 'inherit', fontWeight: 600,
        minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      }),
      dirtyPill: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, padding: '2px 8px', borderRadius: 999, background: 'rgba(243,156,18,.14)', color: '#b9770e', fontWeight: 600 },
      toast: { marginTop: 8, padding: '6px 10px', borderRadius: 7, background: 'rgba(64,128,255,.09)', border: '1px solid rgba(64,128,255,.25)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 },
      tagX: { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: '2px 3px', opacity: 0.7 },
      healthItem: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 },
      healthGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(130px, 100%), 1fr))', gap: 6 },
      healthBox: { border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))', borderRadius: 8, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
      healthBoxBad: { border: '1px solid rgba(192,57,43,.55)', background: 'rgba(192,57,43,.08)', borderRadius: 8, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
      healthLabel: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, opacity: .85 },
      healthValue: { fontSize: 12, fontWeight: 600 },
    }
    function Section() {
      const [态, 设态] = React.useState(null)
      const [脏, 设脏] = React.useState(false)
      const [说, 设说] = React.useState('')
      const [忙, 设忙] = React.useState(false)
      const [选人设, 设选人设] = React.useState('')
      const [控制台地址, 设控制台地址] = React.useState('')
      const 状态代际ref = React.useRef(0)
      const 状态在途ref = React.useRef(false)
      const 状态待补拉ref = React.useRef(false)
      const 编辑代际ref = React.useRef(0)
      const 状态轮询ref = React.useRef(null)
      const 卸载ref = React.useRef(false)
      const 脏ref = React.useRef(false)
      const 设脏2 = (v) => { 脏ref.current = !!v; 设脏(!!v) }

      const 配置 = (态 && 态.配置 && typeof 态.配置 === 'object') ? 态.配置 : {}
      const 桥 = (态 && 态.桥接 && typeof 态.桥接 === 'object') ? 态.桥接 : {}
      const 健康 = (态 && 态.健康 && typeof 态.健康 === 'object') ? 态.健康 : {}
      const 人设们 = Array.isArray(配置.人设列表) ? 配置.人设列表.filter((p) => p && p.name) : []
      const 默认人设Id = String(配置.默认人设 || (态 && 态.默认会话人设 && 态.默认会话人设.id) || '')
      const 默认人设 = 人设们.find((p) => String(p.id || '') === 默认人设Id) || (态 && 态.默认会话人设) || null
      const 待审数 = (() => {
        const n = Number(态 && 态.偷图概览 && 态.偷图概览.pendingCount)
        return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0
      })()
      const 基础地址 = String((态 && 态.DSH地址) || '').replace(/\/$/, '')
      const 控制台基础地址 = 基础地址 ? `${基础地址}${B}/console` : ''
      const 控制台地址文 = 控制台基础地址 || String(控制台地址 || '')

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
          const d = await get('/state?lite=1&noLogs=1', 10000)
          if (!d || !d.ok || 状态代际ref.current !== 代 || 卸载ref.current) return
          // 本地有未保存改动时，轮询只刷新运行态，不拿服务器配置盖掉草稿。
          设态((旧) => (旧 && 脏ref.current && 旧.配置 ? { ...d, 配置: 旧.配置 } : d))
        } finally {
          状态在途ref.current = false
          if (状态待补拉ref.current && !卸载ref.current) {
            状态待补拉ref.current = false
            void 拉({ force: true })
          }
        }
      }, [])

      React.useEffect(() => {
        卸载ref.current = false
        let 已清理 = false
        const 调度 = (delay = 4000) => {
          if (已清理 || 卸载ref.current) return
          if (typeof document !== 'undefined' && document.hidden) return
          if (状态轮询ref.current) clearTimeout(状态轮询ref.current)
          const 定时器 = setTimeout(async () => {
            if (状态轮询ref.current === 定时器) 状态轮询ref.current = null
            if (已清理 || 卸载ref.current) return
            if (typeof document !== 'undefined' && document.hidden) return
            try { await 拉() } finally { 调度(4000) }
          }, delay)
          状态轮询ref.current = 定时器
        }
        const 处理可见性 = () => {
          if (typeof document !== 'undefined' && document.hidden) {
            if (状态轮询ref.current) { clearTimeout(状态轮询ref.current); 状态轮询ref.current = null }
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
          卸载ref.current = true
          状态代际ref.current += 1
          if (状态轮询ref.current) { clearTimeout(状态轮询ref.current); 状态轮询ref.current = null }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', 处理可见性)
          }
        }
      }, [拉])

      const 保存配置 = async (补, 成功说) => {
        编辑代际ref.current += 1
        const 保存前代 = 编辑代际ref.current
        const 新配置 = { ...((态 && 态.配置 && typeof 态.配置 === 'object') ? 态.配置 : {}), ...(补 || {}) }
        设态((旧) => (旧 ? { ...旧, 配置: { ...((旧 && 旧.配置) || {}), ...(补 || {}) } } : 旧))
        设脏2(true)
        设忙(true)
        try {
          const r = await post('/save', 新配置, 12000)
          if (r && r.ok) {
            if (保存前代 === 编辑代际ref.current) {
              状态代际ref.current += 1
              设态((旧) => (r.配置 ? r : 旧))
              设脏2(false)
            }
            设说(r.说 || 成功说 || '已保存')
          } else {
            设说('保存失败：' + ((r && r.说) || '未知'))
          }
        } finally {
          设忙(false)
        }
      }
      const 切换总开关 = (v) => 保存配置({ 总开关: !!v }, v ? '已开启总开关' : '已关闭总开关')
      const 切换试运行 = (v) => 保存配置({ 试运行: !!v }, v ? '已开启试运行' : '已关闭试运行')

      const 起 = async () => {
        设忙(true)
        try {
          const r = await post('/bridge/start', {}, 35000)
          设说((r && r.说) || (r && r.ok ? '桥接已启动' : '启动桥接失败'))
        } finally { 设忙(false) }
        void 拉({ force: true })
      }
      const 停 = async () => {
        设忙(true)
        try {
          if (脏ref.current && 态 && 态.配置) {
            const s = await post('/save', 态.配置, 12000)
            if (!s || !s.ok) { 设说('保存失败，已取消停止：' + ((s && s.说) || '未知')); return }
            设脏2(false)
          }
          const r = await post('/bridge/stop')
          设说((r && r.说) || (r && r.ok ? '桥接已停止' : '停止桥接失败'))
        } finally { 设忙(false) }
        void 拉({ force: true })
      }
      const 切默认人设 = async () => {
        const 目标 = String(选人设 || 默认人设Id || '').trim()
        设忙(true)
        try {
          const r = await post('/persona/switch', {
            personaId: 目标,
            target: 'default',
            useDefault: !目标,
            useDefaultModel: true,
          }, 25000)
          设说((r && r.说) || (r && r.ok ? '已切换默认会话人设' : '切换默认人设失败'))
        } finally { 设忙(false) }
        void 拉({ force: true })
      }

      const 兜底开窗 = (url) => {
        try {
          if (url && typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(String(url), '_blank', 'noopener,noreferrer')
          }
        } catch (error) {}
      }
      const 打开控制台 = async (tab) => {
        设忙(true)
        try {
          const r = await post('/console/open', tab ? { tab } : {}, 15000)
          if (r && r.url) 设控制台地址(String(r.url))
          if (r && r.ok) 设说(r.说 || '已在浏览器打开微信桥控制台')
          else { if (r && r.url) 兜底开窗(r.url); 设说((r && r.说) || '打开控制台失败，请复制网址手动打开') }
        } finally { 设忙(false) }
      }
      const 打开工作台 = async () => {
        设忙(true)
        try {
          const r = await post('/memes-workbench/open', {}, 15000)
          if (r && r.url) 设控制台地址(String(r.url))
          if (r && r.ok) 设说(r.说 || '已在浏览器打开表情包工作台')
          else { if (r && r.url) 兜底开窗(r.url); 设说((r && r.说) || '打开表情包工作台失败') }
        } finally { 设忙(false) }
      }
      const 复制网址 = async () => {
        if (!控制台地址文) { 设说('还拿不到控制台网址，请稍后再试'); return }
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(控制台地址文)
            设说('已复制控制台网址：' + 控制台地址文)
            return
          }
        } catch (error) {}
        设说('请手动复制控制台网址：' + 控制台地址文)
      }
      if (!态) {
        return h('div', { style: S.wrap }, h('div', { style: S.body }, h('span', { style: S.dim }, '读取中…')))
      }

      const 熔断秒 = Number.isFinite(Number(健康.熔断秒)) ? Math.max(0, Number(健康.熔断秒)) : 0
      const 心跳状态 = 健康.上报新鲜 === true ? true : 健康.上报新鲜 === false ? false : null
      const 心跳文 = 健康.上报新鲜 === true
        ? `已上报 ${Number.isFinite(Number(健康.上报距秒)) ? Number(健康.上报距秒) : 0}s 前`
        : 健康.上报新鲜 === false ? '未上报' : '未知'
      const 微信状态 = 健康.微信在线 === true ? true : 健康.微信在线 === false ? false : null
      const 微信文 = 健康.微信在线 === true ? '在线' : 健康.微信在线 === false ? '离线' : '未知'
      const 库原始 = 健康.微信DB != null ? 健康.微信DB : (健康.DB就绪 != null ? 健康.DB就绪 : 健康.数据库就绪)
      const 库状态 = 库原始 === true ? true : 库原始 === false ? false : null
      const 库文 = 库原始 === true ? '正常' : 库原始 === false ? '异常' : '未知'
      const UIA状态 = 熔断秒 > 0 ? false : 健康.UIA存活 === true ? true : 健康.UIA存活 === false ? false : null
      const UIA文 = 熔断秒 > 0 ? `熔断 · 剩 ${熔断秒}s` : 健康.UIA存活 === true ? '存活' : 健康.UIA存活 === false ? '异常' : '未知'
      const 健康灯们 = [
        { 标: '桥接心跳', 值: 心跳状态, 文: 心跳文 },
        { 标: '微信进程', 值: 微信状态, 文: 微信文 },
        { 标: '微信 DB', 值: 库状态, 文: 库文 },
        { 标: 'UIA 窗口', 值: UIA状态, 文: UIA文 },
      ]
      const 健康异常 = 健康灯们.some((x) => x.值 === false)
      const 灯色 = (v) => (v === true ? '#27ae60' : v === false ? '#c0392b' : '#9aa0a6')
      const 按钮 = (文案, onClick, primary, disabled, title) =>
        h('button', { type: 'button', style: S.btn(!!primary, true), disabled: !!disabled, title, onClick }, 文案)
      const 深链 = (tab, 文案) => 按钮(文案, () => 打开控制台(tab), false, 忙)
      const 运行秒 = Number.isFinite(Number(桥.运行秒)) ? Math.max(0, Number(桥.运行秒)) : 0
      const 启停文案 = 桥.运行中 ? '停止桥接' : '启动桥接'
      const 启停提示 = 桥.运行中
        ? '停止微信桥接进程'
        : (桥.python ? '启动微信桥接进程' : '请先在 Web 控制台「运维与诊断」安装依赖或指定解释器')
      const 启停禁用 = 桥.运行中 ? 忙 : (忙 || !桥.python)

      return h(
        'div',
        { style: S.wrap },
        h(
          'div',
          { style: S.stickyHeader },
          h(
            'div',
            { style: S.topRow },
            h('div', { style: { fontSize: 15, fontWeight: 700, whiteSpace: 'nowrap' } }, '通到微信'),
            h('span', { style: { ...S.dim, whiteSpace: 'nowrap' } }, 'v' + (态.版本 || '?')),
            h(
              'span',
              { style: S.statusPill(!!桥.运行中) },
              h('span', { style: S.dot(桥.运行中 ? '#27ae60' : '#9aa0a6') }),
              桥.运行中 ? `桥接在跑 · ${运行秒}s` : '桥接未跑',
            ),
            h(
              'div',
              { style: { marginLeft: 'auto', flexShrink: 0 } },
              按钮(启停文案, 桥.运行中 ? 停 : 起, false, 启停禁用, 启停提示),
            ),
          ),
          说
            ? h('div', { style: S.toast },
                h('span', null, 说),
                h('button', { type: 'button', style: S.tagX, title: '关闭提示', onClick: () => 设说('') }, '×'),
              )
            : null,
        ),
        h(
          'div',
          { style: S.body },
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
              h('button', { type: 'button', style: S.btn(true, false), disabled: !!忙, onClick: () => 打开控制台('') }, '在浏览器打开微信桥控制台 ↗'),
              按钮('复制网址', 复制网址, false, 忙),
              按钮('直达表情包工作台 ↗', 打开工作台, false, 忙),
              待审数 > 0 ? h('span', { style: S.badge }, `待审池 ${待审数} 张`) : null,
              健康异常 ? h('span', { style: S.bad }, '● 健康异常 · 去「运维日志」看诊断') : null,
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              h('span', { style: S.dim }, '直达：'),
              深链('overview', '总览'),
              深链('personas', '人设与群管'),
              深链('capabilities', '能力与集成'),
              深链('memory', '记忆档案'),
              深链('ops', '运维日志'),
            ),
            h('div', { style: { ...S.hint, marginTop: 6 } },
              '完整配置（会话路由、人设与群管、能力与集成、记忆档案、运维与诊断）已迁至宽屏 Web 控制台。'),
            h('div', { style: { ...S.hint, marginTop: 2 } },
              'DSH ' + (态.DSH地址 || '?') + ' · 控制台网址：' + (控制台地址文 || '加载中…')),
          ),
          h(
            'div',
            { style: S.card },
            h('div', { style: S.subH }, '高频快捷控制'),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '总开关'),
              h('input', {
                type: 'checkbox',
                checked: 配置.总开关 === true,
                disabled: 忙,
                onChange: (e) => 切换总开关(e.target.checked),
              }),
              h('span', { style: S.dim }, '切换即保存；关闭后桥接会停止外发'),
            ),
            h(
              'div',
              { style: S.row },
              h('span', { style: S.lab }, '试运行'),
              h('input', {
                type: 'checkbox',
                checked: !!配置.试运行,
                disabled: 忙,
                onChange: (e) => 切换试运行(e.target.checked),
              }),
              h('span', { style: S.dim }, '只记录不外发真实消息'),
            ),
            h(
              'div',
              { style: { ...S.row, alignItems: 'center' } },
              h('span', { style: S.lab }, '默认人设'),
              h(
                'select',
                {
                  style: { ...S.input, minWidth: 0, maxWidth: '100%', flex: '1 1 160px' },
                  value: 选人设 || 默认人设Id || '',
                  disabled: 忙,
                  onChange: (e) => 设选人设(e.target.value),
                },
                h('option', { value: '' }, '默认 / 未指定'),
                人设们.map((p) =>
                  h('option', { key: String(p.id || ''), value: String(p.id || '') },
                    String(p.name || p.id || '') + (String(p.id || '') === 默认人设Id ? '（当前）' : '')),
                ),
              ),
              按钮('切换默认人设', 切默认人设, false, 忙 || 脏, 脏 ? '有未保存改动，请先等待保存完成' : '将默认会话切换到此默认人设'),
              默认人设 ? h('span', { style: S.dim }, '当前：' + String(默认人设.name || 默认人设Id || '?')) : null,
              h('span', { style: { ...S.dim, flexBasis: '100%' } }, '仅切换默认会话；按聊绑定请到控制台「总览 → 状态与路由」设置'),
            ),
          ),
          h(
            'div',
            { style: S.card },
            h('div', { style: S.subH }, '健康摘要'),
            h(
              'div',
              { style: S.healthGrid },
              健康灯们.map((x) =>
                h(
                  'div',
                  { key: x.标, style: x.值 === false ? S.healthBoxBad : S.healthBox },
                  h('div', { style: S.healthLabel },
                    h('span', { style: S.dot(灯色(x.值)) }),
                    h('span', { style: { fontWeight: 600 } }, x.标),
                  ),
                  h('div', { style: x.值 === false ? S.bad : S.healthValue }, x.文),
                ),
              ),
            ),
            h('div', { style: { ...S.hint, marginTop: 6 } },
              '任一灯变红时，请打开 Web 控制台「运维与诊断」查看日志与窗口护航。'),
          ),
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
