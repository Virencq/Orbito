import { applyTypography } from './config/typography'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ToolPart } from './types'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { ChevronRight, FolderKanban, History, Lightbulb, Menu, Plus, Settings, X, Pencil, Columns2, ArrowLeft, ArrowRight } from 'lucide-react'
import { ChatView } from './components/chat'
import { LeftNav, ResizeHandle } from './components/layout/LeftNav'
import { SwarmActivityPanel, isNativeSubagent, isSwarmSpawnAttempt } from './components/workspace/SwarmActivityPanel'
import { useTaskStore } from './stores/taskStore'
import { useNativeRosters } from './utils/swarmRoster'

// Keep the primary chat eager, but load secondary workspaces on demand.
const Operations = lazy(()=>import('./components/workspace/Operations'))
function OperationsButton(){
  const count=useTaskStore(s=>s.tasks.filter(t=>t.lastStatus==='failed'||t.lastStatus==='waiting_for_approval').length)
  return <button className="rounded-lg px-2 py-1 text-xs text-text-secondary hover:bg-surface-hover" title="Operations · Ctrl+K to search" onClick={()=>window.dispatchEvent(new Event('orbito:operations'))}>Operations{count?' · '+count:''}</button>
}
const SettingsModal = lazy(() => import('./components/settings').then((m) => ({ default: m.SettingsModal })))
const TasksPage = lazy(() => import('./components/tasks').then((m) => ({ default: m.TasksPage })))
const WorkforcePage = lazy(() => import('./components/workforce/WorkforcePage').then((m) => ({ default: m.WorkforcePage })))
const ExtensionsPage = lazy(() => import('./components/extensions/ExtensionsPage').then((m) => ({ default: m.ExtensionsPage })))
const WorkspaceLibraryPage = lazy(() => import('./components/workspace/WorkspaceLibraryPage').then((m) => ({ default: m.WorkspaceLibraryPage })))
const ProjectsPage = lazy(() => import('./components/workspace/ProjectsPage').then((m) => ({ default: m.ProjectsPage })))
const ProjectDetailPage = lazy(() => import('./components/workspace/ProjectDetailPage').then((m) => ({ default: m.ProjectDetailPage })))
const ArtifactsPage = lazy(() => import('./components/workspace/ArtifactsPage').then((m) => ({ default: m.ArtifactsPage })))
const CodeWorkspace = lazy(() => import('./components/workspace/CodeWorkspace').then((m) => ({ default: m.CodeWorkspace })))
import { useAppStore, useWebSearchStore } from './stores'
import { useTaskScheduler } from './hooks'
import { useMCPStore } from './stores/mcpStore'
import { useSkillStore } from './stores/skillStore'
import { useAgentStore } from './stores/agentStore'
import { useWorkspaceStore, type CoworkProject } from './stores/workspaceStore'
import { activateCodeProject } from './utils/codeProjectActions'
import { projectPathsEqual } from './utils/projectPaths'
import { readProjectInstructionFiles, saveProjectInstructionFile, type ProjectInstructionFile } from './utils/projectInstructionFiles'
import { initDatabase } from './utils/database'
import { getAllSessions, createSession as dbCreateSession, saveMessage as dbSaveMessage } from './utils/database'
import { probeJCode } from './utils/jcodeClient'
import { getActiveTokens } from './themes'
import { flush, recordPerformance, startPerformanceTimer, elapsedPerformanceMs } from './utils/performanceDiagnostics'

import type { Page } from './types/navigation'
export type { Page } from './types/navigation'

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
const APP_STORAGE_KEY = 'snotra-storage'

function OrbitoTitleBar({ onToggleSidebar, onToggleRightPanel, onBack, onForward }: {
  onToggleSidebar: () => void
  onToggleRightPanel: () => void
  onBack: () => void
  onForward: () => void
}) {
  return (
    <header className="fixed top-0 left-0 right-0 z-[100] h-11 bg-surface border-b border-border flex items-center justify-between select-none">
      <div className="flex items-center h-full gap-1 px-3 text-[#5d5852]">
        <button onClick={onToggleSidebar} className="title-icon" title="Toggle sidebar" aria-label="Toggle sidebar"><Menu size={16}/></button>
        <button onClick={onToggleRightPanel} className="title-icon" title="Toggle project panel" aria-label="Toggle project panel"><Columns2 size={16}/></button>
        <button onClick={onBack} className="title-icon" title="Back" aria-label="Back"><ArrowLeft size={17}/></button>
        <button onClick={onForward} className="title-icon" title="Forward" aria-label="Forward"><ArrowRight size={17}/></button>
        <OperationsButton/>
      </div>
    </header>
  )
}

function RightPanel({ width, onWidth, onClose, onAddScheduled, codeMode }: {
  width: number
  onWidth: (n: number) => void
  onClose: () => void
  onAddScheduled: () => void
  codeMode: boolean
}) {
  const sessionId = useAppStore((s) => codeMode ? s.codeActiveSessionId : s.activeSessionId)
  const codeDir = useAppStore((s) => s.codeWorkspaceDir)
  const liveChat = useAppStore((s) => !!(sessionId && s.streamingMessage[sessionId]?.isStreaming))
  const swarmParts = useAppStore(useShallow((s) => {
    if (!sessionId) return []
    const stream = s.streamingMessage[sessionId]
    const messages = s.sessionMessages[sessionId] ?? []
    // Keep the last turn's real roster after the streaming record is committed.
    const latest = messages[messages.length - 1]
    const parts = stream ? stream.parts : latest?.info.role === 'assistant' ? latest.parts : []
    return parts.filter((part): part is ToolPart => part.type === 'tool' && (isNativeSubagent(part) || isSwarmSpawnAttempt(part) || part.tool === 'jcode_notice'))
  }))
  const root = useAppStore((s) => s.sessions.find(session => session.id === sessionId)?.piId)
  const roster = useNativeRosters(s => root ? s[root] : undefined)
  // Prefer actual process-scoped snapshots, including late idle updates.
  // Saved turn parts are historical only when the process is no longer observed.
  const workers = roster?.workers.length ? roster.workers : swarmParts.filter(isNativeSubagent)
  const attempts = swarmParts.filter(isSwarmSpawnAttempt)
  const notices = roster?.notices.length ? roster.notices : swarmParts.filter((part) => part.tool === 'jcode_notice')
  const hasPreviousTurn = useAppStore((s) => !!sessionId && (s.sessionMessages[sessionId] ?? []).some((message) => message.info.role === 'assistant'))
  const tasks = useTaskStore((s) => s.tasks)
  const projects = useWorkspaceStore((s) => s.projects)
  const codeProjects = useWorkspaceStore((s) => s.codeProjects)
  const activeCodeProjectId = useWorkspaceStore((s) => s.activeCodeProjectId)
  const updateProject = useWorkspaceStore((s) => s.updateProject)
  const updateCodeProject = useWorkspaceStore((s) => s.updateCodeProject)
  const project = codeMode
    ? codeProjects.find((p) => p.id === activeCodeProjectId)
    : projects.find((p) => !!sessionId && (p.sessionId === sessionId || p.sessionIds?.includes(sessionId)))
  const workspaceDir = project?.path ?? (codeMode ? codeDir : null)
  const projectRuns = project ? tasks.filter((task) => task.runUntilComplete && (task.projectId === project.id || (!task.projectId && !!project.path && !!task.workspaceDir && projectPathsEqual(project.path, task.workspaceDir)))) : []
  const [editingInstructions, setEditingInstructions] = useState(false)
  const [draftInstructions, setDraftInstructions] = useState(project?.instructions || '')
  const [instructionFiles, setInstructionFiles] = useState<ProjectInstructionFile[]>([])
  const [selectedInstructionFile, setSelectedInstructionFile] = useState('JCODE.md')

  useEffect(() => {
    let cancelled = false
    setDraftInstructions(project?.instructions || '')
    setEditingInstructions(false)
    setInstructionFiles([])
    setSelectedInstructionFile('JCODE.md')
    if (!project?.path) return
    void readProjectInstructionFiles(project.path).then((files) => {
      if (cancelled) return
      setInstructionFiles(files)
      const preferred = files.find((file) => file.name.toLowerCase() === 'agents.md')
        ?? files.find((file) => file.name.toLowerCase() === 'claude.md')
        ?? files.find((file) => file.name.toLowerCase() === 'jcode.md')
      if (preferred) {
        setSelectedInstructionFile(preferred.name)
        if (!project.instructions?.trim()) setDraftInstructions(preferred.content)
      }
    })
    return () => { cancelled = true }
  }, [codeMode, project?.id, project?.path, project?.instructions])

  const saveInstructions = async () => {
    if (project) {
      const value = draftInstructions.trim()
      try {
        if (project.path) {
          await saveProjectInstructionFile(project.path, value, selectedInstructionFile)
          const refreshedFiles = await readProjectInstructionFiles(project.path)
          setInstructionFiles(refreshedFiles)
          // Preserve legacy Orbito-local instructions during migration. Only seed
          // the local store when this project had no instruction file beforehand.
          if (instructionFiles.length === 0) {
            if (codeMode) updateCodeProject(project.id, { instructions: value })
            else updateProject(project.id, { instructions: value })
          }
        } else if (codeMode) {
          updateCodeProject(project.id, { instructions: value })
        } else {
          updateProject(project.id, { instructions: value })
        }
        setEditingInstructions(false)
      } catch (error) {
        console.error('[Orbito] Could not save project instructions:', error)
        window.alert(`Could not save project instruction file: ${error instanceof Error ? error.message : String(error)}`)
      }
    } else {
      setEditingInstructions(false)
    }
  }

  return (
    <aside data-project-properties-panel style={{ width }} className="relative h-full shrink-0 border-l border-border bg-surface text-text pt-0 overflow-auto">
      <ResizeHandle side="right" onDrag={(d) => onWidth(Math.min(Math.max(200, Math.floor(window.innerWidth * 0.45)), Math.max(200, width + d)))} />
      <div className="min-h-12 py-1 px-3 flex items-center justify-between border-b border-border">
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-[.08em] font-semibold text-text-secondary">Project</div>
          <div className="text-base font-semibold text-text truncate max-w-[210px]">{project?.name || 'Workspace'}</div>
        </div>
        <button onClick={onClose} className="h-7 w-7 shrink-0 rounded-md hover:bg-surface-hover grid place-items-center text-text-secondary" title="Close panel"><X size={16}/></button>
      </div>

      {project && <SwarmActivityPanel tasks={projectRuns} liveChat={liveChat} chatRosterLive={!!roster?.connected && !!roster.workers.length} workers={workers} attempts={attempts} notices={notices} hasPreviousTurn={hasPreviousTurn} />}
      {project && <div className="px-3 py-2 border-b border-border flex flex-wrap items-center justify-between gap-2"><span className="text-sm text-text-secondary">Swarm mode</span><select aria-label="Project swarm mode" className="max-w-full text-sm bg-surface-secondary border border-border rounded-md px-2 py-1" value={project.swarmMode ?? 'automatic'} onChange={(e) => { const swarmMode = e.target.value as 'automatic' | 'swarm'; if (codeMode) updateCodeProject(project.id, { swarmMode }); else updateProject(project.id, { swarmMode }) }}><option value="automatic">Automatic</option><option value="swarm">Request workers</option></select></div>}
      <section className="border-b border-border">
        <div className="px-3 py-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-base font-semibold text-text">
              Instructions
              {(instructionFiles.find((file) => file.name === selectedInstructionFile)?.name || (project?.instructions?.trim() ? 'Orbito' : '')) && (
                <span className="font-normal break-all text-sm text-text-secondary"> · {instructionFiles.find((file) => file.name === selectedInstructionFile)?.name || 'Orbito'}</span>
              )}
            </div>

          </div>
          <button onClick={() => {
            const selectedFile = instructionFiles.find((file) => file.name === selectedInstructionFile)
            setDraftInstructions(selectedFile?.content ?? project?.instructions ?? '')
            setEditingInstructions(true)
          }} className="h-7 w-7 shrink-0 rounded-md hover:bg-surface-hover grid place-items-center text-text-secondary" title={editingInstructions ? 'Editing instructions' : instructionFiles.length || project?.instructions ? 'Edit instructions' : 'Add instructions'}>
            {instructionFiles.length || project?.instructions ? <Pencil size={14}/> : <Plus size={15}/>}
          </button>
        </div>
        {!editingInstructions && (
          <div className="px-3 pb-3">
            {(() => {
              const activeFile = instructionFiles.find((file) => file.name === selectedInstructionFile) || instructionFiles[0]
              const instructionText = activeFile?.content || project?.instructions?.trim() || ''
              if (!instructionText) {
                return (
                  <button
                    onClick={() => { setDraftInstructions(''); setEditingInstructions(true) }}
                    className="text-left text-sm text-text-secondary hover:text-text"
                  >Add instructions to tailor JCode's responses.</button>
                )
              }
              const firstLine = instructionText.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || ''
              const summary = firstLine.length > 120 ? firstLine.slice(0, 117) + '…' : firstLine
              return (
                <button
                  onClick={() => { setDraftInstructions(instructionText); setEditingInstructions(true) }}
                  className="block w-full truncate text-left text-sm text-text-secondary hover:text-text"
                  title="Edit project instructions"
                >{summary}</button>
              )
            })()}
          </div>
        )}
        {editingInstructions && (
          <div className="px-3 pb-3">
            <label className="mb-1 block text-sm text-text-secondary">Instruction file</label>
            <select
              value={selectedInstructionFile}
              onChange={(event) => {
                const nextName = event.target.value
                setSelectedInstructionFile(nextName)
                const selectedFile = instructionFiles.find((file) => file.name === nextName)
                setDraftInstructions(selectedFile?.content ?? '')
              }}
              className="mb-2 w-full rounded-lg border border-border bg-surface-secondary px-2.5 py-2 text-sm text-text"
            >
              {instructionFiles.map((file) => <option key={file.name} value={file.name}>{file.name}</option>)}
              {!instructionFiles.some((file) => file.name === selectedInstructionFile) && <option value={selectedInstructionFile}>{selectedInstructionFile} (new file)</option>}
            </select>
            <textarea
              autoFocus
              value={draftInstructions}
              onChange={e => setDraftInstructions(e.target.value)}
              placeholder="Tell JCode how to work in this project..."
              className="w-full min-h-[150px] max-h-[42vh] resize-y rounded-lg border border-border bg-surface-secondary p-2.5 text-sm leading-[1.55] text-text outline-none focus:border-accent"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-text-secondary">{draftInstructions.length.toLocaleString()} characters</span>
              <div className="flex justify-end gap-2">
                <button onClick={() => setEditingInstructions(false)} className="rounded-lg px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-hover">Cancel</button>
                <button onClick={saveInstructions} className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90">Save</button>
              </div>
            </div>
            {instructionFiles.length > 1 && (
              <p className="mt-2 text-xs leading-[1.45] text-amber-600">
                Multiple instruction files are active together. Review them for conflicting rules.
              </p>
            )}
          </div>
        )}
      </section>

      <section className="border-b border-border">
        <div className="px-3 py-2.5">
          <div className="text-base font-semibold text-text">Memory</div>
          <div className="mt-1 text-sm text-text-secondary">Project memory</div>
        </div>
        <div className="px-3 pb-3 text-sm leading-[1.55] text-text-secondary">
          JCode manages persistent memory for its sessions. Use /memory in chat to inspect or change memory behavior.
        </div>
      </section>

      <section className="border-b border-border">
        <div className="px-3 py-2.5 flex items-center justify-between">
          <div>
            <div className="text-base font-semibold text-text">Context</div>
            <div className="mt-1 text-sm text-text-secondary">Files and folders available to JCode</div>
          </div>
          <button
            onClick={async () => {
              const selected = await openDialog({ directory: true, multiple: false, title: 'Add project context folder' })
              if (typeof selected === 'string') {
                if (codeMode) useAppStore.getState().setCodeWorkspaceDir(selected)
                else useAppStore.getState().setWorkspaceDir(selected)
              }
            }}
            className="h-7 w-7 shrink-0 rounded-md hover:bg-surface-hover grid place-items-center text-text-secondary"
            title="Add context folder"
          ><Plus size={15}/></button>
        </div>
        <div className="px-3 pb-3">
          <div className="rounded-lg border border-border bg-surface-secondary px-2.5 py-2 flex items-center gap-2">
            <FolderKanban size={15} className="text-text-secondary"/>
            <span className="text-sm truncate text-text-secondary">{project?.path || workspaceDir || 'No project folder selected'}</span>
          </div>
        </div>
      </section>

      <section>
        <div className="px-5 py-4 flex items-center justify-between">
          <div>
            <div className="text-base font-semibold text-text">Scheduled</div>
            <div className="mt-1 text-sm text-text-secondary">Recurring tasks for this project</div>
          </div>
          <button onClick={onAddScheduled} className="h-7 w-7 shrink-0 rounded-md hover:bg-surface-hover grid place-items-center text-text-secondary" title="Add scheduled task"><Plus size={15}/></button>
        </div>
      </section>
    </aside>
  )
}

function App() {
  // Apply typography without re-rendering the workspace on each slider step.
  useLayoutEffect(() => {
    const root = document.documentElement
    applyTypography(root, useAppStore.getState())
    return useAppStore.subscribe((next, previous) => {
      if (next.textSize !== previous.textSize || next.textOverrides !== previous.textOverrides) {
        applyTypography(root, next)
      }
    })
  }, [])
  const theme = useAppStore((s) => s.theme)
  const colorScheme = useAppStore((s) => s.colorScheme)
  const createSession = useAppStore((s) => s.createSession)
  const setActiveSession = useAppStore((s) => s.setActiveSession)
  const setWorkspaceDir = useAppStore((s) => s.setWorkspaceDir)
  const workspaceDir = useAppStore((s) => s.workspaceDir)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const activeCodeProjectId = useWorkspaceStore((s) => s.activeCodeProjectId)
  const activeCoworkProject = useWorkspaceStore((s) => !!activeSessionId && s.projects.some((p) => p.sessionId === activeSessionId || p.sessionIds?.includes(activeSessionId)))
  const [page, setPage] = useState<Page>('chat')
  const [selectedProject, setSelectedProject] = useState<CoworkProject | null>(null)
  const [queuedProjectPrompt, setQueuedProjectPrompt] = useState<{ id: string; text: string } | null>(null)
  const handleInitialPromptHandled = useCallback((id: string) => {
    setQueuedProjectPrompt((current) => current?.id === id ? null : current)
  }, [])
  const [showSettings, setShowSettings] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState('provider')
  const [leftWidth, setLeftWidth] = useState(() => Number(localStorage.getItem('cowork-left-width')) || 200)
  const [rightWidth, setRightWidth] = useState(() => {
    const saved = Number(localStorage.getItem('cowork-right-width')) || 280
    const maxWidth = Math.max(200, Math.floor(window.innerWidth * 0.45))
    return Math.min(maxWidth, Math.max(200, saved))
  })
  const [rightOpen, setRightOpen] = useState(() => localStorage.getItem('cowork-right-open-v2') !== 'false')
  const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem('cowork-sidebar-open') !== 'false')
  const [codeMode, setCodeMode] = useState(() => localStorage.getItem('cowork-code-mode') === 'true')
  const [hasVisitedCode, setHasVisitedCode] = useState(() => localStorage.getItem('cowork-code-mode') === 'true')
  const [viewport, setViewport] = useState(window.innerWidth)
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const left = sidebarOpen ? Math.min(300, Math.max(176, leftWidth)) : 0
  const available = viewport - left - 420
  const panelWidth = Math.min(rightWidth, Math.floor(viewport * .45), available)
  const [pageHistory, setPageHistory] = useState<Page[]>(['chat'])
  const [historyIndex, setHistoryIndex] = useState(0)

  const navigateToPage = useCallback((next: Page) => {
    if (next !== 'chat') setCodeMode(false)
    // The project instructions panel belongs to chat; close it when opening the Projects list.
    if (next === 'projects') setRightOpen(false)
    setPage((current) => {
      if (current === next) return current
      setPageHistory((history) => [...history.slice(0, historyIndex + 1), next])
      setHistoryIndex((index) => index + 1)
      return next
    })
  }, [historyIndex])

  useEffect(() => { localStorage.setItem('cowork-left-width', String(leftWidth)) }, [leftWidth])
  useEffect(() => { localStorage.setItem('cowork-right-width', String(rightWidth)) }, [rightWidth])
  useEffect(() => { localStorage.setItem('cowork-right-open-v2', String(rightOpen)) }, [rightOpen])
  useEffect(() => { localStorage.setItem('cowork-sidebar-open', String(sidebarOpen)) }, [sidebarOpen])
  useEffect(() => { localStorage.setItem('cowork-code-mode', String(codeMode)) }, [codeMode])

  useTaskScheduler()
  const [draft,setDraft]=useState<{projectId?:string;when:string;text:string}>()
  const [operations,setOperations]=useState<'search'|'inbox'|null>(null)
  useEffect(()=>{
    const open=()=>setOperations('inbox')
    const workflow=(e:Event)=>{setDraft((e as CustomEvent).detail);open()}
    window.addEventListener('orbito:workflow',workflow)
    const search=(e:KeyboardEvent)=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();setOperations('search')}
    }
    window.addEventListener('orbito:operations',open)
    window.addEventListener('keydown',search)
    return ()=>{window.removeEventListener('orbito:workflow',workflow);window.removeEventListener('orbito:operations',open);window.removeEventListener('keydown',search)}
  },[])

  useEffect(() => {
    const exportPerformanceLog = (event: KeyboardEvent) => {
      if (!(event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'd')) return
      event.preventDefault()
      try {
        flush()
        const entries = localStorage.getItem('cowork-performance-diagnostics') || '[]'
        const blob = new Blob([JSON.stringify({
          exportedAt: new Date().toISOString(),
          userAgent: navigator.userAgent,
          entries: JSON.parse(entries),
        }, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = 'cowork-performance-diagnostics.json'
        link.click()
        URL.revokeObjectURL(url)
        recordPerformance('diagnostics.exported')
      } catch (error) {
        console.warn('[Cowork performance] Could not export diagnostics:', error)
      }
    }
    window.addEventListener('keydown', exportPerformanceLog)
    return () => window.removeEventListener('keydown', exportPerformanceLog)
  }, [])

  useEffect(() => {
    const openSettings = (event: Event) => {
      const requestedTab = (event as CustomEvent<string>).detail
      setSettingsInitialTab(requestedTab === 'voice' ? 'voice' : 'provider')
      setShowSettings(true)
    }
    window.addEventListener('orbito:open-settings', openSettings)
    return () => window.removeEventListener('orbito:open-settings', openSettings)
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    const tokens = getActiveTokens(colorScheme || 'terracotta', theme)
    for (const [key, value] of Object.entries(tokens)) document.documentElement.style.setProperty(key, value)
  }, [theme, colorScheme])

  useEffect(() => {
    const startupStartedAt = startPerformanceTimer()
    recordPerformance('startup.effect.begin', { inTauri })
    const firstFrame = window.requestAnimationFrame(() => {
      recordPerformance('startup.first-animation-frame', { sinceEffectMs: elapsedPerformanceMs(startupStartedAt) })
    })
    if (!inTauri) return () => window.cancelAnimationFrame(firstFrame)

    // Let the first interactive frame settle before starting optional native
    // discovery. MCP, skills and JCode status are useful background work, but
    // must not compete with the first chat paint and SQLite hydration.
    let backgroundStartup: number | undefined
    let disposed = false
    const scheduleBackgroundDiscovery = () => {
      if (disposed) return
      // Start optional native discovery only after SQLite/session hydration has
      // finished; a fixed delay from app mount can overlap a slow cold startup.
      backgroundStartup = window.setTimeout(() => {
        const backgroundStartedAt = startPerformanceTimer()
        recordPerformance('startup.background-discovery.begin')
        void Promise.allSettled([
          probeJCode().then(() => recordPerformance('startup.jcode-status.complete', { durationMs: elapsedPerformanceMs(backgroundStartedAt) })),
          useMCPStore.getState().refreshAllServers().then(() => recordPerformance('startup.mcp-refresh.complete', { durationMs: elapsedPerformanceMs(backgroundStartedAt) })),
          useSkillStore.getState().refreshSkills().then(() => recordPerformance('startup.skills-refresh.complete', { durationMs: elapsedPerformanceMs(backgroundStartedAt) })),
        ]).then(() => recordPerformance('startup.background-discovery.complete', { durationMs: elapsedPerformanceMs(backgroundStartedAt) }))
      }, 1800)
    }

    const dbStartedAt = startPerformanceTimer()
    recordPerformance('startup.database-init.begin')
    initDatabase().then(async () => {
      recordPerformance('startup.database-init.complete', { durationMs: elapsedPerformanceMs(dbStartedAt) })
      const sessionsStartedAt = startPerformanceTimer()
      // SQLite is authoritative once it contains sessions. Avoid parsing the
      // potentially large legacy Zustand payload on every normal app launch.
      const existingSessions = await getAllSessions()
      recordPerformance('startup.sessions-query.complete', { durationMs: elapsedPerformanceMs(sessionsStartedAt), sessionCount: existingSessions.length })
      if (existingSessions.length === 0) {
        const storedState = localStorage.getItem(APP_STORAGE_KEY)
        if (storedState) {
          try {
            const parsed = JSON.parse(storedState)
            const { sessions, sessionMessages } = parsed?.state || {}
            if (sessions?.length > 0) {
              let migratedRecords = 0
              const yieldToUi = async () => {
                migratedRecords += 1
                if (migratedRecords % 20 === 0) {
                  await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
                }
              }

              for (const s of sessions) {
                await dbCreateSession(s.id, s.title || '', s.model || '', s.piId || undefined)
                await yieldToUi()
              }
              if (sessionMessages) {
                for (const [sessionId, msgs] of Object.entries(sessionMessages)) {
                  if (!Array.isArray(msgs)) continue
                  for (const msg of msgs as any[]) {
                    await dbSaveMessage(msg.info?.id || msg.id, sessionId, msg.info?.role || 'assistant', msg.parts || [], msg.info || {})
                    await yieldToUi()
                  }
                }
              }
            }
          } catch (error) {
            console.warn('[startup] Legacy session migration failed:', error)
          }
        }
      }
      const hydrationStartedAt = startPerformanceTimer()
      await useAppStore.getState().loadFromDb()
      // Restore OS-protected provider secrets only after persisted store state is hydrated.
      const secretsReady = Promise.allSettled([
        useAppStore.getState().hydrateProviderSecrets(),
        useWebSearchStore.getState().hydrateProviderSecrets(),
      ])
      void secretsReady.then(() => recordPerformance('startup.store-hydration.complete', { durationMs: elapsedPerformanceMs(hydrationStartedAt) }))
      // If the persisted active project pointed to a session that no longer
      // exists in SQLite, reconcile it by creating one fresh session for that
      // project after the database is ready.
      const workspaceState = useWorkspaceStore.getState()
      const activeCodeProject = workspaceState.codeProjects.find(
        (project) => project.id === workspaceState.activeCodeProjectId,
      )
      if (activeCodeProject && !activeCodeProject.sessionId) {
        activateCodeProject(activeCodeProject)
      }
      const state = useAppStore.getState()
      const codeMessagesStartedAt = startPerformanceTimer()
      const codeHistory = state.codeActiveSessionId ? state.loadMessages(state.codeActiveSessionId).then(() => {
        recordPerformance('startup.active-code-history.complete', { durationMs: elapsedPerformanceMs(codeMessagesStartedAt), messageCount: useAppStore.getState().sessionMessages[state.codeActiveSessionId!]?.length ?? 0 })
      }) : undefined
      // Attach a rejection handler immediately while Cowork history is loading.
      void codeHistory?.catch(() => {})
      if (state.activeSessionId) {
        const activeMessagesStartedAt = startPerformanceTimer()
        await state.loadMessages(state.activeSessionId)
        recordPerformance('startup.active-cowork-history.complete', { durationMs: elapsedPerformanceMs(activeMessagesStartedAt), messageCount: useAppStore.getState().sessionMessages[state.activeSessionId]?.length ?? 0 })
      }
      // Code sessions are independent of Cowork selection and must hydrate after
      // SQLite is initialized, even if CodeWorkspace mounted before startup finished.
      await codeHistory
      await secretsReady
      recordPerformance('startup.hydration.complete', { durationMs: elapsedPerformanceMs(startupStartedAt) })
      scheduleBackgroundDiscovery()
    }).catch((error) => {
      recordPerformance('startup.hydration.failed', { failed: true })
      console.warn(error)
      scheduleBackgroundDiscovery()
    })

    return () => { disposed = true; if (backgroundStartup !== undefined) window.clearTimeout(backgroundStartup); window.cancelAnimationFrame(firstFrame) }
  }, [])

  const newTask = () => {
    // New chat should always return to the chat composer, even when Settings
    // was opened from a voice control and is still covering the main view.
    setShowSettings(false)
    setSettingsInitialTab('provider')

    // A missing message list can mean a pending or failed database read.
    setActiveSession(null)
    setQueuedProjectPrompt(null)
    setSelectedProject(null)
    // A global New chat must not inherit a previously opened folder as JCode's
    // working directory. Project-specific chats set this explicitly in their
    // project action handlers.
    setWorkspaceDir(null)
    setCodeMode(false)
    navigateToPage('chat')
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-bg text-text">
      {operations&&<Suspense fallback={null}><Operations draft={draft} close={()=>{setDraft(undefined);setOperations(null)}} search={operations==='search'} initial={codeMode?activeCodeProjectId??undefined:page==='project-detail' ? selectedProject?.id : useWorkspaceStore.getState().projects.find(p=>activeSessionId&&(p.sessionId===activeSessionId||p.sessionIds?.includes(activeSessionId)))?.id}/></Suspense>}
      <OrbitoTitleBar
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        onToggleRightPanel={() => {
          if (available < 200) { setSidebarOpen(false); setRightOpen(true) }
          else setRightOpen((open) => !open)
        }}
        onBack={() => {
          if (historyIndex <= 0) return
          const next = historyIndex - 1
          setHistoryIndex(next)
          setPage(pageHistory[next])
        }}
        onForward={() => {
          if (historyIndex >= pageHistory.length - 1) return
          const next = historyIndex + 1
          setHistoryIndex(next)
          setPage(pageHistory[next])
        }}
      />
      <div className="h-full flex">
        <LeftNav width={left} onWidth={setLeftWidth} page={page} onPage={navigateToPage} onNew={newTask} onSettings={() => setShowSettings(true)} codeMode={codeMode} onCode={() => { setHasVisitedCode(true); setCodeMode(true); setPage('chat') }} onCowork={() => { setCodeMode(false); setPage('chat') }} />
        <main className="relative min-w-0 flex-1 pt-11 flex flex-col bg-bg">
          
          <div className="min-h-0 flex-1 flex">
            <div className="min-w-0 flex-1 flex flex-col">
              {/* Mount only the active chat workspace. Keeping both ChatViews hidden in
                  the DOM caused duplicate store subscriptions and duplicate message-tree
                  work on every chat/session update. Session history is persisted in SQLite. */}
              {page === 'chat' && !codeMode && (
                <div className="min-w-0 min-h-0 flex-1 flex flex-col">
                  <ChatView initialPrompt={queuedProjectPrompt} onInitialPromptHandled={handleInitialPromptHandled} onOpenProjects={() => {
                    const sessionId = useAppStore.getState().activeSessionId
                    const project = sessionId
                      ? useWorkspaceStore.getState().projects.find((item) => item.sessionId === sessionId || item.sessionIds?.includes(sessionId))
                      : undefined
                    if (project) {
                      setSelectedProject(project)
                      navigateToPage('project-detail')
                    } else {
                      navigateToPage('projects')
                    }
                  }} />
                </div>
              )}
              {hasVisitedCode && page === 'chat' && codeMode && (
                <div className="min-w-0 min-h-0 flex-1 flex flex-col overflow-hidden">
                  <Suspense fallback={<div className="min-h-0 flex-1" />}><CodeWorkspace /></Suspense>
                </div>
              )}

              {page === 'workforce' && <Suspense fallback={<div className="min-h-0 flex-1" />}><WorkforcePage onOpenTasks={() => navigateToPage('tasks')} /></Suspense>}
              {page === 'tasks' && <Suspense fallback={<div className="min-h-0 flex-1" />}><TasksPage /></Suspense>}
              {page === 'projects' && <Suspense fallback={<div className="min-h-0 flex-1" />}><ProjectsPage
                onOpenProject={(project) => {
                  const fullProject = useWorkspaceStore.getState().projects.find((item) => item.id === project.id)
                  if (!fullProject) return
                  setSelectedProject(fullProject)
                  if (fullProject.path) setWorkspaceDir(fullProject.path)
                  navigateToPage('project-detail')
                }}
                onNewChat={(project) => {
                  const fullProject = useWorkspaceStore.getState().projects.find((item) => item.id === project.id)
                  const sessionId = createSession()
                  if (fullProject) useWorkspaceStore.getState().updateProject(project.id, { sessionId, sessionIds: [...new Set([...(fullProject.sessionIds || []), ...(fullProject.sessionId ? [fullProject.sessionId] : []), sessionId])] })
                  if (project.path) setWorkspaceDir(project.path)
                  setActiveSession(sessionId)
                  setQueuedProjectPrompt(null)
                  setRightOpen(true)
                  navigateToPage('chat')
                }}
              /></Suspense>}
              {page === 'project-detail' && selectedProject && <Suspense fallback={<div className="min-h-0 flex-1" />}><ProjectDetailPage
                project={selectedProject}
                onBack={() => navigateToPage('projects')}
                onStartChat={(prompt) => {
                  const sessionId = createSession()
                  useWorkspaceStore.getState().updateProject(selectedProject.id, { sessionId, sessionIds: [...new Set([...(selectedProject.sessionIds || []), ...(selectedProject.sessionId ? [selectedProject.sessionId] : []), sessionId])] })
                  if (selectedProject.path) setWorkspaceDir(selectedProject.path)
                  setActiveSession(sessionId)
                  setQueuedProjectPrompt({ id: `${Date.now()}-${sessionId}`, text: prompt })
                  setRightOpen(true)
                  navigateToPage('chat')
                }}
                onOpenSession={(sessionId) => {
                  const project = useWorkspaceStore.getState().projects.find((item) => item.id === selectedProject.id)
                  if (project) useWorkspaceStore.getState().updateProject(project.id, { sessionId, sessionIds: [...new Set([...(project.sessionIds || []), ...(project.sessionId ? [project.sessionId] : []), sessionId])] })
                  if (selectedProject.path) setWorkspaceDir(selectedProject.path)
                  setActiveSession(sessionId)
                  void useAppStore.getState().loadMessages(sessionId)
                  setRightOpen(true)
                  navigateToPage('chat')
                }}
                onOpenScheduled={() => navigateToPage('tasks')}
              /></Suspense>}
              {page === 'ideas' && <div className="flex-1 grid place-items-center"><div className="text-center max-w-md"><Lightbulb className="mx-auto mb-4 text-[#b0a79e]" size={30}/><h2 className="text-xl font-semibold">Ideas</h2><p className="mt-2 text-sm text-[#8c847c]">Capture ideas here and turn them into tasks when ready.</p></div></div>}
              {page === 'extensions' && <Suspense fallback={<div className="min-h-0 flex-1" />}><ExtensionsPage /></Suspense>}
              {page === 'customize' && <Suspense fallback={<div className="min-h-0 flex-1" />}><WorkspaceLibraryPage initialSection="skills" /></Suspense>}
              {page === 'artifacts' && <Suspense fallback={<div className="min-h-0 flex-1" />}><ArtifactsPage onOpenArtifact={(artifactId) => {
                const artifact = useWorkspaceStore.getState().artifacts.find((a) => a.id === artifactId)
                if (!artifact) return
                let sessionId = artifact.sessionId
                const sessions = useAppStore.getState().sessions
                if (!sessionId || !sessions.some((s) => s.id === sessionId)) {
                  sessionId = createSession()
                  useWorkspaceStore.getState().upsertArtifact({ ...artifact, sessionId, updatedAt: Date.now() })
                }
                setActiveSession(sessionId)
                navigateToPage('chat')
              }} /></Suspense>}
            </div>
            {page === 'chat' && panelWidth >= 200 && rightOpen && ((codeMode && !!activeCodeProjectId) || (!codeMode && activeCoworkProject)) && <RightPanel width={panelWidth} onWidth={setRightWidth} onClose={() => setRightOpen(false)} onAddScheduled={() => navigateToPage('tasks')} codeMode={codeMode} />}
          </div>
        </main>
      </div>
      {page === 'chat' && (!rightOpen || available < 200) && ((codeMode && !!activeCodeProjectId) || (!codeMode && activeCoworkProject)) && (
        <button aria-label="Show project panel" onClick={() => { if (available < 200) setSidebarOpen(false); setRightOpen(true) }} className="fixed right-4 top-14 z-40 h-9 w-9 rounded-lg border border-border bg-surface shadow-sm grid place-items-center text-text-secondary"><ChevronRight size={16}/></button>
      )}
      {showSettings && (
        <Suspense fallback={null}>
          <SettingsModal open initialTab={settingsInitialTab} onClose={() => setShowSettings(false)} />
        </Suspense>
      )}
    </div>
  )
}

export default App
