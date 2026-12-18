import asyncio
import unittest
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("tg", Path(__file__).with_name("telegram_client.py"))
tg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tg)


class TelegramTests(unittest.IsolatedAsyncioTestCase):
    def test_local_protection(self):
        blob = tg.crypt(b"test secret", True)
        self.assertNotIn(b"test secret", blob)
        self.assertEqual(tg.crypt(blob, False), b"test secret")

    def test_conflicts(self):
        rows = [dict(chat="-1001", thread=4, session="S", workers=["W"])]
        self.assertIs(tg.check_binding(rows, -1001, "S", 4), rows[0])
        for sid, topic in [("X", 4), ("S", None), ("W", 6)]:
            with self.assertRaises(tg.Stop):
                tg.check_binding(rows, -1001, sid, topic)

    def test_commands(self):
        self.assertEqual(tg.binding_command("S", "TestBot", "Work", None), ("/project@TestBot S Work", None))
        self.assertEqual(tg.binding_command("S", "TestBot", None, 17), ("/project_manager@TestBot S", 17))
        self.assertIsNone(tg.binding_command("S", "TestBot", None, 1)[1])
        for sid in ("bad session", "bad\nx", ""):
            with self.assertRaises(tg.Stop):
                tg.binding_command(sid, "TestBot", None, 2)

    def setUp(self):
        self.group = tg.T.Channel(50, "Test", None, None, creator=True, megagroup=True, forum=True)
        self.bot = tg.T.User(35, bot=True, username="TestBot")

    async def test_preserve_rights(self):
        before = SimpleNamespace(admin_rights=tg.T.ChatAdminRights(pin_messages=True), rank="Team")
        after = SimpleNamespace(admin_rights=tg.T.ChatAdminRights(pin_messages=True, manage_topics=True))
        client = AsyncMock()
        with patch.object(tg, "confirm"), patch.object(tg, "participant", side_effect=[before, after]):
            await tg.promote(client, self.group, self.bot, ["manage_topics"])
        req = client.await_args.args[0]
        self.assertTrue(req.admin_rights.pin_messages and req.admin_rights.manage_topics)
        self.assertFalse(req.admin_rights.add_admins)
        self.assertEqual(req.rank, "Team")

    async def test_cancel_before_write(self):
        client = AsyncMock()
        with patch.object(tg,"confirm",side_effect=tg.Stop), patch.object(tg,"participant",return_value=None):
            with self.assertRaises(tg.Stop):
                await tg.promote(client, self.group, self.bot, ["manage_topics"])
        client.assert_not_awaited()

    async def test_new_group_and_link(self):
        client = AsyncMock(return_value=SimpleNamespace(chats=[self.group]))
        client.get_entity.return_value = self.bot
        client.send_message.return_value = SimpleNamespace(id=2)
        result = dict(chat=str(tg.utils.get_peer_id(self.group)),thread=9,session="S")
        with patch.object(tg,"confirm"),patch.object(tg,"bot_name",return_value="TestBot"),patch.object(tg,"live_sessions",return_value={"S"}),patch.object(tg,"links",side_effect=[[],[result]]),patch.object(tg,"promote",new_callable=AsyncMock),patch.object(tg,"emit") as emit,patch.object(asyncio,"sleep"):
            await tg.execute(client,tg.parse(["create","Test","--session","S","--name","Demo"]))
            self.assertTrue(client.await_args.args[0].forum)
            self.assertEqual(client.send_message.await_args.args[1],"/project@TestBot S Demo")
            emit.assert_called_with(bound=True,chat=tg.utils.get_peer_id(self.group),topic=9,session="S")


if __name__ == "__main__":
    unittest.main()
