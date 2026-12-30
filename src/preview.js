import MarkdownIt from 'markdown-it'
import { parse, serialize } from 'parse5'
import { Worker } from 'node:worker_threads'
import { Problem } from './workspace.js'

export const mime = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  gif: 'image/gif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  pdf: 'application/pdf'
}
const MB = 1024 * 1024
const md = new MarkdownIt({ html: false, breaks: true })
const paper = `body{margin:auto;max-width:48rem;padding:1rem 1.2rem 4rem;color:#182022;background:white;font:17px/1.8 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,h4{line-height:1.35;margin:1.25em 0 .45em}h1{font-size:1.58em}h2{font-size:1.28em}h3{font-size:1.1em}
img{max-width:100%;height:auto}table{display:block;overflow:auto;border-collapse:collapse;font-size:.9em}td,th{padding:.45em .75em;border:1px solid #ccd6db}
th{background:#eef3f5}blockquote{margin:1em 0;padding-left:1em;border-left:4px solid #85bca6;color:#536567}
pre,code{font-size:.9em;background:#edf1f1;border-radius:5px}pre{padding:14px;overflow:auto}ul,ol{padding-left:1.4em}`
let workers = 0
async function convertWord(buffer) {
  if (workers >= 2) throw new Problem(429, '文档转换繁忙，请稍后再试')
  workers++
  let worker, timer
  try {
    worker = new Worker(new URL('./word-worker.js', import.meta.url), {
      workerData: buffer,
      resourceLimits: { maxOldGenerationSizeMb: 192 },
      execArgv: []
    })
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Problem(422, '无法转换此 Word 文件，请下载原文件'))
      timer = setTimeout(fail, 12000)
      worker.once('message', resolve)
      worker.once('error', fail)
      worker.once('exit', fail)
    })
  } finally {
    clearTimeout(timer)
    workers--
    await worker?.terminate()
  }
}

const denied = new Set(
  'script noscript template base meta iframe frame frameset object embed portal applet source track audio video canvas noembed xmp plaintext textarea'.split(
    ' '
  )
)
const attributes = new Set(
  'class id style title alt width height lang dir role colspan rowspan align bgcolor border cellspacing cellpadding open start type value checked disabled placeholder for'.split(
    ' '
  )
)
function attr(node, name) {
  return node.attrs?.find((a) => a.name === name)?.value
}
const dataImage = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z0-9+/=\s]+$/i

// Only static content enters a scriptless, opaque-origin iframe. Resolve assets
// by the same project index as the reader, never by fetching a URL from a file.
async function staticPage(html, file, catalog) {
  if (Buffer.byteLength(html) > 24 * MB) throw new Problem(413, '文档内容过大，请下载原文件')
  const tree = parse(html)
  let remaining = 14 * MB,
    nodes = 0
  async function image(parent, path) {
    if (dataImage.test(path || '')) return path
    const asset = path && catalog.linked(parent, path)
    if (!asset || asset.kind !== 'image' || asset.size > remaining) return ''
    remaining -= asset.size
    const raw = await catalog.bytes(asset, 14 * MB)
    return 'data:' + mime[asset.ext] + ';base64,' + raw.toString('base64')
  }
  async function css(text, parent) {
    let out = '',
      last = 0
    for (const match of text.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi)) {
      const src = await image(parent, match[2])
      out += text.slice(last, match.index) + (src ? 'url("' + src + '")' : 'none')
      last = match.index + match[0].length
    }
    return (out + text.slice(last)).replace(/<\/style/gi, '')
  }
  async function clean(node, depth) {
    if (++nodes > 60000 || depth > 100) throw new Problem(413, '文档结构过大，请下载原文件')
    if (!node.childNodes) return
    const kept = []
    for (const child of node.childNodes) {
      const tag = child.tagName
      if (child.nodeName === '#comment' || denied.has(tag)) continue
      if (tag === 'link') {
        const path = attr(child, 'href')
        const style = path && catalog.linked(file, path)
        if (
          attr(child, 'rel') !== 'stylesheet' ||
          style?.ext !== 'css' ||
          style.size > Math.min(remaining, MB)
        )
          continue
        remaining -= style.size
        const text = await css((await catalog.bytes(style, MB)).toString(), style)
        child.tagName = child.nodeName = 'style'
        child.childNodes = [{ nodeName: '#text', value: text, parentNode: child }]
      }
      if (tag === 'style') {
        for (const part of child.childNodes) if (part.value) part.value = await css(part.value, file)
      }
      if (child.attrs) {
        const src = tag === 'img' ? await image(file, attr(child, 'src')) : null
        child.attrs = child.attrs.filter((a) => attributes.has(a.name) || a.name.startsWith('data-'))
        const style = child.attrs.find((a) => a.name === 'style')
        if (style) style.value = await css(style.value, file)
        if (src) child.attrs.push({ name: 'src', value: src })
      }
      await clean(child, depth + 1)
      kept.push(child)
    }
    node.childNodes = kept
  }
  await clean(tree, 0)
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
  return serialize(tree).replace(
    /<head[^>]*>/i,
    (head) =>
      head +
      '<meta http-equiv="Content-Security-Policy" content="' +
      policy +
      '"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<style>' +
      (file.kind === 'web' ? 'body{background:white}img{max-width:100%}' : paper) +
      '</style>'
  )
}

export async function preview(file, catalog) {
  if (!['text', 'web', 'markdown', 'word'].includes(file.kind))
    throw new Problem(415, '请使用媒体预览或下载')
  const data = await catalog.bytes(file, (file.kind === 'word' ? 16 : 2) * MB)
  if (file.kind === 'text') return { text: data.toString() }
  const html =
    file.kind === 'word'
      ? await convertWord(data)
      : file.kind === 'markdown'
        ? md.render(data.toString())
        : data.toString()
  return { html: await staticPage(html, file, catalog) }
}
