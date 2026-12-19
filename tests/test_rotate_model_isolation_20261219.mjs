// 2026-12-19 轮换/切人设单会话写模型隔离回归：禁止通过 sc.selectModel 污染 DSH 全局默认模型。
//   node --test tests/test_rotate_model_isolation_20261219.mjs
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const 临时家 = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rotate-iso-20261219-'))
process.env.DSH_HOME = 临时家
process.env.DSH_WECHAT_BRIDGE_HOST_LOG_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_LOG_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_HOST_EVENTS_FILE = 'off'
process.env.DSH_WECHAT_BRIDGE_PY_EVENTS_FILE = 'off'

const { createHostRuntime } = await import('../lib/host/runtime.js')
const { createSessionLifecycle } = await import('../lib/host/session_lifecycle.js')

const 清理表 = []
after(() => {
  for (const fn of 清理表) { try { fn() } catch {} }
  try { fs.rmSync(临时家, { recursive: true, force: true }) } catch {}
})

function 建轮换环境({
  defaultModel = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
  personaDshModel = 'google::gemini-3.5-flash-lite',
  resolveCallConfigImpl = async () => ({ ok: true }),
  exposeAgentModelSelect = true,
  lazyAgentOnCreate = false,
  brokenSelectNoop = false,
} = {}) {
  let 全局默认 = defaultModel ? { ...defaultModel } : null
  const saveSelectionCalls = []
  const scSelectModelCalls = []
  const resolveCalls = []
  const flushCalls = []
  const deletedIds = []
  const agents = new Map()
  const workspaces = [
    { id: 'ws-p1', title: 'wechat-p1', sessionIds: ['session-old-p1'] },
    { id: 'ws-p2', title: 'wechat-p2', sessionIds: ['session-old-p2'] },
  ]
  let 配置 = {
    绑定: [{ 聊天: '主人', 会话: 'session-old-p1' }],
    默认会话: 'session-old-p1',
    人设列表: [
      { id: 'p1', name: '小鲸鱼', workspaceId: 'ws-p1', engine: 'dsh', dshModel: '' },
      { id: 'p2', name: '基米奈', workspaceId: 'ws-p2', engine: 'dsh', dshModel: personaDshModel },
    ],
    轮换携带条数: 0,
  }
  const 造Agent = (sid, initModel = null) => {
    let cur = initModel ? { ...initModel } : null
    const selectCalls = []
    const agent = {
      session: { id: sid },
      options: {},
      selectCalls,
      model: exposeAgentModelSelect
        ? {
            current: () => (cur ? { ...cur } : null),
            select: (sel) => {
              selectCalls.push({ ...sel })
              if (!brokenSelectNoop) cur = { ...sel }
            },
          }
        : { current: () => (cur ? { ...cur } : null) },
    }
    return agent
  }
  agents.set('session-old-p1', 造Agent('session-old-p1', defaultModel))
  let seq = 0
  const pendingLazy = new Map()
  const services = {
    workspaceRegistry: { list: () => workspaces },
    sessions: {
      list: () => [],
      flush: async (s) => { flushCalls.push(s && s.id) },
    },
    sessionTitle: { get: () => ({ title: '' }) },
    agentDefaultModel: {
      currentSelection: () => (全局默认 ? { ...全局默认 } : null),
      saveSelection: async (sel) => {
        saveSelectionCalls.push({ ...sel })
        全局默认 = { ...sel }
      },
    },
    llm: {
      resolveCallConfig: async (sel) => {
        resolveCalls.push({ ...sel })
        return await resolveCallConfigImpl(sel)
      },
    },
    sessionController: {
      create: async ({ workspaceId }) => {
        seq += 1
        const sid = `session-new-${seq}`
        const ws = workspaces.find((w) => w.id === workspaceId)
        if (ws) ws.sessionIds.push(sid)
        const ag = 造Agent(sid, 全局默认)
        if (lazyAgentOnCreate) pendingLazy.set(sid, ag)
        else agents.set(sid, ag)
        return { sessionId: sid }
      },
      rename: async () => {},
      selectModel: async (req) => {
        scSelectModelCalls.push({ ...req })
        const ag = agents.get(req.sessionId)
        if (ag && ag.model && typeof ag.model.select === 'function') {
          ag.model.select({ provider: req.provider, model: req.model, ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}) })
        }
        // 模拟真实 DSH SessionCommandController.selectModel 顺手覆盖全局默认的副作用
        void services.agentDefaultModel.saveSelection({
          provider: req.provider,
          model: req.model,
          ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}),
        })
      },
      delete: async (sid) => { deletedIds.push(sid); agents.delete(sid) },
    },
  }
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) {
      try {
        const d = fn()
        if (typeof d === 'function') 清理表.push(d)
      } catch {}
      return () => {}
    },
    get: (name) => services[name],
    ...services,
    agents: {
      get: (id) => agents.get(id),
      resume: async ({ resumeSessionId }) => {
        if (pendingLazy.has(resumeSessionId)) {
          agents.set(resumeSessionId, pendingLazy.get(resumeSessionId))
          pendingLazy.delete(resumeSessionId)
        }
      },
    },
  }
  const rt = createHostRuntime(ctx)
  rt.读配置 = () => ({ ...配置, 绑定: 配置.绑定.map((x) => ({ ...x })), 人设列表: 配置.人设列表.map((x) => ({ ...x })) })
  rt.写配置 = (新) => { 配置 = 新; return true }
  rt.关闭聊天反重力会话 = () => {}
  rt.猜群聊 = () => false
  createSessionLifecycle(rt)
  return {
    rt, agents, saveSelectionCalls, scSelectModelCalls, resolveCalls, flushCalls, deletedIds,
    getGlobalDefault: () => 全局默认,
    getConfig: () => 配置,
  }
}

test('主路径：切人设写入 P2 专属模型只调 agent.model.select，零调用 sc.selectModel 且不污染全局默认', async () => {
  const env = 建轮换环境()
  const r = await env.rt.执行切换人设({ personaId: 'p2', scope: 'current', chat: '主人', 触发源: '测试' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(env.scSelectModelCalls.length, 0, '主路径不得调用 sc.selectModel')
  assert.equal(env.saveSelectionCalls.length, 0, '主路径不得触发 agentDefaultModel.saveSelection')
  assert.deepEqual(env.getGlobalDefault(), { provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
  assert.deepEqual(env.resolveCalls, [{ provider: 'google', model: 'gemini-3.5-flash-lite' }])
  const 新agent = env.agents.get(r.sessionId)
  assert.deepEqual(新agent.model.current(), { provider: 'google', model: 'gemini-3.5-flash-lite' })
  assert.deepEqual(env.flushCalls, [r.sessionId])
  assert.deepEqual(env.rt.会话模型记录.get(r.sessionId.replace(/^session-/, '')), { provider: 'google', model: 'gemini-3.5-flash-lite' })
})

test('候选回退：P2 专属模型 resolveCallConfig 失败时自动回退下一候选，仍不污染全局默认', async () => {
  const env = 建轮换环境({
    resolveCallConfigImpl: async (sel) => {
      if (sel.provider === 'google') throw new Error('provider google unavailable')
      return { ok: true }
    },
  })
  const r = await env.rt.执行切换人设({ personaId: 'p2', scope: 'current', chat: '主人', 触发源: '测试' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(env.scSelectModelCalls.length, 0)
  assert.equal(env.saveSelectionCalls.length, 0)
  assert.equal(env.resolveCalls.length, 2)
  assert.deepEqual(env.agents.get(r.sessionId).model.current(), { provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
})

test('全候选失败：全部校验抛错时回滚新会话且不切绑', async () => {
  const env = 建轮换环境({
    resolveCallConfigImpl: async () => { throw new Error('all models down') },
  })
  const r = await env.rt.执行切换人设({ personaId: 'p2', scope: 'current', chat: '主人', 触发源: '测试' })
  assert.equal(r.ok, false)
  assert.equal(env.deletedIds.length, 1, '全候选失败必须删除新会话回滚')
  assert.equal(env.getConfig().绑定[0].会话, 'session-old-p1', '绑定必须保持旧会话')
  assert.equal(env.scSelectModelCalls.length, 0)
})

test('懒加载 Agent：create 后首次 get 为空时自动 resume 唤起并走纯单会话写模型', async () => {
  const env = 建轮换环境({ lazyAgentOnCreate: true })
  const r = await env.rt.执行切换人设({ personaId: 'p2', scope: 'current', chat: '主人', 触发源: '测试' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(env.scSelectModelCalls.length, 0)
  assert.equal(env.saveSelectionCalls.length, 0)
  assert.deepEqual(env.agents.get(r.sessionId).model.current(), { provider: 'google', model: 'gemini-3.5-flash-lite' })
})

test('静默未生效防护：agent.model.select 无效果时拒绝假成功并自动试下一候选', async () => {
  const env = 建轮换环境({
    defaultModel: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
    personaDshModel: 'google::gemini-3.5-flash-lite',
    brokenSelectNoop: true,
  })
  const r = await env.rt.执行切换人设({ personaId: 'p2', scope: 'current', chat: '主人', 触发源: '测试' })
  assert.equal(r.ok, true)
  assert.equal(env.agents.get(r.sessionId).selectCalls.length, 2)
  assert.deepEqual(env.agents.get(r.sessionId).model.current(), { provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
})

test('兼容兜底：宿主未暴露 agent.model.select 时回退 sc.selectModel 并还原被污染的全局默认', async () => {
  const env = 建轮换环境({ exposeAgentModelSelect: false })
  const r = await env.rt.执行切换人设({ personaId: 'p2', scope: 'current', chat: '主人', 触发源: '测试' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(env.scSelectModelCalls.length, 1)
  await Promise.resolve()
  assert.equal(env.saveSelectionCalls.length, 2, '第 1 次来自 sc.selectModel 副作用，第 2 次为自动还原')
  assert.deepEqual(env.getGlobalDefault(), { provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
})
