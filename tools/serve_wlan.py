"""Stellt SwissPeak im Heimnetz bereit, solange das Fenster offen ist. Gestartet von start-wlan.bat."""
import ipaddress
import socket
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 8138  # nicht 8137, damit start.bat gleichzeitig laufen kann
ROOT = Path(__file__).resolve().parent.parent
# Nur was die App braucht, nichts anderes aus dem Ordner
PUBLIC = ('/index.html', '/style.css', '/manifest.webmanifest', '/js/', '/data/', '/icons/')
HOME = [ipaddress.ip_network(n) for n in ('127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')]


class Handler(SimpleHTTPRequestHandler):
    def send_head(self):
        path = self.path.split('?')[0]
        if path == '/':
            path = '/index.html'
        at_home = any(ipaddress.ip_address(self.client_address[0]) in n for n in HOME)
        if not at_home or '..' in path or '%' in path or '\\' in path or not path.startswith(PUBLIC):
            self.send_error(404)
            return None
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')  # Änderungen sind am Handy sofort sichtbar
        super().end_headers()

    def log_message(self, format, *args):
        pass


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # unter Windows liefen sonst unbemerkt zwei Server nebeneinander


def home_address():
    """Adresse des PCs im Heimnetz. Es wird nichts gesendet, nur der Netzweg nachgeschlagen."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(('192.0.2.1', 9))
            return s.getsockname()[0]
        except OSError:
            return None


def main():
    address = home_address()
    if not address or address.startswith(('127.', '169.254.')):
        print('Dieser PC ist mit keinem Netzwerk verbunden.')
        return
    try:
        server = Server(('0.0.0.0', PORT), partial(Handler, directory=str(ROOT)))
    except OSError:
        print(f'Anschluss {PORT} ist schon belegt. Läuft start-wlan.bat bereits in einem anderen Fenster?')
        return
    print(f'''
  SwissPeak ist im Heimnetz bereit.

  Am Handy im Browser öffnen:   http://{address}:{PORT}/

  - Das Handy muss im gleichen Netz sein (WLAN, nicht Mobilfunk, nicht Gast-WLAN).
  - Fragt Windows nach der Firewall, den Zugriff für Python zulassen.
  - Zum Beenden dieses Fenster schliessen.
''', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
