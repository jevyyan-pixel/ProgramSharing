import { inspectTailnet } from './tailnet.js'
import { control } from './control.js'
import { socketPath } from './pairing.js'

try {
  const port = Number(process.argv[2] || 4320)
  const running = await control(socketPath(port), '/list').catch(() => null)
  if (!running) {
    const { origin } = inspectTailnet()
    console.log('Tailscale 身份与端口预检通过', origin, '。可运行 npm run remote')
  } else {
    const res = await fetch(running.origin + '/api/connection', {
      redirect: 'error',
      signal: AbortSignal.timeout(8000)
    })
    const body = await res.json()
    if (!res.ok || !body.remote || body.device) throw Error('检查 HTTPS 入口、私网身份及 Host 转发')
    console.log(
      'Mac 经 HTTPS 访问配对入口成功',
      running.origin,
      '· 已配对',
      running.devices.length,
      '台'
    )
  }
} catch (e) {
  console.error('远程检查未通过。', e.message)
  process.exitCode = 1
}
