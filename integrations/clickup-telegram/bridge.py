#!/usr/bin/env python3
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


WORKSPACE = "1001"
OWNER = "1002"
GROUP = -1001000000000
WEBHOOK_PATH = "/integrations/clickup/webhook"
WEBHOOK_URL = ""
COMMENT_EVENTS = {"taskCommentPosted", "taskCommentUpdated"}
EVENTS = [
    "taskCreated", "taskUpdated", "taskDeleted", "taskAssigneeUpdated", "taskStatusUpdated",
    "taskPriorityUpdated", "taskDueDateUpdated", "taskTagUpdated", "taskMoved",
    "taskTimeEstimateUpdated", "taskTimeTrackedUpdated", *sorted(COMMENT_EVENTS),
]
POLL_INTERVAL = 75
LOOKBACK_MS = 5 * 60 * 1000
BODY_LIMIT = 1024 * 1024
IDENTIFIER = re.compile(r"[a-zA-Z0-9_-]{1,128}\Z")
LOG = logging.getLogger("clickup-telegram")


def millis():
    return int(time.time() * 1000)


def identifier(value):
    value = str(value or "")
    return value if IDENTIFIER.fullmatch(value) else ""


class APIError(Exception):
    def __init__(self, source, code, retry=0):
        super().__init__(f"{source} API status {code}")
        self.code = code
        self.retry = retry


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(source, url, headers, body=None, method=None):
    data = None if body is None else json.dumps(body).encode()
    req = Request(url, data, {**headers, "Content-Type": "application/json"}, method=method)
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(req, timeout=14) as response:
            return json.load(response)
    except HTTPError as error:
        wait = error.headers.get("Retry-After", "")
        reset = error.headers.get("X-RateLimit-Reset", "")
        retry = int(wait) if wait.isdecimal() else 0
        if not retry and reset.isdecimal():
            retry = max(0, min(3600, int(reset) - int(time.time())))
        raise APIError(source, error.code, retry) from None
    except (OSError, URLError, ValueError):
        raise APIError(source, 0) from None


class ClickUp:
    def __init__(self, token):
        self.headers = {"Authorization": token}

    def call(self, endpoint, params=(), body=None, method=None):
        query = "?" + urlencode(params, doseq=True) if params else ""
        return request("ClickUp", "https://api.clickup.com/api/" + endpoint + query, self.headers, body, method)

    def pages(self, endpoint, **params):
        seen = set()
        cursor = ""
        while True:
            opts = {**params, "limit": 100}
            if cursor:
                opts["cursor"] = cursor
            page = self.call(endpoint, opts)
            rows = page.get("data")
            if not isinstance(rows, list):
                raise ValueError("Unexpected ClickUp page schema")
            yield rows
            cursor = page.get("next_cursor")
            if not cursor:
                return
            if cursor in seen:
                raise ValueError("Repeated ClickUp cursor")
            seen.add(cursor)


class Telegram:
    def __init__(self, token):
        if not re.fullmatch(r"[0-9]+:[a-zA-Z0-9_-]+", token):
            raise ValueError("Invalid Telegram credential format")
        self.api = "http://127.0.0.1:8082/bot" + token + "/"

    def call(self, method, **body):
        value = request("Telegram", self.api + method, {}, body)
        if not value.get("ok"):
            raise APIError("Telegram", value.get("error_code", 0))
        return value["result"]


class State:
    def __init__(self, path):
        self.path = path
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS sent (id TEXT PRIMARY KEY, created INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS webhook_inbox (
                    id TEXT PRIMARY KEY, payload TEXT NOT NULL, received INTEGER NOT NULL,
                    next_attempt INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS assigned_tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS outbox (
                    id TEXT PRIMARY KEY, chat INTEGER NOT NULL, topic INTEGER,
                    text TEXT NOT NULL, link TEXT NOT NULL, mode TEXT NOT NULL,
                    next_attempt INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0
                );
            """)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=10)
        try:
            with db:
                yield db
        finally:
            db.close()

    def get(self, key, default=""):
        with self.connect() as db:
            row = db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row[0] if row else default

    def set(self, **values):
        with self.connect() as db:
            db.executemany("INSERT OR REPLACE INTO meta VALUES (?,?)", values.items())

    def remember_task(self, task_id, title):
        with self.connect() as db:
            if title:
                db.execute("INSERT OR REPLACE INTO assigned_tasks VALUES (?,?)", (task_id, title))
            else:
                db.execute("DELETE FROM assigned_tasks WHERE id=?", (task_id,))

    def assigned_title(self, task_id):
        with self.connect() as db:
            row = db.execute("SELECT title FROM assigned_tasks WHERE id=?", (task_id,)).fetchone()
            return row[0] if row else ""

    def receive_webhook(self, payload):
        data = json.dumps(payload, sort_keys=True, ensure_ascii=False)
        key = hashlib.sha256(data.encode()).hexdigest()
        with self.connect() as db:
            db.execute("INSERT OR IGNORE INTO webhook_inbox (id,payload,received) VALUES (?,?,?)",
                       (key, data, millis()))

    def pending_webhooks(self):
        with self.connect() as db:
            return db.execute(
                "SELECT id,payload FROM webhook_inbox WHERE next_attempt<=? ORDER BY received LIMIT 10",
                (int(time.time()),)).fetchall()

    def finish_webhook(self, key, retry=0):
        with self.connect() as db:
            if retry:
                db.execute("UPDATE webhook_inbox SET next_attempt=? WHERE id=?", (int(time.time()) + retry, key))
            else:
                db.execute("DELETE FROM webhook_inbox WHERE id=?", (key,))

    def enqueue(self, event, routes, mode):
        with self.connect() as db:
            for name, chat, topic, full in routes:
                for part, text in enumerate(event.messages(full)):
                    key = f"{event.key}:{mode}:{name}:{part}"
                    db.execute("""
                        INSERT OR IGNORE INTO outbox (id,chat,topic,text,link,mode)
                        SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM sent WHERE id=?)
                    """, (key, chat, topic, text, event.link, mode, key))

    def deliver(self, telegram, mode):
        with self.connect() as db:
            rows = db.execute("""
                SELECT id,chat,topic,text,link,tries FROM outbox
                WHERE mode=? AND next_attempt<=? ORDER BY rowid LIMIT 20
            """, (mode, int(time.time()))).fetchall()
        for key, chat, topic, body, link, tries in rows:
            args = {
                "chat_id": chat, "text": body, "protect_content": True,
                "link_preview_options": {"is_disabled": True},
                "reply_markup": {"inline_keyboard": [[{"text": "Открыть в ClickUp", "url": link}]]},
            }
            if topic:
                args["message_thread_id"] = topic
            try:
                result = telegram.call("sendMessage", **args)
                if result.get("chat", {}).get("id") != chat or (
                    topic and result.get("message_thread_id") != topic
                ):
                    raise ValueError("Unexpected Telegram destination")
            except (APIError, ValueError) as error:
                delay = max(getattr(error, "retry", 0), min(1800, 5 * 2 ** min(tries, 9)))
                with self.connect() as db:
                    db.execute("UPDATE outbox SET tries=tries+1,next_attempt=? WHERE id=?",
                               (int(time.time()) + delay, key))
                LOG.warning("Delivery deferred: %s", error)
                if getattr(error, "code", 0) == 429:
                    break
                continue
            with self.connect() as db:
                db.execute("INSERT OR IGNORE INTO sent VALUES (?,?)", (key, millis()))
                db.execute("DELETE FROM outbox WHERE id=?", (key,))


class Event:
    def __init__(self, key, label, content, link, *, actor="", task="", dialog="", location=""):
        self.key = key
        self.label = label
        self.content = content.strip()
        self.link = link
        self.context = (("От кого", actor or "Автор не указан"), ("Задача", task),
                        ("Диалог", dialog), ("Список", location))

    def messages(self, full):
        header = "ClickUp · " + self.label
        for label, value in self.context:
            if value:
                header += f"\n{label} — {' '.join(str(value).split())[:160]}"
        if not full or not self.content:
            return [header]
        # Telegram counts UTF-16 units. Even astral characters stay below
        # its limit with this conservative cap on Python characters.
        width = 1850 - len(header)
        parts = [self.content[i:i + width] for i in range(0, len(self.content), width)]
        if len(parts) == 1:
            return [header + "\n\n" + parts[0]]
        return [f"{header}\nЧасть {index}/{len(parts)}\n\n{part}"
                for index, part in enumerate(parts, 1)]


def display_name(user, names=None):
    user_id = identifier(user.get("id") or user.get("user_id"))
    return (user.get("username") or user.get("display_name") or user.get("name")
            or (names or {}).get(user_id) or (f"ID {user_id}" if user_id else ""))


def workspace_names(team):
    names = {}
    for member in team.get("members") or []:
        user = member.get("user") or {}
        user_id, name = identifier(user.get("id")), user.get("username")
        if user_id and name:
            names[user_id] = name
    return names


def mention_events(payload, assigned=False, title="", location="", names=None):
    if payload.get("event") not in COMMENT_EVENTS | {"taskUpdated"}:
        return
    task = identifier(payload.get("task_id"))
    if not task:
        return
    for item in payload.get("history_items") or []:
        comment = item.get("comment") or {}
        author = comment.get("user") or item.get("user") or {}
        cid = identifier(comment.get("id"))
        parts = comment.get("comment") or []
        if not cid or not author.get("id") or (not assigned and str(author["id"]) == OWNER):
            continue
        tagged = any(op.get("type") == "tag" and str((op.get("user") or {}).get("id")) == OWNER
                     for op in parts)
        if tagged or assigned:
            content = comment.get("text_content") or comment.get("comment_text") or "".join(
                op.get("text") or ("@" + (op.get("user") or {}).get("username", "")
                                   if op.get("type") == "tag" else "") for op in parts
            )
            label = "Вас упомянули в комментарии" if tagged else "Комментарий в вашей задаче"
            version = identifier(item.get("id")) or identifier(item.get("date")) or cid
            yield Event(f"comment:{task}:{cid}:{version}", label, content,
                        "https://app.clickup.com/t/" + quote(task) + "?comment=" + quote(cid),
                        actor=display_name(author, names), task=title or task, location=location)


FIELD_LABELS = {
    "status": "Статус", "priority": "Приоритет", "due_date": "Срок",
    "start_date": "Начало", "name": "Название", "content": "Описание",
    "description": "Описание", "assignee_add": "Назначен", "assignee_rem": "Снят",
    "tag": "Теги", "time_estimate": "Оценка времени", "time_tracked": "Учёт времени",
    "list": "Список", "custom_field": "Пользовательское поле",
}


def task_value(value, field=""):
    if value is None or value == "":
        return "—"
    if field in {"due_date", "start_date"} and str(value).isdigit():
        return datetime.fromtimestamp(int(value) / 1000, tz=timezone.utc).strftime("%d.%m.%Y")
    if isinstance(value, dict):
        if isinstance(value.get("ops"), list):
            return "".join(op["insert"] for op in value["ops"] if isinstance(op.get("insert"), str)).strip() or "—"
        return str(next((value[k] for k in ("status", "priority", "username", "name", "value", "id")
                         if value.get(k) is not None), "—"))
    if isinstance(value, list):
        return ", ".join(task_value(item) for item in value) or "—"
    if isinstance(value, str) and value.startswith('{"ops"'):
        try:
            return task_value(json.loads(value))
        except ValueError:
            pass
    return str(value)


def includes_owner(value):
    if isinstance(value, list):
        return any(includes_owner(member) for member in value)
    if isinstance(value, dict):
        return str(value.get("id") or value.get("user_id")) == OWNER
    return str(value) == OWNER


def task_events(clickup, state, payload, names=None):
    kind = payload.get("event")
    task = identifier(payload.get("task_id"))
    if kind not in EVENTS or not task:
        return
    items = payload.get("history_items") or []
    title = state.assigned_title(task)
    actor = display_name((items[0].get("user") if items else None) or {}, names)
    if kind == "taskDeleted":
        if title:
            yield Event(f"task:{task}:deleted", "Задача удалена", "", "https://app.clickup.com/t/" + task,
                        actor=actor, task=title)
            state.remember_task(task, "")
        return
    try:
        current = clickup.call("v2/task/" + quote(task))
    except APIError as error:
        if error.code not in {403, 404}:
            raise
        yield from mention_events(payload, names=names)
        return
    assigned = includes_owner(current.get("assignees") or [])
    title = str(current.get("name") or title or task)
    location = (current.get("list") or {}).get("name") or ""
    state.remember_task(task, title if assigned else "")
    yield from mention_events(payload, assigned, title, location, names)
    link = "https://app.clickup.com/t/" + task
    if kind == "taskCreated" and assigned:
        yield Event(f"task:{task}:created", "Создана задача с вашим назначением", "", link,
                    actor=actor or display_name(current.get("creator") or {}, names), task=title, location=location)
    for item in items:
        history_id = identifier(item.get("id"))
        field = str(item.get("field") or "")
        if not history_id or not field or field == "comment" or item.get("comment"):
            continue
        previous, after = item.get("before"), item.get("after")
        was_assignee = field.startswith("assignee") and (includes_owner(previous) or includes_owner(after))
        if not assigned and not was_assignee:
            continue
        details = f"{task_value(previous, field)} → {task_value(after, field)}"
        yield Event(f"task:{task}:{history_id}", f"Задача · {FIELD_LABELS.get(field, field)}", details, link,
                    actor=display_name(item.get("user") or {}, names), task=title, location=location)


def chat_events(clickup, since, names=None):
    root = f"v3/workspaces/{WORKSPACE}/chat"
    for channel_page in clickup.pages(root + "/channels", include_closed="true",
                                     with_message_since=since, **{"channel_types[]": "DM"}):
        for channel in channel_page:
            cid = identifier(channel.get("id"))
            if not cid or channel.get("type", channel.get("channel_type")) != "DM":
                continue
            endpoint = f"{root}/channels/{cid}/messages"
            dialog = channel.get("name") or channel.get("title") or ""
            for messages in clickup.pages(endpoint, content_format="text/plain"):
                for message in messages:
                    event = chat_event(message, cid, since, names=names, dialog=dialog)
                    if event:
                        yield event
                    mid = identifier(message.get("id"))
                    if not mid or not message.get("replies_count"):
                        continue
                    for replies in clickup.pages(f"{root}/messages/{mid}/replies", content_format="text/plain"):
                        for reply in replies:
                            event = chat_event(reply, cid, since, mid, names=names, dialog=dialog)
                            if event:
                                yield event
                if not messages or all(int(row.get("date") or 0) < since for row in messages):
                    break


def chat_event(message, channel, since, parent="", *, names=None, dialog=""):
    mid = identifier(message.get("id"))
    uid = identifier(message.get("user_id"))
    if not mid or not uid or uid == OWNER or int(message.get("date") or 0) < since:
        return None
    href = f"https://app.clickup.com/{WORKSPACE}/v/chat/{channel}?message={parent or mid}"
    sender = dict(message.get("user") or {}, id=uid)
    author = display_name(sender, names)
    label = "Ответ в личном диалоге" if parent else "Личное сообщение"
    return Event(f"dm:{channel}:{mid}", label,
                 str(message.get("content") or "Сообщение без текста. Откройте оригинал."), href,
                 actor=author, dialog=dialog or f"Личный чат с {author}")


class Bridge:
    def __init__(self, state, topic, private_chat, mode, clickup, telegram):
        self.state = state
        self.topic = topic
        self.private_chat = private_chat
        self.mode = mode
        self.clickup = clickup
        self.telegram = telegram
        self.names = {}
        self.names_refresh_at = 0

    def enqueue(self, event):
        if self.mode == "full":
            routes = [("topic", GROUP, self.topic, True)]
        else:
            routes = [
                ("topic", GROUP, self.topic, False),
                ("private", self.private_chat, None, True),
            ]
        self.state.enqueue(event, routes, self.mode)

    def register(self):
        who = self.clickup.call("v2/user")
        if str(who.get("user", {}).get("id")) != OWNER:
            raise ValueError("ClickUp credential belongs to a different account")
        self.refresh_names()
        self.telegram.call("getChat", chat_id=GROUP)
        if self.mode == "links":
            self.telegram.call("getChat", chat_id=self.private_chat)
        hook_id = self.state.get("hook_id")
        if not hook_id:
            result = self.clickup.call(f"v2/team/{WORKSPACE}/webhook",
                                       body={"endpoint": WEBHOOK_URL, "events": EVENTS})
            hook = result.get("webhook") or {}
            hook_id = identifier(hook.get("id") or result.get("id"))
            if not hook_id or not hook.get("secret"):
                raise ValueError("ClickUp returned no webhook ID or signing secret")
            self.state.set(hook_id=hook_id, hook_secret=hook["secret"])
        elif self.state.get("hook_events") != json.dumps(EVENTS):
            self.clickup.call(f"v2/webhook/{quote(hook_id)}", method="PUT",
                              body={"endpoint": WEBHOOK_URL, "events": EVENTS, "status": "active"})
        self.state.set(hook_events=json.dumps(EVENTS))
        if not self.state.get("assigned_seeded"):
            self.seed_assigned_tasks()
        if not self.state.get("enabled_at"):
            self.state.set(enabled_at=millis())
        LOG.info("ClickUp relay connected for workspace %s", WORKSPACE)

    def refresh_names(self):
        teams = self.clickup.call("v2/team").get("teams", [])
        team = next((team for team in teams if str(team.get("id")) == WORKSPACE), None)
        if team is None:
            raise ValueError("ClickUp credential has no access to the configured workspace")
        self.names = workspace_names(team)
        self.names_refresh_at = time.monotonic() + 900

    def seed_assigned_tasks(self):
        page = 0
        while True:
            result = self.clickup.call(f"v2/team/{WORKSPACE}/task",
                                       {"assignees[]": OWNER, "include_closed": "true", "subtasks": "true", "page": page})
            tasks = result["tasks"]
            for task in tasks:
                task_id = identifier(task.get("id"))
                if task_id and includes_owner(task.get("assignees") or []):
                    self.state.remember_task(task_id, str(task.get("name") or task_id))
            if not tasks or result.get("last_page") is True or len(tasks) < 100:
                break
            page += 1
        self.state.set(assigned_seeded=millis())

    def process_webhooks(self):
        for key, raw in self.state.pending_webhooks():
            try:
                for event in task_events(self.clickup, self.state, json.loads(raw), self.names):
                    self.enqueue(event)
            except APIError as error:
                self.state.finish_webhook(key, max(error.retry, 75))
                LOG.warning("Task notification deferred: %s", error)
            except (TypeError, ValueError, AttributeError) as error:
                self.state.finish_webhook(key)
                LOG.warning("Invalid task event: %s", type(error).__name__)
            else:
                self.state.finish_webhook(key)

    def work(self):
        registered = False
        next_poll = 0
        while True:
            if self.clickup is None or self.mode == "pending":
                time.sleep(10)
                continue
            if time.monotonic() >= next_poll:
                started = millis()
                try:
                    if not registered:
                        self.register()
                        registered = True
                    since = max(int(self.state.get("enabled_at")),
                                int(self.state.get("last_poll", started)) - LOOKBACK_MS)
                    if time.monotonic() >= self.names_refresh_at:
                        try:
                            self.refresh_names()
                        except (APIError, ValueError):
                            self.names_refresh_at = time.monotonic() + POLL_INTERVAL
                    for event in chat_events(self.clickup, since, self.names):
                        self.enqueue(event)
                    self.state.set(last_poll=started)
                    next_poll = time.monotonic() + POLL_INTERVAL
                except (APIError, ValueError, TypeError) as error:
                    LOG.warning("ClickUp poll deferred: %s", error)
                    next_poll = time.monotonic() + max(POLL_INTERVAL, getattr(error, "retry", 0))
            if registered:
                self.process_webhooks()
                self.state.deliver(self.telegram, self.mode)
            time.sleep(2)


def handler_for(bridge):
    class Handler(BaseHTTPRequestHandler):
        def finish_status(self, code):
            self.send_response(code)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            self.finish_status(204 if self.path == "/healthz" else 404)

        def do_POST(self):
            if self.path != WEBHOOK_PATH:
                return self.finish_status(404)
            secret = bridge.state.get("hook_secret")
            if not secret or bridge.mode == "pending" or bridge.clickup is None:
                return self.finish_status(503)
            length = self.headers.get("Content-Length", "")
            if not length.isdecimal() or not 0 < int(length) <= BODY_LIMIT:
                return self.finish_status(413)
            body = self.rfile.read(int(length))
            actual = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
            if not hmac.compare_digest(actual, self.headers.get("X-Signature", "").lower()):
                return self.finish_status(401)
            try:
                data = json.loads(body)
                if data.get("webhook_id") != bridge.state.get("hook_id"):
                    return self.finish_status(403)
                if data.get("event") in EVENTS and identifier(data.get("task_id")):
                    bridge.state.receive_webhook(data)
            except (ValueError, TypeError, AttributeError):
                return self.finish_status(400)
            self.finish_status(204)

        def log_message(self, *_):
            pass

    return Handler


def main():
    global WORKSPACE, OWNER, GROUP, WEBHOOK_PATH, WEBHOOK_URL
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    secrets = Path(os.environ["CREDENTIALS_DIRECTORY"])
    config = json.loads((secrets / "route.json").read_text())
    WORKSPACE, OWNER = (str(int(config[k])) for k in ("workspace", "owner"))
    GROUP = int(config["group"])
    WEBHOOK_URL = config["webhook_url"]
    address = urlsplit(WEBHOOK_URL)
    if (address.scheme != "https" or not address.hostname or address.username
            or address.query or address.fragment or not address.path.startswith("/")):
        raise ValueError("Provide the public HTTPS webhook URL without credentials or a query")
    WEBHOOK_PATH = address.path
    mode = config["mode"]
    if mode not in ("pending", "links", "full"):
        raise ValueError("Invalid relay mode")
    state = State(Path(os.environ["STATE_DIRECTORY"]) / "state.sqlite3")
    clickup_file = secrets / "clickup.token"
    token = clickup_file.read_text().strip() if clickup_file.exists() else ""
    telegram = Telegram((secrets / "telegram.token").read_text().strip())
    bridge = Bridge(state, int(config["topic"]), int(config["private_chat"]), mode,
                    ClickUp(token) if token else None, telegram)
    LOG.info("Relay running, awaiting configuration: %s", not token or mode == "pending")
    threading.Thread(target=bridge.work, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", 8796), handler_for(bridge)).serve_forever()


if __name__ == "__main__":
    main()
