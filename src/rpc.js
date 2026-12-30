import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import { EventEmitter } from 'node:events'

const bundled =
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
export const binary = process.env.CODEX_BIN || (existsSync(bundled) ? bundled : 'codex')

export class Codex extends EventEmitter {
  #id = 0
  #pending = new Map()
  async connect() {
    const env = { ...process.env }
    delete env.CODEX_THREAD_ID
    const proc = spawn(binary, ['app-server', '--listen', 'stdio://'], {
      env,
      stdio: ['pipe', 'pipe', 'ignore']
    })
    this.proc = proc
    const close = () => {
      if (this.proc !== proc) return
      this.proc = null
      for (const { reject } of this.#pending.values()) reject(new Error('Codex 连接已断开'))
      this.#pending.clear()
      this.emit('disconnect')
    }
    proc.once('error', close)
    proc.once('exit', close)
    proc.stdin.on('error', close)
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.method) {
        if (msg.id != null) {
          // This client never acts as an approval authority.
          proc.stdin.write(
            JSON.stringify({ id: msg.id, error: { code: -32601, message: 'Unsupported request' } }) +
              '\n'
          )
        } else this.emit('event', msg)
        return
      }
      const job = this.#pending.get(msg.id)
      if (!job) return
      this.#pending.delete(msg.id)
      if (msg.error) job.reject(new Error(msg.error.message))
      else job.resolve(msg.result)
    })
    const info = await this.call('initialize', {
      clientInfo: { name: 'program_sharing', title: 'ProgramSharing', version: '0.3.0' },
      capabilities: { experimentalApi: true }
    })
    proc.stdin.write('{"method":"initialized"}\n')
    return info
  }
  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.proc) return reject(new Error('未连接 Codex'))
      const id = ++this.#id
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(method + ' 超时'))
      }, 20000)
      this.#pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
      this.proc.stdin.write(JSON.stringify({ method, id, params }) + '\n')
    })
  }
  close() {
    this.proc?.stdin.end()
  }
}
