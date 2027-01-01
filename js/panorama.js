// 3D-Ansicht vom Standpunkt aus, mit eigener Umschau-Steuerung und Beschriftung.
import { AlpineTerrainProvider } from './terrain.js';

import { clearness, cloudLight, createCloudStage, lightAt } from './clouds.js';
import { Drone } from './drone.js';
import { RouteDrone } from './routeDrone.js';
import { ShadowCaster, createShadowMaterial } from './shadow.js';
import { clock, horizonAt } from './sun.js';
import { RouteTrail, trailReady } from './routeTrail.js';
import { addRouteLayer, createTourLayers, shownInFlight, TOURS } from './tours.js';

const Cesium = window.Cesium;
const RAD = Math.PI / 180;
// Ausserhalb liefert SWISSIMAGE Fehler oder weisse Kacheln (West, Süd, Ost, Nord)
const SWISSIMAGE_EXTENT = [5.14, 45.4, 11.47, 48.23];
const link = (url, text) => `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;
const CREDITS = ` © ${link('https://www.swisstopo.admin.ch/', 'swisstopo')}`
  + ` · ${link('https://s2maps.eu', 'Sentinel-2 cloudless')} von ${link('https://eox.at', 'EOX')} (Copernicus Sentinel-Daten 2016)`
  + ` · Gelände Ausland: ${link('https://github.com/tilezen/joerd/blob/master/docs/attribution.md', 'Tilezen/Mapzen')}`
  + ` · Gipfel: © ${link('https://www.openstreetmap.org/copyright', 'OpenStreetMap')}`;
const MIN_FOV = 4, MAX_FOV = 100;
// Von scharf nach flüssig. pixels: Bildpunkte je CSS-Punkt, detail: erlaubter Geländefehler in Bildpunkten
const QUALITY = [
  { pixels: 1.5, msaa: 4, detail: 1.6, shadowPause: 0, clouds: { scale: 0.5, step: 1, blur: 4 } },
  { pixels: 1.2, msaa: 1, detail: 2, shadowPause: 150, clouds: { scale: 0.4, step: 1.5, blur: 4 } },
  { pixels: 1, msaa: 1, detail: 2.6, shadowPause: 300, clouds: { scale: 0.3, step: 2, blur: 5 } },
  { pixels: 0.75, msaa: 1, detail: 3.2, shadowPause: 500, clouds: { scale: 0.3, step: 2.6, blur: 5 } },
];
const AHEAD = 1 / 30; // Anteil der Runde, den eine Videoaufnahme beim Laden vorausschaut
const SLOW_FRAME = 40; // ms; darüber geht die Automatik eine Stufe herunter
// Gibt dem Browser Zeit zum Laden. setTimeout wäre in verdeckten Fenstern auf einmal je Sekunde gebremst.
const breathe = () => new Promise(resolve => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(0);
});
/** Wartet ms Millisekunden, auch in verdeckten Fenstern. */
async function pause(ms) {
  if (!document.hidden) return new Promise(resolve => setTimeout(resolve, ms));
  for (const end = performance.now() + ms; performance.now() < end;) await breathe();
}
const PHONE = matchMedia('(pointer: coarse)').matches;

const withCart = p => ({ ...p, cart: Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.ele) });

export class Panorama {
  constructor(container, canvas, credits) {
    this.canvas = canvas;
    this.view = { heading: 180, pitch: -2, fov: 65 };
    this.position = null;
    this.eye = 2;
    this.ground = 0;
    this.labels = [];
    this.showNames = true;
    this.sun = null; // { date, azimuth, altitude, path, horizon }
    this.shadowGrids = null;
    this.clouds = null;
    this.shadowsDue = false;
    this.drone = null;
    this.route = null; // gewählte Route, der die Drohne folgt
    this.playing = false; // Tagesablauf läuft
    this.dragging = false;
    this.flightHeight = 200; // m über der Route
    this.tempo = 1;
    this.onLanded = () => {}; // nach der Landung auf einer Route, mit dem neuen Standort
    this.onDrone = () => {}; // wird bei Start und Ende des Drohnenflugs gerufen
    this.onViewChange = () => {};

    this.videoTime = null; // ms im Video, solange eines entsteht
    this.draft = false; // Videobild wartet noch auf Gelände
    this.container = container;

    this.widget = new Cesium.CesiumWidget(container, {
      baseLayer: false,
      creditContainer: credits,
      requestRenderMode: true,
      useBrowserRecommendedResolution: false,
    });
    const { scene } = this.widget;
    this.scene = scene;
    scene.screenSpaceCameraController.enableInputs = false;
    scene.screenSpaceCameraController.enableCollisionDetection = false;
    scene.globe.baseColor = Cesium.Color.fromCssColorString('#8d9a86');
    scene.globe.tileCacheSize = PHONE ? 150 : 400;
    scene.globe.depthTestAgainstTerrain = true;
    scene.fog.enabled = false; // würde ferne Berge weglassen
    scene.sun.show = scene.moon.show = false;
    this.widget.clock.shouldAnimate = false;
    scene.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
      url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
      maximumLevel: 13,
    }));
    scene.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
      url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
      minimumLevel: 8,
      maximumLevel: 19,
      rectangle: Cesium.Rectangle.fromDegrees(...SWISSIMAGE_EXTENT),
    }));
    this.photos = [0, 1].map(i => scene.imageryLayers.get(i));
    this.tours = createTourLayers(scene);
    this.toursOn = {}; // gewünschte Ebenen; im Routenflug sind sie verborgen
    this.trail = null; // Zeichnung der Route im Flug
    const sources = Object.assign(document.createElement('span'), { innerHTML: CREDITS });
    this.tourCredits = document.createElement('span');
    sources.append(this.tourCredits);
    credits.append(sources);
    // Cesium füllt alle Textureinheiten mit Luftbildern und vergisst die des Materials: eine freihalten
    Cesium.ContextLimits._maximumTextureImageUnits -= 1;
    scene.globe.material = createShadowMaterial();
    this.shadeReady = false;
    this.caster = new ShadowCaster(image => {
      const u = scene.globe.material.uniforms;
      u.shadeMap = image;
      this.shadeReady = true;
      if (this.sun) u.shadeOn = 1;
      scene.requestRender();
    });
    this.cloudValues = {
      eyeToLocal: new Cesium.Matrix4(), sunDir: new Cesium.Cartesian3(0, 0, 1), sunColor: new Cesium.Cartesian3(),
      skyColor: new Cesium.Cartesian3(), drift: 0, rainHaze: 0, groundFog: new Cesium.Cartesian2(),
    };
    this.cloudStage = createCloudStage(scene, this.cloudValues);
    scene.canvas.style.imageRendering = 'auto'; // Cesium vergrössert sonst mit harten Pixeln
    this.setQuality('auto');
    scene.preRender.addEventListener(() => { this._followGround(); this._updateLocalFrame(); this._updateShadows(); });
    scene.postRender.addEventListener(() => { this._drawOverlay(); this._watchSpeed(); });
    new ResizeObserver(() => this._resize()).observe(canvas);
    this._resize();
    this._bindInput();
  }

  async init() {
    this.scene.terrainProvider = await AlpineTerrainProvider.create();
  }

  /** 'auto', 'sharp' oder 'smooth'. Automatisch wird nur am Handy heruntergestuft. */
  setQuality(mode) {
    this.auto = mode === 'auto' && PHONE;
    this._useLevel(mode === 'smooth' ? 2 : mode === 'auto' && PHONE ? 1 : 0);
  }

  /** Ob ein Video schnell statt in bester Qualität entstehen soll: am Handy und bei «flüssig». */
  get fastVideo() { return this.auto || this.level > 0; }

  _useLevel(level) {
    this.level = level;
    const q = QUALITY[level], { scene, widget } = this, dpr = window.devicePixelRatio;
    widget.resolutionScale = Math.min(dpr, q.pixels) / dpr;
    scene.msaaSamples = q.msaa;
    scene.postProcessStages.fxaa.enabled = q.msaa === 1; // günstigere Kantenglättung
    scene.globe.maximumScreenSpaceError = q.detail;
    this.caster.pause = q.shadowPause;
    this.overlayScale = Math.min(dpr, level ? 2 : 3); // Beschriftung bleibt scharf
    this._resize();
    this.cloudStage.setQuality(q.clouds);
    this.frames = [];
    scene.requestRender();
  }

  /** Geht eine Stufe herunter, wenn Bilder in Bewegung dauerhaft zu langsam kommen. */
  _watchSpeed() {
    const now = performance.now(), gap = now - this.lastFrame;
    this.lastFrame = now;
    if (!this.auto || this.level === QUALITY.length - 1) return;
    // Beim Ziehen sind lange Abstände Pausen, sonst wird laufend gezeichnet. Über 2 s war die Seite verdeckt.
    const longest = this.drone || this.playing ? 2000 : this.dragging ? 300 : 0;
    if (!(gap < longest)) { this.frames = []; return; }
    this.frames.push(gap);
    // Entscheidet nach 40 Bildern, bei sehr langsamen Geräten schon nach 4 Sekunden
    const count = this.frames.length;
    if (count < 40 && (count < 5 || this.frames.reduce((x, y) => x + y) < 4000)) return;
    const median = this.frames.sort((x, y) => x - y)[count >> 1];
    this.frames = [];
    if (median > SLOW_FRAME) this._useLevel(this.level + 1);
  }

  // tilesLoaded ist auch wahr, bevor überhaupt etwas angefordert wurde
  get loading() { return !this.scene.globe.tilesLoaded || !this.hasGround; }
  /** Tiefster Boden im Umkreis von 24 km, null solange unbekannt. */
  get lowestGround() {
    const g = this.shadowGrids?.[1];
    if (!g) return null;
    g.lowest ??= g.h.reduce((a, b) => Math.min(a, b), Infinity);
    return g.lowest;
  }
  get altitude() { return this.ground + this.eye; }

  async startDrone() {
    const { position, route } = this;
    const [drone, ready] = await Promise.all(route
      ? [RouteDrone.create(route, position, this.view), trailReady(this.scene)] : [Drone.create(position, this.view)]);
    if (this.position !== position || this.route !== route || this.drone) return; // inzwischen anderer Standort
    if (route) { drone.rise(this.flightHeight); drone.tempo = this.tempo; }
    this.drone = drone;
    if (ready) this.trail = new RouteTrail(this.scene, drone);
    this._showTours();
    // Beim Laden liegt dort vorübergehend viel zu tiefes Gelände: dann gilt die erwartete Höhe
    if (Math.abs(this.ground - this.expected) > 40) this.ground = this.expected;
    drone.labels = drone.labels?.map(withCart);
    const fov = drone.start.fov;
    for (const p of this.labels) p.clear = undefined;
    this.onDrone(true);
    let last = performance.now();
    const frame = now => {
      if (this.drone !== drone) return;
      if (this.videoTime !== null) { last = now; requestAnimationFrame(frame); return; }
      const dt = Math.max(0, Math.min(now - last, 200)) / 1000;
      last = now;
      if (!drone.step(dt)) {
        const { landed } = drone;
        this._endDrone();
        if (landed) { // auf der Route gelandet: dort stehen bleiben
          this.position = { lat: landed.lat, lon: landed.lon };
          this.ground = this.expected = landed.ground;
        }
        this._apply();
        if (landed) this.onLanded(landed);
        return;
      }
      this.view.fov = fov + (this._flightFov() - fov) * drone.progress;
      this._apply();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** Beschriftung im Flug: einer Route entlang die Gipfel daneben, dazu die fernen vom Ausgangspunkt. */
  get _flightLabels() {
    const own = this.drone?.labels;
    return own ? [...own, ...this.labels.filter(p => p.distance > 25000)] : this.labels;
  }

  /** Bildwinkel im Flug; im Hochformat enger, sonst wäre der Gipfel winzig. */
  _flightFov() {
    return Math.min(60, 2 * Math.atan(Math.tan(37 * RAD) * this.width / this.height) / RAD);
  }

  /**
   * Fliegt eine ganze Runde Bild für Bild und liefert je Bild die Zeichenflächen [Landschaft, Beschriftung].
   * Sie müssen sofort kopiert werden. Danach fliegt die Drohne normal weiter.
   */
  async *orbitFrames({ width, height, scale, quality, count, fps, signal }) {
    if (!this.drone) await this.startDrone();
    const { drone, scene, widget, container, canvas, level, auto } = this;
    if (!drone) throw new Error('Drohne konnte nicht starten');
    signal.throwIfAborted();
    const cache = scene.globe.tileCacheSize;
    const w = width / scale, h = height / scale; // scale bestimmt, wie gross die Beschriftung wirkt
    try {
      this.videoTime = 0;
      for (const p of this._flightLabels) p.checked = undefined; // andere Zeitrechnung
      widget.useDefaultRenderLoop = false;
      Object.assign(drone, { progress: 1, landing: false, held: false });
      // Feste Grösse unabhängig vom Fenster, zur Ansicht verkleinert eingepasst
      const pane = container.parentElement, k = Math.min(pane.clientWidth / w, pane.clientHeight / h);
      for (const el of [container, canvas]) {
        Object.assign(el.style, {
          inset: 'auto', width: `${w}px`, height: `${h}px`, transformOrigin: '0 0', transform: `scale(${k})`,
          left: `${(pane.clientWidth - w * k) / 2}px`, top: `${(pane.clientHeight - h * k) / 2}px`,
        });
      }
      this._useLevel(quality);
      scene.globe.tileCacheSize = quality ? 400 : 1500; // Platz für aktuelles und vorausgeladenes Gelände
      this.auto = false;
      widget.resolutionScale = scale / window.devicePixelRatio;
      this.overlayScale = scale;
      this._resize();
      widget.resize();
      this.view.fov = this._flightFov();
      const from = drone.mark;
      const flyTo = share => { drone.seek(from, share); this._apply(); };
      const draw = () => {
        scene.requestRender();
        scene.render(widget.clock.currentTime);
        signal.throwIfAborted();
        if (this.drone !== drone) throw new Error('Flug wurde beendet');
        return scene.globe.tilesLoaded; // wahr, wenn für dieses Bild nichts gefehlt hat
      };
      // Entwürfe sieht niemand: Sie bringen Cesium dazu, Gelände zu laden, und lassen die aufwendigen Wolken weg
      const draft = share => {
        this.cloudStage.draft = this.draft = true;
        flyTo(share);
        const ready = draw();
        this.cloudStage.draft = this.draft = false;
        return ready;
      };
      for (let i = 0; i < count; i++) {
        this.videoTime = i * 1000 / fps;
        const share = i / count;
        if (i % 8 === 0) await breathe(); // damit «Abbrechen» und die Anzeige reagieren
        if (i % 2) draft(share + AHEAD); // lädt schon, was bald ins Bild kommt
        flyTo(share);
        // Erst wenn alles Gelände für dieses Bild da ist; nach einer Weile auch so, falls eine Kachel fehlt
        const patience = performance.now() + (i ? 4000 : 30000);
        if (!draw() || !i) {
          let stuck = performance.now() + 1500;
          do {
            await pause(10);
            if (performance.now() < stuck) draft(share + AHEAD);
            else if (stuck > 0) {
              // Vielleicht verdrängen sich die beiden Gelände: mehr Platz, und dieses Bild allein fertig laden
              scene.globe.tileCacheSize = Math.min(2000, scene.globe.tileCacheSize + 200);
              stuck = 0;
            }
          } while (!draft(share) && performance.now() < patience);
          flyTo(share);
          draw();
        }
        // Ab hier keine Pause mehr: Der Browser leert die Zeichenfläche, sobald er sie angezeigt hat
        yield [scene.canvas, canvas];
      }
      drone.mark = from;
    } finally {
      this.cloudStage.draft = this.draft = false;
      this.videoTime = null;
      for (const p of this._flightLabels) p.checked = undefined;
      for (const el of [container, canvas]) el.removeAttribute('style');
      scene.globe.tileCacheSize = cache;
      this._useLevel(level);
      this.auto = auto;
      this._resize();
      widget.useDefaultRenderLoop = true;
    }
  }

  _endDrone() {
    if (!this.drone) return;
    this.view.fov = this.drone.start.fov;
    this.drone = this.pose = null;
    this.trail?.destroy();
    this.trail = null;
    this._showTours();
    for (const p of this.labels) p.hidden = p.checked = undefined;
    this.checkedFov = undefined;
    for (const p of this.labels) p.clear = undefined;
    this.onDrone(false);
  }

  goTo(pos, groundHeight) {
    this._endDrone();
    this.position = { ...pos };
    this.ground = this.expected = groundHeight;
    this.hasGround = false;
    this.labels = [];
    this.setShadowGrids(null);
    this._apply();
  }

  setEye(m) { this.eye = m; this.checkedFov = undefined; this._apply(); }
  setLabels(peaks) {
    this.labels = peaks.map(withCart);
    this.scene.requestRender();
  }
  /** Licht und Sonnenbahn; null zeigt das Luftbild gleichmässig hell. */
  setSun(sun) {
    const { scene } = this;
    this.sun = sun;
    this.shadowsDue = true;
    scene.globe.enableLighting = scene.sun.show = !!sun;
    for (const layer of this.photos) { // im Foto eingebrannte Schatten aufhellen
      layer.gamma = sun ? 1.6 : 1;
      layer.saturation = sun ? 1.2 : 1;
    }
    if (sun) {
      this.widget.clock.currentTime = Cesium.JulianDate.fromDate(sun.date);
      // Streulicht des Himmels: tagsüber kräftig, in der Dämmerung bis -8° ausklingend
      const day = Math.max(0, Math.min(1, (sun.altitude + 8) / 18));
      // Unter Wolken wird aus direktem Licht Streulicht, Schatten verblassen
      const direct = this.clouds ? lightAt(this.clouds, this.altitude) : 1;
      scene.globe.vertexShadowDarkness = 0.1 + 0.32 * day + 0.16 * day * (1 - direct);
      scene.globe.lambertDiffuseMultiplier = 0.95 * direct;
      // Sonst schimmert der helle Himmel an den Kreten durch die Wolken
      scene.skyAtmosphere.brightnessShift = -0.35 * (1 - direct);
      Object.assign(this.cloudValues, cloudLight(sun));
    } else {
      scene.skyAtmosphere.brightnessShift = 0;
    }
    scene.requestRender();
  }
  /** Wege oder Touren (id aus tours.js) aufs Gelände zeichnen. */
  setTour(id, on) {
    this.toursOn[id] = on;
    this._showTours();
  }
  _showTours() {
    const along = Boolean(this.drone?.route);
    for (const id in this.tours) this.tours[id].show = Boolean(this.toursOn[id]) && (!along || shownInFlight(id));
    if (this.routeLayer) this.routeLayer.show = !this.trail;
    this._creditTours();
  }
  /** Route aus routes.js hervorheben und als Flugweg vormerken; null hebt sie auf. */
  setRoute(route) {
    if (this.routeLayer) this.scene.imageryLayers.remove(this.routeLayer);
    this.route = route;
    this.routeLayer = route && addRouteLayer(this.scene, route.line);
    this._creditTours();
  }
  _creditTours() {
    const shown = TOURS.filter(t => this.tours[t.id].show).map(t => t.credit);
    const used = [...new Set(this.route ? [...shown, this.route.credit] : shown)].filter(Boolean);
    this.tourCredits.textContent = used.length ? ` · Touren: © ${used.join(', ')}` : '';
    this.scene.requestRender();
  }
  /** Ohne Luftbild bleibt ein helles Relief, auf dem Licht und Schatten am klarsten sind. */
  setPhoto(on) {
    for (const layer of this.photos) layer.show = on;
    this.scene.globe.baseColor = Cesium.Color.fromCssColorString(on ? '#8d9a86' : '#f2efe8');
    this.scene.requestRender();
  }

  /** Wolkenzustand aus clouds.js oder null; rainHaze und groundFog sind Dichten je Meter. Vor setSun aufrufen. */
  setClouds(clouds, { rainHaze = 0, groundFog = 0 } = {}) {
    this.clouds = clouds;
    const v = this.cloudValues;
    v.rainHaze = rainHaze;
    v.groundFog = new Cesium.Cartesian2(groundFog, this.ground + 200);
    this.cloudStage.stage.enabled = !!clouds && (clouds.any || rainHaze > 0 || groundFog > 0);
    if (clouds) {
      v.drift = clouds.drift;
      this.cloudStage.setMap(clouds.map);
    }
    for (const p of this.labels) p.clear = undefined;
    this.scene.requestRender();
  }

  _updateLocalFrame() {
    if (!this.position) return;
    const { lat, lon } = this.position, m = this.cloudValues.eyeToLocal;
    Cesium.Matrix4.inverseTransformation(Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lon, lat)), m);
    Cesium.Matrix4.multiplyTransformation(m, this.scene.camera.inverseViewMatrix, m);
  }

  setShadowGrids(grids) {
    this.shadowGrids = grids;
    this.shadeReady = false;
    this.caster.setGrids(grids);
    this.shadowsDue = true;
    this.scene.requestRender();
  }

  _updateShadows() {
    const { scene, sun, shadowGrids: grids } = this, u = scene.globe.material.uniforms;
    if (this.shadowsDue) { // höchstens einmal je Bild, auch wenn der Zeitregler schneller läuft
      this.shadowsDue = false;
      u.shadeOn = sun && grids ? 1 : 0;
      if (u.shadeOn) {
        u.skyLight = scene.globe.vertexShadowDarkness;
        u.sunStrength = scene.globe.lambertDiffuseMultiplier;
        u.shadeOutside = sun.altitude < 0 ? 1 : 0;
        u.shadeAll = sun.altitude < -2.5 ? 1 : 0; // dann ist auch auf den Gipfeln die Sonne weg
        if (!u.shadeAll) {
          if (!this.shadeReady) u.shadeOn = 0; // noch kein Bild für diesen Standort
          this.caster.cast(sun);
        }
      }
    }
    if (u.shadeOn) {
      u.eyeToLocal = Cesium.Matrix4.toArray(this.cloudValues.eyeToLocal);
    }
  }
  setShowNames(on) { this.showNames = on; this.scene.requestRender(); }

  /** Höchster Punkt des geladenen Geländes im Umkreis (m); null, falls noch nichts geladen ist. */
  highestNear(radius) {
    const { lat, lon } = this.position;
    const step = radius / 10, mLat = 111320, mLon = mLat * Math.cos(lat * RAD);
    let best = null;
    for (let y = -radius; y <= radius; y += step) for (let x = -radius; x <= radius; x += step) {
      if (x * x + y * y > radius * radius) continue;
      const p = { lat: lat + y / mLat, lon: lon + x / mLon };
      const h = this.groundAt(p);
      if (h !== undefined && (!best || h > best.height)) best = { ...p, height: h };
    }
    return best;
  }

  groundAt(p) {
    return this.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(p.lon, p.lat));
  }

  // Mit jeder feineren Kachel ändert sich die Bodenhöhe: Kamera nachführen.
  // Im Flug nur kleine Änderungen: Gerät das Ziel aus dem Bild, liegt dort vorübergehend grobes Gelände.
  _followGround() {
    if (!this.position) return;
    const h = this.groundAt(this.position);
    if (h === undefined) return;
    this.hasGround = true;
    if (this.videoTime !== null) return; // sonst wackelt das Bild
    if (this.drone && Math.abs(h - this.expected) > 40) return;
    if (Math.abs(h - this.ground) > 0.05) {
      this.ground = h;
      this._apply();
    }
  }

  _apply() {
    if (!this.position) return;
    const { view, scene } = this;
    let place = { ...this.position, altitude: this.altitude };
    if (this.drone) {
      place = this.pose = this.drone.pose(this.ground, this.eye);
      if (this.trail) {
        const { spot } = this.drone;
        this.trail.update(this.drone.at, spot, this.groundAt(spot) ?? spot.ground);
      }
      // Das gezeichnete Gelände kann vom Höhenmodell der Bahn abweichen
      const floor = this.groundAt(place);
      if (floor !== undefined) place.altitude = Math.max(place.altitude, floor + this.eye + 40 * place.level);
      view.heading = place.heading;
      // Ziel etwas über die Bildmitte, unten liegen die Bedienfelder. Im Video dafür mehr Horizont.
      view.pitch = place.pitch + (this.videoTime === null ? -5 : 4) * place.level;
    }
    view.heading = (view.heading % 360 + 360) % 360;
    view.pitch = Math.max(-89, Math.min(89, view.pitch));
    view.fov = Math.max(MIN_FOV, Math.min(MAX_FOV, view.fov));
    const frustum = scene.camera.frustum;
    frustum.near = 0.5;
    // Cesium bezieht fov auf die längere Seite, view.fov ist immer horizontal
    const aspect = this.width / this.height;
    const tanH = Math.tan(view.fov * RAD / 2);
    frustum.fov = 2 * Math.atan(aspect >= 1 ? tanH : tanH / aspect);
    scene.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(place.lon, place.lat, place.altitude),
      orientation: { heading: view.heading * RAD, pitch: view.pitch * RAD, roll: 0 },
    });
    scene.requestRender();
    if (!this.draft) this.onViewChange();
  }

  _resize() {
    const dpr = this.overlayScale;
    this.width = this.canvas.clientWidth || 1;
    this.height = this.canvas.clientHeight || 1;
    this.canvas.width = this.width * dpr;
    this.canvas.height = this.height * dpr;
    this._apply();
  }

  _zoom(factor) {
    if (this.drone) this.drone.zoom(factor);
    else this.view.fov *= factor;
    this._apply();
  }
  /** Dreht den Blick; im Drohnenflug bewegt sich stattdessen die Drohne um das Ziel. */
  _turn(right, up) {
    if (this.drone) {
      this.drone.orbit(right);
      this.drone.raise(-up);
    } else {
      this.view.heading += right;
      this.view.pitch += up;
    }
    this._apply();
  }

  _bindInput() {
    const c = this.canvas, pointers = new Map();
    const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.dragging = true;
      if (this.drone) this.drone.held = true;
    });
    c.addEventListener('pointermove', e => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const before = pointers.size === 2 ? spread() : 0;
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      last.x = e.clientX; last.y = e.clientY;
      if (pointers.size === 1) {
        const k = this.view.fov / this.width;
        this._turn(-dx * k, dy * k);
      } else if (before) {
        this._zoom(before / Math.max(1, spread()));
      }
    });
    for (const t of ['pointerup', 'pointercancel']) c.addEventListener(t, e => {
      pointers.delete(e.pointerId);
      if (!pointers.size) this.dragging = false;
      if (this.drone && !pointers.size) this.drone.held = false;
    });
    c.addEventListener('wheel', e => { e.preventDefault(); this._zoom(Math.exp(Math.sign(e.deltaY) * 0.12)); }, { passive: false });
    c.addEventListener('keydown', e => {
      const s = this.view.fov / 12;
      const act = {
        ArrowLeft: () => this._turn(-s, 0), ArrowRight: () => this._turn(s, 0),
        ArrowUp: () => this._turn(0, s), ArrowDown: () => this._turn(0, -s),
        '+': () => this._zoom(1 / 1.15), '-': () => this._zoom(1.15),
      }[e.key];
      if (act) { e.preventDefault(); act(); }
    });
  }

  _drawOverlay() {
    if (this.draft) return;
    const ctx = this.canvas.getContext('2d');
    const dpr = this.overlayScale;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    if (!this.position) return;
    if (this.sun) this._drawSunPath(ctx);
    if (this.showNames) this._drawPeaks(ctx);
    this._drawCompass(ctx);
  }

  _drawSunPath(ctx) {
    const { path, horizon } = this.sun, cam = this.scene.camera;
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(cam.positionWC);
    const project = p => {
      const a = p.azimuth * RAD, h = p.altitude * RAD;
      const local = new Cesium.Cartesian3(Math.cos(h) * Math.sin(a) * 1e6, Math.cos(h) * Math.cos(a) * 1e6, Math.sin(h) * 1e6);
      const world = Cesium.Matrix4.multiplyByPoint(enu, local, local);
      const v = Cesium.Cartesian3.subtract(world, cam.positionWC, new Cesium.Cartesian3());
      if (Cesium.Cartesian3.dot(v, cam.directionWC) < 1e5) return null;
      return Cesium.SceneTransforms.worldToWindowCoordinates(this.scene, world);
    };
    const pts = path.map(p => ({ ...p, s: p.altitude > -6 ? project(p) : null,
      free: p.altitude > (horizon && !this.drone ? horizonAt(horizon, p.azimuth) : 0) }));
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = '#ffd75e';
    ctx.lineWidth = 2;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (!a.s || !b.s) continue;
      // hinter dem Gelände nur gestrichelt andeuten
      const free = a.free && b.free;
      ctx.globalAlpha = free ? 0.95 : 0.45;
      if (!free && i % 2) continue;
      ctx.beginPath(); ctx.moveTo(a.s.x, a.s.y); ctx.lineTo(b.s.x, b.s.y); ctx.stroke();
    }
    ctx.font = '600 13px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#14202bd9';
    for (const p of pts) {
      if (p.minute % 60 || p.minute === 1440 || !p.s) continue;
      ctx.globalAlpha = p.free ? 1 : 0.6;
      ctx.beginPath(); ctx.arc(p.s.x, p.s.y, 3.5, 0, 2 * Math.PI); ctx.fill();
      ctx.strokeText(clock(p.minute), p.s.x, p.s.y - 10);
      ctx.fillText(clock(p.minute), p.s.x, p.s.y - 10);
    }
    ctx.restore();
  }

  _drawCompass(ctx) {
    const { heading, fov } = this.view, f = this.width / 2 / Math.tan(fov * RAD / 2);
    ctx.fillStyle = '#14202bd9';
    ctx.fillRect(0, 0, this.width, 34);
    ctx.fillStyle = ctx.strokeStyle = '#fff';
    ctx.textAlign = 'center';
    const step = fov > 50 ? 15 : fov > 20 ? 5 : 1;
    const names = { 0: 'N', 45: 'NO', 90: 'O', 135: 'SO', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let a = Math.ceil((heading - fov / 2) / step) * step; a <= heading + fov / 2; a += step) {
      const x = this.width / 2 + f * Math.tan((a - heading) * RAD);
      const deg = (a % 360 + 360) % 360;
      ctx.font = names[deg] ? '700 15px "Segoe UI", sans-serif' : '12px "Segoe UI", sans-serif';
      ctx.fillText(names[deg] ?? `${deg}°`, x, 20);
      ctx.fillRect(x - 0.5, 27, 1, 7);
    }
  }

  /** true/false, sobald am gezeichneten Gelände geprüft; undefined, solange es noch lädt. */
  _isVisible(p, deadline) {
    if (p.seen !== undefined) return p.seen;
    if (this.loading || performance.now() > deadline) return undefined;
    const cam = this.scene.camera.positionWC;
    const top = Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.ele + 10);
    const dir = Cesium.Cartesian3.subtract(top, cam, top);
    Cesium.Cartesian3.normalize(dir, dir);
    const hit = this.scene.globe.pick(new Cesium.Ray(cam, dir), this.scene);
    p.seen = !hit || Cesium.Cartesian3.distance(hit, cam) > p.distance - Math.max(200, p.distance * 0.015);
    return p.seen;
  }

  /** Verdeckung im Flug; je Gipfel nur alle paar Zehntelsekunden neu gerechnet. */
  _isHidden(p) {
    const now = this.videoTime ?? performance.now();
    if (!(now < p.checked)) {
      p.hidden = this.drone.hides(this.pose, p);
      p.checked = now + 300 + Math.random() * 200;
    }
    return p.hidden;
  }

  _drawPeaks(ctx) {
    // Beim Zoomen wird das Gelände feiner: Ergebnisse neu prüfen
    if (!this.drone && !(Math.abs(Math.log(this.view.fov / this.checkedFov)) < 0.5)) {
      this.checkedFov = this.view.fov;
      for (const p of this.labels) p.seen = undefined;
    }
    const deadline = performance.now() + 12;
    let open = false;
    const cam = this.scene.camera, v = new Cesium.Cartesian3(), placed = [];
    ctx.font = '600 13px "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';
    let labels = this._flightLabels;
    if (this.pose?.level > 0.3 && this.position.name && !this.drone.route) {
      const { lat, lon, name } = this.position, ele = Math.round(this.ground);
      labels = [{ name, ele, clear: 1, target: true, cart: Cesium.Cartesian3.fromDegrees(lon, lat, ele) }, ...labels];
    }
    for (const p of labels) {
      Cesium.Cartesian3.subtract(p.cart, cam.positionWC, v);
      if (Cesium.Cartesian3.dot(v, cam.directionWC) <= 0) continue;
      const s = Cesium.SceneTransforms.worldToWindowCoordinates(this.scene, p.cart);
      if (!s || s.x < 0 || s.x > this.width || s.y < 60 || s.y > this.height) continue;
      if (placed.some(q => Math.abs(q.x - s.x) < (q.target ? 60 : 24) && Math.abs(q.y - s.y) < 190)) continue;
      // Im Flug lädt ständig Gelände nach, darum dort am Höhenmodell statt am Bild prüfen
      const seen = this.pose ? p.target || (p.seen !== false && !this._isHidden(p)) : this._isVisible(p, deadline);
      if (seen === undefined) open = true;
      if (!seen) continue;
      placed.push({ x: s.x, y: s.y, target: p.target });
      if (placed.length > 60) break;
      // Gipfel hinter Wolken nur schwach anschreiben
      p.clear ??= this.clouds ? clearness(this.clouds, this.pose?.altitude ?? this.altitude, p.ele, p.distance) : 1;
      ctx.globalAlpha = 0.35 + 0.65 * p.clear;
      const top = s.y - 30;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#fff';
      ctx.beginPath(); ctx.moveTo(s.x, s.y - 2); ctx.lineTo(s.x, top); ctx.stroke();
      ctx.save();
      ctx.translate(s.x + 3, top - 3);
      ctx.rotate(-55 * RAD);
      const text = `${p.name}  ${p.ele} m`;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#14202bd9';
      ctx.strokeText(text, 0, 0);
      ctx.fillStyle = '#fff';
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    if (open && !this.loading) requestAnimationFrame(() => this.scene.requestRender());
  }
}
