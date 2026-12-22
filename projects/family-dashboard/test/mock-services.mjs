// Stand-ins for Home Assistant, a Google Calendar iCal feed and Open-Meteo, so the whole
// dashboard can be tested without touching the real house. Every service call is logged to
// GET /_calls for the test to check.
//   node test/mock-services.mjs   (listens on :8123)
import http from 'node:http';

const PORT = +(process.env.MOCK_PORT || 8123);
const TOKEN = 'test-token';
const calls = [];

const st = (entity_id, state, attributes = {}) => ({ entity_id, state, attributes, last_updated: new Date().toISOString() });
const states = new Map([
  st('person.jeremy', 'home', { friendly_name: 'Jeremy' }),
  st('person.sam', 'Work', { friendly_name: 'Sam' }),
  st('light.kitchen', 'on', { friendly_name: 'Kitchen Lights', brightness: 204 }),
  st('light.porch', 'off', { friendly_name: 'Porch Light' }),
  st('switch.tree', 'on', { friendly_name: 'Christmas Tree' }),
  st('lock.front_door', 'locked', { friendly_name: 'Front Door' }),
  st('cover.garage_door', 'closed', { friendly_name: 'Garage Door', device_class: 'garage' }),
  st('cover.living_blinds', 'open', { friendly_name: 'Blinds', current_position: 60 }),
  st('climate.downstairs', 'heat', { friendly_name: 'Downstairs', current_temperature: 68, temperature: 70, current_humidity: 41 }),
  st('media_player.kitchen', 'playing', { friendly_name: 'Kitchen speaker', media_title: 'Blue Christmas', media_artist: 'Elvis Presley', entity_picture: '/api/media_player_proxy/media_player.kitchen?token=x' }),
  st('camera.porch', 'idle', { friendly_name: 'Porch' }),
  st('sensor.tc002_pomodoro_state', 'work', { friendly_name: 'TC002 Pomodoro State' }),
  st('sensor.tc002_pomodoro_remaining', '16:24'),
  st('sensor.tc002_pomodoro_completed_sessions', '2'),
  st('scene.movie_night', 'scening', { friendly_name: 'Movie night' }),
].map((s) => [s.entity_id, s]));

let uid = 0;
const todo = {
  'todo.chores_avery': [
    { summary: '🛏️ Make bed', description: 'morning', status: 'completed' },
    { summary: '🪥 Brush teeth', description: 'evening', status: 'needs_action' },
    { summary: '📚 Homework', description: 'after, 2 stars', status: 'needs_action' },
  ],
  'todo.chores_anyone': [
    { summary: '🐶 Feed the dog', description: 'evening', status: 'needs_action' },
    { summary: '🗑️ Garbage to the curb', description: 'evening once', status: 'needs_action' },
  ],
  'todo.shopping_list': [
    { summary: '2 x Milk 2%', status: 'needs_action' },
    { summary: 'Bananas', status: 'needs_action', description: 'Not too ripe' },
    { summary: 'Coffee beans', status: 'completed' },
  ],
  'todo.costco': [{ summary: 'Paper towels', status: 'needs_action' }],
};
for (const list of Object.values(todo)) for (const it of list) it.uid = 'u' + (++uid);

function pad(n) { return String(n).padStart(2, '0'); }
function icsDate(d) { return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()); }
function icsLocal(d, h, m) { return icsDate(d) + 'T' + pad(h) + pad(m) + '00'; }
function ics(person) {
  const today = new Date();
  const tomorrow = new Date(Date.now() + 864e5);
  const ev = (uid, start, end, summary, extra = '') => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;TZID=America/New_York:${start}\r\nDTEND;TZID=America/New_York:${end}\r\nSUMMARY:${summary}\r\n${extra}END:VEVENT\r\n`;
  let body = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//mock//EN\r\n';
  if (person === 'jeremy') {
    body += ev('j1', icsLocal(today, 19, 0), icsLocal(today, 20, 30), 'SAHS lecture (camera)', 'LOCATION:Senoia\r\n');
    body += ev('j2', icsLocal(today, 22, 0), icsLocal(today, 22, 30), 'Take out the trash', 'RRULE:FREQ=WEEKLY\r\n');
    body += ev('shared1', icsLocal(tomorrow, 18, 0), icsLocal(tomorrow, 19, 0), 'Family dinner');
  } else if (person === 'avery') {
    body += ev('a1', icsLocal(today, 23, 0), icsLocal(today, 23, 45), 'Piano lesson', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR\r\n');
    body += ev('shared1', icsLocal(tomorrow, 18, 0), icsLocal(tomorrow, 19, 0), 'Family dinner');
  } else if (person === 'private') {
    body += ev('p1', icsLocal(tomorrow, 10, 0), icsLocal(tomorrow, 11, 0), 'Private client Jane Doe');
  } else {
    body += `BEGIN:VEVENT\r\nUID:f1\r\nDTSTART;VALUE=DATE:${icsDate(today)}\r\nDTEND;VALUE=DATE:${icsDate(new Date(Date.now() + 2 * 864e5))}\r\nSUMMARY:Grandparents visiting\r\nEND:VEVENT\r\n`;
  }
  return body + 'END:VCALENDAR\r\n';
}

function weather() {
  const t = [], c = [], p = [], d = [];
  for (let h = 0; h < 24; h++) {
    t.push(38 + Math.round(14 * Math.sin(((h - 8) / 24) * Math.PI * 2)));
    c.push(h >= 15 && h <= 18 ? 61 : h < 7 || h > 18 ? 0 : 2);
    p.push(h >= 15 && h <= 18 ? 70 : 5);
    d.push(h >= 7 && h <= 18 ? 1 : 0);
  }
  return { hourly: { temperature_2m: t, weather_code: c, precipitation_probability: p, is_day: d }, daily: { temperature_2m_max: [52.4], temperature_2m_min: [31.2] }, current: { temperature_2m: 47.1, apparent_temperature: 44, relative_humidity_2m: 63, wind_speed_10m: 6 } };
}

const PIXEL = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

function service(domain, service, data) {
  calls.push({ domain, service, data });
  const s = states.get(data.entity_id);
  if (domain === 'button') pressTimer(data.entity_id);
  if (domain === 'light' || domain === 'homeassistant') {
    s.state = service === 'turn_on' ? 'on' : 'off';
    if (data.brightness_pct) s.attributes.brightness = Math.round(data.brightness_pct * 2.55);
  } else if (domain === 'lock') s.state = service === 'lock' ? 'locked' : 'unlocked';
  else if (domain === 'cover') {
    if (service === 'open_cover') s.state = 'open';
    if (service === 'close_cover') s.state = 'closed';
    if (service === 'set_cover_position') { s.attributes.current_position = data.position; s.state = data.position ? 'open' : 'closed'; }
  } else if (domain === 'climate') {
    if (service === 'set_temperature') s.attributes.temperature = data.temperature;
    if (service === 'set_hvac_mode') s.state = data.hvac_mode;
  } else if (domain === 'media_player') s.state = service === 'media_play' ? 'playing' : 'paused';
  else if (domain === 'todo') {
    const list = todo[data.entity_id];
    if (service === 'get_items') return { [data.entity_id]: { items: list.filter((i) => (data.status || ['needs_action']).includes(i.status)) } };
    const it = list.find((i) => i.uid === data.item || i.summary === data.item);
    if (service === 'add_item') list.push({ uid: 'u' + (++uid), summary: data.item, description: data.description, status: 'needs_action' });
    if (service === 'update_item' && it) { if (data.status) it.status = data.status; if (data.rename) it.summary = data.rename; }
    if (service === 'remove_item' && it) list.splice(list.indexOf(it), 1);
  }
  return null;
}

// The Pomodoro's Home Assistant entities, close enough to the real clock for the office screen.
let timer = { state: 'work', endsAt: Date.now() + 984e3, left: 984, completed: 2 };
function setTimer(t) {
  timer = { ...timer, ...t };
  const left = timer.state === 'paused' || timer.state === 'idle' ? timer.left : Math.round((timer.endsAt - Date.now()) / 1000);
  const a = Math.abs(left);
  for (const [k, v] of [['state', timer.state], ['remaining', (left < 0 ? '+' : '') + pad(Math.floor(a / 60)) + ':' + pad(a % 60)], ['completed_sessions', String(timer.completed)]]) {
    const s = states.get('sensor.tc002_pomodoro_' + k);
    s.state = v;
    s.last_updated = new Date().toISOString();
  }
}
setInterval(() => setTimer({}), 15000).unref();
function pressTimer(entity) {
  const left = Math.round((timer.endsAt - Date.now()) / 1000);
  const run = (state, sec) => setTimer({ state, endsAt: Date.now() + sec * 1000 });
  if (/reset/.test(entity)) return setTimer({ state: 'idle', left: 1500 });
  if (/skip/.test(entity)) { timer.completed++; return run('short_break', 300); }
  if (timer.state === 'idle' || timer.state === 'paused') return run('work', timer.left);
  return setTimer({ state: 'paused', left });
}

// Gatus and Scrutiny (homelab-monitoring guide). GET /_lab?down=1 breaks a service and a drive.
let labDown = false;
const SERVICES = { media: ['Jellyfin', 'Seerr'], downloads: ['qBittorrent VPN connection', 'Sonarr', 'Radarr', 'Prowlarr'], storage: ['NAS reachable', 'NAS web UI', 'media files readable'], infrastructure: ['Lab HTTPS (NPM + certificate)', 'AdGuard DNS answers lab names', 'Proxmox', 'Home Assistant', 'Tailscale router'] };
function gatus() {
  return Object.entries(SERVICES).flatMap(([group, names]) => names.map((name, i) => ({
    name, group, key: (group + '_' + name).toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    results: Array.from({ length: 30 }, (_, n) => {
      const success = !(name === 'Radarr' && n === 11) && !(labDown && name === 'Sonarr' && n > 23);
      return { success, duration: (4 + i * 9 + (n % 5)) * 1e6, timestamp: new Date(Date.now() - (29 - n) * 60e3).toISOString(), conditionResults: [{ condition: success ? '[STATUS] == 200' : '[STATUS] (0) == 200', success }], ...(success ? {} : { errors: ['connection refused'] }) };
    }),
  })));
}
function scrutiny() {
  const d = (id, host_id, model_name, capacity, temp, power_on_hours, device_status = 0) => [id, { device: { wwn: id, device_name: id, host_id, model_name, capacity, device_status, archived: false }, smart: { temp, power_on_hours, collector_date: new Date().toISOString() } }];
  return { success: true, data: { summary: Object.fromEntries([d('sda', 'proxmox', 'SATA SSD', 512e9, 36, 4100), d('sdb', 'nas', 'HGST 6TB', 6e12, 39, 57100, labDown ? 2 : 0), d('sdc', 'nas', 'HGST 6TB', 6e12, 41, 57300), d('sdd', 'nas', 'HGST 6TB', 6e12, 40, 56800)]) } };
}

// ESPN scoreboards: an NFL day with one live, one upcoming and one finished game. Other leagues are quiet.
function espn(league, day) {
  const d = new Date();
  if (league !== 'football/nfl' || day !== icsDate(d)) return { events: [] };
  const g = (id, state, detail, offsetMin, home, away) => ({ id, date: new Date(+d + offsetMin * 60e3).toISOString(), competitions: [{
    status: { type: { state, name: 'STATUS', shortDetail: detail } }, broadcasts: [{ names: ['CBS'] }],
    competitors: [[home, 'home'], [away, 'away']].map(([[abbreviation, shortDisplayName, score, winner], homeAway]) => ({ homeAway, score, winner, records: [{ summary: '8-6' }], team: { abbreviation, shortDisplayName } })),
  }] });
  return { events: [
    g('1', 'post', 'Final', -300, ['BUF', 'Bills', '34', true], ['CHI', 'Bears', '28', false]),
    g('2', 'pre', '', 1, ['ATL', 'Falcons', '0'], ['TB', 'Buccaneers', '0']),
    g('3', 'in', '8:21 - 3rd', -90, ['GB', 'Packers', '21'], ['MIA', 'Dolphins', '17']),
  ] };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
  if (url.pathname === '/_calls') return send(200, calls);
  if (url.pathname.startsWith('/espn/')) return send(200, espn(url.pathname.slice(6).replace(/\/scoreboard$/, ''), url.searchParams.get('dates')));
  if (url.pathname === '/_lab') { labDown = url.searchParams.get('down') === '1'; return send(200, { labDown }); }
  if (url.pathname === '/api/v1/endpoints/statuses') return send(200, gatus());
  if (/^\/api\/v1\/endpoints\/[^/]+\/uptimes\/7d$/.test(url.pathname)) return send(200, /radarr/.test(url.pathname) ? '0.998700' : '1.000000', 'text/plain');
  if (url.pathname === '/api/summary') return send(200, scrutiny());
  if (url.pathname.startsWith('/ical/')) return send(200, ics(url.pathname.split('/')[2]), 'text/calendar');
  if (url.pathname === '/v1/forecast') return send(200, weather());
  if (req.headers.authorization !== 'Bearer ' + TOKEN) return send(401, { message: 'Unauthorized' });
  if (url.pathname === '/api/states') return send(200, [...states.values()]);
  if (url.pathname.startsWith('/api/camera_proxy/') || url.pathname.startsWith('/api/media_player_proxy/')) return send(200, PIXEL, 'image/jpeg');
  const m = url.pathname.match(/^\/api\/services\/(\w+)\/(\w+)$/);
  if (m && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    const resp = service(m[1], m[2], JSON.parse(body || '{}'));
    return send(200, url.searchParams.has('return_response') ? { changed_states: [], service_response: resp || {} } : []);
  }
  send(404, { message: 'not found' });
}).listen(PORT, () => console.log('mock services on :' + PORT));
