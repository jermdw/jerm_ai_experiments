// Keeps the last good value of a slow source. The first call waits for it; later calls get the
// last value at once and a refresh runs in the background when it is older than its ttl.
// ttl may be a function of the value (live games refresh faster than a quiet day).
export function cached(name, load, ttl, { retryMs = 30000, now = Date.now } = {}) {
  let value = null;
  let okAt = 0;
  let nextAt = 0;
  let running = null;

  function refresh() {
    if (!running) {
      running = load()
        .then((v) => {
          value = v;
          okAt = now();
          nextAt = okAt + (typeof ttl === 'function' ? ttl(v) : ttl);
        })
        .catch((e) => {
          console.warn(`[${name}]`, e.message);
          nextAt = now() + retryMs;
        })
        .finally(() => { running = null; });
    }
    return running;
  }

  return {
    // { value, at }: at is when the value was last read successfully, 0 if it never was.
    async get() {
      if (now() >= nextAt) {
        const p = refresh();
        if (!okAt) await p;
      }
      return { value, at: okAt };
    },
    expire() { nextAt = 0; },
  };
}

export async function getJSON(url, { timeout = 10000 } = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}`);
  return res.json();
}
