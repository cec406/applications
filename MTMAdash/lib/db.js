// Tiny JSON-file database with an in-memory cache.
// Mutations use a temp-file + rename; this does not guarantee crash durability.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collections, collectionByName, coerceValue, titleOf } from '../shared/schema.js';
import { buildSeed } from '../shared/seed.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '..', 'data');
const DB_PATH = process.env.DATA_FILE || join(DATA_DIR, 'db.json');

let db = null;
let writeTimer = null;
const listeners = new Set();

export const ALLOWED = new Set(collections.map((c) => c.name));

function ensureDir() {
  // The database may live outside the project (DATA_FILE), e.g. on a mounted
  // volume in a container, so create the directory that DB_PATH actually uses.
  const dir = dirname(DB_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

export function load() {
  let raw;
  let missing = false;
  try {
    raw = readFileSync(DB_PATH);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    // An ENOENT read can also mean the path is a dangling symlink.
    try {
      lstatSync(DB_PATH);
    } catch (statErr) {
      if (statErr.code !== 'ENOENT') throw statErr;
      missing = true;
    }
    if (!missing) throw err;
  }

  if (missing) {
    db = buildSeed();
    ensureDir();
    db.meta = { ...db.meta, version: 1, updatedAt: new Date().toISOString() };
    // Exclusive creation prevents a file appearing after the check from being replaced.
    writeFileSync(DB_PATH, JSON.stringify(db, null, 2), { flag: 'wx' });
    console.log(`[db] seeded new database at ${DB_PATH}`);
  } else {
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      throw new Error('[db] Invalid UTF-8 in database; refusing to overwrite it.');
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Do not include parser errors: their messages can contain database data.
      throw new Error('[db] Invalid JSON in database; refusing to overwrite it.');
    }
    if (!parsed || typeof parsed !== 'object' || Object.getPrototypeOf(parsed) !== Object.prototype) {
      throw new Error('[db] Database root must be a JSON object; refusing to overwrite it.');
    }
    const owns = (key) => Object.prototype.hasOwnProperty.call(parsed, key);
    for (const key of [...collections.map((c) => c.name), 'activity']) {
      if (owns(key) && !Array.isArray(parsed[key])) {
        throw new Error(`[db] Database field ${key} must be an array; refusing to overwrite it.`);
      }
    }
    for (const key of ['settings', 'meta']) {
      const value = parsed[key];
      // Null is accepted as an absent legacy value, as it contains no data to discard.
      if (owns(key) && value !== null && (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)) {
        throw new Error(`[db] Database field ${key} must be an object or null; refusing to overwrite it.`);
      }
    }
    db = parsed;
  }
  // Make sure every collection key exists (forward compatible).
  for (const c of collections) if (!Array.isArray(db[c.name])) db[c.name] = [];
  if (!Array.isArray(db.activity)) db.activity = [];
  if (!db.settings || typeof db.settings !== 'object') db.settings = {};
  if (!db.meta) db.meta = { version: 1 };
  // Backfill denormalized unit names so boards and search stay readable.
  for (const appt of db.appointments) syncUnitName(appt);
  return db;
}

export function get() {
  return db;
}

function schedulePersist() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(persistNow, 60);
}

export function persistNow() {
  ensureDir();
  db.meta = { ...db.meta, version: 1, updatedAt: new Date().toISOString() };
  const tmp = `${DB_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(db, null, 2));
  renameSync(tmp, DB_PATH);
}

const newId = (prefix) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const ID_PREFIX = {
  appointments: 'apt',
  units: 'unit',
  weapons: 'wpn',
  notes: 'note',
  eqtypes: 'eqt',
};

function coerceRecord(collectionName, input, base = {}) {
  const col = collectionByName[collectionName];
  const out = { ...base };
  for (const field of col.fields) {
    if (field.type === 'computed') continue;
    if (!Object.prototype.hasOwnProperty.call(input, field.key)) continue;
    let value = input[field.key];
    // REF fields with resolveByName accept a plain name (e.g. "A/2-1 IN")
    // instead of an id: find the unit by name or create it on the fly.
    if (field.resolveByName && typeof value === 'string' && value.trim()) {
      value = resolveRefByName(field.ref, value.trim());
    }
    out[field.key] = coerceValue(field, value);
  }
  return out;
}

// Find a record in a REF collection by id or by (case-insensitive) name.
function resolveRefByName(refName, raw) {
  const list = db[refName] || [];
  const existing = list.find((r) => r.id === raw)
    || list.find((r) => String(r.name).toLowerCase() === raw.toLowerCase());
  if (existing) return existing.id;
  const refMeta = collectionByName[refName];
  const nameField = refMeta?.primary === 'name' ? 'name' : refMeta?.primary || 'name';
  const created = {
    id: newId(ID_PREFIX[refName] || 'ref'),
    [nameField]: raw,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  list.unshift(created);
  logActivity('system', `Added ${refMeta?.singular.toLowerCase() || refName} "${raw}" (referenced by another record)`);
  return created.id;
}

// Appointments keep a denormalized unitName so boards, search and exports stay
// readable even if the unit roster entry is later deleted or renamed.
function syncUnitName(record) {
  if (!record.unitId) { record.unitName = record.unitName || ''; return record; }
  const unit = (db.units || []).find((u) => u.id === record.unitId);
  if (unit && unit.name !== record.unitName) record.unitName = unit.name;
  return record;
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(event) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (err) {
      console.error('[db] listener error', err);
    }
  }
}

export function logActivity(actor, text) {
  const entry = { id: newId('act'), at: new Date().toISOString(), actor: actor || 'unknown', text };
  db.activity.unshift(entry);
  db.activity = db.activity.slice(0, 300);
  return entry;
}

export function create(collectionName, input, actor) {
  const col = collectionByName[collectionName];
  const record = coerceRecord(collectionName, input, {});
  for (const field of col.fields) {
    if (record[field.key] === undefined && field.default !== undefined) record[field.key] = field.default;
  }
  record.id = newId(ID_PREFIX[collectionName] || 'rec');
  record.createdAt = new Date().toISOString();
  record.updatedAt = record.createdAt;
  if (collectionName === 'appointments') syncUnitName(record);
  db[collectionName].unshift(record);
  const label = titleOf(collectionName, record) || record.id;
  const note = logActivity(actor, `Added ${col.singular.toLowerCase()} "${label}"`);
  schedulePersist();
  emit({ type: 'create', collection: collectionName, item: record, activity: note, actor });
  return record;
}

export function update(collectionName, id, patch, actor) {
  const col = collectionByName[collectionName];
  const record = db[collectionName].find((r) => r.id === id);
  if (!record) return null;
  const merged = coerceRecord(collectionName, patch, record);
  merged.updatedAt = new Date().toISOString();
  Object.assign(record, merged);
  if (collectionName === 'appointments') syncUnitName(record);
  // Renaming a unit keeps existing appointment labels in sync.
  if (collectionName === 'units') {
    for (const appt of db.appointments || []) {
      if (appt.unitId === id && appt.unitName !== record.name) appt.unitName = record.name;
    }
  }
  const label = titleOf(collectionName, record) || record.id;
  const note = logActivity(actor, `Updated ${col.singular.toLowerCase()} "${label}"`);
  schedulePersist();
  emit({ type: 'update', collection: collectionName, item: record, activity: note, actor });
  return record;
}

export function remove(collectionName, id, actor) {
  const col = collectionByName[collectionName];
  const idx = db[collectionName].findIndex((r) => r.id === id);
  if (idx === -1) return null;
  const [record] = db[collectionName].splice(idx, 1);
  const label = titleOf(collectionName, record) || record.id;
  const note = logActivity(actor, `Deleted ${col.singular.toLowerCase()} "${label}"`);
  schedulePersist();
  emit({ type: 'delete', collection: collectionName, item: record, activity: note, actor });
  return record;
}

export function updateSettings(patch, actor) {
  db.settings = { ...db.settings, ...patch };
  const note = logActivity(actor, 'Updated shop settings');
  schedulePersist();
  emit({ type: 'settings', settings: db.settings, activity: note, actor });
  return db.settings;
}

export function replaceAll(incoming, actor) {
  const next = { ...incoming };
  for (const c of collections) {
    if (!Array.isArray(next[c.name])) next[c.name] = [];
  }
  if (!Array.isArray(next.activity)) next.activity = [];
  if (!next.settings || typeof next.settings !== 'object') next.settings = { ...db.settings };
  next.meta = { ...(next.meta || {}), version: 1, restoredAt: new Date().toISOString() };
  db = next;
  logActivity(actor, 'Restored database from backup');
  persistNow();
  emit({ type: 'reload', activity: db.activity[0], actor });
  return db;
}

// Reset to an empty workspace (keeps settings and equipment-type suggestions).
export function wipe(actor) {
  const keepSettings = { ...db.settings };
  const keepTypes = [...(db.eqtypes || [])];
  db = buildSeed();
  db.settings = keepSettings;
  if (keepTypes.length) db.eqtypes = keepTypes;
  logActivity(actor, 'Cleared all data');
  persistNow();
  emit({ type: 'reload', activity: db.activity[0], actor });
  return db;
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
