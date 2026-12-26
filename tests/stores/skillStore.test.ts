import { beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { useSkillStore } from '../../src/stores/skillStore'

const detach = vi.hoisted(() => vi.fn())
vi.mock('../../src/stores/agentStore', () => ({
  useAgentStore: { getState: () => ({
    agents: [{ id: 'agent', skills: ['demo'] }],
    removeSkillFromAgent: detach,
  }) },
}))

const skill = {
  name: 'demo', location: '/home/user/.jcode/skills/demo/SKILL.md',
  description: '', content: '', enabled: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  useSkillStore.setState({ skills: [skill] })
})

it('retains skill assignments when the native command refuses deletion', async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error('Refused'))
  await expect(useSkillStore.getState().removeSkill('demo')).rejects.toThrow('Refused')
  expect(detach).not.toHaveBeenCalled()
  expect(useSkillStore.getState().skills).toEqual([skill])
})

it('never falls back to deleting a missing selection by name', async () => {
  await expect(useSkillStore.getState().removeSkill('missing')).rejects.toThrow('Rescan')
  expect(invoke).not.toHaveBeenCalled()
  expect(detach).not.toHaveBeenCalled()
})

it('detaches and rescans after successful removal', async () => {
  vi.mocked(invoke).mockResolvedValueOnce('Deleted').mockResolvedValueOnce([])
  await useSkillStore.getState().removeSkill('demo')
  expect(invoke).toHaveBeenCalledWith('delete_skill_files', { skillName: 'demo', skillPath: skill.location })
  expect(detach).toHaveBeenCalledWith('agent', 'demo')
  expect(useSkillStore.getState().skills).toEqual([])
})
