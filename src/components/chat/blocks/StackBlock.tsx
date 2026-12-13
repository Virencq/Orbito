import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Brain, Sparkles, Wrench, Activity, ChevronDown, Clock, AlertCircle } from 'lucide-react'
import { ToolPartView } from '../parts'
import type { MessagePart, ToolPart } from '../../../types'

interface StackBlockProps {
  parts: MessagePart[]
  isStreaming: boolean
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

export function StackBlock({ parts, isStreaming }: StackBlockProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [elapsed, setElapsed] = useState(0)

  const toolParts = parts.filter((p): p is ToolPart => p.type === 'tool')
  const hasRunningTool = toolParts.some(p => (p.state as any)?.status === 'running')
  const failedCount = toolParts.filter(p => p.state.status === 'error').length
  const toolCount = toolParts.length

  useEffect(() => {
    if (!isStreaming) {
      setElapsed(0)
      return
    }
    const start = Date.now()
    const interval = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(interval)
  }, [isStreaming])

  const handleToggle = () => setExpanded(v => !v)

  if (parts.length === 0) return null

  // Match Claude's restrained inline reasoning indicator instead of rendering
  // a large "THOUGHT PROCESS" card. Details remain available on demand.
  if (toolCount === 0) {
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
      <button
        onClick={handleToggle}
        className="w-full flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--color-surface-secondary)]/60"
      >
        <div className={`p-1.5 rounded-lg transition-all ${
          isStreaming
            ? 'bg-[var(--color-accent)] text-white'
            : 'bg-[var(--color-surface-tertiary)] text-[var(--color-text-tertiary)]'
        }`}>
          {isStreaming
            ? <Sparkles size={14} className="animate-spin-slow" />
            : <Brain size={14} />
          }
        </div>

        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span className={`text-[11px] font-bold uppercase tracking-[0.2em] ${
            isStreaming ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-tertiary)]'
          }`}>
            {toolCount > 0 ? 'Activity' : t('chat.parts.thoughtProcess')}
          </span>

          {isStreaming && (
            <span className="flex items-center gap-1 text-[10px] text-[var(--color-text-tertiary)] font-mono">
              <Clock size={10} />{elapsed}s
            </span>
          )}

          {toolCount > 0 && (
            <span className="flex items-center gap-1 text-[10px] text-[var(--color-text-quaternary)]">
              <Wrench size={10} />{toolCount}
            </span>
          )}

          {hasRunningTool && (
            <span className="flex items-center gap-1 text-[10px] font-bold text-[var(--color-accent)] animate-pulse">
              <Activity size={10} />running
            </span>
          )}
          {failedCount > 0 && (
            <span className="flex items-center gap-1 text-[10px] font-bold text-red-500">
              <AlertCircle size={10} />{failedCount} of {toolCount} failed
            </span>
          )}
        </div>

        <ChevronDown size={14} className={`text-[var(--color-text-quaternary)] transition-transform duration-300 ${
          expanded ? 'rotate-180' : ''
        }`} />
      </button>

      {expanded && (
        <div className="border-t border-[var(--color-border)]/50 animate-fade-in">
          {activityRows(parts).map(({ part, count }, idx) => {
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
