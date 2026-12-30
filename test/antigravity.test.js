import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { history, listNative, target, decodeChunk } from '../src/ag-index.mjs'
import { dispatcher, bridgeServer } from '../src/ag-bridge.mjs'
import { Antigravity, request } from '../src/ag-client.js'
import { Artifacts } from '../src/artifacts.js'
import { pathToFileURL } from 'node:url'
import { createGateway } from '../src/http.js'

const id = crypto.randomUUID()
const workspaceUris = ['file:///projects/%E7%A4%BA%E4%BE%8B']
const roots = ['/projects/示例']
const meta = { rootConversationId: id, projectId: 'project', workspaceUris }
const message = { id, key: crypto.randomUUID(), revision: 44, text: '请继续 🚀\n下一步' }
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ps-ag-'))
  const file = join(dir, 'stub.db')
  const db = new DatabaseSync(file)
  const receipts = new DatabaseSync(join(dir, 'receipts.sqlite'))
  t.after(() => {
    db.close()
    receipts.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(`CREATE TABLE conversation_summaries(conversation_id,title,workspace_uris,project_id,status,
    not_fully_idle,last_modified_time,step_count,killed,parent_conversation_id,nesting_depth);
    CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,chunk_index UNINDEXED,
      chunk_first_step UNINDEXED,chunk_last_step UNINDEXED,user_body,agent_body,
      user_step_byte_offsets UNINDEXED,agent_step_byte_offsets UNINDEXED, archived UNINDEXED);`)
  db.prepare(
    `INSERT INTO conversation_summaries VALUES (?, '示例', ?, 'project',
    'CASCADE_RUN_STATUS_IDLE',0,'2026-12-30 10:00:00.000000+00:00',44,0,'',0)`
  ).run(id, JSON.stringify(workspaceUris))
  const insert = db.prepare('INSERT INTO conversations_fts VALUES(?,?,?,?,?,?,?,?,?)')
  insert.run(id, -1, 0, 0, '', '', null, null, 0)
  for (let i = 0; i < 44; i += 4) {
    const a = '你好 ' + i + ' ✨\n',
      b = '回复 ' + (i + 1) + '\n'
    const offsets = (n, str) =>
      Buffer.from(
        JSON.stringify([
          [n, 0],
          [n + 2, Buffer.byteLength(str)]
        ])
      )
    insert.run(id, i / 4, i, i + 3, a + '继续\n', b + '好的\n', offsets(i, a), offsets(i + 1, b), 0)
  }
  const lookup = (key) => target(roots, key, file)
  const calls = []
  async function invoke(args) {
    calls.push(args)
    if (args[0] === 'get-conversation-metadata') return { conversationMetadata: { metadata: meta } }
    return { sendMessage: { recipientId: args[2], content: args[3] } }
  }
  return { db, file, lookup, receipts, invoke, calls, dir }
}
test('project scoping hides standalone, partially allowed, archived and nested sessions', (t) => {
  const { file, db } = setup(t)
  const [entry] = listNative(roots, file)
  assert.equal(entry.project, '示例')
  assert.equal(entry.paths, undefined)
  assert.equal(history(['/projects'], id, null, file), undefined)
  for (const stmt of [
    "UPDATE conversation_summaries SET workspace_uris=''",
    "UPDATE conversation_summaries SET project_id='outside-of-project'",
    'UPDATE conversation_summaries SET workspace_uris=\'["file:///projects/示例","file:///other"]\'',
    'UPDATE conversation_summaries SET nesting_depth=1',
    'UPDATE conversation_summaries SET killed=1',
    'UPDATE conversations_fts SET archived=1'
  ]) {
    db.exec('BEGIN;' + stmt + ';COMMIT')
    assert.deepEqual(listNative(roots, file), [])
    assert.equal(history(roots, id, null, file), undefined)
    db.prepare(
      "UPDATE conversation_summaries SET nesting_depth=0,killed=0,workspace_uris=?,project_id='project'"
    ).run(JSON.stringify(workspaceUris))
  }
})
test('UTF-8 byte offsets restore message order and 40-message pagination', (t) => {
  const { file } = setup(t)
  const latest = history(roots, id, null, file)
  assert.equal(latest.turns.length, 40)
  assert.equal(latest.next, '4')
  const first = history(roots, id, latest.next, file)
  assert.equal(first.next, null)
  assert.deepEqual(
    first.turns.map((turn) => turn.messages[0].text),
    ['你好 0 ✨', '回复 1', '继续', '好的']
  )
  assert.deepEqual(
    first.turns.map((turn) => turn.messages[0].role),
    ['user', 'agent', 'user', 'agent']
  )
  assert.deepEqual(
    [...first.turns, ...latest.turns].map((turn) => Number(turn.id)),
    Array.from({ length: 44 }, (_, i) => i)
  )
  assert.throws(() =>
    decodeChunk({
      chunk_first_step: 0,
      chunk_last_step: 1,
      user_body: '你好',
      user_step_byte_offsets: '[[0,0],[1,1]]'
    })
  )
})
test('enforces exact native ID, project and workspace before invoking send', async (t) => {
  const { receipts, lookup } = setup(t)
  for (const [override, result] of [
    [{ rootConversationId: crypto.randomUUID() }, 'denied'],
    [{ parentConversationId: 'other' }, 'denied'],
    [{ projectId: 'different' }, 'denied'],
    [{ workspaceUris: ['file:///elsewhere'] }, 'scope']
  ]) {
    let count = 0
    const send = dispatcher(receipts, lookup, async (args) => {
      count++
      assert.equal(args[0], 'get-conversation-metadata')
      return { conversationMetadata: { metadata: { ...meta, ...override } } }
    })
    assert.equal(await send(message), result)
    assert.equal(count, 1)
  }
})
test('changed, busy, foreign or invalid conversations never submit text', async (t) => {
  const { db, receipts, lookup, invoke, calls } = setup(t)
  const send = dispatcher(receipts, lookup, invoke)
  assert.equal(await send({ ...message, text: '\0' }), 'invalid')
  assert.equal(await send({ ...message, id: crypto.randomUUID() }), 'denied')
  assert.equal(await send({ ...message, revision: 42 }), 'busy')
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_RUNNING'")
  assert.equal(await send(message), 'busy')
  assert.equal(calls.length, 0)
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE'")
  const change = dispatcher(receipts, lookup, async (args) => {
    db.exec('UPDATE conversation_summaries SET step_count=45')
    return invoke(args)
  })
  assert.equal(await change(message), 'busy')
  assert.equal(calls.length, 1)
})
test('persistent receipts prevent duplicate dispatch, including after a lost response', async (t) => {
  const { receipts, lookup, invoke, calls } = setup(t)
  const send = dispatcher(receipts, lookup, invoke)
  assert.equal(await send(message), 'accepted')
  const restart = dispatcher(receipts, lookup, invoke)
  assert.equal(await restart(message), 'accepted')
  assert.equal(await restart({ ...message, text: '另一个指令' }), 'conflict')
  assert.deepEqual(calls, [
    ['get-conversation-metadata', id],
    ['send-message', '--as-user', id, message.text]
  ])
  const pending = { ...message, key: crypto.randomUUID() }
  const fail = dispatcher(receipts, lookup, async (args) => {
    if (args[0] === 'send-message') throw Error('lost acknowledgement')
    return invoke(args)
  })
  assert.equal(await fail(pending), 'unknown')
  assert.equal(await restart(pending), 'unknown')
  assert.equal(calls.length, 3)
  assert.ok(!JSON.stringify(receipts.prepare('SELECT * FROM receipts').all()).includes('请继续'))
})
test('one outstanding native submission at a time, incorrect receipt fails closed', async (t) => {
  const { receipts, lookup, invoke } = setup(t)
  const send = dispatcher(receipts, lookup, async (args) =>
    args[0] === 'send-message'
      ? { sendMessage: { recipientId: crypto.randomUUID(), content: message.text } }
      : invoke(args)
  )
  const active = send(message)
  assert.equal(await send({ ...message, key: crypto.randomUUID() }), 'busy')
  assert.equal(await active, 'unknown')
})
test('offline sidecar preserves read access but does not accept messages', async (t) => {
  const { file, dir } = setup(t)
  const ag = new Antigravity(roots, {
    file,
    bridge: (path, data) => request(path, data, join(dir, 'missing.sock'))
  })
  assert.equal((await ag.read(id)).canSend, false)
  await assert.rejects(ag.send(id, message), { status: 503 })
  await assert.rejects(ag.send(crypto.randomUUID(), message), { status: 404 })
})
test('authenticated HTTP → private socket → agentapi, never routes through Codex', async (t) => {
  const { dir, file, receipts, lookup, invoke, calls } = setup(t)
  const socket = join(dir, 'bridge.sock')
  const side = bridgeServer(dispatcher(receipts, lookup, invoke), lookup).listen(socket)
  await once(side, 'listening')
  const ag = new Antigravity(roots, { file, bridge: (path, data) => request(path, data, socket) })
  const origin = 'https://example.test',
    token = crypto.randomUUID()
  const web = createGateway({ list: async () => [] }, { origin, token, native: ag }).listen(
    0,
    '127.0.0.1'
  )
  await once(web, 'listening')
  t.after(() => {
    web.close()
    side.close()
  })
  const { request: send } = await import('node:http')
  const call = (path, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = send(
        {
          host: '127.0.0.1',
          port: web.address().port,
          path,
          method: body ? 'POST' : 'GET',
          headers: {
            origin,
            host: 'example.test',
            authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            ...headers
          }
        },
        (res) => {
          let data = ''
          res.on('data', (chunk) => (data += chunk))
          res.on('end', () => resolve([res.statusCode, JSON.parse(data)]))
        }
      )
      req.on('error', reject)
      req.end(body && JSON.stringify(body))
    })
  const url = '/api/antigravity/' + id
  assert.equal((await call('/api/threads'))[1].native.online, true)
  assert.equal((await call(url))[1].canSend, true)
  assert.equal((await call(url + '/send', message, { origin: 'https://other.test' }))[0], 403)
  assert.equal((await call(url + '/send', message, { authorization: 'invalid' }))[0], 401)
  assert.equal((await call(url + '/queue', message))[0], 404)
  assert.deepEqual(await call(url + '/send', { ...message, id: crypto.randomUUID() }), [
    202,
    { state: 'accepted' }
  ])
  assert.deepEqual(calls.at(-1), ['send-message', '--as-user', id, message.text])
})

test('the read-only Antigravity index links a local file to the exact reply step without a Sidecar', async (t) => {
  const { db, file, dir } = setup(t)
  const roots = [realpathSync(dir)]
  db.prepare('UPDATE conversation_summaries SET workspace_uris=?').run(
    JSON.stringify([pathToFileURL(roots[0]).href])
  )
  const text = '[交付文档](交付.md)\n'
  db.prepare(
    'UPDATE conversations_fts SET agent_body=?,agent_step_byte_offsets=? WHERE chunk_index=10'
  ).run(
    text + '下一步\n',
    Buffer.from(
      JSON.stringify([
        [41, 0],
        [43, Buffer.byteLength(text)]
      ])
    )
  )
  writeFileSync(join(dir, '交付.md'), '# 交付')
  const native = new Antigravity(roots, { file, bridge: async () => null })
  const catalog = new Artifacts({ roots, list: async () => [] }, native)
  const { files } = await catalog.list()
  assert.deepEqual(files[0].links, [{ id: 'ag:' + id, title: '示例', turn: '41', reason: 'referenced' }])
  db.exec('UPDATE conversations_fts SET archived=1')
  assert.deepEqual((await catalog.list(true)).files[0].links, [])
})
