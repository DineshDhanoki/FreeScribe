import PropTypes from 'prop-types'

export default function Transcribing(props) {
    const { status, phase, downloading, progress, model, localService, onCancel } = props
    const phaseLabel = localService ? 'WhisperS2T is transcribing on this computer'
        : status === 'decoding'
        ? 'Preparing your audio locally'
        : downloading
            ? 'Downloading the local AI model'
            : phase === 'detecting'
                ? 'Detecting the spoken language locally'
            : 'Transcribing your audio locally'

    const phaseHelp = localService ? 'The local service is processing your audio. Cancelling stops the browser request; processing already started by the service may continue.'
        : status === 'decoding'
        ? 'Your audio is being prepared in this browser.'
        : downloading
            ? `The first run can take longer. ${model?.label || 'The selected model'} will be cached for faster future runs.`
            : phase === 'detecting'
                ? 'FreeScribe is choosing the most likely supported language before transcription.'
                : 'Your audio stays on this device while the transcript is generated.'


    return (
        <main role='status' aria-live='polite' aria-busy='true' className='workspace-wrap'>
          <section className='status-card'>
            <span className='status-icon' aria-hidden='true'><i className='fa-solid fa-wave-square'></i></span>
            <h1 className='status-title'>Working on it</h1>
            <p className='status-subtitle' aria-live='polite' aria-atomic='true'>{phaseLabel}</p>
            <p className='status-help'>{phaseHelp}</p>
            {downloading && model && <p className='model-download-note'><strong>{model.label}</strong> · approximately {model.approximateSize}</p>}
            {typeof progress === 'number' && <div className='mt-7'>
                <div className='mb-2 flex justify-between text-xs font-semibold text-slate-500'><span>Model download</span><span aria-hidden='true'>{Math.round(progress)}%</span></div>
                <div role='progressbar' aria-label='Model download progress' aria-valuemin='0' aria-valuemax='100' aria-valuenow={Math.round(progress)} aria-valuetext={`${Math.round(progress)}% downloaded`} className='progress-track'><div className='progress-fill' style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}></div></div>
            </div>}
            <div className='processing-lines'>
                {[0, 1, 2].map(val => {
                    return (
                        <div key={val} className={'rounded-full h-2 loading ' + `loading${val}`}></div>
                    )
                })}
            </div>
            <button onClick={onCancel} className='btn-ghost mx-auto'>Cancel</button>
          </section>
        </main>
    )
}

Transcribing.propTypes = {
    status: PropTypes.string,
    downloading: PropTypes.bool,
    phase: PropTypes.string,
    progress: PropTypes.number,
    model: PropTypes.shape({ label: PropTypes.string, approximateSize: PropTypes.string }),
    localService: PropTypes.bool,
    onCancel: PropTypes.func.isRequired,
}
