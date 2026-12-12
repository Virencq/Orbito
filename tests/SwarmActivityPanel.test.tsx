// @vitest-environment jsdom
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
