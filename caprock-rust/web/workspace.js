import { clickUpDestination, clickUpWidget, setClickUpDestination } from './clickup.js'
import { firstRun, openGuide, pluginEnabled, pluginSettings } from './plugins.js'
import { hotkeys } from './hotkeys.js'
import { cancelVoice, revealText, voiceButton, voicePlayer } from './voice.js'
import { openTerminal } from './terminal.js'
import { activityText, languageKey, selectedLanguage, localizeStatic, t, translatedError } from './i18n.js'
import { connectionPanels } from './workspace-settings.js'
import { chatDeck } from './chat-deck.js'
import { followingHistory, mediaPaths, mediaFigure, linkMedia, embeddedMedia, replyMediaPaths, sentMediaPaths } from './operation-media.js'
import { documentCard, documentPath, codeBlock, prose, operationInput, operationOutput, showFileCopied } from './prose.js'

localizeStatic()
const detachedGroup = window.__CAPROCK_NATIVE__ && /^#detached=([a-z0-9_-]{1,128})$/i.exec(location.hash)?.[1] || ''
if (detachedGroup) document.documentElement.dataset.detached = 'true'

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
let projectSnapshot
let projectTeams
function readProjectTeams(machine) {
  if (connection.mode === 'phone') return null
  if (projectTeams?.machine !== machine) {
    const request = onTarget(machine, 'project-teams').catch(() => {
      if (projectTeams?.request === request) projectTeams = null
      return null
    })
    projectTeams = {machine, request}
  }
  return projectTeams.request
}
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

async function api(path, method = 'GET', body, signal) {
  const timeout = AbortSignal.timeout(path === 'telegram-tree' || path === 'plugins' ? 300000 : 72000)
  const headers = { 'X-Caprock-Rust': '1' }
  if (token) headers['X-Caprock-Device'] = token
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch('/api/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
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

function onTarget(machine, operation, method, body, signal) {
  return api('target/' + encode(machine) + '/' + operation, method, body, signal)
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
  const toggle = $('window-animation')
  if (toggle) toggle.checked = motionEnabled()
}
syncMotion()
reducedMotion.addEventListener('change', syncMotion)

function motionControl(quick = false) {
  const mode = node(quick ? 'input' : 'select')
  if (quick) {
    mode.type = 'checkbox'
    mode.id = 'window-animation'
    mode.checked = motionEnabled()
  } else {
    mode.dataset.motionMode = ''
    fill(mode, [['on', t('On')], ['system', t('Follow system')], ['off', t('Off')]], motionMode)
  }
  mode.onchange = () => {
    motionMode = quick ? (mode.checked ? 'on' : 'off') : mode.value
    stored(motionKey, motionMode)
    syncMotion()
  }
  const label = field(t('Animations'), mode)
  label.className = 'motion-control'
  const speed = node('select')
  speed.dataset.motionPace = ''
  speed.disabled = !motionEnabled()
  fill(speed, [['brisk', t('Brisk')], ['smooth', t('Smooth')], ['relaxed', t('Relaxed')]], pace)
  speed.onchange = () => {
    pace = speed.value
    stored(paceKey, pace)
    syncMotion()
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
  panel: [780, 0, 0, .54, travel],
  fields: [610, 55, 190, .65, settle],
  branch: [48, 0, 0, 1, settle],
  tabs: [560, 46, 135, .66, settle],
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
  if (detachedGroup) { open = false; remember = false }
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
      // Keep the app rail stationary. Clip the sliding levels at its inner edge.
      const edge = panel.getBoundingClientRect().right
      const pose = x => ({
        translate: x + 'px', visibility: 'visible',
      })
      const slide = [pose(before.left - edge), pose(after.left - edge)]
      const levels = panel.querySelectorAll('.sidebar-actions, .sidebar-footer, #telegram-section, #project-browser')
      sidebarMotion = [
        ...Array.from(levels, level => level.animate(slide, timing)),
        work.animate([{ transformOrigin: 'left', transform: 'translateX(' + delta + 'px) scaleX(' + before.width / after.width + ')' },
          { transformOrigin: 'left', transform: 'translateX(0) scaleX(1)' }], timing),
      ]
    }
  }
  $('toggle-nav').setAttribute('aria-expanded', String(open))
  if (remember && !narrow.matches) stored('caprock-rust.sidebar', open ? 'open' : 'closed')
  eachTerminal(client => client.resize())
}

function installSidebarResize() {
  const panel = $('sidebar')
  const grip = $('sidebar-resize')
  const key = 'deca.sidebar.width'
  const min = 272
  const max = () => Math.min(780, Math.floor(window.innerWidth * .6))
  const clamp = width => Math.max(min, Math.min(max(), Math.round(width)))
  const saved = Number(stored(key))
  if (Number.isFinite(saved) && saved >= min) panel.style.setProperty('--saved-width', Math.min(780, saved) + 'px')
  function describe() {
    grip.setAttribute('aria-valuemin', min)
    grip.setAttribute('aria-valuemax', max())
    grip.setAttribute('aria-valuenow', panel.offsetWidth)
  }
  function commit(width) {
    panel.style.setProperty('--saved-width', width + 'px')
    stored(key, String(width))
    grip.setAttribute('aria-valuenow', width)
    eachTerminal(client => client.resize())
  }
  grip.title = t('Sidebar width')
  grip.onfocus = describe
  grip.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const delta = event.key === 'ArrowRight' ? 8 : -8
    commit(event.key === 'Home' ? min : event.key === 'End' ? max() : clamp(panel.offsetWidth + delta))
  }
  grip.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || narrow.matches) return
    event.preventDefault()
    const id = event.pointerId
    const initial = panel.style.getPropertyValue('--saved-width')
    const startWidth = panel.offsetWidth
    const widthAt = e => clamp(startWidth + e.clientX - event.clientX)
    let frame = 0, pending = startWidth, painted = startWidth
    grip.setPointerCapture(id)
    panel.dataset.sizing = ''
    const draw = () => {
      frame = 0
      if (painted === pending) return
      painted = pending
      panel.style.setProperty('--saved-width', painted + 'px')
    }
    grip.onpointermove = e => {
      if (e.pointerId !== id) return
      pending = widthAt(e)
      if (!frame) frame = requestAnimationFrame(draw)
    }
    function finish(e) {
      if (e.pointerId !== id) return
      if (frame) cancelAnimationFrame(frame)
      grip.onpointermove = grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = null
      delete panel.dataset.sizing
      if (e.type === 'pointerup' && widthAt(e) !== startWidth) commit(widthAt(e))
      else panel.style.setProperty('--saved-width', initial)
      if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id)
    }
    grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = finish
  }
}
installSidebarResize()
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
const paperPaletteKey = 'deca.paper-palette.v1'
if (!stored(paperPaletteKey)) {
  for (const [paper, glass] of [['paper-dark', 'duat'], ['paper-light', 'light']]) {
    if (custom[glass]) custom[paper] = { ...custom[paper], ...custom[glass] }
  }
  stored(colorsKey, JSON.stringify(custom))
  stored(paperPaletteKey, 'copied')
}
const lightGlassLuminance = luminance([188, 188, 188])
function inkForLightGlass(color) {
  let channels = rgb(color)
  while ((lightGlassLuminance + .05) / (luminance(channels) + .05) < 4.5) {
    channels = channels.map(channel => Math.floor(channel * .94))
  }
  return '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join('')
}
function syncPalette(scope = document) {
  const preset = root.dataset.preset
  const lightPalette = root.dataset.theme === 'light'
  for (const key of Object.keys(roles)) {
    const value = custom[preset]?.[key]
    const inkProperty = '--' + key
    const swatchProperty = inkProperty + '-swatch'
    const fillProperty = inkProperty + '-fill'
    root.style.removeProperty(swatchProperty)
    root.style.removeProperty(fillProperty)
    if (/^#[0-9a-f]{6}$/i.test(value)) {
      root.style.setProperty(inkProperty, lightPalette ? inkForLightGlass(value) : value)
      if (lightPalette) {
        root.style.setProperty(swatchProperty, value)
        if (luminance(rgb(value)) < lightGlassLuminance) {
          root.style.setProperty(fillProperty, 'color-mix(in srgb, ' + value + ' 23%, white)')
        }
      }
    } else {
      root.style.removeProperty(inkProperty)
    }
  }
  const styles = getComputedStyle(root)
  for (const row of scope.querySelectorAll('.technical [data-tone]')) {
    const key = row.dataset.tone
    const ink = styles.getPropertyValue('--' + key).trim()
    const input = row.querySelector('input')
    const value = lightPalette && input ? styles.getPropertyValue('--' + key + '-swatch').trim() : ink
    if (input) {
      input.value = value
      const panel = rgb(styles.getPropertyValue('--panel').trim())
      for (const sample of row.querySelectorAll('.tone-ramp i')) {
        const weight = parseInt(sample.textContent, 10) / 100
        const mixed = rgb(value).map((v,i) => weight * v + (1 - weight) * panel[i])
        sample.style.backgroundColor = 'rgb(' + mixed.map(Math.round).join(' ') + ')'
        sample.style.color = luminance(mixed) > .179 ? '#000' : '#fff'
      }
      const a = luminance(rgb(ink)), b = luminance(panel)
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
  const picker = node('div', undefined, 'theme-picker' + (preview ? ' previews' : ' icon-themes'))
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
    const label = t(name)
    if (preview) control.append(label)
    else {
      control.title = label
      control.setAttribute('aria-label', label)
    }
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
  const defaults = {
    duat: { transparency: Number(transparency.defaultValue), blur: 'strong' },
    light: { transparency: 24, blur: 'strong' },
  }
  function readAppearance() {
    try { return JSON.parse(stored(key)) ?? {} } catch { return {} }
  }
  function validated(value, preset) {
    const fallback = defaults[preset]
    const percent = value?.transparency
    return {
      transparency: Number.isInteger(percent) && percent >= 0 && percent <= 100 ? percent : fallback.transparency,
      blur: ['off', 'soft', 'strong'].includes(value?.blur) ? value.blur : fallback.blur,
    }
  }
  const old = readAppearance()
  if (!old.presets) {
    // The shared profile previously also controlled Glass Dark. Keep its saved
    // values there, and start Glass Light with its own defaults.
    const legacy = { ...old }
    if (!legacy.presetVersion && legacy.transparency === 30) delete legacy.transparency
    stored(key, JSON.stringify({ presets: { duat: validated(legacy, 'duat') } }))
  }
  const activePreferences = () => validated(readAppearance().presets?.[root.dataset.preset], root.dataset.preset)
  function save(changes) {
    const preset = root.dataset.preset
    if (root.dataset.material === 'paper') return
    const presets = readAppearance().presets
    stored(key, JSON.stringify({ presets: { ...presets, [preset]: { ...validated(presets?.[preset], preset), ...changes } } }))
    updateGlass()
  }
  const applyTint = (value) => {
    transparency.value = value
    const background = getComputedStyle(root).getPropertyValue('--page').trim()
    root.style.setProperty('--window-transparency', value + '%')
    root.style.setProperty('--window-tint', 'rgb(' + rgb(background).join(' ') + ' / ' + (100 - value) + '%)')
    $('transparency-percent').value = value + '%'
    transparency.setAttribute('aria-valuetext', value + '%')
  }
  let lastBlur
  const syncNativeBlur = (blur) => {
    if (blur !== lastBlur) windowAction('blur-' + blur)
    lastBlur = blur
  }
  $('appearance-themes').append(themePicker())
  $('appearance-transparency').parentElement.after(motionControl(true))
  updateGlass = () => {
    const paper = root.dataset.material === 'paper'
    const preferences = paper ? { transparency: 0, blur: 'off' } : activePreferences()
    transparency.disabled = paper
    syncNativeBlur(preferences.blur)
    applyTint(preferences.transparency)
  }
  refreshTheme()
  window.addEventListener('storage', (event) => {
    if (event.key === key) updateGlass()
  })
  transparency.oninput = () => save({ transparency: Number(transparency.value) })
}

if (window.__CAPROCK_NATIVE__ && window.ipc?.postMessage) {
  document.documentElement.dataset.native = 'windows'
  const windowAction = (action) => window.ipc.postMessage(action)
  window.addEventListener('deca-tray', () => {
    const close = document.querySelector('.window-close')
    close.title = t('Hide in system tray')
    close.setAttribute('aria-label', close.title)
  })
  window.addEventListener('deca-restored', () => {
    updateGlass()
    syncBackdrop()
  })
  windowAction('window-ready')
  installWindowAppearance(windowAction)
  const syncBackdrop = () => windowAction(document.documentElement.dataset.theme === 'light' ? 'theme-light' : 'theme-dark')
  new MutationObserver(syncBackdrop).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  syncBackdrop()
  // Give Windows one blurred surface to capture, without an entry animation.
  const veil = $('window-motion')
  let releaseTimer, transition
  let generation = 0
  let waiting = false
  let scheduled = false
  function restoreClarity() {
    waiting = false
    clearTimeout(releaseTimer)
    if (!motionEnabled()) { veil.hidden = true; return }
    const fade = transition = veil.animate([{ opacity: 1 }, { opacity: 0 }],
      { duration: 145, easing: 'ease-in-out', fill: 'forwards' })
    fade.onfinish = () => {
      if (transition !== fade) return
      veil.hidden = true
      fade.cancel()
      transition = null
    }
  }
  function toggleWindowSize() {
    if (scheduled || root.dataset.fullscreen === 'true') return
    if (motionEnabled() && veil.animate && window.requestAnimationFrame) {
      generation++
      transition?.cancel()
      transition = null
      veil.hidden = false
      scheduled = true
      waiting = false
      clearTimeout(releaseTimer)
      const move = () => {
        if (!scheduled || generation !== ticket) return
        scheduled = false
        waiting = true
        clearTimeout(releaseTimer)
        releaseTimer = setTimeout(restoreClarity, 650)
        windowAction('maximize')
      }
      const ticket = generation
      releaseTimer = setTimeout(move, 50)
      window.requestAnimationFrame(() => window.requestAnimationFrame(move))
      return
    }
    windowAction('maximize')
  }
  window.addEventListener('resize', () => {
    if (!waiting) return
    const frame = ++generation
    // The first callback precedes paint. Let that frame reach the compositor
    // before fading, otherwise a busy WebView can skip the blur entirely.
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (waiting && frame === generation) restoreClarity()
    }))
  })
  for (const control of document.querySelectorAll('[data-window-action]')) {
    control.onclick = control.dataset.windowAction === 'maximize'
      ? toggleWindowSize : () => windowAction(control.dataset.windowAction)
  }
  const drag = document.querySelector('[data-window-drag]')
  drag.onpointerdown = (event) => {
    if (event.button === 0 && event.detail < 2) windowAction('drag')
  }
  drag.ondblclick = toggleWindowSize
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

// Special groups own their content while the user visits another group.
const toolViews = new Map()
const managedTools = new Set(['projects', 'computers'])
const toolHost = id => id === 'projects' ? $('manage-page') : $(id + '-view')
function revealTool(id) {
  const host = toolHost(id)
  if (!host) return
  if (managedTools.has(id) && host.dataset.machine !== target) {
    return id === 'projects' ? projectsPage() : computersPage()
  }
  show(id === 'projects' ? 'manage' : 'tool')
  host.hidden = false
  if (managedTools.has(id)) {
    $(id + '-page').setAttribute('aria-current', 'page')
    saveScreen(id + '-page')
  }
}
function releaseTool(id) {
  const dialog = toolViews.get(id)
  toolViews.delete(id)
  const host = toolHost(id)
  if (host) host.hidden = true
  if (dialog?.open) dialog.close()
  if (managedTools.has(id)) {
    host.querySelector('.tool-content').replaceChildren()
    delete host.dataset.machine
  }
}
function presentTool(id, title, icon, dialog) {
  let host = toolHost(id)
  if (!host) {
    host = node('section', undefined, 'tool-view')
    host.id = id + '-view'
    document.querySelector('main').append(host)
  }
  host.hidden = true
  const previous = toolViews.get(id)
  if (previous && previous !== dialog) {
    toolViews.delete(id)
    previous.close()
    previous.remove()
  }
  if (!dialog.classList.contains('tool-form')) {
    dialog.classList.add('tool-form')
    const close = dialog.close.bind(dialog)
    dialog.close = value => {
      if (!dialog.open) return
      close(value)
      if (toolViews.get(id) === dialog) deck.closeTool(id)
    }
  }
  host.replaceChildren(dialog)
  toolViews.set(id, dialog)
  dialog.open = true
  dialog.setAttribute('role','region')
  dialog.returnValue = ''
  deck.openTool(id, t(title), icon)
  revealTool(id)
  host.scrollTop = 0
}
function reviewAction(message, informational = false) {
  const machine = target
  const parent = document.querySelector('main > :not([hidden])')
  const dialog = node('dialog', undefined, 'review-action')
  const body = node('div', undefined, 'dialog-fields')
  body.append(node('p', message))
  const actions = node('div', undefined, 'connection-actions')
  const cancel = button(t(informational ? 'Close' : 'Cancel'), () => dialog.close())
  actions.append(cancel)
  if (!informational) actions.append(button(t('Confirm'), () => dialog.close('confirm'), 'primary'))
  body.append(actions)
  dialog.append(body)
  const result = new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove()
      resolve(dialog.returnValue === 'confirm' && target === machine && parent?.isConnected && !parent.hidden)
    }
  })
  presentTool('review', informational ? 'Details' : 'Confirm', 'controls', dialog)
  cancel.focus()
  return result
}
document.addEventListener('deca-media-preview', event => {
  presentTool('media-preview', 'Media preview', 'landscape', event.detail)
})

function show(next) {
  dismissOperation()
  $('tg-action-menu')?.dismiss()
  navigation++
  if (page === 'session' && next !== 'session') rememberChat()
  page = next
  if (next !== 'manage' && next !== 'tool') deck.leaveTool()
  for (const host of document.querySelectorAll('main > .tool-view')) host.hidden = true
  if (next !== 'telegram') deck.leaveTelegram()
  if (next !== 'html') deck.leaveHtml()
  if (next !== 'settings') deck.leaveSettings()
  for (const id of ['projects-page', 'settings-page', 'computers-page']) $(id).removeAttribute('aria-current')
  if (next !== 'session') {
    cancelVoice()
    for (const tab of terminals.keys()) disposeTerminal(tab)
    deck.refreshViews()
  }
  for (const [section, element] of Object.entries({
    welcome: 'welcome', pairing: 'pairing', session: 'session-page', manage: 'manage-page', settings: 'settings-view', telegram: 'telegram-view', html: 'html-page',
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
const shortcutPanel = pluginEnabled('hotkeys') && hotkeys({ node, button, stored, t, desktop, nextUnread, stepGroup: direction => deck.step(direction), dismiss: all => deck.dismiss(all), reopen: () => deck.reopen() })
function saveScreen(screen) {
  if (desktop() && !detachedGroup) stored(screenKey, JSON.stringify({ screen, machine: target }))
}
function readSidebar(machine) {
  if (detachedGroup || !pluginEnabled('telegram') || !desktop() || browsers.has(machine)) return
  const group = stored(browserKey(machine))
  if (group !== null) browsers.set(machine, group)
}
let startupPending = true
async function restoreWorkspace() {
  if (!startupPending || !desktop() || page !== 'welcome' || navigation) return
  startupPending = false
  let saved
  if (!detachedGroup) try { saved = JSON.parse(stored(screenKey)) } catch {}
  const tab = deck.initial
  const machine = saved?.machine || tab?.machine || 'local'
  if (machine !== 'local' && !machines.some(item => item.id === machine)) return
  if (machine !== target) {
    const ticket = navigation
    await changeTarget(machine)
    if (navigation !== ticket + 1 || target !== machine) return
  }
  if (saved?.screen === 'settings-page') return settingsPage(true)
  if (saved?.screen === 'projects-page') return projectsPage()
  if (saved?.screen === 'computers-page') return computersPage()
  if (saved?.screen === 'welcome' || !tab || tab.machine !== target) return
  await selectTab(tab, { terminal: detachedGroup ? tab.terminal : saved?.screen === 'terminal' })
}

let connecting = false
async function connect() {
  if (connecting) return
  connecting = true
  $('retry').hidden = true
  $('setup-guide').hidden = true
  connectionStatus(t('Connecting'))
  let state
  try {
    state = await api('connection')
    connection = state
    if (desktop() && state.role === 'owner') { void refreshInbox(); void refreshBuilds() }
    if (state.mode === 'phone' || state.role === 'unpaired') drawAccounts(null)
    const unpaired = state.role === 'unpaired'
    daemonOnline = !unpaired
    $('target').disabled = unpaired
    $('toggle-nav').disabled = unpaired
    $('computers-page').hidden = state.mode === 'phone'
    $('welcome-sessions').hidden = false
    if (unpaired) {
      $('settings-view').replaceChildren()
      token = null
      stored(phoneToken, '')
      active = null
      chatCache.clear()
      events = new Map()
      $('messages').replaceChildren()
      drafts.clear()
      draftFiles.clear()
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
    $('setup-guide').hidden = !window.__CAPROCK_NATIVE__ || !!detachedGroup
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
  void readProjectTeams(machine)
  const list = $('session-list')
  try {
    const [current, grouping, nexus] = await Promise.all([
      sessionPage(machine),
      onTarget(machine, 'projects').catch(() => null),
      connection.mode === 'phone' || !pluginEnabled('telegram') ? null : onTarget(machine, 'nexus').catch(() => null),
    ])
    if (machine !== target) return
    sessions = current.rows
    incompleteSessions = current.partial
    if (grouping) {
      projects = grouping.projects || []
      projectSnapshot = machine
    }
    nexusUnavailable = !nexus
    nexusTopics = nexus?.topics || []
    if (localTopics() && Array.isArray(nexus?.topics)) rememberTopics(nexusTopics)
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
  } finally {
    document.querySelector('.connection-panel:not([hidden]) .route-overview')?.redraw()
  }
}

const publicName = (title) => String(title || '').replace(/^(?:\[(?:TEAM:[A-Z][A-Z0-9-]{0,15}|NEXUS)\]\s*)+/, '').trim()
const sessionTitle = (session) => publicName(session.name) || publicName(session.description) || publicName(session.title) || session.project || session.session_id
const managerTopic = (session) => nexusTopics.find((topic) => topic.session === session?.session_id)
const agyAgent = 'custom:antigravity'
const isAgy = agent => agent === agyAgent || agent === 'antigravity'
const agentName = (session) => isAgy(session.agent) ? 'Antigravity' : session.subscription === 'kimi' ? 'Kimi' : ({
  codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', deepseek: 'DeepSeek',
  cursor: 'Cursor', hermes: 'Hermes', grok: 'Grok Build',
}[session.agent] || session.agent || 'Claude Code')

function cliUpdate(session) {
  const label = { checking: 'Checking CLI updates…', updating: 'Updating CLI before restore…',
    failed: 'CLI update required', offline: 'CLI check unavailable', missing: 'CLI unavailable' }[session.cli_update]
  return label ? agentName(session) + ' · ' + t(label) : ''
}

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

const projectArt = "folder grid glass-dark glass-light sun moon topic-alfred antigravity clawd chat paperclip send mic clock mobile keys orbit landscape wave cube pulse sidebar search link plus refresh computer settings codex claude terminal tab-groups group split focus hide telegram people controls topic-camera topic-engine topic-compass topic-axis topic-install topic-levels topic-light topic-note topic-replay topic-mail topic-files topic-promise topic-shop topic-deca topic-chat topic-doll topic-star topic-plane topic-peak topic-gem topic-boat".split(' ')
const paperPaths = [
  'M3 11L12 3L21 11V21H15V14H9V21H3Z',
  'M4 4H20V16H15V21H9V16H4ZM8 8H16V12H8Z',
  'M12 2L21 5V12Q21 17 12 22Q3 17 3 12V5Z',
  'M14 1L3 14H10L9 23L21 9H13Z',
  'M2 5L8 11L12 4L16 11L22 5L19 19H5Z',
  'M12 21L3 12C-2 4 7 0 12 7C17 0 26 4 21 12Z',
  'M3 7H21V20H3ZM7 3H17V6H7ZM10 10H14V13H10Z',
  'M6 2H18L15 11L21 17H3L9 11ZM11 18H13V23H11Z',
  'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
  'M2 4L9 2V19L2 21ZM10 2L15 5V22L10 19ZM16 5L22 3V20L16 22Z',
  'M3 3H6V22H3ZM7 3L22 8L7 14Z',
  'M4 2H16L21 7V22H4ZM7 10V12H18V10ZM7 15V17H15V15Z',
  'M3 20V11H8V20ZM10 20V4H15V20ZM17 20V8H22V20Z',
  'M2 13L9 6L14 11L21 4V11H19V9L14 15L9 10L4 16Z',
  'M3 4H21V20H3ZM10 8V16L16 12Z',
  'M3 6H16V18H3ZM17 10L22 6V18L17 14Z',
  'M2 9H7L15 3V21L7 15H2ZM17 7Q25 12 17 17Z',
  'M8 3L21 1V16A4 4 0 1 1 18 12V6L11 8V19A4 4 0 1 1 8 15Z',
  'M3 2H10V22H3ZM14 2H21V22H14Z',
  'M7 2H17V5H7ZM6 7H18V22H6ZM10 10V18H14V10Z',
  'M12 2L22 12L12 22L2 12ZM12 7L7 12L12 17L17 12Z',
  'M2 12A10 10 0 1 0 22 12A10 10 0 1 0 2 12M7 12A5 5 0 1 0 17 12A5 5 0 1 0 7 12',
  'M12 2L23 21H1ZM12 9L7 18H17Z',
  'M2 8L12 2L22 8V16L12 22L2 16ZM6 10V14L12 18L18 14V10L12 6Z',
  'M12 1L15 9L23 12L15 15L12 23L9 15L1 12L9 9Z',
  'M3 5H9V11H15V5H21V19H15V13H9V19H3Z',
  'M4 4H20L14 12L20 20H4L10 12Z',
  'M5 2H19V22L12 17L5 22Z',
  'M2 3L12 9L22 3V17L12 23L2 17Z',
  'M2 5H22L14 14V20L10 22V14Z',
  'M12 1L20 13Q23 22 12 23Q1 22 4 13Z',
  'M3 20Q1 3 22 2Q23 21 7 20L18 6Z',
  'M12 1L20 12H17L23 19H14V23H10V19H1L7 12H4Z',
  'M4 18C-2 11 4 7 8 8C10 1 19 3 19 10C25 11 24 18 19 18Z',
  'M4 12Q12 -5 20 12H14V21H10V12Z',
  'M2 15Q12 1 22 15L17 13L12 15L7 13ZM11 15H13V22H11Z',
  'M2 5H11V20H2ZM13 5H22V20H13Z',
  'M2 9H6V15H2ZM7 5H11V19H7ZM13 2H17V22H13ZM18 7H22V17H18Z',
  'M3 9H21V21H3ZM6 8V6A6 6 0 0 1 18 6V8H15V6A3 3 0 0 0 9 6V8Z',
  'M1 12L10 3V9H23V15H10V21Z',
]
function projectImage(index) {
  if (index === 0) return glyph('project-folder')
  if (projectArt[index]) return glyph(projectArt[index])
  const svg = glyph('folder')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', paperPaths[index - projectArt.length])
  path.setAttribute('fill', 'currentColor')
  path.setAttribute('stroke', 'none')
  path.setAttribute('fill-rule', 'evenodd')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.replaceChildren(path)
  return svg
}
const projectOptionsKey = (project, machine) => 'deca.project.options.' + JSON.stringify([machine, project.id, folderKey(project.root)])
function projectOptions(project, machine = target) {
  let prefs
  try { prefs = JSON.parse(stored(projectOptionsKey(project, machine))) } catch {}
  return { icon: Number.isInteger(prefs?.icon) && prefs.icon >= 0 && prefs.icon < 100 ? prefs.icon : 0,
    description: typeof prefs?.description === 'string' ? prefs.description.trim() : '',
    folders: Array.isArray(prefs?.folders) ? prefs.folders.filter(f => typeof f === 'string' && f) : [] }
}
function projectFolders(project, machine = target) {
  return [project.root, ...projectOptions(project, machine).folders]
}
function customizeProject(project) {
  const machine = target
  const options = projectOptions(project)
  const dialog = node('dialog', undefined, 'project-options')
  const form = node('form')
  const head = node('header', undefined, 'dialog-head')
  const preview = node('span')
  head.append(preview, node('h2', project.name))
  const body = node('div', undefined, 'dialog-fields')
  const paths = node('div', undefined, 'project-paths')
  const folder = input('extra-folder')
  folder.readOnly = true
  folder.hidden = true
  const draw = () => {
    paths.replaceChildren(...[project.root, ...options.folders].map((path, i) => {
      const row = node('div', undefined, 'inline')
      row.append(glyph('folder'), node('span', path))
      if (i) row.append(button(t('Remove'), () => { options.folders.splice(i - 1, 1); draw() }))
      return row
    }))
  }
  draw()
  folder.oninput = () => {
    if (folder.value && ![project.root, ...options.folders].some(f => folderKey(f) === folderKey(folder.value))) {
      options.folders.push(folder.value)
      draw()
    }
  }
  const add = button(t('Add folder'), () => chooseFolder(machine, folder))
  const grid = node('div', undefined, 'project-art')
  const pick = index => {
    options.icon = index
    preview.replaceChildren(projectImage(index))
    Array.from(grid.children).forEach((el, i) => el.setAttribute('aria-pressed', String(i === index)))
  }
  for (let i = 0; i < 100; i++) {
    const option = button('', () => pick(i))
    option.append(projectImage(i))
    option.setAttribute('aria-label', t('Project icon') + ' ' + (i + 1))
    grid.append(option)
  }
  pick(options.icon)
  const error = node('small', '', 'error')
  const description = node('textarea')
  description.rows = 3
  description.maxLength = 1000
  description.value = options.description
  body.append(field(t('Description'), description), node('strong', t('Project folders')), paths, folder, add, node('strong', t('Project icon')), grid, error)
  const footer = node('footer', undefined, 'dialog-footer')
  footer.append(button(t('Cancel'), () => dialog.close()), node('button', t('Save'), 'primary'))
  form.append(head, body, footer)
  form.onsubmit = e => {
    e.preventDefault()
    if (machine !== target) return dialog.close()
    if (options.folders.length >= 32) { error.textContent = t('Up to 32 project folders'); return }
    options.description = description.value.trim()
    const key = projectOptionsKey(project, machine)
    stored(key, JSON.stringify(options))
    if (stored(key) !== JSON.stringify(options)) { error.textContent = t('Could not save folders'); return }
    dialog.close()
    drawSessions()
    if ($('manage-content').querySelector('.project-card')) projectsPage()
  }
  dialog.append(form)
  dialog.onclose = () => dialog.remove()
  document.body.append(dialog)
  presentTool('project-edit', 'Folders and icon', 'projects-paper', dialog)
}

function workspaceProjects() {
  return projects.map((project) => ({ project, root: folderKey(project.root), sessions: [] }))
}

function projectOwners(groups, machine = target) {
  return groups.flatMap(group => projectFolders(group.project, machine).map(path => ({ ...group, root: folderKey(path) })))
    .filter(group => group.root).toSorted((a, b) => b.root.length - a.root.length)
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

function agentMark(provider) {
  if (!isAgy(provider)) return glyph(provider === 'claude' ? 'clawd' : 'terminal')
  const mark = glyph('antigravity')
  mark.classList.add('agy-mascot')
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
    : agentMark(provider))
  if (version) badge.append(node('b', version.slice(1).filter(Boolean).join('.')))
  return badge
}

const workerCounts = new Map()
function backgroundState(session, machine, stopped = false) {
  const health = sessionHealth(session)
  const phrase = session.activity?.phrase || ''
  const workers = Number(session.live_subagents) ||
    (session.agent === 'claude' && workerCounts.get(chatKey(machine, session.session_id))) ||
    Number(phrase.match(/waiting on background work .*?(\d+) agents?\b/i)?.[1]) || 0
  const shells = (session.background_work || []).filter(task => task.kind === 'shell' && task.id).length
  const waiting = !['ended', 'detached', 'error', 'waiting-on-you'].includes(health) &&
    (stopped || ['idle', 'done', 'unknown'].includes(health) || /waiting (?:on|for) (?:background|.*agent)/i.test(phrase))
  let label = ''
  if (waiting && workers) label = t('Waiting for subagents') + ' · ' + workers
  if (waiting && shells) label += (label ? ' / ' : '') + t('Background commands') + ' · ' + shells
  if (!label && waiting && phrase.startsWith('waiting on background work')) label = activityText(phrase)
  return { workers, shells, label }
}

function sidebarActivity(row, session) {
  const health = sessionHealth(session)
  const { workers, shells, label: waiting } = backgroundState(session, target)
  const busy = !['ended', 'detached'].includes(health) &&
    (health === 'working' || health === 'looping' || workers > 0 || shells > 0)
  row.classList.toggle('has-work', busy || !!waiting)
  row.classList.toggle('awaiting-workers', !!waiting)
  const pill = row.querySelector('.session-pill')
  if (pill) {
    pill.dataset.health = health
    const label = waiting || healthLabel(health)
    if (pill.textContent !== label) pill.textContent = label
    pill.title = waiting || [label, workers && t('Subagents') + ' · ' + workers,
      shells && t('Background commands') + ' · ' + shells].filter(Boolean).join(' / ')
  }
}

function canContinueCodex(session, machine) {
  return connection.mode !== 'phone' && machine === 'local' && allowWork(machine) &&
    session.agent === 'codex' && pluginEnabled('codex') && session.status === 'ended' && session.resume?.ok === true
}

function canRestoreOwned(session, machine) {
  return connection.mode !== 'phone' && machine === 'local' && session.owned &&
    session.status === 'ended' && session.resume?.ok && sessionAgentEnabled(session)
}

const archiveKey = machine => 'deca.archived-sessions.v1.' + machine
function archivedSessions(machine) {
  try {
    const rows = JSON.parse(stored(archiveKey(machine)))
    return new Map(rows.filter(row => typeof row?.session_id === 'string').map(row => [row.session_id, row]))
  } catch { return new Map() }
}
function setArchived(machine, session, value) {
  const rows = archivedSessions(machine)
  const id = session.session_id
  if (value) rows.set(id, { session_id: id, name: sessionTitle(session), agent: session.agent })
  else rows.delete(id)
  const next = JSON.stringify([...rows.values()])
  if (stored(archiveKey(machine), next) !== next) return
  if (!value && session.archiveStub) void selectTab({ machine, session: id })
  if (target === machine) drawSessions()
  if (activeMachine === machine && active?.session_id === id) sessionHeader()
}
function canArchive(session) {
  return connection.mode !== 'phone' && session.status === 'ended' && !session.resume?.ok
}

function sidebarSession(session, topic = managerTopic(session), history = false, archived = false) {
  const machine = target
  const row = button('', () => session.archiveStub ?
    selectTab({ machine, session: session.session_id }) : openSidebarSession(session), 'session-item')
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
  const phrase = cliUpdate(session) || activityText(session.activity?.phrase)
  const description = phrase || (manager ? t('Manager') : session.cwd?.split(/[\\/]/).filter(Boolean).pop() || '')
  row.append(mark, node('span', title, 'row-title'), node('span', description, 'session-description'), meta)
  row.setAttribute('aria-label', `${title} · ${detail} · ${status}`)
  if (row.classList.contains('is-manager')) row.setAttribute('aria-label', row.getAttribute('aria-label') + ' · ' + t('Manager'))
  row.title = row.getAttribute('aria-label') + (phrase ? ' · ' + phrase : '')
  row.dataset.sessionId = session.session_id
  sidebarActivity(row, session)
  deck.makeDraggable(row, target, session.session_id, title)
  if (active?.session_id === session.session_id && page === 'session') row.setAttribute('aria-current', 'page')
  if (history && (archived || canArchive(session))) {
    const wrap = node('div', undefined, 'continue-row')
    const label = t(archived ? 'Unarchive session' : 'Archive session')
    const action = button(label, () => setArchived(machine, session, !archived), 'archive-session')
    action.setAttribute('aria-label', label + ' · ' + title)
    wrap.append(row, action)
    return wrap
  }
  if (history && canContinueCodex(session, target)) {
    const wrap = node('div', undefined, 'continue-row')
    const resume = button(t('Continue'), () => {
      openSidebarSession(session)
      if (activeMachine === 'local' && active?.session_id === session.session_id) $('restore-session').click()
    }, 'continue-codex')
    resume.setAttribute('aria-label', t('Continue') + ' · ' + title)
    wrap.append(row, resume)
    return wrap
  }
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
    sidebarRows.set(handle, { remove:item.remove, machine:target, id: item.id, row: item.row, parent, key, order })
    if (handle.classList.contains('sortable-row')) continue
    handle.classList.add('sortable-row')
    handle.draggable = true
    handle.addEventListener('dragstart', event => {
      sidebarDrag = sidebarRows.get(handle)
      if (sidebarDrag.remove) showBin()
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-deca-sidebar', sidebarDrag.id)
    }, true)
    handle.addEventListener('dragend', () => {
      sidebarDrag = null
      hideBin()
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

const projectPrefs = () => (desktop() && target === 'local' ? 'deca.project-layout.manual.' : 'deca.project-layout.') + target
function projectLayout() {
  let prefs
  try { prefs = JSON.parse(stored(projectPrefs())) } catch {}
  const ids = projects.map((p) => p.id)
  if (desktop() && !prefs) prefs = {order: ids, hidden: ids}
  const valid = (list) => Array.isArray(list) ? list.filter((id) => ids.includes(id)) : []
  return { order: [...new Set([...valid(prefs?.order), ...ids])], hidden: [...valid(prefs?.hidden), ...ids.filter(id => Array.isArray(prefs?.order) && !prefs.order.includes(id))] }
}
function isProjectPinned(project) {
  return !projectLayout().hidden.includes(project.id)
}
function setProjectPinned(project, pinned) {
  setProjectHidden(project.id, !pinned)
  if (pinned && browsers.has(target)) browse(null)
}
let pinDrag
function pinSource(element, drop, removal) {
  element.draggable = true
  element.addEventListener('dragstart', e => {
    if (e.target.closest('button,input,textarea') && e.target !== element) return
    const remove = removal?.()
    pinDrag = {machine:target, drop, remove}
    if (remove) showBin()
    e.dataTransfer.effectAllowed = remove ? 'copyMove' : 'copy'
    e.dataTransfer.setData('application/x-deca-pin', 'pin')
    $('sidebar').classList.add('pin-drop')
  })
  element.addEventListener('dragend', endPin)
}
function endPin() {
  pinDrag = null
  $('sidebar').classList.remove('pin-drop')
}
function dragProjectPin(element, project) {
  pinSource(element, () => {
    setProjectPinned(project, true)
    projectsPage()
  }, () => isProjectPinned(project) && (() => {setProjectPinned(project,false); projectsPage()}))
}
$('sidebar').addEventListener('dragover', e => {
  if (pinDrag?.machine !== target) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
})
$('sidebar').addEventListener('drop', e => {
  if (pinDrag?.machine !== target) return
  e.preventDefault()
  const {drop} = pinDrag
  endPin()
  drop()
})
function setProjectHidden(id, hide) {
  const layout = projectLayout()
  layout.hidden = layout.hidden.filter((value) => value !== id)
  if (hide) {
    layout.hidden.push(id)
    if (stored(projectPrefs() + '.inside') === String(id)) stored(projectPrefs() + '.inside','')
  }
  stored(projectPrefs(), JSON.stringify(layout))
  drawSessions()
}
let projectDrag
const bin = $('pin-bin')
function showBin() { bin.hidden = false }
function hideBin() { bin.hidden = true; bin.classList.remove('armed') }
function binAction() {
  if (pinDrag?.machine === target) return pinDrag.remove
  if (projectDrag?.machine === target) {
    const {id} = projectDrag
    return () => setProjectHidden(id, true)
  }
  if (sidebarDrag?.machine === target) return sidebarDrag.remove
}
bin.addEventListener('dragover', e => {
  if (!binAction()) return
  e.preventDefault()
  e.stopPropagation()
  e.dataTransfer.dropEffect = 'move'
  bin.classList.add('armed')
})
bin.addEventListener('dragleave', () => bin.classList.remove('armed'))
bin.addEventListener('drop', e => {
  const remove = binAction()
  if (!remove) return
  e.preventDefault()
  e.stopPropagation()
  projectDrag = sidebarDrag = null
  endPin()
  hideBin()
  remove()
})
document.addEventListener('dragend', hideBin, true)
document.addEventListener('drop', hideBin, true)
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
    showBin()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-deca-project', String(project.id))
  }
  heading.ondragend = () => {
    hideBin()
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
  action.title = t('Unpin')
  action.setAttribute('aria-label', action.title + ' · ' + project.name)
  action.append(glyph('pin'))
  heading.append(add, action)
  heading.classList.add('project-handle')
  heading.onclick = e => {
    if (e.target.closest('button') || hidden) return
    e.preventDefault()
    if (search) workspaceSearch(false)
    if (stored(projectPrefs() + '.inside') === String(project.id)) {
      if (projectMotion) moveProjectDrawer(false)
      return
    }
    stored(projectPrefs() + '.inside', String(project.id))
    drawSessions()
    moveProjectDrawer(false)
  }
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
  if (project) mark.append(projectImage(projectOptions(project).icon))
  else mark.append(glyph(icon), arrow)
  heading.append(mark, node('span', title, 'row-title'))
  heading.title = title
  heading.append(node('span', String(items.length), 'group-count'))
  if (project) {
    projectHandle(heading, project, hidden)
    heading.tabIndex = 0
    heading.onkeydown = e => {
      if (e.target === heading && ['Enter',' '].includes(e.key)) { e.preventDefault(); heading.click() }
    }
  }
  const rows = node('div', undefined, 'group-sessions')
  orderSidebar(rows, ['project', key], items.map(session => ({
    row: sidebarSession(session, undefined, ['recent', 'unassigned-recent', 'archived'].includes(key), key === 'archived'), id: session.session_id,
  })))
  if (!items.length && project && allowWork()) {
    rows.append(button(t('New agent'), () => launch(project), 'project-launch'))
  }
  group.append(heading, rows)
  const saved = stored(stateKey)
  group.open = Boolean(search) || (saved ? saved === 'open' : initiallyOpen)
  if (!project && !search) {
    heading.addEventListener('click', () => stored(stateKey, group.open ? 'closed' : 'open'))
  }
  return group
}

let projectMotion
function stopProjectDrawer() {
  const running = projectMotion
  projectMotion = null
  running?.mask.cancel()
  running?.motion.cancel()
}
function moveProjectDrawer(closing) {
  stopProjectDrawer()
  const machine = target
  const project = stored(projectPrefs() + '.inside')
  const finish = () => {
    stopProjectDrawer()
    if (!closing || machine !== target || project !== stored(projectPrefs() + '.inside')) return
    stored(projectPrefs() + '.inside','')
    drawSessions()
    Array.from($('session-list').querySelectorAll('.project-handle')).find(el => el.dataset.project === project)?.focus({preventScroll:true})
  }
  if (!motionEnabled() || !$('project-panel').animate) return finish()
  const timing = {duration:100, easing:'linear', fill:'both', direction:closing ? 'reverse' : 'normal'}
  const motion = $('project-panel').animate([{translate:'100% 0'}, {translate:'0% 0'}], timing)
  const mask = $('project-groups').animate([{clipPath:'inset(0 0 0 0)'}, {clipPath:'inset(0 calc(100% - var(--rail)) 0 0)'}], timing)
  projectMotion = {motion,mask}
  motion.onfinish = () => { if (projectMotion?.motion === motion) finish() }
}
$('project-back').onclick = () => moveProjectDrawer(true)
function revealSidebar(id) {
  const section = $(id)
  if (motionEnabled() && section.animate) section.animate([{translate:'18px 0'}, {translate:'0 0'}], {duration:100, easing:'linear'})
}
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
      const origin = [...$('telegram-rows').children].find(row => row.dataset.chat === group)
      origin?.focus({ preventScroll: true })
    }
  }
}

function browse(group) {
  const previous = browsers.get(target)
  const switching = (previous == null) !== (group == null)
  if (switching) stopProjectDrawer()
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
  if (switching) revealSidebar(group == null ? 'project-browser' : 'telegram-section')
  if (group && !$('telegram-panel').hidden) moveDrawer(false)
  eachTerminal(client => client.resize())
}
$('projects-mode').onclick = () => {
  const collapsed = $('workspace').classList.contains('collapsed')
  if (collapsed) sidebar(true, true)
  if (collapsed && !$('project-browser').hidden) return
  if (!$('project-browser').hidden && !$('project-panel').hidden) return moveProjectDrawer(true)
  stored(projectPrefs() + '.inside', '')
  browse(null)
  drawSessions()
}
$('telegram-toggle').onclick = () => {
  const collapsed = $('workspace').classList.contains('collapsed')
  if (collapsed) sidebar(true, true)
  if (collapsed && !$('telegram-section').hidden) return
  if (browsers.get(target)) moveDrawer(true)
  else browse('')
}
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
  const provider = isAgy(agent.agent) || /antigravity/i.test(model) ? agyAgent
    : /claude|opus|sonnet|haiku|fable/i.test(model) ? 'claude'
    : /gpt|codex|astra/i.test(model) ? 'codex' : sessions.find(s => s.session_id === manager)?.agent
  meta.append(pill)
  row.dataset.childId = agent.agent_id
  row.classList.toggle('has-work', !agent.asking)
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

const topicMemory = 'deca.telegram.history.local.v1'
function localTopics() {
  return pluginEnabled('telegram') && desktop() && target === 'local' && connection.role === 'owner'
}
function pastTopics() {
  try {
    const rows = JSON.parse(stored(topicMemory))
    return Array.isArray(rows) ? rows.filter(r => r?.session && r.chat && r.thread) : []
  } catch { return [] }
}
function routeKey(r) {
  return JSON.stringify([String(r.chat), String(r.thread), r.session])
}
function topicMembers(topics) {
  const members = []
  for (const { session, chat, thread, name, chat_title, workers } of topics) {
    if (!session || !chat || !thread) continue
    for (const id of new Set([session, ...(workers || [])])) {
      if (id) members.push({ session: id, chat, thread, name, chat_title, worker: id !== session })
    }
  }
  return members
}
function rememberTopics(topics) {
  const seen = new Map(pastTopics().map(r => [routeKey(r), r]))
  const labels = new Map(sessions.map(s => [s.session_id, sessionTitle(s)]))
  for (const r of topicMembers(topics)) {
    const key = routeKey(r)
    const title = labels.get(r.session) || seen.get(key)?.title || r.session
    seen.delete(key)
    seen.set(key, { ...r, title })
  }
  const next = JSON.stringify([...seen.values()])
  if (stored(topicMemory) !== next) stored(topicMemory, next)
}

function telegramOverview(panel) {
  const box = node('section', undefined, 'route-overview')
  const heading = node('div', undefined, 'orbit-heading')
  const refresh = button(t('Refresh'), async () => {
    refresh.disabled = true
    try { await refreshSessions() } finally { refresh.disabled = false }
  })
  refresh.prepend(glyph('refresh'))
  const link = button(t('Link session'), () => editTopic(), 'primary')
  heading.append(node('strong', t('Telegram sessions')), link, refresh)
  const search = input('route-search')
  search.type = 'search'
  search.placeholder = t('Group, topic or session')
  search.setAttribute('aria-label', search.placeholder)
  const filters = node('div', undefined, 'route-filters')
  const list = node('div', undefined, 'route-list')
  box.append(heading, node('small', t('Alfred topics and local connection history'), 'subtle'), search, filters, list)
  panel.querySelector('h2').after(box)
  let mode = 'Linked'
  const tabs = ['All', 'Linked', 'Previously linked'].map(label => {
    const tab = button('', () => { mode = label; draw() })
    filters.append(tab)
    return tab
  })
  const folded = new Set()
  function draw() {
    box.hidden = !localTopics()
    if (box.hidden) { list.replaceChildren(); return }
    link.disabled = filters.hidden = search.hidden = nexusUnavailable
    if (nexusUnavailable) {
      list.replaceChildren(node('small', t('Cannot verify links. Try refreshing.'), 'subtle'))
      return
    }
    const live = topicMembers(nexusTopics)
    const keys = new Set(live.map(routeKey))
    const previous = pastTopics().filter(r => !keys.has(routeKey(r)))
    const rows = [...live, ...previous]
    const sets = { All: rows, Linked: live, 'Previously linked': previous }
    Object.entries(sets).forEach(([label, set], i) => {
      tabs[i].textContent = t(label === 'Linked' ? 'Linked now' : label) + ' · ' + set.length
      tabs[i].setAttribute('aria-pressed', String(label === mode))
    })
    const byID = new Map(sessions.map(s => [s.session_id, s]))
    const groups = new Map()
    const query = search.value.trim().toLocaleLowerCase()
    const chats = telegramChats()
    for (const r of sets[mode]) {
      const session = byID.get(r.session)
      const name = session ? sessionTitle(session) : r.title || r.session
      const group = chats.get(r.chat)
      const title = group?.name || r.chat_title || r.chat
      const topic = publicName(r.name) || String(r.thread)
      if (query && ![title, topic, name, r.session].join(' ').toLocaleLowerCase().includes(query)) continue
      if (!groups.has(r.chat)) {
        const card = node('details', undefined, 'route-group')
        const head = node('summary')
        head.append(groupAvatar(group?.avatar), node('strong', title))
        card.open = !!query || !folded.has(r.chat)
        card.ontoggle = () => {
          if (card.isConnected && !query) card.open ? folded.delete(r.chat) : folded.add(r.chat)
        }
        card.append(head)
        groups.set(r.chat, card)
      }
      const card = groups.get(r.chat)
      const linked = keys.has(routeKey(r))
      const row = node('div', undefined, 'route-entry')
      row.dataset.linked = String(linked)
      const info = button('', () => session && openSidebarSession(session), 'route-session')
      info.disabled = !session
      info.title = r.session
      info.append(node('small', '# ' + topic), node('strong', name),
        node('small', t(r.worker ? 'Worker' : 'Manager') + ' · ' + (session ? healthLabel(sessionHealth(session)) : t('Not in local list'))))
      row.append(info, node('small', t(linked ? 'Linked' : 'Former link'), 'route-state'))
      const binding = nexusTopics.find(x => x.chat === r.chat && x.thread === r.thread && x.session === r.session)
      if (binding?.binding) row.append(routeButton(t('Unlink session'), () => editTopic(binding)))
      else if (!linked && session && canUseTerminal(session, target) && !session.alfred_private &&
        !live.some(x => x.session === r.session) && group) {
        row.append(routeButton(t('Link session'), () => editTopic(null, r.chat, r.session)))
      }
      card.append(row)
    }
    for (const card of groups.values()) {
      const active = card.querySelectorAll('[data-linked=true]').length
      const past = card.querySelectorAll('[data-linked=false]').length
      card.querySelector('summary').append(node('small', [
        active && t('Linked now') + ' ' + active, past && t('History') + ' ' + past,
      ].filter(Boolean).join(' · ')))
    }
    list.replaceChildren(...groups.values())
    if (!groups.size) list.append(node('small', t(query ? 'No matches' : 'No linked topics.'), 'subtle'))
  }
  search.oninput = draw
  box.redraw = draw
  const selected = panel.onSelected
  panel.onSelected = () => { selected?.(); draw(); if (localTopics()) void refreshSessions() }
}

function routeLabel(topic) {
  return (topic.chat_title || topic.chat) + ' · ' + (publicName(topic.name) || topic.thread)
}
function routeButton(label, click, icon = 'link') {
  const control = button('', click, 'icon topic-control')
  control.append(glyph(icon))
  control.title = label
  control.setAttribute('aria-label', label)
  return control
}
let telegramIdentity
function telegramAccount() {
  if (!telegramIdentity) {
    telegramIdentity = api('telegram-tree', 'POST', { action: 'account' }).catch(() => ({}))
    const pending = telegramIdentity
    pending.then(info => {
      if (!info.title) setTimeout(() => { if (telegramIdentity === pending) telegramIdentity = null }, 15000)
    })
  }
  return telegramIdentity
}

let telegramSnapshot
function telegramTree(force) {
  if (force || !telegramSnapshot || Date.now() > telegramSnapshot.until) {
    const promise = api('telegram-tree', 'POST', {action:'tree', refresh:force, cacheOnly:!force})
      .then(result => result?.miss ? api('telegram-tree', 'POST', {action:'tree', refresh:false}) : result)
    telegramSnapshot = { promise, until: Date.now() + 15000 }
    const invalidate = () => { if (telegramSnapshot?.promise === promise) telegramSnapshot = null }
    promise.then(result => { if (!Array.isArray(result?.rows)) invalidate() }, invalidate)
  }
  return telegramSnapshot.promise
}

const telegramViews = new Map()
const telegramTools = {
  manage: ['Manage Telegram', 'controls'],
  create: ['Create group', 'plus'], link: ['Link session', 'link']
}

function activateTelegram(id) {
  const panel = telegramViews.get(id)
  if (!panel) return
  if (target !== 'local' && desktop() && connection.role === 'owner') void changeTarget('local')
  if (!localTopics()) return
  const [name, icon] = telegramTools.manage
  deck.openTelegram('manage', t(name), icon)
  show('telegram')
  for (const view of telegramViews.values()) view.hidden = view !== panel
  panel.querySelector('.dialog-fields')?.refreshBots?.()
}

function finishTelegramTool(id) {
  telegramViews.get(id)?.remove()
  telegramViews.delete(id)
  activateTelegram('manage')
}

function telegramView(id, style) {
  if (id !== 'manage' && !telegramViews.has('manage')) telegramManager()
  const view = node('section', undefined, 'tg-workspace ' + style)
  view.id = 'telegram-' + id + '-view'
  view.setAttribute('aria-label', t(telegramTools[id][0]))
  telegramViews.set(id, view)
  $('telegram-view').append(view)
  activateTelegram(id)
  return view
}

function createTelegramGroup() {
  if (!localTopics()) return
  if (telegramViews.has('create')) return activateTelegram('create')
  const dialog = telegramView('create', 'create-forum')
  const form = node('form')
  const head = node('header', undefined, 'dialog-head')
  head.append(node('h2', t('Create Telegram group')))
  const body = node('div', undefined, 'dialog-fields')
  const title = input('forum-title')
  title.maxLength = 128
  title.required = true
  const status = node('small', t('Private group with topics.'), 'subtle')
  status.setAttribute('role', 'status')
  body.append(field(t('Group name'), title), status)
  const footer = node('footer', undefined, 'dialog-footer')
  const submit = node('button', t('Create group'), 'primary')
  const close = button(t('Cancel'), () => finishTelegramTool('create'))
  footer.append(close, submit)
  form.append(head, body, footer)
  dialog.append(form)
  form.onsubmit = async e => {
    e.preventDefault()
    if (title.readOnly || !title.value.trim() || form.inert || !localTopics()) return
    form.inert = true
    dialog.oncancel = e => e.preventDefault()
    status.textContent = t('Checking Telegram\u2026')
    try {
      const result = await telegramChange({ action: 'create', title: title.value.trim() })
      if (result.error === 'cancelled') { status.textContent = t('Cancelled'); return }
      if (!result.chat) throw new Error()
      telegramSnapshot = null
      telegramViews.get('manage')?.reload?.()
      title.readOnly = true
      status.textContent = t('Group created. You can now link a session.')
      close.textContent = t('Close')
      submit.replaceWith(button(t('Link session'), () => {
        editTopic(null, result.chat, null, result)
        telegramViews.delete('create')
        dialog.remove()
      }, 'primary'))
    } catch {
      status.textContent = t('Creation not confirmed. Check Telegram before retrying.')
    } finally {
      form.inert = false
      dialog.oncancel = null
    }
  }
  title.focus()
}

async function telegramPreview(request) {
  const result = await api('telegram-tree', 'POST', request)
  return result.livePreview ? api('telegram-tree', 'POST', { ...request, livePreview: true }) : result
}

async function telegramChange(request, prepared) {
  const dialog = node('dialog', undefined, 'tg-actions tg-confirm')
  const body = node('div', undefined, 'dialog-fields')
  const actions = node('div', undefined, 'tg-confirm-buttons')
  const prompt = node('p', t('Checking Telegram\u2026'))
  prompt.setAttribute('role', 'status')
  const cancel = button(t('Cancel'), () => dialog.close())
  const submit = button(t('Confirm'), () => dialog.close('confirm'), 'primary')
  submit.disabled = true
  actions.append(cancel, submit)
  body.append(node('h2', 'Telegram'), prompt, actions)
  dialog.append(body)
  document.body.append(dialog)
  const closed = new Promise(resolve => {
    dialog.onclose = () => { dialog.remove(); resolve(null) }
  })
  presentTool('telegram-confirm', 'Confirm', 'telegram', dialog)
  cancel.focus()
  let preview
  try {
    preview = await Promise.race([prepared || telegramPreview(request), closed])
    if (prepared && !preview && dialog.open) preview = await Promise.race([telegramPreview(request), closed])
    if (!dialog.open || !localTopics()) return { error: 'cancelled' }
    if (!preview?.prompt) return preview || { error: 'unavailable' }
    if (!window.ipc || !/^[a-f0-9]{64}$/.test(preview.key)) return { error: 'desktop' }
    prompt.textContent = preview.prompt
    submit.disabled = false
    await closed
    if (dialog.returnValue !== 'confirm' || !localTopics()) return { error: 'cancelled' }
  } finally {
    if (dialog.open) dialog.close()
    dialog.remove()
  }
  window.ipc.postMessage('telegram-approve:' + preview.key)
  const result = await api('telegram-tree', 'POST', { ...request, approval: preview.key })
  // A renamed topic or changed recipient invalidates the old confirmation.
  if (result.prompt) return telegramChange(request, Promise.resolve(result))
  return result
}

function quickTelegram(icon, label, run) {
  const btn = button('', run, 'icon tg-quick')
  btn.title = t(label)
  btn.setAttribute('aria-label', btn.title)
  if (icon === 'more') {
    btn.setAttribute('aria-haspopup', 'dialog')
    btn.setAttribute('aria-expanded', 'false')
  }
  btn.append(glyph(icon))
  return btn
}

const verifiedBots = new Map()
const pendingBots = new Map()

function botStatus(row) {
  const key = row.profile + '/' + row.chat
  const state = verifiedBots.get(key)
  if (state?.ready && Date.now() - state.checked < 15000) return Promise.resolve(state)
  if (pendingBots.has(key)) return pendingBots.get(key)
  const checking = api('telegram-tree', 'POST', {action:'alfred-status', chat:row.chat})
    .finally(() => { if (pendingBots.get(key) === checking) pendingBots.delete(key) })
  pendingBots.set(key, checking)
  return checking
}

function alfredDialog(row, changed) {
  const body = telegramManager()
  if (!body) return
  const host = body.querySelector('.tg-selected-group')
  const status = node('div')
  const close = button('\u00d7', () => host.replaceChildren(), 'icon')
  close.title = t('Close')
  host.replaceChildren(node('strong', row.title), status, close)
  alfredCheck(row, status, undefined, (item, state) => {
    changed?.(item, state)
    body.recordBot?.(item.chat, state)
  })
}

function alfredCheck(row, host, onChange = () => {}, changed) {
  const panel = node('section', undefined, 'tg-bot-check')
  panel.setAttribute('role', 'status')
  host.replaceChildren(panel)
  async function check(action = 'alfred-status', pendingPreview) {
    if (!panel.isConnected || !localTopics()) return
    onChange(false)
    const note = node('span', t('Checking Telegram\u2026'))
    panel.replaceChildren(glyph('topic-alfred'), note)
    const req = { action, chat: row.chat }
    const state = await (action === 'alfred-status' ? botStatus(row) :
      telegramChange(req, pendingPreview)).catch(() => ({}))
    if (!panel.isConnected) return
    if (typeof state?.present === 'boolean') changed?.(row, state)
    if (state?.ready) {
      note.textContent = '@' + state.bot + ' · ' + t(state.forum ? 'Can manage topics' : 'Connected to the group')
      onChange(true)
      return
    }
    let label = 'Refresh', next = 'alfred-status'
    if (typeof state?.present === 'boolean') {
      if (state.present ? state.canPromote === false : state.canInvite === false) {
        note.textContent = t(state.present ? 'Already added. Ask an administrator to allow topic management.' :
          'Ask an administrator to invite Alfred.')
        return
      }
      label = state.present ? 'Allow topic management' : 'Add to group'
      next = state.present ? 'alfred-rights' : 'alfred-add'
      note.textContent = '@' + state.bot + ' · ' + t(state.present ? 'Topic permission required' : 'Not in this group')
    } else note.textContent = t(state?.error === 'cancelled' ? 'Cancelled' :
      state?.error === 'blocked' ? 'Alfred is blocked in this group.' : 'Not confirmed. Check your rights and refresh Telegram.')
    // Only prepare the next confirmation when the server has checked the right.
    const canPrepare = next === 'alfred-add' ? state?.canInvite : next === 'alfred-rights' && state?.canPromote
    const prepared = canPrepare && window.ipc
      ? telegramPreview({action:next, chat:row.chat}).catch(() => null) : null
    panel.append(button(t(label), () => check(next, prepared), 'tg-bot-step'))
  }
  void check()
}

function topicMenu(parent) {
  if (parent.firstChild) {
    if (!telegramIdentity) parent.firstChild.refresh()
    return
  }
  const head = node('div', undefined, 'telegram-profile rail-heading')
  const account = button('', () => {
    telegramIdentity = null
    telegramSnapshot = null
    verifiedBots.clear()
    stored('deca.settings.' + connection.mode, '4')
    settingsPage()
    document.querySelector('[aria-controls="setting-4"]')?.click()
  }, 'telegram-account rail-identity')
  const label = node('strong', '', 'row-title')
  account.append(glyph('telegram'), label)
  head.refresh = () => telegramAccount().then(info => {
    if (!account.isConnected || !localTopics() || !info.title) return
    label.textContent = info.title
    account.title = info.username ? '@' + info.username : info.title
    if (info.avatar) account.firstChild.replaceWith(groupAvatar(info.avatar))
  })
  const menu = quickTelegram('controls', 'Manage Telegram', () => telegramManager())
  menu.classList.add('tg-manage')
  menu.setAttribute('aria-controls', 'telegram-view')
  head.append(account, menu)
  parent.prepend(head)
  head.refresh()
}

function telegramManager() {
  if (!localTopics()) return
  const dialog = telegramViews.get('manage')
  if (dialog) {
    activateTelegram('manage')
    return dialog.querySelector('.dialog-fields')
  }
  const view = telegramView('manage', 'tg-manager')
  const head = node('header', undefined, 'dialog-head')
  const create = button(t('Create group'), createTelegramGroup, 'topic-create')
  create.prepend(glyph('plus'))
  head.append(node('h2', t('Manage Telegram')), create)
  const body = node('div', undefined, 'dialog-fields')
  view.append(head, body)
  telegramPicker(null, null, null, nexusTopics, null, null, body)
  return body
}

function telegramActions(anchor, row, topic, data, manager, localArchive) {
  const previous = $('tg-action-menu')
  const expanded = anchor.getAttribute('aria-expanded') === 'true'
  previous?.dismiss()
  if (expanded || !localTopics()) return
  const menu = node('div', undefined, 'tg-actions tg-menu')
  menu.id = 'tg-action-menu'
  menu.setAttribute('popover', 'manual')
  menu.setAttribute('role', 'dialog')
  menu.setAttribute('aria-label', topic ? row.title + ' \u00b7 ' + topic.name : row.title)
  const events = new window.AbortController()
  const observer = new ResizeObserver(place)
  function place() {
    const rect = anchor.getBoundingClientRect()
    const { width, height } = menu.getBoundingClientRect()
    const left = rect.left - width - 5
    menu.style.left = Math.max(8, Math.min(left >= 8 ? left : rect.right - width, innerWidth - width - 8)) + 'px'
    menu.style.top = Math.max(8, Math.min(rect.top, innerHeight - height - 8)) + 'px'
  }
  menu.dismiss = () => {
    events.abort()
    observer.disconnect()
    anchor.setAttribute('aria-expanded', 'false')
    menu.remove()
  }
  const outside = event => {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) menu.dismiss()
  }
  const options = {signal:events.signal, capture:true}
  document.addEventListener('pointerdown', outside, options)
  document.addEventListener('focusin', outside, options)
  manager.addEventListener('scroll', menu.dismiss, options)
  window.addEventListener('resize', menu.dismiss, options)
  menu.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      menu.dismiss()
      anchor.focus({preventScroll:true})
    }
  }
  const actions = node('div', undefined, 'tg-choices')
  const note = manager.actionStatus
  const value = input('telegram-value')
  value.maxLength = 128
  const editor = node('form', undefined, 'tg-editor')
  const submit = node('button', '', 'primary')
  editor.hidden = true
  editor.append(value, submit, button(t('Cancel'), () => menu.dismiss()))
  let pending
  async function run(op) {
    if (!localTopics() || !menu.isConnected) return
    menu.dismiss()
    if (op === 'local') {
      localArchive()
      return
    }
    note.textContent = t('Checking Telegram\u2026')
    try {
      const result = await telegramChange({ action: 'manage', profile: data.profile, chat: row.chat, thread: topic?.thread || 0, op, title: value.value.trim()
      })
      if (!result.ok) {
        note.textContent = t(result.error === 'linked' ? 'Unlink the session before deleting or leaving.' :
          result.error === 'cancelled' ? 'Cancelled' : 'Not confirmed. Check your rights and refresh Telegram.')
        return
      }
      telegramSnapshot = null
      manager.parentElement?.reload()
    } catch { note.textContent = t('Not confirmed. Check your rights and refresh Telegram.') }
  }
  function add(op, name, field, danger = false) {
    const btn = button(t(name), () => {
      if (!field) return run(op)
      pending = op
      value.value = op === 'rename' ? row.title : op === 'renameTopic' ? topic.name : ''
      value.placeholder = t(field)
      value.setAttribute('aria-label', t(field))
      submit.textContent = t(name)
      actions.hidden = true
      editor.hidden = false
      value.focus()
      value.select()
    }, danger ? 'danger' : '')
    btn.dataset.action = op
    actions.append(btn)
  }
  editor.onsubmit = e => { e.preventDefault(); if (pending && value.value.trim()) void run(pending) }
  const groupSessions = telegramGroupSessions(row.chat, topic?.thread)
  if (groupSessions.length) actions.append(button(t('Media and files'), () => {
    menu.dismiss()
    openGallery(topic?.name || row.title, groupSessions)
  }))
  const pinned = currentPins().some(p => tgPinId(p,p.topic) === tgPinId(row,topic))
  actions.append(button(t(pinned ? 'Unpin from sidebar' : 'Pin to sidebar'), () => {
    menu.dismiss()
    changePin(row,topic,pinned)
  }, 'tg-pin-action'))
  if (topic) {
    if (manager.clickUp) {
      const forward = button('ClickUp \u2026', () => {
        const prompt = node('p', t('Redirect ClickUp notifications, including private messages, to {group} / {topic}? Everyone in the group can read them.',
          {group:row.title, topic:topic.name}))
        const cancel = button(t('Cancel'), () => menu.dismiss())
        const confirm = button(t('Confirm'), () => {
          if (!menu.isConnected || !localTopics()) return
          menu.dismiss()
          manager.forwardClickUp({chat:row.chat, thread:topic.thread}, destination)
        }, 'primary')
        menu.replaceChildren(prompt, cancel, confirm)
        cancel.focus()
      })
      let destination
      forward.dataset.action = 'clickup'
      forward.disabled = true
      actions.append(forward)
      manager.clickUp.then(current => {
        destination = current
        if (!current) forward.textContent = t('ClickUp unavailable. Refresh to retry.')
        else if (current.chat !== row.chat) forward.textContent = t('ClickUp is limited to the configured group.')
        else if (current.thread === topic.thread) forward.textContent = t('ClickUp forwards here')
        else if (topic.closed || topic.thread <= 1) forward.remove()
        else {
          forward.textContent = t('Forward ClickUp here')
          forward.disabled = false
        }
      })
    }
    add('local', localArchive.hidden ? 'Show topic in DECA' : 'Archive topic in DECA')
    add('renameTopic', 'Rename topic', 'Topic name')
    add(topic.closed ? 'reopenTopic' : 'closeTopic', topic.closed ? 'Reopen topic' : 'Close topic')
    add(topic.pinned ? 'unpinTopic' : 'pinTopic', topic.pinned ? 'Unpin topic' : 'Pin topic')
    if (topic.thread !== 1) add('deleteTopic', 'Delete topic and messages', null, true)
  } else {
    const archived = data.archived.includes(row.chat)
    if (row.forum || row.kind === 'groups') {
      actions.append(button(t('Connect Alfred'), () => {
        menu.dismiss()
        alfredDialog(row)
      }, 'tg-alfred-action'))
    }
    if (row.forum) add('addTopic', 'Add topic', 'Topic name')
    if (row.kind === 'groups') {
      add('rename', 'Rename group', 'Group name')
      if (row.chat.startsWith('-100')) {
        add('invite', 'Invite member', '@username')
        if (!row.forum) add('enableForum', 'Enable topics')
      }
    }
    add(archived ? 'restore' : 'archive', archived ? 'Unarchive chat' : 'Archive chat')
    add(row.pinned ? 'unpin' : 'pin', row.pinned ? 'Unpin chat' : 'Pin chat')
    add(row.muted ? 'unmute' : 'mute', row.muted ? 'Enable notifications' : 'Mute notifications')
    if (row.unread) add('read', 'Mark as read')
    if (['groups', 'broadcasts'].includes(row.kind)) add('leave', 'Leave group or channel', null, true)
    else if (!row.self) add('deleteChat', 'Delete chat for me', null, true)
  }
  menu.append(actions, editor)
  document.body.append(menu)
  menu.showPopover()
  anchor.setAttribute('aria-expanded', 'true')
  observer.observe(menu)
  place()
  actions.firstElementChild.focus({preventScroll:true})
}

function telegramPicker(where, thread, groups, topics, initial, created, manager) {
  const box = node('div', undefined, 'dialog-tree')
  if (manager) {
    manager.parentElement.reload = () => load(false)
    manager.append(node('div', undefined, 'tg-selected-group'))
    manager.recordBot = (chat, state) => {
      const row = rows.find(r => r.chat === chat)
      if (row) rememberBot(row, state)
    }
  }
  if (manager) manager.append(box)
  else {
    where.parentElement.before(box)
  }
  const search = input('chat-search')
  search.type = 'search'
  search.placeholder = t('Search chats and topics')
  search.setAttribute('aria-label', search.placeholder)
  const folders = node('div', undefined, 'dialog-folders')
  const list = node('div', undefined, 'dialog-chats')
  const note = node('small', t('Loading Telegram folders\u2026'), 'subtle')
  note.setAttribute('role', 'status')
  const refresh = button('', () => load(true))
  refresh.append(glyph('refresh'))
  refresh.title = t('Refresh')
  refresh.setAttribute('aria-label', refresh.title)
  const bar = node('div', undefined, 'dialog-search')
  bar.append(search, refresh)
  const botHost = node('div')
  box.append(bar, folders)
  if (manager) {
    const columns = node('div', undefined, 'tg-columns')
    for (const title of ['Group or topic', 'Alfred', 'Session']) columns.append(node('span', t(title)))
    box.append(columns)
  }
  box.append(list, note, botHost)
  if (manager) {
    const status = node('small', '', 'subtle')
    status.setAttribute('role', 'status')
    manager.actionStatus = status
    botHost.before(status)
    if (pluginEnabled('clickup')) {
      let saving = false
      manager.refreshClickUp = () => {
        if (saving) return
        manager.clickUp = clickUpDestination(api).catch(() => null)
        markClickUp()
      }
      manager.forwardClickUp = (next, previous) => {
        if (saving) return
        saving = true
        status.textContent = t('Saving\u2026')
        manager.clickUp = setClickUpDestination(api, next, previous).then(current => {
          status.textContent = t('ClickUp forwarding updated.')
          return current
        }).catch(() => {
          status.textContent = t('ClickUp forwarding could not be confirmed. Check the destination before retrying.')
          return clickUpDestination(api).catch(() => null)
        }).finally(() => { saving = false })
        markClickUp()
      }
    }
  }
  function markClickUp() {
    const request = manager?.clickUp
    if (!request) return
    request.then(current => {
      if (request !== manager.clickUp || !box.isConnected) return
      for (const badge of list.querySelectorAll('.tg-clickup')) {
        badge.hidden = !current || badge.dataset.destination !== current.chat + '/' + current.thread
      }
    })
  }
  let generation = 0
  let folder = 0
  let entries = []
  let rows = []
  let data
  let archiveKey
  let hidden = new Set()
  const folded = new Set()
  let limit = 50
  function rememberBot(row, state) {
    if (!data || !box.isConnected || !rows.includes(row)) return
    verifiedBots.set(data.profile + '/' + row.chat, {...state, checked:state.checked ?? Date.now()})
    if (manager) refreshBotRows()
  }
  function botLabel(chat) {
    const info = verifiedBots.get(data.profile + '/' + chat)
    return t(info?.present ? (info.ready ? 'Already added' : 'Topic permission required') :
      info?.canInvite === false ? 'No invite rights' : 'Connect Alfred')
  }
  function refreshBotRows() {
    for (const [i, entry] of entries.entries()) {
      if (!entry.accept) continue
      entry.rows = rows.filter(entry.accept)
      folders.children[i].textContent = entry.title + ' · ' + entry.rows.length
    }
    // Keep an open editor and its anchor intact during background membership checks.
    if ($('tg-action-menu')) {
      for (const bot of list.querySelectorAll('.tg-connect')) {
        bot.lastChild.textContent = botLabel(bot.previousElementSibling.dataset.chat)
      }
    } else draw()
  }
  async function verifyKnown(turn, candidates) {
    if (candidates.length) note.textContent = t('Checking Telegram\u2026')
    for (let start = 0; start < candidates.length; start += 12) {
      if (turn !== generation || !box.isConnected || !localTopics()) return
      const chats = candidates.slice(start, start + 12).map(row => row.chat)
      const checked = Date.now()
      const batch = api('telegram-tree', 'POST', {action:'alfred-status', chats}).catch(() => null)
      const requests = new Map()
      for (const chat of chats) {
        const key = data.profile + '/' + chat
        if (pendingBots.has(key)) continue
        const pending = batch.then(result => result?.states?.[chat])
        pendingBots.set(key, pending)
        requests.set(key, pending)
      }
      const result = await batch
      for (const [key, pending] of requests) if (pendingBots.get(key) === pending) pendingBots.delete(key)
      if (turn !== generation || !box.isConnected) return
      for (const chat of chats) {
        const state = result?.states?.[chat]
        const key = data.profile + '/' + chat
        if (typeof state?.present === 'boolean' && !(verifiedBots.get(key)?.checked > checked)) {
          verifiedBots.set(key, {...state, checked})
        }
      }
      refreshBotRows()
    }
    if (turn === generation && candidates.length) note.textContent = ''
  }
  function reset() {
    if (manager) return
    where.parentElement.closest('.dialog-fields').refreshBots = null
    botHost.replaceChildren()
    where.alfredReady = false
    where.selectedIndex = -1
    thread.replaceChildren()
    thread.onchange()
  }
  function pick(row, topic, control) {
    if (manager) {
      const key = row.chat + '/' + topic.thread
      const toggle = () => {
        if (hidden.has(key)) hidden.delete(key)
        else hidden.add(key)
        stored(archiveKey, JSON.stringify([...hidden]))
        const archive = entries.find(x => x.local)
        archive.rows = rows.filter(r => r.topics?.some(x => hidden.has(r.chat + '/' + x.thread)))
        folders.lastChild.textContent = archive.title + ' · ' + archive.rows.length
        draw()
      }
      toggle.hidden = hidden.has(key)
      return telegramActions(control, row, topic, data, manager, toggle)
    }
    where.value = row.chat
    const options = row.topics.map(x => [String(x.thread), x.name, x.closed])
    fill(thread, [...options, ['0', t('New topic')]], String(topic.thread))
    thread.onchange()
    for (const item of list.querySelectorAll('.tg-topic')) item.setAttribute('aria-pressed', String(item === control))
    note.textContent = row.title + '  /  ' + topic.name
    const check = () => alfredCheck(row, botHost, ready => {
      where.alfredReady = ready
      thread.onchange()
    }, rememberBot)
    where.parentElement.closest('.dialog-fields').refreshBots = () => {
      const info = verifiedBots.get(data.profile + '/' + row.chat)
      if (info && info.ready !== where.alfredReady) check()
    }
    check()
  }
  async function fetchTopics(row) {
    const turn = ++generation
    if (!manager) {
      reset()
      where.value = row.chat
      thread.replaceChildren()
      thread.onchange()
    }
    note.textContent = t('Loading topics\u2026')
    try {
      const response = await api('telegram-tree', 'POST', { action: 'topics', chat: row.chat })
      if (turn !== generation || !box.isConnected) return
      if (!Array.isArray(response.topics)) throw new Error()
      row.topics = response.topics
      note.textContent = row.title
      draw()
    } catch {
      if (turn !== generation || !box.isConnected) return
      if (!manager && groups.has(row.chat)) {
        thread.parentElement.hidden = false
        alfredCheck(row, botHost, ready => { where.alfredReady = ready; thread.onchange() })
        where.onchange()
      }
      note.textContent = t('Could not load all topics. Try again.')
    }
  }
  function sessionCell(row, topic) {
    const cell = node('div', undefined, 'tg-session-cell')
    if (!row.forum) {
      const session = localChatSessions()[row.chat]
      const local = sessions.find(s => s.session_id === session)
      if (availableSession(local)) cell.append(button(sessionTitle(local), () => openSidebarSession(local), 'tg-session-name'))
      else {
        const action = sessionAction(row, {thread:1,name:row.title}, {session}, false)
        if (action) cell.append(action)
      }
      return cell
    }
    const dest = topic || row.topics?.find(x => x.thread === 1) || {thread:1, name:'General'}
    if (!topic && row.topics?.some(x => x.thread === 1)) return cell
    const link = nexusTopics.find(r => r.chat === row.chat && r.thread === dest.thread)
    if (link) {
      const names = node('div', undefined, 'tg-session-names')
      for (const id of [link.session, ...(link.workers || [])]) {
        const session = sessions.find(s => s.session_id === id)
        const label = session ? sessionTitle(session) : id === link.session ? publicName(link.session_name) || id : id
        const open = button(label, () => selectTab({machine:'local', session:id}), 'tg-session-name')
        open.title = label
        names.append(open)
      }
      cell.append(names)
      if (link.binding) {
        const unlink = quickTelegram('link', 'Unlink session', () => editTopic(link))
        unlink.classList.add('topic-unlink')
        cell.append(unlink)
      }
    }
    const action = sessionAction(row, dest, link, false)
    if (action) cell.append(action)
    return cell
  }
  function draw() {
    if (!data) return
    if (manager) $('tg-action-menu')?.dismiss()
    const query = search.value.trim().toLocaleLowerCase()
    const local = entries[folder]?.local && !query
    const visible = (query ? rows : entries[folder]?.rows || []).filter(r =>
      r.title.toLocaleLowerCase().includes(query) || r.topics?.some(x => x.name.toLocaleLowerCase().includes(query)))
    const offset = list.scrollTop
    list.replaceChildren()
    for (const row of visible.slice(0, limit)) {
      const item = button('', () => {
        if (!row.forum) return telegramActions(item, row, null, data, manager)
        if (!row.topics) return fetchTopics(row)
        if (folded.has(row.chat)) folded.delete(row.chat)
        else folded.add(row.chat)
        draw()
      }, 'dialog-chat')
      item.disabled = !manager && !row.forum
      item.dataset.chat = row.chat
      const open = row.forum && !folded.has(row.chat)
      if (row.forum) item.setAttribute('aria-expanded', String(open))
      const avatar = row.avatar && /^(?:\/9j\/|iVBOR)[A-Za-z0-9+/=]+$/.test(row.avatar)
        ? groupAvatar(row.avatar) : node('span', Array.from(row.title)[0], 'dialog-initial')
      const count = row.topics?.length
      item.append(avatar, node('strong', row.title), node('small', row.forum ?
        (count ?? '') + (open ? '  \u25be' : '  \u25b8') : manager ? String(row.unread || '') : t('No forum topics')))
      if (manager || row.forum || row.kind === 'groups') {
        const line = node('div', undefined, 'tg-row')
        line.append(item)
        if (manager) {
          dragTelegramPin(item, row)
          const bot = node('span', botLabel(row.chat), 'tg-connect')
          bot.prepend(glyph('topic-alfred'))
          const actions = node('div', undefined, 'tg-inline-actions')
          line.append(row.forum || row.kind === 'groups' ? bot : node('span'),
            sessionCell(row, null), actions)
          actions.append(quickTelegram('more', 'More actions', event =>
            telegramActions(event.currentTarget, row, null, data, manager)))
        } else line.append(quickTelegram('topic-alfred', 'Connect Alfred', () => alfredDialog(row)))
        list.append(line)
      } else list.append(item)
      if (!open || !row.topics) continue
      const branch = node('div', undefined, 'tg-branch')
      const matches = row.title.toLocaleLowerCase().includes(query)
      const children = row.topics.filter(x => (matches || x.name.toLocaleLowerCase().includes(query)) &&
        (local ? hidden.has(row.chat + '/' + x.thread) : !hidden.has(row.chat + '/' + x.thread)))
      if (!manager && matches) children.push({ thread: 0, name: t('New topic') })
      for (const x of children) {
        const linked = (manager ? nexusTopics : topics).find(r => r.chat === row.chat && r.thread === x.thread)
        const control = button('', () => pick(row, x, control), 'tg-topic')
        control.disabled = !manager && !!x.closed
        control.dataset.thread = x.thread
        control.setAttribute('aria-pressed', String(!manager && where.value === row.chat && thread.value === String(x.thread)))
        const dot = node('i', x.thread ? '#' : '+')
        if (Number.isInteger(x.color)) dot.style.color = '#' + (x.color & 0xffffff).toString(16).padStart(6, '0')
        const session = linked && sessions.find(s => s.session_id === linked.session)
        control.append(dot, node('span', x.name), node('small', x.closed ? t('Closed') :
          manager ? '' : session ? sessionTitle(session) : linked ? t('Linked') : x.pinned ? t('Pinned') : ''))
        if (manager) {
          const line = node('div', undefined, 'tg-row')
          const actions = node('div', undefined, 'tg-inline-actions')
          dragTelegramPin(control, row, x)
          if (manager.clickUp) {
            const badge = node('span', 'ClickUp', 'tg-clickup')
            badge.dataset.destination = row.chat + '/' + x.thread
            badge.title = t('ClickUp forwards here')
            badge.hidden = true
            control.lastElementChild.append(badge)
          }
          line.append(control, node('span'), sessionCell(row, x), actions)
          actions.append(quickTelegram('more', 'More actions', event => pick(row, x, event.currentTarget)))
          branch.append(line)
        } else branch.append(control)
      }
      list.append(branch)
    }
    if (!visible.length) list.append(node('small', t('No matches'), 'subtle'))
    if (visible.length > limit) list.append(button(t('Show more'), () => { limit += 50; draw() }))
    Array.from(folders.children).forEach((tab, i) => tab.setAttribute('aria-pressed', String(!query && i === folder)))
    list.scrollTop = offset
    markClickUp()
  }
  async function load(force) {
    const turn = ++generation
    if (manager) {
      manager.actionStatus.textContent = ''
      manager.refreshClickUp?.()
    }
    refresh.disabled = true
    list.inert = true
    reset()
    note.textContent = t('Loading Telegram folders\u2026')
    try {
      const result = await telegramTree(force)
      if (turn !== generation || !box.isConnected) return
      if (!Array.isArray(result.rows)) throw new Error()
      data = result
      rows = data.rows.map(row => ({ ...row, profile:data.profile }))
      if (manager && pinRows()) {
        const ids = new Set(pinRows().map(p => p.chat))
        for (const row of rows) if (ids.has(row.chat)) pinDetails.set(row.chat, row)
        drawTelegram()
      }
      if (created && !rows.some(r => r.chat === created.chat)) rows.unshift(created)
      archiveKey = 'deca.hiddenTopics.' + data.profile
      try { hidden = new Set(JSON.parse(stored(archiveKey) || '[]')) } catch {}
      const byId = new Map(rows.map(r => [r.chat, r]))
      const archived = new Set(data.archived)
      const forums = rows.filter(r => r.forum)
      const active = rows.filter(r => !archived.has(r.chat))
      entries = [{ title: t('Forums'), rows: forums },
        { title: t('All chats'), rows: active },
        ...data.folders.map(f => ({ title: f.title, rows: f.ids.map(id => byId.get(id)).filter(Boolean) })),
        { title: t('Archive'), rows: rows.filter(r => archived.has(r.chat)) }]
      if (manager) entries.push({ title: t('Archived topics'), local: true,
        rows: forums.filter(r => r.topics?.some(x => hidden.has(r.chat + '/' + x.thread))) })
      if (manager) {
        const known = new Set(nexusTopics.map(r => String(r.chat)))
        const info = r => verifiedBots.get(data.profile + '/' + r.chat)
        const added = r => (r.forum || r.kind === 'groups') && (info(r)?.present ?? known.has(r.chat))
        const admins = r => (r.forum || r.kind === 'groups') && (info(r)?.admin ?? r.admin ?? r.can_manage)
        entries.splice(2, 0, {title:t('Already added'), accept:added, rows:rows.filter(added)},
          {title:t('My groups'), accept:admins, rows:rows.filter(admins)})
        const candidates = rows.filter(r => known.has(r.chat) || info(r)?.present)
        queueMicrotask(() => verifyKnown(turn, candidates.filter(r => force || !info(r)?.checked || Date.now() - info(r).checked > 15000)))
      }
      folder = Math.min(folder, entries.length - 1)
      folders.replaceChildren(...entries.map((f, i) => button(f.title + ' \u00b7 ' + f.rows.length, () => {
        folder = i
        search.value = ''
        limit = 50
        reset()
        draw()
        list.scrollTop = 0
        note.textContent = ''
      })))
      if (!manager) {
        fill(where, forums.map(r => [r.chat, r.title]), '')
        where.parentElement.hidden = thread.parentElement.hidden = true
        reset()
      }
      if (manager) manager.refreshBots = refreshBotRows
      note.textContent = manager ? '' : t('Choose a topic')
      draw()
      const preferred = forums.find(r => r.chat === initial)
      if (preferred && !force) {
        const el = Array.from(list.querySelectorAll('.dialog-chat')).find(x => x.dataset.chat === initial)
        el?.scrollIntoView?.({block:'start'})
        if (!preferred.topics) void fetchTopics(preferred)
      }
    } catch {
      if (!box.isConnected) return
      if (!manager && !rows.length) {
        where.alfredReady = null
        fill(where, [...groups], initial)
        where.onchange()
      }
      note.textContent = t('Check your Telegram sign-in in Settings.')
    } finally {
      refresh.disabled = false
      list.inert = false
    }
  }
  search.oninput = () => { limit = 50; folded.clear(); reset(); note.textContent = ''; draw(); list.scrollTop = 0 }
  search.onkeydown = e => { if (e.key === 'Enter') e.preventDefault() }
  void load(false)
}

let topicTemplate
function telegramRestore(title, ready) {
  const dialog = node('dialog', undefined, 'tg-actions')
  const head = node('header', undefined, 'dialog-head')
  head.append(node('h2', t('Restore session')), button('\u00d7', () => dialog.close()))
  const body = node('div', undefined, 'dialog-fields')
  const eligible = telegramRestorable()
  const status = node('small', eligible.length ? title : t('No sessions available to restore.'), 'subtle')
  body.append(status)
  for (const session of eligible) {
    const item = button(sessionTitle(session), async () => {
      if (dialog.inert || !localTopics()) return
      dialog.inert = true
      dialog.oncancel = e => e.preventDefault()
      status.textContent = t('Restoring session\u2026')
      try {
        const id = await restoreTelegramSession(session)
        dialog.close()
        if (localTopics()) ready(id)
      } catch (error) { status.textContent = error.message }
      finally { dialog.inert = false; dialog.oncancel = null }
    }, 'tg-restore-session')
    item.title = session.cwd || sessionTitle(session)
    body.append(item)
  }
  dialog.append(head, body)
  dialog.onclose = () => dialog.remove()
  document.body.append(dialog)
  presentTool('telegram-restore', 'Restore session', 'telegram', dialog)
}

function editTopic(unlink, chat, preferred, created, destination) {
  if (!localTopics() || nexusUnavailable) return
  if (!unlink && telegramViews.has('link')) {
    const view = telegramViews.get('link')
    activateTelegram('link')
    if ((!created && !preferred && !chat) || view.querySelector('form').inert) return
    view.remove()
  }
  if (!topicTemplate) {
    topicTemplate = $('topic-dialog')
    topicTemplate.remove()
  }
  const dialog = unlink ? topicTemplate.cloneNode(true) : telegramView('link', 'tg-link')
  if (!unlink) dialog.append(topicTemplate.firstElementChild.cloneNode(true))
  const fields = new Map([...dialog.querySelectorAll('[id]')].map(el => [el.id, el]))
  if (unlink) {
    if (telegramViews.has('link')) {
      for (const el of fields.values()) el.id = 'unlink-' + el.id
      dialog.setAttribute('aria-labelledby', 'unlink-topic-heading')
    }
    dialog.onclose = () => dialog.remove()
    document.body.append(dialog)
  }
  const dismiss = () => {
    if (unlink) { dialog.close(); dialog.remove() }
    else if (telegramViews.get('link') === dialog) finishTelegramTool('link')
  }
  const form = fields.get('topic-form'), save = fields.get('topic-save')
  const who = fields.get('topic-session'), where = fields.get('topic-chat'), thread = fields.get('topic-thread')
  const name = fields.get('topic-title'), replace = fields.get('topic-replace').querySelector('input')
  const topics = nexusTopics.slice()
  const available = sessions.filter(s => canUseTerminal(s, target) && !s.alfred_private &&
    !topics.some(r => r.session === s.session_id || r.workers?.includes(s.session_id)))
  const groups = new Map(topics.map(r => [r.chat, r.chat_title || r.chat]))
  dialog.querySelector('.dialog-tree')?.remove()
  where.parentElement.hidden = thread.parentElement.hidden = false
  const current = () => topics.find(r => r.chat === where.value && String(r.thread) === thread.value)
  fields.get('topic-options').hidden = Boolean(unlink)
  fields.get('topic-heading').textContent = save.textContent = t(unlink ? 'Unlink session' : 'Link session')
  fields.get('topic-error').textContent = ''
  fields.get('topic-summary').textContent = unlink ? routeLabel(unlink) + ' · ' +
    (sessionTitle(sessions.find(s => s.session_id === unlink.session) || {session_id: unlink.session})) : 'Telegram · Alfred'
  fill(who, available.map(s => [s.session_id, sessionTitle(s)]), preferred || active?.session_id)
  fill(where, [...groups], chat)
  where.alfredReady = null
  let preparation, prepareTimer
  const binding = () => ({ chat: where.value, thread: Number(thread.value), session: who.value, name: name.value.trim() })
  const viaPersonal = () => !unlink && !current() && (!groups.has(where.value) || Number(thread.value) > 1)
  const update = () => {
    const previous = current()
    fields.get('topic-label').hidden = thread.value !== '0'
    fields.get('topic-replace').hidden = !previous
    save.disabled = unlink ? !unlink.binding : where.alfredReady === false || !who.value || !where.value || !thread.value ||
      (thread.value === '0' && !name.value.trim()) || Boolean(previous && !replace.checked)
    clearTimeout(prepareTimer)
    preparation = null
    if (desktop() && !save.disabled && where.alfredReady && viaPersonal()) {
      prepareTimer = setTimeout(() => {
        if (!dialog.isConnected || dialog.hidden || form.inert || !localTopics()) return
        const request = {action:'bind', ...binding()}
        preparation = {
          key: JSON.stringify(request),
          preview: telegramPreview(request).catch(() => null)
        }
      }, 300)
    }
    const former = pastTopics().reverse().find(r => r.session === who.value)
    fields.get('topic-note').textContent = unlink ? t('Delivery stops. The session and Telegram topic stay open.') :
      !available.length ? t('No free running sessions.') : !where.value ? t('Choose a forum group') :
      !thread.value ? t('Choose a topic') : viaPersonal() ? t('Participants will see the command after you confirm.') :
      previous ? t('Current manager') + ' · ' + (sessions.find(s => s.session_id === previous.session)?.name || previous.session) :
      thread.value === '0' ? t('Alfred will create a new topic.') : t('Replies will go to General.')
    if (!unlink && who.value && !where.parentElement.hidden && (former || !groups.size)) {
      fields.get('topic-note').append(node('span', t('To use an existing unlinked topic, send this command there:')),
        node('code', '/project_manager ' + who.value))
    }
  }
  where.onchange = () => {
    const list = topics.filter(r => r.chat === where.value)
    fill(thread, [['0', t('New topic')], ...(!list.some(r => r.thread === 1) ? [['1', 'General']] : []),
      ...list.map(r => [String(r.thread), publicName(r.name) + ' · ' + t('Linked')])])
    thread.onchange()
  }
  thread.onchange = () => { replace.checked = false; update() }
  who.onchange = () => {
    const s = available.find(s => s.session_id === who.value)
    name.value = s ? sessionTitle(s).slice(0, 128) : ''
    replace.checked = false
    update()
  }
  name.oninput = replace.onchange = update
  where.onchange()
  who.onchange()
  fields.get('topic-cancel').onclick = () => dismiss()
  form.onsubmit = async event => {
    event.preventDefault()
    if (save.disabled || !localTopics() || form.inert) return
    const previous = current()
    const personal = viaPersonal()
    const data = unlink ? { chat: unlink.chat, thread: unlink.thread, session: unlink.session, binding: unlink.binding } :
      binding()
    clearTimeout(prepareTimer)
    const request = {action:'bind', ...data}
    const prepared = preparation?.key === JSON.stringify(request) ? preparation.preview : null
    preparation = null
    form.inert = true
    dialog.oncancel = e => e.preventDefault()
    fields.get('topic-error').textContent = ''
    try {
      if (!unlink && !personal) {
        const state = await api('telegram-tree', 'POST', { action: 'alfred-status', chat: data.chat })
        if (!state.ready) throw new Error(t('Check the connection to Alfred.'))
      }
      if (!unlink && data.thread) {
        const fresh = await onTarget('local', 'nexus')
        const row = fresh.topics.find(r => r.chat === data.chat && r.thread === data.thread)
        if (row?.session !== previous?.session || row?.binding !== previous?.binding) throw new Error(t('Topic changed. Reopen the dialog.'))
      }
      const result = personal ? await telegramChange(request, prepared) :
        await onTarget('local', unlink ? 'nexus/unlink' : 'nexus', 'POST', data)
      if (result?.error === 'cancelled') throw new Error(t('Cancelled'))
      if (personal ? !result?.bound : unlink ? !result?.unlinked : result?.session !== data.session) throw new Error(t('Check the connection to Alfred.'))
      telegramSnapshot = null
      if (unlink || previous) rememberTopics([unlink || previous])
      dismiss()
      await sessionRequests.get('local')
      if (target === 'local') {
        await refreshSessions()
        telegramViews.get('manage')?.querySelector('.dialog-fields')?.refreshBots?.()
        if (!unlink && page !== 'telegram' && target === 'local' && browsers.has(target)) browse(data.chat)
      }
    } catch (error) {
      fields.get('topic-error').textContent = error.message
    } finally {
      form.inert = false
      dialog.oncancel = null
    }
  }
  if (unlink) presentTool('telegram-unlink', 'Unlink session', 'telegram', dialog)
  else if (destination) {
    const {row, topic} = destination
    fields.get('topic-summary').textContent = row.title + ' / ' + topic.name
    fill(where, [[row.chat, row.title]], row.chat)
    fill(thread, [[String(topic.thread), topic.name]], String(topic.thread))
    where.parentElement.hidden = thread.parentElement.hidden = true
    if (preferred && who.value !== preferred) {
      who.selectedIndex = -1
      fields.get('topic-error').textContent = t('Session unavailable. Refresh and try again.')
    }
    const host = node('div', undefined, 'tg-destination')
    const alternatives = node('div', undefined, 'tg-session-options')
    const ready = id => editTopic(null,row.chat,id,null,{row,topic})
    alternatives.append(button(t('Create session'), () => startTelegramSession(row, topic, ready)))
    if (telegramRestorable().length) alternatives.append(button(t('Restore session'), () => telegramRestore(row.title, ready)))
    fields.get('topic-options').append(alternatives)
    fields.get('topic-options').prepend(host)
    alfredCheck(row, host, ready => { where.alfredReady = ready; thread.onchange() },
      (item, state) => telegramViews.get('manage')?.querySelector('.dialog-fields')?.recordBot?.(item.chat, state))
  }
  else telegramPicker(where, thread, groups, topics, chat, created)
}

function groupAvatar(avatar) {
  if (!avatar) return glyph('rail-people')
  const photo = node('img')
  photo.alt = ''
  photo.draggable = false
  photo.onerror = () => photo.replaceWith(glyph('rail-people'))
  const format = avatar.startsWith('iVBOR') ? 'png' : 'jpeg'
  photo.src = 'data:image/' + format + ';base64,' + avatar
  return photo
}

function telegramGroupSessions(chat, thread) {
  const ids = new Set(nexusTopics.filter(r => r.chat === chat && (!thread || r.thread === thread))
    .flatMap(r => [r.session, ...(r.workers || [])]))
  if (!thread || thread === 1) ids.add(localChatSessions()[chat])
  return sessions.filter(s => ids.has(s.session_id))
}
function telegramChats() {
  const chats = new Map()
  for (const topic of nexusTopics) {
    if (!topic.chat || !topic.session) continue
    if (!chats.has(topic.chat)) chats.set(topic.chat, { topics: [], name: '' })
    const group = chats.get(topic.chat)
    if (topic.chat_title) group.name = topic.chat_title
    if (typeof topic.chat_avatar === 'string' && /^(?:\/9j\/|iVBORw0KGgo)[A-Za-z0-9+/=]+$/.test(topic.chat_avatar)) group.avatar = topic.chat_avatar
    group.topics.push(topic)
  }
  return chats
}

// Pins are local navigation preferences. Only explicit link confirmation changes delivery.
const tgPinKey = 'deca.telegram.pins.v1'
const tgLocalKey = 'deca.telegram.local-sessions.v1'
const tgPinId = (row, topic) => String(row.chat) + (topic ? '/' + topic.thread : '')
function pinRows() {
  try {
    const saved = JSON.parse(stored(tgPinKey))
    if (Array.isArray(saved)) return saved
  } catch {}
  return null
}
function tgPin(row, topic) {
  return {chat:String(row.chat), title:row.title, forum:!!row.forum,
    topic:topic && {thread:topic.thread, name:topic.name, closed:!!topic.closed}}
}
function currentPins() {
  return pinRows() ?? Array.from(telegramChats(), ([chat, group]) =>
    tgPin({chat, title:group.name, forum:true}))
}
const pinDetails = new Map()
function dragTelegramPin(element, row, topic) {
  pinSource(element, () => changePin(row,topic), () =>
    currentPins().some(p => tgPinId(p,p.topic) === tgPinId(row,topic)) && (() => changePin(row,topic,true)))
}
function changePin(row, topic, remove = false) {
  if (!localTopics()) return
  const key = tgPinId(row,topic)
  const pins = currentPins().filter(p => tgPinId(p,p.topic) !== key)
  if (!remove) pins.unshift(tgPin(row,topic))
  stored(tgPinKey, JSON.stringify(pins))
  if (!remove) {
    pinDetails.set(String(row.chat), row)
    browse('')
    if (row.forum && !topic && !row.topics) loadPinnedTopics(row)
  } else drawTelegram()
}
async function loadPinnedTopics(row) {
  if (!localTopics() || row.pending) return
  row.pending = true
  try {
    const result = await api('telegram-tree','POST',{action:'topics',chat:row.chat})
    if (Array.isArray(result.topics)) row.topics = result.topics
  } catch { /* Preserve linked topics while offline. */ }
  finally { row.pending = false }
  if (localTopics()) drawTelegram()
}
function localChatSessions() {
  try { return JSON.parse(stored(tgLocalKey)) || {} } catch { return {} }
}
function pinnedChats() {
  const linked = telegramChats()
  const pins = localTopics() && pinRows()
  if (!pins) return linked
  const result = new Map()
  for (const pin of pins) {
    const row = pinDetails.get(pin.chat) || pin
    const group = linked.get(pin.chat)
    const key = tgPinId(pin, pin.topic)
    const name = pin.topic?.name || row.title || group?.name
    const topics = new Map()
    const add = x => topics.set(x.thread, {...x,chat:pin.chat,chat_title:row.title})
    if (pin.topic) add(pin.topic)
    else if (pin.forum) {
      add({thread:1,name:'General'})
      for (const x of row.topics || []) add(x)
    } else add({thread:1,name,session:localChatSessions()[pin.chat]})
    for (const x of group?.topics || []) {
      if (!pin.topic || x.thread === pin.topic.thread) add({...topics.get(x.thread), ...x})
    }
    result.set(key, { name, row, pin, avatar:row.avatar || group?.avatar, topics:[...topics.values()] })
  }
  return result
}
function availableSession(session) {
  return session && !session.detached && session.status !== 'ended'
}
function sessionAction(row, topic, link, compact) {
  if (!localTopics() || nexusUnavailable || topic.closed || !allowWork('local')) return
  const current = sessions.find(s => s.session_id === link?.session)
  const live = availableSession(current)
  if (live && compact) return
  const restore = current && (canContinueCodex(current,'local') || canRestoreOwned(current,'local'))
  const title = row.title + ' / ' + topic.name
  function ready(id) {
    if (!localTopics()) return
    if (!row.forum) {
      stored(tgLocalKey, JSON.stringify({...localChatSessions(), [row.chat]:id}))
      changePin(row)
      selectTab({machine:'local',session:id})
    } else if (link?.session && id === link.session) {
      selectTab({machine:'local',session:id})
    } else editTopic(null,row.chat,id,null,{row,topic})
  }
  const create = () => startTelegramSession(row, topic, ready)
  const label = restore ? 'Restore session' : !live && (compact || link?.session || !row.forum) ? 'Create session' : 'Add session'
  const action = button('', async () => {
    if (action.disabled) return
    if (restore) {
      action.disabled = true
      try {
        const result = await restoreLocalSession(current)
        await refreshTelegramSessions()
        ready(result.session_id)
      } catch (error) { void reviewAction(error.message, true) }
      finally { action.disabled = false }
    } else if (label === 'Create session') create()
    else ready()
  }, compact ? 'icon tg-recover' : 'icon tg-quick')
  action.append(glyph(restore ? 'session-restore' : label === 'Create session' ? 'session-create' : 'plus'))
  action.title = t(label) + ' · ' + title
  action.setAttribute('aria-label', t(label))
  return action
}

function drawTelegram() {
  if (sidebarDrag || projectDrag) return
  const phone = connection.mode === 'phone'
  const selected = phone || !pluginEnabled('telegram') ? null : browsers.get(target)
  const telegram = selected != null
  const modes = $('sidebar-modes')
  if (!modes.dataset.sorted || modes.dataset.sorted !== target) orderSidebar(modes, ['modes'], [...modes.children].map(row => ({ row, id: row.id })))
  modes.dataset.sorted = target
  modes.hidden = phone || !pluginEnabled('telegram')
  $('telegram-section').hidden = !telegram
  $('project-browser').hidden = telegram
  $('telegram-toggle').setAttribute('aria-pressed', String(telegram))
  $('projects-mode').setAttribute('aria-pressed', String(!telegram))
  if (drawer && (drawer.machine !== target || drawer.group !== selected)) cancelDrawer()
  if (!telegram) {
    $('workspace').classList.remove('show-chats')
    $('telegram-panel').hidden = true
    $('telegram-list').replaceChildren()
    $('telegram-rows').replaceChildren()
    return
  }
  const byID = new Map(sessions.map(s => [s.session_id, s]))
  const chats = pinnedChats()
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
    const row = button('', () => openSidebarSession(alfred), 'telegram-group alfred-chat')
    row.title = name + ' · ' + t('Private chat')
    row.setAttribute('aria-label', row.title)
    row.dataset.sessionId = alfred.session_id
    if (page === 'session' && activeMachine === target && active?.session_id === alfred.session_id) row.setAttribute('aria-current', 'page')
    const avatar = node('span', undefined, 'topic-avatar')
    avatar.append(glyph('topic-alfred'), modelBadge(alfred, alfred.agent || 'codex'))
    row.append(avatar)
    const health = sessionHealth(alfred)
    const pill = node('span', healthLabel(health), 'session-pill')
    pill.dataset.health = health
    row.append(node('span', name, 'row-title'), pill)
    sidebarActivity(row, alfred)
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
      const main = topic.session ? linked(topic.session, label) : node('strong', label, 'row-title')
      const row = group.row || {chat:topic.chat, title, forum:true}
      const recovery = sessionAction(row, topic, topic, true)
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
      if (recovery) header.append(recovery)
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
            slideIn(list, 0, -3, 'branch')
          }
          toggle.setAttribute('aria-expanded', String(!list.hidden))
          if (!search) stored(key, list.hidden ? 'closed' : 'open')
        }, 'children-toggle')
        list.hidden = !search && stored(key) !== 'open'
        toggle.setAttribute('aria-expanded', String(!list.hidden))
        toggle.setAttribute('aria-label', t('Subagents') + ' · ' + label)
        toggle.append(glyph('disclosure'))
        toggle.draggable = false
        header.prepend(toggle)
        branch.append(list)
      }
      visible.push({ row: branch, handle: header, id: String(topic.thread) })
    }
    if (!count && chat !== selected && (!group.pin || search)) continue
    const folder = button('', () => {
      if (group.pin?.forum && !group.pin.topic && !group.row.topics) {
        pinDetails.set(group.row.chat, group.row)
        loadPinnedTopics(group.row)
      }
      const only = group.topics[0]
      if (group.pin && (!group.pin.forum || group.pin.topic) && availableSession(byID.get(only?.session))) {
        openSidebarSession(byID.get(only.session))
        return
      }
      browse(chat)
    }, 'telegram-group')
    folder.title = title
    folder.dataset.chat = chat
    folder.setAttribute('aria-label', title)
    folder.setAttribute('aria-pressed', String(chat === selected))
    folder.append(group.pin?.topic ? topicAvatar(group.pin.topic, title, null, chat) : groupAvatar(group.avatar))
    if (localTopics()) folder.oncontextmenu = async e => {
      e.preventDefault()
      const pin = group.pin || {chat, title, forum:true}
      if (await reviewAction(t('Unpin from sidebar') + ' · ' + title + '?')) changePin(pin, pin.topic, true)
    }
    folder.append(node('span', title, 'row-title'), node('span', String(count), 'group-count'))
    const pin = group.pin || {chat, title, forum:true}
    groups.push({ row: folder, id: String(chat), remove:localTopics() ? () => changePin(pin, pin.topic, true) : null })
  }
  $('telegram-panel').querySelector('.open-gallery')?.remove()
  if (current) {
    const groupItems = telegramGroupSessions(current.pin?.chat || selected, current.pin?.topic?.thread)
    if (groupItems.length) $('telegram-count').before(galleryButton(() => openGallery(current.name, groupItems)))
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
  $('telegram-rows').replaceChildren()
  orderSidebar($('telegram-rows'), ['groups'], groups)
  $('telegram-profile-host').hidden = !localTopics()
  if (localTopics()) topicMenu($('telegram-profile-host'))
  $('telegram-groups').scrollTop = scrollTop
  if (!groups.length) $('telegram-rows').append(node('p', empty, 'subtle'))
}

function drawSessions() {
  if (projectDrag?.machine === target || pinDrag || sidebarDrag) return
  drawTelegram()
  const list = $('session-list')
  const groups = workspaceProjects()
  const owners = projectOwners(groups)
  const layout = projectLayout()
  const pinned = groups.filter(({project}) => !layout.hidden.includes(project.id))
  for (const session of sessions) {
    if (session.status !== 'ended' && !session.detached) ownerOf(session, owners)?.sessions.push(session)
  }
  const includes = (value) => String(value || '').toLocaleLowerCase().includes(search)
  const matching = (items) => items.filter((session) => [sessionTitle(session), session.cwd, agentName(session)].some(includes))
  const controls = []
  let inside
  const drill = !search && stored(projectPrefs() + '.inside')
  const ordered = pinned.toSorted((a, b) => layout.order.indexOf(a.project.id) - layout.order.indexOf(b.project.id))
  for (const { project, sessions } of ordered) {
    const items = includes(project.name) || includes(project.root) ? sessions : matching(sessions)
    if (search && !includes(project.name) && !includes(project.root) && !includes(project.team_name) && !items.length) continue
    const group = sidebarGroup(project.id, project.name, 'folder', includes(project.team_name) ? sessions : items, items.length > 0, project)
    group.querySelector('.group-count').textContent = String(sessions.length)
    const selected = drill === String(project.id)
    const handle = group.querySelector('.project-handle')
    handle.dataset.project = String(project.id)
    handle.setAttribute('aria-current', selected ? 'page' : 'false')
    handle.setAttribute('aria-controls', 'project-panel')
    if (selected) inside = {project, content: group.querySelector('.group-sessions')}
    group.open = !!search
    controls.push(group)
  }
  projectDrop($('projects-heading'), (id) => orderProject(id, null, false))
  const archived = archivedSessions(target)
  const latest = sessions.filter(s => s.status !== 'ended' || !archived.has(s.session_id)).slice(0, 4)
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
        if (current) openSidebarSession(current)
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
  const working = pinned.filter((group) => group.sessions.some((session) => sessionHealth(session) === 'working')).length
  const lowerBound = incompleteSessions && working < pinned.length ? '+' : ''
  $('project-count').textContent = working + lowerBound + ' / ' + pinned.length
  $('project-count').title = t('{working} working of {total} projects', { working: working + lowerBound, total: pinned.length })
  $('project-count').setAttribute('aria-label', $('project-count').title)
  const pane = $('project-panel')
  const detail = $('project-sessions')
  const groupsTop = $('project-groups').scrollTop
  const position = detail.dataset.project === drill ? detail.scrollTop : 0
  $('project-browser').classList.toggle('inside', !!inside)
  pane.hidden = !inside
  if (inside) {
    $('inside-title').textContent = inside.project.name
    $('inside-edit').onclick = () => customizeProject(inside.project)
    detail.dataset.project = drill
    detail.replaceChildren(inside.content)
    detail.scrollTop = position
  } else {
    stopProjectDrawer()
    detail.replaceChildren()
    delete detail.dataset.project
  }
  if (!search && !pinned.length) {
    list.replaceChildren()
  } else list.replaceChildren(...(controls.length ? controls : [
    node('p', search ? t('No matching projects or sessions.') : t('No projects or sessions yet.'), 'subtle'),
  ]))
  $('project-groups').scrollTop = groupsTop
}

$('target').onchange = () => changeTarget($('target').value)
$('retry').onclick = connect
$('setup-guide').textContent = t('Setup guide')
$('setup-guide').onclick = async () => {
  await openGuide({ api, node, button, glyph })
  await connect()
}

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
  projectSnapshot = projectTeams = null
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

let telegramLaunchReady, telegramDestination
function startTelegramSession(row, topic, onReady) {
  const name = topic.thread === 1 ? row.title : topic.name
  if (localTopics()) return launch(null, { name, onReady, chat:row.chat, thread:topic.thread })
}

async function refreshTelegramSessions() {
  // A poll that started before the launch may still have the old list.
  await sessionRequests.get('local')
  if (localTopics()) await refreshSessions()
}

function sessionAgentEnabled({ agent = 'claude', subscription }) {
  if (isAgy(agent)) return pluginEnabled('agy')
  if (subscription === 'kimi') return pluginEnabled('kimi')
  return !['claude', 'codex', 'kimi'].includes(agent) || pluginEnabled(agent)
}

function launchEnabled(backend) {
  return isAgy(backend) ? !telegramLaunchReady && desktop() && pluginEnabled('agy') :
    ['claude', 'codex', 'kimi'].includes(backend) && pluginEnabled(backend)
}

async function launch(project, telegram) {
  if (!allowWork() || launchBusy) return
  $('launch-form').reset()
  telegramLaunchReady = telegram?.onReady
  telegramDestination = telegram && {chat: String(telegram.chat), thread: Number(telegram.thread)}
  $('launch-project').disabled = !!telegram
  const name = $('launch-form').elements.namedItem('name')
  name.required = Boolean(telegram)
  if (telegram) name.value = publicName(telegram.name).slice(0, name.maxLength)
  const preferred = stored('deca.agent')
  for (const option of $('backend').options) option.disabled = !launchEnabled(option.value)
  const enabled = ['claude', 'codex', 'kimi', 'antigravity'].filter(launchEnabled)
  $('backend').value = enabled.includes(preferred) ? preferred : enabled[0] || ''
  for (const pick of $('agent-types').children) pick.hidden = !launchEnabled(pick.dataset.backend)
  if (!enabled.length) {
    const status = $('backend-status')
    status.textContent = t('Enable an agent in Plugins first.')
    for (const field of status.parentElement.children) field.hidden = field !== status
    $('launch-submit').disabled = true
    presentTool('new-agent', 'New agent', 'terminal', $('launch-dialog'))
    return
  }
  $('launch-extra').open = false
  $('launch-machine').disabled = Boolean(telegram)
  fill($('launch-machine'), telegram ? [['local', t('This computer')]] : machineOptions(), target)
  $('launch-form').querySelector('.error').textContent = ''
  presentTool('new-agent', 'New agent', 'terminal', $('launch-dialog'))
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
    signInAgents.length || pluginEnabled('kimi') ? onTarget(machine, 'subscriptions') : null,
    onTarget(machine, 'settings'),
    connection.mode === 'phone' || telegramLaunchReady || !pluginEnabled('telegram') ? null : onTarget(machine, 'nexus'),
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
  if (telegramLaunchReady) {
    folder.value = ['Telegram', telegramDestination.chat, telegramDestination.thread].join('/')
    launchProjects = []
  }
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
  launchOptions()
  if (!project) return
  const paths = projectFolders(project, machine)
  fill($('launch-worktree'), paths.map(path => [path, path]))
  $('worktrees').hidden = paths.length < 2
  if (!desktop()) {
    const result = await onTarget(machine, 'projects/' + encode(projectId) + '/worktrees').catch(() => null)
    if ($('launch-machine').value !== machine || $('launch-project').value !== projectId) return
    const extra = (result?.worktrees || []).filter(x => x.path && !paths.includes(x.path))
    for (const item of extra) $('launch-worktree').append(new Option(item.branch || item.path, item.path))
    if (extra.length) $('worktrees').hidden = false
  }
}

function launchOptions() {
  const backend = $('backend').value
  const agy = isAgy(backend)
  $('model-field').parentElement.hidden = agy
  $('permissions').parentElement.hidden = $('permissions').disabled = agy
  if (agy) {
    $('launch-nexus').value = ''
    $('launch-topic-field').hidden = true
  }
  const chooser = $('launch-subscription')
  const choices = launchAccounts.filter((item) => item.agent === backend)
  const preferred = choices.find((item) => item.preferred)?.id || 'default'
  fill(chooser, choices.map((item) => [item.id, accountLabel(item)]), preferred)
  chooser.disabled = !choices.length
  $('subscription-field').hidden = chooser.disabled
  for (const pick of $('agent-types').children) pick.setAttribute('aria-pressed', String(pick.dataset.backend === backend))
  $('subagents-field').hidden = backend !== 'claude'
  $('launch-extra').hidden = agy || (backend !== 'claude' && $('launch-nexus-field').hidden)
  const entry = catalog.find((agent) => agent.id === (agy ? agyAgent : backend === 'kimi' ? 'claude' : backend))
  const available = launchEnabled(backend) && entry?.ready && (backend !== 'kimi' || kimi) && (!agy || $('launch-machine').value === 'local')
  $('agy-login').hidden = !agy || !available
  const modelOptions = backend === 'kimi' ? kimiModels : (entry?.models || []).map((model) => [model.id, model.label, model.refused])
  const fallbackModels = backend === 'claude' ? claudeModels : []
  fill($('model'), [['', t('Default') + (backend !== 'kimi' && entry?.default ? ' · ' + entry.default : '')],
    ...(modelOptions.length ? modelOptions : fallbackModels)])
  $('model').disabled = agy || !available
  fill($('effort'), [['', t('Default') + (entry?.effort_default ? ' · ' + entry.effort_default : '')],
    ...(entry?.efforts || []).map((effort) => [effort, effort])])
  $('effort').disabled = agy || !available || !entry?.efforts?.length
  $('effort-field').hidden = !entry?.efforts?.length
  fill($('subagents'), [['', t('Follow the session')], ['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']])
  $('subagents').disabled = backend !== 'claude'
  if (backend !== 'claude') fill($('subagents'), [['', backend === 'kimi' ? t('Kimi provider default') : t('Set by Codex')]])
  const scoped = Boolean($('launch-project').value || telegramLaunchReady) && desktop()
  $('launch-folder').readOnly = scoped
  $('browse-folder').disabled = scoped
  if (scoped && !agy) $('permissions').disabled = true
  const defaultMode = launchSettings && (launchSettings.spawn_permission_mode || 'acceptEdits')
  const modes = permissions(backend).slice(1)
  const currentMode = $('permissions').value
  const knownMode = modes.some(([mode]) => mode === defaultMode)
  modes.unshift(['', t('Choose permissions')])
  fill($('permissions'), modes, currentMode || (knownMode ? defaultMode : ''))
  if (scoped && !agy) fill($('permissions'), [['acceptEdits', t('Project folders only')]])
  updateBypass()
  $('launch-submit').disabled = (scoped && agy) || launchBusy || !launchLoaded || !available || !allowWork($('launch-machine').value)
  $('backend-status').textContent = !launchLoaded ? t('Reading the selected computer’s agent catalog…') :
    !allowWork($('launch-machine').value) ? t('This connection does not currently have control.') :
    backend === 'kimi' && !kimi ? t('Configure a Kimi key on this computer.') :
    !available ? (entry?.setup?.text || t('This backend is unavailable on the selected computer.')) :
    scoped ? t(agy ? 'Project protection requires desktop Claude Code or Codex.' :
      backend === 'codex' ? 'Codex limits writes to the project. Other files may still be readable.' :
      'Claude restricted mode confines file tools to the project and turns off shell commands.') :
    agy ? t('Opens agy in the terminal. Sign in and choose the model in Antigravity.') :
    backend === 'kimi' ? t('Kimi runs through Claude Code using its Kimi subscription.') : ''
}

function updateBypass() {
  $('bypass-confirm').hidden = resolvedPermission() !== 'bypassPermissions'
  $('confirm-bypass').required = !$('bypass-confirm').hidden
  if ($('bypass-confirm').hidden) $('confirm-bypass').checked = false
}

function resolvedPermission() {
  return $('permissions').disabled && isAgy($('backend').value) ? '' : $('permissions').value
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
    if (request !== folderRequest || !path || !(field.closest('dialog')?.open || field.closest('.orbit-media:not([hidden])')?.isConnected)) return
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
  presentTool('folders', 'Folders', 'folder', dialog)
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
      await onTarget(machine, 'projects', 'POST', payload)
      if (target !== machine || !dialog.open) return
      dialog.close()
      projectsPage('', true)
    } catch (error) { form.querySelector('.error').textContent = translatedError(error.message) }
    finally { submit.disabled = false }
  }
  presentTool('project-create', 'Add project', 'projects-paper', dialog)
}
$('project-add').onclick = () => projectDialog()
for (const option of $('backend').options) {
  const pick = button(option.text, () => {
    if (!launchEnabled(option.value)) return
    $('backend').value = option.value
    stored('deca.agent', option.value)
    launchOptions()
  })
  pick.dataset.backend = option.value
  pick.prepend(isAgy(option.value) ? agentMark(option.value) : glyph(['claude', 'codex'].includes(option.value) ? option.value : 'terminal'))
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
$('agy-login').onclick = () => {
  if (launchEnabled(agyAgent) && !$('agy-login').hidden) window.ipc.postMessage('sign-in:antigravity:default')
}
$('backend').onchange = launchOptions
$('permissions').onchange = updateBypass
$('browse-folder').onclick = () => chooseFolder($('launch-machine').value, $('launch-folder'))
$('launch-folder').oninput = () => {
  const project = ownerOf({ cwd: $('launch-folder').value }, projectOwners(launchProjects.map((project) => ({ project, root: folderKey(project.root) }))))
  $('launch-project').value = String(project?.project.id || '')
  $('worktrees').hidden = true
  launchOptions()
}
for (const close of $('launch-dialog').querySelectorAll('.close')) close.onclick = () => $('launch-dialog').close()
$('launch-dialog').addEventListener('cancel', (event) => {
  if (launchBusy) event.preventDefault()
})
$('launch-dialog').addEventListener('close', () => {
  if (!$('launch-dialog').open) telegramLaunchReady = null
})

attachForm($('launch-form'), async (data) => {
  if (launchBusy) return
  if (!launchEnabled(data.backend)) throw new Error(t('Enable an agent in Plugins first.'))
  const onReady = telegramLaunchReady
  if (onReady) {
    if (!localTopics() || !allowWork('local')) throw new Error(t('This connection does not currently have control.'))
    data.name = publicName(data.name)
    if (!data.name) throw new Error(t('Name this session'))
  }
  launchBusy = true
  const machine = onReady ? 'local' : $('launch-machine').value
  const controls = [...$('launch-form').querySelectorAll('input, textarea, select, button')].filter((control) => !control.disabled)
  for (const control of controls) control.disabled = true
  if (!isAgy(data.backend)) data.permission_mode = resolvedPermission()
  data.cwd = expandHome(data.cwd)
  try {
    const [chat, thread] = onReady ? [] : $('launch-nexus').value.split('/')
    const linked = launchNexusTopics.find((topic) => topic.chat === chat && topic.thread === Number(thread))
    const project = launchProjects.find((item) => String(item.id) === $('launch-project').value)
    if (onReady) {
      const {folder, root} = await api('telegram-folder', 'POST', telegramDestination)
      if (!folder || !root || !localTopics()) throw new Error(t('Folder unavailable'))
      data.cwd = folder
      data.project_folders = [folder, root]
      data.permission_mode = 'acceptEdits'
    } else if (desktop() && project) {
      data.project_folders = projectFolders(project, machine)
      if (!data.project_folders.some(path => folderKey(path) === folderKey(data.cwd))) throw new Error(t('Select a folder in this project.'))
      data.permission_mode = 'acceptEdits'
    }
    const topicName = publicName($('launch-topic').value) || project?.name || publicName(data.name)
    if (chat && !linked && !topicName) throw new Error(t('Name the Nexus topic or choose a project.'))
    if (linked && !await reviewAction(t('Make this new session the manager of {name}?', { name: linked.name }))) return
    const team = project?.team_code ? `[TEAM:${project.team_code}]` : ''
    const label = publicName(data.name) || linked?.name || topicName || project?.name || ''
    if (team || chat) data.name = team + (chat ? '[NEXUS]' : '') + ' ' + label
    let result
    try {
      result = await onTarget(machine, 'launch', 'POST', data)
    } catch (error) {
      if (error.code !== 'bypass_consent' || connection.mode === 'phone' ||
        data.permission_mode !== 'bypassPermissions') throw error
      if (!await reviewAction(t('Bypass allows the agent to run commands and change files without asking. Record one-time consent and start the session?'))) return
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
    if (onReady) {
      await refreshTelegramSessions()
      if (localTopics()) await onReady(result.session_id)
      return
    }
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
    presentTool('session-info', 'Shell', 'terminal', $('agent-preview'))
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
  } else mark.append(agentMark(provider))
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
    if (session.agent === 'claude' && workerCounts.get(key) !== agents.length) {
      workerCounts.set(key, agents.length)
      redrawLine(machine, id)
      if (target === machine) for (const row of $('sidebar').querySelectorAll('[data-session-id]')) {
        if (row.dataset.sessionId === id) sidebarActivity(row, session)
      }
    }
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

// Index recorded file references only. Never run shell text or resolve network links.
function galleryPaths(event) {
  const paths = new Set()
  const payload = event.payload || {}
  if (event.agent_id || payload.sidechain) return paths
  function add(raw, link = false) {
    if (typeof raw !== 'string' || raw.length > 4096) return
    let path = raw.trim()
    if (link) {
      try { path = decodeURIComponent(path) } catch { return }
      path = path.replace(/^file:\/\/\//i, '/')
    }
    path = path.replaceAll('\\', '/').replace(/^\/([a-z]:\/)/i, '$1').replace(/^(?:\.\/)+/, '')
    const rest = path.replace(/^(?:[a-z]:)?\//i, '')
    if (!rest || /[<>:"|?*\x00-\x1f]/.test(rest) || rest.split('/').some(s => !s || s === '.' || s === '..')) return
    paths.add(path)
  }
  function files(values) {
    if (Array.isArray(values)) for (const file of values) add(file?.path || file?.file_path || file)
  }
  files(payload.attachments)
  files(payload.files)
  if (event.kind === 'tool.pre') {
    for (const path of [...mediaPaths(event), ...sentMediaPaths(event)]) add(path)
    const input = payload.tool_input || {}
    for (const key of ['file_path', 'filePath', 'filename', 'file', 'notebook_path', 'output_path', 'image_path', 'video_path']) add(input[key])
    if (/\.[^./\\]+$/.test(input.path) || /^(read|write|edit|open_file)$/i.test(event.tool || payload.tool_name)) add(input.path)
    files(input.paths)
    files(input.files)
    const script = [input.patch, input.diff, input.input, input.command, input.cmd, input.code, input.script, input].find(s => typeof s === 'string') || ''
    for (const m of script.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) add(m[1])
    const read = /^\s*(?:cat|type|Get-Content|Set-Content|Out-File)\s+(?:-LiteralPath\s+|-Path\s+)?(?:"([^"]+)"|'([^']+)'|([^\s|;]+))/i.exec(script)
    if (read) add(read[1] || read[2] || read[3])
  }
  for (const change of [payload.fileChange, payload.item, payload.tool_input, payload]) {
    if ((change?.type === 'fileChange' || change === payload.fileChange || event.tool === 'fileChange') &&
        change?.status === 'completed') files(change.changes)
  }
  const text = turnText(event).replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, '')
  for (const m of text.matchAll(/:codex-file-citation\{[^}\r\n]*?\bpath="([^"\r\n]+)"/g)) add(m[1])
  for (const m of text.matchAll(/\[[^\]\n]*\]\(\s*(?:<([^<>\r\n]+)>|((?:[^()\n]|\([^()\n]*\))+?))\s*\)/g)) add(m[1] || m[2], true)
  for (const m of text.matchAll(/^\s*-\s+"([^"\r\n]+)"\s*$/gm)) {
    if (text.includes('Attached local files:')) add(m[1])
  }
  for (const m of text.matchAll(/`([^`\r\n]+)`/g)) {
    if (/\.[a-z0-9]{1,12}$/i.test(m[1]) && (!/\s/.test(m[1]) || /^(?:[a-z]:)?[/\\]/i.test(m[1]))) add(m[1])
  }
  return paths
}

function galleryType(path) {
  if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i.test(path)) return 'Images'
  if (/\.(mp4|mov|m4v|webm)$/i.test(path)) return 'Videos'
  if (/\.(txt|md|markdown|rst|log|csv|tsv|jsonl?|xml|ya?ml|toml|ini|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|html?|css|[cm]?[jt]sx?|py|go|rs|sh|ps1|c|cpp|h|java|sql)$/i.test(path)) return 'Text documents'
  return 'Other'
}

function galleryFormat(name, type) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
  const kinds = [
    ['archive', /^(zip|rar|7z|tar|gz|bz2|xz|tgz|zst)$/],
    ['sheet', /^(csv|tsv|xlsx?|ods)$/],
    ['slides', /^(pptx?|odp|key)$/],
    ['pdf', /^pdf$/],
    ['sound', /^(mp3|wav|flac|ogg|m4a|aac|opus)$/],
    ['model', /^(obj|glb|gltf|usd[acz]?|fbx|stl|blend|uasset|umap)$/],
    ['code', /^(jsonl?|xml|ya?ml|toml|ini|html?|css|[cm]?[jt]sx?|py|go|rs|sh|ps1|c|cpp|h|java|sql)$/],
  ]
  const kind = kinds.find(([, match]) => match.test(ext))?.[0] ||
    ({ Images: 'image', Videos: 'video', 'Text documents': 'text' }[type] || 'file')
  const badge = node('div', undefined, 'gallery-format')
  badge.dataset.kind = kind
  const icon = { text: 'topic-note', model: 'topic-engine', video: 'topic-camera' }[kind] || 'format-' + kind
  badge.append(glyph(icon), node('b', ext.slice(0, 12).toUpperCase() || 'FILE'))
  return badge
}

function galleryCard({ path, type, machine, session, ts }, onMissing, observeExcerpt) {
  const card = node('article', undefined, 'message gallery-file')
  const id = session.session_id
  card.dataset.file = path
  const local = machine === 'local' && connection.role === 'owner' && connection.mode !== 'phone'
  if (local && type === 'Images') {
    card.classList.add('gallery-photo')
    const preview = node('div', undefined, 'media-gallery')
    preview.append(mediaFigure(path, id, null, onMissing, onTarget, true))
    const copy = button('', async () => {
      try {
        await navigator.clipboard.writeText(path)
        copy.removeAttribute('data-error')
        showFileCopied(copy)
      } catch {
        copy.dataset.error = t('File action failed')
      }
    }, 'icon gallery-copy-path')
    copy.title = t('Copy path') + ' · ' + path
    copy.setAttribute('aria-label', t('Copy path'))
    const check = glyph('copied-path')
    check.classList.add('document-copy-check')
    copy.append(glyph('copy-path'), check)
    card.append(preview, copy)
    return card
  }
  const name = path.split('/').pop()
  const date = ts && new Date(ts).toLocaleString(selectedLanguage(), { dateStyle: 'short', timeStyle: 'short' })
  const info = node('small', [sessionTitle(session), date].filter(Boolean).join(' · '), 'subtle row-title')
  info.title = info.textContent
  if (!(local && type === 'Videos')) card.append(galleryFormat(name, type))
  if (local && type === 'Text documents' && !/\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/i.test(name)) {
    observeExcerpt(card, id, path)
  }
  card.append(info)
  if (local && desktop() && documentPath(path) === path) {
    messageSources.set(card, { machine, session: id })
    card.append(documentCard(name, path, path))
  } else {
    if (local && type === 'Videos') {
      const preview = node('div', undefined, 'media-gallery')
      preview.append(mediaFigure(path, id, null, onMissing, onTarget, true))
      card.append(preview)
    } else card.append(node('strong', name))
    const copy = button(path, async () => {
      try {
        await navigator.clipboard.writeText(path)
        copy.textContent = t('Copied.')
        setTimeout(() => { copy.textContent = path }, 1500)
      } catch { copy.textContent = t('File action failed') + ' · ' + path }
    }, 'gallery-path')
    copy.title = t('Copy path') + ' · ' + path
    card.append(copy)
  }
  return card
}

function openGallery(title, items, sessionScope) {
  function makeScope(items) {
    const pages = new Map()
    for (const session of items) {
      if (!session?.session_id) continue
      const machine = session.machine || target
      pages.set(chatKey(machine, session.session_id), { machine, session })
    }
    return { queue: [...pages.values()], files: new Map(), unavailable: new Set(), failed: 0, scanning: false, loading: false }
  }
  let scope = makeScope(items)
  const controller = new AbortController()
  const dialog = node('dialog', undefined, 'file-gallery')
  const heading = node('header', undefined, 'dialog-head')
  const label = [t('Media and files'), title].filter(Boolean).join(' · ')
  dialog.setAttribute('aria-label', label)
  heading.append(node('h2', label, 'row-title'))
  const filters = node('div', undefined, 'gallery-filters')
  const query = input('gallery-search')
  query.type = 'search'
  query.placeholder = t('Search files')
  query.setAttribute('aria-label', query.placeholder)
  const grid = node('div', undefined, 'gallery-grid')
  // Grid auto-placement keeps keyboard order and never reparents playing media.
  const layout = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
    for (const { target, borderBoxSize } of entries) {
      const height = borderBoxSize?.[0]?.blockSize ?? target.offsetHeight
      if (height) target.style.gridRowEnd = 'span ' + Math.ceil((height + 12) / 4)
    }
  })
  if (layout) grid.classList.add('masonry')
  const excerpts = new WeakMap()
  async function loadExcerpt(card) {
    const source = excerpts.get(card)
    if (!source || controller.signal.aborted) return
    excerpts.delete(card)
    try {
      const result = await onTarget('local', 'sessions/' + encode(source.id) + '/gallery-excerpt',
        'POST', { path: source.path }, controller.signal)
      if (!controller.signal.aborted && result?.text) {
        card.querySelector('.gallery-format').after(node('p', result.text, 'gallery-excerpt'))
      }
    } catch { /* Missing and non-text files retain their type and filename. */ }
  }
  const lazy = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      lazy.unobserve(entry.target)
      void loadExcerpt(entry.target)
    }
  }, { root: grid, rootMargin: '160px' })
  function observeExcerpt(card, id, path) {
    excerpts.set(card, { id, path })
  }
  const footer = node('footer', undefined, 'dialog-footer')
  const status = node('small', '', 'subtle')
  status.setAttribute('role', 'status')
  const more = button(t('Load more history'), () => load(scope))
  const scan = button(t('Index full history'), () => {
    if (scope.scanning) { scope.scanning = false; render() }
    else void scanHistory(scope)
  })
  let filter = 'All files'
  let offset = 0
  const size = 36
  const cards = new WeakMap()
  const previous = button(t('Previous page'), () => { offset -= size; render(true) })
  const next = button(t('Next page'), () => { offset += size; render(true) })
  const controls = ['All files', 'Images', 'Videos', 'Text documents'].map(type => {
    const control = button(t(type), () => { filter = type; offset = 0; render(true) })
    control.value = type
    return control
  })
  query.oninput = () => { offset = 0; render(true) }
  filters.append(...controls, query)
  if (sessionScope) {
    const selector = node('select', undefined, 'gallery-scope')
    selector.setAttribute('aria-label', t('Media scope'))
    fill(selector, [['session', t('This session') + ' · ' + title]], 'session')
    filters.prepend(selector)
    let projectRecords
    let historyRequest
    const { machine, session } = sessionScope
    const projectsRequest = machine === target && projectSnapshot === machine
      ? Promise.resolve({ projects }) : onTarget(machine, 'projects', 'GET', undefined, controller.signal)
    void projectsRequest.then(data => {
      if (controller.signal.aborted) return
      projectRecords = data.projects || []
      const owners = projectOwners(projectRecords.map(project => ({ project })), machine)
      const current = ownerOf(session, owners)?.project
      const ordered = [...projectRecords].sort((a, b) => Number(b === current) - Number(a === current) ||
        a.name.localeCompare(b.name, selectedLanguage()))
      fill(selector, [['session', t('This session') + ' · ' + title],
        ...ordered.map(project => ['project:' + project.id, t('Project') + ' · ' + project.name])], 'session')
      selector.onchange = async () => {
        scope.scanning = false
        offset = 0
        if (selector.value === 'session') {
          scope = makeScope(items)
          void scanHistory(scope, 12)
          return
        }
        const project = projectRecords.find(item => selector.value === 'project:' + item.id)
        if (!project) return
        const currentScope = makeScope([])
        scope = currentScope
        currentScope.loading = true
        render()
        try {
          historyRequest ??= onTarget(machine, 'sessions?history=true', 'GET', undefined, controller.signal)
          const history = await historyRequest
          if (scope !== currentScope || controller.signal.aborted) return
          const index = new Map(history.map(item => [item.session_id, item]))
          if (machine === target) for (const item of sessions) index.set(item.session_id, item)
          index.set(session.session_id, session)
          scope = makeScope([...index.values()].filter(item => ownerOf(item, owners)?.project === project)
            .map(item => ({ ...item, machine })))
          await load(scope)
        } catch {
          historyRequest = null
          if (scope !== currentScope || controller.signal.aborted) return
          scope.loading = false
          scope.failed = 1
          render()
        }
      }
    }).catch(() => {})
  }
  footer.append(status, previous, next, more, scan)
  dialog.append(heading, filters, grid, footer)
  dialog.onclose = () => {
    controller.abort()
    layout?.disconnect()
    lazy?.disconnect()
    dialog.remove()
  }
  document.body.append(dialog)
  presentTool('gallery', 'Media and files', 'landscape', dialog)

  function render(resetScroll = false) {
    const state = scope
    const search = query.value.trim().toLowerCase()
    const matches = [...state.files.values()].filter(item =>
      !state.unavailable.has(item.key) && item.path.toLowerCase().includes(search))
    for (const control of controls) {
      const count = control.value === 'All files' ? matches.length : matches.filter(item => item.type === control.value).length
      control.textContent = t(control.value) + ' · ' + count
      control.setAttribute('aria-pressed', String(control.value === filter))
    }
    const shown = matches.filter(item => filter === 'All files' || item.type === filter).sort((a, b) => eventOrder(b, a))
    offset = Math.min(offset, Math.max(0, Math.ceil(shown.length / size) - 1) * size)
    const visible = shown.slice(offset, offset + size).map(item => {
      if (!cards.has(item)) cards.set(item, galleryCard(item, () => {
        if (scope !== state || !dialog.open || state.files.get(item.key) !== item) return
        state.unavailable.add(item.key)
        render()
      }, observeExcerpt))
      return cards.get(item)
    })
    layout?.disconnect()
    lazy?.disconnect()
    updateRows(grid, visible)
    for (const card of visible) {
      layout?.observe(card)
      if (excerpts.has(card)) {
        if (lazy) lazy.observe(card)
        else void loadExcerpt(card)
      }
    }
    if (resetScroll) grid.scrollTop = 0
    previous.hidden = next.hidden = shown.length <= size
    previous.disabled = !offset
    next.disabled = offset + size >= shown.length
    scan.hidden = !scope.queue.length && !scope.scanning
    more.hidden = !scope.queue.length
    more.disabled = scope.loading || scope.scanning
    scan.disabled = scope.loading && !scope.scanning
    scan.textContent = t(scope.scanning ? 'Stop' : 'Index full history')
    status.textContent = [
      shown.length ? (offset + 1) + '–' + Math.min(shown.length, offset + size) + ' / ' + shown.length : '',
      scope.loading || scope.scanning ? t('Loading…') : shown.length ? '' : t('No files found'),
      scope.failed ? t('Some history could not be loaded.') : '',
    ].filter(Boolean).join(' · ')
  }

  async function scanHistory(state, limit = Infinity) {
    state.scanning = true
    try {
      for (let page = 0; dialog.open && scope === state && state.scanning && state.queue.length && page < limit; page++) {
        await load(state)
        if (state.failed) break
        if (state.queue.length) await new Promise(resolve => setTimeout(resolve, 40))
      }
    } finally {
      state.scanning = false
      if (scope === state && dialog.open) render()
    }
  }

  // Fetch one page per session in rotation, with a bounded number of requests per click.
  async function load(state) {
    if (state.loading) return
    const { queue, files } = state
    state.loading = true
    state.failed = 0
    const batch = queue.splice(0, 6)
    render()
    await Promise.all(batch.map(async cursor => {
      const { machine, session, before } = cursor
      const path = 'sessions/' + encode(session.session_id) + '/events' + (before ? '?before=' + before : '')
      try {
        const rows = await onTarget(machine, path, 'GET', undefined, controller.signal)
        if (!dialog.open || scope !== state) return
        const root = folderKey(session.cwd)
        for (const event of rows) {
          for (let path of galleryPaths(event)) {
            const prefix = root === '/' ? root : root + '/'
            if (root && folderKey(path).startsWith(prefix)) path = path.slice(prefix.length)
            const file = /^(?:[a-z]:)?\//i.test(path) ? path : root ? prefix + path : session.session_id + '/' + path
            const key = chatKey(machine, folderKey(file))
            if (!files.has(key) || eventOrder(event, files.get(key)) > 0) {
              files.set(key, { key, path, type: galleryType(path), session, machine, id: event.id, ts: event.ts })
            }
          }
        }
        if (rows.length >= 120 && rows[0].id && rows[0].id !== before) queue.push({ machine, session, before: rows[0].id })
      } catch {
        state.failed++
        queue.push(cursor)
      }
    }))
    state.loading = false
    if (dialog.open && scope === state) render()
  }
  if (sessionScope) void scanHistory(scope, 12)
  else void load(scope)
}

function galleryButton(open) {
  const b = button('', open, 'icon open-gallery')
  b.title = t('Media and files')
  b.setAttribute('aria-label', b.title)
  b.append(glyph('landscape'))
  return b
}
async function sessionGallery(tab) {
  const { machine } = tab
  try {
    const session = (activeMachine === machine && active?.session_id === tab.session ? active : null) ||
      (target === machine && sessions.find(item => item.session_id === tab.session)) ||
      await onTarget(machine, 'sessions/' + encode(tab.session))
    openGallery(sessionTitle(session), [{ ...session, machine }], { machine, session })
  } catch (error) {
    void reviewAction(error.message, true)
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
  const controllable = canUseTerminal(active, activeMachine)
  $('chat-form').hidden = !controllable
  void syncRoster($('session-name').closest('.session-head'), active, activeMachine)
  if (!controllable && terminals.has(deck.active())) {
    disposeTerminal(deck.active())
    if (deck.active()?.terminal) showTab('chat')
  }
  deck.refreshViews()
  const archived = active.status === 'ended' && archivedSessions(activeMachine).has(active.session_id)
  $('restore-session').textContent = t(archived ? 'Unarchive session' : canArchive(active) ? 'Archive session' : 'Continue')
  $('restore-session').hidden = !archived && !canArchive(active) && !canContinueCodex(active, activeMachine) && !canRestoreOwned(active, activeMachine)
  renderInspector()
}

const drafts = new Map()
const draftFiles = new Map()
let fileRequest = 0

function pasteImages(event, machine, id, refresh) {
  const data = event.clipboardData
  if (!data || event.defaultPrevented) return
  const files = Array.from(data.files || [])
  if (!files.length) {
    for (const item of Array.from(data.items || [])) {
      if (item.kind === 'file') files.push(item.getAsFile())
    }
  }
  const images = files.filter(file => file?.type.startsWith('image/'))
  if (!images.length) return
  event.preventDefault()
  const key = chatKey(machine, id)
  const view = composerFor(machine, id)
  if (!view || view.input.disabled || sending.has(key) || !allowWork(machine)) return
  if (images.some(file => !/^image\/(png|jpeg|gif|webp)$/.test(file.type) || !file.size || file.size > 10 * 1024 * 1024)) {
    view.feedback.textContent = t('Paste PNG, JPEG, GIF or WebP up to 10 MB.')
    return
  }
  const entries = images.map(file => {
    const entry = { name: file.name || 'image', type: file.type }
    entry.ready = new Promise(resolve => {
      const reader = new window.FileReader()
      reader.onloadend = () => {
        entry.preview = typeof reader.result === 'string' ? reader.result : ''
        resolve(entry.preview)
        if (draftFiles.get(key)?.includes(entry)) refresh()
      }
      reader.readAsDataURL(file)
    })
    return entry
  })
  draftFiles.set(key, [...(draftFiles.get(key) || []), ...entries])
  view.feedback.textContent = ''
  refresh()
}

async function prepareImages(files) {
  for (const entry of files || []) {
    if (typeof entry === 'string' || entry.path) continue
    const preview = await entry.ready
    if (!preview) throw Error(t('File action failed'))
    entry.upload ??= onTarget('local', 'paste-image', 'POST',
      { type: entry.type, data: preview.split(',')[1] })
    try {
      const result = await entry.upload
      if (!result?.path) throw Error(t('File action failed'))
      entry.path = result.path
    } finally { entry.upload = null }
  }
}

async function voiceFilePrompt(to, text) {
  const key = chatKey(to.machine, to.id)
  const files = draftFiles.get(key)
  await prepareImages(files)
  if (files !== draftFiles.get(key)) throw Error(t('Message was not sent.'))
  return filePrompt(to, text)
}

function filePrompt({ machine, id }, text) {
  const files = draftFiles.get(chatKey(machine, id))
  if (!files?.length) return text
  return [text, 'Attached local files:', ...files.map(file => '- "' + (file.path || file) + '"')].filter(Boolean).join('\n')
}

// Bind each native dialog to the session that opened it, even after a tab switch.
function renderFileDraft(form, machine, id) {
  form.querySelector('.attach-files')?.remove()
  form.querySelector('.file-draft')?.remove()
  const input = form.querySelector('textarea')
  input.required = true
  input.onpaste = null
  if (!desktop() || machine !== 'local' || !window.ipc) return
  const key = chatKey(machine, id)
  const refresh = () => {
    const current = composerFor(machine, id)
    if (current?.input.form) renderFileDraft(current.input.form, machine, id)
  }
  input.onpaste = event => pasteImages(event, machine, id, refresh)
  const pick = button('', () => {
    if (input.disabled || sending.has(key)) return
    const request = ++fileRequest
    const receive = ({ detail }) => {
      if (detail?.id !== request) return
      window.removeEventListener('deca-files', receive)
      if (!detail.paths?.length || !desktop() || !allowWork(machine)) return
      draftFiles.set(key, [...new Set([...(draftFiles.get(key) || []), ...detail.paths])])
      refresh()
      composerFor(machine, id)?.input.focus()
    }
    window.addEventListener('deca-files', receive)
    window.ipc.postMessage('pick-files:' + request)
  }, 'icon attach-files')
  pick.title = t('Attach files')
  pick.setAttribute('aria-label', pick.title)
  pick.append(glyph('paperclip'))
  form.prepend(pick)
  const files = draftFiles.get(key)
  if (!files?.length) return
  input.required = false
  const list = node('div', undefined, 'file-draft')
  for (const path of files) {
    const chip = button('', () => {
      if (sending.has(key)) return
      if (files.length === 1) draftFiles.delete(key)
      else draftFiles.set(key, files.filter(file => file !== path))
      refresh()
      input.focus()
    }, 'file-chip')
    if (path.preview) {
      const thumb = node('img')
      thumb.alt = ''
      thumb.src = path.preview
      chip.append(thumb)
    }
    chip.title = t('Remove attachment') + ' · ' + (path.name || path)
    chip.setAttribute('aria-label', chip.title)
    chip.append(node('span', path.name || path.split(/[\\/]/).pop()), node('span', '\u00d7'))
    list.append(chip)
  }
  activityStrip(form).append(list)
}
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

const queueViews = new WeakMap()
function syncQueue(machine, id, session, form, snapshot) {
  const key = chatKey(machine, id)
  let state = queueViews.get(form)
  const eligible = (session?.agent || 'claude') === 'claude' && session?.owned && session.status !== 'ended' && allowWork(machine)
  if (state && (state.key !== key || !eligible)) {
    state.list.remove()
    queueViews.delete(form)
    state = null
  }
  if (!eligible) return
  if (!state) {
    const list = node('div', undefined, 'queued-messages')
    list.hidden = true
    activityStrip(form).append(list)
    state = { key, list, epoch: 0, next: 0 }
    queueViews.set(form, state)
  }
  const current = () => queueViews.get(form) === state && composerFor(machine, id)?.input.form === form
  const path = 'sessions/' + encode(id) + '/queue'
  function render(view) {
    const rows = view.messages || []
    const signature = JSON.stringify([view.waiting, rows])
    if (signature === state.signature) return
    state.signature = signature
    state.list.hidden = !rows.length
    state.list.replaceChildren()
    for (const message of rows) {
      const row = node('div', undefined, 'queued-row')
      const preview = node('span', message.text)
      preview.title = message.text
      const send = node('button', t('Send now'))
      send.type = 'button'
      send.disabled = ['permission', 'question', 'start'].includes(view.waiting)
      send.title = send.disabled ? t('Answer the prompt in the terminal first.') : t('Send now')
      const cancel = node('button', t('Cancel'), 'queue-cancel')
      cancel.type = 'button'
      cancel.setAttribute('aria-label', t('Cancel') + ' · ' + message.text)
      const blocked = send.disabled
      async function changeQueue(remove) {
        if (!current() || state.sending || !allowWork(machine)) return
        state.sending = true
        const epoch = ++state.epoch
        state.loading = false
        send.disabled = cancel.disabled = true
        if (!remove) send.textContent = t('Sending message…')
        try {
          const item = path + '/' + encode(message.id)
          const result = remove ? await onTarget(machine, item, 'DELETE') : await onTarget(machine, item + '/send', 'POST', {})
          if (current() && epoch === state.epoch) {
            render(result)
            composerFor(machine, id).feedback.textContent = ''
          }
        } catch (error) {
          if (current()) composerFor(machine, id).feedback.textContent = error.message
        } finally {
          state.sending = false
          state.next = 0
          send.disabled = blocked
          cancel.disabled = false
          send.textContent = t('Send now')
        }
      }
      send.onclick = () => changeQueue(false)
      cancel.onclick = () => changeQueue(true)
      row.append(preview, send, cancel)
      state.list.append(row)
    }
  }
  if (snapshot) {
    state.epoch++
    state.loading = false
    state.next = Date.now() + 1000
    render(snapshot)
  } else if (!state.sending && !state.loading && Date.now() >= state.next) {
    state.loading = true
    const epoch = ++state.epoch
    onTarget(machine, path).then(view => {
      if (current() && epoch === state.epoch) render(view)
    }).catch(() => {}).finally(() => {
      if (epoch !== state.epoch) return
      state.loading = false
      state.next = Date.now() + (state.list.hidden ? 8000 : 1000)
    })
  }
}

function agentLine(machine, id, session, source) {
  const composer = composerFor(machine, id)
  const form = composer?.input.form
  if (!form) return
  let notice = form.querySelector('.cli-update')
  const update = cliUpdate(session)
  if (!update) notice?.remove()
  else {
    if (!notice) {
      notice = node('span', undefined, 'cli-update')
      notice.setAttribute('role', 'status')
      activityStrip(form).append(notice)
    }
    notice.textContent = update
    notice.title = update
  }
  syncQueue(machine, id, session, form)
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
  const stopped = (!newer && last?.kind === 'turn.end') ||
    (last?.kind === 'tool.pre' && /^(wait_agent|wait_for_agent|wait)$/i.test(last.tool))
  const background = backgroundState(session, machine, stopped)
  let label = '', busy = false, waiting = false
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
  } else if (background.label) {
    busy = waiting = true
    label = background.label
  } else if (health === 'looping' || health === 'working' && (newer || last?.kind !== 'turn.end')) {
    let action = ''
    if (newer && phrase && phrase !== 'working') action = phrase
    else if (last?.kind === 'tool.pre') action = actionLabel(last)
    else if (last?.kind === 'turn.user') action = 'reading your prompt'
    else if (last?.kind === 'turn.assistant') action = 'responding'
    else if (last?.kind !== 'tool.post' && phrase && phrase !== 'working') action = phrase
    busy = true
    label = action ? activityText(t(action)) : t('Processing task')
  }
  line.classList.toggle('awaiting-workers', waiting)
  const provider = busy ? (session.agent || 'unknown') : ''
  if (line.dataset.agent !== provider) {
    line.dataset.agent = provider
    line.querySelector('.activity-mascot')?.remove()
    if (busy) {
      const icon = provider === 'claude' || isAgy(provider) ? agentMark(provider) :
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

function openSidebarSession(session) {
  if (page === 'session' && activeMachine === target && active?.session_id === session.session_id) {
    markColumn($('session-page').querySelector('.primary-chat'))
    return
  }
  if (deck.admitSidebar(target, session.session_id, sessionTitle(session))) selectSession(session)
}

function moveRows(list, rows) {
  for (const row of rows) {
    if (list.moveBefore && row.isConnected && list.isConnected) list.moveBefore(row, null)
    else list.append(row)
  }
}

function selectSession(session, restore) {
  if (!deck.canSelect(target, session.session_id, true)) return
  cancelVoice()
  dismissOperation()
  rememberChat()
  const key = chatKey(target, session.session_id)
  const pane = [...sideChats.values()].find(view => view.machine === target && view.id === session.session_id)
  const saved = pane?.events.length ? {
    events: new Map(pane.events.map(row => [row.id, row])), moreEvents: !pane.older.hidden,
    expandedActivity: pane.expanded, taskResults: pane.cache, nodes: [...pane.messages.children],
    top: followingHistory(pane.area) ? null : pane.area.scrollTop, health: sessionHealth(pane.session),
  } : chatCache.get(key)
  chatCache.delete(key)
  active = session
  activeMachine = target
  syncQueue(activeMachine, session.session_id, session, $('chat-form'))
  events = saved?.events ?? new Map()
  moreEvents = saved?.moreEvents ?? false
  expandedActivity = saved?.expandedActivity ?? operationState(target, session.session_id)
  taskResults = saved?.taskResults ?? new Map()
  // Keep the outgoing rows connected until previewTabs takes ownership.
  // Chromium can then move playing media without resetting its decoder.
  const staging = node('ol')
  if (pane && $('messages').moveBefore) {
    staging.hidden = true
    $('history').append(staging)
    moveRows(staging, [...$('messages').children])
  } else $('messages').replaceChildren()
  moveRows($('messages'), saved?.nodes ?? [])
  if (saved) highlightReply($('messages').querySelector('.unread-reply'))
  $('older').hidden = !moreEvents
  $('older').disabled = pendingChat.has(events)
  $('chat-input').value = drafts.get(key) || ''
  renderFileDraft($('chat-form'), target, session.session_id)
  $('chat-form').querySelector('.primary').disabled = sending.has(key)
  delete $('chat-status').dataset.error
  $('chat-status').textContent = saved ? '' : t('Loading conversation…')
  deck.select(activeMachine, session.session_id, sessionTitle(session), Boolean(restore))
  staging.remove()
  show('session')
  markColumn($('session-page').querySelector('.primary-chat'))
  showTab((deck.active()?.terminal ?? restore?.terminal ?? isAgy(session.agent)) && canUseTerminal(session, target) ? 'terminal' : 'chat')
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

// The cursor belongs to the event page, even when all its rows fold into one operation.
function watchEarlier(area, control) {
  let top = area.scrollTop
  let queued = false
  function request() {
    if (control.hidden || !area.clientHeight) return
    if (control.disabled) { queued = true; return }
    queued = false
    control.click()
  }
  area.addEventListener('scroll', () => {
    const upward = area.scrollTop < top
    top = area.scrollTop
    if (top > Math.min(280, area.clientHeight / 2)) queued = false
    else if (upward) request()
  }, { passive: true })
  area.addEventListener('wheel', event => {
    if (event.deltaY < 0 && area.scrollTop <= 1 && !event.target.closest('pre, textarea')) request()
  }, { passive: true })
  control.afterPage = success => {
    top = area.scrollTop
    if (!success || control.hidden) { queued = false; return }
    if (queued) {
      queued = false
      queueMicrotask(() => { if (area.isConnected && area.scrollTop < 280) request() })
    }
  }
}
watchEarlier($('history'), $('older'))

// An absolutely positioned composer doesn't inherit the history's scrollbar gutter.
function observeComposerGutter(history) {
  if (typeof ResizeObserver === 'undefined') return
  const chat = history.parentElement
  const observer = new ResizeObserver(() => {
    chat.style.setProperty('--chat-scrollbar', (history.offsetWidth - history.clientWidth) + 'px')
  })
  observer.observe(history)
  return observer
}
observeComposerGutter($('history'))

// Keep layout and media identity while allowing the renderer to skip distant rows.
// One viewport above and below the visible chat stays ready to paint.
function windowHistory(area, list) {
  if (typeof IntersectionObserver === 'undefined' || typeof ResizeObserver === 'undefined') return
  let observer, width, height
  const clear = row => {
    row.style.removeProperty('contain-intrinsic-block-size')
    row.style.removeProperty('content-visibility')
  }
  const resize = new ResizeObserver(() => {
    if (!area.clientHeight || (height === area.clientHeight && width === area.clientWidth)) return
    height = area.clientHeight
    width = area.clientWidth
    observer?.disconnect()
    observer = new IntersectionObserver(entries => {
      if (!area.clientHeight) return
      const sizes = []
      for (const entry of entries) {
        const row = entry.target
        if (row.parentElement !== list) continue
        if (entry.isIntersecting || row.querySelector('video, audio, details[open], :focus')) {
          clear(row)
        } else if (entry.boundingClientRect.height && !row.style.contentVisibility) {
          const css = getComputedStyle(row)
          const inset = [css.paddingTop, css.paddingBottom, css.borderTopWidth, css.borderBottomWidth]
            .reduce((sum, length) => sum + (parseFloat(length) || 0), 0)
          sizes.push([row, Math.max(0, entry.boundingClientRect.height - inset)])
        }
      }
      for (const [row, size] of sizes) {
        row.style.containIntrinsicBlockSize = 'auto ' + size + 'px'
        row.style.contentVisibility = 'auto'
      }
    }, { root: area, rootMargin: height + 'px 0px' })
    for (const row of list.children) { clear(row); observer.observe(row) }
  })
  resize.observe(area)
  new MutationObserver(changes => {
    if (!observer) return
    for (const change of changes) {
      for (const row of change.removedNodes) if (row.nodeType === 1) observer.unobserve(row)
      for (const row of change.addedNodes) if (row.nodeType === 1) {
        clear(row)
        observer.observe(row)
      }
    }
  }).observe(list, { childList: true })
}

const pendingChat = new WeakSet()
async function refreshChat(earlier = false) {
  if (!active || page !== 'session' || $('chat-view').hidden) return
  const snapshot = events
  if (pendingChat.has(snapshot)) return
  const id = active.session_id
  const machine = activeMachine
  const operation = 'sessions/' + encode(id) + '/events'
  syncQueue(machine, id, active, $('chat-form'))
  const oldest = earlier && [...events.values()].sort(eventOrder)[0]
  if (earlier && !oldest) return
  let success = false
  pendingChat.add(snapshot)
  $('older').disabled = true
  const stale = () => snapshot !== events || target !== machine || page !== 'session' || $('chat-view').hidden
  try {
    let incoming = await onTarget(machine, operation + (earlier ? '?before=' + oldest.id : ''))
    if (stale()) return
    if (!earlier) seedAttention(machine, id, incoming)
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
    if (earlier || events.size === 0) moreEvents = incoming.length >= 120 && incoming.some(event => !events.has(event.id))
    let updated = false
    for (const event of incoming) {
      if (!events.has(event.id) || JSON.stringify(events.get(event.id).payload) !== JSON.stringify(event.payload)) {
        events.set(event.id, event)
        updated = true
      }
    }
    if (updated || earlier) renderChat(earlier)
    success = true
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
    if (snapshot === events) {
      $('older').disabled = false
      $('older').afterPage(success)
    }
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
    if (page === 'settings' || page === 'telegram') show('welcome')
    const status = page === 'session' ? $('chat-status') : $('welcome-text')
    status.textContent = translatedError(error.message)
  }
}

let inspectorEpoch = 0
// Anchor before first paint, including WebViews without CSS anchor positioning.
for (const name of ['clickup', 'unreal', 'updates']) {
  const panel = $(name + '-feed')
  const anchor = $(name + '-button')
  const place = () => {
    const rect = anchor.getBoundingClientRect()
    panel.style.setProperty('--feed-top', rect.bottom + 5 + 'px')
    panel.style.setProperty('--feed-center', rect.left + rect.width / 2 + 'px')
  }
  panel.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') {
      place()
      window.addEventListener('resize', place)
    } else window.removeEventListener('resize', place)
  })
}

async function setupUpdates() {
  const panel = $('updates-feed')
  const bell = $('updates-button')
  const seen = 'deca.updates.seen'
  const history = [
  [
    "2026-12-16",
    "4577c53e",
    "ClickUp now separates incoming and read messages. Both ClickUp and Unreal panels open directly under their icons."
  ],
  [
    "2026-12-16",
    "",
    "Keep DECA in the tray and track Unreal builds from the toolbar."
  ],
  [
    "2026-12-16",
    "",
    "Start dictation with Ctrl+T in the focused chat and customize shortcuts in Settings."
  ],
  [
    "2026-12-16",
    "",
    "Copy a photo or video, reveal it in Explorer or open it in your default app from its caption."
  ],
  [
    "2026-12-11",
    "a06e1d07",
    "The desktop combines agent chats and terminals in one window."
  ],
  [
    "2026-12-09",
    "098a217a",
    "Idle sessions no longer trigger repeated scans of other agents."
  ],
  [
    "2026-12-01",
    "2683d6f3",
    "Codex background runs appear in the session's subagent tree."
  ]
]
  let recent = []
  try {
    const response = await fetch('/assets/updates.txt')
    if (response.ok) recent = (await response.text()).split(/\r?\n/).map(line => line.split('\t'))
      .filter(([date, hash, text]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && /^[a-f0-9]{7,40}$/.test(hash) && text)
  } catch {}
  const known = new Set()
  let latest = ''
  let day = ''
  for (const [date, hash, note] of [...recent, ...history]) {
    if (known.has(note)) continue
    known.add(note)
    latest ||= hash || note
    if (date !== day) {
      day = date
      panel.append(node('h3', new Date(date + 'T12:00:00').toLocaleDateString(selectedLanguage(), {day:'numeric', month:'long',year:'numeric'})))
    }
    const card = node('article')
    card.append(node('p', t(note)))
    if (hash) card.append(node('code', hash))
    panel.append(card)
  }
  bell.classList.toggle('has-update', stored(seen) !== latest)
  bell.hidden = false
  panel.addEventListener('beforetoggle', e => {
    if (e.newState !== 'open') return
    bell.classList.remove('has-update')
    stored(seen, latest)
  })
  panel.addEventListener('toggle', e => { if (e.newState === 'open') panel.scrollTop = 0 })
}
if (window.__CAPROCK_NATIVE__) void setupUpdates()

let buildPending = false
async function refreshBuilds() {
  if (detachedGroup || !pluginEnabled('unreal') || buildPending || !desktop() || connection.role !== 'owner' || document.hidden) return
  buildPending = true
  const toggle = $('unreal-button')
  const list = $('unreal-items')
  const badge = $('unreal-badge')
  try {
    let data
    try { data = await api('unreal') } catch { data = {} }
    const jobs = data.available ? data.builds || [] : []
    const label = !data.available ? t('Status unavailable') : jobs.length ? t('Building') : t('No active builds')
    toggle.hidden = false
    toggle.dataset.state = !data.available ? 'unknown' : jobs.length ? 'busy' : 'idle'
    toggle.title = 'Unreal Engine · ' + label
    toggle.setAttribute('aria-label', toggle.title)
    const single = jobs.length === 1 && jobs[0].total ? jobs[0] : null
    badge.textContent = single ? Math.floor(100 * single.done / single.total) + '%' : jobs.length > 1 ? String(jobs.length) : ''
    badge.hidden = !badge.textContent
    $('unreal-status').textContent = label
    const cards = []
    for (const job of jobs) {
      const row = node('article')
      const progress = node('progress')
      const phase = {Compile:'Compiling', Link:'Linking', WriteMetadata:'Writing metadata'}[job.phase]
      const text = [job.tool, phase ? t(phase) : job.phase, job.total ? job.done + ' / ' + job.total : ''].filter(Boolean).join(' · ')
      if (job.total) { progress.max = job.total; progress.value = job.done }
      progress.setAttribute('aria-label', text)
      const seconds = Math.max(0, Math.floor((Date.now() - job.started) / 1000))
      row.append(node('time', Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0')),
        node('strong', job.project || 'Unreal Engine'), progress, node('small', text))
      cards.push(row)
    }
    const last = data.available && data.last
    if (last) {
      const row = node('article')
      const date = new Date(last.updated).toLocaleString(selectedLanguage(), {day:'numeric', month:'short',hour:'2-digit',minute:'2-digit'})
      row.append(node('small', t('Last UBT result') + ' · ' + date), node('strong', last.project || 'UnrealBuildTool'),
        node('span', (last.result === 'Succeeded' ? t('Done') : last.result) + (last.seconds ? ' · ' + last.seconds + ' ' + t('sec') : '')))
      cards.push(row)
    }
    list.replaceChildren(...cards)
  } finally { buildPending = false }
}
$('unreal-feed').addEventListener('toggle', e => { if (e.newState === 'open') void refreshBuilds() })
if (!detachedGroup && pluginEnabled('unreal')) {
  document.addEventListener('visibilitychange', refreshBuilds)
  setInterval(refreshBuilds, 2000)
}

const refreshInbox = detachedGroup || !pluginEnabled('clickup') ? () => {} : clickUpWidget({
  $, api, button, glyph, node, selectedLanguage, stored, t, updateRows,
  enabled: () => desktop() && connection.role === 'owner',
})

const accountCache = new Map()
const accountTip = node('div', undefined, 'account-tip')
accountTip.hidden = true
document.body.append(accountTip)
let accountAnchor
let accountLeave
accountTip.id = 'account-details'
accountTip.onpointerenter = () => clearTimeout(accountLeave)
accountTip.onpointerleave = leaveAccounts
function leaveAccounts() {
  clearTimeout(accountLeave)
  accountLeave = setTimeout(hideAccountTip, 160)
}
document.addEventListener('pointerdown', event => {
  if (accountAnchor && !accountAnchor.contains(event.target) && !accountTip.contains(event.target)) hideAccountTip()
})
function hideAccountTip() {
  clearTimeout(accountLeave)
  accountAnchor?.setAttribute('aria-expanded', 'false')
  accountAnchor?.resetHighlight()
  accountAnchor = null
  accountTip.hidden = true
  accountTip.replaceChildren()
}
window.addEventListener('resize', hideAccountTip)
window.addEventListener('blur', hideAccountTip)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') hideAccountTip()
})
$('account-rings').parentElement.onscroll = hideAccountTip
$('toggle-nav').addEventListener('click', hideAccountTip)

const signInAgents = [['codex', 'Codex'], ['claude', 'Claude Code']].filter(([id]) => pluginEnabled(id))
const supportsSignIn = agent => signInAgents.some(([id]) => id === agent)

function accountData(machine, session) {
  if (connection.mode === 'phone' || connection.role === 'unpaired' || !signInAgents.length) return null
  if (session && (!supportsSignIn(session.agent) || !sessionAgentEnabled(session))) return null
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

const ringKey = a => JSON.stringify([a.agent, a.id])
const ringOrderKey = machine => 'deca.rings.' + machine
function orderedAccounts(machine, accounts) {
  let order
  try { order = JSON.parse(stored(ringOrderKey(machine))) } catch {}
  const rank = new Map((Array.isArray(order) ? order : []).map((key, index) => [key, index]))
  const position = a => rank.get(ringKey(a)) ?? Infinity
  return (accounts || []).filter(a => a.signed_in && supportsSignIn(a.agent) && (a.id !== 'kimi' || pluginEnabled('kimi')))
    .sort((a, b) => position(a) - position(b))
}

const ringsPerDial = 5

function ringPosition(i, count) {
  if (count > ringsPerDial) {
    const dial = Math.floor(i / ringsPerDial)
    return (dial + 1) + ' · ' + ringPosition(i % ringsPerDial, Math.min(ringsPerDial, count - dial * ringsPerDial))
  }
  if (count === 1) return t('Single ring')
  if (!i) return t('Outer ring')
  if (i === count - 1) return t('Inner ring')
  return count === 3 ? t('Middle ring') : t('Ring position') + ' ' + (i + 1)
}

const quotaSvg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag)
function quotaCircle(index, count) {
  const circle = quotaSvg('circle')
  const step = Math.min(5.2, 14 / count)
  circle.setAttribute('cx', 18)
  circle.setAttribute('cy', 18)
  circle.setAttribute('r', 15.8 - index * step)
  circle.setAttribute('stroke-width', step * 0.76)
  circle.setAttribute('pathLength', 100)
  return circle
}

function quotaRing(index, count, left, level) {
  const group = quotaSvg('g')
  group.classList.add('account-column')
  group.dataset.level = level
  group.setAttribute('transform', 'rotate(-90 18 18)')
  const arc = quotaCircle(index, count)
  if (left != null) {
    const track = arc.cloneNode()
    track.classList.add('quota-track')
    group.append(track)
    arc.classList.add('quota-fill')
    arc.style.setProperty('--ring-delay', index * 55 + 'ms')
    arc.setAttribute('stroke-dasharray', left + ' 100')
    if (!left) arc.setAttribute('visibility', 'hidden')
    group.style.setProperty('--remaining', left + '%')
  } else {
    arc.setAttribute('stroke-linecap', 'butt')
    arc.setAttribute('stroke-dasharray', '6 4')
  }
  group.append(arc)
  return group
}

function ringMap(index, count) {
  const map = quotaSvg('svg')
  map.classList.add('quota-map')
  map.setAttribute('viewBox', '0 0 36 36')
  map.setAttribute('aria-hidden', 'true')
  for (let i = 0; i < count; i++) {
    const circle = quotaCircle(i, count)
    if (i === index) circle.classList.add('selected-ring')
    map.append(circle)
  }
  return map
}

const quotaLevel = n => n == null ? 'unknown' : n <= 10 ? 'low' : n <= 25 ? 'warn' : 'ok'
const quotaPercent = n => n > 0 && n < 1 ? '<1%' : Math.round(n) + '%'

function currentQuotas(account, now = Date.now()) {
  return (account.windows || []).filter(w =>
    ['five_hour', 'seven_day'].includes(w.window) && Number.isFinite(w.used_percentage) &&
    w.used_percentage >= 0 && w.used_percentage <= 100 && Number.isFinite(w.resets_at) && w.resets_at * 1000 > now
  )
}

function appendQuotaLines(container, windows) {
  for (const w of windows) {
    const row = node('div', undefined, 'quota-line')
    const reset = new Date(w.resets_at * 1000).toLocaleString(selectedLanguage(), {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    })
    const meter = node('i')
    meter.dataset.level = quotaLevel(100 - w.used_percentage)
    meter.style.setProperty('--remaining', (100 - w.used_percentage) + '%')
    row.append(node('span', t(w.window === 'five_hour' ? '5 hours' : '7 days')),
      node('b', quotaPercent(100 - w.used_percentage)), meter,
      node('small', t('Reset') + ' · ' + reset))
    container.append(row)
  }
}

function drawAccounts(accounts) {
  const bar = $('account-rings')
  const rows = orderedAccounts(target, accounts)
  const now = Date.now()
  const items = rows.map(a => ({ agent: a.agent, label: accountNames(target, a.agent, a.id).name || a.label,
    account: a.account, windows: currentQuotas(a, now) }))
  const signature = JSON.stringify([target, selectedLanguage(), items, rows.map(ringKey)])
  if (barSignature === signature) return
  barSignature = signature
  hideAccountTip()
  bar.hidden = !items.length
  bar.replaceChildren()
  for (let offset = 0; offset < items.length; offset += ringsPerDial) {
    appendQuotaDial(bar, items.slice(offset, offset + ringsPerDial), offset, items.length)
  }
}

function appendQuotaDial(bar, items, offset, total) {
  const labels = []
  const cards = []
  const open = () => {
    clearTimeout(accountLeave)
    if (accountAnchor && accountAnchor !== control) hideAccountTip()
    accountAnchor = control
    control.setAttribute('aria-expanded', 'true')
    accountTip.replaceChildren(...cards)
    accountTip.scrollTop = 0
    accountTip.hidden = false
    const box = control.getBoundingClientRect()
    accountTip.style.maxHeight = Math.max(0, innerHeight - 16) + 'px'
    const rightEdge = innerWidth - accountTip.offsetWidth - 8
    accountTip.style.left = Math.max(8, Math.min(box.right + 8, rightEdge)) + 'px'
    accountTip.style.top = Math.max(8, Math.min(box.top, innerHeight - accountTip.offsetHeight - 8)) + 'px'
  }
  const control = button('', open, 'account-ring')
  const ring = quotaSvg('svg')
  function highlight(index) {
    cards.forEach((card, i) => {
      card.classList.toggle('ring-highlight', i === index)
      ring.children[i].classList.toggle('ring-muted', index >= 0 && i !== index)
    })
  }
  control.onpointermove = event => {
    const box = ring.getBoundingClientRect()
    const radius = Math.hypot(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2)
    const i = Math.round((15.8 - radius * 36 / box.width) / Math.min(5.2, 14 / items.length))
    highlight(Math.max(0, Math.min(i, items.length - 1)))
  }
  ring.setAttribute('viewBox', '0 0 36 36')
  ring.setAttribute('aria-hidden', 'true')
  control.append(ring)
  control.setAttribute('aria-controls', accountTip.id)
  control.setAttribute('aria-expanded', 'false')
  for (const [index, item] of items.entries()) {
    const name = item.label && !/^own sign-in$/i.test(item.label) ? item.label : t('Default account')
    const position = ringPosition(offset + index, total)
    const left = item.windows.length ? 100 - Math.max(...item.windows.map(w => w.used_percentage)) : null
    const level = quotaLevel(left)
    const status = t(left === 0 ? 'Exhausted' : { unknown: 'Limits unavailable', low: 'Critical', warn: 'Running low', ok: 'Available' }[level])
    const label = left == null ? status : status + ' · ' + quotaPercent(left)
    labels.push([position, agentName(item), name, label].join(' · '))
    ring.append(quotaRing(index, items.length, left, level))
    const card = node('section', undefined, 'quota-card')
    card.onpointerenter = () => highlight(index)
    card.onpointerleave = () => highlight(-1)
    card.setAttribute('aria-label', position)
    card.dataset.level = level
    const header = node('div', undefined, 'quota-heading')
    const identity = node('div')
    identity.append(node('strong', name), node('small', [agentName(item), item.account].filter(Boolean).join(' · ')))
    header.append(ringMap(index, items.length), glyph(item.agent), identity, node('span', label, 'quota-status'))
    card.append(header)
    appendQuotaLines(card, item.windows)
    cards.push(card)
  }
  control.setAttribute('aria-label', [t('Account limits'), ...labels].join('. '))
  control.onfocus = control.onpointerenter = open
  control.onpointerleave = () => { highlight(-1); leaveAccounts() }
  control.resetHighlight = () => highlight(-1)
  control.onblur = leaveAccounts
  bar.append(control)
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
    accountData(machine, session),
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
    if (!Array.isArray(list)) return
    const byId = new Map(list.map(session => [session.session_id, session]))
    if (machine === target) {
      for (const row of $('sidebar').querySelectorAll('[data-session-id]')) {
        const session = byId.get(row.dataset.sessionId)
        if (session) sidebarActivity(row, session)
      }
    }
    if (desktop()) {
      for (const tab of deck.tabs()) {
        if (tab.machine === machine && !readingPane(tab)) {
          const session = byId.get(tab.session) || (machine === target && sessions.find(s => s.session_id === tab.session))
          void pollReply(tab, session || {})
        }
      }
    }
    if (page !== 'session') return
    for (const session of list) {
      const id = session.session_id
      const view = composerFor(machine, id)
      if (!view) continue
      const record = view.panel ? view.session : active
      if (record?.session_id !== id) continue
      record.live_subagents = session.live_subagents || 0
      record.cli_update = session.cli_update
      record.background_work = session.background_work || []
      if (session.model) record.model = session.model
      if (session.model_display) record.model_display = session.model_display
      void syncRoster((view.pill || $('session-name')).closest('.session-head'), record, machine)
      if (!session.activity || Date.parse(record.activity?.at) > Date.parse(session.activity.at)) {
        redrawLine(machine, id)
        continue
      }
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
  renderFileDraft(form, tab.machine, tab.session)
  if (desktop() && pluginEnabled('voice')) voiceButton(form, () => !input.disabled && { machine: tab.machine, id: tab.session }, sendVoice, voiceFilePrompt)
  form.onsubmit = event => {
    event.preventDefault()
    if (!input.disabled && !send.disabled) void sendChat(tab.machine, tab.session, input.value)
  }
  view.body.append(form, feedback)
  void syncPaneAccess(view)
}

async function refreshPane(view, earlier = false) {
  if (view.body.hidden || view.loading || !view.panel.isConnected) return
  const { tab, area, status, older } = view
  if (view.input.form) syncQueue(tab.machine, tab.session, view.session, view.input.form)
  const cursor = earlier && view.events[0]?.id
  if (earlier && !cursor) return
  view.loading = older.disabled = true
  let success = false
  try {
    const path = 'sessions/' + encode(tab.session) + '/events'
    const incoming = await onTarget(tab.machine, path + (earlier ? '?before=' + cursor : ''))
    if (!Array.isArray(incoming) || !view.panel.isConnected) return
    if (!earlier) seedAttention(tab.machine, tab.session, incoming)
    updatePaneHeader(view)
    const signature = JSON.stringify([sessionHealth(view.session), view.session.agent, view.session.subscription, incoming])
    if (earlier || signature !== view.signature) {
      const follow = !earlier && (!view.events.length || followingHistory(area))
      const top = area.scrollTop
      const height = area.scrollHeight
      const records = new Map(view.events.map(row => [row.id, row]))
      if (earlier || !records.size) older.hidden = incoming.length < 120 || !incoming.some(row => !records.has(row.id))
      for (const row of incoming) records.set(row.id, row)
      view.events = [...records.values()].sort(eventOrder)
      renderConversation(view.messages, view.events, view)
      if (earlier) area.scrollTop = top + area.scrollHeight - height
      else if (follow) area.scrollTop = area.scrollHeight
      if (!earlier) view.signature = signature
    }
    const notice = view.messages.childElementCount ? '' : t('No messages recorded yet.')
    if (status.textContent !== notice) status.textContent = notice
    success = true
  } catch (error) {
    status.textContent = translatedError(error.message)
  } finally {
    view.loading = older.disabled = false
    older.afterPage(success)
  }
}

// The tab strip and chat columns share a width and a horizontal scroll position.
for (const [source, peer] of [['chat-tabs', 'session-page'], ['session-page', 'chat-tabs']]) {
  $(source).addEventListener('scroll', () => {
    if (page !== 'session' || !$('session-page').classList.contains('multi')) return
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
  if (!panel || page !== 'session') return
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
    const tab = event.target.closest('.session-tab')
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
  if (!event.repeat && !input.disabled && !send.disabled && (input.value.trim() || !input.required)) input.form.requestSubmit(send)
})

function previewTabs(tabs, activeIndex) {
  const panes = $('session-page')
  const primary = panes.querySelector('.primary-chat')
  primary.style.order = activeIndex
  primary.classList.toggle('last-column', activeIndex === tabs.length)
  panes.classList.toggle('multi', Boolean(tabs.length))
  for (const [tab, view] of sideChats) {
    if (!tabs.includes(tab)) {
      view.composerGutter?.disconnect()
      view.panel.remove()
      sideChats.delete(tab)
    }
  }
  for (const [index, tab] of tabs.entries()) {
    const order = index < activeIndex ? index : index + 1
    if (sideChats.has(tab)) {
      sideChats.get(tab).panel.classList.toggle('last-column', order === tabs.length)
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
    panel.classList.toggle('last-column', order === tabs.length)
    const body = node('div', undefined, 'chat-view')
    const area = node('div', undefined, 'history')
    const messages = node('ol')
    const status = node('p', t('Loading conversation…'), 'subtle')
    status.classList.add('surface-status')
    const older = button(t('Load earlier events'), () => refreshPane(view, true))
    older.hidden = true
    area.append(older, status, messages)
    watchEarlier(area, older)
    body.append(area)
    panel.append(header, body)
    panes.append(panel)
    const view = { tab, area, older, status, panel, body, folder, pill, messages, session: {},
      machine: tab.machine, id: tab.session, expanded: operationState(tab.machine, tab.session), cache: new Map(), events: [] }
    const key = chatKey(tab.machine, tab.session)
    const saved = chatCache.get(key)
    if (saved) {
      chatCache.delete(key)
      view.events = [...saved.events.values()].sort(eventOrder)
      view.expanded = saved.expandedActivity
      view.cache = saved.taskResults
      moveRows(messages, saved.nodes)
      status.textContent = ''
      older.hidden = !saved.moreEvents
      observeHistory(messages)
    }
    const existing = terminals.get(tab)
    if (existing) {
      panel.append(existing.root)
      body.hidden = !existing.root.hidden
    }
    view.composerGutter = observeComposerGutter(area)
    sideChats.set(tab, view)
    paneComposer(view)
    if (saved) area.scrollTop = saved.top ?? area.scrollHeight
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
  head.append(back, identity)
  const area = node('div', undefined, 'history')
  const list = node('ol')
  const status = node('p', t('Loading conversation…'), 'subtle')
  const older = button(t('Load earlier events'), () => refreshWorker(view, true))
  older.hidden = true
  area.append(older, status, list)
  watchEarlier(area, older)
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
  let success = false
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
    success = true
  } catch (error) {
    view.status.hidden = false
    view.status.textContent = error.message
  } finally {
    view.busy = view.older.disabled = false
    view.older.afterPage(success)
  }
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
  const data = await accountData(tab.machine, session)
  if (!badge.isConnected) return
  const account = data?.accounts?.find(a => a.agent === session.agent && a.id === id)
  const names = accountNames(tab.machine, isAgy(session.agent) ? agyAgent : session.agent, id)
  const label = names.name || account?.label?.trim() || (isAgy(session.agent) ? 'Google' : '')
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
  if (session?.session_id === tab.session) {
    const avatar = topicAvatar(topic, tab.title, session.agent, tab.session, session)
    if (isAgy(session.agent)) avatar.classList.toggle('has-work', sessionHealth(session) === 'working')
    return avatar
  }
  return topicAvatar(null, tab.title, null, tab.session)
}
function tabDetails(tab) {
  const session = tabSession(tab)
  const info = node('span', undefined, 'tab-identity')
  const name = session ? sessionTitle(session) : tab.title
  const title = node('strong', name, 'row-title')
  info.append(title)
  if (session) {
    const meta = node('span', undefined, 'tab-meta')
    const health = sessionHealth(session)
    const state = node('span', healthLabel(health), 'session-pill')
    state.dataset.health = health
    state.title = activityText(session.activity?.phrase) || healthLabel(health)
    const path = node('span', session.cwd || '', 'row-title')
    path.title = session.cwd || ''
    meta.append(state)
    if (managerTopic(session)) meta.append(node('small', t('Manager'), 'tab-manager'))
    meta.append(path)
    info.append(meta)
  }
  return info
}
const deck = chatDeck({ detachedGroup, onReopenTool: id => id === 'projects' ? projectsPage() : computersPage(), onTool:revealTool, onCloseTool:releaseTool,
  onOrganize: dialog => presentTool('groups', 'Tab groups', 'tab-groups', dialog),
  onDetach: !detachedGroup && window.__CAPROCK_NATIVE__ && window.ipc?.postMessage
    ? id => window.ipc.postMessage('detach-group:' + id) : undefined,
  node, button, glyph, stagger, tabIcon, tabAccount, tabDetails, syncView, onSelect: selectTab, onGallery: sessionGallery, onPreview: previewTabs, onInspect: renderInspector,
  onCreate: () => { if ($('workspace').classList.contains('collapsed')) sidebar(true) },
  onTelegram: () => activateTelegram([...telegramViews].find(([, view]) => !view.hidden)?.[0] || 'manage'),
  onCloseTelegram: () => {
    for (const view of telegramViews.values()) view.remove()
    telegramViews.clear()
  },
  onSettings: () => settingsPage(),
  onCloseSettings: () => $('settings-view').replaceChildren(),
  onHtml: () => show('html'),
  onForget: (tab) => { workerChats.delete(tab); disposeTerminal(tab); chatCache.delete(chatKey(tab.machine, tab.session)); navigation++ },
  onClose: () => {
  rememberChat()
  saveScreen('welcome')
  active = null
  show('welcome')
  drawSessions()
  renderInspector()
} })
deck.render()

if (pluginEnabled('html') && window.__CAPROCK_NATIVE__ && window.ipc?.postMessage) {
  function requestHtml(path = '') {
    if (!desktop() || connection.role !== 'owner') return
    const key = crypto.randomUUID().replaceAll('-', '')
    const receive = ({ detail }) => {
      if (detail?.key !== key) return
      window.removeEventListener('deca-html', receive)
      if (!detail.path || !desktop() || connection.role !== 'owner') return
      if (!detail.ok) return reviewAction(t('Cannot open this file. Choose a local UTF-8 HTML file up to 16 MB.'), true)
      deck.report(detail.path.replaceAll('\\', '/'), key)
    }
    window.addEventListener('deca-html', receive)
    window.ipc.postMessage('open-html:' + key + ':' + path)
  }
  $('open-html').hidden = false
  $('open-html').onclick = () => {
    if ($('chat-group-dialog').open) $('chat-group-dialog').close()
    requestHtml()
  }
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[data-html-path]')
    if (!link) return
    event.preventDefault()
    const source = messageSources.get(link.closest('.message'))
    if (source && source.machine !== 'local') return reviewAction(t('This file is on another computer.'), true)
    requestHtml(link.dataset.htmlPath)
  })
  document.addEventListener('keydown', event => {
    if (event.ctrlKey && event.code === 'KeyO' && !event.altKey && !event.shiftKey && !event.metaKey &&
        !event.defaultPrevented && !event.isComposing && !document.querySelector('dialog[open]:not(.tool-form)') &&
        !event.target.closest?.('.terminal, .xterm')) {
      event.preventDefault()
      if (!event.repeat) requestHtml()
    }
  })
}

document.addEventListener('click', async event => {
  const button = event.target.closest?.('[data-document-action]')
  if (!button || !desktop() || connection.role !== 'owner') return
  const source = messageSources.get(button.closest('.message'))
  const card = button.closest('.document-card')
  if (source?.machine !== 'local' || !source.session || !card) return
  const status = card.querySelector('[role=status]')
  button.disabled = true
  status.textContent = ''
  try {
    await onTarget('local', 'sessions/' + encode(source.session) + '/artifact-action', 'POST', {
      path: card.dataset.documentPath, mode: button.dataset.documentAction,
    })
    if (button.dataset.documentAction === 'copy') showFileCopied(button)
  } catch (error) {
    status.textContent = error.message || t('File action failed')
  } finally {
    button.disabled = false
  }
})

function activityDetails(key, title, className, expandedActivity) {
  const details = node('details', undefined, className)
  const summary = node('summary', title)
  details.append(summary)
  details.open = expandedActivity.has(key)
  summary.onclick = () => {
    if (details.open) expandedActivity.delete(key)
    else expandedActivity.add(key)
    expandedActivity.persist?.()
  }
  return details
}

function conversationText(event) {
  if (event.agent_id || event.payload?.sidechain || !['turn.user', 'turn.assistant'].includes(event.kind)) return ''
  const text = event.kind === 'turn.user' ? event.payload?.prompt || event.payload?.text : event.payload?.text
  return typeof text === 'string' && text.trim() ? text : ''
}

function conversationRow(text, user, agent, documents) {
  const row = node('li', undefined, 'message ' + (user ? 'user' : 'assistant'))
  const note = user && desktop() ? voicePlayer(text) : null
  row.append(node('strong', user ? t('You') : agent, 'message-speaker'))
  if (note) row.append(note.player, prose(note.transcript))
  else row.append(prose(text, { documents }))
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
    }, onTarget, true)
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

// Let floating surfaces share the window's native acrylic through the workspace.
if (root.dataset.native && window.CSS?.supports('mask-composite', 'exclude') && typeof ResizeObserver !== 'undefined') {
  const workspace = $('workspace')
  let panel
  const placeCutout = () => {
    const { left, top } = workspace.getBoundingClientRect()
    const { x, y, width, height } = panel.getBoundingClientRect()
    const bounds = { x: x - left, y: y - top, w: width, h: height }
    for (const [name, value] of Object.entries(bounds)) {
      workspace.style.setProperty('--floating-cutout-' + name, value + 'px')
    }
  }
  const resize = new ResizeObserver(() => { if (panel) placeCutout() })
  const syncCutout = () => {
    const visible = selector => Array.from(document.querySelectorAll('body > ' + selector)).at(-1)
    const next = visible('[popover]:popover-open') ?? visible('dialog:modal') ??
      visible(':is(.account-tip, .operation-hover):not([hidden])')
    if (next !== panel) {
      resize.disconnect()
      panel?.removeAttribute('data-native-glass-panel')
      panel = next
      workspace.toggleAttribute('data-floating-cutout', Boolean(panel))
      if (panel) {
        panel.setAttribute('data-native-glass-panel', '')
        resize.observe(panel)
        resize.observe(workspace)
      }
    }
    if (panel) placeCutout()
  }
  const changes = new MutationObserver(syncCutout)
  changes.observe(document.body, { childList: true })
  for (const popup of [accountTip, operationHover]) {
    changes.observe(popup, { attributes: true, attributeFilter: ['hidden', 'style'] })
  }
  document.addEventListener('toggle', event => {
    if (event.target.matches?.('[popover], dialog')) syncCutout()
  }, true)
  window.addEventListener('resize', () => requestAnimationFrame(syncCutout))
}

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
  windowHistory(area, list)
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
    if (!details.open || (list.childElementCount && operationStates.get(row)?.rendered === signature)) return
    const existing = new Map([...list.children].map(block => [block.dataset.operation, block]))
    const blocks = operations.map(op => {
      const key = [op.call?.id, op.result?.id, op.outcome].join(':')
      const block = existing.get(key) || activityRow(op, context)
      if (!existing.has(key)) block.dataset.operation = key
      return block
    })
    if (existing.size) updateRows(list, blocks)
    else list.replaceChildren(...blocks)
    operationStates.get(row).rendered = signature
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

// Share a cursor across panes. Initial history may already have an orange reply.
const attention = new Map()
function seedAttention(machine, id, events) {
  if (!desktop()) return
  const key = readKey(machine, id)
  if (!attention.has(key)) attention.set(key, {
    through: events.reduce((max, event) => Math.max(max, Number(event.id) || 0), 0),
    reply: null,
  })
}

function readingPane(tab) {
  if (page !== 'session') return false
  const view = composerFor(tab.machine, tab.session)
  return view && !(view.panel ? view.body : $('chat-view')).hidden
}

const pendingReplies = new WeakSet()
const tailChecks = new WeakMap()
const canFinish = session => ['idle', 'done', 'ended', 'waiting-on-you'].includes(sessionHealth(session))
function turnText(event) {
  const final = event.kind === 'turn.end' && !event.payload?.interrupted && event.payload?.last_assistant_message
  return typeof final === 'string' ? final.trim() : conversationText(event)
}

// Inactive groups need only the latest top-level turns, without tools, media or DOM.
async function pollReply(tab, session) {
  if (pendingReplies.has(tab)) return
  const { machine, session: id } = tab
  const revision = session.activity?.at && [session.activity.at, sessionHealth(session)].join('/')
  const last = tailChecks.get(tab)
  if (revision && revision === last?.revision && Date.now() - last.time < 15000) return
  pendingReplies.add(tab)
  try {
    const tail = await onTarget(machine, 'sessions/' + encode(id) + '/reply-tail')
    if (!Array.isArray(tail) || !deck.tabs().includes(tab) || readingPane(tab)) return
    tailChecks.set(tab, { revision, time: Date.now() })
    seedAttention(machine, id, tail)
    let candidate, reply, completion = 0
    for (const event of tail.sort(eventOrder)) {
      if (event.agent_id || event.payload?.sidechain) continue
      const text = turnText(event)
      if (event.kind === 'turn.user') candidate = null
      if (event.kind === 'turn.assistant' && text) candidate = event
      if (event.kind !== 'turn.end') continue
      const same = candidate && !event.payload?.interrupted && (!text || turnText(candidate).trim() === text)
      if (same || text) {
        reply = same ? candidate : event
        completion = event.id
      }
      candidate = null
    }
    if (candidate && canFinish(session)) { reply = candidate; completion = 0 }
    if (reply) notifyReply(machine, id, String(reply.id), completion, reply.ts)
  } catch {
    // Preserve unread state while the computer is unreachable.
  } finally { pendingReplies.delete(tab) }
}

function notifyReply(machine, session, id, completion, ts) {
  const key = readKey(machine, session)
  const unread = (readReplies.get(key) ?? (desktop() && stored(key))) !== id
  deck.mark(machine, session, unread, ts, id)
  if (!unread) return
  const cursor = attention.get(key)
  if (!cursor || !desktop()) return
  // A turn.end can finalize an existing assistant row without adding a bubble.
  const boundary = Math.max(Number(id), Number(completion))
  const fresh = boundary > cursor.through && cursor.reply !== id
  cursor.through = Math.max(cursor.through, boundary)
  cursor.reply = id
  if (fresh) window.ipc?.postMessage('reply-attention')
}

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
  if (row) acknowledgeReply(row)
}, true)

function acknowledgeReply(row) {
  const source = messageSources.get(row)
  const key = readKey(source.machine, source.session)
  readReplies.set(key, row.dataset.eventId)
  deck.mark(source.machine, source.session, false)
  if (desktop()) stored(key, row.dataset.eventId)
  row.classList.remove('unread-reply')
}

let visitedReply
async function nextUnread() {
  const shown = $('messages').querySelector('.unread-reply')
  if (shown && shown === visitedReply && page === 'session' && !$('chat-view').hidden && !workerChats.has(deck.active())) {
    const bounds = $('history').getBoundingClientRect()
    const row = shown.getBoundingClientRect()
    if (row.bottom > bounds.top && row.top < bounds.bottom) acknowledgeReply(shown)
  }
  visitedReply = null
  const tab = deck.latestUnread()
  if (!tab) return
  await selectTab(tab)
  if (page !== 'session' || deck.active() !== tab) return
  if (workerChats.delete(tab)) mountWorkers()
  if (tab.terminal) showTab('chat')
  const panel = $('session-page').querySelector('.primary-chat')
  markColumn(panel)
  panel.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  const reveal = () => {
    if (page !== 'session' || deck.active() !== tab) return
    const row = $('messages').querySelector('.unread-reply')
    if (!row) return
    row.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    visitedReply = row
  }
  if ($('messages').querySelector('.unread-reply')) reveal()
  else {
    const observer = new MutationObserver(() => { observer.disconnect(); reveal() })
    observer.observe($('messages'), { childList: true })
    setTimeout(() => observer.disconnect(), 10000)
  }
}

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
  let completion = 0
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
    const text = turnText(event)
    if (end && assistant && !event.payload?.interrupted && (!text || assistant.text === text)) {
      reply = assistant.row
      completion = event.id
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
    const documents = !user && desktop() && connection.role === 'owner' && context.machine === 'local'
    let row = prior
    if (!sourceRow || sourceRow.speaker !== speaker || sourceRow.ts !== event.ts ||
        sourceRow.kind !== event.kind || sourceRow.machine !== context.machine || sourceRow.session !== context.id ||
        (user && sourceRow.text !== text)) {
      row = conversationRow(text, user, speaker, documents)
      if (user && context.worker) row.firstChild.textContent = t('Assigned task')
      sourceRow = { text, speaker, ts: event.ts, kind: event.kind, machine: context.machine, session: context.id }
      messageSources.set(row, sourceRow)
      row.dataset.eventId = event.id
      const stamp = node('time', eventTime(event))
      stamp.title = event.ts
      row.firstChild.append(stamp)
    } else if (sourceRow.text !== text) {
      row.querySelector(':scope > .prose').replaceWith(prose(text, { documents }))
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
      completion = event.id
      finals.add(row)
    }
    rows.push(row)
  }
  flush()
  if (assistant && canFinish(context.session)) {
    reply = assistant.row
    completion = 0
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
  if (!context.worker) {
    highlightReply(reply)
    if (reply) notifyReply(context.machine, context.id, reply.dataset.eventId, completion, messageSources.get(reply)?.ts)
  }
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
  updateJump()
}, true)
$('older').onclick = () => refreshChat(true)

async function restoreLocalSession(session) {
  if (!sessionAgentEnabled(session)) throw new Error(t('Enable an agent in Plugins first.'))
  const action = canContinueCodex(session, 'local') ? '/continue-codex' : '/restore'
  const result = await onTarget('local', 'sessions/' + encode(session.session_id) + action, 'POST')
  if (!result?.session_id) throw new Error(t('This session could not be restored after interruption.'))
  return result
}

function telegramRestorable() {
  if (!localTopics() || !allowWork('local') || nexusUnavailable) return []
  const archived = archivedSessions('local')
  return sessions.filter(s => !s.alfred_private && !archived.has(s.session_id) &&
    (canContinueCodex(s, 'local') || canRestoreOwned(s, 'local')) &&
    !nexusTopics.some(r => r.session === s.session_id || r.workers?.includes(s.session_id)))
}

async function restoreTelegramSession(session) {
  const current = telegramRestorable().find(s => s.session_id === session.session_id)
  if (!current) throw new Error(t('This session could not be restored after interruption.'))
  const result = await restoreLocalSession(current)
  await refreshTelegramSessions()
  return result.session_id
}

$('restore-session').onclick = async () => {
  const control = $('restore-session')
  const previous = active
  if (!previous || control.disabled || control.hidden) return
  const archived = archivedSessions(activeMachine).has(previous.session_id)
  if (archived || canArchive(previous)) return setArchived(activeMachine, previous, !archived)
  if (activeMachine !== 'local') return
  control.disabled = true
  try {
    const result = await restoreLocalSession(previous)
    if (active?.session_id !== previous.session_id || target !== 'local') return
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

if (window.__CAPROCK_NATIVE__ && pluginEnabled('voice')) {
  voiceButton($('chat-form'), () => desktop() && active && canUseTerminal(active, activeMachine) &&
    { machine: activeMachine, id: active.session_id }, sendVoice, voiceFilePrompt)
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
  const files = draftFiles.get(key)
  if (!source || !allowWork(machine) || sending.has(key) || (!voice?.audio && !text.trim() && !files?.length)) return false
  if (voice?.audio && (machine !== 'local' || !desktop())) return false
  sending.add(key)
  source.send.disabled = true
  let tracker
  try {
    if (files?.some(file => typeof file !== 'string')) {
      await prepareImages(files)
      if (draftFiles.get(key) !== files || !allowWork(machine)) throw Error(t('Message was not sent.'))
    }
    const prompt = filePrompt({ machine, id }, text)
    tracker = deliveryTracker(machine, id, prompt, Boolean(voice?.audio))
    const result = voice?.audio ? await queueAudio(id, voice.audio)
      : await onTarget(machine, 'sessions/' + encode(id) + '/message', 'POST', { text: prompt })
    const view = composerFor(machine, id)
    const session = view?.session || active
    if (result?.queued && result.queue && view?.input.form && (session?.agent || 'claude') === 'claude' && session?.owned) {
      syncQueue(machine, id, session, view.input.form, result.queue)
      tracker.clear()
    } else tracker.accepted(Boolean(result?.queued))
    if (files && draftFiles.get(key) === files) {
      draftFiles.delete(key)
      if (view?.input.form) renderFileDraft(view.input.form, machine, id)
    }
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
    tracker?.clear()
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
  const id = title === t('Projects') ? 'projects' : 'computers'
  const host = toolHost(id)
  const generation = ++manageGeneration
  host.dataset.generation = String(generation)
  host.dataset.machine = target
  host.scrollTop = 0
  deck.openTool(id, title, id === 'projects' ? 'projects-paper' : 'computer')
  revealTool(id)
  host.querySelector('h1').textContent = title
  const content = host.querySelector('.tool-content')
  content.replaceChildren(node('p', t('Loading…'), 'subtle'))
  const machine = target
  builder(machine).then((children) => {
    if (host.dataset.generation === String(generation) && host.dataset.machine === machine && target === machine) {
      content.replaceChildren(...children)
      stagger(content, 0, 14)
    }
  }).catch((error) => {
    if (host.dataset.generation === String(generation) && host.dataset.machine === machine && target === machine) {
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
    if (remove) editBar.append(button(removeLabel, async () => {
      if (!await reviewAction(removeLabel + ' “' + name + '”?')) return
      try { await remove() } catch (failure) { error.textContent = failure.message }
    }))
    attachForm(form, save)
  } else editBar.append(node('strong', name))
  form.append(editBar, node('small', details), error)
  return form
}

function projectsPage(filter = '', reload = false) {
  manage(t('Projects'), async (machine) => {
    if (reload) projectTeams = projectSnapshot = null
    const request = manageGeneration
    const [grouping, teamList] = await Promise.all([
      projectSnapshot === machine ? null : onTarget(machine, 'projects'),
      readProjectTeams(machine),
    ])
    if (machine !== target || request !== manageGeneration) return []
    if (grouping) {
      projects = grouping.projects || []
      projectSnapshot = machine
      drawSessions()
    }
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
        if (target === machine && editor.isConnected) projectsPage('', true)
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
    const records = sessions
    let historyRequest
    function listing() {
      if (records.length < 80 || connection.mode === 'phone') return Promise.resolve({rows: records, partial: incompleteSessions})
      return historyRequest ??= onTarget(machine, 'sessions?history=true').then(history => {
        const index = new Map(history.map(item => [item.session_id, item]))
        for (const live of records) index.set(live.session_id, live)
        return {rows: [...index.values()], partial: incompleteSessions || history.length >= 2000}
      }).catch(() => {
        historyRequest = null
        return {rows: records, partial: true}
      })
    }
    for (const session of records) {
      if (session.status !== 'ended' && !session.detached) ownerOf(session, owners)?.sessions.push(session)
    }
    const sections = new Map()
    const cards = []
    const folders = new Map()
    const byProject = new Map()
    const refresh = () => { if (machine === target && query.isConnected) projectsPage(query.value, true) }
    for (const { project, sessions: open } of groups.toSorted((a, b) => Number(isProjectPinned(b.project)) - Number(isProjectPinned(a.project)))) {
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
      byProject.set(project, row)
      const options = projectOptions(project)
      info.append(title)
      const icon = button('', () => customizeProject(project), 'project-icon')
      icon.append(projectImage(options.icon))
      icon.title = t('Folders and icon')
      icon.setAttribute('aria-label', icon.title)
      head.append(icon, info)
      const description = button(options.description || t('No description'), () => customizeProject(project), 'project-description')
      description.title = t('Edit description')
      description.setAttribute('aria-label', description.title + ' · ' + description.textContent)
      const paths = node('div', undefined, 'project-folder-list')
      const allPaths = [project.root, ...options.folders]
      for (const path of allPaths) {
        const id = folderKey(path)
        if (!folders.has(id)) folders.set(id, { path, projects: new Set() })
        folders.get(id).projects.add(project)
        const item = node('small')
        item.append(glyph('folder'), node('span', path))
        paths.append(item)
      }
      const actions = node('div', undefined, 'project-actions')
      actions.append(button(t('Add folder'), () => customizeProject(project)))
      paths.append(actions)
      const error = node('p', '', 'error')
      const pin = button('', async () => {
        pin.disabled = true
        error.textContent = ''
        try { await setProjectPinned(project, !isProjectPinned(project)); syncPin() }
        catch (failure) { error.textContent = failure.message }
        finally { pin.disabled = false }
      }, 'pin-project')
      function syncPin() {
        const pinned = isProjectPinned(project)
        pin.textContent = pinned ? '★' : '☆'
        pin.title = pinned ? t('Unpin') : t('Pin')
        pin.setAttribute('aria-label', pin.title)
        pin.setAttribute('aria-pressed', String(pinned))
      }
      syncPin()
      head.append(galleryButton(async () => {
        const {rows} = await listing()
        if (target === machine && head.isConnected) openGallery(project.name,
          rows.filter(s => ownerOf(s, owners)?.project === project))
      }), pin)
      dragProjectPin(row, project)
      if (editable) {
        const location = 'projects/' + encode(project.id)
        const create = button('', () => launch(project), 'project-create')
        create.append(glyph('plus'))
        create.title = t('New agent')
        create.setAttribute('aria-label', create.title)
        const edit = manageItem(project.name, project.root, async (data) => {
          await onTarget(machine, location, 'PATCH', data)
          refresh()
        })
        const remove = button('', async () => {
          if (remove.disabled || machine !== target || !allowWork(machine)) return
          remove.disabled = true
          error.textContent = ''
          try {
            if (!await reviewAction(t('Remove project {name} from the list? Files and sessions will be kept.', {name:project.name}))) return
            if (target !== machine || !row.isConnected || !allowWork(machine)) return
            await onTarget(machine, location, 'DELETE', {})
            if (machine !== target) return
            projectSnapshot = null
            setProjectHidden(project.id, true)
            projects = projects.filter(item => item.id !== project.id)
            drawSessions()
            refresh()
          } catch (failure) { error.textContent = translatedError(failure.message) }
          finally { remove.disabled = false }
        }, 'project-remove')
        remove.append(glyph('unpin-bin'), node('span', t('Delete project')))
        remove.setAttribute('aria-label', t('Delete project') + ' · ' + project.name)
        actions.append(remove)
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
        head.append(create, change)
        row.append(edit)
      }
      row.prepend(head, description, paths, error)
      const shortcuts = node('div', undefined, 'project-chats')
      for (const session of open) {
        const link = button(sessionTitle(session), () => selectSession(session), 'session-pill row-title')
        link.dataset.health = sessionHealth(session)
        link.title = sessionTitle(session) + ' · ' + healthLabel(link.dataset.health)
        shortcuts.append(link)
      }
      if (open.length) row.append(shortcuts)
      const keywords = [project.name, options.description, ...allPaths, project.team_name, key, ...open.map(sessionTitle)]
      cards.push({ row, keywords: keywords.join(' ').toLocaleLowerCase() })
      sections.get(key).append(row)
    }
    const views = node('div', undefined, 'project-views')
    const results = node('div', undefined, 'project-results')
    const empty = node('p', undefined, 'subtle')
    let rows
    function projectLink(project) {
      return button(project.name, () => {
        query.value = project.name
        showView('projects')
        byProject.get(project).querySelector('.project-icon').focus()
      }, 'project-reference')
    }
    function addRow(row, ...keywords) {
      rows.push({ row, keywords: keywords.join(' ').toLocaleLowerCase() })
      results.append(row)
    }
    let generation = 0
    let filterSessions
    async function showView(view) {
      const current = ++generation
      filterSessions = null
      for (const tab of views.children) tab.setAttribute('aria-pressed', String(tab.dataset.view === view))
      results.replaceChildren()
      rows = []
      if (view === 'projects') {
        rows = cards
        results.append(...sections.values())
      } else if (view === 'folders') {
        for (const { path, projects } of folders.values()) {
          const row = node('article', undefined, 'project-index-row')
          row.append(glyph('folder'), node('strong', path), ...Array.from(projects, projectLink))
          addRow(row, path, ...Array.from(projects, p => p.name))
        }
      } else {
        empty.hidden = true
        results.append(node('p', t('Loading…'), 'subtle'))
        const page = await listing()
        if (generation !== current || target !== machine || !views.isConnected) return
        const archive = archivedSessions(machine)
        const entries = []
        function index(session, archived) {
          const project = ownerOf(session, owners)?.project
          const past = session.status === 'ended' || session.detached
          if ((view === 'archive') !== archived || (view === 'recent' && !past) || (view === 'unassigned' && project)) return
          const title = sessionTitle(session)
          const health = sessionHealth(session)
          const keywords = [title, session.session_id, agentName(session), session.cwd, healthLabel(health),
            project?.name || t('No project')].join(' ').toLocaleLowerCase()
          entries.push({session, title, health, project, keywords, archived})
        }
        for (const session of page.rows) index(session, archive.delete(session.session_id) && session.status === 'ended')
        for (const stub of archive.values()) index({...stub, status:'ended', archiveStub:true}, true)
        function render(matches, limit) {
          results.replaceChildren()
          if (page.partial) results.append(node('small', t('Some sessions may be missing.'), 'subtle'))
          for (const {session, title, health, project, archived} of matches.slice(0, limit)) {
            const row = node('article', undefined, 'project-index-row')
            row.dataset.sessionId = session.session_id
            const open = button('', () => session.archiveStub ? selectTab({machine, session:session.session_id}) : selectSession(session), 'project-session-link')
            const status = node('small', healthLabel(health), 'session-pill')
            status.dataset.health = health
            open.append(node('strong', title), node('small', [agentName(session), session.cwd].filter(Boolean).join(' · ')))
            row.append(open, status, project ? projectLink(project) : node('small', t('No project')))
            if (archived || canArchive(session)) {
              row.append(button(t(archived ? 'Unarchive session' : 'Archive session'), () => {
                setArchived(machine, session, !archived)
                showView(view)
              }, 'archive-session'))
            } else if (canContinueCodex(session, machine)) {
              row.append(button(t('Continue'), () => {
                openSidebarSession(session)
                if (activeMachine === 'local' && active?.session_id === session.session_id) $('restore-session').click()
              }, 'continue-codex'))
            }
            results.append(row)
          }
          if (matches.length > limit) results.append(button(t('Show more'), () => render(matches, limit + 50)))
          empty.hidden = matches.length > 0
          empty.textContent = entries.length ? t('No matches') : t('No sessions')
        }
        filterSessions = term => render(entries.filter(entry => entry.keywords.includes(term)), 50)
        return query.oninput()
      }
      empty.textContent = rows.length ? t('No matches') : view === 'sessions' ? t('No sessions') : t('No projects on this computer.')
      query.oninput()
    }
    for (const [view, name] of [['projects', t('Projects')], ['folders', t('Folders')], ['sessions', t('Sessions')],
      ['unassigned', t('No project')], ['recent', t('Recent sessions')], ['archive', t('Archived sessions')]]) {
      const tab = button(name, () => { query.value = ''; showView(view) })
      tab.dataset.view = view
      views.append(tab)
    }
    query.oninput = () => {
      const term = query.value.trim().toLocaleLowerCase()
      if (filterSessions) return filterSessions(term)
      for (const { row, keywords } of rows) row.hidden = !keywords.includes(term)
      if (rows === cards) {
        for (const section of sections.values()) section.hidden = !section.querySelector('article:not([hidden])')
      }
      empty.hidden = rows.some(({ row }) => !row.hidden)
    }
    showView('projects')
    return [views, tools, editor, results, empty]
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
  for (const detail of document.querySelectorAll('#computers-view [data-machine]')) {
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

function settingsSections(slots) {
  const panels = slots.filter(Boolean)
  const shell = node('div', undefined, 'settings-shell')
  const menu = node('div', undefined, 'settings-menu')
  menu.setAttribute('role', 'group')
  menu.setAttribute('aria-label', t('Settings'))
  const sections = [
    ['controls', 'Folders and permissions'], ['sun', 'Theme and motion'],
    ['pulse', 'App and daemon'], ['mobile', 'Pair a device'],
    ['telegram', 'Bot and topics'], ['people', 'Accounts and limits'],
    ['keys', 'Keyboard shortcuts'],
  ]
  const buttons = panels.map((panel, index) => {
    const slot = slots.indexOf(panel)
    panel.id = 'setting-' + slot
    const title = panel.querySelector('h2').textContent
    const [icon, description] = panel.classList.contains('orbit-media')
      ? ['orbit', 'ArgoLink · fal.ai · Tripo3D']
      : panel.classList.contains('plugins') ? ['cube', 'Enable plugins']
      : sections[connection.mode === 'phone' ? [1, 3][slot] : slot]
    const control = button(undefined, () => {
      panels.forEach((item, i) => {
        item.hidden = index !== i
        buttons[i].setAttribute('aria-pressed', String(i === index))
      })
      stored('deca.settings.' + connection.mode, String(slot))
      panel.onSelected?.()
    })
    const copy = node('span')
    copy.append(node('strong', title), node('small', t(description)))
    control.append(glyph(icon), copy)
    control.setAttribute('aria-label', title)
    control.setAttribute('aria-controls', panel.id)
    return control
  })
  const pluginIndex = panels.findIndex(panel => panel.classList.contains('plugins'))
  if (pluginIndex >= 0) {
    for (const [slot, id] of [[2,'daemon'],[4,'telegram'],[5,'codex'],[6,'hotkeys'],[7,'orbit']]) {
      const panel = slots[slot]
      if (!panel) continue
      const jump = button(t('Plugins and installation'), () => {
        buttons[pluginIndex].click()
        panels[pluginIndex].querySelector('[data-plugin="' + id + '"]')?.scrollIntoView?.({block:'center'})
      }, 'plugin-jump')
      jump.type = 'button'
      jump.prepend(glyph('cube'))
      panel.append(jump)
    }
  }
  menu.append(...buttons)
  // Keep the stored panel indices stable while prioritizing media in navigation.
  const media = panels.findIndex(panel => panel.classList.contains('orbit-media'))
  if (media >= 0) menu.insertBefore(buttons[media], buttons[1])
  shell.append(menu, ...panels)
  const selected = Number(stored('deca.settings.' + connection.mode))
  const initial = buttons[panels.indexOf(slots[selected])] || buttons[0]
  initial.click()
  return shell
}

function signIns(data) {
  return (data?.accounts || []).filter((item) =>
    supportsSignIn(item.agent) && /^[a-z0-9]{1,32}$/.test(item.id || '') &&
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

function accountEditor(item, refresh, error, position) {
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
  editor.append(field(t('Subscription name'), name), field(t('Tab abbreviation'), short),
    ...(position ? [field(t('Ring position'), position)] : []), save,
    button(t('Reset'), () => { name.value = short.value = ''; apply() }))
  return editor
}

window.addEventListener('deca-agy-status', ({ detail }) => {
  document.querySelector('.agy-account')?.showStatus(detail)
})
window.addEventListener('focus', () => {
  const card = document.querySelector('.agy-account')
  if (card && card.getClientRects().length) card.check()
})

function agyAccount(error) {
  const row = node('section', undefined, 'subscription-row agy-account')
  const head = node('div', undefined, 'subscription-head')
  const identity = node('div', undefined, 'subscription-identity')
  const title = node('strong')
  const caption = node('small')
  const describe = () => {
    const names = accountNames('local', agyAgent, 'default')
    title.textContent = names.name || 'Google'
    if (names.short) title.append(node('small', names.short))
  }
  describe()
  identity.append(title, caption)
  const badges = node('div', undefined, 'subscription-badges')
  const state = node('span')
  state.setAttribute('role', 'status')
  badges.append(state)
  head.append(agentMark(agyAgent), identity, badges)
  const actions = node('div', undefined, 'subscription-actions')
  const editor = accountEditor({ agent: agyAgent, id: 'default', label: 'Google' }, describe, error)
  editor.hidden = true
  const edit = button(t('Edit'), () => {
    editor.hidden = !editor.hidden
    edit.setAttribute('aria-expanded', String(!editor.hidden))
    if (!editor.hidden) editor.querySelector('input').focus()
  })
  edit.prepend(glyph('controls'))
  edit.setAttribute('aria-expanded', 'false')
  const note = node('small', '', 'subtle agy-note')
  const connect = mode => {
    error.textContent = ''
    note.textContent = t(mode === 'manual' ? 'Open the link from the terminal. Paste the Google code only into that terminal.' :
      'Finish Google sign-in and leave the CLI window open until it completes.')
    window.ipc.postMessage('sign-in:antigravity:' + mode)
  }
  const login = button(t('Sign in with Google'), () => connect('default'), 'primary agy-sign-in')
  const manual = button(t('Sign in with a code'), () => connect('manual'), 'agy-manual')
  const check = button(t('Check CLI'), () => row.check(), 'agy-check')
  const models = node('span', undefined, 'agy-models')
  models.hidden = true
  badges.append(models)
  login.disabled = manual.disabled = true
  actions.append(login, manual, check, edit)
  row.append(head, note, actions, editor)
  row.check = () => {
    if (check.disabled) return
    check.disabled = true
    models.hidden = true
    if (!caption.textContent) caption.textContent = 'Antigravity CLI'
    state.textContent = t('Checking sign-in…')
    state.dataset.state = 'pending'
    window.ipc.postMessage('antigravity-status')
  }
  row.showStatus = ({ installed, version, signed_in, models: available }) => {
    check.disabled = false
    caption.textContent = ['Antigravity CLI', version, installed && t('Installed')].filter(Boolean).join(' · ')
    state.textContent = t(!installed ? 'CLI not installed' : signed_in == null ? 'Unavailable' :
      signed_in ? 'Signed in' : 'Sign-in required')
    state.dataset.state = signed_in ? 'ready' : 'waiting'
    models.hidden = !signed_in
    models.dataset.state = available ? 'ready' : 'waiting'
    models.textContent = t(available ? 'Models available' : 'Models not verified')
    login.disabled = manual.disabled = !installed
    manual.hidden = Boolean(signed_in)
    login.textContent = t(signed_in ? 'Sign in again' : 'Sign in with Google')
    note.textContent = !installed ? t('CLI not installed') : signed_in === false ?
      t('Google CLI is signed out. If browser sign-in did not work, use a code.') :
      signed_in == null ? t('CLI check failed. Try again.') : available ?
        t('Ready to start a terminal session.') : t('Signed in. Could not fetch the model list.')
  }
  return row
}

const signingIn = new Set()
window.addEventListener('deca-account-finished', ({ detail }) => {
  signingIn.delete(detail.key)
  accountCache.delete('local')
  document.querySelector('.subscriptions')?.finished(detail)
})

function subscriptionPanel() {
  const panel = node('section', undefined, 'panel subscriptions')
  const list = node('div', undefined, 'subscription-list')
  const error = node('p', '', 'error')
  error.setAttribute('role', 'alert')
  const agent = node('select')
  agent.name = 'agent'
  fill(agent, signInAgents)
  const label = input('label')
  label.placeholder = t('Subscription name')
  label.required = true
  const form = node('form', undefined, 'subscription-add')
  const add = node('button', t('Add subscription'), 'primary')
  const addTitle = node('strong', t('Additional profile'))
  addTitle.prepend(glyph('plus'))
  form.append(addTitle, node('small', t('A separate sign-in keeps your main profile unchanged.'), 'subtle'), field(t('Agent'), agent), field(t('Subscription name'), label), add)
  const refresh = button(t('Refresh'), () => update())
  refresh.prepend(glyph('refresh'))
  const header = node('div', undefined, 'panel-row orbit-heading')
  header.append(node('h2', t('Subscriptions')), refresh)
  panel.append(header, node('p', t('On this computer. The default applies only to new sessions.'), 'subtle'), error, list, form)
  const google = launchEnabled(agyAgent) && window.ipc?.postMessage ? agyAccount(error) : null
  if (google) form.before(google)
  if (!signInAgents.length) {
    form.remove()
    list.remove()
    if (!google) {
      refresh.remove()
      panel.querySelector('p.subtle').textContent = pluginEnabled('kimi')
        ? t('Kimi runs through Claude Code using its Kimi subscription.')
        : t('Enable an agent in Plugins first.')
    }
  }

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
    box.append(node('summary', t('Sign-in command')))
    box.append(
      node('p', t('Run this command in a new terminal on this computer, complete sign-in, then click Refresh. On Windows use PowerShell.'), 'subtle'),
      command, copy)
    return box
  }

  let pending
  panel.finished = detail => update(null, detail)
  async function update(change, result) {
    if (refresh.disabled) { if (result) pending = result; return }
    if (!change && !result) google?.check()
    if (!signInAgents.length) return
    refresh.disabled = add.disabled = true
    error.textContent = ''
    try {
      const created = await change?.()
      accountCache.delete('local')
      const items = signIns(await onTarget('local', 'sign-ins'))
      if (target === 'local') drawAccounts(items)
      const signed = orderedAccounts('local', items)
      const positions = new Map()
      function positionFor(item) {
        if (!signed.includes(item) || signed.length < 2) return null
        const select = node('select')
        select.name = 'ring-position'
        positions.set(item, select)
        fill(select, signed.map((_, i) => [i, ringPosition(i, signed.length)]), signed.indexOf(item))
        select.onchange = () => {
          const previous = signed.indexOf(item)
          signed.splice(previous, 1)
          signed.splice(Number(select.value), 0, item)
          const value = JSON.stringify(signed.map(ringKey))
          if (stored(ringOrderKey('local'), value) !== value) {
            signed.splice(signed.indexOf(item), 1)
            signed.splice(previous, 0, item)
            error.textContent = t('Could not save names')
          } else error.textContent = ''
          signed.forEach((a, i) => { positions.get(a).value = String(i) })
          if (target === 'local') drawAccounts(items)
        }
        return select
      }
      const rows = items.map((item) => {
        const row = node('section', undefined, 'subscription-row')
        const top = node('div', undefined, 'subscription-head')
        const identity = node('div', undefined, 'subscription-identity')
        const title = node('strong')
        const agentName = item.agent === 'codex' ? 'Codex' : 'Claude Code'
        const key = item.agent + ':' + item.id
        const fresh = created?.id === item.id
        const caption = node('small', [agentName, t(item.id === 'default' ? 'Main profile' : 'Additional profile'), item.account].filter(Boolean).join(' · '))
        identity.append(title, caption)
        const badges = node('div', undefined, 'subscription-badges')
        if (item.preferred) badges.append(node('span', t('Default')))
        const status = node('span', t(item.signed_in ? 'Signed in' : 'Sign-in required'))
        status.dataset.state = item.signed_in ? 'ready' : 'waiting'
        status.setAttribute('role', 'status')
        badges.append(status)
        top.append(glyph(item.agent), identity, badges)
        row.append(top)
        if (item.signed_in) {
          const windows = currentQuotas(item)
          if (windows.length) {
            const limits = node('div', undefined, 'subscription-limits')
            limits.append(node('small', t('Remaining')))
            appendQuotaLines(limits, windows)
            row.append(limits)
          } else row.append(node('small', t('Limits unavailable'), 'subtle'))
        }
        const describe = () => {
          const names = accountNames('local', item.agent, item.id)
          const fallback = item.label && !/^own sign-in$/i.test(item.label) ? item.label : t('Default account')
          title.textContent = names.name || fallback
          if (names.short) title.append(node('small', names.short))
        }
        describe()
        const actions = node('div', undefined, 'subscription-actions')
        const edit = button(t('Edit'), () => {
          editor.hidden = !editor.hidden
          edit.setAttribute('aria-expanded', String(!editor.hidden))
          if (!editor.hidden) editor.querySelector('input').focus()
        })
        edit.prepend(glyph('controls'))
        edit.setAttribute('aria-expanded', 'false')
        const editor = accountEditor(item, () => {
          describe()
          if (target === 'local') drawAccounts(items)
        }, error, positionFor(item))
        editor.hidden = true
        const note = node('small', '', 'subtle')
        note.setAttribute('role', 'status')
        const native = desktop() && window.ipc?.postMessage
        if (native) {
          const start = button(t(item.signed_in ? 'Sign in again' : 'Sign in') + ' · ' + agentName, () => {
            if (signingIn.has(key)) return
            signingIn.add(key)
            start.disabled = true
            note.textContent = t('Complete sign-in in the CLI window.')
            window.ipc.postMessage('sign-in:' + key)
          }, 'primary open-login')
          start.disabled = signingIn.has(key)
          if (start.disabled) note.textContent = t('Complete sign-in in the CLI window.')
          else if (result?.key === key) note.textContent = t(result.failed ? 'Sign-in did not finish. Check the CLI and try again.' :
            item.signed_in ? 'Signed in' : 'Sign-in required')
          else if (fresh) note.textContent = t('Profile created. Sign in to use it.')
          actions.append(start)
          if (fresh) row.classList.add('fresh-profile')
        }
        const check = button(t('Check sign-in'), () => update(null, { key }))
        check.prepend(glyph('refresh'))
        actions.append(check, edit)
        row.append(note, actions, editor)
        if (item.signed_in && !item.preferred) {
          actions.append(button(t('Make default'), () => update(async () => {
            await onTarget('local', 'sign-ins/' + encode(item.id), 'PATCH', { agent: item.agent })
          }), 'prefer-account'))
        }
        if (item.login_command) {
          const box = login(item)
          box.open = !native && fresh
          row.append(box)
        }
        return row
      })
      list.replaceChildren(...rows)
      list.querySelector('.fresh-profile .open-login')?.focus()
    } catch (failure) {
      error.textContent = failure.message
    } finally {
      refresh.disabled = add.disabled = false
      if (pending) {
        const next = pending
        pending = null
        void update(null, next)
      }
    }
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

function orbitPanel() {
  const panel = node('section', undefined, 'panel orbit-media')
  const note = node('small', '', 'subtle')
  note.setAttribute('role', 'status')
  const cards = node('div', undefined, 'connection-content')
  const refresh = button(t('Refresh'), () => load())
  const heading = node('div', undefined, 'orbit-heading')
  refresh.prepend(glyph('refresh'))
  heading.append(node('h2', 'Orbit Media'), refresh)
  panel.append(heading, note, cards)
  let busy = false
  function lock(value) {
    busy = value
    panel.querySelectorAll('button,input').forEach(el => { el.disabled = value })
  }
  async function load(action, value) {
    if (busy) return
    lock(true)
    note.textContent = t(action ? 'Saving…' : 'Reading connection…')
    try {
      if (action) await api('orbit-media', 'POST', { action, value })
      const state = await api('orbit-media')
      draw(state)
      note.textContent = action === 'login' ? t('Finish sign-in in the browser, then refresh.') :
        state.signedIn == null || state.configured == null ? t('Check that Orbit Media is running.') :
        action ? t('Saved.') : ''
    } catch {
      note.textContent = t(action === 'folder' ? 'Choose an existing local folder.' : 'Could not complete the request. Check Orbit Media and try again.')
    } finally { lock(false) }
  }
  function draw(state) {
    cards.replaceChildren()
    const card = (name, status, active) => {
      const row = node('section', undefined, 'orbit-card')
      const head = node('div')
      const icon = glyph({ ArgoLink: 'landscape', 'fal.ai': 'wave', Tripo3D: 'cube' }[name])
      head.append(icon, node('strong', name), node('small', t(status), active ? 'orbit-ok' : 'subtle'))
      row.append(head)
      cards.append(row)
      return row
    }
    const { signedIn, configured, environment } = state
    const argo = card('ArgoLink', signedIn == null ? 'Unavailable' : signedIn ? 'Signed in' : 'Signed out', signedIn)
    if (signedIn && state.account) argo.append(node('small', state.account))
    if (signedIn) {
      argo.append(button(t('Sign out'), async () => {
        if (await reviewAction(t('Sign out of ArgoLink on this computer?'))) load('logout')
      }))
    } else if (signedIn === false) {
      const server = input('argo-server')
      server.type = 'url'
      server.autocomplete = 'off'
      server.placeholder = 'https://'
      argo.append(field(t('ArgoLink server URL for first sign-in'), server),
        button(t('Sign in with browser'), () => {
          if (server.reportValidity()) load('login', server.value.trim())
        }))
    } else {
      argo.append(button(t('Start Orbit Media'), () => load('start')))
    }
    const fal = card('fal.ai', configured == null ? 'Unavailable' : configured ? 'Key configured' : 'Key required', configured)
    if (environment) fal.append(node('small', t('The environment key takes priority.')))
    else if (configured != null) {
      const key = input('orbit-key')
      key.type = 'password'
      key.autocomplete = 'new-password'
      key.placeholder = t(configured ? 'New API key' : 'API key')
      const actions = node('div', undefined, 'connection-actions')
      actions.append(button(t(configured ? 'Replace key' : 'Save key'), async () => {
        if (!key.value.trim()) return key.focus()
        const value = key.value
        if (configured && !await reviewAction(t('Replace the fal.ai key? Studio OAuth will stay connected.'))) return
        if (!key.isConnected || key.value !== value) return
        load('save-key', value)
        key.value = ''
      }))
      if (configured) actions.append(button(t('Remove key'), async () => {
        if (await reviewAction(t('Remove the fal.ai key? Studio OAuth will stay connected.'))) load('remove-key')
      }))
      fal.append(field(t('fal.ai API key'), key), actions)
    }
    const studio = card('Tripo Studio', 'Reading connection…', false)
    const badge = studio.querySelector('small')
    const detail = node('small', t('Personal account · Studio credits'))
    const studioLogin = button(t('Sign in to Tripo Studio'), async () => {
      studioLogin.disabled = true
      try {
        const result = await api('orbit-studio', 'POST', {})
        detail.textContent = t(result.opened ? 'Finish sign-in in the browser, then refresh.' :
          'Check Orbit and Codex, then refresh.')
      } catch {
        detail.textContent = t('Check Orbit and Codex, then refresh.')
      } finally { studioLogin.disabled = false }
    })
    studio.append(detail, studioLogin)
    api('orbit-studio').then(result => {
      if (!studio.isConnected) return
      studioLogin.hidden = !!result.connected
      badge.textContent = result.connected ? t('Connected') : result.needsLogin ? t('Signed out') : t('Unavailable')
      badge.className = result.connected ? 'orbit-ok' : 'subtle'
      detail.textContent = result.connected
        ? t('OAuth · {count} tools · Studio credits', { count: result.tools })
        : result.needsLogin ? 'codex mcp login tripo-studio' : t('Check Orbit and Codex, then refresh.')
    }).catch(() => { badge.textContent = t('Unavailable') })
    const tripo = card('Tripo3D / fal.ai', configured == null ? 'Unavailable' : configured ? 'Via fal.ai' : 'Set up fal.ai', configured)
    tripo.append(node('small', t('P2 for text and images, H3.5 for multiple views. Billed by fal.ai.')))
    const folder = input('tripo-folder', state.folder)
    folder.placeholder = t('Default folder')
    const actions = node('div', undefined, 'connection-actions')
    actions.append(button(t('Browse'), () => chooseFolder('local', folder)),
      button(t('Save'), () => load('folder', folder.value)),
      button(t('Reset'), () => load('folder', '')))
    tripo.append(field(t('Model folder for fal.ai downloads'), folder), actions)
  }
  panel.onSelected = () => load()
  return panel
}


async function settingsPage(restoring = false) {
  deck.openSettings(restoring === true)
  show('settings')
  $('settings-page').setAttribute('aria-current', 'page')
  saveScreen('settings-page')
  // Keep the live forms and scroll position until the tab or its group closes.
  const view = $('settings-view')
  if (view.firstElementChild && !view.firstElementChild.classList.contains('error')) return
  const loading = node('p', t('Loading…'), 'subtle')
  view.replaceChildren(loading)
  view.scrollTop = 0
  try {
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
      view.replaceChildren(settingsSections([appearance, phone]))
      return
    }
    const settings = await api('settings').catch(error => {
      if (!desktop()) throw error
      if (loading.isConnected) {
        const panel = pluginSettings({api,node,button,glyph})
        view.replaceChildren(node('p', error.message, 'error'), panel)
        panel.onSelected()
      }
      return null
    })
    if (!loading.isConnected) return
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
      await api('settings', 'PUT', { ...data, update_checks: updates.checked, memory: memory.checked })
      feedback.textContent = t('Saved.')
    })
    const feedback = node('p', '', 'subtle')
    feedback.setAttribute('role', 'status')
    general.append(feedback)
    const startup = node('section', undefined, 'panel')
    startup.append(node('h2', t('Startup')))
    if (document.documentElement.dataset.native === 'windows') startup.append(startupOption(true))
    startup.append(startupOption(false))
    const connections = connectionPanels({ api, node, button, field, fill, input, checkLabel, attachForm, telegramAccount, telegramEnabled:pluginEnabled('telegram') })
    if (desktop() && connections[1]) telegramOverview(connections[1])
    view.replaceChildren(settingsSections([general, appearance, startup, ...connections, subscriptionPanel(),
      desktop() && shortcutPanel && shortcutPanel(), pluginEnabled('orbit') && orbitPanel(),
      desktop() && pluginSettings({api,node,button,glyph})]))
  } catch (error) {
    if (loading.isConnected) view.replaceChildren(node('p', error.message, 'error'))
  }
}

function checkLabel(text, control) {
  const label = node('label', undefined, 'check')
  label.append(control, text)
  return label
}

$('projects-page').onclick = () => projectsPage()
$('computers-page').onclick = computersPage
$('settings-page').onclick = settingsPage
if (!detachedGroup && window.__CAPROCK_NATIVE__ && window.ipc?.postMessage) {
  // The guide can install Orbit Core before the first daemon connection.
  firstRun({ api, node, button, glyph }).catch(() => {}).then(connect)
} else {
  connect()
}
function pollOpenChats() {
  if (connection.role && connection.role !== 'unpaired') {
    refreshChat()
    refreshSideChat()
    if (page === 'session' && active) {
      for (const child of workerChats.values()) if (child.root.isConnected) void refreshWorker(child)
    }
    const visible = new Set()
    if (desktop() && !document.hidden && !$('sidebar').hidden) visible.add(target)
    if (page === 'session' && active) visible.add(activeMachine)
    for (const view of sideChats.values()) visible.add(view.machine)
    if (desktop()) for (const tab of deck.tabs()) visible.add(tab.machine)
    for (const machine of visible) void pollActivity(machine)
  }
}
setInterval(() => {
  if (!document.hidden) pollOpenChats()
}, 2500)
window.addEventListener('deca-minimized-poll', () => {
  if (desktop() && document.hidden) pollOpenChats()
})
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
