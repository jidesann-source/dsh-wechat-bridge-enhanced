// lib/assets/console/pages/capabilities.js — 能力与集成
// 说话与表情、表情包原生发送与偷图策略（含待审池跳转工作台）、网页版画图 CDP、
// 视觉看图与语音听写、画图与多模态底层参数折叠卡、B 站看片登录折叠扩展卡。
// 约定：所有动态文本统一走 ui.el()/textContent，绝不拼接 HTML 字符串。

const BILI_QR_RE = /^data:image\/(?:svg\+xml|png|jpeg|webp);/i

const 推荐反重力模型 = [
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low · 最省额推荐)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
]

let pageView = null
let bottomOpen = false
let biliOpen = false
let lastStolenFetchAt = 0

function toNum(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function intInput(ctx, key, defVal, min, max, width) {
  const { el, intInputProps } = ctx.ui
  const store = ctx.store
  const extra = width ? { style: { width: `min(${width}px, 100%)`, maxWidth: '100%' } } : null
  return el(
    'input',
    intInputProps(store.getConfig(), key, defVal, min, max, (v) => {
      store.markDirty({ [key]: v })
    }, extra),
  )
}

function kTok(n) {
  const v = toNum(n, 0)
  return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v)
}

export function renderPage(container, ctx) {
  const ui = ctx.ui
  const store = ctx.store
  const { el, clearEl, SwitchRow, FieldRow, CommaListInput, CollapsibleCard, parseAcpStatusSnapshot } = ui
  const state = store.getState()
  const data = state.data || {}
  const cfg = store.getConfig()
  const mark = (patch, rerender) => {
    store.markDirty(patch)
    if (rerender && typeof ctx.refresh === 'function') ctx.refresh()
  }

  const refs = { container }
  const 子页 = (state.capsSub === 'draw' || state.capsSub === 'visual' || state.capsSub === 'bili') ? state.capsSub : 'chat'
  const 根 = el('div', null)

  根.appendChild(
    el(
      'div',
      { class: 'page-header' },
      el('h1', null, '能力与集成'),
      el('p', null, '聊天与表情 / 画图 / 视觉与语音 / B 站集成：四枚子标签按领域拆分，低频参数默认折叠。'),
    ),
  )
  根.appendChild(
    ui.Subtabs({
      items: [
        { key: 'chat', label: '聊天与表情' },
        { key: 'draw', label: '画图（Gemini Web）' },
        { key: 'visual', label: '视觉与语音' },
        { key: 'bili', label: 'B 站集成' },
      ],
      active: 子页,
      onSelect: (k) => store.setCapsSub(k),
    }),
  )

  // ---------- 1. 说话与表情 ----------
  const 说话卡 = el(
    'div',
    { class: 'card', 'data-card-key': 'cap-chat' },
    el('div', { class: 'card-title' }, '说话与表情'),
    SwitchRow({
      label: '内置聊天基座',
      checked: cfg.内置聊天基座 !== false,
      onChange: (v) => mark({ 内置聊天基座: v }),
      desc: '工作区无 AGENTS.md 时首轮自动注入零 AI 味聊天准则与工具用法（已有完整 AGENTS.md 自动让位，零 token 消耗）',
    }),
    FieldRow({
      label: '单轮最多发条数',
      children: intInput(ctx, '单轮最多发条数', 0, 0, 30),
      desc: '0 = 不限制；防止单轮连续调 wx_say 刷屏',
    }),
    SwitchRow({
      label: '表情标记',
      checked: cfg.表情标记 !== false,
      onChange: (v) => mark({ 表情标记: v }),
      desc: '把 [表情: 描述] 按宿主表情库换成真图；关掉就原样发',
    }),
    FieldRow({
      label: '表情包轻推间隔（轮）',
      children: intInput(ctx, '表情包轻推轮数', 4, 0, 30),
      desc: '0 = 关闭；每隔 N 轮无图回复自动给模型附 6~8 个现成表情候选（优先回流本群刚偷来的图），1 步直发',
    }),
  )

  // ---------- 2. 表情包原生发送与偷图策略 ----------
  const 偷图模式值 = String(cfg.偷图模式 || 'auto')
  const 转Gif开 = cfg.表情包转GIF发送 !== false

  const pendingBtn = el(
    'button',
    {
      type: 'button',
      class: 'banner info',
      style: { width: '100%', cursor: 'pointer', fontWeight: 700, justifyContent: 'center', marginBottom: '8px' },
      onClick: () => ctx.openWorkbench('pending'),
    },
    '待审池 0 张 · 去工作台审核 →',
  )
  pendingBtn.hidden = true
  refs.pendingBtn = pendingBtn
  refs.stolenStats = el('div', { class: 'dim', style: { marginBottom: '6px' } }, '')
  refs.stolenMsg = el('div', { class: 'dim', style: { marginBottom: '8px' } }, '')
  refs.stolenMsg.hidden = true

  const 偷图卡 = el(
    'div',
    { class: 'card', 'data-card-key': 'cap-meme' },
    el('div', { class: 'card-title' }, el('span', null, '表情包原生发送与偷图策略')),
    pendingBtn,
    refs.stolenStats,
    refs.stolenMsg,
    SwitchRow({
      label: '表情包以原生 GIF 表情发送',
      checked: 转Gif开,
      onChange: (v) => mark({ 表情包转GIF发送: v }, true),
      desc: '原图库一字节不动，出站前自动按需转标准 GIF + 哈希缓存，走微信原生表情气泡（无白框、保留透明底、群友可直接收藏）',
    }),
    el('div', { class: 'divider' }),
    FieldRow({
      label: '偷表情包模式',
      children: el(
        'select',
        {
          class: 'input',
          style: { width: 'min(220px, 100%)', maxWidth: '100%' },
          value: 偷图模式值,
          onChange: (e) => mark({ 偷图模式: e.target.value }, true),
        },
        el('option', { value: 'auto' }, '自动（主动偷 + 群热图自动偷）'),
        el('option', { value: 'manual' }, '仅主动（对话中按需偷图）'),
        el('option', { value: 'off' }, '关闭偷图'),
      ),
      desc: '支持 MD5 强去重、精炼短标题、轻推优先回流反杀群友；偷来的图统一存入「我的收藏」图库；已接入 AI 偏好硬质检与删图 MD5 永久拉黑',
    }),
    el('div', { class: 'divider' }),
    ui.Fold({
      key: 'cap-meme-details',
      title: '表情包与偷图细节参数',
      statusNode: el('span', { class: 'dim' }, '双帧兼容 · 自动偷阈值 · 每日上限 · 待审池'),
      children: el(
        'div',
        null,
        转Gif开
          ? SwitchRow({
              label: '双帧静态 GIF 兼容',
              checked: cfg.表情包GIF双帧兼容 !== false,
              onChange: (v) => mark({ 表情包GIF双帧兼容: v }),
              desc: '静态图转 2 帧同画面（肉眼完全静止）100% 触发 PC 微信原生表情气泡；若单帧已生效可关闭',
            })
          : null,
        偷图模式值 === 'auto'
          ? FieldRow({
              label: '群热图自动偷阈值（人）',
              children: intInput(ctx, '热图自动偷阈值', 2, 2, 10),
              desc: '同一群里同一张图被 ≥N 个不同人发过（或累计 ≥N+1 次）即静默自动收进图库',
            })
          : null,
        偷图模式值 !== 'off'
          ? FieldRow({
              label: '每日偷图上限（张）',
              children: intInput(ctx, '偷图每日上限', 10, 0, 50),
              desc: '0 = 不限；防止热闹群聊把「我的收藏」灌爆',
            })
          : null,
        偷图模式值 !== 'off'
          ? SwitchRow({
              label: '静态梗图也可偷',
              checked: cfg.静态梗图可偷 !== false,
              onChange: (v) => mark({ 静态梗图可偷: v }),
              desc: '群友发的普通静态梗图/小尺寸表情图片（非长截图）也自动发短引用，支持偷图与复读',
            })
          : null,
        偷图模式值 !== 'off'
          ? SwitchRow({
              label: '偷图先入待审池（需我点头才进正式图库）',
              checked: cfg.偷图需审核 === true,
              onChange: (v) => mark({ 偷图需审核: v }),
              desc: '开启后偷到的图先暂存待审池，逐张确认才写入正式图库；拒绝时可同步 MD5 永久拉黑',
            })
          : null,
      ),
    }),
  )

  // ---------- 3. 网页版画图（Gemini Web · CDP） ----------
  refs.drawBadge = el('span', { class: 'badge' }, '未启用')
  refs.drawPauseBox = el('div', { class: 'banner warn', style: { marginBottom: '10px' } })
  refs.drawPauseBox.hidden = true
  refs.videoQuota = el('div', { class: 'dim', style: { marginBottom: '10px' } }, '')
  refs.drawQueueBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.clearDrawQueue() } },
    '清空排队（0）',
  )
  refs.drawHealth = el('span', { class: 'dim' }, '')
  refs.drawError = el('span', { class: 'dim' }, '')
  refs.drawMainBtn = el(
    'button',
    {
      type: 'button',
      class: 'btn primary',
      onClick: () => {
        const 画图态 = (store.getState().data || {}).画图 || {}
        const 已连通 = Boolean(画图态.lastHealth && 画图态.lastHealth.online === true)
        if (已连通) void store.detectDrawStatus()
        else void store.launchDrawBrowser()
      },
    },
    '启动专用 Chrome',
  )
  const drawActionBtns = [
    refs.drawMainBtn,
    el('button', { type: 'button', class: 'btn sm', onClick: () => { void store.focusDrawWindow() } }, '拉回主屏'),
    el('button', { type: 'button', class: 'btn sm', onClick: () => { void store.parkDrawWindow() } }, '停靠 3 号屏'),
    el('button', { type: 'button', class: 'btn sm', onClick: () => { void store.resumeDrawQueue(false) } }, '恢复画图队列'),
    refs.drawQueueBtn,
  ]
  refs.drawActionBtns = drawActionBtns
  refs.drawMaintStatus = el('span', { class: 'dim' }, '空闲')
  const 画图维护折叠 = ui.Fold({
    key: 'cap-draw-maint',
    title: '浏览器窗口与队列维护',
    statusNode: refs.drawMaintStatus,
    desc: '拉回主屏 · 停靠 3 号屏 · 恢复 / 清空队列',
    children: el('div', { class: 'row', style: { marginBottom: '0' } }, ...drawActionBtns.slice(1)),
  })
  refs.drawMaintFold = 画图维护折叠

  const 画图卡 = el(
    'div',
    { class: 'card', 'data-card-key': 'cap-draw' },
    el(
      'div',
      { class: 'card-title', style: { justifyContent: 'space-between' } },
      el('span', null, '网页版画图（Gemini Web · CDP）'),
      refs.drawBadge,
    ),
    refs.drawPauseBox,
    SwitchRow({
      label: '启用 wx_draw 画图',
      checked: cfg.允许画图 === true,
      onChange: (v) => mark({ 允许画图: v }),
      desc: '主人与群友均可喊画，底层单飞排队（并发 1），成图走普通高清图片并遵循全屏护航与试运行',
    }),
    refs.videoQuota,
    FieldRow({
      label: '网页模型模式',
      children: el(
        'select',
        {
          class: 'input',
          style: { width: 'min(210px, 100%)', maxWidth: '100%' },
          value: cfg.画图模型模式 || 'fast',
          onChange: (e) => mark({ 画图模型模式: e.target.value }),
        },
        el('option', { value: 'fast' }, '日常帮助（4 Hydrogen，省耗时）'),
        el('option', { value: 'auto' }, '自动模式'),
        el('option', { value: 'pro' }, '更深入的分析（4 Neon · 最高档）'),
        el('option', { value: 'keep' }, '保持网页当前模式不切换'),
      ),
      desc: '每次开新对话后自动切到所选模式，失败则静默沿用当前模式',
    }),
    FieldRow({
      label: '群友每日视频总上限（默认 5）',
      children: intInput(ctx, '群友每日视频上限', 5, 0, 50),
      desc: '0~50 次（0 = 禁止群友生视频；主人不限次）',
    }),
    el('div', { class: 'divider' }),
    el('div', { class: 'row', style: { marginBottom: '0' } }, refs.drawMainBtn, refs.drawHealth, refs.drawError),
    画图维护折叠,
  )

  // ---------- 4. 视觉看图与语音听写 ----------
  const 看图开 = cfg.看图 !== false
  const 语音开 = cfg.语音转文字 === true
  const 走宿主 = cfg.视觉走宿主账号 !== false
  const 反重力看图开 = cfg.反重力看图 !== false
  const 有反重力人设 = Array.isArray(cfg.人设列表) && cfg.人设列表.some((p) => p && p.engine === 'agy')
  const 反重 = (data && data.反重力) || {}
  const 反重力模型 = String(cfg.反重力模型 || 'gemini-4-hydrogen-low').trim()

  refs.hostBadge = el('span', { class: 'badge' }, '')
  refs.agyQuota = el('span', { class: 'dim' }, '')
  refs.agyRefreshBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.refreshAgyQuota() } },
    '刷新额度',
  )
  refs.acpBoard = el('div', { class: 'card sub-card', style: { margin: '0 0 8px', display: 'flex', flexDirection: 'column', gap: '5px' } })
  refs.acpBoard.hidden = true

  const 反重力模型输入 = el('input', {
    class: 'input',
    style: { width: 'min(190px, 100%)', maxWidth: '100%' },
    value: 反重力模型,
    placeholder: 'gemini-4-hydrogen-low',
    onInput: (e) => mark({ 反重力模型: e.target.value }),
  })
  const 反重力模型下拉 = el(
    'select',
    {
      class: 'input',
      style: { width: 'min(240px, 100%)', maxWidth: '100%' },
      value: 推荐反重力模型.some((x) => x.id === 反重力模型) ? 反重力模型 : '__custom__',
      onChange: (e) => {
        const v = e.target.value
        if (v === '__custom__') {
          try { 反重力模型输入.focus() } catch (error) {}
          return
        }
        mark({ 反重力模型: v })
      },
    },
    ...推荐反重力模型.map((m) => el('option', { value: m.id }, m.label)),
    el('option', { value: '__custom__' }, '自定义模型 ID…'),
  )

  refs.llmTestBtn = el(
    'button',
    { type: 'button', class: 'btn sm', onClick: () => { void store.testLlm() } },
    '测试 DSH 账号通道（不发微信）',
  )
  refs.llmTestResult = el('span', { class: 'dim' }, '2 秒验证 DSH 账号直连是否畅通')

  const 反重力子卡 =
    (看图开 || 有反重力人设)
      ? el(
          'div',
          { class: 'card sub-card' },
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' } },
            el('span', { style: { fontSize: '12.5px', fontWeight: '700' } }, '反重力强多模态看图 / ACP 人设（Gemini 4）'),
            refs.agyQuota,
            refs.agyRefreshBtn,
          ),
          refs.acpBoard,
          看图开
            ? SwitchRow({
                label: '优先用反重力看图',
                checked: 反重力看图开,
                onChange: (v) => mark({ 反重力看图: v }, true),
                desc: '看图与反重力人设共用 5h/周保底水位；硬锁禁超额计费，触底或报错无缝回落 DSH（人设回落同人设 DSH 引擎）',
              })
            : null,
          (看图开 && 反重力看图开) || 有反重力人设
            ? FieldRow({
                label: '反重力模型',
                children: el(
                  'div',
                  { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
                  反重力模型下拉,
                  反重力模型输入,
                ),
                desc: 'Gemini 池与 Claude 池独立；强制会话级关闭超额付费（useG1Credits=false）',
              })
            : null,
        )
      : null

  const 视觉卡 = el(
    'div',
    { class: 'card', 'data-card-key': 'cap-visual' },
    el(
      'div',
      { class: 'card-title' },
      el('span', null, '视觉看图与语音听写'),
      refs.hostBadge,
    ),
    SwitchRow({
      label: '识图',
      checked: 看图开,
      onChange: (v) => mark({ 看图: v }, true),
      desc: '收到图片 / 表情包优先走本机反重力强视觉，失败自动回落 DSH 宿主账号',
    }),
    反重力子卡,
    SwitchRow({
      label: '语音转文字',
      checked: 语音开,
      onChange: (v) => mark({ 语音转文字: v }, true),
      desc: '把微信语音条转成文字再进对话；接口填 local 或留空将自动走本机离线 faster-whisper 听写',
    }),
    !语音开 ? el('div', { class: 'notice' }, '已关闭语音转文字；开启后默认走本机离线 faster-whisper 听写。') : null,
  )

  // ---------- 5. 画图与多模态底层参数（折叠卡） ----------
  const 宿主模型目录 = (data && data.宿主模型 && typeof data.宿主模型 === 'object') ? data.宿主模型 : {}
  const 宿主提供方 = Array.isArray(宿主模型目录.providers) ? 宿主模型目录.providers : []
  const 已配辅助模型 = String(cfg.宿主辅助模型 || '').trim()
  const 辅助在目录 = !已配辅助模型 || 宿主提供方.some((p) =>
    (Array.isArray(p.models) ? p.models : []).some((m) => `${p.id}::${m.id}` === 已配辅助模型),
  )
  const 已配视觉模型 = String(cfg.宿主视觉模型 || '').trim()
  const 视觉在目录 = !已配视觉模型 || 宿主提供方.some((p) =>
    (Array.isArray(p.models) ? p.models : []).some((m) => m.image !== false && `${p.id}::${m.id}` === 已配视觉模型),
  )
  const 默认选 = 宿主模型目录.defaultSelection
  const 默认提示 =
    默认选 && 默认选.model
      ? `自动跟随 DSH 账号（优先轻量识图，当前默认：${默认选.model}）`
      : '自动跟随 DSH 账号（优先轻量识图模型）'

  const 语音接口值 = String(cfg.语音接口 || '').trim()
  const 画图底层内容 = el(
    'div',
    null,
    el('div', { class: 'card-subtitle' }, '网页版画图底层'),
    FieldRow({
      label: 'CDP 调试地址',
      children: el('input', {
        class: 'input',
        style: { width: 'min(220px, 100%)', maxWidth: '100%' },
        value: cfg.画图CDP地址 || 'http://127.0.0.1:9224',
        placeholder: 'http://127.0.0.1:9224',
        onInput: (e) => mark({ 画图CDP地址: e.target.value }),
      }),
      desc: '仅允许本机 127.0.0.1 / localhost 端口（默认 9224）',
    }),
    FieldRow({
      label: '单图超时（秒）',
      children: intInput(ctx, '画图单图超时秒', 90, 30, 240, 100),
      desc: '30~240 秒（实测单张约 30~35 秒，默认 90 秒）',
    }),
    FieldRow({
      label: '视频超时（秒）',
      children: intInput(ctx, '画图视频超时秒', 240, 60, 480, 100),
      desc: '60~480 秒（短视频较慢，默认 240 秒）',
    }),
    FieldRow({
      label: '专用 Chrome 路径',
      children: el('input', {
        class: 'input',
        style: { width: 'min(380px, 100%)', maxWidth: '100%' },
        value: cfg.画图Chrome路径 || '',
        placeholder: '留空自动探测本机 Chrome（仅点击「启动专用 Chrome」时使用）',
        onInput: (e) => mark({ 画图Chrome路径: e.target.value }),
      }),
    }),
    FieldRow({
      label: 'Chrome 用户目录',
      children: el('input', {
        class: 'input',
        style: { width: 'min(380px, 100%)', maxWidth: '100%' },
        value: cfg.画图Chrome用户目录 || '',
        placeholder: '留空默认 ~/.dsh/gemini-web-chrome',
        onInput: (e) => mark({ 画图Chrome用户目录: e.target.value }),
      }),
      desc: '独立持久化目录，与日常浏览器隔离',
    }),
  )
  const 通道高级内容 = el(
    'div',
    null,
    el('div', { class: 'card-subtitle' }, '画图与多模态底层参数'),
    el('div', { class: 'card-subtitle' }, '看图与语音底层'),
    ((看图开 && 反重力看图开) || 有反重力人设)
      ? el(
          'div',
          null,
          FieldRow({
            label: '反重力回落保底水位（看图与对话共用）',
            children: el(
              'div',
              { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
              el('span', { class: 'dim' }, '5 小时余量 ≤'),
              intInput(ctx, '反重力五小时保底', 25, 0, 95, 64),
              el('span', { class: 'dim' }, '% 或 周余量 ≤'),
              intInput(ctx, '反重力周保底', 20, 0, 95, 64),
              el('span', { class: 'dim' }, '% 时自动回落 DSH'),
            ),
            desc: '保底留给你日常写代码；同一张图按内容哈希本地缓存，不重复消耗额度',
          }),
          FieldRow({
            label: '反重力对话超时（秒）',
            children: intInput(ctx, '反重力对话超时秒', 120, 30, 300, 80),
            desc: '30..300 秒，默认 120；主人私聊与群聊沙箱共用，超时中断后回落 DSH 同人设',
          }),
          FieldRow({
            label: '主人私聊默认附目录',
            top: true,
            children: CommaListInput({
              items: Array.isArray(cfg.反重力主人附目录)
                ? cfg.反重力主人附目录
                : (cfg.反重力主人附目录 ? [String(cfg.反重力主人附目录)] : []),
              splitRe: /[,，\n\r]+/,
              placeholder: '可选：主人私聊挂载的额外目录，逗号分隔；群聊强制隔离沙箱',
              desc: '绝对路径，最多 12 项；仅主人私聊生效，群聊永不挂载，且不参与脱敏导出',
              onChange: (list) => mark({ 反重力主人附目录: list }),
            }),
          }),
          FieldRow({
            label: 'agy 路径（可选）',
            children: el('input', {
              class: 'input',
              style: { width: 'min(420px, 100%)', maxWidth: '100%' },
              value: String(cfg.反重力路径 || ''),
              placeholder: '留空自动探测 agy.exe',
              onInput: (e) => mark({ 反重力路径: e.target.value }),
            }),
            desc: 反重.binPath ? `已探测：${反重.binPath}` : '留空将自动查找 %LOCALAPPDATA%\\agy\\bin\\agy.exe 与 PATH',
          }),
        )
      : null,
    SwitchRow({
      label: '直连 DSH 登录账号（免密钥）',
      checked: 走宿主,
      onChange: (v) => mark({ 视觉走宿主账号: v }, true),
      desc: '兜底看图、人物卡提炼与大事件总结直接复用 DSH 已登录账号，无需外部 API Key',
    }),
    走宿主
      ? FieldRow({
          label: '宿主辅助模型',
          children: el(
            'select',
            {
              class: 'input',
              style: { width: 'min(280px, 100%)', maxWidth: '100%' },
              value: cfg.宿主辅助模型 || '',
              onChange: (e) => mark({ 宿主辅助模型: e.target.value }),
            },
            el('option', { value: '' }, 默认提示),
            !辅助在目录
              ? el('option', { value: 已配辅助模型 }, `当前已配（未在目录中）：${已配辅助模型}`)
              : null,
            ...宿主提供方.map((p) =>
              el(
                'optgroup',
                { label: p.name || p.id },
                ...(Array.isArray(p.models) ? p.models : []).map((m) =>
                  el(
                    'option',
                    { value: `${p.id}::${m.id}` },
                    `${m.name || m.id}${m.image === true ? '（支持看图）' : m.image === false ? '（仅文本）' : ''}`,
                  ),
                ),
              ),
            ),
          ),
          desc: '用于人物卡提炼、大事件总结与兜底识图；留空自动跟随 DSH 账号挑轻量模型',
        })
      : null,
    走宿主 && 看图开
      ? FieldRow({
          label: '宿主视觉模型',
          children: el(
            'select',
            {
              class: 'input',
              style: { width: 'min(280px, 100%)', maxWidth: '100%' },
              value: cfg.宿主视觉模型 || '',
              onChange: (e) => mark({ 宿主视觉模型: e.target.value }),
            },
            el('option', { value: '' }, '沿用宿主辅助模型 / 自动挑选'),
            !视觉在目录
              ? el('option', { value: 已配视觉模型 }, `当前已配（未在目录中）：${已配视觉模型}`)
              : null,
            ...宿主提供方.map((p) => {
              const imgModels = (Array.isArray(p.models) ? p.models : []).filter((m) => m.image !== false)
              if (!imgModels.length) return null
              return el(
                'optgroup',
                { label: p.name || p.id },
                ...imgModels.map((m) =>
                  el(
                    'option',
                    { value: `${p.id}::${m.id}` },
                    `${m.name || m.id}${m.image === true ? '（支持看图）' : ''}`,
                  ),
                ),
              )
            }),
          ),
          desc: '仅用于微信识图（不影响人物卡/审核等纯文本辅助）；例如 siliconflow::Qwen/Qwen3-VL-32B-Instruct',
        })
      : null,
    看图开
      ? FieldRow({
          label: '看图缓存上限',
          children: intInput(ctx, '看图缓存上限', 500, 50, 5000, 100),
          desc: '条；超了自动按时间清最旧的（启动 + 每小时）',
        })
      : null,
    语音开
      ? el(
          'div',
          null,
          FieldRow({
            label: '语音接口',
            children: el('input', {
              class: 'input',
              style: { width: 'min(380px, 100%)', maxWidth: '100%' },
              value: cfg.语音接口 || '',
              placeholder: 'local 或留空 = 本机离线 faster-whisper；也可填 OpenAI 兼容 STT 地址',
              onInput: (e) => mark({ 语音接口: e.target.value }),
            }),
          }),
          语音接口值 && 语音接口值.toLowerCase() !== 'local'
            ? FieldRow({
                label: '语音模型',
                children: el('input', {
                  class: 'input',
                  style: { width: 'min(260px, 100%)', maxWidth: '100%' },
                  value: cfg.语音模型 || '',
                  placeholder: '远端 OpenAI 兼容 STT 模型名（如 whisper-1）',
                  onInput: (e) => mark({ 语音模型: e.target.value }),
                }),
              })
            : null,
        )
      : el('div', { class: 'notice' }, '已关闭语音转文字；开启后默认走本机离线 faster-whisper 听写。'),
    el('div', { class: 'row', style: { marginTop: '8px', marginBottom: '4px' } }, refs.llmTestBtn, refs.llmTestResult),
    el('div', { class: 'notice' }, '同一张图按内容 SHA256 本地缓存；群批落盘即后台预热，攒批结束毫秒级命中。'),
  )
  const 画图底层折叠 = ui.Fold({
    key: 'cap-draw-advanced',
    title: '画图底层参数（CDP · 超时 · Chrome 路径）',
    statusNode: el('span', { class: 'dim' }, '仅影响 wx_draw 专用 Chrome'),
    children: 画图底层内容,
  })
  画图底层折叠.setAttribute('data-card-key', 'cap-draw-advanced')
  const 通道高级折叠 = ui.Fold({
    key: 'cap-visual-advanced',
    title: '通道与高级参数',
    statusNode: el('span', { class: 'dim' }, '宿主账号 · 视觉模型 · 反重力细节 · 语音接口'),
    children: 通道高级内容,
  })
  通道高级折叠.setAttribute('data-card-key', 'cap-advanced')

  // ---------- 6. B 站看片登录（内置原生看片 · 独立子标签状态卡） ----------
  const B站内置开 = cfg.B站内置看片 !== false
  const B站档位值 = String(cfg.B站看片档位 || 'detailed').trim().toLowerCase() === 'standard' ? 'standard' : 'detailed'
  refs.biliStatusNode = el('span', { class: 'badge' }, '点击刷新状态或直接扫码补全登录态')
  refs.biliScanBtn = el(
    'button',
    { type: 'button', class: 'btn primary', onClick: () => { void store.startBiliQr() } },
    '扫码登录 B 站',
  )
  refs.biliCancelBtn = el(
    'button',
    { type: 'button', class: 'btn', onClick: () => store.stopBiliQr() },
    '取消扫码',
  )
  refs.biliCancelBtn.hidden = true
  refs.biliCheckBtn = el(
    'button',
    { type: 'button', class: 'btn', onClick: () => { void store.fetchBiliStatus() } },
    '刷新状态',
  )
  refs.biliResumeBtn = el(
    'button',
    { type: 'button', class: 'btn', onClick: () => { void store.resumeBili() } },
    '解除暂停锁',
  )
  refs.biliResumeBtn.hidden = true
  refs.biliMsg = el('div', { class: 'dim', style: { marginTop: '6px' } }, '')
  refs.biliQrBox = el('div', { style: { marginTop: '10px' } })

  const B站卡 = el(
    'div',
    { class: 'card', 'data-card-key': 'cap-bili' },
    el(
      'div',
      { class: 'card-title' },
      el('span', null, 'B 站看片登录（内置原生看片 · 无需 dsh-bili-humanism）'),
      refs.biliStatusNode,
    ),
    SwitchRow({
      label: 'B站内置看片',
      checked: B站内置开,
      onChange: (v) => mark({ B站内置看片: v }, true),
      desc: '默认开启：wx_bili_read / wx_bili_zoom 2 个内置工具替代旧插件 15 个工具，字幕、画面细描与热评一次看清；全程走宿主视觉模型，零 AGY（反重力）额度消耗',
    }),
    FieldRow({
      label: '看片档位',
      children: el(
        'select',
        {
          class: 'input',
          style: { width: 'min(220px, 100%)', maxWidth: '100%' },
          value: B站档位值,
          onChange: (e) => mark({ B站看片档位: e.target.value }, true),
        },
        el('option', { value: 'standard' }, 'standard 标准（9 / 18 / 27 帧分档）'),
        el('option', { value: 'detailed' }, 'detailed 仔细（12~16 / 27 / 36 帧分档）'),
      ),
      desc: '按视频时长分档抽帧：≤60 秒 / ≤300 秒 / >300 秒；仔细档为高能波峰 + 镜头切换 + 均匀保底三源融合选帧',
    }),
    FieldRow({
      label: '最大抽帧数',
      children: intInput(ctx, 'B站最大抽帧数', 36, 9, 54),
      desc: '9~54 帧，默认 36；越大画面越密，视觉 token 与耗时也越高（x 秒视频按档位目标与上限取较小值）',
    }),
    el(
      'div',
      { class: 'row', style: { gap: '8px', marginTop: '4px' } },
      refs.biliScanBtn,
      refs.biliCancelBtn,
      refs.biliCheckBtn,
      refs.biliResumeBtn,
    ),
    refs.biliMsg,
    refs.biliQrBox,
    el(
      'div',
      { class: 'notice', style: { marginTop: '6px' } },
      '扫码仅用于补全字幕与登录态：复用 ~/.dsh/bili-humanism/credential.json 已有凭据，无需安装 dsh-bili-humanism；扫码成功自动解除内置暂停锁。遇到 412 / 验证码 / 风控码时内置暂停锁自动落盘，后续请求零网络直接停发，可在本卡点「解除暂停锁」或重新扫码恢复。',
    ),
  )

  // ---------- 按子标签只挂载当前领域卡片（其余卡片已构建但保持脱离文档） ----------
  if (子页 === 'chat') {
    根.appendChild(说话卡)
    根.appendChild(偷图卡)
  } else if (子页 === 'draw') {
    根.appendChild(画图卡)
    根.appendChild(画图底层折叠)
  } else if (子页 === 'visual') {
    根.appendChild(视觉卡)
    根.appendChild(通道高级折叠)
  } else {
    根.appendChild(B站卡)
  }
  container.appendChild(根)

  // ---------- 只读状态刷新（绝不重建表单） ----------
  function updatePending(s) {
    const stolen = (s.stolen && typeof s.stolen === 'object') ? s.stolen : {}
    const pendingArr = Array.isArray(stolen.pending) ? stolen.pending : []
    const stats = (stolen.stats && typeof stolen.stats === 'object')
      ? stolen.stats
      : ((s.data && s.data.偷图概览) || {})
    const pendingCount = pendingArr.length > 0
      ? pendingArr.length
      : toNum(stolen.pendingCount != null ? stolen.pendingCount : stats.pendingCount, 0)
    refs.pendingBtn.textContent = `待审池 ${pendingCount} 张 · 去工作台审核 →`
    refs.pendingBtn.hidden = pendingCount <= 0
    refs.stolenStats.textContent = `已收藏 ${toNum(stats.total, 0)} 张 · 今日 +${toNum(stats.todayCount, 0)} · 累计反杀 ${toNum(stats.totalUses, 0)} 次 · 已拉黑 ${toNum(stats.blockedCount, 0)} 张`
    refs.stolenMsg.textContent = s.stolenMessage ? String(s.stolenMessage) : ''
    refs.stolenMsg.hidden = !s.stolenMessage
  }

  function updateDraw(s) {
    const curCfg = (s.data && s.data.配置) || {}
    const 画图 = (s.data && s.data.画图) || {}
    const paused = Boolean(画图.pausedForAuth)
    const running = 画图.status === 'running'
    const queueLen = toNum(画图.queueLength, 0)
    refs.drawBadge.textContent = paused
      ? '⚠ 验证暂停（需人工确认）'
      : running
        ? `画图中（排队 ${queueLen}）`
        : curCfg.允许画图 === true
          ? `已启用（排队 ${queueLen} · 成功 ${toNum(画图.stats && 画图.stats.totalSuccess, 0)}）`
          : '未启用'
    refs.drawBadge.className = `badge${paused ? ' warn' : running ? ' accent' : curCfg.允许画图 === true ? ' ok' : ''}`
    const online = Boolean(画图.lastHealth && 画图.lastHealth.online === true)
    refs.drawMainBtn.textContent = online ? '检测连通' : '启动专用 Chrome'

    refs.drawPauseBox.hidden = !paused
    clearEl(refs.drawPauseBox)
    if (paused) {
      refs.drawPauseBox.appendChild(
        el(
          'div',
          { style: { flex: '1', minWidth: 'min(220px, 100%)', maxWidth: '100%' } },
          el('strong', null, '画图队列已自动暂停：'),
          el('span', null, `${画图.pausedReason || '检测到登录失效或人机验证'}。请到专用 Chrome 窗口手动确认，完成后点右侧恢复。`),
        ),
      )
      refs.drawPauseBox.appendChild(
        el(
          'button',
          { type: 'button', class: 'btn sm primary', onClick: () => { void store.resumeDrawQueue(false) } },
          '已人工处理，恢复队列',
        ),
      )
    }

    const 视频配额 = (s.data && (s.data.视频配额 || (画图 && 画图.视频配额))) || {}
    const 视频配额上限 = Number.isFinite(Number(curCfg.群友每日视频上限)) ? Number(curCfg.群友每日视频上限) : 5
    const 视频配额已用 = toNum(视频配额.used, 0)
    const 视频配额在途数 = Math.max(0, Math.floor(toNum(画图.inFlightGuestVideoCount, 0)))
    const 视频配额剩余 = 视频配额.remaining != null
      ? Math.max(0, toNum(视频配额.remaining, 0))
      : Math.max(0, 视频配额上限 - 视频配额已用)
    const 视频配额可排数 = Math.max(0, 视频配额剩余 - 视频配额在途数)
    refs.videoQuota.textContent = `今日群友视频配额：已用 ${视频配额已用} / ${视频配额上限}（生成/排队中 ${视频配额在途数} 个 · 剩余可排 ${视频配额可排数}）`

    refs.drawQueueBtn.hidden = queueLen <= 0
    refs.drawQueueBtn.textContent = `清空排队（${queueLen}）`
    refs.drawMaintStatus.textContent = paused ? '⚠ 队列已暂停' : queueLen > 0 ? `排队 ${queueLen} 个` : '空闲'
    refs.drawMaintFold.classList.toggle('fold-warn', paused || queueLen > 0)
    const health = 画图.lastHealth
    refs.drawHealth.textContent = health && health.reason ? `最近探测：${health.reason}` : ''
    refs.drawError.textContent = 画图.lastError ? `最近异常：${画图.lastError}` : ''
    const disabled = Boolean(s.busy || s.drawBusy)
    for (const btn of refs.drawActionBtns) {
      if (btn) btn.disabled = disabled
    }
  }

  function updateAgyAndAcp(s) {
    const curCfg = (s.data && s.data.配置) || {}
    const cur反重 = (s.data && s.data.反重力) || {}
    const target = cur反重.target || null
    const quotaText = target
      ? `${target.label || 'Gemini'} · 5h 剩 ${target.fiveHourPct != null ? target.fiveHourPct : '?'}% / 周剩 ${target.weeklyPct != null ? target.weeklyPct : '?'}%`
      : (cur反重.available ? 'agy 已就绪（点「刷新额度」拉取）' : (cur反重.binReason || '未检测到 agy.exe'))
    refs.agyQuota.textContent = cur反重.available ? `● ${quotaText}` : `○ ${quotaText}`
    refs.agyQuota.className = !cur反重.available
      ? 'dim'
      : (cur反重.quotaAllowed === false ? 'warn-text' : 'ok-text')
    refs.agyRefreshBtn.disabled = Boolean(s.busy || s.agyBusy)

    clearEl(refs.acpBoard)
    const 快照 = parseAcpStatusSnapshot(cur反重.acp)
    refs.acpBoard.hidden = !快照
    if (!快照) return
    const 轮 = 快照.totalTurns
    const tok = 快照.totalTokens
    refs.acpBoard.appendChild(
      el(
        'div',
        { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
        el('span', { style: { fontSize: '12.5px', fontWeight: '700' } }, '反重力 ACP 常驻 Worker'),
        快照.enabled === false ? el('span', { class: 'dim' }, '已关') : el('span', { class: 'ok-text' }, '● 常驻'),
        el('span', { class: 'dim' }, `累计 ${轮} 轮 · ${kTok(tok)} tokens`),
      ),
    )
    const worker文 = (label, w) =>
      el(
        'div',
        { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', fontSize: '12px' } },
        el('span', { style: { fontWeight: '600' } }, label),
        el('span', { class: w.alive ? 'ok-text' : 'dim' }, w.alive ? '● 运行中' : '○ 待命'),
        el('span', { class: 'dim' }, `活跃会话 ${w.sessionCount}`),
      )
    refs.acpBoard.appendChild(worker文('群聊沙箱 Worker', 快照.workers.group))
    refs.acpBoard.appendChild(worker文('主人私聊 Worker', 快照.workers.owner))
    const 会话列 = 快照.sessions.slice(0, 5)
    if (会话列.length) {
      refs.acpBoard.appendChild(
        el(
          'div',
          { class: 'dim', style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
          ...会话列.map((sess) =>
            el('span', null, `${sess.chatKey || '会话'}：${sess.turns} 轮 / ${kTok(sess.contextTokens)} tok`),
          ),
        ),
      )
    }
    void curCfg
  }

  function updateHostAndLlm(s) {
    const curCfg = (s.data && s.data.配置) || {}
    const curData = s.data || {}
    const 宿主模型目录 = (curData.宿主模型 && typeof curData.宿主模型 === 'object') ? curData.宿主模型 : {}
    const 宿主可用 = Boolean(宿主模型目录.available)
    const 走宿主Now = curCfg.视觉走宿主账号 !== false
    if (走宿主Now) {
      refs.hostBadge.textContent = 宿主可用 ? '✓ 已直连 DSH 账号（免填密钥）' : '○ 未检测到 DSH 登录模型'
      refs.hostBadge.className = `badge ${宿主可用 ? 'ok' : 'warn'}`
    } else {
      refs.hostBadge.textContent = '已关闭 DSH 账号辅助通道'
      refs.hostBadge.className = 'badge'
    }
    refs.llmTestBtn.disabled = Boolean(s.busy || s.llmTestBusy)
    refs.llmTestBtn.textContent = s.llmTestBusy ? '正在测试通道…' : '测试 DSH 账号通道（不发微信）'
    const res = s.llmTestResult
    if (res && typeof res === 'object') {
      refs.llmTestResult.textContent = res.说 || (res.ok ? '通道畅通' : '通道异常')
      refs.llmTestResult.className = res.ok ? 'ok-text' : 'err-text'
    } else {
      refs.llmTestResult.textContent = '2 秒验证 DSH 账号直连是否畅通'
      refs.llmTestResult.className = 'dim'
    }
  }

  function updateBili(s) {
    const bili态 = s.biliStatus
    const 态 = bili态 && typeof bili态 === 'object' ? bili态 : null
    // 兼容旧后端未返回 builtinReady / pauseSource：缺省视为内置就绪、来源未知（不误报未安装插件）。
    const 内置就绪 = !态 || 态.builtinReady !== false
    const 已登录 = Boolean(态 && 态.loggedIn)
    const 已暂停 = Boolean(态 && 态.paused)
    if (态) {
      if (已暂停) {
        const 来源 = (态.pauseSource === 'builtin' || 态.pauseSource === 'native')
          ? '内置暂停锁'
          : 态.pauseSource === 'legacy'
            ? '旧插件暂停锁'
            : '风控暂停锁'
        refs.biliStatusNode.textContent = `⚠ ${来源}已锁定（${态.pauseReason || 'PERSISTENT_PAUSE'}）`
        refs.biliStatusNode.className = 'badge err'
      } else if (已登录) {
        refs.biliStatusNode.textContent = `✓ ${内置就绪 ? '内置看片已就绪' : '内置看片未就绪'} · 已登录：${态.uname || 态.mid || 'B 站账号'}`
        refs.biliStatusNode.className = 内置就绪 ? 'badge ok' : 'badge warn'
      } else {
        refs.biliStatusNode.textContent = 内置就绪
          ? '○ 内置看片已就绪 · 未登录 / Cookie 已过期（可扫码补全字幕与登录态）'
          : '○ 内置看片未就绪 · 未登录 / Cookie 已过期'
        refs.biliStatusNode.className = 内置就绪 ? 'badge warn' : 'badge'
      }
    } else {
      refs.biliStatusNode.textContent = '点击刷新状态或直接扫码补全登录态'
      refs.biliStatusNode.className = 'badge'
    }
    const busy = Boolean(s.biliBusy)
    const scanning = Boolean(s.biliQr)
    const loggedIn = 已登录
    const pausedNow = 已暂停
    refs.biliScanBtn.disabled = busy
    refs.biliScanBtn.textContent = '扫码登录 B 站'
    refs.biliScanBtn.hidden = scanning || loggedIn
    refs.biliCancelBtn.hidden = !scanning
    refs.biliCancelBtn.disabled = busy
    refs.biliCheckBtn.disabled = busy
    refs.biliCheckBtn.textContent = busy ? '检查中…' : '刷新状态'
    refs.biliCheckBtn.hidden = !loggedIn || scanning
    refs.biliResumeBtn.hidden = !pausedNow || scanning
    refs.biliResumeBtn.textContent = '解除暂停锁'
    refs.biliResumeBtn.disabled = busy

    const msg = String(s.biliMessage || '')
    refs.biliMsg.textContent = msg
    refs.biliMsg.className = msg.startsWith('✓')
      ? 'ok-text'
      : msg.startsWith('⚠')
        ? 'err-text'
        : 'dim'

    clearEl(refs.biliQrBox)
    if (s.biliQr && typeof s.biliQr === 'object') {
      const src = String(s.biliQr.svgDataUrl || '')
      if (BILI_QR_RE.test(src)) {
        refs.biliQrBox.appendChild(
          el(
            'div',
            {
              style: {
                padding: '12px',
                borderRadius: '8px',
                border: '1px solid var(--border)',
                background: 'var(--surface-2)',
                display: 'inline-flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '6px',
              },
            },
            el('img', {
              src,
              alt: 'B 站官方登录二维码',
              style: { width: 'min(220px, 100%)', height: 'auto', aspectRatio: '1 / 1', background: '#fff', borderRadius: '6px', border: '1px solid #e5e7eb' },
            }),
            el('div', { class: 'dim' }, '手机哔哩哔哩 App 扫一扫 → 点「确认登录」（独立会话稳用约 180 天）'),
          ),
        )
      } else {
        refs.biliQrBox.appendChild(el('div', { class: 'dim' }, '二维码数据格式不合法，已拒绝显示'))
      }
    }
  }

  function update(s, curCtx) {
    const groups = [
      () => updatePending(s),
      () => updateDraw(s),
      () => updateAgyAndAcp(s),
      () => updateHostAndLlm(s),
      () => updateBili(s),
    ]
    for (const fn of groups) {
      try { fn() } catch (error) {}
    }
    void curCtx
  }

  pageView = { container, update }
  update(store.getState(), ctx)

  // 首次进入时补拉一次待审池概览；后续只有手动刷新或轮询，避免渲染死循环。
  const now = Date.now()
  if (!state.stolen && !state.stolenBusy && now - lastStolenFetchAt > 15000) {
    lastStolenFetchAt = now
    void store.fetchStolen()
  }
}

export function refreshStatusWidgets(container, ctx) {
  if (!pageView || pageView.container !== container) return
  try {
    pageView.update(ctx.store.getState(), ctx)
  } catch (error) {}
}

export default { renderPage, refreshStatusWidgets }
