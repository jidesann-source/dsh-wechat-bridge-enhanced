import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { 桥脚本, 目录, 虚拟环境, 进程日志上限, 依赖包, 核心依赖, 环形, 时间戳, lazyProxy } from './constants.js'

/** 桥接自启退避/稳定窗口常量：连续崩溃按指数退避并叠加 ±20% 抖动。 */
export const 自启退避 = Object.freeze({
  基础毫秒: 5000,
  最大毫秒: 60000,
  稳定窗口毫秒: 60000,
  最大次数: 3,
})

/**
 * 计算下一次自启延迟：次数为已经尝试过的自启次数（0 表示首次/稳定后清零）。
 * 指数退避封顶 60s，再叠加 ±20% 随机抖动，避免每次崩溃后同点重试。
 */
export function calcAutoStartDelay(次数, random = Math.random) {
  const n = Math.max(0, Math.floor(Number(次数) || 0))
  const 基数 = Math.min(
    自启退避.最大毫秒,
    自启退避.基础毫秒 * 2 ** Math.max(0, n - 1),
  )
  const 随机 = typeof random === 'function' ? Number(random()) : Number(random)
  const 归一 = Number.isFinite(随机) ? Math.min(1, Math.max(0, 随机)) : 0.5
  return Math.max(0, Math.round(基数 * (0.8 + 归一 * 0.4)))
}

/** 将字节流按行切分，处理大块输出拆包/半行残留；flush 时吐出最后半行。 */
export function createLineBuffer(onLine) {
  let buf = ''
  const emit = (text) => {
    if (typeof onLine === 'function') onLine(text)
  }
  return {
    push(chunk) {
      buf += String(chunk == null ? '' : chunk)
      const parts = buf.split(/\r?\n/)
      buf = parts.pop() || ''
      for (const line of parts) emit(line)
    },
    flush() {
      if (!buf) return
      const rest = buf
      buf = ''
      emit(rest)
    },
  }
}

export function createPythonBridgeProc(rt) {
    const ctx = rt.ctx
    const drawManager = lazyProxy(() => rt.drawManager)
    let 取画图配置 = (...__a) => rt.取画图配置(...__a)
    let 记账 = (...__a) => rt.记账(...__a)
  let 读配置 = (...__a) => rt.读配置(...__a)
  const 进程日志 = []
  const 进程日志条 = []
  const 记进 = (t, { stream = 'stdout' } = {}) => {
    for (const 行 of String(t == null ? '' : t).split(/\r?\n/)) {
      if (!行.trim()) continue
      let 输出行 = 行
      try {
        if (rt.log && typeof rt.log.ingestBridgeLine === 'function') {
          const 结果 = rt.log.ingestBridgeLine(行, { stream })
          if (结果 && 结果.line) 输出行 = 结果.line
          if (结果 && 结果.entry) {
            进程日志条.push(结果.entry)
            环形(进程日志条, 400)
          }
        } else {
          输出行 = `[${时间戳()}] ${行}`
        }
      } catch (error) {
        输出行 = `[${时间戳()}] ${行}`
      }
      进程日志.push(输出行)
    }
    环形(进程日志, 进程日志上限)
  }

  const venvPython = join(虚拟环境, 'Scripts', 'python.exe')
  const venv就绪 = () => existsSync(venvPython)

  /**
   * 真正用来跑桥接的 Python：
   *   1. 插件自己建的 venv（首选，干净、可复现）
   *   2. 配置里「解释器」指的那个（本机已经装好 wechatauto 的环境，省得再下一遍）
   */
  // 插件自带的那套 Python（不需要用户装 Python 的那种分发方式）
  const 自带环境 = join(目录, 'wechat-bridge-runtime', 'python')
  const 自带python = () => {
    const p = join(自带环境, 'python.exe')
    return existsSync(p) ? p : ''
  }

  const 桥python = () => {
    if (venv就绪()) return venvPython
    const 配置 = 读配置()
    if (配置.解释器 && existsSync(配置.解释器)) return 配置.解释器
    if (自带python()) return 自带python()
    return ''
  }

  // venv 可能是残的（装到一半断了、缺 numpy）—— 光看目录在不在不够，
  // 它会盖住设置里那个本来好好的解释器，UIA 起不来还查不出原因。所以真 import 一次。
  let 选定python = ''
  const venv能用 = async () => {
    if (!venv就绪()) return false
    try {
      return await 能跑(venvPython, 'import wechatauto, numpy; print("OK")')
    } catch (error) {
      return false
    }
  }

  /**
   * 挑一个真能跑的 Python 来起桥接。
   * venv 能 import 就用 venv；不能就退回设置里的解释器（比如自带的运行环境）。
   */
  const 挑python = async () => {
    if (await venv能用()) return { py: venvPython, 说: '用插件自己的虚拟环境' }
    const 配置 = 读配置()
    if (配置.解释器 && existsSync(配置.解释器)) {
      return { py: 配置.解释器, 说: `虚拟环境不完整（缺 wechatauto / numpy），改用设置里的解释器：${配置.解释器}` }
    }
    if (自带python()) return { py: 自带python(), 说: `虚拟环境不完整，改用插件自带的 Python：${自带python()}` }
    if (venv就绪()) return { py: venvPython, 说: '虚拟环境不完整，又没有别的解释器 —— 先按它起，多半会报错' }
    return { py: '', 说: '' }
  }

  let 桥进程 = null
  let 自启函数 = null    // 2026-11-29：跟 DSH 一起拉桥接；先占位，给退出回调引用
  let 手动停过 = false   // 2026-11-29：人主动停的，就别自己再拉回来（重启进程后才复位）
  let 桥进程启动于 = 0
  // 2026-12-01 启停互斥：并发 /bridge/start 合并成一次 spawn；
  // 启动中收到 stop 只标记取消，等挑完 python 立刻返回，绝不继续 spawn 第二个桥。
  let 正在启动 = false
  let 启动中 = null
  let 正在停止 = false
  let 停止中 = null
  let 取消启动 = false
  let 已卸载 = false
  let 自启定时器 = null
  let 稳定定时器 = null

  const 清稳定定时器 = () => {
    if (!稳定定时器) return
    try { clearTimeout(稳定定时器) } catch (error) {}
    稳定定时器 = null
  }

  /**
   * 桥接退出/停止/卸载时的统一收尾：心跳立即失效，已交付未 ACK 的消息回滚出站队列
   * （群聊也覆盖，避免崩溃/重启后群聊半截或整条静默丢失）。
   */
  const 桥接退出清理 = (原因) => {
    try { rt.桥接心跳 = null } catch (error) {}
    try {
      if (typeof rt.回滚未确认交付 === 'function') {
        const 回滚数 = rt.回滚未确认交付(Date.now(), 原因 || 'bridge_exit')
        if (Number(回滚数) > 0) 记账(`桥接退出：已回滚未确认出站 ${Number(回滚数)} 条（${原因 || 'bridge_exit'}）`)
      }
    } catch (error) {
      记账(`桥接退出回滚未确认出站失败：${String((error && error.message) || error)}`)
    }
  }

  /**
   * 杀桥进程（连同整棵子进程树）。
   *
   * Windows 上 Python 自己还会拉 ffmpeg / ASR 等子进程，只 proc.kill() 会留孤儿。
   * 先短超时 taskkill /PID <pid> /T /F，失败 / 超时再退回 proc.kill()；永不抛错。
   */
  const 强杀桥进程 = (proc) => {
    if (!proc) return Promise.resolve()
    // 进程已经自己退了就跳过 taskkill —— 此时 PID 可能已被系统复用，乱杀会误伤。
    if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve()
    const pid = Number(proc && proc.pid)
    const 兜底 = () => {
      try { proc.kill() } catch (error) {}
      try { proc.kill('SIGKILL') } catch (error) {}
    }
    if (process.platform !== 'win32' || !Number.isFinite(pid) || pid <= 0) {
      兜底()
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      let 完 = false
      let 子 = null
      const 结束 = () => {
        if (完) return
        完 = true
        try { clearTimeout(定时) } catch (error) {}
        resolve()
      }
      const 定时 = setTimeout(() => {
        try { if (子) 子.kill() } catch (error) {}
        兜底()
        结束()
      }, 3000)
      if (typeof 定时.unref === 'function') 定时.unref()
      try {
        子 = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        子.on('error', () => { 兜底(); 结束() })
        子.on('exit', (code) => {
          if (code !== 0) 兜底()
          结束()
        })
      } catch (error) {
        兜底()
        结束()
      }
    })
  }
  const 装 = { 进行中: false, 步骤: '', 日志: [], 失败: '', 完成: false, 依赖就绪: false }

  const 记装 = (t) => {
    装.步骤 = t
    装.日志.push(`[${时间戳()}] ${t}`)
    环形(装.日志, 120)
    记账(t)
  }

  /** 让一个 python 跑一行代码，看它行不行（能 import 且打印 OK）。 */
  const 能跑 = (py, 代码) =>
    new Promise((resolve) => {
      execFile(py, ['-c', 代码], { timeout: 25000, windowsHide: true }, (err, stdout) => {
        resolve(!err && String(stdout).includes('OK'))
      })
    })

  const 找解释器 = () => {
    const 配置 = 读配置()
    const 候选 = []
    if (配置.解释器 && existsSync(配置.解释器)) 候选.push(配置.解释器)
    候选.push(
      'py',
      join(process.env.LOCALAPPDATA || '', 'Python', 'pythoncore-3.14-64', 'python.exe'),
      join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313', 'python.exe'),
      join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
      join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe'),
      'python3',
      'python',
    )
    return new Promise((resolve) => {
      let i = 0
      const 试 = () => {
        if (i >= 候选.length) return resolve('')
        const c = 候选[i]
        i += 1
        // ⚠ 必须同时有 venv 模块 —— 嵌入式 Python（比如某些便携版）没有，用它建环境会直接失败
        execFile(
          c,
          ['-c', 'import sys, venv;print(sys.version_info[0]*100+sys.version_info[1])'],
          { timeout: 8000, windowsHide: true },
          (err, stdout) => {
            if (err) return 试()
            const 版本 = parseInt(String(stdout).trim(), 10)
            if (!Number.isFinite(版本) || 版本 < 310) return 试()
            resolve(c)
          },
        )
      }
      试()
    })
  }

  const 跑 = (命令, 参数, 标记) =>
    new Promise((resolve, reject) => {
      let 收到 = ''
      const p = spawn(命令, 参数, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
      p.stdout.on('data', (d) => {
        const t = String(d)
        收到 += t
        记进(`[${标记}] ` + t.trim())
      })
      p.stderr.on('data', (d) => 记进(`[${标记}] ` + String(d).trim()))
      p.on('error', (e) => reject(e))
      p.on('exit', (code) => (code === 0 ? resolve(收到) : reject(new Error(`${标记} 退出码 ${code}`))))
    })

  const 装依赖 = async () => {
    if (装.进行中) return
    装.进行中 = true
    装.失败 = ''
    装.完成 = false
    装.日志 = []
    try {
      const 配置 = 读配置()
      const 指定 = 配置.解释器 && existsSync(配置.解释器) ? 配置.解释器 : ''

      // ① 指定的解释器里要是有 wechatauto 了，就直接用它 —— 不建 venv，也不用下载
      if (指定) {
        记装(`先看指定的解释器能不能直接用：${指定}`)
        if (await 能跑(指定, 'import wechatauto, numpy; print("OK")')) {
          装.依赖就绪 = true
          装.完成 = true
          记装('✅ 这个解释器里 wechatauto 和 numpy 都有 —— 直接用它，不建虚拟环境')
          return
        }
        // wechatauto 在、只缺 numpy：uia_driver 是函数里才 import numpy，
        // 装机时不报错，真跑起来才「初始化 UIA 引擎失败」。就地补一个最省事。
        if (await 能跑(指定, 'import wechatauto; print("OK")')) {
          记装('有 wechatauto，但缺 numpy（UIA 会起不来）—— 就地补装 numpy')
          try {
            await 跑(指定, ['-m', 'pip', 'install', 'numpy'], 'pip')
            if (await 能跑(指定, 'import numpy; print("OK")')) {
              装.依赖就绪 = true
              装.完成 = true
              记装('✅ numpy 补上了，直接用这个解释器')
              return
            }
          } catch (error) {
            记装('补 numpy 没成：' + String((error && error.message) || error))
          }
          装.失败 =
            '这个解释器里有 wechatauto 但缺 numpy，自动补失败了。手动跑一次：'
            + `"${指定}" -m pip install numpy`
          记装('✗ ' + 装.失败)
          return
        }
        记装('它里面没有 wechatauto')
        if (!(await 能跑(指定, 'import venv; print("OK")'))) {
          装.失败 =
            '你指定的这个解释器既没有 wechatauto，也不能建虚拟环境（像是嵌入式 Python，比如某些便携版）。'
            + '两个办法：把它改成装好 wechatauto 的 python.exe，或者清空这一栏，让我用系统 Python 建环境。'
          记装('✗ ' + 装.失败)
          return
        }
      }

      // ①.5 插件自带的运行环境（解压好的那套）：里面有 wechatauto 就直接用，不建 venv
      const 自带 = 自带python()
      if (自带 && 自带 !== 指定) {
        记装(`看看自带的运行环境：${自带}`)
        if (await 能跑(自带, 'import wechatauto, numpy; print("OK")')) {
          装.依赖就绪 = true
          装.完成 = true
          记装('✅ 自带的运行环境是好的 —— 直接用它，什么都不用装')
          return
        }
        记装('自带的运行环境不太对（缺 wechatauto / numpy）')
      }

      // ② 建 venv（会挑一个带 venv 模块的解释器）
      const 解释器 = await 找解释器()
      if (!解释器) {
        装.失败 = '没找到能用的 Python（3.10 以上、且带 venv）。装一个 Python 再回来，或者去设置里填「解释器路径」'
        记装('✗ ' + 装.失败)
        return
      }
      记装(`用这个解释器建环境：${解释器}`)
      if (!venv就绪()) {
        记装('建虚拟环境…（第一次会慢一点）')
        await 跑(解释器, ['-m', 'venv', 虚拟环境], 'venv')
      } else {
        记装('虚拟环境已经有了，跳过')
      }
      记装('装依赖…这一步要下载，几分钟，别关窗口')
      await 跑(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], 'pip')
      await 跑(venvPython, ['-m', 'pip', 'install', '--no-deps', 依赖包], 'pip')
      await 跑(venvPython, ['-m', 'pip', 'install', ...核心依赖], 'pip')
      记装('验证能不能 import…')
      await 跑(venvPython, ['-c', 'import wechatauto, numpy;print("ok")'], 'verify')
      装.依赖就绪 = true
      装.完成 = true
      记装('✅ 依赖装好了，可以启动桥接了')
    } catch (error) {
      装.失败 = String((error && error.message) || error)
      记装('✗ 装失败：' + 装.失败)
    } finally {
      装.进行中 = false
    }
  }

  const 启动桥接 = async () => {
    // 卸载后绝不再拉起；已经在跑 / 正在停 / 正在启动都有明确答复。
    if (已卸载) return { ok: false, 说: '插件已卸载，不能再启动桥接' }
    if (桥进程) return { ok: false, 说: '桥接已经在跑了' }
    if (正在启动 && 启动中) return await 启动中
    if (正在停止) return { ok: false, 说: '桥接正在停止，等停完再启动' }

    if (自启定时器) {
      try { clearTimeout(自启定时器) } catch (error) {}
      自启定时器 = null
    }
    手动停过 = false
    正在启动 = true
    取消启动 = false

    const 本次 = (async () => {
      const 挑 = await 挑python()
      // 挑 python 期间可能已经被 stop / 卸载取消：绝不继续 spawn。
      if (取消启动 || 正在停止 || 已卸载) {
        取消启动 = false
        return { ok: false, 说: 已卸载 ? '插件已卸载，启动取消' : '启动已取消' }
      }
      const py = 挑.py
      选定python = py
      if (挑.说) 记账('桥接 Python：' + 挑.说)
      if (!py) {
        return {
          ok: false,
          说: '还没有能跑的 Python 环境 —— 先点「装依赖」；或者去设置里填「解释器路径」，指向一个已经装好 wechatauto 的 python.exe',
        }
      }
      if (!existsSync(桥脚本)) return { ok: false, 说: `找不到桥接脚本：${桥脚本}` }
      let origin = ''
      try {
        origin = String(ctx.webServer.getOrigin ? ctx.webServer.getOrigin() : '').replace(/\/$/, '')
      } catch (error) {}
      if (!origin) return { ok: false, 说: '拿不到 DSH 自己的地址（webServer.getOrigin 失败）' }

      // 再让一次事件循环：给这期间到达的 stop 最后一个取消窗口。
      await Promise.resolve()
      if (取消启动 || 正在停止 || 已卸载) {
        取消启动 = false
        return { ok: false, 说: 已卸载 ? '插件已卸载，启动取消' : '启动已取消' }
      }

      const 配置 = 读配置()
      const 参数 = [桥脚本, '--dsh', origin]
      if (配置.令牌) 参数.push('--token', 配置.令牌)

      // 嵌入式 Python 在 C 盘 TEMP 上可能被拦，给它一个自家目录当临时目录
      const 临时目录 = join(目录, 'wx-tmp')
      try {
        mkdirSync(临时目录, { recursive: true })
      } catch (error) {}

      const proc = spawn(py, 参数, {
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          DSH_WECHAT_BRIDGE_LOG_LEVEL: String(配置.日志级别 || 'INFO').trim().toUpperCase(),
          DSH_WECHAT_BRIDGE_DEBUG_UNTIL_MS: String(Math.max(0, Math.floor(Number(配置.调试模式截止) || 0))),
          HTTP_PROXY: '',
          HTTPS_PROXY: '',
          ALL_PROXY: '',
          TEMP: 临时目录,
          TMP: 临时目录,
        },
      })
      桥进程 = proc
      桥进程启动于 = Date.now()
      const stdout缓冲 = createLineBuffer((行) => 记进(行, { stream: 'stdout' }))
      const stderr缓冲 = createLineBuffer((行) => 记进(行, { stream: 'stderr' }))
      proc.stdout.on('data', (d) => stdout缓冲.push(d))
      proc.stderr.on('data', (d) => stderr缓冲.push(d))
      proc.on('exit', (code) => {
        stdout缓冲.flush()
        stderr缓冲.flush()
        记进(`[进程退出] code=${code}`, { stream: code === 0 ? 'stdout' : 'stderr' })
        记账(`桥接进程退出了（code=${code}）`)
        // 只清理自己这条进程；别把后来新起的桥误置空。
        const 是我 = 桥进程 === proc
        if (是我) {
          桥进程 = null
          清稳定定时器()
          桥接退出清理('bridge_exit')
        }
        // 意外退出（不是我们主动停的）→ 按退避 + 抖动延迟后再拉一次。
        // 手动停过 / 正在停 / 已卸载一律不自续命。
        if (是我 && !手动停过 && !已卸载 && !正在停止 && code !== null && 读配置().总开关 && 自启函数) {
          自启函数(calcAutoStartDelay(自启次数))
        }
      })
      proc.on('error', (e) => {
        stdout缓冲.flush()
        stderr缓冲.flush()
        记进(`[进程出错] ${String((e && e.message) || e)}`, { stream: 'stderr' })
        if (桥进程 === proc) {
          桥进程 = null
          清稳定定时器()
          桥接退出清理('bridge_error')
        }
      })
      记账(`桥接已启动 → ${origin}`)
      // 稳定窗口内没有再崩溃才清零自启崩溃计数；期间崩溃则下一次延迟继续退避。
      清稳定定时器()
      const 稳定定时 = setTimeout(() => {
        if (稳定定时器 === 稳定定时) 稳定定时器 = null
        if (桥进程 !== proc) return
        自启次数 = 0
        记账(`桥接稳定运行 ${Math.round(自启退避.稳定窗口毫秒 / 1000)} 秒，自启崩溃计数已清零`)
      }, 自启退避.稳定窗口毫秒)
      稳定定时器 = 稳定定时
      if (typeof 稳定定时.unref === 'function') 稳定定时.unref()
      if (读配置().允许画图 === true) {
        void drawManager.ensureBrowser({ reason: '桥接启动预热' }).then((r) => {
          if (r && r.launched) {
            记账(`[wx_draw] 已随桥接自动拉起专用 Chrome（端口 ${r.port || 取画图配置().cdpPort}）`)
          } else if (r && !r.ok && !['DISABLED', 'DISPOSED', 'PAUSED_FOR_AUTH'].includes(r.code)) {
            记账(`[wx_draw] 桥接预热专用 Chrome 未就绪：${r.reason || r.code}`)
          }
        }).catch(() => {})
      }
      return { ok: true, 说: '启动了，看下面日志' }
    })()

    启动中 = 本次
    try {
      return await 本次
    } finally {
      正在启动 = false
      启动中 = null
    }
  }

  // 2026-11-29：跟 DSH 一起把桥接拉起来。以前只有打开设置页才会 /bridge/start ——
  // 重启后忘了点，微信就静默（她不收也不发）。最多试 3 次，总开关关着就不拉。
  let 自启次数 = 0
  自启函数 = (延迟) => {
    // 入口强校验：手动停过 / 已卸载之后，任何残留调用都不许再排队。
    if (手动停过 || 已卸载) return
    if (自启定时器) {
      try { clearTimeout(自启定时器) } catch (error) {}
      自启定时器 = null
    }
    自启定时器 = setTimeout(() => {
      自启定时器 = null
      if (手动停过 || 已卸载) return
      void (async () => {
        try {
          if (手动停过 || 已卸载) return
          if (!读配置().总开关) return
          if (桥进程 || 正在启动 || 正在停止) return
          if (自启次数 >= 自启退避.最大次数) return
          自启次数 += 1
          const r = await 启动桥接()
          记账(`自启桥接（第 ${自启次数} 次，延迟约 ${Math.round(Number(延迟) || 0)}ms）：${(r && r.说) || ''}`)
        } catch (error) {
          记账(`自启桥接失败：${String((error && error.message) || error)}`)
        }
      })()
    }, 延迟)
  }

  const 停止桥接 = async () => {
    // 只要有人点停 / 插件卸载：立刻掐掉自启，标记手动停，绝不允许自续命。
    手动停过 = true
    if (自启定时器) {
      try { clearTimeout(自启定时器) } catch (error) {}
      自启定时器 = null
    }
    // 正在启动时的 stop：只标记取消，等它从 挑python() 返回后自己收手。
    if (正在启动 && !桥进程) 取消启动 = true

    if (停止中) return await 停止中
    if (!桥进程 && !正在启动) return { ok: false, 说: '桥接没在跑' }

    正在停止 = true
    const 启动快照 = 启动中
    const 本次 = (async () => {
      // 等启动中的那一次收尾：它看到 取消启动 会立刻返回，不会 spawn。
      if (启动快照) {
        try { await 启动快照 } catch (error) {}
      }
      if (!桥进程) {
        return { ok: true, 说: '启动已取消，桥接没有起来' }
      }
      const proc = 桥进程
      桥进程 = null
      清稳定定时器()
      桥接退出清理('bridge_stop')
      await 强杀桥进程(proc)
      记账('桥接已停止')
      return { ok: true, 说: '停了' }
    })()

    停止中 = 本次
    try {
      return await 本次
    } finally {
      正在停止 = false
      停止中 = null
    }
  }

  const 桥状态 = () => ({
    venv就绪: venv就绪(),
    依赖就绪: 装.依赖就绪,
    运行中: Boolean(桥进程),
    运行秒: 桥进程 ? Math.round((Date.now() - 桥进程启动于) / 1000) : 0,
    安装: { 进行中: 装.进行中, 步骤: 装.步骤, 完成: 装.完成, 失败: 装.失败, 日志: 装.日志.slice(-40) },
    进程日志: 进程日志.slice(-80),
    虚拟环境,
    桥脚本,
    python: 选定python || 桥python(),
  })

  // ---------- 每日大事件总结 ----------

    rt.进程日志 = 进程日志
    rt.进程日志条 = 进程日志条
    rt.记进 = 记进
    rt.venvPython = venvPython
    rt.venv就绪 = venv就绪
    rt.自带环境 = 自带环境
    rt.自带python = 自带python
    rt.桥python = 桥python
    Object.defineProperty(rt, '选定python', { get: () => 选定python, set: (v) => { 选定python = v }, configurable: true })
    rt.venv能用 = venv能用
    rt.挑python = 挑python
    Object.defineProperty(rt, '桥进程', { get: () => 桥进程, set: (v) => { 桥进程 = v }, configurable: true })
    Object.defineProperty(rt, '自启函数', { get: () => 自启函数, set: (v) => { 自启函数 = v }, configurable: true })
    Object.defineProperty(rt, '手动停过', { get: () => 手动停过, set: (v) => { 手动停过 = v }, configurable: true })
    Object.defineProperty(rt, '桥进程启动于', { get: () => 桥进程启动于, set: (v) => { 桥进程启动于 = v }, configurable: true })
    Object.defineProperty(rt, '正在启动', { get: () => 正在启动, set: (v) => { 正在启动 = v }, configurable: true })
    Object.defineProperty(rt, '启动中', { get: () => 启动中, set: (v) => { 启动中 = v }, configurable: true })
    Object.defineProperty(rt, '正在停止', { get: () => 正在停止, set: (v) => { 正在停止 = v }, configurable: true })
    Object.defineProperty(rt, '停止中', { get: () => 停止中, set: (v) => { 停止中 = v }, configurable: true })
    Object.defineProperty(rt, '取消启动', { get: () => 取消启动, set: (v) => { 取消启动 = v }, configurable: true })
    Object.defineProperty(rt, '已卸载', { get: () => 已卸载, set: (v) => { 已卸载 = v }, configurable: true })
    Object.defineProperty(rt, '自启定时器', { get: () => 自启定时器, set: (v) => { 自启定时器 = v }, configurable: true })
    rt.强杀桥进程 = 强杀桥进程
    rt.装 = 装
    rt.记装 = 记装
    rt.能跑 = 能跑
    rt.找解释器 = 找解释器
    rt.跑 = 跑
    rt.装依赖 = 装依赖
    rt.启动桥接 = 启动桥接
    Object.defineProperty(rt, '自启次数', { get: () => 自启次数, set: (v) => { 自启次数 = v }, configurable: true })
    rt.停止桥接 = 停止桥接
    rt.桥状态 = 桥状态
    return rt
}
