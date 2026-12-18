# Install DECA and Alfred

This runbook is for an operator or an agent with access to the target machine.
Commands assume the current folder is the root of this DECA checkout. Choose
the target OS, a fresh DECA data directory and one Telegram holder before
making changes. Ask the owner for access to their own provider and bot
accounts when credentials or an interactive sign-in are required.

## Windows desktop setup

Use the [Windows installer](https://github.com/asholk/deca/releases/latest/download/DECA-Setup.exe)
for a per-user installation. Run the package, choose Install Orbit Core to
run local sessions, then select an agent. Sign in directly with the provider.
The remaining steps are optional. Reopen the guide in Settings > Plugins
or on the disconnected screen. Each plugin explains what it does and which
credentials it needs. Never transfer an existing profile or credentials to a
different computer as part of setup.

The following sections cover source builds and server administration.

## 1. Inventory and prerequisites

- Go 1.26 or newer in the 1.26 series, Git, and Node.js 24 with npm.
- For the native desktop, stable Rust supporting edition 2024. Windows needs
  the MSVC Rust toolchain, Visual Studio Build Tools with C++ and Windows SDK,
  and Microsoft Edge WebView2 Runtime. On Linux and macOS the workspace can
  be served in a regular browser.
- Python 3.10+ for the Alfred launcher. The optional Linux ClickUp service
  uses the system Python, SQLite from the standard library, and systemd.
- Install and sign in to the Codex and/or Claude Code CLI as the same account
  that runs the daemon. Verify `codex --version` and `claude --version`
  for the agents you intend to run. Select an available model from DECA's
  model picker, using the account you just signed in to.

Choose a durable path for executables and a separate directory for each
profile. The initial local test below uses a clean profile. Do not copy
production runtime files or a live SQLite database.

## 2. Build from the locked source

Start with the embedded dashboard. Rebuilding it is required to include the
distribution's current Telegram and browser UI changes. Generated
dashboard assets are produced by the build and are absent from this
source snapshot.

```text
cd ui
npm ci
npm run build
cd ..
```

Windows PowerShell:

```powershell
New-Item -ItemType Directory -Force bin | Out-Null
$env:CGO_ENABLED = '0'
go build -trimpath -ldflags '-X github.com/dspv/caprock/internal/version.Product=DECA' -o bin/deca-daemon.exe ./cmd/caprock
go build -trimpath -o bin/caprock-pty-host.exe ./cmd/caprock-pty-host
go build -trimpath -o bin/caprock-hook.exe ./cmd/caprock-hook
cargo build --locked --release --manifest-path caprock-rust/Cargo.toml
```

Linux or macOS shell:

```sh
make deca-daemon build-go
# Optional Rust workspace (local browser on Linux/macOS)
cargo build --locked --release --manifest-path caprock-rust/Cargo.toml
```

Check the compiled daemon with `deca-daemon --help` and `deca-daemon
context --help`. Keep the terminal and hook helpers alongside the daemon.
For a Windows installer, build Orbit Core and both Orbit tools using
the [Windows packaging commands](../caprock-rust/installer/README.md#build).
Run `DECA-Setup.exe --verify` to validate the embedded resources. The
[installer notes](../caprock-rust/installer/README.md) describe quiet install
and removal. A headless server needs the daemon and terminal helper only.

## 3. Start a clean profile

For a terminal smoke test on Windows:

```powershell
$env:DECA_DATA_DIR = "$env:LOCALAPPDATA\DECA\verification-profile"
$env:DECA_DAEMON_BIN = (Resolve-Path bin/deca-daemon.exe).Path
& $env:DECA_DAEMON_BIN up --no-open --no-hooks
```

From a second terminal set the same variables, then run
`deca-daemon context` and verify the snapshot says `source: deca`.
Open the loopback address reported at startup. The default daemon port is
22779. To run the Rust desktop, keep the same environment and launch
`caprock-rust/target/release/deca.exe`. To serve only its local workspace,
run `deca --serve`; the workspace defaults to loopback port 22777. Keep the
daemon and the workspace on loopback. Run the daemon under the account that
owns the chosen profile. Once verified, register that profile with
`deca-daemon service install` and verify with `deca-daemon service status`.
On Linux run the same daemon binary from `bin/` with `DECA_DATA_DIR`
set to a directory owned by the service user. The [profile handoff
guide](../caprock-rust/README.md#windows-profile-handoff) covers migration
from an existing install and rollback.

## 4. Set up Alfred in Telegram

On the holder machine only, open **Settings → Telegram**. Create a test bot
with [BotFather](https://t.me/BotFather), enter its token in Settings, and
type the displayed pairing code into the bot's private chat. Enable two-way
chat, completion alerts and approval alerts as appropriate. Click the test
alert. For group topics, enable topics, grant the bot the rights required by
the operation, and bind a test topic to an owned test session. Verify both
speaking directions. See the [complete Telegram guide](telegram.md) for
Alfred and topic operations.

Choose one Bot API mode:

1. **Hosted API.** The default reaches Telegram directly. A fresh setup can
   use this before installing a Telegram API server.
2. **Local Bot API.** Deploy the official
   [Telegram Bot API server](https://github.com/tdlib/telegram-bot-api)
   with `--local`, bound to loopback on the holder. Obtain its API ID and
   API hash in your own [Telegram application settings](https://my.telegram.org).
   On the holder set `CAPROCK_TELEGRAM_API=http://127.0.0.1:8082` and
   `CAPROCK_TELEGRAM_BOT_FILE_ROOT` to the canonical working-directory root
   used by the local API. Give the daemon account read access to that root.
   Adapt the port to your local server. Follow upstream's `logOut` guidance
   before moving an existing bot from the hosted API. Use only one Bot API
   server and polling holder for the token. Treat both credentials as secrets.

Use a staging bot for tests. Verify independently that `getMe` and the
DECA test alert are successful. Test one upload with a harmless file and
check the session receives it in `telegram-materials/` if configured.
For an attachment reply, verify that it appears in the source topic. To use
the Mini App, configure the holder's externally reachable HTTPS URL with
Telegram and verify it from a phone. Keep private daemon routes behind
the proxy rules described in [the Telegram documentation](telegram.md).

## 5. Register the agent MCP and hooks

Copy `caprock-rust/alfred/` to a user-owned Alfred workspace. Set
`DECA_DAEMON_BIN` to the absolute path of the DECA executable and make
sure agent processes inherit the same `DECA_DATA_DIR`. The launcher also
supports a local `.deca-daemon-path` containing the absolute path. Run
`python deca.py context` from that workspace and confirm the fresh test
profile before configuring either client. For skill discovery, install the
included skill directory in the project's `.agents/skills` for Codex or
`.claude/skills` for Claude Code. The included skills' example paths point
to the Alfred workspace, so replace `<alfred-workspace>` with your own.

Example project `.codex/config.toml`:

```toml
[mcp_servers.deca]
command = "python"
args = ["X:/path/to/alfred/deca.py", "mcp"]
```

Example project `.mcp.json` for Claude Code:

```json
{"mcpServers":{"deca":{"command":"python","args":["X:/path/to/alfred/deca.py","mcp"]}}}
```

In each client, trust only the workspace you just prepared and enable the
project MCP server. If prompt snapshots are wanted, add a
`UserPromptSubmit` command hook in the client's project hook settings.
Its command is `python "X:/path/to/alfred/deca.py" hook`. Verify with the
client's hook approval controls. Configure final-turn and terminal event
collection through DECA's setup command for each installed agent as needed
(`deca-daemon setup --help`). Install hooks using the intended profile and
inspect a new test session before enabling them in working projects.

## 6. Optional companions

- **Voice.** Install TinyASR with `caprock-rust/install-voice.ps1` from
  PowerShell. Use `-AppDirectory` for a non-default desktop install. For
  offline installation use `-OfflineDirectory` and the pinned files named
  in the [dependency manifest](deca-sources.md). Verify with a short local
  recording after granting microphone access. Voice recognition is local.
- **Relay and iPhone.** To reach the machine off the LAN, deploy the Go
  relay using `deca-daemon remote relay` or the Cloudflare Worker in
  [relay/](../relay/README.md). Use one owned HTTPS/WSS origin and select it
  on the daemon with `deca-daemon remote on --relay wss://relay.example.com`.
  Pair again with the iPhone app as needed. Verify Viewer first, then an
  approved Controller action. The relay and pair identities are distinct
  from Telegram's holder configuration.
- **ClickUp.** See the [optional adapter runbook](../integrations/clickup-telegram/README.md).
  To show its notification feed in the local Windows desktop, set
  `destination` in `%LOCALAPPDATA%/Caprock Rust/clickup.json` to an SSH
  destination that can read the adapter's SQLite database. This optional
  reader requires Windows OpenSSH, an existing trusted host key, and
  non-interactive authentication. It expects the remote adapter in
  `/opt/deca-clickup-telegram`, its state in
  `/var/lib/deca-clickup-telegram`, and its token at
  `/etc/deca-clickup-telegram/clickup.token`.

The [Alfred emoji examples](../examples/alfred-emoji/README.md) include
Telegram-ready files and their editable layers.
  It reads changes and mentions via the ClickUp API, consumes signed
  webhooks and delivers to the selected Telegram route without an LLM.

## 7. Release acceptance and rollback

1. Check that the selected profile reports DECA, records its project and
   sessions, and does not use a migration-only observer.
2. Launch one owned session per configured provider. In Telegram verify
   receipt, the completion reply, an approval prompt with working controls,
   an attachment, and delivery from and to a bound topic.
3. Restart the test daemon with one test terminal open. Confirm its holder
   survives, the same session ID reconnects and a queued Telegram item
   is delivered once. Test autostart with a fresh sign-in. Test a phone
   and voice only when those companions are part of your deployment.
4. On an existing installation, make a private offline backup of the
   profile before changing executables. Use the same binary installation
   paths and stop the old daemon before a new daemon owns that data
   directory. If migration fails, stop the new daemon, preserve logs and
   the migrated directory, then restore the previous executable and its
   compatible offline profile. See the profile handoff guide for details.

Development checks:

```text
go test ./internal/telegram ./internal/daemon ./internal/mcp ./cmd/caprock
cargo test --locked --manifest-path caprock-rust/Cargo.toml
node --test caprock-rust/tests/reader.test.mjs
```
