// Integration test against a real MySQL or MariaDB server:
// real mysqldump -> mysql-dump-anonymizer -> restore with the mysql client,
// then compare the restored database with the original using SQL.
//
// Skipped unless ANON_IT_HOST is set. Needs the mysql and mysqldump clients.
//   ANON_IT_HOST       server host (e.g. 127.0.0.1)
//   ANON_IT_PORT       port (default 3306)
//   ANON_IT_USER       account that may create and drop databases (default root)
//   ANON_IT_PASSWORD   its password (default empty)
//   ANON_IT_DUMP_OPTS  extra mysqldump options, space separated (add
//                      --column-statistics=0 when a MySQL 8 mysqldump talks
//                      to MariaDB)

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HOST = process.env.ANON_IT_HOST;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'mysql-dump-anonymizer.js');
const SRC = 'anon_it_src';
const DST = 'anon_it_dst';
const USERS = 1500;
const ORDERS = 3000;

const skip = HOST ? false : 'ANON_IT_HOST not set (no database server for integration tests)';

let dir;
let cnf;

function mysql(args, input) {
  const r = spawnSync('mysql', [`--defaults-extra-file=${cnf}`, ...args], { input, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `mysql ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.toString('utf8');
}

/** Runs one query and returns the first column of the first row as text. */
function scalar(sql) {
  return mysql(['-N', '-B', '-e', sql]).trim();
}

function mysqldump(extra) {
  const opts = (process.env.ANON_IT_DUMP_OPTS || '').split(/\s+/).filter(Boolean);
  const r = spawnSync('mysqldump', [`--defaults-extra-file=${cnf}`, ...opts, ...extra, SRC], { maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `mysqldump failed: ${r.stderr}`);
  return r.stdout;
}

function anonymize(args, input) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    input,
    env: { ...process.env, ANON_IT_SECRET: 'integration-secret-0123456789' },
    maxBuffer: 256 * 1024 * 1024,
  });
  assert.equal(r.status, 0, `anonymizer failed (${r.status}): ${r.stderr}`);
  return r;
}

const sqlString = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function seed() {
  const lines = [
    `DROP DATABASE IF EXISTS ${SRC};`,
    `CREATE DATABASE ${SRC} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    `USE ${SRC};`,
    `CREATE TABLE users (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(191) NOT NULL,
      phone VARCHAR(20) NULL,
      cnic CHAR(15) NULL,
      password VARCHAR(255) NOT NULL,
      bio TEXT NULL,
      initials VARCHAR(5) AS (LEFT(name, 1)) VIRTUAL,
      avatar BLOB NULL,
      balance DECIMAL(10,2) NOT NULL DEFAULT 0,
      created_at DATETIME NULL,
      UNIQUE KEY users_email_unique (email)
    ) ENGINE=InnoDB;`,
    `CREATE TABLE orders (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id INT UNSIGNED NOT NULL,
      customer_email VARCHAR(191) NOT NULL,
      ip VARBINARY(16) NULL,
      notes BLOB NULL,
      total DECIMAL(12,2) NOT NULL,
      CONSTRAINT orders_user FOREIGN KEY (user_id) REFERENCES users (id)
    ) ENGINE=InnoDB;`,
    `CREATE TABLE products (
      id INT NOT NULL PRIMARY KEY,
      title VARCHAR(200) NOT NULL,
      payload BLOB NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=latin1;`,
  ];

  // Values that are hard to parse: quotes, backslashes, control characters,
  // "),(" and ";" inside strings, multi-byte UTF-8, the text NULL vs NULL.
  const tricky = [
    "Ayesha O'Brien",
    'Back\\slash "double" quote',
    'Line one\nline two\r\ntab\there',
    'Tricky ),( name; VALUES (1,2);',
    'عائشہ ملک',
    'Emoji 😀 person',
    'NULL',
  ];
  const users = [];
  for (let i = 1; i <= USERS; i++) {
    const name = i <= tricky.length ? tricky[i - 1] : `Customer ${i}`;
    const email = `person${i}.real@mail-${i % 7}.test`;
    const phone = i % 5 === 0 ? 'NULL' : i % 11 === 0 ? "''" : sqlString(`0300-${String(1000000 + i).slice(-7)}`);
    const cnic = i % 4 === 0 ? 'NULL' : sqlString(`35202-${String(1234567 + i).slice(-7)}-${i % 10}`);
    const bio = i % 3 === 0 ? 'NULL' : sqlString(`Bio of ${name}, it's private`);
    const avatar = i % 2 === 0 ? 'NULL' : `UNHEX('${(i * 2654435761 >>> 0).toString(16).padStart(8, '0')}00FF27225C')`;
    const created = i % 6 === 0 ? 'NULL' : `'2026-01-01 00:00:00' + INTERVAL ${i} MINUTE`;
    users.push(`(${i},${sqlString(name)},${sqlString(email)},${phone},${cnic},'$2y$10$secret${i}',${bio},${avatar},${(i * 1.25).toFixed(2)},${created})`);
  }
  for (let i = 0; i < users.length; i += 500) {
    lines.push(`INSERT INTO users (id,name,email,phone,cnic,password,bio,avatar,balance,created_at) VALUES ${users.slice(i, i + 500).join(',')};`);
  }

  const orders = [];
  for (let i = 1; i <= ORDERS; i++) {
    const uid = ((i * 7) % USERS) + 1;
    const email = `person${uid}.real@mail-${uid % 7}.test`;
    // Some orders store the address with other case or a trailing space.
    const stored = i % 10 === 0 ? email.toUpperCase() : i % 13 === 0 ? `${email} ` : email;
    const ip = i % 4 === 0 ? 'NULL' : `UNHEX('7F0000${(i % 256).toString(16).padStart(2, '0')}')`;
    const notes = i % 3 === 0 ? 'NULL' : sqlString(`deliver to ${email}; call first`);
    orders.push(`(${i},${uid},${sqlString(stored)},${ip},${notes},${(i * 3.5).toFixed(2)})`);
  }
  for (let i = 0; i < orders.length; i += 500) {
    lines.push(`INSERT INTO orders VALUES ${orders.slice(i, i + 500).join(',')};`);
  }
  lines.push("INSERT INTO products VALUES (1,'Café latte',UNHEX('C328A0A1')),(2,'Semi;colon (paren',_binary 'it''s'),(3,'Plain',NULL);");
  mysql(['--default-character-set=utf8mb4'], lines.join('\n'));
}

const config = {
  secretEnv: 'ANON_IT_SECRET',
  tables: {
    users: {
      columns: {
        name: 'name',
        email: 'email',
        phone: { strategy: 'phone', format: 'pk' },
        cnic: { strategy: 'cnic', keepGender: true },
        password: { strategy: 'fixed', value: 'anonymised-password' },
        bio: 'mask',
      },
    },
    orders: {
      columns: {
        customer_email: 'email',
        ip: null,
        notes: { strategy: 'hash', length: 12 },
      },
    },
  },
};

function restore(sql) {
  mysql(['-e', `DROP DATABASE IF EXISTS ${DST}; CREATE DATABASE ${DST} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`]);
  mysql([DST], sql);
}

function checkRestored(anonSql) {
  const n = (sql) => Number(scalar(sql));

  // Every row made it back, in every table.
  for (const t of ['users', 'orders', 'products']) {
    assert.equal(n(`SELECT COUNT(*) FROM ${DST}.${t}`), n(`SELECT COUNT(*) FROM ${SRC}.${t}`), `row count of ${t}`);
  }

  // Personal data is gone: no original name or address survives.
  assert.equal(n(`SELECT COUNT(*) FROM ${SRC}.users s JOIN ${DST}.users d USING (id) WHERE d.email = s.email OR d.name = s.name`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${DST}.users WHERE email NOT LIKE '%@example.com'`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${DST}.orders WHERE customer_email NOT LIKE '%@example.com'`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${DST}.users WHERE password <> 'anonymised-password'`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${DST}.users WHERE phone IS NOT NULL AND phone <> '' AND phone NOT REGEXP '^03[0-9]{2}-[0-9]{7}$'`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${DST}.users WHERE cnic IS NOT NULL AND cnic <> '' AND cnic NOT REGEXP '^[0-9]{5}-[0-9]{7}-[0-9]$'`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${SRC}.users s JOIN ${DST}.users d USING (id) WHERE s.cnic <> '' AND MOD(RIGHT(s.cnic, 1), 2) <> MOD(RIGHT(d.cnic, 1), 2)`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${DST}.orders WHERE ip IS NOT NULL`), 0);
  assert.equal(n(`SELECT COUNT(*) FROM ${DST}.orders WHERE notes IS NOT NULL AND CAST(notes AS CHAR) NOT REGEXP '^[0-9a-f]{12}$'`), 0);
  for (const needle of ['.real@mail-', "Ayesha O\\'Brien", '$2y$10$secret', 'deliver to']) {
    assert.ok(!anonSql.includes(needle), `anonymised dump still contains ${needle}`);
  }

  // NULL stays NULL, and every column that is not configured is unchanged.
  assert.equal(
    n(`SELECT COUNT(*) FROM ${SRC}.users s JOIN ${DST}.users d USING (id)
       WHERE (s.phone IS NULL) <> (d.phone IS NULL) OR (s.cnic IS NULL) <> (d.cnic IS NULL)
          OR (s.bio IS NULL) <> (d.bio IS NULL)
          OR NOT (s.avatar <=> d.avatar) OR NOT (s.balance <=> d.balance) OR NOT (s.created_at <=> d.created_at)`),
    0,
  );
  assert.equal(
    n(`SELECT COUNT(*) FROM ${SRC}.orders s JOIN ${DST}.orders d USING (id)
       WHERE s.user_id <> d.user_id OR s.total <> d.total OR (s.notes IS NULL) <> (d.notes IS NULL)`),
    0,
  );
  assert.equal(
    n(`SELECT COUNT(*) FROM ${SRC}.products s JOIN ${DST}.products d USING (id)
       WHERE NOT (BINARY s.title <=> BINARY d.title) OR NOT (s.payload <=> d.payload)`),
    0,
  );

  // Referential consistency: an order that carried the user's address (in
  // any case, with or without spaces) still carries the user's new address.
  const linked = `FROM ${SRC}.orders so
    JOIN ${SRC}.users su ON su.id = so.user_id
    JOIN ${DST}.orders o ON o.id = so.id
    JOIN ${DST}.users du ON du.id = so.user_id
    WHERE LOWER(TRIM(so.customer_email)) = LOWER(TRIM(su.email))`;
  assert.equal(n(`SELECT COUNT(*) ${linked}`), ORDERS);
  assert.equal(n(`SELECT COUNT(*) ${linked} AND o.customer_email <> du.email`), 0);
}

test('real server: mysqldump -> anonymize -> restore', { skip }, async (t) => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mda-it-'));
  cnf = path.join(dir, 'my.cnf');
  fs.writeFileSync(
    cnf,
    `[client]\nhost=${HOST}\nport=${process.env.ANON_IT_PORT || 3306}\nuser=${process.env.ANON_IT_USER || 'root'}\npassword="${process.env.ANON_IT_PASSWORD || ''}"\n`,
    { mode: 0o600 },
  );
  const cfgFile = path.join(dir, 'anonymize.json');
  fs.writeFileSync(cfgFile, JSON.stringify(config, null, 2));
  seed();

  t.after(() => {
    try {
      mysql(['-e', `DROP DATABASE IF EXISTS ${SRC}; DROP DATABASE IF EXISTS ${DST};`]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await t.test('default mysqldump output, piped through stdin', () => {
    const dump = mysqldump([]);
    const r = anonymize(['-c', cfgFile, '--strict'], dump);
    const out = r.stdout.toString('latin1');
    // Schema statements come out byte for byte.
    const schema = (s) => s.split('\n').filter((l) => !l.startsWith('INSERT INTO')).join('\n');
    assert.equal(schema(out), schema(dump.toString('latin1')));
    // Same secret, same input -> same output.
    assert.ok(anonymize(['-c', cfgFile, '--strict'], dump).stdout.equals(r.stdout));
    restore(r.stdout);
    checkRestored(out);
  });

  await t.test('--hex-blob --complete-insert, small statements, gzip file in and out', () => {
    const dump = mysqldump(['--hex-blob', '--complete-insert', '--net-buffer-length=8192']);
    assert.ok(dump.toString('latin1').split('\nINSERT INTO `users`').length > 10, 'expected many INSERT statements');
    const input = path.join(dir, 'dump.sql.gz');
    const output = path.join(dir, 'anon.sql.gz');
    fs.writeFileSync(input, zlib.gzipSync(dump));
    anonymize(['-c', cfgFile, '--strict', '-q', '-o', output, input]);
    const sql = zlib.gunzipSync(fs.readFileSync(output));
    restore(sql);
    checkRestored(sql.toString('latin1'));
  });
});
