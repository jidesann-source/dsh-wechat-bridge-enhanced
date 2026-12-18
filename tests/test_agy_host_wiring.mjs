// 方案 B / Wave 2：宿主接线静态验收 + 本地 MCP 桥 schema / tools 代理端到端。

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// 架构拆分后静态源码 = host.js + lib/host/**/*.js（按路径排序拼接）
function 读宿主全部源码() {
  const 文件表 = [fileURLToPath(new URL('../lib/host.js', import.meta.url))]
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile() && ent.name.endsWith('.js')) 文件表.push(full)
    }
  }
  walk(fileURLToPath(new URL('../lib/host', import.meta.url)))
  文件表.sort((a, b) => a.replace(/\\/g, '/').localeCompare(b.replace(/\\/g, '/')))
  return 文件表.map((f) => readFileSync(f, 'utf8')).join('\n')
}


import { createAgyMcpBridge } from '../lib/agy_acp.js'
import { acquireKeyedSerialLock, consumeForeignMediaQuota, normalizeToolParametersToJsonSchema } from '../lib/host.js'
import {
  filterPersonProfilesByChatDomain,
  isAllowedForeignTool,
  buildBridgeProtocolPrompt,
  stripRepliedDirective,
  buildAgySystemPrompt,
  shouldInjectBridgeProtocol,
  DEFAULT_PERSONA_FALLBACK,
} from '../lib/host_logic.js'

const 根目录 = dirname(dirname(fileURLToPath(import.meta.url)))
const host源码 = 读宿主全部源码()

const 取集合块 = (源码, 名称) => {
  const m = 源码.match(new RegExp(`const ${名称} = new Set\\(\\[([\\s\\S]*?)\\]\\)`))
  return m ? m[1] : ''
}

test('host.js：重启上下文持久化 / 首轮重启衔接接线完整', () => {
  assert.match(host源码, /serializeRecentDialogs/)
  assert.match(host源码, /hydrateRecentDialogs/)
  assert.match(host源码, /buildRestartHandoff/)
  assert.match(host源码, /const 最近对话文件 = join\(目录, 'wechat-recent-dialogs\.json'\)/)
  assert.match(host源码, /const 本进程已首轮会话 = new Set\(\)/)
  assert.match(host源码, /调度落盘最近对话/)
  assert.match(host源码, /立即落盘最近对话/)
  assert.match(host源码, /const 停机衔接 = sanitizeLoneSurrogates/)
  assert.match(host源码, /startupGapContext/)
  assert.match(host源码, /missedSummary: 停机衔接/)
  assert.match(host源码, /\[反重力\] 首轮重启衔接已注入/)
  // 首轮重启衔接读取必须在记最近入站之前
  const agy块 = host源码.slice(host源码.indexOf('首轮重启衔接已注入') - 3000, host源码.indexOf('首轮重启衔接已注入') + 500)
  assert.ok(agy块.includes('本进程已首轮会话.has(vKey)'))
  assert.match(host源码, /记最近入站\(vKey, 谁 \|\| 聊天, 原文字 \|\| 送入文本\)/)
})

test('host.js：方案 B 导入、默认配置与卸载接线完整', () => {
  assert.match(host源码, /randomBytes/)
  assert.match(host源码, /resolveAgyBinary/)
  assert.match(host源码, /createAgyMcpBridge/)
  assert.match(host源码, /createAgyAcpPool/)
  assert.match(host源码, /resolvePersonaEngine/)
  assert.match(host源码, /decideAgyChatWorker/)
  assert.match(host源码, /buildAgySystemPrompt/)
  assert.match(host源码, /反重力对话超时秒:\s*120/)
  assert.match(host源码, /反重力主人附目录:\s*\[\]/)
  assert.match(host源码, /const agyMcpToken = randomBytes\(24\)\.toString\('hex'\)/)
  assert.match(host源码, /const 托管微信工具表 = new Map\(\)/)
  assert.match(host源码, /托管微信工具表\.set\(工具名, spec\)/)
  assert.match(host源码, /托管微信工具表\.delete\(工具名\)/)
  assert.match(host源码, /agyAcpContextBySid = new Map\(\)/)
  assert.match(host源码, /agyChatKeysByChat = new Map\(\)/)
  assert.match(host源码, /ctx\.effect\(\(\) => \(\) => \{ void agyAcpPool\.dispose\(\) \}/)
  assert.match(host源码, /acp:\s*agyAcpPool\.getStatus\(\)/)
})

test('host.js：MCP 路由不经过管理鉴权，工具白名单 / 代理 / batchId 闭环齐全', () => {
  const 管理写 = 取集合块(host源码, '管理写路由')
  const 管理读 = 取集合块(host源码, '管理读路由')
  assert.ok(管理写 && 管理读)
  assert.doesNotMatch(管理写, /\/agy\/mcp/)
  assert.doesNotMatch(管理读, /\/agy\/mcp/)
  assert.match(host源码, /webServer\.register\(\{[\s\S]*?auth:\s*'anonymous'/)
  assert.match(host源码, /路线\(`\$\{路由前缀\}\/agy\/mcp`/)
  assert.match(host源码, /agyMcpBridge\.handleHttpRequest\(req, res\)/)

  assert.match(host源码, /'wx_say', 'wx_meme', 'wx_sticker', 'wx_remind', 'wx_read_article'/)
  assert.match(host源码, /'bili_humanism_read', 'bili_humanism_visual', 'bili_humanism_frames'/)
  assert.match(host源码, /AGY_ALLOWED_TOOL_NAMES\.has\(工具名\)/)
  assert.match(host源码, /未授权的工具/)
  assert.match(host源码, /查找宿主B站工具\(工具名, fallbackAgent\)/)
  assert.match(host源码, /tool\.execute\(args \|\| \{\}, \{ agent: fallbackAgent, signal \}\)/)
  assert.match(host源码, /spec\.execute\(args \|\| \{\}, execCtx\)/)

  assert.match(host源码, /evaluateAgyQuota\(usageSnap/)
  assert.match(host源码, /触发保底水位回落 DSH 同人设会话/)
  assert.match(host源码, /workerKind = decideAgyChatWorker/)
  assert.match(host源码, /onSessionReady: async/)
  assert.match(host源码, /外人轮\.set\(vKey/)
  assert.match(host源码, /推反馈\(\{ type: '不回', chat: 聊天, batchId: 批号 \}\)/)
  assert.match(host源码, /continueChat: Boolean\(本轮续聊\.has\(vKey\)\)/)
  assert.match(host源码, /batchId: 发送批号/)
  assert.match(host源码, /记会话轮次\(vKey, turnRes\.turns/)
  assert.match(host源码, /记上下文用量\(vKey, usage\)/)
  assert.match(host源码, /cachedReadTokens/)
  assert.match(host源码, /await agyAcpPool\.rotateSession\(chatKey\)/)
  assert.match(host源码, /执行失败，无缝回落 DSH 同人设会话/)
  assert.match(host源码, /关闭聊天反重力会话/)
})

test('host.js：wx_draw 带参考图接线完整（短引用表 / 基础格式校验 / 临时目录清理）', () => {
  assert.match(host源码, /import \{ 准备图片 \} from '\.\.\/\.\.\/vision\.js'/)
  assert.match(host源码, /extractDrawRefHandles/)
  assert.match(host源码, /resolveAutoDrawRefHandles/)
  const drawAudit源码 = readFileSync(join(根目录, 'lib', 'draw_audit.js'), 'utf8')
  assert.match(drawAudit源码, /export function detectDrawChibiVariant/)
  assert.match(host源码, /normalizeDrawCastList/)
  assert.match(host源码, /const 客串立绘索引文件 = join\(目录, 'persona-refs', 'cast\.json'\)/)
  assert.match(host源码, /const 读客串参考图库 = /)
  assert.match(host源码, /castChars:\s*可用客串态/)
  assert.match(host源码, /参考解析\.autoAddedCast\.length/)
  assert.match(host源码, /refLabels:\s*参考标签们/)
  assert.match(host源码, /const 参考图引用表 = new Map\(\)/)
  assert.match(host源码, /const 参考图引用上限 = 400/)
  assert.match(host源码, /const 记参考图引用 = /)
  assert.match(host源码, /const 取参考图引用 = /)
  assert.match(host源码, /参考图引用表\.get\(key\) \|\| 贴纸引用表\.get\(key\)/)
  assert.match(host源码, /图引用 \$\{/)
  assert.match(host源码, /ref_images:\s*\{/)
  assert.match(host源码, /准备图片\(rawPath\)/)
  assert.match(host源码, /prepareDrawPrompt\(rawPrompt, rawStyle(?:,|\))/)
  assert.doesNotMatch(host源码, /审核画图提示词/)
  assert.match(host源码, /refImagePaths: 参考路径们/)
  assert.match(host源码, /cleanupDirs: tempDirs/)
  const drawWeb源码 = readFileSync(join(根目录, 'lib', 'draw_web.js'), 'utf8')
  assert.match(drawWeb源码, /DOM\.setFileInputFiles/)
  assert.match(drawWeb源码, /UPLOAD_FAILED/)
  assert.match(drawWeb源码, /UPLOAD_TIMEOUT/)
  assert.match(drawWeb源码, /gem-attachment-style-img/)
  assert.match(drawWeb源码, /cleanupJob\(job\)/)
})

test('host.js：wx_draw 视频生视频 / 群友每日 5 次配额 / 状态展示静态接线完整', () => {
  assert.match(host源码, /const 视频配额文件 = join\(目录, 'wechat-video-quota\.json'\)/)
  assert.match(host源码, /画图视频超时秒:\s*240/)
  assert.match(host源码, /群友每日视频上限:\s*5/)
  assert.match(host源码, /getLocalDateKey/)
  assert.match(host源码, /normalizeVideoQuotaState/)
  assert.match(host源码, /evaluateVideoQuotaGate/)
  assert.match(host源码, /consumeVideoQuota/)
  assert.match(host源码, /const 读视频配额 = /)
  assert.match(host源码, /const 写视频配额 = /)
  assert.match(host源码, /const 今日视频配额概览 = /)
  assert.match(host源码, /readJsonWithBackup\(视频配额文件\)/)
  assert.match(host源码, /atomicWriteJsonSync\(视频配额文件/)
  assert.match(host源码, /media_type:\s*\{/)
  assert.match(host源码, /enum:\s*\['image', 'video'\]/)
  assert.match(host源码, /const 媒体类型 = 自主画图 \? 'image' : \(String\(\(参数 && 参数\.media_type\)/)
  assert.match(host源码, /inFlightGuestVideos:\s*drawManager\.getStatus\(\)\.inFlightGuestVideoCount/)
  assert.match(host源码, /dailyLimit:\s*画配\.guestDailyVideoLimit/)
  assert.match(host源码, /mediaType:\s*媒体类型/)
  assert.match(host源码, /isMaster:\s*!外人/)
  assert.match(host源码, /约 1~3 分钟出视频/)
  assert.match(host源码, /已排队发视频 → /)
  assert.match(host源码, /视频配额:\s*今日视频配额概览\(\)/)

  const drawWeb源码 = readFileSync(join(根目录, 'lib', 'draw_web.js'), 'utf8')
  assert.match(drawWeb源码, /export async function generateGeminiWebMedia/)
  assert.match(drawWeb源码, /generateGeminiWebMedia\(\{[\s\S]*?mediaType: 'image' \}\)/)
  assert.match(drawWeb源码, /制作视频/)
  assert.match(drawWeb源码, /deselect-drawer-item-gem-button/)
  assert.match(drawWeb源码, /取消选择“视频”/)
  assert.match(drawWeb源码, /VIDEO_UNAVAILABLE/)
  assert.match(drawWeb源码, /VIDEO_TIMEOUT/)
  assert.match(drawWeb源码, /video_fetch/)
  assert.match(drawWeb源码, /video_download/)
  assert.match(drawWeb源码, /Browser\.setDownloadBehavior/)
  assert.match(drawWeb源码, /inFlightGuestVideoCount/)
  assert.match(drawWeb源码, /isVideo \? 'video' : 'image'/)

  const hostOps源码 = readFileSync(join(根目录, 'lib', 'host_ops.js'), 'utf8')
  assert.match(hostOps源码, /'群友每日视频上限'/)
  assert.match(hostOps源码, /'画图视频超时秒'/)

  const capabilities源码 = readFileSync(join(根目录, 'lib', 'assets', 'console', 'pages', 'capabilities.js'), 'utf8')
  assert.match(capabilities源码, /群友每日视频总上限（默认 5）/)
  assert.match(capabilities源码, /今日群友视频配额/)
  assert.match(capabilities源码, /群友每日视频上限/)
  assert.match(capabilities源码, /画图视频超时秒/)
})

test('normalizeToolParametersToJsonSchema：扁平 required 提取 + 深拷贝 + 空对象', () => {
  const 扁平 = {
    video: { type: 'string', description: '视频链接或 BV 号', required: true },
    page: { type: 'integer', description: '分 P，默认 1' },
  }
  const schema = normalizeToolParametersToJsonSchema(扁平)
  assert.deepEqual(schema, {
    type: 'object',
    properties: {
      video: { type: 'string', description: '视频链接或 BV 号' },
      page: { type: 'integer', description: '分 P，默认 1' },
    },
    required: ['video'],
    additionalProperties: false,
  })
  assert.equal(扁平.video.required, true, '不得修改宿主原始 parameters')

  const 标准 = {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  }
  const 标准副本 = normalizeToolParametersToJsonSchema(标准)
  assert.deepEqual(标准副本, 标准)
  assert.notEqual(标准副本.properties, 标准.properties, '必须深拷贝')

  const wrappedWithInnerRequired = normalizeToolParametersToJsonSchema({
    type: 'object',
    properties: {
      prompt: { type: 'string', required: true, description: '提示词' },
      style: { type: 'string', description: '画风' },
    },
    additionalProperties: false,
  })
  assert.deepEqual(wrappedWithInnerRequired, {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: '提示词' },
      style: { type: 'string', description: '画风' },
    },
    required: ['prompt'],
    additionalProperties: false,
  })

  assert.deepEqual(normalizeToolParametersToJsonSchema({}), {
    type: 'object',
    properties: {},
    additionalProperties: false,
  })
})

test('createAgyMcpBridge：5 微信 + 3 B 站工具 tools/list 与扁平 schema 的 tools/call 代理', async (t) => {
  const 调用 = []
  const 标准biliSchema = normalizeToolParametersToJsonSchema({
    video: { type: 'string', description: '视频链接或 BV 号', required: true },
    page: { type: 'integer', description: '分 P，默认 1' },
  })
  const 工具们 = [
    ...['wx_say', 'wx_meme', 'wx_sticker', 'wx_remind', 'wx_read_article'].map((name) => ({
      name,
      description: `微信工具 ${name}`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    })),
    ...['bili_humanism_visual', 'bili_humanism_frames'].map((name) => ({
      name,
      description: `B 站工具 ${name}`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    })),
    {
      name: 'bili_humanism_read',
      description: '读取 B 站视频',
      inputSchema: 标准biliSchema,
    },
  ]

  const bridge = createAgyMcpBridge({
    authToken: 'host-wiring-token',
    getTools: async ({ workerKind }) => ({ workerKind, tools: 工具们 }),
    callTool: async ({ name, args, workerKind }) => {
      调用.push({ name, args, workerKind })
      if (name === 'bili_humanism_read') {
        return { content: [{ type: 'text', text: `read:${args.video}:${args.page}` }] }
      }
      return `${name}:${workerKind}`
    },
  })

  const server = createServer((req, res) => {
    void bridge.handleHttpRequest(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
  })
  const baseUrl = `http://127.0.0.1:${server.address().port}/dsh-wechat-bridge/agy/mcp`

  const rpc = async (body, worker = 'group') => {
    const res = await fetch(`${baseUrl}?worker=${worker}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer host-wiring-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, json: text ? JSON.parse(text) : null }
  }

  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
  assert.equal(init.status, 200)
  assert.equal(init.json.result.serverInfo.name, 'dsh-wechat-bridge-mcp')

  const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.equal(listed.status, 200)
  const 名称 = listed.json.result.tools.map((x) => x.name)
  assert.deepEqual(new Set(名称), new Set([
    'wx_say', 'wx_meme', 'wx_sticker', 'wx_remind', 'wx_read_article',
    'bili_humanism_read', 'bili_humanism_visual', 'bili_humanism_frames',
  ]))
  const biliRead = listed.json.result.tools.find((x) => x.name === 'bili_humanism_read')
  assert.deepEqual(biliRead.inputSchema.required, ['video'])
  assert.equal(biliRead.inputSchema.properties.video.required, undefined)
  assert.equal(biliRead.inputSchema.additionalProperties, false)

  const called = await rpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'bili_humanism_read',
      arguments: { video: 'BV1xx411c7mD', page: 2 },
      _meta: { 'antigravity.google/conversation_id': 'acp-session-wave2' },
    },
  })
  assert.equal(called.status, 200)
  assert.deepEqual(called.json.result.content, [{ type: 'text', text: 'read:BV1xx411c7mD:2' }])
  assert.deepEqual(调用.at(-1), {
    name: 'bili_humanism_read',
    args: { video: 'BV1xx411c7mD', page: 2 },
    workerKind: 'group',
  })
})

test('host.js：批量加图 / 存量补标 / 待审池 / 删图拉黑路由与权限集合完整', () => {
  const 管理写 = 取集合块(host源码, '管理写路由')
  const 管理读 = 取集合块(host源码, '管理读路由')
  assert.ok(管理写 && 管理读)

  for (const r of [
    '/stolen-stickers/pending/approve',
    '/stolen-stickers/pending/reject',
    '/memes/import-one',
    '/memes/retag-pack',
  ]) {
    assert.ok(管理写.includes(`'${r}'`), `管理写路由缺少 ${r}`)
    assert.ok(host源码.includes('路线(`${路由前缀}' + r + '`'), `host.js 缺少路由 ${r}`)
  }
  for (const r of ['/pending-sticker-file', '/memes/pack-untagged']) {
    assert.ok(管理读.includes(`'${r}'`), `管理读路由缺少 ${r}`)
    assert.ok(host源码.includes('路线(`${路由前缀}' + r + '`'), `host.js 缺少路由 ${r}`)
  }

  assert.match(host源码, /import \{ flushVisionCacheSync \} from '\.\/vision\.js'/)
  assert.match(host源码, /偷图需审核:\s*false/)
  assert.match(host源码, /清理失效偷图条目\(读偷图库\(\), \{ blockMissing: true \}\)/)
  assert.doesNotMatch(host源码, /目标相对路径/)
  assert.match(host源码, /本地扫描全量表情图库\(\)/)
  assert.match(host源码, /解析表情本地路径\(命\.packId, 命\.path\)/)
  const workbench源码 = readFileSync(join(根目录, 'lib', 'assets', 'meme_workbench.html'), 'utf8')
  assert.match(workbench源码, /const files = Array\.from\(\(e && e\.target && e\.target\.files\) \|\| \[\]\)/)
  assert.match(host源码, /const 待审贴纸目录 = join\(目录, 'wechat-inbound', 'pending-stickers'\)/)
  assert.match(host源码, /const 临时导入目录 = join\(目录, 'wechat-inbound', 'tmp-import'\)/)
  assert.match(host源码, /buildStealAuditPrompt/)
  assert.match(host源码, /parseStealAuditResult/)
  assert.match(host源码, /isStickerBlocked\(偷库, fp\)/)
  assert.match(host源码, /addBlockedSticker\(/)
  assert.match(host源码, /upsertPendingSticker\(/)
  assert.match(host源码, /removePendingSticker\(/)
  assert.match(host源码, /pending-sticker-file[\s\S]{0,400}\^\[a-f0-9\]\{16,64\}/)
  assert.match(host源码, /isMemeEntryUntagged/)
  assert.match(host源码, /精炼贴纸元数据/)
  assert.match(host源码, /isOwnerSender:\s*键 \? !外人轮\.has\(键\) : false/)
  assert.match(host源码, /autoLaunch:\s*true/)
  assert.match(host源码, /drawManager\.ensureBrowser\(/)
  assert.match(host源码, /parsePersonaDshModel/)
  assert.match(host源码, /resolveRotateModelCandidates\(\{[\s\S]{0,400}personaModel:\s*人设模型/)
})

test('host.js / 工作台：统一去重网关接入三入口与批量导入重复提示接线完整', () => {
  const workbench源码 = readFileSync(join(根目录, 'lib', 'assets', 'meme_workbench.html'), 'utf8')
  assert.match(host源码, /const 检查表情包重复与拉黑 = async/)
  assert.match(host源码, /const 获取文件指纹 = async/)
  assert.match(host源码, /const 补齐目录视觉指纹 = async/)
  assert.match(host源码, /const 扫描指定图库条目 = /)
  assert.match(host源码, /const 视觉指纹缓存文件 = join\(目录, 'wechat-meme-vhash-cache\.json'\)/)
  assert.match(host源码, /findDuplicateCandidate\(偷库\.pending, fp\)/)
  assert.match(host源码, /findDuplicateCandidate\(目标包偷图, fp\)/)
  assert.match(host源码, /findDuplicateCandidate\(磁盘条目, fp\)/)

  const stealBlock = host源码.slice(
    host源码.indexOf('const 执行偷表情 ='),
    host源码.indexOf('const 取贴纸引用 ='),
  )
  assert.ok(stealBlock)
  assert.match(stealBlock, /检查表情包重复与拉黑\(\{/)
  assert.match(stealBlock, /checkBlocked:\s*true/)
  assert.match(stealBlock, /checkPending:\s*true/)
  assert.match(stealBlock, /checkEnabledPacks:\s*true/)
  assert.match(stealBlock, /scope === 'stolen_target'/)
  assert.match(stealBlock, /dhash:\s*指纹dhash/)
  assert.match(stealBlock, /ahash:\s*指纹ahash/)

  const importBlock = host源码.slice(
    host源码.indexOf("路线(`${路由前缀}/memes/import-one`"),
    host源码.indexOf("路线(`${路由前缀}/memes/retag-pack`"),
  )
  assert.ok(importBlock)
  assert.ok(importBlock.includes('检查表情包重复与拉黑'))
  assert.ok(importBlock.indexOf('检查表情包重复与拉黑') < importBlock.indexOf('await 看图详情('))
  assert.match(importBlock, /checkBlocked:\s*false/)
  assert.match(importBlock, /checkEnabledPacks:\s*false/)
  assert.match(importBlock, /duplicate:\s*true/)
  assert.match(importBlock, /\[图库批量导入跳过重复\]/)

  const approveBlock = host源码.slice(
    host源码.indexOf("路线(`${路由前缀}/stolen-stickers/pending/approve`"),
    host源码.indexOf("路线(`${路由前缀}/stolen-stickers/pending/reject`"),
  )
  assert.ok(approveBlock)
  assert.match(approveBlock, /检查表情包重复与拉黑\(\{/)
  assert.match(approveBlock, /checkBlocked:\s*true/)
  assert.match(approveBlock, /checkPending:\s*false/)
  assert.match(approveBlock, /checkEnabledPacks:\s*true/)
  assert.ok(approveBlock.indexOf('检查表情包重复与拉黑') < approveBlock.indexOf('偷表情进图库(tempPath'))
  assert.match(approveBlock, /removePendingSticker\(store, item\.md5\)/)
  assert.match(approveBlock, /skipped/)
  assert.match(approveBlock, /duplicates/)

  const deleteBlock = host源码.slice(
    host源码.indexOf("路线(`${路由前缀}/stolen-stickers/delete`"),
    host源码.indexOf("路线(`${路由前缀}/pending-sticker-file`"),
  )
  assert.ok(deleteBlock)
  assert.match(deleteBlock, /获取文件指纹\(/)
  assert.match(deleteBlock, /dhash:/)
  assert.match(deleteBlock, /ahash:/)

  assert.match(importBlock, /\[图库批量导入跳过重复\]/)
  assert.match(importBlock, /duplicate:\s*true/)
  assert.match(workbench源码, /apiPost\('\/memes\/import-one', \{ packId: targetPack/)
  assert.match(workbench源码, /上传完成：成功入库 \$\{okCount\}\/\$\{files\.length\} 张/)
})

test('host.js & AGENTS.md：双通道熟人画像注入、wx_profile 只读查人与 wx_say.set_nickname 接线完整', () => {
  // 1) host.js 导入与 AGY 工具白名单
  assert.match(host源码, /extractMentionedProfilesFromText/)
  assert.match(host源码, /queryPersonProfiles/)
  assert.match(host源码, /parseWxSayNicknameArg/)
  assert.match(host源码, /'wx_say', 'wx_meme', 'wx_sticker', 'wx_remind', 'wx_read_article', 'wx_draw', 'wx_profile'/)

  // 2) 入站双通道注入：通道 B 调用 extractMentionedProfilesFromText，且 if (画像) 不被 if (!主人说的 挡住
  const inboundStart = host源码.indexOf('const 改名提示 = formatRenameNotice(改名们)')
  const inboundEnd = host源码.indexOf('if (改名提示) 文案 = `${改名提示}\\n${文案}`')
  assert.ok(inboundStart > 0 && inboundEnd > inboundStart, '未定位到入站画像组装区块')
  const inboundBlock = host源码.slice(inboundStart, inboundEnd)
  assert.match(inboundBlock, /extractMentionedProfilesFromText\(原文字, 现人物表/)
  assert.match(inboundBlock, /isMasterFn:\s*是主人/)
  assert.doesNotMatch(
    inboundBlock.slice(0, inboundBlock.indexOf('const 画像 =')),
    /记人物卡\(/,
    '通道 B 绝不能对被提及未发言群友调用 记人物卡',
  )
  // 确认 `[非主人]` 与 `if (画像)` 已解耦
  const assembleBlock = inboundBlock.slice(inboundBlock.indexOf('let 文案 ='))
  assert.match(assembleBlock, /if \(!主人说的 && !是测试 && !匿名占位\) \{\s*文案 = `\[非主人\] \$\{文案\}`\s*\}/)
  assert.match(assembleBlock, /if \(!是测试\) \{\s*if \(画像\)/)

  // 3) wx_say 结构化 set_nickname 参数与 格式化外号执行注 接线
  const sayStart = host源码.indexOf("name: 'wx_say'")
  const sayEnd = host源码.indexOf("记账('工具 wx_say 挂上了')")
  assert.ok(sayStart > 0 && sayEnd > sayStart)
  const sayBlock = host源码.slice(sayStart, sayEnd)
  assert.match(sayBlock, /set_nickname:\s*\{/)
  assert.match(sayBlock, /parseWxSayNicknameArg\(参数 && 参数\.set_nickname\)/)
  assert.match(sayBlock, /应用AI外号暗记\(/)
  assert.match(sayBlock, /格式化外号执行注\(/)

  // 4) wx_profile 只读托管工具注册与跨人设分桶附注接线
  const profStart = host源码.indexOf("name: 'wx_profile'")
  const profEnd = host源码.indexOf("记账('工具 wx_profile 挂上了')")
  assert.ok(profStart > 0 && profEnd > profStart)
  const profBlock = host源码.slice(profStart, profEnd)
  assert.match(profBlock, /queryPersonProfiles\(主表, 参数 && 参数\.query/)
  assert.match(profBlock, /isMasterFn:\s*是主人/)
  assert.match(profBlock, /列出活跃记忆桶\(配置\)/)
  assert.doesNotMatch(profBlock, /写人物卡\(|master-notes/, 'wx_profile 必须是纯只读且绝不触碰主人笔记')

  // 5) 两份人设 AGENTS.md 同步（若快照目录不存在则跳过以防仓库路径差异）
  for (const rel of [['agents', 'wechat.AGENTS.md'], ['agents', 'gemini.AGENTS.md']]) {
    const p = join(根目录, ...rel)
    let md = ''
    try {
      md = readFileSync(p, 'utf8')
    } catch {}
    if (md) {
      assert.match(md, /wx_profile/)
      assert.match(md, /set_nickname/)
    }
  }
})

test('createAgyMcpBridge：wx_profile 标准 schema 暴露与只读 tools/call 代理闭环', async (t) => {
  const 规范schema = normalizeToolParametersToJsonSchema({
    query: { type: 'string', description: '可选：微信名、外号、别名或 @名' },
  })
  const 调用 = []
  const bridge = createAgyMcpBridge({
    authToken: 'wx-profile-token',
    getTools: async () => ([
      {
        name: 'wx_profile',
        description: '只读查询熟人档案',
        inputSchema: 规范schema,
      },
    ]),
    callTool: async ({ name, args, workerKind }) => {
      调用.push({ name, args, workerKind })
      return { content: [{ type: 'text', text: `熟人档案：${args.query || '*'}｜外号：林锃畅` }] }
    },
  })

  const server = createServer((req, res) => {
    void bridge.handleHttpRequest(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
  })
  const url = `http://127.0.0.1:${server.address().port}/dsh-wechat-bridge/agy/mcp?worker=group`
  const rpc = async (body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: 'Bearer wx-profile-token', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, json: await res.json() }
  }

  const listRes = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  assert.equal(listRes.status, 200)
  const prof = listRes.json.result.tools.find((x) => x.name === 'wx_profile')
  assert.ok(prof)
  assert.equal(prof.inputSchema.additionalProperties, false)
  assert.deepEqual(Object.keys(prof.inputSchema.properties), ['query'])

  const callRes = await rpc({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'wx_profile', arguments: { query: 'Dazeicang' } },
  })
  assert.equal(callRes.status, 200)
  assert.match(callRes.json.result.content[0].text, /外号：林锃畅/)
  assert.deepEqual(调用, [{ name: 'wx_profile', args: { query: 'Dazeicang' }, workerKind: 'group' }])
})

test('host.js：共享协议注入接线与 wx_draw 确定性护栏（自主画图强制 image / forceAdult 走正比）', () => {
  const protocol源码 = readFileSync(join(根目录, 'lib', 'logic', 'protocol.js'), 'utf8')
  assert.match(protocol源码, /export const BRIDGE_PROTOCOL_PROMPT = /)
  assert.match(host源码, /DEFAULT_PERSONA_FALLBACK/)
  assert.match(host源码, /shouldInjectBridgeProtocol/)
  assert.match(host源码, /const 已注入协议会话 = new Set\(\)/)
  assert.match(host源码, /const 协议注入后轮数表 = new Map\(\)/)
  assert.match(host源码, /const 上轮上下文Token表 = new Map\(\)/)
  assert.match(host源码, /\[系统微信桥运行协议\]\\n\$\{协议全文\}/)
  assert.match(host源码, /buildBridgeProtocolPrompt\(\{[\s\S]{0,280}masterDisplayName: 配置\.主人显示名 \|\| ''/)
  assert.match(host源码, /compact: compactMode/)
  assert.match(host源码, /协议判定\.inject[\s\S]{0,220}shouldInjectBridgeProtocol|shouldInjectBridgeProtocol\(\{[\s\S]{0,120}enabled: true/)
  assert.match(host源码, /\[系统内置默认聊天性格（工作区暂无 AGENTS\.md，自动启用默认性格）\]\\n\$\{DEFAULT_PERSONA_FALLBACK\}/)
  assert.match(host源码, /const 自主画图 = Boolean\(参数 && 参数\.autonomous\)/)
  assert.match(host源码, /const 媒体类型 = 自主画图 \? 'image' : \(String\(\(参数 && 参数\.media_type\)/)
  assert.match(host源码, /参考解析\.forceAdult \? 'adult' : \(显式变体 \|\| \(参考解析\.preferChibi \? 'chibi' : 'adult'\)\)/)
  assert.match(host源码, /真 @ 填 mention/)

  // 协议/基座注入必须在 投递到DSH 内部，AGY 路线不注入 DSH 协议，回落时可重新触发首轮注入
  const dshFnStart = host源码.indexOf('const 投递到DSH = async')
  const dshFnEnd = host源码.indexOf('const 投递到反重力 = async')
  assert.ok(dshFnStart > 0 && dshFnEnd > dshFnStart)
  const dshFn = host源码.slice(dshFnStart, dshFnEnd)
  assert.match(dshFn, /shouldInjectBridgeProtocol\(\{[\s\S]{0,120}enabled: true/)
  assert.match(dshFn, /\[系统微信桥运行协议\]/)
  assert.match(dshFn, /\[系统内置默认聊天性格/)
  assert.match(dshFn, /buildChineseThinkAnchor/)
  assert.match(dshFn, /selfAccountName: rt\.当前本机微信名 \|\| ''/)
  assert.doesNotMatch(dshFn, /\[系统提示：当前共用微信号对外昵称是/)
  const inboundStart = host源码.indexOf('async function 转入消息(')
  const inboundBeforeDsh = host源码.slice(inboundStart, dshFnStart)
  assert.doesNotMatch(inboundBeforeDsh, /已注入协议会话\.add\(键\)/)
  assert.doesNotMatch(inboundBeforeDsh, /已注入基座会话\.add\(键\)/)
  assert.match(inboundBeforeDsh, /画图待回执表\.get\(聊天\)/)
  // AGY system prompt 参数对齐：兜底性格 / useFallbackPersona / masterDisplayName
  assert.match(host源码, /chatBasePrompt: 配置\.内置聊天基座 !== false \? DEFAULT_PERSONA_FALLBACK : ''/)
  assert.match(host源码, /useFallbackPersona: 配置\.内置聊天基座 !== false/)
  assert.match(host源码, /masterDisplayName: 配置\.主人显示名 \|\| ''/)
})

test('协议去硬编码 / stripRepliedDirective / 单份协议 / 协议注入独立于兜底性格开关', () => {
  assert.doesNotMatch(buildBridgeProtocolPrompt(), /继德/)
  assert.match(buildBridgeProtocolPrompt({ masterDisplayName: '主人甲' }), /当前主人显示名：主人甲/)

  assert.deepEqual(stripRepliedDirective('【已回】'), { text: '', hasReplied: true })
  const mixed = stripRepliedDirective('收到[已回]马上办［已回］')
  assert.equal(mixed.hasReplied, true)
  assert.equal(mixed.text, '收到马上办')

  const prompt = buildAgySystemPrompt({
    agentsMd: '甲'.repeat(130),
    chatBasePrompt: DEFAULT_PERSONA_FALLBACK,
    useFallbackPersona: true,
    masterDisplayName: '主人甲',
  })
  assert.equal(prompt.split('[微信桥运行协议]').length - 1, 1)
  assert.match(prompt, /当前主人显示名：主人甲/)

  // 运行协议判定只认 enabled，不依赖「内置聊天基座」兜底性格开关
  assert.deepEqual(shouldInjectBridgeProtocol({ enabled: true, alreadyInjected: false }), {
    inject: true,
    reason: 'first_turn',
  })
  assert.deepEqual(shouldInjectBridgeProtocol({ enabled: false, alreadyInjected: false }), {
    inject: false,
    reason: 'disabled',
  })
})

test('host.js：AGY MCP 空 vKey Fail-Closed 与统一外人工具闸接线完整', () => {
  assert.match(host源码, /if \(!sessionCtx \|\| !sessionCtx\.vKey\) \{\s*return \{ content: \[\{ type: 'text', text: '当前会话上下文未就绪，拒绝工具调用' \}\], isError: true \}/)
  assert.doesNotMatch(host源码, /workerKind !== 'owner' && \(!rt \|\| !rt\.vKey\)/)
  assert.match(host源码, /当前会话上下文未就绪，拒绝工具调用/)
  assert.match(host源码, /const 判外人工具拦截 = /)
  assert.match(host源码, /isAllowedForeignTool\(名, 参/)
  assert.match(host源码, /查外人媒体额度\(名\)/)
  assert.match(host源码, /需外人工具闸 = !\(sessionCtx && sessionCtx\.isMaster === true\) && 配置\.外人只能聊天 !== false/)
  const forceLine = host源码.match(/const forceOutsider = ([^\n]+)/)
  assert.ok(forceLine, '缺少 forceOutsider 真实身份判定')
  const forceOutsiderOf = new Function('sessionCtx', `return ${forceLine[1]}`)
  assert.equal(forceOutsiderOf({ isMaster: true, vKey: 'v1' }), false)
  assert.equal(forceOutsiderOf({ isMaster: false, vKey: 'v1' }), true)
  assert.equal(forceOutsiderOf(null), true)
  const 外人判定 = host源码.match(
    /const 外人 = Boolean\(\(执行 && 执行\.forceOutsider\) \|\| \(键 && 外人轮\.has\(键\)\)\)/g,
  ) || []
  assert.ok(外人判定.length >= 6, `wx_say/wx_meme/wx_sticker/wx_draw/wx_remind/wx_profile 均应识别 forceOutsider，实际 ${外人判定.length}`)
})

test('AGY 群外人传 path 拦截与 30 次日限', () => {
  for (const [name, args] of [
    ['wx_say', { steal: 'C:\\Users\\JIDE\\secret.png' }],
    ['wx_meme', { path: 'C:\\Users\\JIDE\\secret.png' }],
    ['wx_sticker', { path: 'C:\\Users\\JIDE\\secret.png' }],
  ]) {
    const 判 = isAllowedForeignTool(name, args, { allowMediaRead: true, currentChat: '示例群A' })
    assert.equal(判.allowed, false, `${name} 必须拦截本地 path`)
    assert.ok(判.reason)
  }
  const state = { day: '2026-12-01', article: 0, video: 0, search: 0 }
  for (let i = 0; i < 30; i++) {
    assert.equal(consumeForeignMediaQuota(state, 'wx_read_article', '2026-12-01'), '')
  }
  const 超限 = consumeForeignMediaQuota(state, 'wx_read_article', '2026-12-01')
  assert.match(超限, /30/)
})

test('同 chatKey 两轮串行锁：前轮完整 finally 清理并 release 后才轮到后轮，不误删后轮锁链', async () => {
  const locks = new Map()
  const order = []
  const state = new Map()
  let 放行前轮
  const 前轮门 = new Promise((resolve) => { 放行前轮 = resolve })
  const runTurn = async (tag, waitFor = null) => {
    const 锁柄 = await acquireKeyedSerialLock(locks, 'group:default:示例群A')
    order.push(`${tag}:start`)
    state.set('vKey', tag)
    try {
      if (waitFor) await waitFor
    } finally {
      order.push(`${tag}:cleanup`)
      state.delete('vKey')
      锁柄.release()
      order.push(`${tag}:released`)
    }
  }
  const pA = runTurn('A', 前轮门)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(order, ['A:start'])
  const pB = runTurn('B')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(order, ['A:start'], '前轮未释放前，后轮绝不能进入 onSessionReady')
  放行前轮()
  await Promise.all([pA, pB])
  assert.deepEqual(order, ['A:start', 'A:cleanup', 'A:released', 'B:start', 'B:cleanup', 'B:released'])

  // 前轮 release 不得删除后轮登记的新锁链
  const lockA = await acquireKeyedSerialLock(locks, 'k')
  const pB2 = acquireKeyedSerialLock(locks, 'k')
  lockA.release()
  const lockB = await pB2
  assert.equal(locks.has('k'), true)
  lockB.release()
  assert.equal(locks.has('k'), false)
})

test('wx_profile 外人轮当前聊天域隔离 + 禁跨桶探测接线完整', () => {
  const profStart = host源码.indexOf("name: 'wx_profile'")
  const profEnd = host源码.indexOf("记账('工具 wx_profile 挂上了')")
  const profBlock = host源码.slice(profStart, profEnd)
  assert.ok(profStart > 0 && profEnd > profStart)
  assert.match(profBlock, /filterPersonProfilesByChatDomain\(主表, \{/)
  assert.match(profBlock, /其他桶们 = \[\]/)
  assert.match(profBlock, /forceOutsider/)

  const table = {
    wxid_a: { name: '甲', nickname: '小甲', chats: ['group1@chatroom'] },
    wxid_b: { name: '乙', chats: ['group2@chatroom'] },
    wxid_c: { name: '丙' },
    wxid_d: { name: '丁', chats: ['group1@chatroom', 'group2@chatroom'] },
    wxid_master: { name: '继德', nickname: '主人', chats: ['group2@chatroom'] },
  }
  const 过滤后 = filterPersonProfilesByChatDomain(table, {
    chat: '示例群A',
    chatId: 'group1@chatroom',
    activeKeys: ['丙'],
  })
  assert.deepEqual(Object.keys(过滤后).sort(), ['wxid_a', 'wxid_c', 'wxid_d'])
  assert.equal('wxid_b' in 过滤后, false, '别的聊天的熟人档案不得泄露给当前群外人')
})

test('批次3：出站队列跨轮询 groupId 串行锁、多段拆条独立 ID 与未确认私聊回补', () => {
  const 交付段 = host源码.slice(host源码.indexOf('const 记交付'), host源码.indexOf('const 收可发出站'))
  assert.match(交付段, /原项:\s*\{\s*\.\.\.项\s*\}/)
  assert.match(交付段, /isGroup:\s*Boolean\(项 && 项\.isGroup\)/)
  assert.match(交付段, /已回补/)

  const 收货段 = host源码.slice(host源码.indexOf('const 收可发出站'), host源码.indexOf('const 回补未确认私聊'))
  const 在途段 = host源码.slice(host源码.indexOf('const 取在途出站组'), host源码.indexOf('const 有可发出站'))
  assert.match(在途段, /for \(const rec of 交付记录\)/)
  assert.match(在途段, /现在 - 时间 > 90_000/)
  assert.match(在途段, /在途组\.set\(组, unlockAt\)/)
  assert.match(收货段, /取在途出站组\(现在\)/)
  assert.match(收货段, /已给组\.add\(组\)/)

  assert.match(host源码, /const 回补未确认私聊 = \(现在\) =>/)
  assert.match(host源码, /已过 < 120_000/)
  assert.match(host源码, /副本 = \{ \.\.\.原, 已回补: true, at: 现在 \}/)
  assert.match(host源码, /id:\s*\(i === 0 && 项\.id\) \? 项\.id : 新id\(\)/)
})

test('host.js：群聊主人走 group Worker 不降级外人，owner 缺上下文严格 Fail-Closed', () => {
  const forceLine = host源码.match(/const forceOutsider = ([^\n]+)/)
  assert.ok(forceLine)
  const forceOutsiderOf = new Function('sessionCtx', `return ${forceLine[1]}`)
  const 群聊主人上下文 = { isMaster: true, vKey: 'agy:group:default:示例群', isGroup: true }
  assert.equal(forceOutsiderOf(群聊主人上下文), false)
  assert.equal(群聊主人上下文.isMaster, true)
  assert.match(host源码, /if \(!sessionCtx \|\| !sessionCtx\.vKey\) \{\s*return \{ content: \[\{ type: 'text', text: '当前会话上下文未就绪，拒绝工具调用' \}\], isError: true \}/)
  assert.doesNotMatch(host源码, /if \(workerKind !== 'owner' && \(!rt \|\| !rt\.vKey\)\)/)
})

test('host.js：AGY 失败回落 DSH 时回滚首轮与待交接前言，且最近入站不记系统壳', () => {
  assert.match(host源码, /let 本轮首次首轮 = false/)
  assert.match(host源码, /if \(本轮首次首轮\) 本进程已首轮会话\.delete\(vKey\)/)
  assert.match(host源码, /待交接前言\.set\(vKey, \[交接, \.\.\.\(待交接前言\.get\(vKey\) \|\| \[\]\)\]\.slice\(0, 4\)\)/)
  assert.match(host源码, /记最近入站\(vKey, 谁 \|\| 聊天, 原文字 \|\| 送入文本\)/)
  assert.doesNotMatch(host源码, /记最近入站\(vKey, 谁 \|\| 聊天, 送入文本\)/)
  // 正常失败与 catch 两条回落路径都必须先回滚
  const 回落次数 = (host源码.match(/回滚交接与首轮\(\)/g) || []).length
  assert.ok(回落次数 >= 2, `正常失败与 catch 两条回落路径都应调用回滚，实际 ${回落次数}`)
})

test('OPT-2-05/06/08：/state?lite=1 轻量快照、按开关隐藏 wx_draw/wx_meme、入站 flush 不阻塞响应', () => {
  // 1) /state?lite=1：路由解析 query，概况(options) 早退只回轻量字段
  const stateStart = host源码.indexOf("路线(`${路由前缀}/state`")
  const stateEnd = host源码.indexOf('路线(`${路由前缀}/ensure-agents`', stateStart)
  assert.ok(stateStart > 0 && stateEnd > stateStart)
  const stateBlock = host源码.slice(stateStart, stateEnd)
  assert.match(stateBlock, /searchParams\.get\('lite'\) === '1'/)
  assert.match(stateBlock, /概况\(\{ lite: 轻量 \}\)/)

  const 概况Start = host源码.indexOf('const 概况 = async (options = {}) => {')
  assert.ok(概况Start > 0)
  const liteStart = host源码.indexOf('if (轻量) {', 概况Start)
  const liteEnd = host源码.indexOf('const 清单 = 会话清单()', liteStart)
  assert.ok(liteStart > 0 && liteEnd > liteStart)
  const liteBlock = host源码.slice(liteStart, liteEnd)
  assert.match(liteBlock, /ok: true,[\s\S]*版本: 插件版本,[\s\S]*配置: \{ \.\.\.配置, 令牌: 配置\.令牌 \? '（已设）' : '' \},[\s\S]*人设点名映射,/)
  assert.doesNotMatch(liteBlock, /listHostLlmCatalog/)
  assert.doesNotMatch(liteBlock, /本地扫描全量表情图库/)
  assert.doesNotMatch(liteBlock, /读人物卡\(/)
  assert.doesNotMatch(liteBlock, /工作区列表\(/)
  assert.doesNotMatch(liteBlock, /提醒列表/)
  // 完整 /state 仍保留全部字段
  assert.match(host源码, /能力体检,[\s\S]*宿主模型,[\s\S]*工作区列表: 全部工作区,[\s\S]*人物卡:/)

  // 2) 按开关动态隐藏工具：集中过滤函数 + 收集AgyMcp工具列表 / 同步群聊工具面
  assert.match(host源码, /名 === 'wx_draw' && 配置当前\.允许画图 !== true/)
  assert.match(host源码, /名 === 'wx_meme' && !表情开关\(\)/)
  assert.match(host源码, /名 === 'wx_remind' && !是主人轮 && 配置当前\.外人可用提醒 === false/)
  const collectStart = host源码.indexOf('const 收集AgyMcp工具列表 = () => {')
  const collectEnd = host源码.indexOf('const 渲染工具结果文本', collectStart)
  assert.ok(collectStart > 0 && collectEnd > collectStart)
  assert.match(host源码.slice(collectStart, collectEnd), /工具按开关隐藏\(名, 配置当前, true\)/)
  const syncStart = host源码.indexOf('const 同步群聊工具面 = (')
  const syncEnd = host源码.indexOf('const 挂工具闸 = (', syncStart)
  assert.ok(syncStart > 0 && syncEnd > syncStart)
  const syncBlock = host源码.slice(syncStart, syncEnd)
  assert.match(syncBlock, /工具按开关隐藏\(名, 配置当前, 是主人轮\)/)
  assert.match(syncBlock, /名单有变化|需要刷新/)
  // /save 清一次已锁群聊精简名单 + 能力体检缓存
  const saveStart = host源码.indexOf("路线(`${路由前缀}/save`")
  const saveEnd = host源码.indexOf("路线(`${路由前缀}/test-send`", saveStart)
  const saveBlock = host源码.slice(saveStart, saveEnd)
  assert.match(saveBlock, /群聊精简名单\.clear\(\)/)
  assert.match(saveBlock, /清能力体检B站缓存\(\)/)

  // 3) 入站 flush 改为后台异步，不阻塞 /receive 响应
  assert.match(host源码, /void Promise\.resolve\(ctx\.sessions\.flush\(agent\.session\)\)\.catch\(\(\) => \{\}\)/)
  assert.doesNotMatch(host源码, /await ctx\.sessions\.flush\(agent\.session\)/)
  // 入站热路径先做正则快检，未命中不调用 ctx.tools.view(agent)
  assert.match(host源码, /const 需要媒体提示 = \/\^https\?:\/\/\|b23\\\.tv\|bili2233\\\.cn\|BV\[0-9A-Za-z\]\{10\}\\|\\bav\\d\{1,12\}\\b\/i\.test\(文字\)/)
  assert.match(host源码, /if \(需要媒体提示\) \{/)
})

test('P2 ND-06/07/08/09/11/12/13/14：宿主侧修复回归守卫', () => {
  const outboxSrc = readFileSync(join(根目录, 'lib/host/outbox_queue.js'), 'utf8')
  const httpSrc = readFileSync(join(根目录, 'lib/host/http_routes.js'), 'utf8')
  const lifecycleSrc = readFileSync(join(根目录, 'lib/host/session_lifecycle.js'), 'utf8')
  const runtimeSrc = readFileSync(join(根目录, 'lib/host/runtime.js'), 'utf8')
  const agySrc = readFileSync(join(根目录, 'lib/agy_runner.js'), 'utf8')
  const drawSrc = readFileSync(join(根目录, 'lib/host/draw_service.js'), 'utf8')
  const remindSvcSrc = readFileSync(join(根目录, 'lib/host/reminders_service.js'), 'utf8')
  const remindLogicSrc = readFileSync(join(根目录, 'lib/logic/remind.js'), 'utf8')
  const agyIntSrc = readFileSync(join(根目录, 'lib/host/agy_integration.js'), 'utf8')

  // ND-06：长轮询只绑定 res.close（结合 !res.writableEnded），避免 req 流读完提前作废
  assert.doesNotMatch(outboxSrc, /res\.req\?\.once\?\.\('close'/)
  assert.match(outboxSrc, /res\.once\?\.\('close', \(\) => \{\s*if \(!res\.writableEnded\) 作废\(\)/)
  assert.match(outboxSrc, /const 裁剪出站队列 = \(上限 = 50\) =>/)
  assert.doesNotMatch(outboxSrc, /环形\(outbox, 50\)/)
  assert.doesNotMatch(httpSrc, /环形\(outbox, 50\)/)
  assert.match(httpSrc, /const 回 = \(res, o\) => \{[\s\S]*?return !res\.destroyed[\s\S]*?return false/)
  assert.match(outboxSrc, /写成功 = 回\(res, \{ ok: true, 条数: 给\.length, 消息: 给, 反馈 \}\) !== false/)
  assert.match(httpSrc, /裁剪出站队列\(50\)/)

  // ND-07：工具闸卸载 Map + 单根 effect，cleanupSessionRuntime 主动调用 off
  assert.match(lifecycleSrc, /const 工具闸卸载Map = new Map\(\)/)
  assert.match(lifecycleSrc, /工具闸卸载Map\.set\(键, off\)/)
  assert.doesNotMatch(lifecycleSrc, /挂了工具闸\.delete\(键\)/)
  assert.doesNotMatch(lifecycleSrc, /`wechat-bridge: 工具闸 \$\{键\}`/)
  assert.match(runtimeSrc, /rt\.工具闸卸载Map/)
  assert.match(runtimeSrc, /卸载工具闸/)

  // ND-08：agy_runner 统一 Python 解析顺序并传 cfg.解释器；draw_service 补 venv + 单飞 + 实时读副屏常驻
  assert.match(agySrc, /export function resolveUsagePython\(customPython = ''\)/)
  assert.match(agySrc, /wechat-bridge-venv/)
  assert.match(agySrc, /wechat-bridge-runtime/)
  assert.match(agySrc, /customPython/)
  assert.match(agySrc, /resolveUsagePython\(python\)/)
  assert.match(agySrc, /python: \(cfg && cfg\.解释器\) \|\| ''/)
  assert.match(drawSrc, /venvPython/)
  assert.match(drawSrc, /单飞/)
  assert.match(drawSrc, /读配置\(\)\.副屏常驻 !== false/)

  // ND-09：桥接探活改 exitCode/signalCode；提醒 queued 状态与 ack/失败/超期/挤出联动
  assert.match(remindSvcSrc, /Boolean\(rt\.桥进程 && rt\.桥进程\.exitCode === null && rt\.桥进程\.signalCode === null\)/)
  assert.doesNotMatch(remindSvcSrc, /!rt\.桥进程\.killed/)
  assert.match(remindSvcSrc, /target\.status = 'queued'/)
  assert.match(remindSvcSrc, /reminderId: item\.id/)
  assert.match(remindLogicSrc, /\['pending', 'queued', 'sent', 'cancelled', 'expired', 'failed'\]/)
  assert.match(remindLogicSrc, /outboxId: String\(item\.outboxId/)
  assert.match(httpSrc, /status: 成 \? 'sent' : 'failed'/)
  assert.match(outboxSrc, /标记出站项提醒失败\(挤出项们, 'outbox_evict'\)/)
  assert.match(outboxSrc, /标记出站项提醒失败\(dropped, 'outbox_expire', 现在\)/)

  // ND-10 / ND-11：卸载同步 flush 用量与看图缓存
  assert.match(runtimeSrc, /export function flushUsageSync\(\)/)
  assert.match(runtimeSrc, /readJsonWithBackup\(用量文件\)/)
  assert.match(runtimeSrc, /atomicWriteJsonSync\(用量文件, 用量缓存, \{ spaces: 2, backup: true \}\)/)
  assert.match(host源码, /try \{ flushUsageSync\(\) \} catch \{\}/)
  assert.match(host源码, /try \{ flushVisionCacheSync\(\) \} catch \{\}/)

  // ND-12：工具文件与 host.js 顶部精简导入，无重复 vision.js 导入
  assert.match(host源码, /import \{ flushVisionCacheSync \} from '\.\/vision\.js'/)
  for (const name of readdirSync(join(根目录, 'lib/host/tools')).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(join(根目录, 'lib/host/tools', name), 'utf8')
    const visionImports = src.match(/from '\.\.\/\.\.\/vision\.js'/g) || []
    assert.ok(visionImports.length <= 1, `${name} 仍重复导入 vision.js`)
    assert.doesNotMatch(src, /from 'node:sqlite'/, `${name} 顶部仍残留未用 sqlite 导入`)
  }

  // ND-13：MCP callTool 不再遮蔽外层宿主 rt
  assert.doesNotMatch(agyIntSrc, /let rt = agyAcpContextBySid\.get/)
  assert.match(agyIntSrc, /let sessionCtx = agyAcpContextBySid\.get/)

  // ND-14：概况() 同请求复用配置/提醒/人物卡快照，表情图库改为后台单飞缓存
  const 概况Start = httpSrc.indexOf('const 概况 = async (options = {}) => {')
  const 概况End = httpSrc.indexOf('// —— 桥接用 ——', 概况Start)
  const 概况段 = httpSrc.slice(概况Start, 概况End)
  assert.ok(概况Start > 0 && 概况End > 概况Start)
  assert.equal((概况段.match(/读配置\(\)/g) || []).length, 1, '概况() 同一请求只应读一次配置')
  assert.equal((概况段.match(/读提醒表\(/g) || []).length, 1, '概况() 同一请求只应读一次提醒表')
  assert.equal((概况段.match(/读人物卡\(/g) || []).length, 1, '概况() 人物卡应按桶复用同请求快照')
  assert.match(httpSrc, /const 取表情图库列表 = async \(\) =>/)
  assert.match(httpSrc, /触发表情图库后台扫描/)
  assert.doesNotMatch(httpSrc, /本地扫描全量表情图库\(\)\.packs/)
  assert.doesNotMatch(httpSrc, /表情图库列表: rt\.已知表情图库列表\.length \?/)
})
