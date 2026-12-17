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
                  └─ nginx container serving the built dashboard (dashboard/dist)
```

- The frame boots straight into the dashboard. Frameo and the vendor's OTA updater are disabled (not deleted).
- The dashboard is a static Vite site you build and host yourself, so changing it never needs a rebuild of the Android app.
- **The stock dashboard uses mock data** (a made-up family, calendar, chores and shopping list). Part 8 covers swapping in your own data.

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

## Part 5: Host the dashboard in the homelab

Do this on the **Docker LXC (CT 101, 192.168.87.206)**. Port `8095` is used below; check it is free with `docker ps` and pick another if not.

1. Build the site (Node runs in a throwaway container, so nothing is installed on the LXC):

   ```bash
   mkdir -p /opt/family-dashboard && cd /opt/family-dashboard
   git clone https://github.com/wesbos/photo-frame-dashboard.git src
   docker run --rm -v "$PWD/src/dashboard:/app" -w /app node:22-alpine \
     sh -c "npm ci && npm run build"
   ls src/dashboard/dist/index.html
   ```

   The build already targets WebView 106 (`build.target: 'chrome106'` and `cssTarget: 'chrome61'` in `vite.config.js`). Keep those settings if you change the dashboard.

2. Serve it with nginx. Create `/opt/family-dashboard/docker-compose.yml`:

   ```yaml
   services:
     family-dashboard:
       image: nginx:alpine
       container_name: family-dashboard
       restart: unless-stopped
       ports:
         - "8095:80"
       volumes:
         - ./src/dashboard/dist:/usr/share/nginx/html:ro
   ```

   ```bash
   docker compose up -d
   curl -sI http://localhost:8095/ | head -1     # HTTP/1.1 200 OK
   ```

3. In **Nginx Proxy Manager**, add a proxy host:
   - Domain: `family.lab.seavy.dev`
   - Forward to `http` / `192.168.87.206` / `8095`
   - SSL: the existing `*.lab.seavy.dev` wildcard certificate, Force SSL on.

   AdGuard's `*.lab.seavy.dev` rewrite already points the name at NPM, so no DNS change is needed.

4. Open `https://family.lab.seavy.dev` on the Mac to check it loads.

To update later: `cd /opt/family-dashboard/src && git pull`, rerun the build command. nginx serves the new files immediately; tap **Reload dashboard** on the frame (Part 7).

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
   adb shell am start -n com.wesbos.homehq/.MainActivity --es url https://family.lab.seavy.dev/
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
| Homelab hosting | `docker compose down` in `/opt/family-dashboard`, delete the NPM proxy host |

---

## Part 8: Making it your family's dashboard

The upstream dashboard is a polished prototype: every screen reads from mock data in `dashboard/js/data.js` (`window.DATA`), and nothing writes back anywhere. Screens and what would feed each one here:

| Screen | Mock data today | Real source that fits this homelab |
| --- | --- | --- |
| Home / Calendar | `events`, `people` | Each person's Google Calendar, read on the server from its **secret iCal address**, never from the frame |
| Weather strip | `weather` | [Open-Meteo](https://open-meteo.com) for Senoia (no API key) |
| Home control | `rooms`, `devices`, `climate`, `media`, `scenes`, `cameras` | Home Assistant REST/WebSocket API, with the long-lived token kept on the server |
| Tasks / chores, Shopping | `chores`, `groceries` | Home Assistant to-do lists, so they also work from the HA phone app |
| Photos | `photos` | A folder on the NAS (or the old Frameo photos), resized to 1920 px |
| Agents | AI usage meters | Probably drop this screen |

The plan for that is a small API container next to the nginx one on the Docker LXC: it holds the secrets (calendar URLs, HA token), fetches and caches the data, and the dashboard swaps `window.DATA` for a `fetch('/api/...')`. The upstream [building-for-the-frame.md](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/building-for-the-frame.md) lists what the WebView can and can't run; the important ones are no `oklch()`/`color-mix()`, no 4/8-digit hex colours, no Tailwind v4, no `alert()`, no "Sign in with Google" on the frame, and images no bigger than the screen.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `adb devices` shows nothing | "Transfer from computer" is still on, or the cable is charge-only / USB-C to USB-C. Try a USB-A to USB-C data cable and another Mac port. |
| `unauthorized` forever | Accept Frameo's ADB warning; toggle ADB Access off/on with the cable in; `adb kill-server`. See the upstream units for more routes. |
| Device gone after `adb reboot` | Replug at the frame end. |
| Frameo is back after a reboot | You rebooted within ~30 s of `pm disable-user`. Run it again, wait, check `package-restrictions.xml`, then reboot. |
| Black bars on the sides | You built an old copy of the dashboard. Upstream PR #226 (merged) stretches it to 16:9; `git pull` and rebuild. |
| Page looks broken / half empty | WebView 61 (`M15R4` firmware). See Part 2. |
| Certificate error in the kiosk | See the HTTPS note at the end of Part 5. |
