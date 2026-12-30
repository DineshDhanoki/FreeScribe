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
