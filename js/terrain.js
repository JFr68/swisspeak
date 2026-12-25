// Gelände: swisstopo, wo vorhanden, sonst das weltweite Höhenmodell.
import { loadArea } from './dem.js';

const Cesium = window.Cesium;
const SWISS_URL = 'https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/';
const GRID = 65;
const RAD = Math.PI / 180;
const M_PER_DEG = 111320;
const INDICES = new Uint16Array((GRID - 1) ** 2 * 6);
for (let j = 0, k = 0; j < GRID - 1; j++) for (let i = 0; i < GRID - 1; i++) {
  const a = j * GRID + i, b = a + GRID;
  INDICES.set([a, a + 1, b, b, a + 1, b + 1], k);
  k += 6;
}
const WORLD_MAX_LEVEL = 13;
// Ausserhalb der Abdeckung ist das swisstopo-Gelände flach auf rund 50 m.
// Der tiefste Punkt der Schweiz liegt auf 193 m, darum trennt 150 m sauber.
const FLAT_BELOW = 150;

export class AlpineTerrainProvider {
  static async create() {
    return new AlpineTerrainProvider(await Cesium.CesiumTerrainProvider.fromUrl(SWISS_URL, { requestVertexNormals: true }));
  }

  constructor(swiss) {
    this._swiss = swiss;
    this.tilingScheme = swiss.tilingScheme;
    this.errorEvent = new Cesium.Event();
    this.credit = undefined;
    this.availability = undefined;
    this.hasWaterMask = false;
    this.hasVertexNormals = true;
  }

  getLevelMaximumGeometricError(level) {
    return this._swiss.getLevelMaximumGeometricError(level);
  }

  getTileDataAvailable(x, y, level) {
    return level <= WORLD_MAX_LEVEL ? true : this._swiss.getTileDataAvailable(x, y, level);
  }

  loadTileDataAvailability() {
    return undefined;
  }

  requestTileGeometry(x, y, level, request) {
    if (level < 7) return this._world(x, y, level);
    const pending = this._swiss.requestTileGeometry(x, y, level, request);
    if (!pending) return undefined; // gedrosselt, Cesium fragt später erneut
    return pending.then(data => {
      if (data._minimumHeight < FLAT_BELOW) throw new Error('ausserhalb swisstopo');
      return data;
    }).catch(err => {
      if (request?.state === Cesium.RequestState.CANCELLED) throw err;
      if (level > WORLD_MAX_LEVEL) throw err; // Cesium verfeinert dann die Elternkachel
      return this._world(x, y, level);
    });
  }

  // Gitter als Quantized Mesh, weil nur dieses Format Normalen für die Beleuchtung kennt.
  async _world(x, y, level) {
    const rect = this.tilingScheme.tileXYToRectangle(x, y, level);
    const [w, s, e, n] = [rect.west, rect.south, rect.east, rect.north].map(Cesium.Math.toDegrees);
    const N = GRID, M = N + 2, dLon = (e - w) / (N - 1), dLat = (n - s) / (N - 1);
    // Ein Rand von einer Zelle gibt nahtlose Normalen zur Nachbarkachel
    const height = await loadArea(Math.max(-180, w - dLon), s - dLat, Math.min(180, e + dLon), n + dLat, level);
    const h = new Float32Array(M * M);
    let min = Infinity, max = -Infinity;
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
      const v = h[j * M + i] = height(s + (j - 1) * dLat, w + (i - 1) * dLon) ?? 0;
      if (i && j && i <= N && j <= N) { min = Math.min(min, v); max = Math.max(max, v); }
    }
    const count = N * N, range = Math.max(max - min, 0.01);
    const vertices = new Uint16Array(count * 3), normals = new Uint8Array(count * 2);
    const positions = new Array(count);
    const normal = new Cesium.Cartesian3(), oct = new Cesium.Cartesian2();
    for (let j = 0, k = 0; j < N; j++) {
      const lat = (s + j * dLat) * RAD, sLat = Math.sin(lat), cLat = Math.cos(lat);
      const cellX = 2 * dLon * M_PER_DEG * Math.max(cLat, 0.01), cellY = 2 * dLat * M_PER_DEG;
      for (let i = 0; i < N; i++, k++) {
        const c = (j + 1) * M + i + 1, v = h[c];
        vertices[k] = Math.round(i / (N - 1) * 32767);
        vertices[count + k] = Math.round(j / (N - 1) * 32767);
        vertices[2 * count + k] = Math.round((v - min) / range * 32767);
        const lon = (w + i * dLon) * RAD, sLon = Math.sin(lon), cLon = Math.cos(lon);
        const east = (h[c - 1] - h[c + 1]) / cellX, north = (h[c - M] - h[c + M]) / cellY;
        normal.x = -sLon * east - sLat * cLon * north + cLat * cLon;
        normal.y = cLon * east - sLat * sLon * north + cLat * sLon;
        normal.z = cLat * north + sLat;
        Cesium.Cartesian3.normalize(normal, normal);
        Cesium.AttributeCompression.octEncode(normal, oct);
        normals[2 * k] = oct.x;
        normals[2 * k + 1] = oct.y;
        positions[k] = Cesium.Cartesian3.fromRadians(lon, lat, v);
      }
    }
    const boundingSphere = Cesium.BoundingSphere.fromPoints(positions);
    const edge = f => Array.from({ length: N }, (_, i) => f(i));
    const skirt = this.getLevelMaximumGeometricError(level) * 5;
    return new Cesium.QuantizedMeshTerrainData({
      quantizedVertices: vertices,
      indices: INDICES,
      encodedNormals: normals,
      minimumHeight: min,
      maximumHeight: min + range,
      boundingSphere,
      orientedBoundingBox: Cesium.OrientedBoundingBox.fromRectangle(rect, min, min + range, this.tilingScheme.ellipsoid),
      horizonOcclusionPoint: new Cesium.EllipsoidalOccluder(this.tilingScheme.ellipsoid)
        .computeHorizonCullingPointPossiblyUnderEllipsoid(boundingSphere.center, positions, min),
      westIndices: edge(i => i * N),
      southIndices: edge(i => i),
      eastIndices: edge(i => i * N + N - 1),
      northIndices: edge(i => (N - 1) * N + i),
      westSkirtHeight: skirt, southSkirtHeight: skirt, eastSkirtHeight: skirt, northSkirtHeight: skirt,
      childTileMask: 15,
    });
  }
}
