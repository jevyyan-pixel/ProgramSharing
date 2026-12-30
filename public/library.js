'use strict'
function setupLibrary({ api, threads, returnToChat }) {
  const dialog = $('library'),
    stage = $('stage'),
    tools = $('viewTools'),
    project = $('projectFilter'),
    query = $('fileQuery')
  const reasons = { created: '创建', changed: '修改', referenced: '引用' }
  const groups = {
    全部: [],
    文档: ['markdown', 'word', 'pdf'],
    网页: ['web'],
    图片: ['image'],
    视频: ['video'],
    音频: ['audio'],
    其他: ['text', 'download']
  }
  let current,
    catalog,
    mode = 'featured',
    kind = '全部',
    limit = 60,
    loading = false,
    error = '',
    active,
    generation = 0,
    pdfTask,
    previous
  const name = (f) => f.path.split('/').pop()
  const bytes = (n) =>
    n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
  const related = (f) => current && f.links.find((l) => l.id === current.id)
  function button(text, action, aria) {
    const b = el('button', '', text)
    b.onclick = action
    if (aria) b.setAttribute('aria-label', aria)
    return b
  }
  function attach() {
    const matches = catalog?.files.filter(related) || []
    $('openRelated').hidden = !current
    $('openRelated').textContent = '产物' + (catalog ? ' ' + matches.length : '')
    const box = $('scroll'),
      bottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80
    for (const row of $('chat').querySelectorAll('.relatedFiles')) {
      const items = matches.filter((f) => related(f).turn === row.dataset.turn)
      const key = items.map((f) => f.id).join()
      if (row.dataset.key === key) continue
      row.dataset.key = key
      row.replaceChildren(
        ...items.map((f) => {
          const b = button('', () => openShelf(true, f.id))
          b.className = 'attachment'
          b.title = f.path
          b.append(el('span', '', f.ext.toUpperCase() + ' · ' + name(f)))
          return b
        })
      )
    }
    if (bottom) box.scrollTop = box.scrollHeight
  }
  function select(t) {
    current = t
    if (!t && mode === 'related') mode = 'featured'
    attach()
    if (dialog.open) render()
  }
  async function update(force = false) {
    if (loading) return
    loading = true
    $('rescan').disabled = true
    try {
      const suffix = force ? '?refresh=1' : catalog && !error ? '?since=' + catalog.revision : ''
      const data = await api('/api/artifacts' + suffix)
      if (data.unchanged) return
      error = ''
      catalog = data
      $('allCount').textContent = data.files.filter((f) => f.featured).length
      attach()
      if (dialog.open) {
        render()
        if (active) {
          const next = data.files.find((f) => f.id === active.id)
          if (!next) {
            clearReader()
            $('viewNote').textContent = '文件已移除，请返回列表'
            $('sourceBar').hidden = true
          } else if (next.version !== active.version) {
            $('viewNote').replaceChildren(
              '文件有更新 ',
              button('打开新版', () => read(next))
            )
            $('save').hidden = true
          } else if (JSON.stringify(next.links) !== JSON.stringify(active.links)) {
            sources(next, $('sourceSelect').value)
            active = next
          }
        }
      }
    } catch (e) {
      error = '扫描失败，请点击刷新重试。'
      $('fileStatus').textContent = error
    } finally {
      loading = false
      $('rescan').disabled = false
    }
  }
  function reset() {
    limit = 60
    $('fileList').scrollTop = 0
    render()
  }
  function render() {
    const list = $('fileList')
    for (const b of $('modes').children) {
      b.hidden = b.dataset.mode === 'related' && !current
      b.setAttribute('aria-pressed', b.dataset.mode === mode)
    }
    for (const b of $('kinds').children) b.setAttribute('aria-pressed', b.textContent === kind)
    project.disabled = mode === 'related'
    project.hidden = mode === 'related' && (current?.roots?.length || 0) > 1
    if (!catalog) {
      $('fileStatus').textContent = error || '正在识别文件与会话…'
      return
    }
    const before = project.value
    project.replaceChildren(
      new Option('全部项目', ''),
      ...catalog.projects.map((p, i) => new Option(p, i))
    )
    project.value = before
    const term = query.value.trim().toLowerCase()
    const files = catalog.files.filter((f) => {
      if (mode === 'related') {
        if (!related(f)) return false
      } else if (
        (project.value !== '' && f.root !== Number(project.value)) ||
        (mode === 'featured' && !f.featured)
      )
        return false
      if (kind !== '全部' && !groups[kind].includes(f.kind)) return false
      return (
        !term ||
        [f.path, catalog.projects[f.root], ...f.links.map((l) => l.title)]
          .join(' ')
          .toLowerCase()
          .includes(term)
      )
    })
    $('fileStatus').textContent =
      error || files.length + ' 项 · 最近更新优先' + (catalog.partial ? ' · 部分文件或会话未扫描' : '')
    const cards = files.slice(0, limit).map((f) => {
      const b = button('', () => read(f))
      b.className = 'fileCard'
      b.dataset.file = f.id
      const data = el('span', 'fileData'),
        badge = el('span', 'format', f.ext.toUpperCase().slice(0, 5))
      badge.dataset.kind = f.kind
      const link = mode === 'related' ? related(f) : f.links[0]
      const where = [catalog.projects[f.root], ...f.path.split('/').slice(0, -1)].join('/')
      data.append(
        el('strong', '', name(f)),
        el('small', '', time(f.updated) + ' · ' + bytes(f.size) + ' · ' + where),
        el(
          'small',
          link ? 'evidence' : '',
          link
            ? label(link.id) +
                ' ' +
                reasons[link.reason] +
                ' · ' +
                link.title +
                (f.links.length > 1 ? ' 等 ' + f.links.length + ' 个会话' : '')
            : '项目文件 · 暂无关联会话'
        )
      )
      b.append(badge, data)
      return b
    })
    if (!cards.length) {
      cards.push(
        el(
          'p',
          'empty',
          mode === 'related' && !term && kind === '全部'
            ? '近期消息里没有找到可确认的文件路径'
            : '没有匹配的文件'
        )
      )
      if (mode !== 'files')
        cards.push(
          button('查看全部文件', () => {
            mode = 'files'
            query.value = ''
            kind = '全部'
            reset()
          })
        )
    }
    if (files.length > limit) {
      const more = button('加载更多', () => {
        limit += 60
        render()
      })
      more.id = 'moreFiles'
      cards.push(more)
    }
    const focus = document.activeElement?.dataset.file
    list.replaceChildren(...cards)
    if (focus) cards.find((c) => c.dataset.file === focus)?.focus({ preventScroll: true })
  }
  function openShelf(local, id) {
    mode = local ? 'related' : 'featured'
    project.value = local && current?.root != null ? String(current.root) : ''
    query.value = ''
    kind = '全部'
    $('kinds').scrollLeft = 0
    dialog.showModal()
    reset()
    const file = catalog?.files.find((f) => f.id === id)
    if (file) read(file)
    update()
  }
  $('openLibrary').onclick = () => openShelf(false)
  $('openRelated').onclick = () => openShelf(true)
  $('closeShelf').onclick = () => dialog.close()
  $('rescan').onclick = () => update(true)
  project.onchange = query.oninput = reset
  for (const b of $('modes').children)
    b.onclick = () => {
      mode = b.dataset.mode
      if (mode === 'related') project.value = String(current.root)
      reset()
    }
  for (const key of Object.keys(groups))
    $('kinds').append(
      button(key, () => {
        kind = key
        reset()
      })
    )
  setInterval(() => {
    if (dialog.open && !document.hidden) update()
  }, 5000)

  function sources(file, preferred) {
    const select = $('sourceSelect')
    $('sourceBar').hidden = false
    const choices = threads().filter((t) => (t.roots || [t.root]).includes(file.root))
    const options = file.links.length
      ? file.links.filter((l) => choices.some((t) => t.id === l.id))
      : choices
    select.replaceChildren(...options.map((t) => new Option(label(t.id) + ' · ' + t.title, t.id)))
    if (!file.links.length)
      select.prepend(new Option(choices.length ? '选择同项目会话' : '没有可用会话', ''))
    select.value = options.some((t) => t.id === preferred)
      ? preferred
      : (related(file) || file.links[0])?.id || ''
    select.disabled = !options.length
    select.onchange = () => {
      const link = file.links.find((l) => l.id === select.value)
      $('sourceText').textContent =
        (link ? label(link.id) + ' ' + reasons[link.reason] : '未关联') + ' · ' + file.path
      $('goChat').disabled = $('askEdit').disabled = !select.value
    }
    select.onchange()
    function go(edit) {
      const t = threads().find((t) => t.id === select.value && (t.roots || [t.root]).includes(file.root))
      if (!t) {
        sources(file)
        return
      }
      const turn = file.links.find((l) => l.id === t.id)?.turn
      close()
      const path = t.roots?.length > 1 ? catalog.projects[file.root] + '/' + file.path : file.path
      returnToChat(t, path, turn, edit)
    }
    $('goChat').onclick = () => go(false)
    $('askEdit').onclick = () => go(true)
  }
  function clearReader() {
    generation++
    active = null
    pdfTask?.destroy().catch(() => {})
    pdfTask = null
    for (const media of stage.querySelectorAll('video,audio')) {
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
    stage.replaceChildren()
    tools.replaceChildren()
    tools.hidden = true
    $('save').hidden = true
    $('save').removeAttribute('href')
    $('viewNote').textContent = ''
  }
  function back() {
    clearReader()
    $('reader').hidden = true
    $('shelf').hidden = false
    dialog.setAttribute('aria-labelledby', 'libTitle')
    if (previous?.isConnected && $('shelf').contains(previous)) previous.focus({ preventScroll: true })
    else $('closeShelf').focus()
  }
  function close() {
    back()
    dialog.close()
  }
  $('closeReader').onclick = back
  dialog.oncancel = (e) => {
    if (!$('reader').hidden) {
      e.preventDefault()
      back()
    }
  }
  function fail(message) {
    stage.replaceChildren(el('p', 'empty', message || '无法预览此文件，请下载原文件'))
    tools.hidden = true
  }
  function viewer(pages, draw) {
    let page = 1,
      scale = 1
    const zoom = button('100%', () => change(0, 1), '恢复大小')
    const less = button('−', () => change(0, scale - 0.5), '缩小'),
      more = button('+', () => change(0, scale + 0.5), '放大')
    const prev = button('‹', () => change(-1), '上一页'),
      next = button('›', () => change(1), '下一页'),
      counter = el('span')
    async function change(delta, amount = scale) {
      page += delta
      scale = amount
      for (const b of [prev, next, less, more, zoom]) b.disabled = true
      zoom.textContent = scale * 100 + '%'
      counter.textContent = page + ' / ' + pages
      await draw(page, scale)
      prev.disabled = page <= 1
      next.disabled = page >= pages
      less.disabled = scale <= 0.5
      more.disabled = scale >= 4
      zoom.disabled = false
    }
    if (pages > 1) tools.append(prev, counter, next)
    tools.append(less, zoom, more)
    tools.hidden = false
    change(0)
  }
  async function pdf(url, valid) {
    const lib = await import('/pdf/pdf.mjs')
    if (!valid()) return
    lib.GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.mjs'
    pdfTask = lib.getDocument({
      url,
      cMapUrl: location.origin + '/pdf/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: location.origin + '/pdf/standard_fonts/',
      useWasm: false,
      isEvalSupported: false
    })
    const doc = await pdfTask.promise
    if (!valid()) return
    viewer(doc.numPages, async (n, scale) => {
      try {
        const p = await doc.getPage(n)
        if (!valid()) return
        const unit = p.getViewport({ scale: 1 }),
          width = Math.min(950, stage.clientWidth) * scale
        const viewport = p.getViewport({
          scale: Math.min(
            (width * Math.min(devicePixelRatio, 2)) / unit.width,
            Math.sqrt(4000000 / (unit.width * unit.height))
          )
        })
        const canvas = el('canvas')
        canvas.style.width = width + 'px'
        canvas.width = viewport.width
        canvas.height = viewport.height
        await p.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
        if (valid()) {
          stage.replaceChildren(canvas)
          stage.scrollTo(0, 0)
        }
        p.cleanup()
      } catch {
        if (valid()) fail()
      }
    })
  }
  async function read(file) {
    if ($('reader').hidden) previous = document.activeElement
    clearReader()
    const stamp = generation,
      valid = () => generation === stamp
    active = file
    $('shelf').hidden = true
    $('reader').hidden = false
    dialog.setAttribute('aria-labelledby', 'fileTitle')
    $('closeReader').focus()
    $('fileTitle').textContent = name(file)
    $('fileInfo').textContent =
      file.ext.toUpperCase() + ' · ' + bytes(file.size) + ' · ' + time(file.updated)
    $('viewNote').textContent =
      { web: '静态预览 · 已停用脚本和外部资源', word: '阅读版 · 排版可能与 Word 有差异' }[file.kind] ||
      ''
    stage.append(el('p', 'empty', '正在加载…'))
    sources(file)
    const route = '/api/artifacts/' + file.id
    try {
      const { url } = await api(route + '/access', {})
      if (!valid()) return
      $('save').href = url + '?download=1'
      $('save').download = name(file)
      $('save').hidden = false
      if (file.kind === 'download') return fail('请下载原文件后打开')
      if (file.kind === 'pdf') return await pdf(url, valid)
      if (['video', 'audio', 'image'].includes(file.kind)) {
        const media = el(file.kind === 'image' ? 'img' : file.kind)
        media.onerror = () => {
          if (valid()) fail('当前浏览器无法打开该格式，请下载原文件')
        }
        stage.replaceChildren(media)
        if (file.kind === 'image') {
          media.alt = name(file)
          viewer(1, (_, scale) => {
            media.style.width = scale * 100 + '%'
          })
        } else {
          media.controls = true
          media.playsInline = true
          media.preload = 'metadata'
        }
        media.src = url
        return
      }
      const result = await api(route + '/preview')
      if (!valid()) return
      if (result.text !== undefined) stage.replaceChildren(el('pre', '', result.text))
      else {
        const frame = el('iframe')
        frame.setAttribute('sandbox', '')
        frame.title = name(file)
        frame.srcdoc = result.html
        stage.replaceChildren(frame)
      }
    } catch (e) {
      if (valid()) fail(e.status ? e.message : '预览失败，请刷新重试或下载原文件')
    }
  }
  return { select, attach, update }
}
