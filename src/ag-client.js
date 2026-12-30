import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Problem } from './workspace.js'
import { history, listNative, target, validMessage } from './ag-index.mjs'

const socket = join(homedir(), '.gemini/config/sidecars/programsharing/bridge.sock')
export function request(path, data, socketPath = socket) {
  return new Promise((resolve) => {
    const uncertain = path === '/send' ? 'unknown' : 'offline'
    const req = httpRequest({ socketPath, path, method: data ? 'POST' : 'GET', agent: false }, (res) => {
      let body = ''
      res.on('data', (chunk) => {
        body += chunk
        if (body.length > 1024) res.destroy()
      })
      res.on('error', () => resolve(uncertain))
      res.on('end', () => {
        try {
          resolve(JSON.parse(body).state)
        } catch {
          resolve(uncertain)
        }
      })
    })
    req.setTimeout(path === '/send' ? 22000 : 1200, () => req.destroy())
    req.once('error', (e) =>
      resolve(['ENOENT', 'ECONNREFUSED'].includes(e.code) ? 'offline' : uncertain)
    )
    req.end(data ? JSON.stringify(data) : undefined)
  })
}
const reasons = {
  denied: '此会话未授权或原生身份不匹配',
  scope: '原生工作区与授权目录不匹配',
  conflict: '请求标识已用于其他消息',
  busy: '会话状态已变化，请查看最新消息后再发送',
  offline: '请在 Antigravity 的 Automations 中启用 ProgramSharing',
  unavailable: '原生会话信息暂不可用',
  invalid: '请检查消息长度和格式',
  unknown: '未确认是否送达，请核对原生会话，勿重复发送'
}
export class Antigravity {
  constructor(roots, { file, bridge = request } = {}) {
    this.roots = roots
    this.file = file
    this.bridge = bridge
  }
  async list() {
    try {
      return {
        sessions: listNative(this.roots, this.file),
        online: (await this.bridge('/health')) === 'ready'
      }
    } catch {
      return { sessions: null, online: false }
    }
  }
  async evidence(id) {
    return history(this.roots, id, null, this.file)?.turns.reverse() || []
  }
  async read(id, cursor) {
    let page
    try {
      page = history(this.roots, id, cursor, this.file)
    } catch {
      throw new Problem(503, 'Antigravity 索引暂不可用')
    }
    if (!page) throw new Problem(404, '会话不可用')
    const status = await this.bridge('/can-send', { id })
    const ready = status === 'ready'
    return {
      ...page,
      canSend: ready && page.state === '空闲',
      hint: ready
        ? page.state === '空闲'
          ? '文字直接发送至 Antigravity 原会话。'
          : '请等待原生会话空闲。'
        : reasons[status] || reasons.offline
    }
  }
  async send(id, { text, key, revision }) {
    const payload = { id, text, key, revision }
    if (!validMessage(payload) || !Number.isSafeInteger(revision))
      throw new Problem(400, reasons.invalid)
    if (!target(this.roots, id, this.file)) throw new Problem(404, '会话不可用')
    const status = await this.bridge('/send', payload)
    if (status !== 'accepted')
      throw new Problem(
        ['offline', 'unknown', 'unavailable'].includes(status) ? 503 : 409,
        reasons[status] || reasons.unknown
      )
    return { state: 'accepted' }
  }
}
