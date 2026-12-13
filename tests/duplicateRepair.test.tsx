// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { afterEach, it, expect } from 'vitest'
import { ProjectDuplicates } from '../src/components/workspace/ProjectDuplicates'
import { ArtifactsPage } from '../src/components/workspace/ArtifactsPage'
import { useWorkspaceStore } from '../src/stores/workspaceStore'

afterEach(cleanup)
it('lets the user review and cancel, then merge the old import without a rescan', () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  const base = { name: 'Neway.asia', createdAt: 1, updatedAt: 2 }
  useWorkspaceStore.setState({
    projects: [
      { ...base, id: 'local', sessionId: 'chat1' },
      { ...base, id: 'claude-project-site', sessionIds: ['chat2'] },
    ],
    artifacts: [
      {
        id: 'claude-memory-C:/spaces/site/memory/MEMORY.md',
        name: 'Index',
        content: 'Old note',
        type: 'memory',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  })
  render(<ProjectDuplicates />)
  fireEvent.click(screen.getByText('Merge duplicates (1)'))
  expect(screen.getByRole('combobox')).toHaveValue('local')
  fireEvent.click(screen.getByText('Cancel'))
  expect(useWorkspaceStore.getState().projects).toHaveLength(2)
  fireEvent.click(screen.getByText('Merge duplicates (1)'))
  fireEvent.click(screen.getByText('Merge 1 selected'))
  expect(useWorkspaceStore.getState().projects[0].sessionIds).toEqual(['chat1', 'chat2'])
  expect(useWorkspaceStore.getState().artifacts[0].projectId).toBe('local')
  cleanup()
  render(<ArtifactsPage />)
  expect(screen.queryByText('Old note')).toBeNull()
  fireEvent.click(screen.getByText('Memory notes (1)'))
  expect(screen.getByText('Old note')).toBeVisible()
  expect(screen.getByText(/Neway.asia/)).toBeVisible()
})
