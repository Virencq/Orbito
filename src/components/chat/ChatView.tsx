import { acquireWorkspace } from '../../utils/workspaceLease'
import { readTarget } from '../../utils/toolPath'
import { projectContext, protect } from "../../utils/projectOperations"
import { hasActiveNativeWorkers, useNativeRosters, workerPart } from '../../utils/swarmRoster'
import { useState, useCallback, useRef, useEffect } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { useAppStore, useAgentStore, useWebSearchStore, usePetStore } from '../../stores'
import { useSkillStore } from '../../stores/skillStore'
import { useMCPStore } from '../../stores/mcpStore'
import { parseMcpImport } from '../../utils/parseMcpImport'
import { useFilePreviewStore } from '../../stores/filePreviewStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { invoke } from '@tauri-apps/api/core'
import { recordPerformance, startPerformanceTimer, elapsedPerformanceMs } from '../../utils/performanceDiagnostics'
import type { ImageAttachment } from './ChatInput'
import { Paperclip, ShieldAlert, Sparkles, ArrowUp, FolderKanban, ChevronDown, Asterisk } from 'lucide-react'
import { saveEditedTurn, saveMessage } from '../../utils/database'
import { withRestoredChatHistory } from '../../utils/chatContinuity'
import { MessageList } from './MessageList'
import { ChatInput } from './ChatInput'
import { FilePreviewPanel } from '../preview'
import * as JCode from '../../utils/jcodeClient'
import {
  getVoiceConversation,
  setVoiceConversation,
  speakVoiceConversationResponse,
} from '../../utils/voiceConversation'
import type { KiloMessage } from '../../types'
import { motion, AnimatePresence } from 'framer-motion'
import { assembleAgentSystemPrompt, createAgentProfile } from '../../utils/agentPrompt'
import { buildWorkspacePromptContext } from '../../utils/workspacePromptContext'
import { readProjectInstructionFiles } from '../../utils/projectInstructionFiles'
import {
  assembleAgentRuntimePrompt,
  buildAgentRuntimeSnapshot,
  formatAgentSkillsBlock,
  resolveAgentSkillNames,
} from '../../utils/agentRuntime'

type Approval = { requestId: string; toolName: string; args: unknown; reason?: string; piSessionId: string }
const useApprovals = create<Record<string, Approval | null>>(() => ({}))

const EMPTY_MESSAGES: never[] = []
// A turn outlives ChatView when switching between Code and Cowork.
const turns = new Map<string, { controller: AbortController; cancelled: boolean; editing: boolean; saving: boolean }>()

export function ChatView({ embedded = false, workspaceMode = 'cowork', initialPrompt, onInitialPromptHandled, onOpenProjects }: { embedded?: boolean; workspaceMode?: 'cowork' | 'code'; initialPrompt?: { id: string; text: string } | null; onInitialPromptHandled?: (id: string) => void; onOpenProjects?: () => void }) {
  const { t } = useTranslation()
  const {
    activeSessionId: coworkActiveSessionId,
    codeActiveSessionId,
    setCodeActiveSessionId,
    markCodeSession,
    sessions,
    codeWorkspaceDir,
    startStreaming,
    appendStreamingDelta,
    finishStreaming,
    deleteMessage,
    deleteMessagesFrom,
    commitStreamingMessage,
    addMessage,
    updateSessionTitle,
  } = useAppStore(useShallow((s) => ({
    activeSessionId: s.activeSessionId,
    codeActiveSessionId: s.codeActiveSessionId,
    setCodeActiveSessionId: s.setCodeActiveSessionId,
    markCodeSession: s.markCodeSession,
    sessions: s.sessions,
    codeWorkspaceDir: s.codeWorkspaceDir,
    startStreaming: s.startStreaming,
    appendStreamingDelta: s.appendStreamingDelta,
    finishStreaming: s.finishStreaming,
    deleteMessage: s.deleteMessage,
    deleteMessagesFrom: s.deleteMessagesFrom,
    commitStreamingMessage: s.commitStreamingMessage,
    addMessage: s.addMessage,
    updateSessionTitle: s.updateSessionTitle,
  })))
  const activeSessionId = workspaceMode === 'code' ? codeActiveSessionId : coworkActiveSessionId
  const activeProject = useWorkspaceStore((state) => workspaceMode === 'code'
    ? state.codeProjects.find((project) => project.id === state.activeCodeProjectId)
    // In Cowork, a folder is shown as the chat's project only when the chat is
    // explicitly linked to that project. A leftover global workspaceDir must
    // not make an unrelated/new chat appear to belong to a project.
    : activeSessionId
      ? state.projects.find((project) => project.sessionId === activeSessionId || project.sessionIds?.includes(activeSessionId))
      : undefined)
  // The directory is scoped to the chat's explicit project association.
  // A global New chat must never inherit the last selected project folder.
  const workspaceDir = workspaceMode === 'code'
    ? (activeProject?.path ?? codeWorkspaceDir)
    : (activeProject?.path ?? null)
  const setModeActiveSession = useCallback((id: string | null) => {
    if (workspaceMode === 'code') { setCodeActiveSessionId(id); if (id) markCodeSession(id) }
    else useAppStore.getState().setActiveSession(id)
  }, [workspaceMode, setCodeActiveSessionId, markCodeSession])
  const createModeSession = useCallback(() => {
    if (workspaceMode === 'code') return useAppStore.getState().createCodeSession()
    return useAppStore.getState().createSession()
  }, [workspaceMode])
  const composerKey = workspaceMode + '/' + (activeSessionId ?? 'new')
  const error = useAppStore((s) => s.chatErrors[activeSessionId ?? composerKey])
  const setError = (value: string | null) => useAppStore.getState().setChatError(activeSessionId ?? composerKey, value)
  useEffect(() => {
    setContextStatus(null)
  }, [activeSessionId])
  const [contextStatus, setContextStatus] = useState<JCode.ContextStatus | null>(null)
  useEffect(() => {
    if (!activeSessionId || !activeProject?.path || isReadOnly(activeSessionId)) return
    const sid = activeSessionId
    const path = activeProject.path
    const timer = window.setTimeout(() => {
      if (!turns.has(sid)) JCode.prepareProjectSession(sid, path)
    }, 150)
    return () => {
      window.clearTimeout(timer)
      JCode.releasePreparedSession(sid)
    }

    function isReadOnly(id: string) {
      const session = useAppStore.getState().sessions.find((item) => item.id === id)
      return !session || session.readOnly || !!session.piId
    }
  }, [activeSessionId, activeProject?.path])
  const handledInitialPromptRef = useRef<string | null>(null)
  const [isDragOver, setIsDragOver] = useState(false)
  const [dragTargetZone, setDragTargetZone] = useState<'message' | 'input'>('message')
  const [showPermissionPopup, setShowPermissionPopup] = useState(false)
  const pendingApproval = useApprovals((state) => activeSessionId ? state[activeSessionId] : undefined)
  const setPendingApproval = (approval: Approval | null) => {
    if (activeSessionId) useApprovals.setState({ [activeSessionId]: approval })
  }
  const containerRef = useRef<HTMLDivElement>(null)
  const streamUnsubsRef = useRef(new Map<string, () => void>())
  const sentContextByPidRef = useRef(new Map<string, string>())
  // Coalesce high-frequency ACP text deltas into short UI batches. Tool and
  // reasoning events flush first so visible event order remains deterministic.
  const pendingTextDeltasRef = useRef(new Map<string, Map<string, string>>())
  const needsParagraphBreakRef = useRef(new Set<string>())
  const streamFlushTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // Timing belongs to the accepted turn, not the currently visible chat.
  const promptTimingsRef = useRef(new Map<string, { startedAt: number; mode: string; firstOutput: boolean; firstVisible: boolean }>())
  const flushPendingText = useCallback((sid: string) => {
    const timer = streamFlushTimersRef.current.get(sid)
    if (timer !== undefined) clearTimeout(timer)
    streamFlushTimersRef.current.delete(sid)

    const pending = pendingTextDeltasRef.current.get(sid)
    if (!pending) return
    pendingTextDeltasRef.current.delete(sid)

    const store = useAppStore.getState()
    if (!store.streamingMessage[sid]) return
    const timing = promptTimingsRef.current.get(sid)
    if (timing && !timing.firstVisible) {
      timing.firstVisible = true
      recordPerformance('prompt.first-visible-text-commit', {
        timeToFirstVisibleTextMs: elapsedPerformanceMs(timing.startedAt), mode: timing.mode,
      })
    }
    for (const [partId, delta] of pending) {
      store.appendStreamingDelta(sid, partId, delta)
    }
  }, [])
  const queueTextDelta = useCallback((sid: string, partId: string, delta: string, immediate = false) => {
    let pending = pendingTextDeltasRef.current.get(sid)
    if (!pending) {
      pending = new Map<string, string>()
      pendingTextDeltasRef.current.set(sid, pending)
    }
    pending.set(partId, (pending.get(partId) || '') + delta)

    if (immediate) {
      flushPendingText(sid)
      return
    }
    if (!streamFlushTimersRef.current.has(sid)) {
      streamFlushTimersRef.current.set(sid, setTimeout(() => flushPendingText(sid), 16))
    }
  }, [flushPendingText])

  const subscribeStream = useCallback(async (jcodeSessionId: string, sid: string) => {
    streamUnsubsRef.current.get(jcodeSessionId)?.()
    needsParagraphBreakRef.current.delete(sid)
    const markPostToolBreak = () => {
      const current = useAppStore.getState().streamingMessage[sid]
      if (current?.parts.some((part) => part.type === 'text' && part.text.length > 0)) {
        needsParagraphBreakRef.current.add(sid)
      }
    }
    const messageId = useAppStore.getState().streamingMessage[sid]?.messageID
    const unsubscribe = await JCode.subscribeStream(jcodeSessionId, {
      onUsage: used => {
        if (messageId && used >= 0) useAppStore.getState().updateContextUsed(sid, messageId, used)
      },
      onText: (partPid, delta) => {
        if (!delta) return
        const sm = useAppStore.getState().streamingMessage[sid]
        if (!sm) return
        let text = delta
        if (needsParagraphBreakRef.current.delete(sid)) {
          const existing = sm.parts.find((part) => part.id === partPid)
          if (existing?.type === 'text' && existing.text && !/\n[ \t]*\n$/.test(existing.text)) {
            const trailingNewline = existing.text.endsWith('\n')
            const leadingNewline = text.startsWith('\n')
            if (/^\n[ \t]*\n/.test(text) || (trailingNewline && leadingNewline)) {
              // Already separated by a blank line.
            } else if (trailingNewline || leadingNewline) {
              text = '\n' + text
            } else {
              text = '\n\n' + text.replace(/^[ \t]+/, '')
            }
          }
        }
        const timing = promptTimingsRef.current.get(sid)
        if (timing && !timing.firstOutput) {
          timing.firstOutput = true
          recordPerformance('prompt.first-text-chunk', { timeToFirstOutputMs: elapsedPerformanceMs(timing.startedAt), mode: timing.mode })
        }
        {
          const isFirstChunk = !timing?.firstVisible
          // First output bypasses timer allocation; subsequent chunks are batched.
          queueTextDelta(sid, partPid, text, isFirstChunk)
        }
      },
      onThinking: (delta) => {
        flushPendingText(sid)
        const sm = useAppStore.getState().streamingMessage[sid]
        if (!sm) return
        // Keep one reasoning part for the whole assistant turn. Creating a new
        // timestamp ID after every tool/text transition produced duplicate cards.
        const reasoningId = `jcode-reasoning-${sm.messageID}`
        const existing = sm.parts.find((part) => part.id === reasoningId)
        if (existing) {
          useAppStore.getState().appendStreamingDelta(sid, reasoningId, delta)
        } else {
          useAppStore.getState().updateStreamingPart(sid, reasoningId, {
            id: reasoningId, type: 'reasoning', text: delta,
            sessionID: sid, messageID: sm.messageID,
          } as any)
        }
      },
      onToolCall: (id, name, args, status, targetPath) => {
        flushPendingText(sid)
        if (import.meta.env.DEV) console.log('[Orbito] Tool call:', name, id)
        usePetStore.getState().onWorking()
        const sm = useAppStore.getState().streamingMessage[sid]
        if (!sm) return
        markPostToolBreak()
        useAppStore.getState().updateStreamingPart(sid, id, {
          id, type: 'tool', name, args, targetPath, callID: id,
          tool: name, state: { status: status === 'pending' ? 'pending' : 'running' },
          sessionID: sid, messageID: sm.messageID,
        } as any)
      },
      onToolResult: (id, name, result) => {
        flushPendingText(sid)
        const sm = useAppStore.getState().streamingMessage[sid]
        if (!sm) return
        markPostToolBreak()
        const previous = sm.parts.find((part) => part.type === 'tool' && part.id === id)
        const update = result as { locations?: unknown; status?: string; content?: Array<{ text?: string; content?: { text?: string } }>; rawOutput?: { output?: string; error?: unknown } | unknown; rawInput?: unknown; title?: string }
        const progress = Array.isArray(update?.content)
          ? update.content.map((item) => item?.content?.text || item?.text || '').filter(Boolean).join('\n')
          : undefined
        const rawOutput = update.rawOutput as { output?: unknown; error?: unknown } | undefined
        const rawError = typeof rawOutput?.error === 'string' ? rawOutput.error : rawOutput?.error ? JSON.stringify(rawOutput.error) : undefined
        const state = update?.status === 'failed' || update?.status === 'cancelled' || rawError
          ? { status: 'error', error: rawError || progress || update.status || 'Tool failed' }
          : update?.status === 'completed'
            ? { status: 'completed', output: progress || JSON.stringify(update.rawOutput ?? '') }
            : update?.status === 'pending'
              ? { status: 'pending' }
              : update?.status === 'in_progress'
                ? { status: 'running' }
                : previous?.type === 'tool' ? previous.state : { status: 'running' }
        useAppStore.getState().updateStreamingPart(sid, id, {
          ...(previous?.type === 'tool' ? previous : {}),
          id, type: 'tool', name: update.title || (previous?.type === 'tool' ? previous.name : name),
          tool: previous?.type === 'tool' && previous.tool !== 'tool' ? previous.tool : update.title || name, callID: id,
          targetPath: readTarget(update.rawInput, update.locations) ??
            (previous?.type === 'tool' ? previous.targetPath ?? readTarget(previous.args) : undefined),
          args: update.rawInput ?? (previous?.type === 'tool' ? previous.args : undefined),
          state, result: progress || (previous?.type === 'tool' ? previous.result : undefined),
          sessionID: sid, messageID: sm.messageID,
        } as any)
      },
      onSubagent: (update) => {
        const sm = useAppStore.getState().streamingMessage[sid]
        if (!sm) return
        const part = workerPart(jcodeSessionId, sid, sm.messageID, update)
        useAppStore.getState().updateStreamingPart(sid, part.id, part)
      },
      onNotice: (notice) => {
        flushPendingText(sid)
        const sm = useAppStore.getState().streamingMessage[sid]
        if (!sm) return
        // ACP notices are runtime activity, not assistant answer text.
        const title = notice.title
        const description = notice.description || ''
        const lastNotice = sm.parts.filter((part) => part.type === 'tool' && part.tool === 'jcode_notice').slice(-1)[0]
        if (lastNotice?.type === 'tool' && lastNotice.name === title && lastNotice.result === description) return
        const id = 'jcode-notice-' + Math.random().toString(36).slice(2)
        useAppStore.getState().updateStreamingPart(sid, id, {
          id, type: 'tool', name: title, tool: 'jcode_notice', callID: id,
          args: { severity: notice.severity }, result: description,
          state: { status: 'completed', output: description },
          sessionID: sid, messageID: sm.messageID,
        })
      },
      onToolApproval: (request) => {
        flushPendingText(sid)
        useApprovals.setState({ [sid]: { ...request, piSessionId: jcodeSessionId } })
      },
      onStatus: (status) => {
        if (status.type === 'compacting' || status.type === 'compacted') {
          setContextStatus(status)
        }
      },
    })
    streamUnsubsRef.current.set(jcodeSessionId, unsubscribe)
  }, [flushPendingText, queueTextDelta])

  // Do not leave delayed stream updates or event listeners behind when this chat view unmounts.
  useEffect(() => () => {
    for (const sid of pendingTextDeltasRef.current.keys()) flushPendingText(sid)
    for (const unsubscribe of streamUnsubsRef.current.values()) unsubscribe()
    streamUnsubsRef.current.clear()
    needsParagraphBreakRef.current.clear()
  }, [flushPendingText])

  const session = sessions.find((s) => s.id === activeSessionId)
  // Subscribe only to the visible conversation. Subscribing to the entire map made
  // this view rerender whenever any background/other session loaded its history.
  const messages = useAppStore((state) =>
    activeSessionId ? state.sessionMessages[activeSessionId] || EMPTY_MESSAGES : EMPTY_MESSAGES,
  )
  const isEmpty = messages.length === 0
  const loadingHistory = useAppStore((s) => !!activeSessionId && !s.sessionMessages[activeSessionId])
  const isReadOnlySession = !!session?.readOnly

  const canSubmit = useCallback(() => {
    const store = useAppStore.getState()
    const id = workspaceMode === 'code' ? store.codeActiveSessionId : store.activeSessionId
    const root = store.sessions.find(item => item.id === id)?.piId
    return id === activeSessionId && (!id || (!turns.has(id) && !store.streamingMessage[id] &&
      !hasActiveNativeWorkers(root ? useNativeRosters.getState()[root] : undefined)))
  }, [workspaceMode, activeSessionId])

  const handleSubmit = useCallback(
    async (content: string, images?: ImageAttachment[], editId?: string) => {
      const submitStartedAt = startPerformanceTimer()
      let sid = workspaceMode === 'code' ? useAppStore.getState().codeActiveSessionId : useAppStore.getState().activeSessionId
      // Ignore late callbacks from an exiting project or asynchronous file picker.
      if (sid !== activeSessionId) return
      if ((!content || !content.trim()) && (!images || images.length === 0)) return
      if (!sid) {
        sid = createModeSession()
      }
      const sessionId = sid
      const store = useAppStore.getState()
      if (turns.has(sid) || store.streamingMessage[sid]) return
      const setError = (value: string | null) => store.setChatError(sessionId, value)
      const root = store.sessions.find(item => item.id === sid)?.piId
      if (hasActiveNativeWorkers(root ? useNativeRosters.getState()[root] : undefined)) {
        setError('Native workers are still active. Wait for their reports or press Stop.')
        return
      }
      setError(null)
      setContextStatus(null)

      if (isReadOnlySession) {
        setError(t('chat.session.readOnlyHint'))
        return
      }

      if (editId && !store.sessionMessages[sid]?.some((message) => message.info.id === editId)) {
        setError('The original prompt is no longer available. Reopen the conversation before retrying.')
        return
      }
      const turn = { controller: new AbortController(), cancelled: false, editing: !!editId, saving: false }
      turns.set(sid, turn)
      promptTimingsRef.current.set(sid, { startedAt: submitStartedAt, mode: workspaceMode, firstOutput: false, firstVisible: false })
      recordPerformance('prompt.submit.begin', { mode: workspaceMode, hasImages: Boolean(images?.length), textLength: content.length })
      const pendingMessageId = 'pending-' + crypto.randomUUID()
      const current = () => !turn.cancelled && useAppStore.getState().streamingMessage[sessionId]?.messageID === pendingMessageId
      let subscribed: string | undefined
      let releaseWorkspace: (() => void) | undefined
      let checkpointTimer: ReturnType<typeof setInterval> | undefined
      let releaseUnconsumedSession: (() => void) | undefined
      try {
        const uid = crypto.randomUUID()
        const userMessage: KiloMessage = {
          info: { id: uid, sessionID: sid, role: 'user', time: { created: Date.now() } },
          parts: [{ id: uid + '-0', type: 'text', text: content, sessionID: sid, messageID: uid }],
        }
        startStreaming(sid, pendingMessageId, editId ? { originalId: editId, replacement: userMessage } : undefined)
        const trimmed = content.trim()
        const isLocalCommand = !images?.length && (
          /^\/run\s+[\s\S]+$/i.test(trimmed) ||
          /^\/workflow\s+.+?\s*\|\s*[\s\S]+$/i.test(trimmed) ||
          Boolean(parseMcpImport(content)) ||
          /^(?:jcode\s+(?:version|--version|-v)|\/jcode\s+version)$/i.test(trimmed)
        )

        // Start independent I/O immediately so SQLite persistence, history load,
        // global instruction warm, and ACP startup overlap instead of chaining.
        let pid = useAppStore.getState().sessions.find(s => s.id === sid)?.piId ?? null
        let freshRuntime = !pid
        let jcodeSessionPromise: Promise<Awaited<ReturnType<typeof JCode.createSession>> | null> | null = null
        let jcodeSessionConsumed = false
        if (!isLocalCommand) {
          void JCode.readGlobalInstructions().catch(() => {})
          if (pid && (editId || JCode.isSessionMcpStale(pid))) {
            const previous = pid
            pid = null
            freshRuntime = true
            useAppStore.getState().setSessionPiId(sid, undefined)
            void JCode.deleteSession(previous).catch(() => {})
          }
          if (!pid) {
            const createSessionStartedAt = startPerformanceTimer()
            recordPerformance('prompt.jcode-session-create.begin', { mode: workspaceMode })
            jcodeSessionPromise = JCode.takeProjectSession(sid, workspaceDir ?? undefined)
              .then((ks) => {
                recordPerformance('prompt.jcode-session-create.complete', {
                  durationMs: elapsedPerformanceMs(createSessionStartedAt),
                  submitToSessionReadyMs: elapsedPerformanceMs(submitStartedAt),
                })
                return ks
              })
              .catch(() => {
                recordPerformance('prompt.jcode-session-create.failed', { durationMs: elapsedPerformanceMs(createSessionStartedAt), failed: true })
                return null
              })
          }
        }
        releaseUnconsumedSession = () => {
          if (jcodeSessionPromise && !jcodeSessionConsumed) {
            jcodeSessionConsumed = true
            const pending = jcodeSessionPromise
            void pending.then((ks) => { if (ks) void JCode.deleteSession(ks.id).catch(() => {}) }).catch(() => {})
          }
        }

        const saveStartedAt = startPerformanceTimer()
        const savePromise = editId
          ? Promise.resolve(true)
          : addMessage(sid, userMessage).then((ok) => {
              recordPerformance('prompt.user-message-save.complete', { durationMs: elapsedPerformanceMs(saveStartedAt), saved: ok, mode: workspaceMode })
              return ok
            })
        const historyStartedAt = startPerformanceTimer()
        const historyPromise = useAppStore.getState().loadMessages(sid).then(() => {
          recordPerformance('prompt.history-ready', { durationMs: elapsedPerformanceMs(historyStartedAt), mode: workspaceMode })
        })
        const [saved] = await Promise.all([savePromise, historyPromise])
        if (!saved) {
          releaseUnconsumedSession()
          setError('Your prompt could not be saved. It has been kept on screen; retry after checking local storage.')
          return
        }
        if (!current()) { releaseUnconsumedSession(); return }
        if (useAppStore.getState().chatErrors[sid]?.startsWith('Could not load chat history')) {
          releaseUnconsumedSession()
          return
        }
        // Only checkpoint after the user prompt is durable. Edits keep their
        // original branch intact until the native replacement transaction.
        if (!editId) {
          let lastParts: unknown
          let lastContext: number | undefined
          let writing = false
          checkpointTimer = setInterval(() => {
            const live = useAppStore.getState().streamingMessage[sessionId]
            if (writing || live?.messageID !== pendingMessageId || !live.info ||
                (!live.parts.length && live.contextUsed === undefined) ||
                (live.parts === lastParts && live.contextUsed === lastContext)) return
            writing = true
            const parts = live.parts
            const context = live.contextUsed
            void saveMessage(pendingMessageId, sessionId, 'assistant', parts, {
              ...live.info, turnStatus: 'interrupted', turnError: 'Recovered partial response. Review tool actions before resuming.',
              contextUsed: context,
            }).then(() => { lastParts = parts; lastContext = context }, () => {
              setError('Could not save an active-turn checkpoint. Copy important output before closing.')
            }).finally(() => { writing = false })
          }, 2000)
        }
        const savedHistory = useAppStore.getState().sessionMessages[sid] ?? []
        const priorHistory = editId
          ? savedHistory.slice(0, savedHistory.findIndex((message) => message.info.id === editId))
          : savedHistory.filter((message) => message.info.id !== uid)

        const complete = async (answer: KiloMessage) => {
          if (!current()) return
          if (!editId) {
            const saveStartedAt = startPerformanceTimer()
            const saved = await commitStreamingMessage(sessionId, answer)
            recordPerformance('prompt.assistant-message-save.complete', { durationMs: elapsedPerformanceMs(saveStartedAt), saved, mode: workspaceMode })
            if (!saved) throw new Error('The answer is on screen but could not be saved to chat history. Copy it before closing this chat.')
            return
          }
          const before = useAppStore.getState().sessionMessages[sessionId] ?? []
          const index = before.findIndex((message) => message.info.id === editId)
          if (index < 0) throw new Error('Original prompt no longer available.')
          turn.saving = true
          await saveEditedTurn(sessionId, before.slice(index), userMessage, answer)
          useAppStore.setState((state) => {
            if (!state.sessionMessages[sessionId]) return state
            const streamingMessage = { ...state.streamingMessage }
            delete streamingMessage[sessionId]
            return { streamingMessage, sessionMessages: { ...state.sessionMessages, [sessionId]: [...before.slice(0, index), userMessage, answer] } }
          })
        }

        const currentSession = useAppStore.getState().sessions.find((item) => item.id === sid)
        if (currentSession?.title === 'New Chat') {
          updateSessionTitle(sid, content.slice(0, 40) + (content.length > 40 ? '...' : ''))
        }

        // Explicit project-chat execution uses the existing persistent runner, not a
        // second swarm engine. Never silently convert ordinary questions or edits
        // of old messages into jobs with new side effects.
        const runGoal = /^\/run\s+([\s\S]+)$/i.exec(trimmed)?.[1]?.trim()
        if (runGoal && !images?.length && !editId) {
          releaseUnconsumedSession()
          if (!activeProject?.id || !workspaceDir) {
            setError('Open a project with a workspace folder before using /run.')
            return
          }
          const { useTaskStore } = await import('../../stores/taskStore')
          if (!current()) return
          const agentStore = useAgentStore.getState()
          const agent = agentStore.agents.find((item) => item.id === agentStore.activeAgentId) ?? null
          const skills = useSkillStore.getState().skills
          const agentRuntime = buildAgentRuntimeSnapshot(agent, skills, agentStore.userProfile,
            resolveAgentSkillNames(agent, skills, runGoal), workspaceDir)
          const task = await useTaskStore.getState().startProjectRun({
            projectId: activeProject.id,
            name: runGoal.slice(0, 80),
            goal: runGoal,
            workspaceDir,
            swarmMode: activeProject.swarmMode ?? 'automatic',
            agentRuntime,
          })
          const messageId = 'run-' + crypto.randomUUID()
          await complete({ info: { id: messageId, sessionID: sid, role: 'assistant', time: { created: Date.now() } },
            parts: [{ id: messageId + '-text', type: 'text', sessionID: sid, messageID: messageId,
              text: 'Persistent project run registered: ' + task.name + '. Track progress, verification and approvals in Operations. Results will appear in a project report conversation. Avoid overlapping edits while the run is active.' }] })
          return
        }

        // Local drafts always require review before a schedule becomes active.
        const workflow=/^\/workflow\s+(.+?)\s*\|\s*([\s\S]+)$/i.exec(trimmed)
        if(workflow&&!images?.length){
          releaseUnconsumedSession()
          const messageId='draft-'+crypto.randomUUID()
          window.dispatchEvent(new CustomEvent('orbito:workflow',{detail:{projectId:activeProject?.id,when:workflow[1],text:workflow[2]}}))
          await complete({info:{id:messageId,sessionID:sid,role:'assistant',time:{created:Date.now()}},
            parts:[{id:messageId+'-text',type:'text',sessionID:sid,messageID:messageId,text:'Workflow drafted. Review the project and schedule in Operations before enabling it.'}]})
          return
        }

        // Explicit MCP registration is a local, approved configuration action.
        // It never executes a model-generated shell command or sends credentials to the model.
        const mcpImport = !images?.length ? parseMcpImport(content) : null;
        if (mcpImport) {
          releaseUnconsumedSession()
          const messageId = 'mcp-import-' + crypto.randomUUID();
          let answer: string;
          try {
            const names = await invoke<string[]>('list_claude_mcp_servers');
            const name = names.find(n => n === mcpImport.name) ?? names.find(n => n.toLowerCase() === mcpImport.name.toLowerCase());
            if (!name) throw new Error(`Claude Desktop server "${mcpImport.name}" not found.`);
            await useMCPStore.getState().importClaudeServer(name, mcpImport.cwd);
            answer = `Registered "${name}" in JCode. Use MCP Settings to test the connection and discover tools. Your next chat turn will use a fresh ACP session with restored chat history if necessary. No MCP tools have been called.`;
          } catch (error) { answer = 'MCP registration could not be confirmed: ' + String(error); }
          await complete({ info: { id: messageId, sessionID: sid, role: 'assistant', time: { created: Date.now() } },
            parts: [{ id: messageId + '-text', type: 'text', sessionID: sid, messageID: messageId, text: answer }] });
          return;
        }

        // Version diagnostics are local CLI commands, not model prompts. Keep them
        // independent of project context, ACP initialization and swarm orchestration.
        if (!images?.length && /^(?:jcode\s+(?:version|--version|-v)|\/jcode\s+version)$/i.test(trimmed)) {
          releaseUnconsumedSession()
          const messageId = 'jcode-version-' + crypto.randomUUID()
          try {
            const version = await JCode.version()
            await complete({
              info: { id: messageId, sessionID: sid, role: 'assistant', time: { created: Date.now() } },
              parts: [{ id: messageId + '-text', type: 'text', text: version, sessionID: sid, messageID: messageId }],
            })
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error))
          }
          return
        }

        // JCode owns MCP configuration and tool execution. Do not synchronize
        // Orbito's MCP store on every prompt; that adds startup latency and creates
        // a second source of truth.
        jcodeSessionConsumed = true

        const protectionStartedAt = startPerformanceTimer()
        const protectPromise = protect(activeProject?.id, activeProject?.path).then(
          () => {
            recordPerformance('prompt.project-protection.complete', { durationMs: elapsedPerformanceMs(protectionStartedAt), mode: workspaceMode })
            return undefined
          },
          (error: unknown) => error,
        )

        // Build context. Keep stage timings separate so local diagnostics can
        // distinguish prompt assembly overhead from ACP/model latency.
        const contextBuildStartedAt = startPerformanceTimer()
        const agentStore = useAgentStore.getState()
        const activeAgent = agentStore.activeAgentId
          ? agentStore.agents.find((a) => a.id === agentStore.activeAgentId) : null

        const skillStore = useSkillStore.getState()
        const skillsByName = new Map(skillStore.skills.map((skill) => [skill.name, skill]))
        const enabledSkills = resolveAgentSkillNames(activeAgent ?? null, skillStore.skills, content)
          .map((name) => skillsByName.get(name))
          .filter((s): s is NonNullable<typeof s> => s !== undefined && s.enabled)
        const agentSkillsBlock = formatAgentSkillsBlock(enabledSkills)
        const skillsPromptChars = agentSkillsBlock?.length ?? 0

        const { blocks, mcpToolDefs, allowedSseMcpToolNames } = buildWorkspacePromptContext(
          workspaceMode,
          workspaceDir,
          activeAgent ?? null,
        )
        // Read all supported project instruction files on every turn. Keep legacy
        // Claude instructions and shared AGENTS instructions active alongside JCode-specific
        // instructions; exact duplicate contents are de-duplicated by the shared loader.
        const projectFileInstructionBlocks: string[] = []
        const projectInstructionDirectory = activeProject?.path || workspaceDir
        const instructionReadStartedAt = startPerformanceTimer()
        let instructionFileCount = 0
        if (projectInstructionDirectory) {
          const seenInstructionContents = new Set<string>()
          const instructionFiles = await readProjectInstructionFiles(projectInstructionDirectory)
          instructionFileCount = instructionFiles.length
          for (const file of instructionFiles) {
            if (seenInstructionContents.has(file.content)) continue
            seenInstructionContents.add(file.content)
            projectFileInstructionBlocks.push(`### ${file.name}\n${file.content}`)
          }
        }
        recordPerformance('prompt.context-build.complete', {
          durationMs: elapsedPerformanceMs(contextBuildStartedAt),
          instructionReadMs: elapsedPerformanceMs(instructionReadStartedAt),
          instructionFileCount,
          skillCount: enabledSkills.length,
          skillsPromptChars,
          contextBlockCount: blocks.length,
          mcpToolCount: mcpToolDefs.length,
        })

        // Finish ACP initialization after local context work has run concurrently
        // with process startup, then subscribe before sending the prompt.
        if (!pid && jcodeSessionPromise) {
          try {
            const ks = await jcodeSessionPromise
            if (!current()) { if (ks) void JCode.deleteSession(ks.id).catch(() => {}); return }
            if (!ks) {
              setError(t('chat.errors.sessionFailed'))
              usePetStore.getState().onError()
              return
            }
            pid = ks.id
            useAppStore.getState().setSessionPiId(sid, pid)
          } catch (error) {
            setError(t('chat.errors.sessionFailed') + ': ' + (error instanceof Error ? error.message : String(error)))
            usePetStore.getState().onError()
            return
          }
        }

        const subscribeStartedAt = startPerformanceTimer()
        if (!current()) return
        subscribed = pid!
        await subscribeStream(pid!, sid)
        recordPerformance('prompt.stream-subscription.ready', { durationMs: elapsedPerformanceMs(subscribeStartedAt) })

        const protectError = await protectPromise
        if(!current()) return
        if (protectError) throw protectError

        const allContextBlocks = [...blocks, ...projectFileInstructionBlocks.map((block) => `## Project Instruction File\n${block}`)]
        const reference = projectContext(activeProject?.id,content)
        if(reference) allContextBlocks.push(reference)
        const contextPayload = allContextBlocks.length > 0
          ? `${activeAgent ? `[Agent: ${activeAgent.name}]` : '[Global Context]'}\n---\n${allContextBlocks.join('\n\n')}\n---`
          : ''
        const fullEnrichedContent = contextPayload ? `${contextPayload}\n\n${content}` : content
        const sendContext = Boolean(contextPayload) && sentContextByPidRef.current.get(pid!) !== contextPayload
        const enrichedContent = sendContext ? fullEnrichedContent : content

        // Optional UI hints are forwarded to the JCode adapter when present.
        // An empty model is valid: JCode will use its configured default model.
        if (!current()) return

        usePetStore.getState().onThinking()

        // The stock assistant adds no synthetic persona to ordinary JCode chat.
        // Explicit user profiles, custom agents, named skills and voice retain their context.
        const stockProfile = createAgentProfile(
          'Cowork Assistant',
          'General-purpose AI assistant for workspace tasks, coding, research, and automation.',
        )
        const stockAgent = !activeAgent || (
          activeAgent.id === 'agent_default' &&
          activeAgent.identity === stockProfile.identity &&
          activeAgent.soul === stockProfile.soul &&
          activeAgent.rules === 'Use available tools when needed. Ask before destructive actions.' &&
          activeAgent.instructions === 'You are a helpful assistant. Use available tools when needed.' &&
          !activeAgent.memory?.trim() && !activeAgent.memories?.length &&
          activeAgent.conversationMode === stockProfile.conversationMode
        )
        const directInput = workspaceMode === 'cowork' && !activeProject &&
          !workspaceDir && stockAgent && !agentStore.userProfile?.trim() &&
          !agentSkillsBlock && !getVoiceConversation().active

        const agentSystemPrompt = assembleAgentRuntimePrompt(
          activeAgent && !directInput
            ? assembleAgentSystemPrompt(activeAgent, {
              userProfile: agentStore.userProfile,
              voice: getVoiceConversation().active,
              workspaceDir: workspaceDir ?? undefined,
            })
            : undefined,
          agentSkillsBlock,
        )

        const promptOptions = {
          signal: turn.controller.signal,
          directInput,
          guardNarration: true,
          systemPrompt: agentSystemPrompt,
          workspaceDir: workspaceDir ?? undefined,
          workspaceRoots: activeAgent?.workspaceRoots || [],
          webSearchConfig: useWebSearchStore.getState().getActiveConfig(),
          tools: mcpToolDefs,
          allowedSseMcpToolNames: activeAgent ? allowedSseMcpToolNames : undefined,
          permissionMode: activeAgent?.permissionMode,
          permissionRules: activeAgent?.permissionRules,
          executionMode: activeProject ? (activeProject.swarmMode ?? 'automatic') : undefined,
          // Foreground project work follows JCode's lifecycle and the user's Stop action.
          // Scheduled runs retain their existing time budgets.
          executionTimeoutMs: 0,
          images,
        }

        releaseWorkspace = acquireWorkspace('foreground', [workspaceDir ?? '', ...(activeAgent?.workspaceRoots ?? []).map(root => root.path)], () =>
          !!pid && (JCode.isSessionStopping(pid) || hasActiveNativeWorkers(useNativeRosters.getState()[pid])))
        if (!releaseWorkspace) {
          setError('A scheduled run is using this workspace. Wait for it to finish before submitting another prompt.')
          return
        }
        const acpRequestStartedAt = startPerformanceTimer()
        recordPerformance('prompt.acp-request.begin', {
          mode: workspaceMode,
          submitToAcpDispatchMs: elapsedPerformanceMs(submitStartedAt),
        })
        const result = await JCode.prompt(pid!, freshRuntime ? withRestoredChatHistory(priorHistory, fullEnrichedContent) : enrichedContent, promptOptions)
        recordPerformance('prompt.acp-request.completed', { durationMs: elapsedPerformanceMs(acpRequestStartedAt), hadError: Boolean(result.error) })

        // Never replay an ambiguously failed prompt. A post-dispatch RPC error
        // can occur after side effects; the user must review before resuming.
        if (!current()) return
        if ((!result.error || result.sessionUsable) && contextPayload) {
          sentContextByPidRef.current.set(pid!, contextPayload)
        } else if (result.error && !result.sessionUsable) {
          sentContextByPidRef.current.delete(pid!)
        }

        flushPendingText(sid)
        if (!result.unfinishedWorkers || editId) {
          streamUnsubsRef.current.get(pid!)?.()
          streamUnsubsRef.current.delete(pid!)
        }

        if (!current()) return
        if (result.error) {
          // A failed or interrupted runtime cannot be trusted to match SQLite.
          // Do not automatically repeat an ambiguous, possibly side-effecting call.
          // An early coordinator end is not a broken ACP connection. Keep
          // native workers attached so their late status and reports can arrive.
          // An edited turn must still roll back its uncommitted runtime.
          if ((!result.unfinishedWorkers && !result.sessionUsable) || editId) {
            useAppStore.getState().setSessionPiId(sid, undefined)
            if (pid && !result.cancellationRequested) void JCode.deleteSession(pid).catch(() => {})
          }
          setError(result.error)
          if (!editId && (result.tokens || useAppStore.getState().streamingMessage[sid]?.contextUsed !== undefined || useAppStore.getState().streamingMessage[sid]?.parts.length)) finishStreaming(sid, result.tokens, result.error)
          usePetStore.getState().onError()
          if (getVoiceConversation().active) {
            setVoiceConversation(false, 'error', result.error)
          }
          return
        }

        const sm = useAppStore.getState().streamingMessage[sid]
        const msgID = sm?.messageID || pendingMessageId
        if (editId && !result.text && !sm?.parts.some((part) => part.type === 'text' && part.text.trim())) {
          setError('No replacement answer received. Original conversation kept.')
          return
        }
        const accumulatedParts = (sm?.parts ?? []).map((part) => ({ ...part }))
        const textPart = accumulatedParts.find(p => p.type === 'text')
        if (textPart && 'text' in textPart && result.text) {
          (textPart as any).text = result.text
        }
        // If no text part was created during streaming, ensure one exists
        // (happens when model only emits thinking_delta but no text_delta)
        if (!accumulatedParts.find(p => p.type === 'text')) {
          // Use result text first, then fallback to last reasoning text
          const fallbackText = result.text
            || accumulatedParts.filter(p => p.type === 'reasoning').pop()?.text
            || ''
          accumulatedParts.push({
            id: `pi-text-${Date.now()}`,
            type: 'text', text: fallbackText,
            sessionID: sid, messageID: msgID,
          } as any)
        }

        const completedMessage: KiloMessage = {
          info: { id: msgID, sessionID: sid, tokens: result.tokens, contextUsed: sm?.contextUsed, role: 'assistant', turnStatus: 'completed', time: { created: sm?.info?.time.created ?? Date.now(), completed: Date.now() } },
          parts: accumulatedParts,
        }

        await complete(completedMessage)
        const responseText = accumulatedParts
          .filter((part) => part.type === 'text' && 'text' in part)
          .map((part) => ('text' in part ? part.text : ''))
          .join('\n')
        void speakVoiceConversationResponse(responseText)
        useAppStore.getState().incrementFileTreeVersion()
        usePetStore.getState().onResponded()
      } catch (reason) {
        if (!turn.cancelled) {
          const message = reason instanceof Error ? reason.message : String(reason)
          setError(message)
          const live = useAppStore.getState().streamingMessage[sessionId]
          if (!editId && live?.messageID === pendingMessageId && live.parts.length) finishStreaming(sessionId, undefined, message)
        }
      } finally {
        releaseWorkspace?.()
        if (checkpointTimer !== undefined) clearInterval(checkpointTimer)
        releaseUnconsumedSession?.()
        // Failed edits must not keep a runtime containing an uncommitted branch.
        if (turn.editing && useAppStore.getState().streamingMessage[sessionId]?.messageID === pendingMessageId) {
          const runtime = useAppStore.getState().sessions.find((item) => item.id === sessionId)?.piId
          useAppStore.getState().setSessionPiId(sessionId, undefined)
          if (runtime) void JCode.deleteSession(runtime).catch(() => {})
        }
        if (subscribed) {
          streamUnsubsRef.current.get(subscribed)?.()
          streamUnsubsRef.current.delete(subscribed)
        }
        if (useAppStore.getState().streamingMessage[sessionId]?.messageID === pendingMessageId) store.discardStream(sessionId)
        if (useApprovals.getState()[sessionId]) useApprovals.setState({ [sessionId]: null })
        needsParagraphBreakRef.current.delete(sessionId)
        promptTimingsRef.current.delete(sessionId)
        turns.delete(sessionId)
      }
    },
    [activeSessionId, session, t, startStreaming, finishStreaming, commitStreamingMessage, addMessage, updateSessionTitle, appendStreamingDelta, subscribeStream, isReadOnlySession, workspaceMode, workspaceDir, activeProject, createModeSession, deleteMessagesFrom, flushPendingText],
  )

  useEffect(() => {
    if (!initialPrompt || !activeSessionId || handledInitialPromptRef.current === initialPrompt.id) return
    handledInitialPromptRef.current = initialPrompt.id
    void handleSubmit(initialPrompt.text).finally(() => {
      onInitialPromptHandled?.(initialPrompt.id)
    })
  }, [initialPrompt?.id, activeSessionId, handleSubmit, onInitialPromptHandled])

  const activeJCodeSessionId = activeSessionId
    ? (sessions.find((s) => s.id === activeSessionId) as any)?.piId ?? ''
    : ''

  const handleEditMessage = useCallback((message: KiloMessage, revision: string) => {
    if (!canSubmit() || message.info.sessionID !== activeSessionId || message.info.role !== 'user') return
    void handleSubmit(revision, undefined, message.info.id)
  }, [activeSessionId, canSubmit, handleSubmit])

  const handleDeleteMessage = useCallback((message: KiloMessage) => {
    if (!activeSessionId || turns.has(activeSessionId)) return
    if (message.info.role === 'user') {
      // Keep the conversation coherent: deleting a prompt also removes its following response/tool work.
      deleteMessagesFrom(activeSessionId, message.info.id)
    } else {
      deleteMessage(activeSessionId, message.info.id)
    }
    const runtime = useAppStore.getState().sessions.find((item) => item.id === activeSessionId)?.piId
    if (runtime) {
      useAppStore.getState().setSessionPiId(activeSessionId, undefined)
      void JCode.deleteSession(runtime).catch(() => {})
    }
  }, [activeSessionId, deleteMessage, deleteMessagesFrom])

  const abort = useCallback(() => {
    const turn = activeSessionId ? turns.get(activeSessionId) : undefined
    if (turn?.saving) return
    if (activeSessionId) useApprovals.setState({ [activeSessionId]: null })
    if (turn) {
      turn.cancelled = true
      turn.controller.abort()
    }
    if (activeSessionId) flushPendingText(activeSessionId)
    if (activeJCodeSessionId) {
      useAppStore.getState().setSessionPiId(activeSessionId!, undefined)
      const stoppingId = activeSessionId!
      useAppStore.getState().setChatError(stoppingId, 'Cancellation requested. Waiting for native acknowledgment.')
      void JCode.stopSession(activeJCodeSessionId).then(acknowledged => {
        const store = useAppStore.getState()
        if (!store.streamingMessage[stoppingId] && store.chatErrors[stoppingId]?.startsWith('Cancellation requested')) {
          store.setChatError(stoppingId, acknowledged
            ? 'JCode acknowledged cancellation and the local session closed. Review external actions before retrying.'
            : 'Local session closed without native cancellation acknowledgment. External work may still be active.')
        }
      }).catch(() => useAppStore.getState().setChatError(stoppingId, 'Could not confirm local session closure. Review running work before retrying.'))
      streamUnsubsRef.current.get(activeJCodeSessionId)?.()
      streamUnsubsRef.current.delete(activeJCodeSessionId)
    }
    if (activeSessionId) {
      const store = useAppStore.getState()
      if (turn?.editing || (!store.streamingMessage[activeSessionId]?.parts.length && store.streamingMessage[activeSessionId]?.contextUsed === undefined)) store.discardStream(activeSessionId)
      else finishStreaming(activeSessionId)
    }
    if (getVoiceConversation().active) setVoiceConversation(false)
    usePetStore.getState().onResponded()
  }, [activeJCodeSessionId, activeSessionId, finishStreaming, flushPendingText])

  // ── File/folder drag into message area ──

  async function listFilesRecursive(dirPath: string, maxFiles = 30, depth = 0): Promise<string[]> {
    if (depth > 5 || maxFiles <= 0) return []
    const { invoke } = await import('@tauri-apps/api/core')
    const entries = await invoke<any[]>('list_directory', { path: dirPath })
    const skipDirs = new Set(['node_modules', '.git', 'target', '__pycache__', 'dist', '.next', '.cache'])
    let results: string[] = []
    for (const entry of entries) {
      if (entry.is_dir) {
        if (skipDirs.has(entry.name)) continue
        const sub = await listFilesRecursive(entry.path, maxFiles - results.length, depth + 1)
        results = results.concat(sub)
      } else {
        results.push(entry.path)
        if (results.length >= maxFiles) break
      }
    }
    return results
  }

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setIsDragOver(true)
    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect()
      const relativeY = e.clientY - rect.top
      const inputZoneStart = rect.height * 0.6
      setDragTargetZone(relativeY > inputZoneStart ? 'input' : 'message')
    }
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    setIsDragOver(false)
  }, [])

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)
    setDragTargetZone('message')

    // Snapshot native files immediately. Some desktop/Tauri drag payloads can
    // become unavailable after async work starts.
    const nativeFiles = Array.from(e.dataTransfer?.files || [])

    try {
      const fileData = e.dataTransfer.getData('application/x-orbito-file')
      if (fileData) {
        const { path, name, isDir } = JSON.parse(fileData)

        const imageExts = /\.(png|jpg|jpeg|gif|webp|bmp)$/i
        if (!isDir && imageExts.test(name)) {
          try {
            const base64 = await invoke<string>('read_file_base64', { path })
            const mimeType = name.endsWith('.png') ? 'image/png' :
              name.endsWith('.gif') ? 'image/gif' :
              name.endsWith('.webp') ? 'image/webp' :
              name.endsWith('.bmp') ? 'image/bmp' : 'image/jpeg'
            const text = `[Image: ${name}](${path})`
            await handleSubmit(text, [{ data: base64, mimeType }])
          } catch {
            await handleSubmit(`[File: ${name}](${path})`)
          }
          return
        }

        if (isDir) {
          // Do not recursively enumerate a dropped folder in the UI thread.
          // Send the folder reference and let JCode inspect it when needed.
          await handleSubmit(`[Folder: ${name}](${path})`)
          return
        }

        await handleSubmit(`[File: ${name}](${path})`)
        return
      }

      if (nativeFiles.length === 0) return

      const nonZipFiles = nativeFiles.filter(
        (file) => !file.name.toLowerCase().endsWith('.zip') &&
          file.type !== 'application/zip' &&
          file.type !== 'application/x-zip-compressed',
      )
      if (nonZipFiles.length === 0) return

      const refs = nonZipFiles.map((file) => `[File: ${file.name}](os-file://${file.name})`).join('\n')
      await handleSubmit(refs)
    } catch (error) {
      console.error('[ChatView] drop failed:', error)
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setIsDragOver(false)
    }
  }, [handleSubmit, workspaceMode, createModeSession])
  const isStreaming = useAppStore((state) => !!(activeSessionId && state.streamingMessage[activeSessionId]?.isStreaming))
  const nativeWorkersActive = useNativeRosters(state => hasActiveNativeWorkers(state[activeJCodeSessionId]))
  const composerBusy = isStreaming || nativeWorkersActive

  const filePreview = useFilePreviewStore((s) => s.preview)

  if (!activeSessionId) {
    const codeIds = new Set(useAppStore.getState().codeSessionIds)
    for (const project of useWorkspaceStore.getState().codeProjects) {
      if (project.sessionId) codeIds.add(project.sessionId)
    }
    const homeSessions = sessions
      .filter((item) => codeIds.has(item.id) === (workspaceMode === 'code'))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 3)

    return (
      <div className="cowork-home flex-1 h-full overflow-auto bg-bg">
        <div className="min-h-full flex flex-col">
          <div className="flex-1 flex flex-col items-center pt-[clamp(48px,20vh,220px)] px-6">
            <div className="mb-11 flex items-center justify-center gap-3">
              <div className="h-10 w-10 grid place-items-center text-[#df7650]"><Asterisk size={39} strokeWidth={1.7}/></div>
              <h1 className="cowork-home-greeting font-serif text-[39px] leading-none tracking-[-0.04em]" style={{ color: "var(--color-text)" }}>
                You’re here!
              </h1>
            </div>

            <div className="w-full max-w-[674px]">
              <ChatInput key={composerKey} draftKey={composerKey} canSubmit={canSubmit}
                onSubmit={handleSubmit}
                onAbort={abort}
                isStreaming={composerBusy}
                variant="hero"
                placeholder="Type / for skills"
              />
            </div>

            <div className="w-full max-w-[674px] -mt-1">
              <button type="button" onClick={onOpenProjects} className="h-9 flex items-center gap-2 px-6 text-xs text-text-secondary hover:text-text">
                <FolderKanban size={14}/>Open projects<ChevronDown size={13}/>
              </button>
            </div>

            <div className="w-full max-w-[674px] mt-12">
              <h2 className="mb-3 text-xs text-text-secondary">Recent chats</h2>
              {homeSessions.length > 0 ? (
                <div className="px-1">
                  {homeSessions.map(session => (
                    <button key={session.id} onClick={() => { setModeActiveSession(session.id) }}
                      className="w-full text-left flex items-center gap-3 py-1.5 hover:bg-surface-hover rounded-md">
                      <span style={{ color: 'var(--color-text-secondary)' }}>☷</span>
                      <span className="h-1.5 w-1.5 rounded-full bg-[#3b82f6]"/>
                      <div className="min-w-0">
                        <div className="text-[12px] truncate" style={{ color: 'var(--color-text)' }}>{session.title || 'Untitled task'}</div>
                        <div className="text-[11px]" style={{ color: 'var(--color-text-secondary)' }}>{new Date(session.updatedAt).toLocaleString()}</div>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-3 px-1 py-2" style={{ color: 'var(--color-text-secondary)' }}>
                  <span className="text-text-secondary">☷</span>
                  <span className="text-[12px]">No recent chats</span>
                </div>
              )}

            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={`flex-1 min-h-0 min-w-0 flex h-full w-full overflow-hidden relative ${embedded ? "bg-white" : ""}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Main chat area */}
      <div className="flex-1 min-h-0 min-w-0 flex flex-col bg-transparent h-full overflow-hidden relative">
        {isDragOver && dragTargetZone === 'message' && (
          <div className="absolute inset-0 z-50 flex items-center justify-center pointer-events-none rounded-[inherit]">
            <div className="w-full h-full mx-4 my-4 rounded-[28px] border-2 border-dashed border-accent/50 bg-accent/5 backdrop-blur-[2px] flex flex-col items-center justify-center gap-4 animate-fade-in">
              <div className="w-16 h-16 rounded-full bg-accent/10 flex items-center justify-center">
                <Paperclip size={28} className="text-accent" />
              </div>
              <p className="text-lg font-bold text-accent tracking-tight">Drop files or folders here to send</p>
              <p className="text-sm text-text-tertiary font-medium">Files will be sent to JCode for analysis</p>
            </div>
          </div>
        )}
        <div className="flex-1 min-h-0 min-w-0 h-full flex flex-col overflow-hidden relative bg-transparent">
          {activeSessionId && session && !isEmpty && (
            <div className="relative z-20 flex h-12 shrink-0 items-center gap-2 border-b border-border/70 px-5 text-[13px]">
              <button
                type="button"
                onClick={() => { if (workspaceMode === 'cowork') onOpenProjects?.() }}
                disabled={workspaceMode !== 'cowork' || !onOpenProjects}
                className="min-w-0 max-w-[38%] truncate text-left font-medium text-text-secondary hover:text-accent disabled:cursor-default disabled:hover:text-text-secondary transition-colors"
                title={workspaceMode === 'cowork' ? (activeProject?.name || 'No project selected') : (activeProject?.name || workspaceDir || 'Workspace')}
                aria-label={workspaceMode === 'cowork' ? (activeProject?.name || 'No project selected') : (activeProject?.name || 'Workspace')}
              >
                {workspaceMode === 'cowork'
                  ? (activeProject?.name || 'New chat')
                  : (activeProject?.name || workspaceDir?.split(/[\\/]/).filter(Boolean).pop() || 'Workspace')}
              </button>
              <ChevronDown size={13} className="shrink-0 rotate-[-90deg] text-text-tertiary" />
              <span className="min-w-0 truncate font-semibold text-text" title={session.title || 'New Chat'}>
                {session.title || 'New Chat'}
              </span>
            </div>
          )}
          <div className="flex-1 min-h-0 min-w-0 relative overflow-hidden">
          {error && isEmpty && <div role="alert" className="p-3 text-red-500">{error}</div>}
          <AnimatePresence mode="wait">

            {loadingHistory ? (
              <div role="status" key="loading" className="m-auto space-y-3 text-sm text-text-secondary motion-safe:animate-pulse">{error ? <button onClick={() => void useAppStore.getState().loadMessages(activeSessionId!)}>Retry loading</button> : 'Loading conversation…'}</div>
            ) : isEmpty ? (
              <motion.div
                key={composerKey + "/empty"}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="h-full flex flex-col items-center justify-center px-4"
              >
                <div className="w-full max-w-[674px]">
                  <div className="mb-8 text-center">
                    <h2 className="font-serif text-[34px] leading-tight tracking-[-0.035em]" style={{ color: 'var(--color-text)' }}>
                      What can I help you with?
                    </h2>
                    <p className="mt-2 text-[13px]" style={{ color: 'var(--color-text-secondary)' }}>
                      Start a task and JCode will work through it with you.
                    </p>
                  </div>
                  <ChatInput key={composerKey} draftKey={composerKey} canSubmit={canSubmit}
                    onSubmit={handleSubmit}
                    onAbort={abort}
                    isStreaming={composerBusy}
                    variant="hero"
                    placeholder="What would you like me to do?"
                  />
                  <div className="mt-2 h-9 flex items-center gap-2 px-4 text-[12px]" style={{ color: 'var(--color-text-secondary)' }}>
                    <FolderKanban size={14}/>
                    <span>Project or folder</span>
                    <ChevronDown size={13}/>
                    <span className="ml-auto text-[#a39d96]">ⓘ</span>
                  </div>
                </div>
              </motion.div>
            ) : (
              <motion.div key={activeSessionId} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.08 }} className="h-full flex flex-col w-full max-w-none mx-auto relative overflow-hidden px-1">
                {session && (session.sourceLabel || session.readOnly) && (
                  <div className="sticky top-0 z-10 px-3 pt-2">
                    <div className="rounded-lg border border-border bg-surface px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-bold tracking-tight text-text">{session.title}</span>
                        {session.sourceLabel && (
                          <span className="inline-flex items-center rounded-full border border-accent/20 bg-accent/10 px-2.5 py-1 text-[10px] font-black uppercase tracking-[0.2em] text-accent">
                            {session.sourceLabel}
                          </span>
                        )}
                        {session.readOnly && (
                          <span className="inline-flex items-center rounded-full border border-border-light bg-surface-secondary/70 px-2.5 py-1 text-[10px] font-black uppercase tracking-[0.2em] text-text-tertiary">
                            {t('chat.session.readOnly')}
                          </span>
                        )}
                      </div>
                      {session.readOnly && (
                        <p className="mt-2 text-[12px] font-medium text-text-tertiary">
                          {t('chat.session.readOnlyHint')}
                        </p>
                      )}
                    </div>
                  </div>
                )}
                <MessageList sessionId={activeSessionId!} onEdit={isReadOnlySession || composerBusy ? undefined : handleEditMessage} onDelete={isReadOnlySession || composerBusy ? undefined : handleDeleteMessage} canRestorePrompt={!isReadOnlySession && !composerBusy} />
                {error && (
                  <div className="absolute top-6 left-4 right-4 z-20 flex items-center gap-4 p-4 rounded-lg bg-surface text-red-500 text-[13px] font-semibold border border-red-500/20 shadow-lg">
                    <span>{error}</span>
                    <button onClick={() => setError(null)} className="ml-auto text-red-500 hover:opacity-70 text-[10px] font-bold uppercase tracking-[0.2em]">{t('chat.errors.dismiss')}</button>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
          </div>
        </div>
        <div className={`bg-linear-to-t from-bg to-transparent pt-1 pb-2 shrink-0 ${isEmpty ? "hidden" : ""}`}>
          <div className="w-full max-w-none mx-auto relative px-1">
            {contextStatus && (
              <div className="mb-2 flex justify-center" role="status" aria-live="polite">
                <div className="rounded-full border border-accent/20 bg-accent/8 px-3 py-1 text-[10px] font-semibold text-text-secondary">
                  {contextStatus.type === 'compacting'
                    ? 'Organizing earlier conversation context…'
                    : `Context compacted${contextStatus.tokensBefore && contextStatus.tokensAfter
                      ? ` · ${contextStatus.tokensBefore.toLocaleString()} → ${contextStatus.tokensAfter.toLocaleString()} tokens`
                      : ''}`}
                </div>
              </div>
            )}
            {!isEmpty && <ChatInput key={composerKey} draftKey={composerKey} canSubmit={canSubmit}
                  onSubmit={handleSubmit}
                  onAbort={abort}
                  isStreaming={composerBusy}
                  disabled={isReadOnlySession}
                  placeholder={isReadOnlySession ? t('chat.session.readOnlyPlaceholder') : t('chat.input.placeholder')}
                />}
          </div>
        </div>
      </div>

      {/* File preview panel */}
      <AnimatePresence>
        {!embedded && filePreview && (
          <motion.div
            key="file-preview"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 480, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: 'easeInOut' }}
            className="h-full overflow-hidden shrink-0"
          >
            <FilePreviewPanel />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Tool approval dialog */}
      {pendingApproval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/40 backdrop-blur-md" onClick={() => { JCode.sendToolApproval(pendingApproval.piSessionId, pendingApproval.requestId, false); setPendingApproval(null) }}>
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-sm bg-white dark:bg-surface rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Top accent bar */}
            <div className="h-1.5 bg-gradient-to-r from-amber-400 to-amber-500" />

            <div className="p-6 pb-5">
              <div className="flex items-start gap-4 mb-5">
                <div className="relative shrink-0">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center ring-1 ring-amber-500/20">
                    <ShieldAlert size={18} className="text-amber-500" />
                  </div>
                  <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-amber-500 animate-pulse" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[15px] font-bold text-text tracking-tight">{t('chat.toolApproval.title')}</h3>
                  <p className="text-[12px] text-text-tertiary mt-0.5">{t('chat.toolApproval.subtitle')}</p>
                </div>
              </div>

              {/* Tool card */}
              <div className="rounded-xl bg-surface-secondary/40 border border-border-light/60 p-4 mb-5">
                <div className="flex items-center gap-2.5 mb-3">
                  <code className="text-[13px] font-bold text-accent font-mono">{pendingApproval.toolName}</code>
                  <span className="text-[9px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full bg-red-500/10 text-red-500 border border-red-500/15">{t('chat.toolApproval.dangerous')}</span>
                </div>
                {pendingApproval.reason && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mb-3 leading-relaxed">
                    {pendingApproval.reason}
                  </p>
                )}
                {!!pendingApproval.args && (
                  <div>
                    <pre className="text-[11px] font-mono text-text-secondary/80 bg-surface border border-border-light/40 rounded-lg p-3 max-h-36 overflow-auto whitespace-pre-wrap leading-relaxed">
                      {JSON.stringify(pendingApproval.args, null, 2)}
                    </pre>
                  </div>
                )}
              </div>

              {/* Actions */}
              <div className="flex items-center gap-2.5">
                <button onClick={() => { JCode.sendToolApproval(pendingApproval.piSessionId, pendingApproval.requestId, false); setPendingApproval(null) }}
                  className="flex-1 px-4 py-2.5 rounded-xl border border-border-light text-[12px] font-semibold text-text-tertiary hover:text-text hover:bg-surface-secondary/60 transition-all">
                  {t('chat.toolApproval.cancel')}
                </button>
                <button onClick={() => { JCode.sendToolApproval(pendingApproval.piSessionId, pendingApproval.requestId, false); setPendingApproval(null) }}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-surface text-[12px] font-semibold text-red-500 border border-red-500/20 hover:bg-red-500/5 transition-all">
                  {t('chat.toolApproval.reject')}
                </button>
                <button onClick={() => { JCode.sendToolApproval(pendingApproval.piSessionId, pendingApproval.requestId, true); setPendingApproval(null) }}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-accent text-white text-[12px] font-bold shadow-md shadow-accent/20 hover:shadow-lg transition-all">
                  {t('chat.toolApproval.approve')}
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </div>
  )
}
