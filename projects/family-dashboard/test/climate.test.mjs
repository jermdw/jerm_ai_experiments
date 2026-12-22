// Thermostat commands, with a pretend Home Assistant: node --test test/climate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DATA_DIR = '/nonexistent';
process.env.OPEN_METEO_URL = 'http://127.0.0.1:9/'; // no weather needed
const { createDashboard } = await import('../server/dashboard.js');
const { loadScreens } = await import('../server/config.js');
const cfg = loadScreens({ people: [{ id: 'a' }], climate: 'climate.x' }).get('default');

async function send(state, attributes, body) {
  const calls = [];
  const ha = { enabled: true, states: async () => new Map([['climate.x', { state, attributes }]]), call: async (d, service, { entity_id, ...data }) => { calls.push([service, data]); } };
  const dash = createDashboard(cfg, ha, { state: { stars: {}, history: {} }, save() {} });
  const shown = (await dash.build()).climate;
  await dash.setClimate(typeof body === 'function' ? body(shown) : body);
  return calls;
}
const range = { temperature: null, target_temp_low: 68, target_temp_high: 74, current_temperature: 70 };

test('heat/cool moves both targets and keeps the gap', async () => {
  assert.deepEqual(await send('heat_cool', range, (c) => { assert.deepEqual([c.set, c.low, c.high], [68, 68, 74]); return { mode: c.mode, set: c.set + 1 }; }), [['set_temperature', { target_temp_low: 69, target_temp_high: 75 }]]);
});
test('one target in heat or cool, without setting the mode again', async () => {
  assert.deepEqual(await send('heat', { temperature: 70 }, { mode: 'heat', set: 71 }), [['set_temperature', { temperature: 71 }]]);
});
test('changing only the mode leaves the targets to the thermostat', async () => {
  assert.deepEqual(await send('heat', { temperature: 70 }, { mode: 'cool', set: 70 }), [['set_hvac_mode', { hvac_mode: 'cool' }]]);
  assert.deepEqual(await send('heat_cool', range, { mode: 'off', set: 68 }), [['set_hvac_mode', { hvac_mode: 'off' }]]);
});
