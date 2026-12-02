// Startup persistence regression tests. Every child uses a disposable DATA_FILE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collections } from '../shared/schema.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODULE_URL = pathToFileURL(join(ROOT, 'lib', 'db.js')).href;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'db-safety-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function loadInChild(dataFile, setup = '') {
  const code = `${setup}\nconst db = await import(${JSON.stringify(MODULE_URL)}); db.load();`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: ROOT,
    env: { ...process.env, DATA_FILE: dataFile },
    encoding: 'utf8',
    timeout: 10000,
  });
}

function output(result) {
  return `${result.stdout || ''}\n${result.stderr || ''}`;
}

test('missing database in a missing parent directory is seeded', (t) => {
  const path = join(scratch(t), 'nested', 'db.json');
  const result = loadInChild(path);
  assert.equal(result.status, 0, output(result));
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(saved && !Array.isArray(saved) && typeof saved === 'object');
  assert.ok(saved.settings && saved.meta);
});

test('older partial object databases still load', (t) => {
  const path = join(scratch(t), 'db.json');
  writeFileSync(path, JSON.stringify({ settings: { shopName: 'Saved Shop' }, marker: 'retained' }));
  const result = loadInChild(path);
  assert.equal(result.status, 0, output(result));
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(saved.settings.shopName, 'Saved Shop');
  assert.equal(saved.marker, 'retained');
});

test('malformed JSON is preserved without logging its contents', (t) => {
  const path = join(scratch(t), 'db.json');
  const original = Buffer.from('{"private":"fixture-secret-do-not-log","bad":}');
  writeFileSync(path, original);
  const result = loadInChild(path);
  assert.notEqual(result.status, 0);
  assert.match(output(result), /Invalid JSON/);
  assert.doesNotMatch(output(result), /fixture-secret-do-not-log/);
  assert.deepEqual(readFileSync(path), original);
});

test('invalid UTF-8 is not silently replaced and saved', (t) => {
  const path = join(scratch(t), 'db.json');
  const original = Buffer.concat([Buffer.from('{"value":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  writeFileSync(path, original);
  const result = loadInChild(path);
  assert.notEqual(result.status, 0);
  assert.match(output(result), /Invalid UTF-8/);
  assert.deepEqual(readFileSync(path), original);
});

test('non-object JSON roots are rejected without changing their bytes', async (t) => {
  for (const [label, root] of [['null', 'null\n'], ['array', '[]\n'], ['string', '"fixture-secret-do-not-log"\n'], ['number', '42\n'], ['boolean', 'true\n']]) {
    await t.test(label, (subtest) => {
      const path = join(scratch(subtest), 'db.json');
      const original = Buffer.from(root);
      writeFileSync(path, original);
      const result = loadInChild(path);
      assert.notEqual(result.status, 0);
      assert.match(output(result), /root must be a JSON object/);
      assert.doesNotMatch(output(result), /fixture-secret-do-not-log/);
      assert.deepEqual(readFileSync(path), original);
    });
  }
});

test('malformed existing collection and metadata fields are preserved', async (t) => {
  const cases = [
    [collections[0].name, { private: 'fixture-secret-do-not-log' }],
    [collections[0].name, null],
    ['activity', { private: 'fixture-secret-do-not-log' }],
    ['settings', 'fixture-secret-do-not-log'],
    ['meta', ['fixture-secret-do-not-log']],
  ];
  for (const [index, [field, value]] of cases.entries()) {
    await t.test(`${field} case ${index + 1}`, (subtest) => {
      const path = join(scratch(subtest), 'db.json');
      const original = Buffer.from(JSON.stringify({ [field]: value }));
      writeFileSync(path, original);
      const result = loadInChild(path);
      assert.notEqual(result.status, 0);
      assert.match(output(result), /Database field .* must be/);
      assert.doesNotMatch(output(result), /fixture-secret-do-not-log/);
      assert.deepEqual(readFileSync(path), original);
    });
  }
});

test('null legacy settings and metadata still load', (t) => {
  const path = join(scratch(t), 'db.json');
  writeFileSync(path, '{"settings":null,"meta":null}');
  const result = loadInChild(path);
  assert.equal(result.status, 0, output(result));
});

test('permission read errors propagate without changing the existing file', (t) => {
  const path = join(scratch(t), 'db.json');
  const original = Buffer.from('{"private":"fixture-secret-do-not-log"}');
  writeFileSync(path, original);
  const setup = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (file === process.env.DATA_FILE) {
        const err = new Error('EACCES: simulated read failure'); err.code = 'EACCES'; throw err;
      }
      return read.call(this, file, ...args);
    };
    syncBuiltinESMExports();`;
  const result = loadInChild(path, setup);
  assert.notEqual(result.status, 0);
  assert.match(output(result), /EACCES/);
  assert.doesNotMatch(output(result), /fixture-secret-do-not-log/);
  assert.deepEqual(readFileSync(path), original);
});

test('an ENOENT read for an existing path does not trigger seeding', (t) => {
  const path = join(scratch(t), 'db.json');
  const original = Buffer.from('existing fixture');
  writeFileSync(path, original);
  const setup = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (file === process.env.DATA_FILE) {
        const err = new Error('ENOENT: simulated dangling target'); err.code = 'ENOENT'; throw err;
      }
      return read.call(this, file, ...args);
    };
    syncBuiltinESMExports();`;
  const result = loadInChild(path, setup);
  assert.notEqual(result.status, 0);
  assert.match(output(result), /ENOENT/);
  assert.deepEqual(readFileSync(path), original);
});

test('a dangling database symlink is not replaced or followed to seed a file', (t) => {
  const dir = scratch(t);
  const path = join(dir, 'db.json');
  const target = join(dir, 'missing-target.json');
  try {
    symlinkSync(target, path, 'file');
  } catch (err) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'].includes(err.code)) {
      t.skip(`file symlinks unavailable: ${err.code}`);
      return;
    }
    throw err;
  }
  const result = loadInChild(path);
  assert.notEqual(result.status, 0);
  assert.match(output(result), /ENOENT/);
  assert.ok(lstatSync(path).isSymbolicLink());
  assert.equal(existsSync(target), false);
});

test('a database created between the missing check and seed write is not replaced', (t) => {
  const path = join(scratch(t), 'db.json');
  const setup = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const write = fs.writeFileSync;
    fs.writeFileSync = function (file, data, options) {
      if (file === process.env.DATA_FILE && options?.flag === 'wx') {
        write.call(this, file, 'concurrent fixture', { flag: 'wx' });
      }
      return write.call(this, file, data, options);
    };
    syncBuiltinESMExports();`;
  const result = loadInChild(path, setup);
  assert.notEqual(result.status, 0);
  assert.match(output(result), /EEXIST/);
  assert.equal(readFileSync(path, 'utf8'), 'concurrent fixture');
});
