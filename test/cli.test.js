import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { rowsOf, str } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'mysql-dump-anonymizer.js');
const SHOP = path.join(ROOT, 'test', 'fixtures', 'shop.sql');
const CFG = path.join(ROOT, 'test', 'fixtures', 'shop.yml');
const SECRET = 'cli-test-secret-0123456789';

function run(args, { input, env = {} } = {}) {
  const e = { ...process.env, ANON_TEST_SECRET: SECRET, ...env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  return spawnSync(process.execPath, [BIN, ...args], { input, env: e, maxBuffer: 64 * 1024 * 1024 });
}

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mda-cli-'));
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('--help and --version', () => {
  assert.match(run(['--help']).stdout.toString(), /Usage:/);
  assert.equal(run(['--version']).stdout.toString().trim(), '1.0.3');
});

test('writes the anonymised dump to stdout and a summary to stderr', () => {
  const r = run(['-c', CFG, SHOP]);
  assert.equal(r.status, 0, r.stderr.toString());
  const rows = rowsOf(r.stdout, 'users');
  assert.equal(rows.length, 6);
  assert.match(str(rows[0][2]), /@example\.com$/);
  const err = r.stderr.toString();
  assert.match(err, /users: 6 rows, 31 values replaced/);
  assert.match(err, /orders: 3 rows, 8 values replaced/);
  assert.ok(!err.includes(SECRET), 'the secret is never printed');
});

test('same secret, same output; different secret, different output', () => {
  const a = run(['-q', '-c', CFG, SHOP]).stdout;
  const b = run(['-q', '-c', CFG, SHOP]).stdout;
  const c = run(['-q', '-c', CFG, SHOP], { env: { ANON_TEST_SECRET: 'another-secret-abcdefghij' } }).stdout;
  assert.equal(sha(a), sha(b));
  assert.notEqual(sha(a), sha(c));
});

test('gzip in, gzip out, atomic file write and --force', () => {
  const dir = tmpdir();
  const gzIn = path.join(dir, 'dump.sql.gz');
  fs.writeFileSync(gzIn, zlib.gzipSync(fs.readFileSync(SHOP)));
  const out = path.join(dir, 'anon.sql.gz');
  const r = run(['-q', '-c', CFG, '-o', out, gzIn]);
  assert.equal(r.status, 0, r.stderr.toString());
  const plain = zlib.gunzipSync(fs.readFileSync(out));
  assert.equal(sha(plain), sha(run(['-q', '-c', CFG, SHOP]).stdout));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['anon.sql.gz', 'dump.sql.gz'], 'no temporary file left behind');

  const again = run(['-q', '-c', CFG, '-o', out, gzIn]);
  assert.equal(again.status, 2);
  assert.match(again.stderr.toString(), /already exists/);
  assert.equal(run(['-q', '-c', CFG, '-o', out, '--force', gzIn]).status, 0);
});

test('reads stdin', () => {
  const r = run(['-q', '-c', CFG, '-'], { input: fs.readFileSync(SHOP) });
  assert.equal(r.status, 0);
  assert.equal(rowsOf(r.stdout, 'orders').length, 3);
});

test('--check writes nothing and --json-summary reports counts', () => {
  const r = run(['--check', '--json-summary', '-c', CFG, SHOP]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.length, 0);
  const j = JSON.parse(r.stderr.toString());
  assert.equal(j.rows, 9);
  assert.equal(j.output, null);
  assert.deepEqual(j.tables.map((t) => t.table), ['users', 'orders']);
});

test('the hash strategy refuses to run without a secret', () => {
  const r = run(['-c', CFG, SHOP], { env: { ANON_TEST_SECRET: undefined } });
  assert.equal(r.status, 2);
  assert.match(r.stderr.toString(), /hash strategy needs a secret: set \$ANON_TEST_SECRET/);
  assert.doesNotMatch(r.stderr.toString(), /Try --help/);
});

test('a wrong option still points to --help', () => {
  const r = run(['--no-such-option']);
  assert.equal(r.status, 2);
  assert.match(r.stderr.toString(), /Try --help/);
});

test('--secret-file and --secret-env', () => {
  const dir = tmpdir();
  const f = path.join(dir, 'secret.txt');
  fs.writeFileSync(f, `${SECRET}\n`);
  const fromFile = run(['-q', '-c', CFG, '--secret-file', f, SHOP], { env: { ANON_TEST_SECRET: undefined } });
  assert.equal(fromFile.status, 0);
  assert.equal(sha(fromFile.stdout), sha(run(['-q', '-c', CFG, SHOP]).stdout));
  const fromEnv = run(['-q', '-c', CFG, '--secret-env', 'OTHER_VAR', SHOP], { env: { OTHER_VAR: SECRET, ANON_TEST_SECRET: undefined } });
  assert.equal(sha(fromEnv.stdout), sha(fromFile.stdout));
});

test('without a secret, fake strategies still run with a note', () => {
  const dir = tmpdir();
  const cfg = path.join(dir, 'c.json');
  fs.writeFileSync(cfg, JSON.stringify({ tables: { users: { columns: { email: 'email' } } } }));
  const r = run(['-c', cfg, SHOP], { env: { ANON_SECRET: undefined } });
  assert.equal(r.status, 0);
  assert.match(r.stderr.toString(), /no secret in \$ANON_SECRET: fake values are consistent within this run only/);
});

test('unsafe warnings exit 3; --strict also counts missing tables', () => {
  const dir = tmpdir();
  const typo = path.join(dir, 'typo.yml');
  fs.writeFileSync(typo, 'tables:\n  users:\n    columns:\n      emial: email\n');
  const r = run(['-q', '-c', typo, SHOP]);
  assert.equal(r.status, 3);
  assert.match(r.stderr.toString(), /WARNING: table users: configured column "emial" does not exist/);

  const missing = path.join(dir, 'missing.yml');
  fs.writeFileSync(missing, 'tables:\n  users:\n    columns:\n      email: email\n  customers:\n    columns:\n      email: email\n');
  assert.equal(run(['-q', '-c', missing, SHOP]).status, 0);
  const strict = run(['-q', '--strict', '-c', missing, SHOP]);
  assert.equal(strict.status, 3);
  assert.match(strict.stderr.toString(), /no INSERT found for configured table "customers"/);
});

test('config and usage errors exit 2', () => {
  const dir = tmpdir();
  const bad = path.join(dir, 'bad.yml');
  fs.writeFileSync(bad, 'tables:\n  users:\n    columns:\n      email: shuffle\n');
  const r = run(['-c', bad, SHOP]);
  assert.equal(r.status, 2);
  assert.match(r.stderr.toString(), /unknown strategy "shuffle"/);
  assert.equal(run([SHOP]).status, 2, '--config is required');
  assert.equal(run(['-c', CFG, '-o', SHOP, SHOP]).status, 2, 'output cannot be the input');
  assert.equal(run(['-c', CFG, '--nope', SHOP]).status, 2);
});

test('runtime errors exit 1 and leave no partial output', () => {
  const dir = tmpdir();
  const out = path.join(dir, 'out.sql');
  const missing = run(['-c', CFG, '-o', out, path.join(dir, 'nope.sql')]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr.toString(), /cannot open/);

  const cut = path.join(dir, 'cut.sql');
  const shop = fs.readFileSync(SHOP);
  fs.writeFileSync(cut, shop.subarray(0, shop.indexOf(Buffer.from('(4,')) + 10));
  const truncated = run(['-c', CFG, '-o', out, cut]);
  assert.equal(truncated.status, 1);
  assert.match(truncated.stderr.toString(), /truncated dump/);
  assert.equal(fs.existsSync(out), false);

  const badGz = path.join(dir, 'bad.sql.gz');
  fs.writeFileSync(badGz, Buffer.concat([zlib.gzipSync(shop).subarray(0, 30), Buffer.alloc(50, 7)]));
  const corrupt = run(['-c', CFG, '-o', out, badGz]);
  assert.equal(corrupt.status, 1);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('out.sql')), []);
});

test('--inspect and --init need no config', () => {
  const ins = run(['--inspect', SHOP]);
  assert.equal(ins.status, 0, ins.stderr.toString());
  assert.match(ins.stdout.toString(), /^users \(6 rows\)/);
  const init = run(['--init', '-'], { input: zlib.gzipSync(fs.readFileSync(SHOP)) });
  assert.equal(init.status, 0);
  assert.match(init.stdout.toString(), /^# Starter config/);
  assert.match(init.stdout.toString(), /customer_email: email/);
});
