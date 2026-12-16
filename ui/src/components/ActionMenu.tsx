import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredMenu } from '@/lib/useAnchoredMenu'

export interface ActionMenuItem {
  label: string
  run: () => void
  disabled?: boolean
  checked?: boolean
}

export function ActionMenu({ label, icon, items, className }: {
  label: string
  icon: ReactNode
  items: readonly ActionMenuItem[]
  className: string
}) {
  const { open, setOpen, close, place, button, menu, onKey } = useAnchoredMenu(200, '[role^="menuitem"]:not(:disabled)', true)
  return (
    <>
      <button ref={button} type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        className={className} onClick={() => setOpen((old) => !old)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) } }}>
        {icon}
      </button>
      {open && createPortal(
        <div ref={menu} role="menu" aria-label={label} style={place ?? { position: 'fixed', visibility: 'hidden' }}
          className="z-[80] grid rounded-[8px] border border-border-strong bg-panel p-1 shadow-lg"
          onKeyDown={(e) => {
            if (e.key === 'Tab') close(true)
            else onKey(e)
          }}>
          {items.map((item) => (
            <button key={item.label} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.checked} disabled={item.disabled} tabIndex={-1}
              onClick={() => { close(true); item.run() }}
              className="flex min-h-8 items-center justify-between gap-2 rounded-[5px] px-2.5 text-left text-[13px] text-fg hover:bg-[var(--app-row-hover)] focus-visible:bg-[var(--app-row-active)] disabled:opacity-50">
              <span>{item.label}</span>
              {item.checked && <span aria-hidden className="text-accent">✓</span>}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}
