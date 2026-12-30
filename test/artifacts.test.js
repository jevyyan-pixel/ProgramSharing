import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtemp, realpath, mkdir, writeFile, rm, link, symlink, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import JSZip from 'jszip'
import { Artifacts, scan } from '../src/artifacts.js'
import { preview } from '../src/preview.js'
import { createGateway } from '../src/http.js'

async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sharing-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const roots = [join(base, 'first'), join(base, 'second')]
  for (const dir of roots) await mkdir(dir)
  async function put(name, data = 'test', index = 0) {
    const path = join(roots[index], name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
    return path
  }
  const workspace = { roots, list: async () => [] }
  return { base, roots, put, workspace, catalog: new Artifacts(workspace) }
}

test('scan stays inside authorized directories and checks a file again just before opening', async (t) => {
  const { catalog, roots, base, put } = await fixture(t)
  const outside = join(base, 'other.txt')
  await writeFile(outside, 'outside')
  for (const name of [
    '.env.json',
    '.local/tmp.txt',
    'docs/secret.md',
    'node_modules/x/abc.js',
    'auth.json',
    'api-key.txt',
    'private/x.png',
    'logs/output.txt',
    'key.pem',
    'package-lock.json',
    'assets/bundle.min.js',
    'credentials.json'
  ])
    await put(name)
  await symlink(outside, join(roots[0], 'linked.txt'))
  await symlink(base, join(roots[0], 'alias'))
  await link(outside, join(roots[0], 'hardlink.txt'))
  const path = await put('docs/中文.MD')
  const { files } = await catalog.list()
  assert.deepEqual(
    files.map((f) => f.path),
    ['docs/中文.MD']
  )
  assert.equal(files[0].kind, 'markdown')
  assert.equal(JSON.stringify(files).includes(base), false)
  assert.equal((await scan(roots[0], 0, { budget: 1 })).partial, true)
  const f = catalog.get(files[0].id)
  await rm(path)
  await symlink(outside, path)
  await assert.rejects(catalog.open(f), { status: 409 })
  assert.equal((await catalog.list(true)).files.length, 0)
  assert.throws(() => catalog.get(f.id), { status: 404 })
})

test('associate only exact evidence from the correct tool, thread and project', async (t) => {
  const { workspace, roots, put } = await fixture(t)
  const report = await put('out/报告 (一).md')
  await put('out/报告 (一).md', 'other', 1)
  for (const path of [
    'out/index.html',
    'doc.txt',
    'ignored.py',
    'moved.js',
    'other.json',
    'deleted.css',
    'old.md',
    'new.docx',
    'plain.md'
  ])
    await put(path)
  workspace.list = async () => [{ root: 0, id: 'cx', title: 'Codex work', updated: 1 }]
  workspace.evidence = async (id) => {
    assert.equal(id, 'cx')
    return [
      {
        id: 'turn',
        items: [
          {
            type: 'agentMessage',
            text:
              '[报告](<' +
              report +
              '>) [来源](https://elsewhere/other.json) 见 ' +
              String.fromCharCode(96) +
              'doc.txt:12' +
              String.fromCharCode(96) +
              '。 index.html'
          },
          { type: 'userMessage', text: 'ignored.py' },
          { type: 'commandExecution', command: 'echo plain.md' },
          { type: 'fileChange', status: 'failed', changes: [{ path: 'ignored.py', kind: 'add' }] },
          {
            type: 'fileChange',
            status: 'completed',
            changes: [
              { kind: { type: 'add' }, path: report },
              { kind: { type: 'delete' }, path: 'deleted.css' },
              { kind: { type: 'update', movePath: 'moved.js' }, path: 'old.md' }
            ]
          }
        ]
      }
    ]
  }
  const native = {
    list: async () => ({
      sessions: [
        { root: 0, roots: [0, 1], id: 'ag1', title: 'AG', updated: 2 },
        { root: 0, id: 'ag2', title: 'AG2', updated: 1 }
      ]
    }),
    evidence: async (id) => [
      {
        id: '12',
        messages: [
          { role: 'user', text: 'new.docx' },
          {
            role: 'agent',
            text:
              id === 'ag1'
                ? '[报告](out/报告%20(一).md) [预览](out/index.html)'
                : '[报告](' + pathToFileURL(report).href + ')'
          }
        ]
      }
    ]
  }
  const catalog = new Artifacts(workspace, native)
  const { files } = await catalog.list()
  const find = (path, root = 0) => files.find((f) => f.path === path && f.root === root)
  const refs = (path) => find(path).links.map((l) => [l.id, l.reason, l.turn])
  assert.deepEqual(refs('out/报告 (一).md'), [
    ['cx', 'created', 'turn'],
    ['ag:ag2', 'referenced', '12']
  ])
  assert.deepEqual(find('out/报告 (一).md', 1).links, [])
  assert.deepEqual(refs('doc.txt'), [['cx', 'referenced', 'turn']])
  assert.deepEqual(refs('out/index.html'), [['ag:ag1', 'referenced', '12']])
  assert.deepEqual(refs('moved.js'), [['cx', 'changed', 'turn']])
  for (const path of ['ignored.py', 'other.json', 'deleted.css', 'old.md', 'new.docx', 'plain.md'])
    assert.deepEqual(refs(path), [])
  assert.equal(find('ignored.py').featured, false)
  assert.equal(find('new.docx').featured, true)
  assert.equal(find('moved.js').featured, true)
  await rename(report, join(roots[0], 'renamed.md'))
  workspace.list = async () => []
  const latest = await catalog.list(true)
  assert.equal(latest.files.find((f) => f.path === 'renamed.md').links.length, 0)
  assert.equal(latest.files.find((f) => f.path === 'moved.js').featured, false)
})

test('files survive unreadable evidence and a later scan recovers', async (t) => {
  const { workspace, put, catalog } = await fixture(t)
  await put('report.md')
  workspace.list = async () => [{ root: 0, id: 'one', title: 'one', updated: 1 }]
  workspace.evidence = async () => {
    throw Error('offline')
  }
  assert.equal((await catalog.list()).partial, true)
  workspace.evidence = async () => [{ id: 'turn', items: [{ type: 'agentMessage', text: 'report.md' }] }]
  assert.equal((await catalog.list(true)).files[0].links.length, 1)
})

test('web and markdown render local assets while dropping active content, external references and traversal', async (t) => {
  const { put, catalog } = await fixture(t)
  await put('swatch.png', 'picture')
  await put('ignore.png', 'outside', 1)
  await put('style.css', 'body{color:green;background:url(swatch.png)}')
  await put(
    'out/demo.html',
    '<link rel="stylesheet" href="/style.css"><script>alert(1)</script><a href="https://example.com/">A</a><iframe srcdoc="attack"></iframe><img onerror="boom" src="../swatch.png"><img src="../../second/ignore.png"><img src="https://example.com/sw.png"><meta http-equiv="refresh" content="1">'
  )
  await put('out/demo.md', '# 标题\n![图](../swatch.png)\n<script>alert(2)</script>')
  await put('text.txt', '<script>text</script>')
  await put('huge.txt', Buffer.alloc(2097153))
  const { files } = await catalog.list()
  const load = (path) => preview(catalog.get(files.find((f) => f.path === path).id), catalog)
  const { html } = await load('out/demo.html')
  assert.match(html, /color:green/)
  assert.equal(html.match(/data:image\/png;base64,/g).length, 2)
  assert.match(html, /default-src 'none'/)
  assert.doesNotMatch(html, /example\.com|onerror|<script|<iframe|http-equiv="refresh"|b3V0c2lkZQ==/)
  const md = (await load('out/demo.md')).html
  assert.match(md, /<h1>标题<\/h1>/)
  assert.match(md, /data:image\/png/)
  assert.doesNotMatch(md, /<script/)
  assert.deepEqual(await load('text.txt'), { text: '<script>text</script>' })
  await assert.rejects(load('huge.txt'), { status: 413 })
})

test('Word conversion preserves Chinese text and rejects non-document archives', async (t) => {
  const { catalog, put } = await fixture(t)
  const zip = new JSZip()
  zip.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>中文报告</w:t></w:r></w:p></w:body></w:document>'
  )
  await put('ok.docx', await zip.generateAsync({ type: 'nodebuffer' }))
  await put('bad.docx', 'not a zip')
  for (const item of (await catalog.list()).files) {
    const result = preview(catalog.get(item.id), catalog)
    if (item.path === 'ok.docx') assert.match((await result).html, /<p>中文报告<\/p>/)
    else await assert.rejects(result, { status: 422 })
  }
})

test('gateway binds preview, download and media ranges to the origin, file and version', async (t) => {
  const { workspace, put } = await fixture(t)
  await put('movie.mp4', '0123456789')
  await put('index.html', '<h1>首页</h1>')
  const token = crypto.randomUUID(),
    origin = 'https://viewer.test',
    auth = { authorization: 'Bearer ' + token }
  const server = createGateway(workspace, { token, origin })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const call = (path, headers = {}, method = 'GET') =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          method,
          path,
          headers: { host: 'viewer.test', ...headers }
        },
        (res) => {
          const parts = []
          res.on('data', (b) => parts.push(b))
          res.once('end', () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(parts).toString()
            })
          )
          res.once('error', reject)
        }
      )
      req.once('error', reject)
      req.end()
    })
  for (const path of ['/library.js', '/library.css', '/pdf/pdf.mjs', '/pdf/pdf.worker.mjs'])
    assert.equal((await call(path)).status, 200)
  const base = '/api/artifacts'
  assert.equal((await call(base)).status, 401)
  const { files, revision } = JSON.parse((await call(base, auth)).body)
  assert.deepEqual(JSON.parse((await call(base + '?since=' + revision, auth)).body), { unchanged: true })
  const prefix = (kind) => base + '/' + files.find((f) => f.kind === kind).id
  const page = prefix('web'),
    video = prefix('video')
  assert.equal((await call(page + '/preview')).status, 401)
  assert.match((await call(page + '/preview', auth)).body, /首页/)
  const raw = await call(page + '/file', auth)
  assert.match(raw.headers['content-disposition'], /^attachment/)
  assert.match(raw.headers['content-security-policy'], /sandbox/)
  assert.equal((await call(video + '/file')).status, 401)
  assert.equal((await call(video + '/access', auth, 'POST')).status, 403)
  assert.equal(
    (await call(video + '/access', { ...auth, origin: 'https://other.test' }, 'POST')).status,
    403
  )
  const ticket = await call(video + '/access', { ...auth, origin }, 'POST')
  const { url } = JSON.parse(ticket.body)
  assert.equal(url, video + '/file')
  const receipt = ticket.headers['set-cookie'][0]
  assert.match(receipt, /HttpOnly; SameSite=Strict; Path=/)
  assert.ok(receipt.endsWith(url + '; Secure'))
  const cookie = receipt.split(';')[0]
  assert.equal((await call(page + '/file', { cookie })).status, 401)
  assert.equal((await call(base, { cookie })).status, 401)
  assert.equal((await call(url, { cookie, host: 'other.test' })).status, 403)
  const head = await call(url, { cookie }, 'HEAD')
  assert.equal(head.headers['content-length'], '10')
  assert.equal(head.body, '')
  assert.equal(head.headers['content-type'], 'video/mp4')
  assert.equal(head.headers['accept-ranges'], 'bytes')
  const slice = await call(url, { cookie, range: 'bytes=2-5' })
  assert.equal(slice.status, 206)
  assert.equal(slice.body, '2345')
  assert.equal(slice.headers['content-range'], 'bytes 2-5/10')
  assert.equal((await call(url, { cookie, range: 'bytes=-2' })).body, '89')
  assert.equal((await call(url, { cookie, range: 'bytes=7-' })).body, '789')
  for (const range of ['bytes=10-', 'bytes=-0', 'bytes=0-2,4-5', 'bytes=5-2'])
    assert.equal((await call(url, { cookie, range })).status, 416)
  assert.match(
    (await call(url + '?download=1', { cookie })).headers['content-disposition'],
    /^attachment/
  )
  await put('movie.mp4', 'updated')
  assert.equal((await call(url, { cookie })).status, 409)
  assert.notEqual(
    JSON.parse((await call(base + '?refresh=1&since=' + revision, auth)).body).revision,
    revision
  )
  assert.equal((await call(url, { cookie })).status, 409)
  assert.equal((await call(url, auth)).body, 'updated')
})
