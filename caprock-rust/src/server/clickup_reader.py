# Read only the ClickUp events acknowledged by the Telegram topic.
import json
import sqlite3
import sys
from pathlib import Path
from urllib.parse import quote

def route(event, link, workspace):
    import re
    from urllib.parse import urlsplit, parse_qs
    parts = event.split(':')
    url = urlsplit(link or '')
    if url.scheme != 'https' or url.netloc != 'app.clickup.com':
        return
    if not all(re.fullmatch(r'[\w-]+', val, re.ASCII) for val in parts[:3]):
        return
    query = parse_qs(url.query)
    if parts[0] == 'dm' and len(parts) == 3:
        _, channel, mid = parts
        if url.path != f'/{workspace}/v/chat/{channel}':
            return
        parent = query.get('message', [''])[0]
        if not re.fullmatch(r'[a-zA-Z0-9_-]+', parent):
            return
        root = f'v3/workspaces/{workspace}/chat'
        if parent == mid:
            return 'chat', f'{root}/channels/{channel}/messages'
        return 'thread', f'{root}/messages/{parent}/replies'
    if len(parts) >= 3 and url.path == '/t/' + parts[1]:
        if parts[0] == 'comment' and query.get('comment') == [parts[2]]:
            return 'comment', 'v2/comment/' + parts[2] + '/reply'
        if parts[0] == 'task' and parts[2] != 'deleted':
            return 'task', 'v2/task/' + parts[1] + '/comment'


def delivery(number, event, link, workspace):
    import hashlib
    dest = route(event, link, workspace)
    if not dest:
        return None
    kind, endpoint = dest
    token = hashlib.sha256(json.dumps([number, event, endpoint]).encode()).hexdigest()
    return kind, endpoint, token


def post_reply(api, owner, destination, text):
    kind, endpoint, _ = destination
    if str(api.call('v2/user')['user']['id']) != str(owner):
        return False
    if kind in ('chat', 'thread'):
        body = dict(type='message', content=text, content_format='text/plain')
        if kind == 'thread':
            body['send_reply_to_channel'] = False
    else:
        body = dict(comment_text=text, notify_all=False)
    response = api.call(endpoint, body=body, method='POST')
    return bool(response.get('id') or (response.get('data') or {}).get('id'))


def send(request):
    number = request['id']
    targets = {}
    inbox(number - 1, targets)
    target = targets.get(number)
    if not target or target[2] != request['token']:
        return {'sent': False, 'stale': True}
    import bridge as b
    api = b.ClickUp(Path('/etc/deca-clickup-telegram/clickup.token').read_text().strip())
    return {'sent': post_reply(api, b.OWNER, target, request['text'])}

def inbox(after, targets=None):
    if targets is None:
        targets = {}
    def result():
        for key, row in entries.items():
            dest = delivery(row['id'], key.rsplit(':', 3)[0], row.get('link'), b.WORKSPACE) if row.get('text') else None
            if dest:
                targets[row['id']] = dest
                row.update(reply=dest[0], token=dest[2])
        return list(entries.values())
    root = Path('/var/lib/deca-clickup-telegram')
    with sqlite3.connect((root / 'state.sqlite3').as_uri() + '?mode=ro', uri=True) as db:
        db.execute('PRAGMA query_only=ON')
        sent = db.execute("SELECT rowid, id, created FROM sent WHERE id LIKE '%:topic:%' AND rowid>? ORDER BY rowid DESC LIMIT 100", (after,)).fetchall()
        if not sent:
            return []
        archive = {}
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='deca_topic_feed'").fetchone():
            archive = {key: (text, link) for key, text, link in db.execute('SELECT id,text,link FROM deca_topic_feed')}
    sys.path.insert(0, '/opt/deca-clickup-telegram')
    import bridge as b
    config = json.loads(Path('/etc/deca-clickup-telegram/route.json').read_text())
    if 'workspace' in config:
        b.WORKSPACE, b.OWNER = (str(int(config[key])) for key in ('workspace', 'owner'))
    entries = {}
    pending = {}
    for number, key, date in sent:
        event, mode, route, part = key.rsplit(':', 3)
        if route != 'topic':
            continue
        row = dict(id=number, created=date)
        entries[key] = row
        if key in archive:
            row.update(text=archive[key][0], link=archive[key][1])
        else:
            pending.setdefault(event, []).append((row, mode == 'full', int(part)))
    if not pending:
        return result()
    api = b.ClickUp(Path('/etc/deca-clickup-telegram/clickup.token').read_text().strip())
    names = {}
    try:
        team = next(t for t in api.call('v2/team')['teams'] if str(t['id']) == b.WORKSPACE)
        names = b.workspace_names(team)
    except (b.APIError, StopIteration, KeyError):
        pass
    def accept(event):
        if not event:
            return
        for row, full, part in pending.pop(event.key, []):
            messages = event.messages(full)
            if part < len(messages):
                row.update(text=messages[part], link=event.link, reconstructed=True)
    if any(key.startswith('dm:') for key in pending):
        try:
            for event in b.chat_events(api, min(r[2] for r in sent)-86400000, names):
                accept(event)
                if not any(key.startswith('dm:') for key in pending):
                    break
        except (b.APIError, ValueError):
            pass
    for key in list(pending):
        parts = key.split(':')
        if parts[0] == 'comment':
            _, task, cid, version = parts
            try:
                meta = api.call('v2/task/' + quote(task, safe=''))
                comments = api.call('v2/task/' + quote(task, safe='') + '/comment').get('comments', [])
                for comment in comments:
                    if str(comment.get('id')) != cid:
                        continue
                    payload = dict(event='taskCommentPosted', task_id=task, history_items=[dict(id=version, comment=comment)])
                    for event in b.mention_events(payload, True, meta.get('name'), (meta.get('list') or {}).get('name',''), names):
                        accept(event)
            except (b.APIError, ValueError):
                pass
    for key, rows in pending.items():
        parts = key.split(':')
        link = 'https://app.clickup.com/'
        if parts[0] in ('task','comment'):
            link += 't/' + quote(parts[1],safe='')
        elif parts[0] == 'dm':
            link += b.WORKSPACE + '/v/chat/' + quote(parts[1],safe='') + '?message=' + quote(parts[2],safe='')
        for row, _, _ in rows:
            row.update(text='',link=link,reconstructed=True)
    return result()
