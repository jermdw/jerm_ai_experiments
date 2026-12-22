# Family dashboard server

Live data for Wes Bos's [photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard) on a wall frame: Google Calendar, Open-Meteo weather, Home Assistant (presence, lights, locks, garage, thermostat, speaker, cameras, scenes, chores and shopping to-do lists) and a photos folder.

Setup, frame takeover and the full `config.json` reference are in the guide: [Family Dashboard on a Photo Frame](../../guides/family-dashboard-photo-frame.md).

## Layout

| Path | What it is |
| --- | --- |
| `Dockerfile` | Builds the upstream dashboard at a pinned commit with `web/` applied, then the API image |
| `docker-compose.yml` | Runs it on port 8095 with `config.json`, `.env` and `data/` |
| `config.example.json` | Starting point for `config.json` (not committed) |
| `server/` | Node 22 API and static file server. Dependencies: `node-ical`, `sharp`, `exif-reader` |
| `web/live.js` | Loads `/api/data` into `window.DATA` before the upstream screens are built (top-level `await`) |
| `web/live-hooks.js` | Sends changes made on the frame to the API, refreshes every minute, serves images from the API |
| `web/screen-shell.js` | Applies each screen's sections, start view and idle times; `App.addView` |
| `web/screens/<id>.js`, `<id>.css` | A screen's own sections and styles (optional, picked up automatically) |
| `server/screens/<id>.js` | A screen's own server code (optional, picked up automatically) |
| `examples/` | Config to copy for each screen. The salon one is explained in [Salon Dashboard](../../guides/salon-dashboard.md); `kitchen.json` is the Skylight kitchen screen |
| `web/prepare-upstream.sh` | Small, checked edits to upstream: demo people, Fahrenheit, no demo clock, no-garage safety, real lock state on the night screen, a Chrome 95 build for the Skylight's older WebView |
| `test/` | A fake Home Assistant, calendar feed and Open-Meteo, plus a Playwright end-to-end test |

## How the data flows

The API builds the same object that upstream's `dashboard/js/data.js` creates as mock data, so the upstream screens run unchanged. The browser never sees the Home Assistant token or a calendar address.

The upstream screens change `window.DATA` in place when you tap (for example `device.on = true`, or `DATA.groceries.push(item)`). Rather than edit every screen, `live-hooks.js` compares a snapshot of the editable fields every 700 ms and posts what changed:

| On the frame | API call | Home Assistant |
| --- | --- | --- |
| Light, switch, lock, garage, blind tile | `POST /api/device` | `light.turn_on` / `turn_off`, `lock.lock` / `unlock`, `cover.*` |
| Thermostat | `POST /api/climate` | `climate.set_hvac_mode`, `climate.set_temperature` |
| Play/pause | `POST /api/media` | `media_player.media_play` / `media_pause` |
| Scene button (caught on tap) | `POST /api/scene` | `scene.turn_on`, `script.turn_on` or `automation.trigger` |
| Chore ticked | `POST /api/chore` (+ `/api/stars`) | `todo.update_item` |
| Shopping add / check / quantity / clear | `POST /api/grocery` | `todo.add_item` / `update_item` / `remove_item` |
| New calendar event | `POST /api/event` | `calendar.create_event` (only with `addEventsTo`) |

A refresh waits until nobody has touched the screen for 8 seconds and no sheet is open, so it never yanks a list out from under a finger.

## Several screens from one server

One container serves every wall screen. The top level of `config.json` is the **default** screen at `/`. Each entry under `"screens"` is another one at `/s/<id>/`. A domain whose first part is the screen's id opens it too: `salon.lab.seavy.dev` goes to `/s/salon/`, as long as the proxy passes the original `Host` header (Nginx Proxy Manager does). The plan for the three screens in the house is in [Three Dashboards](../../guides/three-dashboards-plan.md).

```json
"screens": {
  "salon": {
    "title": "Salon",
    "views": ["home", "calendar", "control"],
    "start": "home",
    "idle": { "home": 60, "ambient": 0 },
    "people": [{ "id": "partner", "calendars": ["https://…work calendar…/basic.ics"] }],
    "familyCalendars": [],
    "rooms": [{ "name": "Salon", "devices": ["light.salon"] }],
    "climate": "climate.salon",
    "chores": null,
    "shopping": null,
    "options": { "anything": "this screen's own code needs" }
  }
}
```

- **Inheritance:** a screen starts from the top level and replaces, whole, each section it names. `null` or `[]` switches a section off. **Anything you leave out is inherited**, including locks, cameras and calendars, so name every section you don't want on that screen.
- **`people`:** ids from the top-level list, or objects. An object with a known id changes only the fields it names (above, her calendars; her name and colour carry over). Calendars set inside a screen are never sent to any other screen.
- **`views`:** the sidebar sections, in order. Built in: `home`, `calendar`, `tasks`, `shopping`, `photos`, `control`, `agents`. A screen's own sections go in the same list.
- **`start`:** where it opens and returns to when idle. The first of `views` if left out.
- **`idle`:** seconds until it returns to the start view (`home`, 60) and until the photo or night screen (`ambient`, 120). `0` means never.
- **`options`:** passed as is to `server/screens/<id>.js`. Nothing in it reaches the browser unless that code sends it.
- `title`, `views`, `start`, `idle` and `options` are not inherited. They work at the top level too, for the default screen.
- `homeAssistant` and the star counts are shared by the whole house. There is no sign-in, so anyone on the LAN can open any screen's address.

### Giving a screen its own code

Both files are optional and named after the screen's id. Nothing else needs editing. `test/screens/` has a small working example.

**`server/screens/<id>.js`** changes the data before it is sent and adds endpoints under `/s/<id>/api/screen/`. Helper modules can sit in `server/`.

```js
export default function ({ cfg, ha, options }) {
  return {
    async transform(data) { data.extra = { next: '…' }; return data; }, // runs on every GET api/data
    reads:   { scores: async (query) => ({ … }) },                       // GET  api/screen/scores
    actions: { volume: async (body) => { … } },                          // POST api/screen/volume
  };
}
```

`data.extra` arrives in the browser as `DATA.extra`. If `transform` throws, the request fails and the screen keeps its last data, so a transform that removes private details can't be skipped. Catch errors from optional extras (a scores site being down) inside it, and keep slow fetches in a cache.

**`web/screens/<id>.js`** adds sections. **`web/screens/<id>.css`** styles them. All screens share one bundle, so check the id first and scope the CSS:

```js
if (LIVE.screen === 'salon') {
  App.addView('salon', { label: 'Today', icon: 'sun', view: { minutely: true, show(el, opts) { el.innerHTML = '…'; } } });
}
```

```css
.stage[data-screen="salon"] .my-card { … }
```

`App.addView` creates the sidebar button and the page. List the name in `views` to show it. Icons are the names in upstream's `js/icons.js`. `LIVE.post('screen/volume', body)` and `LIVE.get('screen/scores')` reach this screen's endpoints, `LIVE.refreshSoon(ms)` reloads the data, and `LIVE.failed('the music')` is a ready-made error toast for `.catch`. In server data, write image addresses as `/api/…` and pass them through `App.img`, which adds the screen's prefix.

## Testing

```bash
cd projects/family-dashboard
(cd server && npm ci)
node test/mock-services.mjs &          # fake HA + iCal + Open-Meteo on :8123

# Build the dashboard once (the Dockerfile does the same)
git clone https://github.com/wesbos/photo-frame-dashboard /tmp/pfd && git -C /tmp/pfd checkout 346b712b8f3c42e7407baae3c620116ebae9c85e
sh web/prepare-upstream.sh /tmp/pfd/dashboard "$PWD/test/screens/web" && (cd /tmp/pfd/dashboard && npm ci && npx vite build)

cd server && TZ=America/New_York CONFIG_PATH=../test/config.test.json HA_TOKEN=test-token \
  SCREENS_DIR=$PWD/../test/screens/server \
  PUBLIC_DIR=/tmp/pfd/dashboard/dist DATA_DIR=/tmp/fd-data CACHE_DIR=/tmp/fd-data/cache \
  OPEN_METEO_URL=http://127.0.0.1:8123/v1/forecast ESPN_URL=http://127.0.0.1:8123/espn PORT=8095 node server.js &
cd .. && node test/e2e.cjs http://localhost:8095 /tmp/shots   # needs Playwright
node test/screens.cjs http://localhost:8095 /tmp/shots         # a second screen, and that nothing leaks between them
node --test test/salon-privacy.test.mjs                         # what the salon screen may say about a client
PUBLIC_DIR=/tmp/pfd/dashboard/dist node test/salon.cjs /tmp/shots  # the salon screen; starts its own servers
```

`test/config.test.json` points `photos.dir` at `/tmp/fd-photos`; change it or create a few JPEGs there. The e2e test taps a light, the thermostat, a scene, play/pause, a chore, and adds and checks off shopping items, then checks each call reached the fake Home Assistant.

## The office screen

`/s/office/` is Jeremy's desk screen. Copy the `office` entry from [`examples/office.json`](examples/office.json) into `"screens"` in `config.json`. Its own settings are under `options`; leave a part out to switch it off.

- **Desk:** the Pomodoro, six games that matter now, the calendar, and one line of homelab health. **Scores** and **Homelab** have the detail.
- **`sports.leagues`:** ESPN league paths, as in [Matchday](https://github.com/jermdw/matchday#league-paths) (`football/nfl`, `soccer/eng.1`, `baseball/mlb`). A league with no games in the window is only named at the foot of Scores, so MLB can stay in the list all winter. College leagues show ranked teams plus every bowl and playoff game; use `{ "path": "football/college-football", "show": "all" }` for every game, or `"favorites"`.
- **`sports.favorites`:** teams to put first, as `"football/nfl:ATL"`. A soccer club counts in every competition.
- **`homelab`:** the LAN addresses of Gatus and Scrutiny from the [monitoring guide](../../guides/homelab-monitoring.md). Both are only read.
- **`pomodoro`:** the frame has no timer of its own. It mirrors the Home Assistant entities of the [TC002 Pomodoro](../../guides/tc002-pomodoro-timer.md) and presses its buttons, so the clock, the Mac and the frame agree. `device` is the prefix of those entities; `minutes` is only used to draw the progress.
- **Idle:** it stays on the desk by day. At night it dims to the clock after `idle.ambient` seconds, unless a session is running. `0` turns that off.

Scores come from ESPN's undocumented public feeds, which can change without notice. The team logos load from ESPN's image server straight to the frame.

Tests, with the servers above running: `node test/office.cjs http://localhost:8095 /tmp/shots`. The data parsing has its own, which need no servers: `node --test test/office.test.mjs`.

## Updating upstream

Change `UPSTREAM_REF` in the `Dockerfile`. If upstream moved a line that `prepare-upstream.sh` edits, the build stops and names the file and the text it expected. Fix the edit there, then run the e2e test before deploying.
