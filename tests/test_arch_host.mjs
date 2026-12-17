// 架构守卫：host.js 拆入 lib/host/** 后必须保持 <500 行入口、导出 100% 完整、
// rt.cleanupSessionRuntime 集中清理、F4-03 兜底补发唯一实现、UTF-8 无 BOM + 纯 LF。
//   node --test tests/test_arch_host.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST_JS = path.join(ROOT, 'lib', 'host.js')
const HOST_DIR = path.join(ROOT, 'lib', 'host')
const TOOLS_DIR = path.join(HOST_DIR, 'tools')

function listJs(dir) {
  const out = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...listJs(full))
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full)
  }
  return out.sort((a, b) => a.replace(/\\/g, '/').localeCompare(b.replace(/\\/g, '/')))
}

const allHostJs = listJs(HOST_DIR)
const combinedHostSource = [fs.readFileSync(HOST_JS, 'utf8'), ...allHostJs.map((f) => fs.readFileSync(f, 'utf8'))].join('\n')

test('lib/host.js：收敛为 <500 行入口且全部导出符号/类型完整', async () => {
  const src = fs.readFileSync(HOST_JS, 'utf8')
  assert.ok(src.split('\n').length < 500, `lib/host.js 行数应 <500，实际 ${src.split('\n').length}`)
  for (const line of [
    "export const name = 'wechat-bridge'",
    "export const inject = ['agents', 'sessions', 'sessionTitle', 'webServer', 'workspaceRegistry', 'timer', 'tools']",
    'export function apply(ctx)',
    'export { normalizeToolParametersToJsonSchema, acquireKeyedSerialLock, consumeForeignMediaQuota }',
  ]) {
    assert.ok(src.includes(line), `lib/host.js 缺少导出接线: ${line}`)
  }
  const mod = await import(pathToFileURL(HOST_JS).href)
  const expected = {
    name: 'string',
    inject: 'object',
    apply: 'function',
    normalizeToolParametersToJsonSchema: 'function',
    acquireKeyedSerialLock: 'function',
    consumeForeignMediaQuota: 'function',
  }
  for (const [name, type] of Object.entries(expected)) {
    assert.equal(typeof mod[name], type, `host.js 导出 ${name} 类型异常`)
  }
  assert.equal(mod.name, 'wechat-bridge')
  assert.ok(Array.isArray(mod.inject) && mod.inject.includes('webServer') && mod.inject.includes('tools'))
})

test('lib/host/**：模块家族文件齐全且无跨运行态单例直接 import', () => {
  const required = [
    'constants.js', 'runtime.js', 'meme_store.js', 'outbox_queue.js', 'draw_service.js',
    'profile_memory.js', 'session_lifecycle.js', 'agy_integration.js', 'inbound_outbound.js',
    'python_bridge_proc.js', 'reminders_service.js', 'http_routes.js',
    'tools/index.js', 'tools/wx_say.js', 'tools/wx_meme_sticker.js', 'tools/wx_draw.js',
    'tools/wx_read_article.js', 'tools/wx_remind.js', 'tools/wx_profile.js', 'tools/wx_admin.js',
  ]
  for (const rel of required) {
    const full = path.join(HOST_DIR, rel)
    assert.ok(fs.existsSync(full), `缺少模块 ${rel}`)
    assert.ok(fs.statSync(full).size > 200, `模块 ${rel} 内容过少`)
  }
  for (const file of allHostJs) {
    const rel = path.relative(HOST_DIR, file).replace(/\\/g, '/')
    const src = fs.readFileSync(file, 'utf8')
    if (!rel.startsWith('tools/')) {
      for (const m of src.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)) {
        assert.equal(m[1], './constants.js', `${rel} 不应直接 import 其他运行态模块: ${m[1]}`)
      }
    } else if (rel !== 'tools/index.js') {
      for (const m of src.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)) {
        assert.fail(`${rel} 不应直接 import 其他工具模块: ${m[1]}`)
      }
    }
  }
})

test('F4-01：rt.cleanupSessionRuntime 集中覆盖核心 per-session 状态清理', async () => {
  const runtimeSrc = fs.readFileSync(path.join(HOST_DIR, 'runtime.js'), 'utf8')
  const runtimeMod = await import(pathToFileURL(path.join(HOST_DIR, 'runtime.js')).href)
  assert.equal(typeof runtimeMod.createHostRuntime, 'function', 'runtime.js 必须导出 createHostRuntime(ctx)')
  assert.match(runtimeSrc, /rt\.cleanupSessionRuntime\s*=/)
  for (const key of [
    '上一轮们', '当前说话人', '当前原话', '测试轮', '主动搭话轮', '已发轮', '轮来源',
    '唤醒时间', '回给表', '回批表', '工具已发', '本轮已发图', '本轮续聊', '本轮只图',
    '本轮出站组', '外人轮', '挂了工具闸', '会话活跃群友', '画像注入记录', '会话入站计数',
    '膨胀已提示', '会话最近对话', '本进程已首轮会话', '待交接前言', '会话模型记录',
    '已注入基座会话', '已注入协议会话', '协议注入后轮数表', '上轮上下文Token表',
    '已提示贴纸会话', '已锚定中文思考会话', '已锚定账号名会话', '群聊精简名单',
  ]) {
    assert.ok(runtimeSrc.includes(key), `cleanupSessionRuntime 未覆盖会话状态: ${key}`)
  }
  const lifecycleSrc = fs.readFileSync(path.join(HOST_DIR, 'session_lifecycle.js'), 'utf8')
  assert.match(lifecycleSrc, /rt\.cleanupSessionRuntime\(键\)/, '执行轮换会话核心必须调用 rt.cleanupSessionRuntime(键)')
  const memeSrc = fs.readFileSync(path.join(HOST_DIR, 'meme_store.js'), 'utf8')
  assert.match(memeSrc, /rt\.清理过期临时静音\(\)/, '临时静音必须并入每小时定时清理')
  assert.match(memeSrc, /rt\.清理过期画图表\(\)/, '画图待哄/待回执表必须并入每小时定时清理')
})

test('F4-03：兜底补发工具无图表情唯一实现，两处收尾共享同一入口', () => {
  const inboundSrc = fs.readFileSync(path.join(HOST_DIR, 'inbound_outbound.js'), 'utf8')
  const agySrc = fs.readFileSync(path.join(HOST_DIR, 'agy_integration.js'), 'utf8')
  assert.match(inboundSrc, /function 兜底补发工具无图表情\(/)
  assert.match(inboundSrc, /rt\.兜底补发工具无图表情 = 兜底补发工具无图表情/)
  assert.match(agySrc, /兜底补发工具无图表情\(\{/)
  const occurrences = combinedHostSource.split('extractFallbackMemeFromReply(出口贴.文本)').length - 1
  assert.equal(occurrences, 1, `兜底补发逻辑应只保留 1 份实现，实际 ${occurrences}`)
  const totalLog = combinedHostSource.split('wx_say 无图但正文兜底命中表情：总开关关着，不发').length - 1
  assert.equal(totalLog, 1, `兜底补发分支不应重复，实际 ${totalLog}`)
})

test('lib/host/**/*.js：全部 UTF-8 无 BOM + 纯 LF 且 node --check 语法通过', () => {
  const files = [HOST_JS, ...allHostJs]
  for (const file of files) {
    const buf = fs.readFileSync(file)
    assert.ok(!(buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF), `${file} 含 UTF-8 BOM`)
    assert.ok(!buf.includes(13), `${file} 含 CR（必须纯 LF）`)
    const text = buf.toString('utf8')
    assert.ok(text.length > 0, `${file} 为空`)
    const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    assert.equal(check.status, 0, `node --check 失败: ${path.relative(ROOT, file)}\n${check.stderr || ''}`)
  }
})

test('lib/host/**：禁止对象服务使用函数包裹代理，且 apply(ctx) 运行时冒烟通过', () => {
  for (const objName of ['drawManager', 'agyAcpPool', 'agyMcpBridge', '反重力运行器']) {
    assert.equal(
      combinedHostSource.includes(`(...__a) => rt.${objName}(`),
      false,
      `禁止把对象 ${objName} 包装成函数调用代理，请改用 lazyProxy`,
    )
  }
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-smoke-'))
  try {
    const script = `
      import { pathToFileURL } from 'node:url';
      const { apply } = await import(${JSON.stringify(pathToFileURL(HOST_JS).href)});
      const routes = new Map();
      const disposers = [];
      const registeredTools = [];
      const mockCtx = {
        logger: { info() {}, warn() {}, error() {} },
        effect(fn) { try { const d = fn(); if (typeof d === 'function') disposers.push(d); } catch {} return () => {}; },
        on() { return () => {}; },
        agents: { list() { return []; }, resume: async () => null },
        sessions: { list() { return []; }, flush: async () => {} },
        sessionTitle: { get() { return ''; } },
        workspaceRegistry: { list() { return []; } },
        timer: { setInterval() { return () => {}; } },
        tools: {
          register(spec) { registeredTools.push(spec.name); return () => {}; },
          list() { return []; },
          view() { return []; },
        },
        webServer: {
          getOrigin() { return 'http://127.0.0.1:0'; },
          register(opts) { routes.set(opts.path, opts.handler); return () => {}; },
        },
      };
      const api = apply(mockCtx);
      const callState = async (url) => {
        let body = null;
        const res = {
          statusCode: 200,
          headersSent: false,
          setHeader() {},
          end(txt) { body = JSON.parse(String(txt || '{}')); this.headersSent = true; },
        };
        const req = {
          url,
          method: 'GET',
          headers: {},
          socket: { remoteAddress: '127.0.0.1' },
          async *[Symbol.asyncIterator]() {},
        };
        await routes.get('/dsh-wechat-bridge/state')(req, res);
        return body;
      };
      const lite = await callState('/dsh-wechat-bridge/state?lite=1');
      const full = await callState('/dsh-wechat-bridge/state');
      for (const d of disposers) { try { d(); } catch {} }
      console.log(JSON.stringify({
        okLite: Boolean(lite && lite.ok && lite.配置),
        okFull: Boolean(full && full.ok && full.画图 && full.反重力 && full.反重力.acp),
        toolCount: registeredTools.length,
        hasApi: Boolean(api && typeof api.概况 === 'function'),
      }));
    `
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, DSH_HOME: tmpHome },
      encoding: 'utf8',
    })
    assert.equal(run.status, 0, `apply(mockCtx) 运行时冒烟失败:\n${run.stderr || run.stdout}`)
    const out = JSON.parse(String(run.stdout || '').trim().split(/\r?\n/).pop() || '{}')
    assert.equal(out.okLite, true, '/state?lite=1 返回异常')
    assert.equal(out.okFull, true, '/state 返回异常（检查 drawManager/agyAcpPool 代理）')
    assert.ok(out.toolCount >= 7, `托管工具注册数量异常: ${out.toolCount}`)
    assert.equal(out.hasApi, true)
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
})

test('lib/host/constants.js：宿主模块根兼容单仓直连且不再硬编码 dirname(插件根)', async () => {
  const constMod = await import(pathToFileURL(path.join(HOST_DIR, 'constants.js')).href)
  assert.equal(typeof constMod.宿主模块根, 'string')
  assert.equal(path.basename(constMod.宿主模块根), 'node_modules', `宿主模块根应指向 node_modules，实际 ${constMod.宿主模块根}`)
  for (const rel of ['meme_store.js', 'session_lifecycle.js']) {
    const src = fs.readFileSync(path.join(HOST_DIR, rel), 'utf8')
    assert.equal(src.includes('dirname(插件根)'), false, `${rel} 不应再硬编码 dirname(插件根)`)
    assert.ok(src.includes('宿主模块根'), `${rel} 应使用 宿主模块根`)
  }
})
