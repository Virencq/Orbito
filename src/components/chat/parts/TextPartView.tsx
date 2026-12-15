import { shouldUseDocumentLayout } from '../shared/markdownLayout'
import { SmoothStream } from '../shared/SmoothStream'

interface TextPartViewProps {
  text: string
  isStreaming?: boolean
}

export function TextPartView({ text, isStreaming = false }: TextPartViewProps) {
  if (!text) return null

  // Streaming uses plain text; defer full-document layout classification.
  const isDocument = !isStreaming && shouldUseDocumentLayout(text)

  return (
    <div className={isDocument ? '' : 'min-w-0'}>
      <SmoothStream text={text} isStreaming={isStreaming} />
      {isStreaming && (
        <span className="shimmer-cursor" />
      )}
    </div>
  )
}
