# Read only the ClickUp events acknowledged by the Telegram topic.
import json
import sqlite3
import sys
from pathlib import Path
from urllib.parse import quote

def inbox(after):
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
        return list(entries.values())
    config = json.loads(Path('/etc/deca-clickup-telegram/route.json').read_text())
    b.WORKSPACE, b.OWNER = (str(int(config[key])) for key in ('workspace', 'owner'))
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
    return list(entries.values())

if __name__ == '__main__':
    print(json.dumps(inbox(int(sys.argv[1]))))
