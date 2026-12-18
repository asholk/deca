import hljs from './highlight.js'
import { t } from './i18n.js'

const el = (tag, text) => {
  const element = document.createElement(tag)
  if (text !== undefined) element.textContent = text
  return element
}

function safeLink(value) {
  try {
    const url = new URL(value)
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : ''
  } catch { return '' }
}

export function htmlPath(raw) {
  let path = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw
  if (/^file:\/\/\//i.test(path)) {
    try {
      const url = new URL(path)
      if (url.host || url.search || url.hash) return ''
      path = decodeURIComponent(url.pathname.slice(1))
    } catch { return '' }
  }
  path = path.replaceAll('\\', '/')
  if (!/^[a-z]:\/[^<>:"|?*\x00-\x1f]+\.html?$/i.test(path) ||
      path.slice(3).split('/').some(part => !part || part === '.' || part === '..')) return ''
  return path
}

function htmlLink(target, path, title) {
  const link = el('a', title || path.split('/').pop())
  link.href = '#html-preview'
  link.dataset.htmlPath = path
  link.title = path
  target.append(link)
}

function plain(target, text) {
  if (!window.__CAPROCK_NATIVE__) return target.append(text)
  let end = 0
  for (const match of text.matchAll(/(?:^|[\s("'<>])((?:file:\/\/\/)?[A-Za-z]:[\\/][^\n<>"|?*]*?\.html?)(?=$|[\s),.;:'"<>!?])/gi)) {
    const path = htmlPath(match[1])
    if (!path) continue
    const start = match.index + match[0].length - match[1].length
    target.append(text.slice(end, start))
    htmlLink(target, path, match[1])
    end = start + match[1].length
  }
  target.append(text.slice(end))
}

function inline(target, text) {
  const tokens = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|!?\[([^\]\n]*)\]\((<[^<>\r\n]+>|(?:file:\/\/\/)?[a-zA-Z]:[\\/](?:[^()\n]|\([^()\n]*\))*?\.html?|[^\s)]+)\)/gi
  let end = 0
  for (const match of text.matchAll(tokens)) {
    plain(target, text.slice(end, match.index))
    const [value, code, strong, emphasis, title, rawURL] = match
    if (code) target.append(el('code', code.slice(1, -1)))
    else if (strong) target.append(el('strong', strong.slice(2, -2)))
    else if (emphasis) target.append(el('em', emphasis.slice(1, -1)))
    else {
      const path = window.__CAPROCK_NATIVE__ && htmlPath(rawURL)
      const url = safeLink(rawURL)
      if (path) htmlLink(target, path, title)
      else if (url) {
        const a = el('a', title)
        a.href = url
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        if (value.startsWith('!')) target.append('!')
        target.append(a)
      } else if (/\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico|mp4|mov|m4v|webm)>?$/i.test(rawURL)) {
        const ref = el('span', value)
        ref.dataset.mediaRef = rawURL
        ref.dataset.caption = title
        target.append(ref)
      } else target.append(value)
    }
    end = match.index + value.length
  }
  plain(target, text.slice(end))
  return target
}

export function codeBlock(text, language = '', caption = language) {
  language = language.toLowerCase()
  const figure = el('figure')
  figure.className = 'code-block'
  if (language) figure.dataset.language = language
  const bar = el('figcaption')
  bar.append(el('span', caption || t('Operation result')))
  const copy = el('button', t('Copy'))
  copy.type = 'button'
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(text); copy.textContent = t('Copied.') }
    catch { /* The output remains selectable. */ }
  }
  bar.append(copy)
  const pre = el('pre')
  const code = el('code')
  if (language === 'diff') {
    appendDiff(code, text)
  } else if (language === 'log' && text.length <= 150000) {
    for (const line of text.split('\n')) {
      const part = el('span', line || ' ')
      if (/\b(error|fatal|failed)\b/i.test(line)) part.dataset.tone = 'error'
      else if (/\b(warn(?:ing)?|retry)\b/i.test(line)) part.dataset.tone = 'warning'
      else if (/\b(pass(?:ed)?|success)\b/i.test(line)) part.dataset.tone = 'success'
      code.append(part, '\n')
    }
  } else if (language && hljs.getLanguage(language) && text.length <= 100000 && text.split('\n').every(line => line.length < 8000)) {
    // Only the escaped token markup emitted by the bundled grammars enters the DOM.
    code.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value
  } else code.textContent = text
  pre.append(code)
  figure.append(bar, pre)
  return figure
}

function appendDiff(code, text) {
  if (text.length > 300000) { code.textContent = text; return }
  let before, after
  const lines = text.split('\n')
  for (const [index, line] of lines.entries()) {
    const part = el('span', line)
    const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
    if (range) { before = Number(range[1]); after = Number(range[2]) }
    const header = /^(?:diff --git |index |\*\*\* |@@)/.test(line) ||
      (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) ||
      (line.startsWith('+++ ') && lines[index - 1]?.startsWith('--- '))
    if (header) {
      if (!range) before = after = undefined
      part.dataset.tone = 'info'
    } else {
      if (line.startsWith('+')) part.dataset.tone = 'success'
      if (line.startsWith('-')) part.dataset.tone = 'error'
      if (before !== undefined && /^[ +\-]/.test(line)) {
        if (!line.startsWith('+')) part.dataset.old = before++
        if (!line.startsWith('-')) part.dataset.new = after++
      }
    }
    code.append(part, '\n')
  }
}

const aliases = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', jsx: 'javascript',
  js: 'javascript', cjs: 'javascript', mjs: 'javascript', py: 'python', rs: 'rust', cs: 'csharp',
  sh: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell', bat: 'dos', cmd: 'dos',
  yml: 'yaml', toml: 'ini', env: 'ini', jsonc: 'json', jsonl: 'json', html: 'xml', svg: 'xml',
  vue: 'xml', svelte: 'xml', h: 'cpp', hpp: 'cpp', md: 'markdown', mdx: 'markdown', patch: 'diff',
}

function fileLanguage(path) {
  const ext = path.toLowerCase().split(/[\\/.]/).pop()
  return Object.hasOwn(aliases, ext) ? aliases[ext] : hljs.getLanguage(ext) ? ext : 'text'
}

function fileView(path, text) {
  const language = fileLanguage(path)
  if (language !== 'markdown' || text.length > 100000) return codeBlock(text, language, path || language)
  const block = el('div')
  const source = el('details')
  source.append(el('summary', t('Source')), codeBlock(text, language, path))
  block.append(prose(text), source)
  return block
}

function editView(edit, path) {
  const old = edit.old_string ?? edit.oldString
  const next = edit.new_string ?? edit.newString
  if (typeof old !== 'string' || typeof next !== 'string') return null
  const lines = value => {
    if (!value) return []
    const normalized = value.replace(/\r\n/g, '\n')
    return normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n')
  }
  const a = lines(old), b = lines(next)
  if (a.length * b.length > 350000 || a.length + b.length > 4000) {
    const block = el('div')
    block.append(codeBlock(old, fileLanguage(path), t('Before')), codeBlock(next, fileLanguage(path), t('After')))
    return block
  }
  // Match unchanged lines in an edit fragment. File line numbers are unknown here.
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? 1 + table[i + 1][j + 1] : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const changes = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { changes.push(' ' + a[i++]); j++ }
    else if (j === b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1])) changes.push('-' + a[i++])
    else changes.push('+' + b[j++])
  }
  if (old.endsWith('\n') !== next.endsWith('\n') && old && next) {
    changes.push((old.endsWith('\n') ? '+' : '-') + '\\ No newline at end of file')
  }
  return codeBlock(changes.join('\n'), 'diff', path || t('Changes'))
}

const isDiff = text => /^(?:diff --git |\*\*\* Begin Patch|@@ -\d+|--- [^\n]+\n\+\+\+ )/m.test(text)

export function operationInput(name, input, script) {
  const path = input.file_path || input.path || ''
  const patch = [input.patch, input.diff, input.input, script].find(s => typeof s === 'string' && isDiff(s))
  if (patch) return codeBlock(patch, 'diff', t('Changes'))
  if (typeof path === 'string') {
    const edits = (Array.isArray(input.edits) ? input.edits : [input]).map(item => item && editView(item, path)).filter(Boolean)
    if (edits.length) {
      const block = el('div')
      block.append(...edits)
      return block
    }
    if (path && typeof input.content === 'string') return fileView(path, input.content)
  }
  if (script) {
    const language = /(?:^|\.)(exec|js)$/i.test(name) ? 'javascript' : /powershell/i.test(name) || /^(Get-|Set-|\$env:)/i.test(script) ? 'powershell' : 'bash'
    return codeBlock(script, language, t('Command'))
  }
}

export function operationOutput(output, input, task, failed) {
  const text = toolOutput(output)
  if (!text) return el('p', t('No result recorded.'))
  const hunks = output?.structuredPatch
  if (Array.isArray(hunks) && hunks.length && hunks.every(h => Array.isArray(h?.lines))) {
    return codeBlock(hunks.map(h => '@@ -' + h.oldStart + ',' + h.oldLines + ' +' + h.newStart + ',' + h.newLines + ' @@\n' + h.lines.join('\n')).join('\n'), 'diff')
  }
  if (isDiff(text)) return codeBlock(text, 'diff')
  if (failed) return codeBlock(text, 'log')
  if (task) return prose(text)
  const command = input.command || input.cmd || ''
  const read = /^(?:cat|Get-Content|type)\s+(?:-LiteralPath\s+|-Path\s+)?(?:"([^"]+)"|'([^']+)'|([^\s|;]+))\s*$/i.exec(command)
  const path = input.file_path || input.path || output?.file?.filePath || read?.slice(1).find(Boolean)
  if (typeof path === 'string' && path && !input.edits && input.old_string == null && input.content == null) {
    const body = output?.file?.content ?? text.replace(/^Chunk ID: [^\n]*\nWall time: [^\n]*\nProcess exited with code 0\n(?:Original token count: \d+\n)?Output:\n/, '')
    if (typeof body === 'string') return fileView(path, body.replace(/^[ \t]*\d+→/gm, ''))
  }
  if (/^\s*[\[{]/.test(text) && text.length <= 100000) {
    try { return codeBlock(JSON.stringify(JSON.parse(text), null, 2), 'json') } catch { /* Mixed log output. */ }
  }
  return codeBlock(text, 'log')
}

const fence = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/
const bullet = /^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/
const heading = /^\s*(#{1,6})\s+(.+)$/

function tableCells(line) {
  return line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(s => s.trim().replace(/\\\|/g, '|'))
}

function markdownTable(lines, start) {
  if (!lines[start].includes('|') || !lines[start + 1]?.includes('|')) return
  const headers = tableCells(lines[start])
  const divider = tableCells(lines[start + 1])
  if (headers.length !== divider.length || !divider.every(cell => /^:?-{3,}:?$/.test(cell))) return
  const table = el('table')
  const add = (parent, tag, cells) => {
    const row = el('tr')
    for (const [i, rule] of divider.entries()) {
      const cell = inline(el(tag), cells[i] || '')
      if (rule.endsWith(':')) cell.style.textAlign = rule.startsWith(':') ? 'center' : 'right'
      row.append(cell)
    }
    parent.append(row)
  }
  add(table.createTHead(), 'th', headers)
  const body = table.createTBody()
  let end = start + 1
  while (lines[end + 1]?.includes('|') && (end - start) * headers.length < 5000) {
    add(body, 'td', tableCells(lines[++end]))
  }
  const scroll = el('div')
  scroll.className = 'table-scroll'
  scroll.append(table)
  return { scroll, end }
}

// Match standalone links only, so prose links and existing media previews keep their layout.
const fileLine = /^\s*\[([^\]\n]+)\]\(\s*(<[^<>\n]+>|(?:[^()\n]|\([^()\n]*\))+?)\s*\)\s*$/
const copyPathLine = /^\s*`([^`\n]+)`\s*$/
const documentExtensions = /^(?:pdf|md|markdown|txt|csv|tsv|json|log|docx?|xlsx?|pptx?|odt|ods|odp|rtf|mp3|wav|m4a|flac|ogg|zip|7z|rar)$/i

export function documentPath(raw) {
  let path = raw.trim().replace(/^<(.+)>$/, '$1')
  if (/^file:\/\/\//i.test(path)) {
    try {
      const url = new URL(path)
      if (url.host || url.search || url.hash) return ''
      path = decodeURIComponent(url.pathname)
    } catch { return '' }
  } else {
    try { path = decodeURIComponent(path) } catch { /* A literal percent can be part of a filename. */ }
  }
  path = path.replaceAll('\\', '/').replace(/^\/([a-z]:\/)/i, '$1')
  const rest = path.replace(/^[a-z]:\//i, '')
  if (!rest || /[<>:"|?*\x00-\x1f]/.test(rest) ||
      rest.split('/').some(part => !part || part === '.' || part === '..') ||
      !documentExtensions.test(/\.([^.\/]+)$/.exec(rest)?.[1] || '')) return ''
  return path
}

function documentIcon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#icon-' + name)
  svg.append(use)
  return svg
}

function documentButton(icon, label, action) {
  const button = el('button')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  if (action) button.dataset.documentAction = action
  button.append(documentIcon(icon))
  return button
}

const copyTimers = new WeakMap()

export function showFileCopied(button) {
  window.clearTimeout(copyTimers.get(button))
  button.dataset.copied = ''
  copyTimers.set(button, window.setTimeout(() => {
    delete button.dataset.copied
    copyTimers.delete(button)
  }, 2000))
}

export function documentCard(title, path, copyPath) {
  const card = el('div')
  card.className = 'document-card'
  card.dataset.documentPath = path
  const format = el('span', path.split('.').pop().toUpperCase())
  format.className = 'document-format'
  const label = el('span', title)
  label.className = 'document-title'
  const actions = el('div')
  actions.className = 'document-actions file-actions'
  const open = documentButton('open-file', t('Open with default app'), 'app')
  const folder = documentButton('folder', t('Show in Explorer'), 'folder')
  const copy = documentButton('copy-path', t('Copy file'), 'copy')
  const pathButton = el('button')
  pathButton.type = 'button'
  pathButton.className = 'document-path'
  pathButton.title = t('Copy path')
  pathButton.setAttribute('aria-label', t('Copy path') + ': ' + copyPath)
  const status = el('span')
  status.setAttribute('role', 'status')
  for (const button of [copy, pathButton]) {
    const check = documentIcon('copied-path')
    check.classList.add('document-copy-check')
    button.append(check)
  }
  pathButton.prepend(el('code', copyPath))
  pathButton.onclick = async () => {
    try {
      await window.navigator.clipboard.writeText(copyPath)
      status.textContent = ''
      showFileCopied(pathButton)
    } catch {
      status.textContent = t('File action failed')
    }
  }
  actions.append(open, folder, copy)
  card.append(pathButton, format, label, actions, status)
  return card
}

export function prose(value, { documents = false } = {}) {
  const area = el('div')
  area.className = 'prose'
  const lines = String(value).replace(/\r\n?/g, '\n').split('\n')
  let paragraph = []
  let list = null
  const flush = () => {
    if (paragraph.length) area.append(inline(el('p'), paragraph.join('\n')))
    paragraph = []
    list = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const code = fence.exec(line)
    const title = heading.exec(line)
    const item = bullet.exec(line)
    const file = documents && fileLine.exec(line)
    const path = file && documentPath(file[2])
    const table = !code && markdownTable(lines, i)
    if (path) {
      flush()
      const adjacent = copyPathLine.exec(lines[i + 1] || '')?.[1]
      const samePath = adjacent && documentPath(adjacent) === path
      area.append(documentCard(file[1], path, samePath ? adjacent : path))
      if (samePath) i++
    } else if (table) {
      flush()
      area.append(table.scroll)
      i = table.end
    } else if (code) {
      flush()
      const body = []
      while (++i < lines.length) {
        const closing = fence.exec(lines[i])
        if (closing && !closing[2] && closing[1][0] === code[1][0] && closing[1].length >= code[1].length) break
        body.push(lines[i])
      }
      area.append(codeBlock(body.join('\n'), code[2]))
    } else if (title) {
      flush()
      area.append(inline(el('h' + Math.min(6, title[1].length + 2)), title[2]))
    } else if (item) {
      if (paragraph.length) flush()
      const tag = item[2] ? 'ol' : 'ul'
      if (!list || list.localName !== tag) {
        list = el(tag)
        if (item[2]) list.start = Number(item[2])
        area.append(list)
      }
      list.append(inline(el('li'), item[3]))
    } else if (/^\s*>/.test(line)) {
      flush()
      const quoted = [line.replace(/^\s*> ?/, '')]
      while (/^\s*>/.test(lines[i + 1] || '')) quoted.push(lines[++i].replace(/^\s*> ?/, ''))
      area.append(inline(el('blockquote'), quoted.join('\n')))
    } else if (line.trim()) {
      list = null
      paragraph.push(line)
    } else flush()
  }
  flush()
  return area
}

export function toolOutput(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const text = value.map((part) => typeof part === 'string' ? part : part?.text).filter(Boolean).join('\n\n')
    return text || JSON.stringify(value, null, 2)
  }
  if (!value || typeof value !== 'object') return ''
  const text = ['plan', 'aggregated_output', 'output', 'stdout', 'stderr', 'content', 'text', 'error']
    .map((key) => value[key]).filter((item) => typeof item === 'string' && item.trim()).join('\n')
  return text || JSON.stringify(value, null, 2)
}
