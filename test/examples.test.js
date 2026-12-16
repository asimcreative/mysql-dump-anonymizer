import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, findTable } from '../src/config.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples');

test('every example config loads and validates', () => {
  const files = fs.readdirSync(DIR).filter((f) => /\.(ya?ml|json)$/.test(f));
  assert.ok(files.length >= 4);
  for (const f of files) {
    const c = loadConfig(path.join(DIR, f));
    assert.ok(c.tables.length > 0, f);
  }
});

test('the WordPress example matches any table prefix', () => {
  const c = loadConfig(path.join(DIR, 'wordpress.yml'));
  assert.equal(findTable(c, null, 'wp_users').name, '*users');
  assert.equal(findTable(c, null, 'blog_2_comments').name, '*comments');
  assert.equal(findTable(c, null, 'wp_usermeta'), null);
});
