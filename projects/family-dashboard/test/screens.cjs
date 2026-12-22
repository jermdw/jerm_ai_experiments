// Per-screen checks, against the same servers as e2e.cjs (see README).
//   node test/screens.cjs [http://localhost:8095] [screenshot-dir]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const BASE = process.argv[2] || 'http://localhost:8095';
const SHOTS = process.argv[3] || '';
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:8123';
const get = async (p) => (await fetch(BASE + p)).json();
const post = (p, body) => fetch(BASE + p, { method: 'POST', body: JSON.stringify(body) });
const calls = async () => (await fetch(MOCK + '/_calls')).json();

(async () => {
  // ---- API
  const main = await get('/api/data');
  const demo = await get('/s/demo/api/data');
  assert.equal(main.live.screen, 'default');
  assert.deepEqual(main.live.views, ['home', 'calendar', 'tasks', 'shopping', 'photos', 'control']);
  assert.equal(demo.live.screen, 'demo');
  assert.deepEqual(demo.people.map((p) => [p.id, p.color]), [['sam', '#E4007C']]);
  assert.deepEqual(demo.events.map((e) => e.title), ['Private client']);
  assert.ok(!/Jane Doe|Private client/.test(JSON.stringify(main)), 'a screen\'s own calendar leaked into the default screen');
  assert.ok(!/Jane Doe/.test(JSON.stringify(demo)), 'transform must run before the data is sent');
  assert.deepEqual(demo.devices.map((d) => d.name), ['Porch Light']);
  assert.deepEqual([demo.chores, demo.groceries, demo.cameras], [[], [], []]);
  console.log('  ok  each screen gets only its own data');

  assert.equal((await fetch(BASE + '/s/nope/')).status, 404);
  assert.equal((await fetch(BASE + '/s/demo', { redirect: 'manual' })).headers.get('location'), '/s/demo/');
  assert.equal((await fetch(BASE + '/s/demo/api/camera/camera.porch')).status, 404);
  assert.equal((await fetch(BASE + '/api/camera/camera.porch')).status, 200);
  assert.equal((await fetch(BASE + '/api/screen/echo')).status, 404);
  assert.deepEqual(await get('/s/demo/api/screen/echo?a=1'), { query: { a: '1' } });
  assert.equal((await fetch(BASE + '/s/demo/api/screen/constructor')).status, 404);
  // d1 is the porch light on "demo" and the kitchen light on the default screen.
  assert.equal((await post('/s/demo/api/device', { id: 'd1', on: true, level: 40 })).status, 200);
  assert.equal((await calls()).pop().data.entity_id, 'light.porch');
  assert.equal((await post('/s/demo/api/device', { id: 'd2', on: true })).status, 404);
  console.log('  ok  actions reach only that screen\'s devices');

  // Domains: demo.<anything> opens the demo screen, other names open the default one.
  const viaHost = (host, path = '/') => new Promise((ok, bad) => {
    const u = new URL(BASE);
    require('node:http').get({ host: u.hostname, port: u.port, path, headers: { host } }, (res) => { res.resume(); ok([res.statusCode, res.headers.location]); }).on('error', bad);
  });
  assert.deepEqual(await viaHost('demo.lab.example'), [302, '/s/demo/']);
  assert.deepEqual(await viaHost('Demo.lab.example', '/?diag'), [302, '/s/demo/?diag']);
  assert.deepEqual(await viaHost('demo.lab.example', '/s/demo/'), [200, undefined]);
  for (const h of ['family.lab.example', 'default.lab.example', '192.168.87.206:8095']) assert.deepEqual(await viaHost(h), [200, undefined]);
  console.log('  ok  a screen opens from its own domain');

  // ---- browser
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, timezoneId: 'America/New_York' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const rail = () => page.$$eval('.rail-item', (els) => els.filter((e) => e.offsetParent).map((e) => e.dataset.go));
  await page.goto(BASE + '/s/demo');
  await page.waitForFunction(() => window.LIVE && LIVE.ok && window.App && App.current);
  assert.deepEqual(await rail(), ['demo', 'calendar', 'control']);
  assert.equal(await page.evaluate(() => App.current), 'demo');
  assert.equal(await page.title(), 'Demo screen');
  assert.equal(await page.textContent('.demo-hello'), 'Hello Sam');
  assert.equal(await page.$eval('.demo-hello', (e) => getComputedStyle(e).color), 'rgb(0, 102, 51)');
  await page.click('[data-stop]');
  await page.waitForTimeout(500);
  assert.equal((await calls()).pop().service, 'media_stop');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/demo.png` });
  await page.click('.rail-item[data-go="control"]');
  await page.waitForTimeout(400);
  await page.click('.hc-rooms [data-dev="d1"]');
  await page.waitForTimeout(1200);
  const last = (await calls()).pop();
  assert.deepEqual([last.service, last.data.entity_id], ['turn_off', 'light.porch']);
  // Idle: back to this screen's start view after 30 s, and never into photo mode (ambient: 0).
  assert.deepEqual(await page.evaluate(() => [App.idle.home, App.idle.ambient === Infinity]), [30, true]);
  await page.evaluate(() => { App.idle.home = 2; App.resetIdle(); });
  await page.waitForFunction(() => App.current === 'demo', null, { timeout: 6000 });
  console.log('  ok  /s/demo/ shows its own views, start screen, style and actions');

  // The same screen from its own domain (Chromium resolves *.localhost to this machine).
  await page.goto(BASE.replace(/\/\/[^:/]+/, '//demo.localhost'));
  await page.waitForFunction(() => window.LIVE && LIVE.ok && window.App && App.current === 'demo');
  assert.equal(await page.textContent('.demo-hello'), 'Hello Sam');

  await page.goto(BASE + '/');
  await page.waitForFunction(() => window.LIVE && LIVE.ok && window.App && App.current);
  assert.deepEqual(await rail(), ['home', 'calendar', 'tasks', 'shopping', 'photos', 'control']);
  assert.equal(await page.evaluate(() => App.current), 'home');
  assert.equal(await page.title(), 'Home HQ');
  assert.equal(await page.$('#view-demo'), null);
  assert.deepEqual(await page.evaluate(() => [App.idle.home, App.idle.ambient]), [60, 120]);
  console.log('  ok  / is the family dashboard as before');
  assert.deepEqual(errors, []);
  console.log('PASS');
  await browser.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
