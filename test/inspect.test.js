import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { inspectDump, starterConfig, inspectReport, suggest } from '../src/inspect.js';
import { parseYaml } from '../src/yaml.js';
import { validateConfig } from '../src/config.js';
import { FIXTURES } from './helpers.js';

test('suggest maps common column names to strategies', () => {
  assert.equal(suggest('email'), 'email');
  assert.equal(suggest('customer_email'), 'email');
  assert.equal(suggest('mobile_no'), 'phone');
  assert.equal(suggest('cnic'), 'cnic');
  assert.equal(suggest('first_name'), 'first_name');
  assert.equal(suggest('display_name'), 'name');
  assert.equal(suggest('remember_token'), 'null');
  assert.equal(suggest('ip_address'), 'null');
  assert.equal(suggest('title'), null);
  assert.equal(suggest('product_name'), null);
  assert.equal(suggest('customer_name'), 'name');
  assert.equal(suggest('created_at'), null);
  assert.equal(suggest('total'), null);
});

test('inspectDump lists tables, rows and columns without computed columns', async () => {
  const tables = await inspectDump(path.join(FIXTURES, 'shop.sql'));
  assert.deepEqual(tables.map((t) => [t.table, t.rows]), [['users', 6], ['orders', 3], ['products', 2]]);
  const users = tables[0].columns.map((c) => c.name);
  assert.ok(!users.includes('initials'), 'computed column left out');
  assert.match(inspectReport(tables), /customer_email +<- looks personal, suggest: email/);
});

test('the starter config is valid YAML and a valid config', async () => {
  const tables = await inspectDump(path.join(FIXTURES, 'shop.sql'));
  const yml = starterConfig(tables);
  const cfg = validateConfig(parseYaml(yml));
  assert.deepEqual(cfg.tables.map((t) => t.name), ['users', 'orders']);
  assert.equal(cfg.tables[0].columns.get('password').spec.strategy, 'fixed');
  const empty = starterConfig([{ table: 't', rows: 1, columns: [{ name: 'x', suggestion: null }] }]);
  assert.deepEqual(validateConfig(parseYaml(empty)).tables, []);
});
