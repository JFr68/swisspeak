// Drohnenflug: Kreisbahn um den Standort, die dem Gelände ausweicht und den Blick aufs Ziel frei hält.
import { loadArea } from './dem.js';

export const RAD = Math.PI / 180;
export const M_LAT = 6371000 * RAD;
const AREA = 7000;      // halbe Seitenlänge des Geländeausschnitts in m
const STEPS = 72;       // Stützpunkte der Bahn, alle 5°
const CLEARANCE = 120;  // Mindesthöhe über Boden in m
const SMOOTH = 3;
const TURN = 5;         // Grad je Sekunde
const TRANSITION = 5;   // Sekunden für Start und Landung
const RADIUS = [400, 5000], TILT = [3, 65];
export const clamp = (v, [min, max]) => Math.max(min, Math.min(max, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const ease = t => t * t * (3 - 2 * t);

export class Drone {
  /** view ist die Blickrichtung beim Start: Die Drohne fliegt rückwärts davon weg. */
  static async create(center, view) {
    const dLat = AREA / M_LAT, dLon = dLat / Math.cos(center.lat * RAD);
    const height = await loadArea(center.lon - dLon, center.lat - dLat, center.lon + dLon, center.lat + dLat, 12);
    return new Drone(center, view, height);
  }

  constructor(center, view, height) {
    this.center = center;
    this.mLon = M_LAT * Math.cos(center.lat * RAD);
    this.height = height;
    this.area = AREA;
    this.start = { ...view };
    this.angle = view.heading + 180; // Richtung vom Ziel zur Drohne
    this.radius = 1500;
    this.tilt = 14;       // Wunschwinkel über dem Ziel
    this.progress = 0;    // 0 = am Boden, 1 = auf der Kreisbahn
    this.landing = false;
    this.held = false;    // beim Ziehen dreht die Drohne nicht von selbst
  }

  /** Bewegt die Drohne um dt Sekunden; false, sobald sie gelandet ist. */
  step(dt) {
    this.progress = clamp(this.progress + (this.landing ? -dt : dt) / TRANSITION, [0, 1]);
    if (!this.held) this.angle += TURN * dt * ease(this.progress);
    return !(this.landing && this.progress === 0);
  }

  land() {
    this.landing = true;
    this.start.pitch = -2;
  }

  // Für das Video: Stelle merken und zu einem Anteil (0 bis 1) der Runde springen
  get mark() { return this.angle; }
  set mark(angle) { this.angle = angle; }
  seek(from, share) { this.angle = from + 360 * share; }

  orbit(degrees) { this.angle += degrees; }
  raise(degrees) { this.tilt = clamp(this.tilt + degrees, TILT); this.track = null; }
  zoom(factor) { this.radius = clamp(this.radius * factor, RADIUS); this.track = null; }

  ground(x, y) {
    return this.height(this.center.lat + y / M_LAT, this.center.lon + x / this.mLon) ?? 0;
  }

  /** Flughöhe je Stützpunkt: Wunschhöhe, Abstand zum Boden und freie Sicht aufs Ziel. */
  _buildTrack(target) {
    const { radius } = this, raw = [];
    const wish = target + radius * Math.tan(this.tilt * RAD);
    const steepest = target + radius * Math.tan(55 * RAD);
    for (let i = 0; i < STEPS; i++) {
      const sin = Math.sin(i * 360 / STEPS * RAD), cos = Math.cos(i * 360 / STEPS * RAD);
      let z = wish;
      for (let s = radius * 0.15; s < radius; s += 50) {
        const h = this.ground(s * sin, s * cos) + 25;
        z = Math.max(z, Math.min(steepest, target + (h - target) * radius / s));
      }
      for (const s of [-150, -75, 0, 75, 150]) {
        z = Math.max(z, this.ground((radius + s) * sin, (radius + s) * cos) + CLEARANCE);
      }
      raw.push(z);
    }
    // Erst das Maximum, dann das Mittel der Nachbarn: glatt und nie tiefer als nötig
    const around = i => Array.from({ length: 2 * SMOOTH + 1 }, (_, k) => (i + k - SMOOTH + STEPS) % STEPS);
    const high = raw.map((_, i) => Math.max(...around(i).map(k => raw[k])));
    this.track = high.map((_, i) => around(i).reduce((sum, k) => sum + high[k], 0) / (2 * SMOOTH + 1));
    this.trackTarget = target;
  }

  /** Lage der Kamera: Ort, Höhe, Blickrichtung. ground ist der Boden am Ziel, eye die Augenhöhe darüber. */
  pose(ground, eye) {
    if (!this.track || Math.abs(this.trackTarget - ground) > 5) this._buildTrack(ground);
    const u = ((this.angle % 360 + 360) % 360) / 360 * STEPS, i = Math.floor(u) % STEPS;
    const orbit = mix(this.track[i], this.track[(i + 1) % STEPS], u - Math.floor(u));
    const k = ease(this.progress), r = this.radius * k;
    // Zuerst vor allem steigen, damit der Grat hinter dem Standort nicht im Weg ist
    const altitude = mix(ground + eye, orbit, 1 - (1 - this.progress) ** 3);
    const x = r * Math.sin(this.angle * RAD), y = r * Math.cos(this.angle * RAD);
    return {
      lat: this.center.lat + y / M_LAT, lon: this.center.lon + x / this.mLon, x, y, altitude,
      heading: this.angle + 180,
      pitch: mix(this.start.pitch, Math.atan2(ground - altitude, Math.max(r, 1)) / RAD, k),
      level: k,
    };
  }

  /** Verdeckt das Gelände rund ums Ziel die Sicht von pose auf den Punkt? */
  hides(pose, { lat, lon, ele }) {
    const dx = (lon - this.center.lon) * this.mLon - pose.x, dy = (lat - this.center.lat) * M_LAT - pose.y;
    const d = Math.hypot(dx, dy), end = Math.min(d - 150, 2 * AREA);
    for (let s = 60; s < end; s += 60) {
      const x = pose.x + dx * s / d, y = pose.y + dy * s / d;
      if (Math.abs(x) > this.area || Math.abs(y) > this.area) break;
      const line = pose.altitude + (ele - pose.altitude) * s / d - s * (d - s) / (2 * 6371000);
      if (this.ground(x, y) > line + 20) return true;
    }
    return false;
  }
}
