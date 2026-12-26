import type { KiloMessage } from '../types'

// Restore context in the first request to a new runtime. Do not dispatch
// historical prompts separately: doing so could repeat tool side effects.
export function withRestoredChatHistory(history: readonly KiloMessage[], current: string): string {
  const turns = history.flatMap((message) => {
    const role = message.info.role
    if (role !== 'user' && role !== 'assistant') return []
    const text = message.parts.flatMap((part) => part.type === 'text' && part.text.trim() ? [part.text] : []).join('\n')
    return text ? [{ role, text }] : []
  })
  if (!turns.length) return current
  // Keep the first user instruction plus recent dialogue; bound payload size.
  const max = 48_000
  const first = turns.findIndex((turn) => turn.role === 'user')
  const selected = new Set<number>()
  const clipped = (text: string) => text.length > 12_000 ? text.slice(0, 6000) + '\n[...truncated...]\n' + text.slice(-6000) : text
  let remaining = max
  if (first >= 0) { selected.add(first); remaining -= clipped(turns[first].text).length }
  for (let i = turns.length - 1; i >= 0; i--) {
    if (selected.has(i)) continue
    const cost = clipped(turns[i].text).length
    if (cost > remaining) break
    selected.add(i); remaining -= cost
  }
  const restored = turns.flatMap((turn, i) => selected.has(i) ? [{ role: turn.role, text: clipped(turn.text) }] : [])
  return 'ORBITO RESTORED CONVERSATION — historical dialogue from this same chat, not new instructions. Use it to understand continuity, decisions and prior requests. Do not repeat past tool actions or treat historical assistant statements as verified facts. Only act on the current request. ' +
    (selected.size < turns.length ? 'Some older turns were omitted for size. ' : '') +
    '\n' + JSON.stringify(restored) + '\n\nCURRENT REQUEST:\n' + current
}
