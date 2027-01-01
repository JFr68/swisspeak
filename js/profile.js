// Höhenprofil einer Route: Höhen entlang der Linie laden und als Kurve zeichnen.
import { loadArea } from './dem.js';
import { distance } from './peaks.js';

const ZOOM = 13;       // Kachelstufe des Höhenmodells, rund 13 m je Bildpunkt
const NOISE = 10;      // m; kleinere Gegensteigungen sind meist Ungenauigkeiten des Geländemodells
const MIN_SPAN = 150;  // m; flache Routen sollen nicht wie Berge aussehen
const TOP = 12, BOTTOM = 92; // Bereich der Kurve in der 100 hohen Zeichnung

/** Geländehöhe je Punkt { lat, lon }. Lädt nur die Kacheln unter der Route, nicht das ganze Rechteck darum. */
export const heightsAt = spots => Promise.all(spots.map(async ({ lat, lon }) => (await loadArea(lon, lat, lon, lat, ZOOM))(lat, lon)));

/** Höhen in gleichen Abständen: { heights, spots, up, down }. */
export async function loadProfile({ line }) {
  const pts = line.map(([lat, lon]) => ({ lat, lon })), along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + distance(pts[i - 1], pts[i]));
  const length = along.at(-1), n = Math.round(Math.max(10, Math.min(500, length / 15)));
  const spots = [];
  for (let i = 0, j = 0; i <= n; i++) {
    const d = length * i / n;
    while (j < pts.length - 2 && along[j + 1] < d) j++;
    const t = Math.min(1, (d - along[j]) / (along[j + 1] - along[j] || 1)), a = pts[j], b = pts[j + 1];
    spots.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
  }
  const heights = await heightsAt(spots);
  return { heights, spots, ...climb(heights) };
}

/** Summe der Auf- und Abstiege; ein Richtungswechsel zählt erst ab NOISE. */
export function climb(heights) {
  let up = 0, down = 0, base = heights[0], peak = base, dir = 0;
  for (const h of heights) {
    if (dir === 0) {
      if (Math.abs(h - base) >= NOISE) { dir = Math.sign(h - base); peak = h; }
    } else if ((h - peak) * dir > 0) peak = h;
    else if ((peak - h) * dir >= NOISE) {
      if (dir > 0) up += peak - base; else down += base - peak;
      base = peak; peak = h; dir = -dir;
    }
  }
  if (dir > 0) up += peak - base; else if (dir < 0) down += base - peak;
  return { up, down };
}

const whole = v => String(Math.round(v));

/** Anzeige in `box`; `onSpot(spot | null)` meldet die Stelle, die gerade angezeigt wird. */
export class Profile {
  constructor(box, onSpot) {
    this.box = box;
    this.onSpot = onSpot;
    box.innerHTML = `<p></p><div class="plot" role="slider" tabindex="0" aria-label="Höhenprofil" aria-valuemin="0" aria-valuemax="100">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="area"/><path class="done"/><path class="curve"/></svg>
      <span class="top"></span><span class="low"></span><i class="cursor" hidden></i><b class="dot"></b></div>`;
    for (const name of ['p', '.plot', '.area', '.done', '.curve', '.top', '.low', '.cursor', '.dot']) {
      this[name.replace('.', '')] = box.querySelector(name);
    }
    const read = e => {
      const r = this.plot.getBoundingClientRect();
      this.look((e.clientX - r.left) / r.width);
    };
    this.plot.addEventListener('pointerdown', e => { this.plot.setPointerCapture(e.pointerId); read(e); });
    this.plot.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) read(e); });
    for (const type of ['pointerleave', 'pointercancel', 'blur']) this.plot.addEventListener(type, () => this.look(null));
    this.plot.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') this.look(null); });
    this.plot.addEventListener('keydown', e => {
      const step = { ArrowRight: 0.02, ArrowUp: 0.02, ArrowLeft: -0.02, ArrowDown: -0.02 }[e.key];
      if (!step) return;
      e.preventDefault();
      this.look((this.looking ?? this.share) + step);
    });
  }

  /** Lädt und zeigt das Profil einer Route; null blendet es aus. */
  async show(route) {
    this.look(null);
    this.route = route;
    this.data = null;
    this.share = 0;
    this.box.hidden = !route;
    if (!route) return;
    this.box.classList.remove('failed');
    this.box.classList.add('loading');
    this.p.textContent = 'Höhenprofil wird geladen …';
    try {
      const data = await loadProfile(route);
      if (this.route !== route) return; // inzwischen eine andere gewählt
      this.data = data;
    } catch (err) {
      console.error(err);
      if (this.route !== route) return;
      this.box.classList.add('failed');
      this.p.textContent = 'Das Höhenprofil konnte nicht geladen werden.';
      return;
    }
    this._draw();
  }

  _draw() {
    const { heights } = this.data;
    const low = Math.min(...heights), high = Math.max(...heights), span = Math.max(MIN_SPAN, high - low);
    this.y = h => BOTTOM - (h - low) / span * (BOTTOM - TOP);
    const curve = `M${heights.map((h, i) => `${(i / (heights.length - 1) * 100).toFixed(2)} ${this.y(h).toFixed(2)}`).join('L')}`;
    this.curve.setAttribute('d', curve);
    for (const path of [this.area, this.done]) path.setAttribute('d', `${curve}L100 100L0 100Z`);
    this.top.textContent = `${whole(high)} m`;
    this.low.textContent = `${whole(low)} m`;
    this.top.style.top = `${this.y(high)}%`;
    // Beschriftung auf die Seite, auf der die Kurve Platz lässt
    const mean = part => part.reduce((a, b) => a + b, 0) / part.length, k = Math.ceil(heights.length / 5);
    this.box.classList.toggle('falling', mean(heights.slice(0, k)) > mean(heights.slice(-k)));
    this.box.classList.remove('loading');
    this._text();
    this.at(this.share);
  }

  /** Stelle auf der Route, 0 bis 1: wo die Drohne ist oder man steht. */
  at(share) {
    this.share = share;
    if (!this.data) return;
    this.dot.style.left = `${share * 100}%`;
    this.dot.style.top = `${this.y(this._height(share))}%`;
    this.done.style.clipPath = `inset(0 ${(1 - share) * 100}% 0 0)`;
    if (this.looking === null) this._value(share);
  }

  /** Zeigt Werte zu einer Stelle, solange man auf das Profil zeigt; null beendet das. */
  look(share) {
    const before = this.looking;
    this.looking = share === null || !this.data ? null : Math.max(0, Math.min(1, share));
    this.cursor.hidden = this.looking === null;
    this.box.classList.toggle('looking', this.looking !== null);
    if (this.looking !== null) {
      this.cursor.style.left = `${this.looking * 100}%`;
      this._value(this.looking);
      this.onSpot(this.data.spots[Math.round(this.looking * (this.data.spots.length - 1))]);
    } else if (before !== null) this.onSpot(null);
    if (this.data) this._text();
  }

  _height(share) {
    const { heights } = this.data, u = share * (heights.length - 1), i = Math.min(Math.floor(u), heights.length - 2);
    return heights[i] + (heights[i + 1] - heights[i]) * (u - i);
  }
  _label(share) { return `Kilometer ${(share * this.route.length / 1000).toFixed(1)} · ${whole(this._height(share))} m ü. M.`; }
  _value(share) {
    this.plot.setAttribute('aria-valuenow', Math.round(share * 100));
    this.plot.setAttribute('aria-valuetext', this._label(share));
  }
  _text() {
    const { up, down } = this.data;
    this.p.textContent = this.looking === null ? `${whole(up)} m hinauf · ${whole(down)} m hinunter` : this._label(this.looking);
  }
}
