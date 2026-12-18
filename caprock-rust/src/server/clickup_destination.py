"""Runs on the configured ClickUp relay over the same SSH channel as the inbox."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def atomic(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as pending:
        try:
            pending.write(content)
            pending.flush()
            os.fsync(pending.fileno())
            pending.close()
            os.replace(pending.name, path)
        finally:
            Path(pending.name).unlink(missing_ok=True)


def apply(path, runtime, group, request, restart):
    original = path.read_bytes()
    config = json.loads(original)
    if config != json.loads(runtime.read_bytes()) or config['mode'] not in ('links', 'full'):
        raise ValueError('Inactive or inconsistent relay configuration')
    chat = str(int(config.get('group', group)))
    thread = int(config['topic'])
    if int(chat) >= 0 or thread <= 1:
        raise ValueError('Invalid relay topic')
    if request is None:
        return dict(chat=chat, thread=thread)
    if request['chat'] != chat or request['previous'] != thread:
        return dict(conflict=True)
    target = request['thread']
    if type(target) is not int or not 1 < target <= 2147483647:
        raise ValueError('Invalid topic')
    if thread != target:
        config['topic'] = target
        atomic(path, json.dumps(config).encode())
        try:
            restart()
            if json.loads(runtime.read_bytes()) != config:
                raise ValueError('Relay did not adopt the new topic')
        except Exception:
            atomic(path, original)
            restart()
            raise
    return dict(chat=chat, thread=target)


def destination(request):
    import fcntl
    sys.path.insert(0, '/opt/deca-clickup-telegram')
    import bridge
    service = 'deca-clickup-telegram.service'
    path = Path('/etc/deca-clickup-telegram/route.json')
    runtime = Path('/run/credentials') / service / 'route.json'

    def active():
        subprocess.run(['systemctl', 'is-active', '--quiet', service], check=True, timeout=3)

    def restart():
        subprocess.run(['systemctl', 'restart', service], check=True, timeout=12)
        active()

    # Lock the directory, since the route file is replaced on each update.
    directory = os.open(path.parent, os.O_DIRECTORY)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        active()
        return apply(path, runtime, getattr(bridge, 'GROUP', None), request, restart)
    finally:
        os.close(directory)
