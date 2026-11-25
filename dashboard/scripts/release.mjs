// Release tooling for GrizzWorks.
//
//   node scripts/release.mjs <version> ["release notes"]
//   e.g.  node scripts/release.mjs 2.1.0 "Adds POS counter mode"
//
// What it does (in order, stopping at the first failure):
//   1. bumps the version in package.json AND shared/schema.js (APP_VERSION,
//      which the in-app About card and update checker read)
//   2. runs the full test suite — a red suite aborts the release
//   3. stages a CLEAN customer copy (no data/, no tests/, no docs/, no dist/)
//   4. zips it to dist/grizzworks-<version>.zip
//   5. writes dist/latest.json — the exact file to upload next to the zip so
//      customers' "Check for updates" button finds it
//
// Rule of the road: the customer's data file (data/db.json) is NEVER in the
// zip, and data-format changes must ship with a catchUp() migration in
// shared/erp.js so old databases heal themselves on first boot.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, mkdirSync, cpSync } from 'node:fs';
import { join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [version, ...notesParts] = process.argv.slice(2);
const notes = notesParts.join(' ') || 'Bug fixes and improvements.';

if (!/^\d+\.\d+\.\d+$/.test(version || '')) {
  console.error('Usage: node scripts/release.mjs <version> ["notes"]   e.g.  node scripts/release.mjs 2.1.0 "Adds POS mode"');
  process.exit(1);
}

const step = (msg) => console.log(`\n▸ ${msg}`);

// ---- 1. version bump (package.json + APP_VERSION) -------------------------
step(`Bumping version to ${version}`);
const pkgPath = join(ROOT, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
pkg.version = version;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

const schemaPath = join(ROOT, 'shared', 'schema.js');
let schema = readFileSync(schemaPath, 'utf8');
if (!/export const APP_VERSION = '[^']*';/.test(schema)) {
  console.error('✖ Could not find APP_VERSION in shared/schema.js — aborting.');
  process.exit(1);
}
schema = schema.replace(/export const APP_VERSION = '[^']*';/, `export const APP_VERSION = '${version}';`);
writeFileSync(schemaPath, schema);

// Cache-busting: the browser caches ES modules by URL, so every release must
// change the ?v= query on every module import — otherwise a customer updating
// via zip keeps running the OLD cached code. The version IS the buster.
{
  const { readdirSync } = await import('node:fs');
  const files = [
    ...readdirSync(join(ROOT, 'public', 'js')).filter((f) => f.endsWith('.js')).map((f) => join(ROOT, 'public', 'js', f)),
    join(ROOT, 'index.html'),
    join(ROOT, 'display.html'),
    join(ROOT, 'public', 'index.html'),
    join(ROOT, 'public', 'display.html'),
  ];
  let touched = 0;
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    const next = src.replace(/\?v=[^'"&\s]+/g, `?v=${version}`);
    if (next !== src) { writeFileSync(file, next); touched++; }
  }
  step(`Cache-busting module imports (?v=${version}) — ${touched} files touched`);
}

// ---- 2. the release gate ---------------------------------------------------
step('Running the test suite (release gate)…');
const test = spawnSync('npm', ['test'], { cwd: ROOT, stdio: 'inherit', shell: true });
if (test.status !== 0) {
  console.error('\n✖ Tests failed — release aborted. Fix the failures, then rerun. (Version is already bumped; that is fine.)');
  process.exit(1);
}

// ---- 3. stage a clean customer copy ----------------------------------------
step('Staging a clean customer copy…');
const dist = join(ROOT, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const stage = join(dist, `grizzworks-${version}`);
const INCLUDE = [
  'server.js', 'package.json', 'Start.bat', 'index.html', 'display.html',
  'lib', 'shared', 'public', 'README.md',
];
for (const name of INCLUDE) {
  const from = join(ROOT, name);
  cpSync(from, join(stage, name), {
    recursive: true,
    filter: (src) => {
      // Belt and braces: the shop's data never ships, wherever it hides.
      if (src.includes(`${sep}data${sep}`) || src.endsWith(`${sep}data`)) return false;
      return true;
    },
  });
}

// ---- 4. zip ----------------------------------------------------------------
step('Packing the zip…');
const zipPath = join(dist, `grizzworks-${version}.zip`);
const ps = spawnSync('powershell', [
  '-NoProfile', '-Command',
  `Compress-Archive -Path '${stage}\\*' -DestinationPath '${zipPath}' -Force`,
], { stdio: 'inherit' });
if (ps.status !== 0) {
  // Non-Windows fallback.
  const zip = spawnSync('zip', ['-r', zipPath, '.'], { cwd: stage, stdio: 'inherit' });
  if (zip.status !== 0) {
    console.error('✖ Could not create the zip (Compress-Archive and zip both failed).');
    process.exit(1);
  }
}

// ---- 5. latest.json (what the in-app update checker reads) ------------------
step('Writing latest.json…');
const latest = {
  version,
  url: `https://grizzlyse.com/downloads/grizzworks-${version}.zip`,
  notes,
  released: new Date().toISOString().slice(0, 10),
};
writeFileSync(join(dist, 'latest.json'), JSON.stringify(latest, null, 2) + '\n');

rmSync(stage, { recursive: true, force: true });

// ---- 6. the website demo bundle (GitHub Pages / any static host) -------------
// The demo is the same app in browser mode: it needs ONLY the static shell,
// the client code and the shared modules. No server, no data, no docs, no
// tests — and never anything private (playbook) or per-shop (data/).
step('Building the static demo bundle → dist/demo/…');
const demo = join(dist, 'demo');
rmSync(demo, { recursive: true, force: true });
mkdirSync(demo, { recursive: true });
for (const name of ['index.html', 'display.html', 'public', 'shared', 'README.md']) {
  cpSync(join(ROOT, name), join(demo, name), { recursive: true });
}
writeFileSync(join(demo, '.nojekyll'), ''); // GitHub Pages: do not run Jekyll

// ---- 7. the Docker bundle (private container deployment) ---------------------
// A drag-and-drop folder: Dockerfile + .dockerignore + compose + GHCR workflow
// + instructions. Drop it next to server.js and it is ready to build locally,
// publish privately on tag, and hand to Docker-capable customers.
step('Building the Docker bundle → dist/docker/…');
const dockerDir = join(dist, 'docker');
rmSync(dockerDir, { recursive: true, force: true });
cpSync(join(ROOT, 'container'), dockerDir, { recursive: true });
const dockerZip = join(dist, `grizzworks-docker-${version}.zip`);
const dockerPs = spawnSync('powershell', [
  '-NoProfile', '-Command',
  `Compress-Archive -Path '${dockerDir}' -DestinationPath '${dockerZip}' -Force`,
], { stdio: 'inherit' });
if (dockerPs.status !== 0) {
  const dzip = spawnSync('zip', ['-r', dockerZip, 'docker'], { cwd: dist, stdio: 'inherit' });
  if (dzip.status !== 0) console.error('⚠ could not zip the Docker bundle (folder still built).');
}

// ---- 8. the Windows zero-install bundle --------------------------------------
// The mainstream buyer runs a Windows shop PC and wants ZERO installs: no Node,
// no terminal. Bundle a portable node.exe next to Start.bat (Start.bat already
// prefers a portable node.exe beside it) so "unzip, double-click, go" is real.
const winZip = join(dist, `grizzworks-windows-${version}.zip`);
const nodeEXE = await fetchPortableNode();
if (nodeEXE) {
  step(`Building the Windows zero-install bundle → ${winZip}`);
  const winStage = join(dist, `grizzworks-windows-${version}`);
  rmSync(winStage, { recursive: true, force: true });
  mkdirSync(winStage, { recursive: true });
  for (const name of INCLUDE) {
    cpSync(join(ROOT, name), join(winStage, name), {
      recursive: true,
      filter: (src) => {
        if (src.includes(`${sep}data${sep}`) || src.endsWith(`${sep}data`)) return false; // never ship shop data
        return true;
      },
    });
  }
  writeFileSync(join(winStage, 'node.exe'), nodeEXE);
  const winPs = spawnSync('powershell', [
    '-NoProfile', '-Command',
    `Compress-Archive -Path '${winStage}\\*' -DestinationPath '${winZip}' -Force`,
  ], { stdio: 'inherit' });
  if (winPs.status !== 0) {
    const lzip = spawnSync('zip', ['-r', winZip, '.'], { cwd: winStage, stdio: 'inherit' });
    if (lzip.status !== 0) { console.error('✖ Could not zip the Windows bundle.'); process.exit(1); }
  }
  rmSync(winStage, { recursive: true, force: true });
}

// Portable Node download: current Windows x64 build from nodejs.org (MIT).
async function fetchPortableNode() {
  try {
    const res = await fetch('https://nodejs.org/dist/index.json');
    const list = await res.json();
    const pick = list.find((v) => v.lts && Number(v.version.replace('v', '').split('.')[0]) >= 22);
    if (!pick) throw new Error('no LTS build ≥ 22 in the index');
    const name = `node-${pick.version}-win-x64.zip`;
    const url = `https://nodejs.org/dist/${pick.version}/${name}`;
    console.log(`    fetching ${url}`);
    const zipRes = await fetch(url);
    if (!zipRes.ok) throw new Error(`HTTP ${zipRes.status} for ${url}`);
    const buf = Buffer.from(await zipRes.arrayBuffer());
    const tmpZip = join(dist, '_node-dl.zip');
    const extractDir = join(dist, '_node-dl');
    writeFileSync(tmpZip, buf);
    rmSync(extractDir, { recursive: true, force: true });
    mkdirSync(extractDir);
    const ex = spawnSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Path '${tmpZip}' -DestinationPath '${extractDir}' -Force`], { stdio: 'ignore' });
    if (ex.status !== 0) throw new Error('Expand-Archive failed');
    const exe = readFileSync(join(extractDir, name.replace('.zip', ''), 'node.exe'));
    rmSync(tmpZip, { recursive: true, force: true });
    rmSync(extractDir, { recursive: true, force: true });
    console.log(`    bundled Node ${pick.version} + Start.bat → zero-install Windows`);
    return exe;
  } catch (err) {
    console.error(`    ⚠ could not bundle portable Node (${err.message}) — the standard zip and demo are unaffected.`);
    return null;
  }
}

// ---- 8. hand-off checklist --------------------------------------------------
console.log(`
✅ Release ${version} is ready in dist/

  WINDOWS BUNDLE    ${winZip || '(not built — portable Node fetch failed; the standard zip works with Node installed)'}
  CUSTOMER ZIP      ${zipPath}
  UPDATE MANIFEST   ${join(dist, 'latest.json')}
  WEBSITE DEMO      ${join(dist, 'demo')}   ← copy these files into the GitHub repo
  DOCKER BUNDLE     ${dockerDir} + grizzworks-docker-${version}.zip
                    ← drag its contents next to server.js, then follow its README
                    (private GHCR image via Actions tag or the push script)

The WINDOWS BUNDLE ships a portable node.exe inside — the customer unzips,
double-clicks Start.bat and it runs. No Node install, no terminal, ever.

To DELIVER the update, pick per customer:
  • Windows PCs (the mainstream): the WINDOWS BUNDLE — email it, or link it
    from grizzlyse.com/downloads/ if it is too big for an email attachment.
  • Website: upload the zip to grizzlyse.com/downloads/ and latest.json to
    grizzlyse.com/grizzworks/ — the in-app "Check for updates" button finds it.
  • Remote session: 5 minutes with Quick Assist — your "with updates" service.
  • Linux/Pi/NAS: the standard CUSTOMER ZIP + the systemd section of the
    README (Node from the OS package manager, or via the Docker image).

To PUBLISH THE DEMO (github.com/<you>/dashboard → Pages):
  1. Replace the repo folder's contents with the contents of dist/demo/
     (delete the old Shopline files first — lib/, data/, docs/, tests/…).
  2. Commit + push. Pages serves the folder as-is (.nojekyll included).
  3. The demo auto-seeds in every visitor's browser and resets from Settings.
`);