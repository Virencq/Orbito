import { expect, it } from 'vitest'
import { narrationGuard } from '../src/utils/narrationLoop'

it('allows repeated work separated by tool events, distinct checks and quoted code', () => {
  const guard = narrationGuard()
  for (let i = 0; i < 100; i++) {
    expect(guard.feed('Let me check the log.'.repeat(4))).toBe(false)
    guard.reset()
  }
  for (let i = 0; i < 100; i++) expect(guard.feed('Let me check item ' + i + '.')).toBe(false)
  expect(guard.feed('\n```text\n' + 'Let me check the log.'.repeat(60) + '\n```\n')).toBe(false)
  expect(guard.feed("I'll search for company. I'll search now. ".repeat(10))).toBe(true)
})

it('matches line-start fences across chunks and ignores inline delimiters', () => {
  const loop = 'Let me check again.'.repeat(20)
  for (const marker of ['`', '~']) {
    const guard = narrationGuard()
    const fence = marker.repeat(4)
    for (const c of '  ' + fence + 'ts\n' + marker.repeat(3) + '\n' + loop + '\n' + fence + ' text\n' + loop + '\n' + fence + marker + ' \n') {
      expect(guard.feed(c)).toBe(false)
    }
    expect(guard.feed('inline ' + marker.repeat(3) + ' example.\n' + loop)).toBe(true)
  }
})

it('does not open a fence for a single-line code span at the start of a line', () => {
  const span = '```'
  expect(narrationGuard().feed(span + 'inline' + span + '\n' + 'Let me check again.'.repeat(20))).toBe(true)
})
