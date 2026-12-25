"""Lädt Alpengipfel aus OpenStreetMap (Overpass) und schreibt data/peaks.json.

Aufruf:  python tools/build_peaks.py [vorhandene.csv]
Format:  [[lat, lon, hoehe, name], ...], absteigend nach Höhe
"""
import csv, io, json, re, sys, urllib.parse, urllib.request
from pathlib import Path

QUERY = ('[out:csv(::lat,::lon,"name","ele";false)][timeout:170];'
         'node["natural"="peak"]["name"]["ele"](45.3,5.6,48.1,11.4);out;')

if len(sys.argv) > 1:
    text = Path(sys.argv[1]).read_text(encoding="utf-8")
else:
    req = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        urllib.parse.urlencode({"data": QUERY}).encode(),
        {"User-Agent": "peak-export/1.0"})
    text = urllib.request.urlopen(req, timeout=200).read().decode("utf-8")

peaks = []
for row in csv.reader(io.StringIO(text), delimiter="\t", quoting=csv.QUOTE_NONE):
    if len(row) != 4:
        continue
    m = re.match(r"\s*(\d+(?:[.,]\d+)?)", row[3])
    if not m:
        continue
    ele = round(float(m[1].replace(",", ".")))
    if 200 <= ele <= 4810:
        peaks.append([round(float(row[0]), 5), round(float(row[1]), 5), ele, row[2].strip()])
if len(peaks) < 1000:
    sys.exit(f"Nur {len(peaks)} Gipfel erhalten, Datei bleibt unverändert.")
peaks.sort(key=lambda p: -p[2])
out = Path(__file__).resolve().parent.parent / "data" / "peaks.json"
out.write_text(json.dumps(peaks, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(len(peaks), "Gipfel geschrieben;", "höchste:", [p[3] for p in peaks[:3]])
