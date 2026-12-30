import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Antigravity } from './ag-client.js'
import { Codex } from './rpc.js'
import { Workspace, Problem } from './workspace.js'
import { createGateway } from './http.js'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    antigravity: { type: 'boolean' },
    'antigravity-only': { type: 'boolean' },
    'antigravity-projects': { type: 'boolean' },
    'allow-resume': { type: 'boolean' },
    port: { type: 'string', default: '4317' }
  }
})
const port = Number(values.port)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('端口应为 1024–65535')
const roots = [...new Set((positionals.length ? positionals : ['.']).map((p) => realpathSync(p)))]
if (roots.some((p) => !statSync(p).isDirectory() || p === '/' || p === homedir()))
  throw Error('请指定具体项目目录')
const token = randomBytes(24).toString('base64url')
const origin = process.env.HUB_ORIGIN || 'http://127.0.0.1:' + port
if (process.env.HUB_ORIGIN && (new URL(origin).origin !== origin || !origin.startsWith('https://')))
  throw Error('HUB_ORIGIN 需要 HTTPS 源地址，不含路径')
const only = !!values['antigravity-only']
const native = only || values.antigravity ? new Antigravity(roots) : null
const client = new Codex()
const workspace = new Workspace(client, roots, { resume: !!values['allow-resume'] })
const disabled = () => {
  throw new Problem(404, 'Codex 未开启')
}
const hub = only
  ? {
      roots,
      list: async () => [],
      read: disabled,
      send: disabled,
      withdraw: disabled,
      startQueued: disabled
    }
  : workspace
const http = createGateway(hub, {
  token,
  origin,
  native,
  antigravity: !native && values['antigravity-projects']
})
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
  if (!only) await client.connect()
  const list = await hub.list()
  if (native) {
    const { sessions, online } = await native.list()
    console.log('Antigravity', sessions?.length ?? '索引不可用', online ? '已连接' : '只读')
    list.push(...(sessions || []))
  }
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
