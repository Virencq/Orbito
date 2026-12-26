import { useEffect, useState } from 'react'
import { LoaderCircle, Square, Volume2 } from 'lucide-react'
import { toSpeakableText } from '../../../utils/voiceConversation'
import {
  loadVoiceApiConfig,
  stopVoiceApiPlayback,
  synthesizeAndPlayVoice,
} from '../../../utils/voiceApi'

interface SpeechButtonProps {
  text: string
  label: string
}

export function SpeechButton({ text, label }: SpeechButtonProps) {
  const [state, setState] = useState<'idle' | 'loading' | 'speaking'>('idle')

  useEffect(() => () => {
    stopVoiceApiPlayback()
  }, [])

  const toggle = async () => {
    if (state !== 'idle') {
      stopVoiceApiPlayback()
      setState('idle')
      return
    }

    const speakableText = toSpeakableText(text)
    if (!speakableText) return

    const config = loadVoiceApiConfig()
    if (config.enabled) {
      setState('loading')
      try {
        setState('speaking')
        await synthesizeAndPlayVoice(speakableText, config, 1)
      } catch (error) {
        console.warn('[Orbito] Voice API TTS failed:', error)
      } finally {
        setState('idle')
      }
      return
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(speakableText)
    utterance.rate = 1
    utterance.onstart = () => setState('speaking')
    utterance.onend = () => setState('idle')
    utterance.onerror = () => setState('idle')
    setState('speaking')
    window.speechSynthesis.speak(utterance)
  }

  const active = state !== 'idle'
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] text-text-tertiary transition-colors hover:bg-surface-secondary hover:text-text"
      title={active ? 'Stop speech' : label}
      aria-label={active ? 'Stop speech' : label}
    >
      {state === 'loading' ? (
        <LoaderCircle size={13} className="animate-spin" />
      ) : active ? (
        <Square size={12} fill="currentColor" />
      ) : (
        <Volume2 size={13} />
      )}
      <span>{active ? 'Stop' : label}</span>
    </button>
  )
}
