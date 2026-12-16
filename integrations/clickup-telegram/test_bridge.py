import hashlib
import hmac
import http.client
import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

from bridge import Bridge, Event, GROUP, OWNER, WEBHOOK_PATH, State, chat_event, handler_for, mention_events, task_events


class FakeTelegram:
    def __init__(self):
        self.deliveries = []

    def call(self, method, **body):
        self.deliveries.append(body)
        return {"chat": {"id": body["chat_id"]}, "message_thread_id": body.get("message_thread_id")}


class FakeClickUp:
    def __init__(self, assigned=False):
        self.assigned = assigned

    def call(self, endpoint):
        return {"name": "Camera task", "assignees": [{"id": OWNER if self.assigned else "999"}]}


class BridgeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = State(Path(tmp.name) / "state.sqlite3")
        self.bot = FakeTelegram()
        self.bridge = Bridge(self.state, 81, 123, "links", FakeClickUp(), self.bot)
        self.payload = {
            "event": "taskCommentPosted", "webhook_id": "testhook", "task_id": "task123",
            "history_items": [{"user": {"id": 42}, "comment": {
                "id": "456", "text_content": "Private text",
                "comment": [{"type": "tag", "user": {"id": int(OWNER)}}],
            }}],
        }

    def test_exact_mention_only_and_mode(self):
        self.assertEqual(len(list(mention_events(self.payload))), 1)
        event = next(mention_events(self.payload))
        self.bridge.enqueue(event)
        self.bridge.enqueue(event)
        self.state.deliver(self.bot, "links")
        self.assertEqual([x["chat_id"] for x in self.bot.deliveries], [GROUP, 123])
        self.assertNotIn("Private text", self.bot.deliveries[0]["text"])
        self.assertIn("Private text", self.bot.deliveries[1]["text"])
        self.bridge.enqueue(event)
        self.state.deliver(self.bot, "links")
        self.assertEqual(len(self.bot.deliveries), 2)
        self.payload["history_items"][0]["comment"]["comment"][0]["user"]["id"] = 123
        self.assertEqual(list(mention_events(self.payload)), [])

    def test_old_full_mode_cannot_leak_into_links_mode(self):
        event = Event("dm:test:1", "Новый DM", "Private text", "https://app.clickup.com")
        self.bridge.mode = "full"
        self.bridge.enqueue(event)
        self.state.deliver(self.bot, "links")
        self.assertEqual(self.bot.deliveries, [])
        self.state.deliver(self.bot, "full")
        self.assertIn("Private text", self.bot.deliveries[0]["text"])

    def test_incoming_recent_chat_only(self):
        msg = {"date": 123, "id": "msg", "user_id": 42, "content": "hello"}
        event = chat_event(msg, "chat", 120, names={"42": "Alexandra"})
        self.assertEqual(event.content, "hello")
        self.assertIn("От кого — Alexandra", event.messages(True)[0])
        self.assertIn("Личное сообщение", event.messages(True)[0])
        self.assertIn("Диалог — Личный чат с Alexandra", event.messages(True)[0])
        self.assertIsNone(chat_event(msg, "chat", 124))
        msg["user_id"] = OWNER
        self.assertIsNone(chat_event(msg, "chat", 120))

    def test_assigned_changes_scope_and_deduplication(self):
        self.bridge.mode = "full"
        payload = {"event": "taskStatusUpdated", "task_id": "task123", "history_items": [
            {"id": "change1", "field": "status", "before": {"status": "Open"},
             "after": {"status": "In progress"}}
        ]}
        self.assertEqual(list(task_events(FakeClickUp(), self.state, payload)), [])
        for kind in ("taskStatusUpdated", "taskUpdated"):
            payload["event"] = kind
            for event in task_events(FakeClickUp(True), self.state, payload):
                self.bridge.enqueue(event)
        self.state.deliver(self.bot, "full")
        self.assertEqual(len(self.bot.deliveries), 1)
        self.assertEqual(self.bot.deliveries[0]["chat_id"], GROUP)
        self.assertIn("Open → In progress", self.bot.deliveries[0]["text"])
        payload["history_items"] = [{"id": "unassigned", "field": "assignee_rem", "before": {"id": OWNER}}]
        self.assertEqual(len(list(task_events(FakeClickUp(), self.state, payload))), 1)

    def test_comments_on_assigned_tasks_are_delivered_without_mention(self):
        self.payload["history_items"][0]["comment"]["comment"] = []
        events = list(task_events(FakeClickUp(True), self.state, self.payload, {"42": "Alexandra"}))
        self.assertEqual(len(events), 1)
        self.assertIn("Private text", events[0].content)
        self.assertIn("От кого — Alexandra", events[0].messages(True)[0])
        self.assertIn("Задача — Camera task", events[0].messages(True)[0])

    def test_long_messages_repeat_context_in_each_part(self):
        body = "🧩" * 5000
        event = Event("dm:test:1", "Личное сообщение", body, "https://app.clickup.com",
                      actor="Alexandra", dialog="Демонстрация")
        chunks = event.messages(True)
        self.assertGreater(len(chunks), 1)
        for chunk in chunks:
            self.assertIn("От кого — Alexandra", chunk)
            self.assertLessEqual(len(chunk.encode("utf-16-le")) // 2, 4096)
        self.assertEqual("".join(chunk.split("\n\n", 1)[1] for chunk in chunks), body)

    def test_webhook_hmac_and_retries(self):
        self.state.set(hook_secret="testsecret", hook_id="testhook")
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler_for(self.bridge))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        body = json.dumps(self.payload).encode()
        nonce = hmac.new(b"testsecret", body, hashlib.sha256).hexdigest()
        for signature, status in [("forged", 401), (nonce, 204), (nonce, 204)]:
            conn = http.client.HTTPConnection(*server.server_address, timeout=5)
            try:
                conn.request("POST", WEBHOOK_PATH, body, {"X-Signature": signature})
                self.assertEqual(conn.getresponse().status, status)
            finally:
                conn.close()
        self.bridge.process_webhooks()
        self.state.deliver(self.bot, "links")
        self.assertEqual(len(self.bot.deliveries), 2)


if __name__ == "__main__":
    unittest.main()
