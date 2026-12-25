"""Packt die Dateien der App in den Ordner upload, bereit zum Hochladen auf einen Webhoster."""
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / 'upload'
PARTS = ['index.html', 'style.css', 'manifest.webmanifest', 'js', 'data', 'icons']  # nur was der Browser braucht

if TARGET.exists():
    shutil.rmtree(TARGET)
TARGET.mkdir()
for name in PARTS:
    source = ROOT / name
    (shutil.copytree if source.is_dir() else shutil.copy2)(source, TARGET / name)

files = [f for f in TARGET.rglob('*') if f.is_file()]
print(f'{len(files)} Dateien, {sum(f.stat().st_size for f in files) / 1e6:.1f} MB in {TARGET}')
