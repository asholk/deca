export function hotkeys({ node, button, stored, t, desktop }) {
  const key = 'deca.hotkeys.v1'
  const commands = [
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
      const chord = saved[id]
      if (chord !== '' && (!choices.includes(chord) || used.has(chord))) throw Error()
      used.add(chord)
      bindings[id] = chord
    }
  } catch { bindings = defaults() }

  document.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented || event.isComposing ||
        !desktop() || document.querySelector('dialog[open], :popover-open') ||
        event.target.closest?.('.terminal, .xterm, select, [contenteditable=true]')) return
    const code = event.code || ('Key' + event.key.toUpperCase())
    if (!/^Key[A-Z]$/.test(code)) return
    const chord = 'Ctrl+' + (event.shiftKey ? 'Shift+' : '') + code.slice(-1)
    const id = commands.find(([id]) => bindings[id] === chord)?.[0]
    if (!id) return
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
      for (const [title, chord] of [['Search projects and sessions', 'Ctrl+K'], ['Send text', 'Enter'], ['New line', 'Shift+Enter'], ['Send voice', 'Ctrl+Enter'], ['Pause / cancel recording', 'Esc']]) {
        const row = node('div', t(title), 'shortcut-row')
        row.append(node('kbd', chord))
        section.append(row)
      }
    }
    render()
    return section
  }
}
