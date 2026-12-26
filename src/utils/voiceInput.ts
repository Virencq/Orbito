export { isTauriRuntime } from './voiceApi'

export const openVoiceInputSettings = () => {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('orbito:open-settings', { detail: 'voice' }))
}

export interface BrowserRecordingSession {
  stop: () => Promise<Blob>
  cancel: () => void
}

export async function startBrowserRecording(): Promise<BrowserRecordingSession> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone recording is not available in this environment.')
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const preferredType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type))
  const recorder = new MediaRecorder(stream, preferredType ? { mimeType: preferredType } : undefined)
  const chunks: Blob[] = []

  const release = () => {
    for (const track of stream.getTracks()) track.stop()
  }

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data)
  }
  recorder.start()

  return {
    stop: () =>
      new Promise<Blob>((resolve, reject) => {
        recorder.onstop = () => {
          release()
          resolve(new Blob(chunks, { type: recorder.mimeType || preferredType || 'audio/webm' }))
        }
        recorder.onerror = () => {
          release()
          reject(new Error('Microphone recording failed.'))
        }
        if (recorder.state !== 'inactive') {
          recorder.stop()
        } else {
          release()
          resolve(new Blob(chunks, { type: recorder.mimeType || preferredType || 'audio/webm' }))
        }
      }),
    cancel: () => {
      recorder.onstop = null
      recorder.onerror = null
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop()
        } catch {
          // Ignore recorder teardown failures during cancellation.
        }
      }
      release()
    },
  }
}
