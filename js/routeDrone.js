// Drohnenflug einer Route entlang: Die Kamera folgt schräg von hinten oben, geglättet über Kehren hinweg.
import { loadArea } from './dem.js';
import { clamp, Drone, ease, M_LAT, mix, RAD } from './drone.js';
import { peaksAlong } from './peaks.js';

const MARGIN = 12000;       // m Gelände rund um die Route, für Sicht auf Gipfel
const CLEARANCE = [30, 90]; // Mindesthöhe über Boden in m, je nach Flughöhe
const TURN = 12;            // höchstens so viele Grad je Sekunde, in Kehren fliegt die Drohne langsamer
const FAST_TURN = 20;       // dasselbe bei erhöhtem Tempo
const TRANSITION = 5;       // Sekunden für Start und Landung
const RADIUS = [150, 3000], TILT = [5, 65];

/** Gleitendes, gewichtetes Mittel über n Nachbarn auf jeder Seite; an den Enden mit weniger Nachbarn. */
function smooth(values, n) {
  const weight = Array.from({ length: 2 * n + 1 }, (_, k) => Math.exp(-(((k - n) / Math.max(1, n) * 2) ** 2) / 2));
  return values.map((_, i) => {
    let sum = 0, total = 0;
    for (let k = -n; k <= n; k++) {
      const v = values[i + k];
      if (v !== undefined) { sum += v * weight[k + n]; total += weight[k + n]; }
    }
    return sum / total;
  });
}
const turnTo = (from, to) => ((to - from) % 360 + 540) % 360 - 180; // kürzester Weg in Grad

export class RouteDrone extends Drone {
  static async create(route, position, view) {
    const lats = route.line.map(p => p[0]), lons = route.line.map(p => p[1]);
    const [south, north, west, east] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
    const center = { lat: (south + north) / 2, lon: (west + east) / 2 };
    const dLat = MARGIN / M_LAT, mLon = M_LAT * Math.cos(center.lat * RAD), dLon = MARGIN / mLon;
    const size = Math.max((north - south) * M_LAT, (east - west) * mLon);
    const height = await loadArea(west - dLon, south - dLat, east + dLon, north + dLat, [250000, 100000, 30000].reduce((z, limit) => size > limit ? z - 1 : z, 12));
    const drone = new RouteDrone(center, view, height);
    drone.area = size / 2 + MARGIN;
    drone.soft = { radius: 0, z: 0 }; // Rest einer Höhenänderung, klingt weich aus
    drone.rise(200);
    drone.tempo = 1;      // Faktor auf die übliche Geschwindigkeit
    drone.paused = false;
    drone.flow = 1;       // folgt Tempo und Pause mit etwas Trägheit
    drone.turn = 0; // Umschauen gegenüber der Flugrichtung
    drone.route = route;
    drone._sample(route.line);
    drone.labels = peaksAlong(route.line, MARGIN - 1000);
    // Vom Standort aus einsteigen, am Ende der Route wieder am Anfang
    const x = (position.lon - center.lon) * drone.mLon, y = (position.lat - center.lat) * M_LAT;
    let near = Infinity;
    drone.path.forEach((p, i) => {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < near - 1) { near = d; drone.at = i * drone.gap; }
    });
    if (near > 300 || drone.at > drone.length * 0.97) {
      drone.at = 0;
      if (Math.hypot(drone.path[0].x - x, drone.path[0].y - y) > 300) drone.progress = 1;
    }
    drone.anchor = { x, y };
    return drone;
  }

  _sample(line) {
    const pts = line.map(([lat, lon]) => ({ x: (lon - this.center.lon) * this.mLon, y: (lat - this.center.lat) * M_LAT }));
    const along = [0];
    for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    this.along = along; // m bis zu jedem Punkt der Linie
    this.length = along.at(-1);
    const n = Math.round(clamp(this.length / 25, [4, 2500]));
    this.gap = this.length / n;
    this.path = [];
    for (let i = 0, j = 0; i <= n; i++) {
      while (j < pts.length - 2 && along[j + 1] < i * this.gap) j++;
      const t = Math.min(1, (i * this.gap - along[j]) / (along[j + 1] - along[j] || 1));
      this.path.push({ x: mix(pts[j].x, pts[j + 1].x, t), y: mix(pts[j].y, pts[j + 1].y, t) });
    }
    const near = m => Math.max(1, Math.round(Math.min(m, this.length / 5) / this.gap));
    const xs = smooth(this.path.map(p => p.x), near(300)), ys = smooth(this.path.map(p => p.y), near(300));
    this.aim = xs.map((x, i) => ({ x, y: ys[i], z: this.ground(x, ys[i]) }));
    // Flugrichtung aus der Sehne; an Umkehrpunkten ist sie zu kurz, dort gilt die bisherige
    const reach = near(350), heading = [];
    for (let i = 0; i <= n; i++) {
      const a = this.aim[Math.max(0, i - reach)], b = this.aim[Math.min(n, i + reach)];
      const dx = b.x - a.x, dy = b.y - a.y, last = heading.at(-1);
      if (Math.hypot(dx, dy) < 60 && last !== undefined) heading.push(last);
      else { const h = Math.atan2(dx, dy) / RAD; heading.push(last === undefined ? h : last + turnTo(last, h)); }
    }
    const cruise = clamp(this.length / 90, [25, 200]); // m je Sekunde
    this.heading = smooth(heading, near(Math.max(450, cruise * 5)));
    this.speed = smooth(this.heading.map((h, i) => {
      const bend = Math.abs((this.heading[i + 1] ?? h) - (this.heading[i - 1] ?? h)) / (2 * this.gap); // Grad je m
      return Math.min(cruise, Math.max(cruise / 6, TURN / (bend || 1e-9)));
    }), near(cruise));
    this.times = [0]; // Flugzeit bis zu jedem Wegpunkt
    for (let i = 1; i <= n; i++) this.times.push(this.times[i - 1] + 2 * this.gap / (this.speed[i - 1] + this.speed[i]));
  }

  /** Flughöhe über der Route in m; tiefer heisst auch näher dran. */
  get above() { return this.radius * Math.tan(this.tilt * RAD); }
  rise(above) {
    const before = this.track && { radius: this.radius + this.soft.radius, z: this._between(this.track) + this.soft.z };
    this.radius = clamp(above * 2.25, [200, 1500]);
    this.tilt = Math.atan(above / this.radius) / RAD;
    this.track = null;
    if (!before) return;
    this._buildTrack();
    this.soft = { radius: before.radius - this.radius, z: before.z - this._between(this.track) };
  }

  step(dt) {
    const fade = Math.exp(-dt / 0.6);
    this.soft = { radius: this.soft.radius * fade, z: this.soft.z * fade };
    this.progress = clamp(this.progress + (this.landing ? -dt : dt) / TRANSITION, [0, 1]);
    this.flow += ((this.paused ? 0 : this.tempo) - this.flow) * (1 - Math.exp(-dt / 0.4));
    if (!this.held && !this.landing) {
      this.at = Math.min(this.length, this.at + this._velocity() * dt * ease(this.progress));
      if (this.at === this.length && this.progress === 1) this.land();
    }
    return !(this.landing && this.progress === 0);
  }

  /** Geschwindigkeit in m/s; schneller als üblich nur, solange die Kehren ruhig bleiben. */
  _velocity() {
    const usual = this._between(this.speed) * this._pace;
    if (this.flow <= 1) return usual * this.flow;
    const i = Math.min(Math.floor(this.at / this.gap), this.heading.length - 2);
    const bend = Math.abs(this.heading[i + 1] - this.heading[i]) / this.gap; // Grad je m
    return Math.max(usual, Math.min(usual * this.flow, FAST_TURN / (bend || 1e-9)));
  }
  /** Nahe am Boden wirkt dasselbe Tempo hektisch. */
  get _pace() { return clamp(this.radius / 450, [0.5, 1]); }

  /** Landet auf der Route, wo die Drohne gerade ist. */
  land() {
    if (this.landing) return;
    this.landing = true;
    const p = this._between(this.path);
    this.anchor = { x: p.x, y: p.y, landing: true };
    this.start.heading = this._between(this.heading) + this.turn;
    this.start.pitch = -2;
  }

  /** Stelle auf der Route, bei der die Drohne gerade ist. */
  get spot() {
    const { x, y } = this._between(this.path);
    return { lat: this.center.lat + y / M_LAT, lon: this.center.lon + x / this.mLon, ground: this.ground(x, y) };
  }
  /** Linie [[lat, lon], ...], geteilt in geflogen und noch vor uns. */
  get split() {
    const { line } = this.route, { lat, lon } = this.spot;
    let i = this.along.findIndex(d => d > this.at);
    if (i < 0) i = line.length;
    return { done: [...line.slice(0, i), [lat, lon]], rest: [[lat, lon], ...line.slice(i)] };
  }

  /** Wo man nach der Landung steht. */
  get landed() {
    const { x, y } = this.anchor;
    return { lat: this.center.lat + y / M_LAT, lon: this.center.lon + x / this.mLon, ground: this.ground(x, y), end: this.at > this.length - 1 };
  }

  get mark() { return this.at; }
  set mark(at) { this.at = at; }
  seek(from, share) {
    this.soft = { radius: 0, z: 0 };
    const t = Math.min(1, share) * this.times.at(-1), i = Math.max(1, this.times.findIndex(v => v >= t));
    this.at = (i - 1 + (t - this.times[i - 1]) / (this.times[i] - this.times[i - 1])) * this.gap;
  }

  orbit(degrees) { this.turn += degrees; this.track = null; }

  _between(values) {
    const u = clamp(this.at / this.gap, [0, values.length - 1]), i = Math.min(Math.floor(u), values.length - 2), t = u - i;
    const a = values[i], b = values[i + 1];
    if (typeof a === 'number') return mix(a, b, t);
    return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z ?? 0, b.z ?? 0, t) };
  }

  /** Flughöhe je Wegpunkt: Wunschhöhe, Abstand zum Boden und freie Sicht auf die Route. */
  _buildTrack() {
    const { radius } = this, clearance = clamp(this.above * 0.45, CLEARANCE);
    const raw = this.aim.map((p, i) => {
      const h = (this.heading[i] + this.turn) * RAD, sin = -Math.sin(h), cos = -Math.cos(h);
      const steepest = p.z + radius * Math.tan(55 * RAD);
      let z = p.z + radius * Math.tan(this.tilt * RAD);
      for (let s = radius * 0.2; s < radius; s += Math.max(40, radius / 12)) {
        z = Math.max(z, Math.min(steepest, p.z + (this.ground(p.x + s * sin, p.y + s * cos) + 15 - p.z) * radius / s));
      }
      for (const s of [-80, 0, 80]) z = Math.max(z, this.ground(p.x + (radius + s) * sin, p.y + (radius + s) * cos) + clearance);
      return z;
    });
    const n = Math.max(1, Math.round(Math.min(250, this.length / 6) / this.gap));
    const high = raw.map((_, i) => Math.max(...raw.slice(Math.max(0, i - n), i + n + 1)));
    this.track = smooth(high, n);
  }

  pose(ground, eye) {
    if (!this.track) this._buildTrack();
    const aim = this._between(this.aim), heading = this._between(this.heading) + this.turn;
    const z = this._between(this.track) + this.soft.z, radius = this.radius + this.soft.radius;
    const k = ease(this.progress), { anchor } = this;
    const from = { ...anchor, z: (anchor.landing ? this.ground(anchor.x, anchor.y) : ground) + eye };
    const x = mix(from.x, aim.x - radius * Math.sin(heading * RAD), k), y = mix(from.y, aim.y - radius * Math.cos(heading * RAD), k);
    const pitch = Math.atan2(aim.z - z, radius) / RAD;
    return {
      lat: this.center.lat + y / M_LAT, lon: this.center.lon + x / this.mLon, x, y,
      altitude: mix(from.z, z, 1 - (1 - this.progress) ** 3), // zuerst vor allem steigen
      heading: this.start.heading + turnTo(this.start.heading, heading) * k,
      pitch: mix(this.start.pitch, pitch, k),
      level: k,
    };
  }
}
