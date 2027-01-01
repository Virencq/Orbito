// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import '../src/i18n'
import { MessageList } from '../src/components/chat/MessageList'
import { StackBlock } from '../src/components/chat/blocks/StackBlock'
import { useAppStore } from '../src/stores/appStore'
import type { KiloMessage, ToolPart } from '../src/types'

vi.mock('../src/components/chat/blocks/MainTextBlock', () => ({
  MainTextBlock: ({ parts }: { parts: { text: string }[] }) => <div>{parts.map(p => p.text).join('')}</div>,
}))

function message(id: string, role: 'assistant' | 'user'): KiloMessage {
  return {
    info: { id, sessionID: 'project', role, time: { created: 1 } },
    parts: [{ id, type: 'text', text: id, sessionID: 'project', messageID: id }],
  }
}

it('edits in place, shows the replacement while streaming and restores the original on abort', () => {
  const saved = [message('first', 'user'), message('answer', 'assistant'), message('old', 'user'),
    message('old reply', 'assistant'), message('later', 'user')]
  useAppStore.setState({ sessionMessages: { project: saved }, streamingMessage: {} })
  const store = useAppStore.getState()
  const revise = vi.fn((original: KiloMessage, text: string) =>
    store.startStreaming('project', 'pending-edit', { originalId: original.info.id, replacement: message(text, 'user') }))
  render(<MessageList sessionId="project" onEdit={revise} />)
  fireEvent.click(screen.getAllByLabelText('Edit')[1])
  expect(screen.getByLabelText('Edit prompt')).toHaveValue('old')
  fireEvent.click(screen.getByText('Cancel'))
  expect(revise).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByLabelText('Edit')[1])
  fireEvent.change(screen.getByLabelText('Edit prompt'), { target: { value: 'revised' } })
  fireEvent.click(screen.getByText('Save and send'))
  act(() => store.appendStreamingDelta('project', 'text', 'fresh reply'))
  expect(screen.getByText('first')).toBeVisible()
  expect(screen.getByText('revised')).toBeVisible()
  expect(screen.getByText('fresh reply')).toBeVisible()
  expect(screen.queryByText('old reply')).toBeNull()
  expect(screen.queryByText('later')).toBeNull()
  expect(useAppStore.getState().sessionMessages.project).toBe(saved)
  act(() => store.discardStream('project'))
  expect(screen.getByText('old reply')).toBeVisible()
  expect(screen.getByText('later')).toBeVisible()
  expect(screen.queryByText('revised')).toBeNull()
})

it('groups duplicate wait errors while retaining their raw copyable output', () => {
  const failure = (id: string): ToolPart => ({
    id, sessionID: 'project', messageID: 'reply', type: 'tool', tool: 'bg', callID: id,
    state: { status: 'error', error: 'Error: Task not found: await-session_example' },
  })
  render(<StackBlock isStreaming={false} parts={[failure('one'), failure('two')]} />)
  fireEvent.click(screen.getByText('Activity'))
  fireEvent.click(screen.getByText('bg ×2'))
  expect(screen.getByText('Error')).toBeVisible()
  expect(screen.getByText('Copy')).toBeVisible()
  expect(screen.getByText('Error: Task not found: await-session_example')).toBeVisible()
  expect(screen.queryByText(/chat.parts.error/)).toBeNull()
})

it('shows the denied file, keeps other inputs private and counts only the failed operation', () => {
  const targetPath = 'E:\\Cowork\\report.md'
  const read: ToolPart = {
    id: 'read', sessionID: 'project', messageID: 'reply', type: 'tool', tool: 'Reading file',
    callID: 'read', targetPath, args: { token: 'private-value' },
    state: {status:'error', error:'Error: Access is denied. (os error 5)'},
  }
  const search: ToolPart = {...read, id:'search', tool:'Searching workspace', state:{status:'completed',output:'OK'}}
  render(<StackBlock isStreaming={false} parts={[read, search]} />)
  expect(screen.getByText('2 calls')).toBeVisible()
  expect(screen.getByText('1 error')).toBeVisible()
  fireEvent.click(screen.getByText('Activity'))
  fireEvent.click(screen.getByText('Reading file'))
  expect(screen.getByText(targetPath)).toBeVisible()
  expect(screen.queryByText(/private-value/)).toBeNull()
})

it('opens only the six failed calls and restores the full activity on request', () => {
  const parts = Array.from({ length: 112 }, (_, i): ToolPart => ({
    id: String(i), sessionID: 'project', messageID: 'reply', type: 'tool', callID: String(i),
    tool: i < 6 ? 'Failed read' : 'Successful search',
    state: i < 6 ? { status: 'error', error: 'Access denied' } : { status: 'completed', output: 'OK' },
  }))
  render(<StackBlock isStreaming={false} parts={parts} />)
  expect(screen.getByText('112 calls')).toBeVisible()
  expect(screen.queryByText(/of 112/)).toBeNull()
  fireEvent.click(screen.getByText('6 errors'))
  expect(screen.getAllByText('Failed read')).toHaveLength(6)
  expect(screen.queryByText('Successful search')).toBeNull()
  fireEvent.click(screen.getByText('Show all'))
  expect(screen.getAllByText('Successful search')).toHaveLength(106)
  fireEvent.click(screen.getByText('Activity'))
  expect(screen.queryByText('Failed read')).toBeNull()
})

it.each([
  ['Multiple matching running tasks found; pass task_id, task_ids, or latest=true.', /Several tasks matched/],
  ["action 'cancel' accepts only one task_id; got 2 task_ids", /rejected the batch cancellation/],
  ['Task 936683aait not found or already completed.', /outcome is unconfirmed/],
  ['invalid type: string "100", expected usize', /non-negative integer/],
] as const)('explains tool failure and preserves original output for %s', (message, hint) => {
  const error = 'Error: ' + message
  render(<StackBlock isStreaming={false} parts={[{
    id: 'call', sessionID: 'project', messageID: 'reply', type: 'tool', tool: 'bg',
    callID: 'call', state: { status: 'error', error },
  }]} />)
  fireEvent.click(screen.getByText('1 error'))
  fireEvent.click(screen.getByText('bg'))
  expect(screen.getByText(hint)).toBeVisible()
  expect(screen.getByText(error)).toBeVisible()
})

it('shows live context separately, then displays saved actual counts and chat totals even without tool calls', () => {
  const first = message('first reply', 'assistant')
  first.info.tokens = { input: 100, output: 20 }
  useAppStore.setState({ sessionMessages: { project: [first, message('question', 'user')] }, streamingMessage: {} })
  const store = useAppStore.getState()
  render(<MessageList sessionId="project" />)
  act(() => {
    store.startStreaming('project', 'reply')
    store.updateContextUsed('project', 'stale', 999)
    store.updateContextUsed('project', 'reply', 400)
  })
  expect(screen.getByText('Context ~400')).toBeVisible()
  expect(screen.queryByText('↑ 400')).toBeNull()
  expect(screen.queryByText('Context ~999')).toBeNull()
  const final = message('reply', 'assistant')
  final.info.tokens = { input: 18400, output: 1200 }
  act(() => {
    store.discardStream('project')
    useAppStore.setState({ sessionMessages: { project: [first, message('question', 'user'), final] } })
  })
  expect(screen.queryByText('Context ~400')).toBeNull()
  expect(screen.getByText('↑ 18.4K')).toBeVisible()
  expect(screen.getByText('↓ 1.2K')).toBeVisible()
  fireEvent.click(screen.getAllByText('Activity')[1])
  expect(screen.getByText('Saved chat usage: Input 18,500 · Output 1,220')).toBeVisible()
})

it('retains last reported context separately from missing actual usage and stops the Running indicator after completion', () => {
  const saved = message('saved context', 'assistant')
  saved.info.contextUsed = 420
  saved.parts.unshift({
    id: 'tool', sessionID: 'project', messageID: 'saved context', type: 'tool', tool: 'Search', callID: 'tool',
    state: { status: 'running' },
  })
  useAppStore.setState({sessionMessages: {project: [saved]}, streamingMessage: {}})
  render(<MessageList sessionId="project" />)
  expect(screen.getByText('Last context ~420')).toBeVisible()
  expect(screen.getByText('Usage unavailable')).toBeVisible()
  expect(screen.queryByText('Running')).toBeNull()
  expect(screen.queryByText('↑ 420')).toBeNull()
})
