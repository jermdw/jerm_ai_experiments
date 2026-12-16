# @name Pomodoro
# @desc Pomodoro timer with TC002 knob controls, Session app sync, and Home Assistant MQTT
# @version 1.2
# @config session_sync bool "Sync with Session app" default=true
# @config work_min number "Work (min)" default=25 min=1 max=90 unit=min
# @config short_min number "Short break (min)" default=5 min=1 max=30 unit=min
# @config long_min number "Long break (min)" default=15 min=1 max=60 unit=min
# @config cycles number "Cycles before long break" default=4 min=2 max=8
# @config auto_next bool "Auto-start next phase" default=false
# @config lock_screen bool "Keep on screen while running" default=true
# @config play_sound bool "Play chime on transition" default=true
# @config mqtt_base text "MQTT base topic" default="pomodoro"

import json

class Pomodoro
  var session_sync
  var work_min, short_min, long_min, cycles
  var auto_next, lock_screen, play_sound, mqtt_base

  # State: "idle", "work", "short_break", "long_break", "paused"
  var phase          # current active phase: "work", "short_break", "long_break"
  var state          # exposed state: "idle", "work", "short_break", "long_break", "paused"
  var total_sec      # total seconds for current phase
  var remaining_sec  # remaining seconds in current phase
  var completed      # completed work sessions (total)
  var last_ms        # last tick timestamp (ms)
  var acc_ms         # accumulated ms toward next second
  var disc_sent      # whether HA MQTT discovery has been published
  var mqtt_tick      # counter for periodic remaining-time MQTT updates
  var knob_down      # knob press tracking
  var knob_long      # knob long-press tracking
  var time_str       # cached "MM:SS" or "+MM:SS"
  var label_str      # cached phase label
  var custom_label   # optional label from Session app (intent/project)
  var overtime       # true when Session has counted past 00:00

  def init()
    self.session_sync = store.get("session_sync")
    self.work_min = int(store.get("work_min"))
    self.short_min = int(store.get("short_min"))
    self.long_min = int(store.get("long_min"))
    self.cycles = int(store.get("cycles"))
    self.auto_next = store.get("auto_next")
    self.lock_screen = store.get("lock_screen")
    self.play_sound = store.get("play_sound")
    self.mqtt_base = store.get("mqtt_base")
    if self.mqtt_base == nil || self.mqtt_base == ""
      self.mqtt_base = "pomodoro"
    end

    self.phase = "work"
    self.state = "idle"
    self.total_sec = self.work_min * 60
    self.remaining_sec = self.total_sec
    self.completed = 0
    self.last_ms = now_ms()
    self.acc_ms = 0
    self.disc_sent = false
    self.mqtt_tick = 0
    self.knob_down = false
    self.knob_long = false
    self.custom_label = ""
    self.overtime = false
    self.update_labels()
  end

  def setup()
    mqtt.subscribe(self.mqtt_base + "/cmd", / t, p -> self.on_cmd(p))
    mqtt.subscribe(self.mqtt_base + "/sync", / t, p -> self.on_sync(p))
    mqtt.subscribe("homeassistant/status", / t, p -> self.on_ha_status(p))
    self.publish_discovery()
    if !self.session_sync
      self.publish_state()
    end
  end

  def on_ha_status(payload)
    if payload == "online"
      self.publish_discovery()
      if !self.session_sync
        self.publish_state()
      end
    end
  end

  def publish_discovery()
    var base = self.mqtt_base
    var dev = {
      "identifiers": ["awtrix_pomodoro"],
      "name": "TC002 Pomodoro",
      "manufacturer": "AWTRIX NG",
      "model": "TC002 Berry App"
    }

    mqtt.publish("homeassistant/sensor/awtrix_pomodoro_state/config", json.dump({
      "name": "State",
      "unique_id": "awtrix_pomodoro_state",
      "state_topic": base + "/state",
      "icon": "mdi:timer-outline",
      "device": dev
    }))

    mqtt.publish("homeassistant/sensor/awtrix_pomodoro_remaining/config", json.dump({
      "name": "Remaining",
      "unique_id": "awtrix_pomodoro_remaining",
      "state_topic": base + "/remaining",
      "icon": "mdi:av-timer",
      "device": dev
    }))

    mqtt.publish("homeassistant/sensor/awtrix_pomodoro_completed/config", json.dump({
      "name": "Completed Sessions",
      "unique_id": "awtrix_pomodoro_completed",
      "state_topic": base + "/completed",
      "icon": "mdi:check-circle-outline",
      "device": dev
    }))

    mqtt.publish("homeassistant/button/awtrix_pomodoro_toggle/config", json.dump({
      "name": "Start / Pause",
      "unique_id": "awtrix_pomodoro_toggle",
      "command_topic": base + "/cmd",
      "payload_press": "toggle",
      "icon": "mdi:play-pause",
      "device": dev
    }))

    mqtt.publish("homeassistant/button/awtrix_pomodoro_skip/config", json.dump({
      "name": "Skip Phase",
      "unique_id": "awtrix_pomodoro_skip",
      "command_topic": base + "/cmd",
      "payload_press": "skip",
      "icon": "mdi:skip-next",
      "device": dev
    }))

    mqtt.publish("homeassistant/button/awtrix_pomodoro_reset/config", json.dump({
      "name": "Reset",
      "unique_id": "awtrix_pomodoro_reset",
      "command_topic": base + "/cmd",
      "payload_press": "reset",
      "icon": "mdi:restart",
      "device": dev
    }))

    self.disc_sent = true
  end

  def publish_state()
    var base = self.mqtt_base
    mqtt.publish(base + "/state", self.state)
    mqtt.publish(base + "/remaining", self.time_str)
    mqtt.publish(base + "/completed", str(self.completed))
    mqtt.publish(base + "/json", json.dump({
      "state": self.state,
      "phase": self.phase,
      "remaining": self.time_str,
      "remaining_sec": self.remaining_sec,
      "total_sec": self.total_sec,
      "completed": self.completed
    }))
  end

  def on_sync(payload)
    if !self.session_sync || payload == nil
      return
    end
    var data = json.load(payload)
    if !isinstance(data, map)
      return
    end

    var prev_state = self.state
    var prev_phase = self.phase
    var prev_overtime = self.overtime

    var new_state = data.find("state")
    var new_phase = data.find("phase")
    var new_rem = data.find("remaining_sec")
    var new_tot = data.find("total_sec")
    var new_lbl = data.find("label")
    var new_ot = data.find("overtime")

    if new_state != nil self.state = str(new_state) end
    if new_phase != nil self.phase = str(new_phase) end
    if new_tot != nil self.total_sec = int(new_tot) end
    if new_rem != nil self.remaining_sec = int(new_rem) end
    if new_lbl != nil
      self.custom_label = str(new_lbl)
    else
      self.custom_label = ""
    end
    self.overtime = (new_ot == true) || (self.remaining_sec < 0)

    self.last_ms = now_ms()
    self.acc_ms = 0

    # Chime when entering overtime (session_end / rest_end)
    if self.overtime && !prev_overtime && self.play_sound
      if self.phase == "work"
        sound.play({"rtttl": "break:d=8,o=5,b=160:c,e,g,4c6"})
      else
        sound.play({"rtttl": "work:d=8,o=5,b=160:g,4c6"})
      end
    end

    # Track completed sessions when transitioning from work to break
    if prev_phase == "work" && (self.phase == "short_break" || self.phase == "long_break")
      self.completed += 1
      mqtt.publish(self.mqtt_base + "/completed", str(self.completed))
      if !prev_overtime && self.play_sound
        sound.play({"rtttl": "break:d=8,o=5,b=160:c,e,g,4c6"})
      end
    elif (prev_phase == "short_break" || prev_phase == "long_break") && self.phase == "work" && self.state == "work"
      if !prev_overtime && self.play_sound
        sound.play({"rtttl": "work:d=8,o=5,b=160:g,4c6"})
      end
    end

    # Focus/unlock screen on transitions
    if (self.state == "work" || self.state == "short_break" || self.state == "long_break") && prev_state == "idle"
      self.focus_if_needed()
    elif self.state == "idle" && prev_state != "idle"
      rotation.resume()
    end

    self.update_labels()
  end

  def phase_duration(p)
    if p == "work"
      return self.work_min * 60
    elif p == "short_break"
      return self.short_min * 60
    else
      return self.long_min * 60
    end
  end

  def update_labels()
    if self.remaining_sec < 0
      var over = -self.remaining_sec
      var mins = int(over / 60)
      var secs = int(over) % 60
      self.time_str = format("+%02d:%02d", mins, secs)
    else
      var mins = int(self.remaining_sec / 60)
      var secs = int(self.remaining_sec) % 60
      self.time_str = format("%02d:%02d", mins, secs)
    end

    if self.state == "idle"
      self.label_str = "READY"
    elif self.state == "paused"
      self.label_str = "PAUSE"
    elif self.session_sync && self.custom_label != ""
      self.label_str = self.custom_label
    elif self.phase == "work"
      self.label_str = "WORK"
    elif self.phase == "short_break"
      self.label_str = "BREAK"
    else
      self.label_str = "LONG"
    end
  end

  def focus_if_needed()
    if self.lock_screen
      rotation.show()
      rotation.pause()
    end
  end

  def start()
    if self.state == "idle"
      self.total_sec = self.phase_duration(self.phase)
      if self.remaining_sec <= 0
        self.remaining_sec = self.total_sec
      end
    end
    self.state = self.phase
    self.last_ms = now_ms()
    self.acc_ms = 0
    self.update_labels()
    self.focus_if_needed()
    self.publish_state()
  end

  def pause()
    if self.state == "work" || self.state == "short_break" || self.state == "long_break"
      self.state = "paused"
      self.update_labels()
      self.publish_state()
    end
  end

  def toggle()
    if self.state == "idle" || self.state == "paused"
      self.start()
    else
      self.pause()
    end
  end

  def reset()
    self.phase = "work"
    self.state = "idle"
    self.total_sec = self.work_min * 60
    self.remaining_sec = self.total_sec
    self.acc_ms = 0
    self.update_labels()
    rotation.resume()
    self.publish_state()
  end

  def advance_phase(from_timer)
    if self.phase == "work"
      if from_timer
        self.completed += 1
      end
      if (self.completed > 0) && ((self.completed % self.cycles) == 0)
        self.phase = "long_break"
      else
        self.phase = "short_break"
      end
      if from_timer && self.play_sound
        sound.play({"rtttl": "break:d=8,o=5,b=160:c,e,g,4c6"})
      end
    else
      self.phase = "work"
      if from_timer && self.play_sound
        sound.play({"rtttl": "work:d=8,o=5,b=160:g,4c6"})
      end
    end

    self.total_sec = self.phase_duration(self.phase)
    self.remaining_sec = self.total_sec
    self.last_ms = now_ms()
    self.acc_ms = 0

    if self.auto_next || !from_timer
      self.state = self.phase
      self.focus_if_needed()
    else
      self.state = "paused"
    end

    self.update_labels()
    self.publish_state()
  end

  def on_cmd(payload)
    # In session_sync mode, the Mac bridge handles <base>/cmd directly
    if self.session_sync || payload == nil
      return
    end
    if payload == "start"
      self.start()
    elif payload == "pause"
      self.pause()
    elif payload == "toggle"
      self.toggle()
    elif payload == "skip"
      self.advance_phase(false)
    elif payload == "reset"
      self.reset()
    elif payload == "work" || payload == "short_break" || payload == "long_break"
      self.phase = payload
      self.total_sec = self.phase_duration(payload)
      self.remaining_sec = self.total_sec
      self.start()
    end
  end

  def adjust_minutes(delta)
    var next_sec = self.remaining_sec + (delta * 60)
    if next_sec < 60 next_sec = 60 end
    if next_sec > 5400 next_sec = 5400 end
    self.remaining_sec = next_sec
    if self.remaining_sec > self.total_sec || self.state == "idle"
      self.total_sec = self.remaining_sec
    end
    self.update_labels()
    self.publish_state()
  end

  def send_session_cmd(cmd)
    mqtt.publish(self.mqtt_base + "/session_cmd", cmd)
  end

  def on_knob(event)
    if event == "press"
      self.knob_down = true
      self.knob_long = false
      return true
    elif event == "long"
      self.knob_long = true
      if self.session_sync
        self.send_session_cmd("abandon")
      else
        self.reset()
      end
      return true
    elif event == "release"
      if self.knob_down && !self.knob_long
        if self.session_sync
          self.send_session_cmd("toggle")
        else
          self.toggle()
        end
      end
      self.knob_down = false
      self.knob_long = false
      return true
    elif event == "left"
      if !self.session_sync
        self.adjust_minutes(-1)
        return true
      end
      return false
    elif event == "right"
      if !self.session_sync
        self.adjust_minutes(1)
        return true
      end
      return false
    end
    return false
  end

  def on_button(btn)
    if btn == "select"
      if self.session_sync
        self.send_session_cmd("toggle")
      else
        self.toggle()
      end
      return true
    elif btn == "right" && (self.state == "work" || self.state == "short_break" || self.state == "long_break")
      if self.session_sync
        self.send_session_cmd("finish")
      else
        self.adjust_minutes(5)
      end
      return true
    end
    return false
  end

  def loop()
    if !self.disc_sent
      self.publish_discovery()
      if !self.session_sync
        self.publish_state()
      end
    end

    var t = now_ms()
    var dt = t - self.last_ms
    self.last_ms = t
    if dt < 0 || dt > 10000
      dt = 1000
    end

    if self.state == "work" || self.state == "short_break" || self.state == "long_break"
      self.acc_ms += dt
      while self.acc_ms >= 1000
        self.acc_ms -= 1000
        if self.session_sync
          var was_positive = self.remaining_sec > 0
          self.remaining_sec -= 1
          if self.remaining_sec < 0
            self.overtime = true
          end
          if was_positive && self.remaining_sec <= 0 && self.play_sound
            if self.phase == "work"
              sound.play({"rtttl": "break:d=8,o=5,b=160:c,e,g,4c6"})
            else
              sound.play({"rtttl": "work:d=8,o=5,b=160:g,4c6"})
            end
          end
        else
          if self.remaining_sec > 0
            self.remaining_sec -= 1
          end
          if self.remaining_sec <= 0
            self.advance_phase(true)
            break
          end
        end
      end
      self.update_labels()

      if !self.session_sync
        self.mqtt_tick += 1
        if self.mqtt_tick >= 15
          self.mqtt_tick = 0
          mqtt.publish(self.mqtt_base + "/remaining", self.time_str)
        end
      end
    end
  end

  def phase_color()
    if self.state == "idle"
      return 0xDDDDDD
    elif self.state == "paused"
      if (int(now_ms() / 600) % 2) == 0
        return 0xFFAA00
      else
        return 0x664400
      end
    elif self.overtime || self.remaining_sec < 0
      if self.phase == "work"
        return 0xFF6600
      else
        return 0xFFAA00
      end
    elif self.phase == "work"
      return 0x00FF55
    else
      return 0xFFCC00
    end
  end

  def draw_tomato()
    # Green stem & leaves
    rect_fill(5, 2, 2, 2, 0x00CC44)
    pixel(4, 3, 0x00AA33)
    pixel(7, 3, 0x00AA33)
    # Red tomato body
    rect_fill(3, 4, 6, 1, 0xEE2222)
    rect_fill(2, 5, 8, 5, 0xEE2222)
    rect_fill(3, 10, 6, 2, 0xCC1111)
    rect_fill(4, 12, 4, 1, 0xAA1111)
    # Highlight
    pixel(4, 5, 0xFF8888)
    pixel(3, 6, 0xFF8888)
  end

  def draw_coffee()
    # Animated steam
    var s = int(now_ms() / 500) % 2
    pixel(4 + s, 1, 0x888888)
    pixel(4 + (1 - s), 2, 0xAAAAAA)
    pixel(7 + s, 1, 0x888888)
    pixel(7 + (1 - s), 2, 0xAAAAAA)
    # Yellow/amber cup
    rect_fill(2, 5, 7, 7, 0xFFCC00)
    rect_fill(3, 12, 5, 1, 0xCC9900)
    # Handle
    rect_fill(9, 6, 2, 1, 0xFFCC00)
    pixel(10, 7, 0xFFCC00)
    pixel(10, 8, 0xFFCC00)
    rect_fill(9, 9, 2, 1, 0xFFCC00)
    # Coffee surface
    rect_fill(3, 5, 5, 1, 0x663300)
  end

  def draw()
    clear()
    var col = self.phase_color()

    # Left icon
    if self.phase == "work"
      self.draw_tomato()
    else
      self.draw_coffee()
    end

    # Countdown MM:SS on top right
    text(15, 6, self.time_str, col)

    # Phase / Session label on bottom right
    var lbl_col = 0x888888
    if self.state == "work"
      lbl_col = 0x00AA44
    elif self.state == "short_break" || self.state == "long_break"
      lbl_col = 0xCC9900
    elif self.state == "paused"
      lbl_col = 0xFFAA00
    end
    text(15, 13, self.label_str, lbl_col)

    # Cycle progress dots (up to 4 shown at bottom right)
    var dots = min(self.cycles, 4)
    var done_in_cycle = self.completed % self.cycles
    if self.completed > 0 && done_in_cycle == 0 && self.phase == "long_break"
      done_in_cycle = dots
    end
    var i = 0
    while i < dots
      var dx = 39 + (i * 3)
      var dcol = (i < done_in_cycle) ? 0x00FF55 : 0x222222
      rect_fill(dx, 10, 2, 2, dcol)
      i += 1
    end

    # Bottom 1px progress bar (y = 15)
    var w = width()
    rect_fill(0, 15, w, 1, 0x1A1A1A)
    if self.total_sec > 0
      var elapsed = self.total_sec - self.remaining_sec
      var bar_w = int((elapsed * w) / self.total_sec)
      if bar_w > w bar_w = w end
      if bar_w > 0
        rect_fill(0, 15, bar_w, 1, col)
      end
    end
  end
end

return Pomodoro()
