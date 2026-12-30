import { parseArgs } from 'node:util'
import { socketPath } from './pairing.js'
import { control } from './control.js'
import qr from 'qrcode-terminal'
const {
  values,
  positionals: [cmd = 'list', id]
} = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string', default: '4320' }, 'read-only': { type: 'boolean' } }
})
const path =
  cmd === 'list'
    ? '/list'
    : cmd === 'pair'
      ? values['read-only']
        ? '/read-only'
        : '/pair'
      : cmd === 'revoke' && /^(all|[a-f0-9]{16})$/.test(id)
        ? '/revoke/' + id
        : null
if (!path || !/^\d{4,5}$/.test(values.port))
  throw Error('请使用 list、pair [--read-only] 或 revoke <ID|all>，可加 --port 端口')
try {
  const data = await control(socketPath(Number(values.port)), path)
  if (data.origin) console.log('手机访问', data.origin)
  if (cmd === 'pair') {
    qr.generate(data.origin, { small: true })
    console.log(
      data.readOnly ? '只读配对码' : '可发送消息的配对码',
      data.code.slice(0, 5),
      data.code.slice(5)
    )
    console.log('5 分钟内仅可使用一次，新码会替换旧码。请勿分享。')
  } else if (cmd === 'list') {
    console.table(
      data.devices.map((d) => ({
        ID: d.id,
        浏览器: d.name,
        权限: d.readOnly ? '只读' : '收发',
        配对: new Date(d.created).toLocaleString(),
        到期: new Date(d.expires).toLocaleString()
      }))
    )
  } else console.log('已撤销', data.removed, '台设备')
} catch {
  console.error('无法管理设备，请检查私网服务、端口和当前 Mac 用户。')
  process.exitCode = 1
}
