// Test helpers: an independent, deliberately simple reader for INSERT rows,
// used to check the output of the streaming rewriter.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig, loadConfig } from '../src/config.js';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

export function fixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name));
}

export function fixtureConfig(name) {
  return loadConfig(path.join(FIXTURES, name));
}

export function config(raw) {
  return validateConfig(raw);
}

/**
 * Returns the raw value texts of every row inserted into `table`, as arrays
 * of latin1 strings. Works on whole statements, single or multi-line.
 */
export function rowsOf(buf, table) {
  const s = buf.toString('latin1');
  const rows = [];
  const re = new RegExp(`(?:INSERT|REPLACE)(?: IGNORE)? INTO \`${table}\`[^;]*?VALUES`, 'g');
  let m;
  while ((m = re.exec(s)) !== null) {
    let i = m.index + m[0].length;
    let row = null;
    let val = '';
    let quote = null;
    let depth = 0;
    for (; i < s.length; i++) {
      const c = s[i];
      if (quote) {
        val += c;
        if (c === '\\') val += s[++i];
        else if (c === quote) {
          if (s[i + 1] === quote) val += s[++i];
          else quote = null;
        }
        continue;
      }
      if (row === null) {
        if (c === '(') {
          row = [];
          val = '';
        } else if (c === ';') break;
        continue;
      }
      if (c === "'" || c === '"') {
        quote = c;
        val += c;
      } else if (c === '(') {
        depth++;
        val += c;
      } else if (c === ')' && depth > 0) {
        depth--;
        val += c;
      } else if (c === ',' && depth === 0) {
        row.push(val.trim());
        val = '';
      } else if (c === ')') {
        row.push(val.trim());
        rows.push(row);
        row = null;
      } else {
        val += c;
      }
    }
    re.lastIndex = i;
  }
  return rows;
}

/** Decodes a quoted SQL string literal to text (UTF-8). */
export function str(literal) {
  const body = literal.replace(/^_\w+\s*/, '').slice(1, -1);
  const bytes = body.replace(/\\(.)/g, (a, c) => ({ n: '\n', r: '\r', t: '\t', '0': '\0', Z: '\x1a' }[c] ?? c)).replace(/''/g, "'");
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

/** Feeds a buffer to a processor in chunks of the given size. */
export function processInChunks(Processor, buf, cfg, keyring, size) {
  const p = new Processor(cfg, keyring);
  const s = buf.toString('latin1');
  let out = '';
  for (let i = 0; i < s.length; i += size) out += p.push(s.slice(i, i + size));
  out += p.end();
  return { output: Buffer.from(out, 'latin1'), summary: p.summary() };
}
