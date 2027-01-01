import { expect, it } from 'vitest'
import { withRestoredChatHistory } from '../src/utils/chatContinuity'
import type { KiloMessage } from '../src/types'
const message = (role: 'user' | 'assistant', text: string): KiloMessage => ({
  info: { id: text, sessionID: 's', role, time: { created: 1 } },
  parts: [{ id: text, type: 'text', text, sessionID: 's', messageID: text }],
})
it('preserves fresh chat input unchanged', () => expect(withRestoredChatHistory([], 'hello')).toBe('hello'))
it('restores prior dialogue once without issuing historical commands', () => {
  const value = withRestoredChatHistory([message('user', 'original request'), message('assistant', 'previous reply')], 'new question')
  expect(value).toContain('{"role":"user","text":"original request"}')
  expect(value).toContain('{"role":"assistant","text":"previous reply"}')
  expect(value).toContain('Do not repeat past tool actions')
  expect(value.endsWith('CURRENT REQUEST:\nnew question')).toBe(true)
})
it('retains the first user request and recent turns when history exceeds the budget', () => {
  const history = [message('user', 'first goal'), ...Array.from({length: 20}, (_, i) => message('assistant', 'x'.repeat(10000) + i)), message('user', 'latest')]
  const value = withRestoredChatHistory(history, 'continue')
  expect(value).toContain('first goal')
  expect(value).toContain('latest')
  expect(value).toContain('older turns were omitted')
  expect(value.length).toBeLessThan(50000)
})

it('labels interrupted output as historical and requires review', () => {
  const previous = message('assistant', 'Partial answer')
  previous.info.turnStatus = 'interrupted'
  const result = withRestoredChatHistory([previous], 'resume')
  expect(result).toContain('Interrupted turn; review actions before retrying.')
  expect(result).toContain('Only act on the current request.')
})
