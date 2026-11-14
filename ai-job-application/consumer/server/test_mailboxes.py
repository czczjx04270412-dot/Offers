import base64
import json
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from application_mail import MailDelivery
from mailboxes import Mailboxes
from mailbox_providers import sender_address


class SMTP:
    sent = []
    def __init__(self, *args, **kwargs):
        self.assert_tls = kwargs['context'].check_hostname
    def login(self, address, code):
        if code != 'test-code':
            raise ValueError('bad credentials')
    def send_message(self, message):
        self.sent.append(message)
        return {}
    def close(self):
        pass


class MailboxTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='knowvia-mailboxes-')
        self.delivery = MailDelivery(Path(self.temp.name) / 'test.sqlite', smtp_factory=SMTP)
        self.boxes = Mailboxes(self.delivery, verifier=lambda *args: {'uid': 1, 'validity': 'synthetic'})
        SMTP.sent = []
        self.bound = self.boxes.bind('user-one', 'qq', 'synthetic@qq.com', {'authorizationCode': 'test-code'})
    def tearDown(self):
        self.temp.cleanup()
    def payload(self):
        return {'operationId': str(uuid.uuid4()), 'bindingId': self.bound['id'], 'recipient': 'a@example.test', 'company': '合成公司', 'title': '合成岗位',
                'subject': '应聘合成岗位', 'body': '合成测试邮件', 'attachment': {'filename': '简历.pdf', 'base64': base64.b64encode(b'%PDF-1.4 synthetic').decode()}}
    def test_secrets_encrypted_and_bindings_owner_scoped(self):
        with self.delivery.connect() as db:
            secret = db.execute('SELECT secret FROM mailbox_bindings').fetchone()[0]
        self.assertNotIn(b'test-code', secret)
        self.assertNotIn('authorizationCode', json.dumps(self.boxes.list('user-one')))
        self.assertEqual([], self.boxes.list('user-two'))
        with self.assertRaises(LookupError):
            self.boxes.binding('user-two', self.bound['id'])
    def test_send_registers_exact_contact_once_and_retries_do_not_resend(self):
        payload = self.payload()
        self.assertEqual('sent', self.boxes.send('user-one', payload)['state'])
        self.assertEqual('sent', self.boxes.send('user-one', payload)['state'])
        self.assertEqual(1, len(SMTP.sent))
        with self.delivery.connect() as db:
            self.assertEqual([('a@example.test',)], db.execute('SELECT address FROM mailbox_contacts').fetchall())
        payload['recipient'] = 'b@example.test'
        with self.assertRaises(ValueError):
            self.boxes.send('user-one', payload)
        with self.assertRaises(LookupError):
            self.boxes.receipt('user-two', payload['operationId'])
    def test_header_filter_ack_and_new_reply_rearm(self):
        payload = self.payload()
        self.boxes.send('user-one', payload)
        binding = self.boxes.binding('user-one', self.bound['id'])
        messages = [{'id': str(index), 'from': address, 'version': str(index), 'references': '', 'received': time.time()+1, 'chatUrl': 'https://mail.qq.com/'}
                    for index, address in enumerate(['b@example.test', 'a+other@example.test', 'a@example.test.attacker.test', 'a@example.test'])]
        self.boxes.accept_headers('user-one', binding, messages, {'uid': 5, 'validity': 'synthetic'})
        record = self.boxes.followup('user-one')['snapshot']['records'][0]
        self.assertTrue(record['hasNewReply'])
        self.assertEqual('3', record['replyVersion'])
        with self.delivery.connect() as db:
            self.assertEqual(1, db.execute('SELECT COUNT(*) FROM mailbox_seen').fetchone()[0])
            db.execute('UPDATE mailbox_jobs SET seen_version=reply_version')
        self.boxes.accept_headers('user-one', binding, messages, {'uid': 5, 'validity': 'synthetic'})
        self.assertFalse(self.boxes.followup('user-one')['snapshot']['records'][0]['hasNewReply'])
        self.boxes.accept_headers('user-one', binding, [{**messages[-1], 'id': 'new', 'version': 'new'}], {'uid': 6, 'validity': 'synthetic'})
        self.assertTrue(self.boxes.followup('user-one')['snapshot']['records'][0]['hasNewReply'])
        self.assertEqual([], self.boxes.followup('user-two')['snapshot']['records'])
    def test_unbind_removes_credentials_and_stops_sync_but_retains_receipt(self):
        self.boxes.send('user-one', self.payload())
        self.boxes.unbind('user-one', self.bound['id'])
        self.assertEqual([], self.boxes.list('user-one'))
        with self.delivery.connect() as db:
            self.assertEqual(0, db.execute('SELECT COUNT(*) FROM mailbox_contacts').fetchone()[0])
        self.assertEqual(1, len(self.boxes.followup('user-one')['snapshot']['records']))
    def test_multiple_jobs_reply_without_thread_identity_is_not_misassociated(self):
        self.boxes.send('user-one', self.payload())
        self.boxes.send('user-one', self.payload())
        binding = self.boxes.binding('user-one', self.bound['id'])
        self.boxes.accept_headers('user-one', binding, [{'id': 'new', 'from': 'a@example.test', 'version': 'new', 'references': '', 'received': time.time()+1, 'chatUrl': 'https://mail.qq.com/'}], {})
        records = self.boxes.followup('user-one')['snapshot']['records']
        self.assertEqual(1, sum(r['hasNewReply'] for r in records))
        self.assertEqual('岗位关联待核对', next(r for r in records if r['hasNewReply'])['title'])
    def test_display_name_and_similar_sender_do_not_match(self):
        self.assertEqual('b@example.test', sender_address('"a@example.test" <b@example.test>'))
        self.assertEqual('', sender_address('a@example.test, b@example.test'))
    def test_163_and_gmail_use_same_owner_contact_and_receipt_flow(self):
        netease = self.boxes.bind('user-one', '163', 'synthetic@163.com', {'authorizationCode': 'test-code'})
        self.boxes.send('user-one', {**self.payload(), 'bindingId': netease['id']})
        gmail = self.boxes.bind('user-one', 'gmail', 'synthetic@gmail.com', {'refresh_token': 'synthetic'}, {'after': int(time.time())})
        with patch('mailboxes.gmail_access', return_value={'access_token': 'synthetic'}), patch('mailboxes.gmail_send', return_value={}) as transport:
            self.assertEqual('sent', self.boxes.send('user-one', {**self.payload(), 'bindingId': gmail['id']})['state'])
            self.assertEqual(1, transport.call_count)
        self.assertEqual(2, len(self.boxes.followup('user-one')['snapshot']['records']))
    def test_disconnect_preserves_cursor_and_recovers_missing_reply(self):
        self.boxes.send('user-one', self.payload())
        before = self.boxes.binding('user-one', self.bound['id'])['cursor']
        with patch('mailboxes.imap_headers', side_effect=OSError('synthetic disconnect')):
            self.boxes.sync('user-one', self.bound['id'])
        self.assertEqual('error', self.boxes.list('user-one')[0]['state'])
        self.assertEqual(before, self.boxes.binding('user-one', self.bound['id'])['cursor'])
        message = {'id': 'recovered', 'from': 'a@example.test', 'received': time.time()+1, 'references': '', 'version': 'recovered', 'chatUrl': 'https://mail.qq.com/'}
        with patch('mailboxes.imap_headers', return_value=([message], {'uid': 9, 'validity': 'synthetic'})):
            self.boxes.sync('user-one', self.bound['id'])
        self.assertEqual('connected', self.boxes.list('user-one')[0]['state'])
        self.assertTrue(self.boxes.followup('user-one')['snapshot']['records'][0]['hasNewReply'])
    def test_http_session_is_server_issued_and_ignores_submitted_user_id(self):
        import http.client
        import threading
        from application_mail import create_server
        server = create_server(0, self.delivery, self.boxes)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        def request(method, path, payload=None, cookie=None, token=None):
            conn = http.client.HTTPConnection('127.0.0.1', server.server_port)
            headers = {'Origin': 'http://127.0.0.1:5186', 'Content-Type': 'application/json'}
            if cookie:
                headers['Cookie'] = cookie
            if token:
                headers['X-Knowvia-Mail-Token'] = token
            conn.request(method, '/api/applications/v1/' + path, body=json.dumps(payload) if payload is not None else None, headers=headers)
            response = conn.getresponse()
            value = json.loads(response.read())
            status, issued = response.status, response.getheader('Set-Cookie')
            conn.close()
            return status, value, issued
        try:
            token = request('GET', 'status')[1]['token']
            cookie = request('GET', 'mailbox/session')[2].split(';')[0]
            other = request('GET', 'mailbox/session')[2].split(';')[0]
            payload = {'provider': 'qq', 'address': 'synthetic@qq.com', 'authorizationCode': 'test-code', 'userId': 'user-one'}
            self.assertEqual(401, request('POST', 'mailbox/bind', payload, cookie, 'wrong-token')[0])
            self.assertEqual(200, request('POST', 'mailbox/bind', payload, cookie, token)[0])
            self.assertEqual(1, len(request('GET', 'mailbox/bindings', cookie=cookie, token=token)[1]['bindings']))
            self.assertEqual([], request('GET', 'mailbox/bindings', cookie=other, token=token)[1]['bindings'])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(2)
    def test_oauth_state_is_owner_scoped_single_use(self):
        env = {'KNOWVIA_GOOGLE_CLIENT_ID': 'synthetic-id', 'KNOWVIA_GOOGLE_CLIENT_SECRET': 'synthetic-secret', 'KNOWVIA_GOOGLE_REDIRECT_URI': 'http://127.0.0.1:5186/api/applications/v1/mailbox/oauth/callback'}
        from urllib.parse import urlsplit, parse_qs
        with patch.dict('os.environ', env):
            query = parse_qs(urlsplit(self.boxes.oauth_start('user-one')).query)
            self.assertEqual(['S256'], query['code_challenge_method'])
            with self.assertRaises(ValueError):
                self.boxes.oauth_callback('user-two', {'state': query['state'], 'code': ['wrong-owner']})
            with patch('mailboxes.json_request', side_effect=[{'access_token': 'token', 'refresh_token': 'refresh', 'expires_in': 3600, 'scope': 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send'}, {'emailAddress': 'synthetic@gmail.com'}]):
                self.boxes.oauth_callback('user-one', {'state': query['state'], 'code': ['synthetic-code']})
            with self.assertRaises(ValueError):
                self.boxes.oauth_callback('user-one', {'state': query['state'], 'code': ['replayed-code']})
        self.assertEqual(2, len(self.boxes.list('user-one')))


if __name__ == '__main__':
    unittest.main()
