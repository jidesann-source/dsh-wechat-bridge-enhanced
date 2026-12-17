      // ============================================================
      // Tab 3：聊天与多模态（说话表情 + 视觉看图 + 语音听写 + B 站看片登录）
      // ============================================================
      const 聊天与多模态页 = () => {
        const 看图开 = 配置.看图 !== false
        const 语音开 = 配置.语音转文字 === true
        return [
          // 1. 说话与表情
          h(
            'div',
            { style: S.card },
            h('div', { style: S.h }, '说话与表情'),
            SwitchRow({
              label: '内置聊天基座',
              checked: 配置.内置聊天基座 !== false,
              onChange: (v) => 改配置({ 内置聊天基座: v }),
              desc: '工作区无 AGENTS.md 时首轮自动注入零 AI 味聊天准则与工具用法（已有完整 AGENTS.md 自动让位，零 token 消耗）',
            }),
            FieldRow({
              label: '单轮最多发条数',
              children: h('input', 整数框属性('单轮最多发条数', 0, 0, 30)),
              desc: '0 = 不限制；防止单轮连续调 wx_say 刷屏',
            }),
            SwitchRow({
              label: '表情标记',
              checked: 配置.表情标记 !== false,
              onChange: (v) => 改配置({ 表情标记: v }),
              desc: '把 [表情: 描述] 按宿主表情库换成真图；关掉就原样发',
            }),
            FieldRow({
              label: '表情包轻推间隔（轮）',
              children: h('input', 整数框属性('表情包轻推轮数', 4, 0, 30)),
              desc: '0 = 关闭；每隔 N 轮无图回复自动给模型附 6~8 个现成表情候选（优先回流本群刚偷来的图），1 步直发',
            }),
          ),

          // 1.5 表情包原生 GIF 与偷图收藏
          (() => {
            const 偷图模式值 = String(配置.偷图模式 || 'auto')
            const 转Gif开 = 配置.表情包转GIF发送 !== false
            const 偷图列表 = (偷图态 && Array.isArray(偷图态.items)) ? 偷图态.items : []
            const 待审列表 = (偷图态 && Array.isArray(偷图态.pending)) ? 偷图态.pending : []
            const 偷图统计 = (偷图态 && 偷图态.stats) || (态 && 态.偷图概览) || { total: 0, todayCount: 0, weekCount: 0, totalUses: 0 }
            const 来源标 = (src) => (src === 'auto' ? '热图自动' : src === 'say' ? '边聊边偷' : '主动偷')
            return h(
              'div',
              null,
              h(
                'div',
                { style: S.card },
                h('div', { style: S.h }, '表情包原生发送与偷图收藏'),
                (() => {
                  const dshOrigin = (态 && 态.DSH地址 ? String(态.DSH地址).replace(/\/$/, '') : '')
                  const 工作台地址 = `${dshOrigin}${B}/memes-workbench`
                  return h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '10px 12px',
                        marginBottom: 10,
                        borderRadius: 8,
                        border: '1px solid var(--border-color, rgba(79,110,247,0.35))',
                        background: 'rgba(79,110,247,0.08)',
                        flexWrap: 'wrap',
                      },
                    },
                    h(
                      'div',
                      { style: { minWidth: 220, flex: 1 } },
                      h('div', { style: { fontSize: 13, fontWeight: 600 } }, '独立表情包工作台（已脱离 dsh-meme）'),
                      h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)' } }, '全屏浏览图库、AI 批量重打标、历史画图收图、按人设批量生成 Q 版表情包'),
                      h('div', { style: { fontSize: 11, color: 'var(--text-secondary, #6b7280)', marginTop: 2, wordBreak: 'break-all' } }, `地址：${工作台地址}`),
                    ),
                    h(
                      'div',
                      { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          style: S.btn(true, false),
                          onClick: async () => {
                            const r = await post('/memes-workbench/open', {})
                            if (r && r.ok) {
                              设说(r.说 || `已在浏览器打开：${r.url || 工作台地址}`)
                            } else {
                              try { window.open((r && r.url) || 工作台地址, '_blank', 'noopener,noreferrer') } catch {}
                              设说((r && r.说) || `请复制地址到浏览器打开：${工作台地址}`)
                            }
                          },
                        },
                        '在浏览器打开工作台 ↗',
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: S.btn(false, true),
                          onClick: async () => {
                            try {
                              if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                                await navigator.clipboard.writeText(工作台地址)
                                设说(`已复制工作台地址：${工作台地址}`)
                                return
                              }
                            } catch {}
                            设说(`工作台地址：${工作台地址}`)
                          },
                        },
                        '复制网址',
                      ),
                    ),
                  )
                })(),
                SwitchRow({
                  label: '表情包以原生 GIF 表情发送',
                  checked: 转Gif开,
                  onChange: (v) => 改配置({ 表情包转GIF发送: v }),
                  desc: '原图库一字节不动，出站前自动按需转标准 GIF + 哈希缓存，走微信原生表情气泡（无白框、保留透明底、群友可直接收藏）',
                }),
                h('div', { style: S.divider }),
              FieldRow({
                label: '偷表情包模式',
                children: h(
                  'select',
                  {
                    style: { ...S.input, width: 220 },
                    value: 偷图模式值,
                    onChange: (e) => 改配置({ 偷图模式: e.target.value }),
                  },
                  h('option', { value: 'auto' }, '自动（主动偷 + 群热图自动偷）'),
                  h('option', { value: 'manual' }, '仅主动（小鲸鱼边聊边偷）'),
                  h('option', { value: 'off' }, '关闭偷图'),
                ),
                desc: '支持 MD5 强去重、精炼短标题、轻推优先回流反杀群友；偷来的图统一存入「我的收藏」图库；已接入 AI 偏好硬质检与删图 MD5 永久拉黑',
              }),
                h('div', { style: S.divider }),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 } },
                h(
                  'div',
                  { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)' } },
                  `战利品墙：已收藏 ${偷图统计.total || 0} 张 · 今日 +${偷图统计.todayCount || 0} · 累计反杀 ${偷图统计.totalUses || 0} 次 · 已拉黑 ${偷图统计.blockedCount || 0} 张`,
                ),
                h(
                  'button',
                  {
                    style: S.btn(false, true),
                    disabled: 偷图忙,
                    onClick: 刷新偷图列表,
                  },
                  偷图忙 ? '刷新中…' : '刷新战利品',
                ),
              ),
              偷图说
                ? h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginBottom: 8 } }, 偷图说)
                : null,
              待审列表.length
                ? h(
                    'div',
                    { style: { marginBottom: 10 } },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 } },
                      h('div', { style: { fontSize: 12, fontWeight: 600 } }, `待审池（${待审列表.length} 张）`),
                      h(
                        'div',
                        { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                        h(
                          'button',
                          {
                            style: { ...S.btn(false, true), padding: '2px 8px', fontSize: 11 },
                            disabled: 待审忙,
                            onClick: () => void 审批待审({ all: true }),
                          },
                          '全部收入',
                        ),
                        h(
                          'button',
                          {
                            style: { ...S.btn(false, true), padding: '2px 8px', fontSize: 11 },
                            disabled: 待审忙,
                            onClick: () => void 拒绝待审({ all: true, block: true }),
                          },
                          '全部清空并拉黑',
                        ),
                      ),
                    ),
                    h(
                      'div',
                      {
                        style: {
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(136px, 1fr))',
                          gap: 8,
                          maxHeight: 280,
                          overflowY: 'auto',
                          paddingRight: 2,
                        },
                      },
                      待审列表.map((item, idx) =>
                        h(
                          'div',
                          {
                            key: item.md5 || item.tempFile || String(idx),
                            style: {
                              border: '1px dashed var(--border-color, rgba(128,128,128,0.35))',
                              borderRadius: 8,
                              padding: 6,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                              background: 'var(--bg-subtle, rgba(128,128,128,0.04))',
                            },
                          },
                          item.url
                            ? h('img', {
                                src: item.url,
                                alt: item.caption || '',
                                style: {
                                  width: '100%',
                                  height: 78,
                                  objectFit: 'contain',
                                  borderRadius: 4,
                                  background: 'rgba(128,128,128,0.08)',
                                },
                              })
                            : h(
                                'div',
                                {
                                  style: {
                                    height: 78,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: 11,
                                    color: 'var(--text-secondary, #888)',
                                  },
                                },
                                '无预览',
                              ),
                          h(
                            'div',
                            {
                              title: item.caption || '',
                              style: {
                                fontSize: 12,
                                fontWeight: 500,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              },
                            },
                            `${item.tag ? `[${item.tag}] ` : ''}${item.caption || item.handle || '未命名'}`,
                          ),
                          h(
                            'div',
                            { style: { fontSize: 11, color: 'var(--text-secondary, #6b7280)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                            `${item.fromChat || '未知'}${item.personaName ? ` · ${item.personaName}` : ''}`,
                          ),
                          h(
                            'div',
                            { style: { display: 'flex', gap: 4, justifyContent: 'flex-end' } },
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '2px 6px', fontSize: 11 },
                                disabled: 待审忙,
                                onClick: () => void 审批待审({ md5: item.md5 }),
                              },
                              '✓ 收入',
                            ),
                            h(
                              'button',
                              {
                                style: { ...S.btn(false, true), padding: '2px 6px', fontSize: 11 },
                                disabled: 待审忙,
                                onClick: () => void 拒绝待审({ md5: item.md5, block: true }),
                              },
                              '✗ 拉黑',
                            ),
                          ),
                        ),
                      ),
                    ),
                  )
                : null,
              偷图列表.length
                ? h(
                    'div',
                    {
                      style: {
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(136px, 1fr))',
                        gap: 8,
                        maxHeight: 280,
                        overflowY: 'auto',
                        paddingRight: 2,
                      },
                    },
                    偷图列表.slice(0, 30).map((item, idx) =>
                      h(
                        'div',
                        {
                          key: item.md5 || item.relPath || String(idx),
                          style: {
                            border: '1px solid var(--border-color, rgba(128,128,128,0.2))',
                            borderRadius: 8,
                            padding: 6,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            background: 'var(--bg-subtle, rgba(128,128,128,0.04))',
                          },
                        },
                        item.url
                          ? h('img', {
                              src: item.url,
                              alt: item.caption || '',
                              style: {
                                width: '100%',
                                height: 78,
                                objectFit: 'contain',
                                borderRadius: 4,
                                background: 'rgba(128,128,128,0.08)',
                              },
                            })
                          : h(
                              'div',
                              {
                                style: {
                                  height: 78,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontSize: 11,
                                  color: 'var(--text-secondary, #888)',
                                },
                              },
                              '无预览',
                            ),
                        h(
                          'div',
                          {
                            title: item.caption || '',
                            style: {
                              fontSize: 12,
                              fontWeight: 500,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            },
                          },
                          item.caption || item.handle || '未命名',
                        ),
                        h(
                          'div',
                          { style: { fontSize: 11, color: 'var(--text-secondary, #6b7280)', display: 'flex', justifyContent: 'space-between', gap: 4 } },
                          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${item.fromChat || '未知'}${(() => {
                            const ids = Array.isArray(item.personaIds) && item.personaIds.length
                              ? item.personaIds
                              : (item.personaId ? [item.personaId] : [])
                            const 名表 = new Map((Array.isArray(配置 && 配置.人设列表) ? 配置.人设列表 : []).map((p) => [p && p.id, (p && (p.name || p.id)) || '']))
                            const labels = ids.map((id) => 名表.get(id) || id).filter(Boolean)
                            if (!labels.length && item.personaName) labels.push(item.personaName)
                            return labels.length ? ` [${labels.join('、')}]` : ''
                          })()}${(() => {
                            const pid = String(item.packId || '').trim()
                            if (!pid || pid === 'dsh-meme-user') return ''
                            const 包表 = new Map((态 && Array.isArray(态.表情图库列表) ? 态.表情图库列表 : []).map((pack) => [String((pack && pack.id) || '').trim(), String((pack && (pack.name || pack.id)) || '').trim()]))
                            return ` · ${包表.get(pid) || pid}`
                          })()} · ${来源标(item.source)}`),
                          h('span', null, `反杀${item.useCount || 0}`),
                        ),
                        h(
                          'button',
                          {
                            style: { ...S.btn(false, true), padding: '2px 6px', fontSize: 11, alignSelf: 'flex-end' },
                            disabled: 偷图忙,
                            onClick: () => 删除偷图(item),
                          },
                          '删除',
                        ),
                      ),
                    ),
                  )
                : h(
                    'div',
                    { style: { fontSize: 12, color: 'var(--text-secondary, #888)', padding: '6px 0' } },
                    '还没有新偷到的表情包。群里聊起来后，小鲸鱼会边聊边顺手收图，群热图也会自动入库并回流反杀。',
                  ),
              ),
              CollapsibleCard({
                title: '表情包与偷图细节参数',
                statusNode: h('span', { style: S.dim }, '双帧兼容 · 自动偷阈值 · 每日上限 · 待审池'),
                open: 展GIF细节,
                onToggle: () => 设展GIF细节(!展GIF细节),
                children: h(
                  'div',
                  null,
                  转Gif开
                    ? SwitchRow({
                        label: '双帧静态 GIF 兼容',
                        checked: 配置.表情包GIF双帧兼容 !== false,
                        onChange: (v) => 改配置({ 表情包GIF双帧兼容: v }),
                        desc: '静态图转 2 帧同画面（肉眼完全静止）100% 触发 PC 微信原生表情气泡；若单帧已生效可关闭',
                      })
                    : null,
                  偷图模式值 === 'auto'
                    ? FieldRow({
                        label: '群热图自动偷阈值（人）',
                        children: h('input', 整数框属性('热图自动偷阈值', 2, 2, 10)),
                        desc: '同一群里同一张图被 ≥N 个不同人发过（或累计 ≥N+1 次）即静默自动收进图库',
                      })
                    : null,
                  偷图模式值 !== 'off'
                    ? FieldRow({
                        label: '每日偷图上限（张）',
                        children: h('input', 整数框属性('偷图每日上限', 10, 0, 50)),
                        desc: '0 = 不限；防止热闹群聊把「我的收藏」灌爆（已接入 AI 偏好硬质检与删图 MD5 永久拉黑）',
                      })
                    : null,
                  偷图模式值 !== 'off'
                    ? SwitchRow({
                        label: '静态梗图也可偷',
                        checked: 配置.静态梗图可偷 !== false,
                        onChange: (v) => 改配置({ 静态梗图可偷: v }),
                        desc: '群友发的普通静态梗图/小尺寸表情图片（非长截图）也自动发短引用，支持偷图与复读',
                      })
                    : null,
                  偷图模式值 !== 'off'
                    ? SwitchRow({
                        label: '偷图先入待审池（需我点头才进正式图库）',
                        checked: 配置.偷图需审核 === true,
                        onChange: (v) => 改配置({ 偷图需审核: v }),
                        desc: '开启后偷到的图先暂存待审池，逐张确认才写入正式图库；拒绝时可同步 MD5 永久拉黑',
                      })
                    : null,
                ),
              }),
            )
          })(),

          // 1.6 图库批量导入与自动打标
          (() => {
            const 原始图库们 = (态 && Array.isArray(态.表情图库列表)) ? 态.表情图库列表 : []
            const 可写图库们 = 原始图库们.filter((p) => p && p.writable !== false)
            const 候选图库 = 可写图库们.length ? 可写图库们 : 原始图库们
            const 图库们 = 候选图库.some((p) => p && String(p.id || '').trim() === 'dsh-meme-user')
              ? 候选图库
              : [{ id: 'dsh-meme-user', name: '我的收藏' }, ...候选图库]
            const 走宿主 = 配置.视觉走宿主账号 !== false
            const 反重力看图开 = 配置.反重力看图 !== false
            const 宿主视觉模型 = String(配置.宿主视觉模型 || '').trim()
            const 看图引擎说明 = 反重力看图开
              ? `当前实际看图引擎：反重力优先${宿主视觉模型 ? `，失败回落宿主视觉模型（${宿主视觉模型}）` : '，失败回落 DSH 宿主视觉'}`
              : (走宿主
                ? `当前实际看图引擎：DSH 宿主视觉模型${宿主视觉模型 ? `（${宿主视觉模型}）` : ''}`
                : '当前实际看图引擎：未启用（视觉走宿主账号已关闭）')
            return CollapsibleCard({
              title: '图库批量导入与自动打标',
              statusNode: h('span', { style: S.dim }, '批量导入 · 自动补标 · 强制重打标'),
              open: 展图库导入,
              onToggle: () => 设展图库导入(!展图库导入),
              children: h(
                'div',
                null,
                h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginBottom: 8 } }, 看图引擎说明),
                h(
                  'div',
                  { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginBottom: 8 } },
                  '图库已切换到微信桥自管目录，并支持浏览器全屏工作台与强制重打标（可清洗打歪/套话/缺词条目），不再依赖旧 dsh-meme 只读图库。',
                ),
              FieldRow({
                label: '目标图库',
                children: h(
                  'select',
                  {
                    style: { ...S.input, width: 260, maxWidth: '100%' },
                    value: 导入图库,
                    onChange: (e) => {
                      const v = e.target.value
                      设导入图库(v)
                      void 拉未标数(v)
                    },
                  },
                  图库们.map((pack) => {
                    const pid = String((pack && pack.id) || '').trim()
                    return h('option', { key: pid, value: pid }, `${(pack && (pack.name || pack.id)) || pid}（${pid}）`)
                  }),
                ),
                desc: 导入未标 == null ? '未打标数量：—' : `当前未打标：${导入未标} 张`,
              }),
              h(
                'div',
                { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 } },
                h('input', {
                  ref: 导入文件ref,
                  type: 'file',
                  multiple: true,
                  accept: '.jpg,.jpeg,.png,.gif,.webp',
                  style: { display: 'none' },
                  onChange: (e) => {
                    const files = Array.from((e && e.target && e.target.files) || [])
                    try { if (e && e.target) e.target.value = '' } catch (error) {}
                    void 处理批量导入(files)
                  },
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 导入忙 || 补标忙,
                    onClick: () => {
                      if (导入文件ref.current && typeof 导入文件ref.current.click === 'function') {
                        导入文件ref.current.click()
                      }
                    },
                  },
                  导入忙 ? '正在打标入库…' : '批量选择图片并自动打标入库',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    style: S.btn(false, true),
                    disabled: 补标忙 || 导入忙,
                    onClick: () => void 执行补标(),
                  },
                  补标忙 ? '正在补标未打标图片…' : '一键补标未打标图片',
                ),
              ),
              导入进度
                ? h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginTop: 8 } }, 导入进度)
                : null,
              导入结果.length
                ? h(
                    'div',
                    {
                      style: {
                        fontSize: 12,
                        marginTop: 6,
                        maxHeight: 120,
                        overflowY: 'auto',
                        paddingRight: 2,
                      },
                    },
                    导入结果.map((r, i) =>
                      h(
                        'div',
                        { key: String(i), style: { color: r.ok ? (r.duplicate === true ? 'var(--text-secondary, #6b7280)' : 'inherit') : 'var(--text-secondary, #b45309)' } },
                        r.ok
                          ? (r.duplicate === true
                            ? `↺ 跳过重复：${r.fileName || r.caption || ''}${r.说 ? `｜${r.说}` : ''}`
                            : `✓ [${r.tag || ''}] ${r.caption || r.fileName || ''}`)
                          : `✗ ${r.fileName || ''}：${r.说 || '失败'}`,
                      ),
                    ),
                  )
                : null,
              补标进度
                ? h('div', { style: { fontSize: 12, color: 'var(--text-secondary, #6b7280)', marginTop: 8 } }, 补标进度)
                : null,
              补标结果 && Array.isArray(补标结果.items) && 补标结果.items.length
                ? h(
                    'div',
                    {
                      style: {
                        fontSize: 12,
                        marginTop: 6,
                        maxHeight: 140,
                        overflowY: 'auto',
                        paddingRight: 2,
                      },
                    },
                    补标结果.items.slice(0, 40).map((x, i) =>
                      h(
                        'div',
                        { key: String(i), style: { color: x.ok ? 'inherit' : 'var(--text-secondary, #b45309)' } },
                        x.ok
                          ? `✓ [${x.tag || ''}] ${x.caption || ''}`
                          : `✗ ${x.path || ''}：${x.说 || '失败'}`,
                      ),
                    ),
                  )
                : null,
              ),
            })
          })(),

          // 2. 视觉看图与语音听写（高频区）
          (() => {
            const 走宿主 = 配置.视觉走宿主账号 !== false
            const 反重 = (态 && 态.反重力) || {}
            const 反重力看图开 = 配置.反重力看图 !== false
            const 有反重力人设 = Array.isArray(配置.人设列表) && 配置.人设列表.some((p) => p && p.engine === 'agy')
            const 反重力模型 = String(配置.反重力模型 || 'gemini-4-hydrogen-low').trim()
            const 推荐反重力模型 = [
              { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low · 最省额推荐)' },
              { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
              { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
              { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
              { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
            ]
            const 目标池 = 反重.target || null
            const 反重力额度文 = 目标池
              ? `${目标池.label || 'Gemini'} · 5h 剩 ${目标池.fiveHourPct ?? '?'}% / 周剩 ${目标池.weeklyPct ?? '?'}%`
              : (反重.available ? 'agy 已就绪（点「刷新额度」拉取）' : (反重.binReason || '未检测到 agy.exe'))
            const 反重力额度样式 = !反重.available
              ? S.dim
              : (反重.quotaAllowed === false ? S.warn : S.ok)

            const 宿主模型目录 = 态.宿主模型 && typeof 态.宿主模型 === 'object' ? 态.宿主模型 : {}
            const 宿主可用 = Boolean(宿主模型目录.available)

            return h(
              'div',
              { style: S.card },
              h(
                'div',
                { style: S.h },
                h('span', null, '视觉看图与语音听写'),
                走宿主
                  ? h('span', { style: 宿主可用 ? S.ok : S.warn }, 宿主可用 ? '✓ 已直连 DSH 账号（免填密钥）' : '○ 未检测到 DSH 登录模型')
                  : h('span', { style: S.dim }, '已关闭 DSH 账号辅助通道'),
              ),
              SwitchRow({
                label: '识图',
                checked: 看图开,
                onChange: (v) => 改配置({ 看图: v }),
                desc: '收到图片 / 表情包优先走本机反重力强视觉，失败自动回落 DSH 宿主账号',
              }),
              看图开 || 有反重力人设
                ? h(
                    'div',
                    { style: S.subCard },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '反重力强多模态看图 / ACP 人设（Gemini 4）'),
                      h('span', { style: 反重力额度样式 }, 反重.available ? `● ${反重力额度文}` : `○ ${反重力额度文}`),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: { ...S.btn(false, true), marginLeft: 'auto' },
                          disabled: 忙,
                          onClick: 刷新反重力额度,
                        },
                        '刷新额度',
                      ),
                    ),
                    (() => {
                      const acp = 反重.acp
                      if (!acp || typeof acp !== 'object') return null
                      const asWorker = (w) => (w && typeof w === 'object' ? w : {})
                      const 在跑 = (w) => Boolean(w.running ?? w.运行中 ?? w.alive)
                      const 会话数 = (w) => {
                        const v = w.activeSessions ?? w.活跃会话数 ?? w.sessions
                        if (Array.isArray(v)) return v.length
                        const n = Number(v)
                        return Number.isFinite(n) ? Math.max(0, n) : 0
                      }
                      const 群W = asWorker(acp.group || acp.群聊 || acp.sandbox)
                      const 主W = asWorker(acp.owner || acp.主人 || acp.master)
                      const 轮 = Number(acp.totalTurns ?? acp.累计轮数 ?? acp.turns) || 0
                      const tok = Number(acp.totalTokens ?? acp.总tokens ?? acp.tokens) || 0
                      const kTok = (n) => {
                        const v = Number(n) || 0
                        return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v)
                      }
                      const 会话列 = []
                      const 原始会话 = Array.isArray(acp.sessions)
                        ? acp.sessions
                        : (Array.isArray(acp.activeSessions) ? acp.activeSessions : [])
                      for (const s of 原始会话) {
                        if (!s || typeof s !== 'object') continue
                        会话列.push({
                          聊天: String(s.chat || s.聊天 || s.title || '').trim(),
                          轮: Number(s.turns ?? s.轮数 ?? s.rounds) || 0,
                          上下文: Number(s.contextTokens ?? s.上下文tokens ?? s.tokens) || 0,
                        })
                        if (会话列.length >= 5) break
                      }
                      const worker文 = (label, w) =>
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 } },
                          h('span', { style: { fontWeight: 600 } }, label),
                          h('span', { style: 在跑(w) ? S.ok : S.dim }, 在跑(w) ? '● 运行中' : '○ 待命'),
                          h('span', { style: S.dim }, `活跃会话 ${会话数(w)}`),
                        )
                      return h(
                        'div',
                        {
                          style: {
                            ...S.subCard,
                            margin: '0 0 8px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                            background: 'rgba(127,127,127,.045)',
                          },
                        },
                        h(
                          'div',
                          { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                          h('span', { style: { fontSize: 12.5, fontWeight: 700 } }, '反重力 ACP 常驻 Worker'),
                          acp.enabled === false ? h('span', { style: S.dim }, '已关') : h('span', { style: S.ok }, '● 常驻'),
                          h('span', { style: S.dim }, `累计 ${轮} 轮 · ${kTok(tok)} tokens`),
                        ),
                        worker文('群聊沙箱 Worker', 群W),
                        worker文('主人私聊 Worker', 主W),
                        会话列.length
                          ? h(
                              'div',
                              { style: { ...S.hint, display: 'flex', gap: 10, flexWrap: 'wrap' } },
                              会话列.map((s, i) =>
                                h('span', { key: `acp-s-${i}` }, `${s.聊天 || '会话'}：${s.轮} 轮 / ${kTok(s.上下文)} tok`),
                              ),
                            )
                          : null,
                      )
                    })(),
                    看图开
                      ? SwitchRow({
                          label: '优先用反重力看图',
                          checked: 反重力看图开,
                          onChange: (v) => 改配置({ 反重力看图: v }),
                          desc: '看图与反重力人设共用 5h/周保底水位；硬锁禁超额计费，触底或报错无缝回落 DSH（人设回落同人设 DSH 引擎）',
                        })
                      : null,
                    (看图开 && 反重力看图开) || 有反重力人设
                      ? FieldRow({
                          label: '反重力模型',
                          children: h(
                            'div',
                            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                            h(
                              'select',
                              {
                                style: { ...S.input, minWidth: 240 },
                                value: 推荐反重力模型.some((x) => x.id === 反重力模型) ? 反重力模型 : '__custom__',
                                onChange: (e) => {
                                  const v = e.target.value
                                  if (v !== '__custom__') 改配置({ 反重力模型: v })
                                },
                              },
                              ...推荐反重力模型.map((m) => h('option', { key: m.id, value: m.id }, m.label)),
                              h('option', { value: '__custom__' }, '自定义模型 ID…'),
                            ),
                            h('input', {
                              style: { ...S.input, width: 190 },
                              value: 反重力模型,
                              placeholder: 'gemini-4-hydrogen-low',
                              onChange: (e) => 改配置({ 反重力模型: e.target.value }),
                            }),
                          ),
                          desc: 'Gemini 池与 Claude 池独立；强制会话级关闭超额付费（useG1Credits=false）',
                        })
                      : null,
                  )
                : null,
              h(
                'div',
                { style: { ...S.row, marginTop: 8, marginBottom: 4 } },
                h(
                  'button',
                  { type: 'button', style: S.btn(false, true), disabled: 通道测中 || 忙, onClick: 测辅助通道 },
                  通道测中 ? '正在测试通道…' : '测试 DSH 账号通道（不发微信）',
                ),
                通道测果
                  ? h('span', { style: 通道测果.ok ? S.ok : S.bad }, 通道测果.说 || (通道测果.ok ? '通道畅通' : '通道异常'))
                  : h('span', { style: S.dim }, '2 秒验证 DSH 账号直连是否畅通'),
              ),
              SwitchRow({
                label: '语音转文字',
                checked: 语音开,
                onChange: (v) => 改配置({ 语音转文字: v }),
                desc: '把微信语音条转成文字再进对话；接口填 local 或留空将自动走本机离线 faster-whisper 听写',
              }),
              !语音开 ? h('div', { style: S.hint }, '已关闭语音转文字；开启后默认走本机离线 faster-whisper 听写。') : null,
            )
          })(),

          // 2.5 多模态底层参数（收纳进「画图与多模态底层参数」折叠卡片）
          (() => {
            const 走宿主 = 配置.视觉走宿主账号 !== false
            const 反重 = (态 && 态.反重力) || {}
            const 反重力看图开 = 配置.反重力看图 !== false
            const 有反重力人设 = Array.isArray(配置.人设列表) && 配置.人设列表.some((p) => p && p.engine === 'agy')
            const 宿主模型目录 = 态.宿主模型 && typeof 态.宿主模型 === 'object' ? 态.宿主模型 : {}
            const 宿主提供方 = Array.isArray(宿主模型目录.providers) ? 宿主模型目录.providers : []
            const 已配辅助模型 = String(配置.宿主辅助模型 || '').trim()
            const 辅助在目录 = !已配辅助模型 || 宿主提供方.some((p) =>
              (Array.isArray(p.models) ? p.models : []).some((m) => `${p.id}::${m.id}` === 已配辅助模型),
            )
            const 已配视觉模型 = String(配置.宿主视觉模型 || '').trim()
            const 视觉在目录 = !已配视觉模型 || 宿主提供方.some((p) =>
              (Array.isArray(p.models) ? p.models : []).some((m) => m.image !== false && `${p.id}::${m.id}` === 已配视觉模型),
            )
            const 默认选 = 宿主模型目录.defaultSelection
            const 默认提示 =
              默认选 && 默认选.model
                ? `自动跟随 DSH 账号（优先轻量识图，当前默认：${默认选.model}）`
                : '自动跟随 DSH 账号（优先轻量识图模型）'

            return h(
              'div',
              null,
              (看图开 && 反重力看图开) || 有反重力人设
                ? h(
                    'div',
                    null,
                    FieldRow({
                      label: '反重力回落保底水位（看图与对话共用）',
                      children: h(
                        'div',
                        { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
                        h('span', { style: S.dim }, '5 小时余量 ≤'),
                        h('input', 整数框属性('反重力五小时保底', 25, 0, 95, { width: 64 })),
                        h('span', { style: S.dim }, '% 或 周余量 ≤'),
                        h('input', 整数框属性('反重力周保底', 20, 0, 95, { width: 64 })),
                        h('span', { style: S.dim }, '% 时自动回落 DSH'),
                      ),
                      desc: '保底留给你日常写代码；同一张图按内容哈希本地缓存，不重复消耗额度',
                    }),
                    FieldRow({
                      label: '反重力对话超时（秒）',
                      children: h('input', 整数框属性('反重力对话超时秒', 120, 30, 300, { width: 80 })),
                      desc: '30..300 秒，默认 120；主人私聊与群聊沙箱共用，超时中断后回落 DSH 同人设',
                    }),
                    FieldRow({
                      label: '主人私聊默认附目录',
                      top: true,
                      children: h(CommaListInput, {
                        key: 'agy-extradirs-' + 表单重置号,
                        items: Array.isArray(配置.反重力主人附目录)
                          ? 配置.反重力主人附目录
                          : (配置.反重力主人附目录 ? [String(配置.反重力主人附目录)] : []),
                        splitRe: /[,，\n\r]+/,
                        placeholder: '可选：主人私聊挂载的额外目录，逗号分隔；群聊强制隔离沙箱',
                        desc: '绝对路径，最多 12 项；仅主人私聊生效，群聊永不挂载，且不参与脱敏导出',
                        onChange: (list) => 改配置({ 反重力主人附目录: list }),
                      }),
                    }),
                    FieldRow({
                      label: 'agy 路径（可选）',
                      children: h('input', {
                        style: { ...S.input, minWidth: 260, width: '100%', maxWidth: 420 },
                        value: String(配置.反重力路径 || ''),
                        placeholder: '留空自动探测 agy.exe',
                        onChange: (e) => 改配置({ 反重力路径: e.target.value }),
                      }),
                      desc: 反重.binPath ? `已探测：${反重.binPath}` : '留空将自动查找 %LOCALAPPDATA%\\agy\\bin\\agy.exe 与 PATH',
                    }),
                  )
                : null,
              SwitchRow({
                label: '直连 DSH 登录账号（免密钥）',
                checked: 走宿主,
                onChange: (v) => 改配置({ 视觉走宿主账号: v }),
                desc: '兜底看图、人物卡提炼与大事件总结直接复用 DSH 已登录账号，无需外部 API Key',
              }),
              走宿主
                ? FieldRow({
                    label: '宿主辅助模型',
                    children: h(
                      'select',
                      {
                        style: { ...S.input, minWidth: 280, maxWidth: '100%' },
                        value: 配置.宿主辅助模型 || '',
                        onChange: (e) => 改配置({ 宿主辅助模型: e.target.value }),
                      },
                      h('option', { value: '' }, 默认提示),
                      !辅助在目录
                        ? h('option', { key: '__saved_aux__', value: 已配辅助模型 }, `当前已配（未在目录中）：${已配辅助模型}`)
                        : null,
                      宿主提供方.map((p) =>
                        h(
                          'optgroup',
                          { key: p.id, label: p.name || p.id },
                          (Array.isArray(p.models) ? p.models : []).map((m) =>
                            h(
                              'option',
                              { key: p.id + '::' + m.id, value: p.id + '::' + m.id },
                              `${m.name || m.id}${m.image === true ? '（支持看图）' : m.image === false ? '（仅文本）' : ''}`,
                            ),
                          ),
                        ),
                      ),
                    ),
                    desc: '留空自动挑支持看图的轻量模型（如 deepseek-flash）',
                  })
                : null,
              走宿主 && 看图开
                ? FieldRow({
                    label: '宿主视觉模型',
                    children: h(
                      'select',
                      {
                        style: { ...S.input, minWidth: 280, maxWidth: '100%' },
                        value: 配置.宿主视觉模型 || '',
                        onChange: (e) => 改配置({ 宿主视觉模型: e.target.value }),
                      },
                      h('option', { value: '' }, '沿用宿主辅助模型 / 自动挑选'),
                      !视觉在目录
                        ? h('option', { key: '__saved_vis__', value: 已配视觉模型 }, `当前已配（未在目录中）：${已配视觉模型}`)
                        : null,
                      宿主提供方.map((p) => {
                        const imgModels = (Array.isArray(p.models) ? p.models : []).filter((m) => m.image !== false)
                        if (!imgModels.length) return null
                        return h(
                          'optgroup',
                          { key: p.id, label: p.name || p.id },
                          imgModels.map((m) =>
                            h(
                              'option',
                              { key: p.id + '::' + m.id, value: p.id + '::' + m.id },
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
                    children: h('input', 整数框属性('看图缓存上限', 500, 50, 5000, { width: 100 })),
                    desc: '条；超了自动按时间清最旧的（启动 + 每小时）',
                  })
                : null,
              语音开
                ? h(
                    'div',
                    null,
                    FieldRow({
                      label: '语音接口',
                      children: h('input', {
                        style: { ...S.input, width: 380, maxWidth: '100%' },
                        value: 配置.语音接口 || '',
                        placeholder: 'local 或留空 = 本机离线 faster-whisper；也可填 OpenAI 兼容 STT 地址',
                        onChange: (e) => 改配置({ 语音接口: e.target.value }),
                      }),
                    }),
                    String(配置.语音接口 || '').trim() && String(配置.语音接口 || '').trim().toLowerCase() !== 'local'
                      ? FieldRow({
                          label: '语音模型',
                          children: h('input', {
                            style: { ...S.input, width: 260 },
                            value: 配置.语音模型 || '',
                            placeholder: '远端 OpenAI 兼容 STT 模型名（如 whisper-1）',
                            onChange: (e) => 改配置({ 语音模型: e.target.value }),
                          }),
                        })
                      : null,
                  )
                : h('div', { style: S.hint }, '已关闭语音转文字；开启后默认走本机离线 faster-whisper 听写。'),
              h('div', { style: { ...S.hint, marginTop: 4 } }, '同一张图按内容 SHA256 本地缓存；群批落盘即后台预热，攒批结束毫秒级命中。'),
            )
          })(),

          // 5. B 站看片登录（dsh-bili-humanism 原地扫码 + 暂停解锁）
          h(
            'div',
            { style: S.card },
            h(
              'div',
              { style: S.h },
              h('span', null, 'B 站看片登录（dsh-bili-humanism）'),
              bili态
                ? bili态.loggedIn && !bili态.paused
                  ? h('span', { style: S.ok }, `✓ 已登录：${bili态.uname || bili态.mid}`)
                  : bili态.paused
                    ? h('span', { style: S.bad }, `⚠ 已暂停（${bili态.pauseReason || 'PERSISTENT_PAUSE'}）`)
                    : h('span', { style: S.warn }, '○ 未登录 / Cookie 已过期')
                : h('span', { style: S.dim }, '点击检查状态或直接扫码刷新独立会话'),
            ),
            h(
              'div',
              { style: { ...S.row, gap: 8, marginTop: 4 } },
              h(
                'button',
                { type: 'button', style: S.btn(true, true), disabled: bili忙, onClick: 开始bili扫码 },
                bili二维码 ? '刷新二维码' : '扫码登录 B 站',
              ),
              bili二维码
                ? h('button', { type: 'button', style: S.btn(false, true), onClick: 取消bili扫码 }, '取消扫码')
                : null,
              h(
                'button',
                { type: 'button', style: S.btn(false, true), disabled: bili忙, onClick: 查bili登录态 },
                bili忙 ? '检查中…' : '检查登录态',
              ),
              bili态 && bili态.paused
                ? h(
                    'button',
                    { type: 'button', style: S.btn(false, true), disabled: bili忙, onClick: 解锁bili暂停 },
                    '解除暂停锁',
                  )
                : null,
            ),
            bili说 ? h('div', { style: { fontSize: 12, marginTop: 6, color: bili说.startsWith('✓') ? '#198754' : bili说.startsWith('⚠') ? '#dc3545' : undefined } }, bili说) : null,
            bili二维码 && bili二维码.svgDataUrl
              ? h(
                  'div',
                  {
                    style: {
                      marginTop: 10,
                      padding: 12,
                      borderRadius: 8,
                      border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
                      background: 'rgba(127,127,127,.04)',
                      display: 'inline-flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 6,
                    },
                  },
                  h('img', {
                    src: bili二维码.svgDataUrl,
                    alt: 'B 站官方登录二维码',
                    style: { width: 220, height: 220, background: '#fff', borderRadius: 6, border: '1px solid #e5e7eb' },
                  }),
                  h('div', { style: S.dim }, '手机哔哩哔哩 App 扫一扫 → 点「确认登录」（独立会话稳用约 180 天）'),
                )
              : null,
            h(
              'div',
              { style: { ...S.hint, marginTop: 6 } },
              '纯走 B 站官方网页扫码接口，生成与浏览器隔离的独立会话并自动保存 refresh_token、解除 PERSISTENT_PAUSE 锁；换完凭据后重启一次 DSH 让看片插件加载新 Cookie 即可。',
            ),
          ),
        ]
      }


      // ============================================================
      // Tab 3：能力与素材（二级胶囊：说话与表情 / 画图与多模态 / B 站看片登录）
      // ============================================================
      const 能力与素材页 = () => {
        const 聊天卡 = 聊天与多模态页()
        const 路由卡 = 路由与权限页()
        return h(
          'div',
          null,
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
            h(
              'button',
              { type: 'button', style: S.pillBtn(媒体子页 === 'chat'), onClick: () => 设媒体子页('chat') },
              '说话与表情',
            ),
            h(
              'button',
              { type: 'button', style: S.pillBtn(媒体子页 === 'draw'), onClick: () => 设媒体子页('draw') },
              '画图与多模态',
            ),
            h(
              'button',
              { type: 'button', style: S.pillBtn(媒体子页 === 'bili'), onClick: () => 设媒体子页('bili') },
              'B 站看片登录',
            ),
          ),
          媒体子页 === 'chat'
            ? h('div', null, 聊天卡[0], 聊天卡[1], 聊天卡[2])
            : 媒体子页 === 'draw'
              ? h(
                  'div',
                  null,
                  路由卡[5],
                  聊天卡[3],
                  CollapsibleCard({
                    title: '画图与多模态底层参数',
                    statusNode: h('span', { style: S.dim }, 'CDP · 超时 · 配额 · 宿主模型 · 语音'),
                    open: 展多模态底层,
                    onToggle: () => 设展多模态底层(!展多模态底层),
                    children: h(
                      'div',
                      null,
                      h('div', { style: S.subH }, '网页版画图底层'),
                      路由卡[6],
                      h('div', { style: S.subH }, '看图与语音底层'),
                      聊天卡[4],
                    ),
                  }),
                )
              : h('div', null, 聊天卡[5]),
        )
      }
