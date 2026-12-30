import { createServer, request } from 'node:http'
import { chmodSync, existsSync, lstatSync, unlinkSync } from 'node:fs'
import { once } from 'node:events'

// Only accessible via the owner's private Unix socket, never via the HTTPS proxy.
export async function listenControl(devices) {
  const path = devices.path
  if (existsSync(path)) {
    const info = lstatSync(path)
    if (!info.isSocket() || info.uid !== process.getuid()) throw Error('设备管理路径已占用')
    unlinkSync(path)
  }
  const server = createServer((req, res) => {
    const reply = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    try {
      if (req.method === 'GET' && req.url === '/list')
        return reply({ origin: devices.origin, devices: devices.list() })
      if (req.method === 'POST') {
        if (['/pair', '/read-only'].includes(req.url))
          return reply(devices.issue(req.url === '/read-only'))
        const match = /^\/revoke\/(all|[a-f0-9]{16})$/.exec(req.url)
        if (match) return reply({ removed: devices.revoke(match[1]) })
      }
      reply({}, 404)
    } catch {
      reply({}, 500)
    }
  })
  server.listen(path)
  await once(server, 'listening')
  chmodSync(path, 0o600)
  return server
}
export function control(socketPath, path) {
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath, path, method: path === '/list' ? 'GET' : 'POST', agent: false },
      (res) => {
        let text = ''
        res.on('data', (b) => (text += b))
        res.on('error', reject)
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw Error('管理操作失败')
            resolve(JSON.parse(text))
          } catch (e) {
            reject(e)
          }
        })
      }
    )
    req.once('error', reject)
    req.setTimeout(3000, () => req.destroy(Error('超时')))
    req.end()
  })
}
