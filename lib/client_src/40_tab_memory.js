      // ============================================================
      // Tab 4：记忆与档案（二级胶囊：群友人物卡 / 群日记与大事件）
      // ============================================================
      const 人物卡子页 = () => {
        const 人物卡开 = 配置.外人人物卡 !== false
        const 关键 = String(搜卡 || '').trim().toLowerCase()
        const 滤卡 = 关键
          ? 卡列.filter((p) => {
              const 字段 = [
                p.name,
                p.nickname,
                p.wxid,
                p.bio,
                p.note,
                ...(Array.isArray(p.nicknames) ? p.nicknames : []),
                ...(Array.isArray(p.tags) ? p.tags : []),
                ...(Array.isArray(p.aliases) ? p.aliases : []),
              ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase()
              return 字段.includes(关键)
            })
          : 卡列

        return h(
          'div',
          null,
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '人物卡策略'),
            SwitchRow({
              label: '外人人物卡',
              checked: 人物卡开,
              onChange: (v) => 改配置({ 外人人物卡: v }),
              desc: '给非主人群友记轻量画像（昵称 / 标签 / 发言次数），绝不写进主人记忆',
            }),
            SwitchRow({
              label: '自动总结人物卡',
              checked: 配置.自动总结人物卡 !== false,
              onChange: (v) => 改配置({ 自动总结人物卡: v }),
              muted: !人物卡开,
              desc: '群友首次 3 句成卡、后续每 12 句且隔 60 分钟后台提炼长期背景、标签与近期动态（跳过 AI 号，防洗掉老记忆）',
            }),
            FieldRow({
              label: '自动清理天数',
              muted: !人物卡开,
              children: h('input', 整数框属性('自动清理天数', 60, 0, 90)),
              desc: '天没说话的人物卡自动清掉；0 = 不按天数清',
            }),
          ),

          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
              h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, `群友人物卡管理（共 ${卡列.length} 人）`),
              记忆桶列表.length > 1
                ? h(
                    'div',
                    { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } },
                    h('span', { style: S.dim }, '角色记忆桶：'),
                    记忆桶列表.map((b) =>
                      h(
                        'button',
                        {
                          key: b.id || '__default__',
                          type: 'button',
                          style: S.pillBtn(有效记忆桶 === b.id),
                          onClick: () => {
                            设编辑卡(null)
                            设当前记忆桶(b.id)
                          },
                        },
                        `${b.label} (${Number(b.count) || 0})`,
                      ),
                    ),
                  )
                : null,
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('input', {
                  style: { ...S.input, width: 210 },
                  value: 搜卡,
                  placeholder: '搜索昵称 / 外号 / 标签 / 印象…',
                  onChange: (e) => 设搜卡(e.target.value),
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    style: { ...S.btn(false, true), opacity: 0.85 },
                    disabled: 忙,
                    title: '清空全部群友的记仇/冷处理状态（保留人物卡标签与外号）',
                    onClick: 全部消气,
                  },
                  '全部消气',
                ),
              ),
            ),
            滤卡.length === 0
              ? h(
                  'div',
                  { style: S.dim },
                  卡列.length === 0
                    ? '还没有记录到群友人物卡；群聊开启后会自动累计发言并异步提炼标签。'
                    : '没有匹配搜索条件的人物卡。',
                )
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 420, overflowY: 'auto' } },
                  滤卡.map((p) => {
                    const 正编 = 编辑卡 && 编辑卡.wxid === p.wxid
                    const 曾用 = Array.isArray(p.aliases) && p.aliases.length ? `（原名：${p.aliases.join(' / ')}）` : ''
                    const 情绪 = 人物情绪态(p)
                    const 记仇事 = Array.isArray(p.moodHistory) ? p.moodHistory.slice(0, 2) : []
                    const 人屏蔽 = 查人物屏蔽规则(p.wxid, p.name)
                    const 是AI号 = 查人物AI标记(p.wxid, p.name)
                    return h(
                      'div',
                      {
                        key: p.wxid,
                        style: {
                          padding: '8px 10px',
                          borderRadius: 7,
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
                          人屏蔽
                            ? h(
                                'span',
                                {
                                  style: {
                                    ...S.tag,
                                    marginLeft: 6,
                                    fontWeight: 600,
                                    color: 人屏蔽.mode === 'diary_only' ? '#b45309' : '#dc3545',
                                    borderColor: 人屏蔽.mode === 'diary_only' ? '#b45309' : '#dc3545',
                                    background: 人屏蔽.mode === 'diary_only' ? 'rgba(217,119,6,.12)' : 'rgba(220,53,69,.12)',
                                  },
                                },
                                人屏蔽.mode === 'diary_only' ? '🔇 只记不接' : '🚫 已屏蔽',
                              )
                            : null,
                          是AI号
                            ? h(
                                'span',
                                {
                                  style: {
                                    ...S.tag,
                                    marginLeft: 6,
                                    fontWeight: 600,
                                    color: '#7c3aed',
                                    borderColor: '#7c3aed',
                                    background: 'rgba(124,58,237,.12)',
                                  },
                                  title: '已加入 AI 乒乓防线（不拉黑，真人顶号与群友同聊零影响；仅限纯 AI 互飙 2 轮停火）',
                                },
                                '🤖 AI 号',
                              )
                            : null,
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
                                  title: p.nicknameLocked
                                    ? '首选称呼已锁定（仅主人可改）'
                                    : p.nicknameSource === 'ai'
                                      ? '小鲸鱼自起外号（觉着不合适会自己换）'
                                      : '日常外号',
                                },
                                `${p.nicknameLocked ? '称呼' : '外号'}：${p.nickname}${p.nicknameLocked ? ' 🔒' : p.nicknameSource === 'ai' ? ' (自起)' : ''}`,
                              )
                            : null,
                          h(
                            'span',
                            {
                              style: {
                                ...S.tag,
                                marginLeft: 6,
                                fontWeight: 600,
                                color: 情绪.color,
                                borderColor: 情绪.color,
                                background: 情绪.mood === 'cold'
                                  ? 'rgba(220,53,69,.12)'
                                  : 情绪.mood === 'annoyed'
                                    ? 'rgba(253,126,20,.12)'
                                    : 'rgba(127,127,127,.08)',
                              },
                            },
                            情绪.mood === 'cold'
                              ? '🧊 冷处理'
                              : 情绪.mood === 'annoyed'
                                ? '😤 闹别扭'
                                : 情绪.label,
                          ),
                          曾用 ? h('span', { style: { ...S.dim, marginLeft: 4 } }, 曾用) : null,
                          h('span', { style: { ...S.dim, marginLeft: 8 } }, `发言 ${Number(p.count || 0)} 次 · ${p.wxid}`),
                        ),
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                          !正编
                            ? h(
                                'button',
                                {
                                  style: 是AI号
                                    ? { ...S.btn(false, true), color: '#7c3aed', borderColor: '#7c3aed' }
                                    : S.btn(false, true),
                                  disabled: 忙,
                                  title: 是AI号
                                    ? '从 AI 乒乓账号中移除'
                                    : '标记为同群 AI 号（不拉黑，仅防纯 AI 无限互飙）',
                                  onClick: () => 切换人物AI号(p),
                                },
                                是AI号 ? '取消 AI 号' : '标为 AI 号',
                              )
                            : null,
                          !正编 && !人屏蔽
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '按 wxid 写入全群/私聊「只记不接」规则（改名也不失效）',
                                  onClick: () => 设人物快捷屏蔽(p, 'diary_only'),
                                },
                                '只记不接',
                              )
                            : null,
                          !正编 && !人屏蔽
                            ? h(
                                'button',
                                {
                                  style: { ...S.btn(false, true), color: '#dc3545' },
                                  disabled: 忙,
                                  title: '按 wxid 写入全群/私聊「彻底屏蔽」规则（改名也不失效）',
                                  onClick: () => 设人物快捷屏蔽(p, 'block'),
                                },
                                '拉黑',
                              )
                            : null,
                          !正编 && 人屏蔽
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '切换此人的屏蔽模式',
                                  onClick: () => 设人物快捷屏蔽(p, 人屏蔽.mode === 'diary_only' ? 'block' : 'diary_only'),
                                },
                                人屏蔽.mode === 'diary_only' ? '改拉黑' : '改只记不接',
                              )
                            : null,
                          !正编 && 人屏蔽
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '从屏蔽规则中移除此人',
                                  onClick: () => 设人物快捷屏蔽(p, null),
                                },
                                '解除屏蔽',
                              )
                            : null,
                          !正编
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙 || 提炼中卡 === p.wxid,
                                  title: '用近期未总结样本立即重新提炼标签与印象',
                                  onClick: () => 重提炼卡(p.wxid),
                                },
                                提炼中卡 === p.wxid ? '提炼中…' : '重提炼',
                              )
                            : null,
                          !正编 && 情绪.mood !== 'normal'
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  disabled: 忙,
                                  title: '清除闹别扭/冷处理状态，恢复正常聊天',
                                  onClick: () => 快捷消气(p.wxid, p.name),
                                },
                                '哄好消气',
                              )
                            : null,
                          !正编
                            ? h(
                                'button',
                                {
                                  style: S.btn(false, true),
                                  onClick: () =>
                                    设编辑卡({
                                      wxid: p.wxid,
                                      name: p.name || '',
                                      nickname: p.nickname || '',
                                      nicknamesStr: Array.isArray(p.nicknames) ? p.nicknames.join('，') : '',
                                      nicknameLocked: Boolean(p.nicknameLocked),
                                      tagsStr: Array.isArray(p.tags) ? p.tags.join('，') : '',
                                      bio: p.bio || '',
                                      note: p.note || '',
                                      mood: 情绪.mood || 'normal',
                                      moodReason: 情绪.reason || '',
                                      moodDirty: false,
                                    }),
                                },
                                '编辑',
                              )
                            : null,
                          h(
                            'button',
                            {
                              style: { ...S.btn(false, true), opacity: 0.8 },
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
                            { style: { marginTop: 5, fontSize: 12 } },
                            Array.isArray(p.nicknames) && p.nicknames.length
                              ? h(
                                  'div',
                                  { style: { ...S.dim, marginBottom: 4 } },
                                  `别名池：${p.nicknames.join('、')}`,
                                )
                              : null,
                            Array.isArray(p.tags) && p.tags.length
                              ? h(
                                  'div',
                                  { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: p.note || 情绪.reason || 记仇事.length ? 4 : 0 } },
                                  p.tags.map((t, idx) => h('span', { key: t + idx, style: { ...S.tag, padding: '1px 7px' } }, t)),
                                )
                              : h('span', { style: S.dim }, '（暂无标签）'),
                            p.bio ? h('div', { style: { ...S.dim, marginTop: 2 } }, `背景：${p.bio}`) : null,
                            p.note ? h('div', { style: { ...S.dim, marginTop: 2 } }, `${p.bio ? '近期' : '印象'}：${p.note}`) : null,
                            情绪.reason
                              ? h('div', { style: { color: 情绪.color, marginTop: 3, fontSize: 12 } }, `当前记仇：${情绪.reason}`)
                              : 记仇事.length
                                ? h(
                                    'div',
                                    { style: { ...S.dim, marginTop: 3 } },
                                    '情绪记录：' + 记仇事.map((e) => `${e.level === 'cold' ? '冷处理' : e.level === 'annoyed' ? '闹别扭' : '消气'} ${e.reason || ''}`.trim()).join('；'),
                                  )
                                : null,
                          )
                        : h(
                            'div',
                            { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 7 } },
                            h(
                              'div',
                              { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                              h('input', {
                                style: { ...S.input, flex: '1 1 220px' },
                                value: 编辑卡.nickname || '',
                                placeholder: '首选称呼（可选，1~12 字；留空即清空）',
                                onChange: (e) =>
                                  设编辑卡((prev) => (prev ? { ...prev, nickname: e.target.value } : prev)),
                              }),
                              h(
                                'label',
                                {
                                  style: { ...S.dim, display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', cursor: 'pointer' },
                                  title: '锁定后，群聊里或自动提炼都不会覆盖首选称呼（仍可往别名池记新梗）',
                                },
                                h('input', {
                                  type: 'checkbox',
                                  checked: Boolean(编辑卡.nicknameLocked),
                                  onChange: (e) =>
                                    设编辑卡((prev) => (prev ? { ...prev, nicknameLocked: e.target.checked } : prev)),
                                }),
                                '🔒 锁定称呼',
                              ),
                            ),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.nicknamesStr || '',
                              placeholder: '额外外号 / 别名池（逗号分隔，最多 5 个，如：九一法师，巴马时光；全部参与真 @ 解析）',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, nicknamesStr: e.target.value } : prev)),
                            }),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.tagsStr,
                              placeholder: '标签（用逗号分隔，例如：猫系傲娇，嘴硬心软）',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, tagsStr: e.target.value } : prev)),
                            }),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.bio || '',
                              placeholder: '长期背景（可选，如所在城市、职业、家庭情况等，不会被近期闲聊洗掉）',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, bio: e.target.value } : prev)),
                            }),
                            h('input', {
                              style: { ...S.input, width: '100%' },
                              value: 编辑卡.note,
                              placeholder: '近期动态 / 常玩梗备注',
                              onChange: (e) =>
                                设编辑卡((prev) => (prev ? { ...prev, note: e.target.value } : prev)),
                            }),
                            h(
                              'div',
                              { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                              h('span', { style: S.dim }, '情绪状态：'),
                              h(
                                'select',
                                {
                                  style: { ...S.input, width: 170 },
                                  value: 编辑卡.mood || 'normal',
                                  onChange: (e) =>
                                    设编辑卡((prev) => (prev ? { ...prev, mood: e.target.value, moodDirty: true } : prev)),
                                },
                                h('option', { value: 'normal' }, '正常（熟人/普通）'),
                                h('option', { value: 'annoyed' }, '😤 闹别扭（24h自动消气）'),
                                h('option', { value: 'cold' }, '🧊 冷处理（未点名跳过）'),
                              ),
                              h('input', {
                                style: { ...S.input, flex: '1 1 180px' },
                                value: 编辑卡.moodReason || '',
                                placeholder: '记仇/冷处理原因（可选）',
                                onChange: (e) =>
                                  设编辑卡((prev) => (prev ? { ...prev, moodReason: e.target.value, moodDirty: true } : prev)),
                              }),
                            ),
                            h(
                              'div',
                              { style: { display: 'flex', gap: 6 } },
                              h('button', { style: S.btn(true, true), disabled: 忙, onClick: 存卡 }, '保存'),
                              h('button', { style: S.btn(false, true), onClick: () => 设编辑卡(null) }, '取消'),
                            ),
                          ),
                    )
                  }),
                ),
          ),
        )
      }

      const 日记与大事件子页 = () => {
        const 日记开 = !!配置.日记
        const 每日总结开 = 配置.每日大事件总结 !== false
        const 数据 = 大事件 && typeof 大事件 === 'object' ? 大事件 : {}
        const 状态 = 数据.state && typeof 数据.state === 'object' ? 数据.state : {}
        const 群们 = Array.isArray(数据.groups) ? 数据.groups : []
        const 最后 = Number(状态.lastRunAt)
          ? new Date(Number(状态.lastRunAt)).toLocaleString('zh-CN', { hour12: false })
          : '还没跑过'
        const 总结时间原值 = 配置.大事件总结时间 == null ? '' : String(配置.大事件总结时间)
        const 总结时间合法 = !总结时间原值.trim() || 是合法HHMM(总结时间原值)

        return h(
          'div',
          null,
          // 日记 & 大事件定时策略
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '群聊日记与自动总结策略'),
            SwitchRow({
              label: '群聊日记',
              checked: 日记开,
              onChange: (v) => 改配置({ 日记: v }),
              desc: '把群里的对话按天写成 markdown（不点名的也记）',
            }),
            FieldRow({
              label: '日记目录',
              muted: !日记开,
              children: h('input', {
                style: { ...S.input, width: 380, maxWidth: '100%' },
                value: 配置.日记目录 || '',
                placeholder: '留空 = ~/.dsh/wechat-diary',
                onChange: (e) => 改配置({ 日记目录: e.target.value }),
              }),
            }),
            h('div', { style: S.divider }),
            SwitchRow({
              label: '每日大事件总结',
              checked: 每日总结开,
              onChange: (v) => 改配置({ 每日大事件总结: v }),
              desc: '每天到点把群日记提炼成 3~6 条群聊精华，写入 memory/groups；默认开启',
            }),
            每日总结开
              ? h(
                  'div',
                  null,
                  FieldRow({
                    label: '大事件总结时间',
                    children: h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                      h('input', {
                        style: {
                          ...S.input,
                          width: 100,
                          ...(总结时间合法 ? {} : { borderColor: '#dc3545' }),
                        },
                        type: 'text',
                        inputMode: 'numeric',
                        placeholder: 'HH:MM（默认 23:50）',
                        value: 总结时间原值,
                        onChange: (e) => 改配置({ 大事件总结时间: e.target.value }),
                        onBlur: (e) => {
                          const 归一 = 归一化HHMM(e.target.value)
                          if (归一 !== e.target.value) 改配置({ 大事件总结时间: 归一 })
                        },
                      }),
                      总结时间合法
                        ? null
                        : h('span', { style: S.bad }, '格式不对，请填 HH:MM（00:00~23:59）'),
                    ),
                    desc: '本地时间 HH:MM（00:00~23:59，默认 23:50；失焦自动把全角冒号转半角并补零，保存时会严格校验）',
                  }),
                  SwitchRow({
                    label: '大事件日报私聊主人',
                    checked: 配置.大事件日报私聊主人 === true,
                    onChange: (v) => 改配置({ 大事件日报私聊主人: v }),
                    desc: '默认关闭；仅每日自动总结、总开关开启且非试运行时私聊发简报。手动整理和补检永远不发',
                  }),
                )
              : null,
          ),

          // 大事件手动整理与查看
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, '群聊大事件记忆库'),
              h('span', { style: S.dim }, `上次运行：${最后}${状态.lastSource ? `（${状态.lastSource}）` : ''}`),
              状态.lastError ? h('span', { style: S.bad }, `最近错误：${状态.lastError}`) : null,
            ),
            h(
              'div',
              { style: { ...S.dim, marginTop: 4 } },
              '每天把群日记提炼成 3~6 条精华，按群写入 memory/groups；历史残句会自动清理。手动整理只写本地记忆，绝不私聊发微信。',
            ),
            h(
              'div',
              { style: { ...S.row, marginTop: 10, marginBottom: 0 } },
              h(
                'button',
                { style: S.btn(true, true), disabled: 大事件忙, onClick: () => 整理大事件() },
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
              h('button', { style: S.btn(false, true), disabled: 大事件忙, onClick: 刷新大事件 }, '刷新'),
              大事件说 ? h('span', { style: S.dim }, 大事件说) : null,
            ),
          ),

          群们.length === 0
            ? h('div', { style: S.card }, h('span', { style: S.dim }, '还没有群聊大事件记忆；等日记积累后到点自动整理，或点上面的「立即整理」。'))
            : 群们.map((g) => {
                const 段们 = (Array.isArray(g.sections) ? [...g.sections] : []).sort((a, b) =>
                  String(b.date).localeCompare(String(a.date)),
                )
                const 更新时间 = Number(g.updatedAt)
                  ? new Date(Number(g.updatedAt)).toLocaleString('zh-CN', { hour12: false })
                  : ''
                return h(
                  'div',
                  { key: g.fileKey || g.name, style: S.card },
                  h(
                    'div',
                    { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: 13.5, fontWeight: 700 } }, g.name),
                    更新时间 ? h('span', { style: S.dim }, `更新于 ${更新时间}`) : null,
                  ),
                  段们.length === 0
                    ? h('div', { style: { ...S.dim, marginTop: 6 } }, '暂无有效要点')
                    : 段们.map((段) =>
                        h(
                          'div',
                          { key: (g.fileKey || g.name) + ':' + 段.date, style: { marginTop: 8, paddingTop: 6, borderTop: '1px dashed var(--dsw-alias-border-l2)' } },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                            h('strong', { style: { fontSize: 12.5 } }, 段.date),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '1px 7px', fontSize: 11.5 },
                                disabled: 大事件忙,
                                onClick: () => 整理大事件({ force: true, days: 7, date: 段.date, group: g.name }),
                              },
                              '重整当天',
                            ),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '1px 7px', fontSize: 11.5, opacity: 0.8 },
                                disabled: 大事件忙,
                                onClick: () => 删除大事件日期(g.name, 段.date, g.fileKey || ''),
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

      const 记忆与档案页 = () =>
        h(
          'div',
          null,
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
            h(
              'button',
              { type: 'button', style: S.pillBtn(记忆子页 === 'profiles'), onClick: () => 设记忆子页('profiles') },
              `群友人物卡 (${卡列.length})`,
            ),
            h(
              'button',
              { type: 'button', style: S.pillBtn(记忆子页 === 'digest'), onClick: () => 设记忆子页('digest') },
              '群日记与大事件',
            ),
          ),
          记忆子页 === 'profiles' ? 人物卡子页() : 日记与大事件子页(),
        )
