#!/usr/bin/env python3
"""
Two-way bridge between Session (stayinsession.com) on macOS and MQTT
for the Ulanzi TC002 (AWTRIX NG) and Home Assistant.

- Watches Session's RunningSession state in its Group Container plist.
- Publishes state/remaining/sync JSON to MQTT for TC002 + Home Assistant.
- Subscribes to <mqtt_base>/session_cmd and drives Session via session:/// URLs.
"""

import hashlib
import json
import logging
import os
import plistlib
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import paho.mqtt.client as mqtt

CONFIG_PATH = Path.home() / ".config" / "session-awtrix-bridge" / "config.json"
PLIST_PATH = (
    Path.home()
    / "Library"
    / "Group Containers"
    / "98JSB2MQB3.group.com.philipyoungg.translucent"
    / "Library"
    / "Preferences"
    / "98JSB2MQB3.group.com.philipyoungg.translucent.plist"
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
log = logging.getLogger("session-bridge")

running = True


def handle_signal(signum, frame):
    global running
    log.info("Received signal %s, shutting down...", signum)
    running = False


signal.signal(signal.SIGINT, handle_signal)
signal.signal(signal.SIGTERM, handle_signal)


def load_config() -> dict:
    if not CONFIG_PATH.exists():
        log.error("Config file not found: %s", CONFIG_PATH)
        sys.exit(1)
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        cfg = json.load(f)
    cfg.setdefault("mqtt_host", "192.168.87.148")
    cfg.setdefault("mqtt_port", 1883)
    cfg.setdefault("mqtt_username", "")
    cfg.setdefault("mqtt_password", "")
    cfg.setdefault("mqtt_base", "pomodoro")
    return cfg


def parse_iso_utc(ts: str) -> datetime | None:
    if not ts:
        return None
    try:
        if ts.endswith("Z"):
            ts = ts[:-1] + "+00:00"
        return datetime.fromisoformat(ts).astimezone(timezone.utc)
    except ValueError:
        return None


_last_unknown_state = None


def map_session_state(raw_state: str, prev_phase: str) -> tuple[str, str, bool]:
    global _last_unknown_state
    s = (raw_state or "idle").strip().lower()
    if s in ("session", "work", "working", "focus"):
        _last_unknown_state = None
        return "work", "work", False
    if s in ("session_end", "work_end", "overtime"):
        _last_unknown_state = None
        return "work", "work", True
    if s in ("rest", "break", "short_break", "shortbreak"):
        _last_unknown_state = None
        return "short_break", "short_break", False
    if s in ("rest_end", "break_end", "short_break_end"):
        _last_unknown_state = None
        phase = "long_break" if prev_phase == "long_break" else "short_break"
        return phase, phase, True
    if s in ("long_rest", "long_break", "longbreak"):
        _last_unknown_state = None
        return "long_break", "long_break", False
    if s in ("long_rest_end", "long_break_end"):
        _last_unknown_state = None
        return "long_break", "long_break", True
    if "pause" in s:
        _last_unknown_state = None
        if "rest" in s or "break" in s:
            phase = "long_break" if "long" in s else "short_break"
        elif "session" in s or "work" in s:
            phase = "work"
        else:
            phase = prev_phase or "work"
        return "paused", phase, False
    if s in ("idle", "none", "stopped", ""):
        _last_unknown_state = None
        return "idle", "work", False
    if raw_state != _last_unknown_state:
        log.warning("Unrecognized Session state '%s', treating as work", raw_state)
        _last_unknown_state = raw_state
    return "work", "work", False


_last_read_err = None


def read_running_session(prev_phase: str) -> tuple[str | None, dict | None]:
    global _last_read_err
    if not PLIST_PATH.exists():
        return None, None
    try:
        raw_bytes = PLIST_PATH.read_bytes()
        digest = hashlib.md5(raw_bytes).hexdigest()
        plist_data = plistlib.loads(raw_bytes)
        rs_blob = plist_data.get("RunningSession")
        _last_read_err = None
        if not rs_blob:
            return digest, None
        if isinstance(rs_blob, bytes):
            rs = json.loads(rs_blob.decode("utf-8"))
        elif isinstance(rs_blob, str):
            rs = json.loads(rs_blob)
        else:
            return digest, None
    except Exception as exc:
        err_msg = str(exc)
        if err_msg != _last_read_err:
            log.warning("Failed to read Session plist: %s", err_msg)
            _last_read_err = err_msg
        return None, None

    raw_state = rs.get("state", "idle")
    state, phase, is_overtime = map_session_state(raw_state, prev_phase)
    total_sec = int(rs.get("duration_second") or 0)
    pause_buffer = float(rs.get("pause_buffer") or 0)
    start_dt = parse_iso_utc(rs.get("start_date", ""))
    pause_dt = parse_iso_utc(rs.get("pause_date", ""))
    now_dt = datetime.now(timezone.utc)

    if state in ("work", "short_break", "long_break") and start_dt and total_sec > 0:
        elapsed = (now_dt - start_dt).total_seconds() - pause_buffer
        remaining_sec = int(round(total_sec - elapsed))
    elif state == "paused" and start_dt and pause_dt and total_sec > 0:
        elapsed = (pause_dt - start_dt).total_seconds() - pause_buffer
        remaining_sec = int(round(total_sec - elapsed))
    else:
        remaining_sec = 0

    if remaining_sec < 0:
        is_overtime = True

    title = (rs.get("title") or "").strip()
    project = rs.get("project") or {}
    project_title = (project.get("title") or "").strip()
    if title and title not in ("—", "-", "–"):
        label = title
    elif project_title:
        label = project_title
    else:
        label = "WORK" if phase == "work" else "BREAK"

    # Keep label compact for the 52x16 TC002 matrix
    label = label[:10]

    return digest, {
        "source": "session",
        "raw_state": raw_state,
        "state": state,
        "phase": phase,
        "overtime": is_overtime,
        "remaining_sec": remaining_sec,
        "total_sec": total_sec,
        "label": label,
    }


def format_mmss(sec: int) -> str:
    sec = int(sec)
    if sec < 0:
        over = -sec
        return f"+{over // 60:02d}:{over % 60:02d}"
    return f"{sec // 60:02d}:{sec % 60:02d}"


def open_session_url(url: str):
    log.info("Triggering Session URL: %s", url)
    try:
        subprocess.run(["open", "-g", url], check=False)
    except Exception as exc:
        log.error("Failed to open URL %s: %s", url, exc)


def main():
    cfg = load_config()
    base = cfg["mqtt_base"].rstrip("/")
    current_state = {"state": "idle", "phase": "work"}
    last_info = {"data": None}

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="session-awtrix-bridge")
    if cfg.get("mqtt_username"):
        client.username_pw_set(cfg["mqtt_username"], cfg.get("mqtt_password", ""))

    def publish_info(c, info: dict, full: bool = True):
        rem_str = format_mmss(info["remaining_sec"])
        if full:
            c.publish(f"{base}/state", info["state"], retain=True)
        c.publish(f"{base}/remaining", rem_str, retain=True)
        c.publish(f"{base}/sync", json.dumps(info), retain=True)

    def on_connect(c, userdata, flags, reason_code, properties=None):
        if reason_code == 0:
            log.info("Connected to MQTT broker %s:%s", cfg["mqtt_host"], cfg["mqtt_port"])
            c.subscribe(f"{base}/session_cmd")
            c.subscribe(f"{base}/cmd")
            if last_info["data"] is not None:
                publish_info(c, last_info["data"], full=True)
        else:
            log.error("MQTT connection failed: %s", reason_code)

    def on_message(c, userdata, msg):
        cmd = msg.payload.decode("utf-8", errors="ignore").strip().lower()
        log.info("Received MQTT command on %s: %s", msg.topic, cmd)
        st = current_state.get("state", "idle")
        if cmd == "toggle":
            if st == "idle":
                open_session_url("session:///start-previous")
            else:
                open_session_url("session:///pause")
        elif cmd == "start":
            open_session_url("session:///start-previous")
        elif cmd == "pause":
            open_session_url("session:///pause")
        elif cmd in ("finish", "skip"):
            phase = current_state.get("phase", "work")
            open_session_url("session:///finish")
            if st != "idle" and phase == "work":
                time.sleep(0.5)
                open_session_url("session:///break")
        elif cmd in ("break", "short_break", "long_break"):
            open_session_url("session:///break")
        elif cmd in ("reset", "abandon", "stop"):
            open_session_url("session:///abandon")

    client.on_connect = on_connect
    client.on_message = on_message
    client.reconnect_delay_set(min_delay=2, max_delay=30)
    client.connect_async(cfg["mqtt_host"], int(cfg["mqtt_port"]), keepalive=60)
    client.loop_start()

    last_digest = None
    last_published_state = None
    last_periodic_pub = 0.0
    prev_phase = "work"

    log.info("Watching Session plist: %s", PLIST_PATH)

    try:
        while running:
            digest, info = read_running_session(prev_phase)
            now = time.monotonic()

            if info is not None:
                prev_phase = info["phase"]
                current_state["state"] = info["state"]
                current_state["phase"] = info["phase"]
                last_info["data"] = info

                changed = (digest != last_digest) or (info["state"] != last_published_state)
                periodic_due = (
                    info["state"] in ("work", "short_break", "long_break")
                    and (now - last_periodic_pub) >= 15.0
                )

                if changed:
                    last_digest = digest
                    last_published_state = info["state"]
                    last_periodic_pub = now
                    rem_str = format_mmss(info["remaining_sec"])
                    log.info(
                        "Session change -> state=%s raw=%s remaining=%s label=%s",
                        info["state"],
                        info["raw_state"],
                        rem_str,
                        info["label"],
                    )
                    publish_info(client, info, full=True)
                elif periodic_due:
                    last_periodic_pub = now
                    publish_info(client, info, full=False)

            time.sleep(0.5)
    finally:
        client.loop_stop()
        client.disconnect()
        log.info("Bridge stopped.")


if __name__ == "__main__":
    main()
