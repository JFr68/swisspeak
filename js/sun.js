// Sonnenstand, Tagesbahn und Sonnenzeiten hinter dem Berghorizont.
import { loadArea } from './dem.js';

const Cesium = window.Cesium;
const R = 6371000;
const RAD = Math.PI / 180;
const ZONE = 'Europe/Zurich';
const STEP = 5; // Minuten zwischen zwei Bahnpunkten

const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** Schweizer Datum ("2026-12-24") und Minute des Tages zu einem Zeitpunkt. */
export function toLocal(date) {
  const p = Object.fromEntries(parts.formatToParts(date).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: +p.hour * 60 + +p.minute };
}

/** Umkehrung von toLocal, berücksichtigt Sommer- und Winterzeit. */
export function fromLocal(day, minute) {
  const whole = Math.floor(minute); // toLocal kennt nur ganze Minuten
  const wall = Date.parse(`${day}T00:00:00Z`) + whole * 60000;
  let t = wall;
  for (let i = 0; i < 2; i++) {
    const l = toLocal(new Date(t));
    t += wall - (Date.parse(`${l.day}T00:00:00Z`) + l.minute * 60000);
  }
  return new Date(t + (minute - whole) * 60000);
}

export const clock = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;

/** Azimut und geometrische Höhe der Sonne in Grad. */
export function sunPosition({ lat, lon }, date) {
  const jd = Cesium.JulianDate.fromDate(date);
  const v = Cesium.Simon1994PlanetaryPositions.computeSunPositionInEarthInertialFrame(jd);
  Cesium.Matrix3.multiplyByVector(Cesium.Transforms.computeTemeToPseudoFixedMatrix(jd), v, v);
  Cesium.Cartesian3.normalize(v, v);
  const sLat = Math.sin(lat * RAD), cLat = Math.cos(lat * RAD), sLon = Math.sin(lon * RAD), cLon = Math.cos(lon * RAD);
  const east = -sLon * v.x + cLon * v.y;
  const north = -sLat * cLon * v.x - sLat * sLon * v.y + cLat * v.z;
  const up = cLat * cLon * v.x + cLat * sLon * v.y + sLat * v.z;
  return { azimuth: (Math.atan2(east, north) / RAD + 360) % 360, altitude: Math.asin(up) / RAD };
}

export function sunPath(pos, day) {
  const path = [];
  for (let minute = 0; minute <= 1440; minute += STEP) {
    path.push({ minute, ...sunPosition(pos, fromLocal(day, minute)) });
  }
  return path;
}

/** Höhenwinkel des Horizonts in Grad, ein Wert je halbes Grad Azimut. */
export async function loadHorizon(from, ground, eye) {
  const rings = await Promise.all([[2000, 13], [8000, 12], [35000, 11], [150000, 9]].map(async ([max, z]) => {
    const dLat = max / R / RAD, dLon = dLat / Math.cos(from.lat * RAD);
    return { max, height: await loadArea(from.lon - dLon, from.lat - dLat, from.lon + dLon, from.lat + dLat, z) };
  }));
  // Das Höhenmodell weicht am Standort vom gezeichneten Gelände ab: in der Nähe ausgleichen
  const bias = ground - (rings[0].height(from.lat, from.lon) ?? ground);
  const eyeAltitude = ground + eye;
  const mLat = R * RAD, mLon = mLat * Math.cos(from.lat * RAD);
  const out = new Float32Array(720);
  for (let i = 0; i < 720; i++) {
    const n = Math.cos(i / 2 * RAD) / mLat, e = Math.sin(i / 2 * RAD) / mLon;
    let max = -1;
    for (let s = 25; s < 150000; s += Math.max(15, s * 0.01)) {
      const h = rings.find(r => s <= r.max).height(from.lat + s * n, from.lon + s * e);
      if (h === undefined) continue;
      max = Math.max(max, (h + bias * Math.exp(-s / 300) - eyeAltitude) / s - s / (2 * R));
    }
    out[i] = Math.atan(max) / RAD;
  }
  return out;
}

export function horizonAt(horizon, azimuth) {
  const x = azimuth * 2, i = Math.floor(x), f = x - i;
  return horizon[i % 720] * (1 - f) + horizon[(i + 1) % 720] * f;
}

// Lichtbrechung (Bennett/Saemundsson) hebt die Sonne nahe am Horizont um rund ein halbes Grad
const refraction = a => a < -1 ? 0.6 : 1.02 / Math.tan((a + 10.3 / (a + 5.11)) * RAD) / 60;
const SUN_RADIUS = 0.267;

/** Zeitspannen [von, bis] in Minuten, in denen der obere Sonnenrand über dem Horizont steht. */
export function sunnyIntervals(path, horizon) {
  const margin = path.map(p => p.altitude + refraction(p.altitude) + SUN_RADIUS - (horizon ? horizonAt(horizon, p.azimuth) : 0));
  const out = [];
  let start = margin[0] > 0 ? 0 : null;
  for (let i = 1; i < path.length; i++) {
    if ((margin[i] > 0) === (margin[i - 1] > 0)) continue;
    const t = path[i - 1].minute + STEP * margin[i - 1] / (margin[i - 1] - margin[i]);
    if (margin[i] > 0) start = t;
    else { out.push([start, t]); start = null; }
  }
  if (start !== null) out.push([start, 1440]);
  return out;
}
