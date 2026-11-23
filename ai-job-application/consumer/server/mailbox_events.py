"""Owner-scoped change notifications for authenticated mailbox views."""
import json
import threading


class MailboxEvents:
    def __init__(self):
        self.condition = threading.Condition()
        self.versions = {}

    def publish(self, owner):
        with self.condition:
            self.versions[owner] = self.versions.get(owner, 0) + 1
            self.condition.notify_all()

    def wait(self, owner, previous, timeout=15):
        with self.condition:
            self.condition.wait_for(lambda: self.versions.get(owner, 0) != previous, timeout)
            return self.versions.get(owner, 0)

    def stream(self, handler, owner, stop, validate=None):
        handler.send_response(200)
        handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        handler.send_header('Cache-Control', 'no-store')
        handler.send_header('X-Accel-Buffering', 'no')
        handler.end_headers()
        with self.condition:
            version = self.versions.get(owner, 0)
        try:
            # The first event refreshes SQL-backed state after reconnects/restarts.
            handler.wfile.write(f'data: {json.dumps({"version": version})}\n\n'.encode())
            handler.wfile.flush()
            while not stop.is_set():
                current = self.wait(owner, version)
                if validate and validate() != owner:
                    return
                message = f'data: {json.dumps({"version": current})}\n\n' if current != version else ': heartbeat\n\n'
                handler.wfile.write(message.encode())
                handler.wfile.flush()
                version = current
        except (OSError, PermissionError):
            pass
