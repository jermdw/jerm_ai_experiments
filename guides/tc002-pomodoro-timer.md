# Ulanzi TC002 Pomodoro Timer (AWTRIX NG + Session + Home Assistant)

A Pomodoro timer for an **Ulanzi TC002** (`52×16` pixel clock) running **official AWTRIX NG** firmware, with two-way **Session (`stayinsession.com`)** sync on macOS and **Home Assistant MQTT** integration so desk lights, dashboards, and other automations stay in sync with your work and break sessions.

- **TC002 Berry app:** [`scripts/awtrix-tc002-pomodoro.be`](../scripts/awtrix-tc002-pomodoro.be)
- **macOS Session ↔ MQTT bridge:** [`scripts/session-awtrix-bridge.py`](../scripts/session-awtrix-bridge.py)
- **Firmware:** Official [Blueforcer/awtrix-ng](https://github.com/Blueforcer/awtrix-ng) (`v1.3.0+`)

---

## Architecture

The Berry app supports two modes via the **`Sync with Session app`** toggle in the TC002 Web UI:

1. **Session Sync Mode *(default)***:
   - **Session → MQTT → TC002 & Home Assistant:** `scripts/session-awtrix-bridge.py` runs as a macOS `launchd` LaunchAgent, watching Session's live `RunningSession` JSON inside its Group Container plist (`98JSB2MQB3.group.com.philipyoungg.translucent.plist`). Whenever a session starts, pauses, resumes, enters overtime (`session_end` / `rest_end`), switches to a break, or stops, it publishes retained state and countdown sync payloads to MQTT.
   - **TC002 / HA → MQTT → Session:** Physical knob/button presses on the TC002 (or button presses in Home Assistant) publish to `pomodoro/session_cmd` or `pomodoro/cmd`, which the bridge translates into background `session:///` URL calls (`open -g`).
2. **Standalone Mode** *(toggle `Sync with Session app` off)*:
   - The TC002 runs the full Pomodoro state machine locally with zero external dependencies, while still publishing state to Home Assistant over MQTT.

---

## Prerequisites

1. **Ulanzi TC002 running official AWTRIX NG (`v1.3.0+`)**
   - Future firmware updates can be installed directly from the Web UI under **System → Maintenance → Check for updates**.
   - *(Historical note: if migrating from the older unofficial `sanderdw/awtrix-ng-tc002` port, restore stock firmware first with `--restore`, then flash official AWTRIX NG over USB using [Blueforcer's TC002 USB Installer](https://blueforcer.github.io/awtrix-ng/tc002/getting-started/tc002/).)*
2. **Home Assistant with MQTT broker** (e.g., Mosquitto broker add-on + MQTT integration).
3. **TC002 connected to MQTT:**
   - Open the clock's Web UI (`http://<CLOCK_IP>`).
   - Go to **System → MQTT**.
   - Enable **MQTT**, enter your broker host (`<HA_IP>`), port (`1883`), and credentials.
   - Enable **HA discovery** (leave prefix blank for default `homeassistant`).
   - Click **Save**, then **Reboot now**.

---

## Deploying & Updating the TC002 Script

### Option A: Deploy via HTTP API (`curl`)
From the root of this repo, upload (or update) the script directly on the clock:

```sh
curl -X PUT http://<CLOCK_IP>/api/v1/apps/script/pomodoro \
  -H "Content-Type: text/plain" \
  --data-binary @scripts/awtrix-tc002-pomodoro.be
```

Expected response:
```json
{"ok":true,"name":"pomodoro","error":null}
```

### Option B: Deploy via Web UI
1. Open `http://<CLOCK_IP>` → **Scripts**.
2. Click **+**, name the app `pomodoro`.
3. Paste the contents of [`scripts/awtrix-tc002-pomodoro.be`](../scripts/awtrix-tc002-pomodoro.be) and click **Save**.

---

## Setting Up the macOS Session Bridge

### 1. Create the local MQTT config (`chmod 600`)
Store your broker credentials outside the git repo at `~/.config/session-awtrix-bridge/config.json`:

```sh
mkdir -p ~/.config/session-awtrix-bridge
cat << 'EOF' > ~/.config/session-awtrix-bridge/config.json
{
  "mqtt_host": "192.168.87.148",
  "mqtt_port": 1883,
  "mqtt_username": "YOUR_MQTT_USER",
  "mqtt_password": "YOUR_MQTT_PASSWORD",
  "mqtt_base": "pomodoro"
}
EOF
chmod 600 ~/.config/session-awtrix-bridge/config.json
```

### 2. Install `paho-mqtt` in a dedicated venv (Homebrew Python 3.15)
```sh
PY315="$(brew --prefix python@3.15)/bin/python3.15"
"$PY315" -m venv ~/.local/share/session-awtrix-bridge/venv
~/.local/share/session-awtrix-bridge/venv/bin/pip install paho-mqtt
```

### 3. Grant Full Disk Access to `Python.app`
macOS protects `~/Library/Group Containers/` from background LaunchAgents unless the executable has Full Disk Access:
1. Open **System Settings → Privacy & Security → Full Disk Access**.
2. Click **`+`**, press **`Cmd + Shift + G`**, and add:
   ```text
   /opt/homebrew/Cellar/python@3.15/3.15.3/Frameworks/Python.framework/Versions/3.15/Resources/Python.app
   ```
   *(Adjust the minor version path if Homebrew upgrades `python@3.15`.)*
3. Toggle it **On**.

### 4. Install & load the `launchd` LaunchAgent
Save `~/Library/LaunchAgents/com.jermdw.session-awtrix-bridge.plist` pointing directly at `Python.app/Contents/MacOS/Python` (so macOS TCC matches the Full Disk Access entry) with `PYTHONPATH` set to the venv's `site-packages`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.jermdw.session-awtrix-bridge</string>
    <key>ProgramArguments</key>
    <array>
        <string>/opt/homebrew/Cellar/python@3.15/3.15.3/Frameworks/Python.framework/Versions/3.15/Resources/Python.app/Contents/MacOS/Python</string>
        <string>/Users/jermdw/git/jerm_ai_experiments/scripts/session-awtrix-bridge.py</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PYTHONPATH</key>
        <string>/Users/jermdw/.local/share/session-awtrix-bridge/venv/lib/python3.15/site-packages</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/Users/jermdw/Library/Logs/session-awtrix-bridge.log</string>
    <key>StandardErrorPath</key>
    <string>/Users/jermdw/Library/Logs/session-awtrix-bridge.log</string>
</dict>
</plist>
```

Load (or restart) the agent and check logs:
```sh
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.jermdw.session-awtrix-bridge.plist 2>/dev/null || true
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.jermdw.session-awtrix-bridge.plist
tail -f ~/Library/Logs/session-awtrix-bridge.log
```

---

## Controls & Display

### Display Layout (`52×16`)
- **Left (`11×11`):** Pixel-art **tomato** during Work/Ready/Paused; animated steaming **coffee cup** during Short/Long Break.
- **Top right:** Countdown `MM:SS` (or `+MM:SS` when Session continues running past `00:00` in overtime), colored by state:
  - **Work:** Green (`#00FF55`)
  - **Work Overtime (`session_end`):** Orange (`#FF6600`)
  - **Short / Long Break:** Yellow (`#FFCC00`)
  - **Break Overtime (`rest_end`):** Amber (`#FFAA00`)
  - **Paused:** Blinking amber
  - **Ready (Idle):** Soft white
- **Bottom right:** Session intent/project label (or `WORK` / `BREAK` / `LONG` / `PAUSE` / `READY`) + up to 4 cycle-progress dots.
- **Bottom edge (`y = 15`):** Full-width `52px` progress bar (stays at 100% during overtime).

### Rotary Knob & Button Controls *(while Pomodoro is on screen)*
| Input | Session Sync Mode (`session_sync = true`) | Standalone Mode (`session_sync = false`) |
| --- | --- | --- |
| **Knob short press** (or `select`) | Start previous / Pause / Resume Session | Start / Pause / Resume |
| **Knob long press** | Abandon / Stop working in Session | Reset to `READY` & resume rotation |
| **Knob turn left / right** | Default AWTRIX behavior (volume/brightness) | Subtract / add 1 minute (`1–90` min) |
| **`+` (`right`) button** *(while active)* | Finish work & start break (`session:///finish` → `session:///break`), or finish break | Adds **5 minutes** to active session |
| **`+` (`right`) button** *(when idle/paused)* | Switches to next app | Switches to next app |

### Configurable Settings (Web UI)
Open `http://<CLOCK_IP>` → **Apps** → **Pomodoro** → **⚙** to adjust settings without editing code:

| Setting | Default | Description |
| --- | --- | --- |
| **Sync with Session app** | `true` | Mirror Session via MQTT and forward knob/button presses to `session:///` |
| **Work (min)** | `25` | Standalone work session duration (`1–90`) |
| **Short break (min)** | `5` | Standalone short break duration (`1–30`) |
| **Long break (min)** | `15` | Standalone long break duration (`1–60`) |
| **Cycles before long break** | `4` | Work sessions before a long break (`2–8`) |
| **Auto-start next phase** | `false` | Standalone: automatically start next phase when timer ends |
| **Keep on screen while running** | `true` | Uses `rotation.show()` + `rotation.pause()` while active, and `rotation.resume()` on idle |
| **Play chime on transition** | `true` | Plays an RTTTL chime on the TC002 speaker when a work/break phase finishes |
| **MQTT base topic** | `pomodoro` | Base MQTT topic prefix for state and commands |

---

## Home Assistant Integration

### Auto-Discovered Entities
On boot (and whenever Home Assistant publishes `online` to `homeassistant/status`), the Berry script publishes HA MQTT Discovery configs. A **TC002 Pomodoro** device appears under **Settings → Devices & services → MQTT** with:

- `sensor.tc002_pomodoro_state` — `idle`, `work`, `short_break`, `long_break`, `paused`
- `sensor.tc002_pomodoro_remaining` — `MM:SS` or `+MM:SS` (updated on state changes and every 15 seconds while running)
- `sensor.tc002_pomodoro_completed_sessions` — Completed work sessions count
- `button.tc002_pomodoro_start_pause` — Toggles Start / Pause
- `button.tc002_pomodoro_skip_phase` — Skips / finishes the current phase
- `button.tc002_pomodoro_reset` — Resets / abandons the session

### MQTT Topic Reference
Assuming the default base topic (`pomodoro`):

| Topic | Direction | Payload |
| --- | --- | --- |
| `pomodoro/state` | Bridge/Clock → HA | `idle` \| `work` \| `short_break` \| `long_break` \| `paused` |
| `pomodoro/remaining` | Bridge/Clock → HA | `MM:SS` or `+MM:SS` (e.g., `24:45`, `+01:12`) |
| `pomodoro/completed` | Clock → HA | Integer string (e.g., `2`) |
| `pomodoro/sync` | Bridge → Clock | JSON with `source`, `raw_state`, `state`, `phase`, `overtime`, `remaining_sec`, `total_sec`, `label` |
| `pomodoro/session_cmd` | Clock → Bridge | `toggle`, `finish`, `abandon` |
| `pomodoro/cmd` | HA → Bridge/Clock | `start`, `pause`, `toggle`, `skip`/`finish`, `reset`/`abandon`, `break` |

### Desk Light Automation (Green = Work, Yellow = Break)
Create an automation in Home Assistant (**Settings → Automations & scenes → Create automation → Edit in YAML**) and swap `light.your_desk_light` for your light's entity ID:

```yaml
alias: Pomodoro Desk Light
mode: restart
triggers:
  - trigger: state
    entity_id: sensor.tc002_pomodoro_state
actions:
  - choose:
      - conditions:
          - condition: state
            entity_id: sensor.tc002_pomodoro_state
            state: "work"
        sequence:
          - action: light.turn_on
            target:
              entity_id: light.your_desk_light
            data:
              rgb_color: [0, 255, 85]
              brightness_pct: 60
      - conditions:
          - condition: state
            entity_id: sensor.tc002_pomodoro_state
            state:
              - "short_break"
              - "long_break"
        sequence:
          - action: light.turn_on
            target:
              entity_id: light.your_desk_light
            data:
              rgb_color: [255, 200, 0]
              brightness_pct: 60
      - conditions:
          - condition: state
            entity_id: sensor.tc002_pomodoro_state
            state: "idle"
        sequence:
          - action: light.turn_off
            target:
              entity_id: light.your_desk_light
```

---

## Troubleshooting

- **Check TC002 script health / runtime errors:**
  ```sh
  curl -s http://<CLOCK_IP>/api/v1/apps | python3 -m json.tool
  ```
  Look for the `pomodoro` entry and confirm `"error": null`.
- **Check macOS Session bridge logs:**
  ```sh
  tail -n 30 ~/Library/Logs/session-awtrix-bridge.log
  ```
- **`Operation not permitted` reading Session plist:**
  - Verify `Python.app` is enabled under **System Settings → Privacy & Security → Full Disk Access** and that the LaunchAgent plist points to the exact `Python.app/Contents/MacOS/Python` path (especially after a `brew upgrade python@3.15`).
- **Entities didn't appear in Home Assistant:**
  - Verify MQTT is enabled on the TC002 (`System → MQTT`) and that HA's MQTT integration is connected to the same broker.
  - Re-save the script in the TC002 Web UI (or re-run the `curl -X PUT` upload) to re-publish discovery payloads.
