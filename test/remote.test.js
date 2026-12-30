import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { httpsFixture } from './https-fixture.js'
import { tailnetConfig } from '../src/tailnet.js'
import { launchPlan, propertyList } from '../src/launch-agent.js'
import { Devices } from '../src/pairing.js'

async function setup(t, options) {
  const app = await httpsFixture(options)
  t.after(() => app.close())
  app.pair = async (readOnly = false, remember = false, headers = {}) => {
    const { code } = await app.manage(readOnly ? '/read-only' : '/pair')
    const result = await app.call('/api/pair', {
      headers,
      data: { code, name: '我的手机', remember, readOnly: !readOnly }
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.readOnly, readOnly)
    return result
  }
  return app
}

test('HTTPS uses single-use codes, rejects replay, wrong origins and leaked bearer headers', async (t) => {
  let time = Date.now()
  const app = await setup(t, { now: () => time })
  const { call, manage } = app
  assert.deepEqual((await call('/api/connection')).body, {
    remote: true,
    device: null,
    port: Number(new URL(app.origin).port)
  })
  assert.equal((await call('/api/threads', { headers: { authorization: 'Bearer null' } })).status, 401)
  assert.equal((await call('/api/threads', { headers: { host: 'localhost' } })).status, 403)
  assert.equal((await call('/list')).status, 401)
  for (const path of ['/manifest.webmanifest', '/icon-192.png', '/icon-512.png'])
    assert.equal((await call(path)).status, 200)
  const old = await manage('/pair')
  const current = await manage('/pair')
  const pair = (data, headers) => call('/api/pair', { data, headers })
  assert.equal((await pair(old)).status, 401)
  assert.equal((await pair(current, { origin: 'https://elsewhere.test' })).status, 403)
  assert.equal((await pair(current, { origin: '' })).status, 403)
  const replies = await Promise.all([pair(current), pair(current)])
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 401])
  const expired = await manage('/pair')
  time += 300001
  assert.equal((await pair(expired)).status, 401)
  const capped = await manage('/pair')
  for (let i = 0; i < 5; i++) assert.equal((await pair({ code: 'invalid' })).status, 401)
  assert.equal((await pair(capped)).status, 401)
  const valid = await app.pair(false, true)
  assert.match(
    valid.headers['set-cookie'][0],
    /^__Host-ps_device=.+; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/
  )
  assert.equal(valid.body.digest, undefined)
  const file = join(
    app.dir,
    readdirSync(app.dir).find((name) => name.startsWith('devices-'))
  )
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(readFileSync(file, 'utf8').includes(valid.cookie.split('=')[1]), false)
  assert.equal((await manage('/list')).devices.length, 2)
  assert.equal((await call('/api/threads', { cookie: valid.cookie })).status, 200)
  time += 2592000000
  assert.equal((await call('/api/threads', { cookie: valid.cookie })).status, 401)
})

test('device permissions persist only within one scope, and logout or revocation invalidates cookies', async (t) => {
  let time = Date.now()
  const app = await setup(t, { now: () => time })
  const { call, manage } = app
  const one = await app.pair(),
    two = await app.pair(true, true)
  assert.doesNotMatch(one.headers['set-cookie'][0], /Max-Age/)
  await app.restart()
  assert.equal((await call('/api/connection', { cookie: two.cookie })).body.device.readOnly, true)
  time += 12 * 3600000 + 1
  assert.equal((await call('/api/threads', { cookie: one.cookie })).status, 401)
  const three = await app.pair()
  assert.equal((await manage('/revoke/' + two.body.id)).removed, 1)
  assert.equal((await call('/api/threads', { cookie: two.cookie })).status, 401)
  assert.equal((await call('/api/threads', { cookie: three.cookie })).status, 200)
  const logout = await call('/api/logout', { cookie: three.cookie, data: {} })
  assert.match(logout.headers['set-cookie'][0], /Max-Age=0/)
  assert.equal((await call('/api/threads', { cookie: three.cookie })).status, 401)
  const four = await app.pair()
  await app.restart('expanded')
  assert.equal((await call('/api/threads', { cookie: four.cookie })).status, 401)
  await app.restart()
  assert.equal((await call('/api/threads', { cookie: four.cookie })).status, 401)
  const code = await manage('/pair')
  await manage('/revoke/all')
  assert.equal((await call('/api/pair', { data: code })).status, 401)
})

test('private identity and read-only policies hold for both native routes and all queue actions', async (t) => {
  const id = randomUUID()
  const writes = []
  const handler = async (threadId, payload) => {
    writes.push([threadId, payload])
    return { state: 'accepted' }
  }
  const workspace = {
    roots: [],
    list: async () => [],
    send: handler,
    withdraw: handler,
    startQueued: handler,
    read: async () => ({ turns: [] })
  }
  const native = { send: handler, read: workspace.read, list: async () => ({ sessions: [] }) }
  const identity = 'mobile@example.test',
    headers = { 'tailscale-user-login': identity }
  const app = await setup(t, { workspace, native, identity })
  const { call } = app
  assert.equal((await call('/')).status, 403)
  assert.equal(
    (await call('/api/connection', { headers: { 'tailscale-user-login': 'other' } })).status,
    403
  )
  const read = await app.pair(true, false, headers)
  const write = await app.pair(false, false, headers)
  const codex = '/api/threads/' + id,
    ag = '/api/antigravity/' + id
  const access = { cookie: read.cookie, headers }
  for (const route of [codex, ag]) assert.equal((await call(route, access)).status, 200)
  for (const route of [codex + '/queue', codex + '/withdraw', codex + '/start', ag + '/send'])
    assert.equal((await call(route, { ...access, data: { text: 'disabled' } })).status, 403)
  assert.equal(writes.length, 0)
  for (const route of [codex + '/queue', ag + '/send'])
    assert.equal(
      (await call(route, { headers, cookie: write.cookie, data: { text: 'accepted' } })).status,
      202
    )
  assert.equal(writes.length, 2)
})

test('HTML, Markdown, DOCX, media and PDF pass through TLS with device-bound version tickets', async (t) => {
  const roots = []
  const app = await setup(t, { workspace: { roots, list: async () => [] } })
  const root = join(app.dir, 'project')
  mkdirSync(root)
  roots.push(root)
  const zip = new JSZip()
  zip.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>文件预览</w:t></w:r></w:p></w:body></w:document>'
  )
  for (const [path, data] of Object.entries({
    '报告.md': '# 文件预览',
    '页面.html': '<h1>文件预览</h1><script>boom()</script>',
    '报告.docx': await zip.generateAsync({ type: 'nodebuffer' }),
    '样张.png': readFileSync('public/icon-192.png'),
    '视频.mp4': '0123456789',
    '测试.pdf': '%PDF-1.7\n'
  }))
    writeFileSync(join(root, path), data)
  const { call, manage } = app
  const first = await app.pair(true),
    second = await app.pair()
  const { files } = (await call('/api/artifacts', { cookie: first.cookie })).body
  assert.equal(files.length, 6)
  const tickets = []
  for (const file of files) {
    const url = '/api/artifacts/' + file.id
    if (['markdown', 'word', 'web'].includes(file.kind)) {
      const { body } = await call(url + '/preview', { cookie: first.cookie })
      assert.match(body.html, /文件预览/)
      assert.doesNotMatch(body.html, /boom/)
    } else {
      const ticket = await call(url + '/access', { cookie: first.cookie, data: {} })
      const path = ticket.body.url
      const cookie = first.cookie + '; ' + ticket.cookie
      tickets.push({ path, cookie })
      assert.equal((await call(path, { cookie: ticket.cookie })).status, 401)
      assert.equal((await call(path, { cookie: second.cookie + '; ' + ticket.cookie })).status, 401)
      const res = await call(path, { cookie, headers: { range: 'bytes=1-4' } })
      assert.equal(res.status, 206)
      assert.deepEqual(res.body, readFileSync(join(root, file.path)).subarray(1, 5))
    }
  }
  await manage('/revoke/' + first.body.id)
  for (const { path, cookie } of tickets) assert.equal((await call(path, { cookie })).status, 401)
  assert.equal((await call('/api/artifacts', { cookie: second.cookie })).status, 200)
})

test('Tailscale preflight requires a user-owned node and avoids existing routes', () => {
  const state = {
    BackendState: 'Running',
    Self: { DNSName: 'mini.example.ts.net.', UserID: 12 },
    User: { 12: { LoginName: 'mobile@example.test' } }
  }
  assert.deepEqual(tailnetConfig(state, {}), {
    origin: 'https://mini.example.ts.net',
    identity: 'mobile@example.test'
  })
  for (const config of [
    { AllowFunnel: { 'mini:8443': true } },
    { TCP: { 443: { HTTPS: true } } },
    { Foreground: { active: { Web: { 'mini:443': {} } } } }
  ])
    assert.throws(() => tailnetConfig(state, config))
  assert.throws(() => tailnetConfig({ ...state, User: {} }, {}))
  assert.throws(() => tailnetConfig({ ...state, BackendState: 'Stopped' }, {}))
  assert.throws(() => new Devices({ origin: 'http://mobile.test' }))
})
test(
  'LaunchAgent plan requires explicit directories, validates plist and never embeds a credential',
  { skip: process.platform !== 'darwin' },
  () => {
    assert.throws(() => launchPlan([]))
    assert.throws(() => launchPlan(['/']))
    assert.throws(() => launchPlan(['.'], { origin: 'http://example.test' }))
    for (const origin of [undefined, 'https://example.test']) {
      const plan = launchPlan(['.'], { origin })
      assert.equal(plan.ProgramArguments.includes('--tailscale'), !origin)
      assert.equal(plan.EnvironmentVariables.HUB_ORIGIN, origin)
      assert.equal(plan.KeepAlive, true)
      assert.equal(plan.StandardOutPath, '/dev/null')
      assert.ok(propertyList(plan).length > 0)
      assert.doesNotMatch(JSON.stringify(plan), /Bearer |ps_device|pairingCode/)
    }
  }
)
