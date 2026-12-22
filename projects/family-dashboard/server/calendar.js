// Reads Google Calendar "secret address in iCal format" feeds and expands recurring events.
import ical from 'node-ical';

const PAST_DAYS = 45;
const FUTURE_DAYS = 60;
const TTL_MS = 5 * 60 * 1000;

const cache = new Map(); // url -> { at, events, error }

function ymd(d) {
  // All-day instances come back as local midnight in this process's TZ.
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function text(v) {
  if (v == null) return '';
  if (typeof v === 'object' && 'val' in v) return String(v.val);
  return String(v);
}

async function fetchFeed(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`calendar feed HTTP ${res.status}`);
  const parsed = ical.sync.parseICS(await res.text());
  const from = new Date(Date.now() - PAST_DAYS * 864e5);
  const to = new Date(Date.now() + FUTURE_DAYS * 864e5);
  const out = [];
  for (const ev of Object.values(parsed)) {
    if (!ev || ev.type !== 'VEVENT' || !ev.start) continue;
    if (text(ev.status).toUpperCase() === 'CANCELLED') continue;
    let instances;
    try {
      instances = ical.expandRecurringEvent(ev, { from, to, expandOngoing: true });
    } catch (e) {
      console.warn('[calendar] skipped a recurring event:', e.message);
      continue;
    }
    for (const i of instances) {
      const title = text(i.summary || ev.summary) || '(No title)';
      const base = { uid: ev.uid || title, title, loc: text(ev.location), notes: text(ev.description).slice(0, 400) };
      if (i.isFullDay) {
        const end = i.end && i.end > i.start ? i.end : new Date(+i.start + 864e5);
        out.push({ ...base, allDay: true, startDate: ymd(i.start), endDate: ymd(end) });
      } else {
        const end = i.end && i.end > i.start ? i.end : new Date(+i.start + 30 * 60000);
        out.push({ ...base, allDay: false, start: i.start.toISOString(), end: end.toISOString() });
      }
    }
  }
  return out;
}

// False until a feed has loaded once, so a screen can tell "no events" from "never reached it".
export function feedLoaded(url) { return cache.has(url); }

async function feed(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.events;
  try {
    const events = await fetchFeed(url);
    cache.set(url, { at: Date.now(), events });
    return events;
  } catch (e) {
    // Keep showing the last good copy while Google or the network is down.
    console.warn('[calendar] feed failed:', e.message);
    if (hit) { hit.at = Date.now() - TTL_MS + 60000; return hit.events; }
    return [];
  }
}

// Returns events in the upstream dashboard's shape (dates as strings; the browser revives them).
// An event that appears in several people's calendars becomes one event with all of them.
export async function loadEvents(people, familyCalendars) {
  const everyone = people.map((p) => p.id);
  const sources = [];
  for (const p of people) for (const url of p.calendars) sources.push({ url, who: [p.id] });
  for (const url of familyCalendars) sources.push({ url, who: everyone });

  const results = await Promise.all(sources.map(async (s) => ({ who: s.who, events: await feed(s.url) })));
  const byKey = new Map();
  for (const { who, events } of results) {
    for (const e of events) {
      const key = e.uid + '|' + (e.allDay ? e.startDate : e.start);
      const prev = byKey.get(key);
      if (prev) {
        for (const id of who) if (!prev.people.includes(id)) prev.people.push(id);
      } else {
        byKey.set(key, { ...e, people: who.slice() });
      }
    }
  }
  let n = 0;
  return [...byKey.values()].map((e) => {
    const { uid, ...rest } = e;
    // Keep upstream's people order so colours and lanes stay stable.
    rest.people.sort((a, b) => everyone.indexOf(a) - everyone.indexOf(b));
    return { id: 'ev' + (++n), ...rest };
  });
}
