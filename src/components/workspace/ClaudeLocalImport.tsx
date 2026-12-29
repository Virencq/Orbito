import { planProjects } from '../../utils/projectMerge'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { categories, importLocal, prepare, projectInput, type Choices, type Scan } from './claudeMigration'

export function ClaudeLocalImport() {
  const [data, setData] = useState<Scan>()
  const [choices, setChoices] = useState<Choices>({
    projects: true,
    conversations: true,
    notes: false,
    skills: false,
    connectors: false,
  })
  const projects = useWorkspaceStore((s) => s.projects)
  const plan =
    data && choices.projects
      ? planProjects(
          projects,
          data.projects.map((p) => projectInput(p, true)),
        )
      : undefined
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const keys = Object.keys(categories) as (keyof Choices)[]
  const button = 'rounded-lg bg-[#bd572c] px-4 py-2 text-white text-xs disabled:opacity-50'
  async function run(importing: boolean) {
    setBusy(true)
    setStatus(importing ? 'Importing…' : 'Scanning local profiles…')
    try {
      if (importing && data) {
        setStatus(await importLocal(data, choices))
        setData(undefined)
      } else {
        setData(undefined)
        const scan = prepare(await invoke<Scan>('scan_claude_3p'))
        if (scan.roots.length) setData(scan)
        setStatus(
          !scan.roots.length
            ? 'No Claude-3p profile found for this user. Try an export below.'
            : scan.skipped
              ? scan.skipped + ' unreadable records or sessions without readable text skipped.'
              : '',
        )
      }
    } catch (error) {
      setStatus(
        (importing ? 'Import interrupted. Some items may already be saved. ' : 'Scan failed. ') + String(error),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-xl border border-border bg-surface p-5 space-y-3 text-[13px] text-text">
      <h5 className="font-semibold">Claude Desktop 3P on this computer</h5>
      <p className="text-text-tertiary">
        Scan local profiles without changing Claude. Review the categories before importing. Close Claude first for
        the most recent history.
      </p>
      <button className={button} disabled={busy} onClick={() => void run(false)}>
        Scan this computer
      </button>
      {data && (
        <>
          {data.roots.map((root) => (
            <div key={root} className="break-all text-xs text-text-tertiary">
              {root}
            </div>
          ))}
          {keys.map((k) => (
            <label key={k} className="flex items-center gap-2">
              <input
                type="checkbox"
                disabled={busy || !data[k].length}
                checked={!!data[k].length && choices[k]}
                onChange={(e) => setChoices({ ...choices, [k]: e.target.checked })}
              />
              {categories[k]} ({data[k].length})
            </label>
          ))}
          <p className="text-xs text-text-tertiary">
            Counts include existing items. Existing projects and messages are kept. Only import trusted
            instructions and skills. Shared Claude Code skills may also appear. Connector records here are disabled placeholders. Use Settings → MCP → Import Claude Desktop to register actual launch configurations in JCode.
          </p>
          {plan && (
            <details className="text-xs">
              <summary className="cursor-pointer">
                {plan.matched} matched · {plan.created} new · {plan.skipped} conflicts skipped
              </summary>
              <div className="max-h-48 overflow-auto py-2">
                {plan.preview.map(({ source, match, reason }) => (
                  <p key={source.id} className="py-1 break-all">
                    {source.name} →{' '}
                    {match
                      ? match.name + ' (' + reason + ')'
                      : reason === 'new'
                        ? 'New project'
                        : 'Skipped, multiple matches or different folders'}
                  </p>
                ))}
              </div>
              <p>Use Projects → Merge duplicates to repair earlier imports.</p>
            </details>
          )}
          {choices.skills && <p className="break-words">{data.skills.join(', ')}</p>}
          <button
            className={button}
            disabled={busy || !keys.some((k) => choices[k] && data[k].length)}
            onClick={() => void run(true)}
          >
            Import selected
          </button>
          <button
            className="ml-3"
            disabled={busy}
            onClick={() => {
              setData(undefined)
              setStatus('')
            }}
          >
            Cancel
          </button>
        </>
      )}
      <div role="status" className="break-words">
        {status}
      </div>
    </div>
  )
}
