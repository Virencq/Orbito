import { describe, expect, it } from 'vitest'
import i18n from '../src/i18n'

function flattenLeafValues(value: unknown): unknown[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.values(value as Record<string, unknown>).flatMap(flattenLeafValues)
  }
  return [value]
}

describe('English-only i18n configuration', () => {
  const resources = i18n.options.resources as Record<string, { translation: Record<string, unknown> }>
  const english = resources.en.translation

  it('registers English as the only application locale', () => {
    expect(i18n.options.lng).toBe('en')
    expect(i18n.options.fallbackLng).toEqual(['en'])
    expect(i18n.options.supportedLngs).toContain('en')
    expect(i18n.options.supportedLngs).not.toContain('zh')
    expect(Object.keys(resources)).toEqual(['en'])
  })

  it('contains only non-empty English translation strings', () => {
    const values = flattenLeafValues(english)
    expect(values.length).toBeGreaterThan(0)
    for (const value of values) {
      expect(typeof value).toBe('string')
      expect((value as string).trim().length).toBeGreaterThan(0)
    }
    expect(JSON.stringify(english)).not.toMatch(/[\u3400-\u9fff]/)
  })

  it('defines every static dotted t() key referenced in src/', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const defined = new Set<string>()
    const collectKeys = (obj: Record<string, unknown>, prefix = '') => {
      for (const [key, value] of Object.entries(obj)) {
        const next = prefix ? `${prefix}.${key}` : key
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          collectKeys(value as Record<string, unknown>, next)
        } else {
          defined.add(next)
        }
      }
    }
    collectKeys(english)

    const missing: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.(ts|tsx)$/.test(entry.name) && full !== path.join('src', 'i18n.ts')) {
          const content = fs.readFileSync(full, 'utf8')
          for (const match of content.matchAll(/(?<![a-zA-Z0-9_])t\(\s*['"]([a-zA-Z0-9_.-]+)['"]([^)\n]*)/g)) {
            const [, key, rest] = match
            if (key.includes('.') && !defined.has(key) && !rest.includes('defaultValue') && !/^,\s*['"]/.test(rest)) {
              missing.push(`${full}: ${key}`)
            }
          }
        }
      }
    }
    walk('src')
    expect(missing).toEqual([])
  })
})
