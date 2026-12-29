// A narrow, explicit intent: never infer approval from arbitrary chat text.
export function parseMcpImport(text: string): { name: string; cwd?: string } | null {
  const match = /^(?:please\s+)?(?:add|import|register)\s+([a-z0-9_.-]+)\s+(?:as\s+(?:an?\s+)?(?:native\s+)?)?MCP(?:\s+server)?\s+from\s+Claude Desktop(?:\s+(?:with\s+)?(?:working directory|cwd)\s+(.+?))?\s*$/i.exec(text.trim());
  if (!match) return null;
  const cwd = match[2]?.trim().replace(/^"(.+)"$/, '$1');
  return { name: match[1], ...(cwd ? { cwd } : {}) };
}
