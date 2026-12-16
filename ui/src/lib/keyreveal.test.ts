import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installKeyReveal } from './keyreveal'

describe('installKeyReveal', () => {
  let stop: () => void
  const root = () => document.documentElement
  const press = (key: string, mods: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, ...mods }))
  const release = (key: string, mods: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent('keyup', { key, ...mods }))

  beforeEach(() => {
    vi.useFakeTimers()
    stop = installKeyReveal(root(), 400)
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  it('shows the chips after Alt is held alone, and hides them when it is let go', () => {
    press('Alt', { altKey: true })
    vi.advanceTimersByTime(399)
    expect(root().hasAttribute('data-show-keys')).toBe(false)
    vi.advanceTimersByTime(1)
    expect(root().hasAttribute('data-show-keys')).toBe(true)
    release('Alt')
    expect(root().hasAttribute('data-show-keys')).toBe(false)
  })

  it('never flashes them for a chord typed at speed, Alt+K in the app', () => {
    press('Alt', { altKey: true })
    press('k', { altKey: true })
    vi.advanceTimersByTime(1000)
    expect(root().hasAttribute('data-show-keys')).toBe(false)
  })

  it('ignores AltGr, which types a character', () => {
    press('AltGraph', { ctrlKey: true, altKey: true })
    vi.advanceTimersByTime(1000)
    expect(root().hasAttribute('data-show-keys')).toBe(false)
  })

  it('hides them when the window loses focus', () => {
    press('Alt', { altKey: true })
    vi.advanceTimersByTime(500)
    window.dispatchEvent(new Event('blur'))
    expect(root().hasAttribute('data-show-keys')).toBe(false)
  })
})
