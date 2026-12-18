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
