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

it('catches paraphrased action-promise loops with brief interstitial lines', () => {
  const guard = narrationGuard()
  const transcript = [
    "Let me query the server list to find the dashboard connection details.",
    "I'll call the dashboard_open tool which may reveal the URL.",
    "I'll also check the tools list for dashboard-related tools.",
    "Let me look for the dashboard check code.",
    "I'll search the source tree for the error string.",
    "Let me use findstr across all files.",
    "I'll run a findstr on the folder for that phrase.",
    "I'll do it in one command with /s.",
    "I'll also check the dashboard URL by calling dashboard_open.",
    "I'll do both in parallel.",
    "Let me proceed.",
    "I'll call the search tool or just try dashboard_open.",
    "I'll proceed.",
    "I'll call dashboard_open with no args to see the URL.",
    "I'll also search the source for the string using find.",
    "Since the shell is cmd, I can use findstr.",
    "Let me try:",
    "findstr /s /n \"dashboard\" src.",
    "I'll do that.",
    "I'll also call dashboard_open in parallel.",
    "I'll do both.",
    "Let me do the parallel call now.",
    "I'll call dashboard_open and run findstr.",
    "I'll do it.",
    "I'll proceed.",
    "I'll call dashboard_open with action call.",
    "I'll also run findstr.",
    "I'll do it in one batch with two calls.",
    "Let me craft.",
  ].join(' ')
  expect(guard.feed(transcript)).toBe(true)
})

it('allows distinct targeted actions and resets after sustained prose', () => {
  const distinct = narrationGuard()
  for (let i = 0; i < 40; i++) {
    expect(distinct.feed(`Let me search for error in file ${i}.`)).toBe(false)
    expect(distinct.feed(`I'll run the script with option ${i}.`)).toBe(false)
  }

  const proseReset = narrationGuard()
  const burst = "I'll call status. Let me proceed. ".repeat(6)
  expect(proseReset.feed(burst)).toBe(false)
  expect(proseReset.feed('Here is what happened. The first request returned 200. The second failed. Moving on to the summary.')).toBe(false)
  expect(proseReset.feed(burst)).toBe(false)
})
