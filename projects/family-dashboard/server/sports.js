// Scores and fixtures from ESPN's public scoreboard feeds, the same unofficial source Matchday uses
// on the TC002 clock. No key needed, but it can change or stop without notice.
import { cached, getJSON } from './cached.js';

const API = process.env.ESPN_URL || 'https://site.api.espn.com/apis/site/v2/sports';
const LOGO = /\/i\/teamlogos\/[a-z0-9/_-]+\.png$/i;
const MIN = 60 * 1000;

const NAMES = {
  'soccer/uefa.champions': 'Champions League', 'soccer/uefa.europa': 'Europa League', 'soccer/uefa.europa.conf': 'Conference League',
  'soccer/eng.1': 'Premier League', 'soccer/esp.1': 'La Liga', 'soccer/ger.1': 'Bundesliga', 'soccer/ita.1': 'Serie A',
  'soccer/fra.1': 'Ligue 1', 'soccer/usa.1': 'MLS', 'football/nfl': 'NFL', 'football/college-football': 'College football',
  'basketball/nba': 'NBA', 'basketball/mens-college-basketball': 'College basketball', 'baseball/mlb': 'MLB', 'hockey/nhl': 'NHL',
};

export function sportsConfig(raw = {}) {
  const leagues = (raw.leagues || []).map((l) => {
    const spec = typeof l === 'string' ? { path: l } : l;
    if (!/^[a-z-]+\/[a-z0-9.-]+$/.test(spec.path || '')) throw new Error(`sports: "${spec.path}" isn't an ESPN league path such as football/nfl`);
    // "all" games, only games with a "ranked" team (plus every bowl and playoff game), or only the "favorites"
    const show = spec.show || (/college/.test(spec.path) ? 'ranked' : 'all');
    if (!['all', 'ranked', 'favorites'].includes(show)) throw new Error(`sports: show must be all, ranked or favorites, not "${show}"`);
    return { path: spec.path, name: spec.name || NAMES[spec.path] || spec.path.split('/')[1], show };
  });
  const favorites = (raw.favorites || []).map((f) => {
    const m = /^([a-z-]+\/[a-z0-9.-]+):(.+)$/.exec(f);
    if (!m) throw new Error(`sports: favorite "${f}" should look like football/nfl:ATL`);
    return { league: m[1], abbr: m[2].toUpperCase() };
  });
  return { leagues, favorites, daysBack: raw.daysBack ?? 1, daysAhead: raw.daysAhead ?? 7 };
}

function team(c, league, favorites) {
  const t = c.team || {};
  const abbr = (t.abbreviation || '').toUpperCase();
  const rank = c.curatedRank && c.curatedRank.current;
  return {
    abbr,
    name: t.shortDisplayName || t.displayName || abbr,
    logo: (LOGO.exec(t.logo || '') || [''])[0], // path only; the browser asks ESPN for a small copy
    score: c.score == null || c.score === '' ? null : +c.score,
    record: (c.records && c.records[0] && c.records[0].summary) || '',
    rank: rank && rank <= 25 ? rank : null,
    winner: !!c.winner,
    // A club is the same club in every competition of its sport (Champions League and domestic).
    fav: favorites.some((f) => f.abbr === abbr && f.league.split('/')[0] === league.split('/')[0]
      && (f.league.split('/')[0] === 'soccer' || f.league === league)),
  };
}

export function parseScoreboard(json, league, favorites) {
  return (json.events || []).flatMap((e) => {
    const c = e.competitions && e.competitions[0];
    if (!c || (c.competitors || []).length !== 2) return [];
    const st = (c.status || e.status || {});
    const type = st.type || {};
    const teams = c.competitors.map((x) => ({ ...team(x, league.path, favorites), home: x.homeAway === 'home' }));
    // Soccer lists the home side first, US sports the away side.
    const homeFirst = league.path.startsWith('soccer/');
    teams.sort((a, b) => (homeFirst ? b.home - a.home : a.home - b.home));
    const off = /POSTPONED|CANCELED|SUSPENDED|ABANDONED/.test(type.name || '');
    const game = {
      id: String(e.id),
      league: league.path,
      start: new Date(e.date).toISOString(),
      timeTbd: c.timeValid === false,
      state: type.state || 'pre', // pre, in, post
      off,
      detail: off ? type.description : type.state === 'pre' ? '' : type.shortDetail || type.detail || '',
      tv: [...new Set((c.broadcasts || []).flatMap((b) => b.names || []))].slice(0, 2).join(', '),
      fav: teams.some((t) => t.fav),
      teams,
    };
    if (game.state === 'pre' || off) for (const t of game.teams) t.score = null;
    const keep = game.fav || league.show === 'all' || (league.show === 'ranked' && (teams.some((t) => t.rank) || (e.season && e.season.type === 3)));
    return keep ? [game] : [];
  });
}

const ORDER = { in: 0, pre: 1, post: 2 };
// Favorites first, then live, upcoming (soonest first), finished (latest first).
export function byInterest(a, b) {
  return b.fav - a.fav || ORDER[a.state] - ORDER[b.state]
    || (a.state === 'post' ? Date.parse(b.start) - Date.parse(a.start) : Date.parse(a.start) - Date.parse(b.start));
}

// Live games every 30 s, a game about to start every minute, otherwise every 10 minutes.
export function refreshIn(games, now = Date.now()) {
  if (games.some((g) => g.state === 'in')) return MIN / 2;
  const next = Math.min(...games.filter((g) => g.state === 'pre' && !g.off).map((g) => Date.parse(g.start)));
  if (next - now < 2 * MIN) return MIN;
  return Math.min(10 * MIN, next - now - MIN);
}

function ymd(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d;
}

export function createSports(raw) {
  const cfg = sportsConfig(raw);
  const boards = cfg.leagues.map((league) => ({ league, games: cached(`espn ${league.path}`, () => readLeague(league), refreshIn) }));

  // ESPN refuses date ranges, so each day is its own small request. Yesterday and today are read on
  // every refresh; the days ahead only once an hour.
  const days = new Map(); // "league|yyyymmdd" -> { at, games }
  async function readLeague(league) {
    const wanted = [];
    let failure = null;
    for (let n = -cfg.daysBack; n <= cfg.daysAhead; n++) {
      const day = ymd(addDays(n));
      const key = league.path + '|' + day;
      wanted.push(key);
      const have = days.get(key);
      // Yesterday stays "current" while a late game is still being played.
      const settled = n < 0 && have && have.games.every((g) => g.state === 'post' || g.off);
      const maxAge = n > 0 || settled ? 60 * MIN : 0;
      if (have && Date.now() - have.at < maxAge) continue;
      const q = new URLSearchParams({ dates: day, limit: '200' });
      if (league.path === 'football/college-football') q.set('groups', '80'); // all FBS, not just the top 25
      try {
        const json = await getJSON(`${API}/${league.path}/scoreboard?${q}`);
        days.set(key, { at: Date.now(), games: parseScoreboard(json, league, cfg.favorites) });
      } catch (e) {
        failure = e;
        if (n === 0) break; // today is the one that matters; retry the lot shortly
      }
    }
    for (const key of days.keys()) if (key.startsWith(league.path + '|') && !wanted.includes(key)) days.delete(key);
    if (failure) throw failure;
    const seen = new Map();
    for (const key of wanted) for (const g of days.get(key).games) seen.set(g.id, g);
    return [...seen.values()];
  }

  async function sports() {
    const got = await Promise.all(boards.map(async (b) => ({ league: b.league, ...(await b.games.get()) })));
    return {
      configured: boards.length > 0,
      leagues: got.map(({ league, value, at }) => ({ path: league.path, name: league.name, at, games: (value || []).slice().sort(byInterest) })),
    };
  }

  return sports;
}
