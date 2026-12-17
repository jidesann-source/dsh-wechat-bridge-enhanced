      // ============================================================
      // 顶部吸顶栏（状态 + 快捷启停 + 全局保存 + 4 一级页签 + 右上角运维入口）
      // ============================================================
      const 顶部栏 = () => {
        const 页签定义 = [
          { id: 'overview', label: '总览与会话', dot: 概览有告警 ? '#c0392b' : null },
          {
            id: 'group',
            label: '群管与人设',
            badge: 绑定.length ? String(绑定.length) : (人设们.length ? String(人设们.length) : null),
          },
          { id: 'media', label: '能力与素材' },
          { id: 'memory', label: '记忆与档案', badge: 人物卡数 ? String(人物卡数) : null },
        ]
        return h(
          'div',
          { style: S.stickyHeader },
          // 第 1 行：身份 + 桥接状态 + 快捷启停 + 全局保存
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 15, fontWeight: 700 } }, '通到微信'),
            h('span', { style: S.dim }, 'v' + (态.版本 || '?')),
            h('span', { style: S.dim }, 'DSH ' + (态.DSH地址 || '?')),
            h(
              'span',
              { style: S.statusPill(!!桥.运行中) },
              h('span', { style: S.dot(桥.运行中 ? '#27ae60' : '#9aa0a6') }),
              桥.运行中 ? `桥接在跑 · ${桥.运行秒 || 0}s` : '桥接未跑',
            ),
            h(
              'div',
              { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              桥.运行中
                ? h('button', { style: S.btn(false, true), disabled: 忙, onClick: 停 }, '停止桥接')
                : h(
                    'button',
                    {
                      style: S.btn(false, true),
                      disabled: 忙 || !桥.python,
                      title: 桥.python ? '启动微信桥接进程' : '请先在「运维与诊断」装依赖或指定解释器',
                      onClick: 起,
                    },
                    '启动桥接',
                  ),
              脏 ? h('span', { style: S.dirtyPill }, '● 有未保存改动') : null,
              脏
                ? h('button', { style: S.btn(false, true), disabled: 忙, onClick: 放弃改动 }, '放弃')
                : null,
              h(
                'button',
                { style: S.btn(脏, true), disabled: 忙 || !脏, onClick: 存 },
                忙 ? '处理中…' : 脏 ? '保存设置' : '已保存',
              ),
              h(
                'button',
                {
                  type: 'button',
                  style: S.btn(看运维, true),
                  title: '运维与诊断：日志、依赖、窗口护航',
                  onClick: () => 设看运维(!看运维),
                },
                运维有告警 ? h('span', { style: S.dot('#f39c12') }) : null,
                '⚙ 运维/日志',
              ),
            ),
          ),
          // 反馈条（按需出现）
          说
            ? h(
                'div',
                { style: S.toast },
                h('span', null, 说),
                h('button', { style: S.tagX, title: '关闭提示', onClick: () => 设说('') }, '×'),
              )
            : null,
          // 第 2 行：4 个一级分页
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 } },
            页签定义.map((t) =>
              h(
                'button',
                {
                  key: t.id,
                  type: 'button',
                  style: S.tabBtn(!看运维 && 页签 === t.id),
                  onClick: () => 设页签(t.id),
                },
                t.dot ? h('span', { style: S.dot(t.dot) }) : null,
                t.label,
                t.badge ? h('span', { style: S.badge }, t.badge) : null,
              ),
            ),
          ),
        )
      }

      return h(
        'div',
        { style: S.wrap },
        顶部栏(),
        h(
          'div',
          { style: S.body },
          看运维
            ? 运维与诊断页()
            : 页签 === 'overview'
              ? 总览与会话页()
              : 页签 === 'group'
                ? 群管与人设页()
                : 页签 === 'media'
                  ? 能力与素材页()
                  : 记忆与档案页(),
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
