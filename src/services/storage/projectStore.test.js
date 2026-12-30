import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearProjects, deleteProject, getProject, listProjects, openProjectDatabase, PROJECT_SCHEMA_VERSION, saveProject } from './projectStore'

describe('project store', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['put', 'delete', 'clear'])('rejects an aborted transaction even after %s succeeds', async (method) => {
    const original = await saveProject({ name: 'Original', segments: [{ text: 'Keep me' }] })
    const operation = IDBObjectStore.prototype[method]
    vi.spyOn(IDBObjectStore.prototype, method).mockImplementationOnce(function (...args) {
      const request = operation.apply(this, args)
      request.addEventListener('success', () => this.transaction.abort())
      return request
    })
    const write = {
      put: () => saveProject({ ...original, name: 'Edited' }),
      delete: () => deleteProject(original.id),
      clear: () => clearProjects(),
    }
    await expect(write[method]()).rejects.toMatchObject({ name: 'AbortError' })
    expect(await getProject(original.id)).toEqual(original)
  })

  it.each(['QuotaExceededError', 'SecurityError'])('keeps the previous save on %s', async (name) => {
    const original = await saveProject({ name: 'Original', segments: [{ text: 'Keep me' }] })
    const fail = () => { throw new DOMException('Storage failure', name) }
    if (name === 'QuotaExceededError') vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(fail)
    else vi.spyOn(indexedDB, 'open').mockImplementationOnce(fail)

    await expect(saveProject({ ...original, segments: [{ text: 'Edited' }] })).rejects.toMatchObject({ name })
    expect(await getProject(original.id)).toEqual(original)
  })

  it('rejects blocked opens and closes any connection that arrives later', async () => {
    const original = await saveProject({ name: 'Original', segments: [{ text: 'Keep me' }] })
    const request = {}
    vi.spyOn(indexedDB, 'open').mockReturnValueOnce(request)
    const pending = saveProject({ ...original, name: 'Edited' })
    request.onblocked()
    await expect(pending).rejects.toMatchObject({ name: 'BlockedError' })
    request.result = { close: vi.fn() }
    request.onsuccess()
    expect(request.result.close).toHaveBeenCalledOnce()
    expect(await getProject(original.id)).toEqual(original)
  })

  it('releases open connections for an upgrade and refuses to downgrade the database', async () => {
    const original = await saveProject({ name: 'Keep', segments: [{ text: 'Still here' }] })
    await openProjectDatabase()
    const upgraded = await new Promise((resolve, reject) => {
      const request = indexedDB.open('freescribe', 2)
      request.onsuccess = () => resolve(request.result)
      request.onblocked = () => reject(new Error('Upgrade blocked by stale connection'))
      request.onerror = () => reject(request.error)
    })
    await expect(listProjects()).rejects.toMatchObject({ name: 'VersionError' })
    const request = upgraded.transaction('projects').objectStore('projects').get(original.id)
    await new Promise((resolve) => { request.onsuccess = resolve })
    expect(request.result).toEqual(original)
    upgraded.close()
  })

  it('keeps corrupt and future records intact without hiding healthy projects', async () => {
    const healthy = await saveProject({ name: 'Readable', segments: [{ text: 'hello' }] })
    const records = [
      { ...healthy, id: 'bad', segments: [null] },
      { ...healthy, id: 'future', schemaVersion: PROJECT_SCHEMA_VERSION + 1 },
    ]
    const db = await openProjectDatabase()
    const tx = db.transaction('projects', 'readwrite')
    for (const record of records) tx.objectStore('projects').put(record)
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
    const library = await listProjects()
    expect(library).toContainEqual(healthy)
    expect(library.filter((entry) => entry.unreadable)).toHaveLength(2)
    for (const record of records) {
      await expect(getProject(record.id)).rejects.toThrow(/unreadable|unsupported/i)
      await expect(saveProject(record)).rejects.toThrow(/unreadable|unsupported/i)
      const request = db.transaction('projects').objectStore('projects').get(record.id)
      await new Promise((resolve) => { request.onsuccess = resolve })
      expect(request.result).toEqual(record)
    }
    db.close()
  })

  it('saves, retrieves, and lists projects by update time', async () => {
    const saved = await saveProject({ name: 'Demo', segments: [{ text: 'hello' }], translation: 'hola', translationLanguageId: 'spa_Latn', modelId: 'model', languageId: 'hi', metrics: { elapsedMs: 100 } })
    expect(saved.id).toBeTruthy()
    expect(saved.schemaVersion).toBe(PROJECT_SCHEMA_VERSION)
    expect(await getProject(saved.id)).toMatchObject({ name: 'Demo', segments: [{ text: 'hello' }], translation: 'hola', translationLanguageId: 'spa_Latn', modelId: 'Xenova/whisper-tiny.en', languageId: 'hi', metrics: { elapsedMs: 100 } })
    expect((await listProjects()).map((project) => project.id)).toContain(saved.id)
  })

  it('updates an existing project without changing its creation time', async () => {
    const first = await saveProject({ name: 'Draft', segments: [] })
    const second = await saveProject({ ...first, name: 'Updated' })
    expect(second.id).toBe(first.id)
    expect(second.createdAt).toBe(first.createdAt)
    expect((await listProjects())).toHaveLength(1)
  })

  it('clears every locally saved project', async () => {
    await saveProject({ name: 'One', segments: [] })
    await saveProject({ name: 'Two', segments: [] })
    await clearProjects()
    expect(await listProjects()).toEqual([])
  })

  it('stores only the approved project schema', async () => {
    const saved = await saveProject({
      name: 'A'.repeat(200),
      segments: [{ index: 2, text: 'hello', start: 1, end: 2, audio: new Blob(['secret']) }],
      audio: new Blob(['should not be persisted']),
      unexpectedField: 'should not be persisted',
    })
    expect(saved.name).toHaveLength(120)
    expect(saved.segments).toEqual([{ index: 2, text: 'hello', start: 1, end: 2 }])
    expect(saved).not.toHaveProperty('audio')
    expect(saved).not.toHaveProperty('unexpectedField')
    expect(await getProject(saved.id)).not.toHaveProperty('audio')
  })

  it('normalizes legacy records when they are read', async () => {
    const database = await openProjectDatabase()
    const transaction = database.transaction('projects', 'readwrite')
    transaction.objectStore('projects').put({
      id: 'legacy',
      name: 'Legacy project',
      segments: [{ text: 'hello' }],
      metrics: { elapsedMs: 250 },
      audio: new Blob(['legacy audio']),
      updatedAt: '2024-01-01T00:00:00.000Z',
    })
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onerror = () => reject(transaction.error)
    })
    database.close()

    const legacy = await getProject('legacy')
    expect(legacy).toMatchObject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: 'legacy',
      segments: [{ index: 0, text: 'hello', start: 0, end: 0 }],
      metrics: { audioDurationSeconds: 0, elapsedMs: 250 },
    })
    expect(legacy).not.toHaveProperty('audio')
    await saveProject(legacy)
    expect(await getProject('legacy')).toMatchObject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      segments: [{ text: 'hello' }],
    })
  })

  it('allowlists restored model and language identifiers', async () => {
    const saved = await saveProject({
      name: 'Untrusted metadata',
      segments: [],
      modelId: 'https://attacker.invalid/model',
      languageId: 'not-a-language',
      translationLanguageId: 'not-a-language',
    })

    expect(saved.modelId).toBe('Xenova/whisper-tiny.en')
    expect(saved.languageId).toBe('en')
    expect(saved.translationLanguageId).toBeNull()
  })
})
