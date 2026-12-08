// lib/bili_qr.js 单测：纯 JS QR Code 矩阵 / SVG 编码 + B 站官方扫码全状态机（mock fetch，绝不访问真网、绝不写用户真实凭据）

import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  generateQrMatrix,
  renderQrSvg,
  startBiliQrSession,
  pollBiliQrSession,
  checkBiliLoginStatus,
} from '../lib/bili_qr.js'

const tempHome = mkdtempSync(join(tmpdir(), 'dsh-bili-qr-test-'))

after(() => {
  rmSync(tempHome, { recursive: true, force: true })
})

test('generateQrMatrix & renderQrSvg：短串到 B 站长登录 URL 均生成合法 QR 矩阵与 SVG Data URL', () => {
  const short = generateQrMatrix('hello')
  assert.equal(short.version, 1)
  assert.equal(short.size, 21)
  // 校验左上角 7x7 Finder 外框与中心 3x3 实心块
  for (let i = 0; i < 7; i++) {
    assert.equal(short.matrix[0][i], 1)
    assert.equal(short.matrix[6][i], 1)
    assert.equal(short.matrix[i][0], 1)
    assert.equal(short.matrix[i][6], 1)
  }
  assert.equal(short.matrix[3][3], 1)

  const biliUrl = 'https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1&qrcode_key=0123456789abcdef0123456789abcdef&from=main-fe-header'
  const qr = renderQrSvg(biliUrl)
  assert.ok(qr.version >= 6 && qr.version <= 10)
  assert.match(qr.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(qr.svgDataUrl, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/)
})

test('startBiliQrSession & pollBiliQrSession：覆盖等待/已扫/过期/确认落盘与零敏感泄露', async () => {
  const fakeUrl = 'https://passport.bilibili.com/h5-app/passport/login/scan?qrcode_key=demo_key_123'
  const start = await startBiliQrSession({
    fetcher: async () => new Response(JSON.stringify({
      code: 0,
      data: { url: fakeUrl, qrcode_key: 'demo_key_123' },
    }), { status: 200 }),
  })
  assert.equal(start.ok, true)
  assert.equal(start.qrcodeKey, 'demo_key_123')
  assert.match(start.svgDataUrl, /^data:image\/svg\+xml;base64,/)

  // 1. 等待扫码 (86101)
  const w = await pollBiliQrSession('demo_key_123', {
    dshHome: tempHome,
    skipCli: true,
    fetcher: async () => new Response(JSON.stringify({ code: 0, data: { code: 86101 } }), { status: 200 }),
  })
  assert.equal(w.ok, true)
  assert.equal(w.status, 'waiting')

  // 2. 已扫码待确认 (86090)
  const sc = await pollBiliQrSession('demo_key_123', {
    dshHome: tempHome,
    skipCli: true,
    fetcher: async () => new Response(JSON.stringify({ code: 0, data: { code: 86090 } }), { status: 200 }),
  })
  assert.equal(sc.status, 'scanned')

  // 3. 过期 (86038)
  const exp = await pollBiliQrSession('demo_key_123', {
    dshHome: tempHome,
    skipCli: true,
    fetcher: async () => new Response(JSON.stringify({ code: 0, data: { code: 86038 } }), { status: 200 }),
  })
  assert.equal(exp.status, 'expired')

  // 4. 确认登录 (0) → 写入 credential.json，且返回值严禁包含任何 Cookie 原文
  const credFile = join(tempHome, 'bili-humanism', 'credential.json')
  const confirmed = await pollBiliQrSession('demo_key_123', {
    dshHome: tempHome,
    credFile,
    skipCli: true,
    fetcher: async (u) => {
      const url = String(u)
      if (url.includes('/qrcode/poll')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            code: 0,
            refresh_token: 'rt_secret_999',
            url: 'https://www.bilibili.com/?SESSDATA=sd_secret_abc&bili_jct=jct_secret_xyz&DedeUserID=123456',
          },
        }), { status: 200 })
      }
      if (url.includes('/finger/spi')) {
        return new Response(JSON.stringify({ code: 0, data: { b_3: 'buvid3_demo_001' } }), { status: 200 })
      }
      if (url.includes('/web-interface/nav')) {
        return new Response(JSON.stringify({ code: 0, data: { isLogin: true, mid: 123456, uname: '测试UP' } }), { status: 200 })
      }
      throw new Error(`unexpected url: ${url}`)
    },
  })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.uname, '测试UP')
  assert.equal(confirmed.hasRefreshToken, true)
  // 严防把 SESSDATA / refresh_token 原文漏进接口响应
  const respText = JSON.stringify(confirmed)
  assert.doesNotMatch(respText, /sd_secret_abc|rt_secret_999|jct_secret_xyz/)

  assert.equal(existsSync(credFile), true)
  const saved = JSON.parse(readFileSync(credFile, 'utf8'))
  assert.equal(saved.sessdata, 'sd_secret_abc')
  assert.equal(saved.buvid3, 'buvid3_demo_001')
  assert.equal(saved.refresh_token, 'rt_secret_999')

  // 5. checkBiliLoginStatus 读取已落盘凭据并校验在线
  const st = await checkBiliLoginStatus({
    dshHome: tempHome,
    credFile,
    skipCli: true,
    fetcher: async () => new Response(JSON.stringify({ code: 0, data: { isLogin: true, mid: 123456, uname: '测试UP' } }), { status: 200 }),
  })
  assert.equal(st.ok, true)
  assert.equal(st.loggedIn, true)
  assert.equal(st.uname, '测试UP')
  assert.equal(st.hasRefreshToken, true)
  assert.doesNotMatch(JSON.stringify(st), /sd_secret_abc|rt_secret_999/)
})
