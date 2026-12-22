// Family dashboard server: serves the built dashboard and a small JSON API on one port, so the
// frame only ever talks to this one origin and never sees a token or a calendar address.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadScreens } from './config.js';
import { createHA } from './ha.js';
import { createDashboard, createStore, dailyReset } from './dashboard.js';
import { photoFile } from './photos.js';
import { loadScreenModule } from './screen-module.js';

const PORT = +(process.env.PORT || 8080);
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || '/app/public');

const configs = loadScreens();
const ha = createHA(configs.get('default').homeAssistant);
const store = createStore();

// Each screen gets its own dashboard, so its calendars, devices and actions stay its own.
const screens = new Map();
for (const [id, cfg] of configs) {
  const dash = createDashboard(cfg, ha, store);
  const mod = await loadScreenModule(cfg, ha);
  let building = null;
  screens.set(id, {
    cfg,
    dash,
    mod,
    // Single in-flight build shared by concurrent requests (the frame plus any browser).
    data() {
      if (!building) {
        // If a module's transform fails the request fails: it may be what removes private details.
        building = dash.build().then((d) => mod.transform(d)).finally(() => { building = null; });
      }
      return building;
    },
    actions: {
      '/api/device': dash.setDevice,
      '/api/climate': dash.setClimate,
      '/api/media': dash.setMedia,
      '/api/scene': dash.scene,
      '/api/chore': dash.chore,
      '/api/stars': dash.setStars,
      '/api/grocery': dash.grocery,
      '/api/event': dash.addEvent,
    },
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webp': 'image/webp',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}
function json(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  let file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  let data;
  try { data = await fs.readFile(file); } catch {
    file = path.join(PUBLIC_DIR, 'index.html');
    try { data = await fs.readFile(file); } catch { return send(res, 404, 'Not found'); }
  }
  const ext = path.extname(file);
  // Vite's hashed assets never change; everything else is revalidated so a rebuild shows up at once.
  const cache = rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  send(res, 200, data, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cache });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = url.pathname;
  let screen = screens.get('default');
  try {
    if (p === '/healthz') return json(res, 200, { ok: true });

    // salon.lab.seavy.dev opens the "salon" screen: the first part of the domain picks it.
    if (p === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      const name = (req.headers.host || '').split('.')[0].toLowerCase();
      if (name !== 'default' && screens.has(name)) return send(res, 302, '', { Location: `/s/${name}/${url.search}`, 'Cache-Control': 'no-store' });
    }

    // /s/<id>/… is another screen; the rest of the path means the same as it does at the root.
    const m = p.match(/^\/s\/([^/]*)(\/.*)?$/);
    if (m) {
      screen = screens.get(m[1]);
      if (!screen) return send(res, 404, `No screen called "${m[1].replace(/[^\w-]/g, '')}". Add it under "screens" in config.json and restart.`, { 'Content-Type': 'text/plain; charset=utf-8' });
      if (!m[2]) return send(res, 302, '', { Location: `/s/${m[1]}/` });
      p = m[2];
    }
    const { cfg, actions, mod } = screen;

    if (p === '/api/data' && req.method === 'GET') return json(res, 200, await screen.data());

    // Extra endpoints from server/screens/<id>.js
    if (p.startsWith('/api/screen/')) {
      const name = p.slice('/api/screen/'.length);
      const table = req.method === 'GET' ? mod.reads : req.method === 'POST' ? mod.actions : {};
      if (!Object.hasOwn(table, name)) return json(res, 404, { error: 'not found' });
      const out = await table[name](req.method === 'GET' ? Object.fromEntries(url.searchParams) : await readBody(req));
      return json(res, 200, out ?? { ok: true });
    }

    if (actions[p] && req.method === 'POST') {
      const body = await readBody(req);
      const out = await actions[p](body);
      return json(res, 200, out && !Array.isArray(out) && out.id !== undefined ? out : { ok: true });
    }

    if (p.startsWith('/api/camera/') && req.method === 'GET') {
      const entity = decodeURIComponent(p.slice('/api/camera/'.length));
      if (!cfg.cameras.some((c) => (c.entity || c) === entity)) return send(res, 404, 'Unknown camera');
      const img = await ha.image('/api/camera_proxy/' + encodeURIComponent(entity));
      return send(res, 200, img.body, { 'Content-Type': img.type, 'Cache-Control': 'no-store' });
    }

    if (p === '/api/media-art' && req.method === 'GET') {
      const entity = cfg.media && (cfg.media.entity || cfg.media);
      const st = entity && (await ha.states()).get(entity);
      const pic = st && st.attributes && st.attributes.entity_picture;
      if (!pic) return send(res, 404, 'No art');
      const img = pic.startsWith('http') ? await fetchArt(pic) : await ha.image(pic);
      return send(res, 200, img.body, { 'Content-Type': img.type, 'Cache-Control': 'max-age=3600' });
    }

    if (p.startsWith('/api/photo/') && req.method === 'GET') {
      const buf = await photoFile(cfg, p.slice('/api/photo/'.length), url.searchParams.get('w'), url.searchParams.get('h'));
      if (!buf) return send(res, 404, 'Not found');
      return send(res, 200, buf, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' });
    }

    if (p.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, p);
  } catch (e) {
    const status = e.status || 502;
    if (status >= 500) console.warn(`[${req.method} ${url.pathname}]`, e.message);
    return json(res, status, { error: e.message });
  }
});

async function fetchArt(u) {
  const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('art HTTP ' + r.status);
  return { type: r.headers.get('content-type') || 'image/jpeg', body: Buffer.from(await r.arrayBuffer()) };
}

setInterval(() => dailyReset([...screens.values()], ha, store).catch((e) => console.warn('[chores] reset failed:', e.message)), 60 * 1000);

server.listen(PORT, () => {
  const { cfg } = screens.get('default');
  console.log(`family dashboard on :${PORT} · Home Assistant ${ha.enabled ? cfg.homeAssistant.url : 'off'} · ${cfg.people.length} people · screens: ${[...screens.keys()].join(', ')}`);
});
