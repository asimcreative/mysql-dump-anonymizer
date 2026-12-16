import test from 'node:test';
import assert from 'node:assert/strict';
import { unquoteIdent, splitTableRef, splitTopLevel, parseColumnDef, CreateTableCollector } from '../src/schema.js';

test('identifiers and table references', () => {
  assert.equal(unquoteIdent('`users`'), 'users');
  assert.equal(unquoteIdent('`we``ird`'), 'we`ird');
  assert.equal(unquoteIdent('plain'), 'plain');
  assert.deepEqual(splitTableRef('`shop`.`users`'), { db: 'shop', table: 'users' });
  assert.deepEqual(splitTableRef('`shop` . `users`'), { db: 'shop', table: 'users' });
  assert.deepEqual(splitTableRef('users'), { db: null, table: 'users' });
  assert.deepEqual(splitTableRef('`a.b`'), { db: null, table: 'a.b' });
});

test('splitTopLevel ignores commas in parens and quotes', () => {
  assert.deepEqual(
    splitTopLevel("`a` int, `b` decimal(10,2), `c` enum('x,y','it''s'), KEY `k` (`a`,`b`)"),
    ['`a` int', '`b` decimal(10,2)', "`c` enum('x,y','it''s')", 'KEY `k` (`a`,`b`)'],
  );
});

test('parseColumnDef recognises columns, keys and generated columns', () => {
  assert.deepEqual(parseColumnDef('`id` int unsigned NOT NULL AUTO_INCREMENT'), { name: 'id', generated: false });
  assert.deepEqual(parseColumnDef('name varchar(100)'), { name: 'name', generated: false });
  assert.equal(parseColumnDef('PRIMARY KEY (`id`)'), null);
  assert.equal(parseColumnDef('UNIQUE KEY `email` (`email`)'), null);
  assert.equal(parseColumnDef('CONSTRAINT `fk` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)'), null);
  assert.equal(parseColumnDef('KEY `idx` (`a`)'), null);
  assert.deepEqual(
    parseColumnDef("`full_name` varchar(201) GENERATED ALWAYS AS (concat(`first`,_utf8mb4' ',`last`)) VIRTUAL"),
    { name: 'full_name', generated: true },
  );
  assert.deepEqual(parseColumnDef('`total` decimal(10,2) AS (`qty` * `price`) STORED'), { name: 'total', generated: true });
  assert.deepEqual(parseColumnDef("`note` varchar(20) DEFAULT 'AS (x)'"), { name: 'note', generated: false });
});

test('CreateTableCollector works line by line and stops at the closing paren', () => {
  const c = new CreateTableCollector(null, 'users');
  const lines = [
    '\n',
    '  `id` int NOT NULL,\n',
    "  `bio` text COMMENT 'has ) and ( and ''quotes''',\n",
    '  `price` decimal(10,2) DEFAULT NULL,\n',
    '  PRIMARY KEY (`id`)\n',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n',
  ];
  for (const l of lines) {
    assert.equal(c.done, false);
    c.feed(l);
  }
  assert.equal(c.done, true);
  assert.deepEqual(c.columns().map((x) => x.name), ['id', 'bio', 'price']);
});

test('single-line CREATE TABLE bodies', () => {
  const c = new CreateTableCollector(null, 't');
  c.feed("id INT, email VARCHAR(255), note VARCHAR(10) DEFAULT 'a,b');");
  assert.equal(c.done, true);
  assert.deepEqual(c.columns().map((x) => x.name), ['id', 'email', 'note']);
});
