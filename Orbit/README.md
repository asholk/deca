# Orbit

DECA is the desktop. Orbit Core owns local sessions and Orbit Media runs
the media API. Run `orbit status` to check both. The launcher passes arguments
directly to sibling executables, preserving spaces and Unicode.

- `orbit core status`, `orbit core sessions`, `orbit core mcp` use the existing DECA profile.
- `orbit argo models` and `orbit argo jobs` use the ArgoLink account.
- `orbit fal --help` lists audio and custom model commands.
- `orbit tripo text "A ceramic mug" --dry-run` prepares a Tripo P2 request.
- `orbit tripo image https://example.org/front.png --dry-run` validates a single view.
- `orbit tripo views https://example.org/front.png https://example.org/left.png --dry-run`
  validates two to four H3.5 views ordered front, left, back, right.

Removing `--dry-run` submits a paid job via fal. Use `--out DIR` to choose
the destination. The media service also accepts authenticated
`POST /api/tripo/run` with a JSON object containing kind and prompt (text),
url (image), or urls (views). Track requests through `/api/fal/jobs`.
The original ArgoLink profile is reused. No credentials belong in this tree.

## Sources and builds

This standalone Rust source snapshot includes the local ArgoLink CLI at
c208d3d with the five working-tree edits present at extraction, its model
catalog, test fixtures and Orbit extensions. The original checkout stays intact.
Build with `./build.ps1`. Run `cargo test --locked` from cli for the media tests.
The Go core remains in this repository under cmd/caprock.
Build with product DECA for protocol compatibility and set
`github.com/dspv/caprock/internal/version.CoreCommand=orbit-core` via Go
linker flags. Keep the three executables together in the user bin directory.

## Direct Tripo Studio

Use `orbit tripo studio status`, `tools [name]`, `active` or `task UUID`.
The launcher starts an ephemeral Codex app-server client for the named
tripo-studio MCP server. Codex owns OAuth. No access tokens are copied.
Use `codex mcp login tripo-studio` to renew the existing registration.
The Studio path never falls back to fal.ai. Existing text/image/views
commands still use fal.ai, including their download directory settings.

Supply a JSON object on stdin to `orbit tripo studio call TOOL`. Without
`--submit`, Orbit checks tool presence and required fields only. Use
`--submit` for an intentional call, which may consume Studio credits.
Inspect the live schema with `tools TOOL` and reuse the idempotency key
when recovering a submission. Studio results stay in the Studio library.

## Personal Telegram on Windows

Run install-telegram.ps1 after building Orbit. The separate on-demand client uses
Telethon and the user's own API credentials from https://my.telegram.org/apps.
Use `orbit telegram connect` in the interactive desktop or DECA Settings > Telegram.
Enter credentials only in the local window. The session and API credentials
are protected by Windows DPAPI for this Windows user. No phone number, sign-in
code, password or chat database is saved by this client. DPAPI does not isolate
programs running as the same Windows user. Revoke the session in Telegram Devices
or run `orbit telegram logout` on this computer.

- `orbit telegram status` checks the personal session. `orbit telegram check`
  checks the Alfred holder, running session count and Nexus via the local DECA UI.
- `orbit telegram dialogs`, `history CHAT --limit 30`, `history CHAT --search WORD`,
  `topics CHAT` and `members CHAT` open a local viewer. CHAT is a signed dialog
  ID or @username. The viewer shows text and media labels, not secret chats.
  Prefer dialog IDs and avoid sensitive search terms in command history.
- `orbit telegram create "Project"` creates a private forum supergroup.
  Add `--session SESSION_ID --name "Topic"` for initial setup.
- `orbit telegram admin CHAT @user --rights manage_topics pin_messages`
  invites if needed and grants only the requested additions. Confirm identity
  and privileges in the local prompt. Telegram still enforces membership rules.
- `orbit telegram bind CHAT --session SESSION_ID --topic 42` binds an existing
  topic. Replace --topic with --name "Topic" for a new one. Use the paired owner
  account and a dedicated local session. Linkage requires the DECA UI and Alfred.
  Orbit invites the configured bot if needed and asks for confirmation before
  posting /project or /project_manager. The command contains the session ID
  and is visible in the group. Bot admins can receive group messages outside
  linked topics. The paired holder receives bot updates and linked requests can
  reach model providers. Confirm group privacy and consent requirements first.
  Never feed personal chat history to an agent by default. A multi-step operation
  can partially succeed. Check the returned IDs and Nexus before retrying.

The personal sign-in window uses Qt with dark and light Paper themes. It groups
the app credentials and handles the phone, code and optional password in place.
Run test_login_window.py with the Telegram environment to test the UI using a
mock client without opening a real account.

## DECA attachments

Run `orbit attach FILE` from the destination session workspace for an image
or video you intend to share. Use the returned relative path in the reply.
Orbit stores a snapshot under DECA-previews using a hash of the absolute
source path. Repeating the command updates that snapshot. No background
folder scanning or automatic access to other workspaces is involved.
