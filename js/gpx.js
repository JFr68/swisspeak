// GPX-Dateien lesen und schreiben.
import { heightsAt } from './profile.js';
import { lengthOf } from './routes.js';

const MAX_BYTES = 30e6;
const FINE = 0.00002; // Grad, rund 2 m: Zittern des GPS macht die Linie nur schwer und zu lang
const all = (node, name) => [...node.getElementsByTagNameNS('*', name)];
const child = (node, name) => [...node.children].find(c => c.localName === name)?.textContent.trim() ?? '';

/** Liest alle Tracks und Routen einer Datei als Routen wie aus routes.js. Fehler tragen einen Text für die Anzeige. */
export async function readGpx(file) {
  if (file.size > MAX_BYTES) throw new Error('Die Datei ist zu gross für eine GPX-Tour.');
  // Aus den Bytes lesen: Die Datei kann ihre Zeichencodierung selbst nennen
  const bytes = new Uint8Array(await file.arrayBuffer());
  const coding = /encoding=["']([\w.:-]+)["']/.exec(String.fromCharCode(...bytes.subarray(0, 200)))?.[1];
  let text;
  try { text = new TextDecoder(coding ?? 'utf-8').decode(bytes); } catch { text = new TextDecoder().decode(bytes); }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  const doc = new DOMParser().parseFromString(text.trimStart(), 'application/xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'gpx') throw new Error('Das ist keine lesbare GPX-Datei.');
  const title = child(all(doc, 'metadata')[0] ?? doc.documentElement, 'name') || file.name.replace(/\.(gpx|xml)$/i, '');
  const tracks = [...all(doc, 'trk').map(t => [t, 'trkpt']), ...all(doc, 'rte').map(r => [r, 'rtept'])];
  const routes = [];
  for (const [node, point] of tracks) {
    const line = lineOf(all(node, point));
    if (line) routes.push({ kind: 'gpx', name: (child(node, 'name') || title || 'GPX-Tour').slice(0, 120), info: 'GPX-Tour', credit: '', ids: [], line, length: lengthOf(line) });
  }
  if (!routes.length) throw new Error('In dieser Datei ist keine Tour, nur einzelne Punkte oder gar nichts.');
  return routes;
}

function lineOf(nodes) {
  const points = [];
  for (const n of nodes) {
    const lat = parseFloat(n.getAttribute('lat')), lon = parseFloat(n.getAttribute('lon'));
    if (!(Math.abs(lat) <= 85 && Math.abs(lon) <= 180) || (lat === 0 && lon === 0)) continue; // ohne Empfang schreiben manche Geräte 0/0
    points.push({ lat, lon });
  }
  if (points.length < 2) return null;
  const squeeze = Math.cos(points[0].lat * Math.PI / 180);
  const line = window.L.LineUtil.simplify(points.map(p => ({ ...p, x: p.lon * squeeze, y: p.lat })), FINE).map(p => [p.lat, p.lon]);
  return lengthOf(line) >= 20 ? line : null;
}

const escape = text => String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

/** Route als GPX 1.1 mit Höhen aus dem Geländemodell; ohne oder mit sehr langsamem Netz ohne Höhen. */
export async function writeGpx({ name, info, credit, line }) {
  let heights = [];
  try {
    const late = new Promise((_, fail) => setTimeout(fail, 6000, new Error('Höhen zu langsam')));
    heights = await Promise.race([heightsAt(line.map(([lat, lon]) => ({ lat, lon }))), late]);
  } catch (err) { console.error(err); }
  const points = line.map(([lat, lon], i) => {
    const ele = Number.isFinite(heights[i]) ? `<ele>${heights[i].toFixed(1)}</ele>` : '';
    return `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">${ele}</trkpt>`;
  });
  const about = [info, credit && `Daten: © ${credit}`].filter(Boolean).join(' · ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="SwissPeak" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escape(name)}</name>${about ? `\n    <desc>${escape(about)}</desc>` : ''}
  </metadata>
  <trk>
    <name>${escape(name)}</name>
    <trkseg>
${points.join('\n')}
    </trkseg>
  </trk>
</gpx>
`;
}
