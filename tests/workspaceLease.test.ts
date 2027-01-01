import { expect, it } from 'vitest'
import { acquireWorkspace, workspacePathsConflict } from '../src/utils/workspaceLease'

it('blocks nested Windows workspaces, not siblings', () => {
  expect(workspacePathsConflict(['F:\\NW-Med'], ['f:/nw-med/reports'])).toBe(true)
  expect(workspacePathsConflict(['F:\\NW-Med'], ['F:/NW-Med-other'])).toBe(false)
  expect(workspacePathsConflict([], ['/project'])).toBe(true)
})
it('keeps the cross-kind lease while native workers remain active', () => {
  let workers = true
  const done = acquireWorkspace('foreground', ['/project'], () => workers)!
  expect(done).toBeTypeOf('function')
  expect(acquireWorkspace('scheduled', ['/project/sub'])).toBeUndefined()
  const unrelated = acquireWorkspace('scheduled', ['/other'])!
  unrelated()
  done()
  expect(acquireWorkspace('scheduled', ['/project'])).toBeUndefined()
  workers = false
  const scheduled = acquireWorkspace('scheduled', ['/project'])!
  expect(scheduled).toBeTypeOf('function')
  expect(acquireWorkspace('foreground', ['/project'])).toBeUndefined()
  scheduled()
})
