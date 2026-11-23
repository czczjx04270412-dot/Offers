import io
import threading
import unittest
from unittest.mock import Mock, patch

from mailbox_events import MailboxEvents
from mailbox_idle import watch_imap


class RealtimeTests(unittest.TestCase):
    def test_idle_arrivals_sync_immediately_while_flag_changes_do_not(self):
        stop = threading.Event()
        ready, changed = Mock(), Mock()
        binding = {'provider': 'qq', 'address': 'synthetic@qq.com', 'secret': {'authorizationCode': 'synthetic'}}
        with patch('mailbox_idle.IMAPClient') as factory:
            client = factory.return_value.__enter__.return_value
            def check(timeout):
                if client.idle_check.call_count == 1:
                    return [(1, b'FETCH', (b'FLAGS', (b'Seen',)))]
                if client.idle_check.call_count == 2:
                    return [(2, b'EXISTS')]
                stop.set()
                return []
            client.idle_check.side_effect = check
            watch_imap(binding, stop, ready, changed)
            client.select_folder.assert_called_once_with('INBOX', readonly=True)
            client.idle.assert_called_once()
            client.idle_done.assert_called_once()
            ready.assert_called_once()
            changed.assert_called_once()

    def test_event_versions_are_owner_scoped(self):
        events = MailboxEvents()
        events.publish('user-one')
        self.assertEqual(1, events.wait('user-one', 0, timeout=0))
        self.assertEqual(0, events.wait('user-two', 0, timeout=0))
        events.publish('user-one')
        self.assertEqual(2, events.wait('user-one', 1, timeout=0))

    def test_stream_sends_initial_state_and_committed_update_without_credentials(self):
        events = MailboxEvents()
        stop = threading.Event()
        handler = Mock()
        handler.wfile = io.BytesIO()
        def next_version(owner, previous):
            events.publish(owner)
            stop.set()
            return 1
        with patch.object(events, 'wait', side_effect=next_version):
            events.stream(handler, 'user-one', stop)
        data = handler.wfile.getvalue().decode()
        self.assertEqual('data: {"version": 0}\n\ndata: {"version": 1}\n\n', data)
        self.assertNotIn('user-one', data)
        handler.send_header.assert_any_call('Content-Type', 'text/event-stream; charset=utf-8')

    def test_expired_identity_stops_stream_before_more_events(self):
        events = MailboxEvents()
        handler = Mock()
        handler.wfile = io.BytesIO()
        with patch.object(events, 'wait', return_value=1):
            events.stream(handler, 'user-one', threading.Event(), lambda: 'user-two')
        self.assertEqual('data: {"version": 0}\n\n', handler.wfile.getvalue().decode())


if __name__ == '__main__':
    unittest.main()
