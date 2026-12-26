// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Operations from '../src/components/workspace/Operations'
import { useWorkspaceStore } from '../src/stores/workspaceStore'
import { useOperations } from '../src/utils/operations'
import { useTaskStore } from '../src/stores/taskStore'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('scopes settings to the selected project and leaves workflow drafts inactive', () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  useWorkspaceStore.setState({
    projects: [{ id: 'p', name: 'Website', path: '/site', createdAt: 1, updatedAt: 1 }],
  })
  render(
    <Operations
      close={() => {}}
      search={false}
      draft={{ projectId: 'p', when: 'every 1d', text: 'Review metadata' }}
    />,
  )
  expect(screen.getByDisplayValue('Review metadata')).toBeVisible()
  expect(useTaskStore.getState().tasks).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Project' }))
  fireEvent.change(screen.getByPlaceholderText('Relative path, e.g. report.md'), { target: { value: 'seo.md' } })
  expect(useOperations.getState().policies.p.check).toBe('seo.md')
  fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
  expect(screen.getByText('No outstanding requests.')).toBeVisible()
})
