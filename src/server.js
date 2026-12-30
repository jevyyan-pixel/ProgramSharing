import { randomBytes } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Codex } from './rpc.js'
import { Workspace } from './workspace.js'
import { createGateway } from './http.js'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'antigravity-projects': { type: 'boolean' },
    'allow-resume': { type: 'boolean' },
    port: { type: 'string', default: '4317' }
  }
})
const port = Number(values.port)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('端口应为 1024–65535')
const roots = [...new Set((positionals.length ? positionals : ['.']).map((p) => realpathSync(p)))]
if (roots.some((p) => !statSync(p).isDirectory() || p === '/')) throw Error('请指定具体项目目录')
const token = randomBytes(24).toString('base64url')
const origin = process.env.HUB_ORIGIN || 'http://127.0.0.1:' + port
if (process.env.HUB_ORIGIN && (new URL(origin).origin !== origin || !origin.startsWith('https://')))
  throw Error('HUB_ORIGIN 需要 HTTPS 源地址，不含路径')
const client = new Codex()
const workspace = new Workspace(client, roots, { resume: !!values['allow-resume'] })
const http = createGateway(workspace, { token, origin, antigravity: values['antigravity-projects'] })
function shutdown(code) {
  http.close()
  workspace.close()
  client.close()
  process.exitCode = code
  setTimeout(() => process.exit(code), 2000).unref()
}
client.once('disconnect', () => {
  if (http.listening) shutdown(1)
})
http.once('error', () => {
  console.error('无法监听本机端口。')
  shutdown(1)
})
try {
  await client.connect()
  const list = await workspace.list()
  http.listen(port, '127.0.0.1', () => {
    console.log('ProgramSharing ·', list.length, '个会话 ·', origin)
    console.log('本次连接码（请勿分享）：', token)
  })
  process.once('SIGINT', () => shutdown(0))
  process.once('SIGTERM', () => shutdown(0))
} catch {
  console.error('无法读取 Codex，请运行 npm run doctor')
  shutdown(1)
}
