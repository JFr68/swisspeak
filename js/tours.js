// Wege und Touren als Ebenen für Karte (Leaflet) und Panorama (Cesium).
const L = window.L, Cesium = window.Cesium;
const EXTENT = [5.9, 45.7, 10.6, 47.9]; // West, Süd, Ost, Nord
const COLORS = { v: '#ff4fd8', r: '#ff8c00', spot: '#ff8c00' };

// Reihenfolge = Stapelung, unten zuerst. max: feinste Kachelstufe bei swisstopo
export const TOURS = [
  { id: 'slope', layer: 'ch.swisstopo.hangneigung-ueber_30', max: 17, alpha: 0.4, credit: 'swisstopo' },
  { id: 'bike', layer: 'ch.astra.mountainbikeland', max: 18, credit: 'ASTRA/SchweizMobil' },
  { id: 'wander', layer: 'ch.swisstopo.swisstlm3d-wanderwege', max: 18, credit: 'swisstopo' },
  { id: 'snow', layer: 'ch.swisstopo-karto.schneeschuhrouten', max: 17, credit: 'swisstopo/SAC' },
  { id: 'ski', layer: 'ch.swisstopo-karto.skitouren', max: 17, credit: 'swisstopo/SAC' },
  { id: 'climb', credit: 'OpenStreetMap' },
];
const url = t => `https://wmts.geo.admin.ch/1.0.0/${t.layer}/default/current/3857/{z}/{x}/{y}.png`;

let climbing;
function loadClimbing() {
  climbing ??= fetch('data/climbing.json').then(async res => {
    if (!res.ok) throw new Error('Kletterdaten nicht gefunden');
    const { spots, ways } = await res.json();
    return {
      spots: spots.map(([lat, lon, name, routes]) => ({ lat, lon, name, routes })),
      ways: ways.map(([kind, name, grade, flat]) => {
        const line = [];
        for (let i = 0; i < flat.length; i += 2) line.push([flat[i], flat[i + 1]]);
        return { kind, name, grade, line };
      }),
    };
  });
  climbing.catch(() => { climbing = undefined; }); // beim nächsten Mal neu versuchen
  return climbing;
}

// --- Panorama: Kletterorte in Kacheln zeichnen, die Cesium wie ein Luftbild aufs Gelände legt ---
const SIZE = 256;
const blank = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });

async function climbTile(x, y, z) {
  const { spots, ways } = await loadClimbing();
  const n = 2 ** z, margin = 12;
  const size = z < 12 ? 0.35 : z < 14 ? 0.6 : 1; // grobe Kacheln liegen in der Ferne, dort wären die Zeichen riesig
  const at = (lat, lon) => {
    const s = Math.sin(lat * Math.PI / 180);
    return [((lon + 180) / 360 * n - x) * SIZE, ((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - y) * SIZE];
  };
  const inside = ([px, py]) => px > -margin && py > -margin && px < SIZE + margin && py < SIZE + margin;
  const dots = spots.map(s => at(s.lat, s.lon)).filter(inside);
  const lines = ways.map(w => ({ kind: w.kind, points: w.line.map(p => at(...p)) })).filter(({ points }) => {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    return Math.max(...xs) > -margin && Math.min(...xs) < SIZE + margin && Math.max(...ys) > -margin && Math.min(...ys) < SIZE + margin;
  });
  if (!dots.length && !lines.length) return blank;
  const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }), ctx = canvas.getContext('2d');
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const { kind, points } of lines) {
    ctx.beginPath();
    points.forEach(p => ctx.lineTo(...p));
    ctx.lineWidth = 6 * size; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.lineWidth = 3.5 * size; ctx.strokeStyle = COLORS[kind]; ctx.stroke();
  }
  for (const [px, py] of dots) {
    ctx.beginPath(); ctx.arc(px, py, 6 * size, 0, 2 * Math.PI);
    ctx.fillStyle = COLORS.spot; ctx.fill();
    ctx.lineWidth = 2 * size; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
  return canvas;
}

function climbProvider(rectangle) {
  return {
    rectangle, tilingScheme: new Cesium.WebMercatorTilingScheme(), tileWidth: SIZE, tileHeight: SIZE,
    minimumLevel: 10, maximumLevel: 19, hasAlphaChannel: true, errorEvent: new Cesium.Event(),
    getTileCredits() {}, pickFeatures() {}, requestImage: climbTile,
  };
}

/** Legt alle Ebenen ausgeschaltet an; verborgene laden nichts. */
export function createTourLayers(scene) {
  const rectangle = Cesium.Rectangle.fromDegrees(...EXTENT), layers = {};
  for (const t of TOURS) {
    const provider = t.layer
      ? new Cesium.UrlTemplateImageryProvider({ url: url(t), minimumLevel: 9, maximumLevel: t.max, rectangle })
      : climbProvider(rectangle);
    layers[t.id] = scene.imageryLayers.addImageryProvider(provider);
    Object.assign(layers[t.id], { show: false, alpha: t.alpha ?? 1 });
  }
  return layers;
}

// --- Karte ---
const names = { v: 'Klettersteig', r: 'Kletterroute' };

/** Klettergebiete zum Antippen; onSpot erhält { lat, lon, name }. */
function climbMapLayer(map, onSpot) {
  const group = L.layerGroup(), renderer = L.canvas({ padding: 0.3, tolerance: matchMedia('(pointer: coarse)').matches ? 8 : 2 });
  const dots = [];
  const resize = () => {
    const z = map.getZoom(), radius = z < 10 ? 2 : z < 12 ? 3.5 : 6;
    for (const dot of dots) dot.setRadius(radius).setStyle({ weight: z < 12 ? 0.5 : 1.5 });
  };
  const fill = async () => {
    if (dots.length) return;
    const { spots, ways } = await loadClimbing();
    if (dots.length) return;
    const label = (...parts) => Object.assign(document.createElement('span'), { textContent: parts.filter(Boolean).join(' · ') });
    for (const w of ways) {
      L.polyline(w.line, { renderer, color: COLORS[w.kind], weight: 4 })
        .bindTooltip(label(w.name || names[w.kind], w.name && names[w.kind], w.grade && `Grad ${w.grade}`), { sticky: true }).addTo(group);
    }
    for (const s of spots) {
      const name = s.name || 'Klettergebiet';
      dots.push(L.circleMarker([s.lat, s.lon], { renderer, color: '#fff', fillColor: COLORS.spot, fillOpacity: 1, bubblingMouseEvents: false })
        .bindTooltip(label(name, s.routes && `${s.routes} Routen`))
        .on('click', () => onSpot({ lat: s.lat, lon: s.lon, name })).addTo(group));
    }
    resize();
  };
  group.on('add', () => { fill().catch(console.error); map.on('zoomend', resize); resize(); });
  group.on('remove', () => map.off('zoomend', resize));
  return group;
}

export function createTourMapLayers(map, onSpot) {
  const [west, south, east, north] = EXTENT;
  return Object.fromEntries(TOURS.map((t, i) => [t.id, t.layer
    ? L.tileLayer(url(t), { maxZoom: 18, maxNativeZoom: t.max, zIndex: 10 + i, opacity: t.alpha ?? 1, bounds: [[south, west], [north, east]] })
    : climbMapLayer(map, onSpot)]));
}
