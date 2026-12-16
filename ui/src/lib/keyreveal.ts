/**
 * The app's other key chips appear after Alt is held alone for a moment.
 * Pressing another key, releasing Alt or leaving the window hides them.
 */

/** How long Alt is held alone before the chips show, in ms. */
export const REVEAL_DELAY_MS = 450

const ATTR = 'data-show-keys'
const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'])

/** Starts listening; returns the way to stop. Safe to call more than once. */
export function installKeyReveal(root: HTMLElement = document.documentElement, delay = REVEAL_DELAY_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const hide = () => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    root.removeAttribute(ATTR)
  }
  const down = (e: KeyboardEvent) => {
    if (!MODIFIERS.has(e.key)) { hide(); return }
    // AltGr arrives as Ctrl+Alt on Windows layouts: a character, not a reveal.
    if (e.key === 'AltGraph' || e.metaKey || e.ctrlKey || e.shiftKey) { hide(); return }
    if (!e.altKey || timer !== undefined || root.hasAttribute(ATTR)) return
    timer = setTimeout(() => { timer = undefined; root.setAttribute(ATTR, '') }, delay)
  }
  const up = (e: KeyboardEvent) => {
    if (e.key === 'Alt' || !e.altKey) hide()
  }
  window.addEventListener('keydown', down, true)
  window.addEventListener('keyup', up, true)
  window.addEventListener('blur', hide)
  window.addEventListener('pointerdown', hide, true)
  return () => {
    hide()
    window.removeEventListener('keydown', down, true)
    window.removeEventListener('keyup', up, true)
    window.removeEventListener('blur', hide)
    window.removeEventListener('pointerdown', hide, true)
  }
}
