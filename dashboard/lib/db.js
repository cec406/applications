// Server-side database: a JSON file on disk with atomic writes and an
// in-memory cache. All the record/document/money logic lives in the shared
// engine (shared/records.js + shared/erp.js) so the browser demo mode runs
// the exact same rules — this file is the persistence + event wrapper.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collections } from '../shared/schema.js';
import { makeEngine } from '../shared/records.js';
import { buildSeed } from '../shared/seed.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '..', 'data');
const DB_PATH = process.env.DATA_FILE || join(DATA_DIR, 'db.json');

let db = null;
let writeTimer = null;
let engine = null;
const listeners = new Set();

export const ALLOWED = new Set(collections.map((c) => c.name));

function ensureDir() {
  // The directory that will hold the data file — which is whichever folder
  // DATA_FILE points into, NOT always the default data/. (Custom data paths
  // are the recommended safe-update setup, so getting this wrong crashes every
  // fresh install that uses one.)
  const dir = dirname(DB_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function broadcast(event) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (err) {
      console.error('[db] listener error', err);
    }
  }
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function schedulePersist() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(persistNow, 60);
}

export function persistNow() {
  ensureDir();
  db.meta = { ...db.meta, version: 2, updatedAt: new Date().toISOString() };
  const tmp = `${DB_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(db, null, 2));
  renameSync(tmp, DB_PATH);
}

// One engine per process. Constructing it runs ensureShape + the catch-up
// reconciler (chart of accounts seed, posting of unposted documents).
function ensureEngine() {
  if (engine) return engine;
  engine = makeEngine(db, {
    actorDefault: 'unknown',
    afterMutation: schedulePersist,
    onExtras: (extras) => {
      // Payments and goods receipts also change the linked invoice/bill/part —
      // broadcast those records so every connected screen stays current.
      for (const extra of extras) {
        if (!extra?.item) continue;
        broadcast({ type: 'update', collection: extra.collection, item: extra.item });
      }
    },
  });
  engine.setEmitter((event) => broadcast(event));
  return engine;
}

export function load() {
  try {
    db = JSON.parse(readFileSync(DB_PATH, 'utf8'));
  } catch {
    db = buildSeed();
    console.log(`[db] seeded new database at ${DB_PATH}`);
  }
  ensureEngine();
  persistNow();
  return db;
}

export function get() {
  return db;
}

export function create(collectionName, input, actor) {
  return ensureEngine().create(collectionName, input, actor);
}

export function update(collectionName, id, patch, actor) {
  return ensureEngine().update(collectionName, id, patch, actor);
}

export function remove(collectionName, id, actor) {
  return ensureEngine().remove(collectionName, id, actor);
}

// Document workflow: send / accept / decline / order / receive / record / void.
export function op(collectionName, id, action, payload, actor) {
  return ensureEngine().op(collectionName, id, action, payload || {}, actor);
}

export function updateSettings(patch, actor) {
  return ensureEngine().updateSettings(patch, actor);
}

// Hand-off helper: empty every collection but keep settings (shop name, kiosk
// config) and the activity log so the next owner starts with a clean board.
export function clear(actor) {
  const out = ensureEngine().clear();
  persistNow();
  return out;
}

export function replaceAll(incoming, actor) {
  const out = ensureEngine().replaceAll(incoming, actor);
  persistNow();
  return out;
}

export function snapshot() {
  return {
    collections: Object.fromEntries(collections.map((c) => [c.name, db[c.name]])),
    settings: db.settings,
    activity: db.activity.slice(0, 50),
    meta: db.meta,
    serverTime: new Date().toISOString(),
  };
}
