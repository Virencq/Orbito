import { useEffect, useState } from 'react'
import { CheckCircle, KeyRound, Mic, Trash2, Volume2 } from 'lucide-react'
import {
  DEFAULT_VOICE_API_CONFIG,
  deleteVoiceApiKey,
  getVoiceApiKeyStatus,
  isTauriRuntime,
  loadVoiceApiConfig,
  saveVoiceApiConfig,
  setVoiceApiKey,
  stopVoiceApiPlayback,
  synthesizeAndPlayVoice,
  type VoiceApiConfig,
} from '../../utils/voiceApi'

export function VoiceInputSettings() {
  const [config, setConfig] = useState<VoiceApiConfig>(loadVoiceApiConfig)
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [hasApiKey, setHasApiKey] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)

  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    void getVoiceApiKeyStatus()
      .then((configured) => {
        if (!disposed) setHasApiKey(configured)
      })
      .catch((reason) => {
        if (!disposed) setError(String(reason))
      })
    return () => {
      disposed = true
      stopVoiceApiPlayback()
    }
  }, [])

  const update = (patch: Partial<VoiceApiConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch }
      saveVoiceApiConfig(next)
      return next
    })
  }

  const saveKey = async () => {
    setError(null)
    setStatus(null)
    try {
      await setVoiceApiKey(apiKeyDraft)
      setHasApiKey(apiKeyDraft.trim().length > 0)
      setApiKeyDraft('')
      setStatus('Voice API key saved securely.')
    } catch (reason) {
      setError(String(reason))
    }
  }

  const removeKey = async () => {
    setError(null)
    setStatus(null)
    try {
      await deleteVoiceApiKey()
      setHasApiKey(false)
      setStatus('Voice API key removed.')
    } catch (reason) {
      setError(String(reason))
    }
  }

  const testTts = async () => {
    setError(null)
    setStatus(null)
    setTesting(true)
    try {
      await synthesizeAndPlayVoice('Orbito Voice API is configured and working.', { ...config, enabled: true })
      setStatus('Test audio played successfully.')
    } catch (reason) {
      setError(String(reason))
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="max-w-3xl mx-auto px-8 py-7 space-y-5">
      <div className="settings-section flex items-start gap-4">
        <div className="p-2.5 rounded-lg bg-accent-subtle text-accent"><Mic size={20} /></div>
        <div className="flex-1">
          <h4 className="text-[15px] font-semibold text-text">Voice API (STT &amp; TTS)</h4>
          <p className="mt-1.5 text-[13px] leading-5 text-text-secondary">
            Built-in local speech models are excluded from Orbito. Connect an OpenAI-compatible audio API for speech-to-text and text-to-speech.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={config.enabled}
          aria-label="Enable Voice API"
          onClick={() => update({ enabled: !config.enabled })}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${config.enabled ? 'bg-accent' : 'bg-surface-tertiary'}`}
        >
          <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${config.enabled ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>

      {!isTauriRuntime() && (
        <div className="rounded-lg border border-border bg-surface-secondary p-4 text-sm text-text-secondary">
          Voice API credentials and requests require the desktop app.
        </div>
      )}

      <div className="settings-section space-y-4">
        <div>
          <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="voice-api-base-url">
            API Base URL
          </label>
          <input
            id="voice-api-base-url"
            type="url"
            value={config.baseUrl}
            onChange={(e) => update({ baseUrl: e.target.value })}
            placeholder={DEFAULT_VOICE_API_CONFIG.baseUrl}
            className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-text outline-none focus:border-accent"
          />
          <p className="mt-1 text-[11px] text-text-tertiary">
            Uses <code>/audio/transcriptions</code> (STT) and <code>/audio/speech</code> (TTS). HTTPS required (or HTTP for localhost).
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="voice-stt-model">
              STT Model
            </label>
            <input
              id="voice-stt-model"
              type="text"
              value={config.sttModel}
              onChange={(e) => update({ sttModel: e.target.value })}
              placeholder="whisper-1"
              className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-text outline-none focus:border-accent"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="voice-language">
              Language (optional)
            </label>
            <input
              id="voice-language"
              type="text"
              value={config.language}
              onChange={(e) => update({ language: e.target.value })}
              placeholder="en"
              className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-text outline-none focus:border-accent"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="voice-tts-model">
              TTS Model
            </label>
            <input
              id="voice-tts-model"
              type="text"
              value={config.ttsModel}
              onChange={(e) => update({ ttsModel: e.target.value })}
              placeholder="tts-1"
              className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-text outline-none focus:border-accent"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1.5" htmlFor="voice-tts-voice">
              TTS Voice
            </label>
            <input
              id="voice-tts-voice"
              type="text"
              value={config.ttsVoice}
              onChange={(e) => update({ ttsVoice: e.target.value })}
              placeholder="alloy"
              className="w-full rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-text outline-none focus:border-accent"
            />
          </div>
        </div>
      </div>

      <div className="settings-section space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound size={16} className="text-text-tertiary" />
            <h4 className="font-semibold text-sm text-text">API Key</h4>
          </div>
          {hasApiKey && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-green-600">
              <CheckCircle size={14} /> Saved in OS credential store
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <input
            type="password"
            value={apiKeyDraft}
            onChange={(e) => setApiKeyDraft(e.target.value)}
            placeholder={hasApiKey ? 'Enter new key to replace…' : 'sk-…'}
            className="flex-1 rounded-lg border border-border bg-surface-secondary px-3 py-2 text-sm text-text outline-none focus:border-accent"
          />
          <button
            type="button"
            disabled={!isTauriRuntime() || !apiKeyDraft.trim()}
            onClick={() => void saveKey()}
            className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
          >
            Save key
          </button>
          {hasApiKey && (
            <button
              type="button"
              disabled={!isTauriRuntime()}
              onClick={() => void removeKey()}
              className="rounded-lg border border-border px-3 py-2 text-xs text-text-secondary hover:bg-surface-hover disabled:opacity-40"
              title="Remove stored API key"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={!isTauriRuntime() || testing}
          onClick={() => void testTts()}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2 text-xs font-semibold text-text hover:bg-surface-hover disabled:opacity-40"
        >
          <Volume2 size={14} />
          {testing ? 'Playing test…' : 'Test TTS'}
        </button>
        {status && <span className="text-xs text-green-600">{status}</span>}
        {error && <span role="alert" className="text-xs text-red-500">{error}</span>}
      </div>
    </div>
  )
}
