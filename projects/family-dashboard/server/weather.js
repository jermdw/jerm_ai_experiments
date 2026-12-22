// Today's hourly forecast from Open-Meteo (free, no API key), in the upstream dashboard's shape.
const TTL_MS = 15 * 60 * 1000;
const caches = new Map(); // query -> { at, data }; screens may have different locations

// WMO weather codes -> the five icons the dashboard has (sun, moon, partly, cloud, rain).
function icon(code, isDay) {
  if (code <= 1) return isDay ? 'sun' : 'moon';
  if (code === 2) return isDay ? 'partly' : 'moon';
  if (code === 3 || code === 45 || code === 48) return 'cloud';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'cloud'; // snow: no snow icon upstream
  return 'rain'; // drizzle, rain, showers, thunderstorms
}

export async function loadWeather(cfg) {
  const q = new URLSearchParams({
    latitude: cfg.location.latitude,
    longitude: cfg.location.longitude,
    hourly: 'temperature_2m,precipitation_probability,weather_code,is_day',
    daily: 'temperature_2m_max,temperature_2m_min',
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m',
    temperature_unit: cfg.units.temperature,
    wind_speed_unit: cfg.units.wind,
    timezone: cfg.timezone,
    forecast_days: '1',
  });
  const key = q.toString();
  const cache = caches.get(key);
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;
  try {
    const res = await fetch((process.env.OPEN_METEO_URL || 'https://api.open-meteo.com/v1/forecast') + '?' + q, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    const h = j.hourly;
    const data = {
      hi: Math.round(j.daily.temperature_2m_max[0]),
      lo: Math.round(j.daily.temperature_2m_min[0]),
      now: Math.round(j.current.temperature_2m),
      feels: Math.round(j.current.apparent_temperature),
      humidity: Math.round(j.current.relative_humidity_2m),
      wind: Math.round(j.current.wind_speed_10m),
      t: h.temperature_2m.slice(0, 24).map(Math.round),
      c: h.weather_code.slice(0, 24).map((c, i) => icon(c, h.is_day[i])),
      p: h.precipitation_probability.slice(0, 24).map((p) => p || 0),
    };
    caches.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    console.warn('[weather] Open-Meteo failed:', e.message);
    return cache ? cache.data : null;
  }
}
