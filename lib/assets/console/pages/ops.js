// lib/assets/console/pages/ops.js — 运维与诊断
// 全屏合并实时日志、来源/范围/级别/模块/关键字过滤、实时内存与磁盘历史、
// 限时 DEBUG 10m 实时倒计时、Trace 右侧抽屉、诊断包复制/下载、选字保护、
// 快捷启停与副屏/弹子窗、Python 依赖、窗口护航与接口令牌、脱敏配置导入导出、关于与更新。
// 约定：所有动态文本统一走 ui.el()/textContent，绝不拼接 HTML 字符串。

let pageView = null
let depsOpenPref = null
let windowOpenPref = false
let ioOpenPref = false
let lastLogSignature = ''
let lastExportText = ''
let lastTraceObj = null
let lastTraceLoading = null
let lastTraceTitle = ''

function toNum(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function formatDuration(ms) {
  const n = toNum(ms, 0)
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`
}

function formatLogTs(ts) {
  if (ts === null || ts === undefined || ts === '') return ''
  if (typeof ts === 'string' && !/^\d+(?:\.\d+)?$/.test(ts.trim())) return ts
  const n = Number(ts)
  if (!Number.isFinite(n)) return String(ts)
  const d = new Date(n < 1e12 ? n * 1000 : n)
  try {
    return d.toLocaleTimeString('zh-CN', { hour12: false })
  } catch (error) {
    return String(ts)
  }
}

function intInput(ctx, key, defVal, min, max, width) {
  const { el, intInputProps } = ctx.ui
  const store = ctx.store
  const extra = width ? { style: { width: `${width}px` } } : null
  return el(
    'input',
    intInputProps(store.getConfig(), key, defVal, min, max, (v) => {
      store.markDirty({ [key]: v })
    }, extra),
  )
}

export function renderPage(container, ctx) {
  const ui = ctx.ui
  const store = ctx.store
  const { el, clearEl, SwitchRow, FieldRow, CollapsibleCard, formatBytes } = ui
  const state = store.getState()
  const data = state.data || {}
  const cfg = store.getConfig()
  const bridge = (data.桥接 && typeof data.桥接 === 'object') ? data.桥接 : {}
  const install = (bridge.安装 && typeof bridge.安装 === 'object') ? bridge.安装 : {}
  const depsReady = Boolean(bridge.python && !install.进行中 && !install.失败)
  const depsOpen = depsOpenPref === null ? !depsReady : depsOpenPref
  const mark = (patch) => store.markDirty(patch)

  const refs = { container }

  container.appendChild(
    el(
      'div',
      { class: 'page-header' },
      el('h1', null, '运维与诊断'),
      el('p', null, '实时日志、Trace 链路、限时 DEBUG、诊断包、快捷运维、底层参数与配置迁移。'),
    ),
  )

  // ---------- 1. 全屏合并实时日志 ----------
  const filter = state.logFilter || { source: 'all', scope: 'memory', level: 'ALL', mod: '', traceId: '', q: '', sinceMs: 0 }
  const logSummary = (data && data.日志摘要) || (state.logResult && state.logResult.meta) || {}

  refs.effectiveBadge = el('span', { class: 'badge' }, '')
  refs.debugInfo = el('span', { class: 'dim' }, '')
  refs.debugBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void toggleDebug() } },
    '临时开启 DEBUG 10m',
  )
  refs.diagRangeSelect = el(
    'select',
    {
      class: 'input',
      style: { width: '132px' },
      title: '诊断包时间范围',
      value: String(state.diagnosticMinutes != null ? state.diagnosticMinutes : 30),
      onChange: (e) => store.setDiagnosticMinutes(e.target.value),
    },
    ...([
      ['15', '最近 15 分钟'],
      ['30', '最近 30 分钟'],
      ['60', '最近 1 小时'],
      ['180', '最近 3 小时'],
      ['0', '全部（最近 300 行）'],
    ].map(([val, label]) => el('option', { value: val }, label))),
  )
  refs.copyDiagBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.buildDiagnostic('txt', false) } },
    '复制诊断包',
  )
  refs.txtDiagBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.buildDiagnostic('txt', true) } },
    '下载 .txt',
  )
  refs.jsonDiagBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.buildDiagnostic('json', true) } },
    '下载 .json',
  )
  refs.countLabel = el('span', { class: 'dim', style: { marginLeft: 'auto' } }, '共 0 条')

  refs.sourceButtons = {}
  const sourceBtn = (key, label) => {
    const btn = el(
      'button',
      {
        type: 'button',
        class: `chip-btn${(filter.source || 'all') === key ? ' active' : ''}`,
        onClick: () => store.setLogFilter({ source: key }),
      },
      label,
    )
    refs.sourceButtons[key] = btn
    return btn
  }
  refs.scopeButtons = {}
  const scopeBtn = (key, label) => {
    const active = key === 'disk' ? filter.scope === 'disk' : filter.scope !== 'disk'
    const btn = el(
      'button',
      {
        type: 'button',
        class: `chip-btn${active ? ' active' : ''}`,
        onClick: () => store.setLogFilter({ scope: key }),
      },
      label,
    )
    refs.scopeButtons[key] = btn
    return btn
  }

  refs.levelSelect = el(
    'select',
    {
      class: 'input',
      style: { width: '120px' },
      value: filter.level || 'ALL',
      onChange: (e) => store.setLogFilter({ level: e.target.value }),
    },
    ...([
      ['ALL', '级别: ALL'],
      ['WARN+', '级别: WARN+'],
      ['ERROR', '级别: ERROR'],
      ['WARN', '级别: WARN'],
      ['INFO', '级别: INFO'],
      ['DEBUG', '级别: DEBUG'],
    ].map(([val, label]) => el('option', { value: val }, label))),
  )
  refs.modInput = el('input', {
    class: 'input',
    style: { width: '130px' },
    placeholder: '模块过滤，如 outbox',
    value: filter.mod || '',
    onInput: (e) => store.setLogFilter({ mod: e.target.value }),
  })
  refs.searchInput = el('input', {
    class: 'input',
    style: { minWidth: '240px', flex: '1' },
    placeholder: '搜索关键字 / traceId / 聊天名...',
    value: filter.traceId || filter.q || '',
    onInput: (e) => {
      const v = String((e && e.target && e.target.value) || '')
      if (v.trim().toLowerCase().startsWith('tr_')) store.setLogFilter({ traceId: v, q: '' })
      else store.setLogFilter({ traceId: '', q: v })
    },
  })
  refs.refreshLogBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.refreshLogs() } },
    '刷新',
  )
  const clearLogBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => store.clearLogScreen() },
    '清屏',
  )

  refs.terminal = el('div', {
    class: 'log-terminal',
    onMouseDown: () => store.setSelecting(true),
    onMouseUp: () => {
      setTimeout(() => store.setSelecting(false), 0)
    },
    onMouseLeave: () => {
      setTimeout(() => store.setSelecting(false), 0)
    },
  })
  refs.olderWrap = el('div', { style: { display: 'flex', justifyContent: 'center', marginTop: '8px' } })
  refs.olderWrap.hidden = true
  refs.olderBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.loadOlderLogs() } },
    '加载更早历史日志...',
  )
  refs.olderWrap.appendChild(refs.olderBtn)
  refs.messageLine = el('div', { class: 'dim', style: { marginTop: '6px' } }, '')
  refs.messageLine.hidden = true

  const 日志卡 = el(
    'div',
    { class: 'card' },
    el(
      'div',
      { class: 'row', style: { marginBottom: '8px' } },
      el('span', { style: { fontSize: '13.5px', fontWeight: '700' } }, '运行日志'),
      refs.effectiveBadge,
      refs.debugBtn,
      refs.debugInfo,
      refs.diagRangeSelect,
      refs.copyDiagBtn,
      refs.txtDiagBtn,
      refs.jsonDiagBtn,
      refs.countLabel,
    ),
    el(
      'div',
      { class: 'row', style: { marginBottom: '6px' } },
      el('span', { class: 'dim' }, '来源'),
      sourceBtn('all', '合并时间线'),
      sourceBtn('errors', '仅错误 (0)'),
      sourceBtn('bridge', '桥接进程日志'),
      sourceBtn('host', '宿主日志'),
      el('span', { class: 'dim', style: { marginLeft: '8px' } }, '范围'),
      scopeBtn('memory', '实时内存'),
      scopeBtn('disk', '磁盘历史'),
    ),
    el(
      'div',
      { class: 'row', style: { marginBottom: '8px' } },
      refs.levelSelect,
      refs.modInput,
      refs.searchInput,
      refs.refreshLogBtn,
      clearLogBtn,
    ),
    refs.terminal,
    refs.olderWrap,
    refs.messageLine,
  )
  container.appendChild(日志卡)

  // Trace 右侧抽屉
  refs.traceMask = el('div', { class: 'trace-mask', onClick: () => store.exitTrace() })
  refs.traceTitle = el('strong', { style: { fontSize: '13.5px' } }, '链路追踪')
  refs.traceBody = el('div', { class: 'trace-drawer-body' })
  refs.traceDrawer = el(
    'div',
    { class: 'trace-drawer' },
    el(
      'div',
      { class: 'trace-drawer-head' },
      refs.traceTitle,
      el('button', { type: 'button', class: 'btn sm', onClick: () => store.exitTrace() }, '关闭'),
    ),
    refs.traceBody,
  )
  refs.traceMask.hidden = true
  refs.traceDrawer.hidden = true

  // ---------- 2. 快捷启停与连通测试 ----------
  refs.startBtn = el('button', { type: 'button', class: 'btn primary', onClick: () => { void store.startBridge() } }, '启动桥接')
  refs.stopBtn = el('button', { type: 'button', class: 'btn', onClick: () => { void store.stopBridge() } }, '停止桥接')
  refs.bridgeStatus = el('span', { class: 'dim' }, '')
  refs.reparkBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.reparkPopouts() } },
    '重新泊车副屏',
  )
  refs.ensureBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.ensurePopouts() } },
    '弹出缺失子窗',
  )
  refs.windowHint = el('span', { class: 'dim' }, '桥接运行后可一键重泊副屏或补弹独立子窗')
  refs.mainWinInfo = el('span', { class: 'dim' }, '')
  refs.testSendBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.testSend() } },
    '测：发到微信',
  )
  refs.testInboundBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.testInbound() } },
    '测：灌一条进会话',
  )

  const 快捷卡 = el(
    'div',
    { class: 'card' },
    el('div', { class: 'card-title' }, '快捷启停与连通测试'),
    el('div', { class: 'row' }, refs.startBtn, refs.stopBtn, refs.bridgeStatus),
    FieldRow({
      label: '窗口与副屏',
      children: el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, refs.reparkBtn, refs.ensureBtn, refs.windowHint),
    }),
    refs.mainWinInfo,
    el('div', { class: 'divider' }),
    el(
      'div',
      { class: 'row' },
      refs.testSendBtn,
      refs.testInboundBtn,
      el('span', { class: 'dim' }, '「发到微信」会真的发一条固定测试句。'),
    ),
    el(
      'div',
      { class: 'notice' },
      '正式用法：默认已屏蔽「文件传输助手」防回环；请在「群管与人设」绑定你的微信或群聊即可在微信里直接对话。',
    ),
  )
  container.appendChild(快捷卡)

  // ---------- 3. 环境与 Python 依赖（就绪默认折叠） ----------
  refs.depsStatus = el('span', { class: 'badge' }, '')
  refs.venvStatus = el('span', { class: 'dim' }, '')
  refs.wechatLibStatus = el('span', { class: 'dim' }, '')
  refs.pythonUsed = el('div', { class: 'notice' }, '')
  refs.installBtn = el(
    'button',
    { type: 'button', class: 'btn primary', onClick: () => { void store.installDeps() } },
    '装依赖（第一次几分钟）',
  )
  refs.interpreterInput = el('input', {
    class: 'input',
    style: { width: '380px', maxWidth: '100%' },
    value: cfg.解释器 || '',
    placeholder: '留空 = 自动找；或填一个已装好 wechatauto 的 python.exe',
    onInput: (e) => mark({ 解释器: e.target.value }),
  })
  refs.installProgressWrap = el('div', { style: { marginTop: '8px' } })
  refs.installStep = el('div', { class: 'dim', style: { marginBottom: '4px' } }, '')
  refs.installLog = el('div', { class: 'pre' }, '')
  refs.installProgressWrap.appendChild(refs.installStep)
  refs.installProgressWrap.appendChild(refs.installLog)
  refs.installFail = el('div', { class: 'err-text', style: { marginTop: '6px' } }, '')
  refs.installFail.hidden = true

  const 依赖卡 = CollapsibleCard({
    title: '环境与 Python 依赖',
    statusNode: refs.depsStatus,
    open: depsOpen,
    onToggle: (next) => {
      depsOpenPref = next
      if (typeof ctx.refresh === 'function') ctx.refresh()
    },
    children: el(
      'div',
      null,
      FieldRow({
        label: '虚拟环境',
        children: refs.venvStatus,
        desc: bridge.虚拟环境 || '',
      }),
      FieldRow({
        label: '微信自动化库',
        children: refs.wechatLibStatus,
      }),
      el(
        'div',
        { class: 'row' },
        refs.installBtn,
        el('span', { class: 'dim' }, '会用系统里的 Python 建一个独立环境，不动你别的环境。'),
      ),
      FieldRow({
        label: '解释器（可选）',
        children: refs.interpreterInput,
      }),
      refs.pythonUsed,
      refs.installProgressWrap,
      refs.installFail,
    ),
  })
  container.appendChild(依赖卡)

  // ---------- 4. 窗口护航与底层参数 ----------
  refs.windowStatus = el('span', { class: 'dim' }, '')
  refs.tokenInput = el('input', {
    class: 'input',
    style: { width: '220px' },
    type: 'password',
    value: state.tokenNewValue || '',
    placeholder: '留空 = 不校验（只建议本机）',
    onInput: (e) => store.setTokenValue(e.target.value),
  })
  refs.tokenClearBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => store.requestClearToken() },
    '清空令牌',
  )

  const 窗口卡 = CollapsibleCard({
    title: '窗口护航与底层参数',
    statusNode: refs.windowStatus,
    open: windowOpenPref,
    onToggle: (next) => {
      windowOpenPref = next
      if (typeof ctx.refresh === 'function') ctx.refresh()
    },
    children: el(
      'div',
      null,
      SwitchRow({
        label: '优先独立子窗',
        checked: cfg.优先独立子窗 !== false,
        onChange: (v) => mark({ 优先独立子窗: v }),
        desc: '先直发微信独立聊天子窗口，免切会话；按 chatId 精准匹配',
      }),
      SwitchRow({
        label: '启动时自动弹出独立子窗',
        checked: cfg.启动自动弹子窗 !== false,
        onChange: (v) => mark({ 启动自动弹子窗: v }),
        desc: '桥接启动或微信重启后，趁空闲自动把已绑定聊天弹为独立子窗并泊进副屏（主人手动关窗不强行重开）',
      }),
      SwitchRow({
        label: '主窗最小化时也自动弹子窗',
        checked: cfg.最小化自动弹子窗 !== false,
        onChange: (v) => mark({ 最小化自动弹子窗: v }),
        desc: '主窗最小化在任务栏时，空闲时仍按安全策略自动弹缺失的独立子窗（手动操作不受限）',
      }),
      SwitchRow({
        label: '主窗收在托盘时也自动弹子窗',
        checked: cfg.托盘隐藏自动弹子窗 !== false,
        onChange: (v) => mark({ 托盘隐藏自动弹子窗: v }),
        desc: '主窗收在托盘时，空闲时仍按安全策略自动弹缺失的独立子窗（手动操作不受限）',
      }),
      SwitchRow({
        label: '副屏常驻（防 UIA 假死）',
        checked: cfg.副屏常驻 !== false,
        onChange: (v) => mark({ 副屏常驻: v }),
        desc: '发完沉底常驻副屏，不最小化回托盘（配合 UIA 保活）',
      }),
      SwitchRow({
        label: '用户活跃避让（不抢鼠标）',
        checked: cfg.用户活跃避让 !== false,
        onChange: (v) => mark({ 用户活跃避让: v }),
        desc: '检测到主人正在动鼠标 / 打字时，先礼貌避让再发（独立子窗纯文字走纯后台零打扰免避让）',
      }),
      SwitchRow({
        label: '全屏游戏护航',
        checked: cfg.全屏护航 !== false,
        onChange: (v) => mark({ 全屏护航: v }),
        desc: '检测到前台在跑全屏游戏/应用时，只放行零抢焦点的独立子窗纯文字，暂缓发图与切主窗',
      }),
      el('div', { class: 'divider' }),
      FieldRow({
        label: '长轮询秒',
        children: intInput(ctx, '长轮询秒', 20, 0, 25, 80),
        desc: '秒；没消息时桥接最多挂这么久（0 = 立即返回，最大 25）',
      }),
      FieldRow({
        label: '主窗隐藏时等待空闲毫秒',
        children: intInput(ctx, '隐藏主窗弹子窗空闲毫秒', 8000, 1000, 60000, 100),
        desc: '主窗最小化/收在托盘时，等待用户空闲这么久再自动弹子窗（1000~60000 毫秒）',
      }),
      SwitchRow({
        label: '异常桌面通知',
        checked: cfg.异常桌面通知 !== false,
        onChange: (v) => mark({ 异常桌面通知: v }),
        desc: '桥接异常 / UIA 熔断时发桌面提醒；嫌吵可以关',
      }),
      FieldRow({
        label: '接口令牌',
        children: el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } }, refs.tokenInput, refs.tokenClearBtn),
        desc: '桥接与宿主 HTTP 通信校验令牌',
      }),
    ),
  })
  container.appendChild(窗口卡)

  // ---------- 5. 配置脱敏导出 / 安全导入 ----------
  refs.exportBtn = el(
    'button',
    {
      type: 'button',
      class: 'btn primary',
      onClick: async () => {
        ioOpenPref = true
        await store.exportSafeConfig()
        if (typeof ctx.refresh === 'function') ctx.refresh()
      },
    },
    '生成并复制脱敏配置',
  )
  refs.exportBox = el('div', null)
  refs.importTextarea = el('textarea', {
    class: 'input code',
    style: { width: '100%', height: '90px' },
    placeholder: '把别人分享或之前导出的脱敏配置 JSON 粘到这里…',
    value: state.safeImportText || '',
    onInput: (e) => store.setSafeImportText(e.target.value),
  })
  refs.importBtn = el(
    'button',
    { type: 'button', class: 'btn', onClick: () => { void store.importSafeConfig() } },
    '安全导入并立即生效',
  )

  const 迁移卡 = CollapsibleCard({
    title: '配置脱敏导出 / 安全导入',
    statusNode: el('span', { class: 'dim' }, '自动剥离密钥、主人身份与绑定，安全分享或迁移策略'),
    open: ioOpenPref,
    onToggle: (next) => {
      ioOpenPref = next
      if (typeof ctx.refresh === 'function') ctx.refresh()
    },
    children: el(
      'div',
      null,
      el(
        'div',
        { class: 'row' },
        refs.exportBtn,
        el('span', { class: 'dim' }, '只包含开关、节奏与多模态策略，绝不包含任何密钥、wxid 或群名'),
      ),
      refs.exportBox,
      el('div', { class: 'card-subtitle' }, '导入脱敏配置 JSON（仅覆写安全策略，本地密钥/主人/绑定保持不动）'),
      refs.importTextarea,
      el('div', { style: { marginTop: '6px' } }, refs.importBtn),
    ),
  })
  container.appendChild(迁移卡)

  // ---------- 6. 关于与检查更新 ----------
  refs.versionTitle = el('div', { style: { fontSize: '13.5px', fontWeight: '700' } }, '')
  refs.updateBtn = el(
    'button',
    { type: 'button', class: 'btn primary', onClick: () => { void store.checkUpdate() } },
    '检查更新',
  )
  refs.updateResult = el('div', { class: 'dim', style: { marginTop: '6px' } }, '')

  const 关于卡 = el(
    'div',
    { class: 'card', style: { lineHeight: '1.7' } },
    refs.versionTitle,
    el(
      'div',
      { class: 'dim', style: { marginTop: '6px', marginBottom: '10px' } },
      '把 DSH 里的 AI 伙伴和微信打通：读微信本地库收消息、UI 自动化发消息，支持收图看表情包、群聊上下文与日记、主人权限、群回复频率。不注入、不 hook、不改微信。',
    ),
    el(
      'div',
      { class: 'row', style: { marginTop: '4px' } },
      refs.updateBtn,
      el(
        'a',
        { href: 'https://github.com/jidesann-source/dsh-wechat-bridge-enhanced', target: '_blank', rel: 'noreferrer', style: { fontSize: '12.5px' } },
        '⭐ GitHub 增强发行仓',
      ),
      el(
        'a',
        { href: 'https://github.com/thawline/dsh-wechat-bridge', target: '_blank', rel: 'noreferrer', style: { fontSize: '12.5px', opacity: '0.8' } },
        '上游原仓',
      ),
      el(
        'a',
        { href: 'https://space.bilibili.com/490199152', target: '_blank', rel: 'noreferrer', style: { fontSize: '12.5px' } },
        '📺 B 站：「繼德」',
      ),
    ),
    refs.updateResult,
    el(
      'div',
      { class: 'dim', style: { marginTop: '10px', fontSize: '11.5px' } },
      '致谢：Python 那半的思路来自 wechatauto-replica；界面与宿主这半是为 DSH 重写的。',
    ),
  )
  container.appendChild(关于卡)

  container.appendChild(refs.traceMask)
  container.appendChild(refs.traceDrawer)

  // ---------- 工具与只读刷新 ----------
  function toggleDebug() {
    const cur = store.getState()
    const cd = store.getDebugCountdown(Date.now())
    const active = Boolean(cur.debugActive || cd.进行中)
    void store.setLogLevel(active ? 0 : 10)
  }

  function renderLogLine(item, idx) {
    const level = item && item.level ? String(item.level) : ''
    const color = level === 'ERROR'
      ? '#ff7d7d'
      : level === 'WARN'
        ? '#f5c451'
        : level === 'DEBUG'
          ? '#9aa3bd'
          : 'inherit'
    const children = []
    const rawDirect = item && item.raw != null ? String(item.raw) : ''
    if (!rawDirect) {
      if (item && item.ts) children.push(el('span', { class: 'log-ts' }, formatLogTs(item.ts)))
      if (level) children.push(el('span', { class: `log-level ${level}` }, level))
      if (item && item.mod) children.push(el('span', { class: 'log-mod' }, String(item.mod)))
    }
    const raw = rawDirect || String((item && item.msg) || '')
    const re = /\[trace=([A-Za-z0-9_-]+)\]|\[(tr_[A-Za-z0-9_-]+)\]/g
    let cursor = 0
    let hit = null
    let safety = 0
    while ((hit = re.exec(raw)) && safety < 200) {
      safety += 1
      if (hit.index > cursor) children.push(raw.slice(cursor, hit.index))
      const tid = hit[1] || hit[2]
      children.push(
        el(
          'button',
          {
            type: 'button',
            class: 'log-trace',
            title: `查看链路 ${tid}`,
            style: { border: 'none', background: 'transparent', padding: '0', font: 'inherit', cursor: 'pointer' },
            onClick: (e) => {
              if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
              void store.fetchTrace(tid)
            },
          },
          `[${tid}]`,
        ),
      )
      cursor = hit.index + hit[0].length
    }
    if (cursor < raw.length) children.push(raw.slice(cursor))
    if (!children.length) children.push(raw)
    return el(
      'div',
      {
        key: `${(item && item.source) || ''}-${(item && item.seq) || idx}-${idx}`,
        class: 'log-line',
        style: { color },
      },
      ...children,
    )
  }

  function updateLogsPanel(s) {
    const curFilter = s.logFilter || filter
    const result = s.logResult || {}
    const items = Array.isArray(result.items) ? result.items : []
    const logSummaryNow = (s.data && s.data.日志摘要) || result.meta || {}
    const effectiveLevel = String(logSummaryNow.effectiveLevel || ((s.data && s.data.配置 && s.data.配置.日志级别) || 'INFO')).toUpperCase()
    const errorCount = toNum(logSummaryNow.recentErrorCount, 0)
    const hostLogBytes = toNum(logSummaryNow.hostLogBytes, 0)
    const bridgeLogBytes = toNum(logSummaryNow.bridgeLogBytes, 0)
    const hasSummary = Boolean(logSummaryNow && typeof logSummaryNow === 'object')
    const curSource = String(curFilter.source || 'all')

    refs.effectiveBadge.textContent = `当前 ${effectiveLevel}`
    const cd = store.getDebugCountdown(toNum(s.nowMs, Date.now()))
    const debugRemain = Math.max(0, Math.floor(toNum(s.调试剩余秒 != null ? s.调试剩余秒 : cd.剩余秒, 0)))
    const debugActive = Boolean(s.debugActive || cd.进行中)
    const mm = String(Math.floor(debugRemain / 60)).padStart(2, '0')
    const ss = String(debugRemain % 60).padStart(2, '0')
    refs.debugInfo.textContent = `调试剩余秒 ${debugRemain}s（${mm}:${ss}）`
    refs.debugBtn.disabled = Boolean(s.debugBusy)
    refs.debugBtn.textContent = debugActive
      ? `DEBUG 生效中（剩余 ${mm}:${ss}）· 点此提前关闭`
      : '临时开启 DEBUG 10m'

    const diagBusy = Boolean(s.diagnosticBusy)
    refs.copyDiagBtn.disabled = diagBusy
    refs.copyDiagBtn.textContent = diagBusy ? '生成中…' : '复制诊断包'
    refs.diagRangeSelect.disabled = diagBusy
    const diagMinutes = s.diagnosticMinutes != null ? String(s.diagnosticMinutes) : '30'
    if (document.activeElement !== refs.diagRangeSelect) refs.diagRangeSelect.value = diagMinutes
    refs.txtDiagBtn.disabled = diagBusy
    refs.jsonDiagBtn.disabled = diagBusy

    const sourceLabels = {
      all: '合并时间线',
      errors: `仅错误 (${errorCount})`,
      bridge: hasSummary ? `桥接进程日志 (${formatBytes(bridgeLogBytes)})` : '桥接进程日志',
      host: hasSummary ? `宿主日志 (${formatBytes(hostLogBytes)})` : '宿主日志',
    }
    for (const key of Object.keys(refs.sourceButtons)) {
      const btn = refs.sourceButtons[key]
      btn.textContent = sourceLabels[key] || key
      btn.classList.toggle('active', curSource === key)
    }
    refs.scopeButtons.memory.classList.toggle('active', curFilter.scope !== 'disk')
    refs.scopeButtons.disk.classList.toggle('active', curFilter.scope === 'disk')

    if (document.activeElement !== refs.levelSelect) refs.levelSelect.value = curFilter.level || 'ALL'
    if (document.activeElement !== refs.modInput) refs.modInput.value = curFilter.mod || ''
    if (document.activeElement !== refs.searchInput) refs.searchInput.value = curFilter.traceId || curFilter.q || ''

    refs.refreshLogBtn.disabled = Boolean(s.logLoading)
    refs.refreshLogBtn.textContent = s.logLoading ? '刷新中…' : '刷新'
    refs.olderWrap.hidden = !(curFilter.scope === 'disk' && result.hasMore)
    refs.olderBtn.disabled = Boolean(s.logLoading)
    refs.olderBtn.textContent = s.logLoading ? '加载中…' : '加载更早历史日志...'

    const hostLogs = Array.isArray(s.data && s.data.日志) ? s.data.日志 : []
    const procLogs = Array.isArray(s.data && s.data.桥接 && s.data.桥接.进程日志) ? s.data.桥接.进程日志 : []
    let fallbackEntries = []
    if (!items.length) {
      let lines = []
      if (curSource === 'host') lines = hostLogs.slice()
      else if (curSource === 'bridge') lines = procLogs.slice()
      else if (curSource === 'errors') {
        lines = [...hostLogs, ...procLogs].filter((x) => /\[(WARN|ERROR)\]|⚠|失败|异常|出错|超时/.test(String(x || '')))
      } else lines = [...hostLogs, ...procLogs]
      fallbackEntries = lines.map((raw, i) => ({ raw: String(raw == null ? '' : raw), source: 'host', level: '', mod: '', traceId: '', seq: i }))
    }
    const totalCount = result.totalMatched != null ? toNum(result.totalMatched, 0) : (items.length || fallbackEntries.length)
    refs.countLabel.textContent = `共 ${totalCount} 条`

    const msg = [s.logMessage, s.diagnosticMessage].filter(Boolean).join(' · ')
    refs.messageLine.textContent = msg
    refs.messageLine.hidden = !msg

    if (store.isSelecting()) return
    const sigParts = [
      curSource,
      curFilter.scope || 'memory',
      curFilter.level || 'ALL',
      curFilter.mod || '',
      curFilter.traceId || '',
      curFilter.q || '',
      curFilter.sinceMs != null ? String(curFilter.sinceMs) : '',
      s.logMessage || '',
      s.diagnosticMessage || '',
      String(items.length),
      String(fallbackEntries.length),
      items.map((x) => `${x.source || ''}:${x.seq || ''}:${x.ts || ''}:${x.level || ''}:${x.mod || ''}:${x.raw != null ? x.raw : (x.msg || '')}`).join('\u0001'),
      fallbackEntries.map((x) => x.raw).join('\u0001'),
    ]
    const sig = sigParts.join('\u0002')
    if (sig === lastLogSignature) return
    lastLogSignature = sig

    const scrollTop = refs.terminal.scrollTop
    clearEl(refs.terminal)
    const entries = items.length ? items : fallbackEntries
    if (!entries.length) {
      refs.terminal.appendChild(el('div', { class: 'log-empty' }, s.logMessage || '（还没有日志）'))
    } else {
      entries.forEach((item, idx) => refs.terminal.appendChild(renderLogLine(item, idx)))
    }
    refs.terminal.scrollTop = scrollTop
  }

  function renderTraceBody(trace, loading, curFilter) {
    const title = `链路追踪 ${(trace && trace.traceId) || (curFilter && curFilter.traceId) || ''}`
    const show = Boolean(trace || loading)
    refs.traceMask.hidden = !show
    refs.traceDrawer.hidden = !show
    if (!show) return
    if (lastTraceObj === trace && lastTraceLoading === loading && lastTraceTitle === title) return
    lastTraceObj = trace
    lastTraceLoading = loading
    lastTraceTitle = title
    refs.traceTitle.textContent = title
    clearEl(refs.traceBody)
    if (loading && !trace) {
      refs.traceBody.appendChild(el('div', { class: 'dim' }, '正在加载链路…'))
      return
    }
    if (!trace) return
    if (trace.说) refs.traceBody.appendChild(el('div', { class: 'dim', style: { marginBottom: '8px' } }, String(trace.说)))
    const summary = (trace.summary && typeof trace.summary === 'object') ? trace.summary : {}
    const stages = Object.entries(summary.stages || {})
    refs.traceBody.appendChild(
      el(
        'div',
        { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px' } },
        el('span', { class: 'badge accent' }, `总耗时 ${formatDuration(summary.e2eMs)}`),
        ...stages.map(([stage, ms]) => el('span', { class: 'badge' }, `${stage} ${formatDuration(ms)}`)),
      ),
    )
    const steps = Array.isArray(trace.steps)
      ? trace.steps
      : Array.isArray(trace.events)
        ? trace.events
        : Array.isArray(trace.items)
          ? trace.items
          : Array.isArray(trace.timeline)
            ? trace.timeline
            : []
    if (steps.length) {
      for (const step of steps) {
        const wrap = el('div', { class: 'trace-step' })
        if (typeof step === 'string') {
          wrap.appendChild(el('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, step))
        } else if (step && typeof step === 'object') {
          const meta = []
          if (step.ts || step.time) meta.push(formatLogTs(step.ts || step.time))
          if (step.level) meta.push(String(step.level))
          if (step.mod || step.module) meta.push(String(step.mod || step.module))
          if (meta.length) {
            wrap.appendChild(el('div', { class: 'dim' }, meta.join(' · ')))
          }
          const text = step.raw != null ? String(step.raw) : (step.msg != null ? String(step.msg) : JSON.stringify(step))
          wrap.appendChild(el('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, text))
        }
        refs.traceBody.appendChild(wrap)
      }
    } else {
      let pretty = ''
      try { pretty = JSON.stringify(trace, null, 2) } catch (error) { pretty = String(trace) }
      refs.traceBody.appendChild(el('div', { class: 'pre' }, pretty))
    }
  }

  function updateTracePanel(s) {
    renderTraceBody(s.trace, Boolean(s.traceLoading), s.logFilter || filter)
  }

  function updateQuick(s) {
    const curData = s.data || {}
    const curBridge = (curData.桥接 && typeof curData.桥接 === 'object') ? curData.桥接 : {}
    const health = (curData.健康 && typeof curData.健康 === 'object') ? curData.健康 : {}
    const running = Boolean(curBridge.运行中)
    refs.startBtn.disabled = Boolean(s.busy || running || !curBridge.python)
    refs.stopBtn.disabled = Boolean(s.busy || !running)
    refs.bridgeStatus.textContent = running
      ? '桥接运行中，日志见上方'
      : curBridge.python
        ? '可以启动了'
        : '先装依赖或填一个能用的解释器'
    refs.reparkBtn.hidden = !running
    refs.ensureBtn.hidden = !running
    refs.reparkBtn.disabled = Boolean(s.busy)
    refs.ensureBtn.disabled = Boolean(s.busy)
    refs.windowHint.textContent = running
      ? '桥接运行中：可一键重泊副屏或补弹独立子窗'
      : '桥接运行后可一键重泊副屏或补弹独立子窗'
    const coords = health.主窗口坐标
    refs.mainWinInfo.textContent = coords
      ? `当前主窗：${coords.宽}×${coords.高} @ (${coords.左}, ${coords.上})`
      : ''
    refs.testSendBtn.disabled = Boolean(s.busy)
    refs.testInboundBtn.disabled = Boolean(s.busy)
  }

  function updateDeps(s) {
    const curData = s.data || {}
    const curBridge = (curData.桥接 && typeof curData.桥接 === 'object') ? curData.桥接 : {}
    const curInstall = (curBridge.安装 && typeof curBridge.安装 === 'object') ? curBridge.安装 : {}
    const ready = Boolean(curBridge.python && !curInstall.进行中 && !curInstall.失败)
    if (curInstall.进行中) {
      refs.depsStatus.textContent = '● 正在安装依赖…'
      refs.depsStatus.className = 'badge warn'
    } else if (curInstall.失败) {
      refs.depsStatus.textContent = '✕ 安装失败'
      refs.depsStatus.className = 'badge err'
    } else if (ready) {
      refs.depsStatus.textContent = '✓ 已就绪'
      refs.depsStatus.className = 'badge ok'
    } else {
      refs.depsStatus.textContent = '○ 未就绪，请先装依赖或指定解释器'
      refs.depsStatus.className = 'badge warn'
    }
    refs.venvStatus.textContent = curBridge.venv就绪 ? '✓ 已建好' : '还没建（用现成解释器就不需要）'
    refs.venvStatus.className = curBridge.venv就绪 ? 'ok-text' : 'dim'
    refs.wechatLibStatus.textContent = curBridge.python
      ? (curBridge.依赖就绪 ? '✓ 已验证' : '（会用现成的解释器）')
      : '（还没就绪）'
    refs.wechatLibStatus.className = curBridge.python ? 'ok-text' : 'dim'
    refs.installBtn.disabled = Boolean(s.busy || curInstall.进行中)
    refs.installBtn.textContent = curInstall.进行中 ? '正在装…' : '装依赖（第一次几分钟）'
    refs.pythonUsed.textContent = `实际在用的：${curBridge.python || '（还没有）'}`
    const logs = Array.isArray(curInstall.日志) ? curInstall.日志 : []
    refs.installProgressWrap.hidden = !(curInstall.进行中 || logs.length)
    refs.installStep.textContent = `进度：${curInstall.步骤 || ''}`
    refs.installLog.textContent = logs.join('\n') || '（还没输出）'
    refs.installFail.hidden = !curInstall.失败
    refs.installFail.textContent = curInstall.失败 ? `失败：${curInstall.失败}` : ''
    if (document.activeElement !== refs.interpreterInput) {
      const curCfg = (s.data && s.data.配置) || {}
      refs.interpreterInput.value = curCfg.解释器 || ''
    }
  }

  function updateWindow(s) {
    const curCfg = (s.data && s.data.配置) || {}
    const pollRaw = curCfg.长轮询秒
    const pollVal = Number(pollRaw)
    if (Number.isFinite(pollVal) && pollVal === 0) {
      refs.windowStatus.textContent = '窗口/副屏设置 · 长轮询关闭（立即返回）'
    } else {
      refs.windowStatus.textContent = `窗口/副屏设置 · 长轮询 ${Number.isFinite(pollVal) ? pollVal : 20} 秒`
    }
    if (s.tokenClearRequested) {
      refs.tokenInput.placeholder = '保存后将清空令牌'
    } else if (curCfg.令牌) {
      refs.tokenInput.placeholder = '已设置（留空表示不修改）'
    } else {
      refs.tokenInput.placeholder = '留空 = 不校验（只建议本机）'
    }
    refs.tokenClearBtn.hidden = !(curCfg.令牌 && !s.tokenClearRequested)
    if (document.activeElement !== refs.tokenInput) {
      const nextVal = String(s.tokenNewValue || '')
      if (refs.tokenInput.value !== nextVal) refs.tokenInput.value = nextVal
    }
  }

  function updateIO(s) {
    refs.exportBtn.disabled = Boolean(s.busy)
    refs.importBtn.disabled = Boolean(s.busy || !String(s.safeImportText || '').trim())
    const exportText = String(s.safeExportText || '')
    if (exportText !== lastExportText) {
      lastExportText = exportText
      clearEl(refs.exportBox)
      if (exportText) {
        refs.exportBox.appendChild(
          el('textarea', {
            class: 'input code',
            style: { width: '100%', height: '110px', marginBottom: '8px' },
            readOnly: true,
            value: exportText,
          }),
        )
      }
    }
    if (document.activeElement !== refs.importTextarea) {
      const nextVal = String(s.safeImportText || '')
      if (refs.importTextarea.value !== nextVal) refs.importTextarea.value = nextVal
    }
  }

  function updateAbout(s) {
    const version = (s.data && s.data.版本) || '?'
    refs.versionTitle.textContent = `关于 · 通到微信 v${version}`
    refs.updateBtn.disabled = Boolean(s.updateChecking)
    refs.updateBtn.textContent = s.updateChecking ? '查着…' : '检查更新'
    const info = s.updateInfo
    clearEl(refs.updateResult)
    if (info && typeof info === 'object') {
      const text = info.ok
        ? (info.有更新
          ? `有新版本：v${info.最新}（你现在 v${info.当前}）。请前往 GitHub 增强发行仓下载最新 Release 或更新包，再重启 DSH。`
          : `已经是最新版本：v${info.当前}`)
        : `没查成：${info.说 || ''}`
      refs.updateResult.appendChild(el('div', { class: info.ok ? (info.有更新 ? 'warn-text' : 'ok-text') : 'err-text' }, text))
    }
  }

  function update(s, curCtx) {
    const groups = [
      () => updateLogsPanel(s),
      () => updateTracePanel(s),
      () => updateQuick(s),
      () => updateDeps(s),
      () => updateWindow(s),
      () => updateIO(s),
      () => updateAbout(s),
    ]
    for (const fn of groups) {
      try { fn() } catch (error) {}
    }
    void curCtx
  }

  pageView = { container, update }
  update(store.getState(), ctx)

  if (typeof store.startLogPolling === 'function') store.startLogPolling()
}

export function refreshStatusWidgets(container, ctx) {
  if (!pageView || pageView.container !== container) return
  try {
    pageView.update(ctx.store.getState(), ctx)
  } catch (error) {}
}

export default { renderPage, refreshStatusWidgets }
