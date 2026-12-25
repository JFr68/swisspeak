// Rechnet den Schattenwurf im Hintergrund, damit das Bild dabei nicht stockt. Gestartet von shadow.js.
const RAD = Math.PI / 180;
const NONE = -1e5;
let N = 0, grids = [];

function sample(grid, x, y) {
  const u = Math.max(0, Math.min(N - 1.001, (x + grid.half) / grid.cell));
  const v = Math.max(0, Math.min(N - 1.001, (y + grid.half) / grid.cell));
  const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * N + i, S = grid.ray;
  return (S[k] * (1 - a) + S[k + 1] * a) * (1 - b) + (S[k + N] * (1 - a) + S[k + N + 1] * a) * b;
}

/**
 * Trägt für jede Zelle ein, bis auf welche Höhe sie im Schatten liegt: Die Schattengrenze wandert
 * von der Sonne weg und sinkt dabei mit dem Sonnenwinkel. Am Rand liefert das gröbere Raster den Wert.
 */
function sweep(grid, parent, azimuth, altitude) {
  const { h, ray, cell, half } = grid;
  const dx = -Math.sin(azimuth * RAD), dy = -Math.cos(azimuth * RAD);
  const alongX = Math.abs(dx) >= Math.abs(dy);
  const main = alongX ? dx : dy, side = (alongX ? dy : dx) / Math.abs(main);
  const drop = Math.tan(altitude * RAD) * cell / Math.abs(main);
  const mStep = alongX ? 1 : N, cStep = alongX ? N : 1; // Indexschritt in Lauf- und Querrichtung
  const dir = main > 0 ? 1 : -1;
  const edge = (m, c) => parent
    ? sample(parent, (alongX ? m : c) * cell - half, (alongX ? c : m) * cell - half) : NONE;
  for (let n = 0; n < N; n++) {
    const m = dir > 0 ? n : N - 1 - n;
    for (let c = 0; c < N; c++) {
      const k = m * mStep + c * cStep;
      const from = c - side, a = Math.floor(from), f = from - a;
      if (n === 0 || a < 0 || a + 1 >= N) { ray[k] = edge(m, c); continue; }
      const p = (m - dir) * mStep + a * cStep, q = p + cStep;
      const low = ray[p] > h[p] ? ray[p] : h[p], high = ray[q] > h[q] ? ray[q] : h[q];
      ray[k] = low * (1 - f) + high * f - drop;
    }
  }
}

/** Schattenbild für einen Sonnenstand: Rot = fern, Grün = mittel, Blau = nah. */
function castShadows({ azimuth, altitude }, buffer) {
  const px = new Uint32Array(buffer).fill(0xff000000);
  grids.forEach((grid, level) => {
    sweep(grid, grids[level - 1], azimuth, altitude);
    const { h, ray } = grid, shift = level * 8;
    const soft = 255 / (grid.cell * 0.15 + 1); // weicher Rand, gegen Treppen
    for (let j = 0, k = 0; j < N; j++) {
      let o = (N - 1 - j) * N; // Bildzeile 0 ist Norden
      for (let i = 0; i < N; i++, k++, o++) {
        const v = (ray[k] - h[k]) * soft;
        px[o] |= (v <= 0 ? 0 : v >= 255 ? 255 : v) << shift;
      }
    }
  });
}

onmessage = ({ data }) => {
  if (data.grids) {
    N = data.size;
    grids = data.grids.map(g => ({ ...g, ray: new Float32Array(N * N) }));
    return;
  }
  castShadows(data.sun, data.buffer);
  postMessage({ id: data.id, buffer: data.buffer }, [data.buffer]);
};
