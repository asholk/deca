import { t } from './i18n.js'

const storage = 'deca.chat-deck.v1'
const groupStorage = id => storage + '.window.' + id
const dragStorage = id => groupStorage(id) + '.drag'
const groupMime = 'application/x-deca-detached-group'
const headKey = head => head.dataset.group ?? '@' + head.dataset.special
const validGroup = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
const keyOf = (item) => JSON.stringify([item.machine, item.session])
// Keep a human-readable suffix. Preserve ordinary multi-word names.
export function tabLabel(title) {
  const clean = title.trim().replace(/^[A-Z][A-Z0-9]{1,7}_+(?=\S)/, '')
  return clean.split(/\s*[\u00b7\u203a\u2192|]\s*|\s+[-\u2013\u2014/]\s+/).filter(Boolean).at(-1) || title
}

const capacity = 4
const historyLimit = 20
function addGroup(groups) {
  let number = 1
  const title = () => t('Group {number}', { number })
  while (groups.some(group => group.name === title())) number++
  const group = { id: crypto.randomUUID(), name: title() }
  groups.push(group)
  return group.id
}

// Repack oversized saved layouts without dropping tabs.
function splitOverflow(tabs, groups) {
  for (const id of new Set(tabs.map(tab => tab.group))) {
    const overflow = tabs.filter(tab => tab.group === id).slice(capacity)
    while (overflow.length) {
      const next = addGroup(groups)
      for (const tab of overflow.splice(0, capacity)) tab.group = next
    }
  }
}

function readDeck(key = storage) {
  let saved
  try { saved = JSON.parse(localStorage.getItem(key)) } catch {}
  const groups = Array.isArray(saved?.groups) ? saved.groups.filter((item) =>
    typeof item?.id === 'string' && item.id && typeof item.name === 'string') : []
  for (const group of groups) {
    if (typeof group.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(group.color)) delete group.color
  }
  const tabs = Array.isArray(saved?.tabs) ? saved.tabs.filter((tab) =>
    [tab?.machine, tab?.session, tab?.title].every((field) => typeof field === 'string')) : []
  const loose = tabs.filter(tab => !groups.some(g => g.id === tab.group))
  const legacy = loose.length || !groups.length ? addGroup(groups) : null
  if (legacy) {
    groups.unshift(groups.pop())
    for (const tab of loose) tab.group = legacy
  }
  splitOverflow(tabs, groups)
  const current = tabs.find(tab => keyOf(tab) === saved?.active)
  const closed = Array.isArray(saved?.closed) ? saved.closed.slice(-historyLimit) : []
  return { groups, tabs, closed, order: Array.isArray(saved?.order) ? saved.order.map(id => id === '' ? legacy : id).filter(Boolean) : [], settings: saved?.settings === true, active: current ? keyOf(current) : '', inspector: saved?.inspector === true,
    recent: Array.isArray(saved?.recent) ? saved.recent.map(pair => Array.isArray(pair) && pair[0] === '' ? [legacy, pair[1]] : pair).filter(pair =>
      Array.isArray(pair) && tabs.some(tab => tab.group === pair[0] && keyOf(tab) === pair[1])) : [] }
}

export function chatDeck({ node, button, glyph, stagger, tabIcon, tabAccount, tabDetails, syncView, onSelect, onGallery, onSettings, onCloseSettings, onHtml, onTelegram, onCloseTelegram, onTool, onCloseTool, onReopenTool, onOrganize, onClose, onPreview, onInspect, onForget, onCreate, onDetach, detachedGroup = '' }) {
  const $ = (id) => document.getElementById(id)
  const state = readDeck()
  const detached = new Set()
  if (detachedGroup) {
    state.closed = []
    state.groups = state.groups.filter(group => group.id === detachedGroup && validGroup(group.id))
    state.tabs = state.tabs.filter(tab => tab.group === detachedGroup)
    state.recent = state.recent.filter(([id]) => id === detachedGroup)
    state.order = [detachedGroup]
    state.settings = false
    $('create-tab-group').hidden = true
  }
  const unread = new WeakMap()
  const controls = new WeakMap()
  function markGroup(head, tabs) {
    const count = tabs.filter(tab => unread.has(tab)).length
    head.classList.toggle('has-unread', count > 0)
    const badge = head.querySelector('.group-count-badge')
    if (!badge) return
    badge.textContent = String(count || tabs.length)
    badge.title = count ? t('Chats with unread replies: {count}', {count}) : t('Chats') + ' · ' + tabs.length
    badge.setAttribute('aria-label', badge.title)
  }
  let warningTimer
  function full(element) {
    const warning = $('group-warning')
    warning.textContent = t('Group is full')
    warning.hidden = false
    clearTimeout(warningTimer)
    warningTimer = setTimeout(() => { warning.hidden = true }, 2400)
    if (!element) return
    element.classList.remove('group-full')
    void element.offsetWidth
    element.classList.add('group-full')
    element.title = t('Up to four chats per group')
    element.onanimationend = () => element.classList.remove('group-full')
  }
  const recent = new Map(state.recent)
  const initial = state.tabs.find(tab => keyOf(tab) === state.active) || (detachedGroup
    ? state.tabs.find(tab => keyOf(tab) === recent.get(detachedGroup)) || state.tabs[0] : undefined)
  // Special groups keep the current chat group and its selection intact.
  let special = ''
  const tools = new Map()
  let history = []
  function enterSpecial(id) {
    if (special === id) return
    history = history.filter(item => item !== id)
    if (special) history.push(special)
    special = id
  }
  function leaveSpecial() {
    history = []
    special = ''
  }
  function returnToPrevious() {
    special = ''
    while (history.length) {
      const id = history.pop()
      if (tools.has(id)) return selectTool(id)
      if (id === 'settings' && state.settings) return onSettings()
      if (id === 'telegram' && currentTelegram) return onTelegram(currentTelegram.id)
      if (id === 'html' && currentReport) return openReport(currentReport)
    }
    switchGroup(laneGroup, active())
  }
  function openTool(id, title, icon) {
    if (detachedGroup && !['gallery','media-preview','review','session-info'].includes(id)) return
    const controls = id === 'projects' ? 'manage-page' : id + '-view'
    tools.set(id, { id, title, icon, controls })
    enterSpecial(id)
    render()
  }
  function selectTool(id) {
    if (special !== id) {
      enterSpecial(id)
      render()
    }
    onTool?.(id)
  }
  function closeTool(id) {
    if (!tools.delete(id)) return
    if (onReopenTool && ['projects', 'computers'].includes(id)) {
      rememberClosed({tool:id})
      persist()
    }
    history = history.filter(item => item !== id)
    onCloseTool?.(id)
    if (special === id) returnToPrevious()
    else render()
  }
  function toolHead({ id, title, icon }) {
    const head = node('div', undefined, 'family-head tool-family ' + id + '-family')
    head.dataset.special = id
    const name = button('', () => selectTool(id), 'family-name')
    name.setAttribute('aria-pressed', String(special === id))
    name.append(glyph(id === 'projects' ? 'project-library' : icon), node('b', title, 'row-title'))
    head.append(name)
    if (id !== 'gallery' || special !== id) {
      head.append(closeButton(t('Close group') + ' · ' + title, () => closeTool(id), 'family-close'))
    }
    return head
  }
  function toolTab({ id, title, icon, controls }) {
    const tab = node('div', undefined, 'chat-tab tool-tab is-current ' + id + '-tab')
    tab.dataset.tool = id
    const name = button('', () => selectTool(id), 'chat-tab-open')
    name.setAttribute('aria-current', 'page')
    name.setAttribute('aria-controls', controls)
    name.append(glyph(icon), node('span', title, 'row-title'))
    tab.append(name, closeButton(t('Close tab') + ' · ' + title, () => closeTool(id), 'chat-tab-close'))
    return tab
  }
  const reports = []
  let currentReport
  function openReport(report) {
    currentReport = report
    enterSpecial('html')
    render()
    onHtml()
    for (const item of reports) item.frame.hidden = item !== report
  }
  function closeReport(report) {
    const index = reports.indexOf(report)
    for (const item of report ? reports.splice(index, 1) : reports.splice(0)) item.frame.remove()
    if (report && report !== currentReport) return render()
    currentReport = reports[index] || reports.at(-1)
    if (special !== 'html') return render()
    if (currentReport) return openReport(currentReport)
    returnToPrevious()
  }
  function htmlHead() {
    const head = node('div', undefined, 'family-head html-family')
    head.dataset.special = 'html'
    const name = button('', () => openReport(currentReport), 'family-name')
    name.setAttribute('aria-pressed', String(special === 'html'))
    name.append(glyph('group-html'), node('b', 'HTML'), node('span', String(reports.length)))
    head.append(name, closeButton(t('Close group') + ' · HTML', () => closeReport(), 'family-close'))
    return head
  }
  function htmlTab(report) {
    const tab = node('div', undefined, 'chat-tab html-tab')
    tab.classList.toggle('is-current', currentReport === report)
    const name = button('', () => openReport(report), 'chat-tab-open')
    name.title = report.path
    name.append(node('span', report.frame.title, 'row-title'))
    name.setAttribute('aria-current', currentReport === report ? 'page' : 'false')
    tab.append(name, closeButton(t('Close tab') + ' · ' + report.frame.title, () => closeReport(report), 'chat-tab-close'))
    return tab
  }
  const telegramTabs = []
  let currentTelegram
  function openTelegram(id, label, icon) {
    if (detachedGroup) return
    currentTelegram = telegramTabs.find(tab => tab.id === id)
    if (!currentTelegram) {
      currentTelegram = { id, label, icon }
      telegramTabs.push(currentTelegram)
    }
    enterSpecial('telegram')
    render()
  }
  function closeTelegram(id) {
    const index = telegramTabs.findIndex(tab => tab.id === id)
    if (id !== undefined && index < 0) return
    const removed = id === undefined ? telegramTabs.splice(0) : telegramTabs.splice(index, 1)
    for (const tab of removed) onCloseTelegram?.(tab.id)
    if (!removed.includes(currentTelegram)) return render()
    currentTelegram = telegramTabs[index] || telegramTabs.at(-1)
    if (special !== 'telegram') return render()
    if (currentTelegram) return onTelegram(currentTelegram.id)
    returnToPrevious()
  }
  function telegramHead() {
    const head = node('div', undefined, 'family-head telegram-family')
    head.dataset.special = 'telegram'
    const name = button('', () => onTelegram(currentTelegram.id), 'family-name')
    name.setAttribute('aria-pressed', String(special === 'telegram'))
    name.append(glyph('group-plane'), node('b', t('Telegram'), 'row-title'), node('span', String(telegramTabs.length)))
    head.append(name, closeButton(t('Close group') + ' · ' + t('Telegram'), () => closeTelegram(), 'family-close'))
    return head
  }
  function telegramTab(item) {
    const tab = node('div', undefined, 'chat-tab telegram-tab')
    tab.dataset.telegram = item.id
    tab.classList.toggle('is-current', item === currentTelegram)
    const name = button('', () => onTelegram(item.id), 'chat-tab-open')
    name.title = item.label
    name.append(glyph(item.icon), node('span', item.label, 'row-title'))
    name.setAttribute('aria-current', item === currentTelegram ? 'page' : 'false')
    name.setAttribute('aria-controls', 'telegram-' + item.id + '-view')
    tab.append(name, closeButton(t('Close tab') + ' · ' + item.label, () => closeTelegram(item.id), 'chat-tab-close'))
    return tab
  }
  let laneGroup = detachedGroup || initial?.group || state.groups[0].id
  // Do not open side panes until the connection and the saved session are verified.
  state.active = ''
  function switchGroup(id, preferred) {
    $('group-warning').hidden = true
    leaveSpecial()
    laneGroup = id
    const tabs = members(id)
    const tab = preferred || tabs.find(item => recent.get(id) === keyOf(item)) || tabs[0]
    render()
    if (tab) onSelect(tab)
    else {
      state.active = ''
      persist()
      onClose()
    }
    stagger($('chat-tabs'), 0, -12, 'tabs')
  }
  let dragged
  const active = () => state.tabs.find((tab) => keyOf(tab) === state.active)
  const members = (id) => state.tabs.filter((tab) => tab.group === id)
  const visibleTabs = () => state.tabs.filter(tab => !detached.has(tab.group))
  function fallbackGroup() {
    return visibleTabs()[0]?.group || state.groups.find(group => !detached.has(group.id))?.id || addGroup(state.groups)
  }
  function canSelect(machine, session, focus = false) {
    const tab = find({ machine, session })
    if (detachedGroup) return !!tab
    if (!tab || !detached.has(tab.group)) return true
    if (focus) {
      const key = groupStorage(tab.group) + '.focus'
      try {
        localStorage.setItem(key, keyOf(tab))
        localStorage.removeItem(key)
      } catch {}
      onDetach(tab.group)
    }
    return false
  }
  const icon = (name, title, action, style = '') => {
    const control = button('', action, 'icon ' + style)
    control.append(glyph(name))
    control.title = t(title)
    control.setAttribute('aria-label', control.title)
    return control
  }
  function persist() {
    const order = state.order.filter(id => !String(id).startsWith('@') || id === '@settings')
    const key = detachedGroup ? groupStorage(detachedGroup) : storage
    try { localStorage.setItem(key, JSON.stringify({ ...state, order, recent: [...recent] })) } catch {}
  }
  // Only the main window writes the complete deck. A child may reorder or
  // close its own tabs, but cannot move another group's tabs into its layout.
  function syncDetached(id) {
    const saved = readDeck(groupStorage(id))
    const group = state.groups.find(group => group.id === id)
    if (!group || saved.groups.length !== 1 || saved.groups[0].id !== id || !saved.tabs.length) return
    const current = new Map(members(id).map(tab => [keyOf(tab), tab]))
    const tabs = saved.tabs.map(tab => current.get(keyOf(tab)))
    if (tabs.includes(undefined) || new Set(tabs).size !== tabs.length) return
    group.name = saved.groups[0].name
    group.color = saved.groups[0].color
    for (const [index, tab] of tabs.entries()) {
      tab.terminal = saved.tabs[index].terminal
      tab.title = saved.tabs[index].title
    }
    const index = state.tabs.findIndex(tab => tab.group === id)
    state.tabs = state.tabs.filter(tab => tab.group !== id)
    state.tabs.splice(index, 0, ...tabs)
    if (saved.active) recent.set(id, saved.active)
    persist()
  }
  function detach(id) {
    if (!onDetach || detachedGroup || !validGroup(id) || !members(id).length) return
    try { localStorage.removeItem(groupStorage(id)) } catch {}
    persist()
    onDetach(id)
  }
  // WebView2 can strip custom types across windows. Both formats carry the
  // same one-use token, never a group name, session key or window command.
  let dragToken
  function dragHome(name) {
    name.draggable = true
    name.ondragstart = event => {
      lastClick = null
      dragToken = 'deca-group:' + crypto.randomUUID()
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', dragToken)
      event.dataTransfer.setData(groupMime, dragToken)
      try { localStorage.setItem(dragStorage(detachedGroup), dragToken) }
      catch { event.preventDefault() }
    }
    name.ondragend = () => {
      // The acknowledgement may still be in the storage event queue.
      try { localStorage.removeItem(dragStorage(detachedGroup)) } catch {}
    }
  }
  function orderGroups(next) {
    for (const [index, group] of state.order.entries()) {
      if (detached.has(group) && !next.includes(group)) next.splice(index, 0, group)
    }
    state.order = next
    state.groups.sort((a, b) => next.indexOf(a.id) - next.indexOf(b.id))
    persist()
  }
  if (detachedGroup) {
    window.addEventListener('storage', ({ key, newValue }) => {
      if (key === dragStorage(detachedGroup) && dragToken && newValue === 'accepted:' + dragToken) {
        dragToken = null
        return window.ipc?.postMessage('close')
      }
      if (key !== groupStorage(detachedGroup) + '.focus' || !newValue) return
      const tab = state.tabs.find(tab => keyOf(tab) === newValue)
      if (tab && tab !== active()) onSelect(tab)
    })
  } else if (onDetach) {
    const lane = $('group-lane')
    const returning = new Set()
    let marker
    function clearMarker() {
      if (marker) delete marker.dataset.insert
      marker = null
    }
    function source(transfer, dropping) {
      if (!detached.size || !transfer || movingGroup !== null || dragged) return
      const types = Array.from(transfer.types || [])
      if (!types.includes(groupMime) && !types.includes('text/plain')) return
      // Browsers protect getData until drop. Show a marker only while one of
      // our own child windows has registered a drag, then verify its token.
      const value = dropping && (transfer.getData(groupMime) || transfer.getData('text/plain'))
      for (const id of detached) {
        let token
        try { token = localStorage.getItem(dragStorage(id)) } catch { return }
        if (token?.startsWith('deca-group:') && (!dropping || token === value)) return id
      }
    }
    function insertionPoint(x) {
      const heads = [...lane.children]
      const before = heads.find(head => {
        const rect = head.getBoundingClientRect()
        return x < rect.left + rect.width / 2
      })
      clearMarker()
      marker = before || heads.at(-1)
      marker.dataset.insert = before ? 'before' : 'after'
      return before ? heads.indexOf(before) : heads.length
    }
    lane.addEventListener('dragover', event => {
      if (!source(event.dataTransfer, false)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      insertionPoint(event.clientX)
    })
    lane.addEventListener('dragleave', event => {
      if (!lane.contains(event.relatedTarget)) clearMarker()
    })
    lane.addEventListener('drop', event => {
      clearMarker()
      const id = source(event.dataTransfer, true)
      if (!id) return
      event.preventDefault()
      const order = Array.from(lane.children, headKey)
      order.splice(insertionPoint(event.clientX), 0, id)
      clearMarker()
      const token = event.dataTransfer.getData(groupMime) || event.dataTransfer.getData('text/plain')
      try { localStorage.setItem(dragStorage(id), 'accepted:' + token) } catch { return }
      returning.add(id)
      orderGroups(order)
    })
    window.addEventListener('deca-group-opened', ({ detail }) => {
      const id = detail?.id
      if (!validGroup(id) || !members(id).length || detached.has(id)) return
      detached.add(id)
      if (laneGroup !== id) return render()
      state.active = ''
      laneGroup = fallbackGroup()
      persist()
      if (special) render()
      else switchGroup(laneGroup)
    })
    window.addEventListener('storage', ({ key }) => {
      for (const id of detached) if (key === groupStorage(id)) syncDetached(id)
    })
    function reattach({ detail }) {
      const id = detail?.id
      if (!detached.delete(id)) return
      syncDetached(id)
      try { localStorage.removeItem(groupStorage(id)) } catch {}
      try { localStorage.removeItem(dragStorage(id)) } catch {}
      clearMarker()
      if (returning.delete(id) || (!special && !active() && !members(laneGroup).length)) switchGroup(id)
      else render()
    }
    window.addEventListener('deca-group-closed', reattach)
    window.addEventListener('deca-group-failed', reattach)
  }
  function changed() {
    state.groups = state.groups.filter(group => group.manual || members(group.id).length || detached.has(group.id))
    if (!state.groups.some(group => group.id === laneGroup)) laneGroup = active()?.group || fallbackGroup()
    persist()
    render()
  }
  function find(item) { return state.tabs.find((tab) => keyOf(tab) === keyOf(item)) }
  function move(item, group, anchor, after = false) {
    if (!canSelect(item.machine, item.session)) return
    const tab = find(item) || { ...item }
    if (tab === anchor) return
    if ((!find(item) || tab.group !== group) && members(group).length >= capacity) {
      return full([...$('group-lane').children].find(head => head.dataset.group === group))
    }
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
  function closeButton(title, action, style) {
    const group = style === 'family-close'
    const control = button(group ? '' : '×', action, style)
    if (group) control.append(glyph('group-close'))
    control.title = title
    control.setAttribute('aria-label', title)
    return control
  }
  function rememberClosed(entry) {
    state.closed.push(entry)
    if (state.closed.length > historyLimit) state.closed.shift()
  }
  function rememberChats(id, tabs, whole) {
    const group = state.groups.find(item => item.id === id)
    if (!tabs.length && !group) return
    const order = Array.from($('group-lane').children, headKey)
    const membersBefore = members(id)
    rememberClosed({
      id, whole, name:group?.name, color:group?.color, manual:group?.manual,
      position:order.indexOf(id), active:recent.get(id),
      tabs:tabs.map(tab => ({
        machine:tab.machine, session:tab.session, title:tab.title,
        terminal:!!tab.terminal, index:membersBefore.indexOf(tab),
      })),
    })
  }
  function reopen() {
    while (state.closed.length) {
      const entry = state.closed.pop()
      if (entry?.tool === 'settings') { persist(); onSettings(); return }
      if (onReopenTool && ['projects', 'computers'].includes(entry?.tool)) {
        persist()
        onReopenTool(entry.tool)
        return
      }
      if (!entry || !Array.isArray(entry.tabs) || entry.tabs.length > capacity ||
          (entry.id !== '' && !validGroup(entry.id)) ||
          (detachedGroup && entry.id !== detachedGroup)) continue
      const seen = new Set()
      const missing = entry.tabs.filter(tab => {
        if (!tab || ![tab.machine, tab.session, tab.title].every(value => typeof value === 'string') ||
            !tab.machine || !tab.session || find(tab) || seen.has(keyOf(tab))) return false
        seen.add(keyOf(tab))
        return true
      })
      if (!missing.length && (entry.tabs.length || !entry.whole || !entry.id)) continue
      let id = entry.id || fallbackGroup()
      if (entry.id && !state.tabs.length && state.groups.length === 1 && !state.groups[0].manual &&
          state.groups[0].id !== id) state.groups = []
      if (detached.has(id) || members(id).length + missing.length > capacity) {
        if (detachedGroup) { state.closed.push(entry); return full() }
        id = crypto.randomUUID()
      }
      if (id && !state.groups.some(group => group.id === id)) {
        const name = typeof entry.name === 'string' && entry.name || t('New group')
        const color = /^#[0-9a-f]{6}$/i.test(entry.color) ? entry.color : undefined
        state.groups.push({id, name, color, manual:!!entry.manual || !missing.length})
        const order = Array.from($('group-lane').children, headKey).filter(key => key !== id)
        order.splice(Math.max(0, entry.position || 0), 0, id)
        orderGroups(order)
      }
      const restored = []
      for (const saved of missing) {
        const tab = {machine:saved.machine, session:saved.session, title:saved.title, terminal:!!saved.terminal, group:id}
        const before = members(id)[saved.index]
        state.tabs.splice(before ? state.tabs.indexOf(before) : state.tabs.length, 0, tab)
        restored.push(tab)
      }
      const focus = restored.find(tab => keyOf(tab) === entry.active) || restored[0]
      if (focus) recent.set(id, keyOf(focus))
      persist()
      switchGroup(id, focus)
      return
    }
    persist()
  }
  function closeGroup(id) {
    if (detachedGroup) return window.ipc?.postMessage('close')
    const removed = members(id)
    rememberChats(id, removed, true)
    const visible = laneGroup === id && !special
    state.groups = state.groups.filter(group => group.id !== id)
    state.tabs = state.tabs.filter(tab => tab.group !== id)
    recent.delete(id)
    for (const tab of removed) onForget(tab)
    if (laneGroup === id) laneGroup = state.groups.find(group => !detached.has(group.id))?.id
    if (!active()) state.active = ''
    changed()
    if (visible) switchGroup(laneGroup)
  }
  function closeSettings() {
    if (state.settings) rememberClosed({tool:'settings'})
    const visible = special === 'settings'
    state.settings = false
    onCloseSettings?.()
    persist()
    if (visible) returnToPrevious()
    else render()
  }
  function settingsHead() {
    const head = node('div', undefined, 'family-head settings-family')
    head.dataset.special = 'settings'
    const name = button('', () => { if (special !== 'settings') onSettings() }, 'family-name')
    name.setAttribute('aria-pressed', String(special === 'settings'))
    name.append(glyph('settings'), node('b', t('Settings'), 'row-title'))
    head.append(name, closeButton(t('Close group') + ' · ' + t('Settings'), closeSettings, 'family-close'))
    return head
  }
  function settingsTab() {
    const tab = node('div', undefined, 'chat-tab settings-tab is-current')
    const title = button('', onSettings, 'chat-tab-open')
    title.setAttribute('aria-current', 'page')
    title.setAttribute('aria-controls', 'settings-view')
    title.append(glyph('settings'), node('span', t('Settings')))
    tab.append(title, closeButton(t('Close tab') + ' · ' + t('Settings'), closeSettings, 'chat-tab-close'))
    return tab
  }
  function close(tab) {
    const index = state.tabs.indexOf(tab)
    if (index < 0) return
    if (detachedGroup && state.tabs.length === 1) return window.ipc?.postMessage('close')
    rememberChats(tab.group, [tab], false)
    state.tabs.splice(index, 1)
    onForget(tab)
    if (state.active === keyOf(tab)) {
      state.active = ''
      const visible = visibleTabs()
      const next = members(tab.group)[0] || visible[index] || visible.at(-1)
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
    if (detachedGroup || (initial && !canSelect(initial.machine, initial.session))) return
    const dialog = $('chat-group-dialog')
    const excluded = new Set(detached)
    const groups = state.groups.filter(group => !detached.has(group.id)).map((group) => ({ ...group }))
    const tabs = visibleTabs()
    if (initial && !find(initial)) tabs.push({ ...initial, group: laneGroup })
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
        id = addGroup(groups)
        if (!tab) groups.at(-1).manual = true
        groups.unshift(groups.pop())
      } else if (membership.get(tab) !== id && tabs.filter(item => membership.get(item) === id).length >= capacity) {
        return full([...dialog.querySelectorAll('.folder-zone')].find(zone => zone.dataset.folder === id))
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
      const id = group?.id
      const items = tabs.filter((tab) => membership.get(tab) === id)
      const visible = group ? items : groups.flatMap(g => tabs.filter(tab => membership.get(tab) === g.id))
      const section = node('section', undefined, 'folder-zone')
      if (group) {
        section.dataset.folder = id
        drop(section, (tab) => transfer(tab, id))
      }
      const header = node('div', undefined, 'folder-header')
      const destination = button('', () => transfer(selected, id), 'folder-target')
      destination.append(glyph('folder'))
      destination.title = t('Move selected tab here')
      if (group) {
        destination.setAttribute('aria-label', destination.title + ' · ' + group.name)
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
          const other = groups.find(candidate => candidate !== group &&
            items.length + tabs.filter(tab => membership.get(tab) === candidate.id).length <= capacity)
          if (!other) return full(section)
          groups.splice(groups.indexOf(group), 1)
          for (const tab of items) membership.set(tab, other.id)
          draw()
        }, 'tab-ungroup')
        remove.disabled = groups.length === 1
        header.append(grip, destination, name, node('span', items.length + '/4'), remove)
        section.append(header)
      }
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
      if (!visible.length) section.append(node('p', t(group ? 'Drop tabs here' : 'No sessions'), 'folder-empty'))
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
      splitOverflow(tabs, groups)
      state.tabs = tabs.concat(state.tabs.filter(tab => excluded.has(tab.group)))
      state.groups = groups.concat(state.groups.filter(group => excluded.has(group.id)))
      const pending = groups.map(group => group.id)
      state.order = state.order.flatMap(key => {
        if (String(key).startsWith('@') || excluded.has(key)) return [key]
        return pending.length ? [pending.shift()] : []
      }).concat(pending)
      for (const group of state.groups) group.name = group.name.trim() || members(group.id)[0]?.title || t("New group")
      dialog.close()
      changed()
      if (follow) switchGroup(destination.group, destination)
    }
    if (initial) transfer(tabs.find((tab) => keyOf(tab) === keyOf(initial)), 'new')
    else draw()
    if (onOrganize) onOrganize(dialog)
    else dialog.showModal()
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
    open.replaceChildren(tabIcon(tab), tabDetails?.(tab) || node('span', tab.title, 'row-title'), accountBadge(tab))
    item.classList.add('session-tab')
    open.setAttribute('aria-current', tab === active() ? 'page' : 'false')
    open.title = tab.title
    open.setAttribute('aria-label', tab.title)
    const closeTab = button('×', () => close(tab), 'chat-tab-close')
    closeTab.setAttribute('aria-label', t('Close tab') + ' · ' + tab.title)
    const view = button('', null, 'icon tab-view')
    syncView(view, tab)
    controls.set(tab, { open, view })
    const media = button('', () => onGallery(tab), 'icon tab-gallery')
    media.title = t('Media and files') + ' · ' + tab.title
    media.setAttribute('aria-label', media.title)
    media.append(glyph('landscape'))
    item.append(open, media, view, closeTab)
    draggable(item, tab)
    draggable(open, tab)
    drop(item, (other, event) => {
      if (other.group === tab.group && state.tabs.includes(other)) {
        const from = state.tabs.indexOf(other)
        const to = state.tabs.indexOf(tab)
        if (to < 0 || from === to) return
        state.tabs[from] = tab
        state.tabs[to] = other
        persist()
        render()
        return
      }
      const rect = item.getBoundingClientRect()
      move(other, tab.group, tab, event.clientX > rect.left + rect.width / 2)
    })
    return item
  }
  let movingGroup = null
  let lastClick
  function groupStripe(head, group) {
    if (group.color) head.style.setProperty('--family-color', group.color)
    else head.style.removeProperty('--family-color')
  }
  let editing
  window.addEventListener('pointerdown', event => {
    if (editing && !editing.editor.contains(event.target)) editing.finish(true)
  }, true)
  function editGroup(head, group) {
    if (!group.id || head.querySelector('.family-edit')) return
    editing?.finish(true)
    const name = head.querySelector('.family-name')
    const editor = node('div', undefined, 'family-editor')
    const edit = node('input', undefined, 'family-edit')
    edit.value = group.name
    edit.maxLength = 64
    edit.setAttribute('aria-label', t('Group name'))
    const original = group.color
    const picker = node('input', undefined, 'group-color')
    picker.type = 'color'
    picker.title = t('Group color')
    picker.setAttribute('aria-label', picker.title)
    picker.value = original || '#888888'
    const reset = button(t('Default'), () => update(undefined), 'group-reset')
    function update(color) {
      group.color = color
      if (color) group.manual = true
      picker.value = color || '#888888'
      groupStripe(head, group)
      applyGroupColor()
      persist()
    }
    function finish(save) {
      editing = null
      if (!editor.isConnected) return
      editor.onfocusout = null
      if (!save) update(original)
      if (save && edit.value.trim() && edit.value.trim() !== group.name) { group.name = edit.value.trim(); group.manual = true }
      name.querySelector('b').textContent = group.name
      name.title = group.name + ' · ' + members(group.id).length + '/4'
      const close = head.querySelector('.family-close')
      if (close) {
        close.title = t('Close group') + ' · ' + group.name
        close.setAttribute('aria-label', close.title)
      }
      editor.remove()
      name.hidden = false
      persist()
    }
    picker.oninput = () => update(picker.value)
    editor.onfocusout = event => {
      if (!editor.contains(event.relatedTarget) && document.hasFocus()) finish(true)
    }
    editor.onkeydown = event => {
      if (event.isComposing || (event.key !== 'Escape' && !(event.key === 'Enter' && event.target === edit))) return
      event.preventDefault()
      event.stopPropagation()
      finish(event.key === 'Enter')
      name.focus()
    }
    editing = {editor, finish}
    editor.append(edit, picker, reset)
    name.hidden = true
    name.after(editor)
    edit.focus()
    edit.select()
    editor.scrollIntoView?.({block:'nearest', inline:'nearest'})
  }
  // Native HTML drag delegates the cursor to the OS, which shows a
  // forbidden drop outside the WebView. Keep capture for tear-off instead.
  function windowDrag(name, id) {
    name.draggable = false
    name.classList.add('can-detach')
    name.addEventListener('pointerdown', start => {
      if (!start.isPrimary || start.button !== 0 || movingGroup !== null) return
      const lane = $('group-lane')
      const pointer = start.pointerId
      name.setPointerCapture(pointer)
      const controller = new window.AbortController()
      const options = {signal: controller.signal, capture: true}
      let preview, marker
      const rail = lane.getBoundingClientRect()
      const outside = e => e.clientX < 0 || e.clientX >= window.innerWidth ||
        e.clientY < 0 || e.clientY >= window.innerHeight
      function destination(e) {
        const head = document.elementFromPoint?.(e.clientX, e.clientY)?.closest('#group-lane .family-head')
        return head && headKey(head) !== id ? head : null
      }
      function move(e) {
        if (e.pointerId !== pointer) return
        if (!preview) {
          if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 5) return
          if (!name.isConnected || !(e.buttons & 1)) return cancel()
          lane.setPointerCapture(pointer)
          movingGroup = id
          lastClick = null
          preview = node('div', undefined, 'window-drag-hint')
          preview.append(glyph('group-window'), node('span', t('Open group in new window')))
          document.body.append(preview)
        }
        const pop = outside(e)
        const leaving = e.clientY >= rail.bottom || e.clientY < rail.top ||
          e.clientX < rail.left || e.clientX >= rail.right
        const mode = pop ? 'window' : leaving ? 'pull' : 'move'
        if (document.documentElement.dataset.groupDrag !== mode) {
          document.documentElement.dataset.groupDrag = mode
          preview.hidden = mode === 'move'
          preview.lastChild.textContent = pop ? t('Release to open a new window') : t('Drag outside DECA for a new window')
        }
        if (!preview.hidden) {
          preview.style.left = Math.max(6, Math.min(e.clientX + 14, window.innerWidth - preview.offsetWidth - 6)) + 'px'
          preview.style.top = Math.max(6, Math.min(e.clientY + 14, window.innerHeight - preview.offsetHeight - 6)) + 'px'
        }
        if (marker) delete marker.dataset.drop
        marker = pop ? null : destination(e)
        if (marker) marker.dataset.drop = 'group'
      }
      function cancel() {
        controller.abort()
        if (name.hasPointerCapture(pointer)) name.releasePointerCapture(pointer)
        if (!preview) return
        preview.remove()
        if (marker) delete marker.dataset.drop
        delete document.documentElement.dataset.groupDrag
        movingGroup = null
        if (lane.hasPointerCapture(pointer)) lane.releasePointerCapture(pointer)
      }
      function finish(e) {
        if (e.pointerId !== pointer) return
        cancel()
        if (!preview) return
        if (outside(e)) return detach(id)
        const target = destination(e)
        if (!target) return
        const order = Array.from(lane.children, headKey)
        if (!order.includes(id)) return
        const next = order.filter(key => key !== id)
        next.splice(order.indexOf(headKey(target)), 0, id)
        orderGroups(next)
        render()
      }
      window.addEventListener('pointermove', move, options)
      window.addEventListener('pointerup', finish, options)
      window.addEventListener('pointercancel', e => { if (e.pointerId === pointer) cancel() }, options)
      name.addEventListener('lostpointercapture', e => {
        if (!preview && e.pointerId === pointer) cancel()
      }, options)
      lane.addEventListener('lostpointercapture', e => {
        if (e.target === lane && e.pointerId === pointer) cancel()
      }, options)
      window.addEventListener('blur', cancel, options)
      window.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
      }, options)
    })
  }
  let paintedGroup
  const stripeEffects = new Set()
  function drawGroupBoundaries() {
    const work = $('workspace').querySelector('.work-area')
    const selected = $('group-lane').querySelector('.selected-group')
    if (!selected || !work.animate || document.documentElement.dataset.motion !== 'on') return
    const bounds = work.getBoundingClientRect()
    if (!bounds.width) return
    const label = selected.getBoundingClientRect()
    const origin = Math.max(0, Math.min(bounds.width, label.left + label.width / 2 - bounds.left))
    const pace = Number(document.documentElement.style.getPropertyValue('--pace')) || 1
    const arrival = x => 240 * Math.abs(x - origin) / (x < origin ? origin || 1 : bounds.width - origin || 1)
    function stroke(element, axis, duration, delay, pseudoElement = '::after') {
      const frames = [0, 1].map(n => ({
        transform: 'scale' + axis + '(' + n + ')',
        transformOrigin: axis === 'X' ? origin + 'px center' : 'center top',
      }))
      const effect = element.animate(frames, {
        id:'deca-arrival', pseudoElement, duration:duration * pace, delay:delay * pace,
        fill:'backwards', easing: axis === 'X' ? 'linear' : 'cubic-bezier(.22,.6,.35,1)',
      })
      stripeEffects.add(effect)
      effect.onfinish = effect.oncancel = () => stripeEffects.delete(effect)
    }
    stroke(work, 'X', 240, 0)
    stroke(work, 'Y', 300, 240, '::before')
    const frame = $('group-frame')
    stroke(frame, 'Y', 300, 240, '::before')
    stroke(frame, 'X', 175, 450)
    for (const tab of $('chat-tabs').querySelectorAll('.session-tab:not(:last-child)')) {
      stroke(tab, 'Y', 65, arrival(tab.getBoundingClientRect().right - bounds.left))
    }
    for (const pane of $('session-page').querySelectorAll(':scope.multi > :is(.primary-chat,.chat-preview):not(.last-column)')) {
      stroke(pane, 'Y', 275, arrival(pane.getBoundingClientRect().right - bounds.left) + 65)
    }
  }
  function applyGroupColor() {
    const color = !special && state.groups.find(group => group.id === laneGroup)?.color
    const workspace = $('workspace')
    workspace.classList.toggle('group-framed', Boolean(color))
    if (color) workspace.style.setProperty('--active-stripe', color)
    else workspace.style.removeProperty('--active-stripe')
    for (const id of ['chat-tabs', 'session-page']) {
      const host = $(id)
      if (color) host.style.setProperty('--group-divider', color)
      else host.style.removeProperty('--group-divider')
    }
  }
  function arrange(blocks) {
    const ids = blocks.map(headKey)
    const order = [...new Set([...state.order.filter(id => ids.includes(id)), ...ids])]
    for (const head of blocks) {
      const id = headKey(head)
      const name = head.querySelector('.family-name')
      name.draggable = true
      name.ondragstart = e => {
        lastClick = null
        movingGroup = id
        e.dataTransfer.setData('text/plain', name.textContent)
        e.dataTransfer.effectAllowed = 'move'
      }
      name.ondragend = () => {
        movingGroup = null
        for (const item of blocks) delete item.dataset.drop
      }
      if (onDetach && validGroup(id) && members(id).length) windowDrag(name, id)
      head.addEventListener('dragover', e => {
        if (movingGroup === null || movingGroup === id) return
        e.preventDefault()
        head.dataset.drop = 'group'
      })
      head.addEventListener('dragleave', () => { delete head.dataset.drop })
      head.addEventListener('drop', e => {
        if (movingGroup === null || movingGroup === id) return
        e.preventDefault()
        const next = order.filter(k => k !== movingGroup)
        next.splice(order.indexOf(id), 0, movingGroup)
        movingGroup = null
        orderGroups(next)
        render()
      })
    }
    return blocks.sort((a,b) => order.indexOf(headKey(a)) - order.indexOf(headKey(b)))
  }
  function render() {
    editing?.finish(true)
    const lane = $('chat-tabs')
    const offset = lane.scrollLeft
    if (!state.groups.some(group => group.id === laneGroup)) laneGroup = active()?.group || fallbackGroup()
    applyGroupColor()
    const groups = state.groups.filter(group => !detached.has(group.id))
    const blocks = groups.map(group => {
      const tabs = members(group.id)
      const head = node('div', undefined, 'family-head')
      const name = button('', e => {
        if (group.id && e.detail && lastClick?.id === group.id && e.timeStamp - lastClick.time < 450) {
          lastClick = null
          return editGroup(head, group)
        }
        lastClick = e.detail ? { id: group.id, time: e.timeStamp } : null
        if (special || group.id !== laneGroup) switchGroup(group.id)
      }, 'family-name')
      name.ondblclick = () => { if (name.isConnected) editGroup(head, group) }
      head.dataset.group = group.id
      name.title = group.name + ' · ' + tabs.length + '/4'
      name.setAttribute('aria-pressed', String(!special && group.id === laneGroup))
      name.append(node('b', group.name, 'row-title'), node('span', String(tabs.length), 'group-count-badge'))
      if (detachedGroup) dragHome(name)
      head.classList.toggle('selected-group', !special && group.id === laneGroup)
      groupStripe(head, group)
      head.append(name)
      markGroup(head, tabs)
      if (group.id && !detachedGroup) head.append(closeButton(t('Close group') + ' · ' + group.name, () => closeGroup(group.id), 'family-close'))
      drop(head, (tab) => move(tab, group.id))
      return head
    })
    if (reports.length) blocks.push(htmlHead())
    if (state.settings) blocks.push(settingsHead())
    if (telegramTabs.length) blocks.push(telegramHead())
    for (const tool of tools.values()) blocks.push(toolHead(tool))
    $('group-lane').replaceChildren(...(detachedGroup ? blocks : arrange(blocks)))
    $('group-lane').querySelector('[aria-pressed=true]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
    const selectedId = special ? null : laneGroup
    if (paintedGroup !== selectedId) {
      for (const effect of stripeEffects) effect.cancel()
      stripeEffects.clear()
      paintedGroup = selectedId
      if (selectedId) queueMicrotask(() => {
        if (paintedGroup === selectedId && !stripeEffects.size) drawGroupBoundaries()
      })
    }
    $('chat-groups').hidden = !!detachedGroup || (!!special && special !== 'html')
    $('toggle-inspector').disabled = Boolean(special)
    $('inspector').hidden = Boolean(special) || !state.inspector
    $('toggle-inspector').setAttribute('aria-expanded', String(!$('inspector').hidden))
    $('chat-deck').hidden = false
    if (special) {
      onPreview([], 0)
      if (special === 'html') {
        lane.replaceChildren(...reports.map(htmlTab))
        $('chat-groups').replaceChildren(icon('plus', 'Open HTML', () => $('open-html').click()))
      } else if (tools.has(special)) lane.replaceChildren(toolTab(tools.get(special)))
      else if (special === 'telegram') lane.replaceChildren(...telegramTabs.map(telegramTab))
      else lane.replaceChildren(settingsTab())
      lane.querySelector('.is-current')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
      lane.ondragover = lane.ondragleave = lane.ondrop = null
      return
    }
    lane.replaceChildren(...members(laneGroup).map(tabElement))
    if (!lane.childElementCount) {
      const hint = node('span', t('Drag a chat here'), 'subtle')
      lane.append(hint)
    }
    drop(lane, (tab) => move(tab, laneGroup))
    lane.scrollLeft = offset
    lane.querySelector('[aria-current=page]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
    if (detachedGroup) return columns()
    const add = icon('tab-groups', 'Tab groups', () => organize(), 'chat-group-add')
    if (!onOrganize) add.setAttribute('aria-haspopup', 'dialog')
    add.setAttribute('aria-controls', 'chat-group-dialog')
    drop(add, (tab) => organize(tab))
    $('chat-groups').replaceChildren(add)
    columns()
  }
  $('create-tab-group').onclick = () => {
    if (detachedGroup) return
    const id = addGroup(state.groups)
    state.groups.at(-1).manual = true
    switchGroup(id)
    onCreate?.()
  }
  $('chat-group-cancel').onclick = () => $('chat-group-dialog').close()
  $('toggle-inspector').onclick = () => {
    state.inspector = !state.inspector
    changed()
    onInspect()
  }
  return {
    render,
    tabs: visibleTabs,
    canSelect,
    admitSidebar(machine, session, title) {
      if (!canSelect(machine, session, true)) return false
      const tab = find({ machine, session })
      $('group-warning').hidden = true
      // From a tool, return to an open chat in its own group.
      if (tab && (special || tab.group === laneGroup)) return true
      if (members(laneGroup).length >= capacity) {
        full([...$('group-lane').children].find(head => head.dataset.group === laneGroup))
        return false
      }
      if (tab) {
        if (recent.get(tab.group) === keyOf(tab)) recent.delete(tab.group)
        tab.group = laneGroup
      } else state.tabs.push({ machine, session, title, group: laneGroup })
      return true
    },
    step(direction) {
      const heads = [...$('group-lane').children]
      const current = heads.findIndex(head => head.querySelector('[aria-pressed=true]'))
      for (let offset = 1; offset < heads.length; offset++) {
        const head = heads[(current + offset * direction + heads.length) % heads.length]
        head.querySelector('.family-name').click()
        return
      }
    },
    reopen,
    dismiss(all) {
      if (tools.has(special)) return closeTool(special)
      if (special === 'settings') return closeSettings()
      if (special === 'html') return closeReport(all ? undefined : currentReport)
      if (special === 'telegram') return closeTelegram(all ? undefined : currentTelegram.id)
      if (all) closeGroup(laneGroup)
      else {
        const focused = $('chat-tabs').querySelector('.chat-tab.is-current .chat-tab-close')
        if (focused) focused.click()
        else if (active()) close(active())
      }
    },
    latestUnread() {
      return visibleTabs().filter(tab => unread.has(tab)).sort((a, b) =>
        unread.get(b).time - unread.get(a).time || unread.get(b).id - unread.get(a).id)[0]
    },
    mark(machine, session, value, ts, id) {
      const tab = find({ machine, session })
      if (!tab) return
      const changed = unread.has(tab) !== value
      if (value) unread.set(tab, { time: Date.parse(ts) || 0, id: Number(id) || 0 })
      else unread.delete(tab)
      if (!changed) return
      const head = [...$('group-lane').children].find(head => head.dataset.group === tab.group)
      if (head) markGroup(head, members(tab.group))
    },
    report(path, key) {
      if (detachedGroup) return
      const match = reports.find(item => item.path.toLowerCase() === path.toLowerCase())
      if (match) match.frame.remove()
      const frame = node('iframe')
      frame.title = path.split('/').pop()
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.referrerPolicy = 'no-referrer'
      frame.src = '/html-preview/' + key
      $('html-page').append(frame)
      const report = match || { path }
      report.frame = frame
      if (!match) reports.push(report)
      openReport(report)
    },
    leaveHtml() {
      if (special !== 'html') return
      leaveSpecial()
      render()
    },
    openTool, closeTool,
    leaveTool() {
      if (!tools.has(special)) return
      leaveSpecial()
      render()
    },
    openTelegram, closeTelegram,
    leaveTelegram() {
      if (special !== 'telegram') return
      leaveSpecial()
      render()
    },
    openSettings(restoring) {
      if (detachedGroup) return
      if (special === 'settings') return
      if (restoring && initial && state.tabs.includes(initial)) state.active = keyOf(initial)
      enterSpecial('settings')
      state.settings = true
      persist()
      render()
    },
    leaveSettings() {
      if (special !== 'settings') return
      leaveSpecial()
      render()
    },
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
          if (tabDetails) open.children[1].replaceWith(tabDetails(tab))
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
      if (!canSelect(machine, session)) return
      let tab = find({ machine, session })
      if (!tab) {
        const group = members(laneGroup).length < capacity ? laneGroup : addGroup(state.groups)
        tab = { machine, session, title, group }
        state.tabs.push(tab)
      }
      leaveSpecial()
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
