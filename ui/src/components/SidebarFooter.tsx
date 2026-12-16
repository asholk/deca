/**
 * The app sidebar's bottom block (.ai/04-ui.md § App sidebar footer): Send
 * feedback, then one row of Dashboard with two square buttons beside it — the
 * Pipeline view's mode and the theme — then Settings.
 *
 * The Pipeline button (owner, 2026-10-14, translated: "it feels like quick
 * access to the CI/CD page is missing"): a click opens the Pipeline — its own
 * pinned tab beside the Dashboard tab since 2026-10-15 — and from it, back —
 * as ⌘P does. Until
 * then the button cycled the bar's modes (Hidden, Bar, Full page); the bar
 * now has its own × and ⌘B.
 *
 * The theme button moved here from the Settings row, as its own square: the
 * Dashboard row gave up the width (same request).
 *
 * Mail has a row of its own above Dashboard (owner, 2026-10-14, translated:
 * "put it on the main screen as a button — in the left bottom too — and it
 * opens another system tab with its own key combo"): the envelope, *Mail*,
 * ⇧⌘M. It opens the Mail tab, or brings it to the front.
 *
 * Collapsed, the block is one row of icons, the same actions and the way back.
 *
 * Private modules (ADR-076) are square buttons at the end of the Settings
 * row — the initial on its accent tile, *Ops · ⇧⌘1* in the tooltip — and
 * columns after the theme in the folded row (components/ModuleButtons). They
 * were full rows above the brain card's neighbour until 2026-11-30 (owner,
 * translated: "Ops should move somewhere"). With no module, nothing changes.
 *
 * Its keys are named after what they open (owner, 2026-10-15, translated:
 * "bind shortcuts to the names"): Dashboard ⌘D (⌘0 still works), Pipeline
 * ⌘P (⇧⌘B before), the theme ⌥⌘P, which opens the picker from this button.
 *
 * The footer keeps shortcuts in the buttons' tooltips.
 *
 * The block is its own band under the sidebar's list, never over it: a
 * flex sibling after the list's scroll area, on a solid fill with a hairline
 * on top (`.app-sidebar-footer`, design/tokens.css), so the edge reads at a
 * glance in every palette (owner, 2026-10-15, translated: "there isn't a
 * clear enough boundary between the tools and what's above … its caption
 * can't even be seen"). The list scrolls inside its own area and ends above
 * the band, its last line whole when scrolled to the end.
 *
 * On a large database with Compress tool output off, a quiet line comes
 * first: *Database 2.5GB · compressing frees about 1.0GB*, both figures the
 * user's own (lib/compressHint, ADR-093). A click opens the switch in
 * Settings → Storage; × hides it for 30 days. Folded, it is the database
 * glyph with a dot, on a line of its own above the icons, the sentence in its
 * tooltip: a seventh column did not fit a 240px sidebar.
 */
import type { ReactNode } from 'react'
import type { SettingsSection } from '@/lib/router'
import { THEME_MODE_NAME, useThemeMode } from '@/lib/theme'
import { THEMES } from '@/lib/themes'
import { DASHBOARD_KEY, PIPELINE_KEY, THEME_KEY, THEME_MENU_EVENT, keys } from '@/lib/appkeys'
import { isMacPlatform } from '@/lib/appmode'
import { ThemeMenu } from './ThemePicker'
import { FeedbackButton } from './Feedback'
import { CompressHintIcon, CompressHintRow } from './CompressHint'
import { useCompressHint, type CompressOffer } from '@/lib/compressHint'
import { ChevronIcon, PipelineIcon, DashboardIcon, MailIcon, MoonIcon, SettingsIcon, SunIcon } from './AppIcons'
import { ModuleButton, useModuleList } from './ModuleButtons'
import type { ModuleInfo } from '@/lib/api'

export interface SidebarFooterProps {
  /** Folded to one row of icons; remembered by the sidebar. */
  folded: boolean
  onToggleFold: () => void
  dashboardActive: boolean
  onDashboard: () => void
  /** Mail in its own window (⇧⌘M); absent, no Mail row. */
  onMail?: () => void
  /** The Mail tab is in front. */
  mailActive?: boolean
  onSettings?: () => void
  /** Settings on the phone or Telegram section; absent: plain Settings. */
  onSettingsSection?: (section: SettingsSection) => void
  /** Opens the Pipeline page (⌘P); absent, no Pipeline button. */
  onPipeline?: () => void
  /** The Pipeline tab is in front. */
  pipelineActive?: boolean
  /** Opens a private module's route (ADR-076); absent, no module buttons. */
  onModule?: (hash: string) => void
  /** The dashboard is in front, so a module's route there is its page. */
  moduleActive?: boolean
}

/** Mail's key, in macOS spelling; `keys()` writes it for this OS. */
export const MAIL_KEY = '⇧⌘M'

export { DASHBOARD_KEY, PIPELINE_KEY, THEME_KEY }

/** Every button in the footer's icon rows: one size, one hover. */
const SQUARE = 'flex shrink-0 items-center justify-center text-fg-muted transition-colors hover:bg-[var(--app-row-hover)] hover:text-fg motion-reduce:transition-none'
/** A labelled 32px row: Mail, Dashboard, the two halves under it, Settings. */
const ROW = 'app-row flex h-[32px] min-w-0 items-center gap-2 rounded-[8px] border border-[var(--app-hairline-strong)] px-2 text-left text-[13px] text-fg'
/** The folded row's icons are as wide as their column and 32px tall. */
const ICON = `${SQUARE} h-[32px] w-full min-w-[28px] rounded-[7px]`

/** The folded row's glyphs, one size up from the rows' 15 (owner,
 *  2026-10-14, translated: "the icons can be one size bigger"). */
const GLYPH = 18

/** Pipeline and the theme share a row on macOS. */
export function splitModeRow(isMac = isMacPlatform()): boolean {
  return isMac
}

export function SidebarFooter(props: SidebarFooterProps) {
  const toPhone = () => (props.onSettingsSection ? props.onSettingsSection('phone') : props.onSettings?.())
  const hasBar = !!props.onPipeline
  const offer = useCompressHint()
  const { mods, activeId } = useModuleList(!!props.moduleActive)
  if (props.folded) return <FoldedFooter {...props} offer={offer} mods={props.onModule ? mods : []} activeId={activeId} />
  const split = splitModeRow() && hasBar
  return (
    <div data-sidebar-footer className="app-sidebar-footer grid shrink-0 grid-cols-[minmax(0,1fr)] gap-1.5 px-2 py-2">
      {offer && <CompressHintRow offer={offer} />}
      {/* Feedback on a labelled row of its own: on screen whatever tab is in
        * front, where the header's button is only on the dashboard. As a bare
        * icon beside Settings and the theme switch it read as a volume
        * control. */}
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1"><FeedbackButton variant="row" /></div>
        <FooterToggle open onToggle={props.onToggleFold} />
      </div>
      {props.onMail && (
        <NavRow
          data-mail-button
          aria-current={props.mailActive ? 'true' : undefined}
          aria-keyshortcuts={isMacPlatform() ? 'Shift+Meta+M' : 'Alt+M'}
          title={`Mail: every inbox in one place (${keys(MAIL_KEY)})`}
          onClick={props.onMail}
          icon={<MailIcon size={15} className="shrink-0 text-accent" />}
          label="Mail"
        />
      )}
      <NavRow
        aria-current={props.dashboardActive ? 'true' : undefined}
        onClick={props.onDashboard}
        title={`The dashboard, where you left it (${keys(DASHBOARD_KEY)}, or ${keys('⌘0')}); again: Home, at its top`}
        icon={<DashboardIcon size={15} className="shrink-0 text-fg-muted" />}
        label="Dashboard"
      />
      {/* Pipeline and the theme: two halves of one row, each with its name
        * (owner, 2026-10-14, translated: "move them onto a separate row and
        * split it into two parts — two buttons in one row, neat, so it's
        * clear what's there"). The theme on the right: its picker opens up
        * and to the left, over the main area (ThemeMenu keeps it whole).
        * Off macOS each takes a row (splitModeRow). */}
      <div data-mode-row className={`grid gap-1 ${split ? 'grid-cols-2' : 'grid-cols-[minmax(0,1fr)]'}`}>
        {hasBar && <PipelineButton active={props.pipelineActive} onClick={props.onPipeline!} labelled />}
        <ThemeButton className={`${ROW} relative w-full hover:bg-[var(--app-row-hover)]`} boxClassName="min-w-0" labelled />
      </div>
      {/* Settings as a row with its name, not a bare icon (owner, 2026-10-11,
        * translated: "I don't see Settings from here"). Phone, Telegram and
        * subscriptions are set up there. */}
      {/* The words "phone" and "Telegram" are links of their own, each
        * landing on its section; the row lands on the phone (owner,
        * 2026-10-13, translated: "I go in there and don't understand where
        * phone and Telegram are"). Buttons beside the row's button, never
        * inside it: a button in a button is invalid and one swallows the
        * other's click. */}
      {/* Private modules (ADR-076) as square buttons at the end of the
        * Settings row, never rows of their own (owner, 2026-11-30). */}
      {(props.onSettings || (props.onModule && mods.length > 0)) && (
        <div className="flex min-w-0 items-center gap-1" data-settings-line>
          {props.onSettings && <div className="min-w-0 flex-1"><SettingsRow onPhone={toPhone} onSettingsSection={props.onSettingsSection} /></div>}
          {props.onModule && mods.map((m, i) => (
            <ModuleButton key={m.id} m={m} index={i} active={activeId === m.id} onOpen={props.onModule!} className={MODULE_SQUARE} />
          ))}
        </div>
      )}
    </div>
  )
}

/** A module's square in the open footer: 32px, outlined like the rows beside it. */
const MODULE_SQUARE = 'flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[8px] border border-[var(--app-hairline-strong)] hover:bg-[var(--app-row-hover)] aria-[current=true]:border-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

function NavRow({ icon, label, ...rest }: { icon: ReactNode; label: string; title: string; onClick: () => void; 'aria-current'?: 'true'; 'aria-keyshortcuts'?: string; 'data-mail-button'?: boolean }) {
  return (
    <button type="button" data-nav-row {...rest} className={`${ROW} relative`}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  )
}

/**
 * Settings as a row with its name, not a bare icon (owner, 2026-10-11,
 * translated: "I don't see Settings from here"). The words "phone" and
 * "Telegram" are links of their own, each landing on its section; the row
 * lands on the phone (owner, 2026-10-13). Buttons beside the row's button,
 * never inside it: a button in a button is invalid and one swallows the
 * other's click. They give way first; then the key is left out.
 */
function SettingsRow({ onPhone, onSettingsSection }: { onPhone: () => void; onSettingsSection?: (section: SettingsSection) => void }) {
  return (
    <div className="app-row relative flex h-[32px] min-w-0 items-center gap-1 rounded-[8px] border border-[var(--app-hairline-strong)] pr-2 text-[13px] text-fg">
      <button
        type="button"
        data-nav-row
        onClick={onPhone}
        title={`Settings (${keys('⌘,')})`}
        className="flex h-full min-w-fit flex-1 items-center gap-2 rounded-[8px] pl-2 text-left"
      >
        <SettingsIcon size={15} className="shrink-0 text-fg-muted" />
        <span data-key-label className="flex-1 whitespace-nowrap">Settings</span>
      </button>
      {onSettingsSection && (
        <span data-key-give className="flex min-w-0 shrink items-center truncate text-[11px] text-fg-faint">
          <button type="button" onClick={onPhone} className="rounded-sm hover:text-accent hover:underline" title="Settings → Use on your phone">phone</button>
          <span aria-hidden>,&nbsp;</span>
          <button type="button" onClick={() => onSettingsSection('telegram')} className="rounded-sm hover:text-accent hover:underline" title="Settings → Telegram">Telegram</button>
        </span>
      )}
    </div>
  )
}

/** The folded block keeps the actions in one row of icons. */
function FoldedFooter(props: SidebarFooterProps & { offer?: CompressOffer; mods: ModuleInfo[]; activeId?: string }) {
  const toPhone = () => (props.onSettingsSection ? props.onSettingsSection('phone') : props.onSettings?.())
  const slots: [string, ReactNode][] = [
    ['feedback', <FeedbackButton variant="icon" className={ICON} iconSize={GLYPH} />],
    ['mail', props.onMail && <IconButton label={`Mail (${keys(MAIL_KEY)})`} onClick={props.onMail}><MailIcon size={GLYPH} className="text-accent" /></IconButton>],
    ['dashboard', <IconButton label={`Dashboard (${keys(DASHBOARD_KEY)})`} onClick={props.onDashboard}><DashboardIcon size={GLYPH} /></IconButton>],
    ['settings', props.onSettings && <IconButton label={`Settings: phone, Telegram (${keys('⌘,')})`} onClick={toPhone}><SettingsIcon size={GLYPH} /></IconButton>],
    ['pipeline', props.onPipeline && <PipelineButton active={props.pipelineActive} onClick={props.onPipeline} className={ICON} />],
    ['theme', <ThemeButton className={ICON} boxClassName="w-full" align="left" />],
    ...props.mods.map((m, i): [string, ReactNode] => [m.id,
      <ModuleButton m={m} index={i} active={props.activeId === m.id} onOpen={props.onModule!} className={`${ICON} aria-[current=true]:text-accent`} />,
    ]),
  ]
  return (
    <div data-sidebar-footer className="app-sidebar-footer flex shrink-0 flex-col pt-2">
      {props.offer && (
        <div className="flex px-1">
          <CompressHintIcon offer={props.offer} size={GLYPH} className={`${SQUARE} h-[32px] w-[32px] rounded-[7px]`} />
        </div>
      )}
      <div className="flex flex-wrap items-end gap-0.5 px-1 pb-1.5">
        {slots.map(([key, button]) => button && <div key={key} data-footer-action className="min-w-[28px] max-w-[48px] flex-1">{button}</div>)}
        <FooterToggle open={false} onToggle={props.onToggleFold} />
      </div>
    </div>
  )
}

/** What the Pipeline button's tooltip and name say. */
export function pipelineLabel(active?: boolean, isMac?: boolean): string {
  return active
    ? `Pipeline is in front — click to go back to where you were (${keys(PIPELINE_KEY, isMac)})`
    : `Pipeline: every pull request on its way — open, CI, merged, released — in its own tab (${keys(PIPELINE_KEY, isMac)})`
}

/** The Pipeline action appears as a row or an icon. */
function PipelineButton({ active, onClick, className, labelled }: { active?: boolean; onClick: () => void; className?: string; labelled?: boolean }) {
  const label = pipelineLabel(active)
  const tone = active ? 'text-accent' : ''
  if (labelled) return <PipelineRow label={label} tone={tone} active={active} onClick={onClick} />
  return (
    <button
      type="button"
      data-pipeline-button
      aria-current={active ? 'true' : undefined}
      title={label}
      aria-label={label}
      onClick={onClick}
      className={tone ? `${className!.replace('text-fg-muted', '').replace('hover:text-fg ', '')} ${tone}` : className}
    >
      <PipelineIcon size={GLYPH} />
    </button>
  )
}

function PipelineRow({ label, tone, active, onClick }: { label: string; tone: string; active?: boolean; onClick: () => void }) {
  return (
    <button type="button" data-pipeline-button aria-current={active ? 'true' : undefined} title={label} aria-label={label} onClick={onClick} className={`${ROW} relative hover:bg-[var(--app-row-hover)]`}>
      <PipelineIcon size={15} className={`shrink-0 ${tone || 'text-fg-muted'}`} />
      <span data-key-label className="min-w-0 flex-1 truncate">Pipeline</span>
    </button>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className={ICON}>
      {children}
    </button>
  )
}

/** Folds the bottom block to one row of icons and back; remembered. */
function FooterToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      title={open ? 'Collapse to icons' : 'Expand'}
      aria-label={open ? 'Collapse to icons' : 'Expand'}
      onClick={onToggle}
      className={`flex ${open ? 'h-[26px] w-[26px]' : 'h-[32px] w-[22px]'} shrink-0 items-center justify-center rounded-[6px] text-fg-faint transition-colors hover:bg-[var(--app-row-hover)] hover:text-fg motion-reduce:transition-none`}
    >
      <span className={`flex transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : '-rotate-90'}`} aria-hidden>
        <ChevronIcon size={11} />
      </span>
    </button>
  )
}

/** Opens the theme picker: hover a palette to try it, click to keep it;
 *  ⌥⌘P opens it from anywhere (THEME_MENU_EVENT). `labelled`: the palette's
 *  name beside the sun or moon. */
function ThemeButton({ className, boxClassName, align, labelled }: { className: string; boxClassName?: string; align?: 'left' | 'right'; labelled?: boolean }) {
  const { mode } = useThemeMode()
  const light = THEMES.find((t) => t.id === mode)?.theme === 'light'
  const size = labelled ? 15 : GLYPH
  const tone = labelled ? 'shrink-0 text-fg-muted' : undefined
  const menu = (
    <ThemeMenu label={`Theme: ${THEME_MODE_NAME[mode]} (${keys(THEME_KEY)})`} placement="up" align={align} className={className} boxClassName={boxClassName} openOn={THEME_MENU_EVENT}>
      {light ? <SunIcon size={size} className={tone} /> : <MoonIcon size={size} className={tone} />}
      {labelled && <span data-key-label className="min-w-0 flex-1 truncate">{THEME_MODE_NAME[mode]}</span>}
    </ThemeMenu>
  )
  return labelled ? <div className="grid min-w-0">{menu}</div> : menu
}
