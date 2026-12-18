// Family dashboard server: serves the built dashboard and a small JSON API on one port, so the
// frame only ever talks to this one origin and never sees a token or a calendar address.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { createHA } from './ha.js';
import { createDashboard } from './dashboard.js';
import { photoFile } from './photos.js';

const PORT = +(process.env.PORT || 8080);
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || '/app/public');

const cfg = loadConfig();
const ha = createHA(cfg.homeAssistant);
const dash = createDashboard(cfg, ha);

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

// Single in-flight build shared by concurrent requests (the frame plus any browser).
let building = null;
function buildOnce() {
  if (!building) building = dash.build().finally(() => { building = null; });
  return building;
}

const ACTIONS = {
  '/api/device': dash.setDevice,
  '/api/climate': dash.setClimate,
  '/api/media': dash.setMedia,
  '/api/scene': dash.scene,
  '/api/chore': dash.chore,
  '/api/stars': dash.setStars,
  '/api/grocery': dash.grocery,
  '/api/event': dash.addEvent,
};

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
  const p = url.pathname;
  try {
    if (p === '/healthz') return json(res, 200, { ok: true });
    if (p === '/api/data' && req.method === 'GET') return json(res, 200, await buildOnce());

    if (ACTIONS[p] && req.method === 'POST') {
      const body = await readBody(req);
      const out = await ACTIONS[p](body);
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
    if (status >= 500) console.warn(`[${req.method} ${p}]`, e.message);
    return json(res, status, { error: e.message });
  }
});

async function fetchArt(u) {
  const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('art HTTP ' + r.status);
  return { type: r.headers.get('content-type') || 'image/jpeg', body: Buffer.from(await r.arrayBuffer()) };
}

setInterval(() => dash.dailyReset().catch((e) => console.warn('[chores] reset failed:', e.message)), 60 * 1000);

server.listen(PORT, () => {
  console.log(`family dashboard on :${PORT} · Home Assistant ${ha.enabled ? cfg.homeAssistant.url : 'off'} · ${cfg.people.length} people`);
});
