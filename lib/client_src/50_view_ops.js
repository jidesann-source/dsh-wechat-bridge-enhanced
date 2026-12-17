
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
