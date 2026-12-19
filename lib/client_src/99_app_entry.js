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
