import { useRef, useMemo, useState, useEffect, useLayoutEffect, useCallback } from 'react'
import { ArrowDown, LoaderCircle } from 'lucide-react'
import { useAppStore } from '../../stores'
import { SessionUsage } from './blocks/UsageDetails'
import { sessionUsage } from '../../utils/tokenUsage'
import { MessageItem } from './MessageItem'
import type { KiloMessage } from '../../types'
import { restoreInitialPrompt } from '../../utils/database'
import * as JCode from '../../utils/jcodeClient'

const EMPTY_MESSAGES: never[] = []

interface MessageListProps {
  sessionId: string
  onEdit?: (message: KiloMessage, revision: string) => void
  onDelete?: (message: KiloMessage) => void
  canRestorePrompt?: boolean
}

export function MessageList({ sessionId, onEdit, onDelete, canRestorePrompt = false }: MessageListProps) {
  const [repairOpen, setRepairOpen] = useState(false)
  const [page, setPage] = useState({ sessionId, limit: 80 })
  const pageLimit = page.sessionId === sessionId ? page.limit : 80
  const prependAnchor = useRef<{ height: number; top: number } | null>(null)
  const [repairText, setRepairText] = useState('')
  const [repairError, setRepairError] = useState('')
  const [repairBusy, setRepairBusy] = useState(false)
  useEffect(() => { setRepairOpen(false); setRepairText(''); setRepairError('') }, [sessionId])
  const repair = async () => {
    const store = useAppStore.getState()
    if (store.streamingMessage[sessionId] || repairBusy || !repairText.trim()) return
    setRepairBusy(true)
    setRepairError('')
    try {
      const message = await restoreInitialPrompt(sessionId, repairText)
      const current = useAppStore.getState()
      if (!current.sessions.some((item) => item.id === sessionId)) return
      useAppStore.setState((state) => {
        const existing = state.sessionMessages[sessionId]
        if (!existing || existing[0]?.info.role !== 'assistant') return state
        return { sessionMessages: { ...state.sessionMessages, [sessionId]: [message, ...existing] } }
      })
      const runtime = current.sessions.find((item) => item.id === sessionId)?.piId
      if (runtime) {
        current.setSessionPiId(sessionId, undefined)
        void JCode.deleteSession(runtime).catch(() => {})
      }
      setRepairOpen(false)
      setRepairText('')
    } catch (error) {
      setRepairError(error instanceof Error ? error.message : String(error))
    } finally { setRepairBusy(false) }
  }
  const saved = useAppStore((state) => state.sessionMessages[sessionId]) ?? EMPTY_MESSAGES
  const streamingMessage = useAppStore((state) => state.streamingMessage[sessionId])
  const edit = streamingMessage?.edit
  // Preview the new branch at the original prompt without touching saved history.
  const messages = useMemo(() => {
    if (!edit) return saved
    const index = saved.findIndex((message) => message.info.id === edit.originalId)
    return index < 0 ? saved : [...saved.slice(0, index), edit.replacement]
  }, [saved, edit])
  const usage = useMemo(() => sessionUsage(messages), [messages])
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [atBottom, setAtBottom] = useState(true)
  const wasAtBottomRef = useRef(true)
  const previousEdit = useRef<typeof edit>(undefined)
  const previousSessionRef = useRef(sessionId)
  const previousMessageCountRef = useRef(0)
  const history = useMemo(() => {
    // Merge consecutive assistant messages into one visual bubble.
    const result: KiloMessage[] = []
    for (const msg of messages) {
      const last = result[result.length - 1]
      if (last && !last.info.turnStatus && !msg.info.turnStatus && !last.info.tokens && last.info.contextUsed === undefined && !msg.info.tokens && msg.info.contextUsed === undefined && last.info.role === 'assistant' && msg.info.role === 'assistant') {
        result[result.length - 1] = {
          ...last,
          parts: [...last.parts, ...msg.parts],
          // Keep the first assistant message ID as the visual bubble's key.
          // Otherwise the key changes when streaming begins and again when it commits,
          // forcing React to unmount/remount the entire message subtree.
          info: {
            ...msg.info,
            id: last.info.id,
            sessionID: last.info.sessionID,
            role: last.info.role,
            time: last.info.time,
          },
        }
      } else {
        result.push(msg)
      }
    }
    return result
  }, [messages])

  // Keep the completed tree stable while the last bubble streams.
  const tail = history[history.length - 1]
  // Mount only recent rows; the complete saved history remains available to
  // editing, search, context restoration and session usage accounting.
  const hiddenCount = Math.max(0, history.length - pageLimit)
  const showOlder = () => {
    const element = scrollRef.current
    if (element) prependAnchor.current = { height: element.scrollHeight, top: element.scrollTop }
    setPage({ sessionId, limit: pageLimit + 80 })
  }
  useLayoutEffect(() => {
    const element = scrollRef.current
    const anchor = prependAnchor.current
    if (element && anchor) {
      element.scrollTop = anchor.top + element.scrollHeight - anchor.height
      prependAnchor.current = null
    }
  }, [pageLimit])
  const stableRows = useMemo(() => history.slice(hiddenCount, -1).map((message) => (
    <MessageItem key={message.info.id} message={message} onEdit={onEdit} onDelete={onDelete} />
  )), [history, hiddenCount, onEdit, onDelete])
  const live: KiloMessage | undefined = streamingMessage?.isStreaming && (streamingMessage.parts.length || streamingMessage.contextUsed !== undefined)
    ? { info: { id: streamingMessage.messageID, sessionID: sessionId, role: 'assistant', time: { created: streamingMessage.info?.time.created ?? 0 } }, parts: streamingMessage.parts }
    : undefined
  const merge = !!live && streamingMessage?.contextUsed === undefined && !tail?.info.turnStatus && !tail?.info.tokens && tail?.info.contextUsed === undefined && tail?.info.role === 'assistant'
  const last = merge ? { ...tail, parts: [...tail.parts, ...live.parts] } : live ?? tail

  const groupedMessageCount = history.length + (live && !merge ? 1 : 0)
  const lastMessageRole = last?.info.role

  const updateBottomState = useCallback(() => {
    const element = scrollRef.current
    if (!element) return
    const isAtBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 48
    wasAtBottomRef.current = isAtBottom
    setAtBottom(isAtBottom)
  }, [])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTo({ top: element.scrollHeight, behavior })
  }, [])

  // A native scroll container avoids virtual-list measurement/anchoring conflicts
  // when streamed markdown, code blocks, and tool output change message heights.
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return

    if (previousSessionRef.current !== sessionId || (edit && previousEdit.current !== edit)) {
      previousEdit.current = edit
      previousSessionRef.current = sessionId
      previousMessageCountRef.current = groupedMessageCount
      wasAtBottomRef.current = true
      element.scrollTop = element.scrollHeight
      setAtBottom(true)
      return
    }

    const previousCount = previousMessageCountRef.current
    previousMessageCountRef.current = groupedMessageCount
    if (groupedMessageCount > previousCount && lastMessageRole === 'user') {
      wasAtBottomRef.current = true
      element.scrollTop = element.scrollHeight
      setAtBottom(true)
    } else if (wasAtBottomRef.current) {
      // Keep following output only if the user was already at the bottom.
      element.scrollTop = element.scrollHeight
      setAtBottom(true)
    } else {
      updateBottomState()
    }
  }, [sessionId, groupedMessageCount, lastMessageRole, updateBottomState, edit])

  // Markdown/code blocks can grow after their first render (e.g. syntax
  // highlighting or images). Follow those height changes only while pinned.
  useEffect(() => {
    const content = contentRef.current
    if (!content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const element = scrollRef.current
      if (!element || !wasAtBottomRef.current) return
      element.scrollTop = element.scrollHeight
      setAtBottom(true)
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [sessionId])

  const isWaitingForFirstEvent = !!streamingMessage?.isStreaming && streamingMessage.parts.length === 0 && streamingMessage.contextUsed === undefined

  if (groupedMessageCount === 0 && !isWaitingForFirstEvent) {
    return null
  }

  return (
    <div className="relative flex-1 min-h-0 overflow-hidden pt-2">
      <div
        ref={scrollRef}
        onScroll={updateBottomState}
        className="h-full w-full overflow-y-auto overscroll-contain chat-scroll-area"
        role="log"
        aria-label="Conversation messages"
        aria-live={streamingMessage?.isStreaming ? 'off' : 'polite'}
      >
        <div ref={contentRef} className="px-2 sm:px-3">
          {history[0]?.info.role === 'assistant' && (
            <div role="note" className="mx-3 my-2 rounded-md border border-border px-3 py-2 text-xs text-text-secondary">
              This conversation starts with an assistant response. Its original user prompt may be missing.
              {sessionId.startsWith('claude-') && ' Re-import Claude history to recover it from the source if available.'}
              {canRestorePrompt && !repairOpen && <button type="button" onClick={() => setRepairOpen(true)} className="ml-2 rounded border border-border px-2 py-1 text-text">Restore original prompt</button>}
              {canRestorePrompt && repairOpen && <form className="mt-2 space-y-2" onSubmit={(event) => { event.preventDefault(); void repair() }}>
                <textarea aria-label="Original user prompt" value={repairText} onChange={(event) => setRepairText(event.target.value)} placeholder="Paste the exact original prompt (not a new instruction)." className="w-full rounded border border-border bg-surface p-2 text-text" rows={3}/>
                {repairError && <div role="alert" className="text-red-500">{repairError}</div>}
                <div className="flex gap-2">
                  <button type="submit" disabled={repairBusy || !repairText.trim()} className="rounded bg-accent px-2 py-1 text-white disabled:opacity-50">Restore without sending</button>
                  <button type="button" disabled={repairBusy} onClick={() => setRepairOpen(false)} className="rounded border border-border px-2 py-1">Cancel</button>
                </div>
              </form>}
            </div>
          )}
          {hiddenCount > 0 && <div className="py-3 text-center">
            <button type="button" onClick={showOlder} className="rounded-md border border-border px-3 py-1 text-xs text-text-secondary hover:text-text">
              Load older messages ({hiddenCount})
            </button>
          </div>}
          <SessionUsage.Provider value={usage}>
          {stableRows}
          {live && !merge && tail && <MessageItem key={tail.info.id} message={tail} onEdit={onEdit} onDelete={onDelete} />}
          {last && <MessageItem key={last.info.id} message={last} isStreaming={!!live} contextUsed={live ? streamingMessage?.contextUsed : undefined} onEdit={onEdit} onDelete={onDelete} />}
          </SessionUsage.Provider>
          {isWaitingForFirstEvent && (
            <div className="flex items-center gap-2 px-3 py-4 text-[13px] text-text-secondary" role="status" aria-live="polite">
              <LoaderCircle size={15} className="shrink-0 animate-spin text-accent" aria-hidden="true" />
              <span className="animate-pulse">Thinking…</span>
            </div>
          )}
          <div aria-hidden="true" className="h-2" />
        </div>
      </div>
      {!atBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom('smooth')}
          aria-label="Scroll to bottom"
          title="Scroll to bottom"
          className="absolute bottom-5 left-1/2 z-20 -translate-x-1/2 rounded-full border border-border bg-surface px-3 py-2 shadow-lg transition-all hover:bg-surface-secondary"
        >
          <ArrowDown size={16} />
        </button>
      )}
    </div>
  )
}
