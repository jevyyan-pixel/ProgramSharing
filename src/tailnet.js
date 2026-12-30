import { existsSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'

export function tailscaleBin() {
  const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
  return process.env.TAILSCALE_BIN || (existsSync(app) ? app : 'tailscale')
}
export function tailnetConfig(status, config) {
  const login = status.User?.[status.Self?.UserID]?.LoginName
  const domain = status.Self?.DNSName?.replace(/\.$/, '').toLowerCase()
  if (
    status.BackendState !== 'Running' ||
    !login ||
    !/^[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net$/.test(domain || '')
  )
    throw Error('请先登录个人 Tailscale 账号并启用 MagicDNS')
  const occupied = (obj) =>
    obj &&
    typeof obj === 'object' &&
    (obj.TCP?.['443'] ||
      Object.keys(obj.Web || {}).some((v) => v.endsWith(':443')) ||
      Object.values(obj.AllowFunnel || {}).some(Boolean) ||
      Object.values(obj.Foreground || {}).some(occupied))
  if (occupied(config)) throw Error('当前设备已有 443 服务或 Funnel，未更改配置。请使用独立私网入口')
  return { origin: 'https://' + domain, identity: login }
}
export function inspectTailnet() {
  const bin = tailscaleBin()
  function inspect(args) {
    try {
      return JSON.parse(
        execFileSync(bin, args, { timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' })
      )
    } catch (e) {
      throw Error(
        e.code === 'ENOENT'
          ? '未找到 Tailscale，请安装并登录，或使用独立私网 HTTPS 代理'
          : '无法读取 Tailscale 状态，请确认 CLI 版本、登录和 Serve 权限'
      )
    }
  }
  return tailnetConfig(inspect(['status', '--json']), inspect(['serve', 'status', '--json']))
}
export function serveTailnet(port) {
  return spawn(tailscaleBin(), ['serve', '--https=443', 'http://127.0.0.1:' + port], {
    stdio: ['ignore', 'inherit', 'inherit']
  })
}
