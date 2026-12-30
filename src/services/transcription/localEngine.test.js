import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkLocalEngine, transcribeLocally } from './localEngine'

afterEach(() => vi.unstubAllGlobals())

describe('local WhisperS2T client', () => {
  it('requires an explicit token and spoken language before sending audio', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const file = new File(['audio'], 'voice.wav', { type: 'audio/wav' })
    await expect(transcribeLocally(file, { token: '', language: 'en' })).rejects.toThrow('connection token')
    await expect(transcribeLocally(file, { token: 'secret', language: 'auto' })).rejects.toThrow('spoken language')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends the selected file to loopback with the token and reads timed segments', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ segments: [{ text: 'Hello', start: 0, end: 1 }], languageId: 'en', modelId: 'Xenova/whisper-tiny' }) })
    vi.stubGlobal('fetch', fetch)
    const file = new File(['audio'], 'voice.wav', { type: 'audio/wav' })
    const result = await transcribeLocally(file, { token: ' secret ', language: 'hi', task: 'translate' })
    expect(result.segments[0].text).toBe('Hello')
    const [url, options] = fetch.mock.calls[0]
    expect(url).toContain('http://127.0.0.1:8765/transcribe?')
    expect(url).toContain('language=hi')
    expect(url).toContain('task=translate')
    expect(options.body).toBe(file)
    expect(options.headers.Authorization).toBe('Bearer secret')
  })

  it('reports invalid tokens and checks the local service', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'Invalid connection token.' }) })
    vi.stubGlobal('fetch', fetch)
    await expect(checkLocalEngine('bad')).rejects.toThrow('Invalid connection token')
  })
})
