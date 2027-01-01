import { it, expect, vi, beforeEach } from 'vitest'
import { useTaskStore } from '../src/stores/taskStore'
import { useOperations } from '../src/utils/operations'
import { reportRunWorker } from '../src/utils/swarmRoster'
import { useWorkspaceStore } from '../src/stores/workspaceStore'
import { invoke } from '@tauri-apps/api/core'
import * as jc from '../src/utils/jcodeClient'
import type { ScheduledTask } from '../src/types/task'
vi.mock('../src/utils/jcodeClient', () => ({
  createSession: vi.fn(async () => ({ id: crypto.randomUUID() })),
  deleteSession: vi.fn(async () => {}),
  subscribeStream: vi.fn(async () => () => {}),
  prompt: vi.fn(),
  abortSession: vi.fn(async () => {}),
}))
vi.mock('../src/utils/projectInstructionFiles', () => ({ readProjectInstructionFiles: async () => [] }))
const store = useTaskStore.getState
const run = (id: string, path: string): ScheduledTask => ({
  id,
  workspaceDir: path,
  name: id,
  prompt: 'write a report',
  projectId: id,
  skills: [],
  deliver: 'silent',
  schedule: { kind: 'once', display: 'now' },
  runUntilComplete: true,
  enabled: true,
  nextRunAt: 0,
  lastStatus: 'pending',
  createdAt: 0,
  lastRunAt: null,
})
beforeEach(() => {
  const records = new Map()
  vi.stubGlobal('localStorage', {
    setItem: (k: string, v: string) => records.set(k, v),
    getItem: (k: string) => records.get(k),
  })
  useTaskStore.setState({ tasks: [], outputs: {} })
  useOperations.setState({ paused: false, parallel: 2, policies: {} })
  vi.clearAllMocks()
})
it('stops at manual verification, accepts once and never repeats the job', async () => {
  useTaskStore.setState({ tasks: [run('a', '/one')] })
  vi.mocked(jc.prompt).mockResolvedValue({ text: 'report\nORBITO_PROJECT_STATE: COMPLETE' })
  await store().triggerRun('a')
  expect(store().tasks[0]).toMatchObject({
    reviewRequired: true,
    enabled: false,
    lastStatus: 'waiting_for_approval',
  })
  store().accept('a')
  await store().tick()
  expect(store().tasks[0].lastStatus).toBe('completed')
  expect(jc.prompt).toHaveBeenCalledTimes(1)
})
it('runs disjoint folders concurrently, retains both outputs and gates nested folders', async () => {
  useTaskStore.setState({ tasks: [run('a', '/one'), run('b', '/one/src'), run('c', '/two')] })
  let finish!: (v: { text: string }) => void
  const response = new Promise<{ text: string }>((resolve) => {
    finish = resolve
  })
  vi.mocked(jc.prompt).mockReturnValue(response)
  await store().tick()
  await store().refresh()
  expect(store().tasks.map((t) => t.lastStatus)).toEqual(['running', 'pending', 'running'])
  finish({ text: 'evidence\nORBITO_PROJECT_STATE: BLOCKED' })
  await vi.waitFor(() => expect(Object.keys(store().outputs).sort()).toEqual(['a', 'c']), { timeout: 10000 })
  expect(store().tasks[0].lastStatus).toBe('waiting_for_approval')
})
it('uses an independent result for the subscribed project', async () => {
  useTaskStore.setState({
    tasks: [{ ...run('a', '/one'), verification: { check: 'answer.md', contains: 'passed' } }],
  })
  vi.mocked(jc.prompt).mockResolvedValue({ text: 'report\nORBITO_PROJECT_STATE: COMPLETE' })
  vi.mocked(invoke).mockResolvedValueOnce('passed')
  await store().triggerRun('a')
  expect(store().tasks[0].lastStatus).toBe('completed')
  expect(invoke).toHaveBeenCalledWith('project_text', { root: '/one', file: 'answer.md' })
})

it('preserves the exact project instructions and swarm mode for scheduled execution', async () => {
  const previous = useWorkspaceStore.getState().projects
  try {
    useWorkspaceStore.setState({ projects: [
      { id: 'other', name: 'Other', path: '/one', instructions: 'Do not use this instruction', createdAt: 0, updatedAt: 0 },
      { id: 'a', name: 'Test project', path: '/one', instructions: 'Verify evidence before reporting.', createdAt: 0, updatedAt: 0 },
    ] })
    useTaskStore.setState({ tasks: [{ ...run('a', '/one'), swarmMode: 'swarm' }] })
    vi.mocked(jc.prompt).mockResolvedValue({ text: 'report\nORBITO_PROJECT_STATE: COMPLETE' })
    await store().triggerRun('a')
    const [, promptText, options] = vi.mocked(jc.prompt).mock.calls[0]
    expect(promptText).toContain('Verify evidence before reporting.')
    expect(promptText).not.toContain('Do not use this instruction')
    expect(options?.executionMode).toBe('swarm')
  } finally {
    useWorkspaceStore.setState({ projects: previous })
  }
})

it('registers an explicit persistent run only once and retains its runtime snapshot', async () => {
  useOperations.setState({ paused: true })
  const input = { projectId: 'a', name: 'Review', goal: 'Check evidence', workspaceDir: '/one',
    swarmMode: 'swarm' as const, agentRuntime: { agentName: 'Coordinator', capturedAt: 1 } }
  const first = await store().startProjectRun(input)
  const second = await store().startProjectRun(input)
  expect(second.id).toBe(first.id)
  expect(store().tasks).toHaveLength(1)
  expect(first).toMatchObject({ runUntilComplete: true, swarmMode: 'swarm', agentRuntime: input.agentRuntime })
  expect(jc.prompt).not.toHaveBeenCalled()
})


it('retains partial findings and pauses when a coordinator yields while native workers are still active', async () => {
  useTaskStore.setState({ tasks: [{ ...run('a', '/one'), verification: { check: 'answer.md', contains: 'passed' } }] })
  vi.mocked(jc.subscribeStream).mockImplementationOnce(async (_root, handlers) => {
    handlers.onSubagent?.({ sessionId: 'child', title: 'Finance', state: { state: 'running' } })
    return () => {}
  })
  vi.mocked(jc.prompt).mockResolvedValue({ text: 'partial findings\nORBITO_PROJECT_STATE: COMPLETE' })
  await store().triggerRun('a')
  expect(store().tasks[0]).toMatchObject({ enabled: false, lastStatus: 'waiting_for_approval', reviewRequired: false,
    lastProgress: expect.stringContaining('completion is unconfirmed') })
  expect(store().outputs.a[0].content).toContain('partial findings')
  expect(store().outputs.a[0].content).toContain('completion is unconfirmed')
  expect(invoke).not.toHaveBeenCalledWith('project_text', { root: '/one', file: 'answer.md' })
  await store().tick()
  expect(jc.prompt).toHaveBeenCalledTimes(1)
})


it.each([true, false])('saves partial native error output and prevents retries (persistent: %s)', async (persistent) => {
  useTaskStore.setState({ tasks: [{ ...run('a', '/one'), runUntilComplete: persistent,
    verification: { check: 'answer.md', contains: 'passed' } }] })
  vi.mocked(jc.subscribeStream).mockImplementationOnce(async (_root, handlers) => {
    handlers.onText?.('text', 'partial report\nORBITO_PROJECT_STATE: COMPLETE')
    handlers.onToolApproval?.({ requestId: 'pending', toolName: 'edit' })
    return () => {}
  })
  vi.mocked(jc.prompt).mockResolvedValue({
    text: '', error: 'JCode ended with 2 unfinished worker(s). Output may be partial.', unfinishedWorkers: 2,
  })
  await store().triggerRun('a')
  expect(store().tasks[0]).toMatchObject({
    enabled: false, lastStatus: 'waiting_for_approval', nextRunAt: null,
    lastProgress: expect.stringContaining('2 worker(s)'),
  })
  expect(store().tasks[0].pendingToolApproval).toBeUndefined()
  expect(store().outputs.a[0].content).toContain('partial report')
  expect(store().outputs.a[0].content).toContain('completion is unconfirmed')
  expect(invoke).not.toHaveBeenCalledWith('project_text', { root: '/one', file: 'answer.md' })
  await store().tick()
  expect(jc.prompt).toHaveBeenCalledTimes(1)
})


it('does not automatically retry a failed run after a tool result without a start event', async () => {
  useTaskStore.setState({ tasks: [run('a', '/one')] })
  vi.mocked(jc.subscribeStream).mockImplementationOnce(async (_root, handlers) => {
    handlers.onToolResult?.('write-1', 'edit', { status: 'failed' })
    handlers.onToolResult?.('write-1', 'edit', { status: 'failed' })
    return () => {}
  })
  vi.mocked(jc.prompt).mockResolvedValue({ text: '', error: 'Native tool failure' })
  await store().triggerRun('a')
  expect(store().tasks[0]).toMatchObject({ enabled: false, lastStatus: 'failed', nextRunAt: null })
  await store().tick()
  expect(jc.prompt).toHaveBeenCalledTimes(1)
})

it('preserves unverified delegation output and pauses before retrying', async () => {
  reportRunWorker('a', 'previous-session', { sessionId: 'old-worker', state: { state: 'running' } })
  useTaskStore.setState({ tasks: [run('a', '/one')] })
  vi.mocked(jc.subscribeStream).mockImplementationOnce(async (_root, handlers) => {
    handlers.onText?.('text', 'partial report')
    return () => {}
  })
  vi.mocked(jc.prompt).mockResolvedValue({
    text: '', error: 'Native delegation could not be verified.', sessionUsable: true,
  })
  await store().triggerRun('a')
  expect(store().tasks[0]).toMatchObject({ enabled: false, lastStatus: 'waiting_for_approval', nextRunAt: null })
  expect(store().outputs.a[0].content).toContain('partial report')
  expect(store().outputs.a[0].content).toContain('Native delegation could not be verified')
  await store().tick()
  expect(jc.prompt).toHaveBeenCalledTimes(1)
})

it('retains a failed scheduled run partial response in the atomic task snapshot', async () => {
  useTaskStore.setState({ tasks: [run('partial-output', '/separate-test-project')] })
  vi.mocked(jc.subscribeStream).mockImplementationOnce(async (_root, handlers) => {
    handlers.onText?.('text', 'Verified one supplier.')
    return () => {}
  })
  vi.mocked(jc.prompt).mockResolvedValueOnce({ text: '', error: 'Connection lost' })
  await store().triggerRun('partial-output')
  expect(store().outputs['partial-output'][0].content).toContain('Verified one supplier.')
  expect(store().outputs['partial-output'][0].content).toContain('Connection lost')
  const snapshot = JSON.parse(localStorage.getItem('cowork-scheduled-tasks-v1')!)
  expect(snapshot.tasks).toHaveLength(1)
  expect(snapshot.outputs['partial-output'][0].content).toContain('Verified one supplier.')
})
