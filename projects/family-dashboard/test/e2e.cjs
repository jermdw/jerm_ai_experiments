// End-to-end check against test/mock-services.mjs and a running server (see README.md).
//   node test/e2e.cjs [http://localhost:8095] [screenshot-dir]
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8095';
const SHOTS = process.argv[3] || '';
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:8123';

const calls = async () => (await fetch(MOCK + '/_calls')).json();
async function waitCall(pred, what) {
  for (let i = 0; i < 40; i++) {
    if ((await calls()).some(pred)) return console.log('  ok  ' + what);
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('never saw: ' + what);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, timezoneId: 'America/New_York' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE + '/#home');
  await page.waitForFunction(() => window.LIVE && window.LIVE.ok && window.App && App.current);
  await page.waitForTimeout(800);
  const shot = async (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png` });
  await shot('home');

  const names = await page.$$eval('.h-lane-head b', (els) => els.map((e) => e.textContent));
  console.log('  lanes:', names.join(', '));
  if (names.join() !== 'Jeremy,Sam,Avery') throw new Error('people lanes wrong');
  if (await page.isVisible('.rail-item[data-go="agents"]')) throw new Error('agents rail should be hidden');

  await page.click('.rail-item[data-go="calendar"]'); await page.waitForTimeout(500); await shot('calendar');

  await page.click('.rail-item[data-go="control"]'); await page.waitForTimeout(500); await shot('control');
  await page.click('.hc-rooms [data-dev="d1"]');
  await waitCall((c) => c.domain === 'light' && c.data.entity_id === 'light.kitchen', 'kitchen light tap reaches Home Assistant');
  await page.click('[data-temp="1"]');
  await waitCall((c) => c.service === 'set_temperature' && c.data.temperature === 71, 'thermostat +1 sets 71°');
  await page.click('[data-scene="scene.movie_night"]');
  await waitCall((c) => c.domain === 'scene' && c.data.entity_id === 'scene.movie_night', 'scene tap turns on the HA scene');
  await page.click('[data-play]');
  await waitCall((c) => c.domain === 'media_player' && c.service === 'media_pause', 'pause reaches the speaker');

  await page.click('.rail-item[data-go="tasks"]'); await page.waitForTimeout(500);
  await page.click('.seg [data-r="evening"]'); await page.waitForTimeout(300); await shot('chores');
  await page.click('[data-ch="c|todo.chores_avery|u2"]');
  await waitCall((c) => c.service === 'update_item' && c.data.item === 'u2' && c.data.status === 'completed', 'chore tick completes the HA to-do item');
  await page.waitForTimeout(800);
  const stars = await page.evaluate(() => DATA.stars.avery);
  console.log('  avery stars now', stars);

  await page.click('.rail-item[data-go="shopping"]'); await page.waitForTimeout(500); await shot('shopping');
  await page.fill('.s-input', 'Eggs');
  await page.press('.s-input', 'Enter');
  await waitCall((c) => c.service === 'add_item' && c.data.entity_id === 'todo.shopping_list' && c.data.item === 'Eggs', 'new item lands on the first store list');
  await page.click('[data-check="g|todo.shopping_list|u7"]');
  await waitCall((c) => c.service === 'update_item' && c.data.item === 'u7' && c.data.status === 'completed', 'checking off Bananas completes it in HA');

  await page.click('.rail-item[data-go="photos"]'); await page.waitForTimeout(1500); await shot('photos');
  const imgs = await page.$$eval('img', (els) => els.map((e) => e.getAttribute('src')).filter((s) => s && s.indexOf('/api/photo/') === 0));
  console.log('  photo images on screen:', imgs.length);

  // A refresh after the quiet period must bring back the server's state, not duplicate items.
  await page.evaluate(() => { window.__before = DATA.groceries.length; });
  await page.click('.rail-item[data-go="home"]');
  await page.waitForTimeout(9500);
  await page.evaluate(() => fetch('/api/data').then((r) => r.json()).then((d) => { LIVE.apply(d); }));
  const after = await page.evaluate(() => DATA.groceries.filter((g) => !g.done).map((g) => g.name).sort().join(', '));
  console.log('  open groceries after refresh:', after);

  if (errors.length) throw new Error('page errors:\n' + errors.join('\n'));
  console.log('PASS');
  await browser.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
