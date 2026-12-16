import { t } from './i18n.js'

const protocol = 'caprock.term.v2'

function terminalTheme() {
  const styles = getComputedStyle(document.documentElement)
  const light = document.documentElement.dataset.theme === 'light'
  const read = key => styles.getPropertyValue('--' + key).trim()
  const palette = {
    black: '#212121', brightBlack: '#777777', white: '#cccccc', brightWhite: '#f5f5f5',
    selectionBackground: read('ink') + '45', cursorAccent: read('page'),
  }
  for (const [name, role] of Object.entries({ red: 'danger', green: 'ok', yellow: 'warn', blue: 'info', magenta: 'delegate', cyan: 'cyan' })) {
    const color = read(role)
    palette[name] = color
    palette['bright' + name[0].toUpperCase() + name.slice(1)] = '#' + color.slice(1).match(/../g)
      .map(hex => Math.round(.78 * parseInt(hex, 16) + (light ? 0 : .22 * 255)).toString(16).padStart(2, '0')).join('')
  }
  return {
    ...palette,
    background: styles.getPropertyValue('--terminal').trim(),
    foreground: styles.getPropertyValue('--text').trim(),
    cursor: styles.getPropertyValue('--highlight').trim(),
  }
}

export function openTerminal({ element, machine, session, token, status, fontSize }) {
  const display = new window.Terminal({
    fontSize,
    fontFamily: '"Cascadia Mono", Consolas, monospace',
    lineHeight: 1.18,
    allowTransparency: Boolean(document.documentElement.dataset.native),
    convertEol: false,
    allowProposedApi: false,
    scrollback: 10000,
    theme: terminalTheme(),
  })
  const fit = new window.FitAddon.FitAddon()
  display.loadAddon(fit)
  display.open(element)
  const client = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const url = new URL('/socket/' + encodeURIComponent(machine) + '/' + encodeURIComponent(session), location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('client', client)
  const protocols = token ? [protocol, 'caprock.device.' + token] : [protocol]
  let socket
  let retry
  let stopped = false
  let paused = false
  let ready = false
  let heard = 0
  let tries = 0
  let sequence = 0
  let position = null
  let snapshot = null
  const unacked = new Map()
  const encoder = new TextEncoder()

  function send(control) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(control))
  }

  function resize(focus = false) {
    if (paused || document.hidden || !element.clientWidth || !element.clientHeight) return
    fit.fit()
    if (ready) send({ resize: { cols: display.cols, rows: display.rows }, focus })
  }

  function ack(sequence) {
    for (const id of unacked.keys()) if (id <= sequence) unacked.delete(id)
  }

  function connect() {
    if (stopped) return
    if (position === null) url.searchParams.delete('since')
    else url.searchParams.set('since', String(position))
    const current = new WebSocket(url, protocols)
    socket = current
    ready = false
    snapshot = null
    heard = Date.now()
    current.binaryType = 'arraybuffer'
    status(tries ? 'Reconnecting terminal…' : 'Connecting terminal…')
    current.onmessage = ({ data }) => {
      if (socket !== current) return
      heard = Date.now()
      if (typeof data === 'string') {
        let frame
        try { frame = JSON.parse(data) } catch { return }
        if (frame.hello) {
          if (frame.hello.reset) snapshot = frame.hello.offset
          else position = frame.hello.offset
          ack(frame.hello.ack)
          for (const pending of unacked.values()) current.send(pending)
          ready = true
          tries = 0
          resize(true)
          status('Terminal connected')
        } else if (frame.ack !== undefined) ack(frame.ack)
        else if (frame.ping !== undefined) send({ pong: frame.ping })
        else if (frame.reset) snapshot = frame.reset.offset
        else if (frame.exit?.restart) position = null
        else if (frame.exit) {
          stopped = true
          status(t('Session ended · exit {code}', { code: frame.exit.code }))
        }
        return
      }
      if (data.byteLength < 8) return
      const start = Number(new DataView(data).getBigUint64(0))
      const bytes = new Uint8Array(data, 8)
      if (snapshot !== null) {
        display.reset()
        display.write(bytes)
        position = snapshot
        snapshot = null
      } else {
        const skip = Math.max(0, (position ?? start) - start)
        if (start > (position ?? start)) {
          current.close()
          return
        }
        if (skip < bytes.length) {
          display.write(bytes.subarray(skip))
          position = start + bytes.length
        }
      }
    }
    current.onclose = (event) => {
      if (socket !== current || stopped) return
      ready = false
      if (event.code === 1008 || tries >= 3) {
        status(event.reason || 'The terminal connection closed.', true)
        return
      }
      status('Reconnecting terminal…')
      retry = setTimeout(connect, Math.min(4000, 400 * (2 ** tries++)))
    }
  }

  const data = display.onData((text) => {
    if (paused || document.hidden) return
    if (!ready || socket?.readyState !== WebSocket.OPEN) {
      status('Wait for a live terminal before typing.')
      return
    }
    if ([...unacked.values()].reduce((size, frame) => size + frame.byteLength, 0) > 65536) {
      status('Waiting for the daemon to acknowledge terminal input.')
      return
    }
    const characters = encoder.encode(text)
    const frame = new Uint8Array(4 + characters.length)
    new DataView(frame.buffer).setUint32(0, ++sequence)
    frame.set(characters, 4)
    unacked.set(sequence, frame)
    socket.send(frame)
  })
  const observer = new ResizeObserver(() => resize())
  observer.observe(element)
  const visibility = () => {
    if (document.hidden) send({ blur: true })
    else resize(true)
  }
  document.addEventListener('visibilitychange', visibility)
  const focus = () => resize(true)
  element.addEventListener('focusin', focus)
  const ping = setInterval(() => {
    if (stopped || !socket || socket.readyState >= WebSocket.CLOSING) return
    if (Date.now() - heard > 25000) socket.close()
    else send({ ping: Date.now() })
  }, 8000)
  connect()

  return {
    resize,
    pause() { paused = true; display.blur(); send({ blur: true }) },
    resume() { paused = false; resize(true); display.focus() },
    setSize(size) { display.options.fontSize = size; resize() },
    updateTheme() { display.options.theme = terminalTheme() },
    dispose() {
      stopped = true
      clearInterval(ping)
      clearTimeout(retry)
      observer.disconnect()
      document.removeEventListener('visibilitychange', visibility)
      element.removeEventListener('focusin', focus)
      socket?.close()
      data.dispose()
      display.dispose()
    },
  }
}
