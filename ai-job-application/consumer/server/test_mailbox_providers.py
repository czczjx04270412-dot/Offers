import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from mailbox_providers import imap_headers


class IMAP:
    def __init__(self, *, trailing_date=True, missing_date=False, ids=(170,), validity='mailbox-one'):
        self.trailing_date = trailing_date
        self.missing_date = missing_date
        self.ids = ids
        self.validity = validity
        self.calls = []
        self.logged_out = False

    def response(self, name):
        value = self.validity if name == 'UIDVALIDITY' else str(max(self.ids, default=170) + 1)
        return name, [value.encode()]

    def uid(self, command, *args):
        self.calls.append((command, args))
        if command == 'search':
            return 'OK', [b' '.join(str(uid).encode() for uid in self.ids)]
        uid = args[0]
        header = b'From: Recruiter <a@example.test>\r\nMessage-ID: <reply-' + uid + b'>\r\nIn-Reply-To: <sent-message>\r\n\r\n'
        date = b'INTERNALDATE "16-Nov-2026 15:16:02 +0800"'
        if self.missing_date:
            date = b''
        prefix = b'168 (UID ' + uid + b' '
        literal = b'BODY[HEADER.FIELDS (FROM MESSAGE-ID IN-REPLY-TO REFERENCES DATE)] {' + str(len(header)).encode() + b'}'
        if self.trailing_date:
            return 'OK', [(prefix + literal, header), b' ' + date + b')']
        return 'OK', [(prefix + date + b' ' + literal, header), b')']

    def logout(self):
        self.logged_out = True


class IMAPHeadersTests(unittest.TestCase):
    def read(self, client, checkpoint, **kwargs):
        with patch('mailbox_providers.imap_client', return_value=client):
            return imap_headers('qq', 'synthetic@qq.com', {'authorizationCode': 'synthetic'}, checkpoint, **kwargs)

    def test_internaldate_before_or_after_header_literal_has_same_timestamp(self):
        expected = datetime(2026, 11, 16, 15, 16, 2, tzinfo=timezone(timedelta(hours=8))).timestamp()
        for trailing in (True, False):
            with self.subTest(trailing_date=trailing):
                client = IMAP(trailing_date=trailing)
                records, checkpoint = self.read(client, {'validity': 'mailbox-one', 'uid': 169, 'headerVersion': 1})
                self.assertEqual(1, len(records))
                self.assertEqual(expected, records[0]['received'])
                self.assertEqual('a@example.test', records[0]['from'])
                self.assertIn('<sent-message>', records[0]['references'])
                self.assertEqual({'validity': 'mailbox-one', 'uid': 170, 'headerVersion': 1}, checkpoint)
                self.assertTrue(client.logged_out)
                self.assertIn('BODY.PEEK[HEADER.FIELDS', client.calls[1][1][1])

    def test_legacy_cursor_replays_contact_date_range_once_then_returns_to_incremental_reads(self):
        client = IMAP()
        since = datetime(2026, 11, 15, tzinfo=timezone.utc).timestamp()
        records, checkpoint = self.read(client, {'validity': 'mailbox-one', 'uid': 170}, since=since)
        self.assertEqual(1, len(records))
        self.assertEqual(('search', (None, 'UID', '1:*', 'SINCE', '14-Nov-2026')), client.calls[0])
        next_client = IMAP()
        repeated, next_checkpoint = self.read(next_client, checkpoint, since=since)
        self.assertEqual([], repeated)
        self.assertEqual(checkpoint, next_checkpoint)
        self.assertEqual(('search', (None, 'UID', '171:*')), next_client.calls[0])

    def test_missing_internaldate_raises_without_mutating_checkpoint(self):
        client = IMAP(missing_date=True)
        checkpoint = {'validity': 'mailbox-one', 'uid': 169, 'headerVersion': 1}
        before = dict(checkpoint)
        with self.assertRaisesRegex(ValueError, '接收时间'):
            self.read(client, checkpoint)
        self.assertEqual(before, checkpoint)
        self.assertTrue(client.logged_out)

    def test_batch_limit_preserves_unread_uids_and_validity_reset_replays_eligible_range(self):
        client = IMAP(ids=tuple(range(1, 302)))
        records, checkpoint = self.read(client, {'validity': 'old-mailbox', 'uid': 999, 'headerVersion': 1}, since=0)
        self.assertEqual(200, len(records))
        self.assertEqual(200, checkpoint['uid'])
        self.assertEqual('mailbox-one', checkpoint['validity'])
        self.assertIn('SINCE', client.calls[0][1])
        remaining, checkpoint = self.read(IMAP(ids=tuple(range(1, 302))), checkpoint)
        self.assertEqual(101, len(remaining))
        self.assertEqual(301, checkpoint['uid'])


if __name__ == '__main__':
    unittest.main()
