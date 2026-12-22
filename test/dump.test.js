import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DumpProcessor, DumpError, anonymizeBuffer } from '../src/dump.js';
import { Keyring } from '../src/strategies.js';
import { fixture, fixtureConfig, config, rowsOf, str, processInChunks } from './helpers.js';

const keyring = new Keyring('fixture-secret');
const SHOP = fixture('shop.sql');
const SHOP_CFG = fixtureConfig('shop.yml');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function run(input, cfg = SHOP_CFG) {
  return anonymizeBuffer(Buffer.isBuffer(input) ? input : Buffer.from(input, 'latin1'), cfg, keyring);
}

function lines(buf) {
  return buf.toString('latin1').split('\n');
}

test('a config that matches nothing returns the dump byte for byte', () => {
  const { output, summary } = run(SHOP, config({ tables: { nothing_here: { columns: { a: 'email' } } } }));
  assert.equal(sha(output), sha(SHOP));
  assert.equal(summary.rows, 0);
  assert.match(summary.warnings[0].message, /no INSERT found for configured table "nothing_here"/);
});

test('only INSERT lines of configured tables change', () => {
  const { output } = run(SHOP);
  const a = lines(SHOP);
  const b = lines(output);
  assert.equal(b.length, a.length);
  for (let i = 0; i < a.length; i++) {
    const configured = /^INSERT INTO `(users|orders)`/.test(a[i]);
    if (configured) assert.notEqual(b[i], a[i]);
    else assert.equal(b[i], a[i], `line ${i + 1} must be unchanged`);
  }
});

test('users: configured columns replaced, others byte-identical, NULLs kept', () => {
  const before = rowsOf(SHOP, 'users');
  const after = rowsOf(run(SHOP).output, 'users');
  assert.equal(after.length, 6);
  // columns: id name email phone cnic password bio balance created_at (initials is computed)
  for (let r = 0; r < before.length; r++) {
    assert.equal(after[r].length, 9);
    for (const c of [0, 7, 8]) assert.equal(after[r][c], before[r][c], `row ${r + 1} col ${c} untouched`);
  }
  const row1 = after[0];
  assert.notEqual(row1[1], before[0][1]);
  assert.match(str(row1[1]), /^[A-Z][a-z]+ [A-Z][a-z]+$/);
  assert.match(str(row1[2]), /^[a-z]+\.[a-z]+\.[0-9a-f]{10}@example\.com$/);
  assert.match(str(row1[3]), /^03[0-4]\d-\d{7}$/);
  assert.match(str(row1[4]), /^[1-7]\d{4}-\d{7}-[02468]$/, 'cnic keeps the even (female) last digit');
  assert.equal(str(row1[5]), '$2y$10$anonymisedanonymisedanonymisedanonymisedanonymi');
  assert.match(str(row1[6]), /^L\*+\.$/);

  // row 3: NULL phone/cnic/bio stay NULL; Urdu name replaced
  assert.equal(after[2][3], 'NULL');
  assert.equal(after[2][4], 'NULL');
  assert.equal(after[2][6], 'NULL');
  // row 4: empty strings stay empty
  assert.equal(after[3][3], "''");
  assert.equal(after[3][4], "''");
  // row 6: the string 'NULL' is a string and gets anonymised
  assert.notEqual(after[5][1], "'NULL'");
  assert.equal(after[5][8], 'NULL');
});

test('tricky strings: escapes, doubled quotes, ),( and ; inside values', () => {
  const after = rowsOf(run(SHOP).output, 'users');
  // row 2 bio (masked) had \n, \r, \t, \\, \0 and \Z: output must stay one line and parse
  assert.equal(after[1][0], '2');
  assert.equal(after[1][7], '-20.50');
  // row 4 had "),(5,'fake','row'); and VALUES (1,2); INSERT INTO ..." in its bio
  assert.equal(after[3][0], '4');
  assert.equal(after[3][7], '3.5e2');
  assert.equal(after.map((r) => r[0]).join(','), '1,2,3,4,5,6', 'no fake rows appeared');
  // row 5 used '' doubled quotes in bio
  assert.match(str(after[4][6]), /^I\*+s$/);
});

test('same email in different tables and letter case maps to the same fake', () => {
  const out = run(SHOP).output;
  const users = rowsOf(out, 'users');
  const orders = rowsOf(out, 'orders');
  const ayesha = users[0][2];
  assert.equal(users[4][2], ayesha, "'Ayesha.Khan@Gmail.com ' is the same address");
  assert.equal(orders[0][2], ayesha);
  assert.equal(orders[2][2], ayesha);
  assert.equal(orders[1][2], users[1][2]);
});

test('orders: numeric phone stays numeric, binary values keep their form', () => {
  const before = rowsOf(SHOP, 'orders');
  const after = rowsOf(run(SHOP).output, 'orders');
  assert.match(after[0][3], /^\d{12}$/);
  assert.notEqual(after[0][3], before[0][3]);
  assert.equal(after[1][3], 'NULL');
  assert.equal(after[0][4], 'NULL', 'ip -> null strategy');
  assert.equal(after[2][4], 'NULL');
  assert.match(after[0][5], /^_binary '[0-9a-f]{12}'$/, 'raw 0xFF bytes in a blob were hashed');
  assert.equal(after[2][5], "_binary ''", 'empty blob stays empty');
  assert.equal(after[0][6], '2500.00');
});

test('non-UTF-8 bytes in untouched tables survive exactly', () => {
  const out = run(SHOP).output;
  const at = (b) => b.indexOf(Buffer.from('Caf', 'latin1'));
  assert.deepEqual(out.subarray(at(out), at(out) + 20), SHOP.subarray(at(SHOP), at(SHOP) + 20));
  assert.ok(out.includes(Buffer.from([0xc3, 0x28, 0xa0, 0xa1])));
});

test('chunk boundaries never change the result', () => {
  const whole = run(SHOP).output;
  for (const size of [1, 2, 3, 5, 7, 11, 13, 64, 333, 4096]) {
    const { output } = processInChunks(DumpProcessor, SHOP, SHOP_CFG, keyring, size);
    assert.equal(sha(output), sha(whole), `chunk size ${size}`);
  }
});

test('phpMyAdmin dump: column lists, spaces, multi-line INSERT, CRLF', () => {
  const pma = fixture('phpmyadmin.sql');
  const cfg = config({ tables: { customers: { columns: { full_name: 'name', email: 'email', mobile: { strategy: 'phone', format: 'pk-intl' } } } } });
  const { output, summary } = run(pma, cfg);
  const rows = rowsOf(output, 'customers');
  assert.equal(rows.length, 3);
  // the INSERT lists email before full_name: the mapping must follow the list
  assert.match(str(rows[0][1]), /@example\.com$/);
  assert.match(str(rows[0][2]), /^[A-Z][a-z]+ [A-Z][a-z]+$/);
  assert.match(str(rows[0][3]), /^\+923[0-4]\d{8}$/);
  assert.equal(rows[1][3], 'NULL');
  assert.equal(rows[2][4], "'Islamabad'");
  assert.equal(output.toString('latin1').split('\r\n').length, pma.toString('latin1').split('\r\n').length, 'CRLF kept');
  assert.deepEqual(summary.tables, [{ table: 'customers', rows: 3, changed: 8 }]);
  for (let size = 1; size < 40; size += 3) {
    assert.equal(sha(processInChunks(DumpProcessor, pma, cfg, keyring, size).output), sha(output));
  }
});

test('INSERT without a CREATE TABLE: unchanged with an unsafe warning, or mapped by columnOrder', () => {
  const sql = "INSERT INTO `t` VALUES (1,'a@b.c'),(2,'d@e.f');\n";
  const r1 = run(sql, config({ tables: { t: { columns: { email: 'email' } } } }));
  assert.equal(r1.output.toString('latin1'), sql);
  assert.ok(r1.summary.warnings.some((w) => w.unsafe && /columns are unknown/.test(w.message)));

  const r2 = run(sql, config({ tables: { t: { columnOrder: ['id', 'email'], columns: { email: 'email' } } } }));
  const rows = rowsOf(r2.output, 't');
  assert.match(str(rows[0][1]), /@example\.com$/);
  assert.equal(r2.summary.warnings.filter((w) => w.unsafe).length, 0);
});

test('a configured column that does not exist is an unsafe warning', () => {
  const r = run(SHOP, config({ tables: { users: { columns: { emial: 'email' } } } }));
  assert.ok(r.summary.warnings.some((w) => w.unsafe && /configured column "emial" does not exist/.test(w.message)));
});

test('rows with an unexpected number of values are reported', () => {
  const sql = 'CREATE TABLE `t` (\n  `id` int,\n  `email` varchar(9)\n);\n' + "INSERT INTO `t` VALUES (1,'a@b.c',99);\n";
  const r = run(sql, config({ tables: { t: { columns: { email: 'email' } } } }));
  assert.ok(r.summary.warnings.some((w) => w.unsafe && /3 values but 2 columns/.test(w.message)));
});

test('REPLACE, INSERT IGNORE, ON DUPLICATE KEY UPDATE and qualified names', () => {
  const create = 'CREATE TABLE `t` (`id` int, `email` varchar(9));\n';
  const sql =
    create +
    "REPLACE INTO `t` VALUES (1,'a@b.c');\n" +
    "INSERT IGNORE INTO `t` VALUES (2,'d@e.f');\n" +
    "INSERT INTO `t` (`id`,`email`) VALUES (3,'g@h.i') ON DUPLICATE KEY UPDATE `email`=VALUES(`email`), x=';';\n" +
    "INSERT INTO `db1`.`t` VALUES (4,'j@k.l');\n";
  const { output } = run(sql, config({ tables: { t: { columns: { email: 'email' } } } }));
  const text = output.toString('latin1');
  assert.equal((text.match(/@example\.com/g) || []).length, 4);
  assert.ok(text.includes(" ON DUPLICATE KEY UPDATE `email`=VALUES(`email`), x=';';\n"));
  assert.ok(text.startsWith(create), 'single-line CREATE TABLE read and kept');
});

test('a string literal in an ON DUPLICATE KEY UPDATE tail gives an unsafe warning', () => {
  const create = 'CREATE TABLE `t` (`id` int, `email` varchar(9));\n';
  const cfg = config({ tables: { t: { columns: { email: 'email' } } } });
  const literal = run(create + "INSERT INTO `t` VALUES (1,'a@b.c') ON DUPLICATE KEY UPDATE `email`='real@person.pk';\n", cfg);
  assert.ok(literal.summary.warnings.some((w) => w.unsafe && /ON DUPLICATE KEY UPDATE/.test(w.message)));
  const plain = run(create + "INSERT INTO `t` VALUES (1,'a@b.c') ON DUPLICATE KEY UPDATE `email`=VALUES(`email`);\n", cfg);
  assert.equal(plain.summary.warnings.length, 0);
});

test('database-qualified patterns follow USE statements', () => {
  const sql =
    'CREATE DATABASE `shop`;\nUSE `shop`;\nCREATE TABLE `users` (\n  `id` int,\n  `email` varchar(9)\n);\n' +
    "INSERT INTO `users` VALUES (1,'a@b.c');\n" +
    'USE `blog`;\nCREATE TABLE `users` (\n  `id` int,\n  `email` varchar(9)\n);\n' +
    "INSERT INTO `users` VALUES (1,'a@b.c');\n";
  const { output } = run(sql, config({ tables: { 'shop.users': { columns: { email: 'email' } } } }));
  const text = output.toString('latin1');
  assert.equal((text.match(/@example\.com/g) || []).length, 1);
  assert.ok(text.endsWith("INSERT INTO `users` VALUES (1,'a@b.c');\n"), 'blog.users untouched');
});

test('a truncated dump fails loudly', () => {
  const cut = SHOP.subarray(0, SHOP.indexOf(Buffer.from('(4,')) + 10);
  assert.throws(() => run(cut), DumpError);
  assert.throws(() => run(cut), /input ended inside an INSERT for table users/);
});

test('a dump without a trailing newline still flushes the last line', () => {
  const sql = "CREATE TABLE `t` (`id` int, `email` varchar(9));\nINSERT INTO `t` VALUES (1,'a@b.c');";
  const { output } = run(sql, config({ tables: { t: { columns: { email: 'email' } } } }));
  assert.match(output.toString('latin1'), /VALUES \(1,'[a-z.0-9]+@example\.com'\);$/);
});

test('a very long extended INSERT streams in small chunks', () => {
  const n = 60000;
  const parts = ["CREATE TABLE `big` (\n  `id` int,\n  `email` varchar(99),\n  `note` text\n);\nINSERT INTO `big` VALUES "];
  for (let i = 1; i <= n; i++) {
    parts.push(`(${i},'user${i}@corp.example','note ${i} with \\'quote\\', comma, (paren) and ;semicolon')${i === n ? ';\n' : ','}`);
  }
  const input = Buffer.from(parts.join(''), 'latin1');
  assert.ok(input.length > 5 * 1024 * 1024, 'the INSERT line is longer than 5 MB');
  const cfg = config({ tables: { big: { columns: { email: { strategy: 'email', style: 'hash' } } } } });
  const { output, summary } = processInChunks(DumpProcessor, input, cfg, keyring, 65536);
  assert.equal(summary.rows, n);
  assert.equal(summary.changed, n);
  const rows = rowsOf(output, 'big');
  assert.equal(rows.length, n);
  assert.equal(new Set(rows.map((r) => r[1])).size, n, 'all fake emails are distinct');
  assert.equal(rows[n - 1][2], `'note ${n} with \\'quote\\', comma, (paren) and ;semicolon'`);
});

test('huge single values and raw binary survive any chunking', () => {
  const big = 'x'.repeat(3 * 1024 * 1024);
  const binary = Buffer.alloc(256);
  for (let i = 0; i < 256; i++) binary[i] = i;
  // escape the bytes mysqldump escapes, keep the rest raw
  const esc = binary.toString('latin1').replace(/[\\'"\x00\n\r\x1a]/g, (c) => ({ '\\': '\\\\', "'": "\\'", '"': '\\"', '\x00': '\\0', '\n': '\\n', '\r': '\\r', '\x1a': '\\Z' }[c]));
  const sql =
    'CREATE TABLE `blobs` (\n  `id` int,\n  `secret` longtext,\n  `data` longblob,\n  `email` varchar(99)\n);\n' +
    `INSERT INTO \`blobs\` VALUES (1,'${big}',_binary '${esc}','a@b.c'),(2,'short',_binary '${esc}','d@e.f');\n`;
  const input = Buffer.from(sql, 'latin1');
  const cfg = config({ tables: { blobs: { columns: { secret: { strategy: 'hash', length: 8 }, email: 'email' } } } });
  const whole = run(input, cfg).output;
  const rows = rowsOf(whole, 'blobs');
  assert.match(rows[0][1], /^'[0-9a-f]{8}'$/, 'a 3 MB value was replaced by its hash');
  assert.equal(rows[0][2], `_binary '${esc}'`, 'all 256 byte values copied exactly');
  assert.ok(whole.length < input.length - 3 * 1024 * 1024 + 1000);
  for (const size of [997, 65536, 1 << 20]) {
    assert.equal(sha(processInChunks(DumpProcessor, input, cfg, keyring, size).output), sha(whole), `chunk ${size}`);
  }
});

test('a configured value that cannot be faked is left as is with an unsafe warning', () => {
  const sql = "INSERT INTO `t` (`id`, `phone`, `pin`) VALUES (1,CONCAT('0300','1234567'),b'101'),(2,CONCAT('0301','7654321'),b'111');\n";
  const cfg = (phone, pin) => config({ tables: { t: { columns: { phone, pin } } } });

  const kept = run(sql, cfg('phone', 'hash'));
  assert.equal(kept.output.toString('latin1'), sql);
  assert.deepEqual(
    kept.summary.warnings.map((w) => [w.unsafe, /column "(\w+)"/.exec(w.message)[1]]),
    [[true, 'phone'], [true, 'pin']],
    'one warning per column',
  );

  const replaced = run(sql, cfg('null', { strategy: 'fixed', value: 'x' }));
  assert.equal(replaced.output.toString('latin1'), "INSERT INTO `t` (`id`, `phone`, `pin`) VALUES (1,NULL,'x'),(2,NULL,'x');\n");
  assert.equal(replaced.summary.warnings.length, 0);

  assert.equal(run(sql, cfg('keep', 'keep')).summary.warnings.length, 0, 'keep is a decision, not a problem');
});
