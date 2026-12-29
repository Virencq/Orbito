import { expect, it } from 'vitest'
import { sessionUsage, turnUsage, formatTokens } from '../src/utils/tokenUsage'
import type { KiloMessage } from '../src/types'

it('preserves reported zero, ignores invalid/missing values and never substitutes context or total', () => {
  expect(turnUsage({ inputTokens: 0, outputTokens: 3 })).toEqual({ input: 0, output: 3 })
  expect(turnUsage({ inputTokens: -1, outputTokens: '4' })).toBeUndefined()
  expect(turnUsage({ inputTokens: 1.1, outputTokens: Infinity })).toBeUndefined()
  expect(turnUsage(undefined)).toBeUndefined()
  expect(formatTokens(0)).toBe('0')
  expect(formatTokens(undefined)).toBe('—')
})

it('derives saved chat usage from assistant metadata and flags missing reports', () => {
  const message = (id: string, role: 'assistant' | 'user', tokens?: {input?: number; output?: number}): KiloMessage =>
    ({ info: {id, sessionID: 'chat', role, time: {created: 1}, tokens}, parts: [] })
  const messages = [message('u', 'user', {input: 999}), message('a', 'assistant', {input: 120, output: 5}),
    message('b', 'assistant', {input: 80, output: 0}), message('legacy', 'assistant')]
  expect(sessionUsage(messages)).toEqual({ tokens: {input: 200, output: 5}, partial: true })
  expect(sessionUsage(messages.slice(0, 3))).toEqual({ tokens: {input: 200, output: 5}, partial: false })
  expect(sessionUsage([])).toEqual({tokens: {}, partial: false})
})
