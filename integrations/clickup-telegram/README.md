# ClickUp to Alfred Telegram

This optional service forwards ClickUp activity for one owner to a chosen
Telegram topic. Use Python 3.10+ and systemd on the Telegram holder. Start
with a test workspace, group and topic.

1. In [ClickUp Apps settings](https://app.clickup.com/settings/apps), obtain
   a personal token for the selected account. Look up that account's user
   ID and workspace ID with the ClickUp API. Note the bot's Telegram group
   ID, topic ID and, if enabled, private paired chat ID. Give the bot access
   to send messages in the topic.
2. Install `bridge.py` under `/opt/deca-clickup-telegram`. Install the
   provided systemd unit. Create `/etc/deca-clickup-telegram` with mode 0700,
   place the bot token in `telegram.token` and the ClickUp token in
   `clickup.token` with mode 0600. Put your own settings in `route.json`
   and restrict that file to the service administrator. The service reads
   the files through systemd's credential store. Supply the same bot token
   the holder uses. This service sends messages through the local Bot API
   on `127.0.0.1:8082`; it does not poll Telegram.
3. Use your own public HTTPS URL for the webhook and route its exact path
   to `http://127.0.0.1:8796` through your reverse proxy. The service
   registers its webhook and validates signatures. Keep port 8796 private.
4. Start and check `systemctl enable --now deca-clickup-telegram` and
   `journalctl -u deca-clickup-telegram`. Test with a task assigned to the
   selected owner, a mention and a ClickUp direct message. ClickUp's API
   access determines which source events this account can receive.

Example `route.json`. All IDs below are placeholders:

```json
{
  "workspace": "1001",
  "owner": "1002",
  "group": -1001000000000,
  "topic": 42,
  "private_chat": 1003,
  "mode": "full",
  "webhook_url": "https://deca.example.com/integrations/clickup/webhook"
}
```

In `full` mode messages include the available content. Use a destination
whose membership is authorized to see it. Use `links` for link notices
or `pending` to suspend delivery. State and delivery deduplication are
stored in the service's SQLite database. Run `python -m unittest -v` in
this folder to check the adapter without calling a live API.
