export const presets = {
  compact: { label: 'Compact', step: -2 },
  small: { label: 'Small', step: -1 },
  default: { label: 'Default', step: 0 },
  large: { label: 'Large', step: 1 },
  largest: { label: 'Extra large', step: 2 },
}

export const textLevels = [
  { key: 'caption', label: 'Captions and status', base: 11, min: 9, max: 18 },
  { key: 'label', label: 'Labels and worker names', base: 12, min: 9, max: 18 },
  { key: 'control', label: 'Controls and panel headings', base: 13, min: 10, max: 20 },
  { key: 'body', label: 'Chat messages', base: 16, min: 11, max: 26 },
  { key: 'title', label: 'Page titles', base: 22, min: 14, max: 36 },
] as const

export type TextSize = keyof typeof presets
type Level = typeof textLevels[number]
export type TextOverrides = Partial<Record<Level['key'], number>>
type Preferences = { textSize: TextSize; textOverrides: TextOverrides }

export function pixels(level: Level, { textSize, textOverrides }: Preferences) {
  const value = textOverrides?.[level.key]
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(level.min, Math.min(level.max, Math.round(value)))
  }
  return level.base + (presets[textSize]?.step ?? 0)
}

export function applyTypography(root: HTMLElement, preferences: Preferences) {
  for (const level of textLevels) {
    root.style.setProperty('--type-' + level.key, pixels(level, preferences) + 'px')
  }
}
