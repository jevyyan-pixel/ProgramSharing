import { basename } from 'node:path'
import { Codex } from './rpc.js'

export class Problem extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const textOf = (content) =>
  content
    .filter((x) => x.type === 'text')
    .map((x) => x.text)
    .join('\n')
const statuses = { completed: '本轮完成', failed: '执行失败', inProgress: '执行中' }

export function summarize(turn) {
  // A different process can see an active turn as interrupted with no end time.
  const state =
    turn.status === 'interrupted' && turn.completedAt ? '已中断' : statuses[turn.status] || '状态待核实'
  const messages = []
  let operations = 0
  for (const item of turn.items) {
    if (item.type === 'userMessage')
      messages.push({ role: 'user', text: textOf(item.content) || '附件消息' })
    else if (item.type === 'agentMessage') messages.push({ role: 'agent', text: item.text })
    else if (['commandExecution', 'mcpToolCall', 'fileChange', 'webSearch'].includes(item.type))
      operations++
  }
  return { id: turn.id, time: turn.startedAt, messages, operations, state }
}

export class Workspace {
  #requests = new Map()
  #starting = new Set()
  #workers = new Map()
  constructor(client, roots, { resume = false, makeWorker = () => new Codex() } = {}) {
    this.client = client
    this.roots = roots
    this.resume = resume
    this.makeWorker = makeWorker
  }
  async list(id) {
    const rows = []
    let cursor
    do {
      const page = await this.client.call('thread/list', {
        currentAccountOnly: true,
        cwd: this.roots,
        archived: false,
        limit: 100,
        sortKey: 'updated_at',
        cursor,
        ...(id ? { includedThreadIds: [id] } : {})
      })
      for (const t of page.data) {
        const index = this.roots.indexOf(t.cwd)
        if (index < 0 || (id && t.id !== id)) continue
        rows.push({
          id: t.id,
          project: basename(t.cwd),
          root: index,
          updated: t.updatedAt,
          title: t.name || t.preview?.split('\n')[0].slice(0, 72) || '未命名会话'
        })
      }
      cursor = page.nextCursor
    } while (cursor && !id)
    return rows
  }
  async authorize(id) {
    if (!uuid.test(id) || !(await this.list(id)).length) throw new Problem(404, '会话不可用')
  }
  // Only called for entries just returned by the current-account project list.
  async evidence(threadId) {
    const { data } = await this.client.call('thread/turns/list', {
      threadId,
      limit: 30,
      itemsView: 'full',
      sortDirection: 'desc'
    })
    return data
  }
  async read(threadId, cursor) {
    await this.authorize(threadId)
    const page = await this.client.call('thread/turns/list', {
      threadId,
      cursor: cursor || undefined,
      limit: 10,
      itemsView: 'full',
      sortDirection: 'desc'
    })
    const turns = page.data.map(summarize).reverse()
    const result = { turns, next: page.nextCursor || null }
    if (!cursor) {
      const queue = await this.client.call('thread/queue/list', { threadId, limit: 100 })
      result.queue = queue.data.map((q) => ({
        id: q.id,
        text: textOf(q.input),
        mine: this.#requests.get(q.clientUserMessageId)?.threadId === threadId
      }))
      result.canResume =
        this.resume &&
        !this.#workers.has(threadId) &&
        queue.data.length === 1 &&
        result.queue[0].mine &&
        page.data[0]?.status === 'completed'
      result.working = this.#workers.has(threadId)
    }
    return result
  }
  async send(threadId, { key, text }) {
    if (
      typeof key !== 'string' ||
      !uuid.test(key) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 8000
    )
      throw new Problem(400, '请填写 1–8000 字')
    await this.authorize(threadId)
    const previous = this.#requests.get(key)
    if (previous) {
      if (previous.threadId !== threadId || previous.text !== text)
        throw new Problem(409, '提交标识冲突')
      return previous.promise
    }
    // Keep uncertain results too. A lost RPC acknowledgement must never cause an automatic resend.
    const promise = this.client
      .call('thread/queue/add', {
        threadId,
        clientUserMessageId: key,
        input: [{ type: 'text', text }]
      })
      .then(({ queuedSubmission: q }) => ({ id: q.id, state: 'queued' }))
    this.#requests.set(key, { threadId, text, promise })
    if (this.#requests.size > 1000) this.#requests.delete(this.#requests.keys().next().value)
    return promise
  }
  async withdraw(threadId, queueId) {
    await this.authorize(threadId)
    const { data } = await this.client.call('thread/queue/list', { threadId, limit: 100 })
    const q = data.find((item) => item.id === queueId)
    if (!q || this.#requests.get(q.clientUserMessageId)?.threadId !== threadId)
      throw new Problem(409, '消息已离队或不属于本次连接')
    const { deleted } = await this.client.call('thread/queue/delete', {
      threadId,
      queuedSubmissionId: queueId
    })
    if (!deleted) throw new Problem(409, '消息已离队，请核对会话')
    return { state: 'withdrawn' }
  }
  async startQueued(threadId, queueId) {
    if (!this.resume) throw new Problem(403, '本机未启用恢复功能')
    await this.authorize(threadId)
    if (this.#starting.has(threadId) || this.#workers.has(threadId))
      throw new Problem(409, '请等待当前操作结束')
    this.#starting.add(threadId)
    const worker = this.makeWorker()
    const release = () => {
      this.#workers.delete(threadId)
      worker.close()
    }
    try {
      const page = await this.client.call('thread/turns/list', {
        threadId,
        limit: 1,
        sortDirection: 'desc'
      })
      const { data } = await this.client.call('thread/queue/list', { threadId, limit: 2 })
      if (
        page.data[0]?.status !== 'completed' ||
        data.length !== 1 ||
        data[0].id !== queueId ||
        this.#requests.get(data[0].clientUserMessageId)?.threadId !== threadId
      )
        throw new Problem(409, '队列或会话状态已变化，请刷新核对')
      await worker.connect()
      worker.once('disconnect', () => {
        if (this.#workers.get(threadId) === worker) this.#workers.delete(threadId)
      })
      worker.on('event', ({ method, params }) => {
        if (method === 'turn/completed' && params.threadId === threadId) release()
      })
      this.#workers.set(threadId, worker)
      const { thread } = await worker.call('thread/resume', {
        threadId,
        excludeTurns: true,
        sandbox: 'read-only',
        approvalPolicy: 'on-request'
      })
      if (thread.id !== threadId) throw new Problem(409, '会话不匹配')
      // On some builds, resume itself dequeues the head. Never start twice or
      // terminate a worker just because the auto-start won this race.
      const pending = async () =>
        (await worker.call('thread/queue/list', { threadId, limit: 2 })).data.some(
          (item) => item.id === queueId
        )
      if (thread.status.type === 'idle' && (await pending())) {
        try {
          await worker.call('thread/queue/start', { threadId, queuedSubmissionId: queueId })
        } catch (err) {
          if (await pending()) throw err
        }
      }
      return { state: 'submitted' }
    } catch (error) {
      release()
      if (error.message.includes('active writer'))
        throw new Problem(409, '桌面端正在持有该会话。消息仍可能在队列中，请先核对。')
      throw error
    } finally {
      this.#starting.delete(threadId)
    }
  }
  close() {
    for (const worker of this.#workers.values()) worker.close()
  }
}
