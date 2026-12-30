import { randomBytes } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { Problem } from './workspace.js'
import { Artifacts } from './artifacts.js'
import { mime, preview } from './preview.js'

const pdfAssets = new Map([
  ['/pdf/pdf.mjs', 'legacy/build/pdf.min.mjs'],
  ['/pdf/pdf.worker.mjs', 'legacy/build/pdf.worker.min.mjs']
])
export async function servePdfLibrary(path, res) {
  const lib =
    pdfAssets.get(path) ||
    (/^\/pdf\/(cmaps|standard_fonts)\/[\w.-]+\.(bcmap|pfb|ttf)$/.test(path) && path.slice(5))
  if (!lib) return false
  try {
    const data = await readFile(new URL('../node_modules/pdfjs-dist/' + lib, import.meta.url))
    res.writeHead(200, {
      'Content-Type': path.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream',
      'Cache-Control': 'private, max-age=3600'
    })
    res.end(data)
    return true
  } catch {
    throw new Problem(404, '无法加载 PDF 资源')
  }
}

export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || !size || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end && start < size ? { start, end } : null
}

async function stream(req, res, file, catalog, download) {
  const handle = await catalog.open(file)
  try {
    const size = file.size,
      range = req.headers.range
    const part = range ? byteRange(range, size) : { start: 0, end: size - 1 }
    if (!part) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size })
      res.end()
      return
    }
    const { start, end } = part
    const inline = !download && !!mime[file.ext]
    const name = encodeURIComponent(basename(file.path)).replace(
      /['()*]/g,
      (c) => '%' + c.charCodeAt(0).toString(16)
    )
    const headers = {
      'Content-Type': inline ? mime[file.ext] : 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + name,
      'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin'
    }
    if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
    res.writeHead(range ? 206 : 200, headers)
    if (req.method === 'HEAD' || !size) {
      res.end()
      return
    }
    await pipeline(handle.createReadStream({ start, end, autoClose: false }), res)
  } catch (e) {
    if (!res.headersSent) throw e
    res.destroy()
  } finally {
    await handle.close()
  }
}

export function artifactRoutes(workspace, native, origin) {
  const catalog = new Artifacts(workspace, native)
  const tickets = new Map()
  return async (req, res, url, authorized, reply, deviceId) => {
    const { pathname: path, searchParams } = url
    if (path === '/api/artifacts' && req.method === 'GET' && authorized) {
      const result = await catalog.list(searchParams.has('refresh'))
      reply(200, searchParams.get('since') === result.revision ? { unchanged: true } : result)
      return true
    }
    const match = /^\/api\/artifacts\/([a-f0-9]{32})\/(preview|access|file)$/.exec(path)
    if (!match) return false
    const [, id, action] = match
    if (action === 'file' && ['GET', 'HEAD'].includes(req.method)) {
      const cookie = req.headers.cookie?.match(/(?:^|;\s*)ps_asset=([\w-]+)(?:;|$)/)?.[1]
      const receipt = tickets.get(cookie)
      if (
        (!authorized || deviceId) &&
        (!receipt || receipt.deviceId !== deviceId || receipt.id !== id || receipt.expires < Date.now())
      )
        throw new Problem(401, '请重新打开文件')
      const file = catalog.get(id)
      if ((!authorized || deviceId) && receipt.version !== file.version)
        throw new Problem(409, '产物已更新，请重新打开')
      await stream(req, res, file, catalog, searchParams.has('download'))
      return true
    }
    if (!authorized) return false
    const file = catalog.get(id)
    if (action === 'preview' && req.method === 'GET') {
      reply(200, await preview(file, catalog))
      return true
    }
    if (action === 'access' && req.method === 'POST') {
      if (req.headers.origin !== origin) throw new Problem(403, '来源不匹配')
      // Media elements cannot send the workbench Authorization header. A
      // short-lived, path-scoped cookie grants access to one file version.
      const value = randomBytes(24).toString('base64url')
      const path = '/api/artifacts/' + id + '/file'
      for (const [key, ticket] of tickets) if (ticket.expires < Date.now()) tickets.delete(key)
      if (tickets.size >= 512) tickets.delete(tickets.keys().next().value)
      tickets.set(value, { id, deviceId, version: file.version, expires: Date.now() + 1800000 })
      res.setHeader(
        'Set-Cookie',
        'ps_asset=' +
          value +
          '; Max-Age=1800; HttpOnly; SameSite=Strict; Path=' +
          path +
          (origin.startsWith('https:') ? '; Secure' : '')
      )
      reply(200, { url: path })
      return true
    }
    return false
  }
}
