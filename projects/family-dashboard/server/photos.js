// Photos from a folder (e.g. a read-only NAS share), resized on this server so the frame's
// 1 GB WebView never decodes a 12-megapixel original.
//
// Folder layout drives the captions: photos/<album>/<file>.jpg
//   - the album name becomes the place line and groups portrait photos into pairs
//   - an album named after a person id ("jeremy") credits that person
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import exifReader from 'exif-reader';

const EXT = /\.(jpe?g|png|webp)$/i; // HEIC: sharp's prebuilt binaries can't decode it
const MAX_PHOTOS = 600;
const RESCAN_MS = 30 * 60 * 1000;
const CACHE_DIR = process.env.CACHE_DIR || '/data/cache';

// One index per folder and set of people: screens can show different folders.
const indexes = new Map(); // key -> { at, list: [{ rel, ...meta }], scanning }

async function walk(dir, base, out) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('@')) continue; // dotfiles, NAS @eaDir etc.
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, base, out);
    else if (EXT.test(e.name)) out.push(path.relative(base, full));
    if (out.length >= MAX_PHOTOS * 4) return;
  }
}

function pretty(album) {
  return album.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function ymd(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

async function describe(dir, rel, peopleIds) {
  const full = path.join(dir, rel);
  const st = await fs.stat(full);
  let date = st.mtime;
  let portrait = false;
  try {
    const m = await sharp(full).metadata();
    const rotated = m.orientation && m.orientation >= 5; // EXIF 5-8 swap width and height
    const w = rotated ? m.height : m.width;
    const h = rotated ? m.width : m.height;
    portrait = h > w;
    if (m.exif) {
      const ex = exifReader(m.exif);
      const taken = (ex.Photo && (ex.Photo.DateTimeOriginal || ex.Photo.DateTimeDigitized)) || (ex.Image && ex.Image.DateTime);
      if (taken instanceof Date && !isNaN(taken)) date = taken;
    }
  } catch {
    // Unreadable metadata: keep the file's date and assume landscape.
  }
  const parts = rel.split(path.sep);
  const album = parts.length > 1 ? parts[0] : '';
  const owner = peopleIds.includes(album.toLowerCase()) ? album.toLowerCase() : 'family';
  return {
    rel,
    o: portrait ? 'p' : 'l',
    date: ymd(date),
    place: owner !== 'family' ? 'Home' : pretty(album) || 'Home',
    from: owner,
    tag: album || ymd(date),
  };
}

async function scan(dir, peopleIds) {
  const files = [];
  await walk(dir, dir, files);
  // Keep a random-ish but stable subset if the folder is huge.
  files.sort();
  const pick = files.length > MAX_PHOTOS
    ? files.filter((_, i) => i % Math.ceil(files.length / MAX_PHOTOS) === 0).slice(0, MAX_PHOTOS)
    : files;
  const list = [];
  for (const rel of pick) {
    try { list.push(await describe(dir, rel, peopleIds)); } catch (e) { console.warn('[photos] skipped', rel, e.message); }
  }
  console.log(`[photos] indexed ${list.length} of ${files.length} photos`);
  return list;
}

export async function listPhotos(cfg) {
  const dir = cfg.photos.dir;
  if (!dir) return [];
  const peopleIds = cfg.people.map((p) => p.id);
  const key = [dir, ...peopleIds].join('|');
  if (!indexes.has(key)) indexes.set(key, { at: 0, list: null, scanning: null });
  const index = indexes.get(key);
  const stale = !index.list || Date.now() - index.at > RESCAN_MS;
  if (stale && !index.scanning) {
    index.scanning = scan(dir, peopleIds)
      .then((list) => { index.at = Date.now(); index.list = list; })
      .catch((e) => console.warn('[photos] scan failed:', e.message))
      .finally(() => { index.scanning = null; });
  }
  if (!index.list && index.scanning) await index.scanning; // first request waits for the first scan
  return (index.list || []).map((p) => ({
    seed: '/api/photo/' + p.rel.split(path.sep).map(encodeURIComponent).join('/'),
    o: p.o, date: p.date, place: p.place, from: p.from, tag: p.tag,
  }));
}

// Returns a resized JPEG for one photo, cached on disk by path, size and modification time.
export async function photoFile(cfg, relUrl, w, h) {
  const dir = path.resolve(cfg.photos.dir);
  const rel = relUrl.split('/').map(decodeURIComponent).join(path.sep);
  const full = path.resolve(dir, rel);
  if (!full.startsWith(dir + path.sep) || !EXT.test(full)) return null; // no path traversal
  let st;
  try { st = await fs.stat(full); } catch { return null; }
  const width = Math.min(Math.max(parseInt(w, 10) || 1600, 64), 1920);
  const height = Math.min(Math.max(parseInt(h, 10) || 1080, 64), 1920);
  const key = crypto.createHash('sha1').update(`${rel}|${st.mtimeMs}|${width}x${height}`).digest('hex');
  const cached = path.join(CACHE_DIR, key + '.jpg');
  try { return await fs.readFile(cached); } catch {}
  const buf = await sharp(full).rotate().resize({ width, height, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  await fs.mkdir(CACHE_DIR, { recursive: true }).catch(() => {});
  await fs.writeFile(cached, buf).catch(() => {});
  return buf;
}
