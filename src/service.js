import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
  accessSync,
  constants
} from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { label, plist, launchPlan, propertyList } from './launch-agent.js'
import { inspectTailnet } from './tailnet.js'
import { createServer } from 'node:net'
import { once } from 'node:events'
const domain = 'gui/' + process.getuid(),
  target = domain + '/' + label
const run = (...args) =>
  execFileSync('/bin/launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
function status() {
  try {
    return run('print', target)
  } catch {
    return ''
  }
}
function requireManaged() {
  const s = lstatSync(plist)
  if (!s.isFile() || s.uid !== process.getuid() || s.nlink !== 1) throw Error('拒绝改动非当前用户的服务')
  const config = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]))
  if (
    config.Label !== label ||
    !config.ProgramArguments?.[1]?.endsWith('/src/server.js') ||
    !config.ProgramArguments.includes('--antigravity')
  )
    throw Error('拒绝改动未知服务配置')
  return config
}
try {
  if (process.platform !== 'darwin') throw Error('需要 macOS')
  const {
    positionals: [command = 'status', ...dirs],
    values
  } = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string', default: '4320' }, origin: { type: 'string' } }
  })
  if (['plan', 'install'].includes(command)) {
    const port = Number(values.port)
    const plan = launchPlan(dirs, { origin: values.origin, port })
    const xml = propertyList(plan)
    if (command === 'plan') {
      console.log('LaunchAgent 配置验证通过，未安装。', plan)
    } else {
      if (existsSync(plist) || status()) throw Error('已存在同名服务，请检查后先卸载原配置')
      accessSync(plan.EnvironmentVariables.CODEX_BIN, constants.X_OK)
      if (!values.origin) inspectTailnet()
      const check = createServer()
      check.listen(port, '127.0.0.1')
      await once(check, 'listening')
      await new Promise((resolve) => check.close(resolve))
      mkdirSync(dirname(plist), { recursive: true })
      writeFileSync(plist, xml, { flag: 'wx', mode: 0o600 })
      try {
        run('bootstrap', domain, plist)
      } catch (e) {
        unlinkSync(plist)
        throw e
      }
      console.log('已提交当前用户登录项。运行 npm run remote:check -- ' + port + ' 检查实际连通性。')
    }
  } else if (command === 'status') {
    const info = status()
    console.log(
      '配置',
      existsSync(plist) ? '已安装' : '未安装',
      '·',
      info.match(/state = [^\n]+/)?.[0] || '未加载',
      info.match(/last exit code = [^\n]+/)?.[0] || ''
    )
  } else if (command === 'restart') {
    requireManaged()
    if (status()) run('kickstart', '-k', target)
    else run('bootstrap', domain, plist)
    console.log('已请求重启，请检查 HTTPS 连通性。')
  } else if (command === 'uninstall') {
    requireManaged()
    if (status()) run('bootout', target)
    unlinkSync(plist)
    console.log('已卸载登录项。设备授权记录保留，重新安装相同配置时可继续使用。')
  } else throw Error('请使用 plan、install、status、restart 或 uninstall')
} catch (e) {
  console.error(
    '常驻服务操作失败。',
    e.code === 'EADDRINUSE' ? '端口已占用，请先停止前台服务' : e.message
  )
  process.exitCode = 1
}
