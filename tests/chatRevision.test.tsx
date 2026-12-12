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
