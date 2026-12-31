// Route im Drohnenflug: kräftig, was noch kommt, fein, was geflogen ist, dazu ein Punkt an der aktuellen Stelle.
import { routeColor } from './tours.js';

const Cesium = window.Cesium;
const WIDTH = 9; // Bildpunkte samt dunklem Rand
const TYPE = 'RouteTrail';
const source = `
uniform vec4 color;
uniform float share;
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float side = abs(materialInput.st.t - 0.5) * 2.0;
  bool done = materialInput.st.s < share;
  float core = done ? 0.24 : 0.6;
  material.diffuse = side < core ? color.rgb : vec3(0.08, 0.13, 0.17);
  material.alpha = side < core ? 1.0 : done ? 0.0 : 0.6;
  return material;
}`;

/** Lädt, was Cesium für Linien auf dem Gelände braucht; false, wenn es nicht geht. */
export async function trailReady(scene) {
  if (!Cesium.GroundPolylinePrimitive.isSupported(scene)) return false;
  try {
    await Cesium.GroundPolylinePrimitive.initializeTerrainHeights();
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

export class RouteTrail {
  constructor(scene, drone) {
    this.scene = scene;
    // Punkte, die weniger als rund 3 m ausmachen, fallen weg; jeder behält seine Stelle auf der Route
    const { line } = drone.route, squeeze = Math.cos(line[0][0] * Math.PI / 180);
    const kept = window.L.LineUtil.simplify(line.map(([lat, lon], i) => ({ x: lon * squeeze, y: lat, lat, lon, at: drone.along[i] })), 0.00003);
    const positions = kept.map(p => Cesium.Cartesian3.fromDegrees(p.lon, p.lat));
    this.at = kept.map(p => p.at);
    this.measured = [0]; // Länge, wie Cesium sie zählt
    for (let i = 1; i < positions.length; i++) this.measured.push(this.measured[i - 1] + Cesium.Cartesian3.distance(positions[i - 1], positions[i]));
    this.material = new Cesium.Material({
      translucent: true,
      fabric: { type: TYPE, uniforms: { color: Cesium.Color.fromCssColorString(routeColor), share: 0 }, source },
    });
    this.line = scene.groundPrimitives.add(new Cesium.GroundPolylinePrimitive({
      geometryInstances: new Cesium.GeometryInstance({ geometry: new Cesium.GroundPolylineGeometry({ positions, width: WIDTH }) }),
      appearance: new Cesium.PolylineMaterialAppearance({ material: this.material }),
      asynchronous: false, // ab dem ersten Bild da, auch im Video
    }));
    this.points = scene.primitives.add(new Cesium.PointPrimitiveCollection());
    this.point = this.points.add({
      pixelSize: 13, color: Cesium.Color.fromCssColorString('#0b5c9e'), outlineColor: Cesium.Color.WHITE, outlineWidth: 3,
      disableDepthTestDistance: Number.POSITIVE_INFINITY, // auch hinter einer Kuppe zeigen, wo es durchgeht
    });
  }

  /** at: Stelle in m wie in RouteDrone, spot: { lat, lon }, ground: Höhe des gezeichneten Geländes. */
  update(at, spot, ground) {
    let i = 0;
    while (i < this.at.length - 2 && this.at[i + 1] < at) i++;
    const t = Math.max(0, Math.min(1, (at - this.at[i]) / (this.at[i + 1] - this.at[i] || 1)));
    this.material.uniforms.share = (this.measured[i] + (this.measured[i + 1] - this.measured[i]) * t) / this.measured.at(-1);
    this.point.position = Cesium.Cartesian3.fromDegrees(spot.lon, spot.lat, ground + 2);
  }

  destroy() {
    this.scene.groundPrimitives.remove(this.line);
    this.scene.primitives.remove(this.points);
  }
}
