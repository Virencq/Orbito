import { lazy, Suspense } from 'react'

// Markdown stays lazy so it does not slow the initial app startup.
const Markdown = lazy(() => import('./Markdown').then((module) => ({ default: module.Markdown })))

interface SmoothStreamProps {
  text: string
  isStreaming: boolean
}

/** The ACP bridge already batches deltas; never delay them with a second typing queue. */
export function SmoothStream({ text, isStreaming }: SmoothStreamProps) {
  // Parsing the entire growing Markdown document for every delta is quadratic.
  // Paint native text immediately; render rich Markdown once the stream settles.
  if (isStreaming) {
    return <div className="whitespace-pre-wrap break-words" dir="auto">{text}</div>
  }
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap break-words">{text}</div>}>
      <Markdown isStreaming={isStreaming}>{text}</Markdown>
    </Suspense>
  )
}
