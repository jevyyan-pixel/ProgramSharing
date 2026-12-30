import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Problem } from './workspace.js'

export const stateDir = join(homedir(), 'Library/Application Support/ProgramSharing')
export const socketPath = (port, dir = stateDir) => join(dir, 'control-' + port + '.sock')
const hash = (text) => createHash('sha256').update(text).digest('hex')
const cookie = '__Host-ps_device'
const attributes = '; Path=/; HttpOnly; Secure; SameSite=Strict'
const publicInfo = ({ id, name, readOnly, created, expires }) => ({
  id,
  name,
  readOnly,
  created,
  expires
})

export class Devices {
  #records = []
  #pending
  #streams = new Map()
  constructor({ origin, port, scope, dir = stateDir, now = Date.now }) {
    if (!/^https:\/\//.test(origin) || new URL(origin).origin !== origin)
      throw Error('需要独立的 HTTPS 源地址')
    this.port = port
    this.origin = origin
    this.now = now
    this.scope = hash(JSON.stringify([origin, port, scope]))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const s = lstatSync(dir)
    if (!s.isDirectory() || s.uid !== process.getuid() || s.mode & 0o077)
      throw Error('请检查设备目录权限')
    this.file = join(dir, 'devices-' + port + '.json')
    this.path = socketPath(port, dir)
    if (Buffer.byteLength(this.path) >= 104) throw Error('设备管理套接字路径过长')
    if (existsSync(this.file)) {
      const meta = lstatSync(this.file)
      if (!meta.isFile() || meta.nlink !== 1 || meta.uid !== process.getuid() || meta.mode & 0o077)
        throw Error('设备文件权限异常')
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      if (data.scope === this.scope) this.#records = data.records.filter((r) => r.expires > now())
    }
  }
  // Call only after the loopback port has been acquired exclusively.
  save(records = this.#records) {
    const tmp = this.file + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify({ scope: this.scope, records }), { flag: 'wx', mode: 0o600 })
    renameSync(tmp, this.file)
    this.#records = records
  }
  issue(readOnly = false) {
    const code = String(randomInt(1e10)).padStart(10, '0')
    const expires = this.now() + 300000
    this.#pending = { code, expires, readOnly, tries: 5 }
    return { code, expires, readOnly, origin: this.origin }
  }
  pair({ code, name, remember }, res) {
    const p = this.#pending
    if (!p || p.expires <= this.now() || p.tries <= 0)
      throw new Problem(401, '配对码已失效，请在 Mac 上重新生成')
    p.tries--
    if (typeof code !== 'string' || code.replace(/[ -]/g, '') !== p.code)
      throw new Problem(401, '配对码不正确或已失效')
    this.#pending = null
    const value = randomBytes(32).toString('base64url')
    const seconds = remember === true ? 2592000 : 43200
    const created = this.now()
    const record = {
      id: randomBytes(8).toString('hex'),
      name:
        typeof name === 'string' && /^[\p{L}\p{N} ._()-]{1,36}$/u.test(name.trim())
          ? name.trim()
          : '移动浏览器',
      readOnly: p.readOnly,
      created,
      expires: created + seconds * 1000,
      digest: hash(value)
    }
    const valid = this.#records.filter((r) => r.expires > created)
    if (valid.length >= 32) throw new Problem(409, '已达设备上限，请在 Mac 上撤销旧设备')
    this.save([...valid, record])
    res.setHeader(
      'Set-Cookie',
      cookie + '=' + value + attributes + (remember === true ? '; Max-Age=' + seconds : '')
    )
    return publicInfo(record)
  }
  authenticate(req) {
    const value = req.headers.cookie?.match(/(?:^|;\s*)__Host-ps_device=([\w-]{43})(?:;|$)/)?.[1]
    if (!value) return null
    const digest = hash(value)
    const found = this.#records.find((d) => d.digest === digest && d.expires > this.now())
    return found ? publicInfo(found) : null
  }
  list() {
    return this.#records.filter((d) => d.expires > this.now()).map(publicInfo)
  }
  track(id, res) {
    const streams = this.#streams.get(id) || new Set()
    streams.add(res)
    this.#streams.set(id, streams)
    res.once('close', () => {
      streams.delete(res)
      if (!streams.size) this.#streams.delete(id)
    })
  }
  revoke(id) {
    const remove = this.#records.filter((d) => d.id === id || id === 'all')
    this.save(this.#records.filter((d) => !remove.includes(d)))
    if (id === 'all') this.#pending = null
    for (const d of remove) for (const res of this.#streams.get(d.id) || []) res.destroy()
    return remove.length
  }
  logout(req, res) {
    const device = this.authenticate(req)
    if (device) this.revoke(device.id)
    res.setHeader('Set-Cookie', cookie + '=' + attributes + '; Max-Age=0')
  }
}
