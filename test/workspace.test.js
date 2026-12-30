import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Workspace, summarize } from '../src/workspace.js'

const id = crypto.randomUUID()
const root = '/projects/wave'
const sample = { key: crypto.randomUUID(), text: 'Keep the original context.' }

function fixture(options = {}) {
  let queue = []
  const calls = []
  const client = {
    async call(method, params) {
      calls.push({ method, params })
      switch (method) {
        case 'thread/list':
          return {
            data: [
              { id, cwd: root },
              { id: crypto.randomUUID(), cwd: root + '-other' }
            ]
          }
        case 'thread/turns/list':
          return { data: [{ id: 't', status: 'completed', items: [] }] }
        case 'thread/queue/list':
          return { data: queue }
        case 'thread/queue/add': {
          const queuedSubmission = { ...params, id: crypto.randomUUID() }
          queue.push(queuedSubmission)
          return { queuedSubmission }
        }
        case 'thread/queue/delete':
          queue = queue.filter((q) => q.id !== params.queuedSubmissionId)
          return { deleted: true }
        default:
          throw Error('unexpected request')
      }
    }
  }
  return { client, calls, w: new Workspace(client, [root], options) }
}
test('only authorized exact projects and current account can be queried', async () => {
  const { w, calls } = fixture()
  assert.equal((await w.list()).length, 1)
  assert.equal(calls[0].params.currentAccountOnly, true)
  await assert.rejects(w.read(crypto.randomUUID()), { status: 404 })
  await assert.rejects(w.send(crypto.randomUUID(), sample), { status: 404 })
  assert.ok(calls.every((x) => x.method === 'thread/list'))
})
test('cross-process interrupted status and private tool content are filtered', () => {
  const t = summarize({
    id: 't',
    status: 'interrupted',
    items: [
      { type: 'reasoning', text: 'private' },
      { type: 'userMessage', content: [{ type: 'text', text: 'hello' }] },
      { type: 'commandExecution', command: 'private' },
      { type: 'agentMessage', text: 'world' }
    ]
  })
  assert.equal(t.state, '状态待核实')
  assert.equal(t.operations, 1)
  assert.deepEqual(
    t.messages.map((m) => m.text),
    ['hello', 'world']
  )
  assert.ok(!JSON.stringify(t).includes('private'))
})
test('concurrent retries only enqueue once and never create a new thread', async () => {
  const { w, calls } = fixture()
  const [a, b] = await Promise.all([w.send(id, sample), w.send(id, sample)])
  assert.deepEqual(a, b)
  assert.equal(calls.filter((x) => x.method === 'thread/queue/add').length, 1)
  assert.equal((await w.read(id)).queue[0].mine, true)
  await assert.rejects(w.send(id, { ...sample, text: 'changed' }), { status: 409 })
  await assert.rejects(w.send(id, { ...sample, text: '  ' }), { status: 400 })
  await assert.rejects(w.startQueued(id, a.id), { status: 403 })
  await w.withdraw(id, a.id)
  assert.deepEqual((await w.read(id)).queue, [])
})
test('unknown delivery does not repeat a write', async () => {
  const { w, client } = fixture()
  const original = client.call
  let sends = 0
  client.call = async (m, p) => {
    if (m !== 'thread/queue/add') return original(m, p)
    sends++
    throw Error('timeout')
  }
  for (let i = 0; i < 2; i++) await assert.rejects(w.send(id, sample), /timeout/)
  assert.equal(sends, 1)
})
test('foreign queue items cannot be withdrawn or started', async () => {
  const { w, client } = fixture({ resume: true })
  const { queuedSubmission: q } = await client.call('thread/queue/add', {
    clientUserMessageId: 'other',
    input: []
  })
  await assert.rejects(w.withdraw(id, q.id), { status: 409 })
  await assert.rejects(w.startQueued(id, q.id), { status: 409 })
})
for (const mode of ['desktop', 'resume', 'auto'])
  test('cold recovery: ' + mode, async () => {
    const worker = new EventEmitter()
    let closed = false,
      starts = 0
    worker.connect = async () => {}
    worker.close = () => {
      closed = true
    }
    const { w, client } = fixture({ resume: true, makeWorker: () => worker })
    const q = await w.send(id, sample)
    worker.call = async (m, p) => {
      if (m === 'thread/resume') {
        assert.equal(p.sandbox, 'read-only')
        if (mode === 'desktop') throw Error('already has an active writer')
        if (mode === 'auto') await client.call('thread/queue/delete', { queuedSubmissionId: q.id })
        return { thread: { id, status: { type: 'idle' } } }
      }
      if (m === 'thread/queue/start') {
        starts++
        assert.equal(p.queuedSubmissionId, q.id)
        return {}
      }
      return client.call(m, p)
    }
    if (mode === 'desktop') {
      await assert.rejects(w.startQueued(id, q.id), { status: 409 })
      assert.equal((await w.read(id)).queue.length, 1)
    } else {
      await w.startQueued(id, q.id)
      assert.equal(closed, false)
      assert.equal(starts, mode === 'auto' ? 0 : 1)
      worker.emit('event', { method: 'turn/completed', params: { threadId: id } })
    }
    assert.equal(closed, true)
  })
