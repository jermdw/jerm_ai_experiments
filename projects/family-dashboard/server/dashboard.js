// Builds the dashboard's data (the same shape as upstream's mock window.DATA) and carries out
// the changes made on the frame.
import fs from 'node:fs';
import path from 'node:path';
import { loadEvents } from './calendar.js';
import { loadWeather } from './weather.js';
import { listPhotos } from './photos.js';

const STATE_PATH = path.join(process.env.DATA_DIR || '/data', 'state.json');

// Same routines as upstream; a chore names one in its description ("morning", "after", "evening").
const ROUTINES = [
  { id: 'morning', name: 'Morning', range: '6 – 11 AM', from: 0, to: 11 },
  { id: 'after', name: 'After school', range: '11 AM – 5 PM', from: 11, to: 17 },
  { id: 'evening', name: 'Evening', range: '5 – 10 PM', from: 17, to: 24 },
];
const CAT_ORDER = ['Produce', 'Bakery', 'Meat & Fish', 'Dairy & Eggs', 'Pantry', 'Frozen', 'Snacks', 'Household'];
const EMOJI = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u;

function todayKey(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Stars and chore history. One store is shared by every screen, so they show the same counts.
export function createStore() {
  let state = { stars: {}, history: {}, lastReset: todayKey() };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) }; } catch {}
  function save() {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    fs.writeFileSync(STATE_PATH + '.tmp', JSON.stringify(state, null, 2));
    fs.renameSync(STATE_PATH + '.tmp', STATE_PATH);
  }
  return { state, save };
}

export function createDashboard(cfg, ha, { state, save }) {

  const kids = cfg.people.filter((p) => p.kid).map((p) => p.id);
  const deviceIndex = new Map(); // dashboard id -> { entity, type }
  const lastGood = { devices: null, rooms: null, climate: null, media: null, presence: new Map() };

  // ---------------------------------------------------------------- Home Assistant -> devices
  function deviceFrom(spec, s, garageFree) {
    const entity = spec.entity;
    const domain = entity.split('.')[0];
    const a = (s && s.attributes) || {};
    const name = spec.name || a.friendly_name || entity;
    const unavailable = !s || s.state === 'unavailable' || s.state === 'unknown';
    let type = spec.type;
    if (!type) {
      if (domain === 'lock') type = 'lock';
      else if (domain === 'cover') type = a.device_class === 'garage' || a.device_class === 'gate' ? 'garage' : 'blind';
      else type = 'light'; // light, switch, fan, input_boolean: on/off tiles
    }
    let id = spec.id;
    if (type === 'garage' && garageFree.free && id !== 'g-door') { id = 'g-door'; garageFree.free = false; }
    const d = { id, type, name, flaky: unavailable };
    if (type === 'light') {
      d.on = s ? s.state === 'on' : false;
      d.level = domain === 'light' && a.brightness != null ? Math.max(1, Math.round(a.brightness / 2.55)) : 100;
    } else if (type === 'lock') {
      d.locked = s ? s.state === 'locked' : true;
    } else if (type === 'garage') {
      d.state = s && ['open', 'opening', 'closing', 'closed'].includes(s.state) ? s.state : 'closed';
    } else {
      d.pos = a.current_position != null ? a.current_position : s && s.state === 'open' ? 100 : 0;
    }
    deviceIndex.set(id, { entity, type, domain });
    return d;
  }

  function climateFrom(s, weather) {
    const outside = weather ? weather.now : null;
    if (!s) return { current: outside != null ? outside : 70, set: 70, mode: 'off', humidity: '–', outside, missing: true };
    const a = s.attributes || {};
    const mode = s.state === 'heat_cool' ? 'auto' : ['heat', 'cool', 'auto', 'off'].includes(s.state) ? s.state : 'auto';
    const set = a.temperature != null ? a.temperature : a.target_temp_low != null ? a.target_temp_low : 70;
    return {
      current: a.current_temperature != null ? Math.round(a.current_temperature) : '–',
      set: Number(set),
      mode,
      humidity: a.current_humidity != null ? Math.round(a.current_humidity) : '–',
      outside,
      // Only in heat/cool with two targets; "set" is then the low one.
      ...(mode === 'auto' && a.target_temp_low != null && a.target_temp_high != null ? { low: a.target_temp_low, high: a.target_temp_high } : {}),
    };
  }

  function mediaFrom(spec, s) {
    if (!spec || !s) return { room: 'Speaker', title: 'Not set up', artist: '', playing: false, seed: '' };
    const a = s.attributes || {};
    const playing = s.state === 'playing';
    const idle = !a.media_title;
    return {
      room: spec.room || a.friendly_name || 'Speaker',
      title: idle ? (s.state === 'off' ? 'Off' : 'Nothing playing') : a.media_title,
      artist: a.media_artist || a.media_album_name || '',
      playing,
      // The art URL changes with the track, so the frame's image cache refreshes with it.
      seed: a.entity_picture ? '/api/media-art?v=' + encodeURIComponent(a.entity_picture.slice(-24)) : '',
    };
  }

  function presenceFor(p, states) {
    if (!p.person) return { home: true, status: 'Home' };
    // No states at all means Home Assistant didn't answer: keep the last known presence.
    if (!states) return lastGood.presence.get(p.id) || { home: true, status: '', unknown: true };
    const s = states.get(p.person);
    // Home Assistant answered but has no such entity (a typo, or a person not set up yet):
    // show no status rather than claiming they are home.
    if (!s) return { home: true, status: '', unknown: true };
    const v = s.state === 'home'
      ? { home: true, status: 'Home' }
      : { home: false, status: s.state === 'not_home' ? 'Away' : s.state.replace(/^\w/, (c) => c.toUpperCase()) };
    lastGood.presence.set(p.id, v);
    return v;
  }

  // ---------------------------------------------------------------- to-do lists -> chores, shopping
  function currentRoutine() {
    const h = new Date().getHours();
    return (ROUTINES.find((r) => h >= r.from && h < r.to) || ROUTINES[2]).id;
  }

  function parseChore(item, who, listEntity) {
    let title = item.summary || '';
    let emoji = '✔️';
    const m = title.match(EMOJI);
    if (m) { emoji = m[1]; title = title.slice(m[0].length); }
    const desc = (item.description || '').toLowerCase();
    const r = (desc.match(/\b(morning|after|evening)\b/) || [])[1] || currentRoutine();
    const sm = desc.match(/(\d+)\s*stars?\b/) || desc.match(/stars?\s*[:=]\s*(\d+)/);
    const stars = sm ? +sm[1] : kids.includes(who) || who === 'any' ? 1 : 0;
    let overdue = false;
    if (item.due && item.status !== 'completed') overdue = new Date(item.due) < new Date(todayKey());
    return { id: 'c|' + listEntity + '|' + item.uid, r, who, title, emoji, stars, done: item.status === 'completed', overdue };
  }

  async function loadChores() {
    const out = [];
    for (const [who, entity] of Object.entries(cfg.chores.lists)) {
      try {
        for (const it of await ha.todoItems(entity)) out.push(parseChore(it, who, entity));
      } catch (e) { console.warn('[chores]', entity, e.message); }
    }
    return out;
  }

  function parseGrocery(item, store, entity) {
    let name = item.summary || '';
    let qty = 1;
    const m = name.match(/^(\d+)\s*[x×]\s+(.+)$/i) || name.match(/^(.+?)\s+[x×]\s*(\d+)$/i);
    if (m) {
      if (/^\d+$/.test(m[1])) { qty = +m[1]; name = m[2]; } else { name = m[1]; qty = +m[2]; }
    }
    return { id: 'g|' + entity + '|' + item.uid, name, cat: '', qty, store, done: item.status === 'completed', note: item.description || '' };
  }

  async function loadGroceries() {
    const out = [];
    for (const st of cfg.shopping.stores) {
      try {
        for (const it of await ha.todoItems(st.list)) out.push(parseGrocery(it, st.id, st.list));
      } catch (e) { console.warn('[shopping]', st.list, e.message); }
    }
    return out;
  }

  // Mon..Sun for the current week: 1 = every chore done that day, 0 = some missed, null = not yet.
  function weekFor(kid) {
    const now = new Date();
    const monday = new Date(now);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const out = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const v = state.history[todayKey(d)];
      out.push(v && kid in v ? (v[kid] ? 1 : 0) : null);
    }
    return out;
  }

  // ---------------------------------------------------------------- build
  async function build() {
    let states = null;
    if (ha.enabled) {
      try { states = await ha.states(); } catch (e) { console.warn('[ha] states failed:', e.message); }
    }
    const [events, weather, photos, chores, groceries] = await Promise.all([
      loadEvents(cfg.people, cfg.familyCalendars),
      loadWeather(cfg),
      listPhotos(cfg).catch((e) => { console.warn('[photos]', e.message); return []; }),
      ha.enabled && Object.keys(cfg.chores.lists).length ? loadChores() : [],
      ha.enabled && cfg.shopping.stores.length ? loadGroceries() : [],
    ]);

    let rooms = lastGood.rooms || [];
    let devices = lastGood.devices || [];
    let climate = lastGood.climate;
    let media = lastGood.media;
    if (states) {
      deviceIndex.clear();
      const garageFree = { free: !cfg.garageTaken };
      rooms = cfg.rooms.map((r) => ({ id: r.id, name: r.name }));
      devices = cfg.rooms.flatMap((r) => r.devices.map((spec) => ({ ...deviceFrom(spec, states.get(spec.entity), garageFree), room: r.id })));
      climate = climateFrom(cfg.climate && states.get(cfg.climate), weather);
      media = mediaFrom(cfg.media, cfg.media && states.get(cfg.media.entity || cfg.media));
      Object.assign(lastGood, { rooms, devices, climate, media });
    }
    if (!climate) climate = climateFrom(null, weather);
    if (!media) media = mediaFrom(null, null);

    const people = cfg.people.map((p) => ({
      id: p.id, name: p.name, color: p.color, rgb: p.rgb, ink: p.ink, age: p.age, ...presenceFor(p, states),
    }));
    const stars = {};
    const week = {};
    for (const k of kids) { stars[k] = state.stars[k] || 0; week[k] = weekFor(k); }

    const stores = cfg.shopping.stores.map((s) => ({ id: s.id, name: s.name }));
    const catOrder = { all: CAT_ORDER };
    for (const s of cfg.shopping.stores) catOrder[s.id] = s.categories || CAT_ORDER;

    return {
      live: {
        at: new Date().toISOString(),
        homeAssistant: ha.enabled ? (states ? 'ok' : 'unreachable') : 'off',
        screen: cfg.id,
        title: cfg.title,
        views: cfg.views,
        start: cfg.start,
        idle: cfg.idle,
        canAddEvents: !!cfg.addEventsTo,
        shopping: stores.length > 0,
        chores: Object.keys(cfg.chores.lists).length > 0,
      },
      people,
      ALL: people.map((p) => p.id),
      events,
      routines: ROUTINES,
      chores,
      stars,
      week,
      stores,
      catOrder,
      groceries,
      rooms,
      devices,
      climate,
      media,
      cameras: cfg.cameras.map((c) => {
        const entity = c.entity || c;
        return { id: entity, name: c.name || entity, seed: '/api/camera/' + encodeURIComponent(entity) };
      }),
      scenes: cfg.scenes.map((s) => ({ id: s.entity || s, name: s.name || s.entity || s, icon: s.icon || 'sliders', set: {} })),
      weather,
      photos,
    };
  }

  // ---------------------------------------------------------------- actions from the frame
  async function setDevice(body) {
    const dev = deviceIndex.get(body.id);
    if (!dev) throw Object.assign(new Error('unknown device ' + body.id), { status: 404 });
    const { entity, type, domain } = dev;
    if (type === 'light') {
      if (!body.on) return ha.call(domain === 'light' ? 'light' : 'homeassistant', 'turn_off', { entity_id: entity });
      if (domain === 'light') return ha.call('light', 'turn_on', { entity_id: entity, brightness_pct: Math.max(1, Math.min(100, body.level || 100)) });
      return ha.call('homeassistant', 'turn_on', { entity_id: entity });
    }
    if (type === 'lock') return ha.call('lock', body.locked ? 'lock' : 'unlock', { entity_id: entity });
    if (type === 'garage') return ha.call('cover', /^open/.test(body.state) ? 'open_cover' : 'close_cover', { entity_id: entity });
    if (type === 'blind') return ha.call('cover', 'set_cover_position', { entity_id: entity, position: Math.max(0, Math.min(100, body.pos | 0)) });
    return null;
  }

  async function setClimate(body) {
    if (!cfg.climate) return null;
    const entity_id = cfg.climate;
    const s = (await ha.states()).get(entity_id);
    const mode = body.mode === 'auto' ? 'heat_cool' : body.mode;
    const newMode = mode && (!s || s.state !== mode);
    if (newMode) await ha.call('climate', 'set_hvac_mode', { entity_id, hvac_mode: mode });
    if (body.set == null || mode === 'off') return null;
    const set = Number(body.set);
    // Only the mode was tapped: the thermostat keeps its own target for each mode.
    if (newMode && lastGood.climate && set === lastGood.climate.set) return null;
    // heat_cool has two targets and ignores a single one. The dashboard shows the low one, so
    // move both by the same amount and keep the gap between them.
    const a = mode === 'heat_cool' ? ((newMode ? (await ha.states()).get(entity_id) : s) || {}).attributes || {} : {};
    const temps = a.target_temp_low != null && a.target_temp_high != null
      ? { target_temp_low: set, target_temp_high: a.target_temp_high + set - a.target_temp_low }
      : { temperature: set };
    await ha.call('climate', 'set_temperature', { entity_id, ...temps });
    return null;
  }

  async function setMedia(body) {
    if (!cfg.media) return null;
    return ha.call('media_player', body.playing ? 'media_play' : 'media_pause', { entity_id: cfg.media.entity || cfg.media });
  }

  async function scene(body) {
    const s = cfg.scenes.find((x) => (x.entity || x) === body.id);
    if (!s) throw Object.assign(new Error('unknown scene'), { status: 404 });
    const entity = s.entity || s;
    const domain = entity.split('.')[0]; // scene.*, script.* or automation.*
    if (domain === 'script') return ha.call('script', 'turn_on', { entity_id: entity });
    if (domain === 'automation') return ha.call('automation', 'trigger', { entity_id: entity });
    return ha.call('scene', 'turn_on', { entity_id: entity });
  }

  function splitItemId(id, prefix) {
    const [p, entity, ...rest] = String(id).split('|');
    if (p !== prefix || !entity || !rest.length) throw Object.assign(new Error('bad item id'), { status: 400 });
    return { entity, uid: rest.join('|') };
  }

  async function chore(body) {
    const { entity, uid } = splitItemId(body.id, 'c');
    return ha.call('todo', 'update_item', { entity_id: entity, item: uid, status: body.done ? 'completed' : 'needs_action' });
  }

  function setStars(body) {
    for (const k of kids) if (body.stars && typeof body.stars[k] === 'number') state.stars[k] = Math.max(0, Math.round(body.stars[k]));
    save();
    return null;
  }

  const summaryOf = (g) => (g.qty > 1 ? g.qty + ' × ' : '') + g.name;

  async function grocery(body) {
    if (body.action === 'add') {
      const st = cfg.shopping.stores.find((s) => s.id === body.store) || cfg.shopping.stores[0];
      if (!st) throw Object.assign(new Error('no shopping list configured'), { status: 400 });
      const summary = summaryOf(body);
      await ha.call('todo', 'add_item', { entity_id: st.list, item: summary, ...(body.note ? { description: body.note } : {}) });
      const items = await ha.todoItems(st.list);
      const made = items.filter((i) => i.summary === summary && i.status === 'needs_action').pop();
      return { id: made ? 'g|' + st.list + '|' + made.uid : null };
    }
    if (body.action === 'update') {
      const { entity, uid } = splitItemId(body.id, 'g');
      const data = { entity_id: entity, item: uid };
      if (body.done != null) data.status = body.done ? 'completed' : 'needs_action';
      if (body.name != null) data.rename = summaryOf(body);
      return ha.call('todo', 'update_item', data);
    }
    if (body.action === 'remove') {
      for (const id of body.ids || []) {
        const { entity, uid } = splitItemId(id, 'g');
        await ha.call('todo', 'remove_item', { entity_id: entity, item: uid });
      }
      return null;
    }
    throw Object.assign(new Error('unknown action'), { status: 400 });
  }

  async function addEvent(body) {
    if (!cfg.addEventsTo) throw Object.assign(new Error('adding events is not set up'), { status: 501 });
    const names = (body.people || []).map((id) => (cfg.people.find((p) => p.id === id) || {}).name).filter(Boolean);
    const start = new Date(body.start);
    const end = new Date(body.end);
    const fmt = (d) => todayKey(d) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':00';
    return ha.call('calendar', 'create_event', {
      entity_id: cfg.addEventsTo,
      summary: body.title,
      start_date_time: fmt(start),
      end_date_time: fmt(end),
      description: names.length ? 'For: ' + names.join(', ') + ' (added on the family dashboard)' : 'Added on the family dashboard',
    });
  }

  return { build, setDevice, setClimate, setMedia, scene, chore, setStars, grocery, addEvent, loadChores, kids };
}

// ---------------------------------------------------------------- daily chore reset
// Runs once for the whole house, however many screens show the same lists. At the first check
// after midnight: record whether each kid finished every chore, then reopen completed chores
// (except ones whose description says "once").
export async function dailyReset(screens, ha, { state, save }) {
  const today = todayKey();
  if (state.lastReset === today || !ha.enabled) return;
  const active = screens.filter((s) => s.cfg.chores.resetDaily && Object.keys(s.cfg.chores.lists).length);
  if (!active.length) { state.lastReset = today; save(); return; } // no chore lists: nothing to record
  const chores = new Map(); // by id, so a list on two screens counts once
  for (const s of active) for (const c of await s.dash.loadChores()) chores.set(c.id, c);
  if (!chores.size) return; // HA unreachable; try again later
  const day = state.lastReset;
  state.history[day] = {};
  for (const k of new Set(active.flatMap((s) => s.dash.kids))) {
    const mine = [...chores.values()].filter((c) => c.who === k);
    if (mine.length) state.history[day][k] = mine.every((c) => c.done);
  }
  for (const entity of new Set(active.flatMap((s) => Object.values(s.cfg.chores.lists)))) {
    let items = [];
    try { items = await ha.todoItems(entity); } catch { continue; }
    for (const it of items) {
      if (it.status === 'completed' && !/\bonce\b/i.test(it.description || '')) {
        await ha.call('todo', 'update_item', { entity_id: entity, item: it.uid, status: 'needs_action' }).catch(() => {});
      }
    }
  }
  // Keep about two months of history.
  for (const k of Object.keys(state.history).sort().slice(0, -60)) delete state.history[k];
  state.lastReset = today;
  save();
  console.log('[chores] daily reset done for', day);
}
