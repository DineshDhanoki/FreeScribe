import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { mockBrowserApis } from './helpers/mockBrowserApis.js'

test('a failed commit preserves the old transcript and offers an importable backup of the edits', async ({ page }) => {
  await mockBrowserApis(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Start recording' }).click()
  await page.getByRole('button', { name: 'Stop recording' }).click()
  await page.getByRole('button', { name: 'Transcribe audio' }).click()
  const save = page.getByRole('button', { name: 'Save locally' })
  await save.click()
  await expect(page.getByText('Project saved locally.')).toBeVisible()

  // Exercise a real IndexedDB rollback after put succeeds, not a rejected save mock.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      IDBObjectStore.prototype.put = put
      const request = put.apply(this, args)
      request.addEventListener('success', () => this.transaction.abort())
      return request
    }
  })
  const editor = page.getByRole('textbox', { name: 'Transcript segment 1' })
  await editor.fill('Edited draft')
  await save.click()
  await expect(page.getByRole('alert')).toContainText('Changes not saved')
  await expect(page.getByText('Project saved locally.')).toHaveCount(0)
  await expect(editor).toHaveValue('Edited draft')

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download project backup' }).click()
  const path = await (await download).path()
  const backup = JSON.parse(await readFile(path, 'utf8'))
  expect(backup.project.segments[0].text).toBe('Edited draft')
  expect(backup.project).not.toHaveProperty('audio')

  await page.reload()
  await page.getByText('Projects', { exact: true }).click()
  await page.getByRole('button', { name: /^Synthetic mobile transcript\s/ }).click()
  await expect(editor).toHaveValue('Synthetic mobile transcript')
  await page.getByText('Projects', { exact: true }).click()
  const restored = page.getByRole('button', { name: /^Edited draft\s/ })
  await expect(restored).toHaveCount(0)
  await page.locator('input[accept*="application/json"]').setInputFiles(path)
  await restored.click()
  await expect(editor).toHaveValue('Edited draft')
})
