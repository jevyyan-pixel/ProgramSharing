import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { readdir, readFile } from 'node:fs/promises'

// Explicit opt-in: expose names only. A project config is not evidence of a live session.
export async function projects(dir = join(homedir(), '.gemini', 'config', 'projects')) {
  let files
  try {
    files = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const names = []
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue
    try {
      const { name, id } = JSON.parse(await readFile(join(dir, file.name), 'utf8'))
      if (typeof id === 'string' && id && typeof name === 'string' && name.trim())
        names.push(name.trim())
    } catch {
      /* ignore partially written configs */
    }
  }
  return names.sort()
}

// This index is version-specific. Never infer a project from names or parent
// folders. Exclude multi-root sessions unless each workspace is authorized.
export async function summaries(
  roots,
  file = join(homedir(), '.gemini', 'antigravity', 'conversation_summaries.db')
) {
  let db
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const { fileURLToPath } = await import('node:url')
    db = new DatabaseSync(file, { readOnly: true })
    const rows = db
      .prepare(
        `SELECT title,workspace_uris,step_count,last_modified_time
      FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 500`
      )
      .all()
    const selected = []
    for (const row of rows) {
      try {
        const uris = JSON.parse(row.workspace_uris)
        if (!Array.isArray(uris) || !uris.length || !uris.every((uri) => typeof uri === 'string'))
          continue
        const dirs = uris.map((uri) => fileURLToPath(uri))
        if (!dirs.every((dir) => roots.includes(dir))) continue
        selected.push({
          project: basename(dirs[0]),
          title: row.title || '未命名会话',
          steps: row.step_count,
          updated: row.last_modified_time
        })
      } catch {
        /* unknown URI format */
      }
    }
    return selected
  } catch {
    return null
  } finally {
    db?.close()
  }
}
