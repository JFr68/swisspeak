import { loadArea } from './dem.js';
import { findPeaks, loadPeaks, peakNear, visiblePeaks } from './peaks.js';
import { clock, fromLocal, loadHorizon, sunnyIntervals, sunPath, sunPosition, toLocal } from './sun.js';
import { cloudsAt, describeClouds, loadClouds } from './clouds.js';
import { loadShadowGrids } from './shadow.js';
import { describe, direction, loadForecast, loadMeasurement } from './weather.js';
import { Panorama } from './panorama.js';
import { extended, findRoutes, loadRoute, packRoute, reversed, routeKey, startHeading } from './routes.js';
import { createTourMapLayers, routeColor, shownInFlight, TOURS } from './tours.js';
import { readGpx, writeGpx } from './gpx.js';
import { Profile } from './profile.js';
import { canRecord, recordOrbit } from './recorder.js';

const L = window.L;
const $ = id => document.getElementById(id);
const START = { lat: 46.53722, lon: 7.96250, heading: 150 }; // Jungfrau
const API = 'https://api3.geo.admin.ch/rest/services';

// --- Karte ---
const wmts = (layer, max) => L.tileLayer(
  `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.jpeg`,
  { maxZoom: max, attribution: '© <a href="https://www.swisstopo.admin.ch/">swisstopo</a>' });
const map = L.map('map', { zoomControl: true }).setView([46.8, 8.2], 8);
const base = wmts('ch.swisstopo.pixelkarte-farbe', 18).addTo(map);
const mapLayers = { Landeskarte: base, Luftbild: wmts('ch.swisstopo.swissimage', 18) };
L.control.layers(mapLayers, null, { position: 'bottomright' }).addTo(map);
if (localStorage.getItem('map') === 'Luftbild') map.removeLayer(base).addLayer(mapLayers.Luftbild);
map.on('baselayerchange', e => localStorage.setItem('map', e.name));
L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);
const marker = L.marker([0, 0], {
  interactive: false,
  icon: L.divIcon({ className: 'viewer-icon', iconSize: [120, 120], html: '<svg viewBox="-60 -60 120 120" width="120" height="120"><path fill="#c8102e" fill-opacity=".3" stroke="#c8102e"/><line stroke="#f5b400" stroke-width="4"/><circle r="7" fill="#c8102e" stroke="#fff" stroke-width="2.5"/></svg>' }),
});

// --- Panorama ---
const pano = new Panorama($('globe'), $('overlay'), $('credits'));
let current = null;  // gewählter Standort
let visit = 0;       // verwirft Ergebnisse früherer Standorte
let hashTimer;
const droneDot = L.circleMarker([0, 0], { radius: 7, color: '#fff', weight: 2, fillColor: '#0b5c9e', fillOpacity: 1, interactive: false });

pano.onViewChange = () => {
  if (!current) return;
  const { heading, fov } = pano.view;
  const path = marker.getElement()?.querySelector('path');
  if (path) {
    const p = a => `${58 * Math.sin(a * Math.PI / 180)} ${-58 * Math.cos(a * Math.PI / 180)}`;
    // Im Drohnenflug zeigt der blaue Punkt, wo die Kamera ist
    path.setAttribute('d', pano.pose ? '' : `M0 0L${p(heading - fov / 2)}A58 58 0 0 1 ${p(heading + fov / 2)}Z`);
  }
  if (pano.drone?.route) drawTrail();
  else if (pano.pose) droneDot.setLatLng([pano.pose.lat, pano.pose.lon]);
  showInfo();
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => history.replaceState(null, '',
    `#${current.lat.toFixed(5)},${current.lon.toFixed(5)},${Math.round(heading)}`), 300);
};

function showInfo() {
  $('place').textContent = current.name ?? 'Gewählter Punkt';
  const { pose, drone } = pano;
  if (pose && drone.route) {
    profile.at(drone.at / drone.length);
    showFlightHeight(drone.above); // auch Ziehen und Zoomen ändern sie
    const km = m => (m / 1000).toFixed(1);
    $('detail').textContent = `Drohne auf ${Math.round(pose.altitude / 10) * 10} m ü. M. · Kilometer ${km(drone.at / drone.length * pano.route.length)} von ${km(pano.route.length)}`;
    return;
  }
  $('detail').textContent = pose
    ? `${Math.round(pano.ground)} m ü. M. · Drohne auf ${Math.round(pose.altitude / 10) * 10} m, ${(drone.radius * pose.level / 1000).toFixed(1)} km entfernt`
    : `${Math.round(pano.ground)} m ü. M. · Blick ${Math.round(pano.view.heading) % 360}°`;
}

async function groundHeight({ lat, lon }) {
  const h = (await loadArea(lon, lat, lon, lat, 12))(lat, lon);
  return h ?? 0;
}

const settled = id => new Promise(resolve => {
  const t0 = performance.now();
  let quiet = 0;
  const timer = setInterval(() => {
    quiet = pano.loading ? 0 : quiet + 1;
    if (id !== visit || quiet >= 3 || performance.now() - t0 > 25000) { clearInterval(timer); resolve(); }
  }, 200);
});

async function goTo(pos, { snapRadius = 0, heading, keepRoute = false } = {}) {
  const id = ++visit;
  if (!keepRoute) setRoute(null);
  const peak = snapRadius ? peakNear(pos, snapRadius) : null;
  // spot bleibt, auch wenn der Standort unten noch auf den höchsten Punkt rückt
  const spot = { lat: (peak ?? pos).lat, lon: (peak ?? pos).lon, peak: !!peak };
  const target = { ...spot, name: peak ? peak.name : pos.name ?? favourites()[favouriteAt(spot)]?.name, spot };
  $('status').textContent = 'Gelände wird geladen …';
  try {
    const h = peak?.ele ?? await groundHeight(target);
    if (id !== visit) return;
    stopPlaying();
    current = target;
    marker.setLatLng([target.lat, target.lon]).addTo(map);
    horizon = path = null;
    if (heading !== undefined) pano.view.heading = heading;
    pano.goTo(target, h);
    showStar();
    clearWeather(); // vor updateSun, sonst stünden noch die Wolken des alten Orts im Bild
    updateSun();
    await settled(id);
    if (id !== visit) return;
    if (peak) { // genau auf den höchsten Punkt des Geländes stellen
      let top = pano.highestNear(60);
      // Im gröberen Gelände des Auslands liegt der Gipfel oft weiter daneben
      if (top && peak.ele - top.height > 8) top = pano.highestNear(180);
      // Weit daneben heisst: Das Gelände ist noch zu grob geladen, dann gilt der Gipfel laut Karte
      if (top && Math.abs(top.height - peak.ele) < 60) {
        Object.assign(current, { lat: top.lat, lon: top.lon });
        marker.setLatLng([top.lat, top.lon]);
        pano.goTo(current, top.height);
      }
    }
    updateWeather(id);
    $('status').textContent = 'Sichtbare Gipfel werden berechnet …';
    path = null; // Standort kann auf den Gipfel verschoben worden sein
    await Promise.all([updateLabels(id), updateHorizon(id), updateShadows(id)]);
    if (id === visit) $('status').textContent = '';
  } catch (err) {
    console.error(err);
    if (id === visit) $('status').textContent = 'Daten konnten nicht geladen werden. Internetverbindung prüfen und Punkt erneut wählen.';
  }
}

// --- Routen ---
const routeLine = L.layerGroup([
  L.polyline([], { color: '#14202b', weight: 9, opacity: 0.75, interactive: false }),
  L.polyline([], { color: routeColor, weight: 5, interactive: false }),
]);

const profileDot = L.circleMarker([0, 0], { radius: 7, color: '#14202b', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: false });
const profile = new Profile($('profile'), spot => {
  if (spot) profileDot.setLatLng([spot.lat, spot.lon]).addTo(map); else profileDot.remove();
});

const doneLine = L.layerGroup([
  L.polyline([], { color: '#14202b', weight: 4, opacity: 0.6, interactive: false }),
  L.polyline([], { color: routeColor, weight: 2, interactive: false }),
]);
let trailDrawn = 0;
/** Im Flug: Punkt auf der Route, geflogene Strecke fein, der Rest kräftig. */
function drawTrail() {
  const { spot } = pano.drone, now = performance.now();
  droneDot.setLatLng([spot.lat, spot.lon]);
  if (now - trailDrawn < 250) return; // lange Linien nicht für jedes Bild neu zeichnen
  trailDrawn = now;
  const { split } = pano.drone;
  doneLine.eachLayer(line => line.setLatLngs(split.done));
  routeLine.eachLayer(line => line.setLatLngs(split.rest));
}

/** Route hervorheben und als Flugweg vormerken; null hebt sie auf. */
function setRoute(route) {
  if (route === pano.route) return;
  pano.setRoute(route);
  closeGarmin(); // die Datei gehört zur bisherigen Route
  showStar();
  profile.show(route);
  $('routeBar').hidden = $('heightBar').hidden = !route;
  if (!route) { routeLine.remove(); return; }
  routeLine.eachLayer(line => line.setLatLngs(route.line));
  routeLine.addTo(map);
  $('routeText').textContent = [route.info, `${(route.length / 1000).toFixed(1)} km`].filter(Boolean).join(' · ');
  if (route.link) $('routeLink').href = route.link; else $('routeLink').removeAttribute('href');
  $('saveGpx').hidden = $('toGarmin').hidden = Boolean(route.link); // Touren mit Beschrieb gibt es beim SAC
}

/** Route wählen und sich an ihren Anfang stellen. */
function openRoute(route) {
  setRoute(route);
  const [lat, lon] = route.line[0];
  goTo({ lat, lon, name: route.name }, { heading: startHeading(route), keepRoute: true });
}
/** Wie openRoute, dazu die ganze Route auf der Karte zeigen. */
function showRoute(route) {
  openRoute(route);
  map.fitBounds(L.latLngBounds(route.line), { paddingTopLeft: [20, 60], paddingBottomRight: [20, 20], maxZoom: 15 });
}

/** Zeile für die Ergebnisliste. */
function row(text, small, action) {
  const li = document.createElement('li'), button = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
  if (small) button.append(Object.assign(document.createElement('small'), { textContent: small }));
  button.onclick = action;
  li.append(button);
  return li;
}

/** Beim Tippen auf die Karte: Routen an dieser Stelle zur Wahl anbieten, sonst stand() ausführen. */
async function offerRoutes(latlng, stand) {
  const ids = TOURS.map(t => t.id).filter(id => id !== 'slope' && $(id).checked);
  if (!ids.length || map.getZoom() < 11) { stand(); return; }
  const id = ++searchId;
  const here = row('Hier stehen', '', () => { searchId++; showResults(false); stand(); });
  const wait = Object.assign(document.createElement('li'), { innerHTML: '<p>Routen werden gesucht …</p>' });
  $('results').replaceChildren(here, wait);
  showResults(true);
  let hits = [];
  try { hits = await findRoutes(map, latlng, ids); } catch (err) { console.error(err); }
  if (id !== searchId || $('results').hidden) return;
  if (!hits.length) { showResults(false); stand(); return; }
  wait.remove();
  const choose = (hit, base) => async () => {
    showResults(false);
    const at = ++visit; // ein anderer Standort in der Zwischenzeit geht vor
    $('status').textContent = 'Route wird geladen …';
    try {
      let route = await loadRoute(hit);
      if (at !== visit) return;
      if (base) route = extended(base, route);
      if (!route) {
        $('status').textContent = 'Dieser Abschnitt schliesst nicht an die Enden der Route an.';
        return;
      }
      showRoute(route);
    } catch (err) {
      console.error(err);
      if (at === visit) $('status').textContent = 'Die Route konnte nicht geladen werden. Bitte erneut versuchen.';
    }
  };
  const base = pano.route; // ganze Routen sind schon vollständig, nur Wegabschnitte lassen sich anhängen
  const fits = hit => base && hit.kind === 'path' && !base.ids.includes(hit.id) && extended(base, { ...hit, ids: [hit.id], line: hit.parts[0] });
  $('results').append(...hits.filter(hit => !base?.ids.includes(hit.id) || !hit.id)
    .map(hit => fits(hit) ? row('An die Route anhängen', hit.info, choose(hit, base)) : row(hit.name, hit.info, choose(hit))));
}

$('fly').addEventListener('click', () => $('drone').click());
$('noRoute').addEventListener('click', () => {
  if (pano.drone?.route) return; // zuerst landen
  setRoute(null);
});
$('turnRoute').addEventListener('click', () => { if (!pano.drone) openRoute(reversed(pano.route)); });
pano.onLanded = ({ lat, lon, end }) => {
  const { route } = pano, name = route?.name ?? current.name;
  goTo({ lat, lon, name: end ? `Ende: ${name}` : name }, { keepRoute: true });
};

// --- Lieblingsorte ---
function favourites() {
  try {
    const list = JSON.parse(localStorage.getItem('favourites'));
    return Array.isArray(list) ? list.filter(f => f && Number.isFinite(f.lat) && Number.isFinite(f.lon) && f.name) : [];
  } catch { return []; }
}
const favouriteAt = ({ lat, lon }) => favourites().findIndex(f => !f.route && Math.abs(f.lat - lat) < 2e-5 && Math.abs(f.lon - lon) < 2e-5);

const savedAt = place => place.route ? favourites().findIndex(f => f.route?.key === place.route.key) : favouriteAt(place);

/** Merkt Ort oder Route oder entfernt ihn wieder; true, wenn er nun gemerkt ist. */
function toggleFavourite(place) {
  const list = favourites(), at = savedAt(place);
  if (at < 0) list.push(place); else list.splice(at, 1);
  try {
    localStorage.setItem('favourites', JSON.stringify(list));
  } catch (err) {
    console.error(err);
    $('status').textContent = 'Der Speicher des Browsers ist voll. Bitte zuerst andere Lieblingsorte entfernen.';
    return at >= 0;
  }
  showStar();
  return at < 0;
}

function markStar(button, on, name, what = 'Ort') {
  button.textContent = on ? '★' : '☆';
  button.setAttribute('aria-pressed', on);
  button.title = on ? `${what} aus den Lieblingsorten entfernen` : `${what} als Liebling merken`;
  button.setAttribute('aria-label', `${name}: ${button.title}`);
}
function showStar() {
  if (!current) return;
  $('star').hidden = false;
  const { route } = pano; // der Stern gilt der Route, solange eine gewählt ist
  if (route) markStar($('star'), savedAt({ route: { key: routeKey(route) } }) >= 0, route.name, 'Route');
  else markStar($('star'), favouriteAt(current.spot) >= 0, current.name ?? 'Gewählter Punkt');
}
/** Eintrag für die Liste; namenlose Wege heissen nach einem Gipfel in der Nähe. */
function routeEntry(route) {
  const packed = packRoute(route), [lat, lon] = route.line[0], [midLat, midLon] = route.line[route.line.length >> 1];
  if (route.kind === 'path' && !/ bei /.test(route.name)) {
    const near = peakNear({ lat: midLat, lon: midLon }, 3000);
    if (near) packed.name = `${route.name} bei ${near.name}`;
  }
  return { lat, lon, name: packed.name, route: packed };
}
$('star').addEventListener('click', () => {
  if (pano.route) {
    toggleFavourite(routeEntry(pano.route));
    if ($('places').getAttribute('aria-expanded') === 'true') showPlaces();
    return;
  }
  const { spot, name } = current, near = name ? null : peakNear(spot, 2000);
  toggleFavourite({
    ...spot,
    name: name ?? (near ? `Punkt bei ${near.name}` : `Punkt ${spot.lat.toFixed(4)}, ${spot.lon.toFixed(4)}`),
    ele: Math.round(pano.ground),
    heading: Math.round(pano.view.heading),
  });
  if ($('places').getAttribute('aria-expanded') === 'true') showPlaces();
});

const openFavourite = f => goTo({ lat: f.lat, lon: f.lon, name: f.name }, { snapRadius: f.peak ? 5 : 0, heading: f.heading });

function showPlaces() {
  searchId++; // eine noch laufende Suche soll die Liste nicht ersetzen
  const rows = favourites().sort((a, b) => a.name.localeCompare(b.name, 'de')).map(f => {
    const li = document.createElement('li'), open = document.createElement('button'), mark = document.createElement('button');
    open.type = mark.type = 'button';
    const { route } = f;
    open.textContent = route ? f.name : `${f.name}, ${f.ele}\u00a0m`;
    if (route) open.append(Object.assign(document.createElement('small'), { textContent: [route.info || 'Route', `${(route.length / 1000).toFixed(1)}\u00a0km`].join(' · ') }));
    open.onclick = () => {
      showResults(false);
      $('q').value = '';
      if (route) { showRoute(route); return; }
      map.setView([f.lat, f.lon], 13);
      openFavourite(f);
    };
    // Bleibt nach dem Entfernen in der offenen Liste, damit ein Fehlgriff sich zurücknehmen lässt
    mark.className = 'mark';
    const what = route ? 'Route' : 'Ort';
    markStar(mark, true, f.name, what);
    mark.onclick = () => markStar(mark, toggleFavourite(f), f.name, what);
    li.append(open, mark);
    return li;
  });
  if (!rows.length) {
    const li = document.createElement('li'), p = document.createElement('p');
    p.textContent = 'Noch keine Lieblingsorte. Mit dem Stern neben dem Namen merkst du dir den Standort oder die gewählte Route.';
    li.append(p);
    rows.push(li);
  }
  $('results').replaceChildren(...rows);
  showResults(true, true);
}
function showResults(on, places = false) {
  $('results').hidden = !on;
  $('places').setAttribute('aria-expanded', on && places);
}
$('places').addEventListener('click', () => {
  clearTimeout(searchTimer);
  if ($('places').getAttribute('aria-expanded') === 'true') showResults(false);
  else showPlaces();
});
document.addEventListener('pointerdown', e => { if (!$('search').contains(e.target) && e.target !== $('star')) showResults(false); });
addEventListener('storage', e => { if (e.key === 'favourites') showStar(); }); // in einem anderen Tab geändert

async function updateLabels(id = visit) {
  if (!current) return;
  const list = await visiblePeaks(current, pano.altitude);
  if (id === visit) pano.setLabels(list);
}

// --- Sonne ---
let horizon = null, path = null, playing = null;

function updateSun() {
  const on = $('sun').checked, day = $('day').value, minute = playing?.minute ?? +$('time').value;
  $('timeOut').textContent = clock(Math.floor(minute));
  $('play').disabled = !on || !day;
  if (playing) $('play').textContent = `❚❚ ${clock(Math.floor(minute))}`; // auch eingeklappt sichtbar
  // Ohne Sonne hat das Relief kein Licht und wäre eine weisse Fläche: dann immer mit Luftbild
  $('photo').disabled = !on;
  pano.setPhoto(!on || !day || $('photo').checked);
  showClouds(on, day, minute);
  const line = marker.getElement()?.querySelector('line');
  if (!current || !on || !day) {
    pano.setSun(null);
    $('sunInfo').textContent = '';
    line?.removeAttribute('x2');
    line?.removeAttribute('y2');
    return;
  }
  if (path?.day !== day) path = Object.assign(sunPath(current, day), { day });
  const date = fromLocal(day, minute);
  const { azimuth, altitude } = sunPosition(current, date);
  pano.setSun({ date, azimuth, altitude, path, horizon });
  const len = altitude > 0 ? 52 : 0;
  line?.setAttribute('x2', len * Math.sin(azimuth * Math.PI / 180));
  line?.setAttribute('y2', -len * Math.cos(azimuth * Math.PI / 180));
  let text = altitude > 0 ? `Sonne ${Math.round(altitude)}° hoch, Richtung ${Math.round(azimuth) % 360}°` : 'Sonne unter dem Horizont';
  if (horizon) {
    const spans = sunnyIntervals(path, horizon).filter(([a, b]) => b - a >= 1);
    text += spans.length ? ` · bei klarem Himmel hier ${spans.map(([a, b]) => `${clock(Math.round(a))}–${clock(Math.round(b))}`).join(', ')}`
      : ' · an diesem Tag hier nie direkt';
  }
  $('sunInfo').textContent = text;
}

async function updateHorizon(id = visit) {
  const result = await loadHorizon(current, pano.ground, pano.eye);
  if (id !== visit) return;
  horizon = result;
  updateSun();
}

async function updateShadows(id) {
  const grids = await loadShadowGrids(current);
  if (id !== visit) return;
  pano.setShadowGrids(grids);
  updateSun();
}

function setNow() {
  const { day, minute } = toLocal(new Date());
  $('day').value = day;
  $('time').value = minute;
}
$('sun').addEventListener('change', () => { stopPlaying(); updateSun(); });
function timeChanged() { stopPlaying(); updateSun(); showForecast(); }

// --- Tagesablauf ---
const PLAY_SPEED = 30; // Minuten je Sekunde

/** Zeitraum mit Tageslicht, je mit einer Dreiviertelstunde Dämmerung. */
function daylight() {
  const up = path.filter(p => p.altitude > 0).map(p => p.minute);
  return up.length ? [Math.max(0, up[0] - 45), Math.min(1435, up.at(-1) + 45)] : [0, 1435];
}

function startPlaying() {
  if (!current || !path) return;
  const [from, to] = daylight(), minute = +$('time').value;
  playing = { minute: minute >= from && minute < to - 30 ? minute : from, to, last: null, hour: null };
  pano.playing = true;
  $('play').setAttribute('aria-label', 'Tagesablauf anhalten');
  playing.frame = requestAnimationFrame(playStep);
}

function playStep(now) {
  const p = playing;
  // Nach einer Pause (Tab im Hintergrund, langsames Bild) nicht springen
  if (p.last !== null) p.minute += Math.min(now - p.last, 200) / 1000 * PLAY_SPEED;
  p.last = now;
  if (p.minute >= p.to) {
    $('time').value = p.to;
    timeChanged();
    return;
  }
  $('time').value = p.minute;
  updateSun();
  const hour = Math.floor(p.minute / 60);
  if (hour !== p.hour) { p.hour = hour; showForecast(); }
  p.frame = requestAnimationFrame(playStep);
}

/** Hält an; der Regler steht danach auf der zuletzt gezeigten Zeit. */
function stopPlaying() {
  if (!playing) return;
  cancelAnimationFrame(playing.frame);
  playing = null;
  pano.playing = false;
  $('play').textContent = '▶ Tagesablauf';
  $('play').removeAttribute('aria-label');
}
$('play').addEventListener('click', () => {
  if (playing) timeChanged();
  else startPlaying();
});
$('day').addEventListener('change', timeChanged);
$('time').addEventListener('input', timeChanged);
$('now').addEventListener('click', () => { setNow(); timeChanged(); });

// --- Wetter ---
let forecast = null, measurement = null, cloudData = null;
const round = v => v === null ? '–' : String(Math.round(v) || 0).replace('-', '−'); // «|| 0» vermeidet −0
const amount = h => h.snow >= 0.1 ? `${h.snow.toFixed(h.snow < 10 ? 1 : 0)} cm` : h.rain >= 0.1 ? `${h.rain.toFixed(h.rain < 10 ? 1 : 0)} mm` : '';
const windText = w => `Wind ${round(w.wind)} km/h${w.dir === null ? '' : ` aus ${direction(w.dir)}`}, Böen ${round(w.gust)} km/h`;

function clearWeather(note = 'Wetter wird geladen …') {
  forecast = measurement = cloudData = null;
  for (const id of ['weatherShort', 'measured', 'selected', 'days', 'hours']) $(id).replaceChildren();
  $('weatherNote').textContent = note;
}

async function updateWeather(id = visit) {
  const pos = { ...current }, elevation = pano.ground;
  // Das Modell rechnet nur alle paar Stunden neu, die Wolkendaten sind gross: höchstens stündlich laden
  const fresh = cloudData && Date.now() - cloudData.loaded < 3600e3;
  const [f, m, c] = await Promise.allSettled([loadForecast(pos, elevation), loadMeasurement(pos, elevation),
    fresh ? cloudData : loadClouds(pos)]);
  if (id !== visit) return;
  for (const r of [f, m, c]) if (r.status === 'rejected') console.error(r.reason);
  // Beim Auffrischen bleibt eine vorhandene Prognose stehen, wenn der Abruf scheitert
  forecast = f.value ?? forecast;
  measurement = m.value ?? null;
  cloudData = c.value ?? cloudData;
  $('weatherNote').textContent = '';
  if (!forecast) {
    const retry = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Erneut laden' });
    retry.onclick = () => { clearWeather(); updateWeather(); };
    $('weatherNote').append('Die Prognose konnte nicht geladen werden. ', retry);
  }
  else if (!cloudData) $('weatherNote').textContent = 'Wolkendaten sind zurzeit nicht verfügbar, das Panorama zeigt keine Wolken.';
  showMeasurement(m.status === 'rejected');
  showForecast();
  updateSun();
}

function showMeasurement(failed) {
  const m = measurement;
  if (!m) {
    $('measured').textContent = failed ? 'Messwerte sind zurzeit nicht verfügbar.' : 'Zurzeit keine Messung von MeteoSchweiz in der Nähe und auf ähnlicher Höhe.';
    const now = toLocal(new Date()), h = forecast?.hours.find(x => x.day === now.day && x.hour === Math.floor(now.minute / 60));
    $('weatherShort').textContent = h ? `${describe(h.code, h.isDay)[1]}, ${round(h.temp)} °C (Prognose)` : '';
    return;
  }
  const bits = [`${m.temp.toFixed(1).replace('-', '−')} °C`];
  if (m.wind !== null && m.gust !== null) bits.push(windText(m));
  if (m.humidity !== null) bits.push(`Feuchte ${round(m.humidity)} %`);
  if (m.rain > 0) bits.push(`${m.rain.toFixed(1)} mm in 10 Minuten`);
  const time = clock(toLocal(m.time).minute);
  $('weatherShort').textContent = `${m.name} ${bits[0]}`;
  $('measured').replaceChildren(Object.assign(document.createElement('strong'), { textContent: `Gemessen ${time}: ` }),
    `${bits.join(' · ')} (Station ${m.name}, ${round(m.height)} m, ${(m.distance / 1000).toFixed(1)} km entfernt)`);
}

function showClouds(on, day, minute) {
  const clouds = on && day && cloudData && $('clouds').checked ? cloudsAt(cloudData, day, minute) : null;
  const h = clouds && forecast?.hours.find(x => x.day === day && x.hour === Math.floor(minute / 60));
  // Sicht im Niederschlag: Schnee trübt viel stärker als Regen
  const snow = h?.snow > 0, rate = h?.rain ?? 0;
  pano.setClouds(clouds, {
    rainHaze: rate >= 0.1 ? (snow ? 0.002 * rate ** 0.7 : 0.0003 * rate ** 0.6) : 0,
    groundFog: h && (h.code === 45 || h.code === 48) ? 0.008 : 0,
  });
  const lowest = pano.lowestGround;
  $('clouds').disabled = !on;
  $('cloudInfo').textContent = clouds && lowest !== null ? describeClouds(clouds, pano.altitude, lowest) : '';
}
$('clouds').addEventListener('change', updateSun);

function pressButton(parts, pressed, label, onclick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('aria-pressed', pressed);
  b.setAttribute('aria-label', label);
  b.title = label;
  b.append(...parts.map(([cls, text]) => Object.assign(document.createElement(cls === 'icon' ? 'span' : 'div'), { className: cls, textContent: text })));
  b.onclick = onclick;
  return b;
}

function showForecast() {
  if (!forecast) return;
  const day = $('day').value, hour = Math.floor((playing?.minute ?? +$('time').value) / 60);
  const weekday = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('de-CH', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
  $('days').replaceChildren(...forecast.days.map(d => {
    const [icon, text] = describe(d.code);
    return pressButton([['', weekday(d.day)], ['icon', icon], ['', `${round(d.max)}°`], ['low', `${round(d.min)}°`], ['wet', amount(d) || '\u00a0']],
      d.day === day, `${weekday(d.day)}: ${text}, ${round(d.min)} bis ${round(d.max)} °C, Böen bis ${round(d.gust)} km/h`,
      () => { $('day').value = d.day; timeChanged(); });
  }));
  const hours = forecast.hours.filter(h => h.day === day);
  $('hours').replaceChildren(...hours.map(h => {
    const [icon, text] = describe(h.code, h.isDay);
    return pressButton([['', `${h.hour} Uhr`], ['icon', icon], ['', `${round(h.temp)}°`], ['low', `${round(h.gust)} km/h`], ['wet', amount(h) || '\u00a0']],
      h.hour === hour, `${h.hour} Uhr: ${text}, ${round(h.temp)} °C, ${windText(h)}`,
      () => { $('time').value = h.hour * 60; timeChanged(); });
  }));
  const active = $('hours').querySelector('[aria-pressed=true]');
  if (active) $('hours').scrollLeft = active.offsetLeft - $('hours').offsetLeft - ($('hours').clientWidth - active.offsetWidth) / 2;
  const h = hours.find(x => x.hour === hour);
  if (!h) { $('selected').textContent = 'Für dieses Datum gibt es keine Prognose, sie reicht 7 Tage weit.'; return; }
  const [icon, text] = describe(h.code, h.isDay);
  const bits = [`${icon} ${text}, ${round(h.temp)} °C`, windText(h)];
  if (h.chance !== null) bits.push(`Niederschlag ${round(h.chance)} %`);
  if (h.zero !== null) bits.push(`Nullgradgrenze ${Math.max(0, Math.round(h.zero / 50) * 50)} m`);
  $('selected').replaceChildren(Object.assign(document.createElement('strong'), { textContent: `Prognose ${weekday(day)}, ${hour} Uhr: ` }), bits.join(' · '));
}

setInterval(() => { if (current && forecast && !recording && !document.hidden) updateWeather(); }, 10 * 60e3);
new ResizeObserver(() => map.invalidateSize()).observe($('map'));


map.on('click', e => {
  const { lat, lng } = e.latlng.wrap();
  const metersPerPixel = 156543 * Math.cos(lat * Math.PI / 180) / 2 ** map.getZoom();
  offerRoutes({ lat, lng }, () => goTo({ lat, lon: lng }, { snapRadius: $('snap').checked ? Math.min(3000, 18 * metersPerPixel) : 0 }));
});

// --- Suche ---
let searchTimer, searchId = 0;

async function search() {
  const text = $('q').value.trim(), id = ++searchId, box = $('results');
  if (text.length < 2) { showResults(false); return; }
  const hits = findPeaks(text).map(p => ({ ...p, label: `${p.name}, ${p.ele} m`, snap: 5 }));
  try {
    const url = `${API}/api/SearchServer?type=locations&origins=gazetteer,gg25,zipcode&sr=4326&limit=20&lang=de&searchText=${encodeURIComponent(text)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    const places = (await res.json()).results.map(({ attrs }) => {
      const doc = new DOMParser().parseFromString(attrs.label, 'text/html').body;
      const label = doc.textContent;
      return { lat: attrs.lat, lon: attrs.lon, label, name: doc.querySelector('b')?.textContent ?? label };
    });
    // Exakte Namen zuerst (ohne Flurnamen, die gleich heissen wie Berge), sonst Reihenfolge von swisstopo
    const exact = p => !p.label.startsWith('Flurname') && p.name.replace(/ \(.*\)$/, '').toLowerCase() === text.toLowerCase();
    hits.push(...places.filter(exact), ...places.filter(p => !exact(p)));
  } catch (err) {
    console.error(err);
  }
  const items = hits.slice(0, 8).map(hit => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = hit.label;
    button.onclick = () => {
      showResults(false);
      $('q').value = hit.name;
      map.setView([hit.lat, hit.lon], 13);
      goTo({ lat: hit.lat, lon: hit.lon, name: hit.name }, { snapRadius: hit.snap ?? ($('snap').checked ? 200 : 0) });
    };
    return button;
  });
  if (id !== searchId) return;
  if (!items.length) {
    const p = document.createElement('p');
    p.textContent = 'Nichts gefunden.';
    items.push(p);
  }
  box.replaceChildren(...items.map(el => { const li = document.createElement('li'); li.append(el); return li; }));
  showResults(true);
}
$('q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 250); });
$('search').addEventListener('submit', async e => {
  e.preventDefault();
  clearTimeout(searchTimer);
  await search();
  if (!$('results').hidden) $('results').querySelector('button')?.click();
});
$('search').addEventListener('keydown', e => { if (e.key === 'Escape') showResults(false); });

// --- Bedienelemente ---
// Schalter bleiben auf diesem Gerät gespeichert. Datum, Uhrzeit und Höhe über Boden beginnen immer neu.
for (const id of ['names', 'photo', 'clouds', 'sun', 'snap', ...TOURS.map(t => t.id)]) {
  const saved = localStorage.getItem(id);
  if (saved !== null) $(id).checked = saved === 'true';
  $(id).addEventListener('change', e => localStorage.setItem(id, e.target.checked));
}
pano.setShowNames($('names').checked);
const tourMapLayers = createTourMapLayers(map, spot => goTo(spot));
function showTourOnMap(id) {
  if ($(id).checked && (!pano.drone?.route || shownInFlight(id))) tourMapLayers[id].addTo(map); else tourMapLayers[id].remove();
}
for (const { id } of TOURS) {
  const show = () => {
    pano.setTour(id, $(id).checked);
    showTourOnMap(id);
  };
  $(id).addEventListener('change', show);
  show();
}
$('tourButton').addEventListener('click', () => {
  const on = $('viewPane').classList.toggle('tours');
  $('tourButton').setAttribute('aria-expanded', on);
  if (on && $('viewPane').classList.contains('folded')) fold(false);
});
$('quality').value = localStorage.getItem('quality') ?? 'auto';
if ($('quality').value !== 'auto') pano.setQuality($('quality').value);
$('quality').addEventListener('change', e => {
  localStorage.setItem('quality', e.target.value);
  pano.setQuality(e.target.value);
});
$('names').addEventListener('change', e => pano.setShowNames(e.target.checked));
$('photo').addEventListener('change', updateSun);
function showFlightHeight(m) {
  const text = `${Math.round(m / 10) * 10} m`;
  if ($('flightHeightOut').textContent === text) return;
  $('flightHeightOut').textContent = text;
  if (Math.abs($('flightHeight').value - m) > 6) $('flightHeight').value = m;
}
pano.flightHeight = Math.max(50, Math.min(1000, +localStorage.getItem('flightHeight') || 200));
showFlightHeight(pano.flightHeight);
$('flightHeight').addEventListener('input', e => {
  pano.flightHeight = +e.target.value;
  showFlightHeight(pano.flightHeight);
  if (pano.drone?.route) pano.drone.rise(pano.flightHeight);
});
const TEMPOS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3];
function setTempo(step) {
  const text = `${['¼', '½', '¾', '1', '1,5', '2', '3'][step]}×`;
  $('tempo').value = step;
  $('tempoOut').textContent = text;
  $('tempo').setAttribute('aria-valuetext', text);
  pano.tempo = TEMPOS[step];
  if (pano.drone?.route) pano.drone.tempo = pano.tempo;
}
setTempo((TEMPOS.indexOf(+localStorage.getItem('tempo')) + 1 || 4) - 1);
$('tempo').addEventListener('input', e => setTempo(+e.target.value));
$('tempo').addEventListener('change', () => localStorage.setItem('tempo', pano.tempo));
$('adjust').addEventListener('click', e => {
  const button = e.currentTarget;
  button.setAttribute('aria-expanded', button.getAttribute('aria-expanded') !== 'true');
});
$('pause').addEventListener('click', () => {
  if (!pano.drone?.route) return;
  pano.drone.paused = !pano.drone.paused;
  $('pause').textContent = pano.drone.paused ? 'Weiter' : 'Pause';
});
$('flightHeight').addEventListener('change', e => localStorage.setItem('flightHeight', e.target.value));
$('eye').addEventListener('input', e => { $('eyeOut').textContent = `${e.target.value} m`; pano.setEye(+e.target.value); });
$('eye').addEventListener('change', () => {
  if (current) Promise.all([updateLabels(), updateHorizon()]).catch(console.error);
});
$('drone').addEventListener('click', async () => {
  if (pano.drone) { pano.drone.land(); return; }
  if (!current || $('drone').disabled) return;
  $('drone').disabled = true;
  try {
    await pano.startDrone();
  } catch (err) {
    console.error(err);
    $('status').textContent = 'Der Drohnenflug braucht Höhendaten, die nicht geladen werden konnten. Bitte erneut versuchen.';
  }
  $('drone').disabled = false;
});
pano.onDrone = flying => {
  $('drone').textContent = flying ? 'Landen' : 'Drohnenflug';
  $('eye').disabled = $('turnRoute').disabled = $('noRoute').disabled = flying;
  $('routeBar').classList.toggle('flying', flying);
  if (flying) closeGarmin();
  $('fly').textContent = flying ? 'Landen' : '▶ Abfliegen';
  $('tabDrone').lastChild.textContent = flying ? 'Landen' : 'Drohne';
  if (!flying) showFlightHeight(pano.flightHeight);
  const along = Boolean(flying && pano.drone?.route);
  $('tempoBar').hidden = !along;
  $('info').classList.toggle('flying', along);
  $('adjust').setAttribute('aria-expanded', false);
  $('pause').textContent = 'Pause';
  for (const { id } of TOURS) showTourOnMap(id);
  trailDrawn = 0;
  if (along) doneLine.addTo(map);
  else {
    doneLine.remove();
    if (pano.route) routeLine.eachLayer(line => line.setLatLngs(pano.route.line));
  }
  if (flying) droneDot.addTo(map).bringToFront();
  else droneDot.remove();
};

// --- Video ---
let recording = null; // AbortController, solange ein Video entsteht
/** Meldung, die von selbst wieder verschwindet. */
function note(message) {
  $('status').textContent = message;
  if (message) setTimeout(() => { if ($('status').textContent === message) $('status').textContent = ''; }, 8000);
}

// --- GPX ---
async function openGpx(file) {
  if (!file) return;
  if ($('viewPane').classList.contains('recording')) return;
  const id = ++searchId;
  showResults(false);
  $('status').textContent = 'GPX-Tour wird geladen …';
  try {
    const routes = await readGpx(file);
    if (id !== searchId) return;
    $('status').textContent = '';
    if ($('viewPane').dataset.sheet) showSheet('');
    document.body.classList.remove('wide');
    if (routes.length === 1) { showRoute(routes[0]); return; }
    $('results').replaceChildren(...routes.map(r => row(r.name, `${r.info} · ${(r.length / 1000).toFixed(1)} km`, () => { showResults(false); showRoute(r); })));
    showResults(true);
  } catch (err) {
    console.error(err);
    if (id === searchId) note(err.message);
  }
}
// Handys kennen den Dateityp oft nicht und würden GPX-Dateien sonst ausgrauen
if (!matchMedia('(pointer: coarse)').matches) $('gpxFile').accept = '.gpx,application/gpx+xml';
$('loadGpx').addEventListener('click', () => $('gpxFile').click());
$('gpxFile').addEventListener('change', e => {
  openGpx(e.target.files[0]);
  e.target.value = ''; // dieselbe Datei soll sich nochmals wählen lassen
});
const hasFile = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragover', e => { if (hasFile(e)) { e.preventDefault(); document.body.classList.add('dropping'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', e => {
  if (!hasFile(e)) return;
  e.preventDefault();
  document.body.classList.remove('dropping');
  openGpx(e.dataTransfer.files[0]);
});
/** Name nur aus einfachen Zeichen: Das Handy legt die Datei zum Teilen unter diesem Namen ab. */
const plainName = name => name.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').normalize('NFD').replace(/[^\w. -]/g, '').trim() || 'Route';
/** Die gewählte Route als GPX-Datei; plain: mit einfachem Namen. */
async function routeFile(route, plain) {
  const name = route.kind === 'path' ? routeEntry(route).name : route.name;
  const text = await writeGpx({ ...route, name });
  const title = name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 80);
  return new File([text], `${plain ? plainName(title) : title}.gpx`, { type: 'application/gpx+xml' });
}
$('saveGpx').addEventListener('click', async () => {
  const { route } = pano;
  if (!route) return;
  $('saveGpx').disabled = true;
  try {
    const file = await routeFile(route);
    save(file, file.name);
    note('GPX-Datei gespeichert, siehe Downloads.');
  } catch (err) {
    console.error(err);
    note('Die GPX-Datei konnte nicht gespeichert werden.');
  }
  $('saveGpx').disabled = false;
});

// --- Garmin: Eine Webseite darf nicht selbst mit der Uhr sprechen, der Weg führt über Garmin Connect ---
const onPhone = matchMedia('(pointer: coarse)').matches;
const onApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); // iPads geben sich als Mac aus
const usbHint = onPhone ? '' : 'Mit USB-Kabel geht es bei vielen Uhren auch ohne Konto: Datei in den Ordner GARMIN\\NewFiles der Uhr kopieren.';
let garminFile = null;
function garminSteps(share) {
  $('garminShareStep').hidden = $('garminAppStep').hidden = !share;
  $('garminSaveStep').hidden = $('garminWebStep').hidden = share;
  $('garminSaveText').textContent = onApple
    ? 'Datei speichern. Dann in der App «Dateien» unter «Downloads» die Datei gedrückt halten, «Teilen» und «Connect» wählen. Erscheint «Connect» dort, entfällt Schritt 2.'
    : onPhone ? 'Datei speichern. Öffnest du sie danach aus den Downloads mit «Connect», entfällt Schritt 2.' : 'Datei speichern.';
}
function closeGarmin() {
  $('garmin').hidden = true;
  garminFile = null;
}
$('toGarmin').addEventListener('click', async () => {
  const { route } = pano;
  if (!route) return;
  closeGarmin();
  garminSteps(onPhone && Boolean(navigator.canShare?.({ files: [new File(['x'], 'x.gpx', { type: 'application/gpx+xml' })] })));
  $('garminShare').disabled = $('garminSave').disabled = true;
  $('garminNote').textContent = 'Datei wird vorbereitet …';
  $('garminVersion').textContent = `SwissPeak, Fassung vom ${new Date(document.lastModified).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' })}`;
  $('garmin').hidden = false;
  $('garmin').focus({ preventScroll: true });
  try {
    // Die Datei entsteht vor dem Teilen: Das ist nur unmittelbar nach dem Antippen erlaubt
    const file = await routeFile(route, true);
    if ($('garmin').hidden || pano.route !== route) return;
    garminFile = file;
    $('garminShare').disabled = $('garminSave').disabled = false;
    $('garminNote').textContent = usbHint;
  } catch (err) {
    console.error(err);
    $('garminNote').textContent = 'Die Route konnte nicht vorbereitet werden.';
  }
});
$('garminClose').addEventListener('click', closeGarmin);
addEventListener('keydown', e => { if (e.key === 'Escape') closeGarmin(); });
$('garminSave').addEventListener('click', () => {
  save(garminFile, garminFile.name);
  $('garminNote').textContent = `Gespeichert als «${garminFile.name}», siehe Downloads. ${usbHint}`;
});
$('garminShare').addEventListener('click', async () => {
  const start = performance.now();
  try {
    await navigator.share({ files: [garminFile] });
  } catch (err) {
    // Safari meldet auch dann «abgebrochen», wenn die Auswahl gar nie erschienen ist
    if (err.name === 'AbortError' && performance.now() - start > 1000) return;
    console.error(err);
    garminSteps(false);
    $('garminNote').textContent = `Das Teilen hat nicht geklappt (${err.name}). Mit Speichern geht es auch.`;
  }
});
$('garminOther').addEventListener('click', () => garminSteps(false));

const videoTab = document.querySelector('#tabs [data-sheet=video]');
$('video').hidden = videoTab.hidden = !canRecord;

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60e3);
}

function lockForVideo(on) {
  $('viewPane').classList.toggle('recording', on);
  $('mapPane').inert = $('weather').inert = $('overlay').inert = on; // ein neuer Standort würde das Video zerstören
  $('video').textContent = on ? 'Abbrechen' : 'Video';
}

const ready = () => current && !$('status').textContent.endsWith('…'); // sonst lädt der Standort noch

/** Statt der Knöpfe die Formatwahl zeigen oder wieder zurück. */
function chooseFormat(on) {
  $('actions').hidden = on;
  $('formats').hidden = !on;
  if (small.matches) showSheet(on ? 'video' : '');
  if (on) $('formats').querySelector(`[data-format=${localStorage.getItem('videoFormat') === 'tall' ? 'tall' : 'wide'}]`).focus();
  else $('video').focus();
}

// Lädt der Standort noch, wird der Wunsch gemerkt; ein zweites Antippen nimmt ihn zurück
let videoWanted = false;
function wantVideo(on) {
  videoWanted = on;
  $('video').textContent = videoTab.lastChild.textContent = on ? 'Video wartet' : 'Video';
}
new MutationObserver(() => {
  if (videoWanted && ready()) { wantVideo(false); chooseFormat(true); }
}).observe($('status'), { childList: true });

$('video').addEventListener('click', () => {
  if (recording) recording.abort();
  else if (ready()) chooseFormat(true);
  else wantVideo(!videoWanted);
});
$('noVideo').addEventListener('click', () => chooseFormat(false));
$('formats').addEventListener('keydown', e => { if (e.key === 'Escape') chooseFormat(false); });
for (const button of $('formats').querySelectorAll('[data-format]')) {
  button.addEventListener('click', () => {
    if (!ready()) return;
    localStorage.setItem('videoFormat', button.dataset.format);
    chooseFormat(false);
    makeVideo(button.dataset.format);
  });
}

async function makeVideo(format) {
  recording = new AbortController();
  if (playing) timeChanged();
  // Geht der Bildschirm aus, steht die Aufnahme still
  const awake = await navigator.wakeLock?.request('screen').catch(() => null);
  lockForVideo(true);
  $('status').textContent = 'Video wird vorbereitet …';
  const place = (pano.route && (pano.route.short || pano.route.name)) ?? current.name ?? 'Gewählter Punkt', [year, month, date] = $('day').value.split('-').map(Number);
  const started = performance.now();
  let message = '';
  try {
    const { blob, extension } = await recordOrbit(pano, {
      format,
      title: place,
      subtitle: `${pano.route ? $('routeText').textContent : `${Math.round(pano.ground)} m ü. M.`}${pano.sun ? ` · Licht vom ${date}.${month}.${year}, ${$('timeOut').textContent} Uhr` : ''}`,
      credits: $('credits').querySelector(':scope > span').textContent.trim() + (pano.cloudStage.stage.enabled ? ' · Wolken: nach Open-Meteo' : ''),
      signal: recording.signal,
      onProgress: done => {
        const left = (performance.now() - started) / done * (1 - done) / 1000;
        $('status').textContent = `Video: ${Math.floor(done * 100)} %`
          + (done > 0.03 ? ` · noch ${left > 90 ? `${Math.round(left / 60)} Minuten` : `${Math.ceil(left / 10) * 10} Sekunden`}` : '');
      },
    });
    save(blob, `SwissPeak ${place.replace(/[\\/:*?"<>|]/g, '-')}${format === 'tall' ? ' Hochformat' : ''}.${extension}`);
    message = `Video gespeichert (${Math.round(blob.size / 1e6)} MB), siehe Downloads.`;
  } catch (err) {
    if (err.name !== 'AbortError') {
      console.error(err);
      message = 'Das Video konnte nicht erstellt werden. Bitte erneut versuchen.';
    }
  }
  recording = null;
  awake?.release();
  lockForVideo(false);
  note(message);
}
addEventListener('beforeunload', e => { if (recording) e.preventDefault(); });

// --- Platz fürs Bild ---
const small = matchMedia('(max-width: 760px), (max-height: 500px)');

function fold(folded) {
  $('viewPane').classList.toggle('folded', folded);
  $('fold').textContent = folded ? 'Mehr' : 'Weniger';
  $('fold').setAttribute('aria-expanded', !folded);
}
// Am Handy zeigt die Leiste je Thema ein Blatt: 'sun', 'tours', 'video', 'view' oder '' für keines
function showSheet(name) {
  if (name !== 'video' && !$('formats').hidden) {
    $('formats').hidden = true;
    $('actions').hidden = false;
  }
  $('viewPane').dataset.sheet = name;
  for (const tab of document.querySelectorAll('#tabs [data-sheet]')) tab.setAttribute('aria-expanded', tab.dataset.sheet === name);
}
const widen = wide => document.body.classList.toggle('wide', wide);
function fitScreen() {
  widen(false);
  showSheet('');
  fold(small.matches);
  // Am Handy ist auf der Karte kein Platz dafür
  if (small.matches) $('viewControls').insertBefore($('snapBox'), $('eye').parentElement);
  else $('mapPane').append($('snapBox'));
  if (small.matches) $('weatherBox').open = false;
}
fitScreen();
small.addEventListener('change', fitScreen);
$('fold').addEventListener('click', () => fold(!$('viewPane').classList.contains('folded')));
$('tabs').addEventListener('click', e => {
  const tab = e.target.closest('button'), name = tab?.dataset.sheet;
  if (!tab) return;
  if ($('viewPane').dataset.sheet === name) showSheet('');
  else if (name === 'video') $('video').click();
  else showSheet(name ?? '');
  if (tab === $('tabDrone')) $('drone').click();
});
// Am Handy: Antippen des Panoramas schliesst das Blatt, sonst blendet es Karte und Bedienung aus und wieder ein
let tap = null;
$('overlay').addEventListener('pointerdown', e => { tap = e.isPrimary ? { x: e.clientX, y: e.clientY, time: e.timeStamp } : null; });
$('overlay').addEventListener('pointerup', e => {
  if (!tap || !small.matches || Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10 || e.timeStamp - tap.time > 350) return;
  if ($('viewPane').dataset.sheet) { showSheet(''); return; }
  const wide = !document.body.classList.contains('wide');
  widen(wide);
  if (wide && !$('status').textContent) {
    const hint = 'Antippen holt die Bedienung zurück';
    $('status').textContent = hint;
    setTimeout(() => { if ($('status').textContent === hint) $('status').textContent = ''; }, 2500);
  }
});
$('full').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else $('viewPane').requestFullscreen();
});

// --- Start ---
try {
  await Promise.all([pano.init(), loadPeaks()]);
  const h = location.hash.slice(1).split(',').map(Number);
  const start = h.length === 3 && h.every(Number.isFinite) && Math.abs(h[0]) <= 85 && Math.abs(h[1]) <= 180
    ? { lat: h[0], lon: h[1], heading: h[2] } : START;
  pano.view.heading = start.heading;
  setNow();
  // Nachts wäre beim Öffnen alles dunkel: dann mit dem Mittag beginnen
  if (sunPosition(start, fromLocal($('day').value, +$('time').value)).altitude < 0) $('time').value = 720;
  map.setView([start.lat, start.lon], 11);
  const favourite = favourites()[favouriteAt(start)];
  if (favourite) openFavourite({ ...favourite, heading: start.heading });
  else goTo({ lat: start.lat, lon: start.lon }, { snapRadius: 200 });
} catch (err) {
  console.error(err);
  $('status').textContent = 'Start fehlgeschlagen. Internetverbindung prüfen und Seite neu laden.';
}
