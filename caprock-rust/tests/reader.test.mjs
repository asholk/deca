// Run with node --test tests/reader.test.mjs after installing the sibling UI dependencies.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { JSDOM } = createRequire(new URL('../../ui/package.json', import.meta.url))('jsdom')
const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8')
const dom = new JSDOM(html, { url: 'http://127.0.0.1:22777/', pretendToBeVisual: true })
for (const name of ['window', 'document', 'Option', 'localStorage', 'NodeFilter', 'FormData', 'Event', 'location', 'MutationObserver', 'innerWidth', 'innerHeight']) {
  globalThis[name] = dom.window[name]
}
window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }
const css = readFileSync(new URL('../web/workspace.css', import.meta.url), 'utf8')
function tokens(theme) {
  if (theme.startsWith('paper-')) {
    const base = tokens(theme === 'paper-dark' ? 'duat' : 'light')
    return { ...base, ...readTokens(`:root[data-preset="${theme}"] {`) }
  }
  const selector = theme === 'light' ? ':root[data-theme="light"] {' : ':root {'
  return readTokens(selector)
}
function readTokens(selector) {
  return Object.fromEntries([...css.split(selector)[1].split('}')[0].matchAll(/(--[a-z-]+): (#[a-f0-9]{6})[;]/g)]
    .map(([, key, value]) => [key, value]))
}
globalThis.getComputedStyle = (root) => ({
  getPropertyValue: (key) => root.style.getPropertyValue(key) || tokens(root.dataset.preset || root.dataset.theme)[key] || '#222222',
})
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} })
globalThis.ResizeObserver = class { observe() {} disconnect() {} }
const timers = []
globalThis.setInterval = (callback, delay) => { timers[delay] = callback }
const displays = []
window.Terminal = class {
  constructor(options) { this.options = options; displays.push(this) }
  loadAddon() {} open() {} blur() {} focus() {} onData() { return { dispose() {} } }
  dispose() { this.closed = true }
}
window.FitAddon = { FitAddon: class { fit() {} } }
const frames = []
const errors = []
window.addEventListener('error', (event) => errors.push(event.message))
globalThis.WebSocket = class {
  static OPEN = 1
  readyState = 1
  send(value) { frames.push(JSON.parse(value)) }
  close() {}
}
window.__CAPROCK_NATIVE__ = true
const ipc = []
window.ipc = { postMessage(value) { ipc.push(value) } }
const appearanceKey = 'caprock-rust.window-appearance'
localStorage.setItem(appearanceKey, JSON.stringify({
  accent: '#aabbcc', background: '#112233', transparency: 43, blur: 'soft',
}))
localStorage.setItem('deca.language', 'en')
const session = { session_id: 'a', name: 'Report', cwd: 'D:/app/src', agent: 'codex', owned: true, activity: { health: 'working' } }
const projects = [{ id: 1, name: 'Docs', root: 'D:/docs' }, { id: 2, name: 'Workspace', team_code: 'AL', team_name: 'Alpha', root: 'D:/app' }]
const event = (id, kind, payload, tool) => ({ id, kind, payload, tool, ts: new Date(1700000000000 + id * 1000).toISOString() })
let betaReplyId = 10
const mediaUpdates = []
const messages = [
  event(1, 'turn.user', { prompt: 'Check the build.' }),
  event(2, 'tool.pre', { tool_use_id: 'id', tool_input: { cmd: 'npm test' } }, 'Bash'),
  event(3, 'tool.post', { tool_use_id: 'id', is_error: true, exit_code: 1, tool_response: 'clipped' }),
  event(4, 'tool.post', { tool_use_id: 'outside', tool_name: 'Read' }),
  event(5, 'turn.assistant', { text: 'Checking **tests**.' }),
  event(6, 'tool.pre', { tool_use_id: 'worker', tool_input: { message: 'Investigate' } }, 'spawn_agent'),
]
const reads = []
let overflow = false
let extraSessions = []
let topics = []
const accounts = [{ agent: 'codex', id: 'default', label: 'Primary', signed_in: true, preferred: true }]
globalThis.fetch = async (url, opts) => {
  const path = url.replace('/api/', '').replace('target/local/', '')
  reads.push([path, opts.method, opts.body && JSON.parse(opts.body)])
  if (path === 'sign-ins' && opts.method === 'POST') {
    accounts.push({ ...JSON.parse(opts.body), id: 'abc123ef', signed_in: false, login_command: 'fixture login' })
    return { ok: true, json: async () => ({ id: 'abc123ef' }) }
  }
  if (path === 'sign-ins/abc123ef' && opts.method === 'PATCH') {
    for (const account of accounts) account.preferred = account.id === 'abc123ef'
  }
  const data = {
    nexus: { topics },
    'sessions/a/subagents': { working: [{ agent_id: 'kid', description: 'Review code', asking: true }] },
    'sessions/a/subagents/kid/events': { events: [
      { ...event(101, 'turn.assistant', { text: '**Worker output**', sidechain: true }), agent_id: 'kid' },
      { ...event(102, 'turn.assistant', { text: 'Wrong child' }), agent_id: 'other' },
    ] },
    'sessions/a/subagents/kid': { calls: [{ tool: 'Read', detail: 'notes.md' }] },
    connection: { mode: 'desktop', role: 'owner' }, overview: { working: 1, total: 1, machines: [] },
    'sessions?active=true': [session, { ...session, session_id: 'older', name: 'Older', cwd: 'D:/docs' }],
    sessions: [
      ...(overflow ? Array.from({ length: 77 }, (_, i) => ({ session_id: 'past' + i, status: 'ended' })) : []),
      { ...session, stats: { tokens_in: 80, tokens_out: 20, cache_read: 5 } },
      { ...session, session_id: 'b', name: 'Beta', cwd: 'D:/docs', activity: { health: 'idle' } },
      { ...session, session_id: 'c', name: 'Notes', cwd: 'D:/docs', activity: { health: 'done' } },
      ...extraSessions,
    ],
    'sessions/media/events': [
      event(50, 'tool.pre', { tool_use_id: 'start', tool_input: { command: 'pwd' } }, 'Bash'),
      event(51, 'tool.pre', { tool_use_id: 'picture', tool_input: { file_path: 'assets/frame 1.png' } }, 'Read'),
      event(52, 'tool.post', { tool_use_id: 'picture' }),
      event(53, 'tool.pre', { tool_use_id: 'middle', tool_input: { command: 'pwd' } }, 'Bash'),
      event(54, 'tool.pre', { tool_use_id: 'video', tool_input: { path: 'clip.mp4' } }, 'view_video'),
      event(55, 'tool.pre', { tool_use_id: 'end', tool_input: { path: 'notes.md' } }, 'Read'),
      ...mediaUpdates,
    ],
    'sessions/b/events': [
      event(8, 'tool.pre', { tool_use_id: 'beta', tool_input: { command: 'echo beta' } }),
      event(9, 'tool.post', { tool_use_id: 'beta' }),
      event(betaReplyId, 'turn.assistant', { text: 'Beta reply' }),
    ],
    'sessions/b/task-result?event=9': { output: 'Beta result' },
    'sessions/c/events': [event(11, 'turn.user', { prompt: 'Notes input' })],
    'sessions/a/permission-mode': { mode: 'workspace-write', source: 'last-turn', approval: 'on-request' },
    subscriptions: { accounts }, 'sign-ins': { accounts },
    launch: { session_id: 'a', cwd: 'D:/app' },
    catalog: { agents: [{ id: 'codex', ready: true }], home: 'C:/Home' },
    projects: { projects }, 'project-teams': { teams: [{ code: 'AL', name: 'Alpha' }] },
    'sessions/a/events': messages, 'sessions/a/task-result?event=3': { output: 'failed: complete output' },
    'desktop-startup': { available: true, enabled: opts.method === 'PUT' },
    autostart: { available: true, enabled: true },
  }[path] || {}
  return { ok: true, json: async () => structuredClone(data) }
}
const one = (selector) => document.querySelector(selector)
const all = (selector) => Array.from(document.querySelectorAll(selector))
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const click = async (selector) => { one(selector).click(); await tick() }
await import('../web/workspace.js')
await tick()

test('four presets keep separate colors and restore glass settings after paper', async () => {
  const root = document.documentElement
  const get = () => JSON.parse(localStorage.getItem(appearanceKey))
  assert.equal(one('#appearance-accent, #appearance-background, [data-gradient]'), null)
  assert.equal(get().palettes, undefined)
  assert.equal(all('.technical input[type=color]').length, 7)
  assert.equal(all('.tone-ramp i').length, 35)
  assert.ok(one('#toggle-inspector + .window-controls'))
  assert.equal(get().transparency, 43)
  assert.equal(get().blur, 'soft')
  assert.equal(all('#appearance-themes [data-choose-theme]').length, 4)
  await click('[data-choose-theme="paper-light"]')
  assert.equal(root.dataset.material, 'paper')
  assert.equal(root.dataset.theme, 'light')
  assert.equal(one('#appearance-transparency').value, '0')
  assert.ok(one('#appearance-transparency').disabled)
  assert.ok(ipc.includes('blur-off'))
  await click('#theme-toggle')
  assert.equal(root.dataset.preset, 'paper-dark')
  assert.equal(root.dataset.theme, 'duat')
  await click('[data-choose-theme="duat"]')
  assert.equal(one('#appearance-transparency').value, '43')
  assert.equal(one('#appearance-transparency').disabled, false)
  assert.equal(ipc.filter(value => value.startsWith('blur-')).at(-1), 'blur-soft')
  assert.equal(one('#work-value').textContent, '1 / 1')
  assert.match(one('.recent-session').textContent, /Report/)
  assert.equal(all('[id]').length, new Set(all('[id]').map((item) => item.id)).size)
  for (const use of all('use')) assert.ok(one(use.getAttribute('href')))
})

test('technical colors persist per preset and reset independently', async () => {
  const selector = '#window-palette [data-tone=info] input'
  const start = one(selector).value
  one(selector).value = '#181818'
  one(selector).dispatchEvent(new Event('input'))
  assert.match(one('#window-palette [data-tone=info] small').textContent, /! /)
  assert.equal(JSON.parse(localStorage.getItem('deca.technical-colors')).duat.info, '#181818')
  await click('#theme-toggle')
  assert.equal(one(selector).value, tokens('light')['--info'])
  await click('#theme-toggle')
  assert.equal(one(selector).value, '#181818')
  await click('#window-palette button')
  assert.equal(one(selector).value, start)
})

test('all themes keep surfaces, text and controls neutral', () => {
  for (const theme of ['duat', 'light', 'paper-light', 'paper-dark']) {
    const colors = tokens(theme)
    for (const name of ['page', 'panel', 'surface', 'field', 'text', 'muted', 'faint', 'ink', 'terminal', 'inactive', 'selected', 'tab-fill', 'message-fill']) {
      const value = colors['--' + name]
      assert.match(value, /^#([a-f0-9]{2})\1\1$/, theme + ' ' + name)
      if (theme.startsWith('paper')) assert.ok(value !== '#ffffff' && value !== '#000000')
    }
  }
})

test('default text and status colors are readable in all four presets', () => {
  const luminance = (hex) => hex.slice(1).match(/../g).reduce((sum, channel, index) => {
    const v = parseInt(channel, 16) / 255
    return sum + [0.2126, 0.7152, 0.0722][index] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  }, 0)
  for (const theme of ['duat', 'light', 'paper-dark', 'paper-light']) {
    const colors = tokens(theme)
    const panel = luminance(colors['--panel'])
    for (const name of ['text', 'muted', 'faint', 'info', 'ok', 'warn', 'danger', 'delegate', 'ink', 'inactive', 'cyan', 'claude']) {
      const ink = luminance(colors['--' + name])
      assert.ok((Math.max(ink, panel) + .05) / (Math.min(ink, panel) + .05) >= 4.5, theme + ' ' + name)
    }
  }
  assert.doesNotMatch(css, /text-shadow:/)
  assert.match(css, /--terminal: #00000000/)
})

function drag(from, to) {
  const dataTransfer = { setData() {} }
  for (const [element, name] of [[from, 'dragstart'], [to, 'dragover'], [to, 'drop'], [from, 'dragend']]) {
    const event = new window.Event(name, { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer, clientX: 0, clientY: -1 })
    element.dispatchEvent(event)
  }
}

test('reorder, hide and restore projects without changing files or project membership', async () => {
  const prefs = () => JSON.parse(localStorage.getItem('deca.project-layout.local'))
  assert.equal(one('#project-count').textContent, '1 / 2')
  const [docs, workspace] = all('.project-handle')
  drag(workspace, docs)
  assert.deepEqual(prefs().order, [2, 1])
  drag(one('.project-handle'), one('.hidden-projects > summary'))
  assert.deepEqual(prefs().hidden, [2])
  assert.equal(one('#project-count').textContent, '1 / 2')
  await click('.hidden-projects .project-visibility')
  assert.deepEqual(prefs().hidden, [])
  assert.equal(one('.project-handle').title, 'Workspace')
  assert.ok(!reads.some(([, method]) => method !== 'GET'))
  await click('#projects-page')
  assert.equal(one('.project-tools input').value, '')
  assert.equal(all('.project-card:not([hidden])').length, 2)
})

test('sidebar plus presets the project immediately without toggling or starting it', async () => {
  assert.equal(all('.project-handle .group-count').length, 2)
  assert.equal(all('.project-handle .project-session-add').length, 2)
  for (const project of projects) {
    const heading = all('.project-handle').find((el) => el.title === project.name)
    const expanded = heading.parentElement.open
    const add = heading.querySelector('.project-session-add')
    assert.equal(add.previousElementSibling.textContent, project.id === 1 ? '2' : '1')
    assert.equal(add.nextElementSibling.className, 'icon project-visibility')
    add.click()
    assert.equal(one('#launch-dialog').open, true)
    assert.equal(one('#launch-project').value, String(project.id))
    assert.equal(one('#launch-folder').value, project.root)
    await tick()
    assert.equal(one('#launch-project').value, String(project.id))
    assert.equal(one('#launch-folder').value, project.root)
    assert.equal(heading.parentElement.open, expanded)
    assert.ok(reads.some(([path]) => path === 'projects/' + project.id + '/worktrees'))
    await click('#launch-dialog .close')
  }
  assert.ok(!reads.some(([path]) => path === 'launch'))
})

test('No project separates live and past sessions without duplicates or project actions', async () => {
  extraSessions = [
    { ...session, session_id: 'outside', name: 'Outside', cwd: 'D:/docs-old' },
    { ...session, session_id: 'closed', name: 'Closed', cwd: '', status: 'ended' },
    { ...session, session_id: 'inside', name: 'Inside', cwd: 'D:/docs', status: 'ended' },
  ]
  await click('#refresh')
  assert.equal(one('.unassigned-sessions > summary .row-title').textContent, 'No project')
  assert.equal(one('.unassigned-sessions > summary .group-count').textContent, '1')
  assert.equal(one('.unassigned-sessions .project-session-add'), null)
  assert.equal(one('.unassigned-sessions > .group-sessions > .session-item').dataset.sessionId, 'outside')
  assert.equal(one('.unassigned-sessions details .session-item').dataset.sessionId, 'closed')
  assert.equal(all('.unassigned-sessions .session-item').length, 2)
  assert.equal(all('.session-item[data-session-id="closed"]').length, 1)
  const input = one('#workspace-search')
  input.value = 'Outside'
  input.dispatchEvent(new window.Event('input'))
  assert.equal(all('.unassigned-sessions .session-item').length, 1)
  input.value = ''
  input.dispatchEvent(new window.Event('input'))
  extraSessions = []
  await click('#refresh')
  assert.equal(one('.unassigned-sessions'), null)
})

test('native directory selection and nested create payload with opt-in Git', async () => {
  await click('#project-add')
  await click('#create-project')
  await click('#project-browse')
  const pick = ipc.at(-1)
  assert.match(pick, /^pick-folder:\d+:/)
  const id = Number(pick.split(':')[1])
  window.dispatchEvent(new window.CustomEvent('deca-folder', { detail: { id: id + 1, path: 'D:/wrong' } }))
  assert.equal(one('#project-path').value, '')
  window.dispatchEvent(new window.CustomEvent('deca-folder', { detail: { id, path: 'E:/Work' } }))
  one('#new-folder-name').value = 'Fresh'
  await click('#submit-project')
  assert.deepEqual(reads.find(([path, method]) => path === 'projects' && method === 'POST')[2],
    { create: { parent: 'E:/Work', name: 'Fresh', git_init: false } })
  await click('#new-agent')
  await click('[data-backend="codex"]')
  assert.equal(one('#backend').value, 'codex')
  assert.equal(one('#launch-extra').open, false)
  await click('#browse-folder')
  const nextId = Number(ipc.at(-1).split(':')[1])
  window.dispatchEvent(new window.CustomEvent('deca-folder', { detail: { id: nextId, path: 'E:/Work/Fresh' } }))
  assert.equal(one('#launch-folder').value, 'E:/Work/Fresh')
  await click('#launch-dialog .close')
  assert.ok(!reads.some(([path]) => path === 'launch'))
})

test('group columns track input focus and keep independent drafts', async () => {
  await click('#recent-list .recent-session')
  assert.equal(one('#session-name').textContent, 'Report')
  drag(one('.chat-tab'), one('.chat-group-add'))
  const name = one('#folder-list input')
  name.value = 'Review'
  name.dispatchEvent(new window.Event('input'))
  await click('#chat-group-form .primary')
  for (const title of ['Beta', 'Notes']) {
    drag(all('.session-item').find((row) => row.title.startsWith(title)), one('.family-head:last-child'))
  }
  assert.equal(all('#chat-tabs .chat-tab').length, 3)
  assert.equal(all('.chat-tab-open > .topic-avatar').length, 3)
  await click('.family-name')
  assert.equal(all('.chat-tab').length, 0)
  await click('.family-head:last-child .family-name')
  await click('.chat-tab-open')
  assert.equal(all('.chat-preview').length, 2)
  assert.ok(one('#session-page').classList.contains('multi'))
  assert.equal(one('.primary-chat').style.order, '0')
  for (const [source, peer, offset] of [['#chat-tabs', '#session-page', 55], ['#session-page', '#chat-tabs', 25]]) {
    one(source).scrollLeft = offset
    one(source).dispatchEvent(new window.Event('scroll'))
    assert.equal(one(peer).scrollLeft, offset)
  }
  assert.equal(all('.tab-split, #chat-layout, .deck-split').length, 0)
  assert.equal(all('.chat-preview .message').length, 2)
  assert.equal(all('#session-page .chat-view > .history > ol').length, 3)
  assert.equal(all('#session-page .session-head .session-identity').length, 3)
  await click('.chat-preview .operations > summary')
  await click('.chat-preview .operation > summary')
  assert.match(one('.chat-preview .tool-result').textContent, /Beta result/)
  assert.equal(all('.composer .voice-mic').length, 3)
  assert.equal(all('.composer .voice-mic use[href="#icon-mic"]').length, 3)
  assert.equal(all('.composer .primary use[href="#icon-send"]').length, 3)
  const expandedKey = 'deca.expanded.' + JSON.stringify(['local', 'b'])
  assert.equal(JSON.parse(localStorage.getItem(expandedKey)).length, 2)
  await click('.chat-preview .reading-bar button')
  assert.deepEqual(JSON.parse(localStorage.getItem(expandedKey)), [])
  assert.equal(all('#messages .operations[open]').length, 0)
  await click('#toggle-inspector')
  const facts = one('#inspector-session').textContent
  for (const expected of ['Workspace', 'D:/app/src', 'Primary', '105', 'Workspace write', 'Last turn']) assert.ok(facts.includes(expected), expected)
  assert.equal(all('#inspector select').length, 0)
  one('#chat-input').value = 'draft'
  one('#chat-input').dispatchEvent(new window.Event('input'))
  const other = one('.chat-preview[style*="order: 1"]')
  assert.equal(all('#session-page .composer').length, 3)
  const input = other.querySelector('textarea')
  assert.ok(!input.disabled)
  input.value = 'Message for Beta'
  input.dispatchEvent(new Event('input'))
  input.focus()
  assert.ok(other.classList.contains('is-current'))
  assert.ok(one('.chat-tab:nth-child(2).is-current'))
  const enter = options => input.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true, ...options,
  }))
  assert.ok(enter({ shiftKey: true }))
  assert.ok(enter({ isComposing: true }))
  assert.equal(reads.filter(([path]) => path === 'sessions/b/message').length, 0)
  assert.equal(enter({}), false)
  assert.equal(enter({ repeat: true }), false)
  await tick()
  assert.deepEqual(reads.find(([path]) => path === 'sessions/b/message')[2], { text: 'Message for Beta' })
  assert.equal(input.value, '')
  assert.equal(other.querySelector('.composer + .surface-status').textContent, '')
  assert.equal(one('#chat-input').value, 'draft')
  input.value = 'Beta draft'
  input.dispatchEvent(new Event('input'))
  await click('.chat-preview[style*="order: 1"] .pane-focus')
  assert.equal(one('#chat-input').value, 'Beta draft')
  assert.equal(one('.primary-chat').style.order, '1')
  assert.equal(one('#session-name').textContent, 'Beta')
  await click('#chat-tabs .chat-tab-open')
  assert.equal(one('#chat-input').value, 'draft')
  assert.equal(all('.tab-focus').length, 0)
  assert.equal(all('.chat-preview').length, 2)
  assert.ok(one('.primary-chat.is-current'))
  assert.equal(all('#chat-groups button').length, 1)
  await click('.chat-group-add')
  drag(one('#folder-list .folder-chip'), one('#new-folder-group'))
  assert.equal(all('#folder-list .folder-zone').length, 2)
  await click('#chat-group-cancel')
  assert.equal(all('.family-head').length, 2)
  await click('.chat-group-add')
  await click('#folder-list .folder-chip')
  await click('#loose-tabs .folder-target')
  await click('#chat-group-form .primary')
  assert.equal(all('#chat-tabs .chat-tab').length, 1)
  await click('#toggle-inspector')
  assert.ok(!css.includes('--scene'))
  assert.ok(!/:root\[data-native\].*var\(--(?:chrome|glaze)\)/.test(css))
  assert.deepEqual(errors, [])
})

test('the folder stages drag and click moves until Done and retains full names', async () => {
  const { tabLabel } = await import('../web/chat-deck.js')
  assert.equal(tabLabel('DECA \u00b7 Desktop chat'), 'Desktop chat')
  assert.equal(tabLabel('CO_MultiWord'), 'MultiWord')
  assert.equal(tabLabel('Build server'), 'Build server')
  assert.equal(tabLabel('Project / Task - API v2'), 'API v2')
  await click('.chat-group-add')
  assert.equal(all('#loose-tabs .folder-chip').length, 3)
  assert.equal(all('#loose-tabs .folder-tag').length, 2)
  drag(one('#loose-tabs .folder-chip:not(:has(.folder-tag))'), one('#new-folder-group'))
  assert.equal(all('#loose-tabs .folder-chip').length, 3)
  assert.equal(all('#loose-tabs .folder-tag').length, 3)
  await click('#folder-list .folder-zone:nth-child(2) .folder-chip')
  await click('#folder-list .folder-target')
  await click('#chat-group-form .primary')
  assert.equal(all('.family-head').length, 3)
  assert.equal(all('#chat-tabs .chat-tab').length, 2)
  assert.equal(JSON.parse(localStorage.getItem('deca.chat-deck.v1')).groups.length, 2)
})

test('all tabs stay visible during group and tab reordering and cancel is atomic', async () => {
  const saved = () => JSON.parse(localStorage.getItem('deca.chat-deck.v1'))
  const original = saved()
  assert.equal(one('#chat-tabs').nextElementSibling.id, 'chat-groups')
  assert.ok(one('.topbar > #group-lane .family-name'))
  const start = ipc.length
  for (const selector of ['.family-name', '[data-window-drag]']) {
    one(selector).dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 220, clientY: 24 }))
    one(selector).dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
  }
  assert.deepEqual(ipc.slice(start), ['drag', 'maximize'])
  await click('.chat-group-add')
  const rows = () => all('#folder-list .folder-zone:first-child .folder-chip')
  const names = rows().map(row => row.title)
  drag(rows()[1], rows()[0])
  assert.deepEqual(rows().map(row => row.title), names.toReversed())
  drag(one('#folder-list .folder-zone:last-child .folder-grip'), one('#folder-list .folder-zone:first-child'))
  assert.equal(one('#folder-list input').value, original.groups[1].name)
  assert.equal(all('#loose-tabs .folder-chip').length, original.tabs.length)
  await click('#chat-group-cancel')
  assert.deepEqual(saved(), original)
  await click('.chat-group-add')
  drag(rows()[1], rows()[0])
  drag(one('#folder-list .folder-zone:last-child .folder-grip'), one('#folder-list .folder-zone:first-child'))
  await click('#chat-group-form .primary')
  assert.deepEqual(saved().groups.map(g => g.id), original.groups.map(g => g.id).toReversed())
  assert.deepEqual(all('#chat-tabs .chat-tab-open').map(tab => tab.title), names.toReversed())
  await click('.chat-group-add')
  drag(one('#loose-tabs .folder-chip'), one('#folder-list .folder-zone:last-child'))
  assert.equal(all('#folder-list .folder-zone:last-child .folder-chip').length, 3)
  assert.equal(all('#loose-tabs .folder-chip').length, 3)
  await click('#chat-group-cancel')
  await click('.chat-group-add')
  for (let i = 0; i < 3; i++) drag(one('#folder-list .folder-chip'), one('#loose-tabs .folder-target'))
  await click('#chat-group-form .primary')
  assert.equal(all('.family-head').length, 1)
  await click('.chat-tab-open[title="Report"]')
})

test('warm tabs restore the same message nodes synchronously, with no list request', async () => {
  const strip = one('.chat-tab-open')
  const original = one('#messages .message')
  assert.ok(original)
  const start = reads.length
  const choose = (title) => all('.chat-tab-open').find((tab) => tab.title === title).click()
  choose('Beta')
  assert.equal(JSON.parse(localStorage.getItem('deca.chat-deck.v1')).active, JSON.stringify(['local', 'b']))
  assert.equal(one('#session-name').textContent, 'Beta')
  assert.match(one('#messages').textContent, /Beta reply/)
  choose('Report')
  assert.equal(one('#messages .message'), original)
  assert.equal(one('.chat-tab-open'), strip)
  await tick()
  assert.equal(one('#session-name').textContent, 'Report')
  assert.ok(!reads.slice(start).some(([path]) => ['sessions', 'projects', 'nexus'].includes(path)))
  assert.deepEqual(errors, [])
})

test('project navigation and search, expandable operations, terminal and startup', async () => {
  await click('#projects-page')
  assert.equal(all('.project-section').length, 2)
  const filter = one('.project-tools input')
  filter.value = 'report'
  filter.oninput()
  assert.equal(all('.project-card:not([hidden])').length, 1)
  one('.project-card:not([hidden]) .project-chats button').click()
  await tick()
  assert.equal(one('.assistant .prose strong').textContent, 'tests')
  assert.equal(one('#chat-form .agent-line').textContent, 'delegating to a subagent')
  assert.ok(one('#chat-form .agent-line .codex-companion'))
  assert.equal(all('#messages .operations').length, 2)
  assert.ok(one('.operations [data-outcome="failed"]'))
  assert.ok(one('.operations [data-outcome="pending"]'))
  await click('.operations > summary')
  assert.equal(all('.operation').length, 2)
  assert.ok(!reads.some(([path]) => path.includes('sessions/a/task-result')))
  const heading = one('.operation > summary')
  const hover = one('.operation-hover')
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  heading.dispatchEvent(new window.MouseEvent('pointerenter', { clientX: 300 }))
  await pause(280)
  assert.ok(!hover.hidden && !heading.parentElement.open)
  assert.match(hover.textContent, /npm test/)
  assert.match(hover.textContent, /failed: complete output/)
  heading.dispatchEvent(new Event('pointerleave'))
  hover.dispatchEvent(new Event('pointerenter'))
  await pause(150)
  assert.ok(!hover.hidden)
  hover.dispatchEvent(new Event('pointerleave'))
  await pause(150)
  assert.ok(hover.hidden && !hover.childElementCount)
  await click('.operation > summary')
  assert.match(one('.operation-detail').textContent, /npm test/)
  assert.match(one('.tool-result').textContent, /failed: complete output/)
  const output = one('.tool-result')
  const choose = (title) => all('.chat-tab-open').find((tab) => tab.title === title).click()
  choose('Beta')
  choose('Report')
  assert.equal(one('.operation[open] .tool-result'), output)
  await tick()
  messages.push(event(7, 'turn.assistant', { text: 'Finished.' }))
  timers[2500]()
  await tick()
  assert.ok(one('.operation[open]'))
  assert.equal(one('.tool-result'), output)
  assert.equal(reads.filter(([path]) => path.includes('sessions/a/task-result')).length, 1)
  betaReplyId++
  messages.push(event(8, 'turn.end', { last_assistant_message: 'Finished.' }))
  timers[2500]()
  await tick()
  assert.equal(one('#chat-form .agent-line').textContent, '')
  assert.ok(!one('#chat-form .activity-mascot'))
  assert.equal(all('.final-answer').length, 1)
  assert.ok(one('#messages .final-answer.unread-reply'))
  assert.ok(one('.chat-preview .assistant.unread-reply'))
  await click('.chat-preview:has(.unread-reply) .history')
  assert.ok(!one('.chat-preview .unread-reply'))
  assert.ok(one('#messages .unread-reply'))
  await click('#chat-input')
  assert.ok(!one('#messages .unread-reply'))
  choose('Beta')
  await tick()
  assert.ok(!one('.unread-reply'))
  choose('Report')
  await tick()
  assert.ok(!one('.unread-reply'))
  assert.equal(all('#messages .assistant').length, 2)
  assert.equal(all('.chat-preview .assistant').length, 1)
  assert.ok(!one('.operations [data-outcome="pending"]'))
  await click('#fold-operations')
  assert.equal(all('.operations[open]').length, 0)
  await click('.chat-tab:has([aria-current="page"]) .tab-view[data-view="terminal"]')
  assert.equal(displays[0].options.allowTransparency, true)
  assert.ok(displays[0].options.theme.brightBlue)
  const darkBlue = displays[0].options.theme.blue
  await click('#theme-toggle')
  assert.notEqual(displays[0].options.theme.blue, darkBlue)
  assert.equal(displays[0].options.theme.blue, one('#window-palette [data-tone=info] input').value)
  one('.primary-chat .term-font select').value = '18'
  one('.primary-chat .term-font select').onchange()
  await click('.chat-tab:has([aria-current="page"]) .tab-view[data-view="chat"]')
  assert.ok(frames.some((frame) => frame.blur))
  await click('.chat-tab:has([aria-current="page"]) .tab-view[data-view="terminal"]')
  assert.equal(displays.length, 1)
  assert.equal(displays[0].options.fontSize, 18)
  const betaToggle = '.chat-tab:has(.chat-tab-open[title="Beta"]) .tab-view'
  await click(betaToggle)
  assert.equal(all('.term-view:not([hidden])').length, 2)
  assert.equal(displays.length, 2)
  const reportTerminal = one('.primary-chat .term-view')
  choose('Beta')
  await tick()
  assert.equal(one('.chat-preview .term-view'), reportTerminal)
  assert.equal(displays.length, 2)
  await click(betaToggle)
  assert.equal(one('.primary-chat .chat-view').hidden, false)
  assert.equal(reportTerminal.hidden, false)
  choose('Report')
  await tick()
  assert.equal(one('.primary-chat .term-view'), reportTerminal)
  assert.equal(displays.length, 2)
  await click('#settings-page')
  assert.equal(displays[0].closed, true)
  assert.equal(displays[1].closed, true)
  const motion = one('#setting-1 [data-motion-mode]')
  const popupMotion = one('#window-appearance [data-motion-mode]')
  assert.equal(motion.value, 'on')
  const speed = one('#setting-1 [data-motion-pace]')
  const popupSpeed = one('#window-appearance [data-motion-pace]')
  assert.equal(speed.value, 'smooth')
  speed.value = 'relaxed'
  speed.dispatchEvent(new Event('change'))
  assert.equal(popupSpeed.value, 'relaxed')
  assert.equal(localStorage.getItem('deca.motion-pace'), 'relaxed')
  assert.equal(document.documentElement.style.getPropertyValue('--pace'), '1.26')
  motion.value = 'off'
  motion.dispatchEvent(new Event('change'))
  assert.equal(popupMotion.value, 'off')
  assert.ok(speed.disabled && popupSpeed.disabled)
  assert.equal(document.documentElement.dataset.motion, 'off')
  popupMotion.value = 'on'
  popupMotion.dispatchEvent(new Event('change'))
  assert.equal(motion.value, 'on')
  assert.ok(!speed.disabled && !popupSpeed.disabled)
  assert.equal(localStorage.getItem('deca.motion'), 'on')
  assert.equal(all('.settings-menu button').length, 7)
  const voiceKey = one('[name=hotkey-voice]')
  assert.equal(voiceKey.value, 'Ctrl+T')
  assert.ok(voiceKey.querySelector('option[value="Ctrl+B"]').disabled)
  voiceKey.value = 'Ctrl+M'
  voiceKey.dispatchEvent(new Event('change'))
  assert.equal(JSON.parse(localStorage.getItem('deca.hotkeys.v1')).voice, 'Ctrl+M')
  one('.hotkeys > button').click()
  assert.equal(one('[name=hotkey-voice]').value, 'Ctrl+T')
  const color = one('#setting-1 [data-tone=warn] input')
  color.value = '#794b01'
  color.dispatchEvent(new Event('input'))
  assert.equal(one('#window-palette [data-tone=warn] input').value, color.value)
  await click('#window-palette button')
  await click('[aria-controls="setting-1"]')
  assert.ok(one('.previews .theme-sample use[href="#icon-glass-dark"]'))
  assert.ok(one('.previews .theme-sample use[href="#icon-glass-light"]'))
  await click('.previews [data-choose-theme="duat"]')
  assert.equal(all('[data-choose-theme="duat"][aria-pressed="true"]').length, 2)
  await click('[aria-controls="setting-2"]')
  const desktop = one('[name=desktop_autostart]')
  assert.equal(desktop.checked, false)
  desktop.click()
  await tick()
  assert.equal(desktop.checked, true)
  assert.ok(reads.some(([path, method]) => path === 'desktop-startup' && method === 'PUT'))
  assert.ok(!reads.some(([path, method]) => path === 'autostart' && method === 'PUT'))
  assert.deepEqual(errors, [])
})

test('local sign-in, refresh and preferred account with per-session override', async () => {
  await click('#settings-page')
  await click('[aria-controls="setting-5"]')
  assert.equal(one('.subscriptions h2').textContent, 'Subscriptions')
  one('.subscription-add input').value = 'Work'
  await click('.subscription-add button')
  assert.deepEqual(reads.find(([path,method]) => path === 'sign-ins' && method === 'POST')[2],
    { agent: 'codex', label: 'Work' })
  assert.equal(one('.subscription-login[open] textarea').value, 'fixture login')
  await click('.subscription-login[open] .open-login')
  assert.equal(ipc.at(-1), 'sign-in:codex:abc123ef')
  assert.match(one('.subscription-list').textContent, /Sign-in required/)
  one('.account-editor [name="display-name"]').value = 'Personal'
  one('.account-editor [name="abbreviation"]').value = 'Mine'
  await click('.account-editor .primary')
  assert.match(one('.subscription-row').textContent, /Personal/)
  await click('.account-editor button:last-child')
  assert.equal(one('.account-editor [name="abbreviation"]').value, '')
  assert.equal(all('.account-ring').length, 1)
  assert.ok(!one('.account-ring').dataset.level)
  const future = Math.floor(Date.now() / 1000) + 3600
  accounts[0].windows = [
    { window: 'five_hour', used_percentage: 35, resets_at: future },
    { window: 'seven_day', used_percentage: 81, resets_at: future + 500 },
  ]
  accounts[1].signed_in = true
  accounts[1].windows = [
    { window: 'five_hour', used_percentage: 100, resets_at: 1 },
    { window: 'seven_day', used_percentage: 0, resets_at: future },
  ]
  await click('.subscriptions > .panel-row button')
  assert.deepEqual(all('.account-ring').map(el => el.style.getPropertyValue('--remaining')), ['19%', '100%'])
  await click('.account-ring')
  assert.match(one('.account-tip').textContent, /65%/)
  assert.match(one('.account-tip').textContent, /19%/)
  one('.account-ring').dispatchEvent(new Event('pointerleave'))
  assert.ok(one('.account-tip').hidden)
  await click('.prefer-account')
  assert.ok(reads.some(([path,method]) => path === 'sign-ins/abc123ef' && method === 'PATCH'))
  await click('#new-agent')
  await click('[data-backend="codex"]')
  assert.equal(one('#launch-subscription').value, 'abc123ef')
  await click('[data-backend="kimi"]')
  assert.equal(one('#launch-subscription').disabled, true)
  await click('[data-backend="codex"]')
  one('#launch-subscription').value = 'default'
  one('#permissions').value = 'plan'
  await click('#launch-submit')
  assert.equal(reads.find(([path]) => path === 'launch')[2].subscription, 'default')
  assert.equal(accounts[1].preferred, true)
  assert.deepEqual(errors, [])
})

test('include working projects beyond the recent session page without duplicate sessions', async () => {
  overflow = true
  await click('#refresh')
  assert.ok(reads.some(([path]) => path === 'sessions?active=true'))
  assert.equal(one('#project-count').textContent, '2 / 2')
  assert.equal(all('.project-group .session-item').length, 77 + 4)
  overflow = false
  await click('#refresh')
  assert.equal(one('#project-count').textContent, '1 / 2')
})

test('late session detail lookup cannot override a more recent selection', async () => {
  const request = globalThis.fetch
  let release
  const deferred = new Promise((resolve) => { release = resolve })
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith('/sessions/b')) return deferred
    const response = await request(url, opts)
    if (!url.endsWith('/sessions')) return response
    return { ok: true, json: async () => (await response.json()).filter((item) => item.session_id !== 'b') }
  }
  try {
    await click('#refresh')
    const choose = (title) => all('.chat-tab-open').find((tab) => tab.title === title).click()
    choose('Beta')
    choose('Notes')
    release({ ok: true, json: async () => ({ ...session, session_id: 'b', name: 'Beta' }) })
    await tick()
    assert.equal(one('#session-name').textContent, 'Notes')
    assert.match(one('#messages').textContent, /Notes input/)
    assert.deepEqual(errors, [])
  } finally { globalThis.fetch = request }
})

test('Telegram mirrors group and thread IDs, shares session navigation and folds independently', async () => {
  session.background_work = [{ kind: 'agent', id: 'kid' }, { kind: 'monitor', id: 'watch' },
    { kind: 'shell', id: 'shell1', command: 'npm test', description: 'Run checks' }]
  session.live_subagents = 1
  session.model = 'gpt-6.3-astra'
  topics = [
    { chat: '-1', chat_title: 'First', chat_avatar: 'iVBORw0KGgoAAA=', thread: 7, name: 'Design', session: 'a', workers: ['b'] },
    { chat: '-2', chat_title: 'Second', thread: 7, name: 'Design', session: 'c' },
  ]
  await click('#refresh')
  await click('#telegram-toggle')
  assert.equal(all('.telegram-group').length, 2)
  const avatars = () => all('.telegram-group').map(row => row.firstElementChild.tagName)
  const before = avatars()
  assert.equal(all('#telegram-list .session-item').length, 0)
  assert.match(one('.telegram-group img').src, /^data:image\/png;base64,/)
  await click('.telegram-group')
  assert.equal(one('#telegram-name').textContent, 'First')
  assert.equal(localStorage.getItem('deca.desktop.sidebar.local'), one('.telegram-group').dataset.chat)
  assert.equal(one('#telegram-groups .row-title').textContent, 'First')
  assert.equal(all('#telegram-groups .group-count').length, 2)
  assert.match(css, /\.telegram-group \{\s*display: grid; grid-template-columns: var\(--rail\)/)
  assert.match(css, /#telegram-panel \{\s*position: absolute; inset: 0 0 0 var\(--rail\)/)
  assert.match(css, /#telegram-list \{[^}]*align-content: start/)
  assert.deepEqual(avatars(), before)
  assert.ok(one('#workspace').classList.contains('show-chats'))
  assert.doesNotMatch(css, /\.workspace\.show-chats[^{]*\{[^}]*grid-template-columns/)
  assert.match(css, /#telegram-section \{ overflow: clip/)
  assert.equal(one('#telegram-list').dataset.group, one('.telegram-group').dataset.chat)
  assert.equal(one('#telegram-list .model-badge').dataset.model, 'astra')
  assert.equal(one('#telegram-list .model-badge b').textContent, '6.3')
  assert.ok(!one('#telegram-list .session-meta').textContent.includes('astra'))
  assert.ok(one('#telegram-list .topic-avatar .model-badge .codex-companion'))
  assert.equal(all('#telegram-list .session-meta .model-badge').length, 0)
  await click('#telegram-list .manager-row [data-session-id="a"]')
  const badge = one('#chat-tabs .chat-tab-open[aria-current="page"] .model-badge')
  assert.equal(one('.chat-tab-open[aria-current="page"] .tab-account').textContent, 'Primar')
  assert.equal(one('.primary-chat .shell-roster b').textContent, '1')
  await click('.primary-chat .shell-roster .worker-toggle')
  await click('.primary-chat .shell-row')
  assert.match(one('#agent-preview-body').textContent, /npm test/)
  one('#agent-preview').close()
  assert.equal(one('.primary-chat .agent-roster .worker-menu').hidden, true)
  assert.equal(all('.primary-chat .worker-toggle .worker-icon').length, 1)
  assert.equal(all('.primary-chat .worker-toggle .face-reel > span').length, 8)
  await click('.primary-chat .agent-roster .worker-toggle')
  assert.equal(one('.primary-chat .agent-roster .worker-menu').hidden, false)
  await click('.primary-chat .agent-roster .live-worker')
  await click('.child-chat .operations > summary')
  assert.match(one('.child-chat .operation').textContent, /notes.md/)
  assert.equal(one('.child-chat .prose strong').textContent, 'Worker output')
  assert.doesNotMatch(one('.child-chat').textContent, /Wrong child/)
  assert.ok(one('.chat-tab.showing-worker'))
  await click('.child-chat .child-back')
  assert.equal(one('.child-chat'), null)
  assert.equal(one('.primary-chat .agent-roster .worker-menu').hidden, true)
  assert.match(one('.primary-chat .agent-roster .live-worker').textContent, /Review code/)
  assert.equal(one('.primary-chat .agent-roster .live-worker strong').textContent, 'Model not reported')
  assert.equal(badge.dataset.model, 'astra')
  assert.equal(badge.querySelector('b').textContent, '6.3')
  assert.ok(badge.querySelector('.codex-companion'))
  delete session.model
  assert.equal(all('#telegram-list .session-item').length, 3)
  assert.equal(all('#telegram-list .topic-avatar [data-agent="codex"]').length, 3)
  assert.ok(one('#telegram-list .group-sessions').hidden)
  await click('#telegram-list .children-toggle')
  assert.ok(one('#session-list [data-session-id="a"] .topic-avatar'))
  assert.equal(all('#telegram-list details details').length, 0)
  assert.equal(one('#telegram-list .manager-row [data-session-id="a"] > .row-title').textContent, 'Design')
  assert.equal(one('#telegram-list .child-agent .session-pill').dataset.health, 'waiting-on-you')
  assert.equal(all('#telegram-list > details:last-child .child-agent').length, 0)
  await click('#telegram-list .child-agent')
  await click('.child-chat .operations > summary')
  assert.match(one('.child-chat .operation').textContent, /notes.md/)
  assert.equal(one('.child-chat .prose strong').textContent, 'Worker output')
  assert.doesNotMatch(one('.child-chat').textContent, /Wrong child/)
  assert.ok(one('.chat-tab.showing-worker'))
  await click('.child-chat .child-back')
  assert.equal(one('.child-chat'), null)
  await click('#telegram-list .children-toggle')
  assert.ok(one('#telegram-list .topic-manager > .group-sessions').hidden)
  await click('#telegram-list .children-toggle')
  delete session.background_work
  delete session.live_subagents
  await click('#refresh')
  assert.equal(all('#telegram-list .child-agent').length, 0)
  assert.match(one('#telegram-count').textContent, /1$/)
  await click('#projects-toggle')
  await click('#refresh')
  assert.ok(one('#session-list').hidden)
  assert.ok(!one('#telegram-list').hidden)
  await click('#telegram-list [data-session-id="b"]')
  assert.equal(one('#session-name').textContent, 'Beta')
  assert.equal(all('#sidebar [data-session-id="b"][aria-current="page"]').length, 2)
  assert.ok(one('.chat-tab-open[aria-current=page] .topic-avatar'))
  await click('.telegram-group:last-child')
  await click('#refresh')
  assert.equal(one('#telegram-name').textContent, 'Second')
  assert.equal(all('#telegram-list .session-item').length, 1)
  await click('#telegram-back')
  assert.ok(one('#telegram-panel').hidden)
  await click('#search-toggle')
  const search = one('#workspace-search')
  search.value = 'First'
  search.dispatchEvent(new Event('input'))
  assert.equal(all('.telegram-group').length, 1)
  await click('#search-toggle')
  await click('#projects-mode')
  assert.ok(one('#telegram-section').hidden && one('#session-list').hidden)
  await click('#projects-toggle')
  await click('#telegram-toggle')
  await click('.telegram-group')
  topics.push({ chat: '-1', chat_title: 'First', thread: 9, name: 'Another', session: 'c' })
  await click('#refresh')
  const ids = () => all('#telegram-list .manager-row [data-session-id]').map(row => row.dataset.sessionId)
  assert.deepEqual(ids(), ['a', 'c'])
  drag(one('#telegram-list [data-session-id="b"]'), one('#telegram-list [data-session-id="c"]'))
  assert.deepEqual(ids(), ['a', 'c'])
  assert.ok(one('#telegram-list .group-sessions [data-session-id="b"]'))
  drag(one('#telegram-list [data-session-id="c"]'), one('#telegram-list [data-session-id="a"]'))
  drag(one('.telegram-group:last-child'), one('.telegram-group'))
  drag(one('#projects-mode'), one('#telegram-toggle'))
  await click('#refresh')
  assert.deepEqual(ids(), ['c', 'a'])
  assert.equal(one('.telegram-group').title, 'Second')
  assert.equal(one('#sidebar-modes button').id, 'projects-mode')
  topics = []
  await click('#refresh')
  assert.ok(one('#telegram-panel').hidden)
  await click('#projects-mode')
  assert.equal(all('#telegram-list .session-item').length, 0)
  assert.deepEqual(errors, [])
})

test('the private Alfred shortcut opens only the linked local chat without a group post', async () => {
  extraSessions = [{ ...session, name: 'Alfred', session_id: 'similar' },
    { ...session, name: 'Assistant', session_id: 'private', alfred_private: true }]
  await click('#refresh')
  await click('#telegram-toggle')
  assert.equal(all('.alfred-chat').length, 1)
  assert.equal(one('.alfred-chat').dataset.sessionId, 'private')
  await click('.alfred-chat')
  assert.equal(one('#session-name').textContent, 'Assistant')
  assert.ok(one('#post-nexus').hidden)
  extraSessions = []
  await click('#refresh')
  assert.equal(all('.alfred-chat').length, 0)
  await click('#projects-mode')
})

test('reply media only includes explicit local outputs and records Telegram deliveries', async () => {
  const { replyMediaPaths, sentMediaPaths } = await import('../web/operation-media.js')
  const id = '1baeffef-0000-4000-8000-000000000001'
  assert.deepEqual(replyMediaPaths([
    ':codex-file-citation{path="art/board.png" purpose="output"}',
    ':codex-file-citation{path="art/reference.png" purpose="reference"}',
    '[Clip](<D:/Work/Render 2.mp4>)', '[Remote](https://example.com/hidden.png)',
    '```text', '`example/other.png`', '```',
  ].join('\n')), ['art/board.png', 'D:/Work/Render 2.mp4'])
  const command = (cmd) => sentMediaPaths({ tool: 'exec_command', payload: { tool_input: { cmd } } })
  assert.deepEqual(command(`$sheet = 'D:/Work/a b.png'\npython deca.py send-file ${id} $sheet`),
    ['D:/Work/a b.png'])
  assert.deepEqual(command(`python deca.py send-file ${id} D:/Work/preview.mp4`),
    ['D:/Work/preview.mp4'])
  assert.deepEqual(command(`python deca.py send-file ${id} ../secrets.png`), [])
  assert.deepEqual(command('Get-Content art/reference.png'), [])
})

test('media captions preserve version numbers, dates and meaningful names', async () => {
  const { mediaTitle } = await import('../web/operation-media.js')
  assert.equal(mediaTitle('city_walk-preview_v2.1.mp4'), 'City walk preview v2.1')
  assert.equal(mediaTitle('screenGrab_2026-03-16.PNG'), 'Screen Grab 2026-03-16')
  assert.equal(mediaTitle('UI_final.GIF'), 'UI final')
})

test('media breaks operation groups without losing adjacent calls or executing shell input', async () => {
  const { mediaPaths, embeddedMedia } = await import('../web/operation-media.js')
  const paths = (tool, tool_input) => mediaPaths({ tool, payload: { tool_input } })
  assert.deepEqual(paths('exec', { command: "image(await tools.view_image({path:'demo/shot.webp'}))" }), ['demo/shot.webp'])
  assert.deepEqual(paths('view_image', { path: 'D:\\repo\\a.jpg' }), ['D:/repo/a.jpg'])
  assert.deepEqual(paths('Read', { file_path: '../out.png' }), [])
  assert.deepEqual(paths('Read', { file_path: 'https://example.com/remote.png' }), [])
  assert.deepEqual(paths('exec', { command: 'echo example.png' }), [])
  assert.equal(embeddedMedia([{ type: 'image', source: { media_type: 'image/png', data: 'YWJj' } }]), 'data:image/png;base64,YWJj')
  assert.equal(embeddedMedia({ url: 'https://example.com/a.png' }), undefined)
  extraSessions = [{ ...session, session_id: 'media', name: 'Media' }]
  await click('#refresh')
  await click('#session-list [data-session-id="media"]')
  const kinds = () => all('#messages > li').map(el => el.classList.contains('media-card') ? 'media' : el.querySelector('.operations') ? 'group' : 'other')
  assert.deepEqual(kinds(), ['group', 'media', 'group', 'media', 'group'])
  assert.match(one('#messages .media-card img').src, /\/preview\/media\?path=assets%2Fframe%201.png/)
  assert.equal(one('#messages video').autoplay, false)
  assert.ok(one('#messages video').controls)
  await click('#messages .operations > summary')
  await click('#fold-operations')
  assert.deepEqual(kinds(), ['group', 'media', 'group', 'media', 'group'])
  assert.equal(all('#messages .media-card .operation').length, 2)
  const player = one('#messages video')
  const group = one('#messages .operations')
  mediaUpdates.push(event(56, 'tool.post', { tool_use_id: 'video' }))
  timers[2500]()
  await tick()
  assert.equal(one('#messages video'), player)
  assert.ok(player.closest('.media-card').querySelector('[data-outcome="done"]'))
  assert.equal(one('#messages .operations'), group)
  one('#messages video').dispatchEvent(new Event('error'))
  await tick()
  assert.deepEqual(kinds(), ['group', 'media', 'group'])
  one('#messages .media-card img').dispatchEvent(new Event('error'))
  await tick()
  assert.deepEqual(kinds(), ['group'])
  await click('#messages .operations > summary')
  await tick()
  assert.equal(all('#messages .operation').length, 5)
  const reply = '[Clip](art/clip.mp4)'
  mediaUpdates.push(event(57, 'turn.assistant', { text: reply }))
  timers[2500]()
  await tick()
  const clip = one('#messages .reply-media video')
  assert.ok(clip)
  clip.dispatchEvent(new Event('loadedmetadata'))
  assert.equal(one('#messages .media-link').textContent, 'Clip')
  assert.equal(one('#messages .media-link').title, 'art/clip.mp4')
  assert.equal(one('#messages .media-format').textContent, 'MP4')
  assert.deepEqual(all('#messages .file-actions button').map(item => item.dataset.mode), ['copy', 'folder', 'app'])
  mediaUpdates.push(event(58, 'turn.end', { last_assistant_message: reply }))
  timers[2500]()
  await tick()
  mediaUpdates.push(event(59, 'turn.user', { prompt: 'Review again' }), event(60, 'tool.pre', {}, 'Bash'))
  timers[2500]()
  await tick()
  assert.equal(one('#messages .final-answer video'), clip)
  assert.ok(one('#messages .operations[open]'))
  extraSessions = []
})

test('operation previews preserve source, highlight syntax and keep file content inert', async () => {
  const { operationInput, operationOutput } = await import('../web/prose.js')
  const text = 'const button: string = "<img src=x>";'
  const view = operationInput('Write', { file_path: 'test.tsx', content: text })
  assert.equal(view.dataset.language, 'typescript')
  assert.ok(view.querySelector('.hljs-keyword'))
  assert.equal(view.querySelector('code').textContent, text)
  assert.equal(view.querySelector('img'), null)
  const read = operationOutput([{ type: 'text', text: '     1→# Docs\n     2→**ready**' }], { file_path: 'README.md' })
  assert.equal(read.querySelector('h3').textContent, 'Docs')
  assert.equal(read.querySelector('strong').textContent, 'ready')
  assert.ok(read.querySelector('details code'))
  const table = operationOutput('| File | Count |\n| --- | ---: |\n| **a** | 3 |', { path: 'report.md' })
  assert.equal(table.querySelector('tbody strong').textContent, 'a')
  assert.equal(table.querySelector('tbody td:last-child').style.textAlign, 'right')
  assert.equal(operationOutput('fn main() {}', { cmd: 'cat lib.rs' }).dataset.language, 'rust')
  assert.equal(operationOutput('not found', { file_path: 'test.ts' }, false, true).dataset.language, 'log')
})

test('Claude edits and Codex patches show only changed lines and preserve hunk numbering', async () => {
  const { operationInput, operationOutput } = await import('../web/prose.js')
  const edit = operationInput('Edit', { file_path: 'a.ts', old_string: 'keep\nold\nend', new_string: 'keep\nnew\nend' })
  assert.deepEqual(Array.from(edit.querySelectorAll('[data-tone]'), s => s.textContent), ['-old', '+new'])
  const multi = operationInput('MultiEdit', { file_path: 'a.ts', edits: [
    { old_string: 'one\n', new_string: 'two\n' }, { old_string: '', new_string: 'three\n' },
  ] })
  assert.equal(multi.querySelectorAll('figure').length, 2)
  assert.equal(multi.querySelectorAll('[data-tone="success"]').length, 2)
  const patch = operationInput('apply_patch', {}, '*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** End Patch')
  assert.equal(patch.querySelector('[data-tone="success"]').textContent, '+new')
  const hunk = operationOutput({ structuredPatch: [{ oldStart: 10, newStart: 20, oldLines: 2, newLines: 2, lines: [' common', '-old', '+new'] }] }, {})
  assert.equal(hunk.querySelector('[data-tone="error"]').dataset.old, '11')
  assert.equal(hunk.querySelector('[data-tone="success"]').dataset.new, '21')
  const diff = operationOutput('--- a/main.ts\n+++ b/main.ts\n@@ -5 +5 @@\n-hello\n+bye', {})
  assert.equal(diff.querySelectorAll('[data-tone="error"]').length, 1)
  assert.equal(diff.querySelectorAll('[data-tone="success"]').length, 1)
})

test('Russian activity phrases keep commands and file names intact', async () => {
  localStorage.setItem('deca.language', 'ru')
  const { activityText } = await import('../web/i18n.js?activity')
  localStorage.setItem('deca.language', 'en')
  for (const phrase of ['reading a file', 'planning \u2014 2/3 done', 'subagent (Explore) waiting for approval \u2014 editing x.ts',
    'waiting on background work \u00b7 2 agents, 1 shell', 'thinking', 'running tests', 'reading your prompt']) {
    assert.notEqual(activityText(phrase), phrase)
  }
  assert.ok(activityText('was running ' + 'npm test').endsWith('npm test'))
  assert.ok(activityText('Editing File.ts').endsWith('File.ts'))
  assert.equal(activityText('Project Alpha'), 'Project Alpha')
})

test('dictation inserts at the caret and preserves both sides across segments', async () => {
  const { insertSpeech } = await import('../web/voice.js')
  const segment = insertSpeech('one three', 4, 4, 'two')
  assert.deepEqual(segment, { value: 'one two three', cursor: 7 })
  assert.equal(insertSpeech(segment.value, 7, 7, 'more').value, 'one two more three')
  assert.equal(insertSpeech('first, last', 5, 5, 'part').value, 'first part, last')
  assert.equal(insertSpeech('old text', 0, 3, 'new').value, 'new text')
  assert.equal(insertSpeech('old text', 0, 3, '').value, 'old text')
})

test('recognition corrections and final text replace pending animated characters', async () => {
  const { revealText } = await import('../web/voice.js')
  const box = document.createElement('div')
  const field = document.createElement('textarea')
  box.append(field)
  box.getClientRects = () => [{}]
  const root = document.documentElement
  const mode = root.dataset.motion
  const raf = globalThis.requestAnimationFrame
  const cancel = globalThis.cancelAnimationFrame
  const callbacks = new Map()
  try {
    root.dataset.motion = 'on'
    globalThis.requestAnimationFrame = fn => { callbacks.set(1, fn); return 1 }
    globalThis.cancelAnimationFrame = id => callbacks.delete(id)
    field.value = 'Stable prefix '
    revealText(field, 'Stable prefix recognition')
    assert.match(field.value, /^Stable prefix [a-zA-Z\u0410-\u044f\u0401\u0451]+$/u)
    assert.equal(callbacks.size, 1)
    revealText(field, 'Stable prefix corrected', true)
    assert.equal(callbacks.size, 0)
    assert.equal(field.value, 'Stable prefix corrected')
    root.dataset.motion = 'off'
    revealText(field, 'No animation')
    assert.equal(field.value, 'No animation')
    assert.equal(callbacks.size, 0)
  } finally {
    globalThis.requestAnimationFrame = raf
    globalThis.cancelAnimationFrame = cancel
    root.dataset.motion = mode
  }
})

test('only a locally formatted voice note becomes a player', async () => {
  const { voicePlayer } = await import('../web/voice.js')
  assert.equal(voicePlayer('A normal message'), null)
  const note = voicePlayer('[Voice note: D:\\demo\\voice\\' + 'a'.repeat(32) + '.wav]\nTest')
  assert.equal(note.transcript, 'Test')
  assert.ok(note.player.controls)
  assert.ok(!note.player.autoplay)
})

test('ClickUp cards separate relay metadata from plain message text', async () => {
  const { parseNotification } = await import('../web/clickup.js')
  const body = '\u0421\u043f\u0438\u0441\u043e\u043a — sample\n<script>untrusted</script>'
  const item = parseNotification('ClickUp · Comment\n\u041e\u0442 \u043a\u043e\u0433\u043e — Jane\n\u0417\u0430\u0434\u0430\u0447\u0430 — Plan — review\n\u0421\u043f\u0438\u0441\u043e\u043a — Inbox\n\n' + body)
  assert.deepEqual(item, {title:'Comment', actor:'Jane', task:'Plan — review', list:'Inbox', dialog:'', body})
  assert.equal(parseNotification('ClickUp · DM\n\u041e\u0442 \u043a\u043e\u0433\u043e — Alex\n\u0414\u0438\u0430\u043b\u043e\u0433 — \u041b\u0438\u0447\u043d\u044b\u0439 \u0447\u0430\u0442 \u0441 Alex\n\nHello').dialog, '')
  assert.equal(parseNotification('Other format').body, 'Other format')
})
