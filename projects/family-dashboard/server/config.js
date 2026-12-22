// Loads config.json and fills in defaults. Secrets come from the environment, never from the file.
//
// The top level of config.json is the "default" screen, served at /. Each entry in "screens" is
// another one, served at /s/<id>/. A screen starts from the top level and replaces, whole, every
// section it names (null or [] switches a section off). See the README for the reference.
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

// Upstream's own screens, in rail order. A screen module can add more (App.addView).
const DEFAULT_VIEWS = ['home', 'calendar', 'tasks', 'shopping', 'photos', 'control', 'agents'];

// A screen lists people by id ("jeremy"), or as objects. An object whose id is in the top-level
// "people" changes only the fields it names; that change stays on this screen.
function screenPeople(shared, list, id) {
  return list.map((p) => {
    const pid = typeof p === 'string' ? p : p.id;
    const base = shared.find((x) => x.id === pid);
    if (typeof p === 'string' && !base) throw new Error(`screen "${id}": no person "${p}" in the top-level "people"`);
    return { ...base, ...(typeof p === 'string' ? {} : p) };
  });
}

// Returns Map(id -> config); "default" is always there and always first.
export function loadScreens(raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))) {
  const { screens = {}, ...shared } = raw;
  const out = new Map([['default', buildConfig('default', shared)]]);
  for (const [id, over] of Object.entries(screens)) {
    if (!/^[a-z0-9-]+$/.test(id) || id === 'default') throw new Error(`screen "${id}": use lowercase letters, digits and - (and not "default")`);
    if (over.homeAssistant) throw new Error(`screen "${id}": "homeAssistant" can only be set at the top level`);
    // options, title, views, start and idle describe one screen, so they are never inherited.
    const { options, title, views, start, idle, ...base } = shared;
    const merged = { ...base, ...over };
    if (over.people) merged.people = screenPeople(shared.people || [], over.people, id);
    try { out.set(id, buildConfig(id, merged)); } catch (e) { throw new Error(`screen "${id}": ${e.message}`); }
  }
  return out;
}

function buildConfig(id, raw) {
  const hideAgents = raw.hideAgents !== false;
  const views = raw.views || DEFAULT_VIEWS.filter((v) => v !== 'agents' || !hideAgents);
  if (!Array.isArray(views) || !views.length) throw new Error('"views" must list at least one view');
  const start = raw.start || views[0];
  if (!views.includes(start)) throw new Error(`"start" is "${start}", which is not in "views"`);
  const cfg = {
    id,
    title: raw.title || 'Home HQ',
    views,
    start,
    idle: { home: 60, ambient: 120, ...(raw.idle || {}) },
    options: raw.options || {},
    timezone: raw.timezone || process.env.TZ || 'America/New_York',
    location: { latitude: 33.2985, longitude: -84.5541, ...(raw.location || {}) },
    units: { temperature: 'fahrenheit', wind: 'mph', ...(raw.units || {}) },
    hideAgents,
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
