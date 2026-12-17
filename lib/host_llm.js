// DSH「通到微信」· DSH 原生宿主模型通道（免 API Key）
//
// 统一收口看图 / 人物卡提炼 / 群聊大事件蒸馏 / wx_say 文言白话改写的宿主侧辅助调用：
// 直接复用 DSH 已登录的 DeepSeek 账号（ctx.get('llm') + ctx.get('attachments')），
// 无需用户单独填写或轮换 API Key，也无需触碰 ~/.dsh/.credentials.yaml。

const CATALOG_TTL_MS = 30_000
const catalogCache = new WeakMap()

const safeStr = (v) => String(v == null ? '' : v).trim()

const logAt = (logger, level, mod, msg, meta = {}) => {
  try {
    if (!logger) return
    const fn = typeof logger[level] === 'function' ? logger[level] : null
    if (fn) fn.call(logger, mod, msg, meta)
    else if (typeof logger.info === 'function') logger.info(mod, msg, { ...meta, level })
  } catch (error) {}
}

const elapsedMs = (startedAt) => Math.max(0, Date.now() - Number(startedAt || 0))

const getLlmService = (ctx) => {
  try {
    return (ctx && typeof ctx.get === 'function' ? ctx.get('llm') : ctx && ctx.llm) || null
  } catch (error) {
    return null
  }
}

const getAttachmentsService = (ctx) => {
  try {
    return (ctx && typeof ctx.get === 'function' ? ctx.get('attachments') : ctx && ctx.attachments) || null
  } catch (error) {
    return null
  }
}

const getDefaultSelection = (ctx) => {
  try {
    const svc = (ctx && ctx.agentDefaultModel) || (ctx && typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : null)
    const cur = svc && typeof svc.currentSelection === 'function' ? svc.currentSelection() : null
    if (cur && cur.provider && cur.model) {
      return { provider: safeStr(cur.provider), model: safeStr(cur.model) }
    }
  } catch (error) {}
  return null
}

/**
 * 解析 `宿主辅助模型` 字符串（支持 `provider::model` 或空串）。
 */
export function parseHostModelSpec(spec) {
  const s = safeStr(spec)
  if (!s) return null
  const idx = s.indexOf('::')
  if (idx > 0) {
    const provider = s.slice(0, idx).trim()
    const model = s.slice(idx + 2).trim()
    if (provider && model) return { provider, model }
  }
  return { provider: '', model: s }
}

/**
 * 枚举 DSH 宿主内已就绪的 provider 与模型目录（带 30 秒缓存，避免设置页 4s 轮询反复拉取）。
 */
export async function listHostLlmCatalog(ctx, {
  force = false,
  logger = null,
  traceId = '',
  scene = '',
} = {}) {
  const startedAt = Date.now()
  const llm = getLlmService(ctx)
  const defaultSelection = getDefaultSelection(ctx)
  if (!llm || typeof llm.prepareCall !== 'function' || typeof llm.resolveCallConfig !== 'function') {
    logAt(logger, 'debug', 'llm', '宿主未提供 llm 服务，模型目录不可用', {
      traceId,
      event: 'llm.catalog',
      costMs: elapsedMs(startedAt),
      fields: { providers: 0, models: 0, available: false, cached: false, scene },
    })
    return { available: false, providers: [], defaultSelection }
  }
  const now = Date.now()
  if (!force && ctx && typeof ctx === 'object') {
    const cached = catalogCache.get(ctx)
    if (cached && now - cached.at < CATALOG_TTL_MS) {
      const cachedProviders = Array.isArray(cached.data.providers) ? cached.data.providers : []
      logAt(logger, 'debug', 'llm', '命中模型目录缓存', {
        traceId,
        event: 'llm.catalog',
        costMs: elapsedMs(startedAt),
        fields: {
          providers: cachedProviders.length,
          models: cachedProviders.reduce((n, p) => n + (Array.isArray(p.models) ? p.models.length : 0), 0),
          available: Boolean(cached.data.available),
          cached: true,
          scene,
        },
      })
      return { ...cached.data, defaultSelection: defaultSelection || cached.data.defaultSelection }
    }
  }

  const providers = []
  let catalogErr = null
  try {
    const rawProviders = typeof llm.listProviders === 'function' ? await llm.listProviders() : []
    const entries = []
    for (const p of Array.isArray(rawProviders) ? rawProviders : []) {
      const id = safeStr(p && p.id)
      if (!id) continue
      entries.push({ id, p })
    }
    const settled = entries.length
      ? await Promise.allSettled(entries.map((entry) => (
        typeof llm.listModels === 'function' ? llm.listModels(entry.id) : Promise.resolve([])
      )))
      : []
    for (let i = 0; i < entries.length; i += 1) {
      const { id, p } = entries[i]
      let models = []
      const res = settled[i]
      if (res && res.status === 'fulfilled') {
        try {
          const list = res.value
          models = (Array.isArray(list) ? list : [])
            .map((m) => ({
              id: safeStr(m && m.id),
              name: safeStr((m && m.name) || (m && m.id)),
              image: Array.isArray(m && m.inputModalities) ? m.inputModalities.includes('image') : null,
            }))
            .filter((m) => m.id)
        } catch (error) {
          models = []
        }
      }
      if (models.length) {
        providers.push({
          id,
          name: safeStr((p && p.name) || id) || id,
          models,
        })
      }
    }
  } catch (error) {
    catalogErr = error
  }

  const available = Boolean(defaultSelection || providers.length > 0)
  const data = { available, providers, defaultSelection }
  if (ctx && typeof ctx === 'object') {
    catalogCache.set(ctx, { at: now, data })
  }
  const modelCount = providers.reduce((n, p) => n + (Array.isArray(p.models) ? p.models.length : 0), 0)
  if (catalogErr) {
    logAt(logger, 'warn', 'llm', '拉取模型目录异常', {
      traceId,
      event: 'llm.catalog',
      costMs: elapsedMs(startedAt),
      error: catalogErr,
      fields: { providers: providers.length, models: modelCount, available, cached: false, scene },
    })
  } else {
    logAt(logger, 'debug', 'llm', '模型目录已刷新', {
      traceId,
      event: 'llm.catalog',
      costMs: elapsedMs(startedAt),
      fields: { providers: providers.length, models: modelCount, available, cached: false, scene },
    })
  }
  return data
}

/**
 * 选出最适合本次辅助任务的 { provider, model }。
 *
 * 优先级：
 *   1. 配置里显式指定的 `宿主辅助模型`（provider::model 或按模型 id 匹配）
 *   2. 若需要识图（requireImage=true）或希望轻量省费：
 *      - 优先在当前默认 provider 下挑支持 image 且名字含 flash 的轻量模型（如 deepseek-flash）
 *      - 否则用当前默认模型（前提：不要求识图，或该模型支持识图）
 *      - 否则在任意已登录 provider 里挑第一个支持 image 的模型
 */
export async function resolveHostLlmSelection(
  ctx,
  config = {},
  {
    requireImage = false,
    preferLight = true,
    fallbackOnUnsupported = false,
    logger = null,
    traceId = '',
    scene = '',
  } = {},
) {
  const startedAt = Date.now()
  const logSelect = (result, branch, extra = {}) => {
    const ok = Boolean(result && result.ok)
    logAt(logger, ok ? 'debug' : 'warn', 'llm', ok ? `宿主模型选型命中（${branch}）` : '宿主模型选型失败', {
      traceId,
      event: 'llm.select',
      costMs: elapsedMs(startedAt),
      fields: {
        requireImage,
        provider: result && result.provider,
        model: result && result.model,
        branch,
        reason: (result && result.reason) || extra.reason || '',
        scene,
      },
    })
    return result
  }
  const llm = getLlmService(ctx)
  if (!llm || typeof llm.prepareCall !== 'function' || typeof llm.resolveCallConfig !== 'function') {
    return logSelect({ ok: false, reason: 'DSH 宿主未提供 llm 服务' }, 'unavailable')
  }
  const catalog = await listHostLlmCatalog(ctx, { logger, traceId, scene })
  const providers = Array.isArray(catalog.providers) ? catalog.providers : []
  const def = catalog.defaultSelection

  const checkImageSupport = async (provider, model, knownFlag = null) => {
    if (!requireImage) return true
    if (knownFlag === true) return true
    if (knownFlag === false) return false
    if (typeof llm.resolveModelInfo === 'function') {
      try {
        const info = await llm.resolveModelInfo(provider, model)
        if (Array.isArray(info && info.inputModalities)) {
          return info.inputModalities.includes('image')
        }
      } catch (error) {}
    }
    return false
  }

  // 1. 用户显式指定了宿主视觉模型（仅识图优先）或宿主辅助模型
  const explicitSpecRaw = requireImage && safeStr(config && config.宿主视觉模型)
    ? config.宿主视觉模型
    : (config && config.宿主辅助模型)
  const spec = parseHostModelSpec(explicitSpecRaw)
  if (spec) {
    let prov = spec.provider
    let mod = spec.model
    let knownImg = null
    if (!prov) {
      for (const p of providers) {
        const hit = p.models.find((m) => m.id === mod)
        if (hit) {
          prov = p.id
          knownImg = hit.image
          break
        }
      }
      if (!prov && def) prov = def.provider
    } else {
      const pObj = providers.find((p) => p.id === prov)
      const hit = pObj && pObj.models.find((m) => m.id === mod)
      if (hit) knownImg = hit.image
    }
    if (prov && mod) {
      if (await checkImageSupport(prov, mod, knownImg)) {
        return logSelect({ ok: true, provider: prov, model: mod }, 'explicit')
      }
      if (requireImage && !fallbackOnUnsupported) {
        return logSelect({ ok: false, reason: `所选宿主模型「${mod}」不支持图片输入` }, 'explicit-unsupported')
      }
    }
  }

  // 2. 优先从默认 provider 中找轻量 flash 模型（既快又省，且支持图）
  const orderedProviders = []
  if (def && def.provider) {
    const defProv = providers.find((p) => p.id === def.provider)
    if (defProv) orderedProviders.push(defProv)
  }
  for (const p of providers) {
    if (!orderedProviders.includes(p)) orderedProviders.push(p)
  }

  if (preferLight) {
    for (const p of orderedProviders) {
      const flash = p.models.find((m) => /flash/i.test(m.id) && (!requireImage || m.image !== false))
      if (flash && (await checkImageSupport(p.id, flash.id, flash.image))) {
        return logSelect({ ok: true, provider: p.id, model: flash.id }, 'flash')
      }
    }
  }

  // 3. 退回当前默认模型
  if (def && def.provider && def.model) {
    const defProv = providers.find((p) => p.id === def.provider)
    const defMod = defProv && defProv.models.find((m) => m.id === def.model)
    if (await checkImageSupport(def.provider, def.model, defMod ? defMod.image : null)) {
      return logSelect({ ok: true, provider: def.provider, model: def.model }, 'default')
    }
  }

  // 4. 任意可用模型兜底
  for (const p of orderedProviders) {
    for (const m of p.models) {
      if (await checkImageSupport(p.id, m.id, m.image)) {
        return logSelect({ ok: true, provider: p.id, model: m.id }, 'fallback')
      }
    }
  }

  return logSelect({
    ok: false,
    reason: requireImage
      ? 'DSH 当前已登录账号下未找到支持图片输入的模型'
      : 'DSH 当前未找到可用模型（请先登录 DeepSeek 账号）',
  }, 'none')
}

const collectStreamText = async (streamIterable, timeoutMs) => {
  let text = ''
  let reasoning = ''
  let timer = null
  const work = (async () => {
    for await (const chunk of streamIterable) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
      } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        reasoning += chunk.text
      } else if (chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
        const msg = (chunk.reason.failure && chunk.reason.failure.message) || JSON.stringify(chunk.reason.failure)
        throw new Error(msg || '宿主模型返回错误')
      }
    }
    return { text: text.trim(), reasoning: reasoning.trim() }
  })()

  if (!Number.isFinite(Number(timeoutMs)) || Number(timeoutMs) <= 0) {
    return await work
  }
  // 预挂静默观察者：超时放弃 race 后若底层流延迟报错，不触发 UnhandledRejection
  work.catch(() => {})
  let timedOut = false
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          try {
            if (streamIterable && typeof streamIterable.return === 'function') {
              void Promise.resolve(streamIterable.return()).catch(() => {})
            }
          } catch (e) {}
          reject(new Error(`宿主模型调用超时（>${Math.round(timeoutMs / 1000)}s）`))
        }, timeoutMs)
        if (timer && typeof timer.unref === 'function') timer.unref()
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (timedOut) {
      try {
        if (streamIterable && typeof streamIterable.return === 'function') {
          void Promise.resolve(streamIterable.return()).catch(() => {})
        }
      } catch (e) {}
    }
  }
}

/**
 * 走 DSH 原生 llm 通道做纯文本轻量推理（人物卡提炼 / 大事件蒸馏 / wx_say 改写）。
 */
export async function callHostLlmText(ctx, config, {
  system = '',
  user = '',
  maxTokens = 600,
  timeoutMs = 25000,
  disableThinking = true,
  logger = null,
  traceId = '',
  scene = '',
} = {}) {
  const startedAt = Date.now()
  const llm = getLlmService(ctx)
  if (!llm) {
    logAt(logger, 'warn', 'llm', '宿主未提供 llm 服务', {
      traceId, event: 'llm.text', costMs: elapsedMs(startedAt), fields: { scene, ok: false, err: 'DSH 宿主未提供 llm 服务' },
    })
    return { ok: false, 说: 'DSH 宿主未提供 llm 服务' }
  }
  const sel = await resolveHostLlmSelection(ctx, config, { requireImage: false, preferLight: true, logger, traceId, scene })
  if (!sel.ok) {
    const reason = sel.reason || '未找到宿主模型'
    logAt(logger, 'warn', 'llm', `宿主模型选型失败：${reason}`, {
      traceId, event: 'llm.text', costMs: elapsedMs(startedAt), fields: { scene, ok: false, err: reason },
    })
    return { ok: false, 说: reason }
  }

  try {
    const cap = Math.max(100, Math.min(4096, Math.floor(Number(maxTokens) || 600)))
    let pickedEffort = ''
    if (disableThinking && typeof llm.resolveModelInfo === 'function') {
      try {
        const info = await llm.resolveModelInfo(sel.provider, sel.model)
        const rawEfforts = info && info.reasoning && info.reasoning.efforts
        const efforts = (Array.isArray(rawEfforts) ? rawEfforts : [])
          .map((x) => {
            if (typeof x === 'string') return x
            if (x && typeof x === 'object') {
              return safeStr(x.id || x.value || x.effort || x.name || '')
            }
            return ''
          })
          .filter(Boolean)
          .map((x) => x.toLowerCase())
        for (const candidate of ['none', 'off', 'disabled', 'minimal', 'low']) {
          if (efforts.includes(candidate)) {
            pickedEffort = candidate
            break
          }
        }
      } catch (error) {}
    }
    const baseConfig = {
      provider: sel.provider,
      model: sel.model,
      maxTokens: cap,
    }
    let base
    try {
      base = await llm.resolveCallConfig(
        pickedEffort ? { ...baseConfig, reasoningEffort: pickedEffort } : baseConfig,
      )
    } catch (error) {
      if (!pickedEffort) throw error
      base = await llm.resolveCallConfig(baseConfig)
    }
    const prepared = await llm.prepareCall(base)
    const messages = []
    if (safeStr(system)) messages.push({ role: 'system', content: [{ type: 'text', text: String(system) }] })
    messages.push({ role: 'user', content: [{ type: 'text', text: String(user || '') }] })
    const { text, reasoning } = await collectStreamText(prepared.stream({ ...base, messages }), timeoutMs)
    const out = text.trim()
    if (!out) {
      const reason = reasoning ? '仅输出思考过程无正文' : '宿主模型返回空内容'
      logAt(logger, 'warn', 'llm', reason, {
        traceId,
        event: 'llm.text',
        costMs: elapsedMs(startedAt),
        fields: {
          scene,
          provider: sel.provider,
          model: sel.model,
          effort: pickedEffort,
          maxTokens: cap,
          outChars: 0,
          reasoningChars: reasoning.length,
          ok: false,
          reason,
        },
      })
      return {
        ok: false,
        说: reasoning ? '宿主模型仅输出思考过程无正文' : '宿主模型返回空内容',
      }
    }
    const costMs = elapsedMs(startedAt)
    if (costMs > 5000) {
      logAt(logger, 'info', 'llm', `宿主文本模型调用偏慢（${costMs}ms）`, {
        traceId,
        event: 'llm.text',
        costMs,
        fields: {
          scene,
          provider: sel.provider,
          model: sel.model,
          effort: pickedEffort,
          maxTokens: cap,
          outChars: out.length,
          reasoningChars: reasoning.length,
          ok: true,
        },
      })
    } else {
      logAt(logger, 'debug', 'llm', '宿主文本模型调用完成', {
        traceId,
        event: 'llm.text',
        costMs,
        fields: {
          scene,
          provider: sel.provider,
          model: sel.model,
          effort: pickedEffort,
          maxTokens: cap,
          outChars: out.length,
          reasoningChars: reasoning.length,
          ok: true,
        },
      })
    }
    return { ok: true, 文: out, provider: sel.provider, model: sel.model }
  } catch (error) {
    const errMsg = safeStr((error && error.message) || error).slice(0, 140) || '宿主模型调用失败'
    const lv = /超时|timeout/i.test(errMsg) ? 'warn' : 'error'
    logAt(logger, lv, 'llm', `宿主文本模型调用失败：${errMsg}`, {
      traceId,
      event: 'llm.text',
      costMs: elapsedMs(startedAt),
      error,
      fields: {
        scene,
        provider: sel.provider,
        model: sel.model,
        ok: false,
        err: errMsg,
      },
    })
    return { ok: false, 说: errMsg }
  }
}

/**
 * 走 DSH 原生 llm + attachments 通道看图（免填视觉 API Key）。
 */
export async function callHostLlmVision(
  ctx,
  config,
  {
    dataBuf,
    mime = 'image/jpeg',
    fileName = 'wechat-image.jpg',
    images = null,
    prompt = '',
    maxTokens = 700,
    timeoutMs = 45000,
    maxChars = 0,
    logger = null,
    traceId = '',
    scene = 'vision',
  } = {},
) {
  const startedAt = Date.now()
  const llm = getLlmService(ctx)
  const attachments = getAttachmentsService(ctx)
  const 多图清单 = (Array.isArray(images) ? images : [])
    .filter((x) => x && x.dataBuf && x.dataBuf.length)
    .map((x) => ({
      dataBuf: x.dataBuf,
      mime: x.mime || 'image/jpeg',
      fileName: x.fileName || 'wechat-image.jpg',
    }))
  const 多图 = 多图清单.length > 1
  const 图片们 = 多图清单.length ? 多图清单 : [{ dataBuf, mime, fileName }]
  const 主mime = 图片们[0].mime || mime
  const 总字节 = 图片们.reduce((n, x) => n + (x.dataBuf ? x.dataBuf.length : 0), 0)
  const 描述上限 = Math.max(180, Math.min(4000, Math.floor(Number(maxChars) || (多图 ? 2000 : 180))))
  if (!llm) {
    logAt(logger, 'warn', 'llm', '看图失败：DSH 宿主未提供 llm 服务', {
      traceId, event: 'llm.vision', costMs: elapsedMs(startedAt), fields: { scene, mime: 主mime, bytes: 总字节, ok: false, err: 'DSH 宿主未提供 llm 服务' },
    })
    return { ok: false, 说: 'DSH 宿主未提供 llm 服务' }
  }
  if (!attachments || typeof attachments.saveImage !== 'function') {
    logAt(logger, 'warn', 'llm', '看图失败：DSH 宿主未提供 attachments.saveImage 服务', {
      traceId, event: 'llm.vision', costMs: elapsedMs(startedAt), fields: { scene, mime: 主mime, bytes: 总字节, ok: false, err: 'DSH 宿主未提供 attachments.saveImage 服务' },
    })
    return { ok: false, 说: 'DSH 宿主未提供 attachments.saveImage 服务' }
  }
  const sel = await resolveHostLlmSelection(ctx, config, {
    requireImage: true,
    preferLight: true,
    fallbackOnUnsupported: true,
    logger,
    traceId,
    scene,
  })
  if (!sel.ok) {
    const reason = sel.reason || '未找到支持看图的宿主模型'
    logAt(logger, 'warn', 'llm', `看图失败：${reason}`, {
      traceId, event: 'llm.vision', costMs: elapsedMs(startedAt), fields: { scene, mime: 主mime, bytes: 总字节, ok: false, err: reason },
    })
    return { ok: false, 说: reason }
  }

  try {
    const 请求token = Math.floor(Number(maxTokens) || 700)
    const cap = Math.max(128, Math.min(2048, 多图 ? Math.max(请求token, 500 + 400 * 多图清单.length) : 请求token))
    const base = await llm.resolveCallConfig({
      provider: sel.provider,
      model: sel.model,
      maxTokens: cap,
    })
    const prepared = await llm.prepareCall(base)
    const 附件们 = []
    for (const 图 of 图片们) {
      附件们.push(await attachments.saveImage({
        data: 图.dataBuf,
        mediaType: 图.mime || mime,
        name: 图.fileName || 'wechat-image.jpg',
      }))
    }
    const messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: String(prompt || '请用一句话简洁描述这张图片。') },
          ...附件们.map((attachment) => ({ type: 'image', attachment })),
        ],
      },
    ]
    const { text } = await collectStreamText(prepared.stream({ ...base, messages }), timeoutMs)
    const clean = text.replace(/\s+/g, ' ').slice(0, 描述上限)
    if (!clean) {
      logAt(logger, 'warn', 'llm', '宿主视觉模型没返回文字', {
        traceId,
        event: 'llm.vision',
        costMs: elapsedMs(startedAt),
        fields: { scene, provider: sel.provider, model: sel.model, mime: 主mime, bytes: 总字节, descLen: 0, ok: false, err: '宿主视觉模型没返回文字' },
      })
      return { ok: false, 说: '宿主视觉模型没返回文字' }
    }
    const costMs = elapsedMs(startedAt)
    if (costMs > 8000) {
      logAt(logger, 'info', 'llm', `宿主视觉模型调用偏慢（${costMs}ms）`, {
        traceId,
        event: 'llm.vision',
        costMs,
        fields: { scene, provider: sel.provider, model: sel.model, mime: 主mime, bytes: 总字节, descLen: clean.length, ok: true },
      })
    } else {
      logAt(logger, 'debug', 'llm', '宿主视觉模型调用完成', {
        traceId,
        event: 'llm.vision',
        costMs,
        fields: { scene, provider: sel.provider, model: sel.model, mime: 主mime, bytes: 总字节, descLen: clean.length, ok: true },
      })
    }
    return { ok: true, 描述: clean, provider: sel.provider, model: sel.model }
  } catch (error) {
    const errMsg = safeStr((error && error.message) || error).slice(0, 140) || '宿主看图调用失败'
    const lv = /超时|timeout/i.test(errMsg) ? 'warn' : 'error'
    logAt(logger, lv, 'llm', `宿主看图调用失败：${errMsg}`, {
      traceId,
      event: 'llm.vision',
      costMs: elapsedMs(startedAt),
      error,
      fields: { scene, provider: sel.provider, model: sel.model, mime: 主mime, bytes: 总字节, ok: false, err: errMsg },
    })
    return { ok: false, 说: errMsg }
  }
}
