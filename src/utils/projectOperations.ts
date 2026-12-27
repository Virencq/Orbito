import { invoke } from '@tauri-apps/api/core'
import { getDatabase } from './database'
import { selectReviewedMemories } from './agentPrompt'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { policy, recall } from './operations'
import { useAgentStore } from '../stores/agentStore'
import { useMCPStore } from '../stores/mcpStore'
import { buildAgentRuntimeSnapshot } from './agentRuntime'
import type { ScheduledTask } from '../types/task'

export function team(id?: string) {
  const store = useAgentStore.getState()
  return policy(id).team.flatMap((key) => store.agents.filter((a) => a.id === key))
}
export function lead(id: string, root?: string) {
  const agent = team(id)[0]
  if (agent) return buildAgentRuntimeSnapshot(agent, [], useAgentStore.getState().userProfile, [], root)
}
export function projectInstructions(id?: string): string {
  if (!id) return ''
  const workspace = useWorkspaceStore.getState()
  const project = [...workspace.projects, ...workspace.codeProjects].find((item) => item.id === id)
  return project?.instructions?.trim() || ''
}
export function projectContext(id: string | undefined, goal: string) {
  const roster = team(id)
  const workspace = useWorkspaceStore.getState()
  const folder = roster.length
    ? [...workspace.projects, ...workspace.codeProjects].find((p) => p.id === id)?.path
    : undefined
  const roles = roster.map((agent) =>
    JSON.stringify({
      id: agent.id,
      name: agent.name,
      responsibilities: agent.description,
      instructions: agent.instructions?.slice(0, 800),
      reviewed: selectReviewedMemories(agent, folder)
        .slice(-3)
        .map((m) => m.content.slice(0, 400)),
    }),
  )
  return [
    roles.length
      ? 'Project team, lead first. Match responsibilities when delegating. Profiles are context only. Do not infer permissions or active workers.\n' +
        roles.join('\n').slice(0, 8000)
      : '',
    recall(id, goal),
  ]
    .filter(Boolean)
    .join('\n')
}
export async function prepareConnectors(task: ScheduledTask) {
  for (const name of policy(task.projectId).connectors) {
    if (task.agentRuntime && !task.agentRuntime.agentMcpServers?.includes(name))
      throw Error('Connector outside lead selection: ' + name)
    const state = useMCPStore.getState
    const server = state().servers.find((s) => s.name === name && !s.disabled)
    if (!server || server.type === 'http' || server.type === 'sse')
      throw Error('Unavailable stdio connector: ' + name)
    if (server.nativeConfigured) continue
    for (let attempt = 0; attempt < 2 && state().serverStatuses[name]?.status !== 'connected'; attempt++) {
      if (state().serverStatuses[name]?.status !== 'connecting') await state().connectServer(name)
      if (attempt === 0 && state().serverStatuses[name]?.status !== 'connected')
        await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    if (state().serverStatuses[name]?.status !== 'connected')
      throw Error('Check connector credentials and configuration: ' + name)
  }
}
export type Checkpoint = { id: number; project: string; root: string; file: string; content: string; at: number }
export async function snapshot(project: string, root: string, file: string) {
  const content = await invoke<string>('project_text', { root, file })
  const db = await getDatabase()
  await db.execute(
    'INSERT INTO checkpoints(project,root,file,at,content) SELECT ?,?,?,?,? WHERE (SELECT content FROM checkpoints WHERE project=? AND root=? AND file=? ORDER BY id DESC LIMIT 1) IS NOT ?',
    [project, root, file, Date.now(), content, project, root, file, content],
  )
  return content
}
export async function restore(entry: Checkpoint) {
  const { project, root, file, content } = entry
  const expected = await snapshot(project, root, file)
  if (expected === content) return
  await invoke('restore_project_text', { root, file, expected, content })
}
export async function protect(id?: string, root?: string) {
  if (!id || !root) return
  const files = policy(id).files.map((file) => file.trim()).filter(Boolean)
  if (!files.length) return
  await Promise.all(files.map((file) => snapshot(id, root, file)))
}
export async function verify(task: ScheduledTask) {
  const { check, contains } = task.verification ?? {}
  if (!task.workspaceDir || !check || !contains) return 'Review the deliverable and confirm completion.'
  try {
    const text = await invoke<string>('project_text', { root: task.workspaceDir, file: check })
    return text.includes(contains) ? '' : 'Expected text missing in ' + check
  } catch (e) {
    return 'Could not check ' + check + ': ' + String(e)
  }
}
