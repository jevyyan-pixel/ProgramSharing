import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { realpathSync, statSync } from 'node:fs'
import { binary } from './rpc.js'
import { tailscaleBin } from './tailnet.js'

export const label = 'app.programsharing.gateway'
export const plist = join(homedir(), 'Library/LaunchAgents', label + '.plist')
function resolveCommand(name) {
  if (isAbsolute(name)) return name
  try {
    return execFileSync('/usr/bin/which', [name], { encoding: 'utf8' }).trim()
  } catch {
    return name
  }
}
export function launchPlan(dirs, { origin, port = 4320 } = {}) {
  if (!dirs.length) throw Error('请明确指定常驻服务授权的项目目录')
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('端口不正确')
  if (origin && (!origin.startsWith('https://') || new URL(origin).origin !== origin))
    throw Error('请提供私网 HTTPS 源地址')
  const roots = [...new Set(dirs.map((d) => realpathSync(d)))]
  if (roots.some((d) => d === '/' || d === homedir() || !statSync(d).isDirectory()))
    throw Error('请指定具体项目目录')
  const entry = fileURLToPath(new URL('./server.js', import.meta.url))
  const env = {
    PATH: [
      dirname(process.execPath),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ].join(':'),
    CODEX_BIN: resolveCommand(binary)
  }
  if (origin) env.HUB_ORIGIN = origin
  else env.TAILSCALE_BIN = resolveCommand(tailscaleBin())
  return {
    Label: label,
    ProgramArguments: [
      process.execPath,
      entry,
      '--antigravity',
      ...(!origin ? ['--tailscale'] : []),
      '--port',
      String(port),
      '--',
      ...roots
    ],
    WorkingDirectory: dirname(dirname(entry)),
    EnvironmentVariables: env,
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 30,
    ProcessType: 'Background',
    StandardOutPath: '/dev/null',
    StandardErrorPath: '/dev/null'
  }
}
export function propertyList(plan) {
  const xml = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', '-'], {
    input: JSON.stringify(plan)
  })
  execFileSync('/usr/bin/plutil', ['-lint', '--', '-'], { input: xml })
  return xml
}
