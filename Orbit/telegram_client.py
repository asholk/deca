"""On-demand, personal Telegram client for Orbit. No listener or history cache."""
import argparse
import asyncio
import ctypes as ct
from ctypes import wintypes as wt
import json
import os
from pathlib import Path
import re
import sys
import tkinter as tk
from tkinter import messagebox, scrolledtext
from urllib import request
from telethon import TelegramClient, functions as F, types as T, errors, utils
from telethon.sessions import StringSession

ROOT = Path(os.environ["LOCALAPPDATA"]) / "Orbit"
PROFILE = ROOT / "telegram.dpapi"
BASE = "http://127.0.0.1:22777/api/"
RIGHTS = ("manage_topics", "pin_messages", "delete_messages", "invite_users",
          "change_info", "ban_users", "manage_call", "add_admins")
WINDOW = None


class Stop(Exception):
    pass


def window():
    global WINDOW
    if WINDOW is None:
        WINDOW = tk.Tk()
        WINDOW.withdraw()
        WINDOW.attributes("-topmost", True)
    return WINDOW


def confirm(text):
    if not messagebox.askyesno("Orbit · Telegram", text, default="no", parent=window()):
        raise Stop("Cancelled")


class Blob(ct.Structure):
    _fields_ = [("length", wt.DWORD), ("data", ct.POINTER(ct.c_ubyte))]


def crypt(data, protect):
    buf = (ct.c_ubyte * len(data)).from_buffer_copy(data)
    source, dest = Blob(len(data), buf), Blob()
    api = ct.windll.crypt32
    fn = api.CryptProtectData if protect else api.CryptUnprotectData
    if not fn(ct.byref(source), None, None, None, None, 1, ct.byref(dest)):
        raise Stop("Windows could not access the protected Telegram profile.")
    try:
        return ct.string_at(dest.data, dest.length)
    finally:
        ct.windll.kernel32.LocalFree(ct.cast(dest.data, ct.c_void_p))


def save(data):
    ROOT.mkdir(exist_ok=True, parents=True)
    tmp = PROFILE.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_bytes(crypt(json.dumps(data).encode(), True))
    tmp.replace(PROFILE)


def read():
    return json.loads(crypt(PROFILE.read_bytes(), False)) if PROFILE.exists() else {}


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def deca(path):
    client = request.build_opener(request.ProxyHandler({}), NoRedirect)
    req = request.Request(BASE + path, headers={"X-Caprock-Rust": "1"})
    with client.open(req, timeout=12) as res:
        return json.load(res)


def bot_name():
    state = deca("telegram-status")
    via = state.get("via") or {}
    bot = state.get("bot_username")
    if via:
        bot = next((h.get("bot_username") for h in deca("telegram-holders")["computers"]
                    if h.get("holder") and h["id"] == via.get("machine")), None)
    if not bot or not re.fullmatch(r"[a-zA-Z0-9_]{5,32}", bot):
        raise Stop("No linked Alfred bot in DECA.")
    return bot


def live_sessions():
    return {s["session_id"] for s in deca("target/local/sessions")
            if s.get("owned") and s.get("status") in ("idle", "active", "waiting")
            and not s.get("alfred_private")}


def links():
    return deca("target/local/nexus").get("topics") or []


def emit(**data):
    print(json.dumps(data, ensure_ascii=True), flush=True)


def view(text):
    root = window()
    root.title("Orbit · Telegram")
    root.attributes("-topmost", False)
    root.geometry("920x680")
    box = scrolledtext.ScrolledText(root, wrap="word", font=("Segoe UI", 11), padx=18, pady=14)
    box.pack(fill="both", expand=True)
    box.insert("end", text or "Нет результатов")
    box.config(state="disabled")
    root.deiconify()
    root.mainloop()


def client_for(data):
    return TelegramClient(StringSession(data.get("session")), data["api_id"], data["api_hash"],
                          device_model="Orbit Desktop", receive_updates=False,
                          request_retries=0, connection_retries=1, flood_sleep_threshold=0)


async def connect_account(data, ui):
    if not data:
        error = ""
        while True:
            aid, ahash = [v.strip() for v in await ui.prompt("app", error=error)]
            if re.fullmatch(r"[1-9][0-9]{0,9}", aid) and re.fullmatch("[0-9a-fA-F]{32}", ahash):
                break
            error = "Проверьте числовой api_id и 32 символа api_hash."
        data = {"api_id": int(aid), "api_hash": ahash}
    c = client_for(data)
    await c.connect()
    try:
        if not await c.is_user_authorized():
            error = ""
            while True:
                phone = re.sub(r"[ ()-]", "", (await ui.prompt("phone", error=error))[0].strip())
                if re.fullmatch(r"\+[1-9][0-9]{6,14}", phone):
                    break
                error = "Укажите номер с кодом страны, начиная с +."
            sent = await c.send_code_request(phone)
            mask = phone[:2] + " ••• ••• " + phone[-4:]
            error = ""
            while True:
                code = (await ui.prompt("code", mask, error))[0].strip()
                try:
                    await c.sign_in(phone, code, phone_code_hash=sent.phone_code_hash)
                    break
                except errors.PhoneCodeInvalidError:
                    error = "Код не подошёл. Проверьте его и повторите ввод."
                except errors.SessionPasswordNeededError:
                    error = ""
                    while True:
                        password = (await ui.prompt("password", error=error))[0]
                        try:
                            await c.sign_in(password=password)
                            break
                        except errors.PasswordHashInvalidError:
                            error = "Неверный облачный пароль. Повторите ввод."
                        finally:
                            del password
                    break
        me = await c.get_me()
        if not me or me.bot:
            raise Stop("Нужен личный аккаунт.")
        save(dict(data, session=c.session.save(), owner=me.id))
        return utils.get_display_name(me)
    finally:
        await c.disconnect()


async def login_flow(ui):
    ui.page("check")
    try:
        name = await connect_account(read(), ui)
    except Exception as exc:
        messages = {
            "PhoneCodeExpiredError": "Срок действия кода истёк. Начните вход заново.",
            "PhoneNumberInvalidError": "Telegram не распознал номер телефона.",
            "ApiIdInvalidError": "Проверьте api_id и api_hash на my.telegram.org/apps.",
            "FloodWaitError": "Telegram ограничил число попыток. Попробуйте позже.",
            "TimeoutError": "Telegram не ответил. Проверьте подключение к сети.",
        }
        await ui.prompt("error", messages.get(type(exc).__name__,
                        "Проверьте подключение и повторите вход. Код ошибки · " + type(exc).__name__))
    else:
        await ui.prompt("done", name)


def login():
    # The isolated interpreter does not put the script directory on sys.path.
    from importlib.util import module_from_spec, spec_from_file_location
    spec = spec_from_file_location("login_window", Path(__file__).with_name("login_window.py"))
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    ui = module.Login()
    asyncio.run(ui.drive(login_flow(ui)))


async def resolve(c, ref):
    if ref == "me":
        return await c.get_me()
    if re.fullmatch(r"-?\d+", ref):
        async for dialog in c.iter_dialogs():
            if dialog.id == int(ref):
                return dialog.entity
        raise Stop("Chat not found in your dialogs. Try its @username.")
    if not re.fullmatch(r"@[a-zA-Z0-9_]{3,32}", ref):
        raise Stop("Use an @username or a numeric dialog ID.")
    return await c.get_entity(ref)


async def participant(c, group, user):
    try:
        return (await c(F.channels.GetParticipantRequest(group, user))).participant
    except errors.UserNotParticipantError:
        return None


def require_group(group):
    if not isinstance(group, T.Channel) or not group.megagroup or getattr(group, "left", False):
        raise Stop("Select a joined supergroup.")


async def promote(c, group, user, rights):
    require_group(group)
    if not isinstance(user, T.User) or user.deleted or user.is_self:
        raise Stop("Select another active Telegram user or bot.")
    member = await participant(c, group, user)
    if isinstance(member, T.ChannelParticipantCreator):
        raise Stop("Already the group owner.")
    if isinstance(member, (T.ChannelParticipantBanned, T.ChannelParticipantLeft)):
        raise Stop("The user is not an active member.")
    old = getattr(member, "admin_rights", None)
    if old and all(getattr(old, name, False) for name in rights):
        return
    if not group.creator and not getattr(group.admin_rights, "add_admins", False):
        raise Stop("You need permission to appoint admins.")
    label = f"{utils.get_display_name(user)} · @{user.username or '-'} · {user.id}"
    action = "Пригласить и назначить" if member is None else "Назначить"
    confirm(f"{group.title} · {utils.get_peer_id(group)}\n{action} администратором?\n{label}\n"
            f"Добавить права: {', '.join(rights)}\nУже выданные права сохранятся.")
    if member is None:
        await c(F.channels.InviteToChannelRequest(group, [user]))
        if not await participant(c, group, user):
            raise Stop("Invitation not accepted. No admin rights assigned.")
        emit(invited=user.id)
    grant = old or T.ChatAdminRights()
    for right in rights:
        setattr(grant, right, True)
    await c(F.channels.EditAdminRequest(group, user, grant, getattr(member, "rank", None) or ""))
    checked = await participant(c, group, user)
    if not all(getattr(getattr(checked, "admin_rights", None), name, False) for name in rights):
        raise Stop("Could not verify admin rights.")


def binding_command(sid, bot, name, topic):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", sid):
        raise Stop("Invalid DECA session ID.")
    if topic is not None:
        if topic < 1:
            raise Stop("Invalid topic number.")
        return f"/project_manager@{bot} {sid}", topic if topic != 1 else None
    if not name or not name.strip() or len(name.strip()) > 128 or "\n" in name or "\r" in name:
        raise Stop("Choose a one-line topic name of up to 128 characters.")
    return f"/project@{bot} {sid} {name.strip()}", None


def check_binding(rows, chat, sid, topic):
    for row in rows:
        if str(row["chat"]) == str(chat) and row["thread"] == topic:
            if row["session"] == sid:
                return row
            raise Stop("This topic already has a different manager.")
        if sid == row["session"] or sid in (row.get("workers") or []):
            raise Stop("Session is already linked. Check DECA before changing its binding.")


async def bind(c, group, sid, topic, name):
    require_group(group)
    if not group.forum:
        raise Stop("Topics must be enabled in this group.")
    chat = utils.get_peer_id(group)
    bot = bot_name()
    cmd, reply = binding_command(sid, bot, name, topic)
    if sid not in live_sessions():
        raise Stop("Choose a running, owned DECA session.")
    rows = links()
    if check_binding(rows, chat, sid, topic):
        emit(bound=True, chat=chat, topic=topic, session=sid)
        return
    label = name
    if topic is not None:
        label = "General"
        if topic != 1:
            result = await c(F.messages.GetForumTopicsByIDRequest(group, [topic]))
            found = next((t for t in result.topics if t.id == topic and isinstance(t, T.ForumTopic)), None)
            if not found or found.closed:
                raise Stop("Topic unavailable or closed.")
            label = found.title
    elif any(str(row["chat"]) == str(chat) and row.get("name") == name for row in rows):
        raise Stop("A linked topic already has this name.")
    user = await c.get_entity("@" + bot)
    if not isinstance(user, T.User) or not user.bot:
        raise Stop("Invalid Alfred account.")
    await promote(c, group, user, ["manage_topics"])
    confirm(f"Группа: {group.title} · {chat}\nТема: {label} · {topic or 'новая'}\n"
            f"Отправить от вашего имени видимую участникам команду?\n{cmd}\n"
            "Альфред на связанном сервере будет получать сообщения. Ответы сессии видны в теме. "
            "Проверьте согласие участников на обработку сообщений.")
    msg = await c.send_message(group, cmd, reply_to=reply, parse_mode=None, link_preview=False)
    emit(command_sent=msg.id, chat=chat)
    for _ in range(10):
        await asyncio.sleep(2)
        for row in links():
            if (str(row["chat"]) == str(chat) and row["session"] == sid
                    and (topic is None or row["thread"] == topic)):
                emit(bound=True, chat=chat, topic=row["thread"], session=sid)
                return
    raise Stop("Command sent, binding unconfirmed. Check Alfred and the paired owner. Do not retry blindly.")


async def execute(c, a):
    if a.cmd == "dialogs":
        return "\n".join([f"{d.id}   {d.name}" async for d in c.iter_dialogs(limit=a.limit)])
    if a.cmd == "create":
        name = a.title.strip()
        if not name or len(name) > 128 or "\n" in name:
            raise Stop("Invalid group name.")
        confirm(f"Создать закрытую супергруппу с темами «{name}» от вашего имени?")
        result = await c(F.channels.CreateChannelRequest(name, "", megagroup=True, forum=True))
        group = next(g for g in result.chats if isinstance(g, T.Channel) and g.megagroup)
        emit(created=utils.get_peer_id(group), forum=bool(group.forum))
        if a.session:
            await bind(c, group, a.session, None, a.name)
        return
    group = await resolve(c, a.chat)
    if a.cmd == "history":
        if a.topic and a.search:
            raise Stop("Telegram ignores server search within a reply thread. Use one filter.")
        if a.topic and a.topic <= 1:
            raise Stop("Use a numbered topic other than General or omit --topic.")
        rows = []
        async for msg in c.iter_messages(group, limit=a.limit, search=a.search,
                                         offset_id=a.before, reply_to=a.topic):
            if msg.ttl_period:
                continue
            rows.append(f"{msg.date.astimezone():%Y-%m-%d %H:%M}   #{msg.id}   {msg.sender_id}\n"
                        f"{msg.raw_text or '[media]'}")
        return "\n\n".join(reversed(rows))
    require_group(group)
    if a.cmd == "members":
        return "\n".join([f"{u.id}   @{u.username or '-'}   {utils.get_display_name(u)}"
                          async for u in c.iter_participants(group, limit=a.limit, search=a.search or "")])
    if a.cmd == "topics":
        if not group.forum:
            raise Stop("This group has no topics.")
        result = await c(F.messages.GetForumTopicsRequest(group, None, 0, 0, a.limit))
        return "\n".join(f"{t.id}   {t.title}" for t in result.topics if isinstance(t, T.ForumTopic))
    if a.cmd == "admin":
        if a.user.isdigit():
            user = None
            try:
                user = await resolve(c, a.user)
            except Stop:
                async for member in c.iter_participants(group, limit=100):
                    if member.id == int(a.user):
                        user = member
                        break
            if user is None:
                raise Stop("Use an @username or a member visible in the first 100 entries.")
        else:
            user = await resolve(c, a.user)
        await promote(c, group, user, a.rights)
        emit(admin=user.id, verified=a.rights)
    if a.cmd == "bind":
        await bind(c, group, a.session, a.topic, a.name)


def parse(argv=None):
    parser = argparse.ArgumentParser(prog="orbit telegram", description="Personal Telegram via MTProto. Reads open locally. Writes require confirmation.")
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ["connect", "status", "logout", "check"]:
        sub.add_parser(name)
    for name in ["dialogs", "history", "topics", "members", "create", "admin", "bind"]:
        p = sub.add_parser(name)
        if name in ("history", "topics", "members", "admin", "bind"):
            p.add_argument("chat", help="Dialog ID or @username")
        if name in ("dialogs", "topics", "history", "members"):
            p.add_argument("--limit", type=int, default=50)
        if name == "members":
            p.add_argument("--search")
        if name == "history":
            p.add_argument("--before", type=int, default=0)
            p.add_argument("--search")
            p.add_argument("--topic", type=int)
        if name == "create":
            p.add_argument("title")
            p.add_argument("--session")
            p.add_argument("--name", help="New topic name")
        if name == "admin":
            p.add_argument("user", help="@username or dialog ID")
            p.add_argument("--rights", choices=RIGHTS, nargs="+", required=True)
        if name == "bind":
            p.add_argument("--session", required=True)
            target = p.add_mutually_exclusive_group(required=True)
            target.add_argument("--topic", type=int)
            target.add_argument("--name")
    a = parser.parse_args(argv)
    if not 1 <= getattr(a, "limit", 1) <= 100:
        parser.error("Use --limit 1..100")
    if a.cmd == "create" and bool(a.session) != bool(a.name):
        parser.error("Use --session and --name together")
    return a


async def run(a):
    if a.cmd == "check":
        emit(alfred=bot_name(), sessions=len(live_sessions()), topics=len(links()), profile=PROFILE.exists())
        return
    data = read()
    if not data:
        if a.cmd == "status":
            return emit(connected=False, reason="setup_required")
        raise Stop("Run orbit telegram connect first.")
    if a.cmd == "create" and a.session:
        binding_command(a.session, bot_name(), a.name, None)
        if a.session not in live_sessions():
            raise Stop("Choose a running, owned DECA session.")
        check_binding(links(), 0, a.session, None)
    c = client_for(data)
    await c.connect()
    try:
        me = await c.get_me()
        if not me or me.id != data["owner"]:
            if a.cmd == "status":
                return emit(connected=False, reason="reauthorization_required")
            raise Stop("Run orbit telegram connect again.")
        if a.cmd == "status":
            return emit(connected=True)
        if a.cmd == "logout":
            confirm("Завершить только сеанс Orbit в Telegram на этом компьютере?")
            if await c.log_out():
                PROFILE.unlink()
                return emit(connected=False)
            raise Stop("Telegram did not confirm logout.")
        return await execute(c, a)
    finally:
        await c.disconnect()


def main():
    a = parse()
    if a.cmd == "connect":
        login()
        return 0
    try:
        result = asyncio.run(run(a))
        if result is not None:
            view(result)
    except Exception as exc:
        error = str(exc) if isinstance(exc, Stop) else type(exc).__name__
        emit(error=error)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
