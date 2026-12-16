import { useEffect, useState } from 'react'
import { FULLSCREEN_KEY, keys } from '@/lib/appkeys'
import { shell } from '@/lib/shell'

export function WindowControls() {
  const [maximized, setMaximized] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => {
    let active = true
    void shell.showCustomFrame().catch(() => {})
    const read = () => {
      void Promise.all([shell.isMaximized(), shell.isFullscreen()]).then(([max, full]) => {
        if (active) { setMaximized(max); setFullscreen(full) }
      }).catch(() => {})
    }
    read()
    window.addEventListener('resize', read)
    window.addEventListener('caprock:window-state', read)
    return () => {
      active = false
      window.removeEventListener('resize', read)
      window.removeEventListener('caprock:window-state', read)
    }
  }, [])
  const fullLabel = fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'
  const maxLabel = maximized ? 'Restore window' : 'Maximize window'
  return (
    <div className="app-window-controls" role="group" aria-label="Window controls">
      <button type="button" aria-label={fullLabel} title={`${fullLabel} (${keys(FULLSCREEN_KEY)})`} onClick={() => void shell.toggleFullscreen().catch(() => {})}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d={fullscreen ? 'M2 6h4V2m8 4h-4V2m4 8h-4v4m-8-4h4v4' : 'M6 3H3v3m7-3h3v3m0 4v3h-3m-4 0H3v-3'} /></svg>
      </button>
      {!fullscreen && <>
        <button type="button" aria-label="Minimize window" title="Minimize window" onClick={() => void shell.minimize().catch(() => {})}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg>
        </button>
        <button type="button" aria-label={maxLabel} title={maxLabel} onClick={() => void shell.toggleMaximize().catch(() => {})}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d={maximized ? 'M6 5V3h7v7h-2M3 6h7v7H3z' : 'M3 3h10v10H3z'} /></svg>
        </button>
        <button type="button" aria-label="Close window" title="Close window" data-window-close onClick={() => void shell.close().catch(() => {})}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 3 10 10M13 3 3 13" /></svg>
        </button>
      </>}
    </div>
  )
}
