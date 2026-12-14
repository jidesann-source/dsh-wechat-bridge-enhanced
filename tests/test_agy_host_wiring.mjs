// 方案 B / Wave 2：宿主接线静态验收 + 本地 MCP 桥 schema / tools 代理端到端。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createAgyMcpBridge } from '../lib/agy_acp.js'
import { normalizeToolParametersToJsonSchema } from '../lib/host.js'

const 根目录 = dirname(dirname(fileURLToPath(import.meta.url)))
const host源码 = readFileSync(join(根目录, 'lib', 'host.js'), 'utf8')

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
  assert.match(host源码, /记最近入站\(vKey, 谁 \|\| 聊天, 送入文本\)/)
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
