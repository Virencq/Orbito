// Detect sustained, low-variety promises of action between ACP tool events.
// Keep only short complete sentences and a bounded fragment across chunks.
export function narrationGuard() {
  const recent: string[] = []
  let fragment = ''
  let marker = ''
  let width = 0
  let indent = 0
  let run = ''
  let size = 0
  let prefix = true
  let trailingSpaceOnly = true
  let validOpener = true

  function reset() {
    recent.length = 0
    fragment = ''
  }

  function feed(delta: string) {
    for (const ch of delta) {
      if (ch === '\n') {
        if (!marker && size >= 3 && validOpener) {
          marker = run
          width = size
          reset()
        } else if (marker && run === marker && size >= width && trailingSpaceOnly) {
          marker = ''
          reset()
        }
        indent = size = 0
        run = ''
        prefix = trailingSpaceOnly = validOpener = true
      } else if (prefix && !size && ch === ' ' && indent < 3) {
        indent++
      } else if (prefix && (ch === '`' || ch === '~') && (!run || run === ch)) {
        run = ch
        size++
      } else {
        if (run === '`' && ch === run) validOpener = false
        prefix = false
        if (!/\s/.test(ch)) trailingSpaceOnly = false
      }
      if (marker || size >= 3) continue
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
