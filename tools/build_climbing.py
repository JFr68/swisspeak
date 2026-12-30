"""Lädt Klettergebiete und Klettersteige aus OpenStreetMap (Overpass) und schreibt data/climbing.json.

Aufruf:  python tools/build_climbing.py [vorhandene.json]
Format:  {"spots": [[lat, lon, name, routen], ...], "ways": [[art, name, grad, [lat, lon, lat, lon, ...]], ...]}
         art: "v" Klettersteig, "r" Kletterroute
"""
import json, sys, urllib.parse, urllib.request
from pathlib import Path

BOX = "(45.7,5.9,47.9,10.6)"
QUERY = (f'[out:json][timeout:170];('
         f'nwr["sport"~"(^|;) *climbing"]{BOX};nwr["climbing"]{BOX};)->.a;(.a;-nwr.a["indoor"="yes"];);out tags center;'
         f'(way["highway"="via_ferrata"]{BOX};way["climbing"~"^route"]{BOX};);out tags geom;')
# Hallen, Spielplätze, Seilparks und Läden sind keine Klettergebiete
BAD_KEYS = {"shop", "building", "amenity", "office", "high_ropes_course", "playground", "tourism"}
BAD_LEISURE = {"sports_centre", "playground", "fitness_centre", "fitness_station", "park", "sports_hall", "high_ropes_course", "pitch"}
ROUTES = {"route", "route_bottom", "route_top"}

if len(sys.argv) > 1:
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
else:
    req = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        urllib.parse.urlencode({"data": QUERY}).encode(),
        {"User-Agent": "climbing-export/1.0"})
    data = json.loads(urllib.request.urlopen(req, timeout=200).read())

spots, ways, seen = [], [], set()
for e in data["elements"]:
    t = e.get("tags", {})
    name = t.get("name", "").strip()
    if "geometry" in e:
        if e["id"] in seen:
            continue
        seen.add(e["id"])
        ferrata = t.get("highway") == "via_ferrata"
        grade = t.get("via_ferrata_scale") if ferrata else t.get("climbing:grade:uiaa") or t.get("climbing:grade:french")
        line = [round(p[k], 5) for p in e["geometry"] if p for k in ("lat", "lon")]
        ways.append(["v" if ferrata else "r", name, grade or "", line])
        continue
    if BAD_KEYS & t.keys() or t.get("leisure") in BAD_LEISURE or t.get("climbing") in ROUTES or t.get("highway"):
        continue
    if t.get("climbing:indoor") == "yes" or t.get("artificial") == "yes" or t.get("man_made"):
        continue
    at = e.get("center", e)
    if "lat" in at:
        n = t.get("climbing:routes", "")
        spots.append([round(at["lat"], 5), round(at["lon"], 5), name, int(n) if n.isdigit() else 0])

# Gebiet, Sektor und Fels sind oft einzeln erfasst: je Name und Ort (rund 300 m) nur einmal
unique = {}
for s in sorted(spots, key=lambda s: (not s[2], -s[3])):
    cell = (round(s[0] / 0.003), round(s[1] / 0.004))
    near = [(cell[0] + a, cell[1] + b) for a in (-1, 0, 1) for b in (-1, 0, 1)]
    if s[2]:
        if any((c, s[2]) in unique for c in near):
            continue
        unique[(cell, s[2])] = s
        unique.setdefault((cell, ""), None)
    elif not any((c, "") in unique for c in near):
        unique[(cell, "")] = s
spots = sorted(s for s in unique.values() if s)
if len(spots) < 200:
    sys.exit(f"Nur {len(spots)} Klettergebiete erhalten, Datei bleibt unverändert.")
out = Path(__file__).resolve().parent.parent / "data" / "climbing.json"
out.write_text(json.dumps({"spots": spots, "ways": ways}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(len(spots), "Klettergebiete,", sum(w[0] == "v" for w in ways), "Klettersteig-Abschnitte,",
      sum(w[0] == "r" for w in ways), "Routen;", out.stat().st_size // 1000, "kB")
