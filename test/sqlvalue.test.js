import test from 'node:test';
import assert from 'node:assert/strict';
import { unescapeString, quoteString, parseValue, renderValue, utf8ToBytes, bytesToUtf8 } from '../src/sqlvalue.js';

test('unescapeString handles every mysqldump escape', () => {
  assert.equal(unescapeString("it\\'s"), "it's");
  assert.equal(unescapeString("it''s"), "it's");
  assert.equal(unescapeString('a\\\\b'), 'a\\b');
  assert.equal(unescapeString('l1\\nl2\\r\\t'), 'l1\nl2\r\t');
  assert.equal(unescapeString('\\0\\Z\\b'), '\x00\x1a\x08');
  assert.equal(unescapeString('\\"q\\"'), '"q"');
  assert.equal(unescapeString('100\\%'), '100\\%');
  assert.equal(unescapeString('\\x'), 'x', 'unknown escapes drop the backslash');
  assert.equal(unescapeString('say ""hi""', '"'), 'say "hi"');
});

test('quoteString round-trips through unescapeString', () => {
  const nasty = "O'Brien \\ \"x\" \n\r\x00\x1a ; ) ( , end";
  const q = quoteString(nasty);
  assert.equal(q, "'O\\'Brien \\\\ \\\"x\\\" \\n\\r\\0\\Z ; ) ( , end'");
  assert.equal(unescapeString(q.slice(1, -1)), nasty);
});

test('parseValue classifies literals', () => {
  assert.equal(parseValue('NULL').kind, 'null');
  assert.equal(parseValue('null').kind, 'null');
  for (const n of ['0', '-12', '3.14', '-1.5e-7', '.5', '1E10']) assert.equal(parseValue(n).kind, 'number', n);
  assert.deepEqual(parseValue("'a\\'b'"), { kind: 'string', raw: "'a\\'b'", prefix: '', quote: "'", bytes: "a'b" });
  assert.equal(parseValue("'NULL'").kind, 'string', 'the string NULL is not NULL');
  const bin = parseValue("_binary 'x\\0y'");
  assert.equal(bin.prefix, '_binary ');
  assert.equal(bin.bytes, 'x\x00y');
  assert.equal(parseValue("_utf8mb4'z'").prefix, '_utf8mb4');
  assert.deepEqual(parseValue('0x4142'), { kind: 'hex', raw: '0x4142', bytes: 'AB' });
  assert.equal(parseValue("X'41'").bytes, 'A');
  assert.equal(parseValue("b'101'").kind, 'bit');
  assert.equal(parseValue('CURRENT_TIMESTAMP').kind, 'expr');
  assert.equal(parseValue("ST_GeomFromText('POINT(1 1)')").kind, 'expr');
});

test('renderValue keeps the shape of the original literal', () => {
  const s = parseValue("'old'");
  assert.equal(renderValue(s, { type: 'bytes', bytes: "n'ew" }), "'n\\'ew'");
  assert.equal(renderValue(s, { type: 'null' }), 'NULL');
  assert.equal(renderValue(parseValue("_binary 'old'"), { type: 'bytes', bytes: 'new' }), "_binary 'new'");
  assert.equal(renderValue(parseValue('0x6F6C64'), { type: 'bytes', bytes: 'new' }), '0x6E6577');
  assert.equal(renderValue(parseValue('03001234567'), { type: 'bytes', bytes: '03111111111', numeric: true }), '03111111111');
  assert.equal(renderValue(parseValue('923001234567'), { type: 'bytes', bytes: '+92 300' }), "'+92 300'");
});

test('utf8 helpers convert between text and byte strings', () => {
  const b = utf8ToBytes('Ayesha عائشہ \u{1F600}');
  assert.equal(b.length, Buffer.byteLength('Ayesha عائشہ \u{1F600}'));
  assert.equal(bytesToUtf8(b), 'Ayesha عائشہ \u{1F600}');
});
