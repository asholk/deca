import { useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { createTabGroup, GROUP_LIMIT, liveTabGroups, moveTabToGroup, type TabGroup } from '@/lib/tabGroups'
import { CloseIcon, GripIcon, PlusIcon, TabGroupIcon } from './AppIcons'
import { Sheet, SheetButton } from './Sheet'

interface GroupTabChoice {
  id: string
  title: string
  details?: string
}

const UNGROUPED = 'ungrouped'
const NEW_GROUP = 'new'

interface DragStart {
  id: string
  pointer: number
  x: number
  y: number
  dragging?: boolean
}

interface DragPreview {
  id: string
  x: number
  y: number
  target?: string
}

export function TabGroupSheet({ tabs, initial, onSave, onClose }: {
  tabs: readonly GroupTabChoice[]
  initial: readonly TabGroup[]
  onSave: (groups: TabGroup[]) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [selected, setSelected] = useState<string>()
  const [drag, setDrag] = useState<DragPreview>()
  const start = useRef<DragStart | undefined>(undefined)
  const groups = liveTabGroups(draft, tabs)
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const membership = new Map(groups.flatMap((group) => group.tabIds.map((id) => [id, group.id] as const)))
  const ungrouped = tabs.filter((tab) => !membership.has(tab.id))

  const canMove = (id: string, target: string) => {
    if (target === NEW_GROUP) return true
    const from = membership.get(id) ?? UNGROUPED
    if (from === target) return false
    if (target === UNGROUPED) return true
    const group = groups.find((item) => item.id === target)
    return !!group && group.tabIds.length < GROUP_LIMIT
  }
  const move = (id: string, target: string) => {
    if (!canMove(id, target)) return
    if (target === NEW_GROUP) {
      const groupId = crypto.randomUUID?.() ?? `group-${Date.now()}-${Math.random().toString(36).slice(2)}`
      setDraft(createTabGroup(groups, [id], groupId))
    } else {
      setDraft(moveTabToGroup(groups, id, target === UNGROUPED ? undefined : target))
    }
    setSelected(undefined)
  }
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return
    const id = (event.target as Element).closest<HTMLElement>('[data-group-tab]')?.dataset.groupTab
    if (id) start.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const targetAt = (event: PointerEvent<HTMLDivElement>) => {
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-group-drop]')
    return hit && event.currentTarget.contains(hit) ? hit.dataset.groupDrop : undefined
  }
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = start.current
    if (!held || held.pointer !== event.pointerId) return
    if (!held.dragging) {
      if (Math.hypot(event.clientX - held.x, event.clientY - held.y) < 5) return
      held.dragging = true
      event.currentTarget.setPointerCapture(event.pointerId)
      setSelected(undefined)
    }
    const target = targetAt(event)
    setDrag({ id: held.id, x: event.clientX, y: event.clientY, target: target && canMove(held.id, target) ? target : undefined })
  }
  const pointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const held = start.current
    if (!held || held.pointer !== event.pointerId) return
    start.current = undefined
    setDrag(undefined)
    if (event.type !== 'pointerup' || !held.dragging) return
    const target = targetAt(event)
    if (target) move(held.id, target)
  }
  const highlight = (target: string) => drag?.target === target ? 'border-accent bg-accent/10' : 'border-border'
  const chip = (tab: GroupTabChoice) => (
    <button key={tab.id} type="button" data-group-tab={tab.id} aria-pressed={selected === tab.id}
      className={`flex min-w-0 cursor-grab touch-none select-none items-center gap-1.5 rounded-[7px] border px-2 py-1.5 text-left text-fg hover:border-accent/60 ${selected === tab.id ? 'border-accent bg-accent/10' : 'border-border bg-panel'} ${drag?.id === tab.id ? 'opacity-40' : ''}`}
      onClick={() => setSelected(selected === tab.id ? undefined : tab.id)}>
      <GripIcon size={14} className="text-fg-faint" />
      <span className="grid min-w-0">
        <span className="truncate text-[13px]" title={tab.title}>{tab.title}</span>
        {tab.details && <span className="truncate text-[11px] text-fg-muted">{tab.details}</span>}
      </span>
    </button>
  )

  return (
    <Sheet title="Tab groups" label="Tab groups" onClose={onClose} width={720}
      footer={<>
        <SheetButton onClick={onClose}>Cancel</SheetButton>
        <SheetButton primary onClick={() => onSave(groups)}>Done</SheetButton>
      </>}>
      <div className="grid gap-3 px-5 py-4" onPointerDown={pointerDown} onPointerMove={pointerMove}
        onPointerUp={pointerEnd} onPointerCancel={pointerEnd} onLostPointerCapture={pointerEnd}>
        <p className="text-[13px] text-fg-muted">Drag a tab to a new or existing group, or select a tab and choose its destination. Each group holds up to four tabs.</p>
        <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <section aria-label="Ungrouped tabs" data-group-drop={UNGROUPED}
            className={`grid min-h-24 gap-1.5 rounded-[9px] border bg-panel-2/50 p-2 ${highlight(UNGROUPED)}`}>
            <button type="button" disabled={!selected || !canMove(selected, UNGROUPED)}
              className="rounded px-1 text-left text-[13px] font-medium text-accent enabled:hover:underline disabled:text-fg"
              onClick={() => { if (selected) move(selected, UNGROUPED) }}>Ungrouped tabs</button>
            <div className="app-scroll grid max-h-[min(45dvh,460px)] gap-1 overflow-y-auto p-0.5">
              {ungrouped.map(chip)}
              {!ungrouped.length && <p className="px-1 text-[12px] text-fg-muted">Drop a tab here to take it out of its group.</p>}
            </div>
          </section>
          <div className="grid min-w-0 gap-2.5">
            <button type="button" data-group-drop={NEW_GROUP} aria-disabled={!selected}
              className={`flex min-h-11 items-center justify-center gap-2 rounded-[9px] border border-dashed text-[13px] font-medium text-accent hover:border-accent ${highlight(NEW_GROUP)}`}
              onClick={() => { if (selected) move(selected, NEW_GROUP) }}>
              <PlusIcon size={16} /> New group
            </button>
            <div className="app-scroll grid max-h-[min(45dvh,460px)] gap-2.5 overflow-y-auto p-0.5">
              {groups.map((group) => (
              <section key={group.id} aria-label={group.name} data-group-drop={group.id}
                className={`grid min-w-0 gap-1.5 rounded-[9px] border bg-panel-2/50 p-2 ${highlight(group.id)}`}>
                <div className="flex items-center justify-between gap-1">
                  <button type="button" aria-label={`Move to ${group.name}`} disabled={!selected || !canMove(selected, group.id)}
                    title="Move selected tab into group"
                    className="flex flex-1 items-center gap-1.5 rounded px-1 text-left text-xs tabular-nums text-accent enabled:hover:bg-accent/10 disabled:text-fg-muted"
                    onClick={() => { if (selected) move(selected, group.id) }}>
                    <TabGroupIcon size={16} />
                    <span>{group.tabIds.length} / {GROUP_LIMIT}</span>
                  </button>
                  <button type="button" aria-label={`Ungroup ${group.name}`} title="Ungroup tabs"
                    className="grid size-6 place-items-center rounded text-fg-muted hover:bg-[var(--app-row-hover)] hover:text-fg"
                    onClick={() => setDraft(groups.filter((item) => item.id !== group.id))}>
                    <CloseIcon size={14} />
                  </button>
                </div>
                {group.tabIds.map((id) => chip(byId.get(id)!))}
              </section>
              ))}
            </div>
          </div>
        </div>
        {drag && createPortal(
          <div aria-hidden className="pointer-events-none fixed z-50 max-w-[210px] truncate rounded-[7px] border border-accent bg-panel px-2.5 py-1.5 text-[13px] text-fg shadow-lg"
            style={{ left: Math.min(drag.x + 12, window.innerWidth - 214), top: Math.min(drag.y + 12, window.innerHeight - 36) }}>
            {byId.get(drag.id)?.title}
          </div>,
          document.body,
        )}
      </div>
    </Sheet>
  )
}
