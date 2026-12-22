// The desk Pomodoro. The timer itself runs on the TC002 clock or the Mac's Session app; both report
// to Home Assistant over MQTT (guides/tc002-pomodoro-timer.md). This reads those entities and
// presses their buttons, so the frame, the clock and the Mac always show the same session.
const RUNNING = ['work', 'short_break', 'long_break'];
const STALE_MS = 90 * 1000; // "remaining" is re-published every 15 s while a session runs

// "24:45" -> 1485, "+01:12" (overtime) -> -72, anything else -> null
export function parseRemaining(s) {
  const m = /^(\+?)(\d+):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const sec = +m[2] * 60 + +m[3];
  return m[1] ? -sec : sec;
}

export function pomodoroConfig(raw = {}) {
  const device = raw.device || 'tc002_pomodoro';
  return {
    state: `sensor.${device}_state`,
    remaining: `sensor.${device}_remaining`,
    completed: `sensor.${device}_completed_sessions`,
    buttons: {
      toggle: `button.${device}_start_pause`,
      skip: `button.${device}_skip_phase`,
      reset: `button.${device}_reset`,
      ...(raw.buttons || {}),
    },
    minutes: { work: 25, short_break: 5, long_break: 15, ...(raw.minutes || {}) },
    cycles: raw.cycles || 4,
  };
}

export function readPomodoro(cfg, states, now = Date.now()) {
  const idle = { connected: false, state: 'idle', remaining: cfg.minutes.work * 60, total: cfg.minutes.work * 60, completed: 0, cycles: cfg.cycles };
  const s = states && states.get(cfg.state);
  if (!s || ['unavailable', 'unknown'].includes(s.state)) return idle;

  const known = RUNNING.includes(s.state) || s.state === 'paused';
  const state = known ? s.state : 'idle';
  const rem = states.get(cfg.remaining);
  const done = states.get(cfg.completed);
  const completed = (done && parseInt(done.state, 10)) || 0;
  if (state === 'idle') return { ...idle, connected: true, completed };

  let remaining = parseRemaining(rem && rem.state);
  let stale = false;
  if (remaining === null) {
    remaining = idle.remaining;
    stale = true;
  } else if (state !== 'paused') {
    const age = Math.max(0, now - Date.parse(rem.last_updated || 0));
    // A Mac that went to sleep stops reporting. Hold the last known time instead of inventing one.
    if (!(age < STALE_MS)) stale = true;
    else remaining -= Math.round(age / 1000);
  }
  const minutes = cfg.minutes[state] || cfg.minutes.work;
  return { connected: true, state, remaining, total: Math.max(minutes * 60, remaining), completed, cycles: cfg.cycles, stale };
}
