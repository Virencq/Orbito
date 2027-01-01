// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
import { ProjectFolderAccessSettings } from '../src/components/settings/ProjectFolderAccessSettings'

it('displays a friendly Windows path but forgets the exact native approval', async () => {
  const canonical = '\\\\?\\F:\\NW-Med'
  invoke.mockImplementation(async (command: string) => command === 'list_project_folder_grants' ? [canonical] : undefined)
  render(<ProjectFolderAccessSettings />)
  expect(await screen.findByText('F:\\NW-Med')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Forget' }))
  await waitFor(() => expect(screen.getByText('No saved folder approvals.')).toBeVisible())
  expect(invoke).toHaveBeenCalledWith('forget_project_folder_grant', { path: canonical })
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['list_project_folder_grants', 'forget_project_folder_grant'])
})
