import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYaml } from '../src/yaml.js';

test('nested mappings, scalars and comments', () => {
  const doc = parseYaml(`
# top comment
secretEnv: ANON_SECRET   # trailing comment
locale: pk
tables:
  users:
    columns:
      email: email
      phone: { strategy: phone, format: pk }
      api_token: null
      score: 12
      ratio: 0.5
      active: true
      note: "hash # not a comment"
      quote: 'it''s'
`);
  assert.deepEqual(doc, {
    secretEnv: 'ANON_SECRET',
    locale: 'pk',
    tables: {
      users: {
        columns: {
          email: 'email',
          phone: { strategy: 'phone', format: 'pk' },
          api_token: null,
          score: 12,
          ratio: 0.5,
          active: true,
          note: 'hash # not a comment',
          quote: "it's",
        },
      },
    },
  });
});

test('sequences: scalars, flow lists and mapping items', () => {
  const doc = parseYaml(`
order: [id, name, "e,mail"]
items:
  - one
  - 2
  - name: a
    value: 1
  - { name: b, value: 2 }
same_indent:
- x
- y
`);
  assert.deepEqual(doc.order, ['id', 'name', 'e,mail']);
  assert.deepEqual(doc.items, ['one', 2, { name: 'a', value: 1 }, { name: 'b', value: 2 }]);
  assert.deepEqual(doc.same_indent, ['x', 'y']);
});

test('double quoted escapes and special characters in values', () => {
  const doc = parseYaml('a: "line\\nnext \\"q\\" \\u00e9"\nb: $2y$10$abcdefghij\nc: "*.example.com"\nd: ~\ne: ""');
  assert.equal(doc.a, 'line\nnext "q" \u00e9');
  assert.equal(doc.b, '$2y$10$abcdefghij');
  assert.equal(doc.c, '*.example.com');
  assert.equal(doc.d, null);
  assert.equal(doc.e, '');
});

test('quoted keys and table patterns', () => {
  const doc = parseYaml(`tables:\n  "wp_*users":\n    columns:\n      "user email": email\n  shop.customers: {}`);
  assert.deepEqual(Object.keys(doc.tables), ['wp_*users', 'shop.customers']);
  assert.equal(doc.tables['wp_*users'].columns['user email'], 'email');
});

test('errors carry line numbers', () => {
  assert.throws(() => parseYaml('a: 1\n\tb: 2'), /line 2: tabs/);
  assert.throws(() => parseYaml('a: 1\na: 2'), /line 2: duplicate key "a"/);
  assert.throws(() => parseYaml('a: |\n  text'), /line 1: multi-line strings/);
  assert.throws(() => parseYaml('a: &x 1'), /anchors/);
  assert.throws(() => parseYaml('a: [1, 2'), /unclosed/);
  assert.throws(() => parseYaml('a:\n    b: 1\n  c: 2'), /line 3/);
  assert.throws(() => parseYaml('a: "x" y'), /unexpected text/);
});

test('empty documents', () => {
  assert.equal(parseYaml(''), null);
  assert.equal(parseYaml('# only a comment\n'), null);
});

test('an apostrophe inside a plain scalar does not hide a trailing comment', () => {
  assert.deepEqual(parseYaml("a: it's here # comment\nb: [O'Brien] # note\nc: 'q # z' # c"), {
    a: "it's here",
    b: ["O'Brien"],
    c: 'q # z',
  });
  assert.deepEqual(parseYaml("- O'Neil # comment\n- 'a # b'"), ["O'Neil", 'a # b']);
});
