// Client privacy for the salon screen. Clients can see the screen, so appointment titles are
// reduced here, on the server: whatever this file leaves out never reaches the browser.
//
// The rules only let known words through. A title they can't read becomes "Booked".
import crypto from 'node:crypto';

export const PRIVACY = ['reveal', 'service', 'name-service', 'full'];
const HIDDEN = 'Booked';

// Longest phrases first, so "blow dry" wins over a shorter word inside it.
const SERVICES = [
  'deep conditioning', 'root touch up', 'root touch-up', 'blow dry', 'blow-dry', 'blowout', 'balayage', 'highlights',
  'extensions', 'consultation', 'treatment', 'keratin', 'haircut', 'updo', 'gloss', 'toner', 'color', 'trim',
  'style', 'perm', 'bangs', 'cut', 'manicure', 'pedicure', 'gel', 'facial', 'lashes', 'brows', 'waxing', 'makeup',
];
// Her own entries, shown only when they are the whole title.
const NOT_CLIENTS = ['lunch', 'break', 'closed', 'clean up', 'day off', 'vacation'];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function createSalonPrivacy(opts = {}) {
  const mode = opts.privacy || 'reveal';
  if (!PRIVACY.includes(mode)) throw new Error(`"options.privacy" must be one of ${PRIVACY.join(', ')}`);
  const phrases = [...(opts.services || SERVICES)].map((s) => s.toLowerCase()).sort((a, b) => b.length - a.length);
  const wordRe = phrases.length ? new RegExp('(?<![\\p{L}\\p{N}])(' + phrases.map(escapeRe).join('|') + ')(?![\\p{L}\\p{N}])', 'giu') : null;
  const plain = new Set((opts.notClients || NOT_CLIENTS).map((s) => s.toLowerCase()));
  const salt = crypto.randomBytes(16);
  let details = new Map(); // event id -> what a tap may show

  // "Dana Smith - cut & color" -> { name: 'Dana', service: 'Cut and color' }
  function read(title) {
    const found = wordRe ? [...new Set((title.match(wordRe) || []).map((w) => w.toLowerCase()))] : [];
    const service = found.length ? capital(found.length > 1 ? found.slice(0, -1).join(', ') + ' and ' + found[found.length - 1] : found[0]) : '';
    // A name is only trusted when a separator sets it apart from the service.
    const parts = title.split(/\s+[-–—|]\s+|:\s+|\s+(?:with|for)\s+/i).map((p) => p.trim()).filter(Boolean);
    const others = parts.filter((p) => !(p.match(wordRe || /$^/) || []).length);
    let name = '';
    if (service && parts.length === 2 && others.length === 1) {
      const first = others[0].split(/\s+/)[0];
      if (/^\p{L}[\p{L}'’-]*$/u.test(first)) name = capital(first);
    }
    return { name, service };
  }

  function label({ name, service }) {
    return [name, service && name ? service.charAt(0).toLowerCase() + service.slice(1) : service].filter(Boolean).join(', ') || HIDDEN;
  }

  // Ids stay the same between refreshes, so a tap can't open a different client's appointment.
  // They keep upstream's "ev<number>" shape: live-hooks.js treats any other id as a new event
  // made on the screen and would add it to the calendar.
  function stableId(e) {
    const h = crypto.createHash('sha256').update(salt).update([e.title, e.start || e.startDate, e.end || e.endDate].join('\n')).digest('hex');
    return 'ev' + parseInt(h.slice(0, 12), 16);
  }

  function apply(events) {
    const next = new Map();
    const out = events.map((e) => {
      let id = stableId(e);
      while (next.has(id)) id += '0'; // the same title at the same time, twice
      const isPlain = plain.has(e.title.trim().toLowerCase());
      const known = read(e.title);
      next.set(id, isPlain ? e.title : label(known));
      if (mode === 'full') return { ...e, id };
      const title = isPlain ? e.title : mode === 'reveal' ? HIDDEN : mode === 'service' ? known.service || HIDDEN : label(known);
      // Built field by field: a field added to events later stays private until it is listed here.
      const when = e.allDay ? { allDay: true, startDate: e.startDate, endDate: e.endDate } : { allDay: false, start: e.start, end: e.end };
      return { id, title, loc: '', notes: '', people: e.people, ...when, canReveal: mode === 'reveal' && !isPlain };
    });
    details = next;
    return out;
  }

  // Only the "reveal" setting answers taps; it gives a first name and service, never the raw title.
  function reveal(id) {
    if (mode !== 'reveal' || !details.has(id)) throw Object.assign(new Error('unknown appointment'), { status: 404 });
    return { title: details.get(id) };
  }

  return { mode, apply, reveal };
}
