// Einzelne Routen: auf der Karte finden, laden und zu einer durchgehenden Linie zusammensetzen.
import { loadArea } from './dem.js';
import { distance } from './peaks.js';
import { climbingWaysNear, TOURS } from './tours.js';

const API = 'https://api3.geo.admin.ch/rest/services/all/MapServer';
const PATHS = 'ch.swisstopo.swisstlm3d-wanderwege', HIKES = 'ch.astra.wanderland';
const GAP = 400; // m; weiter entfernte Teilstücke sind Varianten und fallen weg
const swiss = 'ASTRA/SchweizMobil';

async function json(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Routen: ${res.status}`);
  return res.json();
}

const kinds = { ski: 'Skitour', snow: 'Schneeschuhroute', bike: 'Mountainbike', climb: 'Klettern' };
/** Beschreibt einen Treffer: { kind, name, info, credit, link }. */
function describe(layer, p) {
  const tour = TOURS.find(t => t.layer === layer), info = [];
  if (layer === PATHS) return { kind: 'path', name: 'Wegabschnitt', info: '', credit: 'swisstopo' };
  if (p.chmobil_title) {
    return { kind: tour?.id ?? 'hike', name: p.chmobil_title, info: `${layer === HIKES ? 'Wanderroute' : 'Mountainbike'} ${p.chmobil_route_number ?? ''}`.trim(), credit: swiss };
  }
  if (p.difficulty_de) info.push(`Schwierigkeit ${p.difficulty_de}`);
  if (p.ascent_time_label) info.push(`Aufstieg ${p.ascent_time_label}`);
  const known = p.target_name || p.difficulty_de;
  return {
    kind: tour.id, credit: tour.credit,
    name: known ? [p.target_name, p.name_de].filter(Boolean).join(': ') : `${kinds[tour.id]} ohne Namen`,
    short: p.target_name, // für den Titel im Video
    info: [kinds[tour.id], ...info].join(' · '),
    link: p.url_sac_de?.startsWith('https://www.sac-cas.ch/') ? p.url_sac_de : null,
  };
}

/** Routen der eingeschalteten Ebenen (ids aus tours.js) nahe beim angetippten Punkt. */
export async function findRoutes(map, latlng, ids) {
  const pixels = matchMedia('(pointer: coarse)').matches ? 16 : 9;
  const layers = TOURS.filter(t => ids.includes(t.id) && t.layer && t.id !== 'slope').map(t => t.layer);
  if (layers.includes(PATHS)) layers.unshift(HIKES);
  const hits = ids.includes('climb') ? await climbingWaysNear(map, latlng, pixels) : [];
  if (layers.length) {
    const b = map.getBounds(), size = map.getSize();
    const { results } = await json(`${API}/identify?${new URLSearchParams({
      geometry: `${latlng.lng},${latlng.lat}`, geometryType: 'esriGeometryPoint', layers: `all:${layers.join(',')}`,
      mapExtent: b.toBBoxString(), imageDisplay: `${size.x},${size.y},96`, tolerance: pixels,
      sr: 4326, geometryFormat: 'geojson', returnGeometry: false, lang: 'de',
    })}`);
    for (const r of results) hits.push({ id: r.id ?? r.featureId, layer: r.layerBodId, ...describe(r.layerBodId, r.properties ?? r.attributes ?? {}) });
  }
  // Wegabschnitte haben keinen Namen: Länge und Richtung unterscheiden sie
  await Promise.all(hits.filter(h => h.kind === 'path').map(async hit => {
    const { line, length } = await loadRoute(hit), at = [latlng.lat, latlng.lng];
    const end = gap(at, line[0]) > gap(at, line.at(-1)) ? line[0] : line.at(-1);
    const angle = Math.atan2((end[1] - at[1]) * Math.cos(at[0] * Math.PI / 180), end[0] - at[0]) * 180 / Math.PI;
    const side = ['Norden', 'Nordosten', 'Osten', 'Südosten', 'Süden', 'Südwesten', 'Westen', 'Nordwesten'][Math.round((angle + 360) / 45) % 8];
    Object.assign(hit, { parts: [line], info: `${length < 950 ? `${Math.round(length / 10) * 10} m` : `${(length / 1000).toFixed(1)} km`} Richtung ${side}, bis zur Verzweigung` });
  }));
  // Benannte Routen zuerst, einzelne Wegabschnitte zuletzt
  return hits.sort((a, b) => (a.kind === 'path') - (b.kind === 'path'));
}

const point = ([lat, lon]) => ({ lat, lon });
const gap = (a, b) => distance(point(a), point(b));

/** Hängt Teilstücke [[lat, lon], ...] an den passenden Enden zusammen, vom längsten aus. */
export function chain(parts) {
  const rest = parts.filter(p => p.length > 1).sort((a, b) => b.length - a.length);
  let line = rest.shift();
  while (rest.length) {
    let best = null;
    rest.forEach((p, i) => {
      for (const [d, atEnd, flip] of [
        [gap(line.at(-1), p[0]), true, false], [gap(line.at(-1), p.at(-1)), true, true],
        [gap(line[0], p.at(-1)), false, false], [gap(line[0], p[0]), false, true],
      ]) if (!best || d < best.d) best = { d, i, atEnd, flip };
    });
    if (best.d > GAP) break;
    let [part] = rest.splice(best.i, 1);
    if (best.flip) part = [...part].reverse();
    line = best.atEnd ? [...line, ...part] : [...part, ...line];
  }
  return line;
}

export function lengthOf(line) {
  let sum = 0;
  for (let i = 1; i < line.length; i++) sum += gap(line[i - 1], line[i]);
  return sum;
}

/** Lädt den Verlauf zu einem Treffer aus findRoutes. */
export async function loadRoute(hit) {
  let parts = hit.parts;
  if (!parts) {
    const { feature } = await json(`${API}/${hit.layer}/${encodeURIComponent(hit.id)}?geometryFormat=geojson&sr=4326&lang=de`);
    const g = feature.geometry;
    parts = (g.type === 'LineString' ? [g.coordinates] : g.coordinates).map(p => p.map(([lon, lat]) => [lat, lon]));
  }
  let line = chain(parts);
  if (!line) throw new Error('Route ohne Verlauf');
  if (hit.kind === 'ski' || hit.kind === 'climb') { // die Daten sagen nicht, wo die Tour beginnt: Aufstiege unten, Abfahrten oben
    // «Abfahrt …» und «… nach X» ohne «Von …» führen ins Tal
    const downhill = /abfahrt/i.test(hit.name) || (/ nach /.test(hit.name) && !/(^|: )(von|vom|ab) /i.test(hit.name));
    const height = async ([lat, lon]) => (await loadArea(lon, lat, lon, lat, 12))(lat, lon) ?? 0;
    const [a, b] = await Promise.all([height(line[0]), height(line.at(-1))]);
    if (Math.abs(a - b) > 50 && (a > b) !== downhill) line = [...line].reverse();
  }
  return { ...hit, info: hit.kind === 'path' ? '' : hit.info, ids: [hit.id], line, length: lengthOf(line) };
}

/** Verlängert eine Route um eine zweite, die an einem ihrer Enden anschliesst; null, wenn keine Enden zusammenpassen. */
export function extended(route, next) {
  const { line } = route, add = next.line, back = [...add].reverse();
  const [best] = [
    { d: gap(line.at(-1), add[0]), line: [...line, ...add] }, { d: gap(line.at(-1), back[0]), line: [...line, ...back] },
    { d: gap(line[0], add.at(-1)), line: [...add, ...line] }, { d: gap(line[0], back.at(-1)), line: [...back, ...line] },
  ].sort((a, b) => a.d - b.d);
  if (best.d > 60) return null;
  return { key: undefined, ids: [...route.ids, ...next.ids], kind: 'path', name: 'Eigene Route', info: '', credit: route.credit === next.credit ? route.credit : `${route.credit}, ${next.credit}`, line: best.line, length: lengthOf(best.line) };
}

/** Kennung samt Richtung; gemerkte Routen behalten ihre, obwohl die Linie vereinfacht ist. */
export const routeKey = ({ key, line, length }) => key ?? [line[0], line.at(-1), Math.round(length)].join('|');

/** Platzsparende Form zum Speichern: Punkte, die weniger als rund 3 m ausmachen, fallen weg. */
export function packRoute(route) {
  const { kind, name, short, info, credit, link, ids, line, length } = route, squeeze = Math.cos(line[0][0] * Math.PI / 180);
  const points = window.L.LineUtil.simplify(line.map(([lat, lon]) => ({ x: lon * squeeze, y: lat, lat, lon })), 0.00003);
  return { key: routeKey(route), kind, name, short, info, credit, link, ids, length: Math.round(length), line: points.map(p => [+p.lat.toFixed(5), +p.lon.toFixed(5)]) };
}

export function reversed(route) {
  const [from, to, length] = routeKey(route).split('|');
  return { ...route, key: [to, from, length].join('|'), line: [...route.line].reverse() };
}

/** Himmelsrichtung vom Anfang der Route zu einem Punkt einige hundert Meter weiter. */
export function startHeading({ line }) {
  const from = line[0], to = line.find(p => gap(from, p) > 300) ?? line.at(-1);
  return (Math.atan2((to[1] - from[1]) * Math.cos(from[0] * Math.PI / 180), to[0] - from[0]) * 180 / Math.PI + 360) % 360;
}
