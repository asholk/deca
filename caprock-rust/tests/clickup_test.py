from pathlib import Path
import json
import runpy
from tempfile import TemporaryDirectory
import unittest

bridge = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'src/server/clickup_reader.py'))
apply = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'src/server/clickup_destination.py'))['apply']


class Routing(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'route.json'
        self.runtime = Path(folder.name) / 'active.json'
        self.path.write_text('{"topic":5,"mode":"links","private_chat":22}')
        self.restart()

    def restart(self):
        self.runtime.write_bytes(self.path.read_bytes())

    def test_move(self):
        self.assertEqual(apply(self.path, self.runtime, -11, None, self.fail), dict(chat='-11', thread=5))
        update = dict(chat='-11', previous=5, thread=9)
        result = apply(self.path, self.runtime, -11, update, self.restart)
        self.assertEqual(result, dict(chat='-11', thread=9))
        self.assertEqual(json.loads(self.runtime.read_bytes()), dict(topic=9, mode='links', private_chat=22))
        for stale in (update, dict(update, previous=9, chat='-33')):
            self.assertTrue(apply(self.path, self.runtime, -11, stale, self.fail)['conflict'])

    def test_rollback(self):
        original = self.path.read_bytes()
        with self.assertRaises(ValueError):
            apply(self.path, self.runtime, -11, dict(chat='-11', previous=5, thread=9), lambda: None)
        self.assertEqual(self.path.read_bytes(), original)
        with self.assertRaises(ValueError):
            apply(self.path, self.runtime, -11, dict(chat='-11', previous=5, thread=1), self.fail)
        self.assertEqual(self.path.read_bytes(), original)


class MockAPI:
    def call(self, endpoint, body=None, method=None):
        if endpoint == 'v2/user':
            return {'user': {'id': 42}}
        self.request = endpoint, body, method
        return {'id': 'ok'}


class Replies(unittest.TestCase):
    def test_routes(self):
        for event, suffix, path in [
            ('dm:2:3', '/1/v/chat/2?message=3', 'v3/workspaces/1/chat/channels/2/messages'),
            ('dm:2:4', '/1/v/chat/2?message=3', 'v3/workspaces/1/chat/messages/3/replies'),
            ('comment:a:10:11', '/t/a?comment=10', 'v2/comment/10/reply'),
            ('task:a:created', '/t/a', 'v2/task/a/comment'),
        ]:
            dest = bridge['delivery'](9, event, 'https://app.clickup.com' + suffix, '1')
            api = MockAPI()
            self.assertFalse(bridge['post_reply'](api, '8', dest, 'test'))
            self.assertFalse(hasattr(api, 'request'))
            self.assertTrue(bridge['post_reply'](api, '42', dest, 'test'))
            endpoint, body, method = api.request
            self.assertEqual((endpoint, method), (path, 'POST'))
            if path.endswith('/replies'):
                self.assertFalse(body['send_reply_to_channel'])
            if path.startswith('v2/'):
                self.assertFalse(body['notify_all'])

    def test_invalid(self):
        route = bridge['route']
        self.assertIsNone(route('dm:4:5', 'https://app.clickup.com/1/v/chat/2?message=3', '1'))
        self.assertIsNone(route('task:a:deleted', 'https://app.clickup.com/t/a', '1'))
        self.assertIsNone(route('comment:a:2:3', 'https://app.clickup.com/t/a?comment=1', '1'))


if __name__ == '__main__':
    unittest.main()
