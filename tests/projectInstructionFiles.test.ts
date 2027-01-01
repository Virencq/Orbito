import { beforeEach, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
import { readProjectInstructionFiles } from '../src/utils/projectInstructionFiles'

beforeEach(() => { invoke.mockReset() })

it('coalesces concurrent reads into one native directory-scoped request, then reloads on demand', async () => {
  const directory = 'F:\\NW-Med'
  const files = [{name: 'JCODE.md', path: directory + '\\JCODE.md', content: 'Project instructions'}]
  invoke.mockResolvedValue(files)
  const first = readProjectInstructionFiles(directory)
  const second = readProjectInstructionFiles(directory)
  expect(first).toBe(second)
  expect(await first).toEqual(files)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('read_project_instruction_files', { directory })
  await readProjectInstructionFiles(directory)
  expect(invoke).toHaveBeenCalledTimes(2)
})

it('does not retry denied directory authorization with per-file prompts', async () => {
  invoke.mockRejectedValue(new Error('File access declined'))
  expect(await readProjectInstructionFiles('F:\\NW-Med')).toEqual([])
  expect(invoke).toHaveBeenCalledTimes(1)
})
