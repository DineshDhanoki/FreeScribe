import { useRef, useState } from 'react'
import PropTypes from 'prop-types'
import { clearProjects, deleteProject, listProjects, saveProject, storageErrorMessage } from '../services/storage/projectStore'
import { clearModelCaches } from '../services/models/modelCache'
import { downloadProjectBackup, parseProjectTransfer } from '../services/storage/projectTransfer'

export default function ProjectLibrary({ onSelectProject }) {
    const [projects, setProjects] = useState([])
    const [error, setError] = useState(null)
    const [deletingId, setDeletingId] = useState(null)
    const [deletingAll, setDeletingAll] = useState(false)
    const [loading, setLoading] = useState(false)
    const [clearingCache, setClearingCache] = useState(false)
    const [cacheMessage, setCacheMessage] = useState(null)
    const [transferMessage, setTransferMessage] = useState(null)
    const importInput = useRef(null)
    const readableProjects = projects.filter((project) => !project.unreadable)
    const hasUnreadable = readableProjects.length !== projects.length

    async function refreshProjects() {
        try {
            setLoading(true)
            setError(null)
            setProjects(await listProjects())
        } catch (loadError) {
            setProjects([])
            setError(storageErrorMessage(loadError))
        } finally {
            setLoading(false)
        }
    }

    function handleSelect(event, project) {
        onSelectProject(project)
        const details = event.currentTarget.closest('details')
        if (details) {
            details.open = false
            details.querySelector('summary')?.focus()
        }
    }

    async function handleDelete(event, project) {
        event.stopPropagation()
        setDeletingId(project.id)
        try {
            await deleteProject(project.id)
            setProjects((current) => current.filter((item) => item.id !== project.id))
        } catch (deleteError) {
            console.error(deleteError)
            setError('Could not delete this local project.')
        } finally {
            setDeletingId(null)
        }
    }

    async function handleDeleteAll() {
        if (!globalThis.confirm?.('Delete all locally saved projects? This cannot be undone.')) return
        setDeletingAll(true)
        try {
            await clearProjects()
            setProjects([])
        } catch (clearError) {
            console.error(clearError)
            setError('Could not delete local projects.')
        } finally {
            setDeletingAll(false)
        }
    }

    async function handleClearModelCache() {
        if (!globalThis.confirm?.('Clear downloaded model files from this browser? They will be downloaded again when needed.')) return
        setClearingCache(true)
        setCacheMessage(null)
        try {
            const results = await clearModelCaches()
            const filesDeleted = results.reduce((total, item) => total + (item.result?.filesDeleted || 0), 0)
            const failures = results.filter((item) => item.error).length
            setCacheMessage(failures
                ? `Cleared ${filesDeleted} cached model files; ${failures} model cache entries could not be cleared.`
                : filesDeleted ? `Cleared ${filesDeleted} cached model files.` : 'No cached model files were found.')
        } catch (cacheError) {
            console.error(cacheError)
            setCacheMessage('Could not clear the model cache in this browser.')
        } finally {
            setClearingCache(false)
        }
    }

    function handleExportProject(event, project) {
        event.stopPropagation()
        downloadProjectBackup(project)
        setTransferMessage('Project backup exported. Audio is not included.')
    }

    async function handleImportProject(event) {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        let project
        setTransferMessage(null)
        try {
            project = parseProjectTransfer(await file.text())
        } catch (importError) {
            setTransferMessage(importError.message || 'Could not read project backup.')
            return
        }
        try {
            await saveProject(project)
        } catch (storageError) {
            setTransferMessage(`Backup not imported. ${storageErrorMessage(storageError)}`)
            return
        }
        setTransferMessage('Project backup imported as a new local project.')
        await refreshProjects()
    }

    return (
        <details onToggle={(event) => { if (event.currentTarget.open) refreshProjects() }} className='relative'>
            <summary aria-label='Open saved projects' className='btn-secondary cursor-pointer list-none'><i className='fa-regular fa-folder-open' aria-hidden='true'></i>Projects</summary>
            <div className='project-menu'>
                <input ref={importInput} type='file' accept='application/json,.json' onChange={handleImportProject} className='hidden' />
                <button aria-label='Import project backup' onClick={() => importInput.current?.click()} className='project-menu-action'><i className='fa-solid fa-file-import mr-2'></i>Import project backup</button>
                <button aria-label='Clear downloaded model files' disabled={clearingCache} onClick={handleClearModelCache} className='project-menu-action disabled:opacity-50'>
                    {clearingCache ? 'Clearing model cache…' : 'Clear downloaded model files'}
                </button>
                {cacheMessage && <p role='status' className='p-2 text-xs text-slate-500'>{cacheMessage}</p>}
                {transferMessage && <p role='status' className='p-2 text-xs text-slate-500'>{transferMessage}</p>}
                {loading && <p role='status' className='p-2 text-xs text-slate-500'>Loading projects…</p>}
                {error && <p role='alert' className='p-2 text-xs text-rose-500'>{error}</p>}
                {!loading && !error && projects.length === 0 && <p className='p-2 text-xs text-slate-500'>No saved projects yet.</p>}
                {!loading && hasUnreadable && <p role='alert' className='p-2 text-xs text-rose-500'>Some projects could not be read. They were left untouched. Try a newer version or import a backup.</p>}
                {!loading && !error && !hasUnreadable && projects.length > 0 && <button aria-label='Delete all saved projects' disabled={deletingAll || Boolean(deletingId)} onClick={handleDeleteAll} className='project-menu-action text-rose-500 hover:bg-rose-50 disabled:opacity-50'>
                    {deletingAll ? 'Deleting all…' : 'Delete all saved projects'}
                </button>}
                {!loading && readableProjects.map((project) => (
                    <div key={project.id} className='project-row'>
                        <button onClick={(event) => handleSelect(event, project)} className='min-w-0 flex-1 truncate p-2 text-left text-sm'>
                            {project.name || 'Untitled transcript'}
                            <span className='block text-xs text-slate-400'>{new Date(project.updatedAt).toLocaleString()}</span>
                        </button>
                        <button aria-label={`Delete ${project.name || 'project'}`} title='Delete' disabled={deletingId === project.id} onClick={(event) => handleDelete(event, project)} className='project-icon-button hover:text-rose-500 disabled:opacity-50'>
                            <i className='fa-regular fa-trash-can'></i>
                        </button>
                        <button aria-label={`Export ${project.name || 'project'}`} title='Export' onClick={(event) => handleExportProject(event, project)} className='project-icon-button hover:text-blue-500'>
                            <i className='fa-solid fa-arrow-up-from-bracket'></i>
                        </button>
                    </div>
                ))}
            </div>
        </details>
    )
}

ProjectLibrary.propTypes = {
    onSelectProject: PropTypes.func.isRequired,
}
