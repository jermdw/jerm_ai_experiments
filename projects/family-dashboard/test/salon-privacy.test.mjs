// node --test test/salon-privacy.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSalonPrivacy } from '../server/salon-privacy.js';

const at = { allDay: false, start: '2026-12-22T15:00:00.000Z', end: '2026-12-22T16:00:00.000Z', people: ['her'] };
const ev = (title, extra = {}) => ({ id: 'ev1', title, loc: '12 Oak St', notes: 'call 770-555-0100', ...at, ...extra });
const titles = (privacy, ...t) => createSalonPrivacy({ privacy }).apply(t.map((x) => ev(x))).map((e) => e.title);

test('hides every client by default, and shows her own entries', () => {
  const [a, b] = createSalonPrivacy().apply([ev('Dana Smith - cut & color'), ev('Lunch')]);
  assert.equal(a.title, 'Booked');
  assert.equal(b.title, 'Lunch');
  assert.doesNotMatch(JSON.stringify([a, b]), /Dana|Smith|770|Oak|cut/);
});

test('a tap gives the first name and service only', () => {
  const p = createSalonPrivacy();
  const [e] = p.apply([ev('Dana Smith - cut & color')]);
  assert.deepEqual(p.reveal(e.id), { title: 'Dana, cut and color' });
});

test('service mode never shows a name, whichever way round the title is', () => {
  assert.deepEqual(titles('service', 'Dana Smith - Balayage', 'Balayage with Dana Smith', 'Dana Smith', 'Dana balayage 770-555-0100'),
    ['Balayage', 'Balayage', 'Booked', 'Balayage']);
});

test('name mode drops last names and falls back when unsure', () => {
  assert.deepEqual(titles('name-service', 'Dana Smith - Blow dry', 'Haircut for Dana Smith', 'Dana Smith', '770-555-0100 - cut', 'Cutler - Dana Smith'),
    ['Dana, blow dry', 'Dana, haircut', 'Booked', 'Cut', 'Booked']);
});

test('only reveal mode answers taps', () => {
  for (const privacy of ['service', 'name-service', 'full']) {
    const p = createSalonPrivacy({ privacy });
    const [e] = p.apply([ev('Dana Smith - cut')]);
    assert.throws(() => p.reveal(e.id), /unknown appointment/);
  }
  assert.throws(() => createSalonPrivacy().reveal('ev1'), /unknown appointment/);
});

test('ids are stable, unique and look like server ids to live-hooks.js', () => {
  const p = createSalonPrivacy();
  const one = p.apply([ev('Dana - cut'), ev('Dana - cut'), ev('Lee - cut')]).map((e) => e.id);
  const two = p.apply([ev('Dana - cut'), ev('Dana - cut'), ev('Lee - cut')]).map((e) => e.id);
  assert.deepEqual(one, two);
  assert.equal(new Set(one).size, 3);
  for (const id of one) assert.match(id, /^ev\d+$/);
});

test('rejects a misspelled setting instead of guessing', () => {
  assert.throws(() => createSalonPrivacy({ privacy: 'names' }), /options.privacy/);
});
