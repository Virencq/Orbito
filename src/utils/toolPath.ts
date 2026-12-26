// Keep diagnostics narrow. Tool arguments may also contain credentials or file contents.
export function readTarget(input: unknown, locations?: unknown): string | undefined {
  if (typeof input === 'string' && input.trimStart().startsWith('{')) {
    try { input = JSON.parse(input) } catch { input = undefined }
  }
  const fields = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const paths = [fields.file_path, fields.filePath, fields.path, fields.filename, fields.file]
  if (Array.isArray(locations)) {
    for (const entry of locations) paths.push(entry?.path)
  }
  for (const path of paths) {
    if (typeof path !== 'string' || !path.trim() || /[\r\n\0]/.test(path)) continue
    if (/^[a-z][\w+.-]*:\/\//i.test(path) && !/^file:\/\//i.test(path)) continue
    return path
  }
}
