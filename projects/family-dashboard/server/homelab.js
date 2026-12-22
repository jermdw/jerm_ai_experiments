// Homelab health from the monitoring LXC (guides/homelab-monitoring.md): Gatus for "is it up" and
// Scrutiny for drive health. Both are read-only and need no login on the LAN.
import { cached, getJSON } from './cached.js';

const CHECKS = 30; // results drawn per service

export function parseGatus(list, uptimes = {}) {
  return list.map((e) => {
    const results = (e.results || []).slice().sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)).slice(-CHECKS);
    const last = results[results.length - 1];
    // Walk back to the first check of the current run of failures.
    let since = null;
    for (let i = results.length - 1; i >= 0 && !results[i].success; i--) since = results[i].timestamp;
    return {
      key: e.key,
      name: e.name,
      group: e.group || 'other',
      up: last ? !!last.success : null,
      ms: last && last.duration ? Math.max(1, Math.round(last.duration / 1e6)) : null,
      at: last ? last.timestamp : null,
      since,
      reason: last && !last.success ? failure(last) : '',
      uptime: uptimes[e.key] ?? null,
      history: results.map((r) => (r.success ? 1 : 0)),
    };
  });
}

function failure(r) {
  if (r.errors && r.errors.length) return String(r.errors[0]).slice(0, 120);
  const c = (r.conditionResults || []).find((x) => !x.success);
  return c ? c.condition.slice(0, 120) : 'Check failed';
}

// Scrutiny device_status is a bit field: 1 = failed SMART, 2 = failed Scrutiny's own thresholds.
export function parseScrutiny(json) {
  const summary = (json && json.data && json.data.summary) || {};
  return Object.values(summary)
    .filter((d) => d.device && !d.device.archived)
    .map(({ device: d, smart }) => ({
      id: d.scrutiny_uuid || d.wwn,
      name: d.label || d.device_name || d.model_name,
      host: d.host_id || '',
      model: d.model_name || '',
      bytes: d.capacity || 0,
      ok: !d.device_status,
      problem: !d.device_status ? '' : d.device_status & 1 ? 'Failed SMART' : 'Over Scrutiny threshold',
      temp: smart && smart.temp ? smart.temp : null, // Celsius
      hours: (smart && smart.power_on_hours) || null,
      at: (smart && smart.collector_date) || null,
    }))
    .sort((a, b) => a.ok - b.ok || a.host.localeCompare(b.host) || a.name.localeCompare(b.name));
}

export function createHomelab(raw = {}) {
  const trim = (u) => (u || '').replace(/\/$/, '');
  const gatusUrl = trim(raw.gatus);
  const scrutinyUrl = trim(raw.scrutiny);

  let keys = [];
  const uptimes = cached('gatus uptime', async () => {
    const out = {};
    for (const key of keys) {
      const res = await fetch(`${gatusUrl}/api/v1/endpoints/${encodeURIComponent(key)}/uptimes/7d`, { signal: AbortSignal.timeout(8000) });
      const v = res.ok ? parseFloat(await res.text()) : NaN;
      if (!Number.isNaN(v)) out[key] = v;
    }
    return out;
  }, 10 * 60 * 1000);

  const gatus = cached('gatus', async () => {
    const list = await getJSON(`${gatusUrl}/api/v1/endpoints/statuses?page=1&pageSize=${CHECKS}`);
    keys = list.map((e) => e.key);
    return list;
  }, 30 * 1000);

  const scrutiny = cached('scrutiny', async () => parseScrutiny(await getJSON(`${scrutinyUrl}/api/summary`)), 15 * 60 * 1000);

  return async function homelab() {
    const g = gatusUrl ? await gatus.get() : { value: null, at: 0 };
    const [u, s] = await Promise.all([
      g.value ? uptimes.get() : { value: null },
      scrutinyUrl ? scrutiny.get() : { value: null, at: 0 },
    ]);
    return {
      services: { configured: !!gatusUrl, at: g.at, list: g.value ? parseGatus(g.value, u.value || {}) : [] },
      drives: { configured: !!scrutinyUrl, at: s.at, list: s.value || [] },
    };
  };
}
