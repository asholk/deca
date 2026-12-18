# DECA

The folded D in `assets/deca-icon.png` is the in-app logo, browser icon and
source for the multi-size `assets/deca.ico` shared by the Windows
executable, installer, window and tray.

This is a separate Rust workspace for running agents through the standalone
DECA daemon. On Windows, the executable opens its own Tao window with
the system WebView2 hosted by Wry. Cargo embeds the interface and the terminal
renderer. It requires no build of the original TypeScript dashboard.

Scroll upward to fetch older pages in primary, adjacent and subagent chats.
The earlier-events button also works when a page fits entirely on screen.
The viewport and one screen on either side stay ready for rendering.
Distant items retain their layout, and media players remain mounted.

## Open the workspace

Build the standalone daemon with `make deca-daemon` from the repository root.
Put it beside the DECA executable or set `DECA_DAEMON_BIN` to its absolute
path. `CAPROCK_RUST_DAEMON_BIN` remains a desktop override for existing
launchers. Run the workspace from the repository root on Windows. The desktop
executable requires WebView2 Runtime.

```powershell
cargo run --manifest-path caprock-rust/Cargo.toml --locked
```

The Windows window layers a transparent WebView2 over the compositor's
accent blur. The native frame keeps its transparent surface when that
effect is unavailable. Glass chats retain the transparent window backing.
Messages, operation cards and selected navigation rows use a palette-based
translucent tint with stronger local backdrop blur. Desktop popovers have
their own tint and blur the workspace beneath them. Opening a popover leaves
the native backdrop and the window transparency in place. Both Glass presets
use one neutral window tint with no gradient overlay. Both materials use neutral surfaces, buttons, tabs,
icons and outgoing messages. Appearance lists neutral values and seven
editable technical colors for status, providers, code, diffs and ANSI output.
Each preset stores its own overrides. The five samples mix each color with
the panel. A warning marks text contrast below 4.5:1 against that panel.
Glass Light uses pastel technical swatches for accents and status badges.
It derives a legible foreground ink when a custom swatch is chosen.
Roboto Variable is bundled
locally under the [SIL Open Font License](web/vendor/roboto-OFL.txt).
Glass desktop popovers and dialogs use a rounded cutout to reveal the native
window backdrop beneath the active panel. Floating panels use a translucent
black or white tint in Glass and a solid surface in Paper. The panels keep
the window's configured transparency and blur.
The sun or moon in the title bar
switches themes without reloading the session or terminal. The moon and sun
over layered glass identify Glass Dark and Glass Light. Each saves its own
transparency and blur. Glass Dark defaults to 10% transparency and keeps the
previous shared settings when upgrading. Glass Light starts at 24% transparency
and gives navigation a light tint for legibility over dark backgrounds.
Paper Dark and Paper Light use their matching Glass palettes with opaque
surfaces, serif text and no blur. Existing Glass color overrides are copied
to the corresponding Paper preset once when upgrading.
The title bar switches lightness within the selected family. Returning to Glass
restores the saved transparency and blur. Square tabs use a tinted fill without
an underline, a framed terminal switch and an always visible close control.
Chat icons use black paper silhouettes on white discs with a provider badge.
The inspector toggle is the last app control before the window buttons.
The frameless shell disables the native undecorated shadow so the WebView can
blend with the desktop. The top bar's **Window appearance** button opens
four theme icons, Glass background transparency, animations and motion pace.
Transparency ranges from 0% to 100%. Existing Glass blur profiles remain in
effect and default to Strong. Technical colors are available in Settings →
Appearance. Windows controls the blur radii beneath the window tint. Theme and
appearance preferences are saved in the desktop WebView profile. The desktop
window uses one edge-to-edge rectangular DWM backdrop at every window size.
Drag the title strip to
move it, resize from an edge, or press **F11** for fullscreen. The grouped sidebar
puts the agent action and workspace search above the projects and sessions.
The computer selector and settings sit below the scroll area. Search with
**Ctrl+K**. The desktop hotkeys plugin (Settings > Keyboard shortcuts)
uses **Ctrl+T** to start, pause or resume dictation in the current column,
**Ctrl+Shift+M** to focus its composer and **Ctrl+B** / **Ctrl+Shift+B** to
toggle the left / right panels. These four bindings can be changed or
disabled locally. The plugin leaves terminal keystrokes to the shell. The WebView profile remembers the theme and collapsed groups.
The interface defaults to Russian and the settings switch between Russian
and English. Settings include phone pairing with a locally generated QR
code and direct or linked Telegram bot setup.
Chat messages and the message field use opaque surfaces in all four presets so
their text stays readable at any window transparency.

DECA starts `deca-daemon up --no-open --no-hooks` for its own data directory.
The daemon keeps running when the workspace closes. The default profile uses
the OS configuration directory's `deca` folder, loopback port 22779, and a
separate autostart registration. `DECA_DATA_DIR` selects another DECA profile.
The desktop and native MCP require a runtime record marked as DECA. They
ignore `CAPROCK_DATA_DIR` when choosing a managed profile. Autostart passes
`DECA_DATA_DIR` to the standalone executable, and its credentials are kept
in that profile's private files.
`CAPROCK_RUST_DAEMON` selects a separately managed loopback HTTP address and
disables startup management for that connection. During migration, this
explicit setting keeps sessions on the existing daemon visible in DECA
Desktop.

**Settings → Startup → Open DECA at Windows sign-in** registers the current
desktop executable under the current user's Windows Run key. Keep it at
a stable path. Disable this option before moving to another installation.
The desktop option is only available in the native Windows app. It has no
effect on the daemon's independent sign-in registration.

**Settings → Startup → Start the daemon at sign-in** controls the same
per-user service as `deca-daemon service install` and
`deca-daemon service uninstall`.
On Windows the service runs after sign-in, even with DECA closed. It uses the
Startup folder, just like regular Caprock. The setting reads the actual OS
registration and reports registration errors in Settings.

The middle title-bar button and double-clicking the drag area switch between
maximized and normal bounds without hiding the window. Glass keeps its
configured backdrop across both sizes. Maximized windows keep the invisible
resize frame inside the work area so acrylic samples stay on the display.
Restoring re-enables resizing while keeping the custom title bar as the
only window caption, including after a focus change. Windows controls the frame transition.
The transparent host discards old pixels on both growth and shrink and
refreshes the web surface on maximize and display scale changes.
With motion enabled the desktop briefly blurs the workspace as text reflows.
Windows captures a single 52 px blurred frame without a separate entry
animation. The overlay fades over 145 ms after
the first resized frame without changing the Glass preset. If a maximized window's stored normal
bounds match the entire work area within two pixels on every edge, startup
uses centered 80% bounds for Restore. Other saved rectangles are preserved.

Claude chats show queued messages above their own composer. Send now targets
one queue ID, leaving the other rows in order. Cancel removes just that
queued message without interrupting the current turn. For ordinary text during a
busy turn the updated daemon uses Claude's Ctrl+X then Ctrl+S on Windows
as separate key events and Ctrl+Enter elsewhere. A partial redraw can omit
the input borders. In that case DECA checks the cursor at the empty prompt
and checks for dialogs before typing. Confirmation retries
the same submit shortcut without pasting the message again.
Answer permission and question prompts before sending.

On Windows the title-bar close button hides the desktop in the notification
area when its icon is available. Click the icon to restore the window.
The hidden window retains acrylic and hides its WebView. Restoring from the
tray or a second launch clears the backing surface before showing the same
transparent WebView with its current page and tint.
When shrinking a window, DECA discards old frame pixels and repaints
the embedded view at its new size while retaining the Windows animation.
Alt+F4 also hides it. Choose Close in the icon's context menu to quit. The desktop restores the normal
rectangle before maximizing on the saved monitor's work area. Windows
applies the size difference when the destination is larger than the primary display.

On Windows, launching the desktop again brings its existing window to the
front, restoring it if minimized. The same executable and workspace port
identify the window. Phone and `--serve` launches stay independent.

`CAPROCK_RUST_PORT` changes the workspace port, which defaults to 22777.
The desktop starts and stops its loopback workspace with the window.
To run the development workspace in a standalone browser, pass `-- --serve`
to Cargo and open the loopback address. This is also the default on other
operating systems. The HTTPS paired service is selected by
`CAPROCK_RUST_PHONE_ORIGIN`.

## Alfred

Codex and Claude Code use the same [launcher](alfred/deca.py) and
[skill](alfred/SKILL.md) in the Alfred workspace. Both MCP registrations call
`python deca.py mcp`. Their UserPromptSubmit hooks call `python deca.py hook`.
The launcher uses `DECA_DAEMON_BIN`, the installed DECA executable, or the
absolute path recorded in the workspace's `.deca-daemon-path`. The two skill
discovery folders point to the same skill directory.

The shared hook reads a compact, timestamped page of sessions, projects and
Telegram status and bindings from the selected daemon before each prompt.
Incomplete pages appear under `more`, and unavailable sections under
`errors`. MCP `context` and `deca-daemon context` provide search and include
ended sessions on request. The snapshot reads recorded daemon state.

For the transition, `DECA_OBSERVE_PROFILE` or the workspace's
`.deca-observe-profile` can explicitly select the working Caprock profile
for snapshot reads. The snapshot reports `source: migration_observer`. A
configured `DECA_DATA_DIR` selects standalone DECA and takes priority.
Project writes, session creation and hand-overs always require the
standalone runtime. Use the existing Caprock path for those operations until
the handoff.

The local `deca-daemon operation` command accepts a named operation and JSON
arguments on stdin. The operations are `create_project`, `rename_project`
and `start_session`, with the same validation as the MCP tools. The paired
Telegram owner's `/projects`, `/project_create <absolute parent> | <name>` and
`/project_rename <ID> | <name>` are dispatched directly by the Telegram
bridge. Ordinary text is handled by the agent. Neither client hook executes
operations from submitted text.

In Codex, trust the Alfred workspace and approve the DECA hook under
`/hooks`. In Claude Code, trust the workspace and approve the project MCP
server. Check both in fresh client sessions after switching the daemon.

## Windows profile handoff

An in-place handoff retains the SQLite database, project roots, recorded
session IDs, terminal holder registry, and phone and computer pairing files.
It preserves the legacy port and relay identity as well. Choose a maintenance
window. The new daemon refuses to start on a profile whose Caprock daemon
answers, and does not shut it down to take the profile.

1. Record the current port, owned sessions and Telegram holder. Confirm that
   remaining active sessions use persistent PTY holders. Finish any session
   whose terminal lives in the daemon process.
2. With the owner's approval for the maintenance window, exit the old desktop
   supervisor, disable its autostart, and stop the old daemon cleanly. Make a
   private backup of the entire offline profile. Keep the existing directory
   in place. A live database file on its own can omit committed WAL entries.
3. Set `DECA_DATA_DIR` to that existing profile before starting the new
   daemon and desktop or opening Alfred independently. Run
   `deca-daemon up --no-open --no-hooks` with that environment and omit the
   desktop's `CAPROCK_RUST_DAEMON` override. Register DECA autostart for the
   same profile when ready.
4. Compare the project and session IDs, reconnect terminal holders, check
   Telegram through the existing holder and check the existing phone pair.
   The native Caprock iPhone app uses its existing pairing and relay
   protocol. Verify reconnect, Viewer reads and an approved Controller
   action on the physical phone. Remove the Alfred migration observation
   pointer and retire old client registrations after the DECA path works.
5. To roll back, first stop DECA and keep a copy of the state it wrote. Use the
   original executable with the original profile if it accepts the database
   schema. If it needs the offline backup, preserve the current files before
   restoring it. Never run both daemons against the same profile or run a
   copied phone/computer identity or Telegram bot concurrently.

macOS credentials kept only in the Caprock login keychain must be configured
for DECA separately. On Windows the profile-local credential files stay in
place with the rest of the profile.

## First workspace slice

- **New agent.** Pick the computer, project, working folder, installed backend,
  model, reasoning effort and permission mode. Choose an existing worktree or
  browse folders on the selected computer. The Windows desktop uses the
  system directory picker for local folders. Remote and phone browsing
  remain subject to the selected daemon's restrictions. The compact picker
  remembers the last agent and keeps optional settings under Advanced
  options. Claude Code supports a subagent
  model. Codex supplies its own model catalog and owns subagent configuration.
  Kimi runs through Claude Code using a Kimi subscription configured on the
  selected daemon. Kimi uses the provider’s subagent model.
- **Projects and computers.** Browse by team, filter by name, folder or
  open session and use the session pills to jump into a chat. The plus
  button beside Unpin in each sidebar project row opens New agent with
  that project and its root folder selected. Pick a project to slide its
  sessions over the names and keep the icon rail in place. Back restores
  the list at its previous position. Drag a pinned project, group or chat
  to the bin at the bottom of the sidebar to unpin it. This keeps all
  files, sessions and Telegram delivery routes.
  Manage projects includes No project, Recent sessions and Archived sessions.
  The sidebar counts working projects among pinned projects only.
  Cards reuse the workspace snapshot from the SQLite-backed daemon.
  Session views and galleries load additional history on demand. Search
  covers the entire loaded index, with results shown in batches of 50. The agent starts only on
  confirmation. Edit reveals name
  and team controls. The sidebar counts projects with at least one working
  session against all projects, including hidden ones. A plus after the
  working count marks a lower bound if the active session list is incomplete.
  Drag a project card to the sidebar to pin it. Use the star to toggle
  the same local preference. Switch between project cards, the shared
  folder list and sessions with links back to their projects. The desktop
  index requests up to 2,000 recent sessions and merges active sessions.
  Descriptions, extra folders, icons, pinning and order stay on this computer.
  The local desktop project list starts empty. Pin projects manually in
  Manage projects. Creating a project or starting a session leaves it unpinned.
  The plus next to Projects opens an existing folder or creates a new
  folder with optional Git initialization. Delete project on a card removes it from the list
  after confirmation and preserves files and sessions. Drag a chat tab
  onto another tab in the same group to swap both tabs and their columns.
  Double-click a named group to edit its name and divider color. Choose
  Default to reset. Inactive groups show their colors along the top.
  The selected group's line spreads across the work area below the
  header, stopping at the sidebar, then traces the chat dividers. Drag the right edge of the desktop
  sidebar to resize it. The saved width survives collapse and restart.
  Telegram session creation and recovery icons show their action on hover.
  Link a computer with its pairing link, then
  rename or forget the connection. Approve a pending computer on the target
  computer where the pairing link was made. DECA checks linked computers on
  connect and when you press Refresh. The computer selector and Computers
  page show the daemon's latest connection result.
- **Telegram sessions.** The Windows Telegram rail shows the local Orbit
  first name and initially linked groups. Drag a group, chat or single
  topic onto the sidebar or choose Pin to sidebar in the three-dot menu.
  Pinning does not change delivery. A personal chat shortcut opens a local
  session only. Forum topics can be linked through Alfred after confirmation.
  An unavailable manager offers Restore when resumable, otherwise Create.
  New sessions started here use Telegram/<chat ID>/<thread ID> inside the
  configured default directory or home. General uses thread 1. Supported
  CLIs receive the common Telegram root as an additional working directory,
  allowing access to sibling folders. Existing sessions keep their own paths.
  Manage Telegram opens one full-size tab.
  Create a group or check Alfred in the same workspace. The Session
  column shows full display names for linked managers and workers.
  Pick a running session, create one or restore a resumable session
  from the destination row. Review the link separately before confirming.
  Closing the workspace discards unfinished forms. The account header
  survives refreshes. The folder snapshot lasts up to 15 seconds. Refresh
  requests new data. Alfred membership checks share a bot lookup across
  batches of up to 12 groups. Writes recheck the live destination.
  Open the three-dot menu on a group or topic for Telegram actions,
  including Alfred setup on groups. Session shortcuts stay visible.
  Bot membership and
  topic rights are checked separately before linking. Already added starts
  with Alfred routes and rechecks membership in Telegram. An administrator
  can grant topic rights separately from inviting the bot. Topics appear directly below groups.
  Archiving a chat affects Telegram. Archiving a topic hides it locally in
  DECA only. DECA previews changes and accepts one exact approval from the desktop window.
  The local preview worker prepares confirmations from the encrypted cache.
  The network worker reuses its Telegram connection for up to two idle minutes.
  The write path checks the target again and requires a fresh confirmation
  if the displayed details change. Failed writes are never replayed automatically.
  Delete or leave requires unlinking affected sessions first.
  Create group opens a confirmed private forum.
  Link session browses folders, archived chats and forum topics. Search
  spans folders. Only forums accept bindings. DECA confirms new visible
  commands and permission changes separately. The desktop adapter caches
  dialog metadata and thumbnails under the Orbit profile using Windows
  DPAPI for reuse within 24 hours. Refresh retrieves a new snapshot.
  Settings > Telegram groups Alfred bindings by chat.
  Search by group, topic or session and compare manager and worker links
  with local activity. History records previously observed links on this
  computer, including moves between topics. It excludes binding tokens.
  Unknown connectivity does not count as a disconnection.
- **Continue Codex.** On the local desktop, use Continue beside an eligible
  ended conversation under Recent sessions or in its header. The daemon
  checks the saved thread and folder again and resumes without sending
  a prompt or forking. Empty conversations cannot be resumed. Archive
  moves an unavailable ended session out of Recent into Archived sessions.
  This reversible view stores IDs, labels and agent types locally per
  computer. It never deletes daemon history or stops an agent.
- **Project folders.** Click a project to enter its session list. Folders
  and icon saves an icon and up to 32 folders in local desktop preferences.
  Choose a project folder as the initial directory. Additional directories
  are passed via native --add-dir flags. Claude Code uses restricted mode
  without shell tools. Codex uses workspace-write with approvals set to
  never. This limits command writes, not reads of external files on Windows.
  These options apply to new project launches, not existing sessions or
  separate services. Antigravity requires a non-project launch.
- **Sidebar views.** Switch between Projects and Telegram in the first rail.
  On the managed desktop, Link session assigns a free local session to a
  new bot topic, General, or a linked topic after explicit replacement.
  The chain beside a manager disconnects its exact route after confirmation.
  Previously linked lists the last group and topic observed on this device
  for each disconnected manager. It stores no binding credentials. To reuse
  an unlisted topic, send the displayed manager command inside that topic.
  Telegram lists groups by name. Pick one to keep its avatar rail beside
  the group's chats. Back restores group names. Search matches group,
  topic and session names. The selected computer supplies one manager
  per topic, labeled with its Telegram name. The third level contains local
  workers where available and live subagents reported by that manager's
  session. Select a subagent for a read-only view of its recent calls.
  A manager opens the same tab from either section. The holder checks
  Telegram group names at most once per minute per group and also learns
  them from owner messages. With legacy holders the local desktop can use
  telegram-titles.json in the active profile, a map from linked chat IDs to
  titles. Server titles take priority. The optional profile file
  telegram-avatars.json maps linked chat IDs to base64 JPEG or PNG thumbnails. The first rail uses 38 CSS pixel icons centered on the same row as
  the 42 CSS pixel group, project and session icons. The rows show
  the session title, recent activity or role, and status. An orange pixel crab for Claude
  or the [original Codex companion](https://persistent.oaistatic.com/codex/pets/v1/codex-spritesheet-v4.webp) from OpenAI shares one badge with the version number if known.
  Hover for the full model name. See `tools/alfred-avatar` for the local circle generator.
  These caches are outside the distribution. Rows show the group photo
  or a people icon. Project icons stay visible during navigation. Telegram
  group rows are indented under the section heading. Linked session icons
  combine a topic glyph with the agent badge. Hover for three vertical dots
  and drag anywhere on a row to sort siblings. The desktop remembers the
  order of modes, groups, topics, workers and project sessions per computer.
  The local desktop also shows a direct Alfred shortcut beside the groups when
  an owned session matches the local Alfred binding or latest accepted direct
  turn. It opens the private session without creating a topic or publishing.
  Projects and Telegram switch immediately. Group labels stay in place as the
  session drawer covers them from the right edge to the fixed icon rail.
  The drawer travels linearly in 100 ms in either direction, independent of
  motion pace. The labels start 4 px beyond the shared 60 px rail boundary.
  Back reverses the motion and uncovers the labels. Managers stack at the top
  with their workers indented directly below them. An expanded list scrolls its own pane just enough
  to reveal new content while keeping the heading visible. At the end of a
  chat, expanding the last group keeps the bottom in view. Manual input stops
  the automatic scroll. Glass Light and Glass Dark distinguish sent messages
  with a tinted surface and a uniform outline. Chat history, replies, sent messages and media cards
  appear immediately in every column. Polling updates changed rows in place,
  retaining expanded operations and playing media across tool completion
  and final replies. Playback suspends automatic following. Motion pace is local and defaults to Smooth. Brisk scales timed
  motion by 0.72 and Relaxed by 1.26. Press feedback stays immediate.
  At Smooth pace, timing follows what changes on screen.

  - Settings open and switch sections immediately. Motion controls update
    the workspace preference without animating the theme picker.
  - Operation groups and ClickUp messages open at their final height without
    a transition. Sidebar lists move as a unit for 48 ms at Smooth pace.
    Reduced motion skips the movement.
    Hover previews move from their anchor in 320 ms. Image zoom starts at
    the thumbnail when its dimensions are available.
  - Both desktop side panels push the chat layout over 100 ms linearly
    without fading. Dialogs take 640 ms. The appearance menu opens immediately. Reordered rows travel from their previous positions.
    Near the end of history, Jump to latest uses native smooth scrolling.
    Long jumps and reduced motion skip scrolling through intervening text.

  Animations default to On in the Windows client and Follow system in the browser.
  Choose On, Follow system or Off in Appearance. This preference stays local
  and never changes Windows settings.
  This desktop decoration leaves Telegram topics and agent settings intact.
  The phone role has no Nexus listing.
- **Teams and Nexus.** Create a team and assign projects from the Projects
  page. Assigned projects appear together in the sidebar. In New agent,
  choose a linked Nexus topic or create one in a known group. The holder
  marks the session as its manager. Team and manager prefixes are retained in the saved
  session name and omitted from DECA and Telegram labels.
- **Tool groups.** Project management, project editing, agent launch,
  Telegram actions, the gallery and image previews open in dedicated
  groups. Switching away keeps the working view. Closing the active
  tool returns to the previous group. Native file selection stays with
  the operating system.
- **Media and files.** Use the gallery icon in a session tab, a project card or
  an open Telegram group. A session gallery opens on that session and checks
  older transcript pages automatically. The source selector can scan the
  recorded file references of any project on the session's computer. Topic menus scope the gallery
  to linked sessions. It indexes recorded file references from top-level
  messages and operations, deduplicating by computer and path. Search and
  filter by image, video or document. Load more history in batches or
  index the remaining history until stopped. Closing the window cancels
  pending reads. A reference can outlive the file. Normal preview and file
  access restrictions still apply. The gallery packs variable-height cards
  in reading order. Nearby local text cards request at most 2 KiB from the
  session folder and display up to 360 characters as plain text. Binary files
  and archives get type icons without unpacking or executing them.
- **Separate windows.** In the Windows desktop app drag a named chat
  group containing chats out of the group lane. Follow the cursor hint
  beyond the window edge and release to detach, or press Escape to cancel. Move the
  secondary window between monitors using its title bar. To return it
  to a specific position, drag its group name onto the primary group lane
  and release at the insertion marker. Canceling keeps the window open.
  Closing the
  window returns the group to the primary workspace and keeps sessions
  running. The windows share the existing local server.
- **Optional desktop features.** Settings > Plugins lists local dependencies.
  The master switch preserves individual choices. Save drafts before
  reloading to apply changes. Disabling features stops their DECA controls
  and associated polling. Existing sessions, shared services and installed
  software remain intact. These preferences are not an access boundary.
  The Windows owner can install missing Codex and Claude Code with WinGet
  and download verified voice files with PowerShell. Other dependencies
  use setup instructions. Install the core daemon before starting DECA.
- **Incremental source setup.** In `web/plugins.js`, set
  `enabledByDefault` to `new Set([])` for a minimal profile. Add keys
  one at a time, for example `new Set(['codex', 'hotkeys'])`, then build
  with `cargo build --locked --release` in `caprock-rust`. The available
  keys are defined in `features`. This changes runtime defaults, not which
  files are compiled. Explicit choices in the local WebView profile
  (`deca.plugins.v1`) override build defaults. Kimi requires the Claude
  binary. Telegram and Orbit Media share the Orbit CLI.
- **Voice plugin.** Run ./install-voice.ps1 in PowerShell to install the
  optional [TinyASR](https://github.com/dkaraush/tinyasr/tree/fe093cb214523821999dc66caca0a5ba0d87c07e)
  worker assets, Russian model and VAD beside the desktop executable. The
  installer verifies SHA-256. The engine and models are GPL-3.0-or-later.
  Review the upstream redistribution terms before shipping a combined build.
  The microphone starts after the model loads and the user grants access.
  Processing stays local. A 16 kHz mono stream feeds a worker every 100 ms.
  Recording replaces the controls inside the same composer and preserves
  the draft. A red border and a matching blinking dot beside the timer
  indicate live capture. With motion off the dot stays solid.
  The solid white microphone folds into a speech bubble with a waveform for voice.
  The plain paper plane sends text. Stop fades in separately. The same
  30 px buttons and 20 px icons are used in both modes.
  Both modes share one textarea. Dictation inserts at the caret or replaces
  selected text. Pause to edit, then use the microphone with a plus to add
  another segment. Voice delivery joins audio in capture order. Returning
  to text preserves edits, including an empty field. Successful delivery
  clears the submitted draft.
  Enter sends text and Ctrl+Enter sends audio during recording.
  Escape pauses capture and another Escape discards only the audio. Close
  releases the microphone immediately and folds back to the draft. Partial
  updates reveal changed text over 500 ms using only Russian and English
  letters when motion is enabled. Only the
  finalized transcript or its edited version is sent. Close, Pause, Send voice and Send text are visible
  from the start. Send during capture flushes the last samples and waits for
  final recognition. Pause puts the player between the microphone and send
  buttons. The speaker switches the seek bar to a local playback volume
  slider. Its saved level affects neither system volume nor sent samples.
  Direct sending keeps the red panel visible through transcription and
  sending without showing playback. It closes on acceptance and restores
  the editable draft on failure.
  A failed send restores the editable recording for retry. Text works across paired machines.
  On Windows, dictation waits for the playback helper to confirm the 5% cap
  before opening the microphone. Capture has no audio output and requests
  echo cancellation with automatic gain disabled. The microphone track stops
  before playback levels are restored.
  Pausing or ending capture restores previous levels unless adjusted manually.
  Voice sends a local WAV path and transcript to an owned local session.
  Sent audio remains under the profile's voice directory. A failed queue
  request can also leave a recording there. Recordings stop after ten minutes.
  Switching the active session cancels an unsubmitted recording.
- **Unreal builds.** The desktop starts one local Windows sampler on demand.
  It checks native or dotnet UBT and AutomationTool processes every two
  seconds. Only counts from a matching UBT log are shown. These are action
  counts, not time estimates. The previous result comes from the default
  UBT log. Packaging can show both its parent and its compilation process.
  No command lines or paths are returned. The owner-only loopback endpoint
  `/api/unreal` accepts `?wait=true` to wait for idle for up to 45 seconds.
  Run `./unreal-status.ps1` from PowerShell for JSON, or pass `-Wait` to
  continue waiting while builds run. Exit 2 means unavailable, never idle.
  This is observational. Keep the pre-build process guard and UBT mutex.
  Run `tests/unreal.test.ps1` to check detection without launching Unreal.
- **Document links in replies.** A standalone Markdown file link to an archive,
  document or audio file becomes a local card in desktop history. A matching
  path on the next line is shown at the top of the card. Icon buttons open
  the file, reveal it in Explorer or copy the file. Click the path to copy it. Open actions require a file in that session's
  folder. Existing messages are rendered using the same rules.
- **Update history.** The desktop bell shows release notes and marks the newest
  entry seen on opening. For each user-facing desktop change, add a
  `User-Visible: ...` Git trailer with one or two short sentences describing
  the feature for users. Add its Russian translation to web/i18n.js.
  Cargo embeds only these opt-in notes from the last 100 matching commits
  plus curated history. It never ships arbitrary commit bodies.
- **First run.** On a new Windows desktop profile the setup guide opens
  before connecting to Orbit Core. Choose which components to install,
  skip optional steps or return to the guide under Settings > Plugins.
  Start Orbit Media opens a dedicated terminal if the local service is
  unreachable and checks the service before reporting success.
  Orbit CLI, Orbit Media and Codex have separate installation steps.
  Connect only the providers you need. ArgoLink accepts an HTTPS server
  address for browser sign-in. The fal.ai step stores a key through Orbit
  Media and respects environment overrides. Tripo Studio uses Codex OAuth
  and Studio credits. Its sign-in registers the official MCP endpoint on a
  fresh computer and preserves conflicting or disabled registrations. The
  separate Tripo model route through fal.ai uses fal.ai credits.
  Each plugin card has a How it works section with its data and setup
  requirements. See the [installer guide](installer/README.md).
- **ClickUp.** The bundled widget in `web/clickup.js` owns the inbox,
  read state, replies and polling. Its original-item links open in the
  Windows default browser with the task and thread URL intact.
  An optional Windows owner profile file next to window.json,
  clickup.json, contains a single SSH destination field named destination.
  The client uses noninteractive OpenSSH with host verification and the
  existing relay credentials on the server. It polls every 30 seconds while
  visible, matching only delivered topic IDs. Up to 100 entries stay in
  memory. Only read IDs are stored locally. Reconstructed content reflects
  the current ClickUp item and can differ from the original notification.
  In Telegram management, use the three-dot menu beside an open topic
  in the configured forum to redirect new ClickUp notifications. The
  desktop checks the topic against Telegram and compares the previous
  route before writing. General and closed topics are excluded. Confirmation
  restarts only the ClickUp relay and verifies the active systemd route.
  Previously queued events keep their original destination. The relay host
  must allow the SSH account to read its service credentials and, for changes,
  update route.json and restart deca-clickup-telegram.service.
  Cards show the author, task, list and message when available. Click a
  card or press Enter on it to move it from Inbox to Read. Expanding a long
  message marks it read upon collapse, tab change or dismissal. Both feeds open
  below their toolbar icons. ClickUp opens on Inbox each time. The desktop
  feed blurs the workspace beneath the header and scrolling list together.
  Reply from a card using Send. The relay rechecks the delivered receipt,
  destination and account before sending plain text. Replies to threads
  stay in the thread. There is no automatic retry after uncertain delivery.
  The phone and unconfigured profiles cannot read this feed.
- **Desktop restart.** DECA records the display identity, its origin, normal
  window bounds and maximized or fullscreen mode after a move or resize
  settles, on tray hide and at exit. Changing the primary monitor preserves
  the offset on the saved display. Older files and unavailable displays
  use Windows placement recovery. A minimized window reopens in its previous
  visible mode. After connection, the Windows client restores the active
  tab and group, parallel columns, the inspector, the Telegram
  group or projects browser, and the last settings or management page.
  A live terminal is reopened only if the session still permits it. The
  client never starts an ended agent automatically. After a Windows reboot,
  the daemon recovers interrupted owned sessions and reopens unused Claude
  and Codex slots under their original IDs. Windows checks each affected CLI
  once before launching its sessions. Codex uses the stable release manifest.
  Claude checks its configured channel. Errors appear in affected chats and
  recovery continues with the installed version if possible.
  Up to 200 expansion keys
  per session are stored locally without messages, commands or drafts.
  Activity descriptions follow the interface language. File names, commands
  and custom task descriptions retain their original spelling.
- **Settings.** The workspace remembers the last settings section.
  The desktop navigation rail shows signed-in Claude and Codex accounts on
  the selected machine. The rail keeps the section shortcuts and account
  limits visible when the rest of the sidebar is collapsed. The rings use
  the theme's technical colors and show the lowest remaining percentage
  across unexpired five-hour and weekly windows. A dashed ring means no
  current measurement. Hover or focus for each reset time and balance.
  Desktop account readings are cached for one minute.
  **Antigravity** runs the official Google CLI in the desktop terminal.
  On Windows install agy from https://antigravity.google/docs/getting-started/
  and run `./register-antigravity.ps1` with Orbit running. Use `agy login`
  to sign in and `agy login --status` to check the local account. The Windows
  Settings > Subscriptions card shows the CLI version and sign-in status,
  starts Google login, and lets you customize the account and tab labels.
  It rechecks on focus or via Check CLI. A successful login triggers a
  model-list check without submitting a prompt. If the browser callback
  fails, use Sign in with a code and enter the code only in the agy console.
  DECA discards account and model output. New agent
  starts agy in the selected folder, optionally with an interactive prompt.
  Google handles model selection and permissions. Use `agy --continue` or
  `agy --conversation ID` from a shell to resume saved work. The desktop
  mascot is original to DECA. Native chat event parsing is unavailable.
  **Subscriptions** lists local Claude Code and Codex sign-ins from
  the active daemon profile. Existing sign-ins in that profile appear
  automatically. DECA does not copy account files from another installation.
  Each dial shows up to five accounts. Additional accounts continue on
  the next dial down the rail. Rings fill clockwise in sequence unless motion
  is disabled. Ring position orders them from outside in on each dial. Hover a ring or its card to
  highlight the pair. Tab abbreviations are independent.
  At 25% the meter turns amber and at 10% it turns red. Dashes mean no data.
  Main and additional profiles have individual login and status controls.
  Windows starts the selected vendor login directly and refreshes account
  status when it exits. A new profile has a separate configuration folder.
  Expand Sign-in command for the manual fallback in a fresh terminal.
  Management is local to the desktop owner.
  Make default changes future sessions only. New agent lets you override
  that choice for one session. Kimi keeps its separate provider selection.
  Preview Light and Dark in Appearance, or collapse the sidebar. Browser storage
  remembers appearance. General settings save the default folder, default
  permissions, memory and update checks in the daemon.
- **Sessions.** The start screen lists up to four recent sessions with their
  agent, model when available and current status. The reader shows recorded public messages and labels final
  replies when the daemon identifies them. It does not expose private
  reasoning. Expand a group for the individual operations, then an operation
  for its command, arguments, exit code and output. A result whose call is
  on an earlier page remains readable. Full outputs are fetched by event ID
  on expansion or after a short hover over a collapsed operation. Move
  into the popup to scroll the command and log. Leave it or press Escape
  to dismiss it. Clicking the operation keeps the details open inline.
  Media operations split the surrounding operation groups. Desktop cards load
  current image and video files inside the local session folder on approach
  to the viewport. Images and videos stack at the full chat column width
  with their original aspect ratios. Captions show a readable name, format,
  dimensions and duration when available. Hover for the original path.
  Local Markdown links jump to the corresponding loaded attachment.
  File-backed previews offer Copy file, Show in Explorer and Open with default
  app. The local daemon validates the file again before each action.
  Click an image to enlarge it. Videos support seeking and
  never autoplay. Supported recorded inline media can supply a missing preview.
  If neither source can be displayed, the operation rejoins the neighboring
  group without an empty preview or retry prompt. A gallery keeps its usable files.
  Hover over the command below the card for details. Remote URLs are not loaded.
  Text operations use recorded content. Markdown has a preview and source.
  Claude edits compare snippets, while Codex patches and unified diffs show
  changes with line numbers when supplied. Large comparisons fall back to
  before and after blocks. Unrecognized formats remain plain text.
  Syntax highlighting uses the bundled highlight.js 11.12.0 grammars
  (BSD-3-Clause, web/vendor/highlight.LICENSE). To regenerate web/highlight.js
  run `node build-highlight.mjs` with the sibling UI dependencies installed.
  Toggle operation groups by their titles. Latest messages jumps to the end.
  Session tabs include the full session title, folder, health, account,
  model, terminal toggle and close button in a single header.
  The icon on the right of each tab switches between chat and terminal.
  Switching to Chat keeps the same session's terminal and scrollback alive
  with input suspended. Leaving the session releases the terminal. The
  Windows terminal uses the window tint and a theme-specific ANSI palette.
  Font size is saved in the WebView profile.
  The grouping icon at the right of the tab strip opens Tab groups. The left
  column lists every open tab across groups. Drag a session
  onto New group, an existing group or a row to insert before or after it.
  Click a session and a destination to move it without dragging. Remove from
  group keeps the tab open. Drag group handles or focus a handle and press
  Up or Down to reorder groups. Edit group names inline. Done saves the draft and Cancel
  discards it. Dropping on a group header in the strip moves a tab directly.
  The strip shows the last segment of a compound title. Hover for the
  full title. Switching known tabs on one computer skips list refreshes.
  The desktop keeps up to six recently visited local histories in memory
  and checks for new events on return. Remote and phone histories are
  fetched on selection.
  Settings has a single full-width tab in a dedicated group. Switching to
  another group preserves unsaved edits and scroll position until the tab
  closes. Reopening selects the last section. The menu and
  panels keep their width and position when the scrollbar appears. Closing either
  the tab or its group returns to the previous chat and restores the inspector.
  Closing a named group removes its tabs together without ending sessions.
  Every chat belongs to a named group. Older loose tabs migrate to a
  normal group, and closing the last group leaves a fresh group ready.
  Each group holds four chats at
  most. The title-bar plus creates an empty group. Selecting a sidebar chat
  opens or moves it into the current group. A full group reports the limit
  without changing the layout. Oversized saved groups split on restore. Ctrl+Left and Ctrl+Right cycle
  through the draggable header order, including open settings and HTML
  groups. Double-click a group name to
  rename it. Ctrl+Q closes a tab and Ctrl+Shift+Q closes a group of tabs.
  Ctrl+Shift+T reopens the most recently closed chat tab or chat group.
  The main window keeps up to 20 closures in local layout storage across
  restarts, including Settings, Projects and Computers. A group counts as
  one closure. Closing views leaves the underlying sessions running.
  An orange badge counts chats with unread replies until acknowledged.
  The group color outlines the chat area and lightly tints its tabs and
  conversations. At high DPI the desktop frame sits just inside the visible edges. The DECA wordmark aligns with the group bar. Only the D remains when collapsed.
  The remaining letters and sidebar levels slide inside separate clipped regions.
  Section, project and session icons share a 32 px box. In the sidebar the
  model mascot and version occupy a separate centered row below the icon.
  Telegram and project session lists share the sidebar background with
  light row highlights for hover and selection. Telegram group photos
  and custom project selections stay in place.
  Press Q outside text fields and terminals to open the latest orange reply
  across open tabs. Click to acknowledge it or press Q again while the reply
  is visible to acknowledge it and move back in time. Change or disable Q
  in Keyboard shortcuts.
  Inactive desktop tabs check a short tail of turns without loading tool results.
  Sidebar mascots animate during work, including the personal Alfred shortcut.
  When the main turn ends before its workers, the mascot and composer show
  waiting dots and separate counts for live subagents and shell commands.
  The window title bar holds the groups. Drag the free
  space beside them to move the window. Select a group to show only
  its tabs with matching sidebar icons below. Moving a tab across groups
  opens its destination. Chats in the selected group automatically share
  the workspace in vertical columns ordered like their tabs. Each tab
  spans its column and scrolls horizontally with it.
  Switching columns reuses loaded messages and expanded operations while
  the next update is pending.
  Tab avatars share the sidebar agent badge and show the model version when available.
  The working tab and column use a neutral tint that follows clicks and
  keyboard focus without collapsing other chats. The focused composer has
  a stronger outline. Enter sends to that session and Shift+Enter adds a line.
  Successful sends clear the input silently. Queue and error notices remain visible.
  Up to four columns share
  the available desktop width equally. Scroll horizontally for additional chats or
  swipe between single columns on windows up to 700 CSS pixels wide.
  Each tab remembers its chat or terminal mode independently. Visible terminals
  stay connected when the active column changes. Leaving the group releases
  the connections and returning checks session access again.
  New orange replies in open chat panes flash the Windows taskbar button while
  the window is in the background or minimized. Returning stops the flash.
  Loading history and repainting a reply do not trigger it. Tray-only windows stay hidden.
  The most recent unread agent reply has an even orange outline and tint. Click inside
  that chat to clear it. The desktop stores only the acknowledged event ID
  per machine and session for this indicator.
  All columns share the same message widths, typography and expandable operations.
  In a local desktop chat the paperclip opens the Windows multi-file picker.
  Ctrl+V in the message field adds clipboard images to that chat only.
  PNG, JPEG, GIF and WebP files up to 10 MiB each show a removable preview.
  Sending saves a copy through the local daemon and includes its path.
  Selected files stay with that session's draft. Click a file chip to remove it.
  Send with or without text, including with a voice note. The agent receives
  quoted absolute paths to the originals, subject to its normal file permissions.
  Keep them available until the agent reads them. No file copy is uploaded
  by the picker, and linked remote computers do not offer local attachments.
  The single-row composer expands over the history without moving messages.
  The microphone moves the input and send controls into the recorder.
  Above it, the white activity label uses a graphite background and the same
  character reveal as dictation. A working session shows its companion
  beside the current action. The Codex laptop frames and Claude activity
  indicator stay still with motion off. The line shows delayed sends and live operations
  from session activity and tool events. The visible chat polling interval
  is 2.5 seconds. The input grows with wrapped lines up to 35% of the
  window height, then scrolls internally. Sending from another column
  keeps the current tab active. Select a heading for full history and tools. Drafts are held
  in memory per computer and session while the window stays open.
  The inspector shows status, project, folder, token usage, model, account
  and permissions when available. For managed local Codex sessions, the
  desktop can label permissions from the last recorded turn if the daemon
  has no current mode. Only recognized policy fields reach the inspector.
  Delegated tasks open from pills with their recorded details and load the
  task result when expanded. **Continue**
  asks the local daemon to recover an owned conversation after interruption.
  Caprock’s queue accepts chat messages for running owned sessions. The Chat
  and Terminal views refer to the same session and computer. The terminal
  uses the daemon’s v2 WebSocket protocol and an embedded xterm.js renderer.
  Sessions observed from outside Caprock can be read in Chat. Each row
  shows its agent and model beside a status from the daemon's normalized
  activity. The top bar shows working sessions out of open sessions across
  reachable computers, even when the sidebar is filtered. It labels the count
  partial if a linked computer could not answer or reached its page limit.
  Phone mode shows counts for its paired computer.

## Use on iPhone

DECA's **Settings → Phone** generates a phone pairing code and a scannable
QR image. Choose a local or relay connection and a Viewer or Controller
role before generating the code. **Settings → Telegram** connects a bot
with its token, pairs the private chat, or uses a bot on a linked computer.
To open the Rust workspace in Safari, use a separate paired-mode Rust instance
behind an HTTPS reverse proxy you control. Keep the desktop owner instance
on loopback. The phone listener also binds loopback and accepts the proxy’s
public HTTPS host. Configure the proxy to preserve that host, forward WebSocket
upgrades and terminate TLS with a certificate Safari trusts.

```powershell
$env:CAPROCK_RUST_PORT = '22778'
$env:CAPROCK_RUST_PHONE_ORIGIN = 'https://your-chosen-host.example'
cargo run --manifest-path caprock-rust/Cargo.toml --locked
```

Point that proxy to `http://127.0.0.1:22778`, open the configured HTTPS
origin on the phone and redeem a **phone** pairing code. Enable phone access
in the existing daemon first. The Rust instance marks all upstream requests as
relayed and sends the paired device credential. The daemon enforces Viewer and
Controller restrictions, including which working folders a phone may select.
Viewer mode offers session history and project reads. Controller mode also
supports launching, chat input and live terminals subject to the daemon.
Manage linked computers and machine-wide settings in the desktop workspace.
The existing Caprock hosted relay opens its own dashboard. Hosting this Rust
interface uses the HTTPS proxy above.

## Sources and verification

The [implementation plan](PLAN.md) records the first slice. The current
[Caprock desktop app](../app/README.md) and [daemon contracts](../.ai/03-contracts.md)
define the upstream behavior. The two DECA palettes live in [workspace.css](web/workspace.css).
The embedded xterm.js 6.0.0 and Fit addon 0.11.0 distributions are from the
same packages the current app uses. Their MIT notices are included in
`web/vendor`.

DECA renders the daemon's normalized tool starts and results. The source
formats distinguish tool input, results and errors in the
[Claude Code hooks reference](https://code.claude.com/docs/en/hooks) and
[Codex JSON Lines documentation](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable).
The renderer keeps text, Markdown, code and status indicators distinct.

The Rust tests start isolated servers and cover linked-machine project and
agent requests, Kimi’s request mapping, chat delivery, terminal WebSocket
frames, the loopback browser boundary, and the paired device role. Browser
smoke checks exercised agent launch, chat, terminal attachment, appearance
and phone code submission against a fixture. A physical iPhone and a live
paired daemon were not used for those checks.

[Cloudflare Kitesurf](https://github.com/cloudflare/kitesurf) is the upstream
reference for a future embedded browser feature. The local checkout in
`.upstream/kitesurf` is at `dff58363332e617f9ab668ba617c7faa5b72c694`.

### Live desktop activity

Tab labels use the session's provider and subscription on its own machine.
Hover the short account tag for the full label. In Subscriptions, save or
reset a local display name and an optional eight-character tab abbreviation
per provider and sign-in. These names do not change credentials. Unattributed sessions omit the tag.

Glass and Paper fade each history edge only while more content lies beyond it.
The narrow contrast scrollbar remains outside the fade. Terminal columns
reserve space for the scrollbar and center whole rows inside the viewport. A single animated Codex head and count open a worker list. Select a worker
to read its events in the same column, then use Back to restore the parent.
Worker views are read-only and use the chat renderer. The desktop bridge
filters each page by agent ID and checks that ID again for tool results.
When only call summaries are recorded the view uses those summaries.
A separate terminal button counts only shell entries in the daemon's
background work list. Select a command to see its launch time and command
preview, or the full command when its matching launch event is loaded.
Operation titles, commands and output wrap to the available width in the
list and hover preview. Copy preserves the original line breaks.
The white activity caption uses the same letter animation as dictation.
Sidebar motion uses transforms and each history pane contains its own layout and paint.

## Orbit Media settings

The local settings page uses the running Orbit Media service on loopback.
ArgoLink signs in through the browser using the existing server profile.
The fal.ai key is shared with Tripo3D. A key from the environment takes
precedence and cannot be changed here. The page shows configuration status,
not remaining credit or a provider validation. Phone clients have no access.
The model folder applies to the Orbit launcher and can be reset. Explicit
`--out` and separate `--config-dir` profiles take precedence.

The Tripo Studio card checks OAuth and tool discovery independently through
`orbit tripo studio status`. The desktop exposes only readiness, login state
and tool count. Direct Studio calls use the personal Studio account.
The separate Tripo3D / fal.ai card controls the download folder for the
existing fal.ai commands. There is no automatic billing fallback.

Subscription cards show each local account, its default and sign-in state,
and remaining five-hour and weekly limits with reset times when available.
The header and cards share the same quota calculation. Edit expands the
display name, abbreviation and ring position controls in place.

Personal Telegram in Settings uses the optional Orbit Telegram client on Windows.
The desktop can open its local sign-in prompt and check connectivity. It has no
web endpoint for personal chat history, credentials or administrator actions.
The existing Alfred bot connection is separate. See the Orbit repository for
installation, local viewing, admin permissions and confirmed Nexus links.

## Local HTML reports

Click a local HTML link or absolute Windows HTML path in a desktop reply,
press Ctrl+O, or use Open HTML in the tab organizer. The HTML group keeps
one tab per path until closed. Reopening the link reloads that file.
The native app reads local UTF-8 HTML files up to 16 MiB on request only.
A one-use frame URL isolates inline scripts from the workspace. Use
self-contained reports with embedded assets. External resources, forms,
same-origin access and popup windows are disabled.

## Local reply attachments

Images and videos linked in a reply from Claude's local temporary scratchpad
are copied into the daemon profile when the reply is recorded. Old replies can
capture the still-existing file on first preview. These copies are scoped to
the session and remain available after the scratchpad is removed.

Publish a local image or video from another project by running `orbit attach FILE`
in the session working directory. Orbit copies only that file into DECA-previews
under a hash of the source path. Use the printed relative path in the reply.
For old absolute links the desktop tries the original first and then the published
copy. Republishing updates the snapshot. A missing reply attachment retains its
filename, copy-path and retry actions. Missing operation previews still collapse.
Keep DECA-previews out of version control.
