// The salon screen, start to finish: real server, pretend Home Assistant and calendar, real browser.
//   PUBLIC_DIR=/tmp/pfd/dashboard/dist node test/salon.cjs [screenshot-dir]   (build it first, see README)
process.env.TZ = 'America/New_York';
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
const SHOTS = process.argv[2], HA = 8133, PORT = 8134, BASE = `http://localhost:${PORT}/s/salon`;

const pad = (n) => String(n).padStart(2, '0');
const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
const stamp = (d) => d.toISOString().replace(/[-:]|\.\d+/g, '');
const EVENTS = [[10, 0, 12, 0, 'Dana Smith - Cut & color'], [11, 30, 12, 0, 'Lee Ortiz - Bangs'], [12, 0, 12, 30, 'Lunch'],
  [13, 15, 15, 0, 'Maria Lopez - Balayage'], [15, 15, 16, 0, 'Haircut for Jo Park'], [16, 0, 16, 15, 'Sam Reed 770-555-0100']];
const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' + EVENTS.map(([a, b, c, d, t], i) =>
  `BEGIN:VEVENT\r\nUID:e${i}\r\nDTSTART:${stamp(at(a, b))}\r\nDTEND:${stamp(at(c, d))}\r\nSUMMARY:${t}\r\nLOCATION:12 Oak St\r\nDESCRIPTION:allergic to PPD\r\nEND:VEVENT\r\n`).join('') + 'END:VCALENDAR\r\n';
const PRIVATE = /Dana|Smith|Ortiz|Maria|Lopez|Park|Reed|555|Oak|PPD|alayage/;

const calls = [];
let calendarUp = true;
const st = (entity_id, state, attributes) => ({ entity_id, state, attributes });
const STATES = [
  st('light.mirror', 'on', { friendly_name: 'Mirror lights', brightness: 230, supported_color_modes: ['color_temp'] }),
  st('light.ceiling', 'off', { friendly_name: 'Ceiling', supported_color_modes: ['onoff'] }),
  st('light.lamp', 'unavailable', { friendly_name: 'Lamp', supported_color_modes: ['brightness'] }),
  st('climate.salon', 'cool', { current_temperature: 71, temperature: 70, current_humidity: 44, hvac_modes: ['off', 'heat', 'cool', 'dry'] }),
  st('climate.house', 'heat', { current_temperature: 60, temperature: 61, hvac_modes: ['off', 'heat'] }),
  st('media_player.spotify', 'playing', { media_title: 'Dreams', media_artist: 'Fleetwood Mac', volume_level: 0.35 }),
];
const mock = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (code, x) => { res.writeHead(code); res.end(typeof x === 'string' ? x : JSON.stringify(x)); };
  if (req.url === '/work.ics') return calendarUp ? send(200, ICS) : send(500, '');
  if (req.url === '/api/states') return send(200, STATES);
  if (req.url.startsWith('/api/services/')) { calls.push([req.url.slice(14), JSON.parse(body)]); return send(200, []); }
  if (req.url.startsWith('/weather')) return send(200, { hourly: { temperature_2m: Array(24).fill(47), precipitation_probability: Array(24).fill(0), weather_code: Array(24).fill(2), is_day: Array(24).fill(1) }, daily: { temperature_2m_max: [52], temperature_2m_min: [31] }, current: { temperature_2m: 47, apparent_temperature: 44, relative_humidity_2m: 60, wind_speed_10m: 5 } });
  send(404, {});
});

const example = JSON.parse(fs.readFileSync(path.join(__dirname, '../examples/salon.json'), 'utf8')).screens.salon;
const config = {
  people: [{ id: 'partner', name: 'Partner', color: '#E4007C', calendars: [] }],
  homeAssistant: { url: `http://127.0.0.1:${HA}` },
  climate: 'climate.house',
  screens: { salon: { ...example,
    people: [{ id: 'partner', calendars: [`http://127.0.0.1:${HA}/work.ics`] }],
    rooms: [{ name: 'Salon', devices: ['light.mirror', 'light.ceiling', 'light.lamp'] }],
    climate: 'climate.salon', media: { entity: 'media_player.spotify', room: 'Salon' },
    options: { ...example.options, speaker: 'Salon speakers', playlists: [{ name: 'Salon mix', id: 'spotify:playlist:abc' }] } } },
};

let server;
async function start(cfg) {
  if (server) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'salon-'));
  fs.writeFileSync(dir + '/config.json', JSON.stringify(cfg));
  server = spawn('node', ['server.js'], { cwd: path.join(__dirname, '../server'), stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, PORT, CONFIG_PATH: dir + '/config.json', DATA_DIR: dir, CACHE_DIR: dir, HA_TOKEN: 't', HA_URL: '', OPEN_METEO_URL: `http://127.0.0.1:${HA}/weather` } });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/data')).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('server did not start');
}

(async () => {
  await new Promise((r) => mock.listen(HA, r));
  const browser = await chromium.launch();
  const errors = [];
  async function open(h, m) {
    const p = await browser.newPage({ viewport: { width: 1920, height: 1080 }, timezoneId: 'America/New_York' });
    p.on('pageerror', (e) => errors.push(e.message));
    await p.clock.install({ time: at(h, m) });
    await p.goto(BASE + '/');
    await p.waitForFunction(() => window.App && App.current);
    return p;
  }
  const shot = (p, n) => SHOTS && p.screenshot({ path: `${SHOTS}/salon-${n}.png` });
  const post = (p, b) => fetch(BASE + '/api/' + p, { method: 'POST', body: JSON.stringify(b) });
  try {
    await start(config);

    // ---- nothing private leaves the server until a tap asks for it
    const text = await (await fetch(BASE + '/api/data')).text();
    assert.doesNotMatch(text, PRIVATE);
    assert.deepEqual(JSON.parse(text).events.map((e) => e.title).sort(), ['Booked', 'Booked', 'Booked', 'Booked', 'Booked', 'Lunch']);
    const main = await (await fetch(`http://localhost:${PORT}/api/data`)).json();
    assert.deepEqual(main.events, []);
    assert.equal((await post('screen/reveal', { id: 'ev1' })).status, 404);
    for (const b of [{ action: 'pick', pick: 9 }, { action: 'pick', pick: 'length' }, { action: 'volume' }, {}]) assert.equal((await post('screen/music', b)).status, 400);
    console.log('  ok  client details stay on the server');

    // ---- the day, and a tap
    let p = await open(14, 14);
    assert.equal(await p.evaluate(() => App.current), 'salon');
    assert.equal(await p.isVisible('.rail'), false);
    assert.match(await p.textContent('.sl-hero'), /Finishes at 3:00 PM46min.*Next at 3:15 PM, after 15 min free/);
    await shot(p, 'day');
    await p.click('.sl-ap.is-now');
    await p.waitForSelector('.sl-ap.is-shown');
    assert.match(await p.textContent('.sl-ap.is-shown'), /^Maria, balayage/);
    await shot(p, 'reveal');
    await p.clock.runFor(21000);
    assert.doesNotMatch(await p.textContent('.sl'), PRIVATE);
    console.log('  ok  a tap shows first name and service, for 20 seconds');

    // ---- controls reach this room only
    await p.click('[data-light]:has-text("Ceiling")'); await p.click('[data-temp="1"]'); await p.click('[data-media="toggle"]');
    await p.click('[data-media="next"]'); await p.click('[data-pick="0"]');
    await p.$eval('[data-volume]', (e) => { e.value = 50; e.dispatchEvent(new Event('change', { bubbles: true })); });
    await p.$eval('[data-level]', (e) => { e.value = 30; e.dispatchEvent(new Event('change', { bubbles: true })); });
    await p.clock.runFor(1500); await p.waitForTimeout(400);
    const did = (service, data) => assert.ok(calls.some(([s, d]) => s === service && Object.entries(data).every(([k, v]) => d[k] === v)), service + ' ' + JSON.stringify(calls));
    did('light/turn_on', { entity_id: 'light.ceiling' });
    did('light/turn_on', { entity_id: 'light.mirror', brightness_pct: 30 });
    did('climate/set_temperature', { entity_id: 'climate.salon', temperature: 71 });
    did('media_player/media_pause', { entity_id: 'media_player.spotify' });
    did('media_player/media_next_track', { entity_id: 'media_player.spotify' });
    did('media_player/volume_set', { volume_level: 0.5 });
    did('media_player/select_source', { source: 'Salon speakers' });
    did('media_player/play_media', { media_content_type: 'playlist', media_content_id: 'spotify:playlist:abc' });
    assert.ok(!calls.some(([, d]) => d.entity_id === 'climate.house'));
    assert.deepEqual(await p.$$eval('[data-mode-set]', (els) => els.map((e) => e.textContent)), ['Heat', 'Cool', 'Dry', 'Off']);
    assert.equal(await p.$$eval('[data-level]', (els) => els.length), 1);
    assert.equal(await p.getByText('Not responding').count(), 1);
    // Auto with a range: both numbers show, move together, and stop at the limits.
    const air = () => p.textContent('.sl-air strong');
    await p.evaluate(() => { Object.assign(DATA.climate, { mode: 'auto', set: 68, low: 68, high: 84 }); App.rerender(); });
    assert.equal(await air(), '68°to84°');
    if (SHOTS) await p.locator('.sl-room').screenshot({ path: `${SHOTS}/salon-range.png` });
    await p.click('[data-temp="1"]'); await p.click('[data-temp="1"]'); await p.click('[data-temp="1"]');
    assert.equal(await air(), '70°to86°');
    await p.click('[data-mode-set="cool"]');
    assert.equal(await air(), '70°');
    // A light that can't work must not look as if it did.
    assert.equal(await p.isDisabled('[data-light]:has-text("Lamp")'), true);
    const before = calls.length;
    await p.click('text=Lamp', { force: true });
    await p.clock.runFor(1500); await p.waitForTimeout(300);
    assert.ok(!calls.slice(before).some(([, d]) => d.entity_id === 'light.lamp'));
    assert.equal(await p.$('.is-on:has-text("Lamp")'), null);
    console.log('  ok  lights, A/C and music reach the salon\'s own devices');
    await p.close();

    p = await open(11, 40);
    assert.match(await p.textContent('.sl-hero'), /1 other appointment also under way/);
    await shot(p, 'overlap');
    await p.close();
    p = await open(18, 30);
    assert.match(await p.textContent('.sl-hero'), /Done for today/);
    await p.close();

    // ---- problems look like problems, never like a free day or the demo family
    p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    let down = true;
    await p.route('**/api/data', (r) => (down ? r.abort() : r.continue()));
    await p.goto(BASE + '/');
    await p.waitForSelector('.sl-hero:has-text("Can’t reach the home server")', { timeout: 20000 });
    assert.equal(await p.$('.sl-ap'), null);
    down = false;
    await p.waitForSelector('.sl-ap', { timeout: 40000 });
    await p.close();
    calendarUp = false;
    await start(config);
    p = await open(10, 0);
    assert.match(await p.textContent('.sl-hero'), /Can’t read the calendar/);
    await p.close();
    await start({ ...config, climate: null, screens: { salon: { ...example, people: ['partner'], rooms: [], climate: null, media: null, options: { ...example.options, placeholders: ['Ceiling <lights>', 'Mirror lights'] } } } });
    p = await open(10, 0);
    assert.match(await p.textContent('.sl'), /No calendar connected.*No music connected.*No A\/C connected.*Ceiling <lights>Not set up yetMirror lightsNot set up yet/);
    assert.equal(await p.$('[data-all]'), null);
    assert.equal(await p.$$eval('.sl-light button:not([disabled])', (b) => b.length), 0);
    await shot(p, 'unconnected');
    console.log('  ok  outages and missing devices are named');
    assert.deepEqual(errors, []);
    console.log('PASS');
  } finally { await browser.close(); if (server) server.kill(); mock.close(); }
})().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; });
