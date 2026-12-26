import { useMemo } from 'react'

interface HtmlPreviewBlockProps {
  code: string
}

const PREVIEW_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`

export function HtmlPreviewBlock({ code }: HtmlPreviewBlockProps) {
  const srcDoc = useMemo(() => {
    const trimmed = code.trim().toLowerCase()
    if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
      if (/<head[\s>]/i.test(code)) {
        return code.replace(/<head[^>]*>/i, (match) => `${match}${PREVIEW_CSP}`)
      }
      return `${PREVIEW_CSP}${code}`
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${PREVIEW_CSP}<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:16px;font-family:system-ui,sans-serif}</style></head><body>${code}</body></html>`
  }, [code])

  return (
    <div className="my-3 rounded-xl overflow-hidden border border-[var(--color-border)]">
      <div className="flex items-center justify-between px-4 py-2 bg-[var(--color-surface-secondary)] border-b border-[var(--color-border)]">
        <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-tertiary)]">
          Live Preview
        </span>
      </div>
      <iframe
        srcDoc={srcDoc}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="w-full bg-white"
        style={{ minHeight: 200, height: 'auto' }}
        title="HTML Preview"
      />
    </div>
  )
}
