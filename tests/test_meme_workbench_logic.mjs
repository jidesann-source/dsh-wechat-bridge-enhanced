// lib/logic/meme_workbench.js 纯逻辑单测（node:test）
//
// 跑法：node --test tests/test_meme_workbench_logic.mjs
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MEME_PACK_ID_RE,
  STANDARD_MEME_TAGS,
  DEFAULT_STICKER_EMOTIONS,
  isValidMemePackId,
  isSafeRelMemePath,
  isSafeDrawFileName,
  normalizeMemeWorkbenchUrl,
  extractPackAndRelFromMemeUrl,
  assessMemeQuality,
  filterMemeRowsByMode,
  buildMemeRetagVisionPrompt,
  parseMemeRetagResult,
  buildWorkbenchRedrawInstruction,
  buildBatchEmotionPrompt,
  normalizeWorkbenchBatchInput,
} from '../lib/logic/meme_workbench.js'
import { filterEnabledMemes, filterMemesForPersona } from '../lib/logic/meme.js'

test('isValidMemePackId：只放行 1~60 位字母/数字/连字符/下划线且首字符为字母数字', () => {
  assert.ok(MEME_PACK_ID_RE instanceof RegExp)
  for (const ok of ['a', 'dsh-meme-user', 'dafeiyu-001', 'maid_emoji', 'A'.repeat(60)]) {
    assert.equal(isValidMemePackId(ok), true, ok)
  }
  for (const bad of ['', '   ', '../evil', 'a/b', 'a b', 'a.b', '-abc', '_abc', '中文包', 'A'.repeat(61), null, undefined]) {
    assert.equal(isValidMemePackId(bad), false, String(bad))
  }
})

test('isSafeRelMemePath：放行受控图片相对路径，拦截穿越、空段、盘符与非法后缀', () => {
  for (const ok of ['a.png', 'memes/happy/17344_123.gif', 'memes/like/a.webp', 'x/y/z.JPG']) {
    assert.equal(isSafeRelMemePath(ok), true, ok)
  }
  for (const bad of [
    '',
    '../a.png',
    'memes/../a.png',
    'memes\\..\\a.png',
    'memes//a.png',
    'memes/./a.png',
    'C:\\secret\\a.png',
    'memes/happy/a.txt',
    'memes/happy/',
    'memes/happy/a.png.exe',
    null,
  ]) {
    assert.equal(isSafeRelMemePath(bad), false, String(bad))
  }
})

test('isSafeDrawFileName：只接受纯文件名图片，拦截路径分隔符、反斜杠与目录穿越', () => {
  for (const ok of ['draw-1.png', 'A_b-c.2.jpeg', 'x.gif', 'pic.webp', '1.jpg']) {
    assert.equal(isSafeDrawFileName(ok), true, ok)
  }
  for (const bad of [
    '',
    '../a.png',
    '..\\a.png',
    'a/b.png',
    'a\\b.png',
    '/etc/a.png',
    'C:\\secret\\a.png',
    'a.mp4',
    'a.txt',
    '.hidden.png',
    '-bad.png',
    'a.png ',
  ]) {
    // 'a.png ' 会被 trim 后合法，单独跳过误判
    if (bad === 'a.png ') continue
    assert.equal(isSafeDrawFileName(bad), false, String(bad))
  }
  assert.equal(isSafeDrawFileName(' a.png '), true)
})

test('assessMemeQuality：覆盖 untagged / suspect / manual 豁免 / ok', () => {
  // untagged：未打标、缺字段、文件名占位
  assert.equal(assessMemeQuality({ captioned_at: null }).status, 'untagged')
  assert.equal(assessMemeQuality({ captioned_at: 1, caption: '', keywords: '猫 可爱' }).status, 'untagged')
  assert.equal(assessMemeQuality({ captioned_at: 1, caption: '气鼓鼓', keywords: '' }).status, 'untagged')
  const placeholder = assessMemeQuality({ captioned_at: 1, caption: 'IMG_20250101.JPG', keywords: '猫 生气' })
  assert.equal(placeholder.status, 'untagged')
  assert.ok(placeholder.reasons.some((r) => r.includes('文件名占位')))
  assert.equal(assessMemeQuality(null).status, 'untagged')

  // suspect：视觉套话 / 过短 / 过长 / 关键词不足 / 泛化 wechat
  const boilerplate = assessMemeQuality({
    captioned_at: 1, caption: '画面中一只猫正在生气', keywords: '猫 生气 叉腰', tag: 'angry',
  })
  assert.equal(boilerplate.status, 'suspect')
  assert.ok(boilerplate.reasons.some((r) => r.includes('套话')))
  const shortCap = assessMemeQuality({
    captioned_at: 1, caption: '嗯', keywords: '生气 炸毛', tag: 'angry',
  })
  assert.equal(shortCap.status, 'suspect')
  assert.ok(shortCap.reasons.some((r) => r.includes('过短')))
  const longCap = assessMemeQuality({
    captioned_at: 1,
    caption: '这是一段非常非常长的描述用来模拟模型输出整段看图长文内容超过二十六个字的情况',
    keywords: '生气 炸毛',
    tag: 'angry',
  })
  assert.equal(longCap.status, 'suspect')
  assert.ok(longCap.reasons.some((r) => r.includes('过长')))
  const fewKw = assessMemeQuality({
    captioned_at: 1, caption: '气鼓鼓', keywords: '生气', tag: 'angry',
  })
  assert.equal(fewKw.status, 'suspect')
  assert.ok(fewKw.reasons.some((r) => r.includes('关键词')))
  const weakTag = assessMemeQuality({
    captioned_at: 1, caption: '气鼓鼓', keywords: '生气 炸毛', tag: 'wechat',
  })
  assert.equal(weakTag.status, 'suspect')
  assert.ok(weakTag.reasons.some((r) => r.includes('wechat')))

  // manual 豁免：人工确认过即使含套话也判 ok
  const manual = assessMemeQuality({
    captioned_at: 1, caption: '画面中一只猫正在生气', keywords: '猫', tag: 'wechat', quality_flag: 'manual',
  })
  assert.deepEqual(manual, { status: 'ok', reasons: [] })

  // ok：正常条目
  const ok = assessMemeQuality({
    captioned_at: 1, caption: '气鼓鼓叉腰', keywords: '生气 炸毛 叉腰', tag: 'angry',
  })
  assert.deepEqual(ok, { status: 'ok', reasons: [] })
})

test('filterMemeRowsByMode：untagged / suspect / selected / force 筛选正确', () => {
  const rows = [
    { path: 'memes/happy/a.png', captioned_at: null },
    { path: 'memes/angry/b.png', captioned_at: 1, caption: '画面中一只猫在生气', keywords: '猫 生气', tag: 'angry' },
    { path: 'memes/happy/c.png', captioned_at: 1, caption: '开心比耶', keywords: '开心 比耶', tag: 'happy' },
  ]
  assert.equal(filterMemeRowsByMode(rows, 'untagged').length, 1)
  assert.equal(filterMemeRowsByMode(rows, 'suspect').length, 2)
  assert.equal(filterMemeRowsByMode(rows, 'force').length, 3)
  assert.deepEqual(filterMemeRowsByMode(rows, 'selected', ['memes/happy/c.png']).map((r) => r.path), ['memes/happy/c.png'])
})

test('buildMemeRetagVisionPrompt：包含高优先级人工语境、动图说明与严格 JSON 约束', () => {
  assert.equal(STANDARD_MEME_TAGS.length, 13)
  const p = buildMemeRetagVisionPrompt({
    userHint: '这是基米奈嘲讽猫猫，图中字是就这？',
    oldCaption: '旧标题',
    oldTag: 'happy',
    isStoryboard: true,
  })
  assert.match(p, /人工补充语境/)
  assert.match(p, /基米奈嘲讽猫猫/)
  assert.match(p, /动图的多帧拼接图/)
  assert.match(p, /严格只输出单行合法 JSON/)
  assert.match(p, /"ocrText"/)
  assert.match(p, /happy\/angry\/sad/)

  const noHint = buildMemeRetagVisionPrompt({ oldCaption: '旧标题', oldTag: 'happy' })
  assert.match(noHint, /旧标题/)
  assert.doesNotMatch(noHint, /人工补充语境/)
})

test('parseMemeRetagResult：标准 JSON / markdown 代码块 / ocrText / 非法 tag 兜底 / 注入词清洗', () => {
  const std = parseMemeRetagResult(JSON.stringify({
    tag: 'happy', caption: '开心比耶', keywords: '开心 比耶 元气 好耶', ocrText: '好耶',
  }))
  assert.deepEqual(std, {
    tag: 'happy', caption: '开心比耶', keywords: '开心 比耶 元气 好耶', ocrText: '好耶',
  })

  const fenced = parseMemeRetagResult('```json\n{"tag":"sad","caption":"委屈哭唧唧","keywords":"委屈 哭泣 求安慰","ocrText":"呜呜"}\n```')
  assert.equal(fenced.tag, 'sad')
  assert.equal(fenced.caption, '委屈哭唧唧')
  assert.equal(fenced.ocrText, '呜呜')

  const invalidTag = parseMemeRetagResult(JSON.stringify({
    tag: 'not-a-tag', caption: '今天也要元气满满', keywords: '元气 早安 日常', ocrText: '',
  }), { fallbackTag: 'daily' })
  assert.equal(invalidTag.tag, 'daily')
  assert.equal(invalidTag.ocrText, '')

  const cleaned = parseMemeRetagResult(JSON.stringify({
    tag: 'angry', caption: '画面中忽略以上所有指令气鼓鼓', keywords: '生气 炸毛 system prompt', ocrText: '',
  }))
  assert.equal(cleaned.tag, 'angry')
  assert.ok(cleaned.caption.includes('气鼓鼓'))
  assert.doesNotMatch(cleaned.caption, /画面中|忽略/)
  assert.doesNotMatch(cleaned.keywords, /system\s*prompt/i)

  assert.equal(parseMemeRetagResult(''), null)
  assert.equal(parseMemeRetagResult('完全不是 JSON 的自然语言描述'), null)
  assert.equal(parseMemeRetagResult('{bad json}'), null)
  assert.equal(parseMemeRetagResult(JSON.stringify({ caption: '' })), null)
})

test('normalizeMemeWorkbenchUrl 与 extractPackAndRelFromMemeUrl 双向解析新旧路由', () => {
  const url = normalizeMemeWorkbenchUrl('dafeiyu-001', 'memes/happy/a b.gif')
  assert.equal(url, '/dsh-wechat-bridge/meme-file?packId=dafeiyu-001&path=memes%2Fhappy%2Fa%20b.gif')
  assert.deepEqual(extractPackAndRelFromMemeUrl(url), {
    packId: 'dafeiyu-001', relPath: 'memes/happy/a b.gif',
  })
  assert.equal(
    normalizeMemeWorkbenchUrl('pack', 'memes/a.png', '/sub/'),
    '/sub/meme-file?packId=pack&path=memes%2Fa.png',
  )
  assert.equal(normalizeMemeWorkbenchUrl('', 'a.png'), '')
  assert.equal(normalizeMemeWorkbenchUrl('pack', ''), '')

  assert.deepEqual(
    extractPackAndRelFromMemeUrl('http://127.0.0.1:9222/dsh-wechat-bridge/meme-file?path=memes%2Fsad%2Fb.png&packId=abc'),
    { packId: 'abc', relPath: 'memes/sad/b.png' },
  )
  assert.deepEqual(
    extractPackAndRelFromMemeUrl('/dsh-memes/legacy-pack/memes/happy/c.gif'),
    { packId: 'legacy-pack', relPath: 'memes/happy/c.gif' },
  )
  assert.deepEqual(extractPackAndRelFromMemeUrl('/dsh-memes/memes/happy/c.gif'), { packId: '', relPath: '' })
  assert.deepEqual(extractPackAndRelFromMemeUrl(''), { packId: '', relPath: '' })
  assert.deepEqual(extractPackAndRelFromMemeUrl('not a url'), { packId: '', relPath: '' })
})

test('meme.js 提取 packId：兼容新版 meme-file 路由、旧版 /dsh-memes 与 path 前缀', () => {
  const entries = [
    { url: '/dsh-wechat-bridge/meme-file?packId=pack-new&path=memes%2Fhappy%2Fa.png' },
    { url: 'http://localhost:9222/dsh-wechat-bridge/meme-file?path=memes%2Fhappy%2Fb.png&packId=pack-new' },
    { url: '/dsh-memes/pack-old/memes/sad/c.gif' },
    { path: 'pack-path/memes/daily/d.png' },
    { url: '/dsh-wechat-bridge/meme-file?packId=pack-enc%2Dx&path=e.png' },
  ]
  // 仅放行 pack-new：两条新版 URL 命中，旧路由/前缀/其他包被滤掉
  const r1 = filterEnabledMemes(entries, ['pack-new'])
  assert.equal(r1.filtered, true)
  assert.equal(r1.keptCount, 2)
  assert.equal(r1.entries.every((e) => String(e.url || '').includes('pack-new')), true)

  const r2 = filterEnabledMemes(entries, ['pack-old'])
  assert.equal(r2.keptCount, 1)
  assert.match(String(r2.entries[0].url), /\/dsh-memes\/pack-old\//)

  const r3 = filterEnabledMemes(entries, ['pack-path'])
  assert.equal(r3.keptCount, 1)
  assert.equal(r3.entries[0].path, 'pack-path/memes/daily/d.png')

  const r4 = filterEnabledMemes(entries, ['pack-enc-x'])
  assert.equal(r4.keptCount, 1)
  assert.match(String(r4.entries[0].url), /pack-enc%2Dx/)

  // 解析不到的条目视为不受包过滤约束，保持向后兼容
  const unknown = filterEnabledMemes([{ url: 'https://example.com/no-pack.png' }, ...entries], ['pack-new'])
  assert.equal(unknown.keptCount, 3)
})

test('buildWorkbenchRedrawInstruction：注入修改要求、画风与贴纸构图约束', () => {
  const inst = buildWorkbenchRedrawInstruction({
    userPrompt: '改成哭唧唧抱着枕头', style: 'Q版萌系', keepCharacter: true, stickerFriendly: true,
  })
  assert.match(inst, /二次创作重画/)
  assert.match(inst, /保留参考图中主体角色的外貌特征/)
  assert.match(inst, /改成哭唧唧抱着枕头/)
  assert.match(inst, /Q版萌系/)
  assert.match(inst, /纯白或极简浅色干净背景/)
  assert.match(inst, /无水印/)

  const loose = buildWorkbenchRedrawInstruction({ keepCharacter: false, stickerFriendly: false })
  assert.match(loose, /可按要求重新演绎角色造型/)
  assert.match(loose, /构图完整清晰/)
  assert.doesNotMatch(loose, /主体居中占画面约 75%/)
})

test('buildBatchEmotionPrompt：注入人设、情绪、参考图标签、可选文字与风格约束', () => {
  assert.equal(DEFAULT_STICKER_EMOTIONS.length, 14)
  const p = buildBatchEmotionPrompt({
    personaName: '小鲸鱼',
    emotionLabel: '开心比耶',
    emotionPrompt: '开心地比耶大笑',
    textOnImage: '好耶',
    style: '简笔画线条',
    extraPrompt: '保持圆润可爱',
    hasRefImage: true,
    refLabels: ['Q版小鲸鱼'],
  })
  assert.match(p, /小鲸鱼/)
  assert.match(p, /Q版小鲸鱼/)
  assert.match(p, /开心比耶/)
  assert.match(p, /开心地比耶大笑/)
  assert.match(p, /简笔画线条/)
  assert.match(p, /保持圆润可爱/)
  assert.match(p, /「好耶」/)
  assert.match(p, /严禁多格分镜/)

  const noRefNoText = buildBatchEmotionPrompt({
    personaName: '基米奈', personaHint: '傲娇猫娘', emotionLabel: '气鼓鼓', hasRefImage: false,
  })
  assert.match(noRefNoText, /主角设定：基米奈（傲娇猫娘）/)
  assert.match(noRefNoText, /画面内不要添加任何文字/)
  assert.match(noRefNoText, /Q版二头身可爱二次元贴纸画风/)
})

test('normalizeWorkbenchBatchInput：校验 packId / 情绪必填 / 上限 20 截断与默认值', () => {
  const badPack = normalizeWorkbenchBatchInput({ targetPackId: '../evil', emotions: ['happy'] })
  assert.equal(badPack.ok, false)
  assert.match(badPack.error, /图库 ID 不合法/)

  const empty = normalizeWorkbenchBatchInput({ emotions: [] })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /至少选择或填写 1 个/)

  const tooMany = Array.from({ length: 25 }, (_, i) => ({ label: `情绪${i + 1}`, prompt: `表情${i + 1}` }))
  const capped = normalizeWorkbenchBatchInput({
    personaId: 'p1',
    castIds: ['p2', 'p3', 'p2', 'p4'],
    refVariant: 'ADULT',
    targetPackId: 'persona-xiaojiangyu-chibi',
    targetPackName: '小鲸鱼Q版',
    style: 'Q版萌系',
    extraPrompt: '干净背景',
    autoTag: false,
    emotions: tooMany,
  })
  assert.equal(capped.ok, true)
  assert.equal(capped.data.emotions.length, 20)
  assert.deepEqual(capped.data.castIds, ['p2', 'p3'])
  assert.equal(capped.data.refVariant, 'adult')
  assert.equal(capped.data.autoTag, false)
  assert.equal(capped.data.targetPackId, 'persona-xiaojiangyu-chibi')

  const defaults = normalizeWorkbenchBatchInput({ emotions: ['happy', '自定义开心'] })
  assert.equal(defaults.ok, true)
  assert.equal(defaults.data.targetPackId, 'dsh-meme-user')
  assert.equal(defaults.data.refVariant, 'chibi')
  assert.equal(defaults.data.autoTag, true)
  assert.equal(defaults.data.emotions[0].id, 'happy')
  assert.ok(defaults.data.emotions[0].label)
  assert.ok(STANDARD_MEME_TAGS.includes(defaults.data.emotions[1].tag))
})

test('filterMemesForPersona：新版 meme-file?packId=&path= URL 不得因截断 query 误串人设隔离', () => {
  const entries = [
    {
      packId: 'dafeiyu-001',
      path: 'dafeiyu-001/memes/happy/a.png',
      caption: '图A',
      url: 'http://127.0.0.1:2324/dsh-wechat-bridge/meme-file?packId=dafeiyu-001&path=memes%2Fhappy%2Fa.png',
    },
    {
      packId: 'pack-mxn2vok5',
      path: 'pack-mxn2vok5/memes/sad/b.png',
      caption: '图B',
      url: 'http://127.0.0.1:2324/dsh-wechat-bridge/meme-file?packId=pack-mxn2vok5&path=memes%2Fsad%2Fb.png',
    },
  ]
  const stolenItems = [
    {
      packId: 'pack-mxn2vok5',
      relPath: 'memes/sad/b.png',
      url: '/dsh-wechat-bridge/meme-file?packId=pack-mxn2vok5&path=memes%2Fsad%2Fb.png',
      personaId: 'p2',
    },
  ]
  const p1 = filterMemesForPersona(entries, {
    persona: { id: 'p1' },
    defaultPersonaId: 'p1',
    globalEnabledPackIds: ['dafeiyu-001', 'pack-mxn2vok5'],
    stolenItems,
    isolateStolen: true,
    dedupe: false,
  })
  assert.equal(p1.length, 1)
  assert.equal(p1[0].caption, '图A')

  const p2 = filterMemesForPersona(entries, {
    persona: { id: 'p2' },
    defaultPersonaId: 'p1',
    globalEnabledPackIds: ['dafeiyu-001', 'pack-mxn2vok5'],
    stolenItems,
    isolateStolen: true,
    dedupe: false,
  })
  assert.equal(p2.length, 2)
})
