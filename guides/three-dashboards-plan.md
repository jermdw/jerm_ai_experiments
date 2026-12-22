# Three Dashboards: Salon, Office and Kitchen

The plan for three wall screens, each showing what its room needs, all run by one [family dashboard server](https://github.com/jermdw/jerm_ai_experiments/tree/main/projects/family-dashboard). Written December 22, 2026.

| | Salon | Home office | Kitchen |
| --- | --- | --- | --- |
| **For** | The home salon | Jeremy | The whole family |
| **Screen** | The Pastigio FRAME156 already converted ([guide](family-dashboard-photo-frame.md)) | A second frame, **not bought yet** | The Skylight Calendar, **not unlocked yet** |
| **Address** | `family.lab.seavy.dev/s/salon/` | `family.lab.seavy.dev/s/office/` | `family.lab.seavy.dev/s/kitchen/` |
| **Shows** | Work calendar and today's schedule, A/C, lights, music | Sports scores, Pomodoro timer, homelab health, own calendar | Home controls, family calendars, to-do lists |
| **When idle** | To be decided. No client names. | Stays on the dashboard | Family photos |
| **Starts from** | New layout | New layout | Today's family dashboard, adjusted |

## How it fits together

```text
 Salon frame ─── /s/salon/ ───┐
 Office frame ── /s/office/ ──┤   NPM            family-dashboard container
 Skylight ────── /s/kitchen/ ─┼─► family.lab ──► (Docker LXC, port 8095) ──► Home Assistant
 Any browser ─── / ───────────┘   .seavy.dev      one config.json             Google Calendar
                                                                              weather, NAS photos
```

- **One server.** There is one container to update and back up, one Home Assistant token, and no new DNS or proxy entries.
- **One config file.** The top of `config.json` is the family dashboard at `/`. Each screen is an entry under `"screens"` that says only what differs. The reference is in the [project README](https://github.com/jermdw/jerm_ai_experiments/blob/main/projects/family-dashboard/README.md).
- **Separate data.** Each screen is sent only its own calendars and can control only its own devices. The salon's work calendar is set inside the salon's entry, so it never reaches the kitchen or the office.
- **No sign-in.** Anyone on the home network can open any of the addresses. That is why client names are removed on the server, and why none of this goes on the internet.

## Order of work

1. **Shared groundwork.** Several screens from one server, with `/` unchanged. Built.
2. **Salon.** Build its layout, test it in a browser at `/s/salon/`, then switch the frame over and move it.
3. **Kitchen.** Identify the Skylight's model and firmware, unlock it, and point it at `/s/kitchen/`. The layout can be built and tried in a browser before that.
4. **Office.** Build and try the layout in a browser now. Buy the frame when it looks right.

The current frame stays on `/` until the salon layout is ready. The family dashboard then has no wall screen until the Skylight is unlocked, but `/` keeps working in any browser. If that gap matters, leave the frame where it is until the Skylight is done.

## Switching a frame to its screen

The kiosk app saves whatever address it is given, so moving a frame from one dashboard to another is one command over USB:

```bash
adb shell am start -n com.wesbos.homehq/.MainActivity --es url https://family.lab.seavy.dev/s/salon/
```

Running it again with `https://family.lab.seavy.dev/` puts the frame back.

## Still to settle

**Salon**

- The salon's A/C, lights and speaker need to be in Home Assistant. Which devices they are hasn't been recorded yet.
- The work calendar: which app it lives in, and whether it can give a private iCal address. The server can only read calendars that way today.

**Home office**

- Which frame to buy. Another FRAME156 is the safest choice, because the conversion is already worked out. Check on arrival that its firmware is one the [guide](family-dashboard-photo-frame.md) lists as WebView 106.
- Which teams and leagues to follow, and which homelab checks matter.

**Kitchen**

- The Skylight's model label, its **Settings > About** versions, and whether `adb devices` sees it. These decide whether it can be unlocked. If it can't, a third frame would do the same job.
- Chores stay off until Home Assistant has a Local To-do list for each person who has chores.
