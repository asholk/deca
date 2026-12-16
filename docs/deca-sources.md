# Origin and licenses

The core and downstream DECA changes in this distribution are Apache-2.0.
The [license text](../LICENSE) and [list of local modifications](../NOTICE-DECA.md)
accompany the source. Bundled third-party files retain their own licenses.

| Component | Original sources and how they are installed |
|---|---|
| Core daemon, terminal holder, hook, UI, relay and iOS protocol | [dspv/caprock](https://github.com/dspv/caprock/tree/14ec059a248b3233ba13de5fc098ef13a12a3512), Apache-2.0. This release adds the DECA and Alfred work on top of that commit. |
| Desktop framework | [Tao](https://github.com/tauri-apps/tao), [Wry](https://github.com/tauri-apps/wry) and Microsoft WebView2 on Windows. The DECA Cargo lockfile pins crate versions. The upstream Caprock native application has separate patched copies and license files in `app/patched/`. |
| Local Telegram Bot API | [tdlib/telegram-bot-api](https://github.com/tdlib/telegram-bot-api), separate upstream server. Install from a trusted distribution or build a pinned upstream revision according to its README. Keep that revision in your deployment records. |
| Local voice recognition | [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr/tree/fe093cb214523821999dc66caca0a5ba0d87c07e), separately installed at this exact commit with `caprock-rust/install-voice.ps1`. The plugin engine and supplied language and VAD artifacts are distributed under their upstream terms. Read the upstream GPL-3.0-or-later license and model notes. The voice binaries and models are not bundled in this repository. For offline installation, give the script the upstream files using `-OfflineDirectory`; it verifies every SHA-256. |
| Terminal, syntax highlighting and fonts | [xterm.js](https://github.com/xtermjs/xterm.js), [highlight.js](https://github.com/highlightjs/highlight.js), and [Roboto](https://fonts.google.com/specimen/Roboto) under OFL. The checked-in notices are in [the desktop vendor directory](../caprock-rust/web/vendor/). |
| Codex and Claude Code | Install the providers separately from [OpenAI](https://developers.openai.com/codex/cli/) and [Anthropic](https://code.claude.com/docs/en/setup). Sign in with an account you control. The original OpenAI Codex companion asset is identified in the [desktop UI documentation](../caprock-rust/README.md). |
| ClickUp companion | Optional standalone Python adapter. The APIs it uses are documented by [ClickUp](https://developer.clickup.com/) and [Telegram](https://core.telegram.org/bots/api). It runs against your own account, workspace, bot and destination. |
| Browser research reference | [Cloudflare Kitesurf](https://github.com/cloudflare/kitesurf/tree/dff58363332e617f9ab668ba617c7faa5b72c694). This checkout documents its revision as a reference. It is not a dependency of the shipped desktop or daemon build. |

Use the committed `go.sum`, Cargo and npm lockfiles when building. Only the
transport you select in the installation guide needs to be deployed. Desktop
voice recording is optional and ordinary text entry works before it is installed.
