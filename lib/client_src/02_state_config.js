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
