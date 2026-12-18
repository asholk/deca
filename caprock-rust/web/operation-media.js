import { t } from './i18n.js'

const extensions = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|mp4|mov|m4v|webm)$/i
const inline = /^data:(image\/(?:png|jpeg|gif|webp|avif|bmp)|audio\/(?:mpeg|wav|ogg)|video\/(?:mp4|webm));base64,[a-z0-9+/=\r\n]+$/i

function localMediaPath(value) {
  if (typeof value !== 'string' || value.length > 4096) return ''
  const path = value.trim().replaceAll('\\', '/')
  if (!extensions.test(path) || /^(?:[a-z]{2,}:|\/\/)|[\0\r\n*?<>|]/i.test(path) ||
      path.split('/').includes('..')) return ''
  return path
}

export function replyMediaPaths(text) {
  const paths = new Set()
  const prose = text.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, '')
  const add = value => {
    const path = localMediaPath(value)
    if (path && paths.size < 12) paths.add(path)
  }
  for (const match of prose.matchAll(/:codex-file-citation\{[^\r\n}]+\}/g)) {
    if (/\bpurpose="output"/.test(match[0])) add(/\bpath="([^"]+)"/.exec(match[0])?.[1])
  }
  for (const match of prose.matchAll(/!?(?:\[[^\]\n]*\])\((?:<([^<>\r\n]+)>|([^\s)]+))\)/g)) {
    try { add(decodeURIComponent(match[1] || match[2]).replace(/^\/([a-z]:\/)/i, '$1')) }
    catch { /* Leave an invalid link as text. */ }
  }
  for (const match of prose.matchAll(/`([^`\r\n]+)`/g)) {
    if (/[\\/]/.test(match[1])) add(match[1])
  }
  return [...paths]
}

export function sentMediaPaths(call) {
  const input = call.payload?.tool_input || {}
  const name = call.tool || call.payload?.tool_name || ''
  if (/(?:^|[_.])send_telegram_file$/.test(name)) {
    return [localMediaPath(input.path)].filter(Boolean)
  }
  const script = input.command || input.cmd || input.code || input.script
  if (typeof script !== 'string' || script.length > 64000) return []
  const paths = new Set()
  for (const match of script.matchAll(/\bdeca\.py\s+send-file\s+[0-9a-f-]{36}\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'\\;]+))/gi)) {
    let value = match[1] || match[2] || match[3]
    if (/^\$\w+$/.test(value)) {
      const literals = [...script.slice(0, match.index).matchAll(/\$(\w+)\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')/g)]
      const literal = literals.findLast(item => '$' + item[1] === value)
      value = literal?.[2] || literal?.[3]
    }
    const path = localMediaPath(value)
    if (path && paths.size < 12) paths.add(path)
  }
  return [...paths]
}

// Interpret explicit file arguments only. Never run a command or follow a network URL.
export function mediaPaths(call) {
  const input = call.payload?.tool_input || {}
  const name = call.tool || call.payload?.tool_name || ''
  const paths = new Set()
  const add = path => {
    const file = localMediaPath(path)
    if (file && paths.size < 8) paths.add(file)
  }
  if (/read|view|inspect|image|video|screenshot|render|preview|write|export|open|capture|display|save|generate/i.test(name)) {
    for (const key of ['path', 'file_path', 'filePath', 'image_path', 'video_path', 'output_path', 'filename', 'file', 'source']) add(input[key])
    for (const key of ['paths', 'referenced_image_paths', 'images']) {
      if (Array.isArray(input[key])) input[key].forEach(add)
    }
  }
  const cmd = input.command || input.cmd || input.code || input.script
  if (typeof cmd === 'string' && cmd.length <= 64000) {
    const read = /^\s*(?:cat|type|Get-Content|ffprobe|magick\s+identify)\s+(?:-LiteralPath\s+|-Path\s+)?(?:"([^"]+)"|'([^']+)'|([^\s|;]+))\s*$/i.exec(cmd)
    if (read) add(read[1] || read[2] || read[3])
    // Codex can wrap a typed image call inside an exec operation.
    for (const match of cmd.matchAll(/\b(?:view_image|view_video|screenshot)\s*\(\s*\{\s*["']?path["']?\s*:\s*(["'])([^'"\r\n]+)\1/gi)) {
      add(match[2].replaceAll('\\\\', '\\'))
    }
  }
  return [...paths]
}

export function embeddedMedia(output) {
  if (typeof output === 'string' && inline.test(output)) return output
  const parts = Array.isArray(output) ? output : Array.isArray(output?.content) ? output.content : [output]
  for (const part of parts) {
    const data = part?.source || part
    const uri = part?.image_url?.url || part?.image_url || part?.url
    if (typeof uri === 'string' && inline.test(uri)) return uri
    const mime = data?.mimeType || data?.media_type || data?.mime_type
    if (typeof data?.data === 'string' && mime) {
      const src = 'data:' + mime + ';base64,' + data.data
      if (inline.test(src)) return src
    }
  }
}

function zoom(image) {
  const dialog = document.createElement('dialog')
  dialog.className = 'media-zoom'
  dialog.setAttribute('aria-label', image.alt)
  const close = document.createElement('button')
  close.textContent = '\u00d7'
  close.setAttribute('aria-label', t('Close dialog'))
  close.onclick = () => dialog.close()
  const large = image.cloneNode()
  large.loading = 'eager'
  large.onclick = () => large.classList.toggle('original-size')
  dialog.onclick = event => { if (event.target === dialog) dialog.close() }
  dialog.onclose = () => dialog.remove()
  dialog.append(large, close)
  document.body.append(dialog)
  const origin = image.getBoundingClientRect()
  document.dispatchEvent(new CustomEvent('deca-media-preview', {detail:dialog}))
  if (origin.width && large.complete && dialog.offsetWidth) {
    dialog.style.setProperty('--origin-x', (origin.left + origin.width / 2 - innerWidth / 2) + 'px')
    dialog.style.setProperty('--origin-y', (origin.top + origin.height / 2 - innerHeight / 2) + 'px')
    dialog.style.setProperty('--origin-scale', String(Math.min(1, origin.width / dialog.offsetWidth, origin.height / dialog.offsetHeight)))
  }
}

const lazy = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    lazy.unobserve(entry.target)
    entry.target.startPreview?.()
  }
}, { rootMargin: '240px' })

window.customElements.define('deca-media', class extends window.HTMLElement {
  connectedCallback() {
    if (this.failedPreview) return queueMicrotask(this.failedPreview)
    if (!this.startPreview) return
    if (lazy) lazy.observe(this)
    else this.startPreview()
  }
  disconnectedCallback() {
    lazy?.unobserve(this)
    for (const player of this.querySelectorAll('video, audio')) {
      if (!player.paused) player.pause()
    }
  }
})

export function followingHistory(area) {
  return area.scrollHeight - area.scrollTop - area.clientHeight < 60 &&
    ![...area.querySelectorAll('video, audio')].some(player => !player.paused && !player.ended)
}

// Keep the source name and URL intact. Only the displayed caption is typeset.
export function mediaTitle(filename) {
  const name = filename.replace(extensions, '').replace(/_+|(?<=\p{L})-(?=\p{L})/gu, ' ')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/\s+/g, ' ').trim()
  return name ? name.replace(/^\p{Ll}/u, letter => letter.toUpperCase()) : filename
}

function mediaCaption(label, filename, path, media, kind, src) {
  const title = document.createElement('span')
  title.className = 'media-title'
  const type = kind === 'img' ? 'Image' : kind === 'video' ? 'Video' : 'Audio'
  title.textContent = path ? mediaTitle(filename) : t(type)
  const format = document.createElement('span')
  format.className = 'media-format'
  format.textContent = (filename.match(extensions)?.[1] || /^data:\w+\/(\w+)/i.exec(src)?.[1] || '').toUpperCase()
  const info = document.createElement('span')
  info.className = 'media-info'
  const width = media.naturalWidth || media.videoWidth
  const height = media.naturalHeight || media.videoHeight
  const parts = []
  if (width && height) parts.push(width + ' × ' + height)
  if (Number.isFinite(media.duration) && media.duration > 0) {
    const seconds = Math.round(media.duration)
    const pad = n => String(n).padStart(2, '0')
    const minutes = Math.floor(seconds / 60)
    parts.push((minutes >= 60 ? Math.floor(minutes / 60) + ':' + pad(minutes % 60) : minutes) + ':' + pad(seconds % 60))
  }
  info.textContent = parts.join('  ·  ')
  label.replaceChildren(format, title, info)
}

// Leave unavailable references as their original text.
export function linkMedia(wrapper) {
  const path = wrapper.dataset.file
  const row = wrapper.closest('.message')
  if (!path || !row || !wrapper.querySelector('figure:not([hidden])')) return
  for (const ref of row.querySelectorAll('.prose [data-media-ref]')) {
    if (replyMediaPaths('[file](' + ref.dataset.mediaRef + ')')[0] !== path) continue
    const link = document.createElement('button')
    link.type = 'button'
    link.className = 'media-link'
    link.title = path
    link.textContent = !ref.dataset.caption || ref.dataset.caption.includes('/') || ref.dataset.caption.includes('\\')
      ? mediaTitle(path.split('/').pop()) : mediaTitle(ref.dataset.caption)
    link.onclick = () => {
      wrapper.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      wrapper.querySelector('button, video, audio')?.focus({ preventScroll: true })
    }
    ref.replaceWith(link)
  }
}

function fileActions(session, path, send) {
  const bar = document.createElement('span')
  bar.className = 'file-actions'
  const note = document.createElement('span')
  note.setAttribute('role', 'status')
  const actions = [
    ['copy', 'Copy file', '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10h2"/>'],
    ['folder', 'Show in Explorer', '<path d="M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v1M3 19l3-8h16l-3 8z"/>'],
    ['app', 'Open with default app', '<path d="M13 4h7v7m0-7L10 14M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>'],
  ]
  for (const [mode, title, icon] of actions) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.mode = mode
    button.title = t(title)
    button.setAttribute('aria-label', button.title)
    const draw = shape => { button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24">' + shape + '</svg>' }
    draw(icon)
    button.onclick = async () => {
      button.disabled = true
      note.textContent = ''
      try {
        await send('local', 'sessions/' + encodeURIComponent(session) + '/media-action', 'POST', { mode, path })
        draw('<path d="M5 12l5 5L20 6"/>')
      } catch {
        note.textContent = t('File action failed')
      }
      setTimeout(() => { draw(icon); button.disabled = false }, 1100)
    }
    bar.append(button)
  }
  bar.append(note)
  return bar
}

// Look only inside the same session workspace. Orbit explicitly publishes each copy.
export async function publishedMediaPath(path) {
  if (!/^(?:[a-z]:\/|\/[^/])/i.test(path) || !localMediaPath(path)) return ''
  const key = path[1] === ':' ? path.replace(/[A-Z]/g, c => c.toLowerCase()) : path
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  const id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  return 'DECA-previews/' + id + '/' + path.split('/').pop()
}

export function mediaFigure(path, session, loadResult, onMissing, send, allowPublishedCopy = false) {
  const wrapper = document.createElement('deca-media')
  const figure = document.createElement('figure')
  wrapper.append(figure)
  const label = document.createElement('figcaption')
  const filename = path?.split('/').pop() || t('Media preview')
  label.textContent = filename
  label.title = path || filename
  const slot = document.createElement('div')
  slot.className = 'media-slot'
  figure.append(slot, label)
  figure.hidden = true
  function unavailable() {
    wrapper.failedPreview = () => {
      if (!wrapper.isConnected) return
      delete wrapper.failedPreview
      wrapper.remove()
      onMissing?.()
    }
    wrapper.failedPreview()
  }
  function display(src, kind, fallback, file = path) {
    const media = document.createElement(kind)
    media.setAttribute('aria-label', filename)
    if (kind === 'img') {
      media.alt = filename
      media.decoding = 'async'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'media-image'
      button.onclick = () => zoom(media)
      button.append(media)
      slot.replaceChildren(button)
    } else {
      media.controls = true
      media.preload = 'metadata'
      media.playsInline = true
      slot.replaceChildren(media)
    }
    const ready = () => {
      const area = wrapper.closest('.history')
      const follow = area && followingHistory(area)
      mediaCaption(label, filename, path, media, kind, src)
      if (path && send && src.startsWith('/preview/')) label.append(fileActions(session, file, send))
      if (file !== path) {
        const info = label.querySelector('.media-info')
        info.textContent = [t('Local copy'), info.textContent].filter(Boolean).join(' · ')
      }
      figure.hidden = false
      linkMedia(wrapper)
      if (follow) area.scrollTop = area.scrollHeight
    }
    if (kind === 'img') media.onload = ready
    else media.onloadedmetadata = ready
    media.onerror = () => {
      media.onerror = null
      figure.hidden = true
      void fallback()
    }
    media.src = src
  }
  async function recorded() {
    try {
      const src = embeddedMedia((await loadResult?.())?.output)
      if (!src) return unavailable()
      const kind = src.startsWith('data:image') ? 'img' : src.startsWith('data:audio') ? 'audio' : 'video'
      display(src, kind, unavailable)
    } catch { unavailable() }
  }
  function start() {
    if (!path) return void recorded()
    const url = file => '/preview/' + encodeURIComponent(session) + '?path=' + encodeURIComponent(file)
    const kind = /\.(mp4|mov|m4v|webm)$/i.test(path) ? 'video' : 'img'
    display(url(path), kind, async () => {
      if (allowPublishedCopy) {
        const local = await publishedMediaPath(path).catch(() => '')
        if (local) return display(url(local), kind, unavailable, local)
      }
      return recorded()
    })
  }
  wrapper.startPreview = () => {
    delete wrapper.startPreview
    start()
  }
  return wrapper
}
