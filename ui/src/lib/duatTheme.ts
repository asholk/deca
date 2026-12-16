/** The Duat palette reads a small set of design tokens from the local Style project. */
import { deviceToken } from './api'

const SOURCE_FILE = 'glass-theme.css'
const CACHE = 'caprock.duat-theme'
const UPDATE = 'caprock:duat-theme-update'
const CHECK_MS = 60_000

interface DuatTokens {
  accent: string
  muted: string
  canvas: string
  radius: string
  controlRadius: string
  size: string
  edge: string
  inline?: string
  block?: string
  gap?: string
  rowGap?: string
  fontSize?: string
  line?: string
  icon?: string
  disclosure?: string
  lightFill?: string
}

interface Snapshot {
  tokens: DuatTokens
  checkedAt: number
}

const PROPERTIES: Record<keyof DuatTokens, string> = {
  accent: '--glass-accent',
  muted: '--glass-muted',
  canvas: '--scene-page-base',
  radius: '--glass-radius',
  controlRadius: '--glass-control-radius',
  size: '--glass-size',
  edge: '--glass-edge',
  inline: '--glass-inline',
  block: '--glass-block',
  gap: '--glass-gap',
  rowGap: '--glass-row-gap',
  fontSize: '--glass-font-size',
  line: '--glass-line',
  icon: '--glass-icon',
  disclosure: '--glass-disclosure',
  lightFill: '--glass-light-fill',
}
const HEX = /^#[\da-f]{6}$/i
const PX = /^\d{1,2}(?:\.\d+)?px$/
const EDGE = /^rgb\(255\s+255\s+255\s*\/\s*(?:100|\d{1,2})(?:\.\d+)?%\)$/
const CONTROL_PIXELS = ['inline', 'block', 'gap', 'rowGap', 'fontSize', 'line', 'icon', 'disclosure'] as const

function isTokens(value: unknown): value is DuatTokens {
  if (!value || typeof value !== 'object') return false
  const t = value as Record<keyof DuatTokens, unknown>
  return (['accent', 'muted', 'canvas'] as const).every((key) => typeof t[key] === 'string' && HEX.test(t[key])) &&
    (['radius', 'controlRadius', 'size'] as const).every((key) => typeof t[key] === 'string' && PX.test(t[key])) &&
    typeof t.edge === 'string' && EDGE.test(t.edge) &&
    CONTROL_PIXELS.every((key) => t[key] === undefined || (typeof t[key] === 'string' && PX.test(t[key]))) &&
    (t.lightFill === undefined || (typeof t.lightFill === 'string' && EDGE.test(t.lightFill)))
}

/** Accept token values from the root block without importing the project's stylesheet. */
export function parseDuatTokens(css: string): DuatTokens {
  const block = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/^\s*:root\s*\{([^}]*)\}/m)?.[1] ?? ''
  const tokens: unknown = Object.fromEntries(Object.entries(PROPERTIES).map(([key, name]) =>
    [key, new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(block)?.[1]?.trim()])
    .filter(([, value]) => value !== undefined))
  if (!isTokens(tokens)) throw new Error('Style’s glass-theme.css is missing valid Duat tokens.')
  return tokens
}

function cached(): Snapshot | undefined {
  try {
    const snapshot = JSON.parse(localStorage.getItem(CACHE) ?? 'null') as Partial<Snapshot> | null
    if (snapshot && isTokens(snapshot.tokens) && typeof snapshot.checkedAt === 'number') return snapshot as Snapshot
  } catch { /* start with the bundled palette */ }
}

let snapshot = cached()
export function duatCheckedAt(): number | undefined { return snapshot?.checkedAt }

export function applyDuatTokens(root: HTMLElement): void {
  if (!snapshot) return
  for (const key of Object.keys(PROPERTIES) as (keyof DuatTokens)[]) {
    const value = snapshot.tokens[key]
    if (value) root.style.setProperty(`--duat-${key}`, value)
    else root.style.removeProperty(`--duat-${key}`)
  }
}

export function onDuatUpdate(on: () => void): () => void {
  window.addEventListener(UPDATE, on)
  return () => window.removeEventListener(UPDATE, on)
}

export function localDuatSource(): boolean { return !deviceToken() }

let pending: Promise<void> | undefined
export function refreshDuatTheme(): Promise<void> {
  if (pending) return pending
  pending = (async () => {
    if (!localDuatSource()) throw new Error('Refresh Duat on the computer that holds the Style project.')
    const [{ projectsApi }, { filesApi }] = await Promise.all([import('./projects'), import('./files')])
    const projects = await projectsApi.list()
    const source = projects.find((project) => !project.archived_at && project.root.split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase() === 'style')
    if (!source) throw new Error('Add the Style project in Caprock to refresh Duat.')
    const file = await filesApi.read({ projectId: source.id, worktree: '' }, SOURCE_FILE)
    if (file.binary || file.truncated) throw new Error('Style’s glass-theme.css could not be read as a complete stylesheet.')
    snapshot = { tokens: parseDuatTokens(file.text), checkedAt: Date.now() }
    try { localStorage.setItem(CACHE, JSON.stringify(snapshot)) } catch { /* applied for this page */ }
    applyDuatTokens(document.documentElement)
    window.dispatchEvent(new Event(UPDATE))
  })().finally(() => { pending = undefined })
  return pending
}

export function watchDuatTheme(): void {
  let lastCheck = duatCheckedAt() ?? 0
  const check = () => {
    if (document.hidden || !document.documentElement.hasAttribute('data-duat-layout') || !localDuatSource()) return
    const now = Date.now()
    if (now - lastCheck < CHECK_MS) return
    lastCheck = now
    void refreshDuatTheme().catch(() => { /* keep the last valid theme */ })
  }
  applyDuatTokens(document.documentElement)
  window.addEventListener('caprock-theme-mode-change', check)
  document.addEventListener('visibilitychange', check)
  window.setInterval(check, CHECK_MS)
  check()
}
