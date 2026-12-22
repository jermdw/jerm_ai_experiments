// The home office screen, against the same servers as e2e.cjs (see README; ESPN_URL points at the mock).
//   node test/office.cjs [http://localhost:8095] [screenshot-dir]
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const BASE = process.argv[2] || 'http://localhost:8095';
const SHOTS = process.argv[3] || '';
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:8123';

(async () => {
  await fetch(MOCK + '/_lab?down=0');
  const bad = await fetch(BASE + '/s/office/api/screen/timer', { method: 'POST', body: '{"action":"constructor"}' });
  assert.equal(bad.status, 400);

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, timezoneId: 'America/New_York' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE + '/s/office/');
  await page.waitForSelector('.of-timer');
  const shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/office-${n}.png` });
  const rail = await page.$$eval('.rail-item', (els) => els.filter((e) => e.offsetParent).map((e) => e.dataset.go));
  assert.deepEqual(rail, ['desk', 'calendar', 'scores', 'lab', 'control']);

  // Desk: nothing spills out of its box.
  const spills = () => page.$$eval('.view.is-active .of-timer, .view.is-active .of-scores, .view.is-active .of-games, .view.is-active .of-lab, .view.is-active .of-page', (els) => els.filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
  assert.deepEqual(await spills(), []);
  const names = await page.$$eval('.of-scores .of-game', (els) => els.map((e) => e.className.replace('of-game is-', '')));
  assert.deepEqual(names, ['in', 'pre', 'post']);
  assert.match(await page.textContent('.of-lab'), /All 14 services up/);
  assert.match(await page.textContent('.of-agenda'), /SAHS lecture|Nothing else today/);
  assert.doesNotMatch(await page.textContent('.of-agenda'), /Piano lesson/);
  console.log('  ok  desk shows live scores first, homelab and only Jeremy’s calendar');

  // Timer: counts down between polls, and the buttons press the real ones.
  const secs = () => page.$eval('[data-left]', (e) => { const [m, s] = e.textContent.split(':'); return +m * 60 + +s; });
  const a = await secs();
  await page.waitForTimeout(3000);
  const gone = a - await secs();
  assert.ok(gone >= 2 && gone <= 4, `timer moved ${gone} s in 3 s`);
  await shot('desk');
  await page.click('[data-timer="toggle"]');
  await page.waitForSelector('.of-timer.is-paused', { timeout: 8000 });
  const presses = async () => (await (await fetch(MOCK + '/_calls')).json()).filter((c) => c.domain === 'button').map((c) => c.data.entity_id);
  assert.deepEqual((await presses()).slice(-1), ['button.tc002_pomodoro_start_pause']);
  await page.click('[data-timer="reset"]'); // a tap is not enough to throw a session away
  await page.waitForTimeout(500);
  assert.ok(!(await presses()).includes('button.tc002_pomodoro_reset'));
  await page.hover('[data-timer="reset"]');
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  await page.waitForSelector('.of-timer.is-idle', { timeout: 8000 });
  await shot('desk-idle');
  await page.click('[data-timer="toggle"]');
  await page.waitForSelector('.of-timer.is-work', { timeout: 8000 });
  await page.click('[data-timer="skip"]');
  await page.waitForSelector('.of-timer.is-break', { timeout: 8000 });
  await shot('desk-break');
  console.log('  ok  timer starts, pauses, finishes, and stops only when held');

  await page.click('.rail-item[data-go="scores"]');
  await page.waitForSelector('.of-leagues');
  assert.deepEqual(await page.$$eval('.of-league h2', (e) => e.map((x) => x.textContent)), ['NFL']);
  assert.match(await page.textContent('.of-foot'), /No games this week: College football.*MLB/);
  await shot('scores');
  await page.click('.rail-item[data-go="lab"]');
  await page.waitForSelector('.of-svc');
  assert.equal(await page.$$eval('.of-svc:not(.of-svc--head)', (e) => e.length), 14);
  assert.deepEqual(await spills(), []);
  await shot('lab');

  // It never drifts to photos by day.
  assert.equal(await page.evaluate(() => App.isNight() || App.idle.ambient === Infinity), true);
  assert.deepEqual(errors, []);
  console.log('PASS');
  await browser.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
