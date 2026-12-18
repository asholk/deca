import { t } from './i18n.js'

// Source builds can start with an empty list and opt in one feature at a time.
// Only explicit user overrides are stored, so changing a default still works.
const enabledByDefault = new Set([
  'voice', 'hotkeys', 'html', 'clickup', 'unreal', 'telegram', 'orbit',
  'codex', 'claude', 'agy', 'kimi',
])
const features = [
  // Preference, label, icon, local dependencies, optional note.
  ['voice', 'Voice input', 'mic', ['voice']],
  ['hotkeys', 'Keyboard shortcuts', 'keys', []],
  ['html', 'Open HTML', 'open-file', []],
  ['clickup', 'ClickUp', 'topic-mail', ['ssh']],
  ['unreal', 'Unreal Engine', 'topic-engine', ['powershell']],
  ['telegram', 'Telegram', 'telegram', ['orbit', 'telegram'], 'Alfred is linked separately.'],
  ['orbit', 'Orbit Media', 'orbit', ['orbit', 'argolink', 'codex']],
  ['codex', 'Codex', 'codex', ['codex']],
  ['claude', 'Claude Code', 'claude', ['claude']],
  ['agy', 'Antigravity', 'antigravity', ['agy']],
  ['kimi', 'Kimi', 'terminal', ['claude'], 'Kimi runs through Claude Code using its Kimi subscription.'],
]
const names = {
  voice: 'TinyASR', ssh: 'OpenSSH', powershell: 'PowerShell', orbit: 'Orbit CLI',
  argolink: 'Orbit Media', telegram: 'Orbit Telegram', codex: 'Codex CLI',
  claude: 'Claude Code', agy: 'Antigravity CLI', daemon: 'Orbit Core',
}
const core = ['daemon', 'Orbit Core', 'cube', ['daemon']]
// The same usage, requirements and data disclosures appear in both surfaces.
const help = {
  daemon: [
    'Orbit Core runs in the background. It starts agents, tracks work and restores session history when you reopen DECA.',
    'The workspace needs this service. DECA starts it when you enter the workspace. No account or API key is required.',
    'Session history, project paths and settings are stored on this computer. Each agent uses its own provider.',
  ],
  codex: [
    'Choose Codex in New agent, select a project folder and describe the changes you want. Review commands in the session.',
    'Install Codex CLI and sign in with your OpenAI account in the terminal. Manage additional accounts in Settings → Subscriptions.',
    'Codex sends prompts and relevant project content to OpenAI. Choose permissions before starting work.',
  ],
  claude: [
    'Choose Claude Code in New agent to explore a folder, edit code or run tests. Follow its progress in chat or terminal.',
    'Install Claude Code and complete the Anthropic sign-in in the terminal. Check the account in Settings → Subscriptions.',
    'Claude Code sends prompts and selected context to the configured provider. Review the folder and permissions before launch.',
  ],
  agy: [
    'Choose Antigravity in New agent to work in a terminal. Use the CLI to set permissions, select a model or continue a conversation.',
    'Install the Antigravity CLI, then sign in with Google. If the browser fails, use the code option in Settings → Subscriptions.',
    'The CLI sends requests and relevant context to Google. Enter sign-in codes only in the agy terminal.',
  ],
  kimi: [
    'Select Kimi in New agent to use Kimi models through the Claude Code program. Choose the folder and review permissions.',
    'Install Claude Code. The selected computer also needs a Kimi subscription configured with a Kimi API key.',
    'Prompts and relevant project context go to Kimi. Keep your key out of chat and project files.',
  ],
  orbit: [
    'Orbit CLI connects tools to local services. Orbit Media handles image and 3D requests. Codex is needed for Tripo Studio access.',
    'Install Orbit CLI and Orbit Media. Run orbit media serve in a new terminal. In Settings → Orbit Media, sign in to ArgoLink or add your fal.ai key.',
    'Your chosen provider receives prompts and source media for generation. Requests can use paid credits. Tripo Studio uses a separate login.',
  ],
  telegram: [
    'Browse chats and topics in the sidebar. Link a topic to a session to work from Telegram. Orbit CLI also supports Orbit Media.',
    'Install Orbit CLI and Orbit Telegram. Enter your Telegram API ID, API hash, phone and verification code in the local sign-in window. Set up Alfred separately in Settings → Telegram.',
    'Telegram receives sign-in requests and messages. Linked topics can receive agent replies. Never paste credentials into chat.',
  ],
  voice: [
    'Click the microphone in a message, speak and pause to review the transcript. Send the edited text or choose voice delivery.',
    'Install TinyASR with PowerShell. Grant microphone access when you start recording. No speech service account is needed.',
    'Transcription runs locally. Text goes to your agent when sent. Voice delivery also saves a WAV file and shares its path with the local session.',
  ],
  hotkeys: [
    'Use Ctrl+Shift+M to focus the message box and Ctrl+T to control dictation with Voice input enabled.',
    'Review or disable shortcuts in Settings → Keyboard shortcuts. The plugin is built in and needs no account.',
    'Shortcuts run in this window. Terminal keystrokes stay with the shell.',
  ],
  html: [
    'Open a local HTML report from a reply or press Ctrl+O. Reopen the same file to reload its tab.',
    'Choose a self-contained UTF-8 HTML file up to 16 MiB. Embed images and styles in the file.',
    'The report opens in an isolated frame. External resources, forms and pop-ups are blocked.',
  ],
  clickup: [
    'Open ClickUp on the toolbar to read notifications, jump to the original task or reply in its thread.',
    'Set the SSH destination in clickup.json beside window.json. OpenSSH needs a trusted host and noninteractive access to your configured relay.',
    'DECA fetches notifications and sends replies through the relay. It saves read IDs locally. ClickUp credentials stay on the relay.',
  ],
  unreal: [
    'Open Unreal Engine on the toolbar to follow compilation, linking and the last build result. Counts show actions completed.',
    'Run your Unreal build as usual. On Windows the monitor uses PowerShell to detect UnrealBuildTool and AutomationTool.',
    'The monitor reads local processes and build logs. It never starts or stops a build. No API key is required.',
  ],
}
const orbitSetup = 'In the Orbit sources, run ./build.ps1, copy orbit.exe and orbit-media.exe to ~/.local/bin, then run orbit media serve.'
const instructions = {
  daemon: 'Run DECA-Setup.exe or build Orbit Core with make deca-daemon.',
  voice: 'Install PowerShell and run ./install-voice.ps1 from the DECA sources.',
  orbit: orbitSetup, argolink: orbitSetup,
  telegram: 'Run ./install-telegram.ps1 from the Orbit sources with Python 3.10+ and tkinter.',
}
const installNotes = {
  daemon: 'Installs Orbit Core from the local setup files into ~/.local/bin.',
  orbit: 'Installs Orbit CLI into ~/.local/bin and adds this folder to your user PATH. Open a new terminal to use it.',
  argolink: 'Installs Orbit Media into ~/.local/bin. Run orbit media serve in a new terminal.',
  telegram: 'Requires Python 3.10+ with pip and tkinter on PATH. Downloads Python packages from PyPI.',
  voice: 'Downloads TinyASR from raw.githubusercontent.com and verifies SHA-256. Audio stays on this computer.',
  codex: 'WinGet installs this CLI for your Windows account. If it does not appear, restart DECA and its daemon.',
  claude: 'WinGet installs this CLI for your Windows account. If it does not appear, restart DECA and its daemon.',
}

const storageKey = 'deca.plugins.v1'
function preferences() {
  let saved
  try { saved = JSON.parse(localStorage.getItem(storageKey)) } catch { /* Use source defaults. */ }
  const overrides = {}
  for (const id of ['enabled', ...features.map(([id]) => id)]) {
    if (typeof saved?.[id] === 'boolean') overrides[id] = saved[id]
  }
  return overrides
}

const selected = (prefs, id) => prefs[id] ?? (id === 'enabled' || enabledByDefault.has(id))
// Keep startup hooks and later UI checks consistent until the user reloads.
const active = preferences()
export function pluginEnabled(id) {
  return selected(active, 'enabled') && features.some(([key]) => key === id) && selected(active, id)
}

function setupURL(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch { /* No setup link. */ }
}

export function pluginSettings(ui) {
  const { node, button, glyph } = ui
  const panel = node('section', undefined, 'panel plugins')
  const heading = node('div', undefined, 'orbit-heading')
  const guide = button(t('Setup guide'), async () => {
    await openGuide(ui)
    if (panel.isConnected) await panel.onSelected()
  }, 'plugin-guide-open')
  guide.prepend(glyph('topic-install'))
  const notice = node('div', undefined, 'connection-content plugin-notice')
  const reload = button(t('Reload to apply'), () => location.reload(), 'primary')
  notice.append(node('small', t('Changes apply when you reload. Save any drafts first.')), reload)
  const error = node('div', '', 'error')
  error.hidden = true
  error.setAttribute('role', 'alert')
  const controls = new Map()
  function sync() {
    const prefs = preferences()
    let changed = false
    for (const [id, input] of controls) {
      input.checked = selected(prefs, id)
      input.disabled = id !== 'enabled' && !selected(prefs, 'enabled')
      if (input.checked !== selected(active, id)) changed = true
    }
    notice.hidden = !changed
  }
  function toggle(id, title) {
    const label = node('label', undefined, 'check')
    const input = node('input')
    controls.set(id, input)
    input.type = 'checkbox'
    input.name = id
    input.onchange = () => {
      const prefs = preferences()
      prefs[id] = input.checked
      try {
        localStorage.setItem(storageKey, JSON.stringify(prefs))
        error.hidden = true
      } catch {
        error.hidden = false
        error.textContent = t('Could not save plugin settings.')
      }
      sync()
    }
    label.append(input, node('strong', t(title)))
    return label
  }
  const { card, refresh, load } = inventory(ui, panel, [guide, reload])
  heading.append(node('h2', t('Plugins')), guide, refresh)
  panel.append(heading, toggle('enabled', 'Enable plugins'), error, notice)
  for (const feature of [...features, core]) panel.append(card(feature, toggle))
  sync()
  panel.onSelected = () => { sync(); return load() }
  return panel
}

function inventory({ api, node, button, glyph }, panel, lock, login) {
  const refresh = button(t('Refresh'), () => load())
  refresh.prepend(glyph('refresh'))
  const dependencies = []
  function card([id, title, icon, required, note], toggle) {
    const card = node('section', undefined, 'orbit-card')
    card.dataset.plugin = id
    const header = node('div')
    header.append(glyph(icon), toggle && id !== 'daemon' ? toggle(id, title) : node('strong', t(title)))
    if (!required.length) header.append(node('small', t('Included with DECA'), 'orbit-ok'))
    card.append(header)
    if (note && toggle) card.append(node('small', t(note)))
    const explain = node('dl', undefined, 'plugin-help')
    for (const [index, label] of ['What it does', 'What you need', 'Your data'].entries()) {
      explain.append(node('dt', t(label)), node('dd', t(help[id][index])))
    }
    if (toggle) {
      explain.hidden = true
      const more = button(t('How it works'), () => {
        explain.hidden = !explain.hidden
        more.setAttribute('aria-expanded', String(!explain.hidden))
      }, 'plugin-help-toggle')
      more.setAttribute('aria-expanded', 'false')
      card.append(more)
    }
    card.append(explain)
    if (required.length) {
      const content = node('div', t('Loading…'), 'connection-content')
      dependencies.push({ content, required, plugin: id })
      card.append(content)
    }
    return card
  }

  function render(statuses) {
    for (const { content, required, plugin } of dependencies) {
      content.replaceChildren()
      const notes = new Set()
      const progress = node('div', '', 'error')
      progress.hidden = true
      progress.setAttribute('role', 'status')
      // PowerShell is needed to install TinyASR, not to use an existing model.
      const needsShell = required.includes('voice') && statuses.get('voice')?.installed === false &&
        statuses.get('powershell')?.installed === false
      for (const id of needsShell ? [...required, 'powershell'] : required) {
        const status = statuses.get(id)
        const name = t(names[id])
        const row = node('div', undefined, 'plugin-dependency')
        row.append(node('span', name), node('small', t(status?.installed === true ? 'Installed' :
          status?.installed === false ? 'Not installed' : 'Status unavailable'), status?.installed ? 'orbit-ok' : 'subtle'))
        if (status?.installed === false) {
          const href = setupURL(status.url)
          if (status.canInstall === true) {
            const install = button(t('Install {name}', { name }), () => load(id, install, progress))
            row.append(install)
            if (installNotes[id]) notes.add(installNotes[id])
          }
          if (href) {
            const link = node('a', t('Setup guide for {name}', { name }))
            link.href = href
            link.target = '_blank'
            link.rel = 'noopener noreferrer'
            row.append(link)
          } else if (!status.canInstall && instructions[id]) notes.add(instructions[id])
        }
        content.append(row)
      }
      for (const note of notes) content.append(node('small', t(note), 'subtle'))
      // Only Tripo Studio needs Codex. ArgoLink can sign in without it.
      if (login && required.every(id => (plugin === 'orbit' && id === 'codex') || statuses.get(id)?.installed === true)) {
        login(plugin, content)
      }
      content.append(progress)
    }
  }

  async function load(id, action, progress) {
    if (refresh.disabled) return
    refresh.disabled = true
    const buttons = [...panel.querySelectorAll('.plugin-dependency button'), ...(id ? lock : [])]
    for (const control of buttons) control.disabled = true
    const caption = action?.textContent
    try {
      if (id) {
        progress.hidden = true
        action.textContent = t('Installing…')
        try {
          const result = await api('plugins', 'POST', { id })
          if (result?.ok !== true) throw new Error(t('Installation failed. Try again.'))
        } catch (reason) {
          progress.textContent = reason.message || t('Installation failed. Try again.')
          progress.hidden = false
          return
        }
      }
      const { plugins } = await api('plugins')
      render(new Map(plugins.map(item => [item.id, item])))
    } catch {
      render(new Map())
    } finally {
      if (action) action.textContent = caption
      refresh.disabled = false
      for (const control of buttons) control.disabled = false
    }
  }
  return { card, refresh, load }
}

// Use the existing native sign-in flows. No credentials enter the guide.
function guideLogins({ api, node, button }, dialog) {
  const view = dialog.ownerDocument.defaultView
  const events = new view.AbortController()
  dialog.addEventListener('close', () => events.abort(), { once: true })
  const pending = new Map()
  const failure = 'Sign-in did not finish. Check the CLI and try again.'
  function finish(key, status) {
    pending.get(key)?.(t(status))
    pending.delete(key)
  }
  view.addEventListener('deca-account-finished', ({ detail }) => {
    finish(detail.key, detail.failed ? failure : 'Signed in')
  }, { signal: events.signal })
  view.addEventListener('deca-agy-status', ({ detail }) => {
    finish('antigravity:default', detail.signed_in ? 'Signed in' : failure)
  }, { signal: events.signal })
  view.addEventListener('deca-login-unavailable', () => finish('antigravity:default', failure), { signal: events.signal })

  const requested = new Set()
  return function addSignIn(plugin, content) {
    const agent = { codex: 'codex', claude: 'claude', agy: 'antigravity' }[plugin]
    if (!(agent && view.ipc?.postMessage) && !['telegram', 'orbit'].includes(plugin)) return
    const key = agent + ':default'
    const server = plugin === 'orbit' ? node('input') : null
    const message = node('small', '', 'subtle')
    message.setAttribute('role', 'status')
    const action = button(t(agent ? 'Sign in via terminal' : plugin === 'telegram' ? 'Sign in to Telegram' :
      'Sign in to ArgoLink'), async () => {
      action.disabled = true
      try {
        if (agent) {
          waitForTerminal()
          view.ipc.postMessage('sign-in:' + key)
        } else if (plugin === 'telegram') {
          const result = await api('orbit-telegram', 'POST', {})
          if (result.opened) requested.add(plugin)
          message.textContent = t(result.opened ? 'Finish sign-in in the local window, then refresh.' : 'Orbit Telegram unavailable')
        } else {
          if (server.value && !server.reportValidity()) return
          await api('orbit-media', 'POST', { action: 'login', ...(server.value.trim() ? {value:server.value.trim()} : {}) })
          requested.add(plugin)
          message.textContent = t('Finish sign-in in the browser, then refresh.')
        }
      } catch {
        pending.delete(key)
        message.textContent = t('Could not open sign-in. Check the setup instructions and try again.')
      } finally { action.disabled = pending.has(key) }
    }, 'plugin-login')
    function waitForTerminal() {
      action.disabled = true
      message.textContent = t('Complete sign-in in the CLI window.')
      pending.set(key, status => { message.textContent = status; action.disabled = false })
    }
    if (pending.has(key)) waitForTerminal()
    if (plugin === 'orbit') {
      const start = button(t('Start Orbit Media'), async () => {
        start.disabled = action.disabled = true
        message.textContent = t('Connecting')
        try {
          await api('orbit-media', 'POST', { action: 'start' })
          message.textContent = t('Orbit Media is running. Keep its terminal open.')
        } catch {
          start.disabled = false
          message.textContent = t('Could not start Orbit Media. Check the terminal and try again.')
        } finally { action.disabled = false }
      }, 'plugin-start-media')
      const label = node('label', t('ArgoLink server URL for first sign-in'))
      server.type = 'url'
      server.placeholder = 'https://'
      server.autocomplete = 'off'
      label.append(server)
      content.append(start, label)
    }
    content.append(action, message)
    if (requested.has(plugin) && !content.closest('[data-plugin]').hidden) {
      const telegram = plugin === 'telegram'
      message.textContent = t('Checking sign-in…')
      action.disabled = true
      api(telegram ? 'orbit-telegram' : 'orbit-media').then(state => {
        const signedIn = telegram ? state.connected : state.signedIn
        message.textContent = t(signedIn == null ? 'Status unavailable' : signedIn ? 'Signed in' : 'Signed out')
      }).catch(() => { message.textContent = t('Status unavailable') })
        .finally(() => { action.disabled = false })
    }
  }
}

const setupKey = 'deca.setup.v1'
const stages = [
  ['Start with the local service', 'DECA checks this computer. Nothing is installed until you choose Install.', ['daemon']],
  ['Choose an agent', 'One agent is enough to start. Switch providers here to set up more than one.', ['codex', 'claude', 'agy', 'kimi']],
  ['Connect media tools', 'Optional. Skip this step if you only need chat and code.', ['orbit']],
  ['Connect Telegram', 'Optional. Skip if you prefer to work entirely in DECA.', ['telegram']],
  ['Dictate messages', 'Optional. Install the local speech model if you plan to use a microphone.', ['voice']],
  ['Explore desktop tools', 'In Settings → Plugins you can enable tools, check installations or reopen this guide.', ['hotkeys', 'html', 'unreal', 'clickup']],
]

export async function firstRun(ui) {
  try {
    // Older desktop profiles already have a saved workspace or plugin choices.
    const saved = localStorage.getItem(setupKey)
    if (saved && !saved.startsWith('active:')) return
    if (!saved && (localStorage.getItem('deca.desktop.screen') || localStorage.getItem(storageKey))) return
  } catch { return }
  await openGuide(ui)
}

export function openGuide(ui) {
  const { node, button, glyph } = ui
  const dialog = node('dialog', undefined, 'plugins plugin-guide')
  const doc = dialog.ownerDocument
  if (doc.querySelector('.plugin-guide') || !dialog.showModal) return
  dialog.setAttribute('aria-labelledby', 'plugin-guide-title')
  const head = node('header', undefined, 'dialog-head')
  const title = node('h2', t('Set up DECA'))
  title.id = 'plugin-guide-title'
  const skip = button(t('Skip setup'), () => dialog.close(), 'plugin-guide-skip')
  head.append(glyph('topic-install'), title, skip)
  const body = node('div', undefined, 'dialog-fields')
  const progress = node('progress')
  progress.max = stages.length
  progress.setAttribute('aria-label', title.textContent)
  const counter = node('small', '', 'subtle')
  const heading = node('h3')
  heading.tabIndex = -1
  const description = node('p', '', 'subtle')
  const choice = node('select')
  const footer = node('footer', undefined, 'dialog-footer')
  const back = button(t('Back'), () => show(step - 1), 'plugin-guide-back')
  const next = button('', () => {
    if (step === stages.length - 1) dialog.close('done')
    else show(step + 1)
  }, 'primary plugin-guide-next')
  const { card, refresh, load } = inventory(ui, dialog, [back, next, choice], guideLogins(ui, dialog))
  const toolbar = node('div', undefined, 'orbit-heading')
  toolbar.append(counter, refresh)
  body.append(progress, toolbar, heading, description, choice)
  const cards = new Map()
  for (const feature of [core, ...features]) {
    const entry = card(feature)
    cards.set(feature[0], entry)
    body.append(entry)
  }
  footer.append(back, next)
  dialog.append(head, body, footer)

  const selectedIds = stages.map(([, , ids]) => ids[0])
  let step = 0
  try {
    const saved = localStorage.getItem(setupKey)?.split(':')[1]
    const index = stages.findIndex(([, , ids]) => ids.includes(saved))
    if (index >= 0) {
      step = index
      selectedIds[step] = saved
    }
  } catch { /* Still usable from Settings. */ }
  function remember(state) {
    try { localStorage.setItem(setupKey, state) } catch { /* Session only. */ }
  }
  function select(id) {
    selectedIds[step] = id
    for (const [key, element] of cards) element.hidden = key !== id
    remember('active:' + id)
  }
  choice.onchange = () => select(choice.value)
  function show(index) {
    step = index
    const [label, note, ids] = stages[step]
    heading.textContent = t(label)
    description.textContent = t(note)
    counter.textContent = t('Step {step} of {total}', { step: step + 1, total: stages.length })
    progress.value = step + 1
    choice.hidden = ids.length < 2
    choice.setAttribute('aria-label', heading.textContent)
    choice.replaceChildren(...ids.map(id => {
      const option = node('option', t(id === 'daemon' ? core[1] : features.find(item => item[0] === id)[1]))
      option.value = id
      return option
    }))
    choice.value = selectedIds[step]
    select(choice.value)
    back.hidden = step === 0
    next.textContent = t(step === stages.length - 1 ? 'Finish' : 'Next')
    body.scrollTop = 0
    heading.focus({ preventScroll: true })
  }
  doc.body.append(dialog)
  return new Promise(resolve => {
    dialog.onclose = () => {
      remember(dialog.returnValue === 'done' ? 'done' : 'paused:' + selectedIds[step])
      dialog.remove()
      resolve()
    }
    dialog.showModal()
    show(step)
    void load()
  })
}
