"""Find, verify or download Telegram files for a linked local workspace."""

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path, PurePosixPath
from uuid import UUID


MATERIALS = '/v1/telegram/nexus/materials'
CLOUD_DOWNLOAD_LIMIT = 20 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def profile_dir():
    if path := os.environ.get('DECA_DATA_DIR'):
        return Path(path)
    if os.name == 'nt':
        return Path(os.environ['APPDATA']) / 'deca'
    if sys.platform == 'darwin':
        return Path.home() / 'Library/Application Support/deca'
    return Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config') / 'deca'


class Daemon:
    def __init__(self):
        runtime = json.loads((profile_dir() / 'runtime.json').read_text(encoding='utf-8-sig'))
        if runtime.get('product') != 'DECA':
            raise ValueError('the selected runtime is not DECA')
        port, token = int(runtime['port']), runtime['token']
        if not 0 < port <= 65535 or not isinstance(token, str) or not token:
            raise ValueError('invalid daemon runtime')
        self.url = f'http://127.0.0.1:{port}'
        self.headers = {'Authorization': 'Bearer ' + token}
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def call(self, endpoint, query=None, body=None):
        url = self.url + endpoint
        if query:
            url += '?' + urllib.parse.urlencode(query)
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(url, data=data, headers=self.headers)
        if data is not None:
            request.add_header('Content-Type', 'application/json')
        long_transfer = endpoint == MATERIALS or endpoint.endswith('/artifact/telegram')
        timeout = 1860 if long_transfer and body is not None else 60
        with self.opener.open(request, timeout=timeout) as response:
            return json.load(response)


def topic_address(url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != 'https' or parts.netloc.lower() != 't.me' or parts.fragment:
        raise ValueError('expected a Telegram forum topic link')
    pieces = parts.path.strip('/').split('/')
    if len(pieces) != 3 or pieces[0] != 'c' or not all(p.isascii() and p.isdecimal() for p in pieces[1:]):
        raise ValueError('expected https://t.me/c/GROUP/TOPIC')
    group, thread = pieces[1:]
    if not int(group) or not int(thread):
        raise ValueError('expected a positive group and topic')
    return -int('100' + group), int(thread)


def session_for_topic(daemon, address):
    chat_id, thread = address
    topics = daemon.call('/v1/telegram/nexus')['topics']
    matched = [topic for topic in topics if int(topic['chat']) == chat_id and int(topic['thread']) == thread]
    if len(matched) != 1:
        raise ValueError('the topic has no unique binding on this computer')
    return str(UUID(matched[0]['session']))


def local_file(workspace, value):
    if not value or '\\' in value or ':' in value:
        return None
    relative = PurePosixPath(value)
    if len(relative.parts) < 3 or relative.parts[0] != 'telegram-materials' or '..' in relative.parts:
        return None
    path = (workspace / Path(*relative.parts)).resolve()
    if path.is_relative_to(workspace / 'telegram-materials') and path.is_file():
        return str(path)
    return None


def describe(workspace, row, limit=CLOUD_DOWNLOAD_LIMIT):
    local = local_file(workspace, row.get('path'))
    state = 'available' if local else 'download_limit' if row['size'] > limit else 'missing'
    return dict(row, state=state, local_path=local)


def restore(daemon, session, workspace, message):
    result = daemon.call(MATERIALS, body={'session': session, 'message_id': message})
    return describe(workspace, result)


def list_page(daemon, session, before):
    query = {'session': session}
    if before:
        query['before'] = before
    return daemon.call(MATERIALS, query=query)


def sync(daemon, session, workspace):
    rows = []
    before = None
    while True:
        page = list_page(daemon, session, before)
        for material in page['materials']:
            result = describe(workspace, material, page.get('download_limit') or CLOUD_DOWNLOAD_LIMIT)
            if result['state'] == 'missing':
                try:
                    result = restore(daemon, session, workspace, result['message_id'])
                except urllib.error.HTTPError as error:
                    result.update(state='download_failed', http_status=error.code)
                except OSError:
                    result.update(state='download_failed')
            rows.append(result)
        next_before = page.get('next_before')
        if not next_before:
            break
        if before is not None and next_before >= before:
            raise ValueError('the materials index did not advance')
        before = next_before
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument('--session', type=UUID)
    target.add_argument('--topic', metavar='TOPIC_URL')
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument('--restore', type=int, metavar='MESSAGE_ID')
    operation.add_argument('--before', type=int, metavar='CURSOR')
    operation.add_argument('--sync', action='store_true', help='restore every locally missing indexed file')
    args = parser.parse_args()
    if args.restore is not None and args.restore <= 0:
        parser.error('the message ID must be positive')
    if args.before is not None and args.before <= 0:
        parser.error('the page cursor must be positive')

    try:
        address = topic_address(args.topic) if args.topic else None
    except ValueError as error:
        parser.error(str(error))
    daemon = Daemon()
    try:
        session = str(args.session) if args.session else session_for_topic(daemon, address)
        detail = daemon.call('/v1/sessions/' + session)
        cwd = Path(detail['cwd'])
        if not detail['owned'] or detail['session_id'] != session or not cwd.is_absolute() or not cwd.is_dir():
            raise ValueError('the bound local workspace is unavailable')
        workspace = cwd.resolve()
        if args.restore is not None:
            result = restore(daemon, session, workspace, args.restore)
            print(json.dumps(result, ensure_ascii=True))
            return 0 if result['state'] == 'available' else 2
        if args.sync:
            materials = sync(daemon, session, workspace)
            result = {'session': session, 'workspace': str(workspace), 'materials': materials}
            status = 0 if all(row['state'] == 'available' for row in materials) else 2
        else:
            result = list_page(daemon, session, args.before)
            result.update(session=session, workspace=str(workspace))
            limit = result.get('download_limit') or CLOUD_DOWNLOAD_LIMIT
            result['materials'] = [describe(workspace, material, limit) for material in result['materials']]
            status = 0
        print(json.dumps(result, ensure_ascii=True))
        return status
    except urllib.error.HTTPError as error:
        print(f'Nexus materials request returned HTTP {error.code}.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, KeyError, TypeError, ValueError):
        print('Could not confirm the materials request for a linked local DECA workspace.', file=sys.stderr)
        sys.exit(1)
