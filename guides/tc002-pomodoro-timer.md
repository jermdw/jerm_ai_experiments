# Ulanzi TC002 Pomodoro Timer (AWTRIX NG + Home Assistant)

A standalone Berry Pomodoro timer running natively on an **Ulanzi TC002** (`52×16` pixel clock) with **official AWTRIX NG** firmware, paired with two-way **Home Assistant MQTT** integration so desk lights, dashboards, and other automations stay in sync with your work and break sessions.

- **Script source:** [`scripts/awtrix-tc002-pomodoro.be`](../scripts/awtrix-tc002-pomodoro.be)
- **Firmware:** Official [Blueforcer/awtrix-ng](https://github.com/Blueforcer/awtrix-ng) (`v1.3.0+`)

---

## Why Hybrid (On-Device Berry + MQTT)?

| Approach | Pros | Cons |
| --- | --- | --- |
| **Hybrid: Native Berry + MQTT *(used here)*** | Full `52×16` custom pixel art & progress bar, tactile rotary knob controls, built-in speaker chimes, works even if HA restarts, auto-discovers into HA via MQTT | One Berry script to deploy to the clock |
| Pure Home Assistant (Helpers + MQTT push) | All logic lives in HA UI/YAML | Clunky knob controls, less visual polish, chatty 1-second MQTT updates |
| Node-RED Flow | Visual state machine | Extra moving part not needed when AWTRIX NG + HA already talk MQTT |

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

## Deploying & Updating the Script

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

## Controls & Display

### Display Layout (`52×16`)
- **Left (`11×11`):** Pixel-art **tomato** during Work/Ready/Paused; animated steaming **coffee cup** during Short/Long Break.
- **Top right:** `MM:SS` countdown colored by state:
  - **Work:** Green (`#00FF55`)
  - **Short / Long Break:** Yellow (`#FFCC00`)
  - **Paused:** Blinking amber
  - **Ready (Idle):** Soft white
- **Bottom right:** Phase label (`WORK`, `BREAK`, `LONG`, `PAUSE`, `READY`) + up to 4 cycle-progress dots.
- **Bottom edge (`y = 15`):** Full-width `52px` progress bar.

### Rotary Knob Controls *(while Pomodoro is on screen)*
| Input | Action |
| --- | --- |
| **Short press** (or `select`) | Start / Pause / Resume |
| **Long press** | Reset back to `READY` and resume normal clock rotation |
| **Turn left / right** | Subtract / add 1 minute (clamped between 1 and 90 min) |

### Configurable Settings (Web UI)
Open `http://<CLOCK_IP>` → **Apps** → **Pomodoro** → **⚙** to adjust settings without editing code:

| Setting | Default | Description |
| --- | --- | --- |
| **Work (min)** | `25` | Work session duration (`1–90`) |
| **Short break (min)** | `5` | Short break duration (`1–30`) |
| **Long break (min)** | `15` | Long break duration (`1–60`) |
| **Cycles before long break** | `4` | Work sessions before a long break (`2–8`) |
| **Auto-start next phase** | `false` | Automatically start the next work/break phase when a timer ends |
| **Keep on screen while running** | `true` | Uses `rotation.show()` + `rotation.pause()` while active, and `rotation.resume()` on reset |
| **Play chime on transition** | `true` | Plays an RTTTL chime on the TC002 speaker when a work/break phase finishes |
| **MQTT base topic** | `pomodoro` | Base MQTT topic prefix for state and commands |

---

## Home Assistant Integration

### Auto-Discovered Entities
On boot (and whenever Home Assistant publishes `online` to `homeassistant/status`), the script publishes HA MQTT Discovery configs. A **TC002 Pomodoro** device appears under **Settings → Devices & services → MQTT** with:

- `sensor.tc002_pomodoro_state` — `idle`, `work`, `short_break`, `long_break`, `paused`
- `sensor.tc002_pomodoro_remaining` — `MM:SS` (updated on state changes and every 15 seconds while running)
- `sensor.tc002_pomodoro_completed` — Completed work sessions count
- `button.tc002_pomodoro_start_pause` — Toggles Start / Pause
- `button.tc002_pomodoro_skip_phase` — Skips to the next phase
- `button.tc002_pomodoro_reset` — Resets to `idle`

### MQTT Topic Reference
Assuming the default base topic (`pomodoro`):

| Topic | Direction | Payload |
| --- | --- | --- |
| `pomodoro/state` | Publish | `idle` \| `work` \| `short_break` \| `long_break` \| `paused` |
| `pomodoro/remaining` | Publish | `MM:SS` string (e.g., `24:45`) |
| `pomodoro/completed` | Publish | Integer string (e.g., `2`) |
| `pomodoro/json` | Publish | JSON object with `state`, `phase`, `remaining`, `remaining_sec`, `total_sec`, `completed` |
| `pomodoro/cmd` | Subscribe | `start`, `pause`, `toggle`, `skip`, `reset`, `work`, `short_break`, `long_break` |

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

- **Check script health / runtime errors:**
  ```sh
  curl -s http://<CLOCK_IP>/api/v1/apps | python3 -m json.tool
  ```
  Look for the `pomodoro` entry and confirm `"error": null`.
- **Entities didn't appear in Home Assistant:**
  - Verify MQTT is enabled on the TC002 (`System → MQTT`) and that HA's MQTT integration is connected to the same broker.
  - Re-save the script in the TC002 Web UI (or re-run the `curl -X PUT` upload) to re-publish discovery payloads.
- **Clock stays stuck on Pomodoro after you're done:**
  - Long-press the rotary knob (or press the **Reset** button in HA) to return to `idle` and call `rotation.resume()`.
