# Telegram Bot API coverage

The [checked-in catalog](../internal/telegram/botapi_catalog.json) lists
each method, each upload-capable parameter and each incoming update field
in the [official reference](https://core.telegram.org/bots/api). The audit
on 2026-12-11 found Bot API 10.5, published on 2026-11-22. See the
[official changelog](https://core.telegram.org/bots/api-changelog).

| Surface                | Count | Verification                         |
| ---------------------- | ----- | ------------------------------------ |
| JSON only              | 162   | Local HTTP                           |
| JSON or multipart      | 26    | Both local HTTP encodings            |
| Multipart required     | 6     | Local HTTP and JSON refusal          |
| Supported method names | 194   | Official catalog comparison          |
| Incoming update fields | 29    | Long-poll selectors and raw decoding |
| Bridge dispatch fields | 2     | `message`, `callback_query`          |

- **Methods.** `Client.Call` sends JSON and decodes the `result` envelope.
  `Client.CallMultipart` sends bounded file parts alongside scalar or
  JSON-encoded form fields, including nested `attach://` references.
  Unknown method names and unsupported encodings fail before network I/O.
  Tests use synthetic requests on a loopback stand-in for every method.
  Telegram still validates each method's parameters, target, limits and
  permission requirements. An upload-capable method can have additional
  conditions. For example, inline media edits cannot upload new files.
- **Upload required.** `setChatPhoto`, `uploadStickerFile`,
  `setMyProfilePhoto`, `setBusinessAccountProfilePhoto`, `postStory` and
  `editStory`. The catalog records the parameters involved in all 32
  upload-capable methods, including parameters of nested inputs.
- **Updates.** A standalone transport call can select all 29 fields or a
  subset. Each decoded envelope provides its update ID, kind and unmodified
  payload. The Caprock bridge requests `message` and `callback_query`, uses
  its existing paired-owner and chat guards, and skips other kinds without
  storing their payloads. Extra selectors must respect Telegram's webhook,
  bot mode, privacy and administrator restrictions.
- **Bot diagnostics and action.** The owner can inspect live `getMe` and
  `getWebhookInfo` flags and the bot's current photo rights in a linked
  Nexus group. The [group photo route](telegram.md#set-a-nexus-group-photo)
  is a typed operation with membership and pairing checks. Existing
  Caprock features continue to use their dedicated routes and commands.

## Verify the catalog

Run from the repository root with a saved HTML copy of the official
reference. Use `--write` after reviewing a new revision. Then review the
catalog diff and update the audited counts in the test and this page.

```sh
curl -fsSL https://core.telegram.org/bots/api -o telegram-api.html
python internal/telegram/botapi_catalog.py telegram-api.html
go test ./internal/telegram -run 'BotAPI|Nexus|Alfred'
```
