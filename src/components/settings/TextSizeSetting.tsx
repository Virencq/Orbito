import { useAppStore, type TextSize } from '../../stores/appStore'

const sizes: Record<TextSize, string> = {
  compact: 'Compact',
  small: 'Small',
  default: 'Default',
  large: 'Large',
  largest: 'Extra large',
}

export function TextSizeSetting() {
  const size = useAppStore(state => state.textSize)
  const setSize = useAppStore(state => state.setTextSize)
  return (
    <div className="mt-8 pt-7 border-t border-border">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor="orbito-text-size" className="text-lg font-semibold text-text">Text size</label>
        <select id="orbito-text-size" value={size} onChange={event => setSize(event.target.value as TextSize)}
          className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text focus:border-accent">
          {Object.entries(sizes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="mt-3 rounded-lg bg-surface-secondary px-4 py-3">
        <p className="text-sm font-semibold text-text">Project overview</p>
        <p className="text-lg text-text mt-1">This is how your chat messages will look.</p>
        <p className="text-xs text-text-secondary mt-1">Changes apply immediately across Orbito.</p>
      </div>
    </div>
  )
}
