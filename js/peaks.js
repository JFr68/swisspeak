// Gipfel und Sichtbarkeitsberechnung (Sichtlinie über das Höhenmodell).
import { loadArea } from './dem.js';

const R = 6371000;
const RAD = Math.PI / 180;
export const MAX_DISTANCE = 150000;
// Nahbereich fein, Ferne grob: [bis Distanz in m, Kachel-Zoomstufe]
const RINGS = [[8000, 12], [35000, 11], [MAX_DISTANCE, 9]];

let peaks = [];

export async function loadPeaks() {
  const res = await fetch('data/peaks.json');
  if (!res.ok) throw new Error('Gipfeldaten nicht gefunden');
  peaks = (await res.json()).map(([lat, lon, ele, name]) => ({ lat, lon, ele, name }));
}

export function distance(a, b) {
  const s = Math.sin((b.lat - a.lat) * RAD / 2) ** 2
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((b.lon - a.lon) * RAD / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Gipfel, deren Name mit dem Text beginnt; exakte Treffer zuerst, dann nach Höhe. */
export function findPeaks(text, max = 4) {
  const t = text.toLowerCase();
  const hits = peaks.filter(p => p.name.toLowerCase().startsWith(t));
  const exact = p => p.name.toLowerCase() === t;
  return [...hits.filter(exact), ...hits.filter(p => !exact(p))].slice(0, max);
}

/** Gipfel höchstens radius Meter neben einer Linie [[lat, lon], ...], nach Höhe; distance ist der Abstand zu ihr. */
export function peaksAlong(line, radius) {
  const points = [];
  for (const [lat, lon] of line) {
    const p = { lat, lon };
    if (!points.length || distance(points.at(-1), p) > 1000) points.push(p);
  }
  const lats = points.map(p => p.lat), lons = points.map(p => p.lon), dLat = radius / R / RAD, dLon = dLat * 1.6;
  const [south, north, west, east] = [Math.min(...lats) - dLat, Math.max(...lats) + dLat, Math.min(...lons) - dLon, Math.max(...lons) + dLon];
  return peaks.filter(p => p.lat > south && p.lat < north && p.lon > west && p.lon < east)
    .map(p => ({ ...p, distance: Math.min(...points.map(q => distance(p, q))) }))
    .filter(p => p.distance < radius);
}

/** Höchster bekannter Gipfel im Umkreis. */
export function peakNear(pos, radius) {
  return peaks.find(p => Math.abs(p.lat - pos.lat) < 0.1 && distance(pos, p) <= radius);
}

// Höhenwinkel (Tangens) mit Erdkrümmung, ohne Refraktion wie im 3D-Bild
const slope = (h, h0, d) => (h - h0) / d - d / (2 * R);

/** Grobe Vorauswahl; die genaue Prüfung am gezeichneten Gelände macht das Panorama. */
export async function visiblePeaks(from, eyeAltitude) {
  const rings = await Promise.all(RINGS.map(async ([max, z]) => {
    const dLat = max / R / RAD, dLon = dLat / Math.cos(from.lat * RAD);
    return { max, height: await loadArea(from.lon - dLon, from.lat - dLat, from.lon + dLon, from.lat + dLat, z) };
  }));
  const out = [];
  let pause = performance.now() + 12;
  for (const p of peaks) {
    if (performance.now() > pause) { // Ansicht bedienbar halten
      await new Promise(r => setTimeout(r));
      pause = performance.now() + 12;
    }
    if (Math.abs(p.lat - from.lat) > 1.4) continue;
    const d = distance(from, p);
    if (d < 250 || d > MAX_DISTANCE) continue;
    const target = slope(p.ele + 10, eyeAltitude, d);
    const end = d - Math.max(200, d * 0.012); // Gipfelhang selbst nicht mitzählen
    let hidden = false;
    for (let s = 120; s < end; s += Math.max(50, s * 0.008)) {
      const t = s / d;
      const ring = rings.find(r => s <= r.max);
      const h = ring.height(from.lat + (p.lat - from.lat) * t, from.lon + (p.lon - from.lon) * t);
      if (h !== undefined && slope(h, eyeAltitude, s) > target) { hidden = true; break; }
    }
    if (!hidden) out.push({ ...p, distance: d, score: p.ele - d * 0.025 });
  }
  return out.sort((a, b) => b.score - a.score);
}
