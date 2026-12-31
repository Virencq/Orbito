import { useEffect, useState } from 'react'
import { FolderOpen, FileCode2, X, Files, GitBranch, ArrowUpRight, Users, PlayCircle } from 'lucide-react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { FilePreviewPanel } from '../preview/FilePreviewPanel'
import { FileTree } from './FileTree'
import { useAppStore } from '../../stores/appStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useFilePreviewStore } from '../../stores/filePreviewStore'
import { useTaskStore } from '../../stores/taskStore'
import { activateCodeProject } from '../../utils/codeProjectActions'
import { projectPathsEqual } from '../../utils/projectPaths'
import { ChatView } from '../chat/ChatView'

export function CodeWorkspace() {
  const workspaceDir = useAppStore((s) => s.codeWorkspaceDir)
  const codeProjects = useWorkspaceStore((s) => s.codeProjects)
  const activeCodeProjectId = useWorkspaceStore((s) => s.activeCodeProjectId)
  const activeCodeProject = codeProjects.find((project) => project.id === activeCodeProjectId) ?? null
  const addCodeProject = useWorkspaceStore((s) => s.addCodeProject)
  const preview = useFilePreviewStore((s) => s.preview)
  const closePreview = useFilePreviewStore((s) => s.closePreview)
  const [showFiles, setShowFiles] = useState(false)
  const [showRunPanel, setShowRunPanel] = useState(false)
  useEffect(() => {
    setShowRunPanel(false)
    setRunGoal('')
    setRunCriteria('')
    setRunResponse('')
    closePreview()
  }, [activeCodeProjectId, closePreview])
  const [runGoal, setRunGoal] = useState('')
  const [runCriteria, setRunCriteria] = useState('')
  const [runResponse, setRunResponse] = useState('')
  const startProjectRun = useTaskStore((s) => s.startProjectRun)
  const allTasks = useTaskStore((s) => s.tasks)
  const projectRuns = allTasks.filter((task) => task.projectId === activeCodeProjectId && task.runUntilComplete)
  const toggleTask = useTaskStore((s) => s.toggleTask)
  const respondToProjectRun = useTaskStore((s) => s.respondToProjectRun)
  const approveProjectRunTool = useTaskStore((s) => s.approveProjectRunTool)
  const activeProjectRun = [...projectRuns].reverse().find((task) => task.enabled || task.lastStatus === 'waiting_for_approval') || [...projectRuns].reverse()[0]

  useEffect(() => {
    if (!activeCodeProject) return
    const state = useAppStore.getState()
    const sessionId = activeCodeProject.sessionId
    const needsSession = !sessionId || state.codeActiveSessionId !== sessionId
    const needsHistory = Boolean(sessionId) && !Object.prototype.hasOwnProperty.call(state.sessionMessages, sessionId!)
    if (workspaceDir !== activeCodeProject.path || needsSession || needsHistory) {
      activateCodeProject(activeCodeProject)
    }
  }, [activeCodeProject?.id])

  const openFolder = async () => {
    const selected = await openDialog({
      directory: true, recursive: true,
      multiple: false,
      title: 'Add codebase folder',
    })
    if (typeof selected !== 'string') return

    let project = useWorkspaceStore.getState().codeProjects.find((item) => projectPathsEqual(item.path, selected))
    if (!project) {
      const name = selected.split(/[/\\\\]/).filter(Boolean).pop() || 'Code project'
      const projectId = addCodeProject({ name, path: selected })
      project = useWorkspaceStore.getState().codeProjects.find((item) => item.id === projectId)
    }
    if (!project) return

    activateCodeProject(project)
    closePreview()
  }

  const workspaceName = activeCodeProject?.name ?? (workspaceDir
    ? workspaceDir.split(/[/\\\\]/).filter(Boolean).pop() || workspaceDir
    : 'No project')

  return (
    <div className="code-workspace h-full min-h-0 min-w-0 flex-1 flex flex-col overflow-hidden bg-bg text-text">
      <header className="min-h-12 shrink-0 border-b border-border bg-surface flex flex-wrap items-center gap-y-1 px-3 py-1">
        <div className="h-6 w-px bg-[#e8e3de] mr-3" />

        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 rounded-md bg-[#f3eee9] grid place-items-center text-[#d97745]">
            <FileCode2 size={15} />
          </div>
          <div className="min-w-0">
            <div className="text-[12px] font-semibold truncate">{workspaceName}</div>
            {workspaceDir && (
              <div className="text-[9px] text-[#9a938c] truncate max-w-[420px]">
                {workspaceDir}
              </div>
            )}
          </div>
        </div>

        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1.5">
          {activeCodeProject && (
            <>
            <label className="mr-1 flex items-center gap-1.5 text-[11px] text-[#756b62]">
              <Users size={13}/><span>Swarm</span>
              <select aria-label="Project coding swarm mode" value={activeCodeProject.swarmMode ?? 'automatic'} onChange={(event) => useWorkspaceStore.getState().updateCodeProject(activeCodeProject.id, { swarmMode: event.target.value as 'automatic' | 'swarm' })} className="h-8 rounded-md border border-[#e2ddd7] bg-white px-2 text-[11px] text-[#403a34]">
                <option value="automatic">Automatic</option><option value="swarm">Request workers</option>
              </select>
            </label>
            {activeProjectRun && <span className="max-w-[150px] truncate text-[10px] text-[#81786f]" title={activeProjectRun.lastProgress || activeProjectRun.lastStatus}>{activeProjectRun.lastStatus === 'running' ? 'Working' : activeProjectRun.lastStatus === 'pending' ? 'Queued' : activeProjectRun.lastStatus === 'completed' ? 'Completed' : activeProjectRun.lastStatus === 'waiting_for_approval' ? 'Needs input' : activeProjectRun.lastStatus} · {activeProjectRun.continuationAttempts || 0}</span>}
            {activeProjectRun && activeProjectRun.lastStatus !== 'completed' && activeProjectRun.lastStatus !== 'waiting_for_approval' && <button onClick={() => void toggleTask(activeProjectRun.id)} className="h-8 rounded-md border border-[#e2ddd7] bg-white px-2 text-[10px] text-[#403a34]">{activeProjectRun.enabled ? 'Pause run' : 'Resume run'}</button>}
            <button onClick={() => setShowRunPanel((value) => !value)} className="h-8 rounded-md border border-[#d8c5b5] bg-[#f8f1eb] px-2.5 text-[11px] text-[#9b562f] flex items-center gap-1.5"><PlayCircle size={13}/>{activeProjectRun?.lastStatus === 'waiting_for_approval' ? 'Respond' : 'Run until done'}</button>
            </>
          )}
          <button
            onClick={() => setShowFiles((open) => !open)}
            disabled={!workspaceDir}
            className={`h-8 px-2.5 rounded-md border text-[11px] flex items-center gap-1.5 disabled:opacity-40 ${showFiles ? 'border-[#d8c5b5] bg-[#f6eee7] text-[#9b562f]' : 'border-[#e2ddd7] bg-white hover:bg-[#f5f2ef]'}`}
            title="Toggle project files"
          >
            <Files size={14} />
            Files
          </button>
          <button
            onClick={openFolder}
            className="h-8 px-2.5 rounded-md border border-[#e2ddd7] bg-white hover:bg-[#f5f2ef] text-[11px] flex items-center gap-1.5"
          >
            <FolderOpen size={14} />
            Open project
          </button>
        </div>
      </header>

      {showRunPanel && activeCodeProject && (
        <div className="absolute right-4 top-14 z-40 w-[min(440px,calc(100vw-32px))] rounded-xl border border-[#e2ddd7] bg-white p-4 shadow-xl">
          <div className="mb-2 flex items-center justify-between"><strong className="text-[13px] text-[#302c28]">Persistent project run</strong><button onClick={() => setShowRunPanel(false)} className="rounded p-1 text-[#756b62] hover:bg-[#f5f2ef]"><X size={14}/></button></div>
          <p className="mb-3 text-[11px] text-[#81786f]">Orbito will resume this project after each execution cycle until its completion criteria are verified, or it needs your input.</p>
          <textarea value={runGoal} onChange={(event) => setRunGoal(event.target.value)} rows={4} placeholder="Describe the project outcome..." className="w-full resize-y rounded-lg border border-[#e2ddd7] p-3 text-[12px] text-[#302c28] outline-none focus:border-[#c69a7b]"/>
          <input value={runCriteria} onChange={(event) => setRunCriteria(event.target.value)} placeholder="Optional acceptance criteria" className="mt-2 w-full rounded-lg border border-[#e2ddd7] px-3 py-2 text-[11px] text-[#302c28] outline-none focus:border-[#c69a7b]"/>
          {activeProjectRun?.pendingToolApproval && <div className="mt-3 border-t border-[#eee9e4] pt-3"><p className="mb-2 text-[11px] text-[#81786f]">JCode requests permission: {activeProjectRun.pendingToolApproval.toolName}</p><div className="flex justify-end gap-2"><button onClick={() => void approveProjectRunTool(activeProjectRun.id, false)} className="rounded-lg border border-[#e2ddd7] px-3 py-2 text-[11px] text-[#302c28]">Deny</button><button onClick={() => void approveProjectRunTool(activeProjectRun.id, true)} className="rounded-lg bg-[#302c28] px-3 py-2 text-[11px] text-white">Approve</button></div></div>}
          {activeProjectRun?.lastStatus === 'waiting_for_approval' && !activeProjectRun.pendingToolApproval && <div className="mt-3 border-t border-[#eee9e4] pt-3"><p className="mb-2 text-[11px] text-[#81786f]">The project is waiting for your answer.</p><input value={runResponse} onChange={(event) => setRunResponse(event.target.value)} placeholder="Answer the agent's question..." className="w-full rounded-lg border border-[#e2ddd7] px-3 py-2 text-[11px] text-[#302c28]"/><div className="mt-2 flex justify-end"><button disabled={!runResponse.trim()} onClick={() => { void respondToProjectRun(activeProjectRun.id, runResponse); setRunResponse(''); setShowRunPanel(false) }} className="rounded-lg bg-[#302c28] px-3 py-2 text-[11px] text-white disabled:opacity-40">Send and resume</button></div></div>}
          <div className="mt-3 flex justify-end"><button disabled={!runGoal.trim()} onClick={async () => { await startProjectRun({ projectId: activeCodeProject.id, name: activeCodeProject.name, goal: runGoal.trim(), acceptanceCriteria: runCriteria.trim(), workspaceDir: activeCodeProject.path, swarmMode: activeCodeProject.swarmMode ?? 'automatic' }); setRunGoal(''); setRunCriteria(''); setShowRunPanel(false) }} className="rounded-lg bg-[#302c28] px-3 py-2 text-[11px] text-white disabled:opacity-40">Start persistent run</button></div>
        </div>
      )}
      <main className="relative min-h-0 min-w-0 h-full flex-1 flex overflow-hidden bg-bg">
        {showFiles && workspaceDir && (
          <aside className="w-[260px] shrink-0 border-r border-[#e8e3de] bg-[#fcfbfa] flex flex-col">
            <div className="h-10 shrink-0 px-3 border-b border-[#eee9e4] flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-[.1em] text-[#8e877f]">Project files</span>
              <button onClick={() => setShowFiles(false)} className="h-6 w-6 rounded grid place-items-center hover:bg-[#f1eee9]" title="Close files"><X size={12}/></button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-2">
              <FileTree rootPath={workspaceDir} />
            </div>
          </aside>
        )}
        <section className="min-w-0 min-h-0 h-full flex-1 flex flex-col overflow-hidden relative">
          {!workspaceDir && (
            <div className="absolute inset-0 z-10 flex items-center justify-center px-6 bg-[#fcfbfa]">
              <div className="w-full max-w-[620px]">
                <div className="mb-7 text-center">
                  <div className="mx-auto mb-5 h-12 w-12 rounded-2xl border border-[#eee2d8] bg-white shadow-sm grid place-items-center text-[#d97745]">
                    <FileCode2 size={23}/>
                  </div>
                  <h1 className="text-[34px] leading-tight tracking-[-0.04em] font-serif text-[#201b17]">What are we building?</h1>
                  <p className="mt-2 text-[13px] text-[#8b837b]">Choose a project, then ask JCode to inspect, change, or build something.</p>
                </div>
                <div className="grid grid-cols-2 gap-3 mb-5">
                  <button onClick={openFolder} className="group rounded-xl border border-[#e6dfd8] bg-white p-4 text-left hover:border-[#d7b59e] hover:shadow-sm transition-all">
                    <div className="mb-3 h-9 w-9 rounded-lg bg-[#f8f1eb] text-[#c66d3c] grid place-items-center"><FolderOpen size={17}/></div>
                    <div className="text-[13px] font-semibold text-[#302c28]">Open a project</div>
                    <div className="mt-1 text-[11px] leading-relaxed text-[#8d857d]">Select a local folder to give JCode project context.</div>
                    <div className="mt-3 inline-flex items-center gap-1 text-[11px] font-medium text-[#a85d35]">Choose folder <ArrowUpRight size={12}/></div>
                  </button>
                  <button onClick={() => setShowFiles(true)} disabled={!workspaceDir} className="rounded-xl border border-[#e6dfd8] bg-white p-4 text-left hover:border-[#d7b59e] transition-all disabled:opacity-45">
                    <div className="mb-3 h-9 w-9 rounded-lg bg-[#f2f0ed] text-[#71675e] grid place-items-center"><Files size={17}/></div>
                    <div className="text-[13px] font-semibold text-[#302c28]">Browse project files</div>
                    <div className="mt-1 text-[11px] leading-relaxed text-[#8d857d]">Explore files and open one in the editor.</div>
                    <div className="mt-3 inline-flex items-center gap-1 text-[11px] font-medium text-[#756b62]">Open file tree <ArrowUpRight size={12}/></div>
                  </button>
                </div>
                <div className="flex items-center justify-center gap-2 text-[11px] text-[#a49b92]">
                  <GitBranch size={13}/> Your files stay local until JCode uses an enabled tool to read or edit them.
                </div>
              </div>
            </div>
          )}
          <div className={workspaceDir ? "min-h-0 flex-1 overflow-hidden" : "min-h-0 flex-1 overflow-hidden opacity-0 pointer-events-none"}>
            <ChatView embedded workspaceMode="code" />
          </div>
        </section>

        {preview && (
          <aside className="w-[460px] shrink-0 border-l border-[#e3dfda] bg-[#faf9f7] flex flex-col min-h-0">
            <div className="h-9 shrink-0 border-b border-[#e5e0da] bg-white px-3 flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <FileCode2 size={12} className="text-[#d97745]" />
                <span className="text-[10px] font-semibold truncate">{preview.fileName}</span>
              </div>
              <button
                onClick={closePreview}
                className="h-6 w-6 rounded hover:bg-[#f1eee9] grid place-items-center text-[#817a72]"
                title="Close file"
              >
                <X size={12} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <FilePreviewPanel />
            </div>
          </aside>
        )}
      </main>
    </div>
  )
}
