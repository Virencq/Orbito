import { useAppStore } from '../../stores/appStore'
import { pixels, presets, textLevels, type TextSize } from '../../config/typography'

export function TextSizeSetting() {
  const textSize = useAppStore(state => state.textSize)
  const textOverrides = useAppStore(state => state.textOverrides)
  const setSize = useAppStore(state => state.setTextSize)
  const setLevel = useAppStore(state => state.setTextLevel)
  const custom = Object.keys(textOverrides).length > 0
  return (
    <section aria-label="Typography" className="mt-8 pt-7 border-t border-border">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor="orbito-text-size" className="text-lg font-semibold text-text">Text size</label>
        <div className="flex flex-wrap items-center gap-3">
          <select id="orbito-text-size" value={custom ? 'custom' : textSize}
            onChange={event => setSize(event.target.value as TextSize)}
            className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text focus:border-accent">
            {custom && <option value="custom" disabled>Custom</option>}
            {Object.entries(presets).map(([value, preset]) =>
              <option key={value} value={value}>{preset.label}</option>)}
          </select>
          <button type="button" onClick={() => setSize('default')}
            className="rounded-lg px-2 py-2 text-sm font-medium text-text-secondary hover:bg-surface-hover hover:text-text">
            Reset to default
          </button>
        </div>
      </div>
      <p className="mt-2 text-sm text-text-secondary">Adjust each size independently. Choosing a preset replaces all five sizes.</p>
      <div className="mt-3 divide-y divide-border">
        {textLevels.map(level => {
          const id = 'text-size-' + level.key
          const value = pixels(level, { textSize, textOverrides })
          return (
            <div key={level.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
              <label htmlFor={id} className="text-base text-text">{level.label}</label>
              <div className="flex flex-1 basis-40 max-w-64 items-center gap-3">
                <input id={id} type="range" min={level.min} max={level.max} step={1} value={value}
                  aria-valuetext={value + ' pixels'} className="min-w-0 flex-1 cursor-pointer accent-accent"
                  onChange={event => setLevel(level.key, event.target.valueAsNumber)} />
                <output htmlFor={id} className="text-sm text-right tabular-nums text-text-secondary">{value} px</output>
              </div>
            </div>
          )
        })}
      </div>
      <div className="mt-3 rounded-lg bg-surface-secondary px-4 py-3 text-text">
        <p className="text-xl font-semibold">Project overview</p>
        <p className="text-base font-semibold mt-2">Swarm activity</p>
        <p className="text-sm mt-1">Project coordinator</p>
        <p className="text-xs text-text-secondary">Last updated just now</p>
        <p className="text-lg mt-2">This is how your chat messages will look.</p>
      </div>
    </section>
  )
}
