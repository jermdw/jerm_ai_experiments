// Home office screen: scores, homelab health and the Pomodoro, on top of the shared calendar and
// weather. The three parts are read together at GET api/screen/office. Each fails on its own, so a
// dead monitor never takes the timer down with it.
import { createSports } from '../sports.js';
import { createHomelab } from '../homelab.js';
import { pomodoroConfig, readPomodoro } from '../pomodoro.js';
import { cached } from '../cached.js';

export default function ({ ha, options }) {
  const sports = createSports(options.sports);
  const homelab = createHomelab(options.homelab);
  const pomo = pomodoroConfig(options.pomodoro);
  const states = cached('office ha', () => ha.states(), 3000, { retryMs: 5000 });

  async function timer() {
    if (!ha.enabled) return readPomodoro(pomo, null);
    const { value, at } = await states.get();
    // Home Assistant unreachable for a while: say so instead of counting down an old session.
    return readPomodoro(pomo, Date.now() - at < 60000 ? value : null);
  }

  return {
    reads: {
      async office() {
        const [s, h, p] = await Promise.all([sports(), homelab(), timer()]);
        return { sports: s, homelab: h, pomodoro: p };
      },
    },
    actions: {
      async timer({ action }) {
        const entity = Object.hasOwn(pomo.buttons, action) && pomo.buttons[action];
        if (!entity) throw Object.assign(new Error('unknown timer action'), { status: 400 });
        await ha.call('button', 'press', { entity_id: entity });
        states.expire();
      },
    },
  };
}
