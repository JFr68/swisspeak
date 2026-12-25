"""Rechnet icons/icon.svg in die PNG-Symbole um. Braucht Microsoft Edge."""
import subprocess
import tempfile
from pathlib import Path

ICONS = Path(__file__).resolve().parent.parent / 'icons'
EDGE = next(p for p in (Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'),
                        Path(r'C:\Program Files\Microsoft\Edge\Application\msedge.exe')) if p.exists())
# Android (maskable) und iPhone schneiden die Ecken selbst zu, sonst sind sie abgerundet
FILES = {'icon-192.png': (192, 20), 'icon-512.png': (512, 20), 'maskable-512.png': (512, 0), 'apple-touch-icon.png': (180, 0)}

svg = (ICONS / 'icon.svg').as_uri()
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
    page = Path(tmp) / 'icon.html'
    for name, (size, corner) in FILES.items():
        page.write_text(f'<body style="margin:0"><img src="{svg}" style="display:block;width:{size}px;height:{size}px;'
                        f'border-radius:{corner}%">', encoding='utf-8')
        target = ICONS / name
        target.unlink(missing_ok=True)
        subprocess.run([str(EDGE), '--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
                        '--default-background-color=00000000', f'--user-data-dir={tmp}\\profil',
                        f'--window-size={size},{size}', f'--screenshot={target}', page.as_uri()],
                       check=True, timeout=40, capture_output=True)
        head = target.read_bytes()[16:24]
        got = int.from_bytes(head[:4]), int.from_bytes(head[4:])
        assert got == (size, size), f'{name}: {got}'
        print(name, size)
