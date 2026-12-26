// Exact, bounded intent rules. Never execute commands or rewrite user text.
const KEY = 'orbito.smart-prompt.v1'
export function smartPromptEnabled(): boolean {
  try { return localStorage.getItem(KEY) === 'true' } catch { return false }
}
export function setSmartPromptEnabled(enabled: boolean): void {
  localStorage.setItem(KEY, String(enabled))
}
const rules: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:check |show )?(?:installed |local )?jcode (?:cli )?version$/i, 'Inspect the installed JCode CLI using jcode --version; use the local executable on PATH. No external release lookup.'],
  [/^(?:check |show )?(?:latest jcode version|jcode latest version)$/i, 'Check the latest published JCode release, distinguishing it from the installed version.'],
  [/^(?:check|show) (?:ram|memory|cpu|disk|system info)$/i, 'Inspect this local computer using read-only OS commands.'],
  [/^(?:check|show) (?:git|branch|git status|repository status)$/i, 'Inspect the active working directory repository and branch using read-only Git commands; do not change branches.'],
  [/^(?:check|show|list) mcp(?: servers)?$/i, 'Inspect existing local MCP configuration and available connection status. Preserve credentials and do not reconnect unnecessarily.'],
  [/^(?:build it|build project|build the project)$/i, 'Use the active project and its existing documented build command. Do not invent a build system.'],
  [/^(?:fix errors|fix build errors)$/i, 'Inspect actual current project diagnostics first; make targeted fixes and verify them.'],
  [/^(?:check performance|profile performance)$/i, 'Inspect relevant local project metrics and existing profiling tools before proposing changes. Distinguish measured results from estimates.'],
  [/^(?:update repo|update repository)$/i, 'Identify the active repository and branch, inspect working-tree changes and upstream before updating. Preserve local changes and normal approval requirements.'],
]
export function resolveSmartPrompt(text: string): string {
  if (text.length > 120 || /[\r\n]/.test(text)) return ''
  const normalized = text.trim().replace(/[?.!]$/, '').replace(/\s+/g, ' ')
  return rules.find(([pattern]) => pattern.test(normalized))?.[1] ?? ''
}
