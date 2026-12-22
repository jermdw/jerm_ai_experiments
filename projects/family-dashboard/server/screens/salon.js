// Salon screen: hides client details, and adds what the family screens don't need (volume, skip,
// playlists, which lights dim, which A/C modes exist). Browser side: web/screens/salon.js.
import { createSalonPrivacy } from '../salon-privacy.js';
import { feedLoaded } from '../calendar.js';

export default function ({ cfg, ha, options }) {
  const privacy = createSalonPrivacy(options);
  const open = options.open ?? 9;
  const close = options.close ?? 18;
  if (!(open >= 0 && close <= 24 && open < close)) throw new Error('"options.open" and "options.close" must be hours, such as 9 and 18');
  const picks = options.playlists || [];
  for (const p of picks) if (!p.name || !p.id) throw new Error('each entry in "options.playlists" needs a "name" and an "id"');
  const placeholders = options.placeholders || []; // lights not in Home Assistant yet: names only
  if (!Array.isArray(placeholders) || placeholders.some((n) => typeof n !== 'string')) throw new Error('"options.placeholders" must be a list of names');
  const player = cfg.media && (cfg.media.entity || cfg.media);
  const feeds = [...cfg.people.flatMap((p) => p.calendars), ...cfg.familyCalendars];

  const usable = (s) => !!s && s.state !== 'unavailable' && s.state !== 'unknown';
  const status = (entity, s) => (!entity ? 'none' : usable(s) ? 'ok' : 'error');

  async function transform(data) {
    data.events = privacy.apply(data.events); // first, and not in a try: if it fails, nothing is sent
    let states = new Map();
    try { if (ha.enabled) states = await ha.states(); } catch (e) { console.warn('[salon] states failed:', e.message); }

    const ac = states.get(cfg.climate);
    const has = new Set((ac && ac.attributes.hvac_modes) || []);
    // The shared climate code sends "auto" as heat_cool, so offer it only where that exists.
    const modes = ['heat', 'cool', 'auto', 'dry', 'off'].filter((m) => has.has(m === 'auto' ? 'heat_cool' : m)).slice(0, 5);
    if (ac && ['dry', 'fan_only', 'auto'].includes(ac.state)) data.climate.mode = ac.state === 'auto' ? 'schedule' : ac.state;

    const music = states.get(player);
    const volume = usable(music) && typeof music.attributes.volume_level === 'number' ? Math.round(music.attributes.volume_level * 100) : null;
    const dims = {};
    for (const spec of cfg.rooms.flatMap((r) => r.devices)) {
      const s = states.get(spec.entity);
      dims[spec.id] = spec.entity.startsWith('light.') && ((s && s.attributes.supported_color_modes) || []).some((m) => m !== 'onoff' && m !== 'unknown');
    }
    data.extra = {
      open, close, modes, volume, dims, placeholders,
      picks: picks.map((p) => p.name),
      calendar: !feeds.length ? 'none' : feeds.every(feedLoaded) ? 'ok' : 'error',
      climate: status(cfg.climate, ac),
      media: status(player, music),
    };
    return data;
  }

  async function music(body) {
    if (!player) throw Object.assign(new Error('no player set up'), { status: 400 });
    const call = (service, data = {}) => ha.call('media_player', service, { entity_id: player, ...data });
    if (body.action === 'next') await call('media_next_track');
    else if (body.action === 'previous') await call('media_previous_track');
    else if (body.action === 'volume' && Number.isFinite(body.volume)) await call('volume_set', { volume_level: Math.max(0, Math.min(100, body.volume)) / 100 });
    else if (body.action === 'pick' && Number.isInteger(body.pick) && picks[body.pick]) {
      // Spotify needs to know where to play. Without this it uses the last device, which may be in the house.
      if (options.speaker) await call('select_source', { source: options.speaker });
      await call('play_media', { media_content_type: picks[body.pick].type || 'playlist', media_content_id: picks[body.pick].id });
    } else throw Object.assign(new Error('unknown music action'), { status: 400 });
    return { ok: true };
  }

  return { transform, actions: { reveal: async (body) => privacy.reveal(body.id), music } };
}
