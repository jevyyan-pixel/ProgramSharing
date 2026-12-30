import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createGateway } from '../src/http.js'
import { projects, summaries } from '../src/antigravity.js'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

test('requires a bearer code, exact host and same-origin POST', async (t) => {
  const token = crypto.randomUUID()
  const origin = 'https://workspace.example'
  const server = createGateway(
    { list: async () => [], send: async () => ({ state: 'queued' }) },
    { token, origin }
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const { request } = await import('node:http')
  const get = (path, method = 'GET', headers = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path,
          method,
          headers: {
            host: 'workspace.example',
            authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            ...headers
          }
        },
        (res) => {
          res.resume()
          resolve(res.statusCode)
        }
      )
      req.on('error', reject)
      req.end(method === 'POST' ? '{}' : undefined)
    })
  for (const asset of ['/', '/app.js', '/app.css', '/markdown.js']) assert.equal(await get(asset), 200)
  assert.equal(await get('/api/threads'), 200)
  assert.equal(await get('/api/threads', 'GET', { authorization: 'bad' }), 401)
  assert.equal(await get('/api/threads', 'GET', { host: 'elsewhere.example' }), 403)
  assert.equal(await get('/.local/config'), 404)
  const url = '/api/threads/' + crypto.randomUUID() + '/queue'
  assert.equal(await get(url, 'POST'), 403)
  assert.equal(await get(url, 'POST', { origin: 'https://elsewhere.example' }), 403)
  assert.equal(await get(url, 'POST', { origin }), 202)
})
test('Antigravity exposes names and exact-root summaries without previews or secrets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ps-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'a.json'), JSON.stringify({ name: 'Demo', id: 'p', grants: 'private' }))
  await writeFile(join(dir, 'b.json'), '{')
  assert.deepEqual(await projects(dir), ['Demo'])
  const path = join(dir, 'sample.db')
  const db = new DatabaseSync(path)
  db.exec(
    'CREATE TABLE conversation_summaries(title,workspace_uris,step_count,last_modified_time,preview)'
  )
  for (const uris of ['["file:///demo"]', '["file:///demo","file:///elsewhere"]', 'malformed'])
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)').run(
      'Demo',
      uris,
      2,
      20,
      'private'
    )
  db.close()
  assert.deepEqual(await summaries(['/demo'], path), [
    { project: 'demo', title: 'Demo', steps: 2, updated: 20 }
  ])
})
