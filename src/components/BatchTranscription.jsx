import { useCallback, useEffect, useRef, useState } from 'react'
import PropTypes from 'prop-types'
import { decodeAudioFile, validateAudioFile } from '../services/audio/audio'
import { getSpeechModel, getTranscriptionLanguage, SPEECH_MODELS, TRANSCRIPTION_LANGUAGES } from '../services/models/modelConfig'
import { serializeTranscript } from '../services/transcription/transcript'
import { batchExportName, createBatchArchive } from '../services/transcription/batchExport'
import { isTranscriptionWorkerMessage, WorkerMessageType } from '../services/workers/protocol'
import { createWorkerClient } from '../services/workers/workerClient'
import { checkLocalEngine, transcribeLocally } from '../services/transcription/localEngine'

const MAX_BATCH_FILES = 20
const EXPORT_FORMATS = ['txt', 'srt', 'vtt', 'json']

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export default function BatchTranscription({ active, onOpenResult, initialModelId, initialLanguageId, engine, setEngine, localToken, setLocalToken, localTask, setLocalTask }) {
  const [items, setItems] = useState([])
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [format, setFormat] = useState('txt')
  const [modelId, setModelId] = useState(initialModelId)
  const [languageId, setLanguageId] = useState(initialLanguageId)
  const [connection, setConnection] = useState('')
  const generation = useRef(0)
  const nextId = useRef(0)
  const activeReject = useRef(null)
  const activeWorker = useRef(null)
  const activeAbort = useRef(null)

  useEffect(() => () => {
    generation.current += 1
    activeReject.current?.(new Error('Batch stopped.'))
    activeWorker.current?.terminate()
    activeAbort.current?.abort()
  }, [])

  const stopBatch = useCallback(() => {
    generation.current += 1
    activeReject.current?.(new Error('Batch stopped.'))
    activeReject.current = null
    activeWorker.current?.terminate()
    activeWorker.current = null
    activeAbort.current?.abort()
    activeAbort.current = null
    setRunning(false)
  }, [])

  useEffect(() => {
    if (!active && (activeWorker.current || activeAbort.current)) stopBatch()
  }, [active, stopBatch])

  function updateItem(id, changes) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, ...changes } : item))
  }

  function addFiles(event) {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length) return
    if (items.length + files.length > MAX_BATCH_FILES) {
      setError(`Choose at most ${MAX_BATCH_FILES} files per batch.`)
      return
    }
    setError('')
    setItems((current) => [...current, ...files.map((file, index) => {
      let fileError = null
      try { validateAudioFile(file) } catch (validationError) { fileError = validationError.message }
      return {
        id: ++nextId.current,
        position: current.length + index + 1,
        name: file.name,
        file: fileError ? null : file,
        status: fileError ? 'failed' : 'queued',
        error: fileError,
        segments: null,
        progress: null,
      }
    })])
  }

  async function runBatch(selection) {
    if (running || !selection.length) return
    const run = ++generation.current
    setRunning(true)
    setError('')
    let client
    if (engine === 'browser') {
      try {
        const rawWorker = new Worker(new URL('../utils/whisper.worker.js', import.meta.url), { type: 'module' })
        client = createWorkerClient(rawWorker)
      } catch {
        setError('The transcription worker could not start in this browser.')
        setRunning(false)
        return
      }
      activeWorker.current = client
    }

    try {
      for (const item of selection) {
        if (run !== generation.current) break
        updateItem(item.id, { status: 'decoding', error: null, progress: null })
        try {
          if (engine === 'local') {
            const controller = new AbortController()
            activeAbort.current = controller
            updateItem(item.id, { status: 'transcribing' })
            const result = await transcribeLocally(item.file, { token: localToken, language: languageId, task: localTask, signal: controller.signal })
            activeAbort.current = null
            if (run !== generation.current) break
            updateItem(item.id, { status: 'done', segments: result.segments, modelId: result.modelId, languageId: result.languageId })
            continue
          }
          const audio = await decodeAudioFile(item.file)
          if (run !== generation.current) {
            updateItem(item.id, { status: 'cancelled' })
            break
          }
          updateItem(item.id, { status: 'transcribing' })
          const result = await new Promise((resolve, reject) => {
            let result = null
            let detectedLanguageId = null
            let settled = false
            const finish = (error) => {
              if (settled) return
              settled = true
              unsubscribe()
              unsubscribeError()
              activeReject.current = null
              if (error) reject(error)
              else resolve({ segments: result, detectedLanguageId })
            }
            const unsubscribe = client.subscribe((message) => {
              if (!isTranscriptionWorkerMessage(message)) return
              if (message.type === WorkerMessageType.DOWNLOADING) {
                updateItem(item.id, { status: 'downloading', progress: message.progress })
              }
              if (message.type === WorkerMessageType.LOADING && message.status === 'ready') {
                updateItem(item.id, { status: 'transcribing', progress: null })
              }
              if (message.type === WorkerMessageType.RESULT) result = message.results
              if (message.type === WorkerMessageType.LANGUAGE_DETECTED) detectedLanguageId = message.languageId
              if (message.type === WorkerMessageType.ERROR) finish(new Error(message.message))
              if (message.type === WorkerMessageType.INFERENCE_DONE) {
                finish(result ? null : new Error('The transcription returned no result.'))
              }
            })
            const unsubscribeError = client.onError(() => finish(new Error('The transcription worker failed.')))
            activeReject.current = finish
            try {
              client.send({
                type: WorkerMessageType.INFERENCE_REQUEST,
                audio,
                model_name: modelId,
                language: getTranscriptionLanguage(languageId).whisper || undefined,
              }, [audio.buffer])
            } catch (sendError) { finish(sendError) }
          })
          if (run !== generation.current) {
            updateItem(item.id, { status: 'cancelled' })
            break
          }
          updateItem(item.id, { status: 'done', segments: result.segments, modelId, languageId: result.detectedLanguageId || languageId })
        } catch (itemError) {
          if (run !== generation.current) {
            updateItem(item.id, { status: 'cancelled' })
            break
          }
          updateItem(item.id, { status: 'failed', error: itemError.message || 'Transcription failed.' })
        }
      }
    } finally {
      client?.terminate()
      activeAbort.current = null
      if (activeWorker.current === client) activeWorker.current = null
      if (run === generation.current) setRunning(false)
    }
  }

  function downloadItem(item) {
    const payload = serializeTranscript(item.segments, format)
    downloadBlob(new Blob([payload.content], { type: payload.mimeType }), batchExportName(item, format))
  }

  function downloadZip() {
    const completed = items.filter((item) => item.status === 'done')
    if (!completed.length) return
    downloadBlob(new Blob([createBatchArchive(completed, format)], { type: 'application/zip' }), 'freescribe-batch.zip')
  }

  const pending = items.filter((item) => item.file && item.status !== 'done')
  const completed = items.filter((item) => item.status === 'done')
  const selectedModel = getSpeechModel(modelId)

  return (
    <main className='workspace-wrap'>
      <section className='workspace-card' aria-labelledby='batch-heading'>
        <p className='eyebrow'><span className='eyebrow-dot'></span>Private batch transcription</p>
        <h1 id='batch-heading' className='workspace-title mt-3'>Transcribe multiple files</h1>
        <p className='mt-3 text-sm leading-6 text-slate-500'>Process up to {MAX_BATCH_FILES} files one at a time on this device. Files are limited to 200 MB; Browser Whisper also enforces a 30-minute limit. Results remain in this tab until you clear the batch or close it.</p>
        <label className='upload-zone mt-6' htmlFor='batch-audio-upload'>
          <span className='upload-icon' aria-hidden='true'><i className='fa-solid fa-layer-group'></i></span>
          <span className='upload-title'>Choose audio files</span>
          <input id='batch-audio-upload' aria-label='Choose audio files for batch transcription' type='file' accept='audio/*' multiple disabled={running} onChange={addFiles} className='sr-only' />
        </label>
        <div className='form-grid mt-6'>
          <label className='text-left'>
            <span className='field-label'>Transcription engine</span>
            <select aria-label='Batch transcription engine' className='form-control' value={engine} disabled={running} onChange={(event) => {
              setEngine(event.target.value)
              if (event.target.value === 'local' && languageId === 'auto') setLanguageId('en')
            }}>
              <option value='browser'>Browser Whisper</option>
              <option value='local'>WhisperS2T local service</option>
            </select>
          </label>
          {engine === 'local' && <div className='text-left'>
            <label className='field-label' htmlFor='batch-local-token'>Connection token</label>
            <input id='batch-local-token' type='password' autoComplete='off' value={localToken} disabled={running} onChange={(event) => { setLocalToken(event.target.value); setConnection('') }} className='form-control' />
            <p className='field-help'>Start <code>python local_engine/server.py</code> in the project folder, then paste the token printed in that terminal.</p>
            <button type='button' className='btn-secondary mt-2' disabled={running} onClick={async () => {
              try {
                const status = await checkLocalEngine(localToken)
                setConnection(`Connected to local WhisperS2T (${status.model}, ${status.device}).`)
              } catch (connectionError) { setConnection(connectionError.message) }
            }}>Check local connection</button>
            {connection && <p role='status' className='field-help'>{connection}</p>}
          </div>}
          {engine === 'local' && <label className='text-left'>
            <span className='field-label'>Speech task</span>
            <select aria-label='Batch speech task' className='form-control' value={localTask} disabled={running} onChange={(event) => setLocalTask(event.target.value)}>
              <option value='transcribe'>Transcribe in spoken language</option>
              <option value='translate'>Translate speech to English</option>
            </select>
          </label>}
          {engine === 'browser' &&
          <label className='text-left'>
            <span className='field-label'>Transcription model</span>
            <select aria-label='Batch transcription model' className='form-control' value={modelId} disabled={running} onChange={(event) => {
              const nextModel = event.target.value
              setModelId(nextModel)
              if (!getSpeechModel(nextModel).supportsMultilingual && languageId !== 'en') setLanguageId('en')
            }}>
              {SPEECH_MODELS.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
            </select>
          </label>}
          <label className='text-left'>
            <span className='field-label'>Spoken language</span>
            <select aria-label='Batch spoken language' className='form-control' value={languageId} disabled={running} onChange={(event) => setLanguageId(event.target.value)}>
              {TRANSCRIPTION_LANGUAGES.map((language) => <option key={language.id} value={language.id} disabled={engine === 'local' ? language.id === 'auto' : !selectedModel.supportsMultilingual && language.id !== 'en'}>{language.label}</option>)}
            </select>
          </label>
        </div>
        {error && <p role='alert' className='mt-4 text-rose-600'>{error}</p>}
        <div className='workspace-actions'>
          <button type='button' className='btn-primary' disabled={running || pending.length === 0} onClick={() => runBatch(pending)}>{completed.length ? 'Run pending and retry failed' : 'Start batch'}</button>
          {running && <button type='button' className='btn-ghost' onClick={stopBatch}>Stop batch</button>}
          {!running && items.length > 0 && <button type='button' className='btn-ghost' onClick={() => { setItems([]); setError('') }}>Clear batch</button>}
        </div>
        {items.length > 0 && <section aria-label='Batch files' className='mt-6'>
          <p role='status' aria-live='polite' className='text-sm text-slate-500'>{completed.length} of {items.length} completed</p>
          <ul className='mt-3 space-y-3'>
            {items.map((item) => <li key={item.id} className='rounded-xl border border-slate-200 p-3'>
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <span className='min-w-0 break-all font-semibold'>{item.name}</span>
                <span className='capitalize'>{item.status}{item.status === 'downloading' && Number.isFinite(item.progress) ? ` ${Math.round(item.progress)}%` : ''}</span>
              </div>
              {item.error && <p role='alert' className='mt-2 text-sm text-rose-600'>{item.error}</p>}
              {item.status === 'done' && <div className='mt-3 flex flex-wrap gap-2'>
                <button type='button' className='btn-secondary' disabled={running} onClick={() => onOpenResult(item.segments, item.modelId, item.languageId, item.file)}>Open in editor</button>
                <button type='button' className='btn-secondary' onClick={() => downloadItem(item)}>Download {format.toUpperCase()}</button>
              </div>}
            </li>)}
          </ul>
        </section>}
        {completed.length > 0 && <div className='workspace-actions'>
          <label className='text-left'><span className='field-label'>Export format</span>
            <select aria-label='Batch export format' className='form-control' value={format} onChange={(event) => setFormat(event.target.value)}>
              {EXPORT_FORMATS.map((option) => <option key={option} value={option}>{option.toUpperCase()}</option>)}
            </select>
          </label>
          <button type='button' className='btn-primary' onClick={downloadZip}>Download completed as ZIP</button>
        </div>}
      </section>
    </main>
  )
}

BatchTranscription.propTypes = {
  active: PropTypes.bool.isRequired,
  onOpenResult: PropTypes.func.isRequired,
  initialModelId: PropTypes.string.isRequired,
  initialLanguageId: PropTypes.string.isRequired,
  engine: PropTypes.string.isRequired,
  setEngine: PropTypes.func.isRequired,
  localToken: PropTypes.string.isRequired,
  setLocalToken: PropTypes.func.isRequired,
  localTask: PropTypes.string.isRequired,
  setLocalTask: PropTypes.func.isRequired,
}
