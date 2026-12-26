import { useState } from 'react'
import { ExternalLink } from 'lucide-react'

function encodePlantUMLText(source: string): string {
  const bytes = new TextEncoder().encode(source)
  let hex = '~h'
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

interface PlantUMLBlockProps {
  code: string
}

export function PlantUMLBlock({ code }: PlantUMLBlockProps) {
  const [externalEnabled, setExternalEnabled] = useState(false)
  const [error, setError] = useState(false)

  const imageUrl = externalEnabled
    ? `https://www.plantuml.com/plantuml/svg/${encodePlantUMLText(code)}`
    : ''

  if (externalEnabled && !error) {
    return (
      <div className="my-3 p-4 rounded-xl bg-[var(--color-surface)] border border-[var(--color-border)] overflow-x-auto">
        <img
          src={imageUrl}
          alt="PlantUML Diagram"
          referrerPolicy="no-referrer"
          className="max-w-full h-auto"
          onError={() => setError(true)}
        />
      </div>
    )
  }

  return (
    <div className="my-3 p-4 rounded-xl bg-[var(--color-surface)] border border-[var(--color-border)]">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]">
          PlantUML diagram (external rendering disabled)
        </span>
        {!error ? (
          <button
            type="button"
            onClick={() => setExternalEnabled(true)}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] px-2 py-1 text-[11px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
            title="Sends diagram source to plantuml.com"
          >
            <ExternalLink size={12} /> Render via plantuml.com
          </button>
        ) : (
          <span className="text-[11px] text-[var(--color-error)]">External render failed</span>
        )}
      </div>
      <pre className="text-[11px] text-[var(--color-text-secondary)] font-mono whitespace-pre-wrap break-words">{code}</pre>
    </div>
  )
}
