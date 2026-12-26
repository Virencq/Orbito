// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TextSizeSetting } from '../src/components/settings/TextSizeSetting'
import { useAppStore } from '../src/stores/appStore'
import { applyTypography, textLevels } from '../src/config/typography'

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.getState().setTextSize('default')
})
afterEach(() => {
  cleanup()
  vi.clearAllTimers()
  vi.useRealTimers()
})

function appliedSizes() {
  const root = document.createElement('div')
  applyTypography(root, useAppStore.getState())
  return textLevels.map(({ key }) => root.style.getPropertyValue('--type-' + key))
}

it('preserves presets and saves the chosen size alongside the theme', () => {
  render(<TextSizeSetting />)
  const select = screen.getByLabelText('Text size')
  expect(select).toHaveValue('default')
  expect(screen.getAllByRole('option')).toHaveLength(5)
  const theme = useAppStore.getState().theme
  fireEvent.change(select, { target: { value: 'compact' } })
  expect(appliedSizes()).toEqual(['9px', '10px', '11px', '14px', '20px'])
  vi.advanceTimersByTime(600)
  expect(JSON.parse(localStorage.getItem('snotra-storage')!).state).toMatchObject({ textSize: 'compact', theme })
})

it('changes only selected levels, saves overrides and resets all five', () => {
  render(<TextSizeSetting />)
  const select = screen.getByLabelText('Text size')
  fireEvent.change(select, { target: { value: 'large' } })
  fireEvent.change(screen.getByRole('slider', { name: 'Captions and status' }), { target: { value: '9' } })
  fireEvent.change(screen.getByRole('slider', { name: 'Chat messages' }), { target: { value: '20' } })
  expect(select).toHaveValue('custom')
  expect(appliedSizes()).toEqual(['9px', '13px', '14px', '20px', '23px'])
  vi.advanceTimersByTime(600)
  expect(JSON.parse(localStorage.getItem('snotra-storage')!).state.textOverrides).toEqual({ caption: 9, body: 20 })
  fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
  expect(select).toHaveValue('default')
  expect(appliedSizes()).toEqual(['11px', '12px', '13px', '16px', '22px'])
  expect(useAppStore.getState().textOverrides).toEqual({})
})
