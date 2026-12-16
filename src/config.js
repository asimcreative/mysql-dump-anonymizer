// Loads and validates the anonymisation config (YAML or JSON).

import fs from 'node:fs';
import path from 'node:path';
import { parseYaml } from './yaml.js';
import { normalizeSpec, STRATEGIES } from './strategies.js';

const TOP_KEYS = new Set(['secretEnv', 'locale', 'tables']);
const TABLE_KEYS = new Set(['columns', 'columnOrder']);

export class ConfigError extends Error {}

function globToRegex(glob) {
  const body = glob
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}$`, 'i');
}

/**
 * Validates a parsed config object. Returns
 * { secretEnv, tables: [{ name, regex, qualified, columns: Map, columnOrder }] }.
 */
export function validateConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('config must be a mapping with a "tables" key');
  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) throw new ConfigError(`unknown top-level key "${k}" (expected secretEnv, locale, tables)`);

  const secretEnv = raw.secretEnv === undefined ? 'ANON_SECRET' : raw.secretEnv;
  if (typeof secretEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(secretEnv)) {
    throw new ConfigError('secretEnv must be an environment variable name');
  }
  const locale = raw.locale;

  if (!raw.tables || typeof raw.tables !== 'object' || Array.isArray(raw.tables)) throw new ConfigError('"tables" must be a mapping of table name to settings');
  const tables = [];
  for (const [name, t] of Object.entries(raw.tables)) {
    const where = `tables.${name}`;
    if (t === null || typeof t !== 'object' || Array.isArray(t)) throw new ConfigError(`${where} must be a mapping`);
    for (const k of Object.keys(t)) if (!TABLE_KEYS.has(k)) throw new ConfigError(`${where}: unknown key "${k}" (expected columns, columnOrder)`);
    if (!t.columns || typeof t.columns !== 'object' || Array.isArray(t.columns)) throw new ConfigError(`${where}.columns must be a mapping of column name to strategy`);

    const columns = new Map();
    for (const [col, spec] of Object.entries(t.columns)) {
      let s = spec;
      // Apply the top-level locale to strategies that accept one.
      if (locale !== undefined) {
        const strategy = typeof s === 'string' ? s : s && s.strategy;
        if (STRATEGIES[strategy] && STRATEGIES[strategy].includes('locale')) {
          s = typeof s === 'string' ? { strategy: s, locale } : { locale, ...s };
        }
      }
      try {
        columns.set(col.toLowerCase(), { name: col, spec: normalizeSpec(s, `${where}.columns.${col}`) });
      } catch (err) {
        throw new ConfigError(err.message);
      }
    }

    let columnOrder = null;
    if (t.columnOrder !== undefined) {
      if (!Array.isArray(t.columnOrder) || !t.columnOrder.every((c) => typeof c === 'string' && c !== '')) {
        throw new ConfigError(`${where}.columnOrder must be a list of column names`);
      }
      columnOrder = t.columnOrder.slice();
    }

    tables.push({ name, regex: globToRegex(name), qualified: name.includes('.'), columns, columnOrder });
  }
  return { secretEnv, tables };
}

export function loadConfig(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new ConfigError(`cannot read config ${file}: ${err.code || err.message}`);
  }
  const ext = path.extname(file).toLowerCase();
  let raw;
  try {
    if (ext === '.json') raw = JSON.parse(text);
    else if (ext === '.yml' || ext === '.yaml') raw = parseYaml(text);
    else raw = /^\s*[{[]/.test(text) ? JSON.parse(text) : parseYaml(text);
  } catch (err) {
    throw new ConfigError(`${file}: ${err.message}`);
  }
  return validateConfig(raw);
}

/**
 * Finds the config entry for a table. `db` may be null when the dump has no
 * USE statement. Patterns with a dot ("shop.users") need the database.
 */
export function findTable(config, db, table) {
  for (const t of config.tables) {
    if (t.qualified) {
      if (db !== null && t.regex.test(`${db}.${table}`)) return t;
    } else if (t.regex.test(table)) {
      return t;
    }
  }
  return null;
}
