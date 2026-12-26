import { invoke } from '@tauri-apps/api/core'

export interface VoiceApiConfig {
  enabled: boolean
  baseUrl: string
  sttModel: string
  ttsModel: string
  ttsVoice: string
  language: string
}

export const DEFAULT_VOICE_API_CONFIG: VoiceApiConfig = {
  enabled: false,
  baseUrl: 'https://api.openai.com/v1',
  sttModel: 'whisper-1',
  ttsModel: 'tts-1',
  ttsVoice: 'alloy',
  language: 'en',
}

const CONFIG_KEY = 'orbito-voice-api-config'

export function loadVoiceApiConfig(): VoiceApiConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_VOICE_API_CONFIG }
  try {
    const raw = window.localStorage.getItem(CONFIG_KEY)
    if (!raw) return { ...DEFAULT_VOICE_API_CONFIG }
    const parsed = JSON.parse(raw) as Partial<VoiceApiConfig>
    return {
      enabled: Boolean(parsed.enabled),
      baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim() ? parsed.baseUrl.trim() : DEFAULT_VOICE_API_CONFIG.baseUrl,
      sttModel: typeof parsed.sttModel === 'string' && parsed.sttModel.trim() ? parsed.sttModel.trim() : DEFAULT_VOICE_API_CONFIG.sttModel,
      ttsModel: typeof parsed.ttsModel === 'string' && parsed.ttsModel.trim() ? parsed.ttsModel.trim() : DEFAULT_VOICE_API_CONFIG.ttsModel,
      ttsVoice: typeof parsed.ttsVoice === 'string' && parsed.ttsVoice.trim() ? parsed.ttsVoice.trim() : DEFAULT_VOICE_API_CONFIG.ttsVoice,
      language: typeof parsed.language === 'string' ? parsed.language.trim() : DEFAULT_VOICE_API_CONFIG.language,
    }
  } catch {
    return { ...DEFAULT_VOICE_API_CONFIG }
  }
}

export function saveVoiceApiConfig(config: VoiceApiConfig): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CONFIG_KEY, JSON.stringify({
      enabled: config.enabled,
      baseUrl: config.baseUrl.trim(),
      sttModel: config.sttModel.trim(),
      ttsModel: config.ttsModel.trim(),
      ttsVoice: config.ttsVoice.trim(),
      language: config.language.trim(),
    }))
  } catch (error) {
    console.warn('[Orbito] Could not save Voice API config:', error)
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export const getVoiceApiKeyStatus = () =>
  invoke<boolean>('voice_api_key_status')

export const setVoiceApiKey = (apiKey: string) =>
  invoke<void>('voice_api_key_set', { apiKey })

export const deleteVoiceApiKey = () =>
  invoke<void>('voice_api_key_delete')

export interface VoiceSynthesisResponse {
  audioBase64: string
  mimeType: string
}

export interface VoiceTranscriptionResponse {
  text: string
}

let activeAudio: HTMLAudioElement | null = null
let activeAudioUrl: string | null = null

export function stopVoiceApiPlayback(): void {
  if (activeAudio) {
    activeAudio.pause()
    activeAudio.src = ''
    activeAudio = null
  }
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl)
    activeAudioUrl = null
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel()
  }
}

export async function synthesizeAndPlayVoice(
  text: string,
  config: VoiceApiConfig = loadVoiceApiConfig(),
  speed = 1,
): Promise<void> {
  if (!config.enabled) {
    throw new Error('Enable Voice API under Settings → Voice first.')
  }
  if (!isTauriRuntime()) {
    throw new Error('Voice API playback requires the desktop app.')
  }
  stopVoiceApiPlayback()
  const response = await invoke<VoiceSynthesisResponse>('voice_api_synthesize', {
    baseUrl: config.baseUrl,
    model: config.ttsModel,
    voice: config.ttsVoice,
    input: text,
    speed,
  })
  const binary = atob(response.audioBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  const blob = new Blob([bytes], { type: response.mimeType || 'audio/mpeg' })
  const url = URL.createObjectURL(blob)
  const audio = new Audio(url)
  activeAudio = audio
  activeAudioUrl = url
  await new Promise<void>((resolve, reject) => {
    audio.onended = () => {
      if (activeAudio === audio) stopVoiceApiPlayback()
      resolve()
    }
    audio.onerror = () => {
      if (activeAudio === audio) stopVoiceApiPlayback()
      reject(new Error('Could not play synthesized audio.'))
    }
    void audio.play().catch((error) => {
      if (activeAudio === audio) stopVoiceApiPlayback()
      reject(error)
    })
  })
}

export async function transcribeAudioBlob(
  blob: Blob,
  config: VoiceApiConfig = loadVoiceApiConfig(),
): Promise<string> {
  if (!config.enabled) {
    throw new Error('Enable Voice API under Settings → Voice first.')
  }
  if (!isTauriRuntime()) {
    throw new Error('Voice API transcription requires the desktop app.')
  }
  const buffer = await blob.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  const audioBase64 = btoa(binary)
  const mimeType = blob.type || 'audio/webm'
  const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'mp4' : mimeType.includes('wav') ? 'wav' : 'webm'
  const result = await invoke<VoiceTranscriptionResponse>('voice_api_transcribe', {
    baseUrl: config.baseUrl,
    model: config.sttModel,
    audioBase64,
    mimeType,
    filename: `recording.${ext}`,
    language: config.language || null,
  })
  return result.text
}
