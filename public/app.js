'use strict'
const $ = (id) => document.getElementById(id)
const markdown = window.markdownit({ html: false, breaks: true }).disable(['image', 'link', 'autolink'])
const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}
const time = (value) =>
  value
    ? new Date(value * 1000).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
    : ''
let token = null,
  device = null,
  remote = false,
  initialized = false
const authenticated = () => (remote ? !!device : !!token)
const pendingSends = new Map()
let threads = [],
  projects = null,
  native = null,
  revision,
  ready = false,
  selected,
  next,
  polling = false,
  submitting = false
let latest = '',
  queueSnapshot = '',
  generation = 0,
  connected = false,
  loading = false
const drafts = new Map(),
  historyTurns = new Map()
const isAG = (id) => id?.startsWith('ag:')
const label = (id) => (isAG(id) ? 'Antigravity' : 'Codex')
const detail = (id) => (isAG(id) ? '/api/antigravity/' + id.slice(3) : '/api/threads/' + id)
const waiting = new Map()
function controls() {
  $('send').disabled = submitting || !connected || !ready || !$('message').value.trim()
  $('message').disabled = submitting
  $('queue')
    .querySelectorAll('button')
    .forEach((b) => (b.disabled = submitting || !connected))
}
function online(value) {
  connected = value
  $('status').className = value ? '' : 'off'
  $('status').textContent = value ? '已连接 Mac' : '连接中断，正在重试'
  if (!value) $('state').textContent = '离线'
  controls()
}
async function api(path, data) {
  const res = await fetch(path, {
    method: data ? 'POST' : 'GET',
    headers: {
      ...(token && !remote ? { authorization: 'Bearer ' + token } : {}),
      'Content-Type': 'application/json'
    },
    redirect: 'error',
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(25000)
  })
  const json = await res.json()
  if (res.status === 401 && path !== '/api/pair') {
    const wasOpen = !$('app').hidden
    token = device = null
    sessionStorage.removeItem('access')
    $('library').close()
    $('app').hidden = true
    $('login').hidden = false
    $('warning').textContent = json.error
    if (wasOpen) location.reload()
  }
  if (!res.ok) throw Object.assign(Error(json.error), { status: res.status })
  return json
}
function showList() {
  const query = $('filter').value.toLowerCase().trim()
  const matches = (text) => text.toLowerCase().includes(query)
  const nav = $('list')
  nav.replaceChildren()
  const groups = new Map()
  for (const t of threads) {
    if (!matches(t.project + ' ' + t.title + ' ' + t.id + ' ' + label(t.id))) continue
    if (!groups.has(t.root)) groups.set(t.root, [])
    groups.get(t.root).push(t)
  }
  for (const rows of groups.values()) {
    const title = el('h3', '', rows[0].project)
    title.append(el('span', '', rows.length + ' 个会话'))
    nav.append(title)
    for (const t of rows) {
      const b = el('button', 'thread')
      b.setAttribute('aria-current', String(t.id === selected))
      const row = el('div', 'row', label(t.id) + ' · ' + t.id.slice(-6))
      if (t.state) row.append(el('span', '', t.state))
      row.append(el('time', '', time(t.updated)))
      b.append(el('div', 'truncate', t.title), row)
      b.onclick = () => select(t)
      nav.append(b)
    }
  }
  if (native && !query) {
    const status = !native.sessions
      ? '索引不可用'
      : !native.online
        ? '只读 · 请在 Automations 启用连接'
        : native.sessions.length
          ? '本机已连接'
          : '授权目录中暂无会话'
    nav.append(el('div', 'empty', 'Antigravity · ' + status))
  }
  const names = (projects?.names || []).filter((name) => matches(name + ' Antigravity'))
  if (names.length) {
    nav.append(el('h3', '', 'Antigravity · 仅项目名称'))
    for (const name of names) nav.append(el('div', 'thread truncate', name))
  }
  if (projects) {
    const sessions = projects.sessions?.filter((t) =>
      matches(t.project + ' ' + t.title + ' Antigravity')
    )
    if (sessions?.length) {
      nav.append(el('h3', '', 'Antigravity · 会话摘要'))
      for (const t of sessions) {
        const row = el('div', 'thread', t.title)
        row.append(el('div', 'row', t.project + ' · ' + t.steps + ' 步 · 只读'))
        nav.append(row)
      }
    } else if (!query)
      nav.append(
        el('small', 'empty', sessions ? '暂无匹配的 Antigravity 会话' : 'Antigravity 索引不可用')
      )
  }
  if (!nav.childElementCount)
    nav.append(el('p', 'empty', query ? '没有匹配的项目或会话' : '授权目录中暂无会话'))
}
function select(t, load = true) {
  if (selected) drafts.set(selected, $('message').value)
  generation++
  selected = t?.id
  library.select(t)
  revision = undefined
  ready = false
  $('message').placeholder = '给 ' + label(selected) + ' 追加要求…'
  next = null
  latest = queueSnapshot = ''
  historyTurns.clear()
  $('older').hidden = true
  $('chat').replaceChildren()
  $('queue').replaceChildren()
  $('state').textContent = $('hint').textContent = $('note').textContent = ''
  $('composer').hidden = true
  $('app').classList.toggle('open', !!t)
  $('title').textContent = t?.title || '选择会话'
  $('info').textContent = t ? t.project + ' · ' + label(selected) + ' · ' + t.id.slice(-6) : ''
  $('message').value = drafts.get(selected) || ''
  showList()
  if (t && load) refresh().catch(() => online(false))
}
function draw(turns, prepend = false) {
  const box = $('scroll')
  const bottom = box.scrollHeight - box.scrollTop - box.clientHeight < 90
  const height = box.scrollHeight
  const previous = [...historyTurns.values()]
  if (prepend) historyTurns.clear()
  for (const turn of prepend ? [...turns, ...previous] : turns) historyTurns.set(turn.id, turn)
  const fragment = document.createDocumentFragment()
  for (const turn of historyTurns.values()) {
    for (const msg of turn.messages) {
      const article = el('article', msg.role)
      const meta = el('div', 'meta')
      meta.append(
        el(msg.role === 'agent' ? 'b' : 'span', '', msg.role === 'agent' ? label(selected) : '我'),
        el('time', '', time(turn.time))
      )
      const content = el('div')
      if (msg.role === 'agent') content.innerHTML = markdown.render(msg.text)
      else content.append(el('p', '', msg.text))
      article.append(meta, content)
      fragment.append(article)
    }
    const related = el('div', 'relatedFiles')
    related.dataset.turn = turn.id
    fragment.append(related)
    if (turn.operations)
      fragment.append(el('p', 'meta', turn.operations + ' 次工具操作 · ' + turn.state))
  }
  if (!fragment.childNodes.length) fragment.append(el('p', 'empty', '暂无可显示的消息'))
  $('chat').replaceChildren(fragment)
  library.attach()
  if (prepend) box.scrollTop += box.scrollHeight - height
  else if (bottom || !latest) box.scrollTop = box.scrollHeight
}
function drawQueue(data) {
  $('queue').replaceChildren()
  for (const q of data.queue) {
    const row = el('div', 'pending')
    row.append(el('span', '', '待执行 · ' + q.text))
    if (q.mine && !device?.readOnly) {
      if (data.canResume) {
        const start = el('button', '', '只读恢复')
        start.onclick = () => {
          if (confirm('尝试在 Mac 上只读恢复此原会话？仅适用于桌面未加载的会话。'))
            submit('start', { id: q.id })
        }
        row.append(start)
      }
      const cancel = el('button', '', '撤回')
      cancel.onclick = () => submit('withdraw', { id: q.id })
      row.append(cancel)
    }
    $('queue').append(row)
  }
}
async function refresh() {
  if (!selected || loading) return
  const stamp = ++generation
  const data = await api(detail(selected))
  if (stamp !== generation) return
  const snapshot = JSON.stringify(data.turns)
  if (snapshot !== latest) {
    const known = data.turns.some((t) => historyTurns.has(t.id))
    if (!latest || !known || (isAG(selected) && data.revision < revision)) {
      historyTurns.clear()
      next = data.next
    }
    $('older').hidden = !next
    draw(data.turns)
    latest = snapshot
  }
  const qs = JSON.stringify([data.queue, data.canResume])
  if (qs !== queueSnapshot) {
    drawQueue(data)
    queueSnapshot = qs
  }
  if (device?.readOnly) {
    ready = false
    $('composer').hidden = true
    $('state').textContent = data.state || data.turns.at(-1)?.state || ''
    $('hint').textContent = '此设备仅可查看。需要发送时，请在 Mac 上生成可收发的配对码。'
    online(true)
    return
  }
  if (isAG(selected)) {
    revision = data.revision
    if (waiting.get(selected) !== revision) waiting.delete(selected)
    const pending = waiting.has(selected)
    ready = data.canSend && !pending
    $('state').textContent = pending ? '等待同步' : data.state
    $('hint').textContent = pending ? 'Antigravity 已接收，正在等待原会话更新。' : data.hint
    $('composer').hidden = !ready
    online(true)
    return
  }
  ready = true
  $('state').textContent = data.working
    ? '正在处理'
    : data.queue.length
      ? '等待执行'
      : data.turns.at(-1)?.state || ''
  $('hint').textContent = data.queue.length
    ? '已进入原生队列。若未执行，请在 Mac 查看会话状态。'
    : '消息进入原会话队列，任务进行中时将在本轮后处理。'
  $('composer').hidden = false
  online(true)
}
$('older').onclick = async () => {
  if (!next || loading) return
  const stamp = ++generation
  $('older').disabled = loading = true
  try {
    const data = await api(detail(selected) + '?cursor=' + encodeURIComponent(next))
    if (stamp !== generation) return
    next = data.next
    $('older').hidden = !next
    draw(data.turns, true)
  } catch {
    $('note').textContent = '无法读取更早的消息'
  } finally {
    $('older').disabled = loading = false
  }
}
async function submit(action, data) {
  if (submitting || !selected || !connected) return
  const target = selected
  submitting = true
  controls()
  $('note').textContent = '提交中…'
  try {
    const ack = await api(detail(target) + '/' + action, data)
    if (ack.state === 'accepted') waiting.set(target, data.revision)
    if (action === 'queue' || action === 'send') {
      drafts.delete(target)
      pendingSends.delete(target)
    }
    if (target !== selected) return
    if (action === 'queue' || action === 'send') $('message').value = ''
    $('note').textContent = ''
    await refresh()
  } catch (error) {
    if (action === 'send' && error.status === 409) pendingSends.delete(target)
    if (target === selected)
      $('note').textContent = error.name === 'Error' ? error.message : '结果待核对，请勿重复发送'
  } finally {
    submitting = false
    controls()
  }
}
async function sync(force = false) {
  if (!initialized || !authenticated() || polling || (document.hidden && !force)) return
  polling = true
  try {
    if (force || !connected || Date.now() - lastList > 10000) {
      const data = await api('/api/threads')
      native = data.native
      const agRows = (native?.sessions || []).map((t) => ({ ...t, id: 'ag:' + t.id }))
      threads = [...data.threads, ...agRows].sort((a, b) => b.updated - a.updated)
      projects = data.antigravity
      lastList = Date.now()
      library.update()
      if (selected && !threads.some((t) => t.id === selected)) select()
      showList()
      if (force && threads.length && matchMedia('(min-width:761px)').matches) select(threads[0], false)
    }
    $('login').hidden = true
    $('app').hidden = false
    if (!remote) sessionStorage.setItem('access', token)
    await refresh()
    online(true)
  } catch {
    online(false)
    if (!$('login').hidden && authenticated()) $('warning').textContent = '无法连接，请检查服务是否运行'
  } finally {
    polling = false
  }
}
let lastList = 0
function showDevice(info) {
  device = info
  $('deviceInfo').hidden = !device
  $('askEdit').hidden = !!device?.readOnly
  if (device) {
    $('accessMode').textContent = device.readOnly ? '私网 · 只读' : '私网 · 可收发'
    $('deviceInfo').textContent = device.name + ' · ' + time(device.expires / 1000) + ' 到期'
    $('exit').textContent = '解除配对'
  }
}
async function connect() {
  $('connect').disabled = true
  try {
    const state = await api('/api/connection').catch((error) => {
      if (location.hostname === '127.0.0.1' && [401, 404].includes(error.status))
        return { remote: false }
      throw error
    })
    $('warning').textContent = ''
    remote = state.remote
    if (remote) {
      sessionStorage.removeItem('access')
      $('loginTitle').textContent = '配对这台设备'
      $('loginHelp').textContent =
        '请在 Mac 仓库目录运行 npm run devices -- pair' +
        (state.port && state.port !== 4320 ? ' --port ' + state.port : '') +
        '，输入 5 分钟内有效的一次性配对码。'
      $('codeLabel').textContent = '10 位配对码'
      $('code').inputMode = 'numeric'
      $('code').maxLength = 12
      $('code').autocomplete = 'one-time-code'
      $('deviceOptions').hidden = false
      $('connect').textContent = '配对并连接'
      showDevice(state.device)
    } else token = sessionStorage.getItem('access')
    initialized = true
    await sync(true)
  } catch {
    $('warning').textContent = '无法确认工作台地址，请检查私网和 Mac 服务后刷新。'
  } finally {
    $('connect').disabled = !initialized
  }
}
$('pair').onsubmit = async (event) => {
  event.preventDefault()
  if (!initialized || $('connect').disabled) return
  $('connect').disabled = true
  $('warning').textContent = ''
  const code = $('code').value.trim()
  $('code').value = ''
  try {
    if (remote) {
      showDevice(
        await api('/api/pair', { code, name: $('deviceName').value, remember: $('remember').checked })
      )
    } else token = code
    await sync(true)
  } catch (e) {
    $('warning').textContent = e.status ? e.message : '连接中断，请刷新检查是否配对成功。'
  } finally {
    $('connect').disabled = false
  }
}
$('composer').onsubmit = (event) => {
  event.preventDefault()
  if (!ready || !connected || !selected || submitting) return
  const text = $('message').value.trim()
  if (!text) return
  const previous = pendingSends.get(selected)
  const payload = previous?.text === text ? previous : { key: crypto.randomUUID(), text, revision }
  pendingSends.set(selected, payload)
  submit(isAG(selected) ? 'send' : 'queue', payload)
}
$('message').oninput = controls
$('filter').oninput = showList
$('exit').onclick = async () => {
  if (remote) {
    if (!confirm('解除这台设备的配对？下次连接需要 Mac 生成新配对码。')) return
    try {
      await api('/api/logout', {})
    } catch {
      $('deviceInfo').textContent = '未确认解除成功。请在 Mac 检查设备列表。'
      return
    }
  }
  sessionStorage.removeItem('access')
  location.reload()
}
$('back').onclick = () => select()
function legacyLibrary() {
  $('openLibrary').textContent = '请重启本机服务以使用项目产物'
  $('openLibrary').disabled = true
  return { select() {}, attach() {}, update() {} }
}
const library =
  typeof setupLibrary !== 'function'
    ? legacyLibrary()
    : setupLibrary({
        api,
        threads: () => threads,
        async returnToChat(thread, path, turn, edit) {
          select(thread, false)
          if (edit) {
            const old = $('message').value
            $('message').value = (old ? old + '\n' : '') + '请修改「' + path + '」：'
            drafts.set(thread.id, $('message').value)
          }
          try {
            await refresh()
            if (thread.id !== selected) return
            if (edit) {
              if (!$('composer').hidden) $('message').focus()
              else $('note').textContent = '已保留修改草稿，原会话可发送后即可编辑。'
            } else if (turn) {
              const card = Array.from($('chat').querySelectorAll('.relatedFiles')).find(
                (n) => n.dataset.turn === turn
              )
              if (card) card.scrollIntoView({ block: 'center' })
              else $('note').textContent = '关联消息位于更早的记录，可向上加载查看。'
            }
          } catch {
            online(false)
          }
        }
      })
document.addEventListener('visibilitychange', () => sync())
window.addEventListener('online', () => sync())
window.addEventListener('pageshow', (e) => {
  if (e.persisted && remote) location.reload()
})
setInterval(() => sync(), 2300)
connect()
