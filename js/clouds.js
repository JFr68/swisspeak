// Wolken und Nebel: Bewölkung je Höhenstufe aus der Prognose, im Panorama als Volumen gezeichnet.
const Cesium = window.Cesium;
const RAD = Math.PI / 180;
const R = 6371000;
const PRESSURES = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250];
const SPACING = 35000;  // Abstand der 3 × 3 Prognosepunkte in m
const ROWS = 64, TOP = 12800, ROW = TOP / ROWS;
const NOISE = 256;

/** Bewölkungsprofile für 3 × 3 Punkte rund um den Standort, 7 Tage stündlich. */
export async function loadClouds({ lat, lon }) {
  const lats = [], lons = [];
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    lats.push((lat + j * SPACING / R / RAD).toFixed(3));
    lons.push((lon + i * SPACING / R / RAD / Math.cos(lat * RAD)).toFixed(3));
  }
  const query = new URLSearchParams({
    latitude: lats.join(','), longitude: lons.join(','), timezone: 'Europe/Zurich', forecast_days: 7,
    hourly: PRESSURES.flatMap(p => [`cloud_cover_${p}hPa`, `geopotential_height_${p}hPa`]).join(','),
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`);
  if (!res.ok) throw new Error(`Wolkendaten: ${res.status}`);
  const sites = (await res.json()).map(s => s.hourly);
  const index = new Map(sites[0].time.map((t, i) => [t, i]));
  return { sites, index, loaded: Date.now() };
}

/** Bewölkung (0–1) eines Punkts auf festen Höhenzeilen für eine Stunde. */
function column(hourly, i) {
  const levels = PRESSURES
    .map(p => ({ h: hourly[`geopotential_height_${p}hPa`][i], c: hourly[`cloud_cover_${p}hPa`][i] }))
    .filter(l => l.h != null && l.c != null);
  const out = new Float32Array(ROWS);
  if (levels.length < 2) return out;
  for (let r = 0, k = 0; r < ROWS; r++) {
    const h = (r + 0.5) * ROW;
    while (k < levels.length - 2 && h > levels[k + 1].h) k++;
    const a = levels[k], b = levels[k + 1];
    const t = Math.max(0, Math.min(1, (h - a.h) / (b.h - a.h)));
    // Kleine Werte sind im Bild nicht von Dunst zu unterscheiden: weglassen
    const c = (a.c + (b.c - a.c) * t) / 100;
    out[r] = h > levels.at(-1).h + 500 || c < 0.08 ? 0 : c;
  }
  return out;
}

const thickness = h => h > 6500 ? 0.08 : 1; // Schleierwolken lassen fast alles Licht durch

/** Anteil des Sonnenlichts, der durch die Wolken über einer Zeile noch ankommt. */
function lightProfile(cover) {
  const out = new Float32Array(ROWS);
  for (let r = ROWS - 1, tau = 0; r >= 0; r--) {
    const own = cover[r] ** 2 * thickness((r + 0.5) * ROW) * ROW / 600;
    out[r] = Math.exp(-(tau + own / 2));
    tau += own;
  }
  return out;
}

const newCanvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const map = newCanvas(9, ROWS);

/** Wolkenzustand für einen Zeitpunkt oder null, wenn die Prognose ihn nicht abdeckt. */
export function cloudsAt(data, day, minute) {
  const key = h => `${day}T${String(h).padStart(2, '0')}:00`;
  const hour = Math.floor(minute / 60), a = data.index.get(key(hour));
  if (a === undefined) return null;
  const b = Math.min(a + 1, data.index.size - 1), f = minute / 60 - hour;
  const covers = data.sites.map(s => {
    const p = column(s, a), q = column(s, b);
    return p.map((v, r) => v * (1 - f) + q[r] * f);
  });
  const lights = covers.map(lightProfile);
  const image = new ImageData(9, ROWS);
  covers.forEach((cover, s) => {
    for (let r = 0; r < ROWS; r++) {
      image.data.set([cover[r] * 255, lights[s][r] * 255, 0, 255], ((ROWS - 1 - r) * 9 + s) * 4);
    }
  });
  map.getContext('2d').putImageData(image, 0, 0);
  // Die Wolken ziehen mit der gewählten Zeit von West nach Ost, langsamer als in Wirklichkeit:
  // Beim Tagesablauf würden sie sonst nur noch flackern
  const drift = (Date.parse(`${day}T00:00:00Z`) / 1000 + minute * 60) * 1.5 % 1170000;
  return { map, cover: covers[4], light: lights[4], drift, any: covers.some(c => c.some(v => v > 0)) };
}

const row = h => Math.max(0, Math.min(ROWS - 1, Math.floor(h / ROW)));
export const coverAt = (clouds, h) => clouds.cover[row(h)];
export const lightAt = (clouds, h) => clouds.light[row(h)];

/** Geschätzte Durchsicht (0–1) zwischen zwei Höhen über eine Strecke, für die Beschriftung. */
export function clearness(clouds, from, to, d) {
  let tau = 0;
  const n = 40;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const h = from + (to - from) * t - d * d * t * (1 - t) / (2 * R);
    const c = coverAt(clouds, h);
    tau += (c > 0.7 ? c : c * 0.15) * (h > 6500 ? 0.0002 : 0.002) * d / n;
  }
  return Math.exp(-tau);
}

/** Kurzbeschreibung der Lage am Standort. lowest = tiefster Boden der Umgebung. */
export function describeClouds(clouds, altitude, lowest) {
  const { cover } = clouds, here = row(altitude), dense = r => cover[r] >= 0.8;
  const height = r => `${Math.round(r * ROW / 100) * 100} m`;
  if (dense(here)) return 'Standort vermutlich in den Wolken';
  const out = [];
  let r = here;
  while (r >= 0 && !dense(r)) r--;
  if (r >= 0 && (r + 1) * ROW > lowest + 150) out.push(`Wolkenmeer unter dir bis rund ${height(r + 1)}`);
  r = here;
  while (r < ROWS && !dense(r)) r++;
  if (r < ROWS) out.push(r * ROW > 6000 ? 'hohe Wolken über dem ganzen Himmel' : `geschlossene Wolkendecke ab rund ${height(r)}`);
  return out.join(', ');
}

// Kachelbares Rauschen; der eine Pixel Rand verhindert Nähte beim Filtern
function noiseCanvas() {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const channel = base => {
    const out = new Float32Array(NOISE * NOISE);
    for (let cells = base, amp = 0.5; cells <= 64; cells *= 2, amp /= 2) {
      const grid = Float32Array.from({ length: cells * cells }, random);
      for (let y = 0; y < NOISE; y++) for (let x = 0; x < NOISE; x++) {
        const u = x / NOISE * cells, v = y / NOISE * cells, i = Math.floor(u), j = Math.floor(v);
        const s = t => t * t * (3 - 2 * t), a = s(u - i), b = s(v - j);
        const g = (p, q) => grid[(q % cells) * cells + p % cells];
        out[y * NOISE + x] += amp * ((g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b)
          + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b);
      }
    }
    // Rang statt Wert: So bedeckt die Schwelle c auch wirklich den Anteil c
    const order = Array.from(out.keys()).sort((p, q) => out[p] - out[q]);
    order.forEach((k, i) => { out[k] = i / order.length; });
    return out;
  };
  const channels = [channel(4), channel(5), channel(8)], S = NOISE + 2;
  const canvas = newCanvas(S, S), image = new ImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const k = ((y + NOISE - 1) % NOISE) * NOISE + (x + NOISE - 1) % NOISE;
    image.data.set([...channels.map(c => c[k] * 255), 255], (y * S + x) * 4);
  }
  canvas.getContext('2d').putImageData(image, 0, 0);
  return canvas;
}

const MARCH = `
uniform sampler2D depthTexture;
uniform sampler2D cloudMap;
uniform sampler2D noiseMap;
uniform mat4 eyeToLocal;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform vec3 skyColor;
uniform float drift;
uniform float coarse; // 1 = volle Qualität, grösser = längere Schritte
uniform float rainHaze;
uniform vec2 groundFog; // Dichte, Obergrenze
in vec2 v_textureCoordinates;

const float R2 = 2.0 * ${R.toFixed(1)};

vec3 noise(vec2 p) {
  return texture(noiseMap, (fract(p) * ${NOISE.toFixed(1)} + 1.0) / ${(NOISE + 2).toFixed(1)}).rgb;
}
// Übereinanderliegende, voneinander unabhängige Schichten: Sonst würden aus Wolken hohe Säulen
float layered(vec2 p, float z) {
  float k = floor(z);
  vec2 shift = vec2(0.37, 0.61);
  return mix(noise(p + k * shift).b, noise(p + (k + 1.0) * shift).b, smoothstep(0.0, 1.0, z - k));
}
// x: Bewölkung, y: Sonnenlicht von oben
vec2 cloudAt(vec2 p, float alt) {
  float v = clamp(alt / ${TOP.toFixed(1)}, 0.008, 0.992);
  vec2 g = clamp(p / ${SPACING.toFixed(1)} + 1.0, 0.0, 2.0);
  float j = min(floor(g.y), 1.0);
  return mix(texture(cloudMap, vec2((j * 3.0 + g.x + 0.5) / 9.0, v)).rg,
             texture(cloudMap, vec2((j * 3.0 + g.x + 3.5) / 9.0, v)).rg, g.y - j);
}
float densityAt(vec2 p, float alt, float cover, float t) {
  if (cover < 0.03) return 0.0;
  vec2 q = p - vec2(drift, 0.0);
  float high = smoothstep(5500.0, 7500.0, alt);
  q *= mix(vec2(1.0), vec2(0.35, 1.3), high); // Schleierwolken sind langgezogen
  float n = noise(q / 90000.0).r * 0.35 + noise(q / 26000.0).g * 0.35
          + mix(layered(q / 6000.0, alt / 700.0), 0.5, smoothstep(30000.0, 90000.0, t)) * 0.3;
  n = smoothstep(0.2, 0.8, n);
  n += (layered(q / 1300.0, alt / 220.0) - 0.5) * 0.3 * (1.0 - smoothstep(8000.0, 40000.0, t));
  return smoothstep(0.0, mix(0.12, 0.25, high), n + cover * 1.2 - mix(1.02, 0.95, high));
}
void main() {
  vec2 uv = v_textureCoordinates;
  float depth = texture(depthTexture, uv).r;
  vec4 eye = czm_windowToEyeCoordinates(uv * czm_viewport.zw + czm_viewport.xy, depth);
  eye.xyz /= eye.w;
  float limit = depth >= 1.0 ? 220000.0 : min(length(eye.xyz), 220000.0);
  vec3 dir = normalize(mat3(eyeToLocal) * normalize(eye.xyz));
  vec3 cam = eyeToLocal[3].xyz;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float phase = 0.8 + 0.7 * pow(max(dot(dir, sunDir), 0.0), 8.0);
  vec3 color = vec3(0.0);
  float through = 1.0, t = 0.0;
  for (int i = 0; i < 88; i++) {
    float base = cam.z + t * dir.z + t * t * (1.0 - dir.z * dir.z) / R2;
    float slope = abs(dir.z + 2.0 * t / R2);
    if (base > ${TOP.toFixed(1)} && dir.z > 0.0) break;
    float stride = coarse * min(max(50.0, t * 0.085), (base > 5000.0 ? 500.0 : 200.0) / max(slope, 0.001));
    stride = min(stride, limit - t);
    float s = t + stride * jitter;
    vec3 p = cam + dir * s;
    float alt = p.z + dot(p.xy, p.xy) / R2;
    vec2 c = cloudAt(p.xy, alt);
    float d = densityAt(p.xy, alt, c.x, s);
    float ext = d * mix(0.004, 0.00025, smoothstep(5500.0, 7500.0, alt));
    ext += rainHaze * (1.0 - c.y) + groundFog.x * (1.0 - smoothstep(groundFog.y - 80.0, groundFog.y, alt));
    if (ext > 1e-7) {
      float shade = 0.0;
      if (d > 0.0 && s < 40000.0 / (coarse * coarse)) {
        vec3 q = p + sunDir * 350.0;
        float a2 = alt + sunDir.z * 350.0;
        shade = densityAt(q.xy, a2, cloudAt(q.xy, a2).x, s);
      }
      vec3 light = sunColor * c.y * exp(-1.5 * shade) * phase + skyColor * (0.95 + 0.05 * c.y);
      light = mix(light, skyColor * 1.15 + sunColor * 0.12, 1.0 - exp(-s / 110000.0)); // Luft dazwischen
      float a = 1.0 - exp(-ext * stride);
      color += through * a * light;
      through *= 1.0 - a;
      if (through < 0.015) { through = 0.0; break; }
    }
    t += stride;
    if (t >= limit - 0.5) break;
  }
  out_FragColor = vec4(min(color, vec3(1.0)), 1.0 - through);
}`;

// Mittelt 4 × 4 Punkte des kleineren Wolkenbilds, aber nicht über Geländekanten hinweg. Genau diese
// Breite hebt das Streumuster (jitter) weitgehend auf. n = 5 blendet zusätzlich die Ränder weich ein und aus,
// sonst sieht man bei sehr kleinem Wolkenbild Klötzchen.
const combine = n => `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform sampler2D cloudTexture;
in vec2 v_textureCoordinates;
void main() {
  ivec2 size = textureSize(cloudTexture, 0);
  ivec2 corner = ivec2(floor(v_textureCoordinates * vec2(size) - ${n === 5 ? '0.0' : '0.5'})) - ${n === 5 ? 2 : 1};
  float depth = texture(depthTexture, v_textureCoordinates).r;
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int y = 0; y < ${n}; y++) for (int x = 0; x < ${n}; x++) {
    ivec2 k = clamp(corner + ivec2(x, y), ivec2(0), size - 1);
    float other = texture(depthTexture, (vec2(k) + 0.5) / vec2(size)).r;
    vec2 near = clamp(2.5 - abs(v_textureCoordinates * vec2(size) - vec2(corner + ivec2(x, y)) - 0.5), 0.0, 1.0);
    float w = max(0.0002, 1.0 - abs(other - depth) / 0.012) * near.x * near.y;
    sum += texelFetch(cloudTexture, k, 0) * w;
    total += w;
  }
  vec4 c = sum / total;
  vec4 base = texture(colorTexture, v_textureCoordinates);
  out_FragColor = vec4(base.rgb * (1.0 - c.a) + c.rgb, base.a);
}`;

/** Fügt die Wolken als Bildeffekt ein. values wird vor jedem Bild gelesen. */
export function createCloudStage(scene, values) {
  // Eigene Texturen: Cesium würde neue Bilder erst einen Durchgang zu spät hochladen und dabei abbrechen
  const texture = source => new Cesium.Texture({
    context: scene.context, source,
    sampler: new Cesium.Sampler({
      minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
      magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR,
    }),
  });
  let cloudMap = texture(map);
  const noiseMap = texture(noiseCanvas());
  let coarse = 1, draft = false, stage = null;
  const uniforms = { cloudMap: () => cloudMap, noiseMap: () => noiseMap, coarse: () => (draft ? 1e6 : coarse) };
  for (const name of ['eyeToLocal', 'sunDir', 'sunColor', 'skyColor', 'drift', 'rainHaze', 'groundFog']) {
    uniforms[name] = () => values[name];
  }
  return {
    get stage() { return stage; },
    /** Entwurf: Wolken in einem einzigen Schritt, für Bilder, die niemand sieht. */
    set draft(on) { draft = on; },
    setMap(canvas) {
      cloudMap.destroy();
      cloudMap = texture(canvas);
    },
    /** scale: Auflösung des Wolkenbilds im Vergleich zum Bild, step: Schrittweite, blur: Weichzeichnung. */
    setQuality({ scale, step, blur }) {
      const enabled = stage?.enabled ?? false;
      if (stage) scene.postProcessStages.remove(stage); // Cesium legt die Auflösung nur beim Erstellen fest
      coarse = step;
      stage = new Cesium.PostProcessStageComposite({
        inputPreviousStageTexture: false,
        stages: [
          new Cesium.PostProcessStage({
            name: 'swisspeak_clouds', fragmentShader: MARCH, uniforms: { ...uniforms }, textureScale: scale,
            sampleMode: Cesium.PostProcessStageSampleMode.LINEAR,
          }),
          new Cesium.PostProcessStage({
            name: 'swisspeak_clouds_combine', fragmentShader: combine(blur), uniforms: { cloudTexture: 'swisspeak_clouds' },
          }),
        ],
      });
      stage.enabled = enabled;
      scene.postProcessStages.add(stage);
    },
  };
}

/** Farben von Sonne und Himmelslicht für die Wolken je nach Sonnenhöhe. */
export function cloudLight({ azimuth, altitude }) {
  const day = Math.max(0, Math.min(1, (altitude + 7) / 15)), sun = Math.max(0, Math.min(1, (altitude + 1.5) / 8));
  const low = 1 - Math.max(0, Math.min(1, altitude / 14)); // tiefe Sonne färbt warm
  return {
    sunDir: new Cesium.Cartesian3(Math.sin(azimuth * RAD) * Math.cos(altitude * RAD), Math.cos(azimuth * RAD) * Math.cos(altitude * RAD), Math.sin(altitude * RAD)),
    sunColor: new Cesium.Cartesian3(0.62 * sun, (0.6 - 0.16 * low) * sun, (0.56 - 0.32 * low) * sun),
    skyColor: new Cesium.Cartesian3(0.02 + 0.46 * day, 0.025 + 0.5 * day, 0.04 + 0.56 * day),
  };
}
