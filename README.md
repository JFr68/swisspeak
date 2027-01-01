# SwissPeak

Punkt auf der Landeskarte wählen und das Panorama von dort aus sehen.

**Starten:** Doppelklick auf `start.bat` (braucht Python), dann öffnet sich http://localhost:8137/.

**Am Handy:** Doppelklick auf `start-wlan.bat` und die angezeigte Adresse am Handy öffnen (gleiches WLAN, der PC muss laufen).

Eine Internetverbindung ist nötig, weil Karten, Gelände und Bibliotheken online geladen werden.

## Auf dem Startbildschirm
Die veröffentlichte Seite am Handy öffnen (https nötig).
- iPhone (Safari): «Teilen», «Zum Home-Bildschirm».
- Android (Chrome): Menü ⋮, «Zum Startbildschirm hinzufügen», «Installieren».
- PC (Chrome, Edge): Installieren-Symbol in der Adresszeile.

## Aufbau
- `js/app.js`: Karte, Suche, Ablauf
- `js/panorama.js`: 3D-Ansicht, Steuerung, Beschriftung
- `js/terrain.js`: swisstopo-Gelände, ausserhalb der Abdeckung weltweites Höhenmodell
- `js/peaks.js`: Gipfel und Sichtbarkeitsberechnung
- `js/tours.js`: Wanderwege, Skitouren, Klettern usw. für Karte und Panorama
- `js/sun.js`: Sonnenstand, Tagesbahn und Sonnenzeiten hinter dem Berghorizont
- `js/shadow.js`, `js/shadowWorker.js`: Schattenwurf der Berge, gerechnet im Hintergrund
- `js/weather.js`: Messwerte und Prognose
- `js/clouds.js`: Wolken und Nebel im Panorama
- `js/drone.js`: Flugbahn der Drohne
- `js/routes.js`: Routen auf der Karte finden, laden, zusammensetzen
- `js/routeDrone.js`: Drohnenflug einer Route entlang
- `js/gpx.js`: GPX-Dateien lesen und schreiben
- `js/routeTrail.js`: Route im Flug zeichnen (kommende Strecke, geflogene Strecke, aktueller Punkt)
- `js/profile.js`: Höhenprofil der Route
- `js/recorder.js`: Flug als Video speichern (Mediabunny, MPL-2.0)
- `js/dem.js`: Höhenkacheln laden
- `data/peaks.json`: Gipfel aus OpenStreetMap, erneuern mit `python tools/build_peaks.py`
- `data/climbing.json`: Klettergebiete und Klettersteige aus OpenStreetMap, erneuern mit `python tools/build_climbing.py`
- `tools/serve_wlan.py`: Server fürs Heimnetz
- `icons/icon.svg`: App-Symbol, nach Änderungen `python tools/build_icons.py` (braucht Microsoft Edge)
- `manifest.webmanifest`: Angaben für den Startbildschirm

## Datenquellen
swisstopo (Landeskarte, SWISSIMAGE, Gelände, Suche), Tilezen/Mapzen Terrain Tiles auf AWS,
Sentinel-2 cloudless 2016 von EOX (CC BY 4.0), OpenStreetMap (ODbL),
MeteoSchweiz (Messwerte), Open-Meteo (Prognose, CC BY 4.0, gratis nur für nicht kommerzielle Nutzung). Die Quellenangaben in der App müssen sichtbar bleiben.

## Wege und Touren
Wanderwege, Skitouren, Schneeschuhrouten, Mountainbike und Hangneigung sind fertige Ebenen von geo.admin.ch (swisstopo, SAC, ASTRA/SchweizMobil), nur für die Schweiz und Grenzgebiete.
Klettern kommt aus OpenStreetMap (Klettergebiete, Klettersteige, einzelne Routen) und ist nicht vollständig. Die Tourenbeschriebe des SAC-Tourenportals sind nicht frei nutzbar.

Ein Tippen auf die Karte sucht bei eingeschalteten Touren (ab Zoomstufe 11) Routen über `identify` von api3.geo.admin.ch und bietet sie zur Wahl an.
Wanderwege gibt es dort nur als Abschnitte bis zur nächsten Verzweigung, sie lassen sich aneinanderhängen; dazu kommen die benannten Routen von SchweizMobil (`ch.astra.wanderland`).
Das Höhenprofil stammt aus denselben Terrarium-Kacheln wie das Gelände (Zoomstufe 13). Auf- und Abstieg zählen Gegensteigungen erst ab 10 m, sonst summiert sich das Rauschen des Modells.
Die Drohne fliegt rund 90 Sekunden (25 bis 200 m/s, in Kehren langsamer) und landet am Ende der Route.
Die Flughöhe (50 bis 1000 m über der Route, Regler «Flughöhe») bestimmt auch den Abstand; über Kuppen und für freie Sicht steigt die Drohne von selbst höher.
GPX-Touren (`js/gpx.js`): «GPX-Tour laden» unter «Touren» oder Datei ins Fenster ziehen. Gelesen werden Tracks und Routen, die Datei bleibt auf dem Gerät. Höhen und Zeiten aus der Datei werden nicht verwendet.
«Als GPX» speichert die gewählte Route samt Höhen aus dem Geländemodell; bei Touren mit Beschrieb im SAC-Tourenportal fehlt der Knopf, ebenso «Garmin».
«Garmin» führt die Route über Garmin Connect auf die Uhr: am Handy über das Teilen-Menü, sonst mit gespeicherter Datei und Import. Direkt senden ginge nur über die Courses API, die Garmin bewilligen muss und die einen eigenen Server braucht.
Im Flug sind die übrigen Touren in Karte und Panorama verborgen (ausser der Hangneigung). Die Route zeichnet dann `RouteTrail` als `GroundPolylinePrimitive` mit eigenem Material; kann das Gerät das nicht, bleibt die Kachel-Ebene aus `addRouteLayer`.
Das Tempo (¼- bis 3-fach) gilt für den Flug am Bildschirm, nicht für das Video; in Kehren bleibt die Drehung auf rund 20 Grad je Sekunde begrenzt. Videos dauern je nach Länge 24 bis 75 Sekunden.

## Wolken: was das Bild zeigt
Bewölkung je Höhenstufe aus Open-Meteo (`best_match`) für 3 × 3 Punkte im Abstand von 35 km, dazwischen interpoliert.
Höhe und Menge folgen der Prognose, Form und genaue Lage der einzelnen Wolken sind erfunden. Regen, Schnee und Nebel trüben die Sicht mit geschätzten Werten.

## Bedienung am Handy
Bis 760 px Breite oder 500 px Höhe ersetzt eine Leiste mit fünf Symbolen die Bedienelemente. «Sonne», «Touren», «Video» und «Ansicht» öffnen je ein Blatt (`data-sheet` an `#viewPane`), «Drohne» startet und landet.
Ein Tippen ins Panorama schliesst das Blatt oder blendet Karte und Bedienung aus und wieder ein. Die Quellenangaben bleiben dabei immer sichtbar.
Im Routenflug zeigt die Tafel nur Titel, Position, Höhenprofil und Pause (`#info.flying`); Flughöhe und Tempo erscheinen über den Knopf mit den Reglern.

## Gespeicherte Einstellungen
Im Browser auf dem Gerät (`localStorage`): Gipfelnamen, Luftbild, Wolken, Sonne, «Auf nahen Gipfel springen», eingeschaltete Touren, Kartenart, Bildqualität, Videoformat und Lieblingsorte.

Lieblingsorte (`favourites`): Der Stern neben dem Ortsnamen merkt den Standort samt Blickrichtung, die Liste öffnet der Knopf neben dem Suchfeld. Gespeichert ist `spot`, der gewählte Punkt vor dem Verschieben auf den höchsten Punkt des Geländes.
Ist eine Route gewählt, merkt der Stern die Route: Verlauf (auf rund 3 m vereinfacht), Richtung und Angaben stehen unter `route` in derselben Liste.

## Bildqualität
Vier Stufen in `QUALITY` (`js/panorama.js`): Auflösung, Kantenglättung, Geländefeinheit, Wolken und Abstand der Schattenrechnungen.
Unter «Bild» wählbar. «automatisch» beginnt am PC mit der besten Stufe, am Handy mit der zweiten, und geht dort bei weniger als 25 Bildern pro Sekunde herunter.

## Video
«Video» speichert eine Runde um den Gipfel, wahlweise im Breitformat 16:9 oder im Hochformat 9:16 fürs Handy. Jedes Bild wird einzeln gerechnet und wartet auf das Gelände.
- PC und Bild «scharf»: Full HD, 36 Sekunden, 30 Bilder pro Sekunde (`FULL` in `js/recorder.js`).
- Handy und Bild «flüssig»: 1280 × 720, 24 Sekunden, 24 Bilder pro Sekunde, einfachere Wolken (`FAST`), damit es nicht zu lange dauert.

Browser geben den Videoencoder nur auf `localhost` oder über https frei, darum fehlt der Knopf beim Zugriff übers Heimnetz.

## Zwei Adressen
Die App ist an zwei Orten online. Nach einer Änderung beide aktualisieren:
- https://jfr68.github.io/swisspeak/: Push auf `main`
- https://swisspeak.pages.dev: `upload-packen.bat`, dann den Ordner `upload` von Hand hochladen

## Online stellen (Cloudflare Pages)
Adresse: https://swisspeak.pages.dev (Projekt `swisspeak`)

`upload-packen.bat` legt die nötigen Dateien in `upload` und öffnet den Ordner. Nach jeder Änderung neu packen.
- Erstes Mal: Cloudflare-Dashboard, «Workers & Pages», «Create application», «Get started» (Pages), «Drag and drop your files», Namen eingeben, Ordner `upload` hineinziehen, «Deploy site».
- Aktualisieren: Projekt öffnen, «Create a new deployment», «Production», Ordner `upload` hineinziehen.

## Online stellen (GitHub Pages)
Adresse: https://jfr68.github.io/swisspeak/ (Repository `JFr68/swisspeak`)

Einmalig im GitHub-Projekt unter «Settings», «Pages»: «Deploy from a branch», Branch `main`, Ordner `/ (root)`.
Danach geht jeder Push auf `main` von selbst online, `upload-packen.bat` braucht es dafür nicht.
