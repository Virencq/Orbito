// @vitest-environment jsdom
import { act } from '@testing-library/react'
import type { ScheduledTask } from '../src/types/task'
import { workerPart, reportRunWorker, endRunRoster, forgetRoster } from '../src/utils/swarmRoster'
import { render, screen } from '@testing-library/react'
import { it, expect } from 'vitest'
import type { ToolPart } from '../src/types'
import { isNativeSubagent, isSwarmSpawnAttempt, SwarmActivityPanel } from '../src/components/workspace/SwarmActivityPanel'

it('keeps delegation requests separate from confirmed ACP workers', () => {
  const attempt = { id: 'spawn', tool: 'swarm', args: { action: 'spawn', name: 'audit', description: 'review', prompt: 'review' }, state: { status: 'completed' } } as unknown as ToolPart
  expect(isSwarmSpawnAttempt(attempt)).toBe(true)
  expect(isNativeSubagent(attempt)).toBe(false)
  const worker = { id: 'child', tool: 'swarm_worker', state: { status: 'running' } } as ToolPart
  const { rerender } = render(<SwarmActivityPanel tasks={[]} attempts={[attempt]} liveChat />)
  expect(screen.getByText('0 workers · 0 live')).toBeVisible()
  rerender(<SwarmActivityPanel tasks={[]} workers={[worker]} liveChat />)
  expect(screen.getByText('1 worker · 1 live')).toBeVisible()
  rerender(<SwarmActivityPanel tasks={[]} workers={[worker]} />)
  expect(screen.getByText('Last seen running')).toBeVisible()
})

it('merges partial updates across turns only for the same JCode session', () => {
  const child = { sessionId: 'worker-1' }
  const first = workerPart('root', 'chat', 'turn1', {
    ...child, title: 'SEO', description: 'Metadata', state: { state: 'idle', stopReason: 'end_turn' },
  })
  const next = workerPart('root', 'chat', 'turn2', { ...child, state: { state: 'running' } })
  expect(next.id).not.toBe(first.id)
  expect(next.name).toBe('SEO')
  expect(next.args).toMatchObject({ description: 'Metadata', stopReason: undefined })
  expect(next.state.status).toBe('running')
  expect(workerPart('other', 'chat', 'turn2', child).name).toBe('JCode worker')
  const cleared = workerPart('root', 'chat', 'turn2', { ...child, title: null })
  expect(cleared.name).toBe('JCode worker')
  expect(cleared.state.status).toBe('running')
  forgetRoster('root')
  expect(workerPart('root', 'chat', 'turn3', child).state.status).toBe('pending')
})

it('shows only confirmed workers for the selected background run and clears them on close', () => {
  const task = { id: 'run', lastStatus: 'running', name: 'Website' } as ScheduledTask
  const child = { sessionId: 'seo-1', title: 'SEO specialist', state: { state: 'running' } }
  reportRunWorker('other', 'other-root', { ...child, title: 'Unrelated' })
  reportRunWorker(task.id, 'root', child)
  const view = render(<SwarmActivityPanel tasks={[task]} />)
  expect(view.getByTitle('seo-1')).toHaveTextContent('SEO specialist')
  expect(view.queryByText('Unrelated')).toBeNull()
  expect(view.getByText('1 worker · 1 live')).toBeVisible()
  act(() => reportRunWorker(task.id, 'root', { sessionId: child.sessionId, state: { state: 'idle' } }))
  expect(view.getByTitle('seo-1')).toHaveTextContent('Idle')
  expect(view.getByText('1 worker · 0 live')).toBeVisible()
  act(() => endRunRoster(task.id, 'root'))
  expect(view.queryByTitle('seo-1')).toBeNull()
  act(() => endRunRoster('other', 'other-root'))
})


it('shows confirmed native activity when the coordinator is between turns', () => {
  const worker = workerPart('idle-root', 'chat', 'turn', { sessionId: 'child-live', title: 'Finance', state: { state: 'running' } })
  const { rerender } = render(<SwarmActivityPanel tasks={[]} workers={[worker]} chatRosterLive />)
  expect(screen.getByText('1 worker · 1 live')).toBeVisible()
  expect(screen.getByText('Running', { exact: true })).toBeVisible()
  rerender(<SwarmActivityPanel tasks={[]} workers={[worker]} chatRosterLive={false} />)
  expect(screen.getByText('Last seen running')).toBeVisible()
  const terminal = workerPart('idle-root', 'chat', 'turn', { sessionId: 'child-live', state: { state: 'idle', stopReason: 'error' } })
  rerender(<SwarmActivityPanel tasks={[]} workers={[terminal]} chatRosterLive />)
  expect(screen.getByText('Failed')).toBeVisible()
  expect(screen.getByText('1 needs attention')).toBeVisible()
  forgetRoster('idle-root')
})
