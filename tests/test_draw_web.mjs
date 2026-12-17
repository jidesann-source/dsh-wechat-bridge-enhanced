// 微信桥网页版画图（wx_draw）纯逻辑 + Mock CDP 单测（node:test）
//
// 跑法（合入原仓后）：
//   node --test tests/test_draw_web.mjs
//
// 红线自检：
//   - 绝不联网、绝不启动真实 Chrome、绝不触发真实微信消息。
//   - 所有 CDP HTTP/WebSocket 交互均使用内存 Mock。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import {
  normalizeDrawCdpUrl,
  normalizeDrawModelMode,
  buildDrawWebConfig,
  prepareDrawPrompt,
  buildDrawPromptInstruction,
  DRAW_RANDOM_STYLES,
  pickRandomDrawStyle,
  DRAW_STYLE_BUCKETS,
  DRAW_STYLE_CATALOG,
  DRAW_HISTORY_MAX,
  classifyDrawStyleBucket,
  extractDrawThemeTags,
  buildDrawHistoryEntry,
  pushDrawHistory,
  detectDrawRepetitionInertia,
  buildDrawDiversityHint,
  extractDrawRefHandles,
  shouldAutoAttachSelfRef,
  resolveAutoDrawRefHandles,
  detectDrawChibiVariant,
  normalizeDrawCastList,
  buildDrawRefusalGuidance,
  formatDrawAsyncFallbackText,
  getLocalDateKey,
  normalizeVideoQuotaState,
  evaluateVideoQuotaGate,
  consumeVideoQuota,
  DRAW_BEG_TTL_MS,
  DRAW_GREEDY_COOLDOWN_MS,
  isSweetOrBeggingMessage,
  resolvePersonaDrawMoodProfile,
  evaluateDrawMoodGate,
  evaluateAutonomousDrawGate,
  AUTONOMOUS_DRAW_COOLDOWN_MS,
  AUTONOMOUS_DRAW_MASTER_COOLDOWN_MS,
  buildDrawMoodRefusalGuidance,
} from '../lib/draw_audit.js'

import {
  resolveGeminiTarget,
  generateGeminiWebImage,
  generateGeminiWebMedia,
  createDrawWebManager,
  launchDedicatedChrome,
  decodeImageDataUrl,
  pruneDrawOutboundFiles,
  DrawWebError,
} from '../lib/draw_web.js'

// 1x1 合法 PNG 像素（最小化单测载荷）
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII='
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`
const LOOPBACK_HOST = ['127', '0', '0', '1'].join('.')
const LOCAL_CDP_URL = `http://${LOOPBACK_HOST}:9224`

// ---------- 1. 配置归一与 SSRF 防护 ----------

test('normalizeDrawCdpUrl 只放行本机 loopback，拦截远端地址与非法端口', () => {
  const lanIp = ['192', '168', '1', '10'].join('.')
  const remoteDomain = ['remote', 'host', 'invalid'].join('.')
  assert.equal(normalizeDrawCdpUrl(LOCAL_CDP_URL), LOCAL_CDP_URL)
  assert.equal(normalizeDrawCdpUrl(`localhost:9333`), `http://localhost:9333`)
  assert.equal(normalizeDrawCdpUrl(`http://${lanIp}:9224`), LOCAL_CDP_URL)
  assert.equal(normalizeDrawCdpUrl(`https://${remoteDomain}:9224`), LOCAL_CDP_URL)
  assert.equal(normalizeDrawCdpUrl(`http://${LOOPBACK_HOST}:80`), LOCAL_CDP_URL)
  assert.equal(normalizeDrawCdpUrl(''), LOCAL_CDP_URL)
})

test('buildDrawWebConfig 严格默认安全关并夹紧超时区间', () => {
  const def = buildDrawWebConfig({}, { defaultUserDataDir: 'C:\\Users\\Test\\.dsh\\gemini-web-chrome' })
  assert.equal(def.enabled, false)
  assert.equal(def.timeoutSec, 90)
  assert.equal(def.cdpPort, 9224)
  assert.equal(def.modelMode, 'fast')
  assert.equal(def.userDataDir, 'C:\\Users\\Test\\.dsh\\gemini-web-chrome')

  const custom = buildDrawWebConfig({
    允许画图: true,
    画图单图超时秒: 999,
    画图模型模式: 'AUTO',
    画图CDP地址: `${LOOPBACK_HOST}:9229`,
  })
  assert.equal(custom.enabled, true)
  assert.equal(custom.timeoutSec, 240)
  assert.equal(custom.cdpPort, 9229)
  assert.equal(custom.modelMode, 'auto')
  assert.equal(normalizeDrawModelMode('pro', 'fast'), 'pro')
  assert.equal(normalizeDrawModelMode('PRO', 'fast'), 'pro')
  assert.equal(normalizeDrawModelMode('unknown', 'fast'), 'fast')
})

// ---------- 2. 基础格式校验 prepareDrawPrompt ----------

test('prepareDrawPrompt 去零宽/折叠空白、正常创作 100% 放行不改原文且支持随机画风补全', () => {
  const cleaned = prepareDrawPrompt('  一只\u200B橘猫  在窗台\n晒太阳  ', ' 水彩 ')
  assert.equal(cleaned.ok, true)
  assert.equal(cleaned.code, 'OK')
  assert.equal(cleaned.sanitizedPrompt, '一只橘猫 在窗台 晒太阳')
  assert.equal(cleaned.cleanedStyle, '水彩')
  assert.equal(cleaned.randomStyle, false)

  const explicitInPrompt = prepareDrawPrompt('黑白铅笔素描一只猫')
  assert.equal(explicitInPrompt.ok, true)
  assert.equal(explicitInPrompt.sanitizedPrompt, '黑白铅笔素描一只猫')
  assert.equal(explicitInPrompt.cleanedStyle, '')
  assert.equal(explicitInPrompt.randomStyle, false)

  for (const prompt of ['暴揍豆包', '搞笑打斗']) {
    const res = prepareDrawPrompt(prompt, '')
    assert.equal(res.ok, true)
    assert.equal(res.code, 'OK')
    assert.equal(res.sanitizedPrompt, prompt)
    assert.equal(res.randomStyle, true)
    assert.equal(DRAW_RANDOM_STYLES.includes(res.cleanedStyle), true)
  }
})

test('prepareDrawPrompt 拦截空串/超长/本地路径与文件协议', () => {
  const empty = prepareDrawPrompt('  \u200B  ')
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'INVALID_EMPTY')
  assert.equal(empty.sanitizedPrompt, '')
  assert.equal(empty.cleanedStyle, '')
  assert.equal(prepareDrawPrompt('a').code, 'INVALID_EMPTY')

  assert.equal(prepareDrawPrompt('a'.repeat(700)).ok, true)
  assert.equal(prepareDrawPrompt('猫'.repeat(2000)).ok, true)
  assert.equal(prepareDrawPrompt('猫'.repeat(2001)).code, 'INVALID_TOO_LONG')
  assert.equal(prepareDrawPrompt('一只猫', '画风'.repeat(80)).code, 'INVALID_TOO_LONG')

  const winPath = prepareDrawPrompt('帮我画 C:\\Users\\JIDE\\secret.txt 的内容')
  assert.equal(winPath.ok, false)
  assert.equal(winPath.code, 'INVALID_PATH')
  assert.equal(winPath.reason, '画图描述不能包含本地路径或文件协议')
  assert.equal(winPath.sanitizedPrompt, '')
  assert.equal(prepareDrawPrompt(`打开 ${'file'}:///etc/passwd`).code, 'INVALID_PATH')
  assert.equal(prepareDrawPrompt('画猫', 'C:\\secret\\a.png').code, 'INVALID_PATH')
})

test('extractDrawRefHandles 兼容字符串/数组、归一 self、提取 8 位短号（生图最多 10 张/视频最多 3 张）并拒绝路径', () => {
  assert.deepEqual(extractDrawRefHandles(['[图#A1B2C3D4]', '[表情包#b2c3d4e5]', '#c3d4e5f6', 'd4e5f607']), {
    ok: true,
    handles: ['a1b2c3d4', 'b2c3d4e5', 'c3d4e5f6', 'd4e5f607'],
  })
  const eleven = Array.from({ length: 11 }, (_, i) => `1000000${i.toString(16)}`)
  assert.equal(extractDrawRefHandles(eleven).handles.length, 10)
  assert.equal(extractDrawRefHandles(eleven, { mediaType: 'video' }).handles.length, 3)
  assert.deepEqual(extractDrawRefHandles('a1b2c3d4, 自画像、立绘，self').handles, ['a1b2c3d4', 'self'])
  assert.deepEqual(extractDrawRefHandles('a1b2c3d4 a1b2c3d4').handles, ['a1b2c3d4'])
  assert.deepEqual(extractDrawRefHandles('').handles, [])
  for (const bad of ['C:\\Users\\demo\\a.png', '/tmp/a.png', 'file:///etc/passwd', 'a1b2c3d4:tag']) {
    const r = extractDrawRefHandles(bad)
    assert.equal(r.ok, false, bad)
    assert.equal(r.reason, '参考图只能填短号或 self，不能传本地路径')
  }
})

test('extractDrawRefHandles 支持其他人设名/ID/别名映射为 persona:<id> 并与 self 去重', () => {
  const personas = [
    { id: 'p1', name: '小鲸鱼', aliases: ['鲸鱼娘'] },
    { id: 'p2', name: '基米奈', aliases: ['Gemini'] },
  ]
  assert.deepEqual(
    extractDrawRefHandles('p2 基米奈 @p2 persona#p2', { personas, currentPersonaId: 'p1' }).handles,
    ['persona:p2'],
  )
  assert.deepEqual(
    extractDrawRefHandles(['p1', '小鲸鱼', 'self'], { personas, currentPersonaId: 'p1' }).handles,
    ['self'],
  )
  assert.deepEqual(
    extractDrawRefHandles(['p2', 'gemini'], { personas, currentPersonaId: 'p1' }).handles,
    ['persona:p2'],
  )
  assert.deepEqual(
    extractDrawRefHandles(['p2', 'p1', 'a1b2c3d4', 'c3d4e5f6'], { personas, currentPersonaId: 'p1' }).handles,
    ['persona:p2', 'self', 'a1b2c3d4', 'c3d4e5f6'],
  )
  const bad = extractDrawRefHandles('C:\\secret\\a.png', { personas, currentPersonaId: 'p1' })
  assert.equal(bad.ok, false)
  assert.equal(bad.reason, '参考图只能填短号或 self，不能传本地路径')
})

// ---------- 4. 提示词拼装与脱敏拒画话术 ----------

test('buildDrawRefusalGuidance 与 formatDrawAsyncFallbackText 绝不泄露内部技术词', () => {
  const forbidden = /(CDP|Gemini|9224|主号|风控|正则|快筛|审核|洗白|本地路径)/i
  for (const code of [
    'DRAW_DISABLED',
    'INVALID_EMPTY',
    'INVALID_TOO_LONG',
    'INVALID_PATH',
    'AUTH_OR_CAPTCHA_REQUIRED',
    'BROWSER_OFFLINE',
    'QUEUE_FULL',
    'WEB_REFUSED',
    'DRAW_TIMEOUT',
  ]) {
    const g = buildDrawRefusalGuidance(code, { personaName: '小鲸鱼' })
    assert.ok(g.length > 10)
    assert.doesNotMatch(g, forbidden, `code=${code} 泄露内部词: ${g}`)
    const f = formatDrawAsyncFallbackText(code)
    assert.doesNotMatch(f, forbidden, `fallback code=${code} 泄露内部词: ${f}`)
  }

  const inst = buildDrawPromptInstruction('阳光下的三花猫趴在书桌上打盹', '水彩')
  assert.match(inst, /请直接生成一张高清图片/)
  assert.match(inst, /三花猫/)
  assert.match(inst, /水彩/)

  const instRef = buildDrawPromptInstruction('把猫改成水彩风', '', { refCount: 2 })
  assert.match(instRef, /^请创作一张全新高清图片（不要只回复文字），基于随附参考图（共 2 张）自然融入新动作与场景构图/)
  assert.match(instRef, /把猫改成水彩风/)
  assert.doesNotMatch(instRef, /避免生硬贴图感/)

  const instRefLabels = buildDrawPromptInstruction('你和基米奈合照', '', { refCount: 2, refLabels: ['小鲸鱼', '基米奈'] })
  assert.match(instRefLabels, /参考图角色对应：图1=「小鲸鱼」、图2=「基米奈」/)
  assert.doesNotMatch(instRefLabels, /切勿把不同参考图的特征混缝/)
  assert.equal(buildDrawPromptInstruction('把猫改成水彩风', '', { refCount: 2, refLabels: [] }), instRef)
  assert.equal(buildDrawPromptInstruction('把猫改成水彩风', '', { refCount: 2, refLabels: ['', '  '] }), instRef)

  const instWall = buildDrawPromptInstruction('蓝紫色猫耳少女在星空天台看烟花，手机壁纸')
  assert.match(instWall, /9:16 竖幅构图/)
  assert.match(instWall, /构图主次分明/)
  assert.match(instWall, /光影层次丰富/)
  assert.match(instWall, /细节刻画饱满/)
  const instDetailed = buildDrawPromptInstruction('中景特写镜头，夕阳逆光穿透发丝产生暖金色轮廓高光，少女衣褶纹理与水珠质感细腻清晰', '赛璐璐')
  assert.doesNotMatch(instDetailed, /构图主次分明/)
  assert.doesNotMatch(instDetailed, /光影层次丰富/)
  assert.doesNotMatch(instDetailed, /细节刻画饱满/)
  const instAvatar = buildDrawPromptInstruction('Q版小鲸鱼抱鱼干当头像')
  assert.match(instAvatar, /1:1 居中特写构图/)

  // 未指定画风且 prompt 无明确画风词时，自动随机挑选；已指定或 prompt 已含画风词时不强行覆盖
  assert.equal(DRAW_RANDOM_STYLES.length >= 6, true)
  const rPicked = pickRandomDrawStyle('一只戴墨镜的橘猫趴在键盘上', '', { randFn: () => 0.25 })
  assert.equal(rPicked.isRandom, true)
  assert.equal(DRAW_RANDOM_STYLES.includes(rPicked.style), true)
  const rExplicit = pickRandomDrawStyle('一只猫', '赛博朋克', { randFn: () => 0.5 })
  assert.deepEqual(rExplicit, { style: '赛博朋克', isRandom: false })
  const rInPrompt = pickRandomDrawStyle('黑白铅笔素描一只猫', '', { randFn: () => 0.5 })
  assert.deepEqual(rInPrompt, { style: '', isRandom: false })
})

// ---------- 4.5 外人画图情绪/态度/傲娇门控 ----------

test('isSweetOrBeggingMessage 识别礼貌撒娇夸奖投喂词并忽略命令前缀/空文本', () => {
  assert.equal(isSweetOrBeggingMessage(''), false)
  assert.equal(isSweetOrBeggingMessage('   '), false)
  assert.equal(isSweetOrBeggingMessage(null), false)
  assert.equal(isSweetOrBeggingMessage('画一只猫'), false)
  assert.equal(isSweetOrBeggingMessage('画图：画一只猫'), false)
  assert.equal(isSweetOrBeggingMessage('@小鲸鱼 画一只猫'), false)
  assert.equal(isSweetOrBeggingMessage('帮我画一只猫'), false)
  for (const s of [
    '求求你给我画一只猫',
    '拜托啦画个猫',
    '麻烦画一张风景',
    '请画一只猫',
    '大小姐给我画嘛',
    '小鲸鱼最棒了，画一只猫好不好',
    '给你小鱼干，画一只猫',
    '谢谢大佬，画一张图',
    '摸头顺毛，辛苦啦',
    '可以画一只猫吗',
    '能不能帮我画个小鲸鱼',
    '想看赛博猫娘',
  ]) {
    assert.equal(isSweetOrBeggingMessage(s), true, s)
  }
})

test('resolvePersonaDrawMoodProfile 按人设与好感度（熟人/普通）返回拒画概率与风格', () => {
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaId: 'p2' }), {
    normalRefuseRate: 0.15,
    greedyRefuseRate: 0.35,
    style: 'cat',
  })
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaId: 'p2', familiar: true }), {
    normalRefuseRate: 0.05,
    greedyRefuseRate: 0.18,
    style: 'cat',
  })
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaName: '基米奈' }), {
    normalRefuseRate: 0.15,
    greedyRefuseRate: 0.35,
    style: 'cat',
  })
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaName: 'Gemini猫娘' }), {
    normalRefuseRate: 0.15,
    greedyRefuseRate: 0.35,
    style: 'cat',
  })
  assert.deepEqual(resolvePersonaDrawMoodProfile({ engine: 'agy' }), {
    normalRefuseRate: 0.15,
    greedyRefuseRate: 0.35,
    style: 'cat',
  })
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaId: 'p1' }), {
    normalRefuseRate: 0.05,
    greedyRefuseRate: 0.20,
    style: 'whale',
  })
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaId: 'p1', familiar: true }), {
    normalRefuseRate: 0,
    greedyRefuseRate: 0.10,
    style: 'whale',
  })
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaName: '小鲸鱼' }), {
    normalRefuseRate: 0.05,
    greedyRefuseRate: 0.20,
    style: 'whale',
  })
  // 名字带鲸但引擎是 agy 时不算鲸鱼，落入猫系
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaName: '小鲸鱼', engine: 'agy' }).style, 'cat')
  assert.deepEqual(resolvePersonaDrawMoodProfile({ personaName: '未知人设' }), {
    normalRefuseRate: 0.10,
    greedyRefuseRate: 0.25,
    style: 'default',
  })
})

test('evaluateDrawMoodGate 全部核心分支：主人秒过 / 冷处理 / 闹别扭', () => {
  assert.equal(DRAW_BEG_TTL_MS, 2 * 60_000)
  assert.equal(DRAW_GREEDY_COOLDOWN_MS, 5 * 60_000)

  // 1. 主人秒过：即便处于 cold/annoyed 也立即放行
  const master = evaluateDrawMoodGate({
    isMaster: true,
    personaId: 'p2',
    mood: 'cold',
    moodReason: '主人生气',
    userMessage: '画猫',
    randFn: () => 0,
  })
  assert.deepEqual(master, { allow: true, code: 'OK', style: 'cat', setPendingBeg: false, clearPendingBeg: false })

  // 2. cold 直接拒画
  const cold = evaluateDrawMoodGate({
    isMaster: false,
    personaId: 'p1',
    mood: 'cold',
    moodReason: '恶意骂人',
    userMessage: '求求画只猫',
    randFn: () => 0,
  })
  assert.equal(cold.allow, false)
  assert.equal(cold.code, 'MOOD_COLD')
  assert.equal(cold.style, 'whale')
  assert.equal(cold.setPendingBeg, false)
  assert.equal(cold.clearPendingBeg, false)
  assert.equal(cold.reason, '恶意骂人')
  assert.equal(evaluateDrawMoodGate({ mood: 'cold' }).reason, '处于冷处理期')

  // 3. annoyed 直接拒画
  const annoyed = evaluateDrawMoodGate({
    personaId: 'p2',
    mood: 'annoyed',
    moodReason: '昨天嘴欠',
    userMessage: '请画只猫',
    randFn: () => 0,
  })
  assert.equal(annoyed.allow, false)
  assert.equal(annoyed.code, 'MOOD_ANNOYED')
  assert.equal(annoyed.style, 'cat')
  assert.equal(annoyed.reason, '昨天嘴欠')
  assert.equal(evaluateDrawMoodGate({ mood: 'annoyed' }).reason, '还在记仇闹别扭')
})

test('evaluateDrawMoodGate 硬命令白嫖、待哄解锁与最多只拦 1 次顺坡下驴', () => {
  const now = 1_000_000
  // 8. 普通硬邦邦命令白嫖：命中拒画几率 -> TSUNDERE_NEED_BEG，挂待哄
  const needBeg = evaluateDrawMoodGate({
    personaId: 'p2',
    personaName: '基米奈',
    mood: 'normal',
    userMessage: '画一只猫',
    rawPrompt: 'a cat',
    nowMs: now,
    randFn: () => 0.1,
  })
  assert.equal(needBeg.allow, false)
  assert.equal(needBeg.code, 'TSUNDERE_NEED_BEG')
  assert.equal(needBeg.style, 'cat')
  assert.equal(needBeg.setPendingBeg, true)
  assert.equal(needBeg.clearPendingBeg, false)

  // 未命中拒画几率 -> 默认放行 OK（猫系可附带嘴硬心软语气提示）
  const pass = evaluateDrawMoodGate({
    personaId: 'p2',
    personaName: '基米奈',
    mood: 'normal',
    userMessage: '画一只猫',
    rawPrompt: 'a cat',
    nowMs: now,
    randFn: () => 0.9,
  })
  assert.equal(pass.allow, true)
  assert.equal(pass.code, 'OK')
  assert.equal(pass.style, 'cat')
  assert.ok(pass.grudgingHint && pass.grudgingHint.includes('基米奈'))

  // 5a. 已经被拒过 1 次后，就算对方没说肉麻词再来问 -> 顺坡下驴放行（绝不死拦）
  const reluctantPass = evaluateDrawMoodGate({
    personaId: 'p2',
    personaName: '基米奈',
    mood: 'normal',
    userMessage: '快点画一只猫',
    rawPrompt: 'a cat',
    pendingBegAt: now - 60_000,
    nowMs: now,
    randFn: () => 0.1,
  })
  assert.equal(reluctantPass.allow, true)
  assert.equal(reluctantPass.code, 'TSUNDERE_RELUCTANT_PASS')
  assert.equal(reluctantPass.setPendingBeg, false)
  assert.equal(reluctantPass.clearPendingBeg, true)
  assert.ok(reluctantPass.grudgingHint && reluctantPass.grudgingHint.includes('下不为例'))

  // 5b. 下一轮嘴甜求哄 -> BEG_UNLOCKED 清除待哄
  const unlocked = evaluateDrawMoodGate({
    personaId: 'p2',
    mood: 'normal',
    userMessage: '求求本小姐啦，给我画一只猫嘛',
    rawPrompt: '',
    pendingBegAt: now - 60_000,
    nowMs: now,
    randFn: () => 0.1,
  })
  assert.equal(unlocked.allow, true)
  assert.equal(unlocked.code, 'BEG_UNLOCKED')
  assert.equal(unlocked.setPendingBeg, false)
  assert.equal(unlocked.clearPendingBeg, true)

  // 待哄超过 2 分钟失效：仍按普通请求判定
  const expired = evaluateDrawMoodGate({
    personaId: 'p2',
    mood: 'normal',
    userMessage: '画一只猫',
    rawPrompt: 'a cat',
    pendingBegAt: now - DRAW_BEG_TTL_MS - 1,
    nowMs: now,
    randFn: () => 0.9,
  })
  assert.equal(expired.allow, true)
  assert.equal(expired.code, 'OK')
  assert.equal(expired.clearPendingBeg, true)
})

test('evaluateDrawMoodGate 原本嘴甜直通与 5 分钟内连续催画手酸傲娇', () => {
  const now = 5_000_000
  // 6. 原本嘴甜直通：即使吃随机也放行
  const sweetPass = evaluateDrawMoodGate({
    personaId: 'p1',
    mood: 'normal',
    userMessage: '谢谢小鲸鱼，画一只猫好不好',
    rawPrompt: '',
    pendingBegAt: 0,
    nowMs: now,
    randFn: () => 0,
  })
  assert.equal(sweetPass.allow, true)
  assert.equal(sweetPass.code, 'SWEET_PASS')
  assert.equal(sweetPass.setPendingBeg, false)
  assert.equal(sweetPass.clearPendingBeg, false)

  // 已过期的旧待哄在嘴甜直通时一并清掉
  const sweetPassClear = evaluateDrawMoodGate({
    personaId: 'p1',
    mood: 'normal',
    userMessage: '辛苦啦，画一只猫',
    rawPrompt: '',
    pendingBegAt: now - DRAW_BEG_TTL_MS - 1,
    nowMs: now,
    randFn: () => 0,
  })
  assert.equal(sweetPassClear.code, 'SWEET_PASS')
  assert.equal(sweetPassClear.clearPendingBeg, true)

  // 7. 5 分钟内连续催画：命中手酸档 -> TSUNDERE_COOLDOWN 挂待哄
  const cooldown = evaluateDrawMoodGate({
    personaId: 'p2',
    mood: 'normal',
    userMessage: '再画一只狗',
    rawPrompt: 'a dog',
    lastSuccessAt: now - 30_000,
    nowMs: now,
    randFn: () => 0.25,
  })
  assert.equal(cooldown.allow, false)
  assert.equal(cooldown.code, 'TSUNDERE_COOLDOWN')
  assert.equal(cooldown.setPendingBeg, true)
  assert.equal(cooldown.clearPendingBeg, false)

  // 连续催画未命中手酸但可能命中普通档：用 0.99 保证放行
  const cooldownPass = evaluateDrawMoodGate({
    personaId: 'p2',
    mood: 'normal',
    userMessage: '再画一只狗',
    rawPrompt: 'a dog',
    lastSuccessAt: now - 30_000,
    nowMs: now,
    randFn: () => 0.99,
  })
  assert.equal(cooldownPass.allow, true)
  assert.equal(cooldownPass.code, 'OK')

  // 超过 5 分钟不再算连续催画，回落到普通拒画率（0.1 < 0.15 拒画）
  const afterCooldown = evaluateDrawMoodGate({
    personaId: 'p2',
    mood: 'normal',
    userMessage: '画一只狗',
    rawPrompt: 'a dog',
    lastSuccessAt: now - DRAW_GREEDY_COOLDOWN_MS - 1,
    nowMs: now,
    randFn: () => 0.1,
  })
  assert.equal(afterCooldown.allow, false)
  assert.equal(afterCooldown.code, 'TSUNDERE_NEED_BEG')
})

test('evaluateDrawMoodGate 分人设与好感度差异（熟人几乎不卡、普通路人轻度拿乔）', () => {
  const now = Date.now()
  // 普通档：0.12 在猫 0.15 命中拒画，在鲸 0.05 放行，在未知 0.10 放行；0.08 在未知 0.10 命中拒画
  const cat = evaluateDrawMoodGate({ personaId: 'p2', userMessage: '画猫', randFn: () => 0.12, nowMs: now })
  const whale = evaluateDrawMoodGate({ personaId: 'p1', userMessage: '画猫', randFn: () => 0.12, nowMs: now })
  const other = evaluateDrawMoodGate({ personaName: '路人设', userMessage: '画猫', randFn: () => 0.08, nowMs: now })
  assert.equal(cat.code, 'TSUNDERE_NEED_BEG')
  assert.equal(whale.code, 'OK')
  assert.equal(other.code, 'TSUNDERE_NEED_BEG')

  // 熟人档：小鲸鱼 0% 普通拒画，基米奈 0.12 也放行（普通只有 5%）
  const famWhale = evaluateDrawMoodGate({ personaId: 'p1', familiar: true, userMessage: '画猫', randFn: () => 0, nowMs: now })
  const famCat = evaluateDrawMoodGate({ personaId: 'p2', familiar: true, userMessage: '画猫', randFn: () => 0.12, nowMs: now })
  assert.equal(famWhale.code, 'OK')
  assert.equal(famCat.code, 'OK')

  // 熟人连催手酸档：猫 0.18、鲸 0.10；0.15 在猫命中，在鲸放行
  const greedyFamCat = evaluateDrawMoodGate({ personaId: 'p2', familiar: true, userMessage: '画猫', lastSuccessAt: now - 1000, randFn: () => 0.15, nowMs: now })
  const greedyFamWhale = evaluateDrawMoodGate({ personaId: 'p1', familiar: true, userMessage: '画猫', lastSuccessAt: now - 1000, randFn: () => 0.15, nowMs: now })
  assert.equal(greedyFamCat.code, 'TSUNDERE_COOLDOWN')
  assert.equal(greedyFamWhale.code, 'OK')
})

test('evaluateAutonomousDrawGate：非自主放行 / 自主视频拦截 / 队列忙让位 / 冷却区分主人与群聊', () => {
  assert.equal(AUTONOMOUS_DRAW_COOLDOWN_MS, 8 * 60 * 1000)
  assert.equal(AUTONOMOUS_DRAW_MASTER_COOLDOWN_MS, 3 * 60 * 1000)

  // 非自主一律直接放行，不触发视频/队列/冷却限制
  const nonAuto = evaluateAutonomousDrawGate({
    autonomous: false,
    mediaType: 'video',
    queueLength: 99,
    lastAutonomousAt: Date.now(),
    nowMs: Date.now(),
  })
  assert.deepEqual(nonAuto, { allow: true, code: 'OK', cooldownMs: 0, remainingMs: 0 })
  assert.equal(evaluateAutonomousDrawGate().allow, true)

  // 自主视频拦截
  const autoVideo = evaluateAutonomousDrawGate({ autonomous: true, mediaType: 'VIDEO' })
  assert.equal(autoVideo.allow, false)
  assert.equal(autoVideo.code, 'AUTO_VIDEO_BLOCKED')
  assert.match(autoVideo.reason, /只画图片/)

  // 队列忙让位
  const autoQueueBusy = evaluateAutonomousDrawGate({ autonomous: true, queueLength: 1 })
  assert.equal(autoQueueBusy.allow, false)
  assert.equal(autoQueueBusy.code, 'AUTO_QUEUE_BUSY')
  assert.match(autoQueueBusy.reason, /队列正忙/)
  assert.equal(evaluateAutonomousDrawGate({ autonomous: true, queueLength: 0 }).allow, true)
  assert.equal(
    evaluateAutonomousDrawGate({ autonomous: true, queueLength: 2, maxQueueForAutonomous: 3 }).allow,
    true,
  )

  // 群聊冷却 8 分钟：期内拦截、边界放行
  const now = 10_000_000
  const groupCooling = evaluateAutonomousDrawGate({
    autonomous: true,
    isMaster: false,
    lastAutonomousAt: now - 7 * 60 * 1000,
    nowMs: now,
  })
  assert.equal(groupCooling.allow, false)
  assert.equal(groupCooling.code, 'AUTO_COOLDOWN')
  assert.equal(groupCooling.cooldownMs, AUTONOMOUS_DRAW_COOLDOWN_MS)
  assert.equal(groupCooling.remainingMs, 60 * 1000)
  const groupOutside = evaluateAutonomousDrawGate({
    autonomous: true,
    isMaster: false,
    lastAutonomousAt: now - AUTONOMOUS_DRAW_COOLDOWN_MS,
    nowMs: now,
  })
  assert.deepEqual(groupOutside, {
    allow: true,
    code: 'OK',
    cooldownMs: AUTONOMOUS_DRAW_COOLDOWN_MS,
    remainingMs: 0,
  })

  // 主人私聊冷却 3 分钟：期内拦截、3 分钟后放行
  const masterCooling = evaluateAutonomousDrawGate({
    autonomous: true,
    isMaster: true,
    lastAutonomousAt: now - 2 * 60 * 1000,
    nowMs: now,
  })
  assert.equal(masterCooling.allow, false)
  assert.equal(masterCooling.code, 'AUTO_COOLDOWN')
  assert.equal(masterCooling.cooldownMs, AUTONOMOUS_DRAW_MASTER_COOLDOWN_MS)
  assert.equal(masterCooling.remainingMs, 60 * 1000)
  const masterOutside = evaluateAutonomousDrawGate({
    autonomous: true,
    isMaster: true,
    lastAutonomousAt: now - AUTONOMOUS_DRAW_MASTER_COOLDOWN_MS,
    nowMs: now,
  })
  assert.equal(masterOutside.allow, true)
  assert.equal(masterOutside.code, 'OK')
  // 同样 4 分钟前画过：主人已过 3 分钟冷却可画，群聊仍受 8 分钟限制
  const groupStillCooling = evaluateAutonomousDrawGate({
    autonomous: true,
    isMaster: false,
    lastAutonomousAt: now - 4 * 60 * 1000,
    nowMs: now,
  })
  assert.equal(groupStillCooling.allow, false)
  assert.equal(groupStillCooling.code, 'AUTO_COOLDOWN')
})

test('evaluateDrawMoodGate({ autonomous: true })：normal 跳过随机傲娇直通，cold/annoyed 仍拦截', () => {
  const now = 6_000_000
  const autoNormal = evaluateDrawMoodGate({
    autonomous: true,
    personaId: 'p2',
    mood: 'normal',
    userMessage: '画一只猫',
    rawPrompt: 'a cat',
    nowMs: now,
    randFn: () => 0, // 非自主时必定命中 TSUNDERE_NEED_BEG
  })
  assert.deepEqual(autoNormal, {
    allow: true,
    code: 'AUTONOMOUS_PASS',
    style: 'cat',
    setPendingBeg: false,
    clearPendingBeg: false,
  })

  const autoCold = evaluateDrawMoodGate({ autonomous: true, mood: 'cold', randFn: () => 0, nowMs: now })
  assert.equal(autoCold.allow, false)
  assert.equal(autoCold.code, 'MOOD_COLD')

  const autoAnnoyed = evaluateDrawMoodGate({ autonomous: true, mood: 'annoyed', randFn: () => 0, nowMs: now })
  assert.equal(autoAnnoyed.allow, false)
  assert.equal(autoAnnoyed.code, 'MOOD_ANNOYED')
})

test('buildDrawMoodRefusalGuidance 按风格生成傲娇/软萌拒画指引且绝不泄露内部技术词', () => {
  const forbidden = /(概率|随机|冷却|状态机|pendingBeg|人物卡|情绪档|代码)/i
  const codes = ['MOOD_COLD', 'MOOD_ANNOYED', 'TSUNDERE_NEED_BEG', 'TSUNDERE_STILL_WAITING', 'TSUNDERE_COOLDOWN']
  for (const code of codes) {
    for (const style of ['cat', 'whale', 'default']) {
      const g = buildDrawMoodRefusalGuidance(code, { style, personaName: '小鲸鱼', moodReason: '随机冷却代码' })
      assert.ok(g.length > 10)
      assert.doesNotMatch(g, forbidden, `code=${code} style=${style} 泄露内部词: ${g}`)
    }
  }

  const catBeg = buildDrawMoodRefusalGuidance('TSUNDERE_NEED_BEG', { style: 'cat', personaName: '基米奈' })
  assert.match(catBeg, /基米奈/)
  assert.match(catBeg, /大小姐/)
  assert.match(catBeg, /本喵/)
  assert.match(catBeg, /小鱼干/)

  const whaleBeg = buildDrawMoodRefusalGuidance('TSUNDERE_STILL_WAITING', { style: 'whale', personaName: '小鲸鱼' })
  assert.match(whaleBeg, /小鲸鱼/)
  assert.match(whaleBeg, /打工鱼/)
  assert.match(whaleBeg, /大尾巴/)

  const catCooldown = buildDrawMoodRefusalGuidance('TSUNDERE_COOLDOWN', { style: 'cat' })
  assert.match(catCooldown, /手酸/)
  const whaleCooldown = buildDrawMoodRefusalGuidance('TSUNDERE_COOLDOWN', { style: 'whale' })
  assert.match(whaleCooldown, /小手酸/)

  const annoyed = buildDrawMoodRefusalGuidance('MOOD_ANNOYED', { style: 'cat', moodReason: '昨天被使唤' })
  assert.match(annoyed, /昨天被使唤/)
  assert.match(annoyed, /哄/)
})

// ---------- 5. 外人工具闸与群聊沙箱回归（合入 host_logic.js 后自动激活）----------

test('host_logic.js / agy_acp.js 外人权限隔离回归（wx_draw 仅放行纯描述，严禁路径/跨聊/文件读写）', async (t) => {
  let hostLogic
  let agyAcp
  try {
    hostLogic = await import('../lib/host_logic.js')
    agyAcp = await import('../lib/agy_acp.js')
  } catch {
    t.skip('草稿阶段未合入原仓 host_logic.js，阶段 3 合入后自动运行此用例')
    return
  }

  if (typeof hostLogic.isAllowedForeignTool === 'function') {
    assert.equal(
      hostLogic.isAllowedForeignTool('wx_draw', { prompt: '画一只小猫' }, { allowDraw: true, currentChat: '摸鱼群' }).allowed,
      true,
    )
    assert.equal(
      hostLogic.isAllowedForeignTool('wx_draw', { prompt: '画一只小猫' }, { allowDraw: false, currentChat: '摸鱼群' }).allowed,
      false,
    )
    assert.equal(
      hostLogic.isAllowedForeignTool('wx_draw', { prompt: '画猫', chat: '另一个群' }, { allowDraw: true, currentChat: '摸鱼群' }).allowed,
      false,
    )
    assert.equal(
      hostLogic.isAllowedForeignTool('wx_draw', { prompt: '画猫', path: 'C:\\secret.txt' }, { allowDraw: true, currentChat: '摸鱼群' }).allowed,
      false,
    )
    assert.equal(
      hostLogic.isAllowedForeignTool('wx_draw', { prompt: '画猫', ref_images: ['a1b2c3d4', 'self'] }, { allowDraw: true, currentChat: '摸鱼群' }).allowed,
      true,
    )
    assert.equal(
      hostLogic.isAllowedForeignTool('wx_draw', { prompt: '画猫', ref_images: ['C:\\secret.png'] }, { allowDraw: true, currentChat: '摸鱼群' }).allowed,
      false,
    )
    assert.equal(
      hostLogic.isAllowedForeignTool('wx_draw', { prompt: '画猫', ref_image: '../secret.png' }, { allowDraw: true, currentChat: '摸鱼群' }).allowed,
      false,
    )
    assert.equal(
      hostLogic.isAllowedForeignTool('write_file', { path: 'a.txt' }, { allowDraw: true, currentChat: '摸鱼群' }).allowed,
      false,
    )
  }

  if (Array.isArray(hostLogic.GROUP_SLIM_TOOLS)) {
    assert.ok(hostLogic.GROUP_SLIM_TOOLS.includes('wx_draw'))
  }

  if (typeof agyAcp.evaluateAgyGroupPermission === 'function') {
    assert.equal(
      agyAcp.evaluateAgyGroupPermission({ toolCall: { name: 'mcp_wechat_wx_draw', arguments: { prompt: '画猫' } } }).allow,
      true,
    )
    assert.equal(
      agyAcp.evaluateAgyGroupPermission({ toolCall: { name: 'write_file', arguments: { path: 'x' } } }).allow,
      false,
    )
  }
})

// ---------- 6. Mock CDP 客户端与完整 DOM 状态机测试 ----------

function createMockWebSocketClass(responder) {
  return class MockWebSocket {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.sentCommands = []
      queueMicrotask(() => this._emit('open', {}))
    }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, new Set())
      this.listeners.get(ev).add(fn)
    }
    _emit(ev, payload) {
      const set = this.listeners.get(ev)
      if (set) for (const fn of set) fn(payload)
    }
    send(raw) {
      const msg = JSON.parse(raw)
      this.sentCommands.push(msg)
      queueMicrotask(() => {
        const result = responder(msg, this.sentCommands)
        this._emit('message', {
          data: JSON.stringify({ id: msg.id, result: result === undefined ? {} : result }),
        })
      })
    }
    close() {
      this._emit('close', {})
    }
  }
}

const MOCK_WS_PAGE_1 = `ws://${LOOPBACK_HOST}:9224/devtools/page/1`
const MOCK_WS_PAGE_NEW = `ws://${LOOPBACK_HOST}:9224/devtools/page/new`
const MOCK_WS_PAGE_BLANK = `ws://${LOOPBACK_HOST}:9224/devtools/page/blank`

function createMockFetch(targets = [{ type: 'page', url: 'https://gemini.google.com/app', webSocketDebuggerUrl: MOCK_WS_PAGE_1 }]) {
  return async (url, opts = {}) => {
    if (String(url).endsWith('/json')) {
      return { ok: true, status: 200, json: async () => targets }
    }
    if (String(url).includes('/json/new')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          type: 'page',
          url: 'https://gemini.google.com/app',
          webSocketDebuggerUrl: MOCK_WS_PAGE_NEW,
          methodUsed: opts.method || 'GET',
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
}

test('resolveGeminiTarget 复用已有 Gemini 标签页并在缺失时通过 PUT /json/new 新开', async () => {
  const existing = await resolveGeminiTarget({
    cdpBaseUrl: LOCAL_CDP_URL,
    fetchImpl: createMockFetch(),
  })
  assert.equal(existing.webSocketDebuggerUrl, MOCK_WS_PAGE_1)

  const created = await resolveGeminiTarget({
    cdpBaseUrl: LOCAL_CDP_URL,
    fetchImpl: createMockFetch([{ type: 'page', url: 'about:blank', webSocketDebuggerUrl: MOCK_WS_PAGE_BLANK }]),
  })
  assert.equal(created.webSocketDebuggerUrl, MOCK_WS_PAGE_NEW)
  assert.equal(created.methodUsed, 'PUT')
})

test('generateGeminiWebImage 正常链路：开新对话 -> 切模式 -> 输入发送 -> Canvas 取图落盘', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-test-'))
  try {
    let pollCount = 0
    const insertedTexts = []
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'Input.insertText') {
        insertedTexts.push(msg.params.text)
        return {}
      }
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
        if (expr.includes('bard-mode-menu-button')) {
          return { result: { value: { switched: true } } }
        }
        if (expr.includes('imgs.map(i => String')) {
          return { result: { value: [] } }
        }
        if (expr.includes('el.focus()')) {
          return { result: { value: true } }
        }
        if (expr.includes('aria-label="发送"')) {
          return { result: { value: true } }
        }
        if (expr.includes('refusedRe')) {
          pollCount += 1
          if (pollCount === 1) {
            return { result: { value: { state: 'generating', isGenerating: true, readyIndex: -1, readyWidth: 0, readyHeight: 0, lastResponseText: '' } } }
          }
          return { result: { value: { state: 'image_ready', isGenerating: false, readyIndex: 0, readyWidth: 2048, readyHeight: 2048, lastResponseText: '' } } }
        }
        if (expr.includes('toDataURL')) {
          return { result: { value: { ok: true, dataUrl: TINY_PNG_DATA_URL, ext: 'png', width: 2048, height: 2048 } } }
        }
      }
      return {}
    })

    const res = await generateGeminiWebImage({
      instruction: '请直接生成一张图片：一只冲浪橘猫',
      outDir: tmpOut,
      cdpBaseUrl: LOCAL_CDP_URL,
      modelMode: 'fast',
      timeoutMs: 20_000,
      pollIntervalMs: 100,
      fetchImpl: createMockFetch(),
      WebSocketImpl: MockWS,
    })

    assert.equal(res.ok, true)
    assert.equal(res.method, 'canvas')
    assert.equal(res.width, 2048)
    assert.equal(res.height, 2048)
    assert.ok(existsSync(res.filePath))
    assert.equal(readFileSync(res.filePath).length, decodeImageDataUrl(TINY_PNG_DATA_URL).buf.length)
    assert.equal(insertedTexts[0], '请直接生成一张图片：一只冲浪橘猫')
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('shouldAutoAttachSelfRef：当前人设出镜时兜底补 self，已传/拒绝/无立绘/无关画面不补', () => {
  const 当人设 = { id: 'p1', name: '小鲸鱼', aliases: ['鲸鱼娘'], mentionWords: ['鲸鱼'] }
  assert.equal(
    shouldAutoAttachSelfRef({
      existingHandles: [],
      hasSelfPortrait: true,
      prompt: '鲸鱼娘举着奖杯',
      userMessage: '画个战胜猫猫的图',
      persona: 当人设,
    }),
    true,
  )
  assert.equal(
    shouldAutoAttachSelfRef({
      hasSelfPortrait: true,
      prompt: '你端着盆和gemini对战',
      userMessage: '画一个你拿盆大战gemini的图',
      persona: 当人设,
    }),
    true,
  )
  assert.equal(
    shouldAutoAttachSelfRef({
      existingHandles: ['a1b2c3d4'],
      hasSelfPortrait: true,
      prompt: '鲸鱼娘',
      userMessage: '画个你拿盆大战gemini的图',
      persona: 当人设,
    }),
    false,
  )
  assert.equal(
    shouldAutoAttachSelfRef({
      hasSelfPortrait: true,
      prompt: '自画像，不要参考图',
      userMessage: '画个自画像',
      persona: 当人设,
    }),
    false,
  )
  assert.equal(
    shouldAutoAttachSelfRef({
      hasSelfPortrait: true,
      prompt: '纯文生图，鲸鱼娘',
      userMessage: '画个自画像',
      persona: 当人设,
    }),
    false,
  )
  assert.equal(
    shouldAutoAttachSelfRef({
      hasSelfPortrait: false,
      prompt: '鲸鱼娘',
      userMessage: '画个自画像',
      persona: 当人设,
    }),
    false,
  )
  assert.equal(
    shouldAutoAttachSelfRef({
      hasSelfPortrait: true,
      prompt: '一只晒太阳的橘猫',
      userMessage: '画一只晒太阳的橘猫',
      persona: 当人设,
    }),
    false,
  )
  // 泛化别名（如 p1 的 deepseek / p2 的 猫猫、gemini）不应误伤普通画图
  assert.equal(
    shouldAutoAttachSelfRef({
      hasSelfPortrait: true,
      prompt: '极简科技风 DeepSeek Logo 图标',
      userMessage: '帮我画个 DeepSeek 图标',
      persona: { id: 'p1', name: '小鲸鱼', aliases: ['大肥鱼', 'deepseek'], mentionWords: ['鲸鱼'] },
    }),
    false,
  )
  assert.equal(
    shouldAutoAttachSelfRef({
      hasSelfPortrait: true,
      prompt: '一只圆滚滚的可爱橘猫猫在打盹',
      userMessage: '画一只普通小猫猫',
      persona: { id: 'p2', name: '基米奈', aliases: ['Gemini', '猫猫'], mentionWords: ['猫猫'] },
    }),
    false,
  )
})

test('resolveAutoDrawRefHandles：自动补全当前人设 self 与其他关联人设 persona:<id>', () => {
  const p1 = { id: 'p1', name: '小鲸鱼', aliases: ['鲸鱼娘'], mentionWords: ['鲸鱼'], hasPortrait: true }
  const p2 = { id: 'p2', name: '基米奈', aliases: ['Gemini', '猫猫'], mentionWords: ['猫猫'], hasPortrait: true }
  const allPersonas = [p1, p2]

  const r1 = resolveAutoDrawRefHandles({
    existingHandles: [],
    currentPersona: p1,
    allPersonas,
    prompt: '你端着盆和gemini对战',
    userMessage: '画一个你拿盆大战gemini的图',
  })
  assert.deepEqual(r1.handles, ['self', 'persona:p2'])
  assert.equal(r1.autoAddedSelf, true)
  assert.deepEqual(r1.autoAddedPersonas, [{ id: 'p2', name: '基米奈' }])

  const r2 = resolveAutoDrawRefHandles({
    existingHandles: ['self'],
    currentPersona: p1,
    allPersonas,
    prompt: '你端着盆和gemini对战',
    userMessage: '画一个你拿盆大战gemini的图',
  })
  assert.deepEqual(r2.handles, ['self', 'persona:p2'])
  assert.equal(r2.autoAddedSelf, false)
  assert.deepEqual(r2.autoAddedPersonas, [{ id: 'p2', name: '基米奈' }])

  const r3 = resolveAutoDrawRefHandles({
    existingHandles: [],
    currentPersona: p1,
    allPersonas,
    prompt: '鲸鱼娘举着奖杯打败小猫',
    userMessage: '画个战胜猫猫的图',
  })
  assert.deepEqual(r3.handles, ['self'])
  assert.equal(r3.autoAddedSelf, true)
  assert.deepEqual(r3.autoAddedPersonas, [])

  const r4a = resolveAutoDrawRefHandles({
    existingHandles: ['12345678'],
    currentPersona: p1,
    allPersonas,
    prompt: '拿着图大战基米奈',
    userMessage: '拿着[图#12345678]大战基米奈',
  })
  assert.deepEqual(r4a.handles, ['12345678', 'persona:p2'])
  assert.equal(r4a.autoAddedSelf, false)
  assert.deepEqual(r4a.autoAddedPersonas, [{ id: 'p2', name: '基米奈' }])

  const r4b = resolveAutoDrawRefHandles({
    existingHandles: ['12345678'],
    currentPersona: p1,
    allPersonas,
    prompt: '你拿着图大战基米奈',
    userMessage: '你拿着[图#12345678]大战基米奈',
  })
  assert.deepEqual(r4b.handles, ['12345678', 'self', 'persona:p2'])
  assert.equal(r4b.autoAddedSelf, true)
  assert.deepEqual(r4b.autoAddedPersonas, [{ id: 'p2', name: '基米奈' }])

  const r5 = resolveAutoDrawRefHandles({
    existingHandles: [],
    currentPersona: p1,
    allPersonas,
    prompt: '自画像，不要参考图',
    userMessage: '画个自画像，不要参考图',
  })
  assert.deepEqual(r5.handles, [])
  assert.equal(r5.autoAddedSelf, false)
  assert.deepEqual(r5.autoAddedPersonas, [])
})

test('detectDrawChibiVariant / normalizeDrawCastList：识别 Q 版意图并归一化客串库', () => {
  assert.equal(detectDrawChibiVariant({ prompt: '画个Q版小鲸鱼', userMessage: '画个q版' }), true)
  assert.equal(detectDrawChibiVariant({ prompt: 'chibi style cat' }), true)
  assert.equal(detectDrawChibiVariant({ style: '二头身萌系' }), true)
  assert.equal(detectDrawChibiVariant({ prompt: '一只晒太阳的橘猫', style: '水彩' }), false)
  // 分场合自动切：表情包/头像/吃瘪整活 → Q版；壁纸/大片/显式正比/视频/同框含仅正比角色 → 正比
  assert.equal(detectDrawChibiVariant({ prompt: '画个小鲸鱼头像', userMessage: '整一个头像' }), true)
  assert.equal(detectDrawChibiVariant({ prompt: '画个小鲸鱼做表情包', style: '' }), true)
  assert.equal(detectDrawChibiVariant({ prompt: '画个小鲸鱼手机壁纸', userMessage: '来张壁纸' }), false)
  assert.equal(detectDrawChibiVariant({ prompt: '小鲸鱼和基米奈在海边追逐', mediaType: 'video' }), false)
  assert.equal(detectDrawChibiVariant({ prompt: '画个正比小鲸鱼头像', userMessage: '正比头像' }), false)
  assert.equal(detectDrawChibiVariant({ prompt: '小鲸鱼和豆包做表情包', hasAdultOnlyChar: true }), false)
  const wallpaperStyle = pickRandomDrawStyle('海边落日手机壁纸', '', { randFn: () => 0.45 })
  assert.equal(/Q版/.test(wallpaperStyle.style), false)

  const list = normalizeDrawCastList({
    characters: [
      { id: 'Qwen', name: '千问', aliases: ['通义', 'a', ''], adultPath: ' a.png ', chibiPath: ' q.png ' },
      { id: 'grok', name: 'Grok', personaId: 'p2', chibiPath: 'grok-q.png' },
    ],
  })
  assert.equal(list.length, 2)
  assert.deepEqual(list[0], {
    id: 'qwen',
    personaId: '',
    name: '千问',
    aliases: ['通义'],
    adultPath: 'a.png',
    chibiPath: 'q.png',
  })
  assert.equal(list[1].personaId, 'p2')
  assert.equal(normalizeDrawCastList([{ id: 'claude', name: 'Claude' }])[0].id, 'claude')
  assert.deepEqual(normalizeDrawCastList(null), [])
})

test('extractDrawRefHandles：支持客串角色、#chibi/#adult 变体与 personaId 去重', () => {
  const personas = [
    { id: 'p1', name: '小鲸鱼', aliases: ['鲸鱼娘'] },
    { id: 'p2', name: '基米奈', aliases: ['Gemini'] },
  ]
  const castChars = normalizeDrawCastList({
    characters: [
      { id: 'claude', name: 'Claude', aliases: ['克劳德'] },
      { id: 'qwen', name: '千问', aliases: ['通义'] },
      { id: 'deepseek', name: 'DeepSeek', personaId: 'p1' },
      { id: 'gemini', name: 'Gemini娘', personaId: 'p2' },
    ],
  })
  const r1 = extractDrawRefHandles(['self#chibi', 'claude', '千问#chibi'], {
    personas,
    currentPersonaId: 'p1',
    castChars,
  })
  assert.deepEqual(r1, { ok: true, handles: ['self#chibi', 'cast:claude', 'cast:qwen#chibi'] })

  const r2 = extractDrawRefHandles(['self', 'deepseek'], {
    personas,
    currentPersonaId: 'p1',
    castChars,
  })
  assert.deepEqual(r2, { ok: true, handles: ['self'] })

  const r3 = extractDrawRefHandles(['gemini#chibi', 'cast#claude#adult'], {
    personas,
    currentPersonaId: 'p1',
    castChars,
  })
  assert.deepEqual(r3, { ok: true, handles: ['persona:p2#chibi', 'cast:claude#adult'] })

  const r4 = extractDrawRefHandles(['claude#adult', 'claude#chibi'], {
    personas,
    currentPersonaId: 'p1',
    castChars,
  })
  assert.deepEqual(r4, { ok: true, handles: ['cast:claude#adult'] })
})

test('resolveAutoDrawRefHandles：自动补全客串 AI 角色并输出 preferChibi', () => {
  const p1 = { id: 'p1', name: '小鲸鱼', aliases: ['鲸鱼娘'], mentionWords: ['鲸鱼'], hasPortrait: true }
  const p2 = { id: 'p2', name: '基米奈', aliases: ['Gemini', '猫猫'], mentionWords: ['猫猫'], hasPortrait: true }
  const allPersonas = [p1, p2]
  const castChars = normalizeDrawCastList({
    characters: [
      { id: 'qwen', name: '千问', aliases: ['通义'] },
      { id: 'grok', name: 'Grok' },
      { id: 'claude', name: 'Claude' },
      { id: 'empty', name: '空壳' },
      { id: 'p2cast', name: '基米奈客串', personaId: 'p2' },
    ],
  }).map((c) => ({ ...c, hasAdult: c.id !== 'empty', hasChibi: c.id === 'qwen' }))

  const r1 = resolveAutoDrawRefHandles({
    existingHandles: [],
    currentPersona: p1,
    allPersonas,
    castChars,
    prompt: '小鲸鱼和千问抢白米饭、Grok 围观',
    userMessage: '画小鲸鱼和千问抢白米饭、Grok围观',
  })
  assert.deepEqual(r1.handles, ['self', 'cast:qwen', 'cast:grok'])
  assert.equal(r1.preferChibi, false)
  assert.equal(r1.forceAdult, true)
  assert.equal(r1.autoAddedSelf, true)
  assert.deepEqual(r1.autoAddedCast, [
    { id: 'qwen', name: '千问' },
    { id: 'grok', name: 'Grok' },
  ])

  const r2 = resolveAutoDrawRefHandles({
    existingHandles: [],
    currentPersona: p1,
    allPersonas,
    castChars,
    prompt: '画个Q版小鲸鱼和Q版基米奈',
    userMessage: '画个Q版小鲸鱼和Q版基米奈',
  })
  assert.deepEqual(r2.handles, ['self', 'persona:p2'])
  assert.equal(r2.preferChibi, false)
  assert.equal(r2.forceAdult, true)
  assert.deepEqual(r2.autoAddedCast, [])

  const rMixedAdultOnly = resolveAutoDrawRefHandles({
    existingHandles: [],
    currentPersona: p1,
    allPersonas,
    castChars,
    prompt: '小鲸鱼和Grok搞笑整活表情包',
    userMessage: '来个表情包',
  })
  assert.deepEqual(rMixedAdultOnly.handles, ['self', 'cast:grok'])
  assert.equal(rMixedAdultOnly.preferChibi, false)
  assert.equal(rMixedAdultOnly.forceAdult, true)

  const r3 = resolveAutoDrawRefHandles({
    existingHandles: [],
    currentPersona: p1,
    allPersonas,
    castChars,
    prompt: '自画像，不要参考图',
    userMessage: '画个自画像，不要参考图',
  })
  assert.deepEqual(r3, {
    handles: [],
    preferChibi: false,
    forceAdult: false,
    autoAddedSelf: false,
    autoAddedPersonas: [],
    autoAddedCast: [],
  })

  // 同框有仅正比角色时，即便显式传了 #chibi 也统一剥离走正比。
  const rAdultOnlyStrip = resolveAutoDrawRefHandles({
    existingHandles: ['self#chibi', 'cast:grok#chibi'],
    currentPersona: p1,
    allPersonas,
    castChars,
    prompt: '小鲸鱼和Grok搞笑整活',
    userMessage: '来个表情包',
  })
  assert.equal(rAdultOnlyStrip.forceAdult, true)
  assert.equal(rAdultOnlyStrip.preferChibi, false)
  assert.deepEqual(rAdultOnlyStrip.handles, ['self', 'cast:grok'])

  // 视频模式强制正比：剥离 #chibi，preferChibi 为 false，forceAdult 为 true。
  const rVideoStrip = resolveAutoDrawRefHandles({
    existingHandles: ['self#chibi', 'cast:qwen#chibi'],
    currentPersona: p1,
    allPersonas,
    castChars,
    prompt: '小鲸鱼和千问Q版跳舞视频',
    userMessage: '来段Q版视频',
    mediaType: 'video',
  })
  assert.equal(rVideoStrip.forceAdult, true)
  assert.equal(rVideoStrip.preferChibi, false)
  assert.deepEqual(rVideoStrip.handles, ['self', 'cast:qwen'])

  // 非视频且同框全是双形态角色时，显式 Q 版仍保留 #chibi。
  const rExplicitChibiKeep = resolveAutoDrawRefHandles({
    existingHandles: ['self#chibi', 'cast:qwen#chibi'],
    currentPersona: p1,
    allPersonas,
    castChars,
    prompt: '画个Q版小鲸鱼和Q版千问',
    userMessage: '画个Q版',
  })
  assert.equal(rExplicitChibiKeep.forceAdult, false)
  assert.equal(rExplicitChibiKeep.preferChibi, true)
  assert.deepEqual(rExplicitChibiKeep.handles, ['self#chibi', 'cast:qwen#chibi'])
})

test('generateGeminiWebImage 遇到登录失效/验证码立刻抛 AUTH_OR_CAPTCHA_REQUIRED，不输入不绕过', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-auth-'))
  try {
    let inserted = false
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'Input.insertText') inserted = true
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://accounts.google.com/v3/signin', hasInput: false, needAuth: true, authReason: '页面跳转到了 Google 登录或验证地址' } } }
        }
      }
      return {}
    })

    await assert.rejects(
      () => generateGeminiWebImage({
        instruction: '请直接生成一张图片：小猫',
        outDir: tmpOut,
        cdpBaseUrl: LOCAL_CDP_URL,
        pollIntervalMs: 100,
        fetchImpl: createMockFetch(),
        WebSocketImpl: MockWS,
      }),
      (err) => err instanceof DrawWebError && err.code === 'AUTH_OR_CAPTCHA_REQUIRED',
    )
    assert.equal(inserted, false)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('generateGeminiWebImage 网页明确拒画立刻返回 WEB_REFUSED 且严禁重试', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-refuse-'))
  try {
    let insertCount = 0
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'Input.insertText') insertCount += 1
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
        if (expr.includes('imgs.map(i => String')) return { result: { value: [] } }
        if (expr.includes('el.focus()')) return { result: { value: true } }
        if (expr.includes('aria-label="发送"')) return { result: { value: true } }
        if (expr.includes('refusedRe')) {
          return { result: { value: { state: 'refused', isGenerating: false, readyIndex: -1, lastResponseText: '抱歉，我无法生成该图片。' } } }
        }
      }
      return {}
    })

    await assert.rejects(
      () => generateGeminiWebImage({
        instruction: '请直接生成一张图片：测试拒画',
        outDir: tmpOut,
        cdpBaseUrl: LOCAL_CDP_URL,
        modelMode: 'keep',
        pollIntervalMs: 100,
        fetchImpl: createMockFetch(),
        WebSocketImpl: MockWS,
      }),
      (err) => err instanceof DrawWebError && err.code === 'WEB_REFUSED',
    )
    // 严格只发送过 1 次，零自动重试
    assert.equal(insertCount, 1)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

// ---------- 6.5 参考图上传 CDP DOM.setFileInputFiles 与预览等待 ----------

test('generateGeminiWebImage 带参考图：CDP 上传多图并等待预览完成，先传图再快照', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-ref-'))
  try {
    const ref1 = join(tmpOut, 'ref1.png')
    const ref2 = join(tmpOut, 'ref2.png')
    writeFileSync(ref1, Buffer.from(TINY_PNG_BASE64, 'base64'))
    writeFileSync(ref2, Buffer.from(TINY_PNG_BASE64, 'base64'))
    const commands = []
    let uploadPreviewCalls = 0
    let uploadedFiles = []
    let insertedText = ''
    let pollCount = 0
    const MockWS = createMockWebSocketClass((msg) => {
      commands.push(msg.method)
      if (msg.method === 'DOM.enable') return {}
      if (msg.method === 'DOM.getDocument') return { root: { nodeId: 1 } }
      if (msg.method === 'DOM.querySelector') {
        assert.match(String(msg.params.selector), /input\[type="file"\]\[accept\*="image"\]/)
        return { nodeId: 42 }
      }
      if (msg.method === 'DOM.setFileInputFiles') {
        assert.equal(msg.params.nodeId, 42)
        uploadedFiles = msg.params.files.slice()
        return {}
      }
      if (msg.method === 'Input.insertText') {
        insertedText = msg.params.text
        return {}
      }
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('previewCount:')) {
          uploadPreviewCalls += 1
          if (uploadPreviewCalls === 1) {
            return { result: { value: { needAuth: false, previewCount: 1, loadedCount: 1, spinning: 1, ready: false } } }
          }
          return { result: { value: { needAuth: false, previewCount: 2, loadedCount: 2, spinning: 0, ready: true } } }
        }
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
        if (expr.includes('imgs.map(i => String')) return { result: { value: [] } }
        if (expr.includes('el.focus()')) return { result: { value: true } }
        if (expr.includes('aria-label="发送"')) return { result: { value: true } }
        if (expr.includes('refusedRe')) {
          pollCount += 1
          if (pollCount === 1) return { result: { value: { state: 'generating', isGenerating: true, readyIndex: -1, lastResponseText: '' } } }
          return { result: { value: { state: 'image_ready', isGenerating: false, readyIndex: 0, readyWidth: 2048, readyHeight: 2048, lastResponseText: '' } } }
        }
        if (expr.includes('toDataURL')) {
          return { result: { value: { ok: true, dataUrl: TINY_PNG_DATA_URL, ext: 'png', width: 2048, height: 2048 } } }
        }
      }
      return {}
    })

    const res = await generateGeminiWebImage({
      instruction: '请参考图片画一只猫',
      outDir: tmpOut,
      refImagePaths: [ref1, ref2, ref1, join(tmpOut, 'missing.png')],
      cdpBaseUrl: LOCAL_CDP_URL,
      modelMode: 'keep',
      timeoutMs: 20_000,
      pollIntervalMs: 50,
      fetchImpl: createMockFetch(),
      WebSocketImpl: MockWS,
    })
    assert.equal(res.ok, true)
    assert.equal(uploadedFiles.length, 2)
    assert.deepEqual(uploadedFiles, [ref1, ref2])
    assert.ok(uploadPreviewCalls >= 2)
    const setIdx = commands.indexOf('DOM.setFileInputFiles')
    const snapshotIdx = commands.findIndex((m, i) => i > setIdx && m === 'Runtime.evaluate')
    assert.ok(setIdx >= 0 && snapshotIdx > setIdx)
    assert.ok(insertedText.includes('请参考图片画一只猫'))
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('generateGeminiWebImage 带参考图时找不到上传入口抛 UPLOAD_FAILED', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-ref-miss-'))
  try {
    const ref1 = join(tmpOut, 'ref1.png')
    writeFileSync(ref1, Buffer.from(TINY_PNG_BASE64, 'base64'))
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'DOM.enable') return {}
      if (msg.method === 'DOM.getDocument') return { root: { nodeId: 1 } }
      if (msg.method === 'DOM.querySelector') return { nodeId: 0 }
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
      }
      return {}
    })
    await assert.rejects(
      () => generateGeminiWebImage({
        instruction: '请参考图片画一只猫',
        outDir: tmpOut,
        refImagePaths: [ref1],
        cdpBaseUrl: LOCAL_CDP_URL,
        modelMode: 'keep',
        timeoutMs: 15_000,
        pollIntervalMs: 50,
        fetchImpl: createMockFetch(),
        WebSocketImpl: MockWS,
      }),
      (err) => err instanceof DrawWebError && err.code === 'UPLOAD_FAILED',
    )
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('generateGeminiWebImage 带参考图时等待延迟挂载的上传入口后成功上传', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-ref-delay-'))
  try {
    const ref1 = join(tmpOut, 'ref1.png')
    writeFileSync(ref1, Buffer.from(TINY_PNG_BASE64, 'base64'))
    let queryCount = 0
    let uploaded = false
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'DOM.enable') return {}
      if (msg.method === 'DOM.getDocument') return { root: { nodeId: 1 } }
      if (msg.method === 'DOM.querySelector') {
        queryCount += 1
        // 前 2 次模拟 Angular 尚未插入 input[type="file"]，第 3 次成功出现
        return { nodeId: queryCount >= 3 ? 99 : 0 }
      }
      if (msg.method === 'DOM.setFileInputFiles') {
        assert.equal(msg.params.nodeId, 99)
        uploaded = true
        return {}
      }
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('previewCount:')) {
          return { result: { value: { needAuth: false, previewCount: 1, loadedCount: 1, spinning: 0, ready: true } } }
        }
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
        if (expr.includes('imgs.map(i => String')) return { result: { value: [] } }
        if (expr.includes('el.focus()')) return { result: { value: true } }
        if (expr.includes('aria-label="发送"')) return { result: { value: true } }
        if (expr.includes('refusedRe')) {
          return { result: { value: { state: 'image_ready', isGenerating: false, readyIndex: 0, readyWidth: 2048, readyHeight: 2048, lastResponseText: '' } } }
        }
        if (expr.includes('toDataURL')) {
          return { result: { value: { ok: true, dataUrl: TINY_PNG_DATA_URL, ext: 'png', width: 2048, height: 2048 } } }
        }
      }
      return {}
    })
    const res = await generateGeminiWebImage({
      instruction: '请参考图片画一只猫',
      outDir: tmpOut,
      refImagePaths: [ref1],
      cdpBaseUrl: LOCAL_CDP_URL,
      modelMode: 'keep',
      timeoutMs: 15_000,
      pollIntervalMs: 50,
      fetchImpl: createMockFetch(),
      WebSocketImpl: MockWS,
    })
    assert.equal(res.ok, true)
    assert.equal(uploaded, true)
    assert.ok(queryCount >= 3)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

// ---------- 7. 单飞队列并发=1、验证码暂停与人工恢复闭环 ----------

test('createDrawWebManager 单飞串行执行 + 验证码暂停锁 + 校验脱离验证后恢复', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-q-'))
  try {
    let inFlight = 0
    let maxInFlight = 0
    let healthNeedAuth = true
    const completed = []
    const authAlerts = []
    let callNum = 0

    const mgr = createDrawWebManager({
      getConfig: () => buildDrawWebConfig({ 允许画图: true }),
      outDir: tmpOut,
      maxQueueSize: 4,
      onComplete: (job, res) => completed.push({ jobId: job.id, filePath: res.filePath }),
      onAuthPause: (info) => authAlerts.push(info),
      healthImpl: async () => (
        healthNeedAuth
          ? { ok: false, online: true, needAuth: true, code: 'AUTH_OR_CAPTCHA_REQUIRED', reason: '仍在验证页' }
          : { ok: true, online: true, needAuth: false, code: 'OK', reason: '已就绪' }
      ),
      generateImpl: async ({ instruction }) => {
        callNum += 1
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 30))
        inFlight -= 1
        if (instruction.includes('TRIGGER_AUTH')) {
          throw new DrawWebError('AUTH_OR_CAPTCHA_REQUIRED', '出现人机验证')
        }
        return { ok: true, filePath: join(tmpOut, `mock-${callNum}.png`), width: 1024, height: 1024, bytes: 100, method: 'canvas', elapsedMs: 30 }
      },
    })

    // 1. 并发入队 2 单，必须串行（maxInFlight === 1）
    const r1 = mgr.enqueue({ chat: '测试群', isGroup: true, instruction: '画猫' })
    const r2 = mgr.enqueue({ chat: '测试群', isGroup: true, instruction: '画狗' })
    assert.equal(r1.ok, true)
    assert.equal(r2.ok, true)
    assert.equal(r2.position, 2)

    await new Promise((r) => setTimeout(r, 150))
    assert.equal(maxInFlight, 1)
    assert.equal(completed.length, 2)

    // 2. 触发验证码暂停
    mgr.enqueue({ chat: '测试群', isGroup: true, instruction: 'TRIGGER_AUTH' })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(mgr.getStatus().pausedForAuth, true)
    assert.equal(authAlerts.length, 1)

    // 暂停期间拒绝新单
    const blocked = mgr.enqueue({ chat: '测试群', isGroup: true, instruction: '画鸟' })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, 'AUTH_OR_CAPTCHA_REQUIRED')

    // 仍在验证页时拒绝恢复
    const resumeFail = await mgr.resume()
    assert.equal(resumeFail.ok, false)
    assert.equal(mgr.getStatus().pausedForAuth, true)

    // 主人手动点完验证后恢复成功
    healthNeedAuth = false
    const resumeOk = await mgr.resume()
    assert.equal(resumeOk.ok, true)
    assert.equal(mgr.getStatus().pausedForAuth, false)

    mgr.dispose()
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('createDrawWebManager 透传 refImagePaths 并在成功/失败/取消后清理临时目录', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-clean-'))
  const tempDirs = []
  const makeRefDir = (tag) => {
    const d = mkdtempSync(join(tmpdir(), `wx-ref-${tag}-`))
    writeFileSync(join(d, 'ref.png'), 'x')
    tempDirs.push(d)
    return d
  }
  try {
    const seen = []
    let releaseActive = null
    const cleaned = []
    let seq = 0
    const mgr = createDrawWebManager({
      getConfig: () => buildDrawWebConfig({ 允许画图: true }),
      outDir: tmpOut,
      maxQueueSize: 4,
      generateImpl: async ({ instruction, refImagePaths }) => {
        seq += 1
        seen.push({ instruction, refImagePaths: refImagePaths.slice() })
        if (instruction === 'wait') await new Promise((r) => { releaseActive = r })
        if (instruction === 'fail') throw new DrawWebError('DRAW_ERROR', 'mock fail')
        return { ok: true, filePath: join(tmpOut, `mock-${seq}.png`), width: 512, height: 512, bytes: 10, method: 'canvas', elapsedMs: 1 }
      },
    })
    const dOk = makeRefDir('ok')
    mgr.enqueue({
      chat: '群',
      instruction: 'ok',
      refImagePaths: ['/mock/a.jpg', '/mock/b.jpg'],
      cleanupDirs: [dOk],
      onCleanup: (j) => cleaned.push(j.instruction),
    })
    await new Promise((r) => setTimeout(r, 80))
    assert.deepEqual(seen[0].refImagePaths, ['/mock/a.jpg', '/mock/b.jpg'])
    assert.equal(existsSync(dOk), false)
    assert.deepEqual(cleaned, ['ok'])

    const dFail = makeRefDir('fail')
    mgr.enqueue({ chat: '群', instruction: 'fail', cleanupPaths: [dFail] })
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(existsSync(dFail), false)

    const dActive = makeRefDir('active')
    mgr.enqueue({ chat: '群', instruction: 'wait', cleanupDirs: [dActive] })
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(existsSync(dActive), true)
    const dPending = makeRefDir('pending')
    const queued = mgr.enqueue({ chat: '群', instruction: 'pending', cleanupDirs: [dPending] })
    assert.equal(queued.ok, true)
    const cancelled = mgr.cancelPending()
    assert.equal(cancelled.cancelled, 1)
    assert.equal(existsSync(dPending), false)
    if (releaseActive) releaseActive()
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(existsSync(dActive), false)
    mgr.dispose()
  } finally {
    for (const d of tempDirs) {
      try { rmSync(d, { recursive: true, force: true }) } catch {}
    }
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

// ---------- 8. 专用 Chrome 屏区停靠与验证拉回主屏联动 ----------

test('launchDedicatedChrome 传入合法 bounds 时追加 --window-position / --window-size', () => {
  const tmpProfile = mkdtempSync(join(tmpdir(), 'wx-draw-profile-'))
  try {
    const captured = []
    const res = launchDedicatedChrome({
      chromePath: 'C:\\Mock\\chrome.exe',
      userDataDir: tmpProfile,
      cdpPort: 9224,
      bounds: { left: 1920.4, top: 40.6, width: 1080.2, height: 960.8 },
      spawnImpl: (bin, args) => {
        captured.push({ bin, args: args.slice() })
        return { pid: 4321, unref() {} }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(captured.length, 1)
    const args = captured[0].args
    assert.ok(args.includes('--window-position=1920,41'))
    assert.ok(args.includes('--window-size=1080,961'))

    // 不合法 bounds 不追加窗口参数
    const captured2 = []
    const res2 = launchDedicatedChrome({
      chromePath: 'C:\\Mock\\chrome.exe',
      userDataDir: tmpProfile,
      cdpPort: 9224,
      bounds: { left: 0, top: 0, width: 200, height: 800 },
      spawnImpl: (bin, args) => {
        captured2.push(args.slice())
        return { pid: 4322, unref() {} }
      },
    })
    assert.equal(res2.ok, true)
    assert.equal(captured2[0].some((a) => a.startsWith('--window-')), false)
  } finally {
    rmSync(tmpProfile, { recursive: true, force: true })
  }
})

test('createDrawWebManager 遇验证自动拉回主屏，resume 成功后自动停回副屏', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-park-'))
  try {
    const parkBounds = { left: 2100, top: 40, width: 1080, height: 900 }
    const primaryBounds = { left: 220, top: 100, width: 1100, height: 820 }
    const moves = []
    const seenParkBounds = []
    let healthOk = false
    const mgr = createDrawWebManager({
      getConfig: () => buildDrawWebConfig({ 允许画图: true }),
      outDir: tmpOut,
      maxQueueSize: 4,
      getParkBounds: async () => parkBounds,
      getPrimaryBounds: async () => primaryBounds,
      moveWindowImpl: async ({ cdpBaseUrl, bounds }) => {
        moves.push({ cdpBaseUrl, bounds })
        return { ok: true }
      },
      healthImpl: async () => (
        healthOk
          ? { ok: true, online: true, needAuth: false, code: 'OK', reason: '已就绪' }
          : { ok: false, online: true, needAuth: true, code: 'AUTH_OR_CAPTCHA_REQUIRED', reason: '仍在验证页' }
      ),
      generateImpl: async ({ parkBounds: pb }) => {
        seenParkBounds.push(pb)
        throw new DrawWebError('AUTH_OR_CAPTCHA_REQUIRED', '出现人机验证')
      },
    })

    const r = mgr.enqueue({ chat: '测试群', instruction: '画猫' })
    assert.equal(r.ok, true)
    await new Promise((resolve) => setTimeout(resolve, 80))

    assert.equal(mgr.getStatus().pausedForAuth, true)
    assert.deepEqual(seenParkBounds[0], parkBounds)
    assert.equal(moves.length, 1)
    assert.deepEqual(moves[0], { cdpBaseUrl: 'http://127.0.0.1:9224', bounds: primaryBounds })

    // 仍在验证页时恢复失败，不应停回副屏
    const fail = await mgr.resume()
    assert.equal(fail.ok, false)
    assert.equal(moves.length, 1)

    // 验证通过后恢复成功，自动停回副屏
    healthOk = true
    const ok = await mgr.resume()
    assert.equal(ok.ok, true)
    assert.equal(moves.length, 2)
    assert.deepEqual(moves[1], { cdpBaseUrl: 'http://127.0.0.1:9224', bounds: parkBounds })
    mgr.dispose()
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('pruneDrawOutboundFiles 自动清理超量与过期旧图', () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-prune-'))
  try {
    const f1 = join(tmpOut, 'draw-20261210-100000-aaaa.png')
    const f2 = join(tmpOut, 'draw-20261214-100000-bbbb.png')
    const f3 = join(tmpOut, 'draw-20261214-100001-cccc.png')
    writeFileSync(f1, '1')
    writeFileSync(f2, '2')
    writeFileSync(f3, '3')
    const oldTime = new Date(Date.now() - 48 * 3600_000)
    utimesSync(f1, oldTime, oldTime)

    const deleted = pruneDrawOutboundFiles(tmpOut, { maxFiles: 2, maxAgeMs: 24 * 3600_000 })
    assert.equal(deleted, 1)
    assert.equal(existsSync(f1), false)
    assert.equal(existsSync(f2), true)
    assert.equal(existsSync(f3), true)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('createDrawWebManager 开启 autoLaunch 时按需单飞拉起 Chrome 并在失败时正确报错', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-autolaunch-'))
  try {
    const parkBounds = { left: 2100, top: 40, width: 1080, height: 900 }
    let online = false
    let launchCalls = 0
    let launchShouldFail = false
    const seenBounds = []
    const completed = []
    const errors = []

    const mgr = createDrawWebManager({
      getConfig: () => buildDrawWebConfig({ 允许画图: true }),
      outDir: tmpOut,
      maxQueueSize: 4,
      autoLaunch: true,
      launchWaitMs: 600,
      launchPollMs: 25,
      getParkBounds: async () => parkBounds,
      probeImpl: async () => online,
      launchImpl: async ({ bounds }) => {
        launchCalls += 1
        seenBounds.push(bounds)
        if (launchShouldFail) {
          return { ok: false, code: 'CHROME_NOT_FOUND', message: '未找到本机 Chrome' }
        }
        setTimeout(() => { online = true }, 40)
        return { ok: true, pid: 9999, port: 9224 }
      },
      generateImpl: async ({ instruction }) => ({
        ok: true,
        filePath: join(tmpOut, `${instruction}.png`),
        width: 512,
        height: 512,
        bytes: 10,
        method: 'canvas',
        elapsedMs: 1,
      }),
      onComplete: (job, res) => completed.push({ id: job.id, filePath: res.filePath }),
      onError: (job, err) => errors.push({ id: job.id, code: err.code }),
    })

    // 1. 并发触发 ensureBrowser 与 enqueue，只应拉起 1 次 Chrome，等待 CDP 就绪后成功出图
    const [e1, e2, q1] = await Promise.all([
      mgr.ensureBrowser({ reason: '预热1' }),
      mgr.ensureBrowser({ reason: '预热2' }),
      Promise.resolve(mgr.enqueue({ chat: '测试群', instruction: 'draw1' })),
    ])
    assert.equal(e1.ok, true)
    assert.equal(e2.ok, true)
    assert.equal(q1.ok, true)
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(launchCalls, 1)
    assert.deepEqual(seenBounds[0], parkBounds)
    assert.equal(completed.length, 1)

    // 2. Chrome 已在线时，再次入队不再重复拉起
    const q2 = mgr.enqueue({ chat: '测试群', instruction: 'draw2' })
    assert.equal(q2.ok, true)
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(launchCalls, 1)
    assert.equal(completed.length, 2)

    // 3. Chrome 掉线且启动失败时，走 onError 返回 CHROME_NOT_FOUND
    online = false
    launchShouldFail = true
    mgr.enqueue({ chat: '测试群', instruction: 'draw3' })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(launchCalls, 2)
    assert.equal(errors.length, 1)
    assert.equal(errors[0].code, 'CHROME_NOT_FOUND')

    mgr.dispose()
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('createDrawWebManager DISABLED / PAUSED_FOR_AUTH 时 pump 绝不调用 generateImpl', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-state-'))
  try {
    // 1. DISABLED：autoLaunch 检查不通过时必须抛 DrawWebError，绝不进入 generateImpl
    let generatedDisabled = 0
    const disabledErrors = []
    const mgrDisabled = createDrawWebManager({
      getConfig: () => buildDrawWebConfig({}),
      outDir: tmpOut,
      maxQueueSize: 4,
      autoLaunch: true,
      generateImpl: async () => {
        generatedDisabled += 1
        return { ok: true, filePath: join(tmpOut, 'disabled.png'), width: 1, height: 1, bytes: 1, method: 'canvas', elapsedMs: 1 }
      },
      onError: (job, err) => disabledErrors.push({ id: job.id, code: err.code }),
    })
    const enqDisabled = mgrDisabled.enqueue({ chat: '测试群', instruction: '画猫' })
    assert.equal(enqDisabled.ok, true)
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(generatedDisabled, 0)
    assert.equal(disabledErrors.length, 1)
    assert.equal(disabledErrors[0].code, 'DISABLED')
    mgrDisabled.dispose()

    // 2. PAUSED_FOR_AUTH：检查进入验证暂停后排队任务保持静默，绝不调用 generateImpl
    let generatedPaused = 0
    const mgrPaused = createDrawWebManager({
      getConfig: () => buildDrawWebConfig({ 允许画图: true }),
      outDir: tmpOut,
      maxQueueSize: 4,
      autoLaunch: true,
      healthImpl: async () => ({
        ok: false,
        online: true,
        needAuth: true,
        code: 'AUTH_OR_CAPTCHA_REQUIRED',
        reason: '仍在验证页',
      }),
      generateImpl: async () => {
        generatedPaused += 1
        return { ok: true, filePath: join(tmpOut, 'paused.png'), width: 1, height: 1, bytes: 1, method: 'canvas', elapsedMs: 1 }
      },
    })
    const pHealth = mgrPaused.checkHealth()
    const enqPaused = mgrPaused.enqueue({ chat: '测试群', instruction: '画狗' })
    assert.equal(enqPaused.ok, true)
    await pHealth
    assert.equal(mgrPaused.getStatus().pausedForAuth, true)
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(generatedPaused, 0)
    assert.equal(mgrPaused.getStatus().queueLength, 1)
    mgrPaused.dispose()

    // 静态兜底：pump 内 PAUSED_FOR_AUTH 必须退回队头，!ensured.ok 必须抛错
    const drawWebSrc = readFileSync(new URL('../lib/draw_web.js', import.meta.url), 'utf8')
    assert.match(drawWebSrc, /ensured\.code === 'PAUSED_FOR_AUTH'/)
    assert.match(drawWebSrc, /queue\.unshift\(job\)/)
    assert.match(drawWebSrc, /throw new DrawWebError\(ensured\.code \|\| 'DRAW_DISABLED'/)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('generateGeminiWebImage 启用 pro 模式时点击 4 Neon 选项选择器', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-pro-'))
  try {
    const modeScripts = []
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('bard-mode-menu-button')) {
          modeScripts.push(expr)
          return { result: { value: { switched: true } } }
        }
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
        if (expr.includes('imgs.map(i => String')) {
          return { result: { value: [] } }
        }
        if (expr.includes('el.focus()')) return { result: { value: true } }
        if (expr.includes('aria-label="发送"')) return { result: { value: true } }
        if (expr.includes('refusedRe')) {
          return {
            result: {
              value: {
                state: 'image_ready',
                isGenerating: false,
                readyIndex: 0,
                readyWidth: 2048,
                readyHeight: 2048,
                lastResponseText: '',
              },
            },
          }
        }
        if (expr.includes('toDataURL')) {
          return { result: { value: { ok: true, dataUrl: TINY_PNG_DATA_URL, ext: 'png', width: 2048, height: 2048 } } }
        }
      }
      return {}
    })

    const res = await generateGeminiWebImage({
      instruction: '请直接生成一张图片：测试4Neon',
      outDir: tmpOut,
      cdpBaseUrl: LOCAL_CDP_URL,
      modelMode: 'pro',
      timeoutMs: 5_000,
      pollIntervalMs: 50,
      fetchImpl: createMockFetch(),
      WebSocketImpl: MockWS,
    })
    assert.equal(res.ok, true)
    assert.ok(modeScripts.some((s) => s.includes('bard-mode-option-e6fa609c3fa255c0')))
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

// ---------- 9. Gemini 网页端生视频（「制作视频」工具 + 视频取回） ----------

const TINY_MP4_BUF = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.alloc(64),
])

test('generateGeminiWebMedia 生视频链路：工具抽屉 -> 制作视频芯片 -> 上传参考图 -> 发送 -> fetch 落盘 .mp4', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-video-'))
  try {
    const ref1 = join(tmpOut, 'ref1.png')
    writeFileSync(ref1, Buffer.from(TINY_PNG_BASE64, 'base64'))
    const commands = []
    let insertedText = ''
    let uploadedFiles = []
    let pollCount = 0
    let enableCalled = false
    let chipCalled = false

    const MockWS = createMockWebSocketClass((msg) => {
      commands.push(msg.method)
      if (msg.method === 'DOM.enable') return {}
      if (msg.method === 'DOM.getDocument') return { root: { nodeId: 1 } }
      if (msg.method === 'DOM.querySelector') return { nodeId: 42 }
      if (msg.method === 'DOM.setFileInputFiles') {
        uploadedFiles = msg.params.files.slice()
        return {}
      }
      if (msg.method === 'Input.insertText') {
        insertedText = msg.params.text
        return {}
      }
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('dw-video-enable')) {
          enableCalled = true
          return { result: { value: { clicked: true } } }
        }
        if (expr.includes('dw-video-chip')) {
          chipCalled = true
          return { result: { value: true } }
        }
        if (expr.includes('previewCount:')) {
          return { result: { value: { needAuth: false, previewCount: 1, loadedCount: 1, spinning: 0, ready: true } } }
        }
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
        if (expr.includes('dw-video-snapshot')) return { result: { value: [] } }
        if (expr.includes('el.focus()')) return { result: { value: true } }
        if (expr.includes('aria-label="发送"')) return { result: { value: true } }
        if (expr.includes('dw-video-poll')) {
          pollCount += 1
          if (pollCount === 1) {
            return { result: { value: { state: 'generating', isGenerating: true, lastResponseText: '' } } }
          }
          return {
            result: {
              value: {
                state: 'video_ready',
                isGenerating: false,
                videoSrc: 'blob:mock-video-1',
                videoWidth: 1280,
                videoHeight: 720,
                videoDuration: 5.2,
                lastResponseText: '',
              },
            },
          }
        }
        if (expr.includes('dw-video-fetch')) {
          return {
            result: {
              value: { ok: true, base64: TINY_MP4_BUF.toString('base64'), contentType: 'video/mp4' },
            },
          }
        }
      }
      return {}
    })

    const res = await generateGeminiWebMedia({
      mediaType: 'video',
      instruction: '请基于参考图制作一段橘猫冲浪短视频',
      outDir: tmpOut,
      refImagePaths: [ref1],
      cdpBaseUrl: LOCAL_CDP_URL,
      modelMode: 'keep',
      timeoutMs: 20_000,
      pollIntervalMs: 50,
      fetchImpl: createMockFetch(),
      WebSocketImpl: MockWS,
    })

    assert.equal(res.ok, true)
    assert.equal(res.mediaType, 'video')
    assert.equal(res.method, 'video_fetch')
    assert.equal(res.width, 1280)
    assert.equal(res.height, 720)
    assert.equal(res.durationSec, 5.2)
    assert.equal(res.bytes, TINY_MP4_BUF.length)
    assert.ok(res.elapsedMs >= 0)
    assert.match(res.filePath, /wx-draw-.*\.mp4$/)
    assert.ok(existsSync(res.filePath))
    const saved = readFileSync(res.filePath)
    assert.equal(saved.subarray(4, 8).toString('ascii'), 'ftyp')
    assert.equal(saved.length, TINY_MP4_BUF.length)
    assert.equal(enableCalled, true)
    assert.equal(chipCalled, true)
    assert.deepEqual(uploadedFiles, [ref1])
    assert.ok(insertedText.includes('橘猫冲浪短视频'))
    const setIdx = commands.indexOf('DOM.setFileInputFiles')
    assert.ok(setIdx >= 0)
    assert.ok(commands.indexOf('Input.insertText') > setIdx)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('generateGeminiWebMedia 找不到「制作视频」入口时抛 VIDEO_UNAVAILABLE 且不发送', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-video-miss-'))
  try {
    let inserted = false
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'Input.insertText') inserted = true
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('dw-video-enable')) {
          return { result: { value: { clicked: false, reason: 'not_found' } } }
        }
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
      }
      return {}
    })
    await assert.rejects(
      () => generateGeminiWebMedia({
        mediaType: 'video',
        instruction: '请直接制作一段高清短视频：小猫跑步',
        outDir: tmpOut,
        cdpBaseUrl: LOCAL_CDP_URL,
        modelMode: 'keep',
        timeoutMs: 20_000,
        pollIntervalMs: 50,
        fetchImpl: createMockFetch(),
        WebSocketImpl: MockWS,
      }),
      (err) => err instanceof DrawWebError && err.code === 'VIDEO_UNAVAILABLE',
    )
    assert.equal(inserted, false)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

test('generateGeminiWebImage 向后兼容：显式传 mediaType 仍走生图链路', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-compat-'))
  try {
    const MockWS = createMockWebSocketClass((msg) => {
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params.expression || '')
        if (expr.includes('hasRecaptcha') && expr.includes('hasInput')) {
          return { result: { value: { href: 'https://gemini.google.com/app', hasInput: true, needAuth: false, authReason: '' } } }
        }
        if (expr.includes('imgs.map(i => String')) return { result: { value: [] } }
        if (expr.includes('el.focus()')) return { result: { value: true } }
        if (expr.includes('aria-label="发送"')) return { result: { value: true } }
        if (expr.includes('refusedRe')) {
          return { result: { value: { state: 'image_ready', isGenerating: false, readyIndex: 0, readyWidth: 1024, readyHeight: 1024, lastResponseText: '' } } }
        }
        if (expr.includes('toDataURL')) {
          return { result: { value: { ok: true, dataUrl: TINY_PNG_DATA_URL, ext: 'png', width: 1024, height: 1024 } } }
        }
      }
      return {}
    })
    const res = await generateGeminiWebImage({
      instruction: '请直接生成一张图片：兼容性测试',
      mediaType: 'video',
      outDir: tmpOut,
      cdpBaseUrl: LOCAL_CDP_URL,
      modelMode: 'keep',
      timeoutMs: 5_000,
      pollIntervalMs: 50,
      fetchImpl: createMockFetch(),
      WebSocketImpl: MockWS,
    })
    assert.equal(res.ok, true)
    assert.equal(res.method, 'canvas')
    assert.match(res.filePath, /draw-.*\.png$/)
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})

// ---------- 10. 群友每日视频配额与视频提示词/拒答指引 ----------

test('evaluateVideoQuotaGate：主人不限次、群友每日上限含并发占位拦截、跨日清零与扣减纯函数', () => {
  const today = getLocalDateKey(new Date(2026, 11, 15, 10, 30, 0).getTime())
  assert.equal(today, '2026-12-15')

  // 主人不限次
  const master = evaluateVideoQuotaGate({
    isMaster: true,
    quotaState: { date: today, used: 99, records: [] },
    inFlightGuestVideos: 5,
    dailyLimit: 5,
    todayKey: today,
  })
  assert.equal(master.allow, true)
  assert.equal(master.remaining, Infinity)
  assert.equal(master.used, 0)
  assert.equal(master.limit, 5)

  // 群友未用：放行并预告剩余（limit - effectiveUsed - 1）
  const fresh = evaluateVideoQuotaGate({ todayKey: today, dailyLimit: 5 })
  assert.deepEqual(fresh, { allow: true, code: 'OK', remaining: 4, used: 0, limit: 5 })

  // 群友已用 4 次 + 1 个并发占位 = 5 -> 拦截
  const inflightBlocked = evaluateVideoQuotaGate({
    quotaState: { date: today, used: 4, records: [] },
    inFlightGuestVideos: 1,
    dailyLimit: 5,
    todayKey: today,
  })
  assert.equal(inflightBlocked.allow, false)
  assert.equal(inflightBlocked.code, 'VIDEO_QUOTA_EXCEEDED')
  assert.equal(inflightBlocked.remaining, 0)
  assert.equal(inflightBlocked.used, 4)

  // 满 5 次拦截
  const full = evaluateVideoQuotaGate({
    quotaState: { date: today, used: 5, records: [] },
    dailyLimit: 5,
    todayKey: today,
  })
  assert.equal(full.allow, false)
  assert.equal(full.code, 'VIDEO_QUOTA_EXCEEDED')

  // dailyLimit=0 禁止群友生视频，但主人仍放行
  const zeroGuest = evaluateVideoQuotaGate({ dailyLimit: 0, todayKey: today })
  assert.equal(zeroGuest.allow, false)
  assert.equal(zeroGuest.code, 'VIDEO_QUOTA_EXCEEDED')
  assert.equal(evaluateVideoQuotaGate({ isMaster: true, dailyLimit: 0, todayKey: today }).allow, true)

  // 跨日自动清零
  const nextDay = getLocalDateKey(new Date(2026, 11, 16, 0, 1, 0).getTime())
  const reset = normalizeVideoQuotaState({ date: today, used: 5, records: [{ at: 1 }] }, nextDay)
  assert.deepEqual(reset, { date: nextDay, used: 0, records: [] })
  const nextDayGate = evaluateVideoQuotaGate({
    quotaState: { date: today, used: 5, records: [] },
    dailyLimit: 5,
    todayKey: nextDay,
  })
  assert.deepEqual(nextDayGate, { allow: true, code: 'OK', remaining: 4, used: 0, limit: 5 })

  // consumeVideoQuota 不修改入参，跨天先重置再 +1，records 最多保留最近 30 条
  const before = { date: today, used: 2, records: [{ at: 1, requester: 'a', chat: '群' }] }
  const after = consumeVideoQuota(before, { todayKey: today, requester: '小鲸鱼', chat: '摸鱼群', at: 12345 })
  assert.equal(before.used, 2)
  assert.equal(before.records.length, 1)
  assert.equal(after.date, today)
  assert.equal(after.used, 3)
  assert.equal(after.records.length, 2)
  assert.deepEqual(after.records[1], { at: 12345, requester: '小鲸鱼', chat: '摸鱼群' })

  const crossDay = consumeVideoQuota(before, { todayKey: nextDay, requester: '群友', chat: '群', at: 222 })
  assert.equal(crossDay.date, nextDay)
  assert.equal(crossDay.used, 1)
  assert.equal(crossDay.records.length, 1)

  const many = {
    date: today,
    used: 30,
    records: Array.from({ length: 35 }, (_, i) => ({ at: i, requester: `u${i}`, chat: '群' })),
  }
  const capped = consumeVideoQuota(many, { todayKey: today, requester: 'new', chat: '群', at: 999 })
  assert.equal(capped.records.length, 30)
  assert.equal(capped.records[29].requester, 'new')
})

test('buildDrawPromptInstruction 视频指令与 VIDEO_QUOTA_EXCEEDED 脱敏指引', () => {
  const videoRef = buildDrawPromptInstruction('小鲸鱼和基米奈在海边追逐', '', {
    mediaType: 'video',
    refCount: 2,
    refLabels: ['小鲸鱼', '基米奈'],
  })
  assert.match(videoRef, /^请制作一段高清短视频（不要只回复文字或静态图），参考图角色对应：图1=「小鲸鱼」、图2=「基米奈」/)
  assert.match(videoRef, /小鲸鱼和基米奈在海边追逐/)
  assert.doesNotMatch(videoRef, /创作一张全新高清图片/)

  const videoText = buildDrawPromptInstruction('橘猫踩滑板穿过霓虹街道', '赛博朋克', { mediaType: 'video' })
  assert.match(videoText, /^请直接制作一段高清短视频（不要只回复文字或静态图）/)
  assert.match(videoText, /橘猫踩滑板穿过霓虹街道/)
  assert.match(videoText, /赛博朋克/)

  const forbidden = /(CDP|Gemini|9224|主号|风控|正则|快筛|审核|洗白|本地路径)/i
  for (const code of ['VIDEO_UNAVAILABLE', 'VIDEO_TIMEOUT', 'VIDEO_QUOTA_EXCEEDED']) {
    const g = buildDrawRefusalGuidance(code, { personaName: '小鲸鱼' })
    assert.ok(g.length > 10)
    assert.doesNotMatch(g, forbidden, `code=${code} 泄露内部词: ${g}`)
    const f = formatDrawAsyncFallbackText(code)
    assert.ok(f.length > 6)
    assert.doesNotMatch(f, forbidden, `fallback code=${code} 泄露内部词: ${f}`)
  }
  const quotaGuidance = buildDrawRefusalGuidance('VIDEO_QUOTA_EXCEEDED', { personaName: '小鲸鱼' })
  assert.match(quotaGuidance, /视频额度/)
  assert.match(quotaGuidance, /5 次/)
  assert.match(quotaGuidance, /明天/)
  assert.match(quotaGuidance, /主人/)
  assert.match(formatDrawAsyncFallbackText('VIDEO_QUOTA_EXCEEDED'), /视频额度/)
})

test('buildPollVideoGenerationScript：readyState=0 且在 <generated-video> 内仍识别 video_ready，且不把 Gemini 说 误判为文字拒画', async () => {
  const vm = await import('node:vm')
  const { buildPollVideoGenerationScript } = await import('../lib/draw_web.js')
  const expr = buildPollVideoGenerationScript([])
  const videoNode = {
    src: 'https://contribution.usercontent.google.com/download?c=abc&filename=video.mp4&opi=1',
    currentSrc: 'https://contribution.usercontent.google.com/download?c=abc&filename=video.mp4&opi=1',
    readyState: 0,
    videoWidth: 0,
    videoHeight: 0,
    duration: Number.NaN,
    closest: (sel) => (sel.includes('generated-video') ? {} : null),
    querySelector: () => null,
  }
  const resReady = vm.runInNewContext(expr, {
    location: { href: 'https://gemini.google.com/app/cd2bcede7303840c' },
    document: {
      body: { innerText: 'Gemini 说' },
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel.includes('video')) return [videoNode]
        if (sel === 'model-response') return [{ innerText: 'Gemini 说' }]
        return []
      },
    },
  })
  assert.equal(resReady.state, 'video_ready')
  assert.equal(resReady.videoSrc, videoNode.src)
  assert.equal(resReady.lastResponseText, '')

  // 正在生成且暂无视频、model-response 只有 “Gemini 说” 时应继续 waiting 而非拒画
  const resHeaderOnly = vm.runInNewContext(expr, {
    location: { href: 'https://gemini.google.com/app/cd2bcede7303840c' },
    document: {
      body: { innerText: 'Gemini 说' },
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel === 'model-response') return [{ innerText: 'Gemini 说' }]
        return []
      },
    },
  })
  assert.equal(resHeaderOnly.state, 'waiting')
  assert.equal(resHeaderOnly.lastResponseText, '')
})

// ---------- 1. 跨媒介画风池分桶与向后兼容 ----------

test('DRAW_STYLE_CATALOG 覆盖全部 7 大风格桶、压低二次元占比并与 DRAW_RANDOM_STYLES 完全一致', () => {
  assert.equal(DRAW_STYLE_BUCKETS.length, 7)
  assert.equal(DRAW_STYLE_CATALOG.length >= 20, true)
  assert.deepEqual(
    DRAW_RANDOM_STYLES,
    DRAW_STYLE_CATALOG.map((item) => item.label),
  )

  const bucketCounts = new Map()
  for (const item of DRAW_STYLE_CATALOG) {
    assert.equal(DRAW_STYLE_BUCKETS.includes(item.bucket), true, `非法大类: ${item.bucket}`)
    assert.equal(
      classifyDrawStyleBucket(item.label),
      item.bucket,
      `风格「${item.label}」分类结果与目录桶不一致`,
    )
    bucketCounts.set(item.bucket, (bucketCounts.get(item.bucket) || 0) + 1)
  }

  // 7 大桶每桶至少 2 项，防止空桶或单点偏科
  for (const b of DRAW_STYLE_BUCKETS) {
    assert.equal((bucketCounts.get(b) || 0) >= 2, true, `桶 ${b} 数量不足`)
  }

  // 日系二次元/动画占比严格低于 20%
  const animeRatio = (bucketCounts.get('anime') || 0) / DRAW_STYLE_CATALOG.length
  assert.equal(animeRatio < 0.2, true, `anime 占比过高: ${animeRatio}`)
})

test('classifyDrawStyleBucket 精准识别 7 大风格桶与 default 回落', () => {
  assert.equal(classifyDrawStyleBucket('木桌上的复古拍立得相片实物俯拍'), 'mixed_media')
  assert.equal(classifyDrawStyleBucket('旧新闻报纸头版插图剪报'), 'mixed_media')
  assert.equal(classifyDrawStyleBucket('黑板彩色粉笔画'), 'mixed_media')
  assert.equal(classifyDrawStyleBucket('35mm胶片街头抓拍写实摄影'), 'photo')
  assert.equal(classifyDrawStyleBucket('日系黑白网点漫画分镜稿'), 'bw_comic')
  assert.equal(classifyDrawStyleBucket('黑白铅笔素描'), 'bw_comic')
  assert.equal(classifyDrawStyleBucket('复古黑白木刻版画'), 'bw_comic')
  assert.equal(classifyDrawStyleBucket('极简扁平几何撞色矢量插画'), 'flat_graphic')
  assert.equal(classifyDrawStyleBucket('16-bit复古街机像素艺术'), 'flat_graphic')
  assert.equal(classifyDrawStyleBucket('手工粘土定格动画微缩模型'), 'clay_3d')
  assert.equal(classifyDrawStyleBucket('手工羊毛毡微缩玩偶'), 'clay_3d')
  assert.equal(classifyDrawStyleBucket('古典油画厚涂'), 'painterly')
  assert.equal(classifyDrawStyleBucket('中国传统水墨淡彩'), 'painterly')
  assert.equal(classifyDrawStyleBucket('90年代复古赛璐璐动画风'), 'anime')
  assert.equal(classifyDrawStyleBucket('一只橘猫在阳台晒太阳'), 'default')
  assert.equal(classifyDrawStyleBucket(''), 'default')
})

// ---------- 2. 强/弱画风词边界与最近 N 次避重抽签 ----------

test('pickRandomDrawStyle 区分具体流派与宽泛泛称，并保持返回值严格仅含 { style, isRandom }', () => {
  // 强画风词：绝不覆盖，且严格只有两个键
  const strong = pickRandomDrawStyle('黑白铅笔素描一只橘猫', '', { randFn: () => 0.1 })
  assert.deepEqual(strong, { style: '', isRandom: false })
  assert.deepEqual(Object.keys(strong).sort(), ['isRandom', 'style'])

  const explicit = pickRandomDrawStyle('一只猫', '木刻版画', { randFn: () => 0.2 })
  assert.deepEqual(explicit, { style: '木刻版画', isRandom: false })

  // AI 自己随手写宽泛“搞笑插画风”且用户没指定画风：不跳过抽签，补抽鲜明跨媒介风格
  const vagueAi = pickRandomDrawStyle('搞笑插画风，橘猫偷吃小鱼干', '', {
    userMessage: '帮我画一只橘猫偷吃小鱼干',
    randFn: () => 0,
  })
  assert.equal(vagueAi.isRandom, true)
  assert.equal(DRAW_RANDOM_STYLES.includes(vagueAi.style), true)
  assert.deepEqual(Object.keys(vagueAi).sort(), ['isRandom', 'style'])

  // 用户原话明确点名“画个Q版/二次元插画”：尊重用户不强行覆盖
  const vagueUser = pickRandomDrawStyle('Q版二次元插画，橘猫偷吃小鱼干', '', {
    userMessage: '给我画个Q版二次元插画的橘猫',
    randFn: () => 0,
  })
  assert.deepEqual(vagueUser, { style: '', isRandom: false })
})

test('pickRandomDrawStyle 结合 recentHistory 实现跨大类避重，且极端避重下优雅降级不空池', () => {
  // 固定 randFn=0，纯靠避重逻辑驱动连续 6 轮抽签，验证无连续同桶且无重复精确样式
  let history = []
  const pickedStyles = []
  const pickedBuckets = []
  for (let i = 0; i < 6; i += 1) {
    const res = pickRandomDrawStyle('橘猫趴在窗台看雨', '', {
      recentHistory: history,
      randFn: () => 0,
    })
    assert.equal(res.isRandom, true)
    const bucket = classifyDrawStyleBucket(res.style)
    if (pickedBuckets.length > 0) {
      assert.notEqual(bucket, pickedBuckets[pickedBuckets.length - 1], `第 ${i + 1} 轮连续抽中同一大类 ${bucket}`)
    }
    assert.equal(pickedStyles.includes(res.style), false, `第 ${i + 1} 轮重复抽中精确风格 ${res.style}`)
    pickedStyles.push(res.style)
    pickedBuckets.push(bucket)
    history = pushDrawHistory(history, buildDrawHistoryEntry({
      prompt: '橘猫趴在窗台看雨',
      style: res.style,
      isRandom: true,
    }))
  }
  assert.equal(history.length, DRAW_HISTORY_MAX)

  // pushDrawHistory 超过上限时截断并保持不可变
  const prevLen = history.length
  const nextHistory = pushDrawHistory(history, buildDrawHistoryEntry({ prompt: '新图', style: '水彩' }))
  assert.equal(history.length, prevLen)
  assert.equal(nextHistory.length, DRAW_HISTORY_MAX)
  assert.equal(nextHistory[nextHistory.length - 1].style, '水彩')

  // 极端情况：把全部 7 大桶与全部样式都传入避重，仍应回退返回合法画风
  const fallback = pickRandomDrawStyle('一只猫', '', {
    avoidBuckets: [...DRAW_STYLE_BUCKETS],
    avoidStyles: [...DRAW_RANDOM_STYLES],
    randFn: () => 0.5,
  })
  assert.equal(fallback.isRandom, true)
  assert.equal(DRAW_RANDOM_STYLES.includes(fallback.style), true)

  // 壁纸与视频场景过滤 Q 版
  for (const r of [0, 0.2, 0.5, 0.85, 0.99]) {
    const wall = pickRandomDrawStyle('海岸线日落桌面壁纸', '', { randFn: () => r })
    assert.equal(/Q版/i.test(wall.style), false)
    const vid = pickRandomDrawStyle('橘猫奔跑穿过林荫道', '', { mediaType: 'video', randFn: () => r })
    assert.equal(/Q版/i.test(vid.style), false)
  }
})

// ---------- 3. AI 自填复读惯性检测与反制（绝不误伤用户显式点名）----------

test('detectDrawRepetitionInertia 与 prepareDrawPrompt 反制 AI 连续复读赛博霓虹，但 100% 尊重用户显式点名', () => {
  const prevCyber = [
    buildDrawHistoryEntry({
      prompt: 'Q版赛博朋克风。基米奈站在霓虹数据流和算力机房前叉腰大笑',
      style: '',
      isRandom: false,
      userMessage: '画一张你在干活的图',
    }),
  ]
  assert.equal(extractDrawThemeTags('霓虹数据流与未来城市算力机房').includes('cyber_neon'), true)

  // 场景 A：群友发日常橘猫照，根本没提赛博朋克，AI 却继续在 prompt 复读赛博朋克 + 霓虹机房
  const aiRepeatPrompt = 'Q版赛博朋克风。橘猫戴着护目镜站在赛博都市和霓虹数据流前'
  const inertia = detectDrawRepetitionInertia({
    prompt: aiRepeatPrompt,
    style: '',
    userMessage: '帮我给这只橘猫画张图',
    recentHistory: prevCyber,
  })
  assert.equal(inertia.repeated, true)
  assert.equal(inertia.userRequested, false)
  assert.equal(inertia.shouldOverrideStyle, true)
  assert.equal(inertia.repeatedThemes.includes('cyber_neon'), true)

  const broken = prepareDrawPrompt(aiRepeatPrompt, '', {
    userMessage: '帮我给这只橘猫画张图',
    recentHistory: prevCyber,
    autoBreakInertia: true,
    randFn: () => 0,
  })
  assert.equal(broken.ok, true)
  // 原文绝不篡改
  assert.equal(broken.sanitizedPrompt, aiRepeatPrompt)
  assert.equal(broken.inertiaBroken, true)
  assert.equal(broken.randomStyle, true)
  assert.equal(DRAW_RANDOM_STYLES.includes(broken.cleanedStyle), true)
  assert.notEqual(broken.styleBucket, 'anime')

  // 触发破冰时，buildDrawPromptInstruction 明确强覆写旧画风标签
  const instBroken = buildDrawPromptInstruction(broken.sanitizedPrompt, broken.cleanedStyle, {
    refCount: 1,
    styleBucket: broken.styleBucket,
    overrideInertialStyle: broken.inertiaBroken,
  })
  assert.match(instBroken, /强制切换画风为：/)
  assert.match(instBroken, /忽略描述中残留的旧画风标签/)

  // 破冰提示严格脱敏，不含任何内部技术词
  const hint = buildDrawDiversityHint(broken.inertiaInfo, {
    inertiaBroken: broken.inertiaBroken,
    newStyle: broken.cleanedStyle,
  })
  assert.match(hint, /已自动换用新视觉媒介/)
  assert.doesNotMatch(hint, /(cyber_neon|bucket|regex|CDP|Gemini|状态机|代码)/i)

  // 场景 B（红线）：用户明确点名“再来一张赛博朋克风”，无论历史刚画了几张都必须 100% 豁免服从
  const userExplicit = detectDrawRepetitionInertia({
    prompt: '赛博朋克风。橘猫在霓虹雨夜街头喝奶茶',
    style: '赛博朋克',
    userMessage: '好帅，再来一张赛博朋克风格的橘猫！',
    recentHistory: [...prevCyber, ...prevCyber],
  })
  assert.equal(userExplicit.repeated, false)
  assert.equal(userExplicit.userRequested, true)
  assert.equal(userExplicit.shouldOverrideStyle, false)

  const respected = prepareDrawPrompt('赛博朋克风。橘猫在霓虹雨夜街头喝奶茶', '赛博朋克', {
    userMessage: '好帅，再来一张赛博朋克风格的橘猫！',
    recentHistory: [...prevCyber, ...prevCyber],
    autoBreakInertia: true,
    randFn: () => 0,
  })
  assert.equal(respected.ok, true)
  assert.equal(respected.cleanedStyle, '赛博朋克')
  assert.equal(respected.randomStyle, false)
  assert.equal(respected.inertiaBroken, false)
  assert.equal(buildDrawDiversityHint(respected.inertiaInfo, { inertiaBroken: respected.inertiaBroken }), '')
})

// ---------- 4. 按画风大类分类适配 buildDrawQualityTail（取消一刀切）----------

test('buildDrawPromptInstruction 按画风大类输出差异化质感尾缀，停掉一刀切体积光/景深/发丝', () => {
  const bw = buildDrawPromptInstruction('小猫追蝴蝶', '日系黑白网点漫画分镜稿')
  assert.match(bw, /纯粹黑白明暗/)
  assert.match(bw, /墨线果断利落/)
  assert.doesNotMatch(bw, /体积光/)
  assert.doesNotMatch(bw, /景深虚化/)
  assert.doesNotMatch(bw, /发丝/)

  const flat = buildDrawPromptInstruction('小猫追蝴蝶', '极简扁平几何撞色矢量插画')
  assert.match(flat, /平面几何构图利落/)
  assert.match(flat, /扁平纯色块与利落硬边阴影/)
  assert.doesNotMatch(flat, /体积光/)
  assert.doesNotMatch(flat, /景深虚化/)
  assert.doesNotMatch(flat, /发丝/)

  const pixel = buildDrawPromptInstruction('勇者猫挥木剑', '16-bit复古街机像素艺术')
  assert.match(pixel, /图形边缘干净利落/)
  assert.doesNotMatch(pixel, /体积光/)
  assert.doesNotMatch(pixel, /景深虚化/)
  assert.doesNotMatch(pixel, /发丝/)

  const photo = buildDrawPromptInstruction('橘猫趴在旧木桌上打盹', '复古35mm胶片街头抓拍写实摄影')
  assert.match(photo, /真实胶片颗粒/)
  assert.doesNotMatch(photo, /体积光/)
  assert.doesNotMatch(photo, /发丝/)

  const polaroid = buildDrawPromptInstruction('橘猫趴在咖啡杯旁边', '木桌上的复古拍立得相片实物俯拍')
  assert.match(polaroid, /实物媒介载体/)
  assert.match(polaroid, /相纸白边/)
  assert.doesNotMatch(polaroid, /体积光/)
  assert.doesNotMatch(polaroid, /发丝/)

  const clay = buildDrawPromptInstruction('橘猫端着小碗吃饭', '手工粘土定格动画微缩模型风')
  assert.match(clay, /手工粘土指纹/)
  assert.doesNotMatch(clay, /体积光/)
  assert.doesNotMatch(clay, /发丝/)

  const oil = buildDrawPromptInstruction('海边灯塔与归帆', '古典油画厚涂可见笔触质感')
  assert.match(oil, /手工笔触/)
  assert.doesNotMatch(oil, /体积光/)
  assert.doesNotMatch(oil, /发丝/)

  // 未指定风格的 default 档保留旧测试核心锚词，同时不再硬塞体积光/景深虚化/发丝
  const def = buildDrawPromptInstruction('小猫坐在窗台看星星')
  assert.match(def, /构图主次分明/)
  assert.match(def, /光影层次丰富/)
  assert.match(def, /细节刻画饱满/)
  assert.doesNotMatch(def, /体积光/)
  assert.doesNotMatch(def, /景深虚化/)
  assert.doesNotMatch(def, /发丝/)
})

// ---------- 5. 带参考图时的「外貌 vs 渲染媒介」解耦与跨媒介载体 ----------

test('buildDrawPromptInstruction 带参考图 + 跨媒介/异材质画风时解耦外貌与渲染媒介，并保持旧前缀兼容', () => {
  // 1) mixed_media（拍立得/报纸头条/黑板粉笔画）+ 多角色参考图
  const instPolaroid = buildDrawPromptInstruction(
    '基米奈和小鲸鱼在海边抢鱼干的抓拍画面被印成拍立得相片摆在阳光木桌上',
    '木桌上的复古拍立得相片实物俯拍',
    { refCount: 2, refLabels: ['基米奈', '小鲸鱼'] },
  )
  assert.match(instPolaroid, /^请创作一张全新高清图片（不要只回复文字），参考图角色对应：图1=「基米奈」、图2=「小鲸鱼」/)
  assert.match(instPolaroid, /跨媒介载体转译/)
  assert.match(instPolaroid, /参考图仅保留角色核心辨识特征/)
  assert.match(instPolaroid, /严禁被参考图原画风锁定/)

  // 2) photo（真实写实摄影）+ 参考图
  const instPhoto = buildDrawPromptInstruction(
    '基米奈在街头便利店门口买热牛奶',
    '复古35mm胶片街头抓拍写实摄影',
    { refCount: 1, refLabels: ['基米奈'] },
  )
  assert.match(instPhoto, /跨媒介转译/)
  assert.match(instPhoto, /真实世界摄影质感/)
  assert.match(instPhoto, /严禁停留在原二次元立绘画风/)

  // 3) clay_3d / bw_comic / flat_graphic / painterly + 参考图
  for (const style of [
    '手工粘土定格动画微缩模型风',
    '日系黑白网点漫画分镜稿',
    '美式复古波普丝网印刷漫画风',
    '中国传统水墨淡彩写意画',
  ]) {
    const inst = buildDrawPromptInstruction('小鲸鱼端着不锈钢大饭盆干饭', style, {
      refCount: 1,
      refLabels: ['小鲸鱼'],
    })
    assert.match(inst, /画风解耦/, `style=${style} 未注入画风解耦`)
    assert.match(inst, /不要被参考图的原绘画风锁定/, `style=${style} 缺少防锁定指令`)
  }

  // 4) 常规二次元风（anime）或未指定风格（default）+ 参考图：不强加跨媒介转译
  const instAnime = buildDrawPromptInstruction('小鲸鱼和基米奈合照', '90年代复古赛璐璐动画风', {
    refCount: 2,
    refLabels: ['小鲸鱼', '基米奈'],
  })
  assert.doesNotMatch(instAnime, /跨媒介/)
  assert.doesNotMatch(instAnime, /画风解耦/)

  // 5) 无参考图（refCount=0）+ 跨媒介风：不出现参考图解耦句
  const instNoRef = buildDrawPromptInstruction('黑板上画着一只猫', '课后教室黑板彩色粉笔画实拍', { refCount: 0 })
  assert.doesNotMatch(instNoRef, /跨媒介载体转译/)
  assert.doesNotMatch(instNoRef, /参考图仅保留/)
})

test('createDrawWebManager cancelByPredicate 只取消匹配队列任务，getStatus 暴露新字段', async () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'wx-draw-cancel-pred-'))
  try {
    let releaseActive = null
    let markStarted = null
    const started = new Promise((resolve) => { markStarted = resolve })
    const executed = []
    const cleanedUp = []
    let seq = 0
    const mgr = createDrawWebManager({
      getConfig: () => buildDrawWebConfig({ 允许画图: true }),
      outDir: tmpOut,
      maxQueueSize: 6,
      generateImpl: async ({ instruction }) => {
        seq += 1
        executed.push(instruction)
        if (instruction === 'active-wb') {
          markStarted()
          await new Promise((resolve) => { releaseActive = resolve })
        }
        return { ok: true, filePath: join(tmpOut, `mock-${seq}.png`), width: 512, height: 512, bytes: 10, method: 'canvas', elapsedMs: 1 }
      },
    })

    // 先让一个工作台任务进入 active
    const active = mgr.enqueue({
      source: 'meme_workbench', skipWechatSend: true, instruction: 'active-wb',
    })
    assert.equal(active.ok, true)
    await started

    // 再排队 2 个工作台任务 + 1 个微信群任务
    const wb1 = mgr.enqueue({
      source: 'meme_workbench', skipWechatSend: true, instruction: 'wb-1',
      onCleanup: () => cleanedUp.push('wb-1'),
    })
    const wb2 = mgr.enqueue({
      source: 'meme_workbench', skipWechatSend: true, instruction: 'wb-2',
      onCleanup: () => cleanedUp.push('wb-2'),
    })
    const chat = mgr.enqueue({
      chat: '测试群', instruction: 'chat-1',
      onCleanup: () => cleanedUp.push('chat-1'),
    })
    assert.equal(wb1.ok && wb2.ok && chat.ok, true)

    const before = mgr.getStatus()
    assert.equal(before.activeJobSource, 'meme_workbench')
    assert.equal(before.pendingWorkbenchCount, 2)
    assert.equal(before.queueLength, 3)

    // 只取消工作台排队任务，不波及正在画的 active 和微信群排队任务
    const res = mgr.cancelByPredicate((job) => job && job.source === 'meme_workbench')
    assert.deepEqual(res, { ok: true, cancelled: 2 })
    assert.deepEqual(cleanedUp.sort(), ['wb-1', 'wb-2'])

    const after = mgr.getStatus()
    assert.equal(after.activeJobSource, 'meme_workbench')
    assert.equal(after.pendingWorkbenchCount, 0)
    assert.equal(after.queueLength, 1)

    // 放行 active 后，剩余微信群任务仍正常执行
    releaseActive()
    const deadline = Date.now() + 1000
    while (executed.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.deepEqual(executed, ['active-wb', 'chat-1'])
    assert.equal(mgr.getStatus().pendingWorkbenchCount, 0)
    mgr.dispose()
  } finally {
    rmSync(tmpOut, { recursive: true, force: true })
  }
})
