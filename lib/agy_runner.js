// DSH「通到微信」· Antigravity CLI (agy) 强多模态看图运行器
//
// 职责：
//   1. 自动探测本机官方 agy.exe 二进制（复用已有账号 OAuth 凭据，无需额外 API Key）
//   2. 带 10min 缓存与单飞去重地查询 `agy usage` 实时额度（Gemini / Claude 独立池）
//   3. 在一次性空临时沙箱目录内以只读受限模式（--mode plan --sandbox --disable-slash-commands）
//      调用 Gemini 4 强多模态识图，硬锁关闭 useG1Credits 防止超额自动计费，受 5h/周保底水位保护，
//      未装 agy、触及保底或失败时自动回落 DSH 宿主账号通道

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  evaluateAgyQuota,
  isAgyQuotaError,
  parseAgyUsageOutput,
} from './host_logic.js'

// 2026-12-12：额度缓存 60s → 10min。`agy usage` 是 Go 二进制，每次都要开一个
// 控制台窗口再关掉（窗口类 ConsoleWindowClass，约四分之一屏，闪 0.1s），太吵；
// 额度水位变化本来就慢，10 分钟粒度完全够用。手动「刷新额度」仍会 force 立即拉。
const USAGE_CACHE_TTL_MS = 600_000
const AGY_BINARY_CACHE_TTL_MS = 60_000
const agyBinaryCache = new Map()

const safeStr = (v) => String(v == null ? '' : v).trim()

// `agy usage` 的包装脚本：给 agy 一个「隐藏的新控制台」，否则它内部的
// `--bg-updater` 子进程会新建可见控制台（主屏左上角闪一个四分之一屏黑框）。
const AGY_USAGE_HELPER = join(
  dirname(fileURLToPath(import.meta.url)), '..', 'bridge', 'wx_agy_usage.py',
)

/** 找本机可用于跑包装脚本的 python（只依赖标准库，任何 3.x 都行）。 */
export function resolveUsagePython(customPython = '') {
  const home = process.env.USERPROFILE || process.env.HOME || homedir()
  const dshDirs = []
  const envHome = safeStr(process.env.DSH_HOME)
  if (envHome) dshDirs.push(envHome)
  const defaultHome = home ? join(home, '.dsh') : ''
  if (defaultHome && !dshDirs.includes(defaultHome)) dshDirs.push(defaultHome)
  const candidates = [
    process.env.DSH_WECHAT_PYTHON,
    ...dshDirs.map((dir) => join(dir, 'wechat-bridge-venv', 'Scripts', 'python.exe')),
    customPython,
    ...dshDirs.map((dir) => join(dir, 'wechat-bridge-runtime', 'python', 'python.exe')),
  ]
  for (const candidate of candidates) {
    const p = safeStr(candidate)
    if (p && existsSync(p)) return p
  }
  return ''
}

/** 自动定位官方 agy 可执行文件路径。 */
export function clearAgyBinaryCache() {
  agyBinaryCache.clear()
}

export function resolveAgyBinary(customPath = '') {
  const custom = safeStr(customPath)
  const cacheKey = `${custom}||${process.env.LOCALAPPDATA || ''}||${process.env.PATH || ''}`
  const now = Date.now()
  const cached = agyBinaryCache.get(cacheKey)
  if (cached && now - cached.at < AGY_BINARY_CACHE_TTL_MS) {
    if (!cached.result.ok) return { ...cached.result }
    if (cached.result.path && existsSync(cached.result.path)) return { ...cached.result }
    agyBinaryCache.delete(cacheKey)
  }
  const result = (() => {
  if (custom) {
    if (existsSync(custom)) return { ok: true, path: custom, source: 'config' }
    return { ok: false, path: '', reason: `指定路径不存在：${custom}` }
  }
  const home = homedir()
  const localApp = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  const candidates = process.platform === 'win32'
    ? [
        join(localApp, 'agy', 'bin', 'agy.exe'),
        join(home, '.local', 'bin', 'agy.exe'),
        join(home, '.antigravity', 'bin', 'agy.exe'),
        join(localApp, 'Programs', 'Antigravity', 'agy.exe'),
      ]
    : [
        join(home, '.local', 'bin', 'agy'),
        '/usr/local/bin/agy',
        '/opt/homebrew/bin/agy',
      ]

  for (const p of candidates) {
    if (p && existsSync(p)) return { ok: true, path: p, source: 'auto' }
  }
  // 回退查 PATH
  const pathDirs = String(process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':')
  const binName = process.platform === 'win32' ? 'agy.exe' : 'agy'
  for (const dir of pathDirs) {
    const d = safeStr(dir)
    if (!d) continue
    const full = join(d, binName)
    if (existsSync(full)) return { ok: true, path: full, source: 'path' }
  }
  return { ok: false, path: '', reason: '本机未检测到官方 agy CLI（可通过官网安装脚本安装）' }
  })()
  agyBinaryCache.set(cacheKey, { at: now, result })
  return { ...result }
}

/**
 * 安全执行子进程（绝不开启 shell，杜绝任何参数注入）。
 */
function execAgyProcess(binPath, args, { cwd, timeoutMs = 45_000 } = {}) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let child = null
    let timer = null

    const finish = (code, errMsg = '') => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({
        code: Number.isInteger(code) ? code : -1,
        stdout,
        stderr,
        timedOut,
        error: errMsg,
      })
    }

    try {
      child = spawn(binPath, args, {
        cwd: cwd || undefined,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      })
    } catch (error) {
      return finish(-1, safeStr((error && error.message) || error))
    }

    if (child.stdout) {
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        if (stdout.length < 512_000) stdout += String(chunk)
      })
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 128_000) stderr += String(chunk)
      })
    }
    child.on('error', (error) => finish(-1, safeStr((error && error.message) || error)))
    child.on('close', (code) => finish(code))

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        const doneTimeout = () => finish(-1, `agy 执行超时（>${Math.round(timeoutMs / 1000)}s）`)
        try {
          if (child && !child.killed) {
            if (process.platform === 'win32' && child.pid) {
              try {
                const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                  stdio: 'ignore',
                  windowsHide: true,
                })
                let killDone = false
                const kt = setTimeout(() => {
                  if (killDone) return
                  killDone = true
                  try { child.kill('SIGKILL') } catch (e) {}
                  doneTimeout()
                }, 1200)
                if (typeof kt.unref === 'function') kt.unref()
                killer.once('close', () => {
                  if (killDone) return
                  killDone = true
                  clearTimeout(kt)
                  try { child.kill('SIGKILL') } catch (e) {}
                  doneTimeout()
                })
                killer.once('error', () => {
                  if (killDone) return
                  killDone = true
                  clearTimeout(kt)
                  try { child.kill('SIGKILL') } catch (e) {}
                  doneTimeout()
                })
                return
              } catch (e) {}
            }
            child.kill('SIGKILL')
          }
        } catch (error) {}
        doneTimeout()
      }, timeoutMs)
      if (timer && typeof timer.unref === 'function') timer.unref()
    }
  })
}

/**
 * 查询额度：优先走 wx_agy_usage.py 的「隐藏新控制台」包装（避免 agy 的
 * `--bg-updater` 子进程自己弹黑框），包装不可用或失败时退回直连，保证额度功能不残。
 */
async function execAgyUsage(binPath, { timeoutMs = 12_000, python = '' } = {}) {
  const py = process.platform === 'win32' ? resolveUsagePython(python) : ''
  if (py && existsSync(AGY_USAGE_HELPER)) {
    const wrapped = await execAgyProcess(
      py,
      [AGY_USAGE_HELPER, binPath],
      { cwd: tmpdir(), timeoutMs: Number(timeoutMs) + 4_000 },
    )
    if (wrapped.code === 0 && safeStr(wrapped.stdout)) return wrapped
  }
  return execAgyProcess(binPath, ['usage'], { timeoutMs })
}

/**
 * 创建与宿主绑定生命周期的 Antigravity 强多模态看图运行器实例。
 */
export function createAgyRunner({
  logger = () => {},
} = {}) {
  let usageCache = null
  let usageFetchedAt = 0
  let usageInflight = null
  let usageInflightBin = ''
  let parsedUsageKey = ''
  let parsedUsageValue = null

  const parseUsageCached = (rawText, model) => {
    const raw = String(rawText == null ? '' : rawText)
    if (!raw) return null
    const key = `${model}||${raw}`
    if (parsedUsageKey === key && parsedUsageValue) return parsedUsageValue
    const parsed = parseAgyUsageOutput(raw, model)
    parsedUsageKey = key
    parsedUsageValue = parsed
    return parsed
  }

  /** 按需刷新 `agy usage` 实时额度（带 60s 缓存与单飞锁）。 */
  const refreshUsage = async (cfg = {}, { force = false } = {}) => {
    if (force) clearAgyBinaryCache()
    const bin = resolveAgyBinary(cfg && cfg.反重力路径)
    const model = safeStr(cfg && cfg.反重力模型) || 'gemini-4-hydrogen-low'
    if (!bin.ok) {
      usageCache = {
        ok: false,
        available: false,
        binPath: '',
        reason: bin.reason,
        targetPool: '',
        target: null,
        pools: {},
        fetchedAt: Date.now(),
      }
      usageFetchedAt = Date.now()
      return usageCache
    }
    const now = Date.now()
    if (!force && usageCache && now - usageFetchedAt < USAGE_CACHE_TTL_MS && usageCache.binPath === bin.path) {
      // 模型变了时按同份 raw 重算目标池
      const reparsed = usageCache.rawText ? parseUsageCached(usageCache.rawText, model) : usageCache
      return {
        ...usageCache,
        targetPool: reparsed.targetPool,
        target: reparsed.target,
        pools: reparsed.pools,
        ok: reparsed.ok,
      }
    }
    if (usageInflight && usageInflightBin === bin.path) return await usageInflight

    usageInflightBin = bin.path
    const inflightPromise = (async () => {
      const res = await execAgyUsage(bin.path, {
        timeoutMs: 12_000,
        python: (cfg && cfg.解释器) || '',
      })
      const rawText = String(res.stdout || '').trim()
      const parsed = parseUsageCached(rawText, model)
      const errDetail = safeStr(res.error || res.stderr).slice(0, 160)
      usageCache = {
        ok: res.code === 0 && parsed.ok,
        available: true,
        binPath: bin.path,
        rawText,
        targetPool: parsed.targetPool,
        target: parsed.target,
        pools: parsed.pools,
        reason: res.code === 0 && parsed.ok ? '' : (errDetail || '读取 agy usage 失败'),
        fetchedAt: Date.now(),
      }
      usageFetchedAt = Date.now()
      return usageCache
    })()
    usageInflight = inflightPromise

    try {
      return await inflightPromise
    } finally {
      if (usageInflight === inflightPromise) {
        usageInflight = null
        usageInflightBin = ''
      }
    }
  }

  /**
   * 同步返回轻量状态快照供 `/state` 4s 轮询使用（绝不阻塞请求）；
   * 若缓存过期且反重力看图处于启用态，则在后台静默触发一次异步刷新。
   */
  const getSnapshot = (cfg = {}) => {
    const bin = resolveAgyBinary(cfg && cfg.反重力路径)
    const model = safeStr(cfg && cfg.反重力模型) || 'gemini-4-hydrogen-low'
    const enabled = !cfg || (cfg.看图 !== false && cfg.反重力看图 !== false)
    const now = Date.now()
    if (bin.ok && enabled && (!usageCache || now - usageFetchedAt >= USAGE_CACHE_TTL_MS)) {
      void refreshUsage(cfg, { force: false }).catch(() => {})
    }
    const parsed = usageCache && usageCache.rawText
      ? parseUsageCached(usageCache.rawText, model)
      : (usageCache || { ok: false, targetPool: '', target: null, pools: {} })
    const quotaEval = evaluateAgyQuota(parsed, {
      minFiveHourPct: cfg && cfg.反重力五小时保底,
      minWeeklyPct: cfg && cfg.反重力周保底,
    })
    return {
      available: bin.ok,
      binPath: bin.path,
      binReason: bin.ok ? '' : bin.reason,
      model,
      quotaOk: Boolean(parsed.ok),
      quotaAllowed: quotaEval.allowed,
      quotaReason: quotaEval.reason,
      targetPool: parsed.targetPool || '',
      target: parsed.target || null,
      pools: parsed.pools || {},
      fetchedAt: usageFetchedAt || 0,
    }
  }

  // 反重力强多模态看图：限制最多 2 路并发，等待队列设上限与超时，防止堆积卡死；每张图跑在一次性空临时目录里，用完即焚。
  const MAX_VISION_CONCURRENCY = 2
  const MAX_VISION_WAITERS = 16
  let activeVisionCalls = 0
  const visionWaiters = []
  const acquireVisionSlot = (waitTimeoutMs = 35_000) => new Promise((resolve, reject) => {
    if (activeVisionCalls < MAX_VISION_CONCURRENCY) {
      activeVisionCalls += 1
      resolve()
      return
    }
    if (visionWaiters.length >= MAX_VISION_WAITERS) {
      reject(new Error('反重力看图并发排队已满'))
      return
    }
    const entry = { done: false, timer: null, wake: null }
    entry.wake = () => {
      if (entry.done) return
      entry.done = true
      if (entry.timer) clearTimeout(entry.timer)
      resolve()
    }
    entry.timer = setTimeout(() => {
      if (entry.done) return
      entry.done = true
      const idx = visionWaiters.indexOf(entry)
      if (idx >= 0) visionWaiters.splice(idx, 1)
      reject(new Error('反重力看图排队超时'))
    }, Math.max(3000, waitTimeoutMs))
    if (entry.timer && typeof entry.timer.unref === 'function') entry.timer.unref()
    visionWaiters.push(entry)
  })
  const releaseVisionSlot = () => {
    while (visionWaiters.length) {
      const next = visionWaiters.shift()
      if (next && !next.done && typeof next.wake === 'function') {
        next.wake()
        return
      }
    }
    activeVisionCalls = Math.max(0, activeVisionCalls - 1)
  }

  /**
   * 复用本机 `agy`（Gemini 4 订阅额度）做强多模态识图：
   * - 硬锁 `useG1Credits: false`，绝不超额计费；
   * - 受 5h/周保底水位硬保护，未装 agy.exe、触及保底或超时/出错直接返回 { ok: false } 由上层无缝回落 DSH 宿主；
   * - 独立一次性临时空沙箱仅放当前待看图片 `target.<ext>`，不碰任何业务文件，用完立刻删除。
   */
  const inspectImage = async ({ dataBuf, mime = 'image/jpeg', prompt = '', cfg = {}, timeoutSec = 32 } = {}) => {
    if (!dataBuf || !dataBuf.length) {
      return { ok: false, skipped: true, 说: '图片为空' }
    }
    const bin = resolveAgyBinary(cfg && cfg.反重力路径)
    if (!bin.ok) {
      return { ok: false, skipped: true, 说: bin.reason || '未找到 agy.exe' }
    }
    const usage = await refreshUsage(cfg, { force: false })
    const quota = evaluateAgyQuota(usage, {
      minFiveHourPct: cfg && cfg.反重力五小时保底,
      minWeeklyPct: cfg && cfg.反重力周保底,
    })
    if (!quota.allowed) {
      return { ok: false, skipped: true, 说: `反重力看图触发保底回落（${quota.reason || '额度不足'}）` }
    }

    const model = safeStr(cfg && cfg.反重力模型) || 'gemini-4-hydrogen-low'
    const limitSec = Math.max(15, Math.min(60, Math.floor(Number(timeoutSec) || 32)))
    const mimeLow = String(mime || '').toLowerCase()
    const ext = mimeLow.includes('png')
      ? 'png'
      : mimeLow.includes('gif')
        ? 'gif'
        : mimeLow.includes('webp')
          ? 'webp'
          : mimeLow.includes('bmp')
            ? 'bmp'
            : 'jpg'
    const targetName = `target.${ext}`
    const fullPrompt =
      `请先调用只读文件工具查看当前目录下的 ${targetName}。`
      + `${String(prompt || '用1~2句客观中文描述画面内容。')}`
      + '只输出最终描述正文，绝不要提文件名、路径或读取工具。'

    try {
      await acquireVisionSlot(limitSec * 1000)
    } catch (waitErr) {
      const reason = String((waitErr && waitErr.message) || waitErr || '排队超时')
      logger(`[反重力看图] 回落 DSH（${reason}）`)
      return { ok: false, 说: reason, skipped: true }
    }
    let tempBox = ''
    try {
      tempBox = mkdtempSync(join(tmpdir(), 'dsh-agy-vision-'))
      writeFileSync(join(tempBox, targetName), dataBuf)
      const args = [
        '-p',
        fullPrompt,
        '--model',
        model,
        '--mode',
        'plan',
        '--sandbox',
        '--disable-slash-commands',
        '--output-format',
        'json',
        '--print-timeout',
        `${limitSec}s`,
        '--settings',
        '{"useG1Credits":false}',
      ]
      const t0 = Date.now()
      const res = await execAgyProcess(bin.path, args, {
        cwd: tempBox,
        timeoutMs: (limitSec + 8) * 1000,
      })
      const durationMs = Date.now() - t0

      let parsed = null
      const rawOut = String(res.stdout || '').trim()
      if (rawOut) {
        const lines = rawOut.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
        for (let i = lines.length - 1; i >= 0; i--) {
          if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
            try {
              parsed = JSON.parse(lines[i])
              break
            } catch (error) {}
          }
        }
      }

      if (res.code !== 0 || !parsed || parsed.status !== 'SUCCESS' || !safeStr(parsed.response)) {
        const errCombined = [
          parsed && parsed.error && (parsed.error.message || JSON.stringify(parsed.error)),
          res.error,
          res.stderr,
        ].filter(Boolean).join(' | ').slice(0, 180)
        if (isAgyQuotaError(errCombined)) {
          void refreshUsage(cfg, { force: true }).catch(() => {})
        }
        logger(`[反重力看图] 回落 DSH（${errCombined || `exit=${res.code}`}）`)
        return { ok: false, 说: errCombined || `agy 看图失败 (exit=${res.code})`, durationMs }
      }

      const clean = String(parsed.response || '').replace(/\s+/g, ' ').trim().slice(0, 220)
      if (!clean) return { ok: false, 说: '反重力看图返回空描述', durationMs }
      logger(`[反重力看图] 完成（${model}，${durationMs}ms）`)
      return { ok: true, 描述: clean, model, durationMs }
    } finally {
      releaseVisionSlot()
      if (tempBox) {
        try {
          rmSync(tempBox, { recursive: true, force: true })
        } catch (error) {
          const box = tempBox
          const retry = setTimeout(() => {
            try { rmSync(box, { recursive: true, force: true }) } catch (e) {}
          }, 500)
          if (retry && typeof retry.unref === 'function') retry.unref()
        }
      }
    }
  }

  return {
    refreshUsage,
    getSnapshot,
    inspectImage,
  }
}
