// Messwerte der MeteoSchweiz-Stationen und Prognose über Open-Meteo.
import { distance } from './peaks.js';

const DATA = 'https://data.geo.admin.ch';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
// Feinstes Modell zuerst: 1 km (rund 33 Stunden), 2 km (5 Tage), danach das beste weltweite
const MODELS = ['meteoswiss_icon_ch1', 'meteoswiss_icon_ch2', 'best_match'];
const FIELDS = {
  temp: 'temperature_2m', code: 'weather_code', wind: 'wind_speed_10m', dir: 'wind_direction_10m',
  gust: 'wind_gusts_10m', zero: 'freezing_level_height', rain: 'precipitation',
  chance: 'precipitation_probability', snow: 'snowfall', isDay: 'is_day',
};
const MAX_STATION_DISTANCE = 30000;

const DIRS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
export const direction = deg => DIRS[Math.round(deg / 45) % 8];

/** Symbol und Bezeichnung zu einem WMO-Wettercode. */
export function describe(code, isDay = true) {
  const drizzle = 'Nieselregen', table = {
    0: isDay ? ['☀️', 'sonnig'] : ['🌙', 'klar'],
    1: isDay ? ['🌤️', 'meist sonnig'] : ['🌙', 'meist klar'],
    2: isDay ? ['⛅', 'teils bewölkt'] : ['☁️', 'teils bewölkt'],
    3: ['☁️', 'bedeckt'], 45: ['🌫️', 'Nebel'], 48: ['🌫️', 'Reifnebel'],
    51: ['🌦️', drizzle], 53: ['🌦️', drizzle], 55: ['🌧️', drizzle],
    56: ['🌧️', 'gefrierender Regen'], 57: ['🌧️', 'gefrierender Regen'],
    61: ['🌧️', 'leichter Regen'], 63: ['🌧️', 'Regen'], 65: ['🌧️', 'starker Regen'],
    66: ['🌧️', 'gefrierender Regen'], 67: ['🌧️', 'gefrierender Regen'],
    71: ['🌨️', 'leichter Schneefall'], 73: ['🌨️', 'Schneefall'], 75: ['🌨️', 'starker Schneefall'], 77: ['🌨️', 'Schneegriesel'],
    80: ['🌦️', 'Regenschauer'], 81: ['🌧️', 'Regenschauer'], 82: ['🌧️', 'heftige Regenschauer'],
    85: ['🌨️', 'Schneeschauer'], 86: ['🌨️', 'starke Schneeschauer'],
    95: ['⛈️', 'Gewitter'], 96: ['⛈️', 'Gewitter mit Hagel'], 99: ['⛈️', 'Gewitter mit Hagel'],
  };
  return table[code] ?? ['', 'keine Angabe'];
}

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${new URL(url).host}: ${res.status}`);
  return res;
}

/** Stündliche Prognose für 7 Tage, umgerechnet auf die Höhe des Standorts. */
export async function loadForecast({ lat, lon }, elevation) {
  const query = new URLSearchParams({
    latitude: lat.toFixed(4), longitude: lon.toFixed(4), elevation: Math.round(elevation),
    timezone: 'Europe/Zurich', forecast_days: 7, wind_speed_unit: 'kmh',
    models: MODELS.join(','), hourly: Object.values(FIELDS).join(','),
  });
  const { hourly } = await (await get(`${FORECAST}?${query}`)).json();
  const hours = [];
  hourly.time.forEach((time, i) => {
    // Je Stunde möglichst alle Werte aus demselben Modell, Lücken aus dem nächstgröberen
    const model = MODELS.find(m => hourly[`temperature_2m_${m}`]?.[i] != null && hourly[`weather_code_${m}`]?.[i] != null);
    if (!model) return;
    const h = { day: time.slice(0, 10), hour: +time.slice(11, 13) };
    for (const [key, field] of Object.entries(FIELDS)) {
      const source = [model, ...MODELS].find(m => hourly[`${field}_${m}`]?.[i] != null);
      h[key] = source ? hourly[`${field}_${source}`][i] : null;
    }
    // In der Startstunde eines Modelllaufs steht als Böe 0: Böen unter dem mittleren Wind ersetzen
    if (h.gust < h.wind) h.gust = MODELS.map(m => hourly[`${FIELDS.gust}_${m}`]?.[i]).find(g => g >= h.wind) ?? h.wind;
    hours.push(h);
  });
  return { hours, days: summarize(hours) };
}

function summarize(hours) {
  return [...new Set(hours.map(h => h.day))].map(day => {
    const all = hours.filter(h => h.day === day);
    const light = all.filter(h => h.hour >= 7 && h.hour <= 19);
    const pool = light.length ? light : all;
    const rain = all.reduce((s, h) => s + (h.rain ?? 0), 0);
    let code;
    if (rain >= 1) { // Tag mit Niederschlag: Code der nassesten Stunde
      code = all.reduce((a, b) => (b.rain ?? 0) > (a.rain ?? 0) ? b : a).code;
    } else { // sonst die häufigste Bewölkung am Tag
      const count = new Map();
      for (const h of pool) count.set(h.code, (count.get(h.code) ?? 0) + 1);
      code = [...count].reduce((a, b) => b[1] > a[1] ? b : a)[0];
    }
    const temps = all.map(h => h.temp);
    return {
      day, code, rain, snow: all.reduce((s, h) => s + (h.snow ?? 0), 0),
      min: Math.min(...temps), max: Math.max(...temps), gust: Math.max(...all.map(h => h.gust ?? 0)),
    };
  });
}

const rows = text => {
  const [head, ...lines] = text.trim().split(/\r?\n/).map(l => l.split(';'));
  return lines.map(l => Object.fromEntries(head.map((name, i) => [name.trim(), l[i]])));
};

let stations;
function loadStations() {
  stations ??= get(`${DATA}/ch.meteoschweiz.ogd-smn/ogd-smn_meta_stations.csv`)
    .then(async res => rows(new TextDecoder('windows-1252').decode(await res.arrayBuffer())).map(r => ({
      id: r.station_abbr, name: r.station_name, height: +r.station_height_masl,
      lat: +r.station_coordinates_wgs84_lat, lon: +r.station_coordinates_wgs84_lon,
    })))
    .catch(err => { stations = undefined; throw err; });
  return stations;
}

/** Letzte Messung der passendsten Station oder null, wenn zurzeit keine passende misst. */
export async function loadMeasurement(pos, elevation) {
  const [list, text] = await Promise.all([
    loadStations(),
    get(`${DATA}/ch.meteoschweiz.messwerte-aktuell/VQHA80.csv`).then(res => res.text()),
  ]);
  const values = new Map(rows(text).map(r => [r['Station/Location'], r]));
  const number = v => v === undefined || v === '-' || v === '' ? null : +v;
  let best = null;
  for (const s of list) {
    const r = values.get(s.id);
    if (!r || number(r.tre200s0) === null) continue;
    const d = distance(pos, s);
    // Fällt eine Bergstation aus, sagt eine im Tal nichts über den Gipfel
    const alpine = Math.min(s.height, elevation) > 2000; // im Hochgebirge gibt es nur wenige Stationen
    if (d > MAX_STATION_DISTANCE || (!alpine && Math.abs(s.height - elevation) > 800)) continue;
    // Im Gebirge zählt die Höhe mehr als die Nähe: 100 m Unterschied wiegen wie 3 km
    const cost = d + Math.abs(s.height - elevation) * 30;
    if (!best || cost < best.cost) best = { ...s, distance: d, cost, r };
  }
  if (!best) return null;
  const { r, ...station } = best, t = r.Date;
  const time = new Date(Date.UTC(+t.slice(0, 4), t.slice(4, 6) - 1, +t.slice(6, 8), +t.slice(8, 10), +t.slice(10, 12)));
  if (Date.now() - time > 3 * 3600e3) return null; // veraltet
  return {
    ...station, time, temp: number(r.tre200s0), humidity: number(r.ure200s0), dir: number(r.dkl010z0),
    wind: number(r.fu3010z0), gust: number(r.fu3010z1), rain: number(r.rre150z0),
  };
}
