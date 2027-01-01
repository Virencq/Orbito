// Detect sustained, low-variety promises of action between ACP tool events.
// Keep only short normalized intent keys and a bounded fragment across chunks.
const WINDOW_SIZE = 16
const MAX_NON_MATCH = 3
const ACTION_PREFIX = /^(?:let me|i['’]ll|i will) (?:(?:also|now|just|first|then|quickly|directly|still|actually) )*(check|call|search|try|do|proceed|cancel|run|inspect|look|verify|use|start|list|query|find|locate|fetch|open|read|write|create|update|build|craft|ensure|test|probe|restart|format|show|execute)\b(.*)$/
const TRAILING_CLAUSE = /\s+(?:in (?:parallel|one)\b.*|with (?:no|action)\b.*|(?:which|since|while|using|without|and|or)\b.*|to (?:see|find|check|get|reveal)\b.*|by \w+ing\b.*)$/
const NOISE_WORDS = new Set(['the', 'a', 'an', 'for', 'of', 'on', 'now', 'again', 'already', 'also', 'just', 'first', 'then', 'tool', 'tools', 'parallel'])

function normalizeIntent(sentence: string): string | null {
  if (sentence.length > 140) return null
  const match = ACTION_PREFIX.exec(sentence)
  if (!match) return null
  const verb = match[1]
  const rest = match[2].replace(TRAILING_CLAUSE, '').trim()
  const tokens = rest
    ? rest.split(/\s+/).filter((word) => word && !NOISE_WORDS.has(word))
    : []
  return tokens.length ? verb + ' ' + tokens.join(' ') : verb
}

function isLowVariety(recent: string[]): boolean {
  if (recent.length < WINDOW_SIZE) return false
  const counts = new Map<string, number>()
  let maxCount = 0
  for (const intent of recent) {
    const next = (counts.get(intent) ?? 0) + 1
    counts.set(intent, next)
    if (next > maxCount) maxCount = next
  }
  const unique = counts.size
  return unique <= 5 || (unique <= 10 && maxCount >= 4)
}

export function narrationGuard() {
  const recent: string[] = []
  let misses = 0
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
    misses = 0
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
      const intent = normalizeIntent(sentence)
      if (!intent) {
        misses++
        if (misses > MAX_NON_MATCH) recent.length = 0
        continue
      }
      misses = 0
      recent.push(intent)
      if (recent.length > WINDOW_SIZE) recent.shift()
      if (isLowVariety(recent)) return true
    }
    return false
  }

  return { feed, reset }
}
