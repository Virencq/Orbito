// @vitest-environment jsdom
import { it, expect } from 'vitest'
import { useWorkspaceStore, type CoworkProject } from '../src/stores/workspaceStore'
import { findProject, planProjects } from '../src/utils/projectMerge'
import { mergeDuplicates, suggestions } from '../src/components/workspace/ProjectDuplicates'
import { useTaskStore } from '../src/stores/taskStore'
import { useOperations } from '../src/utils/operations'

const original: CoworkProject = {
  id: 'one',
  name: 'LED_OT light',
  sessionId: 'a',
  path: 'E:/LED',
  instructions: 'mine',
  createdAt: 1,
  updatedAt: 2,
}
const imported: CoworkProject = {
  id: 'claude-project-led',
  name: 'LED OT  Light',
  sessionIds: ['a', 'b'],
  instructions: 'other',
  createdAt: 3,
  updatedAt: 4,
}

it('does not conflate different paths or guess among ambiguous names', () => {
  const second = { ...original, id: 'two', path: 'D:/LED' }
  expect(findProject([original, second], imported).match).toBeUndefined()
  expect(planProjects([original], [second])).toMatchObject({ skipped: 1, created: 0 })
  expect(findProject([original, second], { ...imported, path: 'd:/led/' }).match?.id).toBe('two')
  expect(planProjects([original], [{ name: 'LED_OT light PCB' }]).created).toBe(1)
})
it('repairs legacy duplicates, preserving pins, instructions, chat IDs, tasks and notes', () => {
  const projects = [imported, original]
  useWorkspaceStore.setState({
    projects,
    pinnedProjectIds: [imported.id],
    artifacts: [],
    codeProjects: [{ ...original, path: 'D:/LED', id: 'code' }],
  })
  useTaskStore.setState({ tasks: [{ id: 'job', projectId: imported.id, lastStatus: 'pending' } as any] })
  useOperations.setState({ notes: [{ id: 'n', text: 'keep', source: 'user:topic', project: imported.id, at: 1 }] })
  const pairs = suggestions(projects)
  expect(pairs.get(imported.id)).toBe('one')
  mergeDuplicates(pairs)
  const s = useWorkspaceStore.getState()
  expect(s.projects).toHaveLength(1)
  expect(s.projects[0]).toMatchObject({ id: 'one', instructions: 'mine', sessionId: 'a', sessionIds: ['a', 'b'] })
  expect(s.codeProjects[0].id).toBe('code')
  expect(s.pinnedProjectIds).toEqual(['one'])
  expect(s.artifacts[0]).toMatchObject({ content: 'other', projectId: 'one' })
  expect(useTaskStore.getState().tasks[0].projectId).toBe('one')
  expect(useOperations.getState().notes[0].project).toBe('one')
  expect(planProjects(s.projects, [{ ...imported, name: 'different' }]).created).toBe(0)
})
it('rejects invalid batch before making any changes', () => {
  const projects = [original, imported]
  useWorkspaceStore.setState({ projects })
  expect(() =>
    mergeDuplicates(
      new Map([
        [imported.id, original.id],
        [original.id, imported.id],
      ]),
    ),
  ).toThrow()
  expect(useWorkspaceStore.getState().projects).toEqual(projects)
})
