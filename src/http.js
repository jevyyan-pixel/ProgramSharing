import { artifactRoutes, servePdfLibrary } from './asset-http.js'
import { projects, summaries } from './antigravity.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { Problem } from './workspace.js'

const assets = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['/icon-192.png', ['public/icon-192.png', 'image/png']],
  ['/icon-512.png', ['public/icon-512.png', 'image/png']],
  ['/library.js', ['public/library.js', 'text/javascript']],
  ['/library.css', ['public/library.css', 'text/css']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/app.css', ['public/app.css', 'text/css']],
  ['/markdown.js', ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js', 'text/javascript']]
])
async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Problem(415, '需要 JSON')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 36000) throw new Problem(413, '内容过长')
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {}
  throw new Problem(400, '格式错误')
}

export function createGateway(
  workspace,
  { token, origin, devices = null, identity = null, antigravity = false, native = null }
) {
  const host = new URL(origin).host
  const artifacts = workspace.roots && artifactRoutes(workspace, native, origin)
  return createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(value))
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'"
    )
    try {
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin))
        throw new Problem(403, '来源未授权')
      if (identity && req.headers['tailscale-user-login'] !== identity)
        throw new Problem(403, '私网身份不匹配')
      if (devices && req.method === 'POST' && req.headers.origin !== origin)
        throw new Problem(403, '请求来源不匹配')
      const { pathname, searchParams } = new URL(req.url, origin)
      if (req.method === 'GET' && assets.has(pathname)) {
        const [file, type] = assets.get(pathname)
        const data = await readFile(new URL('../' + file, import.meta.url))
        res.writeHead(200, { 'Content-Type': type === 'image/png' ? type : type + '; charset=utf-8' })
        return res.end(data)
      }
      if (req.method === 'GET' && pathname.startsWith('/pdf/') && (await servePdfLibrary(pathname, res)))
        return
      const device = devices?.authenticate(req)
      if (req.method === 'GET' && pathname === '/api/connection')
        return reply(200, { remote: !!devices, device: device || null, port: devices?.port })
      if (devices && req.method === 'POST') {
        if (pathname === '/api/pair') {
          if (device) throw new Problem(409, '此浏览器已配对')
          return reply(200, devices.pair(await body(req), res))
        }
        if (pathname === '/api/logout') {
          devices.logout(req, res)
          return reply(200, { ok: true })
        }
      }
      if (devices && !device) throw new Problem(401, '设备未配对或授权已失效，请重新配对')
      const authorized = device ? true : !!token && req.headers.authorization === 'Bearer ' + token
      const payloadForWrite = async () => {
        if (device?.readOnly) throw new Problem(403, '只读设备不能操作会话')
        const data = await body(req)
        if (device && devices.authenticate(req)?.id !== device.id)
          throw new Problem(401, '设备授权已失效')
        return data
      }
      if (device) devices.track(device.id, res)
      if (
        artifacts &&
        pathname.startsWith('/api/artifacts') &&
        (await artifacts(req, res, { pathname, searchParams }, authorized, reply, device?.id))
      )
        return
      if (!authorized) throw new Problem(401, '请使用本机生成的连接码')
      if (req.method === 'GET' && pathname === '/api/threads')
        return reply(200, {
          threads: await workspace.list(),
          native: native ? await native.list() : null,
          antigravity: antigravity
            ? { names: await projects(), sessions: await summaries(workspace.roots) }
            : null
        })
      const ag = pathname.match(/^\/api\/antigravity\/([a-f0-9-]{36})(\/send)?$/)
      if (native && ag) {
        const [, id, send] = ag
        if (req.method === 'GET' && !send)
          return reply(200, await native.read(id, searchParams.get('cursor')))
        if (req.method === 'POST' && send) {
          if (req.headers.origin !== origin) throw new Problem(403, '请求来源不匹配')
          return reply(202, await native.send(id, await payloadForWrite()))
        }
      }
      const match = pathname.match(/^\/api\/threads\/([a-f0-9-]{36})(?:\/(queue|start|withdraw))?$/)
      if (match) {
        const [, id, action] = match
        if (req.method === 'GET' && !action)
          return reply(200, await workspace.read(id, searchParams.get('cursor')))
        if (req.method === 'POST' && action) {
          if (req.headers.origin !== origin) throw new Problem(403, '请求来源不匹配')
          const payload = await payloadForWrite()
          if (action === 'withdraw') return reply(200, await workspace.withdraw(id, payload.id))
          return reply(
            202,
            action === 'queue'
              ? await workspace.send(id, payload)
              : await workspace.startQueued(id, payload.id)
          )
        }
      }
      throw new Problem(404, '没有该接口')
    } catch (e) {
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (e instanceof Problem) reply(e.status, { error: e.message })
      else
        reply(502, {
          error:
            req.method === 'POST'
              ? '结果待核实，请检查队列和原会话，勿重复发送'
              : '数据暂不可用，请检查本机连接'
        })
    }
  })
}
