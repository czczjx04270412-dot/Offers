"""QQ IMAP arrival notifications, reusing the existing header synchronization."""
import ssl
import time

from imapclient import IMAPClient
from mailbox_providers import PROVIDERS


def watch_imap(binding, stop, on_ready, on_change):
    with IMAPClient(PROVIDERS[binding['provider']]['imap'], ssl=True,
                    ssl_context=ssl.create_default_context(), timeout=20) as client:
        client.login(binding['address'], binding['secret']['authorizationCode'])
        client.select_folder('INBOX', readonly=True)
        if not client.has_capability('IDLE'):
            raise ValueError('邮箱服务器暂不支持实时通知。')
        client.idle()
        started = time.monotonic()
        try:
            on_ready()
            while not stop.is_set():
                # This waits on the local socket and returns as soon as data
                # arrives. It does not send repeated mailbox queries.
                responses = client.idle_check(timeout=1)
                if any(len(response) > 1 and response[1] in (b'EXISTS', b'RECENT') for response in responses):
                    on_change()
                if time.monotonic() - started >= 25 * 60:
                    client.idle_done()
                    client.idle()
                    started = time.monotonic()
                    on_change()
        finally:
            client.idle_done()
