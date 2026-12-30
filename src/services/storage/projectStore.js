import { getSpeechModel, getTranscriptionLanguage, getTranslationLanguage } from '../models/modelConfig'

const DATABASE_NAME = 'freescribe'
const DATABASE_VERSION = 1
export const PROJECT_SCHEMA_VERSION = 1
const PROJECT_STORE = 'projects'

function createId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

// A successful request can still be rolled back when the transaction commits.
function committedResult(request) {
  return new Promise((resolve, reject) => {
    const transaction = request.transaction
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error || new DOMException('Transaction aborted', 'AbortError'))
  })
}

export function storageErrorMessage(error) {
  switch (error?.name) {
    case 'QuotaExceededError': return 'Browser storage is full. Free up space and try again.'
    case 'BlockedError': return 'Close other FreeScribe tabs and try again.'
    case 'VersionError': return 'This database needs a newer version of FreeScribe.'
    case 'AbortError': return 'The storage operation was interrupted. Try again.'
    default: return 'Local storage is unavailable. Check your browser’s site settings.'
  }
}

function finiteNumber(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback
}

function normalizeSegments(segments) {
  if (!Array.isArray(segments)) return []
  return segments.map((segment, index) => ({
    index: finiteNumber(segment?.index, index),
    text: typeof segment?.text === 'string' ? segment.text : String(segment?.text || ''),
    start: finiteNumber(segment?.start),
    end: finiteNumber(segment?.end),
  }))
}

function normalizeMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object') return null
  return {
    audioDurationSeconds: finiteNumber(metrics.audioDurationSeconds),
    elapsedMs: finiteNumber(metrics.elapsedMs),
    realTimeFactor: Number.isFinite(metrics.realTimeFactor) ? metrics.realTimeFactor : null,
    modelId: typeof metrics.modelId === 'string' ? metrics.modelId : null,
    modelRevision: typeof metrics.modelRevision === 'string' ? metrics.modelRevision : null,
    cacheState: typeof metrics.cacheState === 'string' ? metrics.cacheState : 'unknown',
    memory: metrics.memory && typeof metrics.memory === 'object'
      ? {
        before: metrics.memory.before || null,
        after: metrics.memory.after || null,
        deltaBytes: finiteNumber(metrics.memory.deltaBytes, null),
      }
      : null,
    capabilities: metrics.capabilities && typeof metrics.capabilities === 'object'
      ? {
        hardwareConcurrency: finiteNumber(metrics.capabilities.hardwareConcurrency, null),
        deviceMemoryGb: finiteNumber(metrics.capabilities.deviceMemoryGb, null),
        userAgent: typeof metrics.capabilities.userAgent === 'string' ? metrics.capabilities.userAgent : 'unknown',
      }
      : null,
  }
}

function normalizeProject(project, now) {
  const model = getSpeechModel(project.modelId)
  const language = getTranscriptionLanguage(project.languageId)
  const translationLanguage = getTranslationLanguage(project.translationLanguageId)

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: project.id || createId(),
    name: typeof project.name === 'string' ? project.name.slice(0, 120) : 'Untitled transcript',
    segments: normalizeSegments(project.segments),
    translation: typeof project.translation === 'string' ? project.translation : null,
    translationLanguageId: translationLanguage?.nllb || null,
    modelId: model.id,
    languageId: language.id,
    metrics: normalizeMetrics(project.metrics),
    createdAt: typeof project.createdAt === 'string' ? project.createdAt : now,
    updatedAt: now,
  }
}

function isReadable(project) {
  // Unversioned records predate schema 1. Never downgrade an unknown version
  // or silently turn a damaged transcript into an empty one.
  return (project.schemaVersion === undefined || project.schemaVersion === PROJECT_SCHEMA_VERSION)
    && Array.isArray(project.segments) && project.segments.every((segment) => typeof segment?.text === 'string')
    && (project.translation == null || typeof project.translation === 'string')
}

function normalizeStoredProject(project) {
  if (!isReadable(project)) throw new Error('Unreadable or unsupported local project.')
  const updatedAt = typeof project.updatedAt === 'string' ? project.updatedAt : new Date().toISOString()
  return normalizeProject(project, updatedAt)
}

export function openProjectDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new DOMException('Database upgrade blocked', 'BlockedError'))
    }
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(PROJECT_STORE)) {
        const store = database.createObjectStore(PROJECT_STORE, { keyPath: 'id' })
        store.createIndex('updatedAt', 'updatedAt')
      }
    }
    request.onsuccess = () => {
      const database = request.result
      if (blocked) {
        database.close()
        return
      }
      database.onversionchange = () => database.close()
      resolve(database)
    }
    request.onerror = () => reject(request.error)
  })
}

export async function saveProject(project) {
  if (project.unreadable || !isReadable(project)) throw new Error('Unreadable or unsupported local project.')
  const now = new Date().toISOString()
  const record = normalizeProject(project, now)
  const database = await openProjectDatabase()

  try {
    const transaction = database.transaction(PROJECT_STORE, 'readwrite')
    await committedResult(transaction.objectStore(PROJECT_STORE).put(record))
    return record
  } finally {
    database.close()
  }
}

export async function listProjects() {
  const database = await openProjectDatabase()
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readonly')
    const records = await committedResult(transaction.objectStore(PROJECT_STORE).getAll())
    return records
      .map((record) => isReadable(record) ? normalizeStoredProject(record) : { id: record.id, unreadable: true })
      .sort((left, right) => (right.updatedAt || '').localeCompare(left.updatedAt || ''))
  } finally {
    database.close()
  }
}

export async function getProject(id) {
  const database = await openProjectDatabase()
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readonly')
    const record = await committedResult(transaction.objectStore(PROJECT_STORE).get(id))
    return record ? normalizeStoredProject(record) : undefined
  } finally {
    database.close()
  }
}

export async function deleteProject(id) {
  const database = await openProjectDatabase()
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readwrite')
    await committedResult(transaction.objectStore(PROJECT_STORE).delete(id))
  } finally {
    database.close()
  }
}

export async function clearProjects() {
  const database = await openProjectDatabase()
  try {
    const transaction = database.transaction(PROJECT_STORE, 'readwrite')
    await committedResult(transaction.objectStore(PROJECT_STORE).clear())
  } finally {
    database.close()
  }
}
