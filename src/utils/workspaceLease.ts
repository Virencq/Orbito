import { normalizeProjectPath } from './projectPaths'

type Kind = 'foreground' | 'scheduled'
type Lease = { kind: Kind; paths: string[]; active: () => boolean }
const leases = new Set<Lease>()

export function workspacePathsConflict(left: readonly string[], right: readonly string[]): boolean {
  const normalize = (paths: readonly string[]) => paths.map(normalizeProjectPath).filter(Boolean)
  const a = normalize(left), b = normalize(right)
  if (!a.length || !b.length) return true
  return a.some(x => b.some(y => x === '/' || y === '/' || x === y ||
    x.startsWith(y + '/') || y.startsWith(x + '/') ||
    [x, y].some(p => p.split('/').includes('..') || p.startsWith('//?/'))))
}

// This only coordinates UI-triggered operations; JCode still owns execution.
// Unknown workspaces conservatively conflict. No polling or background jobs.
export function acquireWorkspace(kind: Kind, paths: string[], lingering: () => boolean = () => false): (() => void) | undefined {
  for (const lease of leases) if (!lease.active()) leases.delete(lease)
  if ([...leases].some(lease => lease.kind !== kind && workspacePathsConflict(lease.paths, paths))) return undefined
  let running = true
  const lease = { kind, paths, active: () => running || lingering() }
  leases.add(lease)
  return () => {
    running = false
    if (!lingering()) leases.delete(lease)
  }
}
