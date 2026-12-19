// Wave A3 深度审计回归：R4-07~R4-11 / R5-03~R5-07 / R5-16~R5-18 / R5-20
//   node --test tests/test_deep_audit_r45_node_core.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  parseMpWeixinUrl,
  extractMpArticle,
  parseBiliOpusUrl,
  normalizeBiliImageUrl,
  extractBiliOpusFromHtml,
  extractBiliDynamicFromApi,
  parseTiebaPostUrl,
  normalizeTiebaImageUrl,
  extractTiebaThreadFromApi,
  parseGithubUrl,
  formatGithubPayload,
  normalizeDoubanImageUrl,
  extractDoubanFromHtml,
  parseReadableArticleUrl,
} from '../lib/logic/article_parsers.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('R4-10：parseMpWeixinUrl 只认 /s 与 /s/...，拒绝 /search 等旁路路径', () => {
  assert.equal(parseMpWeixinUrl('https://mp.weixin.qq.com/s/AbCd123?scene=1').ok, true)
  assert.equal(parseMpWeixinUrl('https://mp.weixin.qq.com/s?__biz=MzA==&mid=1&idx=1&sn=abc').ok, true)
  assert.equal(parseMpWeixinUrl('https://mp.weixin.qq.com/search?query=x').ok, false)
  assert.equal(parseMpWeixinUrl('https://mp.weixin.qq.com/sx/abc').ok, false)
})

test('R4-07/R4-10/R4-11：公众号正文跳过注释/脚本/自闭合 div，实体单遍解码且输入截断', () => {
  const html = [
    '<html><head>',
    '<meta property="og:title" content="A &amp;lt; B">',
    '</head><body>',
    '<div id="js_content">',
    '<div/>',
    '<script>var x = "<div>坏脚本</div>";</script>',
    '<!-- <div>坏注释</div> -->',
    '<p>正文安全内容 &amp;lt; 不二次解码</p>',
    '</div>',
    '<div id="js_tags">尾部不应混入</div>',
    '</body></html>',
  ].join('')
  const r = extractMpArticle(html, 500)
  assert.equal(r.ok, true)
  assert.equal(r.title, 'A &lt; B')
  assert.match(r.content, /正文安全内容 &lt; 不二次解码/)
  assert.doesNotMatch(r.content, /坏脚本|坏注释|尾部不应混入/)

  const src = read('lib/logic/article_parsers.js')
  assert.match(src, /const HTML输入上限 = 1_500_000/)
  assert.match(src, /const 截断HTML =/)
  assert.ok((src.match(/截断HTML\(/g) || []).length >= 3, '三大 HTML 入口应先做输入截断')
  assert.doesNotMatch(src, /html\.match\(\/window\\\.__INITIAL_STATE__\\s\*=\\s\*\/\)/)
})

test('R4-08：B 站动态 article.desc 非字符串安全、深递归有界、老专栏图链解码实体', () => {
  const apiPayload = {
    code: 0,
    data: {
      item: {
        id_str: '1',
        modules: {
          module_author: { name: '作者', pub_time: '2026-01-01' },
          module_dynamic: {
            desc: { text: '主文' },
            major: { article: { title: '文章标题', desc: 12345 } },
          },
        },
      },
    },
  }
  const r = extractBiliDynamicFromApi(apiPayload)
  assert.equal(r.ok, true)
  assert.match(r.content, /12345/)

  const deepParagraphs = [{ text: { nodes: [{ word: { words: '深层正文' } }] } }]
  for (let i = 0; i < 16; i++) {
    deepParagraphs.push({ blockquote: { paragraphs: deepParagraphs.slice(-1) } })
  }
  const state = {
    detail: {
      id_str: '9',
      modules: [
        { module_type: 'MODULE_TYPE_TITLE', module_title: { text: '深递归' } },
        { module_type: 'MODULE_TYPE_CONTENT', module_content: { paragraphs: deepParagraphs } },
      ],
    },
  }
  const deepHtml = `<html><body><script>window.__INITIAL_STATE__ = ${JSON.stringify(state)}</script></body></html>`
  const deepRes = extractBiliOpusFromHtml(deepHtml)
  assert.equal(deepRes.ok, true)
  assert.match(deepRes.content, /深层正文/)

  let chain = { modules: { module_author: { name: '转发尾' }, module_dynamic: { desc: { text: '最内层' } } }, id_str: '内' }
  for (let i = 0; i < 8; i++) {
    chain = {
      id_str: `层${i}`,
      modules: { module_author: { name: `层作者${i}` }, module_dynamic: { desc: { text: `层正文${i}` } } },
      orig: chain,
    }
  }
  const chainRes = extractBiliDynamicFromApi({ code: 0, data: { item: chain } })
  assert.equal(chainRes.ok, true)

  const legacyState = {
    readInfo: {
      title: '老专栏',
      content: '<p>老专栏正文内容足够长</p><img src="https://i0.hdslb.com/bfs/article/a.jpg?x=1&amp;y=2">',
    },
  }
  const legacyHtml = `<script>window.__INITIAL_STATE__ = ${JSON.stringify(legacyState)}</script>`
  const legacy = extractBiliOpusFromHtml(legacyHtml)
  assert.equal(legacy.ok, true)
  assert.ok(legacy.images.length >= 1)
  assert.match(legacy.images[0], /\?x=1&y=2$/)

  const badInitial = extractBiliOpusFromHtml('<script>window.__INITIAL_STATE__ = JSON.parse("{}")</script>')
  assert.equal(badInitial.ok, false)

  const multiState = {
    detail: {
      id_str: '10',
      modules: [
        { module_type: 'MODULE_TYPE_TITLE', module_title: { text: '多块正文' } },
        { module_type: 'MODULE_TYPE_CONTENT', module_content: { paragraphs: [{ text: { nodes: [{ word: { words: '第一块内容' } }] } }] } },
        { module_type: 'MODULE_TYPE_CONTENT', module_content: { paragraphs: [{ text: { nodes: [{ word: { words: '第二块内容' } }] } }] } },
      ],
    },
  }
  const multi = extractBiliOpusFromHtml(`<script>window.__INITIAL_STATE__ = ${JSON.stringify(multiState)}</script>`)
  assert.equal(multi.ok, true)
  assert.match(multi.content, /第一块内容/)
  assert.match(multi.content, /第二块内容/)
})

test('R4-09/R4-08：贴吧移除泛 bcebos 白名单、B 站/贴吧配图统一限 12 张', () => {
  assert.equal(normalizeTiebaImageUrl('https://tiebapic.baidu.com/forum/pic/item/a.jpg'), 'https://tiebapic.baidu.com/forum/pic/item/a.jpg')
  assert.equal(normalizeTiebaImageUrl('https://evil.bcebos.com/a.jpg'), '')
  assert.equal(normalizeTiebaImageUrl('https://bucket.bcebos.com/forum/pic/item/a.jpg'), '')
  assert.equal(parseTiebaPostUrl('https://tieba.baidu.com/p/1234567').ok, true)

  const imgs = Array.from({ length: 20 }, (_, i) =>
    ({ type: 3, origin_src: `https://tiebapic.baidu.com/forum/pic/item/${i}.jpg` }))
  const tiebaPayload = {
    errno: 0,
    data: {
      forum: { name: '测试吧' },
      thread: { id: '1234567', title: '多图帖', reply_num: 1 },
      post_list: [{ floor: 1, author: { name: '楼主' }, content: [{ type: 0, text: '多图正文' }, ...imgs] }],
    },
  }
  const tieba = extractTiebaThreadFromApi(tiebaPayload)
  assert.equal(tieba.ok, true)
  assert.equal(tieba.images.length, 12)

  const biliPics = Array.from({ length: 20 }, (_, i) => `https://i0.hdslb.com/bfs/article/${i}.jpg`)
  const biliPayload = {
    code: 0,
    data: {
      item: {
        id_str: '2',
        modules: {
          module_author: { name: '作者' },
          module_dynamic: { desc: { text: '配图动态' }, major: { draw: { items: biliPics } } },
        },
      },
    },
  }
  const bili = extractBiliDynamicFromApi(biliPayload)
  assert.equal(bili.ok, true)
  assert.equal(bili.images.length, 12)
  assert.equal(normalizeBiliImageUrl('https://i0.hdslb.com/bfs/article/x.jpg'), 'https://i0.hdslb.com/bfs/article/x.jpg')
})

test('R4-08/R4-11：GitHub tag 校验与 payload 字段限长', () => {
  assert.equal(parseGithubUrl('https://github.com/nodejs/node/releases/tag/v1.0.0').tag, 'v1.0.0')
  assert.equal(parseGithubUrl('https://github.com/nodejs/node/releases/tag/%E4%B8%AD%E6%96%87').ok, true)
  assert.equal(parseGithubUrl('https://github.com/nodejs/node/releases/tag/v1..0').ok, false)
  assert.equal(parseGithubUrl('https://github.com/nodejs/node/releases/tag/a%2Fb').ok, false)
  assert.equal(parseGithubUrl('https://github.com/nodejs/node/releases/tag/a%5Cb').ok, false)
  assert.equal(parseGithubUrl(`https://github.com/nodejs/node/releases/tag/${'a'.repeat(101)}`).ok, false)
  assert.equal(parseGithubUrl('https://github.com/nodejs/node/releases/tag/%').ok, false)
  const ctrl = parseGithubUrl('https://github.com/nodejs/node/releases/tag/%00v1.0.0')
  assert.equal(ctrl.ok, true)
  assert.equal(ctrl.tag.includes('\u0000'), false)

  const payload = formatGithubPayload({
    kind: 'repo',
    repoData: {
      full_name: 'a/b',
      owner: { login: 'a' },
      description: 'D'.repeat(900),
      topics: ['T'.repeat(80), 'ok'],
    },
    readmeText: 'readme',
  })
  assert.equal(payload.ok, true)
  assert.ok(!payload.text.includes('D'.repeat(301)))
  assert.ok(!payload.text.includes('T'.repeat(31)))

  const issue = formatGithubPayload({
    kind: 'issue',
    issueData: {
      number: 1,
      title: 'issue',
      state: 'open',
      labels: Array.from({ length: 20 }, (_, i) => ({ name: `L${i}-${'x'.repeat(60)}` })),
      body: 'body',
    },
  })
  assert.equal(issue.ok, true)
  assert.ok(!issue.text.includes('x'.repeat(40)))
})

test('R4-07/R4-10：豆瓣作者线性提取、div 扫描跳过注释/脚本/自闭合且配图限 8 张', () => {
  const imgs = Array.from({ length: 12 }, (_, i) =>
    `<img src="https://img1.doubanio.com/view/group_topic/l/public/p${i}.jpg">`).join('')
  const html = [
    '<html><head><title>帖子 - 豆瓣</title></head><body>',
    '<span class="user-a from"><a href="/people/1/">豆瓣作者</a></span>',
    '<strong class="rating_num">9.5</strong>',
    '<div class="topic-richtext">',
    '<div/>',
    '<script>var s = "</div>";</script>',
    '<!-- </div> -->',
    '<p>这是豆瓣帖子正文，内容足够长。</p>',
    imgs,
    '</div>',
    '</body></html>',
  ].join('')
  const r = extractDoubanFromHtml(html)
  assert.equal(r.ok, true)
  assert.equal(r.author, '豆瓣作者')
  assert.equal(r.rating, '9.5')
  assert.match(r.content, /豆瓣帖子正文/)
  assert.equal(r.images.length, 8)
  assert.equal(normalizeDoubanImageUrl('https://img1.doubanio.com/view/group_topic/l/public/p1.jpg'),
    'https://img1.doubanio.com/view/group_topic/l/public/p1.jpg')
  assert.equal(parseReadableArticleUrl('https://www.douban.com/group/topic/1234567/').site, 'douban')
  assert.equal(parseBiliOpusUrl('https://www.bilibili.com/opus/1234567890').ok, true)
})

test('R5-03/R5-16/R5-17：会话生命周期架构守卫', () => {
  const src = read('lib/host/session_lifecycle.js')
  const inbound = read('lib/host/inbound_outbound.js')
  assert.doesNotMatch(src, /挂了工具闸\.delete\(键\)/)
  assert.match(src, /rt\.cleanupSessionRuntime\(键\)/)
  assert.match(src, /WX_NOTIFY_TITLE/)
  assert.match(src, /群聊精简AgentMap/)
  assert.match(src, /工具闸AgentMap/)
  assert.match(src, /旧会话轮换锁/)
  assert.match(src, /旧会话轮换锁\.add\(键\)/)
  assert.match(src, /旧会话轮换锁\.delete\(键\)/)
  assert.doesNotMatch(src, /同会话绑定数 === 0/)
  assert.match(src, /const 是否默认共享 =/)
  assert.match(src, /旧会话仍共享/)
  assert.match(src, /回滚新会话/)
  assert.match(src, /轮换状态落盘定时/)
  assert.match(src, /const 记有界 =/)
  assert.match(src, /记有界\(群聊精简名单/)
  assert.match(src, /记有界\(会话最近对话/)
  assert.match(src, /记有界\(上次报错通知/)
  assert.match(src, /记有界\(会话工作区缓存/)
  assert.match(src, /记有界\(上次轮换时间/)
  const syncStart = src.indexOf('const 同步群聊工具面 =')
  const syncEnd = src.indexOf('/** 给这间会话的 agent 挂一个工具闸', syncStart)
  const syncBlock = src.slice(syncStart, syncEnd)
  assert.ok(syncBlock.indexOf('if (!计算.length)') < syncBlock.indexOf('prevOff()'), '空交集必须先于 prevOff 返回')
  assert.ok(src.indexOf('提交绑定(读配置()') < src.indexOf('待交接前言.set(新键'), '待交接前言必须在提交绑定成功后写入')
  assert.match(inbound, /旧会话仍在服役/)
  assert.ok(inbound.indexOf('旧会话仍在服役') < inbound.indexOf('刚换态.cleanup?.()'))
})

test('R5-04/R5-05/R5-06/R5-07/R5-18/R5-20：人物卡与出站暗记守卫', () => {
  const src = read('lib/host/profile_memory.js')
  const wxSay = read('lib/host/tools/wx_say.js')
  assert.match(src, /error\.code === 'ENOENT'/)
  assert.match(src, /\.corrupt\.\$\{Date\.now\(\)\}\.json/)
  assert.match(src, /提炼前存在/)
  assert.match(src, /提炼前存在 && !最新表\[键\]/)
  assert.match(src, /清联系人画像缓存\(键, 写卡\.name\)/)
  assert.doesNotMatch(src, /画像注入记录\.clear\(\)/)
  assert.match(src, /列出活跃记忆桶\(配置\)/)
  assert.match(src, /最新记忆/)
  assert.match(src, /if \(!force && \(源未变 \|\| \(已有有效 && 日记\.日期 !== 今天\)\)\) continue/)
  assert.match(src, /diaryMtimeByKey\[键\]\) === Number\(日记\.mtimeMs\)/)
  assert.match(src, /info\.isMaster && 是主人\(info\.id, info\.name\)/)
  assert.match(src, /配置\.外人人物卡 === false/)
  assert.match(src, /isAiPeerAccount\(配置, tid, tnm\)/)
  assert.match(src, /isAiPeerAccount\(配置, info\.id, info\.name\)/)
  assert.match(src, /isMaster: !外人轮\.has\(sessionKey\) && \(!现人 \|\| 是主人\(现人\.id, 现人\.name\)\)/)
  assert.match(wxSay, /isMaster: !外人轮\.has\(键\) && \(!现人 \|\| 是主人\(现人\.id, 现人\.name\)\)/)
})

test('群聊绑定会话自动关闭 agentTeams 守卫：幂等且兼容缺失服务', () => {
  const src = read('lib/host/session_lifecycle.js')
  assert.match(src, /const 关闭群聊团队模式 = \(agent, 键\) =>/)
  assert.match(src, /if \(teams\.isEnabled\(agent\) !== true\) return/)
  assert.match(src, /teams\.setEnabled\(agent, false\)/)
  assert.match(src, /if \(是纯群\) 关闭群聊团队模式\(agent, 键\)/)
  const fnStart = src.indexOf('const 关闭群聊团队模式 =')
  const fnEnd = src.indexOf('/** 对纯群聊绑定的非主人轮收窄工具面', fnStart)
  const fnCode = src.slice(fnStart, fnEnd) + '\nreturn 关闭群聊团队模式'
  const logs = []
  let enabled = true
  let calls = 0
  const teams = {
    isEnabled: () => enabled,
    setEnabled: async (_agent, next) => { calls += 1; enabled = next },
  }
  const make = (ctxObj) => new Function('ctx', '记账', fnCode)(ctxObj, (m) => logs.push(m))
  const closeFn = make({ agentTeams: teams })
  closeFn({ ctx: {} }, 'session-g1')
  assert.equal(calls, 1)
  assert.equal(enabled, false)
  // 再次调用应幂等跳过，不重复触发 setEnabled
  closeFn({ ctx: {} }, 'session-g1')
  assert.equal(calls, 1)
  // 无 agentTeams 服务或抛错时不外泄异常
  const noService = make({})
  assert.doesNotThrow(() => noService({}, 'session-g2'))
})
