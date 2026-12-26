import { invoke } from '@tauri-apps/api/core'

export const PROJECT_INSTRUCTION_FILE_NAMES = ['AGENTS.md', 'CLAUDE.md', 'JCODE.md', 'jcode.md'] as const
export type ProjectInstructionFileName = typeof PROJECT_INSTRUCTION_FILE_NAMES[number]

function joinPath(directory: string, fileName: string): string {
  const separator = directory.includes('\\') ? '\\' : '/'
  return `${directory.replace(/[\\/]+$/, '')}${separator}${fileName}`
}

export interface ProjectInstructionFile {
  name: string
  path: string
  content: string
}

/**
 * Read every supported instruction file. Distinct files are retained even when
 * their contents differ so callers can show the sources and preserve each file.
 * Callers can de-duplicate prompt content separately while still showing every source.
 */
const pendingReads = new Map<string, Promise<ProjectInstructionFile[]>>()

export function readProjectInstructionFiles(directory: string): Promise<ProjectInstructionFile[]> {
  // Coalesce simultaneous panel and prompt requests. Never reuse a completed
  // read across prompts because editors outside Orbito may change instructions.
  const pending = pendingReads.get(directory)
  if (pending) return pending
  const read = loadInstructionFiles(directory).finally(() => {
    if (pendingReads.get(directory) === read) pendingReads.delete(directory)
  })
  pendingReads.set(directory, read)
  return read
}

async function loadInstructionFiles(directory: string): Promise<ProjectInstructionFile[]> {
  const uniqueFiles = PROJECT_INSTRUCTION_FILE_NAMES
    .map((name) => ({ name, path: joinPath(directory, name) }))
    .filter((file, index, files) =>
      files.findIndex((candidate) => candidate.path.toLowerCase() === file.path.toLowerCase()) === index,
    )

  // The files are independent optional reads. Run them concurrently to avoid
  // serializing four frontend-to-Rust IPC round trips on each prompt.
  const results = await Promise.all(uniqueFiles.map(async ({ name, path }): Promise<ProjectInstructionFile | null> => {
    try {
      const content = await invoke<string>('read_text_file', { path })
      const normalizedContent = content.trim()
      return normalizedContent ? { name, path, content: normalizedContent } : null
    } catch {
      // Missing optional instruction files are expected.
      return null
    }
  }))

  return results.filter((file): file is ProjectInstructionFile => file !== null)
}

/**
 * Save to an explicitly selected file when provided. Otherwise prefer the
 * shared AGENTS.md convention, then preserve an existing Claude/JCode file.
 */
export async function saveProjectInstructionFile(
  directory: string,
  content: string,
  selectedName?: string,
): Promise<ProjectInstructionFile> {
  const existing = await readProjectInstructionFiles(directory)
  const supportedName = selectedName && PROJECT_INSTRUCTION_FILE_NAMES.includes(selectedName as ProjectInstructionFileName)
    ? selectedName
    : undefined
  const targetName = supportedName
    ?? existing.find((file) => file.name.toLowerCase() === 'agents.md')?.name
    ?? existing.find((file) => file.name.toLowerCase() === 'claude.md')?.name
    ?? existing.find((file) => file.name.toLowerCase() === 'jcode.md')?.name
    ?? 'JCODE.md'
  const path = joinPath(directory, targetName)
  await invoke('write_text_file', { path, content })
  pendingReads.delete(directory)
  return { name: targetName, path, content }
}