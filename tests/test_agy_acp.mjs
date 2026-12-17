// 方案 B / Wave 1 路 A 单测：权限白名单、本地 HTTP MCP 桥、ACP 常驻池。
//
// 不依赖真实 agy、不外网、不发微信；ACP 子进程由 node -e 内联 Mock 模拟。
// 覆盖完整握手、settings.json 硬锁、权限回调、usage、多轮复用、rotate、崩溃恢复与 dispose。

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createAgyAcpPool,
  createAgyMcpBridge,
  evaluateAgyGroupPermission,
} from '../lib/agy_acp.js'

const MOCK_ACP_SOURCE = String.raw`
const readline = require('node:readline')
const fs = require('node:fs')
const kind = process.env.MOCK_KIND === 'owner' ? 'owner' : 'group'
const logPath = process.env.MOCK_LOG || ''
function log(ev, data) {
  if (!logPath) return
  try {
    fs.appendFileSync(logPath, JSON.stringify(Object.assign({ ev: ev, pid: process.pid }, data || {})) + '\n')
  } catch (e) {}
}
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }
function reply(id, result) { send({ jsonrpc: '2.0', id: id, result: result }) }
function replyError(id, code, message) { send({ jsonrpc: '2.0', id: id, error: { code: code, message: message } }) }
let seq = 0
let currentModel = 'gemini-4-hydrogen-high'
const sessions = new Map()
const pending = new Map()
let permSeq = 0
function askPermission(sessionId, toolCall, options) {
  return new Promise(function (resolveAsk) {
    const id = 'perm-' + (++permSeq)
    pending.set(id, resolveAsk)
    send({
      jsonrpc: '2.0',
      id: id,
      method: 'session/request_permission',
      params: { sessionId: sessionId, toolCall: toolCall, options: options }
    })
  })
}
function selectedKind(result, options) {
  if (!result || !result.outcome || result.outcome.outcome !== 'selected') return 'cancelled'
  const id = result.outcome.optionId
  for (const opt of options) {
    if (opt.optionId === id) return opt.kind
  }
  return 'unknown'
}
function optionsFor() {
  return [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    { optionId: 'reject-always', name: 'Always reject', kind: 'reject_always' }
  ]
}
async function handlePrompt(msg) {
  const params = msg.params || {}
  const sessionId = params.sessionId
  const prompt = Array.isArray(params.prompt) ? params.prompt : []
  const text = prompt[0] && typeof prompt[0].text === 'string' ? prompt[0].text : ''
  log('prompt', { sessionId: sessionId, text: text, model: currentModel })
  if (text.indexOf('__HANG__') >= 0) return
  if (text.indexOf('__CRASH__') >= 0) {
    process.exit(42)
    return
  }
  const sess = sessions.get(sessionId)
  if (!sess) { replyError(msg.id, -32602, 'unknown session'); return }
  sess.turns += 1
  const decisions = []
  if (kind === 'group') {
    const opts1 = optionsFor()
    const r1 = await askPermission(sessionId, {
      name: 'run_command',
      args: { CommandLine: 'whoami' },
      kind: 'execute',
      title: 'run_command'
    }, opts1)
    decisions.push('run_command=' + selectedKind(r1, opts1))
    log('permission_result', { tool: 'run_command', decision: decisions[decisions.length - 1] })
    const opts2 = optionsFor()
    const r2 = await askPermission(sessionId, {
      name: 'call_mcp_tool',
      args: { ServerName: 'wechat', ToolName: 'wx_echo' },
      kind: 'mcp',
      title: 'call_mcp_tool'
    }, opts2)
    decisions.push('call_mcp_tool=' + selectedKind(r2, opts2))
    log('permission_result', { tool: 'call_mcp_tool', decision: decisions[decisions.length - 1] })
  } else {
    const opts = optionsFor()
    const r = await askPermission(sessionId, {
      name: 'run_command',
      args: { CommandLine: 'whoami' },
      kind: 'execute',
      title: 'run_command'
    }, opts)
    decisions.push('run_command=' + selectedKind(r, opts))
    log('permission_result', { tool: 'run_command', decision: decisions[decisions.length - 1] })
  }
  const replyText = kind + ':' + sessionId + ':turn' + sess.turns + ':' + decisions.join(';')
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: replyText } }
    }
  })
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-' + sess.turns,
        name: 'mock_tool',
        kind: 'other',
        title: 'Mock tool',
        status: 'pending'
      }
    }
  })
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: sessionId,
      update: {
        sessionUpdate: 'usage_update',
        used: 1000 * sess.turns + (kind === 'owner' ? 500 : 0),
        size: 200000,
        _meta: {
          antigravity: {
            turnUsage: { inputTokens: 100 * sess.turns, outputTokens: 20 * sess.turns }
          }
        }
      }
    }
  })
  reply(msg.id, {
    stopReason: 'end_turn',
    usage: {
      inputTokens: 100 * sess.turns,
      outputTokens: 20 * sess.turns,
      cachedReadTokens: 5 * sess.turns,
      cachedWriteTokens: 2 * sess.turns,
      thoughtTokens: 3 * sess.turns,
      totalTokens: 130 * sess.turns
    }
  })
}
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', function (line) {
  let msg
  try { msg = JSON.parse(line) } catch (e) { return }
  log('recv', { msg: msg })
  if (msg.method) {
    if (msg.id === undefined || msg.id === null) return
    if (msg.method === 'initialize') {
      reply(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] })
    } else if (msg.method === 'session/new') {
      const sid = 'sess-' + kind + '-' + (++seq)
      sessions.set(sid, { turns: 0 })
      log('session/new', { sid: sid, params: msg.params })
      reply(msg.id, {
        sessionId: sid,
        models: {
          availableModels: ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-high'],
          currentModelId: currentModel
        },
        modes: [],
        _meta: { antigravity: { tier: 'pro' } }
      })
    } else if (msg.method === 'session/set_model') {
      currentModel = msg.params.modelId
      log('set_model', { params: msg.params })
      reply(msg.id, {})
    } else if (msg.method === 'session/close') {
      sessions.delete(msg.params.sessionId)
      log('session/close', { params: msg.params })
      reply(msg.id, {})
    } else if (msg.method === 'session/prompt') {
      handlePrompt(msg).catch(function (err) {
        replyError(msg.id, -32603, String((err && err.message) || err))
      })
    } else {
      replyError(msg.id, -32601, 'Method not found')
    }
    return
  }
  const key = String(msg.id)
  const resolveAsk = pending.get(key)
  if (resolveAsk) {
    pending.delete(key)
    resolveAsk(msg.result)
  }
})
`

function readEvents(logPath) {
  if (!existsSync(logPath)) return []
  return readFileSync(logPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line) } catch { return null }
    })
    .filter(Boolean)
}

async function waitFor(cond, timeoutMs = 2000) {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > timeoutMs) return false
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  return true
}

function mockResponse() {
  return {
    statusCode: 0,
    headers: {},
    writableEnded: false,
    body: '',
    writeHead(status, headers) {
      this.statusCode = status
      Object.assign(this.headers, headers || {})
    },
    setHeader(key, value) {
      this.headers[key] = value
    },
    end(body) {
      this.body = body == null ? '' : String(body)
      this.writableEnded = true
    },
  }
}

test('evaluateAgyGroupPermission：群聊沙箱只放行 wechat MCP 与 schema 目录 read_file', () => {
  const schemaDir = join(tmpdir(), 'agy-acp-schema-test', 'antigravity-cli', 'mcp')
  const inside = join(schemaDir, 'wechat.json')
  const traversal = join(schemaDir, '..', 'secret.txt')
  const sibling = join(schemaDir, '..', 'mcp-evil', 'x.json')

  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'call_mcp_tool', args: { ServerName: 'wechat' } },
  }).allow, true)
  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'mcp_wechat_wx_echo', args: {} },
  }).allow, true)
  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'read_file', args: { Path: inside } },
  }, { mcpSchemaDir: schemaDir }).allow, true)
  if (process.platform === 'win32') {
    assert.equal(evaluateAgyGroupPermission({
      toolCall: { name: 'read_file', args: { path: inside.toUpperCase() } },
    }, { mcpSchemaDir: schemaDir }).allow, true, 'Windows 路径大小写不敏感')
  }

  const denied = [
    { toolCall: { name: 'run_command', args: { CommandLine: 'whoami' } } },
    { toolCall: { name: 'write_file', args: { Path: inside } } },
    { toolCall: { name: 'edit_file', args: { Path: inside } } },
    { toolCall: { name: 'call_mcp_tool', args: { ServerName: 'other' } } },
    { toolCall: { name: 'mcp_other_echo', args: {} } },
    { toolCall: { name: 'read_file', args: { Path: traversal } } },
    { toolCall: { name: 'read_file', args: { Path: sibling } } },
    { toolCall: { name: 'browser', args: {} } },
    { toolCall: { name: 'invoke_subagent', args: {} } },
    { toolCall: {} },
    {},
  ]
  for (const params of denied) {
    const result = evaluateAgyGroupPermission(params, {
      allowedServerName: 'wechat',
      mcpSchemaDir: schemaDir,
    })
    assert.equal(result.allow, false, `应拒绝：${JSON.stringify(params)}`)
    assert.equal(typeof result.reason, 'string')
  }

  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'read_file', args: { Path: inside } },
  }, { mcpSchemaDir: '' }).allow, false)
  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'read_file', args: { Path: schemaDir } },
  }, { mcpSchemaDir: schemaDir }).allow, false, '目录本身不算“之内”')
})

test('createAgyMcpBridge：鉴权、握手、通知、tools/list 与 tools/call', async (t) => {
  const seen = { tools: [], calls: [] }
  const bridge = createAgyMcpBridge({
    getTools: async ({ workerKind }) => {
      seen.tools.push(workerKind)
      return {
        tools: [{
          name: 'wx_echo',
          description: 'echo',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        }],
      }
    },
    callTool: async ({ name, args, acpSessionId, workerKind, signal }) => {
      seen.calls.push({ name, args, acpSessionId, workerKind, hasSignal: Boolean(signal) })
      if (name === 'boom') throw new Error('mock tool exploded')
      return `echo:${name}:${args.text || ''}`
    },
    authToken: 'secret-token',
  })

  const server = createServer((req, res) => {
    void bridge.handleHttpRequest(req, res)
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/dsh-wechat-bridge/agy/mcp`

  t.after(async () => {
    await new Promise((resolveClose) => server.close(resolveClose))
  })

  const rpc = async (body, {
    token = 'secret-token',
    worker = 'group',
    method = 'POST',
  } = {}) => {
    const headers = {}
    if (token !== null) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await fetch(`${baseUrl}?worker=${worker}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { status: response.status, text, json, headers: response.headers }
  }

  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null })).status, 401)
  assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'wrong' })).status, 401)
  assert.equal((await rpc(undefined, { method: 'GET' })).status, 405)
  assert.equal((await rpc(undefined, { method: 'DELETE' })).status, 200)

  const discover = await rpc({ jsonrpc: '2.0', id: 2, method: 'server/discover' })
  assert.equal(discover.status, 200)
  assert.equal(discover.json.error.code, -32601)

  const init = await rpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'initialize',
    params: { protocolVersion: 1 },
  })
  assert.equal(init.status, 200)
  assert.equal(init.json.result.protocolVersion, 1)
  assert.equal(init.json.result.serverInfo.name, 'dsh-wechat-bridge-mcp')
  assert.equal(init.json.result.capabilities.tools.listChanged, false)
  assert.ok(init.headers.get('mcp-session-id'), 'initialize 必须返回 mcp-session-id')

  const notified = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(notified.status, 202)
  assert.equal(notified.text, '')

  const listed = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { worker: 'owner' })
  assert.equal(listed.status, 200)
  assert.equal(listed.json.result.tools.length, 1)
  assert.equal(seen.tools.at(-1), 'owner')

  const called = await rpc({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'wx_echo',
      arguments: { text: 'hi' },
      _meta: { 'antigravity.google/conversation_id': 'acp-session-42' },
    },
  }, { worker: 'owner' })
  assert.equal(called.status, 200)
  assert.equal(called.json.result.isError, undefined)
  assert.deepEqual(called.json.result.content, [{ type: 'text', text: 'echo:wx_echo:hi' }])
  assert.deepEqual(seen.calls.at(-1), {
    name: 'wx_echo',
    args: { text: 'hi' },
    acpSessionId: 'acp-session-42',
    workerKind: 'owner',
    hasSignal: true,
  })

  const boom = await rpc({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'boom', arguments: {} },
  })
  assert.equal(boom.status, 200)
  assert.equal(boom.json.result.isError, true)
  assert.match(boom.json.result.content[0].text, /mock tool exploded/)

  // 非回环地址直接 403（mock req/res，不发真实网络请求）
  const mockReq = {
    method: 'POST',
    url: '/dsh-wechat-bridge/agy/mcp',
    headers: { authorization: 'Bearer secret-token' },
    socket: { remoteAddress: '8.8.8.8' },
  }
  const mockRes = mockResponse()
  await bridge.handleHttpRequest(mockReq, mockRes, {
    jsonrpc: '2.0',
    id: 7,
    method: 'initialize',
  })
  assert.equal(mockRes.statusCode, 403)
})

test('createAgyAcpPool：真实 HTTP MCP + Mock ACP 子进程全链路', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-acp-pool-test-'))
  const dataDir = join(root, 'data')
  const groupGemini = join(dataDir, 'agy-wechat-group-gemini')
  const ownerGemini = join(dataDir, 'agy-wechat-owner-gemini')
  mkdirSync(groupGemini, { recursive: true })
  mkdirSync(ownerGemini, { recursive: true })
  writeFileSync(join(groupGemini, 'settings.json'), JSON.stringify({
    theme: 'dark',
    useG1Credits: true,
    keepMe: 7,
  }))
  writeFileSync(join(ownerGemini, 'settings.json'), '{ invalid json')
  const extraDir = join(root, 'extra-dir')
  const ownerExtra = join(root, 'owner-extra')
  mkdirSync(extraDir, { recursive: true })
  mkdirSync(ownerExtra, { recursive: true })
  const logPath = join(root, 'mock-acp.log')

  const spawnCalls = []
  const children = []
  const exited = new Set()
  const spawnImpl = (cmd, args, options) => {
    const kind = args.includes('wx-owner') ? 'owner' : 'group'
    spawnCalls.push({ cmd, args: [...args], kind })
    const child = spawn(process.execPath, ['-e', MOCK_ACP_SOURCE], {
      ...options,
      env: { ...options.env, MOCK_KIND: kind, MOCK_LOG: logPath },
    })
    children.push(child)
    child.once('exit', () => exited.add(child))
    return child
  }

  const bridgeCalls = { tools: [], calls: [] }
  const bridge = createAgyMcpBridge({
    getTools: async ({ workerKind }) => {
      bridgeCalls.tools.push(workerKind)
      return { tools: [{ name: 'wx_echo', description: 'echo', inputSchema: { type: 'object' } }] }
    },
    callTool: async (call) => {
      bridgeCalls.calls.push(call)
      return { content: [{ type: 'text', text: 'mcp-ok' }] }
    },
    authToken: 'mcp-secret',
  })
  const httpServer = createServer((req, res) => {
    void bridge.handleHttpRequest(req, res)
  })
  await new Promise((resolveListen) => httpServer.listen(0, '127.0.0.1', resolveListen))
  const mcpPort = httpServer.address().port
  const mcpBase = `http://127.0.0.1:${mcpPort}/dsh-wechat-bridge/agy/mcp`

  const usageEvents = []
  const pool = createAgyAcpPool({
    resolveBin: () => 'C:\\fake\\agy.exe',
    getMcpUrl: () => mcpBase,
    mcpAuthToken: 'mcp-secret',
    dataDir,
    spawnImpl,
    resolvePython: () => '',
    hiddenHelperPath: '',
    logger: () => {},
    requestTimeoutMs: 2000,
    promptTimeoutMs: 4000,
    onUsageUpdate: (event) => usageEvents.push(event),
  })

  t.after(async () => {
    try { await pool.dispose() } catch {}
    await new Promise((resolveClose) => httpServer.close(resolveClose))
    await waitFor(() => children.every((child) => exited.has(child)), 2000)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  const ready = []
  const r1 = await pool.runTurn({
    chatKey: 'group:chat-1',
    workerKind: 'group',
    additionalDirectories: [extraDir],
    modelId: 'gemini-4-hydrogen-low',
    systemPromptAppend: '你是群聊助手',
    text: '你好',
    onSessionReady: (info) => ready.push(info),
  })

  assert.equal(r1.ok, true)
  assert.equal(r1.workerKind, 'group')
  assert.match(
    r1.text,
    /^group:sess-group-1:turn1:run_command=reject_once;call_mcp_tool=allow_once$/,
  )
  assert.equal(r1.turns, 1)
  assert.equal(r1.contextTokens, 1000)
  assert.equal(r1.stopReason, 'end_turn')
  assert.deepEqual(r1.usage, {
    inputTokens: 100,
    outputTokens: 20,
    cachedReadTokens: 5,
    cachedWriteTokens: 2,
    thoughtTokens: 3,
    totalTokens: 130,
  })
  assert.ok(r1.toolCalls.some((call) => (
    call.name === 'run_command' && call.status === 'rejected' && call.source === 'permission'
  )))
  assert.ok(r1.toolCalls.some((call) => (
    call.name === 'call_mcp_tool' && call.status === 'allowed' && call.source === 'permission'
  )))
  assert.ok(r1.toolCalls.some((call) => (
    call.name === 'mock_tool' && call.source === 'acp'
  )))
  assert.equal(ready.length, 1)
  assert.deepEqual(ready[0], {
    acpSessionId: r1.acpSessionId,
    workerKind: 'group',
    chatKey: 'group:chat-1',
    created: true,
  })
  assert.ok(usageEvents.some((event) => (
    event.acpSessionId === r1.acpSessionId
    && event.used === 1000
    && event.size === 200000
    && event.turnUsage.inputTokens === 100
  )))

  const groupSpawn = spawnCalls.find((call) => call.kind === 'group')
  assert.ok(groupSpawn)
  assert.deepEqual(groupSpawn.args, [
    'acp', '--stdio', '--sandbox', '--include-default-customizations=false',
    '--cli_dir_name', 'wx-group',
    '--gemini-dir', groupGemini,
  ])
  assert.equal(groupSpawn.args.includes('--dangerously-skip-permissions'), false)

  const groupSettings = JSON.parse(readFileSync(join(groupGemini, 'settings.json'), 'utf8'))
  assert.equal(groupSettings.useG1Credits, false)
  assert.equal(groupSettings.theme, 'dark')
  assert.equal(groupSettings.keepMe, 7)

  const events = readEvents(logPath)
  const groupNew = events.find((event) => event.ev === 'session/new' && event.sid === r1.acpSessionId)
  assert.ok(groupNew)
  assert.equal(groupNew.params.cwd, join(dataDir, 'agy-wechat-sandbox'))
  assert.deepEqual(groupNew.params.additionalDirectories, [extraDir])
  assert.deepEqual(groupNew.params.mcpServers, [{
    type: 'http',
    name: 'wechat',
    url: `${mcpBase}?worker=group`,
    headers: [{ name: 'Authorization', value: 'Bearer mcp-secret' }],
  }])
  assert.equal(groupNew.params._meta.antigravity.systemPrompt.append, '你是群聊助手')

  const newIndex = events.findIndex(
    (event) => event.ev === 'session/new' && event.sid === r1.acpSessionId,
  )
  const modelIndex = events.findIndex(
    (event) => event.ev === 'set_model' && event.params.sessionId === r1.acpSessionId,
  )
  const promptIndex = events.findIndex(
    (event) => event.ev === 'prompt' && event.sessionId === r1.acpSessionId && event.text === '你好',
  )
  assert.ok(newIndex >= 0 && modelIndex > newIndex && promptIndex > modelIndex)
  assert.equal(events[modelIndex].params.modelId, 'gemini-4-hydrogen-low')

  const r2 = await pool.runTurn({
    chatKey: 'group:chat-1',
    workerKind: 'group',
    additionalDirectories: [extraDir],
    modelId: 'gemini-4-hydrogen-low',
    systemPromptAppend: '你是群聊助手',
    text: '继续',
    onSessionReady: (info) => ready.push(info),
  })
  assert.equal(r2.ok, true)
  assert.equal(r2.acpSessionId, r1.acpSessionId)
  assert.equal(r2.turns, 2)
  assert.equal(r2.contextTokens, 2000)
  assert.equal(r2.usage.totalTokens, 260)
  assert.equal(ready.length, 2)
  assert.equal(ready[1].created, false)

  const meta = pool.resolveSessionMeta(r1.acpSessionId)
  assert.deepEqual(meta, {
    chatKey: 'group:chat-1',
    workerKind: 'group',
    cwd: join(dataDir, 'agy-wechat-sandbox'),
    modelId: 'gemini-4-hydrogen-low',
    turns: 2,
    contextTokens: 2000,
  })

  const rOwner = await pool.runTurn({
    chatKey: 'owner:chat-1',
    workerKind: 'owner',
    cwd: dataDir,
    additionalDirectories: [ownerExtra],
    modelId: 'gemini-4-hydrogen-low',
    text: 'owner hello',
  })
  assert.equal(rOwner.ok, true)
  assert.match(rOwner.text, /^owner:sess-owner-1:turn1:run_command=allow_once$/)
  assert.equal(rOwner.contextTokens, 1500)

  const ownerSpawn = spawnCalls.find((call) => call.kind === 'owner')
  assert.ok(ownerSpawn)
  assert.deepEqual(ownerSpawn.args, [
    'acp', '--stdio',
    '--cli_dir_name', 'wx-owner',
    '--gemini-dir', ownerGemini,
    '--dangerously-skip-permissions',
  ])
  assert.equal(ownerSpawn.args.includes('--sandbox'), false)

  const ownerSettings = JSON.parse(readFileSync(join(ownerGemini, 'settings.json'), 'utf8'))
  assert.equal(ownerSettings.useG1Credits, false)

  const ownerNew = readEvents(logPath)
    .find((event) => event.ev === 'session/new' && event.sid === rOwner.acpSessionId)
  assert.ok(ownerNew)
  assert.equal(ownerNew.params.cwd, dataDir)
  assert.deepEqual(ownerNew.params.additionalDirectories, [ownerExtra])

  const statusBeforeRotate = pool.getStatus()
  assert.equal(statusBeforeRotate.workers.group.state, 'ready')
  assert.equal(statusBeforeRotate.workers.owner.state, 'ready')
  assert.equal(statusBeforeRotate.workers.group.sessionCount, 1)
  assert.equal(statusBeforeRotate.totalTurns, 3)
  assert.equal(statusBeforeRotate.totalTokens, 520)

  const oldSid = r2.acpSessionId
  assert.equal(await pool.rotateSession('group:chat-1'), true)
  assert.equal(pool.resolveSessionMeta(oldSid), null)
  assert.ok(readEvents(logPath).some((event) => (
    event.ev === 'session/close' && event.params.sessionId === oldSid
  )))

  const r3 = await pool.runTurn({
    chatKey: 'group:chat-1',
    workerKind: 'group',
    additionalDirectories: [extraDir],
    modelId: 'gemini-4-hydrogen-low',
    systemPromptAppend: '你是群聊助手',
    text: '新一轮',
  })
  assert.equal(r3.ok, true)
  assert.notEqual(r3.acpSessionId, oldSid)
  assert.equal(r3.turns, 1)
  assert.match(r3.text, /^group:sess-group-2:turn1:/)

  const spawnCountBeforeCrash = spawnCalls.length
  const crash = await pool.runTurn({
    chatKey: 'group:chat-1',
    workerKind: 'group',
    additionalDirectories: [extraDir],
    modelId: 'gemini-4-hydrogen-low',
    systemPromptAppend: '你是群聊助手',
    text: '__CRASH__',
  })
  assert.equal(crash.ok, false)
  assert.equal(crash.fallbackToDsh, true)
  assert.equal(crash.isQuotaError, false)
  assert.equal(crash.hadToolCall, false)
  assert.equal(crash.acpSessionId, r3.acpSessionId)
  assert.ok(crash.reason.length > 0)

  const recovered = await pool.runTurn({
    chatKey: 'group:chat-1',
    workerKind: 'group',
    additionalDirectories: [extraDir],
    modelId: 'gemini-4-hydrogen-low',
    systemPromptAppend: '你是群聊助手',
    text: '恢复',
  })
  assert.equal(recovered.ok, true)
  assert.equal(spawnCalls.length, spawnCountBeforeCrash + 1)
  assert.notEqual(recovered.acpSessionId, r3.acpSessionId)
  assert.equal(recovered.turns, 1)

  await pool.dispose()
  assert.equal(await waitFor(() => children.every((child) => exited.has(child)), 2000), true)

  const statusAfterDispose = pool.getStatus()
  assert.equal(statusAfterDispose.workers.group.alive, false)
  assert.equal(statusAfterDispose.workers.owner.alive, false)
  assert.equal(statusAfterDispose.workers.group.state, 'stopped')
  assert.equal(statusAfterDispose.workers.owner.state, 'stopped')
  assert.equal(statusAfterDispose.sessions.length, 0)
  assert.equal(statusAfterDispose.totalTurns, 5)
  assert.equal(statusAfterDispose.totalTokens, 780)
})

test('evaluateAgyGroupPermission：符号链接 / junction 逃逸 schemaDir 被拒绝', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-acp-link-test-'))
  const schemaDir = join(root, 'schema')
  const outside = join(root, 'outside')
  mkdirSync(schemaDir, { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'secret.json'), '{}')
  let linked = false
  try {
    symlinkSync(outside, join(schemaDir, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    linked = true
  } catch {}
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }))

  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'read_file', args: { Path: join(schemaDir, 'nested', 'ok.json') } },
  }, { mcpSchemaDir: schemaDir }).allow, true, '不存在的普通子路径仍应放行')
  if (!linked) return
  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'read_file', args: { Path: join(schemaDir, 'escape', 'secret.json') } },
  }, { mcpSchemaDir: schemaDir }).allow, false)
  assert.equal(evaluateAgyGroupPermission({
    toolCall: { name: 'read_file', args: { Path: join(schemaDir, 'escape', 'new.json') } },
  }, { mcpSchemaDir: schemaDir }).allow, false)
})

test('createAgyAcpPool：additionalDirectories 摘要变更重建会话，超时熔断仅连续 2 次重启 Worker', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-acp-batch3-test-'))
  const dataDir = join(root, 'data')
  const groupGemini = join(dataDir, 'agy-wechat-group-gemini')
  const dirA = join(root, 'dir-a')
  const dirB = join(root, 'dir-b')
  mkdirSync(groupGemini, { recursive: true })
  mkdirSync(dirA, { recursive: true })
  mkdirSync(dirB, { recursive: true })
  const spawnCalls = []
  const children = []
  const exited = new Set()
  const spawnImpl = (cmd, args, options) => {
    spawnCalls.push({ cmd, args: [...args] })
    const child = spawn(process.execPath, ['-e', MOCK_ACP_SOURCE], {
      ...options,
      env: { ...options.env, MOCK_KIND: 'group', MOCK_LOG: '' },
    })
    children.push(child)
    child.once('exit', () => exited.add(child))
    return child
  }
  const pool = createAgyAcpPool({
    resolveBin: () => 'C:\\fake\\agy.exe',
    getMcpUrl: () => 'http://127.0.0.1:1/dsh-wechat-bridge/agy/mcp',
    mcpAuthToken: 'mcp-secret',
    dataDir,
    spawnImpl,
    resolvePython: () => '',
    hiddenHelperPath: '',
    logger: () => {},
    requestTimeoutMs: 1500,
    promptTimeoutMs: 180,
  })
  t.after(async () => {
    try { await pool.dispose() } catch {}
    await waitFor(() => children.every((child) => exited.has(child)), 2000)
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })

  const base = {
    chatKey: 'group:batch3',
    workerKind: 'group',
    modelId: 'gemini-4-hydrogen-low',
  }
  const r1 = await pool.runTurn({ ...base, additionalDirectories: [dirA], text: '第一轮' })
  assert.equal(r1.ok, true)
  const r2 = await pool.runTurn({ ...base, additionalDirectories: [dirA, dirB], text: '换了附目录' })
  assert.equal(r2.ok, true)
  assert.notEqual(r2.acpSessionId, r1.acpSessionId, 'additionalDirectories 变更必须重建会话')
  const r2b = await pool.runTurn({ ...base, additionalDirectories: [dirB, dirA], text: '顺序不同但集合相同' })
  assert.equal(r2b.ok, true)
  assert.equal(r2b.acpSessionId, r2.acpSessionId, '规范化排序后摘要一致应复用会话')

  const spawnBeforeTimeout = spawnCalls.length
  const t1 = await pool.runTurn({ ...base, additionalDirectories: [dirA, dirB], text: '__HANG__' })
  assert.equal(t1.ok, false)
  assert.match(String(t1.reason), /超时/)
  assert.equal(spawnCalls.length, spawnBeforeTimeout, '单次 ACP_TIMEOUT 不应重启 Worker')
  assert.equal(pool.getStatus().workers.group.alive, true)

  const t2 = await pool.runTurn({ ...base, additionalDirectories: [dirA, dirB], text: '__HANG__' })
  assert.equal(t2.ok, false)
  assert.equal(pool.getStatus().workers.group.alive, false, '连续 2 次超时应触发重启（停掉旧 Worker）')

  const okAfter = await pool.runTurn({ ...base, additionalDirectories: [dirA, dirB], text: '恢复成功' })
  assert.equal(okAfter.ok, true)
  assert.equal(spawnCalls.length, spawnBeforeTimeout + 1, '重启后下一轮应拉起新 Worker')

  const spawnBeforeAgain = spawnCalls.length
  const t3 = await pool.runTurn({ ...base, additionalDirectories: [dirA, dirB], text: '__HANG__' })
  assert.equal(t3.ok, false)
  assert.equal(spawnCalls.length, spawnBeforeAgain, '成功一轮清零连续超时后，单次超时不得重启')
  assert.equal(pool.getStatus().workers.group.alive, true)
})
