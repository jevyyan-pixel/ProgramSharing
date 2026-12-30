import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Problem } from './workspace.js'

const types = {
  markdown: 'md markdown mdx',
  word: 'docx',
  pdf: 'pdf',
  web: 'html htm',
  image: 'png jpg jpeg webp gif avif bmp svg ico',
  video: 'mp4 m4v mov webm',
  audio: 'mp3 wav m4a ogg aac flac',
  text: 'txt csv tsv json xml yaml yml toml css js mjs cjs jsx ts tsx py go rs swift java sh command sql vue svelte c cpp h rb',
  download: 'xlsx pptx zip'
}
const formats = new Map(
  Object.entries(types).flatMap(([kind, extensions]) => extensions.split(' ').map((ext) => [ext, kind]))
)
const ignore = new Set(
  'node_modules vendor coverage __pycache__ target tmp temp cache caches logs pods bower_components __macosx venv build-cache deriveddata'.split(
    ' '
  )
)
const privateName =
  /(?:^|[._\s-])(?:secrets?|credentials?|tokens?|passwords?|passwd|auth|private|api[._-]?key|id_rsa|id_ed25519|cookies?|keychain|service[._-]?account|env)(?:[._\s-]|$)|密钥|密码/i
const noisy = /^(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|.*\.min\.(css|js)|.*\.d\.ts)$/i
const keyFor = (...parts) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
const nameKey = (name) => name.normalize('NFC')
function allowed(name) {
  return !name.startsWith('.') && !privateName.test(name) && !/[\x00-\x1F\\]/.test(name)
}
function version(s) {
  return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':')
}
export function resolveLocal(root, ref, parent = '') {
  try {
    if (typeof ref !== 'string' || !ref) return
    let path = ref
      .trim()
      .replace(/^<|>$/g, '')
      .split(/[?#]/)[0]
      .replace(/:\d+(?::\d+)?$/, '')
    if (path.startsWith('file:///')) path = fileURLToPath(path)
    else {
      if (path.startsWith('sandbox:/')) path = path.slice(8)
      if (/^[a-z][a-z+.\d-]*:|^\/\//i.test(path)) return
      path = decodeURIComponent(path)
    }
    const rel = relative(root, resolve(root, parent, path))
    if (!rel || rel.startsWith('../') || rel === '..' || isAbsolute(rel)) return
    return nameKey(rel)
  } catch {
    return
  }
}

export async function scan(root, index, { limit = 5000, budget = 25000 } = {}) {
  const files = [],
    dirs = ['']
  let partial = false
  while (dirs.length) {
    const dir = dirs.shift()
    try {
      const here = join(root, dir)
      if ((await realpath(here)) !== here) continue
      for await (const entry of await opendir(here)) {
        if (--budget < 0 || files.length >= limit) return { files, partial: true }
        const name = entry.name
        if (!allowed(name) || entry.isSymbolicLink()) continue
        const path = join(dir, name)
        if (entry.isDirectory()) {
          if (!ignore.has(name.toLowerCase())) dirs.push(path)
          continue
        }
        const ext = extname(name).slice(1).toLowerCase(),
          kind = formats.get(ext)
        if (!kind || !entry.isFile() || noisy.test(name)) continue
        const stat = await lstat(join(root, path)).catch(() => null)
        if (!stat?.isFile() || stat.nlink !== 1) continue
        files.push({
          id: keyFor(index, path),
          root: index,
          path,
          kind,
          ext,
          size: stat.size,
          updated: Math.floor(stat.mtimeMs / 1000),
          version: version(stat),
          links: []
        })
      }
    } catch {
      partial = true
    }
  }
  return { files, partial }
}

// Only referenced paths survive the extraction. Never cache transcripts, patches or command output.
export function references(turns) {
  const results = []
  for (const turn of turns) {
    const add = (path, reason) => {
      if (typeof path !== 'string' || !path || path.length >= 2048 || results.length >= 4000) return
      if (reason === 'referenced') {
        if (/^<?(?:https?:|data:|\/\/)/i.test(path)) return
        const ext = extname(path.replace(/(?:>|[?#].*|:\d+(?::\d+)?)$/, ''))
          .slice(1)
          .toLowerCase()
        if (!formats.has(ext)) return
      }
      results.push({ path, reason, turn: turn.id })
    }
    for (const item of turn.items || []) {
      if (item.type !== 'fileChange' || item.status !== 'completed') continue
      for (const change of item.changes || []) {
        const kind = change.kind?.type || change.kind
        if (kind !== 'delete')
          add(change.kind?.movePath || change.path, kind === 'add' ? 'created' : 'changed')
      }
    }
    const texts = turn.items
      ? turn.items.filter((i) => i.type === 'agentMessage')
      : turn.messages.filter((m) => m.role === 'agent')
    for (const { text } of texts) {
      if (!text) continue
      // Remove code blocks and remote links before looking for inline filenames.
      const plain = text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!?\[[^\]\n]*\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g, (_, ref) => {
          add(ref, 'referenced')
          return ' '
        })
        .replace(/https?:\/\/[^\s\x60<>]+/gi, ' ')
        .replace(/`([^`\n]+)`/g, (_, ref) => {
          add(ref, 'referenced')
          return ' '
        })
      for (const m of plain.matchAll(
        /(?:^|[\s，。：“「"'(【])([^\s`<>"'()，。：；【】「」]+\.[a-zA-Z0-9]{1,10})(?=$|[\s，。！？、；：”」"'.,;!?)】])/gu
      ))
        add(m[1], 'referenced')
    }
  }
  return results
}

const score = { created: 3, changed: 2, referenced: 1 }
export function associate(roots, files, threads) {
  const paths = new Map()
  for (const file of files) {
    const key = file.root + '/' + nameKey(file.path)
    paths.set(key, paths.has(key) ? null : file)
  }
  for (const thread of threads) {
    const matched = new Map()
    for (const { path, reason, turn } of thread.refs) {
      const options = []
      for (const root of thread.roots) {
        const rel =
          reason === 'referenced'
            ? resolveLocal(roots[root], path)
            : nameKey(relative(roots[root], resolve(roots[root], path)))
        if (!rel) continue
        const key = root + '/' + rel
        const match = paths.get(key)
        if (match) options.push(match)
      }
      if (options.length !== 1) continue
      const file = options[0],
        prev = matched.get(file)
      if (!prev || score[reason] > score[prev.reason])
        matched.set(file, { id: thread.id, title: thread.title, reason, turn })
    }
    for (const [file, link] of matched) file.links.push(link)
  }
  for (const file of files) {
    file.links.sort((a, b) => score[b.reason] - score[a.reason])
    file.featured =
      file.links.length > 0 || file.kind !== 'text' || ['txt', 'csv', 'tsv'].includes(file.ext)
  }
  return files.sort((a, b) => b.updated - a.updated || a.path.localeCompare(b.path))
}

export class Artifacts {
  #files = new Map()
  #links = new Map()
  #cache = new Map()
  #updating
  #last
  #lastAt = 0
  constructor(workspace, native) {
    this.workspace = workspace
    this.native = native
    this.roots = workspace.roots
  }
  async list(force = false) {
    if (this.#updating) return this.#updating
    if (!force && Date.now() - this.#lastAt < 3000 && this.#last) return this.#last
    this.#updating = this.#update(force).finally(() => {
      this.#updating = null
    })
    return this.#updating
  }
  async #update(force) {
    const files = [],
      sources = [],
      seen = new Set()
    let partial = false
    for (const [i, root] of this.roots.entries()) {
      const page = await scan(root, i)
      files.push(...page.files)
      partial ||= page.partial
    }
    const [codex, ag] = await Promise.all([
      this.workspace.list().catch(() => null),
      this.native?.list().catch(() => null)
    ])
    if (!codex || (this.native && !ag?.sessions)) partial = true
    const threads = [
      ...(codex || []),
      ...(ag?.sessions || []).map((t) => ({ ...t, id: 'ag:' + t.id }))
    ].sort((a, b) => b.updated - a.updated)
    let count = 0
    for (const t of threads) {
      const native = t.id.startsWith('ag:'),
        provider = native ? this.native : this.workspace
      if (!provider.evidence || !files.length) continue
      if (++count > 100) {
        partial = true
        break
      }
      seen.add(t.id)
      const key = [t.updated, t.steps, t.root].join('/')
      let data = this.#cache.get(t.id)
      if (force || !data || data.key !== key || Date.now() - data.at > 120000) {
        try {
          const turns = await provider.evidence(native ? t.id.slice(3) : t.id)
          data = { key, at: Date.now(), refs: references(turns) }
          this.#cache.set(t.id, data)
        } catch {
          partial = true
          continue
        }
      }
      sources.push({ id: t.id, title: t.title, roots: t.roots || [t.root], refs: data.refs })
    }
    for (const id of this.#cache.keys()) if (!seen.has(id)) this.#cache.delete(id)
    associate(this.roots, files, sources)
    this.#files = new Map(files.map((f) => [f.id, f]))
    this.#links = new Map(files.map((f) => [f.root + '/' + nameKey(f.path), f]))
    this.#lastAt = Date.now()
    this.#last = {
      projects: this.roots.map((p) => basename(p)),
      partial,
      files: files.map(({ version, ...f }) => ({ ...f, version: keyFor(version) }))
    }
    this.#last.revision = keyFor(this.#last)
    return this.#last
  }
  get(id) {
    const file = this.#files.get(id)
    if (!file) throw new Problem(404, '文件不存在，请刷新产物列表')
    return file
  }
  linked(file, ref) {
    const root = this.roots[file.root]
    const path =
      resolveLocal(root, ref, dirname(file.path)) ||
      (/^\/(?!\/)/.test(ref) && resolveLocal(root, '.' + ref))
    return path && this.#links.get(file.root + '/' + path)
  }
  async open(file) {
    const path = join(this.roots[file.root], file.path)
    let handle
    try {
      if ((await realpath(path)) !== path) throw Error()
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const meta = await handle.stat()
      if (
        !meta.isFile() ||
        meta.nlink !== 1 ||
        version(meta) !== file.version ||
        (await realpath(path)) !== path
      )
        throw Error()
      return handle
    } catch {
      await handle?.close()
      throw new Problem(409, '文件已变更或不可访问，请刷新后再试')
    }
  }
  async bytes(file, limit) {
    if (file.size > limit) throw new Problem(413, '文件超过预览限制，请下载原文件')
    const handle = await this.open(file)
    try {
      const data = Buffer.alloc(file.size)
      let offset = 0
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
        if (!bytesRead) throw new Problem(409, '文件读取不完整，请刷新重试')
        offset += bytesRead
      }
      return data
    } finally {
      await handle.close()
    }
  }
}
