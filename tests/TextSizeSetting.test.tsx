// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TextSizeSetting } from '../src/components/settings/TextSizeSetting'
import { useAppStore } from '../src/stores/appStore'

it('defaults to the middle size and saves the chosen size alongside the theme', () => {
  vi.useFakeTimers()
  try {
    render(<TextSizeSetting />)
    const select = screen.getByLabelText('Text size')
    expect(select).toHaveValue('default')
    expect(screen.getAllByRole('option')).toHaveLength(5)
    const theme = useAppStore.getState().theme
    fireEvent.change(select, { target: { value: 'compact' } })
    expect(useAppStore.getState().textSize).toBe('compact')
    vi.advanceTimersByTime(600)
    expect(JSON.parse(localStorage.getItem('snotra-storage')!).state).toMatchObject({ textSize: 'compact', theme })
  } finally {
    vi.useRealTimers()
  }
})
