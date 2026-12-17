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
| `web/prepare-upstream.sh` | Small, checked edits to upstream: demo people, Fahrenheit, no demo clock, no-garage safety |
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

## Testing

```bash
cd projects/family-dashboard
(cd server && npm ci)
node test/mock-services.mjs &          # fake HA + iCal + Open-Meteo on :8123

# Build the dashboard once (the Dockerfile does the same)
git clone https://github.com/wesbos/photo-frame-dashboard /tmp/pfd && git -C /tmp/pfd checkout 346b712b8f3c42e7407baae3c620116ebae9c85e
sh web/prepare-upstream.sh /tmp/pfd/dashboard && (cd /tmp/pfd/dashboard && npm ci && npx vite build)

cd server && TZ=America/New_York CONFIG_PATH=../test/config.test.json HA_TOKEN=test-token \
  PUBLIC_DIR=/tmp/pfd/dashboard/dist DATA_DIR=/tmp/fd-data CACHE_DIR=/tmp/fd-data/cache \
  OPEN_METEO_URL=http://127.0.0.1:8123/v1/forecast PORT=8095 node server.js &
cd .. && node test/e2e.cjs http://localhost:8095 /tmp/shots   # needs Playwright
```

`test/config.test.json` points `photos.dir` at `/tmp/fd-photos`; change it or create a few JPEGs there. The e2e test taps a light, the thermostat, a scene, play/pause, a chore, and adds and checks off shopping items, then checks each call reached the fake Home Assistant.

## Updating upstream

Change `UPSTREAM_REF` in the `Dockerfile`. If upstream moved a line that `prepare-upstream.sh` edits, the build stops and names the file and the text it expected. Fix the edit there, then run the e2e test before deploying.
