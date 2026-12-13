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
    return ['timeToFirstVisibleTextMs', 'timeToFirstOutputMs', 'dispatchInvokeMs'].map((key) => {
      const values: number[] = log
        .map((entry: any) => entry[key])
        .filter(Number.isFinite)
        .sort((a: number, b: number) => a - b)
      return (
        key +
        ' · ' +
        (values.length
          ? 'median ' +
            values[Math.floor(values.length / 2)] +
            ' ms · p95 ' +
            values[Math.ceil(values.length * 0.95) - 1] +
            ' ms · ' +
            values.length +
            ' samples'
          : 'no samples')
      )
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
