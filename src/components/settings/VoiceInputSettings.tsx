import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle, Download, Mic, Square, Trash2, X } from 'lucide-react'
import { VoiceRuntimeSettings } from './VoiceRuntimeSettings'
import { useAppStore } from '../../stores/appStore'
import {
  cancelDictation,
  cancelDictationModelDownload,
  deleteDictationModel,
  downloadDictationModel,
  getDictationLevel,
  getDictationStatus,
  isTauriRuntime,
  listenDictationDownloadProgress,
  markDictationTestPassed,
  publishVoiceInputStatus,
  startDictation,
  stopDictation,
  verifyDictationModel,
  type DictationDownloadProgress,
  type VoiceInputStatus,
} from '../../utils/voiceInput'

const copy = {
  en: {
    title: 'Local voice input',
    description: 'Speech is processed on this device. Temporary audio is removed after transcription; audio is never uploaded.',
    browser: 'Voice input is available in the installed desktop app.',
    compatible: 'Compatible',
    unsupported: 'Not compatible',
    model: 'Speech recognition engine',
    download: 'Download model',
    downloading: 'Downloading',
    cancel: 'Cancel',
    verify: 'Verify / repair',
    remove: 'Delete model',
    test: 'Microphone test',
    testHint: 'Record a short sentence. The transcript stays in this settings page.',
    startTest: 'Start test',
    stopTest: 'Stop and transcribe',
    testing: 'Transcribing…',
    ready: 'Voice input is ready',
    notReady: 'Complete the microphone test before using the chat microphone.',
    transcript: 'Test transcript',
    empty: 'No speech was recognized. Try speaking for a little longer.',
  },
}

const formatBytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`

export function VoiceInputSettings() {
  const text = copy.en
  const handsfreeEnabled = useAppStore((state) => state.handsfreeEnabled)
  const setHandsfreeEnabled = useAppStore((state) => state.setHandsfreeEnabled)
  const [status, setStatus] = useState<VoiceInputStatus | null>(null)
  const [statusCheckComplete, setStatusCheckComplete] = useState(false)
  const [progress, setProgress] = useState<DictationDownloadProgress | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [transcript, setTranscript] = useState('')
  const [level, setLevel] = useState(0)

  const refresh = async () => {
    const next = await getDictationStatus()
    setStatus(next)
    publishVoiceInputStatus(next)
    return next
  }

  useEffect(() => {
    if (!isTauriRuntime()) return
    // Render the settings immediately. The native status command can be slow
    // on some installed builds, so it must not block the entire page.
    let disposed = false
    let unlisten: (() => void) | undefined
    setStatusCheckComplete(true)
    void refresh().catch((reason) => {
      if (!disposed) setError(String(reason))
    })

    void listenDictationDownloadProgress(setProgress).then((dispose) => {
      // The async listener registration may finish after this component unmounts.
      if (disposed) dispose()
      else unlisten = dispose
    }).catch((reason) => {
      if (!disposed) setError(String(reason))
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!status?.recording) {
      setLevel(0)
      return
    }

    let disposed = false
    let timer: number | undefined
    // Schedule the next IPC poll only after the current one settles. A fixed
    // interval can stack native calls when a busy device takes over 100 ms.
    const poll = async () => {
      try {
        const nextLevel = await getDictationLevel()
        if (!disposed) setLevel(nextLevel)
      } catch {
        if (!disposed) setLevel(0)
      } finally {
        if (!disposed) timer = window.setTimeout(() => { void poll() }, 100)
      }
    }
    void poll()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [status?.recording])

  useEffect(() => {
    if (!status?.recording) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      void cancelDictation().finally(() => void refresh())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [status?.recording])

  const percent = useMemo(() => {
    if (!progress?.totalBytes) return 0
    return Math.min(100, Math.round((progress.downloadedBytes / progress.totalBytes) * 100))
  }, [progress])

  const run = async (name: string, operation: () => Promise<VoiceInputStatus>) => {
    setBusy(name)
    setError(null)
    try {
      const next = await operation()
      setStatus(next)
      publishVoiceInputStatus(next)
    } catch (reason) {
      setError(String(reason))
      await refresh().catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  const toggleTest = async () => {
    setError(null)
    if (status?.recording) {
      setBusy('transcribing')
      try {
        const result = await stopDictation()
        const cleaned = result.trim()
        setTranscript(cleaned || text.empty)
        if (cleaned) {
          const next = await markDictationTestPassed()
          setStatus(next)
          publishVoiceInputStatus(next)
        }
      } catch (reason) {
        setError(String(reason))
        await refresh().catch(() => undefined)
      } finally {
        setBusy(null)
      }
      return
    }
    setBusy('recording')
    try {
      setTranscript('')
      const next = await startDictation()
      setStatus(next)
    } catch (reason) {
      setError(String(reason))
      await refresh().catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  if (!isTauriRuntime()) {
    return <div className="m-8 rounded-lg border border-border bg-surface-secondary p-4 text-sm text-text-secondary">{text.browser}</div>
  }

  if (!statusCheckComplete) {
    return <div role="status" className="m-8 rounded-lg border border-border bg-surface-secondary p-4 text-sm text-text-secondary">Checking voice support…</div>
  }

  return (
    <div className="max-w-3xl mx-auto px-8 py-7 space-y-4">
      <div className="settings-section flex items-center gap-4">
        <div className="flex-1">
          <h4 className="text-[15px] font-semibold text-text">Hands-free mode</h4>
          <p className="mt-1 text-sm text-text-secondary">Continue voice conversations without repeatedly clicking the microphone.</p>
        </div>
        <button type="button" role="switch" aria-checked={handsfreeEnabled} onClick={() => { const enabled = !handsfreeEnabled; setHandsfreeEnabled(enabled); window.dispatchEvent(new CustomEvent('orbito:handsfree-toggle', { detail: { enabled } })) }} className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${handsfreeEnabled ? 'bg-accent' : 'bg-surface-tertiary'}`}>
          <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${handsfreeEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
      {!status && (
        <div className="rounded-xl border border-border bg-surface p-5">
          <h4 className="text-[15px] font-semibold text-text">Local dictation status unavailable</h4>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            Microphone dictation could not initialize in this build. Text-to-speech and its voice-library controls are shown below if available.
          </p>
          {error && <div role="alert" className="mt-3 break-words rounded-lg border border-border bg-surface-secondary p-3 text-xs text-text-tertiary">{error}</div>}
        </div>
      )}
      {status && <>
      <div className="settings-section bg-surface-secondary/55">
        <div className="flex items-start gap-4">
          <div className="p-2.5 rounded-lg bg-accent-subtle text-accent"><Mic size={20} /></div>
          <div className="flex-1">
            <h4 className="text-[15px] font-semibold text-text">{text.title}</h4>
            <p className="mt-1.5 text-[13px] leading-5 text-text-secondary">{text.description}</p>
            <div className="mt-3 flex items-center gap-2 text-xs font-semibold">
              {status?.supported ? <CheckCircle size={15} className="text-green-500" /> : <AlertTriangle size={15} className="text-amber-500" />}
              <span>{status?.supported ? text.compatible : text.unsupported}</span>
              <span className="text-text-tertiary">· {status?.deviceSummary || '—'}</span>
            </div>
            {status?.compatibilityReason && <p className="mt-3 text-sm text-amber-600">{status.compatibilityReason}</p>}
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h4 className="font-semibold text-text">{text.model}</h4>
            <p className="mt-1 text-xs text-text-tertiary">
              {status?.modelName || 'Speech recognition engine'}{status?.modelBytes ? ` · ${formatBytes(status.modelBytes)}` : ''}
            </p>
          </div>
          {status?.modelVerified && <CheckCircle size={20} className="text-green-500" />}
        </div>

        {(busy === 'download' || status?.downloadInProgress) && (
          <div className="mt-5">
            <div className="mb-2 flex justify-between text-xs text-text-secondary">
              <span>{text.downloading}</span><span>{percent}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-tertiary">
              <div className="h-full bg-accent transition-all" style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}

        <div className="mt-5 flex flex-wrap gap-3">
          {!status?.modelVerified && !status?.downloadInProgress && (
            <button className="px-3.5 py-2 rounded-lg bg-accent text-accent-foreground text-[13px] font-semibold flex items-center gap-2" disabled={!!busy || !status?.supported} onClick={() => void run('download', downloadDictationModel)}>
              <Download size={16} /> {text.download}
            </button>
          )}
          {(busy === 'download' || status?.downloadInProgress) && (
            <button className="px-3.5 py-2 rounded-lg border border-border bg-surface-secondary text-[13px] font-semibold flex items-center gap-2" onClick={() => void cancelDictationModelDownload()}>
              <X size={16} /> {text.cancel}
            </button>
          )}
          {status?.modelInstalled && !status.modelName.startsWith('Windows SAPI') && (
            <button className="px-3.5 py-2 rounded-lg border border-border bg-surface-secondary text-[13px] font-semibold" disabled={!!busy} onClick={() => void run('verify', verifyDictationModel)}>
              {text.verify}
            </button>
          )}
          {status?.modelInstalled && !status.modelName.startsWith('Windows SAPI') && (
            <button className="px-3.5 py-2 rounded-lg text-red-500 hover:bg-red-500/10 text-[13px] font-semibold flex items-center gap-2" disabled={!!busy} onClick={() => void run('delete', deleteDictationModel)}>
              <Trash2 size={15} /> {text.remove}
            </button>
          )}
        </div>
      </div>

      <div className="settings-section">
        <h4 className="font-semibold text-text">{text.test}</h4>
        <p className="mt-1 text-sm text-text-secondary">{text.testHint}</p>
        {status?.recording && (
          <div className="mt-5 flex items-center gap-1 h-10" aria-label="Microphone input level">
            {Array.from({ length: 16 }, (_, index) => (
              <span key={index} className="w-1.5 rounded-full bg-accent transition-all" style={{ height: `${6 + Math.max(0.08, level) * (10 + (index % 5) * 5)}px` }} />
            ))}
          </div>
        )}
        {transcript && (
          <div className="mt-4 rounded-lg border border-border bg-surface-secondary p-3 text-sm text-text">
            <span className="block mb-1 text-xs font-bold text-text-tertiary">{text.transcript}</span>
            {transcript}
          </div>
        )}
        <button
          className={`mt-5 px-3.5 py-2 rounded-lg text-[13px] font-semibold flex items-center gap-2 ${status?.recording ? 'bg-red-500 text-white' : 'bg-accent text-accent-foreground'}`}
          disabled={!!busy || !status?.modelVerified || !status?.supported}
          onClick={() => void toggleTest()}
        >
          {status?.recording ? <Square size={15} fill="currentColor" /> : <Mic size={16} />}
          {busy === 'transcribing' ? text.testing : status?.recording ? text.stopTest : text.startTest}
        </button>
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-500">{error}</div>}
      <div className={`rounded-lg border px-4 py-3 text-sm font-semibold ${status?.modelVerified && status?.testPassed ? 'border-green-500/20 bg-green-500/10 text-green-600' : 'border-amber-500/20 bg-amber-500/10 text-amber-600'}`}>
        {status?.modelVerified && status?.testPassed ? text.ready : text.notReady}
      </div>
      </>}
      <VoiceRuntimeSettings />
    </div>
  )
}
