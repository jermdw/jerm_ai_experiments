# Family Dashboard on a Photo Frame (Pastigio FRAME156 + photo-frame-dashboard)

Turn the **Pastigio 15.6" Frameo frame** ([Amazon B0CQN2PKQR](https://www.amazon.com/dp/B0CQN2PKQR)) into a wall or counter family dashboard, using Wes Bos's [photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard) project and the homelab from the other guides.

The upstream repo is a big collection of notes on taking over cheap Android frames. This guide pulls out only the path that applies to the FRAME156, and fits the hosting into the existing Proxmox, Docker LXC, AdGuard and Nginx Proxy Manager setup.

> **Source of truth.** Everything frame-specific here comes from the upstream device record, [`docs/pastigio-frame156.md`](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pastigio-frame156.md), which logs eight FRAME156 units (as of the upstream commit `346b712`, Nov 16 2026). Units vary, so if your frame behaves differently from a step below, stop and check that page and the upstream [issues](https://github.com/wesbos/photo-frame-dashboard/issues) before improvising.

---

## What you end up with

```text
 Pastigio FRAME156 (Android 8.1, Wi-Fi)
   └─ Home HQ kiosk app (full-screen WebView, set as the Home app)
        └─ https://family.lab.seavy.dev
             ├─ AdGuard: *.lab.seavy.dev → Nginx Proxy Manager
             └─ NPM (wildcard Let's Encrypt cert) → Docker LXC 192.168.87.206:8095
                  └─ family-dashboard container (projects/family-dashboard)
                       ├─ the upstream dashboard, plus a live-data layer
                       └─ a small API that holds the secrets and reads:
                            ├─ Google Calendar (each person's secret iCal address)
                            ├─ Open-Meteo weather for Senoia (no key)
                            ├─ Home Assistant: presence, lights, locks, garage, thermostat,
                            │   speaker, cameras, scenes, chore and shopping to-do lists
                            └─ a photos folder (optional, e.g. from the NAS)
```

- The frame boots straight into the dashboard. Frameo and the vendor's OTA updater are disabled (not deleted).
- Taps on the frame go back to Home Assistant: lights, locks, the garage, the thermostat, scenes, ticking off chores and the shopping list.
- The frame only ever talks to `family.lab.seavy.dev`. The Home Assistant token and the calendar addresses stay in the container, which matters on a frame where any app can get root.
- Changing what the dashboard shows means editing `config.json` and restarting the container. The Android app never needs a rebuild.

## Hardware facts that matter

| Item | FRAME156 |
| --- | --- |
| SoC / OS | Rockchip RK3326, Android 8.1 (API 27), 32-bit userspace |
| Screen | 1920×1080, touch |
| Browser engine | Android System WebView **106** on firmware `v2026010414` and `v2026051219`; **WebView 61** on the older `v2025052119` (Android model `M15R4`) |
| ADB | Built into Frameo: **Settings → About → Beta program → ADB Access** |
| Root | Ships with `su` that gives root **with no prompt**. Any app on the frame can take root. |
| Network | Onboard Wi-Fi works |

---

## Part 1: What you need

- The frame, on its own power supply.
- A **USB-A to USB-C data cable** (some frames in this family get no data over USB-C to USB-C). If your MacBook only has USB-C, use a USB-C to USB-A adapter on the Mac side.
- On the MacBook ([Homebrew](https://brew.sh)):

  ```bash
  brew install --cask android-platform-tools      # adb
  brew install --cask android-commandlinetools    # sdkmanager, for building the kiosk APK
  brew install openjdk@17                         # the kiosk build needs JDK 17
  sdkmanager --sdk_root=/opt/homebrew/share/android-commandlinetools \
    "build-tools;34.0.0" "platforms;android-34"
  ```

- A clone of the upstream repo on the Mac:

  ```bash
  git clone https://github.com/wesbos/photo-frame-dashboard.git ~/src/photo-frame-dashboard
  ```

---

## Part 2: Set up the frame and check its firmware

1. Power it on, join Wi-Fi, and finish Frameo's onboarding so you can reach its settings.
2. In the Google Wifi / router app, give the frame a **DHCP reservation** (pick a free `192.168.87.x`) so the address never moves. Do **not** port-forward anything to it.
3. Open **Frameo → Settings → About** and note the **firmware** string (also shown in Android as the build number).

| Firmware | What to do |
| --- | --- |
| `v2026010414` or `v2026051219` (About may say `DPF Frame 156`) | WebView 106. Carry on. |
| `v2025052119`, or Android model `M15R4` | **WebView 61 is too old for the dashboard** (it was built for WebView 106). Upstream owners replaced the WebView, which is a `/system` or `/vendor` write. Stop here and read the [M15R4 section](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pastigio-frame156.md#model-m15r4-firmware-v2025052119-sixth-to-eighth-units) first. |
| Anything else | Not recorded upstream. Do Parts 3 and 4 (read-only plus backup), then compare against the device index before writing anything. |

> **Before the frame spends much time online:** the vendor OTA app (`com.muxintu.app.mxota`) has internet access and can push updates. Part 6 disables it. Try to get through Parts 3 to 6 in one sitting.

---

## Part 3: Turn on ADB

1. In Frameo settings, turn **off** "Enable transfer from computer". With it on, the frame shows up over USB as a photo-transfer device, not ADB.
2. **Settings → About → Beta program → ADB Access → on.**
3. Plug the cable into the Mac and run:

   ```bash
   adb devices
   ```

4. If it says `unauthorized`, units have needed one of these (try in order):
   - Accept Frameo's own ADB warning on the screen (it links to `frameo.com/adb_faq`).
   - With the cable plugged in, toggle **ADB Access** off and on again, then accept the warning.
   - `adb kill-server && adb devices`, and accept any "Allow USB debugging" prompt on the Mac or frame.
5. When it says `device`, confirm root and record what you have:

   ```bash
   adb shell su -c id                      # expect uid=0(root)
   adb shell getprop ro.build.display.id   # firmware string
   adb shell getprop ro.product.model
   adb shell dumpsys webviewupdate | grep -i 'version'
   ```

   If `su -c id` does not print `uid=0(root)`, stop: this guide assumes the shipped `su`.

> After `adb reboot`, several units did not come back over USB until the cable was unplugged and replugged **at the frame end**. That is normal for this frame.

---

## Part 4: Back up before changing anything

The upstream rule is "no writes before a verified backup". Everything in this guide is reversible from ADB, but a backup is what saves you if Frameo or an OTA does something unexpected.

This captures everything on the eMMC before `userdata` (bootloader, kernel, boot, recovery, system, vendor, about 2.9 GB raw). It reads only.

1. Check the layout matches the recorded units. Both must match exactly; if not, stop.

   ```bash
   adb shell su -c 'cat /sys/block/mmcblk2/mmcblk2p16/start'   # expect 5612544
   adb shell su -c 'cat /sys/block/mmcblk2/mmcblk2p16/uevent' | grep PARTNAME   # expect PARTNAME=userdata
   ```

2. Hash the range on the frame (if `sha256sum` is missing, use `md5sum` here and below):

   ```bash
   adb shell "su -c 'dd if=/dev/block/mmcblk2 bs=4096 count=701568 2>/dev/null | sha256sum'"
   ```

3. Copy it to the Mac. It goes through `base64` because `adb exec-out` with `su` turns every LF byte into CR LF, which silently corrupts a raw `dd` stream (the first upstream backup failed exactly this way).

   ```bash
   mkdir -p ~/frame-backups && cd ~/frame-backups
   adb exec-out "su -c 'dd if=/dev/block/mmcblk2 bs=4096 count=701568 2>/dev/null | base64'" \
     | tr -d '\r' | base64 -D | gzip > frame156-pre-userdata.img.gz
   ```

4. Verify it:

   ```bash
   gunzip -c frame156-pre-userdata.img.gz | wc -c          # expect 2873622528
   gunzip -c frame156-pre-userdata.img.gz | shasum -a 256  # must equal step 2
   ```

5. Copy the `.gz` somewhere safe (the NAS backup share is fine). **Never share it**: it holds per-unit IDs, the Frameo licence and your Wi-Fi details.

Restoring it would need Rockchip loader mode and `rkdeveloptool`, which nobody upstream has tested on this frame. Treat it as insurance, not a tested restore path.

---

## Part 5: Run the family dashboard server

The server lives in this repo at [`projects/family-dashboard/`](https://github.com/jermdw/jerm_ai_experiments/tree/main/projects/family-dashboard). It builds Wes Bos's dashboard from a pinned upstream commit, adds the live-data layer, and serves both from one container. Do this on the **Docker LXC (CT 101, 192.168.87.206)**. Port `8095` is used below; check it is free with `docker ps` and pick another if not.

### 5a. Get the code and make the config

```bash
cd /opt
git clone https://github.com/jermdw/jerm_ai_experiments.git
cp -r jerm_ai_experiments/projects/family-dashboard /opt/family-dashboard
cd /opt/family-dashboard
cp config.example.json config.json
cp .env.example .env
mkdir -p data && chown 1000:1000 data      # the container runs as uid 1000
```

Fill in `config.json` using Part 8, and put a Home Assistant token in `.env`:

- In Home Assistant: your profile → **Security** → **Long-lived access tokens** → **Create token**, named "Family dashboard". Paste it after `HA_TOKEN=`.
- Set `homeAssistant.url` in `config.json` to Home Assistant's LAN address (for example `http://192.168.87.x:8123`).

### 5b. Build and start it

```bash
docker compose up -d --build
docker compose logs -f        # expect: family dashboard on :8080 · Home Assistant http://… · N people
curl -s localhost:8095/healthz
```

The first build downloads the upstream dashboard and takes a few minutes. If it stops with `prepare-upstream: not found in …`, the pinned upstream commit doesn't match the edits; that only happens if you changed `UPSTREAM_REF` in the `Dockerfile`.

Open `http://192.168.87.206:8095` on the Mac. You should see your own family, calendar and weather. If you see Wes's demo family and a red "Can't reach the home server" message, the page loaded but `/api/data` failed: check `docker compose logs`.

### 5c. Put it behind NPM

In **Nginx Proxy Manager**, add a proxy host:

- Domain: `family.lab.seavy.dev`
- Forward to `http` / `192.168.87.206` / `8095`
- SSL: the existing `*.lab.seavy.dev` wildcard certificate, Force SSL on.

AdGuard's `*.lab.seavy.dev` rewrite already points the name at NPM, so no DNS change is needed. Open `https://family.lab.seavy.dev` to check.

**Keep it off the internet.** The page can unlock the front door and open the garage, with no sign-in. Don't add it to anything that publishes NPM hosts outside the LAN; Tailscale users on the subnet route can reach it, which is fine.

### Updating

- **Config change** (new person, light, list): edit `config.json`, then `docker compose restart`. The frame picks it up within a minute.
- **New version of this project:** `git pull` in `/opt/jerm_ai_experiments`, copy the folder over again (your `config.json`, `.env` and `data/` are not in the repo, so they survive), then `docker compose up -d --build`.

> **HTTPS on the frame:** Android 8.1 trusts Let's Encrypt's ISRG Root X1, so the wildcard certificate should just work. If the kiosk shows a certificate error, one upstream owner fixed it by adding the root to the frame's user CA store; see [User CA store](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pastigio-frame156.md#user-ca-store-for-a-self-hosted-https-dashboard).

---

## Part 6: Install the kiosk and make it the Home screen

All from the Mac, in the upstream clone.

1. Build and install the **Home HQ** kiosk app:

   ```bash
   cd ~/src/photo-frame-dashboard/dashboard
   export JAVA_HOME="$(brew --prefix openjdk@17)"; export PATH="$JAVA_HOME/bin:$PATH"
   ANDROID_HOME=/opt/homebrew/share/android-commandlinetools bash kiosk/build.sh
   adb install -r kiosk/build/homehq.apk
   ```

   If `d8` crashes with a `NullPointerException`, install a newer build-tools and point `BUILD_TOOLS` at it (see the comment at the top of `kiosk/build.sh`).

2. Point it at your dashboard (saved, survives reboots):

   ```bash
   adb shell am start -S -n com.wesbos.homehq/.MainActivity --es url https://family.lab.seavy.dev/
   ```

3. Make it the Home app. Run these in this order: the `.Home` alias ships disabled, so `set-home-activity` fails until the first command enables it.

   ```bash
   adb shell am start -n com.wesbos.homehq/.MainActivity --ez home true
   adb shell cmd package set-home-activity com.wesbos.homehq/.Home
   ```

4. **Prove the way back** before closing anything off. On the frame itself, hold **two fingers still, a few cm apart, for 1.5 seconds**. The kiosk menu opens. Tap **Android settings** and check you can reach **Apps**. Upstream, a frame was locked out because this was skipped. Don't continue until it works by hand.

5. Disable the OTA updater and Frameo (their data stays, so this is fully undoable):

   ```bash
   adb shell pm disable-user --user 0 com.muxintu.app.mxota
   adb shell pm disable-user --user 0 net.frameo.frame
   ```

6. **Wait 30 seconds**, then confirm Android has saved all of it. Android writes these settings a few seconds late, and a reboot straight after these commands undid them on two upstream units.

   ```bash
   adb shell su -c 'grep -E "mxota|net.frameo.frame" /data/system/users/0/package-restrictions.xml' | grep -o 'enabled="[0-9]"'
   # expect enabled="3" for both
   ```

7. Keep the screen on and set the time zone:

   ```bash
   adb shell settings put global stay_on_while_plugged_in 7
   adb shell su -c 'setprop persist.sys.timezone America/New_York'
   ```

8. Reboot and check:

   ```bash
   adb reboot
   # replug the cable at the frame if adb doesn't see it after a minute
   adb shell date                                   # Eastern time
   adb shell pidof net.frameo.frame com.muxintu.app.mxota   # prints nothing
   ```

   The frame should come up in the dashboard. The Frameo logo still shows during boot: that is the vendor boot animation, cosmetic, and changing it needs a `/system` write.

---

## Part 7: Living with it, and locking it down

- **Kiosk menu:** two fingers held still for 1.5 s gives **Reload dashboard**, **Android settings**, **Wi-Fi settings** and **Open launcher**. If the gesture is unreliable, a one-tap Menu button can be turned on:
  `adb shell am start -n com.wesbos.homehq/.MainActivity --ez menu_button true`
- **Network ADB:** one upstream unit had ADB open on port 5555 over Wi-Fi without anyone enabling it. Check from the Mac:

  ```bash
  nc -z -w 2 <frame-ip> 5555 && echo "5555 OPEN" || echo "closed"
  ```

  If it is open, see what turned it on with `adb shell getprop | grep tcp.port`, then close it with `adb shell su -c 'setprop persist.adb.tcp.port 0'` followed by `adb usb` (adbd only listens on the network when the port is above 0). Reboot and run the `nc` check again. Anything on the LAN can reach an open ADB port, and with the shipped `su` that means root. USB ADB keeps working, which is your way back in.
- **Root with no prompt:** don't install anything untrusted on the frame.
- **Old Android:** 8.1 with a 2020 security patch. It only needs to reach `family.lab.seavy.dev`; keep it off any port forward.
- **Monitoring (optional):** add an ICMP check for the frame's reserved IP in Gatus (`status.lab.seavy.dev`) so you hear when it drops off Wi-Fi.

### Undo

| Change | Undo |
| --- | --- |
| Kiosk as Home | Android Settings → Apps → Default apps → Home app, pick another; then `adb shell am start -n com.wesbos.homehq/.MainActivity --ez home false` |
| Kiosk installed | `adb uninstall com.wesbos.homehq` |
| Frameo disabled | `adb shell pm enable net.frameo.frame` (photos and settings are untouched) |
| OTA app disabled | `adb shell pm enable com.muxintu.app.mxota` |
| Screen always on | `adb shell settings put global stay_on_while_plugged_in 0` |
| Homelab hosting | `docker compose down` in `/opt/family-dashboard`, delete the NPM proxy host, and revoke the "Family dashboard" token in Home Assistant |

---

## Part 8: Connecting your family's data

> The same server can run more screens, each with its own layout, calendars and devices. See [Three Dashboards](three-dashboards-plan.md).

Everything is set in `/opt/family-dashboard/config.json` ([example](https://github.com/jermdw/jerm_ai_experiments/blob/main/projects/family-dashboard/config.example.json)). Any section you leave out simply stays empty. Restart the container after editing.

### People and calendars

```json
"people": [
  { "id": "jeremy", "name": "Jeremy", "color": "#2D5BFF", "person": "person.jeremy",
    "calendars": ["https://calendar.google.com/calendar/ical/…/private-…/basic.ics"] },
  { "id": "kiddo", "name": "Kiddo", "color": "#00A36C", "kid": true, "calendars": [] }
],
"familyCalendars": ["https://calendar.google.com/calendar/ical/…/basic.ics"]
```

- Each person gets a colour and a lane on the Today, Calendar and Chores screens. `id` is lowercase letters and digits only. Text colour on the person's colour is picked automatically.
- **Calendar addresses:** in Google Calendar on the web, open **Settings → Settings for my calendars → (the calendar) → Integrate calendar → Secret address in iCal format**. Copy it into that person's `calendars`. Calendars for everyone (a shared "Family" calendar, school holidays) go in `familyCalendars`. An event in two people's calendars shows once, tagged with both. Anyone with the secret address can read the calendar, which is why it stays on the server.
- Calendars refresh every 5 minutes, from 45 days back to 60 days ahead. Recurring events, exceptions and all-day events are handled.
- **Presence:** `person` is the Home Assistant person entity. "Home" shows when HA says home; otherwise the zone name or "Away".
- **Kids:** `"kid": true` gives that person a star count and the "This week" streak on the Chores screen.
- **Adding events from the frame** (the **+** on the calendar): Google's iCal address is read-only, so by default a new event stays on the screen until the next refresh and a message says so. To save them, add the [Google Calendar integration](https://www.home-assistant.io/integrations/google/) to Home Assistant and set `"addEventsTo": "calendar.family"` (that calendar's entity).

### Weather

Open-Meteo, for Senoia by default, in °F and mph, every 15 minutes. Change `location` if the frame moves. The thermostat steps and the "jacket weather" hints are adjusted for Fahrenheit.

### Home controls

```json
"rooms": [
  { "name": "Kitchen", "devices": ["light.kitchen_pendants", { "entity": "switch.coffee_maker", "name": "Coffee" }] },
  { "name": "Front", "devices": ["lock.front_door", "cover.garage_door", "light.porch"] }
],
"climate": "climate.downstairs",
"media": { "entity": "media_player.kitchen", "room": "Kitchen" },
"cameras": [{ "entity": "camera.front_porch", "name": "Front Porch" }],
"scenes": [{ "entity": "scene.movie_night", "name": "Movie", "icon": "film" }]
```

| Entity | On the frame |
| --- | --- |
| `light.*` | Tile with brightness: tap to toggle, drag to dim |
| `switch.*`, `fan.*`, `input_boolean.*` | On/off tile |
| `lock.*` | Hold for one second to unlock, tap to lock |
| `cover.*` with device class garage or gate | Garage tile with slide-to-confirm (the first one is also used on the Today screen) |
| other `cover.*` | Blind tile with position |
| `climate.*` | The thermostat card (heat, cool, auto = `heat_cool`, off) |
| `media_player.*` | Now playing, album art and play/pause |
| `camera.*` | Snapshots every 20 s (the first two show on the Home screen) |
| `scene.*`, `script.*`, `automation.*` | Scene buttons. `icon` is one of: sunrise, utensils, film, away, moon, bulb, lock, sun, star, heart, bolt, sliders |

A device that HA reports as unavailable shows its last state, and a tap on it shows "Couldn't reach …".

### Chores and the shopping list (Home Assistant to-do lists)

Both use HA's built-in **Local To-do** lists, so they also work from the Home Assistant app on your phone. In HA: **Settings → Devices & services → Add integration → Local To-do**, once per list.

```json
"chores": { "lists": { "kiddo": "todo.chores_kiddo", "any": "todo.chores_anyone" } },
"shopping": { "stores": [
  { "id": "kroger", "name": "Kroger", "list": "todo.shopping_list" },
  { "id": "costco", "name": "Costco", "list": "todo.costco" }
] }
```

- **Chores:** one list per person (by `id`), plus `any` for "Anyone". Write items like `🛏️ Make bed` (a leading emoji becomes the chore's icon), and put the routine and stars in the item's description, e.g. `morning, 2 stars`. Routines are `morning` (before 11 AM), `after` (11 AM to 5 PM) and `evening`; an item with none shows in whichever routine is current. Every night after midnight the server reopens completed chores, except ones whose description says `once`, and records whether each kid finished all of theirs for the weekly streak. Stars are kept in `data/state.json`.
- **Shopping:** one list per store. New items from the frame go to the first store unless a store tab is selected. Quantities are written as `2 × Milk`. Checking an item off completes it in HA, and **Clear** removes checked items from the list. Items are grouped into aisles by name (Produce, Dairy & Eggs, …).

### Photos

Point `photos.dir` at a folder mounted into the container, for example a read-only NAS share:

```yaml
# docker-compose.yml
    volumes:
      - /mnt/photos/family-frame:/photos:ro
```

```json
"photos": { "dir": "/photos" }
```

Subfolders become albums: `Beach_Trip_2025/` shows as "Beach Trip 2025", and portrait photos from the same album are paired side by side. A subfolder named after a person's `id` is credited to them. The date comes from the photo's EXIF data. Photos are resized and rotated on the server (cached in `data/cache`), so full-size phone photos are fine. JPEG, PNG and WebP work; HEIC doesn't, so export those as JPEG. The folder is rescanned every 30 minutes, up to 600 photos. With no `photos.dir`, the slideshow keeps the upstream sample pictures.

The folder has to be visible inside the Docker LXC first: add it on the Proxmox host as a bind mount, the same way `/mnt/media` reaches the other containers ([media server guide](home-media-server.md)).

### What's left from the demo

- **Agents** (AI usage meters) is hidden. Set `"hideAgents": false` to bring the mock screen back.
- **Holding the sidebar clock** still opens upstream's demo drawer (fake alerts, time travel). It doesn't change anything in the house.
- Travel times ("Leave in 10 min") aren't filled in, since the calendar feed has no travel times.

### How it works, and testing changes

The server builds the same `window.DATA` object the upstream mock data file creates, so the upstream screens work unchanged. `web/live.js` loads it before the screens are built, and `web/live-hooks.js` notices what you change on the frame and sends it to the server. `web/prepare-upstream.sh` makes a few small, checked edits to upstream (the demo people, Fahrenheit, no demo clock). Details are in the [project README](https://github.com/jermdw/jerm_ai_experiments/blob/main/projects/family-dashboard/README.md), including an end-to-end test that runs against a fake Home Assistant.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `adb devices` shows nothing | "Transfer from computer" is still on, or the cable is charge-only / USB-C to USB-C. Try a USB-A to USB-C data cable and another Mac port. |
| `unauthorized` forever | Accept Frameo's ADB warning; toggle ADB Access off/on with the cable in; `adb kill-server`. See the upstream units for more routes. |
| Device gone after `adb reboot` | Replug at the frame end. |
| Frameo is back after a reboot | You rebooted within ~30 s of `pm disable-user`. Run it again, wait, check `package-restrictions.xml`, then reboot. |
| Black bars on the sides | An old upstream commit. The pinned one includes upstream PR #226, which stretches the page to 16:9. |
| Page looks broken / half empty | WebView 61 (`M15R4` firmware). See Part 2. |
| Certificate error in the kiosk | See the HTTPS note at the end of Part 5. |
| Demo family with "Can't reach the home server" | The page loaded but `/api/data` failed. Check `docker compose logs`. The frame keeps retrying and switches to your data by itself once the server answers. |
| Your people show, but no lights or chores | Home Assistant URL or token. The logs say `[ha] states failed: …`, and `homeAssistant` in `curl -s localhost:8095/api/data` reads `ok`, `unreachable` or `off`. |
| A calendar is missing | The log shows `[calendar] feed failed`. Use the **secret** iCal address, not the public one, and check it opens in a browser. |
