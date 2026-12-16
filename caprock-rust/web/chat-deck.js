import { t } from './i18n.js'

const storage = 'deca.chat-deck.v1'
const keyOf = (item) => JSON.stringify([item.machine, item.session])
// Keep a human-readable suffix. Preserve ordinary multi-word names.
export function tabLabel(title) {
  const clean = title.trim().replace(/^[A-Z][A-Z0-9]{1,7}_+(?=\S)/, '')
  return clean.split(/\s*[\u00b7\u203a\u2192|]\s*|\s+[-\u2013\u2014/]\s+/).filter(Boolean).at(-1) || title
}

function readDeck() {
  let saved
  try { saved = JSON.parse(localStorage.getItem(storage)) } catch {}
  const groups = Array.isArray(saved?.groups) ? saved.groups.filter((item) =>
    typeof item?.id === 'string' && item.id && typeof item.name === 'string') : []
  const tabs = Array.isArray(saved?.tabs) ? saved.tabs.filter((tab) =>
    [tab?.machine, tab?.session, tab?.title].every((field) => typeof field === 'string')) : []
  for (const tab of tabs) if (!groups.some((g) => g.id === tab.group)) tab.group = ''
  const current = tabs.find(tab => keyOf(tab) === saved?.active)
  return { groups, tabs, active: current ? keyOf(current) : '', inspector: saved?.inspector === true,
    recent: Array.isArray(saved?.recent) ? saved.recent.filter(pair =>
      Array.isArray(pair) && tabs.some(tab => tab.group === pair[0] && keyOf(tab) === pair[1])) : [] }
}

export function chatDeck({ node, button, glyph, stagger, tabIcon, tabAccount, syncView, onSelect, onClose, onPreview, onInspect, onForget }) {
  const $ = (id) => document.getElementById(id)
  const state = readDeck()
  const controls = new WeakMap()
  const initial = state.tabs.find(tab => keyOf(tab) === state.active)
  let laneGroup = initial?.group || ''
  const recent = new Map(state.recent)
  // Do not open side panes until the connection and the saved session are verified.
  state.active = ''
  function switchGroup(id, preferred) {
    laneGroup = id
    const tabs = members(id)
    const tab = preferred || tabs.find(item => recent.get(id) === keyOf(item)) || tabs[0]
    render()
    if (tab) onSelect(tab)
    stagger($('chat-tabs'), 0, -12, 'tabs')
  }
  let dragged
  const active = () => state.tabs.find((tab) => keyOf(tab) === state.active)
  const members = (id) => state.tabs.filter((tab) => tab.group === id)
  const icon = (name, title, action, style = '') => {
    const control = button('', action, 'icon ' + style)
    control.append(glyph(name))
    control.title = t(title)
    control.setAttribute('aria-label', control.title)
    return control
  }
  function persist() {
    try { localStorage.setItem(storage, JSON.stringify({ ...state, recent: [...recent] })) } catch {}
  }
  function changed() {
    state.groups = state.groups.filter((group) => members(group.id).length)
    persist()
    render()
  }
  function find(item) { return state.tabs.find((tab) => keyOf(tab) === keyOf(item)) }
  function move(item, group, anchor, after = false) {
    const tab = find(item) || { ...item }
    if (tab === anchor) return
    const follow = (tab.group || '') !== group || laneGroup !== group
    tab.group = group
    state.tabs = state.tabs.filter((entry) => entry !== tab)
    const index = state.tabs.indexOf(anchor)
    if (index < 0) state.tabs.push(tab)
    else state.tabs.splice(index + Number(after), 0, tab)
    changed()
    if (follow) switchGroup(group, tab)
  }
  function clearDrag() {
    dragged = null
    delete $('chat-deck').dataset.dragging
    for (const el of document.querySelectorAll('#group-lane [data-drop], #chat-deck [data-drop], #chat-group-dialog [data-drop]')) delete el.dataset.drop
  }
  function draggable(element, item) {
    element.draggable = true
    element.ondragstart = (event) => {
      event.stopPropagation()
      dragged = item
      $('chat-deck').dataset.dragging = 'true'
      $('chat-deck').hidden = false
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-deca-tab', keyOf(item))
    }
    element.ondragend = clearDrag
  }
  function drop(element, run) {
    element.ondragover = (event) => {
      if (!dragged) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      element.dataset.drop = 'tab'
    }
    element.ondragleave = () => { delete element.dataset.drop }
    element.ondrop = (event) => {
      if (!dragged) return
      event.preventDefault()
      event.stopPropagation()
      const tab = dragged
      clearDrag()
      run(tab, event)
    }
  }
  function close(tab) {
    const index = state.tabs.indexOf(tab)
    if (index < 0) return
    state.tabs.splice(index, 1)
    onForget(tab)
    if (state.active === keyOf(tab)) {
      state.active = ''
      const next = members(tab.group)[0] || state.tabs[index] || state.tabs.at(-1)
      if (next) onSelect(next)
      else onClose()
    }
    changed()
  }
  function columns() {
    const current = active()
    const tabs = members(laneGroup)
    if (!current || !tabs.includes(current)) return onPreview([], 0)
    onPreview(tabs.filter(tab => tab !== current), tabs.indexOf(current))
  }
  function organize(initial) {
    const dialog = $('chat-group-dialog')
    const groups = state.groups.map((group) => ({ ...group }))
    const tabs = [...state.tabs]
    if (initial && !find(initial)) tabs.push({ ...initial, group: '' })
    const membership = new Map(tabs.map((tab) => [tab, tab.group]))
    let destination
    let selected = null
    let movingGroup = null
    function insert(items, item, anchor, after) {
      if (item === anchor) return
      items.splice(items.indexOf(item), 1)
      const position = anchor ? items.indexOf(anchor) + Number(after) : items.length
      items.splice(position, 0, item)
    }
    function lowerHalf(element, event) {
      const rect = element.getBoundingClientRect()
      return event.clientY > rect.top + rect.height / 2
    }
    function transfer(tab, id, anchor, after = false) {
      if (!membership.has(tab) && id !== 'new') return
      if (id === 'new') {
        id = crypto.randomUUID()
        let number = 1
        const title = () => t('Group {number}', { number })
        while (groups.some((group) => group.name === title())) number++
        groups.unshift({ id, name: title() })
      }
      if (tab) {
        if (anchor || membership.get(tab) !== id) insert(tabs, tab, anchor, after)
        destination = tab
        membership.set(tab, id)
      }
      selected = null
      draw()
    }
    function zone(group) {
      const id = group?.id || ''
      const items = tabs.filter((tab) => membership.get(tab) === id)
      const visible = group ? items : [...groups.flatMap(g => tabs.filter(tab => membership.get(tab) === g.id)), ...items]
      const section = node('section', undefined, 'folder-zone')
      section.dataset.folder = id
      drop(section, (tab) => transfer(tab, id))
      const header = node('div', undefined, 'folder-header')
      const destination = button('', () => transfer(selected, id), 'folder-target')
      destination.append(glyph('folder'))
      destination.title = t('Move selected tab here')
      destination.setAttribute('aria-label', destination.title + ' · ' + (group?.name || t('Ungrouped tabs')))
      if (group) {
        const name = node('input')
        name.maxLength = 60
        name.value = group.name
        name.setAttribute('aria-label', t('Group name'))
        name.oninput = () => {
          group.name = name.value
          for (const tag of $('loose-tabs').querySelectorAll('.folder-tag')) {
            if (tag.dataset.group === id) tag.textContent = group.name
          }
        }
        const grip = button('', () => {}, 'folder-grip')
        grip.append(glyph('grip'))
        grip.title = t('Reorder group')
        grip.setAttribute('aria-label', grip.title + ' · ' + group.name)
        grip.draggable = true
        grip.ondragstart = event => {
          movingGroup = group
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('application/x-deca-group', id)
        }
        grip.ondragend = () => { movingGroup = null; clearDrag() }
        grip.onkeydown = event => {
          if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
          event.preventDefault()
          const down = event.key === 'ArrowDown'
          const next = groups.indexOf(group) + (down ? 1 : -1)
          if (!groups[next]) return
          insert(groups, group, groups[next], down)
          draw()
          $('folder-list').querySelectorAll('.folder-grip')[next].focus()
        }
        section.addEventListener('dragover', event => {
          if (!movingGroup || movingGroup === group) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          section.dataset.drop = lowerHalf(section, event) ? 'after' : 'before'
        })
        section.addEventListener('drop', event => {
          if (!movingGroup) return
          event.preventDefault()
          insert(groups, movingGroup, group, lowerHalf(section, event))
          movingGroup = null
          clearDrag()
          draw()
        })
        const remove = icon('ungroup', 'Remove group', () => {
          groups.splice(groups.indexOf(group), 1)
          for (const tab of items) membership.set(tab, '')
          draw()
        }, 'tab-ungroup')
        header.append(grip, destination, name, node('span', String(items.length)), remove)
      } else {
        destination.append(node('span', t('Remove from group')))
        header.append(destination)
      }
      section.append(header)
      for (const tab of visible) {
        const chip = button('', () => {
          selected = selected === tab ? null : tab
          for (const el of dialog.querySelectorAll('.folder-chip')) {
            el.setAttribute('aria-pressed', String(!!selected && el.dataset.key === keyOf(selected)))
          }
          dialog.classList.toggle('has-selection', !!selected)
        }, 'folder-chip')
        chip.title = tab.title
        chip.setAttribute('aria-pressed', String(selected === tab))
        chip.dataset.key = keyOf(tab)
        chip.append(glyph('grip'), node('span', tab.title, 'row-title'))
        const owner = groups.find(g => g.id === membership.get(tab))
        if (!group && owner) {
          const tag = node('small', owner.name, 'folder-tag row-title')
          tag.dataset.group = owner.id
          chip.append(tag)
        }
        draggable(chip, tab)
        drop(chip, (other, event) => {
          if (other !== tab) transfer(other, membership.get(tab), tab, lowerHalf(chip, event))
        })
        chip.addEventListener('dragover', event => {
          if (dragged) chip.dataset.drop = lowerHalf(chip, event) ? 'after' : 'before'
        })
        section.append(chip)
      }
      if (!visible.length) section.append(node('p', t('Drop tabs here'), 'folder-empty'))
      return section
    }
    function draw() {
      const list = $('folder-list')
      const offset = list.scrollTop
      const leftOffset = $('loose-tabs').scrollTop
      $('open-tabs-count').textContent = String(tabs.length)
      dialog.classList.toggle('has-selection', !!selected)
      $('loose-tabs').replaceChildren(zone(null))
      list.replaceChildren(...groups.map(zone))
      list.scrollTop = offset
      $('loose-tabs').scrollTop = leftOffset
    }
    const add = $('new-folder-group')
    add.onclick = () => {
      transfer(selected, 'new')
      $('folder-list').scrollTop = 0
      $('folder-list').querySelector('input')?.select()
    }
    drop(add, (tab) => { transfer(tab, 'new'); $('folder-list').scrollTop = 0 })
    $('chat-group-form').onsubmit = (event) => {
      event.preventDefault()
      const follow = destination && destination.group !== membership.get(destination)
      for (const tab of tabs) tab.group = membership.get(tab)
      state.tabs = tabs
      state.groups = groups.filter((group) => members(group.id).length)
      for (const group of state.groups) group.name = group.name.trim() || members(group.id)[0].title
      dialog.close()
      changed()
      if (follow) switchGroup(destination.group, destination)
    }
    if (initial) transfer(tabs.find((tab) => keyOf(tab) === keyOf(initial)), 'new')
    else draw()
    dialog.showModal()
  }
  function accountBadge(tab) {
    const badge = node('span', '', 'tab-account')
    badge.hidden = true
    void tabAccount(tab, badge)
    return badge
  }
  function tabElement(tab) {
    const item = node('div', undefined, 'chat-tab')
    const open = button(tabLabel(tab.title), () => onSelect(tab), 'chat-tab-open')
    open.replaceChildren(tabIcon(tab), node('span', tabLabel(tab.title), 'row-title'), accountBadge(tab))
    open.setAttribute('aria-current', tab === active() ? 'page' : 'false')
    open.title = tab.title
    open.setAttribute('aria-label', tab.title)
    const closeTab = button('×', () => close(tab), 'chat-tab-close')
    closeTab.setAttribute('aria-label', t('Close tab') + ' · ' + tab.title)
    const view = button('', null, 'icon tab-view')
    syncView(view, tab)
    controls.set(tab, { open, view })
    item.append(open, view, closeTab)
    draggable(item, tab)
    drop(item, (other, event) => {
      const rect = item.getBoundingClientRect()
      move(other, tab.group, tab, event.clientX > rect.left + rect.width / 2)
    })
    return item
  }
  function render() {
    const lane = $('chat-tabs')
    const offset = lane.scrollLeft
    if (!members(laneGroup).length && laneGroup) laneGroup = active()?.group || ''
    const blocks = [{ id: '', name: t('No group') }, ...state.groups].map(group => {
      const tabs = members(group.id)
      const head = node('div', undefined, 'family-head')
      const name = button('', () => { if (group.id !== laneGroup) switchGroup(group.id) }, 'family-name')
      name.title = group.name
      name.setAttribute('aria-pressed', String(group.id === laneGroup))
      name.append(node('b', group.name, 'row-title'), node('span', String(tabs.length)))
      head.append(name)
      drop(head, (tab) => move(tab, group.id))
      return head
    })
    $('group-lane').replaceChildren(...blocks)
    $('group-lane').querySelector('[aria-pressed=true]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
    lane.replaceChildren(...members(laneGroup).map(tabElement))
    if (!lane.childElementCount) {
      const hint = node('span', t('Drag a chat here'), 'subtle')
      lane.append(hint)
    }
    drop(lane, (tab) => move(tab, laneGroup))
    lane.scrollLeft = offset
    lane.querySelector('[aria-current=page]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
    const add = icon('tab-groups', 'Tab groups', () => organize(), 'chat-group-add')
    add.setAttribute('aria-haspopup', 'dialog')
    add.setAttribute('aria-controls', 'chat-group-dialog')
    drop(add, (tab) => organize(tab))
    $('chat-groups').replaceChildren(add)
    $('chat-deck').hidden = false
    $('inspector').hidden = !state.inspector
    $('toggle-inspector').setAttribute('aria-expanded', String(state.inspector))
    columns()
  }
  $('chat-group-cancel').onclick = () => $('chat-group-dialog').close()
  $('toggle-inspector').onclick = () => {
    state.inspector = !state.inspector
    changed()
    onInspect()
  }
  return {
    render,
    refreshViews() {
      for (const tab of members(laneGroup)) {
        const view = controls.get(tab)?.view
        if (view?.isConnected) syncView(view, tab)
      }
    },
    refreshIcons() {
      for (const tab of members(laneGroup)) {
        const open = controls.get(tab)?.open
        if (open?.isConnected) {
          open.firstChild.replaceWith(tabIcon(tab))
          open.setAttribute('aria-label', tab.title)
          open.lastChild.replaceWith(accountBadge(tab))
        }
      }
    },
    has(machine, session) { return !!find({ machine, session }) },
    initial, active,
    setTerminal(tab, enabled) {
      if (!tab || tab.terminal === enabled) return
      tab.terminal = enabled
      persist()
    },
    select(machine, session, title, restoring = false) {
      let tab = find({ machine, session })
      if (!tab) {
        tab = { machine, session, title, group: '' }
        state.tabs.push(tab)
      }
      laneGroup = tab.group
      recent.set(tab.group, keyOf(tab))
      const previous = active()
      // Keep the strip mounted on a plain switch, but persist its selection immediately.
      const current = controls.get(tab)
      if (!restoring && current?.open.isConnected && tab.title === title) {
        const last = controls.get(previous)
        if (last) {
          last.open.setAttribute('aria-current', 'false')
        }
        state.active = keyOf(tab)
        persist()
        current.open.setAttribute('aria-current', 'page')
        columns()
        current.open.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
        return
      }
      tab.title = title
      state.active = keyOf(tab)
      changed()
      $('chat-tabs').querySelector('[aria-current="page"]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
    },
    makeDraggable(element, machine, session, title) { draggable(element, { machine, session, title }) },
  }
}
