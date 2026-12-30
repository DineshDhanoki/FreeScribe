import { strToU8, zipSync } from 'fflate'
import { serializeTranscript } from './transcript'

export function batchExportName(item, format) {
  const stem = item.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80) || 'audio'
  return `${String(item.position).padStart(2, '0')}-${stem}.${format}`
}

export function createBatchArchive(items, format) {
  const files = Object.fromEntries(items.map((item) => {
    const payload = serializeTranscript(item.segments, format)
    return [batchExportName(item, format), strToU8(payload.content)]
  }))
  return zipSync(files)
}
