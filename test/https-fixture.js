import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { createServer, request as secureRequest } from 'node:https'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Devices } from '../src/pairing.js'
import { createGateway } from '../src/http.js'
import { listenControl, control } from '../src/control.js'

// The test client trusts only this temporary certificate. No system trust changes.
export async function httpsFixture({ workspace, native, identity, now } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ps-')))
  const key = join(dir, 'key.pem'),
    crt = join(dir, 'certificate.pem'),
    config = join(dir, 'cert.conf')
  writeFileSync(
    config,
    '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n'
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-config',
      config,
      '-keyout',
      key,
      '-out',
      crt
    ],
    { stdio: 'ignore' }
  )
  const cert = readFileSync(crt)
  let admin, gateway, devices
  const proxy = createServer({ key: readFileSync(key), cert }, (req, res) => {
    const upstream = request(
      {
        hostname: '127.0.0.1',
        port: gateway.address().port,
        method: req.method,
        path: req.url,
        headers: req.headers
      },
      (resp) => {
        res.writeHead(resp.statusCode, resp.headers)
        resp.once('error', () => res.destroy())
        resp.pipe(res)
      }
    )
    upstream.once('error', () => res.destroy())
    res.once('close', () => upstream.destroy())
    req.pipe(upstream)
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const port = proxy.address().port
  const origin = 'https://127.0.0.1:' + port
  async function start(scope = 'test') {
    devices = new Devices({ origin, port, dir, scope, now })
    devices.save()
    admin = await listenControl(devices)
    gateway = createGateway(workspace || { roots: [], list: async () => [] }, {
      devices,
      origin,
      native,
      identity
    })
    gateway.listen(0, '127.0.0.1')
    await once(gateway, 'listening')
  }
  async function stop() {
    await Promise.all(
      [gateway, admin].map(
        (s) =>
          new Promise((done) => {
            s.close(done)
            s.closeAllConnections()
          })
      )
    )
  }
  await start()
  const call = (path, { data, cookie, headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const req = secureRequest(
        origin + path,
        {
          ca: cert,
          agent: false,
          method: data ? 'POST' : 'GET',
          headers: {
            ...(data ? { 'content-type': 'application/json', origin } : {}),
            ...(cookie ? { cookie } : {}),
            ...headers
          }
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.once('error', reject)
          res.on('end', () => {
            const bytes = Buffer.concat(chunks)
            const body = res.headers['content-type']?.startsWith('application/json')
              ? JSON.parse(bytes)
              : bytes
            resolve({
              status: res.statusCode,
              body,
              headers: res.headers,
              cookie: res.headers['set-cookie']?.[0].split(';')[0]
            })
          })
        }
      )
      req.setTimeout(30000, () => req.destroy(Error('HTTPS timeout')))
      req.once('error', reject)
      req.end(data ? JSON.stringify(data) : undefined)
    })
  return {
    origin,
    dir,
    call,
    manage: (path) => control(devices.path, path),
    async restart(scope) {
      await stop()
      await start(scope)
    },
    async close() {
      proxy.close()
      proxy.closeAllConnections()
      await stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
