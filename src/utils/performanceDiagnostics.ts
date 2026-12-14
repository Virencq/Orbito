/**
 * Lightweight, local-only performance diagnostics.
 * Records timings without prompt text, message contents, credentials, or file paths.
 * Entries are kept in localStorage so production timings survive app restarts.
 */
const STORAGE_KEY = 'cowork-performance-diagnostics'
const MAX_ENTRIES = 250

export function recordPerformance(phase: string, details: Record<string, string | number | boolean | null> = {}) {
  const entry = { at: new Date().toISOString(), elapsedMs: Math.round(performance.now()), phase, ...details }
  pending.push(entry)
  if (!timer) timer = setTimeout(flush, 1500)
}
let pending: Record<string, unknown>[] = []
let timer: ReturnType<typeof setTimeout> | undefined
export function flush() {
  clearTimeout(timer)
  timer = undefined
  if (!pending.length) return
  try {
    const previous = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([...(Array.isArray(previous) ? previous : []), ...pending].slice(-MAX_ENTRIES)),
    )
  } catch {
  } finally {
    pending = []
  }
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flush)
export function timings(): string[] {
  flush()
  try {
    const log = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    if (!Array.isArray(log)) return ['Diagnostics unavailable']
    const metrics: { label: string; key: string; phase?: string }[] = [
      { label: 'timeToFirstVisibleTextMs', key: 'timeToFirstVisibleTextMs' },
      { label: 'timeToFirstOutputMs', key: 'timeToFirstOutputMs' },
      { label: 'dispatchInvokeMs', key: 'dispatchInvokeMs' },
      { label: 'User message save', key: 'durationMs', phase: 'prompt.user-message-save.complete' },
      { label: 'History ready', key: 'durationMs', phase: 'prompt.history-ready' },
      { label: 'ACP session creation', key: 'durationMs', phase: 'prompt.jcode-session-create.complete' },
      { label: 'Context assembly', key: 'durationMs', phase: 'prompt.context-build.complete' },
      { label: 'Project protection', key: 'durationMs', phase: 'prompt.project-protection.complete' },
      { label: 'Stream listener ready', key: 'durationMs', phase: 'prompt.stream-subscription.ready' },
      { label: 'Global instructions', key: 'durationMs', phase: 'prompt.global-instructions.loaded' },
      { label: 'Assistant message save', key: 'durationMs', phase: 'prompt.assistant-message-save.complete' },
    ]
    return metrics.map(({ label, key, phase }) => {
      const values: number[] = log
        .filter((entry: any) => entry && (!phase || entry.phase === phase))
        .map((entry: any) => entry[key])
        .filter((value: unknown): value is number => typeof value === 'number' && Number.isFinite(value))
        .sort((a: number, b: number) => a - b)
      const middle = Math.floor(values.length / 2)
      const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
      return label + ' · ' + (values.length
        ? 'median ' + Math.round(median) + ' ms · p95 ' +
          values[Math.ceil(values.length * 0.95) - 1] + ' ms · ' + values.length + ' samples'
        : 'no samples')
    })
  } catch {
    return ['Diagnostics unavailable']
  }
}

export function startPerformanceTimer() {
  return performance.now()
}

export function elapsedPerformanceMs(startedAt: number) {
  return Math.round(performance.now() - startedAt)
}
