import { useCallback, useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

function displayPath(path: string) {
  if (path.startsWith('\\\\?\\UNC\\')) return '\\\\' + path.slice(8)
  if (path.startsWith('\\\\?\\') && /^[a-z]:/i.test(path.slice(4))) return path.slice(4)
  return path
}

export function ProjectFolderAccessSettings() {
  const [folders, setFolders] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setFolders(await invoke<string[]>('list_project_folder_grants'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void reload() }, [reload])

  const forget = async (path: string) => {
    setBusy(path)
    setError('')
    try {
      await invoke('forget_project_folder_grant', { path })
      setFolders(current => current.filter(folder => folder !== path))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="rounded-xl border border-border bg-surface p-5">
      <h4 className="text-[15px] font-semibold text-text">Saved folder access</h4>
      <p className="mt-1 text-[12px] leading-5 text-text-tertiary">
        Folders explicitly approved through Orbito's native confirmation are remembered across restarts.
        Forget a folder to require approval again. Folder selections made in this launch may remain accessible until restart.
        JCode tool permissions are separate.
      </p>
      {loading ? <p className="mt-3 text-xs text-text-tertiary">Loading…</p> : folders.length === 0 ? (
        <p className="mt-3 text-xs text-text-tertiary">No saved folder approvals.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
          {folders.map(path => (
            <li key={path} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <span className="min-w-0 break-all font-mono text-xs text-text-secondary">{displayPath(path)}</span>
              <button type="button" disabled={busy !== null} onClick={() => void forget(path)}
                className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs text-text-secondary hover:bg-surface-secondary disabled:opacity-50">
                {busy === path ? 'Forgetting…' : 'Forget'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="mt-3 text-xs text-red-500">{error}</p>}
    </section>
  )
}
