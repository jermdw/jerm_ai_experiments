# Salon Dashboard

One wall screen for the home salon: the day's appointments, time left with the current client, and the room's A/C, lights and Spotify. It is one of the screens in [Three Dashboards](three-dashboards-plan.md) and runs on the same server as the [family dashboard](family-dashboard-photo-frame.md).

## What it shows

- **The day**, with every appointment drawn at its true length. Overlapping appointments sit side by side. The arrows show other days, and it returns to today after a minute.
- **Time left** with the current client, or until the next one.
- **Music:** play, skip, volume and up to a few playlist buttons.
- **Air and lights**, for the devices listed under this screen only.

If the calendar, Home Assistant or a device can't be reached, the screen says so. It never shows that as a free day.

## Client privacy

Clients can see this screen, so appointments show as **Booked** with their times. A tap shows the first name and service for 20 seconds. Last names, phone numbers, notes and locations never leave the server.

The server only recognises what it is sure of, so write calendar titles like this:

| Calendar title | On screen | After a tap |
| --- | --- | --- |
| `Dana Smith - Cut & color` | Booked | Dana, cut and color |
| `Haircut for Dana Smith` | Booked | Dana, haircut |
| `Dana Smith` | Booked | Nothing more, because no service was found |
| `Lunch`, `Break`, `Closed`, `Day off` | As written | |

Anyone on the home network can open the address and tap too. Guest Wi-Fi for clients should be a separate network.

## 1. Create the calendar

In the Google account that will own the bookings, on a computer:

1. Open [Google Calendar](https://calendar.google.com). Next to **Other calendars**, choose **+**, then **Create new calendar**. Name it `Salon`.
2. Open that calendar's **Settings**, go to **Integrate calendar**, and copy the **Secret address in iCal format**.

Treat that address like a password: anyone who has it can read every booking. It goes only in `config.json` on the server, never in this repo. Don't make the calendar public.

## 2. Add the screen

Copy the `"screens"` section of [`examples/salon.json`](https://github.com/jermdw/jerm_ai_experiments/blob/main/projects/family-dashboard/examples/salon.json) into `config.json`, and replace each `REPLACE`:

- **`people`**: her `id` from the top-level `people`, with the secret address in `calendars`. Set here, it never reaches the family screens.
- **`rooms`, `climate`, `media`**: entity ids from Home Assistant under **Settings > Devices & services > Entities**. Keep all three in place. A section you delete is copied from the family dashboard, so the salon would control the house.
- **`photos`**: leave it as `null`, so family photos never show to clients.

| In `options` | What it does |
| --- | --- |
| `privacy` | `reveal` (tap to show, the default), `service` (never a name), `name-service` (always shown), or `full` (everything) |
| `open`, `close` | The hours the day view always covers, such as `9` and `18` |
| `speaker` | The Spotify Connect name of the salon's speaker, so a playlist button plays there. `null` until it is installed |
| `playlists` | Buttons: `{ "name": "Salon mix", "id": "spotify:playlist:…" }`. Three fit well |
| `placeholders` | Names of lights that aren't in Home Assistant yet, such as `["Ceiling lights"]`. They show as "Not set up yet" and can't be tapped. When one is ready, add its entity to `rooms` and remove its name here |
| `services`, `notClients` | Replace the built-in lists of service words, and of titles shown as written |

Rebuild and restart with `docker compose up -d --build`, then check the screen at `/s/salon/` in a browser before you change the frame. [Three Dashboards](three-dashboards-plan.md) has the command that switches the frame over.

## 3. Music, once the speakers are in

The amplifier needs to appear in Spotify as a speaker (Spotify Connect), either built in or through a streamer plugged into it. Put the name Spotify shows in `speaker`.

One Spotify account plays in one place at a time. If the salon and the house share an account, starting music in one stops the other. Spotify's standard plans are also for personal use only, not for playing in a business.
