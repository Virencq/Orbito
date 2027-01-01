import { createContext, useContext } from 'react'
import { formatTokens, sessionUsage, type TokenUsage } from '../../../utils/tokenUsage'

export const SessionUsage = createContext<ReturnType<typeof sessionUsage> | undefined>(undefined)

export function UsageCounters({ tokens, contextUsed, isStreaming }: { tokens?: TokenUsage; contextUsed?: number; isStreaming: boolean }) {
  return <>
    {tokens && <>
      <span className="tabular-nums" title="Actual input tokens reported by JCode (cache counts reported separately)">↑ {formatTokens(tokens.input)}</span>
      <span className="tabular-nums" title="Actual output tokens reported by JCode">↓ {formatTokens(tokens.output)}</span>
    </>}
    {!tokens && <span className="text-text-tertiary">{isStreaming ? 'Usage pending' : 'Usage unavailable'}</span>}
    {contextUsed !== undefined && <span className="tabular-nums" title="Native context snapshot, not cumulative token usage">{isStreaming ? 'Context' : 'Last context'} ~{formatTokens(contextUsed)}</span>}
  </>
}

export function UsageDetails({ tokens, isStreaming }: { tokens?: TokenUsage; isStreaming: boolean }) {
  const session = useContext(SessionUsage)
  return <div className="space-y-1 px-3 py-2 text-xs text-text-secondary">
    <div>Turn usage: {tokens ? <>Input {formatTokens(tokens.input, true)} · Output {formatTokens(tokens.output, true)}</> : isStreaming ? 'Pending JCode final report' : 'Not reported by JCode (check installed JCode version and provider)'}</div>
    {session && <div>Saved chat usage: Input {formatTokens(session.tokens.input, true)} · Output {formatTokens(session.tokens.output, true)}{session.partial ? ' (partial reporting)' : ''}</div>}
    <div className="text-text-tertiary">Native coordinator totals, as reported. Live context and separate cache or worker usage are not added.</div>
  </div>
}
