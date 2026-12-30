import { test, expect } from '@playwright/test'
import { Buffer } from 'node:buffer'
import { expectNoHorizontalOverflow } from './helpers/responsive.js'

test('batch selection remains usable without starting a model download', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Open batch transcription' }).click()
  await expect(page.getByRole('heading', { name: 'Transcribe multiple files' })).toBeVisible()
  await page.getByLabel('Choose audio files for batch transcription').setInputFiles([
    { name: 'first.wav', mimeType: 'audio/wav', buffer: Buffer.from('one') },
    { name: 'second.wav', mimeType: 'audio/wav', buffer: Buffer.from('two') },
  ])
  await expect(page.getByText('first.wav')).toBeVisible()
  await expect(page.getByText('second.wav')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start batch' })).toBeEnabled()
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: 'Clear batch' }).click()
  await expect(page.getByRole('button', { name: 'Start batch' })).toBeDisabled()
})

test('local WhisperS2T batch result opens in the FreeScribe editor', async ({ page }) => {
  await page.route('http://127.0.0.1:8765/**', async (route) => {
    const headers = {
      'access-control-allow-origin': 'http://127.0.0.1:4174',
      'access-control-allow-headers': 'Authorization, Content-Type',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-private-network': 'true',
    }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({
      segments: [{ index: 0, text: 'Local WhisperS2T result', start: 0, end: 1 }],
      languageId: 'en', modelId: 'Xenova/whisper-base',
    }) })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Open batch transcription' }).click()
  await page.getByLabel('Batch transcription engine').selectOption('local')
  await page.getByLabel('Connection token').fill('test-token')
  await page.getByLabel('Choose audio files for batch transcription').setInputFiles({
    name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.from('fake audio'),
  })
  await page.getByRole('button', { name: 'Start batch' }).click()
  await expect(page.getByText('1 of 1 completed')).toBeVisible()
  await page.getByRole('button', { name: 'Open in editor' }).click()
  await expect(page.getByText('Local WhisperS2T result')).toBeVisible()
})
