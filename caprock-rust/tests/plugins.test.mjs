import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { JSDOM } = createRequire(new URL('../../ui/package.json', import.meta.url))('jsdom')
const { window } = new JSDOM('', { url: 'http://127.0.0.1:22777/' })
const storage = window.localStorage
globalThis.localStorage = storage
storage.setItem('deca.language', 'en')
const { firstRun, pluginEnabled, pluginSettings } = await import('../web/plugins.js')
window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function (result = '') {
  this.returnValue = result
  this.open = false
  this.dispatchEvent(new window.Event('close'))
}

function node(tag, text, className) {
  const element = window.document.createElement(tag)
  if (text !== undefined) element.textContent = text
  if (className) element.className = className
  return element
}

function controls(api) {
  const button = (text, action, className) => {
    const control = node('button', text, className)
    control.onclick = action
    return control
  }
  return { api, node, button, glyph: () => node('svg') }
}

function settings(api) {
  const panel = pluginSettings(controls(api))
  window.document.body.append(panel)
  return panel
}

test.beforeEach(() => {
  storage.removeItem('deca.plugins.v1')
  storage.removeItem('deca.desktop.screen')
  storage.removeItem('deca.setup.v1')
})
test.afterEach(() => { delete window.ipc; window.document.body.replaceChildren() })

test('preferences survive reopening settings and take effect together at reload', async () => {
  const calls = []
  const panel = settings((...args) => calls.push(args))
  const master = panel.querySelector('[name=enabled]')
  const voice = panel.querySelector('[name=voice]')
  const pending = panel.querySelector('.plugin-notice')
  assert.ok(pending.hidden)
  assert.ok(pluginEnabled('voice'))
  assert.equal(pluginEnabled('unknown'), false)
  voice.click()
  assert.ok(!pending.hidden)
  assert.ok(pluginEnabled('voice'))
  assert.equal(settings().querySelector('[name=voice]').checked, false)
  master.click()
  assert.ok(voice.disabled)
  const off = await import('../web/plugins.js?off')
  assert.equal(off.pluginEnabled('html'), false)
  master.click()
  assert.ok(!voice.disabled && !voice.checked)
  const mixed = await import('../web/plugins.js?mixed')
  assert.equal(mixed.pluginEnabled('voice'), false)
  assert.ok(mixed.pluginEnabled('html'))
  voice.click()
  assert.ok(pending.hidden)
  assert.deepEqual(calls, [])
})

test('corrupt or unavailable storage falls back to defaults and reports failed writes', async () => {
  storage.setItem('deca.plugins.v1', '{')
  assert.ok((await import('../web/plugins.js?corrupt')).pluginEnabled('hotkeys'))
  storage.setItem('deca.plugins.v1', '{"enabled":"false","voice":0,"codex":false}')
  const saved = await import('../web/plugins.js?typed')
  assert.ok(saved.pluginEnabled('voice'))
  assert.equal(saved.pluginEnabled('codex'), false)
  try {
    globalThis.localStorage = undefined
    const panel = settings()
    const input = panel.querySelector('[name=voice]')
    input.click()
    assert.ok(input.checked)
    assert.match(panel.querySelector('[role=alert]').textContent, /Could not save/)
    assert.ok(panel.querySelector('.plugin-notice').hidden)
  } finally { globalThis.localStorage = storage }
})

test('installs only on click, serializes requests and rechecks every shared dependency', async () => {
  const calls = []
  const status = { id: 'claude', installed: false, canInstall: true, url: 'https://example.org/setup' }
  let finish
  const panel = settings(async (...args) => {
    calls.push(args)
    if (args[1] === 'POST') return new Promise(resolve => { finish = resolve })
    return { plugins: [status] }
  })
  assert.deepEqual(calls, [])
  await panel.onSelected()
  const buttons = panel.querySelectorAll('.plugin-dependency button')
  assert.equal(buttons.length, 2)
  const install = buttons[0].onclick()
  assert.ok(buttons[1].disabled)
  await panel.onSelected()
  assert.deepEqual(calls, [['plugins'], ['plugins', 'POST', { id: 'claude' }]])
  status.installed = true
  finish({ ok: true })
  await install
  assert.deepEqual(calls[2], ['plugins'])
  assert.equal(panel.querySelectorAll('.plugin-dependency button').length, 0)
  assert.equal(panel.querySelectorAll('.plugin-dependency .orbit-ok').length, 2)
})

test('failed installation leaves the setup link and retry action available', async () => {
  const panel = settings(async (path, method) => {
    if (method === 'POST') throw new Error('Installation interrupted')
    return { plugins: [
      { id: 'voice', installed: false, canInstall: true, url: 'https://example.org/setup' },
      { id: 'ssh', installed: false, url: 'javascript:alert(1)' },
      { id: 'agy', installed: false, url: 'https://login@example.org/' },
      { id: 'other', installed: false, canInstall: true },
    ] }
  })
  await panel.onSelected()
  assert.ok(panel.textContent.includes('raw.githubusercontent.com'))
  const install = panel.querySelector('.plugin-dependency button')
  await install.onclick()
  assert.match(panel.textContent, /Installation interrupted/)
  assert.ok(!install.disabled)
  assert.equal(panel.querySelectorAll('.plugin-dependency button').length, 1)
  assert.equal(panel.querySelectorAll('a').length, 1)
  const link = panel.querySelector('a')
  assert.equal(link.href, 'https://example.org/setup')
  assert.equal(link.rel, 'noopener noreferrer')
})

test('an offline check keeps bundled features and switches usable', async () => {
  const panel = settings(async () => { throw new Error('Offline') })
  await panel.onSelected()
  assert.match(panel.textContent, /Status unavailable/)
  assert.match(panel.textContent, /Included with DECA/)
  assert.ok(!panel.querySelector('[name=voice]').disabled)
  assert.equal(panel.querySelectorAll('.plugin-dependency button').length, 0)
})

test('voice offers PowerShell setup only while the local engine still needs installation', async () => {
  const voice = { id: 'voice', installed: false, canInstall: false }
  const panel = settings(async () => ({ plugins: [
    voice, { id: 'powershell', installed: false, url: 'https://example.org/powershell' },
  ] }))
  const card = panel.querySelector('[name=voice]').closest('section')
  await panel.onSelected()
  assert.equal(card.querySelector('a').href, 'https://example.org/powershell')
  voice.installed = true
  await panel.onSelected()
  assert.equal(card.querySelector('a'), null)
  assert.ok(panel.querySelector('[name=unreal]').closest('section').querySelector('a'))
})

test('every plugin and Orbit Core explain their usage, requirements and data even offline', async () => {
  const panel = settings(async () => { throw new Error('Offline') })
  const cards = panel.querySelectorAll('[data-plugin]')
  assert.equal(cards.length, panel.querySelectorAll('input[type=checkbox]').length)
  for (const card of cards) {
    const help = card.querySelector('.plugin-help')
    const toggle = card.querySelector('.plugin-help-toggle')
    assert.ok(help.hidden)
    toggle.click()
    assert.equal(toggle.getAttribute('aria-expanded'), 'true')
    assert.ok(!help.hidden)
    assert.deepEqual([...help.querySelectorAll('dt')].map(e => e.textContent), ['What it does', 'What you need', 'Your data'])
    assert.equal([...help.querySelectorAll('dd')].filter(e => e.textContent).length, 3)
  }
  await panel.onSelected()
  assert.match(panel.querySelector('[data-plugin=telegram] .plugin-help').textContent, /API hash/)
  assert.equal(panel.querySelectorAll('.plugin-help[hidden]').length, 0)
  assert.equal(storage.getItem('deca.plugins.v1'), null)
})

const guide = () => window.document.querySelector('.plugin-guide')
const current = () => guide().querySelector('[data-plugin]:not([hidden])')
const next = () => guide().querySelector('.plugin-guide-next').click()
function choose(id) {
  const select = guide().querySelector('select')
  select.value = id
  select.dispatchEvent(new window.Event('change'))
}

test('first run checks locally, installs only on click, and starts only the chosen native sign-in', async () => {
  const calls = []
  const core = { id: 'daemon', installed: false, canInstall: true }
  const api = async (...args) => {
    calls.push(args)
    if (args[1] === 'POST') { core.installed = true; return { ok: true } }
    return { plugins: [core, { id: 'claude', installed: true }, { id: 'agy', installed: true }] }
  }
  const ipc = []
  window.ipc = { postMessage: value => ipc.push(value) }
  const finished = firstRun(controls(api))
  await Promise.resolve()
  assert.equal(current().dataset.plugin, 'daemon')
  assert.deepEqual(calls, [['plugins']])
  await current().querySelector('.plugin-dependency button').onclick()
  assert.deepEqual(calls.slice(1), [['plugins', 'POST', { id: 'daemon' }], ['plugins']])
  assert.equal(current().querySelector('.plugin-dependency small').textContent, 'Installed')
  next()
  choose('kimi')
  assert.equal(current().querySelector('.plugin-login'), null)
  choose('claude')
  assert.deepEqual(ipc, [])
  current().querySelector('.plugin-login').click()
  assert.deepEqual(ipc, ['sign-in:claude:default'])
  assert.ok(current().querySelector('.plugin-login').disabled)
  window.dispatchEvent(new window.CustomEvent('deca-account-finished', { detail: { key: 'claude:default', failed: true } }))
  assert.match(current().textContent, /Sign-in did not finish/)
  assert.ok(!current().querySelector('.plugin-login').disabled)
  choose('agy')
  current().querySelector('.plugin-login').click()
  assert.equal(ipc[1], 'sign-in:antigravity:default')
  window.dispatchEvent(new window.CustomEvent('deca-agy-status', { detail: { signed_in: true } }))
  assert.match(current().textContent, /Signed in/)
  next()
  guide().querySelector('.plugin-guide-back').click()
  assert.equal(current().dataset.plugin, 'agy')
  guide().querySelector('.plugin-guide-skip').click()
  await finished
  await firstRun(controls(api))
  assert.equal(guide(), null)
  assert.equal(calls.length, 3)
  const reopened = settings(api).querySelector('.plugin-guide-open').onclick()
  assert.equal(current().dataset.plugin, 'agy')
  next()
  next()
  next()
  next()
  choose('clickup')
  assert.match(current().textContent, /clickup.json/)
  next()
  await reopened
  assert.equal(storage.getItem('deca.setup.v1'), 'done')
  assert.equal(storage.getItem('deca.plugins.v1'), null)
})

test('older profiles skip onboarding, interrupted guides resume and external sign-in always requires a click', async () => {
  const calls = []
  const ui = controls(async (...args) => {
    calls.push(args)
    if (args[1] === 'POST') return { opened: true }
    if (args[0] === 'orbit-telegram') return { connected: true }
    return { plugins: ['orbit', 'argolink', 'telegram'].map(id => ({ id, installed: true })) }
  })
  storage.setItem('deca.desktop.screen', '{"screen":"welcome"}')
  await firstRun(ui)
  assert.deepEqual(calls, [])
  storage.setItem('deca.setup.v1', 'active:orbit')
  const finished = firstRun(ui)
  await Promise.resolve()
  assert.equal(current().dataset.plugin, 'orbit')
  assert.deepEqual(calls, [['plugins']])
  await current().querySelector('.plugin-start-media').onclick()
  assert.match(current().textContent, /Orbit Media is running/)
  assert.deepEqual(calls.pop(), ['orbit-media', 'POST', { action: 'start' }])
  current().querySelector('input[type=url]').value = 'https://media.example.org'
  await current().querySelector('.plugin-login').onclick()
  next()
  await current().querySelector('.plugin-login').onclick()
  assert.deepEqual(calls.slice(1), [['orbit-media', 'POST', { action: 'login', value: 'https://media.example.org' }], ['orbit-telegram', 'POST', {}]])
  await guide().querySelector('.orbit-heading button').onclick()
  assert.deepEqual(calls.slice(3), [['plugins'], ['orbit-telegram']])
  assert.match(current().textContent, /Signed in/)
  guide().close()
  await finished
  assert.equal(storage.getItem('deca.setup.v1'), 'paused:telegram')
})
