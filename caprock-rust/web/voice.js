import { t } from './i18n.js'

// Only Russian and English letters participate in the scramble.
const alphabet = Array.from({ length: 64 }, (_, i) => String.fromCodePoint(0x410 + i))
const pool = alphabet.concat(Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz\u0401\u0451'))
const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const framesByElement = new WeakMap()
let duckSequence = 0

export function revealText(element, value, immediate = false) {
  const prior = framesByElement.get(element)
  if (prior !== undefined) cancelAnimationFrame(prior)
  const input = element.tagName === 'TEXTAREA'
  function paint(frame) {
    if (input) {
      element.value = frame
      element.scrollTop = Number.MAX_SAFE_INTEGER
    } else element.textContent = frame
  }
  if (!value || immediate || document.documentElement.dataset.motion === 'off' ||
      !element.parentElement?.getClientRects().length) return paint(value)

  // Keep stable text in place while the recognizer revises its hypothesis.
  const previous = input ? element.value : element.textContent
  let start = 0
  while (start < value.length && value[start] === previous[start]) start++
  if (start === value.length) return paint(value)
  const parts = characters.segment(value)
  start = parts.containing(start).index
  let end = value.length
  let oldEnd = previous.length
  while (end > start && oldEnd > start && value[end - 1] === previous[oldEnd - 1]) {
    end--
    oldEnd--
  }
  if (end < value.length) {
    const part = parts.containing(end)
    if (part.index !== end) end = part.index + part.segment.length
  }
  const prefix = value.slice(0, start)
  const suffix = value.slice(end)
  const letters = Array.from(characters.segment(value.slice(start, end)), part => part.segment)
  const started = performance.now()
  let lastCount = -1
  let settled = ''
  function draw() {
    const elapsed = performance.now() - started
    const progress = elapsed / 500
    if (progress >= 1 || document.documentElement.dataset.motion === 'off') return paint(value)
    const count = Math.floor(progress * letters.length)
    if (count > lastCount) {
      settled += letters.slice(Math.max(0, lastCount), count).join('')
      lastCount = count
    }
    const cursor = letters.slice(count, count + 4).map(char =>
      /\s/u.test(char) ? char : pool[Math.floor(Math.random() * pool.length)])
    paint(prefix + settled + cursor.join('') + suffix)
    framesByElement.set(element, requestAnimationFrame(draw))
  }
  draw()
}

function openRecorder(form, panel, controls) {
  const [text, voice, send, stop, ...extras] = controls
  const field = text.getBoundingClientRect()
  const height = form.offsetHeight
  const micIcon = form.querySelector('.voice-mic svg').cloneNode(true)
  panel.insertBefore(text, panel.querySelector('audio'))
  form.append(panel)
  if (!form.animate || document.documentElement.dataset.motion === 'off') return
  const destination = text.getBoundingClientRect()
  const timing = { duration: 260, easing: 'cubic-bezier(.22,.75,.22,1)', fill: 'backwards' }
  if (height < form.offsetHeight) {
    panel.animate([{ clipPath: 'inset(' + (form.offsetHeight - height) + 'px 0 0)' },
      { clipPath: 'inset(0px 0 0)' }], timing)
  }
  const expand = form.animate([{ height: height + 'px' }, { height: form.offsetHeight + 'px' }], timing)
  text.animate([
    { translate: '0px ' + (field.bottom - destination.bottom) + 'px', opacity: .65 },
    { translate: '0px 0px', opacity: 1 },
  ], timing)

  // Fold each glyph at its own center. Keep the two hit targets stationary.
  const fold = { ...timing, duration: 130 }
  voice.append(micIcon)
  const outgoing = micIcon.animate([{ transform: 'rotateY(0)' }, { transform: 'rotateY(90deg)' }], fold)
  outgoing.onfinish = outgoing.oncancel = () => micIcon.remove()
  voice.firstElementChild.animate([{ transform: 'rotateY(-90deg)' }, { transform: 'rotateY(0)' }],
    { ...fold, delay: 130 })
  send.firstElementChild.animate([
    { transform: 'rotate(0) scaleY(1)' },
    { transform: 'rotate(-18deg) scaleY(.42)' },
    { transform: 'rotate(0) scaleY(1)' },
  ], timing)
  stop.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, delay: 90, duration: 150 })
  extras.forEach((el, i) => el.animate([
    { translate: '0px 10px', opacity: 0 }, { translate: '0px 0px', opacity: 1 },
  ], { ...timing, duration: 160, delay: 30 + 25 * i }))
  return expand
}

// Capture ends immediately. Only the inert surface remains during the fold.
function foldRecorder(form, panel, height) {
  const field = form.querySelector(':scope > textarea')
  const mic = form.querySelector('.voice-mic')
  const send = form.querySelector('.primary')
  panel.inert = true
  panel.classList.add('closing')
  const target = form.offsetHeight
  const timing = { duration: 260, easing: 'cubic-bezier(.22,.75,.22,1)', fill: 'both' }
  const collapse = form.animate([{ height: height + 'px' }, { height: target + 'px' }], timing)
  const clip = Math.max(0, height - target)
  panel.animate([
    { clipPath: 'inset(0px 0 0)', opacity: 1 },
    { clipPath: 'inset(' + clip + 'px 0 0)', opacity: 0 },
  ], { ...timing, duration: 220 })
  field.animate([{ opacity: 0, translate: '0 -8px' }, { opacity: 1, translate: '0 0' }],
    { ...timing, delay: 90, duration: 170, fill: 'backwards' })
  mic.animate([{ transform: 'rotateY(-90deg)' }, { transform: 'rotateY(0)' }],
    { ...timing, delay: 110, duration: 150, fill: 'backwards' })
  send.animate([{ opacity: 0, scale: '1 .5' }, { opacity: 1, scale: '1 1' }],
    { ...timing, duration: 170, delay: 70, fill: 'backwards' })
  panel.querySelector('.voice-send-audio').animate([{ transform: 'rotateY(0)' }, { transform: 'rotateY(90deg)' }],
    { ...timing, duration: 110 })
  const finish = () => {
    panel.remove()
    collapse.oncancel = collapse.onfinish = null
    collapse.cancel()
  }
  collapse.onfinish = collapse.oncancel = finish
  panel.finishFold = finish
}

let current
export function cancelVoice() { current?.cancel() }

function element(tag, label) {
  const item = document.createElement(tag)
  if (label) item.textContent = t(label)
  if (tag === 'button') item.type = 'button'
  return item
}

function action(name, label, drawing) {
  const button = element('button')
  button.className = 'icon voice-' + name
  button.title = t(label)
  button.setAttribute('aria-label', button.title)
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24">' + drawing + '</svg>'
  return button
}

function playback(chunks, count) {
  const bytes = count * 2
  const head = new DataView(new ArrayBuffer(44))
  for (const [pos, chars] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']]) {
    for (let i = 0; i < chars.length; i++) head.setUint8(pos + i, chars.charCodeAt(i))
  }
  for (const [pos, value] of [[4, 36 + bytes], [16, 16], [20, 65537], [24, 16000], [28, 32000], [32, 1048578], [40, bytes]]) {
    head.setUint32(pos, value, true)
  }
  return URL.createObjectURL(new Blob([head, ...chunks], { type: 'audio/wav' }))
}

// Every interim hypothesis replaces only the current recording segment.
export function insertSpeech(base, start, end, speech) {
  const words = speech.trim()
  if (!words) return { value: base, cursor: start }
  const left = base.slice(0, start)
  const right = base.slice(end)
  const before = left && !/[\s([{«“]$/u.test(left) && !/^[,.;:!?)\]}»”]/u.test(words) ? ' ' : ''
  const after = right && !/^[\s,.;:!?)\]}»”]/u.test(right) && !/[(\[{«“]$/u.test(words) ? ' ' : ''
  const prefix = left + before + words
  return { value: prefix + after + right, cursor: prefix.length }
}

export function voiceButton(form, target, send, formatAudio = (_, text) => text) {
  const field = form.querySelector(':scope > textarea')
  const mic = element('button')
  mic.className = 'icon voice-mic'
  mic.title = t('Dictate a message')
  mic.setAttribute('aria-label', mic.title)
  mic.innerHTML = '<svg aria-hidden="true"><use href="#icon-mic"/></svg>'
  form.append(mic)
  mic.onclick = () => {
    if (current?.form === form) return current.stop()
    if (current || form.querySelector('textarea').disabled || form.querySelector('.primary').disabled) return
    form.querySelector('.voice-panel.closing')?.finishFold()
    const to = target()
    if (!to) return
    const text = field
    const slot = document.createComment('composer input')
    text.before(slot)
    const placeholder = text.placeholder
    let base = text.value, start = text.selectionStart, end = text.selectionEnd
    const panel = element('section')
    panel.className = 'voice-panel'
    const status = element('strong', 'Preparing speech recognition…')
    status.setAttribute('role', 'status')
    const clock = element('time', '0:00')
    const cancel = action('cancel', 'Return to text', '<path stroke-width="2.8" d="M6 6l12 12M6 18 18 6"/>')
    const stop = action('stop', 'Pause recording', '<path fill="currentColor" stroke="none" d="M5 5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zm9 0a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1z"/>')
    const resume = action('resume', 'Add recording', '<use href="#icon-mic" x="-1" y="1" width="19" height="22"/><path d="M18.5 3v7M15 6.5h7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>')
    resume.hidden = true
    text.placeholder = t('Your words will appear here')
    text.readOnly = true
    text.rows = 1
    const audio = element('audio')
    audio.hidden = true
    const player = element('span')
    player.className = 'voice-player'
    player.hidden = true
    const play = action('play', 'Play recording', '<path fill="currentColor" stroke="none" d="M7 4v16l13-8z"/>')
    const playIcon = play.innerHTML
    const seek = element('input')
    seek.type = 'range'
    seek.min = seek.value = '0'
    seek.step = '0.01'
    seek.setAttribute('aria-label', t('Playback position'))
    seek.oninput = () => { audio.currentTime = Number(seek.value) }
    audio.ontimeupdate = () => { seek.value = String(audio.currentTime) }
    audio.onplay = audio.onpause = () => {
      play.innerHTML = audio.paused ? playIcon : stop.innerHTML
      play.title = t(audio.paused ? 'Play recording' : 'Pause playback')
      play.setAttribute('aria-label', play.title)
    }
    play.onclick = () => {
      if (audio.paused) void audio.play().catch(() => {})
      else audio.pause()
    }
    const speaker = action('volume', 'Playback volume', '<path fill="currentColor" stroke="none" d="M3 9h4l6-5v16l-6-5H3z"/><path d="M16 9q3 3 0 6m3-9q6 6 0 12" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2"/>')
    const volume = element('input')
    volume.className = 'playback-volume'
    volume.type = 'range'
    volume.min = '0'
    volume.max = '100'
    volume.value = '100'
    try { volume.value = localStorage.getItem('deca.preview.volume') ?? '100' } catch {}
    volume.setAttribute('aria-label', t('Playback volume'))
    const setVolume = () => {
      audio.volume = volume.valueAsNumber / 100
      volume.setAttribute('aria-valuetext', volume.value + '%')
      speaker.title = volume.title = t('Playback volume') + ' ' + volume.value + '%'
      speaker.classList.toggle('muted', !audio.volume)
    }
    setVolume()
    volume.oninput = () => {
      setVolume()
      try { localStorage.setItem('deca.preview.volume', volume.value) } catch {}
    }
    speaker.setAttribute('aria-pressed', 'false')
    speaker.onclick = () => {
      const open = player.classList.toggle('adjust-volume')
      speaker.setAttribute('aria-pressed', String(open))
      if (open) volume.focus({ preventScroll: true })
    }
    player.append(play, seek, speaker, volume)
    const asText = action('send-text', 'Send text', '<use href="#icon-send"/>')
    const asVoice = action('send-audio', 'Send voice', '<use href="#icon-send-voice"/>')
    const local = to.machine === 'local'
    if (!local) asVoice.title = t('Voice messages require a local session.')
    const actions = element('div')
    actions.append(stop, resume, player, asVoice, asText)
    panel.append(status, clock, cancel, audio, actions)
    const expansion = openRecorder(form, panel, [text, asVoice, asText, stop, status, clock, cancel])
    text.focus({ preventScroll: true })
    asText.title += ' (Enter)'
    if (local) asVoice.title += ' (Ctrl+Enter)'
    stop.title += ' (Esc)'
    cancel.title += ' (Esc)'
    asVoice.disabled = asText.disabled = stop.disabled = true
    // Keep the draft and controls in place through both asynchronous steps.
    function showProgress(stage) {
      expansion?.cancel()
      audio.pause()
      panel.dataset.progress = stage
      status.className = ''
      status.textContent = t(stage === 'transcribing' ? 'Transcribing…' : 'Sending…')
      if (pendingSend || stage === 'sending') {
        mic.disabled = cancel.disabled = true
        text.focus({ preventScroll: true })
      }
    }
    let pendingSend = null
    let reviewing = false
    let worker, context, stream, capture, url, timer, watchdog, frames = 0, finishing = false
    const samples = []
    let latest = ''
    function transcript(value, final) {
      if (!final && latest === value) return
      latest = value
      const merged = insertSpeech(base, start, end, value)
      revealText(text, merged.value, final || finishing)
      if (final || finishing) {
        text.setSelectionRange(merged.cursor, merged.cursor)
        // Persist only recognized text. Animation frames never enter the draft.
        text.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
    function shortcut(event) {
      if (!alive() || event.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.metaKey ||
          !['Enter', 'Escape'].includes(event.key) || !form.contains(event.target)) return
      if (event.key === 'Enter' && event.target.closest('button, audio') && !event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat || cancel.disabled) return
      if (event.key === 'Escape') {
        if (!finishing && capture) stopCapture()
        else close(true)
      } else if (reviewing || !finishing) {
        if (event.ctrlKey && !local) return
        if (!reviewing) {
          if (!capture) return
          pendingSend = event.ctrlKey ? 'audio' : 'text'
          stopCapture()
        } else void deliver(event.ctrlKey)
      }
    }
    const updateSend = () => { if (reviewing && !text.readOnly) asText.disabled = !text.value.trim() }
    text.addEventListener('input', updateSend)
    form.addEventListener('keydown', shortcut, true)
    const alive = () => current?.form === form && current?.cancel === close
    let duckId = 0, cancelDuck
    function quietPlayback() {
      if (!window.__CAPROCK_NATIVE__) return Promise.resolve(true)
      const id = duckId = ++duckSequence
      window.addEventListener('pagehide', restorePlayback, { once: true })
      return new Promise(resolve => {
        const finish = ok => {
          clearTimeout(timeout)
          window.removeEventListener('deca-duck', acknowledged)
          cancelDuck = null
          resolve(ok)
        }
        const acknowledged = e => {
          if (e.detail?.id === id) finish(e.detail.ok === true)
        }
        const timeout = setTimeout(() => finish(false), 5000)
        cancelDuck = () => finish(false)
        window.addEventListener('deca-duck', acknowledged)
        window.ipc.postMessage('voice-begin:' + id)
      })
    }
    function restorePlayback() {
      if (!duckId) return
      cancelDuck?.()
      duckId = 0
      window.removeEventListener('pagehide', restorePlayback)
      window.ipc?.postMessage('voice-end')
    }
    function release() {
      if (!reviewing) transcript(latest, true)
      clearTimeout(watchdog)
      if (capture) {
        capture.port.onmessage = null
        capture.disconnect()
        capture = null
      }
      stream?.getTracks().forEach(track => { track.onended = null; track.stop() })
      stream = null
      if (context && context.state !== 'closed') void context.close()
      context = null
      restorePlayback()
      delete panel.dataset.recording
      mic.removeAttribute('aria-pressed')
    }
    function close(animate = false) {
      if (!alive()) return
      const height = form.offsetHeight
      const folding = animate && height && form.animate && document.documentElement.dataset.motion !== 'off'
      current = undefined
      expansion?.cancel()
      form.removeEventListener('keydown', shortcut, true)
      text.removeEventListener('input', updateSend)
      const restoreFocus = form.contains(document.activeElement)
      clearInterval(timer)
      release()
      worker?.terminate()
      audio.pause()
      if (url) URL.revokeObjectURL(url)
      const selection = [text.selectionStart, text.selectionEnd, text.selectionDirection]
      text.readOnly = false
      text.placeholder = placeholder
      slot.replaceWith(text)
      text.setSelectionRange(...selection)
      if (folding) {
        for (const motion of panel.getAnimations({ subtree: true })) motion.cancel()
        foldRecorder(form, panel, height)
      } else panel.remove()
      if (restoreFocus) form.querySelector('textarea').focus({ preventScroll: true })
      for (const button of document.querySelectorAll('.voice-mic')) button.disabled = false
      mic.title = t('Dictate a message')
      mic.setAttribute('aria-label', mic.title)
    }
    function failed(reason) {
      if (!alive()) return
      release()
      worker?.terminate()
      pendingSend = null
      finishing = reviewing = true
      reviewControls()
      status.textContent = t(reason)
      status.className = 'error'
      cancel.title = t('Close')
      cancel.setAttribute('aria-label', cancel.title)
    }
    function stopCapture() {
      if (!alive() || !capture || finishing) return
      finishing = true
      transcript(latest, true)
      delete panel.dataset.recording
      showProgress('transcribing')
      if (!pendingSend) text.focus({ preventScroll: true })
      stop.disabled = asVoice.disabled = asText.disabled = true
      capture.port.postMessage('stop')
      watchdog = setTimeout(() => failed('Recognition timed out.'), 30000)
    }
    function ready() {
      release()
      worker.terminate()
      reviewing = true
      const choice = pendingSend
      pendingSend = null
      asVoice.disabled = !local || !frames
      asText.disabled = !text.value.trim()
      if (choice === 'audio' && !asVoice.disabled) return void deliver(true)
      if (choice === 'text' && !asText.disabled) return void deliver(false)
      status.textContent = t('Review before sending')
      reviewControls()
    }
    function reviewControls() {
      delete panel.dataset.progress
      mic.disabled = cancel.disabled = false
      stop.hidden = true
      resume.hidden = frames >= 9600000
      resume.disabled = false
      text.readOnly = false
      const { cursor } = insertSpeech(base, start, end, latest)
      text.setSelectionRange(cursor, cursor)
      if (form.contains(document.activeElement)) text.focus({ preventScroll: true })
      asText.disabled = !text.value.trim()
      if (frames) {
        if (!url) audio.src = url = playback(samples, frames)
        seek.max = String(frames / 16000)
        seek.value = String(audio.currentTime)
        player.hidden = false
        asVoice.disabled = !local
      }
    }
    resume.onclick = () => {
      if (!alive() || !reviewing || cancel.disabled || frames >= 9600000) return
      base = text.value
      start = text.selectionStart
      end = text.selectionEnd
      latest = ''
      reviewing = finishing = false
      audio.pause()
      audio.removeAttribute('src')
      player.hidden = true
      player.classList.remove('adjust-volume')
      speaker.setAttribute('aria-pressed', 'false')
      if (url) URL.revokeObjectURL(url)
      url = null
      status.className = ''
      status.textContent = t('Preparing speech recognition…')
      cancel.title = t('Return to text') + ' (Esc)'
      cancel.setAttribute('aria-label', t('Return to text'))
      resume.hidden = true
      stop.hidden = false
      stop.disabled = asVoice.disabled = asText.disabled = text.readOnly = true
      text.focus({ preventScroll: true })
      startSegment()
    }
    async function deliver(voice) {
      if (!alive() || !panel.isConnected || (voice ? asVoice : asText).disabled) return
      if (!reviewing) {
        if (finishing) return
        pendingSend = voice ? 'audio' : 'text'
        stopCapture()
        return
      }
      const now = target()
      if (!now || now.machine !== to.machine || now.id !== to.id) return close()
      showProgress('sending')
      resume.disabled = asText.disabled = asVoice.disabled = cancel.disabled = text.readOnly = true
      try {
        const transcript = text.value.trim()
        let payload
        if (voice) {
          const utf8 = new TextEncoder().encode(await formatAudio(to, transcript))
          const header = new DataView(new ArrayBuffer(4))
          header.setUint32(0, utf8.length, true)
          payload = new Blob([header, utf8, ...samples], { type: 'application/octet-stream' })
        }
        if (await send(to, transcript, payload, text.value)) return close()
        status.textContent = t('Message was not sent.')
      } catch { status.textContent = t('Message was not sent.') }
      if (alive()) { status.className = 'error'; reviewControls() }
    }
    asVoice.onclick = () => deliver(true)
    asText.onclick = () => deliver(false)
    current = { form, cancel: close, stop: stopCapture }
    cancel.onclick = () => close(true)
    stop.onclick = stopCapture
    for (const button of document.querySelectorAll('.voice-mic')) button.disabled = button !== mic
    timer = setInterval(() => {
      if (!panel.isConnected || form.hidden || !form.getClientRects().length || form.querySelector('textarea').disabled) close()
    }, 250)
    async function record() {
      try {
        status.textContent = t('Waiting for microphone…')
        const segment = worker
        const active = () => alive() && segment === worker && !reviewing
        const quiet = await quietPlayback()
        if (!active()) return
        if (!quiet) return failed('Could not lower playback volume. Recording was not started.')
        // Capture only. The recognizer does not need a physical playback device.
        context = new AudioContext({ sampleRate: 16000, sinkId: { type: 'none' } })
        await context.resume()
        if (!active()) return
        await context.audioWorklet.addModule('/assets/voice-capture.js')
        if (!active()) return
        const input = await navigator.mediaDevices.getUserMedia({ audio: {
          channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false
        } })
        if (!active()) return input.getTracks().forEach(track => track.stop())
        stream = input
        stream.getAudioTracks()[0].onended = stopCapture
        capture = new AudioWorkletNode(context, 'deca-capture', { numberOfInputs: 1, numberOfOutputs: 0 })
        capture.port.onmessage = ({ data }) => {
          if (!alive()) return
          if (data === 'end') {
            release()
            watchdog = setTimeout(() => failed('Recognition timed out.'), 30000)
            worker.postMessage('finish')
            return
          }
          if (frames >= 9600000) return
          samples.push(Int16Array.from(data, x => Math.round(Math.max(-1, Math.min(1, x)) * 32767)))
          frames += data.length
          if (!finishing && local) asVoice.disabled = false
          const elapsed = Math.floor(frames / 16000)
          clock.textContent = Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0')
          worker.postMessage(data, [data.buffer])
          if (frames >= 9600000) stopCapture()
        }
        context.createMediaStreamSource(stream).connect(capture)
        panel.dataset.recording = 'true'
        status.textContent = t('Listening')
        mic.title = t('Pause recording')
        mic.setAttribute('aria-label', mic.title)
        mic.setAttribute('aria-pressed', 'true')
        stop.disabled = false
      } catch { failed('Microphone unavailable. Check access in Windows.') }
    }
    function startSegment() {
      try {
        worker = new Worker('/assets/voice-worker.js')
        const segment = worker
        worker.onerror = () => { if (segment === worker && !reviewing) failed('Voice plugin unavailable.') }
        worker.onmessage = ({ data }) => {
          if (!alive() || segment !== worker || reviewing) return
          if (data.error) return failed('Voice plugin unavailable.')
          if (data.ready) {
            clearTimeout(watchdog)
            return void record()
          }
          transcript(data.text || '', data.final)
          if (!finishing) asText.disabled = !(data.text?.trim() || base.trim())
          if (data.final) ready()
        }
        watchdog = setTimeout(() => failed('Recognition timed out.'), 30000)
        worker.postMessage('load')
      } catch { failed('Voice plugin unavailable.') }
    }
    startSegment()
  }
}

export function voicePlayer(text) {
  const note = /^\[Voice note: [^\r\n]+[\\/]voice[\\/]([a-f0-9]{32})\.wav\]\r?\n?/.exec(text)
  if (!note) return null
  const player = element('audio')
  player.preload = 'none'
  player.controls = true
  player.src = '/voice/' + note[1]
  player.setAttribute('aria-label', t('Voice message'))
  return { player, transcript: text.slice(note[0].length) }
}
