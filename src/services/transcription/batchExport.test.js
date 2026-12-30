import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createBatchArchive } from './batchExport'

describe('batch transcript export', () => {
  it('keeps transcripts with the same source filename separate in a ZIP', () => {
    const archive = createBatchArchive([
      { position: 1, name: 'meeting.wav', segments: [{ text: 'First', start: 0, end: 1 }] },
      { position: 2, name: 'meeting.wav', segments: [{ text: 'Second', start: 0, end: 1 }] },
    ], 'txt')
    const files = unzipSync(archive)
    expect(Object.keys(files)).toEqual(['01-meeting.txt', '02-meeting.txt'])
    expect(strFromU8(files['01-meeting.txt'])).toBe('First')
    expect(strFromU8(files['02-meeting.txt'])).toBe('Second')
  })
})
