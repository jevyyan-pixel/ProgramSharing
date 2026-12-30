import { parentPort, workerData } from 'node:worker_threads'
import { fromBufferPromise } from 'yauzl'
import mammoth from 'mammoth'

const buffer = Buffer.from(workerData)
const zip = await fromBufferPromise(buffer)
let total = 0,
  found = false
try {
  if (zip.entryCount > 2500) throw Error('Too many entries')
  for await (const entry of zip.eachEntry()) {
    total += entry.uncompressedSize
    if (total > 64 * 1024 * 1024 || entry.isEncrypted()) throw Error('Unsupported archive')
    if (entry.fileName === 'word/document.xml') found = true
  }
} finally {
  zip.close()
}
if (!found) throw Error('Missing document')
const result = await mammoth.convertToHtml(
  { buffer },
  { externalFileAccess: false, includeEmbeddedStyleMap: false }
)
parentPort.postMessage(result.value)
