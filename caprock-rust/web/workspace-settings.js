import { t } from './i18n.js'
import { encodeQR, qrPath } from './qr.js'

const safeURL = (value) => {
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { }
  return ''
}

export function connectionPanels({ api, node, button, field, fill, input, checkLabel, attachForm, telegramAccount, telegramEnabled = true }) {
  const section = (title) => {
    const panel = node('section', undefined, 'panel connection-panel')
    const status = node('p', t('Reading connection…'), 'subtle')
    status.setAttribute('role', 'status')
    const content = node('div', undefined, 'connection-content')
    panel.append(node('h2', t(title)), content, status)
    return { panel, content, status }
  }
  const link = (label, href) => {
    const a = node('a', t(label))
    a.href = href
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    return a
  }
  const action = (label, run, surface, style) => button(t(label), async (event) => {
    const control = event.currentTarget
    control.disabled = true
    surface.status.textContent = t('Saving…')
    try { await run() } catch (error) { surface.status.textContent = t(error.message) }
    finally { control.disabled = false }
  }, style)
  const copy = (value, surface) => action('Copy', async () => {
    await navigator.clipboard.writeText(value)
    surface.status.textContent = t('Copied.')
  }, surface)

  const phone = section('Phone')
  let phoneGeneration = 0
  let phoneMode = ''
  function drawPhone(state) {
    const generation = ++phoneGeneration
    phone.status.textContent = ''
    const connected = (state.devices || []).filter((item) => item.kind !== 'machine')
    const mode = node('select')
    fill(mode, [['remote', t('From anywhere'), !state.remote], ['lan', t('On this network')]], phoneMode || (state.remote ? 'remote' : 'lan'))
    mode.onchange = () => { phoneMode = mode.value }
    const canControl = node('input')
    canControl.type = 'checkbox'
    canControl.checked = state.code_role === 'controller'
    const setup = node('div', undefined, 'connection-actions')
    setup.append(action('Create pairing code', async () => {
      if (mode.value === 'remote' && !state.remote?.enabled) await api('phone-remote', 'POST', { on: true })
      if (mode.value === 'lan' && !state.enabled) await api('phone-network', 'POST', { on: true })
      const code = await api('phone-code', 'POST', { role: canControl.checked ? 'controller' : 'viewer' })
      drawPhone({ ...state, ...code, code_role: code.role })
    }, phone, 'primary'))
    const contents = [field(t('Connection'), mode), checkLabel(t('Allow this phone to send messages and start agents'), canControl), setup]
    if (state.code && state.code_kind !== 'machine') {
      const lan = safeURL(state.url)
      const url = (mode.value !== 'lan' && safeURL(state.remote?.link)) || (lan && `${lan.replace(/\/$/, '')}/#/pair?code=${encodeURIComponent(state.code)}`)
      const pairing = node('div', undefined, 'phone-pairing')
      if (url) {
        try {
          const qr = qrPath(encodeQR(url))
          const ns = 'http://www.w3.org/2000/svg'
          const drawing = document.createElementNS(ns, 'svg')
          const dark = document.createElementNS(ns, 'path')
          drawing.setAttribute('viewBox', qr.viewBox)
          drawing.setAttribute('role', 'img')
          drawing.setAttribute('aria-label', t('Phone pairing QR code'))
          dark.setAttribute('d', qr.d)
          drawing.append(dark)
          drawing.setAttribute('class', 'pair-qr')
          pairing.append(drawing)
        } catch { /* The pairing code and link are still available. */ }
      }
      const info = node('div', undefined, 'connection-content')
      info.append(node('strong', t('Scan the code with your phone camera')), node('code', state.code, 'pair-code'))
      if (url) info.append(link('Open pairing link', url), copy(url, phone))
      info.append(action('Cancel pairing code', async () => {
        await api('phone-code', 'DELETE')
        drawPhone(await api('phone-status'))
      }, phone))
      pairing.append(info)
      contents.push(pairing)
      window.setTimeout(async () => {
        if (generation !== phoneGeneration || !phone.panel.isConnected) return
        try { drawPhone(await api('phone-status')) } catch (error) { phone.status.textContent = t(error.message) }
      }, 4000)
    }
    if (connected.length) {
      const devices = node('ul', undefined, 'connected-devices')
      for (const device of connected) {
        const row = node('li')
        row.append(node('span', device.name), node('small', t(device.role === 'controller' ? 'Control enabled' : 'View only')))
        devices.append(row)
      }
      contents.push(node('strong', t('Connected phones')), devices)
    }
    phone.content.replaceChildren(...contents)
  }
  api('phone-status').then(drawPhone).catch((error) => { phone.status.textContent = t(error.message) })

  if (!telegramEnabled) return [phone.panel, null]
  const telegram = section('Telegram')
  if (window.__CAPROCK_NATIVE__ && document.documentElement.dataset.native === 'windows') {
    const personal = node('section', undefined, 'orbit-card')
    const heading = node('div')
    const badge = node('small', '', 'subtle')
    const identity = node('strong', 'Telegram')
    heading.append(identity, badge)
    const note = node('small', t('Sign in locally with your own Telegram API credentials. Never paste them in chat.'))
    note.setAttribute('role', 'status')
    const buttons = node('div', undefined, 'connection-actions')
    const connect = button(t('Sign in'), async () => {
      connect.disabled = true
      try {
        const response = await api('orbit-telegram', 'POST', {})
        note.textContent = t(response.opened ? 'Finish sign-in in the local window, then refresh.' : 'Orbit Telegram unavailable')
      } catch { note.textContent = t('Orbit Telegram unavailable') }
      finally { connect.disabled = false }
    })
    const refresh = button(t('Refresh'), update)
    async function update() {
      if (refresh.disabled) return
      refresh.disabled = connect.disabled = true
      badge.textContent = t('Reading connection…')
      const state = await api('orbit-telegram').catch(() => ({}))
      badge.textContent = t(state.connected == null ? 'Unavailable' : state.connected ? 'Signed in' : 'Signed out')
      badge.className = state.connected ? 'orbit-ok' : 'subtle'
      connect.hidden = !!state.connected
      identity.textContent = state.connected ? (await telegramAccount()).title || 'Telegram' : t('Personal Telegram')
      note.textContent = t(state.connected ? 'Alfred is linked separately.' : 'Sign in locally with your own Telegram API credentials. Never paste them in chat.')
      refresh.disabled = connect.disabled = false
    }
    buttons.append(connect, refresh)
    personal.append(heading, note, buttons)
    telegram.panel.insertBefore(personal, telegram.content)
    telegram.panel.onSelected = update
  }
  let telegramGeneration = 0
  function drawTelegram(state, holders) {
    const generation = ++telegramGeneration
    telegram.status.textContent = ''
    const contents = []
    if (state.via) {
      contents.push(node('p', t('Connected through {computer}', { computer: state.via.name }), 'connection-note'))
    } else if (state.bot_set) {
      const label = state.bot_username ? '@' + state.bot_username : t('Bot token saved')
      contents.push(node('p', label + ' · ' + t(state.chat_set ? 'Chat paired' : 'Chat waiting for pairing'), 'connection-note'))
      if (!state.chat_set && !state.pairing) {
        contents.push(action('Pair private chat', async () => drawTelegram(await api('telegram-pair', 'POST', {}), holders), telegram, 'primary'))
      }
    } else {
      const form = node('form', undefined, 'connection-content')
      const token = input('token')
      token.type = 'password'
      token.required = true
      token.autocomplete = 'off'
      form.append(link('Open BotFather to get a token', 'https://t.me/BotFather'), field(t('Bot token'), token), node('button', t('Connect bot'), 'primary'), node('p', '', 'error'))
      attachForm(form, async (data) => {
        const next = await api('telegram-token', 'PUT', { token: data.token.trim() })
        token.value = ''
        drawTelegram(next, holders)
      })
      contents.push(form)
    }
    if (state.pairing) {
      const url = safeURL(state.pairing.link)
      contents.push(node('p', t('Open the bot and press Start to confirm your private chat.')), node('code', state.pairing.code, 'pair-code'))
      if (url) contents.push(link('Open bot in Telegram', url))
      contents.push(action('Cancel pairing', async () => drawTelegram(await api('telegram-pair', 'DELETE'), holders), telegram))
      window.setTimeout(async () => {
        if (generation !== telegramGeneration || !telegram.panel.isConnected) return
        try { drawTelegram(await api('telegram-status'), holders) } catch (error) { telegram.status.textContent = t(error.message) }
      }, 2500)
    }
    if (!state.bot_set && holders.length) {
      const computers = node('select')
      fill(computers, holders.map(({ id, name, bot_username }) => [id, name + (bot_username ? ' · @' + bot_username : '')]), state.via?.machine)
      contents.push(field(t('Use a bot on a linked computer'), computers), action('Connect through this computer', async () => {
        await api('telegram-holder', 'PUT', { machine: computers.value })
        drawTelegram(await api('telegram-status'), holders)
      }, telegram))
    }
    telegram.content.replaceChildren(...contents)
  }
  Promise.all([api('telegram-status'), api('telegram-holders').catch(() => null)])
    .then(([state, data]) => drawTelegram(state, (data?.computers || []).filter((item) => item.holder)))
    .catch((error) => { telegram.status.textContent = t(error.message) })
  return [phone.panel, telegram.panel]
}
