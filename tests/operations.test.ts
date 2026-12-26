import { describe, it, expect, vi } from 'vitest'
import { outcome, conflict, recover, useOperations, recall } from '../src/utils/operations'
import { seal, unlock, statusPage } from '../src/utils/portable'
import { verify } from '../src/utils/projectOperations'
import { invoke } from '@tauri-apps/api/core'
import type { ScheduledTask } from '../src/types/task'
const task = (path: string, id = 'a') =>
  ({ workspaceDir: path, id, enabled: true, lastStatus: 'running' }) as ScheduledTask
describe('operations', () => {
  it('requires one terminal state', () => {
    const line = 'ORBITO_PROJECT_STATE: COMPLETE'
    expect(outcome('ORBITO_PROJECT_PROGRESS: checked\r\n' + line + '\n')).toEqual({
      state: 'COMPLETE',
      progress: 'checked',
    })
    for (const text of ['example: ' + line, line + '\nunfinished', line + '\n' + line, line + 'D', ''])
      expect(outcome(text).state).toBe('INVALID')
  })
  it('serializes project, nested and unknown roots', () => {
    expect(conflict(task('E:/Code'), task('e:\\code\\src', 'b'))).toBe(true)
    expect(conflict(task('/a'), task('/ab', 'b'))).toBe(false)
    expect(conflict(task(''), task('/ab', 'b'))).toBe(true)
    expect(conflict({ ...task('/a'), projectId: 'p' }, { ...task('/b', 'b'), projectId: 'p' })).toBe(true)
  })
  it('never repeats interrupted work or grants stale permissions', () => {
    expect(recover(task('/a'), 25)).toMatchObject({ enabled: false, lastStatus: 'failed', nextRunAt: null })
    expect(
      recover(
        {
          ...task('/a'),
          lastStatus: 'waiting_for_approval',
          pendingToolApproval: { requestId: '1', toolName: 'write' },
        },
        25,
      ),
    ).toMatchObject({ enabled: false, lastStatus: 'waiting_for_approval', pendingToolApproval: undefined })
  })
  it('scopes and replaces project decisions', () => {
    const state = useOperations.getState()
    state.remember('a', 'key', 'old')
    state.remember('a', 'key', 'new')
    expect(recall('a', '')).toContain('new')
    expect(recall('a', '')).not.toContain('old')
    expect(recall('b', '')).toBe('')
  })
  it('checks expected file text independently', async () => {
    expect(await verify(task('/a'))).toContain('Review')
    const run = { ...task('/a'), verification: { check: 'report.md', contains: 'evidence' } }
    vi.mocked(invoke).mockResolvedValueOnce('missing').mockResolvedValueOnce('evidence')
    expect(await verify(run)).toContain('missing')
    expect(await verify(run)).toBe('')
  })
  it('authenticates encrypted backup and detects tampering', async () => {
    const password = 'local example 123'
    const buf = await (await seal({ item: 'abc' }, password)).arrayBuffer()
    expect(await unlock(buf, password)).toEqual({ item: 'abc' })
    new Uint8Array(buf)[40] ^= 1
    await expect(unlock(buf, password)).rejects.toThrow()
  })
})
it('escapes untrusted task names in the mobile snapshot', () => {
  const html = statusPage([{ name: '<script>bad</script>', lastStatus: 'pending', nextRunAt: null }], new Date())
  expect(html).not.toContain('<script>')
  expect(html).toContain('&lt;script&gt;')
})

import { digest } from '../src/utils/briefing'
it('creates a local briefing at most once per day after the configured time', () => {
  const now = new Date(2026, 11, 13, 9, 1)
  const jobs = [{ ...task('/a'), name: 'QA', lastStatus: 'failed' as const }]
  expect(digest(jobs, now, '09:30')).toBeUndefined()
  const result = digest(jobs, now, '09:00')
  expect(result?.priorities).toEqual(['QA'])
  expect(digest(jobs, now, '09:00', result?.day)).toBeUndefined()
  expect(digest(jobs, new Date(2026, 11, 14, 9, 0), '09:00', result?.day)).toBeDefined()
})
