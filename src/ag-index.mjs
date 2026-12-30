import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const indexFile = join(homedir(), '.gemini/antigravity/conversation_summaries.db')
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
export const validMessage = ({ id, key, text }) =>
  [id, key].every((v) => typeof v === 'string' && uuid.test(v)) &&
  typeof text === 'string' &&
  text.trim().length > 0 &&
  text.length <= 8000 &&
  !text.includes('\0')

function read(file, fn) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    return fn(db)
  } finally {
    db.close()
  }
}

export function folders(uris) {
  if (!Array.isArray(uris) || uris.length === 0) return []
  return uris.map((uri) => {
    if (typeof uri !== 'string' || !uri.startsWith('file:///')) throw Error('Invalid workspace')
    return fileURLToPath(uri).replace(/\/$/, '')
  })
}

function entry(row, roots) {
  try {
    if (
      !row ||
      !uuid.test(row.conversation_id) ||
      !row.project_id ||
      row.project_id === 'outside-of-project'
    )
      return
    const paths = folders(JSON.parse(row.workspace_uris))
    if (!paths.length || !paths.every((dir) => roots.includes(dir))) return
    const running = row.status === 'CASCADE_RUN_STATUS_RUNNING'
    const idle = row.status === 'CASCADE_RUN_STATUS_IDLE' && !row.not_fully_idle
    return {
      id: row.conversation_id,
      title: row.title || '未命名会话',
      project: basename(paths[0]),
      root: roots.indexOf(paths[0]),
      roots: paths.map((dir) => roots.indexOf(dir)),
      projectId: row.project_id,
      paths,
      updated: Math.floor(Date.parse(row.last_modified_time.replace(' ', 'T')) / 1000) || 0,
      steps: row.step_count,
      state: idle ? '空闲' : running ? '执行中' : '状态待核实'
    }
  } catch {
    return
  }
}

const select = `SELECT s.conversation_id,s.title,s.workspace_uris,s.project_id,s.status,s.not_fully_idle,
  s.last_modified_time,s.step_count FROM conversation_summaries s
  JOIN conversations_fts f ON f.conversation_id=s.conversation_id AND f.chunk_index=-1
  WHERE f.archived=0 AND s.killed=0 AND s.parent_conversation_id='' AND s.nesting_depth=0`
function lookup(db, roots, id) {
  if (!uuid.test(id)) return
  return entry(db.prepare(select + ' AND s.conversation_id=?').get(id), roots)
}

export function listNative(roots, file = indexFile) {
  return read(file, (db) =>
    db
      .prepare(select + ' ORDER BY s.last_modified_time DESC')
      .all()
      .map((r) => entry(r, roots))
      .filter(Boolean)
      .map(({ paths, projectId, ...safe }) => safe)
  )
}
export function target(roots, id, file = indexFile) {
  return read(file, (db) => lookup(db, roots, id))
}

// The search index stores each role separately. Offsets count UTF-8 bytes,
// not JS code units. Do not mix the two bodies or infer message order by role.
export function decodeChunk(chunk) {
  const messages = []
  for (const role of ['user', 'agent']) {
    const body = Buffer.from(chunk[role + '_body'] || '')
    if (!body.length) continue
    const offsets = JSON.parse(Buffer.from(chunk[role + '_step_byte_offsets']).toString())
    if (!Array.isArray(offsets) || !offsets.length) throw Error('Missing offsets')
    for (const [i, pair] of offsets.entries()) {
      const [step, start] = pair
      const end = i + 1 < offsets.length ? offsets[i + 1][1] : body.length
      if (
        ![step, start, end].every(Number.isSafeInteger) ||
        step < chunk.chunk_first_step ||
        step > chunk.chunk_last_step ||
        start < 0 ||
        end <= start ||
        end > body.length ||
        (i === 0 && start !== 0)
      )
        throw Error('Invalid message offset')
      const text = new TextDecoder('utf-8', { fatal: true })
        .decode(body.subarray(start, end))
        .replace(/\n$/, '')
      if (text) messages.push({ step, role, text })
    }
  }
  return messages.sort((a, b) => a.step - b.step)
}

export function history(roots, id, cursor, file = indexFile) {
  return read(file, (db) => {
    const thread = lookup(db, roots, id)
    if (!thread) return
    const before = cursor == null ? Number.MAX_SAFE_INTEGER : Number(cursor)
    if (!Number.isSafeInteger(before) || before < 0) throw Error('Invalid cursor')
    const rows = db
      .prepare(
        `SELECT chunk_first_step,chunk_last_step,user_body,agent_body,
      user_step_byte_offsets,agent_step_byte_offsets FROM conversations_fts
      WHERE conversation_id=? AND chunk_index>=0 AND chunk_first_step<?
      ORDER BY chunk_index DESC`
      )
      .iterate(id, before)
    const page = []
    for (const row of rows) {
      for (const item of decodeChunk(row).reverse()) {
        if (item.step < before) page.push(item)
        if (page.length > 40) break
      }
      if (page.length > 40) break
    }
    const more = page.length > 40
    const turns = page
      .slice(0, 40)
      .reverse()
      .map(({ step, ...message }) => ({
        id: String(step),
        messages: [message]
      }))
    return {
      turns,
      next: more ? turns[0].id : null,
      queue: [],
      state: thread.state,
      revision: thread.steps
    }
  })
}
