// GrizzWorks server - zero dependencies, runs on plain Node 18+.
//   * serves the web app from /public
//   * shares the data model from /shared with the browser
//   * exposes a small REST API over a JSON-file database
//   * document workflow ops (send / accept / receive / record / void …)
//   * pushes live updates over Server-Sent Events so every screen stays in sync
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { networkInterfaces } from 'node:os';
import { randomUUID } from 'node:crypto';
import * as db from './lib/db.js';
import * as sse from './lib/sse.js';
import { collections, collectionByName } from './shared/schema.js';
import { isMoneyCollection, isMoneyEvent, redactSnapshot, sanitizeSettings, sha256Hex } from './shared/gate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');
const SHARED_DIR = join(__dirname, 'shared');

const PORT = Number(process.env.PORT) || 4321;
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

db.load();
db.onChange((event) => {
  // Settings events carry the whole settings object — strip the PIN hash
  // before it can reach any client, then broadcast (per-client money filter
  // decides who sees money events).
  const safe = event.settings ? { ...event, settings: sanitizeSettings(event.settings) } : event;
  sse.broadcast(safe);
});

// ---- admin PIN sessions -----------------------------------------------------
// Valid unlock tokens live in memory only: a server restart re-locks every
// screen (each one asks for the PIN once more). That is deliberate.
const sessions = new Set();

const pinHash = () => db.get().settings.adminPinHash || '';
function sessionToken(req) {
  const header = req.headers['x-grizzworks-token'];
  return typeof header === 'string' && header ? header : null;
}
function isUnlocked(req) {
  if (!pinHash()) return true; // no PIN set → money is open to the network
  const token = sessionToken(req) || new URL(req.url, 'http://x').searchParams.get('token');
  return Boolean(token && sessions.has(token));
}
const LOCKED_MSG = 'Money is locked — enter the admin PIN first.';
const moneyBlocked = (req, name) => pinHash() && !isUnlocked(req) && isMoneyCollection(name);

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function actorFrom(req) {
  const header = req.headers['x-actor'];
  return header ? decodeURIComponent(String(header)) : 'unknown';
}

async function serveStatic(res, root, urlPath) {
  // Resolve safely inside root; reject traversal attempts.
  const rel = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(root, rel);
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  if (filePath !== root && !filePath.startsWith(rootWithSep)) {
    return json(res, 403, { error: 'Forbidden' });
  }
  let target = filePath;
  try {
    const info = await stat(target);
    if (info.isDirectory()) target = join(target, 'index.html');
  } catch {
    return false; // caller may try a fallback
  }
  try {
    const data = await readFile(target);
    const type = MIME[extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

// A browser page served from ANY other origin could otherwise fire state-
// changing requests at this server (the classic local-server CSRF hole). All
// API traffic goes to 127.0.0.1/<LAN-ip>, so any request that arrives with an
// Origin header pointing elsewhere is hostile — drop it. Scripts/curl send no
// Origin and are unaffected, as are the app's own same-origin requests.
function isSameOrigin(origin, host) {
  try {
    return new URL(origin).host === String(host || '').toLowerCase();
  } catch {
    return false;
  }
}

async function handleApi(req, res, url) {
  if (req.headers.origin && !isSameOrigin(req.headers.origin, req.headers.host)) {
    return json(res, 403, { error: 'Cross-origin requests are blocked.' });
  }
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const seg = parts.slice(1);
  const method = req.method.toUpperCase();

  // POST /api/unlock {pin} or {token} -> session token for money access
  if (seg[0] === 'unlock' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    if (!pinHash()) return json(res, 400, { error: 'No admin PIN is set.' });
    let ok = false;
    if (body && typeof body.token === 'string' && sessions.has(body.token)) ok = true;
    else if (body && typeof body.pin === 'string') ok = (await sha256Hex(body.pin)) === pinHash();
    if (!ok) return json(res, 403, { error: 'Wrong PIN.' });
    const token = randomUUID();
    sessions.add(token);
    return json(res, 200, { ok: true, token });
  }

  // POST /api/lock -> drop this screen's money session (header token)
  if (seg[0] === 'lock' && method === 'POST') {
    const token = sessionToken(req);
    if (token) sessions.delete(token);
    return json(res, 200, { ok: true });
  }

  // GET /api/state  -> full snapshot (redacted while the money gate is locked)
  if (seg[0] === 'state' && method === 'GET') {
    const snap = redactSnapshot(db.snapshot(), isUnlocked(req));
    return json(res, 200, { ...snap, clients: sse.clientCount() });
  }

  // GET /api/events -> SSE stream (locked clients never receive money events)
  if (seg[0] === 'events' && method === 'GET') {
    const unlocked = isUnlocked(req);
    sse.addClient(res, unlocked ? {} : { filter: (event) => !isMoneyEvent(event) });
    return;
  }

  // GET /api/export -> download the whole database
  if (seg[0] === 'export' && method === 'GET') {
    if (!isUnlocked(req)) return json(res, 403, { error: 'Money is locked — unlock first, or back up by copying the data file.' });
    const data = JSON.stringify(db.get(), null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="grizzworks-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      'Content-Length': Buffer.byteLength(data),
    });
    res.end(data);
    return;
  }

  // POST /api/import -> replace the whole database
  if (seg[0] === 'import' && method === 'POST') {
    if (!isUnlocked(req)) return json(res, 403, { error: LOCKED_MSG });
    try {
      const body = await readBody(req);
      if (!body || typeof body !== 'object') throw new Error('Bad payload');
      db.replaceAll(body, actorFrom(req));
      sse.broadcast({ type: 'reload' });
      return json(res, 200, { ok: true });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  // POST /api/clear -> empty every collection, keep settings (hand-off / start clean)
  if (seg[0] === 'clear' && method === 'POST') {
    if (!isUnlocked(req)) return json(res, 403, { error: LOCKED_MSG });
    db.clear(actorFrom(req));
    sse.broadcast({ type: 'reload' });
    return json(res, 200, { ok: true });
  }

  // Settings: PATCH /api/settings (guarded while locked so the PIN cannot be
  // unset by someone who has not unlocked)
  if (seg[0] === 'settings') {
    if (method === 'PATCH' || method === 'PUT') {
      if (!isUnlocked(req)) return json(res, 403, { error: 'Unlock with the admin PIN to change settings.' });
      const body = await readBody(req).catch((e) => e);
      if (body instanceof Error) return json(res, 400, { error: body.message });
      return json(res, 200, sanitizeSettings(db.updateSettings(body, actorFrom(req))));
    }
    return json(res, 405, { error: 'Method not allowed' });
  }

  const collectionName = seg[0];
  if (!collectionByName[collectionName]) {
    return json(res, 404, { error: `Unknown collection "${collectionName}"` });
  }

  // GET /api/:collection
  if (seg.length === 1 && method === 'GET') {
    if (moneyBlocked(req, collectionName)) return json(res, 200, []);
    return json(res, 200, db.get()[collectionName]);
  }

  // POST /api/:collection
  if (seg.length === 1 && method === 'POST') {
    if (moneyBlocked(req, collectionName)) return json(res, 403, { error: LOCKED_MSG });
    const body = await readBody(req).catch((e) => e);
    if (body instanceof Error) return json(res, 400, { error: body.message });
    try {
      return json(res, 201, db.create(collectionName, body, actorFrom(req)));
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  // /api/:collection/:id
  if (seg.length === 2) {
    const id = seg[1];
    if (moneyBlocked(req, collectionName) && method !== 'GET') return json(res, 403, { error: LOCKED_MSG });
    if (method === 'PATCH' || method === 'PUT') {
      const body = await readBody(req).catch((e) => e);
      if (body instanceof Error) return json(res, 400, { error: body.message });
      try {
        const updated = db.update(collectionName, id, body, actorFrom(req));
        return updated ? json(res, 200, updated) : json(res, 404, { error: 'Not found' });
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
    }
    if (method === 'DELETE') {
      try {
        const removed = db.remove(collectionName, id, actorFrom(req));
        return removed ? json(res, 200, { ok: true, item: removed }) : json(res, 404, { error: 'Not found' });
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
    }
    if (method === 'GET') {
      if (moneyBlocked(req, collectionName)) return json(res, 404, { error: 'Not found' });
      const item = db.get()[collectionName].find((r) => r.id === id);
      return item ? json(res, 200, item) : json(res, 404, { error: 'Not found' });
    }
  }

  // /api/:collection/:id/op/:action — document workflow
  //   (send, accept, decline, order, receive, record, close, void)
  if (seg.length === 4 && seg[2] === 'op' && method === 'POST') {
    if (moneyBlocked(req, collectionName)) return json(res, 403, { error: LOCKED_MSG });
    const body = await readBody(req).catch((e) => e);
    if (body instanceof Error) return json(res, 400, { error: body.message });
    try {
      const result = db.op(collectionName, seg[1], seg[3], body, actorFrom(req));
      return result ? json(res, 200, result) : json(res, 404, { error: 'Not found' });
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
  }

  return json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (url.pathname.startsWith('/api/')) {
      return await handleApi(req, res, url);
    }

    if (url.pathname.startsWith('/shared/')) {
      const ok = await serveStatic(res, SHARED_DIR, url.pathname.replace(/^\/shared\//, ''));
      if (ok) return;
      return json(res, 404, { error: 'Not found' });
    }

    // Friendly alias for the wall board.
    if (url.pathname === '/display' || url.pathname === '/display/') {
      const ok = await serveStatic(res, PUBLIC_DIR, '/display.html');
      if (ok) return;
    }

    // Static app. Directories resolve to index.html; unknown paths fall back
    // to the SPA shell so deep links like /display keep working.
    const ok = await serveStatic(res, PUBLIC_DIR, url.pathname);
    if (ok) return;
    const shell = await serveStatic(res, PUBLIC_DIR, '/index.html');
    if (shell) return;
    return json(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
  }
});

function lanAddresses() {
  const out = [];
  const nets = networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  const total = collections.reduce((n, c) => n + (db.get()[c.name]?.length || 0), 0);
  console.log('');
  console.log('  GrizzWorks — the mini-ERP for shops that hate subscriptions');
  console.log('  ─────────────────────────────────────────────');
  console.log(`  Local:      http://localhost:${PORT}`);
  for (const ip of lanAddresses()) {
    console.log(`  Network:    http://${ip}:${PORT}`);
    console.log(`  Wall TV:    http://${ip}:${PORT}/display`);
  }
  console.log('');
  console.log(`  Records loaded: ${total} across ${collections.length} collections`);
  console.log('  Press Ctrl+C to stop');
  console.log('');
});

const shutdown = () => {
  console.log('\n[server] saving and shutting down...');
  try {
    db.persistNow();
  } catch (err) {
    console.error('[server] failed to persist', err);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
