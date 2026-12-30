// Runs only as an Antigravity-managed Sidecar. No HTTP listener on a network interface.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createServer, get } from 'node:http'
import { chmodSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { folders, target, validMessage } from './ag-index.mjs'

const run = promisify(execFile)
async function agentapi(args) {
  const { stdout } = await run('agentapi', args, {
    timeout: 12000,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8'
  })
  return JSON.parse(stdout).response
}

export function dispatcher(db, lookup, invoke = agentapi) {
  db.exec(`CREATE TABLE IF NOT EXISTS receipts (
    key TEXT PRIMARY KEY, digest TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL
  ); DELETE FROM receipts WHERE created < unixepoch()-604800`)
  const active = new Set()
  return async (data) => {
    if (!data || !validMessage(data) || !Number.isSafeInteger(data.revision)) return 'invalid'
    const { id, text, key, revision } = data
    const thread = lookup(id)
    if (!thread) return 'denied'
    const digest = createHash('sha256')
      .update(JSON.stringify([id, text]))
      .digest('hex')
    const old = db.prepare('SELECT digest,state FROM receipts WHERE key=?').get(key)
    if (old) return old.digest === digest ? old.state : 'conflict'
    if (active.has(id) || thread.state !== '空闲' || thread.steps !== revision) return 'busy'
    active.add(id)
    try {
      const result = await invoke(['get-conversation-metadata', id])
      const meta = result?.conversationMetadata?.metadata
      if (
        !meta ||
        meta.rootConversationId !== id ||
        meta.parentConversationId ||
        meta.projectId !== thread.projectId
      )
        return 'denied'
      const paths = folders(meta.workspaceUris)
      if (paths.length !== thread.paths.length || !paths.every((p) => thread.paths.includes(p)))
        return 'scope'
      const fresh = lookup(id)
      if (
        fresh?.state !== '空闲' ||
        fresh.steps !== revision ||
        fresh.projectId !== thread.projectId ||
        JSON.stringify(fresh.paths) !== JSON.stringify(thread.paths)
      )
        return 'busy'
      // Reserve before sending. Timeout or restart must never replay an ambiguous request.
      db.prepare("INSERT INTO receipts VALUES (?,?,'unknown',unixepoch())").run(key, digest)
      try {
        const { sendMessage } = await invoke(['send-message', '--as-user', id, text])
        if (sendMessage?.recipientId !== id || sendMessage.content !== text) return 'unknown'
        db.prepare("UPDATE receipts SET state='accepted' WHERE key=?").run(key)
        return 'accepted'
      } catch {
        return 'unknown'
      }
    } catch {
      return 'unavailable'
    } finally {
      active.delete(id)
    }
  }
}

export function bridgeServer(dispatch, lookup) {
  return createServer(async (req, res) => {
    const end = (state) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ state }))
    }
    try {
      if (req.method === 'GET' && req.url === '/health') return end('ready')
      if (req.method !== 'POST' || !['/send', '/can-send'].includes(req.url)) return end('invalid')
      const parts = []
      let size = 0
      for await (const part of req) {
        size += part.length
        if (size > 36000) return end('invalid')
        parts.push(part)
      }
      const data = JSON.parse(Buffer.concat(parts))
      if (req.url === '/can-send') return end(lookup(data.id) ? 'ready' : 'denied')
      end(await dispatch(data))
    } catch {
      end('unavailable')
    }
  })
}

async function start() {
  process.umask(0o077)
  if (!process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) throw Error('Sidecar required')
  const folder = import.meta.dirname
  const { roots } = JSON.parse(readFileSync(join(folder, 'scope.json'), 'utf8'))
  const socket = join(folder, 'bridge.sock')
  const info = lstatSync(folder)
  if (info.uid !== process.getuid() || info.mode & 0o077) throw Error('Private directory required')
  if (lstatSync(socket, { throwIfNoEntry: false })) {
    const stale = await new Promise((resolve) => {
      get({ socketPath: socket, path: '/health' }, (res) => {
        res.resume()
        resolve(false)
      }).on('error', (e) => resolve(e.code === 'ECONNREFUSED'))
    })
    if (!stale || !lstatSync(socket).isSocket()) throw Error('Already running')
    unlinkSync(socket)
  }
  const receipts = new DatabaseSync(join(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR, 'receipts.sqlite'))
  const lookup = (id) => target(roots, id)
  const server = bridgeServer(dispatcher(receipts, lookup), lookup)
  server.listen(socket, () => chmodSync(socket, 0o600))
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => server.close(() => receipts.close()))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await start()
