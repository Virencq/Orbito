import { readTarget } from '../../../utils/toolPath'
import { isMissingSwarmAwait } from '../../../utils/nativeAwait'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, CheckCircle2, XCircle } from 'lucide-react'
import { CopyButton } from '../shared/CopyButton'
import { SubagentPanel } from './SubagentPanel'
import type { ToolPart } from '../../../types'

interface ToolPartViewProps {
  part: ToolPart
  occurrences?: number
}

function formatOutput(output: unknown): string {
  if (typeof output === 'string') return output
  if (output === null || output === undefined) return ''
  try { return JSON.stringify(output, null, 2) } catch { return String(output) }
}

function toolErrorHint(output: string) {
  if (/Multiple matching running tasks found/i.test(output))
    return 'Several tasks matched. JCode needs the exact ID of the intended task.'
  if (/action .cancel. accepts only one task_id/i.test(output))
    return 'JCode rejected the batch cancellation. Each running task needs a separate cancel request.'
  if (/Task \S+ not found or already completed/i.test(output))
    return 'This task may have finished or become unavailable. Its outcome is unconfirmed.'
  if (/invalid type: string .*expected usize/i.test(output))
    return 'The tool expected a non-negative integer and received text instead.'
  if (isMissingSwarmAwait(output))
    return 'JCode could not find this swarm await reference. Do not retry that ID; check the native roster and worker reports. This error alone does not establish worker failure.'
  if (/task_id is required for wait action/i.test(output))
    return 'JCode needs the exact ID of a running background task. Check the native task list; swarm awaits use worker session IDs instead.'
}

export function ToolPartView({ part, occurrences = 1 }: ToolPartViewProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const toolName = (part.name || part.tool || '').replace(/_/g, ' ')
  const state = part.state as Record<string, unknown> || {}
  const output = formatOutput(state?.output || state?.error)
  const isError = !!state?.error || state?.status === 'error'
  const hint = expanded && isError ? toolErrorHint(output) : undefined
  const deniedRead = isError && /\bread(?:ing)?\b/i.test(toolName) &&
    /access (?:is )?denied|permission denied|os error 5\b|EACCES/i.test(output)
  const target = deniedRead ? part.targetPath ?? readTarget(part.args) : undefined
  const isRunning = state?.status === 'running'
  const isPending = state?.status === 'pending'

  return (
    <div className="my-px group/disclosure">
      <button
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-2.5 px-2.5 py-1.5 -mx-2.5 rounded-lg hover:bg-surface-secondary/50 transition-colors text-left"
      >
        {/* Status icon — compact */}
        <span className="shrink-0 w-4 h-4 flex items-center justify-center">
          {isPending ? (
            <span className="w-2 h-2 rounded-full bg-text-tertiary" />
          ) : isRunning ? (
            <span className="w-3 h-3 rounded-full border-2 border-accent/40 border-t-accent animate-spin" />
          ) : isError ? (
            <XCircle size={14} className="text-red-500" strokeWidth={2} />
          ) : (
            <CheckCircle2 size={14} className="text-green-500" strokeWidth={2} />
          )}
        </span>

        {/* Tool name + status label */}
        <span className="flex-1 min-w-0 flex items-center gap-1.5 text-[11px]">
          <span className={`font-semibold truncate ${isRunning ? 'text-accent' : 'text-text-secondary'}`}>
            {toolName}{occurrences > 1 ? ' ×' + occurrences : ''}
          </span>
          <span className={`shrink-0 text-[9px] font-medium ${isRunning ? 'text-accent/60' : isError ? 'text-red-500/60' : 'text-green-500/60'}`}>
            {isPending ? 'queued' : isRunning ? '…' : isError ? 'failed' : 'done'}
          </span>
        </span>

        {/* Collapse chevron */}
        <ChevronDown
          size={12}
          className={`shrink-0 text-text-quaternary transition-transform ${expanded ? 'rotate-180' : ''} opacity-0 group-hover/disclosure:opacity-100`}
        />
      </button>

      {/* Expanded content */}
      {expanded && output && (
        <div className="pl-6 animate-fade-in">
          <div className="rounded-lg bg-surface-secondary/30 border border-border-light/40 overflow-hidden">
            {['delegate_task', 'delegate_parallel', 'run_subagent'].includes(part.name || part.tool || '') ? (
              <SubagentPanel part={part} />
            ) : (
              <div className="p-3">
                <div className="flex items-center justify-between mb-1.5">
                  <span className={`text-[9px] font-semibold uppercase tracking-wide ${isError ? 'text-red-500' : 'text-text-tertiary'}`}>
                    {isError ? t('chat.parts.error', 'Error') : t('chat.parts.result', 'Result')}
                  </span>
                  <CopyButton text={target ? target + '\n' + output : output} />
                </div>
                {deniedRead && (
                  <div className="mb-2 text-xs text-text-secondary">
                    <p className="break-all select-text">{target || 'JCode did not report the file path.'}</p>
                    <p>Check whether the target is a folder or a file your Windows account can read.</p>
                  </div>
                )}
                {hint && <p className="mb-2 text-xs text-text-secondary">{hint}</p>}
                <pre className={`font-mono text-[11px] leading-relaxed whitespace-pre-wrap max-h-[200px] overflow-y-auto rounded-lg p-2.5 ${
                  isError ? 'bg-red-500/5 text-red-500/90' : 'bg-surface text-text-secondary border border-border-light/40'
                }`}>
                  {output}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
