// Deep audit Round 4.5 Wave B2：独立表情包工作台前端回归守卫（R4-18 ~ R4-22）。
//   node --test tests/test_deep_audit_r45_fe_wb.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const html = fs.readFileSync(path.join(ROOT, 'lib', 'assets', 'meme_workbench.html'), 'utf8')

function blockBetween(text, startMarker, endMarker) {
  const a = text.indexOf(startMarker)
  assert.ok(a >= 0, `缺少标记 ${startMarker}`)
  const b = text.indexOf(endMarker, a + startMarker.length)
  assert.ok(b > a, `缺少结束标记 ${endMarker}`)
  return text.slice(a, b)
}

function snippetFrom(text, startMarker, length = 3000) {
  const idx = text.indexOf(startMarker)
  assert.ok(idx >= 0, `缺少标记 ${startMarker}`)
  return text.slice(idx, idx + length)
}

test('R4-18：编辑器会话代际防跨条目串写与同组按钮互斥禁用', () => {
  assert.match(html, /editorSessionId:\s*0/)
  const openBlock = blockBetween(html, 'function openEditor(item) {', 'function closeEditor() {')
  assert.match(openBlock, /state\.editorSessionId\s*=\s*\(Number\(state\.editorSessionId\) \|\| 0\) \+ 1/)
  const closeBlock = blockBetween(html, 'function closeEditor() {', 'function renderEditorTagChips')
  assert.match(closeBlock, /state\.editorSessionId\s*=\s*\(Number\(state\.editorSessionId\) \|\| 0\) \+ 1/)
  assert.match(closeBlock, /state\.editing = null/)
  assert.match(closeBlock, /state\.activeRedrawJobId = ''/)

  const retagBlock = blockBetween(html, 'const runSingleRetag = async (apply, btn) =>', "$('edRetagPreviewBtn').onclick")
  assert.match(retagBlock, /const sid = state\.editorSessionId/)
  assert.match(retagBlock, /previewBtn\.disabled = true/)
  assert.match(retagBlock, /applyBtn\.disabled = true/)
  assert.match(retagBlock, /previewBtn\.disabled = false/)
  assert.match(retagBlock, /applyBtn\.disabled = false/)
  const retagAwait = retagBlock.indexOf("await apiPost('/memes/retag/one'")
  const retagCheck = retagBlock.indexOf('state.editorSessionId !== sid')
  const retagWrite = retagBlock.indexOf("$('edTag').value = r.after.tag")
  assert.ok(retagAwait > 0 && retagCheck > retagAwait && retagWrite > retagCheck, '重标返回后先校验会话再回填表单')

  const deleteBlock = blockBetween(html, 'const doDelete = async (block) =>', "$('edDeleteBtn').onclick")
  assert.match(deleteBlock, /const sid = state\.editorSessionId/)
  assert.match(deleteBlock, /deleteBtn\.disabled = true/)
  assert.match(deleteBlock, /deleteBlockBtn\.disabled = true/)
  assert.match(deleteBlock, /deleteBtn\.disabled = false/)
  assert.match(deleteBlock, /deleteBlockBtn\.disabled = false/)
  const delAwait = deleteBlock.indexOf("await apiPost('/memes/delete'")
  const delCheck = deleteBlock.indexOf('state.editorSessionId !== sid')
  const delClose = deleteBlock.indexOf('closeEditor()')
  assert.ok(delAwait > 0 && delCheck > delAwait && delClose > delCheck, '删除返回后先校验会话再 closeEditor')
  assert.match(deleteBlock, /state\.selected\.delete\(`\$\{ed\.packId\}::\$\{ed\.relPath\}`\)/)

  const redrawBlock = snippetFrom(html, "$('edRedrawStartBtn').onclick", 2200)
  assert.match(redrawBlock, /const sid = state\.editorSessionId/)
  const startAwait = redrawBlock.indexOf("await apiPost('/memes/redraw/start'")
  const startCheck = redrawBlock.indexOf('state.editorSessionId !== sid')
  const startBind = redrawBlock.indexOf('state.activeRedrawJobId = r.jobId')
  assert.ok(startAwait > 0 && startCheck > startAwait && startBind > startCheck, '发起重绘返回后先校验会话再绑定 jobId')

  const commitBlock = blockBetween(html, 'const commitRedraw = async (mode, btn) =>', "$('edRedrawSaveNewBtn').onclick")
  assert.match(commitBlock, /const sid = state\.editorSessionId/)
  assert.match(commitBlock, /const jobId = state\.activeRedrawJobId/)
  assert.match(commitBlock, /saveNewBtn\.disabled = true/)
  assert.match(commitBlock, /replaceBtn\.disabled = true/)
  assert.match(commitBlock, /saveNewBtn\.disabled = false/)
  assert.match(commitBlock, /replaceBtn\.disabled = false/)
  const commitAwait = commitBlock.indexOf("await apiPost('/memes/redraw/commit'")
  const commitCheck = commitBlock.indexOf('state.editorSessionId !== sid')
  const commitToast = commitBlock.indexOf('toast(r.说')
  assert.ok(commitAwait > 0 && commitCheck > commitAwait && commitToast > commitCheck, '提交重绘返回后先校验会话')
})

test('R4-19：withToken 同源单斜杠安全写入与失效清理 DOM token', () => {
  const tokenBlock = blockBetween(html, 'let URL_TOKEN = (() => {', 'function pickErr(')
  assert.match(tokenBlock, /if \(!URL_TOKEN \|\| !full \|\| full\.includes\('token='\)\) return full/)
  const withTokenBlock = blockBetween(html, 'const withToken = (u) => {', 'function pickErr(')
  assert.match(withTokenBlock, /\/\^\\\/\(\?!\\\/\)\/\.test\(raw\)/, '仅放行单斜杠站内路径')
  assert.match(withTokenBlock, /new URL\(full, origin\)/)
  assert.match(withTokenBlock, /parsed\.origin !== origin/)
  assert.match(withTokenBlock, /parsed\.searchParams\.set\('token', URL_TOKEN\)/)
  assert.doesNotMatch(withTokenBlock, /full \+ \(full\.includes\('\?'\) \? '&' : '\?'\) \+ 'token='/)

  const notifyBlock = blockBetween(html, 'function notifyAuthExpired(status) {', 'async function apiRequest(')
  assert.match(notifyBlock, /URL_TOKEN = ''/)
  assert.match(notifyBlock, /querySelectorAll\('img\[src\]'\)/)
  assert.match(notifyBlock, /parsed\.searchParams\.delete\('token'\)/)
  assert.match(notifyBlock, /setAttribute\('src', next\)/)
  assert.match(notifyBlock, /从 DSH 设置页重新打开工作台/)
})

test('R4-20：批量重标轮询互斥/代际校验、隐藏定时器清理与跨图库追踪', () => {
  assert.match(html, /activeRetagJobId:\s*''/)
  assert.match(html, /activeRetagJobIds:\s*\[\]/)
  assert.match(html, /let retagHideTimer = null/)
  assert.match(html, /let retagPollInFlight = false/)

  const registerBlock = blockBetween(html, 'function registerRetagJob(jobId) {', 'function renderRedrawProgress(job)')
  assert.match(registerBlock, /state\.activeRetagJobIds/)
  assert.match(registerBlock, /state\.activeRetagJobId = jobId/)
  assert.match(registerBlock, /clearTimeout\(retagHideTimer\)/)
  assert.match(registerBlock, /classList\.remove\('hidden'\)/)

  const pollBlock = blockBetween(html, 'async function pollRetagStatus() {', 'async function pollBackground()')
  assert.match(pollBlock, /if \(retagPollInFlight\) return/)
  const capture = pollBlock.indexOf('const jobId = state.activeRetagJobId')
  const apiCall = pollBlock.indexOf("await apiGet('/memes/retag/status', { jobId })")
  const check = pollBlock.indexOf('if (state.activeRetagJobId !== jobId) return')
  assert.ok(capture > 0 && apiCall > capture && check > apiCall, 'await 前捕获 jobId，返回后校验当前任务未变')
  assert.match(pollBlock, /clearTimeout\(retagHideTimer\)/)
  assert.match(pollBlock, /retagHideTimer = hideTimer/)
  assert.match(pollBlock, /if \(state\.activeRetagJobId \|\| \(state\.activeRetagJobIds \|\| \[\]\)\.length\) return/)
  assert.match(pollBlock, /state\.activeRetagJobIds = remaining/)
  assert.match(pollBlock, /finally\s*\{[\s\S]{0,180}retagPollInFlight = false/)

  const cancelBlock = blockBetween(html, "$('cancelRetagBtn').onclick", '// 编辑器事件')
  assert.match(cancelBlock, /state\.activeRetagJobIds/)
  assert.match(cancelBlock, /for \(const jobId of jobIds\)/)
  assert.match(cancelBlock, /apiPost\('\/memes\/retag\/cancel', \{ jobId \}\)/)

  for (const marker of ["$('cleanSuspectBtn').onclick", "$('forceRetagPackBtn').onclick", "$('retagSelectedBtn').onclick"]) {
    const snip = snippetFrom(html, marker, 4500)
    assert.match(snip, /registerRetagJob\(r\.jobId\)/, `${marker} 应登记活跃重标任务`)
  }
})

test('R4-21：首屏切包重刷、Tabs 目标库选择保留、分页/筛选/历史并发与取消建库', () => {
  const bootBlock = blockBetween(html, 'async function boot()', 'async function checkMigration()')
  assert.match(bootBlock, /Promise\.all/)
  for (const fn of ['checkMigration', 'loadPacks', 'loadLibrary', 'loadPersonasForBatch']) {
    assert.match(bootBlock, new RegExp(fn))
  }
  const packsBlock = blockBetween(html, 'async function loadPacks()', 'function renderPackBar()')
  assert.match(packsBlock, /activePackChanged = true/)
  assert.match(packsBlock, /if \(activePackChanged\) await loadLibrary\(\)/)

  const selectsBlock = blockBetween(html, 'function renderPackSelects()', 'async function loadLibrary()')
  assert.match(selectsBlock, /for \(const selId of \['historyPackSelect', 'batchPackSelect'\]\)/)
  assert.match(selectsBlock, /const prev = sel\.value/)
  assert.match(selectsBlock, /if \(prev && ids\.includes\(prev\)\) sel\.value = prev/)
  assert.match(selectsBlock, /else sel\.value = fallbackId/)

  const libBlock = blockBetween(html, 'async function loadLibrary()', 'function renderMemeGrid()')
  assert.match(libBlock, /state\.page = Math\.max\(1, totalPages\)/)
  assert.match(libBlock, /return loadLibrary\(\)/)
  assert.match(libBlock, /if \(cur\) state\.tag = ''/)
  assert.match(libBlock, /seq !== librarySeq/)
  assert.match(libBlock, /new AbortController\(\)/)

  const deleteBlock = blockBetween(html, 'const doDelete = async (block) =>', "$('edDeleteBtn').onclick")
  assert.match(deleteBlock, /state\.selected\.delete\(`\$\{ed\.packId\}::\$\{ed\.relPath\}`\)/)

  const historyBlock = blockBetween(html, 'async function loadHistoryDraws()', '// ---------- Tab 3')
  assert.match(historyBlock, /let historySeq|const seq = \+\+historySeq/)
  assert.match(historyBlock, /new AbortController\(\)/)
  assert.match(historyBlock, /seq !== historySeq \|\| ctrl\.signal\.aborted/)
  assert.match(historyBlock, /\{ signal: ctrl\.signal \}/)

  const newPackBlock = snippetFrom(html, "$('newPackBtn').onclick", 1800)
  assert.match(newPackBlock, /const name = prompt\(/)
  assert.match(newPackBlock, /if \(name === null\) return/)
})

test('R4-22：工作台计数 Number 转义、批量表情上限与标签胶囊同步', () => {
  const packBarBlock = blockBetween(html, 'function renderPackBar()', 'function renderPackSelects()')
  assert.match(packBarBlock, /Number\(p\.count\) \|\| 0/)
  assert.match(packBarBlock, /Number\(p\.untaggedCount\) \|\| 0/)
  assert.match(packBarBlock, /Number\(p\.suspectCount\) \|\| 0/)
  assert.doesNotMatch(packBarBlock, /\$\{p\.count\}/)
  const selectsBlock = blockBetween(html, 'function renderPackSelects()', 'async function loadLibrary()')
  assert.match(selectsBlock, /Number\(p\.count\) \|\| 0/)

  const batchBlock = snippetFrom(html, "$('startBatchGenBtn').onclick", 2400)
  assert.match(batchBlock, /const prompt = \(p \|\| ''\)\.trim\(\)/)
  assert.match(batchBlock, /if \(!prompt\) continue/)
  assert.match(batchBlock, /if \(emotions\.length > 20\)/)
  assert.match(batchBlock, /disabled = true/)
  assert.match(batchBlock, /finally\s*\{[\s\S]{0,220}disabled = false/)

  const redrawBlock = blockBetween(html, 'function renderRedrawProgress(job)', 'function renderBatchMonitor(batch)')
  const fillTag = redrawBlock.indexOf("$('edTag').value = job.suggestedMeta.tag || $('edTag').value")
  const syncChips = redrawBlock.indexOf("renderEditorTagChips($('edTag').value)")
  assert.ok(fillTag > 0 && syncChips > fillTag, '自动回填 tag 后同步标签胶囊')
})
