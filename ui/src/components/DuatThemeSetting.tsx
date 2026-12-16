import { useEffect, useState } from 'react'
import { errText } from '@/lib/api'
import { duatCheckedAt, localDuatSource, onDuatUpdate, refreshDuatTheme } from '@/lib/duatTheme'

export function DuatThemeSetting() {
  const [checked, setChecked] = useState(duatCheckedAt)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => onDuatUpdate(() => { setChecked(duatCheckedAt()); setError('') }), [])
  if (!localDuatSource()) return null

  const refresh = async () => {
    setBusy(true)
    setError('')
    try { await refreshDuatTheme() }
    catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border px-3 py-2.5">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-fg">Duat · Style project</p>
        <p data-keep={checked || error ? '' : undefined} role={error ? 'alert' : 'status'} className={`text-[12px] ${error ? 'text-danger' : 'text-fg-muted'}`}>
          {error || (checked ? `Source checked ${new Date(checked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Checks the project while Duat is selected.')}
        </p>
      </div>
      <button type="button" className="shrink-0 rounded-md border border-border-strong px-3 py-1.5 text-[13px] text-fg hover:border-accent disabled:opacity-50"
        disabled={busy} onClick={() => void refresh()}>{busy ? 'Refreshing…' : 'Refresh from Style'}</button>
    </div>
  )
}
