import type { KiloMessage } from '../types'

export type TokenUsage = { input?: number; output?: number }

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

// The final ACP response already aggregates all model calls for this turn.
// usage_update.used is a context snapshot, never an incremental token charge.
export function turnUsage(usage?: { inputTokens?: unknown; outputTokens?: unknown }): TokenUsage | undefined {
  const input = count(usage?.inputTokens)
  const output = count(usage?.outputTokens)
  return input === undefined && output === undefined ? undefined : { input, output }
}

export function sessionUsage(messages: KiloMessage[]) {
  const tokens: TokenUsage = {}
  let partial = false
  for (const { info } of messages) {
    if (info.role !== 'assistant') continue
    for (const key of ['input', 'output'] as const) {
      const value = count(info.tokens?.[key])
      if (value === undefined) partial = true
      else tokens[key] = (tokens[key] ?? 0) + value
    }
  }
  return { tokens, partial }
}

export function formatTokens(value?: number, exact = false): string {
  if (count(value) === undefined) return '—'
  return new Intl.NumberFormat('en-US', exact ? {} : {
    notation: 'compact', maximumFractionDigits: 1,
  }).format(value!)
}
