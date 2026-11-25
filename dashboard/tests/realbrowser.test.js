// REAL-browser tests. The DOM-stub suite (browser.test.js) parses and boots
// every module, but a stub cannot click, lay out CSS or surface console
// errors — and a shipping regression (empty sidebar nav) once passed the
// stub suite while breaking every real screen. These tests drive the actual
// Edge/Chrome installed on the machine via puppeteer-core and assert the
// app behaves like the product: nav renders, hamburger works, documents
// flow end to end, and the console stays clean.
//
// Skips automatically when no Chromium browser is installed (CI containers).
// Run with the rest:  npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

// puppeteer-core is an optional dev dependency (npm install). When it or a
// Chromium browser isn't available, these tests skip cleanly — the rest of
// the suite still gates every release.
let puppeteer = null;
try {
  puppeteer = (await import('puppeteer-core')).default;
} catch {
  /* dev dependency not installed — real-browser tests will skip */
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PORT = 4401;
const DEMO_PORT = 4402;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DEMO_ORIGIN = `http://127.0.0.1:${DEMO_PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const candidates = [
    process.env.GRIZZWORKS_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

const BROWSER = findBrowser();
const canRun = Boolean(BROWSER && puppeteer);
const SKIP_REASON = 'needs puppeteer-core (run: npm install) and an installed Edge/Chrome';

function startServer() {
  const dataDir = mkdtempSync(join(tmpdir(), 'grizzworks-real-'));
  const child = spawn(process.execPath, [join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: join(dataDir, 'db.json') },
    stdio: 'ignore',
  });
  const stop = () => {
    child.kill('SIGTERM');
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  return { child, stop };
}

// The GitHub-Pages shape: a dumb static file server with no /api — the app
// must fall back to browser-demo mode and run entirely client-side.
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
function startStatic() {
  const server = http.createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const rel = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
      let file = join(ROOT, 'public', rel);
      if (!existsSync(file) || !statSync(file).isFile()) file = join(ROOT, rel);
      if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end('nope'); return; }
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(await readFileSync(file));
    } catch {
      res.writeHead(500); res.end();
    }
  });
  return new Promise((resolve) => server.listen(DEMO_PORT, '127.0.0.1', () => resolve(server)));
}

async function launch() {
  return puppeteer.launch({
    executablePath: BROWSER,
    headless: true,
    args: ['--no-first-run', '--disable-gpu', '--disable-dev-shm-usage'],
  });
}

function watchErrors(page, errors) {
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e?.message || e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    const url = (m.location() && m.location().url) || '';
    // Expected, by design: on a static host the mode detector probes /api/state
    // and gets a 404 — that is how the app decides to run as a demo.
    if (/404/.test(text) && /\/api\/state/.test(url)) return;
    errors.push('console: ' + text + (url ? ` (${url})` : ''));
  });
}

async function waitForText(page, text, timeout = 15000) {
  try {
    await page.waitForFunction(
      (t) => document.body && document.body.innerText.includes(t),
      { timeout },
      text,
    );
  } catch (err) {
    const body = await page.evaluate(() => (document.body ? document.body.innerText.slice(0, 600) : '<no body>'));
    throw new Error(`"${text}" never appeared. Page text: ${JSON.stringify(body)}`);
  }
}

async function clickByText(page, selector, text) {
  const ok = await page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((e) => (e.innerText || e.textContent || '').trim().includes(t));
    if (!el) return false;
    el.click();
    return true;
  }, selector, text);
  assert.ok(ok, `found a "${selector}" containing "${text}"`);
}

// Click a button inside the table row that mentions rowText (scoped actions,
// so "Pay" hits the right invoice, not another one that also has a Pay button).
async function clickInRowByText(page, rowText, selector, buttonText) {
  const ok = await page.evaluate((rt, sel, bt) => {
    const row = [...document.querySelectorAll('tr')].find((r) => (r.innerText || '').includes(rt));
    if (!row) return false;
    const btn = [...row.querySelectorAll(sel)].find((b) => (b.innerText || '').trim().includes(bt));
    if (!btn) return false;
    btn.click();
    return true;
  }, rowText, selector, buttonText);
  assert.ok(ok, `the "${rowText}" row has a "${selector}" containing "${buttonText}"`);
}

const NAV_ITEMS_MIN = 12; // grouped nav across 19 collections minus system ones

// ---- server mode: the whole product, clicked like a user would -------------
test('real browser (server mode): nav renders, hamburger works, invoice flows end to end, console clean', { skip: !canRun && SKIP_REASON }, async (t) => {
  const { stop } = startServer();
  t.after(stop);
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${ORIGIN}/api/state`); if (r.ok) break; } catch { /* retry */ }
    await sleep(100);
  }

  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  watchErrors(page, errors);
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(ORIGIN, { waitUntil: 'domcontentloaded' });

  // The app boots with the full sidebar (this is the regression test: an
  // earlier release shipped an EMPTY nav that passed the stub suite).
  await waitForText(page, 'Open Work Orders');
  const navCount = await page.$$eval('.nav-item', (els) => els.length);
  assert.ok(navCount >= NAV_ITEMS_MIN, `sidebar renders the full nav (${navCount} items)`);

  // Hamburger: at tablet width the menu button appears and opens the drawer.
  await page.setViewport({ width: 820, height: 900 });
  await sleep(150);
  const visibleMenuBtn = await page.$eval('.menu-btn', (el) => getComputedStyle(el).display !== 'none');
  assert.ok(visibleMenuBtn, 'hamburger visible at tablet width');
  await page.click('.menu-btn');
  await sleep(150);
  assert.ok(await page.$eval('#sidebar', (el) => el.classList.contains('open')), 'hamburger opens the sidebar');
  const navVisible = await page.$eval('.nav-item', (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  assert.ok(navVisible, 'nav items are actually visible in the opened drawer');
  await page.click('.menu-btn');
  await sleep(150);
  assert.ok(await page.$eval('#sidebar', (el) => !el.classList.contains('open')), 'hamburger closes the sidebar');
  await page.setViewport({ width: 1280, height: 900 });

  // "New" menu has items and opens a real form.
  await clickByText(page, '#topbar button', 'New');
  await sleep(150);
  const popoverItems = await page.$$eval('.popover-item', (els) => els.length);
  assert.ok(popoverItems >= 12, `New menu lists the collections (${popoverItems})`);
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.body.click());
  await sleep(100);

  // Invoices: the money view renders seeded documents.
  await page.evaluate(() => { location.hash = '#/invoices'; });
  await waitForText(page, 'Outstanding');
  await waitForText(page, 'INV-1001');

  // Create an invoice through the real document form (labor line).
  await clickByText(page, 'button', 'New Invoice');
  await page.waitForSelector('.doc-dialog', { timeout: 5000 });
  await clickByText(page, '.lines-addbar button', 'Labor line');
  await page.waitForSelector('.lines-row', { timeout: 5000 });
  await page.type('.lines-row .lr-desc input', 'Real-browser warranty check');
  const totalsBefore = await page.$eval('.lines-totals', (el) => el.innerText);
  assert.ok(totalsBefore.includes('$'), 'line editor shows live totals');
  await clickByText(page, '.doc-dialog button', 'Create Invoice');
  await page.waitForFunction(() => !document.querySelector('.doc-dialog'), { timeout: 10000 });
  const draftNumber = await page.evaluate(() => {
    const row = [...document.querySelectorAll('tbody tr')].map((r) => r.innerText).find((t) => t.includes('Draft'));
    const m = row && row.match(/INV-\d+/);
    return m ? m[0] : null;
  });
  assert.ok(draftNumber, `the new draft invoice appears in the table (${draftNumber})`);

  // Send it → status flips to Sent (assert row state, not transient toasts).
  await clickInRowByText(page, draftNumber, '.mini-btn', 'Send');
  await page.waitForFunction(
    (n) => [...document.querySelectorAll('tbody tr')].some((tr) => tr.innerText.includes(n) && tr.innerText.includes('Sent')),
    { timeout: 10000 }, draftNumber,
  );

  // Pay it → Paid.
  await clickInRowByText(page, draftNumber, '.mini-btn', 'Pay');
  await page.waitForSelector('.dialog.small', { timeout: 5000 });
  await clickByText(page, '.dialog.small button', 'Save Payment');
  await page.waitForFunction(
    (n) => [...document.querySelectorAll('tbody tr')].some((tr) => tr.innerText.includes(n) && tr.innerText.includes('Paid')),
    { timeout: 10000 }, draftNumber,
  );

  // Reports render off the real ledger.
  await page.evaluate(() => { location.hash = '#/reports'; });
  await waitForText(page, 'Profit & Loss');
  await clickByText(page, '.reports-tabs button', 'Job Costing');
  await waitForText(page, 'Big Sky fleet maintenance contract');

  // Settings shows the PIN card and backup controls.
  await page.evaluate(() => { location.hash = '#/settings'; });
  await waitForText(page, 'Admin PIN (money access)');

  assert.equal(errors.length, 0, `console stayed clean: ${errors.join(' | ')}`);
});

// ---- demo mode: static hosting shape, no server, still fully interactive ---
test('real browser (demo mode): static site boots, seeds, dismisses the intro, hamburger works', { skip: !canRun && SKIP_REASON }, async (t) => {
  const server = await startStatic();
  t.after(() => new Promise((r) => server.close(r)));
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  watchErrors(page, errors);
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(DEMO_ORIGIN, { waitUntil: 'domcontentloaded' });

  await waitForText(page, 'Start exploring', 20000);
  const navCount = await page.$$eval('.nav-item', (els) => els.length);
  assert.ok(navCount >= NAV_ITEMS_MIN, `demo sidebar renders the full nav (${navCount} items)`);
  await clickByText(page, 'button', 'Start exploring');

  await waitForText(page, 'Outstanding (AR)');
  const connLabel = await page.$eval('#conn-label', (el) => el.textContent.trim());
  assert.equal(connLabel, 'Demo', 'demo badge shown in the connection status');

  // Hamburger at tablet width.
  await page.setViewport({ width: 820, height: 900 });
  await sleep(150);
  await page.click('.menu-btn');
  await sleep(150);
  assert.ok(await page.$eval('#sidebar', (el) => el.classList.contains('open')), 'demo hamburger opens the sidebar');
  await page.setViewport({ width: 1280, height: 900 });

  // Money views work in the demo (same engine, locally gated).
  await page.evaluate(() => { location.hash = '#/invoices'; });
  await waitForText(page, 'INV-1001');
  await page.evaluate(() => { location.hash = '#/reports'; });
  await waitForText(page, 'Profit & Loss');

  assert.equal(errors.length, 0, `console stayed clean: ${errors.join(' | ')}`);
});