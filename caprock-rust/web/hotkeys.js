export function hotkeys({ node, button, stored, t, desktop, stepGroup, dismiss, reopen, nextUnread }) {
  const key = 'deca.hotkeys.v1'
  const commands = [
    ['unread', 'Latest unread reply', 'Q'],
    ['previousGroup', 'Previous group', 'Ctrl+←'],
    ['nextGroup', 'Next group', 'Ctrl+→'],
    ['closeChat', 'Close tab', 'Ctrl+Q'],
    ['closeGroup', 'Close group', 'Ctrl+Shift+Q'],
    ['reopen', 'Reopen closed tab or group', 'Ctrl+Shift+T'],
    ['voice', 'Voice input', 'Ctrl+T'],
    ['write', 'Focus message field', 'Ctrl+Shift+M'],
    ['left', 'Toggle sidebar', 'Ctrl+B'],
    ['right', 'Toggle right sidebar', 'Ctrl+Shift+B']
  ]
  const choices = [...commands.map(c => c[2]), 'Ctrl+M', 'Ctrl+J', 'Ctrl+Shift+J', 'Ctrl+Shift+U', 'Ctrl+Shift+L']
  const defaults = () => Object.fromEntries(commands.map(([id,, chord]) => [id, chord]))
  let bindings = defaults()
  try {
    const saved = JSON.parse(stored(key))
    const used = new Set()
    for (const [id] of commands) {
      const chord = saved[id] ?? bindings[id]
      if (chord !== '' && (!choices.includes(chord) || used.has(chord))) throw Error()
      used.add(chord)
      bindings[id] = chord
    }
  } catch { bindings = defaults() }

  document.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.defaultPrevented || event.isComposing ||
        !desktop() || document.querySelector('dialog[open]:not(.tool-form), :popover-open') ||
        event.target.closest?.('.terminal, .xterm, select, [contenteditable=true]')) return
    const code = event.code || ('Key' + event.key.toUpperCase())
    const arrow = { ArrowLeft: '←', ArrowRight: '→' }[event.code || event.key]
    if (!arrow && !/^Key[A-Z]$/.test(code)) return
    if (!event.ctrlKey && (code !== 'KeyQ' || event.shiftKey ||
        event.target.closest?.('input, textarea, [contenteditable], [role=textbox], .terminal, .xterm') ||
        document.querySelector('.voice-panel:not(.closing)'))) return
    const chord = (event.ctrlKey ? 'Ctrl+' : '') + (event.shiftKey ? 'Shift+' : '') + (arrow || code.slice(-1))
    const id = commands.find(([id]) => bindings[id] === chord)?.[0]
    if (!id) return
    if (id === 'reopen') {
      event.preventDefault()
      if (!event.repeat) reopen()
      return
    }
    if (id === 'closeChat' || id === 'closeGroup') {
      event.preventDefault()
      if (!event.repeat) dismiss(id === 'closeGroup')
      return
    }
    if (id === 'unread') {
      event.preventDefault()
      if (!event.repeat) void nextUnread()
      return
    }
    if (id === 'previousGroup' || id === 'nextGroup') {
      if (event.target.closest?.('input, textarea:not(.composer textarea)')) return
      event.preventDefault()
      if (!event.repeat) stepGroup(id === 'nextGroup' ? 1 : -1)
      return
    }
    const panel = document.querySelector('#session-page > .is-current')
    const form = panel?.querySelector('.composer')
    const chat = id === 'write' || id === 'voice'
    if (chat && (!form?.getClientRects().length || event.target.closest?.('input, textarea') && !form.contains(event.target))) return
    event.preventDefault()
    if (event.repeat) return
    if (!chat) return document.getElementById(id === 'left' ? 'toggle-nav' : 'toggle-inspector').click()
    if (id === 'write') return form.querySelector('textarea')?.focus()
    const control = form.querySelector('.voice-panel:not(.closing) .voice-resume:not([hidden])') || form.querySelector('.voice-mic')
    control?.click()
  })

  return () => {
    const section = node('section', undefined, 'panel hotkeys')
    const render = () => {
      section.replaceChildren(node('h2', t('Keyboard shortcuts')), node('p', t('Voice input starts, pauses or resumes in the focused chat.'), 'subtle'))
      for (const [id, title] of commands) {
        const label = node('label', t(title))
        const select = node('select')
        select.name = 'hotkey-' + id
        select.add(new Option(t('Disabled'), ''))
        for (const chord of choices) {
          const option = new Option(chord, chord)
          option.disabled = bindings[id] !== chord && Object.values(bindings).includes(chord)
          select.add(option)
        }
        select.value = bindings[id]
        select.onchange = () => {
          bindings[id] = select.value
          stored(key, JSON.stringify(bindings))
          render()
          section.querySelector('[name="hotkey-' + id + '"]').focus()
        }
        label.append(select)
        section.append(label)
      }
      section.append(button(t('Restore shortcuts'), () => {
        bindings = defaults()
        stored(key, JSON.stringify(bindings))
        render()
      }), node('h3', t('Built-in shortcuts')))
      for (const [title, chord] of [['Open HTML', 'Ctrl+O'], ['Search projects and sessions', 'Ctrl+K'], ['Send text', 'Enter'], ['New line', 'Shift+Enter'], ['Send voice', 'Ctrl+Enter'], ['Pause / cancel recording', 'Esc']]) {
        const row = node('div', t(title), 'shortcut-row')
        row.append(node('kbd', chord))
        section.append(row)
      }
    }
    render()
    return section
  }
}
