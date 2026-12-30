import { validateAudioFile } from '../audio/audio'

const SERVICE_URL = 'http://127.0.0.1:8765'

async function readResponse(response) {
  let payload
  try { payload = await response.json() } catch { throw new Error('The local service returned an unreadable response.') }
  if (!response.ok) throw new Error(payload.error || `Local service returned HTTP ${response.status}.`)
  return payload
}

async function request(path, token, options = {}) {
  if (!token.trim()) throw new Error('Paste the connection token printed by the local service.')
  let response
  try {
    response = await fetch(`${SERVICE_URL}${path}`, {
      ...options,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token.trim()}`, ...options.headers },
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new Error('Cannot reach the local service. Start it and allow this exact FreeScribe origin.')
  }
  return readResponse(response)
}

export function checkLocalEngine(token) {
  return request('/health', token)
}

export async function transcribeLocally(file, { token, language, task = 'transcribe', signal }) {
  if (!file?.name && file?.type?.startsWith('audio/')) {
    const extension = file.type.includes('mp4') ? 'm4a' : 'webm'
    file = new File([file], `recording.${extension}`, { type: file.type })
  }
  validateAudioFile(file)
  if (!language || language === 'auto') throw new Error('Choose a spoken language for WhisperS2T.')
  const query = new URLSearchParams({ filename: file.name, language, task })
  const result = await request(`/transcribe?${query}`, token, {
    method: 'POST',
    body: file,
    signal,
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
  })
  if (!Array.isArray(result.segments) || !result.segments.every((segment) => typeof segment.text === 'string')) {
    throw new Error('The local service returned an invalid transcript.')
  }
  return result
}
