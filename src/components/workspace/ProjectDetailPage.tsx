import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties, FormEvent, KeyboardEvent } from 'react'
import { ArrowLeft, ChevronDown, Clock3, Folder, LockKeyhole, MessageSquare, Pencil, Pin, Plus, Send, PlayCircle, MoreHorizontal, Trash2 } from 'lucide-react'
import { SwarmActivityPanel } from './SwarmActivityPanel'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { useAppStore } from '../../stores'
import { useWorkspaceStore, type CoworkProject } from '../../stores/workspaceStore'
import { useTaskStore } from '../../stores/taskStore'
import { useSkillStore } from '../../stores/skillStore'
import { readProjectInstructionFiles, saveProjectInstructionFile, type ProjectInstructionFile } from '../../utils/projectInstructionFiles'

interface ProjectDetailPageProps {
  project: CoworkProject
  onBack: () => void
  onStartChat: (prompt: string) => void
  onOpenSession: (sessionId: string) => void
  onOpenScheduled: () => void
}

export function ProjectDetailPage({ project, onBack, onStartChat, onOpenSession, onOpenScheduled }: ProjectDetailPageProps) {
  const [prompt, setPrompt] = useState('')
  const [chatMenu, setChatMenu] = useState<string | null>(null)
  const [renamingChat, setRenamingChat] = useState<string | null>(null)
  const [chatTitle, setChatTitle] = useState('')
  const [recentLimit, setRecentLimit] = useState(20)
  const chatMenuRef = useRef<HTMLDivElement>(null)
  const deleteSession = useAppStore((s) => s.deleteSession)
  const updateSessionTitle = useAppStore((s) => s.updateSessionTitle)
  const streaming = useAppStore((s) => s.streamingMessage)
  useEffect(() => { setChatMenu(null); setRenamingChat(null); setRecentLimit(20) }, [project.id])
  useEffect(() => {
    if (!chatMenu) return
    const dismiss = (event: PointerEvent) => { if (!chatMenuRef.current?.contains(event.target as Node)) setChatMenu(null) }
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setChatMenu(null) }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape) }
  }, [chatMenu])
  const [projectRunResponse, setProjectRunResponse] = useState('')
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const [skillPickerStyle, setSkillPickerStyle] = useState<CSSProperties>({})
  const [activeSkillSuggestion, setActiveSkillSuggestion] = useState(0)
  const allSkills = useSkillStore((s) => s.skills)
  const enabledSkills = allSkills.filter((skill) => skill.enabled)
  const slashMatch = prompt.match(/(?:^|\s)\/([\w-]*)$/)
  const slashQuery = slashMatch?.[1]?.toLowerCase() ?? ''
  const slashSuggestions = slashMatch
    ? enabledSkills.filter((skill) => skill.name.toLowerCase().includes(slashQuery))
    : []
  const showSlashSuggestions = !!slashMatch && slashSuggestions.length > 0
  const activeProject = useWorkspaceStore((s) => s.projects.find((item) => item.id === project.id) || project)
  const [editingInstructions, setEditingInstructions] = useState(false)
  const [instructions, setInstructions] = useState(project.instructions || '')
  const [instructionFiles, setInstructionFiles] = useState<ProjectInstructionFile[]>([])
  const [selectedInstructionFile, setSelectedInstructionFile] = useState('JCODE.md')
  const updateProject = useWorkspaceStore((s) => s.updateProject)
  const pinnedProjectIds = useWorkspaceStore((s) => s.pinnedProjectIds)
  const toggleProjectPin = useWorkspaceStore((s) => s.toggleProjectPin)
  const sessions = useAppStore((s) => s.sessions)
  const messages = useAppStore((s) => s.sessionMessages)
  const loadMessages = useAppStore((s) => s.loadMessages)
  const sessionIdsSignature = sessions.map((session) => session.id).join('|')
  useEffect(() => {
    // Older sessions did not store a project link. Load their messages once so
    // we can recover chats that mention this project's folder or name.
    for (const session of sessions) void loadMessages(session.id)
  }, [activeProject.id, sessionIdsSignature, loadMessages])

  useEffect(() => {
    let cancelled = false
    setEditingInstructions(false)
    setInstructions(activeProject.instructions || '')
    setInstructionFiles([])
    setSelectedInstructionFile('JCODE.md')
    if (!activeProject.path) return
    void readProjectInstructionFiles(activeProject.path).then((files) => {
      if (cancelled) return
      setInstructionFiles(files)
      const preferred = files.find((file) => file.name.toLowerCase() === 'agents.md')
        ?? files.find((file) => file.name.toLowerCase() === 'claude.md')
        ?? files.find((file) => file.name.toLowerCase() === 'jcode.md')
      if (preferred) {
        setSelectedInstructionFile(preferred.name)
        if (!activeProject.instructions?.trim()) setInstructions(preferred.content)
      }
    })
    return () => { cancelled = true }
  }, [activeProject.id, activeProject.path, activeProject.instructions])
  const tasks = useTaskStore((s) => s.tasks)
  const startProjectRun = useTaskStore((s) => s.startProjectRun)
  const toggleTask = useTaskStore((s) => s.toggleTask)
  const respondToProjectRun = useTaskStore((s) => s.respondToProjectRun)
  const approveProjectRunTool = useTaskStore((s) => s.approveProjectRunTool)
  useEffect(() => setActiveSkillSuggestion(0), [slashQuery])
  useEffect(() => {
    if (!showSlashSuggestions) return
    const updatePosition = () => {
      const rect = promptRef.current?.getBoundingClientRect()
      if (!rect) return
      const maxHeight = Math.max(120, Math.min(560, window.innerHeight * 0.65, rect.top - 16))
      setSkillPickerStyle({ position: 'fixed', left: Math.max(8, rect.left), top: Math.max(8, rect.top - maxHeight - 8), width: Math.min(rect.width, window.innerWidth - 16), maxHeight, zIndex: 9999 })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [showSlashSuggestions, slashSuggestions.length])
  const projectSessions = useMemo(() => {
    const normalize = (value: string) => value.split(String.fromCharCode(92)).join('/').toLowerCase()
    const projectPath = activeProject.path ? normalize(activeProject.path) : ''
    const pathTokens = normalize(activeProject.path || '').split('/').map((token) => token.toLowerCase()).filter((token) => token.length >= 4 && !['web_site', 'website', 'workspace', 'projects'].includes(token))
    const projectName = activeProject.name.toLowerCase()
    return sessions.filter((session) => {
      if (session.id === activeProject.sessionId || activeProject.sessionIds?.includes(session.id)) return true
      if (session.title?.toLowerCase().includes(projectName)) return true
      const userText = (messages[session.id] || [])
        .filter((message) => message.info.role === 'user')
        .flatMap((message) => message.parts.filter((part) => part.type === 'text').map((part) => 'text' in part ? part.text : ''))
        .join(' ').toLowerCase()
      if (!userText) return false
      if (projectPath && userText.includes(projectPath)) return true
      return pathTokens.some((token) => userText.includes(token)) && pathTokens.length > 0
    }).sort((a, b) => b.updatedAt - a.updatedAt)
  }, [sessions, messages, activeProject.id, activeProject.sessionId, activeProject.sessionIds, activeProject.name, activeProject.path])
  const projectTasks = tasks.filter((task) => task.projectId === activeProject.id || (activeProject.path && task.workspaceDir && task.workspaceDir.replace(/\\/g, '/').toLowerCase() === activeProject.path.replace(/\\/g, '/').toLowerCase()))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const value = prompt.trim()
    if (!value) return
    onStartChat(value)
    setPrompt('')
  }

  const applySkillSuggestion = (skillName: string) => {
    const instruction = `Use the "${skillName}" skill for this task. `
    setPrompt((current) => current.replace(/(?:^|\s)\/[\w-]*$/, instruction).trimStart())
    setActiveSkillSuggestion(0)
  }

  const handlePromptKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!showSlashSuggestions) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveSkillSuggestion((index) => (index + 1) % slashSuggestions.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveSkillSuggestion((index) => (index - 1 + slashSuggestions.length) % slashSuggestions.length)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setPrompt((current) => current.replace(/(?:^|\s)\/[\w-]*$/, '').trimEnd())
      setActiveSkillSuggestion(0)
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      const skill = slashSuggestions[activeSkillSuggestion] ?? slashSuggestions[0]
      if (skill) applySkillSuggestion(skill.name)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 bg-[#171716] text-[#e9e7e2]">
      <section className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1120px] px-8 pb-10 pt-3">
          <div className="mb-9 flex items-center gap-3 text-[13px]">
            <button onClick={onBack} className="text-[#b8b5ae] hover:text-white">Projects</button>
            <span className="text-[#686761]">/</span>
            <span className="font-semibold text-[#f1efeb]">{activeProject.name}</span>
            <button onClick={onBack} className="ml-auto rounded-md p-1.5 text-[#9a978f] hover:bg-[#2a2a27] hover:text-white" title="Back to projects"><ArrowLeft size={15}/></button>
          </div>

          <div className="mb-8 flex items-center justify-between">
            <h1 className="truncate font-serif text-[28px] tracking-[-.025em] text-[#f1efeb]">{activeProject.name}</h1>
            <div className="flex items-center gap-2">
              <button onClick={() => toggleProjectPin(activeProject.id)} className="rounded-md p-2 text-[#c4c1ba] hover:bg-[#292926]" title="Update project"><Pin size={17} className={pinnedProjectIds.includes(activeProject.id) ? "fill-current" : ""}/></button>
              <button onClick={() => setEditingInstructions(true)} className="rounded-md p-2 text-[#c4c1ba] hover:bg-[#292926]" title="Edit project instructions"><Pencil size={16}/></button>
            </div>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,650px)]">
            <div>
              <form onSubmit={submit} className="relative overflow-visible rounded-[20px] border border-[#454540] bg-[#20201e] shadow-[0_1px_0_rgba(255,255,255,.025)] focus-within:border-[#696963]">
                {showSlashSuggestions && createPortal(
                  <div role="listbox" aria-label="Skill suggestions" style={skillPickerStyle} className="flex flex-col overflow-y-auto overscroll-contain rounded-xl border border-[#454540] bg-[#20201e] shadow-xl">
                    <div className="sticky top-0 z-10 shrink-0 border-b border-[#454540] bg-[#20201e] px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-[#89877f]">Skills · ↑↓ to navigate · Enter to select</div>
                    {slashSuggestions.map((skill, index) => (
                      <button
                        key={skill.name}
                        type="button"
                        role="option"
                        aria-selected={index === activeSkillSuggestion}
                        onMouseEnter={() => setActiveSkillSuggestion(index)}
                        onClick={() => applySkillSuggestion(skill.name)}
                        className={`flex w-full flex-col px-3 py-2 text-left ${index === activeSkillSuggestion ? 'bg-[#30302c]' : 'hover:bg-[#30302c]'}`}
                      >
                        <span className="text-[13px] font-medium text-[#e9e7e2]">/{skill.name}</span>
                        <span className="line-clamp-1 text-[11px] text-[#89877f]">{skill.description}</span>
                      </button>
                    ))}
                  </div>,
                  document.body
                )}
                <textarea ref={promptRef} value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={handlePromptKeyDown} rows={2} placeholder="What would you like to work on in this project? Type / for skills" className="block min-h-[76px] w-full resize-none bg-transparent px-5 pt-5 text-[14px] leading-6 text-[#f0eee9] outline-none placeholder:text-[#89877f]" />
                <div className="flex h-12 items-center justify-between px-4 pb-1">
                  <div className="flex items-center gap-2 text-[#bdbab2]">
                    <button type="button" onClick={async () => { const selected = await openDialog({ directory: true, recursive: true, multiple: false, title: 'Add project context folder' }); if (typeof selected === 'string') useAppStore.getState().setWorkspaceDir(selected) }} className="rounded-md p-1.5 hover:bg-[#30302c]" title="Add context folder"><Plus size={18}/></button>
                    <button type="button" onClick={() => setEditingInstructions(true)} className="rounded-md p-1.5 hover:bg-[#30302c]" title="Project instructions"><Folder size={16}/></button>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[12px] font-semibold text-[#dedbd4]">JCode</span>
                    <select aria-label="Project coding swarm mode" value={activeProject.swarmMode ?? 'automatic'} onChange={(event) => updateProject(activeProject.id, { swarmMode: event.target.value as 'automatic' | 'swarm' })} className="max-w-[150px] rounded-md border border-[#454540] bg-[#292926] px-2 py-1 text-[11px] text-[#d8d5ce]" title="JCode built-in swarm mode"><option value="automatic">Swarm: Automatic</option><option value="swarm">Swarm: Request workers</option></select>
                    <button type="button" disabled={!prompt.trim()} onClick={async () => { const goal = prompt.trim(); await startProjectRun({ projectId: activeProject.id, name: activeProject.name, goal, workspaceDir: activeProject.path || useAppStore.getState().workspaceDir || undefined, swarmMode: activeProject.swarmMode ?? 'automatic' }); setPrompt('') }} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#5b5148] px-2.5 text-[11px] text-[#e9e7e2] hover:bg-[#30302c] disabled:opacity-40" title="Keep working until acceptance criteria are verified"><PlayCircle size={14}/>Run until done</button>
                    <button type="submit" disabled={!prompt.trim()} className="grid h-8 w-8 place-items-center rounded-lg bg-[#2e2e2a] text-[#e9e7e2] hover:bg-[#41413b] disabled:opacity-40" title="Start project chat"><Send size={15}/></button>
                  </div>
                </div>
              </form>
              <div className="mt-3 flex items-center gap-2 px-4 text-[12px] text-[#8f8d85]">
                <Folder size={14}/><span className="max-w-[420px] truncate">{activeProject.path || activeProject.name}</span><ChevronDown size={13}/>
              </div>

              <div className="mt-8 flex items-center justify-between">
                <h2 className="text-[13px] font-medium text-[#aaa79f]">Recents</h2>
              </div>
              <div className="mt-2 divide-y divide-[#2c2c29]">
                {projectSessions.length ? projectSessions.slice(0, recentLimit).map((session) => {
                  const lastUser = (messages[session.id] || []).filter((message) => message.info.role === 'user').slice(-1)[0]
                  const summary = lastUser?.parts.filter((part) => part.type === 'text').map((part) => 'text' in part ? part.text : '').join(' ').trim()
                  return <div key={session.id} className="group relative flex items-center gap-1 hover:bg-surface-hover" ref={chatMenu === session.id ? chatMenuRef : undefined}>
                    {renamingChat === session.id ? <form className="flex min-w-0 flex-1 items-center gap-2 py-2" onSubmit={(event) => { event.preventDefault(); if (chatTitle.trim()) updateSessionTitle(session.id, chatTitle.trim()); setRenamingChat(null) }}>
                      <input autoFocus aria-label="Rename chat" value={chatTitle} onChange={(event) => setChatTitle(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setRenamingChat(null) }} className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1 text-text"/>
                      <button type="submit" className="rounded px-2 py-1 text-xs text-text">Save</button>
                      <button type="button" onClick={() => setRenamingChat(null)} className="rounded px-2 py-1 text-xs text-text-secondary">Cancel</button>
                    </form> : <button onClick={() => onOpenSession(session.id)} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left">
                    <MessageSquare size={15} className="shrink-0 text-[#89877f]"/>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-[#e1dfd9]">{session.title || 'New chat'}</span>
                      {summary && <span className="mt-1 block truncate text-[11px] text-[#89877f]">{summary}</span>}
                    </span>
                    <span className="shrink-0 text-[11px] text-[#89877f]">{new Date(session.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                  </button>}
                    <button type="button" aria-label={'Chat options: ' + (session.title || 'New chat')} aria-expanded={chatMenu === session.id} onClick={() => setChatMenu(chatMenu === session.id ? null : session.id)} className="shrink-0 rounded-md p-2 text-text-secondary hover:bg-surface-secondary hover:text-text"><MoreHorizontal size={16}/></button>
                    {chatMenu === session.id && <div className="absolute right-0 top-full z-30 min-w-[160px] rounded-lg border border-border bg-surface p-1 text-text shadow-xl">
                      <button type="button" onClick={() => { setChatTitle(session.title || ''); setRenamingChat(session.id); setChatMenu(null) }} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-xs hover:bg-surface-hover"><Pencil size={14}/>Rename</button>
                      <button type="button" disabled={!!streaming[session.id]?.isStreaming} onClick={() => { if (useAppStore.getState().streamingMessage[session.id]?.isStreaming) return; setChatMenu(null); if (window.confirm('Permanently delete this chat and its messages? Project files will not be deleted.')) deleteSession(session.id) }} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-xs text-red-500 hover:bg-surface-hover disabled:opacity-40"><Trash2 size={14}/>Delete chat</button>
                    </div>}
                  </div>
                }) : <div className="py-5 text-[12px] text-[#89877f]">Your recent chats in this project will appear here.</div>}
                {projectSessions.length > recentLimit && <button type="button" onClick={() => setRecentLimit((limit) => limit + 20)} className="w-full py-3 text-left text-xs text-text-secondary hover:text-text">Show older chats</button>}
              </div>
            </div>
          </div>
        </div>
      </section>

      <aside className="hidden w-[352px] shrink-0 overflow-y-auto border-l border-[#33332f] bg-[#1c1c1a] lg:block">
        <SwarmActivityPanel tasks={projectTasks.filter((task) => task.runUntilComplete)} />
        <div className="border-b border-[#33332f] px-5 py-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-[#e9e7e2]">Instructions</h2>
            <button onClick={() => setEditingInstructions((v) => !v)} className="rounded-md p-1.5 text-[#b8b5ae] hover:bg-[#2d2d29]" title="Edit instructions"><Pencil size={14}/></button>
          </div>
          {editingInstructions ? <div className="mt-3">
            <select value={selectedInstructionFile} onChange={(event) => { const name = event.target.value; setSelectedInstructionFile(name); setInstructions(instructionFiles.find((file) => file.name === name)?.content || '') }} className="mb-2 w-full rounded-lg border border-[#3b3b36] bg-[#242422] px-2.5 py-2 text-[12px] text-[#e9e7e2]">
              {instructionFiles.map((file) => <option key={file.name} value={file.name}>{file.name}</option>)}
              {!instructionFiles.some((file) => file.name === selectedInstructionFile) && <option value={selectedInstructionFile}>{selectedInstructionFile} (new file)</option>}
            </select>
            <textarea autoFocus value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Add instructions to tailor JCode's responses." className="min-h-[100px] w-full resize-y rounded-lg border border-[#3b3b36] bg-[#242422] p-3 text-[12px] leading-5 text-[#e9e7e2] outline-none focus:border-[#686860]"/>
            <div className="mt-2 flex justify-end gap-2"><button onClick={() => { setInstructions(instructionFiles.find((file) => file.name === selectedInstructionFile)?.content || project.instructions || ''); setEditingInstructions(false) }} className="rounded-md px-2 py-1 text-[11px] text-[#b8b5ae]">Cancel</button><button onClick={async () => { try { const value = instructions.trim(); if (activeProject.path) { await saveProjectInstructionFile(activeProject.path, value, selectedInstructionFile); setInstructionFiles(await readProjectInstructionFiles(activeProject.path)) } updateProject(activeProject.id, { instructions: value }); setEditingInstructions(false) } catch (error) { console.error('[Orbito] Could not save project instructions:', error); window.alert(`Could not save project instruction file: ${error instanceof Error ? error.message : String(error)}`) } }} className="rounded-md bg-[#393934] px-3 py-1 text-[11px] text-white">Save</button></div>
          </div> : <button onClick={() => { const activeFile = instructionFiles.find((file) => file.name === selectedInstructionFile) || instructionFiles[0]; setInstructions(activeFile?.content || activeProject.instructions || ''); setEditingInstructions(true) }} className="mt-2 block w-full truncate text-left text-[12px] leading-[1.55] text-[#a9a69e] hover:text-[#e9e7e2]" title="Edit project instructions">
            {(() => { const activeFile = instructionFiles.find((file) => file.name === selectedInstructionFile) || instructionFiles[0]; const text = activeFile?.content || activeProject.instructions?.trim() || ''; if (!text) return "Add instructions to tailor JCode's responses."; const firstLine = text.split(/\\r?\\n/).map((line) => line.trim()).find(Boolean) || ''; return firstLine.length > 120 ? firstLine.slice(0, 117) + '…' : firstLine })()}
          </button>}
        </div>

        <div className="border-b border-[#33332f] px-5 py-4">
          <div className="flex items-center justify-between"><h2 className="text-[13px] font-semibold text-[#e9e7e2]">Memory</h2><span className="inline-flex items-center gap-1 rounded-full border border-[#3b3b36] px-2 py-1 text-[10px] text-[#aaa79f]"><LockKeyhole size={10}/> Only you</span></div>
          <p className="mt-2 text-[12px] leading-5 text-[#a9a69e]">JCode manages persistent memory for its sessions. Use <span className="text-[#d7b39f]">/memory</span> in chat to inspect or change memory behavior.</p>
        </div>

        <div className="border-b border-[#33332f] px-5 py-4">
          <div className="flex items-center justify-between"><h2 className="text-[13px] font-semibold text-[#e9e7e2]">Context</h2><button onClick={async () => { const selected = await openDialog({ directory: true, recursive: true, multiple: false, title: 'Add project context folder' }); if (typeof selected === 'string') useAppStore.getState().setWorkspaceDir(selected) }} className="rounded-md p-1 text-[#b8b5ae] hover:bg-[#2d2d29]" title="Add context folder"><Plus size={15}/></button></div>
          <div className="mt-3 flex items-center gap-2 text-[12px] text-[#c7c4bc]"><Folder size={14} className="shrink-0 text-[#96938b]"/><span className="truncate">{project.path || 'No context folder selected'}</span></div>
        </div>

        <div className="px-5 py-4">
          <div className="flex items-center justify-between"><h2 className="text-[13px] font-semibold text-[#e9e7e2]">Scheduled</h2><button onClick={onOpenScheduled} className="rounded-md p-1 text-[#b8b5ae] hover:bg-[#2d2d29]" title="Manage scheduled tasks"><Plus size={15}/></button></div>
          {projectTasks.filter((task) => task.runUntilComplete).slice(0, 5).map((task) => <div key={task.id} className="mt-3 rounded-lg border border-[#33332f] p-3 text-[12px]"><div className="flex items-center gap-2"><span className="min-w-0 flex-1"><span className="block truncate text-[#e9e7e2]">{task.name}</span><span className="block text-[11px] text-[#96938b]">{task.lastStatus === 'running' ? 'Working' : task.lastStatus === 'pending' ? 'Queued to continue' : task.lastStatus === 'completed' ? 'Completed' : task.lastStatus === 'waiting_for_approval' ? 'Needs your input' : task.lastStatus} · {task.continuationAttempts || 0} cycles</span></span>{task.lastStatus !== 'completed' && task.lastStatus !== 'waiting_for_approval' && <button onClick={() => void toggleTask(task.id)} className="shrink-0 rounded-md border border-[#454540] px-2 py-1 text-[10px] text-[#d8d5ce] hover:bg-[#30302c]">{task.enabled ? 'Pause' : 'Resume'}</button>}</div>{task.lastProgress && <span className="mt-1 block text-[10px] text-[#89877f]">{task.lastProgress}</span>}{task.pendingToolApproval && <div className="mt-2 flex items-center gap-2"><span className="min-w-0 flex-1 text-[10px] text-[#d8d5ce]">JCode requests permission: {task.pendingToolApproval.toolName}</span><button onClick={() => void approveProjectRunTool(task.id, false)} className="rounded-md border border-[#454540] px-2 py-1 text-[10px] text-[#d8d5ce]">Deny</button><button onClick={() => void approveProjectRunTool(task.id, true)} className="rounded-md bg-[#393934] px-2 py-1 text-[10px] text-white">Approve</button></div>}{task.reviewRequired && <button className="mt-2 rounded border border-border p-1" onClick={()=>window.dispatchEvent(new Event('orbito:operations'))}>Review result</button>}{task.lastStatus === 'waiting_for_approval' && !task.pendingToolApproval && <div className="mt-2 flex gap-2"><input value={projectRunResponse} onChange={(event) => setProjectRunResponse(event.target.value)} placeholder="Answer the agent's question..." className="min-w-0 flex-1 rounded-md border border-[#454540] bg-[#242422] px-2 py-1.5 text-[11px] text-[#e9e7e2]"/><button disabled={!projectRunResponse.trim()} onClick={() => { void respondToProjectRun(task.id, projectRunResponse); setProjectRunResponse('') }} className="rounded-md bg-[#393934] px-2 py-1.5 text-[10px] text-white disabled:opacity-40">Send</button></div>}</div>)}
          {projectTasks.length ? projectTasks.filter((task) => !task.runUntilComplete).slice(0, 5).map((task) => <button key={task.id} onClick={onOpenScheduled} className="mt-3 flex w-full items-start gap-2 text-left"><Clock3 size={13} className="mt-0.5 shrink-0 text-[#96938b]"/><span className="min-w-0 flex-1"><span className="block truncate text-[12px] text-[#e9e7e2]">{task.name}</span><span className="block text-[11px] text-[#96938b]">{task.enabled ? 'Active' : 'Paused'}</span></span></button>) : <p className="mt-2 text-[12px] leading-5 text-[#89877f]">No scheduled tasks linked to this project.</p>}
        </div>
      </aside>
    </div>
  )
}
