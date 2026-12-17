// Loads config.json and fills in defaults. Secrets come from the environment, never from the file.
import fs from 'node:fs';

const CONFIG_PATH = process.env.CONFIG_PATH || '/config/config.json';

const DEFAULT_COLORS = ['#2D5BFF', '#E4007C', '#00A36C', '#FFB000', '#7B4DFF', '#FF6B2C'];

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// White text on dark colours, near-black on light ones (same rule as the upstream yellow person).
function inkFor(rgb) {
  const [r, g, b] = rgb.map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#111111' : '#FFFFFF';
}

export function loadConfig() {
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const cfg = {
    timezone: raw.timezone || process.env.TZ || 'America/New_York',
    location: { latitude: 33.2985, longitude: -84.5541, ...(raw.location || {}) },
    units: { temperature: 'fahrenheit', wind: 'mph', ...(raw.units || {}) },
    hideAgents: raw.hideAgents !== false,
    familyCalendars: raw.familyCalendars || [],
    addEventsTo: raw.addEventsTo || null,
    homeAssistant: {
      url: (process.env.HA_URL || (raw.homeAssistant && raw.homeAssistant.url) || '').replace(/\/$/, ''),
      token: process.env.HA_TOKEN || '',
    },
    rooms: raw.rooms || [],
    climate: raw.climate || null,
    media: raw.media || null,
    cameras: raw.cameras || [],
    scenes: raw.scenes || [],
    chores: { lists: {}, resetDaily: true, ...(raw.chores || {}) },
    shopping: { stores: [], ...(raw.shopping || {}) },
    photos: { dir: null, ...(raw.photos || {}) },
  };

  if (!Array.isArray(raw.people) || !raw.people.length) throw new Error('config.json needs at least one entry in "people"');
  cfg.people = raw.people.map((p, i) => {
    if (!p.id || !/^[a-z0-9_-]+$/.test(p.id)) throw new Error(`person ${i + 1} needs an "id" of lowercase letters, digits, - or _`);
    const color = p.color || DEFAULT_COLORS[i % DEFAULT_COLORS.length];
    const rgb = hexToRgb(color);
    return {
      id: p.id,
      name: p.name || p.id,
      color,
      rgb: rgb.join(' '),
      ink: p.ink || inkFor(rgb),
      kid: !!p.kid,
      age: p.age,
      calendars: p.calendars || [],
      person: p.person || null,
    };
  });

  // Stable device ids: the first garage door must be "g-door" (upstream views look it up by that id).
  let n = 0;
  let garageTaken = false;
  cfg.rooms = cfg.rooms.map((r, ri) => ({
    id: r.id || 'room' + (ri + 1),
    name: r.name || 'Room ' + (ri + 1),
    devices: (r.devices || []).map((d) => {
      const spec = typeof d === 'string' ? { entity: d } : { ...d };
      let id = 'd' + (++n);
      if (!garageTaken && spec.type === 'garage') { id = 'g-door'; garageTaken = true; }
      return { ...spec, id };
    }),
  }));
  cfg.garageTaken = garageTaken;

  if (cfg.addEventsTo && !cfg.homeAssistant.url) throw new Error('"addEventsTo" needs Home Assistant');
  return cfg;
}
