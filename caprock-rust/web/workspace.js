import { parseNotification } from './clickup.js'
import { hotkeys } from './hotkeys.js'
import { cancelVoice, revealText, voiceButton, voicePlayer } from './voice.js'
import { openTerminal } from './terminal.js'
import { activityText, languageKey, selectedLanguage, localizeStatic, t, translatedError } from './i18n.js'
import { connectionPanels } from './workspace-settings.js'
import { chatDeck } from './chat-deck.js'
import { followingHistory, mediaPaths, mediaFigure, linkMedia, embeddedMedia, replyMediaPaths, sentMediaPaths } from './operation-media.js'
import { codeBlock, prose, operationInput, operationOutput } from './prose.js'

localizeStatic()

const $ = (id) => document.getElementById(id)
const encode = encodeURIComponent
const phoneToken = 'caprock-rust.device'
const narrow = matchMedia('(max-width: 700px)')
let connection = {}
let machines = []
let machineStates = new Map()
let daemonOnline = false
let overviewPending = false
let target = 'local'
let sessions = []
let projects = []
let nexusTopics = []
let topicAgents = new Map()
let nexusUnavailable = false
let search = ''
let active = null
let activeMachine = 'local'
let page = 'welcome'
let navigation = 0
const terminals = new Map()
const termTemplate = $('term-view')
termTemplate.remove()
function eachTerminal(run) {
  for (const pane of terminals.values()) if (pane.client) run(pane.client)
}
let events = new Map()
let moreEvents = false
let expandedActivity = new Set()
let taskResults = new Map()
const sideChats = new Map()
let catalog = []
let launchProjects = []
let launchAccounts = []
let launchNexusTopics = []
let launchLoaded = false
let launchGeneration = 0
let launchBusy = false
let launchSettings
let launchHome = ''
let kimi = false
let settings = {}

function stored(key, value) {
  try {
    if (value !== undefined) localStorage.setItem(key, value)
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

let token = stored(phoneToken)
const themeKey = 'caprock-rust.theme'
const themeNames = { duat: 'Glass Dark', light: 'Glass Light', 'paper-dark': 'Paper Dark', 'paper-light': 'Paper Light' }
function setPreset(preset) {
  const data = document.documentElement.dataset
  data.preset = preset
  data.theme = preset.endsWith('light') ? 'light' : 'duat'
  data.material = preset.startsWith('paper-') ? 'paper' : 'glass'
}
const currentTheme = stored(themeKey)
setPreset(Object.hasOwn(themeNames, currentTheme) ? currentTheme : 'duat')

function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text !== undefined) element.textContent = text
  if (className) element.className = className
  return element
}

function button(text, action, className) {
  const control = node('button', text, className)
  control.type = 'button'
  control.addEventListener('click', action)
  return control
}

function glyph(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '#icon-' + name)
  svg.append(use)
  return svg
}

function field(name, control) {
  const label = node('label', name)
  label.append(control)
  return label
}

function input(name, initial = '') {
  const control = node('input')
  control.name = name
  control.value = initial
  control.spellcheck = false
  return control
}

function fill(select, options, selected = '') {
  select.replaceChildren(...options.map(([value, label, disabled]) => {
    const option = new Option(label, value)
    option.disabled = Boolean(disabled)
    return option
  }))
  if (options.some(([value]) => String(value) === String(selected))) select.value = String(selected)
}

async function api(path, method = 'GET', body) {
  const headers = { 'X-Caprock-Rust': '1' }
  if (token) headers['X-Caprock-Device'] = token
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch('/api/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(72000),
  })
  const data = await response.json()
  if (!response.ok) {
    if (response.status === 401 && connection.mode === 'phone' && path !== 'pair') connect()
    if (response.status === 403 && connection.mode === 'phone' && path !== 'connection') refreshRole()
    const error = new Error(translatedError(data?.error || t('Request failed ({status}).', { status: response.status })))
    error.code = data?.code
    error.status = response.status
    throw error
  }
  return data
}

function onTarget(machine, operation, method, body) {
  return api('target/' + encode(machine) + '/' + operation, method, body)
}

function allowWork(machine = target) {
  if (!daemonOnline || connection.role === 'viewer' || connection.role === 'unpaired') return false
  const linked = machines.find((item) => item.id === machine)
  return machine === 'local' || (linked?.role !== 'viewer' && machineState(linked)?.status === 'online')
}

function machineOptions() {
  return [['local', connection.mode === 'phone' ? t('Paired computer') : t('This computer')],
    ...machines.map((item) => [item.id, item.name + ' · ' + machineStatus(machineState(item).status)])]
}

const machineState = (machine) => machine && (machineStates.get(machine.id) || machine)
const machineStatus = (status) => ({
  online: t('Online'), offline: t('Offline'), idle: t('Unchecked'), connecting: t('Connecting'), pending: t('Awaiting approval'),
  revoked: t('Revoked'), refused: t('Refused'), timeout: t('Timed out'), closed: t('Closed'), error: t('Unavailable'),
}[status] || t('Unknown'))

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const motionKey = 'deca.motion'
const savedMotion = stored(motionKey)
let motionMode = ['on', 'off', 'system'].includes(savedMotion)
  ? savedMotion : window.__CAPROCK_NATIVE__ ? 'on' : 'system'
const motionEnabled = () => motionMode === 'on' || (motionMode === 'system' && !reducedMotion.matches)
const paceKey = 'deca.motion-pace'
const paceFactors = { brisk: .72, smooth: 1, relaxed: 1.26 }
let pace = Object.hasOwn(paceFactors, stored(paceKey)) ? stored(paceKey) : 'smooth'
function syncMotion() {
  document.documentElement.style.setProperty('--pace', String(paceFactors[pace]))
  for (const select of document.querySelectorAll('select[data-motion-pace]')) {
    select.value = pace
    select.disabled = !motionEnabled()
  }
  document.documentElement.dataset.motion = motionEnabled() ? 'on' : 'off'
  if (!motionEnabled()) {
    for (const animation of document.getAnimations?.() || []) {
      if (animation.id === 'deca-arrival' || animation.id === 'deca-drawer') animation.cancel()
    }
  }
  for (const select of document.querySelectorAll('select[data-motion-mode]')) select.value = motionMode
}
syncMotion()
reducedMotion.addEventListener('change', syncMotion)

function motionControl() {
  const select = node('select')
  select.dataset.motionMode = ''
  fill(select, [['on', t('On')], ['system', t('Follow system')], ['off', t('Off')]], motionMode)
  select.onchange = () => {
    motionMode = select.value
    stored(motionKey, motionMode)
    syncMotion()
    slideIn(select.closest('.panel, .appearance-popover')?.querySelector('.theme-picker'), -20)
  }
  const label = field(t('Animations'), select)
  label.className = 'motion-control'
  const speed = node('select')
  speed.dataset.motionPace = ''
  speed.disabled = !motionEnabled()
  fill(speed, [['brisk', t('Brisk')], ['smooth', t('Smooth')], ['relaxed', t('Relaxed')]], pace)
  speed.onchange = () => {
    pace = speed.value
    stored(paceKey, pace)
    syncMotion()
    const sample = speed.closest('.panel, .appearance-popover')?.querySelector('.theme-picker')
    stagger(sample, 0, 12, 'navigation')
  }
  const paceLabel = field(t('Motion pace'), speed)
  paceLabel.className = 'motion-control'
  const controls = node('div', undefined, 'motion-options')
  controls.append(label, paceLabel)
  return controls
}

const transitions = new WeakMap()
// Duration, gap, total delay budget, initial opacity and easing, by interaction.
const travel = 'cubic-bezier(.36,.09,.26,1)'
const settle = 'cubic-bezier(.26,.12,.25,1)'
const profiles = {
  navigation: [760, 68, 245, .48, travel],
  panel: [780, 0, 0, .54, travel],
  fields: [610, 55, 190, .65, settle],
  branch: [640, 58, 185, .54, travel],
  tabs: [560, 46, 135, .66, settle],
  operation: [520, 48, 155, .62, settle],
  hint: [320, 0, 0, .68, settle],
  reorder: [580, 0, 0, 1, settle],
}
function slideIn(element, x, y = 0, role = 'panel', delay = 0) {
  if (!motionEnabled() || !element?.animate) return
  const [duration,,, opacity, easing] = profiles[role]
  const previous = transitions.get(element)
  const interrupted = previous?.playState === 'running'
  const start = interrupted ? getComputedStyle(element) : null
  const from = start ? { opacity: start.opacity, translate: start.translate }
    : { opacity, translate: x + 'px ' + y + 'px' }
  previous?.cancel()
  const speed = paceFactors[pace]
  const motion = element.animate([from, { opacity: 1, translate: '0px 0px' }],
    { id: 'deca-arrival', duration: duration * speed, delay: interrupted ? 0 : delay * speed,
      fill: 'backwards', easing })
  transitions.set(element, motion)
}

// Measure before starting any motion. Stagger only visible items, even in a long history.
function stagger(container, x, y, role = 'fields', selector = ':scope > *') {
  if (!motionEnabled() || !container?.animate || !container.isConnected) return
  const bounds = container.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  const visible = []
  for (const item of container.querySelectorAll(selector)) {
    const rect = item.getBoundingClientRect()
    if (!rect.width || !rect.height || rect.bottom <= Math.max(0, bounds.top) ||
        rect.top >= Math.min(window.innerHeight, bounds.bottom) || rect.right <= Math.max(0, bounds.left) ||
        rect.left >= Math.min(window.innerWidth, bounds.right)) continue
    visible.push(item)
    if (visible.length === 16) break
  }
  const [,interval,budget] = profiles[role]
  const gap = Math.min(interval, budget / Math.max(1, visible.length - 1))
  visible.forEach((item, index) => slideIn(item, x, y, role, Math.round(index * gap)))
}

let sidebarMotion = []
function sidebar(open, remember = false) {
  const panel = $('sidebar')
  const work = $('workspace').querySelector('.work-area')
  const animate = !narrow.matches && panel.animate && motionEnabled() &&
    $('workspace').classList.contains('collapsed') === open && (remember || page === 'session')
  const before = animate && work.getBoundingClientRect()
  for (const effect of sidebarMotion) effect.cancel()
  sidebarMotion = []
  $('workspace').classList.toggle('collapsed', !open)
  if (before) {
    // Resolve the new column widths once. Only compositor transforms change during the slide.
    const after = work.getBoundingClientRect()
    const delta = before.left - after.left
    if (delta && after.width) {
      const timing = { duration: 100, easing: 'linear' }
      sidebarMotion = [
        panel.animate([{ translate: delta + 'px', visibility: 'visible' },
          { translate: '0px', visibility: 'visible' }], timing),
        work.animate([{ transformOrigin: 'left', transform: 'translateX(' + delta + 'px) scaleX(' + before.width / after.width + ')' },
          { transformOrigin: 'left', transform: 'translateX(0) scaleX(1)' }], timing),
      ]
    }
  }
  $('toggle-nav').setAttribute('aria-expanded', String(open))
  if (remember && !narrow.matches) stored('caprock-rust.sidebar', open ? 'open' : 'closed')
  eachTerminal(client => client.resize())
}

sidebar(!narrow.matches && stored('caprock-rust.sidebar') !== 'closed')
narrow.addEventListener('change', () => sidebar(!narrow.matches && stored('caprock-rust.sidebar') !== 'closed'))
$('toggle-nav').onclick = () => sidebar($('workspace').classList.contains('collapsed'), true)
$('welcome-sessions').onclick = () => workspaceSearch(true)

function workspaceSearch(open) {
  const input = $('workspace-search')
  input.hidden = !open
  $('search-toggle').setAttribute('aria-expanded', String(open))
  if (open) {
    sidebar(true)
    input.focus()
    return
  }
  input.value = search = ''
  drawSessions()
  $('search-toggle').focus()
}
$('search-toggle').onclick = () => workspaceSearch($('workspace-search').hidden)
$('workspace-search').oninput = (event) => {
  search = event.target.value.trim().toLocaleLowerCase()
  drawSessions()
}
$('workspace-search').onkeydown = (event) => {
  if (event.key === 'Escape') workspaceSearch(false)
}
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && connection.role !== 'unpaired') {
    event.preventDefault()
    workspaceSearch(true)
  }
})

const root = document.documentElement
const rgb = color => color.slice(1).match(/../g).map(part => parseInt(part, 16))
function luminance(channels) {
  return channels.reduce((sum, channel, i) => {
    const v = channel / 255
    return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  }, 0)
}

const roles = {
  ok: ['Success', 'Connected, working, complete, available quota, additions, strings, ANSI green'],
  info: ['Information', 'Pending operations, Codex, Telegram, speakers, types, ANSI blue'],
  warn: ['Attention', 'Waiting, interrupted, permissions, low quota, numbers, ANSI yellow'],
  danger: ['Error', 'Failures, critical quota, close, deletions, ANSI red'],
  delegate: ['Delegation', 'Managers, Nexus, Kimi, keywords, ANSI magenta'],
  claude: ['Claude', 'Claude accounts, sessions and badges'],
  cyan: ['Terminal', 'ANSI cyan'],
}
const neutralRoles = {
  inverse: 'Primary button text', terminal: 'Terminal background', shade: 'Shadows',
  page: 'Window', panel: 'Panels and menus', surface: 'Controls and hover', field: 'Input fields',
  line: 'Dividers', edge: 'Borders', text: 'Main text', muted: 'Secondary text', faint: 'Hints',
  inactive: 'Inactive sessions', ink: 'Buttons, focus and icons', selected: 'Selected rows',
  'tab-fill': 'Tabs and navigation', 'message-fill': 'Sent messages',
}
const colorsKey = 'deca.technical-colors'
let custom = {}
try {
  const values = JSON.parse(stored(colorsKey))
  if (values && typeof values === 'object' && !Array.isArray(values)) custom = values
} catch {}
function syncPalette(scope = document) {
  const preset = root.dataset.preset
  for (const key of Object.keys(roles)) {
    const value = custom[preset]?.[key]
    if (/^#[0-9a-f]{6}$/i.test(value)) root.style.setProperty('--' + key, value)
    else root.style.removeProperty('--' + key)
  }
  const styles = getComputedStyle(root)
  for (const row of scope.querySelectorAll('.technical [data-tone]')) {
    const key = row.dataset.tone
    const value = styles.getPropertyValue('--' + key).trim()
    const input = row.querySelector('input')
    if (input) {
      input.value = value
      const panel = rgb(styles.getPropertyValue('--panel').trim())
      for (const sample of row.querySelectorAll('.tone-ramp i')) {
        const weight = parseInt(sample.textContent, 10) / 100
        const mixed = rgb(value).map((v,i) => weight * v + (1 - weight) * panel[i])
        sample.style.color = luminance(mixed) > .179 ? '#000' : '#fff'
      }
      const a = luminance(rgb(value)), b = luminance(panel)
      const ratio = (Math.max(a,b) + .05) / (Math.min(a,b) + .05)
      row.querySelector('small').textContent = (ratio < 4.5 ? '! ' : '') + ratio.toFixed(2) + ':1'
    }
    row.querySelector('code').textContent = value.toUpperCase()
  }
}
function paletteControls() {
  const section = node('div', undefined, 'technical')
  section.append(node('h3', t('Technical colors')), node('p', t('Panel mixes and text contrast. ! means below 4.5:1.'), 'subtle'))
  const save = () => {
    stored(colorsKey, JSON.stringify(custom))
    syncPalette()
    eachTerminal(client => client.updateTheme())
  }
  for (const [key, [title, usage]] of Object.entries(roles)) {
    const row = node('label')
    row.dataset.tone = key
    const input = node('input')
    input.type = 'color'
    input.setAttribute('aria-label', t(title))
    input.oninput = () => {
      const preset = root.dataset.preset
      custom[preset] = { ...custom[preset], [key]: input.value }
      save()
    }
    const ramp = node('span', undefined, 'tone-ramp')
    for (const percent of [10, 20, 40, 70, 100]) {
      const sample = node('i', percent + '%')
      sample.style.backgroundColor = 'color-mix(in srgb, var(--' + key + ') ' + percent + '%, var(--panel))'
      ramp.append(sample)
    }
    row.append(input, node('strong', t(title)), node('code'), node('small'), ramp, node('span', t(usage), 'tone-usage'))
    section.append(row)
  }
  const details = node('details')
  details.append(node('summary', t('Neutral colors')))
  for (const [key, title] of Object.entries(neutralRoles)) {
    const row = node('div')
    row.dataset.tone = key
    const sample = node('i')
    sample.style.backgroundColor = 'var(--' + key + ')'
    row.append(sample, node('span', t(title)), node('code'))
    details.append(row)
  }
  section.append(details, button(t('Reset theme colors'), () => { delete custom[root.dataset.preset]; save() }))
  return section
}
let updateGlass
function refreshTheme() {
  const light = root.dataset.theme === 'light'
  const toggle = $('theme-toggle')
  toggle.replaceChildren(glyph(light ? 'moon' : 'sun'))
  toggle.title = t(light ? 'Switch to dark theme' : 'Switch to light theme')
  toggle.setAttribute('aria-label', toggle.title)
  for (const control of document.querySelectorAll('[data-choose-theme]')) {
    control.setAttribute('aria-pressed', String(control.dataset.chooseTheme === root.dataset.preset))
  }
  updateGlass?.()
  syncPalette()
  eachTerminal(client => client.updateTheme())
}
function chooseTheme(theme) {
  setPreset(theme)
  stored(themeKey, theme)
  refreshTheme()
}
function themePicker(preview = false) {
  const picker = node('div', undefined, 'theme-picker' + (preview ? ' previews' : ''))
  picker.setAttribute('role', 'group')
  picker.setAttribute('aria-label', t('Theme'))
  for (const [theme, name] of Object.entries(themeNames)) {
    const control = button('', () => chooseTheme(theme))
    control.dataset.chooseTheme = theme
    control.setAttribute('aria-pressed', String(root.dataset.preset === theme))
    const glass = theme === 'duat' || theme === 'light'
    const icon = glyph(glass ? (theme === 'duat' ? 'glass-dark' : 'glass-light') :
      (theme.endsWith('light') ? 'sun' : 'moon'))
    if (preview) {
      const sample = node('span', undefined, 'theme-sample')
      sample.setAttribute('aria-hidden', 'true')
      if (glass) sample.append(icon)
      else sample.append(node('i'), node('i'), node('i'))
      control.append(sample)
    }
    if (!preview || !glass) control.append(icon)
    control.append(t(name))
    picker.append(control)
  }
  return picker
}
$('theme-toggle').onclick = () => {
  const light = root.dataset.theme === 'light'
  chooseTheme(root.dataset.material === 'paper' ? (light ? 'paper-dark' : 'paper-light') : (light ? 'duat' : 'light'))
}
refreshTheme()

function installWindowAppearance(windowAction) {
  const key = 'caprock-rust.window-appearance'
  const transparency = $('appearance-transparency')
  const modes = [...document.querySelectorAll('input[name="window-blur"]')]
  let saved = {}
  try { saved = JSON.parse(stored(key)) ?? {} } catch {}
  const preferences = {
    presetVersion: 1,
    transparency: Number.isInteger(saved.transparency) && (saved.presetVersion || saved.transparency !== 30) && saved.transparency >= 0 && saved.transparency <= 100
      ? saved.transparency : Number(transparency.defaultValue),
    blur: modes.some((mode) => mode.value === saved.blur) ? saved.blur : 'strong',
  }
  const save = () => stored(key, JSON.stringify(preferences))
  const applyTint = () => {
    const value = root.dataset.material === 'paper' ? 0 : preferences.transparency
    transparency.value = value
    const background = getComputedStyle(root).getPropertyValue('--page').trim()
    root.style.setProperty('--window-tint', 'rgb(' + rgb(background).join(' ') + ' / ' + (100 - value) + '%)')
    $('transparency-percent').value = value + '%'
    transparency.setAttribute('aria-valuetext', value + '%')
  }
  let lastBlur
  const syncMaterial = () => {
    const paper = root.dataset.material === 'paper'
    const blur = paper ? 'off' : preferences.blur
    transparency.disabled = paper
    for (const mode of modes) {
      mode.disabled = paper
      mode.checked = mode.value === blur
    }
    if (blur !== lastBlur) windowAction('blur-' + blur)
    lastBlur = blur
  }
  $('window-palette').append(paletteControls())
  $('appearance-themes').append(themePicker())
  $('appearance-themes').after(motionControl())
  updateGlass = () => {
    syncMaterial()
    applyTint()
  }
  refreshTheme()
  save()
  transparency.oninput = () => {
    preferences.transparency = Number(transparency.value)
    applyTint()
    save()
  }
  for (const mode of modes) {
    mode.onchange = () => {
      if (!mode.checked) return
      preferences.blur = mode.value
      syncMaterial()
      save()
    }
  }
}

if (window.__CAPROCK_NATIVE__ && window.ipc?.postMessage) {
  document.documentElement.dataset.native = 'windows'
  const windowAction = (action) => window.ipc.postMessage(action)
  installWindowAppearance(windowAction)
  const syncBackdrop = () => windowAction(document.documentElement.dataset.theme === 'light' ? 'theme-light' : 'theme-dark')
  new MutationObserver(syncBackdrop).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  syncBackdrop()
  for (const control of document.querySelectorAll('[data-window-action]')) {
    control.onclick = () => windowAction(control.dataset.windowAction)
  }
  const drag = document.querySelector('[data-window-drag]')
  drag.onpointerdown = (event) => {
    if (event.button === 0 && event.detail < 2) windowAction('drag')
  }
  drag.ondblclick = () => windowAction('maximize')
  const resizeDirection = (event) => {
    if (root.dataset.maximized === 'true' || root.dataset.fullscreen === 'true') return ''
    const vertical = event.clientY <= 5 ? 'n' : event.clientY >= innerHeight - 5 ? 's' : ''
    const horizontal = event.clientX <= 5 ? 'w' : event.clientX >= innerWidth - 5 ? 'e' : ''
    return vertical + horizontal
  }
  document.addEventListener('pointerdown', (event) => {
    const direction = resizeDirection(event)
    if (event.button !== 0 || !direction) return
    event.preventDefault()
    event.stopPropagation()
    windowAction('resize-' + direction)
  }, true)
  document.addEventListener('pointermove', (event) => {
    document.documentElement.dataset.resize = resizeDirection(event)
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'F11') {
      event.preventDefault()
      if (!event.repeat) windowAction('fullscreen')
    }
  })
}

function show(next) {
  dismissOperation()
  navigation++
  if (page === 'session' && next !== 'session') rememberChat()
  page = next
  for (const id of ['projects-page', 'settings-page', 'computers-page']) $(id).removeAttribute('aria-current')
  if (next !== 'session') {
    cancelVoice()
    for (const tab of terminals.keys()) disposeTerminal(tab)
    deck.refreshViews()
  }
  for (const [section, element] of Object.entries({
    welcome: 'welcome', pairing: 'pairing', session: 'session-page', manage: 'manage-page',
  })) $(element).hidden = next !== section
  if (narrow.matches) sidebar(false)
  if (next === 'session' && sideChats.size) {
    for (const view of sideChats.values()) void syncPaneAccess(view)
    queueMicrotask(() => refreshSideChat(true))
  }
}

function connectionStatus(text, online = false) {
  $('connection').textContent = text
  $('connection').title = text
  $('connection').classList.toggle('online', online)
}

function drawRole() {
  const viewer = connection.role === 'viewer'
  $('welcome-agent').hidden = viewer
  $('new-agent').hidden = viewer
  fillTargets()
  if (active && page === 'session') sessionHeader()
  for (const view of sideChats.values()) void syncPaneAccess(view)
}

async function refreshRole() {
  if (connection.mode !== 'phone' || !token) return
  try {
    const state = await api('connection')
    if (state.role === 'unpaired') {
      await connect()
    } else if (state.role !== connection.role) {
      connection = state
      drawRole()
      if (state.role === 'viewer' && page === 'session') showTab('chat')
    }
  } catch {
    // The next successful round trip will carry the current role.
  }
}

const screenKey = 'deca.desktop.screen'
const browserKey = machine => 'deca.desktop.sidebar.' + machine
const desktop = () => window.__CAPROCK_NATIVE__ && connection.mode === 'desktop'
const shortcutPanel = hotkeys({ node, button, stored, t, desktop })
function saveScreen(screen) {
  if (desktop()) stored(screenKey, JSON.stringify({ screen, machine: target }))
}
function readSidebar(machine) {
  if (!desktop() || browsers.has(machine)) return
  const group = stored(browserKey(machine))
  if (group !== null) browsers.set(machine, group)
}
let startupPending = true
async function restoreWorkspace() {
  if (!startupPending || !desktop() || page !== 'welcome' || navigation) return
  startupPending = false
  let saved
  try { saved = JSON.parse(stored(screenKey)) } catch {}
  const tab = deck.initial
  const machine = saved?.machine || tab?.machine || 'local'
  if (machine !== 'local' && !machines.some(item => item.id === machine)) return
  if (machine !== target) {
    const ticket = navigation
    await changeTarget(machine)
    if (navigation !== ticket + 1 || target !== machine) return
  }
  if (saved?.screen === 'settings-page') return settingsPage()
  if (saved?.screen === 'projects-page') return projectsPage()
  if (saved?.screen === 'computers-page') return computersPage()
  if (saved?.screen === 'welcome' || !tab || tab.machine !== target) return
  await selectTab(tab, { terminal: saved?.screen === 'terminal' })
}

let connecting = false
async function connect() {
  if (connecting) return
  connecting = true
  $('retry').hidden = true
  connectionStatus(t('Connecting'))
  let state
  try {
    state = await api('connection')
    connection = state
    if (desktop() && state.role === 'owner') void refreshInbox()
    if (state.mode === 'phone' || state.role === 'unpaired') drawAccounts(null)
    const unpaired = state.role === 'unpaired'
    daemonOnline = !unpaired
    $('target').disabled = unpaired
    $('toggle-nav').disabled = unpaired
    $('computers-page').hidden = state.mode === 'phone'
    $('welcome-sessions').hidden = false
    if (unpaired) {
      token = null
      stored(phoneToken, '')
      active = null
      chatCache.clear()
      events = new Map()
      $('messages').replaceChildren()
      drafts.clear()
      show('pairing')
      sidebar(false)
      connectionStatus(t('Unpaired'))
      $('work-count').hidden = true
      return
    }
    if (page === 'pairing') show('welcome')
    $('welcome-text').textContent = t('Open a session from the sidebar or start an agent in a project folder.')
    drawRole()
    readSidebar(target)
    const linked = state.mode === 'phone' ? Promise.resolve() : refreshMachines(true)
    await Promise.all([refreshSessions(), refreshOverview(), linked])
    if (daemonOnline) await restoreWorkspace()
  } catch (error) {
    daemonOnline = false
    fillTargets()
    $('welcome-text').textContent = error.message
    $('retry').hidden = false
  } finally {
    connecting = false
  }
}

function fillTargets() {
  if (target !== 'local' && !machines.some((item) => item.id === target)) resetTarget('local')
  const options = machineOptions()
  if (JSON.stringify(options) !== $('target').dataset.options) {
    fill($('target'), options, target)
    $('target').dataset.options = JSON.stringify(options)
  } else {
    $('target').value = target
  }
  $('project-add').hidden = !allowWork()
  $('new-agent').disabled = !allowWork()
  $('welcome-agent').disabled = !allowWork()
  if (connection.role === 'unpaired') return
  const status = machineState(machines.find((item) => item.id === target))
  connectionStatus(!daemonOnline ? t('Disconnected') : status ? machineStatus(status.status) :
    connection.role === 'viewer' ? t('View only') : t('Connected'), daemonOnline && (!status || status.status === 'online'))
}

let machinesGeneration = 0
async function refreshMachines(check = false) {
  const generation = ++machinesGeneration
  try {
    const result = await api(check ? 'check-machines' : 'machines')
    if (generation !== machinesGeneration) return
    machines = result.machines || []
    if (check) machineStates.clear()
  } catch {
    // Older daemons can still run local sessions.
  }
  fillTargets()
  drawMachineDetails()
}

async function refreshOverview() {
  if (overviewPending || !connection.role || connection.role === 'unpaired') return
  overviewPending = true
  const count = $('work-count')
  const role = connection
  try {
    const data = await api('overview')
    if (role !== connection) return
    daemonOnline = true
    machineStates = new Map(data.machines.map((machine) => [machine.id, machine]))
    $('work-value').textContent = `${data.working} / ${data.total}` + (data.partial ? ' · ' + t('Partial') : '')
    count.title = t('{working} working of {total} open sessions', data) + (data.partial ? ' · ' + t('Some linked computers did not respond.') : '')
    count.setAttribute('aria-label', count.title)
    count.hidden = false
    $('retry').hidden = true
  } catch (error) {
    if (role !== connection) return
    if (error.status === 502 || error.status === 503 || error.status === undefined) {
      daemonOnline = false
      $('welcome-text').textContent = error.message
      $('retry').hidden = false
    }
    $('work-value').textContent = t('Sessions unavailable')
    count.title = error.message
    count.setAttribute('aria-label', count.textContent)
    count.hidden = false
  } finally {
    overviewPending = false
    fillTargets()
    drawMachineDetails()
  }
}

const sessionRequests = new Map()
function refreshSessions() {
  const machine = target
  if (!sessionRequests.has(machine)) {
    sessionRequests.set(machine, readSessions(machine).finally(() => sessionRequests.delete(machine)))
  }
  return sessionRequests.get(machine)
}

let incompleteSessions = false
async function sessionPage(machine) {
  const recent = await onTarget(machine, 'sessions')
  if (recent.length < 80) return { rows: recent, partial: false }
  const live = await onTarget(machine, 'sessions?active=true').catch(() => null)
  if (!Array.isArray(live)) return { rows: recent, partial: true }
  const byID = new Map(recent.map((row) => [row.session_id, row]))
  for (const row of live) byID.set(row.session_id, row)
  return { rows: [...byID.values()], partial: live.length >= 2000 }
}

async function readSessions(machine) {
  void refreshAccounts(machine)
  const list = $('session-list')
  try {
    const [current, grouping, nexus] = await Promise.all([
      sessionPage(machine),
      onTarget(machine, 'projects').catch(() => null),
      connection.mode === 'phone' ? null : onTarget(machine, 'nexus').catch(() => null),
    ])
    if (machine !== target) return
    sessions = current.rows
    incompleteSessions = current.partial
    if (grouping) projects = grouping.projects || []
    nexusUnavailable = !nexus
    nexusTopics = nexus?.topics || []
    for (const view of sideChats.values()) void syncPaneAccess(view)
    deck.refreshIcons()
    deck.refreshViews()
    const managers = new Set(nexusTopics.map(t => t.session))
    const live = sessions.filter(s => managers.has(s.session_id) && s.live_subagents > 0)
    const snapshot = topicAgents = new Map(live.map(s => [s.session_id, topicAgents.get(s.session_id)]))
    drawSessions()
    if (live.length) void Promise.all(live.map(async ({ session_id: id }) => {
      const result = await onTarget(machine, 'sessions/' + encode(id) + '/subagents').catch(() => null)
      snapshot.set(id, Array.isArray(result?.working) ? result.working : null)
    })).then(() => {
      if (target === machine && snapshot === topicAgents) drawTelegram()
    })
    if (active && page === 'session') {
      const previousHealth = sessionHealth(active)
      active = sessions.find((session) => session.session_id === active.session_id) || active
      sessionHeader()
      if (previousHealth !== sessionHealth(active) && events.size && !$('chat-view').hidden) renderChat(false)
    }
  } catch (error) {
    if (machine === target) {
      list.replaceChildren(node('p', error.message, 'error'))
      nexusUnavailable = true
      nexusTopics = []
      drawTelegram()
    }
  }
}

const publicName = (title) => String(title || '').replace(/^(?:\[(?:TEAM:[A-Z][A-Z0-9-]{0,15}|NEXUS)\]\s*)+/, '').trim()
const sessionTitle = (session) => publicName(session.name) || publicName(session.description) || publicName(session.title) || session.project || session.session_id
const managerTopic = (session) => nexusTopics.find((topic) => topic.session === session?.session_id)
const agentName = (session) => session.subscription === 'kimi' ? 'Kimi' : ({
  codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', deepseek: 'DeepSeek',
  cursor: 'Cursor', hermes: 'Hermes', grok: 'Grok Build',
}[session.agent] || session.agent || 'Claude Code')

function sessionHealth(session) {
  if (session.status === 'ended') return 'ended'
  if (session.detached) return 'detached'
  return session.activity?.health || (session.status === 'idle' ? 'idle' : 'unknown')
}

const healthLabel = (health) => ({
  working: t('Working'), 'waiting-on-you': t('Needs you'), done: t('Done'), idle: t('Idle'), looping: t('Looping'),
  error: t('Error'), ended: t('Ended'), detached: t('Detached'),
}[health] || t('Unknown'))

function folderKey(path) {
  const slash = String(path || '').replaceAll('\\', '/')
  const normalized = slash.replace(/\/+$/, '') || (slash.startsWith('/') ? '/' : '')
  return /^[a-z]:(?:\/|$)|^\/\//i.test(normalized) ? normalized.toLowerCase() : normalized
}

function workspaceProjects() {
  return projects.map((project) => ({ project, root: folderKey(project.root), sessions: [] }))
}

function projectOwners(groups) {
  return groups.filter((group) => group.root).toSorted((a, b) => b.root.length - a.root.length)
}

function ownerOf(session, owners) {
  const cwd = folderKey(session?.cwd)
  return owners.find(({ root }) => cwd === root || cwd.startsWith(root.endsWith('/') ? root : root + '/'))
}

const topicStyles = [
  [/camera/i, 'topic-camera'], [/^deca$/i, 'topic-deca'],
  [/dolls?/i, 'topic-doll'], [/vfx/i, 'topic-star'],
  [/game.?engine/i, 'topic-engine'], [/gizmo/i, 'topic-axis'],
  [/install?ation|setup/i, 'topic-install'], [/levels/i, 'topic-levels'],
  [/light/i, 'topic-light'], [/note/i, 'topic-note'],
  [/replay/i, 'topic-replay'], [/mail|\u043f\u043e\u0447\u0442/i, 'topic-mail'],
  [/materials?|\u043c\u0430\u0442\u0435\u0440\u0438\u0430\u043b/i, 'topic-files'],
  [/promise|\u043e\u0431\u0435\u0449/i, 'topic-promise'],
  [/shop|\u043f\u043e\u043a\u0443\u043f/i, 'topic-shop'],
  [/(?:topic|\u0442\u0435\u043c\u0430)\s*1$/i, 'topic-one'],
  [/(?:topic|\u0442\u0435\u043c\u0430)\s*2$/i, 'topic-two'],
  [/(?:topic|\u0442\u0435\u043c\u0430)\s*3$/i, 'topic-three'],
]

function topicAvatar(topic, name, agent, key, session = {}) {
  const title = publicName(topic?.name) || name
  let style = topicStyles.find(([pattern]) => pattern.test(title))
  if (topic && /^general$/i.test(title)) {
    const studio = nexusTopics.some(t => t.chat === topic.chat && /camera|gizmo|replay/i.test(t.name))
    style = studio ? [null, 'topic-compass'] : [null, 'topic-chat']
  }
  let hash = 0
  for (const c of String(key)) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0
  const mark = node('span', undefined, 'topic-avatar')
  mark.setAttribute('aria-hidden', 'true')
  const fallback = ['plane', 'peak', 'gem', 'boat', 'star', 'engine', 'levels', 'compass']
  mark.append(glyph(session.alfred_private ? 'topic-alfred' : style?.[1] || 'topic-' + fallback[hash % fallback.length]))
  if (agent) mark.append(modelBadge(session, agent))
  return mark
}

function modelBadge(session, provider) {
  const name = session.model_display || session.model || ''
  const source = [session.model_display, session.model].filter(Boolean).join(' ')
  const family = source.match(/(?:^|[^a-z])(opus|astra|fable|sol)(?![a-z])/i)?.[1].toLowerCase()
  const version = source.match(/(?:^|[^\d])(\d{1,2})(?:[.-](\d{1,2}))?(?!\d)/)
  const badge = node('span', undefined, 'model-badge')
  badge.dataset.model = family || provider || 'unknown'
  badge.title = name || agentName({ agent: provider })
  badge.setAttribute('role', 'img')
  badge.setAttribute('aria-label', badge.title)
  badge.dataset.agent = provider
  badge.append(provider === 'codex' ? node('span', undefined, 'codex-companion')
    : glyph(provider === 'claude' ? 'clawd' : 'terminal'))
  if (version) badge.append(node('b', version.slice(1).filter(Boolean).join('.')))
  return badge
}

function sidebarSession(session, topic = managerTopic(session)) {
  const row = button('', () => selectSession(session), 'session-item')
  const agent = session.agent || 'claude'
  const title = sessionTitle(session)
  const health = sessionHealth(session)
  const status = healthLabel(health)
  const provider = agentName(session)
  const model = session.model_display || session.model
  const detail = model && model !== provider ? `${provider} · ${model}` : provider
  const mark = topicAvatar(topic, title, agent, session.session_id, session)
  row.classList.add('topic-session')
  const meta = node('span', undefined, 'session-meta')
  const pill = node('span', status, 'session-pill')
  pill.dataset.health = health
  meta.append(pill)
  const manager = managerTopic(session) || /^(?:\[TEAM:[^\]]+\])?\[NEXUS\]/.test(session.name || '')
  if (manager) row.classList.add('is-manager')
  const phrase = activityText(session.activity?.phrase)
  const description = phrase || (manager ? t('Manager') : session.cwd?.split(/[\\/]/).filter(Boolean).pop() || '')
  row.append(mark, node('span', title, 'row-title'), node('span', description, 'session-description'), meta)
  row.setAttribute('aria-label', `${title} · ${detail} · ${status}`)
  if (row.classList.contains('is-manager')) row.setAttribute('aria-label', row.getAttribute('aria-label') + ' · ' + t('Manager'))
  row.title = row.getAttribute('aria-label') + (phrase ? ' · ' + phrase : '')
  row.dataset.sessionId = session.session_id
  deck.makeDraggable(row, target, session.session_id, title)
  if (active?.session_id === session.session_id && page === 'session') row.setAttribute('aria-current', 'page')
  return row
}

// The drop target must belong to the same rendered list. Never change ownership.
let sidebarDrag
const sidebarRows = new WeakMap()
function orderSidebar(parent, scope, items) {
  const key = 'deca.sidebar-order.' + JSON.stringify([target, ...scope])
  let saved
  try { saved = JSON.parse(stored(key)) } catch {}
  const order = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [])
  for (const item of items) {
    const handle = item.handle || item.row
    order.add(item.id)
    sidebarRows.set(handle, { id: item.id, row: item.row, parent, key, order })
    if (handle.classList.contains('sortable-row')) continue
    handle.classList.add('sortable-row')
    handle.draggable = true
    handle.addEventListener('dragstart', event => {
      sidebarDrag = sidebarRows.get(handle)
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-deca-sidebar', sidebarDrag.id)
    }, true)
    handle.addEventListener('dragend', () => {
      sidebarDrag = null
      for (const el of document.querySelectorAll('#sidebar [data-drop]')) delete el.dataset.drop
    }, true)
    const accepts = destination => sidebarDrag && sidebarDrag !== destination &&
      sidebarDrag.parent === destination.parent && sidebarDrag.order === destination.order &&
      sidebarDrag.row.parentElement === destination.parent
    handle.addEventListener('dragover', event => {
      if (!accepts(sidebarRows.get(handle))) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const rect = handle.getBoundingClientRect()
      handle.dataset.drop = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    })
    handle.addEventListener('dragleave', event => {
      if (!handle.contains(event.relatedTarget)) delete handle.dataset.drop
    })
    handle.addEventListener('drop', event => {
      const dest = sidebarRows.get(handle)
      if (!accepts(dest)) return
      event.preventDefault()
      const after = handle.dataset.drop === 'after'
      delete handle.dataset.drop
      const ids = [...dest.order].filter(id => id !== sidebarDrag.id)
      ids.splice(ids.indexOf(dest.id) + Number(after), 0, sidebarDrag.id)
      dest.order.clear()
      for (const id of ids) dest.order.add(id)
      stored(dest.key, JSON.stringify(ids))
      const positions = !motionEnabled() ? [] : [...dest.parent.children].map(row => [row, row.getBoundingClientRect().top])
      dest.parent.insertBefore(sidebarDrag.row, after ? dest.row.nextSibling : dest.row)
      for (const [row] of positions) transitions.get(row)?.cancel()
      const moves = positions.map(([row, top]) => [row, top - row.getBoundingClientRect().top])
      for (const [row, delta] of moves) {
        if (delta) slideIn(row, 0, delta, 'reorder')
      }
      sidebarDrag = null
    })
  }
  const rank = new Map([...order].map((id, i) => [id, i]))
  const rows = items.sort((a, b) => rank.get(a.id) - rank.get(b.id)).map(item => item.row)
  if (rows.some((row, i) => parent.children[i] !== row)) parent.append(...rows)
}

const projectPrefs = () => 'deca.project-layout.' + target
function projectLayout() {
  let prefs
  try { prefs = JSON.parse(stored(projectPrefs())) } catch {}
  const ids = projects.map((p) => p.id)
  const valid = (list) => Array.isArray(list) ? list.filter((id) => ids.includes(id)) : []
  return { order: [...new Set([...valid(prefs?.order), ...ids])], hidden: valid(prefs?.hidden) }
}
function setProjectHidden(id, hide) {
  const layout = projectLayout()
  layout.hidden = layout.hidden.filter((value) => value !== id)
  if (hide) layout.hidden.push(id)
  stored(projectPrefs(), JSON.stringify(layout))
  drawSessions()
}
let projectDrag
function projectDrop(element, accept) {
  element.ondragover = (event) => {
    if (!projectDrag || projectDrag.machine !== target) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const rect = element.getBoundingClientRect()
    element.dataset.drop = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  }
  element.ondragleave = () => { delete element.dataset.drop }
  element.ondrop = (event) => {
    if (!projectDrag || projectDrag.machine !== target) return
    event.preventDefault()
    event.stopPropagation()
    const { id } = projectDrag
    projectDrag = null
    accept(id, element.dataset.drop === 'after')
    delete element.dataset.drop
  }
}
function orderProject(id, anchor, after) {
  if (id === anchor) return
  const layout = projectLayout()
  const team = (key) => projects.find((project) => project.id === key)?.team_code
  const siblings = (key) => team(key) && team(id) !== team(anchor)
    ? layout.order.filter((other) => team(other) === team(key)) : [key]
  const moved = siblings(id)
  const around = siblings(anchor)
  const order = layout.order.filter((other) => !moved.includes(other))
  const index = anchor == null ? 0 : order.indexOf(after ? around.at(-1) : around[0]) + Number(after)
  order.splice(Math.max(0, index), 0, ...moved)
  layout.order = order
  layout.hidden = layout.hidden.filter((key) => key !== id)
  stored(projectPrefs(), JSON.stringify(layout))
  drawSessions()
}
function projectHandle(heading, project, hidden) {
  heading.draggable = true
  heading.ondragstart = (event) => {
    projectDrag = { id: project.id, machine: target }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-deca-project', String(project.id))
  }
  heading.ondragend = () => {
    projectDrag = null
    for (const item of document.querySelectorAll('#sidebar [data-drop]')) delete item.dataset.drop
  }
  projectDrop(heading, (id, after) => orderProject(id, project.id, after))
  const add = button('', (event) => {
    event.preventDefault()
    event.stopPropagation()
    launch(project)
  }, 'icon project-session-add')
  add.title = t('Add session')
  add.setAttribute('aria-label', add.title + ' · ' + project.name)
  add.append(glyph('plus'))
  add.hidden = !allowWork()
  const action = button('', (event) => {
    event.preventDefault()
    event.stopPropagation()
    setProjectHidden(project.id, !hidden)
  }, 'icon project-visibility')
  action.title = t(hidden ? 'Show project' : 'Hide project')
  action.setAttribute('aria-label', action.title + ' · ' + project.name)
  action.append(glyph(hidden ? 'ungroup' : 'hide'))
  heading.append(add, action)
  heading.classList.add('project-handle')
}

// Follow only a user-initiated expansion in its own scrollport. A tall list
// keeps its heading unless the reader was already following the final group.
const followers = new WeakMap()
function followExpansion(block, heading) {
  const area = block.closest('.history, #project-browser, #telegram-list, .operation-hover')
  if (!area || !window.requestAnimationFrame) return
  followers.get(area)?.()
  const followTail = area.matches('.history') && block.matches('.operations') &&
    block.parentElement.matches('li:last-child') && area.scrollHeight - area.clientHeight - area.scrollTop < 24
  let observer, timer, frame
  const stop = () => {
    observer?.disconnect()
    clearTimeout(timer)
    window.cancelAnimationFrame(frame)
    for (const type of events) area.removeEventListener(type, stop)
    followers.delete(area)
  }
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown']
  followers.set(area, stop)
  for (const type of events) area.addEventListener(type, stop, { passive: true })
  const follow = () => {
    if (!block.isConnected || block.hidden || (block.tagName === 'DETAILS' && !block.open)) return stop()
    if (followTail) {
      area.scrollTop = area.scrollHeight
      return
    }
    const viewport = area.getBoundingClientRect()
    const bottom = block.getBoundingClientRect().bottom
    const excess = bottom - (viewport.top + area.clientHeight) + 12
    const room = heading.getBoundingClientRect().top - viewport.top - 8
    if (excess > .5 && room > .5) area.scrollTop += Math.min(room, excess)
  }
  frame = window.requestAnimationFrame(() => {
    observer = new ResizeObserver(follow)
    observer.observe(block)
    follow()
  })
  timer = setTimeout(stop, 2600)
}
document.addEventListener('click', event => {
  const heading = event.target.closest?.('summary')
  const block = heading?.parentElement
  if (!block?.matches('details') || block.open || event.defaultPrevented ||
      event.target.closest('button, a, input, select, textarea')) return
  followExpansion(block, heading)
})

function sidebarGroup(key, title, icon, items, initiallyOpen, project, hidden = false) {
  const stateKey = 'caprock-rust.sidebar.' + target + '.' + key
  const group = node('details', undefined, 'project-group')
  const heading = node('summary')
  const mark = node('span', undefined, 'tree-icon')
  mark.setAttribute('aria-hidden', 'true')
  const arrow = glyph('disclosure')
  arrow.classList.add('tree-arrow')
  mark.append(glyph(icon), arrow)
  heading.append(mark, node('span', title, 'row-title'))
  heading.title = title
  heading.append(node('span', String(items.length), 'group-count'))
  if (project) projectHandle(heading, project, hidden)
  const rows = node('div', undefined, 'group-sessions')
  orderSidebar(rows, ['project', key], items.map(session => ({
    row: sidebarSession(session), id: session.session_id,
  })))
  if (!items.length && project && allowWork()) {
    rows.append(button(t('New agent'), () => launch(project), 'project-launch'))
  }
  group.append(heading, rows)
  const saved = stored(stateKey)
  group.open = Boolean(search) || (saved ? saved === 'open' : initiallyOpen)
  heading.addEventListener('click', event => {
    if (!group.open && !event.defaultPrevented) {
      window.requestAnimationFrame?.(() => { if (group.open) stagger(rows, 0, -14, 'branch') })
    }
  })
  if (!search) {
    heading.addEventListener('click', () => stored(stateKey, group.open ? 'closed' : 'open'))
  }
  return group
}

function syncSection(id, toggle = false) {
  const button = $(id + '-toggle')
  const list = $(button.getAttribute('aria-controls'))
  const key = 'deca.section.' + target + '.' + id
  if (toggle && !search) stored(key, list.hidden ? 'open' : 'closed')
  list.hidden = toggle ? !list.hidden : !search && stored(key) === 'closed'
  button.setAttribute('aria-expanded', String(!list.hidden))
  if (toggle && !list.hidden) {
    followExpansion(list, button)
    stagger(list, 0, -14, 'branch')
  }
}
$('projects-toggle').onclick = () => syncSection('projects', true)
const browsers = new Map()
let drawer
function cancelDrawer() {
  const running = drawer
  drawer = undefined
  running?.motion.cancel()
  running?.mask.cancel()
}

function moveDrawer(closing) {
  const section = $('telegram-section')
  const machine = target
  const finish = () => {
    if (closing && machine === target) browse('')
  }
  if (!motionEnabled() || !section.animate) return finish()
  if (drawer && drawer.machine === machine && drawer.group === browsers.get(machine)) {
    if (drawer.closing !== closing) {
      drawer.closing = closing
      drawer.motion.reverse()
      drawer.mask.reverse()
    }
    return
  }
  cancelDrawer()
  const timing = { duration: 100, easing: 'linear', fill: 'both', direction: closing ? 'reverse' : 'normal' }
  const motion = $('telegram-panel').animate([{ translate: '100% 0' }, { translate: '0% 0' }],
    { ...timing, id: 'deca-drawer' })
  const mask = $('telegram-groups').animate([{ clipPath: 'inset(0 0 0 0)' },
    { clipPath: 'inset(0 calc(100% - var(--rail)) 0 0)' }], timing)
  drawer = { motion, mask, closing, machine, group: browsers.get(machine) }
  motion.onfinish = motion.oncancel = () => {
    if (drawer?.motion !== motion) return
    const returning = drawer.closing
    cancelDrawer()
    if (returning && machine === target) {
      const group = browsers.get(machine)
      browse('')
      const origin = [...$('telegram-groups').children].find(row => row.dataset.chat === group)
      origin?.focus({ preventScroll: true })
    }
  }
}

function browse(group) {
  const previous = browsers.get(target)
  if (group && previous === group) {
    if (drawer?.closing) moveDrawer(false)
    return
  }
  cancelDrawer()
  browsers.set(target, group)
  if (desktop()) {
    if (group === null) {
      try { localStorage.removeItem(browserKey(target)) } catch {}
    } else stored(browserKey(target), group)
  }
  drawTelegram()
  if (group && !$('telegram-panel').hidden) moveDrawer(false)
  eachTerminal(client => client.resize())
}
$('projects-mode').onclick = () => browse(null)
$('telegram-toggle').onclick = () => browse('')
$('telegram-back').onclick = () => moveDrawer(true)

function childAgent(manager, agent, machine = target, compact = false) {
  const doing = agent.doing_from === 'task' ? agent.doing : activityText(agent.doing)
  const title = agent.description || agent.agent_type || doing || (t('Subagent') + ' ' + agent.agent_id.slice(-6))
  const model = agent.model_display || agent.model || t('Model not reported')
  const row = button('', () => openWorker(machine, manager, agent, title), 'session-item child-agent')
  const health = agent.asking ? 'waiting-on-you' : 'working'
  const meta = node('span', undefined, 'session-meta')
  const pill = node('span', healthLabel(health), 'session-pill')
  pill.dataset.health = health
  const provider = /claude|opus|sonnet|haiku|fable/i.test(model) ? 'claude'
    : /gpt|codex|astra/i.test(model) ? 'codex' : sessions.find(s => s.session_id === manager)?.agent
  meta.append(pill)
  row.dataset.childId = agent.agent_id
  row.title = [title, doing, model].filter(Boolean).join(' · ')
  if (compact) {
    row.className = 'live-worker'
    const action = !agent.asking && (doing !== title && doing || agent.tool)
    if (action) pill.textContent = action === agent.tool ? activityText(t(actionLabel(agent) || action)) : action
    const name = node('span', title, 'worker-title')
    const meta = node('span', undefined, 'worker-meta')
    meta.append(node('strong', model), pill)
    row.append(name, meta)
    return row
  }
  row.classList.add('topic-session')
  const detail = doing && doing !== title ? model + ' / ' + doing : model
  row.append(topicAvatar(null, title, provider, agent.agent_id, agent), node('span', title, 'row-title'),
    node('span', detail, 'session-description'), meta)
  return row
}

function drawTelegram() {
  const phone = connection.mode === 'phone'
  const selected = phone ? null : browsers.get(target)
  const telegram = selected != null
  const modes = $('sidebar-modes')
  orderSidebar(modes, ['modes'], [...modes.children].map(row => ({ row, id: row.id })))
  modes.hidden = phone
  $('telegram-section').hidden = !telegram
  $('project-browser').hidden = telegram
  $('telegram-toggle').setAttribute('aria-pressed', String(telegram))
  $('projects-mode').setAttribute('aria-pressed', String(!telegram))
  if (drawer && (drawer.machine !== target || drawer.group !== selected)) cancelDrawer()
  if (!telegram) {
    $('workspace').classList.remove('show-chats')
    $('telegram-panel').hidden = true
    $('telegram-list').replaceChildren()
    $('telegram-groups').replaceChildren()
    return
  }
  const byID = new Map(sessions.map(s => [s.session_id, s]))
  const chats = new Map()
  for (const topic of nexusTopics) {
    if (!topic.chat || !topic.session) continue
    if (!chats.has(topic.chat)) chats.set(topic.chat, { topics: [], name: '' })
    const group = chats.get(topic.chat)
    if (topic.chat_title) group.name = topic.chat_title
    if (typeof topic.chat_avatar === 'string' && /^(?:\/9j\/|iVBORw0KGgo)[A-Za-z0-9+/=]+$/.test(topic.chat_avatar)) group.avatar = topic.chat_avatar
    group.topics.push(topic)
  }
  const groups = []
  if (selected && !chats.has(selected) && !nexusUnavailable) {
    browsers.set(target, '')
    if (desktop()) stored(browserKey(target), '')
  }
  const current = chats.get(selected)
  if (!current) cancelDrawer()
  $('workspace').classList.toggle('show-chats', Boolean(current))
  $('telegram-panel').hidden = !current
  $('telegram-name').textContent = current ? current.name || t('Telegram group') : ''
  const visible = []
  const alfred = target === 'local' && sessions.find(s => s.alfred_private && s.owned)
  if (alfred && (!search || ['Alfred', t('Alfred'), t('Private chat')].some(s => s.toLocaleLowerCase().includes(search)))) {
    const name = t('Alfred')
    const row = button('', () => selectSession(alfred), 'telegram-group alfred-chat')
    row.title = name + ' · ' + t('Private chat')
    row.setAttribute('aria-label', row.title)
    row.dataset.sessionId = alfred.session_id
    if (page === 'session' && activeMachine === target && active?.session_id === alfred.session_id) row.setAttribute('aria-current', 'page')
    row.append(glyph('topic-alfred'))
    const health = sessionHealth(alfred)
    const pill = node('span', healthLabel(health), 'session-pill')
    pill.dataset.health = health
    row.append(node('span', name, 'row-title'), pill)
    deck.makeDraggable(row, target, alfred.session_id, name)
    groups.push({ row, id: 'private-alfred' })
  }
  for (const [chat, group] of chats) {
    const title = group.name || t('Telegram group')
    let count = 0
    for (const topic of group.topics) {
      const manager = byID.get(topic.session)
      const label = publicName(topic.name) || (manager && sessionTitle(manager)) || t('Manager')
      const workers = [...new Set(topic.workers || [])].filter(id => id && id !== topic.session)
      const agents = topicAgents.get(topic.session)
      const names = [topic.session, ...workers].map(id => byID.has(id) ? sessionTitle(byID.get(id)) : '')
      for (const agent of agents || []) names.push(agent.description || '', agent.agent_type || '', agent.doing || '')
      if (search && ![title, label, ...names].some(s => s.toLocaleLowerCase().includes(search))) continue
      count++
      if (chat !== selected) continue
      const machine = target
      const linked = (id, name) => {
        if (byID.has(id)) return sidebarSession(byID.get(id), id === topic.session ? topic : null)
        const link = button(name, () => selectTab({ machine, session: id }), 'project-launch')
        link.prepend(topicAvatar(id === topic.session ? topic : null, name, null, id))
        link.dataset.sessionId = id
        return link
      }
      const main = linked(topic.session, label)
      if (manager) {
        main.querySelector(':scope > .row-title').textContent = label
        if (!main.title.startsWith(label + ' · ')) main.title = label + ' · ' + main.title
        main.setAttribute('aria-label', main.title)
      }
      const children = workers.map(id => linked(id, t('Open linked session')))
      for (const agent of agents || []) children.push(childAgent(topic.session, agent))
      if (topicAgents.has(topic.session) && !agents) {
        children.push(node('small', agents === null ? t('Subagents unavailable') : t('Loading subagents…'), 'subtle'))
      }
      const branch = node('div', undefined, 'topic-manager')
      const header = node('div', undefined, 'manager-row')
      header.append(main)
      branch.append(header)
      if (children.length) {
        const key = 'caprock-rust.sidebar.' + target + '.topic:' + chat + ':' + topic.thread
        const list = node('div', undefined, 'group-sessions')
        const sortable = children.filter(row => row.dataset.sessionId || row.dataset.childId)
        orderSidebar(list, ['children', chat, topic.thread], sortable.map(row => ({
          row, id: row.dataset.sessionId ? 'session:' + row.dataset.sessionId : 'agent:' + row.dataset.childId,
        })))
        list.append(...children.filter(row => !sortable.includes(row)))
        const toggle = button('', () => {
          list.hidden = !list.hidden
          if (!list.hidden) {
            followExpansion(list, header)
            stagger(list, 0, -12, 'branch')
          }
          toggle.setAttribute('aria-expanded', String(!list.hidden))
          if (!search) stored(key, list.hidden ? 'closed' : 'open')
        }, 'children-toggle')
        list.hidden = !search && stored(key) !== 'open'
        toggle.setAttribute('aria-expanded', String(!list.hidden))
        toggle.setAttribute('aria-label', t('Subagents') + ' · ' + label)
        toggle.append(glyph('disclosure'))
        toggle.draggable = true
        header.prepend(toggle)
        branch.append(list)
      }
      visible.push({ row: branch, handle: header, id: String(topic.thread) })
    }
    if (!count && chat !== selected) continue
    const folder = button('', () => browse(chat), 'telegram-group')
    folder.title = title
    folder.dataset.chat = chat
    folder.setAttribute('aria-label', title)
    folder.setAttribute('aria-pressed', String(chat === selected))
    folder.append(glyph('people'))
    if (group.avatar) {
      const photo = node('img')
      photo.alt = ''
      photo.draggable = false
      photo.onerror = () => photo.replaceWith(glyph('people'))
      const format = group.avatar.startsWith('iVBOR') ? 'png' : 'jpeg'
      photo.src = 'data:image/' + format + ';base64,' + group.avatar
      folder.firstChild.replaceWith(photo)
    }
    folder.append(node('span', title, 'row-title'), node('span', String(count), 'group-count'))
    groups.push({ row: folder, id: String(chat) })
  }
  $('telegram-count').textContent = t('Chats') + ' · ' + visible.length
  const empty = nexusUnavailable ? t('Telegram is unavailable.') : search ? t('No matching topics.') : t('No linked topics.')
  const list = $('telegram-list')
  const listTop = list.dataset.group === selected ? list.scrollTop : 0
  list.dataset.group = selected || ''
  list.replaceChildren()
  orderSidebar($('telegram-list'), ['topics', selected], visible)
  if (current && !visible.length) $('telegram-list').append(node('p', empty, 'subtle'))
  list.scrollTop = listTop
  const scrollTop = $('telegram-groups').scrollTop
  $('telegram-groups').replaceChildren()
  orderSidebar($('telegram-groups'), ['groups'], groups)
  $('telegram-groups').scrollTop = scrollTop
  if (!groups.length) $('telegram-groups').append(node('p', empty, 'subtle'))
}

function drawSessions() {
  if (projectDrag?.machine === target) return
  syncSection('projects')
  drawTelegram()
  const list = $('session-list')
  const groups = workspaceProjects()
  const owners = projectOwners(groups)
  const other = []
  const otherHistory = []
  const recent = []
  for (const session of sessions) {
    const owner = ownerOf(session, owners)
    if (session.status === 'ended' || session.detached) {
      if (owner) recent.push(session)
      else otherHistory.push(session)
      continue
    }
    const bucket = owner?.sessions ?? other
    bucket.push(session)
  }
  const includes = (value) => String(value || '').toLocaleLowerCase().includes(search)
  const matching = (items) => items.filter((session) => [sessionTitle(session), session.cwd, agentName(session)].some(includes))
  const layout = projectLayout()
  const controls = []
  const teams = new Map()
  const hidden = []
  const ordered = groups.toSorted((a, b) => layout.order.indexOf(a.project.id) - layout.order.indexOf(b.project.id))
  for (const { project, sessions } of ordered) {
    const items = includes(project.name) || includes(project.root) ? sessions : matching(sessions)
    if (search && !includes(project.name) && !includes(project.root) && !includes(project.team_name) && !items.length) continue
    const isHidden = layout.hidden.includes(project.id)
    const group = sidebarGroup(project.id, project.name, 'folder', includes(project.team_name) ? sessions : items, items.length > 0, project, isHidden)
    group.querySelector('.group-count').textContent = String(sessions.length)
    if (isHidden) { hidden.push(group); continue }
    if (project.team_code) {
      if (!teams.has(project.team_code)) {
        const team = sidebarGroup('team:' + project.team_code, project.team_name || project.team_code, 'people', [], true)
        team.classList.add('team-group')
        projectDrop(team.querySelector('summary'), (id, after) => orderProject(id, project.id, after))
        teams.set(project.team_code, team)
        controls.push(team)
      }
      const team = teams.get(project.team_code)
      const rows = team.querySelector('.group-sessions')
      rows.append(group)
      team.querySelector('.group-count').textContent = rows.childElementCount
    } else controls.push(group)
  }
  const unassigned = t('No project')
  const byFolder = (items) => includes(unassigned) ? items : matching(items)
  const remaining = byFolder(other)
  const past = byFolder(otherHistory)
  if (remaining.length || past.length) {
    const folder = sidebarGroup('unassigned', unassigned, 'folder', remaining, remaining.length > 0)
    folder.classList.add('unassigned-sessions')
    if (past.length) {
      folder.querySelector('.group-sessions').append(
        sidebarGroup('unassigned-recent', t('Recent sessions'), 'clock', past, !remaining.length))
    }
    controls.push(folder)
  }
  if (hidden.length || (!search && projects.length)) {
    const archive = sidebarGroup('hidden', t('Hidden projects'), 'hide', [], false)
    archive.classList.add('hidden-projects')
    archive.querySelector('.group-count').textContent = hidden.length
    archive.querySelector('.group-sessions').append(...hidden)
    projectDrop(archive.querySelector('summary'), (id) => setProjectHidden(id, true))
    controls.push(archive)
  }
  projectDrop($('projects-heading'), (id) => orderProject(id, null, false))
  const history = matching(recent)
  if (history.length) controls.push(sidebarGroup('recent', t('Recent sessions'), 'terminal', history, controls.length === 0))
  const latest = sessions.slice(0, 4)
  $('recent').hidden = !latest.length
  const recentList = $('recent-list')
  const signature = JSON.stringify([target, latest.map((session) => [
    session.session_id, sessionTitle(session), sessionHealth(session), agentName(session), session.model_display || session.model,
  ])])
  if (recentList.dataset.signature !== signature) {
    recentList.dataset.signature = signature
    recentList.replaceChildren(...latest.map((session) => {
      const control = button('', () => {
        const current = sessions.find((item) => item.session_id === session.session_id)
        if (current) selectSession(current)
      }, 'recent-session')
      const mark = topicAvatar(managerTopic(session), sessionTitle(session), session.agent, session.session_id, session)
      const info = node('span', undefined, 'recent-info')
      const title = sessionTitle(session)
      info.append(node('strong', title, 'row-title'), node('small',
        [agentName(session), session.model_display || session.model].filter(Boolean).join(' · '), 'row-title'))
      const pill = node('span', healthLabel(sessionHealth(session)), 'session-pill')
      pill.dataset.health = sessionHealth(session)
      control.title = title
      control.append(mark, info, pill, glyph('chevron'))
      return control
    }))
  }
  const working = groups.filter((group) => group.sessions.some((session) => sessionHealth(session) === 'working')).length
  const lowerBound = incompleteSessions && working < projects.length ? '+' : ''
  $('project-count').textContent = working + lowerBound + ' / ' + projects.length
  $('project-count').title = t('{working} working of {total} projects', { working: working + lowerBound, total: projects.length })
  $('project-count').setAttribute('aria-label', $('project-count').title)
  list.replaceChildren(...(controls.length ? controls : [
    node('p', search ? t('No matching projects or sessions.') : t('No projects or sessions yet.'), 'subtle'),
  ]))
}

$('target').onchange = () => changeTarget($('target').value)
$('refresh').onclick = () => {
  if (!daemonOnline) return connect()
  refreshSessions()
  refreshOverview()
  if (connection.mode !== 'phone') refreshMachines(true)
}
$('retry').onclick = connect

async function changeTarget(machine) {
  if (target !== machine) resetTarget(machine)
  if (page === 'welcome') saveScreen('welcome')
  fillTargets()
  await refreshSessions()
}

function resetTarget(machine) {
  rememberChat()
  target = machine
  drawAccounts(null)
  active = null
  renderInspector()
  sessions = []
  projects = []
  nexusTopics = []
  topicAgents = new Map()
  nexusUnavailable = true
  show('welcome')
  drawSessions()
  readSidebar(machine)
}

function attachForm(form, action) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const submit = form.querySelector('button:not([type]),button[type="submit"]')
    const error = form.querySelector('.error')
    if (submit?.disabled) return
    if (error) error.textContent = ''
    if (submit) submit.disabled = true
    try {
      await action(Object.fromEntries(new FormData(form)))
    } catch (failure) {
      if (error) error.textContent = failure.message
    } finally {
      if (submit) submit.disabled = false
    }
  })
}

attachForm($('pair-form'), async (data) => {
  const result = await api('pair', 'POST', data)
  token = result.token
  stored(phoneToken, token)
  await connect()
})

const permissions = (backend) => [
  ['', t('Use computer default')],
  ['plan', backend === 'codex' ? t('Plan · read-only sandbox') : t('Plan · changes nothing')],
  ['acceptEdits', backend === 'codex' ? t('Accept edits · sandbox, asks first') : t('Accept edits · asks before commands')],
  ['bypassPermissions', backend === 'codex' ? t('Bypass · no sandbox, never asks') : t('Bypass · never asks')],
]

const claudeModels = [
  ['claude-fable-5-2', 'Fable 5.2'],
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
]
const kimiModels = [
  ['kimi-k3[1m]', 'Kimi K3 (1M context)'],
  ['kimi-k2.7-code', 'Kimi K2.7 Code'],
]

async function launch(project) {
  if (!allowWork() || launchBusy) return
  $('launch-form').reset()
  const preferred = stored('deca.agent')
  if (['claude', 'codex', 'kimi'].includes(preferred)) $('backend').value = preferred
  $('launch-extra').open = false
  fill($('launch-machine'), machineOptions(), target)
  $('launch-form').querySelector('.error').textContent = ''
  $('launch-dialog').showModal()
  await launchComputer(project)
}

async function launchComputer(initialProject) {
  const projectId = initialProject?.id
  const machine = $('launch-machine').value
  const epoch = ++launchGeneration
  const folder = $('launch-folder')
  folder.value = initialProject?.root || ''
  $('worktrees').hidden = true
  fill($('launch-project'), initialProject ? [[projectId, initialProject.name]] : [['', t('No project')]])
  fill($('launch-nexus'), [['', t('Regular session')]])
  $('launch-nexus-field').hidden = true
  $('launch-topic-field').hidden = true
  launchNexusTopics = []
  catalog = []
  launchProjects = []
  launchAccounts = []
  launchSettings = undefined
  launchHome = ''
  fill($('permissions'), [['', t('Choose permissions')]])
  launchLoaded = false
  launchOptions()
  const results = await Promise.allSettled([
    onTarget(machine, 'catalog'),
    onTarget(machine, 'projects'),
    onTarget(machine, 'subscriptions'),
    onTarget(machine, 'settings'),
    connection.mode === 'phone' ? null : onTarget(machine, 'nexus'),
  ])
  if (epoch !== launchGeneration) return
  const [capabilities, projects, subscriptions, preferences, nexus] = results
  catalog = capabilities.value?.agents || []
  launchProjects = projects.value?.projects || (initialProject ? [initialProject] : [])
  kimi = subscriptions.value?.kimi === true
  launchAccounts = signIns(subscriptions.value).map(a => ({ ...a, label: accountNames(machine, a.agent, a.id).name || a.label }))
  launchSettings = preferences.value
  launchNexusTopics = nexus.value?.topics || []
  if (launchNexusTopics.length) {
    const groups = [...new Set(launchNexusTopics.map((topic) => topic.chat))]
    fill($('launch-nexus'), [['', t('Regular session')],
      ...launchNexusTopics.map((topic) => [`${topic.chat}/${topic.thread}`, t('Manage {name}', { name: topic.name })]),
      ...groups.map((chat) => [`${chat}/0`, groups.length === 1 ? t('New topic') : t('New topic in {name}', { name: chat })])])
    $('launch-nexus-field').hidden = false
  }
  launchHome = capabilities.value?.home || ''
  launchLoaded = true
  if (!folder.value) folder.value = expandHome(launchSettings?.default_folder) || launchHome
  fill($('launch-project'), [['', t('No project')], ...launchProjects.map((p) => [p.id, p.name])])
  if (initialProject && folder.value !== initialProject.root) {
    $('launch-folder').oninput()
  } else if (initialProject && launchProjects.some((item) => item.id === projectId)) {
    $('launch-project').value = String(projectId)
    await launchProject()
    if (epoch !== launchGeneration) return
  }
  const error = $('launch-form').querySelector('.error')
  error.textContent = capabilities.reason?.message || projects.reason?.message || ''
  launchOptions()
}

async function launchProject() {
  const projectId = $('launch-project').value
  const project = launchProjects.find((item) => String(item.id) === projectId)
  const machine = $('launch-machine').value
  const folder = $('launch-folder')
  $('worktrees').hidden = true
  folder.value = project?.root || expandHome(launchSettings?.default_folder) || launchHome
  if (!project) return
  try {
    const { worktrees } = await onTarget(machine, 'projects/' + encode(projectId) + '/worktrees')
    if ($('launch-machine').value !== machine || $('launch-project').value !== projectId) return
    const options = (worktrees || []).filter((item) => item.path && item.path !== project.root)
    fill($('launch-worktree'), [[project.root, t('Project root')], ...options.map((item) => [item.path, item.branch || item.path])])
    $('worktrees').hidden = options.length === 0
  } catch {
    // A project folder remains usable on a filesystem with no worktrees.
  }
}

function launchOptions() {
  const backend = $('backend').value
  const chooser = $('launch-subscription')
  const choices = launchAccounts.filter((item) => item.agent === backend)
  const preferred = choices.find((item) => item.preferred)?.id || 'default'
  fill(chooser, choices.map((item) => [item.id, accountLabel(item)]), preferred)
  chooser.disabled = !choices.length
  $('subscription-field').hidden = chooser.disabled
  for (const pick of $('agent-types').children) pick.setAttribute('aria-pressed', String(pick.dataset.backend === backend))
  $('subagents-field').hidden = backend !== 'claude'
  $('launch-extra').hidden = backend !== 'claude' && $('launch-nexus-field').hidden
  const entry = catalog.find((agent) => agent.id === (backend === 'kimi' ? 'claude' : backend))
  const available = entry?.ready && (backend !== 'kimi' || kimi)
  const modelOptions = backend === 'kimi' ? kimiModels : (entry?.models || []).map((model) => [model.id, model.label, model.refused])
  const fallbackModels = backend === 'claude' ? claudeModels : []
  fill($('model'), [['', t('Default') + (backend !== 'kimi' && entry?.default ? ' · ' + entry.default : '')],
    ...(modelOptions.length ? modelOptions : fallbackModels)])
  $('model').disabled = !available
  fill($('effort'), [['', t('Default') + (entry?.effort_default ? ' · ' + entry.effort_default : '')],
    ...(entry?.efforts || []).map((effort) => [effort, effort])])
  $('effort').disabled = !available || !entry?.efforts?.length
  $('effort-field').hidden = !entry?.efforts?.length
  fill($('subagents'), [['', t('Follow the session')], ['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']])
  $('subagents').disabled = backend !== 'claude'
  if (backend !== 'claude') fill($('subagents'), [['', backend === 'kimi' ? t('Kimi provider default') : t('Set by Codex')]])
  const defaultMode = launchSettings && (launchSettings.spawn_permission_mode || 'acceptEdits')
  const modes = permissions(backend).slice(1)
  const currentMode = $('permissions').value
  const knownMode = modes.some(([mode]) => mode === defaultMode)
  modes.unshift(['', t('Choose permissions')])
  fill($('permissions'), modes, currentMode || (knownMode ? defaultMode : ''))
  updateBypass()
  $('launch-submit').disabled = launchBusy || !launchLoaded || !available || !allowWork($('launch-machine').value)
  $('backend-status').textContent = !launchLoaded ? t('Reading the selected computer’s agent catalog…') :
    !allowWork($('launch-machine').value) ? t('This connection does not currently have control.') :
    backend === 'kimi' && !kimi ? t('Configure a Kimi key on this computer.') :
    !available ? (entry?.setup?.text || t('This backend is unavailable on the selected computer.')) :
    backend === 'kimi' ? t('Kimi runs through Claude Code using its Kimi subscription.') : ''
}

function updateBypass() {
  $('bypass-confirm').hidden = resolvedPermission() !== 'bypassPermissions'
  $('confirm-bypass').required = !$('bypass-confirm').hidden
  if ($('bypass-confirm').hidden) $('confirm-bypass').checked = false
}

function resolvedPermission() {
  return $('permissions').value
}

function expandHome(path) {
  if (path === '~' && launchHome) return launchHome
  if (!path || !/^~[\\/]/.test(path) || !launchHome) return path
  const separator = launchHome.includes('\\') ? '\\' : '/'
  return launchHome.replace(/[\\/]+$/, '') + separator + path.slice(2).split(/[\\/]+/).join(separator)
}

let folderRequest = 0
function chooseFolder(machine, field) {
  const request = ++folderRequest
  const start = expandHome(field.value.trim())
  const select = (path) => {
    if (request !== folderRequest || !path || !field.closest('dialog')?.open) return
    field.value = path
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.focus()
    field.setSelectionRange?.(path.length, path.length)
  }
  if (machine === 'local' && connection.mode === 'desktop' && window.__CAPROCK_NATIVE__ && window.ipc?.postMessage) {
    const receive = ({ detail }) => {
      if (detail?.id !== request) return
      window.removeEventListener('deca-folder', receive)
      select(detail.path)
    }
    window.addEventListener('deca-folder', receive)
    window.ipc.postMessage('pick-folder:' + request + ':' + start)
    return
  }
  const dialog = $('folder-dialog')
  const container = $('folder-choices')
  dialog.showModal()
  async function browse(dir) {
    container.textContent = t('Reading folders…')
    try {
      const result = await onTarget(machine, 'browse' + (dir ? '?dir=' + encode(dir) : ''))
      if (!dialog.open || request !== folderRequest) return
      const choose = button(t('Select folder'), () => { dialog.close(); select(result.dir) }, 'primary')
      const filter = input('filter')
      filter.type = 'search'
      filter.placeholder = t('Find folder')
      const entries = node('div', undefined, 'folder-entries')
      for (const entry of result.entries || []) {
        const open = button(entry.name, () => browse(entry.path))
        open.prepend(glyph('folder'))
        entries.append(open)
      }
      filter.oninput = () => {
        for (const entry of entries.children) entry.hidden = !entry.textContent.toLowerCase().includes(filter.value.toLowerCase())
      }
      container.replaceChildren(node('strong', result.dir), choose, filter)
      if (result.parent && result.parent !== result.dir) container.append(button(t('Parent folder'), () => browse(result.parent)))
      container.append(entries)
    } catch (error) {
      if (!dialog.open || request !== folderRequest) return
      container.replaceChildren(node('p', translatedError(error.message), 'error'),
        button(t('Browse from the computer’s default folder'), () => browse('')))
    }
  }
  void browse(start)
}
$('folder-cancel').onclick = () => $('folder-dialog').close()

function projectDialog(machine = target) {
  if (!allowWork(machine)) return
  const dialog = $('project-dialog')
  const form = $('project-form')
  const path = $('project-path')
  let create = false
  form.reset()
  form.querySelector('.error').textContent = ''
  function mode(value) {
    create = value
    $('new-folder-field').hidden = $('project-git-field').hidden = !create
    $('new-folder-name').required = create
    $('open-project').setAttribute('aria-pressed', String(!create))
    $('create-project').setAttribute('aria-pressed', String(create))
    $('project-path-label').textContent = t(create ? 'Parent folder' : 'Existing folder path')
    $('submit-project').textContent = t(create ? 'Create project' : 'Add project')
  }
  mode(false)
  $('open-project').onclick = () => mode(false)
  $('create-project').onclick = () => mode(true)
  $('cancel-project').onclick = () => dialog.close()
  $('project-browse').onclick = () => chooseFolder(machine, path)
  form.onsubmit = async (event) => {
    event.preventDefault()
    const submit = $('submit-project')
    if (submit.disabled || machine !== target || !allowWork(machine)) return
    submit.disabled = true
    try {
      const name = $('new-folder-name').value.trim()
      if (!path.value.trim()) throw new Error(t('Choose a working folder.'))
      if (create && (!name || /[\\/]/.test(name) || name === '.' || name === '..')) throw new Error(t('Enter a folder name'))
      const payload = create ? { create: { parent: path.value.trim(), name, git_init: $('project-git').checked } } : { path: path.value.trim() }
      const result = await onTarget(machine, 'projects', 'POST', payload)
      if (target !== machine || !dialog.open) return
      dialog.close()
      if (result?.project?.id) setProjectHidden(result.project.id, false)
      projectsPage()
    } catch (error) { form.querySelector('.error').textContent = translatedError(error.message) }
    finally { submit.disabled = false }
  }
  dialog.showModal()
}
$('project-add').onclick = () => projectDialog()
for (const option of $('backend').options) {
  const pick = button(option.text, () => {
    $('backend').value = option.value
    stored('deca.agent', option.value)
    launchOptions()
  })
  pick.dataset.backend = option.value
  pick.prepend(glyph(['claude', 'codex'].includes(option.value) ? option.value : 'terminal'))
  $('agent-types').append(pick)
}

$('new-agent').onclick = () => launch(ownerOf(active, projectOwners(workspaceProjects()))?.project)
$('welcome-agent').onclick = () => launch()
$('launch-machine').onchange = () => launchComputer()
$('launch-project').onchange = launchProject
$('launch-nexus').onchange = () => {
  $('launch-topic-field').hidden = !$('launch-nexus').value.endsWith('/0')
}
$('launch-worktree').onchange = () => { $('launch-folder').value = $('launch-worktree').value }
$('backend').onchange = launchOptions
$('permissions').onchange = updateBypass
$('browse-folder').onclick = () => chooseFolder($('launch-machine').value, $('launch-folder'))
$('launch-folder').oninput = () => {
  const project = ownerOf({ cwd: $('launch-folder').value }, projectOwners(launchProjects.map((project) => ({ project, root: folderKey(project.root) }))))
  $('launch-project').value = String(project?.project.id || '')
  $('worktrees').hidden = true
}
for (const close of $('launch-dialog').querySelectorAll('.close')) close.onclick = () => $('launch-dialog').close()
$('launch-dialog').addEventListener('cancel', (event) => {
  if (launchBusy) event.preventDefault()
})

attachForm($('launch-form'), async (data) => {
  if (launchBusy) return
  launchBusy = true
  const machine = $('launch-machine').value
  const controls = [...$('launch-form').querySelectorAll('input, textarea, select, button')].filter((control) => !control.disabled)
  for (const control of controls) control.disabled = true
  data.permission_mode = resolvedPermission()
  data.cwd = expandHome(data.cwd)
  try {
    const [chat, thread] = $('launch-nexus').value.split('/')
    const linked = launchNexusTopics.find((topic) => topic.chat === chat && topic.thread === Number(thread))
    const project = launchProjects.find((item) => String(item.id) === $('launch-project').value)
    const topicName = publicName($('launch-topic').value) || project?.name || publicName(data.name)
    if (chat && !linked && !topicName) throw new Error(t('Name the Nexus topic or choose a project.'))
    if (linked && !confirm(t('Make this new session the manager of {name}?', { name: linked.name }))) return
    const team = project?.team_code ? `[TEAM:${project.team_code}]` : ''
    const label = publicName(data.name) || linked?.name || topicName || project?.name || ''
    if (team || chat) data.name = team + (chat ? '[NEXUS]' : '') + ' ' + label
    let result
    try {
      result = await onTarget(machine, 'launch', 'POST', data)
    } catch (error) {
      if (error.code !== 'bypass_consent' || connection.mode === 'phone' ||
        data.permission_mode !== 'bypassPermissions') throw error
      if (!confirm(t('Bypass allows the agent to run commands and change files without asking. Record one-time consent and start the session?'))) return
      await onTarget(machine, 'bypass-consent', 'POST', { accepted: true })
      result = await onTarget(machine, 'launch', 'POST', data)
    }
    let bindingError
    if (chat) {
      try {
        await onTarget(machine, 'nexus', 'POST', { chat, thread: Number(thread), name: topicName, session: result.session_id })
      } catch (error) {
        bindingError = error
      }
    }
    $('launch-dialog').close()
    await changeTarget(machine)
    if (target !== machine) return
    selectSession(sessions.find((session) => session.session_id === result.session_id) || {
      session_id: result.session_id, cwd: result.cwd, name: result.name || data.name,
      description: data.prompt?.slice(0, 60), status: 'active', owned: true, agent: data.backend,
      subscription: data.backend === 'kimi' ? 'kimi' : data.subscription,
    })
    if (bindingError) $('chat-status').textContent = t('Session started. Nexus link failed: {error}', { error: bindingError.message })
  } finally {
    launchBusy = false
    for (const control of controls) control.disabled = false
  }
})

function canUseTerminal(session, machine) {
  return Boolean(session?.owned && session.status !== 'ended' && allowWork(machine))
}

function syncView(control, tab) {
  const current = () => page === 'session' && activeMachine === tab.machine && active?.session_id === tab.session
  const session = current() ? active : target === tab.machine && sessions.find(item => item.session_id === tab.session)
  const terminalOpen = tab.terminal === true
  const mode = terminalOpen ? 'chat' : 'terminal'
  const label = t(terminalOpen ? 'Chat' : 'Terminal')
  control.disabled = !terminalOpen && (!allowWork(tab.machine) || (session && !canUseTerminal(session, tab.machine)))
  control.title = control.disabled ? t('A live terminal requires control of an owned session.') : label
  control.setAttribute('aria-label', label + ' · ' + tab.title)
  control.dataset.view = mode
  control.replaceChildren(glyph(mode))
  control.onclick = async () => {
    const view = sideChats.get(tab)
    if (view && page === 'session') {
      if (mode === 'terminal' && !canUseTerminal(view.session, tab.machine)) {
        await syncPaneAccess(view)
        if (sideChats.get(tab) !== view || page !== 'session' || view.input.disabled) return
      }
      if (mode === 'terminal') cancelVoice()
      deck.setTerminal(tab, mode === 'terminal')
      syncSideTerminal(view)
      deck.refreshViews()
      if (mode === 'chat') void refreshPane(view)
      return
    }
    if (!current()) await selectTab(tab)
    if (current() && (mode === 'chat' || canUseTerminal(active, activeMachine))) showTab(mode)
  }
}

// A parent can be idle while its background agents are still running.
const rosters = new WeakMap()
function activityStrip(form) {
  let strip = form.querySelector('.activity-strip')
  if (!strip) {
    strip = node('div', undefined, 'activity-strip')
    form.append(strip)
  }
  return strip
}

function placeRoster(header) {
  const state = rosters.get(header)
  if (!state) return
  const body = header.parentElement.querySelector('.chat-view')
  const form = body.querySelector('.composer')
  const host = body.hidden || form.hidden ? header : activityStrip(form)
  if (state.box.parentElement !== host) host.append(state.shell.box, state.box)
}

function workMenu(kind) {
  const box = node('div', undefined, 'live-roster ' + kind)
  box.hidden = true
  const rows = node('div', undefined, 'worker-menu')
  const label = button('', () => toggleWorkers(box, rows.hidden), 'worker-toggle')
  box.append(label, rows)
  toggleWorkers(box, false)
  return { box, label, rows }
}

function shellRow(task, session, machine) {
  const title = task.description || task.command || t('Command')
  const time = task.started_at ? new Date(task.started_at).toLocaleTimeString(selectedLanguage()) : ''
  const row = button('', () => {
    const view = composerFor(machine, session.session_id)
    const source = view?.panel ? view.events : events.values()
    let command
    for (const event of source) {
      if (event.kind === 'tool.post' && event.payload?.tool_response?.backgroundTaskId === task.id) {
        command = event.payload.tool_input?.command
        break
      }
    }
    const body = $('agent-preview-body')
    $('agent-preview-title').textContent = 'Shell / ' + title
    body.replaceChildren(node('small', [task.id, time].filter(Boolean).join(' / '), 'subtle'))
    if (command || task.command) body.append(codeBlock(command || task.command, 'bash', t(command ? 'Command' : 'Command preview')))
    else body.append(node('span', t('Not reported')))
    $('agent-preview').showModal()
  }, 'live-worker shell-row')
  row.append(node('span', title), node('strong', task.description && task.command || task.id), node('small', time))
  return row
}

function syncShells(menu, session, machine) {
  // A monitor or async agent may also have a task ID. Only typed shell rows count.
  const tasks = (session.background_work || []).filter(task => task.kind === 'shell' && task.id)
  const signature = JSON.stringify(tasks)
  if (menu.signature === signature) return
  menu.signature = signature
  menu.box.hidden = !tasks.length
  if (!tasks.length) {
    toggleWorkers(menu.box, false)
    menu.rows.replaceChildren()
    return
  }
  menu.label.title = t('Background commands') + ' (' + tasks.length + ')'
  menu.label.setAttribute('aria-label', menu.label.title)
  menu.label.replaceChildren(glyph('terminal'), node('b', String(tasks.length)))
  menu.rows.replaceChildren(...tasks.map(task => shellRow(task, session, machine)))
}

function toggleWorkers(box, open) {
  if (open) {
    for (const other of document.querySelectorAll('.worker-toggle[aria-expanded="true"]')) {
      if (other.parentElement !== box) toggleWorkers(other.parentElement, false)
    }
  }
  box.lastElementChild.hidden = !open
  box.firstElementChild.setAttribute('aria-expanded', String(open))
}
document.addEventListener('pointerdown', event => {
  for (const box of document.querySelectorAll('.live-roster:has([aria-expanded="true"])')) {
    if (!box.contains(event.target) && !event.target.closest('#agent-preview')) toggleWorkers(box, false)
  }
}, true)
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('agent-preview').open) return
  const control = document.querySelector('.worker-toggle[aria-expanded="true"]')
  if (!control) return
  toggleWorkers(control.parentElement, false)
  control.focus()
  event.preventDefault()
}, true)

function rosterHead(provider) {
  const mark = node('span', undefined, 'worker-icon')
  mark.setAttribute('aria-hidden', 'true')
  if (provider === 'codex') {
    const head = node('span', undefined, 'codex-head')
    const screen = node('span', undefined, 'face-screen')
    const reel = node('span', undefined, 'face-reel')
    for (const face of ['>_', '^ ^', '::', '<>', '* *', 'o O', '++', '- -']) reel.append(node('span', face))
    screen.append(reel)
    head.append(screen)
    mark.append(head)
  } else mark.append(glyph(provider === 'claude' ? 'clawd' : 'terminal'))
  return mark
}

async function syncRoster(header, session, machine) {
  if (!desktop() || !header || !session?.session_id) return
  const id = session.session_id
  const key = chatKey(machine, id)
  let state = rosters.get(header)
  if (state?.key !== key) {
    state?.box.remove()
    state?.shell.box.remove()
    state = { key, ...workMenu('agent-roster'), shell: workMenu('shell-roster'), next: 0 }
    rosters.set(header, state)
  }
  placeRoster(header)
  syncShells(state.shell, session, machine)
  const count = session.live_subagents || 0
  if (state.pending || (count === state.count && Date.now() < state.next)) return
  if (!count && !state.rows.childElementCount && session.agent !== 'claude') return
  state.pending = true
  state.count = count
  try {
    const data = await onTarget(machine, 'sessions/' + encode(id) + '/subagents')
    if (rosters.get(header) !== state || !header.isConnected) return
    const agents = data.working || []
    const signature = JSON.stringify(agents.map(a => [a.agent_id, a.description, a.agent_type,
      a.model_display, a.model, a.doing, a.doing_from, a.tool, a.asking]))
    if (signature !== state.signature) {
      if (state.label.dataset.provider !== session.agent || !state.label.firstChild) {
        state.label.replaceChildren(rosterHead(session.agent), node('b'))
        state.label.dataset.provider = session.agent
      }
      state.label.lastChild.textContent = String(agents.length)
      state.label.firstChild.classList.toggle('asking', agents.some(a => a.asking))
      state.rows.replaceChildren(...agents.map(a => childAgent(id, a, machine, true)))
      state.signature = signature
    }
    const label = t('Subagents') + ' (' + agents.length + ')'
    state.label.title = label
    state.label.setAttribute('aria-label', label)
    state.box.hidden = !agents.length
    if (!agents.length) toggleWorkers(state.box, false)
  } catch {
    state.box.hidden = true
    toggleWorkers(state.box, false)
  } finally {
    state.pending = false
    state.next = Date.now() + (count || state.rows.childElementCount ? 1800 : 12000)
  }
}

function sessionHeader() {
  redrawLine(activeMachine, active.session_id)
  $('session-name').textContent = sessionTitle(active)
  $('session-folder').textContent = active.cwd || ''
  const health = sessionHealth(active)
  $('session-health').dataset.health = health
  $('session-health').textContent = healthLabel(health)
  $('session-health').title = activityText(active.activity?.phrase) || healthLabel(health)
  const topic = managerTopic(active)
  $('nexus-manager').hidden = !topic && !/^(?:\[TEAM:[^\]]+\])?\[NEXUS\]/.test(active.name || '')
  $('nexus-manager').title = topic ? `Nexus · ${topic.name}` : t('Manager session name')
  $('post-nexus').hidden = !topic || !canUseTerminal(active, activeMachine)
  $('post-nexus').title = topic ? t('Publish the message in {name}', { name: topic.name }) : ''
  const controllable = canUseTerminal(active, activeMachine)
  $('chat-form').hidden = !controllable
  void syncRoster($('session-name').closest('.session-head'), active, activeMachine)
  if (!controllable && terminals.has(deck.active())) {
    disposeTerminal(deck.active())
    if (deck.active()?.terminal) showTab('chat')
  }
  deck.refreshViews()
  $('restore-session').hidden = !(connection.mode !== 'phone' && activeMachine === 'local' &&
    active.owned && active.status === 'ended' && active.resume?.ok)
  renderInspector()
}

const drafts = new Map()
const sending = new Set()
const pendingDelivery = new Map()

// Use the latest top-level operation, never terminal screen text or private reasoning.
function actionLabel(event) {
  const name = String(event?.tool || event?.payload?.tool_name || '').toLowerCase().split('__').at(-1)
  const input = event?.payload?.tool_input
  const command = String(input?.command || input?.cmd || '')
  if (['exec_command', 'exec', 'bash', 'shell', 'local_shell', 'powershell'].includes(name)) {
    if (/\b(test|pytest|vitest|jest|go test|ctest)\b/i.test(command)) return 'running tests'
    if (/\b(build|make|cmake|msbuild)\b/i.test(command)) return 'Building project'
    if (/\b(clippy|eslint|lint|check|tsc)\b/i.test(command)) return 'Checking code'
    if (/\bgit\s+(status|diff|log)\b/i.test(command)) return 'Checking changes'
    if (/\b(rg|grep|select-string|findstr)\b/i.test(command)) return 'searching'
    if (/\b(get-content|cat|head|tail)\b/i.test(command)) return 'reading a file'
    if (/\b(ls|dir|find|get-childitem)\b/i.test(command)) return 'finding files'
    return 'running a command'
  }
  const labels = {
    read: 'reading a file', read_file: 'reading a file', edit: 'editing a file',
    multiedit: 'editing a file', apply_patch: 'editing a file', write: 'writing a file',
    grep: 'searching', glob: 'finding files', websearch: 'searching the web',
    web_search: 'searching the web', webfetch: 'fetching a page', view_image: 'Viewing image',
    imagegen: 'Generating image', agent: 'delegating to a subagent', task: 'delegating to a subagent',
    spawn_agent: 'delegating to a subagent', wait_agent: 'Waiting for agents',
    todowrite: 'planning', update_plan: 'planning', skill: 'using a skill',
    askuserquestion: 'asking you a question', notebookedit: 'editing a notebook',
  }
  return Object.hasOwn(labels, name) ? labels[name] : 'Running a tool'
}

function agentLine(machine, id, session, source) {
  const composer = composerFor(machine, id)
  const form = composer?.input.form
  if (!form) return
  let line = form.querySelector('.agent-line')
  if (!line) {
    line = node('span', '', 'agent-line')
    line.setAttribute('role', 'status')
    activityStrip(form).prepend(line)
  }
  const key = chatKey(machine, id)
  const pending = pendingDelivery.get(key)
  let last
  let delivered = false
  for (const event of source) {
    if (event.agent_id || event.payload?.sidechain) continue
    if (!last || eventOrder(event, last) > 0) last = event
    if (pending && event.kind === 'turn.user' && event.id > pending.after &&
        (pending.audio || conversationText(event).trim() === pending.text)) delivered = true
  }
  const health = sessionHealth(session)
  const phrase = session.activity?.phrase
  const newer = Date.parse(session.activity?.at) > Date.parse(last?.ts)
  let label = '', busy = false
  if (delivered) {
    pendingDelivery.delete(key)
    clearTimeout(pending.delay)
    clearTimeout(pending.limit)
    clearTimeout(pending.wait)
  }
  if (pendingDelivery.get(key)?.visible) {
    label = t(pending.queued ? 'Queued' : pending.waiting ? 'Waiting for the chat…' : 'Sending message…')
  } else if (health === 'waiting-on-you') {
    label = activityText(phrase) || healthLabel(health)
  } else if (health === 'working' && (newer || last?.kind !== 'turn.end')) {
    let action = ''
    if (newer && phrase && phrase !== 'working') action = phrase
    else if (last?.kind === 'tool.pre') action = actionLabel(last)
    else if (last?.kind === 'turn.user') action = 'reading your prompt'
    else if (last?.kind === 'turn.assistant') action = 'responding'
    else if (last?.kind !== 'tool.post' && phrase && phrase !== 'working') action = phrase
    busy = true
    label = action ? activityText(t(action)) : t('Processing task')
  }
  const provider = busy ? (session.agent || 'unknown') : ''
  if (line.dataset.agent !== provider) {
    line.dataset.agent = provider
    line.querySelector('.activity-mascot')?.remove()
    if (busy) {
      const icon = provider === 'claude' ? glyph('clawd') :
        node('span', undefined, provider === 'codex' ? 'codex-companion' : 'activity-dots')
      icon.classList.add('activity-mascot')
      icon.setAttribute('aria-hidden', 'true')
      line.prepend(icon)
    }
  }
  if (line.dataset.label === label) return
  line.title = line.dataset.label = label
  line.setAttribute('aria-label', label)
  let caption = line.querySelector('.activity-caption')
  if (!label) {
    if (caption) revealText(caption, '', true)
    caption?.remove()
    return
  }
  if (!caption) {
    caption = node('span', '', 'activity-caption')
    line.append(caption)
  }
  revealText(caption, label)
}

function redrawLine(machine, id) {
  const view = composerFor(machine, id)
  if (view?.panel) agentLine(machine, id, view.session, view.events)
  else if (view && active) agentLine(machine, id, active, events.values())
}

function deliveryTracker(machine, id, text, audio) {
  const key = chatKey(machine, id)
  const previous = pendingDelivery.get(key)
  clearTimeout(previous?.delay)
  clearTimeout(previous?.limit)
  clearTimeout(previous?.wait)
  const view = composerFor(machine, id)
  const source = view?.panel ? view.events : events.values()
  const after = Array.from(source).reduce((max, e) => Math.max(max, e.id), 0)
  const pending = { text: text.trim(), after, audio }
  pendingDelivery.set(key, pending)
  const update = () => {
    if (pendingDelivery.get(key) !== pending) return
    pending.visible = true
    redrawLine(machine, id)
  }
  const clear = () => {
    clearTimeout(pending.delay)
    if (pendingDelivery.get(key) !== pending) return
    pendingDelivery.delete(key)
    redrawLine(machine, id)
  }
  pending.delay = setTimeout(update, 350)
  return { clear, accepted(queued) {
    if (pendingDelivery.get(key) !== pending) return
    pending.queued = queued
    if (queued) update()
    if (!queued) pending.wait = setTimeout(() => { pending.waiting = true; update() }, 3500)
    pending.limit = setTimeout(clear, 30000)
    pending.wait?.unref?.()
    pending.limit.unref?.()
  } }
}
function saveDraft(key, value) {
  if (value) drafts.set(key, value)
  else drafts.delete(key)
}
$('chat-input').oninput = () => {
  if (!active) return
  saveDraft(chatKey(activeMachine, active.session_id), $('chat-input').value)
}

// Keep a small, window-local LRU of rendered histories. The next event
// poll revalidates the visible chat without blanking it on each visit.
const chatCache = new Map()
const chatKey = (machine, id) => JSON.stringify([machine, id])
function rememberChat() {
  if (!active || page !== 'session' || !events.size || connection.mode === 'phone') return
  if (activeMachine !== 'local' || !deck.has(activeMachine, active.session_id)) return
  const key = chatKey(activeMachine, active.session_id)
  const history = $('history')
  chatCache.delete(key)
  chatCache.set(key, {
    events, expandedActivity, taskResults, moreEvents, health: sessionHealth(active),
    nodes: Array.from($('messages').children),
    top: $('chat-view').hidden || history.scrollHeight - history.scrollTop - history.clientHeight < 60
      ? null : history.scrollTop,
  })
  if (chatCache.size > 6) chatCache.delete(chatCache.keys().next().value)
}

// Store disclosure keys only. Never serialize messages, tool arguments or drafts.
function operationState(machine, id) {
  const key = 'deca.expanded.' + chatKey(machine, id)
  const expanded = new Set()
  if (desktop()) {
    try {
      const keys = JSON.parse(stored(key))
      if (Array.isArray(keys)) for (const value of keys.slice(-200)) {
        if (typeof value === 'string' && value.length < 128) expanded.add(value)
      }
    } catch {}
    expanded.persist = () => stored(key, JSON.stringify([...expanded].slice(-200)))
  }
  return expanded
}

function selectSession(session, restore) {
  cancelVoice()
  dismissOperation()
  rememberChat()
  const key = chatKey(target, session.session_id)
  const saved = chatCache.get(key)
  chatCache.delete(key)
  active = session
  activeMachine = target
  events = saved?.events ?? new Map()
  moreEvents = saved?.moreEvents ?? false
  expandedActivity = saved?.expandedActivity ?? operationState(target, session.session_id)
  taskResults = saved?.taskResults ?? new Map()
  $('messages').replaceChildren(...(saved?.nodes ?? []))
  if (saved) highlightReply($('messages').querySelector('.unread-reply'))
  $('older').hidden = !moreEvents
  $('older').disabled = pendingChat.has(events)
  $('fold-operations').disabled = !$('messages').querySelector('.operations[open]')
  $('chat-input').value = drafts.get(key) || ''
  $('chat-form').querySelector('.primary').disabled = sending.has(key)
  delete $('chat-status').dataset.error
  $('chat-status').textContent = saved ? '' : t('Loading conversation…')
  deck.select(activeMachine, session.session_id, sessionTitle(session), Boolean(restore))
  show('session')
  markColumn($('session-page').querySelector('.primary-chat'))
  showTab((deck.active()?.terminal ?? restore?.terminal) && canUseTerminal(session, target) ? 'terminal' : 'chat')
  sessionHeader()
  for (const row of $('sidebar').querySelectorAll('[data-session-id]')) {
    if (row.dataset.sessionId === session.session_id) row.setAttribute('aria-current', 'page')
    else row.removeAttribute('aria-current')
  }
  if (saved && saved.health !== sessionHealth(session)) renderChat(false)
  const history = $('history')
  history.scrollTop = saved ? saved.top ?? history.scrollHeight : 0
  updateJump()
}

function showTab(tab) {
  if (tab === 'terminal') cancelVoice()
  saveScreen(tab)
  dismissOperation()
  const item = deck.active()
  deck.setTerminal(item, tab === 'terminal')
  displayTerminal(item, $('chat-view'), canUseTerminal(active, activeMachine))
  deck.refreshViews()
  if (tab === 'chat') {
    refreshChat()
    updateJump()
  }
}

const pendingChat = new WeakSet()
async function refreshChat(earlier = false) {
  if (!active || page !== 'session' || $('chat-view').hidden) return
  const snapshot = events
  if (pendingChat.has(snapshot)) return
  const id = active.session_id
  const machine = activeMachine
  const operation = 'sessions/' + encode(id) + '/events'
  const oldest = earlier && [...events.values()].sort(eventOrder)[0]
  if (earlier && !oldest) return
  pendingChat.add(snapshot)
  $('older').disabled = true
  const stale = () => snapshot !== events || target !== machine || page !== 'session' || $('chat-view').hidden
  try {
    let incoming = await onTarget(machine, operation + (earlier ? '?before=' + oldest.id : ''))
    if (stale()) return
    // A long terminal visit can outlast an entire page of events. Bridge
    // the gap or leave a contiguous tail the reader can page back through.
    if (!earlier && events.size && incoming.length >= 120) {
      let pages = 1
      while (!incoming.some((event) => events.has(event.id))) {
        if (pages++ >= 5) { events.clear(); break }
        const previous = await onTarget(machine, operation + '?before=' + incoming[0].id)
        if (stale()) return
        incoming = previous.concat(incoming)
        if (previous.length < 120) break
      }
    }
    if (earlier || events.size === 0) moreEvents = incoming.length >= 120
    let updated = false
    for (const event of incoming) {
      if (!events.has(event.id) || JSON.stringify(events.get(event.id).payload) !== JSON.stringify(event.payload)) {
        events.set(event.id, event)
        updated = true
      }
    }
    if (updated || earlier) renderChat(earlier)
    if ($('chat-status').textContent.startsWith(t('Loading')) || $('chat-status').dataset.error) {
      $('chat-status').textContent = ''
      delete $('chat-status').dataset.error
    }
    if (!events.size) $('chat-status').textContent = t('No messages recorded yet.')
    else if ($('chat-status').textContent === t('No messages recorded yet.')) $('chat-status').textContent = ''
  } catch (error) {
    if (snapshot === events && active?.session_id === id && target === machine) {
      $('chat-status').textContent = error.message
      $('chat-status').dataset.error = '1'
    }
  } finally {
    pendingChat.delete(snapshot)
    if (snapshot === events) $('older').disabled = false
  }
}

function eventOrder(a, b) { return Date.parse(a.ts) - Date.parse(b.ts) || a.id - b.id }

async function selectTab(tab, restore) {
  if (!connection.role || connection.role === 'unpaired') return
  const machine = tab.machine
  if (target !== machine) {
    resetTarget(machine)
    fillTargets()
    void refreshSessions()
  }
  const ticket = ++navigation
  if (page === 'session' && activeMachine === machine && active?.session_id === tab.session) return
  try {
    const session = sessions.find((item) => item.session_id === tab.session) ||
      await onTarget(machine, 'sessions/' + encode(tab.session))
    if (ticket === navigation && target === machine && session.session_id === tab.session) selectSession(session, restore)
  } catch (error) {
    if (ticket !== navigation) return
    const status = page === 'session' ? $('chat-status') : $('welcome-text')
    status.textContent = translatedError(error.message)
  }
}

let inspectorEpoch = 0
let inboxPending = false
let inboxItems = []
let inboxSignature = ''
const readInbox = new Set()
try {
  for (const id of JSON.parse(stored('deca.clickup.read') || '[]')) readInbox.add(id)
} catch {}

function updateInboxCount() {
  const count = inboxItems.filter(item => !readInbox.has(item.id)).length
  $('clickup-count').textContent = String(count)
  $('clickup-count').hidden = !count
  $('clickup-read').disabled = !count
  $('clickup-button').setAttribute('aria-label', count ? 'ClickUp (' + count + ')' : 'ClickUp')
  for (const row of $('clickup-items').children) row.classList.toggle('unread', !readInbox.has(Number(row.dataset.id)))
  stored('deca.clickup.read', JSON.stringify(inboxItems.map(item => item.id).filter(id => readInbox.has(id))))
}

$('clickup-read').onclick = () => {
  for (const item of inboxItems) readInbox.add(item.id)
  updateInboxCount()
}

function inboxRow(item, expanded) {
  const { title, actor, task, list, dialog, body } = parseNotification(item.text)
  const row = node('article')
  row.dataset.id = item.id
  const head = node('div', undefined, 'cu-head')
  const initials = actor.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()
  const avatar = node('span', initials || 'CU', 'cu-avatar')
  avatar.setAttribute('aria-hidden', 'true')
  const author = node('div')
  author.append(node('strong', actor || 'ClickUp'), node('small', title))
  const when = new Date(item.created).toLocaleString(selectedLanguage(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  head.append(avatar, author, node('time', when))
  row.append(head)
  if (task || dialog) row.append(node('strong', task || dialog, 'cu-task'))
  if (list) {
    const location = node('div', undefined, 'cu-list')
    location.append(glyph('folder'), node('span', list))
    row.append(location)
  }
  if (body || !item.text) {
    const message = node('p', body || t('Open the original in ClickUp'))
    row.append(message)
    if (body.length > 320 || body.split('\n').length > 6) {
      const more = button('', () => draw(!row.classList.contains('expanded')), 'cu-more')
      function draw(open) {
        row.classList.toggle('expanded', open)
        more.setAttribute('aria-expanded', String(open))
        more.textContent = t(open ? 'Collapse message' : 'Read full message')
        message.textContent = open ? body : Array.from(body.split('\n').slice(0, 6).join('\n')).slice(0, 320).join('').trimEnd() + '…'
      }
      draw(expanded)
      row.append(more)
    }
  }
  const foot = node('div', undefined, 'cu-foot')
  if (item.reconstructed && item.text) foot.append(node('small', t('Restored from ClickUp')))
  try {
    const url = new URL(item.link)
    if (url.origin === 'https://app.clickup.com' && !url.username && !url.password) {
      const link = node('a', t('Open in ClickUp') + ' ↗')
      link.href = url.href
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      foot.append(link)
    }
  } catch {}
  row.append(foot)
  row.tabIndex = 0
  row.onclick = () => {
    if (!readInbox.has(item.id)) {
      readInbox.add(item.id)
      updateInboxCount()
    }
  }
  row.onkeydown = e => { if (e.target === row && e.key === 'Enter') row.click() }
  return row
}
async function refreshInbox() {
  if (inboxPending || !desktop() || connection.role !== 'owner' || document.hidden) return
  inboxPending = true
  try {
    const data = await api('clickup')
    $('clickup-button').hidden = !data.configured
    if (!data.configured) return
    const signature = JSON.stringify([data.items, selectedLanguage()])
    if (signature !== inboxSignature) {
      inboxSignature = signature
      inboxItems = data.items || []
      const items = $('clickup-items')
      const open = new Set([...items.querySelectorAll('.expanded')].map(el => el.dataset.id))
      items.replaceChildren(...inboxItems.map(item => inboxRow(item, open.has(String(item.id)))))
      updateInboxCount()
    }
    $('clickup-state').textContent = data.offline ? t('Delivery history unavailable') : inboxItems.length ? '' : t('No notifications')
  } catch {
    $('clickup-state').textContent = t('Delivery history unavailable')
  } finally { inboxPending = false }
}
$('clickup-feed').addEventListener('toggle', e => {
  if (e.newState === 'open') void refreshInbox()
})
document.addEventListener('visibilitychange', refreshInbox)
setInterval(refreshInbox, 30000)

const accountCache = new Map()
const accountTip = node('div', undefined, 'account-tip')
accountTip.hidden = true
document.body.append(accountTip)
let accountAnchor
function hideAccountTip() {
  accountAnchor = null
  accountTip.hidden = true
  accountTip.replaceChildren()
}
window.addEventListener('resize', hideAccountTip)
window.addEventListener('blur', hideAccountTip)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') hideAccountTip()
})
$('account-rings').onscroll = hideAccountTip

function accountData(machine) {
  if (connection.mode === 'phone' || connection.role === 'unpaired') return null
  const cached = accountCache.get(machine)
  if (cached?.expires > Date.now()) return cached.request
  const request = onTarget(machine, 'subscriptions').catch(() => null)
  accountCache.set(machine, { expires: Date.now() + 60000, request })
  return request
}

async function refreshAccounts(machine) {
  const request = accountData(machine)
  if (!request) return
  const data = await request
  if (target === machine && connection.mode !== 'phone' && connection.role !== 'unpaired' &&
      accountCache.get(machine)?.request === request) drawAccounts(data?.accounts)
}

function drawAccounts(accounts) {
  const bar = $('account-rings')
  const rows = (accounts || []).filter(a => a.signed_in && ['claude', 'codex'].includes(a.agent))
  const now = Date.now()
  const items = rows.map(a => ({ agent: a.agent, label: accountNames(target, a.agent, a.id).name || a.label, account: a.account, windows: (a.windows || []).filter(w =>
    ['five_hour', 'seven_day'].includes(w.window) && Number.isFinite(w.used_percentage) &&
    w.used_percentage >= 0 && w.used_percentage <= 100 && Number.isFinite(w.resets_at) && w.resets_at * 1000 > now
  ) }))
  const signature = JSON.stringify(items)
  if (barSignature === signature) return
  barSignature = signature
  hideAccountTip()
  bar.hidden = !items.length
  const counts = new Map()
  bar.replaceChildren(...items.map(item => {
    const number = (counts.get(item.agent) || 0) + 1
    counts.set(item.agent, number)
    const name = [agentName(item), item.label || t('Default account')].join(' · ')
    const left = item.windows.length ? 100 - Math.max(...item.windows.map(w => w.used_percentage)) : null
    const label = left == null ? t('Limits unavailable') : t('Remaining') + ' ' + Math.round(left) + '%'
    const open = () => {
      accountAnchor = control
      accountTip.replaceChildren(node('strong', name))
      if (item.account) accountTip.append(node('small', item.account, 'subtle'))
      if (left == null) accountTip.append(node('span', label, 'subtle'))
      for (const w of item.windows) {
        const row = node('div', undefined, 'quota-line')
        const reset = new Date(w.resets_at * 1000).toLocaleString(selectedLanguage(), {
          day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
        })
        row.append(node('span', t(w.window === 'five_hour' ? '5 hours' : '7 days')),
          node('b', t('Remaining') + ' ' + Math.round(100 - w.used_percentage) + '%'),
          node('small', t('Reset') + ' · ' + reset, 'subtle'))
        accountTip.append(row)
      }
      accountTip.hidden = false
      const box = control.getBoundingClientRect()
      accountTip.style.top = box.bottom + 5 + 'px'
      accountTip.style.left = Math.max(8, Math.min(box.right - accountTip.offsetWidth, window.innerWidth - accountTip.offsetWidth - 8)) + 'px'
    }
    const control = button('', open, 'account-ring')
    control.dataset.agent = item.agent
    control.setAttribute('aria-label', [name, number, label].join(' · '))
    if (left != null) {
      control.style.setProperty('--remaining', left + '%')
      control.dataset.level = left <= 10 ? 'low' : left <= 25 ? 'warn' : 'ok'
    }
    control.append(glyph(item.agent))
    if (items.filter(a => a.agent === item.agent).length > 1) control.append(node('span', String(number)))
    control.onfocus = control.onpointerenter = open
    control.onblur = control.onpointerleave = () => { if (accountAnchor === control) hideAccountTip() }
    return control
  }))
}
let barSignature

async function renderInspector() {
  const epoch = ++inspectorEpoch
  const content = $('inspector-session')
  if (!active) {
    content.replaceChildren(node('p', t('No chat selected'), 'subtle'))
    return
  }
  if ($('inspector').hidden) return
  const machine = activeMachine
  const session = active
  const status = node('span', healthLabel(sessionHealth(session)), 'session-pill')
  status.dataset.health = sessionHealth(session)
  const details = node('div', undefined, 'inspector-meta')
  details.append(node('strong', sessionTitle(session)), status)
  const list = node('dl', undefined, 'facts')
  const fact = (name, value) => {
    const field = node('dd', value || t('Unknown'))
    list.append(node('dt', t(name)), field)
    return field
  }
  const stats = session.stats
  const tokens = (n) => Number.isFinite(n) ? n.toLocaleString(selectedLanguage()) : '—'
  fact('Project', ownerOf(session, projectOwners(workspaceProjects()))?.project.name || session.project)
  fact('Working folder', session.cwd)
  fact('Model', [agentName(session), session.model_display || session.model, session.effort].filter(Boolean).join(' · '))
  const account = fact('Account', session.subscription || (session.owned ? t('Default account') : t('Not reported')))
  const permission = fact('Permissions', session.permission_mode || t('Not reported'))
  const mode = session.resume?.permission_mode
  if (mode && !session.permission_mode) permission.textContent = t('At launch') + ' · ' + mode
  if (stats) {
    const total = [stats.tokens_in, stats.tokens_out, stats.cache_read, stats.cache_write]
    fact('Tokens including cache', total.some(Number.isFinite) ? tokens(total.reduce((sum, v) => sum + (Number.isFinite(v) ? v : 0), 0)) : '—')
    fact('Input / output', tokens(stats.tokens_in) + ' / ' + tokens(stats.tokens_out))
    fact('Cache read / write', tokens(stats.cache_read) + ' / ' + tokens(stats.cache_write))
  } else fact('Tokens including cache', '—')
  if (session.git_branch) fact('Branch', session.git_branch)
  content.replaceChildren(details)
  if (session.activity?.phrase) content.append(node('p', activityText(session.activity.phrase), 'subtle'))
  content.append(list)
  const [policy, subscriptions] = await Promise.all([
    onTarget(machine, 'sessions/' + encode(session.session_id) + '/permission-mode').catch(() => null),
    accountData(machine),
  ])
  if (epoch !== inspectorEpoch) return
  const info = subscriptions?.accounts?.find((a) => a.agent === session.agent && a.id === (session.subscription || 'default'))
  if (info && (session.subscription || session.owned)) account.textContent = accountNames(machine, info.agent, info.id).name || info.account || info.label || account.textContent
  if (policy?.mode) {
    const label = { default: 'Default', plan: 'Plan', acceptEdits: 'Accept edits', bypassPermissions: 'Bypass permissions',
      auto: 'Automatic', dontAsk: 'Do not ask' }[policy.mode]
    const sandbox = { 'read-only': 'Read only', 'workspace-write': 'Workspace write',
      'danger-full-access': 'Full access', 'external-sandbox': 'External sandbox' }[policy.mode]
    const approval = { 'on-request': 'Ask on request', 'on-failure': 'Ask on failure',
      untrusted: 'Ask for untrusted commands', never: 'Never ask' }[policy.approval]
    permission.textContent = [label || sandbox ? t(label || sandbox) : policy.mode,
      approval && t(approval), policy.source === 'launch' && t('At launch'),
      policy.source === 'last-turn' && t('Last turn')].filter(Boolean).join(' · ')
  }
}

// Refresh live activity with one compact list per visible machine. Leave
// project, account and Telegram refreshes on their slower schedule.
const pollingActivity = new Set()
async function pollActivity(machine) {
  if (pollingActivity.has(machine)) return
  pollingActivity.add(machine)
  try {
    const list = await onTarget(machine, 'sessions?active=true')
    if (page !== 'session' || !Array.isArray(list)) return
    for (const session of list) {
      const id = session.session_id
      const view = composerFor(machine, id)
      if (!view) continue
      const record = view.panel ? view.session : active
      if (record?.session_id !== id) continue
      record.live_subagents = session.live_subagents || 0
      record.background_work = session.background_work || []
      if (session.model) record.model = session.model
      if (session.model_display) record.model_display = session.model_display
      void syncRoster((view.pill || $('session-name')).closest('.session-head'), record, machine)
      if (!session.activity || Date.parse(record.activity?.at) > Date.parse(session.activity.at)) continue
      const previousHealth = sessionHealth(record)
      record.activity = session.activity
      if (view.panel) updatePaneHeader(view)
      else {
        const health = sessionHealth(record)
        $('session-health').dataset.health = health
        $('session-health').textContent = healthLabel(health)
        $('session-health').title = activityText(record.activity.phrase) || healthLabel(health)
        if (previousHealth !== health && events.size && !$('chat-view').hidden) renderChat(false)
        else redrawLine(machine, id)
      }
    }
  } catch {
    // The full session refresh handles offline machines.
  } finally { pollingActivity.delete(machine) }
}

function refreshSideChat(initial = false) {
  if (page !== 'session') return
  for (const view of sideChats.values()) {
    if (!initial || !view.signature) void refreshPane(view)
  }
}
async function syncPaneAccess(view) {
  const { tab, input, send } = view
  const epoch = view.accessEpoch = (view.accessEpoch || 0) + 1
  const local = tab.machine === target && sessions.find(s => s.session_id === tab.session)
  const session = local || (allowWork(tab.machine) && await onTarget(tab.machine, 'sessions/' + encode(tab.session)).catch(() => null))
  if (sideChats.get(tab) !== view || epoch !== view.accessEpoch) return
  const prior = view.session
  view.session = session || {}
  if (!local && ['agent', 'model', 'model_display'].some(key => prior[key] !== view.session[key])) deck.refreshIcons()
  updatePaneHeader(view)
  const writable = session?.session_id === tab.session && canUseTerminal(session, tab.machine)
  input.disabled = !writable
  if (page === 'session') {
    const wasTerminal = view.tab.terminal
    syncSideTerminal(view)
    if (wasTerminal !== view.tab.terminal) deck.refreshViews()
  }
  input.placeholder = t(writable ? 'Send a message…' : 'Read only')
  send.disabled = !writable || sending.has(chatKey(tab.machine, tab.session))
}

function paneComposer(view) {
  const { tab, panel } = view
  const key = chatKey(tab.machine, tab.session)
  const form = node('form', undefined, 'composer')
  const input = node('textarea')
  input.rows = 1
  input.required = true
  input.value = drafts.get(key) || ''
  input.setAttribute('aria-label', t('Message') + ' · ' + tab.title)
  input.oninput = () => saveDraft(key, input.value)
  const send = node('button', undefined, 'primary')
  send.type = 'submit'
  send.title = t('Send')
  send.setAttribute('aria-label', t('Send') + ' · ' + tab.title)
  send.append(glyph('send'))
  input.disabled = send.disabled = true
  const feedback = node('p', undefined, 'surface-status')
  feedback.setAttribute('role', 'status')
  Object.assign(view, { input, send, feedback })
  form.append(input, send)
  if (desktop()) voiceButton(form, () => !input.disabled && { machine: tab.machine, id: tab.session }, sendVoice)
  form.onsubmit = event => {
    event.preventDefault()
    if (!input.disabled && !send.disabled) void sendChat(tab.machine, tab.session, input.value)
  }
  view.body.append(form, feedback)
  void syncPaneAccess(view)
}

async function refreshPane(view) {
  if (view.body.hidden || view.loading || !view.panel.isConnected) return
  view.loading = true
  const { tab, area, status } = view
  try {
    const incoming = await onTarget(tab.machine, 'sessions/' + encode(tab.session) + '/events')
    const result = Array.isArray(incoming) ? incoming : []
    if (!view.panel.isConnected) return
    updatePaneHeader(view)
    const signature = JSON.stringify([sessionHealth(view.session), view.session.agent, view.session.subscription, result])
    if (signature !== view.signature) {
      const follow = !view.signature || followingHistory(area)
      view.events = result
      renderConversation(view.messages, result, view)
      if (follow) area.scrollTop = area.scrollHeight
      view.signature = signature
    }
    const notice = view.messages.childElementCount ? '' : t('No messages recorded yet.')
    if (status.textContent !== notice) status.textContent = notice
  } catch (error) {
    status.textContent = translatedError(error.message)
  } finally { view.loading = false }
}

// The tab strip and chat columns share a width and a horizontal scroll position.
for (const [source, peer] of [['chat-tabs', 'session-page'], ['session-page', 'chat-tabs']]) {
  $(source).addEventListener('scroll', () => {
    if (!$('session-page').classList.contains('multi')) return
    if ($(peer).scrollLeft !== $(source).scrollLeft) $(peer).scrollLeft = $(source).scrollLeft
  })
}

function updatePaneHeader(view) {
  const { tab, folder, pill } = view
  const local = tab.machine === target && sessions.find(s => s.session_id === tab.session)
  const session = view.session = local || view.session
  void syncRoster(pill.closest('.session-head'), session, tab.machine)
  folder.textContent = session.cwd || ''
  const health = sessionHealth(session)
  pill.dataset.health = health
  pill.textContent = healthLabel(health)
  pill.title = activityText(session.activity?.phrase) || pill.textContent
  redrawLine(tab.machine, tab.session)
}

// Track the working pane without moving a live editor or terminal between columns.
function markColumn(panel) {
  if (!panel) return
  const tab = $('chat-tabs').children[Number(panel.style.order)]
  for (const [parent, current] of [[$('session-page'), panel], [$('chat-tabs'), tab]]) {
    const previous = parent.querySelector(':scope > .is-current')
    if (previous === current) continue
    previous?.classList.remove('is-current')
    current?.classList.add('is-current')
  }
}

for (const type of ['pointerdown', 'focusin', 'click']) {
  $('session-page').addEventListener(type, event => {
    markColumn(event.target.closest('.primary-chat, .chat-preview'))
  }, true)
  $('chat-tabs').addEventListener(type, event => {
    const tab = event.target.closest('.chat-tab')
    if (!tab) return
    const index = Array.prototype.indexOf.call($('chat-tabs').children, tab)
    markColumn([...$('session-page').children].find(panel => Number(panel.style.order) === index))
  }, true)
}

$('session-page').addEventListener('keydown', event => {
  const input = event.target
  if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || !input.matches('.composer > textarea')) return
  event.preventDefault()
  const send = input.form.querySelector('.primary')
  if (!event.repeat && !input.disabled && !send.disabled && input.value.trim()) input.form.requestSubmit(send)
})

function previewTabs(tabs, activeIndex) {
  const panes = $('session-page')
  const primary = panes.querySelector('.primary-chat')
  primary.style.order = activeIndex
  panes.classList.toggle('multi', Boolean(tabs.length))
  // Keep the entire writing width available in every column.
  const post = $('post-nexus')
  const actions = tabs.length ? primary.querySelector('.reading-bar') : $('chat-form')
  if (post.parentElement !== actions) actions.append(post)
  for (const [tab, view] of sideChats) {
    if (!tabs.includes(tab)) { view.panel.remove(); sideChats.delete(tab) }
  }
  for (const [index, tab] of tabs.entries()) {
    const order = index < activeIndex ? index : index + 1
    if (sideChats.has(tab)) {
      sideChats.get(tab).panel.style.order = order
      continue
    }
    const panel = node('section', undefined, 'chat-preview')
    const header = node('header', undefined, 'session-head')
    const identity = node('div', undefined, 'session-identity')
    const name = node('h1')
    const focus = button(tab.title, () => selectTab(tab), 'pane-focus row-title')
    focus.title = t('Make active')
    name.append(focus)
    const meta = node('div', undefined, 'session-meta')
    const folder = node('p')
    const pill = node('span', undefined, 'session-pill')
    meta.append(folder, pill)
    identity.append(name, meta)
    header.append(identity)
    panel.style.order = order
    const body = node('div', undefined, 'chat-view')
    const bar = node('div', undefined, 'reading-bar')
    const fold = $('fold-operations').cloneNode(true)
    fold.removeAttribute('id')
    fold.disabled = true
    bar.append(fold)
    const area = node('div', undefined, 'history')
    const messages = node('ol')
    const status = node('p', t('Loading conversation…'), 'subtle')
    status.classList.add('surface-status')
    area.append(status, messages)
    body.append(bar, area)
    panel.append(header, body)
    panes.append(panel)
    const view = { tab, area, status, panel, body, folder, pill, messages, session: {},
      machine: tab.machine, id: tab.session, expanded: operationState(tab.machine, tab.session), cache: new Map(), events: [] }
    messages.addEventListener('toggle', () => {
      fold.disabled = !messages.querySelector('.operations[open]')
    }, true)
    fold.onclick = () => {
      view.expanded.clear()
      view.expanded.persist?.()
      renderConversation(messages, view.events, view)
      fold.disabled = true
    }
    const existing = terminals.get(tab)
    if (existing) {
      panel.append(existing.root)
      body.hidden = !existing.root.hidden
    }
    sideChats.set(tab, view)
    paneComposer(view)
  }
  for (const tab of terminals.keys()) {
    if (!tabs.includes(tab) && tab !== deck.active()) disposeTerminal(tab)
  }
  mountWorkers()
  markColumn(panes.querySelector(':scope > .is-current') || primary)
  if (tabs.length) queueMicrotask(() => {
    refreshSideChat(true)
    if (panes.classList.contains('multi')) primary.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  })
  eachTerminal(client => client.resize())
}

// A worker is a read-only layer in its own tab. Keep the parent mounted
// so returning preserves the draft, scroll position and expanded calls.
const workerChats = new Map()
function mountWorkers() {
  const primary = $('session-page').querySelector('.primary-chat')
  const visible = new Map([[deck.active(), primary]])
  for (const [tab, view] of sideChats) visible.set(tab, view.panel)
  for (const [tab, child] of workerChats) {
    if (child.root.parentElement !== visible.get(tab)) child.root.remove()
  }
  for (const [tab, panel] of visible) {
    const child = workerChats.get(tab)
    const item = $('chat-tabs').children[Number(panel.style.order)]
    item?.classList.toggle('showing-worker', Boolean(child))
    const toggle = item?.querySelector('.tab-view')
    if (toggle) toggle.hidden = Boolean(child)
    if (!child || child.root.parentElement === panel) continue
    panel.append(child.root)
    child.area.scrollTop = child.top ?? child.area.scrollHeight
  }
}

function openWorker(machine, id, agent, title) {
  let tab = [...sideChats.keys(), deck.active()].find(t => t?.machine === machine && t.session === id)
  if (!tab && target === machine) {
    const parent = sessions.find(s => s.session_id === id)
    if (!parent) return
    selectSession(parent)
    tab = deck.active()
  }
  if (!tab) return
  if (page !== 'session') show('session')
  const panel = sideChats.get(tab)?.panel || $('session-page').querySelector('.primary-chat')
  for (const box of panel.querySelectorAll('.live-roster')) toggleWorkers(box, false)
  dismissOperation()
  workerChats.get(tab)?.root.remove()
  const root = node('section', undefined, 'child-chat')
  const head = node('header', undefined, 'child-head')
  const back = button('', () => {
    dismissOperation()
    root.remove()
    workerChats.delete(tab)
    mountWorkers()
    const host = sideChats.get(tab)?.panel || $('session-page').querySelector('.primary-chat')
    host.querySelector('.agent-roster:not([hidden]) .worker-toggle')?.focus({ preventScroll: true })
  }, 'icon child-back')
  back.title = t('Back to parent chat')
  back.setAttribute('aria-label', back.title)
  back.append(glyph('chevron'))
  const identity = node('div')
  const name = node('strong', t('Subagent') + ' / ' + title)
  name.title = title
  const info = node('small')
  identity.append(name, info)
  const fold = button('', () => {
    view.expanded.clear()
    renderConversation(list, view.events, view)
  }, 'icon')
  fold.title = t('Collapse operations')
  fold.setAttribute('aria-label', fold.title)
  fold.append(glyph('fold'))
  head.append(back, identity, fold)
  const area = node('div', undefined, 'history')
  const list = node('ol')
  const status = node('p', t('Loading conversation…'), 'subtle')
  const older = button(t('Load earlier events'), () => refreshWorker(view, true))
  older.hidden = true
  area.append(older, status, list)
  root.append(head, area)
  const view = { machine, id, worker: agent.agent_id, tab, root, area, list, messages: list, status, info, older, agent,
    expanded: new Set(), cache: new Map(), records: new Map(), events: [], session: {} }
  area.onscroll = () => { view.top = area.scrollTop }
  workerChats.set(tab, view)
  mountWorkers()
  markColumn(panel)
  back.focus({ preventScroll: true })
  void refreshWorker(view)
}

function workerEvents(view, data) {
  const source = [...view.records.values()]
  const stamp = ms => ms ? new Date(ms).toISOString() : ''
  const first = source.at(0)?.ts || stamp(data.started_at)
  if (data.prompt && !source.some(e => e.kind === 'turn.user')) {
    source.unshift({ id: -1, kind: 'turn.user', ts: stamp(data.started_at) || first, payload: { prompt: data.prompt } })
  }
  // The detail feed also covers calls outside the loaded session event page.
  const seen = new Set(source.map(e => e.id))
  for (const call of data.calls || []) {
    if (seen.has(call.id)) continue
    const input = { description: call.detail, command: call.command }
    source.push({ id: call.id || -3 - source.length, ts: stamp(call.started_at), tool: call.tool, kind: 'tool.pre',
      payload: { tool_use_id: call.tool_use_id, tool_input: input }, recordedCall: call })
  }
  if (data.result && !source.some(e => e.kind === 'turn.end' && e.payload?.last_assistant_message)) {
    source.push({ id: -2, ts: stamp(data.stopped_at || data.last_at), kind: 'turn.end', payload: { last_assistant_message: data.result } })
  }
  return source
}

async function refreshWorker(view, earlier = false) {
  if (view.busy || !view.root.isConnected) return
  view.busy = view.older.disabled = true
  const path = 'sessions/' + encode(view.id) + '/subagents/' + encode(view.worker)
  try {
    const [data, page] = await Promise.all([
      onTarget(view.machine, path),
      onTarget(view.machine, path + '/events' + (earlier ? '?before=' + view.before : '')),
    ])
    if (workerChats.get(view.tab) !== view || !view.root.isConnected) return
    const { area, list } = view
    const height = area.scrollHeight
    const top = area.scrollTop
    const follow = !earlier && (!view.events.length || followingHistory(area))
    for (const row of page.events || []) {
      if (row.agent_id !== view.worker) continue
      view.records.set(row.id, { ...row, agent_id: '', payload: { ...row.payload, sidechain: false } })
    }
    if (!view.loaded || earlier) view.before = page.before
    view.loaded = true
    view.older.hidden = !view.before
    const health = (data.asking ?? view.agent.asking) ? 'waiting-on-you' : data.state === 'finished' ? 'done' : data.state === 'quiet' ? 'idle' : 'working'
    view.session.activity = { health }
    const reported = [...view.records.values()].findLast(event => event.model)?.model
    view.info.textContent = [data.stats?.model_display || data.stats?.model || view.agent.model_display || view.agent.model || reported || t('Model not reported'), healthLabel(health)].join(' / ')
    view.info.title = view.info.textContent
    view.events = workerEvents(view, data)
    view.status.textContent = view.events.length ? '' : t('No events yet')
    view.status.hidden = Boolean(view.events.length)
    renderConversation(list, view.events, view)
    area.scrollTop = earlier ? top + area.scrollHeight - height : follow ? area.scrollHeight : top
  } catch (error) {
    view.status.hidden = false
    view.status.textContent = error.message
  } finally { view.busy = view.older.disabled = false }
}

function tabSession(tab) {
  const session = (tab.machine === target && sessions.find(item => item.session_id === tab.session)) ||
    (activeMachine === tab.machine && active?.session_id === tab.session && active) ||
    sideChats.get(tab)?.session
  return session?.session_id === tab.session ? session : null
}

async function tabAccount(tab, badge) {
  const session = tabSession(tab)
  if (!session || !desktop() || (!session.subscription && !session.owned)) return
  const id = session.subscription || 'default'
  const data = await accountData(tab.machine)
  if (!badge.isConnected) return
  const account = data?.accounts?.find(a => a.agent === session.agent && a.id === id)
  const names = accountNames(tab.machine, session.agent, id)
  const label = names.name || account?.label?.trim()
  const personal = id === 'default' && (!label || /^own sign-in$/i.test(label))
  const alias = label?.split('@')[0].replace(/^(?:codex|claude)[\s_-]+/i, '')
  badge.textContent = names.short || (personal ? t('Personal short') : alias ? Array.from(alias).slice(0, 6).join('') : t('Account short') + ' ' + id.slice(-4))
  badge.title = t('Account') + ' / ' + (label || (personal ? t('Default account') : id))
  badge.hidden = false
  badge.parentElement.setAttribute('aria-label', tab.title + ' / ' + badge.title)
}

function tabIcon(tab) {
  const session = tabSession(tab)
  const topic = session && managerTopic(session)
  if (session?.session_id === tab.session) return topicAvatar(topic, tab.title, session.agent, tab.session, session)
  return topicAvatar(null, tab.title, null, tab.session)
}
const deck = chatDeck({ node, button, glyph, stagger, tabIcon, tabAccount, syncView, onSelect: selectTab, onPreview: previewTabs, onInspect: renderInspector,
  onForget: (tab) => { workerChats.delete(tab); disposeTerminal(tab); chatCache.delete(chatKey(tab.machine, tab.session)); navigation++ },
  onClose: () => {
  saveScreen('welcome')
  active = null
  show('welcome')
  drawSessions()
  renderInspector()
} })
deck.render()

function activityDetails(key, title, className, expandedActivity) {
  const details = node('details', undefined, className)
  const summary = node('summary', title)
  details.append(summary)
  details.open = expandedActivity.has(key)
  summary.onclick = () => {
    if (details.open) expandedActivity.delete(key)
    else {
      expandedActivity.add(key)
      details.addEventListener('toggle', () => {
        if (details.open) stagger(details.lastElementChild, 0, -9, 'operation')
      }, { once: true })
    }
    expandedActivity.persist?.()
  }
  return details
}

function conversationText(event) {
  if (event.agent_id || event.payload?.sidechain || !['turn.user', 'turn.assistant'].includes(event.kind)) return ''
  const text = event.kind === 'turn.user' ? event.payload?.prompt || event.payload?.text : event.payload?.text
  return typeof text === 'string' && text.trim() ? text : ''
}

function conversationRow(text, user, agent) {
  const row = node('li', undefined, 'message ' + (user ? 'user' : 'assistant'))
  const note = user && desktop() ? voicePlayer(text) : null
  row.append(node('strong', user ? t('You') : agent, 'message-speaker'))
  if (note) row.append(note.player, prose(note.transcript))
  else row.append(prose(text))
  return row
}

function replyMedia(row, paths, context) {
  const source = messageSources.get(row)
  if (source.files?.length === paths.length && paths.every((file, i) => file === source.files[i])) return
  source.files = paths
  const files = [...new Set(paths)].slice(0, 12)
  let gallery = row.querySelector('.reply-media')
  if (!files.length) return gallery?.remove()
  const key = JSON.stringify(files)
  if (gallery?.dataset.files === key) {
    for (const child of gallery.children) linkMedia(child)
    return
  }
  if (!gallery) {
    gallery = node('div', undefined, 'media-gallery reply-media')
    row.append(gallery)
  }
  gallery.dataset.files = key
  const keep = new Set(files)
  for (const child of [...gallery.children]) if (!keep.has(child.dataset.file)) child.remove()
  for (const child of gallery.children) linkMedia(child)
  const visible = new Set([...gallery.children].map(child => child.dataset.file))
  for (const path of files) {
    if (visible.has(path)) continue
    const figure = mediaFigure(path, context.id, undefined, () => {
      if (!gallery.childElementCount) gallery.remove()
    }, onTarget)
    figure.dataset.file = path
    gallery.append(figure)
  }
}

const taskTool = (name) => /(?:^|__|\.)(?:agent|task|spawn_agent|handover|hand_over)$/i.test(name || '')

function outcomeOf(result, running) {
  if (!result) return running ? 'pending' : 'unknown'
  const data = result.payload || {}
  if (data.interrupted || ['cancelled', 'canceled', 'interrupted'].includes(data.status)) return 'interrupted'
  if (data.is_error || Number(data.exit_code) || ['failed', 'error'].includes(data.status)) return 'failed'
  return 'done'
}

let hoverTimer
let hoverAnchor
const operationHover = node('aside', undefined, 'operation-hover')
operationHover.hidden = true
document.body.append(operationHover)

function dismissOperation() {
  clearTimeout(hoverTimer)
  hoverAnchor = null
  operationHover.hidden = true
  operationHover.replaceChildren()
}

function leaveOperation() {
  clearTimeout(hoverTimer)
  hoverTimer = setTimeout(dismissOperation, 120)
}

operationHover.onpointerenter = () => clearTimeout(hoverTimer)
operationHover.onpointerleave = leaveOperation
window.addEventListener('blur', dismissOperation)
window.addEventListener('resize', dismissOperation)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') dismissOperation()
})
function fadeHistory(area) {
  const top = area.scrollTop
  const bottom = area.scrollHeight - area.clientHeight - top
  const depth = distance => Math.max(0, Math.min(24, Math.round(distance))) + 'px'
  for (const [edge, size] of [['--fade-top', depth(top)], ['--fade-bottom', depth(bottom)]]) {
    if (area.style.getPropertyValue(edge) !== size) area.style.setProperty(edge, size)
  }
}

const observedHistories = new WeakSet()
function observeHistory(list) {
  const area = list.parentElement
  if (!area || observedHistories.has(area) || typeof ResizeObserver === 'undefined') return
  observedHistories.add(area)
  const observer = new ResizeObserver(() => fadeHistory(area))
  observer.observe(area)
  observer.observe(list)
}

document.addEventListener('scroll', event => {
  if (event.target.classList?.contains('history')) fadeHistory(event.target)
  if (hoverAnchor && !operationHover.contains(event.target)) dismissOperation()
}, true)

function previewOperation(heading, render) {
  heading.onpointerenter = event => {
    if (event.pointerType === 'touch' || heading.parentElement.open) return
    clearTimeout(hoverTimer)
    if (hoverAnchor === heading) return
    dismissOperation()
    hoverAnchor = heading
    hoverTimer = setTimeout(() => {
      if (!heading.isConnected || heading.parentElement.open || !heading.closest('.operations[open], .media-card')) {
        dismissOperation()
        return
      }
      const rect = heading.getBoundingClientRect()
      const width = Math.min(720, window.innerWidth - 24)
      const left = Math.max(12, Math.min(event.clientX - width / 2, window.innerWidth - width - 12))
      const above = rect.top > window.innerHeight - rect.bottom
      const space = above ? rect.top : window.innerHeight - rect.bottom
      const style = operationHover.style
      style.width = width + 'px'
      style.left = left + 'px'
      style.maxHeight = Math.min(space - 16, window.innerHeight * 0.62) + 'px'
      style.top = above ? 'auto' : rect.bottom + 'px'
      style.bottom = above ? window.innerHeight - rect.top + 'px' : 'auto'
      const body = node('div', undefined, 'operation-detail')
      operationHover.replaceChildren(body)
      operationHover.hidden = false
      operationHover.scrollTop = 0
      slideIn(body, 0, above ? 7 : -7, 'hint')
      void render(body)
    }, 240)
  }
  heading.onpointerleave = () => {
    if (hoverAnchor === heading) leaveOperation()
  }
  heading.addEventListener('click', dismissOperation)
}

function operationResult({ machine, id, cache, worker }, result) {
  if (!cache.has(result.id)) {
    const request = onTarget(machine, 'sessions/' + encode(id) + (worker ? '/subagents/' + encode(worker) : '') + '/task-result?event=' + result.id)
    cache.set(result.id, request)
    request.catch(() => cache.delete(result.id))
  }
  return cache.get(result.id)
}

function activityRow({ call, result, outcome }, context) {
  const name = call?.tool || call?.payload?.tool_name || result?.tool || result?.payload?.tool_name || t('Tool call')
  const raw = call?.payload?.tool_input
  const input = raw && typeof raw === 'object' ? raw : {}
  const task = taskTool(name)
  const script = [input.command, input.cmd, input.code, input.script].find((item) => typeof item === 'string')
  const summary = input.description || input.title || input.name || input.subagent_type ||
    input.file_path || input.path || input.query || script?.split('\n')[0] || input.message || input.prompt
  const label = context.mediaCaption ? t('Operation details') : task ? (summary || t('Delegated task')) : [name, summary].filter(Boolean).join(' · ')
  const key = call ? 'call:' + call.id : 'result:' + result.id
  const details = activityDetails(key, undefined, task ? 'task-pill' : 'operation', context.expanded)
  const heading = details.querySelector('summary')
  const status = { interrupted: t('Interrupted'), failed: t('Failed'), done: t('Done'), pending: t('In progress'), unknown: t('No result') }[outcome]
  const badge = node('span', status, 'operation-status')
  badge.dataset.outcome = outcome
  heading.append(node('span', label, 'row-title'), badge)
  const detail = node('div', undefined, 'operation-detail')
  details.append(detail)
  async function reveal(detail) {
    if (detail.childElementCount) return
    const metadata = [name, eventTime(call || result)]
    const exit = result?.payload?.exit_code
    if (exit != null) metadata.push(t('Exit {code}', { code: exit }))
    detail.append(node('small', metadata.filter(Boolean).join(' · '), 'subtle'))
    const rendered = operationInput(name, input, script || (typeof raw === 'string' ? raw : ''))
    const content = [input.prompt, input.message, input.task].find(item => typeof item === 'string' && item.trim())
    if (rendered) detail.append(rendered)
    else if (content) detail.append(prose(content))
    if (!rendered && !content && Object.keys(input).length) detail.append(codeBlock(JSON.stringify(input, null, 2), 'JSON'))
    else if (Object.keys(input).length) {
      const params = activityDetails('input:' + key, t('Parameters'), 'input-data', context.expanded)
      const showParams = () => {
        if (params.open && params.childElementCount === 1) params.append(codeBlock(JSON.stringify(input, null, 2), 'JSON'))
      }
      params.addEventListener('toggle', showParams)
      showParams()
      detail.append(params)
    }
    if (!result) return
    const view = node('div', t('Loading result…'), 'tool-result')
    detail.append(view)
    try {
      const { output } = await operationResult(context, result)
      view.replaceChildren(embeddedMedia(output) ? node('small', t('Media result'), 'subtle')
        : operationOutput(output, input, task, outcome === 'failed'))
    } catch (error) {
      view.replaceChildren(node('p', error.message, 'error'), button(t('Retry'), () => {
        detail.replaceChildren()
        void reveal(detail)
      }))
    }
  }
  previewOperation(heading, reveal)
  details.addEventListener('toggle', () => { if (details.open) void reveal(detail) })
  if (details.open) void reveal(detail)
  return details
}

function eventTime(event) {
  const time = new Date(event.ts)
  return Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString(selectedLanguage(), { hour: '2-digit', minute: '2-digit' })
}

const operationStates = new WeakMap()
function operationGroup(operations, running, groups, context) {
  const first = operations[0]
  const key = 'group:' + (first.call ? 'call:' + first.call.id : 'result:' + first.result.id)
  for (const op of operations) {
    const call = op.call?.recordedCall
    op.outcome = call?.error ? 'failed' : call?.ended_at ? 'done' : outcomeOf(op.result, running && op.call?.payload?.tool_use_id)
  }
  const row = groups.get(key) || node('li')
  const previous = operationStates.get(row)
  const details = previous?.details || activityDetails(key, undefined, 'operations', context.expanded)
  const list = previous?.list || node('div', undefined, 'operation-list')
  if (!previous) {
    row.dataset.groupKey = key
    details.append(list)
    row.append(details)
  }
  const expanded = context.expanded.has(key)
  if (details.open !== expanded) details.open = expanded
  const signature = operations.map(op => [op.call?.id, op.result?.id, op.outcome].join(':')).join('|')
  if (previous?.signature === signature) {
    if (!expanded && !context.expanded.size && list.childElementCount) list.replaceChildren()
    return row
  }
  operationStates.set(row, { details, list, signature })
  const summary = details.querySelector('summary')
  summary.replaceChildren()
  const tasks = operations.filter(({ call }) => taskTool(call?.tool)).length
  const title = t('{count} operation(s)', { count: operations.length }) + (tasks ? ' · ' + t('{count} task(s)', { count: tasks }) : '')
  summary.append(node('strong', title, 'row-title'))
  for (const [outcome, label] of [['failed', t('Failed')], ['interrupted', t('Interrupted')], ['pending', t('In progress')], ['unknown', t('No result')]]) {
    const count = operations.filter((op) => op.outcome === outcome).length
    if (!count) continue
    const badge = node('span', label + ' · ' + count, 'operation-status')
    badge.dataset.outcome = outcome
    summary.append(badge)
  }
  if (summary.childElementCount === 1) {
    const done = node('span', t('Done'), 'operation-status')
    done.dataset.outcome = 'done'
    summary.append(done)
  }
  const populate = () => {
    if (!details.open) return
    const existing = new Map([...list.children].map(block => [block.dataset.operation, block]))
    const blocks = operations.map(op => {
      const key = [op.call?.id, op.result?.id, op.outcome].join(':')
      const block = existing.get(key) || activityRow(op, context)
      if (!existing.has(key)) block.dataset.operation = key
      return block
    })
    updateRows(list, blocks)
  }
  details.ontoggle = populate
  populate()
  return row
}

// A new result or a reopened session may have a usable copy.
const missingCards = new WeakMap()
const mediaOperations = new WeakMap()
function mediaCard(op, paths, context, missing) {
  const row = node('li', undefined, 'media-card')
  const gallery = node('div', undefined, 'media-gallery')
  const recorded = () => {
    const current = mediaOperations.get(row)
    if (current?.result) return operationResult(context, current.result)
  }
  const onMissing = () => {
    if (gallery.childElementCount) return
    missing.add(row.dataset.mediaAttempt)
    const messages = row.parentElement
    if (!messages) return
    if (messages === $('messages')) {
      if (context.cache === taskResults) renderChat(false)
    } else if (messages === context.messages) {
      const { area } = context
      const follow = followingHistory(area)
      renderConversation(messages, context.events, context)
      if (follow) area.scrollTop = area.scrollHeight
    }
  }
  for (const path of paths) gallery.append(mediaFigure(path, context.id, recorded, onMissing, onTarget))
  mediaOperations.set(row, op)
  row.append(gallery, activityRow(op, { ...context, mediaCaption: true }))
  return row
}

// Reuse unchanged rows so polling cannot cut an arrival short or restart a player.
const messageSources = new WeakMap()
function updateRows(messages, rows) {
  const retained = new Set(rows.filter(row => row.parentElement === messages))
  for (const child of [...messages.children]) if (!retained.has(child)) child.remove()
  let cursor = messages.firstChild
  for (const row of rows) {
    if (row === cursor) cursor = cursor.nextSibling
    else messages.insertBefore(row, cursor)
  }
}

// A cached primary chat can also have been read in a neighboring column.
const readReplies = new Map()
function readKey(machine, id) { return 'deca.read-reply.' + chatKey(machine, id) }

function highlightReply(row) {
  if (!row) return
  const source = messageSources.get(row)
  const key = readKey(source.machine, source.session)
  const seen = readReplies.get(key) ?? (desktop() && stored(key))
  row.classList.toggle('unread-reply', seen !== row.dataset.eventId)
}

$('session-page').addEventListener('click', event => {
  const panel = event.target.closest('.primary-chat, .chat-preview')
  if (panel?.querySelector('.child-chat')) return
  const row = panel?.querySelector('.chat-view:not([hidden]) .message.unread-reply')
  if (!row) return
  const source = messageSources.get(row)
  const key = readKey(source.machine, source.session)
  readReplies.set(key, row.dataset.eventId)
  if (desktop()) stored(key, row.dataset.eventId)
  row.classList.remove('unread-reply')
}, true)

function renderConversation(messages, source, context) {
  observeHistory(messages)
  const missing = missingCards.get(context.cache) || new Set()
  missingCards.set(context.cache, missing)
  const cards = new Map([...messages.querySelectorAll('.media-card')].map(row => [row.dataset.mediaKey, row]))
  const existing = new Map([...messages.querySelectorAll(':scope > .message')].map(row => [row.dataset.eventId, row]))
  const groups = new Map([...messages.querySelectorAll(':scope > [data-group-key]')].map(row => [row.dataset.groupKey, row]))
  const attachments = new Map()
  const finals = new Set()
  const ordered = [...source].filter((e) => !e.agent_id && !e.payload?.sidechain).sort(eventOrder)
  const results = new Map()
  const paired = new Set()
  const calls = new Map()
  for (const event of ordered) {
    const key = event.payload?.tool_use_id
    if (!key) continue
    if (event.kind === 'tool.pre') calls.set(key, event.id)
    if (event.kind === 'tool.post' && calls.has(key)) {
      results.set(calls.get(key), event)
      paired.add(event.id)
      calls.delete(key)
    }
  }
  const lastBoundary = ordered.findLastIndex((event) => ['turn.user', 'turn.end'].includes(event.kind))
  let assistant = null
  let reply = null
  const rows = []
  let operations = []
  let running = false
  let sentFiles = new Set()
  const localMedia = context.machine === 'local' && connection.mode !== 'phone'
  function flush() {
    if (!operations.length) return
    rows.push(operationGroup(operations, running, groups, context))
    operations = []
  }
  for (const [index, event] of ordered.entries()) {
    if (event.kind === 'tool.pre') {
      running = index > lastBoundary && sessionHealth(context.session) === 'working'
      const result = results.get(event.id)
      const outcome = outcomeOf(result, running)
      if (localMedia && outcome === 'done') {
        for (const path of sentMediaPaths(event)) sentFiles.add(path)
      }
      const paths = localMedia ? mediaPaths(event) : []
      const name = event.tool || event.payload?.tool_name || ''
      if (!paths.length && result && /(?:^|[_.])(?:view_image|image_gen|generate_image|screenshot|take_screenshot)$/i.test(name)) paths.push(null)
      if (paths.length && outcome !== 'failed' && outcome !== 'interrupted') {
        const key = JSON.stringify([event.id, paths])
        const attempt = JSON.stringify([key, result?.id])
        if (missing.has(attempt)) {
          operations.push({ call: event, result })
          continue
        }
        flush()
        const op = { call: event, result, outcome }
        const card = cards.get(key) || mediaCard(op, paths, context, missing)
        const previous = mediaOperations.get(card)
        if (previous.result?.id !== result?.id || previous.outcome !== outcome) {
          card.lastElementChild.replaceWith(activityRow(op, { ...context, mediaCaption: true }))
          mediaOperations.set(card, op)
        }
        if (!cards.has(key)) card.dataset.mediaKey = key
        if (card.dataset.mediaAttempt !== attempt) card.dataset.mediaAttempt = attempt
        rows.push(card)
      } else operations.push({ call: event, result })
      continue
    }
    if (event.kind === 'tool.post' && !paired.has(event.id)) {
      operations.push({ result: event })
      continue
    }
    const end = event.kind === 'turn.end'
    if (end) flush()
    const final = end && !event.payload?.interrupted && event.payload?.last_assistant_message
    const text = typeof final === 'string' ? final.trim() : conversationText(event)
    if (end && assistant && !event.payload?.interrupted && (!text || assistant.text === text)) {
      reply = assistant.row
      finals.add(reply)
      if (localMedia) attachments.set(reply, [...attachments.get(reply), ...sentFiles])
      assistant = null
      continue
    }
    if (event.kind === 'turn.user') sentFiles = new Set()
    if (end || event.kind === 'turn.user') assistant = null
    if (!text) continue
    flush()
    const speaker = context.worker ? t('Subagent') : context.session.agent ? agentName(context.session) : t('Agent')
    const prior = existing.get(String(event.id))
    let sourceRow = messageSources.get(prior)
    const user = event.kind === 'turn.user'
    let row = prior
    if (!sourceRow || sourceRow.speaker !== speaker || sourceRow.ts !== event.ts ||
        sourceRow.kind !== event.kind || sourceRow.machine !== context.machine || sourceRow.session !== context.id ||
        (user && sourceRow.text !== text)) {
      row = conversationRow(text, user, speaker)
      if (user && context.worker) row.firstChild.textContent = t('Assigned task')
      sourceRow = { text, speaker, ts: event.ts, kind: event.kind, machine: context.machine, session: context.id }
      messageSources.set(row, sourceRow)
      row.dataset.eventId = event.id
      const stamp = node('time', eventTime(event))
      stamp.title = event.ts
      row.firstChild.append(stamp)
    } else if (sourceRow.text !== text) {
      row.querySelector(':scope > .prose').replaceWith(prose(text))
      sourceRow.text = text
      delete sourceRow.paths
    }
    if (event.kind === 'turn.assistant') assistant = { text: text.trim(), row }
    if (localMedia && !user) {
      sourceRow.paths ??= replyMediaPaths(text)
      attachments.set(row, end ? [...sourceRow.paths, ...sentFiles] : sourceRow.paths)
    }
    if (end) {
      reply = row
      finals.add(row)
    }
    rows.push(row)
  }
  flush()
  if (assistant && ['idle', 'done', 'ended', 'waiting-on-you'].includes(sessionHealth(context.session))) {
    reply = assistant.row
    if (localMedia) attachments.set(reply, [...attachments.get(reply), ...sentFiles])
  }
  for (const [row, paths] of attachments) replyMedia(row, paths, context)
  for (const row of finals) {
    if (row.classList.contains('final-answer')) continue
    row.classList.add('final-answer')
    row.firstChild.append(node('span', t('Final answer'), 'final-label'))
  }
  for (const row of messages.querySelectorAll('.final-answer')) {
    if (finals.has(row)) continue
    row.classList.remove('final-answer')
    row.querySelector('.final-label')?.remove()
  }
  const unread = messages.querySelector('.unread-reply')
  if (unread && unread !== reply) unread.classList.remove('unread-reply')
  if (!context.worker) highlightReply(reply)
  updateRows(messages, rows)
  if (!context.worker) redrawLine(context.machine, context.id)
}

function renderChat(earlier) {
  const history = $('history')
  const previous = history.scrollHeight
  const atBottom = followingHistory(history)
  const previousTop = history.scrollTop
  renderConversation($('messages'), events.values(), {
    machine: activeMachine, id: active.session_id, session: active, expanded: expandedActivity, cache: taskResults,
  })
  if (hoverAnchor && !hoverAnchor.isConnected) {
    const key = hoverAnchor.parentElement.dataset.operation
    const replacement = [...$('messages').querySelectorAll('[data-operation]')].find(row => row.dataset.operation === key)
    if (replacement && !operationHover.hidden) hoverAnchor = replacement.querySelector('summary')
    else dismissOperation()
  }
  $('older').hidden = !moreEvents
  $('fold-operations').disabled = !$('messages').querySelector('.operations[open]')
  if (earlier) history.scrollTop = previousTop + history.scrollHeight - previous
  else history.scrollTop = atBottom ? history.scrollHeight : previousTop
  updateJump()
}

function updateJump() {
  const history = $('history')
  $('jump-latest').hidden = history.scrollHeight - history.scrollTop - history.clientHeight < 100
}
$('history').onscroll = updateJump
$('jump-latest').onclick = () => {
  const history = $('history')
  if (motionEnabled() && history.scrollTo && history.scrollHeight - history.scrollTop <= history.clientHeight * 3) {
    history.scrollTo({ top: history.scrollHeight, behavior: 'smooth' })
  } else history.scrollTop = history.scrollHeight
}
$('messages').addEventListener('toggle', () => {
  $('fold-operations').disabled = !$('messages').querySelector('.operations[open]')
  updateJump()
}, true)
$('fold-operations').onclick = () => {
  expandedActivity.clear()
  expandedActivity.persist?.()
  renderChat(false)
}
$('older').onclick = () => refreshChat(true)
$('restore-session').onclick = async () => {
  const control = $('restore-session')
  const previous = active
  if (!previous || control.disabled || activeMachine !== 'local') return
  control.disabled = true
  try {
    const result = await onTarget('local', 'sessions/' + encode(previous.session_id) + '/restore', 'POST')
    if (active?.session_id !== previous.session_id || target !== 'local') return
    if (!result?.session_id) throw new Error(t('This session could not be restored after interruption.'))
    const topic = managerTopic(previous)
    let bindingError
    if (topic && result.session_id !== previous.session_id) {
      try {
        await onTarget('local', 'nexus', 'POST', { chat: topic.chat, thread: topic.thread, session: result.session_id })
      } catch (error) {
        bindingError = error
      }
    }
    await refreshSessions()
    if (active?.session_id !== previous.session_id || target !== 'local') return
    selectSession(sessions.find((session) => session.session_id === result.session_id) ||
      { ...previous, session_id: result.session_id, status: 'active', detached: false })
    if (bindingError) $('chat-status').textContent = t('Session restored. Nexus link failed: {error}', { error: bindingError.message })
  } catch (error) {
    if (active?.session_id === previous.session_id && target === 'local') $('chat-status').textContent = error.message
  } finally {
    control.disabled = false
  }
}
function composerFor(machine, id) {
  if (activeMachine === machine && active?.session_id === id) {
    return { input: $('chat-input'), send: $('chat-form').querySelector('.primary'), feedback: $('chat-status') }
  }
  return [...sideChats.values()].find(view => view.tab.machine === machine && view.tab.session === id)
}

if (window.__CAPROCK_NATIVE__) {
  voiceButton($('chat-form'), () => desktop() && active && canUseTerminal(active, activeMachine) &&
    { machine: activeMachine, id: active.session_id }, sendVoice)
  window.addEventListener('pagehide', cancelVoice)
}
function sendVoice({ machine, id }, text, audio, draft) {
  return sendChat(machine, id, text, { audio, draft })
}
async function queueAudio(id, audio) {
  const name = crypto.randomUUID().replaceAll('-', '')
  const response = await fetch('/api/voice/' + encode(id) + '/' + name, {
    method: 'POST', headers: { 'X-Caprock-Rust': '1' }, body: audio, signal: AbortSignal.timeout(72000),
  })
  const data = await response.json()
  if (!response.ok) throw Error(t(data.error || 'Message was not sent.'))
  return data
}
async function sendChat(machine, id, text, voice) {
  const key = chatKey(machine, id)
  const source = composerFor(machine, id)
  if (!source || !allowWork(machine) || sending.has(key) || (!voice?.audio && !text.trim())) return false
  if (voice?.audio && (machine !== 'local' || !desktop())) return false
  const tracker = deliveryTracker(machine, id, text, Boolean(voice?.audio))
  sending.add(key)
  source.send.disabled = true
  try {
    const result = voice?.audio ? await queueAudio(id, voice.audio)
      : await onTarget(machine, 'sessions/' + encode(id) + '/message', 'POST', { text })
    tracker.accepted(Boolean(result?.queued))
    const consumed = voice ? voice.draft : text
    if (drafts.get(key) === consumed) drafts.delete(key)
    const current = composerFor(machine, id)
    if (!current) return
    if (current.input.value === consumed) current.input.value = ''
    current.feedback.textContent = ''
    if (current.panel) void refreshPane(current)
    else refreshChat()
    return true
  } catch (error) {
    tracker.clear()
    const current = composerFor(machine, id)
    if (current) current.feedback.textContent = error.message
  } finally {
    sending.delete(key)
    const current = composerFor(machine, id)
    if (current) current.send.disabled = current.input.disabled
  }
}

$('chat-form').onsubmit = event => {
  event.preventDefault()
  if (canUseTerminal(active, activeMachine)) return sendChat(activeMachine, active.session_id, $('chat-input').value)
}

$('post-nexus').onclick = async () => {
  const topic = managerTopic(active)
  const input = $('chat-input')
  const control = $('post-nexus')
  const text = input.value.trim()
  const machine = activeMachine
  if (!topic || !text || control.disabled || input.readOnly) return
  if (!confirm(t('Publish this message in the Telegram topic {name}?', { name: topic.name }))) return
  control.disabled = true
  try {
    await onTarget(machine, 'nexus/message', 'POST', { session: topic.session, text })
    const key = JSON.stringify([machine, topic.session])
    if (drafts.get(key)?.trim() === text) drafts.delete(key)
    if (active?.session_id !== topic.session || activeMachine !== machine) return
    if (input.value.trim() === text) input.value = ''
    $('chat-status').textContent = t('Posted in {name}', { name: topic.name })
  } catch (error) {
    if (active?.session_id === topic.session && activeMachine === machine) $('chat-status').textContent = error.message
  } finally {
    control.disabled = false
  }
}

const sizeKey = 'deca.terminal.size'
const sizes = [11, 12, 13, 14, 15, 16, 18, 20, 22, 24]
function disposeTerminal(tab) {
  const pane = terminals.get(tab)
  if (!pane) return
  terminals.delete(tab)
  pane.client?.dispose()
  pane.root.remove()
}

function syncSideTerminal(view) {
  const writable = !view.input.disabled
  if (!writable && view.tab.terminal) deck.setTerminal(view.tab, false)
  displayTerminal(view.tab, view.body, writable)
}

function displayTerminal(tab, body, writable) {
  const visible = Boolean(tab?.terminal && writable)
  body.hidden = visible
  placeRoster(body.parentElement.querySelector(".session-head"))
  let pane = terminals.get(tab)
  if (!writable) return disposeTerminal(tab)
  if (!visible) {
    if (pane && !pane.root.hidden) {
      if (!pane.client) return disposeTerminal(tab)
      pane.root.hidden = true
      pane.client.pause()
    }
    return
  }
  if (pane) {
    if (pane.root.parentNode !== body.parentNode) body.parentNode.append(pane.root)
    if (pane.root.hidden) {
      pane.root.hidden = false
      pane.client.resume()
    }
    return
  }
  const root = termTemplate.cloneNode(true)
  const size = root.querySelector('select')
  const retry = root.querySelector('button')
  const status = root.querySelector('[role=status]')
  root.removeAttribute('id')
  for (const el of root.querySelectorAll('[id]')) el.removeAttribute('id')
  const saved = Number(stored(sizeKey))
  fill(size, sizes.map(n => [String(n), n + ' px']), String(sizes.includes(saved) ? saved : 14))
  pane = { root, size, retry, status }
  terminals.set(tab, pane)
  size.onchange = () => {
    stored(sizeKey, size.value)
    for (const other of terminals.values()) {
      other.size.value = size.value
      other.client?.setSize(Number(size.value))
    }
  }
  retry.onclick = () => connectTerminal(tab, pane)
  root.hidden = false
  body.parentNode.append(root)
  slideIn(root, 22, 0, 'tabs')
  void connectTerminal(tab, pane)
}

async function connectTerminal(tab, pane) {
  const { machine, session } = tab
  const { status, retry, root, size } = pane
  if (terminals.get(tab) !== pane || root.hidden || !allowWork(machine)) return
  const ticket = pane.ticket = Symbol()
  const valid = () => terminals.get(tab) === pane && pane.ticket === ticket
  pane.client?.dispose()
  pane.client = null
  status.textContent = t('Checking terminal…')
  retry.hidden = true
  try {
    await onTarget(machine, 'sessions/' + encode(session) + '/terminal')
    if (!valid() || !allowWork(machine)) return
    pane.client = openTerminal({
      fontSize: Number(size.value), element: root.querySelector('.terminal'), machine, session,
      token: connection.mode === 'phone' ? token : null,
      status(text, failed = false) {
        if (!valid()) return
        status.textContent = translatedError(text)
        retry.hidden = !failed
        if (failed && connection.mode === 'phone') refreshRole()
      },
    })
  } catch (error) {
    if (valid()) {
      status.textContent = error.message
      retry.hidden = false
    }
  }
}

let manageGeneration = 0
function manage(title, builder) {
  const generation = ++manageGeneration
  $('manage-page').scrollTop = 0
  show('manage')
  const selected = [[$('projects-page'), t('Projects')], [$('settings-page'), t('Settings')], [$('computers-page'), t('Computers')]]
  for (const [tab, name] of selected) if (title === name) {
    tab.setAttribute('aria-current', 'page')
    saveScreen(tab.id)
  }
  $('manage-title').textContent = title
  const content = $('manage-content')
  content.replaceChildren(node('p', t('Loading…'), 'subtle'))
  const machine = target
  builder(machine).then((children) => {
    if (generation === manageGeneration && page === 'manage' && $('manage-title').textContent === title && target === machine) {
      content.replaceChildren(...children)
      const menu = content.querySelector('.settings-menu')
      if (menu) stagger(menu, -20, 0, 'navigation')
      stagger(content.querySelector('.settings-shell > .panel:not([hidden])') || content, 0, 14)
    }
  }).catch((error) => {
    if (generation === manageGeneration && page === 'manage' && $('manage-title').textContent === title && target === machine) {
      content.replaceChildren(node('p', error.message, 'error'))
    }
  })
}

function manageForm(title, fields, label, action) {
  const form = node('form', undefined, 'panel')
  form.append(node('h2', title), ...fields, node('button', label, 'primary'), node('p', '', 'error'))
  attachForm(form, action)
  return form
}

function manageItem(name, details, save, remove, removeLabel) {
  const form = node('form', undefined, 'panel')
  const edit = input('name', name)
  edit.required = true
  const editBar = node('div', undefined, 'inline')
  const saveButton = node('button', t('Save'))
  const error = node('p', '', 'error')
  if (save) {
    edit.setAttribute('aria-label', t('Name'))
    editBar.append(edit, saveButton)
    editBar.append(button(removeLabel, async () => {
      if (!confirm(removeLabel + ' “' + name + '”?')) return
      try { await remove() } catch (failure) { error.textContent = failure.message }
    }))
    attachForm(form, save)
  } else editBar.append(node('strong', name))
  form.append(editBar, node('small', details), error)
  return form
}

function projectsPage(filter = '') {
  manage(t('Projects'), async (machine) => {
    const [{ projects: items = [] }, teamList] = await Promise.all([
      onTarget(machine, 'projects'),
      connection.mode === 'phone' ? null : onTarget(machine, 'project-teams').catch(() => null),
    ])
    if (machine !== target) return []
    projects = items
    drawSessions()
    const editable = allowWork(machine)
    const tools = node('div', undefined, 'project-tools')
    const query = input('filter', filter)
    query.type = 'search'
    query.placeholder = t('Search projects and sessions')
    query.setAttribute('aria-label', query.placeholder)
    tools.append(query)
    const editor = node('div', undefined, 'project-editor')
    editor.hidden = true
    function addAction(title, fields, endpoint) {
      const form = manageForm(title, fields, title, async (data) => {
        await onTarget(machine, endpoint, 'POST', data)
        if (target === machine && editor.isConnected) projectsPage()
      })
      const control = button(title, () => {
        if (form.isConnected) { editor.replaceChildren(); editor.hidden = true; return }
        editor.replaceChildren(form)
        editor.hidden = false
        form.querySelector('input').focus()
      })
      tools.append(control)
    }
    if (editable) {
      tools.append(button(t('Add project'), () => projectDialog(machine), 'primary'))
      if (teamList) {
        const code = input('code'), name = input('name')
        code.required = name.required = true
        code.maxLength = 16
        name.maxLength = 80
        addAction(t('Create team'), [field(t('Team name'), name), field(t('Team code'), code)], 'project-teams')
      }
    }
    const groups = workspaceProjects()
    const owners = projectOwners(groups)
    for (const session of sessions) {
      if (session.status !== 'ended' && !session.detached) ownerOf(session, owners)?.sessions.push(session)
    }
    const sections = new Map()
    const hiddenIds = new Set(projectLayout().hidden)
    const cards = []
    const refresh = () => { if (machine === target && query.isConnected) projectsPage(query.value) }
    for (const { project, sessions: open } of groups.toSorted((a, b) => Number(!!b.project.pinned) - Number(!!a.project.pinned))) {
      const key = project.team_code || ''
      if (!sections.has(key)) {
        const section = node('section', undefined, 'project-section')
        section.append(node('h2', project.team_name || key || t('No team')))
        sections.set(key, section)
      }
      const row = node('article', undefined, 'project-card')
      const head = node('div', undefined, 'project-head')
      const info = node('div', undefined, 'project-info')
      const title = node('strong', project.name, 'row-title')
      title.title = project.name
      info.append(title, node('small', project.root))
      head.append(glyph('folder'), info)
      const error = node('p', '', 'error')
      const location = 'projects/' + encode(project.id)
      if (editable) {
        const pin = button(project.pinned ? '★' : '☆', async () => {
          pin.disabled = true
          try { await onTarget(machine, location, 'PATCH', { pinned: !project.pinned }); refresh() }
          catch (failure) { error.textContent = failure.message; pin.disabled = false }
        }, 'pin-project')
        pin.title = project.pinned ? t('Unpin') : t('Pin')
        pin.setAttribute('aria-label', pin.title)
        pin.setAttribute('aria-pressed', String(!!project.pinned))
        const create = button('', () => launch(project), 'project-create')
        create.append(glyph('plus'))
        create.title = t('New agent')
        create.setAttribute('aria-label', create.title)
        const edit = manageItem(project.name, project.root, async (data) => {
          await onTarget(machine, location, 'PATCH', data)
          refresh()
        }, async () => {
          await onTarget(machine, location, 'DELETE', {})
          refresh()
        }, t('Unlist'))
        edit.querySelector('small').remove()
        edit.hidden = true
        if (teamList) {
          const team = node('select')
          team.name = 'team_code'
          fill(team, [['', t('No team')], ...(teamList.teams || []).map(({ code, name }) => [code, name])], key)
          edit.prepend(field(t('Team'), team))
        }
        const change = button(t('Edit'), () => {
          edit.hidden = !edit.hidden
          change.setAttribute('aria-expanded', String(!edit.hidden))
          if (!edit.hidden) edit.querySelector('input').focus()
        })
        change.setAttribute('aria-expanded', 'false')
        head.append(pin, create, change)
        row.append(edit)
      }
      if (hiddenIds.has(project.id)) {
        const unhide = button(t('Show in sidebar'), () => { setProjectHidden(project.id, false); unhide.remove() })
        row.append(unhide)
      }
      row.prepend(head, error)
      const shortcuts = node('div', undefined, 'project-chats')
      for (const session of open) {
        const link = button(sessionTitle(session), () => selectSession(session), 'session-pill row-title')
        link.dataset.health = sessionHealth(session)
        link.title = sessionTitle(session) + ' · ' + healthLabel(link.dataset.health)
        shortcuts.append(link)
      }
      if (open.length) row.append(shortcuts)
      const keywords = [project.name, project.root, project.team_name, key, ...open.map(sessionTitle)]
      cards.push({ row, keywords: keywords.join(' ').toLocaleLowerCase() })
      sections.get(key).append(row)
    }
    const empty = node('p', t(items.length ? 'No matches' : 'No projects on this computer.'), 'subtle')
    query.oninput = () => {
      const term = query.value.trim().toLocaleLowerCase()
      for (const { row, keywords } of cards) row.hidden = !keywords.includes(term)
      for (const section of sections.values()) section.hidden = !section.querySelector('article:not([hidden])')
      empty.hidden = cards.some(({ row }) => !row.hidden)
    }
    query.oninput()
    return [tools, editor, ...sections.values(), empty]
  })
}

function computersPage() {
  manage(t('Computers'), async () => {
    await refreshMachines()
    const link = input('link')
    link.required = true
    const form = manageForm(t('Link a computer'), [field(t('Pairing link from the other computer'), link)], t('Link computer'), async (data) => {
      await api('machines', 'POST', data)
      computersPage()
    })
    return [form, ...machines.map((item) => {
      const resource = 'machines/' + encode(item.id)
      const card = manageItem(item.name, machineDetails(item), async (data) => {
        await api(resource, 'PATCH', data)
        computersPage()
      }, async () => {
        await api(resource, 'DELETE', {})
        computersPage()
      }, t('Forget'))
      card.querySelector('small').dataset.machine = item.id
      return card
    })]
  })
}

function machineDetails(item) {
  const live = machineState(item)
  return [daemonOnline ? machineStatus(live.status) : t('Unavailable'), item.role, daemonOnline && live.error].filter(Boolean).join(' · ')
}

function drawMachineDetails() {
  for (const detail of document.querySelectorAll('#manage-content [data-machine]')) {
    const item = machines.find((machine) => machine.id === detail.dataset.machine)
    if (item) detail.textContent = machineDetails(item)
  }
}

function startupOption(desktop) {
  const panel = node('div', undefined, 'startup-option')
  const endpoint = desktop ? 'desktop-startup' : 'autostart'
  const toggle = input(desktop ? 'desktop_autostart' : 'daemon_autostart')
  toggle.type = 'checkbox'
  toggle.disabled = true
  const result = node('p', t('Checking autostart…'), 'surface-status')
  result.setAttribute('role', 'status')
  panel.append(checkLabel(t(desktop ? 'Open DECA at Windows sign-in' : 'Start the daemon at sign-in'), toggle), result)
  const apply = (state) => {
    toggle.checked = state.enabled
    toggle.disabled = !state.available
    result.textContent = state.available ? '' : t('Autostart is unavailable for this daemon connection.')
  }
  api(endpoint).then(apply).catch((error) => { result.textContent = error.message })
  toggle.onchange = async () => {
    const enabled = toggle.checked
    toggle.disabled = true
    result.textContent = t('Saving…')
    try {
      apply(await api(endpoint, 'PUT', { enabled }))
      result.textContent = t('Saved.')
    } catch (error) {
      try { apply(await api(endpoint)) } catch { toggle.checked = !enabled; toggle.disabled = false }
      result.textContent = error.message
    }
  }
  return panel
}

function settingsSections(panels) {
  const shell = node('div', undefined, 'settings-shell')
  const menu = node('div', undefined, 'settings-menu')
  menu.setAttribute('role', 'group')
  menu.setAttribute('aria-label', t('Settings'))
  const buttons = panels.map((panel, index) => {
    panel.id = 'setting-' + index
    const control = button(panel.querySelector('h2').textContent, () => {
      panels.forEach((item, i) => {
        item.hidden = index !== i
        buttons[i].setAttribute('aria-pressed', String(i === index))
      })
      stored('deca.settings.' + connection.mode, String(index))
      panel.onSelected?.()
      if (panel.isConnected) stagger(panel, 14, 0)
    })
    control.setAttribute('aria-controls', panel.id)
    return control
  })
  menu.append(...buttons)
  shell.append(menu, ...panels)
  const selected = Number(stored('deca.settings.' + connection.mode))
  const initial = buttons[selected] || buttons[0]
  initial.click()
  return [shell]
}

function signIns(data) {
  return (data?.accounts || []).filter((item) =>
    ['claude', 'codex'].includes(item.agent) && /^[a-z0-9]{1,32}$/.test(item.id || '') &&
    !['kimi', 'deepseek', 'openrouter'].includes(item.id))
}

function accountLabel(item) {
  return [item.label || t('Default account'), item.account, item.preferred && t('Default'),
    !item.signed_in && t('Sign-in required')].filter(Boolean).join(' · ')
}

window.addEventListener('deca-login-unavailable', () => {
  const error = document.querySelector('.subscriptions .error')
  if (error) error.textContent = t('Could not open the terminal. Copy the sign-in command below.')
})

function accountNameKey(machine, agent, id) {
  return 'deca.account.names.' + JSON.stringify([machine, agent, id])
}

function accountNames(machine, agent, id) {
  try { return JSON.parse(stored(accountNameKey(machine, agent, id))) || {} } catch { return {} }
}

function accountEditor(item, refresh, error) {
  const editor = node('form', undefined, 'account-editor')
  const key = accountNameKey('local', item.agent, item.id)
  const names = accountNames('local', item.agent, item.id)
  const name = input('display-name', names.name || '')
  name.maxLength = 48
  name.placeholder = item.label || t('Default account')
  const short = input('abbreviation', names.short || '')
  short.maxLength = 8
  const hint = () => {
    const label = name.value.trim() || item.label || ''
    short.placeholder = item.id === 'default' && (!label || /^own sign-in$/i.test(label)) ? t('Personal short')
      : Array.from(label.split('@')[0].replace(/^(?:codex|claude)[\s_-]+/i, '')).slice(0, 6).join('')
  }
  name.oninput = hint
  hint()
  const save = node('button', t('Save'), 'primary')
  save.type = 'submit'
  function apply() {
    const value = JSON.stringify({ name: name.value.trim(), short: short.value.trim() })
    if (stored(key, value) !== value) {
      error.textContent = t('Could not save names')
      return
    }
    error.textContent = ''
    hint()
    refresh()
    deck.refreshIcons()
  }
  editor.onsubmit = event => { event.preventDefault(); apply() }
  editor.append(field(t('Subscription name'), name), field(t('Tab abbreviation'), short), save,
    button(t('Reset'), () => { name.value = short.value = ''; apply() }))
  return editor
}

function subscriptionPanel() {
  const panel = node('section', undefined, 'panel subscriptions')
  const list = node('div', undefined, 'subscription-list')
  const error = node('p', '', 'error')
  error.setAttribute('role', 'alert')
  const agent = node('select')
  agent.name = 'agent'
  fill(agent, [['codex', 'Codex'], ['claude', 'Claude Code']])
  const label = input('label')
  label.placeholder = t('Subscription name')
  label.required = true
  const form = node('form', undefined, 'subscription-add')
  const add = node('button', t('Add subscription'), 'primary')
  form.append(field(t('Agent'), agent), field(t('Subscription name'), label), add)
  const refresh = button(t('Refresh'), () => update())
  const header = node('div', undefined, 'panel-row')
  header.append(node('h2', t('Subscriptions')), refresh)
  panel.append(header, node('p', t('On this computer. The default applies only to new sessions.'), 'subtle'), error, list, form)

  function login(item) {
    const box = node('details', undefined, 'subscription-login')
    const command = node('textarea')
    command.readOnly = true
    command.value = item.login_command
    command.setAttribute('aria-label', t('Sign-in command'))
    const copy = button(t('Copy command'), async () => {
      try {
        await navigator.clipboard.writeText(command.value)
        copy.textContent = t('Copied')
      } catch {
        command.select()
        copy.textContent = t('Copy the selected text')
      }
    })
    box.append(node('summary', t(item.signed_in ? 'Sign in again' : 'Sign in')))
    if (window.__CAPROCK_NATIVE__ && window.ipc?.postMessage) {
      box.append(button(t('Open sign-in'), () => {
        error.textContent = ''
        window.ipc.postMessage('sign-in:' + item.agent + ':' + item.id)
      }, 'primary open-login'), node('p', t('Press Enter in the terminal and finish sign-in. Then click Refresh.'), 'subtle'))
    }
    box.append(
      node('p', t('Run this command in a new terminal on this computer, complete sign-in, then click Refresh. On Windows use PowerShell.'), 'subtle'),
      command, copy)
    return box
  }

  async function update(change) {
    if (refresh.disabled) return
    refresh.disabled = add.disabled = true
    error.textContent = ''
    try {
      const created = await change?.()
      accountCache.delete('local')
      const items = signIns(await onTarget('local', 'sign-ins'))
      if (target === 'local') drawAccounts(items)
      const rows = items.map((item) => {
        const row = node('section', undefined, 'subscription-row')
        const top = node('div', undefined, 'panel-row')
        top.append(node('strong', item.agent === 'codex' ? 'Codex' : 'Claude Code'),
          node('span', t(item.signed_in ? 'Signed in' : 'Sign-in required'), 'session-pill'))
        top.lastChild.dataset.health = item.signed_in ? 'done' : 'waiting-on-you'
        const description = node('div')
        const describe = () => {
          description.textContent = [accountNames('local', item.agent, item.id).name || item.label || t('Default account'),
            item.account, item.preferred && t('Default')].filter(Boolean).join(' · ')
        }
        describe()
        row.append(top, description, accountEditor(item, () => {
          describe()
          if (target === 'local') drawAccounts(items)
        }, error))
        if (item.signed_in && !item.preferred) {
          row.append(button(t('Make default'), () => update(async () => {
            await onTarget('local', 'sign-ins/' + encode(item.id), 'PATCH', { agent: item.agent })
          }), 'prefer-account'))
        }
        if (item.login_command) {
          const box = login(item)
          box.open = created?.id === item.id
          row.append(box)
        }
        return row
      })
      list.replaceChildren(...rows)
    } catch (failure) {
      error.textContent = failure.message
    } finally { refresh.disabled = add.disabled = false }
  }
  form.onsubmit = (event) => {
    event.preventDefault()
    if (!label.value.trim()) { label.focus(); return }
    update(async () => {
      const created = await onTarget('local', 'sign-ins', 'POST', { agent: agent.value, label: label.value.trim() })
      label.value = ''
      return created
    })
  }
  panel.onSelected = () => update()
  return panel
}

function settingsPage() {
  manage(t('Settings'), async () => {
    const languages = node('select')
    fill(languages, [['ru', t('Russian')], ['en', 'English']], selectedLanguage())
    languages.onchange = () => { stored(languageKey, languages.value); location.reload() }
    const appearance = node('section', undefined, 'panel')
    appearance.append(node('h2', t('Appearance')), themePicker(true), field(t('Language'), languages), motionControl())
    if (root.dataset.native) {
      const customize = button(t('Window appearance'), () => $('window-appearance').showPopover(), 'customize')
      appearance.append(customize)
    }
    appearance.append(paletteControls())
    syncPalette(appearance)
    if (connection.mode === 'phone') {
      const unlink = button(t('Forget phone on this browser'), () => {
        token = null
        stored(phoneToken, '')
        connect()
      })
      const phone = node('section', undefined, 'panel')
      const role = {viewer:'Viewer',controller:'Controller',owner:'Owner'}[connection.role] || 'Unknown'
      phone.append(node('h2', t('Phone')), node('p', t(role)), unlink)
      return settingsSections([appearance, phone])
    }
    settings = await api('settings')
    const folder = input('default_folder', settings.default_folder || '')
    const mode = node('select')
    mode.name = 'spawn_permission_mode'
    const selected = settings.spawn_permission_mode || ''
    const modes = permissions('claude')
    if (selected && !modes.some(([value]) => value === selected)) modes.push([selected, selected])
    fill(mode, modes, selected)
    const updates = input('update_checks')
    updates.type = 'checkbox'
    updates.checked = settings.update_checks === true
    const memory = input('memory')
    memory.type = 'checkbox'
    memory.checked = settings.memory === true
    const general = manageForm(t('General'), [field(t('Default working folder'), folder), field(t('Default permissions'), mode),
      checkLabel(t('Check for updates'), updates), checkLabel(t('Memory between sessions'), memory)], t('Save settings'), async (data) => {
      settings = await api('settings', 'PUT', { ...data, update_checks: updates.checked, memory: memory.checked })
      feedback.textContent = t('Saved.')
    })
    const feedback = node('p', '', 'subtle')
    feedback.setAttribute('role', 'status')
    general.append(feedback)
    const startup = node('section', undefined, 'panel')
    startup.append(node('h2', t('Startup')))
    if (document.documentElement.dataset.native === 'windows') startup.append(startupOption(true))
    startup.append(startupOption(false))
    return settingsSections([general, appearance, startup, ...connectionPanels({ api, node, button, field, fill, input, checkLabel, attachForm }), subscriptionPanel(), ...(desktop() ? [shortcutPanel()] : [])])
  })
}

function checkLabel(text, control) {
  const label = node('label', undefined, 'check')
  label.append(control, text)
  return label
}

$('projects-page').onclick = () => projectsPage()
$('computers-page').onclick = computersPage
$('settings-page').onclick = settingsPage
connect()
setInterval(() => {
  if (!document.hidden && connection.role && connection.role !== 'unpaired') {
    refreshChat()
    refreshSideChat()
    if (page === 'session' && active) {
      for (const child of workerChats.values()) if (child.root.isConnected) void refreshWorker(child)
      const visible = new Set([activeMachine])
      for (const view of sideChats.values()) visible.add(view.machine)
      for (const machine of visible) void pollActivity(machine)
    }
  }
}, 2500)
setInterval(() => {
  if (!document.hidden && connection.role && connection.role !== 'unpaired') {
    refreshSessions()
    refreshRole()
    refreshOverview()
  }
}, 15000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && connection.role && connection.role !== 'unpaired') {
    refreshSessions()
    refreshChat()
    refreshRole()
    refreshOverview()
  }
})
