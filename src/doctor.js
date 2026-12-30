import { Antigravity } from './ag-client.js'
import { projects } from './antigravity.js'
import { Codex, binary } from './rpc.js'
import { execFileSync } from 'node:child_process'

const client = new Codex()
try {
  console.log(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim())
  await client.connect()
  const { data } = await client.call('thread/list', { currentAccountOnly: true, limit: 100 })
  console.log('当前账号可见会话（首页）', data.length)
  if (data.length) {
    const threadId = data[0].id
    await client.call('thread/turns/list', { threadId, limit: 1, itemsView: 'full' })
    await client.call('thread/queue/list', { threadId })
    console.log('历史读取、队列读取正常。未发送任何消息。')
  }
} catch {
  console.error('请检查 Codex 版本、CODEX_BIN 路径及登录状态。')
  process.exitCode = 1
} finally {
  client.close()
}

const ag = await new Antigravity([process.cwd()]).list()
console.log(
  'Antigravity 项目配置',
  (await projects()).length,
  '· 当前目录会话',
  ag.sessions?.length ?? '索引不可用',
  '· Sidecar',
  ag.online ? '已连接' : '离线'
)
