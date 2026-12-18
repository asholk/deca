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
  cli: [
    'Use the orbit command in a terminal to check services, connect Telegram or work with media tools.',
    'Install Orbit CLI once, open a new terminal and run orbit status. Each service has its own setup step.',
    'The launcher runs local commands. Access to an online service uses the account you connect for that service.',
  ],
  orbit: [
    'Orbit Media runs a local service for ArgoLink and fal.ai. The third option, Tripo Studio for 3D, connects through Orbit CLI and Codex.',
    'Install Orbit Media, click Start Orbit Media and keep its terminal open. Choose the services you use in the next steps.',
    'Each provider has its own credentials and billing. Starting the service only opens a local connection.',
  ],
  argo: [
    'Create images and videos with your ArgoLink account. Use orbit argo models to list models and orbit argo jobs to track requests.',
    'Start Orbit Media. For first sign-in enter the HTTPS address from your ArgoLink administrator. Leave it blank to reuse a saved server. Sign in in your browser and check the connection here.',
    'Your server receives prompts and source files for generation. ArgoLink account limits apply.',
  ],
  fal: [
    'Use fal.ai for audio, custom models and Tripo3D via fal.ai. The orbit tripo text, image and views commands use this key.',
    'Start Orbit Media. Sign in to fal.ai, create an API key in the dashboard and paste it here. A configured key indicates local setup only.',
    'Orbit Media stores the key on this computer. fal.ai receives generation requests and bills its own account, including Tripo3D jobs. Studio credits stay separate.',
  ],
  studio: [
    'Create 3D models in your personal Tripo Studio library. Use orbit tripo studio tools to see which tools your account can access.',
    'Install Orbit CLI and Codex CLI. Sign in to Codex, then authorize tripo-studio in the browser from the login terminal. Check the connection after approval.',
    'Codex manages OAuth. Direct 3D requests use your Tripo Studio subscription and Studio credits. They never switch to fal.ai.',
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
const instructions = {
  daemon: 'Run DECA-Setup.exe or build Orbit Core with make deca-daemon.',
  voice: 'Install PowerShell and run ./install-voice.ps1 from the DECA sources.',
  orbit: 'Build Orbit with ./build.ps1 and copy orbit.exe to ~/.local/bin.',
  argolink: 'Build Orbit with ./build.ps1 and copy orbit-media.exe to ~/.local/bin.',
  telegram: 'Run ./install-telegram.ps1 from the Orbit sources with Python 3.10+ and tkinter.',
}
const installNotes = {
  daemon: 'Installs Orbit Core from the local setup files into ~/.local/bin.',
  orbit: 'Installs Orbit CLI into ~/.local/bin and adds this folder to your user PATH. Open a new terminal to use it.',
  argolink: 'Installs Orbit Media into ~/.local/bin.',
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

function inventory({ api, node, button, glyph }, panel, lock, login, jump) {
  const refresh = button(t('Refresh'), async () => {
    if (refresh.disabled) return
    const active = panel.querySelector('[data-plugin]:not([hidden])')
    await load()
    if (active && !active.hidden) await active.querySelector('.plugin-check')?.checkStatus()
  })
  refresh.prepend(glyph('refresh'))
  const dependencies = []
  function card([id, title, icon, required, note], toggle) {
    const needs = toggle ? [] : prerequisites[id] || []
    const card = node('section', undefined, 'orbit-card')
    card.dataset.plugin = id
    const header = node('div')
    header.append(glyph(icon), toggle && id !== 'daemon' ? toggle(id, title) : node('strong', t(title)))
    if (!required.length && !needs.length) header.append(node('small', t('Included with DECA'), 'orbit-ok'))
    card.append(header)
    if (note && toggle) card.append(node('small', t(note)))
    const explain = node('dl', undefined, 'plugin-help')
    for (const [index, label] of ['What it does', 'What you need', 'Your data'].entries()) {
      explain.append(node('dt', t(label)), node('dd', t(help[id][index])))
    }
    if (toggle) {
      if (id === 'orbit') {
        for (const [service, name] of providers) {
          explain.append(node('dt', name), node('dd', help[service].map(line => t(line)).join(' ')))
        }
      }
      explain.hidden = true
      const more = button(t('How it works'), () => {
        explain.hidden = !explain.hidden
        more.setAttribute('aria-expanded', String(!explain.hidden))
      }, 'plugin-help-toggle')
      more.setAttribute('aria-expanded', 'false')
      card.append(more)
    }
    card.append(explain)
    if (required.length || needs.length) {
      const content = node('div', t('Loading…'), 'connection-content')
      dependencies.push({ content, required, needs, plugin: id })
      card.append(content)
    }
    return card
  }

  function render(statuses) {
    for (const { content, required, needs, plugin } of dependencies) {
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
          if (status.canInstall === true && required.includes(id)) {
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
      const missing = needs.filter(id => statuses.get(id)?.installed !== true)
      for (const id of missing) {
        const label = t('Go to {name} setup', { name: t(names[id]) })
        content.append(button(label, () => jump(id === 'orbit' ? 'cli' : id === 'argolink' ? 'orbit' : id), 'plugin-requirement'))
      }
      if (login && !missing.length && required.every(id => statuses.get(id)?.installed === true)) {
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

  return function addSignIn(plugin, content) {
    if (plugin === 'orbit') {
      const message = node('small', '', 'subtle')
      message.setAttribute('role', 'status')
      const start = button(t('Start Orbit Media'), async () => {
        start.disabled = true
        message.textContent = t('Connecting')
        try {
          await api('orbit-media', 'POST', { action: 'start' })
          message.textContent = t('Orbit Media is running. Keep its terminal open.')
        } catch {
          start.disabled = false
          message.textContent = t('Could not start Orbit Media. Check the terminal and try again.')
        }
      }, 'plugin-start-media')
      content.append(start, message)
      return
    }
    const agent = { codex: 'codex', claude: 'claude', agy: 'antigravity' }[plugin]
    if (!agent) {
      if (plugin === 'telegram' || providers.some(([id]) => id === plugin)) providerControls({ api, node, button }, plugin, content)
      return
    }
    if (!view.ipc?.postMessage) return
    const key = agent + ':default'
    const message = node('small', '', 'subtle')
    message.setAttribute('role', 'status')
    const action = button(t('Sign in via terminal'), () => {
      waitForTerminal()
      try { view.ipc.postMessage('sign-in:' + key) }
      catch { finish(key, failure) }
    }, 'plugin-login')
    function waitForTerminal() {
      action.disabled = true
      message.textContent = t('Complete sign-in in the CLI window.')
      pending.set(key, status => { message.textContent = status; action.disabled = false })
    }
    if (pending.has(key)) waitForTerminal()
    content.append(action, message)
  }
}

// Opening or skipping a step never probes provider accounts. Only a user action
// checks status, starts a login, or passes a key to the local media service.
function providerControls({ api, node, button }, id, content) {
  const endpoint = { studio: 'orbit-studio', telegram: 'orbit-telegram' }[id] || 'orbit-media'
  const caption = {
    argo: 'Sign in to ArgoLink', fal: 'Save key', studio: 'Sign in to Tripo Studio', telegram: 'Sign in to Telegram',
  }
  const message = node('small', '', 'subtle')
  message.setAttribute('role', 'status')
  const input = id === 'fal' || id === 'argo' ? node('input') : null
  if (input) {
    const label = node('label', t(id === 'fal' ? 'fal.ai API key' : 'ArgoLink server URL for first sign-in'))
    input.type = id === 'fal' ? 'password' : 'url'
    input.placeholder = id === 'fal' ? t('API key') : 'https://'
    input.autocomplete = id === 'fal' ? 'new-password' : 'off'
    input.spellcheck = false
    label.append(input)
    if (id === 'fal') {
      const link = node('a', t('Open fal.ai API keys'))
      link.href = 'https://fal.ai/dashboard/keys'
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      content.append(link)
    }
    content.append(label)
  }

  function showStatus(state) {
    if (id === 'fal') {
      const { configured, environment } = state
      action.hidden = input.parentElement.hidden = !!(configured || environment)
      return t(environment ? 'The environment key takes priority.' : configured == null ? 'Check that Orbit Media is running.' :
        configured ? 'Key configured' : 'Key required')
    }
    if (id === 'studio') {
      return state.connected ? t('OAuth · {count} tools · Studio credits', { count: state.tools }) :
        t(state.needsLogin ? 'Signed out' : 'Check Orbit and Codex, then refresh.')
    }
    const signedIn = id === 'telegram' ? state.connected : state.signedIn
    if (signedIn == null) return t(id === 'telegram' ? 'Orbit Telegram unavailable' : 'Check that Orbit Media is running.')
    return t(signedIn ? 'Signed in' : 'Signed out')
  }

  async function connect() {
    if (id === 'fal') {
      if (!input.value.trim()) { input.focus(); return t('Key required') }
      // Never replace an existing key from onboarding. Settings owns replacement.
      const state = await api(endpoint)
      if (state.environment || state.configured !== false) return showStatus(state)
      if (!input.isConnected || !input.value.trim()) return t('Key required')
      const value = input.value.trim()
      input.value = ''
      const result = await api(endpoint, 'POST', { action: 'save-key', value })
      if (result?.ok !== true) throw new Error()
      return showStatus(await api(endpoint))
    }
    if (id === 'argo') {
      const value = input.value.trim()
      if (value && (!setupURL(value) || /[?#]/.test(value))) return t('Use an HTTPS server URL without credentials, query or fragment.')
      await api(endpoint, 'POST', { action: 'login', ...(value ? { value } : {}) })
      return t('Finish sign-in in the browser, then refresh.')
    }
    const result = await api(endpoint, 'POST', {})
    if (!result?.opened) return t(id === 'telegram' ? 'Orbit Telegram unavailable' : 'Check Orbit and Codex, then refresh.')
    return t(id === 'telegram' ? 'Finish sign-in in the local window, then refresh.' : 'Approve Tripo Studio in the browser, then check the connection.')
  }

  async function run(checkOnly) {
    if (action.disabled) return
    action.disabled = check.disabled = true
    if (input) input.readOnly = true
    message.textContent = t(checkOnly ? 'Reading connection…' : 'Connecting')
    try {
      message.textContent = checkOnly ? showStatus(await api(endpoint)) : await connect()
    } catch {
      message.textContent = t(checkOnly ? 'Status unavailable' : id === 'fal' ?
        'Could not complete the request. Check Orbit Media and try again.' : 'Could not open sign-in. Check the setup instructions and try again.')
    } finally {
      if (input) input.readOnly = false
      if (id === 'fal') input.value = ''
      action.disabled = check.disabled = false
    }
  }
  const action = button(t(caption[id]), () => run(false), 'plugin-login')
  const check = button(t('Check connection'), () => run(true), 'plugin-check')
  check.checkStatus = () => run(true)
  const actions = node('div', undefined, 'connection-actions')
  actions.append(action, check)
  content.append(actions, message)
}

const setupKey = 'deca.setup.v1'
const providers = [
  ['argo', 'ArgoLink', 'landscape', []],
  ['fal', 'fal.ai', 'wave', []],
  ['studio', 'Tripo Studio · 3D', 'cube', []],
]
// A shared prerequisite links back to its sole installation step.
const prerequisites = { argo: ['argolink'], fal: ['argolink'], studio: ['orbit', 'codex'], telegram: ['orbit'], kimi: ['claude'] }
const feature = id => features.find(row => row[0] === id)
const stages = [
  core,
  ['cli', 'Orbit CLI', 'terminal', ['orbit']],
  ['orbit', 'Orbit Media', 'orbit', ['argolink']],
  feature('codex'),
  ...providers,
  feature('claude'),
  feature('agy'),
  ['kimi', 'Kimi', 'terminal', []],
  ['telegram', 'Telegram', 'telegram', ['telegram']],
  feature('voice'), feature('hotkeys'), feature('html'), feature('unreal'), feature('clickup'),
]
function stageNote(id) {
  if (id === 'daemon') return 'DECA checks this computer. Nothing is installed until you choose Install.'
  if (id === 'cli') return 'Optional. Install the shared launcher once for Telegram and media commands.'
  if (id === 'orbit') return 'Optional. Start this service for ArgoLink or fal.ai.'
  if (id === 'codex') return 'Optional. Codex also connects Tripo Studio through OAuth.'
  if (providers.some(([key]) => key === id)) return 'Optional. Connect only the services you use. Each has a separate account.'
  if (['claude', 'agy', 'kimi'].includes(id)) return 'Optional. Skip this step if you already have the agent you need.'
  if (id === 'telegram') return 'Optional. Skip if you prefer to work entirely in DECA.'
  if (id === 'voice') return 'Optional. Install the local speech model if you plan to use a microphone.'
  return 'In Settings → Plugins you can enable tools, check installations or reopen this guide.'
}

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
  const heading = node('h3', '', 'subtle')
  heading.tabIndex = -1
  const description = node('p', '', 'subtle')
  const choice = node('select')
  const footer = node('footer', undefined, 'dialog-footer')
  const back = button(t('Back'), () => show(step - 1), 'plugin-guide-back')
  const next = button('', () => {
    if (step === stages.length - 1) dialog.close('done')
    else show(step + 1)
  }, 'primary plugin-guide-next')
  const { card, refresh, load } = inventory(ui, dialog, [back, next, choice], guideLogins(ui, dialog), jump)
  const toolbar = node('div', undefined, 'orbit-heading')
  toolbar.append(heading, choice, refresh)
  choice.setAttribute('aria-label', t('Jump to step'))
  body.append(progress, toolbar, description)
  const cards = new Map()
  for (const [index, stage] of stages.entries()) {
    const option = node('option', t(stage[1]))
    option.value = stage[0]
    choice.append(option)
    const entry = card(stage)
    cards.set(stage[0], entry)
    body.append(entry)
  }
  footer.append(back, next)
  dialog.append(head, body, footer)

  let step = 0
  try {
    const saved = localStorage.getItem(setupKey)?.split(':')[1]
    step = Math.max(0, stages.findIndex(([id]) => id === saved))
  } catch { /* Still usable from Settings. */ }
  function remember(state) {
    try { localStorage.setItem(setupKey, state) } catch { /* Session only. */ }
  }
  function jump(id) {
    const index = stages.findIndex(([key]) => key === id)
    if (index >= 0) show(index)
  }
  choice.onchange = () => jump(choice.value)
  function show(index) {
    const keyField = dialog.querySelector('input[type=password]')
    if (keyField) keyField.value = ''
    step = index
    const [id] = stages[step]
    description.textContent = t(stageNote(id))
    heading.textContent = t('Step {step} of {total}', { step: step + 1, total: stages.length })
    progress.value = step + 1
    choice.value = id
    for (const [key, element] of cards) element.hidden = key !== id
    remember('active:' + id)
    back.hidden = step === 0
    next.textContent = t(step === stages.length - 1 ? 'Finish' : 'Next')
    body.scrollTop = 0
    heading.focus({ preventScroll: true })
  }
  doc.body.append(dialog)
  return new Promise(resolve => {
    dialog.onclose = () => {
      remember(dialog.returnValue === 'done' ? 'done' : 'paused:' + stages[step][0])
      const keyField = dialog.querySelector('input[type=password]')
      if (keyField) keyField.value = ''
      dialog.remove()
      resolve()
    }
    dialog.showModal()
    show(step)
    void load()
  })
}
