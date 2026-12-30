import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
const roots = [...new Set((args.length ? args : ['.']).map((p) => realpathSync(p)))]
if (roots.some((p) => p === '/' || p === homedir() || !statSync(p).isDirectory()))
  throw Error('请指定具体项目目录')
const dir = join(homedir(), '.gemini/config/sidecars/programsharing')
if (Buffer.byteLength(join(dir, 'bridge.sock')) >= 104)
  throw Error('Sidecar 路径超过 macOS 套接字长度限制')
if (existsSync(dir)) {
  const info = lstatSync(dir)
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid() ||
    info.mode & 0o077 ||
    readFileSync(join(dir, '.managed'), 'utf8') !== 'ProgramSharing v1'
  )
    throw Error('拒绝覆盖已有目录')
  if (existsSync(join(dir, 'bridge.sock'))) {
    const { request } = await import('./ag-client.js')
    if ((await request('/health')) === 'ready')
      throw Error('请先在 Antigravity 的 Automations 暂停 ProgramSharing')
  }
} else {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, '.managed'), 'ProgramSharing v1', { flag: 'wx', mode: 0o600 })
}
function install(name, content) {
  const tmp = join(dir, randomUUID())
  if (content) writeFileSync(tmp, JSON.stringify(content, null, 2), { flag: 'wx', mode: 0o600 })
  else copyFileSync(new URL('./' + name, import.meta.url), tmp)
  renameSync(tmp, join(dir, name))
}
install('ag-index.mjs')
install('ag-bridge.mjs')
install('scope.json', { roots })
install('sidecar.json', {
  display_name: 'ProgramSharing',
  description: '仅允许本机工作台向授权项目已有会话发送文字，无网络监听。',
  command: process.execPath,
  args: ['ag-bridge.mjs'],
  restart_policy: 'on-failure'
})
console.log(
  '已安装独立副本，授权项目数',
  roots.length,
  '。请在 Antigravity → Automations 启用 ProgramSharing。'
)
