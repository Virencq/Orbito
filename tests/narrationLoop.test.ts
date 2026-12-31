import { expect, it } from 'vitest'
import { narrationGuard } from '../src/utils/narrationLoop'

it('allows repeated work separated by tool events, distinct checks and quoted code', () => {
  const guard = narrationGuard()
  for (let i = 0; i < 100; i++) {
    expect(guard.feed('Let me check the log.'.repeat(4))).toBe(false)
    guard.reset()
  }
  for (let i = 0; i < 100; i++) expect(guard.feed('Let me check item ' + i + '.')).toBe(false)
  expect(guard.feed('```text\n' + 'Let me check the log.'.repeat(60) + '\n```')).toBe(false)
  expect(guard.feed("I'll search for company. I'll search now. ".repeat(10))).toBe(true)
})
