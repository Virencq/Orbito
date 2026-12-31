// Detect sustained, low-variety promises of action between ACP tool events.
// Keep only short complete sentences and a bounded fragment across chunks.
export function narrationGuard() {
  const recent: string[] = []
  let fragment = ''
  let fenced = false
  let ticks = 0

  function reset() {
    recent.length = 0
    fragment = ''
    ticks = 0
  }

  function feed(delta: string) {
    for (const ch of delta) {
      ticks = ch === '`' ? ticks + 1 : 0
      if (ticks === 3) {
        fenced = !fenced
        reset()
        continue
      }
      if (fenced) continue
      if (!/[.!?:\n]/.test(ch)) {
        if (fragment.length <= 160) fragment += ch
        continue
      }
      const sentence = fragment.trim().toLowerCase().replace(/\s+/g, ' ')
      fragment = ''
      if (!sentence) continue
      if (sentence.length > 140 || !/^(?:let me|i['’]ll|i will) (?:check|call|search|try|do|proceed|cancel|run|inspect|look|verify|use|start|list)\b/.test(sentence)) {
        recent.length = 0
        continue
      }
      recent.push(sentence)
      if (recent.length > 16) recent.shift()
      if (recent.length === 16 && new Set(recent).size <= 5) return true
    }
    return false
  }

  return { feed, reset }
}
