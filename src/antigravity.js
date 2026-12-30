import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdir, readFile } from 'node:fs/promises'

// Explicit opt-in: expose names only. A project config is not evidence of a live session.
export async function projects(dir = join(homedir(),'.gemini','config','projects')) {
  let files
  try { files = await readdir(dir,{withFileTypes:true}) }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
  const names = []
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue
    try {
      const {name,id} = JSON.parse(await readFile(join(dir,file.name),'utf8'))
      if (typeof id === 'string' && id && typeof name === 'string' && name.trim()) names.push(name.trim())
    } catch { /* ignore partially written configs */ }
  }
  return names.sort()
}
