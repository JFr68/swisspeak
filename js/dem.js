// Weltweites Höhenmodell (Terrarium-PNG-Kacheln, AWS Open Data).
const URL_BASE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const SIZE = 256;
const MAX_TILES = 300;
const cache = new Map();

async function decode(z, x, y) {
  const res = await fetch(`${URL_BASE}/${z}/${x}/${y}.png`);
  if (!res.ok) throw new Error(`Höhenkachel ${z}/${x}/${y}: ${res.status}`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const ctx = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const out = new Float32Array(SIZE * SIZE);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    out[i] = Math.max(0, px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768);
  }
  return out;
}

export function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let p = cache.get(key);
  if (p) {
    cache.delete(key); // ans Ende rücken (LRU)
  } else {
    p = decode(z, x, y);
    p.catch(() => cache.delete(key));
  }
  cache.set(key, p);
  if (cache.size > MAX_TILES) cache.delete(cache.keys().next().value);
  return p;
}

export function toTile(lat, lon, z) {
  const n = 2 ** z;
  const s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}

/** Lädt alle Kacheln eines Rechtecks; liefert (lat, lon) => Höhe oder undefined. */
export async function loadArea(west, south, east, north, z) {
  const n = 2 ** z;
  const clamp = v => Math.max(0, Math.min(n - 1, Math.floor(v)));
  const [fx0, fy0] = toTile(north, west, z);
  const [fx1, fy1] = toTile(south, east, z);
  const x0 = clamp(fx0), y0 = clamp(fy0), x1 = clamp(fx1), y1 = clamp(fy1);
  const w = x1 - x0 + 1;
  const jobs = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) jobs.push(loadTile(z, x, y));
  const tiles = await Promise.all(jobs);
  const W = w * SIZE, H = (y1 - y0 + 1) * SIZE;
  const at = (px, py) => {
    px = Math.max(0, Math.min(W - 1, px));
    py = Math.max(0, Math.min(H - 1, py));
    return tiles[(py >> 8) * w + (px >> 8)][(py & 255) * SIZE + (px & 255)];
  };
  return (lat, lon) => {
    const [tx, ty] = toTile(lat, lon, z);
    const px = (tx - x0) * SIZE - 0.5, py = (ty - y0) * SIZE - 0.5;
    if (px < -1 || py < -1 || px > W || py > H) return undefined;
    const ix = Math.floor(px), iy = Math.floor(py), a = px - ix, b = py - iy;
    return (at(ix, iy) * (1 - a) + at(ix + 1, iy) * a) * (1 - b)
         + (at(ix, iy + 1) * (1 - a) + at(ix + 1, iy + 1) * a) * b;
  };
}
