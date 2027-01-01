import { useState, useEffect } from 'react'
import { Sparkles, ChevronDown, AlertCircle } from 'lucide-react'
import { ToolPartView } from '../parts'
import { UsageCounters, UsageDetails } from './UsageDetails'
import type { TokenUsage } from '../../../utils/tokenUsage'
import type { MessagePart, ToolPart } from '../../../types'

interface StackBlockProps {
  parts: MessagePart[]
  isStreaming: boolean
  tokens?: TokenUsage
  contextUsed?: number
  showUsage?: boolean
  startedAt?: number
  completedAt?: number
}

// Collapse only adjacent, identical wait failures. Preserve each raw ACP call
// in history and keep the total activity count accurate.
function activityRows(parts: MessagePart[]) {
  const rows: { part: MessagePart; count: number; key?: string }[] = []
  for (const part of parts) {
    const error = part.type === 'tool' && part.state.status === 'error' ? part.state.error : undefined
    const key = part.type === 'tool' && typeof error === 'string' &&
      /^(?:Error: )?(?:Task not found: await-session_|task_id is required for wait action)/i.test(error.trim())
      ? part.tool + ':' + error.trim() : undefined
    const last = rows[rows.length - 1]
    if (key && last?.key === key) last.count++
    else rows.push({ part, count: 1, key })
  }
  return rows
}

export function StackBlock({ parts, isStreaming, tokens, contextUsed, showUsage = false, startedAt, completedAt }: StackBlockProps) {
  const [view, setView] = useState<'closed' | 'all' | 'errors'>('closed')
  const expanded = view !== 'closed'
  const [elapsed, setElapsed] = useState(0)

  const toolParts = parts.filter((p): p is ToolPart => p.type === 'tool')
  const hasRunningTool = toolParts.some(p => p.state.status === 'running')
  const failedCount = toolParts.filter(p => p.state.status === 'error').length
  const errorsOnly = view === 'errors' && failedCount > 0
  const toolCount = toolParts.length

  useEffect(() => {
    if (!isStreaming) {
      setElapsed(0)
      return
    }
    const start = startedAt || Date.now()
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)))
    tick()
    const interval = setInterval(tick, 1000)
    return () => clearInterval(interval)
  }, [isStreaming, startedAt])

  const handleToggle = () => setView(expanded ? 'closed' : 'all')

  if (parts.length === 0 && !showUsage) return null

  // Match Claude's restrained inline reasoning indicator instead of rendering
  // a large "THOUGHT PROCESS" card. Details remain available on demand.
  if (toolCount === 0 && !showUsage) {
    const reasoningText = parts
      .filter((part) => part.type === 'reasoning')
      .map((part) => (part as any).text || '')
      .join('\\n')
    if (!reasoningText && !isStreaming) return null
    return (
      <div className="my-3">
        <button
          type="button"
          onClick={handleToggle}
          aria-expanded={expanded}
          className="inline-flex items-center gap-3 rounded-lg py-1 text-sm text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-text-primary)]"
        >
          <Sparkles size={18} className={isStreaming ? "text-[var(--color-accent)] animate-spin-slow" : "text-[var(--color-text-tertiary)]"} />
          <span>{isStreaming ? 'Thinking…' : 'Thought process'}</span>
          <ChevronDown size={13} className={`text-[var(--color-text-tertiary)] transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
        {expanded && reasoningText && (
          <div className="mt-2 max-h-[300px] overflow-y-auto whitespace-pre-wrap rounded-lg border border-[var(--color-border)]/60 bg-[var(--color-surface-secondary)]/40 px-3 py-2 text-[13px] leading-relaxed text-[var(--color-text-secondary)]">
            {reasoningText}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={`my-2 rounded-xl overflow-hidden border transition-all duration-500 ${
      isStreaming
        ? 'border-[var(--color-accent)]/30 bg-[var(--color-accent-subtle)]/20 shadow-sm'
        : 'border-[var(--color-border)] bg-[var(--color-surface-secondary)]/40 hover:border-[var(--color-accent)]/20'
    }`}>
      <div className="flex items-center gap-2 px-3">
        <button
          type="button"
          onClick={handleToggle}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-2.5 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
        >
          <ChevronDown size={14} className={`transition-transform ${expanded ? '' : '-rotate-90'}`} />
          <span className="font-medium">Activity</span>
          <span className="tabular-nums">{toolCount} {toolCount === 1 ? 'call' : 'calls'}</span>
          {(isStreaming || (startedAt && completedAt)) && <span className="tabular-nums">{isStreaming ? elapsed : Math.max(0, Math.floor((completedAt! - startedAt!) / 1000))}s</span>}
          {showUsage && <UsageCounters tokens={tokens} contextUsed={contextUsed} isStreaming={isStreaming} />}
          {isStreaming && hasRunningTool && (
            <span className="flex items-center gap-1 text-[var(--color-accent)]">
              <Sparkles size={12} className="animate-spin-slow" />Running
            </span>
          )}
        </button>
        {failedCount > 0 && (
          <button
            type="button"
            onClick={() => setView(errorsOnly ? 'all' : 'errors')}
            title={errorsOnly ? 'Show all activity' : 'Show only failed tool calls'}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
          >
            <AlertCircle size={12} />
            {errorsOnly ? 'Show all' : failedCount + (failedCount === 1 ? ' error' : ' errors')}
          </button>
        )}
      </div>

      {expanded && (
        <div className="border-t border-[var(--color-border)]/50 animate-fade-in">
          {showUsage && !errorsOnly && <UsageDetails tokens={tokens} isStreaming={isStreaming} />}
          {activityRows(parts).map(({ part, count }, idx) => {
            if (errorsOnly && (part.type !== 'tool' || part.state.status !== 'error')) return null
            if (part.type === 'reasoning') {
              const text = (part as any).text || ''
              return (
                <div key={part.id || `r-${idx}`} className="font-mono text-[13px] leading-relaxed text-[var(--color-text-secondary)] whitespace-pre-wrap max-h-[300px] overflow-y-auto scrollbar-subtle p-4 bg-[var(--color-surface)]/50 border-b border-[var(--color-border)]/30 last:border-b-0">
                  {text}
                </div>
              )
            }
            if (part.type === 'tool') {
              return <ToolPartView key={part.id || `t-${idx}`} part={part as ToolPart} occurrences={count} />
            }
            return null
          })}
        </div>
      )}
    </div>
  )
}
