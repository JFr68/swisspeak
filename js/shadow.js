// Schlagschatten der Berge: drei Raster um den Standort, von grob (fern) bis fein (nah).
// Gerechnet wird in der Tangentialebene am Standort, dort sind die Sonnenstrahlen überall parallel.
import { loadArea } from './dem.js';

const Cesium = window.Cesium;
const RAD = Math.PI / 180;
const R = 6371000;
const N = 1024;
export const LEVELS = [ // halbe Seitenlänge in m, Kachel-Zoomstufe des Höhenmodells
  { half: 150000, z: 9 },
  { half: 24000, z: 11 },
  { half: 5000, z: 13 },
];

/** Höhen über der Tangentialebene für alle Raster rund um den Standort. */
export function loadShadowGrids({ lat, lon }) {
  const toWorld = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat));
  return Promise.all(LEVELS.map(async ({ half, z }) => {
    // Geografische Koordinaten nur an Stützpunkten exakt, dazwischen linear
    const K = 32, nodes = [];
    let w = 180, s = 90, e = -180, n = -90;
    for (let j = 0; j <= K; j++) for (let i = 0; i <= K; i++) {
      const x = (i / K * 2 - 1) * half, y = (j / K * 2 - 1) * half;
      const p = new Cesium.Cartesian3(x, y, -(x * x + y * y) / (2 * R));
      const c = Cesium.Cartographic.fromCartesian(Cesium.Matrix4.multiplyByPoint(toWorld, p, p));
      const q = [c.latitude / RAD, c.longitude / RAD];
      nodes.push(q);
      s = Math.min(s, q[0]); n = Math.max(n, q[0]); w = Math.min(w, q[1]); e = Math.max(e, q[1]);
    }
    const height = await loadArea(w, s, e, n, z);
    const cell = 2 * half / (N - 1), h = new Float32Array(N * N);
    for (let j = 0, k = 0; j < N; j++) {
      const v = j / (N - 1) * K, b = Math.min(K - 1, Math.floor(v)), fv = v - b, y = j * cell - half;
      for (let i = 0; i < N; i++, k++) {
        const u = i / (N - 1) * K, a = Math.min(K - 1, Math.floor(u)), fu = u - a, x = i * cell - half;
        const p = nodes[b * (K + 1) + a], q = nodes[b * (K + 1) + a + 1];
        const r = nodes[(b + 1) * (K + 1) + a], t = nodes[(b + 1) * (K + 1) + a + 1];
        const at = c => (p[c] * (1 - fu) + q[c] * fu) * (1 - fv) + (r[c] * (1 - fu) + t[c] * fu) * fv;
        h[k] = (height(at(0), at(1)) ?? 0) - (x * x + y * y) / (2 * R);
      }
    }
    return { half, cell, h };
  }));
}

// Zwei Bilder im Wechsel: Cesium lädt eine Textur nur bei einem neuen Objekt neu
const images = [0, 1].map(() => new OffscreenCanvas(N, N));
let turn = 0;

/** Lässt Schattenbilder im Hintergrund rechnen; onImage bekommt jeweils das fertige Bild. */
export class ShadowCaster {
  constructor(onImage) {
    this.id = 0; // unterscheidet Ergebnisse des vorherigen Standorts
    this.last = 0;
    this.timer = null;
    this.buffer = new ArrayBuffer(N * N * 4); // null, solange der Hintergrundprozess damit rechnet
    this.next = null;
    this.pause = 0; // Mindestabstand zwischen zwei Rechnungen in ms, schont schwache Geräte
    this.worker = new Worker(new URL('./shadowWorker.js', import.meta.url));
    this.worker.onerror = e => console.error('Schatten:', e.message);
    this.worker.onmessage = ({ data }) => {
      this.buffer = data.buffer;
      if (data.id === this.id) {
        turn ^= 1;
        images[turn].getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer), N, N), 0, 0);
        onImage(images[turn]);
      }
      this._send();
    };
  }

  setGrids(grids) {
    this.id++;
    this.next = null;
    if (grids) this.worker.postMessage({ size: N, grids: grids.map(({ half, cell, h }) => ({ half, cell, h })) });
  }

  /** Läuft noch eine Rechnung, zählt danach nur der neuste Sonnenstand. */
  cast({ azimuth, altitude }) {
    this.next = { azimuth, altitude };
    this._send();
  }

  _send() {
    if (!this.next || !this.buffer || this.timer) return;
    const wait = this.pause && this.last + this.pause - performance.now();
    if (wait > 0) {
      this.timer = setTimeout(() => { this.timer = null; this._send(); }, wait);
      return;
    }
    this.last = performance.now();
    this.worker.postMessage({ id: this.id, sun: this.next, buffer: this.buffer }, [this.buffer]);
    this.next = this.buffer = null;
  }
}

const SOURCE = `
vec3 shadeAt(vec2 p, float halfSize) {
  return texture(shadeMap, clamp(p / (2.0 * halfSize) + 0.5, 0.0, 1.0)).rgb;
}
float inside(vec2 p, float halfSize) {
  return 1.0 - smoothstep(0.88 * halfSize, 0.98 * halfSize, max(abs(p.x), abs(p.y)));
}
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  vec2 p = (eyeToLocal * vec4(-materialInput.positionToEyeEC, 1.0)).xy;
  float s = mix(shadeOutside, shadeAt(p, ${LEVELS[0].half.toFixed(1)}).r, inside(p, ${LEVELS[0].half.toFixed(1)}));
  s = mix(s, shadeAt(p, ${LEVELS[1].half.toFixed(1)}).g, inside(p, ${LEVELS[1].half.toFixed(1)}));
  s = mix(s, shadeAt(p, ${LEVELS[2].half.toFixed(1)}).b, inside(p, ${LEVELS[2].half.toFixed(1)}));
  s = max(s, shadeAll);
  // Cesium multipliziert danach mit (Sonnenlicht + Streulicht); im Schatten soll nur Streulicht bleiben
  float sunLight = max(dot(czm_lightDirectionEC, normalize(materialInput.normalEC)), 0.0) * sunStrength;
  float full = clamp(sunLight + skyLight, 0.0, 1.0);
  material.diffuse = vec3(0.0);
  material.alpha = shadeOn * s * (1.0 - skyLight / full);
  return material;
}`;

export function createShadowMaterial() {
  const blank = new OffscreenCanvas(1, 1);
  blank.getContext('2d').fillRect(0, 0, 1, 1);
  return new Cesium.Material({
    fabric: {
      uniforms: {
        shadeMap: blank,
        eyeToLocal: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        shadeOn: 0, shadeAll: 0, shadeOutside: 0, sunStrength: 1, skyLight: 0.4,
      },
      source: SOURCE,
    },
  });
}
