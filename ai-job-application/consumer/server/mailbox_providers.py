"""Fixed-provider email connections. Follow-up reads headers, never message bodies."""
import base64
import imaplib
import json
import os
import smtplib
import ssl
import time
from email import message_from_bytes
from email.utils import getaddresses
from urllib.parse import urlencode
from urllib.request import Request, urlopen

PROVIDERS = {
    'qq': {'domains': ['qq.com', 'foxmail.com'], 'host': 'smtp.qq.com', 'port': 465, 'imap': 'imap.qq.com', 'web': 'https://wx.mail.qq.com/login/loginpage?cancel_login=true'},
    '163': {'domains': ['163.com'], 'host': 'smtp.163.com', 'port': 465, 'imap': 'imap.163.com', 'web': 'https://mail.163.com/'},
    'gmail': {'domains': ['gmail.com', 'googlemail.com'], 'host': 'gmail-api', 'port': 443, 'web': 'https://mail.google.com/mail/u/0/#all'},
}
SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send'


def json_request(url, body=None, token=None, form=False):
    headers = {'Accept': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    data = None
    if body is not None:
        data = urlencode(body).encode() if form else json.dumps(body).encode()
        headers['Content-Type'] = 'application/x-www-form-urlencoded' if form else 'application/json'
    with urlopen(Request(url, data=data, headers=headers), timeout=20) as response:
        raw = response.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError('邮箱服务返回的数据超出限制。')
        return json.loads(raw)


def imap_client(provider, address, secret):
    client = imaplib.IMAP4_SSL(PROVIDERS[provider]['imap'], 993, ssl_context=ssl.create_default_context(), timeout=20)
    try:
        client.login(address, secret['authorizationCode'])
        # NetEase requires the standard IMAP ID extension for third-party clients.
        if provider == '163' and ('ID' in client.capabilities or b'ID' in client.capabilities):
            imaplib.Commands.setdefault('ID', ('AUTH', 'SELECTED'))
            client._simple_command('ID', '("name" "Knowvia" "version" "1.0")')
        status, _ = client.select('INBOX', readonly=True)
        if status != 'OK':
            raise ValueError('邮箱收件箱暂不可读取。')
        return client
    except Exception:
        client.shutdown()
        raise


def cursor(client):
    validity = (client.response('UIDVALIDITY')[1] or [b'0'])[0]
    next_uid = (client.response('UIDNEXT')[1] or [b'1'])[0]
    return {'validity': validity.decode(), 'uid': max(0, int(next_uid) - 1), 'headerVersion': 1}


def verify_binding(provider, address, secret):
    if provider == 'gmail':
        return {'after': int(time.time())}
    with smtplib.SMTP_SSL(PROVIDERS[provider]['host'], 465, timeout=15, context=ssl.create_default_context()) as smtp:
        smtp.login(address, secret['authorizationCode'])
    client = imap_client(provider, address, secret)
    try:
        return cursor(client)
    finally:
        client.logout()


def sender_address(value):
    addresses = getaddresses([value or ''])
    return addresses[0][1].strip().casefold() if len(addresses) == 1 else ''


def imap_headers(provider, address, secret, checkpoint, *, since=None):
    client = imap_client(provider, address, secret)
    try:
        current = cursor(client)
        same_mailbox = current['validity'] == checkpoint.get('validity')
        # Earlier checkpoints could skip replies whose INTERNALDATE followed the
        # header literal. Replay the eligible date range once, preserving seen IDs.
        replay = checkpoint.get('headerVersion') != current['headerVersion']
        start = int(checkpoint.get('uid', 0)) + 1 if same_mailbox and not replay else 1
        criteria = ['UID', f'{start}:*']
        if (replay or not same_mailbox) and since is not None:
            # IMAP SINCE has day precision. Include a timezone margin, then apply
            # the exact per-contact timestamp in Mailboxes.accept_headers.
            criteria += ['SINCE', imaplib.Time2Internaldate(max(0, since - 86400)).split()[0].strip('"')]
        status, data = client.uid('search', None, *criteria)
        if status != 'OK':
            raise ValueError('邮箱增量查询失败。')
        ids = sorted(set(item for item in (data[0] or b'').split() if int(item) >= start), key=int)[:200]
        records = []
        for uid in ids:
            status, parts = client.uid('fetch', uid, '(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID IN-REPLY-TO REFERENCES DATE)] INTERNALDATE)')
            if status != 'OK':
                raise ValueError('邮箱邮件头读取失败。')
            part = next((item for item in parts if isinstance(item, tuple)), None)
            metadata = b' '.join(item[0] if isinstance(item, tuple) else item
                                 for item in parts if isinstance(item, (tuple, bytes)))
            received = imaplib.Internaldate2tuple(metadata)
            if part is None or received is None:
                raise ValueError('邮箱邮件头或接收时间读取失败，同步进度已保留。')
            header = message_from_bytes(part[1])
            records.append({'id': f'{current["validity"]}:{uid.decode()}', 'from': sender_address(header.get('From')),
                            'references': f'{header.get("In-Reply-To", "")} {header.get("References", "")}',
                            'version': header.get('Message-ID') or f'{current["validity"]}:{uid.decode()}',
                            'received': time.mktime(received), 'chatUrl': PROVIDERS[provider]['web']})
            current['uid'] = int(uid)
        if not ids:
            current['uid'] = max(int(checkpoint.get('uid', 0)), current['uid']) if current['validity'] == checkpoint.get('validity') else current['uid']
        return records, current
    finally:
        client.logout()


def gmail_access(secret):
    if secret.get('expiresAt', 0) > time.time() + 60:
        return secret
    data = json_request('https://oauth2.googleapis.com/token', {
        'client_id': os.environ['KNOWVIA_GOOGLE_CLIENT_ID'], 'client_secret': os.environ['KNOWVIA_GOOGLE_CLIENT_SECRET'],
        'refresh_token': secret['refresh_token'], 'grant_type': 'refresh_token'}, form=True)
    if not data.get('access_token'):
        raise ValueError('Google 授权已失效，请重新授权。')
    return {**secret, **data, 'expiresAt': time.time() + int(data.get('expires_in', 3600))}


def gmail_headers(secret, contacts, checkpoint):
    after = int(checkpoint.get('after', time.time()))
    if not contacts:
        return [], {'after': int(time.time())}
    start = int(checkpoint.get('scanStart', time.time()))
    query = f'after:{max(0, after - 300)} ' + '{' + ' '.join(f'from:{address}' for address in contacts) + '}'
    records, page_token = [], checkpoint.get('pageToken')
    for _ in range(5):
        params = {'q': query, 'maxResults': 100}
        if page_token:
            params['pageToken'] = page_token
        data = json_request('https://gmail.googleapis.com/gmail/v1/users/me/messages?' + urlencode(params), token=secret['access_token'])
        for item in data.get('messages', []):
            params = [('format', 'metadata')] + [('metadataHeaders', name) for name in ['From', 'Message-ID', 'In-Reply-To', 'References']]
            message = json_request('https://gmail.googleapis.com/gmail/v1/users/me/messages/' + item['id'] + '?' + urlencode(params), token=secret['access_token'])
            headers = {h['name'].lower(): h['value'] for h in message.get('payload', {}).get('headers', [])}
            records.append({'id': item['id'], 'from': sender_address(headers.get('from')), 'references': headers.get('in-reply-to', '') + ' ' + headers.get('references', ''),
                            'version': item['id'], 'received': int(message.get('internalDate', 0)) / 1000,
                            'chatUrl': 'https://mail.google.com/mail/u/0/#all/' + message['threadId']})
        page_token = data.get('nextPageToken')
        if not page_token:
            return records, {'after': start}
    # Preserve the start point until all pages are scanned. Message IDs deduplicate repeats.
    return records, {'after': after, 'scanStart': start, 'pageToken': page_token}


def gmail_send(secret, message):
    result = json_request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
                          {'raw': base64.urlsafe_b64encode(message.as_bytes()).decode()}, token=secret['access_token'])
    if not result.get('id'):
        raise OSError('Gmail 发送结果待确认。')
    return {}
