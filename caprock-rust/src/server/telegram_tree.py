"""Desktop-only Telegram metadata adapter. Orbit owns the protected login."""
import asyncio
import base64
import contextlib
import io
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
from types import SimpleNamespace

sys.path.insert(0, str(Path(os.environ["LOCALAPPDATA"]) / "Orbit"))
import telegram_client as orbit
from telethon import functions as F, types as T, utils


def matches(f, d, kind):
    raw = d.dialog
    settings = raw.notify_settings
    mute = getattr(settings, "mute_until", None)
    muted = mute.timestamp() > time.time() if hasattr(mute, "timestamp") else bool(mute)
    return (getattr(f, kind, False)
            and not (getattr(f, "exclude_archived", False) and d.archived)
            and not (getattr(f, "exclude_muted", False) and muted)
            and not (getattr(f, "exclude_read", False) and not (d.unread_count or raw.unread_mark)))


CACHE = orbit.ROOT / "deca-dialogs.dpapi"


def cached(owner):
    try:
        value = json.loads(orbit.crypt(CACHE.read_bytes(), False))
        if value.get("version") == 2 and value["owner"] == owner and time.time() - value["time"] < 86400:
            return value
    except Exception:
        pass
    return {}


def persist(snapshot):
    temp = CACHE.with_suffix(f".{os.getpid()}.tmp")
    temp.write_bytes(orbit.crypt(json.dumps(snapshot).encode(), True))
    temp.replace(CACHE)


async def portrait(c, entity):
    if not getattr(entity, "photo", None):
        return None
    with contextlib.suppress(Exception):
        photo = await c.download_profile_photo(entity, bytes, download_big=False)
        if photo:
            return base64.b64encode(photo).decode()
    return None


async def parallel(*calls):
    # Drain sibling reads before the next request borrows this connection.
    results = await asyncio.gather(*calls, return_exceptions=True)
    for result in results:
        if isinstance(result, BaseException):
            raise result
    return results


async def tree(c, owner):
    settings, dialogs = await parallel(
        c(F.messages.GetDialogFiltersRequest()), c.get_dialogs(ignore_migrated=True))
    folders = []
    rows = []
    for d in dialogs:
        e = d.entity
        kind = ("groups" if d.is_group else "broadcasts" if d.is_channel else
                "bots" if getattr(e, "bot", False) else
                "contacts" if getattr(e, "contact", False) else "non_contacts")
        mute = getattr(d.dialog.notify_settings, "mute_until", None)
        rows.append(dict(chat=str(d.id), title=d.name or str(d.id), kind=kind,
                         forum=bool(d.is_group and getattr(e, "forum", False)),
                         **(bot_permissions(e) if d.is_group else {}),
                         can_manage=bool(getattr(e, "creator", False) or getattr(e, "admin_rights", None)),
                         pinned=bool(d.pinned), unread=d.unread_count,
                         muted=mute.timestamp() > time.time() if hasattr(mute, "timestamp") else bool(mute),
                         self=bool(getattr(e, "is_self", False)), photo=bool(getattr(e, "photo", None))))
    limit = asyncio.Semaphore(3)

    async def load_avatar(row, entity):
        async with limit:
            row["avatar"] = await portrait(c, entity)

    async def load_topics(row, entity):
        async with limit:
            with contextlib.suppress(Exception):
                row.update(await topics(c, entity))

    await asyncio.gather(*(load(r, d.entity) for r, d in zip(rows, dialogs) if r["forum"]
                           for load in (load_topics, load_avatar)))
    for f in settings.filters:
        if isinstance(f, T.DialogFilterDefault):
            continue
        pins = [utils.get_peer_id(p) for p in f.pinned_peers]
        include = {utils.get_peer_id(p) for p in f.include_peers}
        exclude = {utils.get_peer_id(p) for p in getattr(f, "exclude_peers", [])}
        ids = pins + [d.id for d, row in zip(dialogs, rows) if d.id not in pins and d.id not in exclude
                      and (d.id in include or matches(f, d, row["kind"]))]
        folders.append(dict(title=f.title.text, ids=list(map(str, ids))))
    result = dict(rows=rows, folders=folders, archived=[str(d.id) for d in dialogs if d.archived])
    result["profile"] = hashlib.sha256(str(owner).encode()).hexdigest()[:16]
    peers = {str(d.id): [type(d.input_entity).__name__, d.entity.id, getattr(d.entity, "access_hash", 0)]
             for d in dialogs}
    persist(dict(owner=owner, time=time.time(), peers=peers, tree=result, version=2))
    return result


async def topics(c, group):
    found = {}
    date, msg, topic = None, 0, 0
    while True:
        page = await c(F.messages.GetForumTopicsRequest(group, date, msg, topic, 100))
        valid = [r for r in page.topics if isinstance(r, T.ForumTopic)]
        before = len(found)
        for r in valid:
            found[r.id] = dict(thread=r.id, name=r.title, closed=bool(r.closed or r.hidden), color=r.icon_color,
                               pinned=bool(r.pinned), mine=bool(r.my), unread=r.unread_count)
        if not valid or len(found) >= page.count or len(found) == before:
            break
        last = valid[-1]
        msg, topic = last.top_message, last.id
        date = last.date if getattr(page, "order_by_create_date", False) else next(
            (m.date for m in page.messages if m.id == msg and hasattr(m, "date")), last.date)
    return dict(topics=list(found.values()))


ACTIONS = {
    "archive": "\u041f\u0435\u0440\u0435\u043c\u0435\u0441\u0442\u0438\u0442\u044c \u0447\u0430\u0442 \u0432 \u0430\u0440\u0445\u0438\u0432",
    "restore": "\u0412\u0435\u0440\u043d\u0443\u0442\u044c \u0438\u0437 \u0430\u0440\u0445\u0438\u0432\u0430",
    "pin": "\u0417\u0430\u043a\u0440\u0435\u043f\u0438\u0442\u044c \u0447\u0430\u0442",
    "unpin": "\u041e\u0442\u043a\u0440\u0435\u043f\u0438\u0442\u044c \u0447\u0430\u0442",
    "read": "\u041e\u0442\u043c\u0435\u0442\u0438\u0442\u044c \u043f\u0440\u043e\u0447\u0438\u0442\u0430\u043d\u043d\u044b\u043c",
    "mute": "\u041e\u0442\u043a\u043b\u044e\u0447\u0438\u0442\u044c \u0443\u0432\u0435\u0434\u043e\u043c\u043b\u0435\u043d\u0438\u044f",
    "unmute": "\u0412\u043a\u043b\u044e\u0447\u0438\u0442\u044c \u0443\u0432\u0435\u0434\u043e\u043c\u043b\u0435\u043d\u0438\u044f",
    "rename": "\u041f\u0435\u0440\u0435\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u0442\u044c \u0433\u0440\u0443\u043f\u043f\u0443",
    "addTopic": "\u0421\u043e\u0437\u0434\u0430\u0442\u044c \u0442\u0435\u043c\u0443",
    "renameTopic": "\u041f\u0435\u0440\u0435\u0438\u043c\u0435\u043d\u043e\u0432\u0430\u0442\u044c \u0442\u0435\u043c\u0443",
    "closeTopic": "\u0417\u0430\u043a\u0440\u044b\u0442\u044c \u0442\u0435\u043c\u0443",
    "reopenTopic": "\u041e\u0442\u043a\u0440\u044b\u0442\u044c \u0442\u0435\u043c\u0443",
    "deleteTopic": "\u0423\u0434\u0430\u043b\u0438\u0442\u044c \u0442\u0435\u043c\u0443 \u0441\u043e \u0432\u0441\u0435\u0439 \u043f\u0435\u0440\u0435\u043f\u0438\u0441\u043a\u043e\u0439 \u0434\u043b\u044f \u0432\u0441\u0435\u0445 \u0443\u0447\u0430\u0441\u0442\u043d\u0438\u043a\u043e\u0432 \u0431\u0435\u0437 \u0432\u043e\u0437\u043c\u043e\u0436\u043d\u043e\u0441\u0442\u0438 \u0432\u043e\u0441\u0441\u0442\u0430\u043d\u043e\u0432\u043b\u0435\u043d\u0438\u044f",
    "pinTopic": "\u0417\u0430\u043a\u0440\u0435\u043f\u0438\u0442\u044c \u0442\u0435\u043c\u0443",
    "unpinTopic": "\u041e\u0442\u043a\u0440\u0435\u043f\u0438\u0442\u044c \u0442\u0435\u043c\u0443",
    "deleteChat": "\u0423\u0434\u0430\u043b\u0438\u0442\u044c \u043b\u0438\u0447\u043d\u0443\u044e \u043f\u0435\u0440\u0435\u043f\u0438\u0441\u043a\u0443 \u0442\u043e\u043b\u044c\u043a\u043e \u0443 \u0441\u0435\u0431\u044f \u0431\u0435\u0437 \u0432\u043e\u0437\u043c\u043e\u0436\u043d\u043e\u0441\u0442\u0438 \u0432\u043e\u0441\u0441\u0442\u0430\u043d\u043e\u0432\u043b\u0435\u043d\u0438\u044f",
    "leave": "\u041f\u043e\u043a\u0438\u043d\u0443\u0442\u044c \u0433\u0440\u0443\u043f\u043f\u0443 \u0438\u043b\u0438 \u043a\u0430\u043d\u0430\u043b",
    "enableForum": "\u0412\u043a\u043b\u044e\u0447\u0438\u0442\u044c \u0442\u0435\u043c\u044b \u0432 \u0433\u0440\u0443\u043f\u043f\u0435",
    "invite": "\u041f\u0440\u0438\u0433\u043b\u0430\u0441\u0438\u0442\u044c \u0432 \u0433\u0440\u0443\u043f\u043f\u0443",
}


def management_prompt(req, name, topic=None):
    op, chat = req["op"], req["chat"]
    target = f"{name} ({chat})"
    if op in ("rename", "renameTopic", "addTopic", "invite"):
        target += f"\n\u2192 {req.get('title', '').strip()}"
    if topic is not None:
        target += f"\n# {topic} ({req['thread']})"
    return f"{ACTIONS[op]}?\n\n{target}"


def local_preview(req, cache):
    # A cached target can only produce a preview. The write path independently
    # reconstructs the prompt using the live Telegram entity and topic.
    op = req.get("op")
    if op not in ACTIONS or not cache or req.get("profile") != cache["tree"]["profile"]:
        return
    row = next((r for r in cache["tree"]["rows"] if r["chat"] == req["chat"]), None)
    if not row:
        return
    topic = None
    if op.endswith("Topic") and op != "addTopic":
        topic = next((r["name"] for r in row.get("topics", []) if r["thread"] == req.get("thread")), None)
        if topic is None:
            return
    orbit.confirm(management_prompt(req, row["title"], topic))


async def manage(c, entity, req, cache):
    op = req.get("op")
    if op not in ACTIONS or not cache or req.get("profile") != cache["tree"]["profile"]:
        return dict(error="stale")
    chat = req["chat"]
    row = next((r for r in cache["tree"]["rows"] if r["chat"] == chat), None)
    if not row:
        return dict(error="stale")
    title = req.get("title", "").strip()
    topic_title = None
    if op in ("rename", "renameTopic", "addTopic", "invite"):
        if not title or len(title) > 128 or any(ord(ch) < 32 for ch in title):
            return dict(error="title")
    thread = req.get("thread", 0)
    if op.endswith("Topic"):
        orbit.require_group(entity)
        if not entity.forum:
            return dict(error="forum")
        if op != "addTopic":
            result = await c(F.messages.GetForumTopicsByIDRequest(entity, [thread]))
            topic = next((t for t in result.topics if isinstance(t, T.ForumTopic) and t.id == thread), None)
            if not topic or (op == "deleteTopic" and thread == 1):
                return dict(error="stale")
            topic_title = topic.title
    def still_linked():
        return op in ("deleteTopic", "deleteChat", "leave") and any(
            str(r["chat"]) == chat and (op != "deleteTopic" or r["thread"] == thread)
            for r in orbit.links())
    if still_linked():
        return dict(error="linked")
    try:
        orbit.confirm(management_prompt(req, utils.get_display_name(entity), topic_title))
    except orbit.Stop:
        return dict(error="cancelled")
    if still_linked():
        return dict(error="linked")
    if op in ("archive", "restore"):
        await c.edit_folder(entity, folder=int(op == "archive"))
        archived = cache["tree"]["archived"]
        archived[:] = [x for x in archived if x != chat]
        if op == "archive":
            archived.append(chat)
        row["pinned"] = False
    elif op in ("pin", "unpin"):
        await c(F.messages.ToggleDialogPinRequest(T.InputDialogPeer(await c.get_input_entity(entity)), pinned=op == "pin"))
        row["pinned"] = op == "pin"
    elif op == "read":
        await c.send_read_acknowledge(entity, clear_mentions=True, clear_reactions=True, max_id=2147483647)
        row["unread"] = 0
    elif op in ("mute", "unmute"):
        peer = T.InputNotifyPeer(await c.get_input_entity(entity))
        await c(F.account.UpdateNotifySettingsRequest(peer, T.InputPeerNotifySettings(
            mute_until=2147483647 if op == "mute" else 0)))
        row["muted"] = op == "mute"
    elif op == "rename":
        if isinstance(entity, T.Chat):
            await c(F.messages.EditChatTitleRequest(entity.id, title))
        else:
            await c(F.channels.EditTitleRequest(entity, title))
        row["title"] = title
    elif op == "invite":
        orbit.require_group(entity)
        if not title.startswith("@"):
            return dict(error="title")
        await c(F.channels.InviteToChannelRequest(entity, [await orbit.resolve(c, title)]))
    elif op in ("deleteChat", "leave"):
        if (op == "deleteChat") != isinstance(entity, T.User) or getattr(entity, "is_self", False):
            return dict(error="stale")
        await c.delete_dialog(entity, revoke=False)
        cache["tree"]["rows"].remove(row)
    elif op == "enableForum":
        orbit.require_group(entity)
        await c(F.channels.ToggleForumRequest(entity, enabled=True, tabs=False, sidebar=False))
        row["forum"] = True
    elif op == "addTopic":
        await c(F.messages.CreateForumTopicRequest(entity, title))
    elif op == "deleteTopic":
        await c(F.messages.DeleteTopicHistoryRequest(entity, thread))
    elif op in ("pinTopic", "unpinTopic"):
        await c(F.messages.UpdatePinnedForumTopicRequest(entity, thread, op == "pinTopic"))
    elif op == "renameTopic":
        await c(F.messages.EditForumTopicRequest(entity, thread, title=title))
    elif op in ("closeTopic", "reopenTopic"):
        await c(F.messages.EditForumTopicRequest(entity, thread, closed=op == "closeTopic"))
    if op.endswith("Topic") or op == "enableForum":
        row.update(await topics(c, entity))
    persist(cache)
    return dict(ok=True, row=row)


def bot_permissions(group):
    owner = bool(getattr(group, "creator", False))
    admin = getattr(group, "admin_rights", None)
    denied = any(getattr(getattr(group, key, None), "invite_users", False)
                 for key in ("banned_rights", "default_banned_rights"))
    invite = owner or bool(getattr(admin, "invite_users", False)) or (not admin and not denied)
    promote = owner or bool(getattr(admin, "add_admins", False) and getattr(admin, "manage_topics", False))
    return dict(canInvite=invite, canPromote=promote, admin=bool(owner or admin))


async def resolve_chat(c, cache, chat):
    peer = cache.get("peers", {}).get(chat)
    if peer and peer[0] in ("InputPeerChannel", "InputPeerUser", "InputPeerChat"):
        ref = T.InputPeerChat(peer[1]) if peer[0] == "InputPeerChat" else (
            T.InputPeerChannel if peer[0] == "InputPeerChannel" else T.InputPeerUser)(*peer[1:])
        group = await c.get_entity(ref)
    else:
        group = await orbit.resolve(c, chat)
    return group if str(utils.get_peer_id(group)) == chat else None


async def resolve_bot(c):
    name = await asyncio.to_thread(orbit.bot_name)
    return name, await c.get_entity("@" + name)


async def alfred(c, group, action, identity):
    """Check the configured bot by ID. Membership never depends on a topic."""
    if group is None:
        return dict(error="forum")
    basic = isinstance(group, T.Chat)
    if not basic:
        orbit.require_group(group)
    name, bot = identity
    if not isinstance(bot, T.User) or not bot.bot or bot.deleted:
        return dict(error="bot")
    forum = bool(getattr(group, "forum", False))

    async def status():
        if basic:
            info = await c(F.messages.GetFullChatRequest(group.id))
            participants = getattr(info.full_chat.participants, "participants", None)
            if participants is None:
                return dict(error="unknown")
            member = next((p for p in participants if p.user_id == bot.id), None)
        else:
            member = await orbit.participant(c, group, bot)
        if isinstance(member, T.ChannelParticipantBanned):
            return dict(error="blocked")
        present = member is not None and not isinstance(member, T.ChannelParticipantLeft)
        rights = bool(getattr(getattr(member, "admin_rights", None), "manage_topics", False))
        return dict(bot=name, present=present, forum=forum, topics=rights,
                    ready=present and (not forum or rights), **bot_permissions(group))

    state = await status()
    if state.get("error") or action == "alfred-status" or state["ready"]:
        return state
    try:
        if action == "alfred-add" and not state["present"]:
            if not state["canInvite"]:
                return dict(error="permission")
            orbit.confirm(f"\u0414\u043e\u0431\u0430\u0432\u0438\u0442\u044c @{name} "
                          f"\u0432 \u0433\u0440\u0443\u043f\u043f\u0443?\n\n"
                          f"{group.title} ({utils.get_peer_id(group)})")
            if basic:
                await c(F.messages.AddChatUserRequest(group.id, bot, fwd_limit=0))
            else:
                await c(F.channels.InviteToChannelRequest(group, [bot]))
        elif action == "alfred-rights" and forum and state["present"]:
            if not state["canPromote"]:
                return dict(error="permission")
            with contextlib.redirect_stdout(io.StringIO()):
                await orbit.promote(c, group, bot, ["manage_topics"])
        return await status()
    except orbit.Stop as exc:
        return dict(error="cancelled" if str(exc) == "Cancelled" else "permission")


async def alfred_batch(c, cache, chats):
    # Only reads run concurrently. Each chat keeps its own error state.
    limit = asyncio.Semaphore(3)
    chats = list(dict.fromkeys(chats))
    missing = set(chats).difference(cache.get("peers", {}))

    async def scan():
        # A cold cache needs one dialog scan for the whole batch.
        found = {}
        async with limit:
            async for dialog in c.iter_dialogs():
                chat = str(dialog.id)
                if chat in missing and str(utils.get_peer_id(dialog.entity)) == chat:
                    found[chat] = dialog.entity
                    if len(found) == len(missing):
                        break
        return found

    dialogs = asyncio.create_task(scan()) if missing else None
    identity = asyncio.create_task(resolve_bot(c))

    async def check(chat):
        try:
            if chat in missing:
                group = (await dialogs).get(chat)
            else:
                async with limit:
                    group = await resolve_chat(c, cache, chat)
            bot = await identity
            async with limit:
                return await alfred(c, group, "alfred-status", bot)
        except Exception as exc:
            return dict(error=type(exc).__name__)

    _, *states = await parallel(identity, *(check(chat) for chat in chats))
    return dict(states=dict(zip(chats, states)))


async def bind(c, group, req):
    # Orbit resolves the configured bot and calls promote before confirming
    # its command. Binding in DECA may only verify rights, never grant them.
    # The worker dispatches one request at a time.
    promote, confirm = orbit.promote, orbit.confirm
    verified = False

    class NotReady(Exception):
        pass

    async def verify(client, target, bot, rights):
        nonlocal verified
        if client is not c or target is not group or rights != ["manage_topics"]:
            raise NotReady
        state = await alfred(c, group, "alfred-status", (bot.username, bot))
        if not state.get("ready"):
            raise NotReady
        verified = True

    def approve(text):
        if not verified:
            raise NotReady
        confirm(text)

    orbit.promote, orbit.confirm = verify, approve
    try:
        await orbit.bind(c, group, req["session"], req["thread"] or None, req["name"])
        return dict(bound=True)
    except NotReady:
        return dict(error="alfred")
    finally:
        orbit.promote, orbit.confirm = promote, confirm


class Preview(Exception):
    pass


def install_confirmation(req, owner):
    approved = req.pop("approval", None)

    def confirm(text):
        nonlocal approved
        payload = json.dumps([owner, req, text], sort_keys=True).encode()
        key = hashlib.sha256(payload).hexdigest()
        if approved != key:
            raise Preview(text, key)
        approved = None

    orbit.confirm = confirm


class Connection:
    def __init__(self):
        self.client = self.identity = self.me = None

    async def close(self):
        c, self.client = self.client, None
        self.identity = self.me = None
        if c:
            await c.disconnect()

    async def acquire(self, data):
        identity = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).digest()
        if self.client and (self.identity != identity or not self.client.is_connected()):
            await self.close()
        if not self.client:
            self.client = orbit.client_for(data)
            await self.client.connect()
            self.me = await self.client.get_me()
            self.identity = identity
        if not self.me or self.me.id != data["owner"]:
            await self.close()
            return None, None
        return self.client, self.me


async def main(req, connection=None):
    if req.get("action") == "warm":
        return dict(ok=True)
    if "chats" in req:
        chats = req["chats"]
        if (req["action"] != "alfred-status" or "chat" in req or not isinstance(chats, list)
                or not 1 <= len(chats) <= 12 or not all(
                    isinstance(x, str) and re.fullmatch(r"-[1-9][0-9]{0,18}", x) and int(x) >= -(2**63)
                    for x in chats)):
            return dict(error="chats")
    data = orbit.read()
    if not data:
        return dict(error="login")
    live = req.pop("livePreview", False) is True
    preview = "approval" not in req
    install_confirmation(req, data["owner"])
    cache = {} if req["action"] in ("create", "account") else cached(data["owner"])
    if req["action"] == "tree" and cache and not req.get("refresh"):
        return cache["tree"]
    if req["action"] == "tree" and req.get("cacheOnly") is True:
        return dict(miss=True)
    if preview and not live and req["action"] == "manage":
        local_preview(req, cache)
        return dict(livePreview=True)
    if preview and req["action"] == "create":
        title = req["title"].strip()
        if not title or any(ord(ch) < 32 for ch in title):
            return dict(error="title")
        await orbit.execute(None, SimpleNamespace(cmd="create", title=title, session=None))
        return dict(error="unconfirmed")
    pool = connection or Connection()
    try:
        c, me = await pool.acquire(data)
        if not me:
            return dict(error="login")
        if req["action"] == "account":
            return dict(title=me.first_name or utils.get_display_name(me), username=me.username,
                        avatar=await portrait(c, me))
        if req["action"] == "create":
            title = req["title"].strip()
            if not title or any(ord(ch) < 32 for ch in title):
                return dict(error="title")
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                await orbit.execute(c, SimpleNamespace(cmd="create", title=title, session=None))
            created = json.loads(output.getvalue())
            with contextlib.suppress(OSError):
                CACHE.unlink(missing_ok=True)
            return dict(chat=str(created["created"]), title=title, forum=created["forum"])
        if req["action"] == "tree":
            return await tree(c, me.id)
        if "chats" in req:
            return await alfred_batch(c, cache, req["chats"])
        if req["action"] in ("alfred-status", "alfred-add", "alfred-rights"):
            group, identity = await parallel(resolve_chat(c, cache, req["chat"]), resolve_bot(c))
            return await alfred(c, group, req["action"], identity)
        group = await resolve_chat(c, cache, req["chat"])
        if group is None:
            return dict(error="forum")
        if req["action"] == "manage":
            return await manage(c, group, req, cache)
        orbit.require_group(group)
        if not group.forum:
            return dict(error="forum")
        if req["action"] == "topics":
            return await topics(c, group)
        if req["action"] == "bind":
            return await bind(c, group, req)
    finally:
        if connection is None:
            await pool.close()


async def dispatch(raw, connection):
    try:
        request = json.loads(raw)
        timeout = 240 if request["action"] in ("bind", "create", "manage", "alfred-add", "alfred-rights") else 150
        with contextlib.redirect_stdout(io.StringIO()):
            return await asyncio.wait_for(main(request, connection), timeout)
    except Preview as prompt:
        return dict(prompt=prompt.args[0], key=prompt.args[1])
    except Exception as exc:
        if isinstance(exc, (ConnectionError, asyncio.TimeoutError)):
            await connection.close()
        return dict(error=type(exc).__name__)
    finally:
        orbit.confirm = ORIGINAL_CONFIRM


ORIGINAL_CONFIRM = orbit.confirm


async def serve(worker):
    connection = Connection()
    try:
        while True:
            if worker:
                line = asyncio.create_task(asyncio.to_thread(sys.stdin.buffer.readline))
                done, _ = await asyncio.wait([line], timeout=120)
                if not done:
                    await connection.close()
                raw = await line
            else:
                raw = sys.stdin.buffer.read()
            if not raw:
                break
            result = await dispatch(raw, connection)
            print(json.dumps(result, ensure_ascii=True), flush=True)
            if not worker:
                break
    finally:
        await connection.close()


if __name__ == "__main__":
    asyncio.run(serve("--worker" in sys.argv))
