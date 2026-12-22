// Unit tests for the home office data. Run: node --test test/office.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cached } from '../server/cached.js';
import { parseRemaining, pomodoroConfig, readPomodoro } from '../server/pomodoro.js';
import { parseGatus, parseScrutiny } from '../server/homelab.js';
import { byInterest, parseScoreboard, refreshIn, sportsConfig } from '../server/sports.js';

const NOW = Date.parse('2026-12-22T15:00:00Z');
const ago = (s) => new Date(NOW - s * 1000).toISOString();
const ha = (state, remaining, age = 0, completed = '2') => new Map([
  ['sensor.tc002_pomodoro_state', { state }],
  ['sensor.tc002_pomodoro_remaining', { state: remaining, last_updated: ago(age) }],
  ['sensor.tc002_pomodoro_completed_sessions', { state: completed }],
]);
const pomo = pomodoroConfig();

test('remaining time, including overtime', () => {
  assert.equal(parseRemaining('24:45'), 1485);
  assert.equal(parseRemaining('+01:12'), -72);
  assert.equal(parseRemaining('unknown'), null);
});

test('a running timer is corrected for the age of the reading', () => {
  const p = readPomodoro(pomo, ha('work', '10:00', 10), NOW);
  assert.equal(p.remaining, 590);
  assert.equal(p.total, 1500);
  assert.equal(p.completed, 2);
  assert.equal(readPomodoro(pomo, ha('work', '+01:00', 10), NOW).remaining, -70);
});

test('paused holds, stale holds and says so, missing entities are not connected', () => {
  assert.equal(readPomodoro(pomo, ha('paused', '10:00', 600), NOW).remaining, 600);
  const stale = readPomodoro(pomo, ha('work', '10:00', 600), NOW);
  assert.deepEqual([stale.remaining, stale.stale], [600, true]);
  assert.equal(readPomodoro(pomo, new Map(), NOW).connected, false);
  assert.equal(readPomodoro(pomo, null, NOW).connected, false);
  assert.equal(readPomodoro(pomo, ha('unavailable', '10:00'), NOW).connected, false);
});

test('a session longer than configured stretches the total', () => {
  assert.equal(readPomodoro(pomo, ha('work', '45:00'), NOW).total, 2700);
});

test('gatus: state, outage start and reason', () => {
  const r = (min, success, extra = {}) => ({ success, duration: 12e6, timestamp: ago(min * 60), ...extra });
  const [up, down, none] = parseGatus([
    { key: 'a', name: 'A', group: 'media', results: [r(2, false), r(1, true)] },
    { key: 'b', name: 'B', results: [r(3, true), r(2, false), r(1, false, { conditionResults: [{ condition: '[STATUS] (502) == 200', success: false }] })] },
    { key: 'c', name: 'C', results: [] },
  ], { a: 0.99 });
  assert.deepEqual([up.up, up.ms, up.uptime, up.since], [true, 12, 0.99, null]);
  assert.deepEqual([down.up, down.since, down.reason, down.group], [false, ago(120), '[STATUS] (502) == 200', 'other']);
  assert.equal(none.up, null);
});

test('scrutiny: failing drives first, archived ones dropped', () => {
  const d = (wwn, device_status, archived = false) => ({ device: { wwn, device_name: wwn, device_status, archived }, smart: { temp: 38, power_on_hours: 57000 } });
  const out = parseScrutiny({ data: { summary: { a: d('sda', 0), b: d('sdb', 2), c: d('sdc', 0, true) } } });
  assert.deepEqual(out.map((x) => [x.name, x.ok, x.problem]), [['sdb', false, 'Over Scrutiny threshold'], ['sda', true, '']]);
});

const event = (id, state, start, home, away, extra = {}) => ({
  id, date: start,
  competitions: [{
    status: { type: { state, name: 'X', shortDetail: 'FT', ...extra } },
    competitors: [[home, 'home'], [away, 'away']].map(([[abbr, rank], homeAway]) => ({
      homeAway, score: '3', curatedRank: { current: rank || 99 }, team: { abbreviation: abbr, logo: `https://a.espncdn.com/i/teamlogos/nfl/500/${abbr}.png` },
    })),
  }],
});

test('scoreboard: filters, order of teams, favorites across soccer competitions', () => {
  const cfg = sportsConfig({ leagues: ['football/college-football', 'soccer/uefa.champions'], favorites: ['football/college-football:UGA', 'soccer/eng.1:ARS'] });
  const [cfb, ucl] = cfg.leagues;
  assert.equal(cfb.show, 'ranked');
  const games = parseScoreboard({ events: [
    event('1', 'pre', '2026-12-26T18:00Z', ['AAA'], ['BBB']),
    event('2', 'pre', '2026-12-26T18:00Z', ['AAA', 7], ['BBB']),
    event('3', 'post', '2026-12-26T18:00Z', ['UGA'], ['BBB']),
  ] }, cfb, cfg.favorites);
  assert.deepEqual(games.map((g) => g.id), ['2', '3']);
  assert.deepEqual(games[0].teams.map((t) => [t.abbr, t.score, t.rank]), [['BBB', null, null], ['AAA', null, 7]]);
  const [g] = parseScoreboard({ events: [event('9', 'in', '2026-12-26T18:00Z', ['ARS'], ['RMA'])] }, ucl, cfg.favorites);
  assert.deepEqual(g.teams.map((t) => [t.abbr, t.fav, t.logo]), [['ARS', true, '/i/teamlogos/nfl/500/ARS.png'], ['RMA', false, '/i/teamlogos/nfl/500/RMA.png']]);
});

test('scoreboard: ranked leagues show every bowl game', () => {
  const league = { path: 'football/college-football', show: 'ranked' };
  const bowl = { ...event('1', 'pre', '2026-12-26T18:00Z', ['A'], ['B']), season: { type: 3 } };
  assert.equal(parseScoreboard({ events: [bowl] }, league, []).length, 1);
});

test('scoreboard: postponed games carry no score', () => {
  const league = { path: 'soccer/eng.1', show: 'all' };
  const [g] = parseScoreboard({ events: [event('1', 'post', '2026-12-26T18:00Z', ['A'], ['B'], { name: 'STATUS_POSTPONED', description: 'Postponed' })] }, league, []);
  assert.deepEqual([g.off, g.detail, g.teams[0].score], [true, 'Postponed', null]);
});

test('games sort by interest and refresh faster near kickoff', () => {
  const g = (id, state, min, fav = false) => ({ id, state, fav, start: new Date(NOW + min * 60000).toISOString() });
  const list = [g('old', 'post', -300), g('new', 'post', -100), g('later', 'pre', 90), g('soon', 'pre', 30), g('live', 'in', -10), g('fav', 'post', -900, true)];
  assert.deepEqual(list.sort(byInterest).map((x) => x.id), ['fav', 'live', 'soon', 'later', 'new', 'old']);
  assert.equal(refreshIn([g('a', 'in', -5)], NOW), 30000);
  assert.equal(refreshIn([g('a', 'pre', 1)], NOW), 60000);
  assert.equal(refreshIn([g('a', 'pre', 6)], NOW), 300000);
  assert.equal(refreshIn([], NOW), 600000);
});

test('bad config is refused with a useful message', () => {
  assert.throws(() => sportsConfig({ leagues: ['nfl'] }), /football\/nfl/);
  assert.throws(() => sportsConfig({ favorites: ['ATL'] }), /football\/nfl:ATL/);
});

test('cached keeps the last good value through failures', async () => {
  let t = 1000;
  let fail = false;
  let n = 0;
  const c = cached('test', async () => { if (fail) throw new Error('down'); return ++n; }, 100, { retryMs: 50, now: () => t });
  assert.deepEqual(await c.get(), { value: 1, at: 1000 });
  fail = true;
  t = 1200;
  await c.get();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await c.get(), { value: 1, at: 1000 });
  fail = false;
  t = 1300;
  await c.get();
  await new Promise((r) => setImmediate(r));
  assert.equal((await c.get()).value, 2);
});
