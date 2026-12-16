import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig, loadConfig, findTable, ConfigError } from '../src/config.js';

function tmp(name, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mda-config-'));
  const f = path.join(dir, name);
  fs.writeFileSync(f, text);
  return f;
}

test('defaults, locale propagation and column normalisation', () => {
  const c = validateConfig({
    locale: 'pk',
    tables: { users: { columns: { Email: 'email', name: 'name', city: { strategy: 'name', locale: 'en' }, token: null } } },
  });
  assert.equal(c.secretEnv, 'ANON_SECRET');
  const cols = c.tables[0].columns;
  assert.equal(cols.get('email').spec.locale, 'pk', 'column keys are matched case-insensitively');
  assert.equal(cols.get('name').spec.locale, 'pk');
  assert.equal(cols.get('city').spec.locale, 'en', 'explicit locale wins');
  assert.equal(cols.get('token').spec.strategy, 'null');
});

test('validation errors are specific', () => {
  assert.throws(() => validateConfig(null), ConfigError);
  assert.throws(() => validateConfig({ table: {} }), /unknown top-level key "table"/);
  assert.throws(() => validateConfig({ tables: [] }), /"tables" must be a mapping/);
  assert.throws(() => validateConfig({ tables: { users: { cols: {} } } }), /unknown key "cols"/);
  assert.throws(() => validateConfig({ tables: { users: { columns: { a: 'shuffle' } } } }), /tables\.users\.columns\.a: unknown strategy/);
  assert.throws(() => validateConfig({ tables: { users: { columns: {}, columnOrder: 'id' } } }), /columnOrder/);
  assert.throws(() => validateConfig({ secretEnv: 'MY-SECRET', tables: {} }), /secretEnv/);
});

test('table patterns: exact, glob and database-qualified', () => {
  const c = validateConfig({
    tables: {
      'wp_*users': { columns: { user_email: 'email' } },
      'shop.customers': { columns: { email: 'email' } },
      orders: { columns: { email: 'email' } },
    },
  });
  assert.equal(findTable(c, null, 'wp_users').name, 'wp_*users');
  assert.equal(findTable(c, null, 'wp_2_users').name, 'wp_*users');
  assert.equal(findTable(c, null, 'WP_USERS').name, 'wp_*users');
  assert.equal(findTable(c, 'shop', 'customers').name, 'shop.customers');
  assert.equal(findTable(c, 'blog', 'customers'), null);
  assert.equal(findTable(c, null, 'customers'), null, 'qualified patterns need a known database');
  assert.equal(findTable(c, 'any', 'orders').name, 'orders');
  assert.equal(findTable(c, null, 'wp_usermeta'), null);
});

test('loads YAML and JSON files by extension or content', () => {
  const yml = tmp('a.yml', 'tables:\n  users:\n    columns:\n      email: email\n');
  assert.equal(loadConfig(yml).tables[0].name, 'users');
  const json = tmp('a.json', JSON.stringify({ tables: { users: { columns: { email: 'hash' } } } }));
  assert.equal(loadConfig(json).tables[0].columns.get('email').spec.strategy, 'hash');
  const noext = tmp('config', '{"tables":{"t":{"columns":{"c":"mask"}}}}');
  assert.equal(loadConfig(noext).tables[0].name, 't');
  assert.throws(() => loadConfig(tmp('bad.json', '{nope')), /bad\.json/);
  assert.throws(() => loadConfig(path.join(os.tmpdir(), 'mda-missing.yml')), /cannot read config/);
});
