# Ulanzi TC002 Spotify "Now Playing" (AWTRIX NG + Home Assistant)

Show the artist and title of whatever is playing on your Spotify account on an **Ulanzi TC002** running **AWTRIX NG**. Home Assistant does the Spotify login and the clock only listens on MQTT, so there is no extra container or script to keep alive.

- **Display logic:** the AWTRIX Hub blueprint [AWTRIX NG HA Media Player now playing](https://awtrix.de/flow/E4D2J9Kj39Rm) (by idomi94)
- **Spotify data:** Home Assistant's built-in [Spotify integration](https://www.home-assistant.io/integrations/spotify)
- **Clock:** the same TC002 and MQTT setup as the [Pomodoro timer guide](tc002-pomodoro-timer.md)

> This replaces my older setup, a separate "TC002 Now Playing" LXC at `192.168.87.146` that talked to the Spotify API directly. It stopped working in late 2026. See [Why the old way broke](#why-the-old-way-broke).

---

## How It Works

```mermaid
flowchart LR
    Spotify["Spotify account<br/>(phone, Mac, speaker...)"] -->|"Web API, polled ~30 s"| HA["Home Assistant<br/>media_player.spotify_*"]
    HA -->|"state change triggers<br/>blueprint automation"| Auto["Now Playing automation"]
    Auto -->|"MQTT publish<br/>&lt;prefix&gt;/cmd/apps/pushed/now_playing"| Broker["Mosquitto broker"]
    Broker --> Clock["TC002 (AWTRIX NG)<br/>192.168.87.141"]
```

- The Spotify integration creates one `media_player` entity for your account. It follows whichever device is playing on that account, not one speaker.
- The blueprint watches that entity. While it is `playing`, it pushes an app named `now_playing` to the clock with the text `Artist - Title`, a fixed (non-scrolling) icon, your text color and a display time.
- When playback pauses or stops, it sends an empty payload, which removes the app from the clock's rotation.
- It also re-sends the app when Home Assistant restarts and when the clock comes back online, so a reboot doesn't leave the clock blank.
- The `now_playing` app sits in the normal app rotation next to the Pomodoro app and the clock face. It doesn't touch the Pomodoro script.

---

## Prerequisites

| Need | Notes |
| :--- | :--- |
| TC002 on **AWTRIX NG** with MQTT working | Already done if you followed the [Pomodoro guide](tc002-pomodoro-timer.md#prerequisites). |
| Home Assistant with the **Mosquitto broker** add-on and **MQTT** integration | Same broker the Pomodoro app uses. |
| **Spotify Premium** | Since February 2026, Spotify only lets Premium accounts create developer apps, and Home Assistant needs your own app. |
| Home Assistant reachable at `my.home-assistant.io` redirects | Used once during the Spotify sign-in. Default for most installs. |

---

## 1. Turn On Home Assistant Discovery on the Clock

The blueprint picks the clock from a device list, so Home Assistant has to know the clock as a device.

1. Open the clock's web UI at `http://192.168.87.141` (or `https://jermclock.lab.seavy.dev`).
2. Go to **System → MQTT**.
3. Make sure **MQTT** is on and pointed at the Home Assistant broker, then turn on **HA discovery**. Leave the prefix blank for the default `homeassistant`.
4. **Save**, then **Reboot now**.
5. In Home Assistant, open **Settings → Devices & services → MQTT → Devices**. You should see a device made by **Blueforcer**, model **AWTRIX NG**.

> ⚠️ If the device isn't there, the blueprint's device picker will be empty. Check the broker host and credentials on the clock first, then look at **Settings → System → Logs** in Home Assistant for MQTT errors.

---

## 2. Connect Spotify to Home Assistant

### 2a. Create a Spotify developer app

1. Sign in at the [Spotify developer dashboard](https://developer.spotify.com/dashboard) with your Premium account.
2. **Create app**:
   - **App name / description:** anything, e.g. `Home Assistant`.
   - **Redirect URI:** `https://my.home-assistant.io/redirect/oauth`
   - **API:** tick **Web API**.
3. Save, open the app's **Settings**, and copy the **Client ID** and **Client secret**.

> 💡 Only your own account can sign in to this app unless you add other people under **User Management** in the dashboard. Personal (development mode) apps allow up to 5 users.

### 2b. Add the integration

1. In Home Assistant: **Settings → Devices & services → Add integration → Spotify**.
2. When asked for application credentials, paste the **Client ID** and **Client secret**.
3. Sign in to Spotify and approve the access request.
4. Open **Developer tools → States** and find `media_player.spotify_<your_name>`. Start a song on your phone and wait up to 30 seconds. The state should change to `playing`, and the attributes should include `media_artist` and `media_title`.

---

## 3. Put the Icon on the Clock

The blueprint shows icon **`11683`** by default, and it only appears if that icon exists on the clock.

1. In the clock's web UI, open the **Icons** page.
2. Add icon ID `11683` from the LaMetric icon gallery, or upload your own and note its name.

Any icon name or ID that exists on the clock works. You choose it in the next step.

---

## 4. Import the Blueprint and Create the Automation

1. Open the [flow page](https://awtrix.de/flow/E4D2J9Kj39Rm) and click **Import**. It opens your Home Assistant through `my.home-assistant.io` and imports the blueprint.
   - If that doesn't work: **Settings → Automations & scenes → Blueprints → Import blueprint**, and paste
     `https://github.com/blueforcer/flows_blueprints/blob/main/flows/flow_E4D2J9Kj39Rm.yaml`
2. Click the imported blueprint → **Create automation**. The input labels are in German:

| Input (German label) | Meaning | What I use |
| :--- | :--- | :--- |
| **AWTRIX NG Gerät(e)** | Clock(s) to show it on | The TC002 |
| **Media Player** | Player to follow | `media_player.spotify_<your_name>` |
| **Icon** | Icon name or ID on the clock | `11683` |
| **Textfarbe** | Text color | `#1DB954` (Spotify green) |
| **Anzeigedauer (Sekunden)** | Seconds on screen each time it comes up in the rotation | `10` |

3. Save the automation as `TC002 Now Playing`.

---

## 5. Test

1. Play something on Spotify (phone, Mac or speaker).
2. Within about 30 seconds the clock should rotate to the `now_playing` app and show `Artist - Title`.
3. Skip a track. The text updates on the next poll.
4. Pause. The app drops out of the rotation.

To push a test message without waiting for Spotify, use **Developer tools → Actions → MQTT: Publish**. Replace `<prefix>` with the clock's MQTT prefix, shown on the clock's MQTT settings page:

```yaml
action: mqtt.publish
data:
  topic: "<prefix>/cmd/apps/pushed/now_playing"
  payload: '{"text":"Test Artist - Test Song","icon":"11683","iconMode":"fixed","textColor":"#1DB954","durationMs":10000}'
```

Publish an empty payload to the same topic to clear it.

---

## 6. Retire the Old Now Playing LXC

Once the new automation has worked for a few days:

1. In Proxmox, **stop** the old "TC002 Now Playing" container (`192.168.87.146`) and turn off **Start at boot**.
2. Leave it stopped for a week in case you miss anything, then take a final backup and delete it.
3. Remove its DHCP reservation in the Google Home app, and remove its row from the device table in the [Local DNS guide](home-network-local-dns.md).
4. Optionally, delete its old app in the Spotify developer dashboard so the old login stops counting toward your app limits.

---

## Optional: Follow More Than One Player

Every copy of this blueprint pushes to the **same** app name, `now_playing`. If you make one automation for Spotify and another for, say, an Apple TV, they overwrite and clear each other.

Instead, combine the players into one entity with the [Universal Media Player](https://www.home-assistant.io/integrations/universal/) and point a single automation at it. Add this to `configuration.yaml` and restart Home Assistant:

```yaml
media_player:
  - platform: universal
    name: Now Playing
    children:
      - media_player.spotify_your_name
      - media_player.living_room_apple_tv
```

The universal player reports `playing` when any child is playing and takes the artist and title from the first active child in that list, so put the one you care about most first. Then change the automation's **Media Player** to `media_player.now_playing`.

---

## Why the Old Way Broke

I couldn't inspect the old container, so this is the likely cause, not a confirmed one. Two Spotify changes in 2026 break small custom scripts:

- **Premium required (Feb 2026):** development-mode apps stopped working for non-Premium accounts on March 9, 2026, and each app is capped at 5 users. ([Spotify blog](https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security))
- **Logins expire after 6 months (from July 20, 2026):** refresh tokens now expire 6 months after you first sign in, even if they're refreshed in between. After that, the token request returns `invalid_grant` and the app has to send you through the Spotify login again. A headless script just stops. ([Spotify blog](https://developer.spotify.com/blog/2026-06-18-refresh-token-expiration))

Home Assistant runs into the same 6-month limit, but you can see it there: the Spotify integration shows a **Repairs** notice asking you to sign in again. Expect to click through that about twice a year.

---

## Troubleshooting

| Symptom | Check |
| :--- | :--- |
| Device picker in the blueprint is empty | HA discovery isn't on, or the clock isn't connected to the broker. See [step 1](#_1-turn-on-home-assistant-discovery-on-the-clock). |
| Clock shows the text but no icon | Icon `11683` (or your chosen icon) isn't on the clock. See [step 3](#_3-put-the-icon-on-the-clock). |
| Spotify entity stuck on `idle` or `unavailable` | Look for a Spotify re-authentication notice under **Settings → Repairs**. Sign in again. |
| Text lags behind the song by up to 30 seconds | Expected. The integration polls Spotify about every 30 seconds. |
| Nothing on the clock, but the entity shows `playing` | Open the automation's **Traces**. If it ran but published to no topic, the clock's MQTT prefix entity wasn't found. Re-check discovery and reload the MQTT integration. |
| Playing on a Sonos speaker isn't detected | The Spotify API doesn't report some Sonos playback. Use the Sonos integration's `media_player` through the [Universal Media Player](#optional-follow-more-than-one-player) instead. |
