"""Menu actions must use the existing controller and Electron lifecycle."""
import os
os.environ.setdefault('QT_QPA_PLATFORM', 'offscreen')
from pathlib import Path
import tempfile
import json
import unittest
from PySide6.QtCore import QEvent, QPoint, QSize, Qt
from PySide6.QtGui import QMouseEvent
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication
from main import PetApplication
from pet_backend import PetService
from pet_menu import CompanionMenu
from settings_model import SettingsStore


class MenuTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])
        cls.app.setQuitOnLastWindowClosed(False)

    def setUp(self):
        old_size = CompanionMenu._last_size
        old_resized = CompanionMenu._user_resized
        self.addCleanup(setattr, CompanionMenu, '_last_size', old_size)
        self.addCleanup(setattr, CompanionMenu, '_user_resized', old_resized)
        CompanionMenu._last_size = QSize(328, 0)
        CompanionMenu._user_resized = False
        self.directory = tempfile.TemporaryDirectory(prefix='yuki-menu-')
        self.controller = PetApplication(self.app, SettingsStore(Path(self.directory.name)/'settings.ini'),
                                         enable_tray=False, create_console=False)
        self.controller.pet.show()
        self.controller.pet.animator.timer.stop()
        self.menu = self.controller.create_menu(self.controller.pet)
        self.actions = {a.objectName(): a for a in self.menu.actions() if a.objectName()}

    def tearDown(self):
        self.menu.close()
        self.menu.deleteLater()
        self.controller.cleanup()
        self.controller.pet.deleteLater()
        self.controller.deleteLater()
        self.app.processEvents()
        self.directory.cleanup()

    def test_compact_menu_exposes_only_authorized_commands(self):
        self.assertEqual(set(self.actions), {'translation', 'console', 'exit'})
        self.assertGreaterEqual(self.menu.width(), self.menu.minimumWidth())
        self.assertEqual(self.menu.actions()[-1].objectName(), 'exit')
        self.controller.update_menu(self.menu)
        self.assertEqual(self.menu.status.text(), self.controller.pet.status_text())
        self.assertTrue(self.menu.chat_input.testAttribute(Qt.WidgetAttribute.WA_InputMethodEnabled))
        for theme in ('light', 'mist', 'dark'):
            self.menu.apply_theme(theme)
            self.assertFalse(self.menu.grab().isNull())

    def test_keyboard_escape_and_inline_reply(self):
        self.controller.quick_reply = '雪在这里。'
        self.controller.update_menu(self.menu)
        self.assertEqual(self.menu.chat_reply.toPlainText(), 'yuki\n雪在这里。')
        self.menu.popup(self.controller.pet.pos())
        self.app.processEvents()
        QTest.keyClick(self.menu, Qt.Key.Key_Escape)
        self.assertFalse(self.menu.isVisible())

    def test_history_scroll_and_literal_markup(self):
        self.controller.quick_history = [{'role':'user','text':'问题'}, {'role':'assistant','text':'<b>原文</b>\n'+'长回复。'*800}]
        self.controller.update_menu(self.menu)
        self.menu.popup(self.controller.pet.pos())
        self.app.processEvents()
        self.assertIn('<b>原文</b>',self.menu.chat_reply.toPlainText())
        self.assertIn('长回复。'*800,self.menu.chat_reply.toPlainText())
        scroll=self.menu.chat_reply.verticalScrollBar()
        self.assertGreater(scroll.maximum(),0)
        scroll.setValue(0)
        self.controller.quick_history.append({'role':'assistant','text':'新回复'})
        self.controller.update_menu(self.menu)
        self.assertEqual(scroll.value(),0)
        self.assertEqual(self.menu.composer.height(),300)

    def test_native_tools_use_shared_controller(self):
        sent=[]
        # Connect signal directly to inspect the action contract without external services.
        pane=self.menu.tool_panes[2]
        pane.request.connect(lambda name,value:sent.append((name,value)))
        state={'ready':True,'clipboard':[],'clipboardPaused':False,'todos':[{'id':'t1','text':'写总结','due':''}], 'todoCount':1,'focus':None,'error':''}
        self.controller.quick_tools=state
        pane.refresh(state)
        pane.entry.setText('休息一下')
        pane.due.setCurrentIndex(1)
        pane.add_todo()
        self.assertEqual(sent[-1],('todo-add',{'text':'休息一下','minutes':30}))
        pane.items.item(0).setCheckState(Qt.CheckState.Checked)
        self.assertEqual(sent[-1],('todo-done','t1'))
        pane.refresh({**state,'todos':[],'todoCount':0})
        self.assertFalse(pane.empty.isHidden())

    def assert_menu_layout(self, menu):
        self.app.processEvents()
        body = menu.actionGeometry(menu.chat_action)
        self.assertEqual(menu.composer.geometry(), body)
        self.assertEqual(menu.sizeHint(), menu.size())
        bottom = -1
        for action in menu.actions():
            bounds = menu.actionGeometry(action)
            self.assertTrue(menu.rect().contains(bounds), (action.objectName(), bounds, menu.rect()))
            self.assertEqual(bounds.width(), body.width())
            self.assertGreater(bounds.top(), bottom)
            if action.objectName():
                self.assertEqual(menu.actionAt(bounds.center()), action)
            bottom = bounds.bottom()
        self.assertLessEqual(menu.height() - bottom, 14)

    def drag_handle(self, menu, target):
        grip = menu.resize_handle
        start = grip.rect().center()
        end = start + QPoint(target.width() - menu.width(), target.height() - menu.height())
        left = Qt.MouseButton.LeftButton
        QTest.mousePress(grip, left, Qt.KeyboardModifier.NoModifier, start)
        try:
            # Use explicit global coordinates so the drag also works offscreen.
            self.app.sendEvent(grip, QMouseEvent(
                QEvent.Type.MouseMove, end.toPointF(), grip.mapToGlobal(end).toPointF(),
                Qt.MouseButton.NoButton, left, Qt.KeyboardModifier.NoModifier))
        finally:
            QTest.mouseRelease(grip, left, Qt.KeyboardModifier.NoModifier, start)
        self.app.processEvents()
        self.assertTrue(menu.isVisible())
        self.assertEqual(menu.size(), target)

    def test_drag_reopen_restores_size_and_action_hit_areas(self):
        menu = self.menu
        area = menu.screen().availableGeometry()
        menu.popup(area.topLeft() + QPoint(5, 5))
        self.app.processEvents()
        large = QSize(min(468, area.width()-40), max(menu.minimumHeight(), min(612, area.height()-40)))
        self.drag_handle(menu, large)
        self.assert_menu_layout(menu)
        menu.close()
        # PetMenu.show creates a fresh menu, while a tray menu is reused.
        fresh = self.controller.create_menu(self.controller.pet)
        self.addCleanup(fresh.deleteLater)
        fresh.popup(area.bottomRight() - QPoint(4, 4))
        self.app.processEvents()
        self.assertEqual(fresh.size(), large)
        self.assertTrue(area.contains(fresh.geometry()))
        self.assert_menu_layout(fresh)
        small = QSize(295, max(fresh.minimumHeight(), min(410, large.height())))
        self.drag_handle(fresh, small)
        self.assertLess(small.width(), large.width())
        for tab in range(4):
            fresh.tabs.setCurrentIndex(tab)
            self.assert_menu_layout(fresh)
        fresh.close()
        for popup in (fresh, menu):
            popup.popup(area.topLeft() + QPoint(5, 5))
            self.app.processEvents()
            self.assertEqual(popup.size(), small)
            self.assert_menu_layout(popup)
            popup.close()

    def test_short_screen_does_not_replace_dragged_size(self):
        self.menu.popup(QPoint(5, 5))
        self.app.processEvents()
        self.menu.resize_from_handle(410, 590)
        preferred = self.menu.size()
        self.menu.fit_available_height(440)
        self.assertLessEqual(self.menu.height(), 440)
        self.assert_menu_layout(self.menu)
        self.menu.fit_available_height()
        self.assertEqual(self.menu.size(), preferred)
        self.menu.resize_from_handle(1, 1)
        self.assert_menu_layout(self.menu)

    def test_short_menu_scrolls_tools_and_recovers_height(self):
        self.menu.fit_available_height(440)
        self.menu.tabs.setCurrentIndex(3)
        self.menu.show()
        self.app.processEvents()
        self.menu.fit_available_height(440)
        self.app.processEvents()
        area=self.menu.pages.widget(3)
        self.assertGreater(area.verticalScrollBar().maximum(),0)
        area.verticalScrollBar().setValue(area.verticalScrollBar().maximum())
        self.assertGreater(area.verticalScrollBar().value(),0)
        self.menu.fit_available_height(900)
        self.assertEqual(self.menu.composer.height(),300)

    def test_focus_is_temporary_and_preserves_saved_preferences(self):
        service = PetService(self.app, self.controller.store)
        try:
            before = service.preferences.quiet
            service.receive(json.dumps({'id':'focus-1','name':'set_focus','payload':{'enabled':True}}))
            self.assertTrue(service.pet.preferences.quiet)
            self.assertEqual(service.preferences.quiet, before)
            self.assertEqual(service.store.load().quiet, before)
            service.set_preference('size', 100)
            self.assertTrue(service.pet.preferences.quiet)
            service.receive(json.dumps({'id':'focus-2','name':'set_focus','payload':{'enabled':False}}))
            self.assertEqual(service.pet.preferences.quiet, before)
        finally:
            service.cleanup()
            service.pet.deleteLater()
            service.deleteLater()

    def test_header_can_receive_drag_and_reveal_stops_when_closed(self):
        header = self.menu.celestial_header
        self.assertFalse(header.testAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents))
        self.assertTrue(self.menu.status.testAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents))
        self.assertEqual(header.cursor().shape(), Qt.CursorShape.OpenHandCursor)
        self.menu.popup(self.controller.pet.pos())
        self.app.processEvents()
        header.reveal.start()
        self.assertFalse(header.grab().isNull())
        self.menu.close()
        self.app.processEvents()
        self.assertEqual(header.reveal.state(), header.reveal.State.Stopped)

    def test_electron_exit_stays_routed_to_host(self):
        events = []

        class RecordingService(PetService):
            @staticmethod
            def send(message):
                events.append(message)

        service = RecordingService(self.app, self.controller.store)
        try:
            menu = service.create_menu(service.pet)
            menu.actions()[-1].trigger()
            self.assertEqual(events[-1], {'type': 'event', 'name': 'exit_app'})
            self.assertFalse(service.shutting_down)
            menu.deleteLater()
        finally:
            service.cleanup()
            service.pet.deleteLater()
            service.deleteLater()


if __name__ == '__main__':
    unittest.main()
