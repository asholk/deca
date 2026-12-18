"""Exercise the local form with a fake Telegram server. No user profile access."""
import sys
import asyncio
import unittest
from pathlib import Path
from unittest.mock import patch, AsyncMock, MagicMock
sys.path.insert(0,str(Path(__file__).resolve().parent))
import telegram_client as tg
from login_window import Login, QLineEdit, Qt


class FormTest(unittest.IsolatedAsyncioTestCase):
    async def test_login(self):
        ui = Login()
        ui.setAttribute(Qt.WA_DontShowOnScreen)
        client = AsyncMock()
        client.is_user_authorized.return_value = False
        client.send_code_request.return_value = MagicMock(phone_code_hash="dummy")
        client.sign_in.side_effect = [tg.errors.PhoneCodeInvalidError(None),
                                       tg.errors.SessionPasswordNeededError(None), None]
        client.get_me.return_value = tg.T.User(42, first_name="Demo")
        client.session.save = MagicMock(return_value="local")
        async def interact():
            for page, data in [(0,["12345","a"*32]),(1,["+1 234 567 8901"]),(2,["00001"]),(2,["00002"]),(2,["demo"]),(2,[])]:
                while not hasattr(ui,"index") or ui.submitted or not ui.next.isEnabled():
                    await asyncio.sleep(.01)
                self.assertEqual(ui.index,page)
                self.assertEqual(len(data),len(ui.fields))
                for b, edit in ui.eyes:
                    self.assertEqual(edit.echoMode(), QLineEdit.Password)
                    b.click()
                    self.assertEqual(edit.echoMode(), QLineEdit.Normal)
                    b.click()
                for edit, value in zip(ui.fields, data):
                    edit.setText(value)
                ui.toggle.click()
                ui.next.click()
            self.assertTrue(ui.done)
        with patch.object(tg,'read',return_value={}),patch.object(tg,'save') as save,patch.object(tg,'client_for',return_value=client):
            await asyncio.wait_for(asyncio.gather(ui.drive(tg.login_flow(ui)),interact()),5)
            self.assertEqual(set(save.call_args.args[0]),{'owner','session','api_id','api_hash'})
            client.disconnect.assert_awaited_once()
        ui = Login()
        ui.setAttribute(Qt.WA_DontShowOnScreen)
        with patch.object(tg,'read',return_value={}),patch.object(tg,'client_for') as factory:
            asyncio.get_running_loop().call_later(.15,ui.close)
            await asyncio.wait_for(ui.drive(tg.login_flow(ui)),3)
            factory.assert_not_called()


if __name__=="__main__":
    unittest.main()
