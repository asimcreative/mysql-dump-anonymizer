import test from 'node:test';
import assert from 'node:assert/strict';
import { Keyring, normalizeSpec, makeTransformer } from '../src/strategies.js';
import { parseValue, unescapeString, bytesToUtf8, utf8ToBytes } from '../src/sqlvalue.js';

const keyring = new Keyring('test-secret-do-not-use');

function t(spec, raw, kr = keyring) {
  return makeTransformer(normalizeSpec(spec), kr)(parseValue(raw));
}

/** Decoded text of a rendered quoted string. */
function text(sql) {
  return bytesToUtf8(unescapeString(sql.slice(1, -1)));
}

test('normalizeSpec accepts names, null and objects and rejects mistakes', () => {
  assert.deepEqual(normalizeSpec('keep'), { strategy: 'keep' });
  assert.deepEqual(normalizeSpec(null), { strategy: 'null' });
  assert.equal(normalizeSpec({ strategy: 'hash' }).length, 16);
  assert.equal(normalizeSpec({ strategy: 'email' }).domain, 'example.com');
  assert.throws(() => normalizeSpec('scramble'), /unknown strategy/);
  assert.throws(() => normalizeSpec({ strategy: 'mask', lenght: 3 }), /option "lenght" is not valid/);
  assert.throws(() => normalizeSpec({ strategy: 'fixed' }), /needs a value/);
  assert.throws(() => normalizeSpec({ strategy: 'phone', format: 'us' }), /format must be/);
  assert.throws(() => normalizeSpec({ strategy: 'name', locale: 'fr' }), /locale/);
  assert.throws(() => normalizeSpec({ strategy: 'hash', length: 0 }), /length/);
  assert.throws(() => normalizeSpec({ strategy: 'mask', char: '**' }), /single character/);
});

test('NULL stays NULL, empty strings stay empty, keep keeps', () => {
  for (const s of ['name', 'email', 'phone', 'cnic', 'mask', 'hash', 'null', { strategy: 'fixed', value: 'x' }]) {
    assert.equal(t(s, 'NULL'), null, JSON.stringify(s));
  }
  assert.equal(t('email', "''"), null);
  assert.equal(t('keep', "'secret'"), null);
});

test('null and fixed replace any non-NULL value', () => {
  assert.equal(t('null', "'x'"), 'NULL');
  assert.equal(t('null', '42'), 'NULL');
  assert.equal(t({ strategy: 'fixed', value: "it's" }, "'old'"), "'it\\'s'");
  assert.equal(t({ strategy: 'fixed', value: 0 }, '5'), '0');
  assert.equal(t({ strategy: 'fixed', value: true }, '0'), '1');
  assert.equal(t({ strategy: 'fixed', value: null }, "'a'"), 'NULL');
  assert.equal(t({ strategy: 'fixed', value: 'x' }, 'NOW()'), "'x'");
});

test('hash is a deterministic HMAC and depends on the secret', () => {
  const a = t('hash', "'ali@example.org'");
  assert.match(a, /^'[0-9a-f]{16}'$/);
  assert.equal(t('hash', "'ali@example.org'"), a, 'same input, same output');
  assert.notEqual(t('hash', "'ali@example.org'", new Keyring('another-secret')), a);
  assert.match(t({ strategy: 'hash', length: 8, prefix: 'u_' }, "'x'"), /^'u_[0-9a-f]{8}'$/);
  const n = t({ strategy: 'hash', numeric: true }, '12345');
  assert.match(n, /^[1-9]\d{8}$/, 'numeric hash stays an unquoted number');
});

test('mask keeps the ends and handles multi-byte text', () => {
  assert.equal(t('mask', "'Muhammad'"), "'M******d'");
  assert.equal(t({ strategy: 'mask', keepStart: 2, keepEnd: 0, char: '#' }, "'secret'"), "'se####'");
  assert.equal(t('mask', "'Al'"), "'**'", 'too short to keep anything');
  // raw SQL is a byte string, so non-ASCII input goes through utf8ToBytes
  assert.equal(text(t('mask', utf8ToBytes("'عائشہ'"))), 'ع***ہ');
  assert.equal(t({ strategy: 'mask', keepDomain: true }, "'ayesha@company.pk'"), "'a****a@company.pk'");
});

test('name strategies use the locale lists', () => {
  const full = text(t({ strategy: 'name', locale: 'pk' }, "'Real Person'"));
  assert.match(full, /^[A-Z][a-z]+ [A-Z][a-z]+$/);
  assert.equal(text(t({ strategy: 'name', locale: 'pk' }, "'Real Person'")), full);
  assert.match(text(t('first_name', "'Bob'")), /^[A-Z][a-z]+$/);
  assert.match(text(t('last_name', "'Smith'")), /^[A-Z][a-z]+$/);
});

test('email is fake, on example.com, case-insensitive and consistent', () => {
  const e = text(t('email', "'Ayesha.Khan@Gmail.com'"));
  assert.match(e, /^[a-z]+\.[a-z]+\.[0-9a-f]{10}@example\.com$/);
  assert.equal(text(t('email', "' ayesha.khan@gmail.com'")), e);
  assert.match(text(t({ strategy: 'email', style: 'hash', domain: 'test.local' }, "'x@y.z'")), /^user\.[0-9a-f]{16}@test\.local$/);
  // many inputs, no collisions
  const seen = new Set();
  for (let i = 0; i < 5000; i++) seen.add(t('email', `'user${i}@corp.example'`));
  assert.equal(seen.size, 5000);
});

test('phone: preserve keeps the shape, pk formats normalise the number', () => {
  const p = text(t('phone', "'+92 (300) 123-4567'"));
  assert.match(p, /^\+\d\d \(\d{3}\) \d{3}-\d{4}$/);
  assert.notEqual(p, '+92 (300) 123-4567');
  assert.match(text(t({ strategy: 'phone', keepPrefix: 3 }, "'+92 300 1234567'")), /^\+92 3\d\d \d{7}$/);

  const pk = text(t({ strategy: 'phone', format: 'pk' }, "'0300-1234567'"));
  assert.match(pk, /^03[0-4]\d-\d{7}$/);
  // the same number written three ways gives the same fake
  assert.equal(text(t({ strategy: 'phone', format: 'pk' }, "'+923001234567'")), pk);
  assert.equal(text(t({ strategy: 'phone', format: 'pk' }, "'0092 300 1234567'")), pk);
  // ... also when the country code and the leading 0 are written together
  for (const same of ["'+92 0300 1234567'", "'+92 (0)300-1234567'", "'0092 0300 1234567'"]) {
    assert.equal(text(t({ strategy: 'phone', format: 'pk' }, same)), pk, same);
  }
  assert.match(text(t({ strategy: 'phone', format: 'pk-intl' }, "'03001234567'")), /^\+923[0-4]\d{8}$/);
  assert.match(t({ strategy: 'phone', format: 'pk', separator: '' }, '3001234567'), /^03[0-4]\d{8}$/);
  assert.match(t('phone', '923001234567'), /^\d{12}$/, 'numeric column stays numeric');
});

test('cnic: valid shape, dashes follow the original, optional gender parity', () => {
  const c = text(t('cnic', "'35202-1234567-1'"));
  assert.match(c, /^[1-7]\d{4}-\d{7}-\d$/);
  assert.match(text(t('cnic', "'3520212345671'")), /^[1-7]\d{12}$/);
  assert.match(text(t({ strategy: 'cnic', dashes: true }, "'3520212345671'")), /^\d{5}-\d{7}-\d$/);
  for (let i = 0; i < 50; i++) {
    const odd = text(t({ strategy: 'cnic', keepGender: true }, `'35202-12345${String(i).padStart(2, '0')}-${(i % 5) * 2 + 1}'`));
    assert.equal(Number(odd.slice(-1)) % 2, 1);
    const even = text(t({ strategy: 'cnic', keepGender: true }, `'35202-12345${String(i).padStart(2, '0')}-${(i % 5) * 2}'`));
    assert.equal(Number(even.slice(-1)) % 2, 0);
  }
});

test('without a secret, values are consistent within one keyring only', () => {
  const k1 = new Keyring();
  const k2 = new Keyring();
  assert.equal(k1.persistent, false);
  assert.equal(t('email', "'a@b.c'", k1), t('email', "'a@b.c'", k1));
  assert.notEqual(t('email', "'a@b.c'", k1), t('email', "'a@b.c'", k2));
});

test('binary and hex literals keep their form', () => {
  assert.match(t('hash', "_binary 'abc'"), /^_binary '[0-9a-f]{16}'$/);
  assert.match(t('hash', '0x616263'), /^0x[0-9A-F]{32}$/);
  assert.equal(t('name', 'CURRENT_TIMESTAMP'), null, 'expressions are left alone');
});
