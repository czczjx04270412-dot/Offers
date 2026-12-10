"""Encrypted, owner-scoped bindings and exact-contact reply metadata."""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import threading
import time
import uuid
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit

from cryptography.fernet import Fernet
from mailbox_providers import PROVIDERS, SCOPES, gmail_access, gmail_headers, gmail_send, imap_headers, json_request, verify_binding
from mailbox_events import MailboxEvents
from mailbox_idle import watch_imap

MAILBOX_POLL_SECONDS = 15
CATALOG_JOB_ID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def now():
    return datetime.now(timezone.utc).isoformat()


class Mailboxes:
    def __init__(self, delivery, *, cipher=None, verifier=verify_binding):
        self.delivery = delivery
        self.verifier = verifier
        self.lock = threading.RLock()
        self.syncing = set()
        self.resync = set()
        self.sending = {}
        self.events = MailboxEvents()
        self.watchers = {}
        self.live = set()
        self.started = False
        self.stop = threading.Event()
        if cipher is None:
            key = os.environ.get('KNOWVIA_MAIL_KEY')
            if not key:
                path = __import__('pathlib').Path(delivery.database).parent / 'mailbox.key'
                try:
                    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                    with os.fdopen(fd, 'wb') as file:
                        file.write(Fernet.generate_key())
                except FileExistsError:
                    pass
                key = path.read_bytes()
            cipher = Fernet(key)
        self.cipher = cipher
        with delivery.connect() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS mailbox_bindings (
                    id TEXT PRIMARY KEY, owner TEXT NOT NULL, provider TEXT NOT NULL, address TEXT NOT NULL,
                    secret BLOB NOT NULL, state TEXT NOT NULL, error TEXT NOT NULL DEFAULT '',
                    cursor TEXT NOT NULL, synced TEXT NOT NULL DEFAULT '', UNIQUE(owner,provider,address));
                CREATE TABLE IF NOT EXISTS mailbox_jobs (
                    id TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL, recipient TEXT NOT NULL,
                    company TEXT NOT NULL, title TEXT NOT NULL, resume TEXT NOT NULL,
                    created TEXT NOT NULL, message_id TEXT NOT NULL, state TEXT NOT NULL,
                    reply_version TEXT NOT NULL DEFAULT '', seen_version TEXT NOT NULL DEFAULT '', chat_url TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS mailbox_catalog_jobs (
                    operation_id TEXT PRIMARY KEY, job_id TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS mailbox_contacts (
                    owner TEXT NOT NULL, binding TEXT NOT NULL, address TEXT NOT NULL, since REAL NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(owner,binding,address));
                CREATE TABLE IF NOT EXISTS mailbox_seen (
                    binding TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(binding,message));
                CREATE TABLE IF NOT EXISTS mailbox_oauth (
                    state TEXT PRIMARY KEY, owner TEXT NOT NULL, verifier TEXT NOT NULL, expires REAL NOT NULL);
            ''')

    def start(self):
        self.started = True
        def run():
            while not self.stop.is_set():
                with self.delivery.connect() as db:
                    bindings = db.execute("SELECT id,owner,provider,state FROM mailbox_bindings WHERE state != 'needs-auth'").fetchall()
                for binding, owner, provider, state in bindings:
                    if provider == 'qq':
                        self._ensure_idle(owner, binding)
                    if binding not in self.live or state != 'connected':
                        self.sync(owner, binding)
                self.stop.wait(MAILBOX_POLL_SECONDS)
        threading.Thread(target=run, daemon=True, name='knowvia-mail-sync').start()

    def _stop_idle(self, binding_id):
        with self.lock:
            stop = self.watchers.pop(binding_id, None)
            self.live.discard(binding_id)
            if stop:
                stop.set()

    def _ensure_idle(self, owner, binding_id):
        with self.lock:
            if binding_id in self.watchers:
                return
            stop = threading.Event()
            self.watchers[binding_id] = stop
        try:
            threading.Thread(target=self._idle_loop, args=(owner, binding_id, stop), daemon=True,
                             name='knowvia-mail-idle').start()
        except Exception:
            self._stop_idle(binding_id)
            raise

    def _idle_loop(self, owner, binding_id, stop):
        def ready():
            with self.lock:
                if self.watchers.get(binding_id) is not stop:
                    return
                self.live.add(binding_id)
            self.sync(owner, binding_id)
        try:
            while not stop.is_set() and not self.stop.is_set():
                try:
                    binding = self.binding(owner, binding_id)
                    if binding['state'] == 'needs-auth':
                        return
                    watch_imap(binding, stop, ready, lambda: self.sync(owner, binding_id))
                except LookupError:
                    return
                except Exception:
                    if stop.is_set():
                        return
                    with self.lock:
                        if self.watchers.get(binding_id) is stop:
                            self.live.discard(binding_id)
                    self.sync(owner, binding_id)
                if not stop.is_set():
                    stop.wait(5)
        finally:
            with self.lock:
                if self.watchers.get(binding_id) is stop:
                    self.watchers.pop(binding_id, None)
                    self.live.discard(binding_id)

    def binding(self, owner, binding_id):
        with self.delivery.connect() as db:
            row = db.execute('SELECT id,owner,provider,address,secret,state,error,cursor,synced FROM mailbox_bindings WHERE owner=? AND id=?', (owner, binding_id)).fetchone()
        if not row:
            raise LookupError('邮箱绑定不存在。')
        keys = ['id', 'owner', 'provider', 'address', 'secret', 'state', 'error', 'cursor', 'synced']
        value = dict(zip(keys, row))
        value['secret'] = json.loads(self.cipher.decrypt(value['secret']))
        value['cursor'] = json.loads(value['cursor'])
        return value

    def list(self, owner):
        with self.delivery.connect() as db:
            rows = db.execute('SELECT id,provider,address,state,error,synced FROM mailbox_bindings WHERE owner=? ORDER BY provider,address', (owner,)).fetchall()
        return [dict(zip(['id', 'provider', 'address', 'state', 'error', 'synced'], row)) for row in rows]

    def bind(self, owner, provider, address, secret, checkpoint=None):
        from application_mail import EMAIL, checked_text
        address = checked_text(address, 254).casefold()
        if provider not in PROVIDERS or not EMAIL.fullmatch(address) or provider != 'gmail' and address.rsplit('@', 1)[1] not in PROVIDERS[provider]['domains']:
            raise ValueError('邮箱地址与所选服务不匹配。')
        if provider != 'gmail':
            secret = {'authorizationCode': checked_text(secret.get('authorizationCode'), 256)}
        checkpoint = checkpoint if checkpoint is not None else self.verifier(provider, address, secret)
        encrypted = self.cipher.encrypt(json.dumps(secret).encode())
        with self.lock, self.delivery.connect() as db:
            previous = db.execute('SELECT id FROM mailbox_bindings WHERE owner=? AND provider=? AND address=?', (owner, provider, address)).fetchone()
            binding_id = previous[0] if previous else str(uuid.uuid4())
            if previous:
                # Preserve incremental progress on reauthorization to recover missed replies.
                db.execute("UPDATE mailbox_bindings SET secret=?,state='connected',error='' WHERE id=? AND owner=?", (encrypted, binding_id, owner))
            else:
                db.execute("INSERT INTO mailbox_bindings VALUES (?,?,?,?,?,'connected','',?,'')", (binding_id, owner, provider, address, encrypted, json.dumps(checkpoint)))
        self._stop_idle(binding_id)
        if self.started and provider == 'qq':
            self._ensure_idle(owner, binding_id)
        self.events.publish(owner)
        return {'id': binding_id, 'address': address, 'provider': provider, 'state': 'connected'}

    def unbind(self, owner, binding_id):
        with self.lock:
            self.binding(owner, binding_id)
            if self.sending.get(binding_id, 0):
                raise ValueError('该邮箱正在发送邮件，请等待结果后解除绑定。')
            with self.delivery.connect() as db:
                db.execute('DELETE FROM mailbox_bindings WHERE id=? AND owner=?', (binding_id, owner))
                db.execute('DELETE FROM mailbox_contacts WHERE binding=? AND owner=?', (binding_id, owner))
                db.execute('DELETE FROM mailbox_seen WHERE binding=?', (binding_id,))
            self._stop_idle(binding_id)
        self.events.publish(owner)
        return {'removed': True}

    def send(self, owner, payload):
        binding_id = payload.get('bindingId')
        with self.lock:
            self.binding(owner, binding_id)
            self.sending[binding_id] = self.sending.get(binding_id, 0) + 1
        try:
            return self._send(owner, payload)
        finally:
            with self.lock:
                self.sending[binding_id] -= 1
                if not self.sending[binding_id]:
                    del self.sending[binding_id]

    def _send(self, owner, payload):
        from application_mail import prepare_message, checked_text, verified_employer_email
        binding = self.binding(owner, payload.get('bindingId'))
        recipient = checked_text(payload.get('recipient'), 254).casefold()
        if 'officialJobUrl' in payload:
            channel = verified_employer_email(payload['officialJobUrl'])
            if recipient != channel['recipient'].casefold():
                raise ValueError('收件邮箱与官网岗位不匹配。')
        operation = str(uuid.UUID(payload.get('operationId', '')))
        job_id = payload.get('jobId')
        catalog_job_id = job_id if isinstance(job_id, str) and CATALOG_JOB_ID.fullmatch(job_id) else None
        company = checked_text(payload.get('company'), 200)
        title = checked_text(payload.get('title'), 200)
        # Existing job-application callers can supply their current resume revision.
        subject = checked_text(payload.get('subject'), 250)
        secret = binding['secret']
        if binding['provider'] == 'gmail':
            secret = gmail_access(secret)
            with self.delivery.connect() as db:
                db.execute('UPDATE mailbox_bindings SET secret=? WHERE owner=? AND id=?', (self.cipher.encrypt(json.dumps(secret).encode()), owner, binding['id']))
        prepared = prepare_message({**payload, 'job': {'jobId': payload.get('jobId') or operation, 'title': title},
                                    'provider': binding['provider'], 'account': binding['address'], 'authorizationCode': secret.get('authorizationCode', 'oauth-reference'), 'subject': subject},
                                   recipient=recipient, provider_override={**PROVIDERS[binding['provider']], 'domains': [binding['address'].rsplit('@', 1)[1]]})
        with self.lock, self.delivery.connect() as db:
            existing = db.execute('SELECT owner,binding FROM mailbox_jobs WHERE id=?', (operation,)).fetchone()
            if existing and existing != (owner, binding['id']):
                raise ValueError('发送操作不属于当前用户。')
            if not existing:
                # Ensure an operation from the legacy unscoped API cannot be claimed.
                if db.execute('SELECT 1 FROM receipts WHERE operation_id=?', (operation,)).fetchone():
                    raise ValueError('发送标识已存在，请重新准备邮件。')
                db.execute("INSERT INTO mailbox_jobs VALUES (?,?,?,?,?,?,?,?,?,?,'','','')", (operation, owner, binding['id'], recipient, company, title,
                           payload['attachment']['filename'] + ' · ' + hashlib.sha256(base64.b64decode(payload['attachment']['base64'])).hexdigest()[:8], now(), str(prepared[2]['Message-ID']), 'pending'))
                if catalog_job_id:
                    db.execute('INSERT INTO mailbox_catalog_jobs (operation_id,job_id) VALUES (?,?)', (operation, catalog_job_id))
        transport = (lambda message: gmail_send(secret, message)) if binding['provider'] == 'gmail' else None
        result = self.delivery.send({}, prepared=prepared, transport=transport)
        with self.lock, self.delivery.connect() as db:
            db.execute('UPDATE mailbox_jobs SET state=?,chat_url=? WHERE id=? AND owner=?', (result['state'], PROVIDERS[binding['provider']]['web'], operation, owner))
            if existing and catalog_job_id:
                db.execute('INSERT OR IGNORE INTO mailbox_catalog_jobs (operation_id,job_id) VALUES (?,?)', (operation, catalog_job_id))
            if result['state'] == 'sent':
                db.execute('INSERT OR IGNORE INTO mailbox_contacts VALUES (?,?,?,?,1)', (owner, binding['id'], recipient, time.time()))
        self.events.publish(owner)
        if result['state'] == 'sent' and self.started:
            self.schedule_sync(owner, binding['id'])
        return result

    def receipt(self, owner, operation):
        with self.delivery.connect() as db:
            if not db.execute('SELECT 1 FROM mailbox_jobs WHERE owner=? AND id=?', (owner, operation)).fetchone():
                raise LookupError('当前账号没有该投递记录。')
        return self.delivery.receipt(operation)

    def applied_jobs(self, owner):
        with self.delivery.connect() as db:
            rows = db.execute("""SELECT DISTINCT catalog.job_id FROM mailbox_jobs j
                                JOIN mailbox_catalog_jobs catalog ON catalog.operation_id=j.id
                                JOIN receipts r ON r.operation_id=j.id
                                WHERE j.owner=? AND r.state='sent'
                                ORDER BY catalog.job_id""", (owner,)).fetchall()
        return {'jobIds': [row[0] for row in rows]}

    def accept_headers(self, owner, binding, messages, checkpoint):
        with self.lock, self.delivery.connect() as db:
            if not db.execute('SELECT 1 FROM mailbox_bindings WHERE owner=? AND id=?', (owner, binding['id'])).fetchone():
                return
            contacts = dict(db.execute('SELECT address,since FROM mailbox_contacts WHERE owner=? AND binding=? AND enabled=1', (owner, binding['id'])))
            for message in messages:
                # Exact address after parsing. No body or attachment was requested.
                if message['from'] not in contacts or message['received'] < contacts[message['from']]:
                    continue
                inserted = db.execute('INSERT OR IGNORE INTO mailbox_seen VALUES (?,?)', (binding['id'], message['id'])).rowcount
                if not inserted:
                    continue
                jobs = db.execute("SELECT id,message_id FROM mailbox_jobs WHERE owner=? AND binding=? AND recipient=? AND state='sent' ORDER BY created DESC", (owner, binding['id'], message['from'])).fetchall()
                matched = [job for job in jobs if job[1] in message['references']]
                if not matched and len(jobs) == 1:
                    matched = jobs
                if matched:
                    db.execute('UPDATE mailbox_jobs SET reply_version=?,chat_url=? WHERE id=? AND owner=?', (message['version'], message['chatUrl'], matched[0][0], owner))
                else:
                    reply_id = f'reply-{binding["id"]}-{message["id"]}'
                    received = datetime.fromtimestamp(message['received'], timezone.utc).isoformat()
                    db.execute("INSERT OR IGNORE INTO mailbox_jobs VALUES (?,?,?,?,?,?,?,?,?,'reply',?,'',?)", (reply_id, owner, binding['id'], message['from'], message['from'], '岗位关联待核对', '', received, '', message['version'], message['chatUrl']))
            db.execute("UPDATE mailbox_bindings SET cursor=?,synced=?,state='connected',error='' WHERE owner=? AND id=?", (json.dumps(checkpoint), now(), owner, binding['id']))
        self.events.publish(owner)

    def _reserve_sync(self, binding_id):
        with self.lock:
            if binding_id in self.syncing:
                self.resync.add(binding_id)
                return False
            self.syncing.add(binding_id)
            return True

    def schedule_sync(self, owner, binding_id):
        # Mark work before returning HTTP acceptance so a reader can reliably
        # distinguish a queued check from a completed one.
        if not self._reserve_sync(binding_id):
            return
        try:
            threading.Thread(target=self._sync, args=(owner, binding_id), daemon=True).start()
        except Exception:
            with self.lock:
                self.syncing.discard(binding_id)
            raise

    def sync(self, owner, binding_id):
        if self._reserve_sync(binding_id):
            self._sync(owner, binding_id)

    def _sync(self, owner, binding_id):
        try:
            binding = self.binding(owner, binding_id)
            with self.delivery.connect() as db:
                contacts = dict(db.execute('SELECT address,since FROM mailbox_contacts WHERE owner=? AND binding=? AND enabled=1', (owner, binding_id)))
            if not contacts:
                return
            if binding['provider'] == 'gmail':
                secret = gmail_access(binding['secret'])
                with self.delivery.connect() as db:
                    db.execute('UPDATE mailbox_bindings SET secret=? WHERE owner=? AND id=?', (self.cipher.encrypt(json.dumps(secret).encode()), owner, binding_id))
                messages, checkpoint = gmail_headers(secret, contacts, binding['cursor'])
            else:
                messages, checkpoint = imap_headers(binding['provider'], binding['address'], binding['secret'], binding['cursor'], since=min(contacts.values()))
            self.accept_headers(owner, binding, messages, checkpoint)
        except LookupError:
            pass
        except Exception as error:
            from imaplib import IMAP4
            auth = isinstance(error, (IMAP4.error, smtplib.SMTPAuthenticationError)) or isinstance(error, HTTPError) and error.code in (400, 401, 403)
            state = 'needs-auth' if auth else 'error'
            message = '邮箱授权已失效，请重新绑定。' if auth else '邮箱连接暂时中断，将在恢复后补同步。'
            with self.delivery.connect() as db:
                db.execute('UPDATE mailbox_bindings SET state=?,error=? WHERE owner=? AND id=?', (state, message, owner, binding_id))
            self.events.publish(owner)
        finally:
            with self.lock:
                self.syncing.discard(binding_id)
                again = binding_id in self.resync
                self.resync.discard(binding_id)
            if again:
                self.schedule_sync(owner, binding_id)

    def followup(self, owner):
        with self.delivery.connect() as db:
            rows = db.execute('''SELECT j.id,j.company,j.title,j.created,j.resume,j.state,
                                 j.reply_version,j.seen_version,j.chat_url,b.address
                                 FROM mailbox_jobs j LEFT JOIN mailbox_bindings b
                                 ON b.id=j.binding AND b.owner=j.owner
                                 WHERE j.owner=? ORDER BY j.created DESC''', (owner,)).fetchall()
        records = []
        for row in rows:
            # Old records stored the generic QQ home, which can restore an
            # unrelated WeChat signup session. Repair that default on readback.
            chat_url = PROVIDERS['qq']['web'] if row[8] == 'https://mail.qq.com/' else row[8]
            records.append({'id': row[0], 'company': row[1], 'title': row[2], 'appliedAt': row[3],
                            'resumeName': row[4], 'status': row[5], 'replyVersion': row[6],
                            'hasNewReply': bool(row[6] and row[6] != row[7]), 'chatUrl': chat_url,
                            'mailboxAddress': row[9] or ''})
        bindings = self.list(owner)
        errors = [b['error'] for b in bindings if b['error']]
        return {'syncing': any(b['id'] in self.syncing for b in bindings), 'realtime': any(b['id'] in self.live for b in bindings), 'state': 'connected' if bindings else 'disconnected', 'error': ' '.join(dict.fromkeys(errors)), 'snapshot': {'accountId': owner, 'syncedAt': max((b['synced'] for b in bindings if b['synced']), default=now()), 'records': records}}

    def owner(self, handler):
        # Production mode validates the application's signed user token. Local
        # preview has no login service, so use a server-issued browser capability.
        key = os.environ.get('KNOWVIA_MAIL_AUTH_SECRET')
        if key:
            try:
                header = handler.headers.get('Authorization', '')
                token = header.removeprefix('Bearer ')
                h, payload, signature = token.split('.')
                decode = lambda text: base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))
                if json.loads(decode(h)).get('alg') != 'HS256':
                    raise ValueError()
                expected = hmac.new(key.encode(), (h + '.' + payload).encode(), hashlib.sha256).digest()
                claims = json.loads(decode(payload))
                if not hmac.compare_digest(expected, decode(signature)) or claims.get('exp', 0) <= time.time() or not isinstance(claims.get('sub'), str):
                    raise ValueError()
                return claims['sub']
            except Exception:
                raise PermissionError('请先登录 Knowvia 后管理邮箱。')
        return self.cookie_owner(handler)

    def cookie_owner(self, handler):
        cookie = SimpleCookie(handler.headers.get('Cookie', ''))
        capability = cookie.get('knowvia_mail_session')
        try:
            return self.cipher.decrypt(capability.value.encode(), ttl=30 * 86400).decode()
        except Exception:
            raise PermissionError('请先初始化本地邮箱会话。')

    def http(self, handler, method, token):
        from application_mail import MAX_REQUEST, ORIGINS
        path = urlsplit(handler.path)
        action = path.path.removeprefix('/api/applications/v1/mailbox')
        if not handler.allowed(False):
            handler.reply(403, {'error': '邮箱服务来源验证失败。'})
            return
        if action == '/session' and method == 'GET':
            mode = 'authenticated' if os.environ.get('KNOWVIA_MAIL_AUTH_SECRET') else 'local-browser'
            try:
                owner = self.owner(handler)
            except PermissionError as error:
                if mode == 'authenticated':
                    handler.reply(401, {'error': str(error)})
                    return
                owner = str(uuid.uuid4())
            value = self.cipher.encrypt(owner.encode()).decode()
            raw = json.dumps({'ready': True, 'identityMode': mode, 'gmailConfigured': self.gmail_configured()}).encode()
            handler.send_response(200)
            handler.send_header('Set-Cookie', f'knowvia_mail_session={value}; HttpOnly; SameSite=Lax; Path=/api/applications/v1/mailbox; Max-Age=2592000')
            handler.send_header('Content-Type', 'application/json')
            handler.send_header('Cache-Control', 'no-store')
            handler.send_header('Content-Length', str(len(raw)))
            handler.end_headers()
            handler.wfile.write(raw)
            return
        try:
            owner = self.cookie_owner(handler) if action == '/oauth/callback' else self.owner(handler)
            if action == '/oauth/callback' and method == 'GET':
                self.oauth_callback(owner, parse_qs(path.query))
                handler.send_response(303)
                handler.send_header('Location', '/workspace/email?gmail=connected')
                handler.send_header('Content-Length', '0')
                handler.end_headers()
                return
            if not handler.allowed(True) or method == 'POST' and handler.headers.get('Origin') not in ORIGINS:
                raise PermissionError('邮箱服务请求验证失败。')
            if action == '/events' and method == 'GET':
                self.events.stream(handler, owner, self.stop, lambda: self.owner(handler))
                return
            payload = {}
            if method == 'POST':
                length = int(handler.headers.get('Content-Length', '0'))
                if not 0 < length <= MAX_REQUEST or handler.headers.get('Transfer-Encoding') or handler.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                    raise ValueError('邮箱请求格式或大小无效。')
                payload = json.loads(handler.rfile.read(length))
                if not isinstance(payload, dict):
                    raise ValueError('邮箱请求格式无效。')
            if action == '/bindings' and method == 'GET':
                result = {'bindings': self.list(owner)}
            elif action == '/bind' and method == 'POST':
                if payload.get('provider') not in ('qq', '163'):
                    raise ValueError('Gmail 请使用 Google 授权绑定。')
                result = self.bind(owner, payload.get('provider'), payload.get('address'), {'authorizationCode': payload.get('authorizationCode')})
            elif action == '/unbind' and method == 'POST':
                result = self.unbind(owner, payload.get('bindingId'))
            elif action == '/send' and method == 'POST':
                result = self.send(owner, payload)
            elif action == '/receipt' and method == 'POST':
                result = self.receipt(owner, payload.get('operationId'))
            elif action == '/followup' and method == 'GET':
                result = self.followup(owner)
            elif action == '/applied-jobs' and method == 'GET':
                result = self.applied_jobs(owner)
            elif action == '/sync' and method == 'POST':
                bindings = [self.binding(owner, payload['bindingId'])] if payload.get('bindingId') else self.list(owner)
                for binding in bindings:
                    self.schedule_sync(owner, binding['id'])
                result = {'accepted': True}
            elif action == '/ack' and method == 'POST':
                with self.delivery.connect() as db:
                    db.execute('UPDATE mailbox_jobs SET seen_version=? WHERE owner=? AND id=? AND reply_version=?', (payload.get('replyVersion'), owner, payload.get('recordId'), payload.get('replyVersion')))
                self.events.publish(owner)
                result = {'acknowledged': True}
            elif action == '/oauth/start' and method == 'POST':
                result = {'url': self.oauth_start(owner)}
            else:
                handler.reply(404, {'error': '邮箱接口不存在。'})
                return
            handler.reply(200, result)
        except PermissionError as error:
            handler.reply(401, {'error': str(error)})
        except LookupError as error:
            handler.reply(404, {'error': str(error)})
        except (ValueError, TypeError, KeyError) as error:
            handler.reply(400, {'error': str(error) if isinstance(error, ValueError) else '邮箱参数无效。'})
        except Exception:
            handler.reply(502, {'error': '邮箱连接未成功，请核对授权或查询发送结果。'})

    @staticmethod
    def gmail_configured():
        return all(os.environ.get(key) for key in ['KNOWVIA_GOOGLE_CLIENT_ID', 'KNOWVIA_GOOGLE_CLIENT_SECRET', 'KNOWVIA_GOOGLE_REDIRECT_URI'])

    def oauth_start(self, owner):
        if not self.gmail_configured():
            raise ValueError('Gmail 尚未配置 Google Cloud 应用及回调地址。')
        state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
        with self.delivery.connect() as db:
            db.execute('DELETE FROM mailbox_oauth WHERE expires<?', (time.time(),))
            db.execute('INSERT INTO mailbox_oauth VALUES (?,?,?,?)', (state, owner, verifier, time.time() + 600))
        return 'https://accounts.google.com/o/oauth2/v2/auth?' + urlencode({'client_id': os.environ['KNOWVIA_GOOGLE_CLIENT_ID'],
            'redirect_uri': os.environ['KNOWVIA_GOOGLE_REDIRECT_URI'], 'response_type': 'code', 'scope': SCOPES, 'state': state,
            'access_type': 'offline', 'prompt': 'consent', 'code_challenge': challenge, 'code_challenge_method': 'S256'})

    def oauth_callback(self, owner, query):
        state = query.get('state', [''])[0]
        code = query.get('code', [''])[0]
        with self.lock, self.delivery.connect() as db:
            row = db.execute('SELECT verifier FROM mailbox_oauth WHERE state=? AND owner=? AND expires>?', (state, owner, time.time())).fetchone()
            if not row or not code:
                raise ValueError('Google 授权已过期或与当前用户不匹配，请重新发起。')
            db.execute('DELETE FROM mailbox_oauth WHERE state=?', (state,))
        secret = json_request('https://oauth2.googleapis.com/token', {'client_id': os.environ['KNOWVIA_GOOGLE_CLIENT_ID'],
            'client_secret': os.environ['KNOWVIA_GOOGLE_CLIENT_SECRET'], 'redirect_uri': os.environ['KNOWVIA_GOOGLE_REDIRECT_URI'],
            'code': code, 'code_verifier': row[0], 'grant_type': 'authorization_code'}, form=True)
        if not secret.get('refresh_token') or not set(SCOPES.split()).issubset(set(secret.get('scope', '').split())):
            raise ValueError('请授予 Gmail 收信和发送权限后重新绑定。')
        profile = json_request('https://gmail.googleapis.com/gmail/v1/users/me/profile', token=secret['access_token'])
        secret['expiresAt'] = time.time() + int(secret.get('expires_in', 3600))
        self.bind(owner, 'gmail', profile['emailAddress'], secret, {'after': int(time.time())})
