// A failed JCode bg lookup for an await-session reference is not a worker result.
export function isMissingSwarmAwait(text: string): boolean {
  return /\bTask not found:\s*await-session_[\w-]+/i.test(text)
}

// Native ACP ToolDone carries both rawOutput.error and a text content block.
// Some versions only expose the error in content. Never classify successful
// tool output that happens to quote the same diagnostic.
export function isFailedSwarmAwaitUpdate(update: any): boolean {
  if ((update?.sessionUpdate ?? update?.type) !== 'tool_call_update') return false
  const rawError = update.rawOutput?.error
  if (update.status !== 'failed' && !rawError) return false
  const errorText = typeof rawError === 'string' ? rawError
    : typeof rawError?.message === 'string' ? rawError.message : ''
  return isMissingSwarmAwait(errorText) ||
    (typeof update.rawOutput?.output === 'string' && isMissingSwarmAwait(update.rawOutput.output)) ||
    (Array.isArray(update.content) && update.content.some((item: any) => {
      const text = item?.content?.text ?? item?.text
      return typeof text === 'string' && isMissingSwarmAwait(text)
    }))
}
