"""Run with the Orbit Telegram venv. All Telegram operations are mocked."""
import asyncio
from contextlib import ExitStack
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

spec = importlib.util.spec_from_file_location("adapter", Path(__file__).parents[1] / "src/server/telegram_tree.py")
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pool = adapter.Connection()
        self.addAsyncCleanup(self.pool.close)
        self.client = AsyncMock()
        self.client.is_connected = Mock(return_value=True)
        self.client.get_me.return_value = SimpleNamespace(id=42)
        self.client.get_entity.return_value = adapter.T.Chat(
            id=7, title="Example", photo=adapter.T.ChatPhotoEmpty(), participants_count=2,
            date=None, version=1)
        self.mocks = mocks = ExitStack()
        self.addCleanup(mocks.close)
        self.profile = dict(owner=42, session="fixture")
        self.cache = dict(tree=dict(profile="p", archived=[], rows=[
            dict(chat="-7", title="Example", topics=[dict(thread=5, name="Design")])
        ]), peers={"-7": ["InputPeerChat", 7, 0]})
        mocks.enter_context(patch.object(adapter.orbit, "read", return_value=self.profile))
        mocks.enter_context(patch.object(adapter.orbit, "client_for", return_value=self.client))
        mocks.enter_context(patch.object(adapter, "cached", return_value=self.cache))
        mocks.enter_context(patch.object(adapter, "persist"))
        self.request = dict(action="manage", profile="p", chat="-7", op="archive")

    def setup_forums(self, count):
        bot = adapter.T.User(id=21, username="test_bot", bot=True)
        self.groups = {}
        for index in range(1, count + 1):
            group = adapter.T.Channel(id=index, title=f"Group {index}", forum=True, megagroup=True,
                                      creator=True, photo=adapter.T.ChatPhotoEmpty(), date=None)
            chat = str(adapter.utils.get_peer_id(group))
            self.groups[chat] = group
            self.cache["peers"][chat] = ["InputPeerChannel", index, 10]

        def entity(ref):
            if ref == "@test_bot":
                return bot
            return self.groups[str(adapter.utils.get_peer_id(ref))]

        self.client.get_entity.side_effect = entity
        self.bot_name = self.mocks.enter_context(patch.object(adapter.orbit, "bot_name", return_value="test_bot"))
        self.member = SimpleNamespace(admin_rights=SimpleNamespace(manage_topics=True))
        self.participant = self.mocks.enter_context(patch.object(adapter.orbit, "participant", return_value=self.member))

    async def send(self, **fields):
        return await adapter.dispatch(json.dumps({**self.request, **fields}), self.pool)

    async def test_previews_never_connect(self):
        for req in [{}, dict(action="create", title="Sample"), dict(op="closeTopic", thread=5)]:
            self.assertIn("key", await self.send(**req))
        self.assertEqual(await self.send(thread=77, op="closeTopic"), {"livePreview": True})
        self.client.connect.assert_not_called()

    async def test_changed_target_requires_new_approval(self):
        key = (await self.send())["key"]
        self.client.get_entity.return_value.title = "Renamed"
        changed = await self.send(approval=key)
        self.assertNotEqual(key, changed["key"])
        self.client.edit_folder.assert_not_called()
        self.assertTrue((await self.send(approval=changed["key"]))["ok"])
        self.client.edit_folder.assert_awaited_once()
        self.client.connect.assert_awaited_once()
        self.client.get_me.assert_awaited_once()

    async def test_profile_change_disconnects(self):
        await self.send(livePreview=True)
        self.profile["session"] = "other"
        await self.send(livePreview=True)
        self.client.disconnect.assert_awaited_once()
        self.assertEqual(self.client.connect.await_count, 2)

    async def test_batch_validates_all_ids_before_connecting(self):
        for chats in [None, [], ["-7"] * 13, "-7", [-7], ["-0"], ["-07"], ["-7", "8"],
                      ["-9223372036854775809"], ["-1\n"]]:
            request = dict(action="alfred-status", chats=chats)
            self.assertEqual(await adapter.dispatch(json.dumps(request), self.pool), {"error": "chats"})
        for action in ("alfred-status", "alfred-add", "bind"):
            self.assertEqual(await self.send(action=action, chats=["-7"]), {"error": "chats"})
        self.client.connect.assert_not_called()

    async def test_batch_shares_bot_bounds_reads_and_isolates_failures(self):
        self.setup_forums(11)
        ids = list(self.groups)
        active = peak = 0

        async def participant(client, group, bot):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0)
            active -= 1
            if group.id == 2:
                raise ValueError("unavailable")
            return self.member if group.id != 3 else None

        self.participant.side_effect = participant
        req = dict(action="alfred-status", chats=ids + [ids[0]])
        states = (await adapter.dispatch(json.dumps(req), self.pool))["states"]
        self.assertEqual(list(states), ids)
        self.assertTrue(states[ids[0]]["ready"])
        self.assertEqual(states[ids[1]], {"error": "ValueError"})
        self.assertFalse(states[ids[2]]["present"])
        self.assertEqual(peak, 3)
        self.bot_name.assert_called_once()
        self.assertEqual(self.client.get_entity.await_count, len(ids) + 1)
        self.assertEqual(self.participant.await_count, len(ids))
        self.assertEqual(await self.send(action="alfred-status", chat=ids[0]), states[ids[0]])
        self.assertEqual(self.bot_name.call_count, 2)
        self.client.assert_not_called()

    async def test_cold_batch_scans_dialogs_once_and_rejects_mismatched_entities(self):
        self.setup_forums(3)
        self.cache.clear()
        ids = list(self.groups)

        async def dialogs():
            for chat in ids[:2]:
                yield SimpleNamespace(id=int(chat), entity=self.groups[chat])
            yield SimpleNamespace(id=int(ids[2]), entity=self.groups[ids[0]])

        self.client.iter_dialogs = Mock(side_effect=dialogs)
        req = dict(action="alfred-status", chats=ids)
        states = (await adapter.dispatch(json.dumps(req), self.pool))["states"]
        self.assertTrue(all(states[chat]["ready"] for chat in ids[:2]))
        self.assertEqual(states[ids[2]], {"error": "forum"})
        self.client.iter_dialogs.assert_called_once()
        self.client.get_entity.assert_awaited_once_with("@test_bot")

    async def test_bind_refuses_confirmation_without_a_live_check(self):
        self.setup_forums(1)

        async def unchecked(client, *args):
            adapter.orbit.confirm("unchecked")
            await client.send_message("group", "command")

        with patch.object(adapter.orbit, "bind", unchecked):
            result = await self.send(action="bind", chat=next(iter(self.groups)),
                                     thread=1, session="owned", name="General")
        self.assertEqual(result, {"error": "alfred"})
        self.client.send_message.assert_not_called()

    async def test_bind_checks_live_rights_once_per_request_and_requires_exact_approval(self):
        self.setup_forums(1)
        chat, group = next(iter(self.groups.items()))
        req = dict(action="bind", chat=chat, thread=1, session="owned", name="General")
        self.mocks.enter_context(patch.object(adapter.orbit, "live_sessions", return_value=["owned"]))
        links = self.mocks.enter_context(patch.object(adapter.orbit, "links", return_value=[]))
        promote = self.mocks.enter_context(patch.object(adapter.orbit, "promote"))
        preview = await self.send(**req)
        self.assertIn("/project_manager@test_bot owned", preview["prompt"])
        self.bot_name.assert_called_once()
        self.assertEqual(self.client.get_entity.await_count, 2)
        self.participant.assert_awaited_once()
        self.assertIs(adapter.orbit.promote, promote)
        self.member.admin_rights.manage_topics = False
        self.assertEqual(await self.send(**req, approval=preview["key"]), {"error": "alfred"})
        self.member.admin_rights.manage_topics = True
        group.title = "Changed"
        changed = await self.send(**req, approval=preview["key"])
        self.assertNotEqual(changed["key"], preview["key"])
        self.client.send_message.assert_not_called()
        self.client.send_message.return_value = SimpleNamespace(id=42)
        links.side_effect = [[], [dict(chat=chat, session="owned", thread=1)]]
        with patch.object(asyncio, "sleep", new_callable=AsyncMock):
            self.assertEqual(await self.send(**req, approval=changed["key"]), {"bound": True})
        self.client.send_message.assert_awaited_once()
        self.assertEqual(self.participant.await_count, 4)
        promote.assert_not_called()
        self.assertIs(adapter.orbit.promote, promote)

    async def test_tree_overlaps_independent_reads(self):
        self.setup_forums(1)
        group = next(iter(self.groups.values()))
        dialog = SimpleNamespace(entity=group, id=adapter.utils.get_peer_id(group), name=group.title,
                                 dialog=SimpleNamespace(notify_settings=None), is_group=True,
                                 input_entity=None, pinned=False, unread_count=0, archived=False)
        started = []

        def read(name, result):
            async def respond(*args, **kwargs):
                started.append(name)
                await asyncio.sleep(0)
                started.append(name + "-end")
                return result
            return respond

        self.client.side_effect = read("filters", SimpleNamespace(filters=[]))
        self.client.get_dialogs.side_effect = read("dialogs", [dialog])
        self.mocks.enter_context(patch.object(adapter, "topics", side_effect=read("topics", {"topics": []})))
        self.mocks.enter_context(patch.object(adapter, "portrait", side_effect=read("photo", "avatar")))
        result = await self.send(action="tree", refresh=True)
        self.assertEqual(result["rows"][0]["avatar"], "avatar")
        self.assertEqual(result["rows"][0]["topics"], [])
        self.assertCountEqual(started[:2], ["filters", "dialogs"])
        self.assertCountEqual(started[4:6], ["photo", "topics"])


if __name__ == "__main__":
    unittest.main()
