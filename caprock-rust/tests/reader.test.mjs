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
window.HTMLElement.prototype.showPopover ??= function () { this.dataset.open = 'true' }
const css = readFileSync(new URL('../web/workspace.css', import.meta.url), 'utf8')
function tokens(theme) {
  const light = theme.endsWith('light')
  const base = readTokens(light ? ':root[data-theme="light"] {' : ':root {')
  return light ? { ...base, ...readTokens(':root[data-theme="light"][data-preset] {') } : base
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
localStorage.setItem('deca.setup.v1', 'done')
localStorage.setItem('deca.technical-colors', JSON.stringify({
  duat: { cyan: '#9ad9db' }, light: { cyan: '#aeeaea' },
}))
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
let betaAgent = 'codex'
let overflow = false
let extraSessions = []
let topics = []
const accounts = [{ agent: 'codex', id: 'default', label: 'Primary', signed_in: true, preferred: true }]
globalThis.fetch = async (url, opts) => {
  const path = url.replace('/api/', '').replace('target/local/', '')
  reads.push([path, opts.method, opts.body && JSON.parse(opts.body)])
  if (path === 'paste-image') return { ok: true, json: async () => ({ path: 'D:/paste/clipboard.png' }) }
  if (path === 'sessions/b/message') {
    const queued = { id: 42, text: JSON.parse(opts.body).text }
    return { ok: true, json: async () => ({ queued, queue: { waiting: 'turn', messages: [{ id: 41, text: 'First' }, queued] } }) }
  }
  if (path === 'sessions/b/queue/41' && opts.method === 'DELETE') {
    return { ok: true, json: async () => ({ messages: [] }) }
  }
  if (path === 'sessions/b/queue/42/send') {
    return { ok: true, json: async () => ({ messages: [{ id: 41, text: 'First' }] }) }
  }
  if (path === 'sign-ins' && opts.method === 'POST') {
    accounts.push({ ...JSON.parse(opts.body), id: 'abc123ef', signed_in: false, login_command: 'fixture login' })
    return { ok: true, json: async () => ({ id: 'abc123ef' }) }
  }
  if (path === 'sign-ins/abc123ef' && opts.method === 'PATCH') {
    for (const account of accounts) account.preferred = account.id === 'abc123ef'
  }
  const data = {
    'telegram-folder': {root:'D:/Work/Telegram',folder:'D:/Work/Telegram/-300/7'},
    nexus: { topics },
    'telegram-tree': opts.body && JSON.parse(opts.body).action === 'account' ? {title:'Alexander'} : {ready:true},
    'sessions/media/gallery-excerpt': { text: '<em>Plain preview</em>' },
    'sessions/a/subagents': { working: [{ agent_id: 'kid', description: 'Review code', asking: true }] },
    'sessions/a/subagents/kid/events': { events: [
      { ...event(101, 'turn.assistant', { text: '**Worker output**', sidechain: true }), agent_id: 'kid' },
      { ...event(102, 'turn.assistant', { text: 'Wrong child' }), agent_id: 'other' },
    ] },
    'sessions/a/subagents/kid': { calls: [{ tool: 'Read', detail: 'notes.md' }] },
    connection: { mode: 'desktop', role: 'owner' }, overview: { working: 1, total: 1, machines: [] },
    'sessions?history=true': [],
    'sessions?active=true': [session, { ...session, session_id: 'older', name: 'Older', cwd: 'D:/docs' }],
    sessions: [
      ...(overflow ? Array.from({ length: 77 }, (_, i) => ({ session_id: 'past' + i, status: 'ended' })) : []),
      { ...session, stats: { tokens_in: 80, tokens_out: 20, cache_read: 5 } },
      { ...session, agent: betaAgent, session_id: 'b', name: 'Beta', cwd: 'D:/docs', activity: { health: 'idle' } },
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
      ...(document.querySelector('#gallery-view > .file-gallery[open]') ?
        Array.from({ length: 114 }, (_, i) => event(200 + i, 'turn.assistant', { text: '' })) : []),
    ],
    'sessions/media/events?before=50': [
      event(39, 'tool.pre', { tool_use_id: 'older-screenshot',
        tool_input: { command: "image(await tools.view_image({path:'assets/older screenshot.png'}))" } }, 'exec'),
    ],
    'sessions/b/reply-tail': [event(betaReplyId, 'turn.assistant', { text: 'Beta reply' })],
    'sessions/b/events': [
      event(8, 'tool.pre', { tool_use_id: 'beta', tool_input: { command: 'echo beta' } }),
      event(9, 'tool.post', { tool_use_id: 'beta' }),
      event(betaReplyId, 'turn.assistant', { text: 'Beta reply' }),
    ],
    'sessions/b/task-result?event=9': { output: 'Beta result' },
    'sessions/c/events': [event(11, 'turn.user', { prompt: 'Notes input' })],
    'sessions/a/permission-mode': { mode: 'workspace-write', source: 'last-turn', approval: 'on-request' },
    'orbit-telegram': { connected: false },
    'orbit-studio': { connected: true, tools: 40 },
    'orbit-media': { signedIn: true, account: 'Artist', configured: true, environment: false, folder: 'D:/Models' },
    subscriptions: { accounts }, 'sign-ins': { accounts },
    launch: { session_id: 'a', cwd: 'D:/app' },
    catalog: { agents: [{ id: 'codex', ready: true }, { id: 'custom:antigravity', ready: true }], home: 'C:/Home' },
    projects: { projects }, 'project-teams': { teams: [{ code: 'AL', name: 'Alpha' }] },
    'sessions/a/events': messages, 'sessions/a/task-result?event=3': { output: 'failed: complete output' },
    'desktop-startup': { available: true, enabled: opts.method === 'PUT' },
    autostart: { available: true, enabled: true },
  }[path] || {}
  return { ok: true, json: async () => structuredClone(data) }
}
const one = (selector) => document.querySelector(selector)
const all = (selector) => Array.from(document.querySelectorAll(selector))
const refreshWorkspace = async () => { timers[15000](); await tick() }
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const click = async (selector) => { one(selector).click(); await tick() }
await import('../web/workspace.js')
await tick()

test('glass presets migrate and remember transparency and blur independently', async () => {
  const root = document.documentElement
  const get = () => JSON.parse(localStorage.getItem(appearanceKey))
  assert.equal(one('#appearance-accent, #appearance-background, [data-gradient]'), null)
  assert.equal(one('#window-appearance input[type=color], #window-appearance input[type=radio]'), null)
  for (const option of all('#appearance-themes button')) {
    assert.equal(option.textContent, '')
    assert.ok(option.querySelector('svg') && option.getAttribute('aria-label'))
  }
  const pace = '#window-appearance [data-motion-pace]'
  await click('#window-animation')
  assert.equal(root.dataset.motion, 'off')
  assert.ok(one(pace).disabled)
  await click('#window-animation')
  assert.equal(root.dataset.motion, 'on')
  assert.ok(!one(pace).disabled)
  assert.ok(one('#toggle-inspector + .window-controls'))
  assert.deepEqual(get(), { presets: { duat: { transparency: 43, blur: 'soft' } } })
  assert.equal(all('#appearance-themes [data-choose-theme]').length, 4)
  await click('[data-choose-theme="light"]')
  const transparency = one('#appearance-transparency')
  assert.equal(transparency.value, '24')
  assert.equal(ipc.filter(value => value.startsWith('blur-')).at(-1), 'blur-strong')
  transparency.value = '32'
  transparency.dispatchEvent(new Event('input'))
  assert.deepEqual(get().presets.light, { transparency: 32, blur: 'strong' })
  await click('[data-choose-theme="paper-light"]')
  assert.equal(root.dataset.material, 'paper')
  assert.equal(root.dataset.theme, 'light')
  assert.equal(one('#appearance-transparency').value, '0')
  assert.ok(one('#appearance-transparency').disabled)
  assert.ok(ipc.includes('blur-off'))
  window.dispatchEvent(new Event('deca-restored'))
  assert.equal(one('#appearance-transparency').value, '0')
  assert.equal(ipc.at(-1), 'theme-light')
  await click('#theme-toggle')
  assert.equal(root.dataset.preset, 'paper-dark')
  assert.equal(root.dataset.theme, 'duat')
  await click('[data-choose-theme="duat"]')
  assert.equal(one('#appearance-transparency').value, '43')
  assert.equal(one('#appearance-transparency').disabled, false)
  assert.equal(ipc.filter(value => value.startsWith('blur-')).at(-1), 'blur-soft')
  const tint = root.style.getPropertyValue('--window-tint')
  assert.ok(tint)
  root.style.removeProperty('--window-tint')
  window.dispatchEvent(new Event('deca-restored'))
  assert.equal(root.style.getPropertyValue('--window-tint'), tint)
  assert.deepEqual(get().presets.duat, { transparency: 43, blur: 'soft' })
  await click('#theme-toggle')
  assert.equal(transparency.value, '32')
  assert.equal(ipc.filter(value => value.startsWith('blur-')).at(-1), 'blur-strong')
  await click('#theme-toggle')
  assert.equal(transparency.value, '43')
  assert.equal(one('#work-value').textContent, '1 / 1')
  assert.match(one('.recent-session').textContent, /Report/)
  assert.equal(all('[id]').length, new Set(all('[id]').map((item) => item.id)).size)
  for (const use of all('use')) assert.ok(one(use.getAttribute('href')))
})

test('Paper starts with the matching Glass palette and copies saved overrides', async () => {
  const colors = JSON.parse(localStorage.getItem('deca.technical-colors'))
  assert.deepEqual(colors['paper-light'], colors.light)
  assert.deepEqual(colors['paper-dark'], colors.duat)
  assert.deepEqual(tokens('paper-light'), tokens('light'))
  assert.deepEqual(tokens('paper-dark'), tokens('duat'))
  for (const preset of ['light', 'paper-light']) {
    await click('[data-choose-theme="' + preset + '"]')
    assert.equal(document.documentElement.style.getPropertyValue('--cyan-swatch'), '#aeeaea')
    assert.notEqual(document.documentElement.style.getPropertyValue('--cyan'), '#aeeaea')
  }
  await click('[data-choose-theme="duat"]')
})

test('all themes keep surfaces, text and controls neutral', () => {
  for (const theme of ['duat', 'light', 'paper-light', 'paper-dark']) {
    const colors = tokens(theme)
    for (const name of ['page', 'panel', 'surface', 'field', 'text', 'muted', 'faint', 'ink', 'terminal', 'inactive', 'selected', 'tab-fill', 'message-fill']) {
      const value = colors['--' + name]
      assert.match(value, /^#([a-f0-9]{2})\1\1$/, theme + ' ' + name)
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
    const lightGlass = luminance('#bcbcbc')
    const technical = ['info', 'ok', 'warn', 'danger', 'delegate', 'inactive', 'cyan', 'claude']
    for (const name of ['text', 'muted', 'faint', 'info', 'ok', 'warn', 'danger', 'delegate', 'ink', 'inactive', 'cyan', 'claude']) {
      const ink = luminance(colors['--' + name])
      assert.ok((Math.max(ink, panel) + .05) / (Math.min(ink, panel) + .05) >= 4.5, theme + ' ' + name)
      if (theme === 'light' && technical.includes(name)) {
        assert.ok((lightGlass + .05) / (ink + .05) >= 4.5, 'Glass Light technical ink over dark desktop: ' + name)
        const swatch = colors['--' + name + '-swatch']
        if (name !== 'inactive') {
          assert.ok(luminance(swatch) > .6, 'Glass Light swatch: ' + name)
          assert.ok((luminance(swatch) + .05) / (ink + .05) >= 4.5, 'Glass Light ink on swatch: ' + name)
        }
      }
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

test('the desktop sidebar keeps its preferred width when collapsed', async () => {
  const grip = one('#sidebar-resize')
  grip.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Home', bubbles:true}))
  assert.equal(localStorage.getItem('deca.sidebar.width'), '272')
  await click('#toggle-nav')
  await click('#toggle-nav')
  assert.equal(one('#sidebar').style.getPropertyValue('--saved-width'), '272px')
  localStorage.removeItem('deca.sidebar.width')
  one('#sidebar').style.removeProperty('--saved-width')
})

test('the local project rail starts empty and keeps manual pins on refresh', async () => {
  assert.equal(one('#refresh'), null)
  assert.equal(one('#project-count').textContent, '0 / 0')
  assert.equal(one('#session-list').childElementCount, 0)
  await click('#projects-page')
  assert.equal(one('.projects-family .family-name use').getAttribute('href'), '#icon-project-library')
  assert.equal(one('.projects-family .family-close use').getAttribute('href'), '#icon-group-close')
  for (let i = 0; i < 2; i++) await click('.pin-project[aria-pressed=false]')
  await refreshWorkspace()
  assert.equal(all('.project-handle').length, 2)
})

test('reorder, hide and restore projects without changing files or project membership', async () => {
  const prefs = () => JSON.parse(localStorage.getItem('deca.project-layout.manual.local'))
  assert.equal(one('#project-count').textContent, '1 / 2')
  const [docs, workspace] = all('.project-handle')
  drag(workspace, docs)
  assert.deepEqual(prefs().order, [2, 1])
  assert.ok(one('#pin-bin').hidden)
  drag(one('.project-handle'), one('#pin-bin'))
  assert.ok(one('#pin-bin').hidden)
  assert.deepEqual(prefs().hidden, [2])
  assert.equal(one('#project-count').textContent, '0 / 1')
  await click('#projects-page')
  await click('.project-views [data-view=folders]')
  assert.equal(all('.project-index-row').length, 2)
  await click('.project-views [data-view=sessions]')
  assert.ok(all('.project-session-link').length)
  await click('.project-views [data-view=projects]')
  drag(one('.pin-project[aria-pressed=false]').closest('.project-card'), one('#sidebar'))
  await tick()
  assert.deepEqual(prefs().hidden, [])
  assert.equal(one('.project-handle').title, 'Workspace')
  assert.ok(!reads.some(([, method]) => method !== 'GET'))
  await click('#projects-page')
  assert.equal(one('.project-tools input').value, '')
  assert.equal(all('.project-card:not([hidden])').length, 2)
})

test('the project card confirms removal and cancellation preserves pins', async () => {
  const count = () => reads.filter(([path, method]) => path.startsWith('projects/') && method === 'DELETE').length
  const before = count()
  await click('.project-card .project-remove')
  assert.match(one('.review-action p').textContent, /Files and sessions will be kept/)
  await click('.review-action .connection-actions button')
  assert.equal(count(), before)
  assert.equal(all('.project-handle').length, 2)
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
    assert.ok(one('#launch-folder').readOnly)
    assert.ok(one('#permissions').disabled)
    await click('#launch-dialog .close')
  }
  assert.ok(!reads.some(([path]) => path === 'launch'))
})

test('project navigation saves a paper icon and a second folder', async () => {
  await click('.project-handle')
  assert.equal(all('.project-handle').length, 2)
  assert.ok(!one('#project-panel').hidden)
  assert.equal(one('.project-handle .tree-arrow'), null)
  await click('.project-inside button:last-child')
  assert.equal(all('.project-art button').length, 100)
  await click('.project-art button:last-child')
  const path = one('[name=extra-folder]')
  path.value = 'D:/Extra'
  path.oninput()
  await click('.project-options .primary')
  await click('.project-handle .project-session-add')
  assert.equal(one('#launch-worktree').options.length, 2)
  await click('#launch-dialog .close')
  await click('.project-inside button:first-child')
  assert.ok(one('#project-panel').hidden)
  assert.equal(all('.project-handle').length, 2)
})

test('No project separates live and past sessions without duplicates or project actions', async () => {
  extraSessions = [
    { ...session, session_id: 'outside', name: 'Outside', cwd: 'D:/docs-old' },
    { ...session, session_id: 'closed', name: 'Closed', cwd: '', status: 'ended' },
    { ...session, session_id: 'inside', name: 'Inside', cwd: 'D:/docs', status: 'ended',
      agent: 'codex', owned: false, resume: { ok: true } },
  ]
  await refreshWorkspace()
  assert.equal(one('#session-list .unassigned-sessions'), null)
  await click('#projects-page')
  await click('.project-views [data-view=unassigned]')
  assert.equal(all('.project-session-link').length, 2)
  assert.ok(one('.project-index-row[data-session-id=outside]'))
  await click('.project-index-row[data-session-id=closed] .archive-session')
  assert.equal(all('.project-session-link').length, 1)
  await click('.project-views [data-view=archive]')
  assert.ok(one('.project-index-row[data-session-id=closed]'))
  assert.equal(localStorage.getItem('deca.archived-sessions.v1.remote'), null)
  await click('.project-results .archive-session')
  assert.equal(all('.project-session-link').length, 0)
  await click('.project-views [data-view=recent]')
  assert.ok(one('.project-index-row[data-session-id=inside] .continue-codex'))
  assert.ok(one('.project-index-row[data-session-id=closed] .archive-session'))
  assert.ok(!reads.some(([path]) => path.endsWith('/continue-codex')))
  const input = one('.project-tools input')
  input.value = 'Closed'
  input.dispatchEvent(new window.Event('input'))
  assert.equal(all('.project-session-link').length, 1)
  await click('.project-views [data-view=projects]')
  extraSessions = []
  await refreshWorkspace()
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
  await click('.projects-family .family-close')
  betaAgent = 'claude'
  await timers[15000]()
  await tick()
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
  assert.equal(all('.family-head').length, 1)
  await click('#create-tab-group')
  assert.equal(all('.chat-tab').length, 0)
  timers[2500]()
  await tick()
  assert.ok(one('.family-head:first-child.has-unread'))
  const step = async (key, shiftKey = false) => {
    const event = new window.KeyboardEvent('keydown', { key, code: key, ctrlKey: true, shiftKey, bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    assert.ok(event.defaultPrevented)
    await tick()
  }
  await step('ArrowRight')
  assert.equal(all('.chat-tab').length, 3)
  await step('ArrowLeft')
  assert.equal(all('.chat-tab').length, 0)
  await step('ArrowLeft')
  await click('.family-head:last-child .family-close')
  await click('.chat-tab-open')
  assert.equal(all('.chat-preview').length, 2)
  assert.ok(one('#session-page').classList.contains('multi'))
  assert.equal(one('.primary-chat').style.order, '0')
  const tabNames = () => all('#chat-tabs .session-tab .chat-tab-open').map(tab => tab.title)
  const beforeSwap = tabNames()
  const swap = () => drag(one('#chat-tabs .chat-tab-open'), all('#chat-tabs .session-tab')[2])
  swap()
  assert.deepEqual(tabNames(), [...beforeSwap].reverse())
  assert.equal(one('.primary-chat').style.order, '2')
  assert.ok(one('.primary-chat').classList.contains('last-column'))
  swap()
  assert.deepEqual(tabNames(), beforeSwap)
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
  assert.equal(one('.chat-preview .reading-bar button'), null)
  await click('.chat-preview .operation > summary')
  await click('.chat-preview .operations > summary')
  await tick()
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
  assert.equal(all('.composer .attach-files').length, 3)
  const pickFiles = paths => {
    other.querySelector('.attach-files').click()
    const command = ipc.at(-1)
    assert.match(command, /^pick-files:\d+$/)
    const detail = { id: Number(command.split(':')[1]), paths }
    window.dispatchEvent(new window.CustomEvent('deca-files', { detail }))
  }
  pickFiles(['D:/My folder/chart.png', 'D:/remove.pdf', 'D:/My folder/chart.png'])
  assert.equal(other.querySelectorAll('.file-chip').length, 2)
  assert.equal(one('#chat-form .file-chip'), null)
  other.querySelectorAll('.file-chip')[1].click()
  pickFiles([])
  assert.equal(other.querySelectorAll('.file-chip').length, 1)
  assert.equal(input.required, false)
  const paste = files => {
    const event = new window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { files } })
    return input.dispatchEvent(event)
  }
  assert.equal(paste([]), true)
  const image = new window.File([new Uint8Array([137,80,78,71,13,10,26,10])], 'image.png', { type: 'image/png' })
  assert.equal(paste([image]), false)
  for (let i = 0; i < 10 && !other.querySelector('.file-chip img'); i++) await tick()
  assert.ok(other.querySelector('.file-chip img').src.startsWith('data:image/png;base64,'))
  assert.equal(one('#chat-form .file-chip'), null)
  other.querySelector('.file-chip img').click()
  assert.equal(other.querySelectorAll('.file-chip').length, 1)
  assert.equal(reads.filter(([path]) => path === 'paste-image').length, 0)
  assert.equal(paste([image]), false)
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
  for (let i = 0; i < 10 && !reads.some(([path]) => path === 'sessions/b/message'); i++) await tick()
  assert.equal(reads.filter(([path]) => path === 'paste-image').length, 1)
  assert.deepEqual(reads.find(([path]) => path === 'sessions/b/message')[2], { text: 'Message for Beta\nAttached local files:\n- "D:/My folder/chart.png"\n- "D:/paste/clipboard.png"' })
  assert.equal(other.querySelectorAll('.file-chip').length, 0)
  assert.equal(input.required, true)
  const now = other.querySelector('.queued-row:nth-child(2) button')
  assert.equal(now.textContent, 'Send now')
  now.click()
  now.click()
  await tick()
  assert.equal(reads.filter(([path, method]) => path === 'sessions/b/queue/42/send' && method === 'POST').length, 1)
  assert.equal(other.querySelector('.queued-row span').textContent, 'First')
  assert.equal(other.querySelectorAll('.queued-row').length, 1)
  const cancel = other.querySelector('.queued-row .queue-cancel')
  cancel.click()
  cancel.click()
  await tick()
  assert.equal(reads.filter(([path, method]) => path === 'sessions/b/queue/41' && method === 'DELETE').length, 1)
  assert.equal(other.querySelectorAll('.queued-row').length, 0)
  betaAgent = 'codex'
  assert.equal(input.value, '')
  pickFiles(['D:/spec.pdf'])
  assert.equal(enter({}), false)
  await tick()
  assert.deepEqual(reads.filter(([path]) => path === 'sessions/b/message').at(-1)[2],
    { text: 'Attached local files:\n- "D:/spec.pdf"' })
  assert.equal(other.querySelectorAll('.file-chip').length, 0)
  assert.equal(other.querySelector('.composer + .surface-status').textContent, '')
  assert.equal(one('#chat-input').value, 'draft')
  input.value = 'Beta draft'
  input.dispatchEvent(new Event('input'))
  const outgoing = one('#messages > li')
  const incoming = other.querySelector('.history ol > li')
  await click('.chat-preview[style*="order: 1"] .pane-focus')
  assert.ok(outgoing?.isConnected && outgoing.closest('.chat-preview'))
  assert.ok(incoming?.isConnected && incoming.closest('#messages'))
  assert.equal(one('#chat-input').value, 'Beta draft')
  assert.equal(one('.primary-chat').style.order, '1')
  assert.equal(one('#session-name').textContent, 'Beta')
  await click('#chat-tabs .chat-tab-open')
  assert.equal(one('#chat-input').value, 'draft')
  assert.equal(all('.tab-focus').length, 0)
  await click('#settings-page')
  const folder = one('#settings-view [name=default_folder]')
  folder.value = 'D:/unsaved'
  await click('[aria-controls="setting-1"]')
  one('#settings-view').scrollTop = 140
  await click('#settings-page')
  await click('#chat-tabs .settings-tab button[aria-controls=settings-view]')
  assert.equal(all('#group-lane .settings-family').length, 1)
  assert.equal(all('#chat-tabs .chat-tab').length, 1)
  assert.equal(one('#session-page').hidden, true)
  assert.equal(one('#inspector').hidden, true)
  assert.equal(one('#settings-view').hidden, false)
  assert.equal(one('#manage-page').hidden, true)
  assert.ok(one('.family-head:first-child .family-close'))
  await step('ArrowLeft')
  assert.equal(one('#session-page').hidden, false)
  assert.equal(one('#chat-input').value, 'draft')
  assert.equal(one('#settings-view').hidden, true)
  await step('ArrowRight')
  assert.equal(one('#settings-view').hidden, false)
  assert.equal(one('#settings-view').scrollTop, 140)
  assert.equal(one('#setting-1').hidden, false)
  assert.equal(one('#settings-view [name=default_folder]'), folder)
  assert.equal(folder.value, 'D:/unsaved')
  await click('.settings-tab .chat-tab-close')
  assert.equal(folder.isConnected, false)
  await click('#settings-page')
  assert.equal(one('#setting-1').hidden, false)
  assert.equal(one('#settings-view [name=default_folder]').value, '')
  await step('KeyQ', true)
  assert.equal(one('.settings-family'), null)
  await click('#settings-page')
  await step('KeyQ')
  assert.equal(one('.settings-family'), null)
  assert.equal(one('#session-page').hidden, false)
  assert.equal(one('#chat-input').value, 'draft')
  assert.equal(all('#chat-tabs .chat-tab').length, 3)
  assert.equal(all('.chat-preview').length, 2)
  assert.ok(one('.primary-chat.is-current'))
  assert.equal(all('#chat-groups button').length, 1)
  await click('.chat-group-add')
  drag(one('#folder-list .folder-chip'), one('#new-folder-group'))
  assert.equal(all('#folder-list .folder-zone').length, 2)
  await click('#chat-group-cancel')
  assert.equal(all('.family-head').length, 1)
  await click('.chat-group-add')
  await click('#folder-list .folder-chip')
  await click('#new-folder-group')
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
  assert.equal(all('#loose-tabs .folder-tag').length, 3)
  assert.equal(one('#loose-tabs .folder-target'), null)
  drag(one('#loose-tabs .folder-chip'), one('#new-folder-group'))
  assert.equal(all('#loose-tabs .folder-chip').length, 3)
  assert.equal(all('#loose-tabs .folder-tag').length, 3)
  await click('#folder-list .folder-zone:last-child .folder-chip')
  await click('#folder-list .folder-target')
  await click('#chat-group-form .primary')
  assert.equal(all('.family-head').length, 2)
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
  await click('#folder-list .tab-ungroup')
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
  const alerts = () => ipc.filter(value => value === 'reply-attention').length
  const beforeReplies = alerts()
  Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  messages.push(event(7, 'turn.assistant', { text: 'Finished.' }))
  window.dispatchEvent(new Event('deca-minimized-poll'))
  await tick()
  assert.ok(one('.operation[open]'))
  assert.equal(one('.tool-result'), output)
  assert.equal(reads.filter(([path]) => path.includes('sessions/a/task-result')).length, 1)
  betaReplyId++
  messages.push(event(8, 'turn.end', { last_assistant_message: 'Finished.' }))
  window.dispatchEvent(new Event('deca-minimized-poll'))
  await tick()
  assert.equal(one('#chat-form .agent-line').textContent, '')
  assert.ok(!one('#chat-form .activity-mascot'))
  session.live_subagents = 2
  window.dispatchEvent(new Event('deca-minimized-poll'))
  await tick()
  assert.equal(one('#chat-form .agent-line.awaiting-workers').dataset.label, 'Waiting for subagents · 2')
  assert.ok(one('#chat-form .awaiting-workers .codex-companion'))
  session.live_subagents = 0
  window.dispatchEvent(new Event('deca-minimized-poll'))
  await tick()
  assert.ok(!one('#chat-form .activity-mascot'))
  assert.equal(all('.final-answer').length, 1)
  assert.ok(one('#messages .final-answer.unread-reply'))
  assert.ok(one('.chat-preview .assistant.unread-reply'))
  delete document.hidden
  assert.equal(alerts() - beforeReplies, 2)
  timers[2500]()
  await tick()
  assert.equal(alerts() - beforeReplies, 2)
  const nextReply = async (target = document.body) => {
    const key = new window.KeyboardEvent('keydown', { code: 'KeyQ', key: 'q', bubbles: true, cancelable: true })
    target.dispatchEvent(key)
    await tick()
    return key.defaultPrevented
  }
  assert.equal(await nextReply(one('#chat-input')), false)
  assert.equal(await nextReply(), true)
  assert.equal(one('#session-name').textContent, 'Beta')
  assert.ok(one('#messages .unread-reply'))
  await click('#history')
  await nextReply()
  assert.equal(one('#session-name').textContent, 'Report')
  assert.ok(!one('.chat-preview .unread-reply'))
  assert.ok(one('.family-head.has-unread'))
  assert.equal(one('.family-head.has-unread .group-count-badge').textContent, '1')
  assert.ok(one('#messages .unread-reply'))
  await click('#chat-input')
  assert.ok(!one('#messages .unread-reply'))
  assert.ok(!one('.family-head.has-unread'))
  choose('Beta')
  await tick()
  assert.ok(!one('.unread-reply'))
  choose('Report')
  await tick()
  assert.ok(!one('.unread-reply'))
  assert.equal(all('#messages .assistant').length, 2)
  // Keep the earlier reply when the latest page only returns its successor.
  assert.deepEqual(all('.chat-preview .assistant').map(row => row.dataset.eventId), ['10', '11'])
  assert.ok(!one('.operations [data-outcome="pending"]'))
  assert.equal(one('#fold-operations'), null)
  assert.ok(one('#chat-tabs .session-tab .tab-identity .tab-meta'))
  for (const summary of all('.operations[open] > summary')) summary.click()
  await tick()
  assert.equal(all('.operations[open]').length, 0)
  await click('.chat-tab:has([aria-current="page"]) .tab-view[data-view="terminal"]')
  assert.equal(displays[0].options.allowTransparency, true)
  assert.ok(displays[0].options.theme.brightBlue)
  const darkBlue = displays[0].options.theme.blue
  await click('#theme-toggle')
  assert.notEqual(displays[0].options.theme.blue, darkBlue)
  assert.equal(displays[0].options.theme.blue, getComputedStyle(document.documentElement).getPropertyValue('--info'))
  assert.notEqual(displays[0].options.theme.blue, tokens('light')['--info-swatch'])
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
  const previousAnimate = window.Element.prototype.animate
  const settingsAnimations = []
  window.Element.prototype.animate = function (...args) {
    if (this.closest('.settings-shell, #window-appearance')) settingsAnimations.push(this.tagName)
    return previousAnimate?.apply(this, args) ?? { cancel() {} }
  }
  await click('#settings-page')
  assert.equal(displays[0].closed, true)
  assert.equal(displays[1].closed, true)
  const motion = one('#setting-1 [data-motion-mode]')
  const popupMotion = one('#window-animation')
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
  assert.equal(popupMotion.checked, false)
  assert.ok(speed.disabled && popupSpeed.disabled)
  assert.equal(document.documentElement.dataset.motion, 'off')
  popupMotion.click()
  assert.equal(motion.value, 'on')
  assert.ok(!speed.disabled && !popupSpeed.disabled)
  assert.equal(localStorage.getItem('deca.motion'), 'on')
  assert.equal(all('.settings-menu button').length, 9)
  assert.match(one('.settings-menu button:nth-child(2)').textContent, /Orbit Media/)
  assert.equal(all('.settings-menu button svg').length, 9)
  await click('.settings-menu button:nth-child(2)')
  assert.equal(all('.orbit-media .orbit-card').length, 4)
  assert.match(all('.orbit-media .orbit-card')[2].textContent, /Tripo Studio.*40 tools/)
  assert.match(one('.orbit-media .orbit-card').textContent, /Artist/)
  assert.equal(one('.orbit-media input[type=password]').value, '')
  assert.equal(one('[name=tripo-folder]').value, 'D:/Models')
  assert.match(one('.orbit-media .orbit-card:last-child').textContent, /Via fal.ai/)
  await click('[aria-controls="setting-4"]')
  assert.match(one('#setting-4 .orbit-card').textContent, /Personal Telegram.*Signed out/)
  assert.equal(one('#setting-4 .orbit-card input'), null)
  await click('[aria-controls="setting-1"]')
  if (previousAnimate) window.Element.prototype.animate = previousAnimate
  else delete window.Element.prototype.animate
  assert.deepEqual(settingsAnimations, [])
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
  assert.equal(JSON.parse(localStorage.getItem('deca.technical-colors'))[document.documentElement.dataset.preset].warn, color.value)
  await click('#setting-1 .technical button')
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
  const google = one('.agy-account')
  assert.ok(google.querySelector('.agy-mascot'))
  assert.ok(ipc.includes('antigravity-status'))
  const status = detail => window.dispatchEvent(new window.CustomEvent('deca-agy-status', { detail }))
  status({ installed: false })
  assert.ok(one('.agy-sign-in').disabled)
  status({ installed: true, version: '1.5.32', signed_in: false })
  assert.match(google.textContent, /Antigravity CLI · 1.5.32/)
  assert.equal(google.querySelector('[role=status]').textContent, 'Sign-in required')
  await click('.agy-sign-in')
  assert.equal(ipc.at(-1), 'sign-in:antigravity:default')
  await click('.agy-manual')
  assert.equal(ipc.at(-1), 'sign-in:antigravity:manual')
  await click('.agy-check')
  assert.equal(ipc.at(-1), 'antigravity-status')
  status({ installed: true, version: '1.5.32', signed_in: true })
  assert.equal(google.querySelector('[role=status]').textContent, 'Signed in')
  assert.equal(one('.agy-models').dataset.state, 'waiting')
  assert.ok(one('.agy-manual').hidden)
  status({ installed: true, version: '1.5.32', signed_in: true, models: true })
  assert.equal(one('.agy-models').dataset.state, 'ready')
  await click('.agy-account .subscription-actions button:last-child')
  assert.equal(google.querySelector('.account-editor').hidden, false)
  one('.subscription-add input').value = 'Work'
  await click('.subscription-add button')
  assert.deepEqual(reads.find(([path,method]) => path === 'sign-ins' && method === 'POST')[2],
    { agent: 'codex', label: 'Work' })
  assert.equal(one('.subscription-login textarea').value, 'fixture login')
  await click('.fresh-profile .open-login')
  assert.equal(ipc.at(-1), 'sign-in:codex:abc123ef')
  assert.match(one('.subscription-list').textContent, /Sign-in required/)
  assert.ok(one('.subscription-row .account-editor').hidden)
  window.dispatchEvent(new window.CustomEvent('deca-account-finished', { detail: { key: 'codex:abc123ef', failed: true } }))
  await tick()
  assert.match(one('.subscription-list').textContent, /Sign-in did not finish/)
  await click('.subscription-actions [aria-expanded]')
  assert.equal(one('.account-editor').hidden, false)
  one('.account-editor [name="display-name"]').value = 'Personal'
  one('.account-editor [name="abbreviation"]').value = 'Mine'
  await click('.account-editor .primary')
  assert.equal(one('.account-ring svg text'), null)
  assert.equal(one('.account-editor [name="abbreviation"]').value, 'Mine')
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
  assert.equal(all('.account-ring').length, 1)
  assert.ok(one('#sidebar .sidebar-rail > #account-rings .account-ring'))
  assert.equal(one('.topbar #account-rings'), null)
  assert.deepEqual(all('.account-column').map(el => el.style.getPropertyValue('--remaining')), ['19%', '100%'])
  assert.deepEqual(all('.subscription-limits b').map(el => el.textContent), ['65%', '19%', '100%'])
  assert.equal(all('.subscription-head > svg').length, 3)
  assert.deepEqual(all('.account-column').map(el => el.dataset.level), ['warn', 'ok'])
  one('.account-ring').dispatchEvent(new Event('pointerenter'))
  assert.equal(all('.quota-card').length, 2)
  const cards = all('.quota-card')
  cards[1].dispatchEvent(new Event('pointerenter'))
  assert.ok(cards[1].classList.contains('ring-highlight'))
  assert.ok(one('.account-column').classList.contains('ring-muted'))
  cards[1].dispatchEvent(new Event('pointerleave'))
  await click('.account-ring')
  assert.match(one('.account-tip').textContent, /65%/)
  assert.match(one('.account-tip').textContent, /19%/)
  one('.account-ring').dispatchEvent(new Event('pointerleave'))
  one('.account-tip').dispatchEvent(new Event('pointerenter'))
  assert.ok(!one('.account-tip').hidden)
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  assert.ok(one('.account-tip').hidden)
  const originalCount = accounts.length
  try {
    for (let i = 2; i < 5; i++) {
      accounts.push({ agent: 'codex', id: 'dial' + i, label: 'Dial ' + i, signed_in: true,
        windows: i === 4 ? [] : [{ window: 'five_hour', used_percentage: i === 2 ? 100 : 50, resets_at: future }] })
    }
    await click('.subscriptions > .panel-row button')
    assert.equal(all('.account-ring').length, 1)
    assert.equal(all('.account-column').length, 5)
    assert.equal(all('.account-column')[2].querySelector('.quota-fill').getAttribute('visibility'), 'hidden')
    assert.equal(all('.account-column')[4].dataset.level, 'unknown')
    for (let i = 5; i < 11; i++) accounts.push({ ...accounts[3], id: 'dial' + i, label: 'Dial ' + i })
    await click('.subscriptions > .panel-row button')
    const dials = all('.account-ring')
    assert.deepEqual(dials.map(el => el.querySelectorAll('.account-column').length), [5, 5, 1])
    dials[0].dispatchEvent(new Event('pointerenter'))
    assert.equal(all('.quota-card').length, 5)
    dials[2].dispatchEvent(new Event('pointerenter'))
    assert.equal(dials[0].getAttribute('aria-expanded'), 'false')
    assert.equal(all('.quota-card').length, 1)
    assert.match(one('.quota-card').textContent, /Dial 10/)
    assert.equal(all('[name=ring-position]')[0].options.length, 11)
  } finally {
    accounts.length = originalCount
    await click('.subscriptions > .panel-row button')
  }
  const inner = all('[name=ring-position]')[1]
  inner.value = '0'
  inner.dispatchEvent(new Event('change'))
  assert.deepEqual(all('.account-column').map(el => el.dataset.level), ['ok', 'warn'])
  assert.deepEqual(all('[name=ring-position]').map(el => el.value), ['1', '0'])
  await click('.subscriptions > .panel-row button')
  assert.deepEqual(all('.account-column').map(el => el.dataset.level), ['ok', 'warn'])
  await click('.prefer-account')
  assert.ok(reads.some(([path,method]) => path === 'sign-ins/abc123ef' && method === 'PATCH'))
  await click('#new-agent')
  await click('[data-backend="codex"]')
  assert.equal(one('#launch-subscription').value, 'abc123ef')
  await click('[data-backend="kimi"]')
  assert.equal(one('#launch-subscription').disabled, true)
  await click('[data-backend="antigravity"]')
  assert.ok(one('[data-backend="antigravity"] .agy-mascot'))
  assert.ok(one('#permissions').disabled)
  assert.ok(one('#launch-extra').hidden)
  assert.ok(one('#launch-submit').disabled)
  one('#launch-project').value = ''
  await one('#launch-project').onchange()
  assert.ok(!one('#launch-submit').disabled)
  assert.match(one('#backend-status').textContent, /agy/)
  assert.ok(!one('#agy-login').hidden)
  await click('#agy-login')
  assert.equal(ipc.at(-1), 'sign-in:antigravity:default')
  await click('[data-backend="codex"]')
  assert.ok(one('#agy-login').hidden)
  assert.ok(!one('#permissions').disabled)
  one('#launch-subscription').value = 'default'
  one('#permissions').value = 'plan'
  await click('#launch-submit')
  assert.equal(reads.find(([path]) => path === 'launch')[2].subscription, 'default')
  assert.equal(accounts[1].preferred, true)
  assert.deepEqual(errors, [])
})

test('include working projects beyond the recent session page without duplicate sessions', async () => {
  overflow = true
  await refreshWorkspace()
  assert.ok(reads.some(([path]) => path === 'sessions?active=true'))
  assert.equal(one('#project-count').textContent, '2 / 2')
  assert.equal(all('#session-list .project-group .session-item').length, 4)
  const start = reads.length
  await click('#projects-page')
  assert.equal(all('.project-card').length, 2)
  assert.ok(!reads.slice(start).some(([path]) => path === 'projects' || path.startsWith('sessions')))
  await click('.project-views [data-view=recent]')
  assert.equal(all('.project-session-link').length, 50)
  await click('.project-views [data-view=archive]')
  assert.equal(reads.slice(start).filter(([path]) => path === 'sessions?history=true').length, 1)
  await click('.projects-family .family-close')
  overflow = false
  await refreshWorkspace()
  assert.equal(one('#project-count').textContent, '1 / 2')
})

test('late session detail lookup cannot override a more recent selection', async () => {
  await click('#session-list [data-session-id="b"]')
  await click('#session-list [data-session-id="c"]')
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
    await refreshWorkspace()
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
  await refreshWorkspace()
  await click('#telegram-toggle')
  assert.equal(all('.telegram-group').length, 2)
  const avatars = () => all('.telegram-group').map(row => row.firstElementChild.tagName)
  const before = avatars()
  assert.equal(all('#telegram-list .session-item').length, 0)
  assert.match(one('.telegram-group img').src, /^data:image\/png;base64,/)
  await click('.telegram-group')
  assert.equal(one('#telegram-name').textContent, 'First')
  assert.equal(localStorage.getItem('deca.desktop.sidebar.local'), one('.telegram-group').dataset.chat)
  assert.equal(one('#telegram-groups .telegram-group .row-title').textContent, 'First')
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
  await refreshWorkspace()
  assert.equal(all('#telegram-list .child-agent').length, 0)
  assert.match(one('#telegram-count').textContent, /1$/)
  await click('#projects-toggle')
  await refreshWorkspace()
  assert.ok(!one('#session-list').hidden)
  assert.ok(!one('#telegram-list').hidden)
  await click('#telegram-list [data-session-id="b"]')
  assert.equal(one('#session-name').textContent, 'Beta')
  assert.equal(all('#sidebar [data-session-id="b"][aria-current="page"]').length, 2)
  assert.ok(one('.chat-tab-open[aria-current=page] .topic-avatar'))
  await click('.telegram-group:last-child')
  await refreshWorkspace()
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
  assert.ok(one('#telegram-section').hidden && !one('#session-list').hidden)
  await click('#projects-toggle')
  await click('#telegram-toggle')
  await click('.telegram-group')
  topics.push({ chat: '-1', chat_title: 'First', thread: 9, name: 'Another', session: 'c' })
  await refreshWorkspace()
  const ids = () => all('#telegram-list .manager-row [data-session-id]').map(row => row.dataset.sessionId)
  assert.deepEqual(ids(), ['a', 'c'])
  drag(one('#telegram-list [data-session-id="b"]'), one('#telegram-list [data-session-id="c"]'))
  assert.deepEqual(ids(), ['a', 'c'])
  assert.ok(one('#telegram-list .group-sessions [data-session-id="b"]'))
  drag(one('#telegram-list [data-session-id="c"]'), one('#telegram-list [data-session-id="a"]'))
  drag(one('.telegram-group:last-child'), one('.telegram-group'))
  drag(one('#projects-mode'), one('#telegram-toggle'))
  await refreshWorkspace()
  assert.deepEqual(ids(), ['c', 'a'])
  assert.equal(one('.telegram-group').title, 'Second')
  assert.equal(one('#sidebar-modes button').id, 'projects-mode')
  await click('#toggle-nav')
  assert.ok(one('#workspace').classList.contains('collapsed'))
  await click('#telegram-toggle')
  assert.ok(!one('#workspace').classList.contains('collapsed'))
  assert.ok(!one('#telegram-panel').hidden)
  assert.deepEqual(ids(), ['c', 'a'])
  topics = []
  await refreshWorkspace()
  assert.ok(one('#telegram-panel').hidden)
  await click('#projects-mode')
  assert.equal(all('#telegram-list .session-item').length, 0)
  assert.deepEqual(errors, [])
})

test('Telegram routes require confirmation and retain only display history after unlink', async () => {
  const fetch = globalThis.fetch
  const route = { chat: '-123', chat_title: 'Studio', thread: 42, name: 'Design', session: 'a', binding: 'test-binding' }
  topics = [route, { ...route, thread: 43, session: 'c', name: 'Art' }]
  const writes = []
  try {
    globalThis.fetch = async (url, opts) => {
      if (opts.method === 'POST' && url.includes('/nexus')) {
        const data = JSON.parse(opts.body)
        writes.push(data)
        if (url.endsWith('/unlink')) {
          topics = topics.filter(t => t.thread !== data.thread)
          return { ok: true, json: async () => ({ unlinked: true }) }
        }
        topics.push({ ...data, thread: 44, chat_title: 'Studio', binding: 'new-binding' })
        return { ok: true, json: async () => topics.at(-1) }
      }
      return fetch(url, opts)
    }
    await refreshWorkspace()
    await click('#telegram-toggle')
    await click('.telegram-group')
    const personal = []
    const batches = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (url, opts) => {
      if (!url.endsWith('/telegram-tree')) return originalFetch(url, opts)
      const req = JSON.parse(opts.body)
      personal.push(req.action)
      if (req.action === 'bind') {
        writes.push(req)
        topics.push({...req, chat_title:'Other', binding:'new-binding'})
        return {ok:true,json:async()=>({bound:true})}
      }
      if (req.chats) {
        batches.push(req.chats)
        return {ok:true,json:async()=>({states:{'-123':{ready:true,present:true,bot:'fixture'}}})}
      }
      const data = {
        'alfred-status': {present:false, ready:false, bot:'fixture'},
        'alfred-add': {present:true, ready:false, bot:'fixture'},
        'alfred-rights': {present:true, ready:true, forum:true, bot:'fixture'},
        create: { chat: '-400', title: 'New forum', forum: true },
        tree: { rows: [{ chat: '-300', title: 'Other', forum: true, kind:'groups', topics:[{thread:7,name:'News'}, {thread:8,name:'Closed',closed:true}] }, { chat: '99', title: 'Person', forum: false }, {chat:'-123',title:'Studio',kind:'groups',forum:true,topics:[{thread:42,name:'Design'},{thread:43,name:'Art'}]}],
          archived: [], folders: [{title:'Work', ids:['-300','99']}] },
        topics: { topics: [{thread:7,name:'News'}, {thread:8,name:'Closed',closed:true}] },
      }[req.action]
      return {ok:true,json:async()=>data}
    }
    assert.equal(one('.telegram-hamburger'), null)
    await click('.tg-manage')
    const row = id => one('.tg-manager .tg-topic[data-thread="' + id + '"]').parentElement
    const action = async (id, selector) => {
      row(id).querySelector(selector).click()
      await tick()
    }
    assert.equal(row(42).querySelector('.tg-session-name').textContent, 'Report')
    const groupRow = one('.tg-manager [data-chat="-123"]').parentElement
    for (const line of [groupRow, row(42)]) {
      const buttons = line.querySelectorAll('.tg-inline-actions button')
      assert.equal(buttons.length, 1)
      assert.equal(buttons[0].title, 'More actions')
      buttons[0].getBoundingClientRect = () => ({left:720, top:140, right:748})
      buttons[0].click()
      const menu = one('body > .tg-menu[popover]')
      assert.equal(menu.dataset.open, 'true')
      assert.equal(menu.style.left, '715px')
      assert.equal(menu.style.top, '140px')
      assert.equal(buttons[0].getAttribute('aria-expanded'), 'true')
      assert.equal(one('#telegram-actions-view'), null)
      assert.match(css, /\.tg-choices \{[^}]*flex-direction: column/)
      assert.ok(menu.querySelector(line === groupRow ? '.tg-alfred-action' : '[data-action="renameTopic"]'))
      assert.ok(menu.querySelector(line === groupRow ? '[data-action="archive"]' : '[data-action="local"]'))
      if (line === groupRow) document.body.dispatchEvent(new Event('pointerdown'))
      else {
        menu.querySelector('[data-action="renameTopic"]').click()
        const editor = menu.querySelector('.tg-editor input')
        assert.equal(editor.value, 'Design')
        one('.tg-manager .dialog-fields').recordBot('-123', {present:true, ready:true})
        assert.ok(editor.isConnected)
        editor.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Escape', bubbles:true}))
        assert.equal(document.activeElement, buttons[0])
      }
      assert.equal(one('.tg-menu'), null)
      assert.equal(buttons[0].getAttribute('aria-expanded'), 'false')
      await tick()
    }
    await action(42, '.topic-unlink')
    await click('#topic-cancel')
    assert.equal(writes.length, 0)
    await action(42, '.topic-unlink')
    await click('#topic-save')
    await tick()
    assert.deepEqual(writes[0], { chat: '-123', thread: 42, session: 'a', binding: 'test-binding' })
    assert.ok(!localStorage.getItem('deca.telegram.history.local.v1').includes('test-binding'))
    assert.equal(row(7).querySelectorAll('.tg-session-cell button').length, 1)
    drag(row(7).querySelector('.tg-topic'), one('#sidebar'))
    assert.ok(one('.telegram-group[data-chat="-300/7"]'))
    await click('.telegram-group[data-chat="-300/7"]')
    assert.equal(one('#telegram-list .tg-recover').getAttribute('aria-label'), 'Create session')
    assert.equal(one('#telegram-list .tg-recover').textContent, '')
    assert.equal(one('#telegram-list .tg-recover use').getAttribute('href'), '#icon-session-create')
    await click('#telegram-list .tg-recover')
    assert.equal(one('#launch-folder').value, 'Telegram/-300/7')
    assert.ok(one('#launch-folder').readOnly)
    assert.ok(one('#launch-project').disabled)
    await click('#agent-types [data-backend="codex"]')
    await click('#launch-submit')
    await tick()
    const launch = reads.findLast(([path]) => path === 'launch')[2]
    assert.equal(launch.cwd, 'D:/Work/Telegram/-300/7')
    assert.deepEqual(launch.project_folders, [launch.cwd, 'D:/Work/Telegram'])
    assert.equal(launch.permission_mode, 'acceptEdits')
    await click('#topic-cancel')
    drag(one('.telegram-group[data-chat="-300/7"]'), one('#pin-bin'))
    assert.equal(one('.telegram-group[data-chat="-300/7"]'), null)
    localStorage.removeItem('deca.telegram.pins.v1')
    assert.equal(row(8).querySelector('[aria-label="Add session"]'), null)
    await action(7, '[aria-label="Add session"]')
    assert.equal(one('#topic-chat').value, '-300')
    assert.equal(one('#topic-thread').value, '7')
    assert.ok(one('#topic-save').disabled)
    await click('.tg-bot-step')
    assert.ok(one('#topic-save').disabled)
    await click('.tg-bot-step')
    one('#topic-session').value = 'a'
    one('#topic-session').onchange()
    assert.ok(!one('#topic-save').disabled)
    await click('#topic-save')
    await tick()
    assert.equal(writes[1].thread, 7)
    assert.equal(writes[1].session, 'a')
    assert.equal(writes[1].chat, '-300')
    assert.match(one('.tg-manager .dialog-folders').textContent, /Already added/)
    assert.ok(batches.flat().includes('-123'))
    assert.ok(!personal.includes('manage'))
    const profile = one('.telegram-profile')
    await refreshWorkspace()
    assert.equal(one('.telegram-profile'), profile)
    await click('.tg-manager .topic-create')
    one('[name=forum-title]').value = 'New forum'
    await click('.create-forum .primary')
    await click('.create-forum .primary')
    await tick()
    assert.equal(one('#topic-chat').value, '-400')
    await click('#topic-cancel')
    assert.equal(all('.telegram-family').length, 1)
    assert.equal(all('.telegram-tab').length, 1)
    await click('.telegram-family .family-close')
    assert.equal(all('.tg-workspace').length, 0)
    assert.equal(one('.telegram-family'), null)
    topics[0].workers = ['worker-id']
    await click('#settings-page')
    await click('[aria-controls="setting-4"]')
    await tick()
    const group = all('.route-group').find(row => row.querySelector('summary strong').textContent === 'Studio')
    assert.doesNotMatch(group.textContent, /Former link/)
    assert.match(one('.route-list').textContent, /Report.*Linked/)
    assert.match(group.textContent, /Worker/)
    await click('.route-filters button:last-child')
    assert.equal(all('.route-entry[data-linked=true]').length, 0)
    assert.match(one('.route-list').textContent, /Design.*Former link/)
    assert.equal(writes.length, 2)
    await click('.settings-tab .chat-tab-close')
  } finally {
    globalThis.fetch = fetch
    topics = []
    await refreshWorkspace()
    await click('#projects-mode')
  }
})

test('Telegram shows the ClickUp destination and confirms forwarding before updating it', async () => {
  const fetch = globalThis.fetch
  const chat = '-1001234567890'
  const requests = []
  let destination = {chat, thread:42}
  let failure
  const row = id => one('.tg-manager [data-thread="' + id + '"]').parentElement
  const menu = async id => {
    row(id).querySelector('.tg-inline-actions button').click()
    await tick()
    return one('.tg-menu [data-action=clickup]')
  }
  const forward = async id => (await menu(id)).click()
  const reload = () => click('.tg-manager .dialog-search button')
  try {
    globalThis.fetch = async (url, opts) => {
      if (url.endsWith('/clickup/destination')) {
        const body = opts.body && JSON.parse(opts.body)
        requests.push([opts.method, body])
        if (failure === opts.method) return {ok:false, status:503, json:async () => ({error:'Offline'})}
        if (opts.method === 'POST') destination = {chat, thread:body.thread}
        return {ok:true, json:async () => destination}
      }
      if (url.endsWith('/telegram-tree') && JSON.parse(opts.body).action === 'tree') {
        return {ok:true, json:async () => ({archived:[], folders:[], rows:[
          {chat, title:'Studio', forum:true, topics:[{thread:1,name:'General'}, {thread:42,name:'Design'},
            {thread:43,name:'Art'}, {thread:44,name:'Old',closed:true}]},
          {chat:'-1002234567890', title:'Other', forum:true, topics:[{thread:55,name:'News'}]},
        ]})}
      }
      return fetch(url, opts)
    }
    await click('#telegram-toggle')
    await click('.tg-manage')
    await reload()
    assert.ok(!row(42).querySelector('.tg-clickup').hidden)
    assert.ok((await menu(42)).disabled)
    assert.ok((await menu(55)).disabled)
    assert.equal(await menu(1), null)
    assert.equal(await menu(44), null)
    await forward(43)
    assert.match(one('.tg-menu p').textContent, /private messages.*Studio \/ Art/)
    await click('.tg-menu > button')
    assert.equal(requests.filter(([method]) => method === 'POST').length, 0)
    await forward(43)
    await click('.tg-menu .primary')
    assert.deepEqual(requests.at(-1), ['POST',{chat,thread:43,previous:42}])
    assert.ok(row(42).querySelector('.tg-clickup').hidden)
    assert.ok(!row(43).querySelector('.tg-clickup').hidden)
    failure = 'POST'
    await forward(42)
    await click('.tg-menu .primary')
    assert.match(one('.tg-manager').textContent, /could not be confirmed/)
    assert.equal(requests.at(-1)[0], 'GET')
    assert.ok(!row(43).querySelector('.tg-clickup').hidden)
    failure = 'GET'
    await reload()
    assert.match((await menu(42)).textContent, /unavailable/)
    assert.equal(all('.tg-clickup:not([hidden])').length, 0)
    failure = null
    await reload()
    assert.ok(!row(43).querySelector('.tg-clickup').hidden)
    assert.deepEqual(errors, [])
  } finally {
    globalThis.fetch = fetch
    await click('.telegram-family .family-close')
    await click('#projects-mode')
  }
})

test('the private Alfred shortcut opens only the linked local chat without a group post', async () => {
  extraSessions = [{ ...session, name: 'Alfred', session_id: 'similar' },
    { ...session, name: 'Assistant', session_id: 'private', alfred_private: true, activity: { health: 'idle' }, live_subagents: 2 }]
  await refreshWorkspace()
  await click('#telegram-toggle')
  assert.equal(all('.alfred-chat').length, 1)
  assert.equal(one('.alfred-chat').dataset.sessionId, 'private')
  assert.ok(one('.alfred-chat.has-work.awaiting-workers > .topic-avatar .codex-companion'))
  assert.equal(one('.alfred-chat .session-pill').textContent, 'Waiting for subagents · 2')
  extraSessions[1].live_subagents = 0
  extraSessions[1].background_work = [{ kind: 'shell', id: 'bg' }]
  await refreshWorkspace()
  assert.ok(one('.alfred-chat.has-work'))
  extraSessions[1].background_work = []
  await refreshWorkspace()
  assert.ok(!one('.alfred-chat.has-work'))
  await click('.alfred-chat')
  assert.equal(one('#session-name').textContent, 'Assistant')
  assert.equal(one('#post-nexus'), null)
  extraSessions = []
  await refreshWorkspace()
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
  await refreshWorkspace()
  const before = localStorage.getItem('deca.chat-deck.v1')
  await click('#session-list [data-session-id="media"]')
  assert.equal(one('#group-warning').hidden, false)
  assert.equal(localStorage.getItem('deca.chat-deck.v1'), before)
  await click('#create-tab-group')
  const mediaGroup = one('#group-lane [aria-pressed=true]').parentElement.dataset.group
  assert.ok(mediaGroup)
  assert.equal(all('.chat-tab').length, 0)
  await click('#session-list [data-session-id="media"]')
  assert.equal(JSON.parse(localStorage.getItem('deca.chat-deck.v1')).tabs.find(t => t.session === 'media').group, mediaGroup)
  assert.equal(one('.topbar #session-gallery'), null)
  await click('#chat-tabs .session-tab .tab-gallery')
  assert.ok(one('.gallery-family') && one('.gallery-tab'))
  assert.ok(!one('#gallery-view').hidden)
  assert.ok(one('#gallery-view > .file-gallery').open)
  for (let i = 0; i < 10 && !one('.gallery-file[data-file="assets/older screenshot.png"]'); i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.deepEqual(all('.file-gallery .gallery-file').map(x => x.dataset.file).sort(),
    ['assets/frame 1.png', 'assets/older screenshot.png', 'clip.mp4', 'notes.md'])
  const scope = one('.gallery-scope')
  assert.equal(scope.value, 'session')
  scope.value = 'project:2'
  scope.dispatchEvent(new Event('change'))
  await tick()
  assert.ok(reads.some(([path]) => path === 'sessions?history=true'))
  assert.ok(one('.gallery-file[data-file="assets/frame 1.png"]'))
  scope.value = 'session'
  scope.dispatchEvent(new Event('change'))
  await tick()
  await click('.gallery-filters button[value="Text documents"]')
  assert.equal(one('.gallery-file').dataset.file, 'notes.md')
  assert.equal(one('.gallery-format').dataset.kind, 'text')
  assert.equal(one('.gallery-excerpt').textContent, '<em>Plain preview</em>')
  assert.equal(one('.gallery-excerpt em'), null)
  await click('.gallery-filters button[value="Videos"]')
  assert.equal(one('.gallery-file').dataset.file, 'clip.mp4')
  await click('.gallery-filters button[value="Images"]')
  assert.equal(one('.gallery-file').dataset.file, 'assets/frame 1.png')
  const workingPreview = one('.gallery-file[data-file="assets/frame 1.png"]')
  assert.ok(workingPreview.classList.contains('gallery-photo'))
  assert.equal(workingPreview.querySelector('.gallery-path'), null)
  assert.ok(workingPreview.querySelector('.gallery-copy-path'))
  workingPreview.querySelector('img').dispatchEvent(new Event('load'))
  const olderShot = '.gallery-file[data-file="assets/older screenshot.png"]'
  for (let i = 0; i < 10 && !one(olderShot); i++) await new Promise(resolve => setTimeout(resolve, 25))
  one(olderShot).querySelector('img').dispatchEvent(new Event('error'))
  await tick()
  assert.equal(one('.gallery-file[data-file="assets/frame 1.png"]'), workingPreview)
  assert.equal(one('.gallery-file[data-file="assets/older screenshot.png"]'), null)
  assert.equal(one('.file-gallery .dialog-head button, .gallery-family .family-close'), null)
  await click('.gallery-tab .chat-tab-close')
  assert.ok(one('#chat-tabs .session-tab'))
  const kinds = () => all('#messages > li').map(el => el.classList.contains('media-card') ? 'media' : el.querySelector('.operations') ? 'group' : 'other')
  assert.deepEqual(kinds(), ['group', 'media', 'group', 'media', 'group'])
  assert.match(one('#messages .media-card img').src, /\/preview\/media\?path=assets%2Fframe%201.png/)
  assert.equal(one('#messages video').autoplay, false)
  assert.ok(one('#messages video').controls)
  await click('#messages .operations > summary')
  await click('#messages .operations > summary')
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

test('reply images use explicit session copies and hide an unavailable attachment', async () => {
  const { mediaFigure, publishedMediaPath, replyMediaPaths } = await import('../web/operation-media.js')
  const path = 'D:/Images/cover.png'
  const copy = await publishedMediaPath(path)
  assert.deepEqual(replyMediaPaths('![](' + path + ')'), [path])
  assert.equal(await publishedMediaPath('https://example.com/a.png'), '')
  assert.equal(await publishedMediaPath('../cover.png'), '')
  assert.notEqual(await publishedMediaPath('D:/Other/cover.png'), copy)
  assert.equal(await publishedMediaPath('d:/images/cover.png'), copy)
  let missing = 0
  const wrap = mediaFigure(path, 'local', null, () => { missing++ }, null, true)
  document.body.append(wrap)
  const img = () => wrap.querySelector('img')
  img().dispatchEvent(new Event('error'))
  for (let i=0; i<10 && !img().src.includes('DECA-previews'); i++) await tick()
  assert.equal(new URL(img().src).searchParams.get('path'), copy)
  img().dispatchEvent(new Event('error'))
  assert.equal(missing, 1)
  assert.equal(wrap.isConnected, false)
  assert.equal(wrap.querySelector('figure').hidden, true)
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

test('ClickUp widget preserves task and thread links and refuses file destinations', async () => {
  const original = globalThis.fetch
  const target = 'https://app.clickup.com/t/abc?comment=7&thread=12#reply'
  const items = [target, 'file:///C:/private', 'https://app.clickup.com.example.org', 'https://user@app.clickup.com']
    .map((link, id) => ({ id: id + 1, link, created: 1, text: 'ClickUp · Comment' }))
  try {
    globalThis.fetch = (url, options) => url === '/api/clickup'
      ? Promise.resolve({ ok:true, json: async () => ({ configured:true, items }) }) : original(url, options)
    const event = new window.Event('toggle')
    Object.defineProperty(event, 'newState', { value: 'open' })
    one('#clickup-feed').dispatchEvent(event)
    await tick()
    assert.equal(all('#clickup-items article').length, 4)
    const links = all('#clickup-items a')
    assert.equal(links.length, 1)
    assert.equal(links[0].href, target)
    assert.equal(links[0].target, '_blank')
    assert.equal(links[0].rel, 'noopener noreferrer')
    await click('#clickup-read')
    await click('#cu-archive')
    assert.equal(all('#clickup-items article:not([hidden])').length, 4)
  } finally { globalThis.fetch = original }
})

test('ClickUp cards separate relay metadata from plain message text', async () => {
  const { parseNotification } = await import('../web/clickup.js')
  const body = '\u0421\u043f\u0438\u0441\u043e\u043a — sample\n<script>untrusted</script>'
  const item = parseNotification('ClickUp · Comment\n\u041e\u0442 \u043a\u043e\u0433\u043e — Jane\n\u0417\u0430\u0434\u0430\u0447\u0430 — Plan — review\n\u0421\u043f\u0438\u0441\u043e\u043a — Inbox\n\n' + body)
  assert.deepEqual(item, {title:'Comment', actor:'Jane', task:'Plan — review', list:'Inbox', dialog:'', body})
  assert.equal(parseNotification('ClickUp · DM\n\u041e\u0442 \u043a\u043e\u0433\u043e — Example\n\u0414\u0438\u0430\u043b\u043e\u0433 — \u041b\u0438\u0447\u043d\u044b\u0439 \u0447\u0430\u0442 \u0441 Example\n\nHello').dialog, '')
  assert.equal(parseNotification('Other format').body, 'Other format')
})

test('voice send waits for the final transcript and stays visible until accepted', async () => {
  const { voiceButton, cancelVoice } = await import('../web/voice.js')
  const form = document.createElement('form')
  form.innerHTML = '<textarea></textarea><button class="primary"></button>'
  document.body.append(form)
  let worker, capture, accept, contextOptions, captureOptions, constraints, stopped
  const sent = []
  const mocks = {
    Worker: class {
      constructor() { worker = this }
      postMessage() {}
      terminate() {}
    },
    AudioContext: class {
      constructor(options) { contextOptions = options }
      audioWorklet = { addModule() {} }
      resume() {}
      close() {}
      createMediaStreamSource() { return { connect: node => node } }
    },
    AudioWorkletNode: class {
      constructor(context, name, options) { capture = this; captureOptions = options }
      port = { postMessage() {} }
      connect() { throw new Error("Microphone routed to playback") }
      disconnect() {}
    },
    navigator: { mediaDevices: { getUserMedia: async options => {
      constraints = options
      return { getAudioTracks: () => [{}], getTracks: () => [{stop() { stopped = ipc.at(-1) }}] }
    } } },
  }
  const saved = new Map(Object.keys(mocks).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  try {
    for (const [key, value] of Object.entries(mocks)) Object.defineProperty(globalThis, key, { configurable: true, value })
    voiceButton(form, () => ({ machine: 'local', id: 'demo' }), (_, text) => {
      sent.push(text)
      return new Promise(resolve => { accept = resolve })
    })
    form.querySelector('.voice-mic').click()
    const panel = form.querySelector('.voice-panel')
    panel.querySelector('audio').pause = () => {}
    worker.onmessage({ data: { ready: true } })
    await tick()
    const begin = ipc.at(-1)
    assert.match(begin, /^voice-begin:\d+$/)
    const id = Number(begin.split(':')[1])
    const ack = (id, ok) => window.dispatchEvent(new window.CustomEvent('deca-duck', { detail: {id, ok} }))
    ack(id + 1, true)
    await tick()
    assert.equal(constraints, undefined)
    assert.equal(contextOptions, undefined)
    ack(id, true)
    await tick()
    assert.equal(contextOptions.sinkId.type, 'none')
    assert.equal(captureOptions.numberOfOutputs, 0)
    assert.equal(constraints.audio.autoGainControl, false)
    assert.equal(constraints.audio.echoCancellation, true)
    worker.onmessage({ data: { text: 'Partial' } })
    const send = panel.querySelector('.voice-send-text')
    send.click()
    assert.equal(ipc.at(-1), begin)
    send.click()
    capture.port.onmessage({ data: 'end' })
    assert.equal(stopped, begin)
    assert.equal(ipc.at(-1), 'voice-end')
    assert.equal(panel.dataset.progress, 'transcribing')
    assert.ok(!panel.hidden && panel.isConnected && send.disabled)
    assert.deepEqual(sent, [])
    worker.onmessage({ data: { text: 'Complete.', final: true } })
    send.click()
    assert.equal(panel.dataset.progress, 'sending')
    assert.ok(!panel.hidden && panel.isConnected)
    assert.deepEqual(sent, ['Complete.'])
    accept(true)
    await tick()
    assert.equal(panel.isConnected, false)
    constraints = undefined
    form.querySelector('.voice-mic').click()
    form.querySelector('.voice-panel audio').pause = () => {}
    worker.onmessage({ data: { ready: true } })
    ack(Number(ipc.at(-1).split(':')[1]), false)
    await tick()
    assert.equal(constraints, undefined)
    assert.equal(ipc.at(-1), 'voice-end')
  } finally {
    cancelVoice()
    form.remove()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

test('desktop opens report links only on request, with isolated tabs and no duplicate paths', async () => {
  const { prose, htmlPath } = await import('../web/prose.js')
  const box = prose('[Report](file:///D:/My%20reports/a.html) and C:\\Reports\\index.htm')
  document.body.append(box)
  assert.equal(box.querySelectorAll('a[data-html-path]').length, 2)
  assert.equal(box.firstChild.querySelector('a').textContent, 'Report')
  for (const bad of ['file://remote/share/a.html', 'file:///C:/x.js', 'javascript:alert(1)', 'C:/x.exe:evil.html']) assert.equal(htmlPath(bad), '')
  const launch = () => {
    box.querySelector('a').click()
    const command = ipc.at(-1)
    assert.match(command, /^open-html:[0-9a-f]{32}:D:\/My reports\/a.html$/)
    window.dispatchEvent(new window.CustomEvent('deca-html', { detail: { key: command.split(':')[1], path: 'D:/My reports/a.html', ok: true } }))
  }
  launch()
  launch()
  assert.equal(all('.html-tab').length, 1)
  assert.equal(one('#html-page iframe').getAttribute('sandbox'), 'allow-scripts')
  assert.equal(one('#html-page').hidden, false)
  await click('.html-family .family-close')
  assert.equal(one('#html-page iframe'), null)
  assert.equal(one('.html-family'), null)
  box.remove()
})

test('closing Settings in the background discards its pending load without replacing a newer tab', async () => {
  const request = globalThis.fetch
  const pending = []
  globalThis.fetch = (url, opts) => url === '/api/settings'
    ? new Promise(resolve => pending.push(folder => resolve({ ok: true, json: async () => ({ default_folder: folder }) })))
    : request(url, opts)
  try {
    await click('#settings-page')
    await click('#projects-page')
    await click('.settings-family .family-name')
    assert.equal(pending.length, 1)
    await click('#projects-page')
    await click('.settings-family .family-close')
    assert.equal(one('#manage-page').hidden, false)
    assert.equal(one('.settings-family'), null)
    await click('#settings-page')
    assert.equal(pending.length, 2)
    pending[1]('D:/current')
    await tick()
    pending[0]('D:/stale')
    await tick()
    assert.equal(one('#settings-view [name=default_folder]').value, 'D:/current')
    assert.equal(all('.settings-shell').length, 1)
    await click('.settings-family .family-close')
    assert.equal(one('#settings-view').firstElementChild, null)
  } finally { globalThis.fetch = request }
})

test('legacy loose tabs migrate to their own named group and survive closing another group', async () => {
  const { chatDeck } = await import('../web/chat-deck.js')
  const storage = 'deca.chat-deck.v1'
  const original = localStorage.getItem(storage)
  const tabs = ['A','B','C'].map((session,i) => ({ machine:'local', session, title:session, group:i ? 'work' : '' }))
  const node = (tag, text, cls) => {
    const el = document.createElement(tag)
    el.className = cls || ''
    el.textContent = text || ''
    return el
  }
  const button = (text, fn, cls) => {
    const el = node('button', text, cls)
    el.onclick = fn
    return el
  }
  const forgotten = []
  const detached = []
  const noop = () => {}
  try {
    localStorage.setItem(storage, JSON.stringify({ groups:[{ id:'work', name:'Work' }], tabs }))
    const deck = chatDeck({node, button, glyph:()=>node('svg'), stagger:noop, tabIcon:()=>node('span'),
      tabAccount:noop, syncView:noop, onSelect:tab=>deck.select(tab.machine,tab.session,tab.title),
      onSettings:()=>deck.openSettings(), onClose:noop, onPreview:noop, onInspect:noop, onForget:tab=>forgotten.push(tab.session), onDetach:id=>detached.push(id)})
    deck.select('local','B','B')
    const work = one('[data-group=work]')
    assert.equal(work.querySelector('.group-color'), null)
    work.querySelector('.family-name').dispatchEvent(new window.MouseEvent('dblclick', { bubbles:true }))
    const color = work.querySelector('.group-color')
    color.value = '#ee4488'
    color.dispatchEvent(new window.Event('input'))
    assert.equal(JSON.parse(localStorage.getItem(storage)).groups.find(g => g.id === 'work').color, '#ee4488')
    assert.equal(one('#session-page').style.getPropertyValue('--group-divider'), '#ee4488')
    assert.equal(work.style.getPropertyValue('--family-color'), '#ee4488')
    assert.ok(work.classList.contains('selected-group'))
    assert.match(css, /#workspace > \.work-area::after \{[^}]*--active-stripe/)
    assert.doesNotMatch(css, /#workspace::after \{[^}]*--active-stripe/)
    assert.match(css, /:not\(\.selected-group\)::after \{[^}]*inset: 0 0 auto/)
    assert.equal(one('#workspace').style.getPropertyValue('--active-stripe'), '#ee4488')
    work.querySelector('.group-reset').click()
    work.querySelector('.family-edit').dispatchEvent(new window.KeyboardEvent('keydown', {key:'Enter', bubbles:true}))
    assert.equal(work.querySelector('.group-color'), null)
    assert.equal(one('#chat-tabs').style.getPropertyValue('--group-divider'), '')
    assert.equal(one('.family-detach'), null)
    const grip = one('[data-group=work] .can-detach')
    const lane = one('#group-lane')
    for (const el of [grip, lane]) {
      el.setPointerCapture = noop
      el.hasPointerCapture = () => false
    }
    function pointer(type, y) {
      const event = new window.MouseEvent(type, {bubbles:true, clientX:220, clientY:y, buttons:1})
      Object.defineProperties(event, {isPrimary:{value:true}, pointerId:{value:1}})
      grip.dispatchEvent(event)
    }
    for (const cancel of [true, false]) {
      pointer('pointerdown', 12)
      pointer('pointermove', -20)
      assert.equal(document.documentElement.dataset.groupDrag, 'window')
      assert.equal(one('.window-drag-hint').hidden, false)
      if (cancel) window.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Escape'}))
      pointer('pointerup', -20)
      assert.equal(one('.window-drag-hint'), null)
      assert.deepEqual(detached, cancel ? [] : ['work'])
    }
    for (const el of [grip, lane]) {
      delete el.setPointerCapture
      delete el.hasPointerCapture
    }
    one('[data-group=work] .family-name').dispatchEvent(new window.MouseEvent('dblclick', { bubbles:true }))
    one('.family-edit').value = 'Studio'
    one('.family-edit').dispatchEvent(new window.KeyboardEvent('keydown', {key:'Enter', bubbles:true}))
    assert.equal(one('[data-group=work] b').textContent, 'Studio')
    drag(one('[data-group=work] .family-name'), one('.family-head'))
    assert.equal(one('.family-head').dataset.group, 'work')
    deck.step(1)
    assert.equal(deck.active().session, 'A')
    deck.step(-1)
    assert.equal(deck.active().session, 'B')
    deck.openSettings()
    deck.openSettings()
    assert.equal(all('.settings-family').length, 1)
    assert.ok(deck.admitSidebar('local', 'A', 'A'))
    const migrated = deck.tabs().find(tab => tab.session === 'A').group
    assert.ok(migrated && migrated !== 'work')
    deck.step(1)
    assert.equal(deck.active().session, 'B')
    deck.step(-1)
    assert.equal(one('.settings-family .family-name').getAttribute('aria-pressed'), 'true')
    deck.dismiss(false)
    assert.equal(deck.active().session, 'B')
    deck.dismiss(true)
    assert.deepEqual(forgotten, ['B','C'])
    assert.equal(deck.active().session, 'A')
    assert.equal(all('.family-head').length, 1)
    assert.ok(one('.family-close'))
    assert.deepEqual(JSON.parse(localStorage.getItem(storage)).tabs, [{...tabs[0], group:migrated}])
    deck.reopen()
    assert.equal(deck.active().session, 'B')
    assert.equal(one('[data-group=work] b').textContent, 'Studio')
    assert.deepEqual(deck.tabs().filter(tab => tab.group === 'work').map(tab => tab.session), ['B','C'])
    deck.dismiss(true)
    for (const id of ['D','E','F','G']) deck.select('local', id, id)
    assert.equal(all('.chat-tab').length, 1)
    drag(one('.chat-tab'), one('.family-head'))
    assert.equal(deck.active().session, 'G')
    assert.equal(deck.tabs().filter(tab => tab.group === migrated).length, 4)
    assert.equal(deck.tabs().length, 5)
    const saved = JSON.parse(localStorage.getItem(storage))
    deck.step(-1)
    const other = all('.chat-tab').at(-1)
    other.classList.add('is-current')
    deck.dismiss(false)
    assert.equal(deck.tabs().length, 4)
    assert.equal(forgotten.at(-1), 'F')
    for (const tab of saved.tabs) tab.group = ''
    localStorage.setItem(storage, JSON.stringify({tabs:saved.tabs}))
    const restored = chatDeck({node,button})
    assert.equal(restored.tabs().length, 5)
    assert.ok(restored.tabs().every(tab => tab.group))
    assert.equal(restored.tabs().filter(tab => tab.group === restored.tabs()[0].group).length, 4)
  } finally { localStorage.setItem(storage, original) }
})

test('closed chats survive restart and retain the last twenty closes only', async () => {
  const {chatDeck} = await import('../web/chat-deck.js')
  const storage = 'deca.chat-deck.v1'
  const original = localStorage.getItem(storage)
  const node = (tag, text, cls) => Object.assign(document.createElement(tag), {className:cls || '', textContent:text || ''})
  const noop = () => {}
  let deck
  const create = () => chatDeck({node, button:(text, fn, cls) => node('button', text, cls),
    glyph:()=>node('svg'), stagger:noop, tabIcon:()=>node('span'), tabAccount:noop, syncView:noop,
    onSelect:tab => deck.select(tab.machine,tab.session,tab.title), onForget:noop, onPreview:noop, onClose:noop})
  try {
    localStorage.removeItem(storage)
    deck = create()
    for (let i=0; i<22; i++) {
      deck.select('local', String(i), 'Work ' + i)
      deck.dismiss(false)
    }
    const closed = JSON.parse(localStorage.getItem(storage)).closed
    assert.equal(closed.length, 20)
    assert.equal(closed[0].tabs[0].session, '2')
    deck = create()
    deck.reopen()
    assert.equal(deck.active().session, '21')
    deck.reopen()
    assert.equal(deck.active().session, '20')
    assert.equal(deck.tabs().length, 2)
  } finally { localStorage.setItem(storage, original) }
})

test('a stored archive link and its matching Windows path render as one desktop card', async () => {
  const { prose } = await import('../web/prose.js')
  const path = String.raw`X:\Work\Projects\Alfred\archives\Alfred-chat.zip`
  const message = '[Open archive](/X:/Work/Projects/Alfred/archives/Alfred-chat.zip)  \n' + '`' + path + '`'
  const card = prose(message, { documents: true }).querySelector('.document-card')
  assert.equal(card.dataset.documentPath, 'X:/Work/Projects/Alfred/archives/Alfred-chat.zip')
  assert.equal(card.firstElementChild.className, 'document-path')
  assert.equal(card.firstElementChild.querySelector('code').textContent, path)
  assert.equal(card.querySelector('.document-title').textContent, 'Open archive')
  const buttons = [...card.querySelectorAll('.document-actions button')]
  assert.deepEqual(buttons.map(b => b.getAttribute('aria-label')), [
    'Open with default app', 'Show in Explorer', 'Copy file',
  ])
  assert.ok(buttons.every(b => !b.textContent && b.querySelector('svg use')))
  assert.equal(prose(message).querySelector('.document-card'), null)
  assert.equal(prose('[Remote](https://example.org/a.zip)', { documents: true }).querySelector('.document-card'), null)
  assert.equal(prose('[Unsafe](/D:/Project/../a.zip)', { documents: true }).querySelector('.document-card'), null)
  assert.equal(prose('[Program](/D:/Project/a.exe)', { documents: true }).querySelector('.document-card'), null)
})
