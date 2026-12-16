# DECA

This is a separate Rust workspace for running agents through the standalone
DECA daemon. On Windows, the executable opens its own Tao window with
the system WebView2 hosted by Wry. Cargo embeds the interface and the terminal
renderer. It requires no build of the original TypeScript dashboard.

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
effect is unavailable. Both Glass presets use one neutral window tint with
no gradient overlay. Both materials use neutral surfaces, buttons, tabs,
icons and outgoing messages. Appearance lists neutral values and seven
editable technical colors for status, providers, code, diffs and ANSI output.
Each preset stores its own overrides. The five samples mix each color with
the panel. A warning marks text contrast below 4.5:1 against that panel.
Roboto Variable is bundled
locally under the [SIL Open Font License](web/vendor/roboto-OFL.txt).
The sun or moon in the title bar
switches themes without reloading the session or terminal. The moon and sun over layered glass identify Glass Dark and Glass Light. Both share transparency (10% by default) and blur strength.
Paper Dark and Paper Light use opaque neutral gray surfaces, serif headings and no blur.
The title bar switches lightness within the selected family. Returning to Glass
restores the saved transparency and blur. Square tabs use a tinted fill without
an underline, a framed terminal switch and an always visible close control.
Chat icons use black paper silhouettes on white discs with a provider badge.
The inspector toggle is the last app control before the window buttons.
The frameless shell disables the native undecorated shadow so the WebView can
blend with the desktop. The top bar's **Window appearance** button opens
live controls for technical colors, transparency and blur.
Transparency ranges from 0% to 100%. Blur switches between Off, Soft and
Strong compositor profiles and defaults to Strong. Windows controls the blur
radii and the color of the material underneath the window tint. All four
preferences are saved in the desktop WebView profile. The regular
window requests small DWM corners and clips its interface to 8 CSS pixels.
Maximized and fullscreen layouts use square edges. Drag the title strip to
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
  button beside Hide in each sidebar project row opens New agent with
  that project and its root folder selected. The row stays expanded or
  collapsed as before. Each project row retains its open session count.
  Sessions outside project roots appear under No project, with past
  sessions in a nested Recent sessions group. The agent starts only on
  confirmation. Edit reveals name
  and team controls. The sidebar counts projects with at least one working
  session against all projects, including hidden ones. A plus after the
  working count marks a lower bound if the active session list is incomplete.
  Drag projects to reorder them within team groupings or drop them into
  Hidden. Restore a hidden project to put it back in the sidebar. Order and
  visibility are local preferences per computer and do not move files.
  The plus next to Projects opens an existing folder or creates a new
  folder with optional Git initialization. Rename, pin or unlist projects
  through the daemon. Link a computer with its pairing link, then
  rename or forget the connection. Approve a pending computer on the target
  computer where the pairing link was made. DECA checks linked computers on
  connect and when you press Refresh. The computer selector and Computers
  page show the daemon's latest connection result.
- **Sidebar views.** Switch between Projects and Telegram in the first rail.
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
  or a people icon, and project rows show a folder. Hover or focus the
  row to see its expand or collapse arrow in the same position. Telegram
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
  the automatic scroll. Chat history, replies, sent messages and media cards
  appear immediately in every column. Polling updates changed rows in place,
  retaining expanded operations and playing media across tool completion
  and final replies. Playback suspends automatic following. Motion pace is local and defaults to Smooth. Brisk scales timed
  motion by 0.72 and Relaxed by 1.26. Press feedback stays immediate.
  At Smooth pace, timing follows what changes on screen.

  - Navigation follows the selected direction in 760 ms. Only visible rows
    participate, at intervals of up to 68 ms within 245 ms total delay.
  - Operation groups expand in place over 560 ms on supported WebViews.
    Hover previews move from their anchor in 320 ms. Image zoom starts at
    the thumbnail when its dimensions are available.
  - Both desktop side panels push the chat layout over 100 ms linearly
    without fading. Dialogs and the appearance menu take 640 and 580 ms. Reordered rows travel from their previous positions.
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
  marks the session as its manager. **Post to topic** publishes the entered
  text through Alfred. Team and manager prefixes are retained in the saved
  session name and omitted from DECA and Telegram labels.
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
  Direct sending collapses capture immediately and skips playback.
  A failed send restores the editable recording for retry. Text works across paired machines.
  Voice sends a local WAV path and transcript to an owned local session.
  Sent audio remains under the profile's voice directory. A failed queue
  request can also leave a recording there. Recordings stop after ten minutes.
  Switching the active session cancels an unsubmitted recording.
- **ClickUp.** An optional Windows owner profile file next to window.json,
  clickup.json, contains a single SSH destination field named destination.
  The client uses noninteractive OpenSSH with host verification and the
  existing relay credentials on the server. It polls every 30 seconds while
  visible, matching only delivered topic IDs. Up to 100 entries stay in
  memory. Only read IDs are stored locally. Reconstructed content reflects
  the current ClickUp item and can differ from the original notification.
  Cards show the author, task, list and message when available. Click a
  card or press Enter on it to mark it read. Long messages expand in place.
  The phone and unconfigured profiles cannot read this feed.
- **Desktop restart.** Windows saves the normal window bounds and the maximized
  and fullscreen modes on close. A minimized window reopens in its previous
  visible mode. After connection, the Windows client restores the active
  tab and group, parallel columns, the inspector, the Telegram
  group or projects browser, and the last settings or management page.
  A live terminal is reopened only if the session still permits it. The
  client never starts an ended agent automatically. Up to 200 expansion keys
  per session are stored locally without messages, commands or drafts.
  Activity descriptions follow the interface language. File names, commands
  and custom task descriptions retain their original spelling.
- **Settings.** The workspace remembers the last settings section.
  The desktop title bar shows each signed-in Claude and Codex account on
  the selected machine. The ring shows the lowest remaining percentage
  across unexpired five-hour and weekly windows. A dashed ring means no
  current measurement. Hover or focus for each reset time and balance.
  Desktop account readings are cached for one minute.
  **Subscriptions** lists local Claude Code and Codex sign-ins from
  the active daemon profile. Existing sign-ins in that profile appear
  automatically. DECA does not copy account files from another installation.
  Add a named subscription, choose Open sign-in on Windows and press Enter
  in the separate PowerShell window to start the vendor login. Alternatively,
  copy the displayed command into a fresh terminal. After signing in, use
  Refresh to confirm the status. Management is local to the desktop owner.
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
  Use Collapse operations and Latest messages to navigate long sessions.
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
  The window title bar holds the groups, including No group. Drag the free
  space beside them to move the window. Select a group to show only
  its tabs with matching sidebar icons below. Moving a tab across groups
  opens its destination. Chats in the selected group automatically share
  the workspace in vertical columns ordered like their tabs. This includes
  No group. Each tab spans its column and scrolls horizontally with it.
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
  The most recent unread agent reply has an orange highlight. Click inside
  that chat to clear it. The desktop stores only the acknowledged event ID
  per machine and session for this indicator.
  All columns share the same message widths, typography and expandable operations.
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
