// --inspect: list the tables and columns of a dump, count rows, and print a
// starter config with suggested strategies for columns whose names look
// like personal data. Suggestions are based on column names only.

import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { openChunks, AnonymizeTransform } from './io.js';
import { validateConfig } from './config.js';
import { Keyring } from './strategies.js';

const HINTS = [
  [/e[-_]?mail/i, 'email'],
  [/cnic|national_?id|\bnic\b/i, 'cnic'],
  [/phone|mobile|cell|whatsapp|\btel\b|msisdn/i, 'phone'],
  [/pass(word|wd)?(_hash)?$|^pass$|user_pass/i, '{ strategy: fixed, value: "CHANGE-ME" }'],
  [/token|secret|api_?key|otp|two_factor|recovery_codes/i, 'null'],
  [/^(first|given)_?name$/i, 'first_name'],
  [/^(last|sur|family)_?name$/i, 'last_name'],
  [/^(full_?)?name$|^(customer|contact|client|user|author|owner|billing|shipping|recipient|sender|guardian|father|mother)_?(full_?)?name$|display_name|nicename|^comment_author$/i, 'name'],
  [/(^|_)ip(_?address)?$|remote_addr|user_?agent/i, 'null'],
  [/address|street|house|postcode|zip/i, 'mask'],
  [/birth|dob$/i, '{ strategy: fixed, value: "1990-01-01" }'],
  [/iban|card_?number|account_?no|account_?number|passport|ssn/i, '{ strategy: hash, length: 16 }'],
  [/latitude|longitude|^lat$|^lng$|^lon$/i, 'null'],
];

export function suggest(column) {
  for (const [re, strategy] of HINTS) if (re.test(column)) return strategy;
  return null;
}

/** Scans a dump and returns [{ table, rows, columns: [{ name, suggestion }] }]. */
export async function inspectDump(input) {
  const config = validateConfig({ tables: { '*': { columns: {} } } });
  const transform = new AnonymizeTransform(config, new Keyring('inspect'));
  const sink = new Writable({ write: (_c, _e, cb) => cb() });
  await pipeline(Readable.from(openChunks(input)), transform, sink);
  const p = transform.processor;
  const summary = p.summary();
  const rows = new Map(summary.tables.map((t) => [t.table, t.rows]));
  const out = [];
  for (const [key, cols] of p.schemas) {
    const name = p.schemaNames.get(key);
    out.push({
      table: name,
      rows: rows.get(name) || 0,
      columns: cols.filter((c) => !c.computed).map((c) => ({ name: c.name, suggestion: suggest(c.name) })),
    });
  }
  // Tables with data but no CREATE TABLE in the dump
  for (const t of summary.tables) {
    if (!out.some((o) => o.table === t.table)) out.push({ table: t.table, rows: t.rows, columns: null });
  }
  return out;
}

/** A YAML starter config from inspectDump() results. */
export function starterConfig(tables) {
  const lines = [
    '# Starter config: suggestions are based on column names only.',
    '# Review every table (free-text columns can hold personal data too).',
    'secretEnv: ANON_SECRET',
    'tables:',
  ];
  let any = false;
  for (const t of tables) {
    const flagged = (t.columns || []).filter((c) => c.suggestion);
    if (flagged.length === 0) continue;
    any = true;
    lines.push(`  ${/^[A-Za-z0-9_]+$/.test(t.table) ? t.table : JSON.stringify(t.table)}:`, '    columns:');
    for (const c of flagged) {
      const key = /^[A-Za-z0-9_]+$/.test(c.name) ? c.name : JSON.stringify(c.name);
      lines.push(`      ${key}: ${c.suggestion}`);
    }
  }
  if (!any) {
    lines[lines.length - 1] = 'tables: {}';
    lines.push('# no column names looked like personal data; add tables by hand');
  }
  return lines.join('\n') + '\n';
}

export function inspectReport(tables) {
  const lines = [];
  for (const t of tables) {
    lines.push(`${t.table} (${t.rows.toLocaleString('en-US')} rows)`);
    if (!t.columns) {
      lines.push('  columns unknown (no CREATE TABLE in this dump)');
      continue;
    }
    for (const c of t.columns) lines.push(`  ${c.name}${c.suggestion ? `    <- looks personal, suggest: ${c.suggestion}` : ''}`);
  }
  return lines.join('\n') + '\n';
}
