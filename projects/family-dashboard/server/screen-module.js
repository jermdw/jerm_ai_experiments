// Optional server code for one screen: server/screens/<id>.js. It can change the data before it is
// sent, and add its own endpoints. A screen without a file just uses the built-in data.
//
//   export default function ({ cfg, ha, options }) {
//     return {
//       async transform(data) { data.extra = { ... }; return data; },   // GET api/data
//       reads:   { scores: async (query) => ({ ... }) },                // GET  api/screen/scores
//       actions: { volume: async (body) => { ... } },                   // POST api/screen/volume
//     };
//   }
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DIR = process.env.SCREENS_DIR || path.join(import.meta.dirname, 'screens');

export async function loadScreenModule(cfg, ha) {
  const file = path.join(DIR, cfg.id + '.js');
  const none = { transform: (d) => d, reads: {}, actions: {} };
  if (!fs.existsSync(file)) return none;
  const create = (await import(pathToFileURL(file))).default;
  return { ...none, ...(await create({ cfg, ha, options: cfg.options })) };
}
