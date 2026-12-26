import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import {
  DEFAULT_VOICE_API_CONFIG,
  deleteVoiceApiKey,
  getVoiceApiKeyStatus,
  setVoiceApiKey,
} from '../src/utils/voiceApi'
import { toSpeakableText } from '../src/utils/voiceConversation'

describe('Voice API command boundary', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset()
    vi.mocked(invoke).mockResolvedValue(undefined)
  })

  it('defaults to disabled OpenAI-compatible Voice API config', () => {
    expect(DEFAULT_VOICE_API_CONFIG.enabled).toBe(false)
    expect(DEFAULT_VOICE_API_CONFIG.baseUrl).toBe('https://api.openai.com/v1')
    expect(DEFAULT_VOICE_API_CONFIG.language).toBe('en')
  })

  it('delegates API key storage to OS-protected Tauri commands', async () => {
    await getVoiceApiKeyStatus()
    await setVoiceApiKey('sk-test')
    await deleteVoiceApiKey()

    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['voice_api_key_status'],
      ['voice_api_key_set', { apiKey: 'sk-test' }],
      ['voice_api_key_delete'],
    ])
  })

  it('converts markdown to clean English-only speakable text', () => {
    expect(
      toSpeakableText('# Result\n\nSee [docs](https://example.com).\n```ts\nconst x = 1\n```'),
    ).toBe('Result. See docs. code block.')
  })

  it('omits images, urls, and emojis from spoken output', () => {
    expect(
      toSpeakableText('Hello 😊 ![diagram](https://example.com/a.png) https://example.com/raw world'),
    ).toBe('Hello world')
  })
})
